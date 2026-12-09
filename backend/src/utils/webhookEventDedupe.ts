import ProcessedWebhookEvent from '../models/ProcessedWebhookEvent'
import * as logger from './logger'

/**
 * R13-ROB-09 - durable record of processed Stripe webhook event ids.
 *
 * The webhook used to rely entirely on the booking state + provider
 * idempotency keys, which give exactly-once *effects* but leave a
 * residual race: two deliveries of the same event running
 * concurrently, before either finalises, can both pass the state
 * guard. The fix is a claim-then-process record: the handler inserts
 * the event id right after signature verification, and the UNIQUE
 * index on `eventId` makes the second concurrent delivery fail with
 * E11000, so it is acked 200 without re-running the money effects.
 *
 * Crash safety: a claim is only a *fresh* duplicate while it is
 * young. If the claiming handler crashed mid-processing (or returned
 * 500 without releasing), the row would otherwise swallow every
 * redelivery for the 7-day TTL. So a claim older than
 * STALE_CLAIM_MS is reclaimed: the redelivery deletes that exact row
 * and inserts a fresh claim. A genuinely slow handler (over 10
 * minutes) could theoretically be reclaimed too, but webhook
 * processing takes seconds, and the booking state + provider
 * idempotency keys still guard the money effects in that case.
 *
 * Failure mode: if the dedupe insert itself fails for a non-duplicate
 * reason (database blip), the webhook proceeds without the dedupe
 * record rather than failing the delivery - the state guards below
 * still protect the money. The failure is logged loudly.
 */
const STALE_CLAIM_MS = 10 * 60 * 1000

type InsertOutcome = 'claimed' | 'duplicate' | 'error'

const tryInsertClaim = async (eventId: string, eventType: string): Promise<InsertOutcome> => {
  try {
    await ProcessedWebhookEvent.create({ eventId, eventType, receivedAt: new Date() })
    return 'claimed'
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      return 'duplicate'
    }
    return 'error'
  }
}

/**
 * Claims a webhook event id for processing.
 *
 * @returns `true` when this delivery owns the event (or when the
 * dedupe layer itself failed, in which case processing continues
 * without the record); `false` when another live delivery already
 * owns it and this one must be acked as a duplicate.
 */
export const claimProcessedWebhookEvent = async (eventId: string, eventType: string): Promise<boolean> => {
  const first = await tryInsertClaim(eventId, eventType)
  if (first === 'claimed') {
    return true
  }
  if (first === 'error') {
    logger.warn(`[stripe.webhook] Could not record processed event ${eventId}; continuing without dedupe`)
    return true
  }
  // Duplicate key: another delivery already claimed this event.
  const existing = await ProcessedWebhookEvent.findOne({ eventId }).lean()
  if (!existing) {
    // The claim vanished between the insert and the lookup (a failed
    // delivery released it); try once more to claim it ourselves.
    const retry = await tryInsertClaim(eventId, eventType)
    return retry !== 'duplicate'
  }
  if (Date.now() - new Date(existing.receivedAt).getTime() <= STALE_CLAIM_MS) {
    return false
  }
  // Stale claim (crashed handler): reclaim it. The delete is scoped
  // to the exact row read, so two concurrent reclaimers cannot both
  // win - the loser re-reads a fresh claim and returns false.
  const reclaimed = await ProcessedWebhookEvent.deleteOne({ eventId, receivedAt: existing.receivedAt })
  if (reclaimed.deletedCount !== 1) {
    return false
  }
  const second = await tryInsertClaim(eventId, eventType)
  if (second === 'error') {
    logger.warn(`[stripe.webhook] Could not record processed event ${eventId} after reclaim; continuing without dedupe`)
    return true
  }
  return second === 'claimed'
}

/**
 * Releases a claim so a redelivery can claim the event again. Called
 * only on the failure paths (500 / refund-failed), where Stripe will
 * redeliver; on success the row stays as the durable processed
 * record. Best effort: a failed release is logged, and the stale
 * claim is reclaimed by a later redelivery after STALE_CLAIM_MS.
 */
export const releaseProcessedWebhookEvent = async (eventId: string): Promise<void> => {
  try {
    await ProcessedWebhookEvent.deleteOne({ eventId })
  } catch (err) {
    logger.warn(`[stripe.webhook] Could not release processed-event claim ${eventId}`, err)
  }
}
