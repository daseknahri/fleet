import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

const schema = new Schema<env.CashSession>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  // GA #9 slice 3 - branch drawer. Absent = legacy agency-wide
  // session (every pre-#9 session); branch-scoped staff only see
  // sessions of their branch, never the mixed legacy drawer.
  location: { type: Schema.Types.ObjectId, ref: 'Location', index: true },
  account: { type: String, required: true, enum: Object.values(bookcarsTypes.CashAccountType) },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
  openedAt: { type: Date, required: true, index: true },
  openedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  openingBalance: { type: Number, required: true, min: 0 },
  status: { type: String, required: true, enum: Object.values(bookcarsTypes.CashSessionStatus), default: bookcarsTypes.CashSessionStatus.Open, index: true },
  closedAt: Date,
  closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  expectedClosingBalance: { type: Number, min: 0 },
  countedClosingBalance: { type: Number, min: 0 },
  discrepancy: Number,
  closingNote: { type: String, maxlength: 1000, trim: true },
  // F6 / W3 C-1 — previous counted close this opening chained from, and
  // the recorded reason when the opening differs from it.
  previousClosingBalance: { type: Number, min: 0 },
  openingDifferenceReason: { type: String, maxlength: 1000, trim: true },
  // F6 / W3 C-4 — pending entries explicitly carried through a close,
  // and the discrepancy approval (tolerance is zero: any discrepancy
  // needs an explicit approval + reason).
  pendingCarriedCount: { type: Number, min: 0 },
  pendingCarriedIn: { type: Number, min: 0 },
  pendingCarriedOut: { type: Number, min: 0 },
  pendingCarryReason: { type: String, maxlength: 1000, trim: true },
  discrepancyReason: { type: String, maxlength: 1000, trim: true },
  discrepancyApprovedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  discrepancyApprovedAt: Date,
  // R8-10 — reversal shortfall flag: a compensating reversal Out
  // that would drive the session's expected balance below zero
  // (see ledger flagReversalShortfall). The `min: 0` on
  // expectedClosingBalance is NOT relaxed: a negative expected is
  // a real shortfall, and close() refuses it with a named 409.
  reversalShortfall: { type: Number, min: 0 },
  reversalShortfallAt: Date,
  reversalShortfallNote: { type: String, maxlength: 1000, trim: true },
}, { timestamps: true, strict: true, collection: 'CashSession' })

// GA #9 slice 3 - one open session per (agency, account, branch);
// legacy sessions share the absent-location slot, so pre-#9
// behaviour is unchanged. Deploy must drop the old
// (supplier, account, status) unique index or a second branch
// session will collide with it in production.
schema.index({ supplier: 1, account: 1, location: 1, status: 1 }, { partialFilterExpression: { status: bookcarsTypes.CashSessionStatus.Open }, unique: true })
schema.index({ supplier: 1, openedAt: -1 })

export default model<env.CashSession>('CashSession', schema)
