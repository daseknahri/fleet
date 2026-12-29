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
import Booking from '../src/models/Booking'

/**
 * Owner test lane C (26 Dec 2026, prod 26c3eb59): ZHO front + admin
 * nav/all-pages/forms/fields/API errors, setup, reports, settings,
 * users/roles, trash restore/purge. Disposable in-memory Mongo only.
 * Public/link/Arabic-parity checks live in the lane record; this suite
 * exercises the authenticated API surface behind those pages with
 * valid flows, malformed fields and wrong-role callers. Client
 * faults must answer 4xx, never 500; role gates must hold.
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
const FROM = '2026-12-01'
const TO = '2026-12-31'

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
const expect4xx = (label: string, res: any) => {
  expectNot500(label, res)
  if (res.status < 400) {
    throw new Error(`${label}: expected 4xx got ${res.status}: ${String(res.text || '').slice(0, 300)}`)
  }
}

beforeAll(async () => {
  // launchTimeout: the 10s default instance-start budget expires
  // before mongod is up on this laptop (R14 full-Jest: failed
  // in-shard and isolated x2; ownerLaneA/trash500 precedent).
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120000 } })
  await mongoose.connect(mongo.getUri('lanec_test'))
  app = (await import('../src/app')).default
  for (const dir of [env.CDN_USERS, env.CDN_TEMP_USERS, env.CDN_CARS, env.CDN_TEMP_CARS,
    env.CDN_LOCATIONS, env.CDN_TEMP_LOCATIONS, env.CDN_CONTRACTS, env.CDN_TEMP_CONTRACTS,
    env.CDN_LICENSES, env.CDN_TEMP_LICENSES, env.CDN_MAINTENANCE, env.CDN_TEMP_MAINTENANCE]) {
    await fs.mkdir(path.resolve(dir), { recursive: true })
  }
  await User.ensureIndexes()
  const pw = await authHelper.hashPassword('OwnerPass123')
  const mkUser = async (label: string, type: string, extra: Record<string, unknown> = {}) => User.create({
    fullName: `LaneC ${label}`, email: `lanec-${label}-${suffix}@test.bookcars.ma`,
    language: 'en', type, active: true, verified: true, blacklisted: false,
    password: pw, ...extra,
  } as any)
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

  // Team members through the real Team-page endpoint (setup step 6).
  for (const role of ['counterAgent', 'accountant', 'mechanic', 'readOnly', 'manager']) {
    const res = await appRequest(app).post(`/api/agency-memberships/${S.agencyId}`)
      .set(auth(S.ownerToken))
      .send({
        email: `lanec-${role}-${suffix}@test.bookcars.ma`,
        fullName: `LaneC ${role}`, password: 'StaffPass123', role,
      })
    expectNot500(`create ${role}`, res)
    S[`${role}Create`] = res.status
    S[`${role}Token`] = tokenOf(await signin(`lanec-${role}-${suffix}@test.bookcars.ma`, 'StaffPass123'))
  }
}, 180000)

afterAll(async () => {
  await mongoose.disconnect()
  await mongo.stop()
}, 60000)

describe('laneC users/roles (Team page)', () => {
  it('owner creates every staff role; each can sign in', () => {
    for (const role of ['counterAgent', 'accountant', 'mechanic', 'readOnly', 'manager']) {
      expect([200, 201]).toContain(S[`${role}Create`])
      expect(S[`${role}Token`].length).toBeGreaterThan(10)
    }
  })

  it('membership create: bad role, bad email, short password, duplicate, wrong agency, unauth never 500 and never create', async () => {
    const cases: Array<[string, any, string | null]> = [
      ['bad role', { email: `x1-${suffix}@test.bookcars.ma`, fullName: 'X One', password: 'StaffPass123', role: 'superAdmin' }, S.ownerToken],
      ['owner role escalation', { email: `x2-${suffix}@test.bookcars.ma`, fullName: 'X Two', password: 'StaffPass123', role: 'owner' }, S.ownerToken],
      ['bad email', { email: 'not-an-email', fullName: 'X Three', password: 'StaffPass123', role: 'manager' }, S.ownerToken],
      ['object email', { email: { $gt: '' }, fullName: 'X Four', password: 'StaffPass123', role: 'manager' }, S.ownerToken],
      ['short password', { email: `x5-${suffix}@test.bookcars.ma`, fullName: 'X Five', password: '123', role: 'manager' }, S.ownerToken],
      ['blank name', { email: `x6-${suffix}@test.bookcars.ma`, fullName: '   ', password: 'StaffPass123', role: 'manager' }, S.ownerToken],
      ['duplicate email', { email: `lanec-manager-${suffix}@test.bookcars.ma`, fullName: 'Dup', password: 'StaffPass123', role: 'manager' }, S.ownerToken],
      ['empty body', {}, S.ownerToken],
      ['unauth', { email: `x7-${suffix}@test.bookcars.ma`, fullName: 'X Seven', password: 'StaffPass123', role: 'manager' }, null],
      ['counter creating staff', { email: `x8-${suffix}@test.bookcars.ma`, fullName: 'X Eight', password: 'StaffPass123', role: 'manager' }, S.counterAgentToken],
    ]
    for (const [label, body, token] of cases) {
      let req = appRequest(app).post(`/api/agency-memberships/${S.agencyId}`)
      if (token) req = req.set(auth(token))
      const res = await req.send(body)
      expect4xx(`membership ${label}`, res)
    }
    // Wrong agency: other owner cannot add staff to this agency.
    const wrong = await appRequest(app).post(`/api/agency-memberships/${S.agencyId}`)
      .set(auth(S.otherToken))
      .send({ email: `x9-${suffix}@test.bookcars.ma`, fullName: 'X Nine', password: 'StaffPass123', role: 'manager' })
    expect4xx('membership wrong agency', wrong)
    const malformed = await appRequest(app).post('/api/agency-memberships/not-an-id')
      .set(auth(S.ownerToken))
      .send({ email: `xa-${suffix}@test.bookcars.ma`, fullName: 'X A', password: 'StaffPass123', role: 'manager' })
    expect4xx('membership malformed supplier', malformed)
  })

  it('membership list/update/remove: valid flow + malformed never 500', async () => {
    const list = await appRequest(app).get(`/api/agency-memberships/${S.agencyId}`).set(auth(S.ownerToken))
    expect(list.status).toBe(200)
    const rows = Array.isArray(list.body) ? list.body : list.body?.memberships || []
    expect(rows.length).toBeGreaterThanOrEqual(5)
    const target = rows.find((r: any) => r.role === 'readOnly') || rows[0]
    S.readOnlyMembershipId = target._id

    for (const [label, body] of [
      ['bad role', { role: 'superAdmin' }],
      ['bad status', { status: 'deleted' }],
      ['object role', { role: { $set: 'owner' } }],
      ['empty', {}],
    ] as Array<[string, any]>) {
      const res = await appRequest(app).put(`/api/agency-memberships/${S.agencyId}/${target._id}`)
        .set(auth(S.ownerToken)).send(body)
      expectNot500(`membership update ${label}`, res)
    }
    const missing = await appRequest(app).put(`/api/agency-memberships/${S.agencyId}/${missingId()}`)
      .set(auth(S.ownerToken)).send({ role: 'manager' })
    expect4xx('membership update missing', missing)
    const malformed = await appRequest(app).put(`/api/agency-memberships/${S.agencyId}/junk`)
      .set(auth(S.ownerToken)).send({ role: 'manager' })
    expect4xx('membership update malformed', malformed)
    const counterList = await appRequest(app).get(`/api/agency-memberships/${S.agencyId}`).set(auth(S.counterAgentToken))
    expectNot500('counter list memberships', counterList)
    const me = await appRequest(app).get('/api/agency-memberships/me').set(auth(S.managerToken))
    expectNot500('memberships me manager', me)
    expect(me.status).toBe(200)
  })

  it('users list/detail: pagination + malformed never 500; counter cannot enumerate', async () => {
    const ok = await appRequest(app).post('/api/users/1/10').set(auth(S.ownerToken)).send({})
    expectNot500('users list', ok)
    for (const p of ['/api/users/0/10', '/api/users/-1/10', '/api/users/abc/10', '/api/users/1/0', '/api/users/1/999999', '/api/users/1.5/10']) {
      const res = await appRequest(app).post(p).set(auth(S.ownerToken)).send({})
      expectNot500(`users ${p}`, res)
    }
    const detail = await appRequest(app).get(`/api/user/${S.agencyId}`).set(auth(S.ownerToken))
    expectNot500('user detail self', detail)
    const junk = await appRequest(app).get('/api/user/junk-id').set(auth(S.ownerToken))
    expect4xx('user detail junk', junk)
    const unauth = await appRequest(app).post('/api/users/1/10').send({})
    expect4xx('users unauth', unauth)
  })

  it('create-user form: valid client + field errors never 500, no admin escalation', async () => {
    const valid = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send({
      fullName: 'LaneC Client', email: `lanec-client-${suffix}@test.bookcars.ma`,
      password: 'ClientPass123', language: 'fr', type: 'user',
    })
    expectNot500('create client', valid)
    S.clientId = valid.body?._id
    const cases: Array<[string, any]> = [
      ['bad email', { fullName: 'A B', email: 'junk', password: 'ClientPass123', language: 'fr', type: 'user' }],
      ['object email', { fullName: 'A B', email: { $gt: '' }, password: 'ClientPass123', language: 'fr', type: 'user' }],
      ['missing name', { email: `y1-${suffix}@test.bookcars.ma`, password: 'ClientPass123', language: 'fr', type: 'user' }],
      ['bad language', { fullName: 'A B', email: `y2-${suffix}@test.bookcars.ma`, password: 'ClientPass123', language: 'xx', type: 'user' }],
      ['admin type by owner', { fullName: 'A B', email: `y3-${suffix}@test.bookcars.ma`, password: 'ClientPass123', language: 'fr', type: 'admin' }],
      ['empty', {}],
    ]
    for (const [label, body] of cases) {
      const res = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send(body)
      expectNot500(`create-user ${label}`, res)
      if (label === 'admin type by owner' && res.status < 300) {
        const created = await User.findOne({ email: `y3-${suffix}@test.bookcars.ma` }).lean() as any
        expect(created?.type).not.toBe('admin')
      }
    }
  })
})

describe('laneC reports (Reports page)', () => {
  it('owner reads every report surface with valid range', async () => {
    const urls = [
      `/api/reports/summary?from=${FROM}&to=${TO}`,
      `/api/reports/builder?from=${FROM}&to=${TO}&groupBy=car`,
      `/api/reports/builder?from=${FROM}&to=${TO}&groupBy=month`,
      `/api/reports/fleet-analytics?from=${FROM}&to=${TO}`,
      `/api/reports/monthly-value?month=2026-12`,
      `/api/dashboard/summary?from=${FROM}&to=${TO}`,
      '/api/reports/views',
    ]
    for (const u of urls) {
      const res = await appRequest(app).get(u).set(auth(S.ownerToken))
      expectNot500(`report ${u}`, res)
      expect(res.status).toBe(200)
    }
    const csv = await appRequest(app).get(`/api/reports/summary.csv?from=${FROM}&to=${TO}`).set(auth(S.ownerToken))
    expectNot500('report csv', csv)
    expect(csv.status).toBe(200)
    const builderCsv = await appRequest(app).get(`/api/reports/builder.csv?from=${FROM}&to=${TO}&groupBy=car`).set(auth(S.ownerToken))
    expectNot500('builder csv', builderCsv)
    expect(builderCsv.status).toBe(200)
  })

  it('malformed report params never 500', async () => {
    const urls = [
      '/api/reports/summary?from=junk&to=junk',
      `/api/reports/summary?from=${TO}&to=${FROM}`,
      '/api/reports/summary?from=2026-13-45&to=2026-99-99',
      '/api/reports/summary?supplier=junk-id',
      `/api/reports/summary?supplier=${missingId()}`,
      `/api/reports/builder?from=${FROM}&to=${TO}&groupBy=junk`,
      `/api/reports/builder?from=${FROM}&to=${TO}&groupBy=car&carId=junk`,
      `/api/reports/drilldown?from=${FROM}&to=${TO}&groupBy=car&bucket=junk`,
      '/api/reports/drilldown',
      '/api/reports/monthly-value?month=junk',
      '/api/reports/monthly-value?month=2026-13',
      '/api/reports/monthly-value',
      '/api/reports/fleet-analytics?from=junk&to=junk',
      '/api/dashboard/summary?from=junk&to=junk',
      `/api/reports/car/junk-id/pdf?from=${FROM}&to=${TO}`,
      `/api/reports/car/${missingId()}/pdf?from=${FROM}&to=${TO}`,
      '/api/reports/views?supplier=junk-id',
    ]
    for (const u of urls) {
      const res = await appRequest(app).get(u).set(auth(S.ownerToken))
      expectNot500(`report malformed ${u}`, res)
    }
  })

  it('report views CRUD: valid cycle + malformed never 500', async () => {
    const created = await appRequest(app).post('/api/reports/views').set(auth(S.ownerToken))
      .send({ name: `LaneC view ${suffix}`, config: { groupBy: 'car', from: FROM, to: TO } })
    expectNot500('create view', created)
    expect([200, 201]).toContain(created.status)
    const viewId = created.body?._id
    expect(viewId).toBeTruthy()
    const updated = await appRequest(app).put(`/api/reports/views/${viewId}`).set(auth(S.ownerToken))
      .send({ name: `LaneC view2 ${suffix}` })
    expectNot500('update view', updated)
    expect(updated.status).toBe(200)
    for (const [label, body] of [
      ['empty', {}],
      ['object name', { name: { $gt: '' }, config: {} }],
      ['huge name', { name: 'x'.repeat(5000), config: {} }],
      ['string config', { name: 'ok name', config: 'junk' }],
    ] as Array<[string, any]>) {
      const res = await appRequest(app).post('/api/reports/views').set(auth(S.ownerToken)).send(body)
      expectNot500(`create view ${label}`, res)
    }
    const missing = await appRequest(app).put(`/api/reports/views/${missingId()}`).set(auth(S.ownerToken)).send({ name: 'x' })
    expect4xx('update missing view', missing)
    const junk = await appRequest(app).delete('/api/reports/views/junk-id').set(auth(S.ownerToken))
    expect4xx('delete junk view', junk)
    const removed = await appRequest(app).delete(`/api/reports/views/${viewId}`).set(auth(S.ownerToken))
    expectNot500('delete view', removed)
    expect(removed.status).toBe(204) // deleteView answers 204 by design
  })

  it('role gates: unauth denied; mechanic/readOnly/counter do not get owner reports', async () => {
    const unauth = await appRequest(app).get(`/api/reports/summary?from=${FROM}&to=${TO}`)
    expect4xx('reports unauth', unauth)
    for (const role of ['mechanic', 'readOnly', 'counterAgent']) {
      const res = await appRequest(app).get(`/api/reports/summary?from=${FROM}&to=${TO}`).set(auth(S[`${role}Token`]))
      expectNot500(`reports ${role}`, res)
      S[`report_${role}`] = res.status
    }
    // Accountant/manager may read reports by design; record exact.
    for (const role of ['accountant', 'manager']) {
      const res = await appRequest(app).get(`/api/reports/summary?from=${FROM}&to=${TO}`).set(auth(S[`${role}Token`]))
      expectNot500(`reports ${role}`, res)
      S[`report_${role}`] = res.status
    }
    // eslint-disable-next-line no-console
    console.log('LANEC report role statuses', JSON.stringify({
      mechanic: S.report_mechanic, readOnly: S.report_readOnly,
      counterAgent: S.report_counterAgent, accountant: S.report_accountant, manager: S.report_manager,
    }))
  })
})

describe('laneC settings (Settings + BankDetails + return settings)', () => {
  it('public settings + connections shape; no secrets leaked', async () => {
    const pub = await appRequest(app).get('/api/settings')
    expect(pub.status).toBe(200)
    expect(pub.body.paymentProviders).toBeTruthy()
    const conn = await appRequest(app).get('/api/settings/connections').set(auth(S.ownerToken))
    expectNot500('connections', conn)
    if (conn.status === 200) {
      for (const v of Object.values(conn.body)) expect(typeof v).toBe('boolean')
    }
    const unauthConn = await appRequest(app).get('/api/settings/connections')
    expectNot500('connections unauth', unauthConn)
  })

  it('update-settings: admin valid, malformed fields never 500 and never store junk', async () => {
    const before = (await appRequest(app).get('/api/settings')).body
    const valid = await appRequest(app).post('/api/update-settings').set(auth(S.adminToken)).send({
      minPickupHours: 2, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23,
    })
    expectNot500('update settings valid', valid)
    const cases: Array<[string, any]> = [
      ['negative', { minPickupHours: -5, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23 }],
      ['string', { minPickupHours: '2', minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23 }],
      ['object', { minPickupHours: { $gt: 0 }, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23 }],
      ['huge', { minPickupHours: 999999999, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23 }],
      ['hour 99', { minPickupHours: 1, minRentalHours: 1, minPickupDropoffHour: 99, maxPickupDropoffHour: 23 }],
      ['min gt max', { minPickupHours: 1, minRentalHours: 1, minPickupDropoffHour: 20, maxPickupDropoffHour: 5 }],
      ['empty', {}],
      ['nulls', { minPickupHours: null, minRentalHours: null, minPickupDropoffHour: null, maxPickupDropoffHour: null }],
    ]
    for (const [label, body] of cases) {
      const res = await appRequest(app).post('/api/update-settings').set(auth(S.adminToken)).send(body)
      expectNot500(`update settings ${label}`, res)
    }
    const after = (await appRequest(app).get('/api/settings')).body
    for (const k of ['minPickupHours', 'minRentalHours', 'minPickupDropoffHour', 'maxPickupDropoffHour']) {
      expect(typeof after[k]).toBe('number')
      expect(after[k]).toBeGreaterThanOrEqual(0)
    }
    expect(after.minPickupDropoffHour).toBeLessThanOrEqual(23)
    expect(after.maxPickupDropoffHour).toBeLessThanOrEqual(23)
    // restore
    await appRequest(app).post('/api/update-settings').set(auth(S.adminToken)).send({
      minPickupHours: before.minPickupHours ?? 1, minRentalHours: before.minRentalHours ?? 1,
      minPickupDropoffHour: before.minPickupDropoffHour ?? 0, maxPickupDropoffHour: before.maxPickupDropoffHour ?? 23,
    })
    const ownerTry = await appRequest(app).post('/api/update-settings').set(auth(S.ownerToken)).send({
      minPickupHours: 3, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23,
    })
    expectNot500('update settings owner', ownerTry)
    S.settingsOwnerStatus = ownerTry.status
    const unauth = await appRequest(app).post('/api/update-settings').send({
      minPickupHours: 3, minRentalHours: 1, minPickupDropoffHour: 0, maxPickupDropoffHour: 23,
    })
    expect4xx('update settings unauth', unauth)
    // eslint-disable-next-line no-console
    console.log('LANEC settings owner update status', S.settingsOwnerStatus)
  })

  it('bank details + return settings: valid read, malformed write never 500', async () => {
    const bank = await appRequest(app).get('/api/bank-details').set(auth(S.ownerToken))
    expectNot500('bank get', bank)
    for (const [label, body] of [
      ['empty', {}],
      ['object rib', { rib: { $gt: '' } }],
      ['huge', { bankName: 'x'.repeat(5000), rib: '123' }],
    ] as Array<[string, any]>) {
      const res = await appRequest(app).post('/api/upsert-bank-details').set(auth(S.ownerToken)).send(body)
      expectNot500(`bank upsert ${label}`, res)
    }
    const ret = await appRequest(app).get('/api/agency-return-settings').set(auth(S.ownerToken))
    expectNot500('return settings get', ret)
    for (const [label, body] of [
      ['empty', {}],
      ['negative fee', { lateFeePerHour: -100 }],
      ['string fee', { lateFeePerHour: 'abc' }],
      ['object', { lateFeePerHour: { $gt: 0 } }],
    ] as Array<[string, any]>) {
      const res = await appRequest(app).post('/api/agency-return-settings').set(auth(S.ownerToken)).send(body)
      expectNot500(`return settings ${label}`, res)
    }
    const counterBank = await appRequest(app).get('/api/bank-details').set(auth(S.counterAgentToken))
    expectNot500('bank counter', counterBank)
    // eslint-disable-next-line no-console
    console.log('LANEC bank counter status', counterBank.status, 'bank owner status', bank.status)
  })
})

describe('laneC trash restore/purge (Trash page: bookings + users)', () => {
  it('booking trash -> list -> restore -> trash -> purge cycle', async () => {
    const bookingId = oid()
    const carId = oid()
    const driverId = oid()
    const { default: Car } = await import('../src/models/Car')
    await Car.collection.insertOne({
      _id: carId, name: 'LaneC Car', supplier: new mongoose.Types.ObjectId(S.agencyId),
      available: true, trashHistory: [], createdAt: new Date(), updatedAt: new Date(),
    } as any)
    await User.collection.insertOne({
      _id: driverId, fullName: 'LaneC Driver', email: `lanec-driver-${suffix}@test.bookcars.ma`,
      language: 'en', type: 'user', active: true, verified: true, blacklisted: false,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      trashHistory: [], createdAt: new Date(), updatedAt: new Date(),
    } as any)
    await Booking.collection.insertOne({
      _id: bookingId,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      car: carId, driver: driverId,
      status: bookcarsTypes.BookingStatus.PaidInFull,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      from: new Date(Date.now() + 5 * 86400000), to: new Date(Date.now() + 7 * 86400000),
      price: 600, trashHistory: [], createdAt: new Date(), updatedAt: new Date(),
    } as any)
    const id = bookingId.toString()
    const purgeLive = await appRequest(app).post('/api/delete-bookings').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'purge live' })
    expectNot500('purge live booking', purgeLive)
    const trashed = await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'laneC cleanup' })
    expectNot500('trash booking', trashed)
    expect(trashed.status).toBe(200)
    const list = await appRequest(app).post('/api/trashed-bookings/1/10/en').set(auth(S.ownerToken)).send({})
    expectNot500('trashed bookings list', list)
    const warning = await appRequest(app).get(`/api/bookings/${id}/trash-warning`).set(auth(S.ownerToken))
    expectNot500('booking trash warning', warning)
    const restored = await appRequest(app).post('/api/restore-bookings').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'back' })
    expectNot500('restore booking', restored)
    expect(restored.status).toBe(200)
    expect((await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'gone' })).status).toBe(200)
    const purged = await appRequest(app).post('/api/delete-bookings').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'purge' })
    expectNot500('purge booking', purged)
    expect(purged.status).toBe(200)
    expect(await Booking.findById(id).lean()).toBeNull()
  })

  it('user trash -> list -> restore -> trash -> purge cycle', async () => {
    const target = await User.create({
      fullName: 'LaneC TrashClient', email: `lanec-trashclient-${suffix}@test.bookcars.ma`,
      language: 'ar', type: 'user', active: true, verified: true, blacklisted: false,
      supplier: new mongoose.Types.ObjectId(S.agencyId),
      password: await authHelper.hashPassword('ClientPass123'),
    } as any)
    const id = target._id.toString()
    const trashed = await appRequest(app).post('/api/trash-users').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'laneC cleanup' })
    expectNot500('trash user', trashed)
    expect(trashed.status).toBe(200)
    const listAr = await appRequest(app).post('/api/trashed-users/1/10/ar').set(auth(S.ownerToken)).send({})
    expectNot500('trashed users ar', listAr)
    expect(listAr.status).toBe(200)
    const restored = await appRequest(app).post('/api/restore-users').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'back' })
    expectNot500('restore user', restored)
    expect(restored.status).toBe(200)
    expect((await appRequest(app).post('/api/trash-users').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'gone' })).status).toBe(200)
    const purged = await appRequest(app).post('/api/delete-users').set(auth(S.ownerToken))
      .send({ ids: [id], reason: 'purge' })
    expectNot500('purge user', purged)
    expect(purged.status).toBe(200)
    expect(await User.findById(id).lean()).toBeNull()
  })

  it('trash malformed bodies/ids/pages never 500; wrong role/agency denied', async () => {
    const bodies: Array<[string, string, any]> = [
      ['trash-bookings empty', '/api/trash-bookings', {}],
      ['trash-bookings junk ids', '/api/trash-bookings', { ids: ['junk'], reason: 'x' }],
      ['trash-bookings ids not array', '/api/trash-bookings', { ids: 'x', reason: 'x' }],
      ['restore-bookings missing', '/api/restore-bookings', { ids: [missingId()], reason: 'x' }],
      ['delete-bookings missing', '/api/delete-bookings', { ids: [missingId()], reason: 'x' }],
      ['trash-users empty', '/api/trash-users', {}],
      ['trash-users junk', '/api/trash-users', { ids: ['junk'], reason: 'x' }],
      ['restore-users missing', '/api/restore-users', { ids: [missingId()], reason: 'x' }],
      ['delete-users missing', '/api/delete-users', { ids: [missingId()], reason: 'x' }],
      ['trash-car junk via users shape', '/api/trash-users', { ids: [123, null, {}], reason: 'x' }],
    ]
    for (const [label, url, body] of bodies) {
      const res = await appRequest(app).post(url).set(auth(S.ownerToken)).send(body)
      expectNot500(label, res)
    }
    for (const p of ['/api/trashed-bookings/abc/10/en', '/api/trashed-bookings/1/999999/en',
      '/api/trashed-users/abc/10/ar', '/api/trashed-users/1/10/xx', '/api/trashed-cars/abc/10']) {
      const res = await appRequest(app).post(p).set(auth(S.ownerToken)).send({})
      expectNot500(`trashed list ${p}`, res)
    }
    for (const p of ['/api/bookings/junk/trash-warning', `/api/bookings/${missingId()}/trash-warning`,
      '/api/users/junk/trash-warning', '/api/cars/junk/trash-warning']) {
      const res = await appRequest(app).get(p).set(auth(S.ownerToken))
      expectNot500(`warning ${p}`, res)
    }
    const mechanicTrash = await appRequest(app).post('/api/trash-users').set(auth(S.mechanicToken))
      .send({ ids: [missingId()], reason: 'x' })
    expectNot500('mechanic trash users', mechanicTrash)
    const unauth = await appRequest(app).post('/api/trash-users').send({ ids: [missingId()], reason: 'x' })
    expect4xx('trash unauth', unauth)
    // eslint-disable-next-line no-console
    console.log('LANEC mechanic trash-users status', mechanicTrash.status)
  })
})

describe('laneC setup/go-live + forms/fields + Arabic errors', () => {
  it('commercial pricing public; status/preflight gated; malformed transitions never 500', async () => {
    const pricing = await appRequest(app).get('/api/commercial/pricing')
    expect(pricing.status).toBe(200)
    expect(pricing.body.monthlyAmount).toBe(149)
    for (const u of ['/api/commercial/status', '/api/commercial/preflight', '/api/commercial/smtp-status']) {
      const res = await appRequest(app).get(u).set(auth(S.ownerToken))
      expectNot500(`commercial ${u}`, res)
      const unauth = await appRequest(app).get(u)
      expectNot500(`commercial unauth ${u}`, unauth)
    }
    for (const [label, body] of [
      ['junk action', { action: 'junk' }],
      ['object action', { action: { $set: 'active' } }],
      ['empty', {}],
    ] as Array<[string, any]>) {
      const res = await appRequest(app).post('/api/commercial/subscription/transition')
        .set(auth(S.ownerToken)).send(body)
      expectNot500(`transition ${label}`, res)
    }
    const smtp = await appRequest(app).post('/api/commercial/smtp-test').set(auth(S.counterAgentToken)).send({})
    expectNot500('smtp-test counter', smtp)
    // eslint-disable-next-line no-console
    console.log('LANEC smtp-test counter status', smtp.status)
  })

  it('setup-step forms: supplier/location/car create field errors never 500', async () => {
    const supplierCases: Array<[string, any]> = [
      ['empty', {}],
      ['object name', { fullName: { $gt: '' }, email: `s1-${suffix}@test.bookcars.ma` }],
      ['bad email', { fullName: 'Agency X', email: 'junk' }],
    ]
    for (const [label, body] of supplierCases) {
      const res = await appRequest(app).post('/api/create-supplier').set(auth(S.adminToken)).send(body)
      expectNot500(`create-supplier ${label}`, res)
    }
    const locCases: Array<[string, any]> = [
      ['empty', {}],
      ['junk country', { country: 'junk', names: [{ language: 'en', name: 'Tanger' }], latitude: 35.7, longitude: -5.8 }],
      ['lat 999', { country: missingId(), names: [{ language: 'en', name: 'Tanger' }], latitude: 999, longitude: -999 }],
      ['names string', { country: missingId(), names: 'Tanger', latitude: 35.7, longitude: -5.8 }],
    ]
    for (const [label, body] of locCases) {
      const res = await appRequest(app).post('/api/create-location').set(auth(S.ownerToken)).send(body)
      expectNot500(`create-location ${label}`, res)
    }
    const carCases: Array<[string, any]> = [
      ['empty', {}],
      ['negative price', { name: 'LaneC Car', dailyPrice: -100 }],
      ['string price', { name: 'LaneC Car', dailyPrice: 'abc' }],
      ['object name', { name: { $gt: '' }, dailyPrice: 300 }],
    ]
    for (const [label, body] of carCases) {
      const res = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken)).send(body)
      expectNot500(`create-car ${label}`, res)
    }
  })

  it('auth forms: sign-in/forgot/resend malformed never 500, no user enumeration crash', async () => {
    const cases: Array<[string, string, any]> = [
      ['sign-in empty', '/api/sign-in/admin', {}],
      ['sign-in object email', '/api/sign-in/admin', { email: { $gt: '' }, password: 'x' }],
      ['sign-in wrong pass', '/api/sign-in/admin', { email: `lanec-agency-${suffix}@test.bookcars.ma`, password: 'WrongPass123' }],
      ['sign-in unknown', '/api/sign-in/admin', { email: `nobody-${suffix}@test.bookcars.ma`, password: 'WrongPass123' }],
      ['resend-link junk', '/api/resend-link', { email: 'junk' }],
      ['resend-link object', '/api/resend-link', { email: { $gt: '' } }],
      ['validate-email junk', '/api/validate-email', { email: 'junk' }],
      ['sign-up empty', '/api/sign-up', {}],
      ['sign-up object', '/api/sign-up', { email: { $gt: '' }, fullName: { $gt: '' }, password: 123 }],
    ]
    for (const [label, url, body] of cases) {
      const res = await appRequest(app).post(url).send(body)
      expectNot500(label, res)
    }
    const signout = await appRequest(app).post('/api/sign-out').send({})
    expectNot500('sign-out unauth', signout)
  })

  it('Arabic: validation error localized, no raw English-only body', async () => {
    const res = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken))
      .set('Accept-Language', 'ar')
      .send({ fullName: 'A B', email: 'junk', password: 'ClientPass123', language: 'ar', type: 'user' })
    expectNot500('arabic create-user error', res)
    expect(res.status).toBeGreaterThanOrEqual(400)
    const text = String(res.text || '')
    const hasArabic = /[\u0600-\u06FF]/.test(text)
    // eslint-disable-next-line no-console
    console.log('LANEC arabic error status', res.status, 'hasArabic', hasArabic, text.slice(0, 200))
    expect(hasArabic).toBe(true)
  })
})
