import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import CashSession from './CashSession'

const schema = new Schema<env.CashMovement>({
  supplier: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  session: { type: Schema.Types.ObjectId, required: true, ref: 'CashSession', index: true },
  // GA #9 slice 3 - branch of the session this movement landed in,
  // stamped centrally below (cashSessionLocation) so every creator
  // (manual, ledger, expense, transfer, journal-out) agrees.
  location: { type: Schema.Types.ObjectId, ref: 'Location', index: true },
  account: { type: String, required: true, enum: Object.values(bookcarsTypes.CashAccountType) },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
  date: { type: Date, required: true, index: true },
  direction: { type: String, required: true, enum: Object.values(bookcarsTypes.CashMovementDirection) },
  amount: { type: Number, required: true, min: 0.01 },
  source: { type: String, required: true, enum: Object.values(bookcarsTypes.CashMovementSource), default: bookcarsTypes.CashMovementSource.Manual },
  // Counter-agent entries are recorded as 'pending' and only count toward
  // session balances once an accountant or above confirms them (owner
  // decision 1.5, GA-P10-DECISIONS-01). Movements written before this field
  // existed carry no status and are treated as confirmed.
  status: { type: String, required: true, enum: ['pending', 'confirmed'], default: 'confirmed' },
  confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  confirmedAt: Date,
  idempotencyKey: { type: String, maxlength: 200, trim: true },
  transferId: { type: Schema.Types.ObjectId, ref: 'CashMovement', index: true },
  // F6 / W3 C-7 — the ledger cash payment this movement was created
  // from, and that payment's purpose: deposit-purpose cash is drawer
  // cash held as a liability, never income. Manual movements carry no
  // purpose and no link.
  rentalPayment: { type: Schema.Types.ObjectId, ref: 'RentalPayment', index: true },
  // F7 / W3 M-2 — the expense payment this movement was created from
  // (cash expense payments only; same confirmed-Out pattern as C-7).
  expensePayment: { type: Schema.Types.ObjectId, ref: 'MaintenanceExpensePayment', index: true },
  purpose: { type: String, enum: Object.values(bookcarsTypes.RentalPaymentPurpose) },
  // REA Car-Pro #12 - manual other-income classification (manual In
  // only; enforced in cashController.createMovement). Float is owner
  // drawer top-up, never revenue; absent = unclassified legacy.
  incomeCategory: { type: String, enum: Object.values(bookcarsTypes.OtherIncomeCategory) },
  car: { type: Schema.Types.ObjectId, ref: 'Car', index: true },
  method: { type: String, enum: Object.values(bookcarsTypes.RentalPaymentMethod) },
  reference: { type: String, maxlength: 160, trim: true },
  note: { type: String, maxlength: 1000, trim: true },
  actor: { type: Schema.Types.ObjectId, ref: 'User' },
  // R8-10 — the compensating movement landed by the GH-33 fallback
  // (the original payment never entered a drawer), not in the
  // session that took the money.
  unattributedReversal: { type: Boolean, default: false },
}, { timestamps: true, strict: true, collection: 'CashMovement' })

schema.index({ idempotencyKey: 1 }, { unique: true, sparse: true })
schema.index({ supplier: 1, account: 1, date: -1 })
schema.index({ session: 1, date: 1 })

// GA #9 slice 3 - stamp the branch from the session when the
// creator did not set it. Fail-open: a stamp lookup error must
// never block money that already moved from being recorded; the
// session gate, not this denormalised field, is the access truth.
schema.pre('validate', async function stampCashSessionLocation() {
  if (this.location || !this.session) {
    return
  }
  try {
    const query = CashSession.findById(this.session).select('location').lean()
    const dbSession = typeof this.$session === 'function' ? this.$session() : undefined
    if (dbSession) {
      query.session(dbSession)
    }
    const session = await query
    if (session?.location) {
      this.location = session.location
    }
  } catch {
    // see fail-open note above
  }
})

export default model<env.CashMovement>('CashMovement', schema)
