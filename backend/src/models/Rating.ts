import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'

/**
 * PS-03 (D4) — post-reservation rating. One rating per booking, left by
 * the guest after the rental ends. The car's aggregate (rating /
 * ratingCount) is recomputed from these rows only — never invented, never
 * seeded — and the frontend shows stars only when ratingCount > 0.
 */
const ratingSchema = new Schema<env.Rating>(
  {
    booking: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'Booking',
    },
    car: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'Car',
    },
    driver: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    stars: {
      type: Number,
      required: [true, "can't be blank"],
      min: 1,
      max: 5,
      validate: {
        validator: Number.isInteger,
        message: '{VALUE} is not an integer',
      },
    },
    comment: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'Rating',
  },
)

// Indexes live here only (never `index: true` on the fields — a duplicate
// definition makes MongoDB drop the unique option on the booking index).
// One rating per booking: a second submit is a 409, never a second row.
ratingSchema.index({ booking: 1 }, { unique: true })
ratingSchema.index({ car: 1, createdAt: -1 })

const Rating = model<env.Rating>('Rating', ratingSchema)

export default Rating
