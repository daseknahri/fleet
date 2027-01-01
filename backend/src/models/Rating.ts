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
    // R36 gap-hunt #11 (2027-01-01) — public-review moderation.
    // Default state is published; hiding requires a reason and is
    // audit-logged (ReviewModerationAudit). The comment text itself
    // is never edited by moderation. Hidden rows still count in the
    // car's stored rating/ratingCount; only the public header
    // recomputes over the visible set.
    hiddenAt: {
      type: Date,
    },
    hiddenBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    hiddenReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    // Erasure interplay (#6): when set, public attribution (first
    // name) and the free text are stripped; stars are kept for
    // aggregate integrity.
    attributionStrippedAt: {
      type: Date,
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
