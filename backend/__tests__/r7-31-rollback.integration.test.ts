import 'dotenv/config'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import ContractCharge from '../src/models/ContractCharge'
import Invoice from '../src/models/Invoice'
import CashMovement from '../src/models/CashMovement'
import { rollbackDepositSettlement } from '../src/controllers/contractOperationController'

describe('R7-31 — rollbackDepositSettlement undoes a settlement whose booking save failed', () => {
  let bookingId: mongoose.Types.ObjectId
  let supplierId: mongoose.Types.ObjectId
  let chargeId: mongoose.Types.ObjectId
  let controlChargeId: mongoose.Types.ObjectId
  const legIds: mongoose.Types.ObjectId[] = []
  const paymentId = new mongoose.Types.ObjectId()

  beforeAll(async () => {
    await databaseHelper.connect(env.DB_URI, false, false)
    supplierId = new mongoose.Types.ObjectId()
    const booking = await Booking.create({
      supplier: supplierId, car: new mongoose.Types.ObjectId(), driver: new mongoose.Types.ObjectId(),
      pickupLocation: new mongoose.Types.ObjectId(), dropOffLocation: new mongoose.Types.ObjectId(),
      from: new Date(Date.now() + 86400000), to: new Date(Date.now() + 3 * 86400000),
      status: bookcarsTypes.BookingStatus.Paid, lifecycle: bookcarsTypes.ContractLifecycle.ReturnReview, price: 1000,
    } as any)
    bookingId = booking._id
    // A charge stamped by an EARLIER, already-committed settlement:
    // the rollback must leave it stamped.
    const control = await ContractCharge.create({
      supplier: supplierId, booking: bookingId, type: bookcarsTypes.ContractChargeType.Fee,
      reason: 'R7-31 earlier settlement', amount: 10, currency: 'MAD',
      status: bookcarsTypes.ApprovalDecision.Approved, settledAt: new Date(Date.now() - 3600000),
    } as any)
    controlChargeId = control._id
    const charge = await ContractCharge.create({
      supplier: supplierId, booking: bookingId, type: bookcarsTypes.ContractChargeType.Fee,
      reason: 'R7-31 this attempt', amount: 40, currency: 'MAD',
      status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    chargeId = charge._id
  })

  afterAll(async () => {
    await RentalPayment.deleteMany({ _id: { $in: legIds } })
    await RentalPayment.deleteMany({ booking: bookingId })
    await ContractCharge.deleteMany({ booking: bookingId })
    await Invoice.deleteMany({ booking: bookingId })
    await CashMovement.deleteMany({ supplier: supplierId })
    await Booking.deleteOne({ _id: bookingId })
    await databaseHelper.close()
  })

  it('deletes this attempt legs + unstamps its charges, keeps earlier settlements and unrelated legs', async () => {
    const attemptStart = new Date()
    // The charge this attempt stamped (settledAt after the attempt start).
    await ContractCharge.updateOne({ _id: chargeId }, { $set: { settledAt: new Date() } })
    const leg = (key: string) => RentalPayment.create({
      supplier: supplierId, booking: bookingId, date: new Date(), amount: 40,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Posted,
      idempotencyKey: key,
    } as any)
    const returnLeg = await leg(`deposit-settlement-return-${bookingId.toString()}-${paymentId.toString()}`)
    const chargeLeg = await leg(`deposit-settlement-charge-${bookingId.toString()}-${chargeId.toString()}`)
    const controlLeg = await leg(`cancel-refund-${bookingId.toString()}-${new mongoose.Types.ObjectId().toString()}`)
    legIds.push(returnLeg._id, chargeLeg._id, controlLeg._id)

    await rollbackDepositSettlement(bookingId, attemptStart)

    expect(await RentalPayment.findById(returnLeg._id)).toBeNull()
    expect(await RentalPayment.findById(chargeLeg._id)).toBeNull()
    expect(await RentalPayment.findById(controlLeg._id)).not.toBeNull()
    const stamped = await ContractCharge.findById(chargeId).lean()
    expect(stamped?.settledAt ?? null).toBeNull()
    const earlier = await ContractCharge.findById(controlChargeId).lean()
    expect(earlier?.settledAt).not.toBeNull()
  })

  it('R8-45 restores the originals to Posted, deletes the drawer movements, re-syncs the invoice + isPayedInFull, and records the provider refund', async () => {
    const attemptStart = new Date()
    // The original: a 1050 MAD card rent credit (Stripe) the settlement
    // reversed — left Reversed by reverseRentalPayment, as on the real
    // failed-complete path. 1050 = price 1000 + the 50 of approved
    // fixture charges from beforeAll, so restoring it settles the
    // balance exactly (the 40 Posted control leg from the first test
    // overpays the rest) and the isPayedInFull re-sync reads true.
    const original = await RentalPayment.create({
      supplier: supplierId, booking: bookingId, date: new Date(), amount: 1050,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Stripe, providerReference: 'pi_r845_test',
      status: bookcarsTypes.RentalPaymentStatus.Reversed, note: 'R8-45 original',
    } as any)
    legIds.push(original._id)
    const reversal = await RentalPayment.create({
      supplier: supplierId, booking: bookingId, date: new Date(), amount: 1050,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      status: bookcarsTypes.RentalPaymentStatus.Reversed,
      idempotencyKey: `deposit-settlement-return-${bookingId.toString()}-${new mongoose.Types.ObjectId().toString()}`,
      reversedFrom: original._id, refundProviderReference: 're_r845_test', refundedAt: new Date(),
      note: `Reversal of ${original._id.toString()}`,
    } as any)
    legIds.push(reversal._id)
    // Control pair under a non-settlement key: must stay Reversed.
    const controlOriginal = await RentalPayment.create({
      supplier: supplierId, booking: bookingId, date: new Date(), amount: 40,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Reversed,
    } as any)
    legIds.push(controlOriginal._id)
    const controlReversal = await RentalPayment.create({
      supplier: supplierId, booking: bookingId, date: new Date(), amount: 40,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      status: bookcarsTypes.RentalPaymentStatus.Reversed,
      idempotencyKey: `cancel-refund-${bookingId.toString()}-${new mongoose.Types.ObjectId().toString()}`,
      reversedFrom: controlOriginal._id,
    } as any)
    legIds.push(controlReversal._id)
    // Invoice linked to the original: paidAmount 0 while it is Reversed.
    const invoice = await Invoice.create({
      supplier: supplierId, booking: bookingId, status: bookcarsTypes.InvoiceStatus.Issued,
      currency: 'MAD', subtotal: 1050, taxAmount: 0, total: 1050,
      paidAmount: 0, paymentStatus: 'unpaid', payments: [original._id],
    } as any)
    // Drawer movement linked to the reversal row (the compensating Out).
    const movement = await CashMovement.create({
      supplier: supplierId, session: new mongoose.Types.ObjectId(),
      account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD', date: new Date(),
      direction: bookcarsTypes.CashMovementDirection.Out, amount: 1050,
      source: bookcarsTypes.CashMovementSource.RentalPayment, status: 'confirmed',
      rentalPayment: reversal._id,
    } as any)
    await Booking.updateOne({ _id: bookingId }, { $set: { isPayedInFull: false } })

    await rollbackDepositSettlement(bookingId, attemptStart)

    const restored = await RentalPayment.findById(original._id).lean()
    expect(restored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    // The provider refund is irreversible: recorded on the restored
    // original so the retry takes the already-refunded path, not a
    // fresh refund.
    expect(restored?.refundProviderReference).toBe('re_r845_test')
    expect(restored?.note).toMatch(/R8-45 rollback: provider refund re_r845_test already issued/)
    expect(await RentalPayment.findById(reversal._id)).toBeNull()
    expect(await CashMovement.findById(movement._id)).toBeNull()
    const refreshedInvoice = await Invoice.findById(invoice._id).lean()
    expect(refreshedInvoice?.paidAmount).toBe(1050)
    expect(refreshedInvoice?.paymentStatus).toBe('paid')
    const refreshedBooking = await Booking.findById(bookingId).lean()
    expect(refreshedBooking?.isPayedInFull).toBe(true)
    // Control pair untouched: only deposit-settlement keys roll back.
    expect((await RentalPayment.findById(controlOriginal._id).lean())?.status)
      .toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect(await RentalPayment.findById(controlReversal._id)).not.toBeNull()
    await Invoice.deleteOne({ _id: invoice._id })
    await CashMovement.deleteOne({ _id: movement._id })
  })
})
