import 'dotenv/config'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'

// R20 — malformed list/detail input is a 400, never a Mongo 500.
// Live probes (14 Dec 2026) found $in/CastError 500s on these routes.
let SUPPLIER_ID: string
let TOKEN: string

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
  const supplierName = testHelper.getSupplierName()
  const email = `${supplierName}@test.bookcars.ma`
  SUPPLIER_ID = await testHelper.createSupplier(email, supplierName)
  TOKEN = await testHelper.signin(email)
})

afterAll(async () => {
  await testHelper.signout(TOKEN)
  await testHelper.deleteSupplier(SUPPLIER_ID)
  await testHelper.close()
  await databaseHelper.close()
})

const post = (path: string, body: object) => appRequest(app).post(path).set(env.X_ACCESS_TOKEN, TOKEN).send(body)
const get = (path: string) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, TOKEN)

describe('R20 malformed input validation', () => {
  it('getUsers rejects missing/non-array types and bad page/user', async () => {
    expect((await post('/api/users/1/50', {})).status).toBe(400)
    expect((await post('/api/users/1/50', { types: 'user' })).status).toBe(400)
    expect((await post('/api/users/abc/xyz', { types: [bookcarsTypes.UserType.User] })).status).toBe(400)
    expect((await post('/api/users/1/50', { types: [bookcarsTypes.UserType.User], user: 'not-an-id' })).status).toBe(400)
    expect((await post('/api/users/1/50', { types: [bookcarsTypes.UserType.User], user: '' })).status).toBe(200)
  })

  it('list endpoints reject malformed pagination', async () => {
    expect((await post('/api/cars/abc/xyz', {})).status).toBe(400)
    expect((await post('/api/cars/-1/-5', {})).status).toBe(400)
    expect((await post('/api/cars/1/10', {})).status).toBe(200)
    expect((await get('/api/countries/abc/xyz/en')).status).toBe(400)
    expect((await get('/api/locations/abc/xyz/en')).status).toBe(400)
    expect((await post('/api/booking-cars/abc/xyz', {})).status).toBe(400)
    expect((await post('/api/confirmed-unpaid-bookings/abc/xyz/en', {})).status).toBe(400)
    expect((await post('/api/cancel-requests/abc/xyz/en', {})).status).toBe(400)
    expect((await post('/api/amend-requests/abc/xyz/en', {})).status).toBe(400)
  })

  it('detail endpoints reject malformed ids', async () => {
    expect((await appRequest(app).get('/api/car/not-an-id/en')).status).toBe(400)
    expect((await get('/api/country/not-an-id/en')).status).toBe(400)
    expect((await get('/api/location/not-an-id/en')).status).toBe(400)
  })
})
