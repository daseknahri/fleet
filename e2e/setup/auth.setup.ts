// Auth setup — runs once (project `setup`) before the specs.
// Signs in via the UI once per role and stores the sessions under
// e2e/.auth/ for the specs to reuse (Playwright storage state: cookies +
// localStorage). Specs run as the customer by default (see
// playwright.config.ts); admin blocks override with
// test.use({ storageState: './e2e/.auth/admin.json' }).
//
// Accounts are the repo-documented dev seed accounts
// (DEVELOPMENT_SEEDING.md) — local test env only, never production.
//
// The fields are matched by name, scoped to the sign-in form
// (.signin-form): the admin app's email field is a plain text input (no
// type="email"), so a type selector never matches it — and the frontend
// page carries a SECOND email input outside the form (header), which
// makes an unscoped role/name selector a strict-mode violation. The
// admin app renders in French by default, but names are language-free,
// so no per-app branching is needed.
import { test as setup, type Page } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const authDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.auth')
const ADMIN_URL = process.env.E2E_ADMIN_URL || 'http://localhost:3101'
const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'http://localhost:3102'

const ACCOUNTS = {
  admin: { url: ADMIN_URL, email: 'admin@bookcars.ma', password: 'B00kC4r5', file: 'admin.json' },
  supplier: { url: ADMIN_URL, email: 'dev-seed-supplier@bookcars.ma', password: 'B00kC4r5', file: 'supplier.json' },
  customer: { url: FRONTEND_URL, email: 'dev-seed-customer@bookcars.ma', password: 'B00kC4r5', file: 'customer.json' },
} as const

async function signIn(page: Page, url: string, email: string, password: string): Promise<void> {
  await page.goto(`${url}/sign-in`)
  await page.locator('.signin-form input[name="email"]').fill(email)
  await page.locator('.signin-form input[name="password"]').fill(password)
  await page.locator('.signin-form button[type="submit"]').click()
  // Success = we leave /sign-in (dashboard / home). Failure stays on the form.
  await page.waitForURL((u) => !u.pathname.includes('sign-in'), { timeout: 30_000 })
}

for (const [role, account] of Object.entries(ACCOUNTS)) {
  setup(`sign in as ${role}`, async ({ page }) => {
    await signIn(page, account.url, account.email, account.password)
    await page.context().storageState({ path: path.join(authDir, account.file) })
  })
}
