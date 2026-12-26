import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Car from '../models/Car'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import MaintenanceCategory from '../models/MaintenanceCategory'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import { casablancaDayBounds, casablancaDayBoundsShifted, wallDay } from './casablancaDate'
import * as helper from './helper'

/**
 * F7 / W3 M-4 — mileage-aware schedule due status.
 *
 * The stored `status` on a schedule is still the date-derived one
 * (the controller's `normalize` cannot see the car's odometer), but
 * every live evaluation — the list payload (`present()`), the booking
 * block, the restore check — runs through `resolveScheduleDue` here,
 * which merges the date leg and the mileage leg:
 * - date leg: overdue when the due date has passed; due within 30
 *   days; otherwise upcoming (the pre-existing date rule, unchanged);
 * - mileage leg: overdue when the car's current odometer
 *   (`Car.odometerKm`) has reached the effective next-due mileage —
 *   the stored `nextDueMileage`, or `lastServiceMileage + intervalKm`
 *   when both are present. Mileage also warns Due soon (24 Dec
 *   2026): within 10% of the km interval, clamped to [250, 1000] km
 *   (1000 km when no interval is known) of the due mileage. Due
 *   soon never blocks a booking or handover — only Overdue does.
 * The merged status is the worst of the two legs; Completed is
 * always Completed. A schedule whose car has no odometer reading is
 * evaluated date-only.
 */

export interface ScheduleDueInput {
  // GAP-MAINT-P0-1 — a km-only schedule (intervalKm, no intervalDays,
  // no explicit due date) carries no nextDueDate: the date leg is
  // skipped for it and the mileage leg governs.
  nextDueDate?: Date | string | null
  nextDueMileage?: number | null
  intervalKm?: number | null
  lastServiceMileage?: number | null
  status: bookcarsTypes.MaintenanceScheduleStatus
  car?: { odometerKm?: number | null } | string | null
}

export interface ScheduleDue {
  status: bookcarsTypes.MaintenanceScheduleStatus
  dueByDate: boolean
  dueByMileage: boolean
  // 24 Dec 2026 - km early warning: true while the odometer is
  // inside the due-soon window but has not reached the due km.
  dueSoonByMileage: boolean
  // Km left until the due mileage (<= 0 when overdue by mileage),
  // null when either side of the subtraction is unknown.
  kmUntilDue: number | null
  effectiveNextDueMileage: number | null
  odometerKm?: number | null
}

/**
 * Km "due soon" window (24 Dec 2026): 10% of the km interval,
 * clamped to [250, 1000] km so a short interval still warns in
 * time and a long one does not warn half a year early. A schedule
 * with an explicit due mileage but no interval warns 1000 km out.
 */
export const kmDueSoonThresholdKm = (intervalKm?: number | null): number => {
  if (!intervalKm || !Number.isFinite(intervalKm) || intervalKm <= 0) {
    return 1000
  }
  return Math.min(1000, Math.max(250, Math.round(intervalKm * 0.1)))
}

export const effectiveNextDueMileage = (schedule: ScheduleDueInput): number | null => {
  if (schedule.nextDueMileage !== undefined && schedule.nextDueMileage !== null) {
    return schedule.nextDueMileage
  }
  if (schedule.intervalKm !== undefined && schedule.intervalKm !== null
    && schedule.lastServiceMileage !== undefined && schedule.lastServiceMileage !== null) {
    return schedule.lastServiceMileage + schedule.intervalKm
  }
  return null
}

export const resolveScheduleDue = (schedule: ScheduleDueInput, now = new Date()): ScheduleDue => {
  const nextMileage = effectiveNextDueMileage(schedule)
  if (schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
    return { status: bookcarsTypes.MaintenanceScheduleStatus.Completed, dueByDate: false, dueByMileage: false, dueSoonByMileage: false, kmUntilDue: null, effectiveNextDueMileage: nextMileage }
  }
  // GAP-MAINT-P0-1 — no due date (km-only schedule): the date leg is
  // skipped entirely; the schedule is due only by mileage.
  // R6-34 — the overdue leg compares wall days, not process-local
  // day starts: a schedule due on wall-day Jul 5 is overdue once
  // the wall day turns to Jul 6 — at 00:30 local Jul 6 (23:30Z
  // Jul 5) the process-local day is still Jul 5, so the old
  // comparison missed it by a day.
  const dueByDate = schedule.nextDueDate ? wallDay(schedule.nextDueDate) < wallDay(now) : false
  const odometerKm = schedule.car && typeof schedule.car === 'object' ? schedule.car.odometerKm : undefined
  const dueByMileage = nextMileage !== null && odometerKm !== undefined && odometerKm !== null && odometerKm >= nextMileage
  const kmUntilDue = nextMileage !== null && odometerKm !== undefined && odometerKm !== null
    ? nextMileage - odometerKm
    : null
  const dueSoonByMileage = kmUntilDue !== null && kmUntilDue > 0
    && kmUntilDue <= kmDueSoonThresholdKm(schedule.intervalKm)
  // R7-30 — the 30-day Due leg compared process-local day starts, the
  // same one-day slip as R6-34: a schedule due on wall-day D+30 read
  // "not due" until the local clock caught up. Compare wall days
  // instead (Casablanca): due within the wall day 30 days out.
  const dueSoonWallDay = wallDay(casablancaDayBoundsShifted(now, 30)[0])
  const dueWithin30WallDays = schedule.nextDueDate ? wallDay(schedule.nextDueDate) <= dueSoonWallDay : false
  const status = dueByDate || dueByMileage
    ? bookcarsTypes.MaintenanceScheduleStatus.Overdue
    : dueWithin30WallDays || dueSoonByMileage
      ? bookcarsTypes.MaintenanceScheduleStatus.Due
      : bookcarsTypes.MaintenanceScheduleStatus.Upcoming
  return { status, dueByDate, dueByMileage, dueSoonByMileage, kmUntilDue, effectiveNextDueMileage: nextMileage, odometerKm: odometerKm ?? null }
}

export const isScheduleOverdue = (schedule: ScheduleDueInput, now = new Date()): boolean =>
  resolveScheduleDue(schedule, now).status === bookcarsTypes.MaintenanceScheduleStatus.Overdue

/** Human-readable trigger for the booking-block / restore 409. */
export const overdueTriggerLabel = (due: ScheduleDue, schedule: ScheduleDueInput): string => {
  const parts: string[] = []
  if (due.dueByDate && schedule.nextDueDate) {
    parts.push(`due date ${new Date(schedule.nextDueDate).toISOString().slice(0, 10)} passed`)
  }
  if (due.dueByMileage) {
    parts.push(`odometer ${due.odometerKm} km reached next due ${due.effectiveNextDueMileage} km`)
  }
  return parts.join(' and ')
}

export interface OverdueSchedule {
  id: string
  title: string
  due: ScheduleDue
  trigger: string
}

/**
 * The first overdue (date or mileage) non-completed schedule for a
 * car, evaluated live against the car's current odometer — never the
 * stored status, which is date-only and can be stale. Returns null
 * when no schedule blocks the car.
 */
export const findOverdueSchedule = async (
  supplier: mongoose.Types.ObjectId | string,
  carId: mongoose.Types.ObjectId | string,
  dbSession?: mongoose.ClientSession,
  // 24 Dec 2026 - a fresher reading than the stored car odometer
  // (the handover inspection reading, not yet saved onto the car).
  // The effective odometer is the max of the two: a reading never
  // lowers the evaluation, same monotonic rule as the car update.
  odometerKmOverride?: number | null,
): Promise<OverdueSchedule | null> => {
  const query = MaintenanceSchedule.find({
    supplier,
    car: new mongoose.Types.ObjectId(carId),
    status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
  }).select('title nextDueDate nextDueMileage intervalKm lastServiceMileage status').lean()
  if (dbSession) {
    query.session(dbSession)
  }
  const schedules = await query
  if (schedules.length === 0) {
    return null
  }
  const carQuery = Car.findById(carId).select('odometerKm').lean()
  if (dbSession) {
    carQuery.session(dbSession)
  }
  const car = await carQuery
  const effectiveOdometerKm = effectiveOdometer(car?.odometerKm, odometerKmOverride)
  for (const schedule of schedules) {
    const due = resolveScheduleDue({ ...schedule, car: { odometerKm: effectiveOdometerKm } })
    if (due.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue) {
      return { id: schedule._id.toString(), title: schedule.title, due, trigger: overdueTriggerLabel(due, { ...schedule, car: undefined }) }
    }
  }
  return null
}

/** Max of the stored odometer and a fresher reading; null if neither. */
export const effectiveOdometer = (
  stored?: number | null,
  fresher?: number | null,
): number | null => {
  const values = [stored, fresher].filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  )
  return values.length ? Math.max(...values) : null
}

/**
 * R7-27 (BLOCK) — the first expired document on a car, or null.
 * Labels mirror the expiry reminders in autoReminders.ts (the three
 * date fields first, then the filed documents). A document is expired
 * when its date is in the past; a missing date never blocks. The
 * handover path uses findExpiredDocument; checkBookingAvailability
 * uses the pure check on the car it already fetched.
 * R8-47 (D11) — the expiry day is the LAST VALID day: the
 * comparison is on wall days (the R6-34 idiom,
 * `wallDay(date) < wallDay(now)`), so a document expiring today does
 * not block until tomorrow — the same boundary resolveScheduleDue
 * already uses for schedules due today. The stored dates are
 * date-granularity (midnight), so an instant comparison would have
 * stolen the whole expiry day.
 */
export interface ExpiredDocument {
  label: string
  date: Date
}

export const expiredDocumentOf = (car: {
  insuranceExpiryDate?: Date | string | null,
  technicalInspectionExpiryDate?: Date | string | null,
  vignetteExpiryDate?: Date | string | null,
  gpsExpiryDate?: Date | string | null,
  documents?: Array<{ kind?: string, expiryDate?: Date | string | null }> | null,
} | null | undefined, window?: { from?: Date | string | null, to?: Date | string | null }): ExpiredDocument | null => {
  if (!car) {
    return null
  }
  // R8-47 (D11) — wall-day comparison: the expiry day is the last
  // valid day, so a document expiring today is not expired yet.
  // 26 Dec 2026 adjusted C: with a rental window, a paper expiring
  // DURING the rental blocks too - the car must stay legal until
  // the return day (return ON the expiry day is still legal).
  const todayWallDay = wallDay(new Date())
  const returnWallDay = window?.to ? wallDay(new Date(window.to)) : null
  const blocks = (date: Date): boolean => wallDay(date) < todayWallDay
    || (returnWallDay !== null && wallDay(date) < returnWallDay)
  // Legal papers block; GPS is alert-only (tracking loss does not
  // make the car illegal), so it is deliberately absent here.
  const fields: [string, Date | string | null | undefined][] = [
    ['Insurance', car.insuranceExpiryDate],
    ['Technical inspection', car.technicalInspectionExpiryDate],
    ['Vignette', car.vignetteExpiryDate],
  ]
  for (const [label, value] of fields) {
    if (!value) {
      continue
    }
    const date = new Date(value)
    if (blocks(date)) {
      return { label, date }
    }
  }
  // 21 Dec 2026 - one source of truth per known kind: the car-level
  // expiry field (insurance / technical / vignette) is authoritative
  // when set. An old filed copy of the same kind (e.g. last year's
  // vignette PDF) must not keep blocking after the owner renewed the
  // car-level date. Filed docs still block when no car-level date is
  // set for their kind, and 'other' documents always count.
  const carLevelByKind: Record<string, Date | string | null | undefined> = {
    insurance: car.insuranceExpiryDate,
    technicalInspection: car.technicalInspectionExpiryDate,
    vignette: car.vignetteExpiryDate,
    // GPS filed docs are alert-only too: marking the kind as
    // car-level-covered keeps them out of the blocking loop.
    gps: car.gpsExpiryDate || new Date('2999-01-01'),
  }
  const kindLabels: Record<string, string> = {
    insurance: 'Insurance',
    technicalInspection: 'Technical inspection',
    vignette: 'Vignette',
    gps: 'GPS',
  }
  for (const doc of car.documents || []) {
    if (!doc?.expiryDate) {
      continue
    }
    if (doc.kind && doc.kind in carLevelByKind && carLevelByKind[doc.kind]) {
      continue
    }
    const date = new Date(doc.expiryDate)
    if (blocks(date)) {
      const label = doc.kind
        ? (kindLabels[doc.kind] || `${doc.kind} document`)
        : 'Document'
      return { label, date }
    }
  }
  return null
}

export const findExpiredDocument = async (
  supplier: mongoose.Types.ObjectId | string,
  carId: mongoose.Types.ObjectId | string,
  dbSession?: mongoose.ClientSession,
  window?: { from?: Date | string | null, to?: Date | string | null },
): Promise<ExpiredDocument | null> => {
  const query = Car.findOne({ _id: new mongoose.Types.ObjectId(carId), supplier })
    .select('insuranceExpiryDate technicalInspectionExpiryDate vignetteExpiryDate gpsExpiryDate documents').lean()
  if (dbSession) {
    query.session(dbSession)
  }
  return expiredDocumentOf(await query, window)
}

/**
 * Wave 2 remainder — 2.2. The maintenance re-check at handover: a
 * car must not leave the lot with maintenance overdue, nor with a
 * service that falls due inside the rental window (the car would come
 * back past its service). Returns the blocking schedule — overdue-NOW
 * first, else the earliest due-in-window — or null when nothing
 * blocks the handover. Same live evaluation as findOverdueSchedule
 * (date + mileage legs against the car's current odometer).
 */
export const findBlockingScheduleForHandover = async (
  supplier: mongoose.Types.ObjectId | string,
  carId: mongoose.Types.ObjectId | string,
  from: Date,
  to: Date,
  dbSession?: mongoose.ClientSession,
  // 24 Dec 2026 - the handover inspection odometer reading: the
  // re-check must see the km the car is actually leaving with, not
  // only the stored reading from the last return.
  odometerKmOverride?: number | null,
): Promise<OverdueSchedule | null> => {
  const overdue = await findOverdueSchedule(supplier, carId, dbSession, odometerKmOverride)
  if (overdue) {
    return overdue
  }
  const query = MaintenanceSchedule.find({
    supplier,
    car: new mongoose.Types.ObjectId(carId),
    status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
    // R2-B13 - the query bounds are whole calendar days (same fix as
    // findDueInWindowSchedule): a midnight nextDueDate on the pickup
    // day must be fetched so the live check below can see it.
    // R6-34 — the bounds are the Casablanca wall days, not the
    // process-local day bounds: a schedule due 10:00 local on
    // Jul 5 does not block a rental starting 00:30 local Jul 6.
    nextDueDate: { $ne: null, $gte: casablancaDayBounds(from)[0], $lt: casablancaDayBounds(to)[1] },
  }).select('title nextDueDate nextDueMileage intervalKm lastServiceMileage status').sort({ nextDueDate: 1 }).lean()
  if (dbSession) {
    query.session(dbSession)
  }
  const schedules = await query
  const carQuery = Car.findById(carId).select('odometerKm mileage').lean()
  if (dbSession) {
    carQuery.session(dbSession)
  }
  const car = await carQuery
  for (const schedule of schedules) {
    const due = resolveScheduleDue({ ...schedule, car: { odometerKm: effectiveOdometer(car?.odometerKm, odometerKmOverride) } })
    if (due.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed) {
      return { id: schedule._id.toString(), title: schedule.title, due, trigger: overdueTriggerLabel(due, { ...schedule, car: undefined }) }
    }
  }
  // R7-19 — mileage-during-window leg (mirror findDueInWindowSchedule):
  // a schedule whose due DATE is after `to` is fetched by neither the
  // overdue leg nor the date-window leg above, but its mileage can
  // still be crossed mid-rental. Project the odometer over the window
  // (odometer + effective km/day × rentalDays) and block when it
  // reaches any non-completed schedule's effective next-due mileage.
  // (The early `return null` on an empty date-window fetch is gone:
  // the mileage leg must run even when no schedule falls due by date
  // inside the window.)
  // R13-LIFE-01 (D3) — the effective km/day is the car's own mileage
  // (-1 = unlimited, so the leg is skipped like a null agency rate; a
  // per-car number wins over the agency rate); only a car with no
  // per-car value falls back to the agency rate.
  const settingsQuery = AgencyReturnSettings.findOne({ supplier }).select('includedKmPerDay').lean()
  if (dbSession) {
    settingsQuery.session(dbSession)
  }
  const settings = await settingsQuery
  const rentalDays = Math.max(1, helper.days(from, to))
  const carMileage = typeof car?.mileage === 'number' ? car.mileage : null
  const includedKmPerDay = carMileage === -1 ? null : carMileage ?? (typeof settings?.includedKmPerDay === 'number' ? settings.includedKmPerDay : null)
  const odometerKm = effectiveOdometer(car?.odometerKm, odometerKmOverride)
  const projectedOdometerKm = includedKmPerDay !== null && odometerKm !== null
    ? odometerKm + includedKmPerDay * rentalDays
    : null
  if (projectedOdometerKm !== null) {
    const allQuery = MaintenanceSchedule.find({
      supplier,
      car: new mongoose.Types.ObjectId(carId),
      status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
    }).select('title nextDueDate nextDueMileage intervalKm lastServiceMileage status').sort({ nextDueMileage: 1 }).lean()
    if (dbSession) {
      allQuery.session(dbSession)
    }
    for (const schedule of await allQuery) {
      // resolveScheduleDue against the PROJECTED odometer: a schedule
      // whose mileage will be crossed mid-rental reads Overdue here.
      const due = resolveScheduleDue({ ...schedule, car: { odometerKm: projectedOdometerKm } })
      if (due.dueByMileage) {
        // Trigger wording mirrors findDueInWindowSchedule (the helper
        // this leg mirrors): it names the PROJECTION, not the current
        // odometer, so the handover 409 says the mileage will be
        // crossed during the rental.
        return { id: schedule._id.toString(), title: schedule.title, due, trigger: `projected odometer ${projectedOdometerKm} km reaches next due ${due.effectiveNextDueMileage} km during the rental (${rentalDays} days x ${includedKmPerDay} km/day from ${odometerKm} km)` }
      }
    }
  }
  return null
}
/**
 * 24 Dec 2026 - the maintenance loop closure, shared by every door
 * that completes a service: the schedule "Complete service" action,
 * ticking a schedule Completed in the edit form, and completing a
 * work order. One path, so the next alarm is always created the
 * same way and never twice:
 * - the completed schedule records the service date / reading,
 * - the next schedule rolls forward from the interval (date leg
 *   from intervalDays, km leg from the service reading +
 *   intervalKm; with no reading, from the old due mileage +
 *   intervalKm so a km alarm never silently dies),
 * - an already-active schedule for the same car + type + category
 *   is returned instead of creating a duplicate next alarm,
 * - the car odometer only ever moves forward.
 */
export interface CompletableSchedule {
  _id: mongoose.Types.ObjectId
  supplier: mongoose.Types.ObjectId
  car: mongoose.Types.ObjectId
  type: bookcarsTypes.MaintenanceExpenseType
  category?: mongoose.Types.ObjectId | null
  title: string
  intervalDays?: number
  intervalKm?: number
  lastServiceDate?: Date
  lastServiceMileage?: number
  nextDueDate?: Date
  nextDueMileage?: number
  status: bookcarsTypes.MaintenanceScheduleStatus
  note?: string
  save: (options?: { session?: mongoose.ClientSession }) => Promise<unknown>
}

/** Monotonic car odometer update: a lower reading never lowers it. */
export const updateCarOdometerKm = async (
  carId: mongoose.Types.ObjectId | string,
  odometerKm: number,
  dbSession?: mongoose.ClientSession,
): Promise<void> => {
  if (!Number.isFinite(odometerKm) || odometerKm < 0) {
    return
  }
  await Car.updateOne(
    {
      _id: carId,
      $or: [
        { odometerKm: { $exists: false } },
        { odometerKm: null },
        { odometerKm: { $lt: odometerKm } },
      ],
    },
    { $set: { odometerKm } },
    dbSession ? { session: dbSession } : {},
  )
}

const rolledStatus = (nextDueDate?: Date): bookcarsTypes.MaintenanceScheduleStatus => {
  if (!nextDueDate) {
    return bookcarsTypes.MaintenanceScheduleStatus.Upcoming
  }
  const now = new Date()
  if (wallDay(nextDueDate) < wallDay(now)) {
    return bookcarsTypes.MaintenanceScheduleStatus.Overdue
  }
  if (wallDay(nextDueDate) <= wallDay(casablancaDayBoundsShifted(now, 30)[0])) {
    return bookcarsTypes.MaintenanceScheduleStatus.Due
  }
  return bookcarsTypes.MaintenanceScheduleStatus.Upcoming
}

export const rollForwardSchedule = async (
  schedule: CompletableSchedule,
  serviceDate: Date,
  odometerKm?: number,
  dbSession?: mongoose.ClientSession,
) => {
  if (!schedule.intervalDays && !schedule.intervalKm) {
    return null
  }
  // Idempotency: the next alarm for this car + type + category may
  // already exist (a retry, or another door closed the loop first).
  const existing = await MaintenanceSchedule.findOne({
    _id: { $ne: schedule._id },
    supplier: schedule.supplier,
    car: schedule.car,
    type: schedule.type,
    ...(schedule.category
      ? { category: schedule.category }
      : { category: { $in: [null, undefined] as unknown as mongoose.Types.ObjectId[] } }),
    status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
  }, null, dbSession ? { session: dbSession } : {})
  if (existing) {
    return existing
  }
  const nextDueDate = schedule.intervalDays
    ? new Date(serviceDate.getTime() + schedule.intervalDays * 86400000)
    : undefined
  const previousDueMileage = effectiveNextDueMileage({ ...schedule, car: undefined })
  const nextDueMileage = schedule.intervalKm
    ? (odometerKm !== undefined
      ? odometerKm + schedule.intervalKm
      : previousDueMileage !== null
        ? previousDueMileage + schedule.intervalKm
        : undefined)
    : undefined
  const next = new MaintenanceSchedule({
    supplier: schedule.supplier,
    car: schedule.car,
    type: schedule.type,
    category: schedule.category || undefined,
    title: schedule.title,
    intervalDays: schedule.intervalDays,
    intervalKm: schedule.intervalKm,
    lastServiceDate: serviceDate,
    lastServiceMileage: odometerKm,
    nextDueDate,
    nextDueMileage,
    status: rolledStatus(nextDueDate),
    note: schedule.note,
  })
  await next.save(dbSession ? { session: dbSession } : {})
  return next
}

export const completeScheduleAndRollForward = async (input: {
  schedule: CompletableSchedule
  serviceDate: Date
  odometerKm?: number
  dbSession?: mongoose.ClientSession
}) => {
  const { schedule, serviceDate, odometerKm, dbSession } = input
  schedule.lastServiceDate = serviceDate
  if (odometerKm !== undefined) {
    schedule.lastServiceMileage = odometerKm
  }
  schedule.status = bookcarsTypes.MaintenanceScheduleStatus.Completed
  await schedule.save(dbSession ? { session: dbSession } : {})
  const nextSchedule = await rollForwardSchedule(schedule, serviceDate, odometerKm, dbSession)
  if (odometerKm !== undefined) {
    await updateCarOdometerKm(schedule.car, odometerKm, dbSession)
  }
  return { nextSchedule }
}

export interface WorkOrderScheduleCompletion {
  completedScheduleId?: string
  nextScheduleId?: string
  // More than one active schedule matches car + type and the job
  // carries no explicit link: nothing was closed, the operator
  // must complete the right schedule (or link the job) by hand.
  ambiguous: boolean
}

/**
 * Completing a work order closes its schedule: the explicitly
 * linked one when the job carries a link, otherwise the single
 * active schedule of the same car + type. `alreadyCompletedScheduleId`
 * is the job's own record of a schedule it closed before — a
 * re-completed job never closes the next alarm by mistake.
 */
export const completeScheduleForWorkOrder = async (input: {
  supplier: mongoose.Types.ObjectId | string
  car: mongoose.Types.ObjectId | string
  type: bookcarsTypes.MaintenanceExpenseType
  // 26 Dec 2026 - the job's owner type. Matching order: explicit
  // link, then same car + category, then legacy same car + type.
  // Without the category leg, two custom 'other' schedules on one
  // car (GPS check, headlight polish) would be ambiguous - or
  // worse, the wrong alarm would close.
  categoryId?: string | null
  scheduleId?: string | null
  alreadyCompletedScheduleId?: string | null
  serviceDate: Date
  odometerKm?: number
  dbSession?: mongoose.ClientSession
}): Promise<WorkOrderScheduleCompletion> => {
  const sessionOpt = input.dbSession ? { session: input.dbSession } : {}
  if (input.alreadyCompletedScheduleId) {
    return { completedScheduleId: input.alreadyCompletedScheduleId, ambiguous: false }
  }
  let schedule: InstanceType<typeof MaintenanceSchedule> | null = null
  if (input.scheduleId) {
    schedule = await MaintenanceSchedule.findOne(
      { _id: input.scheduleId, supplier: input.supplier, car: input.car },
      null,
      sessionOpt,
    )
    if (!schedule) {
      return { ambiguous: false }
    }
    if (schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
      return { completedScheduleId: schedule._id.toString(), ambiguous: false }
    }
  } else {
    let candidates = input.categoryId
      ? await MaintenanceSchedule.find({
        supplier: input.supplier,
        car: input.car,
        category: input.categoryId,
        status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
      }, null, sessionOpt)
      : []
    if (candidates.length === 0) {
      // Legacy leg: same car + type. A schedule carrying a DIFFERENT
      // custom category is a different owner type even when the
      // mirror type matches, so it never closes from here; legacy
      // category-less rows and same-category rows still match.
      const byType = await MaintenanceSchedule.find({
        supplier: input.supplier,
        car: input.car,
        type: input.type,
        status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
      }, null, sessionOpt)
      // A custom owner type (GPS) must never close a different
      // custom type's alarm (headlight polish) just because both
      // mirror to 'other': only category-less legacy rows match it.
      // A system type keeps the old reading - an oil job closes the
      // single oil schedule even if that schedule carries a custom
      // category from before types unified.
      let categoryIsCustom = false
      if (input.categoryId) {
        const category = await MaintenanceCategory.findOne(
          { _id: input.categoryId, supplier: input.supplier },
          null,
          sessionOpt,
        ).select('systemKey').lean()
        categoryIsCustom = !!category && !category.systemKey
      }
      candidates = categoryIsCustom
        ? byType.filter((row) => !row.category)
        : byType
    }
    if (candidates.length === 0) {
      return { ambiguous: false }
    }
    if (candidates.length > 1) {
      return { ambiguous: true }
    }
    [schedule] = candidates
  }
  const { nextSchedule } = await completeScheduleAndRollForward({
    schedule: schedule as unknown as CompletableSchedule,
    serviceDate: input.serviceDate,
    odometerKm: input.odometerKm,
    dbSession: input.dbSession,
  })
  return {
    completedScheduleId: schedule._id.toString(),
    nextScheduleId: nextSchedule ? nextSchedule._id.toString() : undefined,
    ambiguous: false,
  }
}
