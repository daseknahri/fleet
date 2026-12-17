import { Schema, model } from 'mongoose'

/**
 * Commercial P0 — per-deployment licence state (copy-per-client).
 * One row per deployment (the agency using this stack). The platform
 * admin creates/updates it; the agency reads it. Money is collected
 * manually (cash/transfer) and recorded in SubscriptionPayment.
 */
const schema = new Schema({
  supplier: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  planName: { type: String, trim: true, maxlength: 80, default: 'founding' },
  status: {
    type: String,
    enum: ['trial', 'active', 'grace', 'paused', 'suspended', 'cancelled'],
    default: 'trial',
    index: true,
  },
  monthlyAmount: { type: Number, required: true, min: 0, max: 1000000 },
  setupAmount: { type: Number, required: true, min: 0, max: 1000000 },
  currency: { type: String, trim: true, maxlength: 8, default: 'MAD' },
  trialEndsAt: { type: Date },
  currentPeriodStart: { type: Date },
  currentPeriodEnd: { type: Date },
  nextDueAt: { type: Date },
  graceEndsAt: { type: Date },
  setupPaidAt: { type: Date },
  pausedAt: { type: Date },
  suspendedAt: { type: Date },
  cancelledAt: { type: Date },
  lastDunningAt: { type: Date },
  lastDunningStage: { type: String, trim: true, maxlength: 40 },
  notes: { type: String, trim: true, maxlength: 2000 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true, strict: true, collection: 'PlatformSubscription' })

export default model('PlatformSubscription', schema)
