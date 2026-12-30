import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Car from '../models/Car'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import MaintenanceWorkOrderAudit from '../models/MaintenanceWorkOrderAudit'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import { completeScheduleForWorkOrder, updateCarOdometerKm, WorkOrderScheduleCompletion } from '../utils/maintenanceSchedule'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import { agencySupplierId, isMechanicContext, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { isWorkOrderStale, staleWorkOrderCutoff, workOrderStaleDays } from '../utils/workOrderStale'
import { resolveWorkClassification, SCHEDULE_MONEY_TYPES } from '../utils/maintenanceCategories'
import { DEFAULT_PAGE_SIZE, pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'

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

export const normalizeMaintenanceWorkOrderPayload = (input: bookcarsTypes.UpsertMaintenanceWorkOrderPayload) => {
  const start = strictDate(input.scheduledStart) || new Date(Number.NaN)
  const end = strictDate(input.scheduledEnd) || new Date(Number.NaN)
  const title = strictText(input.title)
  const vendor = strictText(input.vendor)
  const note = strictText(input.note)
  const odometer = strictNumber(input.odometer)
  // 24 Dec 2026 - optional explicit schedule link: undefined = not
  // supplied (leave unchanged on update), null/'' = unlink.
  const schedule = input.schedule === undefined
    ? undefined
    : input.schedule === null || input.schedule === ''
      ? null
      : strictText(input.schedule)
  // 26 Dec 2026 - owner type: undefined = not supplied, null =
  // re-resolve from type, id = that category.
  const category = input.category === undefined
    ? undefined
    : input.category === null || input.category === ''
      ? null
      : strictText(input.category)
  const status = input.status || bookcarsTypes.WorkOrderStatus.Scheduled
  if (!mongoose.isValidObjectId(input.car) || !title || title.length > 200
    || vendor === null || note === null
    || (input.schedule !== undefined && input.schedule !== null && input.schedule !== '' && typeof input.schedule !== 'string')
    || (input.category !== undefined && input.category !== null && input.category !== '' && typeof input.category !== 'string')
    || (category !== undefined && category !== null && !mongoose.isValidObjectId(category))
    || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end
    // Type required in effect, satisfiable via category.
    || (input.type !== undefined
      && !Object.values(bookcarsTypes.MaintenanceExpenseType).includes(input.type))
    || (input.type === undefined && !category)
    || !Object.values(bookcarsTypes.WorkOrderStatus).includes(status)
    || (odometer !== undefined && (!Number.isFinite(odometer) || odometer < 0))
    || (schedule !== undefined && schedule !== null && !mongoose.isValidObjectId(schedule))
    || vendor.length > 160 || note.length > 1000) {
return null
}
  return { car: input.car, title, type: input.type, category, status, scheduledStart: start, scheduledEnd: end, odometer, vendor: vendor as string, note: note as string, schedule }
}

// 24 Dec 2026 - the linked schedule must belong to the same agency
// and car as the job; anything else is a plain 400, never a silent
// cross-car closure.
const scheduleLinkValid = async (scheduleId: string | null | undefined, supplier: mongoose.Types.ObjectId, car: mongoose.Types.ObjectId) => {
  if (!scheduleId) {
    return true
  }
  const schedule = await MaintenanceSchedule.findOne({ _id: scheduleId, supplier, car }).select('_id').lean()
  return !!schedule
}

/**
 * 24 Dec 2026 - completing a job closes the maintenance loop: the
 * linked schedule (or the single active same car + type schedule)
 * is completed and the next interval rolls forward, and the job's
 * odometer reading advances the car (monotonic). Runs only on the
 * transition into Completed (or a job created already completed);
 * the job's completedSchedule marker makes re-saves no-ops.
 */
const closeLoopOnCompletion = async (row: InstanceType<typeof MaintenanceWorkOrder>): Promise<WorkOrderScheduleCompletion> => {
  const serviceDate = row.completedAt || new Date()
  const car = await Car.findById(row.car).select('odometerKm').lean()
  const odometerKm = row.odometer !== undefined && row.odometer !== null
    ? row.odometer
    : (typeof car?.odometerKm === 'number' ? car.odometerKm : undefined)
  const completion = await completeScheduleForWorkOrder({
    supplier: row.supplier,
    car: row.car,
    type: row.type,
    categoryId: row.category ? row.category.toString() : null,
    scheduleId: row.schedule ? row.schedule.toString() : null,
    alreadyCompletedScheduleId: row.completedSchedule ? row.completedSchedule.toString() : null,
    serviceDate,
    odometerKm,
  })
  if (completion.completedScheduleId && !row.completedSchedule) {
    row.completedSchedule = new mongoose.Types.ObjectId(completion.completedScheduleId)
    await row.save()
  }
  if (row.odometer !== undefined && row.odometer !== null) {
    await updateCarOdometerKm(row.car, row.odometer)
  }
  return completion
}

const presentWithCompletion = (row: InstanceType<typeof MaintenanceWorkOrder>, completion?: WorkOrderScheduleCompletion) => ({
  ...row.toObject(),
  ...(completion?.completedScheduleId ? { completedScheduleId: completion.completedScheduleId } : {}),
  ...(completion?.nextScheduleId ? { nextScheduleId: completion.nextScheduleId } : {}),
  ...(completion?.ambiguous ? { scheduleMatchAmbiguous: true } : {}),
})

const carInScope = async (carId: string, supplierId?: string, admin = false) => admin
  ? Car.findById(carId).select('_id supplier')
  : Car.findOne({ _id: carId, supplier: supplierId }).select('_id supplier')

export const list = async (req: Request, res: Response) => {
  try {
    // GH-21 - ?status= filters the stored status; ?stale=true lists
    // only work orders still Scheduled N days after their planned
    // start. Stale implies Scheduled, so it overrides an explicit
    // ?status= rather than AND-ing into an empty set.
    const query: Record<string, unknown> = { ...scope(req) }
    // E2E-B: unknown status/stale filters are 400, never ignored.
    if ((req.query.status !== undefined
      && !Object.values(bookcarsTypes.WorkOrderStatus).includes(req.query.status as bookcarsTypes.WorkOrderStatus))
      || (req.query.stale !== undefined && req.query.stale !== 'true' && req.query.stale !== 'false')) {
      res.status(400).send('Invalid status filter')
      return
    }
    const requestedStatus = String(req.query.status || '').trim()
    if (Object.values(bookcarsTypes.WorkOrderStatus).includes(requestedStatus as bookcarsTypes.WorkOrderStatus)) {
      query.status = requestedStatus
    }
    if (req.query.stale === 'true') {
      query.status = bookcarsTypes.WorkOrderStatus.Scheduled
      query.scheduledStart = { $lt: staleWorkOrderCutoff() }
      // R3-02 — the aging view excludes trashed cars, like the GH-21
      // reminder: a trashed car's job stays Scheduled forever, so
      // without this it would show as stale forever. The plain list is
      // NOT filtered — a trashed car's job is still a historical record
      // there (GH-19 precedent: reminder + stale view only).
      const liveCarIds = (await Car.find({ ...scope(req), deletedAt: null }).select('_id').lean()).map((c) => c._id)
      query.car = { $in: liveCarIds }
    }
    // R29 (gap-hunt #5) - one bounded server page (house paged
    // shape): work orders grow monotonically and never archive.
    // Status/stale filters above run in the query across every
    // page; _id breaks scheduledStart ties. The expense totals
    // aggregate only this page's ids, never the whole history.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send(parsed.error); return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const [totalRows, rows] = await Promise.all([
      MaintenanceWorkOrder.countDocuments(query),
      MaintenanceWorkOrder.find(query).sort({ scheduledStart: 1, createdAt: -1, _id: -1 })
        .skip(paginationSkip(pagination)).limit(pagination.size)
        .populate('car', 'name licensePlate').populate('supplier', 'fullName').populate('category', 'name systemKey active'),
    ])
    // F7 / W3 M-5 — each work order carries the total amount and count
    // of the expenses linked to it, so the UI can show the cost of a
    // job without a second round-trip.
    const totals = await MaintenanceExpense.aggregate([
      { $match: { workOrder: { $in: rows.map((row) => row._id) } } },
      { $group: { _id: '$workOrder', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ])
    const byId = new Map(totals.map((row) => [row._id.toString(), { total: Number(row.total), count: row.count }]))
    // R29 (gap-hunt #3): Mechanic holds ReadExpenses for his own
    // surface, but this list aggregated EVERY expense linked to each
    // job - manager-recorded costs above his own cap and other
    // staff's spend, per car/job. The total key is dropped for
    // mechanic context (absent, not zero, so set-vs-unset stays
    // indistinguishable); expenseCount stays (the delete guard and
    // the row label need it, and a count is not money). Owner /
    // Manager / Accountant / ReadOnly / Admin rows are unchanged.
    const mechanic = isMechanicContext(req.agency)
    res.json(pagedResponse(rows.map((row) => {
      const obj = row.toObject() as unknown as Record<string, unknown>
      const total = byId.get(row._id.toString())
      const stale = isWorkOrderStale(row.status, row.scheduledStart)
      return { ...obj, ...(mechanic ? {} : { expenseTotal: total ? Number(total.total.toFixed(2)) : 0 }), expenseCount: total ? total.count : 0, stale, daysStale: stale ? workOrderStaleDays(row.scheduledStart) : 0 }
    }), totalRows, pagination))
  } catch (err) {
 logger.error(`[workOrder.list] ${tDefault('ERROR')}`, err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const payload = normalizeMaintenanceWorkOrderPayload(req.body as bookcarsTypes.UpsertMaintenanceWorkOrderPayload)
    const supplierId = agencySupplierId(req) || (user?.type === bookcarsTypes.UserType.Admin ? req.body?.supplier : undefined)
    if (!user || !payload || (!mongoose.isValidObjectId(supplierId) && user.type !== bookcarsTypes.UserType.Admin)) {
 res.status(400).send('Invalid work order'); return 
}
    const car = await carInScope(payload.car, supplierId, user.type === bookcarsTypes.UserType.Admin)
    if (!car) {
 res.status(404).send('Vehicle not found'); return 
}
    if (!(await scheduleLinkValid(payload.schedule, car.supplier, car._id))) {
 res.status(400).send('Schedule must belong to the work order vehicle'); return
}
    // 26 Dec 2026 - owner type resolution (category wins, legacy
    // type-only converges). Money types are refused like schedules:
    // assurance/rent are paid in Papers, a garage job of that type
    // completed with a cost would double-count them.
    const classification = await resolveWorkClassification({
      supplierId: car.supplier.toString(),
      categoryId: payload.category || null,
      type: payload.type,
    })
    if (!classification) {
      res.status(400).send('WORK_ORDER_TYPE_NOT_FOUND: This type does not belong to your agency, or it is archived. Pick another type or un-archive it in Manage types.')
      return
    }
    if (SCHEDULE_MONEY_TYPES.includes(classification.type)) {
      res.status(400).send(`SCHEDULE_MONEY_TYPE: ${classification.type} is paid in Papers & recurring money, not as a garage job. Add it there so it is not counted twice.`)
      return
    }
    const resolved = { ...payload, type: classification.type, category: classification.categoryId || undefined }
    const row = await MaintenanceWorkOrder.create({ ...resolved, schedule: payload.schedule || undefined, supplier: car.supplier, completedAt: payload.status === bookcarsTypes.WorkOrderStatus.Completed ? new Date() : undefined })
    const completion = payload.status === bookcarsTypes.WorkOrderStatus.Completed
      ? await closeLoopOnCompletion(row)
      : undefined
    await row.populate([{ path: 'car', select: 'name licensePlate' }, { path: 'supplier', select: 'fullName' }, { path: 'category', select: 'name systemKey active' }])
    res.status(201).json(presentWithCompletion(row, completion))
  } catch (err) {
 logger.error(`[workOrder.create] ${tDefault('ERROR')}`, err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.status(400).send('Invalid work order'); return 
}
    const payload = normalizeMaintenanceWorkOrderPayload(req.body as bookcarsTypes.UpsertMaintenanceWorkOrderPayload)
    const row = await MaintenanceWorkOrder.findOne({ _id: req.params.id, ...scope(req) })
    if (row) await logAdminResourceAccess(req, row.supplier?.toString(), 'maintenance-work-order:access')
    if (!row || !payload) {
 res.status(row ? 400 : 404).send(row ? 'Invalid work order' : 'Not found'); return 
}
    const car = await carInScope(payload.car, row.supplier.toString(), req.user?.type === bookcarsTypes.UserType.Admin)
    if (!car || car.supplier.toString() !== row.supplier.toString()) {
 res.status(400).send('Vehicle must belong to the work order agency'); return 
}
    if (!(await scheduleLinkValid(payload.schedule, row.supplier, car._id))) {
 res.status(400).send('Schedule must belong to the work order vehicle'); return
}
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
      res.status(400).send('WORK_ORDER_TYPE_NOT_FOUND: This type does not belong to your agency, or it is archived. Pick another type or un-archive it in Manage types.')
      return
    }
    if (SCHEDULE_MONEY_TYPES.includes(classification.type) && classification.type !== row.type) {
      res.status(400).send(`SCHEDULE_MONEY_TYPE: ${classification.type} is paid in Papers & recurring money, not as a garage job. Add it there so it is not counted twice.`)
      return
    }
    const wasCompleted = row.status === bookcarsTypes.WorkOrderStatus.Completed
    row.car = car._id; row.title = payload.title; row.type = classification.type; row.category = classification.categoryId ? new mongoose.Types.ObjectId(classification.categoryId) : undefined; row.status = payload.status; row.scheduledStart = payload.scheduledStart; row.scheduledEnd = payload.scheduledEnd; row.odometer = payload.odometer; row.vendor = payload.vendor; row.note = payload.note
    if (payload.schedule !== undefined) {
      row.schedule = payload.schedule ? new mongoose.Types.ObjectId(payload.schedule) : null
    }
    row.completedAt = payload.status === bookcarsTypes.WorkOrderStatus.Completed ? (row.completedAt || new Date()) : undefined
    await row.save()
    // Only the transition into Completed closes the loop; re-saving
    // an already-completed job must not close the next alarm.
    const completion = !wasCompleted && payload.status === bookcarsTypes.WorkOrderStatus.Completed
      ? await closeLoopOnCompletion(row)
      : undefined
    await row.populate([{ path: 'car', select: 'name licensePlate' }, { path: 'supplier', select: 'fullName' }, { path: 'category', select: 'name systemKey active' }])
    res.json(presentWithCompletion(row, completion))
  } catch (err) {
 logger.error(`[workOrder.update] ${tDefault('ERROR')}`, err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const remove = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid work order')
      return
    }
    // GH-09 — mirror the expense remove() pattern (F7 / W3 M-7): a
    // hard delete requires a recorded reason (at least 3 characters)
    // and the audit row is written BEFORE the delete, so the trail
    // survives it (the work order id is kept on the row).
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) {
      res.status(400).send('A reason is required to delete a work order')
      return
    }
    const row = await MaintenanceWorkOrder.findOne({ _id: req.params.id, ...scope(req) }).select('_id supplier')
    if (row) await logAdminResourceAccess(req, row.supplier?.toString(), 'maintenance-work-order:remove')
    if (!row) {
      res.sendStatus(404)
      return
    }
    // A work order with linked expenses cannot be hard-deleted: the
    // expenses (and their payments) would be orphaned with no work
    // order to explain them — the same 409 the expense delete applies
    // to expenses with payments. Remove or unlink the expenses first.
    const expenseCount = await MaintenanceExpense.countDocuments({ workOrder: row._id })
    if (expenseCount > 0) {
      res.status(409).send('This work order has linked expenses and cannot be deleted. Remove or unlink the expenses first.')
      return
    }
    await MaintenanceWorkOrderAudit.create({
      supplier: row.supplier,
      workOrder: row._id,
      action: bookcarsTypes.MaintenanceExpenseAuditAction.Deleted,
      actor: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
      reason,
    })
    await MaintenanceWorkOrder.deleteOne({ _id: row._id })
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[workOrder.remove] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

