import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import { sendApiError, tForRequest } from '../utils/apiError'
import { CSV_BOM, CSV_EOL, escapeCsvCell as escapeCsv } from '../utils/csv'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import CashSession from '../models/CashSession'
import CashMovement from '../models/CashMovement'
import RentalPayment from '../models/RentalPayment'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'
import Location from '../models/Location'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { AgencyPermission, agencySupplierId, hasAgencyPermission, locationScope, logAdminResourceAccess, sessionInLocationScope } from '../utils/agencyAuthorization'
import { resolveCashSessionLocation } from '../utils/cashSessionLocation'
import { normalizeLedgerAmount } from '../utils/ledger'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { approvalRequiredFor, findLatestApproval, produceApprovalRequest } from '../utils/approvalProducer'
import { selfDecisionAllowed } from '../utils/approvalPolicy'
import { postedStatusOr } from '../utils/postedStatus'
import { parseDateRange } from '../utils/casablancaDate'
import { DEFAULT_PAGE_SIZE, parsePagination, pagedResponse, paginationSkip } from '../utils/pagination'
import { renderCashSessionPdf } from '../utils/cashSessionPdf'
import { drawerTrashedReconciliation } from '../utils/moneyTruth'
import * as env from '../config/env.config'

const currency = () => env.BASE_CURRENCY.toUpperCase()

// R18 — counter (RecordCash without ManageCash) may open only at the
// chained balance and close only at discrepancy 0. Any opening
// difference (including a nonzero first-session opening) or closing
// discrepancy needs ManageCash (Owner/Manager/Accountant/admin).
const canManageCash = (req: Request): boolean => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) return true
  if (req.user?.type === bookcarsTypes.UserType.Supplier) return true
  return hasAgencyPermission(req.agency, AgencyPermission.ManageCash)
}

const adminSupplierSelector = (req: Request) => {
  const raw = req.body?.supplier ?? req.query.supplier ?? req.params.supplierId
  return typeof raw === 'string' && mongoose.isValidObjectId(raw) ? new mongoose.Types.ObjectId(raw) : undefined
}

const effectiveSupplierId = (req: Request) => {
  const agency = agencySupplierId(req)
  if (agency) return agency
  if (req.user?.type !== bookcarsTypes.UserType.Admin) return undefined
  const selected = adminSupplierSelector(req)
  return selected?.toString()
}

const getScope = (req: Request): Record<string, unknown> => {
  if (req.user?.type !== bookcarsTypes.UserType.Admin) {
    return { supplier: agencySupplierId(req) || '000000000000000000000000' }
  }
  // Platform admins may narrow the cash view to one agency. Without an explicit
  // selector the unscoped view is retained for backward-compatible reporting.
  const supplier = adminSupplierSelector(req)
  return supplier ? { supplier } : {}
}

// GA #9 slice 3 - branch scope on cash sessions. Scoped staff only
// reach sessions of their branch (legacy agency-wide sessions are
// out: they mix every branch's cash). Unscoped/owner/admin queries
// are byte-unchanged.
const sessionLocationClause = (req: Request): Record<string, unknown> => {
  const scope = locationScope(req.agency)
  return scope ? { location: { $in: scope } } : {}
}

const sessionScopeFilter = (req: Request): Record<string, unknown> => ({
  ...getScope(req),
  ...sessionLocationClause(req),
})

// GA #9 slice 3 - resolve + validate the branch for open /
// previous-close: scoped single-branch defaults, scoped
// multi-branch must name one, another branch is refused, and the
// branch must be this agency's own location.
const resolveRequestedCashLocation = async (
  req: Request,
  supplierId: string,
  requested: unknown,
): Promise<{ locationId?: string, status?: number, message?: string }> => {
  const resolved = resolveCashSessionLocation(
    req.agency,
    typeof requested === 'string' && requested ? requested : undefined,
  )
  if ('error' in resolved && resolved.error === 'LOCATION_OUT_OF_SCOPE') {
    return { status: 403, message: 'LOCATION_OUT_OF_SCOPE: This branch is outside your assigned locations.' }
  }
  if ('error' in resolved && resolved.error === 'LOCATION_REQUIRED') {
    return { status: 400, message: 'LOCATION_REQUIRED: Choose the branch for this cash session.' }
  }
  const locationId = 'locationId' in resolved ? resolved.locationId : undefined
  if (locationId) {
    if (!mongoose.isValidObjectId(locationId)) {
      return { status: 400, message: 'Invalid cash session location' }
    }
    const owned = await Location.countDocuments({ _id: locationId, supplier: supplierId })
    if (!owned) {
      return { status: 400, message: 'Cash session location must be one of this agency locations' }
    }
  }
  return { locationId }
}

export const listSessions = async (req: Request, res: Response) => {
  try {
    // F6 / W3 X-1 — server-side pagination + status / account filters.
    // R31 (gap-hunt #5): always one bounded page; no page/size
    // defaults to page 1 x DEFAULT_PAGE_SIZE (fines shape), total
    // pinned so no session silently vanishes past page 1.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter: Record<string, unknown> = { ...sessionScopeFilter(req) }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!Object.values(bookcarsTypes.CashSessionStatus).includes(req.query.status as bookcarsTypes.CashSessionStatus)) {
        res.status(400).send('Invalid cash session status filter')
        return
      }
      filter.status = req.query.status
    }
    if (typeof req.query.account === 'string' && req.query.account) {
      if (!Object.values(bookcarsTypes.CashAccountType).includes(req.query.account as bookcarsTypes.CashAccountType)) {
        res.status(400).send('Invalid cash account filter')
        return
      }
      filter.account = req.query.account
    }
    const total = await CashSession.countDocuments(filter)
    const sessions = await CashSession.find(filter).sort({ openedAt: -1, _id: -1 }).skip(paginationSkip(pagination)).limit(pagination.size)
    res.json(pagedResponse(sessions, total, pagination))
} catch (err) {
 logger.error('[cash.listSessions]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const current = async (req: Request, res: Response) => {
  try {
    const account = String(req.query.account || bookcarsTypes.CashAccountType.Cash) as bookcarsTypes.CashAccountType
    // GA #9 slice 3 - a named branch narrows to that drawer; asking
    // for a branch outside scope answers null (no existence leak).
    const requestedLocation = typeof req.query.locationId === 'string' && req.query.locationId
      ? req.query.locationId
      : undefined
    if (requestedLocation && !sessionInLocationScope(req.agency, requestedLocation)) {
      res.json(null); return
    }
    const session = await CashSession.findOne({
      ...sessionScopeFilter(req),
      ...(requestedLocation ? { location: requestedLocation } : {}),
      account,
      status: bookcarsTypes.CashSessionStatus.Open,
    }).sort({ openedAt: -1 })
    res.json(session || null)
  } catch (err) {
 logger.error('[cash.current]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const open = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const supplierId = effectiveSupplierId(req)
    if (!user || !supplierId) {
 res.status(403).send('Agency membership is required'); return 
}
    const account = req.body?.account || bookcarsTypes.CashAccountType.Cash
    if (!Object.values(bookcarsTypes.CashAccountType).includes(account)) {
      res.status(400).send('Invalid cash session'); return
    }
    // GA #9 slice 3 - branch drawer resolution (see helper). The
    // opening chain and the already-open check below are per
    // branch: branch A cash never chains into branch B.
    const locationResolution = await resolveRequestedCashLocation(req, supplierId, req.body?.locationId)
    if (locationResolution.status) {
      res.status(locationResolution.status).send(locationResolution.message); return
    }
    const locationId = locationResolution.locationId
    const locationFilter = locationId ? { location: locationId } : { location: null }
    // F6 / W3 C-1 — the opening balance chains from the previous counted
    // close of the same (supplier, account): cash can no longer appear
    // or vanish between sessions unnoticed. Omitted means "chain": the
    // previous countedClosingBalance (0 on a first session). An explicit
    // value that differs from the chained balance requires a recorded
    // opening difference reason (>= 3 chars); an explicit value equal to
    // the chain, or a first session, needs none. The chained value and
    // the reason (when given) are stored on the session for the audit
    // trail. A previous close in another currency never chains.
    const previous = await CashSession.findOne({ supplier: supplierId, account, ...locationFilter, status: bookcarsTypes.CashSessionStatus.Closed }).sort({ closedAt: -1 })
    const chained = previous && previous.currency === currency() && previous.countedClosingBalance !== undefined
      ? normalizeLedgerAmount(previous.countedClosingBalance, currency())
      : undefined
    const hasExplicitOpening = req.body?.openingBalance !== undefined && req.body?.openingBalance !== null && req.body?.openingBalance !== ''
    const openingBalance = hasExplicitOpening
      ? normalizeLedgerAmount(typeof req.body?.openingBalance === 'number' ? req.body.openingBalance : NaN, currency())
      : (chained ?? 0)
    if (!Number.isFinite(openingBalance) || openingBalance < 0 || exceedsMoneyCeiling(openingBalance, currency())) {
      res.status(400).send('Invalid cash session'); return
    }
    const openingDifferenceReason = String(req.body?.openingDifferenceReason || '').trim()
    if (!canManageCash(req) && openingBalance !== (chained ?? 0)) {
      res.status(403).send('CASH_OPENING_DIFFERENCE_FORBIDDEN: Counter staff may open only at the chained opening balance. An opening difference needs ManageCash (Owner/Manager/Accountant).'); return
    }
    if (hasExplicitOpening && chained !== undefined && openingBalance !== chained && openingDifferenceReason.length < 3) {
      res.status(400).send('Opening balance differs from the previous counted close; an opening difference reason is required'); return
    }
    const existing = await CashSession.findOne({ supplier: supplierId, account, ...locationFilter, status: bookcarsTypes.CashSessionStatus.Open })
    if (existing) {
 res.status(409).send('An open cash session already exists'); return 
}
    const session = await CashSession.create({
      supplier: supplierId,
      ...(locationId ? { location: locationId } : {}),
      account,
      currency: currency(),
      openedAt: new Date(),
      openedBy: user._id,
      openingBalance,
      previousClosingBalance: chained,
      openingDifferenceReason: openingDifferenceReason || undefined,
      status: bookcarsTypes.CashSessionStatus.Open,
    })
    res.status(201).json(session)
  } catch (err) {
    // R9-38 — the concurrent double-open loses the pre-check race
    // and hits the unique partial index (supplier, account, status
    // Open) on CashSession.create: answer the same 409 the pre-check
    // returns, not a generic 400. Any 11000 here is that index (the
    // only write in open()).
    if ((err as { code?: unknown })?.code === 11000) {
      res.status(409).send('An open cash session already exists')
      return
    }
 logger.error('[cash.open]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

// F6 / W3 C-1 — the chained opening for the open-session dialog: the
// previous closed session's counted balance for this (supplier,
// account), or null on a first session. ReadCash, like the session
// reads; the operator sees the chain before opening.
export const previousClose = async (req: Request, res: Response) => {
  try {
    const supplierId = effectiveSupplierId(req)
    if (!supplierId) {
      res.status(403).send('Agency membership is required'); return
    }
    const account = String(req.query.account || bookcarsTypes.CashAccountType.Cash) as bookcarsTypes.CashAccountType
    if (!Object.values(bookcarsTypes.CashAccountType).includes(account)) {
      res.status(400).send('Invalid cash account'); return
    }
    // GA #9 slice 3 - the chained opening is per branch drawer.
    const locationResolution = await resolveRequestedCashLocation(req, supplierId, req.query.locationId)
    if (locationResolution.status) {
      res.status(locationResolution.status).send(locationResolution.message); return
    }
    const locationFilter = locationResolution.locationId
      ? { location: locationResolution.locationId }
      : { location: null }
    const previous = await CashSession.findOne({ supplier: supplierId, account, ...locationFilter, status: bookcarsTypes.CashSessionStatus.Closed }).sort({ closedAt: -1 })
    if (!previous || previous.currency !== currency() || previous.countedClosingBalance === undefined) {
      res.json(null); return
    }
    res.json({
      sessionId: previous._id,
      closedAt: previous.closedAt,
      countedClosingBalance: normalizeLedgerAmount(previous.countedClosingBalance, currency()),
      currency: previous.currency,
    })
  } catch (err) {
    logger.error('[cash.previousClose]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const listMovements = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.sessionId)) {
 res.status(400).send('Invalid session'); return 
}
    // GH-07 — a platform admin reached this session without a selector;
    // audit with the session's agency (the middleware deferred to this
    // controller because the path carries the session id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetSession = await CashSession.findById(req.params.sessionId).select('supplier').lean()
      await logAdminResourceAccess(req, targetSession?.supplier?.toString(), 'cash:list-movements')
    }

    const session = await CashSession.findOne({ _id: req.params.sessionId, ...sessionScopeFilter(req) })
    if (!session) {
 res.sendStatus(404); return 
}
    // F6 / W3 X-1 — server-side pagination + direction / source /
    // status filters. R31 (gap-hunt #5): always one bounded page;
    // no page/size defaults to page 1 x DEFAULT_PAGE_SIZE.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter: Record<string, unknown> = { session: session._id, ...getScope(req) }
    if (typeof req.query.direction === 'string' && req.query.direction) {
      if (!Object.values(bookcarsTypes.CashMovementDirection).includes(req.query.direction as bookcarsTypes.CashMovementDirection)) {
        res.status(400).send('Invalid cash movement direction filter')
        return
      }
      filter.direction = req.query.direction
    }
    if (typeof req.query.source === 'string' && req.query.source) {
      if (!Object.values(bookcarsTypes.CashMovementSource).includes(req.query.source as bookcarsTypes.CashMovementSource)) {
        res.status(400).send('Invalid cash movement source filter')
        return
      }
      filter.source = req.query.source
    }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!['pending', 'confirmed'].includes(req.query.status)) {
        res.status(400).send('Invalid cash movement status filter')
        return
      }
      filter.status = req.query.status
    }
    const total = await CashMovement.countDocuments(filter)
    const movements = await CashMovement.find(filter).sort({ date: -1, createdAt: -1, _id: -1 }).skip(paginationSkip(pagination)).limit(pagination.size)
    res.json(pagedResponse(movements, total, pagination))
  } catch (err) {
 logger.error('[cash.listMovements]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}


const cashLocks = new Map<string, Promise<void>>()

const withCashLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
  const previous = cashLocks.get(key) || Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
 release = resolve 
})
  const queued = previous.then(() => current)
  cashLocks.set(key, queued)
  await previous
  try {
 return await fn() 
} finally {
    release()
    if (cashLocks.get(key) === queued) {
cashLocks.delete(key)
}
  }
}

const supportsTransactions = () => {
  const client = mongoose.connection.getClient() as any
  const topologyType = client?.topology?.description?.type
  return !!topologyType && topologyType !== 'Single' && topologyType !== 'Unknown'
}

// Only confirmed movements count toward balances: counter-agent entries
// stay pending until confirmed (owner decision 1.5, GA-P10-DECISIONS-01);
// movements written before the status field existed count as confirmed.
// R8-37 — the match also counts an explicit null status as confirmed
// (same rule as computeSessionBalance, the Z-report and the
// confirmMovement restamp: `!movement.status || status ===
// 'confirmed'`). Before, sessionBalance excluded null-status rows
// while close() and the journal counted them, so the creation-time
// balance checks could disagree with the close by exactly those rows.
const confirmedMovementMatch = { $or: [{ status: 'confirmed' }, { status: { $exists: false } }, { status: null }] }

// R3-12 — true when err is a duplicate-key error from the idempotencyKey
// unique index (a concurrent double-create whose save collided after the
// winner's movement landed). Mirrors rentalPaymentController's
// isDuplicateKeyError.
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

const sessionBalance = async (sessionId: mongoose.Types.ObjectId, session?: mongoose.ClientSession) => {
  const aggregate = CashMovement.aggregate([
    { $match: { session: sessionId, ...confirmedMovementMatch } },
    { $group: { _id: null, balance: { $sum: { $cond: [
      { $eq: ['$direction', bookcarsTypes.CashMovementDirection.In] }, '$amount', { $multiply: ['$amount', -1] },
    ] } } } },
  ])
  if (session) {
aggregate.session(session)
}
  const rows = await aggregate
  return Number(rows[0]?.balance || 0)
}

const transferWithinSession = async (input: {
  supplierId: mongoose.Types.ObjectId
  fromSessionId: mongoose.Types.ObjectId
  toSessionId: mongoose.Types.ObjectId
  amount: number
  date: Date
  idempotencyKey: string
  reference?: string
  note?: string
  actorId: mongoose.Types.ObjectId
}, dbSession?: mongoose.ClientSession) => {
  const existingQuery = CashMovement.findOne({ idempotencyKey: input.idempotencyKey })
  if (dbSession) {
existingQuery.session(dbSession)
}
  const existing = await existingQuery
  if (existing) {
    if (existing.supplier.toString() !== input.supplierId.toString()
      || existing.session.toString() !== input.fromSessionId.toString()
      || existing.direction !== bookcarsTypes.CashMovementDirection.Out
      || !existing.transferId) {
throw new Error('Cash transfer idempotency key is already used')
}
    const destinationQuery = CashMovement.findById(existing.transferId)
    if (dbSession) {
destinationQuery.session(dbSession)
}
    const destination = await destinationQuery
    if (!destination || destination.session.toString() !== input.toSessionId.toString()
      || destination.amount !== input.amount) {
throw new Error('Cash transfer idempotency key does not match')
}
    // R8-34 — mirror R7-23 (createMovement) in the transfer replay:
    // the date and the reference/note are part of the transfer's
    // identity, so a mutated retry under the same key is a conflicting
    // write (409), not a replay. The date is compared by UTC calendar
    // day, not by millisecond — the G3-D1 idiom from the ledger replay
    // (R8-23): a retry re-mints `new Date()`, so an exact timestamp
    // would 409 a legitimate replay; a transfer's date is a business
    // day, and a replay dated a different day is a different transfer.
    // Reference/note compare empty-normalised (the endpoint passes
    // `reference || undefined`, so an omitted value and an empty one
    // are the same transfer).
    const sameDay = (a: Date, b: Date) => a.getUTCFullYear() === b.getUTCFullYear()
      && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate()
    if (!sameDay(new Date(existing.date), new Date(input.date))
      || (existing.reference || '') !== (input.reference || '')
      || (existing.note || '') !== (input.note || '')) {
      throw new Error('Cash transfer idempotency key does not match')
    }
    return { from: existing, to: destination }
  }

  const sessionsQuery = CashSession.find({
    _id: { $in: [input.fromSessionId, input.toSessionId] },
    supplier: input.supplierId,
    status: bookcarsTypes.CashSessionStatus.Open,
  })
  if (dbSession) {
sessionsQuery.session(dbSession)
}
  const sessions = await sessionsQuery
  const from = sessions.find((item) => item._id.equals(input.fromSessionId))
  const to = sessions.find((item) => item._id.equals(input.toSessionId))
  if (!from || !to) {
throw new Error('Cash session not found')
}
  if (from._id.equals(to._id) || from.currency !== to.currency) {
throw new Error('Open cash sessions must share an agency and currency')
}

  const currentBalance = from.openingBalance + await sessionBalance(from._id, dbSession)
  if (input.amount > currentBalance + 0.000001) {
throw new Error('Transfer exceeds the source account balance')
}

  const source = new CashMovement({
    supplier: input.supplierId, session: from._id, location: from.location, account: from.account, currency: from.currency,
    date: input.date, direction: bookcarsTypes.CashMovementDirection.Out,
    amount: input.amount, source: bookcarsTypes.CashMovementSource.Transfer,
    idempotencyKey: input.idempotencyKey, reference: input.reference, note: input.note,
    actor: input.actorId,
  })
  const destination = new CashMovement({
    supplier: input.supplierId, session: to._id, location: to.location, account: to.account, currency: to.currency,
    date: input.date, direction: bookcarsTypes.CashMovementDirection.In,
    amount: input.amount, source: bookcarsTypes.CashMovementSource.Transfer,
    reference: input.reference, note: input.note, actor: input.actorId,
  })
  source.transferId = destination._id
  destination.transferId = source._id
  if (dbSession) {
    await source.save({ session: dbSession })
    await destination.save({ session: dbSession })
  } else {
    await source.save()
    try {
 await destination.save() 
} catch (error) {
 await CashMovement.deleteOne({ _id: source._id }); throw error 
}
  }
  return { from: source, to: destination }
}

export const transfer = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const supplierId = effectiveSupplierId(req)
    const fromSessionId = req.body?.fromSession
    const toSessionId = req.body?.toSession
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
    const amount = normalizeLedgerAmount(typeof req.body?.amount === 'number' ? req.body.amount : Number.NaN, currency())
    const date = new Date(req.body?.date || new Date())
    const reference = String(req.body?.reference || '').trim()
    const note = String(req.body?.note || '').trim()
    if (!user || !supplierId || !mongoose.isValidObjectId(fromSessionId) || !mongoose.isValidObjectId(toSessionId)
      || fromSessionId === toSessionId || idempotencyKey.length < 8 || idempotencyKey.length > 200
      || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, currency()) || Number.isNaN(date.getTime())
      || reference.length > 160 || note.length > 1000) {
      res.status(400).send('Invalid cash transfer'); return
    }
    // GA #9 slice 3 - both drawers must be in branch scope; an
    // out-of-scope session answers 404 like a missing one.
    if (locationScope(req.agency)) {
      const scopedSessions = await CashSession.find({
        _id: { $in: [fromSessionId, toSessionId] },
        supplier: supplierId,
      }).select('location').lean()
      if (scopedSessions.length !== 2
        || scopedSessions.some((item) => !sessionInLocationScope(req.agency, item.location?.toString()))) {
        res.status(404).send('Cash session not found'); return
      }
    }
    const lockKey = `${supplierId}:${fromSessionId}:${toSessionId}`
    const result = await withCashLock(lockKey, async () => {
      const input = {
        supplierId: new mongoose.Types.ObjectId(supplierId),
        fromSessionId: new mongoose.Types.ObjectId(fromSessionId),
        toSessionId: new mongoose.Types.ObjectId(toSessionId), amount, date, idempotencyKey,
        reference: reference || undefined, note: note || undefined,
        actorId: new mongoose.Types.ObjectId(user._id),
      }
      if (supportsTransactions()) {
return mongoose.connection.transaction((dbSession) => transferWithinSession(input, dbSession))
}
      return transferWithinSession(input)
    })
    res.status(201).json(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cash transfer failed'
    const notFound = message.includes('Cash session not found')
    const conflict = message.includes('idempotency') || message.includes('exceeds') || message.includes('Open cash')
    logger.error('[cash.transfer]', err)
    res.status(notFound ? 404 : conflict ? 409 : 400).send(message)
  }
}

export const createMovement = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const supplierId = effectiveSupplierId(req)
    if (!user || !supplierId || !mongoose.isValidObjectId(req.params.sessionId)) {
 res.status(400).send('Invalid cash movement'); return 
}
    const session = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId, ...sessionLocationClause(req), status: bookcarsTypes.CashSessionStatus.Open })
    if (!session) {
 res.status(404).send('Open cash session not found'); return 
}
    const date = new Date(req.body?.date)
    const amount = normalizeLedgerAmount(typeof req.body?.amount === 'number' ? req.body.amount : Number.NaN, session.currency)
    const direction = req.body?.direction
    const source = req.body?.source || bookcarsTypes.CashMovementSource.Manual
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : undefined
    const reference = String(req.body?.reference || '').trim()
    const reason = String(req.body?.reason || '').trim()
    const note = String(req.body?.note || '').trim() || reason
    // REA Car-Pro #12 - manual other-income classification. Only a
    // manual In may carry it: a classified Out would fake an expense
    // category (expenses belong in Maintenance) and a classified
    // system movement would fake linkage. Method must match the
    // session account so the journal never claims drawer cash for
    // bank money (or the reverse); omitted method derives from the
    // account. Category itself stays optional at the API (legacy
    // callers): unclassified manual ins are named in journal/report
    // totals and never counted as revenue. The admin door requires it.
    const incomeCategory = typeof req.body?.incomeCategory === 'string' && req.body.incomeCategory
      ? req.body.incomeCategory as bookcarsTypes.OtherIncomeCategory
      : undefined
    const carId = typeof req.body?.car === 'string' && req.body.car ? req.body.car : undefined
    const method = typeof req.body?.method === 'string' && req.body.method
      ? req.body.method as bookcarsTypes.RentalPaymentMethod
      : undefined
    const isManualIn = source === bookcarsTypes.CashMovementSource.Manual
      && direction === bookcarsTypes.CashMovementDirection.In
    const methodMatchesAccount = !method
      || (session.account === bookcarsTypes.CashAccountType.Cash
        ? method === bookcarsTypes.RentalPaymentMethod.Cash
        : method === bookcarsTypes.RentalPaymentMethod.BankTransfer
          || method === bookcarsTypes.RentalPaymentMethod.Card
          || method === bookcarsTypes.RentalPaymentMethod.Cheque)
    const classificationInvalid = (!isManualIn && (incomeCategory || carId || method))
      || (incomeCategory !== undefined && !Object.values(bookcarsTypes.OtherIncomeCategory).includes(incomeCategory))
      || (method !== undefined && !Object.values(bookcarsTypes.RentalPaymentMethod).includes(method))
      || !methodMatchesAccount
      || (carId !== undefined && !mongoose.isValidObjectId(carId))
    const storedMethod = isManualIn
      ? method || (session.account === bookcarsTypes.CashAccountType.Cash
        ? bookcarsTypes.RentalPaymentMethod.Cash
        : bookcarsTypes.RentalPaymentMethod.BankTransfer)
      : undefined
    // R15-B13 — system sources are created by the ledger/transfer
    // paths with a linked record; a manual create claiming one
    // fakes that linkage. A manual Out needs a reason (note/reason,
    // 3-1000 chars): money leaving the drawer is never unexplained.
    const systemSources: string[] = [
      bookcarsTypes.CashMovementSource.RentalPayment,
      bookcarsTypes.CashMovementSource.ExpensePayment,
      bookcarsTypes.CashMovementSource.Transfer,
    ]
    if (Number.isNaN(date.getTime()) || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, session.currency)
      || !Object.values(bookcarsTypes.CashMovementDirection).includes(direction)
      || !Object.values(bookcarsTypes.CashMovementSource).includes(source)
      || systemSources.includes(source)
      || reference.length > 160 || note.length > 1000
      || classificationInvalid
      || (direction === bookcarsTypes.CashMovementDirection.Out && note.length < 3)
      // F6 / W3 C-2 — a movement is dated inside the session it belongs
      // to: never before the session opened.
      || date.getTime() < new Date(session.openedAt).getTime()) {
      res.status(400).send(direction === bookcarsTypes.CashMovementDirection.Out && note.length < 3
        ? 'CASH_MOVEMENT_REASON: A manual cash-out movement requires a reason (note, 3 to 1000 characters).'
        : systemSources.includes(source)
          ? 'CASH_MOVEMENT_SOURCE: System movement sources cannot be created manually.'
          : classificationInvalid
            ? 'CASH_MOVEMENT_CLASSIFICATION: Category, car and method classify a manual cash-in only, and the method must match the session account (cash drawer = cash; bank session = bank transfer or card).'
            : 'Invalid cash movement'); return
    }
    if (carId) {
      const car = await Car.findOne({ _id: carId, supplier: supplierId, deletedAt: null }).select('_id').lean()
      if (!car) {
        res.status(400).send('CASH_MOVEMENT_CAR: The selected car does not belong to this agency.')
        return
      }
    }
    if (idempotencyKey) {
      const existing = await CashMovement.findOne({ idempotencyKey, supplier: supplierId, session: session._id })
      if (existing) {
        // R7-23 — a replay must match the original movement exactly:
        // a different amount, direction, source or date under the same
        // key is a conflicting write, not a replay (same rule as the
        // transfer replay check in transferWithinSession).
        if (existing.amount !== amount || existing.direction !== direction || existing.source !== source || new Date(existing.date).getTime() !== date.getTime() || (existing.incomeCategory || undefined) !== incomeCategory || String(existing.car || '') !== String(carId || '') || (existing.method || undefined) !== storedMethod) {
          res.status(409).send('CASH_MOVEMENT_IDEMPOTENCY_MISMATCH: This idempotency key was already used for a different cash movement.')
          return
        }
        res.status(200).json(existing)
        return
      }
    }
    // 25 Dec 2026 (maint money/dup) — natural-duplicate soft
    // warning for manual movements: same session + direction +
    // amount on the same calendar day as an existing manual
    // movement (new key) looks like a double recording — including
    // the cross-door case where a paper/bill was already paid in
    // Maintenance and is typed again here. Confirming resends with
    // confirmDuplicate:true and the SAME idempotency key; a
    // different amount/direction/day records directly.
    if (source === bookcarsTypes.CashMovementSource.Manual && req.body?.confirmDuplicate !== true) {
      const dayStart = new Date(date); dayStart.setHours(0, 0, 0, 0)
      const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1)
      const suspected = await CashMovement.findOne({
        supplier: supplierId,
        session: session._id,
        direction,
        amount: { $gte: amount - 0.005, $lte: amount + 0.005 },
        source: bookcarsTypes.CashMovementSource.Manual,
        date: { $gte: dayStart, $lt: dayEnd },
        ...(idempotencyKey ? { idempotencyKey: { $ne: idempotencyKey } } : {}),
      }).select('_id').lean()
      if (suspected) {
        res.status(409).send(`NATURAL_DUPLICATE_SUSPECTED: A manual movement of ${amount} ${session.currency} in this direction was already recorded today in this session. Record a second one only if this is separate money — garage bills and car papers belong in Maintenance, not here.`)
        return
      }
    }
    // Owner decision 1.5: counter-agent entries are recorded pending and
    // do not count toward the session balance until confirmed.
    // R15-B13 — a manual Out at/above the 10,000 MAD threshold is
    // approval-gated like a manual debit: recorded pending, queue
    // request opened below, confirmable only once approved.
    const approvalGatedOut = direction === bookcarsTypes.CashMovementDirection.Out
      && approvalRequiredFor(amount, session.currency)
    const pendingEntry = req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent || approvalGatedOut
    // F6 / W3 C-2 — a manual Out must never drive the expected balance
    // negative: close() cannot store a negative expected balance (schema
    // min 0), so an unchecked Out bricks the session — closable only by
    // inventing cash. The check runs under the per-session lock, against
    // the same confirmed-only balance close() and transfer() use, and
    // names the balance in the refusal. Pending counter-agent entries do
    // not count yet, so their check happens at confirmation time instead
    // (see confirmMovement); linked ledger movements are created by the
    // ledger itself and record money that already moved (see
    // utils/ledger.ts linkLedgerCashPayment).
    const movement = await withCashLock(session._id.toString(), async () => {
      if (!pendingEntry && direction === bookcarsTypes.CashMovementDirection.Out) {
        const expectedBalance = normalizeLedgerAmount(session.openingBalance + await sessionBalance(session._id), session.currency)
        if (amount > expectedBalance + 0.000001) {
          throw new Error(`Cash movement exceeds the session balance (expected balance ${expectedBalance.toFixed(2)} ${session.currency})`)
        }
      }
      return CashMovement.create({
        supplier: supplierId,
        session: session._id,
        location: session.location,
        account: session.account,
        currency: session.currency,
        date,
        direction,
        amount,
        source,
        status: pendingEntry ? 'pending' : 'confirmed',
        ...(isManualIn && incomeCategory ? { incomeCategory } : {}),
        ...(isManualIn && carId ? { car: carId } : {}),
        ...(storedMethod ? { method: storedMethod } : {}),
        idempotencyKey,
        reference,
        note,
        actor: user._id,
      })
    })
    if (approvalGatedOut) {
      try {
        await produceApprovalRequest({
          supplier: supplierId,
          subjectType: 'cash-movement',
          subject: movement._id.toString(),
          amount,
          currency: session.currency,
          requestedBy: user._id,
          reasonCode: 'cash-movement-out',
          reasonParams: { amount, currency: session.currency, note },
          reason: `Manual cash-out of ${amount} ${session.currency}: ${note}`,
        })
      } catch (producerErr) {
        logger.error('[cash.createMovement] approval producer failed', producerErr)
      }
    }
    res.status(201).json(movement)
  } catch (err) {
    // F6 / W3 C-2 — the balance refusal is a conflict with a named
    // balance, not a generic validation error.
    if (err instanceof Error && err.message.startsWith('Cash movement exceeds the session balance')) {
      res.status(409).send(err.message)
      return
    }
    // R8-29 — the replay lookup above is scoped (key, supplier,
    // session) but the unique index is global: a same-key create in a
    // different session misses the lookup, hits the index on save, and
    // lands here as a generic 400. Re-read by key alone and answer the
    // R7-23 409 mismatch (or 200 with the original when the fields
    // match) — same rescue shape as the link endpoints'
    // isDuplicateKeyError catch. The request fields are re-derived
    // from req.body here (the try-block locals are out of scope in the
    // catch); the amount is normalised against the original movement's
    // own currency, exactly as it was stored.
    if (isDuplicateKeyError(err)) {
      const racedKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
      if (racedKey) {
        const raced = await CashMovement.findOne({ idempotencyKey: racedKey })
        if (raced) {
          const reqDate = new Date(req.body?.date)
          const reqAmount = normalizeLedgerAmount(typeof req.body?.amount === 'number' ? req.body.amount : Number.NaN, raced.currency)
          const reqDirection = req.body?.direction
          const reqSource = req.body?.source || bookcarsTypes.CashMovementSource.Manual
          const reqCategory = typeof req.body?.incomeCategory === 'string' && req.body.incomeCategory ? req.body.incomeCategory : undefined
          const reqCar = typeof req.body?.car === 'string' && req.body.car ? req.body.car : ''
          const reqMethod = typeof req.body?.method === 'string' && req.body.method ? req.body.method : undefined
          if (raced.amount !== reqAmount || raced.direction !== reqDirection || raced.source !== reqSource || new Date(raced.date).getTime() !== reqDate.getTime() || (raced.incomeCategory || undefined) !== reqCategory || String(raced.car || '') !== reqCar || (reqMethod !== undefined && (raced.method || undefined) !== reqMethod)) {
            res.status(409).send('CASH_MOVEMENT_IDEMPOTENCY_MISMATCH: This idempotency key was already used for a different cash movement.')
            return
          }
          res.status(200).json(raced)
          return
        }
      }
    }
 logger.error('[cash.createMovement]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const confirmMovement = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const supplierId = effectiveSupplierId(req)
    if (!user || !supplierId || !mongoose.isValidObjectId(req.params.sessionId) || !mongoose.isValidObjectId(req.params.movementId)) {
 res.status(400).send('Invalid cash movement confirmation'); return 
}
    const movement = await CashMovement.findOne({ _id: req.params.movementId, session: req.params.sessionId, supplier: supplierId })
    if (!movement) {
 res.sendStatus(404); return 
}
    // GA #9 slice 3 - confirming another branch's entry is a 404.
    if (locationScope(req.agency)) {
      const gateSession = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId }).select('location').lean()
      if (!gateSession || !sessionInLocationScope(req.agency, gateSession.location?.toString())) {
        res.sendStatus(404); return
      }
    }
    if (movement.status !== 'pending') {
 res.status(409).send('Only a pending cash entry can be confirmed'); return 
}
    // F6 / W3 C-2 — a pending Out never counted toward the balance when
    // recorded, so confirmation is where its balance check belongs: a
    // confirmation that would drive the expected balance negative stays
    // pending, and the session can still be closed with the entry
    // explicitly carried (see the pending-carry rules in close(), C-4).
    // The check runs under the per-session lock, against the same
    // confirmed-only balance as createMovement.
    // R11-N09 — post-close restamp gate, shared by the pre-save check
    // and the restamp retry below: a confirm that grows the discrepancy
    // past the 10,000 MAD threshold beyond the last approved figure
    // needs an Approved `cash-session-close` queue request covering
    // the new |discrepancy|, decided by someone other than the
    // confirmer. A confirm that shrinks the discrepancy, or stays below
    // the threshold, needs no gate (same tolerance as close()).
    const assertPostCloseGate = async (supplier: mongoose.Types.ObjectId | string, sessionId: string, currency: string, oldDiscrepancy: number | null | undefined, newDiscrepancy: number) => {
      // R13-ADM-01 — the discrepancy is in the session currency
      // (assertPostCloseGate's currency argument); cash sessions carry
      // no rate, so a non-MAD discrepancy fails closed (requires
      // approval) inside approvalRequiredFor.
      if (!approvalRequiredFor(Math.abs(newDiscrepancy), currency) || Math.abs(newDiscrepancy) <= Math.abs(oldDiscrepancy ?? 0)) {
        return
      }
      const gate = await findLatestApproval(supplier, 'cash-session-close', sessionId)
      const gateOk = !!gate
        && gate.status === bookcarsTypes.ApprovalDecision.Approved
        && (gate.amount || 0) >= Math.abs(newDiscrepancy)
        // 2026-12-22 owner ruling: the owner confirmer may rely on
        // their own approved gate (solo agency, no second person);
        // staff still need a different decider.
        && (gate.decidedBy?.toString() !== user._id.toString()
          || selfDecisionAllowed(req.agency?.role, 'approved', user.type))
      if (!gateOk) {
        throw new Error(`Post-close confirmation would move the discrepancy to ${newDiscrepancy.toFixed(2)} ${currency}, above the approved ${(oldDiscrepancy ?? 0).toFixed(2)} ${currency} — an Owner/Manager other than the confirmer must approve it in /approbations first`)
      }
    }
    const confirmed = await withCashLock(req.params.sessionId, async () => {
      const fresh = await CashMovement.findOne({ _id: movement._id, session: req.params.sessionId, supplier: supplierId })
      if (!fresh || fresh.status !== 'pending') {
        throw new Error('Only a pending cash entry can be confirmed')
      }
      // R15-B13 — an Out at/above the threshold confirms only with
      // an Approved gate covering it (the cash-movement request
      // createMovement opens; a cash-session-close approval covering
      // the same amount also counts — it is the same second-person
      // decision for a carried post-close entry).
      if (fresh.direction === bookcarsTypes.CashMovementDirection.Out
        && approvalRequiredFor(fresh.amount, fresh.currency)) {
        const movementGate = await findLatestApproval(supplierId, 'cash-movement', fresh._id.toString())
        const closeGate = await findLatestApproval(supplierId, 'cash-session-close', req.params.sessionId)
        const gateOk = [movementGate, closeGate].some((gate) => !!gate
          && gate.status === bookcarsTypes.ApprovalDecision.Approved
          && (gate.amount || 0) >= fresh.amount)
        if (!gateOk) {
          const pendingGate = [movementGate, closeGate].some((gate) => gate?.status === bookcarsTypes.ApprovalDecision.Pending)
          throw new Error(pendingGate
            ? `CASH_MOVEMENT_APPROVAL_PENDING: A cash-out of ${fresh.amount} ${fresh.currency} needs approval by the agency manager/owner first; the approval request is still pending.`
            : `CASH_MOVEMENT_APPROVAL_REQUIRED: A cash-out of ${fresh.amount} ${fresh.currency} needs approval by the agency manager/owner first (discrepancy gate); an approval request must be approved in /approbations.`)
        }
      }
      if (fresh.direction === bookcarsTypes.CashMovementDirection.Out) {
        const session = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId })
        if (!session) {
          throw new Error('Cash session not found')
        }
        const expectedBalance = normalizeLedgerAmount(session.openingBalance + await sessionBalance(session._id), session.currency)
        if (fresh.amount > expectedBalance + 0.000001) {
          throw new Error(`Cash movement exceeds the session balance (expected balance ${expectedBalance.toFixed(2)} ${session.currency})`)
        }
      }
      // R9-37 — post-close restamp approval re-check (R8-11 bypass
      // shape): confirming a carried pending entry AFTER its session
      // closed restamps the stored discrepancy with no approval read
      // at all. Compute the post-confirm discrepancy BEFORE saving:
      // if it reaches the 10,000 MAD threshold and grows beyond the
      // discrepancy last approved (the close-time figure, or the last
      // restamped figure — every restamp passes this same gate), the
      // confirm needs an Approved `cash-session-close` queue request
      // decided by someone other than the confirmer, covering the new
      // |discrepancy|. A confirm that shrinks the discrepancy, or
      // stays below the threshold, needs no gate (same tolerance as
      // close()).
      const closedForGate = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId, status: bookcarsTypes.CashSessionStatus.Closed })
      if (closedForGate) {
        const allBefore = await CashMovement.find({ session: closedForGate._id }).lean()
        const expectedBefore = normalizeLedgerAmount(allBefore.filter((movement) => !movement.status || movement.status === 'confirmed').reduce((sum, movement) => {
          const value = movement.amount
          return movement.direction === bookcarsTypes.CashMovementDirection.In ? sum + value : sum - value
        }, closedForGate.openingBalance), closedForGate.currency)
        const freshEffect = fresh.direction === bookcarsTypes.CashMovementDirection.In ? fresh.amount : -fresh.amount
        const expectedAfter = normalizeLedgerAmount(expectedBefore + freshEffect, closedForGate.currency)
        const newDiscrepancy = normalizeLedgerAmount((closedForGate.countedClosingBalance ?? 0) - expectedAfter, closedForGate.currency)
        await assertPostCloseGate(closedForGate.supplier, closedForGate._id.toString(), closedForGate.currency, closedForGate.discrepancy, newDiscrepancy)
      }
      fresh.status = 'confirmed'
      fresh.confirmedBy = new mongoose.Types.ObjectId(user._id)
      fresh.confirmedAt = new Date()
      await fresh.save()
      // F6 / W3 C-4 (b) — a pending entry confirmed AFTER its session
      // closed used to desync the stored figures from the Z-report
      // (which recomputes from movements). Restamp the closed session's
      // expected/discrepancy from the now-confirmed movements; the
      // counted balance stands as counted. The pending-carry figures
      // recorded at close stay as the close-time snapshot.
      // R11-N09 — DB-level guarded restamp: the pre-save gate above
      // ran against a stale figure if another process confirmed in
      // between, so re-read, re-check the gate against the FRESH
      // discrepancy, and write only if the stored discrepancy is
      // still the one the gate was checked against (conditional
      // updateOne). A lost race re-reads and retries (3 attempts);
      // a gate failure after the movement is already confirmed rolls
      // it back to pending, so the confirm refuses cleanly (409) and
      // a retry after approval lands.
      const restampClosedSession = async (): Promise<void> => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const current = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId, status: bookcarsTypes.CashSessionStatus.Closed })
          if (!current) {
            return
          }
          const allNow = await CashMovement.find({ session: current._id }).lean()
          const expectedNow = normalizeLedgerAmount(allNow.filter((movement) => !movement.status || movement.status === 'confirmed').reduce((sum, movement) => {
            const value = movement.amount
            return movement.direction === bookcarsTypes.CashMovementDirection.In ? sum + value : sum - value
          }, current.openingBalance), current.currency)
          const discrepancyNow = normalizeLedgerAmount((current.countedClosingBalance ?? 0) - expectedNow, current.currency)
          try {
            await assertPostCloseGate(current.supplier, current._id.toString(), current.currency, current.discrepancy, discrepancyNow)
          } catch (gateErr) {
            fresh.status = 'pending'
            fresh.confirmedBy = undefined
            fresh.confirmedAt = undefined
            await fresh.save()
            throw gateErr
          }
          if (current.discrepancy === undefined || current.discrepancy === null) {
            // Legacy closed session without a stored discrepancy: no
            // value to guard on — plain save (today's behaviour).
            current.expectedClosingBalance = expectedNow
            current.discrepancy = discrepancyNow
            await current.save()
            return
          }
          const updated = await CashSession.updateOne(
            { _id: current._id, discrepancy: current.discrepancy },
            { $set: { expectedClosingBalance: expectedNow, discrepancy: discrepancyNow } },
          )
          if (updated.matchedCount === 1) {
            return
          }
          // Lost the race: another process restamped first — re-read
          // and retry against the fresh figure.
        }
        // Extreme contention after 3 attempts: fall back to the plain
        // save so the confirm is never left half-applied (the figures
        // are recomputed from confirmed movements, so they stay
        // correct; only the gate check could be bypassed).
        logger.warn(`[cash.confirmMovement] Restamp guard lost the race 3 times for session ${req.params.sessionId}; falling back to a plain restamp`)
        const fallback = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId, status: bookcarsTypes.CashSessionStatus.Closed })
        if (fallback) {
          const allFallback = await CashMovement.find({ session: fallback._id }).lean()
          const expectedFallback = normalizeLedgerAmount(allFallback.filter((movement) => !movement.status || movement.status === 'confirmed').reduce((sum, movement) => {
            const value = movement.amount
            return movement.direction === bookcarsTypes.CashMovementDirection.In ? sum + value : sum - value
          }, fallback.openingBalance), fallback.currency)
          fallback.expectedClosingBalance = expectedFallback
          fallback.discrepancy = normalizeLedgerAmount((fallback.countedClosingBalance ?? 0) - expectedFallback, fallback.currency)
          await fallback.save()
        }
      }
      await restampClosedSession()
      return fresh
    })
    res.json(confirmed)
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Cash movement exceeds the session balance')) {
      res.status(409).send(err.message)
      return
    }
    if (err instanceof Error && err.message === 'Only a pending cash entry can be confirmed') {
      res.status(409).send(err.message)
      return
    }
    if (err instanceof Error && err.message.startsWith('CASH_MOVEMENT_APPROVAL_')) {
      res.status(409).send(err.message)
      return
    }
    if (err instanceof Error && err.message === 'Cash session not found') {
      res.status(404).send(err.message)
      return
    }
    // R9-37 — a post-close confirm that would push the discrepancy
    // over threshold without a second-person approval refuses 409.
    if (err instanceof Error && err.message.startsWith('Post-close confirmation would move the discrepancy')) {
      res.status(409).send(err.message)
      return
    }
 logger.error('[cash.confirmMovement]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const close = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const supplierId = effectiveSupplierId(req)
    if (!user || !supplierId || !mongoose.isValidObjectId(req.params.sessionId)) {
 res.status(400).send('Invalid cash session'); return 
}
    const session = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId, ...sessionLocationClause(req), status: bookcarsTypes.CashSessionStatus.Open })
    if (!session) {
 res.status(404).send('Open cash session not found'); return 
}
    const counted = normalizeLedgerAmount(typeof req.body?.countedClosingBalance === 'number' ? req.body.countedClosingBalance : NaN, session.currency)
    if (!Number.isFinite(counted) || counted < 0 || exceedsMoneyCeiling(counted, session.currency)) {
 res.status(400).send('Invalid counted balance'); return 
}
    // F6 / W3 C-4 — the close runs under the per-session lock so no
    // movement can land between the balance read and the save.
    const closed = await withCashLock(session._id.toString(), async () => {
      const movements = await CashMovement.find({ session: session._id }).lean()
      const pending = movements.filter((movement) => movement.status === 'pending')
      // Wave 2.6 — the close uses the SAME bucket helper as the journal,
      // so the expected balance can never diverge between the two again.
      const buckets = computeSessionBalance(session.openingBalance, session.currency, movements)
      const expected = buckets.expectedBalance
      const discrepancy = normalizeLedgerAmount(counted - expected, session.currency)
      // R8-10 — a negative expected balance is a real shortfall (a
      // reversal Out larger than the drawer), not a data quirk: refuse
      // with a named 409 instead of letting the save below throw a
      // generic 400 on the `min: 0` schema. The shortfall was flagged
      // on the session at reversal time (see ledger
      // flagReversalShortfall); the message names it so the operator
      // can top the drawer up with a recorded cash-in movement first.
      if (expected < 0) {
        const shortfall = normalizeLedgerAmount(-expected, session.currency)
        throw new Error(`Cannot close: the expected closing balance is negative by ${shortfall.toFixed(2)} ${session.currency} — a reversal refunded more cash than the drawer held${session.reversalShortfallNote ? ` (${session.reversalShortfallNote})` : ''}. Top the drawer up with a recorded cash-in movement before closing`)
      }
      // (a) Pending entries are surfaced, never silently ignored: the
      // close is refused (409, with the pending figures named) until
      // every pending entry is resolved — or the operator explicitly
      // carries them with a recorded reason. Carried entries stay
      // pending on the closed session and can still be confirmed
      // afterwards; confirming one restamps the stored figures (see
      // confirmMovement), so the Z-report never desyncs from them.
      const pendingIn = buckets.pendingIn
      const pendingOut = buckets.pendingOut
      const acknowledgePending = req.body?.acknowledgePending === true
      const pendingCarryReason = String(req.body?.pendingCarryReason || '').trim()
      if (pending.length > 0 && (!acknowledgePending || pendingCarryReason.length < 3)) {
        throw new Error(`Cannot close: ${pending.length} pending entries (in ${pendingIn.toFixed(2)}, out ${pendingOut.toFixed(2)} ${session.currency}) must be resolved or explicitly carried with a reason`)
      }
      // (c) Discrepancy approval — tolerance is ZERO by design (the
      // task fixes it; no amount is invented): any nonzero discrepancy
      // needs an explicit approval + reason, recorded on the session
      // with the approver and time. The close() schema validation
      // itself (expectedClosingBalance min 0) is untouched.
      // R8-11 — a nonzero discrepancy is approved by a SECOND person,
      // never the closer (coordinator decision D3). Below the 10,000
      // MAD threshold the closer's own approval still stands (the
      // existing path, unchanged); at or above the threshold the close
      // needs an Approved queue request for this session, decided by
      // an Owner/Manager other than the closer, and the decider is
      // recorded as the approver. A missing/insufficient/pending
      // request refuses 409 and opens a top-up request (R6-19 shape)
      // so the manager can approve it in /approbations.
      if (discrepancy !== 0 && !canManageCash(req)) {
        throw new Error(`CASH_DISCREPANCY_FORBIDDEN: Counter staff may close only with discrepancy 0; this close has a discrepancy of ${discrepancy.toFixed(2)} ${session.currency}. Ask an Owner/Manager/Accountant (ManageCash) to close it.`)
      }
      const discrepancyApproved = req.body?.discrepancyApproved === true
      const discrepancyReason = String(req.body?.discrepancyReason || '').trim()
      if (discrepancy !== 0 && (!discrepancyApproved || discrepancyReason.length < 3)) {
        throw new Error(`Closing discrepancy of ${discrepancy.toFixed(2)} ${session.currency} requires approval with a reason`)
      }
      let discrepancyGate: Awaited<ReturnType<typeof findLatestApproval>> | null = null
      // R13-ADM-01 — the discrepancy is in the session currency; cash
      // sessions carry no rate, so a non-MAD discrepancy fails closed
      // (requires approval) inside approvalRequiredFor.
      if (discrepancy !== 0 && approvalRequiredFor(Math.abs(discrepancy), session.currency)) {
        const absDiscrepancy = Math.abs(discrepancy)
        discrepancyGate = await findLatestApproval(session.supplier, 'cash-session-close', session._id.toString())
        if (!discrepancyGate) {
          await produceApprovalRequest({
            supplier: session.supplier,
            subjectType: 'cash-session-close',
            subject: session._id.toString(),
            amount: absDiscrepancy,
            currency: session.currency,
            requestedBy: user._id,
            reasonCode: 'cash-session-discrepancy',
            reasonParams: { amount: discrepancy, currency: session.currency, note: discrepancyReason },
            reason: `Cash session close discrepancy of ${discrepancy.toFixed(2)} ${session.currency} needs an Owner/Manager approval: ${discrepancyReason}`,
          })
          throw new Error(`Closing discrepancy of ${discrepancy.toFixed(2)} ${session.currency} needs an Owner/Manager approval — an approval request has been opened`)
        }
        if (discrepancyGate.status === bookcarsTypes.ApprovalDecision.Pending) {
          throw new Error(`Closing discrepancy of ${discrepancy.toFixed(2)} ${session.currency} approval is pending`)
        }
        if (discrepancyGate.status === bookcarsTypes.ApprovalDecision.Rejected) {
          throw new Error(`Closing discrepancy of ${discrepancy.toFixed(2)} ${session.currency} approval was rejected`)
        }
        if ((discrepancyGate.amount || 0) < absDiscrepancy) {
          await produceApprovalRequest({
            supplier: session.supplier,
            subjectType: 'cash-session-close',
            subject: session._id.toString(),
            amount: absDiscrepancy,
            currency: session.currency,
            requestedBy: user._id,
            reasonCode: 'cash-session-discrepancy',
            reasonParams: {
              amount: discrepancy, currency: session.currency,
              topUpApprovedAmount: discrepancyGate.amount || 0, topUpApprovedCurrency: session.currency,
              topUpShortfallAmount: absDiscrepancy - (discrepancyGate.amount || 0), topUpShortfallCurrency: session.currency,
            },
            reason: `Cash session close discrepancy of ${discrepancy.toFixed(2)} ${session.currency}: top-up — approved for ${discrepancyGate.amount || 0} ${session.currency}, shortfall ${absDiscrepancy - (discrepancyGate.amount || 0)} ${session.currency}`,
          })
          throw new Error(`Closing discrepancy approval is insufficient: approved for ${discrepancyGate.amount || 0} ${session.currency} but the discrepancy is ${absDiscrepancy} ${session.currency} — a top-up approval request has been opened.`)
        }
        if (discrepancyGate.decidedBy?.toString() === user._id.toString()
          && !selfDecisionAllowed(req.agency?.role, 'approved', user.type)) {
          // 2026-12-22 owner ruling: an owner closer may self-approve
          // (audited in the queue); a staff closer still needs the
          // owner/manager as second person.
          throw new Error(`Closing discrepancy of ${discrepancy.toFixed(2)} ${session.currency} cannot be approved by the closer — an Owner/Manager other than the closer must decide it`)
        }
      }
      session.status = bookcarsTypes.CashSessionStatus.Closed
      session.closedAt = new Date()
      session.closedBy = new mongoose.Types.ObjectId(user._id)
      session.expectedClosingBalance = expected
      session.countedClosingBalance = counted
      session.discrepancy = discrepancy
      session.closingNote = String(req.body?.closingNote || '').trim()
      if (pending.length > 0) {
        session.pendingCarriedCount = pending.length
        session.pendingCarriedIn = pendingIn
        session.pendingCarriedOut = pendingOut
        session.pendingCarryReason = pendingCarryReason
      }
      if (discrepancy !== 0) {
        session.discrepancyReason = discrepancyReason
        // R8-11 — at or above the threshold the approver is the queue
        // decider (never the closer); below it, the closer's own
        // approval stands as before. Both identities are recorded:
        // closedBy above, discrepancyApprovedBy here.
        session.discrepancyApprovedBy = discrepancyGate?.decidedBy
          ? new mongoose.Types.ObjectId(discrepancyGate.decidedBy)
          : new mongoose.Types.ObjectId(user._id)
        session.discrepancyApprovedAt = discrepancyGate?.decidedAt || new Date()
      }
      await session.save()
      return session
    })
    res.json(closed)
  } catch (err) {
    // The 409s above carry the actionable message; everything else is
    // the generic error, as before.
    if (err instanceof Error && err.message.startsWith('CASH_DISCREPANCY_FORBIDDEN')) {
      res.status(403).send(err.message)
      return
    }
    if (err instanceof Error && (err.message.startsWith('Cannot close:') || err.message.startsWith('Closing discrepancy'))) {
      res.status(409).send(err.message)
      return
    }
 logger.error('[cash.close]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

// ---------------------------------------------------------------------
// F6 / W3 C-5 — server-side cash journal (one scope, one set of
// figures). The old page merged three sources client-side — movements
// of the selected session only, plus ALL agency payments and ALL
// expenses (any date, any session/account) — then summed the merged
// list with payment direction hardcoded to 'in' and no status filter,
// so Reversed/Pending/Deposit payments counted as income and unpaid
// expenses as outflows, and the totals could not reconcile to any
// session. The journal is now the selected session's drawer, computed
// server-side from that session's movements under one scope:
//   - income: confirmed In movements whose purpose is not Deposit
//     (linked rent collections + manual ins);
//   - expenses: confirmed Out movements whose purpose is not Deposit
//     (manual outs + linked cash refunds/debits);
//   - deposits: confirmed In movements with purpose Deposit — drawer
//     cash held as a liability, NEVER income (the ledger's own
//     treatment: deposits are never revenue and never netted);
//   - depositRefunds (Wave 2.6, M8): confirmed Out movements with
//     purpose Deposit — a deposit handed back. Before this bucket the
//     journal ignored them while close() subtracted them, so the two
//     expected balances disagreed by exactly the refunded amount;
//   - pendingIn/pendingOut: pending entries, listed separately and
//     never counted (owner decision 1.5);
//   - net = income − expenses; expectedBalance = opening + income +
//     deposits − expenses − depositRefunds, under the same
//     confirmed-only rule close() uses, so the journal reconciles to
//     the session and to the Z-report. The buckets come from the one
//     shared helper below (computeSessionBalance), used by the journal
//     AND by close(), so the formula cannot fork again.
// Maintenance expenses are NOT journal rows: an expense has no session
// attribution (its paidAmount is self-declared and unbacked, W3 M-2),
// so attributing it to a drawer would invent the link the Z-report
// honestly refuses to invent. Expenses stay on Maintenance + Reports.
// Linked ledger payments reach the journal as movements (C-7): a
// cash-method posting creates a linked movement in the open session,
// so the drawer and the ledger agree by construction. A posted cash
// payment with no movement (no open session at posting time, or posted
// before the linkage existed) is listed under `unlinkedCashPayments`
// with its total, so the two books' difference stays visible.
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// Wave 2.6 — ONE expected-balance formula for the journal and close().
// Buckets are computed from the session's movements under one rule
// (confirmed only; deposits are a liability, never income):
//   income: In, purpose != Deposit
//   expenses: Out, purpose != Deposit
//   deposits: In, purpose == Deposit
//   depositRefunds: Out, purpose == Deposit (M8)
//   expectedBalance = opening + income + deposits - expenses
//     - depositRefunds
// which is exactly opening + Σ confirmed (In +, Out −): the same
// number close() used to compute by direction, so the two agree by
// construction. `net` stays income − expenses (deposits are not
// revenue, refunds are not expenses).
// ---------------------------------------------------------------------

type SessionMovementRow = {
  amount?: number | null
  direction: bookcarsTypes.CashMovementDirection
  status?: string | null
  purpose?: bookcarsTypes.RentalPaymentPurpose | string | null
  source?: bookcarsTypes.CashMovementSource | string | null
  incomeCategory?: bookcarsTypes.OtherIncomeCategory | string | null
}

export interface SessionBalanceBuckets {
  income: number
  expenses: number
  deposits: number
  depositRefunds: number
  pendingIn: number
  pendingOut: number
  net: number
  expectedBalance: number
  // REA Car-Pro #12 - confirmed manual-In sub-buckets of `income`.
  otherIncome: number
  floatIn: number
  unclassifiedManualIn: number
}

export const computeSessionBalance = (
  openingBalance: number,
  currency: string,
  movements: SessionMovementRow[],
): SessionBalanceBuckets => {
  const isConfirmed = (movement: SessionMovementRow) => !movement.status || movement.status === 'confirmed'
  const isDeposit = (movement: SessionMovementRow) => movement.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
  const sum = (rows: SessionMovementRow[]) => normalizeLedgerAmount(rows.reduce((total, row) => total + Number(row.amount || 0), 0), currency)
  const confirmed = movements.filter(isConfirmed)
  const pending = movements.filter((movement) => movement.status === 'pending')
  const income = sum(confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.In && !isDeposit(movement)))
  const expenses = sum(confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.Out && !isDeposit(movement)))
  const deposits = sum(confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.In && isDeposit(movement)))
  const depositRefunds = sum(confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.Out && isDeposit(movement)))
  const pendingIn = sum(pending.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.In))
  const pendingOut = sum(pending.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.Out))
  // REA Car-Pro #12 - name the manual part of income: classified
  // other income, owner float (never revenue) and unclassified
  // legacy ins. Sub-buckets only: `income`, `net` and
  // `expectedBalance` keep the drawer formula above, so nothing is
  // counted twice and close()/Z-report cannot drift.
  const manualIn = confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.In
    && movement.source === bookcarsTypes.CashMovementSource.Manual)
  const otherIncome = sum(manualIn.filter((movement) => movement.incomeCategory
    && movement.incomeCategory !== bookcarsTypes.OtherIncomeCategory.Float))
  const floatIn = sum(manualIn.filter((movement) => movement.incomeCategory === bookcarsTypes.OtherIncomeCategory.Float))
  const unclassifiedManualIn = sum(manualIn.filter((movement) => !movement.incomeCategory))
  return {
    income,
    expenses,
    deposits,
    depositRefunds,
    pendingIn,
    pendingOut,
    net: normalizeLedgerAmount(income - expenses, currency),
    expectedBalance: normalizeLedgerAmount(openingBalance + income + deposits - expenses - depositRefunds, currency),
    otherIncome,
    floatIn,
    unclassifiedManualIn,
  }
}

const JOURNAL_UNLINKED_CAP = 100

// R31 (gap-hunt #5): the journal context (session scope, Casablanca
// date window, keyword, movement filter) is shared by the JSON
// journal and the streamed CSV export, so both validate and scope
// identically and every refusal lands before any CSV byte.
const journalContext = async (req: Request) => {
  const sessionId = req.query.sessionId
  if (typeof sessionId !== 'string' || !mongoose.isValidObjectId(sessionId)) {
    throw new Error('Invalid cash session')
  }
  const session = await CashSession.findOne({ _id: sessionId, ...sessionScopeFilter(req) })
  if (!session) {
    throw new Error('Cash session not found')
  }
  // R6-14 — a date-only bound is a Casablanca wall day (from = true
  // local midnight, to = the last millisecond of that wall day), so
  // the whole `to` day is included instead of only its midnight.
  const { from, to, invalid } = parseDateRange(
    typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined,
    typeof req.query.to === 'string' && req.query.to ? req.query.to : undefined,
  )
  if (invalid) {
    throw new Error('Invalid journal date filter')
  }
  const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim().toLocaleLowerCase() : ''
  const movementFilter: Record<string, unknown> = { session: session._id }
  if (from || to) {
    movementFilter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
  }
  return { session, from, to, keyword, movementFilter }
}

// R31 (gap-hunt #5): the C-7 unlinked reconciliation (cash + bank,
// capped rows with true counts/totals) is shared by the JSON journal
// and the streamed CSV export — one definition, byte-identical
// figures in both artifacts.
const journalUnlinked = async (
  session: { supplier: mongoose.Types.ObjectId, currency: string, location?: mongoose.Types.ObjectId },
  from: Date | null,
  to: Date | null,
) => {
  // C-7 reconciliation: posted cash payments of this agency with no
  // drawer movement (no open session when posted, or pre-linkage).
  // Pending payments are not money yet and never listed here.
  // R8-05 — the posted predicate is shared (see postedStatus.ts), and
  // the two $or clauses (posted status, unlinked session) combine
  // under $and: a legacy null-status row is collected money and belongs
  // in this list.
  // A payment that already has a drawer movement IS linked, even when
  // its cashSession/bankSession stamp was never written (legacy rows):
  // listing it as unlinked made every Link tap 409 "already linked".
  // Exclude movement-backed payments from both lists, and scope each
  // list to the viewed session's currency (a foreign-currency payment
  // can never link into this session; listing it was a guaranteed 409
  // and mixed currencies into the journal total).
  const movementBackedIds = await CashMovement.distinct('rentalPayment', {
    supplier: session.supplier,
    rentalPayment: { $ne: null },
  })
  // OpFix25 A gap 1/3: unlinked cash/bank lists and totals exclude
  // payments of trashed bookings (live: 3,000 unlinked chased the
  // operator for bookings already in Trash). Restoring the booking
  // brings its payments back into the reconciliation list.
  const trashedBookingIds = (await Booking.find({
    supplier: session.supplier,
    deletedAt: { $ne: null },
  }).select('_id').lean()).map((b) => b._id)
  // GA #9 slice 3 - a branch session's reconciliation only lists
  // that branch's bookings (pickup or drop-off there); another
  // branch's unlinked payments are neither visible nor linkable
  // into this drawer. Legacy sessions keep the agency-wide list.
  const journalBranchBookingIds = session.location
    ? (await Booking.find({
      supplier: session.supplier,
      $or: [{ pickupLocation: session.location }, { dropOffLocation: session.location }],
    }).select('_id').lean()).map((b) => b._id)
    : null
  const unlinkedBookingFilter = journalBranchBookingIds
    ? { booking: { $in: journalBranchBookingIds.filter((id) => !trashedBookingIds.some((trashed) => trashed.equals(id))) } }
    : { booking: { $nin: trashedBookingIds } }
  const unlinkedFilter: Record<string, unknown> = {
    supplier: session.supplier,
    ...unlinkedBookingFilter,
    method: bookcarsTypes.RentalPaymentMethod.Cash,
    // cash409 — a Charge credit reclassifies held deposit money; it never
    // enters a drawer, so listing it as unlinked was a guaranteed 409 on
    // every Link tap (linkLedgerCashPayment returns null for Charge).
    purpose: { $ne: bookcarsTypes.RentalPaymentPurpose.Charge },
    _id: { $nin: movementBackedIds },
    $and: [
      { $or: postedStatusOr },
      { $or: [{ currency: session.currency }, { currency: { $exists: false } }, { currency: null }] },
      { $or: [{ cashSession: { $exists: false } }, { cashSession: null }] },
    ],
  }
  if (from || to) {
    unlinkedFilter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
  }
  // R3-08 — the total nets credits minus debits (signed $sum): an
  // unlinked debit (e.g. a reversal whose compensating movement could
  // not be created) must net against the total, not inflate it. The
  // $ne-Debit form treats a legacy row without a stored direction as
  // credit, matching the row mapping's default below.
  const [unlinkedRows, unlinkedTotalRows, unlinkedCashCount] = await Promise.all([
    RentalPayment.find(unlinkedFilter).sort({ date: -1 }).limit(JOURNAL_UNLINKED_CAP)
      .populate({ path: 'booking', select: 'reference' }).lean(),
    RentalPayment.aggregate([
      { $match: unlinkedFilter },
      { $group: { _id: null, total: { $sum: { $cond: [{ $ne: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] }, '$amount', { $multiply: ['$amount', -1] }] } } } },
    ]),
    RentalPayment.countDocuments(unlinkedFilter),
  ])
  const unlinkedCashPayments: bookcarsTypes.UnlinkedCashPaymentRow[] = unlinkedRows.map((payment) => ({
    id: payment._id.toString(),
    date: payment.date,
    bookingReference: (payment.booking && typeof payment.booking === 'object' ? (payment.booking as { reference?: string }).reference : undefined) || '',
    purpose: payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: payment.direction || bookcarsTypes.RentalPaymentDirection.Credit,
    status: payment.status || bookcarsTypes.RentalPaymentStatus.Posted,
    amount: Number(payment.amount || 0),
    currency: payment.currency || session.currency,
  }))
  // GH-33 - the bank mirror of the C-7 reconciliation list: posted
  // bank-transfer payments of this agency with no bank session
  // (bankSession unset). Same cap, same shape as the cash list.
  // R8-05 — shared posted predicate, combined under $and as above.
  const unlinkedBankFilter: Record<string, unknown> = {
    supplier: session.supplier,
    ...unlinkedBookingFilter,
    method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    purpose: { $ne: bookcarsTypes.RentalPaymentPurpose.Charge },
    _id: { $nin: movementBackedIds },
    $and: [
      { $or: postedStatusOr },
      { $or: [{ currency: session.currency }, { currency: { $exists: false } }, { currency: null }] },
      { $or: [{ bankSession: { $exists: false } }, { bankSession: null }] },
    ],
  }
  if (from || to) {
    unlinkedBankFilter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
  }
  // R3-08 — same netting + true count as the cash side above.
  const [unlinkedBankRows, unlinkedBankTotalRows, unlinkedBankCount] = await Promise.all([
    RentalPayment.find(unlinkedBankFilter).sort({ date: -1 }).limit(JOURNAL_UNLINKED_CAP)
      .populate({ path: 'booking', select: 'reference' }).lean(),
    RentalPayment.aggregate([
      { $match: unlinkedBankFilter },
      { $group: { _id: null, total: { $sum: { $cond: [{ $ne: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] }, '$amount', { $multiply: ['$amount', -1] }] } } } },
    ]),
    RentalPayment.countDocuments(unlinkedBankFilter),
  ])
  const unlinkedBankPayments: bookcarsTypes.UnlinkedCashPaymentRow[] = unlinkedBankRows.map((payment) => ({
    id: payment._id.toString(),
    date: payment.date,
    bookingReference: (payment.booking && typeof payment.booking === 'object' ? (payment.booking as { reference?: string }).reference : undefined) || '',
    purpose: payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: payment.direction || bookcarsTypes.RentalPaymentDirection.Credit,
    status: payment.status || bookcarsTypes.RentalPaymentStatus.Posted,
    amount: Number(payment.amount || 0),
    currency: payment.currency || session.currency,
  }))
  return {
    unlinkedCashPayments,
    unlinkedCashTotal: normalizeLedgerAmount(Number(unlinkedTotalRows[0]?.total || 0), session.currency),
    unlinkedCashCount,
    unlinkedBankPayments,
    unlinkedBankTotal: normalizeLedgerAmount(Number(unlinkedBankTotalRows[0]?.total || 0), session.currency),
    unlinkedBankCount,
  }
}

const buildJournal = async (req: Request) => {
  const { session, from, to, keyword, movementFilter } = await journalContext(req)
  const movements = await CashMovement.find(movementFilter)
    .sort({ date: -1, createdAt: -1 })
    // R6-32 — the populate carries the linked payment's method,
    // so the journal row (and the admin page) can show it instead
    // of guessing the session account's method.
    .populate({ path: 'rentalPayment', select: 'booking purpose direction status method', populate: { path: 'booking', select: 'reference deletedAt' } })
    // 25 Dec 2026 (fullproc C) - an expense-payment Out names what it
    // paid (type + car + plate) in the journal and CSV.
    .populate({ path: 'expensePayment', select: 'expense method', populate: { path: 'expense', select: 'type vendor car', populate: { path: 'car', select: 'name licensePlate' } } })
    // REA Car-Pro #12 (exact side): classified other income names its car.
    .populate({ path: 'car', select: 'name licensePlate' })
    .lean()
  const filtered = keyword
    ? movements.filter((movement) => {
      const row = journalRowOf(movement as Parameters<typeof journalRowOf>[0])
      return `${movement.reference || ''} ${movement.note || ''} ${movement.source || ''} ${movement.incomeCategory || ''} ${row.expenseType || ''} ${row.expenseCarName || ''} ${row.expenseCarPlate || ''} ${row.expenseVendor || ''} ${row.carName || ''} ${row.carPlate || ''}`.toLocaleLowerCase().includes(keyword)
    })
    : movements
  // Wave 2.6 — the journal's buckets come from the shared helper, the
  // same one close() uses (M8: deposit refunds now count).
  const buckets = computeSessionBalance(session.openingBalance, session.currency, filtered)
  // R7-10 — expectedBalance is a point-in-time session figure
  // (opening + ALL confirmed movements), not a period figure: under
  // a date filter the filtered buckets would state opening + in-range
  // movements as the session balance, disagreeing with close() and
  // the Z-report. The row list and the period buckets stay filtered;
  // only expectedBalance comes from the session's full movement set.
  const fullBuckets = (from || to)
    ? computeSessionBalance(session.openingBalance, session.currency, await CashMovement.find({ session: session._id }).lean())
    : buckets
  // OpFix26 A residual 3: movements linked to trashed bookings stay
  // in every bucket and in expectedBalance (real drawer money); the
  // totals additionally name how much of the balance they are, over
  // the same filtered movement set as the period buckets.
  const trashedDrawer = drawerTrashedReconciliation(filtered.map((movement) => ({
    amount: movement.amount,
    direction: movement.direction,
    status: movement.status,
    bookingTrashed: journalRowOf(movement as Parameters<typeof journalRowOf>[0]).bookingTrashed,
  })))
  const totals: bookcarsTypes.CashJournalTotals = {
    openingBalance: normalizeLedgerAmount(session.openingBalance, session.currency),
    income: buckets.income,
    expenses: buckets.expenses,
    deposits: buckets.deposits,
    depositRefunds: buckets.depositRefunds,
    net: buckets.net,
    pendingIn: buckets.pendingIn,
    pendingOut: buckets.pendingOut,
    expectedBalance: fullBuckets.expectedBalance,
    currency: session.currency,
    trashedIn: trashedDrawer.trashedIn,
    trashedOut: trashedDrawer.trashedOut,
    trashedNet: trashedDrawer.trashedNet,
    trashedCount: trashedDrawer.trashedCount,
    trashedPendingIn: trashedDrawer.trashedPendingIn,
    trashedPendingOut: trashedDrawer.trashedPendingOut,
    // REA Car-Pro #12 (exact side): manual-In sub-buckets inside income.
    otherIncome: buckets.otherIncome,
    floatIn: buckets.floatIn,
    unclassifiedManualIn: buckets.unclassifiedManualIn,
  }
  const unlinked = await journalUnlinked(session, from, to)
  return {
    session,
    movements: filtered,
    totals,
    ...unlinked,
  }
}

export const journalRowOf = (movement: Awaited<ReturnType<typeof buildJournal>>['movements'][number]): bookcarsTypes.CashJournalRow => {
  const linked = movement.rentalPayment && typeof movement.rentalPayment === 'object' ? movement.rentalPayment as { _id?: unknown, booking?: unknown, method?: bookcarsTypes.RentalPaymentMethod } : null
  const booking = linked?.booking && typeof linked.booking === 'object' ? linked.booking as { reference?: string, _id?: unknown, deletedAt?: Date | string | null } : null
  const expensePayment = movement.expensePayment && typeof movement.expensePayment === 'object'
    ? movement.expensePayment as { method?: bookcarsTypes.RentalPaymentMethod, expense?: unknown }
    : null
  const expense = expensePayment?.expense && typeof expensePayment.expense === 'object'
    ? expensePayment.expense as { type?: bookcarsTypes.MaintenanceExpenseType, vendor?: string, car?: unknown }
    : null
  const expenseCar = expense?.car && typeof expense.car === 'object'
    ? expense.car as { name?: string, licensePlate?: string }
    : null
  const incomeCar = movement.car && typeof movement.car === 'object'
    ? movement.car as { _id?: unknown, name?: string, licensePlate?: string }
    : null
  return {
    id: movement._id.toString(),
    date: movement.date,
    direction: movement.direction,
    source: movement.source,
    status: (movement.status || 'confirmed') as 'pending' | 'confirmed',
    purpose: movement.purpose,
    // R6-32 — the linked payment's own method (BankTransfer, Card,
    // Cash, Other): the admin page renders it instead of guessing
    // Cash for every linked row.
    method: linked?.method || expensePayment?.method || movement.method,
    reference: movement.reference,
    note: movement.note,
    amount: Number(movement.amount || 0),
    rentalPayment: linked?._id ? String(linked._id) : undefined,
    bookingReference: booking?.reference || (booking?._id ? String(booking._id).slice(-8).toUpperCase() : undefined),
    // OpFix26 A: the linked booking is in Trash; the movement and its
    // money stay in the session balance, labelled.
    bookingTrashed: !!booking?.deletedAt,
    expenseType: expense?.type,
    expenseCarName: expenseCar?.name || undefined,
    expenseCarPlate: expenseCar?.licensePlate || undefined,
    expenseVendor: expense?.vendor || undefined,
    incomeCategory: movement.incomeCategory,
    carId: incomeCar?._id ? String(incomeCar._id) : (movement.car ? String(movement.car) : undefined),
    carName: incomeCar?.name || undefined,
    carPlate: incomeCar?.licensePlate || undefined,
  }
}

export const journal = async (req: Request, res: Response) => {
  try {
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const built = await buildJournal(req)
    const rows = built.movements.map(journalRowOf)
    if (!parsed.pagination) {
      res.json({
        session: built.session as unknown as bookcarsTypes.CashSession,
        rows,
        totals: built.totals,
        unlinkedCashPayments: built.unlinkedCashPayments,
        unlinkedCashTotal: built.unlinkedCashTotal,
        unlinkedCashCount: built.unlinkedCashCount,
        unlinkedBankPayments: built.unlinkedBankPayments,
        unlinkedBankTotal: built.unlinkedBankTotal,
        unlinkedBankCount: built.unlinkedBankCount,
        total: rows.length,
        page: 1,
        size: rows.length,
      } satisfies bookcarsTypes.CashJournalResponse)
      return
    }
    const start = paginationSkip(parsed.pagination)
    const page = pagedResponse(rows.slice(start, start + parsed.pagination.size), rows.length, parsed.pagination)
    res.json({
      session: built.session as unknown as bookcarsTypes.CashSession,
      rows: page.rows,
      totals: built.totals,
      unlinkedCashPayments: built.unlinkedCashPayments,
      unlinkedCashTotal: built.unlinkedCashTotal,
      unlinkedCashCount: built.unlinkedCashCount,
      unlinkedBankPayments: built.unlinkedBankPayments,
      unlinkedBankTotal: built.unlinkedBankTotal,
      unlinkedBankCount: built.unlinkedBankCount,
      total: page.total,
      page: page.page,
      size: page.size,
    } satisfies bookcarsTypes.CashJournalResponse)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cash journal failed'
    if (message === 'Cash session not found') {
      res.status(404).send(message)
      return
    }
    logger.error('[cash.journal]', err)
    res.status(400).send(message === 'Invalid cash session' || message === 'Invalid journal date filter' ? message : tForRequest(req, 'ERROR'))
  }
}


export const journalCsv = async (req: Request, res: Response) => {
  // R31 (gap-hunt #5) — streamed, never truncated: the journal CSV
  // is the filed audit artifact, so there is no movement row cap.
  // The old handler built the whole journal (every movement with
  // populates) plus the whole CSV document in memory; now an
  // aggregation cursor (batch 500) resolves the linked payment /
  // booking / expense / car by $lookup and each row is written as
  // it arrives, with drain backpressure and cursor close on client
  // disconnect — the R27 payments-export shape. Memory is bounded
  // by the batch, not the session. Header, column order, escaping,
  // BOM, CRLF, summary and unlinked sections are byte-identical to
  // the old csvDocument output; sort keeps date/createdAt desc with
  // _id as the tiebreak the old sort left undefined, so no row can
  // repeat or vanish between batches. Totals accumulate per row
  // (raw sums, normalised once — computeSessionBalance semantics)
  // and the summary is written after the rows, exactly where it
  // always sat. The unlinked section keeps its stated 100-row cap
  // with true counts (journalUnlinked, shared with the JSON door).
  let cursor: { close: () => Promise<void> } | undefined
  let streaming = false
  try {
    const { session, from, to, keyword, movementFilter } = await journalContext(req)
    const unlinked = await journalUnlinked(session, from, to)
    // R7-10 — expectedBalance is the session figure (opening + ALL
    // confirmed movements), not the filtered period figure. Under a
    // date filter it comes from one conditional-sum aggregate over
    // the whole session, never from loading every movement.
    let fullExpectedBalance: number | undefined
    if (from || to) {
      const confirmed = { $in: [{ $ifNull: ['$status', ''] }, ['', 'confirmed']] }
      const deposit = { $eq: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Deposit] }
      const bucket = (direction: bookcarsTypes.CashMovementDirection, isDeposit: boolean) => ({
        $sum: {
          $cond: [
            { $and: [confirmed, { $eq: ['$direction', direction] }, isDeposit ? deposit : { $not: [deposit] }] },
            '$amount',
            0,
          ],
        },
      })
      const fullRows = await CashMovement.aggregate([
        { $match: { session: session._id } },
        {
          $group: {
            _id: null,
            income: bucket(bookcarsTypes.CashMovementDirection.In, false),
            expenses: bucket(bookcarsTypes.CashMovementDirection.Out, false),
            deposits: bucket(bookcarsTypes.CashMovementDirection.In, true),
            depositRefunds: bucket(bookcarsTypes.CashMovementDirection.Out, true),
          },
        },
      ])
      const full = fullRows[0] || { income: 0, expenses: 0, deposits: 0, depositRefunds: 0 }
      fullExpectedBalance = normalizeLedgerAmount(
        session.openingBalance
        + normalizeLedgerAmount(Number(full.income || 0), session.currency)
        + normalizeLedgerAmount(Number(full.deposits || 0), session.currency)
        - normalizeLedgerAmount(Number(full.expenses || 0), session.currency)
        - normalizeLedgerAmount(Number(full.depositRefunds || 0), session.currency),
        session.currency,
      )
    }
    const pipeline: mongoose.PipelineStage[] = [
      { $match: movementFilter },
      { $sort: { date: -1, createdAt: -1, _id: -1 } },
      {
        $lookup: {
          from: 'RentalPayment',
          localField: 'rentalPayment',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, booking: 1, method: 1 } }],
          as: '_rp',
        },
      },
      { $addFields: { _rpDoc: { $first: '$_rp' } } },
      {
        $lookup: {
          from: 'Booking',
          localField: '_rpDoc.booking',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, reference: 1, deletedAt: 1 } }],
          as: '_booking',
        },
      },
      {
        $lookup: {
          from: 'MaintenanceExpensePayment',
          localField: 'expensePayment',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, expense: 1, method: 1 } }],
          as: '_ep',
        },
      },
      { $addFields: { _epDoc: { $first: '$_ep' } } },
      {
        $lookup: {
          from: 'MaintenanceExpense',
          localField: '_epDoc.expense',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, type: 1, vendor: 1, car: 1 } }],
          as: '_exp',
        },
      },
      { $addFields: { _expDoc: { $first: '$_exp' } } },
      {
        $lookup: {
          from: 'Car',
          localField: '_expDoc.car',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, name: 1, licensePlate: 1 } }],
          as: '_car',
        },
      },
      {
        $project: {
          _id: 1,
          date: 1,
          direction: 1,
          source: 1,
          status: 1,
          purpose: 1,
          reference: 1,
          note: 1,
          amount: 1,
          rentalPayment: {
            $cond: [
              { $ifNull: ['$_rpDoc', false] },
              { _id: '$_rpDoc._id', method: '$_rpDoc.method', booking: { $first: '$_booking' } },
              null,
            ],
          },
          expensePayment: {
            $cond: [
              { $ifNull: ['$_epDoc', false] },
              {
                _id: '$_epDoc._id',
                method: '$_epDoc.method',
                expense: {
                  $cond: [
                    { $ifNull: ['$_expDoc', false] },
                    {
                      _id: '$_expDoc._id',
                      type: '$_expDoc.type',
                      vendor: '$_expDoc.vendor',
                      car: { $first: '$_car' },
                    },
                    null,
                  ],
                },
              },
              null,
            ],
          },
        },
      },
    ]
    const header = 'date,direction,source,status,purpose,reference,note,amount,currency,linkedPayment,bookingReference,bookingTrashed,expenseType,expenseCar,expensePlate,expenseVendor'
    cursor = CashMovement.aggregate(pipeline).cursor({ batchSize: 500 })
    res.type('text/csv')
      .set('Content-Disposition', `attachment; filename="gestion-auto-cash-journal-${session._id}.csv"`)
    streaming = true
    const write = async (chunk: string): Promise<boolean> => {
      if (res.writableEnded || res.destroyed) {
        return false
      }
      if (res.write(chunk)) {
        return true
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          res.removeListener('drain', done)
          res.removeListener('close', done)
          resolve()
        }
        res.once('drain', done)
        res.once('close', done)
      })
      return !res.writableEnded && !res.destroyed
    }
    if (!await write(CSV_BOM + header + CSV_EOL)) {
      await cursor.close()
      return
    }
    // Per-row accumulators mirroring computeSessionBalance +
    // drawerTrashedReconciliation over the filtered movement set.
    const raw = {
      income: 0, expenses: 0, deposits: 0, depositRefunds: 0, pendingIn: 0, pendingOut: 0,
      trashedIn: 0, trashedOut: 0, trashedCount: 0, trashedPendingIn: 0, trashedPendingOut: 0,
    }
    for await (const movement of cursor as unknown as AsyncIterable<Record<string, unknown>>) {
      const row = journalRowOf(movement as unknown as Parameters<typeof journalRowOf>[0])
      if (keyword
        && !`${movement.reference || ''} ${movement.note || ''} ${movement.source || ''} ${row.expenseType || ''} ${row.expenseCarName || ''} ${row.expenseCarPlate || ''} ${row.expenseVendor || ''}`.toLocaleLowerCase().includes(keyword)) {
        continue
      }
      const amount = Number(movement.amount || 0)
      const isDeposit = movement.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
      if (movement.status === 'pending') {
        if (movement.direction === bookcarsTypes.CashMovementDirection.In) {
          raw.pendingIn += amount
        } else if (movement.direction === bookcarsTypes.CashMovementDirection.Out) {
          raw.pendingOut += amount
        }
      } else if (movement.direction === bookcarsTypes.CashMovementDirection.In) {
        if (isDeposit) {
          raw.deposits += amount
        } else {
          raw.income += amount
        }
      } else if (movement.direction === bookcarsTypes.CashMovementDirection.Out) {
        if (isDeposit) {
          raw.depositRefunds += amount
        } else {
          raw.expenses += amount
        }
      }
      if (row.bookingTrashed) {
        if (movement.status === 'pending') {
          if (movement.direction === bookcarsTypes.CashMovementDirection.In) {
            raw.trashedPendingIn += amount
          } else if (movement.direction === bookcarsTypes.CashMovementDirection.Out) {
            raw.trashedPendingOut += amount
          }
        } else if (movement.direction === bookcarsTypes.CashMovementDirection.In) {
          raw.trashedIn += amount
          raw.trashedCount += 1
        } else if (movement.direction === bookcarsTypes.CashMovementDirection.Out) {
          raw.trashedOut += amount
          raw.trashedCount += 1
        }
      }
      const line = [
        row.date ? new Date(row.date).toISOString() : '',
        row.direction,
        row.source,
        row.status,
        row.purpose || '',
        row.reference || '',
        row.note || '',
        Number(row.amount || 0).toFixed(2),
        session.currency,
        row.rentalPayment || '',
        row.bookingReference || '',
        row.bookingTrashed ? 'true' : 'false',
        row.expenseType || '',
        row.expenseCarName || '',
        row.expenseCarPlate || '',
        row.expenseVendor || '',
      ].map(escapeCsv).join(',')
      if (!await write(line + CSV_EOL)) {
        await cursor.close()
        return
      }
    }
    const round2 = (value: number) => Math.round(value * 100) / 100
    const income = normalizeLedgerAmount(raw.income, session.currency)
    const expenses = normalizeLedgerAmount(raw.expenses, session.currency)
    const deposits = normalizeLedgerAmount(raw.deposits, session.currency)
    const depositRefunds = normalizeLedgerAmount(raw.depositRefunds, session.currency)
    const t: bookcarsTypes.CashJournalTotals = {
      openingBalance: normalizeLedgerAmount(session.openingBalance, session.currency),
      income,
      expenses,
      deposits,
      depositRefunds,
      net: normalizeLedgerAmount(income - expenses, session.currency),
      pendingIn: normalizeLedgerAmount(raw.pendingIn, session.currency),
      pendingOut: normalizeLedgerAmount(raw.pendingOut, session.currency),
      expectedBalance: fullExpectedBalance ?? normalizeLedgerAmount(
        session.openingBalance + income + deposits - expenses - depositRefunds,
        session.currency,
      ),
      currency: session.currency,
      trashedIn: round2(raw.trashedIn),
      trashedOut: round2(raw.trashedOut),
      trashedNet: round2(round2(raw.trashedIn) - round2(raw.trashedOut)),
      trashedCount: raw.trashedCount,
      trashedPendingIn: round2(raw.trashedPendingIn),
      trashedPendingOut: round2(raw.trashedPendingOut),
    }
    const summary = [
      '',
      ['summary', 'openingBalance', t.openingBalance.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'income', t.income.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'expenses', t.expenses.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'deposits', t.deposits.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'depositRefunds', t.depositRefunds.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'net', t.net.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'pendingIn', t.pendingIn.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'pendingOut', t.pendingOut.toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'expectedBalance', t.expectedBalance.toFixed(2), t.currency].map(escapeCsv).join(','),
      // OpFix26 A: trashed-linked part of the balance (included, labelled).
      ['summary', 'trashedIn', (t.trashedIn || 0).toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'trashedOut', (t.trashedOut || 0).toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'trashedNet', (t.trashedNet || 0).toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'trashedCount', String(t.trashedCount || 0), t.currency].map(escapeCsv).join(','),
      ['summary', 'unlinkedCashTotal', unlinked.unlinkedCashTotal.toFixed(2), t.currency].map(escapeCsv).join(','),
      // R7-26 — the unlinked-bank total was missing from the export
      // while the unlinked-cash total was present.
      ['summary', 'unlinkedBankTotal', unlinked.unlinkedBankTotal.toFixed(2), t.currency].map(escapeCsv).join(','),
      // REA Car-Pro #12 - manual-In sub-buckets (inside income above).
      ['summary', 'otherIncome', (t.otherIncome || 0).toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'floatIn', (t.floatIn || 0).toFixed(2), t.currency].map(escapeCsv).join(','),
      ['summary', 'unclassifiedManualIn', (t.unclassifiedManualIn || 0).toFixed(2), t.currency].map(escapeCsv).join(','),
    ]
    // R8-26 — the CSV is the filed audit artifact: it carried the
    // unlinked totals but none of the rows, while the JSON endpoint
    // returns them (capped at 100 with counts). Append the unlinked
    // rows (cash, then bank) as a second section, with the counts, so
    // the export states what it omits when the cap cuts the list.
    // Totals are untouched — this section only adds detail.
    const unlinkedHeader = 'date,direction,purpose,status,amount,currency,bookingReference,linkedPayment'
    const unlinkedRowOf = (row: bookcarsTypes.UnlinkedCashPaymentRow) => [
      row.date ? new Date(row.date).toISOString() : '',
      row.direction,
      row.purpose || '',
      row.status,
      Number(row.amount || 0).toFixed(2),
      row.currency,
      row.bookingReference || '',
      row.id,
    ].map(escapeCsv).join(',')
    const unlinkedSection = [
      '',
      ['section', 'unlinkedCashPayments', `count: ${unlinked.unlinkedCashCount} (showing ${unlinked.unlinkedCashPayments.length})`].map(escapeCsv).join(','),
      unlinkedHeader,
      ...unlinked.unlinkedCashPayments.map(unlinkedRowOf),
      ['section', 'unlinkedBankPayments', `count: ${unlinked.unlinkedBankCount} (showing ${unlinked.unlinkedBankPayments.length})`].map(escapeCsv).join(','),
      unlinkedHeader,
      ...unlinked.unlinkedBankPayments.map(unlinkedRowOf),
    ]
    for (const line of [...summary, ...unlinkedSection]) {
      if (!await write(line + CSV_EOL)) {
        await cursor.close()
        return
      }
    }
    res.end()
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cash journal export failed'
    if (cursor) {
      await cursor.close().catch(() => undefined)
    }
    if (streaming || res.headersSent) {
      // Headers (and possibly rows) are already on the wire: an error
      // body would corrupt the CSV. Destroying the response is the
      // honest signal that the export is incomplete — the accountant
      // must never mistake a cut file for a complete one.
      logger.error('[cash.journalCsv]', err)
      res.destroy(err instanceof Error ? err : undefined)
      return
    }
    if (message === 'Cash session not found') {
      res.status(404).send(message)
      return
    }
    logger.error('[cash.journalCsv]', err)
    res.status(400).send(message === 'Invalid cash session' || message === 'Invalid journal date filter' ? message : tForRequest(req, 'ERROR'))
  }
}

// ---------------------------------------------------------------------
// GA-PAR-24 — per-session closing (Z) report. On-demand pdf-lib PDF in
// the PAR-03 / PAR-17 tradition: no file stored, no collection written.
// Read-only: the handler writes nothing, so generating the report can
// never change the session it describes.
// Gated ManageCash — exactly like the session-close action. A session
// of another agency answers 404 (established pattern); an open
// (unclosed) session is refused 409 with a clear message.
// Figures: expected / counted / discrepancy are printed exactly as
// stored on the session. Movement totals use the same confirmed-only
// rule close() uses; pending movements are listed separately and never
// counted. Deposits have no stored session balance (see the renderer),
// so no deposit figure is invented.
// ---------------------------------------------------------------------

export const zReport = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const supplierId = effectiveSupplierId(req)
    if (!user || !supplierId || !mongoose.isValidObjectId(req.params.sessionId)) {
      res.status(400).send('Invalid cash session'); return
    }
    const session = await CashSession.findOne({ _id: req.params.sessionId, supplier: supplierId, ...sessionLocationClause(req) })
    if (!session) {
      res.sendStatus(404); return
    }
    if (session.status !== bookcarsTypes.CashSessionStatus.Closed) {
      res.status(409).send('Cash session is not closed'); return
    }
    const movements = await CashMovement.find({ session: session._id }).sort({ date: 1, createdAt: 1 })
      .populate({ path: 'rentalPayment', select: 'booking', populate: { path: 'booking', select: 'reference deletedAt' } })
      .lean()
    const supplierDoc = await User.findById(supplierId).select('fullName email phone ice registreCommerce identifiantFiscal patente rib fiscalAddress city language').lean()
    const personIds = [session.openedBy, session.closedBy].filter((id): id is mongoose.Types.ObjectId => !!id)
    const people = await User.find({ _id: { $in: personIds } }).select('fullName').lean()
    const nameOf = (id: unknown) => {
      const row = people.find((person) => person._id.toString() === String(id || ''))
      return row?.fullName || ''
    }
    const movementBookingTrashed = (movement: (typeof movements)[number]): boolean => {
      const linked = movement.rentalPayment && typeof movement.rentalPayment === 'object'
        ? movement.rentalPayment as unknown as { booking?: unknown }
        : null
      const booking = linked?.booking && typeof linked.booking === 'object'
        ? linked.booking as { deletedAt?: Date | string | null }
        : null
      return !!booking?.deletedAt
    }
    // OpFix26 A: name the trashed-linked part of the closed balance.
    const trashedDrawer = drawerTrashedReconciliation(movements.map((movement) => ({
      amount: movement.amount,
      direction: movement.direction,
      status: movement.status,
      bookingTrashed: movementBookingTrashed(movement),
    })))
    const confirmed = movements.filter((movement) => !movement.status || movement.status === 'confirmed')
    const pending = movements.filter((movement) => movement.status === 'pending')
    const sum = (rows: typeof movements, direction: bookcarsTypes.CashMovementDirection) => normalizeLedgerAmount(
      rows.filter((movement) => movement.direction === direction).reduce((total, movement) => total + Number(movement.amount || 0), 0),
      session.currency,
    )
    const pdf = await renderCashSessionPdf({
      supplier: supplierDoc as never,
      sessionShortId: session._id.toString().slice(-8).toUpperCase(),
      account: session.account,
      currency: session.currency,
      openedAt: session.openedAt,
      openedByName: nameOf(session.openedBy),
      openingBalance: session.openingBalance,
      status: session.status,
      closedAt: session.closedAt,
      closedByName: nameOf(session.closedBy),
      expectedClosingBalance: session.expectedClosingBalance ?? 0,
      countedClosingBalance: session.countedClosingBalance ?? 0,
      discrepancy: session.discrepancy ?? 0,
      closingNote: session.closingNote,
      confirmedIn: sum(confirmed, bookcarsTypes.CashMovementDirection.In),
      confirmedInCount: confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.In).length,
      confirmedOut: sum(confirmed, bookcarsTypes.CashMovementDirection.Out),
      confirmedOutCount: confirmed.filter((movement) => movement.direction === bookcarsTypes.CashMovementDirection.Out).length,
      pendingIn: sum(pending, bookcarsTypes.CashMovementDirection.In),
      pendingOut: sum(pending, bookcarsTypes.CashMovementDirection.Out),
      pendingCount: pending.length,
      trashedNet: trashedDrawer.trashedNet,
      trashedCount: trashedDrawer.trashedCount,
      movements: movements.map((movement) => ({
        date: movement.date,
        direction: movement.direction,
        source: movement.source,
        status: movement.status || 'confirmed',
        reference: movement.reference,
        note: movement.note,
        amount: Number(movement.amount || 0),
        bookingTrashed: movementBookingTrashed(movement),
      })),
      generatedAt: new Date(),
    })
    res.type('application/pdf')
      .set('Content-Disposition', `attachment; filename="gestion-auto-z-report-${session._id}.pdf"`)
      .send(pdf)
  } catch (err) {
    logger.error('[cash.zReport]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}