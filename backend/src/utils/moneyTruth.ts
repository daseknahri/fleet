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

/**
 * OpFix26 A residual 1 - payments list rows + CSV. Headline totals
 * already exclude trashed bookings (OpFix25 A); the row universe now
 * matches by default. `?trashed=only` is the explicit reconciliation
 * view (rows labelled bookingTrashed), `?trashed=include` is the full
 * ledger with the same labels. Anything else is a 400, never a
 * silent fallback that would mix universes.
 */
export type TrashedPaymentsFilter = 'exclude' | 'only' | 'include'

export const parseTrashedPaymentsFilter = (value: unknown): TrashedPaymentsFilter | null => {
  if (value === undefined || value === '') {
    return 'exclude'
  }
  if (value === 'exclude' || value === 'only' || value === 'include') {
    return value
  }
  return null
}

/**
 * OpFix26 A residual 2 - invoice PDF truth. An issued invoice stays a
 * fiscal document after its booking is trashed (it may already be in
 * the client's hands), so the PDF is still rendered - but stamped:
 * the booking is in Trash and the invoice is not live work. Restoring
 * the booking removes the stamp; nothing is rewritten.
 */
export const invoicePdfTrashedNotice = (deletedAt: Date | string | null | undefined): string | null => {
  if (!deletedAt) {
    return null
  }
  const when = new Date(deletedAt)
  const day = Number.isNaN(when.getTime()) ? '' : ` on ${when.toISOString().slice(0, 10)}`
  return `TRASHED BOOKING: this booking was moved to Trash${day}. `
    + 'This invoice is kept for the fiscal record and is not live work; '
    + 'restore the booking before collecting against it.'
}

export interface DrawerTrashedReconciliation {
  /** Confirmed In movements linked to trashed bookings (inside income/deposits). */
  trashedIn: number
  /** Confirmed Out movements linked to trashed bookings (inside expenses/refunds). */
  trashedOut: number
  /** trashedIn - trashedOut: the trashed-linked part of expectedBalance. */
  trashedNet: number
  /** Confirmed trashed-linked movement count. */
  trashedCount: number
  trashedPendingIn: number
  trashedPendingOut: number
}

/**
 * OpFix26 A residual 3 - drawer movements linked to trashed payments.
 * The cash is real drawer money, so it stays in the session balance
 * (removing it would break the counted close). What was missing is
 * the label: how much of the expected balance belongs to bookings now
 * in Trash. Confirmed-only, same rule as computeSessionBalance
 * (legacy null status counts as confirmed); pending is separate.
 */
export const drawerTrashedReconciliation = (
  movements: Array<{
    amount?: number | null
    direction: string
    status?: string | null
    bookingTrashed?: boolean
  }>,
): DrawerTrashedReconciliation => {
  const result: DrawerTrashedReconciliation = {
    trashedIn: 0,
    trashedOut: 0,
    trashedNet: 0,
    trashedCount: 0,
    trashedPendingIn: 0,
    trashedPendingOut: 0,
  }
  for (const movement of movements) {
    if (!movement.bookingTrashed) {
      continue
    }
    const amount = Number(movement.amount || 0)
    if (movement.status === 'pending') {
      if (movement.direction === 'in') result.trashedPendingIn += amount
      else if (movement.direction === 'out') result.trashedPendingOut += amount
      continue
    }
    if (movement.direction === 'in') result.trashedIn += amount
    else if (movement.direction === 'out') result.trashedOut += amount
    else continue
    result.trashedCount += 1
  }
  result.trashedIn = round2(result.trashedIn)
  result.trashedOut = round2(result.trashedOut)
  result.trashedPendingIn = round2(result.trashedPendingIn)
  result.trashedPendingOut = round2(result.trashedPendingOut)
  result.trashedNet = round2(result.trashedIn - result.trashedOut)
  return result
}

/**
 * OpFix26 A residual 4 - fleet count vs Cars list. The Cars page
 * sends every enum value for fuelPolicy / type / gearbox / range by
 * default; as a Mongo $in that silently hides a live car whose field
 * is unset or legacy, while dashboard/reports/suppliers count it
 * (0/2 vs Cars 1). Every value selected means no filter.
 */
export const isAllEnumValuesSelected = (
  selected: readonly string[] | null | undefined,
  all: readonly string[],
): boolean => {
  if (!selected || selected.length === 0 || all.length === 0) {
    return false
  }
  const chosen = new Set(selected)
  return all.every((value) => chosen.has(value))
}
