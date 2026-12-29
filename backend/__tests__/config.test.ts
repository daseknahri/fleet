import { jest } from '@jest/globals'
import 'dotenv/config'
import * as env from '../src/config/env.config'

describe('Test configuration options', () => {
    it('should test configuration options', async () => {
      // test success (found and required)
        const SMTP_HOST = env.__env__('BC_SMTP_HOST', true)
        expect(!!SMTP_HOST).toBeTruthy()

        // test failure (not found and required)
        let res = true
        try {
            const UNKNOWN = env.__env__('BC_UNKNOWN', true)
            expect(!!UNKNOWN).toBeFalsy()
        } catch {
            res = false
        }
        expect(res).toBeFalsy()

        // test success (found and optional)
        const PORT = env.__env__('BC_PORT', false, '4002')
        expect(!!PORT).toBeTruthy()

        // test success (not found and optional)
        const UNKNOWN = env.__env__('BC_UNKNOWN', false)
        expect(!!UNKNOWN).toBeFalsy()
    })
})

// R13-ROB-02 + R13-INF-02 (Wave A, 2026-12-07) — env.config is evaluated
// at import time, so each case re-imports it in a fresh module registry
// (jest.isolateModulesAsync, same idiom as sentry.test.ts) with a
// controlled process.env. The static import above still runs once at
// collection with the runner's env, so the runner must provide the
// required vars (BC_JWT_SECRET, BC_SMTP_*, BC_CDN_*, BC_ADMIN_HOST,
// BC_FRONTEND_HOST, BC_CONTACT_EMAIL, BC_ADMIN_EMAIL).
describe('R13 env guards (ROB-02 / INF-02)', () => {
    // Every var env.config.ts requires unconditionally (true). Without
    // these, a fresh import throws before reaching the var under test.
    const REQUIRED_ENV: Record<string, string> = {
        BC_JWT_SECRET: 'test-jwt-secret-r13-0123456789abcdef',
        BC_SMTP_HOST: 'smtp.provider-test.com',
        BC_SMTP_PORT: '587',
        BC_SMTP_USER: 'smtp-login-fixture',
        BC_SMTP_PASS: 'smtp-key-fixture',
        BC_SMTP_FROM: 'no-reply@provider-test.com',
        BC_SMTP_MODE: 'real',
        MAIL_CATCHER_ACK: 'false',
        BC_CDN_USERS: '/tmp/cdn/users',
        BC_CDN_TEMP_USERS: '/tmp/cdn/temp/users',
        BC_CDN_CARS: '/tmp/cdn/cars',
        BC_CDN_TEMP_CARS: '/tmp/cdn/temp/cars',
        BC_CDN_LOCATIONS: '/tmp/cdn/locations',
        BC_CDN_TEMP_LOCATIONS: '/tmp/cdn/temp/locations',
        BC_CDN_CONTRACTS: '/tmp/cdn/contracts',
        BC_CDN_TEMP_CONTRACTS: '/tmp/cdn/temp/contracts',
        BC_CDN_LICENSES: '/tmp/cdn/licenses',
        BC_CDN_TEMP_LICENSES: '/tmp/cdn/temp/licenses',
        BC_CDN_MAINTENANCE: '/tmp/cdn/maintenance',
        BC_CDN_TEMP_MAINTENANCE: '/tmp/cdn/temp/maintenance',
        BC_ADMIN_HOST: 'https://admin.test.local',
        BC_FRONTEND_HOST: 'https://test.local',
        BC_CONTACT_EMAIL: 'contact@test.local',
        BC_COOKIE_SECRET: 'test-cookie-secret-r13-0123456789abc',
        BC_ADMIN_EMAIL: 'admin@test.local',
        // Pin the webhook secret too: an unpinned runner value (e.g.
        // a harness dummy) leaks into every controlled re-import and
        // fails the production whsec_ guard for unrelated cases.
        BC_STRIPE_WEBHOOK_SECRET: 'whsec_test_r13_dummy_secret',
        // Pin CI + NODE_ENV too: the harness exports BC_CI/CI=true,
        // which leaked into every controlled re-import and exempted
        // the production mail-boot guard (ci shape) in the two
        // refuse-boot cases below. Cases that test production pass
        // NODE_ENV explicitly in their overrides.
        BC_CI: 'false',
        CI: 'false',
        NODE_ENV: 'test',
    }

    type LoadResult = { loaded?: Record<string, unknown>, failure?: unknown }

    const loadEnvConfigWith = async (overrides: Record<string, string | undefined>): Promise<LoadResult> => {
        const keys = [...new Set([...Object.keys(REQUIRED_ENV), ...Object.keys(overrides)])]
        const saved: Record<string, string | undefined> = {}
        for (const key of keys) {
            saved[key] = process.env[key]
        }
        for (const [key, value] of Object.entries(REQUIRED_ENV)) {
            process.env[key] = value
        }
        for (const [key, value] of Object.entries(overrides)) {
            if (value === undefined) {
                delete process.env[key]
            } else {
                process.env[key] = value
            }
        }
        const result: LoadResult = {}
        try {
            await jest.isolateModulesAsync(async () => {
                try {
                    result.loaded = (await import('../src/config/env.config.js')) as unknown as Record<string, unknown>
                } catch (err) {
                    result.failure = err
                }
            })
        } finally {
            for (const key of keys) {
                if (saved[key] === undefined) {
                    delete process.env[key]
                } else {
                    process.env[key] = saved[key]
                }
            }
        }
        return result
    }

    const loadOrThrow = async (overrides: Record<string, string | undefined> = {}): Promise<Record<string, unknown>> => {
        const { loaded, failure } = await loadEnvConfigWith(overrides)
        expect(failure).toBeUndefined()
        expect(loaded).toBeDefined()
        return loaded as Record<string, unknown>
    }

    it('BC_STRIPE_SESSION_EXPIRE_AT=abc falls back to the 3600 default (BOOKING_EXPIRE_AT 4200, not NaN)', async () => {
        const loaded = await loadOrThrow({ BC_STRIPE_SESSION_EXPIRE_AT: 'abc' })
        expect(loaded.STRIPE_SESSION_EXPIRE_AT).toBe(3600)
        expect(loaded.BOOKING_EXPIRE_AT).toBe(4200)
        expect(Number.isFinite(loaded.BOOKING_EXPIRE_AT as number)).toBe(true)
    })

    it('BC_PAY_LATER_HOLD_EXPIRE_AT=abc falls back to the 172800 default', async () => {
        const loaded = await loadOrThrow({ BC_PAY_LATER_HOLD_EXPIRE_AT: 'abc' })
        expect(loaded.PAY_LATER_HOLD_EXPIRE_AT).toBe(172800)
    })

    it('BC_HELD_BOOKING_REVIEW_EXPIRE_AT=abc falls back to the 604800 default', async () => {
        const loaded = await loadOrThrow({ BC_HELD_BOOKING_REVIEW_EXPIRE_AT: 'abc' })
        expect(loaded.HELD_BOOKING_REVIEW_EXPIRE_AT).toBe(604800)
    })

    it('BC_ADMIN_DRAFT_EXPIRE_AT=abc falls back to the 604800 default', async () => {
        const loaded = await loadOrThrow({ BC_ADMIN_DRAFT_EXPIRE_AT: 'abc' })
        expect(loaded.ADMIN_DRAFT_EXPIRE_AT).toBe(604800)
    })

    it('BC_RECAPTCHA_MIN_SCORE=abc falls back to the 0.5 default', async () => {
        const loaded = await loadOrThrow({ BC_RECAPTCHA_MIN_SCORE: 'abc' })
        expect(loaded.RECAPTCHA_MIN_SCORE).toBe(0.5)
    })

    it('BC_SMTP_PORT=abc fails boot loudly', async () => {
        const { loaded, failure } = await loadEnvConfigWith({ BC_SMTP_PORT: 'abc' })
        expect(loaded).toBeUndefined()
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toMatch(/BC_SMTP_PORT/)
    })

    it('boot fails loudly when BC_ADMIN_EMAIL is unset (INF-02)', async () => {
        const { loaded, failure } = await loadEnvConfigWith({ BC_ADMIN_EMAIL: undefined })
        expect(loaded).toBeUndefined()
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toMatch(/BC_ADMIN_EMAIL/)
    })

    it('CONTACT_EMAIL is required and exported (SEC-01 constant)', async () => {
        const loaded = await loadOrThrow({})
        expect(loaded.CONTACT_EMAIL).toBe('contact@test.local')
    })

    // R13-COOKIE — the cookie secret is required like JWT_SECRET:
    // boot fails loudly without it, and a set value is what signs cookies.
    it('boot fails loudly when BC_COOKIE_SECRET is unset (COOKIE)', async () => {
        const { loaded, failure } = await loadEnvConfigWith({ BC_COOKIE_SECRET: undefined })
        expect(loaded).toBeUndefined()
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toMatch(/BC_COOKIE_SECRET/)
    })

    it('COOKIE_SECRET is exported from BC_COOKIE_SECRET when set (COOKIE)', async () => {
        const loaded = await loadOrThrow({})
        expect(loaded.COOKIE_SECRET).toBe('test-cookie-secret-r13-0123456789abc')
    })

    // R13-ROB-10 + provider-disabled mode (14 Dec): placeholder keys
    // with the provider flag unset boot with the provider DISABLED
    // (cash-first launch); explicitly enabling a provider with
    // placeholder credentials fails boot in any environment.
    it('placeholder provider keys boot fine outside production (ROB-10)', async () => {
        // Unset keys AND enabled flags so placeholder defaults apply.
        const loaded = await loadOrThrow({ BC_STRIPE_SECRET_KEY: undefined, BC_PAYPAL_CLIENT_ID: undefined, BC_PAYPAL_CLIENT_SECRET: undefined, BC_STRIPE_ENABLED: undefined, BC_PAYPAL_ENABLED: undefined })
        expect(loaded.STRIPE_ENABLED).toBe(false)
        expect(loaded.PAYPAL_ENABLED).toBe(false)
        expect(loaded.STRIPE_SECRET_KEY).toBe('STRIPE_SECRET_KEY')
        expect(loaded.PAYPAL_CLIENT_ID).toBe('PAYPAL_CLIENT_ID')
        expect(loaded.PAYPAL_CLIENT_SECRET).toBe('PAYPAL_CLIENT_SECRET')
    })

    it('placeholder provider keys fail boot in production when enabled (ROB-10)', async () => {
        const { loaded, failure } = await loadEnvConfigWith({
            NODE_ENV: 'production',
            BC_STRIPE_ENABLED: 'true',
            BC_STRIPE_SECRET_KEY: undefined,
            BC_PAYPAL_CLIENT_ID: undefined,
            BC_PAYPAL_CLIENT_SECRET: undefined,
            BC_STRIPE_WEBHOOK_SECRET: undefined,
            BC_RECAPTCHA_SECRET: undefined,
        })
        expect(loaded).toBeUndefined()
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toMatch(/missing or invalid|placeholder/)
    })

    it('real provider keys boot in production (ROB-10)', async () => {
        const loaded = await loadOrThrow({
            NODE_ENV: 'production',
            BC_STRIPE_SECRET_KEY: 'sk_live_real_test_key',
            BC_PAYPAL_CLIENT_ID: 'real-paypal-client-id-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJ',
            BC_PAYPAL_CLIENT_SECRET: 'real-paypal-client-secret-0123456789abcdefghijklmnopqrstuvwxyzABCDEF',
        })
        expect(loaded.STRIPE_SECRET_KEY).toBe('sk_live_real_test_key')
        expect(loaded.PAYPAL_CLIENT_ID).toBe('real-paypal-client-id-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJ')
        expect(loaded.PAYPAL_CLIENT_SECRET).toBe('real-paypal-client-secret-0123456789abcdefghijklmnopqrstuvwxyzABCDEF')
    })

    // Round 6 mail fail-loud: production catcher/missing mail refuses
    // boot unless MAIL_CATCHER_ACK=true explicitly acknowledges it.
    it('production catcher mail refuses boot without MAIL_CATCHER_ACK (round 6)', async () => {
        const { loaded, failure } = await loadEnvConfigWith({
            NODE_ENV: 'production',
            BC_SMTP_HOST: 'mailpit',
            BC_SMTP_PORT: '1025',
            BC_SMTP_USER: 'mailpit',
            BC_SMTP_PASS: 'mailpit',
            BC_SMTP_FROM: 'no-reply@fleetrent.local',
            BC_SMTP_MODE: 'catcher',
            MAIL_CATCHER_ACK: undefined,
        })
        expect(loaded).toBeUndefined()
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toMatch(/mail state is 'catcher'/)
        expect((failure as Error).message).toMatch(/MAIL_CATCHER_ACK=true/)
    })

    it('production catcher mail boots with MAIL_CATCHER_ACK=true (round 6)', async () => {
        const loaded = await loadOrThrow({
            NODE_ENV: 'production',
            BC_SMTP_HOST: 'mailpit',
            BC_SMTP_PORT: '1025',
            BC_SMTP_USER: 'mailpit',
            BC_SMTP_PASS: 'mailpit',
            BC_SMTP_FROM: 'no-reply@fleetrent.local',
            BC_SMTP_MODE: 'catcher',
            MAIL_CATCHER_ACK: 'true',
            BC_STRIPE_ENABLED: 'false',
            BC_PAYPAL_ENABLED: 'false',
            BC_RECAPTCHA_ENABLED: 'false',
        })
        expect(loaded.MAIL_CATCHER_ACK).toBe(true)
        expect((loaded.MAIL_HEALTH as { state: string }).state).toBe('catcher')
    })

    it('production real host with undeliverable From refuses boot as missing (round 6)', async () => {
        const { loaded, failure } = await loadEnvConfigWith({
            NODE_ENV: 'production',
            BC_SMTP_FROM: 'no-reply@fleetrent.local',
            MAIL_CATCHER_ACK: undefined,
        })
        expect(loaded).toBeUndefined()
        expect((failure as Error).message).toMatch(/mail state is 'missing'/)
    })

    // R13-ROB-10 - the required-error message closes its quote.
    it('required-error message closes its quote (ROB-10)', async () => {
        expect(() => env.__env__('BC_DEFINITELY_MISSING_XYZ', true)).toThrow(/'BC_DEFINITELY_MISSING_XYZ' not found/)
    })

    it('boot fails loudly when BC_CONTACT_EMAIL is unset', async () => {
        const { loaded, failure } = await loadEnvConfigWith({ BC_CONTACT_EMAIL: undefined })
        expect(loaded).toBeUndefined()
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toMatch(/BC_CONTACT_EMAIL/)
    })

    const clampCases: Array<{ name: string, overrides: Record<string, string>, key: string, expected: number }> = [
        { name: 'BC_PORT=abc', overrides: { BC_PORT: 'abc' }, key: 'PORT', expected: 4002 },
        { name: 'BC_PORT=0', overrides: { BC_PORT: '0' }, key: 'PORT', expected: 1 },
        { name: 'BC_PORT=70000', overrides: { BC_PORT: '70000' }, key: 'PORT', expected: 65535 },
        { name: 'BC_BATCH_SIZE=abc', overrides: { BC_BATCH_SIZE: 'abc' }, key: 'BATCH_SIZE', expected: 1000 },
        { name: 'BC_BATCH_SIZE=0', overrides: { BC_BATCH_SIZE: '0' }, key: 'BATCH_SIZE', expected: 1 },
        { name: 'BC_RATE_LIMIT_CAPACITY=abc', overrides: { BC_RATE_LIMIT_CAPACITY: 'abc' }, key: 'RATE_LIMIT_CAPACITY', expected: 10 },
        { name: 'BC_RATE_LIMIT_CAPACITY=0', overrides: { BC_RATE_LIMIT_CAPACITY: '0' }, key: 'RATE_LIMIT_CAPACITY', expected: 1 },
        { name: 'BC_RATE_LIMIT_REFILL_RATE_MS=abc', overrides: { BC_RATE_LIMIT_REFILL_RATE_MS: 'abc' }, key: 'RATE_LIMIT_REFILL_RATE_MS', expected: 2000 },
        { name: 'BC_RATE_LIMIT_REFILL_RATE_MS=0', overrides: { BC_RATE_LIMIT_REFILL_RATE_MS: '0' }, key: 'RATE_LIMIT_REFILL_RATE_MS', expected: 1 },
        { name: 'BC_JWT_EXPIRE_AT=abc', overrides: { BC_JWT_EXPIRE_AT: 'abc' }, key: 'JWT_EXPIRE_AT', expected: 86400 },
        { name: 'BC_JWT_EXPIRE_AT=30', overrides: { BC_JWT_EXPIRE_AT: '30' }, key: 'JWT_EXPIRE_AT', expected: 60 },
        { name: 'BC_TOKEN_EXPIRE_AT=abc', overrides: { BC_TOKEN_EXPIRE_AT: 'abc' }, key: 'TOKEN_EXPIRE_AT', expected: 86400 },
        { name: 'BC_TOKEN_EXPIRE_AT=30', overrides: { BC_TOKEN_EXPIRE_AT: '30' }, key: 'TOKEN_EXPIRE_AT', expected: 60 },
        { name: 'BC_MINIMUM_AGE=abc', overrides: { BC_MINIMUM_AGE: 'abc' }, key: 'MINIMUM_AGE', expected: 21 },
        { name: 'BC_MINIMUM_AGE=5', overrides: { BC_MINIMUM_AGE: '5' }, key: 'MINIMUM_AGE', expected: 18 },
        { name: 'BC_MINIMUM_AGE=120', overrides: { BC_MINIMUM_AGE: '120' }, key: 'MINIMUM_AGE', expected: 99 },
        { name: 'BC_RECAPTCHA_MIN_SCORE=2', overrides: { BC_RECAPTCHA_MIN_SCORE: '2' }, key: 'RECAPTCHA_MIN_SCORE', expected: 1 },
        { name: 'BC_RECAPTCHA_MIN_SCORE=-0.5', overrides: { BC_RECAPTCHA_MIN_SCORE: '-0.5' }, key: 'RECAPTCHA_MIN_SCORE', expected: 0 },
        { name: 'BC_SENTRY_TRACES_SAMPLE_RATE=abc', overrides: { BC_SENTRY_TRACES_SAMPLE_RATE: 'abc' }, key: 'SENTRY_TRACES_SAMPLE_RATE', expected: 1.0 },
        { name: 'BC_SENTRY_TRACES_SAMPLE_RATE=2', overrides: { BC_SENTRY_TRACES_SAMPLE_RATE: '2' }, key: 'SENTRY_TRACES_SAMPLE_RATE', expected: 1 },
        { name: 'BC_SENTRY_TRACES_SAMPLE_RATE=-1', overrides: { BC_SENTRY_TRACES_SAMPLE_RATE: '-1' }, key: 'SENTRY_TRACES_SAMPLE_RATE', expected: 0 },
        { name: 'BC_STRIPE_SESSION_EXPIRE_AT=100', overrides: { BC_STRIPE_SESSION_EXPIRE_AT: '100' }, key: 'STRIPE_SESSION_EXPIRE_AT', expected: 1800 },
        { name: 'BC_STRIPE_SESSION_EXPIRE_AT=90000', overrides: { BC_STRIPE_SESSION_EXPIRE_AT: '90000' }, key: 'STRIPE_SESSION_EXPIRE_AT', expected: 82800 },
        { name: 'BC_PAY_LATER_HOLD_EXPIRE_AT=60', overrides: { BC_PAY_LATER_HOLD_EXPIRE_AT: '60' }, key: 'PAY_LATER_HOLD_EXPIRE_AT', expected: 3600 },
        { name: 'BC_PAY_LATER_HOLD_EXPIRE_AT=999999', overrides: { BC_PAY_LATER_HOLD_EXPIRE_AT: '999999' }, key: 'PAY_LATER_HOLD_EXPIRE_AT', expected: 604800 },
        { name: 'BC_HELD_BOOKING_REVIEW_EXPIRE_AT=60', overrides: { BC_HELD_BOOKING_REVIEW_EXPIRE_AT: '60' }, key: 'HELD_BOOKING_REVIEW_EXPIRE_AT', expected: 86400 },
        { name: 'BC_HELD_BOOKING_REVIEW_EXPIRE_AT=9999999', overrides: { BC_HELD_BOOKING_REVIEW_EXPIRE_AT: '9999999' }, key: 'HELD_BOOKING_REVIEW_EXPIRE_AT', expected: 2592000 },
        { name: 'BC_ADMIN_DRAFT_EXPIRE_AT=60', overrides: { BC_ADMIN_DRAFT_EXPIRE_AT: '60' }, key: 'ADMIN_DRAFT_EXPIRE_AT', expected: 86400 },
    ]

    for (const { name, overrides, key, expected } of clampCases) {
        it(`${name} clamps to ${expected}`, async () => {
            const loaded = await loadOrThrow(overrides)
            expect(loaded[key]).toBe(expected)
        })
    }
})
