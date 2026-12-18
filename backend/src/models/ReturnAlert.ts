import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'

/**
 * P0 2026-12-18 — agency-shared return alert. One row per
 * (booking, stage, returnAt): tomorrow / returnDay / late stages are
 * distinct rows, so the return-day alert can never be dedupe-suppressed
 * by the day-before alert. Ack/snooze/contact-log are shared by the
 * whole agency (any ManageBookings staff), never per-user.
 */
const schema = new Schema<env.ReturnAlert>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  booking: { type: Schema.Types.ObjectId, required: true, ref: 'Booking', index: true },
  stage: { type: String, required: true, enum: ['tomorrow', 'returnDay', 'late'] },
  returnAt: { type: Date, required: true },
  status: { type: String, required: true, enum: ['open', 'acked', 'snoozed'], default: 'open', index: true },
  ackBy: { type: Schema.Types.ObjectId, ref: 'User' },
  ackAt: { type: Date },
  ackOutcome: { type: String, maxlength: 200 },
  snoozeUntil: { type: Date },
  snoozedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  contactLog: [{
    at: { type: Date },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    channel: { type: String, maxlength: 40 },
    outcome: { type: String, maxlength: 200 },
    note: { type: String, maxlength: 1000 },
  }],
}, { timestamps: true, strict: true, collection: 'ReturnAlert' })

schema.index({ booking: 1, stage: 1, returnAt: 1 }, { unique: true, name: 'return_alert_stage_dedupe' })
schema.index({ supplier: 1, status: 1, returnAt: 1 })

export default model<env.ReturnAlert>('ReturnAlert', schema)
