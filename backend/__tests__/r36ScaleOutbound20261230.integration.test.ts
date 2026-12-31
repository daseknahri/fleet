import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import {
  createKeyRateLimiter,
  generateApiKey,
  generateWebhookSecret,
  isPrivateIp,
  signWebhookPayload,
  validateWebhookUrl,
  verifyApiKeyHash,
  verifyWebhookSignature,
  webhookBackoffMs,
  MAX_WEBHOOK_ATTEMPTS,
} from '../src/utils/outboundApi'
import {
  attemptWebhookDelivery,
  emitWebhookEvent,
  invalidateWebhookEndpointCache,
  runWebhookRetryTick,
} from '../src/utils/webhookDispatch'
import {
  buildHeartbeatPayload,
  buildSupportBundle,
  fleetRegistryConfig,
  redactLogLine,
  sendHeartbeat,
} from '../src/utils/fleetRegistry'
import User from '../src/models/User'
import AgencyMembership from '../src/models/AgencyMembership'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import ApiKey from '../src/models/ApiKey'
import WebhookEndpoint from '../src/models/WebhookEndpoint'
import WebhookDelivery from '../src/models/WebhookDelivery'

/**
 * R36 lane 3 (gap-hunt #7 + #8) - outbound API keys + signed
 * webhooks with retry/SSRF guard, and the DARK fleet registry
 * heartbeat + support bundle redaction. Disposable in-memory
 * Mongo, mail/Stripe/PayPal/Redis mocked (r35 pattern). Webhook
 * delivery uses an injected fetch - no real network except the
 * DNS check on example.com in the endpoint-create path.
 */
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async () => ({})),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_r36' })) },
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
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
const S: Record<string, any> = {}

const auth = (token: string) => ({ [env.X_ACCESS_TOKEN]: token })
const tokenFor = async (user: any, sid: string) => authHelper.encryptJWT(
  { id: user._id.toString(), sid, tv: 0 },
  true,
)

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => User.create({
  email: `r36-${label}-${suffix}@test.bookcars.ma`,
  fullName: `R36 ${label}`,
  language: 'en',
  type,
  active: true,
  verified: true,
  blacklisted: false,
  password: 'Secret123',
  ...extra,
} as any)

const makeCar = async (label: string, supplierId: any) => Car.create({
  name: `R36 ${label} car`,
  supplier: supplierId,
  minimumAge: 21,
  locations: [new mongoose.Types.ObjectId()],
  dailyPrice: 500,
  deposit: 1000,
  available: true,
  type: bookcarsTypes.CarType.Diesel,
  gearbox: bookcarsTypes.GearboxType.Automatic,
  aircon: true,
  seats: 5,
  doors: 4,
  fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
  mileage: -1,
  cancellation: 0,
  amendments: 0,
  theftProtection: 0,
  collisionDamageWaiver: 0,
  fullInsurance: 0,
  additionalDriver: 0,
  range: bookcarsTypes.CarRange.Midi,
  multimedia: [],
  rating: 5,
  blockOnPay: true,
} as any)

const waitFor = async (check: () => Promise<boolean>, timeoutMs = 5000): Promise<boolean> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) {
      return true
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100)
    })
  }
  return check()
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120000 } })
  await mongoose.connect(mongo.getUri('r36_scale_test'))
  app = (await import('../src/app')).default
  await Promise.all([
    User.ensureIndexes(),
    AgencyMembership.ensureIndexes(),
    ApiKey.ensureIndexes(),
    WebhookEndpoint.ensureIndexes(),
    WebhookDelivery.ensureIndexes(),
  ])

  S.owner = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  S.otherOwner = await makeUser('other-owner', bookcarsTypes.UserType.Supplier)
  S.admin = await makeUser('admin', bookcarsTypes.UserType.Admin)
  S.manager = await makeUser('manager', bookcarsTypes.UserType.Staff)
  await AgencyMembership.create({
    supplier: S.owner._id,
    user: S.manager._id,
    role: bookcarsTypes.AgencyRole.Manager,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any)
  S.client = await makeUser('client', bookcarsTypes.UserType.User, {
    supplier: S.owner._id,
    phone: '+212600000001',
  })
  S.car = await makeCar('owner', S.owner._id)
  S.otherCar = await makeCar('other', S.otherOwner._id)
  S.ownerToken = await tokenFor(S.owner, 'r36-owner')
  S.managerToken = await tokenFor(S.manager, 'r36-manager')
  S.adminToken = await tokenFor(S.admin, 'r36-admin')
  // Explicit hook timeout: cold transform + memory-mongo start on
  // a loaded laptop outran the 300s default (observed 2026-12-30).
}, 900000)

afterAll(async () => {
  await mongoose.disconnect().catch(() => undefined)
  await mongo?.stop().catch(() => undefined)
})

describe('R36 outbound primitives (gap-hunt #7)', () => {
  it('api key is hashed at rest shape and verifies constant-time', () => {
    const generated = generateApiKey()
    expect(generated.key.startsWith(`ga_live_${generated.prefix}_`)).toBe(true)
    expect(generated.keyHash).not.toContain(generated.key)
    expect(verifyApiKeyHash(generated.key, generated.keyHash)).toBe(true)
    expect(verifyApiKeyHash(`${generated.key}x`, generated.keyHash)).toBe(false)
  })

  it('webhook signature verifies with the plaintext secret and rejects tampering/stale', () => {
    const { secret, secretHash } = generateWebhookSecret()
    const body = JSON.stringify({ type: 'booking.created' })
    const nowSec = Math.floor(Date.now() / 1000)
    const header = signWebhookPayload(secretHash, body, nowSec)
    expect(verifyWebhookSignature(secret, body, header, 300, nowSec)).toBe(true)
    expect(verifyWebhookSignature(secret, `${body} `, header, 300, nowSec)).toBe(false)
    expect(verifyWebhookSignature(secret, body, header, 300, nowSec + 3600)).toBe(false)
    expect(verifyWebhookSignature('whsec_wrong', body, header, 300, nowSec)).toBe(false)
  })

  it('backoff schedule is bounded and attempts cap at 6', () => {
    expect(MAX_WEBHOOK_ATTEMPTS).toBe(6)
    expect(webhookBackoffMs(1)).toBe(60_000)
    expect(webhookBackoffMs(2)).toBe(300_000)
    expect(webhookBackoffMs(99)).toBe(21_600_000)
  })

  it('per-key rate limiter allows up to the limit then refuses', () => {
    let now = 1_000_000
    const limiter = createKeyRateLimiter(3, 60_000, () => now)
    expect(limiter.check('k1').allowed).toBe(true)
    expect(limiter.check('k1').allowed).toBe(true)
    expect(limiter.check('k1').remaining).toBe(0)
    expect(limiter.check('k1').allowed).toBe(false)
    expect(limiter.check('k2').allowed).toBe(true)
    now += 60_001
    expect(limiter.check('k1').allowed).toBe(true)
  })

  it('SSRF guard refuses private/reserved IPs and non-https/local names', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.3.4', '192.168.1.1', '169.254.169.254', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '224.0.0.1']) {
      expect(isPrivateIp(ip)).toBe(true)
    }
    expect(isPrivateIp('93.184.216.34')).toBe(false)
    expect(isPrivateIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false)

    const publicResolver = async () => ['93.184.216.34']
    const privateResolver = async () => ['10.1.2.3']
    const mixedResolver = async () => ['93.184.216.34', '192.168.0.9']
    expect((await validateWebhookUrl('https://hooks.example.com/ga', publicResolver)).ok).toBe(true)
    expect((await validateWebhookUrl('https://hooks.example.com/ga', privateResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('https://hooks.example.com/ga', mixedResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('http://hooks.example.com/ga', publicResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('https://127.0.0.1/ga', publicResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('https://localhost/ga', publicResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('https://service.internal/ga', publicResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('https://user:pass@hooks.example.com/ga', publicResolver)).ok).toBe(false)
    expect((await validateWebhookUrl('not a url', publicResolver)).ok).toBe(false)
  })
})

describe('R36 API keys: owner-only, scoped, revocable (gap-hunt #7)', () => {
  it('manager and admin cannot create keys; owner can, shown once', async () => {
    for (const token of [S.managerToken, S.adminToken]) {
      const refused = await appRequest(app)
        .post('/api/integrations/api-keys').set(auth(token))
        .send({ name: 'crm', scopes: ['cars:read'] })
      expect(refused.status).toBe(403)
    }

    const badScope = await appRequest(app)
      .post('/api/integrations/api-keys').set(auth(S.ownerToken))
      .send({ name: 'crm', scopes: ['cars:write'] })
    expect(badScope.status).toBe(400)

    const created = await appRequest(app)
      .post('/api/integrations/api-keys').set(auth(S.ownerToken))
      .send({ name: 'accounting', scopes: ['cars:read', 'bookings:read'] })
    expect(created.status).toBe(201)
    expect(created.body.key).toMatch(/^ga_live_/)
    S.apiKey = created.body.key
    S.apiKeyId = created.body.id

    const list = await appRequest(app)
      .get('/api/integrations/api-keys').set(auth(S.ownerToken))
    expect(list.status).toBe(200)
    expect(JSON.stringify(list.body)).not.toContain(S.apiKey)
    expect(list.body[0]).toMatchObject({ name: 'accounting', scopes: ['cars:read', 'bookings:read'] })

    const stored = await ApiKey.findById(S.apiKeyId).select('+keyHash').lean()
    expect(stored?.keyHash).toBeTruthy()
    expect(JSON.stringify(stored)).not.toContain(S.apiKey)
  })

  it('key reads only its agency and only its scopes; masking allowlist holds', async () => {
    const cars = await appRequest(app)
      .get('/api/v1/cars').set('Authorization', `Bearer ${S.apiKey}`)
    expect(cars.status).toBe(200)
    expect(cars.headers['ratelimit-limit']).toBe('120')
    expect(cars.body.total).toBe(1)
    expect(cars.body.data[0].id).toBe(S.car._id.toString())
    expect(cars.body.data[0].dailyPrice).toBe(500)
    for (const leaked of ['purchasePrice', 'financing', 'insurancePolicyNumber', 'licensePlate', 'supplier']) {
      expect(cars.body.data[0]).not.toHaveProperty(leaked)
    }

    const clients = await appRequest(app)
      .get('/api/v1/clients').set('Authorization', `Bearer ${S.apiKey}`)
    expect(clients.status).toBe(403)

    const noKey = await appRequest(app).get('/api/v1/cars')
    expect(noKey.status).toBe(401)
    const wrongKey = await appRequest(app)
      .get('/api/v1/cars').set('Authorization', `Bearer ${S.apiKey}x`)
    expect(wrongKey.status).toBe(401)

    const keyRow = await ApiKey.findById(S.apiKeyId).lean()
    expect(await waitFor(async () => {
      const fresh = await ApiKey.findById(S.apiKeyId).lean()
      return !!fresh?.lastUsedAt
    })).toBe(true)
    expect(keyRow?.supplier.toString()).toBe(S.owner._id.toString())
  })

  it('revoked key answers 401; other agency cannot revoke it first', async () => {
    const otherToken = await tokenFor(S.otherOwner, 'r36-other')
    const foreign = await appRequest(app)
      .post(`/api/integrations/api-keys/${S.apiKeyId}/revoke`).set(auth(otherToken))
    expect(foreign.status).toBe(404)

    const revoked = await appRequest(app)
      .post(`/api/integrations/api-keys/${S.apiKeyId}/revoke`).set(auth(S.ownerToken))
    expect(revoked.status).toBe(200)
    expect(revoked.body.revokedAt).toBeTruthy()

    const after = await appRequest(app)
      .get('/api/v1/cars').set('Authorization', `Bearer ${S.apiKey}`)
    expect(after.status).toBe(401)
  })
})

describe('R36 webhooks: CRUD, SSRF, sign/retry/dead-letter (gap-hunt #7)', () => {
  it('owner creates endpoint (secret once); private URL refused; manager refused', async () => {
    const managerRefused = await appRequest(app)
      .post('/api/integrations/webhook-endpoints').set(auth(S.managerToken))
      .send({ url: 'https://example.com/hook', events: ['booking.created'] })
    expect(managerRefused.status).toBe(403)

    for (const url of ['https://127.0.0.1/hook', 'https://10.0.0.5/hook', 'http://example.com/hook', 'https://localhost/hook']) {
      const refused = await appRequest(app)
        .post('/api/integrations/webhook-endpoints').set(auth(S.ownerToken))
        .send({ url, events: ['booking.created'] })
      expect(refused.status).toBe(400)
    }

    const created = await appRequest(app)
      .post('/api/integrations/webhook-endpoints').set(auth(S.ownerToken))
      .send({
        url: 'https://example.com/ga-hook',
        events: ['booking.created', 'booking.confirmed', 'booking.cancelled', 'payment.recorded'],
      })
    expect(created.status).toBe(201)
    expect(created.body.secret).toMatch(/^whsec_/)
    S.webhookSecret = created.body.secret
    S.endpointId = created.body.id

    const list = await appRequest(app)
      .get('/api/integrations/webhook-endpoints').set(auth(S.ownerToken))
    expect(JSON.stringify(list.body)).not.toContain(S.webhookSecret)
    invalidateWebhookEndpointCache()
  })

  it('booking lifecycle + payment emit signed deliveries; retry then deliver', async () => {
    const booking = await new Booking({
      supplier: S.owner._id,
      car: S.car._id,
      driver: S.client._id,
      pickupLocation: new mongoose.Types.ObjectId(),
      dropOffLocation: new mongoose.Types.ObjectId(),
      from: new Date(Date.now() + 2 * 86400000),
      to: new Date(Date.now() + 4 * 86400000),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      price: 1000,
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
    } as any).save()
    S.booking = booking

    // Immediate attempt goes to example.com for real in emit;
    // whatever it answered, a delivery row must exist. Force a
    // deterministic state for the retry assertions below.
    expect(await waitFor(async () => (
      await WebhookDelivery.countDocuments({ event: 'booking.created' }) >= 1
    ))).toBe(true)
    const createdDelivery = await WebhookDelivery.findOne({ event: 'booking.created' }).lean()
    expect((createdDelivery?.payload as any)?.data?.id).toBe(booking._id.toString())
    expect(JSON.stringify(createdDelivery?.payload)).not.toContain(S.client.email)
    expect(JSON.stringify(createdDelivery?.payload)).not.toContain('rib')

    await WebhookDelivery.updateOne(
      { _id: createdDelivery!._id },
      { status: 'pending', attempts: 0, nextAttemptAt: new Date() },
    )

    const seen: Array<{ url: string, headers: Record<string, string>, body: string }> = []
    let failuresLeft = 2
    const flakyFetch = async (url: string, init: any) => {
      seen.push({ url, headers: init.headers, body: init.body })
      if (failuresLeft > 0) {
        failuresLeft -= 1
        return { status: 500 }
      }
      return { status: 200 }
    }

    const first = await attemptWebhookDelivery(createdDelivery!._id.toString(), flakyFetch)
    expect(first).toMatchObject({ status: 'pending', attempts: 1, statusCode: 500 })
    let row = await WebhookDelivery.findById(createdDelivery!._id).lean()
    expect(row?.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now())

    // Signature on the wire verifies with the shown-once secret.
    const signature = seen[0].headers['x-ga-signature']
    expect(verifyWebhookSignature(S.webhookSecret, seen[0].body, signature)).toBe(true)
    expect(seen[0].headers['x-ga-event']).toBe('booking.created')

    await WebhookDelivery.updateOne(
      { _id: createdDelivery!._id },
      { nextAttemptAt: new Date(Date.now() - 1000) },
    )
    await runWebhookRetryTick(new Date(), flakyFetch)
    row = await WebhookDelivery.findById(createdDelivery!._id).lean()
    expect(row).toMatchObject({ status: 'pending', attempts: 2 })

    await WebhookDelivery.updateOne(
      { _id: createdDelivery!._id },
      { nextAttemptAt: new Date(Date.now() - 1000) },
    )
    await runWebhookRetryTick(new Date(), flakyFetch)
    row = await WebhookDelivery.findById(createdDelivery!._id).lean()
    expect(row).toMatchObject({ status: 'delivered', attempts: 3, lastStatusCode: 200 })
    expect(row?.deliveredAt).toBeTruthy()
  })

  it('confirm + cancel + posted payment each emit; pending claim does not', async () => {
    const booking = await Booking.findById(S.booking._id)
    booking!.lifecycle = bookcarsTypes.ContractLifecycle.Confirmed
    await booking!.save()
    expect(await waitFor(async () => (
      await WebhookDelivery.countDocuments({ event: 'booking.confirmed' }) >= 1
    ))).toBe(true)

    await RentalPayment.create({
      supplier: S.owner._id,
      booking: S.booking._id,
      date: new Date(),
      amount: 500,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any)
    expect(await waitFor(async () => (
      await WebhookDelivery.countDocuments({ event: 'payment.recorded' }) >= 1
    ))).toBe(true)
    const paymentDelivery = await WebhookDelivery.findOne({ event: 'payment.recorded' }).lean()
    expect((paymentDelivery?.payload as any)?.data).toMatchObject({ amount: 500, currency: 'MAD' })
    expect(JSON.stringify(paymentDelivery?.payload)).not.toContain('providerReference')

    const before = await WebhookDelivery.countDocuments({ event: 'payment.recorded' })
    await RentalPayment.create({
      supplier: S.owner._id,
      booking: S.booking._id,
      date: new Date(),
      amount: 100,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.WhatsApp,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
    } as any)
    await new Promise((resolve) => {
      setTimeout(resolve, 400)
    })
    expect(await WebhookDelivery.countDocuments({ event: 'payment.recorded' })).toBe(before)

    const toCancel = await Booking.findById(S.booking._id)
    toCancel!.status = bookcarsTypes.BookingStatus.Cancelled
    toCancel!.lifecycle = bookcarsTypes.ContractLifecycle.Cancelled
    await toCancel!.save()
    expect(await waitFor(async () => (
      await WebhookDelivery.countDocuments({ event: 'booking.cancelled' }) >= 1
    ))).toBe(true)

    const log = await appRequest(app)
      .get('/api/integrations/webhook-deliveries').set(auth(S.ownerToken))
    expect(log.status).toBe(200)
    expect(log.body.length).toBeGreaterThanOrEqual(4)
    expect(JSON.stringify(log.body)).not.toContain(S.webhookSecret)
  })

  it('delivery dead-letters after max attempts and SSRF re-check refuses at delivery', async () => {
    const created = await emitWebhookEvent(
      S.owner._id.toString(),
      'booking.created',
      { id: 'dead-letter-probe' },
      { deferDelivery: true },
    )
    expect(created).toBe(1)
    const delivery = await WebhookDelivery.findOne({ 'payload.data.id': 'dead-letter-probe' }).lean()
    const alwaysFail = async () => ({ status: 503 })
    let result = await attemptWebhookDelivery(delivery!._id.toString(), alwaysFail)
    for (let attempt = 2; attempt <= MAX_WEBHOOK_ATTEMPTS; attempt += 1) {
      result = await attemptWebhookDelivery(delivery!._id.toString(), alwaysFail)
    }
    expect(result).toMatchObject({ status: 'failed', attempts: MAX_WEBHOOK_ATTEMPTS })
    const row = await WebhookDelivery.findById(delivery!._id).lean()
    expect(row?.status).toBe('failed')
    expect(row?.nextAttemptAt).toBeUndefined()

    // Endpoint URL moved to a private address after creation:
    // delivery must refuse before connecting.
    await WebhookEndpoint.updateOne({ _id: S.endpointId }, { url: 'https://127.0.0.1/hook' })
    const ssrfCreated = await emitWebhookEvent(
      S.owner._id.toString(),
      'booking.created',
      { id: 'ssrf-probe' },
      { deferDelivery: true },
    )
    expect(ssrfCreated).toBe(1)
    const ssrfDelivery = await WebhookDelivery.findOne({ 'payload.data.id': 'ssrf-probe' }).lean()
    let fetchCalled = false
    const spyFetch = async () => {
      fetchCalled = true
      return { status: 200 }
    }
    const ssrfResult = await attemptWebhookDelivery(ssrfDelivery!._id.toString(), spyFetch)
    expect(fetchCalled).toBe(false)
    expect(ssrfResult.error).toContain('ssrf-guard')
    await WebhookEndpoint.updateOne({ _id: S.endpointId }, { url: 'https://example.com/ga-hook' })
  })

  it('endpoint update/delete are owner-scoped', async () => {
    const otherToken = await tokenFor(S.otherOwner, 'r36-other-2')
    const foreign = await appRequest(app)
      .patch(`/api/integrations/webhook-endpoints/${S.endpointId}`).set(auth(otherToken))
      .send({ active: false })
    expect(foreign.status).toBe(404)

    const badUrl = await appRequest(app)
      .patch(`/api/integrations/webhook-endpoints/${S.endpointId}`).set(auth(S.ownerToken))
      .send({ url: 'https://192.168.1.10/hook' })
    expect(badUrl.status).toBe(400)

    const deactivated = await appRequest(app)
      .patch(`/api/integrations/webhook-endpoints/${S.endpointId}`).set(auth(S.ownerToken))
      .send({ active: false })
    expect(deactivated.status).toBe(200)
    expect(deactivated.body.active).toBe(false)
    invalidateWebhookEndpointCache()

    const deleted = await appRequest(app)
      .delete(`/api/integrations/webhook-endpoints/${S.endpointId}`).set(auth(S.ownerToken))
    expect(deleted.status).toBe(200)
    invalidateWebhookEndpointCache()
  })
})

describe('R36 fleet registry dark + support bundle (gap-hunt #8)', () => {
  it('heartbeat is off by default and sends nothing', async () => {
    const config = fleetRegistryConfig({})
    expect(config.enabled).toBe(false)
    let fetchCalled = false
    const spyFetch = async () => {
      fetchCalled = true
      return { status: 200 }
    }
    const result = await sendHeartbeat(config, spyFetch)
    expect(result).toEqual({ sent: false, reason: 'disabled' })
    expect(fetchCalled).toBe(false)

    const enabledNoUrl = fleetRegistryConfig({ BC_FLEET_REGISTRY_ENABLED: 'true' })
    expect(await sendHeartbeat(enabledNoUrl, spyFetch)).toEqual({ sent: false, reason: 'no-url' })
    expect(fetchCalled).toBe(false)
  })

  it('heartbeat payload is an allowlist: counts and states, no PII', async () => {
    const payload = buildHeartbeatPayload({
      copySlug: 'copy-test',
      version: '1.2.3',
      commit: 'abc123',
      generatedAt: new Date('2026-12-30T00:00:00Z'),
      dbState: 'connected',
      health: [{ key: 'backup', state: 'ok', ok: true }],
      backupState: 'ok',
      backupAgeHours: 4.5,
      migrationIds: ['0001-ps-w1-2026-12-04'],
      counts: { cars: 3, bookings: 10, users: 7 },
    })
    expect(Object.keys(payload).sort()).toEqual([
      'backup', 'commit', 'copySlug', 'counts', 'dbState',
      'generatedAt', 'health', 'migrations', 'version',
    ])
    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain('@')
    expect(serialized).not.toContain('password')

    let sentBody = ''
    const captureFetch = async (_url: string, init: any) => {
      sentBody = init.body
      return { status: 200 }
    }
    const config = fleetRegistryConfig({
      BC_FLEET_REGISTRY_ENABLED: 'true',
      BC_FLEET_REGISTRY_URL: 'https://registry.example.com/heartbeat',
      BC_COPY_SLUG: 'copy-test',
    })
    const result = await sendHeartbeat(config, captureFetch, payload)
    expect(result).toEqual({ sent: true, status: 200 })
    expect(JSON.parse(sentBody)).toEqual(payload)
  })

  it('support bundle carries config names only and redacts log secrets', () => {
    const bundle = buildSupportBundle({
      generatedAt: new Date('2026-12-30T00:00:00Z'),
      version: '1.2.3',
      commit: 'abc123',
      configNames: ['BC_JWT_SECRET', 'BC_SMTP_HOST'],
      isConfigSet: (name) => name === 'BC_JWT_SECRET',
      logLines: [
        'boot ok BC_JWT_SECRET=super-secret-value',
        'Authorization: Bearer abc.def.ghi',
        'db mongodb://user:pass@127.0.0.1:27017/bookcars connected',
        'key ga_live_abcd1234_secretpart seen',
        'normal line stays',
      ],
    })
    expect(bundle.config).toEqual([
      { name: 'BC_JWT_SECRET', set: true },
      { name: 'BC_SMTP_HOST', set: false },
    ])
    const serialized = JSON.stringify(bundle)
    for (const leaked of ['super-secret-value', 'abc.def.ghi', 'user:pass', 'secretpart']) {
      expect(serialized).not.toContain(leaked)
    }
    expect(bundle.logTail).toContain('normal line stays')
    expect(redactLogLine('whsec_abcdef123456')).toBe('whsec_[redacted]')
  })
})
