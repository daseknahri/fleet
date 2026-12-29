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
import Approval from '../src/models/Approval'
import { postRentalPayment } from '../src/utils/ledger'
import { saveBookingsWithAvailability } from '../src/utils/bookingReservationHelper'

// R11 W11-C — the eight P3 gaps from the round-11 flaw hunt
// (gap-hunt-round11-2026-12-04.md), each pinned here so a future
// change that re-opens one fails loudly. Same harness as r11w11a/b:
// mocked providers (no Stripe/PayPal credentials, no live money)
// against the real Mongo-backed app.
//
//  - N06: approval rows for 'cash-session-close' + 'booking-cancel'
//    carry a subjectUrl + subjectLabel (route + human label) instead
//    of rendering the raw kebab type. The admin TYPE_ lang keys and
//    the type filter are admin-UI — covered by the admin build.
//  - N07: a partial cancel that fails mid-loop on a non-REFUND_FAILED
//    error still records the legs already reversed (progress before
//    the 409 return and before the rethrow), so a retry resumes from
//    the remaining legs. The plain-rethrow path has no deterministic
//    trigger without heavy mocking — it shares the same helper and is
//    covered by code inspection (see the wave record).
//  - N08: new cars are seeded bookingReservationVersion 0 by the
//    schema default, and concurrent first bumps on a field-less
//    (legacy) car both succeed with the version advancing by exactly
//    2 — the atomic conditional update + CarVersionConflictError
//    retry detect the conflict, so the $exists leg cannot silently
//    double-bump. The w11c migration seeds 0 on every car missing
//    the field; the leg is dropped by a follow-up once the migration
//    is confirmed on live.
//  - N09: two concurrent post-close confirms where each alone is
//    below the 10,000 MAD threshold but the pair exceeds an approval
//    covering 10,000 — exactly one is refused (409), one movement
//    stays pending, and the stored discrepancy is the confirmed
//    one's figure only. (In-process the pre-save gate catches the
//    second confirm; the restamp guard + rollback is the cross-process
//    defence for the same invariant — see the wave record.)
//  - N11: an identical idempotency replay returns the original
//    payment with 201 (the intended contract — a retry after a
//    dropped response must not double-post); a MUTATED retry under
//    the same key answers 409.
//  - N13: getRating shares the checkout rate limiter with
//    submitRating — a burst past the bucket 429s.
//  - N17: status-pill dedup is admin-UI only — covered by the admin
//    build + Playwright + the screenshot check (see the wave record).
//  - N18: the supplier view counts non-trashed cars only (a retired
//    car no longer inflates the count), same predicate family as the
//    fleet summary.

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

// N13 — the rate limiter reads Redis through this module; the real
// client would fail fast in the test env and the limiter would fail
// open, so the burst test replaces it with the same in-memory token
// bucket f4Lifecycle uses (capacity, refill per interval, per-key
// state), plus the lifecycle/cache methods other importers need.
const mockBuckets = new Map<string, { tokens: number, lastTime: number }>()
const mockRedis = {
  eval: async (_script: string, _numKeys: number, key: string, capacity: number, refillRateMs: number, now: number) => {
    let bucket = mockBuckets.get(key)
    if (!bucket) {
      bucket = { tokens: capacity, lastTime: now }
      mockBuckets.set(key, bucket)
    } else {
      const passed = now - bucket.lastTime
      const add = Math.floor(passed / refillRateMs)
      if (add > 0) {
        bucket.tokens = Math.min(capacity, bucket.tokens + add)
        bucket.lastTime += add * refillRateMs
      }
    }
    if (bucket.tokens > 0) {
      bucket.tokens -= 1
      return [1, bucket.tokens]
    }
    return [0, bucket.tokens]
  },
  on: () => undefined,
  quit: async () => undefined,
  disconnect: () => undefined,
  get: async () => null,
  set: async () => 'OK',
  del: async () => 0,
  expire: async () => 0,
  hgetall: async () => ({}),
  hmget: async () => [],
  hmset: async () => 'OK',
  exists: async () => 0,
  keys: async () => [],
}
jest.unstable_mockModule('../src/config/redis.js', () => ({
  default: mockRedis,
  redis: mockRedis,
}))

let app: any
let adminToken: string
let adminId: string

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const at = (days: number) => new Date(Date.now() + days * 86400000)

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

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
}

const makeFixture = async (label: string, opts: FixtureOpts = {}) => {
  const supplier = await User.create({
    email: `r11w11c-supplier-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R11 W11-C Supplier ${label}`,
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
    email: `r11w11c-driver-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R11 W11-C Driver ${label}`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `R11 W11-C Airport ${label}` })
  fixtureLocationValueIds.push(valueEn._id)
  const location = await Location.create({ country: oid(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const car = await Car.create({
    name: `R11 W11-C car ${label}`, supplier: supplier._id, minimumAge: 21,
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
    sessionId: opts.sessionId ?? `r11w11c-session-${rand()}`,
    reference: opts.reference ?? `GA-261204-${rand().slice(0, 4).toUpperCase()}`,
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

const postCash = async (booking: any, purpose: bookcarsTypes.RentalPaymentPurpose, amount: number, date?: Date, idempotencyKey?: string) =>
  postRentalPayment({
    bookingId: booking._id.toString(),
    date: date ?? new Date(),
    amount,
    currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    actorId: adminId,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  })

const supplierTokenFor = (supplierId: mongoose.Types.ObjectId) =>
  authHelper.encryptJWT({ id: supplierId.toString() })

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r11w11c-admin', email: `r11w11c-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin, active: true, verified: true,
  })
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })
  stripeRefundCreate.mockResolvedValue({ id: 're_r11w11c_test' })
  stripePaymentIntentsRetrieve.mockResolvedValue({ id: 'pi_r11w11c_default', status: 'succeeded' })
  paypalRefundCapture.mockResolvedValue({})
})

afterAll(async () => {
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

afterEach(async () => {
  const sessionIds = (await CashSession.find({ supplier: { $in: fixtureUserIds } }).select('_id').lean()).map((s: any) => s._id)
  await Approval.deleteMany({ supplier: { $in: fixtureUserIds } })
  await CashMovement.deleteMany({ session: { $in: sessionIds } })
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
  mockBuckets.clear()
  jest.resetAllMocks()
  mailSendMock.mockResolvedValue({})
  stripeRefundCreate.mockResolvedValue({ id: 're_r11w11c_test' })
  stripePaymentIntentsRetrieve.mockResolvedValue({ id: 'pi_r11w11c_default', status: 'succeeded' })
  paypalRefundCapture.mockResolvedValue({})
})

describe('R11-N06 — approval rows for cash-session-close + booking-cancel carry a link and a label', () => {
  it('booking-cancel points at the booking with a Cancellation label; cash-session-close points at /caisse with the session label', async () => {
    const fixture = await makeFixture('n06')
    const session: any = await CashSession.findOne({ supplier: fixture.supplier._id }).lean()
    expect(session).toBeDefined()
    await Approval.create({
      supplier: fixture.supplier._id, subjectType: 'booking-cancel', subject: fixture.booking._id.toString(),
      amount: 500, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Pending, requestedBy: adminId,
    })
    await Approval.create({
      supplier: fixture.supplier._id, subjectType: 'cash-session-close', subject: session._id.toString(),
      amount: 12000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Pending, requestedBy: adminId,
    })
    const response = await appRequest(app).get('/api/approvals').set(env.X_ACCESS_TOKEN, adminToken)
    expect(response.status).toBe(200)
    const rows = response.body.rows as any[]
    const cancelRow = rows.find((r) => r.subjectType === 'booking-cancel' && String(r.subject) === fixture.booking._id.toString())
    expect(cancelRow).toBeDefined()
    expect(cancelRow.subjectUrl).toBe(`/update-booking?b=${fixture.booking._id.toString()}`)
    expect(cancelRow.subjectLabel).toBe(`Cancellation — ${fixture.booking.reference}`)
    const sessionRow = rows.find((r) => r.subjectType === 'cash-session-close' && String(r.subject) === session._id.toString())
    expect(sessionRow).toBeDefined()
    expect(sessionRow.subjectUrl).toBe('/caisse')
    const opened = new Date(session.openedAt).toISOString().slice(0, 10)
    expect(sessionRow.subjectLabel).toBe(`Cash session close — Cash ${opened}`)
  })
})

describe('R11-N07 — partial-cancel progress is recorded before a non-REFUND_FAILED failure', () => {
  it('a conflicting idempotency key on the second leg: 409, and the first leg is recorded on the booking', async () => {
    const fixture = await makeFixture('n07')
    const pay1 = await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 300)
    const pay2 = await postCash(fixture.booking, bookcarsTypes.RentalPaymentPurpose.Rent, 200)
    // The second leg's cancel key is already used by a different
    // payment (a deposit leg, so the partial prefix sums still break
    // after the two rent legs): its reversal throws
    // DUPLICATE_IDEMPOTENCY_KEY, a LedgerError that is NOT
    // REFUND_FAILED — the old code returned 409 without recording.
    await postCash(
      fixture.booking,
      bookcarsTypes.RentalPaymentPurpose.Deposit,
      999,
      undefined,
      `cancel-refund-${fixture.booking._id.toString()}-${pay2._id.toString()}`,
    )
    const response = await appRequest(app)
      .post(`/api/bookings/${fixture.booking._id.toString()}/cancel`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        reason: 'R11-N07 test cancel',
        refundDecision: 'partial',
        partialRefundAmount: 500,
        partialRefundReason: 'R11-N07 partial refund',
      })
    expect(response.status).toBe(409)
    const stored: any = await Booking.findById(fixture.booking._id).lean()
    expect(stored?.partialCancelRefund).toBeDefined()
    expect(stored.partialCancelRefund.reason).toContain('Cancel failed after 1 refund(s)')
    expect(stored.partialCancelRefund.legs).toHaveLength(1)
    expect(String(stored.partialCancelRefund.legs[0].paymentId)).toBe(pay1._id.toString())
    expect(stored.partialCancelRefund.legs[0].amount).toBe(300)
    // The first leg IS reversed; the second is untouched — a retry
    // resumes from it instead of double-refunding the first.
    expect((await RentalPayment.findById(pay1._id).lean() as any)?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect((await RentalPayment.findById(pay2._id).lean() as any)?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
  })
})

describe('R11-N08 — car version is seeded at creation; concurrent first bumps on a legacy car do not double-bump', () => {
  it('a car created through the model carries bookingReservationVersion 0', async () => {
    const fixture = await makeFixture('n08-default')
    const version = (await Car.findById(fixture.car._id).select('+bookingReservationVersion').lean() as any)?.bookingReservationVersion
    expect(version).toBe(0)
  })

  it('two concurrent first bumps on a field-less car both succeed and the version advances by exactly 2', async () => {
    const fixture = await makeFixture('n08-race', { fromDate: at(10), toDate: at(12) })
    // Make the car a genuine legacy car: strip the field below Mongoose.
    await Car.collection.updateOne({ _id: fixture.car._id }, { $unset: { bookingReservationVersion: '' } })
    const before = (await Car.findById(fixture.car._id).select('+bookingReservationVersion').lean() as any)?.bookingReservationVersion
    expect(before).toBeUndefined()
    const snapshot = {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
      rentalTotal: 200, depositAmount: 250, amountDueNow: 200,
      amountDueNowInPaymentCurrency: 200, quotedAt: new Date(),
    }
    const base: any = {
      supplier: fixture.supplier._id, car: fixture.car._id, driver: fixture.driver._id,
      pickupLocation: fixture.location._id, dropOffLocation: fixture.location._id,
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
    const after = (await Car.findById(fixture.car._id).select('+bookingReservationVersion').lean() as any)?.bookingReservationVersion
    expect(after).toBe(2)
    expect(await Booking.countDocuments({ _id: { $in: [docA._id, docB._id] } })).toBe(2)
  })
})

describe('R11-N09 — concurrent post-close confirms past the threshold: exactly one is refused', () => {
  it('each confirm alone is below 10,000; the pair exceeds an approval covering 10,000 — one 200, one 409, discrepancy 6,000', async () => {
    const fixture = await makeFixture('n09')
    const supplierToken = await supplierTokenFor(fixture.supplier._id)
    const session: any = await CashSession.findOne({ supplier: fixture.supplier._id }).lean()
    expect(session).toBeDefined()
    // Two pending Out entries of 6,000 each, recorded directly (the
    // API only creates pending entries for counter-agent actors).
    const mov1 = await CashMovement.create({
      supplier: fixture.supplier._id, session: session._id, account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD', date: new Date(), direction: bookcarsTypes.CashMovementDirection.Out,
      amount: 6000, source: bookcarsTypes.CashMovementSource.Manual, status: 'pending', actor: adminId,
    })
    const mov2 = await CashMovement.create({
      supplier: fixture.supplier._id, session: session._id, account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD', date: new Date(), direction: bookcarsTypes.CashMovementDirection.Out,
      amount: 6000, source: bookcarsTypes.CashMovementSource.Manual, status: 'pending', actor: adminId,
    })
    // Close with the pendings explicitly carried; counted == expected
    // (pendings never count), so the close-time discrepancy is 0.
    const closed = await appRequest(app)
      .post(`/api/cash/sessions/${session._id.toString()}/close`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ countedClosingBalance: 100000, closingNote: 'R11-N09 test', acknowledgePending: true, pendingCarryReason: 'R11-N09 carried pendings' })
    expect(closed.status).toBe(200)
    // An Approved queue request covering 10,000 — enough for either
    // confirm alone, not for both (12,000) — decided by the admin,
    // not the supplier who confirms.
    await Approval.create({
      supplier: fixture.supplier._id, subjectType: 'cash-session-close', subject: session._id.toString(),
      amount: 10000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
      requestedBy: fixture.supplier._id, decidedBy: adminId, decidedAt: new Date(),
    })
    const confirmUrl = (movementId: mongoose.Types.ObjectId) =>
      `/api/cash/sessions/${session._id.toString()}/movements/${movementId.toString()}/confirm`
    const [r1, r2] = await Promise.all([
      appRequest(app).post(confirmUrl(mov1._id)).set(env.X_ACCESS_TOKEN, supplierToken).send({}),
      appRequest(app).post(confirmUrl(mov2._id)).set(env.X_ACCESS_TOKEN, supplierToken).send({}),
    ])
    const statuses = [r1.status, r2.status].sort()
    expect(statuses).toEqual([200, 409])
    const refused = r1.status === 409 ? r1 : r2
    expect(String(refused.text)).toContain('Post-close confirmation would move the discrepancy')
    // Exactly one movement confirmed, one still pending, and the
    // stored discrepancy is the confirmed one's 6,000 — never 12,000.
    const states = await CashMovement.find({ _id: { $in: [mov1._id, mov2._id] } }).select('status').lean()
    expect(states.filter((m: any) => m.status === 'confirmed')).toHaveLength(1)
    expect(states.filter((m: any) => m.status === 'pending')).toHaveLength(1)
    const afterSession: any = await CashSession.findById(session._id).lean()
    expect(afterSession?.discrepancy).toBe(6000)
  })
})

describe('R11-N11 — identical idempotency replay returns 201 with the original; a mutated retry answers 409', () => {
  const postPayment = (supplierToken: string, body: object) =>
    appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, supplierToken).send(body)

  it('same key + same payload: 201 twice, same _id, no second ledger row; different amount: 409', async () => {
    const fixture = await makeFixture('n11')
    const supplierToken = await supplierTokenFor(fixture.supplier._id)
    const body = {
      booking: fixture.booking._id.toString(),
      date: new Date().toISOString(),
      amount: 300,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      idempotencyKey: `r11w11c-n11-${rand()}`,
    }
    const first = await postPayment(supplierToken, body)
    expect(first.status).toBe(201)
    const countAfterFirst = await RentalPayment.countDocuments({ booking: fixture.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Rent })
    expect(countAfterFirst).toBe(1)
    const replay = await postPayment(supplierToken, body)
    expect(replay.status).toBe(201)
    expect(replay.body._id).toBe(first.body._id)
    expect(await RentalPayment.countDocuments({ booking: fixture.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Rent })).toBe(1)
    const mutated = await postPayment(supplierToken, { ...body, amount: 301 })
    expect(mutated.status).toBe(409)
    expect(await RentalPayment.countDocuments({ booking: fixture.booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Rent })).toBe(1)
  })
})

describe('R11-N13 — getRating is rate-limited like submitRating', () => {
  it('a burst past the checkout bucket 429s on getRating', async () => {
    expect((await import('../src/config/redis.js')).default).toBe(mockRedis)
    const fixture = await makeFixture('n13')
    const capacity = env.RATE_LIMIT_CAPACITY
    const statuses: number[] = []
    for (let i = 0; i < capacity + 5; i++) {
      const res = await appRequest(app)
        .get(`/api/bookings/${fixture.booking._id.toString()}/rating?sessionId=${fixture.booking.sessionId}`)
        .set('x-test-rate-limit', '1')
      statuses.push(res.status)
    }
    // The first `capacity` requests pass the limiter (204: no rating
    // on file yet); at least two of the rest are 429. Without the
    // limiter wired, zero requests would be 429.
    expect(statuses.slice(0, capacity).every((s) => s !== 429)).toBe(true)
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2)
  })
})

describe('R11-N18 — supplier car count excludes trashed cars', () => {
  it('a supplier with 1 live car + 1 trashed car reads carCount 1', async () => {
    const fixture = await makeFixture('n18')
    // getSuppliers only lists suppliers with an avatar.
    await User.updateOne({ _id: fixture.supplier._id }, { $set: { avatar: 'https://test.bookcars.ma/avatar.png' } })
    const trashed = await Car.create({
      name: 'R11 W11-C trashed car n18', supplier: fixture.supplier._id, minimumAge: 21,
      locations: [fixture.location._id], dailyPrice: 300, deposit: 1500, available: true,
      type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
      collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    } as any)
    fixtureCarIds.push(trashed._id)
    await Car.updateOne({ _id: trashed._id }, { $set: { deletedAt: new Date(), deleteReason: 'R11-N18 test retire' } })
    const response = await appRequest(app)
      .get('/api/suppliers/1/10/')
      .query({ s: 'R11 W11-C Supplier n18' })
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(response.status).toBe(200)
    const rows = response.body[0].resultData as any[]
    const row = rows.find((r) => String(r._id) === fixture.supplier._id.toString())
    expect(row).toBeDefined()
    expect(row.carCount).toBe(1)
  })
})
