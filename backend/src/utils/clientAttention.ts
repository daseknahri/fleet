// Opfix26 C (operator gap 12) - backend mirror of the admin
// clientWarnings phone rule, so the dashboard attention count, the
// clients attention filter and the per-row phoneInvalid flag all use
// one definition: optional +, separators allowed, 9-15 digits.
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
