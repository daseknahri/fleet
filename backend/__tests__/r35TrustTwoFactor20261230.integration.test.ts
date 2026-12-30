import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  hashRecoveryCode,
  isDormant,
  totpCode,
  totpCodeForCounter,
  totpCounterFor,
  verifyTotp,
} from '../src/utils/twoFactor'
import User from '../src/models/User'
import UserSession from '../src/models/UserSession'
import RevokedSession from '../src/models/RevokedSession'
import AgencyMembership from '../src/models/AgencyMembership'
import Notification from '../src/models/Notification'

/**
 * R35 lane 1 (gap-hunt #1 + #11) - optional TOTP two-factor
 * (enrol/verify/challenge/recovery/disable, wrong-code throttle,
 * non-enrolled sign-in unchanged) and dormant/new-device signals.
 * Disposable in-memory Mongo, real HTTP sign-ins (mobile token
 * shape), mail/Stripe/PayPal/Redis mocked (r34 pattern).
 */
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async (mail: unknown) => {
    const store = globalThis as unknown as { __r35Mail?: unknown[] }
    store.__r35Mail = store.__r35Mail ?? []
    store.__r35Mail.push(mail)
    return {}
  }),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_r35' })) },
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

const auth = (token: string) => ({ [env.X_ACCESS_TOKEN]: token })
const signin = (email: string, userAgent = UA_CHROME_WIN, extra: Record<string, unknown> = {}) => appRequest(app)
  .post('/api/sign-in/admin')
  .set('User-Agent', userAgent)
  .send({ email, password: PASSWORD, stayConnected: true, mobile: true, ...extra })
const tokenOf = (res: any): string => res.body?.accessToken || ''
const mailSent = (): any[] => (
  (globalThis as unknown as { __r35Mail?: any[] }).__r35Mail ?? []
)
const wrongCodeFor = (secret: string): string => {
  const counter = totpCounterFor()
  const valid = new Set([-1, 0, 1].map((offset) => totpCodeForCounter(secret, counter + offset)))
  return ['000000', '111111', '222222', '333333'].find((code) => !valid.has(code)) as string
}

const makeUser = async (label: string, type: bookcarsTypes.UserType) => User.create({
  email: `r35-${label}-${suffix}@test.bookcars.ma`,
  fullName: `R35 ${label}`,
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
  await mongoose.connect(mongo.getUri('r35_trust_test'))
  app = (await import('../src/app')).default
  await User.ensureIndexes()
  await UserSession.ensureIndexes()
  await RevokedSession.ensureIndexes()
  await AgencyMembership.ensureIndexes()
  await Notification.ensureIndexes()

  S.owner = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  S.manager = await makeStaff('manager', S.owner._id, bookcarsTypes.AgencyRole.Manager)
  S.dormantStaff = await makeStaff('dormant', S.owner._id, bookcarsTypes.AgencyRole.CounterAgent)
  S.freshStaff = await makeStaff('fresh', S.owner._id, bookcarsTypes.AgencyRole.CounterAgent)
  S.customer = await makeUser('customer', bookcarsTypes.UserType.User)
  S.deviceOwner = await makeUser('device-owner', bookcarsTypes.UserType.Supplier)
  S.lockOwner = await makeUser('lock-owner', bookcarsTypes.UserType.Supplier)
})

afterAll(async () => {
  await mongoose.disconnect().catch(() => undefined)
  await mongo?.stop().catch(() => undefined)
})

describe('R35 two-factor primitives (gap-hunt #1)', () => {
  it('TOTP matches the RFC 6238 vector and refuses replays', () => {
    // Secret is base32('12345678901234567890'); at t=59s the
    // RFC 6238 8-digit code is 94287082, so 6-digit is 287082.
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    expect(totpCode(secret, new Date(59000))).toBe('287082')
    const counter = totpCounterFor(new Date(59000))
    expect(verifyTotp(secret, '287082', { at: new Date(59000) })).toBe(counter)
    expect(verifyTotp(secret, '287082', {
      at: new Date(59000),
      lastUsedCounter: counter,
    })).toBeNull()
    expect(verifyTotp(secret, '000000', { at: new Date(59000) })).toBeNull()
  })

  it('secret envelope encrypts at rest and round-trips', () => {
    const secret = generateTotpSecret()
    const envelope = encryptTotpSecret(secret)
    expect(envelope.startsWith('v1.')).toBe(true)
    expect(envelope).not.toContain(secret)
    expect(decryptTotpSecret(envelope)).toBe(secret)
    expect(() => decryptTotpSecret(`${envelope}x`)).toThrow()
  })

  it('dormant is >90 days from last sign-in, creation fallback', () => {
    const now = new Date('2026-12-30T00:00:00Z')
    expect(isDormant(new Date('2026-10-01T00:00:00Z'), undefined, now)).toBe(false)
    expect(isDormant(new Date('2026-09-30T00:00:00Z'), undefined, now)).toBe(true)
    expect(isDormant(null, new Date('2026-08-01T00:00:00Z'), now)).toBe(true)
    expect(isDormant(null, null, now)).toBe(false)
  })
})

describe('R35 optional TOTP enrolment + challenge (gap-hunt #1)', () => {
  it('non-enrolled sign-in is unchanged', async () => {
    const res = await signin(S.owner.email)
    expect(res.status).toBe(200)
    expect(res.body.twoFactorRequired).toBeUndefined()
    S.ownerToken = tokenOf(res)
    expect(S.ownerToken.length).toBeGreaterThan(10)

    const status = await appRequest(app)
      .get('/api/two-factor/status').set(auth(S.ownerToken))
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ eligible: true, enabled: false })
  })

  it('customers cannot enrol', async () => {
    const token = await authHelper.encryptJWT(
      { id: S.customer._id.toString(), sid: 'r35-customer', tv: 0 },
      true,
    )
    const status = await appRequest(app)
      .get('/api/two-factor/status').set(auth(token))
    expect(status.status).toBe(403)
  })

  it('setup needs the password; enable verifies the code and revokes sessions', async () => {
    const badPassword = await appRequest(app)
      .post('/api/two-factor/setup').set(auth(S.ownerToken))
      .send({ password: 'WrongPass123' })
    expect(badPassword.status).toBe(403)

    const setup = await appRequest(app)
      .post('/api/two-factor/setup').set(auth(S.ownerToken))
      .send({ password: PASSWORD })
    expect(setup.status).toBe(200)
    expect(setup.body.otpauthUri).toContain('otpauth://totp/')
    expect(setup.body.otpauthUri).toContain('secret=')
    expect(setup.body.qrCodeDataUrl).toContain('data:image/png')
    S.ownerSecret = setup.body.secret
    expect(S.ownerSecret.length).toBeGreaterThanOrEqual(26)

    // Pending secret is encrypted at rest, never plaintext.
    const stored = await User.findById(S.owner._id)
      .select('+twoFactorPendingSecretEncrypted').lean() as any
    expect(stored.twoFactorPendingSecretEncrypted).not.toContain(S.ownerSecret)
    expect(decryptTotpSecret(stored.twoFactorPendingSecretEncrypted)).toBe(S.ownerSecret)

    const badCode = await appRequest(app)
      .post('/api/two-factor/enable').set(auth(S.ownerToken))
      .send({ code: wrongCodeFor(S.ownerSecret) })
    expect(badCode.status).toBe(403)

    const enable = await appRequest(app)
      .post('/api/two-factor/enable').set(auth(S.ownerToken))
      .send({ code: totpCode(S.ownerSecret) })
    expect(enable.status).toBe(200)
    expect(enable.body.enabled).toBe(true)
    expect(enable.body.recoveryCodes).toHaveLength(10)
    S.recoveryCodes = enable.body.recoveryCodes

    // Recovery codes hashed at rest; secret envelope only.
    const enrolled = await User.findById(S.owner._id)
      .select('+twoFactorSecretEncrypted +twoFactorRecoveryCodeHashes').lean() as any
    expect(enrolled.twoFactorEnabled).toBe(true)
    expect(enrolled.twoFactorSecretEncrypted).not.toContain(S.ownerSecret)
    for (const code of S.recoveryCodes) {
      expect(enrolled.twoFactorRecoveryCodeHashes).toContain(hashRecoveryCode(code))
      expect(enrolled.twoFactorRecoveryCodeHashes).not.toContain(code)
    }

    // Every session revoked on enable, including this device.
    const refused = await appRequest(app)
      .get('/api/two-factor/status').set(auth(S.ownerToken))
    expect(refused.status).toBe(401)
  })

  it('enrolled sign-in is challenged; challenge token is not a session', async () => {
    const res = await signin(S.owner.email)
    expect(res.status).toBe(200)
    expect(res.body.twoFactorRequired).toBe(true)
    expect(res.body.accessToken).toBeUndefined()
    expect(res.body.challengeToken).toBeTruthy()
    S.challengeToken = res.body.challengeToken

    const asSession = await appRequest(app)
      .get('/api/two-factor/status').set(auth(S.challengeToken))
    expect(asSession.status).toBe(401)

    const wrong = await appRequest(app)
      .post('/api/two-factor/challenge')
      .send({ challengeToken: S.challengeToken, code: wrongCodeFor(S.ownerSecret), mobile: true })
    expect(wrong.status).toBe(403)
    expect(wrong.body.accessToken).toBeUndefined()
  })

  it('correct TOTP completes the challenge; same code cannot replay', async () => {
    // Enable consumed the current counter; the next counter is
    // inside the +/-1 window and proves the challenge path.
    const nextCode = totpCodeForCounter(S.ownerSecret, totpCounterFor() + 1)
    const res = await appRequest(app)
      .post('/api/two-factor/challenge')
      .send({ challengeToken: S.challengeToken, code: nextCode, mobile: true })
    expect(res.status).toBe(200)
    S.ownerToken = tokenOf(res)
    expect(S.ownerToken.length).toBeGreaterThan(10)

    const replaySignin = await signin(S.owner.email)
    const replay = await appRequest(app)
      .post('/api/two-factor/challenge')
      .send({
        challengeToken: replaySignin.body.challengeToken,
        code: nextCode,
        mobile: true,
      })
    expect(replay.status).toBe(403)
  })

  it('recovery code works once, inline sign-in code works', async () => {
    const [first, second] = S.recoveryCodes
    const res = await signin(S.owner.email, UA_CHROME_WIN, { twoFactorCode: first })
    expect(res.status).toBe(200)
    expect(tokenOf(res).length).toBeGreaterThan(10)

    const reuse = await signin(S.owner.email, UA_CHROME_WIN, { twoFactorCode: first })
    expect(reuse.status).toBe(403)

    const status = await appRequest(app)
      .get('/api/two-factor/status').set(auth(tokenOf(res)))
    expect(status.body.recoveryCodesRemaining).toBe(9)
    expect(second).toBeTruthy()
  })

  it('disable needs password + TOTP and revokes sessions', async () => {
    const challenged = await signin(S.owner.email, UA_CHROME_WIN, {
      twoFactorCode: S.recoveryCodes[1],
    })
    const token = tokenOf(challenged)
    expect(token.length).toBeGreaterThan(10)

    const badPassword = await appRequest(app)
      .post('/api/two-factor/disable').set(auth(token))
      .send({ password: 'WrongPass123', code: totpCode(S.ownerSecret) })
    expect(badPassword.status).toBe(403)

    const recoveryOnly = await appRequest(app)
      .post('/api/two-factor/disable').set(auth(token))
      .send({ password: PASSWORD, code: S.recoveryCodes[2] })
    expect(recoveryOnly.status).toBe(403)

    // Simulate the next TOTP window (the enrol/challenge codes
    // above consumed current/next counters inside this test run).
    await User.updateOne(
      { _id: S.owner._id },
      { $set: { twoFactorLastUsedCounter: totpCounterFor() - 1 } },
    )
    const disable = await appRequest(app)
      .post('/api/two-factor/disable').set(auth(token))
      .send({ password: PASSWORD, code: totpCode(S.ownerSecret) })
    expect(disable.status).toBe(200)
    expect(disable.body.enabled).toBe(false)

    const refused = await appRequest(app)
      .get('/api/two-factor/status').set(auth(token))
    expect(refused.status).toBe(401)

    const stored = await User.findById(S.owner._id)
      .select('+twoFactorSecretEncrypted +twoFactorRecoveryCodeHashes').lean() as any
    expect(stored.twoFactorEnabled).toBe(false)
    expect(stored.twoFactorSecretEncrypted).toBeUndefined()
    expect(stored.twoFactorRecoveryCodeHashes).toEqual([])

    // Back to password-only sign-in (reversible, no lockout).
    const plain = await signin(S.owner.email)
    expect(plain.status).toBe(200)
    expect(tokenOf(plain).length).toBeGreaterThan(10)
    S.ownerToken = tokenOf(plain)
  })

  it('wrong codes rate-limit the second factor per account', async () => {
    const secret = generateTotpSecret()
    await User.updateOne({ _id: S.lockOwner._id }, {
      $set: {
        twoFactorEnabled: true,
        twoFactorSecretEncrypted: encryptTotpSecret(secret),
        twoFactorRecoveryCodeHashes: [],
        twoFactorFailedAttempts: 0,
      },
      $unset: { twoFactorLockedUntil: '', twoFactorLastUsedCounter: '' },
    })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const challenged = await signin(S.lockOwner.email)
      expect(challenged.body.twoFactorRequired).toBe(true)
      const wrong = await appRequest(app)
        .post('/api/two-factor/challenge')
        .send({
          challengeToken: challenged.body.challengeToken,
          code: wrongCodeFor(secret),
          mobile: true,
        })
      expect(wrong.status).toBe(403)
    }
    const challenged = await signin(S.lockOwner.email)
    const locked = await appRequest(app)
      .post('/api/two-factor/challenge')
      .send({
        challengeToken: challenged.body.challengeToken,
        code: totpCode(secret),
        mobile: true,
      })
    expect(locked.status).toBe(429)
  })
})

describe('R35 dormant + new-device (gap-hunt #11)', () => {
  it('Team list flags dormant staff only', async () => {
    await User.updateOne(
      { _id: S.dormantStaff._id },
      { $set: { lastLoginAt: new Date(Date.now() - 100 * 86400000) } },
    )
    await User.updateOne(
      { _id: S.freshStaff._id },
      { $set: { lastLoginAt: new Date() } },
    )
    const res = await appRequest(app)
      .get(`/api/agency-memberships/${S.owner._id.toString()}`)
      .set(auth(S.ownerToken))
    expect(res.status).toBe(200)
    const byEmail = new Map<string, any>(res.body.map((row: any) => [row.user?.email, row]))
    expect(byEmail.get(S.dormantStaff.email)?.dormant).toBe(true)
    expect(byEmail.get(S.dormantStaff.email)?.lastLoginAt).toBeTruthy()
    expect(byEmail.get(S.freshStaff.email)?.dormant).toBe(false)
  })

  it('new device notifies once per label, known device stays silent', async () => {
    const mailBefore = mailSent().length

    // First-ever sign-in seeds silently; same label again silent.
    expect((await signin(S.deviceOwner.email, UA_CHROME_WIN)).status).toBe(200)
    expect((await signin(S.deviceOwner.email, UA_CHROME_WIN)).status).toBe(200)
    expect(await Notification.countDocuments({ user: S.deviceOwner._id })).toBe(0)

    // New label: one in-app notice + one email.
    expect((await signin(S.deviceOwner.email, UA_SAFARI_IOS)).status).toBe(200)
    const notices = await Notification.find({ user: S.deviceOwner._id }).lean() as any[]
    expect(notices).toHaveLength(1)
    expect(notices[0].message).toContain('Safari on iOS')
    const newMail = mailSent().slice(mailBefore)
    expect(newMail).toHaveLength(1)
    expect(newMail[0].to).toBe(S.deviceOwner.email)

    // Same new label again: no second notice.
    expect((await signin(S.deviceOwner.email, UA_SAFARI_IOS)).status).toBe(200)
    expect(await Notification.countDocuments({ user: S.deviceOwner._id })).toBe(1)
    expect(mailSent().slice(mailBefore)).toHaveLength(1)
  })
})
