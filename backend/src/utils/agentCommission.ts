import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Agent from '../models/Agent'
import AgentSettlement from '../models/AgentSettlement'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import User from '../models/User'
import * as env from '../config/env.config'
import { postedStatusOr } from './postedStatus'
import { resolveVatRatePercent, vatAmountMinor } from './fiscal'
import { currencyExponent } from './paymentAmount'
import { wallDaysBetween } from './casablancaWall'

/**
 * GA-PAR-07 — the ONE definition of apporteur commission money.
 *
 * A booking carries an agent SNAPSHOT (Booking.agent = { agent, mode,
 * value, amount }) captured when the booking is created (or when its agent
 * inputs change on update). `amount` is always computed HERE, server-side:
 *   percent -> rentalTotal x value / 100
 *   fixed   -> value
 *   perDay  -> value x rental days (helper.days(from, to), the price
 *              logic's own day count)
 * where rentalTotal is the booking's financialSnapshot.rentalTotal when a
 * real snapshot exists, else its price — the same derivation the invoice
 * machinery uses. Amounts are rounded to 2 decimals (the house money
 * rounding, cf. invoiceCreation). Later edits to the agent's default terms
 * never rewrite an existing booking's snapshot.
 *
 * Round 2 Money B1 (28 Dec 2026, hard-questions §4 ruling) — ACCRUED vs
 * PAYABLE split. Commission accrues on booking but is PAYABLE only in
 * proportion to rent actually collected; settling drawer cash against a
 * Pending/Draft/unpaid booking is refused. Per booking:
 *
 *   rentalTotal  = financialSnapshot.rentalTotal, else price — the CURRENT
 *                  figure, so an amendment or an early return (both
 *                  re-price rentalTotal and `to`) re-rates the commission
 *                  instead of leaving the creation snapshot stale.
 *   accruedBase  = computeCommissionAmount(mode, value, rentalTotal,
 *                  days(from, to)) re-rated as above; a legacy snapshot
 *                  without a usable mode/value falls back to its stored
 *                  amount.
 *   rentDue      = rentalTotal + VAT on the rent (supplier VAT rate, the
 *                  contractReceivable definition) — extras folded into
 *                  rentalTotal (one-way/delivery) are in the base;
 *                  caution, fines and damage charges never are.
 *   collected    = net POSTED Rent-purpose legs (postedStatusOr; a legacy
 *                  null purpose is Rent; Credit +, Debit −, so a refund
 *                  reversal claws collected back), clamped to [0, rentDue].
 *                  Deposit / Charge / ChargeCash legs never unlock
 *                  commission. One exception: on a cancelled/no-show
 *                  booking the recorded deposit top-up kept toward the
 *                  first day (cancellationRecord.forfeitedAmount) IS rent
 *                  collected, so it is added before the clamp.
 *   ratio        = collected / rentDue (rentDue 0 on a live booking means
 *                  nothing is owed, ratio 1; on a cancelled booking with
 *                  nothing kept, ratio 0).
 *   payable      = accruedBase x ratio, rounded to 2 decimals. Unpaid =
 *                  0 payable, partial payment = partial unlock, paid in
 *                  full = the whole accrued amount.
 *   accrued      = accruedBase on a live booking; on a Cancelled booking
 *                  (incl. no-show) it collapses to the payable figure —
 *                  only the kept/collected part was ever earned, a fully
 *                  refunded cancellation accrues 0.
 *
 * Counted set: the agency's bookings carrying the agent, excluding Void
 * holds and trashed bookings (deletedAt set — the same exclusion every
 * other money surface applies). Cancelled bookings stay in the set at
 * their re-rated (kept-money) figure above.
 *
 * Agent figures:
 *   accrued = Σ accrued, payable = Σ payable, settled = Σ settlements,
 *   due     = payable − settled. `due` is the ONLY settleable balance.
 *             It can go negative when a refund/cancellation claws back
 *             commission that was already settled (or a legacy settlement
 *             was paid on booking under the old rule): settled history is
 *             preserved untouched and the negative due is the clawback
 *             still owed back / to offset against future payable. No new
 *             settlement is accepted while due <= 0.
 *   gross   = accrued (legacy field name, kept for existing consumers).
 *
 * RENTAL BROUGHT = Σ rentalTotal over the LIVE (non-Cancelled) counted
 * bookings — a cancelled rental was not brought.
 *
 * COMMISSIONS THIS MONTH (KPI) = Σ accrued over live bookings of the
 * agency carrying any agent, CREATED in the current Africa/Casablanca
 * calendar month. KPI totalDue = Σ max(0, due) per agent (one agent's
 * clawback never reduces what another agent can be paid).
 */

export const AGENT_TIMEZONE = 'Africa/Casablanca'

const EXCLUDED_STATUSES: bookcarsTypes.BookingStatus[] = [
  bookcarsTypes.BookingStatus.Void,
]

export const roundMoney = (value: number) => Number(value.toFixed(2))

export const computeCommissionAmount = (
  mode: bookcarsTypes.CommissionMode,
  value: number,
  rentalTotal: number,
  days: number,
): number => {
  if (mode === bookcarsTypes.CommissionMode.Percent) {
    return roundMoney((rentalTotal * value) / 100)
  }
  if (mode === bookcarsTypes.CommissionMode.PerDay) {
    return roundMoney(value * days)
  }
  return roundMoney(value)
}

export const isValidCommission = (mode: unknown, value: unknown): mode is bookcarsTypes.CommissionMode => {
  if (!Object.values(bookcarsTypes.CommissionMode).includes(mode as bookcarsTypes.CommissionMode)) {
    return false
  }
  const numeric = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(numeric) || numeric < 0) {
    return false
  }
  if (mode === bookcarsTypes.CommissionMode.Percent && numeric > 100) {
    return false
  }
  return true
}

export interface BookingAgentSnapshot {
  agent: mongoose.Types.ObjectId
  mode: bookcarsTypes.CommissionMode
  value: number
  amount: number
}

export type ResolveAgentResult =
  | { ok: true, snapshot: BookingAgentSnapshot }
  | { ok: false, error: string }

/**
 * Resolve a booking payload's agent input into a stored snapshot. The
 * agent must exist AND belong to the booking's agency — a foreign or
 * unknown agent id is refused, never silently accepted. mode/value fall
 * back to the agent's current default when the payload carries no
 * per-contract override.
 */
export const resolveBookingAgentSnapshot = async (
  supplierId: string | mongoose.Types.ObjectId,
  input: { agent?: unknown, mode?: unknown, value?: unknown },
  rentalTotal: number,
  days: number,
): Promise<ResolveAgentResult> => {
  const rawId = typeof input.agent === 'string'
    ? input.agent
    : (input.agent as { _id?: string } | undefined)?._id
  if (!rawId || !mongoose.isValidObjectId(rawId)) {
    return { ok: false, error: 'Invalid agent for this booking' }
  }
  const agent = await Agent.findOne({ _id: rawId, supplier: supplierId }).lean()
  if (!agent) {
    return { ok: false, error: 'Agent not found for this agency' }
  }
  const mode = (input.mode !== undefined && input.mode !== null ? input.mode : agent.commissionMode) as bookcarsTypes.CommissionMode
  const value = input.value !== undefined && input.value !== null ? (typeof input.value === 'number' ? input.value : Number.NaN) : agent.commissionValue
  if (!isValidCommission(mode, value)) {
    return { ok: false, error: 'Invalid commission mode or value' }
  }
  return {
    ok: true,
    snapshot: {
      agent: agent._id,
      mode,
      value,
      amount: computeCommissionAmount(mode, value, rentalTotal, Math.max(0, days)),
    },
  }
}

const agentBookingsFilter = (supplierId: string | mongoose.Types.ObjectId, agentId: string | mongoose.Types.ObjectId) => ({
  supplier: supplierId,
  'agent.agent': agentId,
  status: { $nin: EXCLUDED_STATUSES },
  // Lane C 28 Dec 2026 (Car-Pro money audit): a trashed booking is a
  // deleted contract — receivables/collections/reports all exclude it
  // (deletedAt: null), but commission due did not, so the agency could
  // settle (pay cash out of the drawer) commission on a contract that
  // no longer exists in any other money view. Restore brings it back.
  // Cancelled bookings are NOT excluded any more (Round 2 Money B1):
  // they count at their kept-money figure, 0 when fully refunded.
  deletedAt: null,
})

interface CommissionBookingRow {
  _id: mongoose.Types.ObjectId
  status?: string
  from?: Date
  to?: Date
  price?: number
  financialSnapshot?: { rentalTotal?: number, baseCurrency?: string }
  agent?: { mode?: bookcarsTypes.CommissionMode, value?: number, amount?: number }
  cancellationRecord?: { forfeitedAmount?: number }
  createdAt?: Date
}

export interface BookingCommission {
  bookingId: string
  /** Re-rated accrued commission (cancelled: kept-money figure only). */
  accrued: number
  /** Accrued unlocked by rent collected — the settleable part. */
  payable: number
  rentalTotal: number
  /** Rent collected toward commission, clamped to [0, rentDue]. */
  collected: number
  rentDue: number
  cancelled: boolean
}

/**
 * The per-booking accrued/payable derivation (see the header). Pure:
 * `collectedRent` is the net posted Rent-leg total for the booking and
 * `vatRatePercent` the supplier's effective VAT rate.
 */
export const commissionForBooking = (
  booking: CommissionBookingRow,
  collectedRent: number,
  vatRatePercent: number,
): BookingCommission => {
  const rentalTotal = Number(booking.financialSnapshot?.rentalTotal ?? booking.price ?? 0)
  const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  const exponent = currencyExponent(currency)
  const rentDue = roundMoney(rentalTotal + vatAmountMinor(rentalTotal, currency, vatRatePercent) / (10 ** exponent))
  const cancelled = booking.status === bookcarsTypes.BookingStatus.Cancelled
  const days = booking.from && booking.to
    ? Math.max(0, wallDaysBetween(booking.from, booking.to) || 0)
    : 0
  const accruedBase = booking.agent && isValidCommission(booking.agent.mode, booking.agent.value)
    ? computeCommissionAmount(booking.agent.mode as bookcarsTypes.CommissionMode, booking.agent.value as number, rentalTotal, days)
    : roundMoney(booking.agent?.amount || 0)
  const forfeited = cancelled ? Math.max(0, Number(booking.cancellationRecord?.forfeitedAmount || 0)) : 0
  const collected = Math.min(Math.max(0, collectedRent + forfeited), Math.max(0, rentDue))
  const ratio = rentDue > 0 ? collected / rentDue : (cancelled && collected <= 0 ? 0 : 1)
  const payable = roundMoney(accruedBase * ratio)
  return {
    bookingId: booking._id.toString(),
    accrued: cancelled ? payable : accruedBase,
    payable,
    rentalTotal: roundMoney(rentalTotal),
    collected: roundMoney(collected),
    rentDue,
    cancelled,
  }
}

/** Net posted Rent-purpose legs per booking (the collected definition). */
const collectedRentByBooking = async (bookingIds: mongoose.Types.ObjectId[]): Promise<Map<string, number>> => {
  const result = new Map<string, number>()
  if (bookingIds.length === 0) {
    return result
  }
  const rows = await RentalPayment.aggregate<{ _id: mongoose.Types.ObjectId, total: number }>([
    {
      $match: {
        booking: { $in: bookingIds },
        $or: postedStatusOr,
        // Rent purpose only (legacy null/missing purpose is Rent, the
        // contractReceivable $ifNull rule). Deposit/Charge/ChargeCash
        // legs — caution, damage, fines — never unlock commission.
        $expr: {
          $eq: [
            { $ifNull: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Rent] },
            bookcarsTypes.RentalPaymentPurpose.Rent,
          ],
        },
      },
    },
    {
      $group: {
        _id: '$booking',
        total: {
          $sum: {
            $cond: [
              { $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] },
              { $multiply: ['$amount', -1] },
              '$amount',
            ],
          },
        },
      },
    },
  ])
  for (const row of rows) {
    result.set(row._id.toString(), Number(row.total || 0))
  }
  return result
}

const supplierVatRate = async (supplierId: string | mongoose.Types.ObjectId): Promise<number> => {
  const supplier = await User.findById(supplierId).select('vatEnabled vatRate').lean()
  return resolveVatRatePercent(supplier)
}

const BOOKING_SELECT = '_id status from to price financialSnapshot agent cancellationRecord createdAt'

/** Per-booking commission rows for one agent, oldest booking first. */
export const getAgentBookingCommissions = async (
  supplierId: string | mongoose.Types.ObjectId,
  agentId: string | mongoose.Types.ObjectId,
): Promise<BookingCommission[]> => {
  const [bookings, vatRate] = await Promise.all([
    Booking.find(agentBookingsFilter(supplierId, agentId))
      .select(BOOKING_SELECT)
      .sort({ createdAt: 1 })
      .lean() as unknown as Promise<CommissionBookingRow[]>,
    supplierVatRate(supplierId),
  ])
  const collected = await collectedRentByBooking(bookings.map((booking) => booking._id))
  return bookings.map((booking) => commissionForBooking(
    booking,
    collected.get(booking._id.toString()) || 0,
    vatRate,
  ))
}

export interface AgentFigures {
  /** Σ re-rated accrued commissions (legacy name for `accrued`). */
  gross: number
  /** Σ accrued — earned/expected, not yet necessarily payable. */
  accrued: number
  /** Σ payable — accrued unlocked by rent collected, before settlements. */
  payable: number
  /** Σ settlements recorded for the agent (history, never rewritten). */
  settled: number
  /** payable − settled: the only settleable balance (negative = clawback). */
  due: number
  /** Σ rental totals over the live counted bookings. */
  rentalBrought: number
}

const emptyAgentFigures = (): AgentFigures => ({
  gross: 0, accrued: 0, payable: 0, settled: 0, due: 0, rentalBrought: 0,
})

/**
 * R28 (gap-hunt #6) - figures for MANY agents in a flat number of
 * queries, whatever the page size: one bookings read for every
 * agent on the page, one collected-rent aggregate over those
 * bookings, one settlement aggregate grouped by agent, one VAT
 * lookup per distinct supplier set. The list endpoint used to run
 * getAgentFigures per agent (N+1: bookings + payments + settlements
 * + supplier per row). Numbers are the getAgentFigures definition
 * exactly - same counted set (Void/trashed excluded, cancelled at
 * kept-money), same per-booking re-rate, same rounding - grouped
 * in memory by agent, with the supplier checked per row so a
 * booking/settlement of another agency can never leak into an
 * agent's figures through the $in filters.
 */
export const getAgentFiguresBatch = async (
  agents: Array<{ _id: string | mongoose.Types.ObjectId, supplier: string | mongoose.Types.ObjectId }>,
): Promise<Map<string, AgentFigures>> => {
  const result = new Map<string, AgentFigures>()
  for (const agent of agents) {
    result.set(agent._id.toString(), emptyAgentFigures())
  }
  if (agents.length === 0) {
    return result
  }
  const agentIds = agents.map((agent) => new mongoose.Types.ObjectId(agent._id.toString()))
  const supplierIds = [...new Set(agents.map((agent) => agent.supplier.toString()))]
    .map((id) => new mongoose.Types.ObjectId(id))
  const supplierByAgent = new Map(agents.map((agent) => [agent._id.toString(), agent.supplier.toString()]))
  const [bookings, suppliers, settlementRows] = await Promise.all([
    Booking.find({
      supplier: { $in: supplierIds },
      'agent.agent': { $in: agentIds },
      status: { $nin: EXCLUDED_STATUSES },
      deletedAt: null,
    }).select(`${BOOKING_SELECT} supplier`).lean() as unknown as Promise<Array<CommissionBookingRow & {
      supplier: mongoose.Types.ObjectId,
      agent?: { agent?: mongoose.Types.ObjectId, mode?: bookcarsTypes.CommissionMode, value?: number, amount?: number },
    }>>,
    User.find({ _id: { $in: supplierIds } }).select('vatEnabled vatRate').lean(),
    AgentSettlement.aggregate<{ _id: { agent: mongoose.Types.ObjectId, supplier: mongoose.Types.ObjectId }, total: number }>([
      { $match: { supplier: { $in: supplierIds }, agent: { $in: agentIds } } },
      { $group: { _id: { agent: '$agent', supplier: '$supplier' }, total: { $sum: '$amount' } } },
    ]),
  ])
  const vatBySupplier = new Map(suppliers.map((supplier) => [
    supplier._id.toString(),
    resolveVatRatePercent(supplier),
  ]))
  const counted = bookings.filter((booking) => {
    const agentId = booking.agent?.agent?.toString()
    return !!agentId && supplierByAgent.get(agentId) === booking.supplier?.toString()
  })
  const collected = await collectedRentByBooking(counted.map((booking) => booking._id))
  for (const booking of counted) {
    const agentId = (booking.agent?.agent as mongoose.Types.ObjectId).toString()
    const figures = result.get(agentId) as AgentFigures
    const row = commissionForBooking(
      booking,
      collected.get(booking._id.toString()) || 0,
      vatBySupplier.get(booking.supplier.toString()) || 0,
    )
    figures.accrued = roundMoney(figures.accrued + row.accrued)
    figures.payable = roundMoney(figures.payable + row.payable)
    if (!row.cancelled) {
      figures.rentalBrought = roundMoney(figures.rentalBrought + row.rentalTotal)
    }
  }
  for (const row of settlementRows) {
    const agentId = row._id.agent.toString()
    if (supplierByAgent.get(agentId) !== row._id.supplier.toString()) {
      continue
    }
    const figures = result.get(agentId)
    if (figures) {
      figures.settled = roundMoney(figures.settled + Number(row.total || 0))
    }
  }
  for (const figures of result.values()) {
    figures.gross = figures.accrued
    figures.due = roundMoney(figures.payable - figures.settled)
  }
  return result
}

export const getAgentFigures = async (
  supplierId: string | mongoose.Types.ObjectId,
  agentId: string | mongoose.Types.ObjectId,
): Promise<AgentFigures> => {
  const batch = await getAgentFiguresBatch([{ _id: agentId, supplier: supplierId }])
  return batch.get(agentId.toString()) || emptyAgentFigures()
}

/** UTC instants bounding the current Africa/Casablanca calendar month. */
export const casablancaMonthRange = (now: Date = new Date()): { start: Date, end: Date } => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: AGENT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now)
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value || '0')
  const year = part('year')
  const month = part('month')
  const offsetAt = (t: number) => {
    const zoned = new Intl.DateTimeFormat('en-US', {
      timeZone: AGENT_TIMEZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(t))
    const p: Record<string, number> = {}
    for (const item of zoned) {
      if (item.type !== 'literal') {
        p[item.type] = Number(item.value)
      }
    }
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000
  }
  const localMidnightUtc = (y: number, m: number) => {
    const guess = Date.UTC(y, m - 1, 1, 0, 0, 0)
    const firstPass = guess - offsetAt(guess)
    return new Date(guess - offsetAt(firstPass))
  }
  const start = localMidnightUtc(year, month)
  const end = month === 12 ? localMidnightUtc(year + 1, 1) : localMidnightUtc(year, month + 1)
  return { start, end }
}

export interface AgentKpiFigures {
  /** Σ max(0, payable − settled) — cash that can be settled now. */
  totalDue: number
  totalAccrued: number
  totalPayable: number
  totalSettled: number
  /** Accrued on live bookings created this Casablanca month. */
  commissionsThisMonth: number
  rentalBrought: number
  activeAgents: number
}

/** KPI strip figures for one agency scope (or every agency when no supplier is given, platform-admin view). */
export const getAgentKpis = async (supplierId?: string | mongoose.Types.ObjectId): Promise<AgentKpiFigures> => {
  const agentFilter = supplierId ? { supplier: supplierId } : {}
  const agents = await Agent.find(agentFilter).select('_id active supplier').lean()
  let totalDue = 0
  let totalAccrued = 0
  let totalPayable = 0
  let totalSettled = 0
  let rentalBrought = 0
  // R28 #6: one batched figures computation, not one per agent.
  const figuresByAgent = await getAgentFiguresBatch(agents)
  for (const agent of agents) {
    const figures = figuresByAgent.get(agent._id.toString()) || emptyAgentFigures()
    totalDue += Math.max(0, figures.due)
    totalAccrued += figures.accrued
    totalPayable += figures.payable
    totalSettled += figures.settled
    rentalBrought += figures.rentalBrought
  }
  const { start, end } = casablancaMonthRange()
  const monthFilter: Record<string, unknown> = {
    'agent.agent': { $exists: true },
    status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
    deletedAt: null,
    createdAt: { $gte: start, $lt: end },
  }
  if (supplierId) {
    monthFilter.supplier = supplierId
  }
  const monthBookings = await Booking.find(monthFilter)
    .select(`${BOOKING_SELECT} supplier`)
    .lean() as unknown as Array<CommissionBookingRow & { supplier: mongoose.Types.ObjectId }>
  // Accrued re-rates from the current rental total; VAT does not enter
  // the live accrued figure, so no collected/VAT lookup is needed here.
  const commissionsThisMonth = roundMoney(monthBookings.reduce(
    (sum, booking) => sum + commissionForBooking(booking, 0, 0).accrued,
    0,
  ))
  return {
    totalDue: roundMoney(totalDue),
    totalAccrued: roundMoney(totalAccrued),
    totalPayable: roundMoney(totalPayable),
    totalSettled: roundMoney(totalSettled),
    commissionsThisMonth,
    rentalBrought: roundMoney(rentalBrought),
    activeAgents: agents.filter((agent) => agent.active).length,
  }
}

/**
 * FIFO allocation of a new settlement across the agent's PAYABLE
 * commission only, oldest booking first, skipping what earlier
 * settlements already covered and every booking with nothing payable
 * (unpaid / fully refunded / trashed). Returns the ids of the bookings
 * this payment covers (the bookingRefs record — an allocation record,
 * not a per-booking split of the amount).
 */
export const fifoBookingRefs = async (
  supplierId: string | mongoose.Types.ObjectId,
  agentId: string | mongoose.Types.ObjectId,
  amount: number,
  alreadySettled: number,
): Promise<mongoose.Types.ObjectId[]> => {
  const rows = await getAgentBookingCommissions(supplierId, agentId)
  const refs: mongoose.Types.ObjectId[] = []
  let settledRemaining = alreadySettled
  let toAllocate = amount
  for (const row of rows) {
    if (toAllocate <= 0) {
      break
    }
    const coveredBefore = Math.min(row.payable, Math.max(0, settledRemaining))
    settledRemaining -= coveredBefore
    const uncovered = roundMoney(row.payable - coveredBefore)
    if (uncovered > 0) {
      refs.push(new mongoose.Types.ObjectId(row.bookingId))
      toAllocate = roundMoney(toAllocate - uncovered)
    }
  }
  return refs
}
