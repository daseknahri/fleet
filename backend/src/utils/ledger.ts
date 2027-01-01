import mongoose from 'mongoose'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import CashSession from '../models/CashSession'
import { findOpenCashSession } from './cashSessionLocation'
import CashMovement from '../models/CashMovement'
import Car from '../models/Car'
import { currencyExponent, formatProviderAmount, toMinorUnits } from './paymentAmount'
import { clampDeposit } from './depositDefaults'
import { toMad } from './approvalPolicy'
import Invoice from '../models/Invoice'
import ContractCharge from '../models/ContractCharge'
import { linkPostedRentPaymentToInvoice, recomputeInvoicePayment } from './invoicePayment'
import { BookingConflictError, saveBookingWithAvailability } from './bookingReservationHelper'
import { getContractReceivable, getSupplierVatRatePercent, syncBookingPaidInFull } from './contractReceivable'
import { isPostedStatus, postedMatch, postedStatusOr } from './postedStatus'
import { vatAmountMinor } from './fiscal'
import * as logger from './logger'
import { defaultPaymentDueBy } from './paymentDue'

export class LedgerError extends Error {
  constructor(public code: 'BOOKING_NOT_FOUND' | 'INVALID_CURRENCY' | 'DUPLICATE_IDEMPOTENCY_KEY' | 'OVERPAYMENT' | 'INVALID_REVERSAL' | 'INVALID_PURPOSE' | 'INVALID_CONFIRMATION' | 'REFUND_FAILED' | 'TRASHED', message: string) {
    super(message)
    this.name = 'LedgerError'
  }
}

export const normalizeLedgerAmount = (amount: number, currency: string) => {
  const exponent = currencyExponent(currency)
  return toMinorUnits(amount, currency) / (10 ** exponent)
}

// R3-12 (moved here from rentalPaymentController, R13-DATA-02) — true
// when err is a duplicate-key error from the idempotencyKey unique
// index (a concurrent post whose save collided after the winner's
// row landed). Mirrors carController's isDuplicatePlateError. The
// predicate is shared by the ledger's own E11000 rescues and by the
// rental-payment controller's create catch.
export const isDuplicateKeyError = (err: unknown): boolean => {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false
  }
  const { code, keyPattern } = err as { code?: number, keyPattern?: Record<string, unknown> }
  if (code !== 11000) {
    return false
  }
  return !keyPattern || 'idempotencyKey' in keyPattern
}

export const remainingLedgerBalance = (contractTotal: number, recordedTotal: number, currency: string) => {
  const exponent = currencyExponent(currency)
  return (toMinorUnits(contractTotal, currency) - toMinorUnits(recordedTotal, currency)) / (10 ** exponent)
}

export interface PostRentalPaymentInput {
  bookingId: mongoose.Types.ObjectId | string
  supplierId?: mongoose.Types.ObjectId | string
  date: Date
  amount: number
  currency?: string
  method: bookcarsTypes.RentalPaymentMethod
  purpose?: bookcarsTypes.RentalPaymentPurpose
  direction?: bookcarsTypes.RentalPaymentDirection
  source?: bookcarsTypes.RentalPaymentSource
  status?: bookcarsTypes.RentalPaymentStatus
  idempotencyKey?: string
  providerReference?: string
  actorId?: mongoose.Types.ObjectId | string
  reference?: string
  note?: string
  // F2 / W4 GAP-10 — provider-settled leg (payment currency) of a
  // provider checkout posting. Informational only: the base-currency
  // `amount`/`currency` above still post under the purpose caps, and the
  // recorded totals sum `amount`, never these fields.
  settledAmount?: number
  settledCurrency?: string
  fxRate?: number
  fxSource?: string
  fxAt?: Date
  session?: mongoose.ClientSession
}

const bookingLocks = new Map<string, Promise<void>>()
// R15-B9 — reentrancy tracking: a terminal path (staff cancel /
// no-show) holds the per-booking lock across plan+reverse+save, and
// the reversal/posting helpers it calls take the same lock. Without
// reentrancy that deadlocks (the inner call queues behind the outer
// holder, which waits for the inner call). AsyncLocalStorage marks
// the bookings the current async context already holds; a nested
// acquisition for a held booking runs directly.
const heldBookingLocks = new AsyncLocalStorage<Set<string>>()

export const withBookingLock = async <T>(bookingId: string, fn: () => Promise<T>): Promise<T> => {
  const held = heldBookingLocks.getStore()
  if (held?.has(bookingId)) {
    return fn()
  }
  const previous = bookingLocks.get(bookingId) || Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
 release = resolve 
})
  const queued = previous.then(() => current)
  bookingLocks.set(bookingId, queued)
  await previous
  try {
    return await heldBookingLocks.run(new Set([...(held || []), bookingId]), fn)
  } finally {
    release()
    if (bookingLocks.get(bookingId) === queued) {
bookingLocks.delete(bookingId)
}
  }
}

export const supportsTransactions = () => {
  const client = mongoose.connection.getClient() as any
  const topologyType = client?.topology?.description?.type
  return !!topologyType && topologyType !== 'Single' && topologyType !== 'Unknown'
}

// Wave 2.4 — exported for the deposit-settlement validation in
// complete(): held must equal the posted deposit total.
export const getRecordedPurposeTotal = async (bookingId: mongoose.Types.ObjectId, purpose: bookcarsTypes.RentalPaymentPurpose, session?: mongoose.ClientSession) => {
  const aggregate = RentalPayment.aggregate([
    { $match: { $and: [
      postedMatch(bookingId),
      purpose === bookcarsTypes.RentalPaymentPurpose.Rent
        ? { $or: [{ purpose: bookcarsTypes.RentalPaymentPurpose.Rent }, { purpose: { $exists: false } }] }
        : { purpose },
    ] } },
    { $group: { _id: null, total: { $sum: { $cond: [{ $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } } } },
  ])
  if (session) {
aggregate.session(session)
}
  const rows = await aggregate
  return Number(rows[0]?.total || 0)
}

// R8-06 — the booking's cumulative manual refunds: every Posted or Pending
// debit (any purpose — a debit is a refund entry), gross. Reversal rows
// carry status Reversed, never Posted, so a staff-cancel reversal is not
// counted here: the cancel has its own approval gate (booking-cancel).
// The approvals threshold is read cumulatively (coordinator decision D2):
// a debit that takes this figure to the threshold is approval-gated, so
// a large refund cannot be structured into sub-threshold entries.
// R13-ADM-01 — the figure is MAD: each leg converts at its own stored
// rate (toMad), so a €5,000 leg and a 5,000 MAD leg never sum to a fake
// "10,000". A non-MAD leg with no usable rate fails closed (the total
// is +Infinity, so every gate reading it requires approval).
export const getCumulativeRefundTotal = async (bookingId: mongoose.Types.ObjectId | string, session?: mongoose.ClientSession) => {
  const legsQuery = RentalPayment.find({
    booking: new mongoose.Types.ObjectId(bookingId),
    direction: bookcarsTypes.RentalPaymentDirection.Debit,
    status: { $in: [bookcarsTypes.RentalPaymentStatus.Posted, bookcarsTypes.RentalPaymentStatus.Pending] },
  }).select('amount currency fxRate')
  if (session) {
    legsQuery.session(session)
  }
  const legs = await legsQuery.lean()
  return legs.reduce((sum, leg) => sum + toMad(Number(leg.amount || 0), leg.currency, leg.fxRate), 0)
}

const snapshotAmounts = (booking: { financialSnapshot?: { rentalTotal?: number, depositAmount?: number } | null }) => {
  const snapshotRentalTotal = Number(booking.financialSnapshot?.rentalTotal || 0)
  const snapshotDepositAmount = Number(booking.financialSnapshot?.depositAmount || 0)
  // F1 — Mongoose hydrates a missing snapshot as `{}` (truthy), so the
  // guard is numeric, never a truthiness check on `financialSnapshot`.
  // Do not "simplify" this to `!!booking.financialSnapshot`.
  const hasFinancialSnapshot = typeof booking.financialSnapshot?.rentalTotal === 'number' || typeof booking.financialSnapshot?.depositAmount === 'number'
  return { snapshotRentalTotal, snapshotDepositAmount, hasFinancialSnapshot }
}

// F6 / W3 P-7 — the deposit cap for a snapshot-less (legacy) booking:
// the booking's own deposit, i.e. the deposit stored on its car — the
// same source checkout prices from (bookingController checkout). A
// legacy booking whose car is gone (or carries no deposit) still caps
// at 0, and the OVERPAYMENT message says so; the cap is never silently
// defaulted to 0 while a deposit exists.
const legacyDepositCap = async (
  booking: { car?: mongoose.Types.ObjectId | string | null },
  dbSession?: mongoose.ClientSession,
): Promise<number> => {
  if (!booking.car) {
    return 0
  }
  const carQuery = Car.findById(booking.car).select('deposit')
  if (dbSession) {
    carQuery.session(dbSession)
  }
  const car = await carQuery
  // R15-A1 — the [1,500-5,000] cap is a money invariant, not only a
  // checkout rule: a snapshot-less booking on a car whose stored
  // deposit is 50,000 must not collect 50,000 at the counter (0 stays 0).
  return clampDeposit(Number((car as { deposit?: number } | null)?.deposit || 0))
}

// F6 / W3 P-7 — the per-purpose allowance a posting is validated
// against. One helper for postWithinSession, confirmRentalPayment and
// the pending-edit validation, so the cap cannot fork again.
export const purposeCap = async (
  booking: { _id?: mongoose.Types.ObjectId | string, price?: number, car?: mongoose.Types.ObjectId | string | null, supplier?: mongoose.Types.ObjectId | string | null, financialSnapshot?: { rentalTotal?: number, depositAmount?: number, baseCurrency?: string } | null },
  purpose: bookcarsTypes.RentalPaymentPurpose,
  dbSession?: mongoose.ClientSession,
): Promise<number> => {
  const { snapshotRentalTotal, snapshotDepositAmount, hasFinancialSnapshot } = snapshotAmounts(booking)
  if (purpose === bookcarsTypes.RentalPaymentPurpose.Deposit) {
    // The collection cap mirrors the receivable's refundableDeposit
    // (contractReceivable.ts) exactly, so the handover gate and the
    // cap can never disagree: a quoted snapshot deposit is the
    // contract figure, respected as-is — the clamp floor must not
    // raise the cap above the quote and permit overcollection
    // (quoted 500, paid 500, +0.01 is an overpayment). Only the
    // snapshot-less fallback derives the due from the car, clamped
    // into [1,500-5,000] (R15-B5), and that derived figure is the cap.
    return hasFinancialSnapshot ? snapshotDepositAmount : legacyDepositCap(booking, dbSession)
  }
  // Wave 2.4 — a Charge credit settles an approved charge with money
  // already held (the kept deposit): the allowance is the sum of the
  // booking's APPROVED charges, never the rental total.
  // R8-08 — the manual path enforced only that half: a Charge credit
  // could post with no deposit held at all, inventing the "kept deposit"
  // from thin air and dropping the receivable with no money behind it.
  // The cap is now the smaller of the approved charges and the posted
  // deposit net (signed: deposit debits count negative). The sanctioned
  // creator, postDepositSettlement, is unaffected: it enforces kept ==
  // approved charges AND held == posted deposit, so kept never exceeds
  // either leg. A charge the customer pays in cash stays a Rent-purpose
  // payment; Charge remains deposit-only.
  if (purpose === bookcarsTypes.RentalPaymentPurpose.Charge
    || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
    if (!booking._id) {
      return 0
    }
    // P0 2026-12-18 — Charge (deposit-kept reclassification) and
    // ChargeCash (new money) share ONE allowance: approved charges
    // minus any rent overpayment already covering them. Each purpose's
    // cap excludes the other purpose's recorded total, so damage paid
    // in cash can never also be kept from the deposit (double-collect)
    // and damage with no deposit held is payable as ChargeCash.
    const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const agg = ContractCharge.aggregate([
      { $match: { booking: new mongoose.Types.ObjectId(booking._id), status: bookcarsTypes.ApprovalDecision.Approved, currency } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ])
    if (dbSession) {
      agg.session(dbSession)
    }
    const rows = await agg
    const approvedTotal = Number(rows[0]?.total || 0)
    const bookingObjectId = new mongoose.Types.ObjectId(booking._id)
    const [depositNet, rentNet, chargeNet, chargeCashNet] = await Promise.all([
      getRecordedPurposeTotal(bookingObjectId, bookcarsTypes.RentalPaymentPurpose.Deposit, dbSession),
      getRecordedPurposeTotal(bookingObjectId, bookcarsTypes.RentalPaymentPurpose.Rent, dbSession),
      getRecordedPurposeTotal(bookingObjectId, bookcarsTypes.RentalPaymentPurpose.Charge, dbSession),
      getRecordedPurposeTotal(bookingObjectId, bookcarsTypes.RentalPaymentPurpose.ChargeCash, dbSession),
    ])
    const rentBase = hasFinancialSnapshot ? snapshotRentalTotal : Number(booking.price || 0)
    const vatRate = await getSupplierVatRatePercent(booking.supplier)
    const rentTtc = rentBase + vatAmountMinor(rentBase, currency, vatRate) / (10 ** currencyExponent(currency))
    const rentOverpayOffset = Math.max(0, rentNet - rentTtc)
    const allowance = Math.max(0, approvedTotal - rentOverpayOffset)
    if (purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
      return Math.max(0, allowance - chargeNet)
    }
    return Math.max(0, Math.min(depositNet, allowance - chargeCashNet))
  }
  // Wave 2 remainder — 2.7 (Q11 = HT): the rent allowance is the HT
  // rental total PLUS the supplier's VAT when VAT is on — otherwise a
  // VAT-on invoice can never read "paid" (M6). Deposit and Charge
  // caps are unchanged (a refundable liability and staff-decided
  // amounts carry no VAT). A booking without a supplier resolves to
  // 0% — the pre-2.7 number.
  const rentBase = hasFinancialSnapshot ? snapshotRentalTotal : Number(booking.price || 0)
  const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  const vatRate = await getSupplierVatRatePercent(booking.supplier)
  return rentBase + vatAmountMinor(rentBase, currency, vatRate) / (10 ** currencyExponent(currency))
}

export const getPurposeRemaining = async (
  bookingId: mongoose.Types.ObjectId | string,
  purpose: bookcarsTypes.RentalPaymentPurpose,
): Promise<{ remaining: number, recorded: number, cap: number, currency: string }> => {
  const booking = await Booking.findById(bookingId).select('_id price car supplier financialSnapshot')
  if (!booking) {
    throw new LedgerError('BOOKING_NOT_FOUND', 'Rental contract not found')
  }
  const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  const recorded = normalizeLedgerAmount(await getRecordedPurposeTotal(new mongoose.Types.ObjectId(bookingId), purpose), currency)
  const cap = normalizeLedgerAmount(await purposeCap(booking, purpose), currency)
  return { remaining: remainingLedgerBalance(cap, recorded, currency), recorded, cap, currency }
}

// ---------------------------------------------------------------------
// F6 / W3 C-7 — ledger ↔ cash-session linkage (reconciliation).
// A posted cash-method RentalPayment creates one linked CashMovement in
// the agency's open Cash-account session, so the drawer and the ledger
// agree by construction. The rules, deliberately narrow (bank
// reconciliation and the LEAD caisse items are GATED, §5 — this builds
// the ledger↔session linkage ONLY):
//   - Only method `cash`, only status Posted. Pending counter-agent
//     entries link when an accountant confirms them, never before.
//   - No open cash session (or a currency mismatch): the payment still
//     posts — the ledger is the source of truth for the contract — and
//     stays unlinked (`cashSession` unset) until an operator links it
//     (see rentalPaymentController.linkCashSession). The journal
//     reconciliation lists it, so the gap stays visible, never silent.
//   - Linking never throws into the posting: a linkage failure is
//     logged, the payment stands.
//   - Reversal of a cash payment creates a compensating Out movement
//     (linked to the reversal row) in the session that holds the
//     original In — or the current open session when that one closed —
//     so the drawer nets to zero exactly like the annulled ledger pair.
//     A reversal whose original never entered a drawer creates no
//     movement (there is no In to compensate).
// ---------------------------------------------------------------------

// R16 P2-6 — the date a posted payment belongs to a cash/bank session
// is its settle date when one is stamped (a WhatsApp claim declared
// yesterday but confirmed today settles today), else its payment date.
// Non-WhatsApp confirms stamp settledAt = payment.date, so their
// linkage is unchanged.
const sessionLinkDate = (payment: env.RentalPayment): Date => payment.settledAt || payment.date

export const linkLedgerCashPayment = async (
  payment: env.RentalPayment,
  dbSession?: mongoose.ClientSession,
  targetSessionId?: mongoose.Types.ObjectId | string,
): Promise<env.CashMovement | null> => {
  // Wave 2.4 — a Charge credit reclassifies money already held (a kept
  // deposit settling a charge): it never enters or leaves the drawer.
  if (payment.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
    return null
  }
  // 25 Dec 2026 (cash409) — isPostedStatus, not status === Posted: the
  // journal lists legacy missing/null-status rows as unlinked and the
  // link endpoint accepts them, so the util refusing them made every
  // Link tap a guaranteed 409 (the 22 Dec fix stopped at the controller).
  if (payment.method !== bookcarsTypes.RentalPaymentMethod.Cash
    || !isPostedStatus(payment.status)) {
    return null
  }
  const existingQuery = CashMovement.findOne({ rentalPayment: payment._id })
  if (dbSession) {
    existingQuery.session(dbSession)
  }
  const existing = await existingQuery
  if (existing) {
    if (!payment.cashSession || !payment.cashSession.equals(existing.session)) {
      payment.cashSession = existing.session
      await payment.save(dbSession ? { session: dbSession } : undefined)
    }
    return existing
  }
  const cashSession = targetSessionId
    ? await CashSession.findOne({
      _id: new mongoose.Types.ObjectId(targetSessionId),
      supplier: payment.supplier,
      account: bookcarsTypes.CashAccountType.Cash,
      status: bookcarsTypes.CashSessionStatus.Open,
    })
    // GA #9 slice 3 - land in the booking branch's drawer (or the
    // legacy agency-wide one), never another branch's.
    : await findOpenCashSession({
      supplier: payment.supplier,
      account: bookcarsTypes.CashAccountType.Cash,
      bookingId: payment.booking,
      dbSession,
    })
  if (!cashSession) {
    logger.error(`[ledger.linkLedgerCashPayment] No open cash session for supplier ${payment.supplier.toString()}; cash payment ${payment._id.toString()} posted unlinked`)
    return null
  }
  // Legacy rows may carry no currency; the journal lists them for the
  // viewed session and the movement takes the session currency, so a
  // missing currency is not a mismatch (only a different one is).
  if (payment.currency && cashSession.currency !== payment.currency) {
    logger.error(`[ledger.linkLedgerCashPayment] Cash session currency ${cashSession.currency} does not match payment currency ${payment.currency}; cash payment ${payment._id.toString()} posted unlinked`)
    return null
  }
  // Wave D B26 — a payment dated before this session opened (beyond
  // a 24h grace for yesterday's cash recorded this morning) does not
  // belong in today's drawer: leave it unlinked for repair instead
  // of silently rewriting the session's expected balance.
  const linkDate = sessionLinkDate(payment)
  // 25 Dec 2026 (cash409) — the date guard is for AUTO-linking at posting
  // time only. A named targetSessionId is the operator's explicit repair
  // link into the viewed session (linkCashSession): payments posted days
  // earlier while no session was open are exactly what that repair path
  // exists for, and refusing them left the row listed forever with every
  // Link tap 409ing. The expense-payment link has no date guard at all.
  if (!targetSessionId && linkDate && cashSession.openedAt
    && new Date(linkDate).getTime() < new Date(cashSession.openedAt).getTime() - 24 * 60 * 60 * 1000) {
    logger.error(`[ledger.linkLedgerCashPayment] Cash payment ${payment._id.toString()} is dated before the open session opened; posted unlinked for repair`)
    return null
  }
  const movement = new CashMovement({
    supplier: payment.supplier,
    session: cashSession._id,
    account: cashSession.account,
    currency: cashSession.currency,
    date: linkDate,
    direction: payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
      ? bookcarsTypes.CashMovementDirection.Out
      : bookcarsTypes.CashMovementDirection.In,
    amount: payment.amount,
    source: bookcarsTypes.CashMovementSource.RentalPayment,
    status: 'confirmed',
    // R3-12 — deterministic fallback key for key-less payments: the
    // sparse unique index ignores undefined keys, so without this a
    // concurrent double-link could create two movements.
    idempotencyKey: payment.idempotencyKey ? `cash-${payment.idempotencyKey}` : `cash-rental-${payment._id.toString()}`,
    rentalPayment: payment._id,
    purpose: payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
    reference: payment.reference,
    note: payment.note,
    actor: payment.actor,
  })
  await movement.save(dbSession ? { session: dbSession } : undefined)
  payment.cashSession = cashSession._id
  await payment.save(dbSession ? { session: dbSession } : undefined)
  return movement
}

// ---------------------------------------------------------------------
// Wave 2.6 — ledger ↔ BANK-session linkage. The exact mirror of the
// cash linkage above, for method `BankTransfer` into the agency's open
// Bank-account session: a posted wire payment creates one linked
// CashMovement (account Bank, source RentalPayment); a reversal of a
// wire payment creates a compensating Out in the session that holds
// the original In (or the current open Bank session). Same rules as
// cash: only method BankTransfer, only status Posted, Charge purpose
// never moves, no open session (or a currency mismatch) means the
// payment posts unlinked with an error log — the ledger stays the
// source of truth and the linkage never throws into the posting.
// ---------------------------------------------------------------------

export const linkLedgerBankPayment = async (
  payment: env.RentalPayment,
  dbSession?: mongoose.ClientSession,
  targetSessionId?: mongoose.Types.ObjectId | string,
): Promise<env.CashMovement | null> => {
  // Wave 2.4 — a Charge credit reclassifies money already held: it
  // never enters or leaves any session.
  if (payment.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
    return null
  }
  // cash409 — legacy missing/null status links too (see cash above).
  if (payment.method !== bookcarsTypes.RentalPaymentMethod.BankTransfer
    || !isPostedStatus(payment.status)) {
    return null
  }
  const existingQuery = CashMovement.findOne({ rentalPayment: payment._id })
  if (dbSession) {
    existingQuery.session(dbSession)
  }
  const existing = await existingQuery
  if (existing) {
    if (!payment.bankSession || !payment.bankSession.equals(existing.session)) {
      payment.bankSession = existing.session
      await payment.save(dbSession ? { session: dbSession } : undefined)
    }
    return existing
  }
  const bankSession = targetSessionId
    ? await CashSession.findOne({
      _id: new mongoose.Types.ObjectId(targetSessionId),
      supplier: payment.supplier,
      account: bookcarsTypes.CashAccountType.Bank,
      status: bookcarsTypes.CashSessionStatus.Open,
    })
    // GA #9 slice 3 - same branch preference as the cash link.
    : await findOpenCashSession({
      supplier: payment.supplier,
      account: bookcarsTypes.CashAccountType.Bank,
      bookingId: payment.booking,
      dbSession,
    })
  if (!bankSession) {
    logger.error(`[ledger.linkLedgerBankPayment] No open bank session for supplier ${payment.supplier.toString()}; bank payment ${payment._id.toString()} posted unlinked`)
    return null
  }
  // Wave D B26 — same session-window rule as the cash link above,
  // on the settle date (R16 P2-6).
  const linkDate = sessionLinkDate(payment)
  // cash409 — explicit named-session repair link bypasses the auto-link
  // date guard (see cash above).
  if (!targetSessionId && linkDate && bankSession.openedAt
    && new Date(linkDate).getTime() < new Date(bankSession.openedAt).getTime() - 24 * 60 * 60 * 1000) {
    logger.error(`[ledger.linkLedgerBankPayment] Bank payment ${payment._id.toString()} is dated before the open session opened; posted unlinked for repair`)
    return null
  }
  if (payment.currency && bankSession.currency !== payment.currency) {
    logger.error(`[ledger.linkLedgerBankPayment] Bank session currency ${bankSession.currency} does not match payment currency ${payment.currency}; bank payment ${payment._id.toString()} posted unlinked`)
    return null
  }
  const movement = new CashMovement({
    supplier: payment.supplier,
    session: bankSession._id,
    account: bankSession.account,
    currency: bankSession.currency,
    date: linkDate,
    direction: payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
      ? bookcarsTypes.CashMovementDirection.Out
      : bookcarsTypes.CashMovementDirection.In,
    amount: payment.amount,
    source: bookcarsTypes.CashMovementSource.RentalPayment,
    status: 'confirmed',
    // R3-12 — deterministic fallback key for key-less payments (see cash above).
    idempotencyKey: payment.idempotencyKey ? `bank-${payment.idempotencyKey}` : `bank-rental-${payment._id.toString()}`,
    rentalPayment: payment._id,
    purpose: payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
    reference: payment.reference,
    note: payment.note,
    actor: payment.actor,
  })
  await movement.save(dbSession ? { session: dbSession } : undefined)
  payment.bankSession = bankSession._id
  await payment.save(dbSession ? { session: dbSession } : undefined)
  return movement
}

// R8-10 — the expected balance of a session under the same confirmed-only
// rule close() uses (computeSessionBalance): opening + confirmed In −
// confirmed Out. A reversal whose compensating Out would drive it below
// zero is flagged on the session at reversal time instead of failing the
// close hours later with a generic 400 (the `min: 0` schema on
// expectedClosingBalance is NOT relaxed: a negative expected is a real
// shortfall, not a data quirk).
const sessionExpectedBalance = async (
  sessionId: mongoose.Types.ObjectId,
  openingBalance: number,
  dbSession?: mongoose.ClientSession,
) => {
  const aggregate = CashMovement.aggregate([
    { $match: { session: sessionId, $or: [{ status: 'confirmed' }, { status: { $exists: false } }, { status: null }] } },
    { $group: { _id: null, total: { $sum: { $cond: [{ $eq: ['$direction', bookcarsTypes.CashMovementDirection.In] }, '$amount', { $multiply: ['$amount', -1] }] } } } },
  ])
  if (dbSession) {
    aggregate.session(dbSession)
  }
  const rows = await aggregate
  return Number(openingBalance || 0) + Number(rows[0]?.total || 0)
}

// R8-10 — flag a compensating reversal Out that would drive the target
// session's expected balance below zero, and record the attribution.
// `unattributed` is true when the movement landed by the GH-33 fallback
// (the original payment never entered a drawer).
const flagReversalShortfall = async (
  target: env.CashSession,
  reversal: env.RentalPayment,
  unattributed: boolean,
  dbSession?: mongoose.ClientSession,
) => {
  const expectedBefore = await sessionExpectedBalance(target._id, target.openingBalance, dbSession)
  const shortfall = normalizeLedgerAmount(reversal.amount - expectedBefore, target.currency)
  if (shortfall > 0) {
    target.reversalShortfall = shortfall
    target.reversalShortfallAt = new Date()
    target.reversalShortfallNote = `Reversal ${reversal._id.toString()} of ${reversal.amount} ${target.currency} exceeds the session's expected balance of ${expectedBefore} ${target.currency} by ${shortfall} ${target.currency}${unattributed ? ' (unattributed: the original payment never entered a drawer)' : ''}`
    await target.save(dbSession ? { session: dbSession } : undefined)
  }
}

const linkReversalCashMovement = async (
  original: env.RentalPayment,
  reversal: env.RentalPayment,
  dbSession?: mongoose.ClientSession,
): Promise<env.CashMovement | null> => {
  if (original.method !== bookcarsTypes.RentalPaymentMethod.Cash) {
    return null
  }
  // R9-11 — a Charge credit never entered a drawer (linkLedgerCashPayment
  // early-returns for purpose Charge): its reversal must not post a
  // phantom Out. Without this the drawer drops by the charge amount and
  // can go negative, bricking close().
  if (original.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
    return null
  }
  const originalMovementQuery = CashMovement.findOne({ rentalPayment: original._id })
  if (dbSession) {
    originalMovementQuery.session(dbSession)
  }
  const originalMovement = await originalMovementQuery
  // F-01 / audit-fix 2026-11-24 — the original payment may have no
  // linked movement (it posted while no session was open and landed in
  // unlinkedCashPayments). The reversal must still post its compensating
  // movement: fall back to the latest open session for the account,
  // exactly as the closed-original-session case already does. Only when
  // no open session exists at all is the movement dropped (logged below).
  const openSessionQuery = originalMovement ? CashSession.findOne({
    _id: originalMovement.session,
    supplier: original.supplier,
    status: bookcarsTypes.CashSessionStatus.Open,
  }) : null
  if (dbSession && openSessionQuery) {
    openSessionQuery.session(dbSession)
  }
  const openSession = openSessionQuery ? await openSessionQuery : null
  // GA #9 slice 3 - fallback prefers the original movement's
  // branch drawer, then legacy; never another branch's.
  const target = openSession || await findOpenCashSession({
    supplier: original.supplier,
    account: bookcarsTypes.CashAccountType.Cash,
    preferredLocationId: originalMovement?.location?.toString(),
    bookingId: originalMovement?.location ? undefined : original.booking,
    dbSession,
  })
  // GH-33 - the fallback is a heuristic, not a true link: the reversal's
  // compensating movement lands in the latest open session, which may not
  // be the session that took the money. Log it loudly so the attribution
  // is visible; the true fix is the relink pass, not this log.
  if (!openSession && target) {
    logger.warn(`[ledger.linkReversalCashMovement] Original cash payment ${original._id.toString()} has no linked movement; reversal ${reversal._id.toString()} compensating in latest open session ${target._id.toString()} (opened ${target.openedAt?.toISOString()})`)
  }
  if (!target) {
    logger.error(`[ledger.linkReversalCashMovement] No open cash session for supplier ${original.supplier.toString()}; cash reversal ${reversal._id.toString()} recorded without a drawer movement`)
    return null
  }
  if (target.currency !== reversal.currency) {
    logger.error(`[ledger.linkReversalCashMovement] Cash session currency ${target.currency} does not match reversal currency ${reversal.currency}; cash reversal ${reversal._id.toString()} recorded without a drawer movement`)
    return null
  }
  // R8-10 — flag the shortfall on the session now, while the reversal is
  // in hand, so close() can name it instead of failing generically; and
  // mark the movement unattributed when it landed by the GH-33 fallback.
  await flagReversalShortfall(target, reversal, !openSession, dbSession)
  const movement = new CashMovement({
    supplier: reversal.supplier,
    session: target._id,
    account: target.account,
    currency: target.currency,
    date: reversal.date,
    direction: bookcarsTypes.CashMovementDirection.Out,
    amount: reversal.amount,
    source: bookcarsTypes.CashMovementSource.RentalPayment,
    status: 'confirmed',
    idempotencyKey: reversal.idempotencyKey ? `cash-${reversal.idempotencyKey}` : undefined,
    rentalPayment: reversal._id,
    purpose: reversal.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
    reference: reversal.reference,
    note: reversal.note,
    actor: reversal.actor,
    unattributedReversal: !openSession,
  })
  await movement.save(dbSession ? { session: dbSession } : undefined)
  reversal.cashSession = target._id
  await reversal.save(dbSession ? { session: dbSession } : undefined)
  return movement
}

// Wave 2.6 — the bank mirror of linkReversalCashMovement: a reversed
// wire payment hands the money back, so the Bank session needs its
// compensating Out movement (linked to the reversal row). Best-effort:
// the reversal already posted.
const linkReversalBankMovement = async (
  original: env.RentalPayment,
  reversal: env.RentalPayment,
  dbSession?: mongoose.ClientSession,
): Promise<env.CashMovement | null> => {
  if (original.method !== bookcarsTypes.RentalPaymentMethod.BankTransfer) {
    return null
  }
  // R9-11 — a Charge credit never entered a bank session
  // (linkLedgerBankPayment early-returns for purpose Charge): its
  // reversal must not post a phantom Out either.
  if (original.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
    return null
  }
  const originalMovementQuery = CashMovement.findOne({ rentalPayment: original._id })
  if (dbSession) {
    originalMovementQuery.session(dbSession)
  }
  const originalMovement = await originalMovementQuery
  // F-01 / audit-fix 2026-11-24 — the original payment may have no
  // linked movement (it posted while no session was open and landed in
  // unlinkedCashPayments). The reversal must still post its compensating
  // movement: fall back to the latest open session for the account,
  // exactly as the closed-original-session case already does. Only when
  // no open session exists at all is the movement dropped (logged below).
  const openSessionQuery = originalMovement ? CashSession.findOne({
    _id: originalMovement.session,
    supplier: original.supplier,
    status: bookcarsTypes.CashSessionStatus.Open,
  }) : null
  if (dbSession && openSessionQuery) {
    openSessionQuery.session(dbSession)
  }
  const openSession = openSessionQuery ? await openSessionQuery : null
  const target = openSession || await findOpenCashSession({
    supplier: original.supplier,
    account: bookcarsTypes.CashAccountType.Bank,
    preferredLocationId: originalMovement?.location?.toString(),
    bookingId: originalMovement?.location ? undefined : original.booking,
    dbSession,
  })
  // GH-33 - the fallback is a heuristic, not a true link: the reversal's
  // compensating movement lands in the latest open session, which may not
  // be the session that took the money. Log it loudly so the attribution
  // is visible; the true fix is the relink pass, not this log.
  if (!openSession && target) {
    logger.warn(`[ledger.linkReversalBankMovement] Original bank payment ${original._id.toString()} has no linked movement; reversal ${reversal._id.toString()} compensating in latest open session ${target._id.toString()} (opened ${target.openedAt?.toISOString()})`)
  }
  if (!target) {
    logger.error(`[ledger.linkReversalBankMovement] No open bank session for supplier ${original.supplier.toString()}; bank reversal ${reversal._id.toString()} recorded without a bank movement`)
    return null
  }
  if (target.currency !== reversal.currency) {
    logger.error(`[ledger.linkReversalBankMovement] Bank session currency ${target.currency} does not match reversal currency ${reversal.currency}; bank reversal ${reversal._id.toString()} recorded without a bank movement`)
    return null
  }
  // R8-10 — same shortfall flag and unattributed mark as the cash mirror.
  await flagReversalShortfall(target, reversal, !openSession, dbSession)
  const movement = new CashMovement({
    supplier: reversal.supplier,
    session: target._id,
    account: target.account,
    currency: target.currency,
    date: reversal.date,
    direction: bookcarsTypes.CashMovementDirection.Out,
    amount: reversal.amount,
    source: bookcarsTypes.CashMovementSource.RentalPayment,
    status: 'confirmed',
    idempotencyKey: reversal.idempotencyKey ? `bank-${reversal.idempotencyKey}` : undefined,
    rentalPayment: reversal._id,
    purpose: reversal.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
    reference: reversal.reference,
    note: reversal.note,
    actor: reversal.actor,
    unattributedReversal: !openSession,
  })
  await movement.save(dbSession ? { session: dbSession } : undefined)
  reversal.bankSession = target._id
  await reversal.save(dbSession ? { session: dbSession } : undefined)
  return movement
}

// R11-N11 / R8-23 / R13-DATA-02 — the replay identity check, shared
// by the findOne branch and the E11000 rescue in postWithinSession:
// the same key + the same payload (booking, currency, amount,
// purpose, direction, method, source, calendar day — matched below)
// is a replay of the original row; anything else under the same key
// is a conflicting write (409 DUPLICATE_IDEMPOTENCY_KEY). Defaults
// match the insert below (Credit / Manual). The date is compared by
// CALENDAR DAY, not by millisecond: the established replay test
// (cancelRefundWorkflow, M4) and any real client re-mint `new Date()`
// on the retry, so an exact timestamp would 409 a legitimate replay;
// a payment's date is a business day, and a replay dated a different
// day is a different payment. R7-23 on the cash side keeps its exact
// comparison — its replay tests send a fixed date.
export const isReplayOf = (
  existing: env.RentalPayment,
  input: PostRentalPaymentInput,
  bookingId: mongoose.Types.ObjectId,
  currency: string,
  amount: number,
  purpose: bookcarsTypes.RentalPaymentPurpose,
): boolean => {
  const existingPurpose = existing.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
  const existingAmount = normalizeLedgerAmount(existing.amount, existing.currency || currency)
  const existingDirection = existing.direction || bookcarsTypes.RentalPaymentDirection.Credit
  const existingSource = existing.source || bookcarsTypes.RentalPaymentSource.Manual
  const replayDirection = input.direction || bookcarsTypes.RentalPaymentDirection.Credit
  const replaySource = input.source || bookcarsTypes.RentalPaymentSource.Manual
  const sameDay = (a: Date, b: Date) => a.getUTCFullYear() === b.getUTCFullYear()
    && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate()
  return existing.booking.toString() === bookingId.toString()
    && existing.currency === currency
    && existingAmount === amount
    && existingPurpose === purpose
    && existingDirection === replayDirection
    && existing.method === input.method
    && existingSource === replaySource
    && sameDay(new Date(existing.date), new Date(input.date))
}

// F6 / W3 C-7 — a replayed posting also repairs its drawer link: a
// cash payment posted while no session was open links now that one
// is. Best-effort, as below. (Wave 2.6: same repair for a
// bank-transfer payment into the open Bank session.)
// GA5 - a replayed posting also repairs its invoice link.
// R7-04 — inside the transaction: pass the session so the recompute
// reads the uncommitted payment instead of 0.
const repairReplayLinks = async (existing: env.RentalPayment, session?: mongoose.ClientSession): Promise<void> => {
  try {
    await linkLedgerCashPayment(existing, session)
  } catch (err) {
    logger.error(`[ledger.postWithinSession] Cash payment ${existing._id.toString()} replayed but could not be linked to a cash session`, err)
  }
  try {
    await linkLedgerBankPayment(existing, session)
  } catch (err) {
    logger.error(`[ledger.postWithinSession] Bank payment ${existing._id.toString()} replayed but could not be linked to a bank session`, err)
  }
  try {
    await linkPostedRentPaymentToInvoice(existing, session)
  } catch (err) {
    logger.error(`[ledger.postWithinSession] Rent payment ${existing._id.toString()} replayed but could not be linked to the invoice`, err)
  }
}

const postWithinSession = async (input: PostRentalPaymentInput, session?: mongoose.ClientSession) => {
  const bookingId = new mongoose.Types.ObjectId(input.bookingId)
  const bookingQuery = Booking.findOne({ _id: bookingId, ...(input.supplierId ? { supplier: input.supplierId } : {}) })
    .select('_id supplier price car status expireAt financialSnapshot ledgerVersion deletedAt')
  if (session) {
bookingQuery.session(session)
}
  const booking = await bookingQuery
  // GA-PAR-22: no new money may move against a trashed contract —
  // restore the booking first (design §5.5 mutation wall).
  if (booking?.deletedAt) {
    throw new LedgerError('TRASHED', 'TRASHED: This booking is trashed and cannot be modified. Restore it first.')
  }
  // GAP-C1/M1 — a pay-later (Pending) booking carries `expireAt` as its
  // hold window, not as a temporary-checkout marker: money may be
  // posted against it. Only temporary (Void) and Cancelled bookings
  // refuse money here.
  if (!booking || [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled].includes(booking.status)) {
    throw new LedgerError('BOOKING_NOT_FOUND', 'Rental contract not found')
  }

  const purpose = input.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
  if (!Object.values(bookcarsTypes.RentalPaymentPurpose).includes(purpose)) {
    throw new LedgerError('INVALID_PURPOSE', 'Invalid payment purpose')
  }
  const currency = (input.currency || booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  const expectedCurrency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
  if (currency !== expectedCurrency) {
    throw new LedgerError('INVALID_CURRENCY', `Payment currency must be ${expectedCurrency}`)
  }
  const amount = normalizeLedgerAmount(input.amount, currency)
  if (input.idempotencyKey) {
    const existingQuery = RentalPayment.findOne({ idempotencyKey: input.idempotencyKey })
    if (session) {
existingQuery.session(session)
}
    const existing = await existingQuery
    if (existing) {
      // R11-N11 — an identical replay is the INTENDED idempotent
      // behaviour, not a duplicate: the same key + the same payload
      // (booking, currency, amount, purpose, direction, method,
      // source, calendar day — matched in isReplayOf) returns the
      // original payment with 201, so a client retry after a dropped
      // response never double-posts. A MUTATED retry under the same
      // key throws DUPLICATE_IDEMPOTENCY_KEY below and answers 409.
      if (!isReplayOf(existing, input, bookingId, currency, amount, purpose)) {
        throw new LedgerError('DUPLICATE_IDEMPOTENCY_KEY', 'Idempotency key is already used for another payment')
      }
      await repairReplayLinks(existing, session)
      return existing
    }
  }
  const recorded = normalizeLedgerAmount(await getRecordedPurposeTotal(bookingId, purpose, session), currency)
  // F6 / W3 P-7 — the cap comes from purposeCap (snapshot, else the
  // booking's own car deposit for legacy bookings — never a silent 0).
  const purposeTotal = await purposeCap(booking, purpose, session)
  const remaining = remainingLedgerBalance(purposeTotal, recorded, currency)
  const direction = input.direction || bookcarsTypes.RentalPaymentDirection.Credit
  // F6 / W3 P-8 — a manual debit is validated against what was
  // RECORDED, not what remains: it must not drive the purpose total
  // below zero (a credit is validated against the remaining cap, as
  // before). `recorded` is the signed net (debits count negative), so
  // amount <= recorded is exactly "the total stays >= 0".
  if (direction === bookcarsTypes.RentalPaymentDirection.Debit) {
    if (amount <= 0 || toMinorUnits(amount, currency) > toMinorUnits(recorded, currency)) {
      throw new LedgerError('OVERPAYMENT', purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
        ? 'Debit exceeds the recorded refundable deposit total'
        : purpose === bookcarsTypes.RentalPaymentPurpose.Charge || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
          ? 'Debit exceeds the recorded charge total'
          : 'Debit exceeds the recorded rental total')
    }
  } else if (amount <= 0 || toMinorUnits(amount, currency) > toMinorUnits(remaining, currency)) {
    throw new LedgerError('OVERPAYMENT', purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
      ? (purposeTotal <= 0
        ? 'No refundable deposit is recorded for this booking (no snapshot and no car deposit)'
        : 'Payment exceeds the refundable deposit allowance')
      : purpose === bookcarsTypes.RentalPaymentPurpose.Charge || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
        ? 'Payment exceeds the approved charge total still payable (cash-paid or rent-overpaid charges cannot be collected again)'
        : 'Payment exceeds the remaining rental balance')
  }

  const payment = new RentalPayment({
    supplier: booking.supplier,
    booking: bookingId,
    date: input.date,
    amount,
    currency,
    method: input.method,
    purpose,
    direction: input.direction || bookcarsTypes.RentalPaymentDirection.Credit,
    source: input.source || bookcarsTypes.RentalPaymentSource.Manual,
    status: input.status || bookcarsTypes.RentalPaymentStatus.Posted,
    idempotencyKey: input.idempotencyKey,
    providerReference: input.providerReference,
    actor: input.actorId,
    settledAt: (input.status || bookcarsTypes.RentalPaymentStatus.Posted) === bookcarsTypes.RentalPaymentStatus.Posted ? input.date : undefined,
    // F2 / W4 GAP-10 — provider-settled leg, stored alongside the
    // base-currency posting so provider settlement reconciles exactly.
    settledAmount: input.settledAmount,
    settledCurrency: input.settledCurrency,
    fxRate: input.fxRate,
    fxSource: input.fxSource,
    fxAt: input.fxAt,
    reference: input.reference,
    note: input.note,
  })
  try {
    await payment.save(session ? { session } : undefined)
  } catch (err) {
    // R13-DATA-02 — the concurrent-miss race: two posts with the same
    // key can both miss the findOne above (withBookingLock is
    // process-local and per-booking, so a cross-process — or
    // cross-booking — pair races past it), and the loser hits the
    // unique sparse index at save. Re-read (committed state, no
    // session — the winner's row is in another transaction) and apply
    // the SAME replay check: identical → return the winner's row
    // (201 path); mutated → DUPLICATE_IDEMPOTENCY_KEY (409). Any
    // other 11000, or no row found yet, rethrows.
    if (isDuplicateKeyError(err) && input.idempotencyKey) {
      const raced = await RentalPayment.findOne({ idempotencyKey: input.idempotencyKey })
      if (raced) {
        if (isReplayOf(raced, input, bookingId, currency, amount, purpose)) {
          await repairReplayLinks(raced, session)
          return raced
        }
        throw new LedgerError('DUPLICATE_IDEMPOTENCY_KEY', 'Idempotency key is already used for another payment')
      }
    }
    throw err
  }
  // F6 / W3 C-7 — a posted cash payment enters the drawer as a linked
  // movement. Best-effort by design: the ledger posting already
  // succeeded, and a linkage failure (no open session, currency
  // mismatch) must never refuse posted money — the payment stays
  // unlinked and visible in the journal reconciliation instead.
  // (Wave 2.6: a posted bank-transfer payment links the same way into
  // the open Bank session.)
  try {
    await linkLedgerCashPayment(payment, session)
  } catch (err) {
    logger.error(`[ledger.postWithinSession] Cash payment ${payment._id.toString()} posted but could not be linked to a cash session`, err)
  }
  try {
    await linkLedgerBankPayment(payment, session)
  } catch (err) {
    logger.error(`[ledger.postWithinSession] Bank payment ${payment._id.toString()} posted but could not be linked to a bank session`, err)
  }
  // GA5 - a posted rent payment belongs on the booking
  // issued invoice (paidAmount only moved via the manual link
  // before, so ledger postings never reached the invoice).
  // Best-effort, as the drawer links above: the posting
  // already succeeded.
  // R7-04 — inside the transaction: pass the session so the
  // recompute reads the uncommitted payment instead of 0.
  try {
    await linkPostedRentPaymentToInvoice(payment, session)
  } catch (err) {
    logger.error(`[ledger.postWithinSession] Rent payment ${payment._id.toString()} posted but could not be linked to the invoice`, err)
  }
  return payment
}

export const postRentalPayment = async (input: PostRentalPaymentInput) => {
  const bookingId = input.bookingId.toString()
  const payment = await withBookingLock(bookingId, async () => {
    if (input.session) {
return postWithinSession(input, input.session)
}
    if (supportsTransactions()) {
return mongoose.connection.transaction((session) => postWithinSession(input, session))
}
    return postWithinSession(input)
  })
  // GH-17 — the stored isPayedInFull flag follows the ledger. Only when
  // this call owned the transaction: a caller-supplied session means the
  // posting is still inside the caller's transaction (checkout
  // finalisation, deposit settlement), and the sync must run after it
  // commits. Best-effort: the posting already succeeded.
  if (!input.session) {
    try {
      await syncBookingPaidInFull(bookingId)
    } catch (err) {
      logger.error(`[ledger.postRentalPayment] Payment ${payment._id.toString()} posted but isPayedInFull could not be synced`, err)
    }
  }
  return payment
}

/**
 * Confirm a pending payment entry. The entries that stay pending are the
 * approval-gated ones (Q15, owner decision 2026-11-21, dropped the
 * four-eyes rule for ordinary counter-agent rental entries: they post
 * immediately like every other recorder's); a counter agent still never
 * confirms a pending entry (owner decision 1.5, GA-P10-DECISIONS-01:
 * confirmation is accountant-or-above work). Whether decision 1.5's
 * pending rule also still covers the cash drawer is the open R8-33 /
 * decision-7 ruling — no behaviour change here until it is ruled.
 * Pending entries never counted toward recorded totals, so confirmation
 * re-validates the purpose allowance before posting.
 */
export const confirmRentalPayment = async (input: {
  paymentId: mongoose.Types.ObjectId | string
  actorId?: mongoose.Types.ObjectId | string
  // R16 P2-6 — confirm-time received-amount correction, WhatsApp
  // claims only: the bank may deliver less (fees / partial arrival)
  // than the customer declared. The declared figure stays in the
  // note audit; the cap re-validation below runs on the corrected
  // amount. Generic pending entries keep the edit path instead.
  amount?: number
}) => {
  const initial = await RentalPayment.findById(input.paymentId).select('booking')
  if (!initial) {
    throw new LedgerError('INVALID_CONFIRMATION', 'Payment not found')
  }
  return withBookingLock(initial.booking.toString(), async () => {
    const payment = await RentalPayment.findById(input.paymentId)
    if (!payment || payment.status !== bookcarsTypes.RentalPaymentStatus.Pending) {
      throw new LedgerError('INVALID_CONFIRMATION', 'Only a pending payment entry can be confirmed')
    }
    const booking = await Booking.findById(payment.booking).select('_id price car supplier financialSnapshot deletedAt status')
    if (!booking) {
      throw new LedgerError('BOOKING_NOT_FOUND', 'Rental contract not found')
    }
    // GA-PAR-22: a pending payment on a trashed contract cannot be
    // confirmed into posted money — restore the booking first.
    if (booking.deletedAt) {
      throw new LedgerError('TRASHED', 'TRASHED: This booking is trashed and cannot be modified. Restore it first.')
    }
    // R7-06 — mirror postWithinSession: a pending entry on a Void or
    // Cancelled booking must not confirm into Posted money (a pay-later
    // hold that expired, or a booking staff cancelled, after the entry
    // was recorded). The correction path is delete (Pending entries are
    // deletable) or re-record against a live booking.
    if ([bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled].includes(booking.status)) {
      throw new LedgerError('BOOKING_NOT_FOUND', 'Rental contract not found')
    }
    const purpose = payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
    const currency = (payment.currency || env.BASE_CURRENCY).toUpperCase()
    const isWhatsAppClaim = payment.source === bookcarsTypes.RentalPaymentSource.WhatsApp
    let effectiveAmount = payment.amount
    if (input.amount !== undefined) {
      if (!isWhatsAppClaim || !Number.isFinite(input.amount) || input.amount <= 0) {
        throw new LedgerError('INVALID_CONFIRMATION', 'A received-amount correction is only accepted for a WhatsApp claim, as a positive amount')
      }
      effectiveAmount = normalizeLedgerAmount(input.amount, currency)
    }
    const recorded = normalizeLedgerAmount(await getRecordedPurposeTotal(payment.booking, purpose), currency)
    // F6 / W3 P-7 — same shared cap as posting (snapshot, else the
    // booking's own car deposit for legacy bookings).
    const purposeTotal = await purposeCap(booking, purpose)
    const remaining = remainingLedgerBalance(purposeTotal, recorded, currency)
    // F6 / W3 P-8 — a pending debit confirms against the recorded total
    // (must not drive the purpose total below zero); a pending credit
    // confirms against the remaining cap, as before. A debit can only
    // be pending when an accountant recorded it (counter agents cannot
    // record debits), but the check is the same either way.
    if (payment.direction === bookcarsTypes.RentalPaymentDirection.Debit) {
      if (toMinorUnits(normalizeLedgerAmount(effectiveAmount, currency), currency) > toMinorUnits(recorded, currency)) {
        throw new LedgerError('OVERPAYMENT', purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
          ? 'Confirming this debit would exceed the recorded refundable deposit total'
          : purpose === bookcarsTypes.RentalPaymentPurpose.Charge || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
            ? 'Confirming this debit would exceed the recorded charge total'
            : 'Confirming this debit would exceed the recorded rental total')
      }
    } else if (toMinorUnits(normalizeLedgerAmount(effectiveAmount, currency), currency) > toMinorUnits(remaining, currency)) {
      throw new LedgerError('OVERPAYMENT', purpose === bookcarsTypes.RentalPaymentPurpose.Deposit && purposeTotal <= 0
        ? 'No refundable deposit is recorded for this booking (no snapshot and no car deposit)'
        : purpose === bookcarsTypes.RentalPaymentPurpose.Charge || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
          ? 'Confirming this entry would exceed the approved charge total still payable'
          : 'Confirming this entry would exceed the remaining balance')
    }
    // WhatsApp flow hardening: claim the Pending -> Posted flip
    // atomically, so two staff confirming the same entry at once
    // (double click, two tabs, two processes) can never both post it.
    // The loser gets INVALID_CONFIRMATION, exactly like a late retry.
    // R16 P2-6 — a WhatsApp claim settles when staff confirm receipt,
    // not on the declaration date (payment.date / createdAt keep the
    // declared-at fact); bank-session linking reads settledAt.
    const confirmedAt = new Date()
    const amountCorrected = effectiveAmount !== payment.amount
    const claimed = await RentalPayment.findOneAndUpdate(
      { _id: payment._id, status: bookcarsTypes.RentalPaymentStatus.Pending },
      {
        $set: {
          status: bookcarsTypes.RentalPaymentStatus.Posted,
          settledAt: isWhatsAppClaim ? confirmedAt : payment.date,
          confirmedBy: input.actorId ? new mongoose.Types.ObjectId(input.actorId) : undefined,
          confirmedAt,
          ...(amountCorrected
            ? {
              amount: effectiveAmount,
              note: `${payment.note ? `${payment.note} — ` : ''}Declared ${payment.amount} ${currency}, received ${effectiveAmount} ${currency} (corrected at confirmation)`.slice(0, 1000),
            }
            : {}),
        },
      },
      { new: true },
    )
    if (!claimed) {
      throw new LedgerError('INVALID_CONFIRMATION', 'Only a pending payment entry can be confirmed')
    }
    payment.status = claimed.status
    payment.settledAt = claimed.settledAt
    payment.confirmedBy = claimed.confirmedBy
    payment.confirmedAt = claimed.confirmedAt
    payment.amount = claimed.amount
    payment.note = claimed.note
    // F6 / W3 C-7 — a confirmed cash entry enters the drawer now (it
    // never counted while pending). Best-effort: the confirmation
    // already succeeded. (Wave 2.6: same for a confirmed bank entry
    // into the open Bank session.)
    try {
      await linkLedgerCashPayment(payment)
    } catch (err) {
      logger.error(`[ledger.confirmRentalPayment] Payment ${payment._id.toString()} confirmed but could not be linked to a cash session`, err)
    }
    try {
      await linkLedgerBankPayment(payment)
    } catch (err) {
      logger.error(`[ledger.confirmRentalPayment] Payment ${payment._id.toString()} confirmed but could not be linked to a bank session`, err)
    }
    // GA5 - a pending rent entry confirmed into posted money joins
    // the issued invoice the same way a fresh posting does.
    try {
      await linkPostedRentPaymentToInvoice(payment)
    } catch (err) {
      logger.error(`[ledger.confirmRentalPayment] Payment ${payment._id.toString()} confirmed but could not be linked to the invoice`, err)
    }
    // Keep linked invoices in step with the ledger (GAQ12B2-D2): the
    // reversal path already recomputes them; confirmation must too, or
    // an invoice linked while the payment was pending keeps a stale
    // paidAmount after the payment posts.
    const linkedInvoices = await Invoice.find({ payments: payment._id }).select('_id')
    for (const invoice of linkedInvoices) {
      await recomputeInvoicePayment(invoice._id)
    }
    // F3 / W1 #3: confirming a pending entry is a manual/cash collection
    // becoming posted money — the booking's payment status follows the
    // ledger (Pending → Paid, Deposit → PaidInFull). Best-effort: the
    // confirmation itself already succeeded, so a sync failure (e.g. the
    // car's dates are now taken) is logged, not thrown — staff can retry
    // the confirmation from the booking once the conflict is resolved.
    try {
      await refreshBookingPaymentStatus(payment.booking)
    } catch (err) {
      logger.error(`[ledger.confirmRentalPayment] Payment ${payment._id.toString()} confirmed but booking payment status could not be refreshed`, err)
    }
    return payment
  })
}

// R16 P2-3 — a booking that ends (staff cancel, no-show, hold expiry,
// bulk status flip) while a WhatsApp claim is still Pending orphans
// the claim: the transfer may have arrived, so it must not silently
// stay confirmable-pending nor be mislabelled rejected. Flip it to
// the explicit RefundOwed state; it stays in the WhatsApp queue until
// staff clear it with a reason after refunding. Best-effort by
// design: a flagging failure logs, never fails the terminal action —
// the queue also surfaces terminal-booking claims as needs-review.
export const flagWhatsAppClaimsRefundOwed = async (
  bookingId: mongoose.Types.ObjectId | string,
  reason: string,
): Promise<number> => {
  try {
    const result = await RentalPayment.updateMany(
      {
        booking: new mongoose.Types.ObjectId(bookingId),
        source: bookcarsTypes.RentalPaymentSource.WhatsApp,
        status: bookcarsTypes.RentalPaymentStatus.Pending,
      },
      {
        $set: {
          status: bookcarsTypes.RentalPaymentStatus.RefundOwed,
          refundOwedAt: new Date(),
          refundOwedReason: reason.slice(0, 1000),
        },
      },
    )
    if (result.modifiedCount > 0) {
      logger.info(`[ledger.flagWhatsAppClaimsRefundOwed] ${result.modifiedCount} WhatsApp claim(s) on booking ${bookingId} flagged refund-owed: ${reason}`)
    }
    return result.modifiedCount
  } catch (err) {
    logger.error(`[ledger.flagWhatsAppClaimsRefundOwed] Failed to flag WhatsApp claims on booking ${bookingId}`, err)
    return 0
  }
}

export const postProviderPayment = (input: Omit<PostRentalPaymentInput, 'method' | 'source'> & { provider: 'stripe' | 'paypal' }) =>
  postRentalPayment({
    ...input,
    method: bookcarsTypes.RentalPaymentMethod.Card,
    source: input.provider === 'stripe' ? bookcarsTypes.RentalPaymentSource.Stripe : bookcarsTypes.RentalPaymentSource.PayPal,
  })

/**
 * F3 / W1 #3 — derive the booking's payment status from the ledger.
 *
 * A pay-later / walk-in cash booking can never reach `Paid` through the
 * payment-status lock (update/updateStatus refuse it, create refuses it),
 * and posting a RentalPayment never touched `booking.status`. This is the
 * ADR-001-compliant shape of the missing step: the status is DERIVED from
 * posted collections, never trusted from an operator-supplied value.
 * `Pending`/`Reserved` with nothing outstanding becomes `Paid`;
 * `Deposit` with nothing outstanding becomes `PaidInFull`. The reverse
 * also holds (Wave 1.6): a `Paid`/`PaidInFull` booking with an
 * outstanding balance again falls back to `Deposit` when the deposit is
 * paid in full, else to `Pending` (R13-PAY-04 — rent paid, deposit due),
 * so the label can never claim 'paid' while money is owed. A booking
 * whose dates are now taken by another (reserving) booking cannot be
 * confirmed into a reserving status: the conflict is reported
 * (`conflict: true`) and the status is left untouched — the payment stays
 * posted and staff can retry the confirmation after resolving the
 * conflict. Provider finalisation never calls this (it sets the status
 * itself inside its transaction); only the manual/cash paths do.
 *
 * @param {mongoose.Types.ObjectId | string} bookingId
 * @returns {Promise<{ status: bookcarsTypes.BookingStatus, updated: boolean, outstandingBalance: number, currency: string, postedRent: number, depositPaid: number, conflict: boolean }>}
 */
// Audit-fix 2026-11-24 (F-02) — the refresh outcome, including the
// blocking reason when a conflict refuses the flip (e.g. an overdue
// maintenance schedule). Callers surface `conflictReason` to the
// manager instead of silently leaving the booking unconfirmed.
export type BookingPaymentStatusRefresh = {
  status: bookcarsTypes.BookingStatus
  updated: boolean
  conflict: boolean
  conflictReason?: string
  outstandingBalance: number
  currency: string
  postedRent: number
  depositPaid: number
}

/**
 * R13-LIFE-08 — the default payment deadline (user decision 7 Dec 2026):
 * 7 days before pickup; within 7 days, due at pickup (never before
 * it - opfix26 B, see utils/paymentDue.ts).
 * Shared by confirmReservation (staff confirm), finalizePaidCheckoutBooking
 * (provider-paid checkout) and refreshBookingPaymentStatus (ledger
 * refresh): every Draft -> Confirmed transition stamps it when none is
 * set, so a payment-confirmed booking with an outstanding balance gets
 * the 48h escalation / deadline flag (NEW-P2-02). The deadline is a
 * staff-queue trigger, never an auto-release: at the deadline the hold
 * surfaces on the confirmed-unpaid list + reminder, and a human decides.
 * REVERSIBLE DEFAULT — change PAYMENT_DUE_DAYS_BEFORE_PICKUP below (and
 * the matching comment on the Booking model) to change the default.
 */
export { PAYMENT_DUE_DAYS_BEFORE_PICKUP, defaultPaymentDueBy, effectivePaymentDueBy, isPaymentOverdue } from './paymentDue'
/**
 * NEW-P2-03 — Rent-purpose debits posted on/after a date: the money
 * already sent back for an overpaid completion. The pending-refunds
 * list + chase shrink an overpaid row by this figure, so the row drops
 * out once the full disposition amount is back with the customer.
 * Only debits on/after the disposition's recordedAt count: earlier
 * debits are already netted inside the receivable's overpaidAmount
 * the disposition froze at completion.
 */
export const getRentDebitsSince = async (bookingId: mongoose.Types.ObjectId | string, since: Date): Promise<number> => {
  const rows = await RentalPayment.aggregate<{ total: number }>([
    {
      $match: {
        booking: new mongoose.Types.ObjectId(bookingId),
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
        direction: bookcarsTypes.RentalPaymentDirection.Debit,
        createdAt: { $gte: since },
        $or: postedStatusOr,
      },
    },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ])
  return Number(rows[0]?.total || 0)
}

export const refreshBookingPaymentStatus = async (bookingId: mongoose.Types.ObjectId | string): Promise<BookingPaymentStatusRefresh> => {
  const booking = await Booking.findById(bookingId)
  if (!booking) {
    throw new LedgerError('BOOKING_NOT_FOUND', 'Rental contract not found')
  }
  if (booking.deletedAt) {
    throw new LedgerError('TRASHED', 'TRASHED: This booking is trashed and cannot be modified. Restore it first.')
  }
  const receivable = await getContractReceivable(booking)
  const base = {
    outstandingBalance: receivable.outstandingBalance,
    currency: receivable.currency,
    postedRent: receivable.postedPayments,
    depositPaid: receivable.depositPayments,
  }
  // R4-02 / R3-01 follow-on — a Void hold is provider-paid but
  // unconfirmed: the ledger has no legs (finalisation posts them only
  // after the availability save succeeds), so the upgrade leg below
  // can never confirm it — it returns updated:false, which the admin
  // UI reports as a successful retry. Re-run the single-booking
  // reconcile instead (same verify -> finalise -> refund sequence the
  // sweeper runs): the provider state is re-verified, so a booking
  // whose payment was refunded meanwhile is never finalised on stale
  // proof. A Void booking without a provider reference or snapshot
  // (e.g. a voided pay-later hold) is not a provider hold: it falls
  // through to the existing logic, which returns updated:false.
  // Dynamic import: checkoutSweeper reaches bookingController (via
  // checkoutReconciliation), so a static import would cycle.
  if (booking.status === bookcarsTypes.BookingStatus.Void
    && booking.financialSnapshot
    && (booking.sessionId?.startsWith('cs_') || booking.paymentIntentId || booking.paypalOrderId)) {
    const { reconcileOneVoidBooking } = await import('./checkoutSweeper.js')
    const { outcome, detail } = await reconcileOneVoidBooking(booking, new Date())
    if (outcome === 'finalized' || outcome === 'already-finalized' || outcome === 'refunded') {
      // The hold resolved: finalised (legs posted, status moved) or
      // refunded (money returned, hold extension cleared). Re-read
      // the booking and the ledger so the returned figures are
      // post-reconcile; the row leaves the paid-unconfirmed queue.
      const fresh = await Booking.findById(bookingId)
      const freshReceivable = fresh ? await getContractReceivable(fresh) : receivable
      return {
        status: fresh?.status ?? booking.status,
        updated: true,
        outstandingBalance: freshReceivable.outstandingBalance,
        currency: freshReceivable.currency,
        postedRent: freshReceivable.postedPayments,
        depositPaid: freshReceivable.depositPayments,
        conflict: false,
      }
    }
    const conflictReason = outcome === 'held'
      ? (detail || 'Paid but unfinalisable: the confirmation conflicts (e.g. the car is blocked or its dates are taken)')
      : outcome === 'refund-failed'
        ? (detail || 'Provider refund failed; needs manual review')
        : outcome === 'provider-error'
          ? (detail || 'Provider unreachable; the hold was preserved for review')
          : outcome === 'skipped'
            ? 'No provider reference to verify'
            : 'Provider reports no payment for this booking'
    return { status: booking.status, updated: false, ...base, conflict: true, conflictReason }
  }
  // Upgrade leg (unchanged): Pending/Reserved with nothing outstanding
  // becomes Paid; Deposit with nothing outstanding becomes PaidInFull.
  const upgradeTarget = booking.status === bookcarsTypes.BookingStatus.Deposit
    ? bookcarsTypes.BookingStatus.PaidInFull
    : [bookcarsTypes.BookingStatus.Pending, bookcarsTypes.BookingStatus.Reserved].includes(booking.status)
      ? bookcarsTypes.BookingStatus.Paid
      : null
  // Downgrade leg (Wave 1.6) — the status must move DOWN when money
  // becomes owed again: a Paid/PaidInFull booking that gains an approved
  // charge, or a price increase, falls back to Deposit (deposit paid,
  // rent due).
  // R13-PAY-04 — the Deposit landing is earned, not assumed: it is used
  // only when the deposit is actually paid in full (depositPayments >=
  // refundableDeposit). A rent-paid / deposit-unpaid booking that gains
  // an outstanding balance falls back to Pending instead — "rent paid,
  // deposit due" — with hold semantics: the lifecycle stays Confirmed
  // and expireAt stays cleared (see the flip below), so the car is NOT
  // freed; the checkout sweeper only voids Pending bookings whose
  // expireAt has passed or that are still Draft holds, neither of which
  // applies here. The upgrade leg restores Paid once the balance (and
  // the deposit) clears. Deposit-free bookings (refundableDeposit 0)
  // keep the old behaviour: 0 >= 0.
  // R13-PAY-03 — an open Stripe dispute is money owed again too: the
  // chargeback claws the money back at Stripe while the ledger leg is
  // still Posted (the leg reverses only if the dispute is lost), so
  // the receivable still reads 0. The dispute flag is the downgrade
  // trigger here, and it also blocks the upgrade leg below — a
  // booking with an open dispute must never read Paid/PaidInFull.
  const disputeOpen = booking.disputeStatus === 'open'
  const downgrade = [bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull].includes(booking.status)
    && (receivable.outstandingBalance > 0 || disputeOpen)
    // R10-C09 — a Completed booking never downgrades: a post-completion
    // charge reopens the receivable (getContractReceivable counts it,
    // the chase covers it) but the contract's Paid label stands. The
    // GH-17 flag sync below still runs, so isPayedInFull follows the ledger.
    && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Completed
  const depositFullyPaid = receivable.depositPayments >= receivable.refundableDeposit
  const target = downgrade
    ? (depositFullyPaid ? bookcarsTypes.BookingStatus.Deposit : bookcarsTypes.BookingStatus.Pending)
    : upgradeTarget
  // Nothing outstanding, and either real money was posted or the contract
  // total is zero (a genuinely free booking confirms with no payment).
  // The outstanding check applies to the upgrade leg only: for the
  // downgrade leg, an outstanding balance is the trigger, not a refusal.
  const moneyPosted = receivable.postedPayments + receivable.depositPayments > 0
  const totalDue = receivable.rentalTotal + receivable.approvedCharges
  if (!target || (!downgrade && (receivable.outstandingBalance > 0 || disputeOpen || (!moneyPosted && totalDue > 0)))) {
    // GH-17 — the stored flag follows the ledger even when the status
    // does not move: a booking that gains an outstanding balance must
    // read unpaid, and a fully-paid one must read paid. An open
    // dispute reads unpaid too (R13-PAY-03 — the money is clawed
    // back at Stripe even though the ledger leg still stands).
    const paidInFull = receivable.outstandingBalance <= 0 && !disputeOpen
    if (booking.isPayedInFull !== paidInFull) {
      booking.isPayedInFull = paidInFull
      await booking.save()
    }
    return { status: booking.status, updated: false, ...base, conflict: false }
  }
  // F4 / W1 #5 — the pay-later half of the lifecycle middle: a
  // manual/cash confirmation that derives Paid/PaidInFull from the
  // ledger also moves the lifecycle Draft -> Confirmed, mirroring
  // the provider-finalisation producer. A zero-total booking
  // confirms the same way (nothing outstanding, nothing posted).
  const previousStatus = booking.status
  const previousLifecycle = booking.lifecycle
  const previousExpireAt = booking.expireAt
  // R6-21 — the hold stamp rides the same save: a confirming refresh
  // clears it, and a refused flip restores it.
  const previousReconciliationStatus = booking.reconciliationStatus
  const previousHoldDetail = booking.holdDetail
  const previousPaymentDueBy = booking.paymentDueBy
  // GH-17 — the ledger-derived flag rides on the same document, so the
  // saveBookingWithAvailability below persists status + flag together.
  // A conflict there throws before saving, so a refused flip leaves the
  // stored flag untouched (the ledger did not change either).
  // R13-PAY-03 — an open dispute reads unpaid (see the downgrade leg).
  booking.isPayedInFull = receivable.outstandingBalance <= 0 && !disputeOpen
  booking.status = target
  // GAP-C1/M1 — confirming a hold clears its hold window: a Paid /
  // PaidInFull booking must never carry `expireAt` (the TTL would
  // delete a paid booking, and trash refuses `expireAt`-set rows).
  booking.expireAt = undefined
  // R6-21 — a confirming refresh clears the hold stamp: the booking
  // leaves the paid-unconfirmed queue with its Paid status.
  booking.reconciliationStatus = undefined
  booking.holdDetail = undefined
  if (!booking.lifecycle || booking.lifecycle === bookcarsTypes.ContractLifecycle.Draft) {
    booking.lifecycle = bookcarsTypes.ContractLifecycle.Confirmed
  }
  // NEW-P2-02 (LIFE-08) — a Confirmed booking with an outstanding
  // balance needs its payment deadline, or the 48h escalation / past-due
  // flag never fires for it. The refresh confirms only when nothing is
  // outstanding, but a balance can appear later (approved charge, price
  // increase — the downgrade leg above), so stamp the default whenever
  // the booking is Confirmed and none is set; an explicit deadline is
  // never overwritten.
  if (booking.lifecycle === bookcarsTypes.ContractLifecycle.Confirmed && !booking.paymentDueBy) {
    booking.paymentDueBy = defaultPaymentDueBy(booking.from)
  }
  try {
    // Paid/PaidInFull reserve the car (a Pending hold reserves only
    // while its window is open), so this re-checks availability: a
    // conflicting booking refuses the flip.
    await saveBookingWithAvailability(booking)
  } catch (err) {
    if (err instanceof BookingConflictError) {
      logger.error(`[ledger.refreshBookingPaymentStatus] Booking ${booking._id.toString()} cannot be confirmed: the car is no longer available for the dates`, err)
      // NEW-06 — the conflict refuses the availability re-check,
      // but the money-derived fields (status, isPayedInFull,
      // lifecycle, expireAt) are still true: the payment posted,
      // the booking is paid. Persist them with a plain save (no
      // availability re-check — this save changes no dates, car or
      // locations), so a handed-over booking never sits Active with
      // status Pending while money is posted. The conflict is still
      // reported (conflict: true), so the caller still 409s with
      // reversalRequired and the handover gate still blocks.
      // W3ext fix #1 - the NEW-06 fallback save is scoped to a live
      // booking (previous lifecycle set and not Draft) with a pure
      // booking-vs-booking overlap (conflictingBookingId set). A Draft
      // hold (GH-32) must stay Pending in the paid-unconfirmed queue,
      // and a maintenance/document/version conflict (F7 M-4) must stay
      // Pending with its hold window - persisting the flip would
      // silently confirm a booking the gate refused.
      const isLiveBooking = !!previousLifecycle && previousLifecycle !== bookcarsTypes.ContractLifecycle.Draft
      const isPureOverlap = !!err.conflictingBookingId
      if (isLiveBooking && isPureOverlap) {
        try {
          await booking.save()
          return { status: target, updated: true, ...base, conflict: true, conflictReason: err.message }
        } catch (fallbackErr) {
          logger.error(`[ledger.refreshBookingPaymentStatus] Booking ${booking._id.toString()} conflict fallback save failed`, fallbackErr)
        }
      }
      booking.status = previousStatus
      booking.lifecycle = previousLifecycle
      booking.expireAt = previousExpireAt
      booking.reconciliationStatus = previousReconciliationStatus
      booking.holdDetail = previousHoldDetail
      booking.paymentDueBy = previousPaymentDueBy
      return { status: previousStatus, updated: false, ...base, conflict: true, conflictReason: err.message }
    }
    booking.status = previousStatus
    booking.lifecycle = previousLifecycle
    booking.expireAt = previousExpireAt
    booking.reconciliationStatus = previousReconciliationStatus
    booking.holdDetail = previousHoldDetail
    booking.paymentDueBy = previousPaymentDueBy
    throw err
  }
  return { status: target, updated: true, ...base, conflict: false }
}


/**
 * F1 / W3 P-5 — refund a provider payment at its provider before the books
 * are reversed, so the ledger and the provider agree. Stripe: the provider
 * reference is the PaymentIntent id. PayPal: the provider reference is the
 * order id, so the completed capture is resolved from the order first.
 * The idempotency key is stable per payment, so a retry after a crash
 * replays the same refund instead of refunding twice.
 *
 * @param {env.RentalPayment} original
 * @returns {Promise<string>} provider refund reference (refund id / capture id)
 */
/**
 * R7-07 — an already-refunded provider error is a successful refund,
 * not a failure (mirrors checkoutReconciliation's R6-10 rule, kept
 * local: ledger cannot import checkoutReconciliation without a cycle).
 * Stripe raises `charge_already_refunded`, or a message saying the
 * charge was already refunded; PayPal's already-refunded capture
 * error carries the same wording. The provider wording is "already
 * BEEN refunded" (see the R7-09 note in checkoutReconciliation) — the
 * pattern matches both forms.
 */
const isAlreadyRefundedError = (err: unknown): boolean => {
  const code = (err as { code?: unknown })?.code
  const message = err instanceof Error ? err.message : String(err || '')
  return code === 'charge_already_refunded' || /already (been )?refunded/i.test(message)
}

// R15-B2/B3 — the provider amount for reversing `reversalAmount`
// (booking/base currency) of a leg: ALWAYS explicit, ALWAYS in the
// charge/settled currency. A Full checkout posts rent + deposit legs
// under ONE intent/capture, so omitting the amount refunded the
// whole charge (rent + deposit) for a single-leg reversal, and
// passing the base-currency figure sent MAD units as charge-currency
// units. The settled leg prorates exactly (settledAmount x
// reversal/leg); without a settled leg the stored fxRate converts
// (foreign per 1 base: base x fxRate = foreign, the checkout
// convention). A legacy leg with neither settled fields nor a rate
// was charged in its own currency, so the amount stands as-is. A
// rate with no settled currency cannot name the charge currency —
// fail closed instead of refunding a wrong-currency figure.
export const providerRefundAmountForLeg = (
  original: { amount?: number, currency?: string, settledAmount?: number, settledCurrency?: string, fxRate?: number },
  reversalAmount: number,
): { amount: number, currency: string } => {
  const legAmount = Number(original.amount || 0)
  const settledCurrency = typeof original.settledCurrency === 'string' && original.settledCurrency.trim()
    ? original.settledCurrency.trim().toUpperCase()
    : undefined
  const settledAmount = Number(original.settledAmount)
  let amount: number
  let currency: string
  if (settledCurrency && Number.isFinite(settledAmount) && settledAmount > 0 && legAmount > 0) {
    amount = settledAmount * reversalAmount / legAmount
    currency = settledCurrency
  } else if (settledCurrency && Number.isFinite(Number(original.fxRate)) && Number(original.fxRate) > 0) {
    amount = reversalAmount * Number(original.fxRate)
    currency = settledCurrency
  } else if (Number.isFinite(Number(original.fxRate)) && Number(original.fxRate) > 0 && Number(original.fxRate) !== 1) {
    throw new LedgerError('REFUND_FAILED', 'Provider payment carries an FX rate but no settled currency; refund it in the provider dashboard first')
  } else {
    amount = reversalAmount
    currency = (original.currency || env.BASE_CURRENCY).toUpperCase()
  }
  const exponent = currencyExponent(currency)
  // R16 P3-4 — never force a 1-minor-unit floor: a prorated leg share
  // below half a minor unit rounds to 0, and refunding 1 minor unit
  // would return MORE than this leg's share (e.g. 1 cent on a
  // sub-cent EUR share, or 1 yen / 1 fils on 0-/3-exponent
  // currencies). A 0 result means "below the provider's smallest
  // unit" — refundProviderPayment records that explicitly instead of
  // calling the provider with an invented amount.
  const minor = toMinorUnits(amount, currency)
  return { amount: minor / (10 ** exponent), currency }
}

// R11-N01 — partial provider refund (D2): `reversalAmount` refunds
// only that much of the leg at the provider. R15-B2 — a whole-leg
// reversal passes the leg amount too: the provider amount is always
// explicit (see providerRefundAmountForLeg), never the whole charge.
// R15-B18 — the provider idempotency key is unique per reversal
// (the reversal's own idempotencyKey), so a second partial reversal
// of the same leg neither conflicts with nor replays the first.
const refundProviderPayment = async (original: env.RentalPayment, reversalAmount: number, reversalIdempotencyKey: string): Promise<string> => {
  if (!original.providerReference) {
    throw new LedgerError('INVALID_REVERSAL', 'Provider payment has no provider reference; refund it in the provider dashboard first')
  }
  const refundKey = `refund-reversal-${reversalIdempotencyKey}`
  const providerAmount = providerRefundAmountForLeg(original, reversalAmount)
  // R16 P3-4 — below one provider minor unit there is nothing the
  // provider can refund; record that outcome on the reversal instead
  // of forcing a 1-minor-unit refund larger than the leg's share.
  if (!(providerAmount.amount > 0)) {
    return `below-provider-minor-unit:${providerAmount.currency}`
  }
  try {
    if (original.source === bookcarsTypes.RentalPaymentSource.Stripe) {
      const stripeAPI = (await import('../payment/stripe.js')).default
      // R7-07 — a provider payment already refunded in the dashboard
      // (charge fully refunded) is a successful refund, not a
      // REFUND_FAILED: the money is already back, and the ledger pair
      // must still annul. A PARTIAL refund falls through to the
      // create below, which refunds this leg's explicit amount. A
      // throwing charge/intent read falls
      // through too — the create's own already-refunded handling
      // covers it.
      try {
        const intent = await stripeAPI.paymentIntents.retrieve(original.providerReference)
        const chargeId = typeof intent?.latest_charge === 'string' ? intent.latest_charge : intent?.latest_charge?.id
        if (chargeId) {
          const charge = await stripeAPI.charges.retrieve(chargeId)
          const refunded = Number(charge?.amount_refunded || 0)
          const total = Number(charge?.amount || 0)
          // Full refund only: a partial refund falls through to the
          // create below, which refunds this leg's explicit amount.
          if (charge?.refunded || (total > 0 && refunded >= total)) {
            return `already-refunded:${chargeId}`
          }
        }
      } catch (readErr) {
        logger.warn(`[ledger.refundProviderPayment] Could not read the charge for ${original.providerReference}; attempting the refund`, readErr)
      }
      try {
        const refund = await stripeAPI.refunds.create(
          { payment_intent: original.providerReference, amount: toMinorUnits(providerAmount.amount, providerAmount.currency) },
          { idempotencyKey: refundKey },
        )
        return refund.id
      } catch (refundErr) {
        if (isAlreadyRefundedError(refundErr)) {
          return `already-refunded:${original.providerReference}`
        }
        throw refundErr
      }
    }
    const paypal = await import('../payment/paypal.js')
    const order = await paypal.getOrder(original.providerReference)
    const payments = order?.purchase_units?.[0]?.payments
    const captures = payments?.captures || []
    // R7-07 — a PARTIALLY_REFUNDED capture is refundable too: the
    // call below refunds this leg's explicit amount. Only a fully
    // REFUNDED capture short-circuits as already-refunded.
    const capture = captures.find((c: { status?: string, id?: string }) => (c?.status === 'COMPLETED' || c?.status === 'PARTIALLY_REFUNDED') && c?.id)
    if (!capture) {
      const refundedCapture = captures.find((c: { status?: string, id?: string }) => c?.status === 'REFUNDED' && c?.id)
      if (refundedCapture) {
        return `already-refunded:${refundedCapture.id}`
      }
      throw new LedgerError('REFUND_FAILED', 'No completed PayPal capture found for this payment; refund it in the PayPal dashboard first')
    }
    try {
      // R15-B2/B3 — always the explicit leg amount in the settled
      // currency; the amount-less call refunded the whole capture.
      await paypal.refundCapture(capture.id, refundKey, {
        value: formatProviderAmount(providerAmount.amount, providerAmount.currency),
        currency_code: providerAmount.currency,
      })
    } catch (refundErr) {
      if (isAlreadyRefundedError(refundErr)) {
        return `already-refunded:${capture.id}`
      }
      throw refundErr
    }
    return capture.id
  } catch (err) {
    if (err instanceof LedgerError) {
      throw err
    }
    throw new LedgerError('REFUND_FAILED', `Provider refund failed: ${err instanceof Error ? err.message : 'Unknown error'}`)
  }
}

/**
 * R16 P3-5 — reversal replay identity, the reverseRentalPayment twin
 * of isReplayOf: the same idempotency key only replays when it names
 * the same reversal — same original payment, Debit direction, same
 * amount (an omitted amount means the whole original leg, exactly as
 * the first call computed it), same note (omitted = the default
 * "Reversal of <id>") and, when a date is supplied, the same calendar
 * day (a retry re-mints `new Date()`, so milliseconds never match;
 * a different day is a different reversal). Anything else under the
 * key is a conflicting write: 409 DUPLICATE_IDEMPOTENCY_KEY, never a
 * silent return of the first reversal.
 */
export const isReversalReplayOf = (
  existing: {
    reversedFrom?: mongoose.Types.ObjectId | string | null
    direction?: string
    amount?: number
    currency?: string
    note?: string
    date?: Date | string
  },
  input: { paymentId: mongoose.Types.ObjectId | string, amount?: number, note?: string, date?: Date },
  originalAmount?: number,
): boolean => {
  if (existing.reversedFrom?.toString() !== input.paymentId.toString()
    || existing.direction !== bookcarsTypes.RentalPaymentDirection.Debit) {
    return false
  }
  const expectedAmount = input.amount === undefined ? originalAmount : Number(input.amount)
  if (expectedAmount === undefined || !Number.isFinite(expectedAmount)) {
    return false
  }
  const currency = existing.currency || env.BASE_CURRENCY
  if (normalizeLedgerAmount(Number(existing.amount || 0), currency)
    !== normalizeLedgerAmount(expectedAmount, currency)) {
    return false
  }
  const expectedNote = input.note || `Reversal of ${input.paymentId.toString()}`
  if ((existing.note || '') !== expectedNote) {
    return false
  }
  if (input.date) {
    const a = new Date(existing.date as Date)
    const b = new Date(input.date)
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())
      || a.getUTCFullYear() !== b.getUTCFullYear()
      || a.getUTCMonth() !== b.getUTCMonth()
      || a.getUTCDate() !== b.getUTCDate()) {
      return false
    }
  }
  return true
}

export const reverseRentalPayment = async (input: {
  paymentId: mongoose.Types.ObjectId | string
  actorId?: mongoose.Types.ObjectId | string
  idempotencyKey: string
  date?: Date
  note?: string
  // R11-N01 — partial reversal (D2): reverse only `amount` of the leg;
  // the remainder stays Posted on the original leg, so kept rent keeps
  // counting as collected. Omitted reverses the whole leg, as before.
  amount?: number
  // Wave 2.4 — run the reversal inside the caller's transaction
  // (deposit settlement in complete()); omitted means the reversal
  // runs in its own transaction, as before.
  session?: mongoose.ClientSession
  // R13-PAY-03 — a lost Stripe dispute claws the money back at the
  // provider already: there is nothing left to refund, and a refund
  // attempt on a disputed charge fails at Stripe. The reversal still
  // annuls the ledger leg; providerRefundReference records the
  // dispute that took the money (pass it explicitly — the reversal
  // has no other provider reference for a clawback).
  skipProviderRefund?: boolean
  providerRefundReference?: string
}) => {
  const initial = await RentalPayment.findById(input.paymentId).select('booking')
  if (!initial) {
throw new LedgerError('INVALID_REVERSAL', 'Payment not found')
}
  const posted = await withBookingLock(initial.booking.toString(), async () => {
    const existingQuery = RentalPayment.findOne({ idempotencyKey: input.idempotencyKey })
    if (input.session) {
      existingQuery.session(input.session)
    }
    const existing = await existingQuery
    if (existing) {
      // R16 P3-5 — replay only on an identical reversal payload
      // (amount/note/date checked like isReplayOf); a reused key with
      // a different amount is a 409, not the first reversal.
      let originalAmount: number | undefined
      if (input.amount === undefined) {
        const originalForReplayQuery = RentalPayment.findById(input.paymentId).select('amount')
        if (input.session) {
          originalForReplayQuery.session(input.session)
        }
        const originalForReplay = await originalForReplayQuery.lean()
        originalAmount = originalForReplay ? Number(originalForReplay.amount) : undefined
      }
      if (isReversalReplayOf(existing, input, originalAmount)) {
        return existing
      }
      throw new LedgerError('DUPLICATE_IDEMPOTENCY_KEY', 'Idempotency key is already used for another payment')
    }
    const originalQuery = RentalPayment.findById(input.paymentId)
    if (input.session) {
      originalQuery.session(input.session)
    }
    const original = await originalQuery
    if (!original || original.status !== bookcarsTypes.RentalPaymentStatus.Posted
      || original.direction === bookcarsTypes.RentalPaymentDirection.Debit) {
      throw new LedgerError('INVALID_REVERSAL', 'Only a posted credit can be reversed')
    }
    // R11-N01 — partial reversal (D2): the amount must be a positive
    // part of the leg. The provider refund below refunds only that
    // much, and the remainder stays Posted on the original leg.
    const reversalAmount = input.amount === undefined ? Number(original.amount) : Number(input.amount)
    if (!Number.isFinite(reversalAmount) || reversalAmount <= 0 || reversalAmount > Number(original.amount)) {
      throw new LedgerError('INVALID_REVERSAL', 'Reversal amount must be greater than 0 and at most the payment amount')
    }
    const isPartialReversal = reversalAmount < Number(original.amount)
    // GA-PAR-22: a posted payment on a trashed contract cannot be
    // reversed — reversal is ledger movement against the contract,
    // so restore the booking first (same rule as charge decisions).
    const reversalBookingQuery = Booking.findById(original.booking).select('_id deletedAt')
    if (input.session) {
      reversalBookingQuery.session(input.session)
    }
    const reversalBooking = await reversalBookingQuery
    if (reversalBooking?.deletedAt) {
      throw new LedgerError('TRASHED', 'TRASHED: This booking is trashed and cannot be modified. Restore it first.')
    }
    // R15-B3 — repair a legacy leg whose settledAmount was never
    // shrunk by an earlier partial reversal (pre-fix partials shrank
    // only `amount`): prorating the stale settled figure would
    // over-refund at the provider. The stored rate names the
    // expected remaining settled figure (amount x fxRate); a settled
    // amount far above it is the unshrunk original, so the prior
    // reversals' settled shares come off it first.
    if (Number(original.settledAmount) > 0 && Number(original.fxRate) > 0) {
      const expectedSettled = Number(original.amount) * Number(original.fxRate)
      if (Number(original.settledAmount) > expectedSettled * 1.02 + 0.02) {
        const priorQuery = RentalPayment.find({
          reversedFrom: original._id,
          direction: bookcarsTypes.RentalPaymentDirection.Debit,
        }).select('settledAmount')
        if (input.session) {
          priorQuery.session(input.session)
        }
        const priorReversals = await priorQuery.lean()
        const priorSettled = priorReversals.reduce((sum, row) => sum + Number(row.settledAmount || 0), 0)
        if (priorSettled > 0) {
          original.settledAmount = Math.max(0, normalizeLedgerAmount(
            Number(original.settledAmount) - priorSettled,
            original.settledCurrency || original.currency || env.BASE_CURRENCY,
          ))
        }
      }
    }
    const reversalSettledAmount = isPartialReversal && Number.isFinite(Number(original.settledAmount)) && Number(original.amount) > 0
      ? normalizeLedgerAmount(
        Number(original.settledAmount) * reversalAmount / Number(original.amount),
        original.settledCurrency || original.currency || env.BASE_CURRENCY,
      )
      : original.settledAmount
    const reversalDate = input.date || new Date()
    // F1 / W3 P-5: reversing a Stripe/PayPal payment refunds the money at
    // the provider first. Without this the books net to zero while the
    // provider still holds the customer's money. A failed provider refund
    // refuses the reversal (REFUND_FAILED) — nothing is written.
    // R13-PAY-03 — a lost dispute is the exception: the provider already
    // took the money (chargeback), so there is nothing to refund and a
    // refund attempt on a disputed charge fails at Stripe. The leg still
    // annuls; the reference names the dispute that took the money.
    let refundProviderReference: string | undefined
    let refundedAt: Date | undefined
    if (input.skipProviderRefund) {
      refundProviderReference = input.providerRefundReference
      refundedAt = reversalDate
    } else if (original.source === bookcarsTypes.RentalPaymentSource.Stripe
      || original.source === bookcarsTypes.RentalPaymentSource.PayPal) {
      refundProviderReference = await refundProviderPayment(original, reversalAmount, input.idempotencyKey)
      refundedAt = reversalDate
    }
    const reversal = new RentalPayment({
      supplier: original.supplier,
      booking: original.booking,
      date: reversalDate,
      amount: reversalAmount,
      currency: original.currency,
      method: original.method,
      purpose: original.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      // Annulment semantics (GAQ12B2-D1): the original is flipped to
      // Reversed below, which already removes its credit from every
      // Posted-only signed sum (reports, contract receivable, recorded
      // totals). The compensating debit must therefore not itself be
      // Posted, or the pair would net to -amount instead of zero. Both
      // records of the annulled pair carry Reversed; the debit stays
      // fully visible in payment lists with its direction and
      // reversedFrom audit fields.
      status: bookcarsTypes.RentalPaymentStatus.Reversed,
      idempotencyKey: input.idempotencyKey,
      actor: input.actorId,
      reversedFrom: original._id,
      refundProviderReference,
      refundedAt,
      // F2 / W4 GAP-10 — the reversal annuls the same provider-settled
      // leg, so the pair stays reconcilable to provider settlement.
      // R11-N01 — a partial reversal settles only its share, prorated
      // from the original settled amount.
      settledAmount: reversalSettledAmount,
      settledCurrency: original.settledCurrency,
      fxRate: original.fxRate,
      fxSource: original.fxSource,
      fxAt: original.fxAt,
      settledAt: reversalDate,
      note: input.note || `Reversal of ${original._id.toString()}`,
    })
    try {
      await reversal.save(input.session ? { session: input.session } : undefined)
    } catch (err) {
      // R13-DATA-02 — the concurrent-miss race, same as
      // postWithinSession: two reversals with the same key can both
      // miss the findOne above, and the loser hits the unique sparse
      // index at save. Re-read by key (committed state, no session —
      // the winner's row is in another transaction): a reversal for
      // the same payment (same reversedFrom, Debit) is the winner —
      // return it. Any other 11000 rethrows.
      if (isDuplicateKeyError(err)) {
        const raced = await RentalPayment.findOne({ idempotencyKey: input.idempotencyKey })
        // R16 P3-5 — same replay identity check on the race winner:
        // a different amount/note/date under the key is a conflict.
        if (raced && isReversalReplayOf(raced, input, reversalAmount)) {
          return raced
        }
        if (raced) {
          throw new LedgerError('DUPLICATE_IDEMPOTENCY_KEY', 'Idempotency key is already used for another payment')
        }
      }
      throw err
    }
    if (isPartialReversal) {
      // R11-N01 — the remainder stays Posted on the original leg, so
      // the kept rent keeps counting as collected; the audit trail is
      // the reversal row (reversedFrom) plus this note.
      // R16 P3-4 — round at the booking currency's exponent (0 for
      // JPY, 3 for KWD...), not a hardcoded 2.
      original.amount = normalizeLedgerAmount(
        Number(original.amount) - reversalAmount,
        original.currency || env.BASE_CURRENCY,
      )
      // R15-B3 — the settled leg shrinks with the base leg, so the
      // next reversal prorates the REMAINING settled figure.
      if (Number.isFinite(Number(original.settledAmount)) && Number.isFinite(Number(reversalSettledAmount))) {
        original.settledAmount = Math.max(0, normalizeLedgerAmount(
          Number(original.settledAmount) - Number(reversalSettledAmount),
          original.settledCurrency || original.currency || env.BASE_CURRENCY,
        ))
      }
      original.note = `${original.note ? `${original.note} ` : ''}Partially reversed ${reversalAmount} ${original.currency} on ${reversalDate.toISOString()} — remainder kept on the booking.`
    } else {
      original.status = bookcarsTypes.RentalPaymentStatus.Reversed
    }
    await original.save(input.session ? { session: input.session } : undefined)
    const linkedInvoicesQuery = Invoice.find({ payments: original._id }).select('_id')
    if (input.session) {
      linkedInvoicesQuery.session(input.session)
    }
    const linkedInvoices = await linkedInvoicesQuery
    for (const invoice of linkedInvoices) {
await recomputeInvoicePayment(invoice._id, input.session)
}
    // F6 / W3 C-7 — a reversed cash payment hands the money back, so
    // the drawer needs its compensating Out movement (linked to the
    // reversal row). Best-effort: the reversal already posted.
    // (Wave 2.6: a reversed wire payment gets the same compensating
    // Out in the Bank session.)
    try {
      await linkReversalCashMovement(original, reversal, input.session)
    } catch (err) {
      logger.error(`[ledger.reverseRentalPayment] Reversal ${reversal._id.toString()} posted but its drawer movement could not be created`, err)
    }
    try {
      await linkReversalBankMovement(original, reversal, input.session)
    } catch (err) {
      logger.error(`[ledger.reverseRentalPayment] Reversal ${reversal._id.toString()} posted but its bank movement could not be created`, err)
    }
    return reversal
  })
  // GH-17 — the stored isPayedInFull flag follows the ledger (a reversal
  // can reopen an outstanding balance). Same own-transaction rule as
  // postRentalPayment above: a caller-supplied session means the caller
  // owns the commit. Best-effort: the reversal already posted.
  if (!input.session) {
    try {
      await syncBookingPaidInFull(initial.booking.toString())
    } catch (err) {
      logger.error(`[ledger.reverseRentalPayment] Reversal ${posted._id.toString()} posted but isPayedInFull could not be synced`, err)
    }
  }
  return posted
}

// R13-LIFE-02 — the wire rent still to send for a no-show: wire
// reversal debits with no bank movement (no open Bank session at
// reversal time, so the drawer never saw the money leave). A reversal
// debit carries reversedFrom; a manual Posted wire debit is not a
// reversal and is not counted. The pending-refunds row + chase use
// this for records that carry pendingRefundAmount, so the amount they
// show is the deposit remainder still owed PLUS the wire rent still
// to send — never the kept first day or the forfeited deposit.
export const getPendingWireRefundAmount = async (bookingId: mongoose.Types.ObjectId | string): Promise<number> => {
  const reversals = await RentalPayment.find({
    booking: new mongoose.Types.ObjectId(bookingId),
    direction: bookcarsTypes.RentalPaymentDirection.Debit,
    method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    reversedFrom: { $exists: true, $ne: null },
  }).select('_id amount currency').lean()
  let pending = 0
  for (const reversal of reversals) {
    if (!(await CashMovement.exists({ rentalPayment: reversal._id }))) {
      // R16 P3-4 — exponent-aware accumulation (see above).
      pending = normalizeLedgerAmount(
        pending + Number(reversal.amount || 0),
        reversal.currency || env.BASE_CURRENCY,
      )
    }
  }
  return pending
}
