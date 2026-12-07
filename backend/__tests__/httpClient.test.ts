import 'dotenv/config'
import { http, providerHttp } from '../src/utils/httpClient'
import stripeAPI from '../src/payment/stripe'

describe('R13-ROB-03 http clients', () => {
  it('fast lookups (ipinfo, Facebook) time out at 10 s', () => {
    expect(http.defaults.timeout).toBe(10000)
  })

  it('provider calls (PayPal) time out at 30 s', () => {
    expect(providerHttp.defaults.timeout).toBe(30000)
  })

  it('Stripe client is constructed with a 30 s timeout and 2 network retries', () => {
    // getMaxNetworkRetries exists at runtime but is not in the
    // installed Stripe .d.ts — cast, do not widen the type.
    expect((stripeAPI as unknown as { getMaxNetworkRetries: () => number }).getMaxNetworkRetries()).toBe(2)
    expect((stripeAPI as unknown as { _api: { timeout: number } })._api.timeout).toBe(30000)
  })
})
