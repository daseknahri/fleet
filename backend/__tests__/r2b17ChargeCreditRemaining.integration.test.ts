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
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'

// R2-B17 — dashboard `remaining` must net posted Charge credits
// (a charge settled from the kept deposit is paid, not remaining),
// exactly as collectionsSummary already does. Same harness as
// receivablesWave31: mocked providers against the real Mongo-backed
// app. NOTE: the pack's test note cites /api/reports/dashboard-summary;
// the real route is /api/dashboard/summary (reportRoutes.config.ts).
const stripeRefundCreate: any = jest.fn()
const paypalGetOrder: any = jest.fn()
const paypalRefundCapture: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({}))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: stripeRefundCreate },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: paypalGetOrder,
  refundCapture: paypalRefundCapture,
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any
let adminToken: string
let adminId: string

const day = 86400000
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const at = (days: number) => new Date(Date.now() + days * day)
const dstr = (days: number) => at(days).toISOString().slice(0, 10)

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
const fixtureChargeIds: mongoose.Types.ObjectId[] = []

let supplier: any
let driver: any
let location: any
let car: any

const B: Record<string, mongoose.Types.ObjectId> = {}

const snapshot = (rentalTotal: number, depositAmount: number) => ({
  version: 1,
  baseCurrency: 'MAD',
  paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
  rentalTotal,
  depositAmount,
  amountDueNow: rentalTotal,
  amountDueNowInPaymentCurrency: rentalTotal,
  quotedAt: new Date(),
})

const makeBooking = async (label: string, price: number) => {
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: at(-1), to: at(2),
    status: bookcarsTypes.BookingStatus.Pending,
    lifecycle: bookcarsTypes.ContractLifecycle.Draft,
    price,
    financialSnapshot: snapshot(price, 0),
  } as any)
  fixtureBookingIds.push(booking._id)
  B[label] = booking._id
  return booking
}

const postPayment = async (bookingId: mongoose.Types.ObjectId, amount: number, purpose: bookcarsTypes.RentalPaymentPurpose) => {
  const p = await RentalPayment.create({
    supplier: supplier._id, booking: bookingId, date: new Date(),
    amount, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  return p
}

const getDashboard = () => appRequest(app).get('/api/dashboard/summary')
  .query({ supplier: supplier._id.toString(), from: dstr(-30), to: dstr(30) })
  .set(env.X_ACCESS_TOKEN, adminToken)
const getCollections = () => appRequest(app).get('/api/rental-payments/collections-summary')
  .query({ supplier: supplier._id.toString() })
  .set(env.X_ACCESS_TOKEN, adminToken)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'b17-admin', email: `b17-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true, blacklisted: false,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })

  supplier = await User.create({
    email: `b17-supplier-${rand()}@test.bookcars.ma`, fullName: 'B17 Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  driver = await User.create({
    email: `b17-driver-${rand()}@test.bookcars.ma`, fullName: 'B17 Driver',
    language: 'en', type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `B17 Casablanca Airport ${rand()}` })
  fixtureLocationValueIds.push(valueEn._id)
  location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  car = await Car.create({
    name: 'B17 car', supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)

  // charged: rental 1000 + APPROVED charge 200, rent paid 1000,
  // Charge credit 200 -> remaining 0 (was 200 before R2-B17).
  await makeBooking('charged', 1000)
  const charge = await ContractCharge.create({
    supplier: supplier._id, booking: B.charged, type: bookcarsTypes.ContractChargeType.Damage,
    reason: 'R2-B17 test charge', amount: 200, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
  } as any)
  fixtureChargeIds.push(charge._id)
  await postPayment(B.charged, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
  await postPayment(B.charged, 200, bookcarsTypes.RentalPaymentPurpose.Charge)
  // overCredit: rental 500, rent paid 300, Charge credit 400 ->
  // remaining clamps at 0, never -200, and never spills elsewhere.
  await makeBooking('overCredit', 500)
  await postPayment(B.overCredit, 300, bookcarsTypes.RentalPaymentPurpose.Rent)
  await postPayment(B.overCredit, 400, bookcarsTypes.RentalPaymentPurpose.Charge)
  // plain: rental 300, rent paid 100 -> remaining 200 (regression lock).
  await makeBooking('plain', 300)
  await postPayment(B.plain, 100, bookcarsTypes.RentalPaymentPurpose.Rent)
})

afterAll(async () => {
  await ContractCharge.deleteMany({ _id: { $in: fixtureChargeIds } })
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

describe('R2-B17 \u2014 dashboard Charge credits', () => {
  it('dashboard remaining nets posted Charge credits; collected and contractAmount unchanged', async () => {
    const res = await getDashboard()
    expect(res.status).toBe(200)
    // charged 1200/1000 -> 0, overCredit 500/300 -> 0, plain 300/100 -> 200.
    expect(res.body.contractAmount).toBe(2000)
    expect(res.body.collected).toBe(1400)
    expect(res.body.remaining).toBe(200)
  })

  it('collections summary ties out with the dashboard', async () => {
    const dash = await getDashboard()
    const coll = await getCollections()
    expect(coll.status).toBe(200)
    expect(coll.body.contractAmount).toBe(2000)
    expect(coll.body.collected).toBe(1400)
    expect(coll.body.remaining).toBe(200)
    expect(coll.body.bookingsCount).toBe(3)
    expect(coll.body.remaining).toBe(dash.body.remaining)
    expect(coll.body.contractAmount).toBe(dash.body.contractAmount)
    expect(coll.body.collected).toBe(dash.body.collected)
  })

  it('a live over-credit clamps remaining at zero, never negative', async () => {
    // Post a Charge credit that exceeds the plain booking's balance
    // (300 contract, 100 rent paid -> 200 left; credit 500).
    const extra = await postPayment(B.plain, 500, bookcarsTypes.RentalPaymentPurpose.Charge)
    try {
      const res = await getDashboard()
      expect(res.status).toBe(200)
      // charged 0 + overCredit 0 + plain max(0, 300-100-500) = 0.
      expect(res.body.remaining).toBe(0)
      expect(res.body.contractAmount).toBe(2000)
      expect(res.body.collected).toBe(1400)
    } finally {
      await RentalPayment.deleteOne({ _id: extra._id })
    }
  })
})

describe('R6-13 — Charge purpose cap in the payment dialog', () => {
  // Own fixture: rent 1000 + APPROVED charge 500, rent paid 1000.
  // Kept separate from the file-level bookings so the dashboard
  // figures asserted above (contractAmount 2000, collected 1400,
  // remaining 200) stay exact.
  let bookingId: mongoose.Types.ObjectId
  let chargeId: mongoose.Types.ObjectId

  const postHttp = (body: Record<string, unknown>) =>
    appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, adminToken).send({
      date: new Date().toISOString(), currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, ...body,
    })
  const purposeRemaining = (purpose: string) =>
    appRequest(app).get(`/api/rental-payments/bookings/${bookingId.toString()}/purpose-remaining`)
      .query({ purpose }).set(env.X_ACCESS_TOKEN, adminToken)

  beforeAll(async () => {
    const booking = await makeBooking('r613', 1000)
    bookingId = booking._id
    await postPayment(bookingId, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    // R8-08 fixture fix — a Charge credit now needs a deposit held:
    // post the 500 deposit the 500 approved charge settles from,
    // so the cap stays min(approved 500, deposit 500) = 500.
    await postPayment(bookingId, 500, bookcarsTypes.RentalPaymentPurpose.Deposit)
    const charge = await ContractCharge.create({
      supplier: supplier._id, booking: bookingId, type: bookcarsTypes.ContractChargeType.Damage,
      reason: 'R6-13 test charge', amount: 500, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    chargeId = charge._id
  })

  afterAll(async () => {
    await RentalPayment.deleteMany({ booking: bookingId })
    await ContractCharge.deleteOne({ _id: chargeId })
    await Booking.deleteOne({ _id: bookingId })
  })

  it('the Charge cap is 500 before any Charge credit and a 500 Charge credit posts', async () => {
    const before = await purposeRemaining(bookcarsTypes.RentalPaymentPurpose.Charge)
    expect(before.status).toBe(200)
    expect(before.body.remaining).toBe(500)
    expect(before.body.recorded).toBe(0)
    expect(before.body.cap).toBe(500)
    const res = await postHttp({
      booking: bookingId.toString(), amount: 500, purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      idempotencyKey: 'r613-charge-500',
    })
    expect(res.status).toBe(201)
    const after = await purposeRemaining(bookcarsTypes.RentalPaymentPurpose.Charge)
    expect(after.body.remaining).toBe(0)
    expect(after.body.recorded).toBe(0) // P0: cash is ChargeCash, deposit-kept recorded stays 0
  })

  it('a Rent payment against the fully-paid rent is refused 400', async () => {
    const res = await postHttp({
      booking: bookingId.toString(), amount: 100, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      idempotencyKey: 'r613-rent-100',
    })
    expect(res.status).toBe(400)
    expect(String(res.text)).toContain('Payment exceeds the remaining rental balance')
  })

  it('a Charge payment over the exhausted cap is refused 400', async () => {
    const res = await postHttp({
      booking: bookingId.toString(), amount: 1, purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      idempotencyKey: 'r613-charge-1',
    })
    expect(res.status).toBe(400)
    expect(String(res.text)).toContain('Payment exceeds the approved charge total')
  })
})

describe('R6-26 — Rent cap ignores Charge credits; VAT-inclusive Rent cap', () => {
  // Own fixture: rent 1000 UNPAID + APPROVED charge 500, then a 500
  // Charge credit. The Rent cap must still be 1000 with 0 recorded:
  // the Charge credit must not net the rent cap, and the dialog's
  // caps come from purposeRemaining (not a paginated list fetch).
  let bookingId: mongoose.Types.ObjectId
  let chargeId: mongoose.Types.ObjectId
  // VAT half: its own supplier (VAT 20%) + car + booking, so the
  // Rent cap is the VAT-inclusive 1200.
  let vatSupplierId: mongoose.Types.ObjectId | undefined
  let vatCarId: mongoose.Types.ObjectId | undefined
  let vatBookingId: mongoose.Types.ObjectId | undefined

  const purposeRemaining = (id: mongoose.Types.ObjectId, purpose: string) =>
    appRequest(app).get(`/api/rental-payments/bookings/${id.toString()}/purpose-remaining`)
      .query({ purpose }).set(env.X_ACCESS_TOKEN, adminToken)

  beforeAll(async () => {
    const booking = await makeBooking('r626', 1000)
    bookingId = booking._id
    const charge = await ContractCharge.create({
      supplier: supplier._id, booking: bookingId, type: bookcarsTypes.ContractChargeType.Damage,
      reason: 'R6-26 test charge', amount: 500, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    chargeId = charge._id
    await postPayment(bookingId, 500, bookcarsTypes.RentalPaymentPurpose.Charge)
  })

  afterAll(async () => {
    await RentalPayment.deleteMany({ booking: bookingId })
    await ContractCharge.deleteOne({ _id: chargeId })
    await Booking.deleteOne({ _id: bookingId })
    if (vatBookingId) {
      await Booking.deleteOne({ _id: vatBookingId })
    }
    if (vatCarId) {
      await Car.deleteOne({ _id: vatCarId })
    }
    if (vatSupplierId) {
      await User.deleteOne({ _id: vatSupplierId })
    }
  })

  it('a Charge credit does not reduce the Rent cap', async () => {
    const res = await purposeRemaining(bookingId, bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(res.status).toBe(200)
    expect(res.body.cap).toBe(1000)
    expect(res.body.recorded).toBe(0)
    expect(res.body.remaining).toBe(1000)
  })

  it('the Rent cap is VAT-inclusive for a VAT supplier', async () => {
    const vatSupplier = await User.create({
      email: `b17-vat-supplier-${rand()}@test.bookcars.ma`, fullName: 'B17 VAT Supplier',
      language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
      vatEnabled: true, vatRate: 20,
    })
    vatSupplierId = vatSupplier._id
    const vatCar = await Car.create({
      name: 'B17 VAT car', supplier: vatSupplier._id, minimumAge: 21,
      locations: [location._id], dailyPrice: 100, deposit: 250, available: true,
      type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
      collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    } as any)
    vatCarId = vatCar._id
    const vatBooking = await Booking.create({
      supplier: vatSupplier._id, car: vatCar._id, driver: driver._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: at(-1), to: at(2),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      price: 1000,
      financialSnapshot: snapshot(1000, 0),
    } as any)
    vatBookingId = vatBooking._id
    const res = await purposeRemaining(vatBookingId, bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(res.status).toBe(200)
    expect(res.body.cap).toBe(1200)
    expect(res.body.recorded).toBe(0)
    expect(res.body.remaining).toBe(1200)
  })
})

describe('R7-08 — collections summary adds VAT', () => {
  // Own VAT-on supplier (20%): the shared supplier above has no VAT,
  // and flipping it would break the 2000/200 assertions. The
  // collections endpoint scopes by the CALLER (getScope): an Admin
  // token reads platform-wide (the `supplier` query param only names
  // the agency for the access audit, it does not filter), so the
  // admin call would also count the shared supplier's bookings. The
  // VAT supplier's own token scopes to its agency only.
  let vatSupplier: any
  let vatSupplierToken: string
  let vatCar: any
  const vatBookingIds: mongoose.Types.ObjectId[] = []
  const vatPaymentIds: mongoose.Types.ObjectId[] = []

  const getVatCollections = () => appRequest(app).get('/api/rental-payments/collections-summary')
    .set(env.X_ACCESS_TOKEN, vatSupplierToken)

  beforeAll(async () => {
    vatSupplier = await User.create({
      email: `r708-supplier-${rand()}@test.bookcars.ma`, fullName: 'R708 Supplier',
      language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
      vatEnabled: true, vatRate: 20,
    })
    vatSupplierToken = await authHelper.encryptJWT({ id: vatSupplier._id.toString() })
    vatCar = await Car.create({
      name: 'R708 car', supplier: vatSupplier._id, minimumAge: 21,
      locations: [location._id], dailyPrice: 100, deposit: 250, available: true,
      type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
      collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    } as any)
  })

  afterAll(async () => {
    await RentalPayment.deleteMany({ _id: { $in: vatPaymentIds } })
    await Booking.deleteMany({ _id: { $in: vatBookingIds } })
    await Car.deleteOne({ _id: vatCar._id })
    await User.deleteOne({ _id: vatSupplier._id })
  })

  const makeVatBooking = async (price: number) => {
    const booking = await Booking.create({
      supplier: vatSupplier._id, car: vatCar._id, driver: driver._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: at(-1), to: at(2),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      price,
      financialSnapshot: snapshot(price, 0),
    } as any)
    vatBookingIds.push(booking._id)
    return booking
  }
  const postVatPayment = async (bookingId: mongoose.Types.ObjectId, amount: number) => {
    const p = await RentalPayment.create({
      supplier: vatSupplier._id, booking: bookingId, date: new Date(),
      amount, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any)
    vatPaymentIds.push(p._id)
    return p
  }

  it('VAT-on supplier, rent 1,000 fully paid → contractAmount 1,200, remaining 0, rate 100', async () => {
    // Rent 1,000 + 20% VAT = 1,200 owed; the customer pays 1,200.
    // Pre-fix the contract counted 1,000 (HT) while collected counted
    // the 1,200 actually paid — a 120% collection rate.
    // The booking is removed afterwards so the second test reads only
    // its own booking (both tests share this VAT supplier).
    const booking = await makeVatBooking(1000)
    try {
      await postVatPayment(booking._id, 1200)
      const res = await getVatCollections()
      expect(res.status).toBe(200)
      expect(res.body.contractAmount).toBe(1200)
      expect(res.body.collected).toBe(1200)
      expect(res.body.remaining).toBe(0)
      expect(res.body.collectionRatePct).toBe(100)
      expect(res.body.bookingsCount).toBe(1)
    } finally {
      await RentalPayment.deleteMany({ booking: booking._id })
      await Booking.deleteOne({ _id: booking._id })
    }
  })

  it('VAT-on supplier, rent 1,000 partially paid → remaining equals the receivables outstanding', async () => {
    // Owed 1,200 (1,000 + 20% VAT), paid 500 → 700 outstanding — the
    // same figure the receivables table reports (contractReceivable
    // is VAT-inclusive). Pre-fix collections said 500 (HT remainder).
    const booking = await makeVatBooking(1000)
    try {
      await postVatPayment(booking._id, 500)
      const res = await getVatCollections()
      expect(res.status).toBe(200)
      expect(res.body.contractAmount).toBe(1200)
      expect(res.body.collected).toBe(500)
      expect(res.body.remaining).toBe(700)
      expect(res.body.collectionRatePct).toBe(41.67)
      expect(res.body.bookingsCount).toBe(1)
    } finally {
      await RentalPayment.deleteMany({ booking: booking._id })
      await Booking.deleteOne({ _id: booking._id })
    }
  })
})

describe('R8-08 — Charge credits are capped at the posted deposit net', () => {
  // A Charge credit settles an approved charge with money already
  // held (the kept deposit): the cap is min(approved charges,
  // posted deposit net). Before this the manual path enforced only
  // the approved-charges half, so a Charge credit could post with
  // no deposit held at all, inventing the kept deposit from thin air.
  const bookingIds: mongoose.Types.ObjectId[] = []
  const chargeIds: mongoose.Types.ObjectId[] = []

  const postHttp = (body: Record<string, unknown>) =>
    appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, adminToken).send({
      date: new Date().toISOString(), currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, ...body,
    })
  const purposeRemaining = (id: mongoose.Types.ObjectId, purpose: string) =>
    appRequest(app).get(`/api/rental-payments/bookings/${id.toString()}/purpose-remaining`)
      .query({ purpose }).set(env.X_ACCESS_TOKEN, adminToken)
  const makeChargeFixture = async (label: string, approvedAmount: number, depositPosted: number) => {
    const booking = await makeBooking(label, 1000)
    bookingIds.push(booking._id)
    if (depositPosted > 0) {
      await postPayment(booking._id, depositPosted, bookcarsTypes.RentalPaymentPurpose.Deposit)
    }
    const charge = await ContractCharge.create({
      supplier: supplier._id, booking: booking._id, type: bookcarsTypes.ContractChargeType.Damage,
      reason: 'R8-08 test charge', amount: approvedAmount, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    chargeIds.push(charge._id)
    return booking
  }

  afterAll(async () => {
    await RentalPayment.deleteMany({ booking: { $in: bookingIds } })
    await ContractCharge.deleteMany({ _id: { $in: chargeIds } })
    await Booking.deleteMany({ _id: { $in: bookingIds } })
  })

  it('approved 1,000 with no deposit held: the Charge cap is 0 and a Charge credit is refused', async () => {
    const booking = await makeChargeFixture('r808a', 1000, 0)
    const before = await purposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Charge)
    expect(before.status).toBe(200)
    expect(before.body.cap).toBe(0)
    const res = await postHttp({
      booking: booking._id.toString(), amount: 100, purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
      idempotencyKey: 'r808a-charge-100',
    })
    expect(res.status).toBe(400)
    expect(String(res.text)).toContain('CHARGE_PURPOSE_DEPOSIT_KEPT')
  })

  it('deposit 500 with approved charges 2,000: the Charge cap is 500', async () => {
    const booking = await makeChargeFixture('r808b', 2000, 500)
    const before = await purposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Charge)
    expect(before.status).toBe(200)
    expect(before.body.cap).toBe(500)
    const res = await postHttp({
      booking: booking._id.toString(), amount: 500, purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      idempotencyKey: 'r808b-charge-500',
    })
    expect(res.status).toBe(201)
    const over = await postHttp({
      booking: booking._id.toString(), amount: 1501, purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      idempotencyKey: 'r808b-charge-1',
    })
    expect(over.status).toBe(400)
    expect(String(over.text)).toContain('Payment exceeds the approved charge total')
  })

  it('deposit 2,000 with approved charges 1,000: the Charge cap is 1,000 and the full credit posts', async () => {
    const booking = await makeChargeFixture('r808c', 1000, 2000)
    const before = await purposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Charge)
    expect(before.status).toBe(200)
    expect(before.body.cap).toBe(1000)
    const res = await postHttp({
      booking: booking._id.toString(), amount: 1000, purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      idempotencyKey: 'r808c-charge-1000',
    })
    expect(res.status).toBe(201)
  })
})

describe('R8-35 — the Charge cap counts approved charges in the booking currency only', () => {
  // purposeCap summed approved charges across currencies while the
  // receivable filters them by currency: a MAD booking with approved
  // charges 1,000 MAD + 500 EUR read a cap of 1,500. The cap is now
  // min(approved charges in the booking currency, posted deposit net).
  const bookingIds: mongoose.Types.ObjectId[] = []
  const chargeIds: mongoose.Types.ObjectId[] = []

  const postHttp = (body: Record<string, unknown>) =>
    appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, adminToken).send({
      date: new Date().toISOString(), currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, ...body,
    })
  const purposeRemaining = (id: mongoose.Types.ObjectId, purpose: string) =>
    appRequest(app).get(`/api/rental-payments/bookings/${id.toString()}/purpose-remaining`)
      .query({ purpose }).set(env.X_ACCESS_TOKEN, adminToken)

  afterAll(async () => {
    await RentalPayment.deleteMany({ booking: { $in: bookingIds } })
    await ContractCharge.deleteMany({ _id: { $in: chargeIds } })
    await Booking.deleteMany({ _id: { $in: bookingIds } })
  })

  it('approved 1,000 MAD + 500 EUR on a MAD booking: the Charge cap is 1,000, not 1,500', async () => {
    const booking = await makeBooking('r835', 1000)
    bookingIds.push(booking._id)
    await postPayment(booking._id, 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
    for (const [amount, currency] of [[1000, 'MAD'], [500, 'EUR']] as const) {
      const charge = await ContractCharge.create({
        supplier: supplier._id, booking: booking._id, type: bookcarsTypes.ContractChargeType.Damage,
        reason: 'R8-35 test charge', amount, currency, status: bookcarsTypes.ApprovalDecision.Approved,
      } as any)
      chargeIds.push(charge._id)
    }
    const res = await purposeRemaining(booking._id, bookcarsTypes.RentalPaymentPurpose.Charge)
    expect(res.status).toBe(200)
    expect(res.body.cap).toBe(1000)
    const over = await postHttp({
      booking: booking._id.toString(), amount: 1001, purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      idempotencyKey: 'r835-charge-1001',
    })
    expect(over.status).toBe(400)
    expect(String(over.text)).toContain('Payment exceeds the approved charge total')
  })
})
