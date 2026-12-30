import fs from 'fs'
import path from 'path'
import { evaluateBackupHealth, parseBackupMaxAgeHours } from '../src/utils/backupHealth'
import { evaluatePreflight } from '../src/utils/commercial'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
const NOW = new Date('2026-12-29T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600000).toISOString()

describe('GA R5 backup health truth', () => {
  it('missing / unknown / stale / ok are distinct honest states', () => {
    expect(evaluateBackupHealth('', NOW)).toEqual({ lastAt: null, ageHours: null, state: 'missing' })
    expect(evaluateBackupHealth(undefined, NOW).state).toBe('missing')
    expect(evaluateBackupHealth('not-a-date', NOW).state).toBe('unknown')
    // Future stamp = broken clock/job, never fresh.
    expect(evaluateBackupHealth(hoursAgo(-5), NOW).state).toBe('unknown')
    expect(evaluateBackupHealth(hoursAgo(2), NOW)).toEqual({ lastAt: hoursAgo(2), ageHours: 2, state: 'ok' })
    expect(evaluateBackupHealth(hoursAgo(36), NOW).state).toBe('ok')
    expect(evaluateBackupHealth(hoursAgo(37), NOW).state).toBe('stale')
    expect(evaluateBackupHealth(hoursAgo(24 * 30), NOW).state).toBe('stale')
  })

  it('max age is configurable and clamped', () => {
    expect(parseBackupMaxAgeHours('')).toBe(36)
    expect(parseBackupMaxAgeHours('abc')).toBe(36)
    expect(parseBackupMaxAgeHours('0')).toBe(1)
    expect(parseBackupMaxAgeHours('99999')).toBe(720)
    expect(evaluateBackupHealth(hoursAgo(50), NOW, 72).state).toBe('ok')
    expect(evaluateBackupHealth(hoursAgo(50), NOW, 24).state).toBe('stale')
  })

  it('/health uses the shared truth + stamp file, compose passes the env', () => {
    const health = read('src/routes/healthRoutes.ts')
    // R33: /health and the health watchdog share one collector.
    expect(health).toContain('collectBackupHealthState()')
    const watchdog = read('src/utils/healthWatchdog.ts')
    expect(watchdog).toContain('evaluateBackupHealth')
    expect(watchdog).toContain('BACKUP_STAMP_FILE')
    expect(watchdog).toContain("'missing'")
    const compose = read('../docker-compose.prod.yml')
    expect(compose).toContain('BC_BACKUP_LAST_AT: ${BC_BACKUP_LAST_AT:-}')
    expect(compose).toContain('BC_BACKUP_STAMP_FILE')
    expect(compose).toContain('BC_BACKUP_MAX_AGE_HOURS')
  })
})

describe('GA R5 pre-flight backup check', () => {
  const base = {
    testCarsAvailable: 0,
    availableCars: 3,
    testLocations: 0,
    seedSupplierPresent: false,
    seedSupplierPubliclyListed: false,
    whatsappConfigured: true,
    whatsappIsTest: false,
    ribConfigured: true,
    ribIsTest: false,
    fiscalComplete: true,
    insuranceExtrasPricedCars: 0,
    smtp: {
      mode: 'real' as const, configured: true, hostConfigured: true, port: 587, secure: false,
      userConfigured: true, passConfigured: true, fromConfigured: true, fromDomain: 'b.ma',
      autoVerifyOnSignup: false, deliversToRealInboxes: true, warnings: [],
    },
    stripeEnabled: false,
    paypalEnabled: false,
    brandName: 'ZHO',
    contactEmail: 'a@b.ma',
    entityComplete: true,
    legalReviewed: true,
    priceRuled: true,
    subscriptionStatus: 'active' as const,
    now: NOW,
  }
  const backupCheck = (backupLastAt: string) => evaluatePreflight({ ...base, backupLastAt }).checks.find((c) => c.id === 'backup')

  it('future/missing/stale stamps fail, fresh passes (no clamped fake age)', () => {
    expect(backupCheck('')?.status).toBe('fail')
    expect(backupCheck('')?.detail).toMatchObject({ state: 'missing', configured: false })
    expect(backupCheck(hoursAgo(-100))?.status).toBe('fail')
    expect(backupCheck(hoursAgo(-100))?.detail).toMatchObject({ state: 'unknown' })
    expect(backupCheck(hoursAgo(100))?.status).toBe('fail')
    expect(backupCheck(hoursAgo(100))?.detail).toMatchObject({ state: 'stale' })
    expect(backupCheck(hoursAgo(3))?.status).toBe('pass')
  })
})

describe('GA R5 backup script contract', () => {
  const script = read('../scripts/backup.mjs')
  const lib = read('../scripts/backup-lib.mjs')

  it('mongodump archive + throwaway drill + stamp only after verified match', () => {
    expect(script).toContain('mongodump')
    expect(script).toContain('--archive=/backup/db.archive.gz')
    expect(script).toContain('mongorestore')
    expect(script).toContain('throwaway-docker-mongo')
    expect(script).toContain('compareCounts')
    // Ordering guard: the drill mismatch failure must precede writeStamp.
    const drillFail = script.indexOf('restore drill count mismatch')
    const stamp = script.indexOf('await writeStamp(manifest.createdAt)')
    expect(drillFail).toBeGreaterThan(-1)
    expect(stamp).toBeGreaterThan(drillFail)
    // Stamp value is backup creation time, never drill time.
    expect(script).not.toContain('writeStamp(new Date')
    expect(script).toContain('--no-drill')
    expect(script).toContain('NOT stamped')
  })

  it('env names only, URI never on argv/logs', () => {
    expect(script).toContain('envNamesOnly')
    expect(script).toContain('redactUri')
    expect(script).not.toMatch(/console\.log\([^)]*sourceUri\)/)
    expect(lib).toContain('envNamesOnly')
  })

  it('runbook FR/EN + retention config documented', () => {
    const runbook = read('../docs/backup-restore-runbook.md')
    expect(runbook).toContain('## EN')
    expect(runbook).toContain('## FR')
    expect(runbook).toContain('BC_BACKUP_RETENTION_DAYS')
    expect(runbook).toContain('BC_BACKUP_RETENTION_MIN_KEEP')
    expect(runbook).toContain('mongorestore')
    expect(read('../package.json')).toContain('"backup": "node scripts/backup.mjs"')
  })
})

describe('GA R5 backup-lib pure helpers', () => {
  it('redact / counts / retention / env names', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    expect(lib.redactUri('mongodb://admin:s3cret@mongo:27017/bookcars?authSource=admin'))
      .toBe('mongodb://admin:***@mongo:27017/bookcars?authSource=admin')
    expect(lib.dbNameFromUri('mongodb://mongo:27017/bookcars?x=1')).toBe('bookcars')
    expect(lib.envNamesOnly({ BC_DB_URI: 'secret', PATH: '/bin', SERVICE_PASSWORD_MONGO: 'x', OTHER: 'y' }))
      .toEqual(['BC_DB_URI', 'SERVICE_PASSWORD_MONGO'])
    expect(lib.envNamesFromDotenvText('BC_A=1\n# comment\nBC_B=two\n')).toEqual(['BC_A', 'BC_B'])
    expect(lib.compareCounts({ cars: 3, bookings: 5 }, { cars: 3, bookings: 5 }).match).toBe(true)
    expect(lib.compareCounts({ cars: 3 }, { cars: 2 }).mismatches).toEqual([{ collection: 'cars', source: 3, restored: 2 }])
    expect(lib.compareCounts({ cars: 3 }, {}).match).toBe(false)
    expect(lib.evaluateBackupHealth('', NOW).state).toBe('missing')
    expect(lib.evaluateBackupHealth(hoursAgo(100), NOW).state).toBe('stale')

    const day = 24 * 3600000
    const entries = [
      { name: 'ga-backup-new', createdAt: new Date(NOW.getTime() - 1 * day), verified: true },
      { name: 'ga-backup-mid', createdAt: new Date(NOW.getTime() - 20 * day), verified: true },
      { name: 'ga-backup-old', createdAt: new Date(NOW.getTime() - 40 * day), verified: true },
      { name: 'ga-backup-unverified-old', createdAt: new Date(NOW.getTime() - 90 * day), verified: false },
    ]
    // 14d retention, keep newest 2 verified: only the 40d verified prunes.
    expect(lib.selectRetentionPrune(entries, NOW, 14, 2)).toEqual(['ga-backup-old'])
    // Min-keep protects everything when it covers all verified.
    expect(lib.selectRetentionPrune(entries, NOW, 14, 3)).toEqual([])
  })
})
