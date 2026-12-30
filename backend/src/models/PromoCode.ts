import { Schema, model } from 'mongoose'

/**
 * R36 money growth — agency promo code. `usageCount` is only ever
 * moved by the atomic conditional increments in
 * utils/pricingCatalog.ts (cap check + increment in one
 * findOneAndUpdate), never by read-modify-write.
 */
const promoCodeSchema = new Schema(
  {
    supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
    kind: { type: String, required: true, enum: ['percent', 'fixed'] },
    value: { type: Number, required: true, min: 0 },
    active: { type: Boolean, default: true },
    validFrom: { type: Date },
    validTo: { type: Date },
    usageCap: { type: Number, min: 1 },
    perClientCap: { type: Number, min: 1 },
    usageCount: { type: Number, default: 0, min: 0 },
    minDays: { type: Number, min: 1 },
    minAmount: { type: Number, min: 0 },
    carIds: [{ type: Schema.Types.ObjectId, ref: 'Car' }],
    categories: [{ type: String, maxlength: 40 }],
  },
  { timestamps: true, strict: true, collection: 'PromoCode' },
)

promoCodeSchema.index({ supplier: 1, code: 1 }, { unique: true })

export default model('PromoCode', promoCodeSchema)
