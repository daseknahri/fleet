/**
 * OpFix25 A (25 Dec 2026 operator test, gaps 1/2/3/5/6) — money truth.
 *
 * One rule across dashboard / reports / payments / invoices / cash:
 * a trashed booking (or car) is not live work, so its money never
 * enters a headline total, a denominator or a chase list. The money
 * is not deleted or hidden: every surface that excludes it also
 * carries it as a separate `trashedCollected` reconciliation figure,
 * and restoring the booking brings it back into the headline.
 * (Supersedes the GA-PAR-22 §2.5 "trashed rent stays in collected"
 * semantics: live, that read as collected 5,700 against contract
 * amount 3,300 with a collection rate that looked capped at 100%.)
 */

const round2 = (n: number) => Number(n.toFixed(2))

/**
 * Collection rate = collected / contractAmount x 100, NEVER capped.
 * An overpaid book honestly reads above 100%; null when there is no
 * contract amount to divide by (never NaN/Infinity).
 */
export const collectionRatePct = (collected: number, contractAmount: number): number | null =>
  contractAmount === 0 ? null : round2((collected / contractAmount) * 100)

export interface InvoiceReceivedTruth {
  /** Posted rent linked to THIS invoice (the stored paidAmount). */
  linkedReceivedAmount: number
  /** Posted rent received on the booking but not linked to this invoice. */
  unlinkedReceivedAmount: number
  /** Everything received on the booking: linked + unlinked. */
  totalReceivedOnBooking: number
  /** Payment state derived from totalReceivedOnBooking vs total. */
  derivedPaymentStatus: 'unpaid' | 'partial' | 'paid'
  /** Money arrived but the link/approval step is still pending. */
  receivedNotLinked: boolean
}

/**
 * Invoice link truth: a booking that was paid must never read
 * "Draft / Unpaid / Received 0" just because the posted rent is not
 * linked to the (draft) invoice yet. The stored paidAmount /
 * paymentStatus keep their fiscal meaning (linked money only); this
 * derived view is what the operator reads.
 */
export const invoiceReceivedTruth = (input: {
  total: number
  paidAmount?: number | null
  heldRentAmount?: number | null
  status?: string | null
}): InvoiceReceivedTruth => {
  const linkedReceivedAmount = round2(Number(input.paidAmount || 0))
  // A voided invoice's held rent belongs to its replacement, not to
  // the voided row; voiding already snapshots voidedPaidAmount.
  const unlinkedReceivedAmount = input.status === 'voided'
    ? 0
    : round2(Number(input.heldRentAmount || 0))
  const totalReceivedOnBooking = round2(linkedReceivedAmount + unlinkedReceivedAmount)
  const total = Number(input.total || 0)
  const derivedPaymentStatus = totalReceivedOnBooking <= 0
    ? 'unpaid'
    : total > 0 && totalReceivedOnBooking >= total
      ? 'paid'
      : 'partial'
  return {
    linkedReceivedAmount,
    unlinkedReceivedAmount,
    totalReceivedOnBooking,
    derivedPaymentStatus,
    receivedNotLinked: unlinkedReceivedAmount > 0,
  }
}

/**
 * Utilization, defined exactly like fleet occupancy: rented car-days
 * (per live car, capped at the period length so overlapping bookings
 * cannot push a car past 100%) divided by available car-days
 * (live fleet size x period days). Bookings on trashed/deleted cars
 * never enter the numerator, and trashed cars never enter the
 * denominator — the two percentages can no longer contradict.
 */
export const cappedRentedCarDays = (
  rows: Array<{ carId: string, intersectDays: number }>,
  liveCarIds: Iterable<string>,
  periodDays: number,
): { rentedCarDays: number, availableCarDays: number, utilizationPct: number } => {
  const days = Math.max(1, Math.floor(periodDays) || 1)
  const live = new Set(liveCarIds)
  const byCar = new Map<string, number>()
  for (const row of rows) {
    if (!live.has(row.carId)) {
      continue
    }
    byCar.set(row.carId, (byCar.get(row.carId) || 0) + Math.max(0, row.intersectDays))
  }
  const rentedCarDays = [...byCar.values()].reduce((sum, value) => sum + Math.min(days, value), 0)
  const availableCarDays = live.size * days
  return {
    rentedCarDays,
    availableCarDays,
    utilizationPct: availableCarDays > 0 ? round2((rentedCarDays / availableCarDays) * 100) : 0,
  }
}

/**
 * Human label for a reports-builder car row. A trashed car keeps its
 * name, marked (trashed); a hard-deleted car reads "Deleted car" —
 * never a raw ObjectId.
 */
export const reportCarLabel = (
  car: { name?: string | null, licensePlate?: string | null, deletedAt?: Date | string | null } | null | undefined,
): string => {
  if (!car || !car.name) {
    return 'Deleted car'
  }
  const base = car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name
  return car.deletedAt ? `${base} (trashed)` : base
}

/**
 * A return alert is live work only while its booking is live: not
 * trashed, not void/cancelled, lifecycle Active. An alert row created
 * before the booking was trashed must stop chasing the operator.
 */
export const isReturnAlertVisible = (
  booking: { deletedAt?: Date | string | null, lifecycle?: string | null, status?: string | null } | null | undefined,
): boolean => !!booking
  && !booking.deletedAt
  && booking.lifecycle === 'active'
  && booking.status !== 'void'
  && booking.status !== 'cancelled'
