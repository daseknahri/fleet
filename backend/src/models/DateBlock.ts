import { Schema, model, Types } from 'mongoose'

/**
 * R36 (gap-hunt #1) - one date-block mechanism, two scopes:
 * agency closure ranges (Eid, renovation, annual leave) and
 * per-car block ranges (garage week, owner use). Enforced in
 * public search / checkout and staff create (Owner/Manager
 * override with reason); existing bookings overlapping a new
 * block are warned about at creation, never cancelled.
 */
export interface DateBlockDocument {
  scope: 'agency' | 'car'
  supplier: Types.ObjectId
  car?: Types.ObjectId
  reason: 'closure' | 'maintenance' | 'ownerUse' | 'other'
  label?: string
  from: Date
  to: Date
  createdBy?: Types.ObjectId
  createdAt: Date
  updatedAt: Date
}

const dateBlockSchema = new Schema<DateBlockDocument>({
  scope: {
    type: String,
    enum: ['agency', 'car'],
    required: true,
    index: true,
  },
  supplier: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  car: {
    type: Schema.Types.ObjectId,
    ref: 'Car',
    index: true,
  },
  reason: {
    type: String,
    enum: ['closure', 'maintenance', 'ownerUse', 'other'],
    default: 'other',
  },
  label: {
    type: String,
    trim: true,
    maxlength: 200,
  },
  from: {
    type: Date,
    required: true,
  },
  to: {
    type: Date,
    required: true,
  },
  createdBy: {
    type: Schema.Types.ObjectId,
    ref: 'User',
  },
}, {
  timestamps: true,
  strict: true,
  collection: 'DateBlock',
})

dateBlockSchema.index({ supplier: 1, from: 1, to: 1 })
dateBlockSchema.index({ car: 1, from: 1, to: 1 })

const DateBlock = model<DateBlockDocument>('DateBlock', dateBlockSchema)

export default DateBlock
