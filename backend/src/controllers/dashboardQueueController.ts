import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import User from '../models/User'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { sendApiError, tForRequest } from '../utils/apiError'
import { AgencyPermission, agencySupplierId, bookingLocationScopeClause, hasAgencyPermission } from '../utils/agencyAuthorization'
import { casablancaDayBounds, casablancaDayBoundsShifted } from '../utils/casablancaDate'
import { effectivePaymentDueBy } from '../utils/paymentDue'
import { getContractReceivables } from '../utils/contractReceivable'
import { maskMoneyForRole } from '../utils/moneyMasking'
import { postedStatusOr } from '../utils/postedStatus'
import { attachActualTimes } from './bookingController'

/**
 * R16 aggregate queue (29 Dec 2026, R14 perf residual) -
 * POST /api/dashboard/queue.
 *
 * The dashboard row queues (upcoming / active / departures today /
 * returns / awaiting confirmation / payment deadlines, plus latest,
 * tomorrow counts, deposits-held count and on-rent car ids) used to
 * derive from walking EVERY booking page at ~2.9 KB/row: a
 * 3,650-booking agency downloaded ~10 MB to render at most 10 rows
 * per queue. This endpoint answers the same queues server-side:
 * exact counts at any scale + the top rows only, in a slim
 * projection (car name/plate, driver name - email/phone only for
 * ReadClients callers, R30 - dates,
 * lifecycle/status, delivery legs, and the shared receivable
 * read-model figures the chips already consume).
 *
 * Queue definitions are the dashboard's, pinned here so the two
 * cannot drift silently (admin Dashboard.tsx + utils/todayQueue.ts):
 * live = not Void/Cancelled status, not lifecycle-cancelled, not
 * trashed. Day bounds are the agency (Africa/Casablanca) wall day,
 * the same bounds the dashboard widgets already use; awaiting /
 * tomorrow previously used the browser-local day in todayQueue -
 * the agency day is the truthful one for a travelling owner
 * (Wave D rule) and identical for a Morocco browser.
 *
 * Scoping is getBookings': Supplier/Staff are re-pinned to their
 * agency (the body selector can never widen), a platform Admin may
 * name suppliers or send [] for every agency, a plain User is
 * pinned to itself. Mechanic money masking matches getBookings:
 * money fields are removed, and the money-derived queues
 * (deadlines, deposits-held) read empty for that role exactly as
 * the client composition did when cashToCollect was masked away.
 */

const TOP_ROWS = 10
const LATEST_ROWS = 8

// Slim row projection: everything bookingRow / departureChip /
// paymentChipFor render, nothing else. financialSnapshot and the
// deposit terminal records ride along server-side only (the
// receivable read-model needs them); present() strips them back to
// the rental total before the row crosses the wire.
const ROW_SELECT = [
  'reference', 'supplier', 'car', 'driver', 'from', 'to', 'status',
  'lifecycle', 'price', 'financialSnapshot', 'delivery',
  'returnCollection', 'paymentDueBy', 'paymentDueOverride',
  'expireAt', 'createdAt', 'depositSettlement', 'depositDisposition',
].join(' ')

type Row = Record<string, any>

const findRows = async (match: Record<string, unknown>, sort: Record<string, 1 | -1>, limit: number): Promise<Row[]> => (
  Booking.find(match)
    .select(ROW_SELECT)
    .populate('car', 'name licensePlate')
    .populate('driver', 'fullName email phone')
    .sort(sort)
    .limit(limit)
    .lean() as unknown as Promise<Row[]>
)

export const getDashboardQueue = async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as { suppliers?: unknown }
    if (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !helper.isValidObjectId(id))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_SUPPLIERS')
      return
    }

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser) {
      logger.error(`[dashboardQueue] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }

    let suppliers = (body.suppliers as string[]).map((id) => new mongoose.Types.ObjectId(id))
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }
    const adminAggregate = sessionUser.type === bookcarsTypes.UserType.Admin && suppliers.length === 0

    const now = new Date()
    const [dayStart, dayEnd] = casablancaDayBounds(now)
    const [tomorrowStart, tomorrowEnd] = casablancaDayBoundsShifted(now, 1)
    const [, returnsHorizon] = casablancaDayBoundsShifted(now, 3)

    // GA #9 slice 3 - branch-scoped staff queues only carry their
    // branch's bookings (pickup or drop-off), like the booking list.
    const branchClause = bookingLocationScopeClause(req.agency)
    const live: Record<string, unknown> = {
      deletedAt: null,
      ...(branchClause || {}),
      status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
      lifecycle: { $ne: bookcarsTypes.ContractLifecycle.Cancelled },
      ...(adminAggregate ? {} : { supplier: { $in: suppliers } }),
      ...(sessionUser.type === bookcarsTypes.UserType.User
        ? { driver: new mongoose.Types.ObjectId(sessionUser._id) }
        : {}),
    }
    const notCompleted = { lifecycle: { $ne: bookcarsTypes.ContractLifecycle.Completed } }
    const notOut = {
      lifecycle: {
        $nin: [
          bookcarsTypes.ContractLifecycle.Active,
          bookcarsTypes.ContractLifecycle.ReturnReview,
          bookcarsTypes.ContractLifecycle.Cancelled,
          bookcarsTypes.ContractLifecycle.Completed,
        ],
      },
    }

    const upcomingMatch = { ...live, ...notOut, from: { $gt: now } }
    const activeMatch = {
      ...live,
      lifecycle: { $in: [bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview] },
    }
    const departuresMatch = { ...live, ...notOut, from: { $gte: dayStart, $lt: dayEnd } }
    const returnsMatch = {
      ...live,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      to: { $lt: returnsHorizon },
    }
    const awaitingMatch = {
      ...live,
      $and: [
        { $or: [{ lifecycle: { $exists: false } }, { lifecycle: null }, { lifecycle: bookcarsTypes.ContractLifecycle.Draft }] },
        { $or: [{ expireAt: null }, { expireAt: { $exists: false } }, { expireAt: { $gt: now } }] },
      ],
      from: { $gte: dayStart },
    }
    // Deadlines: effective due <= end of today. The stored due is a
    // sound candidate filter on its own: the effective due only
    // moves FORWARD to pickup, and only when the stored due already
    // sits before pickup - so effective <= dayEnd implies stored
    // <= dayEnd. Cash still to collect is the shared receivable
    // figure, applied below; a paid contract never queues.
    const deadlineCandidateMatch = {
      ...live,
      ...notCompleted,
      paymentDueBy: { $ne: null, $lt: dayEnd },
    }
    const tomorrowPickupsMatch = {
      ...live,
      lifecycle: {
        $nin: [
          bookcarsTypes.ContractLifecycle.Active,
          bookcarsTypes.ContractLifecycle.ReturnReview,
          bookcarsTypes.ContractLifecycle.Cancelled,
          bookcarsTypes.ContractLifecycle.Completed,
        ],
      },
      from: { $gte: tomorrowStart, $lt: tomorrowEnd },
    }
    const tomorrowReturnsMatch = {
      ...live,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      to: { $gte: tomorrowStart, $lt: tomorrowEnd },
    }
    const onRentMatch = { ...live, ...notCompleted, from: { $lte: now }, to: { $gte: now } }
    const depositsCandidateMatch = { ...live, ...notCompleted }

    const mechanic = req.agency?.role === bookcarsTypes.AgencyRole.Mechanic

    // R30 (gap-hunt #4) - mirror the booking picker (R27): driver
    // email/phone are client-identity data and need ReadClients
    // (Mechanic holds ReadBookings only). A plain User is pinned to
    // their own bookings above and keeps their own contact; every
    // other dashboard role holds ReadClients and is byte-unchanged.
    // The calendar's deliberate delivery-leg phone ruling is a
    // planning surface and is not touched here.
    const clientContactAllowed = sessionUser.type === bookcarsTypes.UserType.User
      || hasAgencyPermission(req.agency, AgencyPermission.ReadClients)

    const [
      upcomingCount, upcomingRows,
      activeCount, activeRows,
      departuresCount, departuresRows,
      returnsCount, returnsOverdue, returnsToday, returnsRows,
      awaitingCount, awaitingRows,
      latestRows,
      tomorrowPickups, tomorrowReturns,
      onRentCarIds,
      deadlineCandidates,
      depositsCandidates,
    ] = await Promise.all([
      Booking.countDocuments(upcomingMatch),
      findRows(upcomingMatch, { from: 1, _id: 1 }, TOP_ROWS),
      Booking.countDocuments(activeMatch),
      findRows(activeMatch, { to: 1, _id: 1 }, TOP_ROWS),
      Booking.countDocuments(departuresMatch),
      findRows(departuresMatch, { from: 1, _id: 1 }, TOP_ROWS),
      Booking.countDocuments(returnsMatch),
      Booking.countDocuments({ ...returnsMatch, to: { $lt: dayStart } }),
      Booking.countDocuments({ ...returnsMatch, to: { $gte: dayStart, $lt: dayEnd } }),
      findRows(returnsMatch, { to: 1, _id: 1 }, TOP_ROWS),
      Booking.countDocuments(awaitingMatch),
      findRows(awaitingMatch, { from: 1, _id: 1 }, TOP_ROWS),
      findRows(live, { createdAt: -1, _id: -1 }, LATEST_ROWS),
      Booking.countDocuments(tomorrowPickupsMatch),
      Booking.countDocuments(tomorrowReturnsMatch),
      Booking.distinct('car', onRentMatch),
      mechanic ? Promise.resolve([] as Row[]) : findRows(deadlineCandidateMatch, { paymentDueBy: 1, _id: 1 }, 0),
      // Deposits held > 0 requires a net posted Deposit leg, so
      // the candidate set is bookings with a posted deposit
      // payment - never the whole not-completed book.
      mechanic
        ? Promise.resolve([] as Row[])
        : RentalPayment.distinct('booking', {
          purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
          $or: postedStatusOr,
        }).then((ids) => (ids.length === 0
          ? [] as Row[]
          : Booking.find({ ...depositsCandidateMatch, _id: { $in: ids } })
            .select('supplier car price financialSnapshot lifecycle status to depositSettlement depositDisposition')
            .lean() as unknown as Promise<Row[]>)),
    ])

    // One batched receivable read for every row that needs money
    // figures (top rows for the chips + deadline/deposit
    // candidates for the counts). Constant queries, same shared
    // definition getBookings attaches.
    const moneyRows = [
      ...upcomingRows, ...activeRows, ...departuresRows, ...returnsRows,
      ...awaitingRows, ...latestRows, ...deadlineCandidates, ...depositsCandidates,
    ]
    const receivables = mechanic ? new Map() : await getContractReceivables(
      moneyRows as unknown as Parameters<typeof getContractReceivables>[0],
      now,
    )

    const present = (row: Row): Row => {
      const out: Row = { ...row }
      const receivable = receivables.get(String(row._id))
      if (receivable) {
        out.depositPaid = receivable.depositPayments
        out.rentOutstanding = Math.max(0, Number((
          receivable.rentalTotal - receivable.postedPayments - receivable.chargeCredits
        ).toFixed(2)))
        out.outstandingBalance = receivable.outstandingBalance
        out.depositDue = receivable.depositDue
        out.cashToCollect = receivable.cashToCollect
        out.depositHeld = receivable.depositHeld
      }
      // Only the rental total crosses the wire (latest-contracts
      // amount); the rest of the snapshot and the deposit terminal
      // records were server-side receivable inputs.
      if (out.financialSnapshot) {
        out.financialSnapshot = { rentalTotal: out.financialSnapshot.rentalTotal }
      }
      delete out.depositSettlement
      delete out.depositDisposition
      if (!clientContactAllowed && out.driver && typeof out.driver === 'object') {
        const driver = { ...out.driver }
        delete driver.email
        delete driver.phone
        out.driver = driver
      }
      return mechanic
        ? maskMoneyForRole(out, bookcarsTypes.AgencyRole.Mechanic)
        : out
    }

    const deadlines = deadlineCandidates
      .map((row) => {
        const due = effectivePaymentDueBy(
          row.paymentDueBy, row.from, (row.paymentDueOverride?.count || 0) > 0,
        )
        const remaining = receivables.get(String(row._id))?.cashToCollect
        return { row, due, remaining }
      })
      .filter((entry): entry is { row: Row, due: Date, remaining: number } => (
        !!entry.due && entry.due.getTime() < dayEnd.getTime()
        && typeof entry.remaining === 'number' && entry.remaining > 0.005
      ))
      .sort((a, b) => a.due.getTime() - b.due.getTime() || String(a.row._id).localeCompare(String(b.row._id)))

    const depositsHeldCount = depositsCandidates.filter((row) => {
      const held = receivables.get(String(row._id))?.depositHeld
      return typeof held === 'number' && held > 0.005
    }).length

    const presented = {
      upcoming: upcomingRows.map(present),
      active: activeRows.map(present),
      departures: departuresRows.map(present),
      returns: returnsRows.map(present),
      awaiting: awaitingRows.map(present),
      deadlines: deadlines.slice(0, TOP_ROWS).map((entry) => present(entry.row)),
      latest: latestRows.map(present),
    }
    // Real sortie/retour times on the displayed rows, same
    // read-model as getBookings (one query for the whole answer).
    await attachActualTimes([
      ...presented.upcoming, ...presented.active, ...presented.departures,
      ...presented.returns, ...presented.awaiting, ...presented.deadlines,
      ...presented.latest,
    ])

    const payload: bookcarsTypes.DashboardQueue = {
      generatedAt: now.toISOString(),
      upcoming: { count: upcomingCount, rows: presented.upcoming as bookcarsTypes.Booking[] },
      active: { count: activeCount, rows: presented.active as bookcarsTypes.Booking[] },
      departures: { count: departuresCount, rows: presented.departures as bookcarsTypes.Booking[] },
      returns: {
        count: returnsCount,
        overdue: returnsOverdue,
        today: returnsToday,
        tomorrowPlus: returnsCount - returnsOverdue - returnsToday,
        rows: presented.returns.map((booking) => ({
          booking: booking as bookcarsTypes.Booking,
          overdue: new Date(booking.to).getTime() < dayStart.getTime(),
        })),
      },
      awaiting: { count: awaitingCount, rows: presented.awaiting as bookcarsTypes.Booking[] },
      deadlines: {
        count: deadlines.length,
        rows: deadlines.slice(0, TOP_ROWS).map((entry, index) => ({
          booking: presented.deadlines[index] as bookcarsTypes.Booking,
          remaining: entry.remaining,
          due: entry.due.toISOString(),
        })),
      },
      latest: { rows: presented.latest as bookcarsTypes.Booking[] },
      tomorrow: { pickups: tomorrowPickups, returns: tomorrowReturns },
      depositsHeldCount,
      onRentCarIds: onRentCarIds.map((id) => String(id)),
    }
    res.json(payload)
  } catch (err) {
    logger.error(`[dashboardQueue] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
