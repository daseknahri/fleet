import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import CashMovement from '../models/CashMovement'
import Invoice from '../models/Invoice'
import ContractInspection from '../models/ContractInspection'
import ContractSnapshot from '../models/ContractSnapshot'
import Notification from '../models/Notification'
import * as logger from './logger'

/**
 * R9-14 — orphan audit + cleanup for bookings deleted outside the app.
 *
 * On 2026-11-23 nine bookings were deleted out-of-app (direct DB
 * delete during an audit), bypassing deleteBookings' purge guards and
 * leaving 71 dependent rows: 8 Draft invoices, 6 Reversed payments,
 * 6 cash movements, 2 inspections, 1 snapshot, 48 notifications.
 * No in-app path can create that state, and no cleanup path existed.
 *
 * Definitions:
 * - An "orphan booking id" is a booking id referenced by a dependent
 *   row while no Booking row exists for it.
 * - "Actionable" orphans are the rows the cleanup removes: Reversed
 *   payments, their cash movements, inspections, snapshots and
 *   notifications. Draft invoices are NEVER deleted here — they go
 *   through the Draft-void route (POST /api/invoices/:id/void-draft),
 *   which stamps voidedAt/voidedBy/voidReason; a voided invoice stays
 *   as a cancelled fiscal record and is reported separately.
 * - Safety: deleteOrphanRows re-verifies every id has no Booking row
 *   before touching anything, and only deletes Reversed payments
 *   (a Posted payment on a deleted booking is money history, never
 *   deleted by this path) plus the rows that hang off them. A live
 *   booking's rows are never in scope.
 */

export interface OrphanCounts {
  orphanBookingIds: string[]
  /** Draft invoices on dead bookings — void via the Draft-void route, never deleted. */
  draftInvoices: number
  /** Already-voided invoices on dead bookings — kept as cancelled records. */
  voidedInvoices: number
  /** Reversed payments on dead bookings. */
  payments: number
  /** Cash movements linked to the orphan payments. */
  cashMovements: number
  inspections: number
  snapshots: number
  notifications: number
  /** Actionable rows (everything above except the two invoice lines). */
  actionableTotal: number
}

const toIdStrings = (ids: unknown[]): string[] => {
  const out: string[] = []
  for (const id of ids) {
    if (id === null || id === undefined) {
      continue
    }
    const s = String(id)
    if (mongoose.isValidObjectId(s) && !out.includes(s)) {
      out.push(s)
    }
  }
  return out
}

/** Booking ids referenced by dependent rows that have no Booking row. */
export const findOrphanBookingIds = async (): Promise<string[]> => {
  const [invoiceBookings, paymentBookings, inspectionBookings, snapshotBookings, notificationBookings] = await Promise.all([
    Invoice.distinct('booking'),
    RentalPayment.distinct('booking'),
    ContractInspection.distinct('booking'),
    ContractSnapshot.distinct('booking'),
    Notification.distinct('booking'),
  ])
  const referenced = toIdStrings([
    ...invoiceBookings, ...paymentBookings, ...inspectionBookings, ...snapshotBookings, ...notificationBookings,
  ])
  if (referenced.length === 0) {
    return []
  }
  const live = await Booking.distinct('_id', { _id: { $in: referenced.map((id) => new mongoose.Types.ObjectId(id)) } })
  const liveSet = new Set(live.map((id) => String(id)))
  return referenced.filter((id) => !liveSet.has(id))
}

export const countOrphanRows = async (orphanBookingIds?: string[]): Promise<OrphanCounts> => {
  const ids = orphanBookingIds ?? await findOrphanBookingIds()
  const objectIds = ids.map((id) => new mongoose.Types.ObjectId(id))
  const empty: OrphanCounts = {
    orphanBookingIds: ids,
    draftInvoices: 0,
    voidedInvoices: 0,
    payments: 0,
    cashMovements: 0,
    inspections: 0,
    snapshots: 0,
    notifications: 0,
    actionableTotal: 0,
  }
  if (ids.length === 0) {
    return empty
  }
  const [draftInvoices, voidedInvoices, payments, inspections, snapshots, notifications] = await Promise.all([
    Invoice.countDocuments({ booking: { $in: objectIds }, status: bookcarsTypes.InvoiceStatus.Draft }),
    Invoice.countDocuments({ booking: { $in: objectIds }, status: bookcarsTypes.InvoiceStatus.Voided }),
    RentalPayment.countDocuments({ booking: { $in: objectIds }, status: bookcarsTypes.RentalPaymentStatus.Reversed }),
    ContractInspection.countDocuments({ booking: { $in: objectIds } }),
    ContractSnapshot.countDocuments({ booking: { $in: objectIds } }),
    Notification.countDocuments({ booking: { $in: objectIds } }),
  ])
  // Cash movements hang off the orphan payments, not off the booking.
  const orphanPaymentIds = await RentalPayment.distinct('_id', {
    booking: { $in: objectIds },
    status: bookcarsTypes.RentalPaymentStatus.Reversed,
  })
  const cashMovements = orphanPaymentIds.length > 0
    ? await CashMovement.countDocuments({ rentalPayment: { $in: orphanPaymentIds } })
    : 0
  const actionableTotal = payments + cashMovements + inspections + snapshots + notifications
  return {
    orphanBookingIds: ids,
    draftInvoices,
    voidedInvoices,
    payments,
    cashMovements,
    inspections,
    snapshots,
    notifications,
    actionableTotal,
  }
}

export interface OrphanCleanupResult {
  /** Ids that were verified dead and cleaned. */
  cleanedBookingIds: string[]
  /** Ids refused because a Booking row exists (live) or the id is invalid. */
  refusedBookingIds: string[]
  deleted: { payments: number, cashMovements: number, inspections: number, snapshots: number, notifications: number }
  /** Posted (non-Reversed) payments on dead bookings: kept, never deleted here. */
  keptPostedPayments: number
}

/**
 * Delete the actionable orphan rows for the given booking ids.
 * Draft invoices are NOT deleted (void them through the route first);
 * voided invoices stay as cancelled records. Only Reversed payments
 * are deleted; Posted payments on a dead booking are kept and counted.
 */
export const deleteOrphanRows = async (bookingIds: string[]): Promise<OrphanCleanupResult> => {
  const cleaned: string[] = []
  const refused: string[] = []
  const deleted = { payments: 0, cashMovements: 0, inspections: 0, snapshots: 0, notifications: 0 }
  let keptPostedPayments = 0
  for (const id of bookingIds) {
    if (!mongoose.isValidObjectId(id)) {
      refused.push(id)
      continue
    }
    const booking = await Booking.findById(id).select('_id').lean()
    if (booking) {
      logger.error(`[orphanAudit] Refusing to clean booking ${id}: a Booking row exists (live)`)
      refused.push(id)
      continue
    }
    const objectId = new mongoose.Types.ObjectId(id)
    const orphanPaymentIds = await RentalPayment.distinct('_id', {
      booking: objectId,
      status: bookcarsTypes.RentalPaymentStatus.Reversed,
    })
    keptPostedPayments += await RentalPayment.countDocuments({
      booking: objectId,
      status: { $ne: bookcarsTypes.RentalPaymentStatus.Reversed },
    })
    if (orphanPaymentIds.length > 0) {
      const movements = await CashMovement.deleteMany({ rentalPayment: { $in: orphanPaymentIds } })
      deleted.cashMovements += movements.deletedCount ?? 0
    }
    const payments = await RentalPayment.deleteMany({
      booking: objectId,
      status: bookcarsTypes.RentalPaymentStatus.Reversed,
    })
    deleted.payments += payments.deletedCount ?? 0
    const inspections = await ContractInspection.deleteMany({ booking: objectId })
    deleted.inspections += inspections.deletedCount ?? 0
    const snapshots = await ContractSnapshot.deleteMany({ booking: objectId })
    deleted.snapshots += snapshots.deletedCount ?? 0
    const notifications = await Notification.deleteMany({ booking: objectId })
    deleted.notifications += notifications.deletedCount ?? 0
    cleaned.push(id)
  }
  return { cleanedBookingIds: cleaned, refusedBookingIds: refused, deleted, keptPostedPayments }
}
