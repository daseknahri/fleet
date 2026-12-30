import { sendCaughtError } from '../utils/httpError'
import { createHash } from 'crypto'
import { Request, Response } from 'express'
import { sendApiError, tForRequest } from '../utils/apiError'
import path from 'node:path'
import asyncFs from 'node:fs/promises'
import { nanoid } from 'nanoid'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Car from '../models/Car'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceCategory from '../models/MaintenanceCategory'
import MaintenanceExpenseAudit from '../models/MaintenanceExpenseAudit'
import MaintenanceExpensePayment from '../models/MaintenanceExpensePayment'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import Booking from '../models/Booking'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import RecurringObligation from '../models/RecurringObligation'
import CashMovement from '../models/CashMovement'
import CashSession from '../models/CashSession'
import { linkExpensePaymentToBank, linkExpensePaymentToCash, recomputeExpensePaid, reverseExpensePaymentMovement } from '../utils/expensePayment'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { AgencyPermission, MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS, MECHANIC_EXPENSE_CAP, agencySupplierId, hasAgencyPermission, isMechanicContext, logAdminCrossAgencyAccess, mechanicAggregateExceeded, mechanicExpenseCapExceeded } from '../utils/agencyAuthorization'
import { contentMatchesExtension } from '../utils/fileContent'
import * as helper from '../utils/helper'
import { DEFAULT_PAGE_SIZE, parsePagination, pagedResponse, paginationSkip } from '../utils/pagination'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { expenseAlreadyPaid, isBankLikeExpenseMethod, isExpenseAmountBelowPaid, isExpenseOverpay } from '../utils/expensePaymentCap'
import { backfillExpenseCategories, resolveExpenseClassification } from '../utils/maintenanceCategories'
import { syncCarPaperObligations } from '../utils/carPaperObligations'
import { identityKeyFor, scopeForCar } from '../utils/recurringObligations'

const getScope = (req: Request): Record<string, unknown> => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return {}
  }
  return { supplier: agencySupplierId(req) || '000000000000000000000000' }
}

// Full-proc B: per-expense payment lock. Two concurrent payments
// (different idempotency keys, two staff) both read the same
// already-paid total and both passed the overpay cap, paying the
// bill twice. Serialise recordPayment per expense in-process (the
// agent-settle / cash-lock pattern); the cap re-checks inside.
const expensePaymentLocks = new Map<string, Promise<unknown>>()
export const withExpensePaymentLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
  const previous = expensePaymentLocks.get(key) || Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
 release = resolve 
})
  expensePaymentLocks.set(key, previous.then(() => current))
  await previous
  try {
    return await fn()
  } finally {
    release()
    if (expensePaymentLocks.get(key) === current) {
expensePaymentLocks.delete(key)
}
  }
}

/**
 * GA-PAR-16 — derived payment status: computed in payloads, never
 * stored. paid when paidAmount >= amount; partial when
 * 0 < paidAmount < amount; unpaid when paidAmount is 0 or null
 * (null = untracked/legacy).
 */
export const expensePaymentStatus = (amount: number, paidAmount?: number | null): bookcarsTypes.MaintenanceExpensePaymentStatus => {
  if (paidAmount === undefined || paidAmount === null || paidAmount <= 0) {
    return bookcarsTypes.MaintenanceExpensePaymentStatus.Unpaid
  }
  return paidAmount >= amount
    ? bookcarsTypes.MaintenanceExpensePaymentStatus.Paid
    : bookcarsTypes.MaintenanceExpensePaymentStatus.Partial
}

/** Serialize an expense document/populated object with the GA-PAR-16 derived fields. */
export const withPaymentState = (expense: unknown): Record<string, unknown> => {
  const obj = (typeof (expense as { toObject?: unknown })?.toObject === 'function'
    ? (expense as { toObject: () => Record<string, unknown> }).toObject()
    : { ...(expense as Record<string, unknown>) })
  const paidAmount = obj.paidAmount === undefined || obj.paidAmount === null ? null : Number(obj.paidAmount)
  // The stored idempotency key is a supplier-namespaced hash; it is
  // an internal dedupe token, never part of the API payload.
  delete obj.idempotencyKey
  delete obj.identityKey
  const carId = obj.car && typeof obj.car === 'object'
    ? String((obj.car as { _id?: unknown })._id || '')
    : String(obj.car || '')
  return {
    ...obj,
    car: obj.car === undefined ? null : obj.car,
    paidAmount,
    paymentStatus: expensePaymentStatus(Number(obj.amount || 0), paidAmount),
    // Simple model: a plain expense is Fixed (one-time); period
    // bills keep their obligation's chip via the due read, so only
    // stamp Fixed on non-recurring rows.
    scope: obj.scope || scopeForCar(carId || undefined),
    expenseKind: obj.recurringKey ? undefined : bookcarsTypes.ExpenseKind.Fixed,
  }
}

// E2E-B — strict JSON types (R24/R27 pattern): String() coercion
// stored "[object Object]" vendor/note text and a numeric date
// became 1970. Text must be a string, dates ISO strings.
const strictText = (value: unknown): string | null =>
  (value === undefined || value === null ? '' : typeof value === 'string' ? value.trim() : null)
const strictDate = (value: unknown): Date =>
  (typeof value === 'string' && value ? new Date(value) : new Date(Number.NaN))

export const normalizeMaintenanceExpensePayload = (payload: bookcarsTypes.UpsertMaintenanceExpensePayload) => {
  const date = strictDate(payload.date)
  const amount = typeof payload.amount === 'number' && Number.isFinite(payload.amount) ? Math.round(payload.amount * 100) / 100 : NaN
  const mileage = payload.mileage === undefined || payload.mileage === null ? undefined : (typeof payload.mileage === 'number' ? payload.mileage : NaN)
  const vendor = strictText(payload.vendor)
  const note = strictText(payload.note)
  const receipt = payload.receipt === null ? null : (payload.receipt === undefined ? undefined : strictText(payload.receipt))
  // GA-PAR-16: car is OPTIONAL (absent/null/'' = general expense).
  const carRaw = payload.car === null || payload.car === undefined ? '' : strictText(payload.car)
  const car = carRaw === '' ? undefined : carRaw
  // GA-PAR-16: paidAmount — undefined = not supplied, null = untracked,
  // otherwise a number that must satisfy 0 <= paidAmount <= amount.
  // F7 / W3 M-2: a NUMBER here is rejected by create/update before
  // normalizePayload is reached (see rejectDeclaredPaidAmount) — paid
  // amounts are recorded only via the payment endpoint, backed by a
  // MaintenanceExpensePayment record. null/undefined still flow through.
  const paidAmount = payload.paidAmount === undefined
    ? undefined
    : payload.paidAmount === null
      ? null
      : (typeof payload.paidAmount === 'number' ? payload.paidAmount : NaN)
  // F7 / W3 M-5: workOrder — undefined = not supplied, null = unlink,
  // otherwise an id validated by the caller (must exist, belong to the
  // expense's agency, and to the expense's car when it has one).
  const workOrder = payload.workOrder === undefined
    ? undefined
    : payload.workOrder === null
      ? null
      : strictText(payload.workOrder)
  // Next pass - category: undefined = not supplied, null = uncategorised,
  // otherwise an id (validated by the caller against the agency).
  // Car-Pro R2 — booking (contract link): undefined = not supplied,
  // null = unlink, otherwise an id validated by the caller (same
  // agency, same car when one is chosen).
  const booking = payload.booking === undefined
    ? undefined
    : payload.booking === null
      ? null
      : strictText(payload.booking)
  const category = payload.category === undefined
    ? undefined
    : payload.category === null
      ? null
      : strictText(payload.category)
  const identity = strictText(payload.identity)

  if (vendor === null || note === null || receipt === null || carRaw === null
    || (payload.workOrder !== undefined && payload.workOrder !== null && typeof payload.workOrder !== 'string')
    || (payload.category !== undefined && payload.category !== null && typeof payload.category !== 'string')
    || (payload.booking !== undefined && payload.booking !== null && typeof payload.booking !== 'string')
    || (booking !== undefined && booking !== null && !mongoose.isValidObjectId(booking))
    || (car !== undefined && !mongoose.isValidObjectId(car))
    || (workOrder !== undefined && workOrder !== null && !mongoose.isValidObjectId(workOrder))
    || (category !== undefined && category !== null && !mongoose.isValidObjectId(category))
    || Number.isNaN(date.getTime())
    // Merge: category is the classification; type is optional and
    // only validated when a legacy client still sends it.
    || identity === null || identity.length > 120
    || (payload.scope !== undefined
      && !Object.values(bookcarsTypes.ExpenseScope).includes(payload.scope))
    || (payload.expenseKind !== undefined
      && !Object.values(bookcarsTypes.ExpenseKind).includes(payload.expenseKind))
    || (payload.type !== undefined && !Object.values(bookcarsTypes.MaintenanceExpenseType).includes(payload.type))
    || !Number.isFinite(amount)
    || amount <= 0
    || exceedsMoneyCeiling(amount, env.BASE_CURRENCY)
    || (paidAmount !== undefined && paidAmount !== null && (!Number.isFinite(paidAmount) || paidAmount < 0 || paidAmount > amount))
    || (mileage !== undefined && (!Number.isFinite(mileage) || mileage < 0))
    || vendor.length > 160
    || note.length > 1000
    || (receipt !== undefined && receipt !== null && (receipt.length > 255 || receipt !== path.basename(receipt) || receipt.includes('\0')))) {
    return null
  }

  return {
    car, date, type: payload.type, amount, paidAmount, mileage,
    vendor: vendor as string, note: note as string, receipt, workOrder, booking, category,
    scope: payload.scope, expenseKind: payload.expenseKind,
    identity: identity || undefined,
    identityKey: identity ? identityKeyFor(identity) : undefined,
  }
}

/**
 * F7 / W3 M-2 — a typed-in paidAmount must never again stand for money
 * paid: paid amounts are recorded only via the payment endpoint, backed
 * by a MaintenanceExpensePayment record (and, for cash, a CashMovement).
 * Rejects a number OR a numeric string; null/undefined/blank pass
 * (untracked / leave unchanged).
 */
const rejectDeclaredPaidAmount = (req: Request, res: Response): boolean => {
  const raw = req.body?.paidAmount
  if (typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw)))) {
    res.status(400).send('Record expense payments via the payment endpoint')
    return true
  }
  return false
}

/**
 * 25 Dec 2026 (maint money/dup P0) — plain expense-create
 * idempotency. The key is supplier-namespaced + hashed before
 * storage (the unique index is global; a raw key reused by another
 * agency must never replay that agency's expense). Accepted as the
 * `idempotencyKey` body field or the `Idempotency-Key` header.
 * Optional for one release (older clients still create, unkeyed);
 * the admin UI sends a stable fingerprint key per form attempt and
 * schedule-complete sends `schedule-complete:<scheduleId>`.
 */
export const expenseStoredKey = (supplier: string, idempotencyKey: string): string =>
  `exp:${supplier}:${createHash('sha256').update(idempotencyKey).digest('hex')}`

const readExpenseIdempotencyKey = (req: Request): string | null | undefined => {
  const header = req.headers['idempotency-key']
  const raw = typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
    ? req.body.idempotencyKey.trim()
    : (typeof header === 'string' && header.trim() ? header.trim() : '')
  if (!raw) {
return undefined
}
  return raw.length >= 8 && raw.length <= 200 ? raw : null
}

export const DUPLICATE_RECORDED_MESSAGE = 'Already recorded — nothing recorded twice.'

/**
 * Cross-door papers warning (soft): a paper type recorded as a plain
 * expense on a car whose same paper is tracked in Papers & recurring money
 * (active obligation, or derived loan from financing) would count
 * the same instalment twice. Returns the obligation kind when the
 * warning applies. Visite stays a work type in schedules, but its
 * fee is a Monthly-payments paper, so it warns here too.
 */
const PAPER_KIND_BY_EXPENSE_TYPE: Partial<Record<bookcarsTypes.MaintenanceExpenseType, bookcarsTypes.RecurringObligationKind>> = {
  [bookcarsTypes.MaintenanceExpenseType.LoanPayment]: bookcarsTypes.RecurringObligationKind.Loan,
  [bookcarsTypes.MaintenanceExpenseType.Insurance]: bookcarsTypes.RecurringObligationKind.Insurance,
  [bookcarsTypes.MaintenanceExpenseType.Vignette]: bookcarsTypes.RecurringObligationKind.Vignette,
  [bookcarsTypes.MaintenanceExpenseType.VisiteTechnique]: bookcarsTypes.RecurringObligationKind.Visite,
}

/** F7 / W3 M-7 — one audit row per expense change (append-only). */
const recordAudit = async (
  supplier: mongoose.Types.ObjectId | string,
  expenseId: mongoose.Types.ObjectId | string,
  action: bookcarsTypes.MaintenanceExpenseAuditAction,
  actor: mongoose.Types.ObjectId | undefined,
  reason?: string,
  changes?: Array<{ field: string, before?: string | number | null, after?: string | number | null }>,
) => {
  await MaintenanceExpenseAudit.create({ supplier, expense: expenseId, action, actor, reason: reason || undefined, changes })
}

/**
 * R28 roles (gap-hunt #2) - mechanic aggregate cap totals. See
 * MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS in agencyAuthorization for
 * the full definition: rolling 24h by SERVER time, per mechanic
 * actor + agency, record ledger and pay ledger kept separate so
 * recording then paying the same <=cap bill stays mechanic work.
 * Record total = current amounts of expenses this mechanic created
 * in the window (append-only audit Created rows name the creator;
 * a since-deleted expense simply drops out of the sum). Payload
 * dates are never consulted, so backdating cannot evade the cap.
 */
const mechanicRecordWindowTotal = async (
  supplierId: string,
  actorId: string,
  excludeExpenseId?: string,
): Promise<number> => {
  const since = new Date(Date.now() - MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS)
  const created = await MaintenanceExpenseAudit.find({
    supplier: supplierId,
    actor: actorId,
    action: bookcarsTypes.MaintenanceExpenseAuditAction.Created,
    createdAt: { $gte: since },
  }).select('expense').lean()
  const ids = created
    .map((row) => row.expense)
    .filter((id) => !excludeExpenseId || id.toString() !== excludeExpenseId)
  if (ids.length === 0) {
    return 0
  }
  const agg = await MaintenanceExpense.aggregate<{ total: number }>([
    { $match: { _id: { $in: ids }, supplier: new mongoose.Types.ObjectId(supplierId) } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ])
  return agg[0]?.total || 0
}

/** Pay ledger: non-reversed payments this mechanic recorded in the window. */
const mechanicPayWindowTotal = async (
  supplierId: string,
  actorId: string,
): Promise<number> => {
  const since = new Date(Date.now() - MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS)
  const agg = await MaintenanceExpensePayment.aggregate<{ total: number }>([
    {
      $match: {
        supplier: new mongoose.Types.ObjectId(supplierId),
        actor: new mongoose.Types.ObjectId(actorId),
        createdAt: { $gte: since },
        reversedAt: { $in: [null, undefined] },
      },
    },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ])
  return agg[0]?.total || 0
}

const mechanicAggregateRefusal = (res: Response, verb: string) => {
  res.status(403).send(`EXPENSE_MECHANIC_CAP: A mechanic can ${verb} up to ${MECHANIC_EXPENSE_CAP} ${env.BASE_CURRENCY.toUpperCase()} in total in 24 hours. Ask the manager or accountant for the rest.`)
}

/**
 * Serialise one mechanic's aggregate check + write (create / edit /
 * pay) so two parallel split rows cannot both read the same window
 * total and both pass. Same in-process lock pattern as the
 * per-expense payment lock; non-mechanic roles never queue here.
 */
const withMechanicAggregateLock = async (
  req: Request,
  fn: () => Promise<void>,
): Promise<void> => {
  if (!isMechanicContext(req.agency)) {
    await fn()
    return
  }
  await withExpensePaymentLock(
    `mechanic-aggregate:${req.agency?.supplierId || ''}:${req.user?._id || ''}`,
    fn,
  )
}

const changeValue = (value: unknown): string | number | null => {
  if (value === undefined || value === null) {
    return null
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value === 'number') {
    return value
  }
  return String(value)
}

/** F7 / W3 M-5 — the work order must exist, belong to the agency, and
 * (when the expense has a car) to that same car. */
const getWorkOrderInScope = async (workOrderId: string, supplierId: string, carId?: string | null) => {
  const workOrder = await MaintenanceWorkOrder.findOne({ _id: workOrderId, supplier: supplierId }).select('_id car supplier')
  if (!workOrder) {
    return null
  }
  if (carId && workOrder.car.toString() !== carId.toString()) {
    return null
  }
  return workOrder
}

/** Car-Pro R2 — the linked contract must exist, belong to the
 * expense's agency, not be trashed, and (when the expense has a
 * car) be a rental of that same car. A contract cost on the wrong
 * car would poison both the per-contract and per-car totals. */
const getBookingInScope = async (bookingId: string, supplierId: string, carId?: string | null) => {
  const booking = await Booking.findOne({ _id: bookingId, supplier: supplierId, deletedAt: null }).select('_id car supplier')
  if (!booking) {
    return null
  }
  if (carId && String(booking.car || '') !== carId.toString()) {
    return null
  }
  return booking
}

const isAllowedReceipt = (filename: string) => {
  const ext = path.extname(filename).toLowerCase()
  return env.allowedMaintenanceReceiptExtensions.includes(ext)
}

const moveReceiptIntoPrivateStorage = async (receipt: string | null | undefined, supplierId: string) => {
  if (receipt === undefined) {
return undefined
}
  if (receipt === null || receipt === '') {
return null
}
  if (receipt !== path.basename(receipt) || !isAllowedReceipt(receipt)) {
throw new Error('Invalid receipt file')
}
  const sourceDir = path.resolve(env.CDN_TEMP_MAINTENANCE)
  const targetDir = path.resolve(env.CDN_MAINTENANCE)
  const sourcePath = path.resolve(sourceDir, receipt)
  if (!sourcePath.startsWith(`${sourceDir}${path.sep}`) || !(await helper.pathExists(sourcePath))) {
throw new Error('Receipt file not found')
}
  const filename = `${supplierId}_${Date.now()}_${nanoid()}${path.extname(receipt).toLowerCase()}`
  const targetPath = path.resolve(targetDir, filename)
  if (!targetPath.startsWith(`${targetDir}${path.sep}`)) {
throw new Error('Invalid receipt file')
}
  await asyncFs.rename(sourcePath, targetPath)
  return filename
}

const removePrivateReceipt = async (filename?: string) => {
  if (!filename || filename !== path.basename(filename)) {
return
}
  const base = path.resolve(env.CDN_MAINTENANCE)
  const target = path.resolve(base, filename)
  if (target.startsWith(`${base}${path.sep}`) && await helper.pathExists(target)) {
await asyncFs.unlink(target)
}
}

const getCarInScope = async (carId: string, supplierId?: string, isAdmin = false) => {
  if (isAdmin) {
    return Car.findById(carId).select('_id supplier')
  }
  return Car.findOne({ _id: carId, supplier: supplierId }).select('_id supplier')
}

export const list = async (req: Request, res: Response) => {
  try {
    // F6 / W3 X-1 — server-side pagination + type / date / car filters.
    // R31 (gap-hunt #5): always one bounded page; no page/size
    // defaults to page 1 x DEFAULT_PAGE_SIZE, total pinned.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter: Record<string, unknown> = { ...getScope(req) }
    if (typeof req.query.type === 'string' && req.query.type) {
      if (!Object.values(bookcarsTypes.MaintenanceExpenseType).includes(req.query.type as bookcarsTypes.MaintenanceExpenseType)) {
        res.status(400).send('Invalid expense type filter')
        return
      }
      filter.type = req.query.type
    }
    if (typeof req.query.car === 'string' && req.query.car) {
      if (!mongoose.isValidObjectId(req.query.car)) {
        res.status(400).send('Invalid car filter')
        return
      }
      filter.car = req.query.car
    }
    if (typeof req.query.category === 'string' && req.query.category) {
      if (req.query.category === 'uncategorised') {
        filter.category = null
      } else if (!mongoose.isValidObjectId(req.query.category)) {
        res.status(400).send('Invalid category filter')
        return
      } else {
        // Merge: a system category also matches legacy rows not yet
        // backfilled (no category, type = the system key), so the
        // filter never hides spend during the migration.
        const categoryRow = await MaintenanceCategory.findById(req.query.category).select('systemKey').lean()
        if (categoryRow?.systemKey) {
          filter.$or = [
            { category: req.query.category },
            { type: categoryRow.systemKey, $or: [{ category: null }, { category: { $exists: false } }] },
          ]
        } else {
          filter.category = req.query.category
        }
      }
    }
    const from = typeof req.query.from === 'string' && req.query.from ? new Date(req.query.from) : null
    const to = typeof req.query.to === 'string' && req.query.to ? new Date(req.query.to) : null
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      res.status(400).send('Invalid expense date filter')
      return
    }
    if (from || to) {
      filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
    }
    const total = await MaintenanceExpense.countDocuments(filter)
    const expenses = await MaintenanceExpense.find(filter)
      .sort({ date: -1, createdAt: -1, _id: -1 })
      .skip(paginationSkip(pagination))
      .limit(pagination.size)
      .populate('car', 'name licensePlate')
      .populate('supplier', 'fullName')
      .populate('workOrder', 'title status')
      .populate('category', 'name color systemKey active')

    res.json(pagedResponse(expenses.map((expense) => withPaymentState(expense)), total, pagination))
  } catch (err) {
    logger.error(`[maintenanceExpense.list] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Simple-door contract for the Fixed chip: expenseKind, when sent,
 * must be 'fixed' here and scope is then required and must match
 * the car. Legacy payloads are untouched.
 */
export const fixedDoorError = (body: bookcarsTypes.UpsertMaintenanceExpensePayload): string | null => {
  if (body?.expenseKind && body.expenseKind !== bookcarsTypes.ExpenseKind.Fixed) {
    return 'EXPENSE_KIND_USE_OBLIGATION: Paper, Credit and Recurrent are recurrent setups (POST /api/recurring-obligations). This door is Fixed (one-time) only.'
  }
  if (body?.expenseKind && !body?.scope) {
    return 'EXPENSE_SCOPE_REQUIRED: Choose whether this expense is for a car or for the agency.'
  }
  if (body?.scope === bookcarsTypes.ExpenseScope.Car && !body?.car && !body?.booking) {
    return 'EXPENSE_SCOPE_MISMATCH: Scope is car but no car was chosen.'
  }
  if (body?.scope === bookcarsTypes.ExpenseScope.Agency && body?.booking) {
    return 'EXPENSE_SCOPE_MISMATCH: A contract-linked expense is a car expense. Choose car scope or clear the contract.'
  }
  if (body?.scope === bookcarsTypes.ExpenseScope.Agency && body?.car) {
    return 'EXPENSE_SCOPE_MISMATCH: Scope is agency but a car was chosen. Clear the car or choose car scope.'
  }
  return null
}

const createExpense = async (req: Request, res: Response) => {
  try {
    const user = req.user
    // F7 / W3 M-2 — a typed-in paidAmount is rejected (400), never stored.
    if (rejectDeclaredPaidAmount(req, res)) {
      return
    }
    const doorError = fixedDoorError(req.body as bookcarsTypes.UpsertMaintenanceExpensePayload)
    if (doorError) {
      res.status(400).send(doorError)
      return
    }
    const payload = normalizeMaintenanceExpensePayload(req.body as bookcarsTypes.UpsertMaintenanceExpensePayload)
    const supplierId = agencySupplierId(req)
    const idempotencyKey = readExpenseIdempotencyKey(req)
    if (!user || !payload || idempotencyKey === null || (!supplierId && user.type !== bookcarsTypes.UserType.Admin)) {
      res.status(400).send(idempotencyKey === null
        ? 'An idempotency key (8-200 characters) is required when one is sent'
        : 'Invalid maintenance expense')
      return
    }

    // R5 roles: mechanic expense cap (create).
    if (mechanicExpenseCapExceeded(req.agency, payload.amount)) {
      res.status(403).send(`EXPENSE_MECHANIC_CAP: A mechanic can record an expense up to ${MECHANIC_EXPENSE_CAP} ${env.BASE_CURRENCY.toUpperCase()}. Ask the manager or accountant to record a larger expense.`)
      return
    }

    const isAdmin = user.type === bookcarsTypes.UserType.Admin
    // GA-PAR-16: with a car, the expense's supplier is the car's agency
    // (unchanged); without a car (general expense) it is the caller's
    // agency context — a platform Admin without an agency context
    // cannot create a general expense (no agency to own it).
    let car: Awaited<ReturnType<typeof getCarInScope>> = null
    let expenseSupplier: string | undefined
    if (payload.car) {
      car = await getCarInScope(payload.car, supplierId, isAdmin)
      if (!car) {
        res.status(404).send('Vehicle not found')
        return
      }
      expenseSupplier = car.supplier.toString()
    } else {
      expenseSupplier = supplierId || undefined
      if (!expenseSupplier) {
        res.status(400).send('Invalid maintenance expense')
        return
      }
    }

    // Wave 2.11 fix — the admin reached this car without a selector;
    // audit the access with the car's agency.
    if (isAdmin && car) {
      await logAdminCrossAgencyAccess(req, [expenseSupplier], 'maintenance-expense:create')
    }

    // Car-Pro R2 — contract link: same agency, same car. With no car
    // chosen the contract's car is derived (a contract cost is always
    // a car cost), so per-car totals stay true.
    if (payload.booking) {
      const linkedBooking = await getBookingInScope(payload.booking, expenseSupplier, car ? car._id.toString() : null)
      if (!linkedBooking) {
        res.status(400).send('Contract not found for this expense')
        return
      }
      if (!car && linkedBooking.car) {
        car = await getCarInScope(String(linkedBooking.car), expenseSupplier, isAdmin)
        if (!car) {
          res.status(400).send('Contract not found for this expense')
          return
        }
      }
    }

    // F7 / W3 M-5 — the linked work order must belong to the expense's
    // agency and, when the expense has a car, to that same car.
    let linkedWorkOrderCategory: string | null = null
    if (payload.workOrder) {
      const workOrder = await getWorkOrderInScope(payload.workOrder, expenseSupplier, car ? car._id.toString() : null)
      if (!workOrder) {
        res.status(400).send('Work order not found for this expense')
        return
      }
      const linked = await MaintenanceWorkOrder.findById(payload.workOrder).select('category type').lean()
      linkedWorkOrderCategory = linked?.category ? linked.category.toString() : null
    }
    // 26 Dec audit - archiving a type must not strand existing work:
    // the cost bill of a job/alarm already typed with that category
    // keeps it (same allowance as editing an old bill). A genuinely
    // new assignment of an archived type is still refused.
    let archivedAllowance: string | null = null
    if (payload.category && linkedWorkOrderCategory === payload.category) {
      archivedAllowance = payload.category
    } else if (idempotencyKey?.startsWith('schedule-complete:')) {
      const scheduleId = idempotencyKey.slice('schedule-complete:'.length)
      if (mongoose.isValidObjectId(scheduleId)) {
        const schedule = await MaintenanceSchedule.findOne({
          _id: scheduleId, supplier: expenseSupplier,
        }).select('category car type').lean()
        if (payload.category && schedule?.category
          && schedule.category.toString() === payload.category) {
          archivedAllowance = payload.category
        }
        // Re-audit cf4585f4: the prefix alone proves nothing - the
        // archived-category allowance above only applies when the
        // named schedule really carries that category. (Oil itself
        // needs no allowance since 28 Dec: it is a money expense.)
      }
    }

    // Merge: resolve the ONE classification. A sent category must
    // belong to the agency and be active; a legacy type-only payload
    // maps to that type's system category; neither = Other. The
    // stored type is the derived legacy mirror.
    const classification = await resolveExpenseClassification({
      supplierId: expenseSupplier,
      categoryId: payload.category,
      type: payload.type,
      currentCategoryId: archivedAllowance,
    })
    if (!classification) {
      res.status(400).send('CATEGORY_NOT_AVAILABLE: This category is archived or does not belong to this agency. Choose an active category.')
      return
    }
    // 28 Dec 2026 (jyoti): oil is also a money expense (recurrent
    // or one-time). The oil-change alarm stays separate; UI warns
    // not to add the same oil twice when completing the alarm.

    // 25 Dec 2026 (maint money/dup P0) — idempotent replay: same
    // key + same payload returns the existing expense (200,
    // duplicate:true, plain message for the UI); same key +
    // different payload is a plain 409 mismatch. Checked before
    // the receipt move and before the cross-door warning, so a
    // retry of an already-confirmed recording never re-warns or
    // orphans a second receipt file.
    const storedKey = idempotencyKey ? expenseStoredKey(expenseSupplier, idempotencyKey) : undefined
    const sameCreatePayload = (existing: InstanceType<typeof MaintenanceExpense>): boolean =>
      existing.supplier.toString() === expenseSupplier
      && String(existing.car || '') === String(car ? car._id : '')
      && String(existing.workOrder || '') === String(payload.workOrder || '')
      && String(existing.booking || '') === String(payload.booking || '')
      && String(existing.category || '') === classification.categoryId
      && existing.type === classification.type
      && Math.abs(Number(existing.amount) - payload.amount) <= 0.005
      && new Date(existing.date).getTime() === payload.date.getTime()
      && String(existing.vendor || '') === payload.vendor
      && String(existing.identityKey || '') === String(payload.identityKey || '')
    const sendExisting = async (existing: InstanceType<typeof MaintenanceExpense>): Promise<void> => {
      await existing.populate([
        { path: 'car', select: 'name licensePlate' },
        { path: 'supplier', select: 'fullName' },
        { path: 'workOrder', select: 'title status' },
      { path: 'booking', select: 'reference from to' },
        { path: 'booking', select: 'reference from to' },
        { path: 'category', select: 'name color systemKey active' },
      ])
      res.status(200).json({ ...withPaymentState(existing), duplicate: true, message: DUPLICATE_RECORDED_MESSAGE })
    }
    if (storedKey) {
      const existing = await MaintenanceExpense.findOne({ idempotencyKey: storedKey })
      if (existing) {
        if (!sameCreatePayload(existing)) {
          res.status(409).send(`EXPENSE_IDEMPOTENCY_MISMATCH: ${DUPLICATE_RECORDED_MESSAGE} This key was already used for a different expense; reload the list before retrying.`)
          return
        }
        await sendExisting(existing)
        return
      }
    }

    // R28 roles (gap-hunt #2): aggregate anti-split guard, after the
    // idempotent replay above (a retry is never charged twice) and
    // before the receipt move (a refusal orphans no file).
    if (isMechanicContext(req.agency)) {
      const windowTotal = await mechanicRecordWindowTotal(expenseSupplier, user._id)
      if (mechanicAggregateExceeded(req.agency, windowTotal, payload.amount)) {
        mechanicAggregateRefusal(res, 'record expenses')
        return
      }
    }

    // Cross-door papers soft warning: this car's paper is tracked
    // in Papers & recurring money; recording it here too would count the
    // same instalment twice. Confirming (confirmDuplicate:true,
    // same idempotency key) records a genuine one-off.
    const paperKind = PAPER_KIND_BY_EXPENSE_TYPE[classification.type]
    if (req.body?.confirmDuplicate !== true) {
      // 26 Dec audit - the warning keys on the ONE category identity,
      // not only the four paper kinds: a GPS / rent / accounting bill
      // beside an active recurrent payment of the same type counts
      // twice exactly like assurance does. Legacy kind-only
      // obligations (no category yet) keep the kind check, and a
      // derived loan from car financing still warns.
      const categoryObligations = await RecurringObligation.find({
        supplier: expenseSupplier,
        category: classification.categoryId,
        active: true,
        ...(car
          ? { $or: [{ car: car._id }, { car: null }, { car: { $exists: false } }] }
          : { $or: [{ car: null }, { car: { $exists: false } }] }),
      }).select('_id identityKey').lean()
      // Identity distinguishes a genuine one-off (a bonus for
      // Ahmed) from the recurrent setup it sits beside (Ahmed's
      // salary): warn only when identity matches or is unknown.
      const categoryObligation = categoryObligations.find((o) => !payload.identityKey
        || !o.identityKey || o.identityKey === payload.identityKey)
      let legacyObligation: { _id: mongoose.Types.ObjectId } | null = null
      let derivedLoan = false
      if (!categoryObligation && paperKind && car) {
        const [obligation, carDoc] = await Promise.all([
          RecurringObligation.findOne({
            supplier: expenseSupplier, car: car._id, kind: paperKind, active: true,
          }).select('_id').lean(),
          paperKind === bookcarsTypes.RecurringObligationKind.Loan
            ? Car.findById(car._id).select('financing').lean()
            : Promise.resolve(null),
        ])
        legacyObligation = obligation
        const financing = (carDoc as { financing?: { type?: string, instalmentAmount?: number } } | null)?.financing
        derivedLoan = paperKind === bookcarsTypes.RecurringObligationKind.Loan
          && !!financing?.type
          && financing.type !== bookcarsTypes.CarFinancingType.Cash
          && Number(financing.instalmentAmount || 0) > 0
      }
      if (categoryObligation || legacyObligation || derivedLoan) {
        const typeName = classification.categoryName
          && classification.categoryName !== classification.systemKey
          ? classification.categoryName
          : classification.type
        res.status(409).send(`NATURAL_DUPLICATE_SUSPECTED: ${typeName} is paid in Papers & recurring money. Recording it here too would count it twice. Record a second, separate expense only if this is a different bill.`)
        return
      }
    }

    const receipt = await moveReceiptIntoPrivateStorage(payload.receipt, expenseSupplier)
    const { expenseKind: _fixedKind, ...storedPayload } = payload
    const expense = new MaintenanceExpense({
      ...storedPayload,
      scope: payload.scope || scopeForCar(car ? car._id.toString() : undefined),
      category: classification.categoryId,
      type: classification.type,
      car: car ? car._id : undefined,
      // P0: a new bill is unpaid (0), never null/untracked. Null
      // used to read as fully paid in cash-flow + financing.
      paidAmount: 0,
      ...(receipt ? { receipt } : {}),
      ...(storedKey ? { idempotencyKey: storedKey } : {}),
      supplier: expenseSupplier,
    })
    try {
      await expense.save()
    } catch (err) {
      // Concurrent double-tap: both passed the replay lookup, the
      // loser's save hits the sparse unique index. That is a replay
      // (or a payload mismatch), never a 500.
      if (storedKey && isDuplicateKeyError(err)) {
        const raced = await MaintenanceExpense.findOne({ idempotencyKey: storedKey })
        if (raced) {
          if (!sameCreatePayload(raced)) {
            res.status(409).send(`EXPENSE_IDEMPOTENCY_MISMATCH: ${DUPLICATE_RECORDED_MESSAGE} This key was already used for a different expense; reload the list before retrying.`)
            return
          }
          await sendExisting(raced)
          return
        }
      }
      throw err
    }
    // F7 / W3 M-7 — the creation itself is audited.
    await recordAudit(expenseSupplier, expense._id, bookcarsTypes.MaintenanceExpenseAuditAction.Created, new mongoose.Types.ObjectId(user._id), undefined, [
      { field: 'date', after: changeValue(expense.date) },
      { field: 'type', after: expense.type },
      { field: 'amount', after: expense.amount },
      { field: 'car', after: changeValue(car ? car._id : null) },
      { field: 'workOrder', after: changeValue(expense.workOrder) },
      { field: 'booking', after: changeValue(expense.booking) },
      { field: 'category', after: changeValue(expense.category) },
    ])
    await expense.populate([
      { path: 'car', select: 'name licensePlate' },
      { path: 'supplier', select: 'fullName' },
      { path: 'workOrder', select: 'title status' },
      { path: 'booking', select: 'reference from to' },
      { path: 'category', select: 'name color systemKey active' },
    ])
    res.status(201).json(withPaymentState(expense))
  } catch (err) {
    logger.error(`[maintenanceExpense.create] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const create = async (req: Request, res: Response) => {
  await withMechanicAggregateLock(req, () => createExpense(req, res))
}

const updateExpense = async (req: Request, res: Response) => {
  try {
    const user = req.user
    // F7 / W3 M-2 — a typed-in paidAmount is rejected (400), never stored.
    if (rejectDeclaredPaidAmount(req, res)) {
      return
    }
    const doorError = fixedDoorError(req.body as bookcarsTypes.UpsertMaintenanceExpensePayload)
    if (doorError) {
      res.status(400).send(doorError)
      return
    }
    const payload = normalizeMaintenanceExpensePayload(req.body as bookcarsTypes.UpsertMaintenanceExpensePayload)
    if (!user || !payload || !mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance expense')
      return
    }

    const expense = await MaintenanceExpense.findOne({ _id: req.params.id, ...getScope(req) })
    if (!expense) {
      res.sendStatus(404)
      return
    }

    // R5 roles: mechanic expense cap (update) - neither the new
    // amount nor an existing above-cap expense is mechanic-editable.
    if (mechanicExpenseCapExceeded(req.agency, payload.amount)
      || mechanicExpenseCapExceeded(req.agency, Number(expense.amount || 0))) {
      res.status(403).send(`EXPENSE_MECHANIC_CAP: A mechanic can edit an expense up to ${MECHANIC_EXPENSE_CAP} ${env.BASE_CURRENCY.toUpperCase()}. Ask the manager or accountant for a larger expense.`)
      return
    }

    // F7 / W3 M-7 — an update may carry a reason (recorded on the
    // audit row); when present it must be at least 3 characters.
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason && reason.length < 3) {
      res.status(400).send('A reason of at least 3 characters is required')
      return
    }

    // GA-PAR-16: the car may be set, changed, or cleared (general).
    let car: Awaited<ReturnType<typeof getCarInScope>> = null
    if (payload.car) {
      car = await getCarInScope(payload.car, expense.supplier.toString(), user.type === bookcarsTypes.UserType.Admin)
      if (!car || car.supplier.toString() !== expense.supplier.toString()) {
        res.status(400).send('Vehicle must belong to the expense agency')
        return
      }
    }

    // Car-Pro R2 — contract link on update: undefined keeps the
    // current link, null unlinks, an id must be same-agency and
    // match the effective car (derived from the contract when the
    // payload carries no car). An unchanged link whose car changed
    // under it is refused the same way.
    const effectiveBookingId = payload.booking !== undefined
      ? payload.booking
      : (expense.booking ? expense.booking.toString() : null)
    if (effectiveBookingId) {
      const linkedBooking = await getBookingInScope(effectiveBookingId, expense.supplier.toString(), car ? car._id.toString() : null)
      if (!linkedBooking) {
        res.status(400).send('Contract not found for this expense')
        return
      }
      if (!car && linkedBooking.car) {
        car = await getCarInScope(String(linkedBooking.car), expense.supplier.toString(), user.type === bookcarsTypes.UserType.Admin)
        if (!car || car.supplier.toString() !== expense.supplier.toString()) {
          res.status(400).send('Contract not found for this expense')
          return
        }
      }
    }

    // F7 / W3 M-5 — a linked work order must belong to the expense's
    // agency and, when the expense ends up with a car, to that car.
    // (payload.car omitted clears the car, so the effective car is
    // payload.car or none.)
    if (payload.workOrder) {
      const workOrder = await getWorkOrderInScope(payload.workOrder, expense.supplier.toString(), car ? car._id.toString() : null)
      if (!workOrder) {
        res.status(400).send('Work order not found for this expense')
        return
      }
    }

    // Merge: resolve the ONE classification. Neither category nor
    // type sent = keep the current one (a legacy uncategorised row
    // is mapped from its type on this write). An archived category
    // may be kept, never newly assigned.
    const currentCategoryId = expense.category ? expense.category.toString() : null
    const classification = payload.category === undefined && payload.type === undefined && currentCategoryId
      ? { categoryId: currentCategoryId, type: expense.type }
      : await resolveExpenseClassification({
        supplierId: expense.supplier.toString(),
        categoryId: payload.category,
        type: payload.type || (payload.category === undefined ? expense.type : undefined),
        currentCategoryId,
      })
    if (!classification) {
      res.status(400).send('CATEGORY_NOT_AVAILABLE: This category is archived or does not belong to this agency. Choose an active category.')
      return
    }
    // 28 Dec 2026 (jyoti): re-typing a bill into oil is allowed,
    // same as creating one - oil is a money expense; the alarm
    // stays separate and the UI warns against double-adding.

    // 24 Dec 2026 (Track B) — money integrity on edit. The amount can
    // never drop below what was already paid (recorded payments, or
    // the legacy declared paidAmount when higher): that would leave
    // drawer/bank money with no bill behind it. Reverse a wrong
    // payment first, then lower the amount. And while payments exist,
    // changing a money field (amount, vehicle, type, date) requires a
    // recorded reason, so the audit row always says why.
    const recordedAgg = await MaintenanceExpensePayment.aggregate<{ total: number, count: number }>([
      { $match: { expense: expense._id, reversedAt: { $in: [null, undefined] } } },
      { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ])
    const alreadyPaidTotal = expenseAlreadyPaid(recordedAgg[0]?.total || 0, expense.paidAmount)
    if (isExpenseAmountBelowPaid(payload.amount, alreadyPaidTotal)) {
      res.status(409).send(`EXPENSE_AMOUNT_BELOW_PAID: The amount cannot be less than what was already paid (${alreadyPaidTotal} ${env.BASE_CURRENCY.toUpperCase()}). Reverse a payment first, then lower the amount.`)
      return
    }
    const hasLivePayments = (recordedAgg[0]?.count || 0) > 0 || (expense.paidAmount || 0) > 0
    const moneyFieldChanged = Math.abs(payload.amount - expense.amount) > 0.005
      || (car ? car._id.toString() : null) !== (expense.car ? expense.car.toString() : null)
      || classification.type !== expense.type
      || classification.categoryId !== (expense.category ? expense.category.toString() : null)
      || payload.date.toISOString().slice(0, 10) !== new Date(expense.date).toISOString().slice(0, 10)
    if (hasLivePayments && moneyFieldChanged && reason.length < 3) {
      res.status(400).send('EXPENSE_EDIT_REASON_REQUIRED: This expense has payments. Give a reason (at least 3 characters) to change its amount, vehicle, type or date.')
      return
    }

    // F7 / W3 M-7 — snapshot the before-values for the audit trail.
    const before = {
      car: expense.car ? expense.car.toString() : null,
      date: expense.date,
      type: expense.type,
      amount: expense.amount,
      mileage: expense.mileage,
      vendor: expense.vendor,
      note: expense.note,
      receipt: expense.receipt,
      workOrder: expense.workOrder ? expense.workOrder.toString() : null,
      booking: expense.booking ? expense.booking.toString() : null,
      category: expense.category ? expense.category.toString() : null,
    }

    // R28 roles (gap-hunt #2): an amount-RAISING mechanic edit is
    // charged against the record ledger (window total excluding
    // this row, plus the new amount), whatever row it is - raising
    // a manager's old bill cannot launder a split. Non-raising
    // edits (note/vendor/date, lowering) are never charged.
    if (isMechanicContext(req.agency)
      && payload.amount > Number(expense.amount || 0) + 0.005) {
      const windowTotal = await mechanicRecordWindowTotal(
        expense.supplier.toString(),
        user._id,
        expense._id.toString(),
      )
      if (mechanicAggregateExceeded(req.agency, windowTotal, payload.amount)) {
        mechanicAggregateRefusal(res, 'record expenses')
        return
      }
    }

    const previousReceipt = expense.receipt
    const receipt = await moveReceiptIntoPrivateStorage(payload.receipt, expense.supplier.toString())
    expense.car = car ? car._id : null as unknown as typeof expense.car
    expense.date = payload.date
    expense.type = classification.type
    expense.amount = payload.amount
    // GA-PAR-16: paidAmount omitted = leave unchanged (so legacy
    // clients that never send it cannot silently wipe the state).
    // 25 Dec 2026: explicit null no longer re-creates an untracked
    // null (which read as paid in cash-flow/financing); with no
    // payment records it settles to 0 = unpaid, the create default.
    // F7 / W3 M-2: once payment records exist, paidAmount is the SUM
    // of those records — an update must never wipe it.
    if (payload.paidAmount !== undefined) {
      const hasPayments = await MaintenanceExpensePayment.exists({ expense: expense._id })
      if (!hasPayments) {
        expense.paidAmount = payload.paidAmount ?? 0
      }
    }
    if (payload.workOrder !== undefined) {
      expense.workOrder = payload.workOrder ? new mongoose.Types.ObjectId(payload.workOrder) : null as unknown as typeof expense.workOrder
    }
    if (payload.booking !== undefined) {
      expense.booking = payload.booking ? new mongoose.Types.ObjectId(payload.booking) : null as unknown as typeof expense.booking
    }
    expense.category = new mongoose.Types.ObjectId(classification.categoryId) as unknown as typeof expense.category
    expense.scope = payload.scope || scopeForCar(car ? car._id.toString() : undefined)
    if (req.body?.identity !== undefined) {
      expense.identity = payload.identity
      expense.identityKey = payload.identityKey
    }
    expense.mileage = payload.mileage
    expense.vendor = payload.vendor
    expense.note = payload.note
    if (payload.receipt !== undefined) {
expense.receipt = receipt || undefined
}
    await expense.save()
    if (payload.receipt !== undefined && previousReceipt && previousReceipt !== expense.receipt) {
await removePrivateReceipt(previousReceipt)
}
    // F7 / W3 M-7 — audit only the fields that actually changed.
    const after = {
      car: expense.car ? expense.car.toString() : null,
      date: expense.date,
      type: expense.type,
      amount: expense.amount,
      mileage: expense.mileage,
      vendor: expense.vendor,
      note: expense.note,
      receipt: expense.receipt,
      workOrder: expense.workOrder ? expense.workOrder.toString() : null,
      booking: expense.booking ? expense.booking.toString() : null,
      category: expense.category ? expense.category.toString() : null,
    }
    const changes = (Object.keys(before) as Array<keyof typeof before>)
      .filter((field) => changeValue(before[field]) !== changeValue(after[field]))
      .map((field) => ({ field, before: changeValue(before[field]), after: changeValue(after[field]) }))
    if (changes.length > 0) {
      await recordAudit(expense.supplier, expense._id, bookcarsTypes.MaintenanceExpenseAuditAction.Updated, new mongoose.Types.ObjectId(user._id), reason || undefined, changes)
    }
    await expense.populate([
      { path: 'car', select: 'name licensePlate' },
      { path: 'supplier', select: 'fullName' },
      { path: 'workOrder', select: 'title status' },
      { path: 'booking', select: 'reference from to' },
      { path: 'category', select: 'name color systemKey active' },
    ])
    res.json(withPaymentState(expense))
  } catch (err) {
    logger.error(`[maintenanceExpense.update] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const update = async (req: Request, res: Response) => {
  await withMechanicAggregateLock(req, () => updateExpense(req, res))
}

export const remove = async (req: Request, res: Response) => {
  try {
    // R5 roles: deleting an expense is never mechanic work (the
    // audit trail anchor); manager/accountant delete with a reason.
    if (isMechanicContext(req.agency)) {
      res.status(403).send('EXPENSE_DELETE_FORBIDDEN: Only the owner, manager or accountant can delete an expense.')
      return
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance expense')
      return
    }

    // F7 / W3 M-7 — a hard delete now requires a recorded reason
    // (at least 3 characters). The audit row is written BEFORE the
    // delete, and the trail survives it (the expense id is kept).
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) {
      res.status(400).send('A reason is required to delete an expense')
      return
    }

    const expense = await MaintenanceExpense.findOne({ _id: req.params.id, ...getScope(req) }).select('receipt supplier paidAmount')
    if (!expense) {
 res.sendStatus(404); return 
}
    // Wave 2.10 (P1-6) — an expense with payments cannot be hard-deleted:
    // the payments (and their cash/bank movements) would be orphaned
    // with no expense to explain them. 24 Dec 2026 (Track B): the
    // block also covers a legacy declared paidAmount with no payment
    // records, and any journal movement tied to this expense's
    // payments; the refusal is coded so every language gets a plain
    // sentence. A wrong payment is corrected by reversing it (the
    // expense stays as the ledger's anchor), never by deleting.
    const paymentIds = await MaintenanceExpensePayment.find({ expense: expense._id }).select('_id').lean()
    const movementCount = paymentIds.length > 0
      ? await CashMovement.countDocuments({ expensePayment: { $in: paymentIds.map((row) => row._id) } })
      : 0
    if (paymentIds.length > 0 || (expense.paidAmount || 0) > 0 || movementCount > 0) {
      res.status(409).send('EXPENSE_HAS_PAYMENTS: This expense has payments and cannot be deleted. Reverse a wrong payment instead of deleting the expense.')
      return
    }
    await recordAudit(expense.supplier, expense._id, bookcarsTypes.MaintenanceExpenseAuditAction.Deleted, req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined, reason)
    await MaintenanceExpense.deleteOne({ _id: expense._id })
    await removePrivateReceipt(expense.receipt)
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[maintenanceExpense.remove] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F7 / W3 M-2 — record one payment against an expense. The payment is
 * append-only; after it is saved, a cash payment is linked to the open
 * cash session (confirmed Out, F6 C-7 pattern) and the expense's
 * paidAmount is recomputed as the sum of its payment records.
 */
const recordPaymentLocked = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance expense')
      return
    }
    const expense = await MaintenanceExpense.findOne({ _id: req.params.id, ...getScope(req) })
    if (!expense) {
      res.sendStatus(404)
      return
    }
    const date = new Date(req.body?.date)
    const amount = typeof req.body?.amount === 'number' && Number.isFinite(req.body.amount) ? Math.round(req.body.amount * 100) / 100 : NaN
    // R5 roles: mechanic expense cap (payment) - the payment and
    // the expense it pays must both sit under the ceiling.
    if (mechanicExpenseCapExceeded(req.agency, amount)
      || mechanicExpenseCapExceeded(req.agency, Number(expense.amount || 0))) {
      res.status(403).send(`EXPENSE_MECHANIC_CAP: A mechanic can pay an expense up to ${MECHANIC_EXPENSE_CAP} ${env.BASE_CURRENCY.toUpperCase()}. Ask the manager or accountant for a larger payment.`)
      return
    }
    const method = req.body?.method as bookcarsTypes.RentalPaymentMethod
    const reference = String(req.body?.reference || '').trim()
    const note = String(req.body?.note || '').trim()
    // Wave 2.10 — optional idempotency key (8-200 chars). A replay of
    // the same key returns the original payment (200), never a second
    // record — a flaky retry must not double-pay an expense.
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
    if (Number.isNaN(date.getTime())
      || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, env.BASE_CURRENCY)
      || !Object.values(bookcarsTypes.RentalPaymentMethod).includes(method)
      || reference.length > 160 || note.length > 1000
      || (idempotencyKey !== '' && (idempotencyKey.length < 8 || idempotencyKey.length > 200))) {
      res.status(400).send('Invalid expense payment')
      return
    }
    // R18 — idempotency replay must match the original payload; the
    // same key with different money is a conflict, not a replay.
    const samePayloadAs = (existing: InstanceType<typeof MaintenanceExpensePayment>): boolean => existing.expense.toString() === expense._id.toString()
      && Math.abs(Number(existing.amount) - amount) <= 0.005
      && existing.method === method
      && new Date(existing.date).getTime() === date.getTime()
      && String(existing.reference || '') === reference
      && String(existing.note || '') === note
    const sendIdempotencyMismatch = (): void => {
      res.status(409).send('EXPENSE_PAYMENT_IDEMPOTENCY_MISMATCH: This idempotency key was already used with a different expense payment payload.')
    }
    const sendReplay = async (existing: InstanceType<typeof MaintenanceExpensePayment>): Promise<void> => {
      // 24 Dec 2026 (Track B) — a retry after a crash between the
      // payment save and the journal link must finish the trace, not
      // just replay: re-run the link (idempotent in the util) and the
      // paidAmount recompute before answering.
      if (!existing.reversedAt) {
        const replayMovementStatus = (req.user?.type === bookcarsTypes.UserType.Admin
          || req.user?.type === bookcarsTypes.UserType.Supplier
          || hasAgencyPermission(req.agency, AgencyPermission.ManageCash)) ? 'confirmed' : 'pending'
        if (isBankLikeExpenseMethod(existing.method)) {
          await linkExpensePaymentToBank(existing, undefined, undefined, replayMovementStatus)
        } else {
          await linkExpensePaymentToCash(existing, undefined, undefined, replayMovementStatus)
        }
        await recomputeExpensePaid(expense._id)
      }
      const replayExpense = await MaintenanceExpense.findById(expense._id)
        .populate('car', 'name licensePlate')
        .populate('supplier', 'fullName')
        .populate('workOrder', 'title status')
        .populate('category', 'name color systemKey active')
      res.status(200).json({ payment: existing, expense: replayExpense ? withPaymentState(replayExpense) : null, duplicate: true, message: DUPLICATE_RECORDED_MESSAGE })
    }
    if (idempotencyKey !== '') {
      const existing = await MaintenanceExpensePayment.findOne({ idempotencyKey })
      if (existing) {
        if (!samePayloadAs(existing)) {
          sendIdempotencyMismatch()
          return
        }
        await sendReplay(existing)
        return
      }
    }
    // R28 roles (gap-hunt #2): pay-ledger aggregate guard, after the
    // idempotent replay above (a retry is never charged twice).
    if (isMechanicContext(req.agency) && req.user?._id) {
      const windowTotal = await mechanicPayWindowTotal(expense.supplier.toString(), req.user._id)
      if (mechanicAggregateExceeded(req.agency, windowTotal, amount)) {
        mechanicAggregateRefusal(res, 'pay expenses')
        return
      }
    }

    // 25 Dec 2026 (maint money/dup) — natural-duplicate soft
    // warning: a NEW-key payment with the same amount + method on
    // the same calendar day as a live payment on this expense looks
    // like the same tap recorded twice (two staff, lost response).
    // Partial payments stay possible: confirming resends with
    // confirmDuplicate:true and the SAME idempotency key. A
    // different amount/method/day records directly, and recurring
    // period payments never pass through here (their deterministic
    // key + period cap already guard them).
    if (req.body?.confirmDuplicate !== true) {
      const dayStart = new Date(date); dayStart.setHours(0, 0, 0, 0)
      const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1)
      const suspected = await MaintenanceExpensePayment.findOne({
        expense: expense._id,
        amount: { $gte: amount - 0.005, $lte: amount + 0.005 },
        method,
        date: { $gte: dayStart, $lt: dayEnd },
        reversedAt: null,
        ...(idempotencyKey !== '' ? { idempotencyKey: { $ne: idempotencyKey } } : {}),
      }).select('_id').lean()
      if (suspected) {
        res.status(409).send(`NATURAL_DUPLICATE_SUSPECTED: A payment of ${amount} by ${method} was already recorded today for this expense. Record a second one only if this is a separate partial payment.`)
        return
      }
    }
    // Wave 2.10 — cap: payments on an expense never exceed the expense
    // amount. The cap is the sum of the payment records, falling back
    // to the legacy declared paidAmount when no records exist.
    const recorded = await MaintenanceExpensePayment.aggregate<{ total: number }>([
      { $match: { expense: expense._id, reversedAt: { $in: [null, undefined] } } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ])
    const alreadyPaid = expenseAlreadyPaid(recorded[0]?.total || 0, expense.paidAmount)
    if (isExpenseOverpay(expense.amount, alreadyPaid, amount)) {
      res.status(409).send(`EXPENSE_OVERPAY: This payment would exceed the expense amount (${expense.amount} ${env.BASE_CURRENCY.toUpperCase()}; ${alreadyPaid} already paid).`)
      return
    }
    // Wave 2.10 — a cash payment needs an open Cash session: without
    // one the money never enters the drawer, so the payment is refused
    // instead of posted silently unlinked (P1-4). A wire payment posts
    // unlinked when no Bank session is open (it can be linked later via
    // linkExpenseBankSession, GH-24) — the F7 "records a bank payment unlinked"
    // behaviour, kept deliberately; a wire 409 here would break it.
    if (method === bookcarsTypes.RentalPaymentMethod.Cash) {
      // 24 Dec 2026 (Track B) — the open session must also be in the
      // payment currency: a mismatched session used to pass this
      // check, then the link silently failed and the cash payment
      // recorded unlinked despite a session being open.
      const session = await CashSession.findOne({ supplier: expense.supplier, account: bookcarsTypes.CashAccountType.Cash, status: bookcarsTypes.CashSessionStatus.Open, currency: env.BASE_CURRENCY.toUpperCase() }).select('_id').lean()
      if (!session) {
        res.status(409).send('EXPENSE_NO_CASH_SESSION: No cash session is open. Open a cash session first, then record the payment.')
        return
      }
    }
    const payment = new MaintenanceExpensePayment({
      supplier: expense.supplier,
      expense: expense._id,
      date,
      amount,
      currency: env.BASE_CURRENCY.toUpperCase(),
      method,
      reference: reference || undefined,
      note: note || undefined,
      actor: req.user?._id,
      ...(idempotencyKey !== '' ? { idempotencyKey } : {}),
    })
    try {
      await payment.save()
    } catch (err) {
      // 22 Dec 2026 — concurrent double-tap: both requests passed the
      // replay lookup, the loser's save hits the idempotencyKey unique
      // index. That is a replay (or a payload mismatch), never a 500.
      if (idempotencyKey !== '' && isDuplicateKeyError(err)) {
        const existing = await MaintenanceExpensePayment.findOne({ idempotencyKey })
        if (existing) {
          if (!samePayloadAs(existing)) {
            sendIdempotencyMismatch()
            return
          }
          await sendReplay(existing)
          return
        }
      }
      throw err
    }
    // R18 — an actor without ManageCash (Mechanic) records the claim;
    // the cash/bank movement stays pending until ManageCash confirms
    // it in the cash journal. paidAmount still counts the recorded
    // payment (the cap prevents double-pay); the drawer moves only on
    // confirmation.
    const movementStatus = (req.user?.type === bookcarsTypes.UserType.Admin
      || req.user?.type === bookcarsTypes.UserType.Supplier
      || hasAgencyPermission(req.agency, AgencyPermission.ManageCash)) ? 'confirmed' : 'pending'
    // 24 Dec 2026 (Track B) — wire, card and other settle through the
    // bank journal; only cash leaves the drawer. Card/other used to
    // post nowhere.
    if (isBankLikeExpenseMethod(method)) {
      await linkExpensePaymentToBank(payment, undefined, undefined, movementStatus)
    } else {
      await linkExpensePaymentToCash(payment, undefined, undefined, movementStatus)
    }
    await recomputeExpensePaid(expense._id)
    const updated = await MaintenanceExpense.findById(expense._id)
      .populate('car', 'name licensePlate')
      .populate('supplier', 'fullName')
      .populate('workOrder', 'title status')
      .populate('category', 'name color systemKey active')
    res.status(201).json({ payment, expense: updated ? withPaymentState(updated) : null })
  } catch (err) {
    logger.error(`[maintenanceExpense.recordPayment] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const recordPayment = async (req: Request, res: Response) => {
  await withMechanicAggregateLock(req, async () => {
    await withExpensePaymentLock(String(req.params.id || ''), () => recordPaymentLocked(req, res))
  })
}

// GH-24 — the repair path for expense payments posted unlinked (wire with
// no Bank session open, or pre-linkage rows). Mirror of rentalPayment
// R3-12 — true when err is a duplicate-key error from the idempotencyKey
// unique index (a concurrent double-link whose save collided after the
// winner's movement landed). Mirrors carController's isDuplicatePlateError.
const isDuplicateKeyError = (err: unknown): boolean => {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false
  }
  const { code, keyPattern } = err as { code?: number, keyPattern?: Record<string, unknown> }
  if (code !== 11000) {
    return false
  }
  return !keyPattern || 'idempotencyKey' in keyPattern
}

// linkBankSession/linkCashSession: single link, never duplicated; the
// util already refuses a second movement (expensePayment.ts), the
// endpoint 409s first so the refusal is explicit. The named session is
// passed to the util as targetSessionId, so the link lands in the
// session that was validated — never the latest open one.
export const linkExpenseBankSession = async (req: Request, res: Response) => {
  try {
    // R5 roles: linking a payment into a cash/bank session is a
    // cash-authority act, never mechanic work.
    if (isMechanicContext(req.agency)) {
      res.status(403).send('EXPENSE_LINK_FORBIDDEN: Only the owner, manager or accountant can link an expense payment to a session.')
      return
    }
    const user = req.user
    const sessionId = typeof req.body?.bankSessionId === 'string' ? req.body.bankSessionId : ''
    if (!user || !mongoose.isValidObjectId(req.params.paymentId) || !mongoose.isValidObjectId(sessionId)) {
      res.status(400).send('Invalid bank session link')
      return
    }
    const payment = await MaintenanceExpensePayment.findOne({ _id: req.params.paymentId, ...getScope(req) })
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (!isBankLikeExpenseMethod(payment.method)) {
      res.status(409).send('Only a bank-transfer expense payment can be linked to a bank session')
      return
    }
    if (payment.reversedAt) {
      res.status(409).send('EXPENSE_PAYMENT_REVERSED: This payment was reversed and cannot be linked to a session.')
      return
    }
    const existing = await CashMovement.findOne({ expensePayment: payment._id, direction: bookcarsTypes.CashMovementDirection.Out }).select('_id session')
    if (existing) {
      // R8-17 — mirror the R7-03 fix: a concurrent double-link whose
      // loser lands after the winner's insert is the SAME link when
      // it names the same session — return it (200), not a spurious
      // 409. The 409 stays for a movement linked to a DIFFERENT
      // session.
      if (existing.session?.toString() === sessionId) {
        const movement = await CashMovement.findOne({ expensePayment: payment._id, direction: bookcarsTypes.CashMovementDirection.Out })
        res.json({ payment, movement })
        return
      }
      res.status(409).send('This payment is already linked to a bank session')
      return
    }
    const session = await CashSession.findOne({ _id: sessionId, supplier: payment.supplier, account: bookcarsTypes.CashAccountType.Bank, status: bookcarsTypes.CashSessionStatus.Open })
    if (!session) {
      res.status(404).send('Open bank session not found')
      return
    }
    if (session.currency !== payment.currency) {
      res.status(409).send('Bank session currency does not match the payment currency')
      return
    }
    const movement = await linkExpensePaymentToBank(payment, undefined, session._id)
    if (!movement) {
      res.status(409).send('Bank payment could not be linked to the bank session')
      return
    }
    res.json({ payment, movement })
  } catch (err) {
    // R3-12 — a concurrent double-link: the loser's save hit the unique
    // idempotencyKey index after the winner's movement landed. The link
    // exists — re-read it and return it (200), not a spurious 400.
    // `payment` is scoped inside the try, so re-fetch it here.
    if (isDuplicateKeyError(err)) {
      const racedPayment = await MaintenanceExpensePayment.findOne({ _id: req.params.paymentId, ...getScope(req) })
      const movement = racedPayment ? await CashMovement.findOne({ expensePayment: racedPayment._id, direction: bookcarsTypes.CashMovementDirection.Out }) : null
      if (movement) {
        logger.info('[maintenanceExpense.linkExpenseBankSession] duplicate link raced; returning existing movement')
        res.json({ payment: racedPayment, movement })
        return
      }
    }
    logger.error(`[maintenanceExpense.linkExpenseBankSession] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const linkExpenseCashSession = async (req: Request, res: Response) => {
  try {
    // R5 roles: linking a payment into a cash/bank session is a
    // cash-authority act, never mechanic work.
    if (isMechanicContext(req.agency)) {
      res.status(403).send('EXPENSE_LINK_FORBIDDEN: Only the owner, manager or accountant can link an expense payment to a session.')
      return
    }
    const user = req.user
    const sessionId = typeof req.body?.cashSessionId === 'string' ? req.body.cashSessionId : ''
    if (!user || !mongoose.isValidObjectId(req.params.paymentId) || !mongoose.isValidObjectId(sessionId)) {
      res.status(400).send('Invalid cash session link')
      return
    }
    const payment = await MaintenanceExpensePayment.findOne({ _id: req.params.paymentId, ...getScope(req) })
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (payment.method !== bookcarsTypes.RentalPaymentMethod.Cash) {
      res.status(409).send('Only a cash expense payment can be linked to a cash session')
      return
    }
    if (payment.reversedAt) {
      res.status(409).send('EXPENSE_PAYMENT_REVERSED: This payment was reversed and cannot be linked to a session.')
      return
    }
    const existing = await CashMovement.findOne({ expensePayment: payment._id, direction: bookcarsTypes.CashMovementDirection.Out }).select('_id session')
    if (existing) {
      // R8-17 — mirror the R7-03 fix (same-session double-link
      // returns the existing movement, 200; see the bank handler).
      if (existing.session?.toString() === sessionId) {
        const movement = await CashMovement.findOne({ expensePayment: payment._id, direction: bookcarsTypes.CashMovementDirection.Out })
        res.json({ payment, movement })
        return
      }
      res.status(409).send('This payment is already linked to a cash session')
      return
    }
    const session = await CashSession.findOne({ _id: sessionId, supplier: payment.supplier, account: bookcarsTypes.CashAccountType.Cash, status: bookcarsTypes.CashSessionStatus.Open })
    if (!session) {
      res.status(404).send('Open cash session not found')
      return
    }
    if (session.currency !== payment.currency) {
      res.status(409).send('Cash session currency does not match the payment currency')
      return
    }
    const movement = await linkExpensePaymentToCash(payment, undefined, session._id)
    if (!movement) {
      res.status(409).send('Cash payment could not be linked to the cash session')
      return
    }
    res.json({ payment, movement })
  } catch (err) {
    // R3-12 — a concurrent double-link: the loser's save hit the unique
    // idempotencyKey index after the winner's movement landed. The link
    // exists — re-read it and return it (200), not a spurious 400.
    // `payment` is scoped inside the try, so re-fetch it here.
    if (isDuplicateKeyError(err)) {
      const racedPayment = await MaintenanceExpensePayment.findOne({ _id: req.params.paymentId, ...getScope(req) })
      const movement = racedPayment ? await CashMovement.findOne({ expensePayment: racedPayment._id, direction: bookcarsTypes.CashMovementDirection.Out }) : null
      if (movement) {
        logger.info('[maintenanceExpense.linkExpenseCashSession] duplicate link raced; returning existing movement')
        res.json({ payment: racedPayment, movement })
        return
      }
    }
    logger.error(`[maintenanceExpense.linkExpenseCashSession] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * 24 Dec 2026 (Track B) — reverse one expense payment: the correction
 * path the paid-expense delete block always pointed at but which did
 * not exist. Append-only: the payment record stays, marked reversed
 * with who/why; a compensating In nets the original Out in the
 * cash/bank journal (utils/expensePayment
 * reverseExpensePaymentMovement); paidAmount is recomputed without
 * it; an audit row records the reason. Idempotent: reversing an
 * already-reversed payment replays 200 with no second movement.
 * ManageCash holders only (Owner/Manager/Accountant; platform admin
 * and the supplier-owner pass) — reversing confirmed money is a
 * cash-authority act, not a recording act.
 */
export const reversePayment = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.paymentId)) {
      res.status(400).send('Invalid maintenance expense')
      return
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3 || reason.length > 1000) {
      res.status(400).send('EXPENSE_REVERSAL_REASON_REQUIRED: Give a reason (at least 3 characters) to reverse this payment.')
      return
    }
    const canReverse = req.user?.type === bookcarsTypes.UserType.Admin
      || req.user?.type === bookcarsTypes.UserType.Supplier
      || hasAgencyPermission(req.agency, AgencyPermission.ManageCash)
    if (!canReverse) {
      res.status(403).send('EXPENSE_REVERSAL_FORBIDDEN: Only the owner, manager or accountant can reverse an expense payment.')
      return
    }
    const expense = await MaintenanceExpense.findOne({ _id: req.params.id, ...getScope(req) })
    if (!expense) {
      res.sendStatus(404)
      return
    }
    const payment = await MaintenanceExpensePayment.findOne({ _id: req.params.paymentId, expense: expense._id, ...getScope(req) })
    if (!payment) {
      res.sendStatus(404)
      return
    }
    const sendState = async (movement: env.CashMovement | null): Promise<void> => {
      const updated = await MaintenanceExpense.findById(expense._id)
        .populate('car', 'name licensePlate')
        .populate('supplier', 'fullName')
        .populate('workOrder', 'title status')
        .populate('category', 'name color systemKey active')
      res.status(200).json({ payment, expense: updated ? withPaymentState(updated) : null, movement })
    }
    if (payment.reversedAt) {
      const movement = payment.reversalMovement
        ? await CashMovement.findById(payment.reversalMovement)
        : null
      await sendState(movement)
      return
    }
    const movement = await reverseExpensePaymentMovement(payment, req.user?._id)
    if (movement === 'no-session') {
      res.status(409).send('EXPENSE_REVERSAL_NO_SESSION: No session is open to receive the reversed money. Open a session first, then reverse the payment.')
      return
    }
    payment.reversedAt = new Date()
    payment.reversedBy = req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined
    payment.reversalReason = reason
    payment.reversalMovement = movement ? movement._id : undefined
    await payment.save()
    const declaredBefore = Number(expense.paidAmount || 0)
    const recomputedAfterReverse = await recomputeExpensePaid(expense._id)
    if (declaredBefore > recomputedAfterReverse + Number(payment.amount || 0) + 0.005) {
      // Fix round 2: declared legacy paid (no payment rows) is not
      // erased by reversing a later top-up payment.
      await MaintenanceExpense.updateOne(
        { _id: expense._id },
        { $set: { paidAmount: Math.round((declaredBefore - Number(payment.amount || 0)) * 100) / 100 } },
      )
    }
    // Reversing the payment that renewed a paper rolls the expiry
    // back to the due date (car blocks again) instead of leaving a
    // paid-for expiry behind unpaid money.
    if (expense.paperNewExpiryDate && expense.car) {
      const updatedExpense = await MaintenanceExpense.findById(expense._id).lean()
      if (updatedExpense && Number(updatedExpense.paidAmount || 0) < Number(updatedExpense.amount || 0) - 0.005) {
        const car = await Car.findById(expense.car)
        let field: 'insuranceExpiryDate' | 'vignetteExpiryDate' | 'technicalInspectionExpiryDate' | 'gpsExpiryDate' | null = expense.type === bookcarsTypes.MaintenanceExpenseType.Insurance
          ? 'insuranceExpiryDate'
          : expense.type === bookcarsTypes.MaintenanceExpenseType.Vignette
            ? 'vignetteExpiryDate'
            : expense.type === bookcarsTypes.MaintenanceExpenseType.VisiteTechnique
              ? 'technicalInspectionExpiryDate'
              : null
        // GPS renewal at pay: the expense type is the 'other' mirror,
        // identity comes from the obligation's autoSource.
        if (!field && expense.recurringObligation) {
          const obligation = await RecurringObligation.findById(expense.recurringObligation)
            .select('autoSource').lean()
          if (obligation?.autoSource === 'car:gps') {
            field = 'gpsExpiryDate'
          }
        }
        // Day granularity: pay stores the expiry at dayStart
        // while paperNewExpiryDate keeps the raw time, so an exact
        // timestamp compare never matched and rollback never ran.
        const sameDay = (a: Date, b: Date) => {
          const x = new Date(a); x.setHours(0, 0, 0, 0)
          const y = new Date(b); y.setHours(0, 0, 0, 0)
          return x.getTime() === y.getTime()
        }
        if (car && field && car[field]
          && sameDay(car[field] as Date, expense.paperNewExpiryDate)) {
          car[field] = expense.date
          await car.save()
          await syncCarPaperObligations(car)
        }
      }
    }
    await recordAudit(expense.supplier, expense._id, bookcarsTypes.MaintenanceExpenseAuditAction.Updated, req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined, reason, [
      { field: 'paymentReversed', before: payment.amount, after: 0 },
    ])
    await sendState(movement)
  } catch (err) {
    logger.error(`[maintenanceExpense.reversePayment] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// GH-24 — expense payments with no drawer movement, for the repair path.
// Cash rows can only be legacy: recordPayment 409s a cash payment with no
// open Cash session, so a live unlinked cash expense payment means it
// predates that guard.
export const listUnlinkedPayments = async (req: Request, res: Response) => {
  try {
    // 24 Dec 2026 (Track B) — card/other settle through the bank too,
    // so they belong in this repair list when unlinked; reversed
    // payments never belong here; and a payment whose Out movement
    // exists but whose stamp was lost (legacy/race) must not show as
    // a false unlinked row whose Link tap can only 409 — the same
    // movement-backed exclusion the Cash Journal got on 22 Dec.
    const movementBackedIds = await CashMovement.distinct('expensePayment', {
      ...getScope(req),
      expensePayment: { $exists: true, $ne: null },
      direction: bookcarsTypes.CashMovementDirection.Out,
    })
    const filter: Record<string, unknown> = {
      ...getScope(req),
      _id: { $nin: movementBackedIds },
      reversedAt: { $in: [null, undefined] },
      $or: [
        { method: { $ne: bookcarsTypes.RentalPaymentMethod.Cash }, bankMovement: { $exists: false } },
        { method: { $ne: bookcarsTypes.RentalPaymentMethod.Cash }, bankMovement: null },
        { method: bookcarsTypes.RentalPaymentMethod.Cash, cashMovement: { $exists: false } },
        { method: bookcarsTypes.RentalPaymentMethod.Cash, cashMovement: null },
      ],
    }
    const rows = await MaintenanceExpensePayment.find(filter)
      .sort({ date: -1 }).limit(100)
      .populate('expense', 'vendor amount date')
      .lean()
    res.json(rows)
  } catch (err) {
    logger.error(`[maintenanceExpense.listUnlinkedPayments] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const listPayments = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance expense')
      return
    }
    // R32 (gap-hunt #4): one bounded page {rows,total,page,size}
    // (the R31 finance shape) - a much-repaired car's payment
    // history grows for years and used to return whole.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const expense = await MaintenanceExpense.findOne({ _id: req.params.id, ...getScope(req) }).select('_id')
    if (!expense) {
      res.sendStatus(404)
      return
    }
    const [payments, total] = await Promise.all([
      MaintenanceExpensePayment.find({ expense: expense._id })
        .sort({ date: -1, createdAt: -1, _id: -1 })
        .skip(paginationSkip(pagination))
        .limit(pagination.size),
      MaintenanceExpensePayment.countDocuments({ expense: expense._id }),
    ])
    res.json(pagedResponse(payments, total, pagination))
  } catch (err) {
    logger.error(`[maintenanceExpense.listPayments] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F7 / W3 M-7 — the audit trail for one expense. The expense itself
 * is NOT required to exist: the trail survives a hard delete, and
 * this endpoint is how it is read afterwards. Scoped by supplier.
 */
export const listAudit = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance expense')
      return
    }
    // R32 (gap-hunt #4): one bounded page, total pinned (see
    // listPayments above).
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter = { expense: req.params.id, ...getScope(req) }
    const [rows, total] = await Promise.all([
      MaintenanceExpenseAudit.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(paginationSkip(pagination))
        .limit(pagination.size)
        .populate('actor', 'fullName'),
      MaintenanceExpenseAudit.countDocuments(filter),
    ])
    res.json(pagedResponse(rows, total, pagination))
  } catch (err) {
    logger.error(`[maintenanceExpense.listAudit] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}


export const uploadReceipt = async (req: Request, res: Response) => {
  try {
    const file = req.file
    if (!file || file.size <= 0 || file.size > 5 * 1024 * 1024) {
 res.status(400).send('Invalid receipt file'); return 
}
    const ext = path.extname(file.originalname).toLowerCase()
    if (!env.allowedMaintenanceReceiptExtensions.includes(ext)) {
 res.status(400).send('Invalid receipt file type'); return 
}
    const allowedMime = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
    if (file.mimetype && !allowedMime.includes(file.mimetype.toLowerCase())) {
 res.status(400).send('Invalid receipt content type'); return 
}
    if (!contentMatchesExtension(file.buffer, ext)) {
      res.status(400).send('Invalid receipt content')
      return
    }
    const userId = req.user?._id
    if (!userId) {
 res.status(403).send('Authentication required'); return 
}
    const filename = `${userId}_${nanoid()}${ext}`
    await asyncFs.writeFile(path.resolve(env.CDN_TEMP_MAINTENANCE, filename), file.buffer)
    res.status(201).json({ filename })
  } catch (err) {
 logger.error('[maintenanceExpense.uploadReceipt]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const deleteTempReceipt = async (req: Request, res: Response) => {
  try {
    const filename = String(req.params.file || '')
    const userId = req.user?._id?.toString()
    if (!filename || filename !== path.basename(filename) || filename.includes('\0') || (!req.user || req.user.type !== bookcarsTypes.UserType.Admin && !filename.startsWith(`${userId}_`))) {
 res.status(403).send('Forbidden'); return 
}
    const base = path.resolve(env.CDN_TEMP_MAINTENANCE)
    const target = path.resolve(base, filename)
    if (!target.startsWith(`${base}${path.sep}`)) {
 res.status(403).send('Forbidden'); return 
}
    if (await helper.pathExists(target)) {
await asyncFs.unlink(target)
}
    res.sendStatus(200)
  } catch (err) {
 logger.error('[maintenanceExpense.deleteTempReceipt]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const report = async (req: Request, res: Response) => {
  try {
    const from = req.query.from ? new Date(String(req.query.from)) : new Date(new Date().getFullYear(), 0, 1)
    const to = req.query.to ? new Date(String(req.query.to)) : new Date()
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
 res.status(400).send('Invalid report range'); return 
}
    const supplier = agencySupplierId(req)
    // Merge migration: map legacy type-only rows onto their system
    // category before grouping, so byCategory is complete.
    if (supplier) {
      await backfillExpenseCategories(supplier)
    }
    const match: Record<string, unknown> = {
      date: { $gte: from, $lte: to },
      ...(supplier ? { supplier: new mongoose.Types.ObjectId(supplier) } : {}),
    }
    if (req.query.car && mongoose.isValidObjectId(String(req.query.car))) {
match.car = new mongoose.Types.ObjectId(String(req.query.car))
}
    const rows = await MaintenanceExpense.aggregate([
      { $match: match },
      { $group: { _id: '$type', count: { $sum: 1 }, total: { $sum: '$amount' }, paidTotal: { $sum: { $ifNull: ['$paidAmount', 0] } }, untracked: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$paidAmount', null] }, null] }, 1, 0] } }, receipts: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$receipt', null] }, null] }, 1, 0] } } } },
      { $sort: { total: -1, _id: 1 } },
    ])
    // F7 / W3 R-7 — the category report carries the same cash/accrual
    // split as the reports builder: `total` is the full accrued
    // amount, `paidTotal` is what was actually paid (null or absent
    // paidAmount counts as 0 paid, and `untracked` says how many rows
    // those are). NB: `$eq` on null alone misses rows where the field
    // is absent (SERVER-20166); the counter normalises with `$ifNull`.
    // Next pass - the same totals grouped by the agency-created category
    // (an uncategorised expense has category null/absent, which groups
    // under _id null). The lookup resolves the category name.
    const byCategoryRows = await MaintenanceExpense.aggregate([
      { $match: match },
      { $group: { _id: '$category', count: { $sum: 1 }, total: { $sum: '$amount' }, paidTotal: { $sum: { $ifNull: ['$paidAmount', 0] } }, untracked: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$paidAmount', null] }, null] }, 1, 0] } }, receipts: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$receipt', null] }, null] }, 1, 0] } } } },
      { $lookup: { from: 'MaintenanceCategory', localField: '_id', foreignField: '_id', as: 'categoryDoc' } },
      { $sort: { total: -1, _id: 1 } },
    ])
    const byCategory = byCategoryRows.map((row) => ({ category: row._id ? row._id.toString() : null, name: (row.categoryDoc as Array<{ name?: string }> | undefined)?.[0]?.name ?? null, systemKey: (row.categoryDoc as Array<{ systemKey?: string }> | undefined)?.[0]?.systemKey ?? null, count: row.count, total: Number(Number(row.total).toFixed(2)), paidTotal: Number(Number(row.paidTotal || 0).toFixed(2)), untracked: row.untracked, receipts: row.receipts }))
    const categories = rows.map((row) => ({ category: row._id, count: row.count, total: Number(Number(row.total).toFixed(2)), paidTotal: Number(Number(row.paidTotal || 0).toFixed(2)), untracked: row.untracked, receipts: row.receipts }))
    res.json({ currency: env.BASE_CURRENCY.toUpperCase(), from, to, total: Number(categories.reduce((sum, row) => sum + row.total, 0).toFixed(2)), paidTotal: Number(categories.reduce((sum, row) => sum + row.paidTotal, 0).toFixed(2)), untrackedCount: categories.reduce((sum, row) => sum + row.untracked, 0), categories, byCategory })
  } catch (err) {
 logger.error('[maintenanceExpense.report]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}


