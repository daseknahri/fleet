import { Schema, model } from 'mongoose'

/**
 * Full-SAAS gap hunt 2026-12-24 (Track A) — append-only client credit
 * ledger. Grant on overpaid-credit disposition (idempotent per source
 * booking via the unique partial index on idempotencyKey), apply on a
 * later booking, refund back to the client. Balance is derived in
 * utils/clientCredit, never stored.
 */
const schema = new Schema({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  client: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  kind: { type: String, required: true, enum: ['grant', 'apply', 'refund', 'expire'], index: true },
  amount: { type: Number, required: true, min: 0.01 },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3, default: 'MAD' },
  sourceBooking: { type: Schema.Types.ObjectId, ref: 'Booking', index: true },
  appliedBooking: { type: Schema.Types.ObjectId, ref: 'Booking', index: true },
  reason: { type: String, maxlength: 1000, trim: true },
  recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  idempotencyKey: { type: String, maxlength: 200, trim: true },
}, { timestamps: true, strict: true, collection: 'ClientCredit' })

schema.index({ idempotencyKey: 1 }, { unique: true, sparse: true })
schema.index({ supplier: 1, client: 1, currency: 1, createdAt: 1 })

export default model('ClientCredit', schema)
