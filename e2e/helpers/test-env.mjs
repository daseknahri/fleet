// Shared test environment for the GA E2E suite (plain JS so both the
// TypeScript global-setup and the plain-Node server wrappers can import it).
//
// The backend requires a set of env vars at boot (see
// backend/src/config/env.config.ts — SMTP_*, CDN_*, hosts, JWT_SECRET).
// There is no backend/.env on the laptop (only .env.docker, which points at
// Docker hostnames and production URLs), so the suite constructs a LOCAL
// test env here. All values are dummy/local only:
// - SMTP points at localhost:1025 — the Docker dev stack's Mailpit
//   catcher, so notification mail is captured (never delivered for real).
//   Notification tests assert via the NotificationDelivery records and,
//   for mail, via Mailpit's API (http://127.0.0.1:8025).
// - CDN_* point at e2e/.cdn/* dirs created by global-setup.
// - The backend runs on port 4102 (not the 4002 dev default — the Docker
//   dev stack's container backend holds 4002). The frontends' .env pins
//   VITE_BC_API_HOST to localhost:4002, so global-setup writes a
//   .env.local override (API host + CDN URLs at 4102) into frontend/ and
//   admin/; global-teardown deletes those files again. Vite loads
//   .env.local over .env, and the files are untracked + removed after
//   every run, so they never reach a commit.
// - reCAPTCHA is deliberately NOT set: with no secret, RECAPTCHA_REQUIRED
//   is false in development and verification is skipped. Setting any dummy
//   secret would turn verification ON and break sign-in/checkout.
// - Stripe keys are deliberately NOT set (placeholder default): no real
//   Stripe calls happen in the suite; the pay-balance tests cover the
//   guards + notification legs, and the live card flow is out of scope
//   until Stripe test keys are provided for the local env.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')
const cdnRoot = path.join(__dirname, '..', '.cdn')

export const CDN_DIRS = [
  'users',
  'temp-users',
  'cars',
  'temp-cars',
  'locations',
  'temp-locations',
  'contracts',
  'temp-contracts',
  'licenses',
  'temp-licenses',
  'maintenance',
  'temp-maintenance',
]

export const E2E_API_HOST = 'http://localhost:4102'
export const E2E_ADMIN_URL = 'http://localhost:3101'
export const E2E_FRONTEND_URL = 'http://localhost:3102'

/** Content of the .env.local override global-setup writes into an app dir. */
export function viteEnvLocal(includeTempCdn) {
  const lines = [
    '# Managed by the Playwright E2E suite (e2e/global-setup.ts) — deleted by e2e/global-teardown.ts.',
    `# Points this dev server at the E2E backend on 4102 (the 4002 dev default is held by the Docker dev stack).`,
    `VITE_BC_API_HOST=${E2E_API_HOST}`,
    `VITE_BC_CDN_USERS=${E2E_API_HOST}/cdn/bookcars/users`,
    `VITE_BC_CDN_CARS=${E2E_API_HOST}/cdn/bookcars/cars`,
    `VITE_BC_CDN_LOCATIONS=${E2E_API_HOST}/cdn/bookcars/locations`,
  ]
  if (includeTempCdn) {
    lines.push(
      `VITE_BC_CDN_TEMP_USERS=${E2E_API_HOST}/cdn/bookcars/temp/users`,
      `VITE_BC_CDN_TEMP_CARS=${E2E_API_HOST}/cdn/bookcars/temp/cars`,
      `VITE_BC_CDN_TEMP_LOCATIONS=${E2E_API_HOST}/cdn/bookcars/temp/locations`,
    )
  }
  return lines.join('\n') + '\n'
}

export function testEnv(mongoUri) {
  const cdn = {}
  const cdnVars = [
    'BC_CDN_USERS',
    'BC_CDN_TEMP_USERS',
    'BC_CDN_CARS',
    'BC_CDN_TEMP_CARS',
    'BC_CDN_LOCATIONS',
    'BC_CDN_TEMP_LOCATIONS',
    'BC_CDN_CONTRACTS',
    'BC_CDN_TEMP_CONTRACTS',
    'BC_CDN_LICENSES',
    'BC_CDN_TEMP_LICENSES',
    'BC_CDN_MAINTENANCE',
    'BC_CDN_TEMP_MAINTENANCE',
  ]
  cdnVars.forEach((name, i) => {
    cdn[name] = path.join(cdnRoot, CDN_DIRS[i])
  })
  return {
    NODE_ENV: 'development',
    BC_DB_URI: mongoUri,
    DB_URI: mongoUri,
    BC_PORT: '4102',
    BC_WEBSITE_NAME: 'FleetRent',
    BC_BASE_CURRENCY: 'MAD',
    BC_JWT_SECRET: 'e2e-test-jwt-secret',
    BC_SMTP_HOST: 'localhost',
    BC_SMTP_PORT: '1025',
    BC_SMTP_USER: 'e2e-test',
    BC_SMTP_PASS: 'e2e-test',
    BC_SMTP_FROM: 'test@fleetrent.local',
    BC_ADMIN_HOST: 'http://localhost:3101',
    BC_FRONTEND_HOST: 'http://localhost:3102',
    BC_ADMIN_EMAIL: 'admin@bookcars.ma',
    // R13-SEC-01: BC_CONTACT_EMAIL is required at backend import time.
    // Test-only inbox, same value as the jest runner (info@fleetrent.local);
    // the real prod inbox still has to be set in Coolify env before deploy.
    BC_CONTACT_EMAIL: 'info@fleetrent.local',
    BC_REMINDERS_SCHEDULER: 'off',
    BC_CHECKOUT_SWEEPER: 'off',
    ...cdn,
  }
}

export { repoRoot, cdnRoot }
