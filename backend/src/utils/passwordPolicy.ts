import * as bookcarsTypes from ':bookcars-types'

/**
 * R33 (gap-hunt #4) - one password floor for every password-SET path.
 *
 * Before this, all six set paths (client signup, admin signup,
 * operator-created user, activation / password reset, change-password,
 * forced change, staff creation) accepted any 6-character password,
 * including the credential-stuffing staples. Staff / Owner / Admin
 * accounts guard cash confirmation, RIB edits and client documents,
 * so they get the stronger floor; client accounts keep lower friction
 * but still clear the old 6 and the common list.
 *
 * Existing passwords are NOT invalidated: sign-in never consults this
 * module, no forced reset is stamped, and the UI sign-in / current-
 * password fields accept any non-empty value. The rule bites only at
 * the next set / change.
 *
 * The common check is a small embedded list (no network, no breached-
 * password service): exact matches, a core word with trailing digits /
 * punctuation stripped (password123!, qwerty2024), simple leetspeak
 * folding (p@ssw0rd), all-same-character and straight keyboard /
 * alphabet sequences. It is a floor against stuffing lists, not a
 * strength meter: a long passphrase always passes.
 */

export const CLIENT_PASSWORD_MIN_LENGTH = 8
export const PRIVILEGED_PASSWORD_MIN_LENGTH = 10

/**
 * bcrypt only ever reads the first 72 bytes: a longer password would
 * silently collide with any other password sharing that prefix, so
 * set paths refuse it instead of storing a truncated credential.
 */
export const PASSWORD_MAX_BYTES = 72

export const passwordMinLengthForUserType = (userType?: string | null): number => (
  userType === bookcarsTypes.UserType.User
    ? CLIENT_PASSWORD_MIN_LENGTH
    : PRIVILEGED_PASSWORD_MIN_LENGTH
)

const COMMON_CORES = new Set([
  'password', 'passwd', 'passw0rd', 'qwerty', 'azerty', 'letmein',
  'welcome', 'bienvenue', 'admin', 'administrator', 'changeme',
  'login', 'master', 'dragon', 'monkey', 'football', 'baseball',
  'iloveyou', 'sunshine', 'princess', 'superman', 'batman',
  'starwars', 'pokemon', 'naruto', 'computer', 'internet',
  'samsung', 'google', 'facebook', 'instagram', 'whatsapp',
  'maroc', 'morocco', 'tanger', 'tangier', 'casablanca', 'agadir',
  'rabat', 'marrakech', 'gestionauto', 'bookcars', 'fleetrent',
  'voiture', 'location', 'agence', 'rental', 'rentcar', 'carental',
  'soleil', 'bonjour', 'merci', 'amour', 'famille', 'maison',
])

const COMMON_EXACT = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890',
  '111111', '000000', '123123', '654321', '666666', '7777777',
  '88888888', '987654321', '112233', '121212', '123321', 'abc123',
  'a123456', '1q2w3e', '1q2w3e4r', 'qazwsx', 'zxcvbnm', 'qwerty123',
  'azerty123', 'password1', 'password123', 'admin123', 'welcome1',
  'letmein1', 'football1', 'baseball1', 'sunshine1', 'princess1',
  'trustno1', 'starwars1', 'pokemon1', 'naruto1', 'lol12345',
  'abcd1234', 'aaaa1111', 'qwertyuiop', 'azertyuiop', 'asdfghjkl',
  'zxcvbnm123', '123qweasd', 'pass1234', 'test1234', 'demo1234',
  'changeme1', 'default1', 'secret1', 's3cret123',
])

const leetFold = (value: string): string => value
  .replace(/[@4]/g, 'a')
  .replace(/0/g, 'o')
  .replace(/3/g, 'e')
  .replace(/[1!|]/g, 'i')
  .replace(/[$5]/g, 's')
  .replace(/7/g, 't')

const isSequence = (value: string): boolean => {
  if (value.length < 8) {
    return false
  }
  let ascending = true
  let descending = true
  for (let i = 1; i < value.length; i++) {
    const diff = value.charCodeAt(i) - value.charCodeAt(i - 1)
    if (diff !== 1) {
      ascending = false
    }
    if (diff !== -1) {
      descending = false
    }
  }
  return ascending || descending
}

export const isCommonPassword = (password: string): boolean => {
  const lower = password.toLowerCase()
  if (COMMON_EXACT.has(lower)) {
    return true
  }
  // All one character repeated (aaaaaaaaaa) is in every stuffing list.
  if (/^(.)\1+$/.test(lower)) {
    return true
  }
  if (isSequence(lower)) {
    return true
  }
  // Core word + trailing digits / punctuation, leetspeak folded:
  // Password2024!, p@ssw0rd, Qwerty123 all reduce to a listed core.
  const core = leetFold(lower.replace(/[^a-z]+$/g, ''))
  return COMMON_CORES.has(core)
}

export type PasswordValidationReason = 'too-short' | 'too-common' | 'too-long' | 'not-a-string'

export interface PasswordValidation {
  ok: boolean
  minLength: number
  reason?: PasswordValidationReason
  message?: string
}

/**
 * Validate a NEW password for an account of the given type. Client
 * accounts (UserType.User) get the 8 floor; Admin / Supplier (agency
 * owner) / Staff - and any unknown type, failing strong - get 10.
 */
export const validatePassword = (
  password: unknown,
  userType?: string | null,
): PasswordValidation => {
  const minLength = passwordMinLengthForUserType(userType)
  if (typeof password !== 'string' || password.length < minLength) {
    return {
      ok: false,
      minLength,
      reason: typeof password === 'string' ? 'too-short' : 'not-a-string',
      message: `Password must be at least ${minLength} characters long`,
    }
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return {
      ok: false,
      minLength,
      reason: 'too-long',
      message: `Password must be at most ${PASSWORD_MAX_BYTES} characters long`,
    }
  }
  if (isCommonPassword(password)) {
    return {
      ok: false,
      minLength,
      reason: 'too-common',
      message: 'Password is too common: choose a less predictable password',
    }
  }
  return { ok: true, minLength }
}
