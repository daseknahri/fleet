import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from '@jest/globals'
import {
  agencyDayStartMs,
  agencyTimeZone,
  formatAgencyDateValue,
  resolveAgencyTimeZone,
  setAgencyTimeZone,
} from '../../admin/src/utils/agencyDateCore'
import { formatMoneyAmount } from '../../admin/src/utils/moneyCore'
import { isAgencyMidnight } from '../../admin/src/utils/bookingTruth'
import {
  resolveAgencyTimeZone as resolveFrontendTimeZone,
  setAgencyTimeZone as setFrontendTimeZone,
  agencyTimeZone as frontendTimeZone,
} from '../../frontend/src/utils/agencyTimezone'

/**
 * GA Round 35 lane 3 (30 Dec 2026, base b3f33e86) - provision
 * correctness pack, gap-hunt #5 + #10:
 *  #5a SPF/DKIM/DMARC checklist templates + deploy-verify optional
 *      DNS warn (fail only under --require-mail-dns).
 *  #5b hardcoded MAD labels swept to the configured base currency
 *      (provision --currency writes backend + both SPA keys).
 *  #5c VITE_BC_TIMEZONE through Dockerfiles/compose/examples/
 *      provision; both SPAs read it, Africa/Casablanca default,
 *      deploy-verify asserts BC_TIMEZONE == VITE_BC_TIMEZONE.
 *  #10 migration ledger (SchemaMigration name/hash/appliedAt) +
 *      ordered idempotent runner, dry-run default, the two
 *      2026-12-04 one-offs as baseline entries.
 * Pure suite: no DB (ledger core runs against an in-memory stub),
 * no network (mail DNS is pinned by source + env-only spawn).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const BASE_ARGS = {
  slug: 'agency2',
  brand: 'Agency Two',
  domain: 'agency.example.co.ma',
  'admin-email': 'owner@agency.example.co.ma',
  email: 'contact@agency.example.co.ma',
  phone: '+212 6 00 00 00 00',
  city: 'Tanger',
  address: '1 Rue Exemple, 90000 Tanger, Maroc',
  logo: '/agency2-logo.png',
  banner: '/agency2-banner.jpg',
  maps: 'https://maps.app.goo.gl/example',
  youtube: 'https://www.youtube.com/@agencytwo',
  facebook: 'https://www.facebook.com/agencytwo',
}

const loadProvision = async () => {
  // @ts-expect-error - plain .mjs script, no type declarations
  return import('../../scripts/provision-client.mjs')
}
const loadLedger = async () => {
  // @ts-expect-error - plain .mjs module, no type declarations
  return import('../migrations/ledger.mjs')
}

const parseEnv = (text: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)
    if (match) {
      out[match[1]] = match[2]
    }
  }
  return out
}

afterEach(() => {
  setAgencyTimeZone(undefined)
  setFrontendTimeZone(undefined)
})

describe('R35 #5b/#5c provision currency + timezone (one value, every side)', () => {
  test('defaults reproduce MAD / Africa/Casablanca on backend + both SPAs', async () => {
    const prov = await loadProvision()
    const { env } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const vars = parseEnv(env)
    expect(vars.BC_BASE_CURRENCY).toBe('MAD')
    expect(vars.VITE_BC_CURRENCY).toBe('MAD')
    expect(vars.VITE_BC_BASE_CURRENCY).toBe('MAD')
    expect(vars.BC_TIMEZONE).toBe('Africa/Casablanca')
    expect(vars.VITE_BC_TIMEZONE).toBe('Africa/Casablanca')
  })

  test('--currency/--timezone write the same value everywhere', async () => {
    const prov = await loadProvision()
    const args = { ...BASE_ARGS, currency: 'eur', timezone: 'Europe/Paris' }
    expect(prov.validateProvisionArgs(args)).toEqual([])
    const { env } = prov.buildProvisionFiles(args, { mongoPassword: 'fixture' })
    const vars = parseEnv(env)
    expect(vars.BC_BASE_CURRENCY).toBe('EUR')
    expect(vars.VITE_BC_CURRENCY).toBe('EUR')
    expect(vars.VITE_BC_BASE_CURRENCY).toBe('EUR')
    expect(vars.BC_TIMEZONE).toBe('Europe/Paris')
    expect(vars.VITE_BC_TIMEZONE).toBe('Europe/Paris')
    expect(prov.parseArgs(['--currency', 'EUR', '--timezone', 'Europe/Paris']))
      .toEqual({ currency: 'EUR', timezone: 'Europe/Paris' })
  })

  test('invalid currency/timezone flags fail loud', async () => {
    const prov = await loadProvision()
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, currency: 'EURO' }).join(' '))
      .toContain('--currency must be a 3-letter')
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, currency: 'E1R' }).join(' '))
      .toContain('--currency must be a 3-letter')
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, timezone: 'Mars/Olympus' }).join(' '))
      .toContain('--timezone must be a valid IANA')
  })

  test('Dockerfiles, compose and examples carry the build args', () => {
    const adminDocker = read('admin/Dockerfile')
    expect(adminDocker).toContain('ARG VITE_BC_CURRENCY=MAD')
    expect(adminDocker).toContain('ARG VITE_BC_TIMEZONE=Africa/Casablanca')
    expect(adminDocker).toContain('ENV VITE_BC_TIMEZONE=$VITE_BC_TIMEZONE')
    const frontendDocker = read('frontend/Dockerfile')
    expect(frontendDocker).toContain('ARG VITE_BC_BASE_CURRENCY=MAD')
    expect(frontendDocker).toContain('ARG VITE_BC_TIMEZONE=Africa/Casablanca')
    expect(frontendDocker).toContain('ENV VITE_BC_TIMEZONE=$VITE_BC_TIMEZONE')
    const compose = read('docker-compose.prod.yml')
    expect(compose).toContain('VITE_BC_CURRENCY: ${VITE_BC_CURRENCY:-MAD}')
    expect(compose).toContain('VITE_BC_BASE_CURRENCY: ${VITE_BC_BASE_CURRENCY:-MAD}')
    expect(compose).toContain('VITE_BC_TIMEZONE: ${VITE_BC_TIMEZONE:-Africa/Casablanca}')
    expect(compose).toContain('BC_TIMEZONE: ${BC_TIMEZONE:-Africa/Casablanca}')
    for (const rel of ['admin/.env.example', 'admin/.env.docker.example', 'frontend/.env.example', 'frontend/.env.docker.example']) {
      expect(read(rel)).toContain('VITE_BC_TIMEZONE=Africa/Casablanca')
    }
    // Both SPAs actually read the build env (not just carry it).
    expect(read('admin/src/config/env.config.ts')).toContain('setAgencyTimeZone(import.meta.env.VITE_BC_TIMEZONE)')
    expect(read('frontend/src/config/env.config.ts')).toContain('setAgencyTimeZone(import.meta.env.VITE_BC_TIMEZONE)')
  })
})

describe('R35 #5a mail DNS checklist + deploy-verify warn', () => {
  test('checklist carries exact SPF/DKIM/DMARC templates for the domain', async () => {
    const prov = await loadProvision()
    const { checklist } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    expect(checklist).toContain('v=spf1 include:<smtp-provider-spf-include> -all')
    expect(checklist).toContain('<selector>._domainkey.agency.example.co.ma')
    expect(checklist).toContain('v=DKIM1; k=rsa; p=<public-key-from-provider>')
    expect(checklist).toContain('_dmarc.agency.example.co.ma')
    expect(checklist).toContain('v=DMARC1; p=none; rua=mailto:dmarc@agency.example.co.ma; adkim=s; aspf=s')
    expect(checklist).toContain('--mail-domain agency.example.co.ma')
    expect(checklist).toContain('--require-mail-dns')
    // Migration ledger step rides the same checklist (#10).
    expect(checklist).toContain('node backend/migrations/run.mjs')
    expect(checklist).toContain('SchemaMigration')
  })

  test('deploy-verify DNS is warn-by-default, fail only when required', () => {
    const dv = read('scripts/deploy-verify.mjs')
    expect(dv).toContain("'mail.dns.spf'")
    expect(dv).toContain("'mail.dns.dkim'")
    expect(dv).toContain("'mail.dns.dmarc'")
    expect(dv).toContain('opt.requireMailDns ? fail(name, detail) : warn(')
    expect(dv).toContain("'env.timezone'")
    expect(dv).toContain("'env.currency'")
  })

  test('deploy-verify env-only: EUR/Paris pack passes, mismatch fails', async () => {
    const prov = await loadProvision()
    const { env } = prov.buildProvisionFiles(
      { ...BASE_ARGS, currency: 'EUR', timezone: 'Europe/Paris' },
      { mongoPassword: 'fixture', redisPassword: 'fixture' },
    )
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r35-verify-'))
    const backupEnv = path.join(dir, 'backup.env')
    fs.writeFileSync(backupEnv, [
      'BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars',
      'BC_BACKUP_DIR=/backups',
      'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
      '',
    ].join('\n'))
    const runVerify = (envText: string) => {
      const envFile = path.join(dir, 'coolify-env.txt')
      fs.writeFileSync(envFile, envText
        .replace(
          'GIT_COMMIT=TODO-set-to-ga-deploy-head',
          'GIT_COMMIT=0123456789abcdef0123456789abcdef01234567',
        )
        // Operator fills the YouTube label in Coolify (pack emits it
        // empty); brand23 requires every key non-empty.
        .replace('VITE_BC_BRAND_YOUTUBE_LABEL=', 'VITE_BC_BRAND_YOUTUBE_LABEL=YouTube'))
      try {
        const out = execFileSync(process.execPath, [
          path.join(root, 'scripts/deploy-verify.mjs'),
          '--env-only', '--env-file', envFile, '--backup-env-file', backupEnv,
          '--allow-catcher-ack',
        ], { encoding: 'utf8' })
        return { code: 0, out }
      } catch (error) {
        const e = error as { status?: number, stdout?: string }
        return { code: e.status ?? 1, out: e.stdout || '' }
      }
    }
    const ok = runVerify(env)
    expect(ok.out).toContain('PASS env.timezone')
    expect(ok.out).toContain('PASS env.currency')
    expect(ok.out).toContain('WARN mail.dns')
    expect(ok.code).toBe(0)

    const tzMismatch = runVerify(env.replace('VITE_BC_TIMEZONE=Europe/Paris', 'VITE_BC_TIMEZONE=Africa/Casablanca'))
    expect(tzMismatch.out).toContain('FAIL env.timezone')
    expect(tzMismatch.code).toBe(1)

    const currencyMissing = runVerify(env.replace('VITE_BC_CURRENCY=EUR\n', ''))
    expect(currencyMissing.out).toContain('FAIL env.currency')
    expect(currencyMissing.code).toBe(1)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('R35 #5b non-MAD formatting + MAD label sweep', () => {
  test('moneyCore formats the configured currency, MAD unchanged', () => {
    const eur = formatMoneyAmount(1234.5, 'EUR', 'en-GB')
    expect(eur).toContain('EUR')
    expect(eur).not.toContain('MAD')
    expect(eur).toContain('1,234.50')
    const mad = formatMoneyAmount(1234.5, 'MAD', 'en-GB')
    expect(mad).toContain('1,234.50 MAD')
    // Bidi isolate preserved (Arabic sentence safety).
    expect(mad.startsWith('\u2066')).toBe(true)
    expect(mad.endsWith('\u2069')).toBe(true)
    expect(formatMoneyAmount(undefined, 'EUR', 'en-GB')).toContain('0.00 EUR')
  })

  test('no hardcoded MAD string label left in admin/frontend source', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
return entry.name === 'lang' ? [] : walk(full)
}
        return /\.tsx?$/.test(entry.name) ? [full] : []
      })
    const allow = new Set([
      path.join(root, 'admin/src/config/env.config.ts'), // VITE fallback default
      path.join(root, 'frontend/src/config/env.config.ts'), // CURRENCIES list + fallback
    ])
    const offenders: string[] = []
    for (const file of [...walk(path.join(root, 'admin/src')), ...walk(path.join(root, 'frontend/src'))]) {
      if (allow.has(file)) {
        continue
      }
      const text = fs.readFileSync(file, 'utf8')
      if (/'MAD'|"MAD"|\} MAD|` MAD|\{' MAD'\}/.test(text)) {
        offenders.push(path.relative(root, file))
      }
    }
    expect(offenders).toEqual([])
    // Backend approval labels carry the base currency too.
    const booking = read('backend/src/controllers/bookingController.ts')
    expect(booking).toContain('${env.BASE_CURRENCY} needs owner approval')
    expect(booking).not.toContain('${discountAmount} MAD needs')
  })
})

describe('R35 #5c configured timezone drives day bounds', () => {
  test('resolver: valid IANA kept, invalid/empty falls back to Casablanca', () => {
    expect(resolveAgencyTimeZone('Europe/Paris')).toBe('Europe/Paris')
    expect(resolveAgencyTimeZone(' Mars/Olympus ')).toBe('Africa/Casablanca')
    expect(resolveAgencyTimeZone('')).toBe('Africa/Casablanca')
    expect(resolveAgencyTimeZone(undefined)).toBe('Africa/Casablanca')
    expect(resolveFrontendTimeZone('America/New_York')).toBe('America/New_York')
    expect(resolveFrontendTimeZone('nope')).toBe('Africa/Casablanca')
  })

  test('admin day bounds + rendered day follow the configured zone', () => {
    const instant = new Date('2026-01-15T02:00:00.000Z')
    setAgencyTimeZone(undefined)
    expect(agencyTimeZone()).toBe('Africa/Casablanca')
    const casablancaDay = formatAgencyDateValue(instant, 'en-GB')
    const casablancaStart = agencyDayStartMs(instant)
    setAgencyTimeZone('America/New_York')
    expect(agencyTimeZone()).toBe('America/New_York')
    // 02:00Z is Jan 15 in Casablanca (UTC+1), Jan 14 in New York.
    expect(formatAgencyDateValue(instant, 'en-GB')).not.toBe(casablancaDay)
    expect(agencyDayStartMs(instant)).not.toBe(casablancaStart)
    // Planned-midnight detection follows the same configured zone:
    // 05:00Z is exactly midnight in New York, 06:00 in Casablanca.
    expect(isAgencyMidnight('2026-01-15T05:00:00.000Z')).toBe(true)
    setAgencyTimeZone(undefined)
    expect(isAgencyMidnight('2026-01-15T05:00:00.000Z')).toBe(false)
  })

  test('frontend zone setter mirrors the admin contract', () => {
    setFrontendTimeZone('Europe/Paris')
    expect(frontendTimeZone()).toBe('Europe/Paris')
    setFrontendTimeZone('bogus/zone')
    expect(frontendTimeZone()).toBe('Africa/Casablanca')
    // Storefront helpers read the configured zone, no literals left.
    expect(read('frontend/src/utils/bookingTimes.ts')).toContain('agencyTimeZone()')
    expect(read('frontend/src/utils/dateHelper.ts')).toContain('env.TIMEZONE')
    expect(read('admin/src/pages/Trash.tsx')).toContain('timeZone: AGENCY_TIME_ZONE')
  })
})

describe('R35 #10 migration ledger runner', () => {
  type Row = Record<string, unknown>
  const fakeDb = (cars: Row[] = []) => {
    const collections: Record<string, Row[]> = { SchemaMigration: [], Car: cars }
    const calls = { createIndex: 0 }
    const db = {
      collection: (name: string) => ({
        find: () => ({ toArray: async () => [...(collections[name] || [])] }),
        insertOne: async (doc: Row) => {
          const rows = collections[name] || (collections[name] = [])
          if (rows.some((r) => r.name === doc.name)) {
            throw new Error('duplicate key')
          }
          rows.push({ ...doc })
          return { insertedId: rows.length }
        },
        createIndex: async () => {
          calls.createIndex += 1
          return 'name_1'
        },
        updateMany: async (filter: Row, update: { $set: Row }) => {
          let modified = 0
          for (const row of collections[name] || []) {
            const missing = (filter.bookingReservationVersion as { $exists?: boolean })?.$exists === false
              && !('bookingReservationVersion' in row)
            if (missing && row.deletedAt === null) {
              Object.assign(row, update.$set)
              modified += 1
            }
          }
          return { modifiedCount: modified }
        },
      }),
    }
    return { db, collections, calls }
  }

  test('registry: two baselines in order, hashes stable', async () => {
    const ledger = await loadLedger()
    expect(ledger.LEDGER_COLLECTION).toBe('SchemaMigration')
    expect(ledger.MIGRATIONS.map((m: { name: string }) => m.name))
      .toEqual(['0001-ps-w1-2026-12-04', '0002-w11c-2026-12-04'])
    expect(ledger.MIGRATIONS.every((m: { baseline?: boolean }) => m.baseline)).toBe(true)
    for (const migration of ledger.MIGRATIONS) {
      expect(ledger.migrationHash(migration)).toMatch(/^[0-9a-f]{64}$/)
      expect(ledger.migrationHash(migration)).toBe(ledger.migrationHash(migration))
    }
  })

  test('dry-run plans and writes nothing (no ledger, no seed)', async () => {
    const ledger = await loadLedger()
    const cars = [{ _id: 1, deletedAt: null }]
    const { db, collections, calls } = fakeDb(cars)
    const plan = await ledger.applyMigrations(db, { dryRun: true })
    expect(plan.pending.map((p: { name: string }) => p.name))
      .toEqual(['0001-ps-w1-2026-12-04', '0002-w11c-2026-12-04'])
    expect(plan.ranNow).toEqual([])
    expect(collections.SchemaMigration).toEqual([])
    expect(calls.createIndex).toBe(0)
    expect(cars[0]).not.toHaveProperty('bookingReservationVersion')
  })

  test('apply records name/hash/appliedAt in order, seeds, then no-ops', async () => {
    const ledger = await loadLedger()
    const cars = [
      { _id: 1, deletedAt: null },
      { _id: 2, deletedAt: null, bookingReservationVersion: 3 },
      { _id: 3, deletedAt: new Date('2026-12-01T00:00:00.000Z') },
    ]
    const { db, collections } = fakeDb(cars)
    const stamp = new Date('2026-12-30T00:00:00.000Z')
    const first = await ledger.applyMigrations(db, { dryRun: false, now: () => stamp })
    expect(first.ranNow.map((r: { name: string }) => r.name))
      .toEqual(['0001-ps-w1-2026-12-04', '0002-w11c-2026-12-04'])
    expect(collections.SchemaMigration).toHaveLength(2)
    for (const row of collections.SchemaMigration) {
      expect(row.hash).toMatch(/^[0-9a-f]{64}$/)
      expect(row.appliedAt).toEqual(stamp)
      expect(row.baseline).toBe(true)
    }
    // w11c seed: live missing -> 0, existing kept, trashed untouched.
    expect(cars[0].bookingReservationVersion).toBe(0)
    expect(cars[1].bookingReservationVersion).toBe(3)
    expect(cars[2]).not.toHaveProperty('bookingReservationVersion')
    // Idempotent: second apply runs nothing, ledger unchanged.
    const second = await ledger.applyMigrations(db, { dryRun: false })
    expect(second.ranNow).toEqual([])
    expect(second.applied).toHaveLength(2)
    expect(collections.SchemaMigration).toHaveLength(2)
  })

  test('hash mismatch and unknown ledger rows refuse loud', async () => {
    const ledger = await loadLedger()
    const tampered = fakeDb()
    await ledger.applyMigrations(tampered.db, { dryRun: false })
    tampered.collections.SchemaMigration[0].hash = 'f'.repeat(64)
    await expect(ledger.planMigrations(tampered.db)).rejects.toThrow(/hash mismatch/)
    await expect(ledger.applyMigrations(tampered.db, { dryRun: false })).rejects.toThrow(/hash mismatch/)

    const ahead = fakeDb()
    ahead.collections.SchemaMigration.push({ name: '9999-from-the-future', hash: 'a'.repeat(64), appliedAt: new Date() })
    await expect(ledger.planMigrations(ahead.db)).rejects.toThrow(/does not know/)
  })

  test('custom registry runs strictly in order and resumes after failure', async () => {
    const ledger = await loadLedger()
    const order: string[] = []
    let failSecond = true
    const migrations = [
      { name: '0001-a', description: 'a', up: async () => {
 order.push('a') 
} },
      {
        name: '0002-b',
        description: 'b',
        up: async () => {
          if (failSecond) {
throw new Error('boom')
}
          order.push('b')
        },
      },
    ]
    const { db, collections } = fakeDb()
    await expect(ledger.applyMigrations(db, { migrations, dryRun: false })).rejects.toThrow('boom')
    // First recorded, failed one not; re-run resumes at the failure.
    expect(collections.SchemaMigration.map((r) => r.name)).toEqual(['0001-a'])
    failSecond = false
    const resumed = await ledger.applyMigrations(db, { migrations, dryRun: false })
    expect(resumed.ranNow.map((r: { name: string }) => r.name)).toEqual(['0002-b'])
    expect(order).toEqual(['a', 'b'])
  })
})
