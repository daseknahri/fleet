import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'

const settingSchema = new Schema<env.BankDetails>({
  accountHolder: {
    type: String,
    required: true,
  },
  bankName: {
    type: String,
    required: true,
  },
  iban: {
    type: String,
    required: true,
  },
  swiftBic: {
    type: String,
    required: true,
  },
  showBankDetailsPage: {
    type: Boolean,
    default: false,
  },
  // Wave 2.6 — per-agency RIB. Absent on the platform-global row.
  supplier: { type: Schema.Types.ObjectId, ref: 'User', index: true },
}, {
  timestamps: true,
  strict: true,
  collection: 'BankDetails',
})

// Wave D (auth P3-11) — one RIB per agency, enforced: concurrent
// upserts used to create duplicates and findOne returned an
// arbitrary row. Partial (supplier present) so the platform-global
// row (no supplier) is untouched; if duplicates already exist the
// index build fails loudly at boot instead of silently picking one.
settingSchema.index(
  { supplier: 1 },
  { unique: true, partialFilterExpression: { supplier: { $type: 'objectId' } }, name: 'bankdetails_supplier_unique' },
)

const BankDetails = model<env.BankDetails>('BankDetails', settingSchema)

export default BankDetails
