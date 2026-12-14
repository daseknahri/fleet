import { describe, expect, it } from '@jest/globals'
import * as env from '../src/config/env.config'

// Deploy 2026-12-14 — provider-disabled mode. Pure unit tests: no DB,
// no provider calls. The endpoint 503 guards read the same resolved
// flags asserted here.
describe('resolveProviderEnabled', () => {
  it('explicit false disables even with real-shaped credentials', () => {
    expect(env.resolveProviderEnabled('BC_PAYPAL_ENABLED', 'false', true)).toBe(false)
    expect(env.resolveProviderEnabled('BC_PAYPAL_ENABLED', ' FALSE ', false)).toBe(false)
  })

  it('explicit true requires real-shaped credentials', () => {
    expect(env.resolveProviderEnabled('BC_PAYPAL_ENABLED', 'true', true)).toBe(true)
    expect(() => env.resolveProviderEnabled('BC_PAYPAL_ENABLED', 'true', false))
      .toThrow(/BC_PAYPAL_ENABLED.*true.*credentials are missing or invalid/)
  })

  it('unset flag defaults to configured-or-disabled', () => {
    expect(env.resolveProviderEnabled('BC_STRIPE_ENABLED', undefined, true)).toBe(true)
    expect(env.resolveProviderEnabled('BC_STRIPE_ENABLED', undefined, false)).toBe(false)
    expect(env.resolveProviderEnabled('BC_STRIPE_ENABLED', '', false)).toBe(false)
  })

  it('any other flag value is a boot error', () => {
    expect(() => env.resolveProviderEnabled('BC_RECAPTCHA_ENABLED', 'yes', true))
      .toThrow(/must be 'true' or 'false'/)
  })
})

describe('validateProductionSecrets with disabled providers', () => {
  const baked = 'x'.repeat(22)
  const cashFirst = {
    BC_COOKIE_SECRET: 'c'.repeat(64),
    BC_JWT_SECRET: 'j'.repeat(64),
    BC_SMTP_PASS: 'mailpit',
    // Baked placeholder-class values still present in the image env:
    BC_STRIPE_SECRET_KEY: baked,
    BC_PAYPAL_CLIENT_ID: 'PAYPAL_CLIENT_ID',
    BC_PAYPAL_CLIENT_SECRET: baked,
    BC_RECAPTCHA_SECRET: baked,
    BC_EXPO_ACCESS_TOKEN: baked,
    BC_IPINFO_API_KEY: baked,
    BC_FACEBOOK_APP_SECRET: baked,
  }

  it('boots a cash-first deployment with Stripe/PayPal/reCAPTCHA disabled', () => {
    expect(env.validateProductionSecrets(cashFirst, {
      stripeEnabled: false,
      paypalEnabled: false,
      recaptchaEnabled: false,
    })).toEqual([])
  })

  it('still rejects the same values when the providers are enabled', () => {
    const errors = env.validateProductionSecrets(cashFirst, {
      stripeEnabled: true,
      paypalEnabled: true,
      recaptchaEnabled: true,
    })
    expect(errors.join(' ')).toMatch(/BC_STRIPE_SECRET_KEY/)
    expect(errors.join(' ')).toMatch(/BC_PAYPAL_CLIENT_ID/)
    expect(errors.join(' ')).toMatch(/BC_RECAPTCHA_SECRET/)
    expect(errors.join(' ')).not.toContain(baked)
  })

  it('defaults stay strict (R15 behaviour) without options', () => {
    expect(env.validateProductionSecrets({ BC_PAYPAL_CLIENT_ID: 'PAYPAL_CLIENT_ID' }).join(' '))
      .toMatch(/placeholder/)
  })

  it('core secrets stay strict even with every provider disabled', () => {
    const errors = env.validateProductionSecrets({
      BC_COOKIE_SECRET: baked,
      BC_JWT_SECRET: baked,
      BC_SMTP_PASS: baked,
    }, { stripeEnabled: false, paypalEnabled: false, recaptchaEnabled: false })
    expect(errors.join(' ')).toMatch(/share the same value/)
    expect(errors.join(' ')).toMatch(/BC_COOKIE_SECRET.*at least 32/)
  })

  it('enabled PayPal requires >= 40 distinct id/secret', () => {
    const same = 'A'.repeat(80)
    const errors = env.validateProductionSecrets({
      BC_PAYPAL_CLIENT_ID: same,
      BC_PAYPAL_CLIENT_SECRET: same,
    }, { paypalEnabled: true })
    expect(errors.join(' ')).toMatch(/share the same value/)
    expect(env.validateProductionSecrets({
      BC_PAYPAL_CLIENT_ID: 'A'.repeat(80),
      BC_PAYPAL_CLIENT_SECRET: 'E'.repeat(80),
    }, { paypalEnabled: true })).toEqual([])
  })
})
