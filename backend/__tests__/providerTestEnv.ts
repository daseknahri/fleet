// Jest setupFiles entry (runs before each suite's imports): provider
// endpoints now fail closed when Stripe/PayPal are disabled, so the
// test process enables both with fake-but-wellformed credentials.
// The provider modules themselves are mocked in the suites that hit
// them; these values are never sent anywhere. Real runner-provided
// test keys, when present and wellformed, are left untouched.
if (!/^(sk|rk)_(live|test)_/.test(process.env.BC_STRIPE_SECRET_KEY || '')) {
  process.env.BC_STRIPE_SECRET_KEY = 'sk_test_providerdisabledunittest000000'
}
process.env.BC_STRIPE_ENABLED = 'true'
if ((process.env.BC_PAYPAL_CLIENT_ID || '').length < 40) {
  process.env.BC_PAYPAL_CLIENT_ID = 'A'.repeat(80)
}
if ((process.env.BC_PAYPAL_CLIENT_SECRET || '').length < 40
  || process.env.BC_PAYPAL_CLIENT_SECRET === process.env.BC_PAYPAL_CLIENT_ID) {
  process.env.BC_PAYPAL_CLIENT_SECRET = 'E'.repeat(80)
}
process.env.BC_PAYPAL_ENABLED = 'true'
// Founding subscription setup is waived (19 Dec ruling, default 0 in
// commercialConfigFromEnv). A runner env copied from .env.example
// carries the proposed 1000 setup fee, which would silently charge
// it in every commercial test; pin the ruled founding terms here.
process.env.BC_SUBSCRIPTION_SETUP_MAD = '0'
