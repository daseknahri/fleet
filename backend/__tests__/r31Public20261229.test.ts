import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

// GA R31 public lane (gap-hunt #1 + #2 + #3):
//  #1 frontend nginx served the WHOLE CDN volume unauthenticated
//     (`location /cdn { alias /var/www/cdn; }` + the cdn volume
//     mounted into bc-frontend): contracts, licences, client/car
//     documents and temp uploads were static files for anyone who
//     ever saw a filename. Now an explicit 404, no volume mount,
//     legacy __config CDN server restricted to the public dirs,
//     deploy-verify probes the private directories. Both SPAs
//     keep building CDN URLs from the API host (pinned below).
//  #2 reserved-periods leaked booking references (half of the
//     guest credential pair) to anonymous callers and ignored the
//     fully-hidden-supplier rule. References now go only to the
//     owning agency / platform admin; hidden/orphan calendars
//     are a silent 204 like getCar.
//  #3 getAllSuppliers / getCar / reserved-periods / getBooking
//     join the R30 search bucket (generous, fail-open). getBooking
//     deliberately NOT on checkout: staff open booking detail all
//     day and an anonymous loop must not drain checkout for a
//     shared-NAT IP.
// All fixtures synthetic, removed by exact ID in afterAll.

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
let hiddenSupplier: any
let seedSupplier: any
let driver: any
let location: any
let car: any
let hiddenCar: any
let seedCar: any
let orphanCar: any
let mainBooking: any
const tokens: Record<string, string> = {}
const refs: Record<string, string> = {}

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `ga-r31-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R31 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    ...extra,
  } as any)
  ids.users.push(row._id)
  tokens[label] = await authHelper.encryptJWT({ id: row._id.toString() })
  return row
}

const makeCar = async (label: string, owner: any) => {
  const row = await Car.create({
    name: `GA R31 Car ${label} ${suffix}`, supplier: owner, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    licensePlate: `R31-${label}`,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  ids.cars.push(row._id)
  return row
}

const makeBooking = async (label: string, carRow: any, owner: any, dayOffset: number) => {
  refs[label] = `R31REF-${label}-${suffix}`
  const row = await Booking.create({
    supplier: owner, car: carRow._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    status: bookcarsTypes.BookingStatus.Reserved,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    price: 900,
    reference: refs[label],
    from: new Date(Date.now() + dayOffset * 86400000),
    to: new Date(Date.now() + (dayOffset + 3) * 86400000),
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      rentalTotal: 900, depositAmount: 1500, amountDueNow: 900,
      amountDueNowInPaymentCurrency: 900, quotedAt: new Date(),
    },
  } as any)
  ids.bookings.push(row._id)
  return row
}

// Deep scan: every key and every string value, at any depth.
const deepScan = (value: unknown, keys: string[] = [], strings: string[] = []): { keys: string[], strings: string[] } => {
  if (Array.isArray(value)) {
    value.forEach((item) => deepScan(item, keys, strings))
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      keys.push(key)
      deepScan(item, keys, strings)
    }
  } else if (typeof value === 'string') {
    strings.push(value)
  }
  return { keys, strings }
}

const expectNoReferenceAnywhere = (body: unknown, reference: string) => {
  const { keys, strings } = deepScan(body)
  expect(keys).not.toContain('reference')
  expect(strings).not.toContain(reference)
  expect(JSON.stringify(body)).not.toContain(reference)
  expect(JSON.stringify(body)).not.toContain('reference')
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier, { publiclyListed: true })
  hiddenSupplier = await makeUser('hidden', bookcarsTypes.UserType.Supplier, { publiclyListed: false })
  seedSupplier = await makeUser('seed', bookcarsTypes.UserType.Supplier, { fullName: 'GA Qualification Agency' })
  await makeUser('foreign', bookcarsTypes.UserType.Supplier, { publiclyListed: true })
  await makeUser('admin', bookcarsTypes.UserType.Admin)
  driver = await makeUser('driver', bookcarsTypes.UserType.User, { supplier: supplier._id })

  const manager = await makeUser('manager', bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: manager._id, role: bookcarsTypes.AgencyRole.Manager,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  ids.memberships.push(membership._id)

  const value = await LocationValue.create({ language: 'en', value: `GA R31 ${suffix}` })
  ids.locationValues.push(value._id)
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] })
  ids.locations.push(location._id)

  car = await makeCar('main', supplier._id)
  hiddenCar = await makeCar('hidden', hiddenSupplier._id)
  seedCar = await makeCar('seed', seedSupplier._id)
  orphanCar = await makeCar('orphan', new mongoose.Types.ObjectId())

  mainBooking = await makeBooking('main', car, supplier._id, 2)
  await makeBooking('hidden', hiddenCar, hiddenSupplier._id, 2)
  await makeBooking('seed', seedCar, seedSupplier._id, 2)
  await makeBooking('orphan', orphanCar, supplier._id, 2)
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

const reserved = (carId: string, token?: string) => {
  const req = appRequest(app).get(`/api/car/${carId}/reserved-periods`)
  return token ? req.set(env.X_ACCESS_TOKEN, token) : req
}

describe('R31 #1 - nginx/compose config pin: no private CDN on the storefront', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8').replace(/\r\n/g, '\n')

  it('frontend nginx: /cdn is an explicit 404, never an alias of the volume', () => {
    const conf = read('frontend/nginx.conf')
    expect(conf).not.toMatch(/^\s*alias \/var\/www\/cdn/m)
    const at = conf.indexOf('\tlocation /cdn\n')
    expect(at).toBeGreaterThan(-1)
    const block = conf.slice(at, conf.indexOf('}', at) + 1)
    expect(block).toContain('return 404')
    expect(block).not.toContain('alias')
    expect(block).not.toContain('try_files')
    // SPA fallback for real client routes is untouched.
    expect(conf).toContain('try_files $uri $uri/ /index.html =404')
  })

  it('admin nginx never aliases the CDN either', () => {
    expect(read('admin/nginx.conf')).not.toContain('/var/www/cdn')
  })

  it('legacy __config CDN server: only public users/cars/locations, rest 404', () => {
    const conf = read('__config/nginx.conf')
    expect(conf).not.toMatch(/^\s*alias \/var\/www\/cdn;/m)
    for (const dir of ['users', 'cars', 'locations']) {
      expect(conf).toContain(`location /cdn/bookcars/${dir}/`)
      expect(conf).toContain(`alias /var/www/cdn/bookcars/${dir}/;`)
    }
    for (const dir of ['licenses', 'contracts', 'temp', 'client-documents', 'car-documents']) {
      expect(conf).not.toContain(`alias /var/www/cdn/bookcars/${dir}`)
    }
    const at = conf.indexOf('\tlocation /cdn\n')
    expect(at).toBeGreaterThan(-1)
    expect(conf.slice(at, conf.indexOf('}', at) + 1)).toContain('return 404')
  })

  it('compose: bc-frontend mounts no cdn volume, backend keeps it', () => {
    for (const file of ['docker-compose.prod.yml', 'docker-compose.yml']) {
      const text = read(file)
      const frontendAt = text.indexOf('bc-frontend:')
      const volumesAt = text.indexOf('\nvolumes:', frontendAt)
      const frontendSection = text.slice(frontendAt, volumesAt > -1 ? volumesAt : undefined)
      expect(frontendSection).not.toContain('cdn:/var/www/cdn')
      // The backend mount (before bc-frontend) is unchanged.
      expect(text.slice(0, frontendAt)).toContain('cdn:/var/www/cdn/bookcars')
    }
  })

  it('backend static CDN stays public-only; SPAs build CDN URLs from the API host', () => {
    const appTs = read('backend/src/app.ts')
    for (const dir of ['users', 'cars', 'locations']) {
      expect(appTs).toContain(`app.use('/cdn/bookcars/${dir}'`)
    }
    for (const dir of ['licenses', 'contracts', 'temp', 'client-documents', 'car-documents']) {
      expect(appTs).not.toContain(`express.static(env.CDN_${dir.replace('-', '_').toUpperCase()})`)
      expect(appTs).not.toContain(`app.use('/cdn/bookcars/${dir}'`)
    }
    for (const spa of ['frontend/src/config/env.config.ts', 'admin/src/config/env.config.ts']) {
      const conf = read(spa)
      expect(conf).toContain('/cdn/bookcars/${folder}')
      expect(conf).toContain("resolveCdn(import.meta.env.VITE_BC_CDN_USERS, 'users')")
      expect(conf).toContain("resolveCdn(import.meta.env.VITE_BC_CDN_CARS, 'cars')")
      expect(conf).toContain("resolveCdn(import.meta.env.VITE_BC_CDN_LOCATIONS, 'locations')")
    }
  })

  it('deploy-verify probes the private CDN directories on the storefront', () => {
    const verify = read('scripts/deploy-verify.mjs')
    expect(verify).toContain('frontend.privateCdn')
    for (const dir of ['licenses', 'contracts', 'temp', 'client-documents', 'car-documents']) {
      expect(verify).toContain(`'${dir}'`)
    }
    expect(verify).toContain("redirect: 'manual'")
    expect(read('scripts/provision-client.mjs')).toContain('/cdn/bookcars/licenses/')
  })
})

describe('R31 #2 - reserved-periods: no references outside the owning agency', () => {
  it.each([
    ['anonymous', () => undefined],
    ['customer', () => tokens.driver],
    ['foreign agency', () => tokens.foreign],
  ])('%s: dates/status only, deep scan finds no reference key or value', async (_label, token) => {
    const res = await reserved(car._id.toString(), token())
    expect(res.status).toBe(200)
    expect(res.body.periods).toHaveLength(1)
    expect(Object.keys(res.body.periods[0]).sort()).toEqual(['from', 'status', 'to'])
    expect(res.body.periods[0].status).toBe(bookcarsTypes.BookingStatus.Reserved)
    expectNoReferenceAnywhere(res.body, refs.main)
  })

  it.each([
    ['owning supplier', () => tokens.agency],
    ['owning manager (staff)', () => tokens.manager],
    ['platform admin', () => tokens.admin],
  ])('%s unchanged: reference still returned for the staff picker', async (_label, token) => {
    const res = await reserved(car._id.toString(), token())
    expect(res.status).toBe(200)
    expect(res.body.periods).toHaveLength(1)
    expect(res.body.periods[0].reference).toBe(refs.main)
  })

  it('fully-hidden supplier: calendar is 204 for public/customer/foreign, full for owner/admin', async () => {
    for (const token of [undefined, tokens.driver, tokens.foreign, tokens.agency]) {
      const res = await reserved(hiddenCar._id.toString(), token)
      expect(res.status).toBe(204)
      expect(JSON.stringify(res.body || {})).not.toContain(refs.hidden)
    }
    for (const token of [tokens.hidden, tokens.admin]) {
      const res = await reserved(hiddenCar._id.toString(), token)
      expect(res.status).toBe(200)
      expect(res.body.periods[0].reference).toBe(refs.hidden)
    }
  })

  it('seed-name supplier stays bookable: periods public, still no reference', async () => {
    const res = await reserved(seedCar._id.toString())
    expect(res.status).toBe(200)
    expect(res.body.periods).toHaveLength(1)
    expectNoReferenceAnywhere(res.body, refs.seed)
    const owner = await reserved(seedCar._id.toString(), tokens.seed)
    expect(owner.body.periods[0].reference).toBe(refs.seed)
  })

  it('orphan car (supplier gone): 204 for public, admin still sees it', async () => {
    const res = await reserved(orphanCar._id.toString())
    expect(res.status).toBe(204)
    const admin = await reserved(orphanCar._id.toString(), tokens.admin)
    expect(admin.status).toBe(200)
    expect(admin.body.periods[0].reference).toBe(refs.orphan)
  })
})

describe('R31 #3 - search bucket on getAllSuppliers/getCar/reserved/getBooking', () => {
  const limited = (req: any) => req.set('x-test-rate-limit', '1')
  const doors = (): Array<[string, () => any]> => [
    ['getAllSuppliers', () => appRequest(app).get('/api/all-suppliers')],
    ['getCar', () => appRequest(app).get(`/api/car/${car._id.toString()}/en`)],
    ['reserved-periods', () => appRequest(app).get(`/api/car/${car._id.toString()}/reserved-periods`)],
    ['getBooking', () => appRequest(app)
      .get(`/api/booking/${mainBooking._id.toString()}/en`)
      .set(env.X_ACCESS_TOKEN, tokens.driver)],
  ]

  it('normal browsing unaffected: 200 with RateLimit headers, search scope only', async () => {
    for (const [, door] of doors()) {
      const res = await limited(door())
      expect(res.status).toBe(200)
      expect(res.headers['ratelimit-limit']).toBe('60')
    }
    const scopes = new Set([...mockBuckets.keys()].map((key) => key.split(':')[1]))
    expect([...scopes]).toEqual(['search'])
  })

  it('drained bucket: all four doors 429, auth/checkout scopes untouched', async () => {
    const first = await limited(appRequest(app).get('/api/all-suppliers'))
    expect(first.status).toBe(200)
    const searchKey = [...mockBuckets.keys()].find((key) => key.startsWith('ratelimit:search:'))
    expect(searchKey).toBeDefined()
    mockBuckets.set(searchKey as string, { tokens: 0, lastTime: Date.now() })

    for (const [, door] of doors()) {
      const res = await limited(door())
      expect(res.status).toBe(429)
      expect(res.headers['ratelimit-limit']).toBe('60')
      expect(res.headers['ratelimit-remaining']).toBe('0')
    }
    const scopes = new Set([...mockBuckets.keys()].map((key) => key.split(':')[1]))
    expect([...scopes]).toEqual(['search'])
  })

  it('fail-open: a Redis outage never blanks these public reads', async () => {
    mockRedisFail = true
    const suppliers = await limited(appRequest(app).get('/api/all-suppliers'))
    expect(suppliers.status).toBe(200)
    const carRes = await limited(appRequest(app).get(`/api/car/${car._id.toString()}/en`))
    expect(carRes.status).toBe(200)
    const booking = await limited(appRequest(app)
      .get(`/api/booking/${mainBooking._id.toString()}/en`)
      .set(env.X_ACCESS_TOKEN, tokens.driver))
    expect(booking.status).toBe(200)
  })
})
