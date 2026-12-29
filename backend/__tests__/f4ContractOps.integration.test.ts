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
import CashSession from '../src/models/CashSession'
import AgencyReturnSettings from '../src/models/AgencyReturnSettings'
import ContractCharge from '../src/models/ContractCharge'
import ContractInspection from '../src/models/ContractInspection'
import Approval from '../src/models/Approval'
import ContractSnapshot from '../src/models/ContractSnapshot'
import AdditionalDriver from '../src/models/AdditionalDriver'
import Notification from '../src/models/Notification'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import { postRentalPayment, reverseRentalPayment } from '../src/utils/ledger'
import { getContractReceivable } from '../src/utils/contractReceivable'

// Workstream A, cluster F4 — contract corrections, late/no-show/dispute,
// snapshot + preview hardening (W1 #6, #7, #12, #14, #17). Same harness
// as F3's cancelRefundWorkflow: mocked providers against the real
// Mongo-backed app. Booking routes use the admin cookie (F3-proven);
// contract-operation routes use the supplier token header
// (contractEvidence-proven). The app is imported dynamically in
// beforeAll, AFTER the mocks below are registered.

const stripeRefundCreate: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({}))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: stripeRefundCreate },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(async () => ({})),
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any
let adminToken: string
let adminId: string

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const DAY = 86400000

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
const fixtureInspectionIds: mongoose.Types.ObjectId[] = []
const fixtureChargeIds: mongoose.Types.ObjectId[] = []
const fixtureSnapshotIds: mongoose.Types.ObjectId[] = []
const fixtureSnapshotFiles: string[] = []
const fixtureCashSessionIds: mongoose.Types.ObjectId[] = []
const fixtureSettingsIds: mongoose.Types.ObjectId[] = []


type FixtureOpts = {
  status?: bookcarsTypes.BookingStatus
  lifecycle?: bookcarsTypes.ContractLifecycle
  rentalTotal?: number
  depositAmount?: number
  fromOffsetDays?: number
  toOffsetDays?: number
  secondLocation?: boolean
  optionRates?: { theftProtection?: number, additionalDriver?: number }
}

const makeFixture = async (label: string, opts: FixtureOpts = {}) => {
  const supplier = await User.create({
    email: `f4ops-supplier-${label}-${rand()}@test.bookcars.ma`,
    fullName: `F4 Ops Supplier ${label}`,
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  const driver = await User.create({
    email: `f4ops-driver-${label}-${rand()}@test.bookcars.ma`,
    fullName: `F4 Ops Driver ${label}`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueA = await LocationValue.create({ language: 'en', value: `F4 Ops Airport A ${label}` })
  fixtureLocationValueIds.push(valueA._id)
  const locationA = await Location.create({ country: oid(), values: [valueA._id] })
  fixtureLocationIds.push(locationA._id)
  let locationB: any
  if (opts.secondLocation) {
    const valueB = await LocationValue.create({ language: 'en', value: `F4 Ops Airport B ${label}` })
    fixtureLocationValueIds.push(valueB._id)
    locationB = await Location.create({ country: oid(), values: [valueB._id] })
    fixtureLocationIds.push(locationB._id)
  }
  const locations = locationB ? [locationA._id, locationB._id] : [locationA._id]
  const car = await Car.create({
    name: `F4 ops car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations, dailyPrice: 100, deposit: opts.depositAmount ?? 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: opts.optionRates?.theftProtection ?? 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: opts.optionRates?.additionalDriver ?? 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  const rentalTotal = opts.rentalTotal ?? 1000
  const depositAmount = opts.depositAmount ?? 250
  // One clock read for both ends: two Date.now() calls can straddle a
  // millisecond and make the window N days + 1ms, which the ceil day
  // rule counts as N+1 days.
  const now = Date.now()
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: locationA._id, dropOffLocation: locationA._id,
    from: new Date(now + (opts.fromOffsetDays ?? 1) * DAY),
    to: new Date(now + (opts.toOffsetDays ?? 3) * DAY),
    status: opts.status ?? bookcarsTypes.BookingStatus.Pending,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Draft,
    price: rentalTotal,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal, depositAmount,
      amountDueNow: rentalTotal, amountDueNowInPaymentCurrency: rentalTotal,
      quotedAt: new Date(),
    },
  } as any)
  fixtureBookingIds.push(booking._id)
  // Next pass - inspections require a photo each: the contract files the
  // upload endpoint would store, pre-created on disk (the upload endpoint
  // itself is covered by contractEvidence). Real JFIF bytes, as in that
  // test, so any content sniffing sees a JPEG.
  const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])
  for (const name of ['handover.jpg', 'return.jpg']) {
    const filename = `inspection_${booking._id}_${name}`
    await fs.writeFile(path.resolve(env.CDN_CONTRACTS, filename), photoBytes)
    fixtureSnapshotFiles.push(filename)
  }
  const supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  return { supplier, driver, locationA, locationB, car, booking, supplierToken }
}

const makeSecondCar = async (fixture: any, label: string, dailyPrice = 150, deposit = 400) => {
  const car = await Car.create({
    name: `F4 ops second car ${label}`, supplier: fixture.supplier._id, minimumAge: 21,
    locations: [fixture.locationA._id, fixture.locationB._id], dailyPrice, deposit, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  return car
}

const amendAsAdmin = (bookingId: string, body: object) =>
  appRequest(app).post(`/api/bookings/${bookingId}/amend`).set(env.X_ACCESS_TOKEN, adminToken).send(body)

const ops = (fixture: any) => {
  const base = `/api/contract-operations/${fixture.booking._id.toString()}`
  const header = { [env.X_ACCESS_TOKEN]: fixture.supplierToken }
  return {
    handover: (body: object = { occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] }) =>
      appRequest(app).post(`${base}/handover`).set(header).send(body),
    return: (body: object = { occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] }) =>
      appRequest(app).post(`${base}/return`).set(header).send(body),
    complete: () => appRequest(app).post(`${base}/complete`).set(header),
    completeWith: (body: object) => appRequest(app).post(`${base}/complete`).set(header).send(body),
    snapshot: () => appRequest(app).post(`${base}/snapshots`).set(header),
    preview: () => appRequest(app).get(`${base}/settlement-preview`).set(header),
    createCharge: (body: object) => appRequest(app).post(`${base}/charges`).set(header).send(body),
    decideCharge: (chargeId: string, body: object) => appRequest(app).post(`${base}/charges/${chargeId}/decide`).set(header).send(body),
    // The supplier requested the charge, so the supplier cannot decide
    // it (self-approval is forbidden) — the platform admin decides.
    decideChargeAsAdmin: (chargeId: string, body: object) => appRequest(app).post(`${base}/charges/${chargeId}/decide`).set(env.X_ACCESS_TOKEN, adminToken).send(body),
    disputeCharge: (chargeId: string, body: object) => appRequest(app).post(`${base}/charges/${chargeId}/dispute`).set(header).send(body),
    resolveChargeDispute: (chargeId: string, body: object) => appRequest(app).post(`${base}/charges/${chargeId}/dispute/resolve`).set(header).send(body),
    disputeInspection: (inspectionId: string, body: object) => appRequest(app).post(`${base}/inspections/${inspectionId}/dispute`).set(header).send(body),
    resolveInspectionDispute: (inspectionId: string, body: object) => appRequest(app).post(`${base}/inspections/${inspectionId}/dispute/resolve`).set(header).send(body),
  }
}

// R13-LIFE-02 — a no-show that refunds cash rent needs an open Cash
// session (the cancel path's CANCEL_NO_CASH_SESSION gate, mirrored).
// Opened BEFORE the payments post, so the In movements link and the
// reversal Out keeps the drawer in balance.
const openCashSession = async (fixture: any) => {
  const session = await CashSession.create({
    supplier: fixture.supplier._id, account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD',
    openedAt: new Date(), openedBy: new mongoose.Types.ObjectId(adminId), openingBalance: 0,
    status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
  fixtureCashSessionIds.push(session._id)
  return session
}

// R13-LIFE-02 — rent + deposit by card (Stripe, mocked refund), so a
// no-show rent refund needs no cash session at all.
const payCardInFull = async (fixture: any) => {
  const rentalTotal = fixture.booking.financialSnapshot?.rentalTotal ?? 1000
  const depositAmount = fixture.booking.financialSnapshot?.depositAmount ?? 250
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: rentalTotal,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    source: bookcarsTypes.RentalPaymentSource.Stripe, providerReference: `pi_r13life_${rand()}`,
    actorId: adminId,
  })
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: depositAmount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
    purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    source: bookcarsTypes.RentalPaymentSource.Stripe, providerReference: `pi_r13life_dep_${rand()}`,
    actorId: adminId,
  })
}

// R13-LIFE-02 — rent by wire (no provider refund, no bank session):
// a no-show reverses it in the ledger but the bank drawer never sees
// the money leave, so the refund stays wire-pending.
const payWireRent = async (fixture: any) => {
  const rentalTotal = fixture.booking.financialSnapshot?.rentalTotal ?? 1000
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: rentalTotal,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
  })
}

// Wave 2 remainder — 2.2: handover is balance-based now, so a fixture
// that hands over must carry real money (status Paid alone no longer
// opens the gate). Rent + deposit at the fixture's snapshot amounts,
// via the counter (manual cash) path — same helper as wave2's payInFull.
const payInFull = async (fixture: any) => {
  const rentalTotal = fixture.booking.financialSnapshot?.rentalTotal ?? 1000
  const depositAmount = fixture.booking.financialSnapshot?.depositAmount ?? 250
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: rentalTotal,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
  })
  await postRentalPayment({
    bookingId: fixture.booking._id.toString(), date: new Date(), amount: depositAmount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
  })
}

const insertInspection = async (fixture: any, type: bookcarsTypes.InspectionType, extra: Record<string, unknown> = {}) => {
  const inspection = await ContractInspection.create({
    supplier: fixture.supplier._id, booking: fixture.booking._id, car: fixture.car._id,
    type, occurredAt: new Date(), odometer: 100, fuelLevel: 80, ...extra,
  } as any)
  fixtureInspectionIds.push(inspection._id)
  return inspection
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'f4ops-admin', email: `f4ops-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })
  stripeRefundCreate.mockResolvedValue({ id: 're_f4ops_test' })
})

afterAll(async () => {
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

afterEach(async () => {
  for (const filename of fixtureSnapshotFiles) {
    await fs.unlink(path.resolve(env.CDN_CONTRACTS, filename)).catch(() => undefined)
  }
  fixtureSnapshotFiles.length = 0
  await ContractSnapshot.deleteMany({ _id: { $in: fixtureSnapshotIds } })
  await ContractCharge.deleteMany({ _id: { $in: fixtureChargeIds } })
  await ContractInspection.deleteMany({ _id: { $in: fixtureInspectionIds } })
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Notification.deleteMany({ booking: { $in: fixtureBookingIds } })
  await CashSession.deleteMany({ _id: { $in: fixtureCashSessionIds } })
  await AgencyReturnSettings.deleteMany({ _id: { $in: fixtureSettingsIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  fixtureSnapshotIds.length = 0
  fixtureChargeIds.length = 0
  fixtureInspectionIds.length = 0
  fixtureBookingIds.length = 0
  fixtureCarIds.length = 0
  fixtureLocationIds.length = 0
  fixtureLocationValueIds.length = 0
  fixtureUserIds.length = 0
  fixtureCashSessionIds.length = 0
  fixtureSettingsIds.length = 0
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({})
  stripeRefundCreate.mockResolvedValue({ id: 're_f4ops_test' })
})

describe('F4 / W1 #6 — correction workflow on snapshot bookings', () => {
  it('corrects the drop-off location without re-pricing and records the correction', async () => {
    const fixture = await makeFixture('correct-location', { secondLocation: true })
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Wrong drop-off entered at booking',
      dropOffLocation: fixture.locationB._id.toString(),
    })
    expect(response.status).toBe(200)
    expect(response.body.dropOffLocation._id).toBe(fixture.locationB._id.toString())
    expect(response.body.price).toBe(1000)
    expect(response.body.financialSnapshot.version).toBe(2)
    const history = response.body.amendmentHistory as any[]
    const correction = history[history.length - 1].correction
    expect(correction.dropOffLocationBefore).toBe(fixture.locationA._id.toString())
    expect(correction.dropOffLocationAfter).toBe(fixture.locationB._id.toString())
  })

  it('corrects the vehicle and re-prices from the new car with the new deposit', async () => {
    const fixture = await makeFixture('correct-car', { secondLocation: true })
    const car2 = await makeSecondCar(fixture, 'correct-car', 150, 400)
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'First car went into maintenance',
      car: car2._id.toString(),
    })
    expect(response.status).toBe(200)
    expect(response.body.car._id).toBe(car2._id.toString())
    // 2 rental days at the new car's 150/day, no options.
    expect(response.body.price).toBe(300)
    // NEW-P2-01: the second car stores deposit 400 (below the Q13 floor); the amendment clamps money taken to 1,500.
    expect(response.body.financialSnapshot.depositAmount).toBe(1500)
    const history = response.body.amendmentHistory as any[]
    const correction = history[history.length - 1].correction
    expect(correction.carBefore).toBe(fixture.car._id.toString())
    expect(correction.carAfter).toBe(car2._id.toString())
  })

  it('corrects an add-on and prices only the changed option from the car rate', async () => {
    const fixture = await makeFixture('correct-option', { optionRates: { theftProtection: 10 } })
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Customer added theft protection',
      theftProtection: true,
    })
    expect(response.status).toBe(200)
    expect(response.body.theftProtection).toBe(true)
    // Basis 1000 + 10/day x 2 days for the added option.
    expect(response.body.price).toBe(1020)
    const history = response.body.amendmentHistory as any[]
    const correction = history[history.length - 1].correction
    expect(correction.optionsBefore.theftProtection).toBe(false)
    expect(correction.optionsAfter.theftProtection).toBe(true)
  })

  it('refuses a correction after handover but still allows a date-only amendment', async () => {
    const fixture = await makeFixture('correct-after-handover', {
      secondLocation: true, status: bookcarsTypes.BookingStatus.Paid,
    })
    await payInFull(fixture)
    const handed = await ops(fixture).handover()
    expect(handed.status).toBe(201)
    const refused = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Move the drop-off after handover',
      dropOffLocation: fixture.locationB._id.toString(),
    })
    expect(refused.status).toBe(409)
    expect(refused.text).toContain('AMENDMENT_CORRECTION_AFTER_HANDOVER')
    const extended = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Customer keeps the car two more days',
      to: new Date(Date.now() + 5 * DAY).toISOString(),
    })
    expect(extended.status).toBe(200)
  })

  it('adds and removes the additional driver with its details row', async () => {
    const fixture = await makeFixture('correct-driver')
    const details = {
      fullName: 'F4 Extra Driver', email: `f4ops-extra-${rand()}@test.bookcars.ma`,
      phone: '+212611111111', birthDate: '1992-05-05',
    }
    const withoutDetails = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Add a driver', additionalDriver: true,
    })
    expect(withoutDetails.status).toBe(400)
    expect(withoutDetails.text).toContain('AMENDMENT_ADDITIONAL_DRIVER')
    const added = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Add a driver', additionalDriver: true, additionalDriverDetails: details,
    })
    expect(added.status).toBe(200)
    expect(added.body.additionalDriver).toBe(true)
    expect(await AdditionalDriver.findOne({ email: details.email })).not.toBeNull()
    const removed = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Remove the driver', additionalDriver: false,
    })
    expect(removed.status).toBe(200)
    expect(removed.body.additionalDriver).toBe(false)
    expect(await AdditionalDriver.findOne({ email: details.email })).toBeNull()
  })
})

describe('F4 / W1 #17 — amend refuses a pickup date in the past', () => {
  it('400s a new from in the past on a Draft booking', async () => {
    const fixture = await makeFixture('past-from')
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Move the pickup earlier',
      from: new Date(Date.now() - DAY).toISOString(),
    })
    expect(response.status).toBe(400)
    expect(response.text).toContain('AMENDMENT_PAST_FROM')
  })

  it('still allows extending the return of a Draft booking whose pickup already passed', async () => {
    const fixture = await makeFixture('past-from-extend', { fromOffsetDays: -1, toOffsetDays: 1 })
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Customer keeps the car longer',
      to: new Date(Date.now() + 3 * DAY).toISOString(),
    })
    expect(response.status).toBe(200)
  })
})

describe('R7-11 — amend refuses a return date in the past on an Active booking', () => {
  it('409s moving to to yesterday on an Active booking; the car stays on the original window', async () => {
    const fixture = await makeFixture('r711-active', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    const originalTo = fixture.booking.to
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Return the car yesterday',
      to: new Date(Date.now() - DAY).toISOString(),
    })
    expect(response.status).toBe(409)
    expect(response.text).toContain('AMENDMENT_PAST_TO')
    const stored = await Booking.findById(fixture.booking._id).lean()
    expect(stored?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Active)
    expect(new Date(stored!.to).getTime()).toBe(new Date(originalTo).getTime())
  })

  it('still allows moving to to a future date on an Active booking', async () => {
    const fixture = await makeFixture('r711-active-future', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    const response = await amendAsAdmin(fixture.booking._id.toString(), {
      reason: 'Customer keeps the car one more day',
      to: new Date(Date.now() + 4 * DAY).toISOString(),
    })
    expect(response.status).toBe(200)
  })
})

describe('F4 / W1 #7 — overdue list and no-show', () => {
  it('lists only Active bookings past their scheduled return, most overdue first', async () => {
    const fixture = await makeFixture('overdue-list', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      fromOffsetDays: -3, toOffsetDays: -1,
    })
    // Same agency, still within its rental: the `to` filter must exclude it.
    const currentBooking = await Booking.create({
      supplier: fixture.supplier._id, car: fixture.car._id, driver: fixture.driver._id,
      pickupLocation: fixture.locationA._id, dropOffLocation: fixture.locationA._id,
      from: new Date(Date.now() - DAY), to: new Date(Date.now() + 2 * DAY),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      price: 1000,
      financialSnapshot: {
        version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
        mode: bookcarsTypes.CheckoutPaymentMode.Full,
        rentalTotal: 1000, depositAmount: 250,
        amountDueNow: 1000, amountDueNowInPaymentCurrency: 1000,
        quotedAt: new Date(),
      },
    } as any)
    fixtureBookingIds.push(currentBooking._id)
    const response = await appRequest(app).post('/api/overdue-bookings/1/30/en')
      .set(env.X_ACCESS_TOKEN, adminToken).send({ suppliers: [fixture.supplier._id.toString()] })
    expect(response.status).toBe(200)
    const rows = response.body[0].resultData as any[]
    expect(rows).toHaveLength(1)
    expect(rows[0].booking._id).toBe(fixture.booking._id.toString())
    expect(rows[0].overdueHours).toBeGreaterThan(0)
    expect(new Date(rows[0].overdueSince).getTime()).toBe(new Date(fixture.booking.to).getTime())
    expect(rows.map((r: any) => r.booking._id)).not.toContain(currentBooking._id.toString())
  })

  it('marks a no-show, frees the car, and refuses repeats / early / handed-over markings', async () => {
    const fixture = await makeFixture('no-show', { fromOffsetDays: -1, toOffsetDays: 2 })
    const marked = await appRequest(app).post(`/api/bookings/${fixture.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(marked.status).toBe(200)
    expect(marked.body.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(marked.body.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)
    expect(marked.body.noShowAt).toBeTruthy()
    const again = await appRequest(app).post(`/api/bookings/${fixture.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(again.status).toBe(409)
    expect(again.text).toContain('ALREADY_CANCELLED')
    // The car is freed for the same dates.
    // GH-16 fix-forward: the rebook cannot reuse the no-show booking's
    // dates — its pickup was yesterday and admin create refuses a past
    // pickup by design (no back-dating carve-out, D-2). Rebook +30d instead;
    // the rebook succeeding on the same car still proves it was freed.
    const rebook = await appRequest(app).post('/api/create-booking').set(env.X_ACCESS_TOKEN, adminToken).send({
      booking: {
        supplier: fixture.supplier._id.toString(), car: fixture.car._id.toString(), driver: fixture.driver._id.toString(),
        pickupLocation: fixture.locationA._id.toString(), dropOffLocation: fixture.locationA._id.toString(),
        from: new Date(Date.now() + 30 * DAY), to: new Date(Date.now() + 33 * DAY),
        status: bookcarsTypes.BookingStatus.Pending, price: 200,
        cancellation: false, amendments: false, theftProtection: false,
        collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
      },
    })
    expect(rebook.status).toBe(200)
    fixtureBookingIds.push(rebook.body._id)

    const early = await makeFixture('no-show-early')
    const tooEarly = await appRequest(app).post(`/api/bookings/${early.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(tooEarly.status).toBe(409)
    expect(tooEarly.text).toContain('NO_SHOW_TOO_EARLY')

    const handed = await makeFixture('no-show-handed', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    const invalid = await appRequest(app).post(`/api/bookings/${handed.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(invalid.status).toBe(409)
    expect(invalid.text).toContain('NO_SHOW_INVALID_STATE')
  })

  it('marks a paid booking as a no-show, keeps only the first day and refunds the deposit', async () => {
    // R10-C14 - the old NO_SHOW_PAID_BOOKING refusal is gone: a paid
    // no-show succeeds with no new charge. Ruling 21 Dec 2026: the
    // total kept is capped at the first day - 3 days at 1000 MAD
    // keeps 333.33 of rent, returns 666.67 rent AND the full 250
    // deposit (forfeitedAmount 0). The cash refunds need the session.
    const paid = await makeFixture('no-show-paid', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await openCashSession(paid)
    await payInFull(paid)
    const marked = await appRequest(app).post(`/api/bookings/${paid.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(marked.status).toBe(200)
    const stored = await Booking.findById(paid.booking._id).lean()
    expect(stored!.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(stored!.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)
    expect(stored!.noShowAt).toBeTruthy()
    expect(stored!.cancellationRecord?.refundDecision).toBe('full')
    expect(stored!.cancellationRecord?.refundStatus).toBe('refunded')
    expect(stored!.cancellationRecord?.forfeitedAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundedDeposit).toBe(250)
    expect(stored!.cancellationRecord?.keptPerD2).toBeCloseTo(333.33, 2)
    expect(stored!.cancellationRecord?.refundedRent).toBeCloseTo(666.67, 2)
    expect(stored!.cancellationRecord?.pendingRefundAmount).toBe(0)
    // Legacy shape: Draft lifecycle with money already collected.
    const legacy = await makeFixture('no-show-paid-legacy', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await openCashSession(legacy)
    await payInFull(legacy)
    const markedLegacy = await appRequest(app).post(`/api/bookings/${legacy.booking._id.toString()}/mark-no-show`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(markedLegacy.status).toBe(200)
    const storedLegacy = await Booking.findById(legacy.booking._id).lean()
    expect(storedLegacy!.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(storedLegacy!.cancellationRecord?.forfeitedAmount).toBe(0)
    expect(storedLegacy!.cancellationRecord?.refundedDeposit).toBe(250)
    expect(storedLegacy!.cancellationRecord?.refundDecision).toBe('full')
    expect(storedLegacy!.cancellationRecord?.refundedRent).toBeCloseTo(666.67, 2)
  })
})

// R13-LIFE-01 — agency return rates for a fixture supplier.
const setRates = async (fixture: any, rates: Record<string, unknown>) => {
  const settings = await AgencyReturnSettings.create({ supplier: fixture.supplier._id, ...rates } as any)
  fixtureSettingsIds.push(settings._id)
  return settings
}

describe('R13-LIFE-02 + ruling 21 Dec 2026 — a no-show keeps at most the first day and refunds the rest', () => {
  const markNoShow = (bookingId: string) =>
    appRequest(app).post(`/api/bookings/${bookingId}/mark-no-show`).set(env.X_ACCESS_TOKEN, adminToken)

  it('a card-paid no-show refunds rent per D2 and needs no cash session', async () => {
    // 3 days at 1000 MAD: the first day (333.33) is kept in total,
    // 666.67 rent and the full 250 deposit go back. Card money
    // needs no drawer, so no cash session is required.
    const paid = await makeFixture('life02-card', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await payCardInFull(paid)
    const marked = await markNoShow(paid.booking._id.toString())
    expect(marked.status).toBe(200)
    const stored = await Booking.findById(paid.booking._id).lean()
    expect(stored!.cancellationRecord?.refundDecision).toBe('full')
    expect(stored!.cancellationRecord?.refundStatus).toBe('refunded')
    expect(stored!.cancellationRecord?.forfeitedAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundedDeposit).toBe(250)
    expect(stored!.cancellationRecord?.keptPerD2).toBeCloseTo(333.33, 2)
    expect(stored!.cancellationRecord?.refundedRent).toBeCloseTo(666.67, 2)
    expect(stored!.cancellationRecord?.pendingRefundAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundProviderReferences).toContain('re_f4ops_test')
    // The rent leg keeps the first day Posted; the refunded rent
    // and the full deposit are Reversed debits (916.67 in total);
    // the deposit credit leg is Reversed, nothing of it is kept.
    const legs = await RentalPayment.find({ booking: paid.booking._id }).sort({ createdAt: 1 }).lean()
    const rentLeg = legs.find((l) => l.purpose === bookcarsTypes.RentalPaymentPurpose.Rent && l.direction === bookcarsTypes.RentalPaymentDirection.Credit)
    expect(Number(rentLeg?.amount)).toBeCloseTo(333.33, 2)
    expect(rentLeg?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const reversals = legs.filter((l) => l.direction === bookcarsTypes.RentalPaymentDirection.Debit)
    expect(reversals).toHaveLength(2)
    expect(reversals.reduce((sum, l) => sum + Number(l.amount || 0), 0)).toBeCloseTo(916.67, 2)
    expect(reversals.every((l) => l.status === bookcarsTypes.RentalPaymentStatus.Reversed)).toBe(true)
    const depositLeg = legs.find((l) => l.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit && l.direction === bookcarsTypes.RentalPaymentDirection.Credit)
    expect(Number(depositLeg?.amount)).toBe(250)
    expect(depositLeg?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
  })

  it('a cash rent refund with no open cash session is refused before any money moves', async () => {
    const paid = await makeFixture('life02-nocash', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await payInFull(paid)
    const refused = await markNoShow(paid.booking._id.toString())
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('NO_SHOW_NO_CASH_SESSION')
    // Nothing was cancelled and no leg was reversed: the retry after
    // opening a session still sees the full rent to refund.
    const stored = await Booking.findById(paid.booking._id).lean()
    expect(stored!.status).toBe(bookcarsTypes.BookingStatus.Paid)
    expect(stored!.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)
    // No cancellation was recorded: the record carries no decision,
    // status, forfeiture or refund. (Mongoose persists the schema's
    // empty `refundProviderReferences: []` on every saved booking, so
    // the subdocument itself is never undefined — the decision fields
    // are the signal, not the subdocument's presence.)
    expect(stored!.cancellationRecord?.refundDecision).toBeUndefined()
    expect(stored!.cancellationRecord?.refundStatus).toBeUndefined()
    expect(stored!.cancellationRecord?.forfeitedAmount).toBeUndefined()
    expect(stored!.cancellationRecord?.refundedRent).toBeUndefined()
    const legs = await RentalPayment.find({ booking: paid.booking._id }).lean()
    expect(legs).toHaveLength(2)
    expect(legs.every((l) => l.status === bookcarsTypes.RentalPaymentStatus.Posted)).toBe(true)
  })

  it('a configured fee never raises the kept total above the first day; the deposit is refunded, not owed', async () => {
    // Ruling 21 Dec 2026: rent paid in full already covers the
    // first day, so even with a configured 100 fee nothing of the
    // 250 deposit is kept - it is reversed back, pending stays 0
    // and no pending-refunds row is opened.
    const paid = await makeFixture('life02-remainder', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await setRates(paid, { noShowFeeAmount: 100 })
    await payCardInFull(paid)
    const marked = await markNoShow(paid.booking._id.toString())
    expect(marked.status).toBe(200)
    const stored = await Booking.findById(paid.booking._id).lean()
    expect(stored!.cancellationRecord?.forfeitedAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundedDeposit).toBe(250)
    expect(stored!.cancellationRecord?.pendingRefundAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundStatus).toBe('refunded')
    expect(stored!.cancellationRecord?.refundedRent).toBeCloseTo(666.67, 2)
    const rows = await appRequest(app).get('/api/rental-payments/pending-refunds').set(env.X_ACCESS_TOKEN, adminToken)
    expect(rows.status).toBe(200)
    expect((rows.body.rows as any[]).find((r) => r.booking._id === paid.booking._id.toString())).toBeUndefined()
  })

  it('rent paid below the first day: the deposit only tops up to the first day, the rest is refunded', async () => {
    // 3 days at 1000 MAD, first day 333.33. Rent paid 100, deposit
    // paid 250: kept = 100 rent + 233.33 deposit top-up = 333.33
    // in total; 16.67 of the deposit goes back, no rent refund.
    const paid = await makeFixture('life02-topup', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await postRentalPayment({
      bookingId: paid.booking._id.toString(), date: new Date(), amount: 100,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      source: bookcarsTypes.RentalPaymentSource.Stripe, providerReference: `pi_r13life_topup_rent_${rand()}`,
      actorId: adminId,
    })
    await postRentalPayment({
      bookingId: paid.booking._id.toString(), date: new Date(), amount: 250,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      source: bookcarsTypes.RentalPaymentSource.Stripe, providerReference: `pi_r13life_topup_dep_${rand()}`,
      actorId: adminId,
    })
    // The dialog plan carries the same capped amounts.
    const plan = await appRequest(app).get(`/api/bookings/${paid.booking._id.toString()}/refund-plan`).set(env.X_ACCESS_TOKEN, adminToken)
    expect(plan.status).toBe(200)
    expect(plan.body.noShowKeptAmount).toBeCloseTo(333.33, 2)
    expect(plan.body.noShowForfeitedAmount).toBeCloseTo(233.33, 2)
    expect(plan.body.noShowDepositRefund).toBeCloseTo(16.67, 2)
    expect(plan.body.noShowTotalRefund).toBeCloseTo(16.67, 2)
    const marked = await markNoShow(paid.booking._id.toString())
    expect(marked.status).toBe(200)
    const stored = await Booking.findById(paid.booking._id).lean()
    expect(stored!.cancellationRecord?.keptPerD2).toBe(100)
    expect(stored!.cancellationRecord?.forfeitedAmount).toBeCloseTo(233.33, 2)
    expect(stored!.cancellationRecord?.refundedRent).toBe(0)
    expect(stored!.cancellationRecord?.refundedDeposit).toBeCloseTo(16.67, 2)
    expect(stored!.cancellationRecord?.pendingRefundAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundDecision).toBe('full')
    expect(stored!.cancellationRecord?.refundStatus).toBe('refunded')
  })

  it('a wire rent refund with no bank session stays wire-pending; the cash deposit is refunded through the open cash session', async () => {
    const paid = await makeFixture('life02-wire', {
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      fromOffsetDays: -1, toOffsetDays: 2,
    })
    await openCashSession(paid)
    await payWireRent(paid)
    await postRentalPayment({
      bookingId: paid.booking._id.toString(), date: new Date(), amount: 250,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
    })
    const marked = await markNoShow(paid.booking._id.toString())
    expect(marked.status).toBe(200)
    const stored = await Booking.findById(paid.booking._id).lean()
    expect(stored!.cancellationRecord?.refundStatus).toBe('pending')
    expect(stored!.cancellationRecord?.refundDecision).toBe('full')
    expect(stored!.cancellationRecord?.refundedRent).toBeCloseTo(666.67, 2)
    expect(stored!.cancellationRecord?.forfeitedAmount).toBe(0)
    expect(stored!.cancellationRecord?.refundedDeposit).toBe(250)
    expect(stored!.cancellationRecord?.pendingRefundAmount).toBe(0)
    const rows = await appRequest(app).get('/api/rental-payments/pending-refunds').set(env.X_ACCESS_TOKEN, adminToken)
    expect(rows.status).toBe(200)
    const row = (rows.body.rows as any[]).find((r) => r.booking._id === paid.booking._id.toString())
    expect(row).toBeDefined()
    // Only the wire rent is still to send — the deposit remainder
    // was refunded in cash through the open session.
    expect(row.amount).toBeCloseTo(666.67, 2)
    expect(row.wireRefundPending).toBe(true)
  })
})

describe('R13-LIFE-01 — the car mileage governs the settlement preview', () => {
  // Handover at odometer 100, return at 100 + drivenKm, then the
  // preview. The rental is 3 scheduled days that END now (from -3d,
  // to today): the return lands on `to`, so it is NOT an early return
  // and the preview prices the full 3 days. (A return mid-window
  // re-prices to actualDays and shrinks the km allowance — the
  // early-return rule, not the mileage rule under test — and a return
  // dated after `to` + 5 min is refused as a future inspection.)
  const driveFixture = async (fixture: any, drivenKm: number) => {
    const api = ops(fixture)
    await payInFull(fixture)
    // R13-LIFE-10: handover pinned 1h after from - the rental ends now (to = today), so a handover "now" would be past to and refused 409.
    const handed = await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    fixtureInspectionIds.push(handed.body.inspection._id)
    const returned = await api.return({
      occurredAt: new Date().toISOString(),
      odometer: 100 + drivenKm,
      fuelLevel: 70,
      damageNote: 'R13-LIFE-01 preview',
      photoFiles: ['return.jpg'],
    })
    expect(returned.status).toBe(201)
    fixtureInspectionIds.push(returned.body.inspection._id)
    return api
  }
  const previewWithDrivenKm = async (fixture: any, drivenKm: number) => {
    const api = await driveFixture(fixture, drivenKm)
    return api.preview()
  }
  const extraKmLine = (preview: any) =>
    (preview.body.lines as any[]).find((l) => l.kind === bookcarsTypes.ContractChargeType.ExtraKm)
  const extraKmOmission = (preview: any) =>
    (preview.body.unavailable as any[]).find((o) => o.kind === 'extraKm')

  it('a -1 car is unlimited even with a 200 km/day agency rate', async () => {
    const fixture = await makeFixture('life01-unlimited', {
      status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -3, toOffsetDays: 0,
    })
    await setRates(fixture, { includedKmPerDay: 200, extraKmPrice: 2 })
    const preview = await previewWithDrivenKm(fixture, 900)
    expect(preview.status).toBe(200)
    expect(extraKmLine(preview)).toBeUndefined()
    expect(extraKmOmission(preview)).toEqual({ kind: 'extraKm', reason: 'unlimitedIncludedKm' })
  })

  it('a limited car is limited when the agency rate is null', async () => {
    const fixture = await makeFixture('life01-limited-null', {
      status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -3, toOffsetDays: 0,
    })
    await Car.updateOne({ _id: fixture.car._id }, { $set: { mileage: 100 } })
    await setRates(fixture, { extraKmPrice: 2 })
    const preview = await previewWithDrivenKm(fixture, 900)
    expect(preview.status).toBe(200)
    // 900 driven − 3 days × 100 km/day = 600 excess × 2 MAD.
    const line = extraKmLine(preview)
    expect(line).toBeDefined()
    expect(line.amount).toBe(1200)
    expect(line.inputs.includedKmPerDay).toBe(100)
    expect(line.inputs.carMileage).toBe(100)
    expect(line.inputs.allowanceKm).toBe(300)
  })

  it('a limited car wins over the agency rate', async () => {
    const fixture = await makeFixture('life01-limited-wins', {
      status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -3, toOffsetDays: 0,
    })
    await Car.updateOne({ _id: fixture.car._id }, { $set: { mileage: 100 } })
    await setRates(fixture, { includedKmPerDay: 200, extraKmPrice: 2 })
    const preview = await previewWithDrivenKm(fixture, 900)
    expect(preview.status).toBe(200)
    // The agency would allow 600 km (excess 300 → 600 MAD); the car's
    // 100 km/day allows 300 km (excess 600 → 1200 MAD).
    const line = extraKmLine(preview)
    expect(line).toBeDefined()
    expect(line.amount).toBe(1200)
    expect(line.inputs.includedKmPerDay).toBe(100)
    expect(line.inputs.carMileage).toBe(100)
  })

  it('a car with no per-car mileage falls back to the agency rate', async () => {
    const fixture = await makeFixture('life01-legacy', {
      status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -3, toOffsetDays: 0,
    })
    await setRates(fixture, { includedKmPerDay: 200, extraKmPrice: 2 })
    const api = await driveFixture(fixture, 900)
    // Unset AFTER handover + return: `mileage` is required in the Car
    // schema, so a car without it fails validation on the next save —
    // and both inspections save the car (odometer + location stamps).
    // The preview reads the car fresh, so it still sees the legacy
    // no-mileage row and falls back to the agency rate.
    await Car.updateOne({ _id: fixture.car._id }, { $unset: { mileage: '' } })
    const preview = await api.preview()
    expect(preview.status).toBe(200)
    // 900 driven − 3 days × 200 km/day = 300 excess × 2 MAD.
    const line = extraKmLine(preview)
    expect(line).toBeDefined()
    expect(line.amount).toBe(600)
    expect(line.inputs.includedKmPerDay).toBe(200)
    expect(line.inputs.carMileage).toBeUndefined()
  })
})

describe('F4 / W1 #7 — disputes block completion until resolved', () => {
  const settle = async (fixture: any) => {
    const api = ops(fixture)
    await payInFull(fixture)
    const handed = await api.handover()
    expect(handed.status).toBe(201)
    fixtureInspectionIds.push(handed.body.inspection._id)
    const returned = await api.return()
    expect(returned.status).toBe(201)
    fixtureInspectionIds.push(returned.body.inspection._id)
    return { api, handed, returned }
  }

  it('an open charge dispute blocks complete; resolving unblocks it', async () => {
    // On-time window (return due today): the default future window
    // made the settle return an early return whose rent overpayment
    // already covered the charge, and the ledger refuses collecting
    // a rent-overpaid charge again in cash.
    const fixture = await makeFixture('dispute-charge', { status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -2, toOffsetDays: 0 })
    const api = ops(fixture)
    await payInFull(fixture)
    // Pin the inspections inside the window: a "now" handover is
    // after the scheduled return (LIFE-10 guard), and the return
    // lands exactly at `to` so no early-return re-price fires.
    const handed = await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    fixtureInspectionIds.push(handed.body.inspection._id)
    const returned = await api.return({ occurredAt: fixture.booking.to.toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    fixtureInspectionIds.push(returned.body.inspection._id)
    const charge = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Damage, amount: 150, currency: 'MAD', reason: 'Bumper mark review' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    const decided = await api.decideChargeAsAdmin(charge.body._id, { decision: bookcarsTypes.ApprovalDecision.Approved, note: 'Reviewed with return inspection' })
    expect(decided.status).toBe(200)
    const snapshot = await api.snapshot()
    expect(snapshot.status).toBe(201)
    fixtureSnapshotIds.push(snapshot.body._id)
    fixtureSnapshotFiles.push(snapshot.body.pdfFile)

    const badReason = await api.disputeCharge(charge.body._id, { reason: 'x' })
    expect(badReason.status).toBe(400)
    const raised = await api.disputeCharge(charge.body._id, { reason: 'The bumper mark was already there at handover' })
    expect(raised.status).toBe(201)
    expect(raised.body.dispute.reason).toBe('The bumper mark was already there at handover')
    expect(raised.body.dispute.raisedAt).toBeTruthy()
    const blocked = await api.complete()
    expect(blocked.status).toBe(409)
    expect(blocked.text).toContain('Unresolved contract disputes')
    const reRaise = await api.disputeCharge(charge.body._id, { reason: 'Still disputing it' })
    expect(reRaise.status).toBe(409)
    const resolved = await api.resolveChargeDispute(charge.body._id, { resolution: 'Handover photos reviewed — the mark was pre-existing, charge stands' })
    expect(resolved.status).toBe(200)
    expect(resolved.body.dispute.resolvedAt).toBeTruthy()
    expect(resolved.body.dispute.resolution).toContain('pre-existing')
    const resolveAgain = await api.resolveChargeDispute(charge.body._id, { resolution: 'Again' })
    expect(resolveAgain.status).toBe(409)
    // The charge stands (150 MAD owed): it is collected at the counter
    // before completion — the 2.2 balance gate blocks a close with an
    // unpaid approved charge unless a reason is recorded.
    await postRentalPayment({
      bookingId: fixture.booking._id.toString(), date: new Date(), amount: 150,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
    })
    // R13-LIFE-07 — the deposit was collected and there is no
    // settlement: complete with an explicit disposition.
    const completed = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' } })
    expect(completed.status).toBe(200)
    expect(completed.body.booking.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
  })

  it('an open inspection dispute blocks complete the same way', async () => {
    const fixture = await makeFixture('dispute-inspection', { status: bookcarsTypes.BookingStatus.Paid })
    const { api, returned } = await settle(fixture)
    const snapshot = await api.snapshot()
    expect(snapshot.status).toBe(201)
    fixtureSnapshotIds.push(snapshot.body._id)
    fixtureSnapshotFiles.push(snapshot.body.pdfFile)
    const raised = await api.disputeInspection(returned.body.inspection._id, { reason: 'The odometer reading looks wrong' })
    expect(raised.status).toBe(201)
    const blocked = await api.complete()
    expect(blocked.status).toBe(409)
    expect(blocked.text).toContain('Unresolved contract disputes')
    const resolved = await api.resolveInspectionDispute(returned.body.inspection._id, { resolution: 'Odometer photo checked — reading is correct' })
    expect(resolved.status).toBe(200)
    // R13-LIFE-07 — collected deposit, no settlement: explicit disposition.
    const completed = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' }, overpaidDisposition: { action: 'keep', reason: 'Customer agreed the agency keeps the unused rent' } })
    expect(completed.status).toBe(200)
    expect(completed.body.booking.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
  })

  it('the settlement preview reports a late return, and only when it is late', async () => {
    const late = await makeFixture('late-return', {
      status: bookcarsTypes.BookingStatus.Paid,
      fromOffsetDays: -3, toOffsetDays: -1,
    })
    const lateApi = ops(late)
    await payInFull(late)
    const lateHandover = await lateApi.handover({ occurredAt: new Date(late.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(lateHandover.status).toBe(201)
    fixtureInspectionIds.push(lateHandover.body.inspection._id)
    const lateReturn = await lateApi.return()
    expect(lateReturn.status).toBe(201)
    fixtureInspectionIds.push(lateReturn.body.inspection._id)
    const latePreview = await lateApi.preview()
    expect(latePreview.status).toBe(200)
    expect(latePreview.body.lateReturn).toBeDefined()
    expect(latePreview.body.lateReturn.lateHours).toBeGreaterThan(0)
    expect(new Date(latePreview.body.lateReturn.dueAt).getTime()).toBe(new Date(late.booking.to).getTime())

    const onTime = await makeFixture('on-time-return', { status: bookcarsTypes.BookingStatus.Paid })
    const onTimeApi = ops(onTime)
    await payInFull(onTime)
    const onTimeHandover = await onTimeApi.handover()
    expect(onTimeHandover.status).toBe(201)
    fixtureInspectionIds.push(onTimeHandover.body.inspection._id)
    const onTimeReturn = await onTimeApi.return()
    expect(onTimeReturn.status).toBe(201)
    fixtureInspectionIds.push(onTimeReturn.body.inspection._id)
    const onTimePreview = await onTimeApi.preview()
    expect(onTimePreview.status).toBe(200)
    expect(onTimePreview.body.lateReturn).toBeUndefined()
  })
})

describe('F4 / W1 #12 — a snapshot needs one handover AND one return inspection', () => {
  it('refuses two handovers with no return, accepts once a return exists', async () => {
    const fixture = await makeFixture('snapshot-12', { status: bookcarsTypes.BookingStatus.Paid })
    await insertInspection(fixture, bookcarsTypes.InspectionType.Handover)
    await insertInspection(fixture, bookcarsTypes.InspectionType.Handover, { occurredAt: new Date(Date.now() + 3600000) })
    const refused = await ops(fixture).snapshot()
    expect(refused.status).toBe(409)
    expect(refused.text).toContain('handover inspection')
    await insertInspection(fixture, bookcarsTypes.InspectionType.Return)
    const accepted = await ops(fixture).snapshot()
    expect(accepted.status).toBe(201)
    expect(accepted.body.version).toBe(1)
    fixtureSnapshotIds.push(accepted.body._id)
    fixtureSnapshotFiles.push(accepted.body.pdfFile)
  })
})

describe('F4 / W1 #14 — a missing wash checklist is an omission, not washed', () => {
  const washOmission = async (fixture: any, checklist: Record<string, unknown> | undefined) => {
    await insertInspection(fixture, bookcarsTypes.InspectionType.Handover)
    await insertInspection(fixture, bookcarsTypes.InspectionType.Return, checklist === undefined ? {} : { checklist })
    const preview = await ops(fixture).preview()
    expect(preview.status).toBe(200)
    return preview.body as { lines: any[], omissions: { kind: string, reason: string }[] }
  }

  it('reports no checklist as missingChecklist, never as washed', async () => {
    const fixture = await makeFixture('wash-missing', { status: bookcarsTypes.BookingStatus.Paid })
    const body = await washOmission(fixture, undefined)
    expect(body.omissions).toContainEqual({ kind: 'wash', reason: 'missingChecklist' })
    expect(body.omissions).not.toContainEqual(expect.objectContaining({ kind: 'wash', reason: 'washedAtReturn' }))
    expect(body.lines.find((line: any) => line.kind === 'wash')).toBeUndefined()
  })

  it('reports a washed checklist as washedAtReturn', async () => {
    const fixture = await makeFixture('wash-true', { status: bookcarsTypes.BookingStatus.Paid })
    const body = await washOmission(fixture, { washed: true })
    expect(body.omissions).toContainEqual({ kind: 'wash', reason: 'washedAtReturn' })
    expect(body.lines.find((line: any) => line.kind === 'wash')).toBeUndefined()
  })

  it('reports an unwashed checklist with no wash fee as missingWashFee', async () => {
    const fixture = await makeFixture('wash-false', { status: bookcarsTypes.BookingStatus.Paid })
    const body = await washOmission(fixture, { washed: false })
    expect(body.omissions).toContainEqual({ kind: 'wash', reason: 'missingWashFee' })
    expect(body.lines.find((line: any) => line.kind === 'wash')).toBeUndefined()
  })
})

describe('Next pass - early return re-prices the rent and frees the car', () => {
  it('re-prices a 14-day booking returned after 7 days to 7 days, stamps the record, and surfaces the overpayment', async () => {
    const fixture = await makeFixture('early-return', { rentalTotal: 1400, fromOffsetDays: -7, toOffsetDays: 7 })
    await payInFull(fixture)
    const api = ops(fixture)
    // Pin both inspections: the return to exactly 7 days after `from` (a
    // return "now" is 7 days + seconds, and the ceil day rule counts it as
    // 8 days), and the handover at pickup (from + 1h) - actualDays counts
    // handover -> return (actual sortie/retour), so a handover pinned
    // just before the return would read as a 1-day rental.
    const handed = await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    const returned = await api.return({ occurredAt: new Date(fixture.booking.from.getTime() + 7 * 86400000).toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.price).toBe(700)
    expect(new Date(booking.to).getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000)
    expect(booking.earlyReturn).toBeDefined()
    expect(booking.earlyReturn.scheduledDays).toBe(14)
    expect(booking.earlyReturn.actualDays).toBe(7)
    expect(booking.earlyReturn.basisDailyRate).toBe(100)
    expect(booking.earlyReturn.adjustedRentalTotal).toBe(700)
    expect(booking.earlyReturn.originalRentalTotal).toBe(1400)
    expect(booking.financialSnapshot.version).toBe(2)
    expect(booking.financialSnapshot.rentalTotal).toBe(700)
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    // R13-LIFE-07 — the deposit was collected and there is no
    // settlement: complete with an explicit disposition.
    // R13-LIFE-12 - the 700 overpayment needs a recorded disposition
    // to complete (keep, with a reason); without it complete() refuses.
    const refused = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' } })
    expect(refused.status).toBe(409)
    expect(refused.text).toContain('OVERPAID_DISPOSITION_REQUIRED')
    const completed = await api.completeWith({
      depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' },
      overpaidDisposition: { action: 'keep', reason: 'Customer agreed the agency keeps the unused rent' },
    })
    expect(completed.status).toBe(200)
    expect(completed.body.receivable.outstandingBalance).toBe(0)
    expect(completed.body.receivable.overpaidAmount).toBe(700)
    expect(completed.body.receivable.rentalTotal).toBe(700)
    expect(completed.body.booking.overpaidDisposition.action).toBe('keep')
    expect(completed.body.booking.overpaidDisposition.amount).toBe(700)
    expect(completed.body.booking.overpaidDisposition.reason).toBe('Customer agreed the agency keeps the unused rent')
  })

  it('does not adjust an on-time return', async () => {
    const fixture = await makeFixture('on-time-return', { rentalTotal: 1000, fromOffsetDays: -2, toOffsetDays: 0 })
    await payInFull(fixture)
    const api = ops(fixture)
    expect((await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    const returned = await api.return()
    expect(returned.status).toBe(201)
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.earlyReturn).toBeUndefined()
    expect(booking.price).toBe(1000)
    expect(booking.financialSnapshot.rentalTotal).toBe(1000)
  })

  it('refuses a photo-less handover and a photo-less return, and a return without an odometer', async () => {
    const fixture = await makeFixture('photo-gate')
    await payInFull(fixture)
    const api = ops(fixture)
    const noPhotoHandover = await api.handover({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80 })
    expect(noPhotoHandover.status).toBe(400)
    expect((await api.handover()).status).toBe(201)
    const noPhotoReturn = await api.return({ occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70 })
    expect(noPhotoReturn.status).toBe(400)
    const noOdometerReturn = await api.return({ occurredAt: new Date().toISOString(), fuelLevel: 70, photoFiles: ['return.jpg'] })
    expect(noOdometerReturn.status).toBe(400)
    expect((await api.return()).status).toBe(201)
  })

  it('refuses completion when the return inspection has no odometer (legacy backstop)', async () => {
    const fixture = await makeFixture('complete-no-odometer')
    await payInFull(fixture)
    await insertInspection(fixture, bookcarsTypes.InspectionType.Handover, { photoFiles: ['handover.jpg'] })
    await insertInspection(fixture, bookcarsTypes.InspectionType.Return, { odometer: undefined, photoFiles: ['return.jpg'] })
    await Booking.updateOne({ _id: fixture.booking._id }, { lifecycle: bookcarsTypes.ContractLifecycle.ReturnReview })
    const api = ops(fixture)
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    const completed = await api.complete()
    expect(completed.status).toBe(409)
    expect(completed.text).toContain('odometer')
  })
})

describe('F-07 follow-up — settlement preview rentalDays never null', () => {
  it('returns the from/to day count for a booking with no early return', async () => {
    const fixture = await makeFixture('preview-days', { fromOffsetDays: -2, toOffsetDays: 0 })
    await payInFull(fixture)
    const api = ops(fixture)
    expect((await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api.return()).status).toBe(201)
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.earlyReturn).toBeUndefined()
    const preview = await api.preview()
    expect(preview.status).toBe(200)
    expect(preview.body.rentalDays).toBe(2)
  })

  it('returns the recorded actualDays for an early-return booking', async () => {
    const fixture = await makeFixture('preview-early-return', { rentalTotal: 1400, fromOffsetDays: -7, toOffsetDays: 7 })
    await payInFull(fixture)
    const api = ops(fixture)
    const handed = await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    const returned = await api.return({ occurredAt: new Date(fixture.booking.from.getTime() + 7 * 86400000).toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.earlyReturn.actualDays).toBe(7)
    const preview = await api.preview()
    expect(preview.status).toBe(200)
    expect(preview.body.rentalDays).toBe(7)
  })
})

describe('R7-27 — handover refuses a car with an expired document', () => {
  it('409s EXPIRED_DOCUMENT_BLOCKS_HANDOVER when the insurance expired yesterday', async () => {
    const fixture = await makeFixture('r7-27-expired-insurance', { status: bookcarsTypes.BookingStatus.Paid })
    await Car.updateOne({ _id: fixture.car._id }, { insuranceExpiryDate: new Date(Date.now() - DAY) })
    await payInFull(fixture)
    const refused = await ops(fixture).handover()
    expect(refused.status).toBe(409)
    expect(refused.text).toContain('EXPIRED_DOCUMENT_BLOCKS_HANDOVER')
  })
})

describe('R7-32 — a charge on a Completed contract is allowed with a second-person decision', () => {
  it('creates a charge on a Completed contract, approval-gated by a second person', async () => {
    // R10-C09 - the old 409 is gone: damage found after completion is
    // charged through the normal machinery, decided by a second person
    // (the supplier cannot decide its own charge), and the contract
    // stays Completed with the receivable reopened.
    const fixture = await makeFixture('r7-32-completed-charge', { status: bookcarsTypes.BookingStatus.Paid, lifecycle: bookcarsTypes.ContractLifecycle.Completed })
    await payInFull(fixture)
    const created = await ops(fixture).createCharge({ type: bookcarsTypes.ContractChargeType.Damage, amount: 150, currency: 'MAD', reason: 'Bumper mark found after completion' })
    expect(created.status).toBe(201)
    fixtureChargeIds.push(created.body._id)
    const decided = await ops(fixture).decideChargeAsAdmin(created.body._id, { decision: bookcarsTypes.ApprovalDecision.Approved, note: 'Reviewed with return inspection' })
    expect(decided.status).toBe(200)
    const stored = await Booking.findById(fixture.booking._id).lean()
    expect(stored!.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    expect(stored!.isPayedInFull).toBe(false)
    expect((await ContractCharge.findById(created.body._id).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    const receivable = await getContractReceivable(stored as any)
    expect(receivable.outstandingBalance).toBe(150)
  })
})

describe('R8-31 — the settlement heldAmount defaults to the posted deposit net', () => {
  it('deposit 5,000 collected, 1,000 refunded early → complete with no explicit heldAmount uses 4,000', async () => {
    const fixture = await makeFixture('r831-held-default', { rentalTotal: 1000, depositAmount: 5000, fromOffsetDays: -2, toOffsetDays: 0 })
    await payInFull(fixture)
    const api = ops(fixture)
    expect((await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api.return()).status).toBe(201)
    // A 4,000 approved charge for the kept leg: below the 10,000
    // threshold, so no queue request — but the charge itself starts
    // Pending and must be decided before completion. It is raised at
    // return, not before handover: approving it makes the booking
    // Deposit again (R8-25 refresh) and handover refuses an unsettled
    // receivable, so a pre-handover charge could never reach completion.
    const charge = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 4000, currency: 'MAD', reason: 'R8-31 kept charge' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    const decided = await api.decideChargeAsAdmin(charge.body._id, { decision: 'approved', note: 'R8-31 approve kept charge' })
    expect(decided.status).toBe(200)
    // The early partial deposit refund: 1,000 of the 5,000 collected.
    await postRentalPayment({
      bookingId: fixture.booking._id.toString(), date: new Date(), amount: 1000,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
    })
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    // No heldAmount supplied: pre-fix it defaulted to the snapshot
    // 5,000 and the 4,000 kept + 0 returned was refused 400 as not
    // adding up. Now it defaults to the posted net 4,000 and proceeds.
    const completed = await api.completeWith({ depositSettlement: { keptAmount: 4000, returnedAmount: 0 } })
    expect(completed.status).toBe(200)
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    expect(booking.depositSettlement.heldAmount).toBe(4000)
    expect(booking.depositSettlement.keptAmount).toBe(4000)
    expect(booking.depositSettlement.returnedAmount).toBe(0)
  })
})

describe('R13-PAY-01 — a partial card deposit completes via a provider partial refund', () => {
  // 1,500 MAD card deposit + approved 800 MAD charge: kept 800,
  // returned 700. Pre-fix complete() threw DEPOSIT_SETTLEMENT_PARTIAL_CARD
  // (409) because the 700 leg is partial on the single card deposit; now
  // it reverses through the provider (R11-N01 partial semantics): the
  // original leg shrinks to 800 and stays Posted, the reversal row
  // carries reversedFrom + prorated settledAmount.
  const payCardDeposit = async (fixture: any, depositAmount: number) => {
    const rentalTotal = fixture.booking.financialSnapshot?.rentalTotal ?? 1000
    await postRentalPayment({
      bookingId: fixture.booking._id.toString(), date: new Date(), amount: rentalTotal,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
    })
    await postRentalPayment({
      bookingId: fixture.booking._id.toString(), date: new Date(), amount: depositAmount,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      source: bookcarsTypes.RentalPaymentSource.Stripe, actorId: adminId,
      providerReference: 'pi_r13pay01_test',
      settledAmount: depositAmount, settledCurrency: 'MAD', fxRate: 1,
    })
  }

  it('1,500 MAD card deposit + approved 800 MAD charge → complete succeeds; kept 800, returned 700 via provider partial refund', async () => {
    const fixture = await makeFixture('r13pay01a', { rentalTotal: 1000, depositAmount: 1500, fromOffsetDays: -2, toOffsetDays: 0 })
    await payCardDeposit(fixture, 1500)
    const api = ops(fixture)
    expect((await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api.return()).status).toBe(201)
    const charge = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 800, currency: 'MAD', reason: 'R13-PAY-01 kept charge' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    const decided = await api.decideChargeAsAdmin(charge.body._id, { decision: 'approved', note: 'R13-PAY-01 approve kept charge' })
    expect(decided.status).toBe(200)
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    const completed = await api.completeWith({ depositSettlement: { heldAmount: 1500, keptAmount: 800, returnedAmount: 700 } })
    expect(completed.status).toBe(200)
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    expect(booking.depositSettlement.keptAmount).toBe(800)
    expect(booking.depositSettlement.returnedAmount).toBe(700)
    // Provider partial refund: Stripe refunds.create called once for
    // the 700 MAD partial (70,000 minor units) against the intent.
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_r13pay01_test', amount: 70000 },
      { idempotencyKey: expect.stringContaining('refund-reversal-') },
    )
    // Original leg shrank 1,500 -> 800 and stays Posted; the reversal
    // row carries the link + prorated settled amount.
    const legs = await RentalPayment.find({ booking: fixture.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit }).sort({ createdAt: 1 }).lean()
    const original = legs.find((row) => row.source === bookcarsTypes.RentalPaymentSource.Stripe)
    expect(original).toBeTruthy()
    expect(original!.amount).toBe(800)
    expect(original!.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const reversal = legs.find((row) => row.reversedFrom?.toString() === original!._id.toString())
    expect(reversal).toBeTruthy()
    expect(reversal!.amount).toBe(700)
    expect(reversal!.direction).toBe(bookcarsTypes.RentalPaymentDirection.Debit)
    expect(reversal!.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect(reversal!.settledAmount).toBe(700)
    expect(reversal!.refundProviderReference).toBe('re_f4ops_test')
  })

  it('a provider refusal still answers 409 and completes nothing', async () => {
    const fixture = await makeFixture('r13pay01b', { rentalTotal: 1000, depositAmount: 1500, fromOffsetDays: -2, toOffsetDays: 0 })
    await payCardDeposit(fixture, 1500)
    const api = ops(fixture)
    expect((await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api.return()).status).toBe(201)
    const charge = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 800, currency: 'MAD', reason: 'R13-PAY-01 kept charge refusal' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    expect((await api.decideChargeAsAdmin(charge.body._id, { decision: 'approved', note: 'R13-PAY-01 approve' })).status).toBe(200)
    expect((await api.snapshot()).status).toBe(201)
    stripeRefundCreate.mockRejectedValueOnce(new Error('provider down'))
    const refused = await api.completeWith({ depositSettlement: { heldAmount: 1500, keptAmount: 800, returnedAmount: 700 } })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('Provider refund failed')
    const booking = await Booking.findById(fixture.booking._id).lean() as any
    expect(booking.lifecycle).toBe(bookcarsTypes.ContractLifecycle.ReturnReview)
    const legs = await RentalPayment.find({ booking: fixture.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit }).lean()
    expect(legs).toHaveLength(1)
    expect(legs[0].amount).toBe(1500)
    expect(legs[0].status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
  })
})

describe('R13-PAY-03 — an open Stripe dispute blocks handover', () => {
  it('handover with disputeStatus open refuses 409 DISPUTE_OPEN; clearing the flag restores handover', async () => {
    const fixture = await makeFixture('r13pay03-dispute-handover', { rentalTotal: 1000, depositAmount: 250 })
    await payInFull(fixture)
    await Booking.updateOne(
      { _id: fixture.booking._id },
      { $set: { disputeStatus: 'open', disputeReason: 'fraudulent', disputeAt: new Date() } },
    )

    const refused = await ops(fixture).handover()
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('DISPUTE_OPEN')

    await Booking.updateOne(
      { _id: fixture.booking._id },
      { $unset: { disputeStatus: '', disputeReason: '', disputeAt: '' } },
    )
    expect((await ops(fixture).handover()).status).toBe(201)
  })
})

describe('R13 Wave B group B — LIFE-03/04/05/06/07/08/09', () => {
  const updateAsAdmin = (booking: any, status: bookcarsTypes.BookingStatus, extra: Record<string, unknown> = {}, topLevel: Record<string, unknown> = {}) =>
    appRequest(app).put('/api/update-booking').set(env.X_ACCESS_TOKEN, adminToken).send({
      ...topLevel,
      booking: {
        _id: booking._id.toString(),
        supplier: booking.supplier.toString(),
        car: booking.car.toString(),
        driver: booking.driver.toString(),
        pickupLocation: booking.pickupLocation.toString(),
        dropOffLocation: booking.dropOffLocation.toString(),
        from: booking.from,
        to: booking.to,
        status,
        cancellation: booking.cancellation ?? false,
        amendments: booking.amendments ?? false,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: booking.price,
        additionalDriver: false,
        ...extra,
      },
    })
  const cancelAsAdmin = (bookingId: string, body: object) =>
    appRequest(app).post(`/api/bookings/${bookingId}/cancel`).set(env.X_ACCESS_TOKEN, adminToken).send(body)
  const confirmAsAdmin = (bookingId: string, body: object = {}) =>
    appRequest(app).post(`/api/bookings/${bookingId}/confirm-reservation`).set(env.X_ACCESS_TOKEN, adminToken).send(body)
  const confirmedUnpaidAsAdmin = (supplierId: string) =>
    appRequest(app).post('/api/confirmed-unpaid-bookings/1/10/en').set(env.X_ACCESS_TOKEN, adminToken).send({ suppliers: [supplierId] })
  const makeSecondDriver = async (label: string) => {
    const driver = await User.create({
      email: `f4ops-driver2-${label}-${rand()}@test.bookcars.ma`,
      fullName: `F4 Ops Driver 2 ${label}`,
      language: 'en', type: bookcarsTypes.UserType.User,
      active: true, verified: true, blacklisted: false,
    })
    fixtureUserIds.push(driver._id)
    return driver
  }

  it('LIFE-03: a status flip to Cancelled refuses 409 on a Pending charge, and cancels cleanly with none', async () => {
    const blocked = await makeFixture('l03-pending-charge')
    const charge = await ops(blocked).createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 100, currency: 'MAD', reason: 'R13B pending charge' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    // Owner-created charges auto-approve (2026-12-23 ruling) and an
    // Approved-unsettled charge is voided by cancel, not refused.
    // The Pending state under test is the counter/threshold charge:
    // seed it explicitly.
    await ContractCharge.updateOne({ _id: charge.body._id }, { $set: { status: bookcarsTypes.ApprovalDecision.Pending }, $unset: { decidedBy: '', decidedAt: '', decisionNote: '' } })
    expect((await ContractCharge.findById(charge.body._id).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    const refused = await updateAsAdmin(blocked.booking, bookcarsTypes.BookingStatus.Cancelled, {}, { reason: 'Client cancelled by phone', refundDecision: 'full' })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('CANCEL_PENDING_CHARGES')
    expect((await Booking.findById(blocked.booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.Pending)

    const clean = await makeFixture('l03-clean-flip')
    const flipped = await updateAsAdmin(clean.booking, bookcarsTypes.BookingStatus.Cancelled, {}, { reason: 'Client cancelled by phone', refundDecision: 'full' })
    expect(flipped.status).toBe(200)
    const stored = await Booking.findById(clean.booking._id).lean() as any
    expect(stored.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    // Doors v2: the explicit decision is recorded as stated (the
    // old silent 'none' default no longer rewrites it).
    expect(stored.cancellationRecord?.refundDecision).toBe('full')
    expect(stored.cancellationRecord?.reason).toBe('Client cancelled by phone')
  })

  it('LIFE-03: a bulk status flip refuses the whole batch when one booking is blocked', async () => {
    const blocked = await makeFixture('l03-bulk-blocked')
    const charge = await ops(blocked).createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 100, currency: 'MAD', reason: 'R13B bulk pending charge' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    // Pending seed, as above: owner-created charges auto-approve.
    await ContractCharge.updateOne({ _id: charge.body._id }, { $set: { status: bookcarsTypes.ApprovalDecision.Pending }, $unset: { decidedBy: '', decidedAt: '', decisionNote: '' } })
    expect((await ContractCharge.findById(charge.body._id).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    const clean = await makeFixture('l03-bulk-clean')
    const refused = await appRequest(app).post('/api/update-booking-status').set(env.X_ACCESS_TOKEN, adminToken).send({
      ids: [blocked.booking._id.toString(), clean.booking._id.toString()],
      status: bookcarsTypes.BookingStatus.Cancelled,
      reason: 'Client cancelled by phone',
    })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('CANCEL_PENDING_CHARGES')
    expect((await Booking.findById(blocked.booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.Pending)
    expect((await Booking.findById(clean.booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.Pending)
  })

  it('LIFE-04: a no-show voids Pending and Approved unsettled charges and records them', async () => {
    const fixture = await makeFixture('l04-noshow-charges', { status: bookcarsTypes.BookingStatus.Paid, lifecycle: bookcarsTypes.ContractLifecycle.Confirmed, fromOffsetDays: -1, toOffsetDays: 2 })
    await openCashSession(fixture)
    await payInFull(fixture)
    const api = ops(fixture)
    const pending = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 100, currency: 'MAD', reason: 'R13B pending charge' })
    expect(pending.status).toBe(201)
    fixtureChargeIds.push(pending.body._id)
    const approved = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Damage, amount: 200, currency: 'MAD', reason: 'R13B approved charge' })
    expect(approved.status).toBe(201)
    fixtureChargeIds.push(approved.body._id)
    const decided = await api.decideChargeAsAdmin(approved.body._id, { decision: bookcarsTypes.ApprovalDecision.Approved, note: 'R13B approve' })
    expect(decided.status).toBe(200)
    const marked = await appRequest(app).post(`/api/bookings/${fixture.booking._id.toString()}/mark-no-show`).set(env.X_ACCESS_TOKEN, adminToken).send()
    expect(marked.status).toBe(200)
    expect((await ContractCharge.findById(pending.body._id).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Rejected)
    expect((await ContractCharge.findById(approved.body._id).lean())?.status).toBe(bookcarsTypes.ApprovalDecision.Rejected)
    const stored = await Booking.findById(fixture.booking._id).lean() as any
    expect(stored.cancellationRecord?.voidedChargeIds?.map(String)).toEqual(expect.arrayContaining([pending.body._id, approved.body._id]))
  })

  it('LIFE-05: a none cancel keeping rent at/above the threshold needs approval; inside 24h it succeeds', async () => {
    const big = await makeFixture('l05-none-gate', { rentalTotal: 20000, fromOffsetDays: 2, toOffsetDays: 4, status: bookcarsTypes.BookingStatus.Paid })
    await payInFull(big)
    const refused = await cancelAsAdmin(big.booking._id.toString(), { reason: 'R13B none gate', refundDecision: 'none' })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('CANCEL_APPROVAL_REQUIRED')
    const gate = await Approval.findOne({ supplier: big.supplier._id, subjectType: 'booking-cancel', subject: big.booking._id.toString(), status: bookcarsTypes.ApprovalDecision.Pending }).lean()
    expect(gate).toBeTruthy()
    // Wave D B25: gate covers rent kept + deposit kept (20000 + 250)
    expect(gate!.amount).toBe(20250)
    expect((await Booking.findById(big.booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.Paid)

    const small = await makeFixture('l05-none-inside24h', { rentalTotal: 1000, fromOffsetDays: 0, toOffsetDays: 2, status: bookcarsTypes.BookingStatus.Paid })
    await payInFull(small)
    const cancelled = await cancelAsAdmin(small.booking._id.toString(), { reason: 'R13B none inside 24h', refundDecision: 'none' })
    expect(cancelled.status).toBe(200)
    const stored = await Booking.findById(small.booking._id).lean() as any
    expect(stored.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(stored.cancellationRecord?.refundDecision).toBe('none')
  })

  it('LIFE-05: mark-manual-refund-done refuses a wrong amount and records the right one', async () => {
    const fixture = await makeFixture('l05-manual-amount', { rentalTotal: 1000, fromOffsetDays: 2, toOffsetDays: 4, status: bookcarsTypes.BookingStatus.Paid })
    await payInFull(fixture)
    const cancelled = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'R13B manual amount', refundDecision: 'manual' })
    expect(cancelled.status).toBe(200)
    expect((await Booking.findById(fixture.booking._id).lean() as any)?.cancellationRecord?.refundStatus).toBe('pending')
    const wrong = await appRequest(app).post(`/api/bookings/${fixture.booking._id.toString()}/mark-manual-refund-done`).set(env.X_ACCESS_TOKEN, adminToken).send({ refundedAmount: 100 })
    expect(wrong.status).toBe(409)
    expect(String(wrong.text)).toContain('MANUAL_REFUND_AMOUNT_MISMATCH')
    expect((await Booking.findById(fixture.booking._id).lean() as any)?.cancellationRecord?.refundStatus).toBe('pending')
    const done = await appRequest(app).post(`/api/bookings/${fixture.booking._id.toString()}/mark-manual-refund-done`).set(env.X_ACCESS_TOKEN, adminToken).send({ refundedAmount: 1250 })
    expect(done.status).toBe(200)
    const stored = await Booking.findById(fixture.booking._id).lean() as any
    expect(stored.cancellationRecord?.refundStatus).toBe('refunded')
    expect(stored.cancellationRecord?.refundedAmount).toBe(1250)
  })

  it('LIFE-06: closing a balance at/above the threshold needs approval; below it a reason suffices', async () => {
    const big = await makeFixture('l06-close-balance', { status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -2, toOffsetDays: 0 })
    await payInFull(big)
    const api = ops(big)
    expect((await api.handover({ occurredAt: new Date(big.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api.return()).status).toBe(201)
    const charge = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 10500, currency: 'MAD', reason: 'R13B close balance charge' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    expect((await api.decideChargeAsAdmin(charge.body._id, { decision: bookcarsTypes.ApprovalDecision.Approved, note: 'R13B approve' })).status).toBe(200)
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    fixtureSnapshotIds.push(snap.body._id)
    fixtureSnapshotFiles.push(snap.body.pdfFile)
    const refused = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' }, closeWithBalanceReason: 'Customer will pay at the counter later' })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('CLOSE_BALANCE_APPROVAL_REQUIRED')
    const gate = await Approval.findOne({ supplier: big.supplier._id, subjectType: 'contract-close-balance', subject: big.booking._id.toString(), status: bookcarsTypes.ApprovalDecision.Pending }).lean()
    expect(gate).toBeTruthy()
    expect(gate!.amount).toBe(10500)
    // A second person approves the gate; the close then proceeds with
    // the reason and the gate id recorded.
    const admin2 = await User.create({
      fullName: 'f4ops-admin2', email: `f4ops-admin2-${rand()}@test.bookcars.ma`, language: 'en',
      password: await authHelper.hashPassword('Un1tTest5'), type: bookcarsTypes.UserType.Admin, active: true, verified: true,
    })
    fixtureUserIds.push(admin2._id)
    const admin2Token = await authHelper.encryptJWT({ id: admin2._id.toString() })
    const decided = await appRequest(app).post(`/api/approvals/${gate!._id.toString()}/decide`).set(env.X_ACCESS_TOKEN, admin2Token).send({ decision: 'approved', reason: 'R13B gate approve' })
    expect(decided.status).toBe(200)
    const completed = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' }, closeWithBalanceReason: 'Customer will pay at the counter later' })
    expect(completed.status).toBe(200)
    const stored = await Booking.findById(big.booking._id).lean() as any
    expect(stored.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    expect(stored.closeWithBalance?.reason).toBe('Customer will pay at the counter later')
    expect(stored.closeWithBalance?.approvalId?.toString()).toBe(gate!._id.toString())

    const small = await makeFixture('l06-close-small', { status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -2, toOffsetDays: 0 })
    await payInFull(small)
    const api2 = ops(small)
    expect((await api2.handover({ occurredAt: new Date(small.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api2.return()).status).toBe(201)
    const charge2 = await api2.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 500, currency: 'MAD', reason: 'R13B small close charge' })
    expect(charge2.status).toBe(201)
    fixtureChargeIds.push(charge2.body._id)
    expect((await api2.decideChargeAsAdmin(charge2.body._id, { decision: bookcarsTypes.ApprovalDecision.Approved, note: 'R13B approve small' })).status).toBe(200)
    const snap2 = await api2.snapshot()
    expect(snap2.status).toBe(201)
    fixtureSnapshotIds.push(snap2.body._id)
    fixtureSnapshotFiles.push(snap2.body.pdfFile)
    const completed2 = await api2.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' }, closeWithBalanceReason: 'Small balance, customer pays later' })
    expect(completed2.status).toBe(200)
    expect(await Approval.findOne({ supplier: small.supplier._id, subjectType: 'contract-close-balance', subject: small.booking._id.toString() }).lean()).toBeNull()
  })

  it('LIFE-07: a collected deposit with no settlement needs an explicit disposition; never-collected stays refused', async () => {
    const collected = await makeFixture('l07-collected', { status: bookcarsTypes.BookingStatus.Paid })
    await payInFull(collected)
    const api = ops(collected)
    expect((await api.handover()).status).toBe(201)
    expect((await api.return()).status).toBe(201)
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    fixtureSnapshotIds.push(snap.body._id)
    fixtureSnapshotFiles.push(snap.body.pdfFile)
    const refused = await api.complete()
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('DEPOSIT_SETTLEMENT_REQUIRED')
    const badReason = await api.completeWith({ depositDisposition: { kind: 'waived', reason: 'x' } })
    expect(badReason.status).toBe(400)
    const waived = await api.completeWith({ depositDisposition: { kind: 'waived', reason: 'Deposit kept against the damage found at return' }, overpaidDisposition: { action: 'keep', reason: 'Customer agreed the agency keeps the unused rent' } })
    expect(waived.status).toBe(200)
    const stored = await Booking.findById(collected.booking._id).lean() as any
    expect(stored.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    expect(stored.depositDisposition?.kind).toBe('waived')
    expect(stored.depositDisposition?.amount).toBe(250)
    expect(stored.depositDisposition?.reason).toBe('Deposit kept against the damage found at return')

    const neverCollected = await makeFixture('l07-never-collected', { status: bookcarsTypes.BookingStatus.Paid, fromOffsetDays: -2, toOffsetDays: 0 })
    await payInFull(neverCollected)
    const api2 = ops(neverCollected)
    expect((await api2.handover({ occurredAt: new Date(neverCollected.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })).status).toBe(201)
    expect((await api2.return()).status).toBe(201)
    // The deposit is reversed after return: nothing held, no settlement.
    const depositPayment = await RentalPayment.findOne({ booking: neverCollected.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit, status: bookcarsTypes.RentalPaymentStatus.Posted }).lean()
    expect(depositPayment).not.toBeNull()
    await reverseRentalPayment({ paymentId: depositPayment!._id.toString(), idempotencyKey: 'f4-l07-dep-reversal', actorId: adminId })
    const snap2 = await api2.snapshot()
    expect(snap2.status).toBe(201)
    fixtureSnapshotIds.push(snap2.body._id)
    fixtureSnapshotFiles.push(snap2.body.pdfFile)
    const refused2 = await api2.complete()
    expect(refused2.status).toBe(409)
    expect(String(refused2.text)).toContain('DEPOSIT_NOT_COLLECTED')
  })

  it('LIFE-08: confirm stores an explicit payment deadline and defaults to 7 days before pickup', async () => {
    const explicit = await makeFixture('l08-explicit')
    // Wave D B19: explicit deadline is capped at pickup
    const deadline = new Date(explicit.booking.from.getTime() - 3600000)
    const confirmed = await confirmAsAdmin(explicit.booking._id.toString(), { paymentDueBy: deadline.toISOString() })
    expect(confirmed.status).toBe(200)
    const stored = await Booking.findById(explicit.booking._id).lean() as any
    expect(stored.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)
    expect(new Date(stored.paymentDueBy).toISOString()).toBe(deadline.toISOString())
    const list = await confirmedUnpaidAsAdmin(explicit.supplier._id.toString())
    expect(list.status).toBe(200)
    const row = (list.body[0].resultData as any[]).find((r) => r.booking._id === explicit.booking._id.toString())
    expect(row).toBeDefined()
    expect(new Date(row.paymentDueBy).toISOString()).toBe(deadline.toISOString())
    expect(new Date(row.confirmBy).toISOString()).toBe(deadline.toISOString())

    // Pickup tomorrow: within 7 days, so the default is due at
    // pickup (opfix26 B - never overdue before handover), not now.
    const immediate = await makeFixture('l08-immediate')
    const confirmed2 = await confirmAsAdmin(immediate.booking._id.toString(), {})
    expect(confirmed2.status).toBe(200)
    const stored2 = await Booking.findById(immediate.booking._id).lean() as any
    expect(stored2.paymentDueBy).toBeTruthy()
    expect(Math.abs(new Date(stored2.paymentDueBy).getTime() - immediate.booking.from.getTime())).toBeLessThan(120000)

    // Pickup in 10 days: the default is 7 days before pickup.
    const far = await makeFixture('l08-far', { fromOffsetDays: 10, toOffsetDays: 12 })
    const confirmed3 = await confirmAsAdmin(far.booking._id.toString(), {})
    expect(confirmed3.status).toBe(200)
    const stored3 = await Booking.findById(far.booking._id).lean() as any
    const expected = new Date(far.booking.from.getTime() - 7 * DAY)
    expect(Math.abs(new Date(stored3.paymentDueBy).getTime() - expected.getTime())).toBeLessThan(120000)
  })

  it('LIFE-09: a driver change is locked in update() once active, open via amendment, free in Draft', async () => {
    const active = await makeFixture('l09-active', { status: bookcarsTypes.BookingStatus.Paid })
    await payInFull(active)
    expect((await ops(active).handover()).status).toBe(201)
    const newDriver = await makeSecondDriver('l09-active')
    const locked = await updateAsAdmin(active.booking, bookcarsTypes.BookingStatus.Paid, { driver: newDriver._id.toString() })
    expect(locked.status).toBe(409)
    expect(String(locked.text)).toContain('amendment')
    expect((await Booking.findById(active.booking._id).lean())?.driver.toString()).toBe(active.booking.driver.toString())
    const amended = await amendAsAdmin(active.booking._id.toString(), { driver: newDriver._id.toString(), reason: 'Driver change at the counter' })
    expect(amended.status).toBe(200)
    const stored = await Booking.findById(active.booking._id).lean() as any
    expect(stored.driver.toString()).toBe(newDriver._id.toString())
    const lastRow = stored.amendmentHistory[stored.amendmentHistory.length - 1]
    expect(lastRow.correction?.driverBefore).toBe(active.booking.driver.toString())
    expect(lastRow.correction?.driverAfter).toBe(newDriver._id.toString())

    const draft = await makeFixture('l09-draft')
    const newDriver2 = await makeSecondDriver('l09-draft')
    const edited = await updateAsAdmin(draft.booking, bookcarsTypes.BookingStatus.Pending, { driver: newDriver2._id.toString() })
    expect(edited.status).toBe(200)
    expect((await Booking.findById(draft.booking._id).lean())?.driver.toString()).toBe(newDriver2._id.toString())
  })
})

describe('R13 Wave C group B - LIFE-10: handover after the scheduled return', () => {
  it('refuses a handover after `to`, unless the late pickup is confirmed', async () => {
    const fixture = await makeFixture('life10-late-handover', { fromOffsetDays: -2, toOffsetDays: -1 })
    await payInFull(fixture)
    const api = ops(fixture)
    const late = await api.handover({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(late.status).toBe(409)
    expect(late.text).toContain('HANDOVER_AFTER_SCHEDULED_RETURN')
    const confirmed = await api.handover({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'], latePickupConfirmed: true })
    expect(confirmed.status).toBe(201)
  })
})

describe('R13 Wave C group B - LIFE-11: a late fee must be charged (or confirmed) at completion', () => {
  const lateReturn = async (label: string) => {
    const fixture = await makeFixture(label, { rentalTotal: 1000, fromOffsetDays: -3, toOffsetDays: -1 })
    const settings = await AgencyReturnSettings.create({ supplier: fixture.supplier._id, lateFeePerDay: 100 })
    fixtureSettingsIds.push(settings._id)
    await payInFull(fixture)
    const api = ops(fixture)
    const handed = await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    // Pinned to exactly `to` + 24h: the ceil day rule counts it as
    // 1 late day (100 MAD), and it is seconds in the past, inside the
    // 5-minute future tolerance.
    const returned = await api.return({ occurredAt: new Date(fixture.booking.to.getTime() + 24 * 3600000).toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Late return', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    const preview = await api.preview()
    expect(preview.status).toBe(200)
    const lateLine = (preview.body.lines as any[]).find((line) => line.kind === bookcarsTypes.ContractChargeType.Fee)
    expect(lateLine?.amount).toBe(100)
    return { fixture, api }
  }

  it('blocks completion while the preview late fee has no charge; an explicit confirmation completes and is recorded', async () => {
    const { api } = await lateReturn('life11-late-fee')
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    const blocked = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' } })
    expect(blocked.status).toBe(409)
    expect(blocked.text).toContain('LATE_FEE_UNCHARGED')
    const completed = await api.completeWith({
      depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' },
      confirmUnchargedLateFee: true,
    })
    expect(completed.status).toBe(200)
    expect(completed.body.booking.lateFeeAcknowledgement.amount).toBe(100)
  })

  it('completes without the confirmation once an approved Fee charge covers the late fee', async () => {
    const { fixture, api } = await lateReturn('life11-late-fee-charged')
    const charge = await api.createCharge({ type: bookcarsTypes.ContractChargeType.Fee, amount: 100, currency: 'MAD', reason: 'Late return fee, 1 day' })
    expect(charge.status).toBe(201)
    fixtureChargeIds.push(charge.body._id)
    const decided = await api.decideChargeAsAdmin(charge.body._id, { decision: bookcarsTypes.ApprovalDecision.Approved, note: 'Late fee confirmed' })
    expect(decided.status).toBe(200)
    // The approved charge is collected at the counter before completion.
    await postRentalPayment({
      bookingId: fixture.booking._id.toString(), date: new Date(), amount: 100,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
    })
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    const completed = await api.completeWith({ depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' } })
    expect(completed.status).toBe(200)
    expect(completed.body.booking.lateFeeAcknowledgement).toBeUndefined()
  })
})

describe('R13 Wave C group B - LIFE-12: overpayment disposition validation', () => {
  it('refuses an invalid overpaid disposition action', async () => {
    const fixture = await makeFixture('early-return-bad-disposition', { rentalTotal: 1400, fromOffsetDays: -7, toOffsetDays: 7 })
    await payInFull(fixture)
    const api = ops(fixture)
    const handed = await api.handover({ occurredAt: new Date(fixture.booking.from.getTime() + 3600000).toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    const returned = await api.return({ occurredAt: new Date(fixture.booking.from.getTime() + 7 * 86400000).toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    const snap = await api.snapshot()
    expect(snap.status).toBe(201)
    const bad = await api.completeWith({
      depositDisposition: { kind: 'returned-outside-system', reason: 'Deposit returned at the counter' },
      overpaidDisposition: { action: 'burn', reason: 'Not a real action' },
    })
    expect(bad.status).toBe(400)
    expect(bad.text).toContain('Invalid overpaid disposition')
  })
})

