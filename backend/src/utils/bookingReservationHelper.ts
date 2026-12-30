import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import Car from '../models/Car'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import Setting from '../models/Setting'
import DateBlock from '../models/DateBlock'
import { dateBlockRefusal } from './availabilityBlocks'
import { effectiveNextDueMileage, expiredDocumentOf, findOverdueSchedule } from './maintenanceSchedule'
import { nextBookingReference } from './bookingReference'
import * as helper from '../utils/helper'
import { casablancaTodayStart, wallDay } from './casablancaDate'
import { normalizeTurnaroundMinutes } from './turnaround'

// R2-B13 / R6-34 - calendar-day comparison on the Casablanca wall
// day (same convention as maintenanceSchedule.ts).

export const BOOKING_RESERVATION_STATUSES = [
  bookcarsTypes.BookingStatus.Deposit,
  bookcarsTypes.BookingStatus.Paid,
  bookcarsTypes.BookingStatus.PaidInFull,
  bookcarsTypes.BookingStatus.Reserved,
]

/**
 * GAP-C1/M1 — the single definition of "this booking reserves the car"
 * for queries. `Pending` is deliberately NOT in
 * `BOOKING_RESERVATION_STATUSES`: a pay-later hold reserves the car
 * only while its hold window (`expireAt`, stamped by checkout) is
 * still open — a hold without an expiry, or with an expired one,
 * reserves nothing. `reservesCar` below is the in-memory mirror of
 * this `$or`; keep the two in sync. Every availability read (the
 * enforcement helper, the search aggregations, fleet status, the
 * import pre-check) must use this predicate, never the bare list.
 */
export const reservationStatusOr = (now: Date) => ([
  { status: { $in: BOOKING_RESERVATION_STATUSES } },
  { status: bookcarsTypes.BookingStatus.Void, expireAt: { $gt: now } },
  { status: bookcarsTypes.BookingStatus.Pending, expireAt: { $gt: now } },
  // Wave 2.1 — a CONFIRMED pay-later hold (lifecycle Confirmed,
  // expireAt cleared by the confirm action) reserves the car
  // indefinitely, with no expiry to outlive.
  { status: bookcarsTypes.BookingStatus.Pending, lifecycle: bookcarsTypes.ContractLifecycle.Confirmed },
])

/**
 * R6-17 — $expr-shaped mirror of reservationStatusOr, for the search
 * aggregations' $lookup pipelines (field-path syntax — `$status`,
 * `$expireAt`, `$lifecycle` — not query-level $or). Same four legs,
 * including the confirmed-hold leg (Pending + lifecycle Confirmed,
 * no expireAt): a confirmed pay-later hold reserves the car in
 * customer search exactly as it does in the enforcement helper.
 * The terminal-lifecycle exclusion stays at the call site (it is a
 * separate $and leg, not part of the reservation predicate).
 * R8-15 — the `deletedAt` leg below mirrors the enforcement helper's
 * `deletedAt: null` exclusion, so a trashed booking never hides a
 * free car in search. `$eq` against null matches both null and
 * missing, so legacy rows stay covered.
 */
export const reservationStatusOrExpr = (now: Date) => ({
  $and: [
    // R8-15 — a trashed booking does not reserve its car (same leg
    // the enforcement helper carries as `deletedAt: null`). NOTE: a
    // bare `$eq: ['$deletedAt', null]` does NOT match a missing field
    // on this server (verified 2026-12-01: direct probe matched 0
    // docs), so the leg goes through `$ifNull` — missing/null both
    // read as null and match; a set (trashed) date does not.
    { $eq: [{ $ifNull: ['$deletedAt', null] }, null] },
    { $or: [
      { $in: ['$status', BOOKING_RESERVATION_STATUSES] },
      { $and: [{ $eq: ['$status', bookcarsTypes.BookingStatus.Void] }, { $gt: ['$expireAt', now] }] },
      { $and: [{ $eq: ['$status', bookcarsTypes.BookingStatus.Pending] }, { $gt: ['$expireAt', now] }] },
      // R6-17 — confirmed pay-later hold (lifecycle Confirmed,
      // expireAt cleared by the confirm action) reserves the car
      // indefinitely, with no expiry to outlive.
      { $and: [{ $eq: ['$status', bookcarsTypes.BookingStatus.Pending] }, { $eq: ['$lifecycle', bookcarsTypes.ContractLifecycle.Confirmed] }] },
    ] },
  ],
})

/**
 * R10-C01 — "car blocked until the return inspection lands": an
 * Active booking whose scheduled return `to` has passed. A Return
 * inspection moves the lifecycle to ReturnReview, so lifecycle
 * Active already implies no return inspection has landed; the two
 * call sites still exclude a booking that somehow carries one, so
 * the predicate is exactly "Active + past `to` + no Return
 * inspection". Same Mongo filter as the overdue list
 * (bookingController.getOverdueBookings) and the same rule as
 * isBookingOverdue (contractLifecycle) — one definition, used by
 * public search and the dashboard fleet counts, so the two
 * surfaces cannot disagree. A late-return car blocks ANY future
 * range: its [from, to) window is in the past, so the overlap
 * check alone never sees it.
 */
export const lateReturnBookingFilter = (now: Date) => ({
  lifecycle: bookcarsTypes.ContractLifecycle.Active,
  to: { $lt: now },
  status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
  deletedAt: null,
})

/**
 * R10-C01 — $expr-shaped mirror of lateReturnBookingFilter, for
 * the search aggregation $lookup pipelines (field-path syntax).
 * Same legs as reservationStatusOrExpr above, including the
 * $ifNull deletedAt leg (a bare $eq against null does not match a
 * missing field on this server).
 */
export const lateReturnBookingOrExpr = (now: Date) => ({
  $and: [
    { $eq: ['$lifecycle', bookcarsTypes.ContractLifecycle.Active] },
    { $lt: ['$to', now] },
    { $ne: ['$status', bookcarsTypes.BookingStatus.Void] },
    { $ne: ['$status', bookcarsTypes.BookingStatus.Cancelled] },
    { $eq: [{ $ifNull: ['$deletedAt', null] }, null] },
  ],
})

/**
 * R6-20 — past-pickup re-entry guard (shared by confirm, reactivate
 * and restore): a booking whose pickup is before the start of the
 * current Casablanca wall day cannot re-enter as a live rental — the
 * rental has already started, so the re-entry would resurrect a
 * stale booking with no expiry (confirmedUnpaid nags it daily,
 * overdue fires weekly). Same wall-day basis as the past-pickup rule
 * at create/checkout/update/amend.
 */
export const hasPastPickup = (from: Date | string): boolean =>
  new Date(from).getTime() < casablancaTodayStart().getTime()

/**
 * R10-C06 — server-side enforcement of the booking-settings window
 * (the Setting singleton's four values). The frontend already
 * enforces them client-side; the server never did, so a direct API
 * call could book a pickup 2h from now with a 24h lead configured.
 * Returns the refusal message, or null when the window is allowed.
 * The wall hour is Africa/Casablanca wall time (the agency's
 * operating day). Unset values fall back to the model defaults
 * (1h lead, 1h minimum, 0–23 window).
 */
export const validateBookingWindow = async (
  from: Date,
  to: Date,
  options?: { exemptLeadTime?: boolean },
): Promise<string | null> => {
  const settings = await Setting.findOne({}).lean()
  const minPickupHours = settings?.minPickupHours ?? 1
  const minRentalHours = settings?.minRentalHours ?? 1
  const minHour = settings?.minPickupDropoffHour ?? 0
  const maxHour = settings?.maxPickupDropoffHour ?? 23
  const now = new Date()
  // CreateBooking 400 fix (19 Dec 2026): staff creating a reservation
  // at the counter (walk-in / WhatsApp / phone) are exempt from the
  // lead time — the client is here and the operator knows the car is
  // ready; "pickup now" must not 400 BOOKING_TOO_SOON. The lead time
  // still binds customer checkout and car search (no exemption
  // there), and the minimum rental + hour window still bind staff.
  if (!options?.exemptLeadTime && from.getTime() - now.getTime() < minPickupHours * 60 * 60 * 1000) {
    return `BOOKING_TOO_SOON: Pickup must be at least ${minPickupHours} hour(s) from now.`
  }
  if (to.getTime() - from.getTime() < minRentalHours * 60 * 60 * 1000) {
    return `BOOKING_TOO_SHORT: The rental must last at least ${minRentalHours} hour(s).`
  }
  const wallHour = (date: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', hour: 'numeric', hourCycle: 'h23' }).format(date))
  const fromHour = wallHour(from)
  const toHour = wallHour(to)
  if (fromHour < minHour || fromHour > maxHour || toHour < minHour || toHour > maxHour) {
    return `BOOKING_HOUR_OUT_OF_RANGE: Pickup and drop-off must fall between ${minHour}:00 and ${maxHour}:00 (Casablanca time).`
  }
  return null
}

/**
 * GAP-C1/M1 — "not a temporary checkout placeholder". `expireAt` no
 * longer means "temporary" on its own: a pay-later (Pending) booking
 * carries it as its hold window and is a live booking. Only a Void
 * booking with `expireAt` set is a temporary checkout placeholder.
 * Use this wherever a list must exclude placeholders but keep holds.
 * A function (not a shared object) so each query gets a fresh filter.
 */
export const notTemporaryBookingFilter = () => ({
  $or: [{ expireAt: null }, { status: { $ne: bookcarsTypes.BookingStatus.Void } }],
})

export interface ConflictingBookingDetail {
  reference: string
  from: Date
  to: Date
}

export class BookingConflictError extends Error {
  /** GA-PAR-10: the conflicting booking's id when the conflict is a
   * booking-vs-booking overlap (never set for maintenance conflicts). */
  conflictingBookingId?: string
  /** R19 (gap-hunt #4): reference + window of the booking holding the
   * car, so the operator 409 names WHO blocks the dates instead of
   * sending staff hunting the calendar. Reference/dates only - never
   * client name or phone (this message also reaches checkout). */
  conflictingBooking?: ConflictingBookingDetail

  constructor(conflictingBookingId?: string, conflictingBooking?: ConflictingBookingDetail) {
    super(conflictingBooking
      ? `The car is no longer available for the selected rental dates - reserved by booking ${conflictingBooking.reference} from ${new Date(conflictingBooking.from).toISOString()} to ${new Date(conflictingBooking.to).toISOString()}. Choose other dates or another car.`
      : 'The car is no longer available for the selected rental dates')
    this.name = 'BookingConflictError'
    this.conflictingBookingId = conflictingBookingId
    this.conflictingBooking = conflictingBooking
  }
}

/**
 * R10-A04 — the car-version optimistic check missed: another writer
 * bumped the car's bookingReservationVersion between the read and
 * the increment. Extends BookingConflictError, so every existing
 * `instanceof BookingConflictError` catch answers 409 — and
 * saveBookingsWithAvailability retries the whole executeLogic on
 * exactly this error (up to 3 attempts).
 */
export class CarVersionConflictError extends BookingConflictError {
  constructor(carId: string) {
    super()
    this.name = 'CarVersionConflictError'
    this.message = `CAR_VERSION_CONFLICT: Car ${carId} changed while the booking was being saved; please retry.`
  }
}

/**
 * F7 / W3 M-4 — a car with an overdue maintenance schedule cannot be
 * booked. Extends BookingConflictError, so every existing `instanceof
 * BookingConflictError` catch answers 409 with this message — including
 * the Stripe/PayPal refund paths, where refusing the booking is the
 * correct behaviour. The message names the schedule and the trigger
 * (overdue date and/or mileage) so the operator knows what to service.
 */
export class OverdueMaintenanceError extends BookingConflictError {
  constructor(scheduleTitle: string, trigger: string) {
    super()
    this.name = 'OverdueMaintenanceError'
    this.message = `The car has an overdue maintenance schedule (${scheduleTitle}: ${trigger}) and cannot be booked until it is serviced`
  }
}

/**
 * GH-08 — a maintenance schedule that becomes due DURING the rental
 * blocks the booking, even though it is not overdue yet. Extends
 * BookingConflictError like OverdueMaintenanceError, so every existing
 * `instanceof BookingConflictError` catch answers 409 with this
 * message; no overlap exception bypasses it.
 */
export class DueInWindowMaintenanceError extends BookingConflictError {
  constructor(scheduleTitle: string, trigger: string) {
    super()
    this.name = 'DueInWindowMaintenanceError'
    this.message = `The car has a maintenance schedule due during the rental (${scheduleTitle}: ${trigger}) and cannot be booked until it is serviced`
  }
}

/**
 * R7-27 (BLOCK) — a car with an expired document cannot be booked.
 * Extends BookingConflictError like OverdueMaintenanceError, so every
 * existing `instanceof BookingConflictError` catch answers 409 with
 * this message — checkout, create, update, amend and confirm. The
 * message names the document and its expiry date so the operator
 * knows what to renew.
 */
export class ExpiredDocumentError extends BookingConflictError {
  constructor(label: string, date: Date) {
    super()
    this.name = 'ExpiredDocumentError'
    this.message = `The car has an expired document (${label}: expired ${date.toISOString().slice(0, 10)}) and cannot be booked until it is renewed`
  }
}

export class DateBlockConflictError extends BookingConflictError {
  code: 'AGENCY_CLOSED' | 'CAR_DATE_BLOCKED'
  constructor(code: 'AGENCY_CLOSED' | 'CAR_DATE_BLOCKED', message: string) {
    super()
    this.name = 'DateBlockConflictError'
    this.code = code
    this.message = message
  }
}

export interface BookingSaveOptions {
  expectedStatus?: bookcarsTypes.BookingStatus
  requireExpireAt?: boolean
  session?: mongoose.ClientSession
  /**
   * GA-PAR-10: when true, booking-vs-booking conflicts are bypassed and
   * reported through `onBookingConflict` instead of throwing; the caller
   * is responsible for persisting the exception record on the booking.
   * Maintenance work-order conflicts are NEVER bypassed - they throw
   * BookingConflictError regardless of this flag (coordinator ruling N9).
   */
  allowOverlapException?: boolean
  /**
   * R10 overlap round - when set with allowOverlapException, only the
   * named conflicting booking is bypassed; any other conflict throws.
   * A stored PAR-10 exception was granted against one specific booking,
   * so confirm must not let its reason alone bypass a different
   * double-booking that appeared later.
   */
  overlapExceptionConflictingBookingId?: string
  /** GA-PAR-10: receives the conflicting booking's id for a bypassed
   * booking-vs-booking conflict. */
  onBookingConflict?: (conflictingBookingId: string) => void
  /** Wave 1.5 (S2) — skip the in-process per-car lock in the
   * non-transactional path. Only set when the caller already holds the
   * lock via `withCarLock` (TOCTOU double-check: re-check, then save
   * under one lock). Setting it without holding the lock re-opens the
   * check-then-save race. */
  skipCarLock?: boolean
  /**
   * R9-60 - the create-time check also blocks on a live Pending booking
   * (an admin draft: Pending, Draft lifecycle, no expireAt). The shared
   * reservation predicate deliberately excludes drafts (O-02: a draft
   * does not reserve the car), so confirm/update/amend keep ignoring
   * them - but a NEW reservation must not be created on top of one:
   * the user saw two overlapping reservations in the table and both
   * looked live. Only create() sets this flag.
   */
  includePendingBookings?: boolean
  /**
   * R9-60 - run only the booking-vs-booking overlap leg (skip the car
   * / downtime / maintenance / document legs). Used by create()'s
   * explicit pre-check, the handover guard, and confirmReservation's
   * already-confirmed re-check (R10 overlap round). NOTE: create()'s
   * save leg still re-runs the FULL check, because a staff booking is
   * born Confirmed and reserves the car - so a staff create over a
   * downtime window 409s at the save, whatever this flag says here.
   */
  bookingConflictsOnly?: boolean
  /**
   * A NEW (W4b) - do NOT allocate a reference number on this save.
   * The paid-checkout placeholder is a Void row that gets deleted when
   * the provider fails, so allocating there burns a customer-visible
   * number. Only checkout's paid-mode placeholder sets this; the
   * finalisation save (finalizePaidCheckoutBooking) allocates, and
   * pay-later bookings (real Pending holds) keep allocating at
   * creation. A rollback that restores Void AFTER finalisation keeps
   * its already-allocated reference (rare, by design).
   */
  deferReference?: boolean
  /**
   * R36 (gap-hunt #1) - staff date-block override: when true, an
   * agency-closure / car-block conflict is bypassed and reported
   * through onDateBlockOverride (caller stamps the reason on the
   * booking). Only staff create() sets it, Owner/Manager + reason
   * gated there; public checkout never does.
   */
  allowDateBlockOverride?: boolean
  onDateBlockOverride?: (blockId: string) => void
}

// R8-14 — exported for restoreBookings' intra-batch overlap check
// (same filter saveBookingsWithAvailability's loop uses).
export const reservesCar = (booking: env.Booking, now: Date) =>
  BOOKING_RESERVATION_STATUSES.includes(booking.status)
  || (booking.status === bookcarsTypes.BookingStatus.Void && !!booking.expireAt && booking.expireAt > now)
  || (booking.status === bookcarsTypes.BookingStatus.Pending && !!booking.expireAt && booking.expireAt > now)
  // Wave 2.1 — mirror of the confirmed leg above: a Confirmed hold
  // with no expireAt still reserves the car.
  || (booking.status === bookcarsTypes.BookingStatus.Pending && booking.lifecycle === bookcarsTypes.ContractLifecycle.Confirmed)

/**
 * F4 / W1 #4 (= W4 GAP-09) — the boundary rule is strict: two rentals
 * touch but do not overlap when one pickup is exactly the previous
 * return (`first.to === second.from`). Back-to-back / same-day turnaround
 * is a normal rental operation and must not 409. The earlier inclusive
 * predicate (`<=` / `>=`) blocked it with no cited decision. If a
 * turnaround buffer is ever wanted, it must be an explicit, named,
 * configurable gap — never a silent inclusive boundary.
 */
export const overlaps = (first: env.Booking, second: env.Booking) =>
  first.from < second.to && first.to > second.from

// Simple queue-based lock for non-transactional environments
const carLocks = new Map<string, Promise<void>>()

const acquireLocks = async (carIds: string[]): Promise<() => void> => {
  const sortedCarIds = [...new Set(carIds)].sort()
  const releaseFns: (() => void)[] = []

  for (const carId of sortedCarIds) {
    let release: () => void
    const nextLock = new Promise<void>((resolve) => {
      release = resolve
    })

    const currentLock = carLocks.get(carId) || Promise.resolve()
    carLocks.set(carId, currentLock.then(() => nextLock))

    await currentLock
    releaseFns.push(release!)
  }

  return () => {
    for (const release of releaseFns) {
      release()
    }
  }
}

/**
 * Wave 1.5 (S2) — run `fn` while holding the in-process per-car lock
 * for `carIds`. The lock serialises the non-transactional save path
 * (see `saveBookingsWithAvailability`); a caller that re-checks
 * availability and then saves inside this lock closes the
 * check-then-save race without deadlocking on its own lock (pass
 * `skipCarLock: true` to the save inside).
 */
export const withCarLock = async <T>(carIds: string[], fn: () => Promise<T>): Promise<T> => {
  const release = await acquireLocks(carIds)
  try {
    return await fn()
  } finally {
    release()
  }
}

/**
 * Wave 1.5 (S2) — the availability re-check, extracted from
 * `saveBookingsWithAvailability` so a caller can run it as the second
 * half of a TOCTOU double-check (re-check, then save) without the save
 * re-running the check. Downtime work-order and overdue-schedule
 * conflicts are never bypassed (GA-PAR-10 / ruling N9);
 * booking-vs-booking conflicts follow `options.allowOverlapException`.
 *
 * @param {env.Booking} booking
 * @param {(mongoose.Types.ObjectId | string)[]} bookingIds ids being saved (excluded from the conflict search)
 * @param {BookingSaveOptions} options
 * @param {mongoose.ClientSession} session
 */
export const checkBookingAvailability = async (
  booking: env.Booking,
  bookingIds: (mongoose.Types.ObjectId | string)[],
  options: BookingSaveOptions = {},
  session?: mongoose.ClientSession,
) => {
  const now = new Date()
  const carId = booking.car.toString()
  // R7-12 — the car itself must be OPERATIONALLY bookable: a car in
  // maintenance or stopped (or gone) refuses here so update(), amend
  // and confirmReservation inherit the check (checkout() enforces it
  // directly too). The amend path already refuses a *new* maintenance
  // car; this covers the vehicle already on the booking. Only
  // reserving saves reach this helper (saveBookingsWithAvailability
  // filters by reservesCar first), so a cancelled/terminal save is
  // unaffected.
  // NOTE: `available === false` is deliberately NOT refused here.
  // `available` is a listing flag enforced where a NEW booking is
  // created (create() and checkout()); this helper guards the car's
  // operational state for existing-booking operations. Refusing it
  // here broke two previously-passing suites outright (the shared
  // booking.test.ts fixtures model available:false cars) — the pack's
  // own helper-path test only requires Maintenance to refuse.
  // R9-60 - bookingConflictsOnly (create()): only the booking-vs-booking
  // leg below runs; the car / downtime / maintenance / document legs
  // stay at transition time (finalize/update/confirm), per the a-note
  // design - a staff draft is creatable over a downtime window.
  if (!options.bookingConflictsOnly) {
    const car = await Car.findById(carId).select('_id operationalStatus deletedAt insuranceExpiryDate technicalInspectionExpiryDate vignetteExpiryDate gpsExpiryDate documents').lean()
    if (!car || car.deletedAt
      || car.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance
      || car.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped) {
      throw new BookingConflictError()
    }
    const downtimeQuery = MaintenanceWorkOrder.findOne({
      supplier: booking.supplier,
      car: new mongoose.Types.ObjectId(carId),
      status: { $in: [bookcarsTypes.WorkOrderStatus.Scheduled, bookcarsTypes.WorkOrderStatus.InProgress] },
      scheduledStart: { $lt: booking.to },
      scheduledEnd: { $gt: booking.from },
    }).select('_id').lean()
    if (session) {
      downtimeQuery.session(session)
    }
    if (await downtimeQuery) {
      // GA-PAR-10 / ruling N9: maintenance work-order conflicts are
      // NEVER bypassed by an overlap exception - no flag overrides this.
      throw new BookingConflictError()
    }
    // F7 / W3 M-4 — an overdue maintenance schedule blocks the
    // booking outright (same never-bypassed rule as downtime: no
    // overlap exception applies, whatever the booking dates are).
    const overdue = await findOverdueSchedule(booking.supplier, carId, session)
    if (overdue) {
      throw new OverdueMaintenanceError(overdue.title, overdue.trigger)
    }
    // GH-08 — a schedule that becomes due DURING the rental blocks it
    // too (date or mileage leg), same never-bypassed rule.
    const dueInWindow = await findDueInWindowSchedule(booking.supplier, carId, new Date(booking.from), new Date(booking.to), session)
    if (dueInWindow) {
      throw new DueInWindowMaintenanceError(dueInWindow.title, dueInWindow.trigger)
    }
    // R7-27 (BLOCK) — an expired car document blocks the booking
    // outright (same never-bypassed rule as overdue maintenance: no
    // overlap exception applies). Checked after the maintenance legs
    // so an overdue service still reports first.
    // Adjusted C: expiring during the rental blocks as well.
    const expiredDoc = expiredDocumentOf(car, { from: booking.from, to: booking.to })
    if (expiredDoc) {
      throw new ExpiredDocumentError(expiredDoc.label, expiredDoc.date)
    }
    // R36 (gap-hunt #1) - agency closure / per-car date block.
    // Refuses NEW bookings overlapping the block (public checkout
    // and staff create alike); a booking created before the block
    // is exempt (existing bookings unaffected - staff were warned
    // at block creation), and staff create may override with a
    // recorded reason. Adjacent (touching) dates never overlap.
    const blockQuery = DateBlock.find({
      supplier: booking.supplier,
      from: { $lt: booking.to },
      to: { $gt: booking.from },
      $or: [{ scope: 'agency' }, { scope: 'car', car: new mongoose.Types.ObjectId(carId) }],
    }).lean()
    if (session) {
      blockQuery.session(session)
    }
    const blocks = await blockQuery
    const refusal = dateBlockRefusal(
      blocks as never,
      String(booking.supplier),
      carId,
      booking.from,
      booking.to,
      (booking as { createdAt?: Date }).createdAt,
    )
    // A booking already carrying a recorded staff override stays
    // saveable (confirm/update must not re-refuse it).
    const hasStoredOverride = !!(booking as { dateBlockOverride?: { reason?: string } }).dateBlockOverride?.reason
    if (refusal && !hasStoredOverride) {
      if (options.allowDateBlockOverride) {
        options.onDateBlockOverride?.(String(refusal.block._id))
      } else {
        throw new DateBlockConflictError(refusal.code, refusal.message)
      }
    }
  }
  // Full-SAAS 2026-12-24 (Track D): agency turnaround buffer widens
  // the conflict window when set (wash/fuel/inspect between rentals).
  const returnSettings = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).select('turnaroundMinutes').lean().catch(() => null)
  const bufferMs = returnSettings?.turnaroundMinutes === undefined
    ? 0
    : normalizeTurnaroundMinutes(returnSettings.turnaroundMinutes) * 60 * 1000
  // R10 overlap round - a named exception excludes exactly that
  // booking from the search: findOne returning the named conflict
  // first would hide a second, unexcepted double-booking behind it.
  const excludedIds = options.allowOverlapException && options.overlapExceptionConflictingBookingId
    ? [...bookingIds, options.overlapExceptionConflictingBookingId]
    : bookingIds
  const query = Booking.findOne({
    _id: { $nin: excludedIds },
    car: new mongoose.Types.ObjectId(carId),
    // GA-PAR-22: a trashed booking does not reserve its car.
    deletedAt: null,
    // F4 / W1 #4 — strict range: a booking whose pickup is exactly
    // this booking's return (or vice versa) does not overlap.
    from: { $lt: new Date(new Date(booking.to).getTime() + bufferMs) },
    to: { $gt: new Date(new Date(booking.from).getTime() - bufferMs) },
    // R9-60 - with includePendingBookings, a live Pending booking also
    // blocks (an admin draft). The shared predicate alone would let a
    // new draft be created on top of an existing draft.
    $or: options.includePendingBookings ? [...reservationStatusOr(now), { status: bookcarsTypes.BookingStatus.Pending }] : reservationStatusOr(now),
    // A contract that already ran its course (or was cancelled at the
    // lifecycle level) no longer reserves the car, whatever its payment
    // status still says (GAQ12B1: completed lifecycle + reserved status
    // blocked the car for its window indefinitely).
    lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled] },
  }).select('_id reference from to').lean()

  if (session) {
    query.session(session)
  }
  const conflict = await query

  if (conflict) {
    if (options.allowOverlapException
      && (!options.overlapExceptionConflictingBookingId
        || options.overlapExceptionConflictingBookingId === conflict._id.toString())) {
      options.onBookingConflict?.(conflict._id.toString())
    } else {
      throw new BookingConflictError(conflict._id.toString(), {
        reference: conflict.reference || conflict._id.toString().slice(-8).toUpperCase(),
        from: conflict.from,
        to: conflict.to,
      })
    }
  }
}

export const saveBookingsWithAvailability = async (bookings: env.Booking[], options: BookingSaveOptions = {}) => {
  const now = new Date()
  const reservingBookings = bookings.filter((booking) => reservesCar(booking, now))

  if (reservingBookings.length === 0) {
    // R3-04 — same guarded allocation as the reserving branch: the
    // bare save below is the only failure left, so the burn is narrowed
    // to save-time failures, not eliminated. A NEW (W4b): a deferred
    // save allocates nothing — the caller allocates on finalisation.
    for (const booking of bookings) {
      if (!options.deferReference && !booking.reference) {
        booking.reference = await nextBookingReference(booking.supplier)
      }
    }
    for (const booking of bookings) {
      await booking.save()
    }
    return true
  }

  const client = mongoose.connection.getClient() as any
  const topologyType = client?.topology?.description?.type
  const supportsTransactions = topologyType && topologyType !== 'Single' && topologyType !== 'Unknown'

  const executeLogic = async (session?: mongoose.ClientSession) => {
    const sessionOpt = session ? { session } : {}

    if (options.expectedStatus) {
      const query = Booking.findOne({
        _id: bookings[0]._id,
        status: options.expectedStatus,
        ...(options.requireExpireAt ? { expireAt: { $gt: now } } : {}),
      }).select('_id').lean()

      if (session) {
        query.session(session)
      }
      const expectedBooking = await query

      if (!expectedBooking) {
        return false
      }
    }

    const carIds = [...new Set(reservingBookings.map((booking) => booking.car.toString()))].sort()

    // GAP-M2 — the overlap check always runs: `blockOnPay` no longer
    // gates it. The version bump below is a real optimistic check
    // (R10-A04): the increment is conditioned on the version read
    // just before it, so two concurrent saves cannot both pass.
    for (const carId of carIds) {
      // R10-A04 — read the version, then condition the increment on
      // it. A null return means another writer bumped the car
      // between the read and the bump — the caller retries the whole
      // executeLogic (up to 3 times), so a lost update never
      // silently passes. Legacy cars carry no version yet: they
      // match on the $exists leg and the first bump stamps version 1.
      // R11-N08 — the $exists leg is the legacy first-bump path
      // only: the Car schema defaults new cars to 0 and the w11c
      // migration (backend/migrations/w11c-2026-12-04.mjs) seeds 0 on
      // every car missing the field, so once the migration has run on
      // live no car matches it. The leg stays until that is
      // confirmed on live — dropping it first would make a legacy
      // first bump fail (deploy precedes the migration). The
      // follow-up then drops it. Note the leg cannot silently
      // double-bump even now: the conditional update is atomic, a
      // second concurrent first bump gets a null return, and the
      // CarVersionConflictError retry above re-reads the fresh
      // version (pinned by the r11w11c concurrent first-bump test).
      const readQuery = Car.findById(carId).select('bookingReservationVersion').lean()
      if (session) {
        readQuery.session(session)
      }
      const readCar = await readQuery
      if (!readCar) {
        throw new Error(`Car ${carId} not found`)
      }
      const expectedVersion = readCar.bookingReservationVersion ?? 0
      const query = Car.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(carId),
          $or: [
            { bookingReservationVersion: expectedVersion },
            { bookingReservationVersion: { $exists: false } },
          ],
        },
        { $inc: { bookingReservationVersion: 1 } },
        { new: true, timestamps: false, ...sessionOpt },
      ).select('_id').lean()

      const car = await query

      if (!car) {
        throw new CarVersionConflictError(carId)
      }
    }

    const bookingIds = bookings.map((booking) => booking._id).filter(Boolean)

    for (const booking of reservingBookings) {
      await checkBookingAvailability(booking, bookingIds, options, session)
    }

    for (let firstIndex = 0; firstIndex < reservingBookings.length; firstIndex += 1) {
      const first = reservingBookings[firstIndex]

      for (let secondIndex = firstIndex + 1; secondIndex < reservingBookings.length; secondIndex += 1) {
        const second = reservingBookings[secondIndex]
        if (first.car.toString() === second.car.toString() && overlaps(first, second)) {
          if (options.allowOverlapException
            && (!options.overlapExceptionConflictingBookingId
              || options.overlapExceptionConflictingBookingId === (second._id || first._id)?.toString())) {
            const otherId = (second._id || first._id)?.toString()
            if (otherId) {
              options.onBookingConflict?.(otherId)
            }
          } else {
            const other = second._id ? second : first
            throw new BookingConflictError(other._id?.toString(), other.reference
              ? { reference: other.reference, from: other.from, to: other.to }
              : undefined)
          }
        }
      }
    }

    // R3-04 — allocate the reference here, after the internal re-check
    // has passed and immediately before the save: no failure after this
    // point can 409/throw except the save's own write, so a refused
    // checkout or create no longer burns a number. Only bookings with
    // no reference allocate — update/amend/status-change callers pass
    // bookings that already carry one. A NEW (W4b): a deferred save
    // allocates nothing (checkout's paid-mode placeholder).
    for (const booking of bookings) {
      if (!options.deferReference && !booking.reference) {
        booking.reference = await nextBookingReference(booking.supplier)
      }
    }
    for (const booking of bookings) {
      await booking.save(sessionOpt)
    }

    return true
  }

  if (options.session) {
    return executeLogic(options.session)
  }

  // R10-A04 — the version bump inside executeLogic is a real
  // optimistic check: a concurrent writer makes the CAS miss, and
  // the whole executeLogic retries (up to 3 attempts). Safe: the
  // bump precedes any booking.save, and references are allocated
  // after the bump and only once (the in-memory booking already
  // carries one on retry), so a retry burns no reference number.
  // Only the version conflict retries — every other error
  // propagates on first failure.
  const runOnce = async () => {
    if (supportsTransactions) {
      return mongoose.connection.transaction(executeLogic)
    }
    const carIds = reservingBookings.map((b) => b.car.toString())
    // Wave 1.5 (S2) — a caller that already holds the lock (withCarLock)
    // skips re-acquiring it here; the lock is never taken twice.
    const release = options.skipCarLock ? () => {} : await acquireLocks(carIds)
    try {
      return await executeLogic()
    } finally {
      release()
    }
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await runOnce()
    } catch (err) {
      if (!(err instanceof CarVersionConflictError) || attempt === 3) {
        throw err
      }
    }
  }
  return false
}

export const saveBookingWithAvailability = async (booking: env.Booking, options?: BookingSaveOptions) =>
  saveBookingsWithAvailability([booking], options)

export interface DueInWindowSchedule {
  id: string
  title: string
  trigger: string
}

/**
 * GH-08 — the first non-completed maintenance schedule for a car that
 * becomes due at any point in [from, to], or null when none does.
 * Evaluated live (never the stored date-only status):
 * - date leg: nextDueDate inside [from, to] (inclusive — the same
 *   bounds as the handover check findBlockingScheduleForHandover);
 * - mileage leg: the car's current odometer + the rental's expected
 *   km, where expected km = the effective km/day x the rental days
 *   (helper.days, floored at 1 — the same day count the price logic
 *   and the settlement preview use). R13-LIFE-01 (D3): the effective
 *   km/day is the car's own mileage (-1 = unlimited, so the leg is
 *   skipped like a null agency rate; a per-car number wins over the
 *   agency rate in both directions); only a car with no per-car value
 *   falls back to the supplier's includedKmPerDay. The schedule blocks
 *   when its effective next-due mileage (stored nextDueMileage, else
 *   lastServiceMileage + intervalKm) is reached by the projected
 *   odometer. When the effective km/day is null (unlimited) or the car
 *   has no odometer reading, the mileage leg is SKIPPED — no km/day
 *   number is invented. A schedule already overdue now is caught by
 *   findOverdueSchedule first at both call sites, so in practice this
 *   leg only fires for newly-due schedules; the `<= projected` test
 *   still blocks it if called standalone.
 * Candidates are checked earliest-due-date-first so the reported
 * blocker is deterministic.
 */
export const findDueInWindowSchedule = async (
  supplier: mongoose.Types.ObjectId | string,
  carId: mongoose.Types.ObjectId | string,
  from: Date,
  to: Date,
  dbSession?: mongoose.ClientSession,
): Promise<DueInWindowSchedule | null> => {
  const scheduleQuery = MaintenanceSchedule.find({
    supplier,
    car: new mongoose.Types.ObjectId(carId),
    status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
  }).select('title nextDueDate nextDueMileage intervalKm lastServiceMileage status').lean()
  if (dbSession) {
    scheduleQuery.session(dbSession)
  }
  const schedules = await scheduleQuery
  if (schedules.length === 0) {
    return null
  }
  const carQuery = Car.findById(carId).select('odometerKm mileage').lean()
  if (dbSession) {
    carQuery.session(dbSession)
  }
  const car = await carQuery
  const settingsQuery = AgencyReturnSettings.findOne({ supplier }).select('includedKmPerDay').lean()
  if (dbSession) {
    settingsQuery.session(dbSession)
  }
  const settings = await settingsQuery
  const rentalDays = Math.max(1, helper.days(from, to))
  // R13-LIFE-01 (D3) — the car's own mileage governs the projection:
  // -1 is unlimited (no km/day number is invented, the leg is
  // skipped); a per-car number wins over the agency rate; only a car
  // with no per-car value falls back to the agency rate.
  const carMileage = typeof car?.mileage === 'number' ? car.mileage : null
  const includedKmPerDay = carMileage === -1 ? null : carMileage ?? (typeof settings?.includedKmPerDay === 'number' ? settings.includedKmPerDay : null)
  const odometerKm = typeof car?.odometerKm === 'number' ? car.odometerKm : null
  const projectedOdometerKm = includedKmPerDay !== null && odometerKm !== null
    ? odometerKm + includedKmPerDay * rentalDays
    : null
  const fromLabel = new Date(from).toISOString().slice(0, 10)
  const toLabel = new Date(to).toISOString().slice(0, 10)
  const sorted = [...schedules].sort((a, b) => {
    const aDue = a.nextDueDate ? new Date(a.nextDueDate).getTime() : Number.POSITIVE_INFINITY
    const bDue = b.nextDueDate ? new Date(b.nextDueDate).getTime() : Number.POSITIVE_INFINITY
    return aDue - bDue
  })
  for (const schedule of sorted) {
    if (schedule.nextDueDate) {
      // R2-B13 - calendar-day comparison: a schedule due ON the
      // pickup day blocks the booking. nextDueDate is stored at
      // midnight while from/to carry pickup/return times, so a raw
      // datetime comparison misses the whole pickup day.
      // R6-34 — the window compares wall days directly (string
      // YYYY-MM-DD), not process-local day starts: UTC in the
      // container and Chicago on the laptop both read the same
      // Casablanca day.
      const dueDay = wallDay(schedule.nextDueDate)
      if (dueDay >= wallDay(from) && dueDay <= wallDay(to)) {
        return {
          id: schedule._id.toString(),
          title: schedule.title,
          trigger: `due date ${dueDay} falls inside the rental (${fromLabel} to ${toLabel})`,
        }
      }
    }
    const nextMileage = effectiveNextDueMileage(schedule as unknown as Parameters<typeof effectiveNextDueMileage>[0])
    if (nextMileage !== null && projectedOdometerKm !== null && nextMileage <= projectedOdometerKm) {
      return {
        id: schedule._id.toString(),
        title: schedule.title,
        trigger: `projected odometer ${projectedOdometerKm} km reaches next due ${nextMileage} km during the rental (${rentalDays} days x ${includedKmPerDay} km/day from ${odometerKm} km)`,
      }
    }
  }
  return null
}

export interface RestoreConflict {
  conflictingBookingId?: string
  /** R19 (gap-hunt #4): the blocking booking's reference + window. */
  conflictingBooking?: ConflictingBookingDetail
  /** A scheduled/in-progress maintenance work order covers the window. */
  maintenance?: boolean
  /** F7 / W3 M-4 — an overdue maintenance schedule blocks the car. */
  overdueSchedule?: { title: string, trigger: string }
}

/**
 * GA-PAR-22 — restore re-validation (design §2.6d): re-run the
 * availability check for a booking whose status reserves the car and
 * whose lifecycle has not run its course, against LIVE bookings only.
 * Mirrors the conflict logic inside `saveBookingsWithAvailability`
 * (maintenance downtime first, then the live-booking overlap,
 * excluding the booking itself; GAP-M2 — the check always runs,
 * `blockOnPay` no longer gates it). A booking that does not
 * reserve the car (or whose lifecycle is Completed/Cancelled) never
 * conflicts. The caller names the blocker in the 409 (`OVERLAP` with
 * the conflicting id, or a maintenance conflict).
 */
export const findBookingConflictForRestore = async (booking: env.Booking): Promise<RestoreConflict> => {
  const now = new Date()
  if (!reservesCar(booking, now)) {
    return {}
  }
  if (
    booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
  ) {
    return {}
  }

  const carId = booking.car.toString()
  const downtime = await MaintenanceWorkOrder.findOne({
    supplier: booking.supplier,
    car: new mongoose.Types.ObjectId(carId),
    status: { $in: [bookcarsTypes.WorkOrderStatus.Scheduled, bookcarsTypes.WorkOrderStatus.InProgress] },
    scheduledStart: { $lt: booking.to },
    scheduledEnd: { $gt: booking.from },
  }).select('_id').lean()

  if (downtime) {
    return { maintenance: true }
  }

  // F7 / W3 M-4 — an overdue schedule blocks a restore exactly like
  // it blocks a fresh booking (evaluated live, never the stored
  // date-only status).
  const overdue = await findOverdueSchedule(booking.supplier, carId)
  if (overdue) {
    return { overdueSchedule: { title: overdue.title, trigger: overdue.trigger } }
  }
  // GH-08 — a schedule due DURING the rental blocks a restore too.
  // Reported through the existing `overdueSchedule` field (the restore
  // endpoint in bookingController.ts is out of scope for this pass, so
  // no new field is added there); the trigger names the in-window
  // reason, so the 409 still reads correctly.
  const dueInWindow = await findDueInWindowSchedule(booking.supplier, carId, new Date(booking.from), new Date(booking.to))
  if (dueInWindow) {
    return { overdueSchedule: { title: dueInWindow.title, trigger: dueInWindow.trigger } }
  }

  const conflict = await Booking.findOne({
    _id: { $nin: [booking._id] },
    car: new mongoose.Types.ObjectId(carId),
    // GA-PAR-22: only LIVE bookings can block a restore.
    deletedAt: null,
    // F4 / W1 #4 — strict range, same boundary rule as above.
    from: { $lt: booking.to },
    to: { $gt: booking.from },
    $or: reservationStatusOr(now),
    lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled] },
  }).select('_id reference from to').lean()

  return conflict
    ? {
      conflictingBookingId: conflict._id.toString(),
      conflictingBooking: {
        reference: conflict.reference || conflict._id.toString().slice(-8).toUpperCase(),
        from: conflict.from,
        to: conflict.to,
      },
    }
    : {}
}