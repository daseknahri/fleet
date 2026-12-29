import * as bookcarsTypes from ':bookcars-types'

/**
 * Pure fine rules, no DB (R4 canonical union: lane 7db66cea rules on
 * the base docs/fines statuses). Hard-questions section 7: the avis
 * goes to the carte-grise holder; the company has 30 days from
 * notification to designate the driver on NARSA Infractions PRO,
 * otherwise the infraction is deemed the holder's. Designate first;
 * pay-and-recharge is the fallback (pending charge, approval decides).
 */
export const FINE_DESIGNATION_WINDOW_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

export const fineDeadline = (notificationDate: Date): Date =>
  new Date(notificationDate.getTime() + FINE_DESIGNATION_WINDOW_DAYS * DAY_MS)

/** Whole days left until the deadline (negative = overdue). */
export const daysToDeadline = (deadlineDate: Date, now = new Date()): number =>
  Math.ceil((deadlineDate.getTime() - now.getTime()) / DAY_MS)

export type FineAlertLevel = 'none' | 'd10' | 'd3' | 'd1' | 'overdue'

/** Open = still actionable by the agency (not yet designated/paid). */
export const isFineOpen = (status: bookcarsTypes.FineStatus): boolean =>
  status === bookcarsTypes.FineStatus.Recorded
  || status === bookcarsTypes.FineStatus.Matched

/** Alert ladder -10 / -3 / -1 / overdue, only while open. */
export const fineAlertLevel = (
  status: bookcarsTypes.FineStatus,
  deadlineDate: Date,
  now = new Date(),
): FineAlertLevel => {
  if (!isFineOpen(status)) return 'none'
  const days = daysToDeadline(deadlineDate, now)
  if (days < 0) return 'overdue'
  if (days <= 1) return 'd1'
  if (days <= 3) return 'd3'
  if (days <= 10) return 'd10'
  return 'none'
}

const TRANSITIONS: Record<bookcarsTypes.FineStatus, bookcarsTypes.FineStatus[]> = {
  [bookcarsTypes.FineStatus.Recorded]: [
    bookcarsTypes.FineStatus.Matched,
    bookcarsTypes.FineStatus.Designated,
    bookcarsTypes.FineStatus.Paid,
    bookcarsTypes.FineStatus.Dismissed,
  ],
  [bookcarsTypes.FineStatus.Matched]: [
    bookcarsTypes.FineStatus.Designated,
    bookcarsTypes.FineStatus.Recharged,
    bookcarsTypes.FineStatus.Paid,
    bookcarsTypes.FineStatus.Dismissed,
  ],
  // Designated = client pays NARSA; recharged still closes via Paid
  // (agency settles with the authority). Dismissed/Paid are final.
  // No reopening: a wrong designation is corrected on NARSA.
  [bookcarsTypes.FineStatus.Designated]: [],
  [bookcarsTypes.FineStatus.Recharged]: [bookcarsTypes.FineStatus.Paid],
  [bookcarsTypes.FineStatus.Paid]: [],
  [bookcarsTypes.FineStatus.Dismissed]: [],
}

export const canTransitionFine = (
  from: bookcarsTypes.FineStatus,
  to: bookcarsTypes.FineStatus,
): boolean => TRANSITIONS[from]?.includes(to) === true

/** Recharge = fine amount + admin fee (fee defaults to 0). */
export const rechargeAmount = (amount: number, adminFee = 0): number =>
  Math.round((amount + adminFee) * 100) / 100

export interface FineBookingCandidate {
  _id: string
  from: Date
  to: Date
  status: bookcarsTypes.BookingStatus
  deletedAt?: Date | null
}

/**
 * Single covering booking suggestion. Cancelled/Void and trashed are
 * never suggested as payer; ambiguous cover suggests nothing (staff
 * links by hand - a guess must never bill the wrong client). The
 * base suggestions endpoint ranks candidates; this pure rule is the
 * safety predicate behind it.
 */
export const suggestFineBooking = (
  candidates: FineBookingCandidate[],
  occurredAt: Date,
): string | undefined => {
  const covering = candidates.filter((b) => !b.deletedAt
    && b.status !== bookcarsTypes.BookingStatus.Cancelled
    && b.status !== bookcarsTypes.BookingStatus.Void
    && new Date(b.from).getTime() <= occurredAt.getTime()
    && occurredAt.getTime() <= new Date(b.to).getTime())
  return covering.length === 1 ? covering[0]._id : undefined
}

/**
 * Deposit-hold warning (never an auto-deduct): an open fine linked
 * to a booking whose caution is not settled yet may outlive the
 * caution release. The UI warns; any keep still goes through the
 * normal itemised settlement.
 */
export const fineDepositHoldWarning = (input: {
  status: bookcarsTypes.FineStatus
  booking?: string | null
  depositSettled?: boolean
}): boolean => isFineOpen(input.status) && !!input.booking && !input.depositSettled
