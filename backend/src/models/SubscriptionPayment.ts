import { Schema, model } from 'mongoose'

/**
 * Commercial P0 — manual cash/transfer ledger for the platform
 * subscription. Append-only by API design (no update/delete route):
 * a correction is a new record with a note, never a silent edit.
 */
const schema = new Schema({
  subscription: { type: Schema.Types.ObjectId, required: true, ref: 'PlatformSubscription', index: true },
  invoice: { type: Schema.Types.ObjectId, ref: 'SubscriptionInvoice', index: true },
  amount: { type: Number, required: true, min: 0.01, max: 1000000 },
  currency: { type: String, trim: true, maxlength: 8, default: 'MAD' },
  method: {
    type: String,
    enum: ['cash', 'transfer', 'other'],
    default: 'cash',
  },
  receivedAt: { type: Date, required: true },
  reference: { type: String, trim: true, maxlength: 120 },
  note: { type: String, trim: true, maxlength: 1000 },
  recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  idempotencyKey: { type: String, trim: true, maxlength: 120 },
}, { timestamps: true, strict: true, collection: 'SubscriptionPayment' })

schema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } }, name: 'subscriptionpayment_idempotency_unique' },
)

export default model('SubscriptionPayment', schema)
