import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import Invoice from '../src/models/Invoice'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'

// GA round-8 Group 5 — checkout/lifecycle/search/amend P3s
// (R8-13, R8-14, R8-40, R8-41 deleteTempBooking leg, R8-42, R8-44
// update leg). R8-15 lives in r6-17-confirmedHoldSearch, R8-16/R8-43/
// R8-44-amend in gh01AmendReturnReview, R8-17 in gh24ExpenseLink,
// R8-41 issue + sweeper legs in financeF7 / webhookSweeper.
// Harness shape: r6-20 (supplier Owner token, admin token, one car
// per booking unless a test needs a shared car).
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

const day = 86400000
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const at = (days: number) => new Date(Date.now() + days * day)

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
const fixtureInvoiceIds: mongoose.Types.ObjectId[] = []

let adminToken: string
let supplier: any
let supplierToken: string
let location: any
let location2: any

const snapshot = (rentalTotal: number) => ({
  version: 1,
  baseCurrency: 'MAD',
  paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
  rentalTotal,
  depositAmount: 0,
  amountDueNow: rentalTotal,
  amountDueNowInPaymentCurrency: rentalTotal,
  quotedAt: new Date(),
})

const makeDriver = async (label: string, opts: {
  clientStatus?: bookcarsTypes.ClientStatus,
  blacklisted?: boolean,
  verified?: boolean,
} = {}) => {
  const driver = await User.create({
    email: `r8g5-driver-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R8-G5 Driver ${label}`,
    phone: '+212600000001',
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: opts.verified ?? true, blacklisted: opts.blacklisted ?? false,
    ...(opts.clientStatus ? { clientStatus: opts.clientStatus } : {}),
  })
  fixtureUserIds.push(driver._id)
  return driver
}

const makeCar = async (label: string, opts: {
  available?: boolean,
  operationalStatus?: bookcarsTypes.CarOperationalStatus,
  insuranceExpiryDate?: Date,
  locations?: mongoose.Types.ObjectId[],
} = {}) => {
  const car = await Car.create({
    name: `R8-G5 car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: opts.locations || [location._id], dailyPrice: 100, deposit: 250,
    available: opts.available ?? true,
    ...(opts.operationalStatus ? { operationalStatus: opts.operationalStatus } : {}),
    ...(opts.insuranceExpiryDate ? { insuranceExpiryDate: opts.insuranceExpiryDate } : {}),
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  return car
}

const makeBooking = async (
  label: string,
  opts: {
    car?: any,
    driver?: any,
    fromOffsetDays?: number,
    toOffsetDays?: number,
    status?: bookcarsTypes.BookingStatus,
    lifecycle?: bookcarsTypes.ContractLifecycle,
    trashed?: boolean,
    withSnapshot?: boolean,
    cancellation?: boolean,
    pickupLocation?: mongoose.Types.ObjectId,
    dropOffLocation?: mongoose.Types.ObjectId,
  } = {},
) => {
  const car = opts.car || await makeCar(label)
  const driver = opts.driver || await makeDriver(label)
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: opts.pickupLocation || location._id,
    dropOffLocation: opts.dropOffLocation || location._id,
    from: at(opts.fromOffsetDays ?? 1),
    to: at(opts.toOffsetDays ?? 3),
    status: opts.status || bookcarsTypes.BookingStatus.Pending,
    lifecycle: opts.lifecycle || bookcarsTypes.ContractLifecycle.Draft,
    price: 1000,
    cancellation: opts.cancellation ?? true,
    ...(opts.withSnapshot ? { financialSnapshot: snapshot(1000) } : {}),
    ...(opts.trashed ? { deletedAt: new Date() } : {}),
  } as any)
  fixtureBookingIds.push(booking._id)
  return { car, driver, booking }
}

const updatePayload = (stored: any, overrides: Record<string, unknown> = {}) => ({
  booking: {
    _id: stored._id.toString(),
    supplier: stored.supplier.toString(),
    car: stored.car.toString(),
    driver: stored.driver.toString(),
    pickupLocation: stored.pickupLocation.toString(),
    dropOffLocation: stored.dropOffLocation.toString(),
    from: stored.from, to: stored.to,
    status: stored.status,
    cancellation: stored.cancellation ?? false,
    amendments: stored.amendments ?? false,
    theftProtection: false, collisionDamageWaiver: false, fullInsurance: false,
    price: stored.price, additionalDriver: false,
    ...overrides,
  },
  ...(overrides.reason ? { reason: overrides.reason } : {}),
})

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r8g5-admin', email: `r8g5-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })

  supplier = await User.create({
    email: `r8g5-supplier-${rand()}@test.bookcars.ma`, fullName: 'R8-G5 Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  const valueEn = await LocationValue.create({ language: 'en', value: `R8-G5 Casablanca Airport ${rand()}` })
  fixtureLocationValueIds.push(valueEn._id)
  location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const value2 = await LocationValue.create({ language: 'en', value: `R8-G5 Rabat Airport ${rand()}` })
  fixtureLocationValueIds.push(value2._id)
  location2 = await Location.create({ country: oid(), values: [value2._id] })
  fixtureLocationIds.push(location2._id)
})

afterAll(async () => {
  await Invoice.deleteMany({ _id: { $in: fixtureInvoiceIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('R8-13 — one blocked-client guard across checkout/update/reactivation/confirm', () => {
  it('blocked client checks out with own email → 403 CLIENT_BLOCKED, no booking, no payment intent', async () => {
    const blocked = await makeDriver('checkout-blocked', { clientStatus: bookcarsTypes.ClientStatus.Blocked })
    const car = await makeCar('checkout-blocked')
    const before = await Booking.countDocuments({ driver: blocked._id })
    const payload = {
      booking: {
        supplier: supplier._id.toString(),
        car: car._id.toString(),
        pickupLocation: location._id.toString(),
        dropOffLocation: location._id.toString(),
        from: at(150).toISOString(),
        to: at(153).toISOString(),
        status: bookcarsTypes.BookingStatus.Pending,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 300,
        additionalDriver: false,
      },
      driver: {
        fullName: blocked.fullName,
        email: blocked.email,
        phone: blocked.phone,
        birthDate: new Date('1990-01-01'),
        language: 'en',
      },
      paymentMode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      currency: 'MAD',
      paymentGateway: bookcarsTypes.PaymentGateway.Stripe,
    }
    const res = await appRequest(app).post('/api/checkout').send(payload)
    expect(res.status).toBe(403)
    expect(String(res.text)).toContain('CLIENT_BLOCKED')
    expect(await Booking.countDocuments({ driver: blocked._id })).toBe(before)
  })

  it('blacklisted driver re-assigned via update() → 403 CLIENT_BLOCKED', async () => {
    const { booking } = await makeBooking('update-reselect')
    const blacklisted = await makeDriver('update-blacklisted', { blacklisted: true })
    const stored = await Booking.findById(booking._id).lean()
    const res = await appRequest(app).put('/api/update-booking')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(updatePayload(stored!, { driver: blacklisted._id.toString() }))
    expect(res.status).toBe(403)
    expect(String(res.text)).toContain('CLIENT_BLOCKED')
    const after = await Booking.findById(booking._id).lean()
    expect(after?.driver.toString()).toBe(stored!.driver.toString())
  })

  it('reactivating a booking whose current driver was blocked since → 403 on both update() and updateStatus()', async () => {
    const blocked = await makeDriver('reactivate-blocked', { clientStatus: bookcarsTypes.ClientStatus.Blocked })
    const { booking } = await makeBooking('reactivate-blocked', {
      driver: blocked, status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
    })
    // update() path
    const stored = await Booking.findById(booking._id).lean()
    let res = await appRequest(app).put('/api/update-booking')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(updatePayload(stored!, { status: bookcarsTypes.BookingStatus.Pending, reason: 'Customer asked to reactivate' }))
    expect(res.status).toBe(403)
    expect(String(res.text)).toContain('CLIENT_BLOCKED')
    // updateStatus() path
    res = await appRequest(app).post('/api/update-booking-status')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [booking._id.toString()], status: bookcarsTypes.BookingStatus.Pending, reason: 'Customer asked to reactivate' })
    expect(res.status).toBe(403)
    expect(String(res.text)).toContain('CLIENT_BLOCKED')
    const after = await Booking.findById(booking._id).lean()
    expect(after?.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(after?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)
  })

  it('confirming a booking whose driver was blocked since → 403, booking unchanged', async () => {
    const blocked = await makeDriver('confirm-blocked', { clientStatus: bookcarsTypes.ClientStatus.Blocked })
    const { booking } = await makeBooking('confirm-blocked', { driver: blocked })
    const res = await appRequest(app).post(`/api/bookings/${booking._id.toString()}/confirm-reservation`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(res.status).toBe(403)
    expect(String(res.text)).toContain('CLIENT_BLOCKED')
    const after = await Booking.findById(booking._id).lean()
    expect(after?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Draft)
    expect(after?.status).toBe(bookcarsTypes.BookingStatus.Pending)
  })
})

describe('R8-14 — pairwise intra-batch overlap check in restoreBookings', () => {
  it('two trashed overlapping bookings for one car, restore both in one call → 409, both stay trashed', async () => {
    const car = await makeCar('restore-batch')
    const first = await makeBooking('restore-batch-1', { car, fromOffsetDays: 1, toOffsetDays: 3, status: bookcarsTypes.BookingStatus.Paid, trashed: true })
    const second = await makeBooking('restore-batch-2', { car, fromOffsetDays: 2, toOffsetDays: 4, status: bookcarsTypes.BookingStatus.Paid, trashed: true })
    const res = await appRequest(app).post('/api/restore-bookings')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [first.booking._id.toString(), second.booking._id.toString()] })
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('OVERLAP')
    expect((await Booking.findById(first.booking._id).lean())?.deletedAt).not.toBeNull()
    expect((await Booking.findById(second.booking._id).lean())?.deletedAt).not.toBeNull()
  })

  it('restore one, then the other → second 409s', async () => {
    const car = await makeCar('restore-seq')
    const first = await makeBooking('restore-seq-1', { car, fromOffsetDays: 1, toOffsetDays: 3, status: bookcarsTypes.BookingStatus.Paid, trashed: true })
    const second = await makeBooking('restore-seq-2', { car, fromOffsetDays: 2, toOffsetDays: 4, status: bookcarsTypes.BookingStatus.Paid, trashed: true })
    let res = await appRequest(app).post('/api/restore-bookings')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [first.booking._id.toString()] })
    expect(res.status).toBe(200)
    res = await appRequest(app).post('/api/restore-bookings')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [second.booking._id.toString()] })
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('OVERLAP')
    expect((await Booking.findById(second.booking._id).lean())?.deletedAt).not.toBeNull()
  })
})

describe('R8-40 — restore re-validates car operational status + documents', () => {
  it('trashed booking whose car went Maintenance → restore 409, stays trashed', async () => {
    const { booking } = await makeBooking('restore-maintenance', {
      trashed: true,
      car: await makeCar('restore-maintenance', { operationalStatus: bookcarsTypes.CarOperationalStatus.Maintenance }),
    })
    const res = await appRequest(app).post('/api/restore-bookings')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [booking._id.toString()] })
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('CAR_NOT_BOOKABLE')
    expect((await Booking.findById(booking._id).lean())?.deletedAt).not.toBeNull()
  })

  it('car with expired insurance → restore 409 EXPIRED_DOCUMENT_BLOCKS_RESTORE', async () => {
    const { booking } = await makeBooking('restore-expired-doc', {
      trashed: true,
      car: await makeCar('restore-expired-doc', { insuranceExpiryDate: new Date(Date.now() - day) }),
    })
    const res = await appRequest(app).post('/api/restore-bookings')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [booking._id.toString()] })
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('EXPIRED_DOCUMENT_BLOCKS_RESTORE')
    expect((await Booking.findById(booking._id).lean())?.deletedAt).not.toBeNull()
  })

  it('InService car with valid documents → restore still succeeds', async () => {
    const { booking } = await makeBooking('restore-ok', { trashed: true })
    const res = await appRequest(app).post('/api/restore-bookings')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ids: [booking._id.toString()] })
    expect(res.status).toBe(200)
    expect((await Booking.findById(booking._id).lean())?.deletedAt).toBeUndefined()
  })
})

describe('R8-42 — cancel requests refused on dead bookings at filing time', () => {
  it('cancel request on a Void booking → 409 TEMP_BOOKING, no flag set', async () => {
    const { driver, booking } = await makeBooking('cancel-void', { status: bookcarsTypes.BookingStatus.Void })
    const token = await authHelper.encryptJWT({ id: driver._id.toString() })
    const res = await appRequest(app).post(`/api/cancel-booking/${booking._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('TEMP_BOOKING')
    expect((await Booking.findById(booking._id).lean())?.cancelRequest).toBeFalsy()
  })

  it('cancel request on an already-Cancelled booking → 409 ALREADY_CANCELLED, no flag set', async () => {
    const { driver, booking } = await makeBooking('cancel-cancelled', {
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
    })
    const token = await authHelper.encryptJWT({ id: driver._id.toString() })
    const res = await appRequest(app).post(`/api/cancel-booking/${booking._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('ALREADY_CANCELLED')
    expect((await Booking.findById(booking._id).lean())?.cancelRequest).toBeFalsy()
  })

  it('cancel request on a Completed booking → 409 CANCEL_AFTER_HANDOVER, no flag set', async () => {
    const { driver, booking } = await makeBooking('cancel-completed', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
    })
    const token = await authHelper.encryptJWT({ id: driver._id.toString() })
    const res = await appRequest(app).post(`/api/cancel-booking/${booking._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('CANCEL_AFTER_HANDOVER')
    expect((await Booking.findById(booking._id).lean())?.cancelRequest).toBeFalsy()
  })

  it('live Pending booking → still files', async () => {
    const { driver, booking } = await makeBooking('cancel-live')
    const token = await authHelper.encryptJWT({ id: driver._id.toString() })
    const res = await appRequest(app).post(`/api/cancel-booking/${booking._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(200)
    expect((await Booking.findById(booking._id).lean())?.cancelRequest).toBe(true)
  })
})

describe('R8-44 — update() enforces available:false on vehicle (re)selection', () => {
  it('vehicle re-select to an available:false car → 409 CAR_NOT_BOOKABLE', async () => {
    const { booking } = await makeBooking('update-reselect-delisted')
    const delisted = await makeCar('update-reselect-delisted', { available: false })
    const stored = await Booking.findById(booking._id).lean()
    const res = await appRequest(app).put('/api/update-booking')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(updatePayload(stored!, { car: delisted._id.toString() }))
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('CAR_NOT_BOOKABLE')
    expect((await Booking.findById(booking._id).lean())?.car.toString()).toBe(stored!.car.toString())
  })

  it('same-car location correction on an available:false car → still allowed', async () => {
    const car = await makeCar('update-samecar-delisted', {
      available: false, locations: [location._id, location2._id],
    })
    const { booking } = await makeBooking('update-samecar-delisted', { car })
    const stored = await Booking.findById(booking._id).lean()
    const res = await appRequest(app).put('/api/update-booking')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(updatePayload(stored!, { dropOffLocation: location2._id.toString() }))
    expect(res.status).toBe(200)
    expect((await Booking.findById(booking._id).lean())?.dropOffLocation.toString()).toBe(location2._id.toString())
  })
})

describe('R8-41 — deleteTempBooking voids the hold Draft invoice and cleans up the guest', () => {
  it('pay-later guest hold → cancel → hold gone, Draft invoice voided, guest account gone', async () => {
    const guest = await makeDriver('hold-guest', { verified: false })
    // A pay-later guest never carries expireAt (checkout stamps it
    // only for non-pay-later guests): the old cleanup missed exactly
    // this guest.
    expect((guest as any).expireAt ?? null).toBeNull()
    const car = await makeCar('hold-guest')
    const sessionId = `cs_test_r841_${rand()}`
    const booking = await Booking.create({
      supplier: supplier._id, car: car._id, driver: guest._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: at(1), to: at(3),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      price: 1000, cancellation: true,
      sessionId,
      expireAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      financialSnapshot: snapshot(1000),
    } as any)
    fixtureBookingIds.push(booking._id)
    const invoice = await Invoice.create({
      supplier: supplier._id, booking: booking._id,
      status: bookcarsTypes.InvoiceStatus.Draft, currency: 'MAD',
      subtotal: 1000, taxAmount: 0, total: 1000,
    })
    fixtureInvoiceIds.push(invoice._id)

    const res = await appRequest(app)
      .delete(`/api/delete-temp-booking/${booking._id.toString()}/${sessionId}`)
    expect(res.status).toBe(200)
    expect(await Booking.findById(booking._id).lean()).toBeNull()
    expect((await Invoice.findById(invoice._id).lean())?.status).toBe(bookcarsTypes.InvoiceStatus.Voided)
    expect(await User.findById(guest._id).lean()).toBeNull()
  })
})
