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
import AgencyMembership from '../src/models/AgencyMembership'

// GA round-10 Wave 7 — NEW-01 (P1, supplier bcrypt hash leak).
// populateBookingForDetail populated `supplier` and `car.supplier`
// with no field restriction, so the amend / staff-cancel /
// confirm-reservation write paths returned the agency owner's full
// User doc including the bcrypt hash to any ManageBookings staff
// caller. The fix whitelists both populates to the same public fields
// getBooking reshapes to, and the User schema strips `password` from
// every serialised User (defence in depth for non-lean paths).
// Every write path that returns the populated booking is covered here:
// amend, staff-cancel (Manager AND CounterAgent callers), admin-create
// and confirm-reservation — plus the schema transform itself.
// All fixtures are synthetic and removed by exact ID in afterAll.
// (Mocks copied from the Wave-6 file: the app + mailer must load mocked.)

const mockConvert: any = jest.fn()
jest.unstable_mockModule('../../packages/currency-converter/index.js', () => ({
  __esModule: true,
  default: class MockCurrencyConverter {
    params: { from: string, to: string, amount: number }
    constructor(params: { from: string, to: string, amount: number }) {
      this.params = params
    }
    async convert() {
      return mockConvert(this.params.amount, this.params.from, this.params.to)
    }
  },
  currencies: ['MAD', 'EUR', 'USD'],
}))

const stripeIntentCreate: any = jest.fn()
const stripeIntentRetrieve: any = jest.fn()
const stripeRefundCreate: any = jest.fn()
const stripeChargeRetrieve: any = jest.fn()
const stripeCustomersList: any = jest.fn()
const stripeCustomersCreate: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({ messageId: 'w7-test-message-id' }))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn(), create: jest.fn() } },
    customers: { list: stripeCustomersList, create: stripeCustomersCreate },
    paymentIntents: { create: stripeIntentCreate, retrieve: stripeIntentRetrieve },
    refunds: { create: stripeRefundCreate },
    charges: { retrieve: stripeChargeRetrieve },
    webhooks: { constructEvent: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const day = 86400000
const at = (days: number) => new Date(Date.now() + days * day)
const suffix = `${Date.now()}-${rand()}`

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureMembershipIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

let supplier: any
let supplierToken = ''
let managerToken = ''
let counterToken = ''
let driver: any
let location: any
let car: any

const tokenFor = (userId: mongoose.Types.ObjectId | string) =>
  authHelper.encryptJWT({ id: userId.toString() })

const makeUser = async (label: string, type: bookcarsTypes.UserType, withPassword: boolean) => {
  const row = await User.create({
    email: `r10w7-${label}-${suffix}-${rand()}@test.bookcars.ma`,
    fullName: `R10W7 ${label}`,
    language: 'en', type, active: true, verified: true, blacklisted: false,
    payLater: true,
    ...(withPassword ? { password: await authHelper.hashPassword('Un1tTest5') } : {}),
  })
  fixtureUserIds.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff, false)
  const membership = await AgencyMembership.create({
    supplier: supplier._id,
    user: user._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  fixtureMembershipIds.push(membership._id)
  return user
}

type BookingOpts = {
  status?: bookcarsTypes.BookingStatus
  lifecycle?: bookcarsTypes.ContractLifecycle
  from?: Date
  to?: Date
  price?: number
  expireAt?: Date
}

const makeBooking = async (opts: BookingOpts = {}) => {
  const price = opts.price ?? 200
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.from ?? at(1), to: opts.to ?? at(3),
    status: opts.status ?? bookcarsTypes.BookingStatus.Deposit,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Confirmed,
    price,
    sessionId: `cs-r10w7-${rand()}`,
    ...(opts.expireAt ? { expireAt: opts.expireAt } : {}),
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
      rentalTotal: price, depositAmount: 250,
      amountDueNow: price, amountDueNowInPaymentCurrency: price,
      quotedAt: new Date(),
    },
  } as any)
  fixtureBookingIds.push(booking._id)
  return booking
}

/** The leak assertion: no bcrypt hash anywhere, and no `password` key on any nested object. */
const expectNoHash = (value: unknown, label: string) => {
  const text = JSON.stringify(value)
  expect(text).not.toContain('$2b$')
  const walk = (node: unknown, path: string): void => {
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        expect(key).not.toBe('password')
        walk(child, `${path}.${key}`)
      }
    }
  }
  walk(value, label)
}

const supplierShape = (body: Record<string, unknown>) => {
  const s = body.supplier as Record<string, unknown> | undefined
  expect(s).toBeDefined()
  expect(s?._id).toBe(supplier._id.toString())
  expect(s?.fullName).toBe(supplier.fullName)
  expect(s?.password).toBeUndefined()
  const carSupplier = (body.car as Record<string, unknown> | undefined)?.supplier as Record<string, unknown> | undefined
  expect(carSupplier).toBeDefined()
  expect(carSupplier?._id).toBe(supplier._id.toString())
  expect(carSupplier?.password).toBeUndefined()
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency-owner', bookcarsTypes.UserType.Supplier, true)
  supplierToken = await tokenFor(supplier._id)
  const manager = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  managerToken = await tokenFor(manager._id)
  const counter = await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  counterToken = await tokenFor(counter._id)
  driver = await makeUser('driver', bookcarsTypes.UserType.User, false)
  const value = await LocationValue.create({ language: 'en', value: `R10W7 SFO ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  car = await Car.create({
    name: `R10W7 Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    dateBasedPrices: [],
  } as any)
  fixtureCarIds.push(car._id)
})

afterAll(async () => {
  await Invoice.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await AgencyMembership.deleteMany({ _id: { $in: fixtureMembershipIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('NEW-01 - supplier bcrypt hash must never leave the server in a booking write response', () => {
  test('amend response (Manager caller) carries no hash', async () => {
    const booking = await makeBooking()
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id}/amend`)
      .set(env.X_ACCESS_TOKEN, managerToken)
      .send({ to: at(4), reason: 'W7 amend test - extend by one day' })
    expect(res.statusCode).toBe(200)
    expectNoHash(res.body, 'amend')
    supplierShape(res.body)
  })

  test('staff-cancel response (CounterAgent caller) carries no hash', async () => {
    const booking = await makeBooking()
    // Counter staff may cancel per policy ('full'); keeping the
    // money ('none') is an Owner/Manager refund decision and 403s.
    const kept = await appRequest(app)
      .post(`/api/bookings/${booking._id}/cancel`)
      .set(env.X_ACCESS_TOKEN, counterToken)
      .send({ reason: 'W7 cancel test', refundDecision: 'none' })
    expect(kept.statusCode).toBe(403)
    expect(kept.text).toContain('DECIDE_REFUNDS_FORBIDDEN')
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id}/cancel`)
      .set(env.X_ACCESS_TOKEN, counterToken)
      .send({ reason: 'W7 cancel test', refundDecision: 'full' })
    expect(res.statusCode).toBe(200)
    expectNoHash(res.body, 'staff-cancel')
    supplierShape((res.body as Record<string, unknown>).booking as Record<string, unknown>)
  })

  test('admin-create response carries no hash', async () => {
    const payload: bookcarsTypes.UpsertBookingPayload = {
      booking: {
        supplier: supplier._id.toString(),
        car: car._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: location._id.toString(),
        dropOffLocation: location._id.toString(),
        from: at(365),
        to: at(368),
        status: bookcarsTypes.BookingStatus.Pending,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        additionalDriver: false,
      },
    }
    const res = await appRequest(app)
      .post('/api/create-booking')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expectNoHash(res.body, 'admin-create')
    fixtureBookingIds.push((res.body as Record<string, unknown>)._id as mongoose.Types.ObjectId)
  })

  test('confirm-reservation response (Owner caller) carries no hash', async () => {
    // Own window (+10d..+12d): the amend test's booking still holds
    // +1d..+4d on the same car, and the confirm re-check would 409 on
    // the overlap.
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      from: at(10),
      to: at(12),
      expireAt: at(2),
    })
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id}/confirm-reservation`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(res.statusCode).toBe(200)
    expectNoHash(res.body, 'confirm-reservation')
    supplierShape(res.body)
  })

  test('User documents never serialise the password hash', async () => {
    const doc = await User.findById(supplier._id)
    expect(doc).not.toBeNull()
    expect(doc!.password).toMatch(/^\$2b\$/)
    expect((JSON.parse(JSON.stringify(doc)) as Record<string, unknown>).password).toBeUndefined()
    expect(((doc!.toObject() as unknown) as Record<string, unknown>).password).toBeUndefined()
  })
})
