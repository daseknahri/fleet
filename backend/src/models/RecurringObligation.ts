import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

/**
 * 25 Dec 2026 (Track B) — a stored recurring money obligation:
 * insurance premium (assurance), vignette, tax, rent, other fixed
 * costs, per car or agency-level (car absent). The monthly car
 * payment is deliberately NOT stored here — it derives from the
 * car's financing block (instalment + first due + duration), so the
 * amount lives in exactly one place. Paying an obligation creates a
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
  },
  { timestamps: true, strict: true, collection: 'RecurringObligation' },
)

schema.index({ supplier: 1, active: 1, firstDueDate: 1 })
schema.index({ supplier: 1, car: 1, kind: 1 })

export default model<env.RecurringObligation>('RecurringObligation', schema)
