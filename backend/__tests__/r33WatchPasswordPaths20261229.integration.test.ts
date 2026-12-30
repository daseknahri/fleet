import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import { issueAccountToken } from '../src/utils/accountToken'
import User from '../src/models/User'
import AgencyMembership from '../src/models/AgencyMembership'
import Notification from '../src/models/Notification'
import Token from '../src/models/Token'

/**
 * GA Round 33 lane (30 Dec 2026, base 8be36d86) - gap-hunt #4 API
 * paths: every password-SET door enforces the new floor (client 8+,
 * Admin/Supplier/Staff 10+, common refused), and an existing account
 * whose password predates the floor still signs in - the rule bites
 * at set/change time only, never as a lockout.
 * Mongo-backed, synthetic fixtures removed by exact ID in afterAll.
 */

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids: mongoose.Types.ObjectId[] = []
const membershipIds: mongoose.Types.ObjectId[] = []
const emails: string[] = []

let adminToken = ''
let supplier: env.User
let supplierToken = ''

const emailFor = (label: string) => {
  const email = `r33watch-${label}-${suffix}@test.bookcars.ma`
  emails.push(email)
  return email
}

const makeUser = async (
  label: string,
  type: bookcarsTypes.UserType,
  password: string,
  extra: Record<string, unknown> = {},
) => {
  const row = await new User({
    email: emailFor(label),
    fullName: `R33 Watch ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    password: await authHelper.hashPassword(password),
    ...extra,
  }).save()
  ids.push(row._id)
  return row
}

const tokenFor = (user: env.User) => authHelper.encryptJWT({ id: user._id.toString() })

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const admin = await makeUser('admin', bookcarsTypes.UserType.Admin, 'Admin-Passphrase-33')
  adminToken = await tokenFor(admin)
  supplier = await makeUser('owner', bookcarsTypes.UserType.Supplier, 'Owner-Passphrase-33')
  supplierToken = await tokenFor(supplier)
})

afterAll(async () => {
  const created = await User.find({ email: { $in: emails } }).select('_id').lean()
  const allIds = [...ids, ...created.map((row) => row._id)]
  await AgencyMembership.deleteMany({ _id: { $in: membershipIds } })
  await AgencyMembership.deleteMany({ supplier: supplier._id })
  await Notification.deleteMany({ user: { $in: allIds } })
  await Token.deleteMany({ user: { $in: allIds } })
  await User.deleteMany({ _id: { $in: allIds } })
})

describe('R33 #4 client signup floor (8+ and common refused)', () => {
  test('weak and common refused with a clear message, strong accepted', async () => {
    const weak = await appRequest(app).post('/api/sign-up').send({
      email: emailFor('signup-weak'), password: 'Tr7!kQ9', fullName: 'R33 Weak', language: 'en',
    })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('Password must be at least 8 characters long')

    const common = await appRequest(app).post('/api/sign-up').send({
      email: emailFor('signup-common'), password: 'password123', fullName: 'R33 Common', language: 'en',
    })
    expect(common.status).toBe(400)
    expect(String(common.text)).toContain('too common')

    const okEmail = emailFor('signup-ok')
    const ok = await appRequest(app).post('/api/sign-up').send({
      email: okEmail, password: 'Client-Passphrase-33', fullName: 'R33 Ok', language: 'en',
    })
    expect(ok.status).toBe(200)
    expect(await User.findOne({ email: okEmail }).lean()).not.toBeNull()
  })
})

describe('R33 #4 operator-created users (floor by target type)', () => {
  test('supplier needs 10+ non-common, client needs 8+', async () => {
    const create = (body: Record<string, unknown>) => appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(body)

    const weakSupplier = await create({
      email: emailFor('created-supplier-weak'), fullName: 'R33 Supplier Weak',
      type: bookcarsTypes.UserType.Supplier, password: 'Tr7!kQ9z2', language: 'en',
    })
    expect(weakSupplier.status).toBe(400)
    expect(String(weakSupplier.text)).toContain('Password must be at least 10 characters long')

    const commonSupplier = await create({
      email: emailFor('created-supplier-common'), fullName: 'R33 Supplier Common',
      type: bookcarsTypes.UserType.Supplier, password: 'Welcome1234', language: 'en',
    })
    expect(commonSupplier.status).toBe(400)
    expect(String(commonSupplier.text)).toContain('too common')

    const okSupplier = await create({
      email: emailFor('created-supplier-ok'), fullName: 'R33 Supplier Ok',
      type: bookcarsTypes.UserType.Supplier, password: 'Supplier-Passphrase-33', language: 'en',
    })
    expect([200, 201]).toContain(okSupplier.status)

    const weakClient = await create({
      email: emailFor('created-client-weak'), fullName: 'R33 Client Weak',
      type: bookcarsTypes.UserType.User, password: 'Tr7!kQ9', language: 'en',
    })
    expect(weakClient.status).toBe(400)
    expect(String(weakClient.text)).toContain('Password must be at least 8 characters long')

    const okClient = await create({
      email: emailFor('created-client-ok'), fullName: 'R33 Client Ok',
      type: bookcarsTypes.UserType.User, password: 'Tr7!kQ9z', language: 'en',
    })
    expect([200, 201]).toContain(okClient.status)
  })
})

describe('R33 #4 staff creation floor (10+ and common refused)', () => {
  test('weak and common staff passwords refused, strong creates the membership', async () => {
    const createStaff = (body: Record<string, unknown>) => appRequest(app)
      .post(`/api/agency-memberships/${supplier._id}`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(body)

    const weak = await createStaff({
      email: emailFor('staff-weak'), fullName: 'R33 Staff Weak',
      password: 'Tr7!kQ9z2', role: bookcarsTypes.AgencyRole.CounterAgent,
    })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('Password must be at least 10 characters long')

    const common = await createStaff({
      email: emailFor('staff-common'), fullName: 'R33 Staff Common',
      password: 'Qwerty12345', role: bookcarsTypes.AgencyRole.CounterAgent,
    })
    expect(common.status).toBe(400)
    expect(String(common.text)).toContain('too common')

    const ok = await createStaff({
      email: emailFor('staff-ok'), fullName: 'R33 Staff Ok',
      password: 'Staff-Passphrase-33', role: bookcarsTypes.AgencyRole.CounterAgent,
    })
    expect(ok.status).toBe(201)
    membershipIds.push(new mongoose.Types.ObjectId(ok.body._id))
    ids.push(new mongoose.Types.ObjectId(ok.body.user._id))
  })
})

describe('R33 #4 activation / reset floor (by account type, token not burned)', () => {
  test('client activation: weak refused, same link then works with a strong password', async () => {
    const client = await makeUser('activate-client', bookcarsTypes.UserType.User, 'Old-Passphrase-33', {
      active: false, verified: false,
    })
    const token = await issueAccountToken(client._id, 'activate')
    const weak = await appRequest(app).post('/api/activate').send({
      userId: client._id.toString(), password: 'Tr7!kQ9', token,
    })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('at least 8 characters')
    const ok = await appRequest(app).post('/api/activate').send({
      userId: client._id.toString(), password: 'Activated-Passphrase-33', token,
    })
    expect(ok.status).toBe(200)
  })

  test('supplier activation: 9 characters refused, 10+ accepted', async () => {
    const owner = await makeUser('activate-supplier', bookcarsTypes.UserType.Supplier, 'Old-Passphrase-33', {
      active: false, verified: false,
    })
    const token = await issueAccountToken(owner._id, 'activate')
    const weak = await appRequest(app).post('/api/activate').send({
      userId: owner._id.toString(), password: 'Tr7!kQ9z2', token,
    })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('at least 10 characters')
    const ok = await appRequest(app).post('/api/activate').send({
      userId: owner._id.toString(), password: 'Activated-Owner-33', token,
    })
    expect(ok.status).toBe(200)
  })
})

describe('R33 #4 change-password floor (current password never re-judged)', () => {
  test('client with an old weak password can change away from it, not to a common one', async () => {
    const client = await makeUser('change-client', bookcarsTypes.UserType.User, 'weak6!')
    const token = await tokenFor(client)
    const common = await appRequest(app).post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ _id: client._id.toString(), password: 'weak6!', newPassword: 'password123' })
    expect(common.status).toBe(400)
    expect(String(common.text)).toContain('too common')
    const ok = await appRequest(app).post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ _id: client._id.toString(), password: 'weak6!', newPassword: 'Changed-Passphrase-33' })
    expect(ok.status).toBe(200)
  })

  test('supplier change needs 10+', async () => {
    const owner = await makeUser('change-supplier', bookcarsTypes.UserType.Supplier, 'Owner-Old-Pass-33')
    const token = await tokenFor(owner)
    const weak = await appRequest(app).post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ _id: owner._id.toString(), password: 'Owner-Old-Pass-33', newPassword: 'Tr7!kQ9z2' })
    expect(weak.status).toBe(400)
    expect(String(weak.text)).toContain('at least 10 characters')
    const ok = await appRequest(app).post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ _id: owner._id.toString(), password: 'Owner-Old-Pass-33', newPassword: 'Owner-New-Pass-33' })
    expect(ok.status).toBe(200)
  })
})

describe('R33 #4 forced change floor (generic 204, flag survives a weak retry)', () => {
  test('supplier forced change: 9 refused, strong clears the flag and signs in', async () => {
    const owner = await makeUser('forced-supplier', bookcarsTypes.UserType.Supplier, 'One-Time-Pass-33')
    await User.updateOne({ _id: owner._id }, { $set: { mustChangePassword: true } } as any)

    const weak = await appRequest(app).post('/api/change-password-forced').send({
      email: owner.email, password: 'One-Time-Pass-33', newPassword: 'Tr7!kQ9z2',
    })
    expect(weak.status).toBe(204)
    const stillFlagged = await User.findById(owner._id).lean() as any
    expect(stillFlagged.mustChangePassword).toBe(true)

    const common = await appRequest(app).post('/api/change-password-forced').send({
      email: owner.email, password: 'One-Time-Pass-33', newPassword: 'password123',
    })
    expect(common.status).toBe(204)

    const ok = await appRequest(app).post('/api/change-password-forced').send({
      email: owner.email, password: 'One-Time-Pass-33', newPassword: 'Forced-New-Pass-33',
    })
    expect(ok.status).toBe(200)
    const cleared = await User.findById(owner._id).lean() as any
    expect(cleared.mustChangePassword).toBe(false)

    const signin = await appRequest(app).post('/api/sign-in/admin').send({
      email: owner.email, password: 'Forced-New-Pass-33',
    })
    expect(signin.status).toBe(200)
  })
})

describe('R33 #4 existing users are not locked out', () => {
  test('pre-floor weak passwords still sign in on both surfaces', async () => {
    const client = await makeUser('legacy-client', bookcarsTypes.UserType.User, 'weak6!')
    const clientSignin = await appRequest(app).post('/api/sign-in/frontend').send({
      email: client.email, password: 'weak6!',
    })
    expect(clientSignin.status).toBe(200)

    const owner = await makeUser('legacy-supplier', bookcarsTypes.UserType.Supplier, 'weak6!')
    const ownerSignin = await appRequest(app).post('/api/sign-in/admin').send({
      email: owner.email, password: 'weak6!',
    })
    expect(ownerSignin.status).toBe(200)
  })
})
