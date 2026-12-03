// Smoke — proves the harness boots: API healthy, frontend + admin serving.
import { test, expect } from '@playwright/test'

const API_URL = process.env.E2E_API_URL || 'http://localhost:4102'
const ADMIN_URL = process.env.E2E_ADMIN_URL || 'http://localhost:3101'

test('api health responds', async ({ request }) => {
  const res = await request.get(`${API_URL}/health`)
  expect(res.status()).toBe(200)
  const body = await res.json()
  expect(body.status).toBe('ok')
})

test('frontend serves', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('body')).toBeVisible()
})

test('admin serves', async ({ page }) => {
  await page.goto(`${ADMIN_URL}/sign-in`)
  // The admin email field is a plain text input (no type="email") — match
  // by name, scoped to the sign-in form (see e2e/setup/auth.setup.ts).
  await expect(page.locator('.signin-form input[name="email"]')).toBeVisible()
})
