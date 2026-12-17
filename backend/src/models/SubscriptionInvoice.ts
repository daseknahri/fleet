import { Schema, model } from 'mongoose'

/**
 * Commercial P0 — SaaS subscription invoice record (platform ->
 * agency). Entity/agency snapshots are frozen at issue time. When
 * the invoicing entity env placeholders are still empty the record
 * is honest about it (entityComplete=false) instead of inventing an
 * ICE/RC/IF: it is a billing record, not yet a fiscal document.
 */
const schema = new Schema({
  subscription: { type: Schema.Types.ObjectId, required: true, ref: 'PlatformSubscription', index: true },
  number: { type: String, required: true, trim: true, unique: true },
  status: {
    type: String,
    enum: ['issued', 'paid', 'overdue', 'void'],
    default: 'issued',
    index: true,
  },
  periodStart: { type: Date, required: true },
  periodEnd: { type: Date, required: true },
  dueAt: { type: Date, required: true },
  monthlyAmount: { type: Number, required: true, min: 0 },
  setupAmount: { type: Number, required: true, min: 0, default: 0 },
  totalAmount: { type: Number, required: true, min: 0 },
  paidAmount: { type: Number, required: true, min: 0, default: 0 },
  currency: { type: String, trim: true, maxlength: 8, default: 'MAD' },
  issuedAt: { type: Date, required: true },
  paidAt: { type: Date },
  entityComplete: { type: Boolean, default: false },
  entitySnapshot: {
    name: { type: String, trim: true, maxlength: 200 },
    ice: { type: String, trim: true, maxlength: 40 },
    registreCommerce: { type: String, trim: true, maxlength: 40 },
    identifiantFiscal: { type: String, trim: true, maxlength: 40 },
    patente: { type: String, trim: true, maxlength: 40 },
    address: { type: String, trim: true, maxlength: 400 },
    city: { type: String, trim: true, maxlength: 100 },
  },
  agencySnapshot: {
    name: { type: String, trim: true, maxlength: 200 },
    email: { type: String, trim: true, maxlength: 200 },
    ice: { type: String, trim: true, maxlength: 40 },
  },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  // Hardening loop 17 Dec: one stable key per issue intent (admin UI);
  // a retry after a lost response replays instead of double-issuing.
  idempotencyKey: { type: String, trim: true, maxlength: 120 },
}, { timestamps: true, strict: true, collection: 'SubscriptionInvoice' })

schema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } }, name: 'subscriptioninvoice_idempotency_unique' },
)

export default model('SubscriptionInvoice', schema)
