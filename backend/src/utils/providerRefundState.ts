import Stripe from 'stripe'
import * as bookcarsTypes from ':bookcars-types'
import * as logger from './logger'

/**
 * R8-01 — provider refund-state helpers shared by the reconcile path
 * (checkoutReconciliation) and the browser/mobile entry points
 * (stripeController, paypalController, bookingController.confirmPaymentIntent).
 *
 * They live here, not in checkoutReconciliation, because that module
 * imports bookingController (finalizePaidCheckoutBooking) — importing it
 * back from bookingController would be a circular import. The paid-status
 * set (R6-06) moves here too, so the copies in reconcile, the booking
 * controller and the browser controllers can no longer drift apart
 * (R8-02: the five `!== Void` → 200 sites were exactly that drift).
 */

/**
 * R6-10 — Stripe raises when a refund is attempted on an
 * already-refunded charge (`charge_already_refunded`, or a message
 * saying the charge was already refunded). That is not a failed
 * refund: the money is already back with the customer. Callers treat
 * it as `refunded`, never as `failed` — a dashboard refund landing
 * between the pre-finalise check and the refund call must not turn
 * into a held booking + alarming notification for money already
 * returned.
 */
export const isAlreadyRefundedError = (err: unknown): boolean => {
  const code = (err as { code?: unknown })?.code
  const message = err instanceof Error ? err.message : String(err || '')
  // R7-09 — the provider wording is "already BEEN refunded" (Stripe:
  // "Charge ch_… has already been refunded"; PayPal: "Capture has
  // already been refunded"), not the adjacent "already refunded" the
  // old pattern required — so the old pattern never matched a real
  // provider message, only the mocks. Match both forms.
  return code === 'charge_already_refunded' || /already (been )?refunded/i.test(message)
}

/**
 * R6-06 — only a paid status counts as already-finalised. A Void
 * booking can be moved to Cancelled or Pending by the staff bulk
 * status flip (`updateStatus` only blocks moving to/from a payment
 * status), and reporting that as finalised would skip the refund the
 * customer is owed. `Reserved` is deliberately NOT in this set: it
 * is a legacy import-only status (create/update refuse to assign it,
 * and imports never carry a provider reference), so a Reserved
 * booking reaching reconcile never finalised through any provider
 * path — it falls through to the refund path like any other
 * non-paid status. Verified against live code before including:
 * bookingController create (:150), update (:1832) and updateStatus
 * (:2143) all refuse Reserved; ledger's Pending/Reserved upgrade leg
 * is the refresh path, not reconcile finalisation (which requires
 * status Void via saveBookingWithAvailability's expected-status
 * guard).
 */
export const PAID_STATUSES = [
  bookcarsTypes.BookingStatus.Deposit,
  bookcarsTypes.BookingStatus.Paid,
  bookcarsTypes.BookingStatus.PaidInFull,
] as const
export const isPaidStatus = (status: bookcarsTypes.BookingStatus): boolean =>
  (PAID_STATUSES as readonly bookcarsTypes.BookingStatus[]).includes(status)

/**
 * R5-01 / R6-01 / R6-02 - defence in depth: a refunded PaymentIntent
 * still reports `status: 'succeeded'`; refund state lives on the
 * charge, which the intent alone cannot show. Before finalising a
 * verified intent, check its charge: an already-refunded payment must
 * never finalise into a free confirmed booking.
 *
 * R6-01 - `refunded` is true only on a FULL refund; a partial refund
 * leaves `refunded: false` with `amount_refunded > 0`, so ANY refund
 * at all counts: `refunded || amount_refunded > 0`.
 *
 * R7-01 - the refund state is tri-state now, not boolean: a FULL refund
 * means nothing is left to return (the old `not-paid` answer stands),
 * but a PARTIAL refund leaves a remainder with the provider. Option A
 * (auto-refund): the remainder is refunded instead of falling through
 * to TTL deletion unmentioned. Once the remainder is refunded the
 * charge reads FULL, so a re-sweep answers `not-paid` and never
 * re-issues the refund.
 *
 * R6-02 - a failed charge read must THROW, never read as "not
 * refunded": the sweeper's provider-error defuse (checkoutSweeper.ts)
 * and the webhook's 500-for-redelivery cover a throwing retrieve,
 * but only if the throw reaches them. The old `catch { return false }`
 * swallowed a transient Stripe error and finalised refunded money.
 * Only "no charge reference" (`!chargeId`) falls through as `'none'`.
 * The browser entry points catch the throw themselves and answer 503
 * (no finalise, no refund) — a transient provider blip must not
 * finalise refunded money and must not refund a good payment either.
 */
export type ChargeRefundState = 'none' | 'partial' | 'full'

export const getChargeRefundState = async (
  stripeAPI: Stripe,
  intent: Stripe.PaymentIntent,
): Promise<ChargeRefundState> => {
  const chargeId = typeof intent.latest_charge === 'string'
    ? intent.latest_charge
    : intent.latest_charge?.id
  if (!chargeId) {
    return 'none'
  }
  const charge = await stripeAPI.charges.retrieve(chargeId)
  const refunded = charge.amount_refunded || 0
  if (charge.refunded || (charge.amount > 0 && refunded >= charge.amount)) {
    return 'full'
  }
  if (refunded > 0) {
    return 'partial'
  }
  return 'none'
}

/**
 * R5-01 fix-forward - the mismatch branches below only hold the intent
 * id, not the intent object. Retrieve it and apply the same
 * refund-state check: a re-swept fully-refunded booking returns
 * `not-paid` instead of issuing a second refund (Stripe would replay
 * the original refund under the same idempotency key - no double
 * money - but the sweep summary would count `refunded` +1 every pass,
 * which is exactly the count the sweep watch must stop).
 * R6-02 - a retrieve failure THROWS here too (same rule as
 * getChargeRefundState): only a missing intent falls through as `'none'`.
 */
export const getIntentRefundState = async (
  stripeAPI: Stripe,
  paymentIntentId: string,
): Promise<ChargeRefundState> => {
  const intent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
  return intent ? await getChargeRefundState(stripeAPI, intent) : 'none'
}

/**
 * F1 / W4 GAP-05 — refund a succeeded PaymentIntent. Returns `'refunded'`
 * when the money was returned, `'not-paid'` when the intent never
 * succeeded (so there is nothing to refund), and `'failed'` when the
 * refund itself could not be completed (caller must return a
 * manual-review code). `idempotencyKey` defaults to the F1 mismatch key;
 * callers that mirror a browser-path refund pass that path's key so a
 * repeat returns the original refund instead of a second one.
 *
 * @param {Stripe} stripeAPI
 * @param {string} paymentIntentId
 * @param {string} [idempotencyKey]
 * @returns {Promise<'refunded' | 'not-paid' | 'failed'>}
 */
export const refundSucceededIntent = async (
  stripeAPI: Stripe,
  paymentIntentId: string,
  idempotencyKey?: string,
): Promise<'refunded' | 'not-paid' | 'failed'> => {
  try {
    const intent = await stripeAPI.paymentIntents.retrieve(paymentIntentId)
    if (!intent || intent.status !== 'succeeded') {
      return 'not-paid'
    }
    await stripeAPI.refunds.create(
      { payment_intent: intent.id },
      { idempotencyKey: idempotencyKey || `refund-${intent.id}-mismatch` },
    )
    return 'refunded'
  } catch (err) {
    // R6-10 — already refunded (e.g. a dashboard refund between the
    // pre-finalise check and this call) is a successful refund.
    if (isAlreadyRefundedError(err)) {
      logger.info(`[providerRefundState] Refund for ${paymentIntentId} already completed (charge already refunded)`)
      return 'refunded'
    }
    logger.error(`[providerRefundState] Mismatch refund failed for ${paymentIntentId}`, err)
    return 'failed'
  }
}

export type PayPalOrderLike = {
  purchase_units?: Array<{ payments?: { captures?: Array<{ id?: string, status?: string }> } }>
}

/**
 * F1 / W4 GAP-05 — refund a COMPLETED PayPal capture. Returns
 * `'refunded'` when the money was returned, `'no-capture'` when no
 * completed capture exists (so no money was taken), and `'failed'` when
 * the refund itself could not be completed. `idempotencyKey` defaults
 * to the F1 mismatch key; callers that mirror a browser-path refund
 * pass that path's key.
 *
 * R7-01 — a PARTIALLY_REFUNDED capture is refundable too: refunding it
 * (no amount) returns its remaining balance, so the remainder is not
 * stranded when finalisation refuses the booking or a mismatch branch
 * runs. A REFUNDED capture still finds nothing (`'no-capture'`).
 *
 * R8-04 — an already-refunded error from the provider is `'refunded'`,
 * not `'failed'`: a dashboard full refund landing between the capture
 * read (state `partial`, or a `COMPLETED` capture in a mismatch branch)
 * and the `refundCapture` call must not become a false `refund-failed`
 * hold + "provider refund failed" notification for money already back.
 * Mirrors `refundSucceededIntent` (R6-10) and the R7-09 orphan branch.
 *
 * @param {object} paypal
 * @param {object} order
 * @param {string} [idempotencyKey]
 * @returns {Promise<'refunded' | 'no-capture' | 'failed'>}
 */
export const refundCompletedCapture = async (
  paypal: { refundCapture: (captureId: string, requestId: string) => Promise<unknown> },
  order: PayPalOrderLike,
  idempotencyKey?: string,
): Promise<'refunded' | 'no-capture' | 'failed'> => {
  const capture = order?.purchase_units?.[0]?.payments?.captures?.find((c) => (c?.status === 'COMPLETED' || c?.status === 'PARTIALLY_REFUNDED') && c?.id)
  if (!capture?.id) {
    return 'no-capture'
  }
  try {
    await paypal.refundCapture(capture.id, idempotencyKey || `refund-${capture.id}-mismatch`)
    return 'refunded'
  } catch (err) {
    // R8-04 — already refunded (e.g. a dashboard refund between the
    // capture read and this call) is a successful refund.
    if (isAlreadyRefundedError(err)) {
      logger.info(`[providerRefundState] Refund for capture ${capture.id} already completed (capture already refunded)`)
      return 'refunded'
    }
    logger.error(`[providerRefundState] Mismatch refund failed for capture ${capture.id}`, err)
    return 'failed'
  }
}

/**
 * R8-20 — refund ONE known PayPal capture id, treating an
 * already-refunded error as success. The browser/mobile refund calls
 * in paypalController name their capture id directly (orphan,
 * finalise-failed, conflict, generic catch), so they cannot go through
 * `refundCompletedCapture` (which re-derives the capture from the
 * order). A genuine failure is `'failed'` — the caller decides whether
 * to retry (throw into the generic catch, as the finalise-failed path
 * does) or answer 500. Never throws for an already-refunded capture.
 *
 * @param {object} paypal
 * @param {string} captureId
 * @param {string} requestId
 * @returns {Promise<'refunded' | 'failed'>}
 */
export const refundCaptureSafe = async (
  paypal: { refundCapture: (captureId: string, requestId: string) => Promise<unknown> },
  captureId: string,
  requestId: string,
): Promise<'refunded' | 'failed'> => {
  try {
    await paypal.refundCapture(captureId, requestId)
    return 'refunded'
  } catch (err) {
    if (isAlreadyRefundedError(err)) {
      logger.info(`[providerRefundState] Refund for capture ${captureId} already completed (capture already refunded)`)
      return 'refunded'
    }
    logger.error(`[providerRefundState] Refund failed for capture ${captureId}`, err)
    return 'failed'
  }
}

/**
 * R6-01 - a PayPal capture refunded in full or in part must never
 * finalise. The order payload reports the refund two ways, and the
 * amount checks below can see neither: the capture's gross `amount`
 * never changes, so a partially-refunded capture still matches the
 * snapshot exactly. (1) The capture status becomes REFUNDED or
 * PARTIALLY_REFUNDED. (2) The purchase unit's `payments` carries a
 * `refunds` array with the refunded amounts. Any live refund (amount
 * > 0, not FAILED) counts.
 *
 * R7-01 - the refund state is tri-state now, not boolean: a FULL refund
 * means nothing is left to return (the old `not-paid` answer stands),
 * but a PARTIAL refund leaves a remainder with the provider. Option A
 * (auto-refund): the remainder is refunded instead of falling through
 * to TTL deletion unmentioned. A capture whose status still reads
 * COMPLETED but whose refunds total the gross amount counts as FULL
 * (the status lags the refund record).
 *
 * R8-22 - the state is evaluated over ALL captures, not `captures[0]`:
 * a REFUNDED first capture with a still-COMPLETED sibling is `partial`,
 * not `full` — the sibling still holds money and `refundCompletedCapture`
 * reaches it. `full` only when every capture is REFUNDED, or the live
 * refunds cover the captured total. (Today's orders are single-capture,
 * so this is defensive; the invariant is recorded, not reachable.)
 */
export type PayPalRefundState = 'none' | 'partial' | 'full'

export type PayPalPaymentsLike = {
  captures?: Array<{ id?: string, status?: string, amount?: { currency_code?: string, value?: string } }>
  refunds?: Array<{ id?: string, status?: string, amount?: { currency_code?: string, value?: string } }>
}

export const getPayPalCaptureRefundState = (payments?: PayPalPaymentsLike): PayPalRefundState => {
  const captures = payments?.captures || []
  const refunds = payments?.refunds || []
  const refundedTotal = refunds
    .filter((refund) => refund?.status !== 'FAILED')
    .reduce((sum, refund) => sum + Number.parseFloat(refund?.amount?.value || '0'), 0)
  const anyRefundSignal = captures.some((capture) => capture?.status === 'REFUNDED' || capture?.status === 'PARTIALLY_REFUNDED')
  if (refundedTotal <= 0 && !anyRefundSignal) {
    return 'none'
  }
  const captureTotal = captures.reduce((sum, capture) => sum + Number.parseFloat(capture?.amount?.value || '0'), 0)
  const allRefunded = captures.length > 0 && captures.every((capture) => capture?.status === 'REFUNDED')
  if (allRefunded || (captureTotal > 0 && refundedTotal >= captureTotal)) {
    return 'full'
  }
  return 'partial'
}
