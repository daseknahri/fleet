import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import { normalizePhone } from '../utils/clientAttention'

/**
 * Car-Pro R2 (P2.1) — traffic fine (contravention) workflow.
 *
 * A fine arrives weeks after the rental: record car + date/time +
 * amount + document reference, suggest the booking that had the car at
 * that moment, attach it, then recharge the renter through the normal
 * ContractCharge approval path (Pending charge — money never posts
 * silently). The fine record itself moves no money: it is the paper
 * trail linking plate/date -> contract -> charge. `paid` means the
 * agency settled/closed the fine with the authority; the client
 * recharge stays visible on the contract charge either way.
 */
const schema = new Schema<env.Fine>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  car: { type: Schema.Types.ObjectId, required: true, ref: 'Car', index: true },
  // Plate as printed on the fine paper at record time; the car record
  // may be re-plated later, the fine must keep what the paper said.
  plateSnapshot: { type: String, trim: true, maxlength: 30 },
  occurredAt: { type: Date, required: true, index: true },
  amount: { type: Number, required: true, min: 0.01 },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
  // PV / notice number as printed on the document, when known.
  reference: { type: String, trim: true, maxlength: 100 },
  // Document slot: filename/reference of the scanned fine paper kept
  // with the agency records (same string-reference discipline as the
  // expense paper document; no new upload surface in this slice).
  documentRef: { type: String, trim: true, maxlength: 500 },
  note: { type: String, maxlength: 1000, trim: true },
  status: {
    type: String,
    required: true,
    enum: Object.values(bookcarsTypes.FineStatus),
    default: bookcarsTypes.FineStatus.Recorded,
    index: true,
  },
  booking: { type: Schema.Types.ObjectId, ref: 'Booking', index: true },
  client: { type: Schema.Types.ObjectId, ref: 'User' },
  clientSnapshot: {
    name: { type: String, trim: true, maxlength: 200 },
    phone: { type: String, trim: true, maxlength: 50, set: (value: string) => (typeof value === 'string' ? normalizePhone(value) : value) },
    companyName: { type: String, trim: true, maxlength: 100 },
    companyIce: { type: String, trim: true, maxlength: 20 },
  },
  rechargeCharge: { type: Schema.Types.ObjectId, ref: 'ContractCharge' },
  paymentDeadline: { type: Date },
  paidAt: { type: Date },
  dismissedReason: { type: String, maxlength: 1000, trim: true },
  // R4 canonical union (lane 7db66cea): NARSA designation lifecycle.
  place: { type: String, trim: true, maxlength: 300 },
  notificationDate: { type: Date },
  designatedAt: { type: Date },
  designatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  designationProof: { type: String, trim: true, maxlength: 1000 },
  adminFee: { type: Number, min: 0, default: 0 },
  expense: { type: Schema.Types.ObjectId, ref: 'MaintenanceExpense' },
  idempotencyKey: { type: String, maxlength: 200, trim: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  rechargedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  rechargedAt: { type: Date },
}, { timestamps: true, strict: true, collection: 'Fine' })

schema.index({ supplier: 1, status: 1, occurredAt: -1 })
schema.index({ supplier: 1, car: 1, occurredAt: -1 })
schema.index({ idempotencyKey: 1 }, { unique: true, sparse: true })
export default model<env.Fine>('Fine', schema)
