import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as helper from '../src/utils/helper'
import { resolveStoredFilePath, unlinkStoredFile } from '../src/utils/storedFile'
import { scrubSentryEvent } from '../src/monitoring/instrument'
import User from '../src/models/User'
import AgencyMembership from '../src/models/AgencyMembership'
import Booking from '../src/models/Booking'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Country from '../src/models/Country'
import Quote from '../src/models/Quote'
import Token from '../src/models/Token'
import AdminAccessLog from '../src/models/AdminAccessLog'
import { issueAccountToken, consumeAccountToken, peekAccountToken } from '../src/utils/accountToken'

const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({ sendMail: mailSendMock }))

let app: any
const rand = () => Math.random().toString(36).slice(2)
const oid = () => new mongoose.Types.ObjectId()
const cleanup: Array<() => Promise<unknown>> = []
const track = <T extends { _id: mongoose.Types.ObjectId }>(model: any, doc: T): T => {
  cleanup.push(() => model.deleteOne({ _id: doc._id }))
  return doc
}

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const password = await authHelper.hashPassword('Secret123')
  const user = await User.create({
    email: `r15auth-${label}-${rand()}@test.bookcars.ma`,
    fullName: `R15 ${label}`, language: 'en', type,
    active: true, verified: true, blacklisted: false, password, ...extra,
  } as any)
  return track(User, user)
}
const tokenFor = async (user: any) => authHelper.encryptJWT({ id: user._id.toString(), tv: user.tokenVersion ?? 0 })

const makeAgency = async (label: string) => {
  const supplier = await makeUser(`supplier-${label}`, bookcarsTypes.UserType.Supplier, {
    payLater: true, supplierCarLimit: 7, priceChangeRate: 5,
  })
  const staff = await makeUser(`staff-${label}`, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: staff._id,
    role: bookcarsTypes.AgencyRole.Manager,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any)
  track(AgencyMembership, membership)
  const client = await makeUser(`client-${label}`, bookcarsTypes.UserType.User, {
    supplier: supplier._id, phone: '+212600000001',
  })
  const value = track(LocationValue, await LocationValue.create({ language: 'en', value: `R15 Loc ${label} ${rand()}` }))
  const countryValue = track(LocationValue, await LocationValue.create({ language: 'en', value: `R15 Country ${label} ${rand()}` }))
  const country = track(Country, await Country.create({ values: [countryValue._id], supplier: supplier._id } as any))
  const location = track(Location, await Location.create({
    country: country._id, values: [value._id], supplier: supplier._id, parkingSpots: [],
  } as any))
  const car = track(Car, await Car.create({
    name: `R15 car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 4.5, ratingCount: 9, trips: 12,
    licensePlate: `R15-${label}-${rand()}`.slice(0, 30),
  } as any))
  return { supplier, staff, client, location, country, car }
}

const future = (days: number) => new Date(Date.now() + days * 86400000)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
})
afterAll(async () => {
  for (const fn of cleanup.reverse()) {
    await fn().catch(() => undefined)
  }
  await databaseHelper.close()
})
afterEach(() => {
  mailSendMock.mockClear()
  mailSendMock.mockResolvedValue({})
})

describe('R15 logger/Sentry redaction + stored-file containment + boot guard', () => {
  it('redacts emails, token URLs, provider keys and token-like segments, keeps ids/references', () => {
    const objectId = '507f1f77bcf86cd799439011'
    const out = helper.redactText(
      'mail john.doe@example.com /api/confirm-email/john.doe@example.com/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 ' +
      `sk_live_1234567890abcdefghij Bearer abcdefghijklmnopqrstuvwxyz0123456789 booking ${objectId} ref GA-261211-0042`,
    )
    expect(out).not.toContain('john.doe@example.com')
    expect(out).not.toContain('AbCdEfGhIjKlMnOpQrStUvWxYz0123456789')
    expect(out).not.toContain('sk_live_')
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
    expect(out).toContain(objectId)
    expect(out).toContain('GA-261211-0042')
    const structured = helper.redactForLog({
      fullName: 'Jane Doe', cinNumber: 'AB123', notes: 'call me', pricing: 3,
      nested: { email: 'a@b.ma', keep: 'x' },
    }) as any
    expect(structured.fullName).toBe('[REDACTED]')
    expect(structured.cinNumber).toBe('[REDACTED]')
    expect(structured.notes).toBe('[REDACTED]')
    expect(structured.pricing).toBe(3)
    expect(structured.nested.email).toBe('[REDACTED]')
    expect(structured.nested.keep).toBe('x')
  })

  it('scrubs Sentry event exception/message/breadcrumbs/extras/request/user', () => {
    const event: any = scrubSentryEvent({
      exception: { values: [{ value: 'duplicate john@example.com token AbCdEfGhIjKlMnOpQrStUvWxYz0123456789' }] },
      message: 'failed for jane@example.com',
      breadcrumbs: [{ message: 'GET /api/check-token/frontend/1/jane@example.com/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', data: { email: 'jane@example.com' } }],
      extra: { fullName: 'Jane', keep: 1 },
      request: { url: 'https://x/api/confirm-email/jane@example.com/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', headers: { cookie: 'a=b' }, cookies: { a: 'b' } },
      user: { email: 'jane@example.com', ip_address: '1.2.3.4', id: '42' },
    })
    const text = JSON.stringify(event)
    expect(text).not.toContain('john@example.com')
    expect(text).not.toContain('jane@example.com')
    expect(text).not.toContain('AbCdEfGhIjKlMnOpQrStUvWxYz0123456789')
    expect(event.request.headers).toBeUndefined()
    expect(event.user.id).toBe('42')
    expect(event.extra.keep).toBe(1)
  })

  it('stored-file helper rejects traversal/absolute/URL/nested and unlinks only inside', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'r15-cdn-'))
    const outside = path.join(path.dirname(dir), `r15-sentinel-${rand()}.txt`)
    await fs.writeFile(outside, 'keep')
    await fs.writeFile(path.join(dir, 'avatar.png'), 'img')
    expect(resolveStoredFilePath(dir, '../secret.txt')).toBeNull()
    expect(resolveStoredFilePath(dir, '..\\secret.txt')).toBeNull()
    expect(resolveStoredFilePath(dir, '/etc/passwd')).toBeNull()
    expect(resolveStoredFilePath(dir, 'https://example.com/a.png')).toBeNull()
    expect(resolveStoredFilePath(dir, 'sub/a.png')).toBeNull()
    expect(resolveStoredFilePath(dir, 'avatar.png')).toBe(path.join(dir, 'avatar.png'))
    expect(await unlinkStoredFile(dir, `../${path.basename(outside)}`)).toBe(false)
    expect(await fs.readFile(outside, 'utf8')).toBe('keep')
    expect(await unlinkStoredFile(dir, 'avatar.png')).toBe(true)
    await fs.rm(dir, { recursive: true, force: true })
    await fs.rm(outside, { force: true })
  })

  it('boot guard rejects baked/shared/short secrets, accepts real-shaped distinct ones', () => {
    const baked = 'x'.repeat(22)
    const errors = env.validateProductionSecrets({
      BC_COOKIE_SECRET: baked, BC_JWT_SECRET: baked, BC_SMTP_PASS: baked,
      BC_STRIPE_SECRET_KEY: baked, BC_PAYPAL_CLIENT_ID: baked,
      BC_PAYPAL_CLIENT_SECRET: baked, BC_RECAPTCHA_SECRET: baked,
    })
    expect(errors.join(' ')).toMatch(/share the same value/)
    expect(errors.join(' ')).toMatch(/BC_STRIPE_SECRET_KEY/)
    expect(errors.join(' ')).not.toContain(baked)
    const ok = env.validateProductionSecrets({
      BC_COOKIE_SECRET: 'c'.repeat(40), BC_JWT_SECRET: 'j'.repeat(40),
      BC_SMTP_PASS: 'smtp-real-pass', BC_STRIPE_SECRET_KEY: 'sk_live_1234567890abcdefghij',
      BC_STRIPE_WEBHOOK_SECRET: 'whsec_1234567890abcdefghij',
      BC_PAYPAL_CLIENT_ID: 'A'.repeat(80), BC_PAYPAL_CLIENT_SECRET: 'E'.repeat(80),
      BC_RECAPTCHA_SECRET: '6L'.repeat(20),
    })
    expect(ok).toEqual([])
    expect(env.validateProductionSecrets({ BC_PAYPAL_CLIENT_ID: 'PAYPAL_CLIENT_ID' }).join(' '))
      .toMatch(/placeholder/)
  })
})

describe('R15 supplier update scoping (P1-1/P2-6)', () => {
  it('staff cannot update another agency or blacklist anyone; platform fields stay', async () => {
    const a = await makeAgency('sup-a')
    const b = await makeAgency('sup-b')
    const staffToken = await tokenFor(a.staff)
    const foreign = await appRequest(app).put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, staffToken)
      .send({ _id: b.supplier._id.toString(), fullName: 'Hijacked', blacklisted: true, supplierCarLimit: 999 })
    expect(foreign.status).toBe(403)
    const bAfter = await User.findById(b.supplier._id).lean()
    expect(bAfter?.fullName).not.toBe('Hijacked')
    expect(bAfter?.blacklisted).toBe(false)

    // Manager lacks ManageAgencyProfile at the route; the supplier
    // itself exercises the controller platform-field guard.
    const own = await appRequest(app).put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.supplier))
      .send({
        _id: a.supplier._id.toString(), fullName: 'Agency A Renamed',
        blacklisted: true, supplierCarLimit: 999, priceChangeRate: 99, payLater: true,
      })
    expect(own.status).toBe(200)
    const aAfter = await User.findById(a.supplier._id).lean()
    expect(aAfter?.fullName).toBe('Agency A Renamed')
    expect(aAfter?.blacklisted).toBe(false)
    expect(aAfter?.supplierCarLimit).toBe(7)
    expect(aAfter?.priceChangeRate).toBe(5)

    // target must be a supplier: admin aiming at a client gets no write
    const admin = await makeUser('admin-sup', bookcarsTypes.UserType.Admin)
    const wrongTarget = await appRequest(app).put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, await tokenFor(admin))
      .send({ _id: a.client._id.toString(), fullName: 'Nope', blacklisted: true })
    expect([204, 403, 404]).toContain(wrongTarget.status)
    expect((await User.findById(a.client._id).lean())?.blacklisted).toBe(false)
  })
})

describe('R15 mass assignment allowlists', () => {
  it('signup drops supplier/verified/documents/customerId/_id and lowercases email', async () => {
    const a = await makeAgency('signup')
    const forgedId = oid()
    const email = `R15Auth-Signup-${rand()}@Test.Bookcars.MA`
    const res = await appRequest(app).post('/api/sign-up').send({
      _id: forgedId.toString(), email, password: 'Secret123', fullName: 'New Client',
      phone: '+212600000002', language: 'en', supplier: a.supplier._id.toString(),
      verified: true, blacklisted: true, type: 'admin', customerId: 'cus_forged',
      tokenVersion: 99, clientDocuments: [{ kind: 'cin', file: '../../etc/passwd', status: 'verified' }],
      consentGiven: true, cinNumber: 'FORGED1', rib: '123', expireAt: new Date().toISOString(),
      avatar: '../../etc/passwd',
    })
    // avatar traversal is rejected before save
    expect(res.status).toBe(400)
    expect(await User.findOne({ email: email.toLowerCase() })).toBeNull()

    const ok = await appRequest(app).post('/api/sign-up').send({
      _id: forgedId.toString(), email, password: 'Secret123', fullName: 'New Client',
      phone: '+212600000002', language: 'en', supplier: a.supplier._id.toString(),
      verified: true, type: 'admin', customerId: 'cus_forged', tokenVersion: 99,
      clientDocuments: [{ kind: 'cin', file: 'x.pdf', status: 'verified' }],
      consentGiven: true, cinNumber: 'FORGED1',
    })
    expect(ok.status).toBe(200)
    const user = await User.findOne({ email: email.toLowerCase() }).lean()
    expect(user).toBeTruthy()
    cleanup.push(() => User.deleteOne({ _id: user!._id }))
    expect(user!._id.toString()).not.toBe(forgedId.toString())
    expect(user!.type).toBe(bookcarsTypes.UserType.User)
    expect(user!.verified).toBe(false)
    expect(user!.supplier).toBeFalsy()
    expect(user!.customerId).toBeFalsy()
    expect(user!.tokenVersion ?? 0).toBe(0)
    expect(user!.clientDocuments || []).toHaveLength(0)
    expect(user!.cinNumber).toBeFalsy()
    // confirm token is hashed + purpose-bound
    const tokens = await Token.find({ user: user!._id }).lean()
    expect(tokens).toHaveLength(1)
    expect(tokens[0].purpose).toBe('confirm-email')
    expect(tokens[0].token).toMatch(/^[a-f0-9]{64}$/)
    cleanup.push(() => Token.deleteMany({ user: user!._id }))
  })

  it('agency user-create drops forged verification/documents; password create is active', async () => {
    const a = await makeAgency('ucreate')
    const email = `r15auth-ucreate-${rand()}@test.bookcars.ma`
    const res = await appRequest(app).post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.staff))
      .send({
        email, fullName: 'Created Client', phone: '+212600000003', language: 'en',
        type: 'user', password: 'Secret123', supplier: oid().toString(),
        verified: true, customerId: 'cus_forged', tokenVersion: 42,
        clientDocuments: [{ kind: 'cin', file: 'x.pdf', status: 'verified' }],
        expireAt: new Date().toISOString(), isSocial: true,
      })
    // supplier mismatch is refused by existing scope check, or created in own agency
    if (res.status === 200) {
      const user = await User.findOne({ email }).lean()
      expect(user!.supplier?.toString()).toBe(a.supplier._id.toString())
      expect(user!.verified).toBe(false)
      expect(user!.customerId).toBeFalsy()
      cleanup.push(() => User.deleteOne({ _id: user!._id }))
    } else {
      expect(res.status).toBe(403)
      const ok = await appRequest(app).post('/api/create-user')
        .set(env.X_ACCESS_TOKEN, await tokenFor(a.staff))
        .send({
          email, fullName: 'Created Client', phone: '+212600000003', language: 'en',
          type: 'user', password: 'Secret123', verified: true, customerId: 'cus_forged',
          tokenVersion: 42, clientDocuments: [{ kind: 'cin', file: 'x.pdf', status: 'verified' }],
        })
      expect(ok.status).toBe(200)
      const user = await User.findOne({ email }).lean()
      cleanup.push(() => User.deleteOne({ _id: user!._id }))
      expect(user!.supplier?.toString()).toBe(a.supplier._id.toString())
      expect(user!.verified).toBe(false)
      expect(user!.active).toBe(true)
      expect(user!.customerId).toBeFalsy()
      expect(user!.tokenVersion ?? 0).toBe(0)
      expect(user!.clientDocuments || []).toHaveLength(0)
    }
  })

  it('booking create drops lifecycle/reference/signature/trash/dispute; foreign driver refused', async () => {
    const a = await makeAgency('booking')
    const b = await makeAgency('booking-b')
    const staffToken = await tokenFor(a.staff)
    const payload = (driverId: string) => ({
      booking: {
        _id: oid().toString(), supplier: a.supplier._id.toString(), car: a.car._id.toString(),
        driver: driverId, pickupLocation: a.location._id.toString(),
        dropOffLocation: a.location._id.toString(),
        from: future(3).toISOString(), to: future(5).toISOString(),
        status: 'pending', price: 600, reference: 'GA-FORGED',
        lifecycle: 'completed', onlineSignature: { file: 'x.pdf', signedAt: new Date().toISOString() },
        cancellationRecord: { reason: 'forged' }, depositSettlement: { amount: 1 },
        closeWithBalance: true, signingNonce: 'forged', deletedAt: new Date().toISOString(),
        payBalancePaymentIntentId: 'pi_forged', disputeStatus: 'open',
        sessionId: 'cs_forged', paymentIntentId: 'pi_forged2',
      },
    })
    const foreign = await appRequest(app).post('/api/create-booking')
      .set(env.X_ACCESS_TOKEN, staffToken).send(payload(b.client._id.toString()))
    expect(foreign.status).toBe(400)

    const res = await appRequest(app).post('/api/create-booking')
      .set(env.X_ACCESS_TOKEN, staffToken).send(payload(a.client._id.toString()))
    expect(res.status).toBe(200)
    const booking = await Booking.findById(res.body._id).select('+signingNonce').lean() as any
    cleanup.push(() => Booking.deleteOne({ _id: booking._id }))
    expect(booking.reference).not.toBe('GA-FORGED')
    expect(booking.lifecycle).not.toBe('completed')
    expect(booking.onlineSignature?.file).toBeFalsy()
    expect(booking.cancellationRecord?.reason).toBeFalsy()
    expect(booking.deletedAt).toBeFalsy()
    expect(booking.payBalancePaymentIntentId).toBeFalsy()
    expect(booking.disputeStatus).toBeFalsy()
    expect(booking.sessionId).toBeFalsy()
    expect(booking.paymentIntentId).toBeFalsy()
    expect(booking.signingNonce).not.toBe('forged')
  })

  it('car update cannot forge rating; car create allowlist is covered by update path', async () => {
    const a = await makeAgency('car')
    const res = await appRequest(app).put('/api/update-car')
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.staff))
      .send({
        _id: a.car._id.toString(), supplier: a.supplier._id.toString(),
        name: a.car.name, licensePlate: a.car.licensePlate, minimumAge: 21,
        locations: [a.location._id.toString()], dailyPrice: 300, deposit: 1500,
        available: true, type: 'diesel', gearbox: 'automatic', aircon: true,
        seats: 5, doors: 4, fuelPolicy: 'freeTank', mileage: -1,
        cancellation: 0, amendments: 0, theftProtection: 0, collisionDamageWaiver: 0,
        fullInsurance: 0, additionalDriver: 0, range: 'midi', multimedia: [],
        rating: 5, ratingCount: 9999, trips: 9999, deletedAt: new Date().toISOString(),
      })
    expect(res.status).toBe(200)
    const car = await Car.findById(a.car._id).lean() as any
    expect(car.rating).toBe(4.5)
    expect(car.ratingCount).toBe(9)
    expect(car.trips).toBe(12)
    expect(car.deletedAt).toBeFalsy()
  })
})

describe('R15 token lifecycle + account state', () => {
  it('purpose-bound, hashed, single-use; resend revokes priors and does not deactivate', async () => {
    const user = await makeUser('token', bookcarsTypes.UserType.User, { verified: false })
    const confirmRaw = await issueAccountToken(user._id, 'confirm-email')
    expect(await peekAccountToken(user._id, confirmRaw, ['activate', 'password-reset'])).toBeNull()
    expect(await consumeAccountToken(user._id, confirmRaw, ['confirm-email'])).toBeTruthy()
    expect(await consumeAccountToken(user._id, confirmRaw, ['confirm-email'])).toBeNull()

    // legacy plaintext purpose-less row accepted once
    const legacy = await Token.create({ user: user._id, token: 'legacy-plain-token-value' } as any)
    track(Token, legacy)
    expect(await consumeAccountToken(user._id, 'legacy-plain-token-value', ['activate'])).toBeTruthy()
    expect(await consumeAccountToken(user._id, 'legacy-plain-token-value', ['activate'])).toBeNull()

    const first = await issueAccountToken(user._id, 'password-reset')
    const resend = await appRequest(app).post(`/api/resend/frontend/${encodeURIComponent(user.email as string)}/true`)
    expect(resend.status).toBe(200)
    expect((await User.findById(user._id).lean())?.active).toBe(true)
    expect(await peekAccountToken(user._id, first, ['password-reset'])).toBeNull()
    const rows = await Token.find({ user: user._id }).lean()
    expect(rows).toHaveLength(1)
    expect(rows[0].purpose).toBe('password-reset')
    cleanup.push(() => Token.deleteMany({ user: user._id }))

    // activate with too-short password does not burn token; then single-use
    const raw = await issueAccountToken(user._id, 'password-reset')
    const short = await appRequest(app).post('/api/activate')
      .send({ userId: user._id.toString(), token: raw, password: '123' })
    expect(short.status).toBe(400)
    const ok = await appRequest(app).post('/api/activate')
      .send({ userId: user._id.toString(), token: raw, password: 'NewSecret123' })
    expect(ok.status).toBe(200)
    const replay = await appRequest(app).post('/api/activate')
      .send({ userId: user._id.toString(), token: raw, password: 'OtherSecret123' })
    expect(replay.status).toBe(204)
  })

  it('blacklisted/deactivated cannot sign in; legacy active:false can; staff active:false cannot; verifyToken rejects mustChange', async () => {
    const blacklisted = await makeUser('blacklisted', bookcarsTypes.UserType.User, { blacklisted: true })
    const res1 = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: (blacklisted.email as string).toUpperCase(), password: 'Secret123' })
    expect(res1.status).toBe(204)
    // Legacy row: active defaults false and no deactivation stamp —
    // the customer must not be locked out (gate repair decision).
    const legacy = await makeUser('legacy-inactive', bookcarsTypes.UserType.User, { active: false })
    const resLegacy = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: legacy.email, password: 'Secret123' })
    expect(resLegacy.status).toBe(200)
    const resLegacyToken = await appRequest(app).get(`/api/user/${legacy._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(legacy))
    expect(resLegacyToken.status).toBe(200)
    // Explicitly deactivated customer: sign-in and live JWT refused.
    const deactivated = await makeUser('deactivated', bookcarsTypes.UserType.User, {
      active: false, deactivatedAt: new Date(),
    })
    const res2 = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: deactivated.email, password: 'Secret123' })
    expect(res2.status).toBe(204)
    const resDeactivatedToken = await appRequest(app).get(`/api/user/${deactivated._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(deactivated))
    expect(resDeactivatedToken.status).toBe(401)
    // Staff keep the pre-existing active:false wall.
    const inactiveStaff = await makeUser('inactive-staff', bookcarsTypes.UserType.Staff, { active: false })
    const resStaff = await appRequest(app).post('/api/sign-in/admin')
      .send({ email: inactiveStaff.email, password: 'Secret123' })
    expect(resStaff.status).toBe(204)
    const flagged = await makeUser('flagged', bookcarsTypes.UserType.User, { mustChangePassword: true })
    const res3 = await appRequest(app).get(`/api/user/${flagged._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(flagged))
    expect(res3.status).toBe(401)
  })
  it('admin active toggle stamps/clears deactivatedAt; membership suspend/reactivate does the same for staff', async () => {
    const admin = await makeUser('toggle-admin', bookcarsTypes.UserType.Admin)
    const client = await makeUser('toggle-client', bookcarsTypes.UserType.User, { active: false })
    const off = await appRequest(app).post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, await tokenFor(admin))
      .send({ _id: client._id.toString(), fullName: client.fullName, active: false })
    expect(off.status).toBe(200)
    const offRow = await User.findById(client._id).lean() as any
    expect(offRow.active).toBe(false)
    expect(offRow.deactivatedAt).toBeTruthy()
    const refused = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: client.email, password: 'Secret123' })
    expect(refused.status).toBe(204)
    const on = await appRequest(app).post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, await tokenFor(admin))
      .send({ _id: client._id.toString(), fullName: client.fullName, active: true })
    expect(on.status).toBe(200)
    const onRow = await User.findById(client._id).lean() as any
    expect(onRow.active).toBe(true)
    expect(onRow.deactivatedAt).toBeFalsy()
    const allowed = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: client.email, password: 'Secret123' })
    expect(allowed.status).toBe(200)

    const a = await makeAgency('toggle')
    const membership = await AgencyMembership.findOne({ supplier: a.supplier._id, user: a.staff._id }).lean() as any
    const suspend = await appRequest(app)
      .put(`/api/agency-memberships/${a.supplier._id}/${membership._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.supplier))
      .send({ status: bookcarsTypes.AgencyMembershipStatus.Suspended })
    expect(suspend.status).toBe(200)
    expect((await User.findById(a.staff._id).lean() as any).deactivatedAt).toBeTruthy()
    const reactivate = await appRequest(app)
      .put(`/api/agency-memberships/${a.supplier._id}/${membership._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.supplier))
      .send({ status: bookcarsTypes.AgencyMembershipStatus.Active })
    expect(reactivate.status).toBe(200)
    const staffRow = await User.findById(a.staff._id).lean() as any
    expect(staffRow.deactivatedAt).toBeFalsy()
    expect(staffRow.active).toBe(true)
  })
})

describe('R15 checkout driver proof + guest capability', () => {
  it('anonymous driver-id checkout refused; supplier email cannot attach', async () => {
    const a = await makeAgency('checkout')
    const base = {
      paymentMode: 'payLater', paymentGateway: 'stripe', currency: 'MAD',
      booking: {
        car: a.car._id.toString(), driver: a.client._id.toString(),
        pickupLocation: a.location._id.toString(), dropOffLocation: a.location._id.toString(),
        from: future(3).toISOString(), to: future(5).toISOString(),
      },
    }
    const anon = await appRequest(app).post('/api/checkout').send(base)
    expect(anon.status).toBe(403)
    expect(String(anon.text)).toMatch(/CHECKOUT_DRIVER_PROOF_REQUIRED/)

    const supplierEmail = await appRequest(app).post('/api/checkout').send({
      ...base,
      driver: { email: a.supplier.email, fullName: a.supplier.fullName, phone: '+212600000009', birthDate: '1990-01-01', language: 'en' },
      booking: { ...base.booking, driver: undefined },
    })
    expect(supplierEmail.status).toBe(409)
  })

  it('guest lookup mints expiring token, masks PII, keeps receipt fields', async () => {
    const a = await makeAgency('guest')
    const booking = track(Booking, await Booking.create({
      supplier: a.supplier._id, car: a.car._id, driver: a.client._id,
      pickupLocation: a.location._id, dropOffLocation: a.location._id,
      from: future(3), to: future(5), status: bookcarsTypes.BookingStatus.Pending,
      price: 600, reference: `GA-R15-${rand()}`.slice(0, 24), sessionId: 'cs_real_session_secret',
      paymentIntentId: 'pi_secret', customerId: 'cus_secret',
    } as any))
    const lookup = await appRequest(app).post('/api/guest-booking-lookup')
      .send({ reference: booking.reference, email: a.client.email })
    expect(lookup.status).toBe(200)
    expect(lookup.body.sessionId).not.toBe('cs_real_session_secret')
    expect(lookup.body.guestToken).toBe(lookup.body.sessionId)
    expect(lookup.body.guestAccessExpiresAt).toBeTruthy()

    const read = await appRequest(app)
      .get(`/api/booking/${booking._id}/en?sessionId=${encodeURIComponent(lookup.body.guestToken)}`)
    expect(read.status).toBe(200)
    expect(read.body.reference).toBe(booking.reference)
    expect(read.body.status).toBe(bookcarsTypes.BookingStatus.Pending)
    expect(read.body.price).toBe(600)
    expect(read.body.car).toBeTruthy()
    expect(read.body.sessionId).toBeUndefined()
    expect(read.body.paymentIntentId).toBeUndefined()
    expect(read.body.customerId).toBeUndefined()
    expect(read.body.driver.email).not.toBe(a.client.email)
    expect(read.body.driver.phone).not.toBe(a.client.phone)
    expect(read.body.driverEmail).not.toBe(a.client.email)

    // expired token refused
    await Booking.updateOne({ _id: booking._id }, { $set: { guestAccessExpiresAt: new Date(Date.now() - 1000) } })
    const expired = await appRequest(app)
      .get(`/api/booking/${booking._id}/en?sessionId=${encodeURIComponent(lookup.body.guestToken)}`)
    expect(expired.status).toBe(403)
  })
})

describe('R15 admin selector + shared location', () => {
  it('quote list honours admin selector; single read audit-logs', async () => {
    const a = await makeAgency('quote-a')
    const b = await makeAgency('quote-b')
    const admin = await makeUser('admin-quote', bookcarsTypes.UserType.Admin)
    const adminToken = await tokenFor(admin)
    const qa = track(Quote, await Quote.create({
      supplier: a.supplier._id, number: `DV-R15-${rand()}`, status: 'draft',
      currency: 'MAD', subtotal: 100, taxAmount: 0, total: 100,
    } as any))
    const qb = track(Quote, await Quote.create({
      supplier: b.supplier._id, number: `DV-R15-${rand()}`, status: 'draft',
      currency: 'MAD', subtotal: 200, taxAmount: 0, total: 200,
    } as any))
    const list = await appRequest(app).get(`/api/quotes?supplier=${a.supplier._id}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(list.status).toBe(200)
    const ids = list.body.rows.map((q: any) => q._id)
    expect(ids).toContain(qa._id.toString())
    expect(ids).not.toContain(qb._id.toString())

    const before = await AdminAccessLog.countDocuments({ actor: admin._id, agency: a.supplier._id })
    const one = await appRequest(app).get(`/api/quotes/${qa._id}`).set(env.X_ACCESS_TOKEN, adminToken)
    expect(one.status).toBe(200)
    const after = await AdminAccessLog.countDocuments({ actor: admin._id, agency: a.supplier._id })
    expect(after).toBeGreaterThan(before)
    cleanup.push(() => AdminAccessLog.deleteMany({ actor: admin._id }))
  })

  it('agency cannot update shared location; foreign parent rejected', async () => {
    const a = await makeAgency('loc-a')
    const b = await makeAgency('loc-b')
    const sharedValue = track(LocationValue, await LocationValue.create({ language: 'en', value: `Shared ${rand()}` }))
    const shared = track(Location, await Location.create({
      country: a.country._id, values: [sharedValue._id], supplier: null, parkingSpots: [],
    } as any))
    const res = await appRequest(app).put(`/api/update-location/${shared._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.staff))
      .send({
        country: a.country._id.toString(), names: [{ language: 'en', name: 'Hijacked shared' }],
        parkingSpots: [],
      })
    expect(res.status).toBe(403)

    const foreignParent = await appRequest(app).put(`/api/update-location/${a.location._id}`)
      .set(env.X_ACCESS_TOKEN, await tokenFor(a.staff))
      .send({
        country: a.country._id.toString(), names: [{ language: 'en', name: 'Loc A' }],
        parkingSpots: [], parentLocation: b.location._id.toString(),
      })
    expect(foreignParent.status).toBe(400)
  })

  it('health reports db/redis/indexes fields', async () => {
    const res = await appRequest(app).get('/health')
    expect([200, 503]).toContain(res.status)
    expect(res.body.db).toBeDefined()
    expect(res.body.redis).toBeDefined()
    expect(res.body.indexes).toBeDefined()
    expect(Array.isArray(res.body.missingIndexes)).toBe(true)
  })
})
