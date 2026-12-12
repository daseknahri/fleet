/**
 * R16 P3-3 — pending WhatsApp claim expiry policy.
 *
 * A customer-declared bank transfer (Pending, source WhatsApp) blocks a
 * different-amount redeclaration indefinitely while staff have not
 * decided it. That is correct while the claim is fresh — the transfer
 * may still arrive — but an ignored queue row must not trap the
 * customer forever.
 *
 * Policy (safe default, configurable): after
 * BC_WHATSAPP_CLAIM_EXPIRY_DAYS (default 7, clamped 1..90) a Pending
 * claim is STALE:
 *  - staff see an explicit stale flag in the WhatsApp queue;
 *  - the customer may declare again with a different amount. The old
 *    claim is NOT silently rejected/deleted: it moves to the explicit
 *    RefundOwed / needs-review state (the original transfer may have
 *    arrived, so staff must verify it and refund if owed), and the new
 *    declaration becomes the single Pending claim.
 * Nothing here auto-rejects a money claim.
 */

export const WHATSAPP_CLAIM_EXPIRY_DEFAULT_DAYS = 7
export const WHATSAPP_CLAIM_EXPIRY_MIN_DAYS = 1
export const WHATSAPP_CLAIM_EXPIRY_MAX_DAYS = 90

/** Parse + clamp the configured expiry; invalid values fall back to the default. */
export const parseWhatsAppClaimExpiryDays = (raw: string | number | undefined | null): number => {
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(parsed)) {
    return WHATSAPP_CLAIM_EXPIRY_DEFAULT_DAYS
  }
  return Math.min(WHATSAPP_CLAIM_EXPIRY_MAX_DAYS, Math.max(WHATSAPP_CLAIM_EXPIRY_MIN_DAYS, Math.floor(parsed)))
}

/** Instant at which a claim declared at `declaredAt` becomes stale. */
export const whatsappClaimStaleAt = (declaredAt: Date | string, expiryDays: number): Date =>
  new Date(new Date(declaredAt).getTime() + expiryDays * 24 * 60 * 60 * 1000)

/** True when a Pending claim declared at `declaredAt` is past the expiry at `now`. */
export const isWhatsAppClaimStale = (
  declaredAt: Date | string | undefined | null,
  now: Date,
  expiryDays: number,
): boolean => {
  if (!declaredAt) {
    return false
  }
  const declared = new Date(declaredAt).getTime()
  return Number.isFinite(declared) && now.getTime() >= whatsappClaimStaleAt(declaredAt, expiryDays).getTime()
}
