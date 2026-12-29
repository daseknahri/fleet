import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import AgencyMembership from '../src/models/AgencyMembership'
import BankDetails from '../src/models/BankDetails'

// WhatsApp payment flow (user decision 10 Dec 2026): the customer
// declares a bank transfer sent with proof over WhatsApp (Pending
// ledger entry, method BankTransfer, source WhatsApp); staff confirm
// receipt from the queue (posts through the existing ledger confirm)
// or reject it as not received with a reason. Same harness as the
// pending-refunds tests: mocked providers, real Mongo-backed app.

const mailSendMock: any = jest.fn(async () => ({}))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)

const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const locationValueIds: mongoose.Types.ObjectId[] = []
const bookingIds: mongoose.Types.ObjectId[] = []
const membershipIds: mongoose.Types.ObjectId[] = []
const bankDetailsIds: mongoose.Types.ObjectId[] = []

let supplier: any
let supplierToken: string
let driver: any
let driverToken: string
let counterToken: string
let location: any
let car: any

let bookingSeq = 0
const makeBooking = async (label: string, opts?: { supplierId?: mongoose.Types.ObjectId, rentalTotal?: number }) => {
  const rentalTotal = opts?.rentalTotal ?? 900
  bookingSeq += 1
  const dayOffset = 10 + bookingSeq * 10
  const booking = await Booking.create({
    supplier: opts?.supplierId || supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(Date.now() + dayOffset * 86400000), to: new Date(Date.now() + (dayOffset + 3) * 86400000),
    status: bookcarsTypes.BookingStatus.Pending,
    lifecycle: bookcarsTypes.ContractLifecycle.Draft,
    expireAt: new Date(Date.now() + 2 * 86400000),
    price: rentalTotal,
    reference: `WA-${label}-${rand()}`,
    sessionId: `wa-session-${label}-${rand()}`,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      rentalTotal, depositAmount: 1500, amountDueNow: 0, amountDueNowInPaymentCurrency: 0, quotedAt: new Date(),
    },
  } as any)
  bookingIds.push(booking._id)
  return booking
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await User.create({
    email: `wa-supplier-${rand()}@test.bookcars.ma`, fullName: 'WA Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
    blacklisted: false, payLater: true, whatsappNumber: '+212 6 12 34 56 78',
  })
  userIds.push(supplier._id)
  supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })

  driver = await User.create({
    email: `wa-driver-${rand()}@test.bookcars.ma`, fullName: 'WA Driver', phone: '+212600000001',
    language: 'en', type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false,
  })
  userIds.push(driver._id)
  driverToken = await authHelper.encryptJWT({ id: driver._id.toString() })

  const counter = await User.create({
    email: `wa-counter-${rand()}@test.bookcars.ma`, fullName: 'WA Counter',
    language: 'en', type: bookcarsTypes.UserType.Staff, active: true, verified: true, blacklisted: false,
  })
  userIds.push(counter._id)
  counterToken = await authHelper.encryptJWT({ id: counter._id.toString() })
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: counter._id,
    role: bookcarsTypes.AgencyRole.CounterAgent, status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  membershipIds.push(membership._id)

  const bankDetails = await BankDetails.create({
    supplier: supplier._id, accountHolder: 'WA Supplier SARL', bankName: 'Test Bank',
    iban: 'MA64011519000001205000534921', swiftBic: 'BCMAMAMC',
  } as any)
  bankDetailsIds.push(bankDetails._id)

  const valueEn = await LocationValue.create({ language: 'en', value: `WA Casablanca ${rand()}` })
  locationValueIds.push(valueEn._id)
  location = await Location.create({ country: oid(), values: [valueEn._id] })
  locationIds.push(location._id)
  car = await Car.create({
    name: 'WA car', supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  carIds.push(car._id)
})

afterAll(async () => {
  await RentalPayment.deleteMany({ booking: { $in: bookingIds } })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await BankDetails.deleteMany({ _id: { $in: bankDetailsIds } })
  await AgencyMembership.deleteMany({ _id: { $in: membershipIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: locationValueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('WhatsApp payment flow', () => {
  it('customer declares by sessionId; retry is idempotent; a different amount while pending is 409', async () => {
    const booking = await makeBooking('declare')
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId })
    expect(res.status).toBe(201)
    expect(res.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    expect(res.body.method).toBe(bookcarsTypes.RentalPaymentMethod.BankTransfer)
    expect(res.body.source).toBe(bookcarsTypes.RentalPaymentSource.WhatsApp)
    expect(res.body.amount).toBe(900)

    const retry = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId, amount: 900 })
    expect(retry.status).toBe(200)
    expect(retry.body._id).toBe(res.body._id)

    const different = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId, amount: 450 })
    expect(different.status).toBe(409)

    // The claim is in the staff queue with the money in view.
    const queue = await appRequest(app).get('/api/rental-payments/whatsapp-queue').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(queue.status).toBe(200)
    const row = queue.body.rows.find((r: any) => r.payment._id === res.body._id)
    expect(row).toBeDefined()
    expect(row.bookingReference).toBe(booking.reference)
    expect(row.outstandingBalance).toBe(900)
    expect(row.driverName).toBe('WA Driver')
  })

  it('rejects declarations without owner identity and over the outstanding balance', async () => {
    const booking = await makeBooking('guard')
    const anon = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: 'wrong-session' })
    expect(anon.status).toBe(403)

    const over = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({ amount: 901 })
    expect(over.status).toBe(409)
  })

  it('counter agents never confirm or reject; supplier confirm posts and confirms the booking', async () => {
    const booking = await makeBooking('confirm')
    const declared = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({})
    expect(declared.status).toBe(201)
    const paymentId = declared.body._id

    const counterConfirm = await appRequest(app)
      .post(`/api/rental-payments/${paymentId}/confirm`)
      .set(env.X_ACCESS_TOKEN, counterToken)
      .send({})
    expect(counterConfirm.status).toBe(403)

    const counterReject = await appRequest(app)
      .post(`/api/rental-payments/${paymentId}/reject-whatsapp`)
      .set(env.X_ACCESS_TOKEN, counterToken)
      .send({ reason: 'Not received yet' })
    expect(counterReject.status).toBe(403)

    const confirmed = await appRequest(app)
      .post(`/api/rental-payments/${paymentId}/confirm`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(String(confirmed.body.confirmedBy)).toBe(supplier._id.toString())
    expect(confirmed.body.confirmedAt).toBeDefined()

    const fresh = await Booking.findById(booking._id).lean()
    expect(fresh?.status).toBe(bookcarsTypes.BookingStatus.Paid)
    expect(fresh?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)

    const again = await appRequest(app)
      .post(`/api/rental-payments/${paymentId}/confirm`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(again.status).toBe(409)
  })

  it('double-confirm race posts exactly once', async () => {
    const booking = await makeBooking('race')
    const declared = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId })
    expect(declared.status).toBe(201)
    const [a, b] = await Promise.all([
      appRequest(app).post(`/api/rental-payments/${declared.body._id}/confirm`).set(env.X_ACCESS_TOKEN, supplierToken).send({}),
      appRequest(app).post(`/api/rental-payments/${declared.body._id}/confirm`).set(env.X_ACCESS_TOKEN, supplierToken).send({}),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const posted = await RentalPayment.countDocuments({
      booking: booking._id, status: bookcarsTypes.RentalPaymentStatus.Posted,
    })
    expect(posted).toBe(1)
  })

  it('reject records who/when/why, shows on the booking, and the customer may declare again', async () => {
    const booking = await makeBooking('reject')
    const declared = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId })
    expect(declared.status).toBe(201)

    const noReason = await appRequest(app)
      .post(`/api/rental-payments/${declared.body._id}/reject-whatsapp`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(noReason.status).toBe(400)

    const rejected = await appRequest(app)
      .post(`/api/rental-payments/${declared.body._id}/reject-whatsapp`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ reason: 'Transfer not received on our account' })
    expect(rejected.status).toBe(200)
    expect(rejected.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Rejected)
    expect(rejected.body.rejectionReason).toBe('Transfer not received on our account')
    expect(String(rejected.body.rejectedBy)).toBe(supplier._id.toString())

    const detail = await appRequest(app)
      .get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail.status).toBe(200)
    expect(detail.body.whatsappPayment.enabled).toBe(true)
    expect(detail.body.whatsappPayment.whatsappNumber).toBe('+212 6 12 34 56 78')
    expect(detail.body.whatsappPayment.bankDetails.iban).toBe('MA64011519000001205000534921')
    expect(detail.body.whatsappPayment.amountDue).toBe(900)
    expect(detail.body.whatsappPayment.pendingClaim).toBeNull()
    expect(detail.body.whatsappPayment.lastRejection.reason).toBe('Transfer not received on our account')

    const again = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId })
    expect(again.status).toBe(201)
    expect(again.body._id).not.toBe(declared.body._id)
  })

  it('agency without a WhatsApp number: feature hidden and declaration refused', async () => {
    const otherSupplier = await User.create({
      email: `wa-other-${rand()}@test.bookcars.ma`, fullName: 'WA Other Supplier',
      language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
      blacklisted: false, payLater: true,
    })
    userIds.push(otherSupplier._id)
    const booking = await makeBooking('disabled', { supplierId: otherSupplier._id })

    const detail = await appRequest(app)
      .get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail.status).toBe(200)
    expect(detail.body.whatsappPayment.enabled).toBe(false)

    const declared = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: booking.sessionId })
    expect(declared.status).toBe(409)
  })
})
