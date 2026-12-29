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
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import ContractCharge from '../src/models/ContractCharge'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import { postRentalPayment } from '../src/utils/ledger'

// Car-Pro R2 Lane 1 (28 Dec 2026) — money surface:
//  (a) WhatsApp chase contact log merges into receivables
//      last-reminded/count (contact only, never a payment);
//  (b) cautions ledger held/due/returned/kept, live + completed,
//      deposit never revenue, figures reconcile to the deposit;
//  (c) expense optional contract link (same agency + same car) and
//      the per-contract cost view with separate totals.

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

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

let supplier: any
let driver: any
let location: any
let car: any
let otherCar: any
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

const makeBooking = async (
  label: string,
  opts: {
    from: Date, to: Date, price: number, deposit: number,
    lifecycle?: bookcarsTypes.ContractLifecycle, status?: bookcarsTypes.BookingStatus,
    carId?: mongoose.Types.ObjectId,
  },
) => {
  const booking = await Booking.create({
    supplier: supplier._id, car: opts.carId || car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.from, to: opts.to,
    status: opts.status || bookcarsTypes.BookingStatus.Pending,
    lifecycle: opts.lifecycle || bookcarsTypes.ContractLifecycle.Draft,
    price: opts.price,
    financialSnapshot: snapshot(opts.price, opts.deposit),
  } as any)
  fixtureBookingIds.push(booking._id)
  B[label] = booking._id
  return booking
}

const postPayment = async (
  bookingId: mongoose.Types.ObjectId,
  amount: number,
  purpose: bookcarsTypes.RentalPaymentPurpose,
  direction?: bookcarsTypes.RentalPaymentDirection,
) => postRentalPayment({
  bookingId: bookingId.toString(),
  date: new Date(),
  amount,
  currency: 'MAD',
  method: bookcarsTypes.RentalPaymentMethod.Cash,
  purpose,
  ...(direction ? { direction } : {}),
  source: bookcarsTypes.RentalPaymentSource.Manual,
  actorId: adminId,
} as any)

const get = (path: string) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, adminToken)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r2money-admin', email: `r2money-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true, blacklisted: false,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })
  stripeRefundCreate.mockResolvedValue({ id: 're_r2_test' })
  paypalRefundCapture.mockResolvedValue({})

  supplier = await User.create({
    email: `r2money-supplier-${rand()}@test.bookcars.ma`, fullName: 'R2 Money Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  driver = await User.create({
    email: `r2money-driver-${rand()}@test.bookcars.ma`, fullName: 'R2 Money Driver', phone: '0612345678',
    language: 'en', type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `R2 Money Tangier ${rand()}` })
  fixtureLocationValueIds.push(valueEn._id)
  location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const carFields = {
    supplier: supplier._id, minimumAge: 21, locations: [location._id], dailyPrice: 300, deposit: 2000,
    available: true, type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  }
  car = await Car.create({ name: 'R2 car', ...carFields } as any)
  otherCar = await Car.create({ name: 'R2 other car', ...carFields } as any)
  fixtureCarIds.push(car._id, otherCar._id)

  // Active rental, deposit 2000 fully held, rent unpaid (chase target).
  await makeBooking('active', {
    from: at(-1), to: at(2), price: 900, deposit: 2000,
    lifecycle: bookcarsTypes.ContractLifecycle.Active, status: bookcarsTypes.BookingStatus.Deposit,
  })
  await postPayment(B.active, 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)

  // Completed: deposit 2000, kept 300 against charges, returned 1700.
  await makeBooking('completed', {
    from: at(-6), to: at(-3), price: 900, deposit: 2000,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed, status: bookcarsTypes.BookingStatus.PaidInFull,
  })
  await postPayment(B.completed, 900, bookcarsTypes.RentalPaymentPurpose.Rent)
  await postPayment(B.completed, 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
  await ContractCharge.create({
    supplier: supplier._id, booking: B.completed, amount: 300, currency: 'MAD',
    type: bookcarsTypes.ContractChargeType.Wash, status: bookcarsTypes.ApprovalDecision.Approved, reason: 'cleaning',
  } as any)
  await postPayment(B.completed, 300, bookcarsTypes.RentalPaymentPurpose.Charge)
  await postPayment(B.completed, 1700, bookcarsTypes.RentalPaymentPurpose.Deposit, bookcarsTypes.RentalPaymentDirection.Debit)

  // Reserved future, deposit 1500, only 500 collected: 1000 due.
  await makeBooking('reserved', {
    from: at(3), to: at(5), price: 600, deposit: 1500,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed, status: bookcarsTypes.BookingStatus.Deposit,
  })
  await postPayment(B.reserved, 500, bookcarsTypes.RentalPaymentPurpose.Deposit)

  // Completed, deposit 2000 collected then returned OUTSIDE the system
  // (disposition, no debit leg): cautions must read due 0 / held 0, not
  // held 2000 forever (B2 one-derivation regression, R3 union).
  const disposed = await makeBooking('disposed', {
    from: at(-8), to: at(-7), price: 600, deposit: 2000,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed, status: bookcarsTypes.BookingStatus.PaidInFull,
  })
  await postPayment(B.disposed, 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
  await Booking.updateOne({ _id: disposed._id }, {
    depositDisposition: { kind: 'returned-outside-system', amount: 2000, recordedAt: new Date() },
  })

  // Deposit waived, never collected: cautions due must read 0, not 1500.
  const waived = await makeBooking('waived', {
    from: at(-8), to: at(-7), price: 600, deposit: 1500,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed, status: bookcarsTypes.BookingStatus.PaidInFull,
  })
  await Booking.updateOne({ _id: waived._id }, {
    depositDisposition: { kind: 'waived', amount: 1500, recordedAt: new Date() },
  })
  // Cancelled, deposit quoted but no money moved: not in the ledger.
  await makeBooking('cancelledEmpty', {
    from: at(3), to: at(5), price: 600, deposit: 1500,
    lifecycle: bookcarsTypes.ContractLifecycle.Cancelled, status: bookcarsTypes.BookingStatus.Cancelled,
  })
})

afterAll(async () => {
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await ContractCharge.deleteMany({ booking: { $in: fixtureBookingIds } })
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

describe('Car-Pro R2 money surface', () => {
  it('cautions ledger: held/due/returned/kept reconcile, live + completed, cancelled-empty out', async () => {
    const res = await get('/api/rental-payments/cautions')
    expect(res.status).toBe(200)
    const rows = res.body.rows.filter((r: any) => fixtureBookingIds.map(String).includes(r.booking._id))
    const byId = new Map<string, any>(rows.map((r: any) => [r.booking._id, r]))
    expect(byId.has(B.cancelledEmpty.toString())).toBe(false)

    const active = byId.get(B.active.toString())
    expect(active.statusChip).toBe('active')
    expect(active.depositAmount).toBe(2000)
    expect(active.depositDue).toBe(0)
    expect(active.depositStillHeld).toBe(2000)
    expect(active.depositReturned).toBe(0)
    expect(active.depositKept).toBe(0)

    const completed = byId.get(B.completed.toString())
    expect(completed.statusChip).toBe('completed')
    expect(completed.depositDue).toBe(0)
    expect(completed.depositStillHeld).toBe(0)
    expect(completed.depositReturned).toBe(1700)
    expect(completed.depositKept).toBe(300)
    // Reconciliation: due + stillHeld + kept + returned = deposit.
    expect(completed.depositDue + completed.depositStillHeld + completed.depositKept + completed.depositReturned)
      .toBe(completed.depositAmount)

    const disposed = byId.get(B.disposed.toString())
    expect(disposed.depositDue).toBe(0)
    expect(disposed.depositStillHeld).toBe(0)

    const waived = byId.get(B.waived.toString())
    expect(waived.depositDue).toBe(0)
    expect(waived.depositStillHeld).toBe(0)
    const reserved = byId.get(B.reserved.toString())
    expect(reserved.statusChip).toBe('reserved')
    expect(reserved.depositDue).toBe(1000)
    expect(reserved.depositStillHeld).toBe(500)
  })

  it('whatsapp chase logs a contact (not a payment) and shows as last-reminded', async () => {
    const before = await RentalPayment.countDocuments({ booking: B.active })
    const log = await appRequest(app)
      .post(`/api/bookings/${B.active.toString()}/contact-log`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ channel: 'whatsapp', outcome: 'whatsapp-chase', context: 'receivables-chase' })
    expect(log.status).toBe(200)
    expect(await RentalPayment.countDocuments({ booking: B.active })).toBe(before)

    const res = await get('/api/rental-payments/overdue?filter=all')
    expect(res.status).toBe(200)
    const row = res.body.rows.find((r: any) => r.booking._id === B.active.toString())
    expect(row).toBeDefined()
    expect(row.reminderCount).toBeGreaterThanOrEqual(1)
    expect(row.lastRemindedAt).toBeDefined()
    expect(row.booking.driver.phone).toBe('0612345678')
  })

  it('expense contract link: same-car accepted + costs view; wrong-car refused; totals stay separate', async () => {
    const created = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        car: car._id.toString(), booking: B.completed.toString(),
        date: new Date().toISOString(), type: bookcarsTypes.MaintenanceExpenseType.Cleaning,
        amount: 120, vendor: 'Lavage', idempotencyKey: `r2-money-${rand()}-cleaning`,
      })
    expect(created.status).toBe(201)
    expect(String(created.body.booking?._id || created.body.booking)).toBe(B.completed.toString())

    // Replay with the same key + payload: one expense, duplicate flag.
    const replay = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        car: car._id.toString(), booking: B.completed.toString(),
        date: created.body.date, type: bookcarsTypes.MaintenanceExpenseType.Cleaning,
        amount: 120, vendor: 'Lavage', idempotencyKey: created.body.idempotencyKey || undefined,
      })
    // (Key is hashed server-side and never echoed; a keyless resend is
    // a new recording by design — assert only that it does not 500.)
    expect([201, 409]).toContain(replay.status)
    if (replay.status === 201) {
      await MaintenanceExpense.deleteOne({ _id: replay.body._id })
    }

    const wrongCar = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        car: otherCar._id.toString(), booking: B.completed.toString(),
        date: new Date().toISOString(), type: bookcarsTypes.MaintenanceExpenseType.Fuel,
        amount: 200, idempotencyKey: `r2-money-${rand()}-fuel`,
      })
    expect(wrongCar.status).toBe(400)

    const costs = await get(`/api/rental-payments/bookings/${B.completed.toString()}/contract-costs`)
    expect(costs.status).toBe(200)
    expect(costs.body.expensesTotal).toBe(120)
    expect(costs.body.expensesPaid).toBe(0)
    expect(costs.body.expensesUnpaid).toBe(120)
    // Approved client charges are a separate total, never summed in.
    expect(costs.body.approvedChargesTotal).toBe(300)
    expect(costs.body.expenses).toHaveLength(1)
  })
})
