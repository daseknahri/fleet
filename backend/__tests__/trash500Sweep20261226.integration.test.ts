import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import path from 'node:path'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import MaintenanceExpense from '../src/models/MaintenanceExpense'

/**
 * Trash-500 sweep (26 Dec 2026). Prod: POST /api/trash-car/<Peugeot>
 * 500 - Car validation failed: doors/aircon/gearbox can't be blank.
 * The car was a legacy/refilled row missing fields the schema now
 * requires; trashCar did applyTrash + car.save(), so trashing
 * re-validated the WHOLE document and a row that could never be
 * edited could also never be retired. Trash/restore must persist
 * only the trash fields. Same class audited on booking/client
 * trash+restore and the abandoned-draft sweeper.
 *
 * Sweep: every trash/delete/restore surface + main CRUD delete
 * paths (cars/clients/bookings/invoices/payments/maintenance/
 * locations/types/users) probed for 500s on malformed id,
 * not-found, already-trashed, missing reason and wrong agency.
 * A client fault must answer 4xx, never 500.
 */

jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async () => ({})),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(async () => ({})),
}))
const mockRedis = {
  eval: async () => [1, 999],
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
let mongo: MongoMemoryServer
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
const S: Record<string, any> = {}
const auth = (token: string) => ({ [env.X_ACCESS_TOKEN]: token })
const oid = () => new mongoose.Types.ObjectId()
const missingId = () => oid().toString()
const DAY = 86400000

const signin = (email: string, password: string) => appRequest(app)
  .post('/api/sign-in/admin').send({ email, password, stayConnected: true, mobile: true })
const tokenOf = (res: any): string => {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] || [])
  const cookie = cookies.find((c) => c.includes('x-access-token'))
  if (cookie) {
    return decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('=')).replace(/^s:/, '').split('.')[0]
  }
  return res.body?.accessToken || res.body?.token || ''
}
const expectNot500 = (label: string, res: any) => {
  if (res.status >= 500) {
    throw new Error(`${label}: expected <500 got ${res.status}: ${String(res.text || '').slice(0, 300)}`)
  }
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120000 } })
  await mongoose.connect(mongo.getUri('trash500_test'))
  app = (await import('../src/app')).default
  for (const dir of [env.CDN_USERS, env.CDN_TEMP_USERS, env.CDN_CARS, env.CDN_TEMP_CARS,
    env.CDN_LOCATIONS, env.CDN_TEMP_LOCATIONS, env.CDN_CONTRACTS, env.CDN_TEMP_CONTRACTS,
    env.CDN_LICENSES, env.CDN_TEMP_LICENSES, env.CDN_MAINTENANCE, env.CDN_TEMP_MAINTENANCE]) {
    await fs.mkdir(path.resolve(dir), { recursive: true })
  }
  await User.ensureIndexes()
  await Car.ensureIndexes()
  const pw = await authHelper.hashPassword('OwnerPass123')
  const mkUser = async (label: string, type: string, extra: Record<string, unknown> = {}) => {
    const user = await User.create({
      fullName: `Trash500 ${label}`, email: `t500-${label}-${suffix}@test.bookcars.ma`,
      language: 'en', type, active: true, verified: true, blacklisted: false,
      password: pw, ...extra,
    } as any)
    return user
  }
  const admin = await mkUser('admin', bookcarsTypes.UserType.Admin)
  S.adminId = admin._id.toString()
  S.adminToken = tokenOf(await signin(admin.email, 'OwnerPass123'))
  const agency = await mkUser('agency', bookcarsTypes.UserType.Supplier)
  S.agencyId = agency._id.toString()
  S.ownerToken = tokenOf(await signin(agency.email, 'OwnerPass123'))
  const other = await mkUser('other', bookcarsTypes.UserType.Supplier)
  S.otherId = other._id.toString()
  S.otherToken = tokenOf(await signin(other.email, 'OwnerPass123'))
  expect(S.adminToken.length).toBeGreaterThan(10)
  expect(S.ownerToken.length).toBeGreaterThan(10)

  const country = await appRequest(app).post('/api/create-country').set(auth(S.ownerToken)).send({
    names: [{ language: 'en', name: `Morocco ${suffix}` }],
    supplier: S.agencyId,
  })
  expect(country.status).toBe(200)
  S.countryId = country.body._id
  const location = await appRequest(app).post('/api/create-location').set(auth(S.ownerToken)).send({
    country: S.countryId,
    names: [{ language: 'en', name: `Fes ${suffix}` }],
    latitude: 34.02, longitude: -5.0, supplier: S.agencyId,
  })
  expect(location.status).toBe(200)
  S.locationId = location.body._id
  // 600s, not 300s: memory-mongo start + app import + seed
  // exceeded 300s on a loaded laptop (R14 full-Jest: hook
  // timeout in-shard and isolated x2) - harness, not product.
}, 600000)

afterAll(async () => {
  await mongoose.disconnect()
  await mongo.stop()
}, 60000)

// Legacy car exactly like prod: every required field present EXCEPT
// doors/aircon/gearbox (the three in the prod validation error).
const insertLegacyCar = async (plate: string) => {
  const _id = oid()
  await Car.collection.insertOne({
    _id,
    name: 'Peugeot 208', make: 'Peugeot', model: '208', year: 2025,
    licensePlate: plate,
    supplier: new mongoose.Types.ObjectId(S.agencyId),
    minimumAge: 21,
    locations: [new mongoose.Types.ObjectId(S.locationId)],
    dailyPrice: 0, deposit: 0, available: false,
    type: bookcarsTypes.CarType.Diesel,
    seats: 5,
    fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi,
    images: [], trashHistory: [],
    createdAt: new Date(), updatedAt: new Date(),
  } as any)
  return _id.toString()
}

describe('trash500 - legacy car trash/restore/purge (prod bug)', () => {
  it('trashes, restores, re-trashes and purges a car missing doors/aircon/gearbox', async () => {
    const carId = await insertLegacyCar(`T500-${suffix.slice(0, 6)}-1`)
    const trashed = await appRequest(app).post(`/api/trash-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'Owner wants it gone' })
    expectNot500('trash legacy car', trashed)
    expect(trashed.status).toBe(200)
    let stored = await Car.findById(carId).lean() as any
    expect(stored.deletedAt).toBeTruthy()
    expect(stored.deleteReason).toBe('Owner wants it gone')
    expect(stored.trashHistory).toHaveLength(1)
    // Unrelated legacy fields untouched (exact-reversal invariant).
    expect(stored.doors).toBeUndefined()
    expect(stored.dailyPrice).toBe(0)

    const again = await appRequest(app).post(`/api/trash-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'again please' })
    expect(again.status).toBe(409)

    const restored = await appRequest(app).post(`/api/restore-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'back again' })
    expectNot500('restore legacy car', restored)
    expect(restored.status).toBe(200)
    stored = await Car.findById(carId).lean() as any
    expect(stored.deletedAt).toBeFalsy()
    expect(stored.trashHistory).toHaveLength(2)

    const restoreLive = await appRequest(app).post(`/api/restore-car/${carId}`)
      .set(auth(S.ownerToken)).send({})
    expect(restoreLive.status).toBe(409)

    const purgeLive = await appRequest(app).delete(`/api/delete-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'purge it now' })
    expect(purgeLive.status).toBe(409)

    expect((await appRequest(app).post(`/api/trash-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'gone for good' })).status).toBe(200)
    const purged = await appRequest(app).delete(`/api/delete-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'purge it now' })
    expectNot500('purge legacy car', purged)
    expect(purged.status).toBe(200)
    expect(await Car.findById(carId).lean()).toBeNull()
  })

  it('admin can trash the legacy car too (prod caller was platform admin)', async () => {
    const carId = await insertLegacyCar(`T500-${suffix.slice(0, 6)}-2`)
    const res = await appRequest(app).post(`/api/trash-car/${carId}`)
      .set(auth(S.adminToken)).send({ reason: 'admin cleanup' })
    expectNot500('admin trash legacy car', res)
    expect(res.status).toBe(200)
    expect((await appRequest(app).delete(`/api/delete-car/${carId}`)
      .set(auth(S.adminToken)).send({ reason: 'admin purge' })).status).toBe(200)
  })

  it('car with live booking refuses trash 409; maintenance-only car trashes but purge blocks 409', async () => {
    const carId = await insertLegacyCar(`T500-${suffix.slice(0, 6)}-3`)
    const bookingId = oid()
    await Booking.collection.insertOne({
      _id: bookingId,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      car: new mongoose.Types.ObjectId(carId),
      driver: oid(),
      status: bookcarsTypes.BookingStatus.PaidInFull,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: new Date(Date.now() + DAY), to: new Date(Date.now() + 3 * DAY),
      price: 600, trashHistory: [],
      createdAt: new Date(), updatedAt: new Date(),
    } as any)
    const blocked = await appRequest(app).post(`/api/trash-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'try trash' })
    expectNot500('trash car live booking', blocked)
    expect(blocked.status).toBe(409)
    expect(blocked.text).toContain('TRASH_CAR_HAS_BOOKINGS')
    await Booking.collection.deleteOne({ _id: bookingId })

    await MaintenanceExpense.collection.insertOne({
      _id: oid(),
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      car: new mongoose.Types.ObjectId(carId),
      title: 'Vidange', amount: 300, paidAmount: 0,
      date: new Date(), createdAt: new Date(), updatedAt: new Date(),
    } as any)
    const trashed = await appRequest(app).post(`/api/trash-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'retire it' })
    expect(trashed.status).toBe(200)
    const purge = await appRequest(app).delete(`/api/delete-car/${carId}`)
      .set(auth(S.ownerToken)).send({ reason: 'purge it' })
    expectNot500('purge car with maintenance', purge)
    expect(purge.status).toBe(409)
    expect(purge.text).toContain('PURGE_BLOCKED_CAR_HISTORY')
  })

  it('car trash/restore/delete: malformed, missing, no-reason, wrong agency, unauth never 500', async () => {
    const carId = await insertLegacyCar(`T500-${suffix.slice(0, 6)}-4`)
    const probes: Array<[string, any]> = [
      ['trash malformed', await appRequest(app).post('/api/trash-car/not-an-id').set(auth(S.ownerToken)).send({ reason: 'valid reason' })],
      ['restore malformed', await appRequest(app).post('/api/restore-car/not-an-id').set(auth(S.ownerToken)).send({})],
      ['delete malformed', await appRequest(app).delete('/api/delete-car/not-an-id').set(auth(S.ownerToken)).send({ reason: 'valid reason' })],
      ['trash missing', await appRequest(app).post(`/api/trash-car/${missingId()}`).set(auth(S.ownerToken)).send({ reason: 'valid reason' })],
      ['restore missing', await appRequest(app).post(`/api/restore-car/${missingId()}`).set(auth(S.ownerToken)).send({})],
      ['delete missing', await appRequest(app).delete(`/api/delete-car/${missingId()}`).set(auth(S.ownerToken)).send({ reason: 'valid reason' })],
      ['trash no reason', await appRequest(app).post(`/api/trash-car/${carId}`).set(auth(S.ownerToken)).send({})],
      ['trash short reason', await appRequest(app).post(`/api/trash-car/${carId}`).set(auth(S.ownerToken)).send({ reason: 'x' })],
      ['trash wrong agency', await appRequest(app).post(`/api/trash-car/${carId}`).set(auth(S.otherToken)).send({ reason: 'not mine' })],
      ['trash unauth', await appRequest(app).post(`/api/trash-car/${carId}`).send({ reason: 'no token' })],
      ['warning malformed', await appRequest(app).get('/api/cars/not-an-id/trash-warning').set(auth(S.ownerToken))],
      ['warning missing', await appRequest(app).get(`/api/cars/${missingId()}/trash-warning`).set(auth(S.ownerToken))],
      ['trashed list bad page', await appRequest(app).post('/api/trashed-cars/abc/xyz').set(auth(S.ownerToken)).send({ suppliers: [S.agencyId] })],
    ]
    for (const [label, res] of probes) expectNot500(label, res)
    const byLabel = Object.fromEntries(probes)
    expect(byLabel['trash malformed'].status).toBe(400)
    // LaneA 26 Dec: missing car is a named 400, not 204 success
    // (matches users/bookings TRASH/RESTORE/PURGE_NOT_FOUND).
    expect(byLabel['trash missing'].status).toBe(400)
    expect(byLabel['restore missing'].status).toBe(400)
    expect(byLabel['delete missing'].status).toBe(400)
    expect(byLabel['trash no reason'].status).toBe(400)
    expect(byLabel['trash wrong agency'].status).toBe(403)
    expect([401, 403]).toContain(byLabel['trash unauth'].status)
    // Car still live after every refused probe.
    expect((await Car.findById(carId).lean() as any).deletedAt).toBeFalsy()
  })
})

describe('trash500 - legacy booking + client trash/restore/purge', () => {
  it('booking missing required fields trashes/restores/purges', async () => {
    const carId = await insertLegacyCar(`T500-${suffix.slice(0, 6)}-5`)
    const bookingId = oid()
    await Booking.collection.insertOne({
      _id: bookingId,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      car: new mongoose.Types.ObjectId(carId),
      driver: oid(),
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      from: new Date(Date.now() - 5 * DAY), to: new Date(Date.now() - 3 * DAY),
      trashHistory: [], createdAt: new Date(), updatedAt: new Date(),
    } as any)
    const id = bookingId.toString()
    const trashed = await appRequest(app).post('/api/trash-bookings')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'cleanup booking' })
    expectNot500('trash legacy booking', trashed)
    expect(trashed.status).toBe(200)
    const restored = await appRequest(app).post('/api/restore-bookings')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'undo' })
    expectNot500('restore legacy booking', restored)
    expect(restored.status).toBe(200)
    expect((await appRequest(app).post('/api/trash-bookings')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'cleanup again' })).status).toBe(200)
    const purged = await appRequest(app).post('/api/delete-bookings')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'purge booking' })
    expectNot500('purge legacy booking', purged)
    expect(purged.status).toBe(200)
    expect(await Booking.findById(id).lean()).toBeNull()
  })

  it('client missing required fields trashes/restores/purges', async () => {
    const clientId = oid()
    await User.collection.insertOne({
      _id: clientId,
      fullName: 'Legacy Client',
      email: `t500-legacy-${suffix}@test.bookcars.ma`,
      type: bookcarsTypes.UserType.User,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      trashHistory: [], createdAt: new Date(), updatedAt: new Date(),
    } as any)
    const id = clientId.toString()
    const trashed = await appRequest(app).post('/api/trash-users')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'cleanup client' })
    expectNot500('trash legacy client', trashed)
    expect(trashed.status).toBe(200)
    const restored = await appRequest(app).post('/api/restore-users')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'undo' })
    expectNot500('restore legacy client', restored)
    expect(restored.status).toBe(200)
    expect((await appRequest(app).post('/api/trash-users')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'cleanup again' })).status).toBe(200)
    const purged = await appRequest(app).post('/api/delete-users')
      .set(auth(S.ownerToken)).send({ ids: [id], reason: 'purge client' })
    expectNot500('purge legacy client', purged)
    expect(purged.status).toBe(200)
    expect(await User.findById(id).lean()).toBeNull()
  })

  it('booking/client bulk trash/restore/delete malformed+missing+wrong-agency never 500', async () => {
    const probes: Array<[string, any]> = [
      ['trash-bookings malformed', await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken)).send({ ids: ['nope'], reason: 'valid reason' })],
      ['trash-bookings missing', await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken)).send({ ids: [missingId()], reason: 'valid reason' })],
      ['restore-bookings missing', await appRequest(app).post('/api/restore-bookings').set(auth(S.ownerToken)).send({ ids: [missingId()] })],
      ['delete-bookings missing', await appRequest(app).post('/api/delete-bookings').set(auth(S.ownerToken)).send({ ids: [missingId()], reason: 'valid reason' })],
      ['trash-bookings no ids', await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken)).send({ reason: 'valid reason' })],
      ['trash-users malformed', await appRequest(app).post('/api/trash-users').set(auth(S.ownerToken)).send({ ids: ['nope'], reason: 'valid reason' })],
      ['trash-users missing', await appRequest(app).post('/api/trash-users').set(auth(S.ownerToken)).send({ ids: [missingId()], reason: 'valid reason' })],
      ['restore-users missing', await appRequest(app).post('/api/restore-users').set(auth(S.ownerToken)).send({ ids: [missingId()] })],
      ['delete-users missing', await appRequest(app).post('/api/delete-users').set(auth(S.ownerToken)).send({ ids: [missingId()], reason: 'valid reason' })],
      ['booking warning malformed', await appRequest(app).get('/api/bookings/not-an-id/trash-warning').set(auth(S.ownerToken))],
      ['user warning malformed', await appRequest(app).get('/api/users/not-an-id/trash-warning').set(auth(S.ownerToken))],
      ['trashed-bookings bad page', await appRequest(app).post('/api/trashed-bookings/abc/xyz/en').set(auth(S.ownerToken)).send({ suppliers: [S.agencyId] })],
      ['trashed-users bad page', await appRequest(app).post('/api/trashed-users/abc/xyz/en').set(auth(S.ownerToken)).send({})],
    ]
    for (const [label, res] of probes) expectNot500(label, res)
  })
})

describe('trash500 - main CRUD delete/update surfaces never 500 on client faults', () => {
  it('maintenance types/expenses/schedules/work-orders/obligations', async () => {
    const surfaces: Array<[string, string]> = [
      ['category', '/api/maintenance-categories'],
      ['expense', '/api/maintenance-expenses'],
      ['schedule', '/api/maintenance-schedules'],
      ['work-order', '/api/maintenance-work-orders'],
      ['obligation', '/api/recurring-obligations'],
    ]
    for (const [label, base] of surfaces) {
      const probes: Array<[string, any]> = [
        [`${label} delete malformed`, await appRequest(app).delete(`${base}/not-an-id`).set(auth(S.ownerToken))],
        [`${label} delete missing`, await appRequest(app).delete(`${base}/${missingId()}`).set(auth(S.ownerToken))],
        [`${label} update malformed`, await appRequest(app).put(`${base}/not-an-id`).set(auth(S.ownerToken)).send({})],
        [`${label} update missing`, await appRequest(app).put(`${base}/${missingId()}`).set(auth(S.ownerToken)).send({})],
        [`${label} create empty`, await appRequest(app).post(base).set(auth(S.ownerToken)).send({})],
        [`${label} list`, await appRequest(app).get(base).set(auth(S.ownerToken))],
      ]
      for (const [l, res] of probes) expectNot500(l, res)
    }
  })

  it('invoices + payments', async () => {
    const probes: Array<[string, any]> = [
      ['invoice create empty', await appRequest(app).post('/api/invoices').set(auth(S.ownerToken)).send({})],
      ['invoice issue malformed', await appRequest(app).post('/api/invoices/not-an-id/issue').set(auth(S.ownerToken)).send({})],
      ['invoice issue missing', await appRequest(app).post(`/api/invoices/${missingId()}/issue`).set(auth(S.ownerToken)).send({})],
      ['invoice void malformed', await appRequest(app).post('/api/invoices/not-an-id/void').set(auth(S.ownerToken)).send({})],
      ['invoice void-draft missing', await appRequest(app).post(`/api/invoices/${missingId()}/void-draft`).set(auth(S.ownerToken)).send({})],
      ['invoice pdf malformed', await appRequest(app).get('/api/invoices/not-an-id/pdf').set(auth(S.ownerToken))],
      ['invoice list', await appRequest(app).get('/api/invoices').set(auth(S.ownerToken))],
      ['payment create empty', await appRequest(app).post('/api/rental-payments').set(auth(S.ownerToken)).send({})],
      ['payment delete malformed', await appRequest(app).delete('/api/rental-payments/not-an-id').set(auth(S.ownerToken))],
      ['payment delete missing', await appRequest(app).delete(`/api/rental-payments/${missingId()}`).set(auth(S.ownerToken))],
      ['payment update malformed', await appRequest(app).patch('/api/rental-payments/not-an-id').set(auth(S.ownerToken)).send({})],
      ['payment reverse missing', await appRequest(app).post(`/api/rental-payments/${missingId()}/reverse`).set(auth(S.ownerToken)).send({})],
      ['payment confirm missing', await appRequest(app).post(`/api/rental-payments/${missingId()}/confirm`).set(auth(S.ownerToken)).send({})],
      ['payment list', await appRequest(app).get('/api/rental-payments').set(auth(S.ownerToken))],
    ]
    for (const [label, res] of probes) expectNot500(label, res)
  })

  it('locations, countries, users, supplier delete/update malformed+missing', async () => {
    const probes: Array<[string, any]> = [
      ['location delete malformed', await appRequest(app).delete('/api/delete-location/not-an-id').set(auth(S.ownerToken))],
      ['location delete missing', await appRequest(app).delete(`/api/delete-location/${missingId()}`).set(auth(S.ownerToken))],
      ['location update malformed', await appRequest(app).put('/api/update-location/not-an-id').set(auth(S.ownerToken)).send({})],
      ['country delete malformed', await appRequest(app).delete('/api/delete-country/not-an-id').set(auth(S.ownerToken))],
      ['country delete missing', await appRequest(app).delete(`/api/delete-country/${missingId()}`).set(auth(S.ownerToken))],
      ['country update malformed', await appRequest(app).put('/api/update-country/not-an-id').set(auth(S.ownerToken)).send({})],
      ['user update malformed id', await appRequest(app).post('/api/update-user').set(auth(S.ownerToken)).send({ _id: 'not-an-id' })],
      ['user create empty', await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send({})],
      ['car create empty', await appRequest(app).post('/api/create-car').set(auth(S.ownerToken)).send({})],
      ['car update malformed id', await appRequest(app).put('/api/update-car').set(auth(S.ownerToken)).send({ _id: 'not-an-id' })],
      ['supplier delete malformed', await appRequest(app).delete('/api/delete-supplier/not-an-id').set(auth(S.adminToken))],
      ['supplier delete missing', await appRequest(app).delete(`/api/delete-supplier/${missingId()}`).set(auth(S.adminToken))],
      ['supplier update malformed id', await appRequest(app).put('/api/update-supplier').set(auth(S.ownerToken)).send({ _id: 'not-an-id' })],
      ['booking create empty', await appRequest(app).post('/api/create-booking').set(auth(S.ownerToken)).send({})],
      ['booking update empty', await appRequest(app).post('/api/update-booking').set(auth(S.ownerToken)).send({})],
    ]
    for (const [label, res] of probes) expectNot500(label, res)
  })

  it('disposable location + country + type create then delete cleanly', async () => {
    const country = await appRequest(app).post('/api/create-country').set(auth(S.ownerToken)).send({
      names: [{ language: 'en', name: `Disposable ${suffix}` }], supplier: S.agencyId,
    })
    expectNot500('disposable country create', country)
    if (country.status === 200) {
      const loc = await appRequest(app).post('/api/create-location').set(auth(S.ownerToken)).send({
        country: country.body._id,
        names: [{ language: 'en', name: `Disposable loc ${suffix}` }],
        latitude: 34, longitude: -5, supplier: S.agencyId,
      })
      expectNot500('disposable location create', loc)
      if (loc.status === 200) {
        const delLoc = await appRequest(app).delete(`/api/delete-location/${loc.body._id}`).set(auth(S.ownerToken))
        expectNot500('disposable location delete', delLoc)
        expect([200, 204, 409]).toContain(delLoc.status)
      }
      const delCountry = await appRequest(app).delete(`/api/delete-country/${country.body._id}`).set(auth(S.ownerToken))
      expectNot500('disposable country delete', delCountry)
      expect([200, 204, 409]).toContain(delCountry.status)
    }
    const cat = await appRequest(app).post('/api/maintenance-categories').set(auth(S.ownerToken)).send({
      name: `Disposable type ${suffix}`,
    })
    expectNot500('disposable type create', cat)
    if ([200, 201].includes(cat.status) && (cat.body?._id || cat.body?.id)) {
      const del = await appRequest(app).delete(`/api/maintenance-categories/${cat.body._id || cat.body.id}`)
        .set(auth(S.ownerToken)).send({ reason: 'disposable cleanup' })
      expectNot500('disposable type delete', del)
      expect([200, 204, 409]).toContain(del.status)
    }
  })
})

describe('trash500 - file-delete surfaces on legacy rows', () => {
  it('legacy car cover/gallery/document delete works; malformed+missing never 500', async () => {
    const carId = await insertLegacyCar(`T500-${suffix.slice(0, 6)}-6`)
    await Car.collection.updateOne({ _id: new mongoose.Types.ObjectId(carId) }, {
      $set: {
        image: 'legacy-cover.jpg',
        images: ['legacy-gallery.jpg'],
        documents: [{ kind: 'insurance', file: 'legacy-doc.pdf' }],
      },
    })
    const cover = await appRequest(app).post(`/api/delete-car-image/${carId}`).set(auth(S.ownerToken))
    expectNot500('legacy car cover delete', cover)
    expect(cover.status).toBe(200)
    const gallery = await appRequest(app).post(`/api/delete-car-gallery-image/${carId}/legacy-gallery.jpg`).set(auth(S.ownerToken))
    expectNot500('legacy car gallery delete', gallery)
    expect(gallery.status).toBe(200)
    const doc = await appRequest(app).delete(`/api/delete-car-document/${carId}/legacy-doc.pdf`).set(auth(S.ownerToken))
    expectNot500('legacy car document delete', doc)
    expect(doc.status).toBe(200)
    const stored = await Car.findById(carId).lean() as any
    expect(stored.image).toBeFalsy()
    expect(stored.images).toHaveLength(0)
    expect(stored.documents).toHaveLength(0)
    const probes: Array<[string, any]> = [
      ['cover malformed', await appRequest(app).post('/api/delete-car-image/not-an-id').set(auth(S.ownerToken))],
      ['gallery malformed', await appRequest(app).post('/api/delete-car-gallery-image/not-an-id/x.jpg').set(auth(S.ownerToken))],
      ['doc malformed', await appRequest(app).delete('/api/delete-car-document/not-an-id/x.pdf').set(auth(S.ownerToken))],
      ['location image malformed', await appRequest(app).post('/api/delete-location-image/not-an-id').set(auth(S.ownerToken))],
      ['avatar malformed', await appRequest(app).post('/api/delete-avatar/not-an-id').set(auth(S.ownerToken))],
      ['license malformed', await appRequest(app).post('/api/delete-license/not-an-id').set(auth(S.ownerToken))],
      ['client doc malformed', await appRequest(app).post('/api/delete-client-document/not-an-id/x.pdf').set(auth(S.ownerToken))],
      ['supplier contract malformed', await appRequest(app).post('/api/delete-contract/not-an-id/en').set(auth(S.ownerToken))],
      ['supplier stamp malformed', await appRequest(app).post('/api/delete-supplier-stamp/not-an-id').set(auth(S.ownerToken))],
    ]
    for (const [label, res] of probes) expectNot500(label, res)
  })

  it('legacy client avatar/license/document delete works', async () => {
    const clientId = oid()
    await User.collection.insertOne({
      _id: clientId,
      fullName: 'Legacy Files Client',
      email: `t500-files-${suffix}@test.bookcars.ma`,
      type: bookcarsTypes.UserType.User,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      avatar: 'legacy-avatar.jpg',
      license: 'legacy-license.jpg',
      clientDocuments: [{ kind: 'cin', file: 'legacy-cin.pdf' }],
      trashHistory: [], createdAt: new Date(), updatedAt: new Date(),
    } as any)
    const id = clientId.toString()
    const avatar = await appRequest(app).post(`/api/delete-avatar/${id}`).set(auth(S.ownerToken))
    expectNot500('legacy avatar delete', avatar)
    expect(avatar.status).toBe(200)
    const license = await appRequest(app).post(`/api/delete-license/${id}`).set(auth(S.ownerToken))
    expectNot500('legacy license delete', license)
    expect(license.status).toBe(200)
    const doc = await appRequest(app).post(`/api/delete-client-document/${id}/legacy-cin.pdf`).set(auth(S.ownerToken))
    expectNot500('legacy client document delete', doc)
    expect(doc.status).toBe(200)
  })
})
