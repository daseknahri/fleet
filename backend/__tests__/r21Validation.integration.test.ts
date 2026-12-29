import 'dotenv/config'
import { appRequest } from './appRequest'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'

// R21 — malformed bookings-list / sign-in / activate bodies are a
// 400 (or the generic sign-in 204), never a 500. Live probes
// (14 Dec 2026) found suppliers.map / trim / ObjectId 500s.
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

describe('R21 malformed body validation', () => {
  it('getBookings rejects malformed suppliers/filter/car/location/date', async () => {
    const base = { statuses: ['pending'], suppliers: [] as string[], filter: {} }
    expect((await post('/api/bookings/1/10/en', base)).status).toBe(200)
    expect((await post('/api/bookings/1/10/en', { statuses: ['pending'], filter: {} })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, suppliers: 'x' })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, suppliers: ['nope'] })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, filter: { keyword: 123 } })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, filter: 'x' })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, car: 'nope' })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, filter: { pickupLocation: 'nope' } })).status).toBe(400)
    expect((await post('/api/bookings/1/10/en', { ...base, filter: { dateBetween: 'notdate' } })).status).toBe(400)
  })

  it('getTrashedBookings rejects malformed suppliers/keyword', async () => {
    expect((await post('/api/trashed-bookings/1/10/en', { filter: {} })).status).toBe(400)
    expect((await post('/api/trashed-bookings/1/10/en', { suppliers: ['nope'] })).status).toBe(400)
    expect((await post('/api/trashed-bookings/1/10/en', { suppliers: [], filter: { keyword: 123 } })).status).toBe(400)
    expect((await post('/api/trashed-bookings/1/10/en', { suppliers: [] })).status).toBe(200)
  })

  it('signin malformed body is generic 204, activate malformed is 400', async () => {
    expect((await appRequest(app).post('/api/sign-in/admin').send({})).status).toBe(204)
    expect((await appRequest(app).post('/api/sign-in/admin').send({ email: 123, password: 'x' })).status).toBe(204)
    expect((await appRequest(app).post('/api/sign-in/admin').send({ email: { $gt: '' }, password: 'x' })).status).toBe(204)
    expect((await appRequest(app).post('/api/sign-in/admin').send({ email: 'a@b.ma', password: 123 })).status).toBe(204)
    expect((await appRequest(app).post('/api/activate').send({})).status).toBe(400)
    expect((await appRequest(app).post('/api/activate').send({ userId: 'nope', token: 'x' })).status).toBe(400)
  })
})
