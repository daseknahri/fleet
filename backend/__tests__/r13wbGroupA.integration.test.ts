import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import path from 'node:path'
import url from 'node:url'
import asyncFs from 'node:fs/promises'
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
import { postRentalPayment, reverseRentalPayment, LedgerError } from '../src/utils/ledger'
import { sweepExpiredTempLicenses } from '../src/utils/tempLicenseSweep'
import { createLicenseCapabilityFilename } from '../src/utils/tempFileCapability'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const LICENSE_PATH = path.join(__dirname, './contracts/contract1.pdf')

// GA R13 Wave B, Group A — backend security & payments (SEC-04,
// DATA-02, DATA-03). Same harness as f4Lifecycle: mocked providers
// + mocked Redis against the real Mongo-backed app. The app is
// imported dynamically in beforeAll, AFTER the mocks below are
// registered (a static `import app` would load the real Stripe
// client / mailer / Redis first, so the mocks would never apply).

// The rate limiter reads Redis through this module. The real client
// would fail fast in the test env (lazyConnect +
// maxRetriesPerRequest 0) and the limiter would fail open, so the
// burst test replaces it with an in-memory token bucket implementing
// the same Lua semantics (capacity, refill per interval, per-key
// state) — the f4Lifecycle pattern.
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

const stripeIntentCreate: any = jest.fn()
const stripeIntentRetrieve: any = jest.fn()
const stripeRefundCreate: any = jest.fn()
const stripeCustomersList: any = jest.fn()
const stripeCustomersCreate: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({}))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn(), create: jest.fn() } },
    customers: { list: stripeCustomersList, create: stripeCustomersCreate },
    paymentIntents: { create: stripeIntentCreate, retrieve: stripeIntentRetrieve },
    refunds: { create: stripeRefundCreate },
    charges: { retrieve: jest.fn() },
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
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

const tokenFor = (userId: mongoose.Types.ObjectId | string) =>
  authHelper.encryptJWT({ id: userId.toString() })

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await User.create({
    email: `r13wb-${label}-${suffix}-${rand()}@test.bookcars.ma`,
    fullName: `R13WB ${label}`,
    language: 'en', type, active: true, verified: true, blacklisted: false,
    payLater: true,
  })
  fixtureUserIds.push(row._id)
  return row
}

const makeLocation = async (label: string) => {
  const value = await LocationValue.create({ language: 'en', value: `R13WB ${label} ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  const location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  return location
}

const makeCar = async (supplier: any, location: any, label: string) => {
  const car = await Car.create({
    name: `R13WB Car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 250, available: true,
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

const makeBooking = async (supplier: any, car: any, driver: any, location: any, price = 300) => {
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: at(1), to: at(3),
    status: bookcarsTypes.BookingStatus.Deposit,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    price,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
      rentalTotal: price, depositAmount: 250,
      amountDueNow: price, amountDueNowInPaymentCurrency: price, quotedAt: new Date(),
    },
  } as any)
  fixtureBookingIds.push(booking._id)
  return booking
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
})

afterAll(async () => {
  await databaseHelper.close()
})

beforeEach(() => {
  mockBuckets.clear()
  stripeIntentCreate.mockReset()
  stripeIntentRetrieve.mockReset()
  stripeRefundCreate.mockResolvedValue({ id: `re_r13wb_${rand()}` })
  stripeCustomersList.mockResolvedValue({ data: [] })
  stripeCustomersCreate.mockResolvedValue({ id: `cus_r13wb_${rand()}` })
  mailSendMock.mockResolvedValue({})
})

afterEach(async () => {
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
})

describe('R13-SEC-04 — license upload rate limiter + temp-license sweep', () => {
  it('6 rapid anonymous uploads from one IP: the first 5 pass, the 6th answers 429', async () => {
    const statuses: number[] = []
    const createdFiles: string[] = []
    for (let i = 0; i < 6; i++) {
      const res = await appRequest(app)
        .post('/api/create-license')
        .set('x-test-rate-limit', '1')
        .attach('file', LICENSE_PATH)
      statuses.push(res.status)
      if (res.status === 200 && typeof res.body === 'string') {
        createdFiles.push(res.body)
      }
    }
    expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true)
    expect(statuses[5]).toBe(429)
    // Cleanup: the 5 accepted uploads land in the temp dir.
    for (const filename of createdFiles) {
      await asyncFs.unlink(path.join(env.CDN_TEMP_LICENSES, filename)).catch(() => undefined)
    }
  })

  it('the sweep deletes expired capability files and stale non-capability files, and keeps fresh ones', async () => {
    const dir = env.CDN_TEMP_LICENSES
    const nowSeconds = Math.floor(Date.now() / 1000)
    const expiredName = `r13wb-nonce.${nowSeconds - 3600}.r13wb-signature.pdf`
    const freshName = createLicenseCapabilityFilename('.pdf')
    const staleName = `r13wb-stale-${rand()}.pdf`
    const freshPlainName = `r13wb-fresh-${rand()}.pdf`
    const sample = await asyncFs.readFile(LICENSE_PATH)
    await asyncFs.writeFile(path.join(dir, expiredName), sample)
    await asyncFs.writeFile(path.join(dir, freshName), sample)
    await asyncFs.writeFile(path.join(dir, staleName), sample)
    await asyncFs.writeFile(path.join(dir, freshPlainName), sample)
    // The stale non-capability file is older than TOKEN_EXPIRE_AT.
    const oldTime = new Date(Date.now() - (env.TOKEN_EXPIRE_AT + 3600) * 1000)
    await asyncFs.utimes(path.join(dir, staleName), oldTime, oldTime)

    const deleted = await sweepExpiredTempLicenses()

    expect(deleted).toBe(2)
    const exists = async (name: string) => {
      try {
        await asyncFs.access(path.join(dir, name))
        return true
      } catch {
        return false
      }
    }
    expect(await exists(expiredName)).toBe(false)
    expect(await exists(staleName)).toBe(false)
    expect(await exists(freshName)).toBe(true)
    expect(await exists(freshPlainName)).toBe(true)
    // Cleanup.
    await asyncFs.unlink(path.join(dir, freshName)).catch(() => undefined)
    await asyncFs.unlink(path.join(dir, freshPlainName)).catch(() => undefined)
  })
})

describe('R13-DATA-02 — concurrent idempotency collision answers 201/409, never a raw 400', () => {
  const postRent = (bookingId: mongoose.Types.ObjectId, amount: number, key: string, date = new Date()) =>
    postRentalPayment({
      bookingId: bookingId.toString(), date, amount, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      source: bookcarsTypes.RentalPaymentSource.Stripe,
      providerReference: `pi_r13wb_${rand()}`,
      idempotencyKey: key,
    })

  it('two concurrent posts with the same key for different bookings: one posts, the other 409s DUPLICATE_IDEMPOTENCY_KEY', async () => {
    const supplier = await makeUser('d02-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('d02-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('d02-loc')
    const carA = await makeCar(supplier, location, 'd02-a')
    const carB = await makeCar(supplier, location, 'd02-b')
    const bookingA = await makeBooking(supplier, carA, driver, location)
    const bookingB = await makeBooking(supplier, carB, driver, location)
    const key = `r13wb-d02-${rand()}`

    const results = await Promise.allSettled([
      postRent(bookingA._id, 300, key),
      postRent(bookingB._id, 300, key),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const reason = (rejected[0] as PromiseRejectedResult).reason
    expect(reason).toBeInstanceOf(LedgerError)
    expect((reason as LedgerError).code).toBe('DUPLICATE_IDEMPOTENCY_KEY')
    const rows = await RentalPayment.find({ idempotencyKey: key }).lean()
    expect(rows).toHaveLength(1)
  })

  it('two concurrent posts with the same key and the same payload: one row, both callers get it', async () => {
    const supplier = await makeUser('d02b-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('d02b-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('d02b-loc')
    const car = await makeCar(supplier, location, 'd02b')
    const booking = await makeBooking(supplier, car, driver, location)
    const key = `r13wb-d02b-${rand()}`
    const date = new Date()

    const [first, second] = await Promise.all([
      postRent(booking._id, 300, key, date),
      postRent(booking._id, 300, key, date),
    ])
    expect(first._id.toString()).toBe(second._id.toString())
    const rows = await RentalPayment.find({ idempotencyKey: key }).lean()
    expect(rows).toHaveLength(1)
  })

  it('two concurrent reversals with the same key: one reversal row, both callers get it', async () => {
    const supplier = await makeUser('d02c-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('d02c-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('d02c-loc')
    const car = await makeCar(supplier, location, 'd02c')
    const booking = await makeBooking(supplier, car, driver, location)
    const leg = await postRent(booking._id, 300, `r13wb-d02c-leg-${rand()}`)
    const key = `r13wb-d02c-rev-${rand()}`

    const [first, second] = await Promise.all([
      reverseRentalPayment({ paymentId: leg._id, idempotencyKey: key }),
      reverseRentalPayment({ paymentId: leg._id, idempotencyKey: key }),
    ])
    expect(first._id.toString()).toBe(second._id.toString())
    const rows = await RentalPayment.find({ idempotencyKey: key }).lean()
    expect(rows).toHaveLength(1)
    expect(rows[0].direction).toBe(bookcarsTypes.RentalPaymentDirection.Debit)
  })
})

describe('R13-DATA-03 — concurrent pay-balance creates open one intent', () => {
  it('two concurrent creates for one booking return the SAME paymentIntentId; only the winner is stored', async () => {
    const supplier = await makeUser('d03-supplier', bookcarsTypes.UserType.Supplier)
    const driver = await makeUser('d03-driver', bookcarsTypes.UserType.User)
    const location = await makeLocation('d03-loc')
    const car = await makeCar(supplier, location, 'd03')
    const booking = await makeBooking(supplier, car, driver, location, 300)
    const driverToken = await tokenFor(driver._id)

    let created = 0
    stripeIntentCreate.mockImplementation(async () => {
      created += 1
      const id = `pi_r13wb_race_${created}`
      return { id, client_secret: `${id}_secret` }
    })
    // Whatever intent id is queried, it is the winner's open intent
    // for this booking and balance (the claim decides the winner, so
    // the id is nondeterministic — the mock answers generically).
    stripeIntentRetrieve.mockImplementation(async (id: string) => ({
      id,
      status: 'requires_payment_method',
      currency: 'MAD',
      amount: 30000,
      client_secret: `${id}_secret`,
      metadata: { bookingId: booking._id.toString(), kind: 'pay-balance' },
    }))

    const [first, second] = await Promise.all([
      appRequest(app).post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`).set(env.X_ACCESS_TOKEN, driverToken).send(),
      appRequest(app).post(`/api/bookings/${booking._id.toString()}/pay-balance-intent`).set(env.X_ACCESS_TOKEN, driverToken).send(),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(first.body.paymentIntentId).toBe(second.body.paymentIntentId)
    expect(first.body.clientSecret).toBe(second.body.clientSecret)
    // Each caller opens an intent at Stripe before claiming (the
    // claim is what serialises the store), so create runs once or
    // twice depending on the interleave — but only the winner's id
    // is ever stored or returned: there is exactly one payable
    // intent for the booking.
    expect(stripeIntentCreate.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(stripeIntentCreate.mock.calls.length).toBeLessThanOrEqual(2)
    const stored = await Booking.findById(booking._id).lean()
    expect(stored?.payBalancePaymentIntentId).toBe(first.body.paymentIntentId)
  })
})
