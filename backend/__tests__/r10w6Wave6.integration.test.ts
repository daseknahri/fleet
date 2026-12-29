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
import Invoice from '../src/models/Invoice'
import NotificationDelivery from '../src/models/NotificationDelivery'
import Notification from '../src/models/Notification'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import ContractInspection from '../src/models/ContractInspection'
import ContractCharge from '../src/models/ContractCharge'

// GA round-10 Wave 6 (R10-C01 / C02 / C03) — the money-truth P1s.
//   C01 late-return car stays bookable: an Active booking past `to`
//       with no return inspection blocks the car in public search AND
//       in the dashboard fleet counts, until the return inspection
//       lands and the contract completes.
//   C02 no online pay-balance: the driver pays the outstanding
//       balance online (new Stripe PaymentIntent, confirmPaymentIntent
//       verification/refund discipline); status follows the ledger.
//   C03 charges/overdue never reach the customer: charge approval and
//       the overdue chase email the driver (delivery-log dedupe).
// The app + autoReminders are imported dynamically in beforeAll,
// AFTER the mocks below are registered (same rule as fxCheckout:
// static imports would load the real Stripe client / mailer first).
// All fixtures are synthetic and removed by exact ID in afterEach.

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
const mailSendMock: any = jest.fn(async () => ({ messageId: 'w6-test-message-id' }))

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
let runAutoReminderPass: (now?: Date, opts?: { force?: boolean }) => Promise<{ overdue: number }>

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const day = 86400000
const at = (days: number) => new Date(Date.now() + days * day)
const suffix = `${Date.now()}-${rand()}`

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
const fixtureInvoiceIds: mongoose.Types.ObjectId[] = []

let admin2Id = ''
let admin2Token = ''

const tokenFor = (userId: mongoose.Types.ObjectId | string) =>
  authHelper.encryptJWT({ id: userId.toString() })

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await User.create({
    email: `r10w6-${label}-${suffix}-${rand()}@test.bookcars.ma`,
    fullName: `R10W6 ${label}`,
    language: 'en', type, active: true, verified: true, blacklisted: false,
    payLater: true,
  })
  fixtureUserIds.push(row._id)
  return row
}

const makeLocation = async (label: string) => {
  const value = await LocationValue.create({ language: 'en', value: `R10W6 ${label} ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  const location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  return location
}

const makeCar = async (supplier: any, location: any, label: string) => {
  const car = await Car.create({
    name: `R10W6 Car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    // getFrontendCars' DateBasedPrice $lookup runs $in against this
    // field: a missing field reads as null and Mongo throws
    // "$in needs an array" (car.test.ts fixtures set it to [] too).
    dateBasedPrices: [],
  } as any)
  fixtureCarIds.push(car._id)
  return car
}

type BookingOpts = {
  status?: bookcarsTypes.BookingStatus
  lifecycle?: bookcarsTypes.ContractLifecycle
  from?: Date
  to?: Date
  price?: number
  mode?: bookcarsTypes.CheckoutPaymentMode
  depositAmount?: number
  amountDueNow?: number
  expireAt?: Date
  sessionId?: string
}

const makeBooking = async (supplier: any, car: any, driver: any, location: any, opts: BookingOpts = {}) => {
  const price = opts.price ?? 200
  const mode = opts.mode ?? bookcarsTypes.CheckoutPaymentMode.Deposit
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.from ?? at(1), to: opts.to ?? at(3),
    status: opts.status ?? bookcarsTypes.BookingStatus.Deposit,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Confirmed,
    price,
    sessionId: opts.sessionId || `cs-r10w6-${rand()}`,
    ...(opts.expireAt ? { expireAt: opts.expireAt } : {}),
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode,
      rentalTotal: price, depositAmount: opts.depositAmount ?? 250,
      amountDueNow: opts.amountDueNow ?? price,
      amountDueNowInPaymentCurrency: opts.amountDueNow ?? price,
      quotedAt: new Date(),
    },
  } as any)
  fixtureBookingIds.push(booking._id)
  return booking
}

const makeInvoice = async (supplier: any, booking: any, total: number) => {
  const invoice = await Invoice.create({
    supplier: supplier._id, booking: booking._id,
    status: bookcarsTypes.InvoiceStatus.Issued,
    currency: 'MAD', subtotal: total, taxAmount: 0, total,
    paidAmount: 0, paymentStatus: 'unpaid',
  })
  fixtureInvoiceIds.push(invoice._id)
  return invoice
}

// A succeeded pay-balance intent for a booking: the exact shape
// confirmPayBalance verifies (amount, currency, metadata kind).
const succeededIntent = (id: string, bookingId: mongoose.Types.ObjectId, amountMinor: number) => ({
  id, status: 'succeeded', currency: 'MAD', amount_received: amountMinor,
  metadata: { bookingId: bookingId.toString(), kind: 'pay-balance' },
})

const searchCars = (supplier: any, location: any) =>
  appRequest(app)
    .post('/api/frontend-cars/1/20')
    .send({
      suppliers: [supplier._id.toString()],
      pickupLocation: location._id.toString(),
      // getFrontendCars puts carType/gearbox into $in UNGUARDED: a
      // payload without them makes Mongo throw "$in needs an array"
      // (car.test.ts sends the full filter for the same reason).
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      from: at(10),
      to: at(12),
    })

const deliveries = (filter: Record<string, unknown>) =>
  NotificationDelivery.find(filter).lean()

beforeAll(async () => {
  app = (await import('../src/app')).default
  ;({ runAutoReminderPass } = await import('../src/utils/autoReminders'))
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  // Second admin: decideCharge enforces four-eyes (the requester
  // cannot decide their own charge), so the decide test uses a
  // different decider than the creator (the supplier).
  const admin2 = await User.create({
    fullName: 'w6-admin2', email: `w6-admin2-${suffix}@test.bookcars.ma`, language: 'en',
    type: bookcarsTypes.UserType.Admin, active: true, verified: true, blacklisted: false,
    password: passwordHash,
  })
  admin2Id = admin2._id.toString()
  admin2Token = await tokenFor(admin2._id)
})

afterAll(async () => {
  await User.deleteOne({ _id: admin2Id })
  await databaseHelper.close()
})

beforeEach(() => {
  mockConvert.mockImplementation((amount: number, _from: string, to: string) =>
    Promise.resolve(amount * (to === 'EUR' ? 0.092 : to === 'USD' ? 0.1 : 1)))
  mailSendMock.mockResolvedValue({ messageId: 'w6-test-message-id' })
  stripeIntentCreate.mockResolvedValue({ id: `pi_w6_${rand()}`, client_secret: `pi_w6_${rand()}_secret` })
  stripeRefundCreate.mockResolvedValue({ id: 're_w6_test' })
  stripeChargeRetrieve.mockResolvedValue({ id: 'ch_w6_test', amount: 0, amount_refunded: 0, refunded: false })
  stripeCustomersList.mockResolvedValue({ data: [] })
  stripeCustomersCreate.mockResolvedValue({ id: `cus_w6_${rand()}` })
})

afterEach(async () => {
  const bookingIdStrings = fixtureBookingIds.map((id) => id.toString())
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await ContractCharge.deleteMany({ booking: { $in: fixtureBookingIds } })
  await ContractInspection.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Notification.deleteMany({ booking: { $in: fixtureBookingIds } })
  await NotificationDelivery.deleteMany({ subjectId: { $in: bookingIdStrings } })
  await Invoice.deleteMany({ _id: { $in: fixtureInvoiceIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  fixtureBookingIds.length = 0
  fixtureCarIds.length = 0
  fixtureLocationIds.length = 0
  fixtureLocationValueIds.length = 0
  fixtureUserIds.length = 0
  fixtureInvoiceIds.length = 0
  // resetAllMocks (not clearAllMocks): per-test mock implementations
  // must not leak into the next test.
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({ messageId: 'w6-test-message-id' })
})

describe('R10-C01 — late-return car stays bookable until the return inspection lands', () => {
  // One supplier, ten cars, one Active booking past `to` with no
  // return inspection on the first car: the shared late-return
  // predicate ("car blocked until the return inspection lands").
  const makeLateReturnFixture = async () => {
    const supplier = await makeUser('c01-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('c01-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('c01-loc')
    const cars: any[] = []
    for (let i = 0; i < 10; i++) {
      cars.push(await makeCar(supplier, location, `c01-${i}`))
    }
    const booking = await makeBooking(supplier, cars[0], driver, location, {
      from: at(-5), to: at(-1), price: 200,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
    })
    return { supplier, driver, location, cars, booking }
  }

  it('public search for a future range excludes the late-return car', async () => {
    const { supplier, location, cars } = await makeLateReturnFixture()
    const res = await searchCars(supplier, location)
    expect(res.status).toBe(200)
    const found = res.body[0].resultData as Array<{ _id: string }>
    expect(found).toHaveLength(9)
    expect(found.map((c) => String(c._id))).not.toContain(String(cars[0]._id))
  })

  it('dashboard fleet counts the late-return car as on rent (9 available / 1 on rent)', async () => {
    const { supplier } = await makeLateReturnFixture()
    const supplierToken = await tokenFor(supplier._id)
    const res = await appRequest(app)
      .get('/api/dashboard/summary?from=2026-11-10&to=2026-11-19')
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.status).toBe(200)
    expect(res.body.fleet).toEqual({ total: 10, available: 9, onRent: 1 })
  })

  it('bookable again after the return inspection lands and the contract completes', async () => {
    const supplier = await makeUser('c01b-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('c01b-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('c01b-loc')
    const car0 = await makeCar(supplier, location, 'c01b-0')
    const car1 = await makeCar(supplier, location, 'c01b-1')
    const booking = await makeBooking(supplier, car0, driver, location, {
      from: at(-5), to: at(-1), price: 200,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
    })
    // Blocked while the return inspection is missing.
    const blocked = await searchCars(supplier, location)
    expect(blocked.status).toBe(200)
    expect((blocked.body[0].resultData as Array<{ _id: string }>).map((c) => String(c._id)))
      .toEqual([String(car1._id)])
    // The return inspection lands, then the contract completes.
    // (The model writes mirror complete()'s end state: the full
    // complete() HTTP flow — snapshot gate included — is covered by
    // the contract-operations suites. The predicate under test only
    // reads lifecycle + inspection presence.)
    await ContractInspection.create({
      supplier: supplier._id, booking: booking._id, car: car0._id,
      type: bookcarsTypes.InspectionType.Return, occurredAt: new Date(),
    })
    await Booking.updateOne(
      { _id: booking._id },
      { lifecycle: bookcarsTypes.ContractLifecycle.Completed },
    )
    const freed = await searchCars(supplier, location)
    expect(freed.status).toBe(200)
    const found = (freed.body[0].resultData as Array<{ _id: string }>).map((c) => String(c._id))
    expect(found).toHaveLength(2)
    expect(found).toContain(String(car0._id))
  })
})

describe('R10-C02 — the driver pays the outstanding balance online', () => {
  const makeDepositFixture = async (price = 300) => {
    const supplier = await makeUser('c02-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('c02-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('c02-loc')
    const car = await makeCar(supplier, location, 'c02')
    const booking = await makeBooking(supplier, car, driver, location, {
      price, depositAmount: 250, amountDueNow: price,
      mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
      status: bookcarsTypes.BookingStatus.Deposit,
    })
    const driverToken = await tokenFor(driver._id)
    return { supplier, driver, location, car, booking, driverToken }
  }

  it('deposit-mode outstanding rent pays online: status refreshes, receipt issued', async () => {
    const { supplier, booking, driverToken } = await makeDepositFixture(300)
    const invoice = await makeInvoice(supplier, booking, 300)
    stripeIntentCreate.mockResolvedValue({ id: 'pi_w6_dep', client_secret: 'pi_w6_dep_secret' })
    const created = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send()
    expect(created.status).toBe(200)
    expect(created.body.clientSecret).toBe('pi_w6_dep_secret')
    expect(created.body.paymentIntentId).toBe('pi_w6_dep')
    expect(created.body.amount).toBe(300)
    expect(created.body.currency).toBe('MAD')
    expect((await Booking.findById(booking._id).lean())?.payBalancePaymentIntentId).toBe('pi_w6_dep')
    stripeIntentRetrieve.mockResolvedValue(succeededIntent('pi_w6_dep', booking._id, 30000))
    const confirmed = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/confirm-pay-balance`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({ paymentIntentId: 'pi_w6_dep' })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.statusRefresh.status).toBe(bookcarsTypes.BookingStatus.PaidInFull)
    expect((await Booking.findById(booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.PaidInFull)
    const payments = await RentalPayment.find({ booking: booking._id }).lean()
    expect(payments).toHaveLength(1)
    expect(payments[0].purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(payments[0].amount).toBe(300)
    expect(payments[0].status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(payments[0].providerReference).toBe('pi_w6_dep')
    // Receipt issued: the Rent leg is linked to the booking invoice.
    const refreshedInvoice = await Invoice.findById(invoice._id).lean()
    expect((refreshedInvoice?.payments || []).map(String)).toContain(String(payments[0]._id))
    expect(refreshedInvoice?.paidAmount).toBe(300)
    expect(refreshedInvoice?.paymentStatus).toBe('paid')
  })

  it('pay-later hold paid online before expireAt does not expire', async () => {
    const supplier = await makeUser('c02b-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('c02b-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('c02b-loc')
    const car = await makeCar(supplier, location, 'c02b')
    const booking = await makeBooking(supplier, car, driver, location, {
      price: 300, depositAmount: 250, amountDueNow: 300,
      mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      status: bookcarsTypes.BookingStatus.Pending,
      expireAt: new Date(Date.now() + 3600000),
    })
    const driverToken = await tokenFor(driver._id)
    stripeIntentCreate.mockResolvedValue({ id: 'pi_w6_hold', client_secret: 'pi_w6_hold_secret' })
    const created = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send()
    expect(created.status).toBe(200)
    stripeIntentRetrieve.mockResolvedValue(succeededIntent('pi_w6_hold', booking._id, 30000))
    const confirmed = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/confirm-pay-balance`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({ paymentIntentId: 'pi_w6_hold' })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.statusRefresh.status).toBe(bookcarsTypes.BookingStatus.Paid)
    const refreshed = await Booking.findById(booking._id).lean()
    expect(refreshed?.status).toBe(bookcarsTypes.BookingStatus.Paid)
    // The hold window is cleared: refresh unsets expireAt (the field
    // is gone, not null) — the booking can no longer expire.
    expect(refreshed?.expireAt).toBeFalsy()
  })

  it('zero balance refuses with 409', async () => {
    const { supplier, booking, driverToken } = await makeDepositFixture(300)
    await RentalPayment.create({
      supplier: supplier._id, booking: booking._id, date: new Date(),
      amount: 300, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      source: bookcarsTypes.RentalPaymentSource.Stripe,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
      providerReference: `pi_w6_paid_${rand()}`,
    })
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send()
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('No outstanding balance')
  })

  it('amount-mismatched intent is refunded and refused with 409', async () => {
    const { booking, driverToken } = await makeDepositFixture(300)
    stripeIntentCreate.mockResolvedValue({ id: 'pi_w6_mismatch', client_secret: 'pi_w6_mismatch_secret' })
    const created = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send()
    expect(created.status).toBe(200)
    // The provider took 299 MAD for a 300 MAD balance.
    stripeIntentRetrieve.mockResolvedValue(succeededIntent('pi_w6_mismatch', booking._id, 29900))
    const confirmed = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/confirm-pay-balance`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({ paymentIntentId: 'pi_w6_mismatch' })
    expect(confirmed.status).toBe(409)
    expect(String(confirmed.text)).toContain('refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_w6_mismatch' },
      expect.objectContaining({ idempotencyKey: expect.stringContaining('pi_w6_mismatch') }),
    )
    expect((await Booking.findById(booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.Deposit)
  })

  it('a non-driver cannot create a pay-balance intent (403)', async () => {
    const { booking } = await makeDepositFixture(300)
    const stranger = await makeUser('c02-stranger', bookcarsTypes.UserType.User)
    const strangerToken = await tokenFor(stranger._id)
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, strangerToken)
      .send()
    expect(res.status).toBe(403)
  })

  it('double-create reuses the same open intent', async () => {
    const { booking, driverToken } = await makeDepositFixture(300)
    stripeIntentCreate.mockResolvedValue({ id: 'pi_w6_reuse', client_secret: 'pi_w6_reuse_secret' })
    const first = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send()
    expect(first.status).toBe(200)
    expect(first.body.paymentIntentId).toBe('pi_w6_reuse')
    stripeIntentRetrieve.mockResolvedValue({
      id: 'pi_w6_reuse', status: 'requires_payment_method', currency: 'MAD',
      amount: 30000, client_secret: 'pi_w6_reuse_secret',
      metadata: { bookingId: booking._id.toString(), kind: 'pay-balance' },
    })
    const second = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send()
    expect(second.status).toBe(200)
    expect(second.body.paymentIntentId).toBe('pi_w6_reuse')
    expect(second.body.clientSecret).toBe('pi_w6_reuse_secret')
    expect(stripeIntentCreate).toHaveBeenCalledTimes(1)
  })
})

describe('R10-C03 — charges and overdue reach the driver by email', () => {
  it('approving a 300 MAD damage charge emails the driver (amount + booking)', async () => {
    const supplier = await makeUser('c03-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('c03-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('c03-loc')
    const car = await makeCar(supplier, location, 'c03')
    const booking = await makeBooking(supplier, car, driver, location, {
      from: at(-1), to: at(2), price: 200,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    })
    // Contract operations scope by supplier: the supplier token
    // carries it; an admin caller must pass ?supplier=. The charge
    // is created by the supplier and decided by a different admin
    // (four-eyes: the requester can never decide their own charge).
    const supplierToken = await tokenFor(supplier._id)
    const created = await appRequest(app)
      .post(`/api/contract-operations/${booking._id.toString()}/charges`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ type: bookcarsTypes.ContractChargeType.Damage, amount: 300, currency: 'MAD', reason: 'Bumper scratch - W6 test' })
    expect(created.status).toBe(201)
    const decided = await appRequest(app)
      .post(`/api/contract-operations/${booking._id.toString()}/charges/${created.body._id}/decide?supplier=${supplier._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, admin2Token)
      .send({ decision: bookcarsTypes.ApprovalDecision.Approved, note: 'Reviewed with return inspection' })
    expect(decided.status).toBe(200)
    const rows = await deliveries({
      templateKey: 'auto.chargeApproved', subjectId: String(booking._id),
      channel: 'email', recipient: driver._id, status: 'sent',
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].body).toContain('300')
    expect(rows[0].body).toContain('Bumper scratch - W6 test')
    const reference = (await Booking.findById(booking._id).lean())?.reference || String(booking._id)
    expect(rows[0].subject).toContain(reference)
  })

  it('overdue pass emails the customer once per week (dedupe holds)', async () => {
    const supplier = await makeUser('c03b-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('c03b-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('c03b-loc')
    const car = await makeCar(supplier, location, 'c03b')
    const booking = await makeBooking(supplier, car, driver, location, {
      from: at(-5), to: at(-2), price: 200,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    })
    const customerRows = () => deliveries({
      templateKey: 'auto.overdue', subjectId: String(booking._id),
      channel: 'email', recipient: driver._id, status: 'sent',
    })
    const week1 = new Date()
    const result1 = await runAutoReminderPass(week1, { force: true })
    expect(result1.overdue).toBeGreaterThanOrEqual(1)
    const rows1 = await customerRows()
    expect(rows1).toHaveLength(1)
    expect(rows1[0].body).toContain('200')
    // Same week, second pass: no re-send.
    await runAutoReminderPass(week1, { force: true })
    expect((await customerRows())).toHaveLength(1)
    // Next week: it repeats exactly once.
    await runAutoReminderPass(new Date(week1.getTime() + 7 * day), { force: true })
    expect((await customerRows())).toHaveLength(2)
  })
})
