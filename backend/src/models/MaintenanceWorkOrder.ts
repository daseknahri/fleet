import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

const schema = new Schema<env.MaintenanceWorkOrder>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  car: { type: Schema.Types.ObjectId, required: true, ref: 'Car', index: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  type: { type: String, required: true, enum: Object.values(bookcarsTypes.MaintenanceExpenseType) },
  // 26 Dec 2026 (recurrent types) - the owner's type from the ONE
  // MaintenanceCategory list; type is its derived mirror (systemKey,
  // else 'other'). Completion matches car + category first.
  category: { type: Schema.Types.ObjectId, ref: 'MaintenanceCategory', index: true },
  status: { type: String, required: true, enum: Object.values(bookcarsTypes.WorkOrderStatus), default: bookcarsTypes.WorkOrderStatus.Scheduled, index: true },
  scheduledStart: { type: Date, required: true, index: true },
  scheduledEnd: { type: Date, required: true, index: true },
  completedAt: Date,
  odometer: { type: Number, min: 0 },
  vendor: { type: String, trim: true, maxlength: 160 },
  note: { type: String, trim: true, maxlength: 1000 },
  expense: { type: Schema.Types.ObjectId, ref: 'MaintenanceExpense' },
  // 24 Dec 2026 - the schedule this job services (optional explicit
  // link) and the schedule its completion closed (server-set
  // idempotency marker, never accepted from the client).
  schedule: { type: Schema.Types.ObjectId, ref: 'MaintenanceSchedule', index: true },
  completedSchedule: { type: Schema.Types.ObjectId, ref: 'MaintenanceSchedule' },
}, { timestamps: true, strict: true, collection: 'MaintenanceWorkOrder' })

schema.index({ supplier: 1, car: 1, scheduledStart: 1, scheduledEnd: 1 })
schema.index({ car: 1, status: 1, scheduledStart: 1, scheduledEnd: 1 })

export default model<env.MaintenanceWorkOrder>('MaintenanceWorkOrder', schema)
