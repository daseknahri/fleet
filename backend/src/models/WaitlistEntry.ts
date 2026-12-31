import { Schema, model, Types } from 'mongoose'

/**
 * R36 (gap-hunt #3) - consented demand capture: waitlist
 * ("notify me when a car frees") and abandoned-checkout
 * reminder, one mechanism. Consent is recorded with its text
 * version (Law 09-08 marketing contact); no consent, no entry.
 * Entries expire with their dates; a waitlist entry notifies
 * exactly once (pending -> notified claim), an abandoned entry
 * gets exactly one reminder (pending -> reminded claim).
 */
export interface WaitlistEntryDocument {
  supplier?: Types.ObjectId
  car?: Types.ObjectId
  carType?: string
  contactType: 'email' | 'whatsapp'
  contact: string
  from: Date
  to: Date
  locale: string
  source: 'waitlist' | 'abandoned'
  status: 'pending' | 'notified' | 'expired' | 'reminded'
  consentAt: Date
  consentVersion: string
  dedupeKey: string
  expiresAt: Date
  remindAt?: Date
  remindedAt?: Date
  notifiedAt?: Date
  notifyChannel?: string
  createdAt: Date
  updatedAt: Date
}

const waitlistEntrySchema = new Schema<WaitlistEntryDocument>({
  supplier: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    index: true,
  },
  car: {
    type: Schema.Types.ObjectId,
    ref: 'Car',
    index: true,
  },
  carType: {
    type: String,
    trim: true,
    maxlength: 40,
  },
  contactType: {
    type: String,
    enum: ['email', 'whatsapp'],
    required: true,
  },
  contact: {
    type: String,
    required: true,
    trim: true,
    maxlength: 254,
  },
  from: {
    type: Date,
    required: true,
  },
  to: {
    type: Date,
    required: true,
  },
  locale: {
    type: String,
    default: 'fr',
    maxlength: 5,
  },
  source: {
    type: String,
    enum: ['waitlist', 'abandoned'],
    required: true,
    index: true,
  },
  status: {
    type: String,
    enum: ['pending', 'notified', 'expired', 'reminded'],
    default: 'pending',
    index: true,
  },
  consentAt: {
    type: Date,
    required: true,
  },
  consentVersion: {
    type: String,
    required: true,
    maxlength: 60,
  },
  dedupeKey: {
    type: String,
    required: true,
    unique: true,
  },
  expiresAt: {
    type: Date,
    required: true,
    index: true,
  },
  remindAt: {
    type: Date,
  },
  remindedAt: {
    type: Date,
  },
  notifiedAt: {
    type: Date,
  },
  notifyChannel: {
    type: String,
    maxlength: 40,
  },
}, {
  timestamps: true,
  strict: true,
  collection: 'WaitlistEntry',
})

waitlistEntrySchema.index({ supplier: 1, status: 1, createdAt: -1 })
waitlistEntrySchema.index({ status: 1, expiresAt: 1 })

const WaitlistEntry = model<WaitlistEntryDocument>('WaitlistEntry', waitlistEntrySchema)

export default WaitlistEntry
