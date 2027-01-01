import { Schema, model } from 'mongoose'

/**
 * R36 gap-hunt #11 (2027-01-01) — append-only moderation audit for
 * public reviews. Every hide (with its mandatory reason), unhide and
 * erasure attribution-strip (#6) lands here with who/when; review text
 * itself is never copied into the audit row and never edited.
 */
const reviewModerationAuditSchema = new Schema(
  {
    rating: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'Rating',
    },
    car: {
      type: Schema.Types.ObjectId,
      ref: 'Car',
    },
    supplier: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    actor: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    action: {
      type: String,
      required: [true, "can't be blank"],
      enum: ['hide', 'unhide', 'strip'],
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'ReviewModerationAudit',
  },
)

reviewModerationAuditSchema.index({ rating: 1, createdAt: -1 })
reviewModerationAuditSchema.index({ supplier: 1, createdAt: -1 })

const ReviewModerationAudit = model('ReviewModerationAudit', reviewModerationAuditSchema)

export default ReviewModerationAudit
