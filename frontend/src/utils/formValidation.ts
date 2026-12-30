// E2E-A (25 Dec 2026) - shared pure form validation, identical in
// admin and frontend (same duplication pattern as aboutIdentity /
// languagePersistence). No imports: backend Jest imports both copies
// directly and asserts they agree.
//
// Why: inline dialogs converted with Number(value) everywhere, so
// whitespace became 0 (Number(' ') === 0), hex/exponent strings
// became money (Number('0x10') === 16, Number('1e9') === 1e9),
// negative balances and >100% commissions passed the client, and a
// quote could be saved with every field empty. The server stays
// authoritative; these guards make the form refuse clearly first,
// in the operator's language via the existing FIELD_NOT_VALID /
// ACTION_ERROR strings at the call sites.

export const MAX_FORM_MONEY_AMOUNT = 10_000_000

export const MAX_ODOMETER_KM = 9_999_999

/**
 * Strict decimal parse for form strings. Returns null for empty /
 * whitespace-only / hex / exponent / Infinity / comma-decimal /
 * Arabic-Indic digits (those are refused clearly by the form
 * instead of silently becoming 0 or NaN money). A plain number
 * input is accepted when finite.
 */
export const parseStrictNumber = (value: string | number | null | undefined): number | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export const isNonBlank = (value?: string | null): boolean => !!value && value.trim().length > 0

/**
 * R28 (gap-hunt #7) - Arabic-Indic (U+0660-U+0669), Extended
 * Arabic-Indic (U+06F0-U+06F9) and fullwidth (U+FF10-U+FF19) digits
 * are the same phone digits as ASCII (backend utils/digits mirror).
 * Validation accepts them; the API stores the ASCII form.
 */
export const normalizeDigits = (value: string): string => value.replace(
  /[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g,
  (ch) => {
    const code = ch.codePointAt(0) as number
    const base = code >= 0xFF10 ? 0xFF10 : code >= 0x06F0 ? 0x06F0 : 0x0660
    return String(code - base)
  },
)

export const normalizePhone = (phone?: string | null): string => normalizeDigits((phone || '').trim())

/** Plausible phone: optional +, separators allowed, 9-15 digits (Arabic-Indic digits count). */
export const isPlausiblePhone = (phone?: string | null): boolean => {
  if (!phone) {
    return false
  }
  const trimmed = normalizePhone(phone)
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) {
    return false
  }
  const digits = trimmed.replace(/\D/g, '').length
  return digits >= 9 && digits <= 15
}

export const isValidEmailAddress = (value?: string | null): boolean => (
  !!value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
)

/** Money form value: strict decimal, > 0 (or >= 0), never above the server ceiling. */
export const isMoneyValue = (value: string | number | null | undefined, allowZero = false): boolean => {
  const parsed = parseStrictNumber(value)
  return parsed !== null && (allowZero ? parsed >= 0 : parsed > 0) && parsed <= MAX_FORM_MONEY_AMOUNT
}

/**
 * Agent commission: percent mode is 0-100, fixed/per-day modes are
 * money amounts. Whitespace is not 0.
 */
export const isCommissionValueValid = (mode: string, value: string): boolean => {
  const parsed = parseStrictNumber(value)
  if (parsed === null || parsed < 0) {
    return false
  }
  return mode === 'percent' ? parsed <= 100 : parsed <= MAX_FORM_MONEY_AMOUNT
}

export interface QuoteNumbers {
  days: string
  dailyRate: string
  subtotal: string
  taxAmount: string
}

/**
 * Quote dialog numbers: each field empty-or-valid (days a whole
 * 1-3650, money within the ceiling), and the quote must carry an
 * amount basis - a subtotal, or days x daily rate. An all-empty
 * quote used to save as a 0 quote with a success notice.
 */
export const quoteNumbersValid = (quote: QuoteNumbers): boolean => {
  const days = quote.days.trim() === '' ? null : parseStrictNumber(quote.days)
  if (quote.days.trim() !== '' && (days === null || !Number.isInteger(days) || days < 1 || days > 3650)) {
    return false
  }
  for (const field of [quote.dailyRate, quote.subtotal, quote.taxAmount]) {
    if (field.trim() !== '' && !isMoneyValue(field, true)) {
      return false
    }
  }
  const hasSubtotal = quote.subtotal.trim() !== ''
  const hasDaysRate = quote.days.trim() !== '' && quote.dailyRate.trim() !== ''
  return hasSubtotal || hasDaysRate
}

/** Return/settlement rates: every field empty (unset) or a non-negative amount within the ceiling. */
export const returnRatesValid = (values: string[]): boolean => (
  values.every((value) => value.trim() === '' || isMoneyValue(value, true))
)

/** Cash opening/counted balance: required, non-negative, within the ceiling. */
export const cashBalanceValid = (value: string): boolean => isMoneyValue(value, true)

/** Inspection readings: odometer and fuel both present and in range. */
export const inspectionReadingsValid = (odometer: string, fuelLevel: string): boolean => {
  const odo = parseStrictNumber(odometer)
  const fuel = parseStrictNumber(fuelLevel)
  return odo !== null && odo >= 0 && odo <= MAX_ODOMETER_KM
    && fuel !== null && fuel >= 0 && fuel <= 100
}

/**
 * Odometer / mileage reading: strict decimal (exponent and hex
 * refused), 0 to the 7-digit odometer ceiling. Empty is valid only
 * when the field is optional (allowEmpty).
 */
export const isOdometerValue = (value: string, allowEmpty = false): boolean => {
  if (value.trim() === '') {
    return allowEmpty
  }
  const parsed = parseStrictNumber(value)
  return parsed !== null && parsed >= 0 && parsed <= MAX_ODOMETER_KM
}

/** Schedule interval: strict whole number, 1 to max (days or km). */
export const isIntervalValue = (value: string, max: number): boolean => {
  const parsed = parseStrictNumber(value)
  return parsed !== null && Number.isInteger(parsed) && parsed >= 1 && parsed <= max
}

/**
 * Date-only range (yyyy-mm-dd): both real dates and end not before
 * start. Same-day is valid - a garage work order scheduled and
 * finished the same day must not be refused.
 */
export const dateRangeValid = (start: string, end: string): boolean => {
  if (!start || !end) {
    return false
  }
  const from = new Date(`${start}T12:00:00`)
  const to = new Date(`${end}T12:00:00`)
  return Number.isFinite(from.getTime()) && Number.isFinite(to.getTime()) && to >= from
}

/**
 * Reminder notify-ahead offsets ("0, 24, 72"): every entry a whole
 * 0-720, no duplicates, at least one. Returns null when invalid -
 * the old parser silently dropped bad entries and saved [0], so
 * the reminder fired at a different time than typed.
 */
export const parseReminderOffsets = (text: string): number[] | null => {
  const parts = text.split(',').map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => part === '')) {
    return null
  }
  const offsets: number[] = []
  for (const part of parts) {
    const parsed = parseStrictNumber(part)
    if (parsed === null || !Number.isInteger(parsed) || parsed < 0 || parsed > 720 || offsets.includes(parsed)) {
      return null
    }
    offsets.push(parsed)
  }
  return offsets
}

/**
 * API error text safe to show: machine-code prefix stripped, HTML
 * error pages (proxy 502 etc.) replaced by the fallback instead of
 * raw markup in a toast, length capped.
 */
export const sanitizeApiErrorText = (text: string, fallback: string): string => {
  const trimmed = (text || '').trim()
  if (!trimmed || /<[a-z][\s\S]*>/i.test(trimmed)) {
    return fallback
  }
  const stripped = trimmed.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '')
  return stripped.length > 400 ? `${stripped.slice(0, 400)}…` : stripped
}

/** Excel import file: .xlsx only, non-empty, at most 10 MB. */
export const isImportFileValid = (name: string, size: number): boolean => (
  /\.xlsx$/i.test(name || '') && size > 0 && size <= 10 * 1024 * 1024
)

export interface TeamMemberForm {
  fullName: string
  email: string
  password: string
  role: string
}

/** Team create-member: non-blank name, real email, password at the app minimum, a role. */
export const teamMemberFormValid = (form: TeamMemberForm, passwordMinLength: number): boolean => (
  isNonBlank(form.fullName)
  && isValidEmailAddress(form.email)
  && form.password.length >= passwordMinLength
  && isNonBlank(form.role)
)
