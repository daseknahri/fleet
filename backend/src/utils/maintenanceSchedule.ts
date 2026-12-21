import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Car from '../models/Car'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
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
 *   when both are present. There is NO mileage "due soon" state: no
 *   threshold for it exists in the data, so mileage only ever marks
 *   a schedule Overdue, never Due.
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
  effectiveNextDueMileage: number | null
  odometerKm?: number | null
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
    return { status: bookcarsTypes.MaintenanceScheduleStatus.Completed, dueByDate: false, dueByMileage: false, effectiveNextDueMileage: nextMileage }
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
  // R7-30 — the 30-day Due leg compared process-local day starts, the
  // same one-day slip as R6-34: a schedule due on wall-day D+30 read
  // "not due" until the local clock caught up. Compare wall days
  // instead (Casablanca): due within the wall day 30 days out.
  const dueSoonWallDay = wallDay(casablancaDayBoundsShifted(now, 30)[0])
  const dueWithin30WallDays = schedule.nextDueDate ? wallDay(schedule.nextDueDate) <= dueSoonWallDay : false
  const status = dueByDate || dueByMileage
    ? bookcarsTypes.MaintenanceScheduleStatus.Overdue
    : dueWithin30WallDays
      ? bookcarsTypes.MaintenanceScheduleStatus.Due
      : bookcarsTypes.MaintenanceScheduleStatus.Upcoming
  return { status, dueByDate, dueByMileage, effectiveNextDueMileage: nextMileage, odometerKm: odometerKm ?? null }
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
  for (const schedule of schedules) {
    const due = resolveScheduleDue({ ...schedule, car: car ? { odometerKm: car.odometerKm } : null })
    if (due.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue) {
      return { id: schedule._id.toString(), title: schedule.title, due, trigger: overdueTriggerLabel(due, { ...schedule, car: undefined }) }
    }
  }
  return null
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
  documents?: Array<{ kind?: string, expiryDate?: Date | string | null }> | null,
} | null | undefined): ExpiredDocument | null => {
  if (!car) {
    return null
  }
  // R8-47 (D11) — wall-day comparison: the expiry day is the last
  // valid day, so a document expiring today is not expired yet.
  const todayWallDay = wallDay(new Date())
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
    if (wallDay(date) < todayWallDay) {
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
  }
  const kindLabels: Record<string, string> = {
    insurance: 'Insurance',
    technicalInspection: 'Technical inspection',
    vignette: 'Vignette',
  }
  for (const doc of car.documents || []) {
    if (!doc?.expiryDate) {
      continue
    }
    if (doc.kind && doc.kind in carLevelByKind && carLevelByKind[doc.kind]) {
      continue
    }
    const date = new Date(doc.expiryDate)
    if (wallDay(date) < todayWallDay) {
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
): Promise<ExpiredDocument | null> => {
  const query = Car.findOne({ _id: new mongoose.Types.ObjectId(carId), supplier })
    .select('insuranceExpiryDate technicalInspectionExpiryDate vignetteExpiryDate documents').lean()
  if (dbSession) {
    query.session(dbSession)
  }
  return expiredDocumentOf(await query)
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
): Promise<OverdueSchedule | null> => {
  const overdue = await findOverdueSchedule(supplier, carId, dbSession)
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
    const due = resolveScheduleDue({ ...schedule, car: car ? { odometerKm: car.odometerKm } : null })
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
  const odometerKm = typeof car?.odometerKm === 'number' ? car.odometerKm : null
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