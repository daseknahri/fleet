import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'

const ip = '51.91.60.241' // OVH France (Roubaix Data Center)

// No live ipinfo.io call: with a dummy/absent API key the real lookup
// answers the US default, so FR expectations were env-dependent.
// Mock the one outbound client: the French IP resolves FR, a bad
// token (wrong-api-key case below) fails, anything else is empty
// (helper falls back to the US default).
await jest.unstable_mockModule('../src/utils/httpClient.js', () => ({
  http: {
    get: jest.fn(async (url: string) => {
      if (url.includes('203.0.113.99')) {
        throw new Error('ipinfo unauthorized')
      }
      if (url.includes(ip)) {
        return { data: { country: 'FR' } }
      }
      return { data: {} }
    }),
  },
  providerHttp: { get: jest.fn(async () => ({ data: {} })) },
}))

const { default: app } = await import('../src/app')
// testHelper statically imports the app, so importing it above would
// evaluate ipinfoHelper with the REAL httpClient before the mock
// registers (dummy-key env then answers the US default and the FR
// pin is env-dependent). Load it only after the mock + app.
const testHelper = await import('./testHelper.js')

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
  await databaseHelper.close()
})

describe('GET /api/country-code', () => {
  it('should get country from ip', async () => {
    // test without x-forwarded-for
    let res = await appRequest(app)
      .get('/api/country-code')
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('US')

    // test with x-forwarded-for
    res = await appRequest(app)
      .get('/api/country-code')
      .set('x-forwarded-for', ip)
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('FR')

    // test with x-forwarded-for IPv6-mapped IPv4 address
    res = await appRequest(app)
      .get('/api/country-code')
      .set('x-forwarded-for', '::ffff:51.91.60.241')
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('FR')

    // test wrong ip address
    res = await appRequest(app)
      .get('/api/country-code')
      .set('x-forwarded-for', 'wrong ip address')
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('US')

    // test failure: the lookup throws (bad key / ipinfo down - same
    // catch in the helper) and the US default answers. A sentinel IP
    // drives the mock's throw; the old shape re-imported the helper
    // in isolateModules with a mocked env, which trips the Jest ESM
    // module-cache teardown race (suite failed, tests passing).
    res = await appRequest(app)
      .get('/api/country-code')
      .set('x-forwarded-for', '203.0.113.99')
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('US')
  })
})
