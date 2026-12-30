import mongoose from 'mongoose'
import type { SendMailOptions } from 'nodemailer'
import Stripe from 'stripe'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import { tFor } from '../lang/i18n'
import Booking from '../models/Booking'
import Invoice from '../models/Invoice'
import Notification from '../models/Notification'
import RentalPayment from '../models/RentalPayment'
import User from '../models/User'
import * as logger from './logger'
import { createNonOverlappingTick } from './nonOverlappingTick'
import * as mailHelper from './mailHelper'
import { emailParagraphAttrs, escapeHtml } from './emailHtml'
import { createInAppNotification, deliverNotification, incrementNotificationCounter, resolveReminderRecipients } from './reminderNotify'
import { sweepExpiredTempUploads } from './tempLicenseSweep'
import { runHealthWatchdogTick } from './healthWatchdog'
import { expireWaitlistEntries, sendDueAbandonedReminders } from './waitlistNotify'
import { getContractReceivable } from './contractReceivable'
import { flagWhatsAppClaimsRefundOwed } from './ledger'
import { voidDraftInvoicesForBooking } from './invoiceCreation'
import { releasePromoForBooking } from './pricingCatalog'
import { postedStatusOr } from './postedStatus'
import { applyTrash, persistTrash } from './trash'
import { stampOrphanGuestExpiry } from './orphanGuest'
import { reconcilePayPalOrder, reconcileStripeIntent, reconcileStripeSession } from './checkoutReconciliation'
import type { CheckoutReconcileOutcome } from './checkoutReconciliation'

/**
 * F2 / W4 GAP-04 — periodic checkout sweeper. The browser return paths
 * (and now the Stripe webhook) finalise a paid checkout when the
 * customer comes back or Stripe delivers the event. The sweeper is the
 * safety net underneath both: every tick it lists `Void` bookings whose
 * `expireAt` has passed with a provider reference and reconciles each
 * against the provider — finalise if paid and verified, refund if paid
 * but unverifiable (F1 pattern), leave alone if not paid (TTL expiry
 * owns cleanup; the sweeper never deletes a booking).
 *
 * Placement contract (same as the reminder scheduler): `startCheckoutSweeper`
 * is called ONLY from the server entrypoint (backend/src/index.ts) after
 * the database is connected — NEVER from app.ts, which the suites import,
 * so the tick cannot fire during tests. Kill-switch: environment variable
 * `BC_CHECKOUT_SWEEPER=off` disables the sweeper entirely. The timer is
 * unref'd so it never keeps the process alive on its own.
 *
 * Safety rules:
 * - Only bookings whose `expireAt` has PASSED are swept. Before expiry
 *   the customer may still return (or the webhook may still deliver);
 *   sweeping early could refund a payment that is about to finalise.
 * - One booking's failure never aborts the sweep: each booking is
 *   reconciled inside its own try/catch and counted, so a provider
 *   outage on one booking does not block the rest (R6-08 — the
 *   per-booking try/catch in runCheckoutSweep; the header claim was
 *   false before it for throws escaping reconcileOneVoidBooking).
 * - Idempotent and safe to run repeatedly: finalisation requires
 *   `status: Void` and every ledger posting / refund carries a stable
 *   idempotency key (see checkoutReconciliation), so a second tick
 *   finds the booking already finalised, or re-issues a refund under
 *   the same key and the provider replays the original refund.
 * - PayPal has no webhook in this codebase; the sweeper covers it by
 *   polling order status through the existing server-side `getOrder` —
 *   the same check the browser path performs. No PayPal API flow was
 *   invented for this.
 */

export const CHECKOUT_SWEEPER_TICK_MS = 15 * 60 * 1000

// R3-13 — de-noise the held-for-review error log. A held booking is
// re-held (and re-extended) once per review window, so a single stuck
// booking emitted one `logger.error` every 15 minutes indefinitely.
// First sight of a hold per process logs error; repeats log warn.
// The set is pruned at the end of each sweep to the holds seen in
// that pass, so a stale entry cannot survive a restart or a booking
// that stops being held, and a re-held booking after a gap logs
// error again only if the prune dropped it (i.e. it was not held on
// the previous pass — exactly the re-hold signal that matters).
const heldAlreadyLogged = new Set<string>()

export interface CheckoutSweepSummary {
  checked: number
  finalized: number
  alreadyFinalized: number
  refunded: number
  notPaid: number
  skipped: number
  errors: number
  /** GAP-C1/M1 — expired pay-later holds voided (and notified) this pass. */
  expiredHolds: number
  /** GH-32 — expired holds NOT voided because they are fully paid but unconfirmed (refresh failed); needs manual review. */
  held: number
  /** R4-03 - reconcile-loop provider errors: the booking was preserved (TTL defused) because its payment state could not be established. */
  providerErrors: number
  /** R9-41 — abandoned admin drafts trashed (untouched 7+ days, money-less) this pass. */
  abandonedDraftsTrashed: number
  /** R13-SEC-04 — expired temp-license files deleted this pass. */
  tempLicensesSwept: number
  /** R32 (gap-hunt #2) — expired temp uploads deleted across ALL temp stores this pass. */
  tempUploadsSwept: number
  /** R33 (gap-hunt #1) — health watchdog alerts mailed this pass (backup/disk/mail). */
  healthAlerts: number
  /** R33 (gap-hunt #1) — health watchdog recoveries mailed this pass. */
  healthRecoveries: number
  /** R36 (gap-hunt #3) — waitlist/abandoned entries expired this pass. */
  waitlistExpired: number
  /** R36 (gap-hunt #3) — single abandoned-checkout reminders sent this pass. */
  abandonedReminders: number
}

/**
 * R4-02 / R3-01 follow-on — reconcile ONE expired Void booking
 * against its provider: the per-booking unit of runCheckoutSweep,
 * shared with the manual retry (POST /api/bookings/:id/refresh-
 * payment-status). Fetches the provider object, reconciles it, and
 * performs the outcome side effects (TTL defuse + notify on held /
 * refund-failed / provider-error; clear the hold extension on
 * refunded). Returns the outcome + detail; the caller counts it
 * (sweep summary) or maps it (refresh result). `heldThisPass` is the
 * sweep's de-noise set (R3-13); a manual retry passes a fresh set —
 * the module-level set keeps the key, so a still-held booking stays
 * at warn. A provider lookup failure is NOT 'still inside its TTL
 * window' (R4-03): the booking is preserved (defused + notified)
 * and reported as 'provider-error', unless the defuse could not
 * apply (booking finalised concurrently) — then 'skipped'.
 */
export type VoidReconcileOutcome = CheckoutReconcileOutcome | 'skipped' | 'provider-error'

// R5-03 - a defuse is fresh only when the booking's previous review
// deadline had already passed (or there was none). A manual retry
// inside a live review window must not re-notify the agency or push
// the deadline out again. The sweep path always sees a past deadline
// (its query selects expireAt <= now), so a sweep defuse is always
// fresh and the sweep behaviour is unchanged.
const isFreshDefuse = (booking: { expireAt?: Date | null }, now: Date): boolean => {
  const previousExpireAt = booking.expireAt ? new Date(booking.expireAt) : undefined
  return !previousExpireAt || previousExpireAt.getTime() <= now.getTime()
}

// R5-05 - stamp why a Void booking is held, so the paid-unconfirmed
// queue row can triage it (held = retry confirms; refund-failed =
// refund in the provider dashboard; provider-error = retry
// re-verifies). Stamped on EVERY defuse, fresh or not: the R5-03
// fresh gate controls only the re-extension + notify, and the reason
// can change between defuses (a later manual retry can take a
// different branch), so the stamp rides its own guarded update, not
// the gated one. The status guard means a booking finalised
// concurrently is not stamped. The detail is truncated like
// recordPushFailure's 1000-char discipline.
const stampHoldReason = async (
  bookingId: mongoose.Types.ObjectId,
  status: 'held' | 'refund-failed' | 'provider-error',
  detail?: string,
  // R6-11 — the expired-holds loop defuses Pending holds; the stamp
  // guard must match their status, not Void. Defaults to Void (the
  // three reconcileOneVoidBooking defuse branches).
  expectedStatus: bookcarsTypes.BookingStatus = bookcarsTypes.BookingStatus.Void,
): Promise<void> => {
  await Booking.updateOne(
    { _id: bookingId, status: expectedStatus },
    { $set: { reconciliationStatus: status, holdDetail: (detail || '').slice(0, 1000) } },
  )
}

/**
 * R6-07 — a side-effect write failing is NOT a provider failure.
 * The refunded arm retries the write once, then throws this distinct
 * error: the money was refunded, but the TTL-clear did not land, so
 * the booking re-surfaces on the next tick as not-paid (the R5-01
 * check) and the clear is retried there. The caller counts the throw
 * as `errors`, never as a provider error. Other arms log-and-continue
 * instead (their outcomes stand; the next tick re-selects the booking
 * — its expireAt is still past — and retries the side effect).
 */
class SweepSideEffectError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SweepSideEffectError'
  }
}

const runSideEffect = async (label: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn()
  } catch (err) {
    logger.error(`[checkoutSweeper] Side-effect write failed (${label}); retrying once`, err)
    try {
      await fn()
    } catch (retryErr) {
      logger.error(`[checkoutSweeper] Side-effect write failed again (${label})`, retryErr)
      throw new SweepSideEffectError(`Side-effect write failed (${label}): ${retryErr instanceof Error ? retryErr.message : 'unknown error'}`)
    }
  }
}

export const reconcileOneVoidBooking = async (
  booking: {
    _id: mongoose.Types.ObjectId
    sessionId?: string | null
    paymentIntentId?: string | null
    paypalOrderId?: string | null
    supplier?: mongoose.Types.ObjectId | string
    reference?: string
    financialSnapshot?: { amountDueNowInPaymentCurrency?: number, paymentCurrency?: string }
    expireAt?: Date | null
  },
  now: Date = new Date(),
  heldThisPass: Set<string> = new Set<string>(),
): Promise<{ outcome: VoidReconcileOutcome, detail?: string }> => {
  // R6-07 — the try below covers ONLY the provider lookup +
  // reconcile. The side-effect writes run after it, each in its own
  // guard, so a transient DB error in a write is never misread as a
  // provider failure (no provider-error stamp, no +7d extension, no
  // notify). A side-effect failure in the refunded arm throws a
  // distinct SweepSideEffectError the caller counts as `errors`.
  let outcome: CheckoutReconcileOutcome
  let outcomeDetail: string | undefined
  try {
    if (booking.paypalOrderId) {
      // PayPal bookings carry a random (non-Stripe) sessionId, so the
      // order id is the only provider reference that can be checked.
      const paypal = await import('../payment/paypal.js')
      const order = await paypal.getOrder(booking.paypalOrderId)
      const reconciled = await reconcilePayPalOrder(order)
      outcome = reconciled.outcome
      outcomeDetail = reconciled.detail
    } else if (booking.paymentIntentId) {
      // PaymentSheet bookings: the intent id is the reference; the
      // sessionId is a random UUID, not a Stripe session.
      const stripeAPI = (await import('../payment/stripe.js')).default
      const intent: Stripe.PaymentIntent = await stripeAPI.paymentIntents.retrieve(booking.paymentIntentId)
      const reconciled = await reconcileStripeIntent(intent)
      outcome = reconciled.outcome
      outcomeDetail = reconciled.detail
    } else if (booking.sessionId?.startsWith('cs_')) {
      // Embedded-checkout bookings: the session id is the reference.
      const stripeAPI = (await import('../payment/stripe.js')).default
      const session: Stripe.Checkout.Session = await stripeAPI.checkout.sessions.retrieve(booking.sessionId)
      const reconciled = await reconcileStripeSession(session)
      outcome = reconciled.outcome
      outcomeDetail = reconciled.detail
    } else {
      logger.info(`[checkoutSweeper] Booking ${booking._id} has no retrievable provider reference; skipping`)
      return { outcome: 'skipped' }
    }
  } catch (err) {
    // R4-03 - a provider lookup failure is NOT "still inside its TTL
    // window": the booking entered this loop because its expireAt
    // already passed, so the TTL deletes it ~23 h after expiry (BOOKING_EXPIRE_AT, live)
    // whether or not the provider ever answers. A sustained outage
    // would delete bookings whose payment state was never established.
    // Defuse like held (status-guarded), count separately, and notify
    // once per defuse: the extension drops the booking out of the
    // sweep query until the new deadline, so a down provider notifies
    // at most once per review window per booking.
    const providerError = err as { code?: string, statusCode?: number }
    const detail = err instanceof Error ? err.message : 'Provider lookup failed'
    if (providerError?.code === 'resource_missing' || providerError?.statusCode === 404) {
      logger.info(`[checkoutSweeper] Provider reference for booking ${booking._id} no longer exists; preserving for manual review`)
    } else {
      logger.error(`[checkoutSweeper] Sweep failed for booking ${booking._id}`, err)
    }
    // R5-05 - stamp the hold reason on every defuse (fresh or
    // not; see stampHoldReason). The detail is the provider error
    // message, truncated by the helper.
    // R6-07 — the stamp is a side-effect write: guard it, so a
    // failing stamp does not escape this catch (R6-08 is the
    // backstop, but the defuse must still return its outcome).
    try {
      await stampHoldReason(booking._id, 'provider-error', detail)
    } catch (stampErr) {
      logger.error(`[checkoutSweeper] Hold-reason stamp failed for booking ${booking._id} (provider-error defuse)`, stampErr)
    }
    // R5-03 - only re-extend + notify on a fresh defuse (same rule
    // as held / refund-failed): a manual retry inside a live review
    // window changes nothing about the deadline and sends no second
    // notification round. The outcome is unchanged either way: the
    // booking is preserved for manual review.
    if (isFreshDefuse(booking, now)) {
      const reviewUntil = new Date(now.getTime() + env.HELD_BOOKING_REVIEW_EXPIRE_AT * 1000)
      // R6-09 — the extension is conditional on the deadline still
      // being past: a concurrent retry that already extended wins,
      // and this one sees modifiedCount 0 (skipped, no second
      // notification round).
      let preserved: { modifiedCount: number } | undefined
      try {
        preserved = await Booking.updateOne(
          { _id: booking._id, status: bookcarsTypes.BookingStatus.Void, expireAt: { $lte: now } },
          { $set: { expireAt: reviewUntil } },
        )
      } catch (updateErr) {
        logger.error(`[checkoutSweeper] Provider-error defuse extension failed for booking ${booking._id}`, updateErr)
        return { outcome: 'provider-error', detail }
      }
      if (preserved.modifiedCount > 0) {
        logger.info(`[checkoutSweeper] Booking ${booking._id} held for manual review until ${reviewUntil.toISOString()} (provider unreachable)`)
        // R6-07 — guard the notify await as well: the notifiers
        // already catch internally, this is the backstop.
        try {
          await notifyProviderUnreachable(booking, reviewUntil, detail)
        } catch (notifyErr) {
          logger.error(`[checkoutSweeper] Provider-unreachable notice failed for booking ${booking._id}`, notifyErr)
        }
        return { outcome: 'provider-error', detail }
      }
      return { outcome: 'skipped', detail }
    }
    // R6-24 — the non-fresh branch had no concurrency check: a
    // booking finalised after the provider lookup failed was still
    // reported provider-error. Re-read the status; a booking that is
    // no longer Void was finalised concurrently, so it is skipped
    // (the same outcome the fresh branch reports when the extension
    // cannot apply). No provider object was read, so 'skipped' — not
    // 'already-finalized' — is the honest outcome.
    const fresh = await Booking.findById(booking._id).select('status').lean()
    if (fresh && fresh.status !== bookcarsTypes.BookingStatus.Void) {
      return { outcome: 'skipped', detail }
    }
    return { outcome: 'provider-error', detail }
  }
  if (outcome === 'finalized' || outcome === 'already-finalized' || outcome === 'refunded') {
    // R5-05 - clear the hold stamp when the hold resolves. No status
    // guard on the finalised arms, on purpose: finalisation already
    // flipped the booking to Paid before this arm runs, so a
    // `status: Void` guard could never match. The $unset touches
    // only the sweeper's own two fields.
    if (outcome === 'finalized' || outcome === 'already-finalized') {
      // R6-07 — the stamp clear is a side-effect write: a failure
      // logs, it never becomes a provider-error.
      try {
        await Booking.updateOne(
          { _id: booking._id },
          { $unset: { reconciliationStatus: '', holdDetail: '' } },
        )
      } catch (clearErr) {
        logger.error(`[checkoutSweeper] Hold-stamp clear failed for booking ${booking._id} (${outcome})`, clearErr)
      }
    }
    if (outcome === 'refunded') {
      // R5-01 - a refunded booking must not keep reserving the car
      // for the remainder of a review window it no longer needs, so
      // the hold extension is cleared - but NOT to null: null
      // matches the sweep query's $lte (null sorts before every
      // date) and is invisible to the TTL index, so a refunded
      // booking was re-swept every 15 minutes forever and never
      // TTL-deleted. Setting it to `now` frees the car immediately
      // (reservesCar only counts an unexpired hold) and lets the
      // TTL clean the record up ~23 h later, as before R4-01.
      // No time filter on the update: the sweep only selects
      // bookings whose expireAt already passed, so a $gt: now
      // filter could never match and the clear would never fire.
      // The status guard is the concurrency protection (a booking
      // finalised concurrently is not touched).
      // R6-07 — the refunded arm retries the clear once, then
      // throws a distinct SweepSideEffectError: the money was
      // refunded, but the clear did not land, so the booking
      // re-surfaces on the next tick as not-paid (R5-01 check) and
      // the clear is retried there. The caller counts the throw as
      // `errors`, never as a provider error.
      await runSideEffect(`refunded expireAt clear for booking ${booking._id}`, async () => {
        await Booking.updateOne(
          { _id: booking._id, status: bookcarsTypes.BookingStatus.Void },
          // R5-05 - the refunded arm keeps its Void guard (a refunded
          // booking is still Void). R6-23 — it stamps the terminal
          // 'refunded' marker instead of clearing the stamp, so the
          // sweep query below skips it on the next tick. The $set
          // still carries expireAt, so the R6-07 mock (which throws
          // on $set.expireAt) still triggers. The hold detail is
          // cleared with it.
          { $set: { expireAt: now, reconciliationStatus: 'refunded' }, $unset: { holdDetail: '' } },
        )
      })
      // R9-04 — the refunded booking keeps its Void status and its
      // expireAt is set to now, so the TTL deletes the booking
      // itself: void its Draft invoice now, or the TTL orphans it
      // (issuable, unvoidable). Never throws (the util logs).
      await voidDraftInvoicesForBooking(booking._id, { reason: 'Booking refunded at reconcile; draft invoice voided before TTL cleanup.' })
      // R36 — refunded at reconcile: the promo usage returns
      // before the TTL deletes the row (idempotent claim).
      await releasePromoForBooking(booking._id)
    }
    logger.info(`[checkoutSweeper] Booking ${booking._id} reconciled: ${outcome}`)
  } else if (outcome === 'held') {
    // R3-13 — first sight per process is an error; repeats are
    // a warn (the hold re-fires once per review window).
    const holdKey = `reconcile:${booking._id.toString()}`
    heldThisPass.add(holdKey)
    if (heldAlreadyLogged.has(holdKey)) {
      logger.warn(`[checkoutSweeper] Booking ${booking._id} still held for manual review: paid but unfinalisable (confirm conflict)`)
    } else {
      heldAlreadyLogged.add(holdKey)
      logger.error(`[checkoutSweeper] Booking ${booking._id} held for manual review: paid but unfinalisable (confirm conflict)`)
    }
    // R3-01 — defuse the TTL on the same pass: a held Void booking
    // keeps its past `expireAt`, so the TTL index would delete it
    // ~23 h after expiry (BOOKING_EXPIRE_AT, live) and orphan the
    // provider payment. Extending drops the booking out of both
    // sweep queries until the new deadline, so the 15-minute
    // finalisation retry becomes a per-review-window retry; a
    // still-blocked booking is re-held (and re-extended) then.
    // A successful retry clears `expireAt` (refresh path), so the
    // extension never blocks confirmation. The status guard means
    // a booking finalised concurrently does not get its `expireAt`
    // moved. A Void hold is served in the paid-unconfirmed queue
    // with a retry button (R4-02 / R3-01 follow-on); the hold
    // notification below is the alert that it is there.
    // R5-05 - stamp the hold reason on every defuse (fresh or
    // not; see stampHoldReason). The detail is the confirm-conflict
    // detail from the reconcile.
    // R6-07 — guarded: a stamp failure logs, the outcome stands.
    try {
      await stampHoldReason(booking._id, 'held', outcomeDetail)
    } catch (stampErr) {
      logger.error(`[checkoutSweeper] Hold-reason stamp failed for booking ${booking._id} (held defuse)`, stampErr)
    }
    // R5-03 - only re-extend + notify on a fresh defuse: a manual
    // retry inside a live review window returns the outcome with
    // no second notification round and no moved deadline.
    if (isFreshDefuse(booking, now)) {
      const reviewUntil = new Date(now.getTime() + env.HELD_BOOKING_REVIEW_EXPIRE_AT * 1000)
      // R6-09 — conditional extension (see provider-error branch).
      let extended: { modifiedCount: number } | undefined
      try {
        extended = await Booking.updateOne(
          { _id: booking._id, status: bookcarsTypes.BookingStatus.Void, expireAt: { $lte: now } },
          { $set: { expireAt: reviewUntil } },
        )
      } catch (updateErr) {
        logger.error(`[checkoutSweeper] Held defuse extension failed for booking ${booking._id}`, updateErr)
        extended = undefined
      }
      if (extended && extended.modifiedCount > 0) {
        logger.info(`[checkoutSweeper] Booking ${booking._id} held for manual review until ${reviewUntil.toISOString()} (fully paid but unconfirmed)`)
        await notifyHeldForReview(booking, reviewUntil)
      }
    }
  } else if (outcome === 'refund-failed') {
    // R4-01 - same TTL defuse as held: a Void booking with a failed
    // refund keeps its past `expireAt`, so the TTL index would delete it
    // ~23 h after expiry and orphan the provider payment with no record
    // and no refund trigger. Extend to the review window and notify, so a
    // still-failed refund is re-held (and re-notified) each window like held.
    // R5-06 - same first-sight/warn de-noise as the held branch
    // (R3-13): a `refund-failed:<id>` key in the module-level set,
    // added to heldThisPass so the prune keeps it across sweeps.
    const refundFailedKey = `refund-failed:${booking._id.toString()}`
    heldThisPass.add(refundFailedKey)
    if (heldAlreadyLogged.has(refundFailedKey)) {
      logger.warn(`[checkoutSweeper] Booking ${booking._id} still needs manual review: provider refund failed`)
    } else {
      heldAlreadyLogged.add(refundFailedKey)
      logger.error(`[checkoutSweeper] Booking ${booking._id} needs manual review: provider refund failed`)
    }
    // R5-05 - stamp the hold reason on every defuse (fresh or
    // not; see stampHoldReason). The detail is the reconcile detail.
    // R6-07 — guarded: a stamp failure logs, the outcome stands.
    try {
      await stampHoldReason(booking._id, 'refund-failed', outcomeDetail)
    } catch (stampErr) {
      logger.error(`[checkoutSweeper] Hold-reason stamp failed for booking ${booking._id} (refund-failed defuse)`, stampErr)
    }
    // R5-03 - only re-extend + notify on a fresh defuse (same rule
    // as held): a manual retry inside a live window changes nothing.
    if (isFreshDefuse(booking, now)) {
      const reviewUntil = new Date(now.getTime() + env.HELD_BOOKING_REVIEW_EXPIRE_AT * 1000)
      // R6-09 — conditional extension (see provider-error branch).
      let extended: { modifiedCount: number } | undefined
      try {
        extended = await Booking.updateOne(
          { _id: booking._id, status: bookcarsTypes.BookingStatus.Void, expireAt: { $lte: now } },
          { $set: { expireAt: reviewUntil } },
        )
      } catch (updateErr) {
        logger.error(`[checkoutSweeper] Refund-failed defuse extension failed for booking ${booking._id}`, updateErr)
        extended = undefined
      }
      if (extended && extended.modifiedCount > 0) {
        logger.info(`[checkoutSweeper] Booking ${booking._id} held for manual review until ${reviewUntil.toISOString()} (provider refund failed)`)
        await notifyRefundFailed(booking, reviewUntil, outcomeDetail)
      }
    }
  } else if (outcome === 'not-paid') {
    // R8-21 — a later tick proving the money is back clears a stale hold
    // stamp: a booking defused as `refund-failed` (or `provider-error`)
    // on one tick reads `full` on the next and reconciles to `not-paid`,
    // but the stamp and the extended `expireAt` stayed until TTL
    // deletion — and a Void booking with a stale stamp is exactly the row
    // deleteTempBooking 409s ("carries money or a hold"). Same $unset as
    // the R7-24 void branch. The TTL behaviour is unchanged (no
    // `expireAt` change): the booking still cleans up on its own deadline.
    // Guarded like the other side-effect writes (R6-07): a clear failure
    // logs, the outcome stands, the next tick retries.
    try {
      const stamped = await Booking.findById(booking._id).select('reconciliationStatus').lean()
      if (stamped && (stamped.reconciliationStatus === 'refund-failed' || stamped.reconciliationStatus === 'provider-error')) {
        await Booking.updateOne(
          { _id: booking._id },
          { $unset: { reconciliationStatus: '', holdDetail: '' } },
        )
        logger.info(`[checkoutSweeper] Booking ${booking._id} reconciled to not-paid; cleared stale ${stamped.reconciliationStatus} hold stamp`)
      }
    } catch (clearErr) {
      logger.error(`[checkoutSweeper] Hold-stamp clear failed for booking ${booking._id} (not-paid)`, clearErr)
    }
    // R9-04 — a not-paid Void booking never happened: void its Draft
    // invoice now, or the TTL deletes the booking and orphans it.
    // Never throws (the util logs).
    await voidDraftInvoicesForBooking(booking._id, { reason: 'Booking reconciled not-paid; draft invoice voided before TTL cleanup.' })
  } else if (outcome === 'no-booking') {
    // R9-04 — the provider object exists but no booking row matches
    // it (already TTL-deleted): the booking is gone, so take its
    // Draft invoice with it instead of leaving an issuable orphan.
    // Never throws (the util logs).
    await voidDraftInvoicesForBooking(booking._id, { reason: 'Booking no longer exists at reconcile; orphan draft invoice voided.' })
  }
  return { outcome, detail: outcomeDetail }
}

export const runCheckoutSweep = async (now: Date = new Date()): Promise<CheckoutSweepSummary> => {
  // R3-13 — the holds seen on THIS pass; the module-level set is
  // pruned to it at the end of the sweep.
  const heldThisPass = new Set<string>()
  const summary: CheckoutSweepSummary = {
    checked: 0,
    finalized: 0,
    alreadyFinalized: 0,
    refunded: 0,
    notPaid: 0,
    skipped: 0,
    errors: 0,
    expiredHolds: 0,
    held: 0,
    providerErrors: 0,
    abandonedDraftsTrashed: 0,
    tempLicensesSwept: 0,
    tempUploadsSwept: 0,
    healthAlerts: 0,
    healthRecoveries: 0,
    waitlistExpired: 0,
    abandonedReminders: 0,
  }
  try {
    const bookings = await Booking.find({
      status: bookcarsTypes.BookingStatus.Void,
      // R6-23 — a refunded booking is done: the terminal marker keeps
      // it out of the sweep, so the refund is never re-issued.
      reconciliationStatus: { $ne: 'refunded' },
      expireAt: { $ne: null, $lte: now },
      $or: [
        { sessionId: { $nin: [null, ''] } },
        { paymentIntentId: { $nin: [null, ''] } },
        { paypalOrderId: { $nin: [null, ''] } },
      ],
    }).select('_id sessionId paymentIntentId paypalOrderId supplier reference financialSnapshot expireAt')
    for (const booking of bookings) {
      summary.checked += 1
      // R6-08 — one booking's throw never aborts the sweep: a throw
      // escaping reconcileOneVoidBooking (e.g. the refunded arm's
      // SweepSideEffectError, R6-07) is counted as `errors` and the
      // loop continues with the next booking. The outer catch below
      // stays as the backstop for the sweep query itself.
      try {
        const { outcome } = await reconcileOneVoidBooking(booking, now, heldThisPass)
        if (outcome === 'finalized') {
          summary.finalized += 1
        } else if (outcome === 'already-finalized') {
          summary.alreadyFinalized += 1
        } else if (outcome === 'refunded') {
          summary.refunded += 1
        } else if (outcome === 'held') {
          summary.held += 1
        } else if (outcome === 'not-paid' || outcome === 'no-booking') {
          summary.notPaid += 1
        } else if (outcome === 'refund-failed') {
          summary.errors += 1
        } else if (outcome === 'skipped') {
          summary.skipped += 1
        } else if (outcome === 'provider-error') {
          summary.providerErrors += 1
        }
      } catch (err) {
        logger.error(`[checkoutSweeper] Booking ${booking._id} failed during reconcile; continuing sweep`, err)
        summary.errors += 1
      }
    }
  } catch (err) {
    // A sweep failure must log and never crash the process.
    logger.error('[checkoutSweeper] sweep failed', err)
    summary.errors += 1
  }
  // GAP-C1/M1 — expired pay-later holds. The car is already released
  // the moment `expireAt` passes (`reservesCar` only counts an
  // unexpired hold); the void below is the status cleanup plus the
  // customer notice, not the release itself. The booking keeps its
  // `expireAt`, so the TTL deletes the abandoned record later —
  // exactly as for an expired Void checkout placeholder.
  try {
    const expiredHolds = await Booking.find({
      status: bookcarsTypes.BookingStatus.Pending,
      // Wave 2 remainder — 2.1 defect (deploy blocker): confirmReservation
      // clears expireAt to null, and MongoDB $lte matches null (null
      // sorts before every other BSON type) — so without these guards
      // the sweeper voided every manager-confirmed hold within 15
      // minutes of a backend start and emailed the customer "hold
      // expired". Only an unconfirmed (Draft) hold WITH a deadline
      // can expire.
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      expireAt: { $ne: null, $lte: now },
    }).select('_id driver supplier reference price financialSnapshot to lifecycle').lean()
    for (const hold of expiredHolds) {
      try {
        // GH-32 — a hold whose payment refresh failed stays Pending/Draft
        // with its expireAt intact AND fully paid (a refresh conflict is
        // only returned when outstandingBalance is 0 — ledger.ts). Voiding
        // it would throw away a paid booking; hold it for manual review
        // instead (retry via /api/bookings/:id/refresh-payment-status).
        const receivable = await getContractReceivable(hold as Pick<env.Booking, '_id' | 'price' | 'financialSnapshot' | 'to' | 'lifecycle'>)
        if (receivable.outstandingBalance <= 0) {
          summary.held += 1
          // R3-13 — first sight per process is an error; repeats are
          // a warn (the hold re-fires once per review window).
          const holdKey = `expired:${hold._id.toString()}`
          heldThisPass.add(holdKey)
          if (heldAlreadyLogged.has(holdKey)) {
            logger.warn(`[checkoutSweeper] Booking ${hold._id} still fully paid but unconfirmed (payment refresh failed); NOT voiding — needs manual review`)
          } else {
            heldAlreadyLogged.add(holdKey)
            logger.error(`[checkoutSweeper] Booking ${hold._id} is fully paid but unconfirmed (payment refresh failed); NOT voiding — needs manual review`)
          }
          // R6-21 — stamp the hold reason on the paid-but-unconfirmed
          // hold, so the paid-unconfirmed queue row can triage it
          // (same stamp the reconcile-loop held branch applies).
          // Guarded like the reconcile-loop stamps (R6-07): a stamp
          // failure logs, the hold still stands.
          try {
            await stampHoldReason(hold._id, 'held', 'fully paid but unconfirmed; payment refresh conflict', bookcarsTypes.BookingStatus.Pending)
          } catch (stampErr) {
            logger.error(`[checkoutSweeper] Hold-reason stamp failed for booking ${hold._id} (expired-hold defuse)`, stampErr)
          }
          // R3-01 — defuse the TTL on the same pass (same reason as the
          // reconcile-loop hold above): the hold keeps its past
          // `expireAt`, so the TTL would delete the paid booking ~23 h
          // after expiry. Extending drops it out of this query until the
          // new deadline, so the per-pass error above fires at most once
          // per hold cycle (see R3-13). The status guard means a booking
          // confirmed concurrently does not get its `expireAt` moved.
          // The held row surfaces in the paid-unconfirmed filter; the
          // notification below is the alert that it is there.
          const reviewUntil = new Date(now.getTime() + env.HELD_BOOKING_REVIEW_EXPIRE_AT * 1000)
          // R6-09 — conditional extension, same rule as the
          // reconcile defuse branches: a concurrent retry that
          // already extended wins, and this one notifies nothing.
          const extended = await Booking.updateOne(
            { _id: hold._id, status: bookcarsTypes.BookingStatus.Pending, expireAt: { $lte: now } },
            { $set: { expireAt: reviewUntil } },
          )
          if (extended.modifiedCount > 0) {
            logger.info(`[checkoutSweeper] Booking ${hold._id} held for manual review until ${reviewUntil.toISOString()} (fully paid but unconfirmed)`)
            await notifyHeldForReview(hold, reviewUntil)
          }
          continue
        }
        const voided = await Booking.updateOne(
          { _id: hold._id, status: bookcarsTypes.BookingStatus.Pending },
          // R7-24 — clear the hold stamp with the void: a stale
          // reconciliationStatus makes deleteTempBooking refuse the row
          // (409, "carries money or a hold") and pollutes the
          // paid-unconfirmed queue.
          { $set: { status: bookcarsTypes.BookingStatus.Void }, $unset: { holdDetail: '', reconciliationStatus: '' } },
        )
        if (voided.modifiedCount === 0) {
          continue
        }
        summary.expiredHolds += 1
        logger.info(`[checkoutSweeper] Pay-later hold expired, booking ${hold._id} voided`)
        // R36 — expired hold: promo usage returns, extras stock
        // frees by construction (Void + lapsed expireAt).
        await releasePromoForBooking(hold._id)
        // R16 P2-3 — a WhatsApp claim declared against the expired
        // hold may be money already transferred: refund-owed.
        await flagWhatsAppClaimsRefundOwed(hold._id, 'Pay-later hold expired before the WhatsApp transfer was confirmed; refund owed / needs review')
        await notifyHoldExpired(hold)
        // R8-41 (D8) — void the hold's Draft invoice on exit (the
        // rental never happened) and start the guest's TTL cleanup.
        // Best-effort: a failure here never fails the sweep. The
        // guest is stamped, not deleted outright: the sweeper runs
        // unattended, and stamping `expireAt` is the checkout idiom
        // for a temporary guest (USER_EXPIRE_AT); the deleteTempBooking
        // path deletes immediately because it is a direct release.
        // Both are guarded to guests with no other live booking
        // (see orphanGuest).
        await voidDraftInvoicesForBooking(hold._id)
        await stampOrphanGuestExpiry(hold.driver, hold._id)
      } catch (err) {
        // R6-11 — a failed receivable read must defuse like R4-03,
        // not strand the hold: without this the booking is neither
        // voided nor held, its past expireAt stays, and the TTL
        // deletes a possibly fully-paid hold ~23 h later with no
        // notice. Extend to the review window, stamp provider-error,
        // notify once per window (the extension drops it out of
        // this query until the deadline, like the held branch).
        // The read failed, so the hold is counted under both
        // `errors` (the failure) and `held` (it is preserved).
        const detail = err instanceof Error ? err.message : 'Receivable read failed'
        const holdKey = `expired-provider-error:${hold._id.toString()}`
        heldThisPass.add(holdKey)
        if (heldAlreadyLogged.has(holdKey)) {
          logger.warn(`[checkoutSweeper] Booking ${hold._id} still held for manual review: receivable read failed`)
        } else {
          heldAlreadyLogged.add(holdKey)
          logger.error(`[checkoutSweeper] Booking ${hold._id} held for manual review: receivable read failed (${detail})`)
        }
        summary.errors += 1
        summary.held += 1
        try {
          await stampHoldReason(hold._id, 'provider-error', detail, bookcarsTypes.BookingStatus.Pending)
          const reviewUntil = new Date(now.getTime() + env.HELD_BOOKING_REVIEW_EXPIRE_AT * 1000)
          const extended = await Booking.updateOne(
            { _id: hold._id, status: bookcarsTypes.BookingStatus.Pending, expireAt: { $lte: now } },
            { $set: { expireAt: reviewUntil } },
          )
          if (extended.modifiedCount > 0) {
            logger.info(`[checkoutSweeper] Booking ${hold._id} held for manual review until ${reviewUntil.toISOString()} (receivable read failed)`)
            await notifyProviderUnreachable(hold, reviewUntil, detail)
          }
        } catch (defuseErr) {
          logger.error(`[checkoutSweeper] Receivable-failure defuse failed for booking ${hold._id}`, defuseErr)
        }
      }
    }
  } catch (err) {
    logger.error('[checkoutSweeper] expired-hold sweep failed', err)
    summary.errors += 1
  }
  // R9-41 — abandoned admin drafts: a Draft-lifecycle, Pending-status
  // admin draft carries no `expireAt` (it never reserved the car —
  // giving it one would make reservesCar treat it as a hold and could
  // 409 real bookings), so nothing ever cleaned it up. Trash drafts
  // untouched for ADMIN_DRAFT_EXPIRE_AT (7 d default) via the shared
  // applyTrash (exact-reversal invariant: deletedAt/deletedBy/
  // deleteReason + one trashHistory row, plain save). `expireAt: null`
  // excludes pay-later holds (they carry an expireAt); the money-less
  // guard keeps any draft that carries money (Posted payments,
  // non-void invoices, a provider reference or a reconciliation stamp)
  // out of the trash. deletedBy is the booking's supplier (the agency
  // owner); the row restores from Trash.
  try {
    const cutoff = new Date(now.getTime() - env.ADMIN_DRAFT_EXPIRE_AT * 1000)
    const staleDrafts = await Booking.find({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      deletedAt: null,
      expireAt: null,
      updatedAt: { $lte: cutoff },
      paymentIntentId: { $in: [null, ''] },
      paypalOrderId: { $in: [null, ''] },
      // No reconciliation stamp: $nin over the known stamps matches
      // null/missing, without the '' literal the union type rejects.
      // ('not-paid' is a reconcile outcome, never a stored stamp.)
      // Any unknown future stamp also stays out of the trash.
      reconciliationStatus: { $nin: ['held', 'refund-failed', 'provider-error', 'refunded'] },
    }).select('_id supplier reference').lean()
    for (const draft of staleDrafts) {
      try {
        const postedPayments = await RentalPayment.countDocuments({ booking: draft._id, $or: postedStatusOr })
        if (postedPayments > 0) {
          continue
        }
        const liveInvoices = await Invoice.countDocuments({ booking: draft._id, status: { $ne: bookcarsTypes.InvoiceStatus.Voided } })
        if (liveInvoices > 0) {
          continue
        }
        const doc = await Booking.findById(draft._id)
        if (!doc || doc.deletedAt || doc.status !== bookcarsTypes.BookingStatus.Pending || doc.lifecycle !== bookcarsTypes.ContractLifecycle.Draft) {
          continue
        }
        applyTrash(doc, doc.supplier, 'Abandoned admin draft: untouched for 7 days (auto-trash)')
        if (!(await persistTrash(Booking, doc))) {
          continue
        }
        summary.abandonedDraftsTrashed += 1
        logger.info(`[checkoutSweeper] Abandoned admin draft ${draft._id} trashed (untouched for ${env.ADMIN_DRAFT_EXPIRE_AT / 86400} days)`)
      } catch (err) {
        logger.error(`[checkoutSweeper] Abandoned-draft trash failed for booking ${draft._id}; continuing sweep`, err)
        summary.errors += 1
      }
    }
  } catch (err) {
    logger.error('[checkoutSweeper] abandoned-draft sweep failed', err)
    summary.errors += 1
  }
  // R3-13 — prune the de-noise set to this pass's holds, so a booking
  // that stops being held drops out and a later re-hold logs error
  // again (fresh signal), while a continuously-held booking stays
  // at warn.
  for (const key of [...heldAlreadyLogged]) {
    if (!heldThisPass.has(key)) {
      heldAlreadyLogged.delete(key)
    }
  }
  // R13-SEC-04 + R32 (gap-hunt #2) — sweep expired temp uploads
  // from EVERY temp store (licences by capability expiry, the
  // other five CDN temp dirs + prefixed tmpdir leaks by 72 h age;
  // referenced files are never deleted) on the same 15-minute
  // tick. The sweep is best-effort and never fails the pass: it
  // logs its own errors and returns zero counts on failure.
  try {
    const swept = await sweepExpiredTempUploads()
    summary.tempLicensesSwept = swept.byKind.licenses
    summary.tempUploadsSwept = swept.total
  } catch (err) {
    logger.error('[checkoutSweeper] temp-upload sweep failed', err)
    summary.errors += 1
  }
  // R33 (gap-hunt #1) - health watchdog on the same tick: backup
  // stale/missing, disk low and production mail catcher/missing
  // mail the owner (BC_HEALTH_ALERT_EMAIL override) once per state
  // per 24 h, with a recovery mail on fix. Production-only by
  // default, best-effort: a watchdog failure never fails the sweep.
  try {
    const watchdog = await runHealthWatchdogTick(now)
    summary.healthAlerts = watchdog.alerts.length
    summary.healthRecoveries = watchdog.recoveries.length
  } catch (err) {
    logger.error('[checkoutSweeper] health watchdog tick failed', err)
    summary.errors += 1
  }
  // R36 (gap-hunt #3) - waitlist expiry + the ONE abandoned
  // reminder on the same tick. An abandoned entry whose contact
  // has since booked the same car is expired silently instead of
  // reminded (they finished checkout). Best-effort like the
  // watchdog: never fails the sweep.
  try {
    summary.waitlistExpired = await expireWaitlistEntries(now)
    summary.abandonedReminders = await sendDueAbandonedReminders(now, async (entry) => {
      if (!entry.car || entry.contactType !== 'email') {
        return false
      }
      const driver = await User.findOne({ email: entry.contact }).select('_id').lean()
      if (!driver) {
        return false
      }
      const booked = await Booking.exists({
        driver: driver._id,
        car: entry.car as mongoose.Types.ObjectId,
        createdAt: { $gt: entry.createdAt || new Date(0) },
        status: { $nin: [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void] },
        deletedAt: null,
      })
      return !!booked
    })
  } catch (err) {
    logger.error('[checkoutSweeper] waitlist tick failed', err)
    summary.errors += 1
  }
  if (summary.checked > 0 || summary.expiredHolds > 0 || summary.abandonedDraftsTrashed > 0 || summary.tempUploadsSwept > 0 || summary.healthAlerts > 0 || summary.healthRecoveries > 0 || summary.waitlistExpired > 0 || summary.abandonedReminders > 0 || summary.errors > 0) {
    logger.info(`[checkoutSweeper] sweep finished: ${JSON.stringify(summary)}`)
  }
  return summary
}

/**
 * R3-01 — tell the agency a fully-paid booking was held for manual
 * review. Best effort, log-and-continue: a failing notifier must never
 * break the sweep (same rule as the hold-expiry notice below).
 * In-app notification to the owner + active staff (with a View button
 * to the booking via subjectType 'booking'), email to the owner only
 * (weekly-recap pattern). The hold notification is the alert that the
 * booking is in the paid-unconfirmed review queue (R4-02 / R3-01
 * follow-on: Void holds are served there with a retry button).
 * Fires once per hold cycle: the TTL-defusing extension
 * drops the booking out of the sweep queries until the new deadline.
 */
const notifyHeldForReview = async (
  hold: { _id: mongoose.Types.ObjectId, supplier?: mongoose.Types.ObjectId | string, reference?: string },
  reviewUntil: Date,
): Promise<void> => {
  try {
    if (!hold.supplier) {
      logger.error(`[checkoutSweeper] Cannot notify held-for-review for booking ${hold._id}: no supplier`)
      return
    }
    const recipients = await resolveReminderRecipients(String(hold.supplier))
    if (recipients.length === 0) {
      logger.error(`[checkoutSweeper] Cannot notify held-for-review for booking ${hold._id}: no agency recipients`)
      return
    }
    const reference = hold.reference || String(hold._id)
    const deadline = reviewUntil.toISOString().slice(0, 10)
    for (const recipient of recipients) {
      const message = `${tFor(recipient.language, 'BOOKING_HELD_FOR_REVIEW_SUBJECT_PART1')}${reference}${tFor(recipient.language, 'BOOKING_HELD_FOR_REVIEW_SUBJECT_PART2')}`
      // R6-28 — the in-app send rides the delivery log (claim first,
      // so the chase history on the receivable row can see it): the
      // dedupe key is per review window, so a re-hold after the
      // window lapses notifies again.
      await deliverNotification(String(hold.supplier), {
        templateKey: 'auto.holdReview' as bookcarsTypes.NotificationTemplateKey,
        subjectType: 'booking',
        subjectId: String(hold._id),
        dedupeKey: `held-review:${hold._id}:${reviewUntil.toISOString()}`,
        channel: 'inApp',
        recipient: recipient._id,
        subject: message,
        body: message,
      }, async () => { await createInAppNotification(recipient._id, message, { subjectType: 'booking', subjectId: String(hold._id), booking: hold._id }) })
    }
    const owner = recipients[0]
    if (!owner?.email) {
      logger.error(`[checkoutSweeper] Held-for-review email skipped for booking ${hold._id}: owner has no email`)
      return
    }
    const subject = `${tFor(owner.language, 'BOOKING_HELD_FOR_REVIEW_SUBJECT_PART1')}${reference}${tFor(owner.language, 'BOOKING_HELD_FOR_REVIEW_SUBJECT_PART2')}`
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: owner.email,
      subject,
      html: `<p ${emailParagraphAttrs(owner.language)}>
    ${tFor(owner.language, 'HELLO')}${escapeHtml(owner.fullName)},<br><br>
    ${tFor(owner.language, 'BOOKING_HELD_FOR_REVIEW_EMAIL_PART1')}${escapeHtml(reference)}${tFor(owner.language, 'BOOKING_HELD_FOR_REVIEW_EMAIL_PART2')}${escapeHtml(deadline)}${tFor(owner.language, 'BOOKING_HELD_FOR_REVIEW_EMAIL_PART3')}<br><br>
    ${tFor(owner.language, 'REGARDS')}<br>
    </p>`,
    }
    await mailHelper.sendMail(mailOptions)
  } catch (err) {
    logger.error(`[checkoutSweeper] Held-for-review notice failed for booking ${hold._id}`, err)
  }
}

/**
 * R4-01 - tell the agency a paid booking's refund failed. Best effort,
 * log-and-continue (same rule as notifyHeldForReview). In-app notification
 * to the owner + active staff (View button to the booking), email to the
 * owner only. Carries the booking reference, the amount taken
 * (financialSnapshot.amountDueNowInPaymentCurrency), the reconcile detail,
 * and the review deadline. Fires once per hold cycle: the TTL-defusing
 * extension drops the booking out of the sweep queries until the new deadline.
 */
const notifyRefundFailed = async (
  booking: { _id: mongoose.Types.ObjectId, supplier?: mongoose.Types.ObjectId | string, reference?: string, financialSnapshot?: { amountDueNowInPaymentCurrency?: number, paymentCurrency?: string } },
  reviewUntil: Date,
  detail?: string,
): Promise<void> => {
  try {
    if (!booking.supplier) {
      logger.error(`[checkoutSweeper] Cannot notify refund-failed for booking ${booking._id}: no supplier`)
      return
    }
    const recipients = await resolveReminderRecipients(String(booking.supplier))
    if (recipients.length === 0) {
      logger.error(`[checkoutSweeper] Cannot notify refund-failed for booking ${booking._id}: no agency recipients`)
      return
    }
    const reference = booking.reference || String(booking._id)
    const deadline = reviewUntil.toISOString().slice(0, 10)
    const amount = booking.financialSnapshot?.amountDueNowInPaymentCurrency
    const currency = booking.financialSnapshot?.paymentCurrency
    const amountText = typeof amount === 'number' && currency ? `${amount} ${currency}` : 'unknown amount'
    const reason = detail || 'The payment refund requires support review'
    for (const recipient of recipients) {
      const message = `${tFor(recipient.language, 'BOOKING_REFUND_FAILED_SUBJECT_PART1')}${reference}${tFor(recipient.language, 'BOOKING_REFUND_FAILED_SUBJECT_PART2')}`
      // R6-28 — same delivery-log claim as the held-for-review
      // notice (dedupe per review window).
      await deliverNotification(String(booking.supplier), {
        templateKey: 'auto.holdReview' as bookcarsTypes.NotificationTemplateKey,
        subjectType: 'booking',
        subjectId: String(booking._id),
        dedupeKey: `refund-failed:${booking._id}:${reviewUntil.toISOString()}`,
        channel: 'inApp',
        recipient: recipient._id,
        subject: message,
        body: message,
      }, async () => { await createInAppNotification(recipient._id, message, { subjectType: 'booking', subjectId: String(booking._id), booking: booking._id }) })
    }
    const owner = recipients[0]
    if (!owner?.email) {
      logger.error(`[checkoutSweeper] Refund-failed email skipped for booking ${booking._id}: owner has no email`)
      return
    }
    const subject = `${tFor(owner.language, 'BOOKING_REFUND_FAILED_SUBJECT_PART1')}${reference}${tFor(owner.language, 'BOOKING_REFUND_FAILED_SUBJECT_PART2')}`
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: owner.email,
      subject,
      html: `<p ${emailParagraphAttrs(owner.language)}>
    ${tFor(owner.language, 'HELLO')}${escapeHtml(owner.fullName)},<br><br>
    ${tFor(owner.language, 'BOOKING_REFUND_FAILED_EMAIL_PART1')}${escapeHtml(reference)}${tFor(owner.language, 'BOOKING_REFUND_FAILED_EMAIL_PART2')}${escapeHtml(amountText)}${tFor(owner.language, 'BOOKING_REFUND_FAILED_EMAIL_PART3')}${escapeHtml(reason)}${tFor(owner.language, 'BOOKING_REFUND_FAILED_EMAIL_PART4')}${escapeHtml(deadline)}${tFor(owner.language, 'BOOKING_REFUND_FAILED_EMAIL_PART5')}<br><br>
    ${tFor(owner.language, 'REGARDS')}<br>
    </p>`,
    }
    await mailHelper.sendMail(mailOptions)
  } catch (err) {
    logger.error(`[checkoutSweeper] Refund-failed notice failed for booking ${booking._id}`, err)
  }
}

/**
 * R4-03 - tell the agency a booking was preserved because the payment
 * provider could not be reached. Best effort, log-and-continue. Same
 * recipients and shape as notifyHeldForReview (in-app to owner + active
 * staff, email to the owner only). Fires at most once per review window:
 * the defusing extension drops the booking out of the sweep query until
 * the new deadline.
 */
const notifyProviderUnreachable = async (
  booking: { _id: mongoose.Types.ObjectId, supplier?: mongoose.Types.ObjectId | string, reference?: string },
  reviewUntil: Date,
  detail: string,
): Promise<void> => {
  try {
    if (!booking.supplier) {
      logger.error(`[checkoutSweeper] Cannot notify provider-unreachable for booking ${booking._id}: no supplier`)
      return
    }
    const recipients = await resolveReminderRecipients(String(booking.supplier))
    if (recipients.length === 0) {
      logger.error(`[checkoutSweeper] Cannot notify provider-unreachable for booking ${booking._id}: no agency recipients`)
      return
    }
    const reference = booking.reference || String(booking._id)
    const deadline = reviewUntil.toISOString().slice(0, 10)
    for (const recipient of recipients) {
      const message = `${tFor(recipient.language, 'BOOKING_PROVIDER_UNREACHABLE_SUBJECT_PART1')}${reference}${tFor(recipient.language, 'BOOKING_PROVIDER_UNREACHABLE_SUBJECT_PART2')}`
      // R6-28 — same delivery-log claim as the held-for-review
      // notice (dedupe per review window).
      await deliverNotification(String(booking.supplier), {
        templateKey: 'auto.holdReview' as bookcarsTypes.NotificationTemplateKey,
        subjectType: 'booking',
        subjectId: String(booking._id),
        dedupeKey: `provider-unreachable:${booking._id}:${reviewUntil.toISOString()}`,
        channel: 'inApp',
        recipient: recipient._id,
        subject: message,
        body: message,
      }, async () => { await createInAppNotification(recipient._id, message, { subjectType: 'booking', subjectId: String(booking._id), booking: booking._id }) })
    }
    const owner = recipients[0]
    if (!owner?.email) {
      logger.error(`[checkoutSweeper] Provider-unreachable email skipped for booking ${booking._id}: owner has no email`)
      return
    }
    const subject = `${tFor(owner.language, 'BOOKING_PROVIDER_UNREACHABLE_SUBJECT_PART1')}${reference}${tFor(owner.language, 'BOOKING_PROVIDER_UNREACHABLE_SUBJECT_PART2')}`
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: owner.email,
      subject,
      html: `<p ${emailParagraphAttrs(owner.language)}>
    ${tFor(owner.language, 'HELLO')}${escapeHtml(owner.fullName)},<br><br>
    ${tFor(owner.language, 'BOOKING_PROVIDER_UNREACHABLE_EMAIL_PART1')}${escapeHtml(reference)}${tFor(owner.language, 'BOOKING_PROVIDER_UNREACHABLE_EMAIL_PART2')}${escapeHtml(detail)}${tFor(owner.language, 'BOOKING_PROVIDER_UNREACHABLE_EMAIL_PART3')}${escapeHtml(deadline)}${tFor(owner.language, 'BOOKING_PROVIDER_UNREACHABLE_EMAIL_PART4')}<br><br>
    ${tFor(owner.language, 'REGARDS')}<br>
    </p>`,
    }
    await mailHelper.sendMail(mailOptions)
  } catch (err) {
    logger.error(`[checkoutSweeper] Provider-unreachable notice failed for booking ${booking._id}`, err)
  }
}

/**
 * GAP-C1/M1 — tell the customer their pay-later hold expired. Best
 * effort, log-and-continue: a failing mailer must never break the
 * sweep (same rule as the pay-later confirmation email in checkout).
 * Writes the in-app notification row for the driver and sends the
 * email in the driver's language.
 */
const notifyHoldExpired = async (hold: { _id: mongoose.Types.ObjectId, driver: mongoose.Types.ObjectId, reference?: string }): Promise<void> => {
  try {
    const driver = await User.findById(hold.driver).select('fullName email language').lean()
    if (!driver || !driver.email) {
      logger.error(`[checkoutSweeper] Cannot notify hold expiry for booking ${hold._id}: driver not found`)
      return
    }
    const message = `${tFor(driver.language, 'BOOKING_HOLD_EXPIRED_SUBJECT_PART1')}${hold._id} ${tFor(driver.language, 'BOOKING_HOLD_EXPIRED_SUBJECT_PART2')}`
    const notification = new Notification({
      user: driver._id,
      message,
      booking: hold._id,
    })
    await notification.save()
    // R24 (gap-hunt #9) - atomic $inc upsert (see reminderNotify).
    await incrementNotificationCounter(driver._id)
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: driver.email,
      subject: message,
      html: `<p ${emailParagraphAttrs(driver.language)}>
    ${tFor(driver.language, 'HELLO')}${escapeHtml(driver.fullName)},<br><br>
    ${tFor(driver.language, 'BOOKING_HOLD_EXPIRED_PART1')}${escapeHtml(hold.reference || hold._id)}${tFor(driver.language, 'BOOKING_HOLD_EXPIRED_PART2')}${escapeHtml(env.FRONTEND_HOST)}<br><br>
    ${tFor(driver.language, 'REGARDS')}<br>
    </p>`,
    }
    await mailHelper.sendMail(mailOptions)
  } catch (err) {
    logger.error(`[checkoutSweeper] Hold-expiry notice failed for booking ${hold._id}`, err)
  }
}

let timer: NodeJS.Timeout | null = null

// R13-ROB-08 - a sweep can outlast the 15-minute tick (slow provider
// calls), so a bare setInterval could run two sweeps concurrently and
// reconcile the same booking twice. The tick is skipped while one is
// running; the per-booking idempotency keys remain the second line of
// defence. The same guard wraps the reminder scheduler 60 s tick.
const guardedCheckoutSweep = createNonOverlappingTick(
  () => runCheckoutSweep(),
  () => logger.warn('[checkoutSweeper] Tick skipped: previous sweep still running'),
)

export const startCheckoutSweeper = (): NodeJS.Timeout | null => {
  if (process.env.BC_CHECKOUT_SWEEPER === 'off') {
    logger.info('[checkoutSweeper] disabled via BC_CHECKOUT_SWEEPER=off')
    return null
  }
  if (timer) {
    return timer
  }
  // One immediate tick so paid-but-unfinalised bookings left behind by a
  // restart (or from before this release) reconcile without waiting a
  // full interval; then the steady 15-minute cadence.
  void guardedCheckoutSweep()
  timer = setInterval(() => {
    void guardedCheckoutSweep()
  }, CHECKOUT_SWEEPER_TICK_MS)
  timer.unref()
  logger.info('[checkoutSweeper] started (15m tick)')
  return timer
}

export const stopCheckoutSweeper = (): void => {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
