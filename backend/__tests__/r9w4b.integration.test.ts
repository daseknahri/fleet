import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import NotificationDelivery from '../src/models/NotificationDelivery'
import Notification from '../src/models/Notification'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import AgencyMembership from '../src/models/AgencyMembership'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'
import Approval from '../src/models/Approval'
import Invoice from '../src/models/Invoice'

// GA round-9 Wave 4b — the 24 P3s (11 round-10 + 13 systematic-test
// NEW). Backend coverage for the gaps with server-observable
// behaviour; the UI gaps are covered by build + code review (no
// frontend suite exists). All fixtures are synthetic and removed by
// exact ID in afterAll. (Mocks copied from the Wave-7 file: the app +
// mailer must load mocked.)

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
const mailSendMock: any = jest.fn(async () => ({ messageId: 'w4b-test-message-id' }))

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
const fixtureScheduleIds: mongoose.Types.ObjectId[] = []
const fixtureSessionIds: mongoose.Types.ObjectId[] = []
const fixtureMovementIds: mongoose.Types.ObjectId[] = []
const fixtureApprovalIds: mongoose.Types.ObjectId[] = []
const fixtureSnapshotFiles: string[] = []

let supplier: any
let supplierToken = ''
let manager: any
let managerToken = ''
let driver: any
let location: any
let car: any

const tokenFor = (userId: mongoose.Types.ObjectId | string) =>
  authHelper.encryptJWT({ id: userId.toString() })

const makeUser = async (label: string, type: bookcarsTypes.UserType, withPassword: boolean) => {
  const row = await User.create({
    email: `r9w4b-${label}-${suffix}-${rand()}@test.bookcars.ma`,
    fullName: `R9W4b ${label}`,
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
  deposit?: number
  expireAt?: Date
  paymentIntentId?: string
  closeWithBalance?: Record<string, unknown>
  cancellationRecord?: Record<string, unknown>
}

const makeBooking = async (opts: BookingOpts = {}) => {
  const price = opts.price ?? 200
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.from ?? at(1), to: opts.to ?? at(3),
    status: opts.status ?? bookcarsTypes.BookingStatus.Pending,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Confirmed,
    price,
    ...(opts.paymentIntentId ? { paymentIntentId: opts.paymentIntentId } : {}),
    ...(opts.expireAt ? { expireAt: opts.expireAt } : {}),
    ...(opts.closeWithBalance ? { closeWithBalance: opts.closeWithBalance } : {}),
    ...(opts.cancellationRecord ? { cancellationRecord: opts.cancellationRecord } : {}),
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
      rentalTotal: price, depositAmount: opts.deposit ?? 0,
      amountDueNow: price, amountDueNowInPaymentCurrency: price,
      quotedAt: new Date(),
    },
  } as any)
  fixtureBookingIds.push(booking._id)
  return booking
}

const makePayment = async (bookingId: mongoose.Types.ObjectId, opts: {
  method?: bookcarsTypes.RentalPaymentMethod, direction?: bookcarsTypes.RentalPaymentDirection,
  purpose?: bookcarsTypes.RentalPaymentPurpose, amount?: number, status?: bookcarsTypes.RentalPaymentStatus,
  idempotencyKey?: string, reversedFrom?: mongoose.Types.ObjectId,
}) => {
  const row = await RentalPayment.create({
    booking: bookingId, supplier: supplier._id,
    method: opts.method ?? bookcarsTypes.RentalPaymentMethod.Cash,
    direction: opts.direction ?? bookcarsTypes.RentalPaymentDirection.Credit,
    purpose: opts.purpose ?? bookcarsTypes.RentalPaymentPurpose.Rent,
    amount: opts.amount ?? 100,
    date: new Date(),
    status: opts.status ?? bookcarsTypes.RentalPaymentStatus.Posted,
    ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
    ...(opts.reversedFrom ? { reversedFrom: opts.reversedFrom } : {}),
  })
  return row
}

const deliveries = (filter: Record<string, unknown>) =>
  NotificationDelivery.find({ supplier: supplier._id, ...filter }).lean()

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency-owner', bookcarsTypes.UserType.Supplier, true)
  supplierToken = await tokenFor(supplier._id)
  manager = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  managerToken = await tokenFor(manager._id)
  driver = await makeUser('driver', bookcarsTypes.UserType.User, false)
  const value = await LocationValue.create({ language: 'en', value: `R9W4b SFO ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  car = await Car.create({
    name: `R9W4b Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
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

afterEach(async () => {
  await NotificationDelivery.deleteMany({ supplier: supplier._id })
  await Notification.deleteMany({ user: { $in: [supplier._id, manager._id, driver._id] } })
  await MaintenanceSchedule.deleteMany({ _id: { $in: fixtureScheduleIds } })
  fixtureScheduleIds.length = 0
  await CashMovement.deleteMany({ _id: { $in: fixtureMovementIds } })
  fixtureMovementIds.length = 0
  await CashSession.deleteMany({ _id: { $in: fixtureSessionIds } })
  fixtureSessionIds.length = 0
  await Approval.deleteMany({ _id: { $in: fixtureApprovalIds } })
  fixtureApprovalIds.length = 0
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Invoice.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  fixtureBookingIds.length = 0
  for (const filename of fixtureSnapshotFiles) {
    const full = path.resolve(env.CDN_CONTRACTS, filename)
    if (fs.existsSync(full)) { fs.unlinkSync(full) }
  }
  fixtureSnapshotFiles.length = 0
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({ messageId: 'w4b-test-message-id' })
  stripeRefundCreate.mockResolvedValue({ id: 're_w4a_test' })
})

afterAll(async () => {
  await NotificationDelivery.deleteMany({ supplier: supplier._id })
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Invoice.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await AgencyMembership.deleteMany({ _id: { $in: fixtureMembershipIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})


const postPayment = (body: Record<string, unknown>, token = supplierToken) =>
  appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, token).send(body)

const paymentBody = (bookingId: mongoose.Types.ObjectId, key?: string) => ({
  booking: String(bookingId),
  date: new Date().toISOString(),
  currency: env.BASE_CURRENCY,
  method: bookcarsTypes.RentalPaymentMethod.Cash,
  purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
  direction: bookcarsTypes.RentalPaymentDirection.Credit,
  amount: 50,
  ...(key ? { idempotencyKey: key } : {}),
})

const frontendCars = async (body: Record<string, unknown>) => {
  const res = await appRequest(app).post('/api/frontend-cars/1/10').send(body)
  return res
}

const frontendCarIds = (res: { body: unknown }): string[] => {
  const body: any = res.body
  const wrapped = Array.isArray(body) ? body[0] : body
  const rows = wrapped?.resultData ?? wrapped ?? []
  return (Array.isArray(rows) ? rows : []).map((row: any) => String(row._id || row.id || ''))
}

const baseCarFilter = () => ({
  suppliers: [String(supplier._id)],
  pickupLocation: String(location._id),
  from: at(1).toISOString(),
  to: at(3).toISOString(),
})

describe('R10-A06 — manual payment without an idempotency key is refused, a replay is a 409', () => {
  test('no key → 400 naming the key requirement', async () => {
    const booking = await makeBooking({ status: bookcarsTypes.BookingStatus.Paid })
    const res = await postPayment(paymentBody(booking._id))
    expect(res.statusCode).toBe(400)
    expect(String(res.text)).toContain('idempotency key')
  })

  test('identical replay → 201 with the same row (idempotent retry, no double post)', async () => {
    const booking = await makeBooking({ status: bookcarsTypes.BookingStatus.Paid })
    const key = `w4b-a06-dup-${suffix}-${rand()}`
    const first = await postPayment(paymentBody(booking._id, key))
    expect(first.statusCode).toBe(201)
    const second = await postPayment(paymentBody(booking._id, key))
    expect(second.statusCode).toBe(201)
    expect(String((second.body as any)?._id || '')).toBe(String((first.body as any)?._id || ''))
    const rows = await RentalPayment.find({ booking: booking._id, idempotencyKey: key }).lean()
    expect(rows.length).toBe(1)
  })

  test('same key, different amount → 409 (key reuse for a different payment)', async () => {
    const booking = await makeBooking({ status: bookcarsTypes.BookingStatus.Paid })
    const key = `w4b-a06-conflict-${suffix}-${rand()}`
    const first = await postPayment(paymentBody(booking._id, key))
    expect(first.statusCode).toBe(201)
    const second = await postPayment({ ...paymentBody(booking._id, key), amount: 60 })
    expect(second.statusCode).toBe(409)
    const rows = await RentalPayment.find({ booking: booking._id, idempotencyKey: key }).lean()
    expect(rows.length).toBe(1)
  })
})

describe('R10-C20 — an empty carType filter returns cars instead of nothing', () => {
  test('carType: [] returns the fixture car', async () => {
    const res = await frontendCars({ ...baseCarFilter(), carType: [] })
    expect(res.statusCode).toBe(200)
    expect(frontendCarIds(res)).toContain(String(car._id))
  })

  test('no carType filter at all still returns the fixture car', async () => {
    const res = await frontendCars(baseCarFilter())
    expect(res.statusCode).toBe(200)
    expect(frontendCarIds(res)).toContain(String(car._id))
  })
})

describe('C NEW-07 — malformed frontend-car filters are named 400s, not a bare error', () => {
  test('carType as a string → 400 naming the filter', async () => {
    const res = await frontendCars({ ...baseCarFilter(), carType: 'diesel' })
    expect(res.statusCode).toBe(400)
    expect(String(res.text)).toContain('carType')
  })

  test('suppliers as a string → 400 naming the filter', async () => {
    const res = await frontendCars({ suppliers: String(supplier._id), pickupLocation: String(location._id) })
    expect(res.statusCode).toBe(400)
    expect(String(res.text)).toContain('suppliers')
  })

  test('pickupLocation as junk → 400 naming the filter', async () => {
    const res = await frontendCars({ suppliers: [String(supplier._id)], pickupLocation: 'not-an-id' })
    expect(res.statusCode).toBe(400)
    expect(String(res.text)).toContain('pickup location')
  })
})

describe('R10-C18 + R10-C19 — inspection permission and ReadOnly blind spots', () => {
  test('rolePermissions matrix', async () => {
    const { rolePermissions, AgencyPermission } = await import('../src/utils/agencyAuthorization')
    const perms = rolePermissions as Record<bookcarsTypes.AgencyRole, readonly string[]>
    for (const role of [bookcarsTypes.AgencyRole.Manager, bookcarsTypes.AgencyRole.CounterAgent, bookcarsTypes.AgencyRole.Mechanic, bookcarsTypes.AgencyRole.Owner]) {
      expect(perms[role]).toContain(AgencyPermission.RecordInspections)
    }
    expect(perms[bookcarsTypes.AgencyRole.Accountant]).not.toContain(AgencyPermission.RecordInspections)
    expect(perms[bookcarsTypes.AgencyRole.ReadOnly]).toContain(AgencyPermission.ReadExpenses)
    expect(perms[bookcarsTypes.AgencyRole.ReadOnly]).toContain(AgencyPermission.ReadApprovals)
  })
})

describe('A NEW — checkout no longer burns a reference number on a failed payment', () => {
  test('Void placeholder save with deferReference allocates nothing; the next save allocates', async () => {
    const { saveBookingWithAvailability } = await import('../src/utils/bookingReservationHelper')
    const booking = await makeBooking({ status: bookcarsTypes.BookingStatus.Void })
    expect((booking as any).reference).toBeFalsy()
    await saveBookingWithAvailability(booking as any, { skipCarLock: true, deferReference: true })
    expect((booking as any).reference).toBeFalsy()
    await saveBookingWithAvailability(booking as any, { skipCarLock: true })
    expect(String((booking as any).reference || '')).toMatch(/^GA-/)
  })
})

describe('B NEW-B02 — the invoice list explains the held rent, payment by payment', () => {
  test('heldRentPayments lists the unlinked payment and the one linked elsewhere, with reasons', async () => {
    const booking = await makeBooking({ status: bookcarsTypes.BookingStatus.Paid, price: 200 })
    const unlinked = await makePayment(booking._id, { amount: 100 })
    const elsewhere = await makePayment(booking._id, { amount: 50 })
    const first = await Invoice.create({
      supplier: supplier._id, booking: booking._id, number: `GA-2026-W4B-1-${suffix}`,
      status: bookcarsTypes.InvoiceStatus.Issued, currency: 'MAD',
      subtotal: 200, taxAmount: 0, total: 200, payments: [],
    })
    // R15-B14: one active invoice per (booking, supplier) — the
    // payment is linked elsewhere, on another booking's invoice.
    const otherBooking = await makeBooking({ status: bookcarsTypes.BookingStatus.Paid, price: 200 })
    await Invoice.create({
      supplier: supplier._id, booking: otherBooking._id, number: `GA-2026-W4B-2-${suffix}`,
      status: bookcarsTypes.InvoiceStatus.Draft, currency: 'MAD',
      subtotal: 200, taxAmount: 0, total: 200, payments: [elsewhere._id],
    })
    const res = await appRequest(app).get('/api/invoices').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.statusCode).toBe(200)
    const rows = res.body.rows as any[]
    const row = rows.find((item) => String(item._id) === String(first._id))
    expect(row).toBeDefined()
    expect(row.heldRentAmount).toBe(150)
    expect(Array.isArray(row.heldRentPayments)).toBe(true)
    expect(row.heldRentPayments.length).toBe(2)
    const byId = new Map<string, any>(row.heldRentPayments.map((p: any) => [String(p.id), p]))
    expect(byId.get(String(unlinked._id))?.reason).toBe('unlinked')
    expect(byId.get(String(unlinked._id))?.amount).toBe(100)
    expect(byId.get(String(elsewhere._id))?.reason).toBe('linkedElsewhere')
    expect(byId.get(String(elsewhere._id))?.linkedInvoice).toBe(`GA-2026-W4B-2-${suffix}`)
  })
})
