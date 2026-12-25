// Opfix26 C (operator gap 12) - customer contact/document truth.
// A stored phone like 0521454 (7 digits) was accepted and shown as if
// usable. Plausible = optional +, separators allowed, 9-15 digits
// (Moroccan numbers are 10 digits, +212 form is 12). Empty is not
// "invalid" here - required-ness is the form's separate rule.
export const isPlausiblePhone = (phone?: string | null): boolean => {
  if (!phone) {
    return false
  }
  const trimmed = phone.trim()
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) {
    return false
  }
  const digits = trimmed.replace(/\D/g, '').length
  return digits >= 9 && digits <= 15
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
