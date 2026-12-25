import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

/**
 * GA-PAR-06 (coordinator decision 2): per-agency return & settlement rates.
 * This is a NEW collection keyed by supplier; the global Setting singleton
 * (pickup/rental hours only) is NOT modified and stays byte-compatible.
 * All rate fields are optional: an absent includedKmPerDay means unlimited
 * kilometres; absent prices/fees mean that settlement line is unavailable.
 */
const schema = new Schema<env.AgencyReturnSettings>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', unique: true, index: true },
  includedKmPerDay: { type: Number, min: 0 },
  extraKmPrice: { type: Number, min: 0 },
  fuelPricePerLitre: { type: Number, min: 0 },
  washFee: { type: Number, min: 0 },
  defaultDeposit: { type: Number, min: 0 },
  lateFeePerHour: { type: Number, min: 0 },
  lateFeePerDay: { type: Number, min: 0 },
  oneWayFee: { type: Number, min: 0 },
  // Delivery/collection default fees (22 Dec 2026): pre-fill the
  // per-booking fee when staff tick delivery/collection; the
  // per-booking fee stays editable, absent/0 = free.
  deliveryFee: { type: Number, min: 0 },
  collectionFee: { type: Number, min: 0 },
  noShowFeeAmount: { type: Number, min: 0 },
  // Full-SAAS 2026-12-24 (Track D): turnaround buffer minutes between
  // return and next pickup, same car. Absent = 60 (utils/turnaround).
  turnaroundMinutes: { type: Number, min: 0, max: 1440 },
  // Inspection proof mode agency default (23 Dec 2026); per-contract
  // override lives on Booking.inspectionProof. `none` needs a reason
  // (enforced in the controller, which sees the merged document).
  inspectionProofMode: { type: String, enum: Object.values(bookcarsTypes.InspectionProofMode) },
  inspectionProofNoneReason: { type: String, maxlength: 1000, trim: true },
}, { timestamps: true, strict: true, collection: 'AgencyReturnSettings' })

export default model<env.AgencyReturnSettings>('AgencyReturnSettings', schema)
