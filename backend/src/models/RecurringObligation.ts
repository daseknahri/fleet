import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

/**
 * 25 Dec 2026 (Track B) — a stored recurring money obligation:
 * insurance premium (assurance), vignette, tax, rent, other fixed
 * costs, per car or agency-level (car absent). 26 Dec 2026
 * adjusted C: papers/GPS/credit entered on the car auto-create/
 * update their row here (autoSource 'car:*', idempotent sync in
 * utils/carPaperObligations); the car fields stay the source of
 * truth and a legacy derived loan is suppressed once its stored
 * row exists. Paying an obligation creates a
 * MaintenanceExpense + MaintenanceExpensePayment for that period
 * (see recurringObligationController.recordPayment), never a direct
 * journal movement of its own.
 */
const schema = new Schema<env.RecurringObligation>(
  {
    supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    car: { type: Schema.Types.ObjectId, required: false, ref: 'Car', index: true },
    kind: { type: String, required: true, enum: Object.values(bookcarsTypes.RecurringObligationKind) },
    // 26 Dec 2026 (recurrent types) - the owner's type: one row of the
    // ONE MaintenanceCategory list (GPS yearly = a custom category).
    // kind stays as the derived mirror (system paper kind, else
    // 'other'); paying stamps this category on the expense so GPS
    // reports as GPS, not Other. Optional: legacy/tax rows have none.
    category: { type: Schema.Types.ObjectId, ref: 'MaintenanceCategory', index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    amount: { type: Number, required: true, min: 0.01 },
    frequency: { type: String, required: true, enum: Object.values(bookcarsTypes.RecurringFrequency) },
    // Step in months for frequency=custom only (1-60).
    frequencyMonths: { type: Number, min: 1, max: 60 },
    firstDueDate: { type: Date, required: true, index: true },
    endDate: { type: Date },
    vendor: { type: String, trim: true, maxlength: 160 },
    note: { type: String, trim: true, maxlength: 1000 },
    active: { type: Boolean, required: true, default: true, index: true },
    // 26 Dec 2026 adjusted C: 'car:<identity>' when auto-managed
    // from the car detail (papers/GPS/credit); absent = manual.
    autoSource: { type: String, trim: true, maxlength: 40, index: true },
    // 27 Dec 2026 simple model - optional, no migration. Legacy
    // rows derive scope/expenseKind on read.
    scope: { type: String, enum: Object.values(bookcarsTypes.ExpenseScope) },
    expenseKind: { type: String, enum: Object.values(bookcarsTypes.ExpenseKind) },
    identity: { type: String, trim: true, maxlength: 120 },
    identityKey: { type: String, trim: true, maxlength: 120, index: true },
    paperExpiryDate: { type: Date },
    document: { type: String, trim: true, maxlength: 255 },
    paymentsCount: { type: Number, min: 1, max: 600 },
    // 29 Dec 2026 (loan/import lane): the bank amortisation table
    // exactly as reviewed at import. Capital/interest split reads
    // only from here; absent = no split shown, never invented.
    loanSchedule: [{
      _id: false,
      dueDate: { type: String, required: true, maxlength: 10 },
      instalment: { type: Number, required: true, min: 0.01 },
      principal: { type: Number, min: 0 },
      interest: { type: Number, min: 0 },
      balanceAfter: { type: Number },
    }],
  },
  { timestamps: true, strict: true, collection: 'RecurringObligation' },
)

schema.index({ supplier: 1, active: 1, firstDueDate: 1 })
schema.index({ supplier: 1, identityKey: 1, active: 1 })
schema.index({ supplier: 1, car: 1, kind: 1 })
// One auto row per car identity - the sync's idempotency backstop.
schema.index(
  { supplier: 1, car: 1, autoSource: 1 },
  { unique: true, partialFilterExpression: { autoSource: { $type: 'string' } }, name: 'obligation_auto_source_unique' },
)

export default model<env.RecurringObligation>('RecurringObligation', schema)
