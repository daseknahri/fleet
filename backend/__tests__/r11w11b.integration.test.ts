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
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'
import ContractInspection from '../src/models/ContractInspection'
import { postRentalPayment } from '../src/utils/ledger'
import { getContractReceivable } from '../src/utils/contractReceivable'

// R11 W11-B — the seven P2 gaps from the round-11 flaw hunt
// (gap-hunt-round11-2026-12-04.md), each pinned here so a future
// change that re-opens one fails loudly. Same harness as r11w11a:
// mocked providers (no Stripe/PayPal credentials, no live money)
// against the real Mongo-backed app.
//
//  - N02: submitRating gates on the contract lifecycle (Completed, or
//    Active / ReturnReview with a handover inspection on file), not
//    just on the return date.
//  - N03: confirmPayBalance routes its refunds through
//    refundSucceededIntent — an already-refunded charge answers
//    'refunded' (410/409), never a misleading 500.
//  - N04: Completed-with-balance rows age from closeWithBalance
//    .recordedAt (else the rental end) on both overdue surfaces.
//  - N12: a cash reversal whose original never entered a drawer lands
//    in the latest open session and is flagged (reversalShortfall);
//    the flag blocks close until a manual top-up. NO change to
//    linkReversalCashMovement — the fallback + flag IS the guard
//    (pinned by the R8-10 test at cashLedgerF6:988).
//  - N15: the find-booking lookup returns { bookingId, sessionId }
//    for the right reference + guest email, and a generic 404 for
//    anything else (no oracle).
// N05 (read-only inspection mode) and N16 (44px tap targets) are
// admin-UI changes with no backend surface — they are covered by the
// admin build and the Playwright suite.

const stripeRefundCreate: any = jest.fn()
const stripePaymentIntentsRetrieve: any = jest.fn()
const paypalGetOrder: any = jest.fn()
const paypalRefundCapture: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({}))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: stripePaymentIntentsRetrieve },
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

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
const fixtureInspectionIds: mongoose.Types.ObjectId[] = []

type FixtureOpts = {
  status?: bookcarsTypes.BookingStatus
  lifecycle?: bookcarsTypes.ContractLifecycle
  rentalTotal?: number
  depositAmount?: number
  amountDueNow?: number
  fromDate?: Date
  toDate?: Date
  sessionId?: string
  reference?: string
  closeWithBalance?: { reason: string, recordedAt: Date }
  expireAt?: Date
  payBalancePaymentIntentId?: string
  noCashSession?: boolean
}

const makeFixture = async (label: string, opts: FixtureOpts = {}) => {
  const supplier = await User.create({
    email: `r11w11b-supplier-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R11 W11-B Supplier ${label}`,
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  if (!opts.noCashSession) {
    await CashSession.create({
      supplier: supplier._id,
      account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD',
      openedAt: new Date(),
      openedBy: adminId,
      openingBalance: 100000,
      status: bookcarsTypes.CashSessionStatus.Open,
    })
  }
  const driver = await User.create({
    email: `r11w11b-driver-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R11 W11-B Driver ${label}`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `R11 W11-B Airport ${label}` })
  fixtureLocationValueIds.push(valueEn._id)
  const location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const car = await Car.create({
    name: `R11 W11-B car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: opts.depositAmount ?? 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  const rentalTotal = opts.rentalTotal ?? 900
  const depositAmount = opts.depositAmount ?? 1500
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.fromDate ?? new Date(Date.now() + 2 * 86400000),
    to: opts.toDate ?? new Date(Date.now() + 5 * 86400000),
    status: opts.status ?? bookcarsTypes.BookingStatus.Paid,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Confirmed,
    sessionId: opts.sessionId ?? `r11w11b-session-${rand()}`,
    reference: opts.reference ?? `GA-261204-${rand().slice(0, 4).toUpperCase()}`,
    ...(opts.closeWithBalance ? { closeWithBalance: opts.closeWithBalance } : {}),
    ...(opts.expireAt ? { expireAt: opts.expireAt } : {}),
    ...(opts.payBalancePaymentIntentId ? { payBalancePaymentIntentId: opts.payBalancePaymentIntentId } : {}),
    price: rentalTotal,
    cancellation: true,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal, depositAmount,
      amountDueNow: opts.amountDueNow ?? rentalTotal,
      amountDueNowInPaymentCurrency: opts.amountDueNow ?? rentalTotal,
      quotedAt: new Date(),
    },
  } as any)
  fixtureBookingIds.push(booking._id)
  return { supplier, driver, location, car, booking }
}

const postCash = async (booking: any, purpose: bookcarsTypes.RentalPaymentPurpose, amount: number, date?: Date) =>
  postRentalPayment({
    bookingId: booking._id.toString(),
    date: date ?? new Date(),
    amount,
    currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    actorId: adminId,
  })

const paymentsOf = async (bookingId: mongoose.Types.ObjectId) =>
  RentalPayment.find({ booking: bookingId }).sort({ date: 1, createdAt: 1 }).lean()

const rateAsGuest = (bookingId: string, body: object) =>
  appRequest(app).post(`/api/bookings/${bookingId}/rate`).send(body)

const confirmPayBalanceAsDriver = (bookingId: string, token: string, paymentIntentId: string) =>
  appRequest(app).post(`/api/bookings/${bookingId}/confirm-pay-balance`).set(env.X_ACCESS_TOKEN, token).send({ paymentIntentId })

const overdueBookingsAsAdmin = (body: object) =>
  appRequest(app).post('/api/overdue-bookings/1/10/en').set(env.X_ACCESS_TOKEN, adminToken).send(body)

const overduePaymentsAsAdmin = () =>
  appRequest(app).get('/api/rental-payments/overdue?filter=all').set(env.X_ACCESS_TOKEN, adminToken)

const lookupGuestBooking = (body: object) =>
  appRequest(app).post('/api/guest-booking-lookup').send(body)

const alreadyRefundedError = () => Object.assign(
  new Error('Charge ch_r11w11b has already been refunded'),
  { code: 'charge_already_refunded' },
)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r11w11b-admin', email: `r11w11b-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })
  stripeRefundCreate.mockResolvedValue({ id: 're_r11w11b_test' })
  stripePaymentIntentsRetrieve.mockResolvedValue({ id: 'pi_r11w11b_default', status: 'succeeded' })
  paypalRefundCapture.mockResolvedValue({})
})

afterAll(async () => {
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

afterEach(async () => {
  const sessionIds = (await CashSession.find({ supplier: { $in: fixtureUserIds } }).select('_id').lean()).map((s: any) => s._id)
  await CashMovement.deleteMany({ session: { $in: sessionIds } })
  await ContractInspection.deleteMany({ booking: { $in: fixtureBookingIds } })
  await CashSession.deleteMany({ supplier: { $in: fixtureUserIds } })
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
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
  fixtureInspectionIds.length = 0
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({})
  stripeRefundCreate.mockResolvedValue({ id: 're_r11w11b_test' })
  stripePaymentIntentsRetrieve.mockResolvedValue({ id: 'pi_r11w11b_default', status: 'succeeded' })
  paypalRefundCapture.mockResolvedValue({})
})

describe('R11-N02 — submitRating gates on the contract lifecycle', () => {
  const pastFrom = new Date(Date.now() - 5 * 86400000)
  const pastTo = new Date(Date.now() - 2 * 86400000)

  it('Confirmed with the return date passed is NOT rateable', async () => {
    const fixture = await makeFixture('n02-confirmed', { fromDate: pastFrom, toDate: pastTo })
    const response = await rateAsGuest(fixture.booking._id.toString(), { stars: 5, sessionId: fixture.booking.sessionId })
    expect(response.status).toBe(409)
    expect(response.text).toContain('cannot be rated yet')
  })

  it('Completed with the return date passed rates 201', async () => {
    const fixture = await makeFixture('n02-completed', {
      fromDate: pastFrom, toDate: pastTo, lifecycle: bookcarsTypes.ContractLifecycle.Completed,
    })
    const response = await rateAsGuest(fixture.booking._id.toString(), { stars: 5, sessionId: fixture.booking.sessionId })
    expect(response.status).toBe(201)
    expect(response.body.stars).toBe(5)
  })

  it('Active with a handover inspection on file rates 201', async () => {
    const fixture = await makeFixture('n02-active-handover', {
      fromDate: pastFrom, toDate: new Date(Date.now() - 86400000), lifecycle: bookcarsTypes.ContractLifecycle.Active,
    })
    const inspection = await ContractInspection.create({
      supplier: fixture.supplier._id, booking: fixture.booking._id, car: fixture.car._id,
      type: bookcarsTypes.InspectionType.Handover, occurredAt: new Date(Date.now() - 86400000),
    })
    fixtureInspectionIds.push(inspection._id)
    const response = await rateAsGuest(fixture.booking._id.toString(), { stars: 4, sessionId: fixture.booking.sessionId })
    expect(response.status).toBe(201)
    expect(response.body.stars).toBe(4)
  })

  it('Active with NO handover inspection is NOT rateable', async () => {
    const fixture = await makeFixture('n02-active-no-handover', {
      fromDate: pastFrom, toDate: new Date(Date.now() - 86400000), lifecycle: bookcarsTypes.ContractLifecycle.Active,
    })
    const response = await rateAsGuest(fixture.booking._id.toString(), { stars: 5, sessionId: fixture.booking.sessionId })
    expect(response.status).toBe(409)
    expect(response.text).toContain('cannot be rated yet')
  })

  it('ReturnReview with a handover inspection on file rates 201', async () => {
    const fixture = await makeFixture('n02-returnreview', {
      fromDate: pastFrom, toDate: new Date(Date.now() - 86400000), lifecycle: bookcarsTypes.ContractLifecycle.ReturnReview,
    })
    const inspection = await ContractInspection.create({
      supplier: fixture.supplier._id, booking: fixture.booking._id, car: fixture.car._id,
      type: bookcarsTypes.InspectionType.Handover, occurredAt: new Date(Date.now() - 86400000),
    })
    fixtureInspectionIds.push(inspection._id)
    const response = await rateAsGuest(fixture.booking._id.toString(), { stars: 5, sessionId: fixture.booking.sessionId })
    expect(response.status).toBe(201)
  })
})

describe('R11-N03 — confirmPayBalance refunds go through refundSucceededIntent', () => {
  it('expired hold, refund succeeds: 410 "the payment was refunded", one refund under the expired key', async () => {
    const intentId = 'pi_r11w11b_exp1'
    const fixture = await makeFixture('n03-exp-ok', {
      expireAt: new Date(Date.now() - 3600 * 1000), payBalancePaymentIntentId: intentId,
    })
    stripePaymentIntentsRetrieve.mockResolvedValue({ id: intentId, status: 'succeeded' })
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const response = await confirmPayBalanceAsDriver(fixture.booking._id.toString(), driverToken, intentId)
    expect(response.status).toBe(410)
    expect(response.text).toContain('the payment was refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: intentId },
      { idempotencyKey: `expired-pay-balance-${intentId}` },
    )
  })

  it('expired hold, charge already refunded: still 410 "the payment was refunded", never a 500', async () => {
    const intentId = 'pi_r11w11b_exp2'
    const fixture = await makeFixture('n03-exp-refunded', {
      expireAt: new Date(Date.now() - 3600 * 1000), payBalancePaymentIntentId: intentId,
    })
    stripePaymentIntentsRetrieve.mockResolvedValue({ id: intentId, status: 'succeeded' })
    stripeRefundCreate.mockRejectedValueOnce(alreadyRefundedError())
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const response = await confirmPayBalanceAsDriver(fixture.booking._id.toString(), driverToken, intentId)
    expect(response.status).toBe(410)
    expect(response.text).toContain('the payment was refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
  })

  it('verification mismatch, refund succeeds: 409 "the payment was refunded", one refund under the mismatch key', async () => {
    const intentId = 'pi_r11w11b_mm1'
    const fixture = await makeFixture('n03-mm-ok', { payBalancePaymentIntentId: intentId })
    stripePaymentIntentsRetrieve.mockResolvedValue({
      id: intentId, status: 'succeeded',
      metadata: { bookingId: 'some-other-booking', kind: 'pay-balance' },
      currency: 'MAD', amount_received: 1,
    })
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const response = await confirmPayBalanceAsDriver(fixture.booking._id.toString(), driverToken, intentId)
    expect(response.status).toBe(409)
    expect(response.text).toContain('the payment was refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: intentId },
      { idempotencyKey: `refund-${intentId}-pay-balance-mismatch` },
    )
  })

  it('verification mismatch, charge already refunded: still 409 "the payment was refunded", never a 500', async () => {
    const intentId = 'pi_r11w11b_mm2'
    const fixture = await makeFixture('n03-mm-refunded', { payBalancePaymentIntentId: intentId })
    stripePaymentIntentsRetrieve.mockResolvedValue({
      id: intentId, status: 'succeeded',
      metadata: { bookingId: 'some-other-booking', kind: 'pay-balance' },
      currency: 'MAD', amount_received: 1,
    })
    stripeRefundCreate.mockRejectedValueOnce(alreadyRefundedError())
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const response = await confirmPayBalanceAsDriver(fixture.booking._id.toString(), driverToken, intentId)
    expect(response.status).toBe(409)
    expect(response.text).toContain('the payment was refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
  })

  it('unlinked intent, refund succeeds: 409 "the payment was refunded", one refund under the mismatch key', async () => {
    const intentId = 'pi_r12f_unlinked1'
    const fixture = await makeFixture('n01-unlinked-ok', { payBalancePaymentIntentId: 'pi_r12f_other_intent' })
    stripePaymentIntentsRetrieve.mockResolvedValue({ id: intentId, status: 'succeeded' })
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const response = await confirmPayBalanceAsDriver(fixture.booking._id.toString(), driverToken, intentId)
    expect(response.status).toBe(409)
    expect(response.text).toContain('the payment was refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: intentId },
      { idempotencyKey: `refund-${intentId}-pay-balance-mismatch` },
    )
  })

  it('unlinked intent, charge already refunded: still 409 "the payment was refunded", never a 500', async () => {
    const intentId = 'pi_r12f_unlinked2'
    const fixture = await makeFixture('n01-unlinked-refunded', { payBalancePaymentIntentId: 'pi_r12f_other_intent' })
    stripePaymentIntentsRetrieve.mockResolvedValue({ id: intentId, status: 'succeeded' })
    stripeRefundCreate.mockRejectedValueOnce(alreadyRefundedError())
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const response = await confirmPayBalanceAsDriver(fixture.booking._id.toString(), driverToken, intentId)
    expect(response.status).toBe(409)
    expect(response.text).toContain('the payment was refunded')
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
  })
})

describe('R11-N04 — Completed-with-balance rows age from their completion date', () => {
  const completedWithBalance = async (label: string, recordedAt: Date | undefined, to: Date) => {
    const fixture = await makeFixture(label, {
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      fromDate: new Date(to.getTime() - 3 * 86400000), toDate: to,
      ...(recordedAt ? { closeWithBalance: { reason: 'R11-N04 test', recordedAt } } : {}),
    })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 600)
    return fixture
  }

  it('overdue bookings: a balance closed 10 days ago reads ~10 days old, not 0h', async () => {
    const recordedAt = new Date(Date.now() - 10 * 86400000)
    const fixture = await completedWithBalance('n04-ob-10d', recordedAt, new Date(Date.now() - 12 * 86400000))
    const response = await overdueBookingsAsAdmin({ suppliers: [fixture.supplier._id.toString()] })
    expect(response.status).toBe(200)
    const rows = response.body[0].resultData as any[]
    const row = rows.find((r) => String(r.booking?._id ?? r.booking) === fixture.booking._id.toString())
    expect(row).toBeDefined()
    expect(new Date(row.overdueSince).getTime()).toBeGreaterThanOrEqual(recordedAt.getTime() - 120000)
    expect(new Date(row.overdueSince).getTime()).toBeLessThanOrEqual(recordedAt.getTime() + 120000)
    expect(row.overdueHours).toBeGreaterThanOrEqual(230)
    // bookcarsHelper.hours() CEILS: 240h + a few seconds of test
    // runtime reads 241, not 240.
    expect(row.overdueHours).toBeLessThanOrEqual(241)
  })

  it('overdue bookings: a Completed row with no closeWithBalance ages from the rental end', async () => {
    const to = new Date(Date.now() - 5 * 86400000)
    const fixture = await completedWithBalance('n04-ob-no-cwb', undefined, to)
    const response = await overdueBookingsAsAdmin({ suppliers: [fixture.supplier._id.toString()] })
    expect(response.status).toBe(200)
    const rows = response.body[0].resultData as any[]
    const row = rows.find((r) => String(r.booking?._id ?? r.booking) === fixture.booking._id.toString())
    expect(row).toBeDefined()
    expect(new Date(row.overdueSince).getTime()).toBeGreaterThanOrEqual(to.getTime() - 120000)
    expect(new Date(row.overdueSince).getTime()).toBeLessThanOrEqual(to.getTime() + 120000)
    expect(row.overdueHours).toBeGreaterThanOrEqual(110)
    // hours() ceils (see above): 120h + seconds reads 121.
    expect(row.overdueHours).toBeLessThanOrEqual(121)
  })

  it('overdue payments: a balance closed 10 days ago reads ~10 days overdue', async () => {
    const recordedAt = new Date(Date.now() - 10 * 86400000)
    const fixture = await completedWithBalance('n04-rp-10d', recordedAt, new Date(Date.now() - 12 * 86400000))
    const response = await overduePaymentsAsAdmin()
    expect(response.status).toBe(200)
    const rows = response.body.rows as any[]
    const row = rows.find((r) => String(r.booking?._id ?? r.booking) === fixture.booking._id.toString())
    expect(row).toBeDefined()
    expect(row.daysOverdue).toBeGreaterThanOrEqual(9)
    expect(row.daysOverdue).toBeLessThanOrEqual(10)
    expect(row.outstandingBalance).toBe(300)
  })

  it('overdue payments: a Completed row with no closeWithBalance ages from the rental end', async () => {
    const to = new Date(Date.now() - 5 * 86400000)
    const fixture = await completedWithBalance('n04-rp-no-cwb', undefined, to)
    const response = await overduePaymentsAsAdmin()
    expect(response.status).toBe(200)
    const rows = response.body.rows as any[]
    const row = rows.find((r) => String(r.booking?._id ?? r.booking) === fixture.booking._id.toString())
    expect(row).toBeDefined()
    expect(row.daysOverdue).toBeGreaterThanOrEqual(4)
    expect(row.daysOverdue).toBeLessThanOrEqual(5)
    expect(row.outstandingBalance).toBe(300)
  })
})

describe('R11-N12 — unattributed cash reversal is flagged, never silently absorbed', () => {
  it('B4 at reduced scale: two unlinked payments, two reversals, flag 1,157, close blocked until top-up', async () => {
    // rentalTotal 3,000: the two legs (107 + 1,050) must fit inside it
    // — the ledger refuses a payment past the remaining rental balance.
    const fixture = await makeFixture('n12-b4', { noCashSession: true, rentalTotal: 3000 })
    const supplierToken = await authHelper.encryptJWT({ id: fixture.supplier._id.toString() })
    // Both payments post while NO session is open: they stay unlinked.
    const pay107 = await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 107)
    const pay1050 = await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 1050)
    expect((pay107 as any).cashSession).toBeFalsy()
    expect((pay1050 as any).cashSession).toBeFalsy()
    expect(await CashMovement.find({ payment: { $in: [pay107._id, pay1050._id] } }).countDocuments()).toBe(0)
    // The session opens AFTER the payments: the originals stay unlinked.
    const open = await appRequest(app).post('/api/cash/sessions').set(env.X_ACCESS_TOKEN, supplierToken).send({ account: 'cash' })
    expect(open.status).toBe(201)
    const sessionId = open.body._id as string
    // Reverse the 107: compensating Out lands in the session, flagged 107.
    const rev107 = await appRequest(app).post(`/api/rental-payments/${pay107._id}/reverse`).set(env.X_ACCESS_TOKEN, supplierToken).send({ idempotencyKey: 'r11w11b-rev-107', note: 'R11-N12 test' })
    expect(rev107.status).toBe(201)
    let session: any = await CashSession.findById(sessionId).lean()
    expect(session?.reversalShortfall).toBe(107)
    // Reverse the 1,050: the flag grows by the amount minus the balance
    // already in the red (1,050 - (-107) = 1,157) — the B4 11,607 at
    // 1,050/107 scale, under the 10,000 MAD approval gate.
    const rev1050 = await appRequest(app).post(`/api/rental-payments/${pay1050._id}/reverse`).set(env.X_ACCESS_TOKEN, supplierToken).send({ idempotencyKey: 'r11w11b-rev-1050', note: 'R11-N12 test' })
    expect(rev1050.status).toBe(201)
    session = await CashSession.findById(sessionId).lean()
    expect(session?.reversalShortfall).toBe(1157)
    // The reversal movements ARE attributed to the open session even
    // though the originals never entered a drawer.
    const movements = await CashMovement.find({ session: sessionId }).lean()
    expect(movements.filter((m: any) => m.unattributedReversal)).toHaveLength(2)
    // Close is blocked while the session is in the red.
    const blocked = await appRequest(app).post(`/api/cash/sessions/${sessionId}/close`).set(env.X_ACCESS_TOKEN, supplierToken).send({ countedClosingBalance: 0, closingNote: 'R11-N12 test' })
    expect(blocked.status).toBe(409)
    expect(String(blocked.text)).toMatch(/negative/i)
    // A manual cash-in top-up of the shortfall, then the close goes through.
    const topUp = await appRequest(app).post(`/api/cash/sessions/${sessionId}/movements`).set(env.X_ACCESS_TOKEN, supplierToken).send({ date: new Date().toISOString(), direction: 'in', amount: 1157, source: 'manual', note: 'R11-N12 top-up' })
    expect(topUp.status).toBe(201)
    const closed = await appRequest(app).post(`/api/cash/sessions/${sessionId}/close`).set(env.X_ACCESS_TOKEN, supplierToken).send({ countedClosingBalance: 0, closingNote: 'R11-N12 test' })
    expect(closed.status).toBe(200)
    // The flag persists as audit after the close (R8-10 pin).
    session = await CashSession.findById(sessionId).lean()
    expect(session?.reversalShortfall).toBe(1157)
  })
})

describe('R11-N15 — find-booking lookup', () => {
  it('right reference + guest email returns the booking id and session id', async () => {
    const fixture = await makeFixture('n15-ok')
    const response = await lookupGuestBooking({ reference: fixture.booking.reference, email: fixture.driver.email })
    expect(response.status).toBe(200)
    expect(response.body.bookingId).toBe(fixture.booking._id.toString())
    // R15 P2-7: lookup mints a fresh expiring guest token; the
    // stored checkout session id is never handed back.
    expect(response.body.sessionId).toBeTruthy()
    expect(response.body.sessionId).not.toBe(fixture.booking.sessionId)
    expect(response.body.guestToken).toBe(response.body.sessionId)
    expect(response.body.guestAccessExpiresAt).toBeTruthy()
  })

  it('wrong email answers the same generic 404 (no oracle)', async () => {
    const fixture = await makeFixture('n15-wrong-email')
    const response = await lookupGuestBooking({ reference: fixture.booking.reference, email: 'not-the-driver@test.bookcars.ma' })
    expect(response.status).toBe(404)
    expect(JSON.stringify(response.body)).not.toContain(fixture.booking._id.toString())
  })

  it('wrong reference answers the same generic 404', async () => {
    const fixture = await makeFixture('n15-wrong-ref')
    const response = await lookupGuestBooking({ reference: 'GA-261204-XXXX', email: fixture.driver.email })
    expect(response.status).toBe(404)
    expect(JSON.stringify(response.body)).not.toContain(fixture.booking._id.toString())
  })

  it('missing fields answer 400', async () => {
    const response = await lookupGuestBooking({ reference: 'GA-261204-XXXX' })
    expect(response.status).toBe(400)
  })
})
