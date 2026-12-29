import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Approval from '../src/models/Approval'
import RentalPayment from '../src/models/RentalPayment'
import AgencyMembership from '../src/models/AgencyMembership'
import CashMovement from '../src/models/CashMovement'
import CashSession from '../src/models/CashSession'
import Notification from '../src/models/Notification'

/**
 * GA Round 27 lane (29 Dec 2026, base dbea9e30) - gap-hunt #6:
 * a pending gated refund could be re-purposed/re-methoded after its
 * approval request opened (update locked only amount increases), so
 * the approver decided one money movement and the ledger posted
 * another bucket/drawer. The create guards (Charge-credit ban,
 * deposit cash/wire) had no edit/confirm mirror either.
 * Fixtures synthetic, removed by exact ID in afterAll.
 */

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let token = ''
let booking: any

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `ga-r27-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R27 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  }).save()
  ids.users.push(row._id)
  return row
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  const accountant = await makeUser('accountant', bookcarsTypes.UserType.Staff)
  const membership = await new AgencyMembership({
    supplier: supplier._id,
    user: accountant._id,
    role: bookcarsTypes.AgencyRole.Accountant,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  }).save()
  ids.memberships.push(membership._id)
  token = await authHelper.encryptJWT({ id: supplier._id.toString() })

  const value = await new LocationValue({ language: 'en', value: `GA R27 ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: 'GA R27 Car',
    supplier: supplier._id,
    minimumAge: 21,
    locations: [location._id],
    dailyPrice: 100,
    deposit: 5000,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1,
    cancellation: 0,
    amendments: 0,
    theftProtection: 0,
    collisionDamageWaiver: 0,
    fullInsurance: 0,
    additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi,
    multimedia: [],
    rating: 5,
  }).save()
  ids.cars.push(car._id)
  const driver = await makeUser('driver', bookcarsTypes.UserType.User)
  booking = await new Booking({
    supplier: supplier._id,
    car: car._id,
    driver: driver._id,
    pickupLocation: location._id,
    dropOffLocation: location._id,
    from: new Date(Date.now() + 2 * 86400000),
    to: new Date(Date.now() + 4 * 86400000),
    status: bookcarsTypes.BookingStatus.Reserved,
    price: 30000,
    cancellation: false,
    amendments: false,
    theftProtection: false,
    collisionDamageWaiver: false,
    fullInsurance: false,
    additionalDriver: false,
  }).save()
  ids.bookings.push(booking._id)
})

afterAll(async () => {
  await Approval.deleteMany({ supplier: supplier._id })
  await RentalPayment.deleteMany({ booking: { $in: ids.bookings } })
  await CashMovement.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Notification.deleteMany({ user: { $in: ids.users } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

const postPayment = (body: Record<string, unknown>) => appRequest(app)
  .post('/api/rental-payments').set(env.X_ACCESS_TOKEN, token).send(body)
const patchPayment = (id: string, body: Record<string, unknown>) => appRequest(app)
  .patch(`/api/rental-payments/${id}`).set(env.X_ACCESS_TOKEN, token).send(body)

describe('R27 #6 pending gated refund purpose/method freeze', () => {
  test('purpose/method edits blocked while gate pending and after approval; note edit + confirm still work', async () => {
    const rent = await postPayment({
      booking: booking._id.toString(), date: new Date().toISOString(), amount: 30000,
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      idempotencyKey: `ga-r27-rent-${suffix}`,
    })
    expect(rent.status).toBe(201)
    ids.payments.push(rent.body._id)

    const refund = await postPayment({
      booking: booking._id.toString(), date: new Date().toISOString(), amount: 12000,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      reason: 'GA R27 gated refund',
      idempotencyKey: `ga-r27-refund-${suffix}`,
    })
    expect(refund.status).toBe(201)
    expect(refund.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    ids.payments.push(refund.body._id)
    const gate = await Approval.findOne({
      supplier: supplier._id, subject: refund.body._id, subjectType: 'rental-payment',
    }).lean()
    expect(gate?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)

    // Re-purpose Rent -> Deposit and re-method cash -> bank under the
    // pending gate: both refused, entry unchanged.
    const purposeEdit = await patchPayment(refund.body._id, {
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    })
    expect(purposeEdit.status).toBe(409)
    expect(String(purposeEdit.text)).toContain('purpose and method cannot be changed')
    const methodEdit = await patchPayment(refund.body._id, {
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    })
    expect(methodEdit.status).toBe(409)
    let stored = await RentalPayment.findById(refund.body._id).lean()
    expect(stored?.purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(stored?.method).toBe(bookcarsTypes.RentalPaymentMethod.Cash)
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)

    // Non-money edits stay allowed under the gate.
    const noteEdit = await patchPayment(refund.body._id, { note: 'GA R27 note correction' })
    expect(noteEdit.status).toBe(200)

    // After approval the freeze holds too (the decided movement is
    // the one that must post).
    await Approval.updateOne(
      { _id: gate?._id },
      { $set: { status: bookcarsTypes.ApprovalDecision.Approved } },
    )
    const approvedPurposeEdit = await patchPayment(refund.body._id, {
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    })
    expect(approvedPurposeEdit.status).toBe(409)
    const approvedMethodEdit = await patchPayment(refund.body._id, {
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    })
    expect(approvedMethodEdit.status).toBe(409)
    stored = await RentalPayment.findById(refund.body._id).lean()
    expect(stored?.purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(stored?.method).toBe(bookcarsTypes.RentalPaymentMethod.Cash)

    const confirmed = await appRequest(app)
      .post(`/api/rental-payments/${refund.body._id}/confirm`)
      .set(env.X_ACCESS_TOKEN, token).send({})
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(confirmed.body.purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(confirmed.body.method).toBe(bookcarsTypes.RentalPaymentMethod.Cash)
  })

  test('ungated pending edit still works; create guards re-run on edit', async () => {
    const pending = await new RentalPayment({
      supplier: supplier._id,
      booking: booking._id,
      date: new Date(),
      amount: 100,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
      idempotencyKey: `ga-r27-ungated-${suffix}`,
    }).save()
    ids.payments.push(pending._id)

    // Charge-credit via edit: refused like create.
    const chargeEdit = await patchPayment(pending._id.toString(), {
      purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
    })
    expect(chargeEdit.status).toBe(400)
    expect(String(chargeEdit.text)).toContain('CHARGE_PURPOSE_DEPOSIT_KEPT')

    // Deposit by card via edit: refused like create.
    const depositCardEdit = await patchPayment(pending._id.toString(), {
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      method: bookcarsTypes.RentalPaymentMethod.Card,
    })
    expect(depositCardEdit.status).toBe(400)
    expect(String(depositCardEdit.text)).toContain('DEPOSIT_METHOD')

    // A lawful ungated purpose/method edit still lands.
    const lawfulEdit = await patchPayment(pending._id.toString(), {
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    })
    expect(lawfulEdit.status).toBe(200)
    expect(lawfulEdit.body.purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Deposit)
    expect(lawfulEdit.body.method).toBe(bookcarsTypes.RentalPaymentMethod.BankTransfer)
  })

  test('confirm re-checks create guards on a hand-crafted Charge-credit pending row', async () => {
    const crafted = await new RentalPayment({
      supplier: supplier._id,
      booking: booking._id,
      date: new Date(),
      amount: 100,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
      idempotencyKey: `ga-r27-crafted-${suffix}`,
    }).save()
    ids.payments.push(crafted._id)

    const confirmed = await appRequest(app)
      .post(`/api/rental-payments/${crafted._id.toString()}/confirm`)
      .set(env.X_ACCESS_TOKEN, token).send({})
    expect(confirmed.status).toBe(400)
    expect(String(confirmed.text)).toContain('CHARGE_PURPOSE_DEPOSIT_KEPT')
    const stored = await RentalPayment.findById(crafted._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
  })
})
