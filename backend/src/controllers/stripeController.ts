import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import Stripe from 'stripe'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import RentalPayment from '../models/RentalPayment'
import * as bookingController from './bookingController'
import { BookingConflictError } from '../utils/bookingReservationHelper'
import { currencyExponent, toMinorUnits } from '../utils/paymentAmount'
import { LedgerError, refreshBookingPaymentStatus, reverseRentalPayment } from '../utils/ledger'
import { createInAppNotification, resolveOwnerManagerRecipients } from '../utils/reminderNotify'
import * as mailHelper from '../utils/mailHelper'
import { notifyRecipients } from '../utils/notifyPool'
import { emailParagraphAttrs, escapeHtmlWithBreaks } from '../utils/emailHtml'
import { reconcileStripeIntent, reconcileStripeSession } from '../utils/checkoutReconciliation'
import { claimProcessedWebhookEvent, releaseProcessedWebhookEvent } from '../utils/webhookEventDedupe'
import { getChargeRefundState, isPaidStatus, PAID_STATUSES, refundSucceededIntent } from '../utils/providerRefundState'
import type { ChargeRefundState } from '../utils/providerRefundState'

/**
 * F1 / W4 GAP-05 — map a mismatch-refund outcome to the response. A
 * refunded payment is a 409 manual-review case, never a bare 400: the
 * customer must know the money was returned and staff must review why the
 * verification disagreed with the provider.
 *
 * @param {Response} res
 * @param {'refunded' | 'not-paid' | 'failed'} outcome
 * @param {string} detail
 * @returns {boolean} true when a response was sent
 */
const respondMismatch = (res: Response, outcome: 'refunded' | 'not-paid' | 'failed', detail: string) => {
  if (outcome === 'refunded') {
    res.status(409).send(`${detail}; the payment was refunded. Support review is required.`)
    return true
  }
  if (outcome === 'failed') {
    res.status(500).send(`${detail}. Payment refund requires support review.`)
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// R13-PAY-03 — Stripe chargebacks / disputes / refunds.
//
// Before this fix the webhook handled only checkout.session.completed
// and payment_intent.succeeded: a customer chargeback clawed the money
// back at Stripe while the booking stayed Paid/PaidInFull, the
// receivable stayed 0, the car could hand over, and no staff alert
// fired. The three branches below close that gap:
//   charge.dispute.created → flag the booking, reopen the payment
//     status via refreshBookingPaymentStatus (dispute-aware downgrade),
//     block handover (DISPUTE_OPEN), notify staff.
//   charge.dispute.closed   → lost: reverse the ledger leg (once,
//     idempotent on dispute/refund:<charge-id>); won: clear the flag
//     and refresh back to Paid. Notify staff either way.
//   charge.refunded         → provider-side refund notice: reverse the
//     leg if it is still Posted (the provider refund already happened,
//     so reverseRentalPayment's already-refunded short-circuit means
//     no second refund); already-reversed legs ack idempotently.
// A dispute/refund on a non-GA charge logs and acks 200 — it must
// never 500-loop Stripe's retries. A handler failure (DB / provider
// unavailable) throws, and the webhook's outer catch answers 500 so
// Stripe redelivers; every branch is idempotent under redelivery.
// ---------------------------------------------------------------------------

const disputeAmountMajor = (amountMinor: number, currency: string): number =>
  amountMinor / 10 ** currencyExponent(currency)

// Resolve the booking behind a Stripe charge: the charge's
// PaymentIntent carries the booking in its metadata (the same link
// reconcileStripeIntent uses). Returns null when the charge belongs
// to no GA booking.
const findBookingForCharge = async (charge: Stripe.Charge): Promise<{ booking: env.Booking, paymentIntentId?: string } | null> => {
  const stripeAPI = (await import('../payment/stripe.js')).default
  const paymentIntentId = typeof charge.payment_intent === 'string'
    ? charge.payment_intent
    : charge.payment_intent?.id
  if (paymentIntentId) {
    try {
      const intent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
      const bookingId = intent.metadata?.bookingId
      if (bookingId && mongoose.isValidObjectId(bookingId)) {
        const booking = await Booking.findById(bookingId)
        if (booking) {
          return { booking, paymentIntentId }
        }
      }
      const byIntent = await Booking.findOne({ $or: [{ paymentIntentId }, { payBalancePaymentIntentId: paymentIntentId }] })
      if (byIntent) {
        return { booking: byIntent, paymentIntentId }
      }
    } catch (err) {
      logger.error(`[stripe.webhook] Could not retrieve intent ${paymentIntentId} for charge ${charge.id}`, err)
    }
  }
  return null
}

// Notify the agency's Owner/Manager staff about a dispute event:
// in-app notification + email per recipient. R24 (gap-hunt #1): the
// reminder fan-out resolution used before never read the membership
// role, so dispute mail leaked to mechanic/counter/read-only staff;
// resolveOwnerManagerRecipients matches the stated audience.
// Best-effort per
// recipient — a notification failure never fails the webhook.
const notifyDisputeStaff = async (booking: env.Booking, subject: string, body: string): Promise<void> => {
  try {
    const recipients = await resolveOwnerManagerRecipients(booking.supplier.toString())
    // R26: bounded-concurrency pool (see notifyPool) - the webhook
    // ack no longer waits 30s x recipients on dead SMTP.
    await notifyRecipients(recipients, async (recipient) => {
      try {
        await createInAppNotification(recipient._id, `${subject} — ${body}`, {
          subjectType: 'booking',
          subjectId: booking._id.toString(),
          booking: booking._id,
        })
      } catch (err) {
        logger.error('[stripe.webhook] Dispute staff notification failed', err)
      }
      if (recipient.email) {
        try {
          await mailHelper.sendMail({
            from: env.SMTP_FROM,
            to: recipient.email,
            subject,
            html: `<p ${emailParagraphAttrs(recipient.language)}>${escapeHtmlWithBreaks(body)}</p>`,
          })
        } catch (err) {
          logger.error('[stripe.webhook] Dispute staff email failed', err)
        }
      }
    })
  } catch (err) {
    logger.error('[stripe.webhook] Could not resolve dispute staff recipients', err)
  }
}

// R15-B4 — ALL Posted provider legs behind a charge: a Full
// checkout posts rent + deposit legs under one PaymentIntent
// (providerReference), so reversing only the latest leg left the
// rent Posted/Paid after a full dashboard refund or lost dispute.
const findPostedProviderLegs = async (bookingId: mongoose.Types.ObjectId | string, paymentIntentId: string) =>
  RentalPayment.find({
    booking: bookingId,
    providerReference: paymentIntentId,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
  }).sort({ createdAt: 1 })

// A leg's remaining settled weight (charge currency): its settled
// amount less what earlier reversals already took (legacy partials
// never shrank the settled figure), else amount x fxRate, else the
// leg amount itself (charged in its own currency).
const legSettledWeight = (leg: env.RentalPayment, alreadyReversedSettled: number): number => {
  const settled = Number(leg.settledAmount)
  if (Number.isFinite(settled) && settled > 0) {
    return Math.max(0, settled - alreadyReversedSettled)
  }
  const fxRate = Number(leg.fxRate)
  if (Number.isFinite(fxRate) && fxRate > 0) {
    return Math.max(0, Number(leg.amount || 0) * fxRate - alreadyReversedSettled)
  }
  return Math.max(0, Number(leg.amount || 0) - alreadyReversedSettled)
}

/**
 * R15-B4 — reverse every Posted leg of an intent for a clawed
 * charge-currency amount, allocating the clawed share across legs
 * by their remaining settled amounts. `alreadyRefundedMinor` is
 * what earlier reversals of this intent already returned at the
 * provider (charge.refunded reports the cumulative figure, which
 * includes our own deposit return): only the incremental clawback
 * reverses, so our own refund webhook is a no-op and a later
 * dashboard refund of the rest reverses exactly the rest.
 * Per-leg idempotency keys make redelivery a no-op per leg.
 * Returns the number of legs reversed.
 */
const reverseProviderLegsForClawback = async (input: {
  bookingId: mongoose.Types.ObjectId | string
  paymentIntentId: string
  clawedMinor: number
  chargeCurrency: string
  alreadyRefundedMinor?: number
  keyBase: string
  skipProviderRefund?: boolean
  providerRefundReference?: string
  note: string
}): Promise<number> => {
  const legs = await findPostedProviderLegs(input.bookingId, input.paymentIntentId)
  if (legs.length === 0) {
    return 0
  }
  const exponent = currencyExponent(input.chargeCurrency)
  const incrementalMinor = Math.max(0, input.clawedMinor - (input.alreadyRefundedMinor || 0))
  if (incrementalMinor <= 0) {
    return 0
  }
  const incrementalMajor = incrementalMinor / (10 ** exponent)
  // Settled shares earlier reversals already took, per leg.
  const priorReversals = await RentalPayment.find({
    reversedFrom: { $in: legs.map((leg) => leg._id) },
    direction: bookcarsTypes.RentalPaymentDirection.Debit,
  }).select('reversedFrom settledAmount amount').lean()
  const alreadyByLeg = new Map<string, number>()
  for (const row of priorReversals) {
    const key = row.reversedFrom?.toString() || ''
    const settledShare = Number(row.settledAmount) > 0 ? Number(row.settledAmount) : Number(row.amount || 0)
    alreadyByLeg.set(key, (alreadyByLeg.get(key) || 0) + settledShare)
  }
  const weights = legs.map((leg) => legSettledWeight(leg, alreadyByLeg.get(leg._id.toString()) || 0))
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
  if (totalWeight <= 0) {
    return 0
  }
  let reversed = 0
  for (const [index, leg] of legs.entries()) {
    const weight = weights[index]
    if (weight <= 0) {
      continue
    }
    const shareSettled = Math.min(weight, incrementalMajor * weight / totalWeight)
    const legAmount = Number(leg.amount || 0)
    const amount = Number(Math.min(legAmount, legAmount * shareSettled / weight).toFixed(2))
    if (amount <= 0) {
      continue
    }
    try {
      await reverseRentalPayment({
        paymentId: leg._id,
        idempotencyKey: `${input.keyBase}:${leg._id.toString()}`,
        amount,
        ...(input.skipProviderRefund ? { skipProviderRefund: true, providerRefundReference: input.providerRefundReference } : {}),
        note: input.note,
      })
      reversed += 1
    } catch (err) {
      if (err instanceof LedgerError && (err.code === 'DUPLICATE_IDEMPOTENCY_KEY' || err.code === 'INVALID_REVERSAL')) {
        logger.info(`[stripe.webhook] Clawback reversal already recorded for leg ${leg._id} on booking ${input.bookingId}`)
      } else {
        throw err
      }
    }
  }
  return reversed
}

// Settled minor units earlier reversals of this intent already
// returned at the provider (all credit legs, Posted or Reversed):
// the cumulative charge.amount_refunded includes them.
const alreadyRefundedSettledMinor = async (
  bookingId: mongoose.Types.ObjectId | string,
  paymentIntentId: string,
  chargeCurrency: string,
): Promise<number> => {
  const creditLegs = await RentalPayment.find({
    booking: bookingId,
    providerReference: paymentIntentId,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
  }).select('_id').lean()
  if (creditLegs.length === 0) {
    return 0
  }
  const reversals = await RentalPayment.find({
    reversedFrom: { $in: creditLegs.map((leg) => leg._id) },
    direction: bookcarsTypes.RentalPaymentDirection.Debit,
  }).select('settledAmount settledCurrency amount currency fxRate').lean()
  const currency = chargeCurrency.toUpperCase()
  let total = 0
  for (const row of reversals) {
    if (Number(row.settledAmount) > 0 && String(row.settledCurrency || '').toUpperCase() === currency) {
      total += toMinorUnits(Number(row.settledAmount), currency)
    } else if (Number(row.fxRate) > 0 && Number(row.fxRate) !== 1) {
      total += toMinorUnits(Number(row.amount || 0) * Number(row.fxRate), currency)
    } else if (String(row.currency || '').toUpperCase() === currency) {
      total += toMinorUnits(Number(row.amount || 0), currency)
    }
  }
  return total
}

const handleDisputeCreated = async (dispute: Stripe.Dispute): Promise<void> => {
  const stripeAPI = (await import('../payment/stripe.js')).default
  const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id
  if (!chargeId) {
    logger.info(`[stripe.webhook] Dispute ${dispute.id} carries no charge; ignoring`)
    return
  }
  const charge = await stripeAPI.charges.retrieve(chargeId)
  const resolved = await findBookingForCharge(charge)
  if (!resolved) {
    logger.info(`[stripe.webhook] Dispute ${dispute.id} on charge ${chargeId} has no GA booking; ignoring`)
    return
  }
  const { booking } = resolved
  if (booking.disputeStatus === 'open') {
    // Idempotent redelivery: already flagged.
    logger.info(`[stripe.webhook] Dispute ${dispute.id} already flagged on booking ${booking._id}`)
    return
  }
  booking.disputeStatus = 'open'
  booking.disputeReason = dispute.reason || undefined
  booking.disputeAt = new Date()
  await booking.save()
  // Reopen the payment status via the ledger refresh (the
  // dispute-aware downgrade moves Paid/PaidInFull to Deposit and
  // clears isPayedInFull), rather than hand-setting a status string.
  // A refresh failure rolls the flag back and throws, so Stripe
  // redelivers instead of leaving a flagged booking with a stale
  // Paid status.
  try {
    await refreshBookingPaymentStatus(booking._id)
  } catch (err) {
    booking.disputeStatus = undefined
    booking.disputeReason = undefined
    booking.disputeAt = undefined
    await booking.save()
    throw err
  }
  const amount = disputeAmountMajor(dispute.amount, dispute.currency)
  logger.info(`[stripe.webhook] Dispute ${dispute.id} opened on booking ${booking._id} (${amount} ${dispute.currency.toUpperCase()})`)
  await notifyDisputeStaff(
    booking,
    `Stripe dispute opened — booking ${booking.reference || booking._id}`,
    `A chargeback of ${amount} ${dispute.currency.toUpperCase()} was opened on booking ${booking.reference || booking._id}${dispute.reason ? ` (${dispute.reason})` : ''}. Handover is blocked until the dispute is resolved.`,
  )
}

const handleDisputeClosed = async (dispute: Stripe.Dispute): Promise<void> => {
  const stripeAPI = (await import('../payment/stripe.js')).default
  const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id
  if (!chargeId) {
    logger.info(`[stripe.webhook] Dispute ${dispute.id} carries no charge; ignoring`)
    return
  }
  const charge = await stripeAPI.charges.retrieve(chargeId)
  const resolved = await findBookingForCharge(charge)
  if (!resolved) {
    logger.info(`[stripe.webhook] Dispute ${dispute.id} on charge ${chargeId} has no GA booking; ignoring`)
    return
  }
  const { booking, paymentIntentId } = resolved
  if (dispute.status === 'lost') {
    // The dispute took the money at Stripe already: reverse the
    // ledger legs WITHOUT a provider refund (skipProviderRefund — a
    // refund attempt on a disputed charge fails at Stripe, and the
    // money is already back with the cardholder). R15-B4 — every
    // Posted leg of the intent reverses its settled share of the
    // clawback, per-leg idempotent on
    // dispute/refund:<charge-id>:<leg-id>.
    if (paymentIntentId) {
      const reversed = await reverseProviderLegsForClawback({
        bookingId: booking._id,
        paymentIntentId,
        clawedMinor: dispute.amount,
        chargeCurrency: dispute.currency,
        keyBase: `dispute/refund:${chargeId}`,
        skipProviderRefund: true,
        providerRefundReference: `dispute:${dispute.id}`,
        note: `Stripe dispute ${dispute.id} lost — chargeback of ${disputeAmountMajor(dispute.amount, dispute.currency)} ${dispute.currency.toUpperCase()}`,
      })
      if (reversed === 0) {
        logger.info(`[stripe.webhook] Dispute ${dispute.id} lost on booking ${booking._id}: no Posted provider leg to reverse`)
      }
    }
    booking.disputeStatus = 'lost'
    await booking.save()
    await refreshBookingPaymentStatus(booking._id)
    logger.info(`[stripe.webhook] Dispute ${dispute.id} lost on booking ${booking._id}; ledger leg reversed`)
    await notifyDisputeStaff(
      booking,
      `Stripe dispute lost — booking ${booking.reference || booking._id}`,
      `The dispute on booking ${booking.reference || booking._id} was lost. The chargeback of ${disputeAmountMajor(dispute.amount, dispute.currency)} ${dispute.currency.toUpperCase()} was reversed on the ledger; the booking balance is open again.`,
    )
  } else if (dispute.status === 'won') {
    booking.disputeStatus = 'won'
    await booking.save()
    // The money stays: refresh back to Paid/PaidInFull.
    await refreshBookingPaymentStatus(booking._id)
    logger.info(`[stripe.webhook] Dispute ${dispute.id} won on booking ${booking._id}`)
    await notifyDisputeStaff(
      booking,
      `Stripe dispute won — booking ${booking.reference || booking._id}`,
      `The dispute on booking ${booking.reference || booking._id} was won. The payment stands and the booking is payable again.`,
    )
  } else {
    // warning_closed / needs_response / under_review: the created
    // branch already flagged the booking; nothing changes until the
    // dispute closes won/lost.
    logger.info(`[stripe.webhook] Dispute ${dispute.id} closed with status ${dispute.status} on booking ${booking._id}; no action`)
  }
}

const handleChargeRefunded = async (charge: Stripe.Charge): Promise<void> => {
  const resolved = await findBookingForCharge(charge)
  if (!resolved) {
    logger.info(`[stripe.webhook] Refund on charge ${charge.id} has no GA booking; ignoring`)
    return
  }
  const { booking, paymentIntentId } = resolved
  const refundedMajor = disputeAmountMajor(Number(charge.amount_refunded || 0), charge.currency)
  if (!paymentIntentId || refundedMajor <= 0) {
    return
  }
  // R15-B4 — every Posted leg reverses its settled share of the
  // incremental refund (cumulative amount_refunded less what our
  // own reversals already returned, so the webhook for our deposit
  // return is a no-op). The refund already happened at Stripe, so
  // the reversal skips the provider refund — creating another one
  // would refund the same money twice. Per-leg idempotent on
  // charge-refund:<charge-id>:<leg-id>:<cumulative-refunded-minor>
  // (the cumulative figure in the key lets a later, larger refund
  // reverse its increment while a redelivery replays).
  const alreadyRefundedMinor = await alreadyRefundedSettledMinor(booking._id, paymentIntentId, charge.currency)
  const reversed = await reverseProviderLegsForClawback({
    bookingId: booking._id,
    paymentIntentId,
    clawedMinor: Number(charge.amount_refunded || 0),
    chargeCurrency: charge.currency,
    alreadyRefundedMinor,
    keyBase: `charge-refund:${charge.id}:${Number(charge.amount_refunded || 0)}`,
    skipProviderRefund: true,
    providerRefundReference: `charge-refund:${charge.id}`,
    note: `Stripe refund on charge ${charge.id} (${refundedMajor} ${charge.currency.toUpperCase()})`,
  })
  if (reversed === 0) {
    logger.info(`[stripe.webhook] Refund on charge ${charge.id} for booking ${booking._id}: no Posted provider leg increment to reverse`)
    return
  }
  await refreshBookingPaymentStatus(booking._id)
  logger.info(`[stripe.webhook] Refund on charge ${charge.id} reversed on booking ${booking._id}`)
}

/**
 * Create Checkout Session.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createCheckoutSession = async (_req: Request, res: Response) => {
  res.status(410).send('Payment sessions are created from a server-priced booking checkout')
}

/**
 * Check Checkout Session and update booking if the payment succeeded.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkCheckoutSession = async (req: Request, res: Response) => {
  // Provider-disabled mode (BC_STRIPE_ENABLED): fail closed.
  if (!env.STRIPE_ENABLED) {
    res.status(503).send('Stripe is not configured')
    return
  }
  let stripePaymentIntentId: string | undefined
  try {
    const stripeAPI = (await import('../payment/stripe.js')).default
    const { sessionId } = req.params

    //
    // 1. Retrieve Checkout Sesssion and Booking
    //
    let session: Stripe.Checkout.Session | undefined
    try {
      session = await stripeAPI.checkout.sessions.retrieve(sessionId)
    } catch (err) {
      const stripeError = err as { code?: string, statusCode?: number }
      if (stripeError?.code === 'resource_missing' || stripeError?.statusCode === 404) {
        const msg = `Session ${sessionId} not found`
        logger.info(`[stripe.checkCheckoutSession] ${msg}`)
        res.status(404).send(msg)
        return
      }
      logger.error(`[stripe.checkCheckoutSession] retrieve session error: ${sessionId}`, err)
      res.status(503).send('Payment provider unavailable; support review is required')
      return
    }

    if (!session) {
      const msg = `Session ${sessionId} not found`
      logger.info(`[stripe.checkCheckoutSession] ${msg}`)
      res.status(204).send(msg)
      return
    }

    const booking = await Booking.findOne({ sessionId })
    if (!booking) {
      const bookingId = session.metadata?.bookingId
      const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
      if (session.payment_status === 'paid' && mongoose.isValidObjectId(bookingId) && paymentIntent) {
        const intent = await stripeAPI.paymentIntents.retrieve(paymentIntent)
        if (intent.status === 'succeeded' && intent.metadata.bookingId === bookingId) {
          // R8-20 — an already-refunded charge (dashboard refund between
          // the retrieve and this call) is a successful refund, not a 500.
          const orphanRefund = await refundSucceededIntent(stripeAPI, intent.id, `orphan-session-${intent.id}`)
          if (orphanRefund === 'refunded') {
            res.status(410).send('Booking expired; the payment was refunded')
            return
          }
          res.status(500).send('Booking expired. Payment refund requires support review.')
          return
        }
      }
      const msg = `Booking with sessionId ${sessionId} not found`
      logger.info(`[stripe.checkCheckoutSession] ${msg}`)
      res.status(204).send(msg)
      return
    }

    const financialSnapshot = booking.financialSnapshot
    // F1 fix-up round 2: Mongoose hydrates a missing financialSnapshot as
    // {} (truthy), so !financialSnapshot is dead at runtime — a paid
    // snapshot-less booking skipped this branch, threw in toMinorUnits
    // (Unsupported currency undefined) and returned a bare 400 with the
    // money kept. Treat a snapshot without a numeric rental total as
    // missing (same guard as bookingController.update()).
    const hasRealSnapshot = !!financialSnapshot && typeof financialSnapshot.rentalTotal === 'number'
    if (!hasRealSnapshot || session.metadata?.bookingId !== booking._id.toString()) {
      // F1 fix-up / W4 GAP-05: a paid session whose snapshot is missing or
      // whose metadata disagrees with the booking took the money — refund
      // the succeeded intent before answering, as the adjacent
      // currency/amount branches do. Refunding returns the money to this
      // session's payer; bookings are found by their own sessionId, so no
      // other booking's flow can refund the same intent. An unpaid session
      // took nothing and keeps the plain 409.
      if (session.payment_status === 'paid') {
        const mismatchIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
        if (mismatchIntentId) {
          if (respondMismatch(res, await refundSucceededIntent(stripeAPI, mismatchIntentId), 'Payment requires manual review because the booking snapshot is missing or mismatched')) {
            return
          }
        }
      }
      res.status(409).send('Payment requires manual review because the booking snapshot is missing or mismatched')
      return
    }

    //
    // 2. Update Booking if the payment succeeded
    // (Set BookingStatus to Paid and remove expireAt TTL index)
    //
    if (session.payment_status === 'paid') {
      const expectedAmountCents = toMinorUnits(financialSnapshot.amountDueNowInPaymentCurrency, financialSnapshot.paymentCurrency)

      if (session.currency?.toLowerCase() !== financialSnapshot.paymentCurrency.toLowerCase()) {
        const message = `Payment currency mismatch: expected ${financialSnapshot.paymentCurrency}, got ${session.currency}`
        logger.error(`[stripe.checkCheckoutSession] ${message}`)
        // F1 / W4 GAP-05: the session is paid — refund the succeeded intent
        // before returning, instead of keeping the money on a 400.
        const mismatchIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
        if (mismatchIntentId) {
          stripePaymentIntentId = mismatchIntentId
          if (respondMismatch(res, await refundSucceededIntent(stripeAPI, mismatchIntentId), message)) {
            return
          }
        }
        res.status(400).send(message)
        return
      }

      if (session.amount_total !== expectedAmountCents) {
        const message = `Payment amount mismatch: expected ${expectedAmountCents}, got ${session.amount_total}`
        logger.error(`[stripe.checkCheckoutSession] ${message}`)
        // F1 / W4 GAP-05: the session is paid — refund the succeeded intent
        // before returning, instead of keeping the money on a 400.
        const mismatchIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
        if (mismatchIntentId) {
          stripePaymentIntentId = mismatchIntentId
          if (respondMismatch(res, await refundSucceededIntent(stripeAPI, mismatchIntentId), message)) {
            return
          }
        }
        res.status(400).send(message)
        return
      }

      const paymentIntent = session.payment_intent
      stripePaymentIntentId = typeof paymentIntent === 'string' ? paymentIntent : paymentIntent?.id
      if (!stripePaymentIntentId) {
        res.status(409).send('Paid session has no payment intent; support review is required')
        return
      }
      const verifiedIntent = await stripeAPI.paymentIntents.retrieve(stripePaymentIntentId)
      if (verifiedIntent.status !== 'succeeded'
        || verifiedIntent.metadata.bookingId !== booking._id.toString()
        || verifiedIntent.currency.toUpperCase() !== financialSnapshot.paymentCurrency.toUpperCase()
        || verifiedIntent.amount_received !== expectedAmountCents) {
        // F1 / W4 GAP-05: a succeeded intent that disagrees with the
        // snapshot is refunded, not kept on a 400. An intent that never
        // succeeded took no money, so the plain 400 stands.
        if (verifiedIntent.status === 'succeeded') {
          const message = 'Payment intent does not match the booking snapshot'
          logger.error(`[stripe.checkCheckoutSession] ${message}: intent ${verifiedIntent.id}, expected ${expectedAmountCents} ${financialSnapshot.paymentCurrency}, got ${verifiedIntent.amount_received} ${verifiedIntent.currency}`)
          if (respondMismatch(res, await refundSucceededIntent(stripeAPI, stripePaymentIntentId), message)) {
            return
          }
        }
        res.status(400).send('Payment intent does not match the booking snapshot')
        return
      }

      // R8-01 (D1) — share the reconcile path's refund-state gate with
      // the browser entry point: a dashboard refund while the booking is
      // still an unfinalised Void hold must never finalise into a paid
      // booking (a refunded intent still reports `succeeded`, and its
      // amount_received never changes). A FULL refund answers `not-paid`
      // (no finalise, no new refund); a PARTIAL refund refunds the
      // remainder and answers `refunded`/409. A failed charge read
      // answers 503 (R6-02: never read as "not refunded") — no finalise
      // and no refund on a transient provider blip.
      let refundState: ChargeRefundState
      try {
        refundState = await getChargeRefundState(stripeAPI, verifiedIntent)
      } catch (err) {
        logger.error('[stripe.checkCheckoutSession] Failed to read charge refund state', err)
        res.status(503).send('Payment provider unavailable; support review is required')
        return
      }
      if (refundState === 'full') {
        res.status(409).send('Payment was already refunded; the booking was not confirmed. Support review is required.')
        return
      }
      if (refundState === 'partial') {
        if (respondMismatch(res, await refundSucceededIntent(stripeAPI, stripePaymentIntentId), 'Payment was partially refunded')) {
          return
        }
        res.status(409).send('Payment was partially refunded; the remaining balance refund requires support review.')
        return
      }

      const finalized = await bookingController.finalizePaidCheckoutBooking(booking, 'stripe', stripePaymentIntentId)
      if (!finalized) {
        const existingPaidBooking = await Booking.findOne({ _id: booking._id, paymentIntentId: stripePaymentIntentId })
        // R8-02 — only a paid status is already-finalised (R6-06 rule,
        // mirrored from confirmPaymentIntent's R7-02): a Cancelled or
        // Pending booking falls through to the refund below instead of
        // answering 200 with the money kept.
        if (existingPaidBooking && isPaidStatus(existingPaidBooking.status)) {
          res.sendStatus(200)
          return
        }
        await stripeAPI.refunds.create(
          { payment_intent: stripePaymentIntentId },
          { idempotencyKey: `booking-unavailable-${stripePaymentIntentId}` },
        )
        res.status(409).send('Booking unavailable; the payment was refunded')
        return
      }

      res.sendStatus(200)
      return
    }

    //
    // 3. Delete Booking if the payment didn't succeed
    //
    await booking.deleteOne()
    res.status(400).send(session.payment_status)
  } catch (err) {
    // R8-500: same missing-member contract as checkPayPalOrder —
    // refund the succeeded intent, then 400, never 500-with-money-kept.
    if (err instanceof bookingController.MissingBookingMemberError) {
      logger.error('[stripe.checkCheckoutSession] Booking member missing', err)
      if (stripePaymentIntentId) {
        const stripeAPI = (await import('../payment/stripe.js')).default
        const memberRefund = await refundSucceededIntent(stripeAPI, stripePaymentIntentId, `missing-member-${stripePaymentIntentId}`)
        if (memberRefund === 'failed') {
          res.status(500).send('Booking is missing required details. Payment refund requires support review.')
          return
        }
        res.status(400).send('Booking is missing required details; the payment was refunded')
        return
      }
      res.status(400).send('Booking is missing required details')
      return
    }
    if (err instanceof BookingConflictError) {
      if (!stripePaymentIntentId) {
        logger.error('[stripe.checkCheckoutSession] Paid session has no payment intent', req.params.sessionId)
        res.status(500).send('Booking unavailable. Payment refund requires support review.')
        return
      }
      try {
        const stripeAPI = (await import('../payment/stripe.js')).default
        // R8-20 — an already-refunded charge is a successful refund, not a 500.
        const conflictRefund = await refundSucceededIntent(stripeAPI, stripePaymentIntentId, `booking-conflict-${req.params.sessionId}`)
        if (conflictRefund !== 'refunded') {
          throw new Error('Payment refund failed after booking conflict')
        }
        await Booking.deleteOne({ sessionId: req.params.sessionId, status: bookcarsTypes.BookingStatus.Void })
      } catch (refundError) {
        logger.error('[stripe.checkCheckoutSession] Failed to refund payment after booking conflict', refundError)
        res.status(500).send('Booking unavailable. Payment refund requires support review.')
        return
      }
      res.status(409).send(err.message)
      return
    }
    logger.error(`[stripe.checkCheckoutSession] ${tDefault('ERROR')}`, err)
    // F1 / W3 P-2a + W4 GAP-05: finalisation can throw after the provider
    // payment succeeded (e.g. a ledger OVERPAYMENT). Never return a bare
    // 400 with the money taken: if the booking did finalise despite the
    // throw, report success; otherwise refund the succeeded intent first.
    if (stripePaymentIntentId) {
      try {
        // R8-02 — only a paid status is already-finalised (R6-06 rule).
        const paidBooking = await Booking.findOne({ sessionId: req.params.sessionId, paymentIntentId: stripePaymentIntentId, status: { $in: PAID_STATUSES } })
        if (paidBooking) {
          res.sendStatus(200)
          return
        }
        const stripeAPI = (await import('../payment/stripe.js')).default
        if (respondMismatch(res, await refundSucceededIntent(stripeAPI, stripePaymentIntentId), 'Booking finalisation failed')) {
          return
        }
      } catch (refundError) {
        logger.error('[stripe.checkCheckoutSession] Failed to refund payment after finalisation failure', refundError)
        res.status(500).send('Booking finalisation failed. Payment refund requires support review.')
        return
      }
    }
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Create Payment Intent.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createPaymentIntent = async (_req: Request, res: Response) => {
  res.status(410).send('Payment intents are created from a server-priced booking checkout')
}

/**
 * F2 / W4 GAP-04 — Stripe webhook: finalise (or refund) a paid checkout
 * without the customer's browser. Before this endpoint existed, a
 * customer who closed the tab after paying left money taken, booking
 * `Void`, TTL-deleted, never refunded — finalisation depended entirely
 * on the browser hitting `/checkout-session/:sessionId`.
 *
 * Security: the event is accepted ONLY with a valid Stripe signature
 * (`stripe-signature` header, verified against
 * `BC_STRIPE_WEBHOOK_SECRET` over the RAW request body — app.ts mounts
 * this route with `express.raw` before the global JSON parser, so the
 * handler must see a Buffer in `req.body`). The secret is read
 * per-request via `env.__env__` (live `process.env` read, falling back
 * to the boot-time value) so it is fail-closed when unconfigured and
 * test-injectable without a module re-import. An unconfigured secret
 * answers 503, a bad signature 400 — no event is ever processed
 * unverified. The secret value is never logged.
 *
 * Semantics: a verified event is acknowledged with 200 once its money
 * outcome is settled. `refund-failed` (money taken, refund not
 * completed) answers 500 so Stripe redelivers — reconciliation is
 * idempotent (finalisation requires `status: Void`, refunds reuse
 * stable idempotency keys), so a redelivery cannot finalise or refund
 * twice. Unknown event types are acknowledged and ignored.
 * `payment_intent.succeeded` covers the mobile PaymentSheet flow, which
 * has no Checkout Session; `checkout.session.async_payment_succeeded`
 * is handled like `checkout.session.completed` for redirect/async
 * methods, even though today's checkout is card-only.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const handleStripeWebhook = async (req: Request, res: Response) => {
  if (!env.STRIPE_ENABLED) {
    res.status(503).send('Stripe is not configured')
    return
  }
  // An explicitly empty BC_STRIPE_WEBHOOK_SECRET means unconfigured
  // and must fail closed; only an absent var falls back to the
  // boot-time value. (__env__ treats empty as absent, which would
  // resurrect a boot-time dummy and answer 400 instead of 503.)
  const webhookSecret = 'BC_STRIPE_WEBHOOK_SECRET' in process.env
    ? (process.env.BC_STRIPE_WEBHOOK_SECRET || '')
    : env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    logger.error('[stripe.webhook] STRIPE_WEBHOOK_SECRET is not configured; rejecting webhook event')
    res.status(503).send('Stripe webhook is not configured')
    return
  }
  const signature = req.headers['stripe-signature']
  if (typeof signature !== 'string' || !Buffer.isBuffer(req.body)) {
    res.status(400).send('Invalid webhook request')
    return
  }
  let event: Stripe.Event
  try {
    const stripeAPI = (await import('../payment/stripe.js')).default
    event = stripeAPI.webhooks.constructEvent(req.body, signature, webhookSecret)
  } catch (err) {
    logger.error('[stripe.webhook] Signature verification failed', err)
    res.status(400).send('Invalid webhook signature')
    return
  }
  // R13-ROB-09 - claim the event id before dispatch: the UNIQUE index
  // on ProcessedWebhookEvent.eventId makes a concurrent duplicate
  // delivery fail the claim, and it is acked 200 without re-running
  // the money effects. A dedupe-layer failure claims successfully
  // (fail-open, logged) - the state guards below still protect.
  const claimed = await claimProcessedWebhookEvent(event.id, event.type)
  if (!claimed) {
    logger.info(`[stripe.webhook] Duplicate delivery of event ${event.id} (${event.type}); already being processed`)
    res.sendStatus(200)
    return
  }
  let refundFailed = false
  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object as Stripe.Checkout.Session
      const result = await reconcileStripeSession(session)
      logger.info(`[stripe.webhook] ${event.type} ${session.id} -> ${result.outcome}${result.bookingId ? ` (booking ${result.bookingId})` : ''}${result.detail ? `: ${result.detail}` : ''}`)
      if (result.outcome === 'refund-failed') {
        refundFailed = true
      }
    } else if (event.type === 'payment_intent.succeeded') {
      const intent = event.data.object as Stripe.PaymentIntent
      const result = await reconcileStripeIntent(intent)
      logger.info(`[stripe.webhook] payment_intent.succeeded ${intent.id} -> ${result.outcome}${result.bookingId ? ` (booking ${result.bookingId})` : ''}${result.detail ? `: ${result.detail}` : ''}`)
      if (result.outcome === 'refund-failed') {
        refundFailed = true
      }
    } else if (event.type === 'charge.dispute.created') {
      // R13-PAY-03 — a chargeback claws the money back at Stripe;
      // flag the booking, reopen the receivable, block handover.
      const dispute = event.data.object as Stripe.Dispute
      await handleDisputeCreated(dispute)
      logger.info(`[stripe.webhook] charge.dispute.created ${dispute.id} handled`)
    } else if (event.type === 'charge.dispute.closed') {
      // R13-PAY-03 — lost: reverse the ledger leg once; won: clear
      // the flag and refresh back to Paid. Staff are notified either way.
      const dispute = event.data.object as Stripe.Dispute
      await handleDisputeClosed(dispute)
      logger.info(`[stripe.webhook] charge.dispute.closed ${dispute.id} (${dispute.status}) handled`)
    } else if (event.type === 'charge.refunded') {
      // R13-PAY-03 — a provider-side refund notice: reverse the leg
      // if it is still Posted; already-reversed legs ack idempotently.
      const charge = event.data.object as Stripe.Charge
      await handleChargeRefunded(charge)
      logger.info(`[stripe.webhook] charge.refunded ${charge.id} handled`)
    } else {
      logger.info(`[stripe.webhook] Ignoring event ${event.type}`)
    }
  } catch (err) {
    // Reconciliation itself failed (database / provider unavailable).
    // Answer 500 so Stripe redelivers; the reconcile is idempotent, so
    // a redelivery cannot finalise or refund twice.
    logger.error(`[stripe.webhook] Failed to reconcile event ${event.type} ${event.id}`, err)
    // R13-ROB-09 - release the dedupe claim so the redelivery can
    // claim the event again instead of being acked as a duplicate.
    await releaseProcessedWebhookEvent(event.id)
    res.status(500).send('Webhook reconciliation failed; Stripe will retry')
    return
  }
  if (refundFailed) {
    // R13-ROB-09 - same release: Stripe redelivers, and the refund
    // needs a second attempt once staff have reviewed it.
    await releaseProcessedWebhookEvent(event.id)
    res.status(500).send('Payment refund requires support review; Stripe will retry')
    return
  }
  res.sendStatus(200)
}
