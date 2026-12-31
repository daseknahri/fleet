/**
 * Opfix27 A - storefront mirrors of the backend time rules (keep in
 * sync with backend casablancaWall.isCasablancaMidnight and
 * paymentDue.effectivePaymentDueBy).
 *
 * A planned endpoint at exactly 00:00 Africa/Casablanca is a
 * date-only placeholder: checkout asks the customer to confirm it is
 * the real agreed time (confirmMidnightTimes) instead of silently
 * contracting midnight. A stored payment due strictly between
 * pickup-7d and pickup with no audited explicit override is an old
 * confirm-instant stamp and reads as due at pickup.
 */

import { agencyTimeZone } from './agencyTimezone'

export const isCasablancaMidnight = (value: Date | string | undefined | null): boolean => {
  if (!value) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const parts = new Intl.DateTimeFormat('en-GB', {
    // R35: configured agency zone (VITE_BC_TIMEZONE), read at call
    // time; Checkout imports env.config, which runs the setter.
    timeZone: agencyTimeZone(), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0)
  return get('hour') % 24 === 0 && get('minute') === 0 && get('second') === 0
}

export const effectivePaymentDueBy = (
  stored: Date | string | undefined | null,
  from: Date | string | undefined | null,
  explicitOverride = false,
): Date | undefined => {
  if (!stored) return undefined
  const dueAt = new Date(stored).getTime()
  if (Number.isNaN(dueAt)) return undefined
  if (explicitOverride || !from) return new Date(dueAt)
  const pickupAt = new Date(from).getTime()
  if (Number.isNaN(pickupAt)) return new Date(dueAt)
  const advanceDeadline = pickupAt - 7 * 24 * 60 * 60 * 1000
  if (dueAt > advanceDeadline && dueAt < pickupAt) return new Date(pickupAt)
  return new Date(dueAt)
}
