import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import { sendApiError, tForRequest } from '../utils/apiError'
import { CSV_BOM, CSV_EOL, escapeCsvCell as escapeCsv } from '../utils/csv'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import RentalPayment from '../models/RentalPayment'
import Approval from '../models/Approval'
import Booking from '../models/Booking'
import CashSession from '../models/CashSession'
import CashMovement from '../models/CashMovement'
import ContractCharge from '../models/ContractCharge'
import MaintenanceExpense from '../models/MaintenanceExpense'
import NotificationDelivery from '../models/NotificationDelivery'
import User from '../models/User'
import { getPendingWireRefundAmount, getRentDebitsSince, LedgerError, confirmRentalPayment, getCumulativeRefundTotal, getPurposeRemaining, isDuplicateKeyError, isReplayOf, linkLedgerBankPayment, linkLedgerCashPayment, postRentalPayment, refreshBookingPaymentStatus, reverseRentalPayment } from '../utils/ledger'
import { deriveDepositFigures, getContractReceivable, getContractReceivables } from '../utils/contractReceivable'
import { isWhatsAppClaimStale } from '../utils/whatsappClaim'
import { isPostedStatus, postedStatusOr } from '../utils/postedStatus'
import { casablancaDayStart, parseDateRange } from '../utils/casablancaDate'
import { APPROVAL_CURRENCY, approvalRequiredFor, findLatestApproval, produceApprovalRequest, toMad } from '../utils/approvalProducer'
import { DEFAULT_PAGE_SIZE, parsePagination, pagedResponse, paginationSkip } from '../utils/pagination'
import { currencyExponent, toMinorUnits } from '../utils/paymentAmount'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { resolveVatRatePercent, vatAmountMinor } from '../utils/fiscal'
import { METRIC_DICTIONARY_VERSION } from './reportController'
import { collectionRatePct, parseTrashedPaymentsFilter, TrashedPaymentsFilter } from '../utils/moneyTruth'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { agencySupplierId, logAdminCrossAgencyAccess } from '../utils/agencyAuthorization'
import { emailDriver } from '../utils/driverEmail'

const getScope = (req: Request): Record<string, unknown> => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return {}
  }
  return { supplier: agencySupplierId(req) || '000000000000000000000000' }
}
const populatedPaths = [
  { path: 'booking', populate: [{ path: 'car', select: 'name licensePlate' }, { path: 'driver', select: 'fullName email phone language' }] },
  { path: 'supplier', select: 'fullName' },
]

// R27 (gap-hunt #6) - the create-time purpose/method guards, shared
// so update() and confirm() re-run them on the post-edit / stored
// shape: the edit path was the one door where a pending entry could
// become a Charge credit (double-collected deposit-kept money) or a
// cheque/card deposit, and confirm() posted it without re-checking.
const DEPOSIT_METHOD_ERROR = 'DEPOSIT_METHOD: The deposit is cash or wire transfer only; cheque and card are not allowed.'
const CHARGE_PURPOSE_ERROR = 'CHARGE_PURPOSE_DEPOSIT_KEPT: Charge means kept from the deposit (no new money) and is posted by deposit settlement. Record new money toward an approved charge with purpose chargeCash.'
const paymentShapeGuardError = (
  purpose: bookcarsTypes.RentalPaymentPurpose | undefined,
  direction: bookcarsTypes.RentalPaymentDirection | undefined,
  method: bookcarsTypes.RentalPaymentMethod | undefined,
): string | null => {
  if ((purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Deposit
    && direction === bookcarsTypes.RentalPaymentDirection.Credit
    && ![bookcarsTypes.RentalPaymentMethod.Cash, bookcarsTypes.RentalPaymentMethod.BankTransfer].includes(method as bookcarsTypes.RentalPaymentMethod)) {
    return DEPOSIT_METHOD_ERROR
  }
  if (purpose === bookcarsTypes.RentalPaymentPurpose.Charge
    && direction === bookcarsTypes.RentalPaymentDirection.Credit) {
    return CHARGE_PURPOSE_ERROR
  }
  return null
}

// OpFix26 A residual 1 - payments rows + CSV share one trashed
// universe with the headline totals (OpFix25 A): default excludes
// payments of trashed bookings, ?trashed=only is the explicit
// reconciliation view, ?trashed=include is the full ledger. Rows in
// the only/include views carry bookingTrashed + bookingDeletedAt so
// no surface can present them as live money. Orphan payments (booking
// hard-deleted) stay visible in exclude/include and are labelled
// bookingTrashed=false - they are fiscal history, not trash.
const trashedBookingScope = async (
  req: Request,
  mode: TrashedPaymentsFilter,
): Promise<{ filter: Record<string, unknown>, trashedIds: Set<string> }> => {
  const scope = getScope(req)
  const trashed = await Booking.find({
    ...(scope.supplier ? { supplier: scope.supplier } : {}),
    deletedAt: { $ne: null },
  }).select('_id').lean()
  const trashedIds = new Set(trashed.map((b) => b._id.toString()))
  if (mode === 'include' || trashed.length === 0) {
    return { filter: mode === 'only' ? { booking: { $in: [] } } : {}, trashedIds }
  }
  const ids = trashed.map((b) => b._id)
  return {
    filter: mode === 'only' ? { booking: { $in: ids } } : { booking: { $nin: ids } },
    trashedIds,
  }
}

const labelTrashedPayment = <T extends { booking?: unknown }>(
  payment: T,
  trashedIds: Set<string>,
  deletedAtById: Map<string, Date>,
): T & { bookingTrashed: boolean, bookingDeletedAt?: Date } => {
  const booking = payment.booking && typeof payment.booking === 'object'
    ? payment.booking as { _id?: unknown }
    : null
  const bookingId = booking?._id ? String(booking._id) : String(payment.booking || '')
  const bookingTrashed = trashedIds.has(bookingId)
  return {
    ...payment,
    bookingTrashed,
    ...(bookingTrashed && deletedAtById.has(bookingId)
      ? { bookingDeletedAt: deletedAtById.get(bookingId) }
      : {}),
  }
}

const trashedDeletedAtById = async (req: Request): Promise<Map<string, Date>> => {
  const scope = getScope(req)
  const trashed = await Booking.find({
    ...(scope.supplier ? { supplier: scope.supplier } : {}),
    deletedAt: { $ne: null },
  }).select('_id deletedAt').lean()
  return new Map(trashed.map((b) => [b._id.toString(), b.deletedAt as Date]))
}

export const list = async (req: Request, res: Response) => {
  try {
    // F6 / W3 X-1 — server-side pagination + filters (same filter
    // validation as the CSV export below). R31 (gap-hunt #5):
    // always one bounded page; no page/size defaults to page 1 x
    // DEFAULT_PAGE_SIZE, total pinned.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter: Record<string, unknown> = { ...getScope(req) }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!Object.values(bookcarsTypes.RentalPaymentStatus).includes(req.query.status as bookcarsTypes.RentalPaymentStatus)) {
        res.status(400).send('Invalid payment status filter')
        return
      }
      filter.status = req.query.status
    }
    if (typeof req.query.purpose === 'string' && req.query.purpose) {
      if (!Object.values(bookcarsTypes.RentalPaymentPurpose).includes(req.query.purpose as bookcarsTypes.RentalPaymentPurpose)) {
        res.status(400).send('Invalid payment purpose filter')
        return
      }
      filter.purpose = req.query.purpose
    }
    // OpFix26 A: default row universe = totals universe (live only).
    if (typeof req.query.method === 'string' && req.query.method) {
      if (!Object.values(bookcarsTypes.RentalPaymentMethod).includes(req.query.method as bookcarsTypes.RentalPaymentMethod)) {
        res.status(400).send('Invalid method filter')
        return
      }
      filter.method = req.query.method
    }
    const trashedMode = parseTrashedPaymentsFilter(req.query.trashed)
    if (!trashedMode) {
      res.status(400).send('Invalid trashed filter')
      return
    }
    const { filter: trashedFilter, trashedIds } = await trashedBookingScope(req, trashedMode)
    Object.assign(filter, trashedFilter)
    if (typeof req.query.booking === 'string' && req.query.booking) {
      if (!mongoose.isValidObjectId(req.query.booking)) {
        res.status(400).send('Invalid booking filter')
        return
      }
      // An explicit booking narrows inside the trashed universe: a
      // trashed booking under the default exclude answers empty,
      // never silently switches universe.
      const wanted = req.query.booking
      const inUniverse = trashedMode === 'include'
        || (trashedMode === 'only' ? trashedIds.has(wanted) : !trashedIds.has(wanted))
      filter.booking = inUniverse ? wanted : { $in: [] }
    }
    // R6-14 — a date-only `to` is the end of the Casablanca wall day,
    // so the whole `to` day is listed/exported instead of only its midnight.
    const { from, to, invalid } = parseDateRange(
      typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined,
      typeof req.query.to === 'string' && req.query.to ? req.query.to : undefined,
    )
    if (invalid) {
      res.status(400).send('Invalid payment date filter')
      return
    }
    if (from || to) {
      filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
    }
    const deletedAtById = trashedMode === 'exclude' ? new Map<string, Date>() : await trashedDeletedAtById(req)
    const total = await RentalPayment.countDocuments(filter)
    const payments = await RentalPayment.find(filter).sort({ date: -1, createdAt: -1, _id: -1 }).skip(paginationSkip(pagination)).limit(pagination.size).populate(populatedPaths).lean()
    res.json(pagedResponse(
      payments.map((row) => labelTrashedPayment(row, trashedIds, deletedAtById)),
      total,
      pagination,
    ))
  } catch (err) {
    logger.error(`[rentalPayment.list] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// R6-13 — the payment dialog's per-purpose cap, from the server's
// single source of truth (getPurposeRemaining): the dialog cannot
// derive the Charge cap client-side (the receivable rows expose no
// approved-charges figure), so it fetches it here when the purpose
// is Charge. Read-only; same ReadPayments gate as the list.
export const purposeRemaining = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user || !mongoose.isValidObjectId(req.params.bookingId)) {
      res.status(400).send('Invalid booking')
      return
    }
    const purpose = typeof req.query.purpose === 'string' ? req.query.purpose : ''
    if (!Object.values(bookcarsTypes.RentalPaymentPurpose).includes(purpose as bookcarsTypes.RentalPaymentPurpose)) {
      res.status(400).send('Invalid payment purpose')
      return
    }
    const booking = await Booking.findOne({ _id: req.params.bookingId, ...getScope(req) })
    if (!booking) {
      res.sendStatus(404)
      return
    }
    const { remaining, recorded, cap, currency } = await getPurposeRemaining(
      req.params.bookingId,
      purpose as bookcarsTypes.RentalPaymentPurpose,
    )
    res.json({ remaining, recorded, cap, currency })
  } catch (err) {
    if (err instanceof LedgerError && err.code === 'BOOKING_NOT_FOUND') {
      res.sendStatus(404)
      return
    }
    logger.error(`[rentalPayment.purposeRemaining] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const create = async (req: Request, res: Response) => {
  // R13-DATA-02 — the post input, hoisted so the catch below can compare
  // a duplicate-key collision against the winner's row (consts declared
  // inside try are out of scope in catch).
  let replayInput: Parameters<typeof postRentalPayment>[0] | undefined
  try {
    const user = req.user
    const payload = req.body as bookcarsTypes.CreateRentalPaymentPayload
    const date = new Date(payload?.date)
    const amount = typeof payload?.amount === 'number' ? payload.amount : Number.NaN
    const reference = String(payload?.reference || '').trim()
    const note = String(payload?.note || '').trim()
    const reason = String(payload?.reason || '').trim()
    const direction = payload.direction === bookcarsTypes.RentalPaymentDirection.Debit
      ? bookcarsTypes.RentalPaymentDirection.Debit
      : bookcarsTypes.RentalPaymentDirection.Credit
    const idempotencyKey = typeof payload?.idempotencyKey === 'string' ? payload.idempotencyKey.trim() : undefined
    const providerReference = typeof payload?.providerReference === 'string' ? payload.providerReference.trim() : undefined
    // R10-A06 — a manual payment without a key is a replay risk: the
    // key is REQUIRED (same 8–200 shape reverse() enforces), so a
    // retried request can never post twice. Payments.tsx already sends
    // one (crypto.randomUUID() per entry).
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      res.status(400).send('An idempotency key (8-200 characters) is required for manual payments')
      return
    }
    // User ruling 18 Dec 2026: deposit is cash or wire transfer only —
    // cheque and card are not allowed for the guarantee.
    if ((payload.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Deposit
      && direction === bookcarsTypes.RentalPaymentDirection.Credit
      && ![bookcarsTypes.RentalPaymentMethod.Cash, bookcarsTypes.RentalPaymentMethod.BankTransfer].includes(payload.method)) {
      res.status(400).send(DEPOSIT_METHOD_ERROR)
      return
    }
    if (!user || !mongoose.isValidObjectId(payload?.booking) || Number.isNaN(date.getTime())
      || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, payload.currency)
      || !Object.values(bookcarsTypes.RentalPaymentMethod).includes(payload.method)
      || (payload.purpose !== undefined && !Object.values(bookcarsTypes.RentalPaymentPurpose).includes(payload.purpose))
      || (payload.direction !== undefined && !Object.values(bookcarsTypes.RentalPaymentDirection).includes(payload.direction))
      || reference.length > 160 || note.length > 1000 || reason.length > 1000
      || (providerReference !== undefined && providerReference.length > 200)) {
      res.status(400).send('Invalid rental payment')
      return
    }
    // F6 / W3 P-8 — a manual debit / standalone refund entry is ledger
    // only (no provider refund — the money was never taken through a
    // provider here): accountant-or-above, a recorded reason.
    // Counter agents record credits pending only.
    // 25 Dec 2026 (maint money/dup P0): the source is Manual, not
    // Adjustment. Adjustment means reclassified money already counted
    // (credit apply, breakdown carry) and summaries exclude its
    // credits; forcing real refunds into Adjustment made them vanish
    // from cash-flow/report income while the drawer dropped. Legacy
    // Adjustment rent debits still count in both summaries.
    // P0 2026-12-18 — purpose Charge is deposit-kept reclassification,
    // created only by deposit settlement. New money toward a charge is
    // ChargeCash (drawer-linked); a manual Charge credit double-collected.
    if (payload.purpose === bookcarsTypes.RentalPaymentPurpose.Charge
      && direction === bookcarsTypes.RentalPaymentDirection.Credit) {
      res.status(400).send(CHARGE_PURPOSE_ERROR)
      return
    }
    if (direction === bookcarsTypes.RentalPaymentDirection.Debit) {
      if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent) {
        res.status(403).send('Counter agents cannot record debit entries')
        return
      }
      if (reason.length < 3) {
        res.status(400).send('A reason is required for a debit entry')
        return
      }
    }

    // R13-ADM-01 — a manual payment posts only in the booking's base
    // currency (the charge rule, and postRentalPayment's own
    // INVALID_CURRENCY below): a foreign-currency amount must never
    // reach the approval gate, where it would be compared raw against
    // the 10,000 MAD threshold. An absent currency defaults to base,
    // as postRentalPayment does; a missing booking is left for
    // postRentalPayment to refuse (BOOKING_NOT_FOUND).
    const createBooking = await Booking.findById(payload.booking).select('financialSnapshot createdAt').lean()
    // Wave D B26 — payment date is bounded: future-dating counted as
    // collected now (handover gate passed on money not yet received),
    // and absurd backdating rewrote journal attribution. Future cap
    // is now + 24h clock skew; backdate floor is booking creation
    // minus a year (imported historical bookings stay recordable).
    if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000
      || ((createBooking as { createdAt?: Date } | null)?.createdAt && date.getTime() < new Date((createBooking as { createdAt?: Date }).createdAt as Date).getTime() - 366 * 24 * 60 * 60 * 1000)) {
      res.status(400).send('Invalid rental payment date: expected a date no more than 24 hours in the future and not long before the booking was created')
      return
    }
    const createBaseCurrency = String(createBooking?.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
    const payloadCurrency = typeof payload.currency === 'string' && payload.currency.trim()
      ? payload.currency.trim().toUpperCase()
      : createBaseCurrency
    if (payloadCurrency !== createBaseCurrency) {
      res.status(400).send(`Manual payments post in the booking currency (${createBaseCurrency})`)
      return
    }

    const supplierId = agencySupplierId(req)
    // Approvals policy (owner-approved defaults 2026-11-17): a manual
    // refund (a debit) at or above 10,000 MAD needs approval first, so
    // it is recorded as a pending ledger entry and opens a queue
    // request (below); it can only be confirmed once that request is
    // approved (see confirm()). Q15 (owner decision 2026-11-21): the
    // four-eyes rule is DROPPED â€” one person is good, so a counter
    // agent's entry posts immediately like every other recorder's.
    // Only an approval-gated refund stays pending.
    // R8-06 — the threshold is read CUMULATIVELY (coordinator decision
    // D2): a debit is gated when this booking's refunds so far plus this
    // entry reach the threshold, so a large refund cannot be structured
    // into sub-threshold entries. The queue request carries the
    // cumulative figure, and confirm() checks the gate against the same
    // cumulative total.
    const cumulativeRefundBefore = direction === bookcarsTypes.RentalPaymentDirection.Debit
      ? await getCumulativeRefundTotal(payload.booking)
      : 0
    const cumulativeRefundAfter = cumulativeRefundBefore + (direction === bookcarsTypes.RentalPaymentDirection.Debit ? amount : 0)
    // R13-ADM-01 — cumulativeRefundAfter is MAD (getCumulativeRefundTotal
    // converts per leg; this entry is base currency, and base is MAD),
    // so the gate reads it as MAD.
    const approvalGatedRefund = direction === bookcarsTypes.RentalPaymentDirection.Debit && approvalRequiredFor(cumulativeRefundAfter, APPROVAL_CURRENCY)
    const pendingEntry = approvalGatedRefund
    // R13-DATA-02 — the post input is kept (not inlined) so the catch
    // below can compare a duplicate-key collision against the winner's
    // row; consts declared inside try are out of scope in catch.
    replayInput = {
      bookingId: payload.booking,
      supplierId: user.type === bookcarsTypes.UserType.Admin ? undefined : supplierId,
      date,
      amount,
      currency: payloadCurrency,
      method: payload.method,
      status: pendingEntry ? bookcarsTypes.RentalPaymentStatus.Pending : undefined,
      purpose: payload.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
      direction,
      // A debit is a manual refund, never an Adjustment reclass:
      // the source is forced Manual, not operator-chosen.
      source: direction === bookcarsTypes.RentalPaymentDirection.Debit ? bookcarsTypes.RentalPaymentSource.Manual : undefined,
      idempotencyKey,
      providerReference,
      actorId: user._id,
      reference,
      // The debit reason is the audit trail: it leads the note when both
      // are given, and is the note when no separate note is given.
      note: reason ? (note ? `${reason} — ${note}` : reason) : note,
    }
    const payment = await postRentalPayment(replayInput)
    // History: stamp how the deposit was given (cash/wire) on the booking.
    if ((payload.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) === bookcarsTypes.RentalPaymentPurpose.Deposit
      && direction === bookcarsTypes.RentalPaymentDirection.Credit) {
      await Booking.updateOne({ _id: payload.booking }, {
        $set: { depositMethod: payload.method === bookcarsTypes.RentalPaymentMethod.Cash ? bookcarsTypes.DepositMethod.Cash : bookcarsTypes.DepositMethod.Wire },
      }).catch(() => undefined)
    }
    // Approvals policy: the gated refund opens its queue request now,
    // so the refund waits in /approbations instead of posting silently.
    // A producer failure must not lose the ledger entry, so it is
    // logged, not thrown - the entry stays pending and a manual
    // approval request can be created for it instead.
    if (approvalGatedRefund) {
      try {
        await produceApprovalRequest({
          supplier: payment.supplier,
          subjectType: 'rental-payment',
          subject: payment._id.toString(),
          amount: cumulativeRefundAfter,
          currency: payment.currency,
          requestedBy: user._id,
          reasonCode: 'rental-refund',
          reasonParams: { amount, currency: payment.currency, cumulative: cumulativeRefundAfter, cumulativeCurrency: payment.currency, note: reason },
          reason: `Manual refund ${amount} ${payment.currency} on booking ${payload.booking} (cumulative refunds ${cumulativeRefundAfter} ${payment.currency}): ${reason}`,
        })
      } catch (producerErr) {
        logger.error('[rentalPayment.create] approval producer failed', producerErr)
      }
    }
    // F3 / W1 #3: a posted manual payment is a collection — the booking's
    // payment status follows the ledger (Pending → Paid when nothing is
    // outstanding). Best-effort: the payment already posted, so a sync
    // failure (e.g. the car's dates are now taken) is logged, not thrown
    // — staff retry the confirmation from the booking (POST
    // /api/bookings/:id/refresh-payment-status, audit-fix F-02). Pending
    // entries (counter-agent) sync when an accountant confirms them
    // (see ledger.confirmRentalPayment), not here.
    // Audit-fix 2026-11-24 (F-02): the refresh outcome rides on the 201
    // so the manager sees a conflict (e.g. an overdue maintenance
    // schedule blocked the confirmation) instead of a silent no-op.
    let statusRefresh: { conflict: boolean, conflictReason?: string, updated: boolean } | undefined
    if (!pendingEntry) {
      try {
        const refresh = await refreshBookingPaymentStatus(payload.booking)
        statusRefresh = { conflict: refresh.conflict, conflictReason: refresh.conflictReason, updated: refresh.updated }
      } catch (err) {
        logger.error(`[rentalPayment.create] Payment ${payment._id.toString()} posted but booking payment status could not be refreshed`, err)
      }
    }
    await payment.populate(populatedPaths)
    // R10-C04 — a posted collection gets a receipt email to the
    // driver. Best-effort (emailDriver never throws): the payment
    // already posted. Pending (gated) entries get their receipt
    // on confirm, not here; debits are money-out, not receipts.
    if (!pendingEntry && direction === bookcarsTypes.RentalPaymentDirection.Credit) {
      const receiptBooking = payment.booking as unknown as { reference?: string, car?: { name?: string } } | undefined
      await emailDriver({
        bookingId: payload.booking,
        templateKey: 'payment.receipt',
        vars: {
          amount: Number(payment.amount || 0),
          currency: payment.currency,
          method: payment.method || '',
          reference: receiptBooking?.reference || '',
          car: receiptBooking?.car?.name || '',
        },
      })
    }
    // Wave 2.11 â€” a platform admin posts against a single resource
    // (the booking): audit with the payment's agency. Only when no
    // selector was sent â€” the middleware already logged selector calls.
    if (user.type === bookcarsTypes.UserType.Admin) {
      await logAdminCrossAgencyAccess(req, [payment.supplier.toString()], 'payment:create')
    }
    // R10-A02 (b) - a posted payment whose refresh reports a conflict
    // (the car's dates are now taken) is a 409, not a 201 with a nested
    // flag: the payment already posted (the money movement is real and
    // stays on the ledger) and is flagged for reversal; the booking
    // stays unconfirmed. The handover gate (a) is the real block.
    if (statusRefresh?.conflict) {
      res.status(409).json({ ...payment.toJSON(), statusRefresh, reversalRequired: true })
      return
    }
    res.status(201).json(statusRefresh ? { ...payment.toJSON(), statusRefresh } : payment)
  } catch (err) {
    if (err instanceof LedgerError) {
      // GA-PAR-22: a payment against a trashed booking refuses 409.
      // R11-N11 — DUPLICATE_IDEMPOTENCY_KEY is a MUTATED retry under
      // a used key; an identical replay returns the existing payment
      // with 201 from postRentalPayment and never reaches this catch.
      const status = err.code === 'BOOKING_NOT_FOUND' ? 404
        : err.code === 'DUPLICATE_IDEMPOTENCY_KEY' ? 409
          : err.code === 'TRASHED' ? 409
            : 400
      res.status(status).send(err.message)
      return
    }
    // R13-DATA-02 — a duplicate-key error that escaped postRentalPayment
    // (a concurrent post whose save collided after the winner's row
    // landed, on a path the ledger rescue could not re-read): re-read
    // by key and answer like the link-endpoint rescue — 201 with the
    // winner when the payload matches, 409 on a mutated retry.
    // Otherwise the client gets a raw 400 and cannot tell replay from
    // conflict.
    if (isDuplicateKeyError(err) && replayInput?.idempotencyKey) {
      const raced = await RentalPayment.findOne({ idempotencyKey: replayInput.idempotencyKey })
      if (raced) {
        const bookingId = new mongoose.Types.ObjectId(replayInput.bookingId)
        if (isReplayOf(raced, replayInput, bookingId, replayInput.currency || env.BASE_CURRENCY, Number(replayInput.amount), replayInput.purpose || bookcarsTypes.RentalPaymentPurpose.Rent)) {
          await raced.populate(populatedPaths)
          res.status(201).json(raced)
          return
        }
        res.status(409).send('Idempotency key is already used for another payment')
        return
      }
    }
    logger.error(`[rentalPayment.create] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const confirm = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user || !mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid payment confirmation')
      return
    }
    // Counter agents never confirm a pending entry (owner decision
    // 1.5: confirmation is accountant-or-above work). The entries that
    // are pending are the approval-gated ones since Q15 (2026-11-21
    // dropped four-eyes for ordinary rental entries); whether the
    // pending rule survives for cash too is the open R8-33 /
    // decision-7 ruling — no behaviour change here until it is ruled.
    if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent) {
      res.status(403).send('Counter agents cannot confirm payment entries')
      return
    }
    const payment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) }).select('_id status direction purpose method amount currency fxRate supplier booking source')
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (payment.status !== bookcarsTypes.RentalPaymentStatus.Pending) {
      res.status(409).send('Only a pending payment entry can be confirmed')
      return
    }
    // R27 (gap-hunt #6) - defence in depth: re-run the create guards
    // on the stored shape, so a hand-crafted/legacy pending row
    // (Charge credit, cheque/card deposit) can never confirm into
    // posted money through this door either.
    const confirmGuardError = paymentShapeGuardError(payment.purpose, payment.direction, payment.method)
    if (confirmGuardError) {
      res.status(400).send(confirmGuardError)
      return
    }
    // Approvals policy (owner-approved defaults 2026-11-17, effect
    // BLOCKING): a manual refund at or above 10,000 MAD cannot be
    // confirmed into posted money until its queue request is approved.
    // A request missing for an older entry is recovered by creating a
    // manual approval request for the payment in /approbations.
    // R8-06 — the gate is read cumulatively (see create()): confirm
    // re-measures the booking's refunds including this entry, so an
    // approval opened for an earlier cumulative figure cannot be
    // stretched over later entries.
    const cumulativeRefund = payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
      ? await getCumulativeRefundTotal(payment.booking)
      : 0
    // R13-ADM-01 — cumulativeRefund is already MAD (getCumulativeRefundTotal
    // converts per leg), so no currency conversion here: passing the
    // payment's currency would convert the MAD total a second time.
    if (payment.direction === bookcarsTypes.RentalPaymentDirection.Debit && approvalRequiredFor(cumulativeRefund)) {
      const gate = await findLatestApproval(payment.supplier, 'rental-payment', payment._id.toString())
      if (!gate) {
        res.status(409).send('This refund needs an approval request first'); return
      }
      if (gate.status === bookcarsTypes.ApprovalDecision.Pending) {
        res.status(409).send('Refund approval is pending'); return
      }
      if (gate.status === bookcarsTypes.ApprovalDecision.Rejected) {
        res.status(409).send('Refund approval was rejected'); return
      }
      // R7-05 — the gate's status is not enough: the approval was for
      // gate.amount, and the entry may have been edited up since
      // (update() used to allow it). An Approved-but-insufficient
      // gate refuses like R6-19's staff-cancel top-up: open a top-up
      // request for the full current amount and refuse 409.
      // R13-ADM-01 — the gate amount is recorded in the payment's
      // currency (see create()); compare it in MAD like the cumulative
      // figure, at the payment's stored rate. A legacy non-MAD gate
      // with no rate cannot be converted, so it never counts as
      // sufficient (fail closed).
      const gateAmountMad = toMad(gate.amount || 0, gate.currency ?? payment.currency, payment.fxRate)
      if (gate.status === bookcarsTypes.ApprovalDecision.Approved && (!Number.isFinite(gateAmountMad) || gateAmountMad < cumulativeRefund)) {
        await produceApprovalRequest({
          supplier: payment.supplier,
          subjectType: 'rental-payment',
          subject: payment._id.toString(),
          amount: cumulativeRefund,
          currency: APPROVAL_CURRENCY,
          requestedBy: user._id,
          reasonCode: 'rental-refund',
          reasonParams: {
            amount: payment.amount, currency: payment.currency, cumulative: cumulativeRefund, cumulativeCurrency: APPROVAL_CURRENCY,
            topUpApprovedAmount: gate.amount || 0, topUpApprovedCurrency: gate.currency || payment.currency,
            topUpShortfallAmount: Number.isFinite(gateAmountMad) ? cumulativeRefund - gateAmountMad : cumulativeRefund,
            topUpShortfallCurrency: APPROVAL_CURRENCY,
            ...(Number.isFinite(gateAmountMad) ? {} : { unconvertible: true }),
          },
          reason: `Manual refund ${payment.amount} ${payment.currency} on booking ${payment.booking}: top-up — approved for ${gate.amount || 0} ${gate.currency || payment.currency} (${Number.isFinite(gateAmountMad) ? `${gateAmountMad} MAD` : 'unconvertible, no rate'}), shortfall ${Number.isFinite(gateAmountMad) ? `${cumulativeRefund - gateAmountMad} MAD` : `${cumulativeRefund} MAD`} against cumulative refunds of ${cumulativeRefund} MAD`,
        })
        res.status(409).send(`Refund approval is insufficient: approved for ${gate.amount || 0} ${gate.currency || payment.currency} but the cumulative refund is ${cumulativeRefund} MAD — a top-up approval request has been opened.`); return
      }
    }
    // R16 P2-6 — optional received-amount correction for WhatsApp
    // claims (ledger enforces source + positivity + cap).
    const confirmAmount = req.body?.amount !== undefined ? (typeof req.body.amount === 'number' ? req.body.amount : Number.NaN) : undefined
    if (confirmAmount !== undefined && (!Number.isFinite(confirmAmount) || confirmAmount <= 0 || exceedsMoneyCeiling(confirmAmount, payment.currency, payment.fxRate))) {
      res.status(400).send('Invalid received amount')
      return
    }
    const confirmed = await confirmRentalPayment({ paymentId: payment._id, actorId: user._id, amount: confirmAmount })
    await confirmed.populate(populatedPaths)
    res.json(confirmed)
  } catch (err) {
    if (err instanceof LedgerError) {
      res.status(err.code === 'BOOKING_NOT_FOUND' ? 404 : 409).send(err.message)
      return
    }
    logger.error(`[rentalPayment.confirm] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const reverse = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
    const note = String(req.body?.note || '').trim()
    if (!user || !mongoose.isValidObjectId(req.params.id)
      || idempotencyKey.length < 8 || idempotencyKey.length > 200 || note.length > 1000) {
      res.status(400).send('Invalid rental payment reversal')
      return
    }

    const payment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) })
      .select('_id status direction purpose amount currency fxRate supplier booking')
    if (!payment) {
      res.sendStatus(404)
      return
    }

    // R9-01 — reverse() used to bypass the refund approval gate
    // entirely: any RecordPayments holder could reverse a Posted
    // credit of any amount (triggering a real provider refund for
    // Stripe/PayPal), while create() gates a manual debit at the
    // 10,000 MAD cumulative threshold and forbids Counter Agents from
    // recording debits at all. A reversal is the same money-out, so
    // it goes through the same gate, measured the same way
    // (getCumulativeRefundTotal + this amount, D2). Only Posted
    // credits can be reversed (reverseRentalPayment enforces that);
    // a non-credit or non-Posted row reaches the same gate below and
    // is refused there by INVALID_REVERSAL.
    if (payment.direction === bookcarsTypes.RentalPaymentDirection.Credit
      && payment.status === bookcarsTypes.RentalPaymentStatus.Posted) {
      // Counter Agents cannot reverse credits outright — mirror the
      // debit rule in create().
      if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent) {
        res.status(403).send('Counter agents cannot reverse credit entries')
        return
      }
      // R13-ADM-01 — the cumulative figure is MAD: the stored total
      // converts per leg, and this leg converts at its own stored
      // rate. A non-MAD leg with no rate converts to +Infinity, so
      // the gate below requires approval (fail closed).
      const cumulativeRefund = await getCumulativeRefundTotal(payment.booking) + toMad(Number(payment.amount || 0), payment.currency, payment.fxRate)
      if (approvalRequiredFor(cumulativeRefund)) {
        const gate = await findLatestApproval(payment.supplier, 'rental-payment', payment._id.toString())
        if (!gate) {
          // No gate record yet: open the request so the reversal waits
          // in /approbations, then refuse (mirror confirm()'s
          // recovery path — a manual request can be created there).
          await produceApprovalRequest({
            supplier: payment.supplier,
            subjectType: 'rental-payment',
            subject: payment._id.toString(),
            amount: cumulativeRefund,
            currency: APPROVAL_CURRENCY,
            requestedBy: user._id,
            reasonCode: 'rental-reversal',
            reasonParams: { amount: Number(payment.amount || 0), currency: payment.currency, cumulative: cumulativeRefund, ...(note ? { note } : {}) },
            reason: `Reversal of ${Number(payment.amount || 0)} ${payment.currency} ${payment.purpose || ''} credit on booking ${payment.booking} (cumulative refunds ${cumulativeRefund} MAD)${note ? `: ${note}` : ''}`,
          })
          res.status(409).send('This reversal needs an approval request first — a request has been opened in /approbations')
          return
        }
        if (gate.status === bookcarsTypes.ApprovalDecision.Pending) {
          res.status(409).send('Reversal approval is pending')
          return
        }
        if (gate.status === bookcarsTypes.ApprovalDecision.Rejected) {
          res.status(409).send('Reversal approval was rejected')
          return
        }
        // R7-05, mirror confirm(): an Approved-but-insufficient gate
        // refuses and opens a top-up request for the full cumulative
        // figure — an approval for a smaller amount cannot be
        // stretched over this reversal.
        // R13-ADM-01 — the gate amount is recorded in the payment's
        // currency (see create()); compare it in MAD like the
        // cumulative figure, at the payment's stored rate. A legacy
        // non-MAD gate with no rate cannot be converted, so it never
        // counts as sufficient (fail closed).
        const gateAmountMad = toMad(gate.amount || 0, gate.currency ?? payment.currency, payment.fxRate)
        if (gate.status === bookcarsTypes.ApprovalDecision.Approved && (!Number.isFinite(gateAmountMad) || gateAmountMad < cumulativeRefund)) {
          await produceApprovalRequest({
            supplier: payment.supplier,
            subjectType: 'rental-payment',
            subject: payment._id.toString(),
            amount: cumulativeRefund,
            currency: APPROVAL_CURRENCY,
            requestedBy: user._id,
            reasonCode: 'rental-reversal',
            reasonParams: {
              amount: Number(payment.amount || 0), currency: payment.currency, cumulative: cumulativeRefund,
              topUpApprovedAmount: gate.amount || 0, topUpApprovedCurrency: gate.currency || payment.currency,
              topUpShortfallAmount: Number.isFinite(gateAmountMad) ? cumulativeRefund - gateAmountMad : cumulativeRefund,
              topUpShortfallCurrency: APPROVAL_CURRENCY,
              ...(Number.isFinite(gateAmountMad) ? {} : { unconvertible: true }),
            },
            reason: `Reversal of ${Number(payment.amount || 0)} ${payment.currency} on booking ${payment.booking}: top-up — approved for ${gate.amount || 0} ${gate.currency || payment.currency} (${Number.isFinite(gateAmountMad) ? `${gateAmountMad} MAD` : 'unconvertible, no rate'}), shortfall ${Number.isFinite(gateAmountMad) ? `${cumulativeRefund - gateAmountMad} MAD` : `${cumulativeRefund} MAD`} against cumulative refunds of ${cumulativeRefund} MAD`,
          })
          res.status(409).send(`Reversal approval is insufficient: approved for ${gate.amount || 0} ${gate.currency || payment.currency} but the cumulative refund is ${cumulativeRefund} MAD — a top-up approval request has been opened.`)
          return
        }
      }
    }

    const reversal = await reverseRentalPayment({
      paymentId: payment._id,
      actorId: user._id,
      idempotencyKey,
      note: note || undefined,
    })
    // R9-01 — the booking's payment status follows the ledger: a
    // reversal reopens the outstanding balance, so Paid must fall.
    // Best-effort (same shape as create()): the reversal already
    // posted, so a refresh failure is logged, not thrown. Linked
    // invoices are recomputed inside reverseRentalPayment.
    try {
      await refreshBookingPaymentStatus(payment.booking)
    } catch (refreshErr) {
      logger.error(`[rentalPayment.reverse] Reversal ${reversal._id.toString()} posted but booking payment status could not be refreshed`, refreshErr)
    }
    await reversal.populate(populatedPaths)
    // R10-C04 — a reversed credit is money back to the customer:
    // the refund notice goes to the driver. Best-effort, after
    // the reversal is recorded. Reversed debits (adjustment
    // corrections) get none.
    if (payment.direction === bookcarsTypes.RentalPaymentDirection.Credit) {
      const reversalBooking = reversal.booking as unknown as { reference?: string, car?: { name?: string } } | undefined
      await emailDriver({
        bookingId: payment.booking,
        templateKey: 'payment.refundNotice',
        vars: {
          amount: Number(payment.amount || 0),
          currency: payment.currency,
          method: reversal.method || '',
          reference: reversalBooking?.reference || '',
          car: reversalBooking?.car?.name || '',
          note: note || '',
        },
      })
    }
    res.status(201).json(reversal)
  } catch (err) {
    if (err instanceof LedgerError) {
      // F1 / W3 P-5: a provider refund that could not be completed refuses
      // the reversal — 502, nothing was written to the books.
      if (err.code === 'REFUND_FAILED') {
        res.status(502).send(err.message)
        return
      }
      res.status(err.code === 'INVALID_REVERSAL' ? 400 : 409).send(err.message)
      return
    }
    logger.error(`[rentalPayment.reverse] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// ---------------------------------------------------------------------
// GA-PAR-17 — payments collections summary + payments CSV export.
// Both mirror the payments list's gating exactly (ReadPayments, the
// list route's permission) and its agency scoping (getScope above).
//
// collectionsSummary: the dictionary v2026-11-15.1 collections
// universe — ALL of the agency's bookings excluding Void/Cancelled
// and unexpired checkout placeholders (expireAt set), no period
// window. contractAmount / collected / remaining use the PAR-14
// dictionary definitions verbatim (snapshot rentalTotal fallback
// price + APPROVED charges; collected = posted rent only, all dates,
// signed by direction; remaining clamped per booking). Deposits are
// never revenue and never netted. collectionRatePct is null when
// contractAmount = 0.
// ---------------------------------------------------------------------

const round2 = (n: number) => Number(n.toFixed(2))

// ---------------------------------------------------------------------
// F6 / W3 P-3 — the shared outstanding/receivable table (CROSS-4 with
// F8). One row per live booking with an outstanding balance, computed
// with getContractReceivable — the SAME definition the collections
// summary and the client balances use: outstanding = max(0, rentalTotal
// + APPROVED charges − posted rent), overdue only once the due date
// (rental end / completion) has passed, deposits held never netted.
// This replaces the Payments page's client-side overdue table, which
// omitted approved charges and used its own overdue rule — the third
// of the three disagreeing figures. The dashboard (F8) applies this
// same definition; it does not compute its own.
// ---------------------------------------------------------------------

// GH-02 / Wave 3.1 (money-build-plan §3.1) — money-reminder
// template keys: a "reminder" for a receivable row is a SENT delivery
// of one of these for the booking. The overdue repeat / escalate keys
// (GH-03) count too; the pending-refund key does not (that is a
// cancelled booking, never a receivable row).
const MONEY_REMINDER_TEMPLATE_KEYS = [
  'auto.overdue',
  'auto.confirmedUnpaid',
  'auto.holdExpiring',
  'auto.paymentDue',
  'auto.missedPickup',
  'auto.overdueEscalate',
  // R6-28 — the hold notifiers' delivery key (the render entry lives
  // in notificationTemplates.ts; the cast covers the key, like the
  // other money-reminder keys above).
  'auto.holdReview',
] as bookcarsTypes.NotificationTemplateKey[]

export type ReceivablesFilter = 'all' | 'overdue' | 'due-soon' | 'confirmed-unpaid' | 'paid-unconfirmed' | 'holds-expiring' | 'paid-in-full' | 'age-current' | 'age-1-7' | 'age-8-30' | 'age-30-plus'

const RECEIVABLES_FILTERS: ReceivablesFilter[] = ['all', 'overdue', 'due-soon', 'confirmed-unpaid', 'paid-unconfirmed', 'holds-expiring', 'paid-in-full', 'age-current', 'age-1-7', 'age-8-30', 'age-30-plus']

export type ReceivableAgeBucket = 'current' | '1-7' | '8-30' | '30+'

// GH-02 — the extended receivable row. The shared
// bookcarsTypes.OverdueReceivableRow gains these fields in the
// optional types script (edit-gh02-types-optional.py); until then this
// local extension keeps the backend compiling with no packages change.
export interface ReceivableRow extends bookcarsTypes.OverdueReceivableRow {
  daysOverdue: number
  // R7-29 — whole Casablanca wall days since confirmation (0 when
  // never confirmed); the overdue endpoint's rows are the third site
  // the pack's test reads (autoReminders + getConfirmedUnpaid are
  // the two named sites).
  daysSinceConfirmation: number
  paymentDueAt?: Date
  daysToPaymentDue: number | null
  depositHeld: number
  lastRemindedAt?: Date
  reminderCount: number
  paidInFull: boolean
  paidRent: number
  // R5-08 — overpaid rent (ledger definition), 0 when none.
  overpaidAmount: number
  contractTotal: number
  chargeCash: number
  depositKept: number
  cashToCollect: number
  ageBucket: ReceivableAgeBucket
  lifecycle?: bookcarsTypes.ContractLifecycle
  status?: bookcarsTypes.BookingStatus
  pickupAt?: Date
  holdExpiresAt?: Date
  actions: { canTakePayment: boolean, canConfirm: boolean, canCancel: boolean, canMarkNoShow: boolean }
}

// R6-30 — the day boundary is casablancaDayStart (true local
// midnight): the process-local start of day (UTC in the container,
// Chicago on the laptop) made a due date of "today" at 00:30 local
// read as yesterday. The helper is gone; the two age computations
// below call casablancaDayStart directly.

const receivableAgeBucket = (daysOverdue: number): ReceivableAgeBucket => (
  daysOverdue <= 0 ? 'current' : daysOverdue <= 7 ? '1-7' : daysOverdue <= 30 ? '8-30' : '30+'
)

// R4-02 — split a checkout snapshot into the rent/deposit legs the
// provider took. Same three branches as bookingController's
// splitProviderCheckoutAmounts, but it must not 500 the receivables
// page on a bad snapshot — and it must not invent plausible legs
// either. R5-02: on an invariant violation (the cases the original
// throws on) return zero legs, so the Void-hold row falls back to
// the ledger figures: paidRent / depositHeld stay at the posted
// amounts and the outstanding stays full. A wrong-but-plausible
// figure is worse than an obviously-unpreviewed one.
const splitCheckoutLegs = (snapshot?: bookcarsTypes.BookingFinancialSnapshot | null): { rent: number, deposit: number } => {
  if (!snapshot) return { rent: 0, deposit: 0 }
  const amountDueNow = Number(snapshot.amountDueNow || 0)
  const rentalTotal = Number(snapshot.rentalTotal || 0)
  const depositAmount = Number(snapshot.depositAmount || 0)
  if (snapshot.mode === bookcarsTypes.CheckoutPaymentMode.Deposit) {
    // R5-02 — the original throws when amountDueNow exceeds the
    // deposit amount: a snapshot that violates it is inconsistent,
    // so fall back to the ledger figures (zero legs) instead of
    // clamping to a plausible-but-wrong deposit leg.
    if (amountDueNow > depositAmount) return { rent: 0, deposit: 0 }
    return { rent: 0, deposit: Math.max(0, Math.min(amountDueNow, depositAmount)) }
  }
  if (snapshot.mode === bookcarsTypes.CheckoutPaymentMode.Full) {
    // R5-02 — same: amountDueNow below the rental total (or the
    // remainder above the deposit) means the snapshot cannot be
    // split; zero legs, ledger figures stand.
    if (amountDueNow < rentalTotal || amountDueNow - rentalTotal > depositAmount) return { rent: 0, deposit: 0 }
    return { rent: rentalTotal, deposit: Math.max(0, Math.min(amountDueNow - rentalTotal, depositAmount)) }
  }
  return { rent: amountDueNow, deposit: 0 }
}

export const overdue = async (req: Request, res: Response) => {
  try {
    const now = new Date()
    const filter = typeof req.query.filter === 'string' && req.query.filter ? req.query.filter : 'all'
    if (!RECEIVABLES_FILTERS.includes(filter as ReceivablesFilter)) {
      res.status(400).send('Invalid receivables filter')
      return
    }
    const clientId = typeof req.query.clientId === 'string' && req.query.clientId ? req.query.clientId : undefined
    if (clientId && !mongoose.isValidObjectId(clientId)) {
      res.status(400).send('Invalid client filter')
      return
    }
    const bookings = await Booking.find({
      ...getScope(req),
      status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
      deletedAt: null,
    })
      // R6-21 — the select carries the hold stamp, so the builder
      // can surface it on the live-bookings row (a paid-but-
      // unconfirmed Pending hold triages from this queue, not the
      // Void loop).
      .select('_id reference price financialSnapshot from to lifecycle status expireAt confirmedAt noShowAt car driver supplier reconciliationStatus holdDetail closeWithBalance depositSettlement depositDisposition contactLog')
      .populate([{ path: 'car', select: 'name licensePlate' }, { path: 'driver', select: 'fullName email phone language' }])
      .sort({ to: 1 })
      .lean()
    // One delivery-log read for every row: last sent money reminder
    // + how many were sent (the chase history, no new stored fields).
    const bookingIds = bookings.map((booking) => String(booking._id))
    const reminderRows = bookingIds.length > 0 ? await NotificationDelivery.find({
      subjectType: 'booking',
      subjectId: { $in: bookingIds },
      templateKey: { $in: MONEY_REMINDER_TEMPLATE_KEYS },
      status: 'sent',
    }).select('subjectId sentAt dedupeKey').lean() : []
    const remindersByBooking = new Map<string, { lastRemindedAt?: Date, reminderCount: number }>()
    // R9-34 — reminderCount counts reminder EVENTS (distinct
    // dedupeKeys), not delivery rows: one event fans out to a row per
    // channel, so the row count overstated the chase ~2x. Rows with no
    // dedupeKey (legacy) fall back to their own _id, i.e. count once.
    // The R10-C03 customer leg shares the template key under its own
    // `-customer:` dedupe key; the receivables row counts the staff
    // chase events, so customer-leg rows are skipped here.
    const seenDedupeKeysByBooking = new Map<string, Set<string>>()
    // R6-28 — the merge is shared: the Void holds get the same
    // second read below, so their rows show the real chase history.
    const mergeReminderRows = (rows: { subjectId?: unknown, sentAt?: Date | string | null, dedupeKey?: string, _id?: unknown }[]) => {
      for (const delivery of rows) {
        if (delivery.dedupeKey && delivery.dedupeKey.includes('-customer:')) {
          continue
        }
        const key = String(delivery.subjectId)
        const entry = remindersByBooking.get(key) || { lastRemindedAt: undefined, reminderCount: 0 }
        const dedupeKey = delivery.dedupeKey || `row:${String(delivery._id || '')}`
        const seen = seenDedupeKeysByBooking.get(key) || new Set<string>()
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey)
          entry.reminderCount += 1
        }
        seenDedupeKeysByBooking.set(key, seen)
        const sentAt = delivery.sentAt ? new Date(delivery.sentAt) : undefined
        if (sentAt && (!entry.lastRemindedAt || sentAt.getTime() > entry.lastRemindedAt.getTime())) {
          entry.lastRemindedAt = sentAt
        }
        remindersByBooking.set(key, entry)
      }
    }
    mergeReminderRows(reminderRows)
    // Car-Pro R2 28 Dec 2026 — a WhatsApp chase from this row logs a
    // contact (context 'receivables-chase'), never a payment. Those
    // contacts are chase history exactly like a sent reminder, so
    // last-reminded / count read them too; confirm-queue calls and
    // return-alert contacts stay out (different job).
    for (const booking of bookings) {
      const log = (booking as unknown as { contactLog?: Array<{ at?: Date | string, channel?: string, context?: string }> }).contactLog || []
      for (const entry of log) {
        if (entry.context !== 'receivables-chase') {
          continue
        }
        const key = String(booking._id)
        const current = remindersByBooking.get(key) || { lastRemindedAt: undefined, reminderCount: 0 }
        current.reminderCount += 1
        const at = entry.at ? new Date(entry.at) : undefined
        if (at && (!current.lastRemindedAt || at.getTime() > current.lastRemindedAt.getTime())) {
          current.lastRemindedAt = at
        }
        remindersByBooking.set(key, current)
      }
    }
    const rows: ReceivableRow[] = []
    const paidInFullRows: ReceivableRow[] = []
    // One row builder shared by the live bookings and the Void holds
    // below, so the two lists cannot drift apart. The builder reports
    // the LEDGER figures; Void-hold rows override them afterwards
    // (provider legs added — see below).
    const buildReceivableRow = async (
      booking: (typeof bookings)[number],
      reminders: { lastRemindedAt?: Date, reminderCount: number },
    ): Promise<ReceivableRow> => {
      // R11-N04 — a Completed row ages from its completion date, not
      // from `now` (same shape as getOverdueBookings): the
      // closeWithBalance.recordedAt when the contract was closed
      // with a balance, else the rental end. Without it daysOverdue
      // reads 0 for a balance closed days ago.
      const closeWithBalance = (booking as unknown as { closeWithBalance?: { recordedAt?: Date | string } }).closeWithBalance
      const completionAt = booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
        ? (closeWithBalance?.recordedAt ? new Date(closeWithBalance.recordedAt) : new Date(booking.to))
        : undefined
      const receivable = await getContractReceivable(booking as unknown as Parameters<typeof getContractReceivable>[0], completionAt)
      // B2 — shared deposit truth: a settled caution is neither due
      // nor held, however the net Deposit leg reads after the return
      // reversals / kept Charge credits.
      const depositDue = round2(receivable.depositDue)
      const depositHeld = round2(receivable.depositHeld)
      const dueAt = receivable.dueAt ? new Date(receivable.dueAt) : undefined
      const daysOverdue = receivable.overdue && dueAt
        ? Math.max(0, Math.floor((casablancaDayStart(now).getTime() - casablancaDayStart(dueAt).getTime()) / 86400000))
        : 0
      // R7-29 — whole Casablanca wall days since confirmation, not
      // 24h periods: same wall-day diff as daysOverdue above.
      const confirmedAt = (booking as unknown as { confirmedAt?: Date | string | null }).confirmedAt
        ? new Date((booking as unknown as { confirmedAt: Date | string }).confirmedAt) : undefined
      const daysSinceConfirmation = confirmedAt
        ? Math.max(0, Math.floor((casablancaDayStart(now).getTime() - casablancaDayStart(confirmedAt).getTime()) / 86400000))
        : 0
      // §3.1 — TWO due dates, not one: the payment due date is the
      // hold deadline for a pay-later hold, the pickup day for an
      // unpaid booking whose pickup is still ahead, else the shared
      // dueAt (rental end / completion). Without it the most urgent
      // receivables (unpaid pickups today/tomorrow) never age.
      const expireAt = (booking as unknown as { expireAt?: Date | string | null }).expireAt
        ? new Date((booking as unknown as { expireAt: Date | string }).expireAt) : undefined
      const from = booking.from ? new Date(booking.from) : undefined
      const paymentDueAt = expireAt
        ? expireAt
        : (receivable.outstandingBalance > 0 && from && from.getTime() > now.getTime() ? from : dueAt)
      const daysToPaymentDue = paymentDueAt
        ? Math.floor((casablancaDayStart(paymentDueAt).getTime() - casablancaDayStart(now).getTime()) / 86400000)
        : null
      const lifecycle = (booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft) as bookcarsTypes.ContractLifecycle
      const status = booking.status as bookcarsTypes.BookingStatus
      const noShowAt = (booking as unknown as { noShowAt?: Date | string | null }).noShowAt
      const row: ReceivableRow = {
        booking: booking as unknown as bookcarsTypes.Booking,
        outstandingBalance: receivable.outstandingBalance,
        depositDue,
        depositHeld,
        dueAt,
        overdue: receivable.overdue,
        currency: receivable.currency,
        daysOverdue,
        daysSinceConfirmation,
        paymentDueAt,
        daysToPaymentDue,
        lastRemindedAt: reminders.lastRemindedAt,
        reminderCount: reminders.reminderCount,
        // Paid in full means nothing is owed at all (rent AND deposit
        // collected). A rent-paid / deposit-due row is still listed in
        // paidInFullRows (its rent is paid in full) with the deposit
        // due visible — it must not vanish from every list.
        paidInFull: receivable.outstandingBalance <= 0 && depositDue <= 0,
        paidRent: round2(receivable.postedPayments),
        // R5-08 — copy the ledger's overpaidAmount onto the row (was
        // computed by getContractReceivable but dropped here, so an
        // overpaid hold showed outstandingBalance 0 with paidRent above
        // the contract total and the manager had to subtract by hand).
        overpaidAmount: round2(receivable.overpaidAmount),
        contractTotal: round2(receivable.rentalTotalInclVat + receivable.approvedCharges),
        chargeCash: round2(receivable.chargeCash),
        depositKept: round2(receivable.depositKept),
        cashToCollect: round2(receivable.cashToCollect),
        ageBucket: receivableAgeBucket(daysOverdue),
        lifecycle,
        status,
        pickupAt: from,
        holdExpiresAt: expireAt,
        // R6-21 — the hold stamp rides the row from the builder, so
        // every queue (live bookings AND Void holds) surfaces it from
        // one place. Older held rows (stamped before this release)
        // carry no reason and show none, which is the honest state.
        holdReason: (booking as unknown as { reconciliationStatus?: string }).reconciliationStatus,
        holdDetail: (booking as unknown as { holdDetail?: string }).holdDetail,
        // The actions already exist; the endpoint only exposes what
        // the UI needs to show them. canCancel mirrors the staff-cancel
        // guard (pre-handover only); canMarkNoShow mirrors markNoShow
        // (Draft/Confirmed, unpaid, pickup passed, not already marked).
        actions: {
          canTakePayment: receivable.outstandingBalance > 0,
          // Full-SAAS 2026-12-24 (Track B): a paid website booking
          // (Deposit/Paid/PaidInFull, lifecycle Draft) is confirmable
          // by staff — mirrors confirmReservation's own guard.
          canConfirm: lifecycle === bookcarsTypes.ContractLifecycle.Draft && status !== bookcarsTypes.BookingStatus.Cancelled && status !== bookcarsTypes.BookingStatus.Void,
          canCancel: lifecycle === bookcarsTypes.ContractLifecycle.Draft || lifecycle === bookcarsTypes.ContractLifecycle.Confirmed,
          canMarkNoShow: (lifecycle === bookcarsTypes.ContractLifecycle.Draft || lifecycle === bookcarsTypes.ContractLifecycle.Confirmed)
            && status === bookcarsTypes.BookingStatus.Pending && !!from && from.getTime() <= now.getTime() && !noShowAt,
        },
      }
      return row
    }
    for (const booking of bookings) {
      // ?clientId= filters by the booking's driver.
      const driver = booking.driver as unknown as { _id?: unknown } | string | null | undefined
      const driverId = typeof driver === 'object' && driver !== null ? String(driver._id || '') : String(driver || '')
      if (clientId && driverId !== clientId) {
        continue
      }
      const reminders = remindersByBooking.get(String(booking._id)) || { lastRemindedAt: undefined, reminderCount: 0 }
      const row = await buildReceivableRow(booking, reminders)
      if (row.outstandingBalance > 0) {
        rows.push(row)
      } else if (row.lifecycle !== bookcarsTypes.ContractLifecycle.Completed) {
        // Completed contracts are history, not receivables: a paid
        // Completed booking belongs to reports, not to this chase.
        paidInFullRows.push(row)
      }
    }
    // R4-02 / R3-01 follow-on — Void holds are the review queue's
    // other half: a checkout placeholder the provider took money for
    // but whose finalisation conflicted (or whose refund failed, or
    // whose provider was unreachable — R4-01/R4-03 defuse the same
    // way). The main query excludes Void, so they need their own
    // narrow query — and their own list, so no other filter ever
    // sees them: only the paid-unconfirmed case merges them in.
    // The gate is 'deadline extended beyond the normal checkout
    // fuse': a live checkout's expireAt is at most BOOKING_EXPIRE_AT
    // (~70 min) out and a never-swept placeholder's is already past,
    // while a sweeper-held booking's is ~7 days out
    // (HELD_BOOKING_REVIEW_EXPIRE_AT). Two known approximations,
    // both resolved by the retry (which re-verifies at the provider):
    // (1) the last ~70 min of a hold window read as 'not held' until
    // the sweeper re-holds it; (2) a provider-error hold's figures
    // assume the provider payment (unverified until the retry).
    // The figures preview the post-finalise ledger: the ledger has
    // no legs (finalisation posts them only after the availability
    // save succeeds), so the provider legs are added to the posted
    // figures and the outstanding is reduced by the provider rent
    // leg. Deposit mode: the provider took the deposit only, so the
    // rent stays outstanding and collectible (canTakePayment).
    const voidHoldRows: ReceivableRow[] = []
    const voidHoldBookings = await Booking.find({
      ...getScope(req),
      status: bookcarsTypes.BookingStatus.Void,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      expireAt: { $gt: new Date(now.getTime() + env.BOOKING_EXPIRE_AT * 1000) },
      financialSnapshot: { $exists: true },
      $or: [
        { sessionId: { $regex: '^cs_' } },
        { paymentIntentId: { $nin: [null, ''] } },
        { paypalOrderId: { $nin: [null, ''] } },
      ],
      deletedAt: null,
    })
      // R5-05 — the hold reason the sweeper stamped at defuse time.
      .select('_id reference price financialSnapshot from to lifecycle status expireAt confirmedAt noShowAt car driver supplier reconciliationStatus holdDetail depositSettlement depositDisposition')
      .populate([{ path: 'car', select: 'name licensePlate' }, { path: 'driver', select: 'fullName email phone language' }])
      .sort({ to: 1 })
      .lean()
    // R6-28 — the Void holds' chase history lives in the same
    // delivery log (their hold notifiers claim there): a second
    // read for the void-hold ids, merged into the same map, so the
    // paid-unconfirmed rows show their real lastRemindedAt and
    // reminderCount instead of the empty defaults.
    const voidHoldIds = voidHoldBookings.map((booking) => String(booking._id))
    if (voidHoldIds.length > 0) {
      mergeReminderRows(await NotificationDelivery.find({
        subjectType: 'booking',
        subjectId: { $in: voidHoldIds },
        templateKey: { $in: MONEY_REMINDER_TEMPLATE_KEYS },
        status: 'sent',
      }).select('subjectId sentAt dedupeKey').lean())
    }
    for (const booking of voidHoldBookings) {
      // ?clientId= filters by the booking's driver.
      const driver = booking.driver as unknown as { _id?: unknown } | string | null | undefined
      const driverId = typeof driver === 'object' && driver !== null ? String(driver._id || '') : String(driver || '')
      if (clientId && driverId !== clientId) {
        continue
      }
      // R6-28 — the Void-hold row carries its real chase history
      // (the second delivery read above), not the empty defaults.
      const reminders = remindersByBooking.get(String(booking._id)) || { lastRemindedAt: undefined, reminderCount: 0 }
      const row = await buildReceivableRow(booking, reminders)
      const snapshot = booking.financialSnapshot as unknown as bookcarsTypes.BookingFinancialSnapshot | undefined
      const legs = splitCheckoutLegs(snapshot)
      row.paidRent = round2(row.paidRent + legs.rent)
      row.depositHeld = round2(row.depositHeld + legs.deposit)
      row.depositDue = Math.max(0, round2(Number(snapshot?.depositAmount || 0) - row.depositHeld))
      row.outstandingBalance = Math.max(0, round2(row.outstandingBalance - legs.rent))
      row.cashToCollect = round2(row.outstandingBalance + row.depositDue)
      row.paidInFull = row.outstandingBalance <= 0 && row.depositDue <= 0
      // R5-05 / R6-21 — the hold reason rides the row from the
      // builder now; the Void loop no longer copies it after the
      // call (the R5-05 note about older unstamped rows lives
      // with the builder).
      // R5-08 — the row keeps the LEDGER overpaidAmount (0 here: no legs
      // are posted until finalisation). Do NOT recompute it from the
      // previewed figures: the ledger definition nets only rent legs +
      // charge credits against rental total + approved charges + VAT
      // (contractReceivable.ts), while deposits are never netted against
      // rent — max(0, paidRent + depositHeld - contractTotal - depositDue)
      // would misstate it.
      // R5-04 — the rent on a Void hold becomes collectible only after
      // the retry confirms the booking: postWithinSession refuses Void
      // bookings, so offering TAKE_PAYMENT here is a dead end (the save
      // fails with "Rental contract not found"). The retry button is the
      // action on this row; take payment appears once the booking is Paid.
      row.actions.canTakePayment = false
      row.actions.canConfirm = false
      voidHoldRows.push(row)
    }
    // Filters apply to the outstanding rows; a filtered view shows
    // only matching outstanding rows (paid-in-full rows are returned
    // only for filter=all and filter=paid-in-full).
    let filteredRows = rows
    let filteredPaidInFullRows = paidInFullRows
    switch (filter as ReceivablesFilter) {
      case 'overdue':
        filteredRows = rows.filter((row) => row.overdue)
        filteredPaidInFullRows = []
        break
      case 'due-soon':
        filteredRows = rows.filter((row) => row.daysToPaymentDue !== null && row.daysToPaymentDue >= 0 && row.daysToPaymentDue <= 1)
        filteredPaidInFullRows = []
        break
      case 'confirmed-unpaid':
        filteredRows = rows.filter((row) => row.lifecycle === bookcarsTypes.ContractLifecycle.Confirmed && row.outstandingBalance > 0)
        filteredPaidInFullRows = []
        break
      case 'paid-unconfirmed':
        // GH-32 — fully-paid Draft holds (refresh failed) live in the
        // paid-in-full rows, not the outstanding rows: serve them here
        // so the receivables tab can show + retry them.
        // R4-02 / R3-01 follow-on — Void holds (provider-paid,
        // finalisation conflicted) join them: the queue is the review
        // surface for held bookings, and the retry button on each row
        // re-runs the provider reconcile. Void holds live in their own
        // list so no other filter ever sees them.
        filteredRows = [
          ...paidInFullRows.filter((row) => row.lifecycle === bookcarsTypes.ContractLifecycle.Draft && row.status === bookcarsTypes.BookingStatus.Pending),
          ...voidHoldRows,
        ]
        filteredPaidInFullRows = []
        break
      case 'holds-expiring':
        // R5-10 — Void holds join the expiring list: their holdExpiresAt
        // is the sweeper's review deadline (carried by buildReceivableRow),
        // and a hold in its last 24 h belongs here as much as a pay-later
        // hold does. (The paid-unconfirmed queue still shows them too.)
        filteredRows = [...rows, ...voidHoldRows].filter((row) => !!row.holdExpiresAt
          && row.holdExpiresAt.getTime() > now.getTime()
          && row.holdExpiresAt.getTime() <= now.getTime() + 24 * 60 * 60 * 1000)
        filteredPaidInFullRows = []
        break
      case 'paid-in-full':
        filteredRows = []
        break
      case 'age-current':
        filteredRows = rows.filter((row) => row.ageBucket === 'current')
        filteredPaidInFullRows = []
        break
      case 'age-1-7':
        filteredRows = rows.filter((row) => row.ageBucket === '1-7')
        filteredPaidInFullRows = []
        break
      case 'age-8-30':
        filteredRows = rows.filter((row) => row.ageBucket === '8-30')
        filteredPaidInFullRows = []
        break
      case 'age-30-plus':
        filteredRows = rows.filter((row) => row.ageBucket === '30+')
        filteredPaidInFullRows = []
        break
      default:
        break
    }
    // Default sort: age-desc (oldest money first), outstanding as
    // tie-break. Paid-in-full rows sort by pickup ascending.
    filteredRows.sort((a, b) => b.daysOverdue - a.daysOverdue || b.outstandingBalance - a.outstandingBalance)
    filteredPaidInFullRows.sort((a, b) => (a.pickupAt?.getTime() || 0) - (b.pickupAt?.getTime() || 0) || b.contractTotal - a.contractTotal)
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      rows: filteredRows,
      paidInFullRows: filteredPaidInFullRows,
      // R2-B04 - the summary totals are filter-independent: they are
      // the agency's outstanding / overdue money, not the current
      // view's. A filtered view (paid-in-full, due-soon, an age
      // bucket) must never zero the OVERDUE card. The rows stay
      // filtered; only the totals read the unfiltered collections.
      // (Still scoped by ?clientId=: the driver check runs before the
      // rows are built, so a client-filtered view totals that client.)
      outstandingTotal: round2(rows.reduce((sum, row) => sum + row.outstandingBalance, 0)),
      overdueTotal: round2(rows.filter((row) => row.overdue).reduce((sum, row) => sum + row.outstandingBalance, 0)),
      // R2-B16 - the count is the paid-in-full FLAG, not the list
      // length: a rent-paid / deposit-due row is listed (so it does
      // not vanish) but it still owes a deposit. rentPaidCount is the
      // list length, kept so the tab's row count still has a name.
      // R8-27 — the count reads the UNFILTERED rows, like the money
      // totals above (R2-B04): a filtered view (overdue, due-soon, an
      // age bucket) used to zero the paid-in-full card while the
      // OVERDUE card kept its agency-wide figure. rentPaidCount stays
      // view-scoped — it is the visible list's length.
      paidInFullCount: paidInFullRows.filter((row) => row.paidInFull).length,
      rentPaidCount: filteredPaidInFullRows.length,
    })
  } catch (err) {
    logger.error(`[rentalPayment.overdue] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// GH-11 — pending refunds: money the agency owes back. One row per
// Cancelled booking whose cancellationRecord.refundStatus is
// 'pending' (a wire refund with no bank movement, or a `manual`
// refund decision). Amounts come from the cancellation record — the
// audit trail of the cancel — never recomputed from live payments.
// NEW-P2-03 — plus one row per Completed contract whose
// overpaidDisposition sits at refundStatus 'pending' (refund / credit
// disposition from complete()): the amount is the disposition amount
// less Rent debits recorded since completion.
// The reminder until resolved is the auto pass's pending-refund event
// (autoReminders.ts), owner-only. Q20 (a configurable/different
// owner) stays open; the owner here is the agency owner.
export interface PendingRefundRow {
  booking: bookcarsTypes.Booking
  amount: number
  currency: string
  method: bookcarsTypes.RentalPaymentMethod | null
  methods: Array<{ method: bookcarsTypes.RentalPaymentMethod, amount: number }>
  reason: string
  since?: Date
  refundDecision: bookcarsTypes.CancelRefundDecision
  wireRefundPending: boolean
  rentPaid: number
  depositPaid: number
  refundedRent: number
  refundedDeposit: number
  // R8-18 (D5) — charge credits reversed on staff cancel, in neither
  // rentPaid nor depositPaid (R7-25 bucket); subtracted from the row
  // amount like refundedRent/refundedDeposit.
  refundedCharge: number
  // NEW-P2-03 — which chase the row comes from: 'cancel' (a cancelled
  // booking's cancellationRecord, the default) or 'overpaid' (a
  // completed contract's overpaidDisposition at refundStatus
  // 'pending'). dispositionAction names the overpaid instruction
  // ('refund' | 'credit') for overpaid rows.
  kind?: 'cancel' | 'overpaid'
  dispositionAction?: 'refund' | 'credit'
}

export const pendingRefunds = async (req: Request, res: Response) => {
  try {
    const bookings = await Booking.find({
      ...getScope(req),
      status: bookcarsTypes.BookingStatus.Cancelled,
      'cancellationRecord.refundStatus': 'pending',
      deletedAt: null,
    })
      .select('_id reference price financialSnapshot to lifecycle status car driver supplier cancellationRecord')
      .populate([{ path: 'car', select: 'name licensePlate' }, { path: 'driver', select: 'fullName email phone language' }])
      .sort({ 'cancellationRecord.cancelledAt': 1 })
      .lean()
    const rows: PendingRefundRow[] = []
    // Per-method split of what is still owed: Posted credits minus
    // Posted debits, except a bank-transfer debit with no bank
    // movement - that wire has not been sent, so it must not shrink
    // the split (22 Dec 2026, same rule as the R18 netting above).
    const methodsSplit = async (bookingId: mongoose.Types.ObjectId) => {
      const posted = await RentalPayment.find({
        booking: bookingId,
        $or: postedStatusOr,
      }).select('_id method amount direction').lean()
      const byMethod = new Map<bookcarsTypes.RentalPaymentMethod, number>()
      for (const payment of posted) {
        if (payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
          && payment.method === bookcarsTypes.RentalPaymentMethod.BankTransfer
          && !(await CashMovement.exists({ rentalPayment: payment._id }))) {
          continue
        }
        const method = payment.method as bookcarsTypes.RentalPaymentMethod
        const signed = payment.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -Number(payment.amount || 0) : Number(payment.amount || 0)
        byMethod.set(method, (byMethod.get(method) || 0) + signed)
      }
      return [...byMethod.entries()]
        .map(([method, total]) => ({ method, amount: round2(total) }))
        .sort((a, b) => b.amount - a.amount)
    }
    for (const booking of bookings) {
      const record = (booking as unknown as { cancellationRecord?: {
        reason?: string, cancelledAt?: Date, refundDecision?: bookcarsTypes.CancelRefundDecision,
        rentPaid?: number, depositPaid?: number, refundedRent?: number, refundedDeposit?: number,
        refundedCharge?: number, pendingRefundAmount?: number, keptPerD2?: number,
        partialRefundAmount?: number, forfeitedAmount?: number,
      } }).cancellationRecord
      if (!record) {
        continue
      }
      const rentPaid = Number(record.rentPaid || 0)
      const depositPaid = Number(record.depositPaid || 0)
      const refundedRent = Number(record.refundedRent || 0)
      const refundedDeposit = Number(record.refundedDeposit || 0)
      // R8-18 (D5) — the reversed Charge credit already returned that
      // money, so it is subtracted here; before R7-25 it was counted
      // inside refundedRent, after R7-25 it was counted nowhere and
      // the row overstated the amount owed by exactly the credit.
      const refundedCharge = Number(record.refundedCharge || 0)
      // R13-LIFE-02 — a no-show record carries pendingRefundAmount
      // (the deposit remainder still owed): the generic figure would
      // count the kept first day + the forfeited deposit as owed, so
      // when the figure is present it replaces the generic math, plus
      // any wire rent still to send (a wire reversal with no bank
      // movement). Records without the figure keep the generic math.
      const pendingRefundAmount = Number(record.pendingRefundAmount)
      const wirePendingAmount = await getPendingWireRefundAmount(booking._id)
      // R15-B8 — the row amount is what is still owed back, matching
      // markManualRefundDone's expected figure: keptPerD2 (and a
      // forfeited deposit) is money the agency keeps, never owed;
      // a partial decision owes its partial amount less what was
      // already refunded; a wire reversal with no bank movement
      // owes exactly the wire remainder still to send.
      const alreadyRefunded = refundedRent + refundedDeposit + refundedCharge
      // R18 — a refund debit recorded manually through the Payments
      // dialog (Posted, rent/deposit, no reversedFrom) since the
      // cancellation shrinks/clears this row. Reversal debits carry
      // reversedFrom and are already reflected in refundedRent/
      // refundedDeposit/wirePending, so they are excluded here.
      // 22 Dec 2026 — a bank-transfer debit with NO bank movement is
      // not money sent: it is the wire refund still to send (the
      // legacy Posted shape of a wire reversal, or a wire recorded
      // before the bank session existed). Netting it cleared the
      // row while the customer had received nothing, so wire debits
      // count only once a CashMovement proves the money left.
      const manualDebitPayments = await RentalPayment.find({
        booking: booking._id,
        direction: bookcarsTypes.RentalPaymentDirection.Debit,
        purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentPurpose.Deposit] },
        $and: [
          { $or: [{ reversedFrom: { $exists: false } }, { reversedFrom: null }] },
          { $or: postedStatusOr },
        ],
        ...(record.cancelledAt ? { createdAt: { $gte: new Date(record.cancelledAt) } } : {}),
      }).select('_id amount method').lean()
      let manualDebitsTotal = 0
      for (const debit of manualDebitPayments) {
        if (debit.method === bookcarsTypes.RentalPaymentMethod.BankTransfer
          && !(await CashMovement.exists({ rentalPayment: debit._id }))) {
          continue
        }
        manualDebitsTotal += Number(debit.amount || 0)
      }
      const manualDebits = round2(manualDebitsTotal)
      const grossAmount = Number.isFinite(pendingRefundAmount)
        ? round2(Math.max(0, pendingRefundAmount + wirePendingAmount))
        : wirePendingAmount > 0 && (record.refundDecision === 'full' || record.refundDecision === 'partial')
          ? round2(wirePendingAmount)
          : record.refundDecision === 'partial'
            ? round2(Math.max(0, Number(record.partialRefundAmount || 0) - alreadyRefunded))
            : round2(Math.max(0, rentPaid + depositPaid - alreadyRefunded
              - Number(record.keptPerD2 || 0) - Number(record.forfeitedAmount || 0)))
      const amount = round2(Math.max(0, grossAmount - manualDebits))
      if (amount <= 0) {
        continue
      }
      const receivable = await getContractReceivable(booking as unknown as Parameters<typeof getContractReceivable>[0])
      // The refund most likely follows the largest posted leg; the
      // full per-method split is returned alongside it.
      // R6-33 — Posted debits join the split, signed (a debit
      // subtracts): a method that was partly refunded must show
      // what is still owed, not the gross leg. The row amount stays
      // the cancellation-record figure (B12 5c — carried, not this
      // pack).
      // R9-33 — the shared postedStatusOr predicate, not a literal
      // Posted: legacy null/missing-status rows count too.
      const methods = await methodsSplit(booking._id)
      // Wire-pending, exactly as executeStaffCancel flags it: a
      // `full`-decision wire reversal with no bank movement.
      // R13-LIFE-02 — a no-show record's wire rent still to send is
      // the reversal-debit figure (real reversals carry status
      // Reversed, which the Posted-only query below would miss), so
      // when the record carries pendingRefundAmount the flag comes
      // from that figure instead.
      // R15-B8 — the wire figure itself is the flag (real reversal
      // rows carry status Reversed, so a Posted-only query missed
      // them); the legacy Posted-debit check stays as an OR for
      // rows recorded before reversal rows carried that status.
      let wireRefundPending = wirePendingAmount > 0
      if (!wireRefundPending && record.refundDecision === 'full') {
        const reversals = await RentalPayment.find({
          booking: booking._id,
          $or: postedStatusOr,
          direction: bookcarsTypes.RentalPaymentDirection.Debit,
          method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
        }).select('_id').lean()
        for (const reversal of reversals) {
          if (!(await CashMovement.exists({ rentalPayment: reversal._id }))) {
            wireRefundPending = true
            break
          }
        }
      }
      rows.push({
        booking: booking as unknown as bookcarsTypes.Booking,
        amount,
        currency: receivable.currency,
        method: methods[0]?.method ?? null,
        methods,
        reason: record.reason || '',
        since: record.cancelledAt,
        refundDecision: record.refundDecision || 'manual',
        wireRefundPending,
        rentPaid,
        depositPaid,
        refundedRent,
        refundedDeposit,
        refundedCharge,
      })
    }
    // NEW-P2-03 — overpaid completions: a Completed contract whose
    // overpaidDisposition sits at refundStatus 'pending' (action refund
    // or credit) owes the disposition amount back to the customer. The
    // row amount is the disposition amount less Rent debits recorded
    // since completion (staff recording the refund through the Payments
    // dialog shrinks the row; it drops out once the full amount is
    // back). A 'credit' disposition is never cleared by a debit — it
    // stays until staff mark it done (mark-manual-refund-done). The
    // refund decision reads 'manual': the money goes back in the
    // provider dashboard / as an applied credit, chased like a manual
    // cancel refund.
    const overpaidBookings = await Booking.find({
      ...getScope(req),
      status: { $ne: bookcarsTypes.BookingStatus.Cancelled },
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      'overpaidDisposition.refundStatus': 'pending',
      deletedAt: null,
    })
      .select('_id reference price financialSnapshot to lifecycle status car driver supplier overpaidDisposition')
      .populate([{ path: 'car', select: 'name licensePlate' }, { path: 'driver', select: 'fullName email phone language' }])
      .sort({ 'overpaidDisposition.recordedAt': 1 })
      .lean()
    for (const booking of overpaidBookings) {
      const disposition = (booking as unknown as { overpaidDisposition?: {
        action?: 'refund' | 'credit' | 'keep', reason?: string, amount?: number, recordedAt?: Date,
      } }).overpaidDisposition
      if (!disposition || (disposition.action !== 'refund' && disposition.action !== 'credit')) {
        continue
      }
      const owedAmount = Number(disposition.amount || 0)
      if (owedAmount <= 0) {
        continue
      }
      const recordedAt = disposition.recordedAt ? new Date(disposition.recordedAt) : new Date(0)
      const refundedRent = round2(await getRentDebitsSince(booking._id, recordedAt))
      const amount = round2(Math.max(0, owedAmount - refundedRent))
      if (amount <= 0) {
        continue
      }
      const receivable = await getContractReceivable(booking as unknown as Parameters<typeof getContractReceivable>[0])
      const methods = await methodsSplit(booking._id)
      rows.push({
        booking: booking as unknown as bookcarsTypes.Booking,
        amount,
        currency: receivable.currency,
        method: methods[0]?.method ?? null,
        methods,
        reason: `Overpaid at completion (${disposition.action}): ${disposition.reason || ''}`.trim(),
        since: disposition.recordedAt,
        refundDecision: 'manual',
        wireRefundPending: false,
        rentPaid: receivable.postedPayments,
        depositPaid: receivable.depositPayments,
        refundedRent,
        refundedDeposit: 0,
        refundedCharge: 0,
        kind: 'overpaid',
        dispositionAction: disposition.action,
      })
    }
    res.json({
      rows,
      count: rows.length,
      total: round2(rows.reduce((sum, row) => sum + row.amount, 0)),
      currency: rows[0]?.currency || env.BASE_CURRENCY.toUpperCase(),
    })
  } catch (err) {
    logger.error(`[rentalPayment.pendingRefunds] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// R13-DATA-02 — isDuplicateKeyError moved to utils/ledger.ts (exported):
// the create catch below and the ledger's own E11000 rescues share it.
// The local const used to live here, defined AFTER create — referencing
// it from create's catch would TDZ-error.

// F6 / W3 C-7 — manually link a posted cash payment into a chosen open
// cash session: the repair path for payments posted while no session
// was open, or before the linkage existed. A payment that already has
// a drawer movement is refused (409) — the link is single, never
// duplicated. Non-cash or non-posted payments cannot link (409).

/**
 * WhatsApp payment flow — the staff queue: customer-declared bank
 * transfers (Pending, source WhatsApp) awaiting confirmation, oldest
 * first, with the booking/driver/car and the live outstanding balance
 * so staff decide with the money in view. ReadPayments, agency-scoped
 * like the list. Confirm reuses POST /:id/confirm (RecordPayments,
 * counter agents never confirm); reject is rejectWhatsApp below.
 */
export const whatsappQueue = async (req: Request, res: Response) => {
  try {
    // R16 P3-2 — paginated (default page 1, size 50, max 100 via the
    // shared pagination parser) with the total count, instead of an
    // unbounded find. The response stays backward-compatible: `rows`
    // and `count` (now the TOTAL queue size, as before when the whole
    // queue was returned) plus `total`/`page`/`size`. Receivables for
    // the page are computed in ONE batched pass
    // (getContractReceivables), not one aggregate set per claim.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter = {
      ...getScope(req),
      source: bookcarsTypes.RentalPaymentSource.WhatsApp,
      // R16 P2-3 — refund-owed claims stay in the queue until cleared.
      status: { $in: [bookcarsTypes.RentalPaymentStatus.Pending, bookcarsTypes.RentalPaymentStatus.RefundOwed] },
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
    }
    const total = await RentalPayment.countDocuments(filter)
    const claims = await RentalPayment.find(filter)
      .sort({ createdAt: 1, _id: 1 })
      .skip(paginationSkip(pagination))
      .limit(pagination.size)
      .populate(populatedPaths)
    type QueueBooking = {
      _id: mongoose.Types.ObjectId, reference?: string, from?: Date, price?: number,
      financialSnapshot?: env.Booking['financialSnapshot'], to?: Date, lifecycle?: bookcarsTypes.ContractLifecycle,
      status?: bookcarsTypes.BookingStatus, supplier?: mongoose.Types.ObjectId,
      car?: { _id?: mongoose.Types.ObjectId, name?: string }, driver?: { fullName?: string, phone?: string },
    }
    const receivables = await getContractReceivables(claims.map((claim) => {
      const booking = claim.booking as unknown as QueueBooking
      return {
        _id: booking._id, price: booking.price, financialSnapshot: booking.financialSnapshot,
        to: booking.to, lifecycle: booking.lifecycle, supplier: booking.supplier, car: booking.car,
      }
    }))
    const now = new Date()
    const rows: bookcarsTypes.WhatsAppPaymentQueueRow[] = []
    for (const claim of claims) {
      const booking = claim.booking as unknown as QueueBooking
      const receivable = receivables.get(String(booking._id))
      if (!receivable) {
        continue
      }
      // R16 P2-3 — surface claims that cannot simply confirm, even
      // when a terminal path missed the refund-owed flip.
      const terminalBooking = booking.status === bookcarsTypes.BookingStatus.Cancelled
        || booking.status === bookcarsTypes.BookingStatus.Void
        || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
      const exceedsOutstanding = claim.status === bookcarsTypes.RentalPaymentStatus.Pending
        && Number(claim.amount || 0) > receivable.outstandingBalance + 0.005
      // R16 P3-3 — a Pending claim undecided past the expiry window is
      // flagged stale for staff (the customer may redeclare; that
      // moves this claim to refund-owed review, never a silent reject).
      const declaredAt = (claim as { createdAt?: Date }).createdAt
      const stale = claim.status === bookcarsTypes.RentalPaymentStatus.Pending
        && isWhatsAppClaimStale(declaredAt, now, env.WHATSAPP_CLAIM_EXPIRY_DAYS)
      const needsReview = claim.status === bookcarsTypes.RentalPaymentStatus.RefundOwed || terminalBooking || exceedsOutstanding || stale
      rows.push({
        payment: claim.toJSON() as unknown as bookcarsTypes.RentalPayment,
        bookingReference: booking.reference,
        driverName: booking.driver?.fullName,
        driverPhone: booking.driver?.phone,
        carName: booking.car?.name,
        pickupAt: booking.from,
        outstandingBalance: receivable.outstandingBalance,
        currency: receivable.currency,
        bookingStatus: booking.status,
        needsReview,
        reviewReason: claim.status === bookcarsTypes.RentalPaymentStatus.RefundOwed
          ? (claim.refundOwedReason || 'Refund owed / needs review')
          : terminalBooking
            ? 'Booking is cancelled/void; refund owed / needs review'
            : exceedsOutstanding
              ? 'Declared amount exceeds the outstanding balance; confirm the received amount or reject the excess'
              : stale
                ? `Declared more than ${env.WHATSAPP_CLAIM_EXPIRY_DAYS} day(s) ago and still undecided; the customer may declare again`
                : undefined,
        stale,
        declaredAt,
      })
    }
    res.json({ rows, count: total, total, page: pagination.page, size: pagination.size })
  } catch (err) {
    logger.error(`[rentalPayment.whatsappQueue] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * WhatsApp payment flow — staff mark a declared transfer not received.
 * The claim flips Pending -> Rejected atomically (a concurrent confirm
 * wins or loses cleanly, never both), with who/when/why recorded; the
 * reason is shown back to the customer, who may declare again. No
 * money moves: a Pending entry never counted toward totals.
 * RecordPayments; counter agents never decide, same as confirm.
 */
export const rejectWhatsApp = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!user || !mongoose.isValidObjectId(req.params.id) || reason.length < 3 || reason.length > 1000) {
      res.status(400).send('A reason (3-1000 characters) is required to reject a WhatsApp payment declaration')
      return
    }
    if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent) {
      res.status(403).send('Counter agents cannot reject payment entries')
      return
    }
    const rejected = await RentalPayment.findOneAndUpdate(
      {
        _id: req.params.id,
        ...getScope(req),
        source: bookcarsTypes.RentalPaymentSource.WhatsApp,
        // R16 P2-3 — a refund-owed claim is cleared the same way, with
        // a reason (refund sent / transfer never arrived).
        status: { $in: [bookcarsTypes.RentalPaymentStatus.Pending, bookcarsTypes.RentalPaymentStatus.RefundOwed] },
      },
      {
        $set: {
          status: bookcarsTypes.RentalPaymentStatus.Rejected,
          rejectedBy: user._id,
          rejectedAt: new Date(),
          rejectionReason: reason,
        },
      },
      { new: true },
    )
    if (!rejected) {
      const existing = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) }).select('_id status source')
      if (!existing || existing.source !== bookcarsTypes.RentalPaymentSource.WhatsApp) {
        res.sendStatus(404)
        return
      }
      res.status(409).send('Only a pending or refund-owed WhatsApp payment declaration can be rejected')
      return
    }
    await rejected.populate(populatedPaths)
    res.json(rejected)
  } catch (err) {
    logger.error(`[rentalPayment.rejectWhatsApp] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const linkCashSession = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const sessionId = typeof req.body?.cashSessionId === 'string' ? req.body.cashSessionId : ''
    if (!user || !mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(sessionId)) {
      res.status(400).send('Invalid cash session link')
      return
    }
    const payment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) })
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (payment.method !== bookcarsTypes.RentalPaymentMethod.Cash || !isPostedStatus(payment.status)) {
      res.status(409).send('Only a posted cash payment can be linked to a cash session')
      return
    }
    if (payment.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
      // cash409 — name the real refusal instead of the generic
      // could-not-be-linked 409 the util's null used to produce.
      res.status(409).send('A charge settlement reclassifies held deposit money and never enters a cash session')
      return
    }
    const existing = await CashMovement.findOne({ rentalPayment: payment._id }).select('_id session')
    if (existing) {
      // R7-03 — a concurrent double-link: the loser's pre-check lands
      // AFTER the winner's movement insert. When the existing movement
      // is exactly the link this request asked for (same session),
      // return it (200) instead of a spurious 409; the 409 stays for
      // a movement linked to a DIFFERENT session.
      if (existing.session?.toString() === sessionId) {
        const movement = await CashMovement.findOne({ rentalPayment: payment._id })
        await payment.populate(populatedPaths)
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
    if (payment.currency && session.currency !== payment.currency) {
      res.status(409).send('Cash session currency does not match the payment currency')
      return
    }
    const movement = await linkLedgerCashPayment(payment, undefined, session._id)
    if (!movement) {
      res.status(409).send('Cash payment could not be linked to the cash session')
      return
    }
    await payment.populate(populatedPaths)
    res.json({ payment, movement })
  } catch (err) {
    // R3-12 — a concurrent double-link: the loser's save hit the unique
    // idempotencyKey index after the winner's movement landed. The link
    // exists — re-read it and return it (200), not a spurious 400.
    // `payment` is scoped inside the try, so re-fetch it here.
    if (isDuplicateKeyError(err)) {
      const racedPayment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) })
      const movement = racedPayment ? await CashMovement.findOne({ rentalPayment: racedPayment._id }) : null
      if (movement && racedPayment) {
        logger.info('[rentalPayment.linkCashSession] duplicate link raced; returning existing movement')
        await racedPayment.populate(populatedPaths)
        res.json({ payment: racedPayment, movement })
        return
      }
    }
    logger.error(`[rentalPayment.linkCashSession] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// Wave 2.6 — the bank mirror of linkCashSession: manually link a posted
// bank-transfer payment into a chosen open Bank session: the repair
// path for payments posted while no Bank session was open. A payment
// that already has a drawer movement is refused (409) — the link is
// single, never duplicated. Non-wire or non-posted payments cannot
// link (409).
export const linkBankSession = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const sessionId = typeof req.body?.bankSessionId === 'string' ? req.body.bankSessionId : ''
    if (!user || !mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(sessionId)) {
      res.status(400).send('Invalid bank session link')
      return
    }
    const payment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) })
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (payment.method !== bookcarsTypes.RentalPaymentMethod.BankTransfer || !isPostedStatus(payment.status)) {
      res.status(409).send('Only a posted bank-transfer payment can be linked to a bank session')
      return
    }
    if (payment.purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
      res.status(409).send('A charge settlement reclassifies held deposit money and never enters a bank session')
      return
    }
    const existing = await CashMovement.findOne({ rentalPayment: payment._id }).select('_id session')
    if (existing) {
      // R7-03 — bank mirror of the cash fix above: same session means
      // the same link, so return the existing movement (200).
      if (existing.session?.toString() === sessionId) {
        const movement = await CashMovement.findOne({ rentalPayment: payment._id })
        await payment.populate(populatedPaths)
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
    if (payment.currency && session.currency !== payment.currency) {
      res.status(409).send('Bank session currency does not match the payment currency')
      return
    }
    const movement = await linkLedgerBankPayment(payment, undefined, session._id)
    if (!movement) {
      res.status(409).send('Bank payment could not be linked to the bank session')
      return
    }
    await payment.populate(populatedPaths)
    res.json({ payment, movement })
  } catch (err) {
    // R3-12 — a concurrent double-link: the loser's save hit the unique
    // idempotencyKey index after the winner's movement landed. The link
    // exists — re-read it and return it (200), not a spurious 400.
    // `payment` is scoped inside the try, so re-fetch it here.
    if (isDuplicateKeyError(err)) {
      const racedPayment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) })
      const movement = racedPayment ? await CashMovement.findOne({ rentalPayment: racedPayment._id }) : null
      if (movement && racedPayment) {
        logger.info('[rentalPayment.linkBankSession] duplicate link raced; returning existing movement')
        await racedPayment.populate(populatedPaths)
        res.json({ payment: racedPayment, movement })
        return
      }
    }
    logger.error(`[rentalPayment.linkBankSession] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// F6 / W3 P-8 — edit a stuck Pending ledger entry (never-posted
// money only). The fields an operator may correct before the entry
// can confirm: date, amount, method, purpose, reference, note. The
// direction is fixed — a credit never becomes a debit by editing.
// The amount is re-validated against the (possibly new) purpose's cap
// via getPurposeRemaining: a credit must fit the remaining cap, a
// debit must fit the recorded total. Posted/Reversed entries are
// append-only (409) — their correction path is reverse + re-record.
export const update = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user || !mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid payment entry')
      return
    }
    const payload = req.body as bookcarsTypes.UpdateRentalPaymentPayload
    const payment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) })
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (payment.status !== bookcarsTypes.RentalPaymentStatus.Pending) {
      res.status(409).send('Only a pending payment entry can be edited')
      return
    }
    // R16 P2-5 — a WhatsApp claim is a customer declaration: editing
    // its amount/purpose/method here would silently break the
    // declaration audit. Decide it in the WhatsApp queue (confirm
    // with a received-amount correction, or reject with a reason).
    if (payment.source === bookcarsTypes.RentalPaymentSource.WhatsApp) {
      res.status(409).send('WhatsApp payment declarations cannot be edited here; confirm or reject them in the WhatsApp queue')
      return
    }
    // R16 P2-5 — counter agents cannot record or confirm debits, so
    // they cannot edit a pending debit either.
    if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent
      && payment.direction === bookcarsTypes.RentalPaymentDirection.Debit) {
      res.status(403).send('Counter agents cannot edit debit entries')
      return
    }
    const date = payload.date !== undefined ? new Date(payload.date) : undefined
    const amount = payload.amount !== undefined ? (typeof payload.amount === 'number' ? payload.amount : NaN) : undefined
    const reference = payload.reference !== undefined ? String(payload.reference).trim() : undefined
    const note = payload.note !== undefined ? String(payload.note).trim() : undefined
    if ((date !== undefined && (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + 24 * 60 * 60 * 1000))
      || (amount !== undefined && (!Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, payment.currency, payment.fxRate)))
      || (payload.method !== undefined && !Object.values(bookcarsTypes.RentalPaymentMethod).includes(payload.method))
      || (payload.purpose !== undefined && !Object.values(bookcarsTypes.RentalPaymentPurpose).includes(payload.purpose))
      || (reference !== undefined && reference.length > 160)
      || (note !== undefined && note.length > 1000)) {
      res.status(400).send('Invalid payment entry')
      return
    }
    // R27 (gap-hunt #6) - re-run the create guards on the post-edit
    // shape, and freeze purpose/method while an approval request is
    // Pending/Approved: the approver decided one money movement
    // (bucket + drawer), so re-purposing/re-methoding the pending
    // entry at the same amount must not post a different one.
    // Purpose/method change under a gate = reject/withdraw the
    // request and open a new one. Ungated pending edits are
    // unaffected apart from the guards.
    const nextPurpose = payload.purpose || payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
    const nextMethod = payload.method || payment.method
    const editGuardError = paymentShapeGuardError(nextPurpose, payment.direction, nextMethod)
    if (editGuardError) {
      res.status(400).send(editGuardError)
      return
    }
    const purposeChanged = payload.purpose !== undefined
      && payload.purpose !== (payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent)
    const methodChanged = payload.method !== undefined && payload.method !== payment.method
    const amountIncrease = amount !== undefined && amount > payment.amount
      && payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
    let approvalGate: Awaited<ReturnType<typeof findLatestApproval>> = null
    if (purposeChanged || methodChanged || amountIncrease) {
      approvalGate = await findLatestApproval(payment.supplier, 'rental-payment', payment._id.toString())
    }
    const gateLive = approvalGate
      && (approvalGate.status === bookcarsTypes.ApprovalDecision.Pending
        || approvalGate.status === bookcarsTypes.ApprovalDecision.Approved)
    if ((purposeChanged || methodChanged) && gateLive) {
      res.status(409).send('This payment entry has an approval request; its purpose and method cannot be changed while the request is pending or approved. Reject or withdraw the request and open a new one for the changed entry.')
      return
    }
    if (amount !== undefined) {
      const purpose = payload.purpose || payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
      const { remaining, recorded, currency } = await getPurposeRemaining(payment.booking, purpose)
      const isDebit = payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
      const cap = isDebit ? recorded : remaining
      if (toMinorUnits(amount, currency) > toMinorUnits(cap, currency)) {
        res.status(409).send(isDebit
          ? (purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
            ? 'Edited debit exceeds the recorded refundable deposit total'
            : 'Edited debit exceeds the recorded rental total')
          : (purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
            ? 'Edited amount exceeds the remaining refundable deposit allowance'
            : 'Edited amount exceeds the remaining rental balance'))
        return
      }
    }
    // R16 P2-5 — mirror the B26 create bounds on edit: no unbounded
    // backdating (floor = booking creation − 366 days).
    if (date !== undefined) {
      const editBooking = await Booking.findById(payment.booking).select('createdAt').lean() as { createdAt?: Date } | null
      if (editBooking?.createdAt && date.getTime() < new Date(editBooking.createdAt).getTime() - 366 * 24 * 60 * 60 * 1000) {
        res.status(400).send('Invalid payment entry date: not long before the booking was created')
        return
      }
    }
    // R16 P2-5 — a purpose change without an amount change still has
    // to fit the new purpose's cap.
    if (amount === undefined && payload.purpose !== undefined && payload.purpose !== payment.purpose) {
      const { remaining, recorded, currency } = await getPurposeRemaining(payment.booking, payload.purpose)
      const isDebit = payment.direction === bookcarsTypes.RentalPaymentDirection.Debit
      const cap = isDebit ? recorded : remaining
      if (toMinorUnits(payment.amount, currency) > toMinorUnits(cap, currency)) {
        res.status(409).send('Edited purpose exceeds the allowance for that purpose')
        return
      }
    }
    // R7-05 — an amount increase on a pending entry with a Pending or
    // Approved approval request must not silently outgrow the
    // approval: the approver decided on the old figure. Refuse it
    // (ask for a new approval for the higher amount first).
    // Decreases stay allowed (the approval still covers them), and
    // entries with no request (below threshold, or never gated) are
    // unaffected. The cap check above already ran.
    if (amountIncrease && gateLive) {
      res.status(409).send('This refund has an approval request; its amount cannot be increased while the request is pending or approved. Ask for a new approval for the higher amount first.')
      return
    }
    // R15-B15 — conditional update on status Pending: a confirm
    // landing between the read above and this write must not have
    // its Posted amount/purpose edited in place.
    const updateSet: Record<string, unknown> = {}
    if (date !== undefined) {
      updateSet.date = date
    }
    if (amount !== undefined) {
      updateSet.amount = amount
    }
    if (payload.method !== undefined) {
      updateSet.method = payload.method
    }
    if (payload.purpose !== undefined) {
      updateSet.purpose = payload.purpose
    }
    if (reference !== undefined) {
      updateSet.reference = reference
    }
    if (note !== undefined) {
      updateSet.note = note
    }
    const updated = await RentalPayment.findOneAndUpdate(
      { _id: payment._id, ...getScope(req), status: bookcarsTypes.RentalPaymentStatus.Pending },
      { $set: updateSet },
      { new: true },
    )
    if (!updated) {
      res.status(409).send('Only a pending payment entry can be edited')
      return
    }
    await updated.populate(populatedPaths)
    res.json(updated)
  } catch (err) {
    if (err instanceof LedgerError) {
      res.status(err.code === 'BOOKING_NOT_FOUND' ? 404 : 409).send(err.message)
      return
    }
    logger.error(`[rentalPayment.update] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// F6 / W3 P-8 — delete a stuck Pending ledger entry: hard delete of
// never-posted money. A pending entry never counted toward any total,
// so nothing else changes. Posted/Reversed entries are append-only
// (409) — their correction path is reverse + re-record.
export const remove = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user || !mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid payment entry')
      return
    }
    const payment = await RentalPayment.findOne({ _id: req.params.id, ...getScope(req) }).select('_id status supplier source direction')
    if (!payment) {
      res.sendStatus(404)
      return
    }
    if (payment.status !== bookcarsTypes.RentalPaymentStatus.Pending) {
      res.status(409).send('Only a pending payment entry can be deleted')
      return
    }
    // R16 P2-5 — WhatsApp declarations are decided in the WhatsApp
    // queue (reject with a reason), never hard-deleted here; counter
    // agents cannot delete pending debits (see update).
    if (payment.source === bookcarsTypes.RentalPaymentSource.WhatsApp) {
      res.status(409).send('WhatsApp payment declarations cannot be deleted here; reject them in the WhatsApp queue')
      return
    }
    if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent
      && payment.direction === bookcarsTypes.RentalPaymentDirection.Debit) {
      res.status(403).send('Counter agents cannot delete debit entries')
      return
    }
    // R8-28 — deleting a Pending entry used to orphan its approval
    // request: the queue kept a Pending row for a payment that no
    // longer exists, and a decider could approve a refund that will
    // never be confirmed. An Approved request blocks the delete (its
    // decision was to confirm money that would then never exist) —
    // the request must be withdrawn first. A Pending request is
    // withdrawn with the decision recorded: ApprovalDecision has no
    // Withdrawn state, so it is marked Rejected with an explicit
    // reason and the deleter as decider.
    const approvedRequest = await Approval.findOne({
      supplier: payment.supplier, subject: payment._id.toString(),
      subjectType: 'rental-payment', status: bookcarsTypes.ApprovalDecision.Approved,
    }).select('_id').lean()
    if (approvedRequest) {
      res.status(409).send('An approved approval request exists for this payment entry; withdraw it before deleting the entry')
      return
    }
    // R15-B15 — conditional delete on status Pending FIRST: a
    // confirm landing between the read and the delete must not lose
    // its Posted row (or orphan its cash movement), and the approval
    // withdrawal must not run for a row that survived.
    const deleted = await RentalPayment.deleteOne({
      _id: payment._id,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
    })
    if (!deleted.deletedCount) {
      res.status(409).send('Only a pending payment entry can be deleted')
      return
    }
    await Approval.updateMany(
      {
        supplier: payment.supplier, subject: payment._id.toString(),
        subjectType: 'rental-payment', status: bookcarsTypes.ApprovalDecision.Pending,
      },
      {
        $set: {
          status: bookcarsTypes.ApprovalDecision.Rejected,
          decidedBy: user._id, decidedAt: new Date(),
          reason: 'Withdrawn: the payment entry was deleted',
        },
      },
    )
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[rentalPayment.remove] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const collectionsSummary = async (req: Request, res: Response) => {
  try {
    const bookings = await Booking.find({
      ...getScope(req),
      status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
      // R6-15 — pay-later holds ARE counted here: a Pending hold is a
      // live booking with an outstanding balance, and the Void
      // placeholders (the actual abandoned checkouts) stay excluded
      // by the status filter above. The dashboard/report period
      // attribution still excludes unexpired placeholders per R2-B18
      // (reportController computePeriod) — the two universes differ
      // by design; see the dictionary note in reportController.
      // GA-PAR-22 + OpFix25 A: trashed bookings leave contractAmount
      // AND headline collected; their posted rent is reported
      // separately as trashedCollected (reconciliation only).
      deletedAt: null,
    }).select('_id supplier price financialSnapshot lifecycle depositSettlement depositDisposition').lean()
    const bookingIds = bookings.map((b) => b._id)
    // OpFix25 A: the payment match still reads trashed bookings so
    // trashedCollected can be reported, but headline collected /
    // remaining / rate / postedNet are live-only — one universe.
    const trashedBookings = await Booking.find({
      ...getScope(req),
      status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
      deletedAt: { $ne: null },
    }).select('_id financialSnapshot').lean()
    const trashedBookingIds = trashedBookings.map((b) => b._id)
    const paymentBookingIds = [...bookingIds, ...trashedBookingIds]
    const [paymentRows, chargeRows] = await Promise.all([
      paymentBookingIds.length > 0 ? RentalPayment.aggregate([
        // R8-05 — shared posted predicate (see postedStatus.ts).
        { $match: { booking: { $in: paymentBookingIds }, $or: postedStatusOr } },
        { $group: { _id: { booking: '$booking', purpose: { $ifNull: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Rent] }, currency: '$currency' }, total: { $sum: { $cond: [{ $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } } } },
      ]) : [],
      bookingIds.length > 0 ? ContractCharge.aggregate([
        { $match: { booking: { $in: bookingIds }, status: bookcarsTypes.ApprovalDecision.Approved } },
        { $group: { _id: { booking: '$booking', currency: '$currency' }, total: { $sum: '$amount' } } },
      ]) : [],
    ])
    const rentByBooking = new Map<string, number>()
    // Wave 2.4 — posted Charge credits per booking (kept deposit
    // settling approved charges); they reduce `remaining` exactly as
    // contractReceivable does (collected stays posted rent only).
    const chargeByBooking = new Map<string, number>()
    const currencyByBooking = new Map([...bookings, ...trashedBookings].map((b) => [b._id.toString(), (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()]))
    for (const row of paymentRows as Array<{ _id: { booking: mongoose.Types.ObjectId, purpose: string, currency?: string }, total: number }>) {
      // R3 B5 — foreign leg never sums into a booking's figures.
      if (row._id.currency && row._id.currency.toUpperCase() !== currencyByBooking.get(row._id.booking.toString())) continue
      if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Rent) {
        rentByBooking.set(row._id.booking.toString(), Number(rentByBooking.get(row._id.booking.toString()) || 0) + Number(row.total || 0))
      } else if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Charge
        || row._id.purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
        chargeByBooking.set(row._id.booking.toString(), Number(chargeByBooking.get(row._id.booking.toString()) || 0) + Number(row.total || 0))
      }
    }
    const chargesByBooking = new Map<string, Array<{ currency: string, total: number }>>()
    for (const row of chargeRows as Array<{ _id: { booking: mongoose.Types.ObjectId, currency: string }, total: number }>) {
      const key = row._id.booking.toString()
      const list = chargesByBooking.get(key) || []
      list.push({ currency: row._id.currency, total: Number(row.total || 0) })
      chargesByBooking.set(key, list)
    }
    // R7-08 — one VAT-rate lookup per supplier in the set (mirror
    // getClientBalances): the collections figures must agree with the
    // receivables outstanding, which carries VAT on the rent leg.
    const supplierIds = [...new Set(bookings.map((booking) => booking.supplier?.toString()).filter(Boolean))]
    const vatRateBySupplier = new Map<string, number>()
    if (supplierIds.length > 0) {
      const suppliers = await User.find({ _id: { $in: supplierIds.map((id) => new mongoose.Types.ObjectId(id)) } })
        .select('vatEnabled vatRate').lean()
      for (const supplier of suppliers) {
        vatRateBySupplier.set(supplier._id.toString(), resolveVatRatePercent(supplier))
      }
    }
    let contractAmount = 0
    let collected = 0
    let collectedCharges = 0
    let remaining = 0
    let baseBookingsCount = 0
    const foreignMap = new Map<string, bookcarsTypes.ForeignCurrencyTotals>()
    for (const booking of bookings) {
      const currency = (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase()
      const exponent = currencyExponent(currency)
      const rentalTotal = Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)
      const approvedCharges = (chargesByBooking.get(booking._id.toString()) || [])
        .filter((row) => row.currency === currency)
        .reduce((sum, row) => sum + row.total, 0)
      const amount = rentalTotal + approvedCharges
      const paid = Number(rentByBooking.get(booking._id.toString()) || 0)
      const chargeCredits = Number(chargeByBooking.get(booking._id.toString()) || 0)
      // R7-08 — the rent leg carries the supplier's VAT, exactly as
      // contractReceivable/getClientBalances compute it (VAT on the
      // rental total only, never on approved charges). Without it the
      // collections figures understate the receivables outstanding by
      // the VAT, and a fully-paid VAT-on book reads a collection rate
      // above 100% (collected is TTC, contractAmount was HT).
      const vatMinor = vatAmountMinor(rentalTotal, currency, vatRateBySupplier.get(booking.supplier?.toString() || '') || 0)
      const amountMinor = toMinorUnits(amount, currency) + vatMinor
      const bookingContract = amountMinor / (10 ** exponent)
      const bookingRemaining = Math.max(0, amountMinor - toMinorUnits(paid, currency) - toMinorUnits(chargeCredits, currency)) / (10 ** exponent)
      if (currency === env.BASE_CURRENCY.toUpperCase()) {
        baseBookingsCount += 1
        contractAmount += bookingContract
        collected += paid
        collectedCharges += chargeCredits
        remaining += bookingRemaining
      } else {
        const g = foreignMap.get(currency) || { currency, contractAmount: 0, collected: 0, collectedCharges: 0, collectedTrue: 0, remaining: 0, bookingsCount: 0 }
        g.contractAmount = round2(g.contractAmount + bookingContract)
        g.collected = round2(g.collected + paid)
        g.collectedCharges = round2(g.collectedCharges + chargeCredits)
        g.collectedTrue = round2(g.collected + g.collectedCharges)
        g.remaining = round2(g.remaining + bookingRemaining)
        g.bookingsCount += 1
        foreignMap.set(currency, g)
      }
    }
    // OpFix25 A (supersedes GA-PAR-22 §2.5 / R8-24): trashed rent
    // leaves headline collected entirely. Live, collected read
    // 5,700 against contractAmount 3,300 while the live-only rate
    // read 100% — indistinguishable from a silent cap. Now
    // collected, contractAmount and the rate share the live
    // universe; trashedCollected reconciles the excluded money and
    // an overpaid live book honestly rates above 100% (never capped).
    const trashedCollected = round2(trashedBookings
      .filter((b) => (b.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase() === env.BASE_CURRENCY.toUpperCase())
      .reduce((sum, b) => sum + (rentByBooking.get(b._id.toString()) || 0), 0))
    contractAmount = round2(contractAmount)
    collected = round2(collected)
    collectedCharges = round2(collectedCharges)
    const collectedTrue = round2(collected + collectedCharges)
    remaining = round2(remaining)
    // R18 — postedNetTotal honest semantics (dictionary 2026-12-13.1,
    // OpFix25 A universe): net posted RENT only (purpose rent or
    // legacy null), base currency only, on LIVE bookings that are
    // not Void/Cancelled, all-time, debits negative. Trashed rent is
    // trashedCollected above, never in this total. Deposits held are
    // reported separately as depositsHeldTotal (same live universe).
    const baseCurrency = env.BASE_CURRENCY.toUpperCase()
    const netRows = bookingIds.length > 0 ? await RentalPayment.aggregate([
      {
        $match: {
          booking: { $in: bookingIds },
          currency: baseCurrency,
          $or: postedStatusOr,
        },
      },
      {
        $group: {
          _id: { $ifNull: ['$purpose', bookcarsTypes.RentalPaymentPurpose.Rent] },
          total: { $sum: { $cond: [{ $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } },
        },
      },
    ]) : []
    const postedNetTotal = round2(Number((netRows as Array<{ _id: string, total: number }>).find((row) => row._id === bookcarsTypes.RentalPaymentPurpose.Rent)?.total || 0))
    // B2 — depositsHeldTotal is cautions still refundable-held, not
    // the raw net Deposit leg: after a partial keep that net equals
    // the kept amount (charge income, not held), and a disposition
    // leaves the net untouched while nothing is held. Same live,
    // base-currency universe as postedNetTotal, derived per booking
    // with the shared rule (settled/disposed/cancelled hold 0; an
    // unsettled manual keep reduces held by the Charge credits).
    const heldRows = bookingIds.length > 0 ? await RentalPayment.aggregate([
      {
        $match: {
          booking: { $in: bookingIds },
          currency: baseCurrency,
          purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Deposit, bookcarsTypes.RentalPaymentPurpose.Charge] },
          $or: postedStatusOr,
        },
      },
      {
        $group: {
          _id: { booking: '$booking', purpose: '$purpose' },
          total: { $sum: { $cond: [{ $eq: ['$direction', bookcarsTypes.RentalPaymentDirection.Debit] }, { $multiply: ['$amount', -1] }, '$amount'] } },
        },
      },
    ]) : []
    const depositNetByBooking = new Map<string, number>()
    const keptByBooking = new Map<string, number>()
    for (const row of heldRows as Array<{ _id: { booking: mongoose.Types.ObjectId, purpose: string }, total: number }>) {
      const key = row._id.booking.toString()
      if (row._id.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit) {
        depositNetByBooking.set(key, Number(row.total || 0))
      } else {
        keptByBooking.set(key, Number(row.total || 0))
      }
    }
    const depositsHeldTotal = round2(bookings.reduce((sum, booking) => {
      const key = booking._id.toString()
      return sum + deriveDepositFigures({
        lifecycle: booking.lifecycle,
        depositSettlement: booking.depositSettlement,
        depositDisposition: booking.depositDisposition,
        refundableDeposit: Number(booking.financialSnapshot?.depositAmount || 0),
        depositPayments: Number(depositNetByBooking.get(key) || 0),
        depositKept: Number(keptByBooking.get(key) || 0),
      }).depositHeld
    }, 0))
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      currency: env.BASE_CURRENCY.toUpperCase(),
      contractAmount,
      collected,
      trashedCollected,
      remaining,
      // Never capped: collected and contractAmount are the same live
      // universe, so a rate above 100% means real overpayment.
      collectionRatePct: collectionRatePct(collected, contractAmount),
      collectedCharges,
      collectedTrue,
      collectionRateTruePct: collectionRatePct(collectedTrue, contractAmount),
      bookingsCount: bookings.length,
      baseBookingsCount,
      foreignTotals: [...foreignMap.values()],
      postedNetTotal,
      depositsHeldTotal,
    })
  } catch (err) {
    logger.error(`[rentalPayment.collectionsSummary] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}


// Car-Pro R2 28 Dec 2026 — cautions (deposits) ledger: every contract
// that carries a deposit, live and completed, in one list. A paid-in-
// full contract whose deposit is still held finally has a list home.
// Deposit money is a liability, never revenue, and is never netted
// against rent here: due (never collected) + stillHeld (in hand for
// the client) + kept (reclassified to approved charges) + returned
// reconciles to the contract deposit + any over-collection. Trashed
// bookings are out (same universe as receivables/collections);
// cancelled contracts stay only when deposit money actually moved.
export const cautions = async (req: Request, res: Response) => {
  try {
    const now = new Date()
    const bookings = await Booking.find({
      ...getScope(req),
      status: { $ne: bookcarsTypes.BookingStatus.Void },
      deletedAt: null,
    })
      .select('_id reference price financialSnapshot from to lifecycle status car driver supplier depositSettlement depositDisposition')
      .populate([{ path: 'car', select: 'name licensePlate' }, { path: 'driver', select: 'fullName email phone language' }])
      .sort({ to: 1 })
      .lean()
    const receivables = await getContractReceivables(bookings as never)
    const bookingIds = bookings.map((booking) => booking._id)
    // Returned = posted deposit debits (money handed back). The net
    // deposit leg alone cannot split returned from never-collected.
    const returnedRows = bookingIds.length > 0 ? await RentalPayment.aggregate([
      {
        $match: {
          booking: { $in: bookingIds },
          purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
          direction: bookcarsTypes.RentalPaymentDirection.Debit,
          $or: postedStatusOr,
        },
      },
      { $group: { _id: '$booking', total: { $sum: '$amount' } } },
    ]) : []
    const returnedByBooking = new Map<string, number>(
      (returnedRows as Array<{ _id: mongoose.Types.ObjectId, total: number }>)
        .map((row) => [row._id.toString(), Number(row.total || 0)]),
    )
    const rows: bookcarsTypes.CautionRow[] = []
    for (const booking of bookings) {
      const receivable = receivables.get(String(booking._id))
      if (!receivable) {
        continue
      }
      const depositReturned = round2(returnedByBooking.get(String(booking._id)) || 0)
      const depositNet = round2(receivable.depositPayments)
      const depositKept = round2(receivable.depositKept)
      const depositAmount = round2(receivable.refundableDeposit)
      const hasDeposit = depositAmount > 0 || depositNet !== 0 || depositReturned > 0 || depositKept > 0
      if (!hasDeposit) {
        continue
      }
      const lifecycle = (booking.lifecycle || bookcarsTypes.ContractLifecycle.Draft) as bookcarsTypes.ContractLifecycle
      const status = booking.status as bookcarsTypes.BookingStatus
      const cancelled = lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
        || status === bookcarsTypes.BookingStatus.Cancelled
      // A cancelled contract with no deposit movement is noise; one
      // that took money stays until the money is settled.
      if (cancelled && depositNet === 0 && depositReturned === 0 && depositKept === 0) {
        continue
      }
      const to = booking.to ? new Date(booking.to) : undefined
      const from = booking.from ? new Date(booking.from) : undefined
      const statusChip: bookcarsTypes.CautionStatusChip = cancelled
        ? 'cancelled'
        : lifecycle === bookcarsTypes.ContractLifecycle.Completed || lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
          ? 'completed'
          : lifecycle === bookcarsTypes.ContractLifecycle.Active
            ? (to && to.getTime() < now.getTime() ? 'late' : 'active')
            : lifecycle === bookcarsTypes.ContractLifecycle.Confirmed
              ? (from && from.getTime() > now.getTime() ? 'reserved' : (to && to.getTime() < now.getTime() ? 'late' : 'active'))
              : 'waiting'
      rows.push({
        booking: booking as unknown as bookcarsTypes.Booking,
        statusChip,
        lifecycle,
        status,
        currency: receivable.currency,
        depositAmount,
        // B2 one-derivation: settled/disposed/completed/cancelled due=0, held=0 when settled (disposition moves no ledger money, local recompute would lie).
        depositDue: round2(receivable.depositDue),
        depositNet,
        depositStillHeld: round2(receivable.depositHeld),
        depositReturned,
        depositKept,
      })
    }
    res.json({
      metricDictionaryVersion: METRIC_DICTIONARY_VERSION,
      rows,
      totals: {
        depositDue: round2(rows.reduce((sum, row) => sum + row.depositDue, 0)),
        depositStillHeld: round2(rows.reduce((sum, row) => sum + row.depositStillHeld, 0)),
        depositReturned: round2(rows.reduce((sum, row) => sum + row.depositReturned, 0)),
        depositKept: round2(rows.reduce((sum, row) => sum + row.depositKept, 0)),
      },
    } satisfies bookcarsTypes.CautionsResponse)
  } catch (err) {
    logger.error(`[rentalPayment.cautions] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// Car-Pro R2 28 Dec 2026 — per-contract cost view: expenses linked to
// this contract (agency cost) beside approved client charges. The
// two totals are reported separately and never summed: an expense
// the agency paid is not money the client owes unless a charge was
// approved for it. ReadPayments-gated like the cautions ledger.
export const contractCosts = async (req: Request, res: Response) => {
  try {
    const bookingId = String(req.params.bookingId || '')
    if (!mongoose.isValidObjectId(bookingId)) {
      res.status(400).send('Invalid booking')
      return
    }
    const booking = await Booking.findOne({ _id: bookingId, ...getScope(req), deletedAt: null })
      .select('_id financialSnapshot').lean()
    if (!booking) {
      res.sendStatus(404)
      return
    }
    const [expenses, chargeRows] = await Promise.all([
      MaintenanceExpense.find({ booking: booking._id, ...getScope(req) })
        .select('_id date type amount paidAmount vendor note')
        .sort({ date: 1 })
        .lean(),
      ContractCharge.aggregate([
        { $match: { booking: booking._id, status: bookcarsTypes.ApprovalDecision.Approved } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
    ])
    const rows = expenses.map((expense) => ({
      _id: String(expense._id),
      date: expense.date,
      type: expense.type,
      amount: round2(Number(expense.amount || 0)),
      paidAmount: round2(Number(expense.paidAmount || 0)),
      vendor: expense.vendor || undefined,
      note: expense.note || undefined,
    }))
    const expensesTotal = round2(rows.reduce((sum, row) => sum + row.amount, 0))
    const expensesPaid = round2(rows.reduce((sum, row) => sum + Math.min(row.paidAmount, row.amount), 0))
    res.json({
      bookingId,
      currency: (booking.financialSnapshot?.baseCurrency || env.BASE_CURRENCY).toUpperCase(),
      expenses: rows,
      expensesTotal,
      expensesPaid,
      expensesUnpaid: round2(Math.max(0, expensesTotal - expensesPaid)),
      approvedChargesTotal: round2(Number((chargeRows as Array<{ total: number }>)[0]?.total || 0)),
    } satisfies bookcarsTypes.ContractCostsResponse)
  } catch (err) {
    logger.error(`[rentalPayment.contractCosts] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// Payments CSV export: one row per RentalPayment in scope - the
// PAYMENTS rows themselves (not report metric rows). Default scope is
// the payments list's own scope (agency-wide, every status - a
// reversed payment appears with its real stored status/direction);
// optional status / purpose / from / to query filters narrow it.
// OpFix26 A: the trashed universe matches the list and the totals -
// default excludes trashed bookings' payments, ?trashed=only exports
// exactly those, ?trashed=include exports all; every row carries
// bookingTrashed + bookingDeletedAt columns either way.

export const exportPaymentsCsv = async (req: Request, res: Response) => {
  // R27 (residual #4) - streamed, never truncated: this export is
  // the accountant's completeness artifact, so there is no row cap.
  // The old handler loaded every matching payment with populates
  // and built the whole document in memory; now an aggregation
  // cursor (batch 500) resolves booking/car/driver by $lookup and
  // each row is written as it arrives, with drain backpressure and
  // cursor close on client disconnect. Memory is bounded by the
  // batch, not the ledger. Header, column order, escaping, BOM and
  // CRLF endings are byte-identical to the old csvDocument output;
  // sort keeps date/createdAt desc with _id as the tiebreak the
  // old sort left undefined, so no row can repeat or vanish
  // between batches. The trashed universe is decided per row in
  // the pipeline (same scope rule as trashedBookingScope: admin =
  // every trashed booking, staff = their agency's), so the export
  // no longer loads the whole trashed-id set either.
  let cursor: { close: () => Promise<void> } | undefined
  let streaming = false
  try {
    const scope = getScope(req)
    const filter: Record<string, unknown> = { ...scope }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!Object.values(bookcarsTypes.RentalPaymentStatus).includes(req.query.status as bookcarsTypes.RentalPaymentStatus)) {
        res.status(400).send('Invalid payment status filter')
        return
      }
      filter.status = req.query.status
    }
    if (typeof req.query.purpose === 'string' && req.query.purpose) {
      if (!Object.values(bookcarsTypes.RentalPaymentPurpose).includes(req.query.purpose as bookcarsTypes.RentalPaymentPurpose)) {
        res.status(400).send('Invalid payment purpose filter')
        return
      }
      filter.purpose = req.query.purpose
    }
    // R6-14 - a date-only `to` is the end of the Casablanca wall day,
    // so the whole `to` day is listed/exported instead of only its midnight.
    const { from, to, invalid } = parseDateRange(
      typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined,
      typeof req.query.to === 'string' && req.query.to ? req.query.to : undefined,
    )
    if (invalid) {
      res.status(400).send('Invalid payment date filter')
      return
    }
    if (from || to) {
      filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
    }
    const trashedMode = parseTrashedPaymentsFilter(req.query.trashed)
    if (!trashedMode) {
      res.status(400).send('Invalid trashed filter')
      return
    }
    // Aggregation does not cast like find(): pin the scope supplier
    // to an ObjectId or the match silently returns nothing.
    if (typeof filter.supplier === 'string' && mongoose.isValidObjectId(filter.supplier)) {
      filter.supplier = new mongoose.Types.ObjectId(filter.supplier)
    }
    const scopeSupplier = typeof scope.supplier === 'string' && mongoose.isValidObjectId(scope.supplier)
      ? new mongoose.Types.ObjectId(scope.supplier)
      : null
    const trashedExpr = {
      $and: [
        { $ne: [{ $ifNull: ['$_bookingDoc.deletedAt', null] }, null] },
        ...(scopeSupplier ? [{ $eq: ['$_bookingDoc.supplier', scopeSupplier] }] : []),
      ],
    }
    const pipeline: mongoose.PipelineStage[] = [
      { $match: filter },
      { $sort: { date: -1, createdAt: -1, _id: -1 } },
      {
        $lookup: {
          from: 'Booking',
          localField: 'booking',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, reference: 1, car: 1, driver: 1, supplier: 1, deletedAt: 1 } }],
          as: '_booking',
        },
      },
      { $addFields: { _bookingDoc: { $first: '$_booking' } } },
      ...(trashedMode === 'only'
        ? [{ $match: { $expr: trashedExpr } } as mongoose.PipelineStage]
        : trashedMode === 'exclude'
          ? [{ $match: { $expr: { $not: [trashedExpr] } } } as mongoose.PipelineStage]
          : []),
      {
        $lookup: {
          from: 'Car',
          localField: '_bookingDoc.car',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, name: 1, licensePlate: 1 } }],
          as: '_car',
        },
      },
      {
        $lookup: {
          from: 'User',
          localField: '_bookingDoc.driver',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, fullName: 1 } }],
          as: '_driver',
        },
      },
      {
        $project: {
          _id: 0,
          date: 1,
          purpose: 1,
          status: 1,
          direction: 1,
          amount: 1,
          currency: 1,
          booking: 1,
          bookingReference: '$_bookingDoc.reference',
          bookingDocId: '$_bookingDoc._id',
          bookingSupplier: '$_bookingDoc.supplier',
          bookingDeletedAt: '$_bookingDoc.deletedAt',
          carName: { $first: '$_car.name' },
          carPlate: { $first: '$_car.licensePlate' },
          driverName: { $first: '$_driver.fullName' },
        },
      },
    ]
    const header = 'date,bookingReference,clientName,car,purpose,status,direction,amount,currency,bookingTrashed,bookingDeletedAt'
    cursor = RentalPayment.aggregate(pipeline).cursor({ batchSize: 500 })
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="gestion-auto-payments.csv"')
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
    for await (const payment of cursor as unknown as AsyncIterable<Record<string, unknown>>) {
      const carLabel = payment.carName || payment.carPlate
        ? (payment.carPlate ? `${payment.carName || ''} (${payment.carPlate})` : String(payment.carName || ''))
        : ''
      const bookingTrashed = payment.bookingDeletedAt != null
        && (!scopeSupplier || String(payment.bookingSupplier || '') === String(scopeSupplier))
      const line = [
        payment.date ? new Date(payment.date as string).toISOString() : '',
        payment.bookingReference || (payment.bookingDocId ? String(payment.bookingDocId) : String(payment.booking || '')),
        payment.driverName || '',
        carLabel,
        payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
        payment.status || '',
        payment.direction || '',
        Number(payment.amount || 0).toFixed(2),
        payment.currency || '',
        bookingTrashed ? 'true' : 'false',
        bookingTrashed && payment.bookingDeletedAt ? new Date(payment.bookingDeletedAt as string).toISOString() : '',
      ].map(escapeCsv).join(',')
      if (!await write(line + CSV_EOL)) {
        await cursor.close()
        return
      }
    }
    res.end()
  } catch (err) {
    logger.error(`[rentalPayment.exportPaymentsCsv] ${tDefault('ERROR')}`, err)
    if (cursor) {
      await cursor.close().catch(() => undefined)
    }
    if (streaming || res.headersSent) {
      // Headers (and possibly rows) are already on the wire: a JSON
      // error body would corrupt the CSV. Destroying the response
      // is the honest signal that the export is incomplete - the
      // accountant must never mistake a cut file for a complete one.
      res.destroy(err instanceof Error ? err : undefined)
    } else {
      sendCaughtError(res, err, tForRequest(req, 'ERROR'))
    }
  }
}
