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

// GA round-9 Wave 4a — the 30 P3s (R9-30–R9-59). Backend coverage for
// the twelve gaps with server-observable behaviour; the UI gaps
// (R9-43–R9-59) are covered by build + code review (no frontend
// suite exists). All fixtures are synthetic and removed by exact ID
// in afterAll. (Mocks copied from the Wave-7 file: the app + mailer
// must load mocked.)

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
const mailSendMock: any = jest.fn(async () => ({ messageId: 'w4a-test-message-id' }))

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
let runAutoReminderPass: (now?: Date, opts?: { force?: boolean }) => Promise<{
  skipped: boolean, pickups: number, returns: number, holdExpiring: number, paymentDue: number,
  missedPickup: number, overdue: number, overdueEscalated: number, confirmedUnpaid: number,
  expiries: number, recaps: number, staleWorkOrders: number, pendingRefunds: number,
}>
let runCheckoutSweep: (now?: Date) => Promise<{ checked: number, abandonedDraftsTrashed: number, errors: number }>
let rollbackDepositSettlement: (bookingId: mongoose.Types.ObjectId, attemptStart: Date) => Promise<void>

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
    email: `r9w4a-${label}-${suffix}-${rand()}@test.bookcars.ma`,
    fullName: `R9W4a ${label}`,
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
  ;({ runAutoReminderPass } = await import('../src/utils/autoReminders'))
  ;({ runCheckoutSweep } = await import('../src/utils/checkoutSweeper'))
  ;({ rollbackDepositSettlement } = await import('../src/controllers/contractOperationController'))
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency-owner', bookcarsTypes.UserType.Supplier, true)
  supplierToken = await tokenFor(supplier._id)
  manager = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  managerToken = await tokenFor(manager._id)
  driver = await makeUser('driver', bookcarsTypes.UserType.User, false)
  const value = await LocationValue.create({ language: 'en', value: `R9W4a SFO ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  car = await Car.create({
    name: `R9W4a Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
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
  mailSendMock.mockResolvedValue({ messageId: 'w4a-test-message-id' })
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

describe('R9-30 — already-refunded charge is a successful refund, not a 500', () => {
  test('stray succeeded intent whose refund is already done answers 409 (refunded), not 500', async () => {
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentIntentId: 'pi_other_w4a',
    })
    stripeIntentRetrieve.mockResolvedValue({ id: 'pi_stray_w4a', status: 'succeeded' })
    stripeRefundCreate.mockRejectedValue(Object.assign(
      new Error('Charge ch_w4a has already been refunded'),
      { code: 'charge_already_refunded' },
    ))
    const res = await appRequest(app)
      .post('/api/confirm-payment-intent')
      .send({ bookingId: String(booking._id), paymentIntentId: 'pi_stray_w4a' })
    expect(res.statusCode).toBe(409)
    expect(String(res.text)).toContain('payment was refunded')
  })
})

describe('R9-31 — rollback clears the stale shortfall flag', () => {
  test('flag clears when the expected balance is back at/above zero', async () => {
    const booking = await makeBooking()
    const session = await CashSession.create({
      supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD',
      openedAt: new Date(), openedBy: supplier._id, openingBalance: 1000,
      status: bookcarsTypes.CashSessionStatus.Open,
      reversalShortfall: 500, reversalShortfallAt: new Date(), reversalShortfallNote: 'R9-31 test flag',
    })
    fixtureSessionIds.push(session._id)
    const reversal = await makePayment(booking._id, {
      idempotencyKey: `deposit-settlement-return-${booking._id}-w4a`,
      direction: bookcarsTypes.RentalPaymentDirection.Debit, amount: 500,
    })
    const movement = await CashMovement.create({
      supplier: supplier._id, session: session._id, account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD', date: new Date(), direction: bookcarsTypes.CashMovementDirection.Out,
      amount: 500, source: bookcarsTypes.CashMovementSource.Manual, status: 'confirmed',
      rentalPayment: reversal._id,
    })
    fixtureMovementIds.push(movement._id)
    await rollbackDepositSettlement(booking._id, new Date(Date.now() - 60000)) // R15-B16: attempt start precedes its rows
    expect(await RentalPayment.findById(reversal._id)).toBeNull()
    expect(await CashMovement.findById(movement._id)).toBeNull()
    const after = await CashSession.findById(session._id).lean()
    expect(after?.reversalShortfall).toBeUndefined()
    expect(after?.reversalShortfallAt).toBeUndefined()
    expect(after?.reversalShortfallNote).toBeUndefined()
  })

  test('flag is kept while another live reversal still leaves the drawer negative', async () => {
    const booking = await makeBooking()
    const session = await CashSession.create({
      supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD',
      openedAt: new Date(), openedBy: supplier._id, openingBalance: 100,
      status: bookcarsTypes.CashSessionStatus.Open,
      reversalShortfall: 900, reversalShortfallAt: new Date(), reversalShortfallNote: 'R9-31 test flag',
    })
    fixtureSessionIds.push(session._id)
    const doomed = await makePayment(booking._id, {
      idempotencyKey: `deposit-settlement-return-${booking._id}-w4a`,
      direction: bookcarsTypes.RentalPaymentDirection.Debit, amount: 500,
    })
    const doomedMovement = await CashMovement.create({
      supplier: supplier._id, session: session._id, account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD', date: new Date(), direction: bookcarsTypes.CashMovementDirection.Out,
      amount: 500, source: bookcarsTypes.CashMovementSource.Manual, status: 'confirmed',
      rentalPayment: doomed._id,
    })
    fixtureMovementIds.push(doomedMovement._id)
    // A second live reversal that does NOT match the rollback's
    // idempotency-key pattern: it survives the rollback and still
    // justifies the flag (100 opening - 500 live = -400).
    const live = await makePayment(booking._id, {
      idempotencyKey: `other-reversal-${rand()}`,
      direction: bookcarsTypes.RentalPaymentDirection.Debit, amount: 500,
    })
    const liveMovement = await CashMovement.create({
      supplier: supplier._id, session: session._id, account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD', date: new Date(), direction: bookcarsTypes.CashMovementDirection.Out,
      amount: 500, source: bookcarsTypes.CashMovementSource.Manual, status: 'confirmed',
      rentalPayment: live._id,
    })
    fixtureMovementIds.push(liveMovement._id)
    await rollbackDepositSettlement(booking._id, new Date(Date.now() - 60000)) // R15-B16: attempt start precedes its rows
    expect(await CashMovement.findById(liveMovement._id)).not.toBeNull()
    const after = await CashSession.findById(session._id).lean()
    expect(after?.reversalShortfall).toBe(900)
  })
})

describe('R9-32 — 30-day escalation ages from the completion date', () => {
  test('Completed-with-balance closed 31 days ago escalates to the owner', async () => {
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      from: at(-40), to: at(-35), price: 1000,
      closeWithBalance: {
        reason: 'R9-32 test close', recordedAt: at(-31), recordedBy: supplier._id,
      },
    })
    const result = await runAutoReminderPass(new Date(), { force: true })
    expect(result.overdueEscalated).toBeGreaterThanOrEqual(1)
    const rows = await deliveries({ templateKey: 'auto.overdueEscalate', subjectId: String(booking._id) })
    expect(rows.length).toBeGreaterThanOrEqual(1)
  })
})

describe('R9-34 — reminder counts count events, not delivery rows', () => {
  test('weekly overdue says #1 then #2 (not #3/#4 from the 2-row fan-out)', async () => {
    // Lifecycle Active (not Confirmed): a Confirmed booking whose
    // pickup is >7 days past is auto-no-showed by the week-1 pass
    // (R10-C10, MISSED_PICKUP_CHASE_DAYS), so week 2 would find the
    // booking Cancelled and the repeat would never fire. An Active
    // booking past `to` is never a no-show candidate and is the true
    // overdue shape (car out, money owed).
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      from: at(-12), to: at(-10), price: 1000,
    })
    const week1 = new Date()
    await runAutoReminderPass(week1, { force: true })
    let rows = await deliveries({ templateKey: 'auto.overdue', subjectId: String(booking._id), status: 'sent' })
    expect(rows.length).toBeGreaterThanOrEqual(1)
    expect(rows.some((row) => String(row.body || '').includes('reminder #1'))).toBe(true)
    expect(rows.some((row) => String(row.body || '').includes('reminder #3'))).toBe(false)
    const week2 = new Date(week1.getTime() + 7 * day)
    await runAutoReminderPass(week2, { force: true })
    rows = await deliveries({ templateKey: 'auto.overdue', subjectId: String(booking._id), status: 'sent' })
    expect(rows.some((row) => String(row.body || '').includes('reminder #2'))).toBe(true)
    expect(rows.some((row) => String(row.body || '').includes('reminder #4'))).toBe(false)
    // The receivables row counts the same two events, not the ~5 rows/week.
    const res = await appRequest(app)
      .get('/api/rental-payments/overdue')
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.statusCode).toBe(200)
    const body = res.body as { rows?: { booking?: { _id?: string }, reminderCount?: number }[] }
    const row = body.rows?.find((r) => String(r.booking?._id) === String(booking._id))
    expect(row).toBeDefined()
    expect(row?.reminderCount).toBe(2)
  })
})

describe('R9-35 — overdue schedules repeat weekly, Due stays once-ever', () => {
  test('overdue schedule notifies in week 1 and again in week 2; Due notifies once', async () => {
    const overdueSchedule = await MaintenanceSchedule.create({
      supplier: supplier._id, car: car._id,
      type: bookcarsTypes.MaintenanceExpenseType.Maintenance,
      title: 'R9-35 overdue', status: bookcarsTypes.MaintenanceScheduleStatus.Overdue,
      nextDueDate: at(-10),
    } as any)
    fixtureScheduleIds.push(overdueSchedule._id)
    const dueSchedule = await MaintenanceSchedule.create({
      supplier: supplier._id, car: car._id,
      type: bookcarsTypes.MaintenanceExpenseType.Maintenance,
      title: 'R9-35 due', status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming,
      nextDueDate: at(10),
    } as any)
    fixtureScheduleIds.push(dueSchedule._id)
    const week1 = new Date()
    await runAutoReminderPass(week1, { force: true })
    const week2 = new Date(week1.getTime() + 7 * day)
    await runAutoReminderPass(week2, { force: true })
    const overdueKeys = await NotificationDelivery.distinct('dedupeKey', {
      supplier: supplier._id, templateKey: 'auto.expiry',
      subjectType: 'maintenance-schedule', subjectId: String(overdueSchedule._id), status: 'sent',
    })
    expect(overdueKeys.length).toBe(2)
    const dueKeys = await NotificationDelivery.distinct('dedupeKey', {
      supplier: supplier._id, templateKey: 'auto.expiry',
      subjectType: 'maintenance-schedule', subjectId: String(dueSchedule._id), status: 'sent',
    })
    expect(dueKeys.length).toBe(1)
  })
})

describe('R9-36 — overdue list covers money-overdue rows, kinds distinguished', () => {
  test('Confirmed-unpaid and Completed-with-balance appear as money; Active past-to as car-return; Draft excluded', async () => {
    const carReturn = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      from: at(-5), to: at(-1), price: 1000,
    })
    const moneyConfirmed = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: at(-10), to: at(-2), price: 1000,
    })
    const moneyCompleted = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      from: at(-8), to: at(-3), price: 1000,
      closeWithBalance: { reason: 'R9-36 test close', recordedAt: at(-3), recordedBy: supplier._id },
    })
    const draft = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      from: at(-20), to: at(-12), price: 1000,
    })
    // The route is POST (bookingRoutes: .post(authJwt, agencyAuth...)) —
    // a GET 404s. Empty body: the handler derives the supplier scope
    // from the signed-in supplier user.
    const res = await appRequest(app)
      .post('/api/overdue-bookings/1/10/en')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(res.statusCode).toBe(200)
    const resultData = (res.body as unknown[])[0] as { resultData?: { booking?: { _id?: string }, kind?: string }[] }
    const byId = new Map((resultData.resultData || []).map((row) => [String(row.booking?._id), row.kind]))
    expect(byId.get(String(carReturn._id))).toBe('car-return')
    expect(byId.get(String(moneyConfirmed._id))).toBe('money')
    expect(byId.get(String(moneyCompleted._id))).toBe('money')
    expect(byId.has(String(draft._id))).toBe(false)
  })
})

describe('R9-37 — post-close restamp needs a second-person approval over threshold', () => {
  const openCashSession = async () => {
    const res = await appRequest(app)
      .post('/api/cash/sessions')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ account: bookcarsTypes.CashAccountType.Cash, openingBalance: 20000 })
    expect(res.statusCode).toBe(201)
    const session = res.body as { _id: string }
    fixtureSessionIds.push(new mongoose.Types.ObjectId(session._id))
    return session._id
  }

  test('confirming a carried 15,000 Out refuses 409 without approval, succeeds with a manager-approved gate', async () => {
    const sessionId = await openCashSession()
    const movement = await CashMovement.create({
      supplier: supplier._id, session: new mongoose.Types.ObjectId(sessionId),
      account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD', date: new Date(),
      direction: bookcarsTypes.CashMovementDirection.Out, amount: 15000,
      source: bookcarsTypes.CashMovementSource.Manual, status: 'pending',
    })
    fixtureMovementIds.push(movement._id)
    const closeRes = await appRequest(app)
      .post(`/api/cash/sessions/${sessionId}/close`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ countedClosingBalance: 20000, acknowledgePending: true, pendingCarryReason: 'R9-37 test carry' })
    expect(closeRes.statusCode).toBe(200)
    const confirmUrl = `/api/cash/sessions/${sessionId}/movements/${movement._id}/confirm`
    const refused = await appRequest(app)
      .post(confirmUrl)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(refused.statusCode).toBe(409)
    expect(String(refused.text)).toContain('discrepancy')
    const approval = await Approval.create({
      supplier: supplier._id, subjectType: 'cash-session-close', subject: sessionId,
      amount: 15000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
      requestedBy: supplier._id, decidedBy: manager._id, decidedAt: new Date(),
      reason: 'R9-37 test approval',
    })
    fixtureApprovalIds.push(approval._id)
    const allowed = await appRequest(app)
      .post(confirmUrl)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(allowed.statusCode).toBe(200)
    const session = await CashSession.findById(sessionId).lean()
    expect(session?.discrepancy).toBe(15000)
  })
})

describe('R9-38 — concurrent double-open answers 409, never a generic 400', () => {
  test('two concurrent opens: one 201, one 409 with the existing wording', async () => {
    const [first, second] = await Promise.allSettled([
      appRequest(app).post('/api/cash/sessions').set(env.X_ACCESS_TOKEN, supplierToken)
        .send({ account: bookcarsTypes.CashAccountType.Bank, openingBalance: 0 }),
      appRequest(app).post('/api/cash/sessions').set(env.X_ACCESS_TOKEN, supplierToken)
        .send({ account: bookcarsTypes.CashAccountType.Bank, openingBalance: 0 }),
    ])
    const statuses = [first, second].map((r) => (r.status === 'fulfilled' ? r.value.statusCode : -1)).sort()
    expect(statuses).toEqual([201, 409])
    const created = [first, second].find((r) => r.status === 'fulfilled' && r.value.statusCode === 201)
    if (created && created.status === 'fulfilled') {
      fixtureSessionIds.push(new mongoose.Types.ObjectId((created.value.body as { _id: string })._id))
    }
    const refused = [first, second].find((r) => r.status === 'fulfilled' && r.value.statusCode === 409)
    if (refused && refused.status === 'fulfilled') {
      expect(String(refused.value.text)).toContain('An open cash session already exists')
    }
  })
})

describe('R9-39 — return before the rental starts re-prices as one day', () => {
  test('early handover then immediate return before from charges one day and ends the contract at from (never full price for zero days, never an inverted range)', async () => {
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: at(1), to: at(3), price: 200, deposit: 0,
    })
    await makePayment(booking._id, { amount: 200, purpose: bookcarsTypes.RentalPaymentPurpose.Rent })
    // Inspections require the referenced files to exist on disk
    // (MISSING_CONTRACT_FILE otherwise): the upload endpoint would
    // have stored them as inspection_<bookingId>_<name>.
    const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])
    for (const name of ['handover.jpg', 'return.jpg']) {
      const filename = `inspection_${booking._id}_${name}`
      fs.writeFileSync(path.resolve(env.CDN_CONTRACTS, filename), photoBytes)
      fixtureSnapshotFiles.push(filename)
    }
    const handover = await appRequest(app)
      .post(`/api/contract-operations/${booking._id}/handover`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ occurredAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), odometer: 100, fuelLevel: 80, photoFiles: ['handover.jpg'] })
    expect(handover.statusCode).toBe(201)
    const ret = await appRequest(app)
      .post(`/api/contract-operations/${booking._id}/return`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ occurredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(), odometer: 120, photoFiles: ['return.jpg'] })
    expect(ret.statusCode).toBe(201)
    const after = await Booking.findById(booking._id).lean()
    // 2 scheduled days at 200 MAD = 100/day; one day used.
    expect(after?.price).toBe(100)
    expect(after?.earlyReturn?.actualDays).toBe(1)
    // `to` clamps to `from` (zero-length window), never before it.
    expect(new Date(after!.to).getTime()).toBe(new Date(after!.from).getTime())
    expect(after?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.ReturnReview)
  })
})

describe('R9-40 — TTL index keeps money-carrying holds out of hard-delete reach', () => {
  test('Booking TTL index carries the partial filter excluding held/refund-failed/provider-error', () => {
    const ttl = (Booking.schema.indexes() as unknown[][]).find((entry) => {
      const opts = entry[1] as Record<string, unknown> | undefined
      return opts?.name === 'bookingExpireAt' || (entry[0] as Record<string, unknown>)?.expireAt !== undefined
    })
    expect(ttl).toBeDefined()
    const opts = ttl![1] as { partialFilterExpression?: { reconciliationStatus?: { $in?: (string | null)[] } } }
    // Positive form: missing/null (the common case) or 'refunded'.
    // $nin is not supported in partial index filters, so the three
    // protected stamps are excluded by omission, not negation.
    expect(opts.partialFilterExpression?.reconciliationStatus?.$in).toEqual([null, 'refunded'])
  })
})

describe('R9-41 — abandoned admin drafts are trashed by the sweep', () => {
  test('stale money-less draft trashed; touched, money-carrying and pay-later drafts kept', async () => {
    const stale = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      from: at(5), to: at(7), price: 100,
    })
    await Booking.collection.updateOne({ _id: stale._id }, { $set: { updatedAt: new Date(Date.now() - 8 * day) } })
    const touched = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      from: at(5), to: at(7), price: 100,
    })
    const moneyDraft = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      from: at(5), to: at(7), price: 100,
    })
    await Booking.collection.updateOne({ _id: moneyDraft._id }, { $set: { updatedAt: new Date(Date.now() - 8 * day) } })
    await makePayment(moneyDraft._id, { amount: 100 })
    const holdDraft = await makeBooking({
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      from: at(5), to: at(7), price: 100,
      expireAt: at(2),
    })
    await Booking.collection.updateOne({ _id: holdDraft._id }, { $set: { updatedAt: new Date(Date.now() - 8 * day) } })
    const summary = await runCheckoutSweep(new Date())
    expect(summary.abandonedDraftsTrashed).toBe(1)
    const staleAfter = await Booking.findById(stale._id).lean()
    expect(staleAfter?.deletedAt).toBeTruthy()
    expect(staleAfter?.deleteReason).toContain('Abandoned admin draft')
    expect((await Booking.findById(touched._id).lean())?.deletedAt).toBeFalsy()
    expect((await Booking.findById(moneyDraft._id).lean())?.deletedAt).toBeFalsy()
    expect((await Booking.findById(holdDraft._id).lean())?.deletedAt).toBeFalsy()
  })
})

describe('R9-42 — push leg skips recipients with no token', () => {
  test('a pass with zero push tokens writes no push rows and still delivers in-app + email', async () => {
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Deposit,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: at(-12), to: at(-10), price: 1000,
    })
    const result = await runAutoReminderPass(new Date(), { force: true })
    expect(result.skipped).toBe(false)
    expect(result.overdue).toBeGreaterThanOrEqual(1)
    const pushRows = await deliveries({ templateKey: 'auto.overdue', subjectId: String(booking._id), channel: 'push' })
    expect(pushRows).toHaveLength(0)
    const otherRows = await deliveries({ templateKey: 'auto.overdue', subjectId: String(booking._id) })
    expect(otherRows.length).toBeGreaterThanOrEqual(1)
    expect(otherRows.some((row) => row.channel === 'inApp' || row.channel === 'email')).toBe(true)
  })
})

describe('R9-33 — legacy null-status rows count as posted', () => {
  test('null-status BankTransfer debit reversal flags wire-pending and nets the split', async () => {
    const booking = await makeBooking({
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: at(-10), to: at(-8), price: 300,
      cancellationRecord: {
        reason: 'R9-33 test cancel', cancelledAt: new Date(),
        refundStatus: 'pending', refundDecision: 'full',
        rentPaid: 300, depositPaid: 0, refundedRent: 0, refundedDeposit: 0, refundedCharge: 0,
      },
    })
    await makePayment(booking._id, {
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, amount: 300,
    })
    const reversal = await makePayment(booking._id, {
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, amount: 300,
    })
    // Legacy row: the status field predates the enum — unset it
    // directly (the model default would re-apply 'posted').
    await RentalPayment.updateOne({ _id: reversal._id }, { $set: { status: null } })
    const res = await appRequest(app)
      .get('/api/rental-payments/pending-refunds')
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.statusCode).toBe(200)
    const body = res.body as { rows?: { booking?: { _id?: string }, wireRefundPending?: boolean, methods?: { method?: string, amount?: number }[] }[] }
    const row = body.rows?.find((r) => String(r.booking?._id) === String(booking._id))
    expect(row).toBeDefined()
    expect(row?.wireRefundPending).toBe(true)
    // 22 Dec wire rule: a bank-transfer debit with no bank movement
    // is money NOT yet sent, so it must not shrink the per-method
    // split — the full 300 is still owed back by bank transfer.
    expect((row as { amount?: number })?.amount).toBe(300)
    const bankTransfer = row?.methods?.find((m) => m.method === bookcarsTypes.RentalPaymentMethod.BankTransfer)
    expect(bankTransfer?.amount).toBe(300)
  })
})
