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
    // units as amount). Absent/null = untracked/legacy (reads as 0
    // paid everywhere, surfaced as untracked only); new expenses are
    // created with 0. Derived status is computed, never stored.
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
    // Car-Pro R2 28 Dec 2026 — optional contract link (cost
    // attribution only; validated same-agency + same-car in the
    // controller, exactly like workOrder).
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', index: true },
    // Next pass - the agency-created category, if any.
    category: { type: Schema.Types.ObjectId, ref: 'MaintenanceCategory', index: true },
    // 25 Dec 2026 (Track B) — recurring obligation period marker.
    // Set only by recurringObligationController.recordPayment; the
    // unique partial index below makes a second expense for the same
    // obligation+period impossible (double-tap / re-record safety).
    recurringKey: { type: String, trim: true, maxlength: 80 },
    recurringPeriod: { type: String, trim: true, maxlength: 20 },
    recurringObligation: { type: Schema.Types.ObjectId, ref: 'RecurringObligation', index: true },
    // New paper expiry carried by a paper payment; applied to the
    // car once the period is fully paid (file replace is manual).
    paperNewExpiryDate: { type: Date },
    // 25 Dec 2026 (maint money/dup): plain-create idempotency key,
    // stored supplier-namespaced + hashed by the controller. Sparse
    // unique index below: legacy/recurring rows (absent) unaffected.
    idempotencyKey: { type: String, trim: true, maxlength: 200 },
    // 27 Dec 2026 simple model: Fixed one-off explicit scope +
    // identity (optional; legacy rows derive scope from car).
    scope: { type: String, enum: Object.values(bookcarsTypes.ExpenseScope) },
    identity: { type: String, trim: true, maxlength: 120 },
    identityKey: { type: String, trim: true, maxlength: 120, index: true },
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

maintenanceExpenseSchema.index(
  { idempotencyKey: 1 },
  { unique: true, sparse: true, name: 'expense_idempotency_unique' },
)

const MaintenanceExpense = model<env.MaintenanceExpense>('MaintenanceExpense', maintenanceExpenseSchema)

export default MaintenanceExpense
