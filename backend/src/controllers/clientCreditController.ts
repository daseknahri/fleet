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
    const entries = await ClientCredit.find({ supplier, client }).sort({ createdAt: 1 }).lean()
    const currency = typeof req.query.currency === 'string' && req.query.currency ? req.query.currency.toUpperCase() : 'MAD'
    res.json({ client, currency, balance: clientCreditBalance(entries as never, currency), entries })
  } catch (err) {
    logger.error('[clientCredit.get]', err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

const recordedBy = (req: Request): string | undefined => (req.user?._id && mongoose.isValidObjectId(req.user._id) ? String(req.user._id) : undefined)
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
}): Promise<'ok' | 'duplicate' | 'insufficient'> => {
  const existing = await ClientCredit.findOne({ supplier: args.supplier, idempotencyKey: args.idempotencyKey }).lean()
  if (existing) return 'duplicate'
  let entry
  try {
    entry = await ClientCredit.create({
      supplier: args.supplier, client: args.client, kind: args.kind, amount: args.amount,
      currency: args.currency, appliedBooking: args.appliedBooking, reason: args.reason,
      recordedBy: args.actor, idempotencyKey: args.idempotencyKey,
    })
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return 'duplicate'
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
    const requested = Number(req.body?.amount)
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(bookingId)
      || !Number.isFinite(requested) || requested <= 0) {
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
    if (debit === 'duplicate') {
      const existing = await ClientCredit.findOne({ supplier, idempotencyKey }).lean()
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
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
        idempotencyKey: `rent-${idempotencyKey}`,
        actorId: req.user?._id,
        note: 'Client credit applied (overpaid credit from an earlier contract)',
      })
    } catch (postErr) {
      // Roll the debit back: credit must never vanish without rent paid.
      await ClientCredit.deleteOne({ supplier, idempotencyKey }).catch(() => undefined)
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
    const requested = Number(req.body?.amount)
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(client)
      || !Number.isFinite(requested) || requested <= 0 || reason.length < 3) {
      res.status(400).send('Invalid client credit refund: client, positive amount and a reason (3+ characters) are required')
      return
    }
    const currency = typeof req.body?.currency === 'string' && req.body.currency ? req.body.currency.toUpperCase() : 'MAD'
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
    if (debit === 'duplicate') {
      const existing = await ClientCredit.findOne({ supplier, idempotencyKey }).lean()
      res.json({ refunded: existing?.amount ?? amount, currency, balance, duplicate: true })
      return
    }
    if (debit === 'insufficient') {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to refund.')
      return
    }
    res.json({ refunded: amount, currency, balance: Math.max(0, r2(balance - amount)) })
  } catch (err) {
    logger.error('[clientCredit.refund]', err)
    res.status(500).send(i18n.t('ERROR'))
  }
}
