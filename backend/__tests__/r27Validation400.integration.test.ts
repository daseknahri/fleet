import 'dotenv/config'
import { appRequest } from './appRequest'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'

// R27 — fresh-eyes hunt: malformed ids / coerced types / over-length
// text on the agency CRUD surface (quotes, categories, bank details,
// reminders, approvals, notification deliveries, settings, customer
// invoices) answered 500 or silently stored coerced values
// ("[object Object]", active:'false' -> true, intervalDays '999999999').
// They are clean 400s (or 204/404 for a malformed id) now.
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

const post = (path: string, body: unknown) => appRequest(app).post(path).set(env.X_ACCESS_TOKEN, TOKEN).send(body as object)
const get = (path: string) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, TOKEN)

describe('R27 validation (HTTP)', () => {
  it('customer invoice malformed ids answer 204/404, never 500', async () => {
    expect((await get('/api/customer-invoices/by-booking/junk')).status).toBe(204)
    expect((await get('/api/customer-invoices/junk/pdf')).status).toBe(404)
  })

  it('maintenance category rejects coerced name/active types', async () => {
    for (const body of [{ name: { x: 1 } }, { name: ['a', 'b'] }, { name: 12345 }, { name: 'R27 Cat', active: 'false' }, { name: 'R27 Cat', color: 123 }]) {
      expect((await post('/api/maintenance-categories', body)).status).toBe(400)
    }
    const ok = await post('/api/maintenance-categories', { name: 'R27 Cat', active: false })
    expect(ok.status).toBe(201)
    expect(ok.body.active).toBe(false)
  })

  it('bank details rejects object fields, string boolean and malformed _id', async () => {
    for (const body of [{ iban: {} }, { accountHolder: 42 }, { showBankDetailsPage: 'false' }, { _id: 'junk', accountHolder: 'x' }]) {
      expect((await post('/api/upsert-bank-details', body)).status).toBe(400)
    }
  })

  it('quote rejects over-length snapshot/carLabel text with 400', async () => {
    for (const body of [
      { subtotal: 100, clientName: 'x'.repeat(201) },
      { subtotal: 100, clientPhone: '1'.repeat(51) },
      { subtotal: 100, carLabel: 'x'.repeat(201) },
      { subtotal: 100, clientSnapshot: { name: 'x'.repeat(201) } },
    ]) {
      expect((await post('/api/quotes', body)).status).toBe(400)
    }
  })

  it('reminder rejects coerced/huge intervalDays and numeric firstDueAt', async () => {
    const base = { title: 'R27 reminder', firstDueAt: '2027-01-01T00:00:00.000Z' }
    for (const body of [
      { ...base, recurrence: { kind: 'custom', intervalDays: '30' } },
      { ...base, recurrence: { kind: 'custom', intervalDays: 999999999 } },
      { ...base, recurrence: { kind: 'custom', intervalDays: true } },
      { title: 'R27 reminder', firstDueAt: 123 },
    ]) {
      expect((await post('/api/reminders', body)).status).toBe(400)
    }
  })

  it('approval rejects object reason and malformed currency', async () => {
    for (const body of [
      { subject: '507f1f77bcf86cd799439011', subjectType: 'booking', amount: 10, reason: { x: 1 } },
      { subject: '507f1f77bcf86cd799439011', subjectType: 'booking', amount: 10, currency: {} },
      { subject: '507f1f77bcf86cd799439011', subjectType: 'booking', amount: 10, currency: 'MADD' },
    ]) {
      expect((await post('/api/approvals', body)).status).toBe(400)
    }
  })

  it('notification deliveries reject unknown filter values instead of ignoring them', async () => {
    expect((await get('/api/notification-deliveries?status=junk')).status).toBe(400)
    expect((await get('/api/notification-deliveries?channel=junk')).status).toBe(400)
    expect((await get('/api/notification-deliveries?status=sent')).status).toBe(200)
  })

  it('settings reject absurd pickup/rental hour counts', async () => {
    const res = await appRequest(app).put('/api/update-settings').set(env.X_ACCESS_TOKEN, TOKEN).send({ minPickupHours: 999999999 })
    expect(res.status).toBe(400)
  })
})
