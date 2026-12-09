import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'

/**
 * R13-ROB-09 - one recorded Stripe webhook event id. The UNIQUE index
 * on `eventId` is the concurrent-duplicate guard: the webhook handler
 * inserts the row right after signature verification, and a second
 * concurrent delivery of the same event fails with E11000 and is
 * acked 200 without re-running the money effects. Rows expire after
 * 7 days (Stripe redelivers for up to 3 days); the booking state +
 * provider idempotency keys remain the primary exactly-once guards,
 * this table only closes the concurrent-delivery race.
 *
 * The model MUST stay registered in databaseHelper's `models` list:
 * unregistered models get no indexes at boot (Mongoose autoIndex does
 * not run in this runtime), and without the unique index the claim
 * insert would never collide - see the ReminderFiring comment there.
 */
const schema = new Schema<env.ProcessedWebhookEvent>({
  eventId: { type: String, required: true },
  eventType: { type: String, required: true },
  receivedAt: { type: Date, required: true, default: Date.now },
}, { timestamps: true, strict: true, collection: 'ProcessedWebhookEvent' })

schema.index({ eventId: 1 }, { unique: true, name: 'eventId_1' })
schema.index({ receivedAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 })

export default model<env.ProcessedWebhookEvent>('ProcessedWebhookEvent', schema)
