import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import ClientCredit from '../models/ClientCredit'
import * as logger from '../utils/logger'
import i18n from '../lang/i18n'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { clientCreditBalance, creditSpendable } from '../utils/clientCredit'
import { postRentalPayment } from '../utils/ledger'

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
    const booking = await Booking.findOne({ _id: bookingId, supplier }).select('_id driver financialSnapshot').lean()
    if (!booking) {
      res.status(404).send('Contract not found')
      return
    }
    const currency = (booking.financialSnapshot?.baseCurrency || 'MAD').toUpperCase()
    const entries = await ClientCredit.find({ supplier, client: booking.driver }).lean()
    const balance = clientCreditBalance(entries as never, currency)
    const amount = creditSpendable(balance, requested)
    if (amount <= 0) {
      res.status(409).send('CLIENT_CREDIT_EMPTY: This client has no credit balance to apply.')
      return
    }
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey
      ? req.body.idempotencyKey.slice(0, 200)
      : `client-credit-apply-${bookingId}-${Date.now()}`
    const existing = await ClientCredit.findOne({ idempotencyKey }).lean()
    if (existing) {
      res.json({ applied: existing.amount, currency, balance, duplicate: true })
      return
    }
    // Post first (ledger enforces the rent cap); only then debit credit.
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
    await ClientCredit.create({
      supplier,
      client: booking.driver,
      kind: 'apply',
      amount,
      currency,
      appliedBooking: bookingId,
      reason: 'Applied to contract rent',
      recordedBy: req.user?._id && mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined,
      idempotencyKey,
    })
    res.json({ applied: amount, currency, balance: Math.max(0, Math.round((balance - amount) * 100) / 100) })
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
    await ClientCredit.create({
      supplier,
      client,
      kind: 'refund',
      amount,
      currency,
      reason: reason.slice(0, 1000),
      recordedBy: req.user?._id && mongoose.isValidObjectId(req.user._id) ? req.user._id : undefined,
      idempotencyKey: typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey
        ? req.body.idempotencyKey.slice(0, 200) : undefined,
    })
    res.json({ refunded: amount, currency, balance: Math.max(0, Math.round((balance - amount) * 100) / 100) })
  } catch (err) {
    logger.error('[clientCredit.refund]', err)
    res.status(500).send(i18n.t('ERROR'))
  }
}
