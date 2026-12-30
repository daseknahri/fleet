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

// Opfix26 C (operator gap 12) - customer contact/document truth.
// A stored phone like 0521454 (7 digits) was accepted and shown as if
// usable. Plausible = optional +, separators allowed, 9-15 digits
// (Moroccan numbers are 10 digits, +212 form is 12). Empty is not
// "invalid" here - required-ness is the form's separate rule.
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

// Opfix27 B - admin mirror of backend normalizeWhatsAppNumber
// acceptance (utils/whatsappNumber.ts): a WhatsApp number must become
// a wa.me international number - Moroccan local 06.../05... (0 + 9
// digits) or international (+212... / 00212...), 8-15 digits total
// after conversion. Stricter than isPlausiblePhone on purpose:
// 061234567 (9 digits) is a plausible phone but a dead WhatsApp link,
// and the API refuses it - the form must refuse it first, clearly.
export const isAcceptableWhatsAppNumber = (value?: string | null): boolean => {
  const trimmed = normalizePhone(value)
  if (!trimmed || !/^\+?[0-9][0-9 .()-]*$/.test(trimmed)) {
    return false
  }
  let digits = trimmed.replace(/[^0-9]/g, '')
  if (trimmed.startsWith('+')) {
    // already international
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2)
  } else if (/^0[0-9]{9}$/.test(digits)) {
    digits = `212${digits.slice(1)}`
  }
  return /^[1-9][0-9]{7,14}$/.test(digits)
}

export interface CustomerWarningRow {
  documentsMissing?: boolean
  documentsExpired?: boolean
  clientDocumentsCount?: number
  phone?: string
  phoneInvalid?: boolean
}

/** Needs operator attention: no/expired documents, or an unusable phone. */
export const customerNeedsAttention = (row: CustomerWarningRow): boolean => (
  row.documentsMissing === true
  || row.documentsExpired === true
  || row.clientDocumentsCount === 0
  || row.phoneInvalid === true
  || (!!row.phone?.trim() && !isPlausiblePhone(row.phone))
)
