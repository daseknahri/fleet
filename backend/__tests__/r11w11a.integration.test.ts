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
import { postRentalPayment } from '../src/utils/ledger'
import { getContractReceivable } from '../src/utils/contractReceivable'

// R11 W11-A — D2 cancellation enforcement (R11-N01) + cancelled
// outstanding balance (R11-N10). Same harness as
// cancelRefundWorkflow: mocked providers (no Stripe/PayPal
// credentials, no live money) against the real Mongo-backed app.
// The live money-moves record these tests mirror is
// ~/workspace/ga-round11-money-moves-2026-12-04.md (moves 6A/6B/6C).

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
  amountDueNow?: number
  fromDate?: Date
  toDate?: Date
}

const makeFixture = async (label: string, opts: FixtureOpts = {}) => {
  const supplier = await User.create({
    email: `r11w11a-supplier-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R11 W11-A Supplier ${label}`,
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  await CashSession.create({
    supplier: supplier._id,
    account: bookcarsTypes.CashAccountType.Cash,
    currency: 'MAD',
    openedAt: new Date(),
    openedBy: adminId,
    openingBalance: 100000,
    status: bookcarsTypes.CashSessionStatus.Open,
  })
  const driver = await User.create({
    email: `r11w11a-driver-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R11 W11-A Driver ${label}`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `R11 W11-A Airport ${label}` })
  fixtureLocationValueIds.push(valueEn._id)
  const location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const car = await Car.create({
    name: `R11 W11-A car ${label}`, supplier: supplier._id, minimumAge: 21,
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
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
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

const postCard = async (booking: any, purpose: bookcarsTypes.RentalPaymentPurpose, amount: number, providerReference: string) =>
  postRentalPayment({
    bookingId: booking._id.toString(),
    date: new Date(),
    amount,
    currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Card,
    purpose,
    source: bookcarsTypes.RentalPaymentSource.Stripe,
    providerReference,
    actorId: adminId,
  })

const paymentsOf = async (bookingId: mongoose.Types.ObjectId) =>
  RentalPayment.find({ booking: bookingId }).sort({ date: 1, createdAt: 1 }).lean()

const cancelAsAdmin = (bookingId: string, body: object) =>
  appRequest(app).post(`/api/bookings/${bookingId}/cancel`).set(env.X_ACCESS_TOKEN, adminToken).send(body)

const refundPlanAsAdmin = (bookingId: string) =>
  appRequest(app).get(`/api/bookings/${bookingId}/refund-plan`).set(env.X_ACCESS_TOKEN, adminToken)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r11w11a-admin', email: `r11w11a-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })
  stripeRefundCreate.mockResolvedValue({ id: 're_r11w11a_test' })
  paypalRefundCapture.mockResolvedValue({})
})

afterAll(async () => {
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

afterEach(async () => {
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
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({})
  stripeRefundCreate.mockResolvedValue({ id: 're_r11w11a_test' })
  paypalRefundCapture.mockResolvedValue({})
})

describe('R11-N01 — D2 cancellation rule is enforced', () => {
  it('6A: pickup 48h ahead, cancel full refunds everything (free window)', async () => {
    const from = new Date(Date.now() + 48 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture('d2-6a', { fromDate: from, toDate: to })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 1500)
    const plan = await refundPlanAsAdmin(fixture.booking._id.toString())
    expect(plan.status).toBe(200)
    expect(plan.body.d2Applies).toBe(false)
    expect(plan.body.keptPerD2).toBe(0)
    expect(plan.body.totalRefund).toBe(2400)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled in the free window', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.status).toBe('refunded')
    expect(response.body.refund.refundedRent).toBe(900)
    expect(response.body.refund.refundedDeposit).toBe(1500)
    expect(response.body.refund.keptPerD2).toBe(0)
    // N10: a cancelled+refunded booking owes nothing.
    const receivable6a = await getContractReceivable((await Booking.findById(fixture.booking._id).lean()) as any)
    expect(receivable6a.outstandingBalance).toBe(0)
    const stored = await Booking.findById(fixture.booking._id).lean()
    expect(stored?.cancellationRecord?.keptPerD2).toBe(0)
    const payments = await paymentsOf(fixture.booking._id)
    expect(payments.filter((p) => p.status === bookcarsTypes.RentalPaymentStatus.Posted)).toHaveLength(0)
  })

  it('6B: pickup 7h ahead, cancel full keeps the first day (300) and refunds the rest', async () => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture('d2-6b', { fromDate: from, toDate: to })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 1500)
    const plan = await refundPlanAsAdmin(fixture.booking._id.toString())
    expect(plan.status).toBe(200)
    expect(plan.body.d2Applies).toBe(true)
    expect(plan.body.firstDayRent).toBe(300)
    expect(plan.body.keptPerD2).toBe(300)
    expect(plan.body.totalRefund).toBe(2100)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.status).toBe('refunded')
    expect(response.body.refund.refundedRent).toBe(600)
    expect(response.body.refund.refundedDeposit).toBe(1500)
    expect(response.body.refund.keptPerD2).toBe(300)
    const receivable6b = await getContractReceivable((await Booking.findById(fixture.booking._id).lean()) as any)
    expect(receivable6b.outstandingBalance).toBe(0)
    const stored = await Booking.findById(fixture.booking._id).lean()
    expect(stored?.cancellationRecord?.keptPerD2).toBe(300)
    expect(stored?.cancellationRecord?.refundedRent).toBe(600)
    // Ledger: the rent leg keeps 300 Posted; the deposit is fully reversed.
    const payments = await paymentsOf(fixture.booking._id)
    const postedRent = payments.filter((p) => p.status === bookcarsTypes.RentalPaymentStatus.Posted && p.purpose === bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(postedRent).toHaveLength(1)
    expect(postedRent[0].amount).toBe(300)
    const reversed = payments.filter((p) => p.status === bookcarsTypes.RentalPaymentStatus.Reversed)
    expect(reversed).toHaveLength(3)
    // The refund plan on the cancelled booking still reports the kept
    // amount and a zero outstanding balance (N10).
    const planAfter = await refundPlanAsAdmin(fixture.booking._id.toString())
    expect(planAfter.status).toBe(200)
    expect(planAfter.body.outstandingBalance).toBe(0)
    expect(planAfter.body.keptPerD2).toBe(300)
  })

  it('6C: split rent legs, cancel full inside 24h keeps one whole rent leg (320)', async () => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture('d2-6c', { fromDate: from, toDate: to, rentalTotal: 960, depositAmount: 2000 })
    // Deposit oldest, then three daily rent legs — the D2 amount is a
    // prefix sum, as in the live 6C proof.
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 2000, new Date(Date.now() - 60000))
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 320)
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 320)
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 320)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.refundedRent).toBe(640)
    expect(response.body.refund.refundedDeposit).toBe(2000)
    expect(response.body.refund.keptPerD2).toBe(320)
    const payments = await paymentsOf(fixture.booking._id)
    const postedRent = payments.filter((p) => p.status === bookcarsTypes.RentalPaymentStatus.Posted && p.purpose === bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(postedRent).toHaveLength(1)
    expect(postedRent[0].amount).toBe(320)
  })

  it('deposit-only inside 24h: nothing to keep, the deposit refunds in full', async () => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture('d2-deposit-only', {
      fromDate: from, toDate: to, status: bookcarsTypes.BookingStatus.Deposit, amountDueNow: 1500,
    })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 1500)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.refundedDeposit).toBe(1500)
    expect(response.body.refund.refundedRent).toBe(0)
    expect(response.body.refund.keptPerD2).toBe(0)
  })

  it('one-day rental inside 24h: the whole (only) day is kept', async () => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 1 * 86400000)
    const fixture = await makeFixture('d2-one-day', { fromDate: from, toDate: to, rentalTotal: 300 })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 300)
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 1500)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.refundedRent).toBe(0)
    expect(response.body.refund.refundedDeposit).toBe(1500)
    expect(response.body.refund.keptPerD2).toBe(300)
    const payments = await paymentsOf(fixture.booking._id)
    const postedRent = payments.filter((p) => p.status === bookcarsTypes.RentalPaymentStatus.Posted && p.purpose === bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(postedRent).toHaveLength(1)
    expect(postedRent[0].amount).toBe(300)
  })

  it('Stripe leg inside 24h: provider refund is partial (600 of 900), retry resumes without double refund', async () => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture('d2-stripe-partial', { fromDate: from, toDate: to })
    await postCard(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900, 'pi_r11w11a_stripe')
    stripeRefundCreate.mockRejectedValueOnce(new Error('card_declined'))
    const failed = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(failed.status).toBe(502)
    expect(failed.text).toContain('REFUND_FAILED')
    const stillPaid = await Booking.findById(fixture.booking._id).lean()
    expect(stillPaid?.status).toBe(bookcarsTypes.BookingStatus.Paid)
    const untouched = await paymentsOf(fixture.booking._id)
    expect(untouched).toHaveLength(1)
    expect(untouched[0].status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(untouched[0].amount).toBe(900)
    // The provider refund was attempted for the partial amount only.
    expect(stripeRefundCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_r11w11a_stripe', amount: 60000 },
      expect.anything(),
    )
    const retried = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(retried.status).toBe(200)
    expect(retried.body.refund.refundedRent).toBe(600)
    expect(retried.body.refund.keptPerD2).toBe(300)
    expect(stripeRefundCreate).toHaveBeenCalledTimes(2)
    const payments = await paymentsOf(fixture.booking._id)
    const postedRent = payments.filter((p) => p.status === bookcarsTypes.RentalPaymentStatus.Posted && p.purpose === bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(postedRent).toHaveLength(1)
    expect(postedRent[0].amount).toBe(300)
  })
})

describe('R11-N10 — cancelled bookings owe nothing', () => {
  it('cancel with refund none on a paid booking: money kept, outstanding balance 0', async () => {
    const fixture = await makeFixture('n10-none')
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 1500)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'No-show, no refund per staff decision', refundDecision: 'none' })
    expect(response.status).toBe(200)
    expect(response.body.refund.status).toBe('none')
    const receivableNone = await getContractReceivable((await Booking.findById(fixture.booking._id).lean()) as any)
    expect(receivableNone.outstandingBalance).toBe(0)
    const stored = await Booking.findById(fixture.booking._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
  })
})

describe('R12-NEW-05 — D2 kept day is TTC', () => {
  const vatOnFixture = async (label: string) => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture(label, { fromDate: from, toDate: to })
    await User.updateOne({ _id: fixture.supplier._id }, { vatEnabled: true, vatRate: 20 })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    return fixture
  }

  it('VAT-on 20%: the kept day is the TTC first day (360 of 900), not the HT day (300)', async () => {
    const fixture = await vatOnFixture('n05-vat-on')
    const plan = await refundPlanAsAdmin(fixture.booking._id.toString())
    expect(plan.status).toBe(200)
    expect(plan.body.firstDayRent).toBe(360)
    expect(plan.body.keptPerD2).toBe(360)
    expect(plan.body.totalRefund).toBe(540)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.refundedRent).toBe(540)
    expect(response.body.refund.keptPerD2).toBe(360)
    const stored = await Booking.findById(fixture.booking._id).lean()
    expect(stored?.cancellationRecord?.keptPerD2).toBe(360)
  })

  it('VAT-off control: the kept day is unchanged (300 of 900)', async () => {
    const from = new Date(Date.now() + 7 * 3600 * 1000)
    const to = new Date(from.getTime() + 3 * 86400000)
    const fixture = await makeFixture('n05-vat-off', { fromDate: from, toDate: to })
    await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    const plan = await refundPlanAsAdmin(fixture.booking._id.toString())
    expect(plan.status).toBe(200)
    expect(plan.body.firstDayRent).toBe(300)
    expect(plan.body.keptPerD2).toBe(300)
    expect(plan.body.totalRefund).toBe(600)
    const response = await cancelAsAdmin(fixture.booking._id.toString(), { reason: 'Customer cancelled inside 24h', refundDecision: 'full' })
    expect(response.status).toBe(200)
    expect(response.body.refund.refundedRent).toBe(600)
    expect(response.body.refund.keptPerD2).toBe(300)
  })
})
