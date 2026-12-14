import mongoose from 'mongoose'
import Stripe from 'stripe'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import * as bookingController from '../controllers/bookingController'
import { BookingConflictError } from './bookingReservationHelper'
import * as logger from './logger'
import { currencyExponent, formatProviderAmount, toMinorUnits } from './paymentAmount'
import {
  getChargeRefundState,
  getIntentRefundState,
  getPayPalCaptureRefundState,
  isAlreadyRefundedError,
  isPaidStatus,
  PAID_STATUSES,
  refundCompletedCapture,
  refundSucceededIntent,
} from './providerRefundState'
import type { ChargeRefundState, PayPalOrderLike, PayPalRefundState } from './providerRefundState'

// R8-01 — the refund-state helpers moved to providerRefundState
// (shared with the browser/mobile entry points, which cannot import
// this module — it imports bookingController). Re-exported so
// existing import sites keep working.
export { refundCompletedCapture, refundSucceededIntent } from './providerRefundState'

/**
 * F2 / W4 GAP-04 — provider reconciliation shared by the Stripe webhook
 * and the checkout sweeper (and the refund helpers reused by the browser
 * return paths in stripeController / paypalController).
 *
 * The browser return paths (checkCheckoutSession, checkPayPalOrder,
 * confirmPaymentIntent) are the only finalisation routes F1 verified.
 * They cannot run when the customer never returns, so this module holds
 * the same verify → finalise → refund sequence in a form the webhook
 * (event-driven) and the sweeper (timer-driven) can both call without a
 * browser. The F1 rules are preserved exactly:
 *
 * - provider refund first, before any manual-review answer, whenever the
 *   provider already took the money (F1 / W4 GAP-05 pattern);
 * - finalisation goes through bookingController.finalizePaidCheckoutBooking
 *   (same attribution rules, same ledger posting, same idempotency keys);
 * - a booking that already finalised (browser beat the webhook, or a
 *   redelivered event) is `already-finalized`, never finalised twice;
 *   R6-06 — only a PAID status counts: a booking staff moved to
 *   Cancelled or Pending is not finalised, it falls through to the
 *   refund path (a Reserved booking never finalised through any
 *   provider path either — see isPaidStatus).
 * - a refunded payment is never refunded twice: every refund below
 *   first checks the already-refunded state (R6-10) and treats an
 *   already-refunded error from Stripe as `refunded`, never `failed`.
 *   R7-01 Option A — a PARTIAL refund is not a full one: the remainder
 *   still with the provider is refunded (never silently `not-paid`),
 *   and only a FULL refund keeps the `not-paid` answer. Once the
 *   remainder is refunded the payment reads fully refunded, so a
 *   re-sweep answers `not-paid` and never re-issues the refund.
 *   The per-situation keys (`orphan-session-`, `orphan-booking-`,
 *   `booking-unavailable-`, `refund-<id>-mismatch`) are deliberately
 *   NOT converged to one key per intent: the browser return paths
 *   (stripeController, bookingController.confirmPaymentIntent) refund
 *   under those same keys, so a shared key is what makes a provider
 *   replay return the original refund instead of a second attempt —
 *   converging the reconcile keys would desync them from the browser
 *   paths. The check + error handling give the same guarantees the
 *   converged key was meant to give (no second refund, no 500, no
 *   refund-failed for money already returned).
 * - reconciliation NEVER deletes a booking. The browser paths delete an
 *   unpaid temp booking; a background job must not race the customer's
 *   in-flight return. TTL expiry owns cleanup.
 *
 * Idempotency by PaymentIntent id: Stripe may redeliver an event and the
 * sweeper runs repeatedly by design. Both are safe because finalisation
 * requires `status: Void` (saveBookingWithAvailability's expected-status
 * guard) and every ledger posting / refund carries a stable idempotency
 * key. R13-ROB-09 - a processed-event-id table IS now kept as well
 * (ProcessedWebhookEvent, claimed in stripeController before dispatch):
 * it closes the residual race where two deliveries of the same event
 * run concurrently before either finalises. The booking state + the
 * provider idempotency keys remain the primary exactly-once guards;
 * the table is the concurrent-duplicate guard on top.
 */

/**
 * Outcome of one reconciliation attempt. `finalized` /
 * `already-finalized` / `refunded` are terminal successes; `not-paid`
 * means the provider shows no completed payment (nothing to do — the
 * booking is left for TTL cleanup); `no-booking` means no booking could
 * be found and no refundable provider payment exists; `refund-failed`
 * means money was taken but the refund could not be completed — staff
 * manual review is required.
 */
export type CheckoutReconcileOutcome =
  | 'finalized'
  | 'already-finalized'
  | 'refunded'
  | 'held'
  | 'not-paid'
  | 'no-booking'
  | 'refund-failed'

export interface CheckoutReconcileResult {
  outcome: CheckoutReconcileOutcome
  bookingId?: string
  detail?: string
}

/**
 * F1 fix-up round 2 — Mongoose hydrates a missing financialSnapshot as
 * `{}` (truthy), so `!financialSnapshot` is dead at runtime. Treat a
 * snapshot without a numeric rental total as missing (same guard as
 * bookingController.update()).
 */
const hasRealSnapshot = (booking: { financialSnapshot?: { rentalTotal?: unknown } }) =>
  !!booking.financialSnapshot && typeof booking.financialSnapshot.rentalTotal === 'number'

/**
 * R7-01 Option A — resolve a detected refund state to the outcome the
 * caller returns, or `null` when there is no refund at all (the caller
 * continues its existing path). A partial refund refunds its remainder
 * (`refunds.create` with no amount refunds the remaining balance);
 * a failed remainder refund is `refund-failed`, so the sweeper stamps
 * the hold, extends `expireAt` to the review window, and notifies —
 * the remainder is never silently `not-paid`. A full refund stays
 * `not-paid`: the money is already back.
 */
const partialRefundOutcome = async (
  stripeAPI: Stripe,
  paymentIntentId: string,
  bookingId: string,
  state: ChargeRefundState,
): Promise<CheckoutReconcileResult | null> => {
  if (state === 'none') {
    return null
  }
  if (state === 'full') {
    return { outcome: 'not-paid', bookingId, detail: 'Payment intent was already refunded; support review is required' }
  }
  const remainder = await refundSucceededIntent(stripeAPI, paymentIntentId)
  if (remainder === 'refunded') {
    return { outcome: 'refunded', bookingId, detail: 'Payment was partially refunded; the remaining balance was refunded' }
  }
  if (remainder === 'failed') {
    return { outcome: 'refund-failed', bookingId, detail: 'Payment was partially refunded; the remaining balance refund requires support review' }
  }
  return { outcome: 'not-paid', bookingId, detail: 'Payment was partially refunded but the payment intent did not succeed; support review is required' }
}

const intentIdOf = (session: Stripe.Checkout.Session): string | undefined => {
  const intent = session.payment_intent
  return typeof intent === 'string' ? intent : intent?.id
}

/**
 * Finalise a verified booking, or refund the provider payment when the
 * booking cannot be finalised. `refund` is the caller-supplied refund
 * attempt (already bound to the right provider reference and idempotency
 * key). A `false` from finalisation re-checks for an already-paid
 * booking first (another path finalised it meanwhile) before refunding.
 */
type FinalizeBooking = Parameters<typeof bookingController.finalizePaidCheckoutBooking>[0]

const finalizeOrRefund = async (
  booking: FinalizeBooking,
  provider: 'stripe' | 'paypal',
  reference: string,
  refund: () => Promise<'refunded' | 'not-paid' | 'failed' | 'no-capture'>,
): Promise<CheckoutReconcileResult> => {
  const bookingId = booking._id.toString()
  let finalized = false
  try {
    // Reconciliation (webhook / sweeper) only ever sees expired Void
    // bookings: a late webhook delivery or a sweeper tick runs after
    // `expireAt` passed. Without allowExpired the live-booking guard
    // in finalizePaidCheckoutBooking refuses every one of them, so a
    // paid-and-verified booking is refunded instead of finalised.
    // Car-availability conflicts are still enforced inside the save.
    finalized = await bookingController.finalizePaidCheckoutBooking(
      booking,
      provider,
      reference,
      { allowExpired: true },
    )
  } catch (err) {
    // Finalisation can throw after the provider payment succeeded (e.g. a
    // ledger OVERPAYMENT on an inconsistent snapshot). Never keep the
    // money: fall through to the refund below.
    // GH-32 — a confirm conflict (car no longer available / maintenance
    // blocks the flip) is NOT a payment problem: refunding would throw
    // away a paid booking the manager can still confirm via the F-02
    // retry endpoint once the blocker clears. Hold it for manual review;
    // the next tick retries finalisation, it does not refund.
    if (err instanceof BookingConflictError) {
      logger.error(`[checkoutReconciliation] Finalisation blocked by availability conflict for booking ${bookingId}; holding for manual review, NOT refunding`, err)
      return { outcome: 'held', bookingId, detail: 'Booking could not be finalised: the car is no longer available for the dates. Resolve the conflict and retry the payment confirmation.' }
    }
    logger.error(`[checkoutReconciliation] Finalisation failed for booking ${bookingId}`, err)
  }
  if (finalized) {
    return { outcome: 'finalized', bookingId }
  }
  // R6-06 — the re-check after a failed finalise is the same
  // already-finalised rule as the early-returns below: only a paid
  // status qualifies. Any other non-Void status (Cancelled, Pending,
  // Reserved) falls through to the refund.
  const paidBooking = await Booking.findOne({
    _id: booking._id,
    ...(provider === 'stripe' ? { paymentIntentId: reference } : { paypalOrderId: reference }),
    status: { $in: PAID_STATUSES },
  })
  if (paidBooking) {
    return { outcome: 'already-finalized', bookingId }
  }
  const refunded = await refund()
  if (refunded === 'refunded') {
    return { outcome: 'refunded', bookingId, detail: 'Booking could not be finalised; the payment was refunded' }
  }
  if (refunded === 'failed') {
    return { outcome: 'refund-failed', bookingId, detail: 'Booking could not be finalised and the payment refund requires support review' }
  }
  return { outcome: 'not-paid', bookingId, detail: 'Booking could not be finalised and no completed provider payment was found to refund' }
}

/**
 * Reconcile one Stripe Checkout Session (webhook
 * `checkout.session.completed` / `checkout.session.async_payment_succeeded`,
 * or the sweeper's session lookup). Mirrors checkCheckoutSession's
 * verification branches; the answers differ because there is no browser
 * to answer to — every terminal outcome is reported, never thrown, so the
 * caller can acknowledge the event and let Stripe stop retrying.
 *
 * @param {Stripe.Checkout.Session} session
 * @returns {Promise<CheckoutReconcileResult>}
 */
export const reconcileStripeSession = async (
  session: Stripe.Checkout.Session,
): Promise<CheckoutReconcileResult> => {
  const stripeAPI = (await import('../payment/stripe.js')).default
  const booking = await Booking.findOne({ sessionId: session.id })
  if (!booking) {
    // Orphan branch — mirrors checkCheckoutSession: a paid session whose
    // booking is gone (TTL-deleted) is refunded when the intent is
    // succeeded and its metadata names this booking.
    const bookingId = session.metadata?.bookingId
    const paymentIntent = intentIdOf(session)
    if (session.payment_status === 'paid' && mongoose.isValidObjectId(bookingId) && paymentIntent) {
      const intent = await stripeAPI.paymentIntents.retrieve(paymentIntent)
      if (intent.status === 'succeeded' && intent.metadata.bookingId === bookingId) {
        // R6-10 — a redelivered webhook after a mismatch refund
        // reaches this branch once the booking TTL-deleted: the
        // charge is already refunded, so report it instead of
        // issuing (and failing) a second refund. A throwing charge
        // read propagates (R6-02): the webhook 500s for redelivery
        // and the sweeper defuses as provider-error.
        // R7-01 — only a FULL refund short-circuits here: a partial
        // refund falls through to the create below, which refunds
        // the remainder (no amount = remaining balance).
        if ((await getChargeRefundState(stripeAPI, intent)) === 'full') {
          logger.info(`[checkoutReconciliation] Orphan paid session ${session.id} already refunded (booking ${bookingId} not found)`)
          return { outcome: 'refunded', bookingId, detail: 'Booking expired; the payment was already refunded' }
        }
        try {
          await stripeAPI.refunds.create(
            { payment_intent: intent.id },
            { idempotencyKey: `orphan-session-${intent.id}` },
          )
        } catch (err) {
          // R6-10 — a dashboard refund landing between the check
          // and the create raises already-refunded: same answer.
          if (isAlreadyRefundedError(err)) {
            logger.info(`[checkoutReconciliation] Orphan paid session ${session.id} already refunded (booking ${bookingId} not found)`)
            return { outcome: 'refunded', bookingId, detail: 'Booking expired; the payment was already refunded' }
          }
          throw err
        }
        logger.info(`[checkoutReconciliation] Orphan paid session ${session.id} refunded (booking ${bookingId} not found)`)
        return { outcome: 'refunded', bookingId, detail: 'Booking expired; the payment was refunded' }
      }
    }
    return { outcome: 'no-booking', detail: `No booking found for session ${session.id}` }
  }

  const bookingId = booking._id.toString()
  // R6-06 — only a paid status is already-finalised (see isPaidStatus).
  if (isPaidStatus(booking.status)) {
    return { outcome: 'already-finalized', bookingId }
  }
  if (session.payment_status !== 'paid') {
    return { outcome: 'not-paid', bookingId, detail: `Session ${session.id} is ${session.payment_status}` }
  }

  const financialSnapshot = booking.financialSnapshot
  if (!hasRealSnapshot(booking) || session.metadata?.bookingId !== bookingId) {
    // F1 / W4 GAP-05: a paid session whose snapshot is missing or whose
    // metadata disagrees took the money — refund the succeeded intent
    // before answering, as the browser path does.
    const mismatchIntentId = intentIdOf(session)
    if (mismatchIntentId) {
      // R5-01 fix-forward - an already-refunded intent still verifies
      // as succeeded; its charge says otherwise. A fully-refunded
      // intent returns not-paid (never refund it twice); a partially-
      // refunded one refunds its remainder (R7-01).
      const partialOutcome = await partialRefundOutcome(stripeAPI, mismatchIntentId, bookingId, await getIntentRefundState(stripeAPI, mismatchIntentId))
      if (partialOutcome) {
        return partialOutcome
      }
      const refunded = await refundSucceededIntent(stripeAPI, mismatchIntentId)
      if (refunded === 'refunded') {
        return { outcome: 'refunded', bookingId, detail: 'Payment requires manual review because the booking snapshot is missing or mismatched; the payment was refunded' }
      }
      if (refunded === 'failed') {
        return { outcome: 'refund-failed', bookingId, detail: 'Payment requires manual review because the booking snapshot is missing or mismatched; the payment refund requires support review' }
      }
      return { outcome: 'refund-failed', bookingId, detail: 'Paid session payment intent did not succeed although the session is paid; support review is required' }
    }
    return { outcome: 'refund-failed', bookingId, detail: 'Paid session has no payment intent to refund; support review is required' }
  }

  const expectedAmountCents = toMinorUnits(financialSnapshot!.amountDueNowInPaymentCurrency, financialSnapshot!.paymentCurrency)
  if (session.currency?.toLowerCase() !== financialSnapshot!.paymentCurrency.toLowerCase()
    || session.amount_total !== expectedAmountCents) {
    const mismatchIntentId = intentIdOf(session)
    if (mismatchIntentId) {
      // R5-01 fix-forward - an already-refunded intent still verifies
      // as succeeded; its charge says otherwise. A fully-refunded
      // intent returns not-paid (never refund it twice); a partially-
      // refunded one refunds its remainder (R7-01).
      const partialOutcome = await partialRefundOutcome(stripeAPI, mismatchIntentId, bookingId, await getIntentRefundState(stripeAPI, mismatchIntentId))
      if (partialOutcome) {
        return partialOutcome
      }
      const refunded = await refundSucceededIntent(stripeAPI, mismatchIntentId)
      if (refunded === 'refunded') {
        return { outcome: 'refunded', bookingId, detail: 'Payment currency or amount mismatch; the payment was refunded' }
      }
      if (refunded === 'failed') {
        return { outcome: 'refund-failed', bookingId, detail: 'Payment currency or amount mismatch; the payment refund requires support review' }
      }
      return { outcome: 'refund-failed', bookingId, detail: 'Paid session payment intent did not succeed although the session is paid; support review is required' }
    }
    return { outcome: 'refund-failed', bookingId, detail: 'Paid session has no payment intent to refund; support review is required' }
  }

  const stripePaymentIntentId = intentIdOf(session)
  if (!stripePaymentIntentId) {
    return { outcome: 'refund-failed', bookingId, detail: 'Paid session has no payment intent; support review is required' }
  }
  const verifiedIntent = await stripeAPI.paymentIntents.retrieve(stripePaymentIntentId)
  if (verifiedIntent.status !== 'succeeded'
    || verifiedIntent.metadata.bookingId !== bookingId
    || verifiedIntent.currency.toUpperCase() !== financialSnapshot!.paymentCurrency.toUpperCase()
    || verifiedIntent.amount_received !== expectedAmountCents) {
    if (verifiedIntent.status === 'succeeded') {
      // R5-01 fix-forward - an already-refunded intent still verifies
      // as succeeded; its charge says otherwise. A fully-refunded
      // intent returns not-paid (never refund it twice); a partially-
      // refunded one refunds its remainder (R7-01).
      const partialOutcome = await partialRefundOutcome(stripeAPI, stripePaymentIntentId, bookingId, await getChargeRefundState(stripeAPI, verifiedIntent))
      if (partialOutcome) {
        return partialOutcome
      }
      const refunded = await refundSucceededIntent(stripeAPI, stripePaymentIntentId)
      if (refunded === 'refunded') {
        return { outcome: 'refunded', bookingId, detail: 'Payment intent does not match the booking snapshot; the payment was refunded' }
      }
      if (refunded === 'failed') {
        return { outcome: 'refund-failed', bookingId, detail: 'Payment intent does not match the booking snapshot; the payment refund requires support review' }
      }
    }
    return { outcome: 'not-paid', bookingId, detail: 'Payment intent did not succeed' }
  }

  // R5-01 - an already-refunded intent still verifies as succeeded;
  // its charge says otherwise. Never finalise refunded money.
  // R7-01 - a partial refund refunds its remainder here too (the final
  // gate is the R7-01 trigger: a dashboard partial refund on a
  // still-unfinalised Void hold); a full refund stays not-paid.
  const finalGateOutcome = await partialRefundOutcome(stripeAPI, stripePaymentIntentId, bookingId, await getChargeRefundState(stripeAPI, verifiedIntent))
  if (finalGateOutcome) {
    return finalGateOutcome
  }

  return finalizeOrRefund(booking, 'stripe', stripePaymentIntentId, async () => {
    const refunded = await refundSucceededIntent(stripeAPI, stripePaymentIntentId, `booking-unavailable-${stripePaymentIntentId}`)
    return refunded
  })
}

/**
 * Reconcile one succeeded Stripe PaymentIntent (webhook
 * `payment_intent.succeeded`, or the sweeper's intent lookup). This is
 * the PaymentSheet path: the booking carries `paymentIntentId` and a
 * random (non-Stripe) `sessionId`, so there is no Checkout Session to
 * reconcile. An embedded-checkout intent also arrives here; its booking
 * has no `paymentIntentId` yet, so the link is the intent metadata
 * (an unset `paymentIntentId` is linkable, a set-but-different one is
 * not — the mobile not-linked branch in confirmPaymentIntent always has
 * a set id, so that rule is unchanged there).
 *
 * @param {Stripe.PaymentIntent} intent
 * @returns {Promise<CheckoutReconcileResult>}
 */
export const reconcileStripeIntent = async (
  intent: Stripe.PaymentIntent,
): Promise<CheckoutReconcileResult> => {
  const stripeAPI = (await import('../payment/stripe.js')).default
  const metadataBookingId = intent.metadata?.bookingId
  let booking = await Booking.findOne({ paymentIntentId: intent.id })
  if (!booking) {
    // R15-B1 — a pay-balance intent is stored on the booking under
    // payBalancePaymentIntentId, never paymentIntentId.
    booking = await Booking.findOne({ payBalancePaymentIntentId: intent.id })
  }
  if (!booking && mongoose.isValidObjectId(metadataBookingId)) {
    booking = await Booking.findById(metadataBookingId)
  }
  if (!booking) {
    if (intent.status === 'succeeded' && metadataBookingId) {
      // R6-10 — same already-refunded check as the orphan-session
      // branch above (see the comment there): a redelivered event
      // after a mismatch refund must not 500 on a second refund.
      // R7-01 — only a FULL refund short-circuits here: a partial
      // refund falls through to the create below, which refunds
      // the remainder (no amount = remaining balance).
      if ((await getChargeRefundState(stripeAPI, intent)) === 'full') {
        logger.info(`[checkoutReconciliation] Orphan succeeded intent ${intent.id} already refunded (booking ${metadataBookingId} not found)`)
        return { outcome: 'refunded', bookingId: metadataBookingId, detail: 'Booking expired; the payment was already refunded' }
      }
      try {
        await stripeAPI.refunds.create(
          { payment_intent: intent.id },
          { idempotencyKey: `orphan-booking-${intent.id}` },
        )
      } catch (err) {
        if (isAlreadyRefundedError(err)) {
          logger.info(`[checkoutReconciliation] Orphan succeeded intent ${intent.id} already refunded (booking ${metadataBookingId} not found)`)
          return { outcome: 'refunded', bookingId: metadataBookingId, detail: 'Booking expired; the payment was already refunded' }
        }
        throw err
      }
      logger.info(`[checkoutReconciliation] Orphan succeeded intent ${intent.id} refunded (booking ${metadataBookingId} not found)`)
      return { outcome: 'refunded', bookingId: metadataBookingId, detail: 'Booking expired; the payment was refunded' }
    }
    return { outcome: 'no-booking', detail: `No booking found for payment intent ${intent.id}` }
  }

  const bookingId = booking._id.toString()
  // R15-B1 — a pay-balance intent (metadata kind, or the booking's
  // stored pay-balance intent) is NOT a checkout intent: it posts
  // through the shared pay-balance settlement, never the checkout
  // finalise/refund path (which compared it to the snapshot
  // amountDueNow and refunded it as a mismatch). This runs before
  // the paid-status early return: a balance settled at the counter
  // meanwhile reads Paid, and the succeeded intent must still be
  // refunded by the settlement, not silently kept.
  if (intent.metadata?.kind === 'pay-balance' || booking.payBalancePaymentIntentId === intent.id) {
    if (intent.status !== 'succeeded') {
      return { outcome: 'not-paid', bookingId, detail: `Payment intent ${intent.id} is ${intent.status}` }
    }
    const settled = await bookingController.reconcilePayBalanceIntent(bookingId, intent.id)
    if (settled.kind === 'posted') {
      return { outcome: 'finalized', bookingId, detail: 'Pay-balance payment posted by reconciliation' }
    }
    if (settled.kind === 'already-posted') {
      return { outcome: 'already-finalized', bookingId }
    }
    if (settled.kind === 'held') {
      return { outcome: 'held', bookingId, detail: settled.message }
    }
    if (settled.kind === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: settled.message }
    }
    if (settled.kind === 'refund-failed') {
      return { outcome: 'refund-failed', bookingId, detail: settled.message }
    }
    return { outcome: 'not-paid', bookingId, detail: settled.message }
  }
  // R6-06 — only a paid status is already-finalised (see isPaidStatus).
  if (isPaidStatus(booking.status)) {
    return { outcome: 'already-finalized', bookingId }
  }
  if (intent.status !== 'succeeded') {
    return { outcome: 'not-paid', bookingId, detail: `Payment intent ${intent.id} is ${intent.status}` }
  }

  const financialSnapshot = booking.financialSnapshot
  const intentLinked = !booking.paymentIntentId || booking.paymentIntentId === intent.id
  if (!hasRealSnapshot(booking) || intent.metadata?.bookingId !== bookingId || !intentLinked) {
    // R5-01 fix-forward - an already-refunded intent still verifies
    // as succeeded; its charge says otherwise. A fully-refunded
    // intent returns not-paid (never refund it twice); a partially-
    // refunded one refunds its remainder (R7-01).
    const partialOutcome = await partialRefundOutcome(stripeAPI, intent.id, bookingId, await getChargeRefundState(stripeAPI, intent))
    if (partialOutcome) {
      return partialOutcome
    }
    const refunded = await refundSucceededIntent(stripeAPI, intent.id)
    if (refunded === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: 'Payment intent is not linked to this booking; the payment was refunded' }
    }
    if (refunded === 'failed') {
      return { outcome: 'refund-failed', bookingId, detail: 'Payment intent is not linked to this booking; the payment refund requires support review' }
    }
    return { outcome: 'not-paid', bookingId, detail: 'Payment intent is not linked to this booking and did not succeed' }
  }

  const expectedAmountCents = toMinorUnits(financialSnapshot!.amountDueNowInPaymentCurrency, financialSnapshot!.paymentCurrency)
  if (intent.currency.toUpperCase() !== financialSnapshot!.paymentCurrency.toUpperCase()
    || intent.amount_received !== expectedAmountCents) {
    // R5-01 fix-forward - an already-refunded intent still verifies
    // as succeeded; its charge says otherwise. A fully-refunded
    // intent returns not-paid (never refund it twice); a partially-
    // refunded one refunds its remainder (R7-01).
    const partialOutcome = await partialRefundOutcome(stripeAPI, intent.id, bookingId, await getChargeRefundState(stripeAPI, intent))
    if (partialOutcome) {
      return partialOutcome
    }
    const refunded = await refundSucceededIntent(stripeAPI, intent.id)
    if (refunded === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: 'Payment intent does not match the booking snapshot; the payment was refunded' }
    }
    if (refunded === 'failed') {
      return { outcome: 'refund-failed', bookingId, detail: 'Payment intent does not match the booking snapshot; the payment refund requires support review' }
    }
    return { outcome: 'not-paid', bookingId, detail: 'Payment intent did not succeed' }
  }

  // R5-01 - an already-refunded intent still verifies as succeeded;
  // its charge says otherwise. Never finalise refunded money.
  // R7-01 - a partial refund refunds its remainder here too (the final
  // gate is the R7-01 trigger: a dashboard partial refund on a
  // still-unfinalised Void hold); a full refund stays not-paid.
  const finalGateOutcome = await partialRefundOutcome(stripeAPI, intent.id, bookingId, await getChargeRefundState(stripeAPI, intent))
  if (finalGateOutcome) {
    return finalGateOutcome
  }

  return finalizeOrRefund(booking, 'stripe', intent.id, async () => {
    const refunded = await refundSucceededIntent(stripeAPI, intent.id, `booking-unavailable-${intent.id}`)
    return refunded
  })
}

/**
 * R7-01 Option A — resolve a detected PayPal refund state to the
 * outcome the caller returns, or `null` when there is no refund at all
 * (the caller continues its existing path). A partial refund refunds
 * its remainder via `refundCompletedCapture` (which finds
 * PARTIALLY_REFUNDED captures too); a failed remainder refund is
 * `refund-failed`, so the sweeper stamps the hold, extends `expireAt`
 * to the review window, and notifies. A full refund stays `not-paid`.
 */
const partialPayPalRefundOutcome = async (
  paypal: { refundCapture: (captureId: string, requestId: string) => Promise<unknown> },
  order: PayPalOrderLike,
  bookingId: string,
  state: PayPalRefundState,
): Promise<CheckoutReconcileResult | null> => {
  if (state === 'none') {
    return null
  }
  if (state === 'full') {
    return { outcome: 'not-paid', bookingId, detail: 'PayPal capture was refunded (partially or fully); support review is required' }
  }
  const remainder = await refundCompletedCapture(paypal, order)
  if (remainder === 'refunded') {
    return { outcome: 'refunded', bookingId, detail: 'PayPal capture was partially refunded; the remaining balance was refunded' }
  }
  if (remainder === 'failed') {
    return { outcome: 'refund-failed', bookingId, detail: 'PayPal capture was partially refunded; the remaining balance refund requires support review' }
  }
  return { outcome: 'not-paid', bookingId, detail: 'PayPal capture was partially refunded but no refundable capture was found; support review is required' }
}

/**
 * Reconcile one PayPal order (the sweeper's order lookup; there is no
 * PayPal webhook — PayPal orders are reconciled by polling order status
 * through the existing server-side `getOrder`, which is the equivalent
 * check the browser path already performs). Mirrors
 * checkPayPalOrder's verification branches.
 *
 * @param {object} order PayPal order as returned by `getOrder`
 * @returns {Promise<CheckoutReconcileResult>}
 */
export const reconcilePayPalOrder = async (
  order: {
    id?: string
    status?: string
    purchase_units?: Array<{
      invoice_id?: string
      amount?: { currency_code?: string, value?: string }
      payments?: {
        captures?: Array<{ id?: string, status?: string, amount?: { currency_code?: string, value?: string } }>
        refunds?: Array<{ id?: string, status?: string, amount?: { currency_code?: string, value?: string } }>
      }
    }>
  },
): Promise<CheckoutReconcileResult> => {
  const paypal = await import('../payment/paypal.js')
  const purchaseUnit = order.purchase_units?.[0]
  const invoiceId = purchaseUnit?.invoice_id
  let booking = mongoose.isValidObjectId(invoiceId) ? await Booking.findById(invoiceId) : null
  if (!booking && order.id) {
    booking = await Booking.findOne({ paypalOrderId: order.id })
  }
  if (!booking) {
    // Orphan branch — mirrors checkPayPalOrder: a COMPLETED order whose
    // booking is gone is refunded when the invoice names a booking id
    // (that booking no longer exists — this branch only runs after the
    // lookup above found nothing).
    const orphanCapture = purchaseUnit?.payments?.captures?.[0]
    if (mongoose.isValidObjectId(invoiceId)
      && order?.id
      && order.status === 'COMPLETED'
      && (orphanCapture?.status === 'COMPLETED' || orphanCapture?.status === 'PARTIALLY_REFUNDED')
      && orphanCapture.id) {
      // R7-09 — mirror the Stripe orphan branches (R6-10): a
      // redelivered event after a mismatch refund must report
      // `refunded`, not throw. A FULL refund short-circuits (nothing
      // left to return); a PARTIAL refund falls through to the call
      // below, which refunds the remainder (R7-01).
      if (getPayPalCaptureRefundState(purchaseUnit?.payments) === 'full') {
        logger.info(`[checkoutReconciliation] Orphan completed PayPal order ${order.id} already refunded (booking ${invoiceId} not found)`)
        return { outcome: 'refunded', bookingId: invoiceId, detail: 'Booking expired; the payment was already refunded' }
      }
      try {
        await paypal.refundCapture(orphanCapture.id, `bc-orphan-${orphanCapture.id}`)
      } catch (err) {
        // R7-09 — a dashboard refund landing between the check and
        // the call raises already-refunded: same answer, no throw
        // (no provider-error stamp, no +7d extension downstream).
        if (isAlreadyRefundedError(err)) {
          logger.info(`[checkoutReconciliation] Orphan completed PayPal order ${order.id} already refunded (booking ${invoiceId} not found)`)
          return { outcome: 'refunded', bookingId: invoiceId, detail: 'Booking expired; the payment was already refunded' }
        }
        throw err
      }
      logger.info(`[checkoutReconciliation] Orphan completed PayPal order ${order.id} refunded (booking ${invoiceId} not found)`)
      return { outcome: 'refunded', bookingId: invoiceId, detail: 'Booking expired; the payment was refunded' }
    }
    return { outcome: 'no-booking', detail: `No booking found for PayPal order ${order.id}` }
  }

  const bookingId = booking._id.toString()
  // R6-06 — only a paid status is already-finalised (see isPaidStatus).
  if (isPaidStatus(booking.status)) {
    return { outcome: 'already-finalized', bookingId }
  }
  if (order.status !== 'COMPLETED') {
    return { outcome: 'not-paid', bookingId, detail: `PayPal order ${order.id} is ${order.status}` }
  }

  const snapshot = booking.financialSnapshot
  if (!hasRealSnapshot(booking) || booking.paypalOrderId !== order.id) {
    const refunded = await refundCompletedCapture(paypal, order)
    if (refunded === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: 'Payment order is not linked to this booking; the payment was refunded' }
    }
    if (refunded === 'failed') {
      return { outcome: 'refund-failed', bookingId, detail: 'Payment order is not linked to this booking; the payment refund requires support review' }
    }
    return { outcome: 'not-paid', bookingId, detail: 'Payment order is not linked to this booking and has no completed capture' }
  }

  const paidAmount = Number(Number.parseFloat(purchaseUnit?.amount?.value || '0').toFixed(currencyExponent(snapshot!.paymentCurrency)))
  const paidCurrency = purchaseUnit?.amount?.currency_code
  const capture = purchaseUnit?.payments?.captures?.[0]
  const expectedPrice = Number.parseFloat(formatProviderAmount(snapshot!.amountDueNowInPaymentCurrency, snapshot!.paymentCurrency))
  if (invoiceId !== bookingId
    || !paidCurrency || paidCurrency.toUpperCase() !== snapshot!.paymentCurrency.toUpperCase()
    || paidAmount !== expectedPrice) {
    const refunded = await refundCompletedCapture(paypal, order)
    if (refunded === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: 'PayPal invoice, currency or amount mismatch; the payment was refunded' }
    }
    if (refunded === 'failed') {
      return { outcome: 'refund-failed', bookingId, detail: 'PayPal invoice, currency or amount mismatch; the payment refund requires support review' }
    }
    return { outcome: 'not-paid', bookingId, detail: 'PayPal order has no completed capture to refund' }
  }

  if (!capture?.id) {
    return { outcome: 'refund-failed', bookingId, detail: 'Completed PayPal order has no verified capture; support review is required' }
  }
  // (The browser path also checks `order.id !== orderId` against the URL
  // param; reconcile has no separate param — the order object itself is
  // the authority — so only the capture status is checked here.)
  if (capture.status !== 'COMPLETED') {
    // R6-01 - a refunded capture is not a verification failure to
    // refund: the money is already (partly) back. A fully-refunded
    // capture returns not-paid directly; a partially-refunded one
    // refunds its remainder (R7-01) instead of asking
    // refundCompletedCapture to refund a different still-completed
    // capture, if one exists.
    const partialOutcome = await partialPayPalRefundOutcome(paypal, order, bookingId, getPayPalCaptureRefundState(purchaseUnit?.payments))
    if (partialOutcome) {
      return partialOutcome
    }
    const refunded = await refundCompletedCapture(paypal, order)
    if (refunded === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: 'PayPal capture verification failed; the payment was refunded' }
    }
    if (refunded === 'failed') {
      return { outcome: 'refund-failed', bookingId, detail: 'PayPal capture verification failed; the payment refund requires support review' }
    }
    return { outcome: 'not-paid', bookingId, detail: 'PayPal capture verification failed and no completed capture was found' }
  }
  const capturedAmount = Number(Number.parseFloat(capture.amount?.value || '0').toFixed(currencyExponent(snapshot!.paymentCurrency)))
  if (capture.amount?.currency_code?.toUpperCase() !== snapshot!.paymentCurrency.toUpperCase() || capturedAmount !== expectedPrice) {
    const refunded = await refundCompletedCapture(paypal, order)
    if (refunded === 'refunded') {
      return { outcome: 'refunded', bookingId, detail: 'PayPal capture amount or currency mismatch; the payment was refunded' }
    }
    if (refunded === 'failed') {
      return { outcome: 'refund-failed', bookingId, detail: 'PayPal capture amount or currency mismatch; the payment refund requires support review' }
    }
    return { outcome: 'not-paid', bookingId, detail: 'PayPal capture amount or currency mismatch and no completed capture was found' }
  }

  // R6-01 - the finalise gate: a capture whose gross amount still
  // matches the snapshot but carries a refund (visible in the order's
  // `payments.refunds`, while the capture itself still reads
  // COMPLETED) must never finalise into full ledger legs.
  // R7-01 - a partial refund refunds its remainder here too (the final
  // gate is the R7-01 trigger: a dashboard partial refund on a
  // still-unfinalised Void hold); a full refund stays not-paid.
  const finalGateOutcome = await partialPayPalRefundOutcome(paypal, order, bookingId, getPayPalCaptureRefundState(purchaseUnit?.payments))
  if (finalGateOutcome) {
    return finalGateOutcome
  }

  return finalizeOrRefund(booking, 'paypal', order.id!, async () => {
    const refunded = await refundCompletedCapture(paypal, order, `bc-unavailable-${bookingId}`)
    return refunded
  })
}
