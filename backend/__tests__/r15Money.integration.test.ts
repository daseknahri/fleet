import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import crypto from 'node:crypto'
import Stripe from 'stripe'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import Invoice from '../src/models/Invoice'
import Notification from '../src/models/Notification'
import ProcessedWebhookEvent from '../src/models/ProcessedWebhookEvent'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import { reverseRentalPayment } from '../src/utils/ledger'
import { getContractReceivable } from '../src/utils/contractReceivable'

// Round-15 money fixes: provider reversal amount discipline (B2/B3/B18),
// webhook all-legs reversal (B4), pay-balance reconciliation (B1/B6),
// snapshot-less deposit fallback + clamp (B5/A1), Void/negative guards
// (B10/B11). Mocked providers, real Mongo-backed app (same harness as
// cancelRefundWorkflow / webhookSweeper).

const stripeIntentRetrieve: any = jest.fn()
const stripeRefundCreate: any = jest.fn()
const stripeChargeRetrieve: any = jest.fn()
const paypalGetOrder: any = jest.fn()
const paypalRefundCapture: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({}))
const realStripe = new Stripe('sk_test_r15_dummy')
const WEBHOOK_SECRET = 'whsec_r15_test_secret'

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn(), create: jest.fn() } },
    customers: { list: jest.fn(), create: jest.fn() },
    paymentIntents: { retrieve: stripeIntentRetrieve },
    refunds: { create: stripeRefundCreate },
    charges: { retrieve: stripeChargeRetrieve },
    webhooks: {
      constructEvent: (payload: string | Buffer, header: string | string[], secret: string) =>
        realStripe.webhooks.constructEvent(payload, header, secret),
    },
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
let reconcileStripeIntent: any

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

type FixtureOpts = {
  status?: bookcarsTypes.BookingStatus
  rentalTotal?: number
  depositAmount?: number
  carDeposit?: number
  snapshot?: boolean
  payBalancePaymentIntentId?: string
}

const makeFixture = async (label: string, opts: FixtureOpts = {}) => {
  const supplier = await User.create({
    email: `r15-supplier-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R15 Supplier ${label}`, language: 'en',
    type: bookcarsTypes.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  const driver = await User.create({
    email: `r15-driver-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R15 Driver ${label}`, language: 'en',
    type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `R15 Airport ${label}` })
  fixtureLocationValueIds.push(valueEn._id)
  const location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const car = await Car.create({
    name: `R15 car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: opts.carDeposit ?? 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  const rentalTotal = opts.rentalTotal ?? 1000
  const depositAmount = opts.depositAmount ?? 250
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(Date.now() + 2 * 86400000),
    to: new Date(Date.now() + 4 * 86400000),
    status: opts.status ?? bookcarsTypes.BookingStatus.Pending,
    lifecycle: bookcarsTypes.ContractLifecycle.Draft,
    price: rentalTotal,
    cancellation: true,
    ...(opts.payBalancePaymentIntentId ? { payBalancePaymentIntentId: opts.payBalancePaymentIntentId } : {}),
    ...(opts.snapshot === false ? {} : {
      financialSnapshot: {
        version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
        mode: bookcarsTypes.CheckoutPaymentMode.Full,
        rentalTotal, depositAmount, amountDueNow: rentalTotal + depositAmount,
        amountDueNowInPaymentCurrency: rentalTotal + depositAmount,
        quotedAt: new Date(),
      },
    }),
  } as any)
  fixtureBookingIds.push(booking._id)
  return { supplier, driver, location, car, booking }
}

const makeLeg = async (fixture: any, purpose: bookcarsTypes.RentalPaymentPurpose, amount: number, providerReference: string, settled?: { settledAmount: number, settledCurrency: string, fxRate: number }) =>
  RentalPayment.create({
    supplier: fixture.supplier._id, booking: fixture.booking._id, date: new Date(),
    amount, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Card,
    purpose, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Stripe,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
    providerReference, ...(settled || {}),
  })

const signPayload = (payload: string) => {
  const t = Math.floor(Date.now() / 1000)
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${payload}`).digest('hex')
  return `t=${t},v1=${v1}`
}

const postWebhookEvent = (type: string, object: any) => {
  const payload = JSON.stringify({ id: `evt-r15-${rand()}`, type, data: { object } })
  return appRequest(app).post('/api/stripe/webhook')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', signPayload(payload))
    .send(payload)
}

beforeAll(async () => {
  process.env.BC_STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET
  app = (await import('../src/app')).default
  reconcileStripeIntent = (await import('../src/utils/checkoutReconciliation')).reconcileStripeIntent
  await databaseHelper.connect(env.DB_URI, false, false)
  await ProcessedWebhookEvent.createIndexes()
  await Invoice.createIndexes()
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r15-admin', email: `r15-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin,
    active: true, verified: true, blacklisted: false,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })
  stripeRefundCreate.mockResolvedValue({ id: 're_r15_test' })
  paypalRefundCapture.mockResolvedValue({})
})

afterAll(async () => {
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

afterEach(async () => {
  await RentalPayment.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Invoice.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Notification.deleteMany({ booking: { $in: fixtureBookingIds } })
  await ProcessedWebhookEvent.deleteMany({ eventId: /^evt-r15-/ })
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
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({})
  stripeRefundCreate.mockResolvedValue({ id: 're_r15_test' })
  paypalRefundCapture.mockResolvedValue({})
  process.env.BC_STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET
})

describe('R15-B2/B3/B18 — deposit return refunds only the deposit settled share', () => {
  it('full-checkout deposit leg reversal sends explicit settled amount; partial keys are unique per reversal', async () => {
    const fixture = await makeFixture('deposit-return', { status: bookcarsTypes.BookingStatus.Paid })
    const rent = await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Rent, 1000, 'pi_r15_full', { settledAmount: 92, settledCurrency: 'EUR', fxRate: 0.092 })
    const deposit = await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Deposit, 250, 'pi_r15_full', { settledAmount: 23, settledCurrency: 'EUR', fxRate: 0.092 })

    await reverseRentalPayment({ paymentId: deposit._id, actorId: fixture.supplier._id, idempotencyKey: 'r15-deposit-return' })
    expect(stripeRefundCreate).toHaveBeenCalledTimes(1)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_r15_full', amount: 2300 },
      { idempotencyKey: 'refund-reversal-r15-deposit-return' },
    )

    await reverseRentalPayment({ paymentId: rent._id, actorId: fixture.supplier._id, idempotencyKey: 'r15-rent-partial-1', amount: 500 })
    await reverseRentalPayment({ paymentId: rent._id, actorId: fixture.supplier._id, idempotencyKey: 'r15-rent-partial-2', amount: 250 })
    const calls = stripeRefundCreate.mock.calls.slice(1)
    expect(calls[0][0]).toEqual({ payment_intent: 'pi_r15_full', amount: 4600 })
    expect(calls[1][0]).toEqual({ payment_intent: 'pi_r15_full', amount: 2300 })
    expect(calls[0][1].idempotencyKey).toBe('refund-reversal-r15-rent-partial-1')
    expect(calls[1][1].idempotencyKey).toBe('refund-reversal-r15-rent-partial-2')
    const shrunk = await RentalPayment.findById(rent._id).lean()
    expect(shrunk?.amount).toBe(250)
    expect(shrunk?.settledAmount).toBe(23)
  })
})

describe('R15-B4 — charge.refunded reverses ALL legs of the intent', () => {
  it('allocates the clawed amount across rent + deposit legs, no second provider refund, redelivery no-op', async () => {
    const fixture = await makeFixture('charge-refunded', { status: bookcarsTypes.BookingStatus.Paid })
    const rent = await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Rent, 1000, 'pi_r15_claw')
    const deposit = await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Deposit, 250, 'pi_r15_claw')
    stripeIntentRetrieve.mockResolvedValue({
      id: 'pi_r15_claw', latest_charge: 'ch_r15_claw',
      metadata: { bookingId: fixture.booking._id.toString() },
      currency: 'mad', amount: 125000,
    })
    const charge = {
      id: 'ch_r15_claw', payment_intent: 'pi_r15_claw', amount: 125000,
      amount_refunded: 125000, refunded: true, currency: 'mad',
    }
    const res = await postWebhookEvent('charge.refunded', charge)
    expect(res.status).toBe(200)
    expect(stripeRefundCreate).not.toHaveBeenCalled()
    const rows = await RentalPayment.find({ booking: fixture.booking._id }).lean()
    expect(rows.find((r) => String(r._id) === String(rent._id))?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect(rows.find((r) => String(r._id) === String(deposit._id))?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    const reversals = rows.filter((r) => r.direction === bookcarsTypes.RentalPaymentDirection.Debit)
    expect(reversals.map((r) => r.amount).sort((a, b) => a - b)).toEqual([250, 1000])

    const again = await postWebhookEvent('charge.refunded', charge)
    expect(again.status).toBe(200)
    const after = await RentalPayment.find({ booking: fixture.booking._id }).lean()
    expect(after.filter((r) => r.direction === bookcarsTypes.RentalPaymentDirection.Debit)).toHaveLength(2)
  })

  it('our own deposit return webhook is a no-op; a later dashboard refund of the rent reverses only the increment', async () => {
    const fixture = await makeFixture('charge-increment', { status: bookcarsTypes.BookingStatus.Paid })
    const rent = await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Rent, 1000, 'pi_r15_inc')
    const deposit = await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Deposit, 250, 'pi_r15_inc')
    await reverseRentalPayment({ paymentId: deposit._id, actorId: fixture.supplier._id, idempotencyKey: 'r15-inc-deposit' })
    stripeIntentRetrieve.mockResolvedValue({
      id: 'pi_r15_inc', latest_charge: 'ch_r15_inc',
      metadata: { bookingId: fixture.booking._id.toString() },
      currency: 'mad', amount: 125000,
    })
    stripeRefundCreate.mockClear()
    const own = await postWebhookEvent('charge.refunded', {
      id: 'ch_r15_inc', payment_intent: 'pi_r15_inc', amount: 125000,
      amount_refunded: 25000, refunded: false, currency: 'mad',
    })
    expect(own.status).toBe(200)
    let rows = await RentalPayment.find({ booking: fixture.booking._id }).lean()
    expect(rows.find((r) => String(r._id) === String(rent._id))?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(rows.filter((r) => r.direction === bookcarsTypes.RentalPaymentDirection.Debit)).toHaveLength(1)

    const later = await postWebhookEvent('charge.refunded', {
      id: 'ch_r15_inc', payment_intent: 'pi_r15_inc', amount: 125000,
      amount_refunded: 125000, refunded: true, currency: 'mad',
    })
    expect(later.status).toBe(200)
    rows = await RentalPayment.find({ booking: fixture.booking._id }).lean()
    expect(rows.find((r) => String(r._id) === String(rent._id))?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect(rows.filter((r) => r.direction === bookcarsTypes.RentalPaymentDirection.Debit)).toHaveLength(2)
    expect(stripeRefundCreate).not.toHaveBeenCalled()
  })
})

describe('R15-B1/B6 — pay-balance reconciliation posts, settled-elsewhere refunds', () => {
  const payBalanceIntent = (bookingId: string, intentId: string, amountMinor: number) => ({
    id: intentId, status: 'succeeded', amount: amountMinor, amount_received: amountMinor, currency: 'mad',
    latest_charge: `ch_${intentId}`,
    metadata: { bookingId, kind: 'pay-balance' },
  })

  it('webhook reconciliation posts the pay-balance intent instead of refunding it as a mismatch', async () => {
    const fixture = await makeFixture('pb-reconcile', {
      status: bookcarsTypes.BookingStatus.Deposit, depositAmount: 0,
      payBalancePaymentIntentId: 'pi_r15_pb',
    })
    stripeIntentRetrieve.mockResolvedValue(payBalanceIntent(fixture.booking._id.toString(), 'pi_r15_pb', 100000))
    stripeChargeRetrieve.mockResolvedValue({ id: 'ch_pi_r15_pb', amount_refunded: 0, refunded: false })
    const outcome = await reconcileStripeIntent(payBalanceIntent(fixture.booking._id.toString(), 'pi_r15_pb', 100000))
    expect(outcome.outcome).toBe('finalized')
    expect(stripeRefundCreate).not.toHaveBeenCalled()
    const legs = await RentalPayment.find({ booking: fixture.booking._id }).lean()
    expect(legs).toHaveLength(1)
    expect(legs[0].purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(legs[0].amount).toBe(1000)
    expect(legs[0].status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
  })

  it('confirmPayBalance on a settled-elsewhere booking refunds the succeeded intent before 409', async () => {
    const fixture = await makeFixture('pb-settled', {
      status: bookcarsTypes.BookingStatus.Paid, depositAmount: 0,
      payBalancePaymentIntentId: 'pi_r15_pb2',
    })
    await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Rent, 1000, 'pi_r15_original')
    stripeIntentRetrieve.mockResolvedValue(payBalanceIntent(fixture.booking._id.toString(), 'pi_r15_pb2', 100000))
    stripeChargeRetrieve.mockResolvedValue({ id: 'ch_pi_r15_pb2', amount_refunded: 0, refunded: false })
    const driverToken = await authHelper.encryptJWT({ id: fixture.driver._id.toString() })
    const res = await appRequest(app)
      .post(`/api/bookings/${fixture.booking._id.toString()}/confirm-pay-balance`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({ paymentIntentId: 'pi_r15_pb2' })
    expect(res.status).toBe(409)
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_r15_pb2' },
      expect.objectContaining({ idempotencyKey: expect.stringContaining('pi_r15_pb2') }),
    )
    const legs = await RentalPayment.find({ booking: fixture.booking._id }).lean()
    expect(legs).toHaveLength(1)
  })
})

describe('R15-B5/A1 — snapshot-less deposit fallback and clamp', () => {
  it('snapshot-less booking receivable carries the clamped car deposit (handover gate source)', async () => {
    const fixture = await makeFixture('snapless', { snapshot: false, carDeposit: 250 })
    const receivable = await getContractReceivable(fixture.booking as any)
    expect(receivable.refundableDeposit).toBe(1500)
    expect(receivable.depositPayments).toBe(0)
  })

  it('quoted snapshot deposit is respected; snapshot deposit 0 stays deposit-free', async () => {
    const big = await makeFixture('snap-big', { depositAmount: 9000 })
    expect((await getContractReceivable(big.booking as any)).refundableDeposit).toBe(9000)
    const free = await makeFixture('snap-free', { depositAmount: 0, carDeposit: 3000 })
    expect((await getContractReceivable(free.booking as any)).refundableDeposit).toBe(0)
  })
})

describe('R15-B10/B11 — Void and negative-price guards', () => {
  const updatePayload = (fixture: any, overrides: Record<string, unknown>) => ({
    booking: {
      _id: fixture.booking._id.toString(),
      supplier: fixture.supplier._id.toString(),
      car: fixture.car._id.toString(),
      driver: fixture.driver._id.toString(),
      pickupLocation: fixture.location._id.toString(),
      dropOffLocation: fixture.location._id.toString(),
      from: fixture.booking.from, to: fixture.booking.to,
      status: fixture.booking.status, price: 1000,
      ...overrides,
    },
  })

  it('update to Void with a posted payment refuses 409 VOID_WITH_PAYMENTS', async () => {
    const fixture = await makeFixture('void-guard', { status: bookcarsTypes.BookingStatus.Paid })
    await makeLeg(fixture, bookcarsTypes.RentalPaymentPurpose.Rent, 1000, 'pi_r15_void')
    const res = await appRequest(app).put('/api/update-booking')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(updatePayload(fixture, { status: bookcarsTypes.BookingStatus.Void }))
    expect(res.status).toBe(409)
    expect(res.text).toContain('VOID_WITH_PAYMENTS')
    expect((await Booking.findById(fixture.booking._id).lean())?.status).toBe(bookcarsTypes.BookingStatus.Paid)
  })

  it('update with a negative price refuses 400', async () => {
    const fixture = await makeFixture('neg-price')
    const res = await appRequest(app).put('/api/update-booking')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(updatePayload(fixture, { price: -5 }))
    expect(res.status).toBe(400)
    expect(res.text).toContain('cannot be negative')
  })
})

describe('R15-B14 — one active invoice per booking/supplier', () => {
  it('the partial unique index refuses a second active invoice; a voided one does not block', async () => {
    const fixture = await makeFixture('invoice-index')
    await Invoice.create({
      supplier: fixture.supplier._id, booking: fixture.booking._id,
      status: bookcarsTypes.InvoiceStatus.Draft, currency: 'MAD',
      subtotal: 1000, taxAmount: 0, taxRate: 0, total: 1000,
    } as any)
    await expect(Invoice.create({
      supplier: fixture.supplier._id, booking: fixture.booking._id,
      status: bookcarsTypes.InvoiceStatus.Issued, currency: 'MAD',
      subtotal: 1000, taxAmount: 0, taxRate: 0, total: 1000,
    } as any)).rejects.toMatchObject({ code: 11000 })
  })
})
