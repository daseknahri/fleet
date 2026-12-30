import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import AgencyMembership from '../src/models/AgencyMembership'

// GA R30 public lane (gap-hunt #1 + #4):
//  #1 the expensive anonymous catalogue/search doors had no rate
//     limiter at all; one generous fail-open 'search' bucket (burst
//     60, 1 token / 2 s) now covers frontend-cars, frontend-suppliers,
//     fleet-summary, the public location/country reads and settings,
//     in its own scope so auth/checkout buckets are never drained by
//     search traffic. Fleet-summary counts in the DB ($facet
//     aggregate) instead of loading every bookable car row.
//  #4 the dashboard queue handed Mechanic (ReadBookings, no
//     ReadClients) every listed client's email + phone; present()
//     now strips driver contact exactly like the booking picker
//     (R27), owner/manager byte-unchanged.
// All fixtures synthetic, removed by exact ID in afterAll.

// In-memory token bucket implementing the limiter Lua semantics
// (capacity, refill per interval, per-key state) - the f4Lifecycle /
// r13wb pattern. mockRedisFail flips eval to throw, pinning the
// search bucket's fail-open behaviour.
const mockBuckets = new Map<string, { tokens: number, lastTime: number }>()
let mockRedisFail = false
const mockRedis = {
  eval: async (_script: string, _numKeys: number, key: string, capacity: number, refillRateMs: number, now: number) => {
    if (mockRedisFail) {
      throw new Error('mock redis down')
    }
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

const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let driver: any
let car: any
let location: any
let upcomingRef = ''
let activeRef = ''
const tokens: Record<string, string> = {}
let ownerToken = ''

const DRIVER_PHONE = '+212612340987'

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `ga-r30-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R30 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    ...extra,
  } as any)
  ids.users.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: user._id, role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  ids.memberships.push(membership._id)
  tokens[label] = await authHelper.encryptJWT({ id: user._id.toString() })
  return user
}

const makeCar = async (label: string, extra: Record<string, unknown> = {}) => {
  const row = await Car.create({
    name: `GA R30 Car ${label} ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    licensePlate: `R30-${label}`,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    ...extra,
  } as any)
  ids.cars.push(row._id)
  return row
}

const makeBooking = async (label: string, extra: Record<string, unknown>) => {
  const row = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    status: bookcarsTypes.BookingStatus.Reserved,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    price: 900,
    reference: `R30-${label}-${suffix}`,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      rentalTotal: 900, depositAmount: 1500, amountDueNow: 900,
      amountDueNowInPaymentCurrency: 900, quotedAt: new Date(),
    },
    ...extra,
  } as any)
  ids.bookings.push(row._id)
  return row
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)

  driver = await makeUser('driver', bookcarsTypes.UserType.User, {
    fullName: `R30 Driver ${suffix}`, phone: DRIVER_PHONE,
    supplier: supplier._id,
  })

  const value = await LocationValue.create({ language: 'en', value: `GA R30 ${suffix}` })
  ids.locationValues.push(value._id)
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] })
  ids.locations.push(location._id)

  car = await makeCar('main')

  const upcoming = await makeBooking('upcoming', {
    from: new Date(Date.now() + 2 * 86400000),
    to: new Date(Date.now() + 5 * 86400000),
  })
  upcomingRef = upcoming.reference as string
  const active = await makeBooking('active', {
    from: new Date(Date.now() - 86400000),
    to: new Date(Date.now() + 86400000),
    lifecycle: bookcarsTypes.ContractLifecycle.Active,
  })
  activeRef = active.reference as string
})

beforeEach(() => {
  mockBuckets.clear()
  mockRedisFail = false
})

afterAll(async () => {
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

const postQueue = (token: string) => appRequest(app)
  .post('/api/dashboard/queue')
  .set(env.X_ACCESS_TOKEN, token)
  .send({ suppliers: [supplier._id.toString()] })

const allQueueRows = (body: any): any[] => [
  ...(body.upcoming?.rows || []),
  ...(body.active?.rows || []),
  ...(body.departures?.rows || []),
  ...(body.returns?.rows || []).map((entry: any) => entry.booking),
  ...(body.awaiting?.rows || []),
  ...(body.deadlines?.rows || []).map((entry: any) => entry.booking),
  ...(body.latest?.rows || []),
]

describe('R30 #4 - dashboard queue driver contact needs ReadClients', () => {
  it('mechanic: no driver email/phone on any section row, money masking unchanged', async () => {
    const res = await postQueue(tokens.mechanic)
    expect(res.status).toBe(200)
    const rows = allQueueRows(res.body)
    // Both seeded bookings are listed (upcoming/active/latest/returns).
    expect(rows.some((row) => row.reference === upcomingRef)).toBe(true)
    expect(rows.some((row) => row.reference === activeRef)).toBe(true)
    for (const row of rows) {
      if (row.driver && typeof row.driver === 'object') {
        expect(row.driver.email).toBeUndefined()
        expect(row.driver.phone).toBeUndefined()
      }
      expect(row.price).toBeUndefined()
    }
    const json = JSON.stringify(res.body)
    expect(json).not.toContain(driver.email)
    expect(json).not.toContain(DRIVER_PHONE)
    // Operations data still there: the mechanic sees who/when.
    const mine = rows.find((row) => row.reference === upcomingRef)
    expect(mine.driver.fullName).toContain('R30 Driver')
  })

  it.each([
    ['owner', () => ownerToken],
    ['manager', () => tokens.manager],
  ])('%s unchanged: driver email + phone and money present', async (_label, token) => {
    const res = await postQueue(token())
    expect(res.status).toBe(200)
    const rows = allQueueRows(res.body)
    const mine = rows.filter((row) => row.reference === upcomingRef)
    expect(mine.length).toBeGreaterThan(0)
    for (const row of mine) {
      expect(row.driver.email).toBe(driver.email)
      expect(row.driver.phone).toBe(DRIVER_PHONE)
      expect(row.price).toBe(900)
    }
  })
})

describe('R30 #1 - fleet-summary counts in the DB, same answer', () => {
  it('total/unlimited/minMileage deltas exact, exclusions hold, shape unchanged', async () => {
    const before = await appRequest(app).get('/api/frontend-fleet-summary')
    expect(before.status).toBe(200)
    expect(Object.keys(before.body).sort()).toEqual(
      ['allUnlimitedMileage', 'minMileage', 'totalCars', 'unlimitedCars'],
    )

    // Counted: unlimited, limited 0 (the new minimum), limited 250.
    await makeCar('sum-unlimited', { mileage: -1 })
    await makeCar('sum-zero', { mileage: 0 })
    await makeCar('sum-250', { mileage: 250 })
    // Excluded by the bookability match, whatever their mileage.
    await makeCar('sum-fullybooked', { mileage: -1, fullyBooked: true })
    await makeCar('sum-comingsoon', { mileage: -1, comingSoon: true })
    await makeCar('sum-unavailable', { mileage: -1, available: false })

    const res = await appRequest(app).get('/api/frontend-fleet-summary')
    expect(res.status).toBe(200)
    expect(res.body.totalCars).toBe(before.body.totalCars + 3)
    expect(res.body.unlimitedCars).toBe(before.body.unlimitedCars + 1)
    expect(res.body.minMileage).toBe(0)
    expect(res.body.allUnlimitedMileage).toBe(
      res.body.totalCars > 0 && res.body.unlimitedCars === res.body.totalCars,
    )
  })
})

describe('R30 #1 - search rate bucket on the anonymous doors', () => {
  const limited = (req: any) => req.set('x-test-rate-limit', '1')

  it('normal browsing unaffected: 200 with RateLimit headers, own scope only', async () => {
    const res = await limited(appRequest(app).get('/api/frontend-fleet-summary'))
    expect(res.status).toBe(200)
    expect(res.headers['ratelimit-limit']).toBe('60')
    expect(res.headers['ratelimit-remaining']).toBe('59')
    const scopes = [...mockBuckets.keys()].map((key) => key.split(':')[1])
    expect(scopes).toEqual(['search'])
  })

  it('drained bucket: every public search door answers 429, auth/checkout untouched', async () => {
    // One real request to learn this IP's bucket key, then drain it.
    const first = await limited(appRequest(app).get('/api/settings'))
    expect(first.status).toBe(200)
    const searchKey = [...mockBuckets.keys()].find((key) => key.startsWith('ratelimit:search:'))
    expect(searchKey).toBeDefined()
    mockBuckets.set(searchKey as string, { tokens: 0, lastTime: Date.now() })

    const oid = new mongoose.Types.ObjectId().toString()
    const doors: Array<() => any> = [
      () => appRequest(app).post('/api/frontend-cars/1/10').send({}),
      () => appRequest(app).post('/api/frontend-suppliers').send({}),
      () => appRequest(app).get('/api/frontend-fleet-summary'),
      () => appRequest(app).get(`/api/location/${oid}/en`),
      () => appRequest(app).get('/api/locations/1/10/en'),
      () => appRequest(app).get('/api/locations-with-position/en'),
      () => appRequest(app).get('/api/location-id/nowhere/en'),
      () => appRequest(app).get('/api/countries-with-locations/en/false/1'),
      () => appRequest(app).get('/api/settings'),
    ]
    for (const door of doors) {
      const res = await limited(door())
      expect(res.status).toBe(429)
      expect(res.headers['ratelimit-limit']).toBe('60')
      expect(res.headers['ratelimit-remaining']).toBe('0')
    }
    // Bucket separation: search abuse created/drained no other scope.
    const scopes = new Set([...mockBuckets.keys()].map((key) => key.split(':')[1]))
    expect([...scopes]).toEqual(['search'])
  })

  it('fail-open: a Redis outage never blanks the storefront', async () => {
    mockRedisFail = true
    const res = await limited(appRequest(app).get('/api/frontend-fleet-summary'))
    expect(res.status).toBe(200)
    expect(typeof res.body.totalCars).toBe('number')
  })
})
