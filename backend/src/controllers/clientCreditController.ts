import { createHash } from 'crypto'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import ClientCredit from '../models/ClientCredit'
import * as logger from '../utils/logger'
import i18n from '../lang/i18n'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { clientCreditBalance, creditSpendable } from '../utils/clientCredit'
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
    const entries = await ClientCredit.find({ supplier, client }).sort({ createdAt: 1 }).lean()
    res.json({ client, currency, balance: clientCreditBalance(entries as never, currency), entries })
  } catch (err) {
    logger.error('[clientCredit.get]', err)
    res.status(500).send(i18n.t('ERROR'))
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
  const entries = await ClientCredit.find({ supplier: args.supplier, client: args.client }).lean()
  const raw = (entries as Array<{ kind: string, amount: number, currency?: string }>)
    .filter((e) => (e.currency || 'MAD').toUpperCase() === args.currency)
    .reduce((sum, e) => sum + (e.kind === 'grant' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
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
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(bookingId)
      || !Number.isFinite(requested) || requested <= 0 || exceedsMoneyCeiling(requested)) {
      res.status(400).send('Invalid client credit apply: booking and a positive amount are required')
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
    const entries = await ClientCredit.find({ supplier, client: booking.driver }).lean()
    const balance = clientCreditBalance(entries as never, currency)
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
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey
      ? req.body.idempotencyKey.slice(0, 200)
      : `client-credit-apply-${bookingId}-${Date.now()}`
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
      res.json({ applied: existing?.amount ?? amount, currency, balance, duplicate: true })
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
    res.status(500).send(i18n.t('ERROR'))
  }
}

export const refundClientCredit = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const client = req.body?.client
    const requested = strictCreditAmount(req.body?.amount)
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(client)
      || !Number.isFinite(requested) || requested <= 0 || exceedsMoneyCeiling(requested) || reason.length < 3) {
      res.status(400).send('Invalid client credit refund: client, positive amount and a reason (3+ characters) are required')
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
    try {
      await assertJournalOutPossible({ supplier, currency, method })
    } catch (err) {
      if (err instanceof JournalOutError) { res.status(409).send(err.message); return }
      throw err
    }
    const entries = await ClientCredit.find({ supplier, client }).lean()
    const balance = clientCreditBalance(entries as never, currency)
    const amount = creditSpendable(balance, requested)
    if (amount <= 0) {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to refund.')
      return
    }
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey
      ? req.body.idempotencyKey.slice(0, 200)
      : `client-credit-refund-${client}-${Date.now()}`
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
      res.json({ refunded: existing?.amount ?? amount, currency, balance, duplicate: true })
      return
    }
    if (debit === 'insufficient') {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to refund.')
      return
    }
    let journalLinked = false
    try {
      const journal = await postJournalOut({
        supplier, amount, currency, method,
        note: `Client credit refund: ${reason.slice(0, 900)}`,
        idempotencyKey: `credit-refund-${idempotencyKey}`,
        actor: recordedBy(req),
      })
      journalLinked = journal.linked
    } catch (journalErr) {
      // Roll the debit back: balance must never drop without the
      // money-out trace the drawer/bank reconciliation reads.
      await ClientCredit.deleteOne({ supplier, idempotencyKey: { $in: creditKeyForms(supplier, idempotencyKey) } }).catch(() => undefined)
      if (journalErr instanceof JournalOutError) { res.status(409).send(journalErr.message); return }
      throw journalErr
    }
    res.json({ refunded: amount, currency, balance: Math.max(0, r2(balance - amount)), journalLinked })
  } catch (err) {
    logger.error('[clientCredit.refund]', err)
    res.status(500).send(i18n.t('ERROR'))
  }
}
