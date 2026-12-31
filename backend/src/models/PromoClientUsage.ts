import { Schema, model } from 'mongoose'

/**
 * R36 money growth — per-client promo redemption counter. One row
 * per (promo, driver); `count` moves only by the atomic
 * conditional increments in utils/pricingCatalog.ts so the
 * per-client cap holds under concurrent checkout.
 */
const promoClientUsageSchema = new Schema(
  {
    promo: { type: Schema.Types.ObjectId, required: true, ref: 'PromoCode', index: true },
    supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    driver: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    count: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, strict: true, collection: 'PromoClientUsage' },
)

promoClientUsageSchema.index({ promo: 1, driver: 1 }, { unique: true })

export default model('PromoClientUsage', promoClientUsageSchema)
