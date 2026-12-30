import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Car from '../models/Car'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import MaintenanceScheduleAudit from '../models/MaintenanceScheduleAudit'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import { completeScheduleAndRollForward, CompletableSchedule, resolveScheduleDue, rollForwardSchedule, updateCarOdometerKm } from '../utils/maintenanceSchedule'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { agencySupplierId, logAdminCrossAgencyAccess, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { resolveWorkClassification, SCHEDULE_MONEY_TYPES } from '../utils/maintenanceCategories'
import { DEFAULT_PAGE_SIZE, pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'

export { SCHEDULE_MONEY_TYPES }

// R15 (P2-3) — an admin agency selector is honoured: with a
// selector the scope is that agency only; without one (platform
// route or single-resource call) admin scope stays platform-wide
// and the resource access is audit-logged by the handler.
const scope = (req: Request): Record<string, unknown> => {
  const selected = agencySupplierId(req)
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return selected ? { supplier: selected } : {}
  }
  return { supplier: selected || '000000000000000000000000' }
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())
const dueStatus = (date: Date | undefined, completed?: boolean) => {
  if (completed) {
return bookcarsTypes.MaintenanceScheduleStatus.Completed
}
  // GAP-MAINT-P0-1 — a km-only schedule has no due date: its stored
  // status is Upcoming and the mileage leg (resolveScheduleDue) is
  // what upgrades it live when the odometer crosses.
  if (!date) {
return bookcarsTypes.MaintenanceScheduleStatus.Upcoming
}
  const today = startOfDay(new Date())
  const due = startOfDay(date)
  const soon = new Date(today)
  soon.setDate(soon.getDate() + 30)
  if (due < today) {
return bookcarsTypes.MaintenanceScheduleStatus.Overdue
}
  if (due <= soon) {
return bookcarsTypes.MaintenanceScheduleStatus.Due
}
  return bookcarsTypes.MaintenanceScheduleStatus.Upcoming
}

// E2E-B — strict JSON types (R24/R27 pattern): String()/Number()
// coercion stored "[object Object]" titles, turned intervalDays
// true -> 1 and '30' -> 30, and a numeric date into 1970. Text must
// be a string, numbers JSON numbers, dates ISO strings.
const strictText = (value: unknown): string | null =>
  (value === undefined || value === null ? '' : typeof value === 'string' ? value.trim() : null)
const strictNumber = (value: unknown): number | undefined =>
  (value === undefined || value === null ? undefined : typeof value === 'number' ? value : Number.NaN)
const strictDate = (value: unknown): Date | undefined =>
  (!value ? undefined : typeof value === 'string' ? new Date(value) : new Date(Number.NaN))

export const normalizeMaintenanceSchedulePayload = (input: bookcarsTypes.UpsertMaintenanceSchedulePayload) => {
  const title = strictText(input.title)
  // Next pass - category: undefined = not supplied, null = uncategorised.
  const category = input.category === undefined
    ? undefined
    : input.category === null
      ? null
      : strictText(input.category)
  const note = strictText(input.note)
  const lastDate = strictDate(input.lastServiceDate)
  const requestedDue = strictDate(input.nextDueDate)
  const intervalDays = strictNumber(input.intervalDays)
  const intervalKm = strictNumber(input.intervalKm)
  const lastMileage = strictNumber(input.lastServiceMileage)
  const nextMileage = strictNumber(input.nextDueMileage)
  if (!mongoose.isValidObjectId(input.car) || !title || title.length > 200
    // Type is required in effect, satisfiable via category (the
    // resolver derives the mirror); a sent type must be a real one.
    || (input.type !== undefined
      && !Object.values(bookcarsTypes.MaintenanceExpenseType).includes(input.type))
    || (input.type === undefined && !category)
    || (lastDate && Number.isNaN(lastDate.getTime()))
    || (requestedDue && Number.isNaN(requestedDue.getTime()))
    || (intervalDays !== undefined && (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 3650))
    || (intervalKm !== undefined && (!Number.isInteger(intervalKm) || intervalKm < 1 || intervalKm > 1000000))
    || (lastMileage !== undefined && (!Number.isFinite(lastMileage) || lastMileage < 0))
    || (nextMileage !== undefined && (!Number.isFinite(nextMileage) || nextMileage < 0))
    || (intervalDays === undefined && intervalKm === undefined && !requestedDue)
    || title === null || note === null || note.length > 1000
    || (input.category !== undefined && input.category !== null && typeof input.category !== 'string')
    || (category !== undefined && category !== null && !mongoose.isValidObjectId(category))) {
return null
}
  // GAP-MAINT-P0-1 — do NOT default a km-only schedule's due date to
  // today: that made the reminder fire once at creation (nothing due)
  // and never when the odometer crossed. A km-only schedule carries
  // no due date; the mileage leg governs it. (The validation above
  // still requires at least one interval or an explicit due date.)
  const nextDueDate = requestedDue || (lastDate && intervalDays ? new Date(lastDate.getTime() + intervalDays * 86400000) : undefined)
  if (nextDueDate && Number.isNaN(nextDueDate.getTime())) {
return null
}
  const status = input.status === bookcarsTypes.MaintenanceScheduleStatus.Completed
    ? bookcarsTypes.MaintenanceScheduleStatus.Completed
    : dueStatus(nextDueDate)
  return { car: input.car, title: title as string, type: input.type, intervalDays, intervalKm, lastServiceDate: lastDate, lastServiceMileage: lastMileage, nextDueDate, nextDueMileage: nextMileage, status, note: note as string, ...(category !== undefined ? { category } : {}) }
}

const carInScope = async (carId: string, supplierId?: string, admin = false) => admin
  ? Car.findById(carId).select('_id supplier')
  : Car.findOne({ _id: carId, supplier: supplierId }).select('_id supplier')

const present = (row: env.MaintenanceSchedule) => {
  const item = row.toObject ? row.toObject() : row
  // F7 / W3 M-4 — the live status merges the date leg and the mileage
  // leg (utils/maintenanceSchedule.ts): the stored status is date-only
  // and can be stale, so the payload always carries the merged status
  // plus whether mileage is the trigger. Completed stays Completed.
  const due = resolveScheduleDue(item as unknown as Parameters<typeof resolveScheduleDue>[0])
  item.status = due.status
  ;(item as unknown as Record<string, unknown>).dueByMileage = due.dueByMileage
  ;(item as unknown as Record<string, unknown>).dueSoonByMileage = due.dueSoonByMileage
  ;(item as unknown as Record<string, unknown>).kmUntilDue = due.kmUntilDue
  ;(item as unknown as Record<string, unknown>).effectiveNextDueMileage = due.effectiveNextDueMileage
  return item
}

export const list = async (req: Request, res: Response) => {
  try {
    // GH-18 - filter the PRESENTED (live-merged) status, not the stored
    // one: the stored status is date-only and can be stale, so a
    // schedule the list shows as Due was invisible to ?status=due.
    // No writes on a GET: the merged status is never persisted here.
    // E2E-B: an unknown status filter used to be silently ignored
    // (200 with every row) — refuse it like the finance lists do.
    if (req.query.status !== undefined
      && !Object.values(bookcarsTypes.MaintenanceScheduleStatus).includes(req.query.status as bookcarsTypes.MaintenanceScheduleStatus)) {
      res.status(400).send('Invalid status filter')
      return
    }
    const requestedStatus = String(req.query.status || '').trim()
    const validStatus = Object.values(bookcarsTypes.MaintenanceScheduleStatus).includes(requestedStatus as bookcarsTypes.MaintenanceScheduleStatus)
      ? requestedStatus as bookcarsTypes.MaintenanceScheduleStatus
      : undefined
    // R29 (gap-hunt #5) - one bounded server page (house paged
    // shape): completed schedules accumulate forever. Without a
    // status filter the page is cut in Mongo (countDocuments
    // total, _id tie-break). With one, GH-18 still rules: the
    // filter is the PRESENTED live-merged status, which the stored
    // date-only status cannot answer, so scoped rows are presented
    // and filtered first, then the page is sliced with a truthful
    // total. Either way the response is one bounded page.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send(parsed.error); return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const sort = { nextDueDate: 1, createdAt: -1, _id: -1 } as const
    if (!validStatus) {
      const [total, rows] = await Promise.all([
        MaintenanceSchedule.countDocuments(scope(req)),
        MaintenanceSchedule.find(scope(req)).sort(sort)
          .skip(paginationSkip(pagination)).limit(pagination.size)
          .populate('car', 'name licensePlate odometerKm').populate('supplier', 'fullName').populate('category', 'name color systemKey active'),
      ])
      res.json(pagedResponse(rows.map(present), total, pagination))
      return
    }
    const rows = await MaintenanceSchedule.find(scope(req)).sort(sort).populate('car', 'name licensePlate odometerKm').populate('supplier', 'fullName').populate('category', 'name color systemKey active')
    const filtered = rows.map(present).filter((row) => row.status === validStatus)
    const start = paginationSkip(pagination)
    res.json(pagedResponse(filtered.slice(start, start + pagination.size), filtered.length, pagination))
  } catch (err) {
 logger.error('[maintenanceSchedule.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

/**
 * 25 Dec 2026 (maint money/dup): schedule money-types refused via
 * API. Loan/insurance/vignette/rent/salaries are money, paid in
 * Papers & recurring money — a schedule of those types completed with a
 * cost double-counts them (the admin type list already excludes
 * them; the shared enum still allowed them server-side). Visite
 * stays: it is work (its fee is the recurring payment). Update only
 * refuses changing INTO a money type, so a legacy money schedule
 * can still be edited/completed and wound down.
 */
const scheduleMoneyTypeRefusal = (type: bookcarsTypes.MaintenanceExpenseType): string =>
  `SCHEDULE_MONEY_TYPE: ${type} is paid in Papers & recurring money, not as a maintenance schedule. Add it there so it is not counted twice.`

export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const payload = normalizeMaintenanceSchedulePayload(req.body as bookcarsTypes.UpsertMaintenanceSchedulePayload)
    const supplierId = agencySupplierId(req) || (user?.type === bookcarsTypes.UserType.Admin ? req.body?.supplier : undefined)
    if (!user || !payload || (!mongoose.isValidObjectId(supplierId) && user.type !== bookcarsTypes.UserType.Admin)) {
 res.status(400).send('Invalid maintenance schedule'); return
}
    const car = await carInScope(payload.car, supplierId, user.type === bookcarsTypes.UserType.Admin)
    if (!car) {
 res.status(404).send('Vehicle not found'); return
}
    // 26 Dec 2026 - resolve the owner type first (category wins;
    // legacy type-only converges onto its system category), then
    // refuse money types however they arrived - a schedule of
    // assurance/rent completed with a cost double-counts Papers.
    const classification = await resolveWorkClassification({
      supplierId: car.supplier.toString(),
      categoryId: payload.category || null,
      type: payload.type,
    })
    if (!classification) {
      res.status(400).send('SCHEDULE_TYPE_NOT_FOUND: This type does not belong to your agency, or it is archived. Pick another type or un-archive it in Manage types.')
      return
    }
    if (SCHEDULE_MONEY_TYPES.includes(classification.type)) {
 res.status(400).send(scheduleMoneyTypeRefusal(classification.type)); return
}
    const resolved = { ...payload, type: classification.type, category: classification.categoryId }
    // Wave 2.11 fix — the admin reached this car without a selector;
    // audit the access with the car's agency.
    if (user?.type === bookcarsTypes.UserType.Admin) {
      await logAdminCrossAgencyAccess(req, [car.supplier.toString()], 'maintenance-schedule:create')
    }
    // GH-20 - one active schedule per car + type + category: a second
    // live plan for the same service would double-notify and double-block.
    // Completed schedules are finished plans and do not count.
    // 24 Dec 2026 - the duplicate guard protects live plans: a
    // schedule created already Completed is history, and its
    // roll-forward below reuses the live plan instead of doubling it.
    const duplicate = payload.status === bookcarsTypes.MaintenanceScheduleStatus.Completed
      ? null
      : await MaintenanceSchedule.findOne({
        supplier: car.supplier,
        car: car._id,
        type: resolved.type,
        // A legacy twin (same type, category still null) collides
        // with its system category - convergence must not let the
        // same alarm exist twice under two identities.
        ...(classification.systemKey
          ? { $or: [{ category: new mongoose.Types.ObjectId(resolved.category as string) }, { category: { $in: [null, undefined] as unknown as mongoose.Types.ObjectId[] } }] }
          : { category: new mongoose.Types.ObjectId(resolved.category as string) }),
        status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
      }).select('_id').lean()
    if (duplicate) {
      res.status(409).send('An active schedule already exists for this vehicle with the same type and category')
      return
    }
    const row = await MaintenanceSchedule.create({ ...resolved, supplier: car.supplier })
    if (row.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
      // Manual completion at creation rolls the next alarm forward,
      // same idempotent path as every other completion door.
      const serviceDate = row.lastServiceDate || new Date()
      await rollForwardSchedule(row as unknown as CompletableSchedule, serviceDate, row.lastServiceMileage)
      if (row.lastServiceMileage !== undefined && row.lastServiceMileage !== null) {
        await updateCarOdometerKm(row.car, row.lastServiceMileage)
      }
    }
    await row.populate([{ path: 'car', select: 'name licensePlate odometerKm' }, { path: 'supplier', select: 'fullName' }, { path: 'category', select: 'name color systemKey active' }])
    res.status(201).json(present(row))
  } catch (err) {
 logger.error('[maintenanceSchedule.create]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.status(400).send('Invalid maintenance schedule'); return
}
    const payload = normalizeMaintenanceSchedulePayload(req.body as bookcarsTypes.UpsertMaintenanceSchedulePayload)
    const row = await MaintenanceSchedule.findOne({ _id: req.params.id, ...scope(req) })
    if (row) {
await logAdminResourceAccess(req, row.supplier?.toString(), 'maintenance-schedule:access')
}
    if (!row || !payload) {
 res.status(row ? 400 : 404).send(row ? 'Invalid maintenance schedule' : 'Not found'); return
}
    const car = await carInScope(payload.car, row.supplier.toString(), req.user?.type === bookcarsTypes.UserType.Admin)
    if (!car || car.supplier.toString() !== row.supplier.toString()) {
 res.status(400).send('Vehicle must belong to the schedule agency'); return
}
    // 26 Dec 2026 - owner type resolution. Omitting the category
    // while the type is unchanged keeps the current type (legacy
    // amount/date edits must not strip a custom type); sending null
    // re-resolves from type. Archived current type stays editable.
    const currentCategoryId = row.category ? row.category.toString() : null
    const keepCurrentType = payload.category === undefined
      && !!currentCategoryId
      && (payload.type === undefined || payload.type === row.type)
    const classification = await resolveWorkClassification({
      supplierId: row.supplier.toString(),
      categoryId: keepCurrentType ? currentCategoryId : payload.category || null,
      type: payload.type,
      currentCategoryId,
    })
    if (!classification) {
      res.status(400).send('SCHEDULE_TYPE_NOT_FOUND: This type does not belong to your agency, or it is archived. Pick another type or un-archive it in Manage types.')
      return
    }
    // Money refusal: changing INTO a money type (by type or by
    // picking its system category) is refused; a legacy money
    // schedule keeping its type can still be edited and wound down.
    if (SCHEDULE_MONEY_TYPES.includes(classification.type) && classification.type !== row.type) {
 res.status(400).send(scheduleMoneyTypeRefusal(classification.type)); return
}
    const resolved = { ...payload, type: classification.type, category: classification.categoryId }
    // GH-20 - same guard as create(): the merged car/type/category
    // (payload wins, row keeps what the payload omits) must not match
    // another active schedule. The row itself is excluded.
    const nextCar = car._id
    const nextType = resolved.type
    const nextCategory = resolved.category
    // 24 Dec 2026 - a save that lands on Completed cannot double a
    // live plan (the successor alarm is supposed to be live), so
    // the guard only runs when the result stays active. Without
    // this, re-saving a completed schedule after its roll-forward
    // 409ed against its own successor.
    const duplicate = payload.status === bookcarsTypes.MaintenanceScheduleStatus.Completed
      ? null
      : await MaintenanceSchedule.findOne({
        _id: { $ne: row._id },
        supplier: row.supplier,
        car: nextCar,
        type: nextType,
        ...(classification.systemKey
          ? { $or: [{ category: new mongoose.Types.ObjectId(nextCategory as string) }, { category: { $in: [null, undefined] as unknown as mongoose.Types.ObjectId[] } }] }
          : { category: new mongoose.Types.ObjectId(nextCategory as string) }),
        status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
      }).select('_id').lean()
    if (duplicate) {
      res.status(409).send('An active schedule already exists for this vehicle with the same type and category')
      return
    }
    const wasCompleted = row.status === bookcarsTypes.MaintenanceScheduleStatus.Completed
    // The edit form does not send last-service fields; keep the
    // recorded ones instead of wiping them on every save.
    const previousLastServiceDate = row.lastServiceDate
    const previousLastServiceMileage = row.lastServiceMileage
    Object.assign(row, resolved, { car: car._id })
    if (payload.lastServiceDate === undefined && previousLastServiceDate) {
      row.lastServiceDate = previousLastServiceDate
    }
    if (payload.lastServiceMileage === undefined && previousLastServiceMileage !== undefined) {
      row.lastServiceMileage = previousLastServiceMileage
    }
    await row.save()
    if (!wasCompleted && row.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
      // Ticking Completed in the edit form closes the loop exactly
      // like Complete service: next alarm from the interval, car
      // odometer advanced (monotonic). Transition-only, so a
      // re-save never rolls a second next schedule.
      const serviceDate = payload.lastServiceDate ? new Date(payload.lastServiceDate) : new Date()
      row.lastServiceDate = serviceDate
      // R8 (2026-12-29): the edit form sends no service reading, so
      // lastServiceMileage is the PREVIOUS service - rolling the
      // successor from it put the next due in the past whenever the
      // car had already crossed it (51,000 km car, 40,000 + 10,000
      // schedule: successor due 50,000, immediately overdue, car
      // still blocked after the service). This door's service
      // reading is the car's current odometer, never below the
      // recorded last service (complete-service's monotonic rule).
      const carRow = await Car.findById(row.car).select('odometerKm').lean()
      const serviceMileage = Math.max(row.lastServiceMileage || 0, carRow?.odometerKm || 0) || undefined
      if (serviceMileage !== undefined) {
        row.lastServiceMileage = serviceMileage
      }
      await row.save()
      await rollForwardSchedule(row as unknown as CompletableSchedule, serviceDate, serviceMileage)
      if (serviceMileage !== undefined) {
        await updateCarOdometerKm(row.car, serviceMileage)
      }
    }
    await row.populate([{ path: 'car', select: 'name licensePlate odometerKm' }, { path: 'supplier', select: 'fullName' }, { path: 'category', select: 'name color systemKey active' }])
    res.json(present(row))
  } catch (err) {
 logger.error('[maintenanceSchedule.update]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

// GAP-MAINT-P0-2 — run a function inside a transaction when the
// topology supports one (same check as bookingReservationHelper),
// otherwise run it plain. The maintenance loop closes atomically
// only on a replica set; on a standalone the steps still run in
// order, just without the all-or-nothing guarantee.
const runInTransaction = async <T>(fn: (session?: mongoose.ClientSession) => Promise<T>): Promise<T> => {
  const client = mongoose.connection.getClient() as unknown as { topology?: { description?: { type?: string } } } | null
  const topologyType = client?.topology?.description?.type
  if (topologyType && topologyType !== 'Single' && topologyType !== 'Unknown') {
    return mongoose.connection.transaction(fn)
  }
  return fn()
}

/**
 * GAP-MAINT-P0-2 — one "Complete service" action that closes the
 * maintenance loop in a single call:
 * - closes the linked work order (if one is given) with the service
 *   date and odometer,
 * - records the service date + odometer on the schedule and marks it
 *   Completed,
 * - rolls the next interval forward as a new schedule (date leg from
 *   intervalDays, mileage leg from intervalKm + the service reading),
 * - updates the car's odometer to the service reading.
 * A km-interval schedule requires the odometer reading, because the
 * next due mileage cannot be computed without it. Completing an
 * already-completed schedule, or a cancelled work order, is a 409.
 * Returns `{ schedule, nextSchedule }` (nextSchedule is null when
 * the schedule has no interval to roll forward).
 */
export const completeService = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.status(400).send('Invalid maintenance schedule'); return
}
    const body = req.body as bookcarsTypes.CompleteServicePayload
    const workOrderId = typeof body.workOrderId === 'string' && mongoose.isValidObjectId(body.workOrderId) ? body.workOrderId : undefined
    const serviceDate = body.serviceDate ? strictDate(body.serviceDate) as Date : new Date()
    const odometerKm = body.odometerKm === undefined || body.odometerKm === null ? undefined : (typeof body.odometerKm === 'number' ? body.odometerKm : NaN)
    const note = strictText(body.note)
    if (Number.isNaN(serviceDate.getTime())
      || (odometerKm !== undefined && (!Number.isFinite(odometerKm) || odometerKm < 0))
      || note === null || note.length > 1000) {
 res.status(400).send('Invalid service record'); return
}

    const row = await MaintenanceSchedule.findOne({ _id: req.params.id, ...scope(req) })
    if (row) {
await logAdminResourceAccess(req, row.supplier?.toString(), 'maintenance-schedule:access')
}
    if (!row) {
 res.status(404).send('Not found'); return
}
    if (row.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
 res.status(409).send('Schedule already completed'); return
}
    if (row.intervalKm && odometerKm === undefined) {
 res.status(400).send('Odometer reading is required for this schedule'); return
}
    // Odometer monotonic: a service reading below the car's known
    // reading (or the last service) is a typo, not a fact - it
    // would set the next due in the past and re-block the car.
    if (odometerKm !== undefined) {
      const carRow = await Car.findById(row.car).select('odometerKm').lean()
      const floor = Math.max(carRow?.odometerKm || 0, row.lastServiceMileage || 0)
      if (odometerKm < floor) {
        res.status(409).send(`ODOMETER_MONOTONIC: The odometer is already ${floor} km; a service at ${odometerKm} km cannot be recorded. Enter the current reading or higher.`)
        return
      }
    }

    const result = await runInTransaction(async (session): Promise<
      | { error: 404 | 409, message: string }
      | { error: null, schedule: env.MaintenanceSchedule, nextSchedule: env.MaintenanceSchedule | null }
    > => {
      const sessionOpt = session ? { session } : {}

      let workOrder: env.MaintenanceWorkOrder | null = null
      if (workOrderId) {
        workOrder = await MaintenanceWorkOrder.findOne({ _id: workOrderId, supplier: row.supplier, car: row.car }, null, sessionOpt)
        if (!workOrder) {
          return { error: 404, message: 'Work order not found' }
        }
        if (workOrder.status === bookcarsTypes.WorkOrderStatus.Cancelled) {
          return { error: 409, message: 'Work order is cancelled' }
        }
        // 24 Dec 2026 - a job completed through the work-order door
        // (or before that door closed the loop) must not block
        // closing its schedule here: only a job that already closed
        // a DIFFERENT schedule is a conflict. An already-completed
        // job keeps its own completedAt / odometer facts.
        if (workOrder.completedSchedule
          && workOrder.completedSchedule.toString() !== row._id.toString()) {
          return { error: 409, message: 'Work order already completed another schedule' }
        }
        if (workOrder.status !== bookcarsTypes.WorkOrderStatus.Completed) {
          workOrder.status = bookcarsTypes.WorkOrderStatus.Completed
          workOrder.completedAt = serviceDate
          if (odometerKm !== undefined) {
            workOrder.odometer = odometerKm
          }
        }
        if (note) {
          workOrder.note = workOrder.note ? `${workOrder.note}\n${note}` : note
        }
        workOrder.completedSchedule = row._id
        if (!workOrder.schedule) {
          workOrder.schedule = row._id
        }
        await workOrder.save(sessionOpt)
      }

      // Shared loop closure (24 Dec 2026): completes the schedule,
      // rolls the next alarm forward (category copied, duplicate
      // next reused instead of doubled) and advances the car
      // odometer monotonically - a lower service reading no longer
      // rewinds the car.
      const { nextSchedule } = await completeScheduleAndRollForward({
        schedule: row as unknown as CompletableSchedule,
        serviceDate,
        odometerKm,
        dbSession: session,
      })

      return {
        error: null,
        schedule: row,
        nextSchedule: nextSchedule as unknown as env.MaintenanceSchedule | null,
      }
    })

    if (result.error) {
 res.status(result.error).send(result.message); return
}
    res.json({ schedule: present(result.schedule), nextSchedule: result.nextSchedule ? present(result.nextSchedule) : null })
  } catch (err) {
 logger.error('[maintenanceSchedule.completeService]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const remove = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.status(400).send('Invalid maintenance schedule'); return
}
    // GH-09 — mirror the expense remove() pattern (F7 / W3 M-7): a
    // hard delete requires a recorded reason (at least 3 characters)
    // and the audit row is written BEFORE the delete, so the trail
    // survives it (the schedule id is kept on the row). A schedule
    // has no payments or linked expenses to guard — nothing
    // references a schedule — so there is no 409 leg here (unlike
    // the work-order delete, which refuses when expenses exist).
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) {
      res.status(400).send('A reason is required to delete a maintenance schedule')
      return
    }
    // 24 Dec 2026 (Track B) — deleting a schedule instantly unblocks
    // its car for booking, so it is an Owner/Manager act, not a
    // ManageExpenses act: Mechanic/Accountant (who hold
    // ManageExpenses) can no longer delete the overdue alarm away.
    // Platform admin and the supplier-owner carry the Owner role in
    // req.agency (agencyAuthorization), so they pass.
    const role = req.agency?.role
    if (role !== bookcarsTypes.AgencyRole.Owner && role !== bookcarsTypes.AgencyRole.Manager) {
      res.status(403).send('SCHEDULE_DELETE_FORBIDDEN: Only the owner or manager can delete a maintenance schedule.')
      return
    }
    const row = await MaintenanceSchedule.findOne({ _id: req.params.id, ...scope(req) }).select('_id supplier car title type status nextDueDate nextDueMileage')
    if (row) {
await logAdminResourceAccess(req, row.supplier?.toString(), 'maintenance-schedule:remove')
}
    if (!row) {
 res.sendStatus(404); return
}
    await MaintenanceScheduleAudit.create({
      supplier: row.supplier,
      schedule: row._id,
      action: bookcarsTypes.MaintenanceExpenseAuditAction.Deleted,
      actor: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
      reason,
      // Snapshot what was deleted, so the trail alone can rebuild
      // the alarm that was removed (car, service, due state).
      changes: [
        { field: 'title', before: row.title, after: null },
        { field: 'car', before: row.car ? row.car.toString() : null, after: null },
        { field: 'type', before: row.type, after: null },
        { field: 'status', before: row.status, after: null },
        { field: 'nextDueDate', before: row.nextDueDate ? new Date(row.nextDueDate).toISOString() : null, after: null },
        { field: 'nextDueMileage', before: row.nextDueMileage ?? null, after: null },
      ],
    })
    await MaintenanceSchedule.deleteOne({ _id: row._id })
    res.sendStatus(200)
  } catch (err) {
 logger.error('[maintenanceSchedule.remove]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}
