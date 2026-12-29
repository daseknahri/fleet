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
// R7 stale sweep: the harness fills every empty .env.example value with a
// dummy, which made the platform entity look complete (commercialP0
// expects the honest-empty state: entityComplete false, no invented
// ICE/RIB). Pin the entity empty, as .env.example ships it.
for (const key of [
  'BC_PLATFORM_ENTITY_NAME', 'BC_PLATFORM_ENTITY_ICE', 'BC_PLATFORM_ENTITY_RC',
  'BC_PLATFORM_ENTITY_IF', 'BC_PLATFORM_ENTITY_PATENTE', 'BC_PLATFORM_ENTITY_ADDRESS',
  'BC_PLATFORM_ENTITY_CITY', 'BC_PLATFORM_ACCOUNT_HOLDER', 'BC_PLATFORM_BANK_NAME',
  'BC_PLATFORM_RIB',
]) {
  process.env[key] = ''
}
