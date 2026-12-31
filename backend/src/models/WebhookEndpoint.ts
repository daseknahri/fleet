import { Schema, model, type Document, type Types } from 'mongoose'
import { WEBHOOK_EVENTS, type WebhookEvent } from '../utils/outboundApi'

/**
 * R36 (gap-hunt #7) - outbound webhook endpoint, Owner-managed.
 * The signing secret is shown once at creation; only its SHA-256
 * hash is stored and that hash is the HMAC key (see
 * utils/outboundApi for the verification recipe). The URL passed
 * the SSRF guard at create/update and is re-checked at delivery.
 */
export interface WebhookEndpointDoc extends Document {
  supplier: Types.ObjectId
  url: string
  events: WebhookEvent[]
  secretHash: string
  active: boolean
  createdBy: Types.ObjectId
  lastDeliveryAt?: Date
  lastDeliveryStatus?: string
  createdAt: Date
  updatedAt: Date
}

const webhookEndpointSchema = new Schema<WebhookEndpointDoc>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'User',
      index: true,
    },
    url: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    events: {
      type: [String],
      required: true,
      enum: [...WEBHOOK_EVENTS],
      validate: {
        validator: (value: string[]) => value.length > 0,
        message: 'at least one event is required',
      },
    },
    secretHash: {
      type: String,
      required: true,
      select: false,
    },
    active: {
      type: Boolean,
      default: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'User',
    },
    lastDeliveryAt: { type: Date },
    lastDeliveryStatus: { type: String, maxlength: 40 },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'WebhookEndpoint',
  },
)

webhookEndpointSchema.index({ supplier: 1, active: 1 })

const WebhookEndpoint = model<WebhookEndpointDoc>('WebhookEndpoint', webhookEndpointSchema)

export default WebhookEndpoint
