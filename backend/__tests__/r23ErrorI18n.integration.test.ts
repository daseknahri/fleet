import 'dotenv/config'
import { appRequest } from './appRequest'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// R23 — backend error i18n sweep + remaining amount-coercion paths.
// English bodies are unchanged; fr/ar/es get { message, code } with a
// localized message (specific where translated, generic otherwise —
// never raw English). Amount-like fields must be JSON numbers.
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

const post = (path: string, body: object, lang?: string) => {
  const req = appRequest(app).post(path).set(env.X_ACCESS_TOKEN, TOKEN)
  if (lang) {
req.set('Accept-Language', lang)
}
  return req.send(body)
}

describe('R23 error localization (unit)', () => {
  it('translates exact, pattern, coded and templated messages', () => {
    expect(localizeErrorMessage('Invalid booking', 400, 'fr').message).toContain('réservation')
    expect(localizeErrorMessage('Booking not found', 404, 'ar').message).toContain('الحجز')
    expect(localizeErrorMessage('Agency membership is required', 403, 'es').message).toContain('agencia')
    const trashed = localizeErrorMessage('TRASHED: This booking is trashed and cannot be modified. Restore it first.', 409, 'fr')
    expect(trashed.code).toBe('TRASHED')
    expect(trashed.message).not.toContain('trashed')
    const plate = localizeErrorMessage('PLATE_IN_USE: Another live car of this agency already uses license plate 12345-A-6.', 409, 'fr')
    expect(plate.code).toBe('PLATE_IN_USE')
    expect(plate.message).toContain('12345-A-6')
    expect(localizeErrorMessage('Forbidden: You cannot delete this car', 403, 'es').message).toContain('eliminar')
  })

  it('long-tail messages fall back to a localized generic, never English', () => {
    const unknown = localizeErrorMessage('Some entirely unknown failure mode', 409, 'fr')
    expect(unknown.specific).toBe(false)
    expect(unknown.message).not.toContain('unknown')
    expect(unknown.code).toBe('SOME_ENTIRELY_UNKNOWN_FAILURE_MODE')
  })
})

describe('R23 error localization (http)', () => {
  it('english error bodies are unchanged', async () => {
    const res = await post('/api/cash/transfers', { fromSession: FAKE_ID, toSession: FAKE_ID, amount: true, idempotencyKey: 'r23-test-key-1' })
    expect(res.status).toBe(400)
    expect(res.text).toContain('Invalid cash transfer')
  })

  it('fr/ar/es error bodies are localized { message, code }', async () => {
    const body = { fromSession: FAKE_ID, toSession: FAKE_ID, amount: true, idempotencyKey: 'r23-test-key-2' }
    const fr = await post('/api/cash/transfers', body, 'fr')
    expect(fr.status).toBe(400)
    expect(fr.body.code).toBe('INVALID_CASH_TRANSFER')
    expect(fr.body.message).toContain('transfert de caisse')
    const ar = await post('/api/cash/transfers', body, 'ar')
    expect(ar.body.message).not.toContain('Invalid')
    const es = await post('/api/cash/transfers', body, 'es')
    expect(es.body.message).toContain('transferencia de caja')
  })

  it('auth middleware { message } bodies localize too', async () => {
    const res = await appRequest(app).get('/api/agents').set('Accept-Language', 'fr')
    expect([401, 403]).toContain(res.status)
    expect(res.body.message).not.toMatch(/Unauthorized|No token/)
    expect(typeof res.body.code).toBe('string')
  })

  it('sendStatus errors localize for fr, stay plain for en', async () => {
    const fr = await appRequest(app).get(`/api/quotes/${FAKE_ID}`).set(env.X_ACCESS_TOKEN, TOKEN).set('Accept-Language', 'fr')
    expect(fr.status).toBe(404)
    expect(fr.body).toEqual({ message: 'Introuvable.', code: 'HTTP_404' })
    const en = await appRequest(app).get(`/api/quotes/${FAKE_ID}`).set(env.X_ACCESS_TOKEN, TOKEN)
    expect(en.status).toBe(404)
    expect(en.text).toBe('Not Found')
  })

  it('R22 coded validation errors are not re-transformed', async () => {
    const fr = await post('/api/bookings/abc/10/fr', { statuses: [], suppliers: [], filter: {} })
    expect(fr.body).toEqual({ message: 'Page ou taille invalide', code: 'INVALID_PAGE_OR_SIZE' })
  })
})

describe('R23 amount coercion', () => {
  it('cash opening / approval / agent commission / expense amounts must be numbers', async () => {
    expect((await post('/api/cash/sessions', { account: 'cash', openingBalance: true })).status).toBe(400)
    expect((await post('/api/cash/sessions', { account: 'cash', openingBalance: [100] })).status).toBe(400)
    expect((await post('/api/approvals', { subject: FAKE_ID, subjectType: 'invoice', amount: true, reason: 'r23' })).status).toBe(400)
    expect((await post('/api/approvals', { subject: FAKE_ID, subjectType: 'invoice', amount: [100], reason: 'r23' })).status).toBe(400)
    expect((await post('/api/agents', { name: 'R23 Agent', commissionValue: true })).status).toBe(400)
    expect((await post('/api/maintenance-expenses', { date: new Date().toISOString(), amount: [100], type: 'fuel' })).status).toBe(400)
  })
})
