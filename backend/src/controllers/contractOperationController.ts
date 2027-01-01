import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import path from 'node:path'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Booking from '../models/Booking'
import ClientCredit from '../models/ClientCredit'
import CashMovement from '../models/CashMovement'
import CashSession from '../models/CashSession'
import { findOpenCashSession } from '../utils/cashSessionLocation'
import ContractInspection from '../models/ContractInspection'
import InspectionMediaUpload from '../models/InspectionMediaUpload'
import ContractCharge from '../models/ContractCharge'
import ContractSnapshot from '../models/ContractSnapshot'
import Invoice from '../models/Invoice'
import RentalPayment from '../models/RentalPayment'
import User from '../models/User'
import Car from '../models/Car'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import { currencyExponent, toMinorUnits } from '../utils/paymentAmount'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import { agencySupplierId, logAdminCrossAgencyAccess } from '../utils/agencyAuthorization'
import { getContractReceivable, syncBookingPaidInFull } from '../utils/contractReceivable'
import { recomputeInvoicePayment } from '../utils/invoicePayment'
import { findActiveInvoice, refreshDraftInvoiceAfterAmendment } from '../utils/invoiceCreation'
import { postedStatusOr } from '../utils/postedStatus'
import { LedgerError, getRecordedPurposeTotal, normalizeLedgerAmount, postRentalPayment, refreshBookingPaymentStatus, reverseRentalPayment, supportsTransactions } from '../utils/ledger'
import * as helper from '../utils/helper'
import { eligibilityWarnings, handoverNeedsStaffConfirmation, inspectionTransition, uncoveredEligibilityWarnings, validateInspectionFields } from '../utils/contractLifecycle'
import { findBlockingScheduleForHandover, findExpiredDocument } from '../utils/maintenanceSchedule'
import { BookingConflictError, checkBookingAvailability } from '../utils/bookingReservationHelper'
import { contentMatchesExtension } from '../utils/fileContent'
import { approvalRequiredFor, findLatestApproval, mirrorApprovalDecision, produceApprovalRequest } from '../utils/approvalProducer'
import { emailCustomer } from '../utils/autoReminders'
import { CHARGE_AUTO_APPROVAL_STAMP, CHARGE_RECOVERY_STAMP, chargeAutoApprovalAllowed, chargeAutoApprovalAllowedForAmount, decisionReasonCodeForNote, isSelfApproval, selfDecisionAllowed, stampSelfApprovalNote } from '../utils/approvalPolicy'
import { emailChargeApproved } from '../utils/chargeApprovedEmail'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { maskMoneyForRole } from '../utils/moneyMasking'
import { trashedMessage } from '../utils/trash'
import { contractSnapshotQrPayload, generateContractQrPng, renderContractSnapshotPdf } from '../utils/contractSnapshotPdf'
import { renderPrintContractPdf } from '../utils/printContractPdf'
import { resolvePrintSettings } from '../utils/printSettings'
import Location from '../models/Location'
import LocationValue from '../models/LocationValue'
import AdditionalDriver from '../models/AdditionalDriver'
import { contractTermsSha256 } from '../utils/contractTerms'
import { flatFeesTotal } from '../utils/bookingDelivery'
import { computeReservationMoney } from '../utils/reservationMoney'
import { buildVehicleDamageReport } from '../utils/vehicleDamageReport'
import { completeProofCheck, isInspectionProofMode, resolveInspectionProof, validNoneReason } from '../utils/inspectionProof'

const idFrom = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
return value
}
  if (value && typeof value === 'object' && '_id' in value) {
return String((value as { _id?: unknown })._id)
}
  return undefined
}

const supplierFor = (req: Request): string | undefined => req.user?.type === bookcarsTypes.UserType.Admin
  ? idFrom(req.query.supplier) || idFrom(req.body?.supplier)
  : agencySupplierId(req)

const bookingScope = async (req: Request, session?: mongoose.ClientSession) => {
  const supplier = supplierFor(req)
  const bookingId = req.params.bookingId
  if (!mongoose.isValidObjectId(bookingId)) {
    return null
  }
  const isAdmin = req.user?.type === bookcarsTypes.UserType.Admin
  // A platform admin acting on a single resource with no selector
  // (2.11 resource-attributed access) loads the booking by id â€” the
  // agency is the booking's own. Anyone else needs a resolvable agency.
  if ((!supplier || !mongoose.isValidObjectId(supplier)) && !isAdmin) {
    return null
  }
  const query = (supplier && mongoose.isValidObjectId(supplier)
    ? Booking.findOne({ _id: bookingId, supplier })
    : Booking.findOne({ _id: bookingId })
  ).select('_id reference supplier car driver status lifecycle from to expireAt price financialSnapshot depositSettlement depositDisposition damage closeWithBalance overpaidDisposition lateFeeAcknowledgement unchargedExtrasAcknowledgement amendmentHistory onlineSignature deletedAt earlyReturn pickupLocation dropOffLocation oneWayFee delivery returnCollection disputeStatus disputeReason disputeAt channel eligibilityOverride insurance depositMethod inspectionProof additionalDriver _additionalDriver fullInsurance collisionDamageWaiver')
  if (session) {
    query.session(session)
  }
  const booking = await query
  // Wave 2.11 - audit an admin acting on a single resource with the
  // booking's agency. R2-B15 - the middleware no longer logs
  // resource-id calls, so the controller logs unconditionally.
  if (booking && isAdmin) {
    await logAdminCrossAgencyAccess(req, [booking.supplier.toString()], 'contract-operations:booking')
  }
  return booking
}

const invalidBooking = (booking: env.Booking | null) => !booking
  || booking.status === bookcarsTypes.BookingStatus.Void
  || booking.status === bookcarsTypes.BookingStatus.Cancelled

// Wave 2.8 (C6) — the same wall as a type guard: after
// `if (!isLiveBooking(booking)) return`, `booking` is a live contract
// (TypeScript narrows it), so the write endpoints below use this in
// place of their bare `!booking` checks.
const isLiveBooking = (booking: env.Booking | null): booking is env.Booking => !invalidBooking(booking)

const contractFile = (bookingId: string, filename: string) => path.resolve(env.CDN_CONTRACTS, `inspection_${bookingId}_${filename}`)
const safeContractFilename = (filename: string) => filename === path.basename(filename) && /^[A-Za-z0-9._-]+$/.test(filename)

// R16 P2-8 — upload kind (and, for signatures, the inspection type)
// is bound server-side into the stored filename prefix:
//   photo-<uuid>.<ext>
//   signature-handover-<uuid>.<ext> / signature-return-<uuid>.<ext>
// Inspection creation refuses a file whose prefix does not match the
// role it is referenced in, so a handover signature cannot be
// attached to the return inspection (or serve as a photo) via the
// API. Legacy unprefixed files (uploaded before this binding) stay
// referenceable, but a signature file already referenced by an
// existing inspection can never be referenced again.
const contractFileKind = (filename: string): 'photo' | 'video' | 'signature-handover' | 'signature-return' | 'legacy' => {
  if (filename.startsWith('video-')) {
    return 'video'
  }
  if (filename.startsWith('signature-handover-')) {
    return 'signature-handover'
  }
  if (filename.startsWith('signature-return-')) {
    return 'signature-return'
  }
  if (filename.startsWith('photo-')) {
    return 'photo'
  }
  return 'legacy'
}

/**
 * Next pass - early return: when the car comes back before its scheduled
 * return, the rent is re-priced from the ORIGINAL snapshot's rate basis
 * (same rule as an amendment: basis daily rate = snapshot rentalTotal /
 * original rental days, minor-rounded x the days actually used). The
 * snapshot is bumped with the adjusted total, booking.price follows it,
 * and booking.to moves to the return date so the car is free for every
 * consumer from that day (availability, search, receivable due date,
 * settlement-preview allowance). On-time and late returns do nothing
 * (a late fee stays a decided charge). The deposit settlement is
 * untouched. No refund is implied: the overpayment surfaces in the
 * receivable (overpaidAmount). Mutates the booking in place; the caller
 * saves it inside the same transaction.
 */
/**
 * R9-03 — pure predicate for the early-return re-price: the return
 * re-prices exactly when applyEarlyReturnAdjustment would adjust.
 * Kept in lockstep with it (same conditions, no mutation) so the
 * Issued-invoice guard in runInspection answers the same question
 * the adjustment would — a guard that fires when no re-price would
 * happen (or misses one that would) is worse than no guard.
 */
const earlyReturnWouldReprice = (
  booking: env.Booking,
  occurredAt: Date,
  actualFrom?: Date | null,
): boolean => {
  const scheduledTo = new Date(booking.to)
  // R9-39 (a') — a return before `from` (early handover + immediate
  // return) is a 1-day early return, not a no-op: the old guard excluded
  // it from the re-price, so the full scheduled price stood for zero
  // days used. actualDays is already Math.max(1, ...) below, so the
  // charge is one day's rate; `to` is clamped to `from` in
  // applyEarlyReturnAdjustment (never inverted, see R9-21).
  if (Number.isNaN(scheduledTo.getTime()) || occurredAt.getTime() >= scheduledTo.getTime()) {
    return false
  }
  const snapshot = booking.financialSnapshot
  const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
  const basisTotal = hasRealSnapshot ? Number(snapshot.rentalTotal) : Number(booking.price || 0)
  const scheduledDays = helper.daysOrZero(booking.from, booking.to)
  const actualDays = Math.max(1, helper.daysOrZero(actualFrom || booking.from, occurredAt))
  return scheduledDays >= 1 && actualDays >= 1 && actualDays < scheduledDays && Number.isFinite(basisTotal) && basisTotal >= 0
}

const applyEarlyReturnAdjustment = (
  booking: env.Booking,
  occurredAt: Date,
  actor?: mongoose.Types.ObjectId,
  actualFrom?: Date | null,
): boolean => {
  if (!earlyReturnWouldReprice(booking, occurredAt, actualFrom)) {
    return false
  }
  const snapshot = booking.financialSnapshot
  const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
  const basisTotal = hasRealSnapshot ? Number(snapshot.rentalTotal) : Number(booking.price || 0)
  const currency = String((hasRealSnapshot ? snapshot.baseCurrency : undefined) || env.BASE_CURRENCY).toUpperCase()
  const exponent = currencyExponent(currency)
  const scheduledDays = helper.daysOrZero(booking.from, booking.to)
  const actualDays = Math.max(1, helper.daysOrZero(actualFrom || booking.from, occurredAt))
  // Flat fees (one-way + delivery + collection, 22 Dec 2026) are not
  // rent: the car was delivered/collected once, so an early return
  // re-prices only the rent part and re-adds the flat fees whole
  // (same basis rule as a contract amendment).
  const flatFees = flatFeesTotal(booking)
  const basisDailyRate = Math.max(0, basisTotal - flatFees) / scheduledDays
  const adjustedRentalTotal = (toMinorUnits(basisDailyRate * actualDays, currency) + toMinorUnits(flatFees, currency)) / (10 ** exponent)
  const now = new Date()
  const scheduledTo = new Date(booking.to)
  booking.earlyReturn = {
    scheduledTo,
    returnedAt: occurredAt,
    scheduledDays,
    actualDays,
    basisDailyRate,
    adjustedRentalTotal,
    originalRentalTotal: basisTotal,
    recordedBy: actor,
    recordedAt: now,
  }
  if (hasRealSnapshot) {
    booking.financialSnapshot = {
      ...snapshot,
      version: (typeof snapshot.version === 'number' ? snapshot.version : 1) + 1,
      rentalTotal: adjustedRentalTotal,
      quotedAt: now,
    }
  }
  booking.price = adjustedRentalTotal
  // R9-39 (a') — `to` never moves before `from`: a return before the
  // rental starts ends the contract at its start (zero-length window,
  // blocks nothing) instead of the inverted range R9-21 files on.
  booking.to = occurredAt.getTime() < new Date(booking.from).getTime() ? new Date(booking.from) : occurredAt
  return true
}

export const list = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    if (!booking) {
 res.sendStatus(404); return 
}
    const rows = await ContractInspection.find({ booking: booking._id, supplier: booking.supplier }).sort({ occurredAt: 1, createdAt: 1 })
      .populate('actor', 'fullName').populate('acknowledgedBy', 'fullName')
    res.json(rows)
  } catch (err) {
 logger.error('[contractOperations.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

// Vehicle damage report (1 Jan 2027): handover-vs-return zone diff
// with damage charges + devis summarised beside it. Read-only
// evidence; mechanic role gets the same deep money mask as charges.
export const damageReport = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    if (!booking) {
 res.sendStatus(404); return
}
    const [inspections, charges] = await Promise.all([
      ContractInspection.find({ booking: booking._id, supplier: booking.supplier }).sort({ occurredAt: 1, createdAt: 1 }).lean(),
      ContractCharge.find({ booking: booking._id, supplier: booking.supplier }).sort({ createdAt: 1 }).lean(),
    ])
    const report = buildVehicleDamageReport({
      inspections: inspections as never,
      charges: charges as never,
      bookingDamage: booking.damage as bookcarsTypes.BookingDamage | undefined,
    })
    if (req.agency?.role === bookcarsTypes.AgencyRole.Mechanic) {
      res.json(maskMoneyForRole(report as unknown as Record<string, unknown>, bookcarsTypes.AgencyRole.Mechanic))
      return
    }
    res.json(report)
  } catch (err) {
 logger.error('[contractOperations.damageReport]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

// R7-31 — roll back a deposit settlement posted by a complete()
    // attempt whose booking save then failed (non-transactional path
    // only: the transactional path rolls back by itself). Exported for
    // the test.
    // R8-45 — the R7-31 rollback deleted only the reversal rows, so
    // the originals stayed Reversed and the retry 409'd
    // DEPOSIT_SETTLEMENT_HELD_MISMATCH (or INVALID_REVERSAL on the
    // re-reversal): the exact bricked retry R7-31 was filed to
    // prevent. The rollback now restores the originals as well: for
    // each deleted reversal row (captured before deleting), flip its
    // original back to Posted, delete the drawer movements linked to
    // the reversal row (the original's own In movement stands, so the
    // drawer is consistent with the original being Posted again),
    // re-run recomputeInvoicePayment for invoices linked to the
    // restored originals, and re-sync isPayedInFull. The provider
    // refund cannot be undone — it is recorded explicitly on the
    // restored original (refundProviderReference + an audit note), so
    // the retry's already-refunded path (R7-07), not a fresh refund,
    // handles it. Kept Charge credits (deposit-settlement-charge-
    // keys) have no reversedFrom and are still only deleted.
export const rollbackDepositSettlement = async (bookingId: mongoose.Types.ObjectId, attemptStart: Date) => {
  // R15-B16 — scope to THIS attempt's rows: an unscoped rollback
  // deleted a prior attempt's settlement rows too.
  const reversalRows = await RentalPayment.find({
    booking: bookingId,
    idempotencyKey: { $regex: `^deposit-settlement-(return|return-partial|charge)-${bookingId.toString()}-` },
    createdAt: { $gte: attemptStart },
  }).select('_id reversedFrom refundProviderReference amount settledAmount').lean()
  const reversalIds = reversalRows.map((row) => row._id)
  const restoredOriginalIds: mongoose.Types.ObjectId[] = []
  for (const row of reversalRows) {
    if (!row.reversedFrom) {
      continue
    }
    const original = await RentalPayment.findById(row.reversedFrom).select('_id status refundProviderReference note amount settledAmount').lean()
    if (!original) {
      continue
    }
    // R15-B16 — a PARTIAL reversal leaves the original Posted with a
    // shrunk amount (and settled amount): restore both, or the retry
    // hits HELD_MISMATCH with the deposit total permanently short.
    if (original.status === bookcarsTypes.RentalPaymentStatus.Posted) {
      const partialUpdate: { amount: number, settledAmount?: number, refundProviderReference?: string, note?: string } = {
        amount: Number((Number(original.amount || 0) + Number(row.amount || 0)).toFixed(2)),
      }
      if (Number.isFinite(Number(original.settledAmount)) && Number.isFinite(Number(row.settledAmount))) {
        partialUpdate.settledAmount = Number((Number(original.settledAmount) + Number(row.settledAmount)).toFixed(2))
      }
      if (row.refundProviderReference) {
        partialUpdate.refundProviderReference = row.refundProviderReference
        const audit = `R15-B16 rollback: partial provider refund ${row.refundProviderReference} already issued; amount restored for retry.`
        partialUpdate.note = ((original.note ? `${original.note} | ${audit}` : audit)).slice(0, 1000)
      }
      await RentalPayment.updateOne(
        { _id: original._id, status: bookcarsTypes.RentalPaymentStatus.Posted },
        { $set: partialUpdate },
      )
      restoredOriginalIds.push(original._id)
      continue
    }
    if (original.status !== bookcarsTypes.RentalPaymentStatus.Reversed) {
      continue
    }
    const update: { status: string, refundProviderReference?: string, note?: string } = {
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }
    if (row.refundProviderReference) {
      // The money is already back with the customer; the restored
      // original must say so, or a retry would refund it a second
      // time. refundProviderReference is the audit field; the note
      // names the rollback so the trail reads in payment lists.
      update.refundProviderReference = row.refundProviderReference
      const audit = `R8-45 rollback: provider refund ${row.refundProviderReference} already issued; retry uses the already-refunded path.`
      update.note = ((original.note ? `${original.note} | ${audit}` : audit)).slice(0, 1000)
    }
    await RentalPayment.updateOne(
      { _id: original._id, status: bookcarsTypes.RentalPaymentStatus.Reversed },
      { $set: update },
    )
    restoredOriginalIds.push(original._id)
  }
  if (reversalIds.length > 0) {
    // R9-31 — the rollback deletes the compensating movement that
    // flagReversalShortfall (R8-10) flagged: clear the flag on each
    // affected session whose computed expected balance is back at or
    // above zero, or a later close failure would quote a note naming
    // a reversal that no longer exists. A session whose expected
    // balance is still negative keeps its flag (another live
    // reversal still justifies it). Same confirmed-only balance
    // rule close() uses (opening + confirmed In - confirmed Out).
    const doomedMovements = await CashMovement.find({ rentalPayment: { $in: reversalIds } }).select('session').lean()
    const affectedSessionIds = [...new Set(doomedMovements.map((movement) => String(movement.session)).filter(Boolean))]
    await CashMovement.deleteMany({ rentalPayment: { $in: reversalIds } })
    await RentalPayment.deleteMany({ _id: { $in: reversalIds } })
    for (const sessionId of affectedSessionIds) {
      const sessionDoc = await CashSession.findById(sessionId).select('_id openingBalance reversalShortfall').lean()
      if (!sessionDoc || sessionDoc.reversalShortfall === undefined || sessionDoc.reversalShortfall === null) {
        continue
      }
      const balanceRows = await CashMovement.aggregate([
        { $match: { session: sessionDoc._id, $or: [{ status: 'confirmed' }, { status: { $exists: false } }, { status: null }] } },
        { $group: { _id: null, total: { $sum: { $cond: [{ $eq: ['$direction', bookcarsTypes.CashMovementDirection.In] }, '$amount', { $multiply: ['$amount', -1] }] } } } },
      ])
      const expectedNow = Number(sessionDoc.openingBalance || 0) + Number(balanceRows[0]?.total || 0)
      if (expectedNow >= 0) {
        await CashSession.updateOne(
          { _id: sessionDoc._id },
          { $unset: { reversalShortfall: '', reversalShortfallAt: '', reversalShortfallNote: '' } },
        )
      }
    }
  }
  await ContractCharge.updateMany(
    { booking: bookingId, settledAt: { $gte: attemptStart } },
    { $set: { settledAt: null } },
  )
  if (restoredOriginalIds.length > 0) {
    const invoices = await Invoice.find({ payments: { $in: restoredOriginalIds } }).select('_id').lean()
    for (const invoice of invoices) {
      await recomputeInvoicePayment(invoice._id)
    }
  }
  // Best-effort: the rollback itself already succeeded, and a sync
  // failure must not mask the original save error the caller is
  // rethrowing (same shape as complete()'s post-success sync).
  try {
    await syncBookingPaidInFull(bookingId)
  } catch (err) {
    logger.error('[contractOperations.rollbackDepositSettlement] isPayedInFull could not be re-synced after rollback', err)
  }
}

const createInspection = async (req: Request, res: Response, type: bookcarsTypes.InspectionType) => {
  const session = await mongoose.startSession()
  try {
    let result: { booking: env.Booking; inspection: env.ContractInspection } | undefined
    const runInspection = async () => {
      const booking = await bookingScope(req, session)
      if (invalidBooking(booking)) {
 throw new Error('CONTRACT_NOT_FOUND') 
}
      // GA-PAR-22: no inspection may advance on a trashed contract.
      if (booking!.deletedAt) {
 throw new Error('TRASHED') 
}
      // Wave 2 remainder — 2.2 (M5/C2): the balance-based handover
      // gate, for EVERY status — not only Pending. The old gate fired
      // only for Pending, and inspectionTransition let Deposit/Paid/
      // PaidInFull through with no balance check at all, so a
      // deposit-paid booking with rent unpaid still took the car.
      // Ruling 21 Dec 2026 (track B, supersedes the Q14 no-next-booking
      // condition): handover IS allowed with the rent still unpaid
      // when the refundable deposit is collected and the balance is
      // rent-only — a future booking for the car no longer blocks it.
      // The rent stays owed and is labelled rent due / unpaid on the
      // booking strip, detail, list and dashboard queues. Every other
      // gate still applies (staff confirmation, eligibility, dispute,
      // car status/location, maintenance, expired documents, overlap
      // availability) and an approved-charge balance still blocks.
      // The 409 names the balance or the missing deposit so the UI
      // shows the reason instead of a bare refusal. Error precedence:
      // an outstanding balance is reported first
      // (PAYMENT_NOT_CONFIRMED); the deposit gap
      // (DEPOSIT_NOT_COLLECTED) is reported only once the rent is
      // settled. The deposit is recorded at the counter before
      // handover (postRentalPayment / confirmRentalPayment); a
      // zero-deposit booking (refundableDeposit 0) passes trivially.
      let paymentConfirmed = false
      if (type === bookcarsTypes.InspectionType.Handover) {
        // Hardening 19 Dec (user ruling 18 Dec): a website reservation
        // is staff-confirmed before the car leaves - paid website
        // bookings stay Draft until staff confirm, and handover must
        // not bypass that confirmation.
        if (handoverNeedsStaffConfirmation((booking as { channel?: string }).channel, booking!.lifecycle)) {
          throw new Error('STAFF_CONFIRMATION_REQUIRED: This website reservation has not been confirmed by staff yet. Confirm the reservation first, then hand over the car.')
        }
        // Last eligibility gate: terms may have changed since create/
        // confirm (car/driver/dates amended, licence now expiring
        // before return). An Owner/Manager records the override via
        // confirm-reservation; handover never silently waives it.
        const handoverDriver = await User.findById(booking!.driver).select('birthDate licenseExpiry clientStatus blacklisted deletedAt').session(session).lean()
        const handoverCarAge = await Car.findById(booking!.car).select('minimumAge deletedAt').session(session).lean()
        // Full-process 25 Dec 2026: trash guards now refuse trashing
        // a car/client under a live rental, but a legacy trashed (or
        // since-blocked) record must still stop the car leaving.
        if (!handoverCarAge || handoverCarAge.deletedAt) {
          throw new Error('CAR_TRASHED: This car is trashed and cannot be handed over. Restore the car first.')
        }
        if (!handoverDriver || handoverDriver.deletedAt) {
          throw new Error('CLIENT_TRASHED: This client is trashed and cannot be handed over to. Restore the client first.')
        }
        if (handoverDriver.clientStatus === bookcarsTypes.ClientStatus.Blocked || handoverDriver.blacklisted === true) {
          throw new Error('CLIENT_BLOCKED: This client is blocked and cannot be handed over to.')
        }
        const handoverWarnings = uncoveredEligibilityWarnings(
          eligibilityWarnings(handoverDriver as { birthDate?: Date, licenseExpiry?: Date }, (handoverCarAge as { minimumAge?: number } | null)?.minimumAge, new Date(booking!.to), new Date(booking!.from)),
          (booking as { eligibilityOverride?: { reasons?: string[] } }).eligibilityOverride?.reasons,
        )
        if (handoverWarnings.length > 0) {
          throw new Error(`ELIGIBILITY_WARNING: ${handoverWarnings.join('; ')}. An Owner or Manager must record an eligibility override (confirm-reservation with eligibilityOverride.reason) before handover.`)
        }
        // R13-PAY-03 — an open Stripe dispute blocks handover: the
        // customer charged the payment back, so the car must not leave
        // until the dispute closes (won) or the leg is reversed
        // (lost). Precedence: the dispute is reported before the
        // balance/deposit gates — it is the money that was already
        // taken, not money still owed.
        if (booking!.disputeStatus === 'open') {
          throw new Error(`DISPUTE_OPEN: A Stripe dispute is open on this booking${booking!.disputeReason ? ` (${booking!.disputeReason})` : ''}. Handover is blocked until the dispute is resolved.`)
        }
        const receivable = await getContractReceivable(booking!)
        const currency = receivable.currency
        const depositCollected = toMinorUnits(receivable.depositPayments, currency) >= toMinorUnits(receivable.refundableDeposit, currency)
        if (receivable.outstandingBalance <= 0 && depositCollected) {
          paymentConfirmed = true
        } else if (receivable.outstandingBalance > 0) {
          // Ruling 21 Dec 2026: rent-only balance + deposit collected
          // hands over with the rent due (labelled unpaid everywhere);
          // a future booking for the car does not block it. An
          // approved-charge balance, or a missing deposit, still
          // refuses — the balance is the blocker named first (the
          // Wave 1 precedence), so the deposit gap surfaces on the
          // next attempt once the rent is paid.
          const rentOnly = toMinorUnits(receivable.approvedCharges, currency) - toMinorUnits(receivable.chargeCredits, currency) <= 0
          if (rentOnly && depositCollected) {
            paymentConfirmed = true
          } else {
            throw new Error(`PAYMENT_NOT_CONFIRMED: Payment must be confirmed before handover. Outstanding balance: ${receivable.outstandingBalance} ${currency}. Record the payment first.`)
          }
        } else if (!depositCollected) {
          throw new Error(`DEPOSIT_NOT_COLLECTED: Deposit must be collected before handover. Deposit due: ${receivable.refundableDeposit} ${currency}; collected: ${receivable.depositPayments} ${currency}. Record the deposit payment first.`)
        }
        // Maintenance re-check at handover: the car must not leave
        // the lot with maintenance overdue, nor with a service falling
        // due inside the rental window.
        if (paymentConfirmed) {
          // R9-12 — the car's operator-set operational status is the
          // last gate before the car leaves: a car flipped to
          // Maintenance/Stopped after confirmation must not hand over,
          // even when no schedule is overdue and no document expired.
          const handoverCar = await Car.findById(booking!.car).select('_id operationalStatus lastKnownLocation').session(session)
          if (handoverCar && (handoverCar.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance
            || handoverCar.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped)) {
            throw new Error(`CAR_NOT_BOOKABLE: This car is ${handoverCar.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance ? 'in maintenance' : 'stopped'} and cannot be handed over.`)
          }
          // R10-C15 — the car's last-known location must match the
          // pickup location: a car dropped off one-way elsewhere
          // does not hand over from here until it is repositioned,
          // unless staff explicitly confirm the different location.
          if (handoverCar && handoverCar.lastKnownLocation
            && handoverCar.lastKnownLocation.toString() !== booking!.pickupLocation?.toString()
            && (req.body as { confirmDifferentLocation?: unknown } | undefined)?.confirmDifferentLocation !== true) {
            throw new Error('CAR_LOCATION_MISMATCH: This car was last recorded at a different location and cannot be picked up here until it is repositioned. Confirm the different location to hand over anyway.')
          }
          // 24 Dec 2026 - the re-check sees the handover odometer
          // reading itself (not yet saved onto the car): a car that
          // crosses its due km on the way out is blocked now, not
          // discovered at return. The reading is still validated
          // with the rest of the inspection below; a malformed one
          // simply does not raise the effective odometer.
          const handoverOdometer = (req.body as { odometer?: unknown } | undefined)?.odometer
          const blocking = await findBlockingScheduleForHandover(
            booking!.supplier,
            booking!.car,
            new Date(booking!.from),
            new Date(booking!.to),
            session,
            typeof handoverOdometer === 'number' && Number.isFinite(handoverOdometer) && handoverOdometer >= 0
              ? handoverOdometer
              : null,
          )
          if (blocking) {
            throw new Error(`MAINTENANCE_BLOCKS_HANDOVER: Maintenance "${blocking.title}" blocks handover (${blocking.trigger}). Complete the service first.`)
          }
          // R7-27 (BLOCK) — the car must not leave the lot with an
          // expired document (insurance / technical inspection /
          // vignette / filed document), same gate as the maintenance
          // re-check above.
          const expiredDoc = await findExpiredDocument(booking!.supplier, booking!.car, session, { from: booking!.from, to: booking!.to })
          if (expiredDoc) {
            throw new Error(`EXPIRED_DOCUMENT_BLOCKS_HANDOVER: Expired document "${expiredDoc.label}" (expired ${expiredDoc.date.toISOString().slice(0, 10)}) blocks handover. Renew the document first.`)
          }
          // R10-A02 - the handover is the last point where the car
          // physically leaves: re-validate availability against other
          // reserving bookings (the booking-vs-booking leg checkout
          // enforces, inside this transaction). The car / maintenance /
          // document legs are already re-checked above with their own
          // named gates, so only the overlap leg runs here. A conflict
          // refuses 409 and the booking stays Draft - a conflicted
          // draft must never go Active.
          await checkBookingAvailability(booking!, [booking!._id], { bookingConflictsOnly: true }, session)
        }
      }
      // Guided QR: phone uploads staged for this leg merge automatically.
      const pendingMedia = await InspectionMediaUpload.find({ booking: booking!._id, supplier: booking!.supplier, type, attachedInspection: { $exists: false } }).sort({ createdAt: 1 }).session(session)
      const body = { ...(req.body as Record<string, unknown>) }
      if (pendingMedia.length) {
        // Latest retake per slot wins (pendingMedia is oldest-first).
        const pendingBySlot = new Map<string, { slot: typeof pendingMedia[number]['slot'], file: string }>()
        for (const m of pendingMedia) {
          if (m.kind === 'photo' && m.slot) pendingBySlot.set(m.slot, { slot: m.slot, file: m.file })
        }
        const pendingPhotos = [...pendingBySlot.values()]
        const existingPhotos = Array.isArray(body.photos) ? body.photos as { slot: string }[] : []
        body.photos = [...existingPhotos, ...pendingPhotos.filter((pp) => !existingPhotos.some((ep) => ep.slot === pp.slot))]
        body.photoFiles = [...new Set([...(Array.isArray(body.photoFiles) ? body.photoFiles as string[] : []), ...pendingMedia.filter((m) => m.kind === 'photo').map((m) => m.file)])]
        body.videoFiles = [...new Set([...(Array.isArray(body.videoFiles) ? body.videoFiles as string[] : []), ...pendingMedia.filter((m) => m.kind === 'video').map((m) => m.file)])]
      }
      // Inspection proof mode (23 Dec 2026): contract override ->
      // agency default -> legacy default, enforced on this leg.
      const agencySettings = await AgencyReturnSettings.findOne({ supplier: booking!.supplier }).session(session).lean()
      const proofState = resolveInspectionProof({ contract: booking!.inspectionProof, agency: agencySettings })
      const validated = validateInspectionFields(body as bookcarsTypes.CreateContractInspectionPayload, type, proofState)
      if (!validated.ok) {
        throw new Error(validated.reason === 'INVALID' ? 'INVALID_INSPECTION' : validated.reason)
      }
      const payload = validated.value
      // GA-PAR-06: a return odometer below the handover odometer is a
      // field-level invalid input — reject before anything persists.
      if (type === bookcarsTypes.InspectionType.Return && payload.odometer !== undefined) {
        const handover = await ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Handover }).sort({ occurredAt: -1, createdAt: -1 }).session(session)
        if (handover && handover.odometer !== undefined && handover.odometer !== null && payload.odometer < handover.odometer) {
          throw new Error('INVALID_INSPECTION')
        }
      }
      // Wave 2.8 (C15) — `occurredAt` is a fact, not a free date: an
      // inspection cannot happen in the future (5-minute clock-skew
      // tolerance), and a return cannot predate its handover. The gap
      // text also wanted handover `occurredAt >= from`; that bound is
      // NOT enforced — early handovers before `from` are established
      // behavior (the f4 fixtures hand over before `from`).
      if (payload.occurredAt.getTime() > Date.now() + 5 * 60 * 1000) {
        throw new Error('INVALID_INSPECTION')
      }
      // R13-LIFE-10 - a handover after the scheduled return `to` is not
      // a pickup: the Draft booking would go Active days after `to`,
      // immediately overdue. Refuse 409 unless staff explicitly confirm
      // the late pickup (latePickupConfirmed: true in the request body).
      // Handover BEFORE `from` stays allowed (early handover, established
      // behavior - see the C15 note above).
      if (type === bookcarsTypes.InspectionType.Handover
        && payload.occurredAt.getTime() > new Date(booking!.to).getTime()
        && (req.body as { latePickupConfirmed?: unknown } | undefined)?.latePickupConfirmed !== true) {
        throw new Error(`HANDOVER_AFTER_SCHEDULED_RETURN: The handover date (${payload.occurredAt.toISOString().slice(0, 10)}) is after the scheduled return (${new Date(booking!.to).toISOString().slice(0, 10)}). Confirm the late pickup to hand over anyway.`)
      }
      if (type === bookcarsTypes.InspectionType.Return) {
        const handover = await ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Handover }).sort({ occurredAt: -1, createdAt: -1 }).session(session)
        if (handover && payload.occurredAt.getTime() < new Date(handover.occurredAt).getTime()) {
          throw new Error('INVALID_INSPECTION')
        }
        // R9-39 (a') — a return before `from` is NOT refused: the
        // f4/wave2 fixtures (and real early pickups) hand over and
        // return before `from`, and a 409 there broke them. It
        // re-prices as a 1-day early return instead (see
        // earlyReturnWouldReprice / applyEarlyReturnAdjustment).
        // R9-03 — an early return re-prices the contract, and an
        // Issued invoice is a fiscal document that never mutates:
        // refuse the re-price (mirror amend's
        // AMENDMENT_ISSUED_INVOICE guard) before the inspection is
        // created — void + reissue is the remedy. A return that
        // would NOT re-price (on-time / late) is unaffected.
        if (earlyReturnWouldReprice(booking!, payload.occurredAt, handover ? new Date(handover.occurredAt) : null)) {
          const activeInvoice = await findActiveInvoice(booking!._id, booking!.supplier, session)
          if (activeInvoice && activeInvoice.status === bookcarsTypes.InvoiceStatus.Issued) {
            throw new Error(`EARLY_RETURN_ISSUED_INVOICE: Return re-price refused because invoice ${activeInvoice.number} is already issued. Void the invoice to re-price.`)
          }
        }
      }
      // Slotted photos are also appended to photoFiles so the snapshot /
      // completion logic that reads the legacy flat list is unchanged.
      const slottedFiles = (payload.photos || []).map((photo) => photo.file)
      const mergedPhotoFiles = [...new Set([...(payload.photoFiles || []), ...slottedFiles])]
      const referencedFiles = [...mergedPhotoFiles, ...(payload.videoFiles || []), ...(payload.signatureFile ? [payload.signatureFile] : [])]
      for (const filename of referencedFiles) {
        if (!safeContractFilename(filename) || !(await helper.pathExists(contractFile(String(booking!._id), filename)))) {
          throw new Error('MISSING_CONTRACT_FILE')
        }
      }
      // R16 P2-8 — kind/type binding + signature reuse refusal.
      for (const filename of mergedPhotoFiles) {
        const kind = contractFileKind(filename)
        if (kind === 'signature-handover' || kind === 'signature-return' || kind === 'video') {
          throw new Error('CONTRACT_FILE_KIND_MISMATCH')
        }
      }
      if (payload.signatureFile) {
        const kind = contractFileKind(payload.signatureFile)
        const expectedKind = type === bookcarsTypes.InspectionType.Handover ? 'signature-handover' : 'signature-return'
        if ((kind !== 'legacy' && kind !== expectedKind) || mergedPhotoFiles.includes(payload.signatureFile)) {
          throw new Error('CONTRACT_FILE_KIND_MISMATCH')
        }
        const alreadyReferenced = await ContractInspection.exists({
          booking: booking!._id,
          $or: [{ signatureFile: payload.signatureFile }, { photoFiles: payload.signatureFile }, { 'photos.file': payload.signatureFile }],
        }).session(session)
        if (alreadyReferenced) {
          throw new Error('CONTRACT_FILE_KIND_MISMATCH')
        }
      }
      const nextLifecycle = inspectionTransition(booking!.lifecycle, type, booking!.status, paymentConfirmed)
      if (!nextLifecycle) {
throw new Error('INVALID_CONTRACT_TRANSITION')
}
      const actor = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
      const [inspection] = await ContractInspection.create([{ supplier: booking!.supplier, booking: booking!._id, car: booking!.car, type, ...payload, photoFiles: mergedPhotoFiles, actor, acknowledgedBy: actor }], { session })
      if (pendingMedia.length) {
        await InspectionMediaUpload.updateMany({ _id: { $in: pendingMedia.map((m) => m._id) } }, { $set: { attachedInspection: inspection._id } }, { session })
      }
      booking!.lifecycle = nextLifecycle
      // Next pass - an early return re-prices the rent from the original
      // snapshot basis and frees the car from the return day (see
      // applyEarlyReturnAdjustment). On-time/late returns do nothing.
      let earlyReturnRepriced = false
      if (type === bookcarsTypes.InspectionType.Return) {
        const handoverInsp = await ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Handover }).sort({ occurredAt: -1, createdAt: -1 }).session(session)
        earlyReturnRepriced = applyEarlyReturnAdjustment(booking!, payload.occurredAt, actor, handoverInsp ? new Date(handoverInsp.occurredAt) : null)
      }
      await booking!.save({ session })
      // R9-03 — the re-price moves the Draft invoice too (same call
      // amend makes): without it the invoice keeps billing the full
      // scheduled rent for days never used. Best-effort: the return
      // itself already stands, so a refresh failure is logged, not
      // thrown. Issued invoices never reach here (guarded above).
      if (earlyReturnRepriced) {
        try {
          const activeInvoice = await findActiveInvoice(booking!._id, booking!.supplier, session)
          if (activeInvoice && activeInvoice.status === bookcarsTypes.InvoiceStatus.Draft) {
            const invoiceDoc = await Invoice.findById(activeInvoice._id).session(session)
            if (invoiceDoc) {
              await refreshDraftInvoiceAfterAmendment(
                invoiceDoc,
                Number(booking!.price || 0),
                async ({ subtotal, taxAmount, total }) => {
                  invoiceDoc.subtotal = subtotal
                  invoiceDoc.taxAmount = taxAmount
                  invoiceDoc.total = total
                  await invoiceDoc.save({ session })
                },
              )
            }
          }
        } catch (refreshErr) {
          logger.error('[contractOperations.return] Draft invoice could not be refreshed after early-return re-price', refreshErr)
        }
      }
      // Wave 2 remainder — 2.2 / GPS option A: the inspection odometer
      // is the freshest km the system has — save it onto the car (max
      // rule: an inspection never lowers a stored reading; a wrong
      // stored value is corrected on the car form). Both handover and
      // return inspections carry an odometer, so the car's km advances
      // on every rental — the oil-change schedules see fresh km.
      if (payload.odometer !== undefined) {
        const car = await Car.findById(booking!.car).session(session)
        if (car && (car.odometerKm === undefined || car.odometerKm === null || car.odometerKm < payload.odometer)) {
          car.odometerKm = payload.odometer
          await car.save({ session })
        }
      }
      // R10-C15 — the inspection stamps the car's last-known
      // location: the return location on return, the pickup
      // location on handover. (The odometer block above only
      // saves when the km advances; the location stamp always
      // saves, so a same-km return still moves the car.)
      {
        const car = await Car.findById(booking!.car).session(session)
        const locationId = type === bookcarsTypes.InspectionType.Return ? booking!.dropOffLocation : booking!.pickupLocation
        if (car && locationId && car.lastKnownLocation?.toString() !== locationId.toString()) {
          car.lastKnownLocation = locationId
          car.lastKnownLocationAt = new Date()
          await car.save({ session })
        }
      }
      result = { booking: booking!, inspection }
    }
    // R7-21 — withTransaction throws on a standalone mongod (no replica
    // set): run the same steps without a transaction there.
    if (supportsTransactions()) {
      await session.withTransaction(runInspection)
    } else {
      await runInspection()
    }
    if (!result) {
throw new Error('CONTRACT_OPERATION_FAILED')
}
    res.status(201).json(result)
  } catch (err) {
    const code = err instanceof Error ? err.message : ''
    if (code === 'CONTRACT_NOT_FOUND') {
 res.status(404).send('Contract not found'); return 
}
    if (code === 'TRASHED') {
 res.status(409).send(trashedMessage('booking')); return
}
    if (code === 'PHOTO_REQUIRED') {
 res.status(400).send(`A photo is required for the ${type === bookcarsTypes.InspectionType.Handover ? 'handover' : 'return'} inspection`); return 
}
    if (code === 'VIDEO_REQUIRED') {
 res.status(400).send(`A video is required for the ${type === bookcarsTypes.InspectionType.Handover ? 'handover' : 'return'} inspection (inspection proof mode)`); return
}
    if (code === 'NONE_REASON_REQUIRED') {
 res.status(400).send('Inspection proof mode is none but no reason is recorded; set the reason on the contract or agency settings first'); return
}
    if (code === 'INVALID_DAMAGE_ZONE') {
 res.status(400).send('INVALID_DAMAGE_ZONE'); return
}
    if (code === 'INVALID_INSPECTION') {
 res.status(400).send('Invalid inspection'); return 
}
    if (code === 'MISSING_CONTRACT_FILE') {
 res.status(400).send('Referenced contract file is missing or invalid'); return 
}
    if (code === 'CONTRACT_FILE_KIND_MISMATCH') {
 res.status(400).send('Referenced contract file does not match the role it is used in (photo vs handover/return signature), or the signature was already used by another inspection'); return
}
    if (code === 'INVALID_CONTRACT_TRANSITION') {
 res.status(409).send('Invalid contract lifecycle transition'); return 
}
    // F3 / W1 #11 — handover refused until the payment is confirmed;
    // the message carries the outstanding balance for the UI.
    if (code.startsWith('STAFF_CONFIRMATION_REQUIRED') || code.startsWith('ELIGIBILITY_WARNING')) {
 res.status(409).send(code); return
}
    if (code.startsWith('PAYMENT_NOT_CONFIRMED')) {
 res.status(409).send(code); return 
}
    // Wave 2 remainder — 2.2: deposit not collected, or maintenance
    // blocking the handover; the message names the blocker for the UI.
    if (code.startsWith('DEPOSIT_NOT_COLLECTED')) {
 res.status(409).send(code); return 
}
    // R13-PAY-03 — an open Stripe dispute blocks handover: 409, same
    // as the other handover blocks; the message names the dispute.
    if (code.startsWith('DISPUTE_OPEN')) {
 res.status(409).send(code); return 
}
    if (code.startsWith('MAINTENANCE_BLOCKS_HANDOVER')) {
 res.status(409).send(code); return 
}
    // R7-27 (BLOCK) — expired document at handover: 409, same as the
    // maintenance block above; the message names the document.
    if (code.startsWith('EXPIRED_DOCUMENT_BLOCKS_HANDOVER')) {
 res.status(409).send(code); return 
}
    // R9-12 — a Maintenance/Stopped car at handover: 409, same as the
    // other handover blocks; the message names the status.
    if (code.startsWith('CAR_NOT_BOOKABLE')) {
 res.status(409).send(code); return 
}
    // R10-C15 — a car at the wrong location at handover: 409,
    // same as the other handover blocks; the message names the
    // mismatch so the UI can offer the confirm override.
    if (code.startsWith('CAR_LOCATION_MISMATCH')) {
 res.status(409).send(code); return
}
    // R13-LIFE-10 - handover after the scheduled return: 409, same as
    // the other handover blocks; the message names the dates so the UI
    // can offer the late-pickup confirm override.
    if (code.startsWith('HANDOVER_AFTER_SCHEDULED_RETURN')) {
 res.status(409).send(code); return
} 
    // R9-03 — early-return re-price refused while an invoice is
    // Issued (mirror amend's AMENDMENT_ISSUED_INVOICE): 409, void +
    // reissue is the remedy.
    if (code.startsWith('EARLY_RETURN_ISSUED_INVOICE')) {
 res.status(409).send(code); return 
}
    // R10-A02 - an availability conflict at handover refuses 409
    // with the conflict named (the BookingConflictError message),
    // like checkout and admin create.
    if (err instanceof BookingConflictError) {
      res.status(409).send(err.message); return
    }
    logger.error(`[contractOperations.${type}]`, err); sendCaughtError(res, err, tDefault('ERROR'))
  } finally {
 await session.endSession() 
}
}

export const uploadFile = async (req: Request, res: Response) => {
  // R31 (gap-hunt #4): the upload lands in a temp file on disk
  // (diskStorage, mirroring inspection-upload), never in heap. Only
  // the sniff head is read into memory; the stored file is a
  // copyFile. The temp file is unlinked BEFORE the response is
  // sent (finally is only the backstop): a finally-only unlink
  // races the client, which can observe the temp file after a
  // refusal response under load (full-Jest shard failure).
  const cleanupTemp = async () => {
    if (req.file?.path) {
      await fs.unlink(req.file.path).catch(() => undefined)
    }
  }
  try {
    const booking = await bookingScope(req)
    const file = req.file
    // Wave 2.8 (C6) — no file may be added to a Cancelled/Void contract.
    if (!isLiveBooking(booking) || !file || !file.originalname || !file.path) {
 await cleanupTemp(); res.status(404).send('Contract or file not found'); return
}
    // GA-PAR-22: no file may be added to a trashed contract.
    if (booking.deletedAt) {
 await cleanupTemp(); res.status(409).send(trashedMessage('booking')); return
}
    const ext = path.extname(file.originalname).toLowerCase()
    const requestedKind = req.body?.kind
    const isVideo = requestedKind === 'video'
    const maxBytes = isVideo ? 50 * 1024 * 1024 : 5 * 1024 * 1024
    const allowedExt = isVideo ? ['.mp4', '.m4v', '.mov', '.webm'] : ['.jpg', '.jpeg', '.png', '.webp', '.pdf']
    // Sniff head only: magic bytes sit in the first 12 bytes and the
    // PDF header search window is 1024 bytes (+5 header), so 1032
    // bytes decides contentMatchesExtension exactly as the whole
    // buffer did.
    const head = Buffer.alloc(1032)
    const handle = await fs.open(file.path, 'r')
    let bytesRead = 0
    try {
      bytesRead = (await handle.read(head, 0, head.length, 0)).bytesRead
    } finally {
      await handle.close()
    }
    if (!allowedExt.includes(ext) || file.size <= 0 || file.size > maxBytes || !contentMatchesExtension(head.subarray(0, bytesRead), ext)) {
 await cleanupTemp(); res.status(400).send(isVideo ? 'Invalid video file (MP4/MOV/WebM, max 50 MB)' : 'Invalid contract file'); return
}
    // R16 P2-8 — bind kind (+ inspection type for signatures) into
    // the stored filename; the client echo alone proved nothing.
    // R16 P3-9 — a signature must be embeddable in the contract PDF
    // (png/jpg): a WebP/PDF signature was stored but silently absent
    // from the snapshot, so refuse it at upload with a clear error.
    const kind = req.body?.kind === 'signature' ? 'signature' : isVideo ? 'video' : 'photo'
    const inspectionType = req.body?.inspectionType
    if (kind === 'signature') {
      if (inspectionType !== bookcarsTypes.InspectionType.Handover && inspectionType !== bookcarsTypes.InspectionType.Return) {
 await cleanupTemp(); res.status(400).send('A signature upload must declare its inspection type (handover or return)'); return
}
      if (!['.jpg', '.jpeg', '.png'].includes(ext)) {
 await cleanupTemp(); res.status(400).send('A signature must be a PNG or JPEG image so it can be embedded in the contract PDF'); return
}
    }
    const prefix = kind === 'signature' ? `signature-${inspectionType}-` : kind === 'video' ? 'video-' : 'photo-'
    const filename = `${prefix}${crypto.randomUUID()}${ext}`
    await fs.copyFile(file.path, contractFile(String(booking._id), filename), fs.constants.COPYFILE_EXCL)
    await cleanupTemp()
    res.status(201).json({ filename, kind, ...(kind === 'signature' ? { inspectionType } : {}) })
  } catch (err) {
 logger.error('[contractOperations.uploadFile]', err); await cleanupTemp(); res.status(400).send('Unable to upload contract file')
  } finally {
    if (req.file?.path) {
      await fs.unlink(req.file.path).catch(() => undefined)
    }
  }
}

export const getFile = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    const filename = String(req.params.filename || '')
    if (!booking || !safeContractFilename(filename)) {
 res.status(404).send('File not found'); return 
}
    const target = contractFile(String(booking._id), filename)
    if (!(await helper.pathExists(target))) {
 res.sendStatus(404); return 
}
    const ext = path.extname(filename).toLowerCase()
    res.type(ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.mp4' || ext === '.m4v' ? 'video/mp4' : ext === '.mov' ? 'video/quicktime' : ext === '.webm' ? 'video/webm' : 'image/jpeg').set('Cache-Control', 'private, no-store').sendFile(target)
  } catch (err) {
 logger.error('[contractOperations.getFile]', err); if (!res.headersSent) {
res.status(400).send('Unable to download contract file')
} 
}
}

export const deleteFile = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    const filename = String(req.params.filename || '')
    // Wave 2.8 (C6) — no file may be deleted from a Cancelled/Void contract.
    if (!isLiveBooking(booking) || !safeContractFilename(filename)) {
 res.status(404).send('File not found'); return 
}
    // GA-PAR-22: no file may be deleted from a trashed contract.
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    if (await ContractInspection.exists({ booking: booking._id, $or: [{ photoFiles: filename }, { 'photos.file': filename }, { videoFiles: filename }, { signatureFile: filename }] })) {
 res.status(409).send('Contract file is referenced by an inspection'); return 
}
    const target = contractFile(String(booking._id), filename)
    if (await helper.pathExists(target)) {
await fs.unlink(target)
}
    // Eye batch 24 Dec: a removed staged phone upload must stay
    // removed - drop its pending row too, or saving the inspection
    // would re-merge it (and reference the deleted file).
    await InspectionMediaUpload.deleteMany({ booking: booking._id, file: filename, attachedInspection: { $exists: false } })
    res.sendStatus(200)
  } catch (err) {
 logger.error('[contractOperations.deleteFile]', err); res.status(400).send('Unable to delete contract file') 
}
}

const chargeScope = async (req: Request) => {
  const booking = await bookingScope(req)
  return booking
}

// Full-proc B: mechanic money masking was booking-only — charges,
// settlement preview and contract PDFs leaked full amounts to the
// one role ruled to see no money.
const mechanicMoneyRefused = (req: Request, res: Response): boolean => {
  if (req.agency?.role === bookcarsTypes.AgencyRole.Mechanic) {
    res.status(403).send('MONEY_MASKED: Money amounts are not shown for the mechanic role.')
    return true
  }
  return false
}

export const listCharges = async (req: Request, res: Response) => {
  try {
    const booking = await chargeScope(req)
    if (!booking) {
 res.sendStatus(404); return 
}
    const charges = await ContractCharge.find({ booking: booking._id, supplier: booking.supplier }).sort({ createdAt: -1 }).populate('requestedBy decidedBy', 'fullName')
    if (req.agency?.role === bookcarsTypes.AgencyRole.Mechanic) {
      // R27: same deep mask as the booking surfaces, so a future
      // money field on the charge cannot leak by nesting either.
      res.json(charges.map((charge) => maskMoneyForRole(
        charge.toObject() as unknown as Record<string, unknown>,
        bookcarsTypes.AgencyRole.Mechanic,
      )))
      return
    }
    res.json(charges)
  } catch (err) {
 logger.error('[contractOperations.listCharges]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const createCharge = async (req: Request, res: Response) => {
  try {
    const booking = await chargeScope(req)
    // Wave 2.8 (C6) — no charge may be created on a Cancelled/Void
    // contract (same wall as createInspection).
    if (!isLiveBooking(booking)) {
 res.status(404).send('Contract not found'); return 
}
    // GA-PAR-22: no charge may be created on a trashed contract.
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    // R10-C09 — a Completed contract CAN take a charge now: a cost
    // found after completion (e.g. damage) is charged on the
    // booking with an owner/manager decision (decideCharge; the
    // owner may self-approve, staff need a second person) and a
    // reopened receivable (getContractReceivable counts it, the
    // weekly chase covers Completed-with-balance rows). The R7-32
    // refusal is replaced by that rule; the lifecycle stays
    // Completed and the Paid label never downgrades
    // (ledger.refreshBookingPaymentStatus).
    const type = String(req.body?.type || '')
    const reason = String(req.body?.reason || '').trim()
    const currency = String(req.body?.currency || booking?.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    // Wave D B21 — minor-normalise at create: a raw 10.005 MAD charge
    // could brick settlement kept-equality (compared in minor units).
    const rawAmount = typeof req.body?.amount === 'number' ? req.body.amount : NaN
    const amount = Number.isFinite(rawAmount) && /^[A-Z]{3}$/.test(currency)
      ? normalizeLedgerAmount(rawAmount, currency)
      : rawAmount
    const expectedCurrency = String(booking?.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    // Final-verify 23 Dec: optional idempotency key (8-200 chars).
    // Add Charge double-tap / settlement-confirm retry after a partial
    // failure replays the original charge instead of duplicating it;
    // the same key with different money is a 409, never a silent replay.
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
    if (!booking || !Object.values(bookcarsTypes.ContractChargeType).includes(type as bookcarsTypes.ContractChargeType)
      || reason.length < 3 || reason.length > 1000 || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, currency) || currency !== expectedCurrency || !/^[A-Z]{3}$/.test(currency)
      || (idempotencyKey !== '' && (idempotencyKey.length < 8 || idempotencyKey.length > 200))) {
      res.status(400).send('Invalid contract charge'); return
    }
    const sameChargePayload = (existing: InstanceType<typeof ContractCharge>): boolean => existing.booking.toString() === booking._id.toString()
      && existing.supplier.toString() === booking.supplier.toString()
      && existing.type === type
      && Math.abs(Number(existing.amount) - amount) <= 0.005
      && existing.currency === currency
      && existing.reason === reason
    if (idempotencyKey !== '') {
      const existing = await ContractCharge.findOne({ idempotencyKey })
      if (existing) {
        if (!sameChargePayload(existing)) {
          res.status(409).send('CHARGE_IDEMPOTENCY_MISMATCH: This idempotency key was already used with a different charge payload.'); return
        }
        res.status(200).json(existing); return
      }
    }
    const actor = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    // 2026-12-23 owner ruling: Owner/Manager-created charges are
    // auto-approved (who/when stamped); Counter/staff stay Pending.
    // R7: only below the approvals threshold - at or above it the
    // charge stays Pending and the queue request below is produced
    // (see chargeAutoApprovalAllowedForAmount).
    const approvalRequired = approvalRequiredFor(amount, currency)
    const autoApproved = chargeAutoApprovalAllowedForAmount(req.agency?.role, amount, currency)
    let charge: InstanceType<typeof ContractCharge>
    try {
      charge = await ContractCharge.create({ supplier: booking.supplier, booking: booking._id, inspection: req.body?.inspection, type: type as bookcarsTypes.ContractChargeType, reason, amount, currency, status: autoApproved ? bookcarsTypes.ApprovalDecision.Approved : bookcarsTypes.ApprovalDecision.Pending, requestedBy: actor, ...(autoApproved ? { decidedBy: actor, decidedAt: new Date(), decisionNote: CHARGE_AUTO_APPROVAL_STAMP } : {}), ...(idempotencyKey !== '' ? { idempotencyKey } : {}) })
    } catch (createErr) {
      // Concurrent double-tap: the loser hits the unique index; that is
      // a replay (or a payload mismatch), never a 500.
      const dup = createErr as { code?: number, keyPattern?: Record<string, unknown> }
      if (idempotencyKey !== '' && dup?.code === 11000 && (!dup.keyPattern || 'idempotencyKey' in dup.keyPattern)) {
        const existing = await ContractCharge.findOne({ idempotencyKey })
        if (existing) {
          if (!sameChargePayload(existing)) {
            res.status(409).send('CHARGE_IDEMPOTENCY_MISMATCH: This idempotency key was already used with a different charge payload.'); return
          }
          res.status(200).json(existing); return
        }
      }
      throw createErr
    }
    // Approvals producer (decisions 1.1/1.2, GA-P10-DECISIONS-01): a charge
    // at or above the threshold also opens a queue request in /approbations.
    // The charge's own decision workflow stays the domain record; decisions
    // are mirrored both ways so the two never diverge.
    // R13-ADM-01 — currency is the booking base here (400 above), so the
    // gate reads MAD.
    if (approvalRequired) {
      try {
        await produceApprovalRequest({
          supplier: booking.supplier,
          subjectType: 'contract-charge',
          subject: charge._id.toString(),
          amount,
          currency,
          requestedBy: actor,
          reasonCode: 'contract-charge',
          reasonParams: { chargeType: type, amount, currency, note: reason },
          reason: `Contract charge ${type} on booking ${booking._id}: ${reason}`,
        })
      } catch (producerErr) {
        logger.error('[contractOperations.createCharge] approval producer failed', producerErr)
      }
    }
    if (autoApproved) {
      try {
        await refreshBookingPaymentStatus(booking._id)
      } catch (refreshErr) {
        logger.error('[contractOperations.createCharge] booking payment status could not be refreshed', refreshErr)
      }
      // R7: auto-approval is an approval - the driver email that
      // decideCharge sends must not be skipped on this path.
      try {
        await emailChargeApproved(booking, charge)
      } catch (mailErr) {
        logger.error('[contractOperations.createCharge] charge-approved email failed', mailErr)
      }
    }
    res.status(201).json(charge)
  } catch (err) {
 logger.error('[contractOperations.createCharge]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const decideCharge = async (req: Request, res: Response) => {
  try {
    const booking = await chargeScope(req)
    // Wave 2.8 (C6) — no charge may be decided on a Cancelled/Void contract.
    if (!isLiveBooking(booking)) {
 res.sendStatus(404); return 
}
    // GA-PAR-22: charges on a trashed booking are hidden from the
    // pending queue and their decide endpoint refuses (§2.5).
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    const decision = String(req.body?.decision || '')
    const note = String(req.body?.note || '').trim()
    if (![bookcarsTypes.ApprovalDecision.Approved, bookcarsTypes.ApprovalDecision.Rejected].includes(decision as bookcarsTypes.ApprovalDecision) || note.length > 1000) {
 res.status(400).send('Invalid charge decision'); return 
}
    const actor = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    // R7: look the charge up by identity, not by decidable status.
    // The old Pending/Rejected filter answered 404 for an existing
    // Approved charge - the normal state of an Owner/Manager charge
    // auto-approved at creation - so every client that created then
    // decided (and the whole f4/wave2 decide family) read a missing
    // resource where the charge was in fact approved. A foreign or
    // nonexistent charge still 404s; an Approved one is answered
    // truthfully below.
    const charge = await ContractCharge.findOne({ _id: req.params.chargeId, booking: booking._id, supplier: booking.supplier })
    if (!charge) {
 res.sendStatus(404); return 
}
    if (charge.status === bookcarsTypes.ApprovalDecision.Approved) {
      if (decision !== bookcarsTypes.ApprovalDecision.Approved) {
        res.status(409).send('CHARGE_ALREADY_DECIDED: This contract charge was already decided.'); return
      }
      // Idempotent re-decide: the approval already stands (auto-
      // approved at creation, decided in the queue, or a double-tap).
      // Heal the mirrors the first path may have skipped - queue
      // record, booking payment status, driver email (deduped) -
      // without re-stamping who/when decided it.
      try {
        await mirrorApprovalDecision({
          supplier: booking.supplier,
          subjectType: 'contract-charge',
          subject: charge._id.toString(),
          status: charge.status,
          decidedBy: charge.decidedBy,
          reason: charge.decisionNote,
          reasonCode: decisionReasonCodeForNote(charge.decisionNote)?.code,
          reasonParams: decisionReasonCodeForNote(charge.decisionNote)?.params,
        })
      } catch (mirrorErr) {
        logger.error('[contractOperations.decideCharge] approval mirror failed', mirrorErr)
      }
      try {
        await refreshBookingPaymentStatus(booking._id)
      } catch (refreshErr) {
        logger.error('[contractOperations.decideCharge] booking payment status could not be refreshed', refreshErr)
      }
      try {
        await emailChargeApproved(booking, charge)
      } catch (mailErr) {
        logger.error('[contractOperations.decideCharge] charge-approved email failed', mailErr)
      }
      res.json(charge); return
    }
    // 2026-12-23: a Rejected charge is recoverable to Approved by
    // Owner/Manager (route DecideInvoices) with a recorded reason -
    // the 'jant' 100 MAD charge was rejected and had no way back.
    const recovering = charge.status === bookcarsTypes.ApprovalDecision.Rejected
    if (recovering && decision !== bookcarsTypes.ApprovalDecision.Approved) {
      res.status(409).send('CHARGE_ALREADY_DECIDED: This contract charge was already decided.'); return
    }
    if (recovering && !chargeAutoApprovalAllowed(req.agency?.role)) {
      res.status(403).send('Only the owner or manager can approve a rejected contract charge'); return
    }
    if (recovering && note.length < 3) {
      res.status(400).send('CHARGE_RECOVERY_REASON: Approving a rejected charge requires a reason (3 to 1000 characters), recorded in history.'); return
    }
    // Approvals policy, decision 1.4 rethought 2026-12-22 (owner
    // ruling): four-eyes controls employees, not the principal. The
    // Owner (never the platform admin - vendor, not principal) may
    // approve their own charge - in a solo agency there is no second
    // person - and the decision is stamped as owner self-approval.
    // A Manager approving their own charge stays refused (the owner
    // is their second person). Self-reject is allowed for any
    // decider: withdrawing your own mistake needs no second person.
    const selfDecision = isSelfApproval(charge.requestedBy, actor)
    // R7: self-approval is the OWNER's alone (2026-12-22 ruling
    // above). The old check reused chargeAutoApprovalAllowed
    // (owner OR manager - the creation auto-approve rule), so a
    // Manager could approve their own Pending charge here, e.g. a
    // threshold charge that now correctly stays Pending. Manager /
    // counter / platform-admin own charges need a second person;
    // self-reject = withdraw, allowed for any decider.
    if (selfDecision && decision === bookcarsTypes.ApprovalDecision.Approved && !selfDecisionAllowed(req.agency?.role, decision, req.user?.type)) {
      res.status(403).send('You cannot approve your own contract charge - the owner must decide'); return
    }
    if (selfDecision && decision === bookcarsTypes.ApprovalDecision.Approved && !recovering && note.length < 3) {
      res.status(400).send('SELF_APPROVAL_REASON: Approving your own charge requires a reason (3 to 1000 characters), recorded in history.'); return
    }
    const stamped = stampSelfApprovalNote(note, selfDecision && decision === bookcarsTypes.ApprovalDecision.Approved)
    const decisionNote = recovering ? `${CHARGE_RECOVERY_STAMP} ${stamped || note}` : stamped
    // Wave D B21 — conditional decide: two deciders racing used to
    // flip Approved/Rejected last-writer-wins. Only the Pending ->
    // decided transition wins; the loser gets a 409.
    const decided = await ContractCharge.findOneAndUpdate(
      { _id: charge._id, booking: booking._id, supplier: booking.supplier, status: charge.status },
      { $set: { status: decision, decidedBy: actor, decidedAt: new Date(), decisionNote } },
      { new: true },
    )
    if (!decided) {
      res.status(409).send('CHARGE_ALREADY_DECIDED: This contract charge was already decided.'); return
    }
    charge.status = decided.status; charge.decidedBy = decided.decidedBy; charge.decidedAt = decided.decidedAt; charge.decisionNote = decided.decisionNote
    // Mirror the decision onto the queue record (decision 1.6: the
    // Approval record is the single source of truth for the queue).
    try {
      await mirrorApprovalDecision({
        supplier: booking.supplier,
        subjectType: 'contract-charge',
        subject: charge._id.toString(),
        status: charge.status,
        decidedBy: actor,
        reason: decisionNote,
        reasonCode: recovering
          ? 'charge-recovered'
          : selfDecision && decision === bookcarsTypes.ApprovalDecision.Approved ? 'owner-self-approval' : undefined,
        reasonParams: recovering
          ? { note, selfApproved: selfDecision && decision === bookcarsTypes.ApprovalDecision.Approved }
          : selfDecision && decision === bookcarsTypes.ApprovalDecision.Approved ? { note } : undefined,
        recoverRejected: recovering,
      })
    } catch (mirrorErr) {
      logger.error('[contractOperations.decideCharge] approval mirror failed', mirrorErr)
    }
    // Wave 1.6 — an approved charge grows the amount owed: a booking
    // that was Paid/PaidInFull must have its status downgraded, or the
    // "Paid" label would keep claiming the money is in. Best-effort:
    // the decision itself already succeeded.
    if (charge.status === bookcarsTypes.ApprovalDecision.Approved) {
      try {
        await refreshBookingPaymentStatus(booking._id)
      } catch (refreshErr) {
        logger.error('[contractOperations.decideCharge] booking payment status could not be refreshed', refreshErr)
      }
    }
    // R10-C03 - an approved charge reaches the driver by email
    // (shared helper; deduped, best-effort: the decision succeeded).
    if (charge.status === bookcarsTypes.ApprovalDecision.Approved) {
      try {
        await emailChargeApproved(booking, charge)
      } catch (mailErr) {
        logger.error('[contractOperations.decideCharge] charge-approved email failed', mailErr)
      }
    }
    res.json(charge)
  } catch (err) {
 logger.error('[contractOperations.decideCharge]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

/**
 * F4 / W1 #7 — raise / resolve a dispute on a contract charge or
 * inspection (roadmap §3: the dispute path must be explicit).
 *
 * A dispute is a metadata flag on the record under challenge — it never
 * edits the record's evidence fields (an inspection stays immutable in
 * substance; the flag only records that its content is challenged).
 * Raising needs a reason (3–1000, house pattern); resolving needs a
 * resolution of the same length. Raiser/resolver and times are stamped
 * server-side. An open dispute blocks `complete` until resolved
 * (mirroring the pending-charge gate). Re-disputing a resolved record
 * opens a fresh dispute (the previous resolution is replaced, not kept
 * as history — the flag is the current challenge state, not a ledger).
 * A dispute is allowed on a charge of any decision status: it challenges
 * the record's substance, not its decision.
 */
const raiseDispute = async (
  req: Request,
  res: Response,
  kind: 'charge' | 'inspection',
) => {
  try {
    const booking = await chargeScope(req)
    // Wave 2.8 (C6) — no dispute may be raised on a Cancelled/Void contract.
    if (!isLiveBooking(booking)) {
 res.sendStatus(404); return 
}
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    const reason = String(req.body?.reason || '').trim()
    if (reason.length < 3 || reason.length > 1000) {
 res.status(400).send('Invalid dispute: a reason of 3 to 1000 characters is required'); return 
}
    const actor = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    const now = new Date()
    if (kind === 'charge') {
      const charge = await ContractCharge.findOne({ _id: req.params.chargeId, booking: booking._id, supplier: booking.supplier })
      if (!charge) {
 res.sendStatus(404); return 
}
      // A dispute is open only once raised: Mongoose materialises the
      // single-nested `dispute` subdocument as {} on every load, so
      // testing the subdocument itself is always truthy and the first
      // raise 409s. `raisedAt` is the signal — the same definition
      // `complete` already uses (raisedAt exists, resolvedAt does not).
      if (charge.dispute?.raisedAt && !charge.dispute.resolvedAt) {
 res.status(409).send('This charge already has an open dispute'); return 
}
      charge.dispute = { reason, raisedBy: actor, raisedAt: now }
      await charge.save()
      res.status(201).json(charge)
      return
    }
    const inspection = await ContractInspection.findOne({ _id: req.params.inspectionId, booking: booking._id, supplier: booking.supplier })
    if (!inspection) {
 res.sendStatus(404); return 
}
    // Same Mongoose-materialised-subdocument note as the charge raise
    // above: `raisedAt`, not the subdocument, marks an open dispute.
    if (inspection.dispute?.raisedAt && !inspection.dispute.resolvedAt) {
 res.status(409).send('This inspection already has an open dispute'); return 
}
    inspection.dispute = { reason, raisedBy: actor, raisedAt: now }
    await inspection.save()
    res.status(201).json(inspection)
  } catch (err) {
 logger.error(`[contractOperations.dispute-${kind}]`, err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

const resolveDispute = async (
  req: Request,
  res: Response,
  kind: 'charge' | 'inspection',
) => {
  try {
    const booking = await chargeScope(req)
    // Wave 2.8 (C6) — no dispute may be resolved on a Cancelled/Void contract.
    if (!isLiveBooking(booking)) {
 res.sendStatus(404); return 
}
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    const resolution = String(req.body?.resolution || '').trim()
    if (resolution.length < 3 || resolution.length > 1000) {
 res.status(400).send('Invalid dispute resolution: a resolution of 3 to 1000 characters is required'); return 
}
    const actor = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    if (kind === 'charge') {
      const charge = await ContractCharge.findOne({ _id: req.params.chargeId, booking: booking._id, supplier: booking.supplier })
      if (!charge) {
 res.sendStatus(404); return 
}
      // A never-raised dispute is also an empty materialised subdocument,
      // so `!charge.dispute` is never true and resolving one would stamp
      // a resolution onto a dispute that was never raised. `raisedAt` is
      // the open-dispute signal here too.
      if (!charge.dispute?.raisedAt || charge.dispute.resolvedAt) {
 res.status(409).send('This charge has no open dispute to resolve'); return 
}
      charge.dispute.resolvedAt = new Date()
      charge.dispute.resolvedBy = actor
      charge.dispute.resolution = resolution
      await charge.save()
      res.json(charge)
      return
    }
    const inspection = await ContractInspection.findOne({ _id: req.params.inspectionId, booking: booking._id, supplier: booking.supplier })
    if (!inspection) {
 res.sendStatus(404); return 
}
    // Same as the charge resolve above: no `raisedAt` means no open
    // dispute to resolve.
    if (!inspection.dispute?.raisedAt || inspection.dispute.resolvedAt) {
 res.status(409).send('This inspection has no open dispute to resolve'); return 
}
    inspection.dispute.resolvedAt = new Date()
    inspection.dispute.resolvedBy = actor
    inspection.dispute.resolution = resolution
    await inspection.save()
    res.json(inspection)
  } catch (err) {
 logger.error(`[contractOperations.resolve-dispute-${kind}]`, err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const disputeCharge = (req: Request, res: Response) => raiseDispute(req, res, 'charge')
export const resolveChargeDispute = (req: Request, res: Response) => resolveDispute(req, res, 'charge')
export const disputeInspection = (req: Request, res: Response) => raiseDispute(req, res, 'inspection')
export const resolveInspectionDispute = (req: Request, res: Response) => resolveDispute(req, res, 'inspection')

export const createSnapshot = async (req: Request, res: Response) => {
  try {
    const booking = await chargeScope(req)
    // Wave 2.8 (C6) — no snapshot may be created for a Cancelled/Void contract.
    if (!isLiveBooking(booking)) {
 res.sendStatus(404); return 
}
    // GA-PAR-22: no snapshot may be created for a trashed contract.
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    // Wave 2.8 (C18) — a snapshot must not freeze a contract while a
    // dispute is open: the PDF would present challenged content as
    // settled.
    const openChargeDispute = await ContractCharge.exists({ booking: booking._id, supplier: booking.supplier, 'dispute.raisedAt': { $exists: true }, 'dispute.resolvedAt': { $exists: false } })
    const openInspectionDispute = await ContractInspection.exists({ booking: booking._id, supplier: booking.supplier, 'dispute.raisedAt': { $exists: true }, 'dispute.resolvedAt': { $exists: false } })
    if (openChargeDispute || openInspectionDispute) {
 res.status(409).send('An open contract dispute must be resolved before a snapshot can be generated'); return 
}
    // GA-PAR-14: withStamp is an explicit opt-in per generation; anything
    // but a boolean is a 400. Absent means without stamp.
    const rawWithStamp = (req.body as Record<string, unknown> | undefined)?.withStamp
    if (rawWithStamp !== undefined && typeof rawWithStamp !== 'boolean') {
 res.status(400).send('Invalid snapshot request'); return 
}
    const withStamp = rawWithStamp === true
    const inspections = await ContractInspection.find({ booking: booking._id, supplier: booking.supplier }).sort({ occurredAt: 1 }).lean()
    const charges = await ContractCharge.find({ booking: booking._id, supplier: booking.supplier }).lean()
    // F4 / W1 #12 — the snapshot needs one handover AND one return
    // inspection, not any two: two handovers and no return passed the
    // old count check (`inspections.length < 2`).
    const hasHandoverInspection = inspections.some((x) => x.type === bookcarsTypes.InspectionType.Handover)
    const hasReturnInspection = inspections.some((x) => x.type === bookcarsTypes.InspectionType.Return)
    if (!hasHandoverInspection || !hasReturnInspection || (charges.some((x) => x.status === bookcarsTypes.ApprovalDecision.Pending))) {
 res.status(409).send('A handover inspection, a return inspection and all charge decisions are required'); return 
}
    // GA-PAR-14: QR payload is the booking reference plus the agency
    // identifier only (see contractSnapshotPdf) — no URL, no token, no
    // signature material. A failed QR generation degrades to the text
    // line only (logged), never to a failed snapshot.
    const reference = booking.reference || String(booking._id)
    const qrPayload = contractSnapshotQrPayload(reference, String(booking.supplier))
    let qrPng: Buffer | null = null
    try {
      qrPng = await generateContractQrPng(qrPayload)
    } catch (qrErr) {
      logger.error('[contractOperations.createSnapshot] contract QR generation failed', qrErr)
    }
    // GA-PAR-14: the agency stamp is embedded only when requested AND
    // the agency has one on file. A missing stamp degrades to a
    // stamp-less PDF (logged), never to a failed snapshot — the same
    // discipline as the PAR-12 signature embed below. A corrupt stamp
    // file also degrades: it reads fine here, so no flag is set on read
    // success — the renderer attempts the embed and the PDF text line
    // reports the ACTUAL outcome (F1 fix, GA-PAR-14).
    // GA-Q4-1: the agency's CURRENT contract terms (FR + AR) are copied
    // into this snapshot at issue, versioned by their SHA-256 below.
    // A reprint renders these stored terms — never live-edited text.
    // A failed supplier read degrades to no terms (logged), never to a
    // failed snapshot — the same discipline as the stamp/signature
    // embeds around it.
    let termsFr = ''
    let termsAr = ''
    let stampImage: Buffer | null = null
    try {
      const supplier = await User.findById(booking.supplier).select('stampFile contractTermsFr contractTermsAr').lean()
      termsFr = supplier?.contractTermsFr || ''
      termsAr = supplier?.contractTermsAr || ''
      if (withStamp && supplier?.stampFile) {
        try {
          stampImage = await fs.readFile(path.resolve(env.CDN_CONTRACTS, supplier.stampFile))
        } catch (stampErr) {
          logger.error('[contractOperations.createSnapshot] agency stamp embed failed', stampErr)
        }
      }
    } catch (supplierErr) {
      logger.error('[contractOperations.createSnapshot] agency terms/stamp read failed', supplierErr)
    }
    const termsSha256 = contractTermsSha256(termsFr, termsAr)
    const hasTerms = termsFr.trim() !== '' || termsAr.trim() !== ''
    // GA-PAR-12: read the recorded online signature image when one exists
    // at snapshot-creation time. A missing/corrupt file degrades to the
    // timestamp/hash text lines (logged), never to a failed snapshot.
    let signatureImage: Buffer | null = null
    // Wave D — fall back to the handover inspection signature (drawn
    // on the staff signature pad or uploaded) when the client did
    // not sign online, so the contract PDF carries the signature
    // that was captured at handover. Latest handover wins.
    // R16 P3-9 residual — latest handover signature of ANY stored
    // kind: a pre-fix WebP/PDF signature cannot embed via pdf-lib
    // (PNG/JPG only, no WebP decoder bundled), so it must surface as
    // an explicit placeholder note in the PDF, never silently absent.
    // New signature uploads are already restricted to PNG/JPEG.
    const handoverSignatureInspection = [...inspections].reverse()
      .find((x) => x.type === bookcarsTypes.InspectionType.Handover && x.signatureFile)
    const handoverSignatureEmbeddable = !!handoverSignatureInspection?.signatureFile
      && /\.(png|jpe?g)$/i.test(handoverSignatureInspection.signatureFile)
    if (booking.onlineSignature?.file) {
      try {
        signatureImage = await fs.readFile(path.resolve(env.CDN_CONTRACTS, booking.onlineSignature.file))
      } catch (signatureErr) {
        logger.error('[contractOperations.createSnapshot] online signature embed failed', signatureErr)
      }
    }
    // R16 P3-9 — a missing/corrupt online signature file must not
    // block the handover-signature fallback.
    if (!signatureImage && handoverSignatureEmbeddable && handoverSignatureInspection?.signatureFile && safeContractFilename(handoverSignatureInspection.signatureFile)) {
      try {
        signatureImage = await fs.readFile(contractFile(String(booking._id), handoverSignatureInspection.signatureFile))
      } catch (signatureErr) {
        logger.error('[contractOperations.createSnapshot] handover signature embed failed', signatureErr)
      }
    }
    const signaturePlaceholder = !signatureImage && handoverSignatureInspection?.signatureFile
      ? `Client signature: on file (${handoverSignatureInspection.signatureFile}) but this format cannot be embedded in the contract PDF - see the contract attachments.`
      : undefined
    const generatedAt = new Date()
    const bytes = await renderContractSnapshotPdf({
      reference,
      rentalTotal: booking.financialSnapshot?.rentalTotal ?? booking.price,
      delivery: booking.delivery?.requested
        ? { address: booking.delivery.address, phone: booking.delivery.phone, fee: Number(booking.delivery.fee || 0) }
        : undefined,
      collection: booking.returnCollection?.requested
        ? { address: booking.returnCollection.address, phone: booking.returnCollection.phone, fee: Number(booking.returnCollection.fee || 0) }
        : undefined,
      currency: String(booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase(),
      period: {
        plannedFrom: booking.from,
        plannedTo: booking.earlyReturn?.scheduledTo || booking.to,
        actualFrom: [...inspections].reverse().find((x) => x.type === bookcarsTypes.InspectionType.Handover)?.occurredAt,
        actualTo: [...inspections].reverse().find((x) => x.type === bookcarsTypes.InspectionType.Return)?.occurredAt,
      },
      inspections: (inspections as env.ContractInspection[]).map((x) => ({
        type: x.type,
        occurredAt: x.occurredAt,
        odometer: x.odometer,
        fuelLevel: x.fuelLevel,
        condition: x.condition,
        damageNote: x.damageNote,
        damageZones: x.damageZones,
        checklist: x.checklist,
      })),
      charges: (charges as env.ContractCharge[]).map((x) => ({
        type: x.type, amount: x.amount, currency: x.currency, reason: x.reason, status: x.status,
      })),
      onlineSignature: booking.onlineSignature
        ? { signedAt: booking.onlineSignature.signedAt, contentHash: booking.onlineSignature.contentHash }
        : undefined,
      handoverSignature: !signatureImage && handoverSignatureInspection
        ? { signedAt: handoverSignatureInspection.occurredAt }
        : !booking.onlineSignature?.file && handoverSignatureInspection
          ? { signedAt: handoverSignatureInspection.occurredAt }
          : undefined,
      signatureImage,
      signaturePlaceholder,
      stampImage,
      stampRequested: withStamp,
      qrPng,
      qrPayload,
      generatedAt,
      terms: hasTerms ? { fr: termsFr, ar: termsAr } : undefined,
    })
    const hash = crypto.createHash('sha256').update(bytes).digest('hex')
    // Wave 2.8 (C12) — the version is count+1, so two concurrent
    // generations can collide on the unique (booking, version) index:
    // on a duplicate-key error, delete the just-written orphan PDF
    // (best-effort) and retry once with a recomputed version.
    let snapshot: env.ContractSnapshot | undefined
    for (let attempt = 0; attempt < 2 && !snapshot; attempt += 1) {
      const version = (await ContractSnapshot.countDocuments({ booking: booking._id })) + 1
      const filename = `${crypto.randomUUID()}.pdf`
      const pdfPath = path.resolve(env.CDN_CONTRACTS, `snapshot_${booking._id}_${filename}`)
      await fs.writeFile(pdfPath, bytes, { flag: 'wx' })
      try {
        snapshot = await ContractSnapshot.create({ supplier: booking.supplier, booking: booking._id, version, pdfFile: filename, contentHash: hash, generatedAt, withStamp, termsFr, termsAr, termsSha256 })
      } catch (createErr) {
        if ((createErr as { code?: number }).code === 11000 && attempt === 0) {
          await fs.unlink(pdfPath).catch((unlinkErr) => logger.error('[contractOperations.createSnapshot] orphan snapshot PDF could not be removed', unlinkErr))
          continue
        }
        throw createErr
      }
    }
    if (!snapshot) {
 res.status(409).send('The contract snapshot could not be created; please retry'); return 
}
    res.status(201).json(snapshot)
  } catch (err) {
 logger.error('[contractOperations.createSnapshot]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

/**
 * Printable checkpoint contract (FR/AR A4) — available from reservation /
 * handover, unlike the final snapshot which requires the return inspection.
 * Read-only: renders current booking/car/driver/agency data, stores nothing.
 * Missing fields print as blank fill-in lines, never invented.
 */
export const printContract = async (req: Request, res: Response) => {
  try {
    if (mechanicMoneyRefused(req, res)) return
    const booking = await chargeScope(req)
    if (!isLiveBooking(booking) || booking.deletedAt) {
      res.sendStatus(404); return
    }
    const [supplier, driver, car, inspections] = await Promise.all([
      User.findById(booking.supplier).select('fullName companyName phone whatsappNumber email fiscalAddress city ice registreCommerce identifiantFiscal patente stampFile contractTermsFr contractTermsAr printSettings').lean(),
      User.findById(booking.driver).select('fullName phone whatsappNumber email birthDate cinNumber cinExpiry passportNumber passportExpiry licenseNumber licenseExpiry location companyName companyIce').lean(),
      Car.findById(booking.car).select('name make model year licensePlate odometerKm fuelPolicy mileage insuranceProvider insurancePolicyNumber insuranceExpiryDate technicalInspectionExpiryDate insuranceType franchiseAmount franchiseReducedAmount').lean(),
      ContractInspection.find({ booking: booking._id, supplier: booking.supplier }).sort({ occurredAt: 1 }).lean(),
    ])
    const locationName = async (id?: unknown): Promise<string | undefined> => {
      if (!id) return undefined
      try {
        const loc = await Location.findById(id as string).select('values').lean()
        if (!loc?.values?.length) return undefined
        const values = await LocationValue.find({ _id: { $in: loc.values } }).select('language value').lean()
        return (values.find((v) => v.language === 'fr') || values[0])?.value
      } catch { return undefined }
    }
    const [pickupLocation, dropOffLocation] = await Promise.all([locationName(booking.pickupLocation), locationName(booking.dropOffLocation)])
    let additionalDriverName: string | undefined
    const addId = (booking as unknown as { _additionalDriver?: unknown })._additionalDriver
    if (addId) {
      try { additionalDriverName = (await AdditionalDriver.findById(addId as string).select('fullName').lean())?.fullName } catch { additionalDriverName = undefined }
    }
    const handoverList = inspections.filter((x) => x.type === bookcarsTypes.InspectionType.Handover)
    const returnList = inspections.filter((x) => x.type === bookcarsTypes.InspectionType.Return)
    const handover = handoverList.length ? handoverList[handoverList.length - 1] : null
    const returnInsp = returnList.length ? returnList[returnList.length - 1] : null
    const reference = booking.reference || String(booking._id)
    const qrPayload = contractSnapshotQrPayload(reference, String(booking.supplier))
    let qrPng: Buffer | null = null
    try { qrPng = await generateContractQrPng(qrPayload) } catch (e) { logger.error('[contractOperations.printContract] QR failed', e) }
    let stampImage: Buffer | null = null
    if (supplier?.stampFile) {
      try { stampImage = await fs.readFile(path.resolve(env.CDN_CONTRACTS, supplier.stampFile)) } catch (e) { logger.error('[contractOperations.printContract] stamp read failed', e) }
    }
    let signatureImage: Buffer | null = null
    const sigFile = booking.onlineSignature?.file
      || (handover?.signatureFile && /\.(png|jpe?g)$/i.test(handover.signatureFile) && safeContractFilename(handover.signatureFile) ? undefined : undefined)
    if (sigFile) {
      try { signatureImage = await fs.readFile(path.resolve(env.CDN_CONTRACTS, sigFile)) } catch (e) { logger.error('[contractOperations.printContract] signature read failed', e) }
    } else if (handover?.signatureFile && /\.(png|jpe?g)$/i.test(handover.signatureFile) && safeContractFilename(handover.signatureFile)) {
      try { signatureImage = await fs.readFile(contractFile(String(booking._id), handover.signatureFile)) } catch (e) { logger.error('[contractOperations.printContract] handover signature read failed', e) }
    }
    const ins = (booking as unknown as { insurance?: Record<string, unknown> }).insurance || {}
    const bytes = await renderPrintContractPdf({
      reference,
      generatedAt: new Date(),
      status: booking.lifecycle || booking.status,
      agency: {
        name: supplier?.companyName || supplier?.fullName, phone: supplier?.whatsappNumber || supplier?.phone,
        email: supplier?.email, address: supplier?.fiscalAddress, city: supplier?.city,
        ice: supplier?.ice, rc: supplier?.registreCommerce, identifiantFiscal: supplier?.identifiantFiscal, patente: supplier?.patente,
      },
      driver: {
        fullName: driver?.fullName, phone: driver?.whatsappNumber || driver?.phone, email: driver?.email,
        birthDate: driver?.birthDate, cinNumber: driver?.cinNumber, cinExpiry: driver?.cinExpiry,
        passportNumber: driver?.passportNumber, passportExpiry: driver?.passportExpiry,
        licenseNumber: driver?.licenseNumber, licenseExpiry: driver?.licenseExpiry,
        address: driver?.location, companyName: driver?.companyName, companyIce: driver?.companyIce,
      },
      additionalDriverName,
      car: {
        name: car?.name, make: car?.make, model: car?.model, year: car?.year, licensePlate: car?.licensePlate,
        odometerKm: car?.odometerKm, insuranceProvider: car?.insuranceProvider,
        insurancePolicyNumber: car?.insurancePolicyNumber, insuranceExpiryDate: car?.insuranceExpiryDate,
        technicalInspectionExpiryDate: car?.technicalInspectionExpiryDate,
      },
      rental: {
        from: booking.from, to: booking.earlyReturn?.scheduledTo || booking.to, pickupLocation, dropOffLocation,
        rentalTotal: booking.financialSnapshot?.rentalTotal ?? booking.price,
        currency: String(booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase(),
        deliveryAddress: booking.delivery?.requested
          ? `${booking.delivery.address || ''}${booking.delivery.phone ? ` (${booking.delivery.phone})` : ''} - ${Number(booking.delivery.fee || 0)} ${String(booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()}`
          : undefined,
        collectionAddress: booking.returnCollection?.requested
          ? `${booking.returnCollection.address || ''}${booking.returnCollection.phone ? ` (${booking.returnCollection.phone})` : ''} - ${Number(booking.returnCollection.fee || 0)} ${String(booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()}`
          : undefined,
        depositAmount: (ins.depositAmount as number) ?? booking.financialSnapshot?.depositAmount,
        depositMethod: (booking as unknown as { depositMethod?: string }).depositMethod,
        insuranceType: (ins.type as string) || car?.insuranceType,
        franchiseAmount: (ins.franchiseAmount as number) ?? car?.franchiseAmount,
        franchiseReducedAmount: (ins.franchiseReducedAmount as number) ?? car?.franchiseReducedAmount,
        buybackTaken: ins.buybackTaken as string,
        liabilityCap: ins.liabilityCap as number,
        rcOnlyFullLiability: ins.rcOnlyFullLiability as boolean,
      },
      handover: handover ? {
        occurredAt: handover.occurredAt, odometer: handover.odometer, fuelLevel: handover.fuelLevel,
        condition: handover.condition, damageNote: handover.damageNote, damageZones: handover.damageZones, checklist: handover.checklist,
      } : null,
      returnInspection: returnInsp ? {
        occurredAt: returnInsp.occurredAt, odometer: returnInsp.odometer, fuelLevel: returnInsp.fuelLevel,
        condition: returnInsp.condition, damageNote: returnInsp.damageNote, damageZones: returnInsp.damageZones, checklist: returnInsp.checklist,
      } : null,
      signatureImage,
      signedAt: booking.onlineSignature?.signedAt || handover?.occurredAt || null,
      stampImage, qrPng, qrPayload,
      terms: { fr: supplier?.contractTermsFr, ar: supplier?.contractTermsAr },
      printSettings: resolvePrintSettings(supplier?.printSettings),
    })
    res.type('application/pdf')
      .set('Cache-Control', 'private, no-store')
      .set('Content-Disposition', `inline; filename="contrat-${reference}.pdf"`)
      .send(bytes)
  } catch (err) {
    logger.error('[contractOperations.printContract]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const getSnapshotFile = async (req: Request, res: Response) => {
  try {
    if (mechanicMoneyRefused(req, res)) return
    const booking = await chargeScope(req); const filename = String(req.params.filename || '')
    if (!booking || !safeContractFilename(filename)) {
 res.sendStatus(404); return 
}
    const snapshot = await ContractSnapshot.findOne({ booking: booking._id, supplier: booking.supplier, pdfFile: filename })
    if (!snapshot) {
 res.sendStatus(404); return 
}
    res.type('application/pdf').set('Cache-Control', 'private, no-store').sendFile(path.resolve(env.CDN_CONTRACTS, `snapshot_${booking._id}_${filename}`))
  } catch (err) {
 logger.error('[contractOperations.getSnapshotFile]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const listSnapshots = async (req: Request, res: Response) => {
  try {
    const booking = await chargeScope(req)
    if (!booking) {
 res.sendStatus(404); return 
}
    const snapshots = await ContractSnapshot.find({ booking: booking._id, supplier: booking.supplier })
      .sort({ version: 1 })
      .select('version generatedAt withStamp termsSha256 pdfFile')
      .lean()
    res.json(snapshots)
  } catch (err) {
 logger.error('[contractOperations.listSnapshots]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

/**
 * GA-PAR-06 settlement preview: computes PROPOSED charge lines from the
 * handover + return inspections, the agency's AgencyReturnSettings rates
 * and the car's tank capacity. R13-LIFE-01 (D3): the extra-km allowance
 * comes from the car's own mileage (-1 = unlimited, a number = the daily
 * allowance, winning over the agency rate in both directions); the agency
 * rate is only the fallback for a car with no per-car value. Persists nothing. Amounts are rounded to
 * the booking currency's minor unit (the house round2 convention used by
 * charges/invoices). rentalDays is the booking's priced day count:
 * helper.days(from, to) — the same ceil((to-from)/24h) count the price
 * logic uses. An early return floors it at the recorded actualDays
 * (never negative: a return-before-from booking would otherwise price
 * negative days); any other return-before-from range floors at 1 day.
 * Every omitted line kind is reported in `unavailable` (and
 * its alias `omissions`) with a machine-readable reason — never a silent 0.
 */
export const settlementPreview = async (req: Request, res: Response) => {
  try {
    if (mechanicMoneyRefused(req, res)) return
    const booking = await bookingScope(req)
    if (invalidBooking(booking)) {
      res.status(404).send('Contract not found')
      return
    }
    const currency = String(booking!.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const exponent = currencyExponent(currency)
    const roundMoney = (value: number) => toMinorUnits(value, currency) / (10 ** exponent)
    // F-07 follow-up — bookingScope used not to select earlyReturn,
    // and Mongoose hydrates the nested path as a truthy empty
    // subdocument, so a bare truthiness test took the early-return
    // branch with actualDays undefined (Math.max(1, undefined) is
    // NaN, JSON null) for every booking. Only a real recorded
    // actualDays counts; anything else falls back to from/to.
    const earlyReturnDays = booking!.earlyReturn?.actualDays
    const rentalDays = typeof earlyReturnDays === 'number' && Number.isFinite(earlyReturnDays)
      ? Math.max(1, earlyReturnDays)
      : Math.max(1, helper.daysOrZero(booking!.from, booking!.to))
    const [handover, returnInsp, settings, car] = await Promise.all([
      ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Handover }).sort({ occurredAt: -1, createdAt: -1 }),
      ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Return }).sort({ occurredAt: -1, createdAt: -1 }),
      AgencyReturnSettings.findOne({ supplier: booking!.supplier }),
      Car.findById(booking!.car).select('tankCapacityLitres mileage'),
    ])
    const tankCapacityLitres = typeof car?.tankCapacityLitres === 'number' ? car.tankCapacityLitres : null
    const rates = {
      includedKmPerDay: settings?.includedKmPerDay ?? null,
      extraKmPrice: settings?.extraKmPrice ?? null,
      fuelPricePerLitre: settings?.fuelPricePerLitre ?? null,
      washFee: settings?.washFee ?? null,
      defaultDeposit: settings?.defaultDeposit ?? null,
      tankCapacityLitres,
      // R10-C08/C11/C14 — the new return rates (null = not configured).
      lateFeePerHour: settings?.lateFeePerHour ?? null,
      lateFeePerDay: settings?.lateFeePerDay ?? null,
      oneWayFee: settings?.oneWayFee ?? null,
      noShowFeeAmount: settings?.noShowFeeAmount ?? null,
    }
    const lines: bookcarsTypes.SettlementPreviewLine[] = []
    const unavailable: bookcarsTypes.SettlementPreviewOmission[] = []
    const omit = (kind: string, reason: string) => unavailable.push({ kind, reason })
    // R13-LIFE-01 (D3) — the car's own mileage governs the extra-km
    // allowance: -1 is unlimited (what the storefront advertises), a
    // per-car number is a daily allowance that wins over the agency
    // rate in both directions; only a car with no per-car value falls
    // back to the agency's includedKmPerDay. `rates` below keeps
    // reporting the agency's configured rate; the allowance actually
    // applied is in the extra-km line's inputs.
    const carMileage = typeof car?.mileage === 'number' ? car.mileage : null
    const effectiveIncludedKmPerDay = carMileage === -1 ? null : carMileage ?? rates.includedKmPerDay

    // extra km
    if (!handover || !returnInsp) {
      omit('extraKm', !handover ? 'missingHandoverInspection' : 'missingReturnInspection')
      omit('fuel', !handover ? 'missingHandoverInspection' : 'missingReturnInspection')
      omit('wash', !returnInsp ? 'missingReturnInspection' : 'missingReturnInspection')
    } else {
      if (effectiveIncludedKmPerDay === null) {
        omit('extraKm', 'unlimitedIncludedKm')
      } else if (rates.extraKmPrice === null) {
        omit('extraKm', 'missingExtraKmPrice')
      } else if (handover.odometer === undefined || handover.odometer === null || returnInsp.odometer === undefined || returnInsp.odometer === null) {
        omit('extraKm', 'missingOdometer')
      } else {
        const drivenKm = returnInsp.odometer - handover.odometer
        const allowanceKm = effectiveIncludedKmPerDay * rentalDays
        const excessKm = drivenKm - allowanceKm
        if (drivenKm < 0) {
          omit('extraKm', 'invalidOdometer')
        } else if (excessKm <= 0) {
          omit('extraKm', 'withinAllowance')
        } else {
          lines.push({
            kind: bookcarsTypes.ContractChargeType.ExtraKm,
            amount: roundMoney(excessKm * rates.extraKmPrice),
            inputs: { handoverOdometer: handover.odometer, returnOdometer: returnInsp.odometer, drivenKm, includedKmPerDay: effectiveIncludedKmPerDay, rentalDays, allowanceKm, excessKm, extraKmPrice: rates.extraKmPrice, ...(typeof carMileage === 'number' ? { carMileage } : {}) },
          })
        }
      }
      // fuel
      if (tankCapacityLitres === null) {
        omit('fuel', 'missingTankCapacity')
      } else if (rates.fuelPricePerLitre === null) {
        omit('fuel', 'missingFuelPricePerLitre')
      } else if (handover.fuelLevel === undefined || handover.fuelLevel === null || returnInsp.fuelLevel === undefined || returnInsp.fuelLevel === null) {
        omit('fuel', 'missingFuelLevel')
      } else {
        const shortfallPercent = handover.fuelLevel - returnInsp.fuelLevel
        if (shortfallPercent <= 0) {
          omit('fuel', 'noFuelShortfall')
        } else {
          const litres = (shortfallPercent / 100) * tankCapacityLitres
          lines.push({
            kind: bookcarsTypes.ContractChargeType.Fuel,
            amount: roundMoney(litres * rates.fuelPricePerLitre),
            inputs: { handoverFuelLevel: handover.fuelLevel, returnFuelLevel: returnInsp.fuelLevel, shortfallPercent, tankCapacityLitres, litres, fuelPricePerLitre: rates.fuelPricePerLitre },
          })
        }
      }
      // wash
      // F4 / W1 #14 — a missing checklist (or a checklist that does
      // not answer the wash question) is a missing-checklist omission,
      // not evidence the car was washed: `washed` unknown must never
      // read as `washedAtReturn`.
      const washedAtReturn = returnInsp.checklist?.washed
      if (washedAtReturn === undefined) {
        omit('wash', 'missingChecklist')
      } else if (washedAtReturn !== false) {
        omit('wash', 'washedAtReturn')
      } else if (rates.washFee === null || rates.washFee <= 0) {
        omit('wash', 'missingWashFee')
      } else {
        lines.push({
          kind: bookcarsTypes.ContractChargeType.Wash,
          amount: roundMoney(rates.washFee),
          inputs: { washed: 0, washFee: rates.washFee },
        })
      }
    }

    // F4 / W1 #7 — late return: the return inspection's occurredAt
    // vs the scheduled `to`. R10-C08 — the fee IS computed now,
    // from the configured late rate (per-day preferred, else
    // per-hour); with no rate set the line is omitted, never an
    // invented number.
    const lateReturn = returnInsp && returnInsp.occurredAt && new Date(returnInsp.occurredAt).getTime() > new Date(booking!.to).getTime()
      ? {
        returnedAt: new Date(returnInsp.occurredAt),
        dueAt: new Date(booking!.to),
        lateHours: bookcarsHelper.hours(booking!.to, returnInsp.occurredAt),
      }
      : undefined
    // R10-C08 — the late fee from the configured rate: per-day
    // preferred (ceil(lateHours / 24) days), else per-hour
    // (ceil(lateHours) hours). Neither rate set means an
    // omission, not a zero.
    if (lateReturn) {
      if (rates.lateFeePerDay !== null && rates.lateFeePerDay > 0) {
        const lateDays = Math.ceil(lateReturn.lateHours / 24)
        lines.push({
          kind: bookcarsTypes.ContractChargeType.Fee,
          amount: roundMoney(lateDays * rates.lateFeePerDay),
          inputs: { lateHours: lateReturn.lateHours, lateDays, lateFeePerDay: rates.lateFeePerDay },
        })
      } else if (rates.lateFeePerHour !== null && rates.lateFeePerHour > 0) {
        const lateHoursBilled = Math.ceil(lateReturn.lateHours)
        lines.push({
          kind: bookcarsTypes.ContractChargeType.Fee,
          amount: roundMoney(lateHoursBilled * rates.lateFeePerHour),
          inputs: { lateHours: lateReturn.lateHours, lateHoursBilled, lateFeePerHour: rates.lateFeePerHour },
        })
      } else {
        omit('lateFee', 'missingLateFeeRate')
      }
    }
    // R10-C11 — one-way: the checkout already charged the fee
    // into the rental total when booking.oneWayFee > 0
    // (informational only here — never a second chargeable
    // line); otherwise a different drop-off from pickup with a
    // configured rate proposes the fee.
    const pickupLocationId = booking!.pickupLocation?.toString()
    const dropOffLocationId = booking!.dropOffLocation?.toString()
    const isOneWay = !!pickupLocationId && !!dropOffLocationId && pickupLocationId !== dropOffLocationId
    let previewOneWay: { amount: number, alreadyCharged: boolean } | undefined
    if (Number(booking!.oneWayFee || 0) > 0) {
      previewOneWay = { amount: roundMoney(Number(booking!.oneWayFee)), alreadyCharged: true }
    } else if (isOneWay) {
      if (rates.oneWayFee !== null && rates.oneWayFee > 0) {
        lines.push({
          kind: bookcarsTypes.ContractChargeType.Fee,
          amount: roundMoney(rates.oneWayFee),
          inputs: { oneWayFee: rates.oneWayFee },
        })
      } else {
        omit('oneWayFee', 'missingOneWayFeeRate')
      }
    }
    const preview: bookcarsTypes.SettlementPreview = {
      booking: String(booking!._id),
      currency,
      rentalDays,
      rates,
      lines,
      unavailable,
      omissions: unavailable,
      // R10-C07 — no return-rates document at all: the settlement
      // screen warns the owner with a path to Settings.
      returnRatesNotConfigured: !settings,
      ...(lateReturn ? { lateReturn } : {}),
      ...(previewOneWay ? { oneWayFee: previewOneWay } : {}),
    }
    res.json(preview)
  } catch (err) {
    logger.error('[contractOperations.settlementPreview]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

/**
 * Wave 2.4 — post the deposit settlement as ledger movements when a
 * booking completes. Validation is against what is actually posted,
 * never against policy bounds (Q13 governs what the deposit SHOULD be
 * at booking time, not settlement arithmetic):
 * - held must equal the posted deposit total (minor units);
 * - kept must equal the sum of approved, unsettled charges (or zero);
 * - kept + returned must equal held (checked by the caller).
 * The returned leg reverses whole deposit payments (provider refund
 * included for card) and posts a Posted Debit for a partial remainder
 * — except a partial remainder on a provider-sourced (Stripe/PayPal)
 * deposit, which this release cannot refund partially (409). The kept
 * leg posts one Charge credit per approved unsettled charge: a
 * reclassification of money already in the drawer, so it never creates
 * a session movement. Cash returns need an open Cash session, wire
 * returns an open Bank session (409 otherwise). Idempotency keys make
 * a retried completion safe. Throws Errors whose message starts with
 * `DEPOSIT_SETTLEMENT_` (mapped to 409 by complete()) or LedgerError.
 */
const postDepositSettlement = async (
  booking: env.Booking,
  heldAmount: number,
  keptAmount: number,
  returnedAmount: number,
  currency: string,
  actor: mongoose.Types.ObjectId | undefined,
  session?: mongoose.ClientSession,
): Promise<{ returnedPaymentIds: string[], keptPaymentIds: string[] }> => {
  const exponent = currencyExponent(currency)
  const toMinor = (value: number) => toMinorUnits(value, currency)
  const heldPosted = await getRecordedPurposeTotal(booking._id, bookcarsTypes.RentalPaymentPurpose.Deposit, session)
  if (toMinor(heldAmount) !== toMinor(heldPosted)) {
    throw new Error(`DEPOSIT_SETTLEMENT_HELD_MISMATCH: The settlement held amount (${heldAmount} ${currency}) does not match the posted deposit total (${heldPosted} ${currency}). Reconcile the deposit payments first.`)
  }
  // R6-03 - the walk must compare like with like: heldPosted is the
  // SIGNED net (ledger.ts getRecordedPurposeTotal counts Posted debits
  // negative), so the walk must include them too. A manual Posted
  // deposit debit (e.g. correcting a double-collected deposit) used to
  // make walkSum (gross credits) differ from heldPosted (net) by the
  // debit forever, bricking completion with UNRECONCILED. The return
  // legs below still walk credits only - a debit is money already
  // returned, never something to return again.
  // R8-05 — the walk reads the same posted predicate as heldPosted
  // (see postedStatus.ts): a legacy null-status deposit row used to be
  // counted in heldPosted but missed here, so walkSum never matched
  // and complete() was bricked forever.
  const depositMovementsQuery = RentalPayment.find({
    booking: booking._id,
    purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    $or: postedStatusOr,
  }).sort({ date: 1, _id: 1 })
  if (session) {
    depositMovementsQuery.session(session)
  }
  const depositMovements = await depositMovementsQuery
  const depositCredits = depositMovements.filter((payment) => payment.direction !== bookcarsTypes.RentalPaymentDirection.Debit)
  const walkSum = depositMovements.reduce((sum, payment) => sum + (payment.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -1 : 1) * Number(payment.amount || 0), 0)
  if (toMinor(walkSum) !== toMinor(heldPosted)) {
    throw new Error(`DEPOSIT_SETTLEMENT_UNRECONCILED: The posted deposit total (${heldPosted} ${currency}) cannot be walked back to individual payments (${walkSum} ${currency}); the deposit ledger has unreconciled entries. Reconcile the deposit payments first.`)
  }
  const unsettledChargesQuery = ContractCharge.find({
    booking: booking._id,
    supplier: booking.supplier,
    status: bookcarsTypes.ApprovalDecision.Approved,
    $or: [{ settledAt: { $exists: false } }, { settledAt: null }],
  }).sort({ createdAt: 1, _id: 1 })
  if (session) {
    unsettledChargesQuery.session(session)
  }
  const unsettledCharges = await unsettledChargesQuery
  const approvedTotal = unsettledCharges.reduce((sum, charge) => sum + Number(charge.amount || 0), 0)
  // P0 2026-12-18 — net before keeping deposit: charges already paid
  // with new money (ChargeCash) or covered by a rent overpayment are
  // NOT kept again from the deposit. kept = approved unsettled
  // - chargeCash - rent overpay offset (existing Charge credits are
  // allocated below and count toward kept).
  const receivableForNetting = await getContractReceivable(booking)
  // Reservation core 2026-12-23: kept is capped at the deposit held -
  // the agency cannot keep more than it holds. Approved charges above
  // the deposit are collect-more (recorded payment before complete,
  // or a recorded receivable via closeWithBalance), never a kept
  // amount above held that made kept+returned=held impossible.
  const moneyModel = computeReservationMoney({
    actualRent: receivableForNetting.rentalTotalInclVat,
    approvedCharges: approvedTotal,
    paidRent: receivableForNetting.postedPayments,
    chargeCashPaid: receivableForNetting.chargeCash,
    depositHeld: heldPosted,
  })
  const expectedKept = moneyModel.keptFromDeposit
  if (toMinor(keptAmount) !== toMinor(expectedKept)) {
    throw new Error(`DEPOSIT_SETTLEMENT_KEPT_MISMATCH: The settlement kept amount (${keptAmount} ${currency}) does not match the amount to keep from the deposit (${expectedKept} ${currency} = min(deposit held ${heldPosted}, approved ${approvedTotal} - charge cash paid ${receivableForNetting.chargeCash} - rent overpayment offset ${moneyModel.rentOverpayOffset})). The rest of the deposit is returned; anything still owed beyond the deposit (${moneyModel.collectMore} ${currency}) is collected from the client or recorded as a receivable.`)
  }
  // Wave D B23 — staff may already have settled part/all of these
  // charges with manual Charge credits (the payment-dialog path).
  // Posting a second credit per charge here double-settled (or hit
  // the Charge cap and bricked completion). Existing posted Charge
  // net is allocated oldest-first below; only the uncovered
  // remainder posts. Excess credits are a books error, named.
  const existingChargeNet = await getRecordedPurposeTotal(booking._id, bookcarsTypes.RentalPaymentPurpose.Charge, session)
  if (toMinor(existingChargeNet) > toMinor(expectedKept) && unsettledCharges.length > 0) {
    throw new Error(`DEPOSIT_SETTLEMENT_CHARGE_CREDIT_EXCESS: Posted charge credits (${existingChargeNet} ${currency}) exceed the amount still to keep from the deposit (${expectedKept} ${currency}). Reverse the excess charge credit first.`)
  }
  let existingChargeRemainingMinor = Math.max(0, toMinor(existingChargeNet))

  // Plan the return leg before posting anything: which payments are
  // reversed whole, which one carries a partial remainder, and which
  // sessions the return needs. Amounts are walked in minor units so
  // the split is exact.
  type ReturnLeg = { payment: env.RentalPayment, whole: boolean, amount: number }
  const legs: ReturnLeg[] = []
  let remainingMinor = toMinor(returnedAmount)
  for (const payment of depositCredits) {
    if (remainingMinor <= 0) {
      break
    }
    const amountMinor = toMinor(Number(payment.amount || 0))
    if (amountMinor <= 0) {
      continue
    }
    if (remainingMinor >= amountMinor) {
      legs.push({ payment, whole: true, amount: Number(payment.amount || 0) })
      remainingMinor -= amountMinor
    } else {
      legs.push({ payment, whole: false, amount: remainingMinor / (10 ** exponent) })
      remainingMinor = 0
    }
  }
  if (remainingMinor !== 0) {
    throw new Error(`DEPOSIT_SETTLEMENT_RETURN_SHORTFALL: The returned amount (${returnedAmount} ${currency}) exceeds the posted deposits that can be returned.`)
  }
  const partialLeg = legs.find((leg) => !leg.whole)
  // R13-PAY-01 — a partial card leg no longer bricks completion: it
  // reverses through the provider in the posting loop below (the
  // DEPOSIT_SETTLEMENT_PARTIAL_CARD throw stood here).
  // A cash return needs an open Cash session to hand the money back
  // through, a wire return an open Bank session (design §5.3 refusal
  // case — the same rule as the cancel refund).
  const touchedMethods = [...new Set(legs.map((leg) => leg.payment.method))]
  for (const method of touchedMethods) {
    if (method !== bookcarsTypes.RentalPaymentMethod.Cash && method !== bookcarsTypes.RentalPaymentMethod.BankTransfer) {
      continue
    }
    const account = method === bookcarsTypes.RentalPaymentMethod.Cash ? bookcarsTypes.CashAccountType.Cash : bookcarsTypes.CashAccountType.Bank
    // GA #9 slice 3 - the return needs THIS booking branch's drawer
    // (or legacy), not any branch's open session.
    const openSession = await findOpenCashSession({
      supplier: booking.supplier, account, bookingId: booking._id, dbSession: session || undefined,
    })
    if (!openSession) {
      throw new Error(method === bookcarsTypes.RentalPaymentMethod.Cash
        ? 'DEPOSIT_SETTLEMENT_NO_CASH_SESSION: The settlement returns cash, but no cash session is open. Open a cash session first, then complete.'
        : 'DEPOSIT_SETTLEMENT_NO_BANK_SESSION: The settlement returns a wire transfer, but no bank session is open. Open a bank session first, then complete.')
    }
  }

  const returnedPaymentIds: string[] = []
  const keptPaymentIds: string[] = []
  const now = new Date()
  const bookingId = booking._id.toString()
  // Whole reversals first (the provider refund, where one applies, is
  // part of the reversal), then the partial remainder: a provider
  // reversal for a card leg (R13-PAY-01), the manual debit for a
  // cash/wire leg. The debit validates against the recorded deposit
  // total, which the reversals have just lowered — posting in this
  // order always fits.
  for (const leg of legs) {
    if (leg.whole) {
      const reversal = await reverseRentalPayment({
        paymentId: leg.payment._id,
        actorId: actor,
        idempotencyKey: `deposit-settlement-return-${bookingId}-${leg.payment._id.toString()}`,
        date: now,
        note: `deposit-return:${leg.payment._id.toString()}`,
        session,
      })
      returnedPaymentIds.push(reversal._id.toString())
    }
  }
  if (partialLeg) {
    // R13-PAY-01 — a partial card leg reverses through the provider
    // (ledger R11-N01 semantics: the original leg's amount shrinks by
    // the refunded part, the remainder stays Posted, the reversal row
    // carries reversedFrom + prorated settledAmount). The cancel flow
    // already does exactly this for the D2 straddle
    // (bookingController.ts:4438-4450). A provider refusal throws
    // LedgerError REFUND_FAILED, which complete() maps to 409.
    if (partialLeg.payment.source === bookcarsTypes.RentalPaymentSource.Stripe
      || partialLeg.payment.source === bookcarsTypes.RentalPaymentSource.PayPal) {
      const reversal = await reverseRentalPayment({
        paymentId: partialLeg.payment._id,
        actorId: actor,
        amount: partialLeg.amount,
        idempotencyKey: `deposit-settlement-return-partial-${bookingId}-${partialLeg.payment._id.toString()}`,
        date: now,
        note: `deposit-return-partial:${partialLeg.payment._id.toString()}`,
        session,
      })
      returnedPaymentIds.push(reversal._id.toString())
    } else {
      const debit = await postRentalPayment({
        bookingId: booking._id,
        supplierId: booking.supplier,
        date: now,
        amount: partialLeg.amount,
        currency,
        method: partialLeg.payment.method,
        purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
        direction: bookcarsTypes.RentalPaymentDirection.Debit,
        source: bookcarsTypes.RentalPaymentSource.Manual,
        status: bookcarsTypes.RentalPaymentStatus.Posted,
        idempotencyKey: `deposit-settlement-return-partial-${bookingId}-${partialLeg.payment._id.toString()}`,
        actorId: actor,
        note: `deposit-return-partial:${partialLeg.payment._id.toString()}`,
        session,
      })
      returnedPaymentIds.push(debit._id.toString())
    }
  }
  // Kept leg: one Charge credit per approved unsettled charge, in the
  // method of the first posted deposit (the drawer the money sits in).
  // Charge credits never create a session movement (the ledger link
  // functions return early for purpose Charge).
  const keptMethod = depositCredits[0]?.method || bookcarsTypes.RentalPaymentMethod.Cash
  // New Charge credits to post = kept - already-kept; the rest of each
  // charge is covered by chargeCash / rent overpay (netted above).
  let keptToPostMinor = Math.max(0, toMinor(keptAmount) - Math.max(0, toMinor(existingChargeNet)))
  // Total cover for approved charges = kept-from-deposit + charge
  // cash + rent overpayment offset, allocated oldest-first. A charge
  // only partly covered (damage above the deposit) is NOT stamped
  // settled: the remainder stays a truthful receivable.
  let coverRemainingMinor = toMinor(keptAmount)
    + toMinor(receivableForNetting.chargeCash) + toMinor(moneyModel.rentOverpayOffset)
  for (const charge of unsettledCharges) {
    const chargeMinor = toMinor(Number(charge.amount || 0))
    const fullyCovered = coverRemainingMinor >= chargeMinor
    coverRemainingMinor = Math.max(0, coverRemainingMinor - chargeMinor)
    const coveredMinor = Math.min(chargeMinor, existingChargeRemainingMinor)
    existingChargeRemainingMinor -= coveredMinor
    const postMinor = Math.min(Math.max(0, chargeMinor - coveredMinor), keptToPostMinor)
    keptToPostMinor -= postMinor
    if (postMinor <= 0) {
      // Already settled by a manual Charge credit: stamp only when
      // the whole charge is covered, never on a partial keep.
      if (fullyCovered) {
        charge.settledAt = now
        if (session) {
          await charge.save({ session })
        } else {
          await charge.save()
        }
      }
      continue
    }
    const credit = await postRentalPayment({
      bookingId: booking._id,
      supplierId: booking.supplier,
      date: now,
      amount: postMinor / (10 ** exponent),
      currency,
      method: keptMethod,
      purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
      idempotencyKey: `deposit-settlement-charge-${bookingId}-${charge._id.toString()}`,
      actorId: actor,
      note: `deposit-kept:${charge._id.toString()}`,
      session,
    })
    keptPaymentIds.push(credit._id.toString())
    if (fullyCovered) {
      charge.settledAt = now
    }
    if (session) {
      await charge.save({ session })
    } else {
      await charge.save()
    }
  }
  return { returnedPaymentIds, keptPaymentIds }
}

export const complete = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    if (invalidBooking(booking)) {
 res.status(404).send('Contract not found'); return 
}
    // GA-PAR-22: a trashed contract cannot be completed.
    if (booking!.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return 
}
    if ((booking!.lifecycle || bookcarsTypes.ContractLifecycle.Draft) !== bookcarsTypes.ContractLifecycle.ReturnReview) {
 res.status(409).send('Contract must be in return review before completion'); return 
}
    // Damage devis with the deposit held (18 Dec rulings): completion
    // settles/returns the deposit, so it must not run while a damage
    // hold is undecided - the deposit could be returned in full with
    // the damage unpaid. Owner/Manager/Accountant settles or releases
    // the damage hold on the booking first (flag only, no money), then
    // completion moves the money exactly once.
    if ((booking as { damage?: { depositHoldStatus?: string } }).damage?.depositHoldStatus === 'held') {
 res.status(409).send('DAMAGE_HELD: A damage devis is recorded and the deposit is held. Settle or release the damage hold on the booking before completing the contract.'); return 
}
    const pendingCharges = await ContractCharge.exists({ booking: booking!._id, supplier: booking!.supplier, status: bookcarsTypes.ApprovalDecision.Pending })
    if (pendingCharges) {
 res.status(409).send('All contract charge decisions are required before completion'); return 
}
    // F4 / W1 #7 — an open dispute blocks completion exactly like a
    // pending charge decision: the record under dispute must be
    // resolved first. A dispute is open while it has no resolution
    // stamp; deciding the charge underneath does not resolve it.
    const openChargeDispute = await ContractCharge.exists({ booking: booking!._id, supplier: booking!.supplier, 'dispute.raisedAt': { $exists: true }, 'dispute.resolvedAt': { $exists: false } })
    const openInspectionDispute = await ContractInspection.exists({ booking: booking!._id, supplier: booking!.supplier, 'dispute.raisedAt': { $exists: true }, 'dispute.resolvedAt': { $exists: false } })
    if (openChargeDispute || openInspectionDispute) {
 res.status(409).send('Unresolved contract disputes must be resolved before completion'); return 
}
    const snapshot = await ContractSnapshot.findOne({ booking: booking!._id, supplier: booking!.supplier }).sort({ version: -1 })
    if (!snapshot) {
 res.status(409).send('A contract PDF snapshot is required before completion'); return 
}
    // GA-PAR-11: an amendment re-prices the booking and bumps its
    // financial snapshot, so a contract PDF snapshot generated BEFORE
    // the latest amendment is stale (its text carries the old rental
    // total). Completion then demands a fresh snapshot — createSnapshot
    // versions by document count, so the fresh one is version n+1 and
    // is accepted here. Bookings without amendments are unaffected.
    const amendmentHistory = booking!.amendmentHistory || []
    if (amendmentHistory.length > 0) {
      const lastAmendmentAt = amendmentHistory.reduce<Date | null>((latest, row) => {
        const at = row.at ? new Date(row.at) : null
        return at && (!latest || at > latest) ? at : latest
      }, null)
      if (lastAmendmentAt && (!snapshot.generatedAt || new Date(snapshot.generatedAt) < lastAmendmentAt)) {
 res.status(409).send('A new contract PDF snapshot is required after the latest contract amendment'); return 
}
    }
    // Wave 2.8 (C5) — a snapshot is stale vs charge decisions too: a
    // charge created or decided after the snapshot was generated is not
    // in the PDF. Completion demands a fresh snapshot.
    // Rejected charges are excluded from money and PDF: they never block completion or force a snapshot regen.
    const chargesForFreshness = await ContractCharge.find({ booking: booking!._id, supplier: booking!.supplier, status: bookcarsTypes.ApprovalDecision.Approved }).select('createdAt decidedAt').lean() as unknown as Array<{ createdAt?: Date, decidedAt?: Date }>
    let latestChargeAt: Date | null = null
    for (const charge of chargesForFreshness) {
      for (const at of [charge.createdAt, charge.decidedAt]) {
        if (at && (!latestChargeAt || new Date(at) > latestChargeAt)) {
          latestChargeAt = new Date(at)
        }
      }
    }
    if (latestChargeAt && (!snapshot.generatedAt || new Date(snapshot.generatedAt) < latestChargeAt)) {
 res.status(409).send('A new contract PDF snapshot is required after the latest contract charge decision'); return 
}
    // Wave 2.8 (C9) — completion does not require a return odometer:
    // when the agency prices extra km (extraKmPrice + includedKmPerDay
    // set), fuel (fuelPricePerLitre set + tank capacity known) or wash
    // (washFee > 0), the return inspection must carry the reading the
    // charge needs — otherwise the settlement cannot be priced and the
    // deposit cannot be settled honestly. Conditions mirror the
    // settlement preview exactly.
    const [handoverInsp, returnInsp, returnSettings, carForComplete] = await Promise.all([
      ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Handover }).sort({ occurredAt: -1, createdAt: -1 }),
      ContractInspection.findOne({ booking: booking!._id, supplier: booking!.supplier, type: bookcarsTypes.InspectionType.Return }).sort({ occurredAt: -1, createdAt: -1 }),
      AgencyReturnSettings.findOne({ supplier: booking!.supplier }),
      Car.findById(booking!.car).select('tankCapacityLitres mileage'),
    ])
    // Next pass - the return odometer is required to complete, always:
    // the reading is the arrival record (it keeps the maintenance chain
    // true and is the basis of the extra-km settlement). The C9 gates
    // below stay for fuel and wash. A return inspection recorded after
    // this change always carries an odometer (validateInspectionFields);
    // a legacy ReturnReview booking without one needs its return
    // inspection re-recorded before completion.
    if (returnInsp?.odometer === undefined || returnInsp?.odometer === null) {
      res.status(409).send('The return inspection is missing the odometer reading'); return
    }
    // R4-05 — the extra-km-specific odometer gate that stood here was
    // dead: the unconditional odometer check above returns 409 whenever
    // the reading is missing, so this branch could never fire. Deleted;
    // the extra-km pricing itself still uses the (now guaranteed)
    // reading below.
    if (returnSettings?.fuelPricePerLitre !== null && returnSettings?.fuelPricePerLitre !== undefined
      && typeof carForComplete?.tankCapacityLitres === 'number'
      && (returnInsp?.fuelLevel === undefined || returnInsp?.fuelLevel === null)) {
 res.status(409).send('The return inspection is missing the fuel level required to price the fuel shortfall'); return 
}
    if (returnSettings?.washFee !== null && returnSettings?.washFee !== undefined && returnSettings.washFee > 0
      && returnInsp?.checklist?.washed === undefined) {
 res.status(409).send('The return inspection is missing the wash answer required to price the wash fee'); return 
}
    // Inspection proof mode (23 Dec 2026): completion respects the
    // effective mode on BOTH legs - photos+video, video only, photos
    // only, or none with its reason on record. The legacy default
    // (nothing ever set) keeps the photo-per-leg rule the inspections
    // were recorded under.
    const proofState = resolveInspectionProof({ contract: booking!.inspectionProof, agency: returnSettings })
    const allInspections = await ContractInspection.find({ booking: booking!._id, supplier: booking!.supplier }).lean()
    const proofCheck = completeProofCheck(proofState, allInspections)
    if (!proofCheck.ok) {
      const leg = proofCheck.leg === bookcarsTypes.InspectionType.Handover ? 'handover' : 'return'
      const what = proofCheck.reason === 'VIDEO_REQUIRED'
        ? `a video for the ${leg} inspection`
        : proofCheck.reason === 'NONE_REASON_REQUIRED'
          ? 'a recorded reason for inspection proof mode none'
          : `a photo for the ${leg} inspection`
      res.status(409).send(`Inspection proof incomplete: ${what} is required before completion (proof mode ${proofState.mode})`); return
    }
    // GA-PAR-06 deposit settlement (coordinator decision 5 / N4): an
    // optional, explicit operator-confirmed record on the Booking only.
    // It creates NO RentalPayment, adds no ledger purpose, and does not
    // change getContractReceivable output (deposit stays reported
    // separately, never netted). R8-31 — held defaults to the posted
    // deposit net (getRecordedPurposeTotal, Deposit), not the
    // snapshot: after a partial deposit refund the snapshot figure is
    // stale and the default was refused HELD_MISMATCH until the
    // operator typed the net figure. The mismatch message in
    // postDepositSettlement already names the net figure.
    const rawSettlement = (req.body as Record<string, unknown> | undefined)?.depositSettlement
    let settlementInput: { heldAmount: number, keptAmount: number, returnedAmount: number, method?: string, note?: string } | undefined
    if (rawSettlement !== undefined && rawSettlement !== null) {
      if (typeof rawSettlement !== 'object' || Array.isArray(rawSettlement)) {
        res.status(400).send('Invalid deposit settlement')
        return
      }
      const ds = rawSettlement as Record<string, unknown>
      const currency = String(booking!.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
      const heldAmount = ds.heldAmount === undefined || ds.heldAmount === null
        ? await getRecordedPurposeTotal(booking!._id, bookcarsTypes.RentalPaymentPurpose.Deposit)
        : Number(ds.heldAmount)
      const keptAmount = ds.keptAmount === undefined || ds.keptAmount === null ? Number.NaN : Number(ds.keptAmount)
      const returnedAmount = ds.returnedAmount === undefined || ds.returnedAmount === null ? Number.NaN : Number(ds.returnedAmount)
      const method = ds.method === undefined || ds.method === null ? undefined : String(ds.method).trim()
      const note = ds.note === undefined || ds.note === null ? undefined : String(ds.note).trim()
      if (!Number.isFinite(heldAmount) || !Number.isFinite(keptAmount) || !Number.isFinite(returnedAmount)
        || heldAmount < 0 || keptAmount < 0 || returnedAmount < 0
        || exceedsMoneyCeiling(heldAmount, currency) || exceedsMoneyCeiling(keptAmount, currency) || exceedsMoneyCeiling(returnedAmount, currency)
        || (method !== undefined && method.length > 100)
        || (note !== undefined && note.length > 1000)
        || toMinorUnits(keptAmount, currency) + toMinorUnits(returnedAmount, currency) !== toMinorUnits(heldAmount, currency)) {
        res.status(400).send('Invalid deposit settlement: keptAmount + returnedAmount must equal heldAmount')
        return
      }
      // Wave 2.4 — the record is kept in a local until the postings
      // below succeed; it is stamped onto the booking (with the posted
      // payment ids) only as part of the completion save.
      settlementInput = {
        heldAmount,
        keptAmount,
        returnedAmount,
        method: method || undefined,
        note: note || undefined,
      }
    }
    // R13-LIFE-07 — explicit deposit disposition: when the deposit
    // was collected and no settlement is supplied, the operator may
    // still complete — but only by recording what happened to the
    // deposit: returned outside the system (money moved in the
    // provider dashboard / cash, outside the ledger) or waived (the
    // agency keeps the posted deposit, with a recorded reason). The
    // disposition is recorded next to the settlement, never silently
    // defaulted. It cannot ride with a settlement (one terminal
    // record or the other), and it does not satisfy the
    // never-collected case below (nothing was collected to dispose).
    const rawDisposition = (req.body as Record<string, unknown> | undefined)?.depositDisposition
    let dispositionInput: { kind: 'returned-outside-system' | 'waived', reason: string, amount?: number } | undefined
    if (rawDisposition !== undefined && rawDisposition !== null) {
      if (typeof rawDisposition !== 'object' || Array.isArray(rawDisposition)) {
        res.status(400).send('Invalid deposit disposition')
        return
      }
      const dd = rawDisposition as Record<string, unknown>
      const kind = dd.kind
      const dispositionReason = typeof dd.reason === 'string' ? dd.reason.trim() : ''
      const dispositionAmount = dd.amount === undefined || dd.amount === null ? undefined : Number(dd.amount)
      if ((kind !== 'returned-outside-system' && kind !== 'waived')
        || dispositionReason.length < 3 || dispositionReason.length > 1000
        || (dispositionAmount !== undefined && (!Number.isFinite(dispositionAmount) || dispositionAmount < 0 || exceedsMoneyCeiling(dispositionAmount)))) {
        res.status(400).send('Invalid deposit disposition: kind must be returned-outside-system or waived, with a reason of 3 to 1000 characters')
        return
      }
      if (settlementInput) {
        res.status(400).send('DEPOSIT_DISPOSITION_CONFLICT: A deposit settlement was supplied; a disposition is only for completing without a settlement.')
        return
      }
      dispositionInput = { kind: kind as 'returned-outside-system' | 'waived', reason: dispositionReason, amount: dispositionAmount }
    }
    // Wave 2 remainder — 2.2 (C3): the balance gate at completion.
    // No Q14 exception here — rent is due at return. The kept leg of
    // a deposit settlement settles approved unsettled charges, so it
    // comes off the outstanding balance (postDepositSettlement
    // enforces kept == approved unsettled charges). A deposit that
    // was never collected with no settlement to return/keep it also
    // blocks. When a balance remains, the operator may still close
    // the contract — but only with an explicit reason (1–1000 chars)
    // recorded on the booking as closeWithBalance; the balance stays
    // owed (the receivable does not change).
    const receivableBefore = await getContractReceivable(booking!)
    const currency = String(booking!.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const depositCollected = toMinorUnits(receivableBefore.depositPayments, currency) >= toMinorUnits(receivableBefore.refundableDeposit, currency)
    if (!depositCollected && !settlementInput) {
      res.status(409).send(`DEPOSIT_NOT_COLLECTED: Deposit was never collected and no deposit settlement was supplied. Deposit due: ${receivableBefore.refundableDeposit} ${currency}; collected: ${receivableBefore.depositPayments} ${currency}.`)
      return
    }
    // R13-LIFE-07 — a collected deposit with no settlement and no
    // disposition blocks completion: the deposit would otherwise
    // complete with no return/keep record anywhere. The disposition
    // covers the posted deposit total (a supplied amount must equal
    // it, the same kept+returned=held arithmetic the settlement
    // enforces — a waived deposit keeps the whole posted total).
    const zeroDeposit = toMinorUnits(receivableBefore.refundableDeposit, currency) === 0 && toMinorUnits(receivableBefore.depositPayments, currency) === 0
    if (!zeroDeposit && depositCollected && !settlementInput && !dispositionInput) {
      res.status(409).send(`DEPOSIT_SETTLEMENT_REQUIRED: The deposit was collected (${receivableBefore.depositPayments} ${currency}) and no deposit settlement was supplied. Settle the deposit, or record an explicit disposition (depositDisposition: returned-outside-system or waived, with a reason of 3 to 1000 characters).`)
      return
    }
    if (dispositionInput) {
      const postedDepositTotal = Number(receivableBefore.depositPayments.toFixed(2))
      if (dispositionInput.amount !== undefined && Number(dispositionInput.amount.toFixed(2)) !== postedDepositTotal) {
        res.status(409).send(`DEPOSIT_DISPOSITION_AMOUNT_MISMATCH: The disposition amount (${dispositionInput.amount} ${currency}) does not match the posted deposit total (${postedDepositTotal} ${currency}). A disposition covers the whole posted deposit.`)
        return
      }
      dispositionInput.amount = postedDepositTotal
    }
    // R13-LIFE-11 - the settlement preview's late-fee line is only a
    // proposal until a charge exists for it: a late return that
    // completes with no late-fee charge leaks the fee silently. The fee
    // is recomputed here with the preview's own formula (per-day
    // preferred, else per-hour, from the configured rates) and set
    // against the Approved Fee charges already created (less any
    // one-way fee line the preview also proposes as Fee, when the
    // one-way fee was not already charged at checkout). A shortfall
    // blocks completion unless the operator confirms it explicitly
    // (confirmUnchargedLateFee: true) - the confirmation step, not a
    // silent default. Pending charges already block completion above,
    // so only Approved charges count as created.
    // NEW-P2-04 - extra-km / fuel / wash preview lines ARE gated now,
    // the same way: each proposed line is recomputed below with the
    // preview's own formulas and set against the Approved charges of
    // its kind; a shortfall blocks completion unless the operator
    // confirms it explicitly (confirmUnchargedExtras: true). The C9
    // gates above already enforce the readings these lines need.
    const lateFeePerDay = returnSettings?.lateFeePerDay ?? null
    const lateFeePerHour = returnSettings?.lateFeePerHour ?? null
    const lateFeeMinor = (() => {
      if (!returnInsp?.occurredAt || new Date(returnInsp.occurredAt).getTime() <= new Date(booking!.to).getTime()) {
        return 0
      }
      const lateHours = bookcarsHelper.hours(booking!.to, returnInsp.occurredAt)
      if (lateFeePerDay !== null && lateFeePerDay > 0) {
        return toMinorUnits(Math.ceil(lateHours / 24) * lateFeePerDay, currency)
      }
      if (lateFeePerHour !== null && lateFeePerHour > 0) {
        return toMinorUnits(Math.ceil(lateHours) * lateFeePerHour, currency)
      }
      return 0
    })()
    let unchargedLateFeeMinor = 0
    if (lateFeeMinor > 0) {
      const approvedFeeRows = await ContractCharge.aggregate<{ total: number }>([
        { $match: { booking: new mongoose.Types.ObjectId(booking!._id), status: bookcarsTypes.ApprovalDecision.Approved, type: bookcarsTypes.ContractChargeType.Fee, currency } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ])
      const approvedFeeMinor = toMinorUnits(Number(approvedFeeRows[0]?.total || 0), currency)
      const pickupId = booking!.pickupLocation?.toString()
      const dropOffId = booking!.dropOffLocation?.toString()
      const oneWayFeeRate = returnSettings?.oneWayFee ?? null
      const oneWayLineMinor = Number(booking!.oneWayFee || 0) > 0
        ? 0
        : (!!pickupId && !!dropOffId && pickupId !== dropOffId && oneWayFeeRate !== null && oneWayFeeRate > 0
          ? toMinorUnits(oneWayFeeRate, currency) : 0)
      unchargedLateFeeMinor = Math.max(0, lateFeeMinor - Math.max(0, approvedFeeMinor - oneWayLineMinor))
      if (unchargedLateFeeMinor > 0 && (req.body as Record<string, unknown> | undefined)?.confirmUnchargedLateFee !== true) {
        const lateFeeMajor = lateFeeMinor / (10 ** currencyExponent(currency))
        const unchargedMajor = unchargedLateFeeMinor / (10 ** currencyExponent(currency))
        res.status(409).send(`LATE_FEE_UNCHARGED: This return is late and the settlement preview proposes a late fee of ${lateFeeMajor} ${currency} (${unchargedMajor} ${currency} not covered by a charge). Create the late-fee charge first, or confirm completing without it (confirmUnchargedLateFee: true).`)
        return
      }
    }
    // NEW-P2-04 - the settlement preview's extra-km / fuel / wash
    // lines are proposals until a charge exists for each: a return that
    // completes with no extra-km charge leaks the fee silently (a
    // limited car driven far over allowance, a tank returned low, an
    // unwashed car). Each line is recomputed here with the preview's
    // own formulas (LIFE-01: the car's own mileage governs the extra-km
    // allowance, -1 = unlimited; rentalDays is the preview's count)
    // and set against the Approved charges already created of its kind.
    // A shortfall blocks completion unless the operator confirms it
    // explicitly (confirmUnchargedExtras: true) - the confirmation step,
    // not a silent default. The confirmed amounts are recorded on the
    // booking as unchargedExtrasAcknowledgement (mirror of the late-fee
    // acknowledgement below).
    const extraKmPrice = returnSettings?.extraKmPrice ?? null
    const fuelPricePerLitre = returnSettings?.fuelPricePerLitre ?? null
    const washFeeRate = returnSettings?.washFee ?? null
    const tankCapacityLitres = typeof carForComplete?.tankCapacityLitres === 'number' ? carForComplete.tankCapacityLitres : null
    const carMileage = typeof carForComplete?.mileage === 'number' ? carForComplete.mileage : null
    const effectiveIncludedKmPerDay = carMileage === -1 ? null : carMileage ?? returnSettings?.includedKmPerDay ?? null
    const earlyReturnDays = booking!.earlyReturn?.actualDays
    const extrasRentalDays = typeof earlyReturnDays === 'number' && Number.isFinite(earlyReturnDays)
      ? Math.max(1, earlyReturnDays)
      : Math.max(1, helper.daysOrZero(booking!.from, booking!.to))
    const extrasRoundMoney = (value: number) => toMinorUnits(value, currency) / (10 ** currencyExponent(currency))
    const proposedExtras: Array<{ key: 'extraKm' | 'fuel' | 'wash', label: string, chargeType: bookcarsTypes.ContractChargeType, amountMinor: number }> = []
    // R15-A2 — a missing handover baseline makes priced extras
    // unpriceable, not free: extra-km/fuel with no handover reading
    // gate exactly like an uncharged proposed line. Wash needs no
    // baseline, so it is proposed from the return inspection alone.
    const unpriceableExtras: string[] = []
    if (returnInsp) {
      if (effectiveIncludedKmPerDay !== null && extraKmPrice !== null && extraKmPrice > 0) {
        if (handoverInsp?.odometer === undefined || handoverInsp?.odometer === null) {
          unpriceableExtras.push('extra-km')
        } else if (returnInsp.odometer !== undefined && returnInsp.odometer !== null) {
          const drivenKm = returnInsp.odometer - handoverInsp.odometer
          const excessKm = drivenKm - effectiveIncludedKmPerDay * extrasRentalDays
          if (drivenKm >= 0 && excessKm > 0) {
            proposedExtras.push({ key: 'extraKm', label: 'extra-km', chargeType: bookcarsTypes.ContractChargeType.ExtraKm, amountMinor: toMinorUnits(extrasRoundMoney(excessKm * extraKmPrice), currency) })
          }
        }
      }
      if (tankCapacityLitres !== null && fuelPricePerLitre !== null && fuelPricePerLitre > 0) {
        if (handoverInsp?.fuelLevel === undefined || handoverInsp?.fuelLevel === null) {
          unpriceableExtras.push('fuel')
        } else if (returnInsp.fuelLevel !== undefined && returnInsp.fuelLevel !== null) {
          const shortfallPercent = handoverInsp.fuelLevel - returnInsp.fuelLevel
          if (shortfallPercent > 0) {
            const litres = (shortfallPercent / 100) * tankCapacityLitres
            proposedExtras.push({ key: 'fuel', label: 'fuel', chargeType: bookcarsTypes.ContractChargeType.Fuel, amountMinor: toMinorUnits(extrasRoundMoney(litres * fuelPricePerLitre), currency) })
          }
        }
      }
      const washedAtReturn = returnInsp.checklist?.washed
      if (washedAtReturn === false && washFeeRate !== null && washFeeRate > 0) {
        proposedExtras.push({ key: 'wash', label: 'wash', chargeType: bookcarsTypes.ContractChargeType.Wash, amountMinor: toMinorUnits(extrasRoundMoney(washFeeRate), currency) })
      }
    }
    if (unpriceableExtras.length > 0 && (req.body as Record<string, unknown> | undefined)?.confirmUnchargedExtras !== true) {
      res.status(409).send(`EXTRA_CHARGES_UNCHARGED: The handover inspection readings needed to price ${unpriceableExtras.join(', ')} are missing, so those extras cannot be priced. Record the handover readings first, or confirm completing without them (confirmUnchargedExtras: true).`)
      return
    }
    const unchargedExtrasMinor: { extraKm: number, fuel: number, wash: number } = { extraKm: 0, fuel: 0, wash: 0 }
    if (proposedExtras.length > 0) {
      const approvedExtraRows = await ContractCharge.aggregate<{ _id: string, total: number }>([
        { $match: { booking: new mongoose.Types.ObjectId(booking!._id), status: bookcarsTypes.ApprovalDecision.Approved, type: { $in: [bookcarsTypes.ContractChargeType.ExtraKm, bookcarsTypes.ContractChargeType.Fuel, bookcarsTypes.ContractChargeType.Wash] }, currency } },
        { $group: { _id: '$type', total: { $sum: '$amount' } } },
      ])
      const approvedExtraMinorByType = new Map<string, number>()
      for (const row of approvedExtraRows) {
        approvedExtraMinorByType.set(row._id, toMinorUnits(Number(row.total || 0), currency))
      }
      for (const line of proposedExtras) {
        const approvedMinor = approvedExtraMinorByType.get(line.chargeType) || 0
        unchargedExtrasMinor[line.key] = Math.max(0, line.amountMinor - approvedMinor)
      }
      const unchargedExtraLines = proposedExtras.filter((line) => unchargedExtrasMinor[line.key] > 0)
      if (unchargedExtraLines.length > 0 && (req.body as Record<string, unknown> | undefined)?.confirmUnchargedExtras !== true) {
        const detail = unchargedExtraLines.map((line) => `${line.label} ${unchargedExtrasMinor[line.key] / (10 ** currencyExponent(currency))} ${currency}`).join(', ')
        res.status(409).send(`EXTRA_CHARGES_UNCHARGED: The settlement preview proposes ${detail} not covered by a charge. Create the charges first, or confirm completing without them (confirmUnchargedExtras: true).`)
        return
      }
    }
    // R13-LIFE-12 - an early return / shortening amendment leaves the
    // customer overpaid (receivable.overpaidAmount): without a
    // disposition the overpayment completes as a report figure only -
    // never refunded, credited, or recorded as kept. A positive
    // overpayment blocks completion until the operator records a
    // disposition (overpaidDisposition: { action: refund | credit |
    // keep, reason 3-1000 chars }). The disposition is recorded on the
    // booking; the ledger is untouched here (exactly as the amend path
    // notes). NEW-P2-03 - refund / credit are no longer record-only:
    // they sit at refundStatus 'pending' and are chased by the
    // pending-refunds list + daily reminder until the money is back
    // with the customer (a Rent debit recorded for it, or
    // mark-manual-refund-done); keep is final with its reason
    // (refundStatus 'none').
    let overpaidDispositionInput: { action: 'refund' | 'credit' | 'keep', reason: string, amount: number, refundStatus: 'none' | 'pending' } | undefined
    if (receivableBefore.overpaidAmount > 0) {
      const rawOverpaid = (req.body as Record<string, unknown> | undefined)?.overpaidDisposition
      if (rawOverpaid === undefined || rawOverpaid === null) {
        res.status(409).send(`OVERPAID_DISPOSITION_REQUIRED: This contract is overpaid by ${receivableBefore.overpaidAmount} ${currency} (early return / shortening amendment). Record a disposition to complete: overpaidDisposition { action: refund, credit or keep, reason: 3 to 1000 characters }.`)
        return
      }
      if (typeof rawOverpaid !== 'object' || Array.isArray(rawOverpaid)) {
        res.status(400).send('Invalid overpaid disposition: action must be refund, credit or keep, with a reason of 3 to 1000 characters')
        return
      }
      const odBody = rawOverpaid as Record<string, unknown>
      const overpaidAction = odBody.action
      const overpaidReason = typeof odBody.reason === 'string' ? odBody.reason.trim() : ''
      if ((overpaidAction !== 'refund' && overpaidAction !== 'credit' && overpaidAction !== 'keep')
        || overpaidReason.length < 3 || overpaidReason.length > 1000) {
        res.status(400).send('Invalid overpaid disposition: action must be refund, credit or keep, with a reason of 3 to 1000 characters')
        return
      }
      overpaidDispositionInput = { action: overpaidAction, reason: overpaidReason, amount: receivableBefore.overpaidAmount, refundStatus: overpaidAction === 'keep' ? 'none' : 'pending' }
      // Wave D B24 — keeping an overpayment at/above the threshold
      // needs the same second person as refunding/closing it (mirror
      // of the close-with-balance gate below). refund/credit stay
      // pending-chased, so only keep is gated here.
      if (overpaidAction === 'keep' && approvalRequiredFor(receivableBefore.overpaidAmount, currency)) {
        const keepGate = await findLatestApproval(booking!.supplier, 'contract-overpaid-keep', booking!._id.toString())
        const keepApproved = !!keepGate && keepGate.status === bookcarsTypes.ApprovalDecision.Approved && (keepGate.amount || 0) >= receivableBefore.overpaidAmount
        if (!keepApproved) {
          const insufficient = !!keepGate && keepGate.status === bookcarsTypes.ApprovalDecision.Approved
          if (!keepGate || keepGate.status === bookcarsTypes.ApprovalDecision.Rejected || insufficient) {
            await produceApprovalRequest({
              supplier: booking!.supplier,
              subjectType: 'contract-overpaid-keep',
              subject: booking!._id.toString(),
              amount: receivableBefore.overpaidAmount,
              currency,
              requestedBy: req.user?._id,
              reasonCode: 'contract-overpaid-keep',
              reasonParams: { reference: booking!.reference || booking!._id.toString(), amount: receivableBefore.overpaidAmount, currency, note: overpaidReason },
              reason: `Keep overpayment of ${receivableBefore.overpaidAmount} ${currency} on contract ${booking!.reference || booking!._id.toString()} (reason: ${overpaidReason})`,
            })
          }
          res.status(409).send(keepGate?.status === bookcarsTypes.ApprovalDecision.Rejected
            ? `OVERPAID_KEEP_APPROVAL_REJECTED: Keeping an overpayment of ${receivableBefore.overpaidAmount} ${currency} was rejected in approvals. Refund or credit it instead, or ask for a new approval.`
            : `OVERPAID_KEEP_APPROVAL_REQUIRED: Keeping an overpayment of ${receivableBefore.overpaidAmount} ${currency} needs approval by the agency manager/owner first; an approval request has been opened.`)
          return
        }
      }
    }
    const keptMinor = settlementInput ? toMinorUnits(settlementInput.keptAmount, currency) : 0
    const effectiveOutstandingMinor = Math.max(0, toMinorUnits(receivableBefore.outstandingBalance, currency) - keptMinor)
    if (effectiveOutstandingMinor > 0) {
      const reason = typeof (req.body as Record<string, unknown> | undefined)?.closeWithBalanceReason === 'string'
        ? String((req.body as Record<string, unknown>).closeWithBalanceReason).trim()
        : ''
      if (reason.length < 1 || reason.length > 1000) {
        res.status(409).send(`BALANCE_OUTSTANDING: Outstanding balance: ${effectiveOutstandingMinor / (10 ** currencyExponent(currency))} ${currency}. Record the payment first, or close with a reason (closeWithBalanceReason, 1–1000 chars).`)
        return
      }
      // R13-LIFE-06 — closing a balance at/above the approvals
      // threshold needs the same second person as refunding it: any
      // 1–1000-char reason used to close any balance at any amount.
      // Mirror of the cancel gate (booking-cancel): an Approved gate
      // for less than the balance opens a top-up request and refuses
      // 409; below the threshold the existing reason behaviour is
      // unchanged. The gate id is recorded on closeWithBalance.
      const outstandingMajor = effectiveOutstandingMinor / (10 ** currencyExponent(currency))
      let closeBalanceApprovalId: mongoose.Types.ObjectId | undefined
      if (approvalRequiredFor(outstandingMajor, currency)) {
        const gate = await findLatestApproval(booking!.supplier, 'contract-close-balance', booking!._id.toString())
        const gateApproved = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved && (gate.amount || 0) >= outstandingMajor
        if (!gateApproved) {
          const insufficient = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved
          if (!gate || gate.status === bookcarsTypes.ApprovalDecision.Rejected || insufficient) {
            await produceApprovalRequest({
              supplier: booking!.supplier,
              subjectType: 'contract-close-balance',
              subject: booking!._id.toString(),
              amount: outstandingMajor,
              currency,
              requestedBy: req.user?._id,
              reasonCode: 'contract-close-balance',
              reasonParams: {
                reference: booking!.reference || booking!._id.toString(), amount: outstandingMajor, currency, note: reason,
                ...(insufficient ? { topUpApprovedAmount: gate.amount || 0, topUpApprovedCurrency: currency, topUpShortfallAmount: outstandingMajor - (gate.amount || 0), topUpShortfallCurrency: currency } : {}),
              },
              reason: insufficient
                ? `Close contract ${booking!.reference || booking!._id.toString()} with outstanding balance ${outstandingMajor} ${currency} (reason: ${reason}) — top-up: approved for ${gate.amount || 0} ${currency}, shortfall ${outstandingMajor - (gate.amount || 0)} ${currency}`
                : `Close contract ${booking!.reference || booking!._id.toString()} with outstanding balance ${outstandingMajor} ${currency} (reason: ${reason})`,
            })
          }
          if (gate?.status === bookcarsTypes.ApprovalDecision.Rejected) {
            res.status(409).send(`CLOSE_BALANCE_APPROVAL_REJECTED: Closing with an outstanding balance of ${outstandingMajor} ${currency} was rejected in approvals. Record the payment first, or ask for a new approval.`)
            return
          }
          if (gate?.status === bookcarsTypes.ApprovalDecision.Pending) {
            res.status(409).send(`CLOSE_BALANCE_APPROVAL_PENDING: Closing with an outstanding balance of ${outstandingMajor} ${currency} needs approval by the agency manager/owner first; the approval request is still pending.`)
            return
          }
          if (insufficient) {
            res.status(409).send(`CLOSE_BALANCE_APPROVAL_REQUIRED: This contract was approved for closing with ${gate.amount || 0} ${currency} outstanding, but the balance is ${outstandingMajor} ${currency} — a top-up approval request for ${outstandingMajor} ${currency} has been opened.`)
            return
          }
          res.status(409).send(`CLOSE_BALANCE_APPROVAL_REQUIRED: Closing with an outstanding balance of ${outstandingMajor} ${currency} needs approval by the agency manager/owner first; an approval request has been opened.`)
          return
        }
        closeBalanceApprovalId = gate._id
      }
      booking!.closeWithBalance = {
        reason,
        recordedBy: req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined,
        recordedAt: new Date(),
        ...(closeBalanceApprovalId ? { approvalId: closeBalanceApprovalId } : {}),
      }
    }
    const completedAt = new Date()
    booking!.lifecycle = bookcarsTypes.ContractLifecycle.Completed
    const actor = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    if (settlementInput) {
      booking!.depositSettlement = {
        ...settlementInput,
        recordedBy: actor,
        recordedAt: new Date(),
      }
    }
    if (dispositionInput) {
      booking!.depositDisposition = {
        ...dispositionInput,
        recordedBy: actor,
        recordedAt: new Date(),
      }
    }
    if (overpaidDispositionInput) {
      booking!.overpaidDisposition = {
        ...overpaidDispositionInput,
        recordedBy: actor,
        recordedAt: new Date(),
      }
    }
    if (unchargedLateFeeMinor > 0) {
      booking!.lateFeeAcknowledgement = {
        amount: unchargedLateFeeMinor / (10 ** currencyExponent(currency)),
        recordedBy: actor,
        recordedAt: new Date(),
      }
    }
    if (unchargedExtrasMinor.extraKm > 0 || unchargedExtrasMinor.fuel > 0 || unchargedExtrasMinor.wash > 0 || unpriceableExtras.length > 0) {
      booking!.unchargedExtrasAcknowledgement = {
        ...(unchargedExtrasMinor.extraKm > 0 ? { extraKm: unchargedExtrasMinor.extraKm / (10 ** currencyExponent(currency)) } : {}),
        ...(unchargedExtrasMinor.fuel > 0 ? { fuel: unchargedExtrasMinor.fuel / (10 ** currencyExponent(currency)) } : {}),
        ...(unchargedExtrasMinor.wash > 0 ? { wash: unchargedExtrasMinor.wash / (10 ** currencyExponent(currency)) } : {}),
        ...(unpriceableExtras.length > 0 ? { missingBaseline: unpriceableExtras } : {}),
        recordedBy: actor,
        recordedAt: new Date(),
      }
    }
    // Wave 2.4 — the settlement posts inside the same transaction as
    // the completion when the deployment supports transactions (the
    // ledger's supportsTransactions guard, same as the checkout
    // finalization); otherwise the steps run sequentially, with the
    // idempotency keys making a retried completion safe.
    if (settlementInput) {
      const currency = String(booking!.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
      const postSettlement = async (session?: mongoose.ClientSession) => {
        const { returnedPaymentIds, keptPaymentIds } = await postDepositSettlement(
          booking!, settlementInput!.heldAmount, settlementInput!.keptAmount, settlementInput!.returnedAmount, currency, actor, session,
        )
        booking!.depositSettlement = {
          ...booking!.depositSettlement!,
          returnedPaymentIds: returnedPaymentIds.map((id) => new mongoose.Types.ObjectId(id)),
          keptPaymentIds: keptPaymentIds.map((id) => new mongoose.Types.ObjectId(id)),
        }
      }
      const settleSession = await mongoose.startSession()
      try {
        if (supportsTransactions()) {
          await settleSession.withTransaction(async () => {
            await postSettlement(settleSession)
            await booking!.save({ session: settleSession })
          })
        } else {
          // R7-31 — the settlement posts before the booking saves, so a
          // save failure would leave posted legs + stamped charges with
          // no completed booking. Roll the settlement back so the
          // completion can be retried cleanly (idempotency keys re-post).
          const attemptStart = new Date()
          try {
            await postSettlement()
            await booking!.save()
          } catch (err) {
            await rollbackDepositSettlement(booking!._id, attemptStart)
            throw err
          }
        }
      } finally {
        await settleSession.endSession()
      }
    } else {
      await booking!.save()
    }
    // GH-17 — the settlement above posts Charge credits inside its own
    // transaction, so the stored isPayedInFull flag is synced only now
    // that the postings have committed. Best-effort: completion succeeded.
    try {
      await syncBookingPaidInFull(booking!._id)
    } catch (syncErr) {
      logger.error('[contractOperations.complete] isPayedInFull could not be synced after completion', syncErr)
    }
    // Full-SAAS 2026-12-24 (Track A): credit disposition grants a real
    // spendable client-credit balance (idempotent per booking), and
    // the pending-refund chase for credit ends — the money now lives
    // in the credit ledger, not in a refund queue.
    if (overpaidDispositionInput?.action === 'credit') {
      try {
        await ClientCredit.updateOne(
          { idempotencyKey: `overpaid-credit-${booking!._id.toString()}` },
          {
            $setOnInsert: {
              supplier: booking!.supplier,
              client: booking!.driver,
              kind: 'grant',
              amount: overpaidDispositionInput.amount,
              currency,
              sourceBooking: booking!._id,
              reason: overpaidDispositionInput.reason,
              recordedBy: actor,
              idempotencyKey: `overpaid-credit-${booking!._id.toString()}`,
            },
          },
          { upsert: true },
        )
        if (booking!.overpaidDisposition) {
          booking!.overpaidDisposition.refundStatus = 'none'
          await booking!.save()
        }
      } catch (creditErr) {
        logger.error('[contractOperations.complete] client credit grant failed', creditErr)
      }
    }
    const receivable = await getContractReceivable(booking!, completedAt)
    // R10-C03 — completion emails the driver the final settlement
    // (contract total, rent paid, outstanding). Best-effort: the
    // completion already succeeded. One email per booking (dedupe).
    try {
      const owner = await User.findById(booking!.supplier)
      const driver = await User.findById(booking!.driver)
      const car = await Car.findById(booking!.car).select('name licensePlate').lean()
      await emailCustomer(booking!.supplier.toString(), owner || undefined, driver, {
        templateKey: 'auto.settlement' as bookcarsTypes.NotificationTemplateKey,
        kind: 'settlement',
        subjectType: 'booking',
        subjectId: String(booking!._id),
        dedupeKey: `settlement:${booking!._id}`,
        vars: {
          reference: booking!.reference || String(booking!._id),
          car: car?.licensePlate ? `${car.name} (${car.licensePlate})` : car?.name || '?',
          driver: driver?.fullName || '?',
          total: Number((receivable.rentalTotalInclVat + receivable.approvedCharges).toFixed(2)),
          paid: receivable.postedPayments,
          outstanding: receivable.outstandingBalance,
          currency: receivable.currency,
        },
      }, `settlement:${booking!._id}`)
    } catch (mailErr) {
      logger.error('[contractOperations.complete] settlement email failed', mailErr)
    }
    res.json({ booking, receivable })
  } catch (err) {
    const message = err instanceof Error ? err.message : ''
    // Wave 2.4 — settlement refusals are business refusals (409 with
    // the reason), never a bare 400.
    if (message.startsWith('DEPOSIT_SETTLEMENT_')) {
      logger.error('[contractOperations.complete] deposit settlement refused', err)
      res.status(409).send(message)
      return
    }
    if (err instanceof LedgerError) {
      logger.error('[contractOperations.complete] ledger refused the deposit settlement', err)
      res.status(409).send(err.message)
      return
    }
 logger.error('[contractOperations.complete]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const handover = (req: Request, res: Response) => createInspection(req, res, bookcarsTypes.InspectionType.Handover)
export const returnInspection = (req: Request, res: Response) => createInspection(req, res, bookcarsTypes.InspectionType.Return)


/**
 * Inspection proof mode per contract (23 Dec 2026). GET returns the
 * effective state (contract override -> agency default -> legacy
 * default). PUT sets or clears (mode: null) the contract override;
 * `none` requires a reason. Completed/trashed contracts are frozen.
 */
export const getInspectionProof = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    if (!booking) {
      res.sendStatus(404); return
    }
    const agency = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).lean()
    res.json(resolveInspectionProof({ contract: booking.inspectionProof, agency }))
  } catch (err) {
    logger.error('[contractOperations.getInspectionProof]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const updateInspectionProof = async (req: Request, res: Response) => {
  try {
    const booking = await bookingScope(req)
    if (!isLiveBooking(booking) || booking.deletedAt
      || (booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft) === bookcarsTypes.ContractLifecycle.Completed) {
      res.sendStatus(404); return
    }
    const mode = (req.body as Record<string, unknown> | undefined)?.mode
    if (mode === null || mode === '') {
      await Booking.updateOne({ _id: booking._id, supplier: booking.supplier }, { $unset: { inspectionProof: '' } })
    } else if (isInspectionProofMode(mode)) {
      const noneReason = mode === bookcarsTypes.InspectionProofMode.None
        ? validNoneReason((req.body as Record<string, unknown>).noneReason)
        : undefined
      if (mode === bookcarsTypes.InspectionProofMode.None && !noneReason) {
        res.status(400).send('A reason is required when inspection proof mode is none'); return
      }
      await Booking.updateOne(
        { _id: booking._id, supplier: booking.supplier },
        {
          $set: {
            inspectionProof: {
              mode,
              ...(noneReason ? { noneReason } : {}),
              setBy: req.user?._id,
              setAt: new Date(),
            },
          },
        },
      )
    } else {
      res.status(400).send('Invalid inspection proof mode'); return
    }
    const fresh = await Booking.findOne({ _id: booking._id, supplier: booking.supplier }).select('inspectionProof supplier').lean()
    const agency = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).lean()
    res.json(resolveInspectionProof({ contract: fresh?.inspectionProof, agency }))
  } catch (err) {
    logger.error('[contractOperations.updateInspectionProof]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
