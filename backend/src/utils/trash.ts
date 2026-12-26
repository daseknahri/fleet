import mongoose from 'mongoose'
import * as env from '../config/env.config'
import * as bookcarsTypes from ':bookcars-types'

/**
 * GA-PAR-22 — Trash / restore shared helpers (scorecard row #47).
 *
 * One uniform mechanism on bookings, clients (`User` rows with
 * `type=User`) and cars: trashed is a timestamp, not a status.
 * `deletedAt` absent/`null` = live; set = trashed. There is no
 * `isDeleted` boolean (two fields that can disagree is a bug class).
 * Note (GAP-C1/M1): `expireAt` is NOT a liveness marker — a pay-later
 * (Pending) hold carries it as its hold window and is a live booking;
 * only a Void booking with `expireAt` set is a temporary checkout
 * placeholder (see `notTemporaryBookingFilter`).
 *
 * Exact-reversal invariant (design D-22.2): trash writes exactly
 * `deletedAt` / `deletedBy` / `deleteReason` and appends exactly one
 * `trashHistory` row; restore clears exactly those three fields and
 * appends exactly one `trashHistory` row. Nothing else changes.
 * Trash/restore persist with persistTrash/persistRestore below
 * (a conditional updateOne writing ONLY the trash fields) — never
 * a document save(): save() re-validates the whole row, so a
 * legacy row missing a now-required field (prod 26 Dec 2026: the
 * refilled Peugeot 208 had no doors/aircon/gearbox) could never
 * be trashed or restored — it 500'd on validation of fields the
 * operator was not touching. Retiring a broken row must not
 * require repairing it first. The conditional filter also makes
 * a concurrent double-trash/restore a no-op instead of a second
 * history row. Never
 * through `saveBookingWithAvailability` (its `reservesCar` check
 * would re-run overlap logic against a status trash deliberately
 * leaves alone).
 */

export const TRASH_REASON_MIN_LENGTH = 3
export const TRASH_REASON_MAX_LENGTH = 1000

/** House reason pattern (PAR-11 amend / PAR-12 signing): 3–1000 chars. */
export const isValidTrashReason = (reason: unknown): reason is string =>
  typeof reason === 'string'
  && reason.trim().length >= TRASH_REASON_MIN_LENGTH
  && reason.trim().length <= TRASH_REASON_MAX_LENGTH

/** Trimmed reason, or `undefined` when absent/blank (restore: optional). */
export const normalizeTrashReason = (reason: unknown): string | undefined => {
  if (typeof reason !== 'string') {
    return undefined
  }
  const trimmed = reason.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Structural shape shared by the three trashable documents. */
export interface TrashableDocument {
  _id?: mongoose.Types.ObjectId
  deletedAt?: Date | null
  deletedBy?: mongoose.Types.ObjectId
  deleteReason?: string
  trashHistory?: env.TrashHistoryRow[]
}

export const isTrashed = (doc: { deletedAt?: Date | null } | null | undefined): boolean => !!doc?.deletedAt

/** 409 body for any mutation attempted on a trashed row (design §5.5). */
export const trashedMessage = (entity: string): string =>
  `TRASHED: This ${entity} is trashed and cannot be modified. Restore it first.`

export const applyTrash = (
  doc: TrashableDocument,
  actorId: string | mongoose.Types.ObjectId,
  reason: string,
  flags?: { hadPayments?: boolean, hadInvoices?: boolean },
): void => {
  const now = new Date()
  const by = typeof actorId === 'string' ? new mongoose.Types.ObjectId(actorId) : actorId
  doc.deletedAt = now
  doc.deletedBy = by
  doc.deleteReason = reason.trim()
  if (!doc.trashHistory) {
    doc.trashHistory = []
  }
  const row: env.TrashHistoryRow = {
    at: now,
    by,
    action: 'trashed',
    reason: reason.trim(),
  }
  // Booking rows only: whether the trash money-warning fired (§2.5).
  // Omitted (undefined) on client/car rows and on restore rows.
  if (flags?.hadPayments !== undefined) {
    row.hadPayments = flags.hadPayments
  }
  if (flags?.hadInvoices !== undefined) {
    row.hadInvoices = flags.hadInvoices
  }
  doc.trashHistory.push(row)
}

export const applyRestore = (
  doc: TrashableDocument,
  actorId: string | mongoose.Types.ObjectId,
  reason?: string,
): void => {
  const now = new Date()
  const by = typeof actorId === 'string' ? new mongoose.Types.ObjectId(actorId) : actorId
  // Assigning `undefined` unsets the paths on save, so a restored
  // document is byte-identical to its pre-trash state except
  // `updatedAt` and the (longer) `trashHistory` (design A3).
  doc.deletedAt = undefined
  doc.deletedBy = undefined
  doc.deleteReason = undefined
  if (!doc.trashHistory) {
    doc.trashHistory = []
  }
  doc.trashHistory.push({
    at: now,
    by,
    action: 'restored',
    reason: reason?.trim() || '',
  })
}

/** Minimal model shape persistTrash/persistRestore need. */
export interface TrashPersistModel {
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => Promise<{ matchedCount: number }>
}

/**
 * Persist an applyTrash() mutation writing only the trash fields.
 * Returns false when the row was already trashed (or gone) — the
 * caller answers its already-trashed refusal instead of writing a
 * second history row.
 */
export const persistTrash = async (
  model: TrashPersistModel,
  doc: TrashableDocument,
): Promise<boolean> => {
  const row = doc.trashHistory?.[doc.trashHistory.length - 1]
  const result = await model.updateOne(
    { _id: doc._id, deletedAt: null },
    {
      $set: {
        deletedAt: doc.deletedAt,
        deletedBy: doc.deletedBy,
        deleteReason: doc.deleteReason,
      },
      $push: { trashHistory: row },
    },
  )
  return result.matchedCount === 1
}

/**
 * Persist an applyRestore() mutation writing only the trash
 * fields. Returns false when the row was not trashed (or gone).
 * Unique indexes (live plate, live email) still fire on the
 * update, so the callers' E11000 -> 409 mapping is unchanged.
 */
export const persistRestore = async (
  model: TrashPersistModel,
  doc: TrashableDocument,
): Promise<boolean> => {
  const row = doc.trashHistory?.[doc.trashHistory.length - 1]
  const result = await model.updateOne(
    { _id: doc._id, deletedAt: { $type: 'date' } },
    {
      $unset: { deletedAt: '', deletedBy: '', deleteReason: '' },
      $push: { trashHistory: row },
    },
  )
  return result.matchedCount === 1
}

/**
 * Full-process gap hunt 25 Dec 2026 (Track A) — a car/client with a
 * live rental must not be trashed underneath it: the booking stays
 * live while its car/client vanishes from every picker and list,
 * and handover/return then run against a trashed record. "Live"
 * = not trashed, not cancelled/void, lifecycle not completed/
 * cancelled, and either the car is out / back-unsettled
 * (Active/ReturnReview, whatever the dates say) or the rental
 * window has not ended yet. A stale past draft never blocks.
 */
export const liveBookingTrashFilter = (field: 'car' | 'driver', id: string, now = new Date()) => ({
  [field]: new mongoose.Types.ObjectId(id),
  deletedAt: null,
  status: { $nin: [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void] },
  lifecycle: {
    $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled],
  },
  $or: [
    { lifecycle: { $in: [bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview] } },
    { to: { $gt: now } },
  ],
})

/** Lifecycles whose contract is physically in progress: trash is
 * refused, and a legacy trashed row restores as exact reversal. */
export const isInProgressLifecycle = (lifecycle: string | undefined | null): boolean =>
  lifecycle === bookcarsTypes.ContractLifecycle.Active
  || lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
