import { Schema, model } from 'mongoose'

/**
 * R36 money growth — agency extras catalogue item (child seat,
 * GPS, roof box...). `stock` absent/null = unlimited; when set,
 * overlapping live bookings may not reserve more than the stock
 * (checked under the per-extra lock in utils/pricingCatalog.ts).
 */
const rentalExtraSchema = new Schema(
  {
    supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    name: {
      fr: { type: String, trim: true, maxlength: 120 },
      ar: { type: String, trim: true, maxlength: 120 },
      en: { type: String, trim: true, maxlength: 120 },
      es: { type: String, trim: true, maxlength: 120 },
    },
    price: { type: Number, required: true, min: 0 },
    pricingMode: { type: String, required: true, enum: ['perDay', 'perRental'], default: 'perDay' },
    stock: { type: Number, min: 0 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, strict: true, collection: 'RentalExtra' },
)

rentalExtraSchema.index({ supplier: 1, active: 1 })

export default model('RentalExtra', rentalExtraSchema)
