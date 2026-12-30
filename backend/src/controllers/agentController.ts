import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Agent from '../models/Agent'
import AgentSettlement from '../models/AgentSettlement'
import Booking from '../models/Booking'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { normalizePhone, phoneChangeAllowed, INVALID_PHONE_MESSAGE } from '../utils/clientAttention'
import * as env from '../config/env.config'
import { assertJournalOutPossible, postJournalOut, JournalOutError } from '../utils/journalOut'
import {
  getAgentFigures, getAgentFiguresBatch, getAgentKpis, fifoBookingRefs, isValidCommission, roundMoney,
} from '../utils/agentCommission'
import { DEFAULT_PAGE_SIZE, pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'
import { normalizeDigits } from '../utils/digits'

/**
 * GA-PAR-07 — Apporteurs (business referrers) controller.
 *
 * Agency-scoped exactly like quotes/invoices: ReadAgents gates reads (and
 * the booking-form agent picker), ManageAgents gates create/update/delete
 * and settle (route middleware). Cross-agency records answer 404, the
 * established :id-route pattern. All money figures come from the ONE
 * definition in utils/agentCommission: accrued (re-rated, on booking)
 * vs payable (unlocked in proportion to rent collected); due =
 * payable − settled is the only settleable balance (Round 2 Money B1).
 *
 * Settle semantics: a settlement is a payment against the agent's
 * payable balance, allocated FIFO over payable bookings by creation
 * date for the bookingRefs record. Amount must be > 0 and ≤ due — an
 * amount above payable (e.g. commission on an unpaid booking) is
 * refused 400 and nothing is recorded. confirmedBy / confirmedAt are
 * stamped server-side from the session.
 */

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

const supplierForWrite = (req: Request): string | undefined => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    const fromBody = typeof req.body?.supplier === 'string' ? req.body.supplier : undefined
    const fromQuery = typeof req.query.supplier === 'string' ? req.query.supplier : undefined
    const candidate = fromBody || fromQuery
    return candidate && mongoose.isValidObjectId(candidate) ? candidate : undefined
  }
  return agencySupplierId(req)
}

const cleanText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

interface AgentInputResult {
  name?: string
  phone?: string
  type?: bookcarsTypes.AgentType
  commissionMode?: bookcarsTypes.CommissionMode
  commissionValue?: number
  active?: boolean
  notes?: string
}

const validateAgentInput = (body: Record<string, unknown>, partial: boolean, existingPhone?: string): { value: AgentInputResult } | { error: string } => {
  const value: AgentInputResult = {}
  if (!partial || body.name !== undefined) {
    const name = cleanText(body.name, 200)
    if (!name) {
      return { error: 'Agent name is required' }
    }
    value.name = name
  }
  if (body.phone !== undefined) {
    // Opfix27 B - agent phone follows the plausible rule; an
    // unchanged saved implausible number stays editable.
    const rawPhone = cleanText(body.phone, 50)
    // R28 #7: Arabic-Indic digits accepted, stored ASCII.
    const phone = rawPhone ? normalizePhone(rawPhone) : rawPhone
    if (phone && !phoneChangeAllowed(phone, existingPhone)) {
      return { error: INVALID_PHONE_MESSAGE }
    }
    value.phone = phone
  }
  if (body.type !== undefined) {
    if (!Object.values(bookcarsTypes.AgentType).includes(body.type as bookcarsTypes.AgentType)) {
      return { error: 'Invalid agent type' }
    }
    value.type = body.type as bookcarsTypes.AgentType
  }
  const modeProvided = body.commissionMode !== undefined
  const valueProvided = body.commissionValue !== undefined
  if (modeProvided || valueProvided || !partial) {
    const mode = modeProvided ? body.commissionMode : bookcarsTypes.CommissionMode.Percent
    const commissionValue = valueProvided ? (typeof body.commissionValue === 'number' ? body.commissionValue : NaN) : 0
    if (modeProvided && !Object.values(bookcarsTypes.CommissionMode).includes(mode as bookcarsTypes.CommissionMode)) {
      return { error: 'Invalid commission mode' }
    }
    if (!isValidCommission(mode as bookcarsTypes.CommissionMode, commissionValue)) {
      return { error: 'Invalid commission value' }
    }
    if (modeProvided) {
      value.commissionMode = mode as bookcarsTypes.CommissionMode
    }
    if (valueProvided) {
      value.commissionValue = commissionValue
    }
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') {
      return { error: 'Invalid active flag' }
    }
    value.active = body.active
  }
  if (body.notes !== undefined) {
    value.notes = cleanText(body.notes, 1000)
  }
  return { value }
}

export const list = async (req: Request, res: Response) => {
  try {
    // R28 (gap-hunt #6) - one bounded server page (house paged
    // shape) and ONE batched figures computation for the page
    // (getAgentFiguresBatch: bookings + collected-rent aggregate +
    // settlement aggregate + VAT lookup, flat query count - the old
    // per-agent getAgentFigures was N+1). Keyword (name/phone,
    // Arabic-Indic digits normalised) and active filters run in the
    // query so the admin search covers every page, not just the
    // loaded one; the booking-form picker pages through active
    // agents with the same endpoint.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send(parsed.error); return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const query: Record<string, unknown> = { ...scope(req) }
    if (typeof req.query.active === 'string' && req.query.active) {
      if (req.query.active !== 'true' && req.query.active !== 'false') {
        res.status(400).send('Invalid agent active filter'); return
      }
      query.active = req.query.active === 'true'
    }
    if (typeof req.query.keyword === 'string' && req.query.keyword.trim()) {
      const keyword = normalizeDigits(req.query.keyword.trim()).slice(0, 100)
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      query.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { phone: { $regex: escaped, $options: 'i' } },
      ]
    }
    const [total, agents] = await Promise.all([
      Agent.countDocuments(query),
      Agent.find(query).sort({ name: 1, _id: 1 })
        .skip(paginationSkip(pagination)).limit(pagination.size).lean(),
    ])
    const figuresByAgent = await getAgentFiguresBatch(agents)
    const enriched = agents.map((agent) => {
      const figures = figuresByAgent.get(agent._id.toString())
      return {
        ...agent,
        due: figures?.due || 0, accrued: figures?.accrued || 0, payable: figures?.payable || 0,
        settled: figures?.settled || 0, rentalBrought: figures?.rentalBrought || 0,
      }
    })
    res.json(pagedResponse(enriched, total, pagination))
  } catch (err) {
    logger.error('[agent.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const kpis = async (req: Request, res: Response) => {
  try {
    const supplierId = agencySupplierId(req)
      || (req.user?.type === bookcarsTypes.UserType.Admin && typeof req.query.supplier === 'string' && mongoose.isValidObjectId(req.query.supplier) ? req.query.supplier : undefined)
    res.json(await getAgentKpis(supplierId))
  } catch (err) {
    logger.error('[agent.kpis]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const getOne = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const agent = await Agent.findOne({ _id: req.params.id, ...scope(req) }).lean()
    if (!agent) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (agent.supplier as { _id?: unknown } | undefined)?._id?.toString() || agent.supplier?.toString(), 'agent:access')
    // R28 #6: settlement history is one bounded page (newest
    // first) with its truthful total, never the whole history.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send(parsed.error); return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const figures = await getAgentFigures(agent.supplier, agent._id)
    const [settlementsTotal, settlements] = await Promise.all([
      AgentSettlement.countDocuments({ supplier: agent.supplier, agent: agent._id }),
      AgentSettlement.find({ supplier: agent.supplier, agent: agent._id })
        .sort({ createdAt: -1, _id: -1 })
        .skip(paginationSkip(pagination)).limit(pagination.size)
        .populate({ path: 'confirmedBy', select: 'fullName email' })
        .lean(),
    ])
    res.json({
      ...agent, due: figures.due, accrued: figures.accrued, payable: figures.payable,
      settled: figures.settled, rentalBrought: figures.rentalBrought, settlements,
      settlementsTotal, settlementsPage: pagination.page, settlementsSize: pagination.size,
    })
  } catch (err) {
    logger.error('[agent.getOne]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const create = async (req: Request, res: Response) => {
  try {
    const supplierId = supplierForWrite(req)
    if (!supplierId || !mongoose.isValidObjectId(supplierId)) {
      res.status(400).send('Invalid agent'); return
    }
    const validated = validateAgentInput((req.body || {}) as Record<string, unknown>, false)
    if ('error' in validated) { res.status(400).send(validated.error); return }
    const agent = await Agent.create({
      supplier: supplierId,
      name: validated.value.name,
      phone: validated.value.phone,
      type: validated.value.type || bookcarsTypes.AgentType.Other,
      commissionMode: validated.value.commissionMode || bookcarsTypes.CommissionMode.Percent,
      commissionValue: validated.value.commissionValue ?? 0,
      active: validated.value.active ?? true,
      notes: validated.value.notes,
    })
    const figures = await getAgentFigures(agent.supplier, agent._id)
    res.status(201).json({
      ...agent.toObject(), due: figures.due, accrued: figures.accrued, payable: figures.payable,
      settled: figures.settled, rentalBrought: figures.rentalBrought,
    })
  } catch (err) {
    logger.error('[agent.create]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const agent = await Agent.findOne({ _id: req.params.id, ...scope(req) })
    if (!agent) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (agent.supplier as { _id?: unknown } | undefined)?._id?.toString() || agent.supplier?.toString(), 'agent:access')
    const validated = validateAgentInput((req.body || {}) as Record<string, unknown>, true, agent.phone)
    if ('error' in validated) { res.status(400).send(validated.error); return }
    // Cross-field rule on partial updates: a percent commission above 100
    // is refused against the EFFECTIVE mode/value pair, not just the delta.
    const effectiveMode = validated.value.commissionMode ?? agent.commissionMode
    const effectiveValue = validated.value.commissionValue ?? agent.commissionValue
    if (!isValidCommission(effectiveMode, effectiveValue)) {
      res.status(400).send('Invalid commission value'); return
    }
    Object.assign(agent, validated.value)
    await agent.save()
    const figures = await getAgentFigures(agent.supplier, agent._id)
    res.json({
      ...agent.toObject(), due: figures.due, accrued: figures.accrued, payable: figures.payable,
      settled: figures.settled, rentalBrought: figures.rentalBrought,
    })
  } catch (err) {
    logger.error('[agent.update]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const remove = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const agent = await Agent.findOne({ _id: req.params.id, ...scope(req) }).select('_id supplier').lean()
    if (!agent) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, agent.supplier?.toString(), 'agent:remove')
    // Wave D (auth P3-6) — an agent with settlements or bookings is
    // history: deleting it orphaned both. Block, do not cascade.
    const [settlement, booking] = await Promise.all([
      AgentSettlement.findOne({ agent: agent._id }).select('_id').lean(),
      Booking.findOne({ 'agent.agent': agent._id }).select('_id').lean(),
    ])
    if (settlement || booking) {
      res.status(409).send(`AGENT_IN_USE: This agent has ${settlement ? 'settlements' : 'bookings'} and cannot be deleted. Deactivate it instead.`)
      return
    }
    const deleted = await Agent.deleteOne({ _id: agent._id })
    if (!deleted.deletedCount) { res.sendStatus(404); return }
    res.sendStatus(200)
  } catch (err) {
    logger.error('[agent.remove]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

// R18 — per-agent in-process settle lock: two concurrent settles
// re-check the outstanding balance serially instead of both passing
// against the same due figure. (Multi-instance deployments still rely
// on the idempotency key + the due re-check inside the lock.)
const settleLocks = new Map<string, Promise<unknown>>()
const withSettleLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
  const previous = settleLocks.get(key) || Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  settleLocks.set(key, previous.then(() => current))
  await previous
  try {
    return await fn()
  } finally {
    release()
    if (settleLocks.get(key) === current) settleLocks.delete(key)
  }
}

export const settle = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const agent = await Agent.findOne({ _id: req.params.id, ...scope(req) }).lean()
    if (!agent) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (agent.supplier as { _id?: unknown } | undefined)?._id?.toString() || agent.supplier?.toString(), 'agent:access')
    const body = (req.body || {}) as Record<string, unknown>
    const amount = typeof body.amount === 'number' ? roundMoney(body.amount) : Number.NaN
    if (!Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount)) {
      res.status(400).send('Settlement amount must be greater than zero and within the maximum amount'); return
    }
    if (!Object.values(bookcarsTypes.AgentSettlementMethod).includes(body.method as bookcarsTypes.AgentSettlementMethod)) {
      res.status(400).send('Invalid settlement method'); return
    }
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : ''
    if (idempotencyKey !== '' && (idempotencyKey.length < 8 || idempotencyKey.length > 200)) {
      res.status(400).send('Invalid settlement idempotency key'); return
    }
    // Full-proc B: a cash settlement leaves the drawer — refuse up
    // front when no cash session is open (expense-cash rule), instead
    // of recording a settlement the journal never sees.
    try {
      await assertJournalOutPossible({
        supplier: agent.supplier.toString(),
        currency: env.BASE_CURRENCY.toUpperCase(),
        method: body.method as string,
      })
    } catch (err) {
      if (err instanceof JournalOutError) { res.status(409).send(err.message); return }
      throw err
    }
    const outcome = await withSettleLock(agent._id.toString(), async () => {
      if (idempotencyKey !== '') {
        const existing = await AgentSettlement.findOne({ idempotencyKey })
        if (existing) {
          const samePayload = existing.agent.toString() === agent._id.toString()
            && Math.abs(Number(existing.amount) - amount) <= 0.005
            && existing.method === body.method
          if (!samePayload) {
            return { status: 409, body: 'AGENT_SETTLE_IDEMPOTENCY_MISMATCH: This idempotency key was already used with a different settlement payload.' }
          }
          const figuresNow = await getAgentFigures(agent.supplier, agent._id)
          await existing.populate({ path: 'confirmedBy', select: 'fullName email' })
          return {
            status: 200,
            body: {
              settlement: existing, due: figuresNow.due, accrued: figuresNow.accrued,
              payable: figuresNow.payable, settled: figuresNow.settled,
            },
          }
        }
      }
      const figures = await getAgentFigures(agent.supplier, agent._id)
      if (amount > figures.due) {
        return { status: 400, body: 'Settlement amount exceeds the payable balance for this agent: commission is payable only in proportion to rent collected' }
      }
      const bookingRefs = await fifoBookingRefs(agent.supplier, agent._id, amount, figures.settled)
      const settlement = await AgentSettlement.create({
        supplier: agent.supplier,
        agent: agent._id,
        amount,
        method: body.method as bookcarsTypes.AgentSettlementMethod,
        confirmedBy: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
        confirmedAt: new Date(),
        note: cleanText(body.note, 1000),
        bookingRefs,
        ...(idempotencyKey !== '' ? { idempotencyKey } : {}),
      })
      // Journal leg: cash Out in the open drawer session, bank-like
      // Out in the open bank session (journalLinked:false when no
      // bank session is open — visible, never silent). A journal
      // failure rolls the settlement back so due and drawer agree.
      let journalLinked = false
      try {
        const journal = await postJournalOut({
          supplier: agent.supplier,
          amount,
          currency: env.BASE_CURRENCY.toUpperCase(),
          method: body.method as string,
          note: `Agent settlement: ${agent.name || agent._id.toString()}${cleanText(body.note, 200) ? ` — ${cleanText(body.note, 200)}` : ''}`,
          idempotencyKey: `agent-settle-${settlement._id.toString()}`,
          actor: req.user?._id,
        })
        journalLinked = journal.linked
      } catch (journalErr) {
        await AgentSettlement.deleteOne({ _id: settlement._id }).catch(() => undefined)
        if (journalErr instanceof JournalOutError) {
          return { status: 409, body: journalErr.message }
        }
        throw journalErr
      }
      await settlement.populate({ path: 'confirmedBy', select: 'fullName email' })
      return {
        status: 201,
        body: {
          settlement, due: roundMoney(figures.due - amount), accrued: figures.accrued,
          payable: figures.payable, settled: roundMoney(figures.settled + amount), journalLinked,
        },
      }
    })
    if (typeof outcome.body === 'string') {
      res.status(outcome.status).send(outcome.body); return
    }
    res.status(outcome.status).json(outcome.body)
  } catch (err) {
    logger.error('[agent.settle]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}
