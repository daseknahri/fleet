import { Request, Response } from 'express'
import mongoose from 'mongoose'
import { csvDocument, escapeCsvCell as escapeCsv } from '../utils/csv'
import * as types from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import MaintenanceExpense from '../models/MaintenanceExpense'
import ContractCharge from '../models/ContractCharge'
import Invoice from '../models/Invoice'
import Car from '../models/Car'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import CashSession from '../models/CashSession'
import CashMovement from '../models/CashMovement'
import Location from '../models/Location'
import * as bookcarsHelper from ':bookcars-helper'
import { getFinancingPaidByCar } from '../utils/financingPaid'
import { rankSetupCars, SetupCarCandidate } from '../utils/setupCandidates'
import User from '../models/User'
import ReportView from '../models/ReportView'
import AgentSettlement from '../models/AgentSettlement'
import ClientCredit from '../models/ClientCredit'
import { getContractReceivable } from '../utils/contractReceivable'
import { postedStatusOr } from '../utils/postedStatus'
import ContractInspection from '../models/ContractInspection'
import { lateReturnBookingFilter, notTemporaryBookingFilter } from '../utils/bookingReservationHelper'
import { parseDateRange } from '../utils/casablancaDate'
import { renderCarPdf } from '../utils/carPdf'
import { renderReportSummaryPdf } from '../utils/reportSummaryPdf'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { computeFleetAnalytics, deltaPct, FleetCarInput } from '../utils/fleetAnalytics'
import { cappedRentedCarDays, reportCarLabel } from '../utils/moneyTruth'
import * as logger from '../utils/logger'

/*
 * METRIC DICTIONARY — v2026-11-16.1 (F7 / W3 R-2 + R-7; previous v2026-11-15.1
 * GA-PAR-14; roadmap Phase 7 rule: dictionary first, then builders on
 * top of it).
 *
 * Established definitions (v2026-11-02.1 — receivable and net moved to
 * the shared definition / cash basis in v2026-11-16.1 below; the rest
 * keeps computing exactly as established):
 * - Date ranges are inclusive and use Africa/Casablanca; a date-only
 *   bound covers that whole Casablanca local day.
 * - collected (summary scope) = posted RentalPayments of the
 *   period-intersecting bookings (ALL payment dates), signed by
 *   direction (debit negative), split by purpose; deposits are NEVER
 *   revenue and are never netted against rent.
 * - receivable (summary scope) = the shared outstanding definition
 *   (v2026-11-16.1 below): Σ per-booking outstanding over the
 *   period-intersecting bookings. The previous period-dated
 *   definition now lives as `periodReceivable` (legacy).
 * - expenses = Σ MaintenanceExpense.amount for the agency (and the
 *   car, when car-scoped) with expense `date` inside the period;
 *   paidExpenses = Σ paidAmount over the same expenses (v2026-11-16.1).
 *
 * NEW definitions (v2026-11-11.1) for the reports builder, the builder
 * CSV, drill-down and the dashboard aggregate (GA-PAR-09 Phase B).
 * These do NOT fork the established semantics; they apply the
 * contractReceivable semantics per booking:
 * - contractAmount(booking) = financialSnapshot.rentalTotal (fallback
 *   `price`) + APPROVED ContractCharges for that booking in the
 *   booking's currency. PENDING (or rejected) charges NEVER count.
 * - collected(booking) = Σ posted RentalPayments of that booking with
 *   purpose rent (legacy purpose-less payments count as rent), signed
 *   by direction (debit negative), over ALL payment dates — a payment
 *   belongs to its contract, not to the day it was posted.
 * - remaining(booking) = max(0, contractAmount − collected), clamped
 *   per booking in the booking's currency exactly as
 *   contractReceivable does; period remaining = Σ per-booking
 *   remaining. Deposits are never revenue and never netted.
 * - Period attribution of MONEY and COUNTS is whole-contract: a
 *   booking counts in full in every period its [from,to] intersects
 *   (from < periodTo && to > periodFrom), excluding Void/Cancelled
 *   and unexpired checkout placeholders (expireAt set). No prorating.
 *   (v2026-11-25.1, R2-B18: the report queries apply this exclusion, so the numbers match this text.)
 * - (R6-15) The COLLECTIONS / receivables / client-balance universe
 *   is NOT the report universe above: it counts live pay-later holds
 *   (Pending with expireAt set — a live booking with an outstanding
 *   balance), excluding only Void/Cancelled placeholders by status.
 *   The report period attribution above still excludes unexpired
 *   placeholders (computePeriod keeps `expireAt: null`). Do not
 *   "fix" either side to match the other without a user decision.
 * - expenses = Σ MaintenanceExpense.amount for the agency (and the
 *   car, when car-scoped) with expense `date` inside the period.
 * - net = collected − expenses (NEW metric `netCollected` for builder
 *   rows/totals; the summary's estimatedMargin keeps its own
 *   established definition and is not this metric) — SUPERSEDED in
 *   v2026-11-16.1: net is now cash-basis (collected − paidExpenses)
 *   and this accrual figure survives as `netAccrued` / `accruedMargin`.
 * - per-car revenue = Σ contractAmount of the car's
 *   period-intersecting bookings; per-car collected / remaining are
 *   the same sums over the car's bookings; per-car expenses as above.
 * - per-car occupancy % is DAY-BASED by nature (unlike the
 *   whole-contract money attribution above — the two rules coexist
 *   deliberately and must not be mistaken for a fork): period days
 *   intersected by the car's non-cancelled bookings ÷ period days
 *   × 100, where intersected days use the established
 *   ceil((min(periodTo, booking.to) − max(periodFrom, booking.from))
 *   / 86400000) day count clamped at 0, and period days =
 *   ceil((periodTo − periodFrom) / 86400000), minimum 1.
 * - previous-period = the immediately preceding window of equal
 *   length: [from − (to − from), from). Deltas are absolute
 *   (current − previous) and percent ((current − previous) /
 *   previous × 100; null when previous is 0).
 * - Time grouping (day|week|month): a booking's money/counts are
 *   attributed to the bucket containing its FIRST intersected day
 *   (max(periodFrom, booking.from)); expenses to the bucket of their
 *   date. Buckets are Casablanca local days; week buckets start on
 *   Monday (key = the Monday's local date); month key = YYYY-MM.
 *   Occupancy inside a time bucket is day-based within that bucket,
 *   as defined above.
 *
 * NEW definitions (v2026-11-11.2, GA-PAR-17) — payments collections,
 * cash/bank channel scope and the per-car PDF. These reuse the
 * v2026-11-11.1 definitions above verbatim (contractAmount and
 * collected keep exactly their meanings); nothing established changes:
 * - Collections universe (Payments page summary): ALL of the agency's
 *   bookings excluding Void/Cancelled and unexpired checkout
 *   placeholders (expireAt set) — no period window; collections are a
 *   stock figure, not a period figure. (The Payments page's receivables
 *   TABLE is the same shared outstanding definition as the collections
 *   summary — outstanding = rentalTotal + APPROVED charges − posted
 *   rent, per booking, clamped at 0; see utils/contractReceivable.ts
 *   (F6 / W3 P-3). Before v2026-11-15.1 the table was a narrower
 *   overdue-only subset whose outstanding omitted APPROVED charges;
 *   that fork is closed.)
 * - collectionRate = collected ÷ contractAmount × 100 over the
 *   collections universe (contractAmount and collected as defined in
 *   v2026-11-11.1: contractAmount = snapshot rentalTotal, fallback
 *   price, + APPROVED charges; collected = posted rent only, all
 *   payment dates, signed by direction). The rate is null when
 *   contractAmount = 0 (never NaN). Collections `remaining` = Σ
 *   per-booking remaining (each clamped at 0 per booking, as above) —
 *   it can therefore differ from contractAmount − collected when a
 *   booking is overpaid.
 *   (R8-24, superseded OpFix25 A 25 Dec 2026: a trashed booking's
 *   posted rent no longer stays in headline `collected` at all — it
 *   is carried separately as `trashedCollected` for reconciliation,
 *   so collected, contractAmount and the rate share ONE live
 *   universe and the rate is never silently capped.)
 *   (R7-08: the collections figures carry the supplier's VAT on the
 *   rent leg — contractAmount = rentalTotal + APPROVED charges + VAT,
 *   remaining = the same minus posted rent and charge credits, exactly
 *   as contractReceivable computes the receivables outstanding.
 *   computePeriod's contractAmount below stays HT ('No VAT in
 *   contractAmount') — the two differ by the VAT on VAT-on agencies
 *   by design, and the collections/dashboard tie-out holds only where
 *   no VAT applies.)
 * - Channel scope (builder + dashboard summary): every RentalPayment
 *   carries a `method`. Scope mapping: method `cash` → cash scope;
 *   methods `bankTransfer` and `card` → bank scope (card settles
 *   through the banking system; provider payments are recorded with
 *   method `card` by the ledger); method `other` — and any legacy
 *   payment without a method — belongs to NEITHER scope (its channel
 *   cannot be determined honestly). Scope filters COLLECTED (and the
 *   payment-derived figures net and remaining, which follow from it)
 *   by channel; contractAmount and expenses are NOT
 *   channel-dimensioned and stay constant across scopes. Scope `all`
 *   (the default) = every payment, exactly the v2026-11-11.1 figures.
 *   cash collected + bank collected + neither-scope collected =
 *   all-scope collected.
 * - Per-car PDF (GET /api/reports/car/:carId/pdf): the car's figures
 *   for the period are the builder's car-scope figures for that car,
 *   computed by the same computePeriod core (contractAmount,
 *   collected, remaining, expenses, netCollected, bookingsCount,
 *   occupancyPct) — no second maths path; the document is rendered
 *   on demand and never stored.
 *
 * NEW definitions (v2026-11-15.1, F6 / W3 P-3) — one shared
 * outstanding / receivable definition (utils/contractReceivable.ts),
 * used by the Payments receivables table, the collections summary,
 * the client balances and (by the F8 cluster) the dashboard:
 * - outstanding(booking) = max(0, rentalTotal + APPROVED charges −
 *   posted rent), clamped per booking in minor units. Deposits are
 *   held separately and NEVER netted against rent.
 * - dueAt = the completion time when one is given, else now for a
 *   Completed lifecycle, else the rental end (`to`). No known due
 *   date → the balance is outstanding, never overdue.
 * - overdue = outstanding > 0 AND dueAt has passed.
 *
 * NEW definitions (v2026-11-16.1, F7 / W3 R-2 + R-7) — the summary
 * joins the shared definition, and net/margin settle on ONE basis:
 * - receivable (summary scope) = Σ per-booking outstanding over the
 *   period-intersecting bookings, where per-booking outstanding is
 *   the shared definition above (rentalTotal + APPROVED charges −
 *   posted rent over ALL dates, clamped at 0 per booking) — the same
 *   number the builder calls `remaining` and the collections summary
 *   calls `remaining`, summed over the summary's own universe. The
 *   old period-dated figure survives as `periodReceivable` (legacy:
 *   Σ rentalTotal − posted rent dated in the period, no charges) for
 *   migration only; it is not the headline receivable.
 * - net / estimatedMargin are CASH-basis, the basis the ledger
 *   already uses (collected = posted payments only): net =
 *   collected − paidExpenses, where paidExpenses = Σ
 *   MaintenanceExpense.paidAmount for the period (null = untracked,
 *   counted as 0 paid, and reported separately as
 *   untrackedExpenses / untrackedExpenseAmount so an unpaid bill is
 *   never silently counted as spent OR as unspent). The accrual
 *   figures survive as `accruedMargin` (summary) / `netAccrued`
 *   (builder): collected − expenses (full amounts). `expenses`
 *   itself is unchanged (full accrued amounts).
 * - paidAmount backing (F7 / W3 M-2): on expenses with payment
 *   records, paidAmount is the sum of those records; legacy rows
 *   keep their declared value until a payment is recorded for them.
 *
 * NEW (v2026-11-16.2, F8 / W5 D2) — the dashboard summary serves the
 * platform-Admin view too: an Admin caller without a `?supplier=`
 * gets the ALL-AGENCY aggregate (the sum of every agency's
 * computePeriod), so the Admin totals are the exact sum of the agency
 * totals — the two roles can no longer disagree by the approved-
 * charges gap or the 1,000-row cap. An Admin caller WITH `?supplier=`
 * still gets that single agency. The dashboard overdue list comes
 * from GET /api/rental-payments/overdue (F6), i.e. the same shared
 * definition — never from a client-side recomputation.
 *
 * NEW definitions (v2026-12-02.1, R9-23) — the summary's collected
 * figures join the contract universe: revenueCollected /
 * depositsCollected = Σ posted RentalPayments of the
 * period-intersecting bookings (ALL payment dates, signed by
 * direction, split by purpose), the same per-booking `collected`
 * the builder sums. The old date-based netting is gone: a refund
 * debit posted inside the period for a contract outside it no longer
 * drags the period's revenue negative (live: −4,100 MAD with 0
 * contracts on 01/12/2026). Expenses stay date-based (an expense has
 * no contract window to attribute to); the invoice count stays
 * creation-date-based (invoices issued in the period).
 *
 * NEW definitions (v2026-12-02.2, R10-B-02 + NEW-04) — one
 * contract universe for both surfaces: computePeriod no longer
 * filters `expireAt: null`, so a live pay-later hold counts in the
 * builder exactly as it counts in the summary (only Void
 * placeholders are excluded, via notTemporaryBookingFilter); the
 * summary also counts a trashed intersecting booking's posted
 * payments, mirroring computePeriod. Both surfaces now expose
 * `rentRefunded` (posted Debit rent, positive) so a collected
 * figure reduced by refunds is never shown without explanation.
 *
 * NEW (v2026-12-02.3, R2-B18 split) - the dashboard keeps the
 * R2-B18 rule while the builder and summary keep B-02: a live
 * pay-later hold (Pending with expireAt set) counts in the builder
 * and the summary, but the dashboard summary excludes it from its
 * contract universe (computePeriod with excludeLiveHolds, the old
 * `expireAt: null` filter). Collections and the client balance
 * count the hold (R6-15). The v2026-12-02.2 "one universe" claim
 * was wrong for the dashboard; the dashboard and the builder can
 * disagree on contractAmount/contracts by exactly the live holds.
 */

// R18 (2026-12-13.1): postedNetTotal = net posted rent only, base
// currency, non-Void/non-Cancelled bookings; deposits held separate.
// OpFix25 A (2026-12-25.1): trashed bookings/cars leave every
// headline money total and fleet denominator; trashed rent is the
// separate trashedCollected reconciliation figure, the collection
// rate is never capped, and utilization uses the fleet-occupancy
// definition (capped rented car-days / live-fleet car-days).
// R3 (2026-12-28.2) — B3/B4/B5 reports truth:
// - collected = posted rent only (legacy name, unchanged);
//   collectedCharges = net posted Charge+ChargeCash (damage paid in
//   cash OR kept from the caution, Adjustment credits included: the
//   contract is settled); collectedTrue = collected+collectedCharges;
//   collectionRateTruePct = collectedTrue/contractAmount*100, null at
//   0 contract, never capped — a damage-paid book reads 100%.
// - chargeIncome = Charge+ChargeCash that is NEW money (Adjustment
//   credits excluded, Adjustment refunds included): revenueCollectedTrue
//   = revenueCollected+chargeIncome; estimated/accruedMarginTrue use it.
//   A client-credit apply settles the rate, never double-counts revenue.
// - Legacy rows: posted = Posted OR missing/null status (postedStatusOr)
//   and purpose-less = rent ($ifNull) on EVERY report surface.
// - Currency: headline money is BASE currency only; foreign bookings
//   are grouped in foreignTotals by currency, never summed 1:1, no FX.
// Union (.2, R4 canonical): partners bestClients (top 5 by
// collected rent, same universe, B4 legacy predicates) +
// collectionRatePct is an ALIAS of collectionRateTruePct
// (one rate definition); avgPerContract / avgDailyRate ride
// revenueCollectedTrue. Deposits never enter.
// 2026-12-29.1 (REA Car-Pro #12): otherIncome joins the summary -
// confirmed manual cash-ins classified sale/penalty/service/refund/
// other, dated in the period, base currency. It enters
// totalIncomeTrue and both true margins exactly once; it is NOT in
// revenueCollectedTrue (rent+charges, contract money) and never in
// avgPerContract/avgDailyRate/collectionRate (contract economics).
// Owner float and unclassified legacy manual ins are reported as
// floatIn / unclassifiedManualIn and excluded from every income and
// margin figure. Pending manual ins never count.
export const METRIC_DICTIONARY_VERSION = '2026-12-29.1'

const round = (n: number) => Number(n.toFixed(2))
const date = (value: unknown, fallback: Date) => {
  if (value === undefined || value === '') {
    return fallback
  }
  const raw = String(value)
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const casablancaDayStart = (yyyyMmDd: string) => {
  const utcGuess = new Date(`${yyyyMmDd}T00:00:00.000Z`).getTime()
  const offsetAt = (t: number) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Casablanca', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t))
    const p: Record<string, number> = {}
    for (const part of parts) {
      if (part.type !== 'literal') {
        p[part.type] = Number(part.value)
      }
    }
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000
  }
  const firstPass = utcGuess - offsetAt(utcGuess)
  return new Date(utcGuess - offsetAt(firstPass))
}
const supplierFor = (req: Request) => {
  const raw = req.user?.type === types.UserType.Admin ? req.query.supplier : agencySupplierId(req)
  return typeof raw === 'string' && mongoose.isValidObjectId(raw) ? new mongoose.Types.ObjectId(raw) : null
}
const makeCsv = (rows: Array<Record<string, unknown>>) => {
  const keys = Object.keys(rows[0] || {})
  return csvDocument([keys.join(','), ...rows.map((row) => keys.map((k) => escapeCsv(row[k])).join(','))])
}

const resolveRange = (query: Request['query']) => {
  const now = new Date()
  const fromRaw = typeof query.from === 'string' ? query.from : ''
  const toRaw = typeof query.to === 'string' ? query.to : ''
  // R6-14 — the date-only bounds come from the shared parseDateRange
  // (same Casablanca day-end convention as before); the defaults and
  // the range check are unchanged.
  const { from: parsedFrom, to: parsedTo, invalid } = parseDateRange(fromRaw || undefined, toRaw || undefined)
  const from = parsedFrom ?? date(query.from, new Date(now.getFullYear(), now.getMonth(), 1))
  const to = parsedTo ?? date(query.to, now)
  if (invalid || !from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
    throw new Error('Invalid range')
  }
  return { from, to }
}

// R27 (residual #4) - bounded fan-out for the summary build: the
// per-booking receivable is the shared clamped definition, so it
// cannot collapse into one aggregate without forking the metric;
// but firing it for every period booking at once (Promise.all over
// the whole period) is an unbounded query burst on a wide range.
// Batches of 25 keep the same results in the same order.
const receivablesInBatches = async <T,>(bookings: T[]) => {
  const out: Awaited<ReturnType<typeof getContractReceivable>>[] = []
  for (let i = 0; i < bookings.length; i += 25) {
    out.push(...await Promise.all(bookings.slice(i, i + 25).map((b) => getContractReceivable(b as never))))
  }
  return out
}

const build = async (req: Request) => {
  const supplier = supplierFor(req)
  if (!supplier) {
    return null
  }
  const { from, to } = resolveRange(req.query)
  // R9-23 — the summary's contracts are the period-intersecting
  // bookings, so its money must be those contracts' money: the
  // payments aggregate is scoped to the intersecting bookings (all
  // payment dates), not to payments dated inside the period. The old
  // date-based netting let a refund debit posted in-period drag
  // "Revenue collected" negative on a day with zero contracts (live:
  // −4,100 MAD on 01/12/2026, the B1 + partial-refund debits whose
  // contracts sit outside the day). A payment belongs to its
  // contract, not to the day it was posted (the builder's
  // v2026-11-11.1 definition, now shared by the summary).
  const bookings = await Booking.find({ supplier, from: { $lt: to }, to: { $gt: from }, status: { $nin: [types.BookingStatus.Void, types.BookingStatus.Cancelled] }, deletedAt: null }).select('_id car driver from to price financialSnapshot lifecycle channel').lean()
  const bookingIds = bookings.map((b) => b._id)
  // OpFix25 A — trashed bookings leave EVERY headline figure
  // (collected, deposits, refunds, invoice totals, utilization);
  // their posted rent/deposits are summed separately as
  // trashedCollected / trashedDepositsCollected so the money stays
  // reconcilable and restoring the booking brings it back.
  const trashedBookingIds = (await Booking.find({ supplier, from: { $lt: to }, to: { $gt: from }, status: { $nin: [types.BookingStatus.Void, types.BookingStatus.Cancelled] }, deletedAt: { $ne: null } }).select('_id').lean()).map((b) => b._id)
  // Invoice totals: an invoice belongs to its booking, trashed or
  // not, whatever the rental window — exclude by booking, not date.
  const trashedInvoiceBookingIds = (await Booking.find({ supplier, deletedAt: { $ne: null } }).select('_id').lean()).map((b) => b._id)
  // 25 Dec 2026 (maint money/dup P0): Adjustment CREDITS (credit
  // apply / carry-in) stay excluded (already counted when collected);
  // Adjustment rent/chargeCash DEBITS are real refunds and count, or
  // revenue + rentRefunded miss them while the builder counts them.
  // Deposit debits stay out (carry-out is not money out).
  const paymentAggregate = (ids: mongoose.Types.ObjectId[]) => RentalPayment.aggregate([{ $match: { supplier, booking: { $in: ids }, currency: env.BASE_CURRENCY.toUpperCase(), $and: [{ $or: postedStatusOr }, { $or: [{ source: { $ne: types.RentalPaymentSource.Adjustment } }, { source: types.RentalPaymentSource.Adjustment, direction: types.RentalPaymentDirection.Debit, purpose: { $in: [types.RentalPaymentPurpose.Rent, types.RentalPaymentPurpose.ChargeCash] } }] }] } }, { $group: { _id: { $ifNull: ['$purpose', types.RentalPaymentPurpose.Rent] }, total: { $sum: { $cond: [{ $eq: ['$direction', types.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } }, refunded: { $sum: { $cond: [{ $eq: ['$direction', types.RentalPaymentDirection.Debit] }, '$amount', 0] } } } }])
  const [payments, trashedPayments, expenses, liveCars, invoices, agentSettled, creditRefunded] = await Promise.all([
    // Full-proc B: summary figures are base-currency. Foreign legs
    // never sum 1:1 into MAD, and Adjustment legs (client-credit
    // apply) are money already counted on the source contract.
    paymentAggregate(bookingIds),
    trashedBookingIds.length > 0 ? paymentAggregate(trashedBookingIds) : Promise.resolve([]),
    // F7 / W3 R-7 — the expense aggregate also sums paidAmount
    // (null or absent = untracked, counted as 0 paid) and counts the
    // untracked rows separately, so an unpaid bill is never silently
    // counted as spent or as unspent. NB: $eq against null does NOT
    // match a missing field in aggregation (SERVER-20166); $ifNull
    // normalises absent to null first.
    MaintenanceExpense.aggregate([{ $match: { supplier, date: { $gte: from, $lte: to } } }, { $group: { _id: null, total: { $sum: '$amount' }, paidTotal: { $sum: { $ifNull: ['$paidAmount', 0] } }, untrackedCount: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$paidAmount', null] }, null] }, 1, 0] } }, untrackedAmount: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$paidAmount', null] }, null] }, '$amount', 0] } }, count: { $sum: 1 } } }]),
    // GA-PAR-22 / OpFix25 A: the fleet denominator counts live cars
    // only (trashed/deleted cars excluded), and the same live set
    // bounds the utilization numerator below.
    Car.find({ supplier, deletedAt: null }).select('_id').lean(),
    Invoice.aggregate([{ $match: { supplier, booking: { $nin: trashedInvoiceBookingIds }, status: { $ne: types.InvoiceStatus.Voided }, currency: env.BASE_CURRENCY.toUpperCase(), createdAt: { $gte: from, $lte: to } } }, { $group: { _id: null, total: { $sum: '$total' }, paid: { $sum: '$paidAmount' }, count: { $sum: 1 } } }]),
    // Full-proc B: agent settlements + client-credit refunds are
    // paid money out with no expense row; margin must carry them.
    AgentSettlement.aggregate([{ $match: { supplier, confirmedAt: { $gte: from, $lte: to } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    ClientCredit.aggregate([{ $match: { supplier, kind: 'refund', currency: env.BASE_CURRENCY.toUpperCase(), createdAt: { $gte: from, $lte: to } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
  ])
  // REA Car-Pro #12 - manual other income, period-dated (it belongs
  // to no contract, so the contract-universe rule above cannot apply;
  // the movement date is its only honest period). Confirmed only,
  // base currency only, grouped by category; a missing category is
  // the unclassified legacy bucket. Linked rent movements
  // (source rentalPayment) and transfers never enter here, so rent
  // collected through the drawer is not counted a second time.
  const manualInRows = await CashMovement.aggregate([
    {
      $match: {
        supplier,
        source: types.CashMovementSource.Manual,
        direction: types.CashMovementDirection.In,
        currency: env.BASE_CURRENCY.toUpperCase(),
        date: { $gte: from, $lte: to },
        $or: [{ status: 'confirmed' }, { status: { $exists: false } }, { status: null }],
      },
    },
    { $group: { _id: { $ifNull: ['$incomeCategory', 'unclassified'] }, total: { $sum: '$amount' } } },
  ])
  const manualInByCategory = new Map<string, number>(manualInRows.map((row) => [String(row._id), Number(row.total || 0)]))
  const otherIncomeSale = round(manualInByCategory.get(types.OtherIncomeCategory.Sale) || 0)
  const otherIncomePenalty = round(manualInByCategory.get(types.OtherIncomeCategory.Penalty) || 0)
  const otherIncomeService = round(manualInByCategory.get(types.OtherIncomeCategory.Service) || 0)
  const otherIncomeRefund = round(manualInByCategory.get(types.OtherIncomeCategory.Refund) || 0)
  const otherIncomeOther = round(manualInByCategory.get(types.OtherIncomeCategory.Other) || 0)
  const otherIncome = round(otherIncomeSale + otherIncomePenalty + otherIncomeService + otherIncomeRefund + otherIncomeOther)
  const floatIn = round(manualInByCategory.get(types.OtherIncomeCategory.Float) || 0)
  const unclassifiedManualIn = round(manualInByCategory.get('unclassified') || 0)
  const chargeCreditRows = bookingIds.length > 0 ? await RentalPayment.aggregate([
    { $match: { supplier, booking: { $in: bookingIds }, currency: env.BASE_CURRENCY.toUpperCase(), purpose: { $in: [types.RentalPaymentPurpose.Charge, types.RentalPaymentPurpose.ChargeCash] }, $or: postedStatusOr } },
    { $group: { _id: null, total: { $sum: { $cond: [{ $eq: ['$direction', types.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } } } },
  ]) : []
  const collectedCharges = round(Number(chargeCreditRows[0]?.total || 0))
  const chargeIncome = round(Number(payments.find((x) => x._id === types.RentalPaymentPurpose.Charge)?.total || 0)
    + Number(payments.find((x) => x._id === types.RentalPaymentPurpose.ChargeCash)?.total || 0))
  const rent = Number(payments.find((x) => x._id === types.RentalPaymentPurpose.Rent)?.total || 0)
  const deposit = Number(payments.find((x) => x._id === types.RentalPaymentPurpose.Deposit)?.total || 0)
  const trashedCollected = round(Number(trashedPayments.find((x) => x._id === types.RentalPaymentPurpose.Rent)?.total || 0))
  const trashedDepositsCollected = round(Number(trashedPayments.find((x) => x._id === types.RentalPaymentPurpose.Deposit)?.total || 0))
  const fleet = liveCars.length
  // R10-NEW-04 — posted Debit rent, positive: the refund figure behind
  // a collected total, shown next to Revenue collected.
  const rentRefunded = round(Number(payments.find((x) => x._id === types.RentalPaymentPurpose.Rent)?.refunded || 0))
  const expense = Number(expenses[0]?.total || 0)
  const agentSettlements = round(Number(agentSettled[0]?.total || 0))
  const creditRefunds = round(Number(creditRefunded[0]?.total || 0))
  const paidExpenses = round(Number(expenses[0]?.paidTotal || 0) + agentSettlements + creditRefunds)
  const untrackedExpenses = Number(expenses[0]?.untrackedCount || 0)
  const untrackedExpenseAmount = round(Number(expenses[0]?.untrackedAmount || 0))
  const baseBookings = bookings.filter((b) => (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase() === env.BASE_CURRENCY.toUpperCase())
  const rentalTotal = baseBookings.reduce((s, b) => s + Number(b.financialSnapshot?.rentalTotal || b.price || 0), 0)
  // F7 / W3 R-2 — the headline receivable is the SHARED definition
  // (utils/contractReceivable.ts): per-booking outstanding, charges
  // included, all payment dates, clamped at 0 per booking — the same
  // number the builder calls `remaining`. The old period-dated figure
  // survives as `periodReceivable` (legacy, migration only).
  const receivables = await receivablesInBatches(baseBookings)
  const receivable = round(receivables.reduce((s, r) => s + r.outstandingBalance, 0))
  // R3 B5 — foreign bookings grouped by currency (contractDue is
  // VAT-inclusive rent + approved charges, as collections defines it).
  const foreignBookings = bookings.filter((b) => (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase() !== env.BASE_CURRENCY.toUpperCase())
  const foreignReceivables = await receivablesInBatches(foreignBookings)
  const foreignMap = new Map<string, types.ForeignCurrencyTotals>()
  for (const r of foreignReceivables) {
    const g = foreignMap.get(r.currency) || { currency: r.currency, contractAmount: 0, collected: 0, collectedCharges: 0, collectedTrue: 0, remaining: 0, bookingsCount: 0 }
    g.contractAmount = round(g.contractAmount + r.contractDue)
    g.collected = round(g.collected + r.postedPayments)
    g.collectedCharges = round(g.collectedCharges + r.chargeCredits)
    g.collectedTrue = round(g.collected + g.collectedCharges)
    g.remaining = round(g.remaining + r.outstandingBalance)
    g.bookingsCount += 1
    foreignMap.set(r.currency, g)
  }
  const foreignTotals = [...foreignMap.values()]
  const baseContractDue = round(receivables.reduce((s, r) => s + r.contractDue, 0))
  const periodReceivable = Math.max(0, rentalTotal - rent)
  const days = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 86400000))
  // OpFix25 A gap 6 — utilization uses the fleet-occupancy
  // definition verbatim (utils/moneyTruth.cappedRentedCarDays):
  // rented car-days on LIVE cars only, capped per car at the period
  // length, over live-fleet car-days. A booking on a trashed car no
  // longer inflates the numerator against a live-only denominator
  // (live: utilization 10% vs occupancy 2% on the same page).
  const utilization = cappedRentedCarDays(
    bookings.map((b) => ({
      carId: b.car.toString(),
      intersectDays: Math.max(0, Math.ceil((Math.min(to.getTime(), new Date(b.to).getTime()) - Math.max(from.getTime(), new Date(b.from).getTime())) / 86400000)),
    })),
    liveCars.map((car) => car._id.toString()),
    days,
  )
  const bookedDays = utilization.rentedCarDays
  const capacity = utilization.availableCarDays
  // F7 / W3 R-7 — net/margin on ONE basis, the ledger's cash basis:
  // estimatedMargin = collected rent − paidExpenses. The accrual
  // figure (rent − full expenses) survives as accruedMargin.
  const channelCount = (c: string) => bookings.filter((b) => (b as { channel?: string }).channel === c).length
  // Best clients: same posted-rent universe as revenueCollected,
  // grouped booking -> driver. Deposit purpose never counts.
  const rentByBooking = bookingIds.length > 0 ? await RentalPayment.aggregate([{ $match: { supplier, booking: { $in: bookingIds }, currency: env.BASE_CURRENCY.toUpperCase(), $and: [{ $or: postedStatusOr }, { $or: [{ purpose: types.RentalPaymentPurpose.Rent }, { purpose: null }, { purpose: { $exists: false } }] }], $or: [{ source: { $ne: types.RentalPaymentSource.Adjustment } }, { source: types.RentalPaymentSource.Adjustment, direction: types.RentalPaymentDirection.Debit }] } }, { $group: { _id: '$booking', total: { $sum: { $cond: [{ $eq: ['$direction', types.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } } } }]) : []
  const driverOfBooking = new Map(bookings.map((b) => [b._id.toString(), (b as { driver?: unknown }).driver?.toString() || '']))
  const byDriver = new Map<string, { collected: number, contracts: number }>()
  for (const row of rentByBooking) {
    const driverId = driverOfBooking.get(row._id.toString()) || ''
    if (!driverId) continue
    const entry = byDriver.get(driverId) || { collected: 0, contracts: 0 }
    entry.collected += Number(row.total || 0); entry.contracts += 1; byDriver.set(driverId, entry)
  }
  const topDrivers = [...byDriver.entries()].sort((a, b) => b[1].collected - a[1].collected).slice(0, 5)
  const driverDocs = topDrivers.length > 0 ? await User.find({ _id: { $in: topDrivers.map(([id]) => id) } }).select('fullName').lean() : []
  const driverName = new Map(driverDocs.map((d) => [d._id.toString(), d.fullName || '']))
  const bestClients = topDrivers.map(([id, v]) => ({ clientId: id, name: driverName.get(id) || '', collected: round(v.collected), contracts: v.contracts }))
  const collectionRateTruePct = baseContractDue === 0 ? null : round(((rent + collectedCharges) / baseContractDue) * 100)
  const avgPerContract = bookings.length > 0 ? round((rent + chargeIncome) / bookings.length) : 0
  const avgDailyRate = bookedDays > 0 ? round((rent + chargeIncome) / bookedDays) : 0
  const metrics = { contracts: bookings.length, channelWhatsapp: channelCount(types.BookingChannel.WhatsApp), channelPhone: channelCount(types.BookingChannel.Phone), channelWalkIn: channelCount(types.BookingChannel.WalkIn), channelWebsite: channelCount(types.BookingChannel.Website), channelUnknown: bookings.filter((b) => !(b as { channel?: string }).channel).length, fleetVehicles: fleet, revenueCollected: round(rent), depositsCollected: round(deposit), rentRefunded, expenses: round(expense), paidExpenses, untrackedExpenses, untrackedExpenseAmount, agentSettlements, creditRefunds, receivable, periodReceivable: round(periodReceivable), bookedVehicleDays: bookedDays, fleetCapacityDays: capacity, utilizationPercent: utilization.utilizationPct, trashedCollected, trashedDepositsCollected, invoiceCount: invoices[0]?.count || 0, invoicedTotal: round(invoices[0]?.total || 0), invoicedPaid: round(invoices[0]?.paid || 0), estimatedMargin: round(rent - paidExpenses), accruedMargin: round(rent - expense), collectedCharges, collectedTrue: round(rent + collectedCharges), chargeIncome, revenueCollectedTrue: round(rent + chargeIncome), estimatedMarginTrue: round(rent + chargeIncome + otherIncome - paidExpenses), accruedMarginTrue: round(rent + chargeIncome + otherIncome - expense), otherIncome, otherIncomeSale, otherIncomePenalty, otherIncomeService, otherIncomeRefund, otherIncomeOther, floatIn, unclassifiedManualIn, totalIncomeTrue: round(rent + chargeIncome + otherIncome), contractAmount: baseContractDue, collectionRateTruePct, collectionRatePct: collectionRateTruePct, avgPerContract, avgDailyRate }
  return { metricDictionaryVersion: METRIC_DICTIONARY_VERSION, currency: env.BASE_CURRENCY.toUpperCase(), timezone: env.TIMEZONE, from, to, metrics, bestClients, foreignTotals }
}

export const summary = async (req: Request, res: Response) => {
  try {
    const result = await build(req)
    if (!result) {
      res.status(400).send('Agency filter required')
      return
    }
    res.json(result)
  } catch (err) {
    logger.error('[reports.summary]', err)
    res.status(400).send('Invalid report request')
  }
}

export const exportCsv = async (req: Request, res: Response) => {
  try {
    const result = await build(req)
    if (!result) {
      res.status(400).send('Agency filter required')
      return
    }
    const rows = Object.entries(result.metrics).map(([metric, value]) => ({ metric, value: value ?? '', currency: result.currency, timezone: result.timezone, from: result.from.toISOString(), to: result.to.toISOString(), metricDictionaryVersion: result.metricDictionaryVersion }))
    for (const f of result.foreignTotals) {
      for (const [k, v] of Object.entries(f)) {
        if (k !== 'currency') rows.push({ metric: `foreign_${k}`, value: v as number, currency: f.currency, timezone: result.timezone, from: result.from.toISOString(), to: result.to.toISOString(), metricDictionaryVersion: result.metricDictionaryVersion })
      }
    }
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="gestion-auto-report.csv"').send(makeCsv(rows))
  } catch (err) {
    logger.error('[reports.exportCsv]', err)
    res.status(400).send('Invalid report request')
  }
}

// One PDF door (28 Dec 2026): the period summary as one document,
// figures from the SAME build() as the JSON/CSV so they cannot
// disagree. Formulas are printed under each KPI (Car-Pro legibility).
export const summaryPdf = async (req: Request, res: Response) => {
  try {
    const result = await build(req)
    if (!result) {
      res.status(400).send('Agency filter required')
      return
    }
    const pdf = await renderReportSummaryPdf(result)
    res.type('application/pdf')
      .set('Content-Disposition', 'attachment; filename="gestion-auto-report.pdf"')
      .send(pdf)
  } catch (err) {
    logger.error('[reports.summaryPdf]', err)
    res.status(400).send('Invalid report request')
  }
}

// ---------------------------------------------------------------------
// GA-PAR-14 — builder core (dictionary v2026-11-11.1 definitions above)
// ---------------------------------------------------------------------

type GroupBy = 'day' | 'week' | 'month' | 'car'
const GROUP_BYS: GroupBy[] = ['day', 'week', 'month', 'car']
const DRILLDOWN_LIMIT = 500

interface BookingFigure {
  id: string
  reference?: string
  carId: string
  from: Date
  to: Date
  contractAmount: number
  collected: number
  collectedCharges: number
  collectedTrue: number
  chargeIncome: number
  incomeCollected: number
  currency: string
  remaining: number
  intersectDays: number
}

interface ExpenseFigure {
  id: string
  // GA-PAR-16: null for a general (car-less) expense — it counts in
  // the period totals and in date buckets, but is never attributed
  // to a car bucket.
  carId: string | null
  date: Date
  amount: number
  // F7 / W3 R-7 — null = untracked (counts as 0 paid, reported
  // separately as untrackedExpenses / untrackedExpenseAmount).
  paidAmount: number | null
}

interface PeriodData {
  bookings: BookingFigure[]
  expenses: ExpenseFigure[]
  periodDays: number
  totals: { contractAmount: number, collected: number, collectedCharges: number, collectedTrue: number, collectionRateTruePct: number | null, chargeIncome: number, incomeCollected: number, netTrue: number, netAccruedTrue: number, trashedCollected: number, remaining: number, expenses: number, paidExpenses: number, net: number, netAccrued: number, untrackedExpenses: number, untrackedExpenseAmount: number, bookingsCount: number, rentRefunded: number }
  foreignTotals: types.ForeignCurrencyTotals[]
}

const localDateParts = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d)
  const p: Record<string, number> = {}
  for (const part of parts) {
    if (part.type !== 'literal') {
      p[part.type] = Number(part.value)
    }
  }
  return { year: p.year, month: p.month, day: p.day }
}
const pad2 = (n: number) => String(n).padStart(2, '0')
const localDateKey = (d: Date) => {
  const { year, month, day } = localDateParts(d)
  return `${year}-${pad2(month)}-${pad2(day)}`
}
const bucketKeyFor = (d: Date, groupBy: GroupBy): string => {
  if (groupBy === 'month') {
    const { year, month } = localDateParts(d)
    return `${year}-${pad2(month)}`
  }
  if (groupBy === 'week') {
    const { year, month, day } = localDateParts(d)
    const utc = Date.UTC(year, month - 1, day)
    const dow = new Date(utc).getUTCDay()
    const monday = new Date(utc - ((dow + 6) % 7) * 86400000)
    return `${monday.getUTCFullYear()}-${pad2(monday.getUTCMonth() + 1)}-${pad2(monday.getUTCDate())}`
  }
  return localDateKey(d)
}
const bucketRange = (key: string, groupBy: GroupBy): { start: Date, end: Date } | null => {
  if (groupBy === 'day' && DATE_ONLY.test(key)) {
    const start = casablancaDayStart(key)
    return { start, end: new Date(start.getTime() + 86400000) }
  }
  if (groupBy === 'week' && DATE_ONLY.test(key)) {
    const start = casablancaDayStart(key)
    return { start, end: new Date(start.getTime() + 7 * 86400000) }
  }
  if (groupBy === 'month' && /^\d{4}-\d{2}$/.test(key)) {
    const start = casablancaDayStart(`${key}-01`)
    const [y, m] = key.split('-').map(Number)
    const next = m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`
    return { start, end: casablancaDayStart(`${next}-01`) }
  }
  return null
}

// GA-PAR-17 — channel scope (dictionary v2026-11-11.2): the payment
// `method` values that belong to each scope. `other` (and a missing
// method) belong to NEITHER scope by design.
type ReportScope = 'all' | 'cash' | 'bank'
const SCOPES: ReportScope[] = ['all', 'cash', 'bank']
const SCOPE_METHODS: Record<Exclude<ReportScope, 'all'>, types.RentalPaymentMethod[]> = {
  cash: [types.RentalPaymentMethod.Cash],
  bank: [types.RentalPaymentMethod.BankTransfer, types.RentalPaymentMethod.Card, types.RentalPaymentMethod.Cheque],
}

const computePeriod = async (supplier: mongoose.Types.ObjectId, from: Date, to: Date, carId?: string, scope: ReportScope = 'all', excludeLiveHolds = false): Promise<PeriodData> => {
  const carObjectId = carId ? new mongoose.Types.ObjectId(carId) : undefined
  const bookings = await Booking.find({
    supplier,
    from: { $lt: to },
    to: { $gt: from },
    status: { $nin: [types.BookingStatus.Void, types.BookingStatus.Cancelled] },
    // R10-B-02 — dictionary v2026-12-02.2: the old `expireAt: null`
    // filter excluded live pay-later holds from the builder while
    // the summary counted them, so the two Net figures disagreed
    // whenever a hold was live. Only Void placeholders are
    // excluded now (notTemporaryBookingFilter); a hold reserves
    // the car and counts like any live booking.
    // R2-B18 split (v2026-12-02.3): the dashboard excludes live
    // pay-later holds (the old `expireAt: null` filter); the builder
    // and summary include them (B-02). Only the dashboard passes
    // excludeLiveHolds=true.
    ...(excludeLiveHolds ? { expireAt: null } : notTemporaryBookingFilter()),
    // GA-PAR-22 + OpFix25 A: trashed bookings leave contractAmount /
    // contracts / occupancy AND headline collected; their posted
    // rent is the separate trashedCollected reconciliation figure.
    deletedAt: null,
    ...(carObjectId ? { car: carObjectId } : {}),
  }).select('_id car from to price financialSnapshot reference').lean()

  const bookingIds = bookings.map((b) => b._id)
  // OpFix25 A: headline `collected` is live bookings only, the same
  // universe as contractAmount / contracts / occupancy. Trashed
  // bookings in the window are matched separately, only to report
  // trashedCollected — never folded into collected/net/remaining.
  const trashedBookingIds = (await Booking.find({
    supplier,
    from: { $lt: to },
    to: { $gt: from },
    status: { $nin: [types.BookingStatus.Void, types.BookingStatus.Cancelled] },
    deletedAt: { $ne: null },
    ...(carObjectId ? { car: carObjectId } : {}),
  }).select('_id').lean()).map((b) => b._id)
  const [paymentRows, trashedPaymentRows, chargeRows, expenseRows, refundRows] = await Promise.all([
    bookingIds.length > 0 ? RentalPayment.aggregate([
      { $match: { booking: { $in: bookingIds }, $or: postedStatusOr, ...(scope !== 'all' ? { method: { $in: SCOPE_METHODS[scope] } } : {}) } },
      { $group: { _id: { booking: '$booking', purpose: { $ifNull: ['$purpose', types.RentalPaymentPurpose.Rent] }, currency: '$currency', source: '$source', direction: '$direction' }, total: { $sum: { $cond: [{ $eq: ['$direction', types.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } } } },
    ]) : [],
    trashedBookingIds.length > 0 ? RentalPayment.aggregate([
      { $match: { booking: { $in: trashedBookingIds }, currency: env.BASE_CURRENCY.toUpperCase(), purpose: { $in: [types.RentalPaymentPurpose.Rent, null] }, $or: postedStatusOr, ...(scope !== 'all' ? { method: { $in: SCOPE_METHODS[scope] } } : {}) } },
      { $group: { _id: null, total: { $sum: { $cond: [{ $eq: ['$direction', types.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } } } },
    ]) : [],
    bookingIds.length > 0 ? ContractCharge.aggregate([
      { $match: { booking: { $in: bookingIds }, status: types.ApprovalDecision.Approved } },
      { $group: { _id: { booking: '$booking', currency: '$currency' }, total: { $sum: '$amount' } } },
    ]) : [],
    MaintenanceExpense.find({
      supplier,
      date: { $gte: from, $lte: to },
      ...(carObjectId ? { car: carObjectId } : {}),
    }).select('_id car date amount paidAmount').lean(),
    // R10-NEW-04 — posted Debit rent for the live payment universe,
    // positive, so the UI can explain a collected figure reduced by
    // refunds. (OpFix25 A: trashed refunds leave with trashed rent.)
    bookingIds.length > 0 ? RentalPayment.aggregate([
      { $match: { booking: { $in: bookingIds }, currency: env.BASE_CURRENCY.toUpperCase(), direction: types.RentalPaymentDirection.Debit, purpose: { $in: [types.RentalPaymentPurpose.Rent, null] }, $or: postedStatusOr, ...(scope !== 'all' ? { method: { $in: SCOPE_METHODS[scope] } } : {}) } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]) : [],
  ])

  const rentByBooking = new Map<string, number>()
  const chargeByBooking = new Map<string, number>()
  const incomeByBooking = new Map<string, number>()
  const chargeIncomeByBooking = new Map<string, number>()
  const bookingCurrency = new Map(bookings.map((b) => [b._id.toString(), (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()]))
  for (const row of paymentRows as Array<{ _id: { booking: mongoose.Types.ObjectId, purpose: string, currency?: string, source?: string, direction?: string }, total: number }>) {
    const key = row._id.booking.toString()
    // R3 B5 — a leg in another currency never sums into this booking.
    if (row._id.currency && row._id.currency.toUpperCase() !== bookingCurrency.get(key)) continue
    const total = Number(row.total || 0)
    const isAdjustment = row._id.source === types.RentalPaymentSource.Adjustment
    const isDebit = row._id.direction === types.RentalPaymentDirection.Debit
    if (row._id.purpose === types.RentalPaymentPurpose.Rent) {
      rentByBooking.set(key, Number(rentByBooking.get(key) || 0) + total)
      // Income = new money only (mirror summary): Adjustment rent
      // credits settle the contract but were counted when collected.
      if (!isAdjustment || isDebit) incomeByBooking.set(key, Number(incomeByBooking.get(key) || 0) + total)
    } else if (row._id.purpose === types.RentalPaymentPurpose.Charge
      || row._id.purpose === types.RentalPaymentPurpose.ChargeCash) {
      chargeByBooking.set(key, Number(chargeByBooking.get(key) || 0) + total)
      if (!isAdjustment || (isDebit && row._id.purpose === types.RentalPaymentPurpose.ChargeCash)) {
        chargeIncomeByBooking.set(key, Number(chargeIncomeByBooking.get(key) || 0) + total)
        incomeByBooking.set(key, Number(incomeByBooking.get(key) || 0) + total)
      }
    }
  }
  const chargesByBooking = new Map<string, Array<{ currency: string, total: number }>>()
  for (const row of chargeRows as Array<{ _id: { booking: mongoose.Types.ObjectId, currency: string }, total: number }>) {
    const key = row._id.booking.toString()
    const list = chargesByBooking.get(key) || []
    list.push({ currency: row._id.currency, total: Number(row.total || 0) })
    chargesByBooking.set(key, list)
  }

  const periodDays = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 86400000))
  const figures: BookingFigure[] = bookings.map((b) => {
    const currency = (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const rentalTotal = Number(b.financialSnapshot?.rentalTotal || b.price || 0)
    const approvedCharges = (chargesByBooking.get(b._id.toString()) || [])
      .filter((row) => row.currency === currency)
      .reduce((sum, row) => sum + row.total, 0)
    const contractAmount = round(rentalTotal + approvedCharges)
    const collected = round(rentByBooking.get(b._id.toString()) || 0)
    const chargeCredits = round(chargeByBooking.get(b._id.toString()) || 0)
    const chargeIncome = round(chargeIncomeByBooking.get(b._id.toString()) || 0)
    const incomeCollected = round(incomeByBooking.get(b._id.toString()) || 0)
    // R2-B17 — minus posted Charge credits, exactly as
    // collectionsSummary (and contractReceivable) do. computePeriod's
    // contractAmount carries no VAT (dictionary: "No VAT in
    // contractAmount"), so the credit subtracts from the HT base.
    // (R7-08: the collections summary is now VAT-inclusive — it no
    // longer shares this HT base; the two agree only where no VAT
    // applies.)
    const remaining = round(Math.max(0, contractAmount - collected - chargeCredits))
    const intersectDays = Math.max(0, Math.ceil((Math.min(to.getTime(), new Date(b.to).getTime()) - Math.max(from.getTime(), new Date(b.from).getTime())) / 86400000))
    return {
      id: b._id.toString(),
      reference: b.reference,
      carId: b.car.toString(),
      from: new Date(b.from),
      to: new Date(b.to),
      contractAmount,
      collected,
      collectedCharges: chargeCredits,
      collectedTrue: round(collected + chargeCredits),
      chargeIncome,
      incomeCollected,
      currency,
      remaining,
      intersectDays,
    }
  })
  const expenses: ExpenseFigure[] = expenseRows.map((e) => ({
    id: e._id.toString(),
    // GA-PAR-16 minimal fix (flagged): e.car.toString() crashed the
    // builder on a general (car-less) expense (null car). A car-less
    // expense now maps to carId null instead of throwing.
    carId: e.car ? e.car.toString() : null,
    date: new Date(e.date),
    amount: round(Number(e.amount || 0)),
    // F7 / W3 R-7 — the paid leg of the cash-basis net.
    paidAmount: e.paidAmount === undefined || e.paidAmount === null ? null : round(Number(e.paidAmount)),
  }))
  // OpFix25 A: trashed rent is reconciliation only. collected,
  // remaining and net now share the live universe, so collected can
  // no longer exceed contractAmount because of trashed bookings.
  const trashedCollected = round(Number((trashedPaymentRows as Array<{ total: number }>)[0]?.total || 0))
  const baseFigures = figures.filter((b) => b.currency === env.BASE_CURRENCY.toUpperCase())
  const foreignMap = new Map<string, types.ForeignCurrencyTotals>()
  for (const b of figures) {
    if (b.currency === env.BASE_CURRENCY.toUpperCase()) continue
    const g = foreignMap.get(b.currency) || { currency: b.currency, contractAmount: 0, collected: 0, collectedCharges: 0, collectedTrue: 0, remaining: 0, bookingsCount: 0 }
    g.contractAmount = round(g.contractAmount + b.contractAmount)
    g.collected = round(g.collected + b.collected)
    g.collectedCharges = round(g.collectedCharges + b.collectedCharges)
    g.collectedTrue = round(g.collectedTrue + b.collectedTrue)
    g.remaining = round(g.remaining + b.remaining)
    g.bookingsCount += 1
    foreignMap.set(b.currency, g)
  }
  const collectedTotal = round(baseFigures.reduce((s, b) => s + b.collected, 0))
  const collectedChargesTotal = round(baseFigures.reduce((s, b) => s + b.collectedCharges, 0))
  const collectedTrueTotal = round(collectedTotal + collectedChargesTotal)
  const chargeIncomeTotal = round(baseFigures.reduce((s, b) => s + b.chargeIncome, 0))
  const incomeCollectedTotal = round(baseFigures.reduce((s, b) => s + b.incomeCollected, 0))
  const contractTotal = round(baseFigures.reduce((s, b) => s + b.contractAmount, 0))
  const rentRefunded = round(Number((refundRows as Array<{ total: number }>)[0]?.total || 0))
  const expenseTotal = round(expenses.reduce((s, e) => s + e.amount, 0))
  const paidExpenseTotal = round(expenses.reduce((s, e) => s + (e.paidAmount ?? 0), 0))
  const untrackedExpenseRows = expenses.filter((e) => e.paidAmount === null)
  const totals = {
    contractAmount: contractTotal,
    collected: collectedTotal,
    collectedCharges: collectedChargesTotal,
    collectedTrue: collectedTrueTotal,
    collectionRateTruePct: contractTotal === 0 ? null : round((collectedTrueTotal / contractTotal) * 100),
    chargeIncome: chargeIncomeTotal,
    incomeCollected: incomeCollectedTotal,
    netTrue: round(incomeCollectedTotal - paidExpenseTotal),
    netAccruedTrue: round(incomeCollectedTotal - expenseTotal),
    trashedCollected,
    rentRefunded,
    remaining: round(baseFigures.reduce((s, b) => s + b.remaining, 0)),
    expenses: expenseTotal,
    paidExpenses: paidExpenseTotal,
    // F7 / W3 R-7 — net on ONE basis, the ledger's cash basis
    // (collected − paidExpenses); the accrual figure survives as
    // netAccrued (collected − full expenses).
    net: round(collectedTotal - paidExpenseTotal),
    netAccrued: round(collectedTotal - expenseTotal),
    untrackedExpenses: untrackedExpenseRows.length,
    untrackedExpenseAmount: round(untrackedExpenseRows.reduce((s, e) => s + e.amount, 0)),
    bookingsCount: figures.length,
  }
  return { bookings: figures, expenses, periodDays, totals, foreignTotals: [...foreignMap.values()] }
}

interface BuilderRow {
  key: string
  carId?: string
  // OpFix25 A: human label for a car row, trashed/deleted included —
  // the UI must never fall back to the raw car id.
  carName?: string
  carTrashed?: boolean
  contractAmount: number
  collected: number
  collectedCharges: number
  collectedTrue: number
  remaining: number
  expenses: number
  // F7 / W3 R-7 — Σ paidAmount for the row; net is cash-basis.
  paidExpenses: number
  net: number
  netAccrued: number
  bookingsCount: number
  occupancyPct?: number
}

const buildRows = (data: PeriodData, from: Date, to: Date, groupBy: GroupBy, carScoped: boolean): BuilderRow[] => {
  const rows = new Map<string, BuilderRow & { days: number, bucketDays: number }>()
  const bucketDaysFor = (key: string): number => {
    if (groupBy === 'car') {
      return data.periodDays
    }
    const range = bucketRange(key, groupBy)
    if (!range) {
      return data.periodDays
    }
    const start = Math.max(range.start.getTime(), from.getTime())
    const end = Math.min(range.end.getTime(), to.getTime() + 1)
    return Math.max(1, Math.ceil((end - start) / 86400000))
  }
  const ensure = (key: string, rowCarId?: string) => {
    let row = rows.get(key)
    if (!row) {
      row = {
        key,
        ...(rowCarId ? { carId: rowCarId } : {}),
        contractAmount: 0, collected: 0, collectedCharges: 0, collectedTrue: 0, remaining: 0, expenses: 0, paidExpenses: 0, net: 0, netAccrued: 0, bookingsCount: 0, days: 0, bucketDays: bucketDaysFor(key),
      }
      rows.set(key, row)
    }
    return row
  }
  for (const b of data.bookings) {
    // R3 B5 — rows are base-currency money; foreign bookings are in
    // foreignTotals, never folded into a row 1:1. Occupancy days of a
    // foreign booking still count (days are not money) via a zero row.
    const key = groupBy === 'car' ? b.carId : bucketKeyFor(new Date(Math.max(from.getTime(), b.from.getTime())), groupBy)
    const row = ensure(key, groupBy === 'car' ? b.carId : (carScoped ? b.carId : undefined))
    if (b.currency === env.BASE_CURRENCY.toUpperCase()) {
      row.contractAmount = round(row.contractAmount + b.contractAmount)
      row.collected = round(row.collected + b.collected)
      row.collectedCharges = round(row.collectedCharges + b.collectedCharges)
      row.collectedTrue = round(row.collectedTrue + b.collectedTrue)
      row.remaining = round(row.remaining + b.remaining)
    }
    row.bookingsCount += 1
    if (groupBy === 'car') {
      row.days += b.intersectDays
    } else {
      const range = bucketRange(key, groupBy)
      if (range) {
        const start = Math.max(range.start.getTime(), from.getTime(), b.from.getTime())
        const end = Math.min(range.end.getTime(), to.getTime() + 1, b.to.getTime())
        row.days += Math.max(0, Math.ceil((end - start) / 86400000))
      }
    }
  }
  for (const e of data.expenses) {
    // GA-PAR-16 minimal fix (flagged): a general (car-less) expense is
    // NOT attributed to any car bucket under groupBy=car — it remains
    // in the period totals (computed separately in computePeriod) and
    // in its date bucket under day/week/month grouping.
    if (groupBy === 'car' && !e.carId) {
      continue
    }
    const key = groupBy === 'car' ? (e.carId as string) : bucketKeyFor(e.date, groupBy)
    const row = ensure(key, groupBy === 'car' ? (e.carId as string) : (carScoped && e.carId ? e.carId : undefined))
    row.expenses = round(row.expenses + e.amount)
    // F7 / W3 R-7 — the paid leg travels with the accrued leg.
    row.paidExpenses = round(row.paidExpenses + (e.paidAmount ?? 0))
  }
  return [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)).map((row) => {
    const { days, bucketDays, ...rest } = row
    return {
      ...rest,
      // F7 / W3 R-7 — net is cash-basis; netAccrued keeps the old figure.
      net: round(rest.collected - rest.paidExpenses),
      netAccrued: round(rest.collected - rest.expenses),
      ...((groupBy === 'car' || carScoped) ? { occupancyPct: round((Math.min(days, bucketDays) / bucketDays) * 100) } : {}),
    }
  })
}

const parseBuilderParams = (req: Request) => {
  const { from, to } = resolveRange(req.query)
  const groupByRaw = typeof req.query.groupBy === 'string' ? req.query.groupBy : 'car'
  if (!GROUP_BYS.includes(groupByRaw as GroupBy)) {
    throw new Error('Invalid groupBy')
  }
  const groupBy = groupByRaw as GroupBy
  let carId: string | undefined
  if (typeof req.query.carId === 'string' && req.query.carId) {
    if (!mongoose.isValidObjectId(req.query.carId)) {
      throw new Error('Invalid carId')
    }
    carId = req.query.carId
  }
  const compare = req.query.compare === 'true' || req.query.compare === '1'
  const scopeRaw = typeof req.query.scope === 'string' && req.query.scope ? req.query.scope : 'all'
  if (!SCOPES.includes(scopeRaw as ReportScope)) {
    throw new Error('Invalid scope')
  }
  return { from, to, groupBy, carId, compare, scope: scopeRaw as ReportScope }
}

const runBuilder = async (req: Request) => {
  const supplier = supplierFor(req)
  if (!supplier) {
    return null
  }
  const { from, to, groupBy, carId, compare, scope } = parseBuilderParams(req)
  if (carId) {
    const car = await Car.findOne({ _id: carId, supplier }).select('_id').lean()
    if (!car) {
      throw new Error('Car not in agency')
    }
  }
  const data = await computePeriod(supplier, from, to, carId, scope)
  const rows = buildRows(data, from, to, groupBy, !!carId)
  // OpFix25 A gap 1: a row for a trashed/deleted car carries its
  // name (marked trashed) or "Deleted car" — never the raw id the
  // operator saw (6b2708...). Lookup includes trashed cars.
  const rowCarIds = [...new Set(rows.map((row) => row.carId).filter(Boolean))] as string[]
  if (rowCarIds.length > 0) {
    const rowCars = await Car.find({ _id: { $in: rowCarIds }, supplier }).select('_id name licensePlate deletedAt').lean()
    const carById = new Map(rowCars.map((car) => [car._id.toString(), car]))
    for (const row of rows) {
      if (row.carId) {
        const car = carById.get(row.carId)
        row.carName = reportCarLabel(car)
        row.carTrashed = !!car?.deletedAt || !car
      }
    }
  }
  const totals: Record<string, number | null> = { ...data.totals }
  if (carId) {
    const days = data.bookings.reduce((s, b) => s + b.intersectDays, 0)
    totals.occupancyPct = round((days / data.periodDays) * 100)
  }
  let comparison: Record<string, unknown> | undefined
  if (compare) {
    const length = to.getTime() - from.getTime()
    const prevTo = from
    const prevFrom = new Date(from.getTime() - length)
    const prev = await computePeriod(supplier, prevFrom, prevTo, carId, scope)
    // F7 / W3 R-7 — the comparison covers the new cash-basis figures too.
    const metrics = ['contractAmount', 'collected', 'collectedCharges', 'collectedTrue', 'chargeIncome', 'incomeCollected', 'netTrue', 'netAccruedTrue', 'trashedCollected', 'rentRefunded', 'remaining', 'expenses', 'paidExpenses', 'net', 'netAccrued', 'bookingsCount'] as const
    const deltas: Record<string, { current: number, previous: number, delta: number, deltaPct: number | null }> = {}
    for (const metric of metrics) {
      const current = Number(totals[metric] || 0)
      const previous = Number(prev.totals[metric] || 0)
      deltas[metric] = {
        current,
        previous,
        delta: round(current - previous),
        deltaPct: previous === 0 ? null : round(((current - previous) / previous) * 100),
      }
    }
    comparison = { previousFrom: prevFrom, previousTo: prevTo, previousTotals: prev.totals, deltas }
  }
  return {
    metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
    currency: env.BASE_CURRENCY.toUpperCase(),
    timezone: env.TIMEZONE,
    from,
    to,
    groupBy,
    scope,
    ...(carId ? { carId } : {}),
    rows,
    totals,
    foreignTotals: data.foreignTotals,
    ...(comparison ? { comparison } : {}),
  }
}

export const builder = async (req: Request, res: Response) => {
  try {
    const result = await runBuilder(req)
    if (!result) {
      res.status(400).send('Agency filter required')
      return
    }
    res.json(result)
  } catch (err) {
    if (err instanceof Error && err.message === 'Car not in agency') {
      res.status(404).send('Car not found')
      return
    }
    logger.error('[reports.builder]', err)
    res.status(400).send('Invalid report request')
  }
}

export const builderCsv = async (req: Request, res: Response) => {
  try {
    const result = await runBuilder(req)
    if (!result) {
      res.status(400).send('Agency filter required')
      return
    }
    const rows: Array<Record<string, unknown>> = result.rows.map((row) => ({
      key: row.key,
      carId: row.carId || '',
      carName: row.carName || '',
      // OpFix27 D: the JSON row carries carTrashed; the CSV dropped
      // it, so a trashed car's money read as live in the export.
      carTrashed: row.carTrashed ? 'true' : 'false',
      contractAmount: row.contractAmount,
      collected: row.collected,
      collectedCharges: row.collectedCharges,
      collectedTrue: row.collectedTrue,
      rentRefunded: '',
      remaining: row.remaining,
      expenses: row.expenses,
      paidExpenses: row.paidExpenses,
      net: row.net,
      netAccrued: row.netAccrued,
      bookingsCount: row.bookingsCount,
      occupancyPct: row.occupancyPct ?? '',
      scope: result.scope,
      currency: result.currency,
      timezone: result.timezone,
      from: result.from.toISOString(),
      to: result.to.toISOString(),
      metricDictionaryVersion: result.metricDictionaryVersion,
    }))
    rows.push({
      key: 'TOTAL',
      carId: result.carId || '',
      carName: '',
      carTrashed: 'false',
      contractAmount: result.totals.contractAmount,
      collected: result.totals.collected,
      collectedCharges: result.totals.collectedCharges ?? '',
      collectedTrue: result.totals.collectedTrue ?? '',
      rentRefunded: result.totals.rentRefunded,
      remaining: result.totals.remaining,
      expenses: result.totals.expenses,
      paidExpenses: result.totals.paidExpenses,
      net: result.totals.net,
      netAccrued: result.totals.netAccrued,
      bookingsCount: result.totals.bookingsCount,
      occupancyPct: result.totals.occupancyPct ?? '',
      scope: result.scope,
      currency: result.currency,
      timezone: result.timezone,
      from: result.from.toISOString(),
      to: result.to.toISOString(),
      metricDictionaryVersion: result.metricDictionaryVersion,
    })
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="gestion-auto-report-builder.csv"').send(makeCsv(rows))
  } catch (err) {
    if (err instanceof Error && err.message === 'Car not in agency') {
      res.status(404).send('Car not found')
      return
    }
    logger.error('[reports.builderCsv]', err)
    res.status(400).send('Invalid report request')
  }
}

export const drilldown = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier) {
      res.status(400).send('Agency filter required')
      return
    }
    const { from, to, groupBy, carId, scope } = parseBuilderParams(req)
    const bucket = typeof req.query.bucket === 'string' ? req.query.bucket : ''
    // F7 / W3 R-5 — the drill-down inherits the builder's scope: the
    // period figures AND the payment list are computed under it, so a
    // cash-scoped drill-down never shows bank payments.
    const data = await computePeriod(supplier, from, to, carId, scope)
    let bookings = data.bookings
    let expenses = data.expenses
    if (bucket) {
      if (groupBy === 'car') {
        bookings = bookings.filter((b) => b.carId === bucket)
        expenses = expenses.filter((e) => e.carId === bucket)
      } else {
        bookings = bookings.filter((b) => bucketKeyFor(new Date(Math.max(from.getTime(), b.from.getTime())), groupBy) === bucket)
        expenses = expenses.filter((e) => bucketKeyFor(e.date, groupBy) === bucket)
      }
    }
    const bookingIds = bookings.map((b) => new mongoose.Types.ObjectId(b.id))
    const payments = bookingIds.length > 0 ? await RentalPayment.find({
      booking: { $in: bookingIds },
      $or: postedStatusOr,
      ...(scope !== 'all' ? { method: { $in: SCOPE_METHODS[scope] } } : {}),
    }).select('_id booking date amount direction purpose method currency').sort({ date: 1 }).limit(DRILLDOWN_LIMIT + 1).lean() as Array<Pick<env.RentalPayment, '_id' | 'booking' | 'date' | 'amount' | 'direction' | 'purpose' | 'method' | 'currency'>> : []
    const rentPayments = payments.filter((p) => !p.purpose || p.purpose === types.RentalPaymentPurpose.Rent)
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      currency: env.BASE_CURRENCY.toUpperCase(),
      timezone: env.TIMEZONE,
      from,
      to,
      groupBy,
      ...(carId ? { carId } : {}),
      ...(bucket ? { bucket } : {}),
      scope,
      limit: DRILLDOWN_LIMIT,
      bookings: bookings.slice(0, DRILLDOWN_LIMIT).map((b) => ({
        id: b.id, reference: b.reference || null, carId: b.carId, from: b.from, to: b.to, contractAmount: b.contractAmount, collected: b.collected, collectedCharges: b.collectedCharges, collectedTrue: b.collectedTrue, currency: b.currency, remaining: b.remaining,
      })),
      payments: rentPayments.slice(0, DRILLDOWN_LIMIT).map((p) => ({
        id: p._id.toString(),
        bookingId: p.booking.toString(),
        date: p.date,
        amount: round((p.direction === types.RentalPaymentDirection.Debit ? -1 : 1) * Number(p.amount || 0)),
        currency: p.currency || env.BASE_CURRENCY.toUpperCase(),
        purpose: p.purpose || types.RentalPaymentPurpose.Rent,
      })),
      expenses: expenses.slice(0, DRILLDOWN_LIMIT).map((e) => ({
        id: e.id, carId: e.carId, date: e.date, amount: e.amount,
      })),
      truncated: {
        bookings: bookings.length > DRILLDOWN_LIMIT,
        payments: rentPayments.length > DRILLDOWN_LIMIT,
        expenses: expenses.length > DRILLDOWN_LIMIT,
      },
    })
  } catch (err) {
    logger.error('[reports.drilldown]', err)
    res.status(400).send('Invalid report request')
  }
}

// F8 / W5 D3 (+ D4) — server-side fleet counts for the dashboard
// summary: total live cars, cars available right now, cars on rent.
// "Available" is NOT the flag alone: a car is available only when its
// `available` flag is true, its operational status is in service, AND
// no live, non-Completed booking overlaps `now` (the same active-
// booking set the dashboard's Active list uses). Counts are exact at
// any scale — no 1,000-row fetch cap.
const fleetCounts = async (supplier: mongoose.Types.ObjectId | null, now: Date) => {
  const carFilter: Record<string, unknown> = { deletedAt: null }
  const bookingFilter: Record<string, unknown> = {
    status: { $nin: [types.BookingStatus.Void, types.BookingStatus.Cancelled] },
    lifecycle: { $ne: types.ContractLifecycle.Completed },
    from: { $lte: now },
    to: { $gte: now },
    deletedAt: null,
  }
  if (supplier) {
    carFilter.supplier = supplier
    bookingFilter.supplier = supplier
  }
  const [cars, bookings, lateBookings] = await Promise.all([
    Car.find(carFilter).select('_id available operationalStatus').lean(),
    Booking.find(bookingFilter).select('car').lean(),
    // R10-C01 — late-return leg: an Active booking past `to` keeps
    // the car on rent even though its window no longer covers
    // `now`. Same predicate as public search, so the two surfaces
    // cannot disagree.
    Booking.find({ ...lateReturnBookingFilter(now), ...(supplier ? { supplier } : {}) }).select('_id car').lean(),
  ])
  // R10-C01 — the literal "no return inspection" leg: a Return
  // inspection moves the lifecycle to ReturnReview, so a late
  // booking carrying one is already excluded by the lifecycle
  // filter above; this guards the inconsistent-data case.
  const returnedBookingIds = new Set((await ContractInspection.find({
    booking: { $in: lateBookings.map((b) => b._id) },
    type: types.InspectionType.Return,
  }).select('booking').lean()).map((i) => String(i.booking)))
  const onRentIds = new Set([
    ...bookings.map((b) => String(b.car)),
    ...lateBookings.filter((b) => !returnedBookingIds.has(String(b._id))).map((b) => String(b.car)),
  ])
  let available = 0
  let onRent = 0
  for (const car of cars) {
    const rented = onRentIds.has(String(car._id))
    if (rented) {
      onRent += 1
    } else if (car.available
      && car.operationalStatus !== types.CarOperationalStatus.Maintenance
      && car.operationalStatus !== types.CarOperationalStatus.Stopped) {
      available += 1
    }
  }
  return { total: cars.length, available, onRent }
}

// F8 / W5 D4 — server-side expiring documents for the dashboard
// summary: the same rule the documents widget renders (PAR-08 fields
// win per car; a car with no document fields falls back to its open
// maintenance schedules). R5 (29 Dec 2026, gap-hunt #8): the summary
// now also carries the soonest 10 rows, so the dashboard drops the
// full cars+schedules list fetches; `count` stays the exact total.
const documentsBlock = async (supplier: mongoose.Types.ObjectId | null, now: Date) => {
  const horizon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30, 23, 59, 59, 999)
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const carFilter: Record<string, unknown> = { deletedAt: null }
  const scheduleFilter: Record<string, unknown> = {
    status: { $ne: types.MaintenanceScheduleStatus.Completed },
  }
  if (supplier) {
    carFilter.supplier = supplier
    scheduleFilter.supplier = supplier
  }
  const [cars, schedules] = await Promise.all([
    Car.find(carFilter)
      .select('_id name licensePlate insuranceExpiryDate technicalInspectionExpiryDate vignetteExpiryDate')
      .lean(),
    MaintenanceSchedule.find(scheduleFilter)
      .select('car nextDueDate title')
      .populate({ path: 'car', select: 'name licensePlate' })
      .lean(),
  ])
  const hasDocFields = (car: { insuranceExpiryDate?: Date | string | null, technicalInspectionExpiryDate?: Date | string | null, vignetteExpiryDate?: Date | string | null }) => !!(
    car.insuranceExpiryDate || car.technicalInspectionExpiryDate || car.vignetteExpiryDate
  )
  const labelOf = (car: { name?: string, licensePlate?: string }) => (
    car.licensePlate ? `${car.name || ''} · ${car.licensePlate}` : (car.name || '')
  )
  const rows: types.DashboardDocumentRow[] = []
  const fieldCarIds = new Set<string>()
  const carById = new Map<string, (typeof cars)[number]>()
  for (const car of cars) {
    carById.set(String(car._id), car)
    if (!hasDocFields(car)) {
      continue
    }
    fieldCarIds.add(String(car._id))
    const fields: Array<[types.DashboardDocumentRow['kind'], Date | string | null | undefined]> = [
      ['insurance', car.insuranceExpiryDate],
      ['inspection', car.technicalInspectionExpiryDate],
      ['vignette', car.vignetteExpiryDate],
    ]
    for (const [kind, value] of fields) {
      if (value && new Date(value).getTime() <= horizon.getTime()) {
        rows.push({
          key: `${car._id}-${kind}`,
          carLabel: labelOf(car),
          kind,
          date: new Date(value).toISOString(),
          expired: new Date(value).getTime() < todayStart.getTime(),
        })
      }
    }
  }
  let usesSchedules = false
  for (const schedule of schedules) {
    const scheduleCar = schedule.car as unknown as { _id?: mongoose.Types.ObjectId, name?: string, licensePlate?: string } | mongoose.Types.ObjectId | null
    const carId = scheduleCar && typeof scheduleCar === 'object' && '_id' in scheduleCar
      ? String(scheduleCar._id)
      : String(scheduleCar || '')
    // Cars with PAR-08 fields are field-sourced only. A schedule whose
    // car is outside the fetched fleet is treated as field-less.
    if (fieldCarIds.has(carId)) {
      continue
    }
    if (!schedule.nextDueDate || new Date(schedule.nextDueDate).getTime() > horizon.getTime()) {
      continue
    }
    const fleetCar = carById.get(carId)
    rows.push({
      key: `schedule-${schedule._id}`,
      carLabel: fleetCar ? labelOf(fleetCar)
        : (scheduleCar && typeof scheduleCar === 'object' && 'name' in scheduleCar ? labelOf(scheduleCar) : ''),
      kind: 'schedule',
      scheduleTitle: schedule.title,
      date: new Date(schedule.nextDueDate).toISOString(),
      expired: new Date(schedule.nextDueDate).getTime() < todayStart.getTime(),
    })
    usesSchedules = true
  }
  rows.sort((a, b) => Number(b.expired) - Number(a.expired)
    || new Date(a.date).getTime() - new Date(b.date).getTime())
  return { count: rows.length, rows: rows.slice(0, 10), usesSchedules }
}

// R5 dashboard scale (29 Dec 2026, gap-hunt #8) — credit-due card
// from the server aggregate: every financed car is scanned
// server-side (no 1,000-car client page), the schedule math is the
// shared bookcars-helper financingSchedule the client used, and the
// recorded-paid leg is the same getFinancingPaidByCar getCars
// attaches. Arrears stay arrears; total = arrears + next 30 days.
const creditBlock = async (supplier: mongoose.Types.ObjectId | null, now: Date) => {
  const filter: Record<string, unknown> = {
    deletedAt: null,
    'financing.type': { $exists: true, $ne: types.CarFinancingType.Cash },
  }
  if (supplier) {
    filter.supplier = supplier
  }
  const cars = await Car.find(filter).select('_id name licensePlate financing').lean()
  const paidByCar = await getFinancingPaidByCar(cars.map((car) => car._id))
  const horizon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30, 23, 59, 59, 999)
  const due: types.DashboardCreditRow[] = []
  for (const car of cars) {
    const schedule = bookcarsHelper.financingSchedule(
      car.financing as types.CarFinancing | undefined,
      now,
      paidByCar.get(String(car._id)) ?? 0,
    )
    if (!schedule.nextDueDate || schedule.nextDueDate.getTime() > horizon.getTime()) {
      continue
    }
    due.push({
      carId: String(car._id),
      carLabel: car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name,
      lender: car.financing?.lender,
      nextDueDate: schedule.nextDueDate.toISOString(),
      instalmentAmount: car.financing?.instalmentAmount,
      remainingAmount: schedule.remainingAmount ?? car.financing?.remainingAmount,
      overdueAmount: schedule.overdueAmount || 0,
      overdueDays: schedule.overdueDays || 0,
      amountDueWithin30Days: schedule.amountDueWithin30Days || 0,
    })
  }
  due.sort((a, b) => new Date(a.nextDueDate).getTime() - new Date(b.nextDueDate).getTime())
  return {
    exists: cars.length > 0,
    due,
    total: round(due.reduce((sum, row) => sum + row.amountDueWithin30Days, 0)),
  }
}

// R5 dashboard scale — treasury card from the server aggregate: open
// session expected balances (stored expected, else opening +
// confirmed movement delta — the client's treasuryExpected rule),
// last closed per account and closed-today totals. The full session
// list and per-session movement lists no longer cross the wire.
const cashBlock = async (supplier: mongoose.Types.ObjectId | null, now: Date) => {
  const scope: Record<string, unknown> = supplier ? { supplier } : {}
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)
  const accounts = [types.CashAccountType.Cash, types.CashAccountType.Bank]
  const [openSessions, closedTodayRows, ...lastClosedRows] = await Promise.all([
    CashSession.find({ ...scope, status: types.CashSessionStatus.Open })
      .select('_id account openingBalance expectedClosingBalance')
      .lean(),
    CashSession.aggregate<{ _id: string, total: number, count: number }>([
      {
        $match: {
          ...scope,
          status: types.CashSessionStatus.Closed,
          closedAt: { $gte: todayStart, $lte: todayEnd },
        },
      },
      {
        $group: {
          _id: '$account',
          total: { $sum: { $ifNull: ['$countedClosingBalance', { $ifNull: ['$expectedClosingBalance', 0] }] } },
          count: { $sum: 1 },
        },
      },
    ]),
    ...accounts.map((account) => CashSession.findOne({
      ...scope, account, status: types.CashSessionStatus.Closed,
    }).sort({ closedAt: -1, openedAt: -1 })
      .select('closedAt openedAt countedClosingBalance expectedClosingBalance')
      .lean()),
  ])
  // Movement delta only for open sessions without a stored expected.
  const needDelta = openSessions.filter(
    (session) => session.expectedClosingBalance === undefined || session.expectedClosingBalance === null,
  )
  const deltaBySession = new Map<string, number>()
  if (needDelta.length > 0) {
    const movementRows = await CashMovement.aggregate<{ _id: mongoose.Types.ObjectId, total: number }>([
      {
        $match: {
          session: { $in: needDelta.map((session) => session._id) },
          $or: [{ status: 'confirmed' }, { status: { $exists: false } }, { status: null }],
        },
      },
      {
        $group: {
          _id: '$session',
          total: {
            $sum: {
              $cond: [
                { $eq: ['$direction', types.CashMovementDirection.In] },
                '$amount',
                { $multiply: ['$amount', -1] },
              ],
            },
          },
        },
      },
    ])
    for (const row of movementRows) {
      deltaBySession.set(String(row._id), Number(row.total || 0))
    }
  }
  const closedTodayByAccount = new Map(closedTodayRows.map((row) => [row._id, row]))
  const accountSummaries = accounts.map((account, index) => {
    const open = openSessions.filter((session) => session.account === account)
    const openExpected = open.length === 0
      ? null
      : round(open.reduce((sum, session) => sum + (
        session.expectedClosingBalance !== undefined && session.expectedClosingBalance !== null
          ? Number(session.expectedClosingBalance)
          : Number(session.openingBalance || 0) + (deltaBySession.get(String(session._id)) || 0)
      ), 0))
    const lastClosed = lastClosedRows[index]
    const closedToday = closedTodayByAccount.get(account)
    return {
      account,
      openExpected,
      ...(lastClosed ? {
        lastClosedAt: new Date(lastClosed.closedAt || lastClosed.openedAt).toISOString(),
        lastClosedAmount: Number(lastClosed.countedClosingBalance ?? lastClosed.expectedClosingBalance ?? 0),
      } : {}),
      closedTodayTotal: round(Number(closedToday?.total || 0)),
      closedTodayCount: Number(closedToday?.count || 0),
    }
  })
  const openValues = accountSummaries
    .map((row) => row.openExpected)
    .filter((value): value is number => value !== null)
  return {
    accounts: accountSummaries,
    openExpectedTotal: openValues.length > 0
      ? round(openValues.reduce((sum, value) => sum + value, 0))
      : null,
  }
}

// ---------------------------------------------------------------------
// R5 setup truth (29 Dec 2026, gap-hunt #10) — uncapped candidate
// scan for first-run setup progress. Ranking only: the client's pure
// computeSetupProgress decides done/todo from the returned rows, so
// the completeness rules live in exactly one place. A complete car
// scores the maximum, so it is always inside the returned top rows
// however large the fleet; the old 200-row client sample could read
// it as todo. Client identity numbers never leave the server.
// ---------------------------------------------------------------------

export const setupCandidates = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier) {
      res.status(400).send('Agency filter required')
      return
    }
    const now = new Date()
    const [cars, clientRows, clientTotal, locations, cashExists, completedExists] = await Promise.all([
      Car.find({ supplier, deletedAt: null })
        .select('name image images licensePlate dailyPrice deposit available insuranceType '
          + 'insurancePolicyNumber insuranceExpiryDate franchiseAmount '
          + 'technicalInspectionExpiryDate vignetteExpiryDate documents locations '
          + 'comingSoon fullyBooked operationalStatus')
        .lean(),
      // Presence flags only — CIN/passport/licence numbers stay here.
      User.aggregate<{ _id: mongoose.Types.ObjectId, hasId: number, hasLicence: number }>([
        { $match: { type: types.UserType.User, deletedAt: null } },
        {
          $project: {
            hasId: {
              $cond: [{
                $or: [
                  { $gt: [{ $strLenCP: { $ifNull: ['$cinNumber', ''] } }, 0] },
                  { $gt: [{ $strLenCP: { $ifNull: ['$passportNumber', ''] } }, 0] },
                ],
              }, 1, 0],
            },
            hasLicence: {
              $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$licenseNumber', ''] } }, 0] }, 1, 0],
            },
          },
        },
        { $sort: { hasId: -1, hasLicence: -1 } },
        { $limit: 5 },
      ]),
      User.countDocuments({ type: types.UserType.User, deletedAt: null }),
      Location.find({
        $or: [{ supplier }, { supplier: null }, { supplier: { $exists: false } }],
      }).populate({ path: 'values', select: 'language value' }).lean(),
      CashSession.exists({ supplier }),
      Booking.exists({
        supplier,
        lifecycle: types.ContractLifecycle.Completed,
        deletedAt: null,
      }),
    ])
    const locationRows = locations.map((location) => {
      const values = (Array.isArray(location.values) ? location.values : [])
        .map((value) => {
          const row = value as unknown as { language?: string, value?: string }
          return {
            language: typeof row?.language === 'string' ? row.language : null,
            value: typeof row?.value === 'string' ? row.value : null,
          }
        })
      const fr = values.find((value) => (value.language || '').toLowerCase().startsWith('fr'))
      return { name: fr?.value || values[0]?.value || null, values }
    })
    // Bilingual locations first so a complete one is never crowded out.
    locationRows.sort((a, b) => {
      const bilingual = (row: typeof a) => (
        row.values.some((v) => (v.language || '').toLowerCase().startsWith('fr') && v.value)
        && row.values.some((v) => (v.language || '').toLowerCase().startsWith('ar') && v.value)
          ? 1 : 0
      )
      return bilingual(b) - bilingual(a)
    })
    res.json({
      cars: rankSetupCars(cars as SetupCarCandidate[], now),
      clients: clientRows.map((row) => ({
        cinNumber: row.hasId ? 'present' : null,
        passportNumber: null,
        licenseNumber: row.hasLicence ? 'present' : null,
      })),
      locations: locationRows.slice(0, 50),
      hasCashSession: !!cashExists,
      hasCompletedBooking: !!completedExists,
      totals: { cars: cars.length, clients: clientTotal, locations: locations.length },
    })
  } catch (err) {
    logger.error('[dashboard.setupCandidates]', err)
    res.status(400).send('Invalid setup candidates request')
  }
}

// GA-PAR-09 Phase B — dashboard aggregate. Same dictionary definitions
// as the builder (computePeriod): contractAmount INCLUDES approved
// charges and the figures are exact at any scale (server-side
// aggregation over the period-intersecting bookings, no fetch cap).
// F8 / W5 D2 — the summary also serves the platform-Admin view: an
// Admin caller without a ?supplier= gets the all-agency aggregate (the
// sum of every agency's computePeriod), so the Admin totals are the
// exact sum of the agency totals. An Admin caller WITH ?supplier=
// still gets that single agency.
export const dashboardSummary = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const { from, to } = resolveRange(req.query)
    const scopeRaw = typeof req.query.scope === 'string' && req.query.scope ? req.query.scope : 'all'
    if (!SCOPES.includes(scopeRaw as ReportScope)) {
      throw new Error('Invalid scope')
    }
    const scope = scopeRaw as ReportScope
    let data: PeriodData
    if (supplier) {
      // R2-B18 (v2026-12-02.3): the dashboard excludes live pay-later holds.
      data = await computePeriod(supplier, from, to, undefined, scope, true)
    } else if (req.user?.type === types.UserType.Admin) {
      // All-agency aggregate: the Admin dashboard flattens every
      // agency, so its summary is the sum of every agency's
      // computePeriod — exact, uncapped, charges included, the same
      // number each agency sees for itself.
      const suppliers = await User.find({ type: types.UserType.Supplier }).select('_id').lean()
      const parts = await Promise.all(suppliers.map((s) => computePeriod(
        s._id as mongoose.Types.ObjectId, from, to, undefined, scope, true, // R2-B18: dashboard excludes live holds
      )))
      data = {
        bookings: parts.flatMap((p) => p.bookings),
        expenses: parts.flatMap((p) => p.expenses),
        periodDays: parts[0]?.periodDays ?? 1,
        totals: {
          contractAmount: round(parts.reduce((s, p) => s + p.totals.contractAmount, 0)),
          collected: round(parts.reduce((s, p) => s + p.totals.collected, 0)),
          collectedCharges: round(parts.reduce((s, p) => s + p.totals.collectedCharges, 0)),
          collectedTrue: round(parts.reduce((s, p) => s + p.totals.collectedTrue, 0)),
          collectionRateTruePct: null,
          chargeIncome: round(parts.reduce((s, p) => s + p.totals.chargeIncome, 0)),
          incomeCollected: round(parts.reduce((s, p) => s + p.totals.incomeCollected, 0)),
          netTrue: round(parts.reduce((s, p) => s + p.totals.netTrue, 0)),
          netAccruedTrue: round(parts.reduce((s, p) => s + p.totals.netAccruedTrue, 0)),
          trashedCollected: round(parts.reduce((s, p) => s + p.totals.trashedCollected, 0)),
          remaining: round(parts.reduce((s, p) => s + p.totals.remaining, 0)),
          expenses: round(parts.reduce((s, p) => s + p.totals.expenses, 0)),
          paidExpenses: round(parts.reduce((s, p) => s + p.totals.paidExpenses, 0)),
          net: round(parts.reduce((s, p) => s + p.totals.net, 0)),
          netAccrued: round(parts.reduce((s, p) => s + p.totals.netAccrued, 0)),
          rentRefunded: round(parts.reduce((s, p) => s + p.totals.rentRefunded, 0)),
          untrackedExpenses: parts.reduce((s, p) => s + p.totals.untrackedExpenses, 0),
          untrackedExpenseAmount: round(parts.reduce((s, p) => s + p.totals.untrackedExpenseAmount, 0)),
          bookingsCount: parts.reduce((s, p) => s + p.totals.bookingsCount, 0),
        },
        foreignTotals: parts.flatMap((p) => p.foreignTotals),
      }
      data.totals.collectionRateTruePct = data.totals.contractAmount === 0 ? null : round((data.totals.collectedTrue / data.totals.contractAmount) * 100)
    } else {
      res.status(400).send('Agency filter required')
      return
    }
    const summaryNow = new Date()
    const [fleet, documents, credit, cash] = await Promise.all([
      fleetCounts(supplier || null, summaryNow),
      documentsBlock(supplier || null, summaryNow),
      creditBlock(supplier || null, summaryNow),
      cashBlock(supplier || null, summaryNow),
    ])
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      currency: env.BASE_CURRENCY.toUpperCase(),
      timezone: env.TIMEZONE,
      from,
      to,
      scope,
      contractAmount: data.totals.contractAmount,
      collected: data.totals.collected,
      collectedCharges: data.totals.collectedCharges,
      collectedTrue: data.totals.collectedTrue,
      collectionRateTruePct: data.totals.collectionRateTruePct,
      foreignTotals: data.foreignTotals,
      trashedCollected: data.totals.trashedCollected,
      rentRefunded: data.totals.rentRefunded,
      remaining: data.totals.remaining,
      contracts: data.totals.bookingsCount,
      fleet,
      documentsExpiring: documents.count,
      documents: documents.rows,
      documentsUseSchedules: documents.usesSchedules,
      credit,
      cash,
    })
  } catch (err) {
    logger.error('[dashboard.summary]', err)
    res.status(400).send('Invalid dashboard request')
  }
}

// ---------------------------------------------------------------------
// GA-PAR-17 — per-car PDF (scorecard #21 residual). On-demand pdf-lib
// renderer in the PAR-03 tradition: no storage, no new collection.
// Figures come from the SAME computePeriod core as the builder
// (car-scoped), so the PDF can never disagree with the builder JSON.
// Gated ReadPayments like every other /api/reports endpoint; a car of
// another agency answers 404.
// ---------------------------------------------------------------------

export const carPdf = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier) {
      res.status(400).send('Agency filter required')
      return
    }
    const carId = req.params.carId
    if (!carId || !mongoose.isValidObjectId(carId)) {
      res.status(404).send('Car not found')
      return
    }
    const car = await Car.findOne({ _id: carId, supplier }).select('name licensePlate').lean()
    if (!car) {
      res.status(404).send('Car not found')
      return
    }
    const { from, to } = resolveRange(req.query)
    const data = await computePeriod(supplier, from, to, carId)
    const days = data.bookings.reduce((s, b) => s + b.intersectDays, 0)
    const occupancyPct = round((days / data.periodDays) * 100)
    const bookingIds = data.bookings.map((b) => new mongoose.Types.ObjectId(b.id))
    const [driverRows, expenseRows, supplierDoc] = await Promise.all([
      bookingIds.length > 0 ? Booking.find({ _id: { $in: bookingIds } }).populate({ path: 'driver', select: 'fullName' }).select('driver').lean() : [],
      MaintenanceExpense.find({ supplier, car: new mongoose.Types.ObjectId(carId), date: { $gte: from, $lte: to } }).select('date type amount').sort({ date: 1 }).lean(),
      User.findById(supplier).select('fullName email phone ice registreCommerce identifiantFiscal patente rib fiscalAddress city language').lean(),
    ])
    const driverByBooking = new Map<string, string>()
    for (const row of driverRows as Array<{ _id: mongoose.Types.ObjectId, driver?: { fullName?: string } | mongoose.Types.ObjectId }>) {
      const driver = row.driver && typeof row.driver === 'object' && 'fullName' in row.driver ? row.driver.fullName : undefined
      driverByBooking.set(row._id.toString(), driver || '')
    }
    const pdf = await renderCarPdf({
      supplier: supplierDoc as never,
      car: { name: car.name, licensePlate: car.licensePlate },
      from,
      to,
      currency: env.BASE_CURRENCY.toUpperCase(),
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      figures: {
        contractAmount: data.totals.contractAmount,
        collected: data.totals.collected,
        remaining: data.totals.remaining,
        expenses: data.totals.expenses,
        netCollected: data.totals.net,
        bookingsCount: data.totals.bookingsCount,
        occupancyPct,
      },
      bookings: data.bookings.map((b) => ({
        reference: b.reference,
        client: driverByBooking.get(b.id) || '',
        from: b.from,
        to: b.to,
        contractAmount: b.contractAmount,
        collected: b.collected,
      })),
      expenses: expenseRows.map((e) => ({ date: new Date(e.date), category: String(e.type), amount: round(Number(e.amount || 0)) })),
    })
    res.type('application/pdf')
      .set('Content-Disposition', `attachment; filename="gestion-auto-car-report-${carId}.pdf"`)
      .send(pdf)
  } catch (err) {
    logger.error('[reports.carPdf]', err)
    res.status(400).send('Invalid report request')
  }
}

// ---------------------------------------------------------------------
// GA-PAR-14 — saved views (ReportView). A user sees and manages ONLY
// their own views: every query is scoped {supplier, user}; another
// user's view — same agency or cross-agency — answers 404 / is absent
// from lists.
// ---------------------------------------------------------------------

const supplierForWrite = (req: Request) => {
  if (req.user?.type === types.UserType.Admin) {
    const candidate = (typeof req.body?.supplier === 'string' && req.body.supplier)
      || (typeof req.query.supplier === 'string' && req.query.supplier)
      || ''
    return mongoose.isValidObjectId(candidate) ? new mongoose.Types.ObjectId(candidate) : null
  }
  const raw = agencySupplierId(req)
  return raw && mongoose.isValidObjectId(raw) ? new mongoose.Types.ObjectId(raw) : null
}

const PERIOD_PRESETS = ['all', 'today', 'month', '7', '14', '28', 'custom']

const validateViewConfig = async (raw: unknown, supplier: mongoose.Types.ObjectId): Promise<{ value: types.ReportViewConfig } | { error: string }> => {
  if (!raw || typeof raw !== 'object') {
    return { error: 'View config is required' }
  }
  const input = raw as Record<string, unknown>
  const groupBy = input.groupBy === undefined ? 'car' : input.groupBy
  if (typeof groupBy !== 'string' || !GROUP_BYS.includes(groupBy as GroupBy)) {
    return { error: 'Invalid groupBy' }
  }
  const value: types.ReportViewConfig = { groupBy: groupBy as types.ReportGroupBy, compare: input.compare === true }
  // F7 / W3 R-5 — a saved view stores its cash/bank scope; absent
  // means 'all' (views saved before this change keep working).
  if (input.scope !== undefined && input.scope !== null && input.scope !== '') {
    if (typeof input.scope !== 'string' || !SCOPES.includes(input.scope as ReportScope)) {
      return { error: 'Invalid scope' }
    }
    value.scope = input.scope as types.ReportScope
  }
  if (input.periodPreset !== undefined) {
    if (typeof input.periodPreset !== 'string' || !PERIOD_PRESETS.includes(input.periodPreset)) {
      return { error: 'Invalid periodPreset' }
    }
    value.periodPreset = input.periodPreset
  }
  for (const field of ['from', 'to'] as const) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== 'string' || Number.isNaN(new Date(input[field] as string).getTime())) {
        return { error: `Invalid ${field}` }
      }
      value[field] = input[field] as string
    }
  }
  if (input.carId !== undefined && input.carId !== null && input.carId !== '') {
    if (typeof input.carId !== 'string' || !mongoose.isValidObjectId(input.carId)) {
      return { error: 'Invalid carId' }
    }
    const car = await Car.findOne({ _id: input.carId, supplier }).select('_id').lean()
    if (!car) {
      return { error: 'Car not in agency' }
    }
    value.carId = input.carId
  }
  return { value }
}

interface ViewLike {
  _id: mongoose.Types.ObjectId
  supplier: mongoose.Types.ObjectId
  user: mongoose.Types.ObjectId
  name: string
  config: types.ReportViewConfig
  createdAt?: Date
  updatedAt?: Date
}

const viewToJson = (view: ViewLike) => ({
  _id: view._id.toString(),
  supplier: view.supplier.toString(),
  user: view.user.toString(),
  name: view.name,
  config: view.config,
  createdAt: view.createdAt,
  updatedAt: view.updatedAt,
})

export const listViews = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier || !req.user?._id) {
      res.status(400).send('Agency filter required')
      return
    }
    const views = await ReportView.find({ supplier, user: req.user._id }).sort({ updatedAt: -1 }).lean()
    res.json(views.map((v) => viewToJson(v as unknown as ViewLike)))
  } catch (err) {
    logger.error('[reports.listViews]', err)
    res.status(400).send('Invalid report request')
  }
}

export const createView = async (req: Request, res: Response) => {
  try {
    const supplier = supplierForWrite(req)
    if (!supplier || !req.user?._id) {
      res.status(400).send('Agency filter required')
      return
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : ''
    if (!name) {
      res.status(400).send('View name is required')
      return
    }
    const validated = await validateViewConfig(req.body?.config, supplier)
    if ('error' in validated) {
      res.status(400).send(validated.error)
      return
    }
    const view = await ReportView.create({ supplier, user: req.user._id, name, config: validated.value })
    res.status(201).json(viewToJson(view as unknown as ViewLike))
  } catch (err) {
    logger.error('[reports.createView]', err)
    res.status(400).send('Invalid report request')
  }
}

export const updateView = async (req: Request, res: Response) => {
  try {
    const supplier = supplierForWrite(req)
    if (!supplier || !req.user?._id || !mongoose.isValidObjectId(req.params.id)) {
      res.status(404).send('View not found')
      return
    }
    const view = await ReportView.findOne({ _id: req.params.id, supplier, user: req.user._id })
    if (!view) {
      res.status(404).send('View not found')
      return
    }
    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 120) : ''
      if (!name) {
        res.status(400).send('View name is required')
        return
      }
      view.name = name
    }
    if (req.body?.config !== undefined) {
      const validated = await validateViewConfig(req.body.config, supplier)
      if ('error' in validated) {
        res.status(400).send(validated.error)
        return
      }
      view.config = validated.value as never
    }
    await view.save()
    res.json(viewToJson(view as unknown as ViewLike))
  } catch (err) {
    logger.error('[reports.updateView]', err)
    res.status(400).send('Invalid report request')
  }
}

export const deleteView = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req) || supplierForWrite(req)
    if (!supplier || !req.user?._id || !mongoose.isValidObjectId(req.params.id)) {
      res.status(404).send('View not found')
      return
    }
    const deleted = await ReportView.findOneAndDelete({ _id: req.params.id, supplier, user: req.user._id })
    if (!deleted) {
      res.status(404).send('View not found')
      return
    }
    res.status(204).send()
  } catch (err) {
    logger.error('[reports.deleteView]', err)
    res.status(400).send('Invalid report request')
  }
}

// ---------------------------------------------------------------------
// R30 — fleet occupancy / per-car analytics + monthly owner value
// (renewal proof). Additive definitions (dictionary note
// v2026-12-16.1 in utils/fleetAnalytics.ts); every money figure comes
// from the same computePeriod core as the builder, so these surfaces
// cannot drift from the established metrics. The builder's per-car
// rows only covered cars with bookings/expenses — here EVERY
// non-trashed car appears, idle ones included, and the fleet
// headline is rented car-days / available car-days with per-car
// rented days capped at the period length.
// ---------------------------------------------------------------------

const fleetAnalyticsFor = async (supplier: mongoose.Types.ObjectId, from: Date, to: Date) => {
  const [data, cars] = await Promise.all([
    computePeriod(supplier, from, to),
    Car.find({ supplier, deletedAt: null }).select('_id name').lean(),
  ])
  const byCar = new Map<string, FleetCarInput>()
  for (const car of cars) {
    byCar.set(car._id.toString(), {
      carId: car._id.toString(),
      carName: car.name || '',
      bookingsCount: 0,
      rentedDaysRaw: 0,
      contractAmount: 0,
      collected: 0,
      remaining: 0,
      expenses: 0,
      paidExpenses: 0,
    })
  }
  // OpFix25 A: live bookings/expenses on a trashed/deleted car stay
  // in period totals but leave fleet rows AND the fleet denominator;
  // they are reported as excludedTrashedCar so rows-vs-totals
  // reconciles instead of silently differing.
  const excludedTrashedCar = { bookingsCount: 0, contractAmount: 0, collected: 0, expenses: 0 }
  for (const booking of data.bookings) {
    const row = byCar.get(booking.carId)
    const isBase = booking.currency === env.BASE_CURRENCY.toUpperCase()
    if (!row) {
      excludedTrashedCar.bookingsCount += 1
      if (isBase) {
        excludedTrashedCar.contractAmount = round(excludedTrashedCar.contractAmount + booking.contractAmount)
        excludedTrashedCar.collected = round(excludedTrashedCar.collected + booking.collectedTrue)
      }
      continue
    }
    row.bookingsCount += 1
    row.rentedDaysRaw += booking.intersectDays
    if (isBase) {
      row.contractAmount += booking.contractAmount
      // Fleet "collected" is the true collected (rent + charges).
      row.collected += booking.collectedTrue
      row.remaining += booking.remaining
    }
  }
  for (const expense of data.expenses) {
    if (!expense.carId) {
      continue // general expense: period totals only, never a car row
    }
    const row = byCar.get(expense.carId)
    if (!row) {
      excludedTrashedCar.expenses = round(excludedTrashedCar.expenses + expense.amount)
      continue
    }
    row.expenses += expense.amount
    row.paidExpenses += expense.paidAmount ?? 0
  }
  return { analytics: computeFleetAnalytics([...byCar.values()], data.periodDays), periodTotals: data.totals, excludedTrashedCar, foreignTotals: data.foreignTotals }
}

export const fleetAnalytics = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier) {
      res.status(400).send('Agency filter required')
      return
    }
    const { from, to } = resolveRange(req.query)
    const { analytics, periodTotals, excludedTrashedCar, foreignTotals } = await fleetAnalyticsFor(supplier, from, to)
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      currency: env.BASE_CURRENCY.toUpperCase(),
      timezone: env.TIMEZONE,
      from,
      to,
      ...analytics,
      periodTotals,
      excludedTrashedCar,
      foreignTotals,
    })
  } catch (err) {
    logger.error('[reports.fleetAnalytics]', err)
    res.status(400).send('Invalid report request')
  }
}

/**
 * Monthly owner value summary — the renewal-proof one-pager:
 * what the system processed and collected for the agency in a
 * Casablanca calendar month, fleet occupancy, the best-earning car,
 * and the same figures for the previous month with deltas.
 * `?month=YYYY-MM` (default: current Casablanca month).
 */
export const monthlyValue = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier) {
      res.status(400).send('Agency filter required')
      return
    }
    const monthRaw = typeof req.query.month === 'string' && req.query.month
      ? req.query.month
      : localDateKey(new Date()).slice(0, 7)
    const monthNumber = Number(monthRaw.slice(5, 7))
    const range = /^\d{4}-\d{2}$/.test(monthRaw) && monthNumber >= 1 && monthNumber <= 12
      ? bucketRange(monthRaw, 'month')
      : null
    if (!range) {
      res.status(400).send('Invalid month (expected YYYY-MM)')
      return
    }
    const [y, m] = monthRaw.split('-').map(Number)
    const prevMonth = m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`
    const prevRange = bucketRange(prevMonth, 'month') as { start: Date, end: Date }
    // computePeriod treats `to` as an inclusive-ish bound (from < to,
    // expenses date <= to); bucketRange end is the next month start,
    // so step back 1ms to keep the month exact.
    const current = await fleetAnalyticsFor(supplier, range.start, new Date(range.end.getTime() - 1))
    const previous = await fleetAnalyticsFor(supplier, prevRange.start, new Date(prevRange.end.getTime() - 1))
    const summarise = (result: Awaited<ReturnType<typeof fleetAnalyticsFor>>) => ({
      bookings: result.periodTotals.bookingsCount,
      contractAmount: result.periodTotals.contractAmount,
      collected: result.periodTotals.collected,
      collectedCharges: result.periodTotals.collectedCharges,
      collectedTrue: result.periodTotals.collectedTrue,
      collectionRateTruePct: result.periodTotals.collectionRateTruePct,
      foreignTotals: result.foreignTotals,
      trashedCollected: result.periodTotals.trashedCollected,
      remaining: result.periodTotals.remaining,
      expenses: result.periodTotals.expenses,
      paidExpenses: result.periodTotals.paidExpenses,
      net: result.periodTotals.net,
      fleetSize: result.analytics.fleetSize,
      fleetOccupancyPct: result.analytics.fleetOccupancyPct,
      rentedCarDays: result.analytics.rentedCarDays,
      availableCarDays: result.analytics.availableCarDays,
      idleCars: result.analytics.idleCars,
    })
    const cur = summarise(current)
    const prev = summarise(previous)
    const topCar = current.analytics.rows.find((row) => row.collected > 0) || null
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      currency: env.BASE_CURRENCY.toUpperCase(),
      timezone: env.TIMEZONE,
      month: monthRaw,
      previousMonth: prevMonth,
      current: cur,
      previous: prev,
      deltas: {
        bookings: { delta: cur.bookings - prev.bookings, deltaPct: deltaPct(cur.bookings, prev.bookings) },
        collected: { delta: round(cur.collected - prev.collected), deltaPct: deltaPct(cur.collected, prev.collected) },
        net: { delta: round(cur.net - prev.net), deltaPct: deltaPct(cur.net, prev.net) },
        fleetOccupancyPct: {
          delta: cur.fleetOccupancyPct !== null && prev.fleetOccupancyPct !== null
            ? round(cur.fleetOccupancyPct - prev.fleetOccupancyPct)
            : null,
        },
      },
      topCar: topCar
        ? { carId: topCar.carId, carName: topCar.carName, collected: topCar.collected, occupancyPct: topCar.occupancyPct, bookingsCount: topCar.bookingsCount }
        : null,
    })
  } catch (err) {
    logger.error('[reports.monthlyValue]', err)
    res.status(400).send('Invalid report request')
  }
}
