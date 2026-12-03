import { defineConfig, devices } from '@playwright/test'

// Gestion Auto E2E suite.
// Runs headless against the LOCAL laptop build backed by a single-node
// in-memory MongoDB replica set. NOTHING here touches production: no
// Coolify, no live DB, no live bookings.
// One command: `npm run test:e2e`  (or `npx playwright test`).
//
// Ports are deliberately NOT the dev defaults (3001/3002/4002): the laptop
// already has other software on 3001 (Dolphin Anty answers it with its
// own JSON API, which Playwright's webServer readiness check mistakes
// for the admin app) and the Docker dev stack holds 3002 (container admin
// app) and 4002 (container backend). The suite uses admin 3101, frontend
// 3102, backend 4102. The frontends' .env pins VITE_BC_API_HOST to
// localhost (not 127.0.0.1): the backend sets the auth cookie with
// Domain=localhost (BC_AUTH_COOKIE_DOMAIN default), and a Domain=localhost
// cookie is only sent back to the hostname "localhost" — never to
// 127.0.0.1. So every E2E URL (browser pages AND the API host the
// frontends call) must be localhost, or sign-in would not stick.
// Chromium resolves localhost to ::1 first and falls back to 127.0.0.1;
// the servers bind loopback, so the fallback always lands.

const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'http://localhost:3102'
const ADMIN_URL = process.env.E2E_ADMIN_URL || 'http://localhost:3101'

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  // Money flows share seeded cars/bookings — run serially.
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  globalTimeout: 30 * 60_000,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: FRONTEND_URL,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // NOTE: no `webServer` entries on purpose. Playwright starts webServers
  // BEFORE globalSetup runs, so a server that needs globalSetup's output
  // (the in-memory DB URI, the .env.local overrides) deadlocks. Global
  // setup owns the servers instead: it starts backend :4102, frontend
  // :3102 and admin :3101 after the DB + seed, waits for each, and
  // global teardown stops them (see e2e/global-setup.ts).
  projects: [
    // Signs in once per role (admin / supplier / customer) and stores the
    // sessions under e2e/.auth/ for the other projects to reuse.
    { name: 'setup', testMatch: /setup\/auth\.setup\.ts/ },
    {
      name: 'desktop',
      testMatch: /tests\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        storageState: './e2e/.auth/customer.json',
      },
      dependencies: ['setup'],
    },
    {
      // Mobile is the hard bar for GA: only the full booking flow runs here.
      name: 'mobile',
      testMatch: /tests\/booking-flow\.spec\.ts/,
      use: {
        ...devices['Pixel 5'],
        storageState: './e2e/.auth/customer.json',
      },
      dependencies: ['setup'],
    },
  ],
})
