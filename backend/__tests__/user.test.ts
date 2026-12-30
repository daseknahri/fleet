import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import url from 'url'
import path from 'path'
import asyncFs from 'node:fs/promises'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { nanoid } from 'nanoid'
import bcrypt from 'bcrypt'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import * as helper from '../src/utils/helper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Token from '../src/models/Token'
import PushToken from '../src/models/PushToken'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import AdditionalDriver from '../src/models/AdditionalDriver'
import { createLicenseCapabilityFilename } from '../src/utils/tempFileCapability'
import { issueAccountToken } from '../src/utils/accountToken'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const AVATAR1 = 'avatar1.jpg'
const AVATAR1_PATH = path.join(__dirname, `./img/${AVATAR1}`)
const AVATAR2 = 'avatar2.png'
const AVATAR2_PATH = path.join(__dirname, `./img/${AVATAR2}`)

const CONTRACT1 = 'contract1.pdf'
const CONTRACT1_PATH = path.join(__dirname, `./contracts/${CONTRACT1}`)

const LICENSE1 = 'contract1.pdf'
const LICENSE1_PATH = path.join(__dirname, `./contracts/${LICENSE1}`)
const LICENSE2 = 'contract2.pdf'
const LICENSE2_PATH = path.join(__dirname, `./contracts/${LICENSE2}`)

let USER1_ID: string
let USER2_ID: string
let ADMIN_ID: string

const USER1_EMAIL = `${testHelper.getName('user1')}@test.bookcars.ma`
const USER1_PASSWORD = testHelper.PASSWORD
const USER2_EMAIL = `${testHelper.getName('user2')}@test.bookcars.ma`
const ADMIN_EMAIL = `${testHelper.getName('admin')}@test.bookcars.ma`

//
// Connecting and initializing the database before running the test suite
//
beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
})

//
// Closing and cleaning the database connection after running the test suite
//
afterAll(async () => {
  await testHelper.close()

  await Token.deleteMany({ user: { $in: [ADMIN_ID] } })

  await databaseHelper.close()
})

afterEach(() => {
  jest.clearAllMocks()
  jest.resetModules()
})

//
// Unit tests
//

describe('POST /api/sign-up', () => {
  it('should create a user', async () => {
    // init
    const tempAvatar = path.join(env.CDN_TEMP_USERS, AVATAR1)
    if (!(await helper.pathExists(tempAvatar))) {
      await asyncFs.copyFile(AVATAR1_PATH, tempAvatar)
    }

    // test success (with avatar)
    const payload: bookcarsTypes.SignUpPayload = {
      email: USER1_EMAIL,
      password: USER1_PASSWORD,
      fullName: 'user1',
      language: testHelper.LANGUAGE,
      birthDate: new Date(1992, 5, 25),
      phone: '0609090909',
      avatar: AVATAR1,
    }
    let res = await appRequest(app)
      .post('/api/sign-up')
      .send(payload)
    expect(res.statusCode).toBe(200)
    let user = await User.findOne({ email: USER1_EMAIL })
    expect(user).not.toBeNull()
    USER1_ID = user?._id.toString() || ''
    expect(user?.type).toBe(bookcarsTypes.UserType.User)
    expect(user?.email).toBe(payload.email)
    expect(user?.fullName).toBe(payload.fullName)
    expect(user?.language).toBe(payload.language)
    expect(user?.birthDate).toStrictEqual(payload.birthDate)
    expect(user?.phone).toBe(payload.phone)
    let token = await Token.findOne({ user: USER1_ID })
    expect(token).not.toBeNull()
    expect(token?.token.length).toBeGreaterThan(0)

    // A duplicate signup has the same public response as a new signup.
    res = await appRequest(app)
      .post('/api/sign-up')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.text).toBe('OK')
    expect(await User.countDocuments({ email: USER1_EMAIL })).toBe(1)

    // test success (avatar not found)
    const email = testHelper.GetRandomEmail()
    payload.email = email
    payload.avatar = `${nanoid()}.jpg`
    res = await appRequest(app)
      .post('/api/sign-up')
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findOne({ email })
    expect(user).not.toBeNull()
    await user?.deleteOne()
    token = await Token.findOne({ user: user?._id })
    expect(token).not.toBeNull()
    expect(token?.token.length).toBeGreaterThan(0)
    await token?.deleteOne()

    // test failure (wrong email) — R26: malformed profile input is
    // a 400, never a model 500.
    payload.email = 'wrong-email'
    res = await appRequest(app)
      .post('/api/sign-up')
      .send(payload)
    expect(res.statusCode).toBe(400)

    // test failure (no payload) — missing password is the same 400.
    res = await appRequest(app)
      .post('/api/sign-up')
    expect(res.statusCode).toBe(400)

    // test failure (smtp failed) - R13-ROB-01: the user is kept and the
    // response is 503 (not a 200 claiming success for a deleted account).
    // The confirmation mail can be resent via /api/resend.
    payload.email = testHelper.GetRandomEmail()
    // Mock mailHelper to simulate an error
    jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
      sendMail: jest.fn(() => Promise.reject(new Error('SMTP failed')))
    }))

    jest.resetModules()
    await jest.isolateModulesAsync(async () => {
      const env = await import('../src/config/env.config.js')
      const newApp = (await import('../src/app.js')).default
      const dbh = await import('../src/utils/databaseHelper.js')

      await dbh.close()
      await dbh.connect(env.DB_URI, false, false)

      res = await appRequest(newApp)
        .post('/api/sign-up')
        .send(payload)
      expect(res.statusCode).toBe(503)
      expect(res.text).not.toBe('OK')
      user = await User.findOne({ email: payload.email })
      expect(user).not.toBeNull()
      expect(user?.verified).toBe(false)
      token = await Token.findOne({ user: user?._id })
      expect(token).not.toBeNull()
      expect(token?.token.length).toBeGreaterThan(0)
      await token?.deleteOne()
      await user?.deleteOne()
      await dbh.close()
    })

    // R13-ROB-01: the deleteOne-failure case above is gone with the
    // delete itself - signup no longer deletes the user on mail failure,
    // so there is no delete path left to fail.
  })
})

// eslint-disable-next-line jest/no-disabled-tests
describe.skip('POST /api/admin-sign-up', () => {
  it('should create an admin user', async () => {
    // test success
    const payload: bookcarsTypes.SignUpPayload = {
      email: ADMIN_EMAIL,
      password: testHelper.PASSWORD,
      fullName: 'admin',
      language: testHelper.LANGUAGE,
      birthDate: new Date(1992, 5, 25),
      phone: '0609090909',
    }
    const res = await appRequest(app)
      .post('/api/admin-sign-up')
      .send(payload)
    expect(res.statusCode).toBe(200)
    const user = await User.findOne({ email: ADMIN_EMAIL })
    expect(user).not.toBeNull()
    ADMIN_ID = user?._id.toString() || ''
    expect(user?.type).toBe(bookcarsTypes.UserType.Admin)
    expect(user?.email).toBe(payload.email)
    expect(user?.fullName).toBe(payload.fullName)
    expect(user?.language).toBe(payload.language)
    expect(user?.birthDate).toStrictEqual(payload.birthDate)
    expect(user?.phone).toBe(payload.phone)
    const token = await Token.findOne({ user: ADMIN_ID })
    expect(token).not.toBeNull()
    expect(token?.token.length).toBeGreaterThan(0)
  })
})

describe('POST /api/create-user', () => {
  it('should create a user', async () => {
    const token = await testHelper.signinAsAdmin()

    // init
    const tempAvatar = path.join(env.CDN_TEMP_USERS, AVATAR1)
    if (!(await helper.pathExists(tempAvatar))) {
      await asyncFs.copyFile(AVATAR1_PATH, tempAvatar)
    }
    // Wave 2 — the license temp file must now be a signed capability
    // filename (createLicenseCapabilityFilename), not a plain name:
    // create-user rejects a plain license name with 400 'Invalid or
    // expired license capability'. Upload through the endpoint and use
    // the capability filename it returns.
    const licenseRes = await appRequest(app)
      .post('/api/create-license')
      .attach('file', LICENSE1_PATH)
    expect(licenseRes.statusCode).toBe(200)
    const licenseCapability = licenseRes.body as string

    const contractFileName = `${nanoid()}.pdf`
    const contractFile = path.join(env.CDN_TEMP_CONTRACTS, contractFileName)
    if (!(await helper.pathExists(contractFile))) {
      await asyncFs.copyFile(CONTRACT1_PATH, contractFile)
    }
    const contracts = [
      { language: 'en', file: contractFileName },
      { language: 'fr', file: null },
      { language: 'es', file: `${nanoid()}.pdf` },
    ]

    // test success (user)
    let payload: bookcarsTypes.CreateUserPayload = {
      email: USER2_EMAIL,
      fullName: 'user2',
      language: testHelper.LANGUAGE,
      birthDate: new Date(1992, 5, 25),
      phone: '0609090909',
      location: 'location',
      bio: 'bio',
      avatar: AVATAR1,
      license: licenseCapability,
      contracts,
    }
    let res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    let user = await User.findOne({ email: USER2_EMAIL })
    expect(user).not.toBeNull()
    USER2_ID = user?._id.toString() || ''
    expect(user?.type).toBe(bookcarsTypes.UserType.User)
    expect(user?.email).toBe(payload.email)
    expect(user?.fullName).toBe(payload.fullName)
    expect(user?.language).toBe(payload.language)
    expect(user?.birthDate).toStrictEqual(payload.birthDate)
    expect(user?.phone).toBe(payload.phone)
    expect(user?.location).toBe(payload.location)
    expect(user?.bio).toBe(payload.bio)
    const contractFileResult = user?.contracts?.find((c) => c.language === 'en')?.file
    expect(contractFileResult).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CONTRACTS, contractFileResult!))).toBeTruthy()
    let userToken = await Token.findOne({ user: USER2_ID })
    expect(userToken).not.toBeNull()
    expect(userToken?.token.length).toBeGreaterThan(0)
    await userToken?.deleteOne()

    // test success (supplier)
    payload = {
      email: testHelper.GetRandomEmail(),
      fullName: 'supplier',
      language: testHelper.LANGUAGE,
      birthDate: new Date(1992, 5, 25),
      phone: '0609090909',
      location: 'location',
      bio: 'bio',
      avatar: AVATAR1,
      type: bookcarsTypes.UserType.Supplier,
      licenseRequired: true,
    }
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findOne({ email: payload.email })
    expect(user).not.toBeNull()
    expect(user?.type).toBe(payload.type)
    expect(user?.email).toBe(payload.email)
    expect(user?.fullName).toBe(payload.fullName)
    expect(user?.language).toBe(payload.language)
    expect(user?.birthDate).toStrictEqual(payload.birthDate)
    expect(user?.phone).toBe(payload.phone)
    expect(user?.location).toBe(payload.location)
    expect(user?.bio).toBe(payload.bio)
    expect(user?.licenseRequired).toBeTruthy()
    await user?.deleteOne()
    userToken = await Token.findOne({ user: user?._id })
    expect(userToken).not.toBeNull()
    expect(userToken?.token.length).toBeGreaterThan(0)
    await userToken?.deleteOne()

    // test success (admin)
    payload = {
      email: testHelper.GetRandomEmail(),
      fullName: 'admin',
      language: testHelper.LANGUAGE,
      birthDate: new Date(1992, 5, 25),
      phone: '0609090909',
      location: 'location',
      bio: 'bio',
      avatar: AVATAR1,
      type: bookcarsTypes.UserType.Admin,
    }
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findOne({ email: payload.email })
    expect(user).not.toBeNull()
    expect(user?.type).toBe(payload.type)
    expect(user?.email).toBe(payload.email)
    expect(user?.fullName).toBe(payload.fullName)
    expect(user?.language).toBe(payload.language)
    expect(user?.birthDate).toStrictEqual(payload.birthDate)
    expect(user?.phone).toBe(payload.phone)
    expect(user?.location).toBe(payload.location)
    expect(user?.bio).toBe(payload.bio)
    await user?.deleteOne()
    userToken = await Token.findOne({ user: user?._id })
    expect(userToken).not.toBeNull()
    expect(userToken?.token.length).toBeGreaterThan(0)
    await userToken?.deleteOne()

    // test success (without avatar and license)
    let email = testHelper.GetRandomEmail()
    payload.email = email
    payload.type = bookcarsTypes.UserType.User
    payload.avatar = undefined
    payload.license = undefined
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findOne({ email })
    expect(user).not.toBeNull()
    await user?.deleteOne()
    userToken = await Token.findOne({ user: user?._id })
    expect(userToken).not.toBeNull()
    expect(userToken?.token.length).toBeGreaterThan(0)
    await userToken?.deleteOne()

    // test success (avatar and license not found)
    // Wave 2 — the license name must still be a valid capability
    // filename: only the FILE is missing now, not the capability.
    // A random name is refused 400 before the existence check runs.
    email = testHelper.GetRandomEmail()
    payload.email = email
    payload.avatar = `${nanoid()}.jpg`
    payload.license = createLicenseCapabilityFilename('.pdf')
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findOne({ email })
    expect(user).not.toBeNull()
    await user?.deleteOne()
    userToken = await Token.findOne({ user: user?._id })
    expect(userToken).not.toBeNull()
    expect(userToken?.token.length).toBeGreaterThan(0)
    await userToken?.deleteOne()

    // test failure (user already exists)
    // Wave 2 F5b (W2-16): a duplicate email is a 409 naming the
    // problem ('Email already registered'), not the generic 400.
    payload.email = USER2_EMAIL
    // payload.avatar = `${nanoid()}.jpg`
    // payload.license = `${nanoid()}.pdf`
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(409)

    // test failure (no payload) — empty body is a validation 400,
    // never a thrown 500 (R10 user lane body guard).
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test success (with avatar)
    payload.avatar = AVATAR1
    email = testHelper.GetRandomEmail()
    payload.email = email
    payload.password = 'Create-User-Passphrase-1'
    res = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const deleteRes = await User.deleteOne({ email })
    expect(deleteRes.deletedCount).toBe(1)

    await testHelper.signout(token)
  })
})

describe('POST /api/create-user authorization', () => {
  const supplierPassword = 'Synthetic-User-Creation-Password!'
  const supplierEmail = testHelper.GetRandomEmail()
  const adminAllowedCandidateEmails = [
    testHelper.GetRandomEmail(),
    testHelper.GetRandomEmail(),
    testHelper.GetRandomEmail(),
  ]
  const adminCandidateEmail = testHelper.GetRandomEmail()
  const supplierCandidateEmail = testHelper.GetRandomEmail()
  const foreignCandidateEmail = testHelper.GetRandomEmail()
  const driverCandidateEmail = testHelper.GetRandomEmail()
  const invalidRoleCandidateEmail = testHelper.GetRandomEmail()
  let supplierId: string

  beforeAll(async () => {
    supplierId = await testHelper.createSupplier(supplierEmail, 'User Creation Test Supplier')
  })

  afterAll(async () => {
    await User.deleteMany({
      email: {
        $in: [
          ...adminAllowedCandidateEmails,
          adminCandidateEmail,
          supplierCandidateEmail,
          foreignCandidateEmail,
          driverCandidateEmail,
          invalidRoleCandidateEmail,
        ],
      },
    })
    if (supplierId) {
      await testHelper.deleteSupplier(supplierId)
    }
  })

  const createPayload = (email: string, type?: string, supplier?: string): bookcarsTypes.CreateUserPayload => ({
    email,
    fullName: 'Synthetic User Creation Candidate',
    language: testHelper.LANGUAGE,
    phone: '',
    location: '',
    bio: '',
    password: supplierPassword,
    type,
    supplier,
  })

  it('restricts supplier-created roles and binds permitted users to the authenticated supplier', async () => {
    const supplierToken = await testHelper.generateToken(supplierId)

    let response = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(createPayload(adminCandidateEmail, bookcarsTypes.UserType.Admin))
    expect(response.statusCode).toBe(403)
    expect(await User.findOne({ email: adminCandidateEmail })).toBeNull()

    response = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(createPayload(supplierCandidateEmail, bookcarsTypes.UserType.Supplier))
    expect(response.statusCode).toBe(403)
    expect(await User.findOne({ email: supplierCandidateEmail })).toBeNull()

    response = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(createPayload(foreignCandidateEmail, bookcarsTypes.UserType.User, testHelper.GetRandromObjectIdAsString()))
    expect(response.statusCode).toBe(403)
    expect(await User.findOne({ email: foreignCandidateEmail })).toBeNull()

    response = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(createPayload(driverCandidateEmail, bookcarsTypes.UserType.User))
    expect(response.statusCode).toBe(200)
    const driver = await User.findOne({ email: driverCandidateEmail })
    expect(driver).not.toBeNull()
    expect(driver?.type).toBe(bookcarsTypes.UserType.User)
    expect(driver?.supplier?.toString()).toBe(supplierId)
    expect(driver?.password).not.toBe(supplierPassword)
    expect(await bcrypt.compare(supplierPassword, driver!.password!)).toBe(true)

    response = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(createPayload(invalidRoleCandidateEmail, 'super-admin'))
    expect(response.statusCode).toBe(400)
    expect(await User.findOne({ email: invalidRoleCandidateEmail })).toBeNull()
  })

  it('rejects ordinary, unauthenticated, and invalid-token callers', async () => {
    const payload = createPayload(testHelper.GetRandomEmail(), bookcarsTypes.UserType.User)
    const userToken = await testHelper.generateToken(testHelper.getUserId())

    const ordinaryUserResponse = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, userToken)
      .send(payload)
    expect(ordinaryUserResponse.statusCode).toBe(403)

    const unauthenticatedResponse = await appRequest(app)
      .post('/api/create-user')
      .send(payload)
    expect(unauthenticatedResponse.statusCode).toBe(403)

    const invalidTokenResponse = await appRequest(app)
      .post('/api/create-user')
      .set(env.X_ACCESS_TOKEN, 'invalid-synthetic-token')
      .send(payload)
    expect(invalidTokenResponse.statusCode).toBe(401)
  })

  it('allows an authenticated Admin to create an allowed account type', async () => {
    const adminToken = await testHelper.signinAsAdmin()
    const allowedTypes = [bookcarsTypes.UserType.User, bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Admin]

    for (const [index, type] of allowedTypes.entries()) {
      const email = adminAllowedCandidateEmails[index]
      const response = await appRequest(app)
        .post('/api/create-user')
        .set(env.X_ACCESS_TOKEN, adminToken)
        .send(createPayload(email, type))

      expect(response.statusCode).toBe(200)
      const createdUser = await User.findOne({ email })
      expect(createdUser).not.toBeNull()
      expect(createdUser?.type).toBe(type)
      expect(createdUser?.password).not.toBe(supplierPassword)
      expect(await bcrypt.compare(supplierPassword, createdUser!.password!)).toBe(true)
    }

    await testHelper.signout(adminToken)
  })
})

describe('GET /api/check-token/:type/:userId/:email/:token', () => {
  it("should check user's token", async () => {
    // init
    const user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    user!.active = false
    await user!.save()
    // R15: tokens are purpose-bound and hashed at rest — present a
    // freshly issued raw activate token, not the stored hash.
    const token = await issueAccountToken(USER1_ID, 'activate')
    expect(token.length).toBeGreaterThan(1)

    // test success (token valid)
    let res = await appRequest(app)
      .get(`/api/check-token/${bookcarsTypes.AppType.Frontend}/${USER1_ID}/${USER1_EMAIL}/${token}`)
    expect(res.statusCode).toBe(200)

    // test success (token not valid)
    res = await appRequest(app)
      .get(`/api/check-token/${bookcarsTypes.AppType.Admin}/${USER1_ID}/${USER1_EMAIL}/${token}`)
    expect(res.statusCode).toBe(204)

    // test success (token not found)
    res = await appRequest(app)
      .get(`/api/check-token/${bookcarsTypes.AppType.Frontend}/${USER2_ID}/${USER1_EMAIL}/${token}`)
    expect(res.statusCode).toBe(204)

    // test success (user not found)
    res = await appRequest(app)
      .get(`/api/check-token/${bookcarsTypes.AppType.Frontend}/${testHelper.GetRandromObjectIdAsString()}/${USER1_EMAIL}/${token}`)
    expect(res.statusCode).toBe(204)

    // test success (token not found)
    res = await appRequest(app)
      .get(`/api/check-token/${bookcarsTypes.AppType.Frontend}/${USER1_ID}/${USER1_EMAIL}/${nanoid()}`)
    expect(res.statusCode).toBe(204)

    // test failure (wrong user id) — R15: malformed ids answer the
    // same no-oracle 204 as a missing user, not a 500.
    res = await appRequest(app)
      .get(`/api/check-token/${bookcarsTypes.AppType.Frontend}/0/${USER1_EMAIL}/${token}`)
    expect(res.statusCode).toBe(204)
  })
})

describe('POST /api/activate', () => {
  it("should activate user's account", async () => {
    // init — R15: present a freshly issued raw activate token
    // (stored rows hold only its hash).
    const token = await issueAccountToken(USER1_ID, 'activate')
    expect(token.length).toBeGreaterThan(1)

    // test success
    const payload: bookcarsTypes.ActivatePayload = {
      userId: USER1_ID,
      password: testHelper.PASSWORD,
      token: token!,
    }
    let res = await appRequest(app)
      .post('/api/activate')
      .send(payload)
    expect(res.statusCode).toBe(200)
    const user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.active).toBeTruthy()
    expect(user?.verified).toBeTruthy()

    // test success (token not found)
    payload.userId = USER2_ID
    res = await appRequest(app)
      .post('/api/activate')
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (user not found)
    payload.userId = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .post('/api/activate')
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test failure (wrong id) — R21: malformed activation body is
    // a 400, not a 500.
    payload.userId = '0'
    res = await appRequest(app)
      .post('/api/activate')
      .send(payload)
    expect(res.statusCode).toBe(400)

    // test failure (no payload)
    res = await appRequest(app)
      .post('/api/activate')
    expect(res.statusCode).toBe(400)
  })
})

describe('GET /api/confirm-email/:email/:token', () => {
  it('should send confirmation email', async () => {
    // test success (user not verified)
    let user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    user!.verified = false
    await user?.save()
    // R15: present a freshly issued raw confirm-email token
    // (stored rows hold only its hash, single-use).
    const token = await issueAccountToken(USER1_ID, 'confirm-email')
    expect(token.length).toBeGreaterThan(1)
    let res = await appRequest(app)
      .get(`/api/confirm-email/${USER1_EMAIL}/${token}`)
    expect(res.statusCode).toBe(200)

    // test success (user verified) — a fresh token (the first was
    // consumed single-use) for an already-verified user still 200s.
    user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.verified).toBeTruthy()
    const verifiedToken = await issueAccountToken(USER1_ID, 'confirm-email')
    res = await appRequest(app)
      .get(`/api/confirm-email/${USER1_EMAIL}/${verifiedToken}`)
    expect(res.statusCode).toBe(200)

    // test success (user not found)
    res = await appRequest(app)
      .get(`/api/confirm-email/${testHelper.GetRandomEmail()}/${token}`)
    expect(res.statusCode).toBe(204)

    // test failure (wrong token)
    res = await appRequest(app)
      .get(`/api/confirm-email/${USER1_EMAIL}/${nanoid()}`)
    expect(res.statusCode).toBe(400)

    // test failure (wrong user id)
    res = await appRequest(app)
      .get(`/api/confirm-email/unknown/${nanoid()}`)
    expect(res.statusCode).toBe(500)
  })
})

describe('POST /api/resend/:type/:email/:reset', () => {
  it('returns the same response for existing and missing accounts without sending real email', async () => {
    jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
      sendMail: jest.fn(async () => ({})),
    }))

    jest.resetModules()
    await jest.isolateModulesAsync(async () => {
      const env = await import('../src/config/env.config.js')
      const newApp = (await import('../src/app.js')).default
      const User = (await import('../src/models/User.js')).default
      const dbh = await import('../src/utils/databaseHelper.js')

      await dbh.close()
      await dbh.connect(env.DB_URI, false, false)

      const reset = true
      const existing = await appRequest(newApp)
        .post(`/api/resend/${bookcarsTypes.AppType.Frontend}/${USER1_EMAIL}/${reset}`)
      const missing = await appRequest(newApp)
        .post(`/api/resend/${bookcarsTypes.AppType.Frontend}/${testHelper.GetRandomEmail()}/${reset}`)
      const wrongType = await appRequest(newApp)
        .post(`/api/resend/${bookcarsTypes.AppType.Admin}/${USER1_EMAIL}/${reset}`)

      expect(existing.statusCode).toBe(200)
      expect(missing.statusCode).toBe(existing.statusCode)
      expect(missing.text).toBe(existing.text)
      expect(wrongType.statusCode).toBe(existing.statusCode)
      expect(wrongType.text).toBe(existing.text)

      const user = await User.findById(USER1_ID)
      // R15: resend no longer deactivates the account (an
      // unauthenticated caller could repeatably lock staff out);
      // USER1 was activated above and stays active.
      expect(user?.active).toBeTruthy()

      const malformed = await appRequest(newApp)
        .post(`/api/resend/${bookcarsTypes.AppType.Frontend}/unknown/${reset}`)
      expect(malformed.statusCode).toBe(400)

      await dbh.close()
    })
  })

  it('returns 503 for a known user when the mailer is down, 200 for an unknown user (R13-ROB-01)', async () => {
    jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
      sendMail: jest.fn(async () => {
        throw new Error('smtp down')
      }),
    }))

    jest.resetModules()
    await jest.isolateModulesAsync(async () => {
      const env = await import('../src/config/env.config.js')
      const newApp = (await import('../src/app.js')).default
      const User = (await import('../src/models/User.js')).default
      const dbh = await import('../src/utils/databaseHelper.js')

      await dbh.close()
      await dbh.connect(env.DB_URI, false, false)

      const reset = false
      const known = await appRequest(newApp)
        .post(`/api/resend/${bookcarsTypes.AppType.Frontend}/${USER1_EMAIL}/${reset}`)
      expect(known.statusCode).toBe(503)

      const unknown = await appRequest(newApp)
        .post(`/api/resend/${bookcarsTypes.AppType.Frontend}/${testHelper.GetRandomEmail()}/${reset}`)
      expect(unknown.statusCode).toBe(200)

      // The known user is kept (not deleted) and can retry the resend.
      expect(await User.findOne({ email: USER1_EMAIL })).not.toBeNull()

      await dbh.close()
    })
  })
})

describe('POST /api/resend-link', () => {
  it('should resend activation link', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const payload: bookcarsTypes.ResendLinkPayload = {
      email: USER1_EMAIL,
    }
    let res = await appRequest(app)
      .post('/api/resend-link')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (already verified)
    const user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    user!.verified = true
    await user!.save()
    res = await appRequest(app)
      .post('/api/resend-link')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test failure (user not found)
    payload.email = testHelper.GetRandomEmail()
    res = await appRequest(app)
      .post('/api/resend-link')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    // test success (not verified)
    payload.email = USER1_EMAIL
    user!.verified = false
    await user?.save()
    res = await appRequest(app)
      .post('/api/resend-link')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test failure (wrong email) — R26: malformed email is a 400,
    // never a thrown 500.
    payload.email = 'unknown'
    res = await appRequest(app)
      .post('/api/resend-link')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    // R10 user lane: restore the verified state this test toggled.
    // Leaving USER1 unverified made the sign-in test below fail
    // with the (correct) F-SEC-7 unverified-self-signup refusal.
    user!.verified = true
    await user?.save()

    await testHelper.signout(token)
  })
})

describe('DELETE /api/delete-tokens/:userId', () => {
  it("should delete user's tokens", async () => {
    // test success
    // Wave 2 — an unauthenticated caller must prove token ownership
    // via body.token (the activation/reset token); without it the
    // endpoint refuses 403 so arbitrary callers cannot destroy
    // another account's reset tokens.
    let userTokens = await Token.find({ user: USER1_ID })
    expect(userTokens.length).toBeGreaterThan(0)
    let res = await appRequest(app)
      .delete(`/api/delete-tokens/${USER1_ID}`)
      .send({ token: userTokens[0].token })
    expect(res.statusCode).toBe(200)
    userTokens = await Token.find({ user: USER1_ID })
    expect(userTokens.length).toBe(0)

    // test failure (no token found)
    // Wave 2 — with no tokens left there is nothing to prove ownership
    // with, so the endpoint refuses 403 (not the old 400 for "nothing
    // deleted"): the ownership check runs before the delete.
    res = await appRequest(app)
      .delete(`/api/delete-tokens/${USER1_ID}`)
    expect(res.statusCode).toBe(403)

    // test failure (wrong user id)
    res = await appRequest(app)
      .delete('/api/delete-tokens/0')
    expect(res.statusCode).toBe(500)
  })
})

describe('POST /api/sign-in/:type', () => {
  it('should sign in', async () => {
    // F-SEC-7: a self-signup account that has not verified its
    // email cannot sign in — the same generic 204 as every other
    // sign-in failure, so nothing about the account leaks.
    const unverified = await User.findById(USER1_ID)
    unverified!.verified = false
    await unverified?.save()
    let refused = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send({ email: USER1_EMAIL, password: USER1_PASSWORD })
    expect(refused.statusCode).toBe(204)
    unverified!.verified = true
    await unverified?.save()

    // test success
    const payload: bookcarsTypes.SignInPayload = {
      email: USER1_EMAIL,
      password: USER1_PASSWORD,
    }
    let res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const cookies = res.headers['set-cookie'] as unknown as string[]
    expect(cookies.length).toBeGreaterThan(1)
    const token = testHelper.getToken(cookies[1])
    expect(token).toBeDefined()

    // test failure (email not found) — R21: malformed sign-in
    // bodies answer the same generic 204 as a wrong password.
    payload.email = ''
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(204)
    payload.email = USER1_EMAIL

    // test success (wrong password)
    payload.password = 'wrong-password'
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (not authorized)
    payload.password = USER1_PASSWORD
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (stayConnected)
    payload.stayConnected = true
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (mobile)
    payload.stayConnected = false
    payload.mobile = true
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test failure (wrong email) — same generic 204 (R21).
    payload.email = 'unknown'
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(204)
  })
})

describe('R13-SEC-03 — per-account sign-in throttling / lockout', () => {
  const LOCKOUT_EMAIL = `${testHelper.getName('lockout')}@test.bookcars.ma`
  const LOCKOUT_PASSWORD = 'Un1tTest5'
  let lockoutUserId = ''

  beforeAll(async () => {
    const passwordHash = await authHelper.hashPassword(LOCKOUT_PASSWORD)
    const user = await User.create({
      fullName: 'lockout-user',
      email: LOCKOUT_EMAIL,
      language: testHelper.LANGUAGE,
      password: passwordHash,
      type: bookcarsTypes.UserType.User,
      active: true,
      verified: true,
    })
    lockoutUserId = user._id.toString()
  })

  afterAll(async () => {
    await User.deleteOne({ _id: lockoutUserId })
  })

  const signIn = (email: string, password: string) =>
    appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send({ email, password } as bookcarsTypes.SignInPayload)

  const throttleOf = async (id: string) => {
    const row = await User.findById(id).select('failedSignInAttempts signInLockedUntil').lean()
    return { attempts: row?.failedSignInAttempts || 0, lockedUntil: row?.signInLockedUntil }
  }

  it('locks the account after 5 wrong passwords and refuses even the correct one until expiry', async () => {
    for (let i = 1; i <= 5; i++) {
      const res = await signIn(LOCKOUT_EMAIL, 'wrong-password')
      expect(res.statusCode).toBe(204)
      const { attempts } = await throttleOf(lockoutUserId)
      expect(attempts).toBe(i)
    }
    const { lockedUntil } = await throttleOf(lockoutUserId)
    expect(lockedUntil).toBeTruthy()
    expect(new Date(lockedUntil as Date).getTime()).toBeGreaterThan(Date.now())

    // 6th attempt, correct password: still 204 while locked.
    const locked = await signIn(LOCKOUT_EMAIL, LOCKOUT_PASSWORD)
    expect(locked.statusCode).toBe(204)

    // After expiry the correct password works again.
    await User.updateOne({ _id: lockoutUserId }, { $set: { signInLockedUntil: new Date(Date.now() - 1000) } })
    const ok = await signIn(LOCKOUT_EMAIL, LOCKOUT_PASSWORD)
    expect(ok.statusCode).toBe(200)

    // A successful sign-in resets the counter to 0.
    const { attempts, lockedUntil: cleared } = await throttleOf(lockoutUserId)
    expect(attempts).toBe(0)
    expect(cleared).toBeFalsy()
  })

  it('a successful sign-in resets the counter, and a wrong password for one account never affects another', async () => {
    // One wrong password, then a correct one: counter back to 0.
    expect((await signIn(LOCKOUT_EMAIL, 'wrong-password')).statusCode).toBe(204)
    expect((await throttleOf(lockoutUserId)).attempts).toBe(1)
    expect((await signIn(LOCKOUT_EMAIL, LOCKOUT_PASSWORD)).statusCode).toBe(200)
    expect((await throttleOf(lockoutUserId)).attempts).toBe(0)

    // A wrong password for USER1 does not touch the lockout account.
    expect((await signIn(USER1_EMAIL, 'wrong-password')).statusCode).toBe(204)
    expect((await throttleOf(lockoutUserId)).attempts).toBe(0)
    expect((await throttleOf(USER1_ID)).attempts).toBeGreaterThanOrEqual(1)
  })
})

describe('POST /api/social-sign-in/:type', () => {
  it('should sign in', async () => {
    // test failure (google)
    const payload: bookcarsTypes.SignInPayload = {
      email: USER1_EMAIL,
      socialSignInType: bookcarsTypes.SocialSignInType.Google,
      accessToken: testHelper.GetRandromObjectIdAsString(),
    }
    let res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)

    // test failure (facebook)
    payload.socialSignInType = bookcarsTypes.SocialSignInType.Facebook
    res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)

    // test failure (apple)
    payload.socialSignInType = bookcarsTypes.SocialSignInType.Apple
    res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)

    await jest.isolateModulesAsync(async () => {
      jest.unstable_mockModule('axios', () => ({
        default: {
          create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
          get: jest.fn(() => Promise.resolve({ data: { success: true } })),
        },
      }))
      const realHelper = await import('../src/utils/authHelper.js')
      jest.unstable_mockModule('../src/utils/authHelper.js', () => ({
        validateAccessToken: jest.fn(() => Promise.resolve(true)),
        encryptJWT: jest.fn(realHelper.encryptJWT),
        decryptJWT: jest.fn(realHelper.decryptJWT),
        isAdmin: jest.fn(realHelper.isAdmin),
        isFrontend: jest.fn(realHelper.isFrontend),
        hashPassword: jest.fn(realHelper.hashPassword)
      }))
      jest.resetModules()
      const env = await import('../src/config/env.config.js')
      const newApp = (await import('../src/app.js')).default
      const dbh = await import('../src/utils/databaseHelper.js')

      await dbh.close()
      await dbh.connect(env.DB_URI, false, false)
      // test success (mobile)
      payload.mobile = true
      res = await appRequest(newApp)
        .post('/api/social-sign-in')
        .send(payload)
      expect(res.statusCode).toBe(200)

      // test success (mobile stay connected)
      payload.mobile = true
      payload.stayConnected = true
      res = await appRequest(newApp)
        .post('/api/social-sign-in')
        .send(payload)
      expect(res.statusCode).toBe(200)

      // test success (mobile new user)
      payload.email = testHelper.GetRandomEmail()
      payload.fullName = 'Random user'
      res = await appRequest(newApp)
        .post('/api/social-sign-in')
        .send(payload)
      expect(res.statusCode).toBe(200)
      await User.deleteOne({ email: payload.email })
      payload.mobile = false
      await dbh.close()
    })

    // test failure (no email)
    payload.email = undefined
    res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)

    // test failure (email not valid)
    payload.email = 'not-valid-email'
    res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)
    payload.email = USER1_EMAIL

    // test failure (no socialSignInType)
    payload.socialSignInType = undefined
    res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)
    payload.socialSignInType = bookcarsTypes.SocialSignInType.Google

    // test failure (no accessToken)
    payload.accessToken = undefined
    res = await appRequest(app)
      .post('/api/social-sign-in')
      .send(payload)
    expect(res.statusCode).toBe(500)
    payload.accessToken = testHelper.GetRandromObjectIdAsString()

    // test failure (no payload)
    res = await appRequest(app)
      .post('/api/social-sign-in')
    expect(res.statusCode).toBe(500)

    // test success (web httpOnly cookie mock)
    await jest.isolateModulesAsync(async () => {
      jest.unstable_mockModule('axios', () => ({
        default: {
          create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
          get: jest.fn(() => Promise.resolve({ data: { success: true } })),
        },
      }))
      const realHelper = await import('../src/utils/authHelper.js')
      jest.unstable_mockModule('../src/utils/authHelper.js', () => ({
        validateAccessToken: jest.fn(() => Promise.resolve(true)),
        encryptJWT: jest.fn(realHelper.encryptJWT),
        decryptJWT: jest.fn(realHelper.decryptJWT),
        isAdmin: jest.fn(realHelper.isAdmin),
        isFrontend: jest.fn(realHelper.isFrontend),
        getAuthCookieName: jest.fn(realHelper.getAuthCookieName),
        hashPassword: jest.fn(realHelper.hashPassword),
      }))
      jest.resetModules()
      const env = await import('../src/config/env.config.js')
      const newApp = (await import('../src/app.js')).default
      const dbh = await import('../src/utils/databaseHelper.js')

      await dbh.close()
      await dbh.connect(env.DB_URI, false, false)

      const payload: bookcarsTypes.SignInPayload = {
        email: USER1_EMAIL,
        socialSignInType: bookcarsTypes.SocialSignInType.Google,
        accessToken: testHelper.GetRandromObjectIdAsString(),
      }

      res = await appRequest(newApp)
        .post('/api/social-sign-in')
        .send(payload)
      expect(res.statusCode).toBe(200)

      await dbh.close()
    })
  })
})

describe('POST /api/sign-out', () => {
  it('should sign out', async () => {
    // test success
    const res = await appRequest(app)
      .post('/api/sign-out')
      .set('Cookie', [`${env.X_ACCESS_TOKEN}=${nanoid()};`])
    expect(res.statusCode).toBe(200)
    const cookies = res.headers['set-cookie'] as unknown as string[]
    expect(cookies.length).toBe(1)
    expect(cookies[0]).toContain(`${env.X_ACCESS_TOKEN}=;`)
  })
})

describe('POST /api/create-push-token/:userId/:token', () => {
  it('should create push token', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let pushToken = nanoid()
    let res = await appRequest(app)
      .post(`/api/create-push-token/${USER1_ID}/${pushToken}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    let pushNotifiation = await PushToken.findOne({ user: USER1_ID, token: pushToken })
    expect(pushNotifiation).not.toBeNull()

    // GH-23 - re-registration upserts: the second token replaces the first.
    pushToken = nanoid()
    res = await appRequest(app)
      .post(`/api/create-push-token/${USER1_ID}/${pushToken}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    pushNotifiation = await PushToken.findOne({ user: USER1_ID, token: pushToken })
    expect(pushNotifiation).not.toBeNull()
    expect(pushNotifiation?.consecutiveFailures || 0).toBe(0)

    // test failure (wrong user id)
    res = await appRequest(app)
      .post(`/api/create-push-token/0/${pushToken}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)
  })
})

describe('GET /api/push-token/:userId', () => {
  it('should get push token', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .get(`/api/push-token/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(1)

    // test success (user not found)
    res = await appRequest(app)
      .get(`/api/push-token/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test success (wrong user id)
    res = await appRequest(app)
      .get('/api/push-token/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-push-token/:userId', () => {
  it('should delete push token', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let pushNotifiations = await PushToken.find({ user: USER1_ID })
    expect(pushNotifiations.length).toBeGreaterThan(0)
    let res = await appRequest(app)
      .post(`/api/delete-push-token/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    pushNotifiations = await PushToken.find({ user: USER1_ID })
    expect(pushNotifiations.length).toBe(0)

    // test failure (wrong user id)
    res = await appRequest(app)
      .post('/api/delete-push-token/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)
  })
})

describe('POST /api/validate-email', () => {
  it('returns the same response for existing and missing valid email addresses', async () => {
    const existingPayload: bookcarsTypes.ValidateEmailPayload = {
      email: USER1_EMAIL,
    }
    const existing = await appRequest(app)
      .post('/api/validate-email')
      .send(existingPayload)

    const missing = await appRequest(app)
      .post('/api/validate-email')
      .send({ email: testHelper.GetRandomEmail() })
    expect(existing.statusCode).toBe(200)
    expect(missing.statusCode).toBe(existing.statusCode)
    expect(missing.text).toBe(existing.text)

    const malformed = await appRequest(app)
      .post('/api/validate-email')
      .send({ email: 'unknown' })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.text).not.toContain(USER1_EMAIL)
  })
})

describe('POST /api/validate-access-token', () => {
  it('should validate access token', async () => {
    let token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .post('/api/validate-access-token')
      .set(env.X_ACCESS_TOKEN, token)

    expect(res.statusCode).toBe(200)

    // test failure (unauthorized)
    res = await appRequest(app)
      .post('/api/validate-access-token')
      .set(env.X_ACCESS_TOKEN, nanoid())
    expect(res.statusCode).toBe(401)

    // test failure (user not found)
    const payload: authHelper.SessionData = { id: testHelper.GetRandromObjectIdAsString() }
    token = await authHelper.encryptJWT(payload, true)
    res = await appRequest(app)
      .post('/api/validate-access-token')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(401)

    // test failure (forbidden)
    await testHelper.signout(token)
    res = await appRequest(app)
      .post('/api/validate-access-token')
    expect(res.statusCode).toBe(403)
  })
})

describe('POST /api/update-user', () => {
  it('should update user', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const payload: bookcarsTypes.UpdateUserPayload = {
      _id: USER1_ID,
      fullName: 'user1-1',
      birthDate: new Date(1993, 5, 25),
      phone: '0609090908',
      location: 'location1-1',
      bio: 'bio1-1',
      type: bookcarsTypes.UserType.Supplier,
      payLater: false,
      minimumRentalDays: 3,
      licenseRequired: true,
    }
    let res = await appRequest(app)
      .post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    let user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.type).toBe(bookcarsTypes.UserType.Supplier)
    expect(user?.fullName).toBe(payload.fullName)
    expect(user?.birthDate).toStrictEqual(payload.birthDate)
    expect(user?.phone).toBe(payload.phone)
    expect(user?.location).toBe(payload.location)
    expect(user?.bio).toBe(payload.bio)
    expect(user?.payLater).toBeFalsy()
    expect(user?.minimumRentalDays).toBe(3)
    expect(user?.licenseRequired).toBeTruthy()

    // test success
    const { fullName, payLater } = (user!)
    payload!.fullName = ''
    payload!.birthDate = undefined
    payload!.type = undefined
    payload.payLater = undefined
    res = await appRequest(app)
      .post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.type).toBe(bookcarsTypes.UserType.Supplier)
    expect(user?.fullName).toBe(fullName)
    expect(user?.birthDate).toBeUndefined()
    expect(user?.phone).toBe(payload.phone)
    expect(user?.location).toBe(payload.location)
    expect(user?.bio).toBe(payload.bio)
    expect(user?.payLater).toBe(payLater)

    // test success (user not found)
    payload._id = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (enableEmailNotifications)
    payload._id = USER1_ID
    payload.enableEmailNotifications = false
    payload.type = bookcarsTypes.UserType.User
    res = await appRequest(app)
      .post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.enableEmailNotifications).toBeFalsy()

    // test failure (wrong user id)
    payload._id = '0'
    res = await appRequest(app)
      .post('/api/update-user')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/update-email-notifications', () => {
  it('should update email notifications setting', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.enableEmailNotifications).toBeFalsy()
    const payload: bookcarsTypes.UpdateEmailNotificationsPayload = {
      _id: USER1_ID,
      enableEmailNotifications: true,
    }
    let res = await appRequest(app)
      .post('/api/update-email-notifications')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.enableEmailNotifications).toBeTruthy()

    // test success (user not found)
    payload._id = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .post('/api/update-email-notifications')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test failure (wrong user id)
    payload._id = '0'
    res = await appRequest(app)
      .post('/api/update-email-notifications')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/update-language', () => {
  it("should update user's language", async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.language).toBe(testHelper.LANGUAGE)
    const payload: bookcarsTypes.UpdateLanguagePayload = {
      id: USER1_ID,
      language: 'fr',
    }
    let res = await appRequest(app)
      .post('/api/update-language')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.language).toBe(payload.language)

    // test success (user not found)
    payload.id = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .post('/api/update-language')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test failure (wrong user id) — malformed id is a 400.
    payload.id = '0'
    res = await appRequest(app)
      .post('/api/update-language')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('GET /api/user/:id', () => {
  it('should get a user', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .get(`/api/user/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER1_EMAIL)

    // test success (user not found)
    res = await appRequest(app)
      .get(`/api/user/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test failure (wrong user id) — malformed id is a 400.
    res = await appRequest(app)
      .get('/api/user/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/create-avatar', () => {
  it("should create user's avatar", async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .post('/api/create-avatar')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR1_PATH)
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    const filePath = path.join(env.CDN_TEMP_USERS, filename)
    const avatarExists = await helper.pathExists(filePath)
    expect(avatarExists).toBeTruthy()
    await asyncFs.unlink(filePath)

    // test failure (image not attached)
    res = await appRequest(app)
      .post('/api/create-avatar')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)
  })
})

describe('POST /api/update-avatar/:userId', () => {
  it("should update user's avatar", async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .post(`/api/update-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR2_PATH)
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    // R34: original private, derivative public, no public original.
    let avatarExists = await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, filename))
    expect(avatarExists).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_USERS, filename.replace(/\.[^.]+$/, '_w192.webp')))).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_USERS, filename))).toBeFalsy()
    const user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.avatar).toBeDefined()
    expect(user?.avatar).not.toBeNull()

    // test success (avatar file not found)
    user!.avatar = `${nanoid()}.jpg`
    await user?.save()
    res = await appRequest(app)
      .post(`/api/update-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR2_PATH)
    expect(res.statusCode).toBe(200)
    avatarExists = await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, filename))
    expect(avatarExists).toBeTruthy()

    // test success (avatar not set)
    user!.avatar = undefined
    await user?.save()
    res = await appRequest(app)
      .post(`/api/update-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR2_PATH)
    expect(res.statusCode).toBe(200)
    avatarExists = await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, filename))
    expect(avatarExists).toBeTruthy()

    // test failure (avatar not attached)
    res = await appRequest(app)
      .post(`/api/update-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test failure (user not found) — the authorization guard
    // answers 403 for a missing target (no existence oracle, the
    // check-password R15 shape).
    res = await appRequest(app)
      .post(`/api/update-avatar/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR2_PATH)
    expect(res.statusCode).toBe(403)

    // test failure (wrong user id)
    res = await appRequest(app)
      .post('/api/update-avatar/0')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR2_PATH)
    expect(res.statusCode).toBe(400)

    // R13: a rejected upload must not destroy the current avatar.
    // Validation runs before any unlink, so the stored file and
    // the record survive both a bad extension and bad content.
    const sentinelAvatar = `r13-avatar-${nanoid()}.jpg`
    const sentinelAvatarPath = path.join(env.CDN_USERS, sentinelAvatar)
    await asyncFs.writeFile(sentinelAvatarPath, 'previous-avatar')
    const sentinelUser = await User.findById(USER1_ID)
    sentinelUser!.avatar = sentinelAvatar
    await sentinelUser!.save()
    for (const [name, body] of [['evil.txt', 'not an image'], ['evil.jpg', 'not an image']] as const) {
      res = await appRequest(app)
        .post(`/api/update-avatar/${USER1_ID}`)
        .set(env.X_ACCESS_TOKEN, token)
        .attach('image', Buffer.from(body), name)
      expect(res.statusCode).toBe(400)
      expect(await helper.pathExists(sentinelAvatarPath)).toBeTruthy()
      expect(await asyncFs.readFile(sentinelAvatarPath, 'utf8')).toBe('previous-avatar')
      expect((await User.findById(USER1_ID))?.avatar).toBe(sentinelAvatar)
    }
    // A valid replacement then unlinks the previous file.
    res = await appRequest(app)
      .post(`/api/update-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', AVATAR2_PATH)
    expect(res.statusCode).toBe(200)
    expect(await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, res.body as string))).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_USERS, (res.body as string).replace(/\.[^.]+$/, '_w192.webp')))).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_USERS, res.body as string))).toBeFalsy()
    expect(await helper.pathExists(sentinelAvatarPath)).toBeFalsy()
    expect((await User.findById(USER1_ID))?.avatar).toBe(res.body)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-avatar/:userId', () => {
  it("should delete user's avatar", async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.avatar).toBeDefined()
    expect(user?.avatar).not.toBeNull()
    const filePath = path.join(env.CDN_USERS_PRIVATE, user?.avatar as string)
    const derivativePath = path.join(env.CDN_USERS, (user?.avatar as string).replace(/\.[^.]+$/, '_w192.webp'))
    let avatarExists = await helper.pathExists(filePath)
    expect(avatarExists).toBeTruthy()
    expect(await helper.pathExists(derivativePath)).toBeTruthy()
    let res = await appRequest(app)
      .post(`/api/delete-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    avatarExists = await helper.pathExists(filePath)
    expect(avatarExists).toBeFalsy()
    expect(await helper.pathExists(derivativePath)).toBeFalsy()
    user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    expect(user?.avatar).toBeUndefined()

    // test success (avatar file not found)
    user!.avatar = `${nanoid()}.jpg`
    await user?.save()
    res = await appRequest(app)
      .post(`/api/delete-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (avatar not set)
    user!.avatar = undefined
    await user?.save()
    res = await appRequest(app)
      .post(`/api/delete-avatar/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test failure (user not found) — guard 403, no oracle.
    res = await appRequest(app)
      .post(`/api/delete-avatar/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(403)

    // test failure (wrong user id)
    res = await appRequest(app)
      .post('/api/delete-avatar/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-temp-avatar/:avatar', () => {
  it('should delete temporary avatar', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const tempAvatar = path.join(env.CDN_TEMP_USERS, AVATAR1)
    if (!(await helper.pathExists(tempAvatar))) {
      await asyncFs.copyFile(AVATAR1_PATH, tempAvatar)
    }
    let res = await appRequest(app)
      .post(`/api/delete-temp-avatar/${AVATAR1}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    const tempImageExists = await helper.pathExists(tempAvatar)
    expect(tempImageExists).toBeFalsy()

    // test failure (avatar file not found)
    res = await appRequest(app)
      .post('/api/delete-temp-avatar/unknown.jpg')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)
  })
})

describe('POST /api/change-password', () => {
  it('should change password', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (strict)
    const newPassword = `#${testHelper.PASSWORD}#`
    const payload: bookcarsTypes.ChangePasswordPayload = {
      _id: USER1_ID,
      password: USER1_PASSWORD,
      newPassword,
      strict: true,
    }
    let res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (not strict)
    payload.password = newPassword
    payload.newPassword = USER1_PASSWORD
    payload.strict = false
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (no password)
    payload.strict = true
    payload.password = ''
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (wrong password)
    payload.password = 'wrong-password'
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (user not found)
    payload._id = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (user's passowrd undefined)
    const user = await User.findById(USER1_ID)
    expect(user).not.toBeNull()
    const password = user?.password
    user!.password = undefined
    await user?.save()
    payload._id = USER1_ID
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)
    user!.password = password
    await user?.save()

    // test failure (wrong user id) — malformed id is a 400.
    payload._id = '0'
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('R13-INF-02 — forced password change on first login', () => {
  it('blocks sign-in for a flagged account until the password is changed, then lets it sign in', async () => {
    const adminToken = await testHelper.signinAsAdmin()
    const supplierName = testHelper.getSupplierName()
    const supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    // mustChangePassword lives on the schema, not on the env.User
    // interface (env.config.ts is another worker's file) — cast the
    // update, as r7-31 does for its create payloads.
    await User.updateOne({ _id: supplierId }, { $set: { mustChangePassword: true } } as any)

    // Correct password, flagged account: sign-in is refused with a
    // machine-readable code and no token is issued.
    let res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .send({ email: `${supplierName}@test.bookcars.ma`, password: testHelper.PASSWORD })
    expect(res.statusCode).toBe(403)
    expect(res.text).toContain('MUST_CHANGE_PASSWORD')
    expect(res.headers['set-cookie']).toBeUndefined()

    // A wrong password still answers the same 204 as any other
    // failure, so the flag does not leak.
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .send({ email: `${supplierName}@test.bookcars.ma`, password: 'WrongPass123' })
    expect(res.statusCode).toBe(204)

    // An admin changes the password; the flag clears with it.
    res = await appRequest(app)
      .post('/api/change-password')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ _id: supplierId, newPassword: 'NewPass123' })
    expect(res.statusCode).toBe(200)
    const updated = await User.findById(supplierId).lean()
    expect((updated as unknown as { mustChangePassword?: boolean }).mustChangePassword).toBeFalsy()

    // Sign-in with the new password now succeeds.
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .send({ email: `${supplierName}@test.bookcars.ma`, password: 'NewPass123' })
    expect(res.statusCode).toBe(200)

    await testHelper.deleteUser(supplierId)
    await testHelper.signout(adminToken)
  })

  it('leaves the existing live admin unaffected', async () => {
    const token = await testHelper.signinAsAdmin()
    const admin = await User.findOne({ email: testHelper.ADMIN_EMAIL }).lean()
    expect(admin).toBeTruthy()
    expect((admin as unknown as { mustChangePassword?: boolean }).mustChangePassword).toBeFalsy()
    await testHelper.signout(token)
  })
})

// R13-INF-02 — the seeded admin. setup.ts calls process.exit, so it
// cannot run in-process: the compiled script is spawned as a child
// process against the test database with a fresh BC_ADMIN_EMAIL, so
// the globalSetup admin is untouched. Only runs when the backend has
// been built (the repo's `npm test` builds first); skipped otherwise.
const SETUP_JS = path.join(__dirname, '../dist/src/setup/setup.js')
const execFileAsync = promisify(execFile)
const seededAdminDescribe = fs.existsSync(SETUP_JS) ? describe : describe.skip

seededAdminDescribe('R13-INF-02 — seeded admin gets a random one-time password', () => {
  it('seeds a missing admin with a random password and mustChangePassword set', async () => {
    const seedEmail = `${testHelper.getName('seeded-admin')}@test.bookcars.ma`

    // Wave D (B13): while an admin already exists under a different
    // email, setup must refuse to seed a second admin (a changed
    // BC_ADMIN_EMAIL must not leave two platform admins). The
    // globalSetup admin is present here, so this spawn must refuse.
    const refusal = await execFileAsync(process.execPath, [SETUP_JS], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, BC_ADMIN_EMAIL: seedEmail },
      timeout: 60000,
    })
    expect(`${refusal.stdout}\n${refusal.stderr}`).toMatch(/already exists under a different email/i)
    expect(await User.findOne({ email: seedEmail }).lean()).toBeNull()

    // With no admin present at all, seeding still works: park the
    // existing admin(s) as suppliers for the spawn, restore after.
    const parked = await User.find({ type: bookcarsTypes.UserType.Admin }).select('_id').lean()
    const parkedIds = parked.map((u) => u._id)
    await User.updateMany({ _id: { $in: parkedIds } }, { $set: { type: bookcarsTypes.UserType.Supplier } })
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [SETUP_JS], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, BC_ADMIN_EMAIL: seedEmail },
        timeout: 60000,
      })
      const output = `${stdout}\n${stderr}`
      // The one-time password is logged once at creation.
      const match = output.match(/one-time password:\s*(\S+)/i)
      expect(match).not.toBeNull()
      const oneTimePassword = (match as RegExpMatchArray)[1]

      const seeded = await User.findOne({ email: seedEmail }).lean()
      expect(seeded).not.toBeNull()
      expect((seeded as unknown as { mustChangePassword?: boolean }).mustChangePassword).toBe(true)
      // The password is random: it matches neither the old public
      // default nor the test password, and it matches the logged value.
      expect(await bcrypt.compare('B00kC4r5', seeded!.password as string)).toBe(false)
      expect(await bcrypt.compare(testHelper.PASSWORD, seeded!.password as string)).toBe(false)
      expect(await bcrypt.compare(oneTimePassword, seeded!.password as string)).toBe(true)

      // Sign-in with the one-time password is refused until the
      // password is changed.
      const res = await appRequest(app)
        .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
        .send({ email: seedEmail, password: oneTimePassword })
      expect(res.statusCode).toBe(403)
      expect(res.text).toContain('MUST_CHANGE_PASSWORD')

      await User.deleteOne({ _id: seeded!._id })
    } finally {
      await User.updateMany({ _id: { $in: parkedIds } }, { $set: { type: bookcarsTypes.UserType.Admin } })
    }
  })
})

describe('POST /api/check-password/:id', () => {
  it('should check password', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (good password)
    let res = await appRequest(app)
      .post(`/api/check-password/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ password: USER1_PASSWORD })
    expect(res.statusCode).toBe(200)

    // test success (wrong password)
    res = await appRequest(app)
      .post(`/api/check-password/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ password: 'wrong-password' })
    expect(res.statusCode).toBe(204)

    // test success (user's password undefined)
    res = await appRequest(app)
      .post(`/api/check-password/${USER2_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ password: 'some-password' })
    expect(res.statusCode).toBe(204)

    // test success (user not found) — R15: the authorization guard
    // answers 403 for a missing target (no existence oracle).
    res = await appRequest(app)
      .post(`/api/check-password/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ password: 'some-password' })
    expect(res.statusCode).toBe(403)

    // test failure (wrong user id)
    res = await appRequest(app)
      .post('/api/check-password/0')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ password: 'some-password' })
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })

  it('should not serve the removed GET variant (R13-SEC-02)', async () => {
    const token = await testHelper.signinAsAdmin()
    // The GET route (password in the URL path) was removed: no route
    // matches, so Express answers 404.
    const res = await appRequest(app)
      .get(`/api/check-password/${USER1_ID}/${encodeURIComponent(USER1_PASSWORD)}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(404)
    await testHelper.signout(token)
  })
})

describe('POST /api/users/:page/:size', () => {
  it('should get users', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (admin)
    const payload: bookcarsTypes.GetUsersBody = {
      user: testHelper.getAdminUserId(),
      types: [bookcarsTypes.UserType.Admin, bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.User],
    }
    let res = await appRequest(app)
      .post(`/api/users/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    // Deterministic rows at this point: seeded user + USER1 + the
    // forced-password supplier (admin excluded via payload.user).
    // The old >3 counted incidental rows from earlier tests.
    expect(res.body[0].resultData.length).toBeGreaterThanOrEqual(3)
    expect(res.body[0].resultData.map((u: { _id: string }) => u._id)).toContain(USER1_ID)

    // test success (user not set)
    payload.user = ''
    res = await appRequest(app)
      .post(`/api/users/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(3)

    // test failure (wrong page number) — R20: malformed
    // pagination is a 400, never a Mongo 500.
    res = await appRequest(app)
      .post(`/api/users/unknown/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('GET /api/has-password/:id', () => {
  it('should get users', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .get(`/api/has-password/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test failure (user not found) — guard 403, no oracle.
    res = await appRequest(app)
      .get(`/api/has-password/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(403)

    // test failure (wrong user id)
    res = await appRequest(app)
      .get('/api/has-password/wrong-id')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/create-license', () => {
  it('should create a license', async () => {
    // test success
    let res = await appRequest(app)
      .post('/api/create-license')
      .attach('file', LICENSE1_PATH)
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    const filePath = path.join(env.CDN_TEMP_LICENSES, filename)
    const licenseExists = await helper.pathExists(filePath)
    expect(licenseExists).toBeTruthy()
    await asyncFs.unlink(filePath)

    // test failure (file not sent) — caller's 400, never a 500.
    res = await appRequest(app)
      .post('/api/create-license')
    expect(res.statusCode).toBe(400)

    // test failure (filename not valid)
    const invalidContract = path.join(env.CDN_TEMP_LICENSES, `${nanoid()}`)
    await asyncFs.copyFile(LICENSE1_PATH, invalidContract)
    res = await appRequest(app)
      .post('/api/create-license')
      .attach('file', invalidContract)
    expect(res.statusCode).toBe(400)
    await asyncFs.unlink(invalidContract)
  })
})

describe('POST /api/update-license/:id', () => {
  it('should update a license', async () => {
    // A different signed-in customer cannot replace USER1's
    // licence (the old test used that foreign token for the
    // success cases and now correctly gets the guard's 403).
    const foreignToken = await testHelper.signinAsUser()
    const refused = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, foreignToken)
      .attach('file', LICENSE1_PATH)
    expect(refused.statusCode).toBe(403)
    await testHelper.signout(foreignToken)

    const token = await testHelper.signin(USER1_EMAIL, bookcarsTypes.AppType.Frontend)

    // test success (no initial license)
    let user = await User.findById(USER1_ID)
    let res = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', LICENSE1_PATH)
    expect(res.statusCode).toBe(200)
    let filename = res.body as string
    expect(filename).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_LICENSES, filename))).toBeTruthy()
    user = await User.findById(USER1_ID)
    expect(user).toBeTruthy()
    expect(user?.license).toBe(filename)

    // test success (initial license)
    res = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', LICENSE2_PATH)
    expect(res.statusCode).toBe(200)
    filename = res.body as string
    expect(filename).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_LICENSES, filename))).toBeTruthy()
    user = await User.findById(USER1_ID)
    expect(filename).toBe(user?.license)

    // test success (license file does not exist)
    user!.license = `${nanoid()}.pdf`
    await user?.save()
    res = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', LICENSE1_PATH)
    expect(res.statusCode).toBe(200)
    filename = res.body as string
    expect(filename).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_LICENSES, filename))).toBeTruthy()
    user = await User.findById(USER1_ID)
    expect(filename).toBe(user?.license)
    user!.license = filename
    await user?.save()

    // test failure (file not sent)
    res = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test failure (filename not valid)
    const invalidContract = path.join(env.CDN_TEMP_LICENSES, `${nanoid()}`)
    await asyncFs.copyFile(LICENSE1_PATH, invalidContract)
    res = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', invalidContract)
    expect(res.statusCode).toBe(400)
    await asyncFs.unlink(invalidContract)

    // test failure (user not found) — guard 403, no oracle.
    res = await appRequest(app)
      .post(`/api/update-license/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', LICENSE1_PATH)
    expect(res.statusCode).toBe(403)

    // test failure (user id not valid)
    res = await appRequest(app)
      .post('/api/update-license/0')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', LICENSE1_PATH)
    expect(res.statusCode).toBe(400)

    // R13: a rejected upload must not destroy the current licence
    // (the operator verifies the driver from this file). Validation
    // runs before any unlink, so the stored file and the record
    // survive both a bad extension and bad content.
    const sentinelLicense = `r13-license-${nanoid()}.pdf`
    const sentinelLicensePath = path.join(env.CDN_LICENSES, sentinelLicense)
    await asyncFs.writeFile(sentinelLicensePath, 'previous-license')
    const sentinelUser = await User.findById(USER1_ID)
    sentinelUser!.license = sentinelLicense
    await sentinelUser!.save()
    for (const [name, body] of [['evil.txt', 'not a license'], ['evil.pdf', 'not a license']] as const) {
      res = await appRequest(app)
        .post(`/api/update-license/${USER1_ID}`)
        .set(env.X_ACCESS_TOKEN, token)
        .attach('file', Buffer.from(body), name)
      expect(res.statusCode).toBe(400)
      expect(await helper.pathExists(sentinelLicensePath)).toBeTruthy()
      expect(await asyncFs.readFile(sentinelLicensePath, 'utf8')).toBe('previous-license')
      expect((await User.findById(USER1_ID))?.license).toBe(sentinelLicense)
    }
    // A valid replacement then unlinks the previous file.
    res = await appRequest(app)
      .post(`/api/update-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', LICENSE1_PATH)
    expect(res.statusCode).toBe(200)
    expect(await helper.pathExists(path.join(env.CDN_LICENSES, res.body as string))).toBeTruthy()
    expect(await helper.pathExists(sentinelLicensePath)).toBeFalsy()
    expect((await User.findById(USER1_ID))?.license).toBe(res.body)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-license/:id', () => {
  it('should delete a license', async () => {
    // Self-service: the licence owner deletes its own licence
    // (a foreign customer's token is refused, pinned above).
    const token = await testHelper.signin(USER1_EMAIL, bookcarsTypes.AppType.Frontend)

    // test success
    let user = await User.findById(USER1_ID)
    expect(user).toBeTruthy()
    expect(user?.license).toBeTruthy()
    const filename = user?.license as string
    let imageExists = await helper.pathExists(path.join(env.CDN_LICENSES, filename))
    expect(imageExists).toBeTruthy()
    let res = await appRequest(app)
      .post(`/api/delete-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    imageExists = await helper.pathExists(path.join(env.CDN_LICENSES, filename))
    expect(imageExists).toBeFalsy()
    user = await User.findById(USER1_ID)
    expect(user?.license).toBeFalsy()

    // test success (no license)
    user = await User.findById(USER1_ID)
    expect(user).toBeTruthy()
    user!.license = undefined
    await user!.save()
    res = await appRequest(app)
      .post(`/api/delete-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (license with no file)
    user = await User.findById(USER1_ID)
    expect(user).toBeTruthy()
    user!.license = null
    await user!.save()
    res = await appRequest(app)
      .post(`/api/delete-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (license with file not found)
    user = await User.findById(USER1_ID)
    expect(user).toBeTruthy()
    user!.license = `${nanoid()}.pdf`
    await user!.save()
    res = await appRequest(app)
      .post(`/api/delete-license/${USER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test failure (user not found) — guard 403, no oracle.
    res = await appRequest(app)
      .post(`/api/delete-license/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(403)

    // test failure (user id not valid)
    res = await appRequest(app)
      .post('/api/delete-license/invalid-id')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-temp-license/:image', () => {
  it('should delete a temporary license', async () => {
    // Temp licences are signed capability filenames (Wave 2):
    // only the bearer of the capability name create-license
    // returned may delete the file. A plain filename is refused.
    const createRes = await appRequest(app)
      .post('/api/create-license')
      .attach('file', LICENSE1_PATH)
    expect(createRes.statusCode).toBe(200)
    const capability = createRes.body as string
    const tempImage = path.join(env.CDN_TEMP_LICENSES, capability)
    expect(await helper.pathExists(tempImage)).toBeTruthy()

    // test success (capability file exists)
    let res = await appRequest(app)
      .post(`/api/delete-temp-license/${encodeURIComponent(capability)}`)
    expect(res.statusCode).toBe(200)
    expect(await helper.pathExists(tempImage)).toBeFalsy()

    // test failure (plain filename is not a capability)
    res = await appRequest(app)
      .post(`/api/delete-temp-license/${LICENSE1}`)
    expect(res.statusCode).toBe(403)

    // test failure (unknown plain filename)
    res = await appRequest(app)
      .post('/api/delete-temp-license/unknown.pdf')
    expect(res.statusCode).toBe(403)
  })
})

describe('POST /api/delete-users', () => {
  it('should delete users', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const supplierName1 = testHelper.getSupplierName()
    const supplier1Id = await testHelper.createSupplier(`${supplierName1}@test.bookcars.ma`, supplierName1)
    const supplierName2 = testHelper.getSupplierName()
    const supplier2Id = await testHelper.createSupplier(`${supplierName2}@test.bookcars.ma`, supplierName1)
    const supplier2 = await User.findById(supplier2Id)
    supplier2!.contracts = [
      { language: 'en', file: null },
      { language: 'fr', file: `${nanoid()}.pdf` },
    ]
    await supplier2?.save()
    // ADMIN_ID is never set (admin-sign-up is skipped) — sending
    // it put a null in the ids array and the endpoint correctly
    // answered 400 'Invalid user ids'.
    let payload: string[] = [USER1_ID, USER2_ID, supplier1Id, supplier2Id]
    const user1 = await User.findById(USER1_ID)
    user1!.avatar = `${nanoid()}.jpg`
    user1!.license = `${nanoid()}.pdf`
    await user1?.save()
    const user2 = await User.findById(USER2_ID)
    const licenseFilename = `${user2!._id.toString()}.pdf`
    const license = path.join(env.CDN_LICENSES, licenseFilename)
    if (!(await helper.pathExists(license))) {
      await asyncFs.copyFile(LICENSE1_PATH, license)
    }
    user2!.license = licenseFilename
    await user2?.save()

    let users = await User.find({ _id: { $in: payload } })
    expect(users.length).toBe(4)
    // GA-PAR-22 FIX22 (F1): a live client cannot be purged — trash
    // both clients first (the bulk-guard test below does the same).
    await User.updateMany({ _id: { $in: [USER1_ID, USER2_ID] } }, { deletedAt: new Date() })
    let res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    users = await User.find({ _id: { $in: payload } })
    expect(users.length).toBe(0)

    // test success (user not found)
    payload = [testHelper.GetRandromObjectIdAsString()]
    res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (full data)
    const supplierName = testHelper.getSupplierName()
    const supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    const locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')
    const imageName = 'bmw-x1.jpg'
    const imagePath = path.join(__dirname, `./img/${imageName}`)
    const image = path.join(env.CDN_CARS, imageName)
    if (!(await helper.pathExists(image))) {
      await asyncFs.copyFile(imagePath, image)
    }
    let car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: imageName,
      seats: 5,
      doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1,
      cancellation: 0,
      amendments: 0,
      theftProtection: 9,
      collisionDamageWaiver: 12,
      fullInsurance: 20,
      additionalDriver: 20,
      range: bookcarsTypes.CarRange.Midi,
    })
    await car.save()
    car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: undefined,
      seats: 5,
      doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1,
      cancellation: 0,
      amendments: 0,
      theftProtection: 9,
      collisionDamageWaiver: 12,
      fullInsurance: 20,
      additionalDriver: 20,
      range: bookcarsTypes.CarRange.Midi,
    })
    await car.save()
    car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: `${nanoid()}.jpg`,
      seats: 5,
      doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1,
      cancellation: 0,
      amendments: 0,
      theftProtection: 9,
      collisionDamageWaiver: 12,
      fullInsurance: 20,
      additionalDriver: 20,
      range: bookcarsTypes.CarRange.Midi,
    })
    await car.save()
    const additionalDriver = new AdditionalDriver({
      email: testHelper.GetRandomEmail(),
      fullName: 'additional-driver',
      phone: '0601010101',
      birthDate: new Date(1990, 2, 3),
    })
    await additionalDriver.save()
    const booking = new Booking({
      supplier: supplierId,
      car: car._id,
      driver: USER1_ID,
      pickupLocation: locationId,
      dropOffLocation: locationId,
      from: new Date(2024, 2, 1),
      to: new Date(1990, 2, 4),
      status: bookcarsTypes.BookingStatus.Pending,
      cancellation: true,
      amendments: true,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      price: 312,
      additionalDriver: true,
      _additionalDriver: additionalDriver._id,
    })
    await booking.save()
    payload = [supplierId]
    // R13-DATA-01 — the supplier still has a booking, so the whole
    // batch is refused with 409 and nothing is deleted.
    res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_BOOKING')
    expect(await User.findById(supplierId)).not.toBeNull()
    expect(await Booking.findById(booking._id)).not.toBeNull()
    // Once the booking (and its additional driver, which the cascade
    // finds through the booking) is gone, the delete succeeds.
    await Booking.deleteOne({ _id: booking._id })
    await AdditionalDriver.deleteOne({ _id: additionalDriver._id })
    res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const ad = await AdditionalDriver.findById(additionalDriver._id)
    expect(ad).toBeNull()
    const b = await Booking.findById(booking._id)
    expect(b).toBeNull()
    const c = await Car.findById(car._id)
    expect(c).toBeNull()
    const s = await User.findById(supplierId)
    expect(s).toBeNull()
    expect(await helper.pathExists(image)).toBeFalsy()
    testHelper.deleteLocation(locationId)

    // test failure (no payload)
    res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })

  it('blocks the whole batch when a supplier has bookings (R13-DATA-01)', async () => {
    const token = await testHelper.signinAsAdmin()
    const supplierName = testHelper.getSupplierName()
    const supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    const locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')
    const userId = await testHelper.createUser({ email: testHelper.GetRandomEmail(), fullName: 'bulk-guard-user' })
    const car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: undefined,
      seats: 5,
      doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1,
      cancellation: 0,
      amendments: 0,
      theftProtection: 9,
      collisionDamageWaiver: 12,
      fullInsurance: 20,
      additionalDriver: 20,
      range: bookcarsTypes.CarRange.Midi,
    })
    await car.save()
    const booking = new Booking({
      supplier: supplierId,
      car: car._id,
      driver: userId,
      pickupLocation: locationId,
      dropOffLocation: locationId,
      from: new Date(2024, 2, 1),
      to: new Date(1990, 2, 4),
      status: bookcarsTypes.BookingStatus.Pending,
      cancellation: true,
      amendments: true,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      price: 312,
    })
    await booking.save()

    // The blocked supplier blocks the whole batch: nothing is deleted.
    let res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send([supplierId, userId])
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_BOOKING')
    expect(await User.findById(supplierId)).not.toBeNull()
    expect(await User.findById(userId)).not.toBeNull()
    expect(await Booking.findById(booking._id)).not.toBeNull()

    // Once the booking is gone the batch deletes. The driver is a
    // plain client, so FIX22 (F1) requires it trashed before the
    // bulk purge can delete it — trash it first, then the batch
    // deletes both the supplier and the driver.
    await Booking.deleteOne({ _id: booking._id })
    await User.updateOne({ _id: userId }, { deletedAt: new Date() })
    res = await appRequest(app)
      .post('/api/delete-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send([supplierId, userId])
    expect(res.statusCode).toBe(200)
    expect(await User.findById(supplierId)).toBeNull()
    expect(await User.findById(userId)).toBeNull()
    expect(await Car.findById(car._id)).toBeNull()
    await testHelper.deleteLocation(locationId)

    await testHelper.signout(token)
  })
})

describe('POST /api/verify-recaptcha/:token/:ip', () => {
  it('should verify reCAPTCHA', async () => {
    // The gate harness deletes BC_RECAPTCHA_SECRET; the endpoint now
    // fails closed (503) without a configured secret, so provide a
    // dummy-but-wellformed one for the isolated app imports below
    // (siteverify itself is mocked; the value is never sent anywhere).
    const prevRecaptchaSecret = process.env.BC_RECAPTCHA_SECRET
    process.env.BC_RECAPTCHA_SECRET = 'r15-dummy-recaptcha-secret-0123456789abcdef'
    const ip = '127.0.0.1'
    const recaptchaToken = 'xxxxxxxxxxxxx'

    const mockSiteVerify = (data: unknown) => {
      jest.unstable_mockModule('axios', () => ({
        default: {
          create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
          post: jest.fn(() => Promise.resolve({ data })),
        },
      }))
      jest.resetModules()
    }
    const mockSiteVerifyError = () => {
      jest.unstable_mockModule('axios', () => ({
        default: {
          create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
          post: jest.fn(() => Promise.reject(new Error('mock error'))),
        },
      }))
      jest.resetModules()
    }
    const postVerify = async (token: string) => {
      let statusCode = 0
      await jest.isolateModulesAsync(async () => {
        const newApp = (await import('../src/app.js')).default

        const res = await appRequest(newApp)
          .post(`/api/verify-recaptcha/${token}/${ip}`)
        statusCode = res.statusCode
      })
      return statusCode
    }

    // test success (valid token, action submit, score above the minimum)
    mockSiteVerify({ success: true, action: 'submit', score: 0.9 })
    expect(await postVerify(recaptchaToken)).toBe(200)

    // test failure (valid token, score below the minimum)
    mockSiteVerify({ success: true, action: 'submit', score: 0.1 })
    expect(await postVerify(recaptchaToken)).toBe(204)

    // test failure (valid token, wrong action)
    mockSiteVerify({ success: true, action: 'login', score: 0.9 })
    expect(await postVerify(recaptchaToken)).toBe(204)

    // test failure (not valid)
    mockSiteVerify({ success: false, action: 'submit', score: 0.9 })
    expect(await postVerify(recaptchaToken)).toBe(204)

    // test failure (verification service error)
    mockSiteVerifyError()
    expect(await postVerify(recaptchaToken)).toBe(503)

    // test failure (token too long)
    mockSiteVerify({ success: true, action: 'submit', score: 0.9 })
    expect(await postVerify('x'.repeat(4097))).toBe(400)

    if (prevRecaptchaSecret === undefined) {
      delete process.env.BC_RECAPTCHA_SECRET
    } else {
      process.env.BC_RECAPTCHA_SECRET = prevRecaptchaSecret
    }
  })
})

describe('POST /api/send-email', () => {
  it('should send an email', async () => {
    // R13-SEC-01 follow-up: the ROB-01 resend test registers a
    // rejecting mailHelper mock that leaks to later tests in this
    // file — register a resolving mock here so the success cases
    // use a working mailer regardless of test order.
    jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
      sendMail: jest.fn(async () => ({ messageId: 'send-email-test-message-id' })),
    }))
    // test success (contact form)
    const payload: bookcarsTypes.SendEmailPayload = {
      from: 'no-reply@bookcars.ma',
      to: 'test@test.com',
      subject: 'test',
      message: 'test message',
      isContactForm: true,
    }
    // The F1 runner loads backend/.env.docker into the jest env, where
    // BC_RECAPTCHA_SECRET is a configured non-placeholder secret, so
    // RECAPTCHA_REQUIRED is true at app import and the gate is on: the
    // success cases must send a token the mocked siteverify accepts.
    // Same axios.post mock + re-import pattern as the gate test below —
    // the shared top-level app cannot be re-mocked per case. (With the
    // gate off, e.g. a placeholder secret, the token is simply ignored
    // and the same assertions still hold.)
    const mockSiteVerify = (data: unknown) => {
      jest.unstable_mockModule('axios', () => ({
        default: {
          create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
          post: jest.fn(() => Promise.resolve({ data })),
        },
      }))
      jest.resetModules()
    }
    const postSendEmail = async (body: bookcarsTypes.SendEmailPayload) => {
      let statusCode = 0
      await jest.isolateModulesAsync(async () => {
        const newApp = (await import('../src/app.js')).default

        const res = await appRequest(newApp)
          .post('/api/send-email')
          .set('Origin', env.FRONTEND_HOST)
          .send(body)
        statusCode = res.statusCode
      })
      return statusCode
    }

    mockSiteVerify({ success: true, action: 'submit', score: 0.9 })
    expect(await postSendEmail({ ...payload, recaptchaToken: 'valid-token' })).toBe(200)

    // test success (newsletter form)
    payload.isContactForm = false
    payload.message = ''
    mockSiteVerify({ success: true, action: 'submit', score: 0.9 })
    expect(await postSendEmail({ ...payload, recaptchaToken: 'valid-token' })).toBe(200)

    // test failure (no Origin) — clean 403 denial (F-SEC-4),
    // never a 500.
    let res = await appRequest(app)
      .post('/api/send-email')
      .send(payload)
    expect(res.statusCode).toBe(403)

    // test failure (Not allowed by CORS)
    res = await appRequest(app)
      .post('/api/send-email')
      .set('Origin', 'https://unknown.com')
      .send(payload)
    expect(res.statusCode).toBe(403)
  })

  it('should enforce server-side reCAPTCHA when required', async () => {
    // Force RECAPTCHA_REQUIRED on the re-imported app. Provider-
    // disabled mode (BC_RECAPTCHA_ENABLED=false in .env.example)
    // keeps the gate off no matter the secret, and a secret under
    // 30 chars never counts as configured — the old setup set only
    // a short secret, so the gate stayed off and a tokenless post
    // correctly answered 200. Set both, restore both.
    const prevSecret = process.env.BC_RECAPTCHA_SECRET
    const prevEnabled = process.env.BC_RECAPTCHA_ENABLED
    process.env.BC_RECAPTCHA_ENABLED = 'true'
    process.env.BC_RECAPTCHA_SECRET = 'r10-user-test-recaptcha-secret-0123456789'
    try {
      const payload: bookcarsTypes.SendEmailPayload = {
        from: 'no-reply@bookcars.ma',
        to: 'test@test.com',
        subject: 'test',
        message: 'test message',
        isContactForm: true,
      }

      // R13-SEC-01 follow-up: same leaked rejecting mailHelper mock
      // as in 'should send an email' — register a resolving mock
      // here so the success case uses a working mailer.
      jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
        sendMail: jest.fn(async () => ({ messageId: 'send-email-test-message-id' })),
      }))

      const mockSiteVerify = (data: unknown) => {
        jest.unstable_mockModule('axios', () => ({
          default: {
            create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
            post: jest.fn(() => Promise.resolve({ data })),
          },
        }))
        jest.resetModules()
      }
      const mockSiteVerifyError = () => {
        jest.unstable_mockModule('axios', () => ({
          default: {
            create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
            post: jest.fn(() => Promise.reject(new Error('mock error'))),
          },
        }))
        jest.resetModules()
      }
      const postSendEmail = async (body: bookcarsTypes.SendEmailPayload) => {
        let statusCode = 0
        await jest.isolateModulesAsync(async () => {
          const newApp = (await import('../src/app.js')).default

          const res = await appRequest(newApp)
            .post('/api/send-email')
            .set('Origin', env.FRONTEND_HOST)
            .send(body)
          statusCode = res.statusCode
        })
        return statusCode
      }

      // test failure (no reCAPTCHA token)
      mockSiteVerify({ success: true, action: 'submit', score: 0.9 })
      expect(await postSendEmail(payload)).toBe(400)

      // test success (valid token, score above the minimum)
      mockSiteVerify({ success: true, action: 'submit', score: 0.9 })
      expect(await postSendEmail({ ...payload, recaptchaToken: 'valid-token' })).toBe(200)

      // test failure (valid token, score below the minimum)
      mockSiteVerify({ success: true, action: 'submit', score: 0.1 })
      expect(await postSendEmail({ ...payload, recaptchaToken: 'low-score-token' })).toBe(400)

      // test failure (verification service error)
      mockSiteVerifyError()
      expect(await postSendEmail({ ...payload, recaptchaToken: 'valid-token' })).toBe(503)
    } finally {
      if (prevSecret === undefined) {
        delete process.env.BC_RECAPTCHA_SECRET
      } else {
        process.env.BC_RECAPTCHA_SECRET = prevSecret
      }
      if (prevEnabled === undefined) {
        delete process.env.BC_RECAPTCHA_ENABLED
      } else {
        process.env.BC_RECAPTCHA_ENABLED = prevEnabled
      }
    }
  })

  it('should ignore body.to and always mail the site inbox (R13-SEC-01)', async () => {
    // The open endpoint used to take `to` verbatim from the body, which
    // made it a mail relay. The recipient is now server-side only. All
    // four posts run in one isolated app import so the mocked sendMail
    // is a single mock instance across the cases.
    // The mocked module is evaluated once per distinct import
    // specifier in this Jest ESM setup (userController imports
    // '../utils/mailHelper', other files './mailHelper', the test
    // '../src/utils/mailHelper.js'), so a single captured mock fn
    // never sees the app's calls. Instead every mock instance
    // records its recipient in one shared array — that is the
    // assertion surface, and it is exact: two sends, both to the
    // site inbox, never to the attacker address.
    const sentTos: (string | undefined)[] = []
    jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
      sendMail: jest.fn(async (opts: any) => {
        sentTos.push(opts && opts.to)
        return { messageId: 'sec01-test-message-id' }
      }),
    }))
    jest.unstable_mockModule('axios', () => ({
      default: {
        create: jest.fn(() => ({ get: jest.fn(), post: jest.fn() })),
        post: jest.fn(() => Promise.resolve({ data: { success: true, action: 'submit', score: 0.9 } })),
      },
    }))
    jest.resetModules()

    // The test fails loudly if the allowlisted recipient is missing
    // instead of passing vacuously against an undefined `to`.
    expect(env.CONTACT_EMAIL).toBeTruthy()

    const results: number[] = []
    await jest.isolateModulesAsync(async () => {
      const newApp = (await import('../src/app.js')).default
      const post = async (body: bookcarsTypes.SendEmailPayload) => {
        const res = await appRequest(newApp)
          .post('/api/send-email')
          .set('Origin', env.FRONTEND_HOST)
          .send(body)
        return res.statusCode
      }

      // Attacker-chosen recipient (contact form): mail still goes to the site inbox.
      results.push(await post({
        from: 'visitor@example.com',
        to: 'attacker@example.com',
        subject: 'test',
        message: 'test message',
        isContactForm: true,
        recaptchaToken: 'valid-token',
      }))

      // Attacker-chosen recipient (newsletter form): same allowlist.
      results.push(await post({
        from: 'subscriber@example.com',
        to: 'attacker@example.com',
        subject: 'newsletter',
        message: '',
        isContactForm: false,
        recaptchaToken: 'valid-token',
      }))

      // Invalid sender is rejected, not mailed.
      results.push(await post({
        from: 'not-an-email',
        to: 'attacker@example.com',
        subject: 'test',
        message: 'test message',
        isContactForm: true,
        recaptchaToken: 'valid-token',
      }))

      // Over-long subject is rejected, not mailed.
      results.push(await post({
        from: 'visitor@example.com',
        to: 'attacker@example.com',
        subject: 'x'.repeat(201),
        message: 'test message',
        isContactForm: true,
        recaptchaToken: 'valid-token',
      }))
    })

    expect(results).toEqual([200, 200, 400, 400])
    expect(sentTos).toEqual([env.CONTACT_EMAIL, env.CONTACT_EMAIL])
    expect(sentTos).not.toContain('attacker@example.com')
  })
})

describe('POST /api/restore-users (R13-DATA-06)', () => {
  it('should refuse restoring a trashed client whose email a live client now holds', async () => {
    const token = await testHelper.signinAsAdmin()
    const email = `r13c-restore-${nanoid()}@test.bookcars.ma`
    const trashed = await User.create({
      fullName: 'R13C Trashed',
      email,
      language: 'en',
      type: bookcarsTypes.UserType.User,
      active: true,
      verified: true,
    })
    await User.updateOne({ _id: trashed._id }, { $set: { deletedAt: new Date(), deleteReason: 'R13C probe' } })
    const live = await User.create({
      fullName: 'R13C Live',
      email,
      language: 'en',
      type: bookcarsTypes.UserType.User,
      active: true,
      verified: true,
    })

    // the live holder blocks the restore with a named 409 (not a 500)
    let res = await appRequest(app)
      .post('/api/restore-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ ids: [trashed._id.toString()] })
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('RESTORE_EMAIL_CONFLICT')

    // once the live holder is gone the restore goes through
    await User.deleteOne({ _id: live._id })
    res = await appRequest(app)
      .post('/api/restore-users')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ ids: [trashed._id.toString()] })
    expect(res.statusCode).toBe(200)
    const restored = await User.findById(trashed._id).lean()
    expect(restored?.deletedAt).toBeFalsy()
    await User.deleteOne({ _id: trashed._id })

    await testHelper.signout(token)
  })
})
