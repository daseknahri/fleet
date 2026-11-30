import 'dotenv/config'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import ContractCharge from '../src/models/ContractCharge'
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
})
