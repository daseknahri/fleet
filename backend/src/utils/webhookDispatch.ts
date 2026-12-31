import { randomUUID } from 'node:crypto'
import WebhookEndpoint from '../models/WebhookEndpoint'
import WebhookDelivery, { type WebhookDeliveryDoc } from '../models/WebhookDelivery'
import * as logger from './logger'
import { createNonOverlappingTick } from './nonOverlappingTick'
import {
  MAX_WEBHOOK_ATTEMPTS,
  signWebhookPayload,
  validateWebhookUrl,
  webhookBackoffMs,
  type WebhookEvent,
} from './outboundApi'

/**
 * R36 (gap-hunt #7) - outbound webhook emission + delivery.
 *
 * emitWebhookEvent is fire-and-forget from the Booking /
 * RentalPayment model hooks: it must NEVER fail or slow the
 * money/booking write that triggered it, so every failure is
 * caught and logged, and the common case (no endpoint configured
 * on the copy) is one cached existence check, not a query per
 * save. The cache is invalidated by the endpoint CRUD controller.
 *
 * Delivery: immediate first attempt, then the scheduler tick
 * (started only from index.ts, like reminders) retries due rows
 * with backoff until MAX_WEBHOOK_ATTEMPTS, then dead-letters
 * visibly (status 'failed', readable in the delivery log).
 * The SSRF guard re-runs before every attempt; redirects are
 * refused (a 3xx to a private address must not be followed).
 * Residual: DNS is checked, then fetch resolves again - a
 * rebinding attacker controlling the endpoint's DNS could race
 * that window. Pinning the validated address needs a custom
 * agent; recorded as a known residual in the lane record, the
 * practical exposure is bounded by HTTPS certificate validation
 * for the public hostname.
 */

export type WebhookFetch = (url: string, init: {
  method: string
  headers: Record<string, string>
  body: string
  redirect: 'manual'
  signal: AbortSignal
}) => Promise<{ status: number }>

const defaultFetch: WebhookFetch = async (url, init) => {
  const response = await fetch(url, init)
  return { status: response.status }
}

const ENDPOINT_CACHE_MS = 30_000
let endpointCache: { anyActive: boolean, checkedAt: number } | null = null

export const invalidateWebhookEndpointCache = (): void => {
  endpointCache = null
}

/** Cached existence check so model hooks stay zero-cost when nobody listens. */
export const hasActiveWebhookEndpoints = async (): Promise<boolean> => {
  const now = Date.now()
  if (endpointCache && now - endpointCache.checkedAt < ENDPOINT_CACHE_MS) {
    return endpointCache.anyActive
  }
  const exists = await WebhookEndpoint.exists({ active: true })
  endpointCache = { anyActive: !!exists, checkedAt: now }
  return endpointCache.anyActive
}

export interface EmitOptions {
  fetchFn?: WebhookFetch
  /** Skip the immediate attempt (tests / scheduler-only paths). */
  deferDelivery?: boolean
}

export const emitWebhookEvent = async (
  supplierId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
  options: EmitOptions = {},
): Promise<number> => {
  try {
    if (!(await hasActiveWebhookEndpoints())) {
      return 0
    }
    const endpoints = await WebhookEndpoint.find({
      supplier: supplierId,
      active: true,
      events: event,
    }).select('_id supplier url events active secretHash').lean()
    if (!endpoints.length) {
      return 0
    }
    const eventId = randomUUID()
    const payload = {
      id: eventId,
      type: event,
      createdAt: new Date().toISOString(),
      agencyId: supplierId,
      data,
    }
    let created = 0
    for (const endpoint of endpoints) {
      const delivery = await WebhookDelivery.create({
        supplier: supplierId,
        endpoint: endpoint._id,
        event,
        eventId,
        payload,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(),
      })
      created += 1
      if (!options.deferDelivery) {
        await attemptWebhookDelivery(delivery._id.toString(), options.fetchFn)
      }
    }
    return created
  } catch (err) {
    logger.error(`[webhookDispatch] emit ${event} failed`, err)
    return 0
  }
}

/** Fire-and-forget wrapper for model hooks: never throws, never blocks the write. */
export const emitWebhookEventInBackground = (
  supplierId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
): void => {
  void emitWebhookEvent(supplierId, event, data).catch((err) => {
    logger.error(`[webhookDispatch] background emit ${event} failed`, err)
  })
}

export interface AttemptResult {
  status: 'delivered' | 'pending' | 'failed' | 'skipped'
  attempts: number
  statusCode?: number
  error?: string
}

export const attemptWebhookDelivery = async (
  deliveryId: string,
  fetchFn: WebhookFetch = defaultFetch,
  now: Date = new Date(),
): Promise<AttemptResult> => {
  const delivery = await WebhookDelivery.findById(deliveryId)
  if (!delivery || delivery.status !== 'pending') {
    return { status: 'skipped', attempts: delivery?.attempts ?? 0 }
  }
  const endpoint = await WebhookEndpoint.findById(delivery.endpoint)
    .select('_id url active secretHash')
  if (!endpoint || !endpoint.active) {
    delivery.status = 'failed'
    delivery.lastError = 'endpoint missing or inactive'
    delivery.nextAttemptAt = undefined
    await delivery.save()
    return { status: 'failed', attempts: delivery.attempts, error: delivery.lastError }
  }

  delivery.attempts += 1
  delivery.lastAttemptAt = now

  const fail = async (error: string, statusCode?: number): Promise<AttemptResult> => {
    delivery.lastError = error.slice(0, 500)
    delivery.lastStatusCode = statusCode
    if (delivery.attempts >= MAX_WEBHOOK_ATTEMPTS) {
      delivery.status = 'failed'
      delivery.nextAttemptAt = undefined
    } else {
      delivery.status = 'pending'
      delivery.nextAttemptAt = new Date(now.getTime() + webhookBackoffMs(delivery.attempts))
    }
    await delivery.save()
    await WebhookEndpoint.updateOne(
      { _id: endpoint._id },
      { lastDeliveryAt: now, lastDeliveryStatus: delivery.status },
    ).catch(() => undefined)
    return { status: delivery.status, attempts: delivery.attempts, statusCode, error }
  }

  // SSRF re-check at delivery time: DNS may have moved since the
  // endpoint was created.
  const verdict = await validateWebhookUrl(endpoint.url)
  if (!verdict.ok) {
    return fail(`ssrf-guard: ${verdict.error}`)
  }

  const body = JSON.stringify(delivery.payload)
  const timestampSec = Math.floor(now.getTime() / 1000)
  try {
    const response = await fetchFn(verdict.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ga-event': delivery.event,
        'x-ga-delivery': delivery._id.toString(),
        'x-ga-signature': signWebhookPayload(endpoint.secretHash, body, timestampSec),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
    if (response.status >= 200 && response.status < 300) {
      delivery.status = 'delivered'
      delivery.deliveredAt = now
      delivery.lastStatusCode = response.status
      delivery.lastError = undefined
      delivery.nextAttemptAt = undefined
      await delivery.save()
      await WebhookEndpoint.updateOne(
        { _id: endpoint._id },
        { lastDeliveryAt: now, lastDeliveryStatus: 'delivered' },
      ).catch(() => undefined)
      return { status: 'delivered', attempts: delivery.attempts, statusCode: response.status }
    }
    return fail(`receiver answered HTTP ${response.status}`, response.status)
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'delivery failed')
  }
}

/** One retry pass over due pending deliveries. Never throws. */
export const runWebhookRetryTick = async (
  now: Date = new Date(),
  fetchFn: WebhookFetch = defaultFetch,
): Promise<number> => {
  try {
    const due = await WebhookDelivery.find({
      status: 'pending',
      nextAttemptAt: { $lte: now },
    }).select('_id').sort({ nextAttemptAt: 1 }).limit(50).lean()
    for (const row of due) {
      await attemptWebhookDelivery(row._id.toString(), fetchFn, now)
    }
    return due.length
  } catch (err) {
    logger.error('[webhookDispatch] retry tick failed', err)
    return 0
  }
}

export const WEBHOOK_TICK_MS = 60_000

/**
 * Started ONLY from the server entrypoint (index.ts) after the
 * database is ready - never from app.ts, so no tick fires during
 * tests. Kill-switch: BC_WEBHOOK_DISPATCH=off.
 */
export const startWebhookDispatchScheduler = (): void => {
  if ((process.env.BC_WEBHOOK_DISPATCH || '').trim().toLowerCase() === 'off') {
    logger.info('[webhookDispatch] scheduler disabled by BC_WEBHOOK_DISPATCH=off')
    return
  }
  const tick = createNonOverlappingTick(async () => {
    await runWebhookRetryTick()
  })
  const timer = setInterval(() => {
    void tick()
  }, WEBHOOK_TICK_MS)
  timer.unref()
}

export type { WebhookDeliveryDoc }
