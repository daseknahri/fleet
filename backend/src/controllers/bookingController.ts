import { sendCaughtError } from '../utils/httpError'
import mongoose from 'mongoose'
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import escapeStringRegexp from 'escape-string-regexp'
import { Expo, ExpoPushMessage, ExpoPushTicket } from 'expo-server-sdk'
import { Request, Response } from 'express'
import Stripe from 'stripe'
import type { SendMailOptions } from 'nodemailer'
import path from 'node:path'
import asyncFs from 'node:fs/promises'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { tDefault, tFor } from '../lang/i18n'
import Booking from '../models/Booking'
import User from '../models/User'
import Token from '../models/Token'
import Car from '../models/Car'
import Rating from '../models/Rating'
import Location from '../models/Location'
import { isValidLicenseCapabilityFilename } from '../utils/tempFileCapability'
import { issueAccountToken } from '../utils/accountToken'
import Notification from '../models/Notification'
import PushToken from '../models/PushToken'
import AdditionalDriver from '../models/AdditionalDriver'
import * as helper from '../utils/helper'
import { isPlausiblePhone, normalizePhone, phoneChangeAllowed, INVALID_PHONE_MESSAGE } from '../utils/clientAttention'
import * as mailHelper from '../utils/mailHelper'
import { deliverNotification, incrementNotificationCounter } from '../utils/reminderNotify'
import { notifyAgencyStaff } from '../utils/staffNotify'
import { notifyMatchingWaitlist } from '../utils/waitlistNotify'
import { emailParagraphAttrs, emailShell, escapeHtml } from '../utils/emailHtml'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import { sendApiError, tForRequest } from '../utils/apiError'
import { strictPage, strictSize } from '../utils/pagination'
import { BookingConflictError, checkBookingAvailability, findBookingConflictForRestore, hasPastPickup, notTemporaryBookingFilter, overlaps, reservesCar, saveBookingWithAvailability, saveBookingsWithAvailability, validateBookingWindow, withCarLock } from '../utils/bookingReservationHelper'
import { eligibilityWarnings, uncoveredEligibilityWarnings } from '../utils/contractLifecycle'
export { eligibilityWarnings }
import { bookingDateOverlapClauses, casablancaDayBounds, casablancaTodayStart, parseDateRange, unconfirmedMidnightError, wallDay } from '../utils/casablancaDate'
import { applyRestore, applyTrash, isInProgressLifecycle, isValidTrashReason, persistRestore, persistTrash, trashedMessage } from '../utils/trash'
import RentalPayment from '../models/RentalPayment'
import BankDetails from '../models/BankDetails'
import Invoice from '../models/Invoice'
import ContractCharge from '../models/ContractCharge'
import Quote from '../models/Quote'
import ContractSnapshot from '../models/ContractSnapshot'
import ContractInspection from '../models/ContractInspection'
import * as bookingAmendmentController from './bookingAmendmentController'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import AgentSettlement from '../models/AgentSettlement'
import ClientCredit from '../models/ClientCredit'
import InspectionMediaUpload from '../models/InspectionMediaUpload'
import ReturnAlert from '../models/ReturnAlert'
import { approvalRequiredWithAggregate, maskMoneyForRole } from '../utils/moneyMasking'
import { buildPricingLines, parseExtraSelections } from '../utils/pricingLinesCore'
import {
  redeemPromo, releasePromoForBooking, releasePromoReservation,
  resolveExtras, resolvePromo, PromoReservation, ResolvedPromo,
} from '../utils/pricingCatalog'

/** R36 — a promo/extras refusal raised inside the booking-save
 * lock (cap or stock exhausted by a concurrent booking). Mapped
 * to 409 by create/checkout; nothing is saved when it throws. */
export class PricingLineConflictError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export const promoRefusalMessage = (code: string): string => {
  const messages: Record<string, string> = {
    PROMO_NOT_FOUND: 'PROMO_NOT_FOUND: This promo code is not valid for this agency.',
    PROMO_INACTIVE: 'PROMO_INACTIVE: This promo code is no longer active.',
    PROMO_NOT_YET_VALID: 'PROMO_NOT_YET_VALID: This promo code is not valid yet.',
    PROMO_EXPIRED: 'PROMO_EXPIRED: This promo code has expired.',
    PROMO_EXHAUSTED: 'PROMO_EXHAUSTED: This promo code has reached its usage limit.',
    PROMO_CLIENT_CAP: 'PROMO_CLIENT_CAP: You have already used this promo code the maximum number of times.',
    PROMO_MIN_DAYS: 'PROMO_MIN_DAYS: This promo code needs a longer rental.',
    PROMO_MIN_AMOUNT: 'PROMO_MIN_AMOUNT: This promo code needs a higher rental amount.',
    PROMO_CAR_SCOPE: 'PROMO_CAR_SCOPE: This promo code does not apply to this car.',
    PROMO_CATEGORY_SCOPE: 'PROMO_CATEGORY_SCOPE: This promo code does not apply to this car category.',
  }
  return messages[code] || `PROMO_INVALID: This promo code cannot be applied (${code}).`
}

export const extrasRefusalMessage = (code: string): string => {
  const messages: Record<string, string> = {
    EXTRA_NOT_FOUND: 'EXTRA_NOT_FOUND: One of the selected extras is not available from this agency.',
    EXTRA_INACTIVE: 'EXTRA_INACTIVE: One of the selected extras is no longer offered.',
    EXTRA_OUT_OF_STOCK: 'EXTRA_OUT_OF_STOCK: One of the selected extras is fully booked for these dates. Remove it or choose other dates.',
  }
  return messages[code] || `EXTRA_INVALID: The selected extras cannot be applied (${code}).`
}
import { defaultPaymentDueBy, effectivePaymentDueBy, flagWhatsAppClaimsRefundOwed, getPendingWireRefundAmount, getPurposeRemaining, getRentDebitsSince, postProviderPayment, postRentalPayment, refreshBookingPaymentStatus, reverseRentalPayment, supportsTransactions, withBookingLock, LedgerError } from '../utils/ledger'
import { clampDeposit, resolveDepositAmount, DEPOSIT_MAX } from '../utils/depositDefaults'
import { applyOwnerControlOverride, autoDamageChargeReason, AUTO_DAMAGE_CHARGE_REASON_PREFIX, buildInsuranceSnapshot, damageChargePlan, damageLiability } from '../utils/ownerControls'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { approvalRequiredFor, findLatestApproval, mirrorApprovalDecision, produceApprovalRequest } from '../utils/approvalProducer'
import CashSession from '../models/CashSession'
import { findOpenCashSession } from '../utils/cashSessionLocation'
import CashMovement from '../models/CashMovement'
import { getContractReceivable, getContractReceivables, isOverdue, syncBookingPaidInFull } from '../utils/contractReceivable'
import { buildBookingMoneySummary } from '../utils/contractMoneySummary'
import { recomputeInvoicePayment } from '../utils/invoicePayment'
import { postedStatusOr } from '../utils/postedStatus'
import { isWhatsAppClaimStale } from '../utils/whatsappClaim'
import stripeAPI from '../payment/stripe'
import { toMinorUnits } from '../utils/paymentAmount'
import { getChargeRefundState, isPaidStatus, PAID_STATUSES, refundSucceededIntent } from '../utils/providerRefundState'
import type { ChargeRefundState } from '../utils/providerRefundState'
import { AgencyPermission, agencySupplierId, bookingInLocationScope, getAgencyContext, hasAgencyPermission, isLocationInScope, locationScope, logAdminCrossAgencyAccess } from '../utils/agencyAuthorization'
import { newSigningNonce, publicOnlineSignature } from '../utils/bookingSigning'
import { ensureDraftInvoice, findActiveInvoice, refreshDraftInvoiceAfterAmendment, voidDraftInvoicesForBooking } from '../utils/invoiceCreation'
import { expiredDocumentOf } from '../utils/maintenanceSchedule'
import { deleteOrphanGuest } from '../utils/orphanGuest'
import { resolveLocationTranslation } from '../utils/locationHelper'
import { isBookingOverdue } from '../utils/contractLifecycle'
import { resolveBookingAgentSnapshot } from '../utils/agentCommission'
import { deliveryLegsEqual, parseDeliveryLeg, storedDeliveryLeg } from '../utils/bookingDelivery'
import type { ParsedDeliveryLeg } from '../utils/bookingDelivery'

/**
 * GA-PAR-10 — overlap-exception gate for the admin create/update funnels.
 *
 * The hard overlap block stays the default. A caller may supply
 * `overlapException: { reason }` to confirm one specific
 * booking-vs-booking overlap as an exception. Only agency callers whose
 * role is Owner or Manager may do so (resolved through the agency
 * context — no new permission/capability); anyone else supplying the
 * payload is refused 403. The reason is required, 3–1000 chars (house
 * pattern); `authorisedBy`/`authorisedAt` are stamped server-side by
 * the caller of this helper, never taken from the client. Maintenance
 * work-order conflicts are never excepted (bookingReservationHelper).
 * The public checkout funnel never calls this gate: it ignores the
 * payload unconditionally.
 */
type OverlapExceptionGate =
  | { ok: true, reason?: string }
  | { ok: false, status: number, message: string }

export const resolveOverlapExceptionGate = async (
  req: Request,
  actor: { _id: string, type?: bookcarsTypes.UserType },
  supplierId: string,
  raw: unknown,
  kind: 'overlap' | 'dateBlock' = 'overlap',
): Promise<OverlapExceptionGate> => {
  if (raw === undefined || raw === null) {
    return { ok: true }
  }
  let role = req.agency?.role
  if (!role) {
    if (actor.type === bookcarsTypes.UserType.Supplier) {
      role = bookcarsTypes.AgencyRole.Owner
    } else {
      const context = await getAgencyContext({ _id: String(actor._id), type: actor.type }, supplierId)
      role = context?.role
    }
  }
  if (role !== bookcarsTypes.AgencyRole.Owner && role !== bookcarsTypes.AgencyRole.Manager) {
    return kind === 'dateBlock'
      ? { ok: false, status: 403, message: 'DATE_BLOCK_OVERRIDE_FORBIDDEN: Only an agency Owner or Manager may book over a closure or car block.' }
      : { ok: false, status: 403, message: 'OVERLAP_EXCEPTION_FORBIDDEN: Only an agency Owner or Manager may confirm an overlap exception.' }
  }
  const reason = (raw as { reason?: unknown })?.reason
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 1000) {
    return kind === 'dateBlock'
      ? { ok: false, status: 400, message: 'DATE_BLOCK_OVERRIDE_REASON: Booking over a closure or car block requires a reason of 3 to 1000 characters.' }
      : { ok: false, status: 400, message: 'OVERLAP_EXCEPTION_REASON: An overlap exception requires a reason of 3 to 1000 characters.' }
  }
  return { ok: true, reason }
}

/**
 * R8-13 (D4) — one shared blocked-client guard (GA-PAR-04, decided
 * DELIBERATE policy: a blocked/blacklisted client cannot book). Used
 * by checkout, update (driver re-select + reactivation), updateStatus
 * reactivation and confirmReservation; create() and restoreBookings
 * keep their own inline checks (restore answers 409, create 403 —
 * same wording, different status). Returns the refusal message, or
 * null when the driver is bookable. A missing driver is not a refusal
 * here — the caller answers its own not-found 400.
 */
export const clientBookableRefusal = (driver: {
  clientStatus?: bookcarsTypes.ClientStatus | string | null,
  blacklisted?: boolean | null,
  deletedAt?: Date | string | null,
} | null | undefined): string | null => {
  if (!driver) {
    return null
  }
  if (driver.deletedAt) {
    return 'CLIENT_TRASHED: This client is trashed and cannot be booked.'
  }
  if (driver.clientStatus === bookcarsTypes.ClientStatus.Blocked || driver.blacklisted === true) {
    return 'CLIENT_BLOCKED: This client is blocked and cannot be booked.'
  }
  return null
}


/**
 * R18 — DecideRefunds (Owner/Manager/platform admin) gates every refund
 * outcome that keeps money beyond the D2 policy, completes a manual
 * refund, or marks a paid booking as a no-show. Counter agents keep the
 * full-per-policy ('full') cancel path only.
 */
export const canDecideRefunds = async (
  req: Request,
  actor: { _id: string | { toString(): string }, type?: bookcarsTypes.UserType } | null | undefined,
  supplierId: string,
): Promise<boolean> => {
  if (!actor) {
return false
}
  if (actor.type === bookcarsTypes.UserType.Admin) {
return true
}
  if (req.agency?.supplierId === supplierId) {
    return hasAgencyPermission(req.agency, AgencyPermission.DecideRefunds)
  }
  if (actor.type === bookcarsTypes.UserType.Supplier) {
return String(actor._id) === supplierId
}
  const context = await getAgencyContext({ _id: String(actor._id), type: actor.type }, supplierId)
  return hasAgencyPermission(context, AgencyPermission.DecideRefunds)
}

/**
 * Staff-situations audit 18 Dec - DeleteBookings (Owner/Manager/platform
 * admin) gates trash, restore and purge of bookings. Counter staff hold
 * ManageBookings (confirm/cancel/amend per policy) but must not delete:
 * the 17 Dec UI gate hid the button while the API still allowed it.
 */
export const canDeleteBookings = async (
  req: Request,
  actor: { _id: string | { toString(): string }, type?: bookcarsTypes.UserType } | null | undefined,
  supplierId: string,
): Promise<boolean> => {
  if (!actor) {
return false
}
  if (actor.type === bookcarsTypes.UserType.Admin) {
return true
}
  if (req.agency?.supplierId === supplierId) {
    return hasAgencyPermission(req.agency, AgencyPermission.DeleteBookings)
  }
  if (actor.type === bookcarsTypes.UserType.Supplier) {
return String(actor._id) === supplierId
}
  const context = await getAgencyContext({ _id: String(actor._id), type: actor.type }, supplierId)
  return hasAgencyPermission(context, AgencyPermission.DeleteBookings)
}

const DELETE_BOOKINGS_FORBIDDEN = 'DELETE_BOOKINGS_FORBIDDEN: Only an agency Owner or Manager may trash, restore or purge a booking. Ask an Owner/Manager.'

const DECIDE_REFUNDS_FORBIDDEN = 'DECIDE_REFUNDS_FORBIDDEN: Only an agency Owner or Manager may decide a refund that keeps money beyond policy, complete a manual refund, or mark a paid booking as a no-show. Use the full-per-policy refund, or ask an Owner/Manager.'

// R25 — paid-option and money flags must be JSON booleans. A string
// 'false' is truthy, so !!flag / calculateTotalPrice charged the
// option the caller said was off (and update stored the mongoose
// cast false while repricing as true). undefined/null stay unset
// (= off, the R24 return-settings semantics); every other
// non-boolean ('false', 0, 1, [], {}) is a 400. Admin/storefront
// forms already send real booleans (verified per payload).
export const BOOKING_OPTION_FLAGS = [
  'cancellation',
  'amendments',
  'theftProtection',
  'collisionDamageWaiver',
  'fullInsurance',
  'additionalDriver',
] as const

export const hasInvalidBookingFlags = (
  booking: Record<string, unknown> | null | undefined,
  extraFlags: readonly string[] = [],
): boolean => {
  if (!booking || typeof booking !== 'object') {
    return false
  }
  return [...BOOKING_OPTION_FLAGS, ...extraFlags].some((flag) => {
    const value = booking[flag]
    return value !== undefined && value !== null && typeof value !== 'boolean'
  })
}

/**
 * Create a Booking.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
// Insurance snapshot (18 Dec 2026; owner controls 19 Dec 2026):
// per-car owner-set insurance type / franchise / rachat, frozen on
// the booking. RC-only = full devis (no cap). Logic + research
// starting defaults live in utils/ownerControls.
export const insuranceSnapshot = buildInsuranceSnapshot

export const create = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.UpsertBookingPayload } = req
    const sessionUser = req.user
    const bookingInput = body?.booking
    const getId = (value: string | { _id?: string } | undefined) => (typeof value === 'string' ? value : value?._id) || ''
    const submittedSupplierId = getId(bookingInput?.supplier as string | { _id?: string })
    const agencyId = agencySupplierId(req)
    const supplierId = sessionUser?.type === bookcarsTypes.UserType.Admin
      ? submittedSupplierId
      : agencyId || submittedSupplierId
    const carId = getId(bookingInput?.car as string | { _id?: string })
    const driverId = getId(bookingInput?.driver as string | { _id?: string })
    const pickupLocationId = getId(bookingInput?.pickupLocation as string | { _id?: string })
    const dropOffLocationId = getId(bookingInput?.dropOffLocation as string | { _id?: string })

    // CreateBooking 400 fix: name the actual refusal instead of one
    // opaque 'Invalid booking or agency scope' for every cause — the
    // admin toast now surfaces this text to the operator.
    if (!sessionUser || !bookingInput
      || ![bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff, bookcarsTypes.UserType.Admin].includes(sessionUser.type)) {
      res.status(400).send('Invalid booking or agency scope')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type)
      && (!agencyId || submittedSupplierId !== agencyId)) {
      res.status(400).send('BOOKING_AGENCY_SCOPE: The booking agency does not match your agency.')
      return
    }
    if (!mongoose.isValidObjectId(supplierId) || !mongoose.isValidObjectId(carId)
      || !mongoose.isValidObjectId(driverId) || !mongoose.isValidObjectId(pickupLocationId)
      || !mongoose.isValidObjectId(dropOffLocationId)) {
      res.status(400).send('BOOKING_FIELDS_REQUIRED: Agency, car, driver, pickup location and drop-off location are all required.')
      return
    }
    // GA #9 slice 2 - branch scope on create: scoped staff create
    // pickups at their own branches only. A drop-off at another
    // branch stays allowed (one-way return into that branch).
    if (req.agency && !isLocationInScope(req.agency, pickupLocationId)) {
      res.status(403).send('LOCATION_OUT_OF_SCOPE: The pickup location is outside your branch scope.')
      return
    }
    if ((bookingInput.price !== undefined && bookingInput.price !== null && (typeof bookingInput.price !== 'number' || !Number.isFinite(bookingInput.price) || bookingInput.price < 0 || exceedsMoneyCeiling(bookingInput.price)))
      || (bookingInput.additionalDriver && !body.additionalDriver)
      || hasInvalidBookingFlags(bookingInput as unknown as Record<string, unknown>)
      || !Object.values(bookcarsTypes.BookingStatus).includes(bookingInput.status)) {
      res.status(400).send('Invalid booking or agency scope')
      return
    }

    // User rulings 18 Dec 2026: staff fill the channel dropdown
    // (whatsapp/phone/walkIn; most are WhatsApp/walk-in, default
    // whatsapp). Website is auto-stamped by checkout only, never
    // staff-chosen. Deposit is cash or wire only (no cheque/card).
    const staffChannels = [bookcarsTypes.BookingChannel.WhatsApp, bookcarsTypes.BookingChannel.Phone, bookcarsTypes.BookingChannel.WalkIn]
    if (bookingInput.channel !== undefined && !staffChannels.includes(bookingInput.channel)) {
      res.status(400).send('CHANNEL: Staff reservations need a channel of whatsapp, phone or walkIn; website is stamped automatically by checkout.')
      return
    }
    if (bookingInput.depositMethod !== undefined && !Object.values(bookcarsTypes.DepositMethod).includes(bookingInput.depositMethod)) {
      res.status(400).send('DEPOSIT_METHOD: The deposit is cash or wire transfer only; cheque and card are not allowed.')
      return
    }

    if ([bookcarsTypes.BookingStatus.Deposit, bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull].includes(bookingInput.status)) {
      res.status(400).send('Payment statuses can only be created through a verified payment workflow')
      return
    }

    // Wave 2.5 — `Reserved` is a legacy import status, never a staff
    // choice (it reserves the car and used to unlock handover with no
    // payment). Wave 2.8 (C17) — a booking is never created already
    // Cancelled or Void. Staff-created bookings start Pending.
    if ([bookcarsTypes.BookingStatus.Reserved, bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(bookingInput.status)) {
      res.status(400).send('Bookings can only be created as Pending; Reserved, Cancelled and Void are not staff-creatable statuses')
      return
    }

    // GA-PAR-22: a trashed car cannot be selected for a new booking.
    const vehicle = await Car.findOne({ _id: carId, supplier: supplierId, deletedAt: null }).lean()
    const locationIds = (vehicle?.locations || []).map((locationId: mongoose.Types.ObjectId | string) => locationId.toString())
    if (!vehicle || !locationIds.includes(pickupLocationId) || !locationIds.includes(dropOffLocationId)) {
      res.status(400).send('Vehicle and locations must belong to the booking agency')
      return
    }
    // Fleet statuses (scorecard #15): a car in maintenance or stopped is
    // NOT bookable — refused here in the admin-create path, mirroring
    // the PAR-04 CLIENT_BLOCKED 403 pattern below. Checkout/update are
    // untouched (documented residual, not silently fixed).
    if (vehicle.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance) {
      res.status(403).send('CAR_NOT_BOOKABLE: This car is in maintenance and cannot be booked.')
      return
    }
    if (vehicle.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped) {
      res.status(403).send('CAR_NOT_BOOKABLE: This car is stopped and cannot be booked.')
      return
    }

    const driver = await User.findOne({ _id: driverId, type: bookcarsTypes.UserType.User }).select('_id supplier clientStatus blacklisted deletedAt birthDate licenseExpiry')
    // R15 (P2-2) — driver agency scope: the agency's own client or
    // a platform customer (supplier null, the reminder rule), never
    // another agency's client.
    if (!driver || (driver.supplier && driver.supplier.toString() !== supplierId)) {
      res.status(400).send('Booking customer not found')
      return
    }

    // GA-PAR-22: a trashed client cannot be booked (403 CLIENT_TRASHED,
    // same shape as the PAR-04 CLIENT_BLOCKED refusal below).
    if (driver.deletedAt) {
      res.status(403).send('CLIENT_TRASHED: This client is trashed and cannot be booked.')
      return
    }

    // GA-PAR-04: blocked-client guard. A client whose workflow status is
    // blocked, or who is blacklisted, cannot be booked; nothing persists.
    // R8-13 (D4) — the same rule is shared with checkout, update,
    // updateStatus reactivation and confirmReservation via
    // clientBookableRefusal; the exclusion is deliberate policy, not
    // an omission.
    if (driver.clientStatus === bookcarsTypes.ClientStatus.Blocked || driver.blacklisted === true) {
      res.status(403).send('CLIENT_BLOCKED: This client is blocked and cannot be booked.')
      return
    }

    // Eligibility warning/override (owner+manager complete power,
    // recorded who/when; counter staff cannot override).
    const eligWarnings = eligibilityWarnings(driver as { birthDate?: Date, licenseExpiry?: Date }, (vehicle as { minimumAge?: number }).minimumAge, new Date(bookingInput.to), new Date(bookingInput.from))
    const eligOverride = (body as { eligibilityOverride?: { reason?: unknown } }).eligibilityOverride
    let eligibilityOverrideRecord: bookcarsTypes.Booking['eligibilityOverride']
    if (eligWarnings.length > 0) {
      const role = req.agency?.role || (sessionUser.type === bookcarsTypes.UserType.Supplier ? bookcarsTypes.AgencyRole.Owner : undefined)
      const canOverride = sessionUser.type === bookcarsTypes.UserType.Admin
        || role === bookcarsTypes.AgencyRole.Owner || role === bookcarsTypes.AgencyRole.Manager
      const overrideReason = typeof eligOverride?.reason === 'string' ? eligOverride.reason.trim() : ''
      if (!canOverride || overrideReason.length < 3) {
        res.status(409).send(`ELIGIBILITY_WARNING: ${eligWarnings.join('; ')}. An Owner or Manager may allow it with eligibilityOverride.reason (recorded who/when).`)
        return
      }
      eligibilityOverrideRecord = { reasons: eligWarnings, reason: overrideReason.slice(0, 1000), by: sessionUser._id.toString(), at: new Date() }
    }

    // GA-PAR-10: overlap-exception gate — evaluated before anything is
    // persisted, so a refused exception (403/400) leaves no trace.
    const overlapGate = await resolveOverlapExceptionGate(
      req,
      { _id: String(sessionUser?._id || ''), type: sessionUser?.type },
      supplierId,
      bookingInput.overlapException,
    )
    if (!overlapGate.ok) {
      res.status(overlapGate.status).send(overlapGate.message)
      return
    }

    // R36 (gap-hunt #1): date-block override gate - same
    // Owner/Manager + reason rule as the overlap exception.
    // Without it, a staff create over an agency closure or car
    // block 409s in the availability helper like checkout does.
    const dateBlockGate = await resolveOverlapExceptionGate(
      req,
      { _id: String(sessionUser?._id || ''), type: sessionUser?.type },
      supplierId,
      bookingInput.dateBlockOverride,
      'dateBlock',
    )
    if (!dateBlockGate.ok) {
      res.status(dateBlockGate.status).send(dateBlockGate.message)
      return
    }

    const fromDate = new Date(bookingInput.from)
    const toDate = new Date(bookingInput.to)
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
      res.status(400).send('Invalid rental dates')
      return
    }
    // Opfix27 A - date-only midnight placeholder refused at the API
    // too (admin Create already refused it); a real agreed 00:00
    // needs confirmMidnightTimes: true.
    const createMidnightError = unconfirmedMidnightError({
      from: fromDate, to: toDate,
      confirmed: (body as { confirmMidnightTimes?: unknown }).confirmMidnightTimes === true,
    })
    if (createMidnightError) {
      res.status(400).send(createMidnightError)
      return
    }
    // GH-16 — same past-pickup rule as checkout/amend. A staff-created
    // booking starts Pending/Draft; back-dating is refused unless the
    // carve-out decision (see Decisions) creates a role-gated exception.
    const todayStart = casablancaTodayStart()
    if (fromDate < todayStart) {
      res.status(400).send('CREATE_PAST_FROM: The pickup date cannot be in the past.')
      return
    }
    // R10-C06 — the booking settings are enforced server-side
    // (they were UI-only before): lead time, minimum duration
    // and the pickup/drop-off hour window.
    // Staff create (walk-in/WhatsApp/phone): lead-time exempt, see
    // validateBookingWindow. Checkout/search keep the lead time.
    const windowError = await validateBookingWindow(fromDate, toDate, { exemptLeadTime: true })
    if (windowError) {
      res.status(400).send(windowError)
      return
    }


    // R18 — staff create is server-repriced exactly like checkout: car
    // pricing + options + one-way fee. A lower total is only possible as
    // an explicit discountAmount with a reason; an arbitrary caller
    // price (including 0) is never stored.
    const supplierForPricing = await User.findById(supplierId).select('priceChangeRate').lean()
    const serverBasePrice = bookcarsHelper.calculateTotalPrice(
      vehicle as unknown as bookcarsTypes.Car,
      fromDate,
      toDate,
      supplierForPricing?.priceChangeRate || 0,
      {
        cancellation: bookingInput.cancellation,
        amendments: bookingInput.amendments,
        theftProtection: bookingInput.theftProtection,
        collisionDamageWaiver: bookingInput.collisionDamageWaiver,
        fullInsurance: bookingInput.fullInsurance,
        additionalDriver: bookingInput.additionalDriver,
      },
    )
    const createReturnSettings = await AgencyReturnSettings.findOne({ supplier: supplierId }).select('oneWayFee deliveryFee collectionFee').lean()
    const createOneWayFee = pickupLocationId !== dropOffLocationId ? Number(createReturnSettings?.oneWayFee || 0) : 0
    // Delivery-to-customer / collection-from-customer (22 Dec 2026):
    // staff tick the leg, type the address (home/hotel/airport) and
    // may edit the fee; an untouched fee falls back to the agency
    // default, else 0. Fees fold into the server price exactly like
    // the one-way fee, so receivable/invoice/unpaid labels cover them.
    const createDelivery = parseDeliveryLeg('delivery', bookingInput.delivery, createReturnSettings?.deliveryFee)
    if (!createDelivery.ok) {
      res.status(400).send(createDelivery.message)
      return
    }
    const createCollection = parseDeliveryLeg('collection', bookingInput.returnCollection, createReturnSettings?.collectionFee)
    if (!createCollection.ok) {
      res.status(400).send(createCollection.message)
      return
    }
    const serverPrice = Number((Number(serverBasePrice || 0) + createOneWayFee + createDelivery.leg.fee + createCollection.leg.fee).toFixed(2))
    // R36 money growth — extras + promo, server-priced lines. The
    // caller sends extra ids/quantities and a promo CODE only; any
    // amount travelling with them is dropped by parseExtraSelections
    // / never read. Stock + cap are re-checked atomically inside
    // the save lock below; this pass prices the lines.
    const createRentalDays = Math.max(1, bookcarsHelper.days(fromDate, toDate))
    const createSelections = parseExtraSelections((body as { extraSelections?: unknown }).extraSelections)
    if (!createSelections) {
      res.status(400).send('EXTRA_SELECTION: Extra selections must be ids with a quantity of 1-10.')
      return
    }
    const createExtras = await resolveExtras({
      supplierId, selections: createSelections, rentalDays: createRentalDays, from: fromDate, to: toDate,
    })
    if (!createExtras.ok) {
      res.status(createExtras.code === 'EXTRA_OUT_OF_STOCK' ? 409 : 400).send(extrasRefusalMessage(createExtras.code))
      return
    }
    const createGrossPrice = Number((serverPrice + createExtras.total).toFixed(2))
    const createPromoResult = await resolvePromo({
      supplierId,
      rawCode: (body as { promoCode?: unknown }).promoCode,
      carId,
      carCategory: (vehicle as { range?: string }).range,
      rentalDays: createRentalDays,
      eligibleAmount: createGrossPrice,
      driverId: driver._id.toString(),
    })
    if (!createPromoResult.ok) {
      res.status(400).send(promoRefusalMessage(createPromoResult.code))
      return
    }
    const createPromo: ResolvedPromo | null = createPromoResult.promo
    const createPromoDiscount = createPromo?.discountAmount || 0
    // R29 — money ceiling on the server-computed total too: a car
    // price / priceChangeRate fat-finger must not mint an absurd
    // contract even though the caller never typed the total.
    if (exceedsMoneyCeiling(createGrossPrice, env.BASE_CURRENCY)) {
      res.status(400).send('AMOUNT_TOO_LARGE: The computed booking price exceeds the maximum amount (10000000 MAD-equivalent). Check the car price and agency price settings.')
      return
    }
    const discountAmountRaw = (body as { discountAmount?: unknown }).discountAmount
    const discountReasonRaw = (body as { discountReason?: unknown }).discountReason
    const discountAmount = discountAmountRaw === undefined || discountAmountRaw === null ? 0 : (typeof discountAmountRaw === 'number' ? discountAmountRaw : Number.NaN)
    if (!Number.isFinite(discountAmount) || discountAmount < 0 || discountAmount > createGrossPrice - createPromoDiscount) {
      res.status(400).send('DISCOUNT_AMOUNT: A discount must be a number between 0 and the server-computed price.')
      return
    }
    if (discountAmount > 0 && (typeof discountReasonRaw !== 'string' || discountReasonRaw.trim().length < 3 || discountReasonRaw.trim().length > 1000)) {
      res.status(400).send('DISCOUNT_REASON: A staff discount requires an explicit discount amount and a reason of 3 to 1000 characters.')
      return
    }
    const staffPrice = Number((createGrossPrice - createPromoDiscount - discountAmount).toFixed(2))
    // R36 — the approval aggregate guards the TOTAL reduction: a
    // promo code must not become a way to stack a staff discount
    // past the threshold unnoticed.
    const totalReduction = Number((createPromoDiscount + discountAmount).toFixed(2))
    // Caller-supplied price is ignored entirely: the stored price is the
    // server total minus an explicit discount (amount + reason above).
    // Charging less without those fields is impossible, and a stale
    // client-side total can never silently become the contract price.
    // Full-SAAS 2026-12-24 (Track C): anti-splitting — repeated
    // just-under-threshold discounts in one agency-day aggregate.
    const discountDayStart = new Date(); discountDayStart.setUTCHours(0, 0, 0, 0)
    const priorDiscountsToday = totalReduction > 0
      ? await Booking.aggregate([
        { $match: { supplier: new mongoose.Types.ObjectId(supplierId), createdAt: { $gte: discountDayStart }, deletedAt: null, status: { $nin: [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void] } } },
        { $project: { discount: { $max: [0, { $subtract: [{ $ifNull: ['$originalPrice', '$price'] }, '$price'] }] } } },
        { $group: { _id: null, total: { $sum: '$discount' } } },
      ]).then((rows) => Number(rows[0]?.total || 0)).catch(() => 0)
      : 0
    if (totalReduction > 0 && approvalRequiredWithAggregate(totalReduction, priorDiscountsToday, 10000)) {
      const gate = await findLatestApproval(supplierId, 'booking', carId)
      if (!gate || gate.status !== bookcarsTypes.ApprovalDecision.Approved || (gate.amount || 0) < totalReduction) {
        // No booking exists yet to anchor an approval subject to; the
        // threshold rule is retained by refusing until an Owner/Manager
        // creates the booking at full price and discounts via update
        // (where the approval queue anchors on the booking), or an
        // approved discount for this car covers it.
        // 2026-12-22 owner ruling: only the owner principal may
        // self-approve a >= threshold discount at create (no booking
        // exists yet to anchor a queue request; the discount amount +
        // reason are stored on the booking as the audit record). A
        // Manager discount this size must go through the approval
        // queue: create at full price, then discount via update
        // where the owner decides - the manager's second person.
        const ownerSelfDiscount = req.agency?.role === bookcarsTypes.AgencyRole.Owner
          && sessionUser.type !== bookcarsTypes.UserType.Admin
          && req.agency?.supplierId === supplierId
        if (!ownerSelfDiscount) {
          res.status(409).send(`DISCOUNT_APPROVAL_REQUIRED: A discount of ${totalReduction} ${env.BASE_CURRENCY} needs owner approval first. Create the booking at full price, then apply the discount via update so the owner can approve it.`)
          return
        }
      }
    }
    // R18 — link a platform customer to the booking agency on first use.
    if (!driver.supplier) {
      await User.updateOne({ _id: driver._id, supplier: { $exists: false } }, { $set: { supplier: supplierId } })
      await User.updateOne({ _id: driver._id, supplier: null }, { $set: { supplier: supplierId } })
    }

    // GA-PAR-07: resolve the apporteur snapshot BEFORE persisting. The
    // agent must belong to this agency (a foreign agent id is refused
    // here, never silently accepted); the payload may carry a per-contract
    // override (mode/value), otherwise the agent's default applies; the
    // amount is computed server-side from the rental total (the booking
    // price on this path) and the rental day count.
    let agentSnapshot
    if (bookingInput.agent) {
      const resolvedAgent = await resolveBookingAgentSnapshot(
        supplierId,
        bookingInput.agent as { agent?: unknown, mode?: unknown, value?: unknown },
        staffPrice,
        helper.daysOrZero(fromDate, toDate),
      )
      if (!resolvedAgent.ok) {
        res.status(400).send(resolvedAgent.error)
        return
      }
      agentSnapshot = resolvedAgent.snapshot
    }

    // R3 B6 — premium caution > 5,000: Owner/Manager + recorded
    // reason honours the explicit per-car caution; counter capped.
    const depositRole = req.agency?.role || (sessionUser.type === bookcarsTypes.UserType.Supplier ? bookcarsTypes.AgencyRole.Owner : undefined)
    const resolvedDeposit = resolveDepositAmount(
      Number((Number(vehicle.deposit || 0) * (1 + (supplierForPricing?.priceChangeRate || 0) / 100)).toFixed(2)),
      {
        role: depositRole,
        reason: (body as { depositOverride?: { reason?: unknown } }).depositOverride?.reason,
        by: sessionUser._id.toString(),
        franchiseAmount: (vehicle as { franchiseAmount?: number }).franchiseAmount,
      },
    )
    if (resolvedDeposit.overrideRequired) {
      res.status(409).send(`CAUTION_OVERRIDE_REQUIRED: This car's caution exceeds the standard ${DEPOSIT_MAX} cap. An Owner or Manager may honour it with depositOverride.reason (warning recorded who/when); counter staff stay capped at ${DEPOSIT_MAX}.`)
      return
    }

    let additionalDriverId: string | undefined
    if (bookingInput.additionalDriver && body.additionalDriver) {
      // R15 — additional-driver allowlist (no caller-chosen _id).
      const { fullName, email, phone, birthDate } = body.additionalDriver as {
        fullName?: string, email?: string, phone?: string, birthDate?: Date | string
      }
      // Opfix27 B - additional-driver phone must be plausible.
      if (!phoneChangeAllowed(phone, undefined) || !phone?.trim()) {
        res.status(400).send(INVALID_PHONE_MESSAGE)
        return
      }
      const additionalDriver = new AdditionalDriver({ fullName, email, phone, birthDate })
      await additionalDriver.save()
      additionalDriverId = additionalDriver._id.toString()
    }

    // R15 (auth P1-2) — booking-create allowlist. The old
    // `...bookingInput` spread let staff forge _id, reference,
    // lifecycle, onlineSignature, cancellationRecord,
    // depositSettlement, closeWithBalance, signingNonce, trash,
    // payBalancePaymentIntentId, dispute state and every other
    // server-owned field. Only the staff-create fields below are
    // caller-set; the rest default or are stamped by their flows.
    const booking = new Booking({
      status: bookingInput.status,
      // Full-SAAS 2026-12-24 (Track B, reversible default): a staff-
      // entered reservation IS the staff confirmation (WhatsApp/phone/
      // walk-in), so it is born Confirmed and reserves the car —
      // Pending+Draft reserved nothing and the website could sell the
      // car underneath. Website bookings still wait for staff confirm.
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: defaultPaymentDueBy(fromDate),
      channel: bookingInput.channel || bookcarsTypes.BookingChannel.WhatsApp,
      depositMethod: bookingInput.depositMethod,
      insurance: insuranceSnapshot(vehicle as never, bookingInput),
      eligibilityOverride: eligibilityOverrideRecord,
      depositOverride: resolvedDeposit.override,
      price: staffPrice,
      originalPrice: createGrossPrice,
      promo: createPromo ? {
        promoId: createPromo.promoId,
        code: createPromo.code,
        kind: createPromo.kind,
        value: createPromo.value,
        discountAmount: createPromoDiscount,
      } : undefined,
      extras: createExtras.lines,
      pricingBreakdown: buildPricingLines({
        breakdownLines: bookcarsHelper.calculatePriceBreakdown(
          vehicle as unknown as bookcarsTypes.Car, fromDate, toDate,
          supplierForPricing?.priceChangeRate || 0,
          {
            cancellation: bookingInput.cancellation,
            amendments: bookingInput.amendments,
            theftProtection: bookingInput.theftProtection,
            collisionDamageWaiver: bookingInput.collisionDamageWaiver,
            fullInsurance: bookingInput.fullInsurance,
            additionalDriver: bookingInput.additionalDriver,
          },
        ).lines,
        baseTotal: Number(serverBasePrice || 0),
        priceChangeRate: supplierForPricing?.priceChangeRate || 0,
        oneWayFee: createOneWayFee,
        deliveryFee: createDelivery.leg.fee,
        collectionFee: createCollection.leg.fee,
        extraLines: createExtras.lines,
        promo: createPromo ? { code: createPromo.code, discountAmount: createPromoDiscount } : null,
        staffDiscount: discountAmount,
      }).lines,
      oneWayFee: createOneWayFee,
      delivery: createDelivery.leg,
      returnCollection: createCollection.leg,
      cancellation: !!bookingInput.cancellation,
      amendments: !!bookingInput.amendments,
      theftProtection: !!bookingInput.theftProtection,
      collisionDamageWaiver: !!bookingInput.collisionDamageWaiver,
      fullInsurance: !!bookingInput.fullInsurance,
      additionalDriver: !!bookingInput.additionalDriver,
      supplier: supplierId,
      car: carId,
      driver: driver._id,
      pickupLocation: pickupLocationId,
      dropOffLocation: dropOffLocationId,
      from: fromDate,
      to: toDate,
      _additionalDriver: additionalDriverId,
      sessionId: undefined,
      paymentIntentId: undefined,
      customerId: undefined,
      paypalOrderId: undefined,
      expireAt: undefined,
      isDeposit: false,
      isPayedInFull: false,
      // P0 2026-12-18 — staff bookings carry a financial snapshot at
      // creation (rental total + clamped quoted deposit + one-way fee),
      // so editing the car later never rewrites what this contract
      // owes and a date-only amend can never zero the deposit.
      financialSnapshot: {
        version: 1,
        baseCurrency: env.BASE_CURRENCY,
        paymentCurrency: env.BASE_CURRENCY,
        mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
        rentalTotal: staffPrice,
        oneWayFee: createOneWayFee,
        deliveryFee: createDelivery.leg.fee,
        collectionFee: createCollection.leg.fee,
        extrasTotal: createExtras.total,
        promoDiscount: createPromoDiscount,
        depositAmount: resolvedDeposit.amount,
        amountDueNow: 0,
        amountDueNowInPaymentCurrency: 0,
        quotedAt: new Date(),
        fxRate: 1,
        fxSource: 'identity',
        fxAt: new Date(),
      },
      agent: agentSnapshot,
      // GA-PAR-10: never trust a client-shaped exception record — the
      // record is stamped below only when a conflict was actually
      // bypassed under the gate above.
      overlapException: undefined,
      dateBlockOverride: undefined,
    })

    // GA-PAR-10: with a gated exception the helper bypasses
    // booking-vs-booking conflicts only (maintenance still throws) and
    // reports the conflicting booking; the exception record is then
    // persisted on the booking itself. If nothing actually conflicted
    // (e.g. a blockOnPay=false car), no record is stamped — an exception
    // that excepts nothing would be audit noise.
    let overlapConflictingBookingId: string | undefined
    let dateBlockOverrideBlockId: string | undefined
    // O-02 - when an exception reason was supplied, run the FULL
    // check explicitly first so a maintenance conflict (never
    // excepted) is discovered for the exception stamp; the explicit
    // R9-60 check below runs only the booking-vs-booking leg.
    if (overlapGate.reason) {
      await checkBookingAvailability(booking, [booking._id], {
        allowOverlapException: true,
        onBookingConflict: (conflictingBookingId) => {
 overlapConflictingBookingId = conflictingBookingId
},
      })
    }
    // R9-60 - the booking-vs-booking check runs on EVERY create (and
    // also blocks on a live Pending booking), so a conflicting create
    // 409s here instead of surfacing later at confirm time. The check
    // and the save run under one per-car lock (the checkout TOCTOU
    // pattern), so two overlapping creates fired at once serialise:
    // exactly one wins. R10 overlap round - the save leg re-runs the
    // FULL check (a staff booking is born Confirmed and reserves the
    // car), so downtime/maintenance/document conflicts also 409 at
    // create; the old a-note "draft creatable over downtime" design
    // died with born-Confirmed. A gated exception still bypasses
    // booking-vs-booking conflicts only and is stamped below when a
    // conflict was actually found.
    // GH-15 / R3-04 - the reference is allocated inside
    // saveBookingWithAvailability, after its internal re-check, so a
    // refused create burns no number (a save-time failure still can).
    // R36 — the per-extra lock keys serialise stock check + save
    // for the same extra; the promo cap itself is atomic in Mongo
    // (redeemPromo), so concurrent creates cannot oversell either.
    await withCarLock([carId, ...createSelections.map((selection) => `extra:${selection.extraId}`)], async () => {
      let reservation: PromoReservation | null = null
      try {
        const stockCheck = await resolveExtras({
          supplierId, selections: createSelections, rentalDays: createRentalDays, from: fromDate, to: toDate,
        })
        if (!stockCheck.ok) {
          throw new PricingLineConflictError(stockCheck.code, extrasRefusalMessage(stockCheck.code))
        }
        if (createPromo) {
          reservation = await redeemPromo(createPromo, supplierId, driver._id.toString())
          if (!reservation) {
            throw new PricingLineConflictError('PROMO_EXHAUSTED', promoRefusalMessage('PROMO_EXHAUSTED'))
          }
          booking.promo = { ...booking.promo, redeemedAt: new Date() } as never
        }
        await checkBookingAvailability(booking, [booking._id], {
          allowOverlapException: !!overlapGate.reason,
          includePendingBookings: true,
          bookingConflictsOnly: true,
          onBookingConflict: (conflictingBookingId) => {
   overlapConflictingBookingId = conflictingBookingId
  },
        })
        await saveBookingWithAvailability(booking, {
          skipCarLock: true,
          allowOverlapException: !!overlapGate.reason,
          onBookingConflict: (conflictingBookingId) => {
   overlapConflictingBookingId = conflictingBookingId
  },
          allowDateBlockOverride: !!dateBlockGate.reason,
          onDateBlockOverride: (blockId) => {
            dateBlockOverrideBlockId = blockId
          },
        })
      } catch (lockErr) {
        // The booking never saved: return the redemption so a
        // refused create does not burn the customer's code.
        await releasePromoReservation(reservation)
        throw lockErr
      }
    })
    if (overlapGate.reason && overlapConflictingBookingId) {
      booking.overlapException = {
        reason: overlapGate.reason,
        authorisedBy: new mongoose.Types.ObjectId(sessionUser._id),
        authorisedAt: new Date(),
        conflictingBooking: new mongoose.Types.ObjectId(overlapConflictingBookingId),
      }
      await booking.save()
    }
    if (dateBlockGate.reason && dateBlockOverrideBlockId) {
      booking.dateBlockOverride = {
        reason: dateBlockGate.reason,
        authorisedBy: new mongoose.Types.ObjectId(sessionUser._id),
        authorisedAt: new Date(),
        block: new mongoose.Types.ObjectId(dateBlockOverrideBlockId),
      }
      await booking.save()
    }
    // GA-PAR-05: auto-draft invoice (idempotent, never throws, draft only).
    await ensureDraftInvoice(booking)
    res.json(booking)
  } catch (err) {
    // GA-PAR-10: availability conflicts surface as 409 on create too,
    // matching checkout/update/updateStatus (previously the generic 400
    // below swallowed BookingConflictError on this funnel only).
    if (err instanceof BookingConflictError || err instanceof PricingLineConflictError) {
      res.status(409).send(err.message)
      return
    }
    logger.error(`[booking.create] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Notify a supplier or admin.
 *
 * @async
 * @param {env.User} driver
 * @param {string} bookingId
 * @param {env.User} user
 * @param {boolean} notificationMessage
 * @returns {void}
 */
export const notify = async (driver: env.User, bookingId: string, user: env.User, notificationMessage: string, displayId?: string) => {
  // notification — the stored row keeps the ObjectId (booking link), but
  // the human-facing message / mail subject shows the reference when the
  // caller knows it (A NEW, W4b: a raw ObjectId in a subject is unreadable).
  const message = `${driver.fullName} ${notificationMessage} ${displayId || bookingId}.`
  const notification = new Notification({
    user: user._id,
    message,
    booking: bookingId,
  })

  await notification.save()
  // R24 (gap-hunt #9) - atomic $inc upsert; the find-then-save copy
  // lost counts and could throw E11000 on concurrent first rows.
  await incrementNotificationCounter(user._id)

  // mail (a phone-only record has no address to mail)
  if (user.enableEmailNotifications && user.email) {
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: user.email,
      subject: message,
      html: `<p ${emailParagraphAttrs(user.language)}>
    ${tFor(user.language, 'HELLO')}${escapeHtml(user.fullName)},<br><br>
    ${escapeHtml(message)}<br><br>
    ${escapeHtml(helper.joinURL(env.ADMIN_HOST, `update-booking?b=${bookingId}`))}<br><br>
    ${tFor(user.language, 'REGARDS')}<br>
    </p>`,
    }

    await mailHelper.sendMail(mailOptions)
  }
}

/**
 * P0 2026-12-18 — notify the CLIENT about their booking (in-app +
 * email, best-effort). Amend success / deny use this; staff notify()
 * above only reaches supplier/admin.
 */
export const notifyClientBooking = async (booking: { _id: unknown, driver?: unknown, reference?: string }, message: string): Promise<void> => {
  try {
    const driverId = typeof booking.driver === 'object' && booking.driver !== null
      ? String((booking.driver as { _id?: unknown })._id || '')
      : String(booking.driver || '')
    if (!mongoose.isValidObjectId(driverId)) {
return
}
    const driver = await User.findById(driverId).select('_id fullName email language enableEmailNotifications')
    if (!driver) {
return
}
    const notification = new Notification({ user: driver._id, message, booking: booking._id })
    await notification.save()
    await incrementNotificationCounter(driver._id)
    if (driver.enableEmailNotifications !== false && driver.email) {
      await mailHelper.sendMail({
        from: env.SMTP_FROM,
        to: driver.email,
        subject: message,
        html: emailShell({ language: driver.language, name: driver.fullName, body: message }),
      })
    }
  } catch (err) {
    logger.error('[booking.notifyClientBooking] client notification failed', err)
  }
}

/**
 * Send checkout confirmation email to driver.
 *
 * @async
 * @param {env.User} user
 * @param {env.Booking} booking
 * @param {boolean} payLater
 * @returns {unknown}
 */
export const confirm = async (user: env.User, supplier: env.User, booking: env.Booking, payLater: boolean, opts?: { dedupeKey?: string }) => {
  // Phone-only client: no confirmation email exists to send. Return
  // false (callers log-and-continue) instead of claiming a delivery
  // to an invented/absent address.
  if (!user.email) {
    return false
  }
  const { language } = user
  // F1 / W1 #2: upstream's 7-locale map, plus `ar` (Gestion Auto added an
  // Arabic UI but location values are conventionally en/fr/es — a bare
  // `fr ? fr-FR : en-US` map formats every other language as US English).
  const locales: Record<string, string> = { fr: 'fr-FR', de: 'de-DE', es: 'es-ES', pt: 'pt-PT', it: 'it-IT', zh: 'zh-CN', ja: 'ja-JP', ar: 'ar-MA' }
  const locale = locales[language] || 'en-US'
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    month: 'long',
    year: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    timeZone: env.TIMEZONE,
  }
  const from = booking.from.toLocaleString(locale, options)
  const to = booking.to.toLocaleString(locale, options)
  const car = await Car.findById(booking.car).populate<{ supplier: env.User }>('supplier')
  if (!car) {
    logger.info(`Car ${booking.car} not found`)
    return false
  }
  const pickupLocation = await Location.findById(booking.pickupLocation).populate<{ values: env.LocationValue[] }>('values')
  if (!pickupLocation) {
    logger.info(`Pick-up location ${booking.pickupLocation} not found`)
    return false
  }

  const pickupLocationName = resolveLocationTranslation(pickupLocation.values, language)
  const dropOffLocation = await Location.findById(booking.dropOffLocation).populate<{ values: env.LocationValue[] }>('values')
  if (!dropOffLocation) {
    logger.info(`Drop-off location ${booking.pickupLocation} not found`)
    return false
  }
  const dropOffLocationName = resolveLocationTranslation(dropOffLocation.values, language)

  // GH-38b: amounts come from getContractReceivable, never recomputed
  // from booking.price (deposits are never netted against rent).
  const receivable = await getContractReceivable(booking)
  const holdDeadline = payLater && booking.expireAt
    ? booking.expireAt.toLocaleString(locale, options)
    : null

  let contractFile: string | null = null
  if (supplier.contracts && supplier.contracts.length > 0) {
    contractFile = supplier.contracts.find((c) => c.language === user.language)?.file || null
    if (!contractFile) {
      contractFile = supplier.contracts.find((c) => c.language === 'en')?.file || null
    }
  }

  const mailOptions: SendMailOptions = {
    from: env.SMTP_FROM,
    to: user.email,
    subject: `${tFor(user.language, 'BOOKING_CONFIRMED_SUBJECT_PART1')} ${booking.reference || booking._id} ${tFor(user.language, 'BOOKING_CONFIRMED_SUBJECT_PART2')}`,
    html:
      `<p ${emailParagraphAttrs(user.language)}>
        ${tFor(user.language, 'HELLO')}${escapeHtml(user.fullName)},<br><br>
        ${!payLater ? `${tFor(user.language, 'BOOKING_CONFIRMED_PART1')} ${escapeHtml(booking.reference || booking._id)} ${tFor(user.language, 'BOOKING_CONFIRMED_PART2')}`
        + '<br><br>' : ''}
        ${tFor(user.language, 'BOOKING_CONFIRMED_PART3')}${escapeHtml(car.supplier.fullName)}${tFor(user.language, 'BOOKING_CONFIRMED_PART4')}${escapeHtml(pickupLocationName)}${tFor(user.language, 'BOOKING_CONFIRMED_PART5')}`
      + `${escapeHtml(from)} ${tFor(user.language, 'BOOKING_CONFIRMED_PART6')}`
      + `${escapeHtml(car.name)}${tFor(user.language, 'BOOKING_CONFIRMED_PART7')}`
      + `<br><br>${tFor(user.language, 'BOOKING_AMOUNT_RENT_TOTAL')}${receivable.rentalTotalInclVat} ${receivable.currency}<br>`
      + `${tFor(user.language, 'BOOKING_AMOUNT_DEPOSIT')}${receivable.refundableDeposit} ${receivable.currency}<br>`
      + `${tFor(user.language, 'BOOKING_AMOUNT_ALREADY_PAID')}${receivable.postedPayments + receivable.depositPayments} ${receivable.currency}<br>`
      + (receivable.outstandingBalance > 0
        ? `${tFor(user.language, 'BOOKING_AMOUNT_DUE_AT_PICKUP')}${receivable.outstandingBalance} ${receivable.currency}<br>`
        : `${tFor(user.language, 'BOOKING_AMOUNT_NOTHING_DUE')}<br>`)
      + (holdDeadline ? `${tFor(user.language, 'BOOKING_AMOUNT_HOLD_EXPIRES')}${escapeHtml(holdDeadline)}.<br>` : '')
      + (payLater ? `${tFor(user.language, 'BOOKING_AMOUNT_PAY_CASH_OR_WIRE')}<br>` : '')
      + `<br><br>${tFor(user.language, 'BOOKING_CONFIRMED_PART8')}<br><br>`
      + `${tFor(user.language, 'BOOKING_CONFIRMED_PART9')}${escapeHtml(car.supplier.fullName)}${tFor(user.language, 'BOOKING_CONFIRMED_PART10')}${escapeHtml(dropOffLocationName)}${tFor(user.language, 'BOOKING_CONFIRMED_PART11')}`
      + `${escapeHtml(to)} ${tFor(user.language, 'BOOKING_CONFIRMED_PART12')}`
      + `<br><br>${tFor(user.language, 'BOOKING_CONFIRMED_PART13')}<br><br>${tFor(user.language, 'BOOKING_CONFIRMED_PART14')}${escapeHtml(env.FRONTEND_HOST)}<br><br>
        ${tFor(user.language, 'BOOKING_CONFIRMED_PART15')}<a href="${escapeHtml(env.FRONTEND_HOST)}/booking-lookup">${escapeHtml(env.FRONTEND_HOST)}/booking-lookup</a><br><br>
        ${tFor(user.language, 'REGARDS')}<br>
        </p>`,
  }

  if (contractFile) {
    const file = path.join(env.CDN_CONTRACTS, contractFile)
    if (await helper.pathExists(file)) {
      mailOptions.attachments = [{ path: file }]
    }
  }

  // R2-B02 - the confirmation email is claimed in the delivery log
  // (dedupe `confirmation:<bookingId>`, channel email, recipient
  // driver), so a failed send is visible in the Reminders log and
  // re-sendable - instead of a log line only. The send itself is
  // unchanged (same mailOptions, same attachment). Returns true only
  // when the mail actually went out; a duplicate claim (already sent)
  // returns false, and both callers already log-and-continue on false.
  const delivered = await deliverNotification(String(supplier._id), {
    templateKey: 'booking.confirmation' as bookcarsTypes.NotificationTemplateKey,
    subjectType: 'booking',
    subjectId: String(booking._id),
    dedupeKey: opts?.dedupeKey || `confirmation:${booking._id}`,
    channel: 'email',
    recipient: user._id,
    subject: mailOptions.subject,
    body: mailOptions.html as string,
  }, async () => {
    const info = await mailHelper.sendMail(mailOptions)
    return info?.messageId as string | undefined
  })
  return delivered
}

/**
 * F1 / W3 P-2 — split a verified provider checkout into its rent and deposit
 * legs, per ADR-001's deposit separation. Posting the whole `amountDueNow`
 * as Rent threw OVERPAYMENT in Full mode (rent cap is `rentalTotal`) and
 * misclassified the deposit as rent in Deposit mode. Each leg posts under
 * its own purpose with its own idempotency key.
 *
 * @param {env.BookingFinancialSnapshot} snapshot
 * @returns {{ rent: number, deposit: number }}
 */
const splitProviderCheckoutAmounts = (snapshot: bookcarsTypes.BookingFinancialSnapshot) => {
  const amountDueNow = snapshot.amountDueNow
  const rentalTotal = snapshot.rentalTotal
  const depositAmount = snapshot.depositAmount
  // F1 fix-up / W4 GAP-07 residual (§2.2): the deposit leg is validated
  // against its cap HERE, before any posting. Previously only the
  // Full-mode rent leg was checked, so on an inconsistent snapshot the
  // rent leg could post and the deposit leg then throw OVERPAYMENT —
  // leaving a posted RentalPayment row on a Void booking (standalone path)
  // while the caller refunded the provider. The split now never returns
  // a deposit leg that exceeds its cap. (The Rental-mode rent leg is the
  // first leg, so an over-cap throw there cannot orphan a row, and the
  // ledger still enforces its cap. Remainder, follow-up: a throw after
  // the legs post — e.g. a missing car/driver — still leaves posted legs
  // on the rolled-back booking; that needs posted-leg cleanup in the
  // standalone rollback, not a cap check.)
  if (snapshot.mode === bookcarsTypes.CheckoutPaymentMode.Deposit) {
    if (amountDueNow > depositAmount) {
      throw new Error('Snapshot amountDueNow exceeds the deposit amount in Deposit mode')
    }
    return { rent: 0, deposit: amountDueNow }
  }
  if (snapshot.mode === bookcarsTypes.CheckoutPaymentMode.Full) {
    if (amountDueNow < rentalTotal) {
      throw new Error('Snapshot amountDueNow is below the rental total in Full mode')
    }
    if (amountDueNow - rentalTotal > depositAmount) {
      throw new Error('Snapshot deposit exceeds the deposit amount in Full mode')
    }
    return { rent: rentalTotal, deposit: amountDueNow - rentalTotal }
  }
  // R6-12 — Rental pays the rent in full: require equality within
  // rounding (0.01), mirroring the Deposit/Full guards above. The
  // fall-through used to return any amountDueNow unchecked: a short
  // snapshot posted a short rent leg and flipped the booking to Paid
  // with rent still owed and no hold, refund, or alert. The throw
  // happens before any leg posts, so an inconsistent snapshot
  // refunds/holds instead of confirming short.
  if (Math.abs(amountDueNow - rentalTotal) > 0.01) {
    throw new Error('Snapshot amountDueNow does not equal the rental total in Rental mode')
  }
  return { rent: amountDueNow, deposit: 0 }
}

/** Finalize a booking only after an external provider has verified payment.
 *
 * `options.allowExpired` is for background reconciliation only (webhook /
 * sweeper via checkoutReconciliation.finalizeOrRefund): those paths only
 * ever see bookings whose `expireAt` has already passed, so the live-booking
 * guard below would refuse every one of them. The browser return paths
 * (checkCheckoutSession / checkPayPalOrder / confirmPaymentIntent) do not
 * pass it, so a customer returning after expiry still cannot resurrect a
 * dead booking. Car-availability conflicts are still enforced either way. */
/**
 * R8-500 — a paid checkout whose car / supplier / driver / location
 * rows no longer exist can never finalise. Thrown by
 * finalizePaidCheckoutBooking BEFORE any status flip or ledger leg
 * posts (previously a missing car/driver threw mid-transaction after
 * the legs posted, and a missing supplier/location silently
 * finalised). Browser controllers refund the provider payment and
 * answer 400; reconciliation refunds via its generic path. Deliberately
 * NOT a BookingConflictError: a conflict is held for retry, a missing
 * member is terminal.
 */
export class MissingBookingMemberError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MissingBookingMemberError'
  }
}

export const finalizePaidCheckoutBooking = async (
  booking: env.Booking,
  provider: 'stripe' | 'paypal',
  reference: string,
  options?: { allowExpired?: boolean },
) => {
  const snapshot = booking.financialSnapshot
  if (!snapshot || !reference) {
    throw new Error('Verified payment requires a booking snapshot and provider reference')
  }
  const { rent: rentAmount, deposit: depositAmount } = splitProviderCheckoutAmounts(snapshot)

  // R10 admin/provider — a replayed callback for a booking this exact
  // provider reference already paid is idempotent, never a refund:
  // return false so every caller takes its already-finalised branch
  // (200 / already-finalized), exactly as confirmPaymentIntent's
  // early replay check does. This must precede the R8-500 member
  // check below: a car/supplier/driver deleted AFTER payment made
  // the replay throw MissingBookingMemberError, and the browser
  // controllers refunded a legitimate paid booking and answered 400.
  // A paid booking under a DIFFERENT reference is a second payment
  // and still falls through to the member check / refund paths.
  const alreadyPaidReference = provider === 'stripe' ? booking.paymentIntentId : booking.paypalOrderId
  if (isPaidStatus(booking.status) && alreadyPaidReference === reference) {
    return false
  }

  // R8-500: every member the finalisation touches must still exist,
  // checked before the transaction so a refusal posts no legs and
  // flips no status.
  const memberId = (value: unknown) => ((value as { _id?: unknown })?._id ?? value) as string | undefined
  // A falsy id is missing, never exists({ _id: undefined }) — Mongoose
  // strips undefined and exists({}) would match any row.
  const memberExists = async (model: typeof Car | typeof User | typeof Location, value: unknown) => {
    const id = memberId(value)
    return id ? model.exists({ _id: id } as never) : null
  }
  const [carExists, supplierExists, driverExists, pickupExists, dropOffExists] = await Promise.all([
    memberExists(Car, booking.car),
    memberExists(User, booking.supplier),
    memberExists(User, booking.driver),
    memberExists(Location, booking.pickupLocation),
    memberExists(Location, booking.dropOffLocation),
  ])
  const missingMembers = [
    ...(carExists ? [] : ['car']),
    ...(supplierExists ? [] : ['supplier']),
    ...(driverExists ? [] : ['driver']),
    ...(pickupExists ? [] : ['pickupLocation']),
    ...(dropOffExists ? [] : ['dropOffLocation']),
  ]
  if (missingMembers.length > 0) {
    throw new MissingBookingMemberError(`Booking ${booking._id} is missing required ${missingMembers.join(', ')}`)
  }

  const originalStatus = booking.status
  const originalExpireAt = booking.expireAt
  const originalLifecycle = booking.lifecycle
  let saved = false

  const runFinalization = async (session?: mongoose.ClientSession) => {
    if (provider === 'stripe') {
booking.paymentIntentId = reference
} else {
booking.paypalOrderId = reference
}
    booking.expireAt = undefined
    // F4 / W1 #5 — a provider-verified payment confirms the contract:
    // the lifecycle middle finally has a producer. Only a Draft (or
    // legacy lifecycle-less) booking is confirmed here; a booking that
    // already advanced is left alone. The pay-later half of the middle
    // is produced by refreshBookingPaymentStatus (manual/cash
    // confirmation to Paid); a pay-later booking is NOT confirmed at
    // checkout creation — it is still unpaid, and confirming it there
    // would let it bypass the handover payment gate (W1 #11). The
    // approvals-queue producer half stays GATED (#41, GAPS.md §5).
    if (!booking.lifecycle || booking.lifecycle === bookcarsTypes.ContractLifecycle.Draft) {
      // User ruling 18 Dec 2026: a website reservation is confirmed by
      // staff even when it is already paid. Payment finalises the money
      // (status + ledger below, expireAt cleared so the car stays held)
      // but the lifecycle stays Draft until staff confirmReservation —
      // handover therefore cannot happen before a human confirms.
      booking.lifecycle = bookcarsTypes.ContractLifecycle.Draft
      // NEW-P2-02 (LIFE-08) — the common online case: a Deposit-mode
      // checkout pays the deposit, leaves the rent owed, and confirms
      // here. Without a deadline the booking never gets the 48h
      // escalation or the past-due flag. Stamp the default (7 days
      // before pickup / immediate inside 7 days) when none is set.
      if (!booking.paymentDueBy) {
        booking.paymentDueBy = defaultPaymentDueBy(booking.from)
      }
    }
    booking.status = snapshot.mode === bookcarsTypes.CheckoutPaymentMode.Deposit
      ? bookcarsTypes.BookingStatus.Deposit
      : snapshot.mode === bookcarsTypes.CheckoutPaymentMode.Full
        ? bookcarsTypes.BookingStatus.PaidInFull
        : bookcarsTypes.BookingStatus.Paid

    saved = await saveBookingWithAvailability(booking, {
      expectedStatus: bookcarsTypes.BookingStatus.Void,
      requireExpireAt: !options?.allowExpired,
      ...(session ? { session } : {}),
    })
    if (!saved) {
return
}

    // F1 / W3 P-2: one ledger posting per purpose, same transaction (or
    // same non-transactional run). A Full-mode checkout posts the rent leg
    // against the rent cap and the deposit leg against the deposit cap, so
    // it no longer throws OVERPAYMENT; a Deposit-mode checkout posts the
    // deposit as Deposit, not Rent.
    //
    // F2 / W4 GAP-10: each leg also stores its provider-settled leg
    // (payment currency) so the ledger reconciles to the provider
    // settlement exactly. The base-currency amount/currency still post
    // under the existing purpose caps (ledger invariant — the settled leg
    // is informational and never enters the recorded totals). The settled
    // rent leg is the base leg × the snapshot FX rate (2dp); the deposit
    // leg takes the remainder so the settled legs sum to the provider
    // total exactly. Snapshots written before F2 carry no fxRate; the
    // ratio of the two stored amounts is the fallback (exact for
    // same-currency snapshots).
    const settledFxRate = snapshot.fxRate && snapshot.fxRate > 0
      ? snapshot.fxRate
      : (snapshot.amountDueNow > 0 ? snapshot.amountDueNowInPaymentCurrency / snapshot.amountDueNow : 1)
    // R6-25 — a lone leg takes the FULL total: when the other
    // leg never posts, the rounding remainder has no leg to absorb
    // it, so the single leg must be exact itself (a one-cent loss
    // otherwise leaves the booking a cent short of paid in full).
    // The only-deposit case was already exact (the remainder goes
    // to the deposit leg); the only-rent case lost the cent.
    const settledRentAmount = rentAmount > 0
      ? (depositAmount > 0 ? Number((rentAmount * settledFxRate).toFixed(2)) : Number(snapshot.amountDueNowInPaymentCurrency.toFixed(2)))
      : 0
    const settledDepositAmount = depositAmount > 0
      ? (rentAmount > 0 ? Number((snapshot.amountDueNowInPaymentCurrency - settledRentAmount).toFixed(2)) : Number(snapshot.amountDueNowInPaymentCurrency.toFixed(2)))
      : 0
    const postLeg = async (purpose: bookcarsTypes.RentalPaymentPurpose, amount: number) => {
      await postProviderPayment({
        bookingId: booking._id.toString(),
        date: new Date(),
        amount,
        currency: snapshot.baseCurrency,
        provider,
        providerReference: reference,
        actorId: booking.driver?.toString(),
        note: `Verified ${provider} checkout payment`,
        // R8-500: booking-scoped key. The reference-only key made a
        // second booking finalising under a previously-used provider
        // reference throw DUPLICATE_IDEMPOTENCY_KEY (the Stripe
        // deposit 500: finalisation failed and the legit payment was
        // refunded). The provider metadata/invoice checks already bind
        // a payment to its booking; the ledger key only needs to make
        // THIS booking's replay idempotent.
        idempotencyKey: `${provider}-checkout-${booking._id}-${reference}-${purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? 'deposit' : 'rent'}`,
        purpose,
        settledAmount: purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? settledDepositAmount : settledRentAmount,
        settledCurrency: snapshot.paymentCurrency,
        fxRate: settledFxRate,
        fxSource: snapshot.fxSource,
        fxAt: snapshot.fxAt,
        ...(session ? { session } : {}),
      })
    }
    if (rentAmount > 0) {
      await postLeg(bookcarsTypes.RentalPaymentPurpose.Rent, rentAmount)
    }
    if (depositAmount > 0) {
      await postLeg(bookcarsTypes.RentalPaymentPurpose.Deposit, depositAmount)
    }

    // F1 / W4 GAP-06: the trip count and the guest-account expiry are part
    // of the paid finalisation, so they move inside the same transaction
    // (or non-transactional run) as the status + ledger post. Previously
    // they ran after `confirm()` and were skipped whenever the email
    // failed, leaving a paid guest's account TTL-deletable.
    const carQuery = Car.findById(booking.car)
    if (session) {
      carQuery.session(session)
    }
    const car = await carQuery
    if (!car) {
      throw new Error(`Car ${booking.car} not found`)
    }
    car.trips += 1
    await car.save(session ? { session } : undefined)

    const userQuery = User.findById(booking.driver)
    if (session) {
      userQuery.session(session)
    }
    const user = await userQuery
    if (!user) {
      throw new Error(`Driver ${booking.driver} not found`)
    }
    user.expireAt = undefined
    await user.save(session ? { session } : undefined)
  }

  // F1 / W4 GAP-07: `withTransaction` unconditionally fails on a standalone
  // mongod (no replica set) — every paid checkout threw after the money was
  // taken. Reuse the ledger's `supportsTransactions()` guard: transaction
  // when available, else the locked non-transactional path. Without a
  // transaction the booking status is already flipped when the ledger post
  // runs, so a post failure restores Void + expireAt (compensating
  // rollback) before the error reaches the caller, which refunds.
  if (supportsTransactions()) {
    const session = await mongoose.startSession()
    try {
      await session.withTransaction(() => runFinalization(session))
    } finally {
      await session.endSession()
    }
  } else {
    try {
      await runFinalization()
    } catch (err) {
      if (saved) {
        try {
          booking.status = originalStatus
          booking.expireAt = originalExpireAt
          booking.lifecycle = originalLifecycle
          await booking.save()
        } catch (rollbackError) {
          logger.error('[booking.finalizePaidCheckoutBooking] Failed to roll back booking after ledger failure', rollbackError)
        }
        // R6-22 — the rent/deposit legs were already posted (by
        // idempotency key) before the throw, so the rollback also
        // deletes them: without this, the rolled-back booking
        // keeps money it never finalised. Best effort — a cleanup
        // failure logs, it never masks the original error.
        try {
          const legs = await RentalPayment.deleteMany({ idempotencyKey: { $in: [`${provider}-checkout-${booking._id}-${reference}-rent`, `${provider}-checkout-${booking._id}-${reference}-deposit`] } })
          if (legs.deletedCount) {
            logger.info(`[booking.finalizePaidCheckoutBooking] Rollback deleted ${legs.deletedCount} posted leg(s) for booking ${booking._id}`)
          }
        } catch (cleanupErr) {
          logger.error(`[booking.finalizePaidCheckoutBooking] Rollback leg cleanup failed for booking ${booking._id}`, cleanupErr)
        }
      }
      throw err
    }
  }

  if (!saved) {
return false
}

  // GA-PAR-05: the booking is finalised (expireAt cleared inside the
  // transaction) — auto-draft its invoice. Idempotent and never throws,
  // so a replayed finalisation still yields exactly one draft.
  await ensureDraftInvoice(booking)

  // F1 / W4 GAP-06: the confirmation email and the notifications must
  // never fail a paid booking. The money is settled and the ledger posted
  // at this point; a failing mailer is logged, not thrown (upstream
  // behaviour). The customer keeps a paid booking even if the email fails.
  const supplier = await User.findById(booking.supplier)
  const user = await User.findById(booking.driver)
  if (!supplier || !user) {
    logger.error(`[booking.finalizePaidCheckoutBooking] Supplier or driver not found for paid booking ${booking._id}`)
  } else {
    try {
      if (!(await confirm(user, supplier, booking, false))) {
        logger.error(`[booking.finalizePaidCheckoutBooking] Confirmation email could not be sent for paid booking ${booking._id}`)
      }
    } catch (err) {
      logger.error(`[booking.finalizePaidCheckoutBooking] Confirmation email failed for paid booking ${booking._id}; booking stays paid`, err)
    }
    try {
      // R30: every active agency member is notified, not only the
      // supplier account — counter staff see the booking land.
      await notifyAgencyStaff({
        supplierId: supplier._id.toString(),
        actorName: user.fullName,
        messageKey: 'BOOKING_PAID_NOTIFICATION',
        bookingId: booking._id.toString(),
        displayId: booking.reference || booking._id.toString(),
      })

      const admin = !!env.ADMIN_EMAIL && (await User.findOne({ email: env.ADMIN_EMAIL, type: bookcarsTypes.UserType.Admin }))
      if (admin) {
        await notify(user, booking._id.toString(), admin, tFor(admin.language, 'BOOKING_PAID_NOTIFICATION'))
      }
    } catch (err) {
      logger.error(`[booking.finalizePaidCheckoutBooking] Post-payment notification failed for paid booking ${booking._id}; booking stays paid`, err)
    }
  }

  return true
}

// R8-01 — the paid-status set (R6-06) and the refund-state helpers now
// live in providerRefundState, shared with the reconcile path and the
// browser controllers (R7-02's local copy is gone, so the sets cannot
// drift apart again — R8-02 was exactly that drift).
/** Complete the mobile PaymentSheet flow using the provider's authoritative intent. */
export const confirmPaymentIntent = async (req: Request, res: Response) => {
  let verifiedPaymentIntentId: string | undefined
  try {
    const { bookingId, paymentIntentId } = req.body as { bookingId?: string; paymentIntentId?: string }
    if (!mongoose.isValidObjectId(bookingId) || typeof paymentIntentId !== 'string' || !paymentIntentId.startsWith('pi_')) {
      res.status(400).send('Invalid payment confirmation')
      return
    }

    const booking = await Booking.findById(bookingId)
    if (!booking) {
      const orphanPaymentIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
      if (orphanPaymentIntent.status === 'succeeded'
        && orphanPaymentIntent.metadata.bookingId === bookingId) {
        verifiedPaymentIntentId = orphanPaymentIntent.id
        // R8-20 — an already-refunded charge (dashboard refund between
        // the retrieve and this call) is a successful refund, not a 500.
        const orphanRefund = await refundSucceededIntent(stripeAPI, orphanPaymentIntent.id, `orphan-booking-${orphanPaymentIntent.id}`)
        if (orphanRefund === 'refunded') {
          res.status(410).send('Booking expired; the payment was refunded')
          return
        }
        res.status(500).send('Booking expired. Payment refund requires support review.')
        return
      }
      res.sendStatus(404)
      return
    }
    // R7-02 — only a paid status is already-finalised (R6-06 rule):
    // a Cancelled or Pending booking with this intent id has NOT
    // finalised, so it falls through to the refund path below instead
    // of answering 200 with the money kept.
    if (booking.paymentIntentId === paymentIntentId && isPaidStatus(booking.status)) {
      res.sendStatus(200)
      return
    }
    if (booking.status !== bookcarsTypes.BookingStatus.Void || !booking.expireAt) {
      // F1 fix-up / W4 GAP-05: this 409 can hide a second succeeded intent
      // (the booking was already paid through another intent, or is Void
      // with no expiry left). Refund it before answering, as the expired
      // branch does; an intent that never succeeded keeps the plain 409.
      try {
        const strayIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
        if (strayIntent.status === 'succeeded') {
          verifiedPaymentIntentId = strayIntent.id
          // R9-30 — route through refundSucceededIntent: a dashboard
          // full refund landing between the retrieve and this call
          // raises charge_already_refunded, which is a successful
          // refund (money already back), not a 500.
          const strayRefund = await refundSucceededIntent(stripeAPI, strayIntent.id, `refund-${strayIntent.id}-mismatch`)
          if (strayRefund !== 'refunded') {
            logger.error('[booking.confirmPaymentIntent] Failed to refund payment for booking not awaiting payment', new Error(`refund result: ${strayRefund}`))
            res.status(500).send('Booking is not awaiting payment. Payment refund requires support review.')
            return
          }
          res.status(409).send('Booking is not awaiting payment; the payment was refunded. Support review is required.')
          return
        }
      } catch (err) {
        logger.error(`[booking.confirmPaymentIntent] Could not retrieve payment intent ${paymentIntentId} for booking not awaiting payment`, err)
      }
      res.status(409).send('Booking is not awaiting payment')
      return
    }

    if (booking.expireAt <= new Date()) {
      const expiredPaymentIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
      // F1 fix-up / W4 GAP-05: the booking expired, but a succeeded intent
      // took the money — refund it regardless of the metadata/attribution
      // match, before answering. The 410 stays for the intent that was
      // this booking's; a differently-attributed succeeded intent is still
      // refunded, answered 409.
      if (expiredPaymentIntent.status === 'succeeded') {
        verifiedPaymentIntentId = expiredPaymentIntent.id
        // R9-30 — refundSucceededIntent treats an already-refunded
        // charge as success (see the not-awaiting-payment branch).
        const expiredRefund = await refundSucceededIntent(stripeAPI, expiredPaymentIntent.id, `expired-booking-${expiredPaymentIntent.id}`)
        if (expiredRefund !== 'refunded') {
          logger.error('[booking.confirmPaymentIntent] Failed to refund payment for expired booking', new Error(`refund result: ${expiredRefund}`))
          res.status(500).send('Booking expired. Payment refund requires support review.')
          return
        }
        if (expiredPaymentIntent.metadata.bookingId === booking._id.toString()
          && booking.paymentIntentId === expiredPaymentIntent.id) {
          res.status(410).send('Booking expired; the payment was refunded')
          return
        }
        res.status(409).send('Booking expired; the payment was refunded. Support review is required.')
        return
      }
      res.status(409).send('Booking is not awaiting payment')
      return
    }

    const snapshot = booking.financialSnapshot
    // F1 fix-up round 2 / §8: Mongoose hydrates a missing financialSnapshot
    // as {} (truthy), so !snapshot is dead — a snapshot-less booking whose
    // intent matches would fall through to the verification below and
    // throw on snapshot.paymentCurrency, returning a bare 400 with the
    // money kept. Treat a snapshot without a numeric rental total as
    // missing (same guard as update()); the branch body already refunds a
    // succeeded intent before the 409.
    const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
    if (!hasRealSnapshot || booking.paymentIntentId !== paymentIntentId) {
      // F1 fix-up / W4 GAP-05: a succeeded client-supplied intent that is
      // not this booking's intent took the money — refund it before the
      // 409, as the verification-mismatch branch below does. An intent
      // that never succeeded keeps the plain 409.
      try {
        const unlinkedIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
        if (unlinkedIntent.status === 'succeeded') {
          // R9-30 — refundSucceededIntent treats an already-refunded
          // charge as success (see the not-awaiting-payment branch).
          const unlinkedRefund = await refundSucceededIntent(stripeAPI, unlinkedIntent.id, `refund-${unlinkedIntent.id}-mismatch`)
          if (unlinkedRefund !== 'refunded') {
            logger.error('[booking.confirmPaymentIntent] Failed to refund unlinked payment intent', new Error(`refund result: ${unlinkedRefund}`))
            res.status(500).send('Payment intent is not linked to this booking. Payment refund requires support review.')
            return
          }
          res.status(409).send('Payment intent is not linked to this booking; the payment was refunded. Support review is required.')
          return
        }
      } catch (err) {
        logger.error(`[booking.confirmPaymentIntent] Could not retrieve unlinked payment intent ${paymentIntentId}`, err)
      }
      res.status(409).send('Payment intent is not linked to this booking')
      return
    }

    const paymentIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (paymentIntent.status !== 'succeeded'
      || paymentIntent.metadata.bookingId !== booking._id.toString()
      || paymentIntent.currency.toUpperCase() !== snapshot.paymentCurrency.toUpperCase()
      || paymentIntent.amount_received !== toMinorUnits(snapshot.amountDueNowInPaymentCurrency, snapshot.paymentCurrency)) {
      // F1 / W4 GAP-05: the intent already succeeded at Stripe, so a
      // verification mismatch must not keep the money. Refund it first and
      // return a distinct manual-review code.
      if (paymentIntent.status === 'succeeded') {
        // R9-30 — refundSucceededIntent treats an already-refunded
        // charge as success (see the not-awaiting-payment branch).
        const mismatchRefund = await refundSucceededIntent(stripeAPI, paymentIntent.id, `refund-${paymentIntent.id}-mismatch`)
        if (mismatchRefund !== 'refunded') {
          logger.error('[booking.confirmPaymentIntent] Failed to refund payment after verification mismatch', new Error(`refund result: ${mismatchRefund}`))
          res.status(500).send('Payment verification failed. Payment refund requires support review.')
          return
        }
        logger.error(`[booking.confirmPaymentIntent] Payment verification failed for booking ${booking._id}: expected ${snapshot.amountDueNowInPaymentCurrency} ${snapshot.paymentCurrency}, got ${paymentIntent.amount_received} ${paymentIntent.currency}; payment refunded`)
        res.status(409).send('Payment verification failed; the payment was refunded. Support review is required.')
        return
      }
      res.status(400).send('Payment verification failed')
      return
    }

    verifiedPaymentIntentId = paymentIntent.id
    // R8-01 (D1) — share the reconcile path's refund-state gate with
    // the mobile entry point: a dashboard refund while the booking is
    // still an unfinalised Void hold must never finalise into a paid
    // booking (a refunded intent still reports `succeeded`, and its
    // amount_received never changes). A FULL refund answers `not-paid`
    // (no finalise, no new refund); a PARTIAL refund refunds the
    // remainder and answers `refunded`/409. A failed charge read
    // answers 503 (R6-02: never read as "not refunded") — no finalise
    // and no refund on a transient provider blip.
    let refundState: ChargeRefundState
    try {
      refundState = await getChargeRefundState(stripeAPI, paymentIntent)
    } catch (err) {
      logger.error('[booking.confirmPaymentIntent] Failed to read charge refund state', err)
      res.status(503).send('Payment provider unavailable; support review is required')
      return
    }
    if (refundState === 'full') {
      res.status(409).send('Payment was already refunded; the booking was not confirmed. Support review is required.')
      return
    }
    if (refundState === 'partial') {
      const remainder = await refundSucceededIntent(stripeAPI, paymentIntent.id)
      if (remainder === 'refunded') {
        res.status(409).send('Payment was partially refunded; the remaining balance was refunded. Support review is required.')
        return
      }
      if (remainder === 'failed') {
        res.status(500).send('Payment was partially refunded. Payment refund requires support review.')
        return
      }
      res.status(409).send('Payment was partially refunded; the remaining balance refund requires support review.')
      return
    }

    const finalized = await finalizePaidCheckoutBooking(booking, 'stripe', paymentIntent.id)
    if (!finalized) {
      const existingPaidBooking = await Booking.findOne({ _id: booking._id, paymentIntentId: paymentIntent.id })
      // R7-02 — only a paid status is already-finalised (R6-06 rule):
      // finalisation correctly refused a non-paid booking, so the
      // refusal is not success — any other status falls through to
      // the refund below.
      if (existingPaidBooking && isPaidStatus(existingPaidBooking.status)) {
        res.sendStatus(200)
        return
      }
      // R8-20 — an already-refunded charge is a successful refund, not
      // a 500. A genuine failure throws into the outer catch, which
      // retries with the mismatch key (as before).
      const unavailableRefund = await refundSucceededIntent(stripeAPI, paymentIntent.id, `booking-unavailable-${paymentIntent.id}`)
      if (unavailableRefund !== 'refunded') {
        throw new Error('Payment refund failed after booking unavailable')
      }
      res.status(409).send('Booking payment was already processed or availability changed')
      return
    }
    res.sendStatus(200)
  } catch (err) {
    if (err instanceof BookingConflictError) {
      if (verifiedPaymentIntentId) {
        try {
          // R8-20 — an already-refunded charge is a successful refund, not a 500.
          const conflictRefund = await refundSucceededIntent(stripeAPI, verifiedPaymentIntentId, `booking-conflict-${verifiedPaymentIntentId}`)
          if (conflictRefund !== 'refunded') {
            throw new Error('Payment refund failed after booking conflict')
          }
        } catch (refundError) {
          logger.error('[booking.confirmPaymentIntent] Failed to refund payment after booking conflict', refundError)
          res.status(500).send('Booking unavailable. Payment refund requires support review.')
          return
        }
      }
      res.status(409).send(err.message)
      return
    }
    logger.error(`[booking.confirmPaymentIntent] ${tDefault('ERROR')}`, err instanceof Error ? err.message : 'Unknown error')
    // F1 / W3 P-2a + W4 GAP-05: finalisation can throw after the provider
    // payment succeeded (e.g. a ledger OVERPAYMENT). Never return a bare
    // 400 with the money taken: if the booking did finalise despite the
    // throw, report success; otherwise refund the succeeded intent first.
    if (verifiedPaymentIntentId) {
      try {
        const { bookingId: confirmBookingId } = req.body as { bookingId?: string }
        // R7-02 — only a paid status is already-finalised (R6-06 rule):
        // a Cancelled or Pending booking found here has NOT finalised
        // despite the throw, so it falls through to the refund below
        // instead of answering 200 with the money kept.
        const paidBooking = mongoose.isValidObjectId(confirmBookingId)
          ? await Booking.findOne({ _id: confirmBookingId, paymentIntentId: verifiedPaymentIntentId, status: { $in: PAID_STATUSES } })
          : null
        if (paidBooking) {
          res.sendStatus(200)
          return
        }
        const failedIntent = await stripeAPI.paymentIntents.retrieve(verifiedPaymentIntentId)
        if (failedIntent.status === 'succeeded') {
          // R9-30 — refundSucceededIntent treats an already-refunded
          // charge as success (see the not-awaiting-payment branch); a
          // non-'refunded' result throws into the refundError catch
          // below, exactly as a throwing create did.
          const failedRefund = await refundSucceededIntent(stripeAPI, verifiedPaymentIntentId, `refund-${verifiedPaymentIntentId}-mismatch`)
          if (failedRefund !== 'refunded') {
            throw new Error(`Payment refund failed after finalisation failure (refund result: ${failedRefund})`)
          }
          res.status(409).send('Booking finalisation failed; the payment was refunded. Support review is required.')
          return
        }
      } catch (refundError) {
        logger.error('[booking.confirmPaymentIntent] Failed to refund payment after finalisation failure', refundError)
        res.status(500).send('Booking finalisation failed. Payment refund requires support review.')
        return
      }
    }
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R13-DATA-03 — retrieve the stored pay-balance intent and reuse it
 * when it is still open for the same balance (same amount/currency,
 * same booking in its metadata, client_secret present). Shared by the
 * first-read path and the lost-race path in createPayBalanceIntent,
 * so the reuse logic exists once.
 *
 * NEW-P1-02 — three outcomes, because "not reusable" and "could not
 * tell" must not be confused: 'reused' (open for this balance),
 * 'stale' (Stripe positively returned an intent that can never be
 * reused — succeeded / cancelled / wrong amount, currency or
 * booking, or no client_secret — so the atomic claim may overwrite
 * exactly this id), 'unknown' (no stored id, or the retrieve failed
 * — the stored id must NOT be overwritten, the claim keeps its
 * null-only filter and the caller 503s for a retry).
 */
type StoredPayBalanceIntentResult =
  | { kind: 'reused', clientSecret: string, paymentIntentId: string }
  | { kind: 'stale' }
  | { kind: 'unknown' }

const reuseStoredPayBalanceIntent = async (
  payBalancePaymentIntentId: string | undefined | null,
  bookingId: mongoose.Types.ObjectId | string,
  paymentCurrency: string,
  expectedMinor: number,
): Promise<StoredPayBalanceIntentResult> => {
  if (!payBalancePaymentIntentId) {
    return { kind: 'unknown' }
  }
  try {
    const existing = await stripeAPI.paymentIntents.retrieve(payBalancePaymentIntentId)
    const reusable = ['requires_payment_method', 'requires_confirmation', 'requires_action', 'processing'].includes(existing.status)
      && existing.currency.toUpperCase() === paymentCurrency
      && existing.amount === expectedMinor
      && existing.metadata?.bookingId === bookingId.toString()
    if (reusable && existing.client_secret) {
      return { kind: 'reused', clientSecret: existing.client_secret, paymentIntentId: existing.id }
    }
    return { kind: 'stale' }
  } catch (err) {
    logger.error('[booking.createPayBalanceIntent] Could not retrieve stored pay-balance intent, opening a new one', err)
    return { kind: 'unknown' }
  }
}

/**
 * R10-C02 — create a Stripe PaymentIntent for the outstanding
 * balance of a driver-owned booking, so the customer can pay the
 * balance online instead of at the counter only.
 *
 * Discipline (mirrors the checkout / confirmPaymentIntent shape):
 * - the amount is priced server-side from getContractReceivable
 *   (rent + approved charges + VAT, minus posted rent), converted
 *   to the snapshot payment currency at the snapshot FX rate;
 * - an open intent for the same balance is reused (stored id on
 *   the booking), so a double-click opens exactly one intent;
 * - a pay-later hold whose window already passed refuses 410 —
 *   the hold is dead and the sweeper will void it, so no intent
 *   is opened against it.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createPayBalanceIntent = async (req: Request, res: Response) => {
  if (!env.STRIPE_ENABLED) {
    res.status(503).send('Stripe is not configured')
    return
  }
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking id')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.sendStatus(404)
      return
    }
    // Customer-facing: only the driver may pay their own balance.
    // Staff record payments through POST /api/rental-payments.
    if (String(booking.driver) !== req.user?._id) {
      res.status(403).send('Forbidden: only the booking driver can pay its balance')
      return
    }
    if (booking.deletedAt) {
      res.sendStatus(404)
      return
    }
    if ([bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled].includes(booking.status)) {
      res.status(409).send('Booking is not awaiting payment')
      return
    }
    if (booking.expireAt && new Date(booking.expireAt) <= new Date()) {
      res.status(410).send('Booking hold expired; the payment can no longer be taken online')
      return
    }
    const receivable = await getContractReceivable(booking)
    if (receivable.outstandingBalance <= 0) {
      res.status(409).send('No outstanding balance on this booking')
      return
    }
    const snapshot = booking.financialSnapshot
    const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
    if (!hasRealSnapshot) {
      res.status(409).send('Booking has no payment snapshot; payment is at the counter only')
      return
    }
    const paymentCurrency = (snapshot.paymentCurrency || snapshot.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const fxRate = snapshot.fxRate && snapshot.fxRate > 0
      ? snapshot.fxRate
      : (snapshot.amountDueNow > 0 ? snapshot.amountDueNowInPaymentCurrency / snapshot.amountDueNow : 1)
    const amountInPaymentCurrency = Number((receivable.outstandingBalance * fxRate).toFixed(2))
    if (amountInPaymentCurrency <= 0) {
      res.status(409).send('No outstanding balance on this booking')
      return
    }
    const expectedMinor = toMinorUnits(amountInPaymentCurrency, paymentCurrency)
    // Idempotent re-create: an open intent for the same balance is
    // returned as-is (its client_secret still completes the same
    // payment); a succeeded / cancelled / mismatched one is not
    // reused — a fresh intent is opened below.
    const stored = await reuseStoredPayBalanceIntent(booking.payBalancePaymentIntentId, booking._id, paymentCurrency, expectedMinor)
    if (stored.kind === 'reused') {
      res.json({
        clientSecret: stored.clientSecret,
        paymentIntentId: stored.paymentIntentId,
        amount: amountInPaymentCurrency,
        currency: paymentCurrency,
      })
      return
    }
    // NEW-P1-02 — a stored intent Stripe positively says is stale
    // is the exact id the claim below may overwrite (see the claim
    // filter). 'unknown' keeps the old null-only claim: the stored
    // id may still be live, so it is never blindly replaced.
    const staleStoredIntentId = stored.kind === 'stale' ? booking.payBalancePaymentIntentId : null
    // R13-DATA-03 — the customer id is resolved below and stored on
    // the booking together with the intent id by the atomic claim;
    // remember the pre-existing value so the claim only writes it
    // when it actually changed.
    const customerIdBefore = booking.customerId
    const driver = await User.findById(booking.driver)
    if (!driver) {
      res.status(404).send('Driver not found')
      return
    }
    let customerId = booking.customerId
    if (!customerId) {
      // Phone-only driver: listing Stripe customers by an undefined
      // email could return (and reuse) somebody else's customer.
      const customers = driver.email
        ? await stripeAPI.customers.list({ email: driver.email })
        : { data: [] as { id: string }[] }
      const customer = customers.data[0] || await stripeAPI.customers.create({
        ...(driver.email ? { email: driver.email } : {}),
        name: driver.fullName,
        ...(driver.phone ? { phone: driver.phone } : {}),
      })
      customerId = customer.id
      booking.customerId = customer.id
      driver.customerId = customer.id
      await driver.save()
    }
    const description = bookcarsHelper.truncateString(`${env.WEBSITE_NAME} - balance for booking ${booking.reference || booking._id.toString()}`, 500)
    const intent = await stripeAPI.paymentIntents.create({
      amount: expectedMinor,
      currency: paymentCurrency.toLowerCase(),
      ...(driver.email ? { receipt_email: driver.email } : {}),
      description,
      customer: customerId,
      metadata: { bookingId: booking._id.toString(), kind: 'pay-balance' },
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
    })
    // R13-DATA-03 — claim the field atomically instead of
    // booking.save(): two concurrent creates both see no stored
    // intent and both open one; the last write used to win and the
    // first intent stayed open and payable. The conditional update
    // lets exactly one caller store its intent; the loser re-reads
    // and reuses the winner's intent (same helper as the first-read
    // path) and never returns its own. withBookingLock alone is
    // process-local and does not close the cross-process race. No
    // unique index on the field (a unique index on a nullable String
    // would need a partial filter and a migration — out of scope for
    // this P2).
    const claimSet: Record<string, unknown> = { payBalancePaymentIntentId: intent.id }
    if (booking.customerId && booking.customerId !== customerIdBefore) {
      claimSet.customerId = booking.customerId
    }
    // NEW-P1-02 — the claim also matches the provably-stale stored
    // id (equality on that one id, never a blanket overwrite): the
    // old claim failed forever once the field was non-null, so a
    // stale intent dead-ended every retry at 503. The race guard
    // still holds — two concurrent creates both name the same stale
    // id, the first claim replaces it, the second no longer matches
    // and falls into the loser path, which reuses the winner.
    const claimOr: Record<string, unknown>[] = [
      { payBalancePaymentIntentId: null },
      { payBalancePaymentIntentId: { $exists: false } },
    ]
    if (staleStoredIntentId) {
      claimOr.push({ payBalancePaymentIntentId: staleStoredIntentId })
    }
    const claimed = await Booking.findOneAndUpdate(
      { _id: booking._id, $or: claimOr },
      { $set: claimSet },
      { new: true },
    )
    if (!claimed) {
      // Lost the race: another caller stored its intent first. Re-read
      // and reuse the winner's intent (same helper as the first-read
      // path); never return the loser's intent.
      const fresh = await Booking.findById(booking._id).select('payBalancePaymentIntentId').lean()
      const winnerReused = fresh?.payBalancePaymentIntentId
        ? await reuseStoredPayBalanceIntent(fresh.payBalancePaymentIntentId, booking._id, paymentCurrency, expectedMinor)
        : null
      if (winnerReused?.kind === 'reused') {
        res.json({
          clientSecret: winnerReused.clientSecret,
          paymentIntentId: winnerReused.paymentIntentId,
          amount: amountInPaymentCurrency,
          currency: paymentCurrency,
        })
        return
      }
      // Winner's intent unretrievable (Stripe error): the loser's
      // intent must not be returned (it would be a second payable
      // intent), so refuse 503 and let the client retry — the retry
      // re-enters through the first-read reuse path and returns the
      // winner's intent. (Deviation from the spec's "fall through to
      // the existing create path once", which would return the loser's
      // intent and break the one-intent invariant; see the wave record.)
      res.status(503).send('Pay-balance intent could not be confirmed; please retry')
      return
    }
    res.json({
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      amount: amountInPaymentCurrency,
      currency: paymentCurrency,
    })
  } catch (err) {
    logger.error(`[booking.createPayBalanceIntent] ${tDefault('ERROR')}`, err instanceof Error ? err.message : 'Unknown error')
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R15-B1/B6 — the shared pay-balance settlement: verify a succeeded
 * pay-balance intent against the booking and post it, or refund it
 * when it cannot post (expired hold, unlinked intent, balance
 * already settled elsewhere, Void/Cancelled booking, amount
 * mismatch, unpostable charge remainder, ledger refusal). Shared by
 * confirmPayBalance (browser confirm) and reconcilePayBalanceIntent
 * (Stripe webhook / sweeper, via checkoutReconciliation) so the two
 * paths can never diverge: before this, the webhook treated a
 * pay-balance intent as a checkout intent and refunded it as a
 * snapshot mismatch, and the browser confirm kept the money when
 * the balance had been settled at the counter meanwhile.
 * The caller owns driver authorisation and the already-posted
 * replay check.
 */
export interface PayBalanceSettleResult {
  kind: 'posted' | 'held' | 'refunded' | 'refund-failed' | 'not-paid'
  httpStatus: number
  message: string
  payments?: unknown[]
  statusRefresh?: Awaited<ReturnType<typeof refreshBookingPaymentStatus>>
}

const settlePayBalanceIntent = async (
  booking: env.Booking,
  paymentIntentId: string,
): Promise<PayBalanceSettleResult> => {
  const refundSucceeded = async (key?: string): Promise<'refunded' | 'not-paid' | 'failed'> =>
    refundSucceededIntent(stripeAPI, paymentIntentId, key)
  // R15-B6 — a Void/Cancelled booking cannot take a balance payment
  // (createPayBalanceIntent refuses to open one); a succeeded intent
  // against it is refunded, never kept.
  if ([bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled].includes(booking.status)) {
    const intent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (intent.status === 'succeeded') {
      const refund = await refundSucceeded(`refund-${paymentIntentId}-pay-balance-mismatch`)
      if (refund === 'refunded') {
        return { kind: 'refunded', httpStatus: 409, message: 'Booking is not awaiting payment; the payment was refunded. Support review is required.' }
      }
      if (refund === 'failed') {
        return { kind: 'refund-failed', httpStatus: 500, message: 'Booking is not awaiting payment. Payment refund requires support review.' }
      }
    }
    return { kind: 'not-paid', httpStatus: 409, message: 'Booking is not awaiting payment' }
  }
  if (booking.expireAt && new Date(booking.expireAt) <= new Date()) {
    const expiredIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (expiredIntent.status === 'succeeded') {
      const expiredRefund = await refundSucceeded(`expired-pay-balance-${expiredIntent.id}`)
      if (expiredRefund === 'refunded') {
        return { kind: 'refunded', httpStatus: 410, message: 'Booking hold expired; the payment was refunded' }
      }
      if (expiredRefund === 'failed') {
        return { kind: 'refund-failed', httpStatus: 500, message: 'Booking hold expired. Payment refund requires support review.' }
      }
      return { kind: 'not-paid', httpStatus: 410, message: 'Booking hold expired; the payment can no longer be taken online' }
    }
    return { kind: 'not-paid', httpStatus: 410, message: 'Booking hold expired; the payment can no longer be taken online' }
  }
  const snapshot = booking.financialSnapshot
  const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
  if (!hasRealSnapshot || booking.payBalancePaymentIntentId !== paymentIntentId) {
    // Unlinked intent: a succeeded one took money that is not this
    // booking's pay-balance intent — refund it before the 409
    // (confirmPaymentIntent discipline).
    try {
      const unlinkedIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
      if (unlinkedIntent.status === 'succeeded') {
        const unlinkedRefund = await refundSucceeded(`refund-${unlinkedIntent.id}-pay-balance-mismatch`)
        if (unlinkedRefund === 'refunded') {
          return { kind: 'refunded', httpStatus: 409, message: 'Payment intent is not linked to this booking; the payment was refunded. Support review is required.' }
        }
        if (unlinkedRefund === 'failed') {
          logger.error('[booking.settlePayBalanceIntent] Failed to refund unlinked payment intent', new Error(`refund result: ${unlinkedRefund}`))
          return { kind: 'refund-failed', httpStatus: 500, message: 'Payment intent is not linked to this booking. Payment refund requires support review.' }
        }
      }
    } catch (err) {
      logger.error(`[booking.settlePayBalanceIntent] Could not retrieve unlinked payment intent ${paymentIntentId}`, err)
    }
    return { kind: 'not-paid', httpStatus: 409, message: 'Payment intent is not linked to this booking' }
  }
  const receivable = await getContractReceivable(booking)
  if (receivable.outstandingBalance <= 0) {
    // R15-B6 — the balance was settled elsewhere (counter cash)
    // while the intent was open: a succeeded intent is refunded
    // before answering, never kept with no ledger leg.
    const settledIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (settledIntent.status === 'succeeded'
      && settledIntent.metadata.bookingId === booking._id.toString()
      && settledIntent.metadata.kind === 'pay-balance') {
      const settledRefund = await refundSucceeded(`refund-${settledIntent.id}-pay-balance-mismatch`)
      if (settledRefund === 'refunded') {
        return { kind: 'refunded', httpStatus: 409, message: 'No outstanding balance on this booking; the payment was refunded. Support review is required.' }
      }
      if (settledRefund === 'failed') {
        return { kind: 'refund-failed', httpStatus: 500, message: 'No outstanding balance on this booking. Payment refund requires support review.' }
      }
    }
    return { kind: 'not-paid', httpStatus: 409, message: 'No outstanding balance on this booking' }
  }
  const paymentCurrency = (snapshot.paymentCurrency || snapshot.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  const fxRate = snapshot.fxRate && snapshot.fxRate > 0
    ? snapshot.fxRate
    : (snapshot.amountDueNow > 0 ? snapshot.amountDueNowInPaymentCurrency / snapshot.amountDueNow : 1)
  const amountInPaymentCurrency = Number((receivable.outstandingBalance * fxRate).toFixed(2))
  const paymentIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
  if (paymentIntent.status !== 'succeeded'
    || paymentIntent.metadata.bookingId !== booking._id.toString()
    || paymentIntent.metadata.kind !== 'pay-balance'
    || paymentIntent.currency.toUpperCase() !== paymentCurrency
    || paymentIntent.amount_received !== toMinorUnits(amountInPaymentCurrency, paymentCurrency)) {
    // A succeeded intent that disagrees with the booking is
    // refunded, never kept (confirmPaymentIntent discipline).
    if (paymentIntent.status === 'succeeded') {
      const mismatchRefund = await refundSucceeded(`refund-${paymentIntent.id}-pay-balance-mismatch`)
      if (mismatchRefund === 'refunded') {
        logger.error(`[booking.settlePayBalanceIntent] Payment verification failed for booking ${booking._id}: expected ${amountInPaymentCurrency} ${paymentCurrency}, got ${paymentIntent.amount_received} ${paymentIntent.currency}; payment refunded`)
        return { kind: 'refunded', httpStatus: 409, message: 'Payment verification failed; the payment was refunded. Support review is required.' }
      }
      logger.error('[booking.settlePayBalanceIntent] Failed to refund payment after verification mismatch')
      return { kind: 'refund-failed', httpStatus: 500, message: 'Payment verification failed. Payment refund requires support review.' }
    }
    return { kind: 'not-paid', httpStatus: 400, message: 'Payment verification failed' }
  }
  // The refund-state gate, shared with the checkout confirm path: a
  // dashboard refund while the intent was open must never post into
  // a paid booking.
  let refundState: ChargeRefundState
  try {
    refundState = await getChargeRefundState(stripeAPI, paymentIntent)
  } catch (err) {
    logger.error('[booking.settlePayBalanceIntent] Failed to read charge refund state', err)
    return { kind: 'refund-failed', httpStatus: 503, message: 'Payment provider unavailable; support review is required' }
  }
  if (refundState === 'full') {
    return { kind: 'not-paid', httpStatus: 409, message: 'Payment was already refunded; the balance was not paid. Support review is required.' }
  }
  if (refundState === 'partial') {
    const remainder = await refundSucceeded()
    if (remainder === 'refunded') {
      return { kind: 'refunded', httpStatus: 409, message: 'Payment was partially refunded; the remaining balance was refunded. Support review is required.' }
    }
    if (remainder === 'failed') {
      return { kind: 'refund-failed', httpStatus: 500, message: 'Payment was partially refunded. Payment refund requires support review.' }
    }
    return { kind: 'not-paid', httpStatus: 409, message: 'Payment was partially refunded; the remaining balance refund requires support review.' }
  }
  // Post the money: the rent leg first (capped by the remaining
  // rent allowance); a remainder is an approved charge the customer
  // is settling, posted as Charge when the Charge cap allows it. A
  // remainder that fits neither cap cannot be posted honestly —
  // refund the intent instead of keeping money the ledger cannot
  // record.
  const baseCurrency = receivable.currency.toUpperCase()
  const rentRemaining = (await getPurposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Rent)).remaining
  const rentLeg = Math.min(receivable.outstandingBalance, rentRemaining)
  const chargeLeg = Number((receivable.outstandingBalance - rentLeg).toFixed(2))
  if (chargeLeg > 0) {
    const chargeRemaining = (await getPurposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.ChargeCash)).remaining
    if (chargeLeg > chargeRemaining) {
      const unpostable = await refundSucceeded()
      if (unpostable === 'refunded') {
        return { kind: 'refunded', httpStatus: 409, message: 'Balance includes charges that must be settled at the counter; the payment was refunded. Support review is required.' }
      }
      return { kind: 'refund-failed', httpStatus: 500, message: 'Balance includes charges that must be settled at the counter. Payment refund requires support review.' }
    }
  }
  // Settled legs mirror the checkout finalisation split: a lone leg
  // takes the FULL provider total, so no cent is lost to rounding;
  // two legs split it with the remainder on Charge.
  const settledRentAmount = rentLeg > 0
    ? (chargeLeg > 0 ? Number((rentLeg * fxRate).toFixed(2)) : amountInPaymentCurrency)
    : 0
  const settledChargeAmount = chargeLeg > 0
    ? Number((amountInPaymentCurrency - settledRentAmount).toFixed(2))
    : 0
  const posted: unknown[] = []
  try {
    if (rentLeg > 0) {
      posted.push(await postProviderPayment({
        bookingId: booking._id.toString(),
        date: new Date(),
        amount: rentLeg,
        currency: baseCurrency,
        provider: 'stripe',
        providerReference: paymentIntent.id,
        actorId: booking.driver?.toString(),
        note: 'Online balance payment',
        idempotencyKey: `stripe-pay-balance-${paymentIntent.id}-rent`,
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
        settledAmount: settledRentAmount,
        settledCurrency: paymentCurrency,
        fxRate,
        fxSource: snapshot.fxSource,
        fxAt: snapshot.fxAt,
      }))
    }
    if (chargeLeg > 0) {
      posted.push(await postProviderPayment({
        bookingId: booking._id.toString(),
        date: new Date(),
        amount: chargeLeg,
        currency: baseCurrency,
        provider: 'stripe',
        providerReference: paymentIntent.id,
        actorId: booking.driver?.toString(),
        note: 'Online balance payment (approved charge, new money)',
        idempotencyKey: `stripe-pay-balance-${paymentIntent.id}-charge`,
        purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
        settledAmount: settledChargeAmount,
        settledCurrency: paymentCurrency,
        fxRate,
        fxSource: snapshot.fxSource,
        fxAt: snapshot.fxAt,
      }))
    }
  } catch (postErr) {
    // The provider took the money but the ledger refused it: refund
    // first, then answer (never a bare 400 with the money kept).
    logger.error('[booking.settlePayBalanceIntent] Ledger refused the online balance payment', postErr)
    const postRefund = await refundSucceeded()
    if (postRefund === 'refunded') {
      // R16 P1-2 — compensate any leg that DID post before the
      // failure (rent leg first, Charge leg second): the customer
      // was refunded in full, so a surviving Posted leg would read
      // Paid on money the agency no longer holds. Mirror the
      // checkout rollback (delete by idempotency key), and unlink
      // the legs from any invoice the posting joined so paidAmount
      // follows. Only after a successful refund: if the refund
      // failed the money is still held and the leg stays truthful.
      // Best-effort — a cleanup failure logs for support review,
      // it never masks the refund answer.
      try {
        const legKeys = [`stripe-pay-balance-${paymentIntent.id}-rent`, `stripe-pay-balance-${paymentIntent.id}-charge`]
        const legs = await RentalPayment.find({ idempotencyKey: { $in: legKeys } }).select('_id').lean()
        if (legs.length > 0) {
          const legIds = legs.map((leg) => leg._id)
          const linkedInvoices = await Invoice.find({ payments: { $in: legIds } }).select('_id').lean()
          await Invoice.updateMany({ payments: { $in: legIds } }, { $pull: { payments: { $in: legIds } } })
          const deleted = await RentalPayment.deleteMany({ _id: { $in: legIds } })
          for (const invoice of linkedInvoices) {
            await recomputeInvoicePayment(invoice._id)
          }
          await syncBookingPaidInFull(booking._id.toString())
          logger.info(`[booking.settlePayBalanceIntent] Refund compensation deleted ${deleted.deletedCount} posted leg(s) for booking ${booking._id}`)
        }
      } catch (cleanupErr) {
        logger.error(`[booking.settlePayBalanceIntent] Refund compensation cleanup failed for booking ${booking._id}; posted legs may survive a full refund — support review required`, cleanupErr)
      }
      return { kind: 'refunded', httpStatus: 409, message: 'Payment could not be recorded; the payment was refunded. Support review is required.' }
    }
    return { kind: 'refund-failed', httpStatus: 500, message: 'Payment could not be recorded. Payment refund requires support review.' }
  }
  // The stored intent is spent: clear it now that its money is
  // posted, so a later balance opens a fresh intent instead of
  // tripping over this succeeded one. Guarded to this intent id and
  // best-effort: a clear failure must not fail a confirm whose
  // money is already posted (the already-posted replay check still
  // answers for a retry).
  try {
    await Booking.updateOne(
      { _id: booking._id, payBalancePaymentIntentId: paymentIntent.id },
      { $set: { payBalancePaymentIntentId: null } },
    )
  } catch (clearErr) {
    logger.error('[booking.settlePayBalanceIntent] Failed to clear spent pay-balance intent', clearErr)
  }
  // The booking status follows the ledger (Pending -> Paid with the
  // hold window cleared, Deposit -> PaidInFull). A conflict here
  // flags the posted payment for reversal — the money movement is
  // real and stays on the ledger, the booking stays unconfirmed.
  const statusRefresh = await refreshBookingPaymentStatus(booking._id)
  if (statusRefresh.conflict) {
    return { kind: 'held', httpStatus: 409, message: 'Booking could not be confirmed; the posted payment is flagged for reversal.', payments: posted, statusRefresh }
  }
  return { kind: 'posted', httpStatus: 200, message: 'Balance payment posted', payments: posted, statusRefresh }
}

/**
 * R15-B1 — server-side pay-balance reconciliation for the Stripe
 * webhook / sweeper (checkoutReconciliation): the same settlement
 * the browser confirm runs, without a browser. An already-posted
 * intent is a replay (already-posted), never a second posting.
 */
export const reconcilePayBalanceIntent = async (
  bookingId: string,
  paymentIntentId: string,
): Promise<PayBalanceSettleResult | { kind: 'already-posted', httpStatus: 200, message: string, payments: unknown[], statusRefresh: Awaited<ReturnType<typeof refreshBookingPaymentStatus>> }> => {
  const booking = await Booking.findById(bookingId)
  if (!booking) {
    const orphanIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (orphanIntent.status === 'succeeded' && orphanIntent.metadata.bookingId === bookingId) {
      const orphanRefund = await refundSucceededIntent(stripeAPI, orphanIntent.id, `orphan-pay-balance-${orphanIntent.id}`)
      if (orphanRefund === 'refunded') {
        return { kind: 'refunded', httpStatus: 410, message: 'Booking expired; the payment was refunded' }
      }
      return { kind: 'refund-failed', httpStatus: 500, message: 'Booking expired. Payment refund requires support review.' }
    }
    return { kind: 'not-paid', httpStatus: 404, message: 'Booking not found' }
  }
  const alreadyPosted = await RentalPayment.findOne({
    booking: booking._id,
    providerReference: paymentIntentId,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  }).lean()
  if (alreadyPosted) {
    const statusRefresh = await refreshBookingPaymentStatus(booking._id)
    return { kind: 'already-posted', httpStatus: 200, message: 'Balance payment already posted', payments: [alreadyPosted], statusRefresh }
  }
  if (booking.deletedAt) {
    const intent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (intent.status === 'succeeded' && intent.metadata.bookingId === bookingId) {
      const refund = await refundSucceededIntent(stripeAPI, intent.id, `orphan-pay-balance-${intent.id}`)
      if (refund === 'refunded') {
        return { kind: 'refunded', httpStatus: 410, message: 'Booking expired; the payment was refunded' }
      }
      return { kind: 'refund-failed', httpStatus: 500, message: 'Booking expired. Payment refund requires support review.' }
    }
    return { kind: 'not-paid', httpStatus: 404, message: 'Booking not found' }
  }
  return settlePayBalanceIntent(booking, paymentIntentId)
}

/**
 * R10-C02 — confirm a pay-balance PaymentIntent: verify the intent
 * against the provider (the confirmPaymentIntent discipline — a
 * succeeded intent that disagrees with the booking is refunded,
 * never kept), post the money to the ledger as a provider payment,
 * and refresh the booking payment status (Pending pay-later hold
 * -> Paid with its hold window cleared, so a hold paid online
 * before `expireAt` does not expire; Deposit -> PaidInFull).
 * The posted leg links to the booking invoice (the receipt) via
 * the ledger, exactly as a staff-posted payment does.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const confirmPayBalance = async (req: Request, res: Response) => {
  let verifiedPaymentIntentId: string | undefined
  try {
    const { id } = req.params
    const { paymentIntentId } = req.body as { paymentIntentId?: string }
    if (!mongoose.isValidObjectId(id) || typeof paymentIntentId !== 'string' || !paymentIntentId.startsWith('pi_')) {
      res.status(400).send('Invalid payment confirmation')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      // Orphan: the money was taken for a booking that is gone —
      // refund a succeeded intent before answering (same shape as
      // confirmPaymentIntent).
      const orphanIntent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
      if (orphanIntent.status === 'succeeded' && orphanIntent.metadata.bookingId === id) {
        verifiedPaymentIntentId = orphanIntent.id
        const orphanRefund = await refundSucceededIntent(stripeAPI, orphanIntent.id, `orphan-pay-balance-${orphanIntent.id}`)
        if (orphanRefund === 'refunded') {
          res.status(410).send('Booking expired; the payment was refunded')
          return
        }
        res.status(500).send('Booking expired. Payment refund requires support review.')
        return
      }
      res.sendStatus(404)
      return
    }
    if (String(booking.driver) !== req.user?._id) {
      res.status(403).send('Forbidden: only the booking driver can pay its balance')
      return
    }
    if (booking.deletedAt) {
      res.sendStatus(404)
      return
    }
    // Replay-safe: the same intent already posted (a retried
    // confirm after a dropped response) answers 200 with the
    // posted leg instead of posting twice.
    const alreadyPosted = await RentalPayment.findOne({
      booking: booking._id,
      providerReference: paymentIntentId,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }).lean()
    if (alreadyPosted) {
      const refresh = await refreshBookingPaymentStatus(booking._id)
      res.json({ payment: alreadyPosted, statusRefresh: refresh })
      return
    }
    // R15-B1/B6 — verify + post (or refund) through the shared
    // settlement the webhook reconciliation also runs.
    verifiedPaymentIntentId = paymentIntentId
    const settled = await settlePayBalanceIntent(booking, paymentIntentId)
    if (settled.kind === 'posted') {
      res.json({ payments: settled.payments, statusRefresh: settled.statusRefresh })
      return
    }
    if (settled.kind === 'held') {
      res.status(409).json({ payments: settled.payments, statusRefresh: settled.statusRefresh, reversalRequired: true })
      return
    }
    res.status(settled.httpStatus).send(settled.message)
    return
  } catch (err) {
    if (err instanceof BookingConflictError) {
      if (verifiedPaymentIntentId) {
        try {
          const conflictRefund = await refundSucceededIntent(stripeAPI, verifiedPaymentIntentId, `booking-conflict-${verifiedPaymentIntentId}`)
          if (conflictRefund !== 'refunded') {
            throw new Error('Payment refund failed after booking conflict')
          }
        } catch (refundError) {
          logger.error('[booking.confirmPayBalance] Failed to refund payment after booking conflict', refundError)
          res.status(500).send('Booking unavailable. Payment refund requires support review.')
          return
        }
      }
      res.status(409).send(err.message)
      return
    }
    logger.error(`[booking.confirmPayBalance] ${tDefault('ERROR')}`, err instanceof Error ? err.message : 'Unknown error')
    // Finalisation can throw after the provider payment succeeded:
    // if the booking did post despite the throw, report success;
    // otherwise refund the succeeded intent first.
    if (verifiedPaymentIntentId) {
      try {
        const paidPayment = await RentalPayment.findOne({
          providerReference: verifiedPaymentIntentId,
          status: bookcarsTypes.RentalPaymentStatus.Posted,
        })
        if (paidPayment) {
          const refresh = await refreshBookingPaymentStatus(paidPayment.booking)
          res.json({ payments: [paidPayment], statusRefresh: refresh })
          return
        }
        const failedIntent = await stripeAPI.paymentIntents.retrieve(verifiedPaymentIntentId)
        if (failedIntent.status === 'succeeded' && failedIntent.metadata.bookingId === req.params.id) {
          // R11-N03 — route through refundSucceededIntent: an
          // already-refunded charge is 'refunded' (409, money already
          // back), not a 500. The helper re-retrieves the intent, so
          // a 'not-paid' here means it stopped being payable between
          // the two reads — the 500 below still applies.
          const failedRefund = await refundSucceededIntent(stripeAPI, verifiedPaymentIntentId, `refund-${verifiedPaymentIntentId}-pay-balance-mismatch`)
          if (failedRefund === 'refunded') {
            res.status(409).send('Booking payment failed; the payment was refunded. Support review is required.')
            return
          }
          res.status(500).send('Booking payment failed. Payment refund requires support review.')
          return
        }
      } catch (refundError) {
        logger.error('[booking.confirmPayBalance] Failed to refund payment after finalisation failure', refundError)
        res.status(500).send('Booking payment failed. Payment refund requires support review.')
        return
      }
    }
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Complete checkout process and create Booking.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkout = async (req: Request, res: Response) => {
  // F4 / W1 #10 — orphan-cleanup tracking. These live outside the try:
  // the catch cannot see block-scoped `let`s declared inside it. Only
  // a guest account created by THIS request is ever removed — an
  // existing account matched by email is never deleted.
  let guestUserCreatedInRequest = false
  let guestUserId: string | undefined
  let guestUserLicenseFile: string | undefined
  let guestAdditionalDriverId: string | undefined
  // R7-33 — the booking was saved only after this flips: a failure
  // before it leaves a guest account with no booking behind.
  let bookingSaved = false
  try {
    let user: env.User | null
    const { body }: { body: bookcarsTypes.CheckoutPayload } = req
    const { driver } = body

    if (!body.booking) {
      throw new Error('Booking not found')
    }

    // R25 — malformed ids / non-boolean option flags are a 400,
    // never a CastError/TypeError 500 on this public surface.
    if (!mongoose.isValidObjectId(body.booking.car as string)
      || !mongoose.isValidObjectId(body.booking.pickupLocation as string)
      || !mongoose.isValidObjectId(body.booking.dropOffLocation as string)
      || hasInvalidBookingFlags(body.booking as unknown as Record<string, unknown>)) {
      res.status(400).send('Invalid booking')
      return
    }

    if (!Object.values(bookcarsTypes.CheckoutPaymentMode).some((mode) => mode === body.paymentMode)
      || !Object.values(bookcarsTypes.PaymentGateway).some((gateway) => gateway === body.paymentGateway)
      || typeof body.currency !== 'string'
      || !bookcarsHelper.checkCurrency(body.currency.toUpperCase())) {
      res.status(400).send('Invalid checkout payment selection')
      return
    }
    const paymentMode = body.paymentMode!
    const paymentGateway = body.paymentGateway!
    const paymentCurrency = body.currency.toUpperCase()
    const paymentFlow = body.paymentFlow || 'embedded'
    if (!['embedded', 'paymentSheet'].includes(paymentFlow)
      || (paymentFlow === 'paymentSheet' && paymentGateway !== bookcarsTypes.PaymentGateway.Stripe)) {
      res.status(400).send('Unsupported checkout payment flow')
      return
    }
    // Provider-disabled mode: a paid checkout through a disabled
    // gateway fails closed before any booking/guest row is created.
    // Pay-later (cash / wire / WhatsApp-confirm) is unaffected.
    if (paymentMode !== bookcarsTypes.CheckoutPaymentMode.PayLater
      && paymentGateway === bookcarsTypes.PaymentGateway.Stripe && !env.STRIPE_ENABLED) {
      res.status(503).send('Stripe is not configured')
      return
    }
    if (paymentMode !== bookcarsTypes.CheckoutPaymentMode.PayLater
      && paymentGateway === bookcarsTypes.PaymentGateway.PayPal && !env.PAYPAL_ENABLED) {
      res.status(503).send('PayPal is not configured')
      return
    }

    // GA-PAR-22: a trashed car cannot be booked from the public funnel.
    // (findById keeps the pre-existing populate typing; the trash
    // check is explicit so a trashed car reads as 'not found'.)
    const carObj = await Car.findById(body.booking.car).populate('dateBasedPrices').lean()
    if (!carObj || carObj.deletedAt) {
      res.status(400).send('Car not found')
      return
    }
    // R7-12 — a car in maintenance or stopped, or flagged unavailable,
    // is NOT bookable (mirror the admin-create enforcement): checkout
    // used to check deletedAt only, so a car flipped after search
    // still took a payment.
    if (carObj.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance) {
      res.status(403).send('CAR_NOT_BOOKABLE: This car is in maintenance and cannot be booked.')
      return
    }
    if (carObj.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped) {
      res.status(403).send('CAR_NOT_BOOKABLE: This car is stopped and cannot be booked.')
      return
    }
    if (carObj.available === false) {
      res.status(409).send('CAR_NOT_BOOKABLE: This car is not available for booking.')
      return
    }
    const supplierId = carObj.supplier.toString()
    const supplier = await User.findById(supplierId)
    if (!supplier) {
      throw new Error(`Agency ${supplierId} not found`)
    }

    if (paymentMode === bookcarsTypes.CheckoutPaymentMode.PayLater && !supplier.payLater) {
      res.status(400).send('Pay later is not available for this agency')
      return
    }

    const fromDate = new Date(body.booking.from)
    const toDate = new Date(body.booking.to)
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
      res.status(400).send('Invalid rental dates')
      return
    }
    // Opfix27 A - a date-only storefront link lands at 00:00; the
    // customer must confirm that is the real agreed time (checkout
    // checkbox) instead of the placeholder silently becoming the
    // contract hour.
    const checkoutMidnightError = unconfirmedMidnightError({
      from: fromDate, to: toDate,
      confirmed: (body as { confirmMidnightTimes?: unknown }).confirmMidnightTimes === true,
    })
    if (checkoutMidnightError) {
      res.status(400).send(checkoutMidnightError)
      return
    }
    // GH-16 — a pickup date in the past is refused at checkout, same rule
    // as the amend path (AMENDMENT_PAST_FROM): "today" is the start of the
    // current Africa/Casablanca wall day (R3-07), so a pickup later today is allowed. A checkout is a
    // new Draft booking, so no lifecycle / fromChanged condition applies.
    const todayStart = casablancaTodayStart()
    if (fromDate < todayStart) {
      res.status(400).send('CHECKOUT_PAST_FROM: The pickup date cannot be in the past.')
      return
    }
    // R10-C06 — same server-side enforcement as admin create.
    const checkoutWindowError = await validateBookingWindow(fromDate, toDate)
    if (checkoutWindowError) {
      res.status(400).send(checkoutWindowError)
      return
    }
    const carLocationIds = (carObj.locations || []).map((locationId: mongoose.Types.ObjectId | string) => locationId.toString())
    if (!carLocationIds.includes(body.booking.pickupLocation.toString())
      || !carLocationIds.includes(body.booking.dropOffLocation.toString())) {
      res.status(400).send('Pick-up and drop-off locations must be available for this vehicle')
      return
    }

    if (driver) {
      const { license } = driver
      if (supplier.licenseRequired && !license) {
        throw new Error("Driver's license required")
      }
      if (license && !isValidLicenseCapabilityFilename(path.basename(license))) {
        throw new Error('Invalid or expired license capability')
      }
      if (supplier.licenseRequired && !(await helper.pathExists(path.join(env.CDN_TEMP_LICENSES, license!)))) {
        throw new Error("Driver's license file not found")
      }

      const existingUser = await User.findOne({ email: driver.email?.toLowerCase() })

      // R15 (P2-1) — a supplier/admin/staff account can never be
      // attached as the checkout driver by email.
      if (existingUser && existingUser.type !== bookcarsTypes.UserType.User) {
        res.status(409).send('CHECKOUT_ACCOUNT_MISMATCH: This email belongs to an existing account. Sign in to that account, or correct the email address.')
        return
      }

      if (existingUser) {
        // GH-37 — an exact email match attaches the booking to that
        // account with no confirm step. A typo'd email that belongs to
        // another customer must not silently attach: the submitted name
        // and phone must also match the stored account. Returning
        // customers pass (same name + phone); a mismatch is a 409
        // telling them to sign in or correct the email.
        // R3-05 — collapse internal whitespace before comparing: a
        // double space (or tab) in the stored name vs a single space
        // typed at checkout is the same person, not a mismatch.
        const normalizeName = (value?: string | null) => (value || '').replace(/\s+/g, ' ').trim().toLowerCase()
        const submittedName = normalizeName(driver.fullName)
        const storedName = normalizeName(existingUser.fullName)
        const digits = (value?: string | null) => normalizePhone(value).replace(/\D/g, '')
        const submittedPhone = digits(driver.phone)
        const storedPhone = digits(existingUser.phone)
        const nameMatches = !!submittedName && submittedName === storedName
        const phoneMatches = !storedPhone || (!!submittedPhone && submittedPhone === storedPhone)
        if (!nameMatches || !phoneMatches) {
          res.status(409).send('CHECKOUT_ACCOUNT_MISMATCH: This email belongs to an existing account, but the name or phone number does not match it. Sign in to that account, or correct the email address.')
          return
        }
        user = existingUser
      } else {
        // New guest account: the driver details become the account, so they
        // must be complete and the driver must meet the car's minimum age.
        // (The client schema marks these fields optional; without this the
        // API accepted phoneless, birthdate-less and underage drivers.)
        const guestFullName = typeof driver.fullName === 'string' ? driver.fullName.trim() : ''
        const guestPhone = typeof driver.phone === 'string' ? driver.phone.trim() : ''
        const guestBirthDate = driver.birthDate ? new Date(driver.birthDate) : null
        if (!guestFullName || !guestPhone || !guestBirthDate || Number.isNaN(guestBirthDate.getTime())) {
          res.status(400).send('Invalid driver information')
          return
        }
        // Opfix27 B - guest account phone must be plausible, refused
        // here with a clear 400 instead of a model-save failure.
        if (!isPlausiblePhone(guestPhone)) {
          res.status(400).send(INVALID_PHONE_MESSAGE)
          return
        }
        if (carObj.minimumAge) {
          // Full-process 25 Dec 2026: age at PICKUP, not at checkout —
          // a driver who turns the minimum age before the rental
          // starts is eligible (handover checks the same basis).
          let driverAge = fromDate.getFullYear() - guestBirthDate.getFullYear()
          const monthDelta = fromDate.getMonth() - guestBirthDate.getMonth()
          if (monthDelta < 0 || (monthDelta === 0 && fromDate.getDate() < guestBirthDate.getDate())) {
            driverAge--
          }
          if (driverAge < carObj.minimumAge) {
            res.status(400).send('Driver does not meet the minimum age requirement')
            return
          }
        }
        user = new User({
          fullName: driver.fullName,
          email: typeof driver.email === 'string' ? driver.email.trim().toLowerCase() : driver.email,
          phone: driver.phone,
          birthDate: driver.birthDate,
          language: driver.language,
          type: bookcarsTypes.UserType.User,
          license: null,
          verified: false,
          blacklisted: false,
          active: false,
          signupOrigin: 'guest',
          supplier: carObj.supplier,
        })
        await user.save()
        guestUserCreatedInRequest = true
        guestUserId = user._id.toString()

        // create license
        if (license) {
          const safeLicense = path.basename(license)
          const tempLicensePath = path.resolve(env.CDN_TEMP_LICENSES, safeLicense)
          const filename = `${user._id.toString()}${path.extname(safeLicense)}`
          const destPath = path.resolve(env.CDN_LICENSES, filename)

          // security check: restrict allowed extensions
          const ext = path.extname(safeLicense)
          if (!env.allowedLicenseExtensions.includes(ext.toLowerCase())) {
            throw new Error('Invalid license file type')
          }

          if (!destPath.startsWith(path.resolve(env.CDN_LICENSES) + path.sep)) {
            throw new Error('Invalid destination path for license')
          }

          await asyncFs.rename(tempLicensePath, destPath)
          user.license = filename
          guestUserLicenseFile = filename
          await user.save()
        }

        const rawToken = await issueAccountToken(user._id, 'activate')


        const mailOptions: SendMailOptions = {
          from: env.SMTP_FROM,
          to: user.email,
          subject: tFor(user.language, 'ACCOUNT_ACTIVATION_SUBJECT'),
          html: `<p ${emailParagraphAttrs(user.language)}>
          ${tFor(user.language, 'HELLO')}${escapeHtml(user.fullName)},<br><br>
          ${tFor(user.language, 'ACCOUNT_ACTIVATION_LINK')}<br><br>
          ${escapeHtml(`${helper.joinURL(env.FRONTEND_HOST, 'activate')}/?u=${encodeURIComponent(user._id.toString())}&e=${encodeURIComponent(user.email || '')}&t=${encodeURIComponent(rawToken)}`)}<br><br>
          ${tFor(user.language, 'REGARDS')}<br>
          </p>`,
        }
        // R13-CX-05 - a failing activation mail must not fail checkout:
        // the guest account + token already exist, and the outer catch
        // would delete them (forcing a clean retry for a mail outage).
        // The activation link is re-sendable; log and continue like
        // confirm().
        try {
          await mailHelper.sendMail(mailOptions)
        } catch (mailErr) {
          logger.error(`[booking.checkout] Activation email failed for new guest ${user._id}; checkout continues, activation is re-sendable`, mailErr)
        }
      }

      body.booking.driver = user._id.toString()
    } else {
      // R15 (P2-1) — the driver-id branch used to attach ANY user
      // id (including supplier/admin) with no proof. It now
      // requires an authenticated session for that same driver
      // (verifyTokenOptional on the route); anonymous callers must
      // use the driver-object proof path above.
      const driverId = typeof body.booking.driver === 'string' ? body.booking.driver : String(body.booking.driver || '')
      if (!req.user?._id || req.user._id !== driverId) {
        res.status(403).send('CHECKOUT_DRIVER_PROOF_REQUIRED: Sign in as the driver, or provide the driver details to check out.')
        return
      }
      user = await User.findOne({ _id: driverId, type: bookcarsTypes.UserType.User })
    }

    if (!user || user.type !== bookcarsTypes.UserType.User) {
      throw new Error('Booking driver not found')
    }
    // GA-PAR-22: a trashed client cannot be booked from the public
    // funnel (covers both the existing-account-by-email branch and the
    // signed-in-driver branch above).
    if (user.type === bookcarsTypes.UserType.User && user.deletedAt) {
      res.status(403).send('CLIENT_TRASHED: This client is trashed and cannot be booked.')
      return
    }
    // R8-13 (D4) — same shared guard as create(): a blocked or
    // blacklisted client cannot check out. Both driver branches
    // resolve into `user` above, so one check covers them; it sits
    // before any booking or payment intent is created.
    if (user.type === bookcarsTypes.UserType.User) {
      const checkoutRefusal = clientBookableRefusal(user)
      if (checkoutRefusal) {
        res.status(403).send(checkoutRefusal)
        return
      }
    }
    if (!user.supplier) {
      user.supplier = supplier._id
      await user.save()
    }
    if (supplier.licenseRequired && !user!.license) {
      throw new Error("Driver's license required")
    }
    if (supplier.licenseRequired && !(await helper.pathExists(path.join(env.CDN_LICENSES, user!.license!)))) {
      throw new Error("Driver's license file not found")
    }

    // Calculate authoritative terms from agency-owned car pricing and options.
    const expectedBasePrice = bookcarsHelper.calculateTotalPrice(
      carObj as unknown as bookcarsTypes.Car,
      fromDate,
      toDate,
      supplier.priceChangeRate || 0,
      {
        cancellation: body.booking.cancellation,
        amendments: body.booking.amendments,
        theftProtection: body.booking.theftProtection,
        collisionDamageWaiver: body.booking.collisionDamageWaiver,
        fullInsurance: body.booking.fullInsurance,
        additionalDriver: body.booking.additionalDriver,
      }
    )
    const expectedBasePriceInBaseCurrency = await bookcarsHelper.convertPrice(expectedBasePrice, env.BASE_CURRENCY, env.BASE_CURRENCY)
    // R10-C11 — flat one-way fee (server-authoritative): a
    // different drop-off from pickup charges the agency's
    // configured fee, folded into the rental total so price /
    // snapshot / amountDueNow agree. No fee when the agency has
    // not configured one.
    const returnSettings = await AgencyReturnSettings.findOne({ supplier: supplier._id }).select('oneWayFee').lean()
    const oneWayFeeAmount = body.booking.pickupLocation.toString() !== body.booking.dropOffLocation.toString()
      ? Number(returnSettings?.oneWayFee || 0)
      : 0
    // R36 money growth — extras + promo, server-priced lines. The
    // customer sends extra ids/quantities and a promo CODE only;
    // amounts travelling with them are never read. Stock + cap are
    // re-checked atomically inside the save lock below.
    const checkoutRentalDays = Math.max(1, bookcarsHelper.days(fromDate, toDate))
    const checkoutSelections = parseExtraSelections((body as { extraSelections?: unknown }).extraSelections)
    if (!checkoutSelections) {
      res.status(400).send('EXTRA_SELECTION: Extra selections must be ids with a quantity of 1-10.')
      return
    }
    const checkoutExtras = await resolveExtras({
      supplierId, selections: checkoutSelections, rentalDays: checkoutRentalDays, from: fromDate, to: toDate,
    })
    if (!checkoutExtras.ok) {
      res.status(checkoutExtras.code === 'EXTRA_OUT_OF_STOCK' ? 409 : 400).send(extrasRefusalMessage(checkoutExtras.code))
      return
    }
    const grossRentalTotal = Number((expectedBasePriceInBaseCurrency + oneWayFeeAmount + checkoutExtras.total).toFixed(2))
    const checkoutPromoResult = await resolvePromo({
      supplierId,
      rawCode: (body as { promoCode?: unknown }).promoCode,
      carId: carObj._id.toString(),
      carCategory: (carObj as { range?: string }).range,
      rentalDays: checkoutRentalDays,
      eligibleAmount: grossRentalTotal,
      driverId: user._id.toString(),
    })
    if (!checkoutPromoResult.ok) {
      res.status(400).send(promoRefusalMessage(checkoutPromoResult.code))
      return
    }
    const checkoutPromo: ResolvedPromo | null = checkoutPromoResult.promo
    const checkoutPromoDiscount = checkoutPromo?.discountAmount || 0
    const rentalTotalInBaseCurrency = Number((grossRentalTotal - checkoutPromoDiscount).toFixed(2))
    // R29 — money ceiling on the checkout total (see staff create).
    if (exceedsMoneyCeiling(grossRentalTotal, env.BASE_CURRENCY)) {
      res.status(400).send('AMOUNT_TOO_LARGE: The computed booking price exceeds the maximum amount (10000000 MAD-equivalent).')
      return
    }

    // NEW-P2-01 — clamp the deposit actually charged into the
    // [1,500–5,000] MAD cap (0 stays 0: a deposit-free car stays
    // deposit-free). The stored car.deposit is the manager's override
    // and may sit outside the cap; the money taken never does.
    const depositAmount = clampDeposit(Number((Number(carObj.deposit || 0) * (1 + (supplier.priceChangeRate || 0) / 100)).toFixed(2)))
    if (paymentMode === bookcarsTypes.CheckoutPaymentMode.Deposit && depositAmount <= 0) {
      res.status(400).send('The selected deposit payment is not available')
      return
    }
    const amountDueNow = paymentMode === bookcarsTypes.CheckoutPaymentMode.PayLater ? 0
      : paymentMode === bookcarsTypes.CheckoutPaymentMode.Deposit ? depositAmount
        : paymentMode === bookcarsTypes.CheckoutPaymentMode.Full ? Number((rentalTotalInBaseCurrency + depositAmount).toFixed(2))
          : rentalTotalInBaseCurrency
    if (paymentMode !== bookcarsTypes.CheckoutPaymentMode.PayLater && amountDueNow <= 0) {
      res.status(400).send('The selected checkout amount must be greater than zero')
      return
    }
    // F2 / W4 GAP-02: the FX rate service is a live dependency — its
    // failure is a retryable provider outage, not a bad request. Answer
    // 503 (no booking is created and no money is taken at this point)
    // instead of letting the outer catch turn it into the generic 400.
    let amountDueNowInPaymentCurrency: number
    try {
      amountDueNowInPaymentCurrency = amountDueNow === 0 || paymentCurrency === env.BASE_CURRENCY.toUpperCase()
        ? amountDueNow
        : await bookcarsHelper.convertPrice(amountDueNow, env.BASE_CURRENCY.toUpperCase(), paymentCurrency)
    } catch (err) {
      logger.error('[booking.checkout] Currency conversion failed; checkout cannot be priced', err)
      res.status(503).send('Currency conversion is temporarily unavailable; please retry checkout')
      return
    }
    // F2 / W4 GAP-10: record the FX rate behind
    // amountDueNowInPaymentCurrency so the ledger's provider-settled leg
    // reconciles exactly. The rate is derived from the two converted
    // amounts (convertPrice rounds the converted total to 2dp); 1 with
    // source 'identity' when no conversion happened.
    const fxRate = amountDueNow > 0 && paymentCurrency !== env.BASE_CURRENCY.toUpperCase()
      ? Number((amountDueNowInPaymentCurrency / amountDueNow).toFixed(6))
      : 1
    const fxSource = paymentCurrency === env.BASE_CURRENCY.toUpperCase() ? 'identity' : 'easy-currencies'
    const financialSnapshot: bookcarsTypes.BookingFinancialSnapshot = {
      version: 1,
      baseCurrency: env.BASE_CURRENCY,
      paymentCurrency,
      mode: paymentMode,
      rentalTotal: rentalTotalInBaseCurrency,
      oneWayFee: oneWayFeeAmount,
      extrasTotal: checkoutExtras.total,
      promoDiscount: checkoutPromoDiscount,
      depositAmount,
      amountDueNow,
      amountDueNowInPaymentCurrency,
      quotedAt: new Date(),
      fxRate,
      fxSource,
      fxAt: new Date(),
    }

    const { language } = user

    let additionalDriverId: string | undefined
    if (body.booking.additionalDriver && body.additionalDriver) {
      const { fullName, email, phone, birthDate } = body.additionalDriver as {
        fullName?: string, email?: string, phone?: string, birthDate?: Date | string
      }
      // Opfix27 B - additional-driver phone must be plausible.
      if (!phoneChangeAllowed(phone, undefined) || !phone?.trim()) {
        res.status(400).send(INVALID_PHONE_MESSAGE)
        return
      }
      const additionalDriver = new AdditionalDriver({ fullName, email, phone, birthDate })
      await additionalDriver.save()
      additionalDriverId = additionalDriver._id.toString()
      guestAdditionalDriverId = additionalDriver._id.toString()
    }

    const isPayLater = paymentMode === bookcarsTypes.CheckoutPaymentMode.PayLater
    // GAP-C1/M1 — a pay-later booking is a live hold on the car, not an
    // open-ended reservation: it carries the 48h hold window
    // (`PAY_LATER_HOLD_EXPIRE_AT`) as `expireAt`, reserves the car
    // while the window is open, and is voided by the checkout sweeper
    // (with a notice to the customer) once it has passed. The TTL on
    // `expireAt` later deletes the abandoned record, exactly as for an
    // expired Void checkout placeholder.
    const expireAt = new Date(Date.now() + (isPayLater ? env.PAY_LATER_HOLD_EXPIRE_AT : env.BOOKING_EXPIRE_AT) * 1000)

    // GA-PAR-10: the public checkout funnel ignores any overlapException
    // payload unconditionally — the booking below is built field-by-field
    // and never copies it, so normal conflict rules apply and no
    // exception record can be persisted from checkout.
    // Delivery/collection (22 Dec 2026) is staff-set only for now: the
    // storefront location flow is agency locations, and online delivery
    // needs the operator's zone/fee ruling first — a forged delivery
    // payload here is ignored by the same allowlist construction.
    const booking = new Booking({
      supplier: supplier._id,
      car: carObj._id,
      driver: user._id,
      pickupLocation: body.booking.pickupLocation,
      dropOffLocation: body.booking.dropOffLocation,
      from: fromDate,
      to: toDate,
      status: isPayLater ? bookcarsTypes.BookingStatus.Pending : bookcarsTypes.BookingStatus.Void,
      // Channel auto-stamped: website reservations are staff-confirmed
      // even when paid (user ruling 18 Dec 2026); client never fills it.
      channel: bookcarsTypes.BookingChannel.Website,
      insurance: insuranceSnapshot(carObj as never, body.booking),
      cancellation: !!body.booking.cancellation,
      amendments: !!body.booking.amendments,
      theftProtection: !!body.booking.theftProtection,
      collisionDamageWaiver: !!body.booking.collisionDamageWaiver,
      fullInsurance: !!body.booking.fullInsurance,
      additionalDriver: !!body.booking.additionalDriver,
      _additionalDriver: additionalDriverId,
      price: rentalTotalInBaseCurrency,
      originalPrice: grossRentalTotal,
      promo: checkoutPromo ? {
        promoId: checkoutPromo.promoId,
        code: checkoutPromo.code,
        kind: checkoutPromo.kind,
        value: checkoutPromo.value,
        discountAmount: checkoutPromoDiscount,
      } : undefined,
      extras: checkoutExtras.lines,
      pricingBreakdown: buildPricingLines({
        breakdownLines: bookcarsHelper.calculatePriceBreakdown(
          carObj as unknown as bookcarsTypes.Car, fromDate, toDate,
          supplier.priceChangeRate || 0,
          {
            cancellation: body.booking.cancellation,
            amendments: body.booking.amendments,
            theftProtection: body.booking.theftProtection,
            collisionDamageWaiver: body.booking.collisionDamageWaiver,
            fullInsurance: body.booking.fullInsurance,
            additionalDriver: body.booking.additionalDriver,
          },
        ).lines,
        baseTotal: expectedBasePriceInBaseCurrency,
        priceChangeRate: supplier.priceChangeRate || 0,
        oneWayFee: oneWayFeeAmount,
        extraLines: checkoutExtras.lines,
        promo: checkoutPromo ? { code: checkoutPromo.code, discountAmount: checkoutPromoDiscount } : null,
      }).lines,
      oneWayFee: oneWayFeeAmount,
      isDeposit: paymentMode === bookcarsTypes.CheckoutPaymentMode.Deposit,
      isPayedInFull: paymentMode === bookcarsTypes.CheckoutPaymentMode.Full,
      financialSnapshot,
      sessionId: paymentGateway === bookcarsTypes.PaymentGateway.Stripe && !isPayLater && paymentFlow !== 'paymentSheet' ? undefined : randomUUID(),
      expireAt,
    })

    // Wave 1.5 (S2) — TOCTOU double-check: the availability decision
    // the customer saw (search / availability endpoint) is stale by the
    // time checkout reaches this save, and two checkouts for the same
    // car can race here. Hold the per-car lock across a fresh
    // re-check and the save, so check-then-save is one atomic step in
    // the non-transactional path (in prod the transaction already
    // serialises it; the lock is harmless there). The save skips
    // re-acquiring the lock it already holds.
    await withCarLock([carObj._id.toString(), ...checkoutSelections.map((selection) => `extra:${selection.extraId}`)], async () => {
      // R36 — stock re-check + atomic promo redemption inside the
      // same lock as the save: concurrent checkouts cannot
      // oversell an extra or a capped code. A refusal throws
      // before anything is saved (mapped to 409 in the catch).
      let reservation: PromoReservation | null = null
      try {
        const stockCheck = await resolveExtras({
          supplierId, selections: checkoutSelections, rentalDays: checkoutRentalDays, from: fromDate, to: toDate,
        })
        if (!stockCheck.ok) {
          throw new PricingLineConflictError(stockCheck.code, extrasRefusalMessage(stockCheck.code))
        }
        if (checkoutPromo) {
          reservation = await redeemPromo(checkoutPromo, supplierId, user._id.toString())
          if (!reservation) {
            throw new PricingLineConflictError('PROMO_EXHAUSTED', promoRefusalMessage('PROMO_EXHAUSTED'))
          }
          booking.promo = { ...booking.promo, redeemedAt: new Date() } as never
        }
      } catch (lockErr) {
        await releasePromoReservation(reservation)
        throw lockErr
      }
      try {
        await checkBookingAvailability(booking, [booking._id])
      } catch (availabilityErr) {
        if (checkoutPromo) {
          await releasePromoReservation({
            promoId: checkoutPromo.promoId, supplierId, driverId: user._id.toString(),
          })
        }
        throw availabilityErr
      }
      // GH-15 / R3-04 — the reference is allocated inside
      // saveBookingWithAvailability, after its internal re-check, so a
      // refused checkout burns no number (a save-time failure still can).
      // A NEW (W4b) — the paid-mode placeholder is a Void row the
      // provider-error path deletes, so it must not allocate a reference
      // number yet (finalizePaidCheckoutBooking allocates). Pay-later
      // bookings are real Pending holds and keep allocating at creation.
      try {
        await saveBookingWithAvailability(booking, { skipCarLock: true, deferReference: !isPayLater })
      } catch (saveErr) {
        // R36 — the hold never saved: return the redemption.
        if (checkoutPromo) {
          await releasePromoReservation({
            promoId: checkoutPromo.promoId, supplierId, driverId: user._id.toString(),
          })
        }
        throw saveErr
      }
    })
    bookingSaved = true

    // GA-PAR-05: only the pay-later checkout is finalised at this point.
    if (isPayLater) {
      await ensureDraftInvoice(booking)
    }

    if (!isPayLater && !user.verified) {
      user.expireAt = new Date(Date.now() + env.USER_EXPIRE_AT * 1000)
      await user.save()
    }

    let customerId: string | undefined
    let clientSecret: string | null | undefined
    let paymentIntentId: string | undefined
    if (!isPayLater && paymentGateway === bookcarsTypes.PaymentGateway.Stripe) {
      let session: Stripe.Checkout.Session | undefined
      let pendingPaymentIntent: Stripe.PaymentIntent | undefined
      try {
        // Never list Stripe customers by an undefined email (could
        // reuse somebody else's customer for a phone-only client).
        const customers = user.email
          ? await stripeAPI.customers.list({ email: user.email })
          : { data: [] as { id: string }[] }
        const customer = customers.data[0] || await stripeAPI.customers.create({
          ...(user.email ? { email: user.email } : {}),
          name: user.fullName,
          ...(user.phone ? { phone: user.phone } : {}),
        })
        const name = bookcarsHelper.truncateString(`${env.WEBSITE_NAME} - ${carObj.name}`, 250)
        const description = bookcarsHelper.truncateString(`${env.WEBSITE_NAME} - ${carObj.name} - ${fromDate.toISOString()} - ${toDate.toISOString()}`, 500)
        if (paymentFlow === 'paymentSheet') {
          pendingPaymentIntent = await stripeAPI.paymentIntents.create({
            amount: toMinorUnits(amountDueNowInPaymentCurrency, paymentCurrency),
            currency: paymentCurrency.toLowerCase(),
            ...(user.email ? { receipt_email: user.email } : {}),
            description,
            customer: customer.id,
            metadata: { bookingId: booking._id.toString() },
            automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
          })
          booking.paymentIntentId = pendingPaymentIntent.id
          paymentIntentId = pendingPaymentIntent.id
          clientSecret = pendingPaymentIntent.client_secret
        } else {
          const expiresAt = Math.floor((Date.now() / 1000) + Math.min(env.STRIPE_SESSION_EXPIRE_AT, env.BOOKING_EXPIRE_AT))
          session = await stripeAPI.checkout.sessions.create({
            ui_mode: 'embedded',
            line_items: [{
              price_data: {
                product_data: { name },
                unit_amount: toMinorUnits(amountDueNowInPaymentCurrency, paymentCurrency),
                currency: paymentCurrency.toLowerCase(),
              },
              quantity: 1,
            }],
            mode: 'payment',
            return_url: `${helper.trimEnd(env.FRONTEND_HOST, '/')}/checkout-session/{CHECKOUT_SESSION_ID}`,
            customer: customer.id,
            locale: helper.getStripeLocale(language),
            metadata: { bookingId: booking._id.toString() },
            payment_intent_data: {
              description,
              metadata: { bookingId: booking._id.toString() },
            },
            expires_at: expiresAt,
          })
          booking.sessionId = session.id
          clientSecret = session.client_secret
        }
        booking.customerId = customer.id
        await booking.save()
        customerId = customer.id
        user.customerId = customer.id
        await user.save()
      } catch (providerError) {
        if (session) {
          await stripeAPI.checkout.sessions.expire(session.id).catch((expireError) => {
            logger.error('[booking.checkout] Could not expire unlinked Stripe session', expireError)
          })
        }
        if (pendingPaymentIntent) {
          await stripeAPI.paymentIntents.cancel(pendingPaymentIntent.id).catch((cancelError) => {
            logger.error('[booking.checkout] Could not cancel unlinked Stripe payment intent', cancelError)
          })
        }
        // R36 — the placeholder is deleted: return its promo usage.
        await releasePromoForBooking(booking._id)
        await Booking.deleteOne({ _id: booking._id, status: bookcarsTypes.BookingStatus.Void }).catch((deleteError) => {
          logger.error('[booking.checkout] Could not release unpaid temporary booking', deleteError)
        })
        // A NEW (W4b) — mark the provider failure so the outer catch
        // answers a named 502 instead of a bare 'Internal Error: '.
        if (providerError && typeof providerError === 'object') {
          (providerError as { paymentProviderFailure?: boolean }).paymentProviderFailure = true
        }
        throw providerError
      }
    }

    if (isPayLater) {
      // Mark car as fully booked
      // if (env.MARK_CAR_AS_FULLY_BOOKED_ON_CHECKOUT) {
      //   await Car.updateOne({ _id: booking.car }, { fullyBooked: false })
      // }

      // Send confirmation email to customer.
      // F1 / W4 GAP-06: the pay-later booking is already saved as Pending;
      // a failing mailer must not turn the checkout into a 400. Log and
      // continue, as in finalizePaidCheckoutBooking.
      try {
        if (!(await confirm(user, supplier, booking, true))) {
          logger.error(`[booking.checkout] Confirmation email could not be sent for pay-later booking ${booking._id}`)
        }
      } catch (err) {
        logger.error(`[booking.checkout] Confirmation email failed for pay-later booking ${booking._id}`, err)
      }

      // Notify supplier + admin. F1 / W4 GAP-06: same log-and-continue rule
      // as the confirmation email — the booking is already saved.
      try {
        // R30: fan out to all active agency staff (see paid path).
        await notifyAgencyStaff({
          supplierId: supplier._id.toString(),
          actorName: user.fullName,
          messageKey: 'BOOKING_PAY_LATER_NOTIFICATION',
          bookingId: booking._id.toString(),
          displayId: booking.reference || booking._id.toString(),
        })

        // Notify admin
        const admin = !!env.ADMIN_EMAIL && (await User.findOne({ email: env.ADMIN_EMAIL, type: bookcarsTypes.UserType.Admin }))
        if (admin) {
          const message = tFor(admin.language, 'BOOKING_PAY_LATER_NOTIFICATION')
          await notify(user, booking._id.toString(), admin, message)
        }
      } catch (err) {
        logger.error(`[booking.checkout] Pay-later notification failed for booking ${booking._id}`, err)
      }
    }

    res.status(200).send({
      bookingId: booking._id.toString(),
      sessionId: booking.sessionId,
      customerId,
      clientSecret,
      paymentIntentId,
      financialSnapshot,
    } satisfies bookcarsTypes.CheckoutResult)
  } catch (err) {
    if (err instanceof PricingLineConflictError) {
      // R36 — cap/stock exhausted by a concurrent checkout: same
      // guest cleanup as a booking conflict, named 409 answer.
      if (guestUserCreatedInRequest && guestUserId) {
        try {
          if (guestUserLicenseFile) {
            await asyncFs.unlink(path.resolve(env.CDN_LICENSES, guestUserLicenseFile)).catch(() => undefined)
          }
          await Token.deleteMany({ user: new mongoose.Types.ObjectId(guestUserId) })
          await User.deleteOne({ _id: new mongoose.Types.ObjectId(guestUserId) })
        } catch (cleanupError) {
          logger.error('[booking.checkout] Could not clean up guest account after pricing conflict', cleanupError)
        }
      }
      if (guestAdditionalDriverId) {
        try {
          await AdditionalDriver.deleteOne({ _id: new mongoose.Types.ObjectId(guestAdditionalDriverId) })
        } catch (cleanupError) {
          logger.error('[booking.checkout] Could not clean up additional driver after pricing conflict', cleanupError)
        }
      }
      res.status(409).send(err.message)
      return
    }
    if (err instanceof BookingConflictError) {
      // F4 / W1 #10 — the conflict leaves the just-created guest user
      // behind with no `expireAt` (it is set only after the availability
      // save succeeds) and the activation email already sent — and the
      // additional-driver row created for it. Remove exactly what this
      // request created, best-effort and logged: the booking itself was
      // never saved (the save threw), so there is no booking row to
      // delete, and the reference was not allocated yet (GH-15: it is
      // allocated only after the availability check passes), so no number
      // is burned. A pre-existing account matched by email is untouched.
      if (guestUserCreatedInRequest && guestUserId) {
        try {
          if (guestUserLicenseFile) {
            await asyncFs.unlink(path.resolve(env.CDN_LICENSES, guestUserLicenseFile)).catch(() => undefined)
          }
          await Token.deleteMany({ user: new mongoose.Types.ObjectId(guestUserId) })
          await User.deleteOne({ _id: new mongoose.Types.ObjectId(guestUserId) })
        } catch (cleanupError) {
          logger.error('[booking.checkout] Could not clean up guest account after booking conflict', cleanupError)
        }
      }
      if (guestAdditionalDriverId) {
        try {
          await AdditionalDriver.deleteOne({ _id: new mongoose.Types.ObjectId(guestAdditionalDriverId) })
        } catch (cleanupError) {
          logger.error('[booking.checkout] Could not clean up additional driver after booking conflict', cleanupError)
        }
      }
      res.status(409).send(err.message)
      return
    }
    // R7-33 — a non-conflict failure after the guest was created
    // left the account behind with an activation email pointing at a
    // booking that was never created (the conflict branch already
    // cleaned up; this one did not). Remove exactly what this request
    // created, best-effort and logged — but only when the booking was
    // never saved.
    if (!bookingSaved) {
      if (guestUserCreatedInRequest && guestUserId) {
        try {
          if (guestUserLicenseFile) {
            await asyncFs.unlink(path.resolve(env.CDN_LICENSES, guestUserLicenseFile)).catch(() => undefined)
          }
          await Token.deleteMany({ user: new mongoose.Types.ObjectId(guestUserId) })
          await User.deleteOne({ _id: new mongoose.Types.ObjectId(guestUserId) })
        } catch (cleanupError) {
          logger.error('[booking.checkout] Could not clean up guest account after failed checkout', cleanupError)
        }
      }
      if (guestAdditionalDriverId) {
        try {
          await AdditionalDriver.deleteOne({ _id: new mongoose.Types.ObjectId(guestAdditionalDriverId) })
        } catch (cleanupError) {
          logger.error('[booking.checkout] Could not clean up additional driver after failed checkout', cleanupError)
        }
      }
    }
    // A NEW (W4b) — a non-conflict checkout failure used to surface
    // the bare 'Internal Error: ' while the real reason went only to the
    // server log. A provider failure is a 502 (nothing was taken); any
    // other failure is a named 400. Neither leaks internals.
    if ((err as { paymentProviderFailure?: boolean })?.paymentProviderFailure) {
      logger.error(`[booking.checkout] ${tDefault('CHECKOUT_PROVIDER_ERROR')}`, err instanceof Error ? err.message : 'Unknown error')
      res.status(502).send(tForRequest(req, 'CHECKOUT_PROVIDER_ERROR'))
      return
    }
    logger.error(`[booking.checkout] ${tDefault('CHECKOUT_FAILED')}`, err instanceof Error ? err.message : 'Unknown error')
    res.status(400).send(tForRequest(req, 'CHECKOUT_FAILED'))
  }
}

/**
 * Notify driver and send push notification.
 *
 * @async
 * @param {env.Booking} booking
 * @returns {void}
 */
export const notifyDriver = async (booking: env.Booking) => {
  const driver = await User.findById(booking.driver)
  if (!driver) {
    logger.info(`Driver ${booking.driver} not found`)
    return
  }

  const message = `${tFor(driver.language, 'BOOKING_UPDATED_NOTIFICATION_PART1')} ${booking.reference || booking._id} ${tFor(driver.language, 'BOOKING_UPDATED_NOTIFICATION_PART2')}`
  const notification = new Notification({
    user: driver._id,
    message,
    booking: booking._id,
  })
  await notification.save()
  await incrementNotificationCounter(driver._id)

  // mail (phone-only client: in-app notification above still lands)
  if (driver.enableEmailNotifications && driver.email) {
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: driver.email,
      subject: message,
      html: `<p ${emailParagraphAttrs(driver.language)}>
    ${tFor(driver.language, 'HELLO')}${escapeHtml(driver.fullName)},<br><br>
    ${escapeHtml(message)}<br><br>
    ${escapeHtml(helper.joinURL(env.FRONTEND_HOST, `booking?b=${booking._id}`))}<br><br>
    ${tFor(driver.language, 'REGARDS')}<br>
    </p>`,
    }
    await mailHelper.sendMail(mailOptions)
  }

  // push notification
  const pushToken = await PushToken.findOne({ user: driver._id })
  if (pushToken) {
    const { token } = pushToken
    const expo = new Expo({ accessToken: env.EXPO_ACCESS_TOKEN })

    if (!Expo.isExpoPushToken(token)) {
      logger.info(`[booking.notifyDriver] Stored push token for driver ${driver._id} is not a valid Expo push token.`)
      return
    }

    const messages: ExpoPushMessage[] = [
      {
        to: token,
        sound: 'default',
        body: message,
        data: {
          user: driver._id,
          notification: notification._id,
          booking: booking._id,
        },
      },
    ]

    // The Expo push notification service accepts batches of notifications so
    // that you don't need to send 1000 requests to send 1000 notifications. We
    // recommend you batch your notifications to reduce the number of requests
    // and to compress them (notifications with similar content will get
    // compressed).
    const chunks = expo.chunkPushNotifications(messages)
    const tickets: ExpoPushTicket[] = [];

    (async () => {
      // Send the chunks to the Expo push notification service. There are
      // different strategies you could use. A simple one is to send one chunk at a
      // time, which nicely spreads the load out over time:
      for (const chunk of chunks) {
        try {
          const ticketChunks = await expo.sendPushNotificationsAsync(chunk)

          tickets.push(...ticketChunks)

          // NOTE: If a ticket contains an error code in ticket.details.error, you
          // must handle it appropriately. The error codes are listed in the Expo
          // documentation:
          // https://docs.expo.io/push-notifications/sending-notifications/#individual-errors
          for (const ticketChunk of ticketChunks) {
            if (ticketChunk.status === 'ok') {
              logger.info(`Push notification sent: ${ticketChunk.id}`)
            } else {
              throw new Error(ticketChunk.message)
            }
          }
        } catch (error) {
          logger.error('Error while sending push notification', error)
        }
      }
    })()
  }
}

/**
 * Update Booking.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const update = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.UpsertBookingPayload } = req
    const booking = await Booking.findById(body.booking._id)

    if (booking) {
      // begin of security check
      const sessionUserId = req.user?._id
      const sessionUser = await User.findById(sessionUserId)
      const sessionAgencyId = agencySupplierId(req)
      const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
      if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User || (isAgencyUser && sessionAgencyId !== booking.supplier?.toString())) {
        logger.error(`[booking.update] Unauthorized attempt to update booking ${booking._id.toString()} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot update booking information')
        return
      }
      // end of security check

      // GA #9 slice 2 - branch scope on edit: scoped staff cannot
      // open or mutate another branch's booking (404, no leak).
      if (req.agency && !bookingInLocationScope(req.agency, booking.pickupLocation, booking.dropOffLocation)) {
        res.sendStatus(404)
        return
      }

      // GA-PAR-22: every mutation on a trashed booking refuses 409
      // TRASHED (wall sits after the agency/ownership check above,
      // before any other business validation).
      if (booking.deletedAt) {
        res.status(409).send(trashedMessage('booking'))
        return
      }

      // Wave 2.11 — a platform admin acts on a single resource here:
      // audit with the resource's agency. R2-B15 — the middleware no
      // longer logs resource-id calls, so the controller is the sole
      // logger: no selector guard (the R2-B09 guard's premise, that the
      // middleware already logged selector calls, is gone).
      if (sessionUser.type === bookcarsTypes.UserType.Admin) {
        await logAdminCrossAgencyAccess(req, [booking.supplier.toString()], 'booking:update-booking')
      }

      const bookingId = (value: string | { _id?: string } | undefined) => (typeof value === 'string' ? value : value?._id) || ''
      const submittedSupplierId = bookingId(body.booking.supplier as string | { _id?: string })
      const submittedCarId = bookingId(body.booking.car as string | { _id?: string })
      const submittedPickupLocationId = bookingId(body.booking.pickupLocation as string | { _id?: string })
      const submittedDropOffLocationId = bookingId(body.booking.dropOffLocation as string | { _id?: string })

      // Never allow a normal booking edit to transfer an agency-owned contract or link it to another agency's vehicle.
      if (submittedSupplierId !== booking.supplier.toString()
        || !mongoose.isValidObjectId(submittedCarId)
        || !mongoose.isValidObjectId(submittedPickupLocationId)
        || !mongoose.isValidObjectId(submittedDropOffLocationId)) {
        res.status(400).send('Booking agency, vehicle, or location is invalid')
        return
      }
      // GA #9 slice 2 - an edit cannot move the pickup out of the
      // editor's branch scope either.
      if (req.agency && !isLocationInScope(req.agency, submittedPickupLocationId)) {
        res.status(403).send('LOCATION_OUT_OF_SCOPE: The pickup location is outside your branch scope.')
        return
      }

      // R25 — option + deposit/paid-in-full flags must be JSON booleans.
      if (hasInvalidBookingFlags(body.booking as unknown as Record<string, unknown>, ['isDeposit', 'isPayedInFull'])) {
        res.status(400).send('Invalid booking options')
        return
      }

      // GA-PAR-22: a trashed car cannot be (re)selected on update.
      const vehicle = await Car.findOne({ _id: submittedCarId, supplier: booking.supplier, deletedAt: null }).select('_id locations available').lean()
      const carLocationIds = (vehicle?.locations || []).map((locationId: mongoose.Types.ObjectId | string) => locationId.toString())
      if (!vehicle
        || !carLocationIds.includes(submittedPickupLocationId)
        || !carLocationIds.includes(submittedDropOffLocationId)) {
        res.status(400).send('Vehicle and locations must belong to the booking agency')
        return
      }
      // R8-44 — a delisted car cannot be (re)selected through an edit
      // either: same 409 wording as checkout. Only a NEW car is
      // checked — the same-car case stays exempt (a location
      // correction on the car already booked is not a re-selection).
      if (submittedCarId !== booking.car.toString() && vehicle.available === false) {
        res.status(409).send('CAR_NOT_BOOKABLE: This car is not available for booking.')
        return
      }

      const fromDate = new Date(body.booking.from)
      const toDate = new Date(body.booking.to)
      if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
        res.status(400).send('Invalid rental dates')
        return
      }
      // Opfix27 A - moving an endpoint to a NEW midnight placeholder
      // needs confirmMidnightTimes; an unchanged stored midnight
      // never traps other-field edits.
      const updateMidnightError = unconfirmedMidnightError({
        from: fromDate, to: toDate,
        previousFrom: booking.from, previousTo: booking.to,
        confirmed: (body as { confirmMidnightTimes?: unknown }).confirmMidnightTimes === true,
      })
      if (updateMidnightError) {
        res.status(400).send(updateMidnightError)
        return
      }
      // GH-16 — same past-pickup rule as amend: only when `from` actually
      // moves, and only on a contract that has not started (Draft/Confirmed).
      if (fromDate.getTime() !== new Date(booking.from).getTime()) {
        const updateLifecycle = booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft
        if (updateLifecycle === bookcarsTypes.ContractLifecycle.Draft || updateLifecycle === bookcarsTypes.ContractLifecycle.Confirmed) {
          const todayStart = casablancaTodayStart()
          if (fromDate < todayStart) {
            res.status(400).send('UPDATE_PAST_FROM: The pickup date cannot be in the past.')
            return
          }
        }
      }

      // GA-PAR-22: reassigning the booking to a trashed client refuses
      // 403 CLIENT_TRASHED (same rule as create/checkout).
      const submittedDriverId = bookingId(body.booking.driver as string | { _id?: string })
      if (submittedDriverId && submittedDriverId !== booking.driver.toString()) {
        const newDriver = await User.findOne({ _id: submittedDriverId, type: bookcarsTypes.UserType.User }).select('_id supplier clientStatus blacklisted deletedAt').lean()
        // R15 (P2-2) — reassignment only to own-agency or platform
        // (supplier null) clients; only when the driver changes, so
        // legacy rows do not break unrelated edits.
        if (!newDriver || (newDriver.supplier && newDriver.supplier.toString() !== booking.supplier.toString())) {
          res.status(400).send('Booking customer not found')
          return
        }
        // R8-13 (D4) — the shared blocked-client guard: a blocked or
        // blacklisted driver cannot be re-assigned to a booking.
        const driverRefusal = clientBookableRefusal(newDriver)
        if (driverRefusal) {
          res.status(403).send(driverRefusal)
          return
        }
      }

      // GA-PAR-10: overlap-exception gate, same rules as create. A
      // payload whose reason matches the stored record is an echo of
      // the already-authorised exception (the admin form resubmits the
      // loaded booking), not a new exception: it continues under the
      // original stamp. A stored record with no payload also continues.
      // Anything else supplying a payload goes through the full gate
      // (Owner/Manager only, reason 3–1000) before anything persists.
      // NB: Mongoose hydrates the nested overlapException path as an
      // empty subdocument on loaded bookings, so a stored exception is
      // only real when it carries a reason — truthiness alone would
      // silently bypass every update conflict.
      // Wave 2.8 (C11) — a stored overlap exception was granted for
      // the OLD dates/car: when the dates or the car change it must
      // not carry over. It is treated as absent here (a fresh payload
      // exception still goes through the full gate below), and the
      // record is cleared on save by the existing branch.
      const termsChangedForOverlap = fromDate.getTime() !== booking.from.getTime()
        || toDate.getTime() !== booking.to.getTime()
        || submittedCarId !== booking.car.toString()
      const storedOverlapException = (!termsChangedForOverlap && booking.overlapException?.reason) ? booking.overlapException : undefined
      const rawOverlapException = (body.booking as bookcarsTypes.Booking).overlapException
      const isOverlapEcho = !!rawOverlapException && !!storedOverlapException
        && typeof rawOverlapException.reason === 'string'
        && rawOverlapException.reason === storedOverlapException.reason
      let overlapGate: OverlapExceptionGate = { ok: true }
      let overlapIsFresh = false
      if (rawOverlapException && !isOverlapEcho) {
        overlapGate = await resolveOverlapExceptionGate(
          req,
          { _id: sessionUser._id.toString(), type: sessionUser.type },
          booking.supplier.toString(),
          rawOverlapException,
        )
        if (!overlapGate.ok) {
          res.status(overlapGate.status).send(overlapGate.message)
          return
        }
        overlapIsFresh = !!overlapGate.reason
      }
      const overlapAllowed = overlapIsFresh || !!storedOverlapException

      const {
        supplier,
        car,
        driver,
        pickupLocation,
        dropOffLocation,
        from,
        to,
        status,
        cancellation,
        amendments,
        theftProtection,
        collisionDamageWaiver,
        fullInsurance,
        additionalDriver,
        price,
        isDeposit,
        isPayedInFull
      } = body.booking

      const previousStatus = booking.status
      // R9-03 — the pre-edit price: a price change on a snapshot-less
      // booking must move the Draft invoice too (below).
      const priceBeforeUpdate = Number(booking.price || 0)
      // R15-B11 — a negative (or non-finite) price inverts the
      // receivable/overpaid math and the invoice subtotal; create
      // already refuses it, update must too.
      if (price !== undefined && price !== null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || exceedsMoneyCeiling(price, env.BASE_CURRENCY))) {
        res.status(400).send('Booking price cannot be negative or exceed the maximum amount')
        return
      }
      // R15-B10 — flipping to Void with posted money strands it: no
      // cancellation record, no pending-refund row, receivable
      // excluded as Void. Void requires zero posted payments;
      // collected money leaves through the cancel workflow.
      if (status === bookcarsTypes.BookingStatus.Void && previousStatus !== bookcarsTypes.BookingStatus.Void) {
        const postedPayment = await RentalPayment.exists({
          booking: booking._id,
          $or: postedStatusOr,
        })
        if (postedPayment) {
          res.status(409).send('VOID_WITH_PAYMENTS: This booking has posted payments and cannot be voided; cancel it through the cancel workflow so the money is refunded or recorded.')
          return
        }
      }

      // Mongoose hydrates a missing financialSnapshot as {} (truthy), so the
      // lock must only apply when a real snapshot with a rental total exists;
      // otherwise every snapshot-less booking (admin-created, legacy) is
      // permanently uneditable with a misleading 409.
      const hasRealSnapshot = !!booking.financialSnapshot && typeof booking.financialSnapshot.rentalTotal === 'number'
      const snapshotTermsChanged = hasRealSnapshot && (
        bookingId(body.booking.supplier as string | { _id?: string }) !== booking.supplier.toString()
        || bookingId(body.booking.car as string | { _id?: string }) !== booking.car.toString()
        || bookingId(body.booking.pickupLocation as string | { _id?: string }) !== booking.pickupLocation.toString()
        || bookingId(body.booking.dropOffLocation as string | { _id?: string }) !== booking.dropOffLocation.toString()
        || new Date(body.booking.from).getTime() !== booking.from.getTime()
        || new Date(body.booking.to).getTime() !== booking.to.getTime()
        || Number(body.booking.price) !== booking.financialSnapshot!.rentalTotal
        || !!body.booking.cancellation !== !!booking.cancellation
        || !!body.booking.amendments !== !!booking.amendments
        || !!body.booking.theftProtection !== !!booking.theftProtection
        || !!body.booking.collisionDamageWaiver !== !!booking.collisionDamageWaiver
        || !!body.booking.fullInsurance !== !!booking.fullInsurance
        || !!body.booking.additionalDriver !== !!booking.additionalDriver
      )
      if (snapshotTermsChanged) {
        res.status(409).send('Checkout terms are locked; use a contract amendment workflow')
        return
      }

      // Delivery-to-customer / collection-from-customer (22 Dec 2026).
      // This edit door is how staff add/change a leg after creation
      // (the client calls: "bring it to the hotel instead"). Absent
      // leg = untouched; a present leg is validated and its fee delta
      // re-folds into price + snapshot below (version bump + history
      // row + draft-invoice refresh, issued invoice refuses — the
      // amendment money discipline). A cancel flip in the same submit
      // wins and the leg change is ignored.
      let deliveryUpdate: {
        delivery: ParsedDeliveryLeg
        collection: ParsedDeliveryLeg
        delta: number
        changed: boolean
      } | undefined
      const deliveryPayloadPresent = Object.prototype.hasOwnProperty.call(body.booking, 'delivery')
        || Object.prototype.hasOwnProperty.call(body.booking, 'returnCollection')
      if (deliveryPayloadPresent && status !== bookcarsTypes.BookingStatus.Cancelled) {
        const storedDelivery = storedDeliveryLeg(booking.delivery)
        const storedCollection = storedDeliveryLeg(booking.returnCollection)
        const legSettings = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).select('deliveryFee collectionFee').lean()
        const parsedDelivery = Object.prototype.hasOwnProperty.call(body.booking, 'delivery')
          ? parseDeliveryLeg('delivery', body.booking.delivery, storedDelivery.requested ? storedDelivery.fee : legSettings?.deliveryFee)
          : { ok: true as const, leg: storedDelivery }
        if (!parsedDelivery.ok) {
          res.status(400).send(parsedDelivery.message)
          return
        }
        const parsedCollection = Object.prototype.hasOwnProperty.call(body.booking, 'returnCollection')
          ? parseDeliveryLeg('collection', body.booking.returnCollection, storedCollection.requested ? storedCollection.fee : legSettings?.collectionFee)
          : { ok: true as const, leg: storedCollection }
        if (!parsedCollection.ok) {
          res.status(400).send(parsedCollection.message)
          return
        }
        const deliveryChanged = !deliveryLegsEqual(storedDelivery, parsedDelivery.leg)
        const collectionChanged = !deliveryLegsEqual(storedCollection, parsedCollection.leg)
        if (deliveryChanged || collectionChanged) {
          const legLifecycle = booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft
          // The car is already with the client (Active): the delivery
          // leg is history, but collection can still be arranged.
          // Once it is back (ReturnReview) or the contract is done,
          // both legs are history.
          if (legLifecycle === bookcarsTypes.ContractLifecycle.Completed
            || legLifecycle === bookcarsTypes.ContractLifecycle.Cancelled
            || legLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
            || (deliveryChanged && legLifecycle === bookcarsTypes.ContractLifecycle.Active)) {
            res.status(409).send('DELIVERY_LOCKED: Delivery/collection can no longer be changed on this contract (the car is already out or back).')
            return
          }
        }
        const delta = Number(((parsedDelivery.leg.fee + parsedCollection.leg.fee) - (storedDelivery.fee + storedCollection.fee)).toFixed(2))
        if (delta !== 0) {
          const activeInvoiceForDelivery = await findActiveInvoice(booking._id, booking.supplier)
          if (activeInvoiceForDelivery && activeInvoiceForDelivery.status === bookcarsTypes.InvoiceStatus.Issued) {
            res.status(409).send(`DELIVERY_ISSUED_INVOICE: Delivery/collection fee change refused because invoice ${activeInvoiceForDelivery.number} is already issued. Void the invoice first.`)
            return
          }
        }
        deliveryUpdate = {
          delivery: parsedDelivery.leg,
          collection: parsedCollection.leg,
          delta,
          changed: deliveryChanged || collectionChanged,
        }
      }

      // Wave 2.8 (C8) — a snapshot-less booking in Active / ReturnReview
      // / Completed must not have its rental terms rewritten here: the
      // dates, car and locations are history once the car is out (or
      // the contract is done). Route through a contract amendment
      // instead, like snapshot bookings do.
      // R13-LIFE-09 — the contract party is a rental term too:
      // the driver (and the supplier) join the dates/car/locations
      // lock, so neither can be swapped after handover outside the
      // amendment workflow. The supplier leg is belt-and-braces (a
      // supplier change is already refused 400 above); the driver
      // leg is the live one (a submitted driver is only present
      // when the edit form sends one).
      // Doors v2 (29 Dec 2026): Cancelled joins the lock — a closed
      // contract's dates/car/locations/driver are history. Amend is
      // the only date door and it refuses terminal contracts too.
      const lifecycleTermsChanged = [
        bookcarsTypes.ContractLifecycle.Active,
        bookcarsTypes.ContractLifecycle.ReturnReview,
        bookcarsTypes.ContractLifecycle.Completed,
        bookcarsTypes.ContractLifecycle.Cancelled,
      ].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)
        && (fromDate.getTime() !== booking.from.getTime()
          || toDate.getTime() !== booking.to.getTime()
          || submittedCarId !== booking.car.toString()
          || submittedPickupLocationId !== booking.pickupLocation.toString()
          || submittedDropOffLocationId !== booking.dropOffLocation.toString()
          || (submittedDriverId !== '' && submittedDriverId !== booking.driver.toString())
          || (submittedSupplierId !== '' && submittedSupplierId !== booking.supplier.toString()))
      if (lifecycleTermsChanged) {
        res.status(409).send('Rental terms (including driver and supplier) are locked once the contract is active; use a contract amendment workflow')
        return
      }

      // Approvals policy (owner-approved defaults 2026-11-17): a price
      // reduction (discount / price override) of 10,000 MAD or more on
      // a snapshot-less booking needs approval first - the reduction
      // cannot be saved until its queue request is approved. Snapshot
      // bookings cannot change price here at all (the lock above);
      // their price only moves through a contract amendment, which
      // re-prices from the snapshot basis and is not a discretionary
      // discount, so it is not gated. A price increase is not a
      // discount and is not gated either.
      // R8-07 — the threshold is read CUMULATIVELY against a FIXED
      // baseline (coordinator decision D2): the reduction is measured
      // from the booking's original price, not from the current
      // (already-discounted) price, so a large discount cannot be
      // structured as several small ones. The baseline is captured
      // lazily on the first reduction (originalPrice): a booking
      // reduced before this ships keeps its current price as the
      // baseline — an earlier discount escapes, unavoidable without
      // price history. A price increase never re-bases (it cannot
      // shrink the cumulative reduction).
      if (!hasRealSnapshot) {
        const baselinePrice = Number(booking.originalPrice ?? booking.price) || 0
        const newPrice = Number(price)
        const cumulativeReduction = baselinePrice - newPrice
        // R18 — a reduction below the server-repriced total for the
        // submitted car/dates/options must be an explicit discount
        // (amount matching the gap + reason). Shortening dates or
        // changing car/options reprices legitimately and is not a
        // discount; charging below that recomputed total is. The >=10k
        // cumulative approval gate below is retained unchanged.
        const updateVehicle = await Car.findOne({ _id: submittedCarId, supplier: booking.supplier, deletedAt: null }).lean()
        const updateSupplier = await User.findById(booking.supplier).select('priceChangeRate').lean()
        const updateReturnSettings = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).select('oneWayFee').lean()
        const updateOneWayFee = submittedPickupLocationId !== submittedDropOffLocationId ? Number(updateReturnSettings?.oneWayFee || 0) : 0
        // Delivery/collection fees are flat like the one-way fee: the
        // expected total carries the NEW leg fees (the submitted price
        // still carries the old ones; the delta is applied below).
        const updateLegFees = deliveryUpdate
          ? deliveryUpdate.delivery.fee + deliveryUpdate.collection.fee
          : storedDeliveryLeg(booking.delivery).fee + storedDeliveryLeg(booking.returnCollection).fee
        const expectedPrice = updateVehicle ? Number((Number(bookcarsHelper.calculateTotalPrice(
          updateVehicle as unknown as bookcarsTypes.Car, fromDate, toDate,
          updateSupplier?.priceChangeRate || 0,
          {
            cancellation: !!body.booking.cancellation, amendments: !!body.booking.amendments,
            theftProtection: !!body.booking.theftProtection, collisionDamageWaiver: !!body.booking.collisionDamageWaiver,
            fullInsurance: !!body.booking.fullInsurance, additionalDriver: !!body.booking.additionalDriver,
          },
        ) || 0) + updateOneWayFee + updateLegFees).toFixed(2)) : priceBeforeUpdate
        const stepReduction = Number((Math.min(priceBeforeUpdate, expectedPrice) === expectedPrice && expectedPrice < priceBeforeUpdate
          ? expectedPrice - newPrice
          : priceBeforeUpdate - newPrice).toFixed(2))
        if (stepReduction > 0.005) {
          const dAmountRaw = (body as { discountAmount?: unknown }).discountAmount
          const dAmount = typeof dAmountRaw === 'number' ? dAmountRaw : Number.NaN
          const dReason = (body as { discountReason?: unknown }).discountReason
          if (!Number.isFinite(dAmount) || Math.abs(dAmount - stepReduction) > 0.005
            || typeof dReason !== 'string' || dReason.trim().length < 3 || dReason.trim().length > 1000) {
            res.status(400).send(`DISCOUNT_REQUIRED: Reducing the price by ${stepReduction} requires an explicit discountAmount equal to the reduction and a discountReason of 3 to 1000 characters.`)
            return
          }
        }
        // R13-ADM-01 — booking prices are base currency (MAD); pass
        // it through so the threshold compares like-for-like.
        if (Number.isFinite(cumulativeReduction) && approvalRequiredFor(cumulativeReduction, 'MAD')) {
          const gate = await findLatestApproval(booking.supplier, 'booking', booking._id.toString())
          if (!gate || gate.status !== bookcarsTypes.ApprovalDecision.Approved || (gate.amount || 0) < cumulativeReduction) {
            res.status(409).send('Cumulative price reduction of ' + cumulativeReduction + ' ' + env.BASE_CURRENCY + ' (from the original price of ' + baselinePrice + ' ' + env.BASE_CURRENCY + ') needs approval by the agency manager/owner first'); return
          }
        }
        // Persist the baseline on the first reduction so later edits
        // measure against the same fixed figure. (A blocked edit
        // returns above before the save, so nothing is persisted
        // until an edit actually lands.)
        if (booking.originalPrice === undefined || booking.originalPrice === null) {
          booking.originalPrice = baselinePrice
        }
      }

      // Wave 2.5 — `Reserved` is never assigned by staff (legacy
      // import status only).
      if (status !== previousStatus && status === bookcarsTypes.BookingStatus.Reserved) {
        res.status(400).send('Reserved cannot be assigned by staff; confirm the reservation or record a payment instead')
        return
      }

      const paymentStatuses = new Set<string>([
        bookcarsTypes.BookingStatus.Deposit,
        bookcarsTypes.BookingStatus.Paid,
        bookcarsTypes.BookingStatus.PaidInFull,
      ])
      if (status !== previousStatus && (paymentStatuses.has(status) || paymentStatuses.has(previousStatus))) {
        // F3 / W1 #18: a paid booking is not cancelled by flipping its
        // status here — that dead-ended in a bare 400 with no in-UI
        // explanation. It goes through the cancel workflow (reason +
        // staff refund decision), which sets status + lifecycle
        // together. Name the workflow in the refusal so the admin UI can
        // surface the reason instead of a dead end.
        if (status === bookcarsTypes.BookingStatus.Cancelled && paymentStatuses.has(previousStatus)) {
          res.status(400).send('CANCEL_VIA_WORKFLOW: Paid and deposit bookings must be cancelled through the cancel workflow (reason and refund decision required); use the cancel action on the booking, not a status change.')
          return
        }
        res.status(400).send('Payment statuses can only be changed through a verified payment workflow')
        return
      }

      if (!body.booking.additionalDriver && booking._additionalDriver) {
        await AdditionalDriver.deleteOne({ _id: booking._additionalDriver })
      }

      if (body.additionalDriver) {
        const {
          fullName,
          email,
          phone,
          birthDate,
        } = body.additionalDriver

        if (booking._additionalDriver) {
          const additionalDriverRecord = await AdditionalDriver.findOne({ _id: booking._additionalDriver })
          if (!additionalDriverRecord) {
            const msg = `Additional Driver ${booking._additionalDriver} not found`
            logger.info(msg)
            res.status(204).send(msg)
            return
          }
          // Opfix27 B - changed additional-driver phone must be
          // plausible; unchanged legacy value stays editable.
          if (!phone?.trim() || !phoneChangeAllowed(phone, additionalDriverRecord.phone)) {
            res.status(400).send(INVALID_PHONE_MESSAGE)
            return
          }
          additionalDriverRecord.fullName = fullName
          additionalDriverRecord.email = email
          // R28 #7: stored digit-normalised (Arabic-Indic -> ASCII).
          additionalDriverRecord.phone = normalizePhone(phone)
          additionalDriverRecord.birthDate = birthDate
          await additionalDriverRecord.save()
        } else {
          if (!phone?.trim() || !phoneChangeAllowed(phone, undefined)) {
            res.status(400).send(INVALID_PHONE_MESSAGE)
            return
          }
          const additionalDriverRecord = new AdditionalDriver({
            fullName,
            email,
            phone,
            birthDate,
          })

          await additionalDriverRecord.save()
          booking._additionalDriver = additionalDriverRecord._id
        }
      }

      // Wave 2.8 (C13) — reactivating a Cancelled booking needs a
      // reason (3-1000 chars, recorded in the server log): a live
      // booking must not come back with no trace of why. Only a LIVE
      // target status reactivates — moving Cancelled to Void is
      // terminal-to-terminal, needs no reason and forces nothing.
      const liveTargetStatuses = [bookcarsTypes.BookingStatus.Pending, bookcarsTypes.BookingStatus.Reserved, bookcarsTypes.BookingStatus.Deposit, bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull]
      const isReactivation = previousStatus === bookcarsTypes.BookingStatus.Cancelled && liveTargetStatuses.includes(status as bookcarsTypes.BookingStatus)
      const reactivationReason = typeof body.reason === 'string' ? body.reason.trim() : ''
      if (isReactivation && (reactivationReason.length < 3 || reactivationReason.length > 1000)) {
        res.status(400).send('REACTIVATION_REASON: Reactivating a cancelled booking requires a reason of 3 to 1000 characters.')
        return
      }
      // R8-13 (D4) — reactivating a booking whose CURRENT driver was
      // blocked since is refused: the re-select check above only sees
      // a *new* driver, so the current driver needs its own check.
      // It runs before any mutation, like the reason validation.
      if (isReactivation) {
        const effectiveDriverId = submittedDriverId || booking.driver.toString()
        const currentDriver = await User.findOne({ _id: effectiveDriverId, type: bookcarsTypes.UserType.User }).select('_id clientStatus blacklisted deletedAt').lean()
        const reactivationRefusal = clientBookableRefusal(currentDriver)
        if (reactivationRefusal) {
          res.status(403).send(reactivationRefusal)
          return
        }
      }

      booking.supplier = new mongoose.Types.ObjectId(supplier as string)
      booking.car = new mongoose.Types.ObjectId(car as string)
      booking.driver = new mongoose.Types.ObjectId(driver as string)
      booking.pickupLocation = new mongoose.Types.ObjectId(pickupLocation as string)
      booking.dropOffLocation = new mongoose.Types.ObjectId(dropOffLocation as string)
      booking.from = from
      booking.to = to
      booking.status = status
      // F3 / W1 #1: cancellation sets the contract lifecycle together
      // with the status — a cancelled booking previously kept lifecycle
      // Draft/Active while only its status said Cancelled (the helper's
      // `lifecycle: Cancelled` exclusion was dead code for
      // cancellations). Reactivating a cancelled booking returns the
      // lifecycle to Draft.
      if (status === bookcarsTypes.BookingStatus.Cancelled && previousStatus !== bookcarsTypes.BookingStatus.Cancelled) {
        // R13-LIFE-03 — a status flip to Cancelled routes through the
        // staff-cancel workflow (executeStaffCancel): a Pending charge
        // refuses, an Approved charge is voided, the D2/approval gates
        // apply, and a cancellationRecord is written — the flip can no
        // longer strand a charge or cancel with no trace. The
        // assignments above already ran on the in-memory doc, so the
        // cancel saves them too (driver/car/dates as submitted).
        // A Void booking is a temp checkout row with no cancel
        // workflow: it keeps the old inline flip so the edit form can
        // still release it (with a minimal cancellation record).
        if (previousStatus === bookcarsTypes.BookingStatus.Void) {
          booking.lifecycle = bookcarsTypes.ContractLifecycle.Cancelled
          booking.onlineSignature = undefined
          booking.signingNonce = newSigningNonce()
          booking.cancellationRecord = {
            reason: 'Cancelled via booking edit (temporary checkout booking).',
            cancelledBy: new mongoose.Types.ObjectId(sessionUser._id.toString()),
            cancelledAt: new Date(),
            refundDecision: 'none',
            refundStatus: 'none',
            rentPaid: 0,
            depositPaid: 0,
            refundedRent: 0,
            refundedDeposit: 0,
            refundedCharge: 0,
          }
        } else {
          // executeStaffCancel refuses an already-Cancelled doc, so
          // the live previous status goes back on the in-memory doc
          // before the call; the cancel sets Cancelled itself and
          // saves (status, lifecycle, record, availability, driver
          // notification).
          booking.status = previousStatus
          // Doors v2 (29 Dec 2026): no silent defaults. A status flip
          // to Cancelled must carry the same explicit reason + refund
          // decision as the named cancel door, or it refuses — the
          // edit form no longer offers this transition at all.
          const flipReasonRaw = typeof body.reason === 'string' ? body.reason.trim() : ''
          if (flipReasonRaw.length < 3 || flipReasonRaw.length > 1000) {
            res.status(400).send('CANCEL_REASON: Cancelling a booking requires a reason of 3 to 1000 characters.')
            return
          }
          if (!isValidRefundDecision((body as { refundDecision?: unknown }).refundDecision)) {
            res.status(400).send('CANCEL_REFUND_DECISION_REQUIRED: Cancelling a booking requires an explicit refund decision (full, none, manual or partial); use the cancel action on the booking.')
            return
          }
          const flipReason = flipReasonRaw
          const flipDecision = (body as { refundDecision: bookcarsTypes.CancelRefundDecision }).refundDecision
          if (flipDecision !== 'full' && !(await canDecideRefunds(req, { _id: sessionUser._id.toString(), type: sessionUser.type }, booking.supplier.toString()))) {
            res.status(403).send(DECIDE_REFUNDS_FORBIDDEN)
            return
          }
          if (flipDecision === 'partial') {
            const flipPartialReason = typeof (body as { partialRefundReason?: unknown }).partialRefundReason === 'string'
              ? String((body as { partialRefundReason: string }).partialRefundReason).trim()
              : ''
            if (flipPartialReason.length < 3 || flipPartialReason.length > 1000) {
              res.status(400).send('CANCEL_PARTIAL_REFUND_REASON: A partial refund requires a reason of 3 to 1000 characters.')
              return
            }
            const flipPartialAmount = (body as { partialRefundAmount?: unknown }).partialRefundAmount
            if (typeof flipPartialAmount !== 'number' || !Number.isFinite(flipPartialAmount) || flipPartialAmount <= 0) {
              res.status(400).send('CANCEL_PARTIAL_REFUND_AMOUNT: A partial refund requires an amount greater than 0.')
              return
            }
          }
          const flipResult = await executeStaffCancel(
            booking,
            sessionUser._id.toString(),
            flipReason,
            flipDecision,
            flipDecision === 'partial'
              ? { amount: (body as { partialRefundAmount: number }).partialRefundAmount, reason: String((body as { partialRefundReason: string }).partialRefundReason).trim() }
              : undefined,
          )
          if (!flipResult.ok) {
            res.status(flipResult.status).send(flipResult.message)
            return
          }
          // The cancel is saved. The rest of this edit (options /
          // price / agent) does not apply to a cancelled booking, so
          // answer here instead of falling through to the normal save
          // — which would re-notify the driver and refresh a
          // cancelled booking's payment status.
          res.json(await populateBookingForDetail(booking._id))
          return
        }
      } else if (previousStatus === bookcarsTypes.BookingStatus.Cancelled && liveTargetStatuses.includes(status as bookcarsTypes.BookingStatus) && booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled) {
        // R7-13 — mirror the R6-20 updateStatus guard: reactivating a
        // Cancelled booking with a past pickup would resurrect a stale
        // rental with a fresh 48 h hold. (booking.from is the new
        // value here, so moving the dates in the same call still
        // reactivates — the R6-20 message's "move the dates first"
        // is satisfied by the same request.)
        if (hasPastPickup(booking.from)) {
          res.status(409).send('REACTIVATION_PAST_PICKUP: A cancelled booking whose pickup date is in the past cannot be reactivated; move the rental dates first, then reactivate.')
          return
        }
        // R7-14 — never clear a pending cancellation record: a
        // `manual`-decision cancel carries refundStatus 'pending', and
        // the pending-refunds list + daily reminder both key on it.
        // Reactivation waits until the refund is resolved.
        if (booking.cancellationRecord?.refundStatus === 'pending') {
          res.status(409).send(`REACTIVATION_PENDING_REFUND: This booking has an outstanding refund (refund decision: ${booking.cancellationRecord?.refundDecision || 'manual'}) — resolve the refund before reactivating.`)
          return
        }
        booking.lifecycle = bookcarsTypes.ContractLifecycle.Draft
        // Wave 2.8 (C13) — reactivation clears the cancellation record
        // (a live booking must not carry a stale refund decision) and
        // re-enters as a Pending hold with a fresh 48h window.
        booking.cancellationRecord = undefined
        booking.status = bookcarsTypes.BookingStatus.Pending
        booking.expireAt = new Date(Date.now() + env.PAY_LATER_HOLD_EXPIRE_AT * 1000)
        logger.info(`[booking.update] Booking ${booking._id.toString()} reactivated by user ${sessionUserId} (reason: ${reactivationReason})`)
      }
      booking.cancellation = cancellation
      booking.amendments = amendments
      booking.theftProtection = theftProtection
      booking.collisionDamageWaiver = collisionDamageWaiver
      booking.fullInsurance = fullInsurance
      booking.additionalDriver = additionalDriver
      booking.price = booking.financialSnapshot?.rentalTotal ?? (price as number)
      // Delivery/collection apply (22 Dec 2026): legs stored verbatim
      // (validated above), the fee delta moves price + snapshot total
      // together, originalPrice moves by the same delta so the
      // cumulative-discount baseline is untouched, and a history row
      // records the change. Address/phone-only edits (delta 0) still
      // record history but do not bump the snapshot version.
      if (deliveryUpdate?.changed) {
        const legSummary = (leg: ParsedDeliveryLeg) => (leg.requested
          ? `${leg.address || ''}${leg.phone ? ` (${leg.phone})` : ''} — fee ${leg.fee}`
          : 'not requested')
        const totalBeforeDelivery = Number(booking.price || 0)
        const deliveryBeforeSummary = legSummary(storedDeliveryLeg(booking.delivery))
        const collectionBeforeSummary = legSummary(storedDeliveryLeg(booking.returnCollection))
        booking.delivery = deliveryUpdate.delivery
        booking.returnCollection = deliveryUpdate.collection
        if (deliveryUpdate.delta !== 0) {
          booking.price = Number((totalBeforeDelivery + deliveryUpdate.delta).toFixed(2))
          if (booking.originalPrice !== undefined && booking.originalPrice !== null) {
            booking.originalPrice = Number((Number(booking.originalPrice) + deliveryUpdate.delta).toFixed(2))
          }
          if (hasRealSnapshot && booking.financialSnapshot) {
            booking.financialSnapshot = {
              ...booking.financialSnapshot,
              version: (typeof booking.financialSnapshot.version === 'number' ? booking.financialSnapshot.version : 1) + 1,
              rentalTotal: booking.price,
              deliveryFee: deliveryUpdate.delivery.fee,
              collectionFee: deliveryUpdate.collection.fee,
              quotedAt: new Date(),
            }
          }
        }
        if (!booking.amendmentHistory) {
          booking.amendmentHistory = []
        }
        booking.amendmentHistory.push({
          at: new Date(),
          by: new mongoose.Types.ObjectId(sessionUser._id.toString()),
          reason: 'Delivery/collection update',
          fromBefore: new Date(booking.from),
          toBefore: new Date(booking.to),
          fromAfter: new Date(booking.from),
          toAfter: new Date(booking.to),
          rentalTotalBefore: totalBeforeDelivery,
          rentalTotalAfter: Number(booking.price || 0),
          priceDelta: deliveryUpdate.delta,
          correction: {
            deliveryBefore: deliveryBeforeSummary,
            deliveryAfter: legSummary(deliveryUpdate.delivery),
            collectionBefore: collectionBeforeSummary,
            collectionAfter: legSummary(deliveryUpdate.collection),
          },
        } as never)
      }
      if (!booking.financialSnapshot) {
        booking.isDeposit = isDeposit || false
        booking.isPayedInFull = isPayedInFull || false
      }

      // GA-PAR-07: apporteur snapshot update rule — the stored snapshot is
      // recomputed ONLY when the payload changes the agent inputs (a
      // different agent, or a mode/value that differs from the stored
      // snapshot). A payload without an `agent` key leaves the snapshot
      // untouched; an explicit null (or an empty agent id) clears it; a
      // payload amount is never trusted. Rental-total-only changes do NOT
      // re-rate the commission (amendment re-pricing is GA-PAR-11). When a
      // recompute does happen it uses the booking's current rental total
      // and day count; mode/value fall back to the stored snapshot when
      // the same agent is kept, and to the new agent's default when the
      // agent changes.
      if (Object.prototype.hasOwnProperty.call(body.booking, 'agent')) {
        const payloadAgent = (body.booking as bookcarsTypes.Booking).agent
        const storedAgent = booking.agent
        if (payloadAgent === null) {
          booking.agent = undefined
        } else if (payloadAgent) {
          const payloadAgentId = typeof payloadAgent.agent === 'string'
            ? payloadAgent.agent
            : (payloadAgent.agent as unknown as { _id?: string })?._id || ''
          if (!payloadAgentId) {
            booking.agent = undefined
          } else {
            const sameAgent = !!storedAgent && storedAgent.agent?.toString() === payloadAgentId
            const inputsChanged = !sameAgent
              || (payloadAgent.mode !== undefined && payloadAgent.mode !== storedAgent?.mode)
              || (payloadAgent.value !== undefined && Number(payloadAgent.value) !== storedAgent?.value)
            if (inputsChanged) {
              const resolvedAgent = await resolveBookingAgentSnapshot(
                booking.supplier.toString(),
                {
                  agent: payloadAgentId,
                  mode: payloadAgent.mode ?? (sameAgent ? storedAgent?.mode : undefined),
                  value: payloadAgent.value ?? (sameAgent ? storedAgent?.value : undefined),
                },
                booking.price,
                helper.daysOrZero(booking.from, booking.to),
              )
              if (!resolvedAgent.ok) {
                res.status(400).send(resolvedAgent.error)
                return
              }
              booking.agent = resolvedAgent.snapshot as typeof booking.agent
            }
          }
        }
      }

      if (!additionalDriver && booking._additionalDriver) {
        booking._additionalDriver = undefined
      }

      // GA-PAR-10: a fresh exception is stamped before the save (the
      // conflicting booking is patched in afterwards, once the helper
      // reports it); a continuing stored exception is left verbatim.
      // Maintenance conflicts still throw inside the helper.
      if (overlapIsFresh && overlapGate.ok && overlapGate.reason) {
        booking.overlapException = {
          reason: overlapGate.reason,
          authorisedBy: sessionUser._id,
          authorisedAt: new Date(),
          conflictingBooking: undefined,
        }
      } else if (!storedOverlapException) {
        // No exception in play: clear the (possibly empty, Mongoose-
        // hydrated) nested path so no empty record is persisted.
        booking.overlapException = undefined
      }
      let updateOverlapConflictingId: string | undefined
      await saveBookingWithAvailability(booking, {
        allowOverlapException: overlapAllowed,
        onBookingConflict: (conflictingBookingId) => {
 updateOverlapConflictingId = conflictingBookingId
},
      })
      if (overlapIsFresh) {
        if (updateOverlapConflictingId) {
          booking.overlapException!.conflictingBooking = new mongoose.Types.ObjectId(updateOverlapConflictingId)
          await booking.save()
        } else {
          // Nothing actually conflicted: an exception that excepts
          // nothing is not recorded (audit noise — cf. create).
          booking.overlapException = undefined
          await booking.save()
        }
      }

      if (previousStatus !== status) {
        // notify driver - R13-CX-12: a failing notification must not
        // fail an update that already saved (same log-and-continue as
        // the cancel / confirm-reservation / no-show paths).
        try {
          await notifyDriver(booking)
        } catch (notifyErr) {
          logger.error(`[booking.update] Driver notification failed for booking ${booking._id.toString()}; booking stays updated`, notifyErr)
        }
      }

      // Wave 1.6 — a price/date change can leave money owed on a
      // Paid/PaidInFull booking: downgrade the status so the label
      // follows the ledger. Best-effort: the update itself succeeded.
      try {
        const refresh = await refreshBookingPaymentStatus(booking._id)
        if (refresh.updated) {
          booking.status = refresh.status
        }
      } catch (refreshErr) {
        logger.error('[booking.update] booking payment status could not be refreshed', refreshErr)
      }

      // R9-03 — a price change on a snapshot-less booking moves the
      // Draft invoice with it (same call amend makes): without it the
      // invoice keeps billing the old price. Snapshot bookings never
      // reach here (their price is locked to the snapshot above), and
      // an Issued invoice never reaches here either (only Drafts are
      // refreshed). Best-effort: the update itself succeeded.
      if ((!hasRealSnapshot || (deliveryUpdate?.delta || 0) !== 0) && Number(booking.price) !== priceBeforeUpdate) {
        try {
          const activeInvoice = await findActiveInvoice(booking._id, booking.supplier)
          if (activeInvoice && activeInvoice.status === bookcarsTypes.InvoiceStatus.Draft) {
            const invoiceDoc = await Invoice.findById(activeInvoice._id)
            if (invoiceDoc) {
              await refreshDraftInvoiceAfterAmendment(
                invoiceDoc,
                Number(booking.price || 0),
                async ({ subtotal, taxAmount, total }) => {
                  invoiceDoc.subtotal = subtotal
                  invoiceDoc.taxAmount = taxAmount
                  invoiceDoc.total = total
                  await invoiceDoc.save()
                },
              )
            }
          }
        } catch (invoiceErr) {
          logger.error('[booking.update] Draft invoice could not be refreshed after price change', invoiceErr)
        }
      }

      res.json(booking)
      return
    }

    logger.error('[booking.update] Booking not found:', body.booking._id)
    res.sendStatus(204)
  } catch (err) {
    if (err instanceof BookingConflictError) {
      res.status(409).send(err.message)
      return
    }
    logger.error(`[booking.update] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update Booking Status.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateStatus = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.UpdateStatusPayload } = req
    const { ids: _ids, status } = body || ({} as bookcarsTypes.UpdateStatusPayload)
    // Harden 28 Dec: a malformed body (missing/non-array ids, bad
    // ObjectId, missing status) is a client error, never a 500.
    if (!Array.isArray(_ids) || _ids.length === 0 || typeof status !== 'string' || !status
      || !_ids.every((id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id))
      || !Object.values(bookcarsTypes.BookingStatus).includes(status as bookcarsTypes.BookingStatus)) {
      res.status(400).send('ids (non-empty array of booking ids) and status are required')
      return
    }
    const ids = _ids.map((id) => new mongoose.Types.ObjectId(id))
    const paymentStatuses = new Set<string>([
      bookcarsTypes.BookingStatus.Deposit,
      bookcarsTypes.BookingStatus.Paid,
      bookcarsTypes.BookingStatus.PaidInFull,
    ])

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)

    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.updateStatus] Unauthorized attempt to update status by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot update booking status')
      return
    }

    const filter: Record<string, any> = { _id: { $in: ids } }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      filter.supplier = supplierId
    }
    // end of security check

    const bookings = await Booking.find(filter)

    // GA #9 slice 2 - branch scope on bulk status: one out-of-scope
    // target refuses the whole batch (404, zero mutations), the same
    // all-or-nothing shape as the trashed wall below.
    if (req.agency && bookings.some((booking) => !bookingInLocationScope(req.agency, booking.pickupLocation, booking.dropOffLocation))) {
      res.sendStatus(404)
      return
    }

    // GA-PAR-22: a bulk status change refuses the whole request when
    // any target is trashed (wall before other business validation;
    // zero mutations on refusal).
    const trashedBooking = bookings.find((booking) => booking.deletedAt)
    if (trashedBooking) {
      res.status(409).send(`TRASHED: Booking ${trashedBooking._id.toString()} is trashed and cannot be modified. Restore it first.`)
      return
    }

    // Wave 2.11 — a platform admin acts on resources here: audit with
    // each distinct agency.
    if (sessionUser.type === bookcarsTypes.UserType.Admin) {
      const agencies = [...new Set(bookings.map((booking) => booking.supplier.toString()))]
      await logAdminCrossAgencyAccess(req, agencies, 'booking:update-booking-status')
    }

    if (status === bookcarsTypes.BookingStatus.Cancelled && bookings.some((booking) => paymentStatuses.has(booking.status))) {
      // F3 / W1 #18: same workflow redirect as update() — a paid
      // booking is cancelled through the cancel workflow, never by a
      // bulk status flip. The whole request refuses; nothing mutates.
      res.status(400).send('CANCEL_VIA_WORKFLOW: Paid and deposit bookings must be cancelled through the cancel workflow (reason and refund decision required); use the cancel action on the booking, not a status change.')
      return
    }

    // R13-LIFE-03 — a bulk flip to Cancelled runs the staff-cancel
    // guards (guardTerminalCancel) for every target BEFORE the
    // mutation loop: one blocked booking refuses the whole batch
    // (same shape as the reactivation refusals below), nothing is
    // cancelled. Void bookings are temp checkout rows with no cancel
    // workflow and are exempt; already-Cancelled rows keep their
    // record. The plans are kept for the cancellation records the
    // mutation loop writes.
    let bulkCancelPlans: Map<string, bookcarsTypes.RefundPlan> | undefined
    let bulkCancelReason = ''
    if (status === bookcarsTypes.BookingStatus.Cancelled) {
      // Doors v2 (29 Dec 2026): no default bulk-cancel reason. The
      // bulk dialog no longer offers Cancelled; an API caller that
      // flips live bookings must state why, like every other door.
      const bulkReasonRaw = typeof body.reason === 'string' ? body.reason.trim() : ''
      const flipsLiveBooking = bookings.some((booking) => booking.status !== bookcarsTypes.BookingStatus.Cancelled && booking.status !== bookcarsTypes.BookingStatus.Void)
      if (flipsLiveBooking && (bulkReasonRaw.length < 3 || bulkReasonRaw.length > 1000)) {
        res.status(400).send('CANCEL_REASON: Cancelling a booking requires a reason of 3 to 1000 characters.')
        return
      }
      bulkCancelReason = bulkReasonRaw
      bulkCancelPlans = new Map()
      for (const booking of bookings) {
        if (booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
          continue
        }
        const guard = await guardTerminalCancel(booking, sessionUser._id.toString(), 'none')
        if (!guard.ok) {
          res.status(guard.status).send(guard.message)
          return
        }
        // Wave D (R14 #5) — bulk cancel records refundDecision 'none'
        // and executes no refund. A booking with posted money (e.g. a
        // partially-paid Pending) must go through the cancel workflow
        // so the refund is computed/executed/recorded; refuse the
        // whole batch, nothing mutates.
        if (guard.plan.rentPaid > 0 || guard.plan.depositPaid > 0) {
          res.status(409).send(`BULK_CANCEL_PAID: Booking ${booking._id.toString()} has posted payments (rent ${guard.plan.rentPaid}, deposit ${guard.plan.depositPaid} ${guard.plan.currency}) and cannot be bulk-cancelled; cancel it through the cancel workflow so the refund is recorded.`)
          return
        }
        bulkCancelPlans.set(booking._id.toString(), guard.plan)
      }
    }

    if (paymentStatuses.has(status) || bookings.some((booking) => paymentStatuses.has(booking.status) && booking.status !== status)) {
      res.status(400).send('Payment statuses can only be changed through a verified payment workflow')
      return
    }

    // Wave 2.5 — `Reserved` is never assigned by staff (legacy import
    // status only).
    if (status === bookcarsTypes.BookingStatus.Reserved) {
      res.status(400).send('Reserved cannot be assigned by staff; confirm the reservation or record a payment instead')
      return
    }

    // R15-B10 — bulk Void with posted money strands it (see update):
    // the whole request refuses, nothing mutates.
    if (status === bookcarsTypes.BookingStatus.Void) {
      for (const booking of bookings) {
        if (booking.status === bookcarsTypes.BookingStatus.Void) {
          continue
        }
        const postedPayment = await RentalPayment.exists({
          booking: booking._id,
          $or: postedStatusOr,
        })
        if (postedPayment) {
          res.status(409).send(`VOID_WITH_PAYMENTS: Booking ${booking._id.toString()} has posted payments and cannot be voided; cancel it through the cancel workflow so the money is refunded or recorded.`)
          return
        }
      }
    }

    // Wave 2.8 (C13) — reactivating a Cancelled booking needs a reason
    // (3-1000 chars, recorded in the server log). Only a LIVE target
    // status reactivates — moving Cancelled to Void is
    // terminal-to-terminal and needs no reason.
    const liveTargetStatuses = [bookcarsTypes.BookingStatus.Pending, bookcarsTypes.BookingStatus.Reserved, bookcarsTypes.BookingStatus.Deposit, bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull]
    const reactivating = bookings.some((booking) => booking.status === bookcarsTypes.BookingStatus.Cancelled && liveTargetStatuses.includes(status as bookcarsTypes.BookingStatus))
    const reactivationReason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reactivating && (reactivationReason.length < 3 || reactivationReason.length > 1000)) {
      res.status(400).send('REACTIVATION_REASON: Reactivating a cancelled booking requires a reason of 3 to 1000 characters.')
      return
    }

    if (bookings.length === 0) {
      res.sendStatus(200)
      return
    }

    const previousStatuses = bookings.map((booking) => booking.status)
    // R6-20 — reactivating a Cancelled booking with a past pickup
    // date would resurrect a stale rental with a fresh 48 h hold and
    // a cleared cancellation record. The whole request is refused;
    // move the dates first via amend, then reactivate.
    if (reactivating && bookings.some((booking) => booking.status === bookcarsTypes.BookingStatus.Cancelled && hasPastPickup(booking.from))) {
      res.status(409).send('REACTIVATION_PAST_PICKUP: A cancelled booking whose pickup date is in the past cannot be reactivated; move the rental dates first, then reactivate.')
      return
    }
    // R8-13 (D4) — a reactivating booking whose driver was blocked
    // since is refused, before anything mutates (bulk: the whole
    // request refuses, like the past-pickup guard above).
    if (reactivating) {
      for (const booking of bookings) {
        if (booking.status !== bookcarsTypes.BookingStatus.Cancelled || !liveTargetStatuses.includes(status as bookcarsTypes.BookingStatus)) {
          continue
        }
        const driver = await User.findById(booking.driver).select('_id clientStatus blacklisted deletedAt').lean()
        const refusal = clientBookableRefusal(driver)
        if (refusal) {
          res.status(403).send(refusal)
          return
        }
      }
    }
    for (const [index, booking] of bookings.entries()) {
      booking.status = status as bookcarsTypes.BookingStatus
      // F3 / W1 #1: lifecycle follows the status on cancellation (and
      // back to Draft when a cancelled booking is reactivated).
      if (status === bookcarsTypes.BookingStatus.Cancelled) {
        booking.lifecycle = bookcarsTypes.ContractLifecycle.Cancelled
        // Wave 2.8 (C14) — a cancelled booking keeps no signature:
        // clear it and rotate the signing nonce so any outstanding
        // signing link dies.
        booking.onlineSignature = undefined
        booking.signingNonce = newSigningNonce()
        if (previousStatuses[index] !== bookcarsTypes.BookingStatus.Cancelled) {
          // R13-LIFE-03 — the flip writes the same cancellation
          // record the staff-cancel workflow writes (the guards ran
          // in the pre-validation pass above, so this cannot refuse).
          // Approved charges are voided here, like the workflow
          // voids them; a Void booking keeps the bare flip.
          const bulkPlan = bulkCancelPlans?.get(booking._id.toString())
          const bulkVoided = previousStatuses[index] === bookcarsTypes.BookingStatus.Void
            ? []
            : await voidUnsettledChargesForTerminalCancel(booking, sessionUser._id.toString(), { voidPending: false, context: 'status flip' })
          booking.cancellationRecord = {
            reason: bulkCancelReason,
            cancelledBy: new mongoose.Types.ObjectId(sessionUser._id.toString()),
            cancelledAt: new Date(),
            refundDecision: 'none',
            refundStatus: 'none',
            rentPaid: bulkPlan?.rentPaid ?? 0,
            depositPaid: bulkPlan?.depositPaid ?? 0,
            refundedRent: 0,
            refundedDeposit: 0,
            refundedCharge: 0,
            keptPerD2: bulkPlan?.keptPerD2 ?? 0,
            ...(bulkVoided.length > 0 ? { voidedChargeIds: bulkVoided } : {}),
          }
        }
      } else if (booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled) {
        // Wave 2.8 (C13) — reactivation clears the cancellation record
        // and re-enters as a Pending hold with a fresh 48h window. Only
        // a LIVE target reactivates: a Cancelled booking moved to Void
        // keeps lifecycle Cancelled and is not forced to Pending.
        if (previousStatuses[index] === bookcarsTypes.BookingStatus.Cancelled && liveTargetStatuses.includes(status as bookcarsTypes.BookingStatus)) {
          // R7-14 — as in update(): never clear a pending cancellation
          // record on reactivation (see above).
          if (booking.cancellationRecord?.refundStatus === 'pending') {
            res.status(409).send(`REACTIVATION_PENDING_REFUND: This booking has an outstanding refund (refund decision: ${booking.cancellationRecord?.refundDecision || 'manual'}) — resolve the refund before reactivating.`)
            return
          }
          booking.lifecycle = bookcarsTypes.ContractLifecycle.Draft
          booking.cancellationRecord = undefined
          booking.status = bookcarsTypes.BookingStatus.Pending
          booking.expireAt = new Date(Date.now() + env.PAY_LATER_HOLD_EXPIRE_AT * 1000)
          logger.info(`[booking.updateStatus] Booking ${booking._id.toString()} reactivated by user ${sessionUserId} (reason: ${reactivationReason})`)
        }
      }
    }
    await saveBookingsWithAvailability(bookings)
    // R16 P2-3 — bulk flip to Cancelled: pending WhatsApp claims on
    // the flipped bookings become refund-owed, like the staff cancel.
    if (status === bookcarsTypes.BookingStatus.Cancelled) {
      for (const [index, booking] of bookings.entries()) {
        if (previousStatuses[index] !== bookcarsTypes.BookingStatus.Cancelled) {
          await releasePromoForBooking(booking._id)
          await flagWhatsAppClaimsRefundOwed(booking._id, 'Booking cancelled before the WhatsApp transfer was confirmed; refund owed / needs review')
        }
      }
    }

    for (const [index, booking] of bookings.entries()) {
      if (previousStatuses[index] !== status) {
        // Wave D (R14 #3) — notify is best-effort: a mail/push
        // failure must not turn a saved bulk update into a 500.
        try {
          await notifyDriver(booking)
        } catch (notifyErr) {
          logger.error(`[booking.updateStatus] Driver notification failed for booking ${booking._id.toString()}; status stays saved`, notifyErr)
        }
      }
    }

    res.sendStatus(200)
  } catch (err) {
    if (err instanceof BookingConflictError) {
      res.status(409).send(err.message)
      return
    }
    logger.error(`[booking.updateStatus] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete Bookings.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteBookings = async (req: Request, res: Response) => {
  try {
    // GA-PAR-22: hard delete is purge-from-trash ONLY (D-22.9). The
    // old delete-as-you-go shape is replaced by the H-025 pattern:
    // validate every id first (scope, trash state, linked-record
    // guards), then purge; any failure refuses the whole request with
    // zero mutations. The admin calls this only from the Trash view;
    // a live booking is never deleted by this route. The reason is
    // required (3–1000 chars, D-22.4); the durable trace is the
    // server log (D-22.8 — exactly one line per purged id).
    const body = req.body as { ids?: unknown, reason?: unknown } | string[]
    const idsRaw: unknown = Array.isArray(body) ? body : body?.ids
    const reason = Array.isArray(body) ? undefined : body?.reason
    if (!Array.isArray(idsRaw) || idsRaw.length === 0
      || idsRaw.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      res.status(400).send('Invalid booking ids')
      return
    }
    if (!isValidTrashReason(reason)) {
      res.status(400).send('PURGE_REASON: Purging a trashed booking requires a reason of 3 to 1000 characters.')
      return
    }
    const ids = (idsRaw as string[]).map((id) => new mongoose.Types.ObjectId(id))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.deleteBookings] Unauthorized purge attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot delete bookings')
      return
    }
    const isAgencyUser = [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    const sessionAgencyId = agencySupplierId(req)

    const bookings = await Booking.find({ _id: { $in: ids } })
    if (bookings.length !== ids.length) {
      res.status(400).send('PURGE_NOT_FOUND: One or more bookings were not found.')
      return
    }
    // Staff-situations audit 18 Dec: delete is Owner/Manager only, in
    // the backend too (the UI gate alone let counter staff purge via API).
    for (const supplierId of [...new Set(bookings.map((booking) => booking.supplier.toString()))]) {
      if (!(await canDeleteBookings(req, sessionUser, supplierId))) {
        res.status(403).send(DELETE_BOOKINGS_FORBIDDEN)
        return
      }
    }
    // Wave 2.11 — same audit as trashBookings (bulk resources, ids in
    // the body): log the access with the bookings' agencies.
    if (sessionUser.type === bookcarsTypes.UserType.Admin) {
      await logAdminCrossAgencyAccess(req, [...new Set(bookings.map((booking) => booking.supplier.toString()))], 'booking:delete-bookings')
    }
    for (const booking of bookings) {
      if (isAgencyUser && sessionAgencyId !== booking.supplier?.toString()) {
        logger.error(`[booking.deleteBookings] Unauthorized purge attempt on booking ${booking._id.toString()} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot delete some of the bookings')
        return
      }
      if (!booking.deletedAt) {
        res.status(409).send(`NOT_TRASHED: Booking ${booking._id.toString()} is not trashed. Trash it before purging.`)
        return
      }
    }

    // Purge guards (D-22.11): any linked record blocks the purge,
    // naming the blocker. Checked for every booking before any purge
    // runs, so a blocked bulk request changes nothing.
    // FIX22 (S1): AgentSettlement.bookingRefs is a Booking ref the
    // S-1 sweep missed — a settlement referencing the booking blocks
    // the purge (PURGE_BLOCKED_AGENT_SETTLEMENT).
    for (const booking of bookings) {
      const [payment, invoice, charge, quote, snapshot, inspection, settlement, credit, media, rating, returnAlert] = await Promise.all([
        RentalPayment.findOne({ booking: booking._id }).select('_id').lean(),
        // LaneA 26 Dec: the auto-draft invoice every API booking
        // carries must not make purge impossible forever. Only a
        // fiscal invoice (issued, or voided after issue = numbered)
        // blocks; draft / voided-draft rows cascade below.
        Invoice.findOne({
          booking: booking._id,
          $or: [
            { status: bookcarsTypes.InvoiceStatus.Issued },
            { number: { $exists: true, $nin: [null, ''] } },
          ],
        }).select('_id').lean(),
        ContractCharge.findOne({ booking: booking._id }).select('_id').lean(),
        Quote.findOne({ booking: booking._id }).select('_id').lean(),
        ContractSnapshot.findOne({ booking: booking._id }).select('_id').lean(),
        ContractInspection.findOne({ booking: booking._id }).select('_id').lean(),
        AgentSettlement.findOne({ bookingRefs: booking._id }).select('_id').lean(),
        // OpFix27 D: client credit is money owed to the client, QR
        // media is inspection proof, a rating/return alert is contract
        // history — all orphaned silently on purge before.
        ClientCredit.findOne({ $or: [{ sourceBooking: booking._id }, { appliedBooking: booking._id }] }).select('_id').lean(),
        InspectionMediaUpload.findOne({ booking: booking._id }).select('_id').lean(),
        Rating.findOne({ booking: booking._id }).select('_id').lean(),
        ReturnAlert.findOne({ booking: booking._id }).select('_id').lean(),
      ])
      const blockers: Array<[unknown, string, string]> = [
        [payment, 'RENTAL_PAYMENT', 'rental payments'],
        [invoice, 'INVOICE', 'invoices'],
        [charge, 'CONTRACT_CHARGE', 'contract charges'],
        [quote, 'QUOTE', 'quotes'],
        [snapshot, 'CONTRACT_SNAPSHOT', 'contract snapshots'],
        [inspection, 'CONTRACT_INSPECTION', 'contract inspections'],
        [settlement, 'AGENT_SETTLEMENT', 'agent settlements'],
        [credit, 'CLIENT_CREDIT', 'client credit'],
        [media, 'INSPECTION_MEDIA_UPLOAD', 'inspection media uploads'],
        [rating, 'RATING', 'ratings'],
        [returnAlert, 'RETURN_ALERT', 'return alerts'],
      ]
      const found = blockers.find(([row]) => !!row)
      if (found) {
        res.status(409).send(`PURGE_BLOCKED_${found[1]}: Booking ${booking._id.toString()} has ${found[2]} and cannot be purged.`)
        return
      }
    }

    // Cascade on purge: the `_additionalDriver` row (S-1) and the
    // booking's draft / voided-draft invoices (never fiscal history;
    // issued or numbered invoices blocked the purge above).
    // Notifications are left (today's behaviour); payments, charges,
    // quotes, snapshots, inspections and agent settlements block the
    // purge above instead of being deleted.
    for (const booking of bookings) {
      await Invoice.deleteMany({
        booking: booking._id,
        status: { $ne: bookcarsTypes.InvoiceStatus.Issued },
        $or: [{ number: { $exists: false } }, { number: { $in: [null, ''] } }],
      })
      await booking.deleteOne()
      await AdditionalDriver.deleteOne({ _id: booking._additionalDriver })
      logger.info(`[booking.deleteBookings] Purged booking ${booking._id.toString()} by user ${sessionUserId} (reason: ${(reason as string).trim()})`)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[booking.deleteBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete temporary Booking created from checkout session.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteTempBooking = async (req: Request, res: Response) => {
  const { bookingId, sessionId } = req.params

  // R25 — a malformed booking id is a 400, never a CastError 500
  // on this unauthenticated capability surface.
  if (!mongoose.isValidObjectId(bookingId)) {
    res.status(400).send('Invalid booking')
    return
  }

  try {
    const booking = await Booking.findOne({ _id: bookingId, sessionId, status: bookcarsTypes.BookingStatus.Void, expireAt: { $ne: null } })
    // R7-18 — a pay-later hold is Pending, so the Void-only match
    // above never found it: Cancel answered 200 and deleted nothing,
    // leaving the hold (and the car) locked until expiry. Release an
    // unpaid Pending hold the same way (its own booking only, via the
    // sessionId capability, when no money is posted).
    const hold = booking ? null : await Booking.findOne({ _id: bookingId, sessionId, status: bookcarsTypes.BookingStatus.Pending, expireAt: { $ne: null } })
    if (hold) {
      const postedCount = await RentalPayment.countDocuments({ booking: hold._id, status: bookcarsTypes.RentalPaymentStatus.Posted })
      const carriesMoney = !!hold.paymentIntentId
        || !!hold.paypalOrderId
        || !!hold.reconciliationStatus
        || postedCount > 0
      if (carriesMoney) {
        res.status(409).send('This booking carries a payment and cannot be released from checkout; cancel it from the booking instead.')
        return
      }
      // R8-41 (D8) — void the hold's Draft invoice on release: the
      // rental never happened, so the Draft must not survive to be
      // issued later. The guest cleanup drops the old `expireAt`
      // requirement (pay-later guests never get one — see orphanGuest).
      await voidDraftInvoicesForBooking(hold._id)
      await deleteOrphanGuest(hold.driver, hold._id)
      // R36 — hard delete: return the promo usage first.
      await releasePromoForBooking(hold._id)
      await hold.deleteOne()
    }
    if (booking) {
      // R6-04 - a Void booking carrying money or a hold must never be
      // hard-deleted by the temp cleanup: a held-for-review booking is
      // Void with an extended expireAt and still carries its sessionId,
      // so it matches the query above exactly. Deleting it orphans the
      // captured payment (no booking row, no refund path, no queue row).
      // Paid or held bookings are released through the review queue.
      const carriesMoneyOrHold = !!booking.paymentIntentId
        || !!booking.paypalOrderId
        || !!booking.reconciliationStatus
        || (typeof booking.financialSnapshot?.amountDueNow === 'number' && booking.financialSnapshot.amountDueNow > 0)
      if (carriesMoneyOrHold) {
        res.status(409).send('Paid or held bookings are released through the review queue, not the temp cleanup.')
        return
      }
      // R8-41 (D8) — same Draft void + guest cleanup as the hold
      // branch above: the booking is being hard-deleted, so its Draft
      // invoice must not survive it.
      await voidDraftInvoicesForBooking(booking._id)
      await deleteOrphanGuest(booking.driver, booking._id)
      await releasePromoForBooking(booking._id)
    }
    await booking?.deleteOne()
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[booking.deleteTempBooking] ${tDefault('ERROR')} booking ${bookingId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// R15 (P2-7) — guest capability: lookup mints a 2-hour token,
// stored only as SHA-256 hash, rotated on every lookup. The
// checkout sessionId (Stripe cs_... / pay-later UUID) is no longer
// handed out by lookup and no longer a permanent guest key.
export const GUEST_ACCESS_TTL_MS = 2 * 60 * 60 * 1000
const hashGuestToken = (raw: string) => createHash('sha256').update(raw).digest('hex')
const guestTokenMatches = (booking: { guestAccessTokenHash?: string, guestAccessExpiresAt?: Date | string }, raw?: string) => {
  if (!raw || !booking.guestAccessTokenHash || !booking.guestAccessExpiresAt) {
return false
}
  if (new Date(booking.guestAccessExpiresAt).getTime() <= Date.now()) {
return false
}
  const presented = Buffer.from(hashGuestToken(raw))
  const stored = Buffer.from(booking.guestAccessTokenHash)
  return presented.length === stored.length && timingSafeEqual(presented, stored)
}
const maskEmail = (email?: string) => {
  if (!email || !email.includes('@')) {
return undefined
}
  const [local, domain] = email.split('@')
  return `${local.slice(0, 1)}***@${domain}`
}
const maskPhone = (phone?: string) => (phone ? `***${phone.replace(/\D/g, '').slice(-2)}` : undefined)

/**
 * Get Booking by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
/**
 * 25 Dec 2026 — actual sortie/retour read-model. The planned
 * `from`/`to` can be a date-only midnight (00:00) while the client
 * really took the car at 15:00; the handover/return inspections'
 * `occurredAt` is the fact. Attach the latest of each leg as
 * `actualFrom`/`actualTo` (display only, never stored) so list and
 * detail show the real time alongside the planned one.
 */
export const attachActualTimes = async (rows: Record<string, unknown>[]) => {
  const ids = rows.map((row) => row._id).filter((id): id is mongoose.Types.ObjectId => !!id)
  if (ids.length === 0) {
    return
  }
  const inspections = await ContractInspection.find({
    booking: { $in: ids },
    type: { $in: [bookcarsTypes.InspectionType.Handover, bookcarsTypes.InspectionType.Return] },
  }).select('booking type occurredAt').sort({ occurredAt: 1, createdAt: 1 }).lean()
  const byBooking = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    if (row._id) {
      byBooking.set(String(row._id), row)
    }
  }
  for (const inspection of inspections) {
    const row = byBooking.get(String(inspection.booking))
    if (!row) {
      continue
    }
    // Sorted ascending: the latest inspection of each leg wins.
    if (inspection.type === bookcarsTypes.InspectionType.Handover) {
      row.actualFrom = inspection.occurredAt
    } else {
      row.actualTo = inspection.occurredAt
    }
  }
}

export const getBooking = async (req: Request, res: Response) => {
  const { id } = req.params
  const sessionId = (req.query.sessionId as string | undefined) || (req.query.guestToken as string | undefined)

  try {
    // R-1: a malformed id must fail fast with a specific 400, not as
    // a Mongoose CastError in the catch (opaque "Internal Error: ").
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking id')
      return
    }

    const sessionUserId = req.user?._id
    const sessionUser = sessionUserId ? await User.findById(sessionUserId) : null

    const booking = await Booking.findById(id)
      .populate<{ supplier: env.UserInfo }>('supplier')
      .populate<{ car: env.CarInfo }>({
        path: 'car',
        populate: {
          path: 'supplier',
          model: 'User',
        },
      })
      .populate<{ driver: env.UserInfo }>({
        path: 'driver',
        select: '_id fullName avatar phone verified email language', // GA-PAR-23/R32: driver phone + language for the WhatsApp contract/signing sends
      })
      .populate<{ pickupLocation: env.LocationInfo }>({
        path: 'pickupLocation',
        populate: {
          path: 'values',
          model: 'LocationValue',
        },
      })
      .populate<{ dropOffLocation: env.LocationInfo }>({
        path: 'dropOffLocation',
        populate: {
          path: 'values',
          model: 'LocationValue',
        },
      })
      .populate<{ _additionalDriver: env.AdditionalDriver }>('_additionalDriver')
      .select('+guestAccessTokenHash')
      .lean()

    if (booking) {
      // 1. Capability checks: checkout session (CheckoutStatus) or
      // short-lived guest token from lookup (R15 P2-7). The guest
      // token arrives in the same ?sessionId= param the current
      // frontend already forwards, or as ?guestToken=.
      const isCheckoutSession = !!sessionId && !!booking.sessionId && booking.sessionId === sessionId
      const isGuestToken = guestTokenMatches(booking as { guestAccessTokenHash?: string, guestAccessExpiresAt?: Date }, sessionId)
      const isValidSession = isCheckoutSession || isGuestToken

      // 2. Role-Based Authorization Check
      const isOwner = !!sessionUserId && booking.driver._id?.toString() === sessionUserId
      const sessionAgencyId = agencySupplierId(req)
      // QA 12 Dec — this route has no agency middleware, so req.agency
      // is unset and agencySupplierId() fell back to the staff member's
      // own _id: staff booking-detail opens 403'd. Resolve the
      // membership against the booking's agency instead.
      const staffContext = sessionUser?.type === bookcarsTypes.UserType.Staff
        ? await getAgencyContext({ _id: String(sessionUser._id), type: sessionUser.type }, booking.supplier._id?.toString())
        : null
      const isSupplier = !!sessionUser
        && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
        && (booking.supplier._id?.toString() === sessionAgencyId
          || (!!staffContext && hasAgencyPermission(staffContext, AgencyPermission.ReadBookings)))
      const isAdmin = !!sessionUser && sessionUser.type === bookcarsTypes.UserType.Admin

      if (!isValidSession && !isOwner && !isSupplier && !isAdmin) {
        logger.error(`[booking.getBooking] Forbidden access to booking ${id}`)
        res.status(403).send('Forbidden: Access denied')
        return
      }

      // GA #9 slice 2 - branch scope on detail: scoped staff get a
      // silent 404 for another branch's booking (no existence
      // leak). The driver, a guest capability and the platform
      // admin are not branch-scoped.
      if (staffContext && isSupplier && !isAdmin && !isOwner && !isValidSession
        && !bookingInLocationScope(staffContext, booking.pickupLocation, booking.dropOffLocation)) {
        res.sendStatus(404)
        return
      }

      // GA-PAR-22: a trashed booking is returned in full to the owning
      // agency / platform admin only; every other caller (the customer,
      // a checkout session) gets a silent 404 (OQ-7).
      if (booking.deletedAt && !isSupplier && !isAdmin) {
        res.sendStatus(404)
        return
      }

      // GH-17 — the flag on the wire is always ledger-derived, even if a
      // past write path missed its sync (B1/B4 legacy rows read paid while
      // stored false). Placed here, before the supplier shaping below,
      // because getContractReceivable resolves the supplier VAT rate from
      // the populated supplier. The stored value is not changed — the
      // ledger write paths sync it (see syncBookingPaidInFull).
      const receivable = await getContractReceivable(booking as Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'>)
      booking.isPayedInFull = receivable.outstandingBalance <= 0
      // GH-38c(ii) - ledger-derived balance, attached only after the
      // ownership check above (no balance leak to other callers).
      booking.outstandingBalance = receivable.outstandingBalance
      // R6-31 — depositHeld is what is actually held, not the
      // refundable figure: a booking with a 2,000 deposit and 0
      // collected holds 0, and the contract view is the place that
      // shows the refundable figure (GH-39 W2 2.2). B2 — the shared
      // derivation: after settlement the net Deposit leg equals the
      // kept amount, which is no longer held; depositDue rides along
      // so clients never recompute it from held.
      booking.depositHeld = receivable.depositHeld
      booking.depositDue = receivable.depositDue
      booking.balanceDueAt = receivable.dueAt
      booking.balanceOverdue = receivable.overdue
      // R13-CX-02 — the receipt's "already paid" row (rent paid +
      // deposit held) and the refundable-deposit figure it compares
      // against. Cast: env.Booking declares only the fields the
      // receipt had before (outstandingBalance / depositHeld); the
      // lean object serialises as-is, same as getCar's oneWayFee.
      ;(booking as unknown as Record<string, unknown>).postedPayments = receivable.postedPayments
      ;(booking as unknown as Record<string, unknown>).refundableDeposit = receivable.refundableDeposit

      const { language } = req.params

      booking.supplier = {
        _id: booking.supplier._id,
        fullName: booking.supplier.fullName,
        avatar: booking.supplier.avatar,
        payLater: booking.supplier.payLater,
        whatsappNumber: booking.supplier.whatsappNumber,
        rib: booking.supplier.rib,
        priceChangeRate: booking.supplier.priceChangeRate,
      }

      booking.car.supplier = {
        _id: booking.car.supplier._id,
        fullName: booking.car.supplier.fullName,
        avatar: booking.car.supplier.avatar,
        payLater: booking.car.supplier.payLater,
        priceChangeRate: booking.car.supplier.priceChangeRate,
      }

      booking.pickupLocation.name = resolveLocationTranslation(booking.pickupLocation.values, language)
      booking.dropOffLocation.name = resolveLocationTranslation(booking.dropOffLocation.values, language)
      // F4 / W1 #7 — late-return read model (Active + past `to`); a
      // computed flag only, never a stored state.
      ;(booking as unknown as Record<string, unknown>).overdue = isBookingOverdue({
        lifecycle: booking.lifecycle,
        to: booking.to,
      })

      // R2-A15 - the driver's own verified state + email, for the
      // CheckoutStatus activation notice. Rides on the existing
      // session/ownership checks above (the sessionId capability path
      // already returns the full booking to whoever holds the return
      // URL, so these two fields add no new exposure class). Detail
      // only - never attached on the list endpoint getBookings.
      ;(booking as unknown as Record<string, unknown>).driverVerified = (booking.driver as env.UserInfo)?.verified ?? false
      ;(booking as unknown as Record<string, unknown>).driverEmail = (booking.driver as env.UserInfo)?.email

      // GA-PAR-12: signing secrets never leave the server. The nonce is
      // `select: false` (absent here by construction) and is deleted
      // defensively; the signature record is reduced to its derived
      // state — presence + signedAt — so the stored file name and
      // content hash stay server-side.
      // WhatsApp payment flow: everything the customer needs to pay
      // by bank transfer and send the proof over WhatsApp, plus the
      // state of their declaration. Enabled only when the agency set
      // a WhatsApp number (never invented). Bank details are the
      // agency's own RIB row (Wave 2.6), falling back to the supplier
      // rib field. Attached after the ownership check above.
      const whatsappNumber = String((booking.supplier as env.UserInfo)?.whatsappNumber || '').trim()
      const whatsappEnabled = whatsappNumber.length > 0
      // R16 P2-1 — a WhatsApp declaration posts Rent-purpose only, so
      // the amount the panel asks the customer to transfer is capped
      // at the Rent remaining; approved-charge balances ride along as
      // chargeAmountDue (counter-only: a Charge credit reclassifies
      // kept deposit, it is not new bank-transfer money). Asking for
      // the full outstanding stranded transfers the declare then
      // refused OVERPAYMENT with no queue row.
      const rentRemaining = whatsappEnabled && receivable.outstandingBalance > 0
        ? Math.max(0, (await getPurposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Rent)).remaining)
        : 0
      const whatsappAmountDue = Math.min(receivable.outstandingBalance, rentRemaining)
      const whatsappChargeAmountDue = Number(Math.max(0, receivable.outstandingBalance - whatsappAmountDue).toFixed(2))
      // R16 P3-1 — bank details (IBAN/RIB) are attached only when the
      // customer can actually pay by transfer right now: feature on,
      // a Rent amount due, and a non-terminal booking. (A Completed
      // booking with rent still outstanding stays payable — the
      // balance is live; paid/cancelled/void attach nothing.)
      const whatsappPayable = whatsappEnabled
        && whatsappAmountDue > 0
        && ![bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)
        && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled
      const [agencyBankDetails, pendingWhatsAppClaim, lastWhatsAppRejection] = await Promise.all([
        whatsappPayable
          ? BankDetails.findOne({ supplier: booking.supplier._id }).select('accountHolder bankName iban swiftBic').lean()
          : Promise.resolve(null),
        RentalPayment.findOne({
          booking: booking._id,
          source: bookcarsTypes.RentalPaymentSource.WhatsApp,
          status: { $in: [bookcarsTypes.RentalPaymentStatus.Pending, bookcarsTypes.RentalPaymentStatus.RefundOwed] },
        }).sort({ createdAt: -1 }).lean(),
        RentalPayment.findOne({
          booking: booking._id,
          source: bookcarsTypes.RentalPaymentSource.WhatsApp,
          status: bookcarsTypes.RentalPaymentStatus.Rejected,
        }).sort({ rejectedAt: -1, createdAt: -1 }).lean(),
      ])
      if (!whatsappPayable) {
        delete (booking.supplier as unknown as Record<string, unknown>).rib
      }
      // R16 P3-3 — a rejection is only CURRENT while nothing newer has
      // happened on the booking: a posted payment after the rejection
      // (the customer paid another way / a later claim confirmed) or a
      // newer WhatsApp declaration supersedes it, and the old reason
      // must not reappear as if it were the latest word.
      let currentWhatsAppRejection = lastWhatsAppRejection
      if (currentWhatsAppRejection?.rejectedAt) {
        const rejectedAt = new Date(currentWhatsAppRejection.rejectedAt)
        const superseded = await RentalPayment.exists({
          booking: booking._id,
          _id: { $ne: currentWhatsAppRejection._id },
          $or: [
            // A newer declaration (any state) replaces the rejection.
            { source: bookcarsTypes.RentalPaymentSource.WhatsApp, createdAt: { $gt: rejectedAt } },
            // Money posted after the rejection (created, confirmed or
            // settled after it) makes the rejection history.
            {
              $and: [
                { $or: postedStatusOr },
                {
                  $or: [
                    { createdAt: { $gt: rejectedAt } },
                    { confirmedAt: { $gt: rejectedAt } },
                    { settledAt: { $gt: rejectedAt } },
                  ],
                },
              ],
            },
          ],
        })
        if (superseded) {
          currentWhatsAppRejection = null
        }
      }
      ;(booking as unknown as Record<string, unknown>).whatsappPayment = {
        enabled: whatsappEnabled,
        whatsappNumber: whatsappNumber || undefined,
        bankDetails: agencyBankDetails
          ? {
            accountHolder: agencyBankDetails.accountHolder,
            bankName: agencyBankDetails.bankName,
            iban: agencyBankDetails.iban,
            swiftBic: agencyBankDetails.swiftBic,
          }
          : null,
        rib: whatsappPayable ? ((booking.supplier as env.UserInfo)?.rib || undefined) : undefined,
        amountDue: whatsappAmountDue,
        chargeAmountDue: whatsappChargeAmountDue,
        currency: receivable.currency,
        pendingClaim: pendingWhatsAppClaim
          ? {
            _id: pendingWhatsAppClaim._id.toString(),
            amount: pendingWhatsAppClaim.amount,
            currency: pendingWhatsAppClaim.currency,
            declaredAt: (pendingWhatsAppClaim as { createdAt?: Date }).createdAt,
            reference: pendingWhatsAppClaim.reference,
            status: pendingWhatsAppClaim.status,
            // R16 P3-3 — undecided past the expiry window: the panel
            // offers redeclaration instead of a dead-end pending note.
            stale: pendingWhatsAppClaim.status === bookcarsTypes.RentalPaymentStatus.Pending
              && isWhatsAppClaimStale((pendingWhatsAppClaim as { createdAt?: Date }).createdAt, new Date(), env.WHATSAPP_CLAIM_EXPIRY_DAYS),
          }
          : null,
        lastRejection: currentWhatsAppRejection
          ? {
            reason: currentWhatsAppRejection.rejectionReason || '',
            rejectedAt: currentWhatsAppRejection.rejectedAt,
          }
          : null,
      } satisfies bookcarsTypes.WhatsAppPaymentInfo

      delete booking.signingNonce
      if (booking.onlineSignature) {
        booking.onlineSignature = publicOnlineSignature(booking.onlineSignature) as env.Booking['onlineSignature']
      }
      // R15 (P2-7) — capability-only reads are masked: reference,
      // status, car, dates and amounts stay (the receipt page),
      // contact PII and payment/session identifiers go. A checkout
      // session keeps driverEmail (CheckoutStatus resend flow);
      // a guest token does not. Owner/supplier/admin unchanged.
      delete (booking as unknown as Record<string, unknown>).guestAccessTokenHash
      // Wave D (auth P3-14) — the checkout sessionId is a bearer
      // capability; supplier/staff/admin readers never need it.
      if (isSupplier || isAdmin) {
        delete (booking as unknown as Record<string, unknown>).sessionId
      }
      if (!isOwner && !isSupplier && !isAdmin) {
        const view = booking as unknown as Record<string, any>
        delete view.sessionId
        delete view.paymentIntentId
        delete view.payBalancePaymentIntentId
        delete view.paypalOrderId
        delete view.customerId
        delete view.disputeReason
        if (view.driver && typeof view.driver === 'object') {
          view.driver = {
            ...view.driver,
            email: isCheckoutSession ? view.driver.email : maskEmail(view.driver.email),
            phone: maskPhone(view.driver.phone),
          }
        }
        if (!isCheckoutSession) {
          view.driverEmail = maskEmail(view.driverEmail)
        }
        if (view._additionalDriver && typeof view._additionalDriver === 'object') {
          view._additionalDriver = {
            ...view._additionalDriver,
            email: maskEmail(view._additionalDriver.email),
            phone: maskPhone(view._additionalDriver.phone),
            birthDate: undefined,
          }
        }
      }

      // 25 Dec 2026 — actual sortie/retour + last known car reading
      // (odometer/fuel prefill for the next inspection form). The
      // reading is agency-only; actual times ride the ownership
      // checks above like the planned dates already do.
      await attachActualTimes([booking as unknown as Record<string, unknown>])
      if (isSupplier || isAdmin) {
        const lastReading = await ContractInspection.findOne({
          car: booking.car._id,
          supplier: booking.supplier._id,
        }).select('odometer fuelLevel occurredAt type').sort({ occurredAt: -1, createdAt: -1 }).lean()
        if (lastReading && (lastReading.odometer != null || lastReading.fuelLevel != null)) {
          ;(booking as unknown as Record<string, unknown>).carLastReading = {
            odometer: lastReading.odometer ?? undefined,
            fuelLevel: lastReading.fuelLevel ?? undefined,
            occurredAt: lastReading.occurredAt,
            type: lastReading.type,
          }
        }
      }

      // Full-SAAS 2026-12-24 (Track C): Mechanic reads bookings for
      // inspections, never money. Server-side field removal.
      if (staffContext?.role === bookcarsTypes.AgencyRole.Mechanic) {
        res.json(maskMoneyForRole(booking as unknown as Record<string, unknown>, staffContext.role))
        return
      }
      res.json(booking)
      return
    }

    logger.error('[booking.getBooking] Booking not found:', id)
    // R-2: a nonexistent booking is a 404, not 204. All three callers
    // (frontend Booking / CheckoutStatus, admin UpdateBooking) wrap
    // getBooking in try/catch, so the rejection reaches their error
    // state; a 204 resolved with an empty string instead.
    res.sendStatus(404)
  } catch (err) {
    logger.error(`[booking.getBooking] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}


/**
 * WhatsApp payment flow (user decision 10 Dec 2026) — the customer
 * declares "I sent the bank transfer and the proof over WhatsApp".
 * This creates ONE Pending ledger entry (method BankTransfer, source
 * WhatsApp, purpose Rent): no money is posted until staff confirm
 * receipt from the WhatsApp queue, which runs the same confirm path
 * (cap re-validation, bank-session link, booking status refresh,
 * LIFE-08 deadline) as every other pending entry. Identity is the
 * owner token or the checkout sessionId capability, exactly like
 * getBooking. The amount defaults to the outstanding balance; the
 * deposit stays due at pickup, as the checkout already shows.
 * One pending claim per booking: a retry returns the existing claim,
 * a different amount while one is pending is a 409 (staff decide the
 * first claim, then the customer may declare again).
 */
export const declareWhatsAppPayment = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking id')
      return
    }
    const { amount: rawAmount, reference: rawReference, sessionId } = (req.body || {}) as bookcarsTypes.DeclareWhatsAppPaymentPayload
    const reference = typeof rawReference === 'string' ? rawReference.trim() : ''
    if (reference.length > 160) {
      res.status(400).send('Invalid reference')
      return
    }
    // R16 P1-3 — select the guest-token hash + expiry: a customer who
    // arrived via reference + email lookup holds the round-15 guest
    // token (forwarded as sessionId by the panel), not the checkout
    // session. Declare accepts it exactly like getBooking does.
    const booking = await Booking.findById(id).select('_id supplier driver status lifecycle deletedAt sessionId reference price financialSnapshot to +guestAccessTokenHash guestAccessExpiresAt')
    if (!booking || booking.deletedAt) {
      res.sendStatus(404)
      return
    }
    const isOwner = !!req.user?._id && booking.driver.toString() === req.user._id.toString()
    const isValidSession = (!!sessionId && booking.sessionId === sessionId)
      || guestTokenMatches(booking as { guestAccessTokenHash?: string, guestAccessExpiresAt?: Date }, sessionId)
    if (!isOwner && !isValidSession) {
      res.status(403).send('Forbidden: Access denied')
      return
    }
    if ([bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)) {
      res.status(409).send('A cancelled or void booking cannot receive a WhatsApp payment declaration')
      return
    }
    const supplier = await User.findById(booking.supplier).select('whatsappNumber').lean()
    if (!String(supplier?.whatsappNumber || '').trim()) {
      res.status(409).send('WhatsApp payment is not enabled for this agency')
      return
    }
    // R16 P2-2 — the existing-claim check and the post run inside the
    // per-booking lock (reentrant for postRentalPayment), so two
    // concurrent declares cannot both pass the check; the partial
    // unique index on (booking) for Pending WhatsApp claims is the
    // cross-process backstop, recovered below as the existing claim.
    const outcome = await withBookingLock(booking._id.toString(), async (): Promise<{ status: number, body: unknown }> => {
      const fresh = await Booking.findById(booking._id).select('_id status lifecycle').lean()
      if (!fresh || [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(fresh.status)) {
        return { status: 409, body: 'A cancelled or void booking cannot receive a WhatsApp payment declaration' }
      }
      const receivable = await getContractReceivable(booking as Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'>)
      if (receivable.outstandingBalance <= 0) {
        return { status: 409, body: 'Nothing is outstanding on this booking' }
      }
      // R16 P2-1 — the declaration posts Rent-purpose only: cap the
      // declarable amount at the Rent remaining (the panel's
      // amountDue). Approved-charge balances settle at the counter.
      const rentRemaining = Math.max(0, (await getPurposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Rent)).remaining)
      if (rentRemaining <= 0) {
        return { status: 409, body: 'Only approved charges are outstanding on this booking; they must be settled at the counter' }
      }
      const amount = rawAmount === undefined ? Math.min(receivable.outstandingBalance, rentRemaining) : (typeof rawAmount === 'number' ? rawAmount : Number.NaN)
      if (!Number.isFinite(amount) || amount <= 0) {
        return { status: 400, body: 'Invalid amount' }
      }
      if (amount > rentRemaining + 0.005) {
        return { status: 409, body: 'The declared amount exceeds the remaining rental balance; approved charges must be settled at the counter' }
      }
      const existingClaim = await RentalPayment.findOne({
        booking: booking._id,
        source: bookcarsTypes.RentalPaymentSource.WhatsApp,
        status: bookcarsTypes.RentalPaymentStatus.Pending,
      }).sort({ createdAt: -1 })
      if (existingClaim) {
        if (Math.abs(existingClaim.amount - amount) < 0.005) {
          return { status: 200, body: existingClaim }
        }
        // R16 P3-3 — expiry: a Pending claim undecided past
        // BC_WHATSAPP_CLAIM_EXPIRY_DAYS (default 7) no longer blocks a
        // different-amount redeclaration forever. The stale claim is
        // NOT silently rejected (its transfer may have arrived): it
        // moves to the explicit refund-owed / needs-review state for
        // staff to verify, and the new declaration below becomes the
        // single Pending claim. The flip is conditional on the claim
        // still being Pending, inside the booking lock.
        const stale = isWhatsAppClaimStale(
          (existingClaim as { createdAt?: Date }).createdAt,
          new Date(),
          env.WHATSAPP_CLAIM_EXPIRY_DAYS,
        )
        if (!stale) {
          return { status: 409, body: 'A WhatsApp payment declaration is already awaiting confirmation for this booking' }
        }
        const superseded = await RentalPayment.findOneAndUpdate(
          { _id: existingClaim._id, status: bookcarsTypes.RentalPaymentStatus.Pending },
          {
            $set: {
              status: bookcarsTypes.RentalPaymentStatus.RefundOwed,
              refundOwedAt: new Date(),
              refundOwedReason: `Superseded by a customer redeclaration after ${env.WHATSAPP_CLAIM_EXPIRY_DAYS} day(s) without a decision; verify whether the original transfer arrived and refund if owed`,
            },
          },
          { new: true },
        )
        if (!superseded) {
          return { status: 409, body: 'A WhatsApp payment declaration is already awaiting confirmation for this booking' }
        }
        logger.info(`[booking.declareWhatsAppPayment] Stale WhatsApp claim ${existingClaim._id.toString()} on booking ${booking._id.toString()} moved to refund-owed review; customer redeclared ${amount} ${receivable.currency}`)
      }
      try {
        const payment = await postRentalPayment({
          bookingId: booking._id,
          supplierId: booking.supplier,
          date: new Date(),
          amount,
          currency: receivable.currency,
          method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
          purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
          direction: bookcarsTypes.RentalPaymentDirection.Credit,
          source: bookcarsTypes.RentalPaymentSource.WhatsApp,
          status: bookcarsTypes.RentalPaymentStatus.Pending,
          idempotencyKey: `whatsapp-claim-${booking._id.toString()}-${Date.now()}`,
          actorId: booking.driver,
          reference: reference || booking.reference || undefined,
          note: 'WhatsApp bank-transfer declaration awaiting staff confirmation',
        })
        return { status: 201, body: payment }
      } catch (postErr) {
        // Cross-process duplicate-claim race: the partial unique index
        // refused the second Pending claim — answer with the winner.
        if (typeof postErr === 'object' && postErr !== null && (postErr as { code?: number }).code === 11000) {
          const winner = await RentalPayment.findOne({
            booking: booking._id,
            source: bookcarsTypes.RentalPaymentSource.WhatsApp,
            status: bookcarsTypes.RentalPaymentStatus.Pending,
          }).sort({ createdAt: -1 })
          if (winner) {
            return Math.abs(winner.amount - amount) < 0.005
              ? { status: 200, body: winner }
              : { status: 409, body: 'A WhatsApp payment declaration is already awaiting confirmation for this booking' }
          }
        }
        throw postErr
      }
    })
    if (typeof outcome.body === 'string') {
      res.status(outcome.status).send(outcome.body)
    } else {
      // R30: a NEW declaration (201) notifies all active agency
      // staff — before this, nobody was told and the customer who
      // sent the transfer waited until someone opened the queue.
      // The idempotent retry (200, existing claim) does not
      // re-notify. Best-effort: notifyAgencyStaff never throws.
      if (outcome.status === 201) {
        const claim = outcome.body as { amount?: number, currency?: string }
        const driver = await User.findById(booking.driver).select('fullName').lean()
        await notifyAgencyStaff({
          supplierId: booking.supplier.toString(),
          actorName: driver?.fullName,
          messageKey: 'WHATSAPP_DECLARATION_NOTIFICATION',
          bookingId: booking._id.toString(),
          displayId: booking.reference || booking._id.toString(),
          detail: claim.amount ? `(${claim.amount} ${claim.currency || ''})`.trim() : undefined,
          adminPath: 'whatsapp-payments',
          subjectType: 'whatsapp-declaration',
        })
      }
      res.status(outcome.status).json(outcome.body)
    }
  } catch (err) {
    if (err instanceof LedgerError) {
      res.status(err.code === 'BOOKING_NOT_FOUND' ? 404 : 409).send(err.message)
      return
    }
    logger.error(`[booking.declareWhatsAppPayment] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Booking by sessionId.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getBookingId = async (req: Request, res: Response) => {
  const { sessionId } = req.params

  try {
    const booking = await Booking.findOne({ sessionId })

    if (!booking) {
      logger.error('[booking.getBookingId] Booking not found for presented session')
      res.sendStatus(204)
      return
    }
    res.json(booking?._id.toString())
  } catch (err) {
    logger.error(`[booking.getBookingId] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// R2-A15 - guest booking lookup by reference + email. No oracle: a wrong
// reference OR a wrong email answers the same generic 404.
// R15 (P2-7) — lookup no longer returns the permanent checkout
// sessionId. It mints a short-lived guest token (2h, hash stored,
// rotated every lookup) and returns it as both `guestToken` and
// `sessionId` so the current frontend navigation
// (/booking?b=..&session=..) keeps working; getBooking accepts it
// via ?sessionId= or ?guestToken= and masks PII on that read.
// CONTRACT: sessionId in THIS response is the guest token, not
// booking.sessionId; on expiry the guest re-runs lookup.
export const lookupGuestBooking = async (req: Request, res: Response) => {
  const { reference, email } = (req.body || {}) as { reference?: string, email?: string }
  if (!reference || !email) {
 res.status(400).send('Reference and email are required'); return
}
  const booking = await Booking.findOne({ reference: String(reference).trim() }).populate<{ driver: env.UserInfo }>('driver', 'email')
  if (!booking || booking.deletedAt || (booking.driver as env.UserInfo)?.email?.toLowerCase() !== String(email).trim().toLowerCase()) {
    res.status(404).send('No booking found for this reference and email')
    return
  }
  const guestToken = randomBytes(32).toString('base64url')
  const guestAccessExpiresAt = new Date(Date.now() + GUEST_ACCESS_TTL_MS)
  booking.guestAccessTokenHash = hashGuestToken(guestToken)
  booking.guestAccessExpiresAt = guestAccessExpiresAt
  await booking.save()
  res.json({
    bookingId: booking._id,
    sessionId: guestToken,
    guestToken,
    guestAccessExpiresAt,
    expiresAt: guestAccessExpiresAt,
  })
}

/**
 * Recompute a car's rating aggregate from real ratings only (PS-03, D4).
 * The average is rounded to 2 decimals; a car with no ratings has no
 * aggregate (rating null, ratingCount 0) and the frontend shows nothing.
 */
const recomputeCarRating = async (carId: mongoose.Types.ObjectId | string) => {
  const rows = await Rating.aggregate<{ count: number, total: number }>([
    { $match: { car: new mongoose.Types.ObjectId(String(carId)) } },
    { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$stars' } } },
  ])
  const ratingCount = rows[0]?.count || 0
  const rating = ratingCount > 0 ? Math.round((rows[0].total / ratingCount) * 100) / 100 : null
  await Car.updateOne({ _id: carId }, { $set: { rating, ratingCount } })
  return { rating, ratingCount }
}

/**
 * PS-03 (D4) — submit one rating for a completed booking. Identity is
 * the checkout session token (the same check getBooking uses) OR the
 * booking reference + driver email (the same check lookupGuestBooking
 * uses): a wrong reference/email answers 404, never an oracle. Only a
 * completed rental can be rated — lifecycle Completed, or Active /
 * ReturnReview with a handover inspection on file — and whose return
 * date has passed; cancelled or voided bookings cannot be rated; a
 * second rating for the same booking is a 409.
 */
export const submitRating = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const { stars, comment, sessionId, reference, email } = (req.body || {}) as {
      stars?: unknown, comment?: unknown, sessionId?: string, reference?: string, email?: string
    }
    if (!Number.isInteger(stars) || (stars as number) < 1 || (stars as number) > 5) {
      res.status(400).send('Stars must be an integer from 1 to 5')
      return
    }
    if (comment !== undefined && (typeof comment !== 'string' || comment.length > 1000)) {
      res.status(400).send('Comment must be at most 1000 characters')
      return
    }
    const booking = await Booking.findById(id).populate<{ driver: env.UserInfo }>('driver', 'email').select('+guestAccessTokenHash').lean()
    if (!booking || booking.deletedAt) {
      res.status(404).send('Booking not found')
      return
    }
    const sessionOk = (!!sessionId && !!booking.sessionId && String(sessionId) === String(booking.sessionId)) || guestTokenMatches(booking as { guestAccessTokenHash?: string, guestAccessExpiresAt?: Date }, sessionId)
    const referenceOk = !!reference && !!email && !!booking.reference
      && String(reference).trim() === booking.reference
      && (booking.driver as env.UserInfo)?.email?.toLowerCase() === String(email).trim().toLowerCase()
    if (!sessionOk && !referenceOk) {
      res.status(404).send('No booking found for this reference and email')
      return
    }
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('This booking cannot be rated')
      return
    }
    // R11-N02 — a rating is a completed-rental verdict, not a date
    // check: require lifecycle Completed, or Active / ReturnReview
    // with a handover inspection on file (the car was actually
    // handed over). A Confirmed booking whose return date passed
    // without completion is not rateable.
    if (booking.lifecycle !== bookcarsTypes.ContractLifecycle.Completed) {
      const rateableInProgress = [bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)
        && await ContractInspection.exists({ booking: booking._id, type: bookcarsTypes.InspectionType.Handover })
      if (!rateableInProgress) {
        res.status(409).send('This booking cannot be rated yet')
        return
      }
    }
    if (new Date(booking.to).getTime() > Date.now()) {
      res.status(409).send('This booking cannot be rated yet')
      return
    }
    const existing = await Rating.findOne({ booking: booking._id }).lean()
    if (existing) {
      res.status(409).send('This booking has already been rated')
      return
    }
    const rating = new Rating({
      booking: booking._id,
      car: booking.car,
      driver: (booking.driver as env.UserInfo)?._id,
      stars: stars as number,
      comment: typeof comment === 'string' && comment.trim() ? comment.trim() : undefined,
    })
    await rating.save()
    const aggregate = await recomputeCarRating(booking.car)
    res.status(201).json({ stars: rating.stars, comment: rating.comment || null, rating: aggregate.rating, ratingCount: aggregate.ratingCount })
  } catch (err) {
    // Unique-index race: a second concurrent submit for the same
    // booking is a 409, not a 500.
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).send('This booking has already been rated')
      return
    }
    logger.error('[booking.submitRating]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * PS-03 (D4) — read the rating left for a booking, if any. Same
 * identity checks as submitRating; a booking with no rating answers 404.
 */
export const getRating = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const sessionId = req.query.sessionId as string | undefined
    const reference = req.query.reference as string | undefined
    const email = req.query.email as string | undefined
    const booking = await Booking.findById(id).populate<{ driver: env.UserInfo }>('driver', 'email').select('+guestAccessTokenHash').lean()
    if (!booking || booking.deletedAt) {
      res.status(404).send('Booking not found')
      return
    }
    const sessionOk = (!!sessionId && !!booking.sessionId && String(sessionId) === String(booking.sessionId)) || guestTokenMatches(booking as { guestAccessTokenHash?: string, guestAccessExpiresAt?: Date }, sessionId)
    const referenceOk = !!reference && !!email && !!booking.reference
      && String(reference).trim() === booking.reference
      && (booking.driver as env.UserInfo)?.email?.toLowerCase() === String(email).trim().toLowerCase()
    if (!sessionOk && !referenceOk) {
      res.status(404).send('No booking found for this reference and email')
      return
    }
    const rating = await Rating.findOne({ booking: booking._id }).lean()
    if (!rating) {
      res.status(404).send('No rating for this booking')
      return
    }
    res.json({ stars: rating.stars, comment: rating.comment || null, createdAt: rating.createdAt })
  } catch (err) {
    logger.error('[booking.getRating]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Bookings.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getBookings = async (req: Request, res: Response) => {
  try {
    // R7 checkout round: a request with no body at all is the same
    // malformed payload as a missing `statuses` (400 below), never
    // a TypeError 500 on body.statuses.
    const body = (req.body || {}) as bookcarsTypes.GetBookingsPayload
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 10000)
    // R-1: validate before the query so a bad page/size or a missing
    // `statuses` fails fast with a specific 400 instead of a Mongoose
    // throw in the catch (opaque "Internal Error: "). Same message as
    // the finance lists (`parsePagination`) for page/size. R22: size
    // is capped at 10000 — the vehicle scheduler legitimately
    // requests exactly that; anything larger is refused.
    if (!Number.isInteger(page) || !Number.isInteger(size) || page < 1 || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (!Array.isArray(body.statuses)) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_STATUSES')
      return
    }
    // R21: malformed body fields are a 400, never a 500 (suppliers.map
    // on a missing/string value, escapeStringRegexp on a non-string
    // keyword, new ObjectId on a bad car/location id, invalid
    // dateBetween into casablancaDayBounds).
    if (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !helper.isValidObjectId(id))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_SUPPLIERS')
      return
    }
    if (body.filter !== undefined && (typeof body.filter !== 'object' || body.filter === null || Array.isArray(body.filter))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_FILTER')
      return
    }
    if (body.filter?.keyword !== undefined && typeof body.filter.keyword !== 'string') {
      sendApiError(req, res, 400, 'INVALID_BOOKING_KEYWORD')
      return
    }
    if (body.user !== undefined && body.user !== null && body.user !== '' && !helper.isValidObjectId(body.user)) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_FILTER')
      return
    }
    if (body.car !== undefined && body.car !== null && body.car !== '' && !helper.isValidObjectId(body.car)) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_CAR')
      return
    }
    if ((body.filter?.pickupLocation && !helper.isValidObjectId(body.filter.pickupLocation))
      || (body.filter?.dropOffLocation && !helper.isValidObjectId(body.filter.dropOffLocation))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_LOCATION_FILTER')
      return
    }
    if (body.filter?.channel !== undefined && !Object.values(bookcarsTypes.BookingChannel).includes(body.filter.channel)) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_FILTER')
      return
    }
    if (body.filter?.dateBetween && Number.isNaN(new Date(body.filter.dateBetween).getTime())) {
      sendApiError(req, res, 400, 'INVALID_DATE_FILTER')
      return
    }
    let suppliers = body.suppliers.map((id) => new mongoose.Types.ObjectId(id))
    const {
      statuses,
      user,
      car,
    } = body
    // R7-15 — the from/to bounds go through parseDateRange (R6-14):
    // a date-only `to` is the END of that Casablanca wall day, so
    // bookings returning during the `to` day are included (the raw
    // $lte on the parsed bound cut the day at its local midnight).
    // (The dateBetween branch already uses casablancaDayBounds.)
    const { from, to, invalid: rangeInvalid } = parseDateRange(
      body.filter?.from ? String(body.filter.from) : undefined,
      body.filter?.to ? String(body.filter.to) : undefined,
    )
    if (rangeInvalid) {
      sendApiError(req, res, 400, 'INVALID_DATE_FILTER')
      return
    }
    const dateBetween = (body.filter && body.filter.dateBetween && new Date(body.filter.dateBetween)) || null
    const pickupLocation = (body.filter && body.filter.pickupLocation) || null
    const dropOffLocation = (body.filter && body.filter.dropOffLocation) || null
    let keyword = (body.filter && body.filter.keyword) || ''
    const options = 'i'

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser) {
      logger.error(`[booking.getBookings] Unauthorized attempt to get bookings by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }
    // end of security check

    // Empty-lists fix (23 Dec 2026): a platform admin sending no
    // supplier selector (empty scope list) reads every agency's
    // contracts, never an empty $in. Staff/owner were forced to
    // their own agency above.
    const adminAggregate = sessionUser.type === bookcarsTypes.UserType.Admin && suppliers.length === 0
    const $match: mongoose.QueryFilter<any> = {
      // GA-PAR-22: live rows only — trashed bookings never leak into
      // the live list (the trash view has its own endpoint).
      // GAP-C1/M1 — `expireAt` no longer means "temporary": a pay-later
      // (Pending) hold carries it and must stay in the live list. Only
      // a Void placeholder is excluded (see notTemporaryBookingFilter).
      $and: [...(adminAggregate ? [] : [{ 'supplier._id': { $in: suppliers } }]), { status: { $in: statuses } }, notTemporaryBookingFilter(), { deletedAt: null }],
    }

    if (sessionUser.type === bookcarsTypes.UserType.User) {
      $match.$and!.push({ 'driver._id': { $eq: new mongoose.Types.ObjectId(sessionUser._id) } })
    }

    // GA #9 slice 2 - branch scope on the list: scoped staff see
    // bookings picking up or dropping off at their branches only.
    // Unscoped (owner/empty/admin aggregate) adds no clause, so the
    // pre-#9 list is unchanged. The same clause rides the pre-match
    // below on the raw ObjectId fields.
    const scope = locationScope(req.agency)
    const scopeIds = scope ? scope.map((id) => new mongoose.Types.ObjectId(id)) : null
    if (scopeIds) {
      $match.$and!.push({
        $or: [
          { 'pickupLocation._id': { $in: scopeIds } },
          { 'dropOffLocation._id': { $in: scopeIds } },
        ],
      })
    }

    // Driver/client detail page: only that driver's reservations.
    // (Was commented out, so the client page listed every booking.)
    // A plain User session is already pinned to itself above, so a
    // foreign id here can only narrow to empty, never widen.
    if (user) {
      $match.$and!.push({ 'driver._id': { $eq: new mongoose.Types.ObjectId(user) } })
    }
    if (car) {
      $match.$and!.push({ 'car._id': { $eq: new mongoose.Types.ObjectId(car) } })
    }
    if (body.filter?.channel) {
      $match.$and!.push({ channel: body.filter.channel })
    }

    if (dateBetween) {
      // R5-07 — the wall day on the Casablanca calendar, as a half-open
      // [start, end) pair of true local-midnight instants (was
      // process-local setHours(0,0,0,0)/(23,59,59,999): one hour off in
      // summer, so a booking at 00:30 local on the queried wall date
      // never matched it).
      const [dateBetweenStart, dateBetweenEnd] = casablancaDayBounds(dateBetween)

      $match.$and!.push({
        $and: [
          { from: { $lt: dateBetweenEnd } },
          { to: { $gte: dateBetweenStart } },
        ],
      })
    } else {
      // Calendar heavy fix 21 Dec 2026 — OVERLAP, not containment:
      // a booking belongs to the [from, to] window when it overlaps
      // it: starts <= window end AND ends > window start). The old
      // containment match hid month-crossing rentals from the
      // calendar (20 Dec -> 5 Jan invisible in December) and cut
      // returns on the `to` day. dateBetween above is already
      // overlap and stays authoritative when present (the old extra
      // `to` cap on top of it hid long rentals from the day view).
      $match.$and!.push(...bookingDateOverlapClauses(from, to))
    }
    if (pickupLocation) {
      $match.$and!.push({ 'pickupLocation._id': { $eq: new mongoose.Types.ObjectId(pickupLocation) } })
    }
    if (dropOffLocation) {
      $match.$and!.push({ 'dropOffLocation._id': { $eq: new mongoose.Types.ObjectId(dropOffLocation) } })
    }
    if (keyword) {
      const isObjectId = helper.isValidObjectId(keyword)
      if (isObjectId) {
        $match.$and!.push({
          _id: { $eq: new mongoose.Types.ObjectId(keyword) },
        })
      } else {
        keyword = escapeStringRegexp(keyword)
        $match.$and!.push({
          $or: [
            { reference: { $regex: keyword, $options: options } },
            { 'supplier.fullName': { $regex: keyword, $options: options } },
            { 'driver.fullName': { $regex: keyword, $options: options } },
            { 'car.name': { $regex: keyword, $options: options } },
            { 'car.licensePlate': { $regex: keyword, $options: options } },
          ],
        })
      }
    }

    const { language } = req.params

    // R14 perf/list (29 Dec 2026, R12 gap-hunt #10): pre-match on the
    // RAW booking fields before the five $lookups. The pipeline used
    // to join supplier/car/driver/locations for EVERY booking in the
    // database (all agencies) and only then $match - so one dashboard
    // page cost a full-collection join, and walking all pages (the
    // queue fix) would have multiplied that. Every clause below is
    // implied by the post-join $match above (raw ObjectId fields vs
    // their joined `._id`), so the result set is identical; the full
    // $match still runs after the joins for the joined-field clauses
    // (keyword on supplier/driver/car names). Keyword text therefore
    // has no pre-clause, except an ObjectId keyword, which is _id.
    const preMatchClauses: Record<string, unknown>[] = [
      ...(adminAggregate ? [] : [{ supplier: { $in: suppliers } }]),
      { status: { $in: statuses } },
      notTemporaryBookingFilter(),
      { deletedAt: null },
    ]
    if (sessionUser.type === bookcarsTypes.UserType.User) {
      preMatchClauses.push({ driver: { $eq: new mongoose.Types.ObjectId(sessionUser._id) } })
    }
    if (user) {
      preMatchClauses.push({ driver: { $eq: new mongoose.Types.ObjectId(user) } })
    }
    if (car) {
      preMatchClauses.push({ car: { $eq: new mongoose.Types.ObjectId(car) } })
    }
    if (body.filter?.channel) {
      preMatchClauses.push({ channel: body.filter.channel })
    }
    if (dateBetween) {
      const [dateBetweenStart, dateBetweenEnd] = casablancaDayBounds(dateBetween)
      preMatchClauses.push({ from: { $lt: dateBetweenEnd } }, { to: { $gte: dateBetweenStart } })
    } else {
      preMatchClauses.push(...bookingDateOverlapClauses(from, to))
    }
    if (pickupLocation) {
      preMatchClauses.push({ pickupLocation: { $eq: new mongoose.Types.ObjectId(pickupLocation) } })
    }
    if (dropOffLocation) {
      preMatchClauses.push({ dropOffLocation: { $eq: new mongoose.Types.ObjectId(dropOffLocation) } })
    }
    if (keyword && helper.isValidObjectId(keyword)) {
      preMatchClauses.push({ _id: { $eq: new mongoose.Types.ObjectId(keyword) } })
    }
    if (scopeIds) {
      preMatchClauses.push({ $or: [{ pickupLocation: { $in: scopeIds } }, { dropOffLocation: { $in: scopeIds } }] })
    }

    const data = await Booking.aggregate([
      { $match: { $and: preMatchClauses } },
      {
        $lookup: {
          from: 'User',
          let: { supplierId: '$supplier' },
          pipeline: [
            {
              $match: { $expr: { $eq: ['$_id', '$$supplierId'] } },
            },
          ],
          as: 'supplier',
        },
      },
      { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: false } },
      {
        $lookup: {
          from: 'Car',
          let: { carId: '$car' },
          pipeline: [
            {
              $match: { $expr: { $eq: ['$_id', '$$carId'] } },
            },
          ],
          as: 'car',
        },
      },
      { $unwind: { path: '$car', preserveNullAndEmptyArrays: false } },
      {
        $lookup: {
          from: 'User',
          let: { driverId: '$driver' },
          pipeline: [
            {
              $match: { $expr: { $eq: ['$_id', '$$driverId'] } },
            },
            {
              $project: { _id: 1, fullName: 1, avatar: 1 },
            },
          ],
          as: 'driver',
        },
      },
      { $unwind: { path: '$driver', preserveNullAndEmptyArrays: false } },
      {
        $lookup: {
          from: 'Location',
          let: { pickupLocationId: '$pickupLocation' },
          pipeline: [
            {
              $match: { $expr: { $eq: ['$_id', '$$pickupLocationId'] } },
            },
            {
              $lookup: {
                from: 'LocationValue',
                let: { values: '$values' },
                pipeline: [
                  {
                    $match: {
                      $and: [{ $expr: { $in: ['$_id', '$$values'] } }, { $expr: { $eq: ['$language', language] } }],
                    },
                  },
                ],
                as: 'value',
              },
            },
            {
              $addFields: { name: '$value.value' },
            },
          ],
          as: 'pickupLocation',
        },
      },
      {
        $unwind: { path: '$pickupLocation', preserveNullAndEmptyArrays: false },
      },
      {
        $lookup: {
          from: 'Location',
          let: { dropOffLocationId: '$dropOffLocation' },
          pipeline: [
            {
              $match: { $expr: { $eq: ['$_id', '$$dropOffLocationId'] } },
            },
            {
              $lookup: {
                from: 'LocationValue',
                let: { values: '$values' },
                pipeline: [
                  {
                    $match: {
                      $and: [{ $expr: { $in: ['$_id', '$$values'] } }, { $expr: { $eq: ['$language', language] } }],
                    },
                  },
                ],
                as: 'value',
              },
            },
            {
              $addFields: { name: '$value.value' },
            },
          ],
          as: 'dropOffLocation',
        },
      },
      {
        $unwind: {
          path: '$dropOffLocation',
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $match,
      },
      {
        $facet: {
          resultData: [{ $sort: { createdAt: -1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
          pageInfo: [
            {
              $count: 'totalRecords',
            },
          ],
        },
      },
    ])

    const bookings: env.BookingInfo[] = data[0].resultData

    for (const booking of bookings) {
      const { _id, fullName, avatar, priceChangeRate } = booking.supplier
      booking.supplier = { _id, fullName, avatar, priceChangeRate }
      // GA-PAR-12: aggregations bypass Mongoose `select: false`, so the
      // signing nonce is stripped here explicitly and the signature
      // record is reduced to presence + signedAt (see getBooking).
      const row = booking as unknown as Record<string, unknown>
      delete row.signingNonce
      // GA-PAR-22: lists carry the trash scalars (deletedAt /
      // deletedBy / deleteReason) but never the history (§3).
      delete row.trashHistory
      if (row.onlineSignature) {
        row.onlineSignature = publicOnlineSignature(row.onlineSignature as { signedAt?: Date })
      }
    }

    // Wave 1.6 — attach the posted refundable-deposit total per booking
    // so the list can split "Paid" into "Rent paid — deposit due" when
    // the deposit is still outstanding. Ruling 21 Dec 2026 — the same
    // read-model attaches rentOutstanding (rental total minus posted
    // Rent/Charge payments) so the list can label "Rent due — unpaid
    // {amount}" when a car went out with the rent unpaid.
    // R5 dashboard truth (29 Dec 2026, gap-hunt #5) — the page also
    // carries THE shared receivable figure per row
    // (outstandingBalance incl. APPROVED charges + VAT, depositDue,
    // cashToCollect, depositHeld) from the batched
    // getContractReceivables: constant queries for any page size, and
    // the dashboard chips/queues consume it directly instead of
    // recomputing a weaker client formula from the full payments
    // list. Legacy depositPaid/rentOutstanding derive from the same
    // figures (postedStatusOr universe, like the overdue endpoint).
    // Display-only read-model fields; the ledger stays the source.
    if (bookings.length > 0) {
      const receivables = await getContractReceivables(
        bookings as unknown as Parameters<typeof getContractReceivables>[0],
      )
      for (const booking of bookings) {
        if (!booking._id) {
          continue
        }
        const receivable = receivables.get(booking._id.toString())
        if (!receivable) {
          continue
        }
        const row = booking as unknown as Record<string, unknown>
        row.depositPaid = receivable.depositPayments
        row.rentOutstanding = Math.max(0, Number((
          receivable.rentalTotal - receivable.postedPayments - receivable.chargeCredits
        ).toFixed(2)))
        row.outstandingBalance = receivable.outstandingBalance
        row.depositDue = receivable.depositDue
        row.cashToCollect = receivable.cashToCollect
        row.depositHeld = receivable.depositHeld
        // Contract-card money strip (laneB \u00a72): same batched figures,
        // reshaped by the one builder; absent when there is no money
        // to show, and deleted wholesale for the mechanic below.
        const moneySummary = buildBookingMoneySummary(
          booking as unknown as Parameters<typeof buildBookingMoneySummary>[0],
          receivable,
        )
        if (moneySummary) {
          row.moneySummary = moneySummary
        }
      }
    }

    // 25 Dec 2026 — actual sortie/retour per row (one query for the
    // page) so the list never shows a planned 00:00 as the real time
    // once the car has gone out / come back.
    await attachActualTimes(bookings as unknown as Record<string, unknown>[])

    // Autopilot 2026-12-25: Mechanic masking covered the detail read
    // only; the list carried price/depositPaid/rentOutstanding.
    if (req.agency?.role === bookcarsTypes.AgencyRole.Mechanic) {
      data[0].resultData = bookings.map((booking) => maskMoneyForRole(
        booking as unknown as Record<string, unknown>, bookcarsTypes.AgencyRole.Mechanic,
      ))
    }
    res.json(data)
  } catch (err) {
    logger.error(`[booking.getBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check if a driver has Bookings.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const hasBookings = async (req: Request, res: Response) => {
  const { driver } = req.params

  try {
    if (!mongoose.isValidObjectId(driver) || !req.user) {
      res.status(400).send('Invalid driver')
      return
    }

    const sessionUser = req.user
    // GA-PAR-22: only LIVE bookings count (a client whose bookings are
    // all trashed reads as booking-free).
    const filter: mongoose.QueryFilter<env.Booking> = { driver: new mongoose.Types.ObjectId(driver), deletedAt: null }
    if (sessionUser.type === bookcarsTypes.UserType.User) {
      if (sessionUser._id.toString() !== driver) {
        res.status(403).send('Forbidden: Access denied')
        return
      }
    } else if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId || !mongoose.isValidObjectId(supplierId)) {
        res.status(403).send('Agency membership is required')
        return
      }
      filter.supplier = new mongoose.Types.ObjectId(supplierId)
    }

    const count = await Booking.find(filter).limit(1).countDocuments()
    res.sendStatus(count === 1 ? 200 : 204)
  } catch (err) {
    logger.error(`[booking.hasBookings] ${tDefault('ERROR')} ${driver}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
/**
 * Cancel a Booking.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const cancelBooking = async (req: Request, res: Response) => {
  const { id } = req.params

  // R7 checkout round: a malformed id is a client error (400), never
  // a CastError 500 from new ObjectId(id) below (same hardening as
  // updateStatus). A well-formed missing id still answers 204.
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).send('Invalid booking id')
    return
  }

  try {
    const booking = await Booking
      .findOne({
        _id: new mongoose.Types.ObjectId(id),
      })
      .populate<{ supplier: env.User }>('supplier')
      .populate<{ driver: env.User }>('driver')

    // Wave 2.9 — a booking whose terms forbid online cancellation
    // answers 409 with a plain message, not a silent 204 (the customer
    // must contact the agency). A missing booking still answers 204
    // (no oracle), and an already-filed request stays 204.
    if (booking && !booking.cancelRequest) {
      // begin of security check
      const sessionUserId = req.user?._id
      const sessionUser = sessionUserId ? await User.findById(sessionUserId) : null

      const isOwner = !!sessionUserId && booking.driver._id.toString() === sessionUserId
      const sessionAgencyId = agencySupplierId(req)
      // QA 12 Dec — this route has no agency middleware, so req.agency
      // is unset and agencySupplierId() fell back to the staff member's
      // own _id: staff booking-detail opens 403'd. Resolve the
      // membership against the booking's agency instead.
      const staffContext = sessionUser?.type === bookcarsTypes.UserType.Staff
        ? await getAgencyContext({ _id: String(sessionUser._id), type: sessionUser.type }, booking.supplier._id?.toString())
        : null
      const isSupplier = !!sessionUser
        && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
        && (booking.supplier._id?.toString() === sessionAgencyId
          || (!!staffContext && hasAgencyPermission(staffContext, AgencyPermission.ReadBookings)))
      const isAdmin = !!sessionUser && sessionUser.type === bookcarsTypes.UserType.Admin

      const guestRaw = (req.body?.guestToken || req.body?.sessionId || req.query?.guestToken || req.query?.sessionId) as string | undefined
      const isGuest = guestTokenMatches(booking as { guestAccessTokenHash?: string, guestAccessExpiresAt?: Date }, guestRaw)
      if (!isOwner && !isSupplier && !isAdmin && !isGuest) {
        logger.error(`[booking.cancelBooking] Forbidden attempt to cancel booking ${id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot cancel this booking')
        return
      }
      // end of security check

      // GA-PAR-22: a trashed booking cannot be cancelled — restore first.
      if (booking.deletedAt) {
        res.status(409).send(trashedMessage('booking'))
        return
      }

      // R8-42 — refuse cancel requests on dead bookings at filing
      // time: the same guard set executeStaffCancel already enforces,
      // moved here so junk never enters the queue (a Void placeholder,
      // an already-Cancelled booking, or a contract that already ran
      // its course). Missing bookings still answer 204 (no oracle).
      if (booking.status === bookcarsTypes.BookingStatus.Void) {
        res.status(409).send('TEMP_BOOKING: This is a temporary checkout booking; release it through the checkout flow instead of cancelling it.')
        return
      }
      if (booking.status === bookcarsTypes.BookingStatus.Cancelled) {
        res.status(409).send(`ALREADY_CANCELLED: Booking ${booking._id.toString()} is already cancelled.`)
        return
      }
      if ([
        bookcarsTypes.ContractLifecycle.Active,
        bookcarsTypes.ContractLifecycle.ReturnReview,
        bookcarsTypes.ContractLifecycle.Completed,
      ].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)) {
        res.status(409).send('CANCEL_AFTER_HANDOVER: The car has already been handed over; settle the contract through the return flow instead of cancelling it.')
        return
      }

      // Wave 2.9 — see the note above: online cancellation is off for
      // this booking.
      // R15: cancel request available on every booking; paid option only affects refund terms.

      // R13-LIFE-14 - a Pending charge makes the request un-actionable
      // (approve would 409 CANCEL_PENDING_CHARGES in executeStaffCancel):
      // refuse filing so junk never enters the queue. Same charge check
      // as guardTerminalCancel.
      const pendingCharge = await ContractCharge.findOne({ booking: booking._id, status: bookcarsTypes.ApprovalDecision.Pending }).select('_id').lean()
      if (pendingCharge) {
        res.status(409).send('CANCEL_PENDING_CHARGES: This booking has pending contract charges. Decide them first, then cancel.')
        return
      }

      booking.cancelRequest = true
      // F3 / W1 #9: stamp the request so the queue can order and display
      // it: previously the flag was write-only with no time or author).
      booking.cancelRequestAt = new Date()
      if (sessionUserId && mongoose.isValidObjectId(sessionUserId)) {
        booking.cancelRequestBy = new mongoose.Types.ObjectId(sessionUserId)
      }
      // R13-LIFE-13 - a new request supersedes any earlier denial.
      booking.cancelRequestDenyReason = undefined
      booking.cancelRequestDeniedAt = undefined
      booking.cancelRequestDeniedBy = undefined
      await booking.save()

      // Notify supplier
      const supplier = await User.findById(booking.supplier)
      if (!supplier) {
        logger.info(`Supplier ${booking.supplier} not found`)
        res.sendStatus(204)
        return
      }
      await notify(booking.driver, booking._id.toString(), supplier, tFor(supplier.language, 'CANCEL_BOOKING_NOTIFICATION'), booking.reference || booking._id.toString())

      // Notify admin
      const admin = !!env.ADMIN_EMAIL && (await User.findOne({ email: env.ADMIN_EMAIL, type: bookcarsTypes.UserType.Admin }))
      if (admin) {
        await notify(booking.driver, booking._id.toString(), admin, tFor(admin.language, 'CANCEL_BOOKING_NOTIFICATION'), booking.reference || booking._id.toString())
      }

      res.sendStatus(200)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[booking.cancelBooking] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F3 / W1 #1 + #9 + W4 GAP-11 — the staff cancel workflow.
 *
 * Paid/Deposit bookings could not be cancelled in-app at all: `update` /
 * `updateStatus` refuse leaving a payment status and `cancelBooking`
 * above only sets a flag nobody consumes. This is the replacement path:
 * a reasoned staff cancel that (a) sets `status: Cancelled` +
 * `lifecycle: Cancelled` in one save — the car is freed for the dates
 * because `Cancelled` reserves nothing (bookingReservationHelper) —
 * (b) executes the staff member's explicit refund decision, and (c)
 * records the decision with the amounts at stake so the money is
 * auditable.
 *
 * The refund amount is NEVER auto-decided here (ADR-001 deposit
 * release/retain/refund rules are an open owner decision — GAPS.md §5):
 * `full` reverses every posted payment through the F1 reversal path
 * (`reverseRentalPayment` — provider refund first, then the ledger
 * reversal row, same idempotent keys as the Payments page); `none`
 * keeps the money collected; `manual` cancels now and leaves the refund
 * to staff in the provider dashboard (`refundStatus: 'pending'`). A
 * partial refund cannot be executed by this workflow — it stays a
 * `manual` step. Refunds run BEFORE the status flip, so a failed
 * provider refund (502) cancels nothing and a retry only reverses the
 * legs that are still Posted.
 */

type StaffCancelResult =
  | { ok: true, refundedRent: number, refundedDeposit: number, refundedCharge: number, refundProviderReferences: string[], refundStatus: bookcarsTypes.CancelRefundStatus, wireRefundPending?: boolean, keptPerD2: number }
  | { ok: false, status: number, message: string }

const isValidCancelReason = (reason: unknown): reason is string =>
  typeof reason === 'string' && reason.trim().length >= 3 && reason.trim().length <= 1000

const isValidRefundDecision = (decision: unknown): decision is bookcarsTypes.CancelRefundDecision =>
  decision === 'full' || decision === 'none' || decision === 'manual' || decision === 'partial'

// R11-N01 — the legs a 'full' (full-per-policy) refund reverses.
// Deposits and charge credits reverse in full; rent reverses
// oldest-first up to rentPaid − keptPerD2, the straddling rent leg
// partially (the kept remainder stays Posted on that leg).
type FullReversalLeg = { payment: env.RentalPayment, amount: number }
const selectFullReversalLegs = (posted: env.RentalPayment[], rentPaid: number, keptPerD2: number): FullReversalLeg[] => {
  const round2 = (n: number) => Number(n.toFixed(2))
  let rentRemaining = Math.max(0, round2(rentPaid - keptPerD2))
  const legs: FullReversalLeg[] = []
  for (const payment of posted) {
    const purpose = payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
    const amount = Number(payment.amount || 0)
    if (purpose === bookcarsTypes.RentalPaymentPurpose.Charge || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash || purpose === bookcarsTypes.RentalPaymentPurpose.Deposit) {
      legs.push({ payment, amount })
      continue
    }
    if (rentRemaining <= 0) {
      continue
    }
    if (amount <= rentRemaining) {
      legs.push({ payment, amount })
      rentRemaining = round2(rentRemaining - amount)
    } else {
      legs.push({ payment, amount: rentRemaining })
      rentRemaining = 0
    }
  }
  return legs
}

/**
 * Wave 2.3 — the refund plan, computed and shown BEFORE a staff cancel
 * is confirmed. One helper feeds both the GET refund-plan endpoint and
 * the cancel execution, so the plan staff see is the plan the cancel
 * enforces. Amounts come from the shared receivable (posted rent /
 * posted deposit — the deposit is never netted) and the posted
 * payments themselves, grouped by payment method.
 */
const computeRefundPlan = async (booking: env.Booking): Promise<{
  plan: bookcarsTypes.RefundPlan
  posted: env.RentalPayment[]
  fullReversalLegs: FullReversalLeg[]
}> => {
  const receivable = await getContractReceivable(booking)
  const rentPaid = receivable.postedPayments
  const depositPaid = receivable.depositPayments
  const posted = await RentalPayment.find({
    booking: booking._id,
    // R8-05 — shared posted predicate (see postedStatus.ts): a legacy
    // null-status credit is posted money and must be reversed on
    // cancel, like every other posted credit.
    $or: postedStatusOr,
    direction: { $ne: bookcarsTypes.RentalPaymentDirection.Debit },
  }).sort({ date: 1, _id: 1 }).lean()
  // R11-N01 (D2) — the user-decided cancellation policy (4 Dec): free
  // until 24h before pickup; inside 24h the first day's rent is kept.
  // The first day is the contract rate (rentalTotalInclVat / wall days — the
  // same basis amendments use), capped at the rent actually collected.
  const round2 = (n: number) => Number(n.toFixed(2))
  const now = new Date()
  const from = booking.from ? new Date(booking.from) : undefined
  const days = helper.daysOrZero(booking.from, booking.to)
  // R12-NEW-05 (D2) — the kept day is the TTC first day: rentPaid is
  // what the customer actually paid (TTC when VAT is on), so keeping
  // the HT first day would hand back the VAT on a day the agency keeps.
  // rentalTotalInclVat equals rentalTotal when VAT is off, so the pilot
  // agency (VAT off) sees no change.
  const firstDayRent = days > 0 ? round2(receivable.rentalTotalInclVat / days) : 0
  const d2Applies = !!from && !Number.isNaN(from.getTime()) && now.getTime() > from.getTime() - 24 * 60 * 60 * 1000
  const keptPerD2 = d2Applies ? Math.min(firstDayRent, rentPaid) : 0
  // Ruling 21 Dec 2026 — no-show cap: the TOTAL kept is at most the
  // first day's rent. Rent kept counts first; the deposit only tops
  // up a shortfall (rent paid below the first day), and a configured
  // noShowFeeAmount can only lower that top-up, never raise the
  // total above the first day. The rest of the deposit paid is
  // refunded. Computed here so the dialog plan staff see is the
  // plan applyNoShow enforces.
  const noShowSettings = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).select('noShowFeeAmount').lean()
  const configuredNoShowFee = Number(noShowSettings?.noShowFeeAmount || 0)
  const noShowKeptRent = Math.min(firstDayRent, rentPaid)
  const noShowForfeitedAmount = round2(Math.min(
    depositPaid,
    Math.max(0, firstDayRent - noShowKeptRent),
    configuredNoShowFee > 0 ? configuredNoShowFee : Number.POSITIVE_INFINITY,
  ))
  const noShowDepositRefund = round2(Math.max(0, depositPaid - noShowForfeitedAmount))
  const noShowKeptAmount = round2(noShowKeptRent + noShowForfeitedAmount)
  const noShowTotalRefund = round2(Math.max(0, rentPaid - noShowKeptRent) + noShowDepositRefund)
  // The legs a 'full' (full-per-policy) refund reverses. The
  // per-method split below reflects exactly those legs, so the cash leg
  // staff must prepare — and the CANCEL_NO_CASH_SESSION gate that reads
  // this split — match the money that actually leaves.
  const fullReversalLegs = selectFullReversalLegs(posted, rentPaid, keptPerD2)
  const byMethod = new Map<bookcarsTypes.RentalPaymentMethod, number>()
  for (const { payment, amount } of fullReversalLegs) {
    // R8-36 — Charge-purpose credits are kept-deposit money, not money
    // that moves on cancel (they never enter a drawer): they stay in
    // the reversal selection (the loop still reverses them) but out of
    // the per-method split, so the cash leg staff must prepare — and the
    // CANCEL_NO_CASH_SESSION gate that reads this split — reflect only
    // money that actually leaves. totalRefund already excludes them
    // (rentPaid + depositPaid − keptPerD2 only).
    if (payment.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
      continue
    }
    const method = payment.method as bookcarsTypes.RentalPaymentMethod
    byMethod.set(method, (byMethod.get(method) || 0) + amount)
  }
  const totalRefund = round2(rentPaid + depositPaid + receivable.chargeCash - keptPerD2)
  const latestApproval = await findLatestApproval(booking.supplier, 'booking-cancel', booking._id.toString())
  const approvalStatus: bookcarsTypes.RefundPlan['approvalStatus'] = !latestApproval
    ? 'none'
    : latestApproval.status === bookcarsTypes.ApprovalDecision.Pending
      ? 'pending'
      : latestApproval.status === bookcarsTypes.ApprovalDecision.Approved
        ? 'approved'
        : 'rejected'
  // GA #9 slice 3 - refund plan truth is per booking branch drawer.
  const [cashSession, bankSession] = await Promise.all([
    findOpenCashSession({ supplier: booking.supplier, account: bookcarsTypes.CashAccountType.Cash, bookingId: booking._id }),
    findOpenCashSession({ supplier: booking.supplier, account: bookcarsTypes.CashAccountType.Bank, bookingId: booking._id }),
  ])
  return {
    plan: {
      booking: booking._id.toString(),
      currency: receivable.currency,
      rentPaid,
      depositPaid,
      outstandingBalance: receivable.outstandingBalance,
      totalRefund,
      firstDayRent,
      d2Applies,
      keptPerD2,
      noShowKeptAmount,
      noShowForfeitedAmount,
      noShowDepositRefund,
      noShowTotalRefund,
      byMethod: [...byMethod.entries()].map(([method, amount]) => ({ method, amount })),
      // Wave D ADM-01 residual — pass the plan currency (foreign
      // totals fail closed instead of comparing raw units to MAD).
      approvalRequired: approvalRequiredFor(totalRefund, receivable.currency),
      approvalStatus,
      cashSessionOpen: !!cashSession,
      bankSessionOpen: !!bankSession,
    },
    posted: posted as env.RentalPayment[],
    fullReversalLegs,
  }
}

const authorizeStaffBooking = async (
  req: Request,
  booking: env.Booking,
  action: string,
): Promise<{ ok: true, sessionUser: env.User } | { ok: false, status: number, message: string }> => {
  const sessionUserId = req.user?._id
  const sessionUser = sessionUserId ? await User.findById(sessionUserId) : null
  if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
    return { ok: false, status: 403, message: `Forbidden: You cannot ${action}` }
  }
  if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
    const sessionAgencyId = agencySupplierId(req)
    if (!sessionAgencyId || sessionAgencyId !== booking.supplier?.toString()) {
      return { ok: false, status: 403, message: `Forbidden: You cannot ${action} for another agency` }
    }
  }
  // Wave 2.11 — a platform admin acts on a single resource here (no
  // selector on the route): the access is audited with the resource's
  // agency.
  if (sessionUser.type === bookcarsTypes.UserType.Admin) {
    await logAdminCrossAgencyAccess(req, [booking.supplier.toString()], `booking:${action}`)
  }
  return { ok: true, sessionUser }
}

type TerminalCancelGuard =
  | { ok: true, plan: bookcarsTypes.RefundPlan, posted: env.RentalPayment[], fullReversalLegs: FullReversalLeg[], partialLegs: env.RentalPayment[], partialAmount: number, partialReason: string }
  | { ok: false, status: number, message: string }

/**
 * R13-LIFE-04 — one shared charge-cleanup for the three terminal
 * paths (staff cancel, status flip, no-show): an Approved charge on a
 * booking that is about to be cancelled can never be settled after
 * the cancel (decideCharge refuses Cancelled contracts), so it is
 * voided (Rejected + auditable note + approvals-queue mirror) — the
 * R12-NEW-03 void path executeStaffCancel already used. A Pending
 * charge has no money behind it yet: the no-show voids it too (a
 * no-show must still be recordable), while the staff cancel refuses
 * first (CANCEL_PENDING_CHARGES) and the flip path inherits that
 * refusal — so `voidPending` is true only for the no-show. Returns
 * the voided charge ids for the cancellationRecord.
 *
 * Function declaration (hoisted): update()/updateStatus() call the
 * guard textually above this definition.
 */
async function voidUnsettledChargesForTerminalCancel(
  booking: env.Booking,
  actorId: string,
  opts?: { voidPending?: boolean, context?: string },
): Promise<mongoose.Types.ObjectId[]> {
  const context = opts?.context || 'staff cancellation'
  const statuses = opts?.voidPending
    ? [bookcarsTypes.ApprovalDecision.Pending, bookcarsTypes.ApprovalDecision.Approved]
    : [bookcarsTypes.ApprovalDecision.Approved]
  const charges = await ContractCharge.find({ booking: booking._id, status: { $in: statuses } }).select('_id').lean()
  const voided: mongoose.Types.ObjectId[] = []
  for (const charge of charges) {
    await ContractCharge.updateOne(
      { _id: charge._id },
      {
        status: bookcarsTypes.ApprovalDecision.Rejected,
        decidedBy: new mongoose.Types.ObjectId(actorId),
        decidedAt: new Date(),
        decisionNote: `Voided by ${context} of booking ${booking.reference || booking._id.toString()} — charge never settled.`,
      },
    )
    try {
      await mirrorApprovalDecision({
        supplier: booking.supplier,
        subjectType: 'contract-charge',
        subject: charge._id.toString(),
        status: bookcarsTypes.ApprovalDecision.Rejected,
        decidedBy: actorId,
        reasonCode: 'charge-voided',
        reasonParams: { context, reference: booking.reference || booking._id.toString() },
        reason: `Voided by ${context} of booking ${booking.reference || booking._id.toString()}.`,
      })
    } catch (mirrorErr) {
      logger.error('[booking.voidUnsettledChargesForTerminalCancel] approval mirror failed for voided charge', mirrorErr)
    }
    voided.push(charge._id)
  }
  return voided
}

/**
 * R13-LIFE-03/05 — the pre-mutation guards of the staff-cancel
 * workflow, shared by executeStaffCancel (single cancel), update()
 * (status flip) and updateStatus() (bulk flip pre-validation): state
 * guards, the Pending-charge refusal, the refund plan, the partial
 * leg selection, and the approvals gate — including the LIFE-05
 * `none` rule (a `none` that keeps rent above keptPerD2 needs
 * approval, like `full`/`partial`). Every refusal happens before
 * any money moves; the only side effect is the idempotent top-up
 * approval request the gate opens on refusal. Function declaration
 * (hoisted) for the same reason as the void helper above.
 */
async function guardTerminalCancel(
  booking: env.Booking,
  actorId: string,
  refundDecision: bookcarsTypes.CancelRefundDecision,
  partial?: { amount: number, reason: string },
): Promise<TerminalCancelGuard> {
  // Guards — every refusal happens before any money moves.
  if (booking.deletedAt) {
    return { ok: false, status: 409, message: trashedMessage('booking') }
  }
  if (booking.status === bookcarsTypes.BookingStatus.Void) {
    return { ok: false, status: 409, message: 'TEMP_BOOKING: This is a temporary checkout booking; release it through the checkout flow instead of cancelling it.' }
  }
  if (booking.status === bookcarsTypes.BookingStatus.Cancelled) {
    return { ok: false, status: 409, message: `ALREADY_CANCELLED: Booking ${booking._id.toString()} is already cancelled.` }
  }
  if ([
    bookcarsTypes.ContractLifecycle.Active,
    bookcarsTypes.ContractLifecycle.ReturnReview,
    bookcarsTypes.ContractLifecycle.Completed,
  ].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)) {
    return { ok: false, status: 409, message: 'CANCEL_AFTER_HANDOVER: The car has already been handed over; settle the contract through the return flow instead of cancelling it.' }
  }
  const pendingCharge = await ContractCharge.findOne({ booking: booking._id, status: bookcarsTypes.ApprovalDecision.Pending }).select('_id').lean()
  if (pendingCharge) {
    return { ok: false, status: 409, message: 'CANCEL_PENDING_CHARGES: This booking has pending contract charges. Decide them first, then cancel.' }
  }

  // Amounts at stake, from the same receivable the contract pages use
  // (rent posted, deposit posted — the deposit is never netted).
  // Wave 2.3 — the refund plan is computed FIRST, and the cancel is
  // gated on it: approvals, then the cash-session requirement. Every
  // refusal below happens before any money moves.
  const { plan, posted, fullReversalLegs } = await computeRefundPlan(booking)
  const rentPaid = plan.rentPaid
  const depositPaid = plan.depositPaid
  // R10-C13 — a partial refund reverses whole posted legs
  // oldest-first (the same order as the `full` loop): the amount
  // must equal a prefix sum of the posted legs, and the legs it
  // covers are exactly that prefix. Anything else is refused
  // with the achievable whole-leg amounts.
  const partialAmount = refundDecision === 'partial' ? Number(partial?.amount || 0) : 0
  const partialReason = refundDecision === 'partial' ? (partial?.reason || '') : ''
  let partialLegs: env.RentalPayment[] = []
  if (refundDecision === 'partial') {
    if (!Number.isFinite(partialAmount) || partialAmount <= 0 || partialAmount > plan.totalRefund || exceedsMoneyCeiling(partialAmount, plan.currency)) {
      return { ok: false, status: 400, message: `CANCEL_PARTIAL_REFUND_AMOUNT: A partial refund must be greater than 0 and at most the refundable total (${plan.totalRefund} ${plan.currency}).` }
    }
    const round2 = (n: number) => Number(n.toFixed(2))
    let running = 0
    const prefixSums: number[] = []
    for (const payment of posted) {
      // Wave D B25 — Charge credits are kept-deposit reclassifications,
      // excluded from totalRefund; the partial prefix must walk the
      // same legs or achievable amounts contradict the refundable total.
      if (payment.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
        continue
      }
      running = round2(running + Number(payment.amount || 0))
      prefixSums.push(running)
      partialLegs.push(payment)
      if (running === round2(partialAmount)) {
        break
      }
    }
    if (running !== round2(partialAmount)) {
      return { ok: false, status: 400, message: `PARTIAL_REFUND_LEGS: A partial refund reverses whole posted payments, oldest first; ${partialAmount} ${plan.currency} is not a whole-leg total. Achievable amounts: ${prefixSums.join(', ')} ${plan.currency}.` }
    }
  }

  // Wave 2.3 — approvals gate: a refund at or above the threshold
  // (10,000 MAD) goes through approvals first. No approved gate means
  // an approval request is opened (idempotent) and the cancel is
  // refused 409 — the booking is untouched. A pending or rejected gate
  // refuses the same way. The gate applies to `full` and `manual`:
  // both put the posted total at stake (manual refunds it later, in
  // the provider dashboard).
  // R13-LIFE-05 — `none` keeps everything collected, so it used to
  // skip the gate entirely: a cancel outside the 24 h window kept
  // the full prepayment in one click. D2 binds `none` now: the
  // amount kept beyond the D2 allowance is rentPaid − keptPerD2
  // (inside 24 h that is the rent above the first day; outside it
  // is all the rent — the deposit leg is untouched by this rule).
  // When that amount reaches the threshold it needs approval, on the
  // same gate shape as `full`/`partial` (top-up request + 409).
  // R10-C13 — the gate is measured on the amount actually at
  // stake: the partial amount for a partial refund, the full
  // total otherwise.
  const gateAmount = refundDecision === 'partial'
    ? partialAmount
    : refundDecision === 'none'
      // Wave D B25 — `none` keeps the deposit too: the gate amount
      // includes depositPaid, not only rent beyond the D2 allowance.
      ? Math.max(0, Number((rentPaid - (plan.keptPerD2 || 0) + depositPaid).toFixed(2)))
      : plan.totalRefund
  const gateRequired = refundDecision === 'partial'
    ? approvalRequiredFor(gateAmount, plan.currency)
    : refundDecision === 'none'
      ? gateAmount > 0 && approvalRequiredFor(gateAmount, plan.currency)
      : plan.approvalRequired
  if (gateRequired) {
    const gate = await findLatestApproval(booking.supplier, 'booking-cancel', booking._id.toString())
    const approved = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved && (gate.amount || 0) >= gateAmount
    if (!approved) {
      // R6-19 — an Approved-but-insufficient approval also opens a
      // top-up request (for the full current refund): the old code
      // only produced one for !gate/Rejected, so the fall-through
      // message claimed a request had been opened when none was, and
      // retrying repeated the message forever. produceApprovalRequest
      // is idempotent over pending requests, so a top-up never
      // duplicates an already-open one.
      const insufficient = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved
      if (!gate || gate.status === bookcarsTypes.ApprovalDecision.Rejected || insufficient) {
        await produceApprovalRequest({
          supplier: booking.supplier,
          subjectType: 'booking-cancel',
          subject: booking._id.toString(),
          amount: gateAmount,
          currency: plan.currency,
          requestedBy: new mongoose.Types.ObjectId(actorId),
          reasonCode: refundDecision === 'none' ? 'booking-cancel-keep' : 'booking-cancel-refund',
          reasonParams: {
            reference: booking.reference || booking._id.toString(), amount: gateAmount, currency: plan.currency,
            ...(insufficient ? { topUpApprovedAmount: gate.amount || 0, topUpApprovedCurrency: plan.currency, topUpShortfallAmount: gateAmount - (gate.amount || 0), topUpShortfallCurrency: plan.currency } : {}),
          },
          reason: insufficient
            ? `Staff cancel of booking ${booking.reference || booking._id.toString()}: ${refundDecision === 'none' ? `keep ${gateAmount} ${plan.currency} beyond the D2 allowance (${refundDecision})` : `refund ${gateAmount} ${plan.currency} (${refundDecision})`} — top-up: approved for ${gate.amount || 0} ${plan.currency}, shortfall ${gateAmount - (gate.amount || 0)} ${plan.currency}`
            : `Staff cancel of booking ${booking.reference || booking._id.toString()}: ${refundDecision === 'none' ? `keep ${gateAmount} ${plan.currency} beyond the D2 allowance (${refundDecision})` : `refund ${gateAmount} ${plan.currency} (${refundDecision})`}`,
        })
      }
      if (gate?.status === bookcarsTypes.ApprovalDecision.Rejected) {
        return { ok: false, status: 409, message: `CANCEL_APPROVAL_REJECTED: The ${refundDecision === 'none' ? 'kept amount' : 'refund'} of ${gateAmount} ${plan.currency} was rejected in approvals. It cannot be ${refundDecision === 'none' ? 'kept through this cancel' : 'refunded through this cancel'}; change the refund decision or ask for a new approval.` }
      }
      if (gate?.status === bookcarsTypes.ApprovalDecision.Pending) {
        return { ok: false, status: 409, message: `CANCEL_APPROVAL_PENDING: A ${refundDecision === 'none' ? 'kept amount' : 'refund'} of ${gateAmount} ${plan.currency} needs approval by the agency manager/owner first; the approval request is still pending.` }
      }
      if (insufficient) {
        return { ok: false, status: 409, message: `CANCEL_APPROVAL_REQUIRED: This booking was approved for ${gate.amount || 0} ${plan.currency} but the ${refundDecision === 'none' ? 'kept amount' : 'refund'} is ${gateAmount} ${plan.currency} — a top-up approval request for ${gateAmount} ${plan.currency} has been opened.` }
      }
      return { ok: false, status: 409, message: `CANCEL_APPROVAL_REQUIRED: A ${refundDecision === 'none' ? 'kept amount' : 'refund'} of ${gateAmount} ${plan.currency} needs approval by the agency manager/owner first; an approval request has been opened.` }
    }
  }
  return { ok: true, plan, posted, fullReversalLegs, partialLegs, partialAmount, partialReason }
}

// R15-B9 — the terminal cancel holds the per-booking lock across
// plan + reverse + save, so a payment cannot post after the plan is
// computed and strand money on a Cancelled booking. The lock is
// reentrant (ledger AsyncLocalStorage), so the reversal helpers
// taking the same lock inside do not deadlock.
const executeStaffCancel = async (
  booking: env.Booking,
  actorId: string,
  reason: string,
  refundDecision: bookcarsTypes.CancelRefundDecision,
  partial?: { amount: number, reason: string },
): Promise<StaffCancelResult> => {
  const result = await withBookingLock(
    booking._id.toString(),
    () => executeStaffCancelLocked(booking, actorId, reason, refundDecision, partial),
  )
  // R36 (gap-hunt #3): a cancellation frees the car - notify
  // matching consented waitlist entries exactly once
  // (claim-first in waitlistNotify; best-effort, never blocks
  // the cancel response).
  if (result.ok) {
    const idOf = (value: unknown): string => String(
      (value as { _id?: unknown })?._id ?? value,
    )
    void notifyMatchingWaitlist({
      supplierId: idOf(booking.supplier),
      carId: idOf(booking.car),
      from: booking.from,
      to: booking.to,
    })
  }
  return result
}

const executeStaffCancelLocked = async (
  booking: env.Booking,
  actorId: string,
  reason: string,
  refundDecision: bookcarsTypes.CancelRefundDecision,
  partial?: { amount: number, reason: string },
): Promise<StaffCancelResult> => {
  // R13-LIFE-03/05 — every pre-mutation refusal lives in the shared
  // guard (state, Pending charges, refund plan, partial legs,
  // approvals gate incl. the `none` rule). It runs before any money
  // moves and before any charge is voided.
  const guard = await guardTerminalCancel(booking, actorId, refundDecision, partial)
  if (!guard.ok) {
    return guard
  }
  const { plan, fullReversalLegs, partialLegs, partialAmount, partialReason } = guard
  const rentPaid = plan.rentPaid
  const depositPaid = plan.depositPaid

  // R12-NEW-03 — an Approved charge on a cancellable booking is
  // necessarily unsettled (settlement only runs from `complete`, which
  // needs lifecycle ReturnReview, and cancel is refused for
  // Active/ReturnReview/Completed). It can never be settled after the
  // cancel (decideCharge refuses Cancelled contracts), so void it with
  // the cancel instead of leaving it Approved forever. Blocking the
  // cancel instead would deadlock: decideCharge only matches Pending
  // charges, so an Approved charge could never be cleared. The void is
  // auditable (decidedBy/decidedAt/decisionNote) and mirrored to the
  // approvals queue like any other charge decision.
  const voidedChargeIds = await voidUnsettledChargesForTerminalCancel(booking, actorId, { voidPending: false, context: 'staff cancellation' })

  const requestedBy = booking.cancelRequestBy
  const requestedAt = booking.cancelRequestAt

  // Wave 2.3 — a cash refund needs an open Cash session to hand the
  // money back through: with none open the whole cancel is refused,
  // so no refund is half-executed.
  // R10-C13 — the cash-session gate covers `full` and `partial`,
  // and only the legs actually reversed (Charge-purpose credits
  // never enter a drawer, so they never demand a session).
  // R11-N01 — 'full' reverses the D2-aware selection (deposits in full,
  // rent up to rentPaid − keptPerD2, the straddling rent leg partially);
  // 'partial' still reverses whole legs oldest-first (R10-C13).
  const legsToReverse: Array<{ payment: env.RentalPayment, amount: number }> = refundDecision === 'partial'
    ? partialLegs.map((payment) => ({ payment, amount: Number(payment.amount || 0) }))
    : refundDecision === 'full'
      ? fullReversalLegs
      : []
  const cashToRefund = legsToReverse
    .filter(({ payment }) => payment.purpose !== bookcarsTypes.RentalPaymentPurpose.Charge && payment.method === bookcarsTypes.RentalPaymentMethod.Cash)
    .reduce((sum, { amount }) => sum + amount, 0)
  if ((refundDecision === 'full' || refundDecision === 'partial')
    && cashToRefund > 0
    && !plan.cashSessionOpen) {
    return { ok: false, status: 409, message: 'CANCEL_NO_CASH_SESSION: This cancellation refunds cash payments, but no cash session is open. Open a cash session first, then cancel.' }
  }

  let refundedRent = 0
  let refundedDeposit = 0
  let refundedCharge = 0
  const refundProviderReferences: string[] = []
  let reversedCount = 0
  // R8-12 — the legs this attempt (and any prior failed attempt)
  // already refunded. A retry resumes from them: reversed legs are
  // Reversed now, so the plan's `posted` list no longer contains
  // them, and the idempotency key makes a repeated reversal of the
  // same leg a no-op.
  const reversedLegs: Array<{ paymentId: mongoose.Types.ObjectId, amount: number, purpose: string, method: string, refundProviderReference?: string, refundedAt: Date }> = []
  // R8-12 — record partial cancel progress on the booking so the 502
  // names the legs already refunded and a retry resumes from them.
  // Best-effort (direct update, not the in-memory doc): the cancel
  // already failed, so a recording failure must not mask the
  // original error.
  const recordPartialCancelRefund = async (legs: typeof reversedLegs, reasonText: string) => {
    try {
      await Booking.updateOne(
        { _id: booking._id },
        { $set: { partialCancelRefund: { attemptedAt: new Date(), reason: reasonText, refundDecision, legs } } },
      )
    } catch (recordErr) {
      logger.error(`[booking.cancel] Could not record partial cancel progress for booking ${booking._id.toString()}`, recordErr)
    }
  }
  // R8-12 — seed the totals from a prior failed attempt's partial
  // record, so the final cancellation record reflects the whole
  // cancellation (both attempts), not just the retry. The amounts at
  // stake are seeded the same way: the plan at retry time only sees
  // the legs still posted.
  const priorLegs = (booking.partialCancelRefund?.legs || []).filter((leg) => leg.paymentId)
  let priorRentPaid = 0
  let priorDepositPaid = 0
  for (const leg of priorLegs) {
    const legAmount = Number(leg.amount || 0)
    if (leg.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit) {
      refundedDeposit += legAmount
      priorDepositPaid += legAmount
    } else if (leg.purpose === bookcarsTypes.RentalPaymentPurpose.Charge || leg.purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
      refundedCharge += legAmount
    } else {
      refundedRent += legAmount
      priorRentPaid += legAmount
    }
    if (leg.refundProviderReference) {
      refundProviderReferences.push(leg.refundProviderReference)
    }
    reversedLegs.push({
      paymentId: new mongoose.Types.ObjectId(leg.paymentId),
      amount: legAmount,
      purpose: leg.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
      method: leg.method || '',
      refundProviderReference: leg.refundProviderReference,
      refundedAt: leg.refundedAt || new Date(),
    })
  }
  const rentPaidTotal = rentPaid + priorRentPaid
  const depositPaidTotal = depositPaid + priorDepositPaid
  // The refund status counts every leg refunded across attempts, not
  // just this attempt's loop.
  reversedCount = priorLegs.length
  // Wave 2.3 — the reversal ids of wire payments, for the pending
  // check below (a wire reversal with no Bank session movement).
  const reversedWireReversalIds: mongoose.Types.ObjectId[] = []
  if (refundDecision === 'full' || refundDecision === 'partial') {
    for (const { payment, amount: reversalAmount } of legsToReverse) {
      try {
        const reversal = await reverseRentalPayment({
          paymentId: payment._id,
          actorId,
          idempotencyKey: `cancel-refund-${booking._id.toString()}-${payment._id.toString()}`,
          note: `Cancellation refund of booking ${booking.reference || booking._id.toString()}`,
          // R11-N01 — a straddling rent leg reverses only its refundable
          // part; the kept remainder stays Posted on that leg.
          ...(reversalAmount < Number(payment.amount || 0) ? { amount: reversalAmount } : {}),
        })
        reversedCount += 1
        reversedLegs.push({
          paymentId: payment._id,
          amount: reversalAmount,
          purpose: payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
          method: payment.method,
          refundProviderReference: reversal.refundProviderReference,
          refundedAt: new Date(),
        })
        if (payment.method === bookcarsTypes.RentalPaymentMethod.BankTransfer) {
          reversedWireReversalIds.push(reversal._id)
        }
        if ((payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Deposit) {
          refundedDeposit += reversalAmount
        } else if ((payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Charge
          || (payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
          // R7-25 — charge credits are in neither rentPaid nor
          // depositPaid: their own bucket, or the pending-refunds
          // math overstates refunded rent.
          refundedCharge += reversalAmount
        } else {
          refundedRent += reversalAmount
        }
        if (reversal.refundProviderReference) {
          refundProviderReferences.push(reversal.refundProviderReference)
        }
      } catch (err) {
        if (err instanceof LedgerError && err.code === 'REFUND_FAILED') {
          // R8-12 — the loop is NOT atomic: legs reversed before the
          // failure stay reversed (the provider refund already
          // happened and cannot be un-happened). The old message
          // claimed "Nothing was cancelled" even when money had
          // already gone back — the 502 now names the legs already
          // refunded, the progress is recorded on the booking, and a
          // retry resumes from the remaining legs without
          // double-refunding the recorded ones.
          if (reversedLegs.length > 0) {
            const legList = reversedLegs.map((leg) => `${leg.amount} ${plan.currency} ${leg.purpose} via ${leg.method}${leg.refundProviderReference ? ` (${leg.refundProviderReference})` : ''}`).join(', ')
            await recordPartialCancelRefund(reversedLegs, `REFUND_FAILED: ${err.message}`)
            return { ok: false, status: 502, message: `REFUND_FAILED: The provider refund could not be completed (${err.message}). ${reversedLegs.length} payment(s) were already refunded (${legList}) and are recorded on the booking; retry the cancellation to refund the remaining payments — already-refunded legs will not be refunded twice.` }
          }
          return { ok: false, status: 502, message: `REFUND_FAILED: The provider refund could not be completed (${err.message}). Nothing was cancelled; retry the cancellation once the provider refund succeeds.` }
        }
        if (err instanceof LedgerError) {
          // R11-N07 — a non-REFUND_FAILED ledger error mid-loop (e.g.
          // the refund succeeded but the invoice recompute refused)
          // still leaves the legs already reversed without an audit
          // record: record the progress before returning, like the
          // REFUND_FAILED branch above, so a retry resumes from the
          // remaining legs and never double-refunds one.
          if (reversedLegs.length > 0) {
            await recordPartialCancelRefund(reversedLegs, `Cancel failed after ${reversedLegs.length} refund(s): ${err.message}`)
          }
          return { ok: false, status: 409, message: err.message }
        }
        // R11-N07 — a non-ledger throw (infrastructure failure) must
        // not lose the audit record of the legs already reversed:
        // record the progress before rethrowing, for the same reason.
        if (reversedLegs.length > 0) {
          await recordPartialCancelRefund(reversedLegs, `Cancel failed after ${reversedLegs.length} refund(s): ${err instanceof Error ? err.message : String(err)}`)
        }
        throw err
      }
    }
  }

  // Wave 2.3 — a wire refund whose reversal posted without a Bank
  // session movement (no open Bank session at refund time): the ledger
  // reversal stands, but the bank drawer never saw the money leave, so
  // the refund is flagged pending for follow-up. The follow-up task
  // owner is Q20-gated and is not created here.
  let wireRefundPending = false
  for (const reversalId of reversedWireReversalIds) {
    const hasMovement = await CashMovement.exists({ rentalPayment: reversalId })
    if (!hasMovement) {
      wireRefundPending = true
      break
    }
  }
  const refundStatus: bookcarsTypes.CancelRefundStatus = refundDecision === 'manual'
    ? 'pending'
    : wireRefundPending
      ? 'pending'
      : reversedCount > 0 ? 'refunded' : 'none'
  booking.status = bookcarsTypes.BookingStatus.Cancelled
  booking.lifecycle = bookcarsTypes.ContractLifecycle.Cancelled
  booking.cancelRequest = false
  booking.cancelRequestAt = undefined
  booking.cancelRequestBy = undefined
  booking.cancellationRecord = {
    reason: reason.trim(),
    cancelledBy: new mongoose.Types.ObjectId(actorId),
    cancelledAt: new Date(),
    refundDecision,
    ...(refundDecision === 'partial' ? { partialRefundAmount: partialAmount, partialRefundReason: partialReason } : {}),
    refundStatus,
    rentPaid: rentPaidTotal,
    depositPaid: depositPaidTotal,
    refundedRent,
    refundedDeposit,
    refundedCharge,
    // R11-N01 — first day's rent kept per D2 (0 when D2 does not apply).
    keptPerD2: plan.keptPerD2,
    // R13-LIFE-04 — charges the shared terminal-cancel cleanup
    // voided with this cancel.
    ...(voidedChargeIds.length > 0 ? { voidedChargeIds } : {}),
    refundProviderReferences,
    ...(refundStatus === 'refunded' ? { refundedAt: new Date() } : {}),
    ...(requestedBy ? { requestedBy } : {}),
    ...(requestedAt ? { requestedAt } : {}),
  }
  // R8-12 — a successful cancel clears the partial record: the whole
  // cancellation is now in the record above.
  booking.partialCancelRefund = undefined
  // Wave 2.8 (C14) — a cancelled booking keeps no signature: clear it
  // and rotate the signing nonce so any outstanding link dies.
  booking.onlineSignature = undefined
  booking.signingNonce = newSigningNonce()
  // Cancelled reserves nothing, so the availability save only frees the
  // dates (and bumps the reservation version for any concurrent check).
  // R8-12 — the reversal loop already ran, so a save failure here
  // must not silently drop the refunds: record the partial progress
  // first, then rethrow (the caller maps it; the recorded legs let a
  // retry resume without double-refunding).
  try {
    await saveBookingWithAvailability(booking)
  } catch (saveErr) {
    await recordPartialCancelRefund(reversedLegs, `Booking save failed after ${reversedLegs.length} refund(s): ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`)
    throw saveErr
  }
  // R36 — cancel/refund returns the promo usage exactly once.
  await releasePromoForBooking(booking._id)
  // R16 P2-3 — a WhatsApp claim still pending at cancel may be money
  // already transferred: flag it refund-owed for the queue.
  await flagWhatsAppClaimsRefundOwed(booking._id, 'Booking cancelled before the WhatsApp transfer was confirmed; refund owed / needs review')

  // The driver is told the booking was cancelled. A failing mailer must
  // not fail a completed cancellation (F1 / W4 GAP-06 lesson).
  try {
    await notifyDriver(booking)
  } catch (err) {
    logger.error(`[booking.cancel] Cancellation notification failed for booking ${booking._id.toString()}; booking stays cancelled`, err)
  }
  return { ok: true, refundedRent, refundedDeposit, refundedCharge, refundProviderReferences, refundStatus, wireRefundPending, keptPerD2: plan.keptPerD2 ?? 0 }
}

/**
 * Staff cancel (F3 / W1 #1) — cancel any live booking with a reason and
 * an explicit staff refund decision. The executable outcome behind the
 * cancel-request queue (decideCancelRequest) and the direct cancel action.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const cancelBookingStaff = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    // NEW-P2-05 (D2) — refundDecision is let, not const: a staff cancel
    // without an explicit decision defaults to 'full' below.
    let { reason, refundDecision, partialRefundAmount, partialRefundReason } = req.body as bookcarsTypes.CancelBookingPayload
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    if (!isValidCancelReason(reason)) {
      res.status(400).send('CANCEL_REASON: Cancelling a booking requires a reason of 3 to 1000 characters.')
      return
    }
    // NEW-P2-05 (D2) — same default as decideCancelRequest: a staff
    // cancel without an explicit refund decision refunds per policy
    // ('full': D2 — first day's rent kept inside 24h, everything
    // refunded outside it). An invalid value is still refused.
    if (refundDecision === undefined || refundDecision === null || (refundDecision as unknown) === '') {
      refundDecision = 'full'
    }
    if (!isValidRefundDecision(refundDecision)) {
      res.status(400).send('CANCEL_REFUND_DECISION: The refund decision must be full (refund per policy, D2), partial (refund an amount, with a reason), none (keep the money collected), or manual (refund later in the provider dashboard).')
      return
    }
    if (refundDecision === 'partial') {
      if (typeof partialRefundAmount !== 'number' || !Number.isFinite(partialRefundAmount) || partialRefundAmount <= 0) {
        res.status(400).send('CANCEL_PARTIAL_REFUND_AMOUNT: A partial refund requires an amount greater than 0.')
        return
      }
      if (!isValidCancelReason(partialRefundReason)) {
        res.status(400).send('CANCEL_PARTIAL_REFUND_REASON: A partial refund requires a reason of 3 to 1000 characters.')
        return
      }
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'cancel bookings')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    if (refundDecision !== 'full' && !(await canDecideRefunds(req, scope.sessionUser, booking.supplier.toString()))) {
      res.status(403).send(DECIDE_REFUNDS_FORBIDDEN)
      return
    }
    const result = await executeStaffCancel(booking, scope.sessionUser._id.toString(), reason, refundDecision, refundDecision === 'partial' ? { amount: partialRefundAmount!, reason: partialRefundReason! } : undefined)
    if (!result.ok) {
      res.status(result.status).send(result.message)
      return
    }
    res.json({
      booking: await populateBookingForDetail(booking._id),
      refund: {
        decision: refundDecision,
        ...(refundDecision === 'partial' ? { partialRefundAmount: booking.cancellationRecord?.partialRefundAmount, partialRefundReason: booking.cancellationRecord?.partialRefundReason } : {}),
        status: result.refundStatus,
        rentPaid: booking.cancellationRecord?.rentPaid,
        depositPaid: booking.cancellationRecord?.depositPaid,
        refundedRent: result.refundedRent,
        refundedDeposit: result.refundedDeposit,
        refundedCharge: result.refundedCharge,
        keptPerD2: result.keptPerD2,
        refundProviderReferences: result.refundProviderReferences,
        // Wave 2.3 — a wire refund that posted without a Bank session
        // movement still needs following up (no open Bank session at
        // refund time).
        wireRefundPending: result.wireRefundPending === true,
      },
    })
  } catch (err) {
    logger.error(`[booking.cancelBookingStaff] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F3 / W1 #9 — the cancel-request queue: pending customer cancel
 * requests with the amounts at stake (rent paid, deposit paid,
 * outstanding balance), so staff can decide each request with the money
 * in view. Same response shape as getBookings / getTrashedBookings.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCancelRequests = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetBookingsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (body?.suppliers !== undefined && (!Array.isArray(body.suppliers) || body.suppliers.some((supplierId) => !mongoose.Types.ObjectId.isValid(supplierId)))) {
      sendApiError(req, res, 400, 'INVALID_SUPPLIERS')
      return
    }
    let suppliers = (body?.suppliers || []).map((supplierId) => new mongoose.Types.ObjectId(supplierId))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.getCancelRequests] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }

    const filter: mongoose.QueryFilter<env.Booking> = {
      supplier: { $in: suppliers },
      cancelRequest: true,
      // GAP-C1/M1 — a pay-later hold carries `expireAt` and can still
      // carry a cancel request; only Void placeholders are excluded.
      ...notTemporaryBookingFilter(),
      deletedAt: null,
    }
    const totalRecords = await Booking.countDocuments(filter)
    const rows = await Booking.find(filter)
      .populate<{ supplier: env.UserInfo }>('supplier', '_id fullName avatar')
      .populate<{ car: env.CarInfo }>('car', '_id name')
      .populate<{ driver: env.UserInfo }>('driver', '_id fullName avatar')
      .sort({ cancelRequestAt: -1, _id: 1 })
      .skip((page - 1) * size)
      .limit(size)
      .lean()

    const resultData: bookcarsTypes.CancelRequestRow[] = []
    for (const row of rows) {
      const receivable = await getContractReceivable(row as Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'>)
      const r = row as unknown as Record<string, unknown>
      delete r.signingNonce
      resultData.push({
        booking: row as unknown as bookcarsTypes.Booking,
        currency: receivable.currency,
        rentPaid: receivable.postedPayments,
        depositPaid: receivable.depositPayments,
        outstandingBalance: receivable.outstandingBalance,
        requestedAt: (r.cancelRequestAt as Date | undefined),
      })
    }

    res.json([{ resultData, pageInfo: [{ totalRecords }] }])
  } catch (err) {
    logger.error(`[booking.getCancelRequests] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F3 / W1 #9 — decide a customer cancel request. Approve executes the
 * staff cancel (same path as cancelBookingStaff, with the staff member's
 * explicit refund decision); deny clears the flag with a reason and
 * leaves the booking untouched.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const decideCancelRequest = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    // NEW-P2-05 (D2) — refundDecision is let, not const: approving
    // without choosing one defaults to 'full' below (the D2 rule).
    let { decision, reason, refundDecision, partialRefundAmount, partialRefundReason } = req.body as bookcarsTypes.DecideCancelRequestPayload
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    if (decision !== 'approve' && decision !== 'deny') {
      res.status(400).send('Invalid cancel-request decision')
      return
    }
    if (!isValidCancelReason(reason)) {
      res.status(400).send('CANCEL_REASON: Deciding a cancel request requires a reason of 3 to 1000 characters.')
      return
    }
    // NEW-P2-05 (D2) — the staff decision defaults to the D2 rule when
    // staff approve without choosing: 'full' is full-per-policy
    // (computeRefundPlan keeps the first day's rent inside 24h and
    // refunds everything outside it), so the default IS the D2 outcome.
    // Staff may still choose otherwise explicitly; an invalid value is
    // refused, and a missing decision is never a silent 'none'.
    if (decision === 'approve' && (refundDecision === undefined || refundDecision === null || (refundDecision as unknown) === '')) {
      refundDecision = 'full'
    }
    if (decision === 'approve' && !isValidRefundDecision(refundDecision)) {
      res.status(400).send('CANCEL_REFUND_DECISION: Approving a cancel request requires a refund decision: full (refund per policy, D2), partial (refund an amount, with a reason), none (keep the money collected), or manual (refund later in the provider dashboard).')
      return
    }
    if (decision === 'approve' && refundDecision === 'partial') {
      if (typeof partialRefundAmount !== 'number' || !Number.isFinite(partialRefundAmount) || partialRefundAmount <= 0) {
        res.status(400).send('CANCEL_PARTIAL_REFUND_AMOUNT: A partial refund requires an amount greater than 0.')
        return
      }
      if (!isValidCancelReason(partialRefundReason)) {
        res.status(400).send('CANCEL_PARTIAL_REFUND_REASON: A partial refund requires a reason of 3 to 1000 characters.')
        return
      }
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'decide cancel requests')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    if (!booking.cancelRequest) {
      res.status(409).send(`NO_CANCEL_REQUEST: Booking ${booking._id.toString()} has no pending cancel request.`)
      return
    }
    if ((decision === 'deny' || refundDecision !== 'full')
      && !(await canDecideRefunds(req, scope.sessionUser, booking.supplier.toString()))) {
      res.status(403).send(DECIDE_REFUNDS_FORBIDDEN)
      return
    }
    if (decision === 'deny') {
      // R13-LIFE-13 - the deny reason was validated above (3-1000
      // chars) and then discarded: persist it on the booking so a
      // denied request leaves an audit trail.
      booking.cancelRequest = false
      booking.cancelRequestAt = undefined
      booking.cancelRequestBy = undefined
      booking.cancelRequestDenyReason = reason
      booking.cancelRequestDeniedAt = new Date()
      booking.cancelRequestDeniedBy = scope.sessionUser._id
      await booking.save()
      res.json(booking)
      return
    }
    const result = await executeStaffCancel(booking, scope.sessionUser._id.toString(), reason, refundDecision!, refundDecision === 'partial' ? { amount: partialRefundAmount!, reason: partialRefundReason! } : undefined)
    if (!result.ok) {
      res.status(result.status).send(result.message)
      return
    }
    res.json({
      booking: await populateBookingForDetail(booking._id),
      refund: {
        decision: refundDecision,
        ...(refundDecision === 'partial' ? { partialRefundAmount: booking.cancellationRecord?.partialRefundAmount, partialRefundReason: booking.cancellationRecord?.partialRefundReason } : {}),
        status: result.refundStatus,
        rentPaid: booking.cancellationRecord?.rentPaid,
        depositPaid: booking.cancellationRecord?.depositPaid,
        refundedRent: result.refundedRent,
        refundedDeposit: result.refundedDeposit,
        refundedCharge: result.refundedCharge,
        keptPerD2: result.keptPerD2,
        refundProviderReferences: result.refundProviderReferences,
        // Wave 2.3 — see cancelBookingStaff above.
        wireRefundPending: result.wireRefundPending === true,
      },
    })
  } catch (err) {
    logger.error(`[booking.decideCancelRequest] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R10-C13 — mark a manual refund done: a booking cancelled with
 * refundDecision 'manual' sits at refundStatus 'pending' until
 * staff confirm the money went back in the provider dashboard.
 * R13-LIFE-02 — the same endpoint clears a no-show deposit
 * remainder: a no-show record whose pendingRefundAmount is still
 * owed sits at refundStatus 'pending' too, and marking it done
 * moves the remainder into refundedDeposit and clears the pending
 * figure. (A wire rent refund still to send keeps the record
 * pending — the money has not all left yet.) This clears the pending
 * status (and records the provider references, if given). Staff only
 * (ManageBookings, like the cancel it follows).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const markManualRefundDone = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const { refundProviderReferences, refundedAmount } = (req.body || {}) as { refundProviderReferences?: unknown, refundedAmount?: unknown }
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'mark manual refunds done')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    if (!(await canDecideRefunds(req, scope.sessionUser, booking.supplier.toString()))) {
      res.status(403).send(DECIDE_REFUNDS_FORBIDDEN)
      return
    }
    // R13-LIFE-02 — a no-show remainder is a pending manual refund
    // too, even though its refundDecision is 'full' (the rent part
    // was refunded per D2) or 'manual' (remainder only).
    const record = booking.cancellationRecord
    const pendingRemainder = Number(record?.pendingRefundAmount || 0)
    // NEW-P2-03 — an overpaid completion whose disposition sits at
    // refundStatus 'pending' is a pending manual refund too: the
    // customer is owed the disposition amount (a refund in the provider
    // dashboard, or a credit applied to a future booking). It is
    // checked before the cancellation-record guard below (a Completed
    // booking has no cancellationRecord). The amount must match the
    // disposition exactly — a partial refund stays pending until the
    // full amount is accounted for. Rent debits already recorded for
    // it do not change the expected figure: they are how the refund
    // was sent (the pending-refunds row already shrank by them);
    // marking done closes the record.
    const overpaid = booking.overpaidDisposition
    if (overpaid?.refundStatus === 'pending'
      && (overpaid.action === 'refund' || overpaid.action === 'credit')) {
      if (typeof refundedAmount !== 'number' || !Number.isFinite(refundedAmount) || refundedAmount < 0) {
        res.status(400).send('MANUAL_REFUND_AMOUNT: Marking a manual refund done requires the refunded amount (refundedAmount, a number).')
        return
      }
      const expectedOverpaid = Number(Number(overpaid.amount || 0).toFixed(2))
      const recordedDebitForCheck = await getRentDebitsSince(
        booking._id,
        overpaid.recordedAt ? new Date(overpaid.recordedAt) : new Date(0),
      )
      const remainingOverpaid = Number(Math.max(0, expectedOverpaid - recordedDebitForCheck).toFixed(2))
      if (Number(refundedAmount.toFixed(2)) !== expectedOverpaid
        && Number(refundedAmount.toFixed(2)) !== remainingOverpaid) {
        res.status(409).send(`MANUAL_REFUND_AMOUNT_MISMATCH: The refunded amount (${refundedAmount}) does not match the amount this completion owes back (${expectedOverpaid}). Record the refund for the disposition amount, not a different figure.`)
        return
      }
      const overpaidReferences = Array.isArray(refundProviderReferences)
        ? refundProviderReferences.filter((ref): ref is string => typeof ref === 'string' && ref.trim().length > 0)
        : []
      // Wave D B24 — marking done must net the books: post a Rent
      // debit for whatever part of the disposition is not already
      // recorded as a posted Rent debit, so the receivable stops
      // reading overpaid and the invoice paidAmount follows. Method
      // Other + source Adjustment: the money left outside the
      // drawers (provider dashboard / credit), no session movement.
      // R16 P2-4 — only Rent debits recorded FOR this disposition
      // (since it was recorded) count toward it: the disposition
      // amount was computed from the receivable after earlier debits
      // already reduced posted payments, so counting every debit
      // ever double-counted them and left the books overpaid. Same
      // window the pending-refunds row already uses.
      const recordedDebit = await getRentDebitsSince(
        booking._id,
        overpaid.recordedAt ? new Date(overpaid.recordedAt) : new Date(0),
      )
      const shortfall = Number((expectedOverpaid - recordedDebit).toFixed(2))
      if (shortfall > 0) {
        await postRentalPayment({
          bookingId: booking._id,
          supplierId: booking.supplier,
          date: new Date(),
          amount: shortfall,
          currency: String(booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase(),
          method: bookcarsTypes.RentalPaymentMethod.Other,
          purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
          direction: bookcarsTypes.RentalPaymentDirection.Debit,
          source: bookcarsTypes.RentalPaymentSource.Adjustment,
          status: bookcarsTypes.RentalPaymentStatus.Posted,
          idempotencyKey: `overpaid-refund-done-${booking._id.toString()}`,
          actorId: scope.sessionUser._id,
          note: `Overpaid disposition refund marked done (${overpaid.action})`,
          reference: overpaidReferences[0],
        })
      }
      overpaid.refundStatus = 'refunded'
      overpaid.refundedAt = new Date()
      if (overpaidReferences.length > 0) {
        overpaid.refundProviderReferences = [...(overpaid.refundProviderReferences || []), ...overpaidReferences]
      }
      await booking.save()
      res.json(await populateBookingForDetail(booking._id))
      return
    }
    if (!record || record.refundStatus !== 'pending'
      || (record.refundDecision !== 'manual' && pendingRemainder <= 0)) {
      res.status(409).send('MANUAL_REFUND_NOT_PENDING: This booking has no pending manual refund to mark done.')
      return
    }
    // R13-LIFE-05 — the amount actually refunded must be validated
    // against the plan before the refund is marked done: a dashboard
    // refund could otherwise return the kept first day (or nothing
    // at all) and still be marked done. The expected figure is the
    // money still owed back — the no-show remainder plus any wire
    // rent still to send — or, for a pure manual refund (nothing
    // reversed yet), the plan total (rent + deposit − keptPerD2);
    // a partial manual is validated against its partial amount.
    if (typeof refundedAmount !== 'number' || !Number.isFinite(refundedAmount) || refundedAmount < 0) {
      res.status(400).send('MANUAL_REFUND_AMOUNT: Marking a manual refund done requires the refunded amount (refundedAmount, a number).')
      return
    }
    const round2 = (n: number) => Number(n.toFixed(2))
    const isNoShowRemainder = pendingRemainder > 0
    const pendingWire = await getPendingWireRefundAmount(booking._id)
    const owedBack = round2(pendingRemainder + pendingWire)
    const expectedAmount = record.refundDecision === 'partial'
      ? round2(Number(record.partialRefundAmount || 0))
      : owedBack > 0
        ? owedBack
        : round2((record.rentPaid || 0) + (record.depositPaid || 0) - (record.keptPerD2 || 0))
    // R18 — accept either the full plan amount or the remaining amount
    // after manual refund debits already recorded since cancellation
    // (the pending-refunds row shows the remaining figure).
    const manualDebitRows = await RentalPayment.aggregate<{ total: number }>([
      {
        $match: {
          booking: booking._id,
          direction: bookcarsTypes.RentalPaymentDirection.Debit,
          purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentPurpose.Deposit] },
          $or: [{ reversedFrom: { $exists: false } }, { reversedFrom: null }],
          ...(record.cancelledAt ? { createdAt: { $gte: new Date(record.cancelledAt) } } : {}),
        },
      },
      { $match: { $or: postedStatusOr } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ])
    const manualDebits = round2(Number(manualDebitRows[0]?.total || 0))
    const remainingAmount = round2(Math.max(0, expectedAmount - manualDebits))
    if (round2(refundedAmount) !== expectedAmount && round2(refundedAmount) !== remainingAmount) {
      res.status(409).send(`MANUAL_REFUND_AMOUNT_MISMATCH: The refunded amount (${refundedAmount}) does not match the amount this cancellation owes back (${expectedAmount}, ${remainingAmount} remaining after recorded refund debits). Record the refund for the plan amount, not a different figure.`)
      return
    }
    const references = Array.isArray(refundProviderReferences)
      ? refundProviderReferences.filter((ref): ref is string => typeof ref === 'string' && ref.trim().length > 0)
      : []
    record.refundStatus = 'refunded'
    record.refundedAmount = expectedAmount
    if (isNoShowRemainder) {
      // The remainder the no-show owed back is now paid: it joins
      // the refunded deposit (it IS deposit money) and the pending
      // figure clears.
      record.refundedDeposit = Number(((record.refundedDeposit || 0) + pendingRemainder).toFixed(2))
      record.pendingRefundAmount = 0
      if ((await getPendingWireRefundAmount(booking._id)) > 0) {
        record.refundStatus = 'pending'
      }
    } else if (record.refundDecision === 'manual' && owedBack <= 0) {
      // A pure manual refund reverses nothing in the ledger: the
      // split follows the plan (refundable rent, then the deposit).
      // (When money was still owed back — wire / remainder — the
      // split was already recorded by the reversal, so it is left
      // alone here.)
      record.refundedRent = Number(((record.refundedRent || 0) + Math.max(0, round2((record.rentPaid || 0) - (record.keptPerD2 || 0)))).toFixed(2))
      record.refundedDeposit = Number(((record.refundedDeposit || 0) + (record.depositPaid || 0)).toFixed(2))
    }
    if (record.refundStatus === 'refunded') {
      record.refundedAt = new Date()
    }
    if (references.length > 0) {
      record.refundProviderReferences = [...(record.refundProviderReferences || []), ...references]
    }
    await booking.save()
    res.json(await populateBookingForDetail(booking._id))
  } catch (err) {
    logger.error(`[booking.markManualRefundDone] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R10-C16 — customer amend request: a customer files a date /
 * location change request that staff decide in the amend-request
 * queue (mirrors cancelBooking: same ownership check, same
 * lifecycle guards, missing booking answers 204 with no oracle,
 * an already-filed request stays 204). Approving never happens
 * here — decideAmendRequest executes the stored request through
 * the existing amend handler, so re-pricing and availability
 * still run at decision time.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const requestAmend = async (req: Request, res: Response) => {
  const { id } = req.params
  try {
    const booking = await Booking
      .findOne({ _id: new mongoose.Types.ObjectId(id) })
      .populate<{ supplier: env.User }>('supplier')
      .populate<{ driver: env.User }>('driver')
    if (booking && !booking.amendRequest) {
      const sessionUserId = req.user?._id
      const sessionUser = sessionUserId ? await User.findById(sessionUserId) : null
      const isOwner = !!sessionUserId && booking.driver._id.toString() === sessionUserId
      const sessionAgencyId = agencySupplierId(req)
      // QA 12 Dec — this route has no agency middleware, so req.agency
      // is unset and agencySupplierId() fell back to the staff member's
      // own _id: staff booking-detail opens 403'd. Resolve the
      // membership against the booking's agency instead.
      const staffContext = sessionUser?.type === bookcarsTypes.UserType.Staff
        ? await getAgencyContext({ _id: String(sessionUser._id), type: sessionUser.type }, booking.supplier._id?.toString())
        : null
      const isSupplier = !!sessionUser
        && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
        && (booking.supplier._id?.toString() === sessionAgencyId
          || (!!staffContext && hasAgencyPermission(staffContext, AgencyPermission.ReadBookings)))
      const isAdmin = !!sessionUser && sessionUser.type === bookcarsTypes.UserType.Admin
      if (!isOwner && !isSupplier && !isAdmin) {
        logger.error(`[booking.requestAmend] Forbidden attempt to request an amendment for booking ${id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot amend this booking')
        return
      }
      if (booking.deletedAt) {
        res.status(409).send(trashedMessage('booking'))
        return
      }
      if (booking.status === bookcarsTypes.BookingStatus.Void) {
        res.status(409).send('TEMP_BOOKING: This is a temporary checkout booking; release it through the checkout flow instead of amending it.')
        return
      }
      if (booking.status === bookcarsTypes.BookingStatus.Cancelled) {
        res.status(409).send(`ALREADY_CANCELLED: Booking ${booking._id.toString()} is already cancelled.`)
        return
      }
      if ([
        bookcarsTypes.ContractLifecycle.Active,
        bookcarsTypes.ContractLifecycle.ReturnReview,
        bookcarsTypes.ContractLifecycle.Completed,
      ].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)) {
        res.status(409).send('AMEND_AFTER_HANDOVER: The car has already been handed over; settle the contract through the return flow instead of amending it.')
        return
      }
      if (booking.expireAt) {
        res.status(409).send('AMEND_REQUEST_HOLD: This booking is an unfinalised hold; complete or release it first, then amend.')
        return
      }
      if (!booking.amendments) {
        res.status(409).send('This booking cannot be amended online. Please contact the agency to amend it.')
        return
      }
      const body = req.body as bookcarsTypes.RequestAmendPayload
      const fromDate = new Date(body.from)
      const toDate = new Date(body.to)
      if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
        res.status(400).send('Invalid rental dates')
        return
      }
      if (fromDate < casablancaTodayStart()) {
        res.status(400).send('AMEND_REQUEST_PAST_FROM: The requested pickup date cannot be in the past.')
        return
      }
      if (!isValidCancelReason(body.reason)) {
        res.status(400).send('AMEND_REQUEST_REASON: Requesting an amendment requires a reason of 3 to 1000 characters.')
        return
      }
      const locationId = (value: unknown): mongoose.Types.ObjectId | undefined => {
        if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) {
          return undefined
        }
        return new mongoose.Types.ObjectId(value)
      }
      if ((body.pickupLocation !== undefined && !locationId(body.pickupLocation)) || (body.dropOffLocation !== undefined && !locationId(body.dropOffLocation))) {
        res.status(400).send('Invalid location')
        return
      }
      booking.amendRequest = true
      booking.amendRequestAt = new Date()
      if (sessionUserId && mongoose.isValidObjectId(sessionUserId)) {
        booking.amendRequestBy = new mongoose.Types.ObjectId(sessionUserId)
      }
      booking.amendRequestFrom = fromDate
      booking.amendRequestTo = toDate
      booking.amendRequestPickupLocation = locationId(body.pickupLocation)
      booking.amendRequestDropOffLocation = locationId(body.dropOffLocation)
      booking.amendRequestReason = body.reason.trim()
      await booking.save()
      const supplier = await User.findById(booking.supplier)
      if (!supplier) {
        logger.info(`Supplier ${booking.supplier} not found`)
        res.sendStatus(204)
        return
      }
      await notify(booking.driver, booking._id.toString(), supplier, `Amendment requested for booking ${booking.reference || booking._id.toString()}: ${fromDate.toISOString().slice(0, 10)} to ${toDate.toISOString().slice(0, 10)}.`)
      const admin = !!env.ADMIN_EMAIL && (await User.findOne({ email: env.ADMIN_EMAIL, type: bookcarsTypes.UserType.Admin }))
      if (admin) {
        await notify(booking.driver, booking._id.toString(), admin, `Amendment requested for booking ${booking.reference || booking._id.toString()}: ${fromDate.toISOString().slice(0, 10)} to ${toDate.toISOString().slice(0, 10)}.`)
      }
      res.sendStatus(200)
      return
    }
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[booking.requestAmend] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R10-C16 — the amend-request queue: pending customer amend
 * requests with the requested dates / locations resolved in the
 * queue language, so staff can decide each request with the
 * change in view. Same response shape and agency scoping as the
 * cancel-request queue.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getAmendRequests = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetBookingsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (body?.suppliers !== undefined && (!Array.isArray(body.suppliers) || body.suppliers.some((supplierId) => !mongoose.Types.ObjectId.isValid(supplierId)))) {
      sendApiError(req, res, 400, 'INVALID_SUPPLIERS')
      return
    }
    const language = req.params.language || 'en'
    let suppliers = (body?.suppliers || []).map((supplierId) => new mongoose.Types.ObjectId(supplierId))
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.getAmendRequests] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }
    const filter: mongoose.QueryFilter<env.Booking> = {
      supplier: { $in: suppliers },
      amendRequest: true,
      ...notTemporaryBookingFilter(),
      deletedAt: null,
    }
    const totalRecords = await Booking.countDocuments(filter)
    const rows = await Booking.find(filter)
      .populate<{ supplier: env.UserInfo }>('supplier', '_id fullName avatar')
      .populate<{ car: env.CarInfo }>('car', '_id name')
      .populate<{ driver: env.UserInfo }>('driver', '_id fullName avatar')
      .sort({ amendRequestAt: -1, _id: 1 })
      .skip((page - 1) * size)
      .limit(size)
      .lean()
    const locationName = async (locationId: mongoose.Types.ObjectId | undefined): Promise<string | undefined> => {
      if (!locationId) {
        return undefined
      }
      const location = await Location.findById(locationId).populate<{ values: env.LocationValue[] }>('values')
      return location ? resolveLocationTranslation(location.values, language) : undefined
    }
    const resultData: bookcarsTypes.AmendRequestRow[] = []
    for (const row of rows) {
      const r = row as unknown as Record<string, unknown>
      delete r.signingNonce
      resultData.push({
        booking: row as unknown as bookcarsTypes.Booking,
        requestedAt: (r.amendRequestAt as Date | undefined),
        requestedFrom: (r.amendRequestFrom as Date | undefined),
        requestedTo: (r.amendRequestTo as Date | undefined),
        requestedPickupLocation: await locationName(row.amendRequestPickupLocation as mongoose.Types.ObjectId | undefined),
        requestedDropOffLocation: await locationName(row.amendRequestDropOffLocation as mongoose.Types.ObjectId | undefined),
        requestedReason: (r.amendRequestReason as string | undefined),
      })
    }
    res.json([{ resultData, pageInfo: [{ totalRecords }] }])
  } catch (err) {
    logger.error(`[booking.getAmendRequests] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R10-C16 — decide a customer amend request. Deny clears the
 * flag with a reason and leaves the booking untouched; approve
 * executes the stored request through the existing amend
 * handler (same re-price / availability / history path as a
 * staff amendment), via a synthetic req/res. On amend failure
 * the request stays pending; on success the flags are cleared.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const decideAmendRequest = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const { decision, reason } = req.body as bookcarsTypes.DecideAmendRequestPayload
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    if (decision !== 'approve' && decision !== 'deny') {
      res.status(400).send('Invalid amend-request decision')
      return
    }
    if (!isValidCancelReason(reason)) {
      res.status(400).send('AMEND_REQUEST_REASON: Deciding an amend request requires a reason of 3 to 1000 characters.')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'decide amend requests')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    if (!booking.amendRequest) {
      res.status(409).send(`NO_AMEND_REQUEST: Booking ${booking._id.toString()} has no pending amend request.`)
      return
    }
    if (decision === 'deny') {
      // P0 2026-12-18 — store the deny reason + requested dates and
      // notify the client (was: discarded, nobody notified).
      booking.amendDecision = {
        decision: 'deny',
        reason: reason.trim(),
        at: new Date(),
        by: req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined,
        requestedFrom: booking.amendRequestFrom,
        requestedTo: booking.amendRequestTo,
      }
      booking.amendRequest = false
      booking.amendRequestAt = undefined
      booking.amendRequestBy = undefined
      booking.amendRequestFrom = undefined
      booking.amendRequestTo = undefined
      booking.amendRequestPickupLocation = undefined
      booking.amendRequestDropOffLocation = undefined
      booking.amendRequestReason = undefined
      await booking.save()
      await notifyClientBooking(booking, `Your amendment request for booking ${booking.reference || booking._id.toString()} was declined: ${reason.trim()} Your booking dates are unchanged.`)
      res.json(booking)
      return
    }
    // Approve: the stored request becomes an amend payload. The
    // amend handler reads req.params.id, req.user, req.agency
    // and req.body, so the synthetic request carries the
    // deciding staff member's identity and agency context.
    const amendBody: Record<string, unknown> = {
      from: booking.amendRequestFrom,
      to: booking.amendRequestTo,
      reason,
    }
    if (booking.amendRequestPickupLocation) {
      amendBody.pickupLocation = booking.amendRequestPickupLocation.toString()
    }
    if (booking.amendRequestDropOffLocation) {
      amendBody.dropOffLocation = booking.amendRequestDropOffLocation.toString()
    }
    const amendReq = {
      params: { id },
      user: req.user,
      agency: (req as unknown as Record<string, unknown>).agency,
      body: amendBody,
    } as unknown as Request
    let amendStatus = 200
    let amendMessage: unknown = null
    let amendSent = false
    const amendRes = {
      status: (code: number) => {
 amendStatus = code; return amendRes
},
      json: (body: unknown) => {
 amendMessage = body; amendSent = true; return amendRes
},
      send: (body?: unknown) => {
 amendMessage = body; amendSent = true; return amendRes
},
      sendStatus: (code: number) => {
 amendStatus = code; amendSent = true; return amendRes
},
    } as unknown as Response
    await bookingAmendmentController.amend(amendReq, amendRes)
    if (!amendSent || amendStatus >= 400) {
      res.status(amendStatus >= 400 ? amendStatus : 400).send(amendMessage && (typeof amendMessage === 'object' || (typeof amendMessage === 'string' && amendMessage)) ? amendMessage as never : 'AMEND_FAILED: The requested amendment could not be applied; the request stays pending.')
      return
    }
    // Success: clear the request flags on a fresh read (the
    // amend handler saved its own copy of the booking).
    const updated = await Booking.findById(id)
    if (updated) {
      updated.amendDecision = {
        decision: 'approve',
        reason: reason.trim(),
        at: new Date(),
        by: req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined,
        requestedFrom: booking.amendRequestFrom,
        requestedTo: booking.amendRequestTo,
      }
      updated.amendRequest = false
      updated.amendRequestAt = undefined
      updated.amendRequestBy = undefined
      updated.amendRequestFrom = undefined
      updated.amendRequestTo = undefined
      updated.amendRequestPickupLocation = undefined
      updated.amendRequestDropOffLocation = undefined
      updated.amendRequestReason = undefined
      await updated.save()
    }
    res.json(amendMessage)
  } catch (err) {
    logger.error(`[booking.decideAmendRequest] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Wave 2.3 — the refund plan for one booking, computed and shown BEFORE
 * a staff cancel is confirmed (ManageBookings). Same figures the cancel
 * enforces (see computeRefundPlan): amounts at stake, the per-method
 * split, whether approvals are required, and whether a cash/bank
 * session is open for the refund legs.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getRefundPlan = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'view refund plans')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    if (booking.deletedAt) {
      res.status(409).send(trashedMessage('booking'))
      return
    }
    const { plan } = await computeRefundPlan(booking)
    res.json(plan)
  } catch (err) {
    logger.error(`[booking.getRefundPlan] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Wave 2.1 — staff confirmation of a pay-later hold (Owner/Manager
 * only). Lifecycle Draft → Confirmed, `expireAt` cleared (the hold now
 * reserves the car indefinitely), `confirmedBy`/`confirmedAt` stamped.
 * A legacy Reserved booking confirms into Pending + Confirmed. The
 * customer is notified (same channel as a status change). Safe retry:
 * an already-Confirmed booking answers 200 with the booking.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
/**
 * GA5 — mutation responses must carry the same populated shape as
 * getBooking: the booking workspace replaces its booking with the
 * response, and CarList dereferences car.supplier._id, so the raw
 * unpopulated doc (car/driver/supplier as bare ids) crashed the page
 * to the error boundary right after CONFIRM RESERVATION. The amend
 * and staff-cancel mutations return the same shape.
 */
export const populateBookingForDetail = async (id: string | mongoose.Types.ObjectId) => Booking.findById(id)
  // NEW-01 (W7) - supplier populates are whitelisted to the same public
  // fields getBooking reshapes to: the unselected populate returned the
  // agency owner's full User doc, bcrypt hash included, to any staff
  // role with ManageBookings. lean() bypasses the User toJSON strip,
  // so the select is the operative guard on this path.
  .populate<{ supplier: env.UserInfo }>('supplier', '_id fullName avatar payLater priceChangeRate')
  .populate<{ car: env.CarInfo }>({
    path: 'car',
    populate: {
      path: 'supplier',
      model: 'User',
      select: '_id fullName avatar payLater priceChangeRate',
    },
  })
  .populate<{ driver: env.UserInfo }>({
    path: 'driver',
    select: '_id fullName avatar phone language',
  })
  .populate<{ pickupLocation: env.LocationInfo }>({
    path: 'pickupLocation',
    populate: {
      path: 'values',
      model: 'LocationValue',
    },
  })
  .populate<{ dropOffLocation: env.LocationInfo }>({
    path: 'dropOffLocation',
    populate: {
      path: 'values',
      model: 'LocationValue',
    },
  })
  .populate<{ _additionalDriver: env.AdditionalDriver }>('_additionalDriver')
  .lean()

/**
 * R2-B02 - re-send the confirmation email for a booking whose first
 * send failed or was missed. Re-renders via confirm() (current
 * wording, current contract attachment - GH-38b's amount-due block
 * included), it does NOT re-send the delivery log's stored body.
 * Each resend is its own logged row (dedupe
 * `confirmation-resend:<bookingId>:<timestamp>`), so a resend never
 * collides with the original `confirmation:<bookingId>` claim and a
 * second resend is a second row, not a silent no-op.
 */
export const resendConfirmation = async (req: Request, res: Response) => {
  try {
    const booking = await Booking.findById(req.params.id)
    if (!booking) {
      res.sendStatus(404)
      return
    }
    if (booking.status === bookcarsTypes.BookingStatus.Void || booking.status === bookcarsTypes.BookingStatus.Cancelled) {
      res.status(409).send('Cannot resend a confirmation email for a void or cancelled booking')
      return
    }
    const supplier = await User.findById(booking.supplier)
    const user = await User.findById(booking.driver)
    if (!supplier || !user || !user.email) {
      res.status(400).send('Confirmation email cannot be sent: supplier or driver email missing')
      return
    }
    const payLater = booking.financialSnapshot?.mode === bookcarsTypes.CheckoutPaymentMode.PayLater
    const sent = await confirm(user, supplier, booking, payLater, { dedupeKey: `confirmation-resend:${booking._id}:${new Date().toISOString()}` })
    if (!sent) {
      res.status(502).send('Confirmation email could not be sent')
      return
    }
    res.json({ sent: true })
  } catch (err) {
    logger.error('[booking.resendConfirmation]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const confirmReservation = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'confirm reservations')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    // Owner/Manager/CounterAgent: counter staff confirm reservations
    // (user decision 17 Dec 2026). Accountant/Mechanic/ReadOnly may not
    // confirm a hold — the confirm is a commercial commitment (the car is
    // blocked until the payment deadline — 7 days before pickup by
    // default — and a staff decision after it; R13-LIFE-08). The
    // platform Admin acts as Owner through the middleware; agency
    // Suppliers resolve as Owner.
    const role = req.agency?.role
      || (scope.sessionUser.type === bookcarsTypes.UserType.Supplier ? bookcarsTypes.AgencyRole.Owner : undefined)
    if (role !== bookcarsTypes.AgencyRole.Owner && role !== bookcarsTypes.AgencyRole.Manager
      && role !== bookcarsTypes.AgencyRole.CounterAgent) {
      res.status(403).send('Only an agency Owner, Manager or counter agent can confirm a reservation')
      return
    }
    // Moving the payment deadline stays Owner/Manager: counter staff
    // confirm at the default deadline (pickup - 7 days), they do not
    // grant payment terms. Money confirmation is a separate endpoint
    // and stays Manager+Accountant (counter 403 there, unchanged).
    const deadlineBody = (req.body || {}) as { paymentDueBy?: unknown, paymentDueInDays?: unknown }
    if (role === bookcarsTypes.AgencyRole.CounterAgent
      && (deadlineBody.paymentDueBy !== undefined || deadlineBody.paymentDueInDays !== undefined)) {
      res.status(403).send('Only an agency Owner or Manager can move the payment deadline')
      return
    }
    if (booking.deletedAt) {
      res.status(409).send(trashedMessage('booking'))
      return
    }
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('A cancelled or void booking cannot be confirmed')
      return
    }
    if ([
      bookcarsTypes.ContractLifecycle.Active,
      bookcarsTypes.ContractLifecycle.ReturnReview,
      bookcarsTypes.ContractLifecycle.Completed,
    ].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)) {
      res.status(409).send('Only a booking that has not been handed over can be confirmed')
      return
    }
    // Wave D B19 — deadline override is capped at pickup (a 10-year
    // override defeated LIFE-08), and a re-confirm may move it.
    // R16 P3-7 — the override is bounded and audited on the booking
    // (paymentDueOverride), not just a server log line: at most
    // MAX_PAYMENT_DUE_OVERRIDES explicit overrides per booking, and
    // the days form must be a positive WHOLE number of days landing
    // strictly in the future (0 / fractional / <= now are refused,
    // like the string-date path always refused past dates). Sending
    // both forms, or a non-string date / non-number days, is a 400
    // instead of being silently ignored.
    const MAX_PAYMENT_DUE_OVERRIDES = 5
    const rawDueByEarly = (req.body as { paymentDueBy?: unknown, paymentDueInDays?: unknown } | undefined)?.paymentDueBy
    const rawDueInDaysEarly = (req.body as { paymentDueBy?: unknown, paymentDueInDays?: unknown } | undefined)?.paymentDueInDays
    type DeadlineOverride = { value: Date, source: 'date' | 'days', days?: number }
    const parseDeadlineOverride = (): { ok: true, override?: DeadlineOverride } | { ok: false } => {
      const pickup = booking.from ? new Date(booking.from) : undefined
      const hasDueBy = rawDueByEarly !== undefined && rawDueByEarly !== null && rawDueByEarly !== ''
      const hasDueInDays = rawDueInDaysEarly !== undefined && rawDueInDaysEarly !== null && rawDueInDaysEarly !== ''
      if (hasDueBy && hasDueInDays) {
        return { ok: false }
      }
      if (hasDueBy) {
        if (typeof rawDueByEarly !== 'string' || !rawDueByEarly.trim()) {
          return { ok: false }
        }
        const parsed = new Date(rawDueByEarly.trim())
        if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()
          || (pickup && !Number.isNaN(pickup.getTime()) && parsed.getTime() > pickup.getTime())) {
          return { ok: false }
        }
        return { ok: true, override: { value: parsed, source: 'date' } }
      }
      if (hasDueInDays) {
        if (typeof rawDueInDaysEarly !== 'number' || !Number.isInteger(rawDueInDaysEarly)
          || rawDueInDaysEarly < 1 || rawDueInDaysEarly > 365) {
          return { ok: false }
        }
        const parsed = new Date(Date.now() + rawDueInDaysEarly * 24 * 60 * 60 * 1000)
        if (parsed.getTime() <= Date.now()
          || (pickup && !Number.isNaN(pickup.getTime()) && parsed.getTime() > pickup.getTime())) {
          return { ok: false }
        }
        return { ok: true, override: { value: parsed, source: 'days', days: rawDueInDaysEarly } }
      }
      return { ok: true, override: undefined }
    }
    // Stamp the audit field + enforce the repeat bound. Returns false
    // when the bound is exhausted (caller answers 409). Re-applying
    // the SAME deadline is a no-op retry, not a new override.
    const applyDeadlineOverride = (override: DeadlineOverride): boolean => {
      const current = booking.paymentDueBy ? new Date(booking.paymentDueBy) : undefined
      if (current && current.getTime() === override.value.getTime()) {
        return true
      }
      const count = Number(booking.paymentDueOverride?.count || 0)
      if (count >= MAX_PAYMENT_DUE_OVERRIDES) {
        return false
      }
      booking.paymentDueOverride = {
        count: count + 1,
        lastBy: new mongoose.Types.ObjectId(scope.sessionUser._id.toString()),
        lastAt: new Date(),
        previousDueBy: current,
        source: override.source,
        days: override.days,
      }
      booking.paymentDueBy = override.value
      return true
    }
    // Hardening 19 Dec: eligibility is rechecked even on the
    // already-confirmed retry - terms may have changed since the
    // first confirm (extension past licence expiry, car change),
    // and this endpoint is where an Owner/Manager records the
    // override the handover gate asks for. Returns false when the
    // response has been sent (409).
    const checkConfirmEligibility = async (): Promise<boolean> => {
      const eligDriver = await User.findById(booking.driver).select('birthDate licenseExpiry').lean()
      const eligCar = await Car.findById(booking.car).select('minimumAge').lean()
      const warnings = uncoveredEligibilityWarnings(
        eligibilityWarnings(eligDriver as { birthDate?: Date, licenseExpiry?: Date }, (eligCar as { minimumAge?: number } | null)?.minimumAge, new Date(booking.to), new Date(booking.from)),
        booking.eligibilityOverride?.reasons,
      )
      if (warnings.length === 0) {
return true
}
      const overrideReason = typeof (req.body as { eligibilityOverride?: { reason?: unknown } })?.eligibilityOverride?.reason === 'string'
        ? ((req.body as { eligibilityOverride: { reason: string } }).eligibilityOverride.reason).trim() : ''
      if ((role !== bookcarsTypes.AgencyRole.Owner && role !== bookcarsTypes.AgencyRole.Manager) || overrideReason.length < 3) {
        res.status(409).send(`ELIGIBILITY_WARNING: ${warnings.join('; ')}. An Owner or Manager may allow it with eligibilityOverride.reason (recorded who/when).`)
        return false
      }
      booking.eligibilityOverride = { reasons: [...(booking.eligibilityOverride?.reasons || []), ...warnings], reason: overrideReason.slice(0, 1000), by: scope.sessionUser._id.toString(), at: new Date() }
      return true
    }
    // Safe retry: already confirmed. An explicit deadline in the
    // body still updates it (audited in the server log).
    if (booking.lifecycle === bookcarsTypes.ContractLifecycle.Confirmed) {
      const eligBefore = booking.eligibilityOverride?.at
      if (!(await checkConfirmEligibility())) {
return
}
      // R10 overlap round - a staff-entered reservation is born
      // Confirmed (Track B, 25 Dec), so this "safe retry" branch is
      // also the first confirm call such a booking ever sees, and it
      // used to return 200 without any availability re-check: a
      // conflicting booking that appeared after an amend cleared the
      // stored exception (legacy/import/exception rows) confirmed
      // cleanly - the o02 guard that never fired. Re-check the
      // booking-vs-booking leg here too. Only that leg: create already
      // ran the full check, and downtime/maintenance stay with the
      // payment/handover guards, so a deadline move is not blocked by
      // a work order. A stored exception bypasses only the booking it
      // names; a reason-only legacy record bypasses nothing. While an
      // unexcepted conflict exists this answers 409 (the booking stays
      // Confirmed in the database) instead of blessing a double-booking.
      await checkBookingAvailability(booking, [booking._id], {
        bookingConflictsOnly: true,
        allowOverlapException: !!(booking.overlapException?.reason && booking.overlapException?.conflictingBooking),
        overlapExceptionConflictingBookingId: booking.overlapException?.conflictingBooking?.toString(),
      })
      if (booking.eligibilityOverride?.at && booking.eligibilityOverride.at !== eligBefore) {
        await booking.save()
      }
      const parsed = parseDeadlineOverride()
      if (!parsed.ok) {
        res.status(400).send('Invalid payment deadline: expected a future date no later than pickup')
        return
      }
      if (parsed.override) {
        if (!applyDeadlineOverride(parsed.override)) {
          res.status(409).send('Payment deadline override limit reached for this booking')
          return
        }
        await booking.save()
        logger.info(`[booking.confirmReservation] Payment deadline for booking ${booking._id.toString()} moved to ${parsed.override.value.toISOString()} by user ${scope.sessionUser._id.toString()} (override ${booking.paymentDueOverride?.count || 0})`)
      }
      res.json(await populateBookingForDetail(booking._id))
      return
    }
    // R8-13 (D4) — a booking whose driver was blocked since the hold
    // was created cannot be confirmed. (Placed after the safe retry:
    // re-confirming an already-confirmed booking stays idempotent.)
    const confirmDriver = await User.findById(booking.driver).select('_id clientStatus blacklisted deletedAt birthDate licenseExpiry').lean()
    const confirmRefusal = clientBookableRefusal(confirmDriver)
    if (confirmRefusal) {
      res.status(403).send(confirmRefusal)
      return
    }
    // Eligibility warning at staff confirmation (website bookings
    // included): Owner/Manager override recorded, counter cannot.
    {
      const confirmCar = await Car.findById(booking.car).select('minimumAge').lean()
      const allWarnings = eligibilityWarnings(confirmDriver as { birthDate?: Date, licenseExpiry?: Date }, (confirmCar as { minimumAge?: number } | null)?.minimumAge, new Date(booking.to), new Date(booking.from))
      // Hardening 19 Dec: a recorded override covers only the warnings
      // it recorded; a new warning (car/driver/dates changed since)
      // needs a fresh Owner/Manager override.
      const warnings = uncoveredEligibilityWarnings(allWarnings, booking.eligibilityOverride?.reasons)
      if (warnings.length > 0) {
        const overrideReason = typeof (req.body as { eligibilityOverride?: { reason?: unknown } })?.eligibilityOverride?.reason === 'string'
          ? ((req.body as { eligibilityOverride: { reason: string } }).eligibilityOverride.reason).trim() : ''
        if ((role !== bookcarsTypes.AgencyRole.Owner && role !== bookcarsTypes.AgencyRole.Manager) || overrideReason.length < 3) {
          res.status(409).send(`ELIGIBILITY_WARNING: ${warnings.join('; ')}. An Owner or Manager may allow it with eligibilityOverride.reason (recorded who/when).`)
          return
        }
        booking.eligibilityOverride = { reasons: warnings, reason: overrideReason.slice(0, 1000), by: scope.sessionUser._id.toString(), at: new Date() }
      }
    }
    // R6-20 — a hold whose pickup date has passed cannot be confirmed
    // into a live contract with no expiry: the rental has already
    // started. The safe retry above still succeeds (idempotent).
    if (hasPastPickup(booking.from)) {
      res.status(409).send('CONFIRM_PAST_PICKUP: The pickup date is in the past; a booking whose rental has already started cannot be confirmed.')
      return
    }
    if (booking.status === bookcarsTypes.BookingStatus.Reserved) {
      // Legacy import row: it becomes a normal confirmed hold.
      booking.status = bookcarsTypes.BookingStatus.Pending
    }
    booking.lifecycle = bookcarsTypes.ContractLifecycle.Confirmed
    booking.expireAt = null
    booking.confirmedBy = new mongoose.Types.ObjectId(scope.sessionUser._id.toString())
    booking.confirmedAt = new Date()
    // R13-LIFE-08 — payment deadline (user decision 7 Dec 2026):
    // default 7 days before pickup (due at pickup when pickup is
    // within 7 days, opfix26 B — see defaultPaymentDueBy); an
    // explicit paymentDueBy (ISO date) or
    // paymentDueInDays (number) in the body overrides it. The
    // deadline is a staff-queue trigger, never an auto-release: at
    // the deadline the hold surfaces on the confirmed-unpaid list +
    // reminder, and a human decides (no auto-no-show either).
    // REVERSIBLE DEFAULTS — the default lives in
    // defaultPaymentDueBy (utils/ledger.ts, shared with the
    // provider-paid checkout and the ledger refresh, NEW-P2-02);
    // change the 7 there (and the matching comment on the Booking
    // model) to change the default with one word; change the queue
    // consequence in autoReminders.
    const deadlineOverride = parseDeadlineOverride()
    if (!deadlineOverride.ok) {
      res.status(400).send('Invalid payment deadline: expected a future date no later than pickup')
      return
    }
    if (deadlineOverride.override) {
      if (!applyDeadlineOverride(deadlineOverride.override)) {
        res.status(409).send('Payment deadline override limit reached for this booking')
        return
      }
    } else {
      booking.paymentDueBy = defaultPaymentDueBy(booking.from)
    }
    // R7-20 — clear the hold stamp on re-confirm (same pair ledger.ts
    // clears when a refresh confirms a hold): a stale stamp would
    // block the next legitimate refund.
    booking.reconciliationStatus = undefined
    booking.holdDetail = undefined
    // O-02 — a stored overlap exception carries this booking past the
    // booking-vs-booking conflict it was granted for (same rule as the
    // update flow). Only a real record counts: Mongoose hydrates the
    // nested path as an empty subdocument, so truthiness alone would
    // bypass every confirm. Maintenance conflicts still throw inside
    // the helper (never excepted).
    // R10 overlap round - named-only, same rule as the retry branch
    // above: the exception was granted against one specific booking.
    const storedOverlapException = booking.overlapException?.reason && booking.overlapException?.conflictingBooking
      ? booking.overlapException : undefined
    await saveBookingWithAvailability(booking, {
      allowOverlapException: !!storedOverlapException,
      overlapExceptionConflictingBookingId: storedOverlapException?.conflictingBooking?.toString(),
    })
    try {
      await notifyDriver(booking)
    } catch (err) {
      logger.error(`[booking.confirmReservation] Confirmation notification failed for booking ${booking._id.toString()}; booking stays confirmed`, err)
    }
    res.json(await populateBookingForDetail(booking._id))
  } catch (err) {
    if (err instanceof BookingConflictError) {
      res.status(409).send(err.message)
      return
    }
    logger.error(`[booking.confirmReservation] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Audit-fix 2026-11-24 (F-02) — retry a booking's payment-status refresh
 * after a failed one (e.g. the confirmation was blocked by an overdue
 * maintenance schedule that has since been completed). The refresh is
 * best-effort in the payment create/confirm paths, so a conflict there
 * leaves the booking unconfirmed with no way back; this endpoint is that
 * way back. It re-runs the same refresh and returns its outcome as 200
 * JSON — a conflict is data, not an HTTP error, so the manager sees the
 * blocking reason and can clear it and retry again.
 */
export const refreshPaymentStatus = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.status(404).send('Booking not found')
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'retry the payment confirmation')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    // Counter agents record pending entries; they never confirm them
    // (same rule as the payment confirm endpoint).
    if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent) {
      res.status(403).send('Counter agents cannot confirm payment entries')
      return
    }
    if (booking.deletedAt) {
      res.status(409).send(trashedMessage('booking'))
      return
    }
    const refresh = await refreshBookingPaymentStatus(booking._id)
    res.json({
      status: refresh.status,
      updated: refresh.updated,
      conflict: refresh.conflict,
      conflictReason: refresh.conflictReason,
      outstandingBalance: refresh.outstandingBalance,
      currency: refresh.currency,
    })
  } catch (err) {
    if (err instanceof LedgerError) {
      res.status(err.code === 'BOOKING_NOT_FOUND' ? 404 : 409).send(err.message)
      return
    }
    logger.error(`[booking.refreshPaymentStatus] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}


/**
 * Wave 2.1 — the "confirmed, unpaid" watchlist: Confirmed holds with
 * an outstanding balance, plus legacy Reserved rows (which still need
 * confirming). ReadBookings. Same response shape as the cancel-request
 * queue (rows + pageInfo). A fully-paid confirmed hold drops off
 * (nothing to chase); a legacy Reserved row stays until it is
 * confirmed or cancelled, with its 48h confirm-or-cancel deadline.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getConfirmedUnpaid = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetBookingsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (body?.suppliers !== undefined && (!Array.isArray(body.suppliers) || body.suppliers.some((supplierId) => !mongoose.Types.ObjectId.isValid(supplierId)))) {
      sendApiError(req, res, 400, 'INVALID_SUPPLIERS')
      return
    }
    let suppliers = (body?.suppliers || []).map((supplierId) => new mongoose.Types.ObjectId(supplierId))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.getConfirmedUnpaid] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }
    // R27 (gap-hunt #1 sibling) - this watchlist is a money queue
    // (full booking rows + outstandingBalance/depositDue): like the
    // dashboard deadlines/deposits queues it reads empty for the
    // Mechanic, the role ruled to see no money. Same response shape.
    if (req.agency?.role === bookcarsTypes.AgencyRole.Mechanic) {
      res.json([{ resultData: [], pageInfo: [{ totalRecords: 0 }] }])
      return
    }

    const filter: mongoose.QueryFilter<env.Booking> = {
      supplier: { $in: suppliers },
      $or: [
        { lifecycle: bookcarsTypes.ContractLifecycle.Confirmed, status: bookcarsTypes.BookingStatus.Pending },
        { status: bookcarsTypes.BookingStatus.Reserved },
        { lifecycle: bookcarsTypes.ContractLifecycle.Draft, status: bookcarsTypes.BookingStatus.Pending },
      ],
      deletedAt: null,
    }
    const rows = await Booking.find(filter)
      .populate<{ supplier: env.UserInfo }>('supplier', '_id fullName avatar')
      .populate<{ car: env.CarInfo }>('car', '_id name')
      .populate<{ driver: env.UserInfo }>('driver', '_id fullName avatar')
      .sort({ confirmedAt: 1, _id: 1 })
      .lean()

    const resultData: bookcarsTypes.ConfirmedUnpaidRow[] = []
    for (const row of rows) {
      const receivable = await getContractReceivable(row as Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'>)
      const legacyReserved = row.status === bookcarsTypes.BookingStatus.Reserved
      // GH-32 — a Draft hold that is fully paid but unconfirmed (its
      // payment refresh failed) stays on the watchlist, flagged; an
      // unpaid Draft hold is not a confirmed-unpaid row at all.
      const paidButUnconfirmed = row.lifecycle === bookcarsTypes.ContractLifecycle.Draft && row.status === bookcarsTypes.BookingStatus.Pending
      if (paidButUnconfirmed && receivable.outstandingBalance > 0) {
        continue
      }
      if (!legacyReserved && !paidButUnconfirmed && receivable.outstandingBalance <= 0) {
        continue
      }
      const confirmedAt = row.confirmedAt ? new Date(row.confirmedAt) : undefined
      // R7-29 — whole wall days since confirmation (Casablanca).
      const daysSinceConfirmation = confirmedAt ? Math.floor((new Date(`${wallDay(new Date())}T00:00:00Z`).getTime() - new Date(`${wallDay(confirmedAt)}T00:00:00Z`).getTime()) / 86400000) : 0
      // Legacy rows get a 48h confirm-or-cancel deadline from their
      // creation (their createdAt is long past, so the deadline reads
      // as "now" for old rows — the watchlist surfaces them first).
      // R13-LIFE-08 — the payment deadline is the confirm-or-chase
      // deadline for a confirmed hold (legacy rows keep their 48 h
      // figure): at the deadline the hold stays on this watchlist
      // for a human to decide (staff queue — no auto-release, no
      // auto-no-show). It is also exposed as paymentDueBy on the row
      // so the watchlist can render/sort it directly.
      // Opfix27 A - watchlist renders/sorts the effective due (old
      // confirm-instant stamps derive to pickup); stored row intact.
      const paymentDueBy = effectivePaymentDueBy(
        row.paymentDueBy, row.from, (row.paymentDueOverride?.count || 0) > 0,
      )
      const confirmBy = legacyReserved
        ? new Date(new Date((row as { createdAt?: Date }).createdAt || Date.now()).getTime() + env.PAY_LATER_HOLD_EXPIRE_AT * 1000)
        : paymentDueBy
      resultData.push({
        booking: row as unknown as bookcarsTypes.Booking,
        outstandingBalance: receivable.outstandingBalance,
        depositDue: receivable.depositDue,
        currency: receivable.currency,
        confirmedAt,
        daysSinceConfirmation,
        legacyReserved,
        paidButUnconfirmed,
        confirmBy,
        paymentDueBy,
      })
    }

    const totalRecords = resultData.length
    const start = (page - 1) * size
    const pageRows = resultData.slice(start, start + size)
    res.json([{ resultData: pageRows, pageInfo: [{ totalRecords }] }])
  } catch (err) {
    logger.error(`[booking.getConfirmedUnpaid] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F4 / W1 #7 — mark a booking as a no-show (roadmap §3: the no-show path
 * must be explicit; absent in both codebases).
 *
 * A `Draft`/`Confirmed` booking whose scheduled pickup time has passed
 * without a handover is cancelled: `status` + `lifecycle` become
 * `Cancelled` in one availability save, so the car is freed for the
 * dates exactly as a staff cancel frees them. The no-show itself is
 * recorded with server-stamped `noShowAt` / `noShowBy` — no refund or
 * fee decision is taken here: any charge/fee attached to a no-show is
 * ADR-001-gated (GAPS.md §5) and must never be invented by this
 * endpoint. The driver is notified best-effort (a failing mailer never
 * fails the marking, F1 / W4 GAP-06 lesson).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
/**
 * R10-C14 — the shared no-show application: used by markNoShow
 * (staff) and the auto-no-show pass (C10). Ruling 21 Dec 2026
 * (supersedes R13-LIFE-02's full-deposit forfeiture): the total
 * kept on a no-show is capped at the first day's rent. Rent above
 * the first day is refunded per D2, the deposit only tops up a
 * shortfall when the rent paid is below the first day (a
 * configured noShowFeeAmount can only lower that top-up), and the
 * rest of the deposit paid is refunded through the same reversal
 * legs — never left as a pending manual remainder. Also clears
 * any pending amend request (C16) and the cancel request, and
 * writes the cancellationRecord with the kept top-up and the
 * refunds. Refunds run BEFORE the status flip, so a failed
 * provider refund (or a cash refund with no open cash session)
 * cancels nothing: the booking stays live and the error names
 * the legs already refunded, exactly like the staff cancel.
 */
// R15-B9 — same per-booking lock as the staff cancel (reentrant).
export const applyNoShow = async (booking: env.Booking, actorId: string, reason?: string): Promise<void> =>
  withBookingLock(booking._id.toString(), () => applyNoShowLocked(booking, actorId, reason))

const applyNoShowLocked = async (booking: env.Booking, actorId: string, reason?: string): Promise<void> => {
  // R13-LIFE-02 — the D2 plan, computed exactly as the staff cancel
  // computes it (computeRefundPlan): firstDayRent from the TTC rental
  // total / wall days, keptPerD2 capped at the rent collected.
  const { plan, fullReversalLegs } = await computeRefundPlan(booking)
  const rentPaid = plan.rentPaid
  const depositPaid = plan.depositPaid
  const round2 = (n: number) => Number(n.toFixed(2))
  const forfeitedAmount = plan.noShowForfeitedAmount ?? 0
  const depositRefund = round2(Math.max(0, depositPaid - forfeitedAmount))
  // Rent legs refund per D2 (above the first day); deposit legs
  // refund oldest-first up to depositRefund, the straddling leg
  // partially, so only the top-up shortfall stays kept. Charge
  // credits stay put (voided below when unsettled).
  let depositRemaining = depositRefund
  const refundLegs: FullReversalLeg[] = []
  for (const leg of fullReversalLegs) {
    const purpose = leg.payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
    if (purpose === bookcarsTypes.RentalPaymentPurpose.Rent) {
      refundLegs.push(leg)
      continue
    }
    if (purpose !== bookcarsTypes.RentalPaymentPurpose.Deposit || depositRemaining <= 0) {
      continue
    }
    const amount = Math.min(leg.amount, depositRemaining)
    refundLegs.push({ payment: leg.payment, amount })
    depositRemaining = round2(depositRemaining - amount)
  }
  // A cash refund (rent or deposit) needs an open Cash session to
  // hand the money back through, like the staff cancel: refuse
  // BEFORE any money moves, so the auto pass leaves the booking
  // for staff instead of refunding cash with no drawer record.
  const cashToRefund = refundLegs
    .filter(({ payment }) => payment.method === bookcarsTypes.RentalPaymentMethod.Cash)
    .reduce((sum, { amount }) => sum + amount, 0)
  if (cashToRefund > 0 && !plan.cashSessionOpen) {
    throw new Error(`NO_SHOW_NO_CASH_SESSION: This no-show refunds ${cashToRefund} ${plan.currency} in cash, but no cash session is open. Open a cash session first, then mark the no-show.`)
  }
  // R15-B7 — the no-show money movement carries the same >=10,000
  // MAD approval gate as the staff cancel: the refund (rent +
  // deposit remainder) PLUS the kept deposit top-up is at stake. Unapproved, nothing
  // moves — staff mark-no-show answers 409 and the auto pass leaves
  // the booking for staff (its catch logs and moves on).
  const refundTotal = Number(refundLegs.reduce((sum, { amount }) => sum + amount, 0).toFixed(2))
  const noShowGateAmount = Number((refundTotal + forfeitedAmount).toFixed(2))
  if (noShowGateAmount > 0 && approvalRequiredFor(noShowGateAmount, plan.currency)) {
    const gate = await findLatestApproval(booking.supplier, 'booking-cancel', booking._id.toString())
    const approved = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved && (gate.amount || 0) >= noShowGateAmount
    if (!approved) {
      const insufficient = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved
      if (!gate || gate.status === bookcarsTypes.ApprovalDecision.Rejected || insufficient) {
        await produceApprovalRequest({
          supplier: booking.supplier,
          subjectType: 'booking-cancel',
          subject: booking._id.toString(),
          amount: noShowGateAmount,
          currency: plan.currency,
          requestedBy: new mongoose.Types.ObjectId(actorId),
          reasonCode: 'booking-noshow',
          reasonParams: {
            reference: booking.reference || booking._id.toString(), refundAmount: refundTotal, keepAmount: forfeitedAmount, currency: plan.currency,
            ...(insufficient ? { topUpApprovedAmount: gate.amount || 0, topUpApprovedCurrency: plan.currency, topUpShortfallAmount: noShowGateAmount - (gate.amount || 0), topUpShortfallCurrency: plan.currency } : {}),
          },
          reason: `No-show of booking ${booking.reference || booking._id.toString()}: refund ${refundTotal} ${plan.currency} (rent above the first day + deposit remainder) and keep ${forfeitedAmount} ${plan.currency} of the deposit toward the first day${insufficient ? ` — top-up: approved for ${gate.amount || 0} ${plan.currency}, shortfall ${noShowGateAmount - (gate.amount || 0)} ${plan.currency}` : ''}`,
        })
      }
      if (gate?.status === bookcarsTypes.ApprovalDecision.Rejected) {
        throw new Error(`NO_SHOW_APPROVAL_REJECTED: The no-show refund/forfeiture of ${noShowGateAmount} ${plan.currency} was rejected in approvals. Change the refund decision or ask for a new approval.`)
      }
      if (gate?.status === bookcarsTypes.ApprovalDecision.Pending) {
        throw new Error(`NO_SHOW_APPROVAL_PENDING: A no-show refund/forfeiture of ${noShowGateAmount} ${plan.currency} needs approval by the agency manager/owner first; the approval request is still pending.`)
      }
      throw new Error(`NO_SHOW_APPROVAL_REQUIRED: A no-show refund/forfeiture of ${noShowGateAmount} ${plan.currency} needs approval by the agency manager/owner first; an approval request has been opened.`)
    }
  }
  let refundedRent = 0
  let refundedDeposit = 0
  const refundProviderReferences: string[] = []
  const reversedWireReversalIds: mongoose.Types.ObjectId[] = []
  for (const { payment, amount: reversalAmount } of refundLegs) {
    try {
      const reversal = await reverseRentalPayment({
        paymentId: payment._id,
        actorId,
        idempotencyKey: `noshow-refund-${booking._id.toString()}-${payment._id.toString()}`,
        note: (payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Deposit
          ? `No-show deposit refund of booking ${booking.reference || booking._id.toString()} (first-day cap: rest of the deposit returned)`
          : `No-show rent refund of booking ${booking.reference || booking._id.toString()} (D2: first day's rent kept)`,
        ...(reversalAmount < Number(payment.amount || 0) ? { amount: reversalAmount } : {}),
      })
      if ((payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Deposit) {
        refundedDeposit = Number((refundedDeposit + reversalAmount).toFixed(2))
      } else {
        refundedRent = Number((refundedRent + reversalAmount).toFixed(2))
      }
      if (payment.method === bookcarsTypes.RentalPaymentMethod.BankTransfer) {
        reversedWireReversalIds.push(reversal._id)
      }
      if (reversal.refundProviderReference) {
        refundProviderReferences.push(reversal.refundProviderReference)
      }
    } catch (err) {
      if (err instanceof LedgerError && err.code === 'REFUND_FAILED') {
        throw new Error(`REFUND_FAILED: The provider refund could not be completed (${err.message}). ${refundedRent + refundedDeposit > 0 ? `${Number((refundedRent + refundedDeposit).toFixed(2))} ${plan.currency} was already refunded and is recorded on the payments; ` : ''}Nothing was cancelled; retry the no-show once the provider refund succeeds.`)
      }
      throw err
    }
  }
  // A wire refund whose reversal posted without a Bank session
  // movement: the ledger reversal stands, but the bank drawer never
  // saw the money leave, so the refund stays pending for follow-up.
  let wireRefundPending = false
  for (const reversalId of reversedWireReversalIds) {
    const hasMovement = await CashMovement.exists({ rentalPayment: reversalId })
    if (!hasMovement) {
      wireRefundPending = true
      break
    }
  }
  // Ruling 21 Dec 2026 — the deposit remainder is reversed above,
  // not owed by hand: pendingRefundAmount stays 0 (the field keeps
  // the pending-refunds math on the wire-pending figure alone).
  const pendingRefundAmount = 0
  const refundedTotal = Number((refundedRent + refundedDeposit).toFixed(2))
  const refundDecision: bookcarsTypes.CancelRefundDecision = refundedTotal > 0 ? 'full' : 'none'
  const refundStatus: bookcarsTypes.CancelRefundStatus = wireRefundPending ? 'pending' : refundedTotal > 0 ? 'refunded' : 'none'
  // R13-LIFE-04 — void the unsettled charges with the shared
  // terminal-cancel cleanup, AFTER the refund loop succeeded: a
  // no-show must still be recordable, and a Pending charge has no
  // money behind it yet — so both Pending and Approved unsettled
  // charges are voided, not refused (unlike the staff cancel, which
  // refuses on Pending first). Voiding after the loop means a failed
  // refund leaves the booking — and its charges — untouched.
  const voidedChargeIds = await voidUnsettledChargesForTerminalCancel(booking, actorId, { voidPending: true, context: 'no-show' })
  booking.status = bookcarsTypes.BookingStatus.Cancelled
  booking.lifecycle = bookcarsTypes.ContractLifecycle.Cancelled
  booking.noShowAt = new Date()
  booking.noShowBy = new mongoose.Types.ObjectId(actorId)
  booking.onlineSignature = undefined
  booking.signingNonce = newSigningNonce()
  booking.cancelRequest = false
  booking.cancelRequestAt = undefined
  booking.cancelRequestBy = undefined
  booking.amendRequest = false
  booking.amendRequestAt = undefined
  booking.amendRequestBy = undefined
  booking.amendRequestFrom = undefined
  booking.amendRequestTo = undefined
  booking.amendRequestPickupLocation = undefined
  booking.amendRequestDropOffLocation = undefined
  booking.amendRequestReason = undefined
  booking.cancellationRecord = {
    reason: reason || 'No-show: the customer did not collect the car.',
    cancelledBy: new mongoose.Types.ObjectId(actorId),
    cancelledAt: new Date(),
    refundDecision,
    refundStatus,
    rentPaid,
    depositPaid,
    refundedRent,
    refundedDeposit,
    refundedCharge: 0,
    refundProviderReferences,
    // R11-N01 — first day's rent kept per D2 (0 when D2 does not apply).
    keptPerD2: plan.keptPerD2,
    // R13-LIFE-04 — charges the shared terminal-cancel cleanup
    // voided with this no-show (Pending + Approved, both unsettled).
    ...(voidedChargeIds.length > 0 ? { voidedChargeIds } : {}),
    forfeitedAmount,
    // Ruling 21 Dec 2026 — always 0 on a new no-show: the deposit
    // remainder is reversed above, never owed by hand.
    pendingRefundAmount,
    ...(refundStatus === 'refunded' ? { refundedAt: new Date() } : {}),
  }
  // Cancelled reserves nothing, so the availability save only
  // frees the dates (and bumps the reservation version for any
  // concurrent check) — the same shape as executeStaffCancel.
  await saveBookingWithAvailability(booking)
  // R36 — a no-show cancels the rental: promo usage returns.
  await releasePromoForBooking(booking._id)
  // R16 P2-3 — pending WhatsApp claim at no-show: refund-owed.
  await flagWhatsAppClaimsRefundOwed(booking._id, 'Booking marked no-show before the WhatsApp transfer was confirmed; refund owed / needs review')
}

export const markNoShow = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid booking')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
      res.sendStatus(404)
      return
    }
    const scope = await authorizeStaffBooking(req, booking, 'mark bookings as no-show')
    if (!scope.ok) {
      res.status(scope.status).send(scope.message)
      return
    }
    if (booking.deletedAt) {
      res.status(409).send(trashedMessage('booking'))
      return
    }
    if (booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('TEMP_BOOKING: This is a temporary checkout booking; release it through the checkout flow instead of marking it as a no-show.')
      return
    }
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled) {
      res.status(409).send(`ALREADY_CANCELLED: Booking ${booking._id.toString()} is already cancelled.`)
      return
    }
    // A missing lifecycle reads as Draft (the Mongoose default on
    // create); only a booking that has not been handed over can
    // no-show — Active means the car was collected.
    const lifecycle = booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft
    if (![bookcarsTypes.ContractLifecycle.Draft, bookcarsTypes.ContractLifecycle.Confirmed].includes(lifecycle)) {
      res.status(409).send('NO_SHOW_INVALID_STATE: Only a booking that has not been handed over can be marked as a no-show. The car has already been collected or the contract has moved on; settle it through the return flow instead.')
      return
    }
    // R10-C14 — a paid booking CAN be no-showed now: applyNoShow
    // keeps at most the first day in total and refunds the rest
    // (ruling 21 Dec 2026), so no new charge and no refund
    // decision are needed. The F4-2
    // refusal (NO_SHOW_PAID_BOOKING) is replaced by that rule.
    // Placed after the lifecycle check on purpose, so a
    // handed-over paid booking still answers NO_SHOW_INVALID_STATE.
    // User ruling 18 Dec 2026: staff call the client first. If the
    // client says they will not show, cancel immediately (recorded
    // via no-show-call). If there is no answer, wait 2 hours after
    // the pickup time, then cancel and free the car.
    const cancelAfterMs = new Date(booking.from).getTime() + 2 * 60 * 60 * 1000
    // A wontShow recorded BEFORE pickup is a cancellation, not a
    // no-show: it must not unlock an early no-show charge.
    const wontShowAtPickup = booking.noShowWorkflow?.callOutcome === 'wontShow'
      && !!booking.noShowWorkflow?.calledAt
      && new Date(booking.noShowWorkflow.calledAt).getTime() >= new Date(booking.from).getTime()
    if (!wontShowAtPickup && Date.now() < cancelAfterMs) {
      res.status(409).send(`NO_SHOW_TOO_EARLY: Call the client first. If they will not show, record it and cancel now; if there is no answer, wait until ${new Date(cancelAfterMs).toISOString()} (pickup + 2 hours), then cancel and free the car.`)
      return
    }
    const noShowReceivable = await getContractReceivable(booking)
    if ((noShowReceivable.postedPayments > 0 || noShowReceivable.depositPayments > 0)
      && !(await canDecideRefunds(req, scope.sessionUser, booking.supplier.toString()))) {
      res.status(403).send(DECIDE_REFUNDS_FORBIDDEN)
      return
    }
    await applyNoShow(booking, scope.sessionUser._id.toString())
    try {
      await notifyDriver(booking)
    } catch (err) {
      logger.error(`[booking.markNoShow] Driver notification failed for no-show booking ${booking._id}`, err)
    }
    res.json(booking)
  } catch (err) {
    // R13-LIFE-02 — applyNoShow refuses before any money moves when
    // the rent refund needs a cash session (409, like the staff
    // cancel) or a provider refund fails (502): neither is a bare 400.
    if (err instanceof Error && (err.message.startsWith('NO_SHOW_NO_CASH_SESSION') || err.message.startsWith('NO_SHOW_APPROVAL_'))) {
      res.status(409).send(err.message)
      return
    }
    if (err instanceof Error && err.message.startsWith('REFUND_FAILED')) {
      res.status(502).send(err.message)
      return
    }
    logger.error(`[booking.markNoShow] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F4 / W1 #7 — the overdue (late-return) list: `Active` bookings whose
 * scheduled return `to` has passed, most overdue first. Read-model only
 * (same rule as isBookingOverdue, expressed as the Mongo filter) — no
 * status is written. Same response shape and agency scoping as the
 * cancel-request queue (F3 / W1 #9).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getOverdueBookings = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetBookingsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R22 — this list had no page/size validation at all (abc/xyz
    // silently returned an empty 200) and mapped supplier ids
    // unvalidated (bad id = ObjectId throw 500).
    if (!Number.isInteger(page) || !Number.isInteger(size)) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (body.suppliers !== undefined && (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !helper.isValidObjectId(id)))) {
      sendApiError(req, res, 400, 'INVALID_SUPPLIERS')
      return
    }
    let suppliers = (body.suppliers || []).map((supplierId) => new mongoose.Types.ObjectId(supplierId))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.getOverdueBookings] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }

    const now = new Date()
    // R9-36 — the late-RETURN list was Active-only, so it missed the
    // two money-overdue shapes: Confirmed-unpaid past `to`
    // (GA-261123-0004) and Completed-with-balance (GA-261201-0003).
    // Widened to the shared overdue definition (any non-Void /
    // non-Cancelled row with isOverdue true), exactly as the auto
    // chase and the receivables list read it. Drafts stay excluded
    // (R9-16: a draft is a rental that never happened). Car-return
    // rows keep kind 'car-return' (the old shape: Active past `to`);
    // money rows carry kind 'money' so the two surfaces stay
    // distinguishable in the same view. The candidate set is small
    // (tens of rows), so the overdue filter runs in memory after the
    // receivable read, then paginates.
    const filter: mongoose.QueryFilter<env.Booking> = {
      supplier: { $in: suppliers },
      status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
      lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Draft] },
      deletedAt: null,
    }
    const candidates = await Booking.find(filter)
      .populate<{ supplier: env.UserInfo }>('supplier', '_id fullName avatar')
      .populate<{ car: env.CarInfo }>('car', '_id name')
      .populate<{ driver: env.UserInfo }>('driver', '_id fullName avatar')
      .sort({ to: 1, _id: 1 })
      .lean()

    const allRows: bookcarsTypes.OverdueBookingRow[] = []
    for (const row of candidates) {
      // R9-36 — thread the handler's `now` into the receivable: a
      // Completed row's dueAt IS `now` (resolveDueAt), so calling
      // without it resolves dueAt to a hair AFTER `now` and the
      // isOverdue check below is false by a millisecond race (the
      // same race R8-32 fixed in autoReminders by threading `now`).
      // R11-N04 — a Completed row ages from its completion date, not
      // from `now`: closeWithBalance.recordedAt when the contract was
      // closed with a balance, else the rental end (the autoReminders
      // R9-32 shape). Without it a Completed-with-balance row reads
      // overdueSince = now, 0h/0d old forever.
      const completionAt = row.lifecycle === bookcarsTypes.ContractLifecycle.Completed
        ? (row.closeWithBalance?.recordedAt ? new Date(row.closeWithBalance.recordedAt) : new Date(row.to))
        : undefined
      const receivable = await getContractReceivable(row as Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'>, completionAt, now)
      if (!isOverdue(receivable.outstandingBalance, receivable.dueAt, now)) {
        continue
      }
      const r = row as unknown as Record<string, unknown>
      delete r.signingNonce
      const isCarReturn = row.lifecycle === bookcarsTypes.ContractLifecycle.Active && new Date(row.to).getTime() < now.getTime()
      const overdueSince = isCarReturn ? row.to : (receivable.dueAt ? new Date(receivable.dueAt) : row.to)
      allRows.push({
        booking: row as unknown as bookcarsTypes.Booking,
        currency: receivable.currency,
        overdueSince,
        overdueHours: bookcarsHelper.hours(overdueSince, now),
        kind: isCarReturn ? 'car-return' : 'money',
      })
    }
    allRows.sort((a, b) => new Date(a.overdueSince).getTime() - new Date(b.overdueSince).getTime() || String(a.booking._id).localeCompare(String(b.booking._id)))
    const totalRecords = allRows.length
    const resultData = allRows.slice((page - 1) * size, (page - 1) * size + size)

    res.json([{ resultData, pageInfo: [{ totalRecords }] }])
  } catch (err) {
    logger.error(`[booking.getOverdueBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}


/**
 * GA-PAR-22 — Trash Bookings (scorecard #47, D-22.3/D-22.4).
 *
 * Trash is an operational visibility state, not a financial reversal:
 * exactly `deletedAt` / `deletedBy` / `deleteReason` are written and
 * one `trashHistory` row is appended (exact-reversal invariant D-22.2),
 * with a plain `save()` — never through `saveBookingWithAvailability`.
 * The trashHistory row records whether the §5.7 money warning fired
 * (`hadPayments` / `hadInvoices`). All-or-nothing per request (H-025):
 * every id is validated before any mutation; any refusal changes
 * nothing. Refusals: already trashed → 409 TRASHED; a temporary
 * (`expireAt`-set) booking → 409 TEMP_BOOKING.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const trashBookings = async (req: Request, res: Response) => {
  try {
    const body = req.body as { ids?: unknown, reason?: unknown }
    const { ids: idsRaw, reason } = body
    if (!Array.isArray(idsRaw) || idsRaw.length === 0
      || idsRaw.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      res.status(400).send('Invalid booking ids')
      return
    }
    if (!isValidTrashReason(reason)) {
      res.status(400).send('TRASH_REASON: Trashing a booking requires a reason of 3 to 1000 characters.')
      return
    }
    const ids = (idsRaw as string[]).map((id) => new mongoose.Types.ObjectId(id))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.trashBookings] Unauthorized trash attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot trash bookings')
      return
    }
    const isAgencyUser = [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    const sessionAgencyId = agencySupplierId(req)

    const bookings = await Booking.find({ _id: { $in: ids } })
    if (bookings.length !== ids.length) {
      res.status(400).send('TRASH_NOT_FOUND: One or more bookings were not found.')
      return
    }
    // Staff-situations audit 18 Dec: delete is Owner/Manager only, in
    // the backend too (the UI gate alone let counter staff trash via API).
    for (const supplierId of [...new Set(bookings.map((booking) => booking.supplier.toString()))]) {
      if (!(await canDeleteBookings(req, sessionUser, supplierId))) {
        res.status(403).send(DELETE_BOOKINGS_FORBIDDEN)
        return
      }
    }
    // Wave 2.11 — a platform admin acts on bulk resources here: audit
    // with the resources' agencies (hasResourceIdParam lets the call
    // through on the body ids; the agencies come from the bookings).
    if (sessionUser.type === bookcarsTypes.UserType.Admin) {
      await logAdminCrossAgencyAccess(req, [...new Set(bookings.map((booking) => booking.supplier.toString()))], 'booking:trash-bookings')
    }
    // Validate everything before mutating anything (H-025).
    const flags = new Map<string, { hadPayments: boolean, hadInvoices: boolean }>()
    for (const booking of bookings) {
      if (isAgencyUser && sessionAgencyId !== booking.supplier?.toString()) {
        logger.error(`[booking.trashBookings] Unauthorized trash attempt on booking ${booking._id.toString()} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot trash some of the bookings')
        return
      }
      if (booking.deletedAt) {
        res.status(409).send(`TRASHED: Booking ${booking._id.toString()} is already trashed.`)
        return
      }
      if (booking.expireAt) {
        res.status(409).send(`TEMP_BOOKING: Booking ${booking._id.toString()} is a temporary checkout booking and cannot be trashed.`)
        return
      }
      // Full-process 25 Dec 2026: a car that is out (Active) or back
      // but unsettled (ReturnReview) must never be trashed — trash
      // frees the car for a double-booking while it is physically
      // out, and the past-pickup restore guard then made the
      // contract unrecoverable. Return + complete it first.
      if (isInProgressLifecycle(booking.lifecycle)) {
        res.status(409).send(`TRASH_ACTIVE_CONTRACT: Booking ${booking._id.toString()} is in progress (car out or return unsettled) and cannot be trashed. Record the return and complete the contract first.`)
        return
      }
      // §5.7 money warning, from the same sources the Payments /
      // Invoices pages use; the flags land on the history row (§2.5).
      const [payment, invoice] = await Promise.all([
        RentalPayment.findOne({ booking: booking._id, status: bookcarsTypes.RentalPaymentStatus.Posted }).select('_id').lean(),
        Invoice.findOne({ booking: booking._id, status: { $ne: bookcarsTypes.InvoiceStatus.Voided } }).select('_id').lean(),
      ])
      flags.set(booking._id.toString(), { hadPayments: !!payment, hadInvoices: !!invoice })
    }

    for (const booking of bookings) {
      applyTrash(booking, sessionUser._id.toString(), reason as string, flags.get(booking._id.toString()))
      if (!(await persistTrash(Booking, booking))) {
        res.status(409).send(`TRASHED: Booking ${booking._id.toString()} is already trashed.`)
        return
      }
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[booking.trashBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Restore Bookings (scorecard #47, D-22.6).
 *
 * Exact reversal of trash (the three fields are cleared, one history
 * row appended). Re-validation before any mutation, in the design's
 * order: (a) car exists + live + bookable (operational status and
 * documents, R8-40) else 409 CAR_TRASHED / CAR_NOT_BOOKABLE /
 * EXPIRED_DOCUMENT_BLOCKS_RESTORE; (b) driver exists
 * + live else 409 CLIENT_TRASHED; (c) driver not Blocked/blacklisted
 * else 409 CLIENT_BLOCKED; (d) availability re-runs against LIVE
 * bookings only else 409 OVERLAP naming the conflicting booking (a
 * stored PAR-10 overlap exception stays valid for the conflicting
 * booking it names — OQ-8; maintenance conflicts are never excepted).
 * Locations are NOT re-validated. The reason is optional (≤1000).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const restoreBookings = async (req: Request, res: Response) => {
  try {
    const body = req.body as { ids?: unknown, reason?: unknown }
    const { ids: idsRaw, reason } = body
    if (!Array.isArray(idsRaw) || idsRaw.length === 0
      || idsRaw.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      res.status(400).send('Invalid booking ids')
      return
    }
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
      res.status(400).send('RESTORE_REASON: A restore reason must be at most 1000 characters.')
      return
    }
    const ids = (idsRaw as string[]).map((id) => new mongoose.Types.ObjectId(id))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[booking.restoreBookings] Unauthorized restore attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot restore bookings')
      return
    }
    const isAgencyUser = [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    const sessionAgencyId = agencySupplierId(req)

    const bookings = await Booking.find({ _id: { $in: ids } })
    if (bookings.length !== ids.length) {
      res.status(400).send('RESTORE_NOT_FOUND: One or more bookings were not found.')
      return
    }
    // Staff-situations audit 18 Dec: delete is Owner/Manager only, in
    // the backend too (the UI gate alone let counter staff restore via API).
    for (const supplierId of [...new Set(bookings.map((booking) => booking.supplier.toString()))]) {
      if (!(await canDeleteBookings(req, sessionUser, supplierId))) {
        res.status(403).send(DELETE_BOOKINGS_FORBIDDEN)
        return
      }
    }
    // R10-A03 — the validation + save runs under the per-car
    // lock: two concurrent restores of overlapping trashed
    // bookings for one car re-check under the lock, so exactly
    // one succeeds and the other 409s (the conflict probe in the
    // loop below runs under the lock now).
    const carIds = [...new Set(bookings.map((booking) => booking.car.toString()))]
    await withCarLock(carIds, async () => {
    // Validate everything before mutating anything (H-025).
    for (const booking of bookings) {
      if (isAgencyUser && sessionAgencyId !== booking.supplier?.toString()) {
        logger.error(`[booking.restoreBookings] Unauthorized restore attempt on booking ${booking._id.toString()} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot restore some of the bookings')
        return
      }
      if (!booking.deletedAt) {
        res.status(409).send(`NOT_TRASHED: Booking ${booking._id.toString()} is not trashed.`)
        return
      }
      // Trash 409 fix (24 Dec 2026): a cancelled/completed booking
      // reserves nothing, so restore is an exact reversal - past
      // pickup / car / client / overlap legs below only guard
      // bookings that would go live holding the car. (R6-20 still
      // blocks past-pickup Pending/Void/reserving restores.)
      if (booking.status === bookcarsTypes.BookingStatus.Cancelled
        || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
        || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
        // Full-process 25 Dec 2026: a legacy Active/ReturnReview row
        // trashed before the trash guard existed restores as exact
        // reversal too — the car is physically out/back-unsettled,
        // so past-pickup/car/client/overlap legs must not strand it
        // with no live contract. A real overlap created meanwhile
        // surfaces on the restored contract, where staff can see it.
        || isInProgressLifecycle(booking.lifecycle)) {
        continue
      }
      // R6-20 - a reserving trashed booking whose pickup date has
      // passed cannot be restored live: the rental already started.
      if (hasPastPickup(booking.from)) {
        res.status(409).send(`RESTORE_PAST_PICKUP: Booking ${booking._id.toString()} cannot be restored: its pickup date is in the past. Create a new booking instead.`)
        return
      }
      const car = await Car.findById(booking.car).select('_id deletedAt operationalStatus insuranceExpiryDate technicalInspectionExpiryDate vignetteExpiryDate gpsExpiryDate documents').lean()
      if (!car || car.deletedAt) {
        res.status(409).send(`CAR_TRASHED: The car of booking ${booking._id.toString()} is trashed or no longer exists. Restore the car first.`)
        return
      }
      // R8-40 — the restore re-validation had no car-state leg: a
      // booking trashed while its car was InService could return live
      // on a car that cannot go out. Same legs as
      // checkBookingAvailability (R7-12 operational status, R7-27
      // expired documents), refused 409 like the other restore legs.
      if (car.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance) {
        res.status(409).send(`CAR_NOT_BOOKABLE: The car of booking ${booking._id.toString()} is in maintenance and cannot be restored to a live booking.`)
        return
      }
      if (car.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped) {
        res.status(409).send(`CAR_NOT_BOOKABLE: The car of booking ${booking._id.toString()} is stopped and cannot be restored to a live booking.`)
        return
      }
      const expiredDoc = expiredDocumentOf(car, { from: booking.from, to: booking.to })
      if (expiredDoc) {
        res.status(409).send(`EXPIRED_DOCUMENT_BLOCKS_RESTORE: Booking ${booking._id.toString()} cannot be restored: the car has an expired document (${expiredDoc.label}: expired ${expiredDoc.date.toISOString().slice(0, 10)}) and cannot be booked until it is renewed.`)
        return
      }
      const driver = await User.findById(booking.driver).select('_id clientStatus blacklisted deletedAt').lean()
      if (!driver || driver.deletedAt) {
        res.status(409).send(`CLIENT_TRASHED: The client of booking ${booking._id.toString()} is trashed or no longer exists. Restore the client first.`)
        return
      }
      if (driver.clientStatus === bookcarsTypes.ClientStatus.Blocked || driver.blacklisted === true) {
        res.status(409).send(`CLIENT_BLOCKED: The client of booking ${booking._id.toString()} is blocked and cannot be restored to a live booking.`)
        return
      }
      const conflict = await findBookingConflictForRestore(booking)
      if (conflict.maintenance) {
        res.status(409).send(`OVERLAP: Booking ${booking._id.toString()} conflicts with scheduled maintenance for the car in the selected dates.`)
        return
      }
      // F7 / W3 M-4 — an overdue schedule blocks a restore exactly
      // like it blocks a fresh booking; the message names the schedule.
      if (conflict.overdueSchedule) {
        res.status(409).send(`OVERDUE_MAINTENANCE: Booking ${booking._id.toString()} cannot be restored: the car has an overdue maintenance schedule (${conflict.overdueSchedule.title}: ${conflict.overdueSchedule.trigger}).`)
        return
      }
      if (conflict.conflictingBookingId) {
        // OQ-8: a stored PAR-10 overlap exception stays valid for the
        // conflicting booking it names.
        const exceptedId = booking.overlapException?.reason
          ? booking.overlapException?.conflictingBooking?.toString()
          : undefined
        if (exceptedId !== conflict.conflictingBookingId) {
          res.status(409).send(conflict.conflictingBooking
            ? `OVERLAP: Booking ${booking.reference || booking._id.toString()} conflicts with booking ${conflict.conflictingBooking.reference} from ${new Date(conflict.conflictingBooking.from).toISOString()} to ${new Date(conflict.conflictingBooking.to).toISOString()} for the selected dates.`
            : `OVERLAP: Booking ${booking._id.toString()} conflicts with booking ${conflict.conflictingBookingId} for the selected dates.`)
          return
        }
      }
    }

    // R8-14 — pairwise intra-batch overlap: the per-booking loop
    // above probes only LIVE bookings, so two trashed bookings for the
    // same car with overlapping windows are invisible to each other.
    // Same car + strict `from < to` overlap + same `reservesCar`
    // filter as saveBookingsWithAvailability's loop; the whole request
    // refuses on a clash. A stored PAR-10 exception naming the sibling
    // stays valid for that pair (OQ-8).
    const restoreNow = new Date()
    for (let firstIndex = 0; firstIndex < bookings.length; firstIndex += 1) {
      const first = bookings[firstIndex]
      for (let secondIndex = firstIndex + 1; secondIndex < bookings.length; secondIndex += 1) {
        const second = bookings[secondIndex]
        if (first.car.toString() !== second.car.toString()
          || !reservesCar(first, restoreNow) || !reservesCar(second, restoreNow)
          || !overlaps(first, second)) {
          continue
        }
        const firstExcepted = first.overlapException?.reason
          ? first.overlapException?.conflictingBooking?.toString() === second._id.toString()
          : false
        const secondExcepted = second.overlapException?.reason
          ? second.overlapException?.conflictingBooking?.toString() === first._id.toString()
          : false
        if (firstExcepted || secondExcepted) {
          continue
        }
        res.status(409).send(`OVERLAP: Booking ${first._id.toString()} conflicts with booking ${second._id.toString()} for the selected dates.`)
        return
      }
    }

    for (const booking of bookings) {
      applyRestore(booking, sessionUser._id.toString(), typeof reason === 'string' ? reason : undefined)
      if (!(await persistRestore(Booking, booking))) {
        res.status(409).send(`NOT_TRASHED: Booking ${booking._id.toString()} is not trashed.`)
        return
      }
    }
    res.sendStatus(200)
    })
  } catch (err) {
    logger.error(`[booking.restoreBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Get Trashed Bookings (scorecard #47, §5.2/§5.3).
 *
 * The trash view's read path is a separate dedicated endpoint — live
 * endpoints can never return trashed rows. Same response shape as
 * `getBookings` (aggregate-style `{ resultData, pageInfo }`), same
 * keyword behaviour (reference, driver name, car name), sorted by
 * trashed-at descending. Rows carry the trash scalars (`deletedAt` /
 * `deletedBy` / `deleteReason`) and the trashed-by name, never the
 * history (§3).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getTrashedBookings = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetBookingsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R-1 (same as getBookings): bad page/size fails fast with a
    // specific 400 instead of a Mongoose throw in the catch.
    if (!Number.isInteger(page) || !Number.isInteger(size) || page < 1 || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    // R21: same malformed-body guard as getBookings.
    if (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !helper.isValidObjectId(id))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_SUPPLIERS')
      return
    }
    if (body.filter?.keyword !== undefined && typeof body.filter.keyword !== 'string') {
      sendApiError(req, res, 400, 'INVALID_BOOKING_KEYWORD')
      return
    }
    let suppliers = body.suppliers.map((id) => new mongoose.Types.ObjectId(id))
    let keyword = (body.filter && body.filter.keyword) || ''

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser) {
      logger.error(`[booking.getTrashedBookings] Unauthorized attempt to get trashed bookings by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }

    const filter: mongoose.QueryFilter<env.Booking> = {
      supplier: { $in: suppliers },
      expireAt: null,
      deletedAt: { $ne: null },
    }
    if (keyword) {
      const isObjectId = helper.isValidObjectId(keyword)
      if (isObjectId) {
        filter._id = new mongoose.Types.ObjectId(keyword)
      } else {
        keyword = escapeStringRegexp(keyword)
        const rx = new RegExp(keyword, 'i')
        const [drivers, cars] = await Promise.all([
          User.find({ fullName: rx }).select('_id').lean(),
          Car.find({ name: rx }).select('_id').lean(),
        ])
        filter.$or = [
          { reference: rx },
          { driver: { $in: drivers.map((d) => d._id) } },
          { car: { $in: cars.map((c) => c._id) } },
        ]
      }
    }

    const totalRecords = await Booking.countDocuments(filter)
    const rows = await Booking.find(filter)
      .populate<{ supplier: env.UserInfo }>('supplier', '_id fullName avatar')
      .populate<{ car: env.CarInfo }>('car', '_id name')
      .populate<{ driver: env.UserInfo }>('driver', '_id fullName avatar')
      .populate<{ deletedBy: env.UserInfo }>('deletedBy', '_id fullName')
      .sort({ deletedAt: -1, _id: 1 })
      .skip((page - 1) * size)
      .limit(size)
      .lean()

    const resultData = rows.map((row) => {
      const r = row as unknown as Record<string, unknown>
      // Lists never carry the history (§3) — but the trash view's
      // money-warning flags come from its LAST row, flattened here so
      // the table can show them without the history itself.
      const history = (r.trashHistory as Array<{ hadPayments?: boolean, hadInvoices?: boolean }> | undefined) || []
      const last = history[history.length - 1]
      r.hadPayments = last?.hadPayments ?? false
      r.hadInvoices = last?.hadInvoices ?? false
      delete r.trashHistory
      delete r.signingNonce
      if (r.onlineSignature) {
        r.onlineSignature = publicOnlineSignature(r.onlineSignature as { signedAt?: Date })
      }
      const deletedBy = r.deletedBy as { _id?: unknown, fullName?: string } | null | undefined
      r.deletedByName = deletedBy?.fullName || ''
      r.deletedBy = deletedBy?._id || null
      return r
    })

    res.json([{ resultData, pageInfo: [{ totalRecords }] }])
  } catch (err) {
    logger.error(`[booking.getTrashedBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Booking trash-warning figures (§5.7).
 *
 * Live counts behind the trash confirm dialog, from the same sources
 * the Payments/Invoices pages use: posted payments + MAD collected,
 * invoices (issued count among them), pending charges. The warning
 * flags are also stored on the trashHistory row at trash time (§2.5).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getBookingTrashWarning = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const booking = await Booking.findById(id).select('_id supplier deletedAt').lean()
    if (!booking) {
      res.sendStatus(204)
      return
    }
    const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User
      || (isAgencyUser && agencySupplierId(req) !== booking.supplier?.toString())) {
      logger.error(`[booking.getBookingTrashWarning] Forbidden access to booking ${id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: Access denied')
      return
    }

    const [payments, invoices, charges, anyPayment, anyInvoice, anyCharge, quote, snapshot, inspection, settlement, credit, media, rating, returnAlert] = await Promise.all([
      RentalPayment.find({ booking: booking._id, status: bookcarsTypes.RentalPaymentStatus.Posted }).select('amount direction').lean(),
      Invoice.find({ booking: booking._id, status: { $ne: bookcarsTypes.InvoiceStatus.Voided } }).select('status').lean(),
      ContractCharge.find({ booking: booking._id, status: bookcarsTypes.ApprovalDecision.Pending }).select('_id').lean(),
      // Trash 409 fix: purge blocks on ANY linked record (incl.
      // reversed payments, void invoices, decided charges, quotes,
      // snapshots, inspections, settlements) - surface exactly
      // those blockers so the dialog never confirms into a 409.
      RentalPayment.findOne({ booking: booking._id }).select('_id').lean(),
      Invoice.findOne({ booking: booking._id }).select('_id').lean(),
      ContractCharge.findOne({ booking: booking._id }).select('_id').lean(),
      Quote.findOne({ booking: booking._id }).select('_id').lean(),
      ContractSnapshot.findOne({ booking: booking._id }).select('_id').lean(),
      ContractInspection.findOne({ booking: booking._id }).select('_id').lean(),
      AgentSettlement.findOne({ bookingRefs: booking._id }).select('_id').lean(),
      ClientCredit.findOne({ $or: [{ sourceBooking: booking._id }, { appliedBooking: booking._id }] }).select('_id').lean(),
      InspectionMediaUpload.findOne({ booking: booking._id }).select('_id').lean(),
      Rating.findOne({ booking: booking._id }).select('_id').lean(),
      ReturnAlert.findOne({ booking: booking._id }).select('_id').lean(),
    ])
    const collected = payments.reduce((sum, p) => sum + (p.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -Number(p.amount || 0) : Number(p.amount || 0)), 0)
    const warning: bookcarsTypes.TrashWarning = {
      paymentsCount: payments.length,
      paymentsCollected: Number(collected.toFixed(2)),
      invoicesCount: invoices.length,
      invoicesIssuedCount: invoices.filter((i) => i.status === bookcarsTypes.InvoiceStatus.Issued).length,
      pendingChargesCount: charges.length,
      purgeBlockers: [
        ...(anyPayment ? ['RENTAL_PAYMENT'] : []),
        ...(anyInvoice ? ['INVOICE'] : []),
        ...(anyCharge ? ['CONTRACT_CHARGE'] : []),
        ...(quote ? ['QUOTE'] : []),
        ...(snapshot ? ['CONTRACT_SNAPSHOT'] : []),
        ...(inspection ? ['CONTRACT_INSPECTION'] : []),
        ...(settlement ? ['AGENT_SETTLEMENT'] : []),
        ...(credit ? ['CLIENT_CREDIT'] : []),
        ...(media ? ['INSPECTION_MEDIA_UPLOAD'] : []),
        ...(rating ? ['RATING'] : []),
        ...(returnAlert ? ['RETURN_ALERT'] : []),
      ],
    }
    res.json(warning)
  } catch (err) {
    logger.error(`[booking.getBookingTrashWarning] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * User rulings 18 Dec 2026 — situation-action role gate. Breakdown,
 * damage recording and the no-show call are Owner/Manager actions
 * (counter staff confirm reservations only, even though the counter
 * holds ManageBookings); settling held money also allows the
 * Accountant. Platform admins bypass, as in the settle handlers.
 */
export const situationActionAllowed = (
  role: bookcarsTypes.AgencyRole | undefined,
  kind: 'act' | 'settle',
  isPlatformAdmin = false,
): boolean => isPlatformAdmin
  || role === bookcarsTypes.AgencyRole.Owner
  || role === bookcarsTypes.AgencyRole.Manager
  || (kind === 'settle' && role === bookcarsTypes.AgencyRole.Accountant)

const situationRole = (req: Request, sessionUser: env.User): bookcarsTypes.AgencyRole | undefined =>
  req.agency?.role || (sessionUser.type === bookcarsTypes.UserType.Supplier ? bookcarsTypes.AgencyRole.Owner : undefined)

/**
 * User rulings 18 Dec 2026 — breakdown + no-show staff workflow.
 *
 * Breakdown: close the first reservation (lifecycle Completed, payment
 * status and money untouched — held until the damage is arranged/
 * settled, never auto-cancelled/refunded), set the car damaged/
 * unavailable (operationalStatus maintenance), and optionally start a
 * linked second reservation for the same client if they continue.
 * Both bookings carry the link + settlementStatus 'held' history.
 */
const breakdownBookingLocked = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
    const booking = await Booking.findById(id)
    if (!booking) {
 res.sendStatus(404); return
}
    const scope = await authorizeStaffBooking(req, booking, 'close bookings for breakdown')
    if (!scope.ok) {
 res.status(scope.status).send(scope.message); return
}
    if (!situationActionAllowed(situationRole(req, scope.sessionUser), 'act', scope.sessionUser.type === bookcarsTypes.UserType.Admin)) {
      res.status(403).send('Only an agency Owner or Manager can close a booking for breakdown')
      return
    }
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return
}
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('BREAKDOWN_INVALID_STATE: A cancelled or temporary booking cannot be closed for breakdown.')
      return
    }
    const lifecycle = booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft
    // ReturnReview is excluded: the car is already back, so closing as
    // breakdown would bypass the return settlement/charges flow.
    if (![bookcarsTypes.ContractLifecycle.Confirmed, bookcarsTypes.ContractLifecycle.Active].includes(lifecycle)) {
      res.status(409).send('BREAKDOWN_INVALID_STATE: Only a confirmed or active rental can be closed for breakdown.')
      return
    }
    if (booking.breakdown?.closedAt) {
 res.status(409).send('BREAKDOWN_ALREADY_CLOSED: This booking was already closed for breakdown.'); return
}
    const body = (req.body || {}) as { reason?: unknown, confirmMidnightTimes?: unknown, eligibilityOverride?: { reason?: unknown }, replacement?: { car?: unknown, from?: unknown, to?: unknown, pickupLocation?: unknown, dropOffLocation?: unknown } }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : undefined
    let replacement: env.Booking | undefined
    if (body.replacement) {
      const r = body.replacement
      const carId = typeof r.car === 'string' ? r.car : ''
      const pickupLocationId = typeof r.pickupLocation === 'string' ? r.pickupLocation : booking.pickupLocation.toString()
      const dropOffLocationId = typeof r.dropOffLocation === 'string' ? r.dropOffLocation : booking.dropOffLocation.toString()
      const fromDate = new Date(r.from as string)
      const toDate = new Date(r.to as string)
      if (!mongoose.isValidObjectId(carId) || !mongoose.isValidObjectId(pickupLocationId) || !mongoose.isValidObjectId(dropOffLocationId)
        || Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
        res.status(400).send('BREAKDOWN_REPLACEMENT_INVALID: Replacement needs a car and valid from/to dates.')
        return
      }
      const vehicle = await Car.findOne({ _id: carId, supplier: booking.supplier, deletedAt: null }).lean()
      const locationIds = (vehicle?.locations || []).map((l: mongoose.Types.ObjectId | string) => l.toString())
      if (!vehicle || !locationIds.includes(pickupLocationId) || !locationIds.includes(dropOffLocationId)) {
        res.status(400).send('Vehicle and locations must belong to the booking agency')
        return
      }
      if (vehicle.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance || vehicle.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped) {
        res.status(403).send('CAR_NOT_BOOKABLE: The replacement car is not bookable.')
        return
      }
      // The broken car cannot be its own replacement: it is about to be
      // set damaged/unavailable, so the client would be re-rented the
      // car that just broke down.
      if (carId === booking.car.toString()) {
        res.status(400).send('BREAKDOWN_REPLACEMENT_INVALID: The replacement cannot be the broken-down car itself.')
        return
      }
      // Opfix27 A - the replacement is a new booking: a midnight
      // placeholder endpoint (often inherited from the broken
      // contract's return) needs the explicit confirmation.
      const replacementMidnightError = unconfirmedMidnightError({
        from: fromDate, to: toDate, confirmed: body.confirmMidnightTimes === true,
      })
      if (replacementMidnightError) {
        res.status(400).send(replacementMidnightError)
        return
      }
      if (fromDate.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
        res.status(400).send('BREAKDOWN_REPLACEMENT_INVALID: Replacement start cannot be in the past.')
        return
      }
      // Hardening 19 Dec: the replacement car may carry a higher
      // minimum age than the broken car. Same rule as create/confirm:
      // uncovered warnings need a recorded Owner/Manager override
      // (the actor here is already Owner/Manager).
      const replacementDriver = await User.findById(booking.driver).select('birthDate licenseExpiry').lean()
      const replacementWarnings = uncoveredEligibilityWarnings(
        eligibilityWarnings(replacementDriver as { birthDate?: Date, licenseExpiry?: Date }, (vehicle as { minimumAge?: number }).minimumAge, toDate, fromDate),
        booking.eligibilityOverride?.reasons,
      )
      const replacementOverrideReason = typeof body.eligibilityOverride?.reason === 'string' ? body.eligibilityOverride.reason.trim() : ''
      if (replacementWarnings.length > 0 && replacementOverrideReason.length < 3) {
        res.status(409).send(`ELIGIBILITY_WARNING: ${replacementWarnings.join('; ')}. Allow it with eligibilityOverride.reason (recorded who/when) to start the replacement rental.`)
        return
      }
      const supplierForPricing = await User.findById(booking.supplier).select('priceChangeRate').lean()
      // R3 B6 — replacement actor is Owner/Manager; the recorded
      // breakdown reason doubles as the caution-override reason.
      const replacementDeposit = resolveDepositAmount(
        Number((Number(vehicle.deposit || 0) * (1 + (supplierForPricing?.priceChangeRate || 0) / 100)).toFixed(2)),
        { role: bookcarsTypes.AgencyRole.Manager, reason, by: scope.sessionUser._id.toString(), franchiseAmount: (vehicle as { franchiseAmount?: number }).franchiseAmount },
      )
      const price = Number(Number(bookcarsHelper.calculateTotalPrice(
        vehicle as unknown as bookcarsTypes.Car, fromDate, toDate, supplierForPricing?.priceChangeRate || 0,
        { cancellation: booking.cancellation, amendments: booking.amendments, theftProtection: booking.theftProtection, collisionDamageWaiver: booking.collisionDamageWaiver, fullInsurance: booking.fullInsurance, additionalDriver: booking.additionalDriver },
      ) || 0).toFixed(2))
      if (!Number.isFinite(price) || price <= 0) {
        res.status(400).send('BREAKDOWN_REPLACEMENT_INVALID: Replacement could not be priced; check the replacement car prices.')
        return
      }
      replacement = new Booking({
        status: bookcarsTypes.BookingStatus.Pending,
        // Full-SAAS 2026-12-24 (Track B): replacement is born
        // Confirmed so it reserves the car immediately — a Draft
        // replacement could be sold underneath at the roadside.
        lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
        paymentDueBy: defaultPaymentDueBy(fromDate),
        channel: booking.channel,
        // No depositMethod copy: no deposit has been collected on the
        // replacement yet, so stamping the old method would falsify
        // the deposit history. It is stamped when actually collected.
        insurance: insuranceSnapshot(vehicle as never, booking),
        price,
        originalPrice: price,
        cancellation: !!booking.cancellation,
        amendments: !!booking.amendments,
        theftProtection: !!booking.theftProtection,
        collisionDamageWaiver: !!booking.collisionDamageWaiver,
        fullInsurance: !!booking.fullInsurance,
        additionalDriver: !!booking.additionalDriver,
        // Full-process 25 Dec 2026: the option (and its price) carried
        // over but the additional driver's details did not — the
        // replacement contract showed a paid additional driver with
        // nobody named. Carry the same driver row.
        _additionalDriver: booking._additionalDriver,
        supplier: booking.supplier,
        car: carId,
        driver: booking.driver,
        pickupLocation: pickupLocationId,
        dropOffLocation: dropOffLocationId,
        from: fromDate,
        to: toDate,
        breakdown: { previousBooking: booking._id, settlementStatus: 'held', reason },
        eligibilityOverride: replacementWarnings.length > 0
          ? { reasons: replacementWarnings, reason: replacementOverrideReason.slice(0, 1000), by: scope.sessionUser._id.toString(), at: new Date() }
          : booking.eligibilityOverride,
        depositOverride: replacementDeposit.override,
        // Hardening 19 Dec: replacement carries a financial snapshot
        // like a staff create, so its deposit/total are contract
        // figures, not re-derived from the car on every read/amend.
        financialSnapshot: {
          version: 1,
          baseCurrency: env.BASE_CURRENCY,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
          rentalTotal: price,
          oneWayFee: 0,
          depositAmount: replacementDeposit.amount,
          amountDueNow: 0,
          amountDueNowInPaymentCurrency: 0,
          quotedAt: new Date(),
          fxRate: 1,
          fxSource: 'identity',
          fxAt: new Date(),
        },
      })
      await withCarLock([carId], async () => {
        await checkBookingAvailability(replacement as env.Booking, [(replacement as env.Booking)._id], { includePendingBookings: true, bookingConflictsOnly: true })
        await saveBookingWithAvailability(replacement as env.Booking, { skipCarLock: true })
      })
      await ensureDraftInvoice(replacement as env.Booking)
    }
    // Close the first reservation: history + money held, no cancel/refund.
    // Hardening 19 Dec: if closing fails after the replacement was
    // saved, remove the orphan replacement instead of leaving a
    // second live rental holding a car for a breakdown that never
    // closed (a retry would create another).
    let closedSaved = false
    try {
      booking.lifecycle = bookcarsTypes.ContractLifecycle.Completed
      booking.breakdown = {
        closedAt: new Date(),
        closedBy: new mongoose.Types.ObjectId(scope.sessionUser._id.toString()),
        reason,
        replacementBooking: replacement?._id,
        settlementStatus: 'held',
      }
      await booking.save()
      closedSaved = true
      // Car damaged/unavailable until staff return it to service.
      await Car.updateOne({ _id: booking.car }, { $set: { operationalStatus: bookcarsTypes.CarOperationalStatus.Maintenance, available: false } })
    } catch (closeErr) {
      if (replacement && !closedSaved) {
        await Booking.deleteOne({ _id: replacement._id }).catch(() => undefined)
      }
      throw closeErr
    }
    // Full-SAAS 2026-12-24 (Track B, reversible default — Electri
    // ruling flagged): carry the held deposit to the replacement so
    // the client is never asked for a second deposit at the roadside.
    // Debit leg on the original + credit leg on the replacement, both
    // method Other (no drawer/bank movement — the cash never moved).
    // Carry is capped at the replacement deposit; any excess stays
    // held on the original for settlement, any shortfall is the
    // replacement's normal depositDue. Unused prepaid rent becomes
    // client credit (pro-rata elapsed share), never silently kept.
    if (replacement) {
      try {
        const RentalPayment = (await import('../models/RentalPayment')).default
        const legs = await RentalPayment.find({
          booking: booking._id,
          status: bookcarsTypes.RentalPaymentStatus.Posted,
          purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Deposit, bookcarsTypes.RentalPaymentPurpose.Rent, null] },
        }).select('amount direction purpose').lean()
        const signed = (purpose: string | null) => legs
          .filter((l) => (l.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === purpose)
          .reduce((sum, l) => sum + (l.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -1 : 1) * Number(l.amount || 0), 0)
        const heldDeposit = Math.max(0, Math.round(signed(bookcarsTypes.RentalPaymentPurpose.Deposit) * 100) / 100)
        const replacementDeposit = Number(replacement.financialSnapshot?.depositAmount || 0)
        const carry = Math.min(heldDeposit, replacementDeposit)
        const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
        if (carry > 0) {
          // Autopilot 2026-12-25: the two legs are idempotency-keyed, so
          // one retry of the pair is safe and closes the partial-carry
          // window (debit posted, credit failed) in most transient cases.
          const postCarryPair = async () => {
            await postRentalPayment({
              bookingId: booking._id, supplierId: booking.supplier, date: new Date(), amount: carry, currency,
              method: bookcarsTypes.RentalPaymentMethod.Other, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
              source: bookcarsTypes.RentalPaymentSource.Adjustment,
              direction: bookcarsTypes.RentalPaymentDirection.Debit,
              idempotencyKey: `breakdown-carry-out-${booking._id.toString()}-${replacement._id.toString()}`,
              actorId: scope.sessionUser._id, note: 'Breakdown: deposit carried to replacement contract (no cash movement)',
            })
            await postRentalPayment({
              bookingId: replacement._id, supplierId: booking.supplier, date: new Date(), amount: carry, currency,
              method: bookcarsTypes.RentalPaymentMethod.Other, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
              source: bookcarsTypes.RentalPaymentSource.Adjustment,
              direction: bookcarsTypes.RentalPaymentDirection.Credit,
              idempotencyKey: `breakdown-carry-in-${booking._id.toString()}-${replacement._id.toString()}`,
              actorId: scope.sessionUser._id, note: 'Breakdown: deposit carried from original contract (no second deposit)',
            })
          }
          try {
 await postCarryPair()
} catch {
 await postCarryPair()
}
          // Stamp the method only when the carry covers the whole
          // replacement deposit; a partial carry still owes a shortfall
          // whose method is not known yet.
          if (carry >= replacementDeposit) {
            replacement.depositMethod = booking.depositMethod
          }
        }
        const paidRent = Math.max(0, signed(bookcarsTypes.RentalPaymentPurpose.Rent))
        const rentalTotal = Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)
        const totalMs = Math.max(1, new Date(booking.to).getTime() - new Date(booking.from).getTime())
        const elapsedShare = Math.min(1, Math.max(0, (Date.now() - new Date(booking.from).getTime()) / totalMs))
        const unusedRent = Math.max(0, Math.round((paidRent - rentalTotal * elapsedShare) * 100) / 100)
        if (unusedRent > 0) {
          const ClientCredit = (await import('../models/ClientCredit')).default
          await ClientCredit.updateOne(
            { idempotencyKey: `breakdown-rent-credit-${booking._id.toString()}-${replacement._id.toString()}` },
            {
              $setOnInsert: {
                supplier: booking.supplier, client: booking.driver, kind: 'grant', amount: unusedRent, currency,
                sourceBooking: booking._id, appliedBooking: replacement._id,
                reason: 'Breakdown: unused prepaid rent (pro-rata) as client credit',
                recordedBy: scope.sessionUser._id,
                idempotencyKey: `breakdown-rent-credit-${booking._id.toString()}-${replacement._id.toString()}`,
              },
            },
            { upsert: true },
          )
        }
        const carryRecord = { carryOverDeposit: carry, carryOverRentCredit: unusedRent, carryOverMethod: booking.depositMethod || 'other' }
        booking.breakdown = { ...booking.breakdown, ...carryRecord }
        replacement.breakdown = { ...replacement.breakdown, ...carryRecord }
        await booking.save()
        await replacement.save()
      } catch (carryErr) {
        // Carry failure must not strand the client: replacement stands,
        // held money stays on the original, error is loud in logs and
        // the settle flow remains available. Autopilot 2026-12-25: also
        // flag it on both contracts so the operator sees it on screen,
        // not only in server logs.
        logger.error('[booking.breakdownBooking] deposit carry-over failed', carryErr)
        try {
          booking.breakdown = { ...booking.breakdown, carryError: true, settlementStatus: 'held' }
          replacement.breakdown = { ...replacement.breakdown, carryError: true, settlementStatus: 'held' }
          await booking.save()
          await replacement.save()
        } catch { /* flagging is best-effort; logs already carry it */ }
      }
    }
    res.json({ booking, replacement: replacement || null })
  } catch (err) {
    if (err instanceof BookingConflictError) {
 res.status(409).send(err.message); return
}
    logger.error(`[booking.breakdownBooking] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// Serialise breakdown per booking: two concurrent calls must not both
// pass the already-closed check and create two replacement rentals.
export const breakdownBooking = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
  await withBookingLock(id, () => breakdownBookingLocked(req, res))
}

/** Mark held breakdown money arranged/settled (Owner/Manager/Accountant). */
const settleBreakdownLocked = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
    const booking = await Booking.findById(id)
    if (!booking) {
 res.sendStatus(404); return
}
    const scope = await authorizeStaffBooking(req, booking, 'settle breakdown money')
    if (!scope.ok) {
 res.status(scope.status).send(scope.message); return
}
    if (!situationActionAllowed(situationRole(req, scope.sessionUser), 'settle', scope.sessionUser.type === bookcarsTypes.UserType.Admin)) {
      res.status(403).send('Only an agency Owner, Manager or Accountant can settle breakdown money')
      return
    }
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return
}
    if (!booking.breakdown?.closedAt && !booking.breakdown?.previousBooking) {
      res.status(409).send('BREAKDOWN_NOT_HELD: This booking has no breakdown money held.')
      return
    }
    if (booking.breakdown?.settlementStatus === 'settled') {
      res.status(409).send('BREAKDOWN_ALREADY_SETTLED: This breakdown money was already settled; the settled record is kept as history.')
      return
    }
    booking.breakdown = { ...booking.breakdown, settlementStatus: 'settled', settledAt: new Date(), settledBy: new mongoose.Types.ObjectId(scope.sessionUser._id.toString()) }
    await booking.save()
    // Settle the linked side too: original and replacement carry the
    // same held money, so settling one must not leave the other held
    // (double-counted held money / a second settle later).
    const linkedId = booking.breakdown?.replacementBooking || booking.breakdown?.previousBooking
    if (linkedId) {
      await Booking.updateOne(
        { _id: linkedId, 'breakdown.settlementStatus': 'held' },
        { $set: { 'breakdown.settlementStatus': 'settled', 'breakdown.settledAt': booking.breakdown.settledAt, 'breakdown.settledBy': booking.breakdown.settledBy } },
      )
    }
    res.json(booking)
  } catch (err) {
    logger.error(`[booking.settleBreakdown] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * No-show staff call (user ruling 18 Dec 2026): staff call the client
 * at pickup time. wontShow cancels now; noAnswer records the call and
 * the cancel-after time (pickup + 2h) — cancelling immediately if that
 * time already passed; coming keeps the reservation. History kept.
 */
const noShowCallLocked = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const outcome = (req.body || {}).outcome as string
    if (!mongoose.isValidObjectId(id) || !['wontShow', 'noAnswer', 'coming'].includes(outcome)) {
      res.status(400).send('Invalid booking or call outcome (wontShow, noAnswer, coming)')
      return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
 res.sendStatus(404); return
}
    const scope = await authorizeStaffBooking(req, booking, 'record no-show calls')
    if (!scope.ok) {
 res.status(scope.status).send(scope.message); return
}
    if (!situationActionAllowed(situationRole(req, scope.sessionUser), 'act', scope.sessionUser.type === bookcarsTypes.UserType.Admin)) {
      res.status(403).send('Only an agency Owner or Manager can record no-show calls')
      return
    }
    if (booking.deletedAt || booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('This booking is already closed.')
      return
    }
    // Same state guard as markNoShow: a collected (Active) or finished
    // rental can never be no-showed through the call workflow either.
    const lifecycle = booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft
    if (![bookcarsTypes.ContractLifecycle.Draft, bookcarsTypes.ContractLifecycle.Confirmed].includes(lifecycle)) {
      res.status(409).send('NO_SHOW_INVALID_STATE: Only a booking that has not been handed over can be marked as a no-show. The car has already been collected or the contract has moved on; settle it through the return flow instead.')
      return
    }
    // Before pickup, "will not show" is a cancellation under the
    // cancellation policy (free until 24h before), not a no-show with
    // first-day cap + deposit remainder refund.
    if (outcome !== 'coming' && Date.now() < new Date(booking.from).getTime()) {
      res.status(409).send('NO_SHOW_TOO_EARLY: The pickup time has not arrived. If the client will not come, cancel the reservation under the cancellation policy instead of recording a no-show.')
      return
    }
    const cancelAfter = new Date(new Date(booking.from).getTime() + 2 * 60 * 60 * 1000)
    booking.noShowWorkflow = {
      callOutcome: outcome as 'wontShow' | 'noAnswer' | 'coming',
      calledAt: new Date(),
      calledBy: new mongoose.Types.ObjectId(scope.sessionUser._id.toString()),
      cancelAfter,
    }
    const shouldCancel = outcome === 'wontShow' || (outcome === 'noAnswer' && Date.now() >= cancelAfter.getTime())
    if (shouldCancel) {
      // Refund-decision gate BEFORE persisting the call outcome: a
      // refused call must not leave a wontShow record behind that a
      // later mark-no-show could ride on.
      const receivable = await getContractReceivable(booking)
      if ((receivable.postedPayments > 0 || receivable.depositPayments > 0)
        && !(await canDecideRefunds(req, scope.sessionUser, booking.supplier.toString()))) {
        res.status(403).send(DECIDE_REFUNDS_FORBIDDEN)
        return
      }
    }
    await booking.save()
    if (shouldCancel) {
      await applyNoShow(booking, scope.sessionUser._id.toString(),
        outcome === 'wontShow' ? 'No-show: staff called the client, who said they will not show.' : 'No-show: staff called the client, no answer, waited 2 hours after pickup.')
      try {
 await notifyDriver(booking)
} catch (err) {
 logger.error('[booking.noShowCall] notify failed', err)
}
    }
    res.json(booking)
  } catch (err) {
    if (err instanceof Error && (err.message.startsWith('NO_SHOW_NO_CASH_SESSION') || err.message.startsWith('NO_SHOW_APPROVAL_'))) {
      res.status(409).send(err.message); return
    }
    logger.error(`[booking.noShowCall] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// Serialise the call workflow per booking (double-tap / two staff).
export const noShowCall = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
  await withBookingLock(id, () => noShowCallLocked(req, res))
}

// No-show queue helpers (22 Dec 2026): pure so the phase/role rules
// are unit-tested without a DB. The queue carries driver phone
// numbers: mechanic/read-only roles hold ReadBookings but have no
// pickup-call job, so they are refused here and not offered the
// button in the admin UI.
export const noShowQueueRoleAllowed = (role?: bookcarsTypes.AgencyRole | string): boolean =>
  role !== bookcarsTypes.AgencyRole.Mechanic && role !== bookcarsTypes.AgencyRole.ReadOnly

export type NoShowQueuePhase = 'call-now' | 'waiting' | 'cancel-now' | 'coming'

// Queue eligibility (22 Dec 2026): a booking whose car is already
// out must NEVER appear as "pickup passed, car not collected" —
// even if its lifecycle/status fields are stale or inconsistent
// (user screenshot: car handed over, next action Return, yet the
// queue heading claimed the opposite). Lifecycle draft/confirmed is
// necessary but not sufficient: a recorded handover/return
// inspection, an early return, a closed breakdown or a recorded
// deposit settlement each prove the pickup already happened, so any
// one of them excludes the row regardless of the other fields.
// Pure + exported so the matrix is unit-tested without a DB.
export interface NoShowQueueCandidate {
  status?: string
  lifecycle?: string
  deletedAt?: Date | string | null
  earlyReturn?: { returnedAt?: Date | string | null } | null
  breakdown?: { closedAt?: Date | string | null } | null
  depositSettlement?: { recordedAt?: Date | string | null } | null
  closeWithBalance?: { recordedAt?: Date | string | null } | null
}

export const noShowQueueEligible = (
  booking: NoShowQueueCandidate,
  hasHandoverOrReturnInspection = false,
): boolean => {
  if (hasHandoverOrReturnInspection) {
    return false
  }
  if (booking.deletedAt) {
    return false
  }
  if (booking.status === bookcarsTypes.BookingStatus.Void
    || booking.status === bookcarsTypes.BookingStatus.Cancelled) {
    return false
  }
  // Active = car out, returnReview/completed/cancelled = closed:
  // only a not-yet-handed-over draft/confirmed booking can no-show.
  if (booking.lifecycle !== bookcarsTypes.ContractLifecycle.Draft
    && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Confirmed) {
    return false
  }
  if (booking.earlyReturn?.returnedAt
    || booking.breakdown?.closedAt
    || booking.depositSettlement?.recordedAt
    || booking.closeWithBalance?.recordedAt) {
    return false
  }
  return true
}

export const noShowQueuePhase = (
  from: Date | string,
  workflow: { callOutcome?: string, calledAt?: Date | string } | undefined,
  now: number,
): { cancelAfter: Date, phase: NoShowQueuePhase } => {
  const pickupAt = new Date(from).getTime()
  const cancelAfter = new Date(pickupAt + 2 * 60 * 60 * 1000)
  // 'coming' only holds inside the pickup+2h window and only when
  // recorded at/after pickup: a client who said coming and still
  // has not arrived by pickup+2h is cancel-now, not coming forever.
  const comingValid = workflow?.callOutcome === 'coming'
    && !!workflow?.calledAt
    && new Date(workflow.calledAt).getTime() >= pickupAt
    && now < cancelAfter.getTime()
  const phase: NoShowQueuePhase = comingValid ? 'coming'
    : now >= cancelAfter.getTime() ? 'cancel-now'
      : workflow?.callOutcome === 'noAnswer' ? 'waiting' : 'call-now'
  return { cancelAfter, phase }
}

/** Staff alert queue: pickups passed, car not collected, not cancelled. */
export const getNoShowQueue = async (req: Request, res: Response) => {
  try {
    const sessionUser = req.user?._id ? await User.findById(req.user._id) : null
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      res.status(403).send('Forbidden: You cannot get booking information'); return
    }
    // The queue carries driver phone numbers: mechanic/read-only roles
    // hold ReadBookings but have no pickup-call job.
    if (!noShowQueueRoleAllowed(req.agency?.role)) {
      res.status(403).send('Forbidden: The pickup call queue is for staff who handle reservations'); return
    }
    const filter: mongoose.QueryFilter<env.Booking> = {
      status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
      lifecycle: { $in: [bookcarsTypes.ContractLifecycle.Draft, bookcarsTypes.ContractLifecycle.Confirmed] },
      // Car-already-out proofs exclude the row at query level too
      // (stale lifecycle must not resurrect a handed-over booking);
      // noShowQueueEligible re-checks every row after the fetch.
      $nor: [
        { 'earlyReturn.returnedAt': { $exists: true, $ne: null } },
        { 'breakdown.closedAt': { $exists: true, $ne: null } },
        { 'depositSettlement.recordedAt': { $exists: true, $ne: null } },
        { 'closeWithBalance.recordedAt': { $exists: true, $ne: null } },
      ],
      // 14-day window: ancient never-collected drafts must not bury
      // today's pickups under the 200-row oldest-first limit.
      from: { $lt: new Date(), $gte: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) },
      deletedAt: null,
    }
    // Scope to one agency for every caller: supplier/staff by
    // membership, platform admin by the explicit selector the
    // middleware required (22 Dec 2026: without it the admin got
    // 400 and the queue hung; with it the queue must still be that
    // agency's pickups, not every agency's).
    const queueSupplierId = agencySupplierId(req)
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType) && !queueSupplierId) {
      res.status(403).send('Agency membership is required'); return
    }
    if (queueSupplierId && mongoose.isValidObjectId(queueSupplierId)) {
      filter.supplier = new mongoose.Types.ObjectId(queueSupplierId)
    }
    // maxTimeMS: a slow query must fail as a visible 500 (admin shows
    // it with Retry) instead of hanging past the client timeout.
    const candidates = await Booking.find(filter)
      .populate<{ car: env.CarInfo }>('car', '_id name')
      .populate<{ driver: env.UserInfo }>('driver', '_id fullName phone')
      .sort({ from: 1 }).limit(200).maxTimeMS(10000).lean()
    // A handover (or return) inspection is the ground truth that the
    // car left, whatever lifecycle says: drop those bookings even
    // when every booking field still looks pre-pickup.
    const inspectedIds = candidates.length > 0
      ? await ContractInspection.distinct('booking', {
        booking: { $in: candidates.map((row) => row._id) },
        type: { $in: [bookcarsTypes.InspectionType.Handover, bookcarsTypes.InspectionType.Return] },
      }).maxTimeMS(10000)
      : []
    const inspected = new Set(inspectedIds.map((id) => String(id)))
    const rows = candidates.filter((row) => noShowQueueEligible(row, inspected.has(String(row._id))))
    const now = Date.now()
    res.json(rows.map((row) => {
      const { cancelAfter, phase } = noShowQueuePhase(row.from, row.noShowWorkflow, now)
      const r = row as unknown as Record<string, unknown>
      delete r.signingNonce
      return { booking: row, cancelAfter, phase }
    }))
  } catch (err) {
    logger.error('[booking.getNoShowQueue]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Damage devis (user 18 Dec 2026): owner+mechanic repair quote (devis);
 * client liability = min(devis, franchise cap) for covered damage,
 * full devis when excluded. Deposit stays held until settled/released
 * by Owner/Manager/Accountant. Amounts configurable per car; friend
 * confirmation pending on the real franchise figures.
 */
const recordDamageLocked = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const body = (req.body || {}) as { devisAmount?: unknown, mechanicName?: unknown, excluded?: unknown, note?: unknown }
    const devisAmount = typeof body.devisAmount === 'number' ? body.devisAmount : Number.NaN
    if (!mongoose.isValidObjectId(id) || !Number.isFinite(devisAmount) || devisAmount <= 0 || exceedsMoneyCeiling(devisAmount)) {
      res.status(400).send('Invalid booking or devis amount'); return
    }
    const booking = await Booking.findById(id)
    if (!booking) {
 res.sendStatus(404); return
}
    const scope = await authorizeStaffBooking(req, booking, 'record damage')
    if (!scope.ok) {
 res.status(scope.status).send(scope.message); return
}
    if (!situationActionAllowed(situationRole(req, scope.sessionUser), 'act', scope.sessionUser.type === bookcarsTypes.UserType.Admin)) {
      res.status(403).send('Only an agency Owner or Manager can record damage')
      return
    }
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return
}
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('DAMAGE_INVALID_STATE: Damage cannot be recorded on a cancelled or temporary booking.')
      return
    }
    const damageLifecycle = booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft
    if (![bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview, bookcarsTypes.ContractLifecycle.Completed].includes(damageLifecycle)) {
      res.status(409).send('DAMAGE_INVALID_STATE: Damage is recorded during or after the rental (active, return review or completed), not before pickup.')
      return
    }
    // Never silently overwrite a held/settled devis: that erases the
    // money history. A released hold may be re-recorded.
    if (booking.damage?.recordedAt && booking.damage?.depositHoldStatus === 'held') {
      res.status(409).send('DAMAGE_ALREADY_RECORDED: A damage devis is already recorded and the deposit is held. Settle or release it before recording a new one.')
      return
    }
    if (booking.damage?.recordedAt && booking.damage?.depositHoldStatus === 'settled') {
      res.status(409).send('DAMAGE_ALREADY_SETTLED: This damage was already settled; the settled devis is kept as history.')
      return
    }
    const excluded = body.excluded === true
    // RC-only snapshot = full devis; excluded = full devis; otherwise
    // min(devis, owner-set cap). See utils/ownerControls.
    const clientLiability = Number(damageLiability(devisAmount, excluded, booking.insurance as never).toFixed(2))
    const mechanicName = typeof body.mechanicName === 'string' ? body.mechanicName.trim().slice(0, 200) : undefined
    booking.damage = {
      devisAmount,
      mechanicName,
      excluded,
      clientLiability,
      depositHoldStatus: 'held',
      recordedAt: new Date(),
      recordedBy: scope.sessionUser._id.toString(),
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : undefined,
    }
    // 22 Dec deposit-vs-franchise: the client share must exist as a
    // charge or completion keeps 0 from the deposit (the franchise
    // was never actually deducted). Create ONE pending damage charge
    // (second person approves it, the normal charge workflow); at
    // completion it is kept from the held deposit, the part above
    // the deposit is collected from the client, the rest returned.
    // Skipped for a 0 share or when an unsettled damage charge
    // already exists (never double-charge the same damage).
    const hasUnsettledDamageCharge = !!(await ContractCharge.exists({
      booking: booking._id,
      supplier: booking.supplier,
      type: bookcarsTypes.ContractChargeType.Damage,
      status: { $in: [bookcarsTypes.ApprovalDecision.Pending, bookcarsTypes.ApprovalDecision.Approved] },
      $or: [{ settledAt: { $exists: false } }, { settledAt: null }],
    }))
    const plan = damageChargePlan(clientLiability, hasUnsettledDamageCharge)
    let autoCharge: InstanceType<typeof ContractCharge> | undefined
    if (plan.create) {
      const currency = String(booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
      autoCharge = await ContractCharge.create({
        supplier: booking.supplier,
        booking: booking._id,
        type: bookcarsTypes.ContractChargeType.Damage,
        reason: autoDamageChargeReason(
          devisAmount,
          clientLiability,
          excluded,
          Number((booking.insurance as { depositAmount?: number } | undefined)?.depositAmount || 0),
          mechanicName,
        ).slice(0, 1000),
        amount: plan.amount,
        currency,
        // Recorder is Owner/Manager only: auto-approved like manual
        // owner/manager charges, recorded who/when.
        status: bookcarsTypes.ApprovalDecision.Approved,
        requestedBy: scope.sessionUser._id,
        decidedBy: scope.sessionUser._id,
        decidedAt: new Date(),
      })
    }
    try {
      await booking.save()
    } catch (saveErr) {
      // No orphan pending charge for a devis that did not save.
      if (autoCharge) {
        await ContractCharge.deleteOne({ _id: autoCharge._id }).catch(() => undefined)
      }
      throw saveErr
    }
    // Auto-approved above: no approval-queue request.
    res.json(booking)
  } catch (err) {
    logger.error(`[booking.recordDamage] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

const settleDamageLocked = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
    const booking = await Booking.findById(id)
    if (!booking) {
 res.sendStatus(404); return
}
    const scope = await authorizeStaffBooking(req, booking, 'settle damage')
    if (!scope.ok) {
 res.status(scope.status).send(scope.message); return
}
    if (!situationActionAllowed(situationRole(req, scope.sessionUser), 'settle', scope.sessionUser.type === bookcarsTypes.UserType.Admin)) {
      res.status(403).send('Only an agency Owner, Manager or Accountant can settle damage / release the deposit hold')
      return
    }
    if (booking.deletedAt) {
 res.status(409).send(trashedMessage('booking')); return
}
    if (!booking.damage?.recordedAt) {
 res.status(409).send('DAMAGE_NOT_RECORDED: No damage devis recorded on this booking.'); return
}
    if (booking.damage?.depositHoldStatus === 'settled' || booking.damage?.depositHoldStatus === 'released') {
      res.status(409).send('DAMAGE_ALREADY_SETTLED: This damage hold was already settled or released; the record is kept as history.')
      return
    }
    const released = (req.body || {}).released === true
    // 25 Dec 2026 (maint money/dup, Track E P2): recordDamage creates
    // the auto charge APPROVED, but release only cancelled Pending
    // ones — the approved charge survived an explicit release and
    // completion kept it from the deposit. Release now cancels the
    // unsettled auto charge (Pending or Approved) when no charge
    // money has moved; if a Charge/ChargeCash payment already
    // exists, release is refused plainly and nothing changes.
    const autoCharges = released
      ? await ContractCharge.find({
        booking: booking._id,
        supplier: booking.supplier,
        type: bookcarsTypes.ContractChargeType.Damage,
        status: { $in: [bookcarsTypes.ApprovalDecision.Pending, bookcarsTypes.ApprovalDecision.Approved] },
        $or: [{ settledAt: { $exists: false } }, { settledAt: null }],
        reason: { $regex: `^${AUTO_DAMAGE_CHARGE_REASON_PREFIX.replace(/[()]/g, '\\$&')}` },
      })
      : []
    if (released && autoCharges.length > 0) {
      const chargeMoneyMoved = await RentalPayment.exists({
        booking: booking._id,
        supplier: booking.supplier,
        status: bookcarsTypes.RentalPaymentStatus.Posted,
        direction: bookcarsTypes.RentalPaymentDirection.Credit,
        purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Charge, bookcarsTypes.RentalPaymentPurpose.ChargeCash] },
      })
      if (chargeMoneyMoved) {
        res.status(409).send(`DAMAGE_RELEASE_CHARGE_PAID: Money was already recorded toward a charge on this contract (charge ${autoCharges[0]._id.toString()}), so the damage hold cannot simply be released. Settle or refund that charge first — nothing was changed.`)
        return
      }
    }
    booking.damage = {
      ...booking.damage,
      depositHoldStatus: released ? 'released' : 'settled',
      settledAt: new Date(),
      settledBy: scope.sessionUser._id.toString(),
    }
    await booking.save()
    if (released) {
      for (const charge of autoCharges) {
        charge.status = bookcarsTypes.ApprovalDecision.Rejected
        charge.decidedBy = scope.sessionUser._id
        charge.decidedAt = new Date()
        charge.decisionNote = 'Damage hold released'
        await charge.save()
        try {
          await mirrorApprovalDecision({
            supplier: booking.supplier,
            subjectType: 'contract-charge',
            subject: charge._id.toString(),
            status: charge.status,
            decidedBy: scope.sessionUser._id,
            reasonCode: 'damage-hold-released',
            reason: charge.decisionNote,
          })
        } catch (mirrorErr) {
          logger.error('[booking.settleDamage] approval mirror failed', mirrorErr)
        }
      }
    }
    res.json(booking)
  } catch (err) {
    logger.error(`[booking.settleDamage] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// Hardening 19 Dec 2026 - serialise damage/breakdown-settle per booking
// like breakdown/no-show already are: concurrent record/settle calls
// must not both pass the held/settled checks and overwrite each
// other's money history (settled vs released flip, lost devis).
export const settleBreakdown = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
  await withBookingLock(id, () => settleBreakdownLocked(req, res))
}

export const recordDamage = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
  await withBookingLock(id, () => recordDamageLocked(req, res))
}

export const settleDamage = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
 res.status(400).send('Invalid booking'); return
}
  await withBookingLock(id, () => settleDamageLocked(req, res))
}

/**
 * Owner controls (user ruling 19 Dec 2026): insurance/franchise/
 * deposit depend on car AND client. Owner/Manager adjusts this
 * booking's snapshot (deposit amount + cash/wire method, franchise,
 * rachat taken, liability cap, insurance type) with a required
 * reason; every change is audited who/when/old/new. Deposit below
 * franchise warns, never silently caps. Refused once damage is
 * recorded (the devis liability basis must not move under it) and
 * when the new deposit is below deposit money already collected.
 */
const updateOwnerControlsLocked = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
    res.status(400).send('Invalid booking')
    return
  }
    const booking = await Booking.findById(id)
    if (!booking) {
    res.sendStatus(404)
    return
  }
    const scope = await authorizeStaffBooking(req, booking, 'adjust owner controls')
    if (!scope.ok) {
    res.status(scope.status).send(scope.message)
    return
  }
    if (!situationActionAllowed(situationRole(req, scope.sessionUser), 'act', scope.sessionUser.type === bookcarsTypes.UserType.Admin)) {
      res.status(403).send('OWNER_CONTROL_FORBIDDEN: Only an agency Owner or Manager can adjust insurance, franchise or deposit for a booking.')
      return
    }
    if (booking.deletedAt) {
    res.status(409).send(trashedMessage('booking'))
    return
  }
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled || booking.status === bookcarsTypes.BookingStatus.Void) {
      res.status(409).send('OWNER_CONTROL_INVALID_STATE: A cancelled or temporary booking cannot be adjusted.')
      return
    }
    if (booking.damage?.recordedAt && booking.damage?.depositHoldStatus !== 'released') {
      res.status(409).send('OWNER_CONTROL_DAMAGE_RECORDED: Damage is already recorded on this booking; settle or release it before changing franchise/deposit.')
      return
    }
    let result
    try {
      result = applyOwnerControlOverride(
        booking.insurance as never,
        booking.depositMethod as never,
        (req.body || {}) as never,
        scope.sessionUser._id.toString(),
      )
    } catch (err) {
      res.status(400).send(err instanceof Error ? err.message : 'Invalid owner control override')
      return
    }
    if (result.audit.some((entry) => entry.field === 'depositAmount')) {
      const receivable = await getContractReceivable(booking)
      if ((result.insurance.depositAmount ?? 0) < receivable.depositPayments) {
        res.status(409).send(`OWNER_CONTROL_DEPOSIT_COLLECTED: Deposit money already collected (${receivable.depositPayments}) is more than the new deposit (${result.insurance.depositAmount}); refund the difference first, then lower the deposit.`)
        return
      }
      // The financial snapshot deposit is the contract figure the
      // receivable respects as-is: the owner-set deposit replaces the
      // clamped quote, it is not re-clamped below the franchise.
      if (booking.financialSnapshot) {
        booking.financialSnapshot.depositAmount = result.insurance.depositAmount
      } else {
        booking.financialSnapshot = {
          version: 1,
          baseCurrency: env.BASE_CURRENCY,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
          rentalTotal: booking.price,
          depositAmount: result.insurance.depositAmount,
          amountDueNow: 0,
          amountDueNowInPaymentCurrency: 0,
          quotedAt: new Date(),
          fxRate: 1,
          fxSource: 'identity',
          fxAt: new Date(),
        } as never
      }
    }
    if ((result.insurance.depositAmount ?? 0) > DEPOSIT_MAX) {
      // R3 B6 — unified caution-override record (audit already kept).
      booking.depositOverride = {
        amount: result.insurance.depositAmount,
        cap: DEPOSIT_MAX,
        reason: String((req.body as { reason?: unknown })?.reason || 'Owner control override'),
        by: scope.sessionUser._id.toString(),
        at: new Date(),
        warning: `CAUTION_ABOVE_CAP: Caution ${result.insurance.depositAmount} exceeds the standard ${DEPOSIT_MAX} cap under an Owner/Manager override.${result.warnings?.length ? ` ${result.warnings.join(' ')}` : ''}`,
      } as never
    }
    booking.insurance = result.insurance as never
    booking.depositMethod = result.depositMethod as never
    booking.ownerControlAudit = [...(booking.ownerControlAudit || []), ...result.audit] as never
    await booking.save()
    res.json({ booking, warnings: result.warnings })
  } catch (err) {
    logger.error(`[booking.updateOwnerControls] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const updateOwnerControls = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).send('Invalid booking')
    return
  }
  await withBookingLock(id, () => updateOwnerControlsLocked(req, res))
}
