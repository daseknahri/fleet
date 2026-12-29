import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import User from '../src/models/User'

// Create-user 409 fix (19 Dec 2026): a duplicate email on
// POST /api/create-user must be a structured 409
// { code: 'EMAIL_ALREADY_EXISTS', field: 'email', existing? } so the
// admin forms can highlight the email field and offer to open the
// existing client instead of a generic toast. The existing record is
// named ONLY when the caller may already see it (platform admin, the
// caller's own account, or a client of the caller's agency) — a
// duplicate held by another agency / another account type leaks no
// identity. Duplicate CIN/passport is the same shape
// (DUPLICATE_CLIENT_IDENTITY, 400, field named).

const rand = () => Math.random().toString(36).slice(2)
const prefix = `CU409${Date.now()}${rand()}`
const fixtureUserIds: mongoose.Types.ObjectId[] = []

let ownerToken: string
let ownerId: string
let ownerEmail: string
let otherSupplierId: string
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
  fullName: `${prefix} Walk In`,
  email: `${prefix}-walkin-${rand()}@test.bookcars.ma`,
  phone: '+212600000000',
  type: bookcarsTypes.UserType.User,
  birthDate: new Date('1990-01-01'),
  language: 'en',
  password: 'Synthetic-Create-User-409!',
  ...overrides,
})

const createAs = (token: string, payload: object) =>
  appRequest(app).post('/api/create-user').set(env.X_ACCESS_TOKEN, token).send(payload)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)

  const owner = await makeUser('owner', {
    type: bookcarsTypes.UserType.Supplier, payLater: true,
  })
  ownerId = owner._id.toString()
  ownerEmail = owner.email as string
  ownerToken = await authHelper.encryptJWT({ id: ownerId })

  const other = await makeUser('other-agency', {
    type: bookcarsTypes.UserType.Supplier, payLater: true,
  })
  otherSupplierId = other._id.toString()

  const admin = await makeUser('admin', { type: bookcarsTypes.UserType.Admin })
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
})

afterAll(async () => {
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('POST /api/create-user duplicate handling', () => {
  test('duplicate email of own-agency client: structured 409 naming the existing client', async () => {
    const payload = clientPayload()
    const first = await createAs(ownerToken, payload)
    expect(first.status).toBe(200)
    const created = await User.findOne({ email: payload.email }).lean() as any
    expect(created).not.toBeNull()
    fixtureUserIds.push(created._id)

    // Same email, different case and surrounding spaces: normalized.
    const res = await createAs(ownerToken, clientPayload({
      email: `  ${payload.email.toUpperCase()} `,
    }))
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS')
    expect(res.body.field).toBe('email')
    expect(typeof res.body.message).toBe('string')
    expect(res.body.existing.id).toBe(created._id.toString())
    expect(res.body.existing.fullName).toBe(payload.fullName)
    expect(res.body.existing.type).toBe(bookcarsTypes.UserType.User)
  })

  test('duplicate email held by another agency client: 409 code, no identity leak', async () => {
    const foreign = await makeUser('foreign-client', {
      type: bookcarsTypes.UserType.User,
      supplier: new mongoose.Types.ObjectId(otherSupplierId),
    })
    const res = await createAs(ownerToken, clientPayload({ email: foreign.email }))
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS')
    expect(res.body.field).toBe('email')
    expect(res.body.existing).toBeUndefined()
    expect(JSON.stringify(res.body)).not.toContain(foreign.fullName)
  })

  test('duplicate email of another supplier account: 409 code, no identity leak', async () => {
    const other = await User.findById(otherSupplierId).lean() as any
    const res = await createAs(ownerToken, clientPayload({ email: other.email }))
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS')
    expect(res.body.existing).toBeUndefined()
  })

  test('own account email: 409 naming the caller themself', async () => {
    const res = await createAs(ownerToken, clientPayload({ email: ownerEmail }))
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS')
    expect(res.body.existing.id).toBe(ownerId)
  })

  test('platform admin duplicate: existing record named', async () => {
    const foreign = await makeUser('admin-seen-client', {
      type: bookcarsTypes.UserType.User,
      supplier: new mongoose.Types.ObjectId(otherSupplierId),
    })
    const res = await createAs(adminToken, clientPayload({ email: foreign.email }))
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS')
    expect(res.body.existing.id).toBe(foreign._id.toString())
  })

  test('duplicate CIN in same agency: structured 400 naming field + existing client', async () => {
    const cin = `${prefix}CIN1`
    const first = await createAs(ownerToken, clientPayload({ cinNumber: cin }))
    expect(first.status).toBe(200)
    // Identity numbers are stored canonical (no spaces/hyphens,
    // upper case - normalizeIdentityNumber), so read back by the
    // stored form, not the as-typed fixture value.
    const created = await User.findOne({ cinNumber: cin.toUpperCase() }).lean() as any
    expect(created).not.toBeNull()
    expect(created.cinNumber).toBe(cin.toUpperCase())
    fixtureUserIds.push(created._id)

    const res = await createAs(ownerToken, clientPayload({ cinNumber: cin.toLowerCase() }))
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('DUPLICATE_CLIENT_IDENTITY')
    expect(res.body.field).toBe('cinNumber')
    expect(res.body.existing.id).toBe(created._id.toString())
  })

  test('email of a trashed client can be reused (partial live index)', async () => {
    const payload = clientPayload()
    const first = await createAs(ownerToken, payload)
    expect(first.status).toBe(200)
    const created = await User.findOne({ email: payload.email }).lean() as any
    fixtureUserIds.push(created._id)
    await User.updateOne({ _id: created._id }, { $set: { deletedAt: new Date() } })

    const res = await createAs(ownerToken, clientPayload({ email: payload.email }))
    expect(res.status).toBe(200)
    const recreated = await User.findOne({ email: payload.email, deletedAt: null }).lean() as any
    expect(recreated).not.toBeNull()
    fixtureUserIds.push(recreated._id)
  })
})
