import { Schema, model, Document, Types } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'

/**
 * Guided QR inspection media staging.
 *
 * A phone upload (public capability token, no login) lands here first,
 * bound to booking + inspection leg + guided slot. When staff saves
 * that inspection, pending rows are merged into it server-side and
 * stamped `attachedInspection` — the operator never re-uploads or
 * copies filenames. If the inspection already exists, the upload
 * attaches to it immediately. Rows are evidence metadata only; the
 * bytes live in the private contracts store like every contract file.
 */
export interface InspectionMediaUploadDoc extends Document {
  supplier: Types.ObjectId
  booking: Types.ObjectId
  type: bookcarsTypes.InspectionType
  kind: 'photo' | 'video'
  slot?: bookcarsTypes.InspectionPhotoSlot
  file: string
  sizeBytes: number
  /** sha256 of the bytes: a re-sent identical file is one proof. */
  contentHash?: string
  /** Who filmed it: the QR phone link (no login) - audit trail. */
  source?: 'qr'
  attachedInspection?: Types.ObjectId
  createdAt: Date
  updatedAt: Date
}

const schema = new Schema<InspectionMediaUploadDoc>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  booking: { type: Schema.Types.ObjectId, required: true, ref: 'Booking', index: true },
  type: { type: String, required: true, enum: Object.values(bookcarsTypes.InspectionType) },
  kind: { type: String, required: true, enum: ['photo', 'video'] },
  slot: { type: String, enum: Object.values(bookcarsTypes.InspectionPhotoSlot) },
  file: { type: String, required: true, maxlength: 200 },
  sizeBytes: { type: Number, required: true, min: 1 },
  contentHash: { type: String, maxlength: 64 },
  source: { type: String, enum: ['qr'] },
  attachedInspection: { type: Schema.Types.ObjectId, ref: 'ContractInspection' },
}, { timestamps: true, strict: true, collection: 'InspectionMediaUpload' })

schema.index({ booking: 1, type: 1, attachedInspection: 1, createdAt: 1 })

export default model<InspectionMediaUploadDoc>('InspectionMediaUpload', schema)
