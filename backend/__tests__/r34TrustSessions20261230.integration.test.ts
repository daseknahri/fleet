import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import { deviceLabelFromUserAgent } from '../src/utils/sessionRegistry'
import User from '../src/models/User'
import UserSession from '../src/models/UserSession'
import RevokedSession from '../src/models/RevokedSession'
import AgencyMembership from '../src/models/AgencyMembership'

/**
 * R34 lane 3 (gap-hunt #5) - last-login stamp, active-session
 * registry, revoke-one / revoke-all-others, Owner/Manager over
 * own-agency staff, revoked token refused on the next request.
 * Disposable in-memory Mongo, real HTTP sign-ins (mobile token
 * shape), mail/Stripe/PayPal/Redis mocked (ownerLaneA pattern).
 */
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async () => ({})),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_r34' })) },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(async () => ({})),
}))
const mockRedis = {
  eval: async () => [1, 999], on: () => undefined, quit: async () => undefined,
  disconnect: () => undefined, get: async () => null, set: async () => 'OK',
  del: async () => 0, expire: async () => 0, hgetall: async () => ({}),
  hmget: async () => [], hmset: async () => 'OK', exists: async () => 0,
  keys: async () => [],
}
jest.unstable_mockModule('../src/config/redis.js', () => ({
  default: mockRedis, redis: mockRedis,
}))

let app: any
let mongo: MongoMemoryServer
const rand = () => Math.random().toString(36).slice(2, 10)
const suffix = `${Date.now().toString(36)}${rand()}`
const S: Record<string, any> = {}
const PASSWORD = 'Secret123'
const UA_CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const UA_SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const UA_FIREFOX_ANDROID = 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0'

const auth = (token: string) => ({ [env.X_ACCESS_TOKEN]: token })
const signin = (email: string, userAgent = UA_CHROME_WIN, stayConnected = true) => appRequest(app)
  .post('/api/sign-in/admin')
  .set('User-Agent', userAgent)
  .send({ email, password: PASSWORD, stayConnected, mobile: true })
const tokenOf = (res: any): string => res.body?.accessToken || ''
const listSessions = (token: string, userId: string) => appRequest(app)
  .get(`/api/sessions/${userId}`).set(auth(token))

const makeUser = async (label: string, type: bookcarsTypes.UserType) => User.create({
  email: `r34-${label}-${suffix}@test.bookcars.ma`,
  fullName: `R34 ${label}`,
  language: 'en',
  type,
  active: true,
  verified: true,
  blacklisted: false,
  password: await authHelper.hashPassword(PASSWORD),
} as any)

const makeStaff = async (label: string, supplierId: any, role: bookcarsTypes.AgencyRole) => {
  const staff = await makeUser(label, bookcarsTypes.UserType.Staff)
  await AgencyMembership.create({
    supplier: supplierId,
    user: staff._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any)
  return staff
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120000 } })
  await mongoose.connect(mongo.getUri('r34_trust_test'))
  app = (await import('../src/app')).default
  await User.ensureIndexes()
  await UserSession.ensureIndexes()
  await RevokedSession.ensureIndexes()
  await AgencyMembership.ensureIndexes()

  S.owner = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  S.manager = await makeStaff('manager', S.owner._id, bookcarsTypes.AgencyRole.Manager)
  S.counter = await makeStaff('counter', S.owner._id, bookcarsTypes.AgencyRole.CounterAgent)
  S.otherOwner = await makeUser('other-owner', bookcarsTypes.UserType.Supplier)
  S.otherStaff = await makeStaff('other-staff', S.otherOwner._id, bookcarsTypes.AgencyRole.CounterAgent)
})

afterAll(async () => {
  await mongoose.disconnect().catch(() => undefined)
  await mongo?.stop().catch(() => undefined)
})

describe('R34 session registry (gap-hunt #5)', () => {
  it('device label is coarse browser + OS, never a fingerprint', () => {
    expect(deviceLabelFromUserAgent(UA_CHROME_WIN)).toBe('Chrome on Windows')
    expect(deviceLabelFromUserAgent(UA_SAFARI_IOS)).toBe('Safari on iOS')
    expect(deviceLabelFromUserAgent(UA_FIREFOX_ANDROID)).toBe('Firefox on Android')
    expect(deviceLabelFromUserAgent('')).toBe('Unknown device')
    expect(deviceLabelFromUserAgent(undefined)).toBe('Unknown device')
  })

  it('sign-in stamps lastLoginAt, registers the session, list marks current', async () => {
    const before = Date.now()
    const res1 = await signin(S.counter.email)
    expect(res1.status).toBe(200)
    S.counterToken1 = tokenOf(res1)
    expect(S.counterToken1.length).toBeGreaterThan(10)

    const stamped = await User.findById(S.counter._id).select('lastLoginAt').lean() as any
    expect(stamped.lastLoginAt).toBeTruthy()
    expect(new Date(stamped.lastLoginAt).getTime()).toBeGreaterThanOrEqual(before - 1000)

    // Age the stamp, sign in from a second device: stamp moves.
    const oldStamp = new Date(Date.now() - 7 * 86400000)
    await User.updateOne({ _id: S.counter._id }, { $set: { lastLoginAt: oldStamp } })
    const res2 = await signin(S.counter.email, UA_SAFARI_IOS)
    expect(res2.status).toBe(200)
    S.counterToken2 = tokenOf(res2)
    const restamped = await User.findById(S.counter._id).select('lastLoginAt').lean() as any
    expect(new Date(restamped.lastLoginAt).getTime()).toBeGreaterThan(oldStamp.getTime())

    const list = await listSessions(S.counterToken2, S.counter._id.toString())
    expect(list.status).toBe(200)
    expect(list.body.lastLoginAt).toBeTruthy()
    expect(list.body.sessions).toHaveLength(2)
    const labels = list.body.sessions.map((s: any) => s.deviceLabel).sort()
    expect(labels).toEqual(['Chrome on Windows', 'Safari on iOS'])
    const current = list.body.sessions.filter((s: any) => s.current)
    expect(current).toHaveLength(1)
    expect(current[0].deviceLabel).toBe('Safari on iOS')
    for (const session of list.body.sessions) {
      expect(session.sid).toBeTruthy()
      expect(session.createdAt).toBeTruthy()
      expect(session.lastSeenAt).toBeTruthy()
      expect(session.ip).toBeTruthy()
      // Stay-connected semantics unchanged: registry expiry ~30 days.
      const ttlDays = (new Date(session.expireAt).getTime() - Date.now()) / 86400000
      expect(ttlDays).toBeGreaterThan(29)
      expect(ttlDays).toBeLessThanOrEqual(30.01)
    }
    S.counterSid1 = list.body.sessions.find((s: any) => !s.current).sid
  })

  it('revoke-one kills only that device; revoked token refused next request', async () => {
    const res = await appRequest(app)
      .post(`/api/sessions/${S.counter._id.toString()}/revoke`)
      .set(auth(S.counterToken2))
      .send({ sid: S.counterSid1 })
    expect(res.status).toBe(200)
    expect(res.body.revoked).toBe(1)

    const refused = await listSessions(S.counterToken1, S.counter._id.toString())
    expect(refused.status).toBe(401)
    const stillOk = await listSessions(S.counterToken2, S.counter._id.toString())
    expect(stillOk.status).toBe(200)
    expect(stillOk.body.sessions).toHaveLength(1)

    // Unknown sid is a clean 404, not a silent success.
    const missing = await appRequest(app)
      .post(`/api/sessions/${S.counter._id.toString()}/revoke`)
      .set(auth(S.counterToken2))
      .send({ sid: 'no-such-session' })
    expect(missing.status).toBe(404)
  })

  it('revoke-others keeps the presented session, kills the rest', async () => {
    const res3 = await signin(S.counter.email, UA_FIREFOX_ANDROID)
    S.counterToken3 = tokenOf(res3)
    expect((await listSessions(S.counterToken2, S.counter._id.toString())).body.sessions).toHaveLength(2)

    const res = await appRequest(app)
      .post(`/api/sessions/${S.counter._id.toString()}/revoke-others`)
      .set(auth(S.counterToken2))
      .send({})
    expect(res.status).toBe(200)
    expect(res.body.revoked).toBe(1)
    expect((await listSessions(S.counterToken3, S.counter._id.toString())).status).toBe(401)
    const mine = await listSessions(S.counterToken2, S.counter._id.toString())
    expect(mine.status).toBe(200)
    expect(mine.body.sessions).toHaveLength(1)
    expect(mine.body.sessions[0].current).toBe(true)
  })

  it('staff below Manager cannot list or revoke anyone else', async () => {
    const managerToken = tokenOf(await signin(S.manager.email))
    S.managerToken = managerToken
    expect((await listSessions(S.counterToken2, S.manager._id.toString())).status).toBe(403)
    const revoke = await appRequest(app)
      .post(`/api/sessions/${S.manager._id.toString()}/revoke-others`)
      .set(auth(S.counterToken2))
      .send({})
    expect(revoke.status).toBe(403)
    // The manager session was untouched by the refused revoke.
    expect((await listSessions(managerToken, S.manager._id.toString())).status).toBe(200)
  })

  it('Manager can list and revoke own-agency staff sessions', async () => {
    const list = await listSessions(S.managerToken, S.counter._id.toString())
    expect(list.status).toBe(200)
    expect(list.body.sessions.length).toBeGreaterThanOrEqual(1)
    expect(list.body.sessions.every((s: any) => s.current === false)).toBe(true)

    const sid = list.body.sessions[0].sid
    const res = await appRequest(app)
      .post(`/api/sessions/${S.counter._id.toString()}/revoke`)
      .set(auth(S.managerToken))
      .send({ sid })
    expect(res.status).toBe(200)
    expect((await listSessions(S.counterToken2, S.counter._id.toString())).status).toBe(401)
  })

  it('Owner can revoke staff; cross-agency and owner targets are refused', async () => {
    const counterToken = tokenOf(await signin(S.counter.email))
    const ownerToken = tokenOf(await signin(S.owner.email))
    S.ownerToken = ownerToken

    const list = await listSessions(ownerToken, S.counter._id.toString())
    expect(list.status).toBe(200)
    expect(list.body.sessions.length).toBeGreaterThanOrEqual(1)

    const res = await appRequest(app)
      .post(`/api/sessions/${S.counter._id.toString()}/revoke-others`)
      .set(auth(ownerToken))
      .send({})
    expect(res.status).toBe(200)
    expect(res.body.revoked).toBeGreaterThanOrEqual(1)
    expect((await listSessions(counterToken, S.counter._id.toString())).status).toBe(401)

    // Cross-agency staff and the Owner account itself are out of
    // Manager/Owner reach (only self or platform Admin).
    expect((await listSessions(ownerToken, S.otherStaff._id.toString())).status).toBe(403)
    expect((await listSessions(S.managerToken, S.otherStaff._id.toString())).status).toBe(403)
    expect((await listSessions(S.managerToken, S.owner._id.toString())).status).toBe(403)
  })

  it('sign-out drops the registry row and the token is refused', async () => {
    const token = tokenOf(await signin(S.counter.email))
    const ownerList = await listSessions(S.ownerToken, S.counter._id.toString())
    expect(ownerList.body.sessions).toHaveLength(1)

    const out = await appRequest(app).post('/api/sign-out').set(auth(token)).send({})
    expect(out.status).toBe(200)
    expect((await listSessions(token, S.counter._id.toString())).status).toBe(401)
    const after = await listSessions(S.ownerToken, S.counter._id.toString())
    expect(after.body.sessions).toHaveLength(0)
    // Last-login stamp survives sign-out (dormant-account signal).
    expect(after.body.lastLoginAt).toBeTruthy()
  })

  it('non-stay-connected sessions keep the short JWT lifetime', async () => {
    const token = tokenOf(await signin(S.counter.email, UA_CHROME_WIN, false))
    const list = await listSessions(token, S.counter._id.toString())
    expect(list.status).toBe(200)
    expect(list.body.sessions).toHaveLength(1)
    const ttlSeconds = (new Date(list.body.sessions[0].expireAt).getTime() - Date.now()) / 1000
    expect(ttlSeconds).toBeGreaterThan(0)
    expect(ttlSeconds).toBeLessThanOrEqual(env.JWT_EXPIRE_AT + 60)
  })
})
