/**
 * R13-LIFE-08 - the default payment deadline (user decision 7 Dec
 * 2026): 7 days before pickup when pickup is more than 7 days out.
 *
 * Opfix26 B - when pickup is within 7 days the deadline is the
 * pickup instant itself, never the confirm/creation instant and
 * never before pickup: the old "immediate (now)" stamp read as
 * "payment due 02:20" for a client who had not even picked the car
 * up yet (actual sortie 03:10) and flagged overdue before handover.
 * The 48h payment-due reminder window still catches it. A pickup
 * already past and unpaid is due now (immediate chase).
 *
 * The deadline is a staff-queue trigger, never an auto-release: at
 * the deadline the hold surfaces on the confirmed-unpaid list +
 * reminder, and a human decides. REVERSIBLE DEFAULT - change
 * PAYMENT_DUE_DAYS_BEFORE_PICKUP below (and the matching comment on
 * the Booking model) to change the default.
 */
export const PAYMENT_DUE_DAYS_BEFORE_PICKUP = 7

export const defaultPaymentDueBy = (from: Date | string, now = new Date()): Date => {
  const pickupAt = new Date(from).getTime()
  const weekBeforePickup = pickupAt - PAYMENT_DUE_DAYS_BEFORE_PICKUP * 24 * 60 * 60 * 1000
  if (weekBeforePickup > now.getTime()) {
    return new Date(weekBeforePickup)
  }
  return new Date(Math.max(now.getTime(), pickupAt))
}
