import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

const maintenanceExpenseSchema = new Schema<env.MaintenanceExpense>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'User',
      index: true,
    },
    car: {
      // GA-PAR-16: optional — general expenses are tied to no car.
      type: Schema.Types.ObjectId,
      required: false,
      ref: 'Car',
      index: true,
    },
    date: {
      type: Date,
      required: [true, "can't be blank"],
      index: true,
    },
    type: {
      type: String,
      enum: Object.values(bookcarsTypes.MaintenanceExpenseType),
      required: [true, "can't be blank"],
    },
    amount: {
      type: Number,
      required: [true, "can't be blank"],
      min: 0.01,
    },
    // GA-PAR-16: amount already paid toward this expense (same minor
    // units as amount). Absent/null = untracked/legacy; the derived
    // payment status is computed in payloads, never stored.
    paidAmount: {
      type: Number,
      min: 0,
    },
    mileage: {
      type: Number,
      min: 0,
    },
    vendor: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    note: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    receipt: { type: String, trim: true, maxlength: 255 },
    // F7 / W3 M-5 — the work order this expense belongs to, if any.
    workOrder: { type: Schema.Types.ObjectId, ref: 'MaintenanceWorkOrder', index: true },
    // Next pass - the agency-created category, if any.
    category: { type: Schema.Types.ObjectId, ref: 'MaintenanceCategory', index: true },
    // 25 Dec 2026 (Track B) — recurring obligation period marker.
    // Set only by recurringObligationController.recordPayment; the
    // unique partial index below makes a second expense for the same
    // obligation+period impossible (double-tap / re-record safety).
    recurringKey: { type: String, trim: true, maxlength: 80 },
    recurringPeriod: { type: String, trim: true, maxlength: 20 },
    recurringObligation: { type: Schema.Types.ObjectId, ref: 'RecurringObligation', index: true },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'MaintenanceExpense',
  },
)

maintenanceExpenseSchema.index({ supplier: 1, date: -1 })
maintenanceExpenseSchema.index({ car: 1, date: -1 })
maintenanceExpenseSchema.index({ workOrder: 1, date: -1 })
maintenanceExpenseSchema.index(
  { supplier: 1, recurringKey: 1, recurringPeriod: 1 },
  {
    unique: true,
    name: 'recurring_period_unique',
    partialFilterExpression: { recurringKey: { $type: 'string' }, recurringPeriod: { $type: 'string' } },
  },
)

const MaintenanceExpense = model<env.MaintenanceExpense>('MaintenanceExpense', maintenanceExpenseSchema)

export default MaintenanceExpense
