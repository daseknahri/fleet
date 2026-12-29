import 'dotenv/config'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'

// R22 — strict page/size parsing + list caps, notifications error
// body, localized validation errors (code + message), strict money
// amount types, malformed change-password. Live probes (14 Dec 2026)
// found page=1abc/1.5 and size=100000 returning 200, overdue abc/xyz
// silently empty, trashed-users abc/xyz 500, notifications bad page
// 400 with a misleading 'Internal Error: Invalid user ID' body, and
// amount:true/[100] coercing to 1/100 on money paths.
let SUPPLIER_ID: string
let TOKEN: string
const FAKE_ID = '64b64c2f4f1a2b3c4d5e6f70'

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

describe('R22 strict pagination and caps', () => {
  it('rejects non-integer page/size and oversize on path lists', async () => {
    const bookings = { statuses: ['pending'], suppliers: [] as string[], filter: {} }
    expect((await post('/api/bookings/1/10/en', bookings)).status).toBe(200)
    expect((await post('/api/bookings/1/10000/en', bookings)).status).toBe(200)
    for (const bad of ['1abc', '1.5', '-1', '0', '+1', '99999999999999999999']) {
      expect((await post(`/api/bookings/${bad}/10/en`, bookings)).status).toBe(400)
      expect((await post(`/api/bookings/1/${bad}/en`, bookings)).status).toBe(400)
    }
    expect((await post('/api/bookings/1/10001/en', bookings)).status).toBe(400)
    expect((await post('/api/users/1abc/10', { types: [bookcarsTypes.UserType.User] })).status).toBe(400)
    expect((await post('/api/users/1/100000', { types: [bookcarsTypes.UserType.User] })).status).toBe(400)
    expect((await post('/api/users/1/2000', { types: [bookcarsTypes.UserType.User] })).status).toBe(200)
    expect((await post('/api/cars/1/100000', { suppliers: [] })).status).toBe(400)
    expect((await get('/api/countries/1/100000/en')).status).toBe(400)
    expect((await get('/api/locations/1.5/10/en')).status).toBe(400)
    expect((await post('/api/overdue-bookings/abc/xyz/en', { suppliers: [] })).status).toBe(400)
    expect((await post('/api/overdue-bookings/1/10/en', { suppliers: ['nope'] })).status).toBe(400)
    expect((await post('/api/overdue-bookings/1/10/en', { suppliers: [] })).status).toBe(200)
    expect((await post('/api/trashed-users/abc/xyz/en', {})).status).toBe(400)
    expect((await post('/api/trashed-users/1/100000/en', {})).status).toBe(400)
    expect((await post('/api/trashed-bookings/1/100000/en', { suppliers: [] })).status).toBe(400)
  })

  it('rejects non-integer query pagination on finance lists', async () => {
    expect((await get('/api/rental-payments?page=1abc&size=10')).status).toBe(400)
    expect((await get('/api/rental-payments?page=1&size=1.5')).status).toBe(400)
    expect((await get('/api/rental-payments?page=1&size=100')).status).toBe(200)
    expect((await get('/api/rental-payments?page=1&size=101')).status).toBe(400)
  })

  it('notifications bad page/user is a correct coded 400, valid still 200', async () => {
    const badPage = await get(`/api/notifications/${SUPPLIER_ID}/abc/10`)
    expect(badPage.status).toBe(400)
    expect(badPage.body).toEqual({ message: 'Invalid page or size', code: 'INVALID_PAGE_OR_SIZE' })
    expect((await get(`/api/notifications/${SUPPLIER_ID}/1abc/10`)).status).toBe(400)
    expect((await get(`/api/notifications/${SUPPLIER_ID}/1/100000`)).status).toBe(400)
    const badUser = await get('/api/notifications/notanid/1/10')
    expect(badUser.status).toBe(400)
    expect(badUser.body.code).toBe('INVALID_USER_ID')
    expect((await get(`/api/notifications/${SUPPLIER_ID}/1/10`)).status).toBe(200)
  })

  it('validation errors carry a stable code and localize by language', async () => {
    const en = await post('/api/bookings/abc/10/en', { statuses: [], suppliers: [], filter: {} })
    expect(en.status).toBe(400)
    expect(en.body).toEqual({ message: 'Invalid page or size', code: 'INVALID_PAGE_OR_SIZE' })
    const fr = await post('/api/bookings/abc/10/fr', { statuses: [], suppliers: [], filter: {} })
    expect(fr.body).toEqual({ message: 'Page ou taille invalide', code: 'INVALID_PAGE_OR_SIZE' })
    const ar = await post('/api/users/abc/10', { types: [] }).set('Accept-Language', 'ar')
    expect(ar.body.code).toBe('INVALID_PAGE_OR_SIZE')
    expect(ar.body.message).not.toBe('Invalid page or size')
    const es = await appRequest(app).post('/api/activate').set('Accept-Language', 'es').send({})
    expect(es.status).toBe(400)
    expect(es.body).toEqual({ message: 'Identificador de usuario no válido', code: 'INVALID_USER_ID' })
    const suppliers = await post('/api/bookings/1/10/fr', { statuses: [], suppliers: 'x', filter: {} })
    expect(suppliers.body.code).toBe('INVALID_BOOKING_SUPPLIERS')
    expect(suppliers.body.message).not.toBe('Invalid booking suppliers')
  })

  it('money amounts must be numbers, not coercible values', async () => {
    const base = { booking: FAKE_ID, method: 'cash', date: new Date().toISOString(), idempotencyKey: 'r22-test-key-1' }
    expect((await post('/api/rental-payments', { ...base, amount: true })).status).toBe(400)
    expect((await post('/api/rental-payments', { ...base, amount: [100] })).status).toBe(400)
    expect((await post('/api/rental-payments', { ...base, amount: '100' })).status).toBe(400)
    // A real number passes validation and reaches the booking lookup.
    expect((await post('/api/rental-payments', { ...base, amount: 100 })).status).toBe(404)
    const transfer = { fromSession: FAKE_ID, toSession: '64b64c2f4f1a2b3c4d5e6f71', idempotencyKey: 'r22-test-tr-1' }
    const badTransfer = await post('/api/cash/transfers', { ...transfer, amount: true })
    expect(badTransfer.status).toBe(400)
    expect(badTransfer.text).toContain('Invalid cash transfer')
  })

  it('malformed change-password is 400/204, never 500', async () => {
    expect((await post('/api/change-password', { _id: 'notanid', password: 'x', newPassword: 'Whatever1234!' })).status).toBe(400)
    expect((await post('/api/change-password', { _id: SUPPLIER_ID, password: 123, newPassword: 'Whatever1234!', strict: true })).status).toBe(204)
    expect((await post('/api/change-password', { _id: SUPPLIER_ID, password: { x: 1 }, newPassword: 'Whatever1234!', strict: true })).status).toBe(204)
  })
})
