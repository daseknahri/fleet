import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'

const { ADMIN_EMAIL } = testHelper
const { USER_EMAIL } = testHelper
let USER_ID: string

//
// Connecting and initializing the database before running the test suite
//
beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
  USER_ID = testHelper.getUserId()
})

//
// Closing and cleaning the database connection after running the test suite
//
afterAll(async () => {
  await testHelper.close()
  await databaseHelper.close()
})

describe('POST /api/sign-in/admin', () => {
  it('should authenticate through admin HttpOnly cookie', async () => {
    // test success (admin auth without origin)
    const payload: bookcarsTypes.SignInPayload = {
      email: ADMIN_EMAIL,
      password: testHelper.PASSWORD,
    }
    let res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const cookies = res.headers['set-cookie'] as unknown as string[]
    expect(cookies.length).toBeGreaterThan(1)
    const cookie = cookies[1].replace(env.X_ACCESS_TOKEN, env.ADMIN_AUTH_COOKIE_NAME)

    // test success (admin auth with origin)
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .set('Origin', env.ADMIN_HOST)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (cookie)
    res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set('Origin', env.ADMIN_HOST)
      .set('Cookie', cookie)
    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER_EMAIL)

    // test failure (not allowed by CORS: clean 403 denial, F-SEC-4)
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Admin}`)
      .set('Origin', 'http://unknow/')
      .send(payload)
    expect(res.statusCode).toBe(403)
  })
})

describe('POST /api/sign-in/frontend', () => {
  it('should authenticate through frontend HttpOnly cookie', async () => {
    // test success (admin auth without origin)
    const payload: bookcarsTypes.SignInPayload = {
      email: USER_EMAIL,
      password: testHelper.PASSWORD,
    }
    let res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const cookies = res.headers['set-cookie'] as unknown as string[]
    expect(cookies.length).toBeGreaterThan(1)
    const cookie = cookies[1].replace(env.X_ACCESS_TOKEN, env.FRONTEND_AUTH_COOKIE_NAME)

    // test success (admin auth wit origin)
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .set('Origin', env.FRONTEND_HOST)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test success (cookie)
    res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set('Origin', env.FRONTEND_HOST)
      .set('Cookie', cookie)
    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER_EMAIL)

    // test failure (not allowed by CORS: clean 403 denial, F-SEC-4)
    res = await appRequest(app)
      .post(`/api/sign-in/${bookcarsTypes.AppType.Frontend}`)
      .set('Origin', 'http://unknow/')
      .send(payload)
    expect(res.statusCode).toBe(403)
  })
})

describe('GET /api/user/:id', () => {
  it('should authenticate through request header', async () => {
    let token = await testHelper.signinAsAdmin()

    // test success (admin)
    let res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER_EMAIL)

    // test success (user)
    token = await testHelper.signinAsUser()

    res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER_EMAIL)

    // test failure (token not found)
    res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
    expect(res.statusCode).toBe(403)

    // test failure (token not valid)
    res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, 'unknown')
    expect(res.statusCode).toBe(401)

    // test failure (user not found)
    // const user = await User.findById(USER_ID)
    // user!.blacklisted = true
    // await user?.save()
    res = await appRequest(app)
      .get(`/api/user/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(403)
    // user!.blacklisted = false
    // await user?.save()
  })
})

describe('GET /api/user/:id authorization (IDOR & Supplier check)', () => {
  it('should forbid a regular user from reading another user profile', async () => {
    const userToken = await testHelper.signinAsUser()
    const adminId = testHelper.getAdminUserId()

    const res = await appRequest(app)
      .get(`/api/user/${adminId}`)
      .set(env.X_ACCESS_TOKEN, userToken)

    expect(res.statusCode).toBe(403)
    expect(res.body.email).toBeUndefined()
    expect(res.body.phone).toBeUndefined()
    expect(res.body.customerId).toBeUndefined()

    await testHelper.signout(userToken)
  })

  it('should allow a regular user to read their own profile', async () => {
    const userToken = await testHelper.signinAsUser()

    const res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, userToken)

    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER_EMAIL)

    await testHelper.signout(userToken)
  })

  it('should allow an admin to read any user profile', async () => {
    const adminToken = await testHelper.signinAsAdmin()

    const res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, adminToken)

    expect(res.statusCode).toBe(200)
    expect(res.body.email).toBe(USER_EMAIL)

    await testHelper.signout(adminToken)
  })

  it('should allow a supplier to read their own profile and users assigned to them, but forbid unrelated users', async () => {
    const supplierEmail = testHelper.GetRandomEmail()
    const supplierName = testHelper.getSupplierName()
    const supplierId = await testHelper.createSupplier(supplierEmail, supplierName)
    const supplierToken = await testHelper.signin(supplierEmail, bookcarsTypes.AppType.Admin)

    // 1. Supplier reads self profile -> 200
    let res = await appRequest(app)
      .get(`/api/user/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.statusCode).toBe(200)

    // 2. Create user assigned to supplier
    const createdUserId = await testHelper.createUser({
      email: testHelper.GetRandomEmail(),
      fullName: 'Assigned User',
      supplier: new mongoose.Types.ObjectId(supplierId),
      type: bookcarsTypes.UserType.User,
    })

    // Supplier reads assigned user profile -> 200
    res = await appRequest(app)
      .get(`/api/user/${createdUserId}`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.statusCode).toBe(200)
    expect(res.body.fullName).toBe('Assigned User')

    // 3. Supplier attempts to read an unassigned user -> 403
    res = await appRequest(app)
      .get(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(res.statusCode).toBe(403)

    // Clean up
    await testHelper.signout(supplierToken)
    await testHelper.deleteUser(createdUserId)
    await testHelper.deleteSupplier(supplierId)
  })
})

describe('PATCH /api/user/:id', () => {
  it('has no PATCH route (PATCH itself is an allowed method)', async () => {
    const token = await testHelper.signinAsAdmin()

    // PATCH is in ALLOWED_METHODS (other resources use it); there is
    // simply no PATCH /api/user/:id route, so this is a 404, not 405.
    const res = await appRequest(app)
      .patch(`/api/user/${USER_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(404)

    await testHelper.signout(token)
  })
})
