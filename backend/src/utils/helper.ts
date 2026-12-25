import { constants } from 'node:fs'
import asyncFs from 'node:fs/promises'
import path from 'node:path'
import mongoose from 'mongoose'
import validator from 'validator'
import Stripe from 'stripe'
import { nanoid } from 'nanoid'
import { wallDaysBetween } from './casablancaWall'
import { isPlausiblePhone } from './clientAttention'

/**
 * Convert string to boolean.
 *
 * @export
 * @param {string} input
 * @returns {boolean}
 */
export const StringToBoolean = (input: string): boolean => {
  try {
    return Boolean(JSON.parse(input.toLowerCase()))
  } catch {
    return false
  }
}

/**
 * Check if a file or a folder exists.
 *
 * @export
 * @async
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
export const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await asyncFs.access(filePath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Create a folder recursively.
 *
 * @export
 * @async
 * @param {string} folder
 * @param {boolean} recursive
 * @returns {Promise<void>}
 */
export const mkdir = async (folder: string) => {
  await asyncFs.mkdir(folder, { recursive: true })
}

/**
 * Removes a start line terminator character from a string.
 *
 * @export
 * @param {string} str
 * @param {string} char
 * @returns {string}
 */
export const trimStart = (str: string, char: string): string => {
  let res = str
  while (res.charAt(0) === char) {
    res = res.substring(1, res.length)
  }
  return res
}

/**
 * Removes a leading and trailing line terminator character from a string.
 *
 * @export
 * @param {string} str
 * @param {string} char
 * @returns {string}
 */
export const trimEnd = (str: string, char: string): string => {
  let res = str
  while (res.charAt(res.length - 1) === char) {
    res = res.substring(0, res.length - 1)
  }
  return res
}

/**
 * Removes a stating, leading and trailing line terminator character from a string.
 *
 * @export
 * @param {string} str
 * @param {string} char
 * @returns {string}
 */
export const trim = (str: string, char: string): string => {
  let res = trimStart(str, char)
  res = trimEnd(res, char)
  return res
}

/**
 * Join two url parts.
 *
 * @export
 * @param {string} part1
 * @param {string} part2
 * @returns {string}
 */
export const joinURL = (part1: string, part2: string): string => {
  if (!part2) return ''
  if (!part1) return part2
  const p1 = trimEnd(part1, '/')
  const p2 = part2.startsWith('/') ? part2.substring(1) : part2
  return `${p1}/${p2}`
}

/**
 * Get filename without extension.
 *
 * @export
 * @param {string} filename
 * @returns {string}
 */
export const getFilenameWithoutExtension = (filename: string): string => path.parse(filename).name

/**
 * Clone an object or an array.
 *
 * @param {*} obj
 * @returns {*}
 */
export const clone = (obj: any) => (Array.isArray(obj) ? Array.from(obj) : ({ ...obj }))

/**
 * Check ObjectId.
 *
 * @param {?string} id
 * @returns {boolean}
 */
export const isValidObjectId = (id?: string) => mongoose.isValidObjectId(id)

/**
 * Check email.
 *
 * @param {string} email
 * @returns {boolean}
 */
// R26 — validator.isEmail throws on non-strings; a JSON object/array
// email must read as invalid, never as a 500.
export const isValidEmail = (email?: unknown) => typeof email === 'string' && !!email && validator.isEmail(email)

// Opfix27 B (opfix26 C residual) - the plausible 9-15 digit rule
// (clientAttention), type-guarded. The old any-locale mobile check
// accepted short numbers like 0521454 (7 digits) as usable contact.
export const isValidPhone = (phone?: unknown) => typeof phone === 'string' && isPlausiblePhone(phone)

/**
 * Generate user token.
 *
 * @returns {string}
 */
export const generateToken = () => `${nanoid()}-${Date.now()}`

/**
 * The IETF language tag of the locale Checkout is displayed in.
 *
 * @param {string} locale
 * @returns {Stripe.Checkout.SessionCreateParams.Locale}
 */
export const getStripeLocale = (locale: string): Stripe.Checkout.SessionCreateParams.Locale => {
  const locales = [
    'bg',
    'cs',
    'da',
    'de',
    'el',
    'en',
    'en-GB',
    'es',
    'es-419',
    'et',
    'fi',
    'fil',
    'fr',
    'fr-CA',
    'hr',
    'hu',
    'id',
    'it',
    'ja',
    'ko',
    'lt',
    'lv',
    'ms',
    'mt',
    'nb',
    'nl',
    'pl',
    'pt',
    'pt-BR',
    'ro',
    'ru',
    'sk',
    'sl',
    'sv',
    'th',
    'tr',
    'vi',
    'zh',
    'zh-HK',
    'zh-TW',
  ]

  if (locales.includes(locale)) {
    return locale as Stripe.Checkout.SessionCreateParams.Locale
  }

  return 'auto'
}

/**
 * Format PayPal price.
 *
 * Example:
 * 1          1.00
 * 1.2        1.20
 * 1.341      1.34
 * 1.345      1.34
 * 1.378      1.37
 *
 * @param {number} price
 * @returns {string}
 */
export const formatPayPalPrice = (price: number) => (Math.floor(price * 100) / 100).toFixed(2)

/**
 * Delay in milliseconds.
 *
 * @param {number} ms 
 * @returns {*} 
 */
export const delay = (ms: number) => new Promise((res) => setTimeout(res, ms))

/**
 * R13-ROB-04 — keys whose values must never reach a log line or a
 * Sentry event. Matched case-insensitively against the key name;
 * `email`/`phone`/`address` are PII, the rest are credentials or
 * payment identifiers (IBAN, SWIFT/BIC, card data). Add a key here
 * — never at a call site — when a new sensitive field appears.
 */
const REDACTED_VALUE = '[REDACTED]'
const SENSITIVE_KEY = /password|token|secret|iban|swift|bic|accountNumber|cardNumber|cvv|email|phone|address|fullName|birth|cinNumber|passport|license|licence|signature|rib|customerId|sessionId|paymentIntent|paypalOrder|authorization|cookie|(^|_)notes$/i
const MAX_REDACT_DEPTH = 5
const MAX_STRINGIFIED_LENGTH = 10000

/**
 * Deep-redacts a value for logging: any object key matching
 * SENSITIVE_KEY (case-insensitive) becomes '[REDACTED]', nested
 * objects and arrays included. Depth is capped at 5 (deeper values
 * become '[DEPTH LIMIT]') so a circular or giant body cannot blow
 * up the log line — the cap also bounds circular structures.
 *
 * @param {*} value
 * @param {number} depth
 * @returns {*}
 */
export const redactForLog = (value: any, depth = 0): any => {
  if (depth > MAX_REDACT_DEPTH) {
    return '[DEPTH LIMIT]'
  }
  if (value instanceof Date) {
    return value
  }
  if (typeof value === 'string') {
    return redactText(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item, depth + 1))
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? REDACTED_VALUE : redactForLog(val, depth + 1)
    }
    return out
  }
  return value
}

/**
 * Safe stringify object — redacted (R13-ROB-04). The redacted form
 * is what is stringified, so error logs and Sentry extras can never
 * carry an IBAN, SWIFT, email, phone, password, token or secret.
 * Truncated at 10,000 chars so a giant body cannot blow up the log
 * line. Circular input falls back to the existing marker string.
 *
 * @param {*} obj
 * @returns {string}
 */
export const safeStringify = (obj: any) => {
  try {
    const str = JSON.stringify(redactForLog(obj))
    return str.length > MAX_STRINGIFIED_LENGTH
      ? `${str.slice(0, MAX_STRINGIFIED_LENGTH)}…[TRUNCATED]`
      : str
  } catch {
    return '[Unserializable object]'
  }
}

/**
 * Redacts PII/secrets inside free text (messages, error text,
 * stacks) for logging. R15 (FE A1/B7) — emails, provider keys,
 * bearer/JWT/push tokens, credential key=value pairs, token URL
 * segments and bare long token-like segments are masked. ROB-04 — err.message /
 * err.stack are plain strings, so redactForLog cannot see the PII
 * inside them; logger.ts routes both through here before writing.
 * Structured fields are additionally covered by
 * redactForLog/safeStringify; this is the free-text leg.
 *
 * @param {string} text
 * @returns {string}
 */
export const redactText = (text: string): string => {
  if (typeof text !== 'string' || text.length === 0) {
    return text
  }
  return text
    // Emails first (they also appear inside token URLs).
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED EMAIL]')
    // Provider / bearer credentials with a recognisable shape.
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/\bwhsec_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/ExponentPushToken\[[^\]]*\]/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, '[REDACTED]')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    // key=value / "key":"value" pairs for credential-shaped keys.
    .replace(/((?:password|token|secret|authorization|cookie|sessionId|customerId|paymentIntentId|paypalOrderId)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]')
    // Token-bearing URL paths: /confirm-email/<email>/<token>,
    // /check-token/<type>/<id>/<email>/<token>, ?t=<token> and friends.
    .replace(/((?:confirm-email|check-token|verify-recaptcha|resend|activate|reset-password)\/[^\s/]*\/)[^\s/]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:t|token|access_token|sessionId)=)[^&\s]+/gi, '$1[REDACTED]')
    // Bare long token-like segments (nanoid + timestamp, randomUUID
    // is 36 chars with dashes, activation tokens are longer). Plain
    // 24-hex ObjectIds stay readable: they are identifiers, not
    // credentials, and logs key on them.
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, (segment) => (/^[0-9a-f]{24}$/i.test(segment) || !/[0-9]/.test(segment) || !/[A-Za-z]/.test(segment) ? segment : '[REDACTED]'))
}

/**
 * Get number of days between two dates, on the Casablanca wall
 * calendar (R6-05): `wallDaysBetween` counts wall days, not elapsed
 * milliseconds - a fall-back night is 25 real hours for 24 wall
 * hours, and the old `ceil(elapsedMs / 86400000)` charged 2 days for
 * a 1-wall-day rental spanning it. See `casablancaWall.ts`.
 *
 * @param {?Date} [from]
 * @param {?Date} [to]
 * @returns {number}
 */
export const days = (from?: Date, to?: Date) =>
  (from && to && wallDaysBetween(from, to)) || 0

/**
 * Days between two dates, floored at zero: an inverted range (to before
 * from) is 0 days, never negative. Use wherever a day count feeds money
 * or a filter (commission, settlement preview, availability projection);
 * entry points that take a range from outside must ALSO refuse it with
 * 400 'Invalid rental dates' (see GH-39 items 1b/1c) — a floored 0 must
 * never reach a `if (days)` filter, where it would silently drop the
 * filter instead of refusing the request.
 */
export const daysOrZero = (from?: Date, to?: Date) => Math.max(0, days(from, to))

/**
 * Validate language code (ISO 639-1).
 *
 * @param {string} lang 
 * @returns {boolean} 
 */
export const validateLanguage = (lang: string) =>
  /^[a-z]{2}$/.test(lang)
