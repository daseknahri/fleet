import crypto from 'node:crypto'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

/**
 * R35 (gap-hunt #1 + #11) - optional TOTP two-factor authentication
 * and dormant-account policy for the accounts that move money.
 *
 * Policy is OPTIONAL by default (jyoti's required-vs-optional ruling
 * is still owed): nothing here enrols anybody, and a non-enrolled
 * sign-in is byte-for-byte the pre-R35 flow. Enrolment is opt-in per
 * account from the admin security page, reversible with
 * password + TOTP, and there is no lockout path for existing users.
 *
 * The TOTP secret cannot be hashed (verification needs the secret),
 * so it is encrypted at rest with AES-256-GCM. The key is derived
 * with HKDF-SHA256 from BC_TWO_FACTOR_ENCRYPTION_KEY when configured,
 * otherwise from the JWT secret with a dedicated info string, so
 * existing copies work with no new env while a dedicated key stays
 * available. Rotating that key material invalidates enrolled
 * secrets (recovery codes still work, then re-enrol).
 * Recovery codes are high-entropy and single-use; only their
 * SHA-256 hashes are stored, shown to the user exactly once.
 */

export const TWO_FACTOR_MAX_FAILED_ATTEMPTS = 5
export const TWO_FACTOR_LOCKOUT_MS = 15 * 60 * 1000
export const TWO_FACTOR_CHALLENGE_TTL_SECONDS = 5 * 60
export const TWO_FACTOR_PENDING_TTL_MS = 15 * 60 * 1000
export const RECOVERY_CODE_COUNT = 10
/** R35 #11: staff with no sign-in for longer than this are dormant. */
export const DORMANT_AFTER_DAYS = 90

/** Account types that may enrol: Admin / Supplier (Owner) / Staff. */
export const twoFactorEligible = (type?: string): boolean => (
  type === bookcarsTypes.UserType.Admin
  || type === bookcarsTypes.UserType.Supplier
  || type === bookcarsTypes.UserType.Staff
)

// ------------------------------------------------------------------
// Base32 (RFC 4648, no padding - the authenticator-app alphabet)
// ------------------------------------------------------------------

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export const base32Encode = (buffer: Buffer): string => {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return output
}

export const base32Decode = (input: string): Buffer => {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, '')
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char)
    if (index === -1) {
      throw new Error('Invalid base32 secret')
    }
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

// ------------------------------------------------------------------
// TOTP (RFC 6238, HMAC-SHA1, 30s step, 6 digits - authenticator default)
// ------------------------------------------------------------------

export const TOTP_STEP_SECONDS = 30
export const TOTP_DIGITS = 6

export const generateTotpSecret = (): string => base32Encode(crypto.randomBytes(20))

export const totpCounterFor = (at: Date = new Date()): number => (
  Math.floor(at.getTime() / 1000 / TOTP_STEP_SECONDS)
)

export const totpCodeForCounter = (secretBase32: string, counter: number): string => {
  const counterBuffer = Buffer.alloc(8)
  counterBuffer.writeBigUInt64BE(BigInt(counter))
  const digest = crypto
    .createHmac('sha1', base32Decode(secretBase32))
    .update(counterBuffer)
    .digest()
  const offset = digest[digest.length - 1] & 0x0f
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff)
  return String(binary % (10 ** TOTP_DIGITS)).padStart(TOTP_DIGITS, '0')
}

export const totpCode = (secretBase32: string, at: Date = new Date()): string => (
  totpCodeForCounter(secretBase32, totpCounterFor(at))
)

/** Accept Arabic-Indic / Eastern Arabic digits typed on Arabic keyboards. */
export const normalizeCodeDigits = (code: string): string => code
  .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
  .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
  .replace(/[\s-]/g, '')

/**
 * Verify a TOTP code with a +/-1 step window. Returns the matched
 * counter (so the caller can refuse replays of the same code), or
 * null. A counter at or below `lastUsedCounter` never verifies again.
 */
export const verifyTotp = (
  secretBase32: string,
  code: string,
  options: { at?: Date, lastUsedCounter?: number } = {},
): number | null => {
  const normalized = normalizeCodeDigits(String(code || ''))
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(normalized)) {
    return null
  }
  const current = totpCounterFor(options.at)
  for (const counter of [current, current - 1, current + 1]) {
    if (options.lastUsedCounter !== undefined && counter <= options.lastUsedCounter) {
      continue
    }
    const expected = totpCodeForCounter(secretBase32, counter)
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(normalized))) {
      return counter
    }
  }
  return null
}

export const otpauthUri = (secretBase32: string, account: string, issuer: string): string => {
  const label = encodeURIComponent(`${issuer}:${account}`)
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  })
  return `otpauth://totp/${label}?${params.toString()}`
}

// ------------------------------------------------------------------
// Secret encryption at rest (AES-256-GCM, versioned envelope)
// ------------------------------------------------------------------

const encryptionKey = (): Buffer => {
  const material = env.TWO_FACTOR_ENCRYPTION_KEY || env.JWT_SECRET
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    Buffer.from(material, 'utf8'),
    Buffer.from('ga-two-factor-v1', 'utf8'),
    Buffer.from('totp-secret-encryption', 'utf8'),
    32,
  ))
}

export const encryptTotpSecret = (secretBase32: string): string => {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.')
}

export const decryptTotpSecret = (envelope: string): string => {
  const [version, iv, tag, ciphertext] = String(envelope || '').split('.')
  if (version !== 'v1' || !iv || !tag || !ciphertext) {
    throw new Error('Unsupported two-factor secret envelope')
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    encryptionKey(),
    Buffer.from(iv, 'base64url'),
  )
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
}

// ------------------------------------------------------------------
// Recovery codes (shown once, hashed at rest, single-use)
// ------------------------------------------------------------------

const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export const normalizeRecoveryCode = (code: string): string => (
  String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
)

export const hashRecoveryCode = (code: string): string => crypto
  .createHash('sha256')
  .update(normalizeRecoveryCode(code), 'utf8')
  .digest('hex')

export const generateRecoveryCodes = (count = RECOVERY_CODE_COUNT): string[] => {
  const codes: string[] = []
  while (codes.length < count) {
    const groups: string[] = []
    for (let group = 0; group < 3; group += 1) {
      let part = ''
      for (let i = 0; i < 4; i += 1) {
        part += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)]
      }
      groups.push(part)
    }
    const code = groups.join('-')
    if (!codes.includes(code)) {
      codes.push(code)
    }
  }
  return codes
}

/** Index of the stored hash matching `code`, or -1. Constant-shape compare. */
export const recoveryCodeIndex = (hashes: string[], code: string): number => {
  const candidate = Buffer.from(hashRecoveryCode(code), 'utf8')
  let found = -1
  hashes.forEach((hash, index) => {
    const stored = Buffer.from(String(hash), 'utf8')
    if (stored.length === candidate.length && crypto.timingSafeEqual(stored, candidate)) {
      found = index
    }
  })
  return found
}

// ------------------------------------------------------------------
// Dormant staff (R35 #11)
// ------------------------------------------------------------------

/**
 * Dormant = no successful sign-in for more than DORMANT_AFTER_DAYS.
 * Accounts that never signed in count from their creation date, so a
 * provisioned-but-unused counter login still surfaces. Unknown dates
 * are never flagged (no false alarm on legacy rows without stamps).
 */
export const isDormant = (
  lastLoginAt?: Date | string | null,
  createdAt?: Date | string | null,
  now: Date = new Date(),
): boolean => {
  const reference = lastLoginAt || createdAt
  if (!reference) {
    return false
  }
  const time = new Date(reference).getTime()
  if (Number.isNaN(time)) {
    return false
  }
  return now.getTime() - time > DORMANT_AFTER_DAYS * 24 * 60 * 60 * 1000
}
