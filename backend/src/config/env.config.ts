import path from 'node:path'
import process from 'node:process'
import { Document, Types } from 'mongoose'
import { CookieOptions } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import * as helper from '../utils/helper'
import { parseWhatsAppClaimExpiryDays } from '../utils/whatsappClaim'
import { mailHealthState, parseMailCatcherAck, productionMailBootError } from '../utils/commercial'

/**
 * Get environment variable value.
 *
 * @param {string} name
 * @param {?boolean} [required]
 * @param {?string} [defaultValue]
 * @returns {string}
 */
export const __env__ = (name: string, required?: boolean, defaultValue?: string): string => {
  const value = process.env[name]
  if (required && !value) {
    throw new Error(`'${name}' not found`)
  }
  if (!value) {
    return defaultValue || ''
  }
  return String(value)
}

/**
 * ISO 639-1 language codes supported
 * https://en.wikipedia.org/wiki/List_of_ISO_639-1_codes
 *
 * @type {string[]}
 */
export const LANGUAGES = [
  'en',
  'fr',
  'es',
  'ar',
]

/**
 * Name of the field used for TTL (Time-To-Live) index expiration.
 * MongoDB automatically deletes documents when the date in this field is reached.
 * 
 * @constant
 * @type {string}
 */
export const expireAt = 'expireAt'

/**
 * Website Name.
 *
 * @type {string}
 */
export const WEBSITE_NAME = __env__('BC_WEBSITE_NAME', false, 'Gestion Auto')

/**
 * R30 rename-ready: document-number prefix for NEW booking references
 * and invoice numbers (BC_DOCUMENT_PREFIX, default 'GA' = today's
 * GA-YYYYMMDD-0001 / GA-YYYY-000001). A rename changes this one env
 * value; already-issued documents are never renumbered. Sanitised to
 * 1-8 uppercase alphanumerics so a bad env value cannot corrupt the
 * numbering format — anything else falls back to 'GA'.
 */
const documentPrefixRaw = __env__('BC_DOCUMENT_PREFIX', false, 'GA').trim().toUpperCase()
export const DOCUMENT_PREFIX = /^[A-Z0-9]{1,8}$/.test(documentPrefixRaw) ? documentPrefixRaw : 'GA'

/**
 * Commercial P0 (17 Dec 2026) — platform subscription / invoicing
 * entity / SMTP-mode / go-live config. All optional with honest
 * defaults: founding price 149 MAD/mo ruled for the start 19 Dec
 * 2026 (money collection later), setup waived for the first agencies
 * (default 0), enforcement is warn/report only unless explicitly set
 * to 'enforce', and entity/RIB placeholders stay empty — no ICE/RC/
 * RIB is ever invented. Parsing lives in utils/commercial.ts.
 */
export const SUBSCRIPTION_MONTHLY_MAD = __env__('BC_SUBSCRIPTION_MONTHLY_MAD', false, '149')
export const SUBSCRIPTION_SETUP_MAD = __env__('BC_SUBSCRIPTION_SETUP_MAD', false, '0')
export const SUBSCRIPTION_CURRENCY = __env__('BC_SUBSCRIPTION_CURRENCY', false, '')
export const SUBSCRIPTION_TRIAL_DAYS = __env__('BC_SUBSCRIPTION_TRIAL_DAYS', false, '30')
export const SUBSCRIPTION_GRACE_DAYS = __env__('BC_SUBSCRIPTION_GRACE_DAYS', false, '14')
export const SUBSCRIPTION_ENFORCEMENT = __env__('BC_SUBSCRIPTION_ENFORCEMENT', false, 'warn')
export const SUBSCRIPTION_PRICE_RULED = __env__('BC_SUBSCRIPTION_PRICE_RULED', false, 'true')
export const PLATFORM_ENTITY_NAME = __env__('BC_PLATFORM_ENTITY_NAME', false, '')
export const PLATFORM_ENTITY_ICE = __env__('BC_PLATFORM_ENTITY_ICE', false, '')
export const PLATFORM_ENTITY_RC = __env__('BC_PLATFORM_ENTITY_RC', false, '')
export const PLATFORM_ENTITY_IF = __env__('BC_PLATFORM_ENTITY_IF', false, '')
export const PLATFORM_ENTITY_PATENTE = __env__('BC_PLATFORM_ENTITY_PATENTE', false, '')
export const PLATFORM_ENTITY_ADDRESS = __env__('BC_PLATFORM_ENTITY_ADDRESS', false, '')
export const PLATFORM_ENTITY_CITY = __env__('BC_PLATFORM_ENTITY_CITY', false, '')
export const PLATFORM_ACCOUNT_HOLDER = __env__('BC_PLATFORM_ACCOUNT_HOLDER', false, '')
export const PLATFORM_BANK_NAME = __env__('BC_PLATFORM_BANK_NAME', false, '')
export const PLATFORM_RIB = __env__('BC_PLATFORM_RIB', false, '')
/** Operator declaration: 'catcher' (mailpit-style capture) or 'real'. */
export const SMTP_MODE = __env__('BC_SMTP_MODE', false, '')
export const LEGAL_REVIEWED = __env__('BC_LEGAL_REVIEWED', false, 'false')
/** ISO timestamp of the last verified backup (stamped by scripts/backup.mjs only after a verified restore drill). */
export const BACKUP_LAST_AT = __env__('BC_BACKUP_LAST_AT', false, '')
/** Optional stamp file written by the backup job; /health reads it when BC_BACKUP_LAST_AT is empty, so a scheduled backup needs no redeploy to become visible. */
export const BACKUP_STAMP_FILE = __env__('BC_BACKUP_STAMP_FILE', false, '')
/** Hours after which /health and the pre-flight call the backup stale (default 36, clamped in utils/backupHealth). */
export const BACKUP_MAX_AGE_HOURS = __env__('BC_BACKUP_MAX_AGE_HOURS', false, '36')
/** R33 health watchdog alert recipient; empty = agency owner, then BC_ADMIN_EMAIL (utils/healthWatchdog). */
export const HEALTH_ALERT_EMAIL = __env__('BC_HEALTH_ALERT_EMAIL', false, '')
/** R33 health watchdog mode: '' = on in production only, 'on' forces, 'off' disables. */
export const HEALTH_WATCHDOG = __env__('BC_HEALTH_WATCHDOG', false, '')

/**
 * Base currency. Default is USD.
 *
 * @type {string}
 */
export const BASE_CURRENCY = __env__('BC_BASE_CURRENCY', false, 'MAD')

/**
 * R16 P3-3 — days after which an undecided (Pending) WhatsApp payment
 * declaration is stale: staff see a stale flag in the queue and the
 * customer may declare again (the stale claim moves to the explicit
 * refund-owed / needs-review state, never silently rejected).
 * Default 7, clamped 1..90. See utils/whatsappClaim.ts.
 */
export const WHATSAPP_CLAIM_EXPIRY_DAYS = parseWhatsAppClaimExpiryDays(__env__('BC_WHATSAPP_CLAIM_EXPIRY_DAYS', false, '7'))

/**
 * Indicate whether we are in CI environment or not.
 *
 * @type {boolean}
 */
export const CI = helper.StringToBoolean(__env__('BC_CI', false, 'false'))

/**
 * Number of documents to process per batch when deleting obsolete language values.
 * This helps avoid large memory usage and improves performance during deletions.
 * Default is 1000.
 *
 * @type {number}
 */
let batchSize = Number.parseInt(__env__('BC_BATCH_SIZE', false, '1000'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(batchSize)) {
  batchSize = 1000
}
batchSize = batchSize < 1 ? 1 : batchSize
export const BATCH_SIZE = batchSize

/**
 * Server Port. Default is 4002.
 *
 * @type {number}
 */
let port = Number.parseInt(__env__('BC_PORT', false, '4002'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(port)) {
  port = 4002
}
port = port < 1 ? 1 : port
port = port > 65535 ? 65535 : port
export const PORT = port

/**
 * Indicate whether HTTPS is enabled or not.
 *
 * @type {boolean}
 */
export const HTTPS = helper.StringToBoolean(__env__('BC_HTTPS'))

/**
 * Private SSL key filepath.
 *
 * @type {string}
 */
export const PRIVATE_KEY = __env__('BC_PRIVATE_KEY', HTTPS)

/**
 * Private SSL certificate filepath.
 *
 * @type {string}
 */
export const CERTIFICATE = __env__('BC_CERTIFICATE', HTTPS)

/**
 * MongoDB replica set URI. Replica set support is required for transactional booking reservations.
 *
 * @type {string}
 */
export const DB_URI = __env__('BC_DB_URI', false, 'mongodb://127.0.0.1:27017/bookcars?authSource=admin&appName=bookcars&replicaSet=rs0')

/**
 * Indicate whether MongoDB SSL is enabled or not.
 *
 * @type {boolean}
 */
export const DB_SSL = helper.StringToBoolean(__env__('BC_DB_SSL', false, 'false'))

/**
 * MongoDB SSL certificate filepath.
 *
 * @type {string}
 */
export const DB_SSL_CERT = __env__('BC_DB_SSL_CERT', DB_SSL)

/**
 * MongoDB SSL CA certificate filepath.
 *
 * @type {string}
 */
export const DB_SSL_CA = __env__('BC_DB_SSL_CA', DB_SSL)

/**
 * Indicate whether MongoDB debug is enabled or not.
 *
 * @type {boolean}
 */
export const DB_DEBUG = helper.StringToBoolean(__env__('BC_DB_DEBUG', false, 'false'))

/**
 * Redis server connection URI.
 *
 * @type {string}
 */
export const REDIS_URL = __env__('BC_REDIS_URL', false, 'redis://127.0.0.1:6379')

/**
 * Rate Limiter Capacity (maximum token bucket size). Default is 10.
 *
 * @type {number}
 */
let rateLimitCapacity = Number.parseInt(__env__('BC_RATE_LIMIT_CAPACITY', false, '10'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(rateLimitCapacity)) {
  rateLimitCapacity = 10
}
rateLimitCapacity = rateLimitCapacity < 1 ? 1 : rateLimitCapacity
export const RATE_LIMIT_CAPACITY = rateLimitCapacity

/**
 * Rate Limiter Refill Rate in milliseconds per token. Default is 2000ms.
 *
 * @type {number}
 */
let rateLimitRefillRateMs = Number.parseInt(__env__('BC_RATE_LIMIT_REFILL_RATE_MS', false, '2000'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(rateLimitRefillRateMs)) {
  rateLimitRefillRateMs = 2000
}
rateLimitRefillRateMs = rateLimitRefillRateMs < 1 ? 1 : rateLimitRefillRateMs
export const RATE_LIMIT_REFILL_RATE_MS = rateLimitRefillRateMs

/**
 * Cookie secret. It should at least be 32 characters long, but the longer the better.
 * R13-COOKIE — required, no default: a dropped var used to boot fine
 * and sign auth cookies with the public literal 'bookcars'.
 *
 * @type {string}
 */
export const COOKIE_SECRET = __env__('BC_COOKIE_SECRET', true)

/**
 * Authentication cookie domain.
 * Default is localhost.
 *
 * @type {string}
 */
export const AUTH_COOKIE_DOMAIN = __env__('BC_AUTH_COOKIE_DOMAIN', false, 'localhost')

/**
 * Cookie options.
 *
 * On production, authentication cookies are httpOnly, signed, secure and strict sameSite.
 * This will prevent XSS attacks by not allowing access to the cookie via JavaScript.
 * This will prevent CSRF attacks by not allowing the browser to send the cookie along with cross-site requests.
 * This will prevent MITM attacks by only allowing the cookie to be sent over HTTPS.
 * Authentication cookies are protected against XST attacks as well by disabling TRACE HTTP method via allowedMethods middleware.
 *
 * @type {CookieOptions}
 */
export const COOKIE_OPTIONS: CookieOptions = { httpOnly: true, secure: HTTPS, signed: true, sameSite: 'strict', domain: AUTH_COOKIE_DOMAIN }

/**
 * frontend authentication cookie name.
 *
 * @type {"bc-x-access-token-frontend"}
 */
export const FRONTEND_AUTH_COOKIE_NAME = 'bc-x-access-token-frontend'

/**
 * Admin authentication cookie name.
 *
 * @type {"bc-x-access-token-frontend"}
 */
export const ADMIN_AUTH_COOKIE_NAME = 'bc-x-access-token-admin'

/**
 * Mobile App and unit tests authentication header name.
 *
 * @type {"x-access-token"}
 */
export const X_ACCESS_TOKEN = 'x-access-token'

/**
 * JWT secret. It should at least be 32 characters long, but the longer the better.
 *
 * @type {string}
 */
export const JWT_SECRET = __env__('BC_JWT_SECRET', true)

/**
 * R35 (gap-hunt #1) - optional dedicated key material for encrypting
 * TOTP secrets at rest. Empty (the default) derives the key from the
 * JWT secret via HKDF, so existing copies enrol with no new env.
 * Setting/rotating it invalidates enrolled TOTP secrets (recovery
 * codes still work, then re-enrol).
 *
 * @type {string}
 */
export const TWO_FACTOR_ENCRYPTION_KEY = __env__('BC_TWO_FACTOR_ENCRYPTION_KEY', false, '')

/**
 * R36 (gap-hunt #8) - copy fleet registry heartbeat, DARK by
 * default. BC_FLEET_REGISTRY_ENABLED must be exactly 'true' AND
 * BC_FLEET_REGISTRY_URL set before anything is sent; the
 * phone-home consent shape is the owner's ruling and is still
 * owed, so no client copy enables this until it is ruled.
 * BC_COPY_SLUG is the operator-assigned copy identifier (no
 * agency PII). BC_FLEET_REGISTRY_TOKEN authenticates the copy
 * to the operator's registry when enabled.
 */
export const FLEET_REGISTRY_ENABLED = __env__('BC_FLEET_REGISTRY_ENABLED', false, 'false')
export const FLEET_REGISTRY_URL = __env__('BC_FLEET_REGISTRY_URL', false, '')
export const FLEET_REGISTRY_TOKEN = __env__('BC_FLEET_REGISTRY_TOKEN', false, '')
export const COPY_SLUG = __env__('BC_COPY_SLUG', false, '')

/**
 * JWT expiration in seconds. Default is 86400 seconds (1 day).
 *
 * @type {number}
 */
let jwtExpireAt = Number.parseInt(__env__('BC_JWT_EXPIRE_AT', false, '86400'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(jwtExpireAt)) {
  jwtExpireAt = 86400
}
jwtExpireAt = jwtExpireAt < 60 ? 60 : jwtExpireAt
export const JWT_EXPIRE_AT = jwtExpireAt

/**
 * Validation Token expiration in seconds. Default is 86400 seconds (1 day).
 *
 * @type {number}
 */
let tokenExpireAt = Number.parseInt(__env__('BC_TOKEN_EXPIRE_AT', false, '86400'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(tokenExpireAt)) {
  tokenExpireAt = 86400
}
tokenExpireAt = tokenExpireAt < 60 ? 60 : tokenExpireAt
export const TOKEN_EXPIRE_AT = tokenExpireAt

/**
 * SMTP host.
 *
 * @type {string}
 */
export const SMTP_HOST = __env__('BC_SMTP_HOST', true)

/**
 * SMTP port.
 *
 * @type {number}
 */
const smtpPort = Number.parseInt(__env__('BC_SMTP_PORT', true), 10)
// R13-ROB-02 — required var with no default: fail boot loudly on a
// non-numeric value instead of feeding NaN to the mail transporter.
if (!Number.isFinite(smtpPort)) {
  throw new Error('BC_SMTP_PORT must be a valid number')
}
export const SMTP_PORT = smtpPort

/**
 * SMTP username.
 *
 * @type {string}
 */
export const SMTP_USER = __env__('BC_SMTP_USER', true)

/**
 * SMTP password.
 *
 * @type {string}
 */
export const SMTP_PASS = __env__('BC_SMTP_PASS', true)

/**
 * SMTP from email.
 *
 * @type {string}
 */
export const SMTP_FROM = __env__('BC_SMTP_FROM', true)

/**
 * Indicate whether user accounts should be automatically verified upon signup.
 * This is useful for local development and testing purposes.
 *
 * @type {boolean}
 */
export const AUTO_VERIFY_ON_SIGNUP = helper.StringToBoolean(__env__('BC_AUTO_VERIFY_ON_SIGNUP', false, 'false'))

/**
 * Round 6 (29 Dec 2026) - production mail fail-loud. MAIL_CATCHER_ACK
 * is the operator's explicit acknowledgement that production mail is
 * captured by the internal mailpit and NOT delivered (reset/activation
 * included). Without real SMTP vars and without the ack, production
 * refuses to boot instead of silently swallowing account mail.
 * Dev/test keep the mailpit catcher unchanged (guard is prod-only).
 */
export const MAIL_CATCHER_ACK = parseMailCatcherAck(__env__('MAIL_CATCHER_ACK', false, ''))
const mailShape = {
  host: SMTP_HOST,
  port: SMTP_PORT,
  user: SMTP_USER,
  pass: SMTP_PASS,
  from: SMTP_FROM,
  ci: CI,
  declaredMode: SMTP_MODE,
  autoVerifyOnSignup: AUTO_VERIFY_ON_SIGNUP,
}
export const MAIL_HEALTH = mailHealthState(mailShape, MAIL_CATCHER_ACK)
const mailBootError = productionMailBootError({
  isProduction: process.env.NODE_ENV === 'production',
  ci: CI,
  catcherAcknowledged: MAIL_CATCHER_ACK,
  smtp: mailShape,
})
if (mailBootError) {
  throw new Error(mailBootError)
}
if (process.env.NODE_ENV === 'production' && MAIL_HEALTH.state !== 'ok') {
  console.warn(
    '[mail] WARNING production mail state=' + MAIL_HEALTH.state
    + ' acknowledged via MAIL_CATCHER_ACK: password-reset/activation '
    + 'email is captured locally and NOT delivered to real inboxes. '
    + 'Set real BC_SMTP_* vars and unset MAIL_CATCHER_ACK to fix.',
  )
}

/**
 * CDN root folder path.
 *
 * @type {string}
 */
export const CDN_ROOT = __env__('BC_CDN_ROOT', false, '/var/www/cdn')

/**
 * Users' cdn folder path.
 *
 * @type {string}
 */
export const CDN_USERS = __env__('BC_CDN_USERS', true)

/**
 * Users' temp cdn folder path.
 *
 * @type {string}
 */
export const CDN_TEMP_USERS = __env__('BC_CDN_TEMP_USERS', true)

/**
 * Cars' cdn folder path.
 *
 * @type {string}
 */
export const CDN_CARS = __env__('BC_CDN_CARS', true)

/**
 * Cars' temp cdn folder path.
 *
 * @type {string}
 */
export const CDN_TEMP_CARS = __env__('BC_CDN_TEMP_CARS', true)

/**
 * Locations' cdn folder path.
 *
 * @type {string}
 */
export const CDN_LOCATIONS = __env__('BC_CDN_LOCATIONS', true)

/**
 * Locations' temp cdn folder path.
 *
 * @type {string}
 */
export const CDN_TEMP_LOCATIONS = __env__('BC_CDN_TEMP_LOCATIONS', true)

/**
 * Contracts' cdn folder path.
 *
 * @type {string}
 */
export const CDN_CONTRACTS = __env__('BC_CDN_CONTRACTS', true)

/**
 * Contracts' temp cdn folder path.
 *
 * @type {string}
 */
export const CDN_TEMP_CONTRACTS = __env__('BC_CDN_TEMP_CONTRACTS', true)

/**
 * Licenses' cdn folder path.
 *
 * @type {string}
 */
export const CDN_LICENSES = __env__('BC_CDN_LICENSES', true)

/**
 * Licenses' temp cdn folder path.
 *
 * @type {string}
 */
export const CDN_TEMP_LICENSES = __env__('BC_CDN_TEMP_LICENSES', true)

/**
 * Maintenance receipts' cdn folder path.
 *
 * @type {string}
 */
export const CDN_MAINTENANCE = __env__('BC_CDN_MAINTENANCE', true)

/**
 * Maintenance receipts' temp cdn folder path.
 *
 * @type {string}
 */
export const CDN_TEMP_MAINTENANCE = __env__('BC_CDN_TEMP_MAINTENANCE', true)

/**
 * Client identity documents' cdn folder path (GA-PAR-04). Private store:
 * like contracts/licenses/maintenance it is never served statically — files
 * are only delivered through the authenticated, agency-scoped
 * documentController download. Derived as a sibling of the licenses store
 * so no new environment variable is required.
 *
 * @type {string}
 */
export const CDN_CLIENT_DOCUMENTS = path.join(path.dirname(CDN_LICENSES), 'client-documents')

/**
 * Private car-documents store (F5b, W2-14). Same pattern as
 * CDN_CLIENT_DOCUMENTS: a sibling of the licenses store, so no new
 * environment variable is required. The files in it are only delivered
 * through the authenticated, agency-scoped documentController download.
 *
 * @type {string}
 */
export const CDN_CAR_DOCUMENTS = path.join(path.dirname(CDN_LICENSES), 'car-documents')

/**
 * Private car-photo originals store (R33, gap-hunt #2). Uploaded
 * cover/gallery originals are preserved byte-identical here and
 * are NEVER served statically; only the bounded WebP derivatives
 * in CDN_CARS are public. Derived as a sibling of the public cars
 * store so no new environment variable is required (same pattern
 * as CDN_CAR_DOCUMENTS) and the existing CDN volume/backup covers
 * it.
 *
 * @type {string}
 */
export const CDN_CARS_PRIVATE = path.join(path.dirname(CDN_CARS), 'cars-private')

/**
 * Private avatar-originals store (R34, gap-hunt #1). Uploaded
 * user/supplier avatar originals are preserved byte-identical here
 * and are NEVER served statically; only the bounded WebP
 * derivatives in CDN_USERS are public. Derived as a sibling of the
 * public users store so no new environment variable is required
 * (same pattern as CDN_CARS_PRIVATE) and the existing CDN
 * volume/backup covers it.
 *
 * @type {string}
 */
export const CDN_USERS_PRIVATE = path.join(path.dirname(CDN_USERS), 'users-private')

/**
 * Private location-image originals store (R34, gap-hunt #1).
 * Uploaded location originals are preserved byte-identical here
 * and are NEVER served statically; only the bounded WebP
 * derivatives in CDN_LOCATIONS are public. Derived as a sibling
 * of the public locations store, like CDN_USERS_PRIVATE.
 *
 * @type {string}
 */
export const CDN_LOCATIONS_PRIVATE = path.join(path.dirname(CDN_LOCATIONS), 'locations-private')
/**
 * R34 gap-hunt #2 - retention REPORT thresholds in days, per
 * document kind (identity = CIN/passport scans, licence, inspection
 * media, other client documents). Report-only: these numbers only
 * decide what the retention report names as "would be eligible";
 * nothing is deleted by them. The actual retention periods are an
 * owner/legal ruling - the defaults are deliberately conservative
 * (long): identity/licence/other 1825d (5 years, the Moroccan
 * accounting horizon), inspection 1095d (3 years). Invalid or
 * non-positive values fall back to the default; clamped 30d-20y.
 *
 * @type {number}
 */
const retentionDays = (name: string, fallback: number): number => {
  const parsed = Number.parseInt(__env__(name, false, String(fallback)), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback
  }
  return Math.min(Math.max(parsed, 30), 7300)
}
export const RETENTION_IDENTITY_DAYS = retentionDays('BC_RETENTION_IDENTITY_DAYS', 1825)
export const RETENTION_LICENCE_DAYS = retentionDays('BC_RETENTION_LICENCE_DAYS', 1825)
export const RETENTION_INSPECTION_DAYS = retentionDays('BC_RETENTION_INSPECTION_DAYS', 1095)
export const RETENTION_OTHER_DAYS = retentionDays('BC_RETENTION_OTHER_DAYS', 1825)

/**
 * Allowed maintenance receipt extensions.
 *
 * @type {string[]}
 */
export const allowedMaintenanceReceiptExtensions = ['.pdf', '.jpg', '.jpeg', '.png', '.webp']

/**
 * Admin host.
 *
 * @type {string}
 */
export const ADMIN_HOST = __env__('BC_ADMIN_HOST', true)

/**
 * Frontend host.
 *
 * @type {string}
 */
export const FRONTEND_HOST = __env__('BC_FRONTEND_HOST', true)

/**
 * Extra exact CORS origins, comma-separated (26 Dec 2026, ZHO front).
 * Lets a second storefront host (zholuxurycar.ibnbatoutaweb.com) call
 * this API without switching BC_FRONTEND_HOST (which also drives
 * emailed links). Exact match only - no wildcards. Empty = old
 * behaviour (admin + frontend hosts only).
 *
 * @type {string}
 */
export const CORS_EXTRA_ORIGINS = __env__('BC_CORS_EXTRA_ORIGINS', false, '')

/**
 * Public base URL of this API, used to build links emailed to users
 * (e.g. the confirm-email link). Optional on purpose (H-006): when it is
 * not configured, no emailed API link is generated at all — the code fails
 * safe instead of building the link from the untrusted request Host header.
 *
 * @type {string}
 */
export const API_HOST = __env__('BC_API_HOST', false, '')

/**
 * Default language. Default is fr. Available options: en, fr, es, ar.
 *
 * @type {string}
 */
export const DEFAULT_LANGUAGE = __env__('BC_DEFAULT_LANGUAGE', false, 'fr')

/**
 * Default Minimum age for rental. Default is 21 years.
 *
 * @type {number}
 */
let minimumAge = Number.parseInt(__env__('BC_MINIMUM_AGE', false, '21'), 10)
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(minimumAge)) {
  minimumAge = 21
}
minimumAge = minimumAge < 18 ? 18 : minimumAge
minimumAge = minimumAge > 99 ? 99 : minimumAge
export const MINIMUM_AGE = minimumAge

/**
 * Expo push access token.
 *
 * @type {string}
 */
export const EXPO_ACCESS_TOKEN = __env__('BC_EXPO_ACCESS_TOKEN', false)

/**
 * Stripe secret key.
 *
 * @type {string}
 */
export const STRIPE_SECRET_KEY = __env__('BC_STRIPE_SECRET_KEY', false, 'STRIPE_SECRET_KEY')

let stripeSessionExpireAt = Number.parseInt(__env__('BC_STRIPE_SESSION_EXPIRE_AT', false, '3600'), 10)
// R13-ROB-02 — NaN passes both clamps below (NaN < x and NaN > x are both
// false), so a non-numeric BC_STRIPE_SESSION_EXPIRE_AT would slip through
// as NaN. Fall back to the 1-hour default first.
if (!Number.isFinite(stripeSessionExpireAt)) {
  stripeSessionExpireAt = 3600
}
stripeSessionExpireAt = stripeSessionExpireAt < 1800 ? 1800 : stripeSessionExpireAt
stripeSessionExpireAt = stripeSessionExpireAt <= 82800 ? stripeSessionExpireAt : 82800

/**
 * Stripe Checkout Session expiration in seconds. Should be at least 1800 seconds (30min) and max 82800 seconds. Default is 3600 seconds (60min, Wave 2.9).
 * NOTE: this is the CHECKOUT (Void) window only — the pay-later hold window
 * (PAY_LATER_HOLD_EXPIRE_AT, 48h) is a separate setting and is unchanged.
 * Never confuse the two.
 * If the value is lower than 1800 seconds, it wil be set to 1800 seconds.
 * If the value is greater than 82800 seconds, it wil be set to 82800 seconds.
 *
 * @type {number}
 */
export const STRIPE_SESSION_EXPIRE_AT = stripeSessionExpireAt

/**
 * Stripe webhook endpoint secret (Stripe Dashboard → Developers →
 * Webhooks → the endpoint's Signing secret). Required for signature
 * verification of Stripe webhook events (F2 / W4 GAP-04). Empty means
 * the webhook endpoint refuses every event (fail closed). The value is
 * never logged and must come from the environment — never hardcode it.
 * The handler also re-reads `BC_STRIPE_WEBHOOK_SECRET` per request
 * (see stripeController.handleStripeWebhook).
 *
 * @type {string}
 */
export const STRIPE_WEBHOOK_SECRET = __env__('BC_STRIPE_WEBHOOK_SECRET', false, '')

/**
 * Indicates whether PayPal is used in sandbox mode or production.
 *
 * @type {boolean}
 */
export const PAYPAL_SANDBOX = helper.StringToBoolean(__env__('BC_PAYPAL_SANDBOX', false, 'true'))

/**
 * PayPal client ID.
 *
 * @type {string}
 */
export const PAYPAL_CLIENT_ID = __env__('BC_PAYPAL_CLIENT_ID', false, 'PAYPAL_CLIENT_ID')

/**
 * PayPal client secret.
 *
 * @type {string}
 */
export const PAYPAL_CLIENT_SECRET = __env__('BC_PAYPAL_CLIENT_SECRET', false, 'PAYPAL_CLIENT_SECRET')

/**
 * Deploy 2026-12-14 — genuine provider-disabled mode. Cash / wire /
 * WhatsApp-confirm is the launch payment model; Stripe, PayPal and
 * reCAPTCHA may legitimately be unconfigured. Each provider has an
 * explicit flag (BC_STRIPE_ENABLED / BC_PAYPAL_ENABLED /
 * BC_RECAPTCHA_ENABLED):
 *  - flag 'false'  -> provider disabled: boot succeeds without real
 *    credentials, its endpoints fail closed (503), settings report
 *    it unconfigured. No dummy credential is ever needed.
 *  - flag 'true'   -> provider enabled: real-shaped credentials are
 *    required, boot refuses placeholder/short/shared values.
 *  - flag unset    -> enabled only when the credentials already look
 *    real; otherwise disabled (the safe default for a cash-first
 *    deployment that never set provider keys).
 * Any other flag value is a boot error. Exported pure for unit tests.
 */
export const resolveProviderEnabled = (flagName: string, flagValue: string | undefined, configured: boolean): boolean => {
  const flag = (flagValue || '').trim().toLowerCase()
  if (flag === 'true') {
    if (!configured) {
      throw new Error(`'${flagName}' is true but the provider credentials are missing or invalid; set real credentials or set '${flagName}' to false`)
    }
    return true
  }
  if (flag === 'false') {
    return false
  }
  if (flag !== '') {
    throw new Error(`'${flagName}' must be 'true' or 'false'`)
  }
  return configured
}

/**
 * Whether Stripe card payments are enabled (see above). A real key
 * carries an sk_/rk_ live/test prefix; the baked placeholder does not.
 *
 * @type {boolean}
 */
export const STRIPE_ENABLED = resolveProviderEnabled(
  'BC_STRIPE_ENABLED',
  process.env.BC_STRIPE_ENABLED,
  /^(sk|rk)_(live|test)_/.test(STRIPE_SECRET_KEY),
)

/**
 * Whether PayPal payments are enabled (see above). Real client
 * id/secret are each >= 40 chars and distinct; placeholder literals
 * and the baked shared value are neither.
 *
 * @type {boolean}
 */
export const PAYPAL_ENABLED = resolveProviderEnabled(
  'BC_PAYPAL_ENABLED',
  process.env.BC_PAYPAL_ENABLED,
  PAYPAL_CLIENT_ID.length >= 40
    && PAYPAL_CLIENT_SECRET.length >= 40
    && PAYPAL_CLIENT_ID !== PAYPAL_CLIENT_SECRET,
)

// R13-ROB-10 - a provider key left at its placeholder literal used to
// boot fine and fail only at the first payment call. In production
// that is a silent misconfiguration, so boot refuses it loudly.
// Tests and dev boot with placeholder keys, so the guard applies in
// production only (NODE_ENV === 'production'). Production sets
// NODE_ENV=production (docker-compose.prod.yml, backend/.env.docker).
// Deploy 2026-12-14: the guard now applies only to ENABLED providers
// (above). A disabled provider needs no credential at all; an enabled
// one still refuses placeholder values at boot.
if (process.env.NODE_ENV === 'production') {
  const placeholderProviderKeys: Array<{ name: string, value: string, placeholder: string, enabled: boolean }> = [
    { name: 'BC_STRIPE_SECRET_KEY', value: STRIPE_SECRET_KEY, placeholder: 'STRIPE_SECRET_KEY', enabled: STRIPE_ENABLED },
    { name: 'BC_PAYPAL_CLIENT_ID', value: PAYPAL_CLIENT_ID, placeholder: 'PAYPAL_CLIENT_ID', enabled: PAYPAL_ENABLED },
    { name: 'BC_PAYPAL_CLIENT_SECRET', value: PAYPAL_CLIENT_SECRET, placeholder: 'PAYPAL_CLIENT_SECRET', enabled: PAYPAL_ENABLED },
  ]
  for (const { name, value, placeholder, enabled } of placeholderProviderKeys) {
    if (enabled && value === placeholder) {
      throw new Error(`'${name}' is still set to its placeholder value; set a real provider key`)
    }
  }
}

/**
 * Booking expiration in seconds.
 * Bookings created from checkout with Stripe are temporary and are automatically deleted if the payment checkout session expires.
 *
 * @type {number}
 */
export const BOOKING_EXPIRE_AT = STRIPE_SESSION_EXPIRE_AT + (10 * 60)

/**
 * Pay-later hold window in seconds (GAP-C1/M1).
 * A pay-later (Pending) booking holds the car for this long after
 * checkout: the checkout stamps `expireAt` with it, the availability
 * engine treats the hold as reserving the car while it is open, and
 * the checkout sweeper voids the booking (and notifies the customer)
 * once it has passed. Default is 172800 seconds (48h). Configurable
 * via `BC_PAY_LATER_HOLD_EXPIRE_AT`, clamped to 1h–7d.
 *
 * @type {number}
 */
let payLaterHoldExpireAt = Number.parseInt(__env__('BC_PAY_LATER_HOLD_EXPIRE_AT', false, '172800'), 10)
// R13-ROB-02 — NaN passes both clamps below, so fall back to the 48-hour
// default first.
if (!Number.isFinite(payLaterHoldExpireAt)) {
  payLaterHoldExpireAt = 172800
}
payLaterHoldExpireAt = payLaterHoldExpireAt < 3600 ? 3600 : payLaterHoldExpireAt
payLaterHoldExpireAt = payLaterHoldExpireAt > 604800 ? 604800 : payLaterHoldExpireAt
export const PAY_LATER_HOLD_EXPIRE_AT = payLaterHoldExpireAt

/**
 * R3-01 — held-booking review window in seconds.
 * When the checkout sweeper holds a fully-paid booking for manual
 * review (GH-32) instead of voiding/refunding it, the booking's
 * `expireAt` is extended by this long: the TTL index would otherwise
 * delete the booking ~23 h after its original expiry (BOOKING_EXPIRE_AT, live),
 * orphaning the payments. A still-blocked booking is re-held (and
 * re-extended) when the window passes. Default is 604800 seconds (7d).
 * Configurable via `BC_HELD_BOOKING_REVIEW_EXPIRE_AT`, clamped to 1d–30d.
 * The 7-day default is packed per the gap hunt's suggestion and needs
 * the user's confirmation before deploy #16.
 *
 * @type {number}
 */
let heldBookingReviewExpireAt = Number.parseInt(__env__('BC_HELD_BOOKING_REVIEW_EXPIRE_AT', false, '604800'), 10)
// R13-ROB-02 — NaN passes both clamps below, so fall back to the 7-day
// default first.
if (!Number.isFinite(heldBookingReviewExpireAt)) {
  heldBookingReviewExpireAt = 604800
}
heldBookingReviewExpireAt = heldBookingReviewExpireAt < 86400 ? 86400 : heldBookingReviewExpireAt
heldBookingReviewExpireAt = heldBookingReviewExpireAt > 2592000 ? 2592000 : heldBookingReviewExpireAt
export const HELD_BOOKING_REVIEW_EXPIRE_AT = heldBookingReviewExpireAt

/**
 * R9-41 — abandoned admin-draft trash window in seconds.
 * An admin draft (Draft lifecycle, Pending status, no `expireAt` —
 * it never reserved the car) that has not been touched for this long
 * is trashed by the checkout sweep, so abandoned drafts do not pile
 * up forever. Drafts carrying money (Posted payments, non-void
 * invoices, a paymentIntentId / paypalOrderId / reconciliationStatus)
 * are never trashed, and a draft touched within the window is kept.
 * Default is 604800 seconds (7d). Configurable via
 * `BC_ADMIN_DRAFT_EXPIRE_AT`, clamped to 1d–30d.
 *
 * @type {number}
 */
let adminDraftExpireAt = Number.parseInt(__env__('BC_ADMIN_DRAFT_EXPIRE_AT', false, '604800'), 10)
// R13-ROB-02 — the guard the spec assumed was here was absent in this
// tree: NaN passes both clamps below, so fall back to the 7-day default
// first, like the other expire-ats.
if (!Number.isFinite(adminDraftExpireAt)) {
  adminDraftExpireAt = 604800
}
adminDraftExpireAt = adminDraftExpireAt < 86400 ? 86400 : adminDraftExpireAt
adminDraftExpireAt = adminDraftExpireAt > 2592000 ? 2592000 : adminDraftExpireAt
export const ADMIN_DRAFT_EXPIRE_AT = adminDraftExpireAt

/**
 * User expiration in seconds.
 * Non verified and active users created from checkout with Stripe are temporary and are automatically deleted if the payment checkout session expires.
 *
 *
 * @type {number}
 */
export const USER_EXPIRE_AT = BOOKING_EXPIRE_AT

/**
 * Contact email (site inbox).
 * The single allowlisted recipient for the public send-email route
 * (R13-SEC-01) — the backend ignores any caller-supplied `to`.
 * Required: boot fails loudly when unset.
 *
 * @type {string}
 */
export const CONTACT_EMAIL = __env__('BC_CONTACT_EMAIL', true)

/**
 * Admin email.
 * Required (R13-INF-02): boot fails loudly when unset instead of
 * creating an empty-email admin at setup.
 *
 * @type {string}
 */
export const ADMIN_EMAIL = __env__('BC_ADMIN_EMAIL', true)

/**
 * Google reCAPTCHA v3 secret key.
 *
 * @type {string}
 */
export const RECAPTCHA_SECRET = __env__('BC_RECAPTCHA_SECRET', false)

/**
 * Whether reCAPTCHA verification is enabled (provider-disabled mode,
 * see resolveProviderEnabled). A real secret is >= 30 chars; the
 * placeholder literal and the baked shared value are not. When
 * disabled, the contact-form route does not demand a token it could
 * never verify (the frontend ships VITE_BC_RECAPTCHA_ENABLED=false
 * until real keys land).
 *
 * @type {boolean}
 */
export const RECAPTCHA_ENABLED = resolveProviderEnabled(
  'BC_RECAPTCHA_ENABLED',
  process.env.BC_RECAPTCHA_ENABLED,
  RECAPTCHA_SECRET.length >= 30 && RECAPTCHA_SECRET !== 'RECAPTCHA_SECRET',
)

/**
 * Require server-side reCAPTCHA verification exactly when enabled.
 *
 * @type {boolean}
 */
export const RECAPTCHA_REQUIRED = RECAPTCHA_ENABLED

/**
* Minimum acceptable score for Google reCAPTCHA v3 verification (0.0 to 1.0).
* Default is 0.5.
*
* @type {number}
*/
let recaptchaMinScore = Number.parseFloat(__env__('BC_RECAPTCHA_MIN_SCORE', false, '0.5'))
// R13-ROB-02 — a non-numeric score parses to NaN and `score >= NaN` is
// always false, so every reCAPTCHA-gated action would fail. Fall back to
// the default before clamping.
if (!Number.isFinite(recaptchaMinScore)) {
  recaptchaMinScore = 0.5
}
recaptchaMinScore = recaptchaMinScore < 0 ? 0 : recaptchaMinScore
recaptchaMinScore = recaptchaMinScore > 1 ? 1 : recaptchaMinScore
export const RECAPTCHA_MIN_SCORE = recaptchaMinScore

/**
 * Timezone for cenverting dates from UTC to local time.
 * Must be a valid TZ idenfidier: https://en.wikipedia.org/wiki/List_of_tz_database_time_zones
 * Default is Africa/Casablanca.
 *
 * @type {string}
 */
export const TIMEZONE = __env__('BC_TIMEZONE', false, 'Africa/Casablanca')

/**
 * ipinfo.io API key.
 * Required for more tha, 1000 requests/day.
 *
 * @type {string}
 */
export const IPINFO_API_KEY = __env__('BC_IPINFO_API_KEY', false)

/**
 * Default ISO 2 country code ipinfo.io.
 *
 * @type {string}
 */
export const IPINFO_DEFAULT_COUNTRY = __env__('BC_IPINFO_DEFAULT_COUNTRY', false, 'US')

/**
 * The Sentry DSN (Data Source Name) used to identify your backend project.
 * Read first: ENABLE_SENTRY below defaults from it.
 *
 * @type {string}
 */
export const SENTRY_DSN_BACKEND = __env__('BC_SENTRY_DSN_BACKEND', false)

/**
 * Enables or disables Sentry error reporting. Set to true to enable.
 * NEW-P2-12 — Sentry used to default OFF even with a DSN configured,
 * so the fixed wiring reported nothing. The flag still wins when it
 * is set explicitly (including an explicit 'false' to silence a
 * configured DSN); when it is unset, Sentry follows the DSN: on with
 * a DSN, off without one. Boot never breaks on a missing DSN —
 * instrument.ts skips init without one.
 *
 * @type {boolean}
 */
export const ENABLE_SENTRY = process.env.BC_ENABLE_SENTRY !== undefined
  ? helper.StringToBoolean(__env__('BC_ENABLE_SENTRY', false, 'false'))
  : SENTRY_DSN_BACKEND !== ''

/**
 * Sentry traces sample rate.
 * Set to 1.0 to capture 100% of transactions for tracing.
 * 0.1 means 10% of transactions will be sent to Sentry.
 * 0 means no transactions will be sent to Sentry.
 * We recommend adjusting this value in production to avoid high data volume and costs.
 *
 * Learn more at
 * https://docs.sentry.io/platforms/javascript/guides/node/configuration/options/#tracesSampleRate
 * 
 * @type {number}
 */
let sentryTracesSampleRate = Number.parseFloat(__env__('BC_SENTRY_TRACES_SAMPLE_RATE', false, '1.0'))
// R13-ROB-02 — NaN passes every clamp as false, so fall back to the
// default before clamping.
if (!Number.isFinite(sentryTracesSampleRate)) {
  sentryTracesSampleRate = 1.0
}
sentryTracesSampleRate = sentryTracesSampleRate < 0 ? 0 : sentryTracesSampleRate
sentryTracesSampleRate = sentryTracesSampleRate > 1 ? 1 : sentryTracesSampleRate
export const SENTRY_TRACES_SAMPLE_RATE = sentryTracesSampleRate

/**
 * Apple Web client ID.
 *
 * @type {string}
 */
export const APPLE_CLIENT_ID_WEB = __env__('BC_APPLE_CLIENT_ID_WEB', false, 'APPLE_CLIENT_ID_WEB')

/**
 * Apple Mobile client ID.
 *
 * @type {string}
 */
export const APPLE_CLIENT_ID_MOBILE = __env__('BC_APPLE_CLIENT_ID_MOBILE', false, 'APPLE_CLIENT_ID_MOBILE')

/**
 * Google client ID.
 *
 * @type {string}
 */
export const GOOGLE_CLIENT_ID = __env__('BC_GOOGLE_CLIENT_ID', false, 'GOOGLE_CLIENT_ID')

/**
 * Google mobile app Web client ID.
 *
 * @type {string}
 */
export const GOOGLE_MOBILE_CLIENT_ID = __env__('BC_GOOGLE_MOBILE_CLIENT_ID', false, 'GOOGLE_MOBILE_CLIENT_ID')

/**
 * Facebook App ID.
 *
 * @type {string}
 */
export const FACEBOOK_APP_ID = __env__('BC_FACEBOOK_APP_ID', false, 'FACEBOOK_APP_ID')

/**
 * Facebook App Secret.
 *
 * @type {string}
 */
export const FACEBOOK_APP_SECRET = __env__('BC_FACEBOOK_APP_SECRET', false, 'FACEBOOK_APP_SECRET')

/**
 * R15 (FE A3) — production boot guard against baked/identical
 * placeholder secrets. The shipped .env.docker carried ONE short
 * value reused across cookie/JWT/Stripe/PayPal/SMTP/reCAPTCHA/Expo/
 * Facebook/IPinfo; the old guard only rejected three exact
 * placeholder literals, so that file booted. This validator names
 * variables only — never values — and runs in production only, so
 * dev/test dummy envs keep booting. Exported pure for unit tests.
 *
 * Rules: known placeholder literal per var; the same non-empty
 * value in two or more distinct secret vars; provider formats
 * (Stripe sk_/rk_, webhook whsec_ when set); minimum lengths that
 * reject the 22-char baked value (cookie/JWT >= 32 as their docs
 * already require, PayPal id/secret >= 40, reCAPTCHA >= 30 when
 * set). Optional vars left unset/placeholder-shaped for social
 * login are only checked when they carry a real-looking value,
 * except the payment/reCAPTCHA vars production requires.
 */
export interface ProductionSecretOptions {
  stripeEnabled?: boolean
  paypalEnabled?: boolean
  recaptchaEnabled?: boolean
}

export const validateProductionSecrets = (
  values: Record<string, string | undefined>,
  options: ProductionSecretOptions = {},
): string[] => {
  // Deploy 2026-12-14: a disabled provider (flag false, or unset with
  // no real credentials) is excluded from every check below - it
  // needs no credential and its placeholder/baked value is inert
  // because its endpoints fail closed. Defaults stay strict (all
  // enabled) so existing callers/tests keep the R15 behaviour; the
  // boot call passes the resolved flags. Optional integrations
  // (Expo push, IPinfo, Facebook) are likewise excluded: they are
  // non-fatal when unconfigured and must not brick a cash-first boot.
  const disabledVars = new Set<string>([
    'BC_EXPO_ACCESS_TOKEN',
    'BC_IPINFO_API_KEY',
    'BC_FACEBOOK_APP_SECRET',
    ...(options.stripeEnabled === false ? ['BC_STRIPE_SECRET_KEY', 'BC_STRIPE_WEBHOOK_SECRET'] : []),
    ...(options.paypalEnabled === false ? ['BC_PAYPAL_CLIENT_ID', 'BC_PAYPAL_CLIENT_SECRET'] : []),
    ...(options.recaptchaEnabled === false ? ['BC_RECAPTCHA_SECRET'] : []),
  ])
  const errors: string[] = []
  const placeholders: Record<string, string> = {
    BC_IPINFO_API_KEY: 'dev-placeholder-ipinfo',
    BC_EXPO_ACCESS_TOKEN: 'dev-placeholder-expo',
    BC_SMTP_PASS: 'dev-placeholder-smtp',
    BC_STRIPE_SECRET_KEY: 'dev-placeholder-stripe',
    BC_PAYPAL_CLIENT_ID: 'PAYPAL_CLIENT_ID',
    BC_PAYPAL_CLIENT_SECRET: 'dev-placeholder-paypal',
    BC_FACEBOOK_APP_SECRET: 'dev-placeholder-facebook',
    BC_RECAPTCHA_SECRET: 'dev-placeholder-recaptcha',
    BC_COOKIE_SECRET: 'dev-placeholder-cookie',
    BC_JWT_SECRET: 'dev-placeholder-jwt',
  }
  const secretVars = Object.keys(values).filter((name) => !disabledVars.has(name))
  for (const name of secretVars) {
    const value = values[name]
    // Facebook placeholder means social login is simply not
    // configured; it must not brick an otherwise-valid prod boot.
    if (name === 'BC_FACEBOOK_APP_SECRET') continue
    if (value && placeholders[name] && value === placeholders[name]) {
      errors.push(`'${name}' is still set to its placeholder value; set a real secret`)
    }
  }
  const byValue = new Map<string, string[]>()
  for (const name of secretVars) {
    const value = values[name]
    if (!value || value === placeholders[name]) continue
    byValue.set(value, [...(byValue.get(value) || []), name])
  }
  for (const names of byValue.values()) {
    if (names.length > 1) {
      errors.push(`Secret variables ${names.join(', ')} share the same value; each must be a distinct secret`)
    }
  }
  const check = (name: string, ok: boolean, message: string) => {
    if (disabledVars.has(name)) {
      return
    }
    const value = values[name]
    if (value && value !== placeholders[name] && !ok) errors.push(message)
  }
  check('BC_COOKIE_SECRET', (values.BC_COOKIE_SECRET || '').length >= 32,
    "'BC_COOKIE_SECRET' must be at least 32 characters in production")
  check('BC_JWT_SECRET', (values.BC_JWT_SECRET || '').length >= 32,
    "'BC_JWT_SECRET' must be at least 32 characters in production")
  check('BC_STRIPE_SECRET_KEY', /^(sk|rk)_(live|test)_/.test(values.BC_STRIPE_SECRET_KEY || ''),
    "'BC_STRIPE_SECRET_KEY' must be a real Stripe secret key (sk_/rk_ prefix)")
  check('BC_STRIPE_WEBHOOK_SECRET', (values.BC_STRIPE_WEBHOOK_SECRET || '').startsWith('whsec_'),
    "'BC_STRIPE_WEBHOOK_SECRET' must start with whsec_ when set")
  check('BC_PAYPAL_CLIENT_ID', (values.BC_PAYPAL_CLIENT_ID || '').length >= 40,
    "'BC_PAYPAL_CLIENT_ID' does not look like a real PayPal client id")
  check('BC_PAYPAL_CLIENT_SECRET', (values.BC_PAYPAL_CLIENT_SECRET || '').length >= 40,
    "'BC_PAYPAL_CLIENT_SECRET' does not look like a real PayPal client secret")
  check('BC_RECAPTCHA_SECRET', (values.BC_RECAPTCHA_SECRET || '').length >= 30,
    "'BC_RECAPTCHA_SECRET' does not look like a real reCAPTCHA secret")
  return errors
}

if (process.env.NODE_ENV === 'production') {
  const secretErrors = validateProductionSecrets({
    BC_COOKIE_SECRET: COOKIE_SECRET,
    BC_JWT_SECRET: JWT_SECRET,
    BC_SMTP_PASS: SMTP_PASS,
    BC_EXPO_ACCESS_TOKEN: EXPO_ACCESS_TOKEN,
    BC_STRIPE_SECRET_KEY: STRIPE_SECRET_KEY,
    BC_STRIPE_WEBHOOK_SECRET: STRIPE_WEBHOOK_SECRET,
    BC_PAYPAL_CLIENT_ID: PAYPAL_CLIENT_ID,
    BC_PAYPAL_CLIENT_SECRET: PAYPAL_CLIENT_SECRET,
    BC_RECAPTCHA_SECRET: RECAPTCHA_SECRET,
    BC_IPINFO_API_KEY: IPINFO_API_KEY,
    BC_FACEBOOK_APP_SECRET: FACEBOOK_APP_SECRET,
  }, {
    stripeEnabled: STRIPE_ENABLED,
    paypalEnabled: PAYPAL_ENABLED,
    recaptchaEnabled: RECAPTCHA_ENABLED,
  })
  if (secretErrors.length > 0) {
    throw new Error(`Refusing to boot with placeholder/shared secrets: ${secretErrors.join('; ')}`)
  }
}

/**
 * User Document.
 *
 * @export
 * @interface User
 * @typedef {User}
 * @extends {Document}
 */
export interface User extends Document {
  supplier?: Types.ObjectId
  fullName: string
  // Absent on phone-only walk-in clients (type=User with a phone);
  // every login-capable account carries a real email.
  email?: string
  phone?: string
  password?: string
  birthDate?: Date
  verified?: boolean
  verifiedAt?: Date
  signupOrigin?: 'self' | 'admin' | 'guest'
  tokenVersion?: number
  // R34 (gap-hunt #5) - last successful sign-in stamp, server-set
  // only (never in a create/update allowlist). Absent on accounts
  // that have not signed in since the stamp shipped.
  lastLoginAt?: Date
  // R35 (gap-hunt #1) - optional TOTP two-factor (Admin/Supplier/
  // Staff, opt-in only). Secrets are AES-256-GCM envelopes, never
  // plaintext; recovery codes are SHA-256 hashes. All select:false
  // in the model and stripped on serialise.
  twoFactorEnabled?: boolean
  twoFactorSecretEncrypted?: string
  twoFactorPendingSecretEncrypted?: string
  twoFactorPendingExpiresAt?: Date
  twoFactorRecoveryCodeHashes?: string[]
  twoFactorEnabledAt?: Date
  twoFactorFailedAttempts?: number
  twoFactorLockedUntil?: Date
  twoFactorLastUsedCounter?: number
  // R35 (gap-hunt #11) - coarse device labels this account has
  // signed in from (browser + OS family, no fingerprint), so a
  // sign-in from a new label can notify the holder exactly once
  // per label even after the session registry row expires.
  knownDeviceLabels?: { label: string, firstSeenAt?: Date, lastSeenAt?: Date }[]
  // R13-INF-02 — forced password change on first login. Set for the
  // seeded admin (setup.ts); signin refuses the account while it is
  // set and changePassword clears it. Legacy rows read as false.
  mustChangePassword?: boolean
  // R13-SEC-03 — per-account sign-in throttling (see the model):
  // consecutive failed password attempts + lockout deadline.
  failedSignInAttempts?: number
  signInLockedUntil?: Date
  active?: boolean
  deactivatedAt?: Date
  language: string
  enableEmailNotifications?: boolean
  emailNotificationCategories?: bookcarsTypes.EmailNotificationCategories
  avatar?: string
  bio?: string
  location?: string
  type?: bookcarsTypes.UserType
  blacklisted?: boolean
  payLater?: boolean
  whatsappNumber?: string
  customerId?: string
  contracts?: bookcarsTypes.Contract[]
  licenseRequired?: boolean
  license?: string | null
  minimumRentalDays?: number
  expireAt?: Date
  priceChangeRate?: number
  supplierCarLimit?: number
  publiclyListed?: boolean
  notifyAdminOnNewCar?: boolean
  isSocial?: boolean
  ice?: string
  registreCommerce?: string
  identifiantFiscal?: string
  patente?: string
  rib?: string
  fiscalAddress?: string
  city?: string
  vatEnabled?: boolean
  vatRate?: number
  /** GA-PAR-14: agency stamp filename in the private contracts store. */
  stampFile?: string
  /** GA-Q4-1: per-agency editable contract terms (FR + AR), printed in
   *  the contract snapshot PDF. Empty/absent = no terms yet. */
  contractTermsFr?: string
  contractTermsAr?: string
  /** Car-Pro R2 (P1.12): document print settings (supplier records). */
  printSettings?: bookcarsTypes.PrintSettings
  cinNumber?: string
  cinExpiry?: Date
  passportNumber?: string
  passportExpiry?: Date
  licenseNumber?: string
  licenseExpiry?: Date
  clientType?: bookcarsTypes.ClientType
  clientStatus?: bookcarsTypes.ClientStatus
  companyName?: string
  companyRegistration?: string
  companyContactName?: string
  companyIce?: string
  consentGiven?: boolean
  consentAt?: Date | null
  consentScope?: string[]
  clientDocuments?: bookcarsTypes.ClientDocument[]
  /** GA-PAR-22: trash / restore (client rows only — see User.ts). */
  deletedAt?: Date | null
  deletedBy?: Types.ObjectId
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
}

/**
 * UserInfo.
 *
 * @export
 * @interface UserInfo
 * @typedef {UserInfo}
 */
export interface UserInfo {
  _id?: Types.ObjectId
  supplier?: Types.ObjectId
  fullName: string
  email?: string
  phone?: string
  password?: string
  birthDate?: Date
  verified?: boolean
  verifiedAt?: Date
  active?: boolean
  language?: string
  enableEmailNotifications?: boolean
  emailNotificationCategories?: bookcarsTypes.EmailNotificationCategories
  avatar?: string
  bio?: string
  location?: string
  type?: string
  blacklisted?: boolean
  payLater?: boolean
  whatsappNumber?: string
  licenseRequired?: boolean
  license?: string
  priceChangeRate?: number
  supplierCarLimit?: number
  publiclyListed?: boolean
  notifyAdminOnNewCar?: boolean
  ice?: string
  registreCommerce?: string
  identifiantFiscal?: string
  patente?: string
  rib?: string
  fiscalAddress?: string
  city?: string
  vatEnabled?: boolean
  vatRate?: number
  cinNumber?: string
  cinExpiry?: Date
  passportNumber?: string
  passportExpiry?: Date
  licenseNumber?: string
  licenseExpiry?: Date
  clientType?: bookcarsTypes.ClientType
  clientStatus?: bookcarsTypes.ClientStatus
  companyName?: string
  companyRegistration?: string
  companyContactName?: string
  companyIce?: string
  consentGiven?: boolean
  consentAt?: Date | null
  consentScope?: string[]
  clientDocuments?: bookcarsTypes.ClientDocument[]
  /** GA-PAR-22: trash fields (single-get returns them; lists omit the history). */
  deletedAt?: Date | null
  deletedBy?: Types.ObjectId
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
}

/** GA-PAR-22 — one trash-history row (append-only, per document). */
export interface TrashHistoryRow {
  at: Date
  by?: Types.ObjectId
  action: 'trashed' | 'restored'
  reason: string
  /** Booking rows only: whether the trash money-warning fired (§2.5). */
  hadPayments?: boolean
  hadInvoices?: boolean
}

/** GA-PAR-22 — the uniform trash fields (D-22.1). */
export interface TrashFields {
  deletedAt?: Date | null
  deletedBy?: Types.ObjectId
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
}

/**
 * AdditionalDriver.
 *
 * @export
 * @interface AdditionalDriver
 * @typedef {AdditionalDriver}
 */
export interface AdditionalDriver {
  fullName: string
  email: string
  phone: string
  birthDate: Date
}

/** Agency staff membership document. */
export interface AgencyMembership extends Document {
  supplier: Types.ObjectId
  user: Types.ObjectId
  role: bookcarsTypes.AgencyRole
  status: bookcarsTypes.AgencyMembershipStatus
  // GA #9 (1 Jan 2027) - per-user exceptions + branch scope.
  permissionOverrides?: { grant: string[], revoke: string[] }
  locationIds?: Types.ObjectId[]
  invitedBy?: Types.ObjectId
  activatedAt?: Date
  suspendedAt?: Date
  createdAt?: Date
  updatedAt?: Date
}

/** Contract inspection document. */
export interface ContractInspection extends Document {
  supplier: Types.ObjectId
  booking: Types.ObjectId
  car: Types.ObjectId
  type: bookcarsTypes.InspectionType
  occurredAt: Date
  odometer?: number
  fuelLevel?: number
  condition?: string
  damageNote?: string
  damageZones?: bookcarsTypes.DamageZone[]
  photoFiles?: string[]
  checklist?: bookcarsTypes.InspectionChecklist
  photos?: bookcarsTypes.InspectionPhoto[]
  videoFiles?: string[]
  signatureFile?: string
  acknowledgedBy?: Types.ObjectId
  actor?: Types.ObjectId
  /** F4 / W1 #7 — dispute flag (open while resolvedAt is absent). */
  dispute?: {
    reason: string
    raisedBy?: Types.ObjectId
    raisedAt: Date
    resolvedAt?: Date
    resolvedBy?: Types.ObjectId
    resolution?: string
  }
}

/** GA-PAR-06: per-agency return & settlement rates (new collection; the global Setting singleton is untouched). */
export interface AgencyReturnSettings extends Document {
  supplier: Types.ObjectId
  includedKmPerDay?: number
  extraKmPrice?: number
  fuelPricePerLitre?: number
  washFee?: number
  defaultDeposit?: number
  lateFeePerHour?: number
  lateFeePerDay?: number
  oneWayFee?: number
  deliveryFee?: number
  collectionFee?: number
  noShowFeeAmount?: number
  turnaroundMinutes?: number
  inspectionProofMode?: bookcarsTypes.InspectionProofMode
  inspectionProofNoneReason?: string
}

/**
 * Booking Document.
 *
 * @export
 * @interface Booking
 * @typedef {Booking}
 * @extends {Document}
 */
export interface Booking extends Document {
  _id: Types.ObjectId
  reference?: string
  supplier: Types.ObjectId
  car: Types.ObjectId
  driver: Types.ObjectId
  pickupLocation: Types.ObjectId
  dropOffLocation: Types.ObjectId
  from: Date
  to: Date
  status: bookcarsTypes.BookingStatus
  channel?: bookcarsTypes.BookingChannel
  depositMethod?: bookcarsTypes.DepositMethod
  inspectionProof?: {
    mode?: bookcarsTypes.InspectionProofMode
    noneReason?: string
    setBy?: Types.ObjectId
    setAt?: Date
  }
  breakdown?: {
    closedAt?: Date
    closedBy?: Types.ObjectId
    reason?: string
    replacementBooking?: Types.ObjectId
    previousBooking?: Types.ObjectId
    settlementStatus?: 'held' | 'settled'
    settledAt?: Date
    settledBy?: Types.ObjectId
    carryOverDeposit?: number
    carryOverRentCredit?: number
    carryOverMethod?: string
    carryError?: boolean
  }
  insurance?: bookcarsTypes.BookingInsurance
  ownerControlAudit?: bookcarsTypes.OwnerControlAuditEntry[]
  damage?: bookcarsTypes.BookingDamage
  eligibilityOverride?: { reasons?: string[], reason?: string, by?: string, at?: Date }
  depositOverride?: { amount?: number, cap?: number, reason?: string, by?: string, at?: Date, warning?: string }
  noShowWorkflow?: {
    callOutcome?: 'wontShow' | 'noAnswer' | 'coming'
    calledAt?: Date
    calledBy?: Types.ObjectId
    cancelAfter?: Date
  }
  lifecycle?: bookcarsTypes.ContractLifecycle
  cancellation?: boolean
  amendments?: boolean
  theftProtection?: boolean
  collisionDamageWaiver?: boolean
  fullInsurance?: boolean
  additionalDriver?: boolean
  _additionalDriver?: Types.ObjectId
  cancelRequest?: boolean
  /** F3 / W1 #9 — when the customer filed the cancel request. */
  cancelRequestAt?: Date
  /** F3 / W1 #9 — who filed the cancel request. */
  cancelRequestBy?: Types.ObjectId
  /** R13-LIFE-13 - why a cancel request was denied (persisted by decideCancelRequest; cleared on a new filing). */
  cancelRequestDenyReason?: string
  /** R13-LIFE-13 - when the request was denied. */
  cancelRequestDeniedAt?: Date
  /** R13-LIFE-13 - who denied the request. */
  cancelRequestDeniedBy?: Types.ObjectId
  /** R10-C16 — customer amend request (mirror of cancelRequest). */
  amendRequest?: boolean
  amendRequestAt?: Date
  amendRequestBy?: Types.ObjectId
  amendRequestFrom?: Date
  amendRequestTo?: Date
  amendRequestPickupLocation?: Types.ObjectId
  amendRequestDropOffLocation?: Types.ObjectId
  amendRequestReason?: string
  amendDecision?: { decision: 'approve' | 'deny', reason: string, at: Date, by?: Types.ObjectId, requestedFrom?: Date, requestedTo?: Date }
  contactLog?: Array<{ at: Date, by?: Types.ObjectId, channel: string, outcome: string, note?: string, context?: string }>
  /** F4 / W1 #7 — server-stamped no-show record (mark-no-show). */
  noShowAt?: Date
  /** F4 / W1 #7 — who marked the booking as a no-show. */
  noShowBy?: Types.ObjectId
  /** F3 / W1 #1 — staff cancellation record (see bookcars-types). */
  cancellationRecord?: {
    reason: string
    cancelledBy?: Types.ObjectId
    cancelledAt?: Date
    refundDecision?: bookcarsTypes.CancelRefundDecision
    refundStatus?: bookcarsTypes.CancelRefundStatus
    rentPaid?: number
    depositPaid?: number
    refundedRent?: number
    refundedDeposit?: number
    refundedCharge?: number
    refundProviderReferences?: string[]
    refundedAt?: Date
    partialRefundAmount?: number
    partialRefundReason?: string
    forfeitedAmount?: number
    /** R13-LIFE-03/04 — the unsettled charges voided by the terminal
     * cancel / no-show (see the model). */
    voidedChargeIds?: Types.ObjectId[]
    /** R13-LIFE-05 — the amount staff actually refunded, as validated
     * against the plan by markManualRefundDone. */
    refundedAmount?: number
    /** R13-LIFE-02 — legacy deposit remainder owed back on
     * pre-21-Dec-2026 no-shows; new no-shows reverse the
     * remainder and record 0. Read by pending-refunds + chase. */
    pendingRefundAmount?: number
    /** R11-N01 — the first day's rent kept under D2 (cancel inside 24h). */
    keptPerD2?: number
    requestedBy?: Types.ObjectId
    requestedAt?: Date
  }
  /** R8-12 — partial staff-cancel progress: the legs a failed cancel
   * attempt already refunded, so a retry resumes from them instead of
   * refunding twice. Cleared when a cancel succeeds. */
  partialCancelRefund?: {
    attemptedAt?: Date
    reason?: string
    refundDecision?: bookcarsTypes.CancelRefundDecision
    legs?: Array<{
      paymentId?: Types.ObjectId
      amount?: number
      purpose?: string
      method?: string
      refundProviderReference?: string
      refundedAt?: Date
    }>
  }
  // Wave 2.1 — staff confirmation of a pay-later hold (Owner/Manager
  // only): who confirmed it and when. expireAt is cleared at the same
  // time, so the hold reserves the car indefinitely.
  confirmedBy?: Types.ObjectId
  confirmedAt?: Date
  /** R13-LIFE-08 — payment deadline for a confirmed hold: default 7
   * days before pickup (at pickup when pickup is within 7 days,
   * never before it - opfix26 B); an explicit paymentDueBy /
   * paymentDueInDays at confirm
   * time overrides it. Staff-queue trigger only: no auto-release,
   * no auto-no-show at the deadline. */
  paymentDueBy?: Date
  /** R16 P3-7 — explicit deadline-override audit (see Booking model). */
  paymentDueOverride?: {
    count: number
    lastBy?: Types.ObjectId
    lastAt?: Date
    previousDueBy?: Date
    source?: 'date' | 'days'
    days?: number
  }
  price: number
  /** R36 money growth — server-stamped promo/extras/breakdown. */
  promo?: bookcarsTypes.BookingPromo
  extras?: bookcarsTypes.BookingExtraLine[]
  pricingBreakdown?: bookcarsTypes.PricingLine[]
  /** R10-C11 — flat one-way fee collected at checkout (0 when same-location). */
  oneWayFee?: number
  /** Delivery to the customer at pickup time (22 Dec 2026). */
  delivery?: bookcarsTypes.BookingDelivery
  /** Collection from the customer at return time (22 Dec 2026). */
  returnCollection?: bookcarsTypes.BookingDelivery
  /** R8-07 — the fixed baseline price reductions are measured against
   * (coordinator decision D2): captured lazily on the first reduction
   * of a snapshot-less booking; unset bookings keep their current
   * price as the baseline. */
  originalPrice?: number
  sessionId?: string
  guestAccessTokenHash?: string
  guestAccessExpiresAt?: Date
  paymentIntentId?: string
  /** R10-C02 — the open pay-balance PaymentIntent id (see the model). */
  payBalancePaymentIntentId?: string
  customerId?: string
  expireAt?: Date | null
  /** R5-05 - why a Void booking is held for manual review (see the
   * Booking model): stamped by the sweeper's defuse branches, cleared
   * when the hold resolves. */
  reconciliationStatus?: 'held' | 'refund-failed' | 'provider-error' | 'refunded'
  holdDetail?: string
  /** R13-PAY-03 — Stripe dispute state (see the model): 'open' while a
   * charge dispute is undecided, 'won'/'lost' once it closes. */
  disputeStatus?: 'open' | 'won' | 'lost'
  disputeReason?: string
  disputeAt?: Date
  isDeposit: boolean
  isPayedInFull?: boolean
  /** GH-38c(ii) - ledger-derived balance, attached by getBooking after the ownership check. */
  outstandingBalance?: number
  depositHeld?: number
  depositDue?: number
  balanceDueAt?: Date
  balanceOverdue?: boolean
  ledgerVersion?: number
  paypalOrderId?: string
  financialSnapshot?: bookcarsTypes.BookingFinancialSnapshot
  depositSettlement?: {
    heldAmount: number
    keptAmount: number
    returnedAmount: number
    method?: string
    note?: string
    recordedBy?: Types.ObjectId
    recordedAt?: Date
    // Wave 2.4 — the ledger rows this settlement posted (reversal rows
    // for the returned leg, Charge credits for the kept leg).
    returnedPaymentIds?: Types.ObjectId[]
    keptPaymentIds?: Types.ObjectId[]
  }
  /** R13-LIFE-07 — explicit deposit disposition recorded when a
   * collected deposit completes without a settlement: returned
   * outside the system, or waived (agency keeps the posted deposit).
   * The amount is always the posted deposit total. */
  depositDisposition?: {
    kind: 'returned-outside-system' | 'waived'
    reason: string
    amount?: number
    recordedBy?: Types.ObjectId
    recordedAt?: Date
  }
  /** R13-LIFE-12 - disposition of an overpayment recorded at
   * complete(): refund / credit or keep (final, with a reason). The
   * amount is the receivable's overpaidAmount at completion.
   * NEW-P2-03 - refund / credit sit at refundStatus 'pending' and are
   * chased by the pending-refunds list + reminder until resolved
   * (refundedAt + references when the money is back); 'keep' is final
   * (refundStatus 'none'). */
  overpaidDisposition?: {
    action: 'refund' | 'credit' | 'keep'
    reason: string
    amount: number
    recordedBy?: Types.ObjectId
    recordedAt?: Date
    refundStatus?: 'none' | 'pending' | 'refunded'
    refundedAt?: Date
    refundProviderReferences?: string[]
  }
  // Wave 2 remainder — 2.2: closing a contract with a balance still
  // outstanding (reason operator-supplied, 1–1000 chars; the balance
  // stays owed).
  closeWithBalance?: {
    reason: string
    recordedBy?: Types.ObjectId
    recordedAt?: Date
    /** R13-LIFE-06 — the approval that authorised closing with this balance. */
    approvalId?: Types.ObjectId
  }
  /** NEW-P2-04 - extra-km / fuel / wash preview lines completed with
   * part uncharged: the amounts the operator explicitly confirmed
   * completing without, stamped server-side. Mirror of
   * lateFeeAcknowledgement, per kind. */
  unchargedExtrasAcknowledgement?: {
    extraKm?: number
    fuel?: number
    wash?: number
    missingBaseline?: string[]
    recordedBy?: Types.ObjectId
    recordedAt?: Date
  }
  /** R13-LIFE-11 - a late return completed with part of the preview's
   * late fee uncharged: the amount the operator explicitly confirmed
   * completing without, stamped server-side. */
  lateFeeAcknowledgement?: {
    amount: number
    recordedBy?: Types.ObjectId
    recordedAt?: Date
  }
  /** GA-PAR-07: apporteur commission snapshot captured at booking time. */
  agent?: {
    agent: Types.ObjectId
    mode: bookcarsTypes.CommissionMode
    value: number
    amount: number
  }
  /** GA-PAR-11: contract amendment history rows (append-only). */
  amendmentHistory?: {
    at: Date
    by?: Types.ObjectId
    reason: string
    fromBefore: Date
    toBefore: Date
    fromAfter: Date
    toAfter: Date
    rentalTotalBefore: number
    rentalTotalAfter: number
    priceDelta: number
    basisDailyRate?: number
    basisDays?: number
    /** F4 / W1 #6 — the correction this amendment recorded, if any. */
    correction?: {
      pickupLocationBefore?: string
      pickupLocationAfter?: string
      dropOffLocationBefore?: string
      dropOffLocationAfter?: string
      carBefore?: string
      carAfter?: string
      /** R13-LIFE-09 — the contract-driver change this amendment recorded. */
      driverBefore?: string
      driverAfter?: string
      optionsBefore?: { cancellation: boolean, amendments: boolean, theftProtection: boolean, collisionDamageWaiver: boolean, fullInsurance: boolean, additionalDriver: boolean }
      optionsAfter?: { cancellation: boolean, amendments: boolean, theftProtection: boolean, collisionDamageWaiver: boolean, fullInsurance: boolean, additionalDriver: boolean }
    }
  }[]
  /** Next pass - early return record (see bookcarsTypes.EarlyReturnAdjustment). */
  earlyReturn?: {
    scheduledTo: Date
    returnedAt: Date
    scheduledDays: number
    actualDays: number
    basisDailyRate: number
    adjustedRentalTotal: number
    originalRentalTotal: number
    recordedBy?: Types.ObjectId
    recordedAt: Date
  }
  /** GA-PAR-10: recorded overlap exception (server-stamped). */
  overlapException?: {
    reason: string
    authorisedBy?: Types.ObjectId
    authorisedAt?: Date
    conflictingBooking?: Types.ObjectId
  }
  /** R36 (gap-hunt #1): recorded staff date-block override (server-stamped). */
  dateBlockOverride?: {
    reason: string
    authorisedBy?: Types.ObjectId
    authorisedAt?: Date
    block?: Types.ObjectId
  }
  /** GA-PAR-12: recorded online client signature (private store). */
  onlineSignature?: {
    file: string
    signedAt: Date
    contentHash: string
  }
  /**
   * GA-PAR-12: per-booking signing nonce (server-only, `select: false`
   * in the Mongoose schema — never serialized into any API response).
   */
  signingNonce?: string
  /** Guided QR inspection upload nonce (server-only, select:false). */
  inspectionUploadNonce?: string
  /** GA-PAR-22: trash / restore (see Booking.ts). */
  deletedAt?: Date | null
  deletedBy?: Types.ObjectId
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
}

/** Apporteur (business referrer) document (GA-PAR-07). */
export interface Agent extends Document {
  supplier: Types.ObjectId
  name: string
  phone?: string
  type: bookcarsTypes.AgentType
  commissionMode: bookcarsTypes.CommissionMode
  commissionValue: number
  active: boolean
  notes?: string
  createdAt?: Date
  updatedAt?: Date
}

/** Agent settlement payment document (GA-PAR-07). */
export interface AgentSettlement extends Document {
  supplier: Types.ObjectId
  agent: Types.ObjectId
  amount: number
  method: bookcarsTypes.AgentSettlementMethod
  confirmedBy?: Types.ObjectId
  confirmedAt?: Date
  note?: string
  bookingRefs?: Types.ObjectId[]
  idempotencyKey?: string
  createdAt?: Date
  updatedAt?: Date
}

/** Reminder document (GA-PAR-13, scorecard #30). */
export interface Reminder extends Document {
  supplier: Types.ObjectId
  title: string
  note?: string
  category: bookcarsTypes.ReminderCategory
  linkType: bookcarsTypes.ReminderLinkType
  car?: Types.ObjectId
  client?: Types.ObjectId
  recurrence: bookcarsTypes.ReminderRecurrence
  firstDueAt: Date
  notifyAheadHours: number[]
  channels: bookcarsTypes.ReminderChannels
  active: boolean
  nextDueAt?: Date
  lastFiredAt?: Date
  createdBy?: Types.ObjectId
  createdAt?: Date
  updatedAt?: Date
}

/** Reminder firing claim document (GA-PAR-13) — the exactly-once record. */
export interface ReminderFiring extends Document {
  supplier: Types.ObjectId
  reminder: Types.ObjectId
  occurrenceAt: Date
  offsetHours: number
  firedAt: Date
  inAppCount?: number
  emailCount?: number
  pushCount?: number
  createdAt?: Date
  updatedAt?: Date
}

/** F8 / W5 N3 — one delivery attempt of one notification to one recipient. */

/** R13-ROB-09 - one recorded Stripe webhook event id (dedupe claim). */
export interface ProcessedWebhookEvent extends Document {
  eventId: string
  eventType: string
  receivedAt: Date
  createdAt?: Date
  updatedAt?: Date
}

export interface ReturnAlert extends Document {
  supplier: Types.ObjectId
  booking: Types.ObjectId
  stage: 'tomorrow' | 'returnDay' | 'late'
  returnAt: Date
  status: 'open' | 'acked' | 'snoozed'
  ackBy?: Types.ObjectId
  ackAt?: Date
  ackOutcome?: string
  snoozeUntil?: Date
  snoozedBy?: Types.ObjectId
  contactLog: Array<{ at: Date, by?: Types.ObjectId, channel: string, outcome: string, note?: string }>
  createdAt?: Date
  updatedAt?: Date
}

export interface NotificationDelivery extends Document {
  supplier: Types.ObjectId
  templateKey: bookcarsTypes.NotificationTemplateKey
  subjectType?: string
  subjectId?: string
  dedupeKey: string
  channel: bookcarsTypes.NotificationDeliveryChannel
  recipient: Types.ObjectId
  subject?: string
  body: string
  status: bookcarsTypes.NotificationDeliveryStatus
  attempts: number
  lastError?: string
  providerId?: string
  sentAt?: Date
  claimedAt?: Date
  claimToken?: string
  createdAt?: Date
  updatedAt?: Date
}

/** ReportView config document shape (GA-PAR-14, scorecard #40). */
export interface ReportViewConfig {
  from?: string
  to?: string
  periodPreset?: string
  carId?: string
  groupBy: bookcarsTypes.ReportGroupBy
  compare: boolean
  // F7 / W3 R-5 — the cash/bank channel scope this view was saved with.
  scope?: bookcarsTypes.ReportScope
}

/** Saved reports-builder view document (GA-PAR-14). */
export interface ReportView extends Document {
  supplier: Types.ObjectId
  user: Types.ObjectId
  name: string
  config: ReportViewConfig
  createdAt?: Date
  updatedAt?: Date
}

/** Approval record. */
export interface ContractCharge extends Document {
  supplier: Types.ObjectId
  booking: Types.ObjectId
  inspection?: Types.ObjectId
  type: bookcarsTypes.ContractChargeType
  reason: string
  amount: number
  currency: string
  status: bookcarsTypes.ApprovalDecision
  requestedBy?: Types.ObjectId
  decidedBy?: Types.ObjectId
  decidedAt?: Date
  decisionNote?: string
  idempotencyKey?: string
  // Wave 2.4 — when the deposit settlement paid this charge.
  settledAt?: Date
  /** F4 / W1 #7 — dispute flag (open while resolvedAt is absent). */
  dispute?: {
    reason: string
    raisedBy?: Types.ObjectId
    raisedAt: Date
    resolvedAt?: Date
    resolvedBy?: Types.ObjectId
    resolution?: string
  }
}

export interface Approval extends Document {
  supplier: Types.ObjectId
  subject: string
  subjectType: string
  amount?: number
  currency?: string
  status: bookcarsTypes.ApprovalDecision
  requestedBy?: Types.ObjectId
  decidedBy?: Types.ObjectId
  decidedAt?: Date
  reason?: string
  // R13-ADM-03 — the decider's note; `reason` keeps the requester's
  // justification forever.
  decisionReason?: string
}
/** Invoice document. */
export interface ContractSnapshot extends Document {
  supplier: Types.ObjectId
  booking: Types.ObjectId
  version: number
  pdfFile: string
  contentHash: string
  generatedAt: Date
  /** GA-PAR-14: the snapshot was generated with the agency stamp requested. */
  withStamp?: boolean
  /** GA-Q4-1: agency contract terms copied at issue (FR + AR) + SHA-256
   *  over the FR+AR text (see utils/contractTerms). Reprints render
   *  these stored terms, never live-edited text. Snapshots issued
   *  before this change carry no terms fields. */
  termsFr?: string
  termsAr?: string
  termsSha256?: string
}

export interface Invoice extends Document {
  supplier: Types.ObjectId
  approvalDecision?: bookcarsTypes.ApprovalDecision
  approvalDecidedBy?: Types.ObjectId
  approvalDecidedAt?: Date
  approvalNote?: string
  booking: Types.ObjectId
  /** R16 P3-6 — quote this invoice was converted from, if any. */
  sourceQuote?: Types.ObjectId
  number?: string
  status: bookcarsTypes.InvoiceStatus
  currency: string
  subtotal: number
  taxAmount: number
  taxRate?: number | null
  // F7 / W3 B-3 — true when the tax was set by an explicit override
  // (manual taxAmount, or a quote's verbatim tax) rather than computed
  // from the supplier's configured VAT rate. The HT-vs-TTC basis is
  // still an open ADR-001 decision; the flag only records provenance.
  taxOverride?: boolean
  taxIncluded?: boolean
  total: number
  lines?: Array<{ kind: 'rent' | 'charge' | 'depositKept' | 'depositReturned' | 'extra' | 'promoDiscount' | 'rentalLine', label: string, amount: number, chargeId?: string, chargeType?: string }>
  rentalPeriod?: { from?: Date, to?: Date }
  depositKept?: number
  depositReturned?: number
  paidAmount: number
  paymentStatus: 'unpaid' | 'partial' | 'paid'
  payments?: Types.ObjectId[]
  // F7 / W3 B-2 — snapshot of the paid state at void time (the live
  // paidAmount / paymentStatus / payments are cleared on void).
  voidedPaidAmount?: number
  voidedPaymentStatus?: 'unpaid' | 'partial' | 'paid'
  voidedPayments?: Types.ObjectId[]
  // F7 / W3 B-4 — delivery log (status tracking only, no sending).
  deliveries?: Array<{ channel: bookcarsTypes.InvoiceDeliveryChannel, at: Date, by?: Types.ObjectId }>
  // F7 / W3 B-5 — log of payments unlinked from this invoice.
  unlinkLog?: Array<{ payment: Types.ObjectId, reason: string, at: Date, by?: Types.ObjectId }>
  issuedAt?: Date
  issuedBy?: Types.ObjectId
  voidedAt?: Date
  voidedBy?: Types.ObjectId
  voidReason?: string
  // GH-25 - fiscal-identity snapshot taken at issue time (see Invoice model).
  fiscalIdentity?: {
    ice?: string
    registreCommerce?: string
    identifiantFiscal?: string
    patente?: string
    rib?: string
    fiscalAddress?: string
    city?: string
  }
  // Car-Pro R2 (P1.6) - client identity snapshot at issue time.
  clientSnapshot?: {
    name?: string
    companyName?: string
    companyIce?: string
    cinNumber?: string
  }
}

/** Quote document (GA-PAR-05, Option B — separate model). */
export interface Quote extends Document {
  supplier: Types.ObjectId
  number?: string
  status: bookcarsTypes.QuoteStatus
  currency: string
  subtotal: number
  taxAmount: number
  taxRate?: number | null
  taxIncluded?: boolean
  total: number
  booking?: Types.ObjectId
  client?: Types.ObjectId
  clientSnapshot?: {
    name?: string
    phone?: string
    cinNumber?: string
    companyName?: string
    companyIce?: string
  }
  car?: Types.ObjectId
  carLabel?: string
  days?: number
  dailyRate?: number
  convertedInvoice?: Types.ObjectId
  createdBy?: Types.ObjectId
  issuedBy?: Types.ObjectId
  createdAt?: Date
  updatedAt?: Date
}

/** Fine document (Car-Pro R2 P2.1 — contravention workflow). */
export interface Fine extends Document {
  supplier: Types.ObjectId
  car: Types.ObjectId
  plateSnapshot?: string
  occurredAt: Date
  amount: number
  currency: string
  reference?: string
  documentRef?: string
  note?: string
  status: bookcarsTypes.FineStatus
  booking?: Types.ObjectId
  client?: Types.ObjectId
  clientSnapshot?: { name?: string, phone?: string, companyName?: string, companyIce?: string }
  rechargeCharge?: Types.ObjectId
  paymentDeadline?: Date
  paidAt?: Date
  dismissedReason?: string
  place?: string
  notificationDate?: Date
  designatedAt?: Date
  designatedBy?: Types.ObjectId
  designationProof?: string
  adminFee?: number
  expense?: Types.ObjectId
  idempotencyKey?: string
  createdBy?: Types.ObjectId
  rechargedBy?: Types.ObjectId
  rechargedAt?: Date
}

/** Cash session document. */
export interface CashSession extends Document {
  supplier: Types.ObjectId
  // GA #9 slice 3 - branch drawer; absent = legacy agency-wide.
  location?: Types.ObjectId
  account: bookcarsTypes.CashAccountType
  currency: string
  openedAt: Date
  openedBy?: Types.ObjectId
  openingBalance: number
  status: bookcarsTypes.CashSessionStatus
  closedAt?: Date
  closedBy?: Types.ObjectId
  expectedClosingBalance?: number
  countedClosingBalance?: number
  discrepancy?: number
  closingNote?: string
  // F6 / W3 C-1 — previous counted close this opening chained from.
  previousClosingBalance?: number
  openingDifferenceReason?: string
  // F6 / W3 C-4 — pending entries carried through a close + discrepancy
  // approval (tolerance is zero).
  pendingCarriedCount?: number
  pendingCarriedIn?: number
  pendingCarriedOut?: number
  pendingCarryReason?: string
  discrepancyReason?: string
  discrepancyApprovedBy?: Types.ObjectId
  discrepancyApprovedAt?: Date
  // R8-10 — reversal shortfall flag: a compensating reversal Out that
  // would drive the session's expected balance below zero (see
  // ledger.flagReversalShortfall).
  reversalShortfall?: number
  reversalShortfallAt?: Date
  reversalShortfallNote?: string
}

/** Cash movement document. */
export interface CashMovement extends Document {
  supplier: Types.ObjectId
  session: Types.ObjectId
  // GA #9 slice 3 - branch of the session (stamped from it).
  location?: Types.ObjectId
  account: bookcarsTypes.CashAccountType
  currency: string
  date: Date
  direction: bookcarsTypes.CashMovementDirection
  amount: number
  source: bookcarsTypes.CashMovementSource
  status: 'pending' | 'confirmed'
  confirmedBy?: Types.ObjectId
  confirmedAt?: Date
  idempotencyKey?: string
  transferId?: Types.ObjectId
  // F6 / W3 C-7 — the ledger cash payment this movement was created
  // from, and that payment's purpose (deposit cash is held, never income).
  rentalPayment?: Types.ObjectId
  purpose?: bookcarsTypes.RentalPaymentPurpose
  // F7 / W3 M-2 — the expense payment this movement was created from
  // (cash expense payments only; same confirmed-Out pattern as C-7).
  expensePayment?: Types.ObjectId
  // REA Car-Pro #12 - manual other-income classification (manual In only).
  incomeCategory?: bookcarsTypes.OtherIncomeCategory
  car?: Types.ObjectId
  method?: bookcarsTypes.RentalPaymentMethod
  reference?: string
  note?: string
  actor?: Types.ObjectId
  // R8-10 — the compensating movement landed by the GH-33 fallback
  // (the original payment never entered a drawer), not in the session
  // that took the money.
  unattributedReversal?: boolean
}

/** Maintenance expense document. */
/** Next pass - an agency-created maintenance category (see
 * maintenanceCategoryController). The goal is the expenses: the agency
 * groups its maintenance costs its own way, beyond the fixed
 * MaintenanceExpenseType enum. A category is per-agency (supplier);
 * names are unique per agency. Deactivating hides it from pickers;
 * deleting is refused while any expense or schedule references it. */
export interface MaintenanceCategory extends Document {
  supplier: Types.ObjectId
  name: string
  color?: string
  active: boolean
  // 25 Dec 2026 (merge) - set only on seeded system defaults.
  systemKey?: bookcarsTypes.MaintenanceExpenseType
  superCategory?: bookcarsTypes.CarExpenseSuperCategory
  scope?: bookcarsTypes.ExpenseScope
}

export interface MaintenanceExpense extends Document {
  supplier: Types.ObjectId
  // GA-PAR-16: optional — a general expense is tied to no car.
  car?: Types.ObjectId | null
  // F7 / W3 M-5 — the work order this expense belongs to, if any.
  workOrder?: Types.ObjectId | null
  // Car-Pro R2 28 Dec 2026 — optional contract link (cost attribution).
  booking?: Types.ObjectId | null
  // Next pass - the agency-created category (MaintenanceCategory), if any.
  // Null/absent = uncategorised (legacy expenses stay valid).
  category?: Types.ObjectId | null
  date: Date
  type: bookcarsTypes.MaintenanceExpenseType
  amount: number
  // GA-PAR-16: null/absent = untracked/legacy. Payment status is
  // derived in payloads, never stored on the document.
  // F7 / W3 M-2: once payment records exist, paidAmount is the SUM of
  // those records, recomputed server-side — never typed in by hand.
  paidAmount?: number | null
  mileage?: number
  vendor?: string
  note?: string
  receipt?: string
  // 25 Dec 2026 (Track B) — recurring obligation period marker (see
  // bookcars-types MaintenanceExpense). Unique per supplier+key+period.
  recurringKey?: string
  recurringPeriod?: string
  recurringObligation?: Types.ObjectId | null
  paperNewExpiryDate?: Date
  // 27 Dec 2026 simple model: Fixed one-off identity/scope.
  scope?: bookcarsTypes.ExpenseScope
  identity?: string
  identityKey?: string
  // 25 Dec 2026 (maint money/dup): supplier-namespaced hashed
  // idempotency key for plain expense create (unique sparse index).
  // Absent on legacy rows and on recurring-period expenses.
  idempotencyKey?: string
}

/** 25 Dec 2026 (Track B) — a stored recurring obligation (insurance
 * premium, vignette, tax, rent, other). Loan instalments are NOT
 * stored here: they derive from Car.financing. */
export interface RecurringObligation extends Document {
  supplier: Types.ObjectId
  car?: Types.ObjectId | null
  kind: bookcarsTypes.RecurringObligationKind
  // 26 Dec 2026 - owner type (MaintenanceCategory); kind is its mirror.
  category?: Types.ObjectId | null
  title: string
  amount: number
  frequency: bookcarsTypes.RecurringFrequency
  frequencyMonths?: number
  firstDueDate: Date
  endDate?: Date | null
  vendor?: string
  note?: string
  active: boolean
  autoSource?: string
  // 27 Dec 2026 simple model (optional fields, no migration):
  // explicit scope, chip, duplicate identity, agency-paper
  // expiry/file, credit instalment count.
  scope?: bookcarsTypes.ExpenseScope
  expenseKind?: bookcarsTypes.ExpenseKind
  identity?: string
  identityKey?: string
  paperExpiryDate?: Date
  document?: string
  paymentsCount?: number
  // 29 Dec 2026 (loan/import lane): reviewed bank amortisation
  // table — only source of the capital/interest split.
  loanSchedule?: bookcarsTypes.LoanScheduleRow[]
}

/** F7 / W3 M-2 — one append-only payment record against an expense. */
export interface MaintenanceExpensePayment extends Document {
  supplier: Types.ObjectId
  expense: Types.ObjectId
  date: Date
  amount: number
  currency: string
  method: bookcarsTypes.RentalPaymentMethod
  reference?: string
  note?: string
  cashMovement?: Types.ObjectId
  // Wave 2.6 — the confirmed bank-session Out created from this payment
  // when method is bankTransfer (same rule as cashMovement).
  bankMovement?: Types.ObjectId
  // Wave 2.10 — client-supplied idempotency key (8-200 chars).
  idempotencyKey?: string
  actor?: Types.ObjectId
  // 24 Dec 2026 (Track B) — reversal marker + compensating movement.
  reversedAt?: Date
  reversedBy?: Types.ObjectId
  reversalReason?: string
  reversalMovement?: Types.ObjectId
}

/** F7 / W3 M-7 — append-only audit trail for maintenance expenses. */
export interface MaintenanceExpenseAudit extends Document {
  supplier: Types.ObjectId
  // The expense id is kept after the expense is deleted, so the trail
  // survives a hard delete (plain ObjectId, deliberately no ref).
  expense: Types.ObjectId
  action: bookcarsTypes.MaintenanceExpenseAuditAction
  actor?: Types.ObjectId
  reason?: string
  changes?: Array<{ field: string, before?: string | number | null, after?: string | number | null }>
}

/** Maintenance schedule document. */
export interface MaintenanceSchedule extends Document {
  supplier: Types.ObjectId
  car: Types.ObjectId
  type: bookcarsTypes.MaintenanceExpenseType
  // Next pass - the agency-created category (MaintenanceCategory), if any.
  category?: Types.ObjectId | null
  title: string
  intervalDays?: number
  intervalKm?: number
  lastServiceDate?: Date
  lastServiceMileage?: number
  nextDueDate?: Date
  nextDueMileage?: number
  status: bookcarsTypes.MaintenanceScheduleStatus
  note?: string
}

/** Maintenance work order and vehicle downtime document. */
export interface MaintenanceWorkOrder extends Document {
  supplier: Types.ObjectId
  car: Types.ObjectId
  title: string
  type: bookcarsTypes.MaintenanceExpenseType
  // 26 Dec 2026 - owner type (MaintenanceCategory); type is its mirror.
  category?: Types.ObjectId | null
  status: bookcarsTypes.WorkOrderStatus
  scheduledStart: Date
  scheduledEnd: Date
  completedAt?: Date
  odometer?: number
  vendor?: string
  note?: string
  expense?: Types.ObjectId
  // 24 Dec 2026 - planned schedule link + the schedule this job
  // closed on completion (idempotency marker).
  schedule?: Types.ObjectId | null
  completedSchedule?: Types.ObjectId | null
}

/** Agency payment recorded against a rental booking. */
export interface RentalPayment extends Document {
  supplier: Types.ObjectId
  booking: Types.ObjectId
  date: Date
  amount: number
  currency: string
  method: bookcarsTypes.RentalPaymentMethod
  purpose: bookcarsTypes.RentalPaymentPurpose
  direction: bookcarsTypes.RentalPaymentDirection
  source: bookcarsTypes.RentalPaymentSource
  status: bookcarsTypes.RentalPaymentStatus
  idempotencyKey?: string
  providerReference?: string
  actor?: Types.ObjectId
  confirmedBy?: Types.ObjectId
  confirmedAt?: Date
  rejectedBy?: Types.ObjectId
  rejectedAt?: Date
  rejectionReason?: string
  refundOwedAt?: Date
  refundOwedReason?: string
  reversedFrom?: Types.ObjectId
  refundProviderReference?: string
  refundedAt?: Date
  settledAt?: Date
  // F2 / W4 GAP-10 — provider-settled leg of a provider checkout posting:
  // the amount the provider actually settled, in the payment currency,
  // at the snapshot FX rate. The base-currency `amount`/`currency` above
  // still post under the ledger's purpose caps; these fields are
  // informational only and never enter the recorded totals, so a
  // foreign-currency charge reconciles to provider settlement exactly.
  settledAmount?: number
  settledCurrency?: string
  fxRate?: number
  fxSource?: string
  fxAt?: Date
  // F6 / W3 C-7 — the cash session this cash-method payment is linked
  // into (unset while no open cash session exists at posting time).
  cashSession?: Types.ObjectId
  // Wave 2.6 — the bank session this bank-transfer payment is linked
  // into (same pattern as cashSession, for the Bank account).
  bankSession?: Types.ObjectId
  reference?: string
  note?: string
}

/**
 * GA-PAR-08 — Car financing block (nested paths on the Car document).
 * All fields optional; amounts carry schema `min: 0` only — no
 * cross-field rules (remaining vs price is not enforced).
 */
export interface CarFinancing {
  type?: bookcarsTypes.CarFinancingType
  purchasePrice?: number
  lender?: string
  instalmentAmount?: number
  downPayment?: number
  durationMonths?: number
  firstDueDate?: Date
  nextDueDate?: Date
  remainingAmount?: number
  autoDebit?: boolean
}

/**
 * Scorecard #17 — garage block (nested paths on the Car document).
 * All fields optional; garageName is trimmed, 1–200 chars when set.
 */
export interface CarGarage {
  garageName?: string
  since?: Date
  expectedBack?: Date
}

/**
 * Scorecard #18 — service state (nested paths on the Car document).
 * All fields optional; km values are finite numbers >= 0, next >= last
 * per pair when both are set (enforced in carController).
 */
export interface CarService {
  lastOilChangeKm?: number
  lastFilterChangeKm?: number
  nextOilChangeKm?: number
  nextFilterChangeKm?: number
}

/**
 * Car Document.
 *
 * @export
 * @interface Car
 * @typedef {Car}
 * @extends {Document}
 */
export interface DateBasedPrice extends Document {
  startDate: Date
  endDate: Date
  dailyPrice: number
}

/**
 * Car Document.
 *
 * @export
 * @interface Car
 * @typedef {Car}
 * @extends {Document}
 */
export interface Car extends Omit<Document, 'model'> {
  name: string
  licensePlate?: string
  supplier: Types.ObjectId
  minimumAge: number
  locations: Types.ObjectId[]
  // F5b (W2-12/W2-13): vehicle identity + odometer reading (all
  // optional). `odometerKm` is the current odometer reading — NOT
  // `mileage` below, which is the km/day rental allowance.
  make?: string
  model?: string
  year?: number
  odometerKm?: number
  /** R10-C15 — where the car was last left + when. */
  lastKnownLocation?: Types.ObjectId
  lastKnownLocationAt?: Date

  hourlyPrice: number | null
  discountedHourlyPrice: number | null
  dailyPrice: number
  discountedDailyPrice: number | null
  biWeeklyPrice: number | null
  discountedBiWeeklyPrice: number | null
  weeklyPrice: number | null
  discountedWeeklyPrice: number | null
  monthlyPrice: number | null
  discountedMonthlyPrice: number | null

  isDateBasedPrice: boolean
  dateBasedPrices: Types.ObjectId[]

  deposit: number
  available: boolean
  fullyBooked?: boolean
  comingSoon?: boolean
  // Fleet statuses (scorecard #15): operator-set state; absent on legacy
  // docs (reads as inService).
  operationalStatus?: bookcarsTypes.CarOperationalStatus
  type: bookcarsTypes.CarType
  gearbox: bookcarsTypes.GearboxType
  aircon: boolean
  image: string | null
  // F5b (W2-14): additional gallery photos beyond the cover `image`.
  images?: string[]
  // 29 Dec 2026: labelled photo slots (metadata over `images[]`).
  imageSlots?: bookcarsTypes.CarImageSlots
  // F5b (W2-14): privately stored car documents.
  documents?: bookcarsTypes.CarDocument[]
  seats: number
  doors: number
  fuelPolicy: bookcarsTypes.FuelPolicy
  mileage: number
  cancellation: number
  amendments: number
  theftProtection: number
  collisionDamageWaiver: number
  fullInsurance: number
  additionalDriver: number
  range: string
  multimedia: string[]
  rating?: number
  ratingCount?: number
  trips: number
  co2?: number
  tankCapacityLitres?: number
  blockOnPay?: boolean
  bookingReservationVersion?: number
  /** GA-PAR-22: trash fields (lists carry the scalars, never the history). */
  deletedAt?: Date | null
  deletedBy?: Types.ObjectId
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
  // GA-PAR-08: financing block + document expiry dates (all optional)
  financing?: CarFinancing
  // F5b (W2-19): insurance policy data (provider + policy number live
  // next to the insurance expiry date; the policy file lives in the
  // `documents` array with kind `insurance`).
  insuranceProvider?: string
  insuranceType?: bookcarsTypes.CarInsuranceType
  franchiseAmount?: number
  franchiseReducedAmount?: number
  franchiseBuybackDailyRate?: number
  insurancePolicyNumber?: string
  insuranceExpiryDate?: Date
  technicalInspectionExpiryDate?: Date
  vignetteExpiryDate?: Date
  insuranceAmount?: number
  vignetteAmount?: number
  technicalInspectionAmount?: number
  gpsAmount?: number
  gpsExpiryDate?: Date
  otherDocumentExpiryDate?: Date
  // Scorecard #17: garage block (all optional, informational only).
  garage?: CarGarage
  // Scorecard #18: service state (all optional, informational only).
  service?: CarService
}

/**
 * Rating (PS-03, D4) — one rating per booking, left by the guest after
 * the rental ends. The car's aggregate is recomputed from these rows.
 *
 * @export
 * @interface Rating
 * @typedef {Rating}
 */
export interface Rating extends Document {
  booking: Types.ObjectId
  car: Types.ObjectId
  driver?: Types.ObjectId
  stars: number
  comment?: string
  // R36 gap-hunt #11 public-review moderation + erasure strip (#6).
  hiddenAt?: Date
  hiddenBy?: Types.ObjectId
  hiddenReason?: string
  attributionStrippedAt?: Date
  createdAt?: Date
  updatedAt?: Date
}

/**
 * CarInfo.
 *
 * @export
 * @interface CarInfo
 * @typedef {CarInfo}
 */
export interface CarInfo {
  _id?: Types.ObjectId
  name: string
  supplier: UserInfo
  minimumAge: number
  locations: Types.ObjectId[]
  price: number
  deposit: number
  available: boolean
  type: bookcarsTypes.CarType
  gearbox: bookcarsTypes.GearboxType
  aircon: boolean
  image?: string
  seats: number
  doors: number
  fuelPolicy: bookcarsTypes.FuelPolicy
  mileage: number
  cancellation: number
  amendments: number
  theftProtection: number
  collisionDamageWaiver: number
  fullInsurance: number
  additionalDriver: number
}

/**
 * BookingInfo.
 *
 * @export
 * @interface BookingInfo
 * @typedef {BookingInfo}
 */
export interface BookingInfo {
  _id?: Types.ObjectId
  reference?: string
  supplier: UserInfo
  car: Car
  driver: UserInfo
  pickupLocation: Types.ObjectId
  dropOffLocation: Types.ObjectId
  from: Date
  to: Date
  status: bookcarsTypes.BookingStatus
  cancellation?: boolean
  amendments?: boolean
  theftProtection?: boolean
  collisionDamageWaiver?: boolean
  fullInsurance?: boolean
  additionalDriver?: boolean
  _additionalDriver?: Types.ObjectId
  cancelRequest?: boolean
  /** F3 / W1 #9 — when the customer filed the cancel request. */
  cancelRequestAt?: Date
  /** F3 / W1 #9 — who filed the cancel request. */
  cancelRequestBy?: Types.ObjectId
  /** R10-C16 — customer amend request (mirror of cancelRequest). */
  amendRequest?: boolean
  amendRequestAt?: Date
  amendRequestBy?: Types.ObjectId
  amendRequestFrom?: Date
  amendRequestTo?: Date
  amendRequestPickupLocation?: Types.ObjectId
  amendRequestDropOffLocation?: Types.ObjectId
  amendRequestReason?: string
  /** F4 / W1 #7 — server-stamped no-show record (mark-no-show). */
  noShowAt?: Date
  /** F4 / W1 #7 — who marked the booking as a no-show. */
  noShowBy?: Types.ObjectId
  /** F3 / W1 #1 — staff cancellation record (see bookcars-types). */
  cancellationRecord?: Booking['cancellationRecord']
  price: number
  /** GA-PAR-22: trash fields (lists carry the scalars, never the history). */
  deletedAt?: Date | null
  deletedBy?: Types.ObjectId
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
}

/**
 * LocationValue Document.
 *
 * @export
 * @interface LocationValue
 * @typedef {LocationValue}
 * @extends {Document}
 */
export interface LocationValue extends Document {
  language: string
  value: string
}

/**
 * Country Document.
 *
 * @export
 * @interface Country
 * @typedef {Country}
 * @extends {Document}
 */
export interface Country extends Document {
  values: Types.ObjectId[]
  name?: string
  supplier?: Types.ObjectId
}

/**
 *CountryInfo.
 *
 * @export
 * @interface CountryInfo
 * @typedef {CountryInfo}
 */
export interface CountryInfo {
  _id?: Types.ObjectId
  name?: string
  values: LocationValue[]
}

/**
 * Location Document.
 *
 * @export
 * @interface Location
 * @typedef {Location}
 * @extends {Document}
 */
export interface Location extends Document {
  country: Types.ObjectId
  longitude?: number
  latitude?: number
  values: Types.ObjectId[]
  name?: string
  image?: string | null
  parkingSpots?: Types.ObjectId[] | null
  supplier?: Types.ObjectId
  parentLocation?: Types.ObjectId
}

/**
 *LocationInfo.
 *
 * @export
 * @interface LocationInfo
 * @typedef {LocationInfo}
 */
export interface LocationInfo {
  _id?: Types.ObjectId
  longitude: number
  latitude: number
  name?: string
  image?: string | null
  values: LocationValue[]
  parentLocation?: Types.ObjectId
}

/**
 * ParkingSpot Document.
 *
 * @export
 * @interface ParkingSpot
 * @typedef {ParkingSpot}
 * @extends {Document}
 */
export interface ParkingSpot extends Document {
  longitude: number
  latitude: number
  values: (Types.ObjectId | LocationValue)[]
  name?: string
}

/**
 * Notification Document.
 *
 * @export
 * @interface Notification
 * @typedef {Notification}
 * @extends {Document}
 */
export interface Notification extends Document {
  user: Types.ObjectId
  message: string
  booking: Types.ObjectId
  car: Types.ObjectId
  subjectType?: string
  subjectId?: string
  isRead?: boolean
}

/**
 * NotificationCounter Document.
 *
 * @export
 * @interface NotificationCounter
 * @typedef {NotificationCounter}
 * @extends {Document}
 */
export interface NotificationCounter extends Document {
  user: Types.ObjectId
  count?: number
}

/**
 * PushToken Document.
 *
 * @export
 * @interface PushToken
 * @typedef {PushToken}
 * @extends {Document}
 */
export interface PushToken extends Document {
  user: Types.ObjectId
  token: string
  // GH-23 - consecutive-failure counting for dead-token pruning.
  consecutiveFailures?: number
  lastFailureAt?: Date
  lastFailureReason?: string
}

/**
 * Token Document.
 *
 * @export
 * @interface Token
 * @typedef {Token}
 * @extends {Document}
 */
export interface Token extends Document {
  user: Types.ObjectId
  // SHA-256 hash of the emailed token (legacy rows: plaintext).
  token: string
  purpose?: 'confirm-email' | 'activate' | 'password-reset'
  expireAt?: Date
}

/**
 * RevokedSession Document (H-007 sign-out denylist entry).
 *
 * @export
 * @interface RevokedSession
 * @typedef {RevokedSession}
 * @extends {Document}
 */
export interface RevokedSession extends Document {
  sid: string
  user: Types.ObjectId
  expireAt: Date
}

/**
 * UserSession Document (R34 gap-hunt #5 - active-session registry
 * row, one per issued JWT sid; visibility/revoke surface only, the
 * RevokedSession denylist stays the enforcement mechanism).
 *
 * @export
 * @interface UserSession
 * @typedef {UserSession}
 * @extends {Document}
 */
export interface UserSession extends Document {
  sid: string
  user: Types.ObjectId
  tokenVersion?: number
  deviceLabel?: string
  userAgent?: string
  ip?: string
  lastSeenAt: Date
  expireAt: Date
  createdAt?: Date
  updatedAt?: Date
}

/**
 * BankDetails Document.
 *
 * @export
 * @interface BankDetails
 * @typedef {BankDetails}
 * @extends {Document}
 */
export interface BankDetails extends Document {
  accountHolder: string
  bankName: string
  iban: string
  swiftBic: string
  showBankDetailsPage: boolean
  // Wave 2.6 — per-agency RIB. Absent on the platform-global row.
  supplier?: Types.ObjectId
}

/**
 * Wave 2.11 — platform-admin cross-agency access audit (actor, agency,
 * action, timestamp). Written best-effort by the agency middleware.
 */
/**
 * GA #9 (1 Jan 2027) - append-only audit of membership exception /
 * branch-scope edits: who changed whose access, before and after.
 * Written only on a successful edit; refused edits write nothing.
 */
export interface MembershipAuditLog extends Document {
  actor: Types.ObjectId
  agency: Types.ObjectId
  membership: Types.ObjectId
  targetUser: Types.ObjectId
  before: { grant: string[], revoke: string[], locationIds: string[] }
  after: { grant: string[], revoke: string[], locationIds: string[] }
}

export interface AdminAccessLog extends Document {
  actor: Types.ObjectId
  // GH-07 — null when the row audits a platform-wide admin read (no
  // agency was named); an ObjectId when it audits one agency.
  agency?: Types.ObjectId | null
  action: string
  method?: string
  path?: string
}

/**
 * Setting Document.
 *
 * @export
 * @interface BankDetails
 * @typedef {BankDetails}
 * @extends {Document}
 */
export interface Setting extends Document {
  minPickupHours: number
  minRentalHours: number
  minPickupDropoffHour: number
  maxPickupDropoffHour: number
}

/**
 * Allowed driver's license file extensions.
 *
 * @type {string[]}
 */
export const allowedImageExtensions = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.tiff',
]

/**
 * Allowed driver's license file extensions.
 *
 * @type {string[]}
 */
export const allowedLicenseExtensions = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.tiff',
  '.pdf',
]

/**
 * Allowed supplier contract file extensions.
 *
 * @type {string[]}
 */
export const allowedContractExtensions = [
  '.pdf',
]


