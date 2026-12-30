import { sendCaughtError } from '../utils/httpError'
import { createHash } from 'crypto'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import ClientCredit from '../models/ClientCredit'
import * as logger from '../utils/logger'
import { tForRequest } from '../utils/apiError'
import { AgencyPermission, agencySupplierId, hasAgencyPermission } from '../utils/agencyAuthorization'
import { creditSpendable } from '../utils/clientCredit'
import { DEFAULT_PAGE_SIZE, parsePagination, paginationSkip } from '../utils/pagination'
import { getPurposeRemaining, postRentalPayment, LedgerError } from '../utils/ledger'
import { assertJournalOutPossible, postJournalOut, JournalOutError } from '../utils/journalOut'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'

/**
 * Full-SAAS gap hunt 2026-12-24 (Track A) — client credit ledger API.
 * Balance is derived from append-only entries. Apply posts a Rent
 * payment with method Other (no drawer/bank movement: the money was
 * collected on the source booking), capped by balance and by the
 * booking's remaining rent cap inside the ledger.
 */
const supplierFor = (req: Request): string | undefined => (req.user?.type === bookcarsTypes.UserType.Admin
  ? (typeof req.query.supplier === 'string' && req.query.supplier) || (typeof req.body?.supplier === 'string' && req.body.supplier) || undefined
  : agencySupplierId(req))

/**
 * R32 (gap-hunt #4) — the balance is summed in Mongo, never by
 * loading the client's whole credit ledger: a loyal client's
 * entries grow for years and every read/apply/refund (and the
 * debit-first race re-check) used to load them all. The aggregate
 * mirrors utils/clientCredit.clientCreditBalance exactly: grant
 * adds, every other kind subtracts, amounts are clamped at 0 and
 * rounded to cents per entry, currency matched case-insensitively
 * with a missing currency counting as MAD, balance floored at 0.
 * `raw` keeps the un-floored sum for the debit race guard, which
 * must see a negative balance to roll its own debit back.
 */
const creditBalanceAggregate = async (
  supplier: string,
  client: string | mongoose.Types.ObjectId,
  currency: string,
): Promise<{ balance: number, raw: number }> => {
  const rows = await ClientCredit.aggregate([
    {
      $match: {
        supplier: new mongoose.Types.ObjectId(supplier),
        client: new mongoose.Types.ObjectId(String(client)),
      },
    },
    {
      $group: {
        _id: null,
        raw: {
          $sum: {
            $cond: [
              { $eq: [{ $toUpper: { $cond: [{ $in: ['$currency', [null, '']] }, 'MAD', '$currency'] } }, currency] },
              {
                $cond: [
                  { $eq: ['$kind', 'grant'] },
                  { $max: [0, { $round: [{ $ifNull: ['$amount', 0] }, 2] }] },
                  { $multiply: [-1, { $max: [0, { $round: [{ $ifNull: ['$amount', 0] }, 2] }] }] },
                ],
              },
              0,
            ],
          },
        },
      },
    },
  ])
  const raw = Math.round((Number(rows[0]?.raw) || 0) * 100) / 100
  return { balance: Math.max(0, raw), raw }
}

export const getClientCredit = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const client = req.params.clientId
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(client)) {
      res.status(400).send('Invalid client credit request')
      return
    }
    const currency = typeof req.query.currency === 'string' && req.query.currency ? req.query.currency.toUpperCase() : 'MAD'
    if (!/^[A-Z]{3}$/.test(currency)) {
      res.status(400).send('Invalid currency')
      return
    }
    // R32 (gap-hunt #4): one bounded page of entries (the R31
    // finance shape); the balance and total stay whole-book.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send('Invalid page or size')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const [entries, total, { balance }] = await Promise.all([
      ClientCredit.find({ supplier, client })
        .sort({ createdAt: 1, _id: 1 })
        .skip(paginationSkip(pagination))
        .limit(pagination.size)
        .lean(),
      ClientCredit.countDocuments({ supplier, client }),
      creditBalanceAggregate(supplier, client, currency),
    ])
    res.json({
      client, currency, balance, entries,
      total, page: pagination.page, size: pagination.size,
    })
  } catch (err) {
    logger.error('[clientCredit.get]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/** Supplier-namespaced stored key: the ClientCredit unique index is
 * global, so the same caller key in another agency used to collide
 * on insert and be reported as this agency's duplicate (false
 * success, nothing recorded). Hashing also drops truncation risk. */
const creditStoredKey = (supplier: string, idempotencyKey: string): string =>
  `cc:${supplier}:${createHash('sha256').update(idempotencyKey).digest('hex')}`
const creditKeyForms = (supplier: string, idempotencyKey: string): string[] =>
  [idempotencyKey, creditStoredKey(supplier, idempotencyKey)]

/**
 * 25 Dec 2026 (maint money/dup P1) — the idempotency key is
 * REQUIRED (8-200 chars) on apply and refund. The old Date.now()
 * defaults (here and in the admin service) minted a fresh key per
 * tap, defeating the debit-first dedupe: a double-tap applied the
 * credit twice. The UI now sends a stable fingerprint key per
 * attempt (same payload = same key, reset after success, so a
 * genuine second partial still records).
 */
const readCreditIdempotencyKey = (req: Request): string | null => {
  const raw = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
  return raw.length >= 8 && raw.length <= 200 ? raw : null
}

/** Existing debit for this key, if any (duplicate-check before caps). */
const findCreditDebit = (supplier: string, idempotencyKey: string) => ClientCredit.findOne({
  supplier,
  idempotencyKey: { $in: creditKeyForms(supplier, idempotencyKey) },
}).lean()

const recordedBy = (req: Request): string | undefined => (req.user?._id && mongoose.isValidObjectId(req.user._id) ? String(req.user._id) : undefined)

// E2E-B — strict JSON number (R24 pattern): Number() coerced
// true -> 1 MAD, [100] -> 100, '100'/'0x64' -> 100 on a money-out
// path. The balance/rent caps bounded the damage; the type lie is
// still refused at the door, with the R29 money ceiling.
export const strictCreditAmount = (value: unknown): number =>
  (typeof value === 'number' ? value : Number.NaN)
const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Autopilot 2026-12-25 hardening: debit-first with balance re-check.
 * The append-only ledger has no stored balance to lock, so concurrent
 * applies could both read the same balance and double-spend. Inserting
 * the debit first and re-deriving the balance closes the race: if the
 * derived balance would go negative, our own debit is removed and the
 * request is refused (a false refusal under true concurrency is safe;
 * a double-spend is not). Idempotency is supplier-scoped.
 */
const debitCredit = async (args: {
  supplier: string, client: string, kind: 'apply' | 'refund', amount: number, currency: string,
  appliedBooking?: string, reason: string, actor?: string, idempotencyKey: string,
}): Promise<'ok' | 'duplicate' | 'insufficient' | 'mismatch'> => {
  const storedKey = creditStoredKey(args.supplier, args.idempotencyKey)
  const findExisting = () => ClientCredit.findOne({
    supplier: args.supplier,
    idempotencyKey: { $in: creditKeyForms(args.supplier, args.idempotencyKey) },
  }).lean()
  // Full-proc B: a replay must be the SAME debit. Reusing a key for
  // another client/booking/kind/amount used to return the other
  // debit's amount as success - money truth by coincidence.
  const verdict = (existing: Awaited<ReturnType<typeof findExisting>>) => {
    if (!existing) return null
    const same = existing.kind === args.kind
      && existing.client.toString() === args.client
      && Math.abs(Number(existing.amount) - args.amount) <= 0.005
      && (existing.currency || 'MAD').toUpperCase() === args.currency
      && String(existing.appliedBooking || '') === String(args.appliedBooking || '')
    return same ? 'duplicate' as const : 'mismatch' as const
  }
  const prior = verdict(await findExisting())
  if (prior) return prior
  let entry
  try {
    entry = await ClientCredit.create({
      supplier: args.supplier, client: args.client, kind: args.kind, amount: args.amount,
      currency: args.currency, appliedBooking: args.appliedBooking, reason: args.reason,
      recordedBy: args.actor, idempotencyKey: storedKey,
    })
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      // Only a same-supplier row is our duplicate; a global-index
      // collision with another agency must never read as success.
      const raced = verdict(await findExisting())
      if (raced) return raced
      throw err
    }
    throw err
  }
  // R32 (gap-hunt #4): the race re-check needs the sum, not the
  // rows — aggregate it instead of loading the whole ledger.
  const { raw } = await creditBalanceAggregate(args.supplier, args.client, args.currency)
  if (r2(raw) < 0) {
    await ClientCredit.deleteOne({ _id: entry._id })
    return 'insufficient'
  }
  return 'ok'
}

export const applyClientCredit = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const bookingId = req.body?.booking
    const requested = strictCreditAmount(req.body?.amount)
    const idempotencyKey = readCreditIdempotencyKey(req)
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(bookingId)
      || !Number.isFinite(requested) || requested <= 0 || exceedsMoneyCeiling(requested)) {
      res.status(400).send('Invalid client credit apply: booking and a positive amount are required')
      return
    }
    if (!idempotencyKey) {
      res.status(400).send('An idempotency key (8-200 characters) is required for client credit apply')
      return
    }
    const booking = await Booking.findOne({ _id: bookingId, supplier })
      .select('_id driver status lifecycle deletedAt financialSnapshot').lean()
    if (!booking) {
      res.status(404).send('Contract not found')
      return
    }
    if (booking.deletedAt || !booking.driver
      || booking.status === bookcarsTypes.BookingStatus.Cancelled
      || booking.status === bookcarsTypes.BookingStatus.Void
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed) {
      res.status(409).send('CLIENT_CREDIT_BOOKING_CLOSED: Credit can only be applied to an open contract with a client.')
      return
    }
    const currency = (booking.financialSnapshot?.baseCurrency || 'MAD').toUpperCase()
    // Duplicate-check BEFORE the balance/rent caps: a same-key retry
    // after success used to recompute amount from the reduced
    // balance and 409 (EMPTY/NO_RENT_DUE/mismatch) instead of
    // answering duplicate:true. The applied amount may be below the
    // requested amount when a cap bit, so same = existing <= asked.
    const priorDebit = await findCreditDebit(supplier, idempotencyKey)
    if (priorDebit) {
      const same = priorDebit.kind === 'apply'
        && priorDebit.client.toString() === String(booking.driver)
        && String(priorDebit.appliedBooking || '') === String(bookingId)
        && (priorDebit.currency || 'MAD').toUpperCase() === currency
        && Number(priorDebit.amount) <= requested + 0.005
      if (!same) {
        res.status(409).send('CLIENT_CREDIT_IDEMPOTENCY_MISMATCH: This idempotency key was already used for a different client-credit operation.')
        return
      }
      const { balance: currentBalance } = await creditBalanceAggregate(supplier, booking.driver, currency)
      res.json({
        applied: priorDebit.amount,
        currency,
        balance: currentBalance,
        duplicate: true,
        message: 'Already recorded — nothing recorded twice.',
      })
      return
    }
    const { balance } = await creditBalanceAggregate(supplier, booking.driver, currency)
    // Cap by the rent still owed: applying more than the remaining rent
    // used to hit the ledger OVERPAYMENT throw and surface as a 500.
    const { remaining } = await getPurposeRemaining(bookingId, bookcarsTypes.RentalPaymentPurpose.Rent)
    const amount = creditSpendable(balance, requested, Math.max(0, remaining))
    if (amount <= 0) {
      res.status(409).send(balance <= 0
        ? 'CLIENT_CREDIT_EMPTY: This client has no credit balance to apply.'
        : 'CLIENT_CREDIT_NO_RENT_DUE: This contract has no rent left to pay with credit.')
      return
    }
    const debit = await debitCredit({
      supplier, client: String(booking.driver), kind: 'apply', amount, currency,
      appliedBooking: bookingId, reason: 'Applied to contract rent',
      actor: recordedBy(req), idempotencyKey,
    })
    if (debit === 'mismatch') {
      res.status(409).send('CLIENT_CREDIT_IDEMPOTENCY_MISMATCH: This idempotency key was already used for a different client-credit operation.')
      return
    }
    if (debit === 'duplicate') {
      const existing = await ClientCredit.findOne({ supplier, idempotencyKey: { $in: creditKeyForms(supplier, idempotencyKey) } }).lean()
      res.json({ applied: existing?.amount ?? amount, currency, balance, duplicate: true, message: 'Already recorded — nothing recorded twice.' })
      return
    }
    if (debit === 'insufficient') {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to apply.')
      return
    }
    try {
      await postRentalPayment({
        bookingId,
        supplierId: supplier,
        date: new Date(),
        amount,
        currency,
        method: bookcarsTypes.RentalPaymentMethod.Other,
        // Adjustment source: no new cash arrived (collected on the
        // source contract) — cash-flow/report income excludes it so
        // the same money is never counted as income twice.
        source: bookcarsTypes.RentalPaymentSource.Adjustment,
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
        idempotencyKey: `rent-${creditStoredKey(supplier, idempotencyKey)}`,
        actorId: req.user?._id,
        note: 'Client credit applied (overpaid credit from an earlier contract)',
      })
    } catch (postErr) {
      // Roll the debit back: credit must never vanish without rent paid.
      await ClientCredit.deleteOne({ supplier, idempotencyKey: { $in: creditKeyForms(supplier, idempotencyKey) } }).catch(() => undefined)
      if (postErr instanceof LedgerError) {
        res.status(409).send(`CLIENT_CREDIT_RENT_REFUSED: ${postErr.message}`)
        return
      }
      throw postErr
    }
    res.json({ applied: amount, currency, balance: Math.max(0, r2(balance - amount)) })
  } catch (err) {
    logger.error('[clientCredit.apply]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const refundClientCredit = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const client = req.body?.client
    const requested = strictCreditAmount(req.body?.amount)
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    const idempotencyKey = readCreditIdempotencyKey(req)
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(client)
      || !Number.isFinite(requested) || requested <= 0 || exceedsMoneyCeiling(requested) || reason.length < 3) {
      res.status(400).send('Invalid client credit refund: client, positive amount and a reason (3+ characters) are required')
      return
    }
    if (!idempotencyKey) {
      res.status(400).send('An idempotency key (8-200 characters) is required for client credit refund')
      return
    }
    const currency = typeof req.body?.currency === 'string' && req.body.currency ? req.body.currency.toUpperCase() : 'MAD'
    if (!/^[A-Z]{3}$/.test(currency)) {
      res.status(400).send('Invalid currency')
      return
    }
    // Full-proc B: a credit refund is real money leaving. The method
    // decides the journal leg (default cash); cash without an open
    // session is refused before the balance is debited.
    const method = typeof req.body?.method === 'string' && req.body.method ? req.body.method : bookcarsTypes.RentalPaymentMethod.Cash
    if (!Object.values(bookcarsTypes.RentalPaymentMethod).includes(method as bookcarsTypes.RentalPaymentMethod)) {
      res.status(400).send('Invalid client credit refund method')
      return
    }
    // Duplicate-check BEFORE the journal pre-flight and balance cap:
    // a same-key retry answers duplicate:true even if the cash
    // session has since closed or the balance is now empty.
    const priorDebit = await findCreditDebit(supplier, idempotencyKey)
    if (priorDebit) {
      const same = priorDebit.kind === 'refund'
        && priorDebit.client.toString() === String(client)
        && (priorDebit.currency || 'MAD').toUpperCase() === currency
        && Number(priorDebit.amount) <= requested + 0.005
      if (!same) {
        res.status(409).send('CLIENT_CREDIT_IDEMPOTENCY_MISMATCH: This idempotency key was already used for a different client-credit operation.')
        return
      }
      const { balance: currentBalance } = await creditBalanceAggregate(supplier, client, currency)
      res.json({
        refunded: priorDebit.amount,
        currency,
        balance: currentBalance,
        duplicate: true,
        message: 'Already recorded — nothing recorded twice.',
      })
      return
    }
    try {
      await assertJournalOutPossible({ supplier, currency, method })
    } catch (err) {
      if (err instanceof JournalOutError) { res.status(409).send(err.message); return }
      throw err
    }
    const { balance } = await creditBalanceAggregate(supplier, client, currency)
    const amount = creditSpendable(balance, requested)
    if (amount <= 0) {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to refund.')
      return
    }
    const debit = await debitCredit({
      supplier, client, kind: 'refund', amount, currency,
      reason: reason.slice(0, 1000), actor: recordedBy(req), idempotencyKey,
    })
    if (debit === 'mismatch') {
      res.status(409).send('CLIENT_CREDIT_IDEMPOTENCY_MISMATCH: This idempotency key was already used for a different client-credit operation.')
      return
    }
    if (debit === 'duplicate') {
      const existing = await ClientCredit.findOne({ supplier, idempotencyKey: { $in: creditKeyForms(supplier, idempotencyKey) } }).lean()
      res.json({ refunded: existing?.amount ?? amount, currency, balance, duplicate: true, message: 'Already recorded — nothing recorded twice.' })
      return
    }
    if (debit === 'insufficient') {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to refund.')
      return
    }
    let journalLinked = false
    let journalPending = false
    // 25 Dec 2026 (maint money/dup): a recorder without ManageCash
    // (Counter) records the refund, but the journal Out stays
    // pending until ManageCash confirms it — like Counter manual
    // movements and debit entries. The credit balance is debited
    // now (the claim is recorded); the drawer moves on confirm.
    const movementStatus = hasAgencyPermission(req.agency, AgencyPermission.ManageCash)
      ? 'confirmed' as const
      : 'pending' as const
    try {
      const journal = await postJournalOut({
        supplier, amount, currency, method,
        note: `Client credit refund: ${reason.slice(0, 900)}`,
        idempotencyKey: `credit-refund-${idempotencyKey}`,
        actor: recordedBy(req),
        status: movementStatus,
      })
      journalLinked = journal.linked
      journalPending = journal.status === 'pending'
    } catch (journalErr) {
      // Roll the debit back: balance must never drop without the
      // money-out trace the drawer/bank reconciliation reads.
      await ClientCredit.deleteOne({ supplier, idempotencyKey: { $in: creditKeyForms(supplier, idempotencyKey) } }).catch(() => undefined)
      if (journalErr instanceof JournalOutError) { res.status(409).send(journalErr.message); return }
      throw journalErr
    }
    res.json({ refunded: amount, currency, balance: Math.max(0, r2(balance - amount)), journalLinked, journalPending })
  } catch (err) {
    logger.error('[clientCredit.refund]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
