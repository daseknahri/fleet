import 'dotenv/config'
import { appRequest } from './appRequest'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'

// R28 - the public settings payload carries paymentProviders booleans
// (whether Stripe/PayPal are configured) so the storefront can show
// online-payment options as honestly disabled instead of selectable
// then silently refused. Booleans only: no credential material, and
// the four public numeric limits are unchanged.
beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
})

afterAll(async () => {
  await testHelper.close()
  await databaseHelper.close()
})

describe('R28 payment providers in public settings (HTTP)', () => {
  it('GET /api/settings without a token exposes provider booleans and no secrets', async () => {
    const res = await appRequest(app).get('/api/settings')
    expect(res.status).toBe(200)
    expect(typeof res.body.paymentProviders?.stripe).toBe('boolean')
    expect(typeof res.body.paymentProviders?.paypal).toBe('boolean')
    // Placeholder literals in the test env report as unconfigured.
    if (!env.STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY === 'STRIPE_SECRET_KEY') {
      expect(res.body.paymentProviders.stripe).toBe(false)
    }
    if (!env.PAYPAL_CLIENT_ID || env.PAYPAL_CLIENT_ID === 'PAYPAL_CLIENT_ID') {
      expect(res.body.paymentProviders.paypal).toBe(false)
    }
    expect(JSON.stringify(res.body)).not.toMatch(/secret|token|password/i)
    for (const key of ['minPickupHours', 'minRentalHours', 'minPickupDropoffHour', 'maxPickupDropoffHour']) {
      expect(typeof res.body[key]).toBe('number')
    }
  })
})
