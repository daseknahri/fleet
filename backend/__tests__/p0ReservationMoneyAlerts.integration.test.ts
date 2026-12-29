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
import ContractCharge from '../src/models/ContractCharge'
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'
import Notification from '../src/models/Notification'
import ReturnAlert from '../src/models/ReturnAlert'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'

// P0 2026-12-18 — reservation / money / return-alerts.
// Money: ChargeCash (new money, drawer) vs Charge (deposit-kept).
// Extension conflict payload + partial extend. Return alerts stages.
const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: { checkout: { sessions: { retrieve: jest.fn() } }, paymentIntents: { retrieve: jest.fn() }, refunds: { create: jest.fn() } },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({ getOrder: jest.fn(), refundCapture: jest.fn() }))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({ sendMail: mailSendMock }))

let app: any
let supplier: any
let driver: any
let location: any
let car: any
let supplierToken: string
const day = 86400000
const rand = () => Math.random().toString(36).slice(2)
const at = (days: number, hours = 10) => {
  const d = new Date(Date.now() + days * day)
  d.setHours(hours, 0, 0, 0)
  return d
}
const ids: mongoose.Types.ObjectId[] = []
const track = (doc: any) => {
 ids.push(doc._id); return doc 
}

const snapshot = (rentalTotal: number, depositAmount: number) => ({
  version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
  rentalTotal, depositAmount, amountDueNow: 0, amountDueNowInPaymentCurrency: 0, quotedAt: new Date(),
})

const makeBooking = async (over: Record<string, unknown> = {}) => track(await Booking.create({
  supplier: supplier._id, car: car._id, driver: driver._id,
  pickupLocation: location._id, dropOffLocation: location._id,
  from: at(-2), to: at(1),
  status: bookcarsTypes.BookingStatus.Paid,
  lifecycle: bookcarsTypes.ContractLifecycle.Active,
  price: 1000,
  financialSnapshot: snapshot(1000, 2000),
  ...over,
} as any))

const makeCar = async () => track(await Car.create({
  name: `P0 car ${rand()}`, supplier: supplier._id, minimumAge: 21, locations: [location._id],
  dailyPrice: 300, deposit: 3000, available: true,
  type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Manual,
  aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
  mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
  collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
  range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
} as any))

const postLedger = async (bookingId: unknown, amount: number, purpose: bookcarsTypes.RentalPaymentPurpose) => track(await RentalPayment.create({
  supplier: supplier._id, booking: bookingId, date: new Date(), amount, currency: 'MAD',
  method: bookcarsTypes.RentalPaymentMethod.Cash, purpose,
  direction: bookcarsTypes.RentalPaymentDirection.Credit,
  source: bookcarsTypes.RentalPaymentSource.Manual,
  status: bookcarsTypes.RentalPaymentStatus.Posted,
} as any))

const approvedCharge = async (bookingId: unknown, amount: number) => track(await ContractCharge.create({
  booking: bookingId, supplier: supplier._id, type: 'damage', amount, currency: 'MAD',
  status: bookcarsTypes.ApprovalDecision.Approved, reason: 'damage test',
} as any))

const pay = (bookingId: unknown, amount: number, purpose: string) => appRequest(app)
  .post('/api/rental-payments').set(env.X_ACCESS_TOKEN, supplierToken)
  .send({
    booking: String(bookingId), date: new Date(), amount, method: 'cash', purpose,
    direction: 'credit', idempotencyKey: `p0-${rand()}-${rand()}`,
  })

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = track(await User.create({
    email: `p0-supplier-${rand()}@test.bookcars.ma`, fullName: 'P0 Supplier', language: 'en',
    type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  }))
  supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  driver = track(await User.create({
    email: `p0-driver-${rand()}@test.bookcars.ma`, fullName: 'P0 Driver', phone: '+212600000000', language: 'en',
    type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false, supplier: supplier._id,
  }))
  const value = track(await LocationValue.create({ language: 'en', value: `P0 Tangier ${rand()}` }))
  location = track(await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] }))
  car = track(await Car.create({
    name: 'P0 car', supplier: supplier._id, minimumAge: 21, locations: [location._id],
    dailyPrice: 300, deposit: 3000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
  } as any))
  track(await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD',
    openedAt: new Date(Date.now() - 3600000), openedBy: supplier._id, openingBalance: 0,
    status: bookcarsTypes.CashSessionStatus.Open,
  } as any))
})

afterAll(async () => {
  if (!supplier) {
 await databaseHelper.close().catch(() => undefined); return 
}
  await ReturnAlert.deleteMany({ supplier: supplier._id })
  await CashMovement.deleteMany({ supplier: supplier._id })
  await RentalPayment.deleteMany({ supplier: supplier._id })
  await ContractCharge.deleteMany({ supplier: supplier._id })
  await Booking.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Notification.deleteMany({ user: driver?._id })
  await Car.deleteMany({ _id: car?._id })
  await Location.deleteMany({ _id: location?._id })
  await User.deleteMany({ _id: { $in: [supplier._id, driver?._id].filter(Boolean) } })
  await databaseHelper.close()
})

describe('P0 money: charge cash vs deposit-kept', () => {
  it('staff create carries a financial snapshot with clamped deposit', async () => {
    const res = await appRequest(app).post('/api/create-booking').set(env.X_ACCESS_TOKEN, supplierToken).send({
      booking: {
        supplier: supplier._id.toString(), car: car._id.toString(), driver: driver._id.toString(),
        pickupLocation: location._id.toString(), dropOffLocation: location._id.toString(),
        from: at(30), to: at(33), status: bookcarsTypes.BookingStatus.Pending, price: 1,
      },
    })
    expect(res.status).toBe(200)
    expect(res.body.financialSnapshot.rentalTotal).toBeGreaterThan(0)
    expect(res.body.financialSnapshot.depositAmount).toBe(3000)
    track(res.body)
  })

  it('damage paid in cash does not double-collect from deposit', async () => {
    const booking = await makeBooking()
    await postLedger(booking._id, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    await postLedger(booking._id, 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
    await approvedCharge(booking._id, 300)
    const cash = await pay(booking._id, 300, 'chargeCash')
    expect([200, 201]).toContain(cash.status)
    // Drawer movement exists for the new money.
    const movements = await CashMovement.find({ rentalPayment: cash.body._id })
    expect(movements.length).toBe(1)
    // Deposit-kept allowance is now 0.
    const remaining = await appRequest(app)
      .get(`/api/rental-payments/bookings/${booking._id}/purpose-remaining?purpose=charge`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(remaining.body.remaining).toBe(0)
    // Manual Charge credit is refused with guidance.
    const manual = await pay(booking._id, 1, 'charge')
    expect(manual.status).toBe(400)
    expect(String(manual.text)).toContain('chargeCash')
  })

  it('no-deposit damage is payable as chargeCash', async () => {
    const booking = await makeBooking({ financialSnapshot: snapshot(1000, 0) })
    await postLedger(booking._id, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    await approvedCharge(booking._id, 300)
    const cash = await pay(booking._id, 300, 'chargeCash')
    expect([200, 201]).toContain(cash.status)
  })

  it('rent overpayment offsets charge allowance', async () => {
    const booking = await makeBooking({ price: 800, financialSnapshot: snapshot(800, 3000) })
    await postLedger(booking._id, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    await approvedCharge(booking._id, 300)
    const remaining = await appRequest(app)
      .get(`/api/rental-payments/bookings/${booking._id}/purpose-remaining?purpose=chargeCash`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(remaining.body.remaining).toBe(100)
  })
})

describe('P0 extension conflict', () => {
  it('409 carries conflict ref/dates/maxFreeTo and partial extend works', async () => {
    const extCar = await makeCar()
    const a = await makeBooking({ car: extCar._id, from: at(-1), to: at(1) })
    const b = await makeBooking({
      car: extCar._id, from: at(2), to: at(5),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    })
    await Booking.updateOne({ _id: b._id }, { $set: { reference: 'GA-P0-B' } })
    const conflict = await appRequest(app).post(`/api/bookings/${a._id}/amend`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ from: at(-1), to: at(4), reason: 'client wants extension' })
    expect(conflict.status).toBe(409)
    expect(conflict.body.code).toBe('EXTENSION_CONFLICT')
    expect(conflict.body.conflict.reference).toBe('GA-P0-B')
    expect(conflict.body.conflict.clientName).toBe('P0 Driver')
    expect(new Date(conflict.body.maxFreeTo).getTime()).toBe(at(2).getTime())
    const partial = await appRequest(app).post(`/api/bookings/${a._id}/amend`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ from: at(-1), to: conflict.body.maxFreeTo, reason: 'partial extension to max free' })
    expect(partial.status).toBe(200)
    const after = await Booking.findById(a._id).lean()
    expect(after?.paymentDueBy).toBeTruthy()
    // Client notified of amend success.
    const notes = await Notification.find({ user: driver._id })
    expect(notes.some((n: any) => String(n.message).includes('amended'))).toBe(true)
  })

  it('date-only amend of snapshot-less booking never zeroes deposit', async () => {
    const snapCar = await makeCar()
    const booking = await makeBooking({ car: snapCar._id, financialSnapshot: undefined, price: 900, from: at(-1), to: at(2) })
    await Booking.updateOne({ _id: booking._id }, { $unset: { financialSnapshot: 1 } })
    await postLedger(booking._id, 3000, bookcarsTypes.RentalPaymentPurpose.Deposit)
    const res = await appRequest(app).post(`/api/bookings/${booking._id}/amend`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ from: at(-1), to: at(3), reason: 'extend one day' })
    expect(res.status).toBe(200)
    const after = await Booking.findById(booking._id).lean()
    expect(after?.financialSnapshot?.depositAmount).toBe(3000)
  })

  it('deny stores reason and notifies client', async () => {
    const booking = await makeBooking({
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      status: bookcarsTypes.BookingStatus.Pending,
      from: at(3), to: at(5),
      amendRequest: true, amendRequestFrom: at(3), amendRequestTo: at(7), amendRequestReason: 'please extend',
    })
    const res = await appRequest(app).post(`/api/bookings/${booking._id}/decide-amend-request`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ decision: 'deny', reason: 'car reserved for next client' })
    expect(res.status).toBe(200)
    const after = await Booking.findById(booking._id).lean()
    expect((after as any)?.amendDecision?.reason).toBe('car reserved for next client')
    const notes = await Notification.find({ user: driver._id })
    expect(notes.some((n: any) => String(n.message).includes('declined'))).toBe(true)
  })
})

describe('P0 return alerts', () => {
  it('tomorrow, returnDay and late paid-in-full stages alert; ack/snooze/contact shared', async () => {
    const tomorrow = await makeBooking({ car: (await makeCar())._id, from: at(-2), to: at(1) })
    const today = await makeBooking({ car: (await makeCar())._id, from: at(-2), to: at(0, 23) })
    const late = await makeBooking({ car: (await makeCar())._id, from: at(-3), to: at(-1) })
    await postLedger(late._id, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    await postLedger(late._id, 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
    const notActive = await makeBooking({
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      status: bookcarsTypes.BookingStatus.Pending, from: at(0, 12), to: at(1),
    })
    const list = await appRequest(app).get('/api/return-alerts').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(list.status).toBe(200)
    const byBooking = new Map<string, any>(list.body.alerts.map((a: any) => [a.bookingId, a]))
    expect(byBooking.get(String(tomorrow._id))?.stage).toBe('tomorrow')
    expect(byBooking.get(String(today._id))?.stage).toBe('returnDay')
    expect(byBooking.get(String(late._id))?.stage).toBe('late')
    expect(byBooking.get(String(late._id))?.cashToCollect).toBe(0)
    expect(byBooking.has(String(notActive._id))).toBe(false)

    const ack = await appRequest(app).post(`/api/bookings/${late._id}/return-alert/ack`)
      .set(env.X_ACCESS_TOKEN, supplierToken).send({ outcome: 'client confirmed returning 18:00' })
    expect({ status: ack.status, body: ack.text }).toEqual({ status: 200, body: ack.text })
    const contact = await appRequest(app).post(`/api/bookings/${today._id}/return-alert/contact-log`)
      .set(env.X_ACCESS_TOKEN, supplierToken).send({ channel: 'call', outcome: 'confirmed 17:00' })
    expect(contact.status).toBe(200)
    const snooze = await appRequest(app).post(`/api/bookings/${tomorrow._id}/return-alert/snooze`)
      .set(env.X_ACCESS_TOKEN, supplierToken).send({ minutes: 60 })
    expect(snooze.status).toBe(200)
    const list2 = await appRequest(app).get('/api/return-alerts').set(env.X_ACCESS_TOKEN, supplierToken)
    const ids2 = list2.body.alerts.map((a: any) => a.bookingId)
    expect(ids2).not.toContain(String(late._id))
    expect(ids2).not.toContain(String(tomorrow._id))
    expect(ids2).toContain(String(today._id))
    const bookingAfter = await Booking.findById(today._id).lean()
    expect((bookingAfter as any)?.contactLog?.length).toBeGreaterThan(0)
  })

  it('contact log on confirm queue', async () => {
    const booking = await makeBooking({
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      status: bookcarsTypes.BookingStatus.Pending, from: at(2), to: at(4),
    })
    const res = await appRequest(app).post(`/api/bookings/${booking._id}/contact-log`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ channel: 'call', outcome: 'confirmed by phone', context: 'confirm-queue' })
    expect(res.status).toBe(200)
    expect(res.body.contactLog[0].outcome).toBe('confirmed by phone')
  })
})
