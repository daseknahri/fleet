import { normalizeDigits } from './digits'

// R28 (gap-hunt #7) - Arabic-Indic / Extended / fullwidth digits are
// the same phone digits as ASCII. Every phone write path stores this
// normalised form (search/import/WhatsApp already assume ASCII), so
// an operator pasting from an Arabic keyboard is accepted and the
// stored value stays diallable/searchable in either digit script.
export const normalizePhone = (phone?: string | null): string => normalizeDigits((phone || '').trim())

// Opfix26 C (operator gap 12) - backend mirror of the admin
// clientWarnings phone rule, so the dashboard attention count, the
// clients attention filter and the per-row phoneInvalid flag all use
// one definition: optional +, separators allowed, 9-15 digits.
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

// Opfix27 B (opfix26 C residual) - one clear rejection text for every
// phone write path (create/signup/update/supplier/guest/import), so a
// non-form caller learns the rule instead of a bare "Invalid phone".
export const INVALID_PHONE_MESSAGE = 'Invalid phone: enter a valid phone number (9 to 15 digits, e.g. 0612345678 or +212612345678) (phone)'

/**
 * Update-path allowance: a new/changed number must be plausible, but
 * an unchanged already-saved implausible number stays allowed so the
 * record remains editable (the UI warns; fixing it is the operator's
 * choice, not a lockout). Empty/absent (clearing / not touching the
 * field) is always allowed here - required-ness is checked elsewhere.
 */
export const phoneChangeAllowed = (
  next?: string | null,
  existing?: string | null,
): boolean => {
  if (next === undefined || next === null || !next.trim()) {
    return true
  }
  return isPlausiblePhone(next) || normalizePhone(next) === normalizePhone(existing)
}

/**
 * Model-save twin of phoneChangeAllowed: a new document or a modified
 * phone path must be plausible; an untouched legacy value on an
 * existing document never blocks saving unrelated fields.
 */
export const isPhoneSaveAllowed = (
  value: string | null | undefined,
  isNew: boolean,
  isModified: boolean,
): boolean => !value?.trim() || isPlausiblePhone(value) || (!isNew && !isModified)

// Mongo-side twin of isPlausiblePhone for the attention filter:
// a plausible stored phone matches, anything else non-empty does not.
export const PLAUSIBLE_PHONE_REGEX = /^\+?(?:\D*\d){9,15}\D*$/

/**
 * "Customer needs attention" match: no client documents at all, an
 * expired identity date, or a stored phone that cannot be dialled
 * (present but not plausible). A missing phone alone is not flagged
 * here - email-only customers are legitimate.
 */
export const clientAttentionMatch = (now: Date): Record<string, unknown>[] => [
  { clientDocuments: { $exists: false } },
  { clientDocuments: { $size: 0 } },
  { cinExpiry: { $lt: now } },
  { passportExpiry: { $lt: now } },
  { licenseExpiry: { $lt: now } },
  { phone: { $exists: true, $nin: [null, ''], $not: PLAUSIBLE_PHONE_REGEX } },
]
