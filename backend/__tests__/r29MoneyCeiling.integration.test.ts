import 'dotenv/config'
import { appRequest } from './appRequest'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import { exceedsMoneyCeiling, MAX_MONEY_AMOUNT_MAD } from '../src/utils/moneyCeiling'

// R29 — money ceiling. Before this round amount validation was
// `> 0` + finite with no upper bound: a quote with subtotal 1e15 MAD
// was accepted (201, live-verified 2026-12-15) and would have
// converted into a 1e15 invoice; a fat-fingered cash/payment/expense
// amount posted silently. One shared ceiling (10,000,000
// MAD-equivalent) now guards every amount entry point.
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

describe('R29 money ceiling (unit)', () => {
  it('bounds MAD and nominal amounts at 10,000,000', () => {
    expect(MAX_MONEY_AMOUNT_MAD).toBe(10_000_000)
    expect(exceedsMoneyCeiling(10_000_000, 'MAD')).toBe(false)
    expect(exceedsMoneyCeiling(10_000_001, 'MAD')).toBe(true)
    expect(exceedsMoneyCeiling(1e15, 'MAD')).toBe(true)
    expect(exceedsMoneyCeiling(500)).toBe(false)
    // No usable rate: nominal bound, never fail-closed to infinity.
    expect(exceedsMoneyCeiling(9_000_000, 'EUR')).toBe(false)
    expect(exceedsMoneyCeiling(11_000_000, 'EUR')).toBe(true)
  })

  it('converts with a stored fxRate (foreign units per 1 MAD)', () => {
    // 1,100,000 EUR at 0.1 EUR/MAD = 11,000,000 MAD -> over.
    expect(exceedsMoneyCeiling(1_100_000, 'EUR', 0.1)).toBe(true)
    // 900,000 EUR at the same rate = 9,000,000 MAD -> under.
    expect(exceedsMoneyCeiling(900_000, 'EUR', 0.1)).toBe(false)
  })

  it('leaves NaN/non-finite to the caller finite checks', () => {
    expect(exceedsMoneyCeiling(Number.NaN)).toBe(false)
    expect(exceedsMoneyCeiling(Number.POSITIVE_INFINITY)).toBe(false)
  })
})

describe('R29 money ceiling (HTTP)', () => {
  it('quote rejects a 1e15 subtotal and anything over the ceiling', async () => {
    expect((await post('/api/quotes', { subtotal: 1e15 })).status).toBe(400)
    expect((await post('/api/quotes', { subtotal: 10_000_001 })).status).toBe(400)
    expect((await post('/api/quotes', { days: 100000, dailyRate: 1000 })).status).toBe(400)
  })

  it('quote still accepts a normal subtotal', async () => {
    const ok = await post('/api/quotes', { subtotal: 1500 })
    expect(ok.status).toBe(201)
    expect(ok.body.subtotal).toBe(1500)
  })

  it('maintenance expense rejects an absurd amount', async () => {
    const res = await post('/api/maintenance-expenses', {
      date: new Date().toISOString(), type: 'repair', amount: 1e12,
    })
    expect(res.status).toBe(400)
  })

  it('rental payment rejects an absurd amount before any booking lookup', async () => {
    const res = await post('/api/rental-payments', {
      booking: '507f1f77bcf86cd799439011',
      date: new Date().toISOString(),
      amount: 1e12,
      method: 'cash',
      idempotencyKey: 'r29-ceiling-payment-1',
    })
    expect(res.status).toBe(400)
  })

  it('cash session open rejects an absurd opening balance', async () => {
    const res = await post('/api/cash/sessions', { account: 'cash', openingBalance: 1e15 })
    expect(res.status).toBe(400)
  })

  it('approval rejects an absurd amount', async () => {
    const res = await post('/api/approvals', {
      subject: '507f1f77bcf86cd799439011', subjectType: 'booking', amount: 1e12, reason: 'r29 ceiling probe',
    })
    expect(res.status).toBe(400)
  })
})
