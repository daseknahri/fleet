import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import User from '../src/models/User'

// Phone-only walk-in client + WhatsApp field (ruling 21 Dec 2026):
// a client with a phone needs no email and none is invented; WhatsApp
// defaults to the phone; login accounts (supplier/admin, self-signup)
// still require a real email; a phone-only record has no password, no
// activation mail and cannot sign in; the booking driver picker finds
// it by phone/WhatsApp; a real email can be added later exactly once.

const rand = () => Math.random().toString(36).slice(2)
const prefix = `POC${Date.now()}${rand()}`
const fixtureUserIds: mongoose.Types.ObjectId[] = []

let ownerToken: string
let ownerId: string
let adminToken: string

const makeUser = async (label: string, extra: Record<string, unknown>) => {
  const user = await User.create({
    email: `${prefix}-${label}-${rand()}@test.bookcars.ma`,
    fullName: `${prefix} ${label}`,
    language: 'en',
    active: true, verified: true, blacklisted: false,
    ...extra,
  } as any)
  fixtureUserIds.push(user._id)
  return user
}

const clientPayload = (overrides: Record<string, unknown> = {}) => ({
  fullName: `${prefix} Walk In ${rand()}`,
  phone: '0612345678',
  type: bookcarsTypes.UserType.User,
  birthDate: new Date('1990-01-01'),
  language: 'en',
  ...overrides,
})

const createAs = (token: string, payload: object) =>
  appRequest(app).post('/api/create-user').set(env.X_ACCESS_TOKEN, token).send(payload)

const updateAs = (token: string, payload: object) =>
  appRequest(app).post('/api/update-user').set(env.X_ACCESS_TOKEN, token).send(payload)

const findClient = async (fullName: string) => {
  const created = await User.findOne({ fullName }).lean() as any
  if (created) {
    fixtureUserIds.push(created._id)
  }
  return created
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  // Mirror the boot migration: an older partial email index (live rows
  // only) is replaced by the string-emails-only partial index, then
  // indexes are rebuilt before any phone-only insert.
  await databaseHelper.prepareUserEmailIndex()
  await User.ensureIndexes()

  const owner = await makeUser('owner', {
    type: bookcarsTypes.UserType.Supplier, payLater: true,
  })
  ownerId = owner._id.toString()
  ownerToken = await authHelper.encryptJWT({ id: ownerId })

  const admin = await makeUser('admin', { type: bookcarsTypes.UserType.Admin })
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
})

afterAll(async () => {
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('phone-only walk-in client', () => {
  test('create with phone and no email: no invented email, WhatsApp defaults to phone, no password', async () => {
    const payload = clientPayload()
    const res = await createAs(ownerToken, payload)
    expect(res.status).toBe(200)
    const created = await findClient(payload.fullName)
    expect(created).not.toBeNull()
    expect(created.email).toBeUndefined()
    expect(created.phone).toBe('0612345678')
    expect(created.whatsappNumber).toBe('+212612345678')
    expect(created.password).toBeUndefined()
    expect(created.verified).toBe(false)
    expect(created.supplier.toString()).toBe(ownerId)
  })

  test('a second phone-only client with the same phone is allowed (no unique collision, shared phone)', async () => {
    const payload = clientPayload()
    const res = await createAs(ownerToken, payload)
    expect(res.status).toBe(200)
    const created = await findClient(payload.fullName)
    expect(created.email).toBeUndefined()
  })

  test('explicit WhatsApp different from phone is stored normalised', async () => {
    const payload = clientPayload({ whatsappNumber: '06 98 76 54 32' })
    const res = await createAs(ownerToken, payload)
    expect(res.status).toBe(200)
    const created = await findClient(payload.fullName)
    expect(created.whatsappNumber).toBe('+212698765432')
    expect(created.phone).toBe('0612345678')
  })

  test('client with neither email nor phone is refused', async () => {
    const res = await createAs(ownerToken, clientPayload({ phone: '' }))
    expect(res.status).toBe(400)
  })

  test('invalid email and invalid WhatsApp are refused, not stored', async () => {
    expect((await createAs(ownerToken, clientPayload({ email: 'not-an-email' }))).status).toBe(400)
    expect((await createAs(ownerToken, clientPayload({ whatsappNumber: 'abc' }))).status).toBe(400)
  })

  test('password without email is refused (no dead login credential)', async () => {
    const payload = clientPayload({ password: 'Secret123' })
    const res = await createAs(ownerToken, payload)
    expect(res.status).toBe(400)
    expect(await User.findOne({ fullName: payload.fullName }).lean()).toBeNull()
  })

  test('supplier account without email is still refused', async () => {
    const res = await createAs(adminToken, {
      fullName: `${prefix} Supplier No Email`,
      phone: '0612345678',
      type: bookcarsTypes.UserType.Supplier,
      language: 'en',
    })
    expect(res.status).toBe(400)
  })

  test('booking driver picker finds the phone-only client by phone and by WhatsApp', async () => {
    const payload = clientPayload({ phone: '0677000111' })
    expect((await createAs(ownerToken, payload)).status).toBe(200)
    const created = await findClient(payload.fullName)

    for (const keyword of ['0677000111', '+212677000111']) {
      const res = await appRequest(app)
        .post(`/api/users/1/10/?s=${encodeURIComponent(keyword)}`)
        .set(env.X_ACCESS_TOKEN, ownerToken)
        .send({ types: [bookcarsTypes.RecordType.User], supplier: ownerId, bookableOnly: true })
      expect(res.status).toBe(200)
      const rows = res.body[0].resultData as any[]
      const row = rows.find((r) => r._id === created._id.toString())
      expect(row).toBeDefined()
      expect(row.email).toBeUndefined()
      expect(row.whatsappNumber).toBe('+212677000111')
    }
  })

  test('phone-only client cannot sign in (phone is not a login)', async () => {
    const byPhone = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: '0612345678', password: 'Secret123' })
    expect(byPhone.status).toBe(204)
    const unknown = await appRequest(app).post('/api/sign-in/frontend')
      .send({ email: `${prefix}-nobody@test.bookcars.ma`, password: 'Secret123' })
    expect(unknown.status).toBe(204)
  })

  test('update: phone cannot be cleared while there is no email; cleared WhatsApp defaults back to phone', async () => {
    const payload = clientPayload({ phone: '0655000222', whatsappNumber: '0699000333' })
    expect((await createAs(ownerToken, payload)).status).toBe(200)
    const created = await findClient(payload.fullName)
    expect(created.whatsappNumber).toBe('+212699000333')

    const clearPhone = await updateAs(ownerToken, {
      _id: created._id.toString(), fullName: payload.fullName,
      phone: '', type: bookcarsTypes.UserType.User, language: 'en',
    })
    expect(clearPhone.status).toBe(400)

    const clearWhatsapp = await updateAs(ownerToken, {
      _id: created._id.toString(), fullName: payload.fullName,
      phone: '0655000222', whatsappNumber: '',
      type: bookcarsTypes.UserType.User, language: 'en',
    })
    expect(clearWhatsapp.status).toBe(200)
    const after = await User.findById(created._id).lean() as any
    expect(after.whatsappNumber).toBe('+212655000222')
    expect(after.email).toBeUndefined()
  })

  test('update: a real email can be added once; a duplicate answers the structured 409', async () => {
    const first = clientPayload({ phone: '0644000444' })
    expect((await createAs(ownerToken, first)).status).toBe(200)
    const firstCreated = await findClient(first.fullName)

    const email = `${prefix}-later-${rand()}@test.bookcars.ma`
    const add = await updateAs(ownerToken, {
      _id: firstCreated._id.toString(), fullName: first.fullName,
      email, phone: '0644000444',
      type: bookcarsTypes.UserType.User, language: 'en',
    })
    expect(add.status).toBe(200)
    const after = await User.findById(firstCreated._id).lean() as any
    expect(after.email).toBe(email.toLowerCase())
    // Still no login until activation: unverified, password-less.
    expect(after.verified).toBe(false)
    expect(after.password).toBeUndefined()

    const second = clientPayload({ phone: '0633000555' })
    expect((await createAs(ownerToken, second)).status).toBe(200)
    const secondCreated = await findClient(second.fullName)
    const dup = await updateAs(ownerToken, {
      _id: secondCreated._id.toString(), fullName: second.fullName,
      email: email.toUpperCase(), phone: '0633000555',
      type: bookcarsTypes.UserType.User, language: 'en',
    })
    expect(dup.status).toBe(409)
    expect(dup.body.code).toBe('EMAIL_ALREADY_EXISTS')
    expect(dup.body.field).toBe('email')
    expect(dup.body.existing.id).toBe(firstCreated._id.toString())
  })
})
