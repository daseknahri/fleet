import { Schema, model, type Document, type Types } from 'mongoose'
import { WEBHOOK_EVENTS, type WebhookEvent } from '../utils/outboundApi'

/**
 * R36 (gap-hunt #7) - one outbound webhook delivery: the durable
 * log + retry queue in one row. Created pending when an event
 * fires, attempted immediately, then retried with backoff by the
 * scheduler tick (utils/webhookDispatch) until delivered or
 * dead-lettered (status 'failed' after MAX_WEBHOOK_ATTEMPTS).
 * The payload is the exact JSON body that was/will be signed, so
 * the owner can see precisely what left the copy. Payloads carry
 * summaries only - no identity documents, no bank details, no
 * private document URLs (utils/outboundApi mappers).
 */
export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed'

export interface WebhookDeliveryDoc extends Document {
  supplier: Types.ObjectId
  endpoint: Types.ObjectId
  event: WebhookEvent
  eventId: string
  payload: Record<string, unknown>
  status: WebhookDeliveryStatus
  attempts: number
  nextAttemptAt?: Date
  lastAttemptAt?: Date
  lastStatusCode?: number
  lastError?: string
  deliveredAt?: Date
  createdAt: Date
  updatedAt: Date
}

const webhookDeliverySchema = new Schema<WebhookDeliveryDoc>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'User',
      index: true,
    },
    endpoint: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'WebhookEndpoint',
      index: true,
    },
    event: {
      type: String,
      required: true,
      enum: [...WEBHOOK_EVENTS],
    },
    // Stable per logical event (shared by every endpoint that
    // receives it) so receivers can dedupe redeliveries.
    eventId: {
      type: String,
      required: true,
      index: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },
    status: {
      type: String,
      required: true,
      enum: ['pending', 'delivered', 'failed'],
      default: 'pending',
    },
    attempts: {
      type: Number,
      default: 0,
    },
    nextAttemptAt: { type: Date },
    lastAttemptAt: { type: Date },
    lastStatusCode: { type: Number },
    lastError: { type: String, maxlength: 500 },
    deliveredAt: { type: Date },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'WebhookDelivery',
  },
)

// Retry tick scan + owner delivery log, newest first.
webhookDeliverySchema.index({ status: 1, nextAttemptAt: 1 })
webhookDeliverySchema.index({ supplier: 1, createdAt: -1 })

const WebhookDelivery = model<WebhookDeliveryDoc>('WebhookDelivery', webhookDeliverySchema)

export default WebhookDelivery
