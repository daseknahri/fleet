import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import {
  mailHealthState,
  parseMailCatcherAck,
  productionMailBootError,
} from '../src/utils/commercial'

/**
 * GA Round 24 lane B (29 Dec 2026, base dfb19b6c) - provision pack
 * P0s from gap-hunt #2/#3 (+ #11 edges):
 *  #2 a client-#2 stack provisioned from the pack could not boot:
 *     TODO SMTP + catcher mode with no MAIL_CATCHER_ACK, and the
 *     checklist deployed (step 2) before real SMTP (step 6).
 *  #3 compose whitelist silently dropped most of the pack
 *     (BC_ADMIN_EMAIL, subscription/platform/RIB, legal, currency,
 *     language, timezone, backup stamp), generated JWT/cookie
 *     secrets were dead text (compose uses Coolify magic vars), and
 *     AR/ES empty-fleet brand vars never reached the frontend build
 *     while compose expected a TWITTER var provision never emitted.
 *  #11 env-file injection via line breaks, silently ignored
 *     unknown flags, cookie domain = public suffix (co.ma).
 * This suite pins provision <-> compose <-> frontend Dockerfile
 * <-> deploy-verify assertions (brand23, price ruled, SMTP-or-ack,
 * backup stamp) so the three files cannot drift apart again.
 * Pure suite: no DB, no secret values asserted or printed.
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
}

const loadProvision = async () => {
  // @ts-ignore - plain .mjs script, no type declarations
  return import('../../scripts/provision-client.mjs')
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

// The 23 VITE_BC_BRAND_* keys deploy-verify asserts (env.brand23).
const BRAND23 = [
  'VITE_BC_BRAND_ADDRESS', 'VITE_BC_BRAND_BANNER_SRC', 'VITE_BC_BRAND_CITY',
  'VITE_BC_BRAND_DESCRIPTION_FR', 'VITE_BC_BRAND_EMAIL',
  'VITE_BC_BRAND_EMPTY_FLEET_AR', 'VITE_BC_BRAND_EMPTY_FLEET_EN',
  'VITE_BC_BRAND_EMPTY_FLEET_ES', 'VITE_BC_BRAND_EMPTY_FLEET_FR',
  'VITE_BC_BRAND_FACEBOOK_HREF', 'VITE_BC_BRAND_LOGO_SRC',
  'VITE_BC_BRAND_MAPS_HREF', 'VITE_BC_BRAND_NAME',
  'VITE_BC_BRAND_OG_IMAGE_SRC', 'VITE_BC_BRAND_PHONE_DISPLAY',
  'VITE_BC_BRAND_PHONE_HREF', 'VITE_BC_BRAND_SITE_URL',
  'VITE_BC_BRAND_TAGLINE_EN', 'VITE_BC_BRAND_TAGLINE_FR',
  'VITE_BC_BRAND_TWITTER_DESCRIPTION_FR', 'VITE_BC_BRAND_WHATSAPP_HREF',
  'VITE_BC_BRAND_YOUTUBE_HREF', 'VITE_BC_BRAND_YOUTUBE_LABEL',
]

describe('R24 provision pack boots as written (gap-hunt #2)', () => {
  test('empty SMTP + catcher ack passes the production mail boot guard', async () => {
    const prov = await loadProvision()
    expect(prov.validateProvisionArgs(BASE_ARGS)).toEqual([])
    const { env, checklist } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const vars = parseEnv(env)
    // No TODO host: a non-empty placeholder blocks compose's mailpit
    // fallback and production refuses to boot.
    for (const key of ['BC_SMTP_HOST', 'BC_SMTP_PORT', 'BC_SMTP_USER', 'BC_SMTP_PASS', 'BC_SMTP_FROM']) {
      expect(vars[key]).toBe('')
    }
    expect(vars.BC_SMTP_MODE).toBe('catcher')
    expect(vars.MAIL_CATCHER_ACK).toBe('true')
    expect(env).not.toContain('TODO-smtp')
    // Simulate the compose nested interpolation: empty BC_SMTP_* +
    // ack set -> internal mailpit catcher values.
    const ack = parseMailCatcherAck(vars.MAIL_CATCHER_ACK)
    const smtp = {
      host: vars.BC_SMTP_HOST || (ack ? 'mailpit' : ''),
      port: Number(vars.BC_SMTP_PORT) || (ack ? 1025 : undefined),
      user: vars.BC_SMTP_USER || (ack ? 'mailpit' : ''),
      pass: vars.BC_SMTP_PASS || (ack ? 'mailpit' : ''),
      from: vars.BC_SMTP_FROM || (ack ? 'no-reply@fleetrent.local' : ''),
      declaredMode: vars.BC_SMTP_MODE,
    }
    expect(productionMailBootError({ isProduction: true, catcherAcknowledged: ack, smtp })).toBeNull()
    const health = mailHealthState(smtp, ack)
    expect(health.state).toBe('catcher')
    expect(health.catcherAcknowledged).toBe(true)
    expect(health.deliversToRealInboxes).toBe(false)
    // The ack is load-bearing: without it the same shape refuses.
    expect(productionMailBootError({ isProduction: true, catcherAcknowledged: false, smtp }))
      .toContain('MAIL_CATCHER_ACK')
    // Checklist order: SMTP decision and brand fill BEFORE deploy.
    expect(checklist.indexOf('## 2. SMTP decision BEFORE deploy'))
      .toBeLessThan(checklist.indexOf('Deploy ONCE'))
    expect(checklist.indexOf('VITE_BC_BRAND_*'))
      .toBeLessThan(checklist.indexOf('Deploy ONCE'))
    expect(checklist).toContain('deploy-verify')
    expect(checklist).toContain('never set it to false')
  })

  test('deploy-verify env assertions hold on the pack shape', async () => {
    const prov = await loadProvision()
    const { env } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const vars = parseEnv(env)
    // env.price: ruled founding terms, never the unruled-1000 class.
    expect(vars.BC_SUBSCRIPTION_PRICE_RULED).toBe('true')
    expect(vars.BC_SUBSCRIPTION_SETUP_MAD).toBe('0')
    expect(vars.BC_SUBSCRIPTION_MONTHLY_MAD).toBe('149')
    // Env trio: ack present (never false) + backup stamp wired.
    expect(vars.MAIL_CATCHER_ACK).toBe('true')
    expect(vars.BC_BACKUP_STAMP_FILE).toBe('/bookcars/backend/logs/backup-last-at.txt')
    expect(vars.BC_BACKUP_MAX_AGE_HOURS).toBe('36')
    expect('BC_BACKUP_LAST_AT' in vars).toBe(true)
    // R29 bake-only stamp: the pack emits the GIT_COMMIT build arg
    // only; a runtime BC_GIT_COMMIT stamps nothing and is not emitted.
    expect('GIT_COMMIT' in vars).toBe(true)
    expect('BC_GIT_COMMIT' in vars).toBe(false)
    // R27 (gap-hunt #5): the checklist emits the runnable backup-job
    // env block + command; those job vars stay OUT of the app env
    // file so the compose-parity allowlist below stays empty (the
    // app only reads the stamp, the job writes it).
    const { checklist } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    expect(checklist).toContain('BC_BACKUP_DIR=/backups')
    expect(checklist).toContain('BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars')
    expect(checklist).toContain('BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt')
    expect(checklist).toContain('node scripts/backup.mjs')
    expect(checklist).toContain('--allow-missing-files')
    expect('BC_BACKUP_CDN_DIR' in vars).toBe(false)
    expect('BC_BACKUP_DIR' in vars).toBe(false)
    // env.brand23: every key emitted (values are the operator's to
    // fill; required identity keys already carry real values here).
    for (const key of BRAND23) {
      expect(Object.prototype.hasOwnProperty.call(vars, key)).toBe(true)
    }
  })
})

describe('R24 provision <-> compose <-> Dockerfile parity (gap-hunt #3)', () => {
  test('every emitted var is forwarded/consumed, allowlist empty', async () => {
    const prov = await loadProvision()
    const { env } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const emitted = Object.keys(parseEnv(env))
    const compose = read('docker-compose.prod.yml')
    const dockerfile = read('frontend/Dockerfile')
    // Operator-only vars that compose legitimately never reads.
    // Empty on purpose: adding one here needs a written reason.
    const OPERATOR_ONLY: string[] = []
    const unconsumed = emitted.filter((key) => !OPERATOR_ONLY.includes(key)
      && !compose.includes('${' + key)
      && !dockerfile.includes('ARG ' + key))
    expect(unconsumed).toEqual([])
  })

  test('compose forwards the previously dropped backend vars', () => {
    const compose = read('docker-compose.prod.yml')
    const forwarded = [
      'BC_ADMIN_EMAIL', 'GIT_COMMIT', 'BC_BASE_CURRENCY',
      'BC_DEFAULT_LANGUAGE', 'BC_TIMEZONE', 'BC_WHATSAPP_CLAIM_EXPIRY_DAYS',
      'BC_SUBSCRIPTION_MONTHLY_MAD', 'BC_SUBSCRIPTION_SETUP_MAD',
      'BC_SUBSCRIPTION_CURRENCY', 'BC_SUBSCRIPTION_TRIAL_DAYS',
      'BC_SUBSCRIPTION_GRACE_DAYS', 'BC_SUBSCRIPTION_ENFORCEMENT',
      'BC_SUBSCRIPTION_PRICE_RULED', 'BC_PLATFORM_ENTITY_NAME',
      'BC_PLATFORM_ENTITY_ICE', 'BC_PLATFORM_ENTITY_RC',
      'BC_PLATFORM_ENTITY_IF', 'BC_PLATFORM_ENTITY_PATENTE',
      'BC_PLATFORM_ENTITY_ADDRESS', 'BC_PLATFORM_ENTITY_CITY',
      'BC_PLATFORM_ACCOUNT_HOLDER', 'BC_PLATFORM_BANK_NAME',
      'BC_PLATFORM_RIB', 'BC_LEGAL_REVIEWED', 'BC_BACKUP_STAMP_FILE',
      'MAIL_CATCHER_ACK', 'BC_SMTP_MODE',
    ]
    for (const key of forwarded) {
      expect(compose).toContain(key + ': ${' + key)
    }
    // Defaults reproduce current prod/code defaults when unset, so
    // forwarding changes nothing for the pilot stack.
    expect(compose).toContain('BC_SUBSCRIPTION_MONTHLY_MAD: ${BC_SUBSCRIPTION_MONTHLY_MAD:-149}')
    expect(compose).toContain('BC_SUBSCRIPTION_PRICE_RULED: ${BC_SUBSCRIPTION_PRICE_RULED:-true}')
    expect(compose).toContain('BC_TIMEZONE: ${BC_TIMEZONE:-Africa/Casablanca}')
  })

  test('brand23 keys match across provision, compose, Dockerfile, brandCore', async () => {
    const prov = await loadProvision()
    const { env } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const emittedBrand = Object.keys(parseEnv(env))
      .filter((key) => key.startsWith('VITE_BC_BRAND_')).sort()
    const compose = read('docker-compose.prod.yml')
    const composeBrand = [...new Set(
      [...compose.matchAll(/\$\{(VITE_BC_BRAND_[A-Z0-9_]+)/g)].map((m) => m[1]),
    )].sort()
    const dockerfile = read('frontend/Dockerfile')
    const dockerBrand = [...new Set(
      [...dockerfile.matchAll(/^ARG (VITE_BC_BRAND_[A-Z0-9_]+)=/gm)].map((m) => m[1]),
    )].sort()
    const brandCore = read('frontend/src/config/brandCore.ts')
    const coreBrand = [...new Set(
      [...brandCore.matchAll(/(VITE_BC_BRAND_[A-Z0-9_]+)/g)].map((m) => m[1]),
    )].sort()
    const expected = [...BRAND23].sort()
    expect(emittedBrand).toEqual(expected)
    expect(composeBrand).toEqual(expected)
    expect(dockerBrand).toEqual(expected)
    // brandCore reads a subset by name (the rest via REQUIRED list /
    // dynamic empty-fleet keys); it must never read an unwired key.
    for (const key of coreBrand) {
      expect(expected).toContain(key)
    }
    // AR/ES empty-fleet reaches the build (ARG + ENV + compose arg).
    for (const lang of ['AR', 'ES']) {
      expect(dockerfile).toContain('ARG VITE_BC_BRAND_EMPTY_FLEET_' + lang + '=')
      expect(dockerfile).toContain(
        'ENV VITE_BC_BRAND_EMPTY_FLEET_' + lang + '=$VITE_BC_BRAND_EMPTY_FLEET_' + lang,
      )
      expect(compose).toContain('VITE_BC_BRAND_EMPTY_FLEET_' + lang + ': ${VITE_BC_BRAND_EMPTY_FLEET_' + lang)
    }
  })

  test('generated JWT/cookie secrets are not dead text', async () => {
    const prov = await loadProvision()
    const { env, checklist } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const vars = parseEnv(env)
    // Pack emits no BC_JWT_SECRET/BC_COOKIE_SECRET lines: compose
    // wires them from Coolify magic vars, so pack values would be
    // ignored and "rotating" them would rotate nothing.
    expect('BC_JWT_SECRET' in vars).toBe(false)
    expect('BC_COOKIE_SECRET' in vars).toBe(false)
    expect('SERVICE_PASSWORD_MONGO' in vars).toBe(true)
    const compose = read('docker-compose.prod.yml')
    expect(compose).toContain('BC_JWT_SECRET: ${SERVICE_BASE64_64_JWT}')
    expect(compose).toContain('BC_COOKIE_SECRET: ${SERVICE_BASE64_64_COOKIE}')
    expect(env).toContain('SERVICE_BASE64_64_JWT')
    expect(checklist).toContain('SERVICE_BASE64_64_COOKIE')
  })

  test('--email wires the public contact inbox, admin stays admin', async () => {
    const prov = await loadProvision()
    const { env } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    const vars = parseEnv(env)
    expect(vars.BC_ADMIN_EMAIL).toBe('owner@agency.example.co.ma')
    expect(vars.BC_CONTACT_EMAIL).toBe('contact@agency.example.co.ma')
    expect(vars.VITE_BC_CONTACT_EMAIL).toBe('contact@agency.example.co.ma')
    expect(vars.VITE_BC_BRAND_EMAIL).toBe('contact@agency.example.co.ma')
  })
})

describe('R24 provision edges (gap-hunt #11)', () => {
  test('unknown, duplicate, valueless and positional flags fail loud', async () => {
    const prov = await loadProvision()
    expect(() => prov.parseArgs(['--whatsap', '123'])).toThrow(/unknown flag --whatsap/)
    expect(() => prov.parseArgs(['--slug', 'a2', '--slug', 'a3'])).toThrow(/duplicate flag --slug/)
    expect(() => prov.parseArgs(['--slug'])).toThrow(/--slug needs a value/)
    expect(() => prov.parseArgs(['--slug', '--brand', 'X'])).toThrow(/--slug needs a value/)
    expect(() => prov.parseArgs(['agency2'])).toThrow(/unexpected argument/)
    expect(prov.parseArgs(['--slug', 'a2', '--cookie-domain', 'example.co.ma']))
      .toEqual({ slug: 'a2', 'cookie-domain': 'example.co.ma' })
    // Direct validateProvisionArgs callers get the same loud failure.
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, whatsap: '123' }).join(' '))
      .toContain('unknown flag --whatsap')
  })

  test('env-file injection values are rejected, never written', async () => {
    const prov = await loadProvision()
    const injected = { ...BASE_ARGS, brand: 'Agency\nBC_ADMIN_EMAIL=attacker@example.com' }
    expect(prov.validateProvisionArgs(injected).join(' ')).toContain('line breaks')
    const crlf = { ...BASE_ARGS, address: '1 Rue\r\nMAIL_CATCHER_ACK=false' }
    expect(prov.validateProvisionArgs(crlf).join(' ')).toContain('line breaks')
    const hash = { ...BASE_ARGS, city: '#Tanger' }
    expect(prov.validateProvisionArgs(hash).join(' ')).toContain('start with #')
    expect(prov.validateProvisionArgs(BASE_ARGS)).toEqual([])
  })

  test('cookie domain is registrable, never a public suffix', async () => {
    const prov = await loadProvision()
    expect(prov.cookieDomainForDomain('agency.example.co.ma')).toBe('example.co.ma')
    expect(prov.cookieDomainForDomain('example.co.ma')).toBe('example.co.ma')
    expect(prov.cookieDomainForDomain('agency.example.com')).toBe('example.com')
    expect(prov.cookieDomainForDomain('example.com')).toBe('example.com')
    expect(prov.cookieDomainForDomain('shop.example.co.uk')).toBe('example.co.uk')
    const { env } = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    expect(parseEnv(env).BC_AUTH_COOKIE_DOMAIN).toBe('example.co.ma')
    // Explicit override: public suffix and unrelated parent rejected.
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, 'cookie-domain': 'co.ma' }).join(' '))
      .toContain('public suffix')
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, 'cookie-domain': 'other.com' }).join(' '))
      .toContain('parent of it')
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, 'cookie-domain': 'example.co.ma' }))
      .toEqual([])
  })

  test('domain labels are real hostnames', async () => {
    const prov = await loadProvision()
    for (const domain of ['a..com', '-.com', '-agency.com', 'agency-.com', 'agency', 'agency.c']) {
      expect(prov.validateProvisionArgs({ ...BASE_ARGS, domain }).join(' '))
        .toContain('--domain is required')
    }
    expect(prov.validateProvisionArgs({ ...BASE_ARGS, domain: 'agency-2.example.ma' }))
      .toEqual([])
  })

  test('phone-only WhatsApp fallback is warned in the checklist', async () => {
    const prov = await loadProvision()
    const fallback = prov.buildProvisionFiles(BASE_ARGS, { mongoPassword: 'fixture' })
    expect(fallback.checklist).toContain('WhatsApp link reuses the phone number')
    const explicit = prov.buildProvisionFiles(
      { ...BASE_ARGS, whatsapp: '+212600000001' },
      { mongoPassword: 'fixture' },
    )
    expect(explicit.checklist).not.toContain('WhatsApp link reuses the phone number')
  })
})
