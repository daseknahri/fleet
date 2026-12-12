import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'

const schema = new Schema({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  subject: { type: String, required: true, maxlength: 200, trim: true },
  subjectType: { type: String, required: true, maxlength: 100, trim: true },
  amount: { type: Number, min: 0 },
  currency: { type: String, uppercase: true, minlength: 3, maxlength: 3 },
  status: { type: String, required: true, enum: Object.values(bookcarsTypes.ApprovalDecision), default: bookcarsTypes.ApprovalDecision.Pending, index: true },
  requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  decidedAt: Date,
  reason: { type: String, maxlength: 1000, trim: true },
  // R13-ADM-03 — the decider's note. decide() used to overwrite `reason`
  // (the requester's justification) with the decision note; both are
  // kept now: `reason` is the request, `decisionReason` the decision.
  decisionReason: { type: String, maxlength: 1000, trim: true },
  // R16 P3-6 — an approval is single-use for the gated action it
  // authorised (quote conversion): consuming it stamps who/when and
  // the consuming record, and the gate refuses a consumed approval.
  consumedAt: { type: Date },
  consumedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  consumptionRef: { type: String, maxlength: 200, trim: true },
}, { timestamps: true, strict: true, collection: 'Approval' })

schema.index({ supplier: 1, subjectType: 1, status: 1 })
schema.index({ supplier: 1, subject: 1, subjectType: 1 }, { name: 'approval_pending_subject', unique: true, partialFilterExpression: { status: bookcarsTypes.ApprovalDecision.Pending } })
export default model('Approval', schema)
