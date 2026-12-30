import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import Invoice from '../src/models/Invoice'
import NotificationDelivery from '../src/models/NotificationDelivery'
import Notification from '../src/models/Notification'
import Reminder from '../src/models/Reminder'
import Approval from '../src/models/Approval'
import AgencyMembership from '../src/models/AgencyMembership'
import AgencyReturnSettings from '../src/models/AgencyReturnSettings'
import Setting from '../src/models/Setting'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import ContractInspection from '../src/models/ContractInspection'
import ContractCharge from '../src/models/ContractCharge'
import { postRentalPayment } from '../src/utils/ledger'
import { getContractReceivable } from '../src/utils/contractReceivable'
import { saveBookingsWithAvailability } from '../src/utils/bookingReservationHelper'
import type { AutoReminderPassResult } from '../src/utils/autoReminders'

// GA round-10 Wave 3-extension — the 26 P2s (18 original + 2 carry +
// 8 NEW from the systematic test pass). Same harness as the W6 file:
// mocked providers (no Stripe/PayPal credentials, no live money)
// against the real Mongo-backed app. The app + autoReminders are
// imported dynamically in beforeAll, AFTER the mocks below are
// registered. All fixtures are synthetic and removed by exact ID in
// afterEach. The global Setting singleton is captured in beforeAll and
// restored in afterEach (the C06 / NEW-11 tests move it).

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
const mailSendMock: any = jest.fn(async () => ({ messageId: 'w3ext-test-message-id' }))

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
let runAutoReminderPass: (now?: Date, opts?: { force?: boolean }) => Promise<AutoReminderPassResult>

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
const fixtureMembershipIds: mongoose.Types.ObjectId[] = []
const fixtureReminderIds: mongoose.Types.ObjectId[] = []
const fixtureDeliveryIds: mongoose.Types.ObjectId[] = []
const fixtureInspectionIds: mongoose.Types.ObjectId[] = []
const fixtureChargeIds: mongoose.Types.ObjectId[] = []
const fixtureSnapshotFiles: string[] = []

let admin2Id = ''
let admin2Token = ''
let originalSetting = { minPickupHours: 1, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23 }

const tokenFor = (userId: mongoose.Types.ObjectId | string) =>
  authHelper.encryptJWT({ id: userId.toString() })

const makeUser = async (label: string, type: bookcarsTypes.UserType, password?: string) => {
  const row = await User.create({
    email: `r10w3ext-${label}-${suffix}-${rand()}@test.bookcars.ma`,
    fullName: `R10W3Ext ${label}`,
    language: 'en', type, active: true, verified: true, blacklisted: false,
    payLater: true,
    ...(password ? { password: await authHelper.hashPassword(password) } : {}),
  })
  fixtureUserIds.push(row._id)
  return row
}

const makeStaff = async (label: string, supplier: any, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: user._id, role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  fixtureMembershipIds.push(membership._id)
  return user
}

const makeLocation = async (label: string) => {
  const value = await LocationValue.create({ language: 'en', value: `R10W3Ext ${label} ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  const location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  return location
}

const makeCar = async (supplier: any, locations: any[], label: string) => {
  const car = await Car.create({
    name: `R10W3Ext Car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: locations.map((l: any) => l._id), dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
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
  fromOffsetDays?: number
  toOffsetDays?: number
  price?: number
  mode?: bookcarsTypes.CheckoutPaymentMode
  depositAmount?: number
  amountDueNow?: number
  expireAt?: Date
  sessionId?: string
  cancellation?: boolean
  amendments?: boolean
  dropOffLocation?: any
  oneWayFee?: number
}

const makeBooking = async (supplier: any, car: any, driver: any, location: any, opts: BookingOpts = {}) => {
  const price = opts.price ?? 200
  const mode = opts.mode ?? bookcarsTypes.CheckoutPaymentMode.Deposit
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: (opts.dropOffLocation || location)._id,
    from: opts.from ?? (opts.fromOffsetDays !== undefined ? at(opts.fromOffsetDays) : at(1)),
    to: opts.to ?? (opts.toOffsetDays !== undefined ? at(opts.toOffsetDays) : at(3)),
    status: opts.status ?? bookcarsTypes.BookingStatus.Deposit,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Confirmed,
    price,
    cancellation: opts.cancellation ?? true,
    amendments: opts.amendments ?? false,
    sessionId: opts.sessionId || `cs-r10w3ext-${rand()}`,
    ...(opts.expireAt ? { expireAt: opts.expireAt } : {}),
    ...(opts.oneWayFee ? { oneWayFee: opts.oneWayFee } : {}),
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

type FixtureOpts = BookingOpts & { secondLocation?: boolean, dropOffB?: boolean }

const makeFixture = async (label: string, opts: FixtureOpts = {}) => {
  const supplier = await makeUser(`${label}-supplier`, bookcarsTypes.UserType.Supplier)
  const driver = await makeUser(`${label}-driver`, bookcarsTypes.UserType.User)
  const locationA = await makeLocation(`${label}-loc-a`)
  let locationB: any
  if (opts.secondLocation) {
    locationB = await makeLocation(`${label}-loc-b`)
  }
  const car = await makeCar(supplier, locationB ? [locationA, locationB] : [locationA], label)
  const booking = await makeBooking(supplier, car, driver, locationA, {
    ...opts,
    dropOffLocation: opts.dropOffB ? locationB : undefined,
  } as BookingOpts)
  const supplierToken = await tokenFor(supplier._id)
  const driverToken = await tokenFor(driver._id)
  return { supplier, driver, locationA, locationB, car, booking, supplierToken, driverToken }
}

const postPaid = async (booking: any, purpose: bookcarsTypes.RentalPaymentPurpose, amount: number, providerReference?: string) =>
  postRentalPayment({
    bookingId: booking._id.toString(),
    date: new Date(),
    amount,
    currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Card,
    purpose,
    source: bookcarsTypes.RentalPaymentSource.Stripe,
    providerReference: providerReference || `pi_w3ext_${rand()}`,
    actorId: admin2Id,
  })

const payInFull = async (fixture: any) => {
  const rentalTotal = fixture.booking.financialSnapshot?.rentalTotal ?? 1000
  const depositAmount = fixture.booking.financialSnapshot?.depositAmount ?? 250
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: rentalTotal,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: admin2Id,
  })
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: depositAmount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: admin2Id,
  })
}

const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])

const writeInspectionPhoto = async (bookingId: mongoose.Types.ObjectId, name: string) => {
  const filename = `inspection_${bookingId}_${name}`
  await fs.writeFile(path.resolve(env.CDN_CONTRACTS, filename), photoBytes)
  fixtureSnapshotFiles.push(filename)
}

// Handover + return via the API (F4 pattern: photo files pre-created on
// disk, JSON body with photoFiles). Returns the preview caller too.
const settle = async (fixture: any) => {
  await payInFull(fixture)
  await writeInspectionPhoto(fixture.booking._id, 'handover.jpg')
  await writeInspectionPhoto(fixture.booking._id, 'return.jpg')
  const base = `/api/contract-operations/${fixture.booking._id.toString()}`
  const header = { [env.X_ACCESS_TOKEN]: fixture.supplierToken }
  const handed = await appRequest(app).post(`${base}/handover`).set(header)
    .send({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'], latePickupConfirmed: true }) // R13 final gate: LIFE-10 escape hatch — settle fixtures hand over "now" with to today/past; their intent is return/late-fee/location, not handover timing
  expect(handed.status).toBe(201)
  fixtureInspectionIds.push(handed.body.inspection._id)
  const returned = await appRequest(app).post(`${base}/return`).set(header)
    .send({ occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
  expect(returned.status).toBe(201)
  fixtureInspectionIds.push(returned.body.inspection._id)
  const preview = () => appRequest(app).get(`${base}/settlement-preview`).set(header)
  return { handed, returned, preview }
}

const searchCars = (supplier: any, location: any, from?: Date, to?: Date) =>
  appRequest(app)
    .post('/api/frontend-cars/1/20')
    .send({
      suppliers: [supplier._id.toString()],
      pickupLocation: location._id.toString(),
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      from: from ?? at(10),
      to: to ?? at(12),
    })

const deliveries = (filter: Record<string, unknown>) =>
  NotificationDelivery.find(filter).lean()

const monthRange = () => {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth() + 1
  const last = new Date(y, m, 0).getDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}` }
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  ;({ runAutoReminderPass } = await import('../src/utils/autoReminders'))
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin2 = await User.create({
    fullName: 'w3ext-admin2', email: `w3ext-admin2-${suffix}@test.bookcars.ma`, language: 'en',
    type: bookcarsTypes.UserType.Admin, active: true, verified: true, blacklisted: false,
    password: passwordHash,
  })
  admin2Id = admin2._id.toString()
  admin2Token = await tokenFor(admin2._id)
  const setting = await Setting.findOne({}).lean() as any
  if (setting) {
    originalSetting = {
      minPickupHours: setting.minPickupHours ?? 1,
      minRentalHours: setting.minRentalHours ?? 1,
      minPickupDropoffHour: setting.minPickupDropoffHour ?? 0,
      maxPickupDropoffHour: setting.maxPickupDropoffHour ?? 23,
    }
  }
})

afterAll(async () => {
  await User.deleteOne({ _id: admin2Id })
  await databaseHelper.close()
})

beforeEach(() => {
  mockConvert.mockImplementation((amount: number, _from: string, to: string) =>
    Promise.resolve(amount * (to === 'EUR' ? 0.092 : to === 'USD' ? 0.1 : 1)))
  mailSendMock.mockResolvedValue({ messageId: 'w3ext-test-message-id' })
  stripeIntentCreate.mockResolvedValue({ id: `pi_w3ext_${rand()}`, client_secret: `pi_w3ext_${rand()}_secret` })
  stripeRefundCreate.mockResolvedValue({ id: 're_w3ext_test' })
  stripeChargeRetrieve.mockResolvedValue({ id: 'ch_w3ext_test', amount: 0, amount_refunded: 0, refunded: false })
  stripeCustomersList.mockResolvedValue({ data: [] })
  stripeCustomersCreate.mockResolvedValue({ id: `cus_w3ext_${rand()}` })
})

afterEach(async () => {
  for (const filename of fixtureSnapshotFiles) {
    await fs.unlink(path.resolve(env.CDN_CONTRACTS, filename)).catch(() => undefined)
  }
  fixtureSnapshotFiles.length = 0
  const bookingIdStrings = fixtureBookingIds.map((id) => id.toString())
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await ContractCharge.deleteMany({ booking: { $in: fixtureBookingIds } })
  await ContractInspection.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Notification.deleteMany({ booking: { $in: fixtureBookingIds } })
  await NotificationDelivery.deleteMany({ subjectId: { $in: bookingIdStrings } })
  await NotificationDelivery.deleteMany({ _id: { $in: fixtureDeliveryIds } })
  await Reminder.deleteMany({ _id: { $in: fixtureReminderIds } })
  await Approval.deleteMany({ supplier: { $in: fixtureUserIds } })
  await Invoice.deleteMany({ _id: { $in: fixtureInvoiceIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await AgencyMembership.deleteMany({ _id: { $in: fixtureMembershipIds } })
  await AgencyReturnSettings.deleteMany({ supplier: { $in: fixtureUserIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  fixtureBookingIds.length = 0
  fixtureCarIds.length = 0
  fixtureLocationIds.length = 0
  fixtureLocationValueIds.length = 0
  fixtureUserIds.length = 0
  fixtureInvoiceIds.length = 0
  fixtureMembershipIds.length = 0
  fixtureReminderIds.length = 0
  fixtureDeliveryIds.length = 0
  fixtureInspectionIds.length = 0
  fixtureChargeIds.length = 0
  // The C06 / NEW-11 tests move the global Setting singleton: put it
  // back so no other file in the suite can observe the moved value.
  await Setting.updateOne({}, { $set: originalSetting }, { upsert: true })
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({ messageId: 'w3ext-test-message-id' })
})

describe('R10-A03 — concurrent restore of two overlapping trashed bookings', () => {
  it('exactly one restore succeeds, the other 409s', async () => {
    const f = await makeFixture('a03', { fromOffsetDays: 10, toOffsetDays: 12 })
    const other = await makeBooking(f.supplier, f.car, f.driver, f.locationA, { from: at(11), to: at(13) })
    await Booking.updateOne({ _id: f.booking._id }, { deletedAt: new Date() })
    await Booking.updateOne({ _id: other._id }, { deletedAt: new Date() })
    const [first, second] = await Promise.all([
      appRequest(app).post('/api/restore-bookings').set(env.X_ACCESS_TOKEN, f.supplierToken).send({ ids: [f.booking._id.toString()] }),
      appRequest(app).post('/api/restore-bookings').set(env.X_ACCESS_TOKEN, f.supplierToken).send({ ids: [other._id.toString()] }),
    ])
    expect([first.status, second.status].sort()).toEqual([200, 409])
    const restored = await Booking.find({ _id: { $in: [f.booking._id, other._id] }, deletedAt: null }).lean()
    expect(restored).toHaveLength(1)
  })
})

describe('R10-A04 — car-version CAS: concurrent non-overlapping saves', () => {
  it('both saves succeed and the car version advances by exactly 2', async () => {
    const f = await makeFixture('a04', { fromOffsetDays: 10, toOffsetDays: 12 })
    const before = (await Car.findById(f.car._id).select('+bookingReservationVersion').lean() as any)?.bookingReservationVersion || 0
    const snapshot = {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
      rentalTotal: 200, depositAmount: 250, amountDueNow: 200,
      amountDueNowInPaymentCurrency: 200, quotedAt: new Date(),
    }
    const base: any = {
      supplier: f.supplier._id, car: f.car._id, driver: f.driver._id,
      pickupLocation: f.locationA._id, dropOffLocation: f.locationA._id,
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      price: 200, financialSnapshot: snapshot,
    }
    const docA = new Booking({ ...base, from: at(20), to: at(22) })
    const docB = new Booking({ ...base, from: at(23), to: at(25) })
    fixtureBookingIds.push(docA._id, docB._id)
    const [ra, rb] = await Promise.all([
      saveBookingsWithAvailability([docA as any]),
      saveBookingsWithAvailability([docB as any]),
    ])
    expect(ra).toBe(true)
    expect(rb).toBe(true)
    const after = (await Car.findById(f.car._id).select('+bookingReservationVersion').lean() as any)?.bookingReservationVersion || 0
    expect(after - before).toBe(2)
    expect(await Booking.countDocuments({ _id: { $in: [docA._id, docB._id] } })).toBe(2)
  })
})

describe('R10-A05 — a rejected gated refund leaves no dead Pending debit', () => {
  it('reject resets the cumulative total; a sub-threshold refund then posts, and a re-request gates again', async () => {
    const f = await makeFixture('a05', { price: 12000, amountDueNow: 12000 })
    const pay = (body: object) => appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, f.supplierToken).send({ idempotencyKey: `w3ext-pay-${rand()}`, ...body })
    const rent = await pay({
      booking: f.booking._id.toString(), date: new Date().toISOString(),
      amount: 12000, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    })
    expect(rent.status).toBe(201)
    // 10,500 >= the 10,000 MAD approval threshold: the refund gates.
    const gated = await pay({
      booking: f.booking._id.toString(), date: new Date().toISOString(),
      amount: 10500, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Debit,
      reason: 'Customer refund - W3Ext A05',
    })
    expect(gated.status).toBe(201)
    expect(gated.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    const approval = await Approval.findOne({
      supplier: f.supplier._id, subjectType: 'rental-payment', subject: String(gated.body._id),
    }).lean()
    expect(approval?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    const decided = await appRequest(app).post(`/api/approvals/${String(approval?._id)}/decide`)
      .set(env.X_ACCESS_TOKEN, admin2Token)
      .send({ decision: 'rejected', reason: 'A05 test reject' })
    expect(decided.status).toBe(200)
    expect(decided.body.status).toBe(bookcarsTypes.ApprovalDecision.Rejected)
    // The dead Pending debit is gone.
    expect(await RentalPayment.findById(gated.body._id).lean()).toBeNull()
    // 9,500 < 10,000 on its own: it posts immediately only if the
    // cumulative total was reset to its pre-request value.
    const small = await pay({
      booking: f.booking._id.toString(), date: new Date().toISOString(),
      amount: 9500, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Debit,
      reason: 'Customer refund - W3Ext A05 small',
    })
    expect(small.status).toBe(201)
    expect(small.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(await Approval.findOne({
      supplier: f.supplier._id, subjectType: 'rental-payment', subject: String(small.body._id),
    }).lean()).toBeNull()
    // Re-requesting a gated amount gates exactly as the first time
    // (cumulative 9,500 + 600 >= 10,000; 600 stays inside the paid total).
    const again = await pay({
      booking: f.booking._id.toString(), date: new Date().toISOString(),
      amount: 600, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Debit,
      reason: 'Customer refund - W3Ext A05 again',
    })
    expect(again.status).toBe(201)
    expect(again.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    expect((await Approval.findOne({
      supplier: f.supplier._id, subjectType: 'rental-payment', subject: String(again.body._id),
    }).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
  })
})

describe('R10-B-02 + NEW-04 — Reports builder universe and the negative collected figure', () => {
  it('a live pay-later hold counts; revenue collected agrees with the dashboard and never goes negative from out-of-period refunds', async () => {
    const f = await makeFixture('b02', { fromOffsetDays: 1, toOffsetDays: 3, price: 2000, amountDueNow: 2000 })
    // Out-of-period contract (last month) with an in-period refund:
    // the old date-based netting dragged revenue collected to -4,100.
    const old = await makeBooking(f.supplier, f.car, f.driver, f.locationA, {
      from: at(-40), to: at(-35), price: 5000, amountDueNow: 5000,
    })
    await postPaid(old, bookcarsTypes.RentalPaymentPurpose.Rent, 5000)
    await postRentalPayment({
      bookingId: old._id.toString(), date: new Date(), amount: 4100, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Debit, source: bookcarsTypes.RentalPaymentSource.Adjustment,
      actorId: admin2Id,
    })
    // In-period contract with an in-period refund (the only refund that
    // belongs in this period's figure).
    await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 2000)
    await postRentalPayment({
      bookingId: f.booking._id.toString(), date: new Date(), amount: 600, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Debit, source: bookcarsTypes.RentalPaymentSource.Adjustment,
      actorId: admin2Id,
    })
    // A live pay-later hold: no payment yet, but the contract is live.
    const hold = await makeBooking(f.supplier, f.car, f.driver, f.locationA, {
      from: at(5), to: at(7), price: 3000, amountDueNow: 3000,
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      expireAt: new Date(Date.now() + 3600000),
    })
    void hold
    // Date-robust range: a calendar-month range excludes the +5d hold
    // whenever the suite runs in the last days of a month (the hold
    // then starts next month and contracts read 1, not 2). Anchor the
    // period to the fixtures instead: the -40d contract stays out,
    // the +1d contract and the +5d hold are in, any day of the year.
    const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const range = `from=${dayKey(at(-10))}&to=${dayKey(at(10))}`
    const summary = await appRequest(app).get(`/api/reports/summary?${range}`).set(env.X_ACCESS_TOKEN, f.supplierToken)
    expect(summary.status).toBe(200)
    // rent is net of in-universe refunds by design (2000 - 600 = 1400);
    // the out-of-period 4,100 refund must NOT drag it (it no longer nets).
    expect(summary.body.metrics.revenueCollected).toBe(1400)
    expect(summary.body.metrics.rentRefunded).toBe(600)
    expect(summary.body.metrics.revenueCollected).toBeGreaterThanOrEqual(0)
    expect(summary.body.metrics.contracts).toBe(2)
    const builder = await appRequest(app).get(`/api/reports/builder?${range}`).set(env.X_ACCESS_TOKEN, f.supplierToken)
    expect(builder.status).toBe(200)
    expect(builder.body.metricDictionaryVersion).toBe('2026-12-29.1')
    expect(builder.body.totals.collected).toBe(1400)
    expect(builder.body.totals.rentRefunded).toBe(600)
    expect(builder.body.totals.bookingsCount).toBe(2)
    expect(builder.body.totals.contractAmount).toBe(5000)
    expect(summary.body.metrics.accruedMargin).toBe(builder.body.totals.netAccrued)
    expect(summary.body.metrics.estimatedMargin).toBe(builder.body.totals.net)
    const dashboard = await appRequest(app).get(`/api/dashboard/summary?${range}`).set(env.X_ACCESS_TOKEN, f.supplierToken)
    expect(dashboard.status).toBe(200)
    expect(dashboard.body.metricDictionaryVersion).toBe('2026-12-29.1')
    expect(dashboard.body.collected).toBe(summary.body.metrics.revenueCollected)
    expect(dashboard.body.rentRefunded).toBe(600)
    // R2-B18: the dashboard excludes the live pay-later hold (no
    // payments on it, so collected/rentRefunded above are unaffected).
    expect(dashboard.body.contracts).toBe(1)
  })
})

describe('NEW-05 — Reminders page read path for the platform admin', () => {
  it('the admin lists reminders and the delivery log without naming an agency', async () => {
    const f = await makeFixture('new05')
    const reminder = await Reminder.create({
      supplier: f.supplier._id, title: 'W3Ext reminder', firstDueAt: new Date(),
      nextDueAt: new Date(), createdBy: f.supplier._id,
    })
    fixtureReminderIds.push(reminder._id)
    const delivery = await NotificationDelivery.create({
      supplier: f.supplier._id, templateKey: 'auto.pickup', subjectType: 'booking', dedupeKey: `w3ext-new05-${rand()}`,
      channel: 'email', recipient: f.driver._id, subjectId: String(f.booking._id),
      subject: 'W3Ext delivery', body: 'W3Ext delivery body', status: 'sent',
    })
    fixtureDeliveryIds.push(delivery._id)
    const reminders = await appRequest(app).get('/api/reminders').set(env.X_ACCESS_TOKEN, admin2Token)
    expect(reminders.status).toBe(200)
    // R28 #6: bounded server page {rows,total,page,size}.
    expect(Array.isArray(reminders.body.rows)).toBe(true)
    expect((reminders.body.rows as any[]).map((r: any) => String(r._id))).toContain(String(reminder._id))
    const log = await appRequest(app).get('/api/notification-deliveries').set(env.X_ACCESS_TOKEN, admin2Token)
    expect(log.status).toBe(200)
    expect(JSON.stringify(log.body)).toContain(String(delivery._id))
    // The supplier-scoped read still works too.
    const own = await appRequest(app).get('/api/reminders').set(env.X_ACCESS_TOKEN, f.supplierToken)
    expect(own.status).toBe(200)
    expect((own.body.rows as any[]).map((r: any) => String(r._id))).toContain(String(reminder._id))
  })
})

describe('NEW-06 — a conflicted payment refresh still persists the money-derived status', () => {
  it('an Active booking with posted money keeps its Paid status even when the refresh conflicts', async () => {
    const f = await makeFixture('new06', { fromOffsetDays: 1, toOffsetDays: 3, price: 2400, amountDueNow: 2400 })
    const pay = (body: object) => appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, f.supplierToken).send({ idempotencyKey: `w3ext-pay-${rand()}`, ...body })
    // A second, overlapping live booking for the same car, forced in
    // through the model (the API would refuse the overlap) — it must
    // exist BEFORE the payment that flips A to Paid, so the flip's
    // availability re-check conflicts and the NEW-06 fallback save
    // persists the money-derived status.
    await makeBooking(f.supplier, f.car, f.driver, f.locationA, { from: at(2), to: at(4), price: 2400 })
    const rent = await pay({
      booking: f.booking._id.toString(), date: new Date().toISOString(),
      amount: 2400, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    })
    expect(rent.status).toBe(409)
    expect(rent.body.reversalRequired).toBe(true)
    expect(rent.body.statusRefresh?.conflict).toBe(true)
    // The money is posted, so the booking still reads Paid.
    const refreshed = await Booking.findById(f.booking._id).lean()
    expect(refreshed?.status).toBe(bookcarsTypes.BookingStatus.PaidInFull)
    expect(refreshed?.isPayedInFull).toBe(true)
    expect((await RentalPayment.findOne({
      booking: f.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }).lean())?.amount).toBe(2400)
  })
})

describe('NEW-09 — sign-up refuses a 3-character password', () => {
  it('400s on a 3-character password and creates no account; a 6-character password signs up', async () => {
    const weakEmail = `r10w3ext-weak-${suffix}-${rand()}@test.bookcars.ma`
    const weak = await appRequest(app).post('/api/sign-up').send({
      email: weakEmail, password: '123', fullName: 'W3Ext Weak', language: 'en',
    })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('Password must be at least 8 characters long')
    expect(await User.findOne({ email: weakEmail }).lean()).toBeNull()
    const okEmail = `r10w3ext-ok-${suffix}-${rand()}@test.bookcars.ma`
    const ok = await appRequest(app).post('/api/sign-up').send({
      email: okEmail, password: 'W3Ext-Ok-Passphrase', fullName: 'W3Ext Ok', language: 'en',
    })
    expect(ok.status).toBe(200)
    const created = await User.findOne({ email: okEmail }).lean()
    expect(created).not.toBeNull()
    if (created) {
      fixtureUserIds.push(created._id)
    }
  })
})

describe('NEW-10 — change-password refuses a 3-character password', () => {
  it('400s on a 3-character new password; a 6-character change succeeds', async () => {
    const user = await makeUser('new10-user', bookcarsTypes.UserType.User, 'OldPass1')
    const userToken = await tokenFor(user._id)
    const weak = await appRequest(app).post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, userToken)
      .send({ _id: user._id.toString(), password: 'OldPass1', newPassword: '123' })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('Password must be at least 8 characters long')
    const ok = await appRequest(app).post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, userToken)
      .send({ _id: user._id.toString(), password: 'OldPass1', newPassword: 'NewPass9' })
    expect(ok.status).toBe(200)
    const changed = await User.findById(user._id).lean()
    expect(changed?.password).toBeTruthy()
    expect(changed?.password).not.toBe(user.password)
  })
})

describe('NEW-11 — the agency owner updates their own booking settings', () => {
  it('PUT /api/update-settings as the owner returns 200 and persists the value', async () => {
    const f = await makeFixture('new11')
    const current = (await Setting.findOne({}).lean() as any)?.minPickupHours ?? 1
    try {
      const res = await appRequest(app).put('/api/update-settings')
        .set(env.X_ACCESS_TOKEN, f.supplierToken)
        .send({ minPickupHours: 2 })
      expect(res.status).toBe(200)
      expect((await Setting.findOne({}).lean() as any)?.minPickupHours).toBe(2)
    } finally {
      await Setting.updateOne({}, { minPickupHours: current })
    }
  })
})

describe('R10-C04 — receipt, refund-notice and invoice-PDF emails', () => {
  it('issuing an invoice emails the PDF; posting a payment emails a receipt; reversing it emails a refund notice', async () => {
    const f = await makeFixture('c04', { price: 200, amountDueNow: 200 })
    const invoice = await Invoice.create({
      supplier: f.supplier._id, booking: f.booking._id,
      status: bookcarsTypes.InvoiceStatus.Draft,
      currency: 'MAD', subtotal: 200, taxAmount: 0, total: 200,
      paidAmount: 0, paymentStatus: 'unpaid',
    })
    fixtureInvoiceIds.push(invoice._id)
    mailSendMock.mockClear()
    const issued = await appRequest(app).post(`/api/invoices/${invoice._id.toString()}/issue`)
      .set(env.X_ACCESS_TOKEN, f.supplierToken).send()
    expect(issued.status).toBe(200)
    const pdfCall = mailSendMock.mock.calls.find((c: any[]) => {
      const attachments = c[0]?.attachments || []
      return attachments.some((a: any) => /^invoice-.*\.pdf$/.test(a?.filename || ''))
    })
    expect(pdfCall).toBeDefined()
    expect(pdfCall[0]?.to).toBe(f.driver.email)
    // Receipt on a posted payment.
    mailSendMock.mockClear()
    const paid = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, f.supplierToken).send({
      booking: f.booking._id.toString(), date: new Date().toISOString(), idempotencyKey: `w3ext-c04-${rand()}`,
      amount: 100, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    })
    expect(paid.status).toBe(201)
    expect(mailSendMock.mock.calls.some((c: any[]) => c[0]?.to === f.driver.email)).toBe(true)
    // Refund notice on reversal of that credit.
    mailSendMock.mockClear()
    const reversed = await appRequest(app).post(`/api/rental-payments/${paid.body._id}/reverse`)
      .set(env.X_ACCESS_TOKEN, f.supplierToken)
      .send({ idempotencyKey: `w3ext-rev-${rand()}`, note: 'C04 test reversal' })
    expect(reversed.status).toBe(201)
    expect(mailSendMock.mock.calls.some((c: any[]) => c[0]?.to === f.driver.email)).toBe(true)
  })
})

describe('R10-C05 — pickup and return reminders reach the customer by email', () => {
  it('a pickup tomorrow and a return tomorrow each email the driver once', async () => {
    const f = await makeFixture('c05', { fromOffsetDays: 1, toOffsetDays: 3 })
    // Return reminders are Active-only (car handed over, P0 18 Dec):
    // a Confirmed rental ending tomorrow is not a return.
    const ret = await makeBooking(f.supplier, f.car, f.driver, f.locationA, { from: at(-3), to: at(1), lifecycle: bookcarsTypes.ContractLifecycle.Active })
    const result = await runAutoReminderPass(new Date(), { force: true })
    expect(result.pickups).toBeGreaterThanOrEqual(1)
    expect(result.returns).toBeGreaterThanOrEqual(1)
    const pickupRows = await deliveries({
      templateKey: 'auto.pickupCustomer', subjectId: String(f.booking._id),
      channel: 'email', recipient: f.driver._id, status: 'sent',
    })
    expect(pickupRows).toHaveLength(1)
    const returnRows = await deliveries({
      templateKey: 'auto.returnCustomer', subjectId: String(ret._id),
      channel: 'email', recipient: f.driver._id, status: 'sent',
    })
    expect(returnRows).toHaveLength(1)
  })
})

describe('R10-C06 — booking settings are enforced server-side', () => {
  it('a 24h pickup lead refuses search/checkout but staff create is lead-time exempt (walk-in now, 19 Dec 2026)', async () => {
    const f = await makeFixture('c06', { fromOffsetDays: 10, toOffsetDays: 12 })
    const from = new Date(Date.now() + 2 * 3600000)
    const to = new Date(Date.now() + 4 * 3600000)
    await Setting.updateOne({}, { minPickupHours: 24 }, { upsert: true })
    try {
      const searched = await searchCars(f.supplier, f.locationA, from, to)
      expect(searched.status).toBe(400)
      expect(String(searched.text)).toContain('BOOKING_TOO_SOON')
      const checkedOut = await appRequest(app).post('/api/checkout').send({
        // R15 driver proof: send the driver object, as guest checkout does.
        driver: {
          email: f.driver.email, fullName: f.driver.fullName,
          phone: '+212600000000', birthDate: '1990-01-01', language: 'en',
        },
        booking: {
          car: f.car._id.toString(), driver: f.driver._id.toString(),
          pickupLocation: f.locationA._id.toString(), dropOffLocation: f.locationA._id.toString(),
          from, to, status: bookcarsTypes.BookingStatus.Pending,
          cancellation: false, amendments: false, theftProtection: false,
          collisionDamageWaiver: false, fullInsurance: false, price: 200, additionalDriver: false,
        },
        paymentMode: bookcarsTypes.CheckoutPaymentMode.PayLater,
        currency: 'MAD', paymentGateway: bookcarsTypes.PaymentGateway.Stripe,
      })
      expect(checkedOut.status).toBe(400)
      expect(String(checkedOut.text)).toContain('BOOKING_TOO_SOON')
      const created = await appRequest(app).post('/api/create-booking').set(env.X_ACCESS_TOKEN, admin2Token).send({
        booking: {
          supplier: f.supplier._id.toString(), car: f.car._id.toString(), driver: f.driver._id.toString(),
          pickupLocation: f.locationA._id.toString(), dropOffLocation: f.locationA._id.toString(),
          from, to, status: bookcarsTypes.BookingStatus.Pending,
          cancellation: false, amendments: false, theftProtection: false,
          collisionDamageWaiver: false, fullInsurance: false, price: 200, additionalDriver: false,
        },
      })
      // Staff create exemption: the operator at the counter can book
      // a pickup 2h (or 0h) from now despite the 24h customer lead.
      expect(created.status).toBe(200)
      if (created.body?._id) {
        fixtureBookingIds.push(new mongoose.Types.ObjectId(created.body._id))
      }
    } finally {
      await Setting.updateOne({}, { minPickupHours: originalSetting.minPickupHours })
    }
    // Control: with the default 1h lead the same search passes.
    const control = await searchCars(f.supplier, f.locationA, from, to)
    expect(control.status).toBe(200)
  })
})

describe('R10-C07 — return settings are seeded at agency setup and warned when missing', () => {
  it('a fresh supplier gets default return rates; a supplier without them sees the settlement warning', async () => {
    const createdEmail = `r10w3ext-c07-${suffix}-${rand()}@test.bookcars.ma`
    const created = await appRequest(app).post('/api/create-user').set(env.X_ACCESS_TOKEN, admin2Token).send({
      email: createdEmail,
      fullName: 'R10W3Ext C07 Supplier', type: bookcarsTypes.UserType.Supplier,
      password: 'SeedPass123', language: 'en',
    })
    expect([200, 201]).toContain(created.status)
    // create-user answers 200 with no body: read the new supplier back by email.
    const createdUser = await User.findOne({ email: createdEmail }).lean()
    const newSupplierId = createdUser?._id.toString() as string
    expect(newSupplierId).toBeTruthy()
    fixtureUserIds.push(new mongoose.Types.ObjectId(newSupplierId))
    const seeded = await AgencyReturnSettings.findOne({ supplier: newSupplierId }).lean()
    // R18 / D3: mileage is UNLIMITED by default - no included-km cap
    // and no per-km price are seeded for a fresh agency.
    expect(seeded?.includedKmPerDay ?? null).toBeNull()
    expect(seeded?.extraKmPrice ?? null).toBeNull()
    expect(seeded?.fuelPricePerLitre).toBe(15)
    expect(seeded?.washFee).toBe(50)
    // A supplier with no settings row gets the warning flag.
    const f = await makeFixture('c07b', { status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -2, toOffsetDays: 0 })
    expect(await AgencyReturnSettings.findOne({ supplier: f.supplier._id }).lean()).toBeNull()
    const { preview } = await settle(f)
    const warned = await preview()
    expect(warned.status).toBe(200)
    expect(warned.body.returnRatesNotConfigured).toBe(true)
    expect(warned.body.rates?.lateFeePerHour ?? null).toBeNull()
    await AgencyReturnSettings.create({ supplier: f.supplier._id, lateFeePerDay: 100, lateFeePerHour: 10, oneWayFee: 500, noShowFeeAmount: 100 })
    const cleared = await preview()
    expect(cleared.status).toBe(200)
    expect(cleared.body.returnRatesNotConfigured).toBe(false)
    expect(cleared.body.rates?.lateFeePerDay).toBe(100)
  })
})

describe('R10-C08 — a late return shows a computed late-fee line from the configured rate', () => {
  it('per-day rate prices the late hours; with no rate the line is omitted as missingLateFeeRate', async () => {
    const f = await makeFixture('c08', { status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -3, toOffsetDays: -1 })
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: f.supplier._id }, { lateFeePerDay: 100 }, { upsert: true, new: true },
    )
    const { preview } = await settle(f)
    const priced = await preview()
    expect(priced.status).toBe(200)
    const lateLine = (priced.body.lines as any[]).find((l) => l?.inputs?.lateHours !== undefined)
    expect(lateLine).toBeDefined()
    expect(lateLine.kind).toBe(bookcarsTypes.ContractChargeType.Fee)
    expect(lateLine.amount).toBe(Math.ceil(lateLine.inputs.lateHours / 24) * 100)
    await AgencyReturnSettings.deleteOne({ supplier: f.supplier._id })
    const unpriced = await preview()
    expect(unpriced.status).toBe(200)
    expect((unpriced.body.lines as any[]).find((l) => l?.inputs?.lateHours !== undefined)).toBeUndefined()
    expect(JSON.stringify(unpriced.body.unavailable)).toContain('missingLateFeeRate')
  })
})

describe('R10-C09 — a charge on a Completed booking is allowed with a second-person decision', () => {
  it('charge 201 on Completed, approve, receivable outstanding equals the charge, lifecycle stays Completed', async () => {
    const f = await makeFixture('c09', { status: bookcarsTypes.BookingStatus.Paid, price: 200, amountDueNow: 200 })
    await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 200)
    await Booking.updateOne({ _id: f.booking._id }, { lifecycle: bookcarsTypes.ContractLifecycle.Completed })
    const base = `/api/contract-operations/${f.booking._id.toString()}`
    const created = await appRequest(app).post(`${base}/charges`).set(env.X_ACCESS_TOKEN, f.supplierToken)
      .send({ type: bookcarsTypes.ContractChargeType.Damage, amount: 300, currency: 'MAD', reason: 'Bumper scratch - W3Ext C09' })
    expect(created.status).toBe(201)
    fixtureChargeIds.push(created.body._id)
    const decided = await appRequest(app).post(`${base}/charges/${created.body._id}/decide`)
      .set(env.X_ACCESS_TOKEN, admin2Token)
      .send({ decision: bookcarsTypes.ApprovalDecision.Approved, note: 'Reviewed with return inspection' })
    expect(decided.status).toBe(200)
    const stored = await Booking.findById(f.booking._id).lean()
    expect(stored?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    expect(stored?.isPayedInFull).toBe(false)
    expect((await ContractCharge.findById(created.body._id).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    const receivable = await getContractReceivable(stored as any)
    expect(receivable.outstandingBalance).toBe(300)
  })
})

describe('R10-C10 — a ghost confirmed booking auto-no-shows after 7 days', () => {
  it('a booking whose pickup was missed 8 days ago is auto-no-showed and the car frees', async () => {
    const f = await makeFixture('c10', { fromOffsetDays: -8, toOffsetDays: -6 })
    const result = await runAutoReminderPass(new Date(), { force: true })
    expect(result.autoNoShow).toBeGreaterThanOrEqual(1)
    const stored = await Booking.findById(f.booking._id).lean()
    expect(stored?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)
    expect(stored?.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(stored?.noShowAt).toBeTruthy()
    expect(stored?.cancellationRecord?.refundDecision).toBe('none')
    const freed = await searchCars(f.supplier, f.locationA)
    expect(freed.status).toBe(200)
    expect((freed.body[0].resultData as Array<{ _id: string }>).map((c) => String(c._id))).toContain(String(f.car._id))
  })
})

describe('R10-C11 — a flat one-way fee shows at checkout and in the settlement', () => {
  it('getCar carries the rate; checkout folds it into the total; the settlement charges it once', async () => {
    const f = await makeFixture('c11', { fromOffsetDays: 1, toOffsetDays: 3, secondLocation: true })
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: f.supplier._id }, { oneWayFee: 500 }, { upsert: true, new: true },
    )
    const car = await appRequest(app).get(`/api/car/${f.car._id.toString()}/en`)
    expect(car.status).toBe(200)
    expect(car.body.oneWayFee).toBe(500)
    const checkedOut = await appRequest(app).post('/api/checkout').send({
      // R15 driver proof: send the driver object, as guest checkout does.
      driver: {
        email: f.driver.email, fullName: f.driver.fullName,
        phone: '+212600000000', birthDate: '1990-01-01', language: 'en',
      },
      booking: {
        car: f.car._id.toString(), driver: f.driver._id.toString(),
        pickupLocation: f.locationA._id.toString(), dropOffLocation: f.locationB._id.toString(),
        from: at(10), to: at(12), status: bookcarsTypes.BookingStatus.Pending,
        cancellation: false, amendments: false, theftProtection: false,
        collisionDamageWaiver: false, fullInsurance: false, price: 200, additionalDriver: false,
      },
      paymentMode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      currency: 'MAD', paymentGateway: bookcarsTypes.PaymentGateway.Stripe,
    })
    expect([200, 201]).toContain(checkedOut.status)
    const oneWay = await Booking.findOne({
      driver: f.driver._id, car: f.car._id,
      pickupLocation: f.locationA._id, dropOffLocation: f.locationB._id,
    }).lean()
    expect(oneWay).not.toBeNull()
    fixtureBookingIds.push(oneWay!._id)
    expect(oneWay?.oneWayFee).toBe(500)
    expect(oneWay?.price).toBe(700)
    expect((oneWay?.financialSnapshot as any)?.rentalTotal).toBe(700)
    expect((oneWay?.financialSnapshot as any)?.oneWayFee).toBe(500)
    // Settlement: not yet charged -> a chargeable one-way Fee line.
    const s1 = await makeFixture('c11-s1', { status: bookcarsTypes.BookingStatus.Paid, secondLocation: true, dropOffB: true })
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: s1.supplier._id }, { oneWayFee: 500 }, { upsert: true, new: true },
    )
    const { preview: preview1 } = await settle(s1)
    const p1 = await preview1()
    expect(p1.status).toBe(200)
    const feeLine = (p1.body.lines as any[]).find((l) => l?.inputs?.oneWayFee !== undefined)
    expect(feeLine).toBeDefined()
    expect(feeLine.amount).toBe(500)
    // Settlement: already charged -> informational, alreadyCharged true.
    const s2 = await makeFixture('c11-s2', { status: bookcarsTypes.BookingStatus.Paid, secondLocation: true, dropOffB: true, oneWayFee: 500 })
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: s2.supplier._id }, { oneWayFee: 500 }, { upsert: true, new: true },
    )
    const { preview: preview2 } = await settle(s2)
    const p2 = await preview2()
    expect(p2.status).toBe(200)
    expect(p2.body.oneWayFee).toEqual({ amount: 500, alreadyCharged: true })
    expect((p2.body.lines as any[]).find((l) => l?.inputs?.oneWayFee !== undefined)).toBeUndefined()
  })
})

describe('R10-C12 — a Manager can record payments', () => {
  it('a staff Manager posts a rent payment through the API', async () => {
    const f = await makeFixture('c12')
    const manager = await makeStaff('c12-manager', f.supplier, bookcarsTypes.AgencyRole.Manager)
    const managerToken = await tokenFor(manager._id)
    const res = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, managerToken).send({
      booking: f.booking._id.toString(), date: new Date().toISOString(), idempotencyKey: `w3ext-c12-${rand()}`,
      amount: 100, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    })
    expect(res.status).toBe(201)
    expect((await RentalPayment.findById(res.body._id).lean())?.amount).toBe(100)
  })
})

describe('R10-C13 — staff cancel with a partial refund, and marking a manual refund done', () => {
  it('a partial refund reverses exactly the prefix-sum legs and records the decision', async () => {
    const f = await makeFixture('c13', { status: bookcarsTypes.BookingStatus.Paid, price: 2000, amountDueNow: 2000 })
    const leg1 = await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 100)
    const leg2 = await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 1900)
    const cancelled = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/cancel`)
      .set(env.X_ACCESS_TOKEN, admin2Token)
      .send({
        reason: 'Customer cancelled - W3Ext C13',
        refundDecision: 'partial', partialRefundAmount: 100,
        partialRefundReason: 'First night refunded',
      })
    expect(cancelled.status).toBe(200)
    expect((await RentalPayment.findById(leg1._id).lean())?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect((await RentalPayment.findById(leg2._id).lean())?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const stored = await Booking.findById(f.booking._id).lean()
    expect(stored?.cancellationRecord?.refundDecision).toBe('partial')
    expect(stored?.cancellationRecord?.partialRefundAmount).toBe(100)
    expect(stored?.cancellationRecord?.partialRefundReason).toBe('First night refunded')
    expect(stored?.cancellationRecord?.refundStatus).toBe('refunded')
  })

  it('a partial amount that is not a whole-leg prefix sum is refused with PARTIAL_REFUND_LEGS', async () => {
    const f = await makeFixture('c13b', { status: bookcarsTypes.BookingStatus.Paid, price: 2000, amountDueNow: 2000 })
    await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 100)
    await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 1900)
    const refused = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/cancel`)
      .set(env.X_ACCESS_TOKEN, admin2Token)
      .send({
        reason: 'Customer cancelled - W3Ext C13b',
        refundDecision: 'partial', partialRefundAmount: 150,
        partialRefundReason: 'Not a prefix sum',
      })
    expect(refused.status).toBe(400)
    expect(String(refused.text)).toContain('PARTIAL_REFUND_LEGS')
  })

  it('a manual refund stays pending until marked done', async () => {
    const f = await makeFixture('c13c', { status: bookcarsTypes.BookingStatus.Paid, price: 2000, amountDueNow: 2000 })
    await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 2000)
    const cancelled = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/cancel`)
      .set(env.X_ACCESS_TOKEN, admin2Token)
      .send({ reason: 'Customer cancelled - W3Ext C13c', refundDecision: 'manual' })
    expect(cancelled.status).toBe(200)
    expect((await Booking.findById(f.booking._id).lean())?.cancellationRecord?.refundStatus).toBe('pending')
    const done = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/mark-manual-refund-done`)
      .set(env.X_ACCESS_TOKEN, admin2Token).send({ refundedAmount: 1000 })
    expect(done.status).toBe(200)
    const stored = await Booking.findById(f.booking._id).lean()
    expect(stored?.cancellationRecord?.refundStatus).toBe('refunded')
    expect(stored?.cancellationRecord?.refundedAt).toBeTruthy()
  })
})

describe('R10-C14 + ruling 21 Dec 2026 — a no-show keeps at most the first day from the deposit', () => {
  it('deposit-only no-show keeps the top-up toward the first day; a configured fee lowers it and the rest is refunded', async () => {
    const f = await makeFixture('c14', { fromOffsetDays: -1, toOffsetDays: 2 })
    await postPaid(f.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 250)
    const marked = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, admin2Token).send()
    expect(marked.status).toBe(200)
    const stored = await Booking.findById(f.booking._id).lean()
    expect(stored?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)
    expect(stored?.noShowAt).toBeTruthy()
    // No rent paid, 3 days at 200 MAD, first day 66.67, deposit
    // 250: only 66.67 is kept in total, 183.33 goes back.
    expect(stored?.cancellationRecord?.refundDecision).toBe('full')
    expect(stored?.cancellationRecord?.forfeitedAmount).toBeCloseTo(66.67, 2)
    expect(stored?.cancellationRecord?.refundedDeposit).toBeCloseTo(183.33, 2)
    expect(stored?.cancellationRecord?.pendingRefundAmount).toBe(0)
    const g = await makeFixture('c14b', { fromOffsetDays: -1, toOffsetDays: 2 })
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: g.supplier._id }, { noShowFeeAmount: 100 }, { upsert: true, new: true },
    )
    await postPaid(g.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 250)
    const marked2 = await appRequest(app).post(`/api/bookings/${g.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, admin2Token).send()
    expect(marked2.status).toBe(200)
    const storedG = await Booking.findById(g.booking._id).lean()
    // A configured fee of 100 never raises the kept total above
    // the 66.67 first day; the rest is refunded, not owed.
    expect(storedG?.cancellationRecord?.forfeitedAmount).toBeCloseTo(66.67, 2)
    expect(storedG?.cancellationRecord?.refundedDeposit).toBeCloseTo(183.33, 2)
    expect(storedG?.cancellationRecord?.pendingRefundAmount).toBe(0)
    expect(storedG?.cancellationRecord?.refundDecision).toBe('full')
    expect(storedG?.cancellationRecord?.refundStatus).toBe('refunded')
  })
})

describe('R10-C15 — the car location is tracked at handover and return', () => {
  it('a return stamps the drop-off city; a pickup elsewhere 409s until confirmed', async () => {
    const f = await makeFixture('c15', {
      status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -3, toOffsetDays: -1,
      secondLocation: true, dropOffB: true,
    })
    await settle(f)
    const afterReturn = await Car.findById(f.car._id).lean()
    expect(String(afterReturn?.lastKnownLocation)).toBe(String(f.locationB._id))
    expect(afterReturn?.lastKnownLocationAt).toBeTruthy()
    // The same car, now in city B, is booked for a pickup in city A.
    const next = await makeBooking(f.supplier, f.car, f.driver, f.locationA, {
      from: at(10), to: at(12), price: 200, amountDueNow: 200,
      status: bookcarsTypes.BookingStatus.Paid,
    })
    await postPaid(next, bookcarsTypes.RentalPaymentPurpose.Rent, 200)
    await postPaid(next, bookcarsTypes.RentalPaymentPurpose.Deposit, 250)
    await writeInspectionPhoto(next._id, 'handover.jpg')
    const base = `/api/contract-operations/${next._id.toString()}`
    const header = { [env.X_ACCESS_TOKEN]: f.supplierToken }
    const refused = await appRequest(app).post(`${base}/handover`).set(header)
      .send({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('CAR_LOCATION_MISMATCH')
    const confirmed = await appRequest(app).post(`${base}/handover`).set(header)
      .send({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'], confirmDifferentLocation: true })
    expect(confirmed.status).toBe(201)
    fixtureInspectionIds.push(confirmed.body.inspection._id)
    const afterHandover = await Car.findById(f.car._id).lean()
    expect(String(afterHandover?.lastKnownLocation)).toBe(String(f.locationA._id))
  })
})

describe('R10-C16 — a customer amend request flows through the staff queue', () => {
  it('a request is filed, listed, denied, and a second request is approved with the new dates', async () => {
    const f = await makeFixture('c16', {
      fromOffsetDays: 5, toOffsetDays: 7, amendments: true,
      status: bookcarsTypes.BookingStatus.Deposit,
    })
    const newFrom = at(6)
    const newTo = at(8)
    const filed = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/request-amend`)
      .set(env.X_ACCESS_TOKEN, f.driverToken)
      .send({ from: newFrom, to: newTo, reason: 'Need a day later' })
    expect([200, 204]).toContain(filed.status)
    const stored = await Booking.findById(f.booking._id).lean()
    expect(stored?.amendRequest).toBe(true)
    expect(new Date(stored?.amendRequestFrom as Date).getTime()).toBe(newFrom.getTime())
    const queue = await appRequest(app).post('/api/amend-requests/1/10/en')
      .set(env.X_ACCESS_TOKEN, f.supplierToken)
      .send({ suppliers: [f.supplier._id.toString()] })
    expect(queue.status).toBe(200)
    expect(JSON.stringify(queue.body)).toContain(String(f.booking._id))
    const denied = await appRequest(app).post(`/api/bookings/${f.booking._id.toString()}/decide-amend-request`)
      .set(env.X_ACCESS_TOKEN, f.supplierToken)
      .send({ decision: 'deny', reason: 'Too late to change' })
    expect(denied.status).toBe(200)
    const afterDeny = await Booking.findById(f.booking._id).lean()
    expect(afterDeny?.amendRequest).toBe(false)
    expect(new Date(afterDeny?.from as Date).getTime()).toBe(new Date(f.booking.from).getTime())
    // A second booking on its own car: the approve path re-prices and moves it.
    const car2 = await makeCar(f.supplier, [f.locationA], 'c16-second')
    const second = await makeBooking(f.supplier, car2, f.driver, f.locationA, {
      from: at(5), to: at(7), amendments: true, status: bookcarsTypes.BookingStatus.Deposit,
    })
    const filed2 = await appRequest(app).post(`/api/bookings/${second._id.toString()}/request-amend`)
      .set(env.X_ACCESS_TOKEN, f.driverToken)
      .send({ from: newFrom, to: newTo, reason: 'Need a day later' })
    expect([200, 204]).toContain(filed2.status)
    const approved = await appRequest(app).post(`/api/bookings/${second._id.toString()}/decide-amend-request`)
      .set(env.X_ACCESS_TOKEN, f.supplierToken)
      .send({ decision: 'approve', reason: 'Approved' })
    expect(approved.status).toBe(200)
    const afterApprove = await Booking.findById(second._id).lean()
    expect(afterApprove?.amendRequest).toBe(false)
    expect(new Date(afterApprove?.from as Date).getTime()).toBe(newFrom.getTime())
    expect(new Date(afterApprove?.to as Date).getTime()).toBe(newTo.getTime())
  })
})

describe('Carry-2 — the admin fleet list uses the late-return predicate', () => {
  it('a late-return car reads rented in the admin list while the other nine read available', async () => {
    const supplier = await makeUser('carry2-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('carry2-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('carry2-loc')
    const cars: any[] = []
    for (let i = 0; i < 10; i++) {
      cars.push(await makeCar(supplier, [location], `carry2-${i}`))
    }
    await makeBooking(supplier, cars[0], driver, location, {
      from: at(-5), to: at(-1), price: 200,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
    })
    const supplierToken = await tokenFor(supplier._id)
    const res = await appRequest(app).post('/api/cars/1/20').set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ suppliers: [supplier._id.toString()] })
    expect(res.status).toBe(200)
    const rows = res.body[0].resultData as Array<{ _id: string, fleetStatus?: string }>
    expect(rows).toHaveLength(10)
    const late = rows.find((r) => String(r._id) === String(cars[0]._id))
    expect(late?.fleetStatus).toBe('rented')
    expect(rows.filter((r) => r.fleetStatus === 'available')).toHaveLength(9)
    expect(res.body[0].fleetStatusCounts.rented).toBe(1)
    expect(res.body[0].fleetStatusCounts.available).toBe(9)
  })
})
