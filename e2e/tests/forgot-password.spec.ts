// NEW-02 (W7) — forgot-password form: a valid email must submit (the
// request reaches the API and the reset email is sent); an invalid
// email must show the client-side error instead of submitting.
// Before the fix the form overwrote react-hook-form's onChange without
// the setValue call every sibling form carries, so every valid email
// was rejected client-side ("Invalid email address") and zero requests
// left the browser.
import { test, expect } from '@playwright/test'
import { FRONTEND_URL } from '../helpers/test-data'
import { mailpitMessagesTo, waitForMailpitMessageTo } from '../helpers/mailpit'

const CUSTOMER_EMAIL = 'dev-seed-customer@bookcars.ma'

// The desktop project signs in as the customer by default; these tests
// run as a signed-out guest (the page redirects a signed-in user home).
test.use({ storageState: { cookies: [], origins: [] } })

test('valid email submits and the reset email arrives', async ({ page }) => {
  const mailBefore = new Set((await mailpitMessagesTo(CUSTOMER_EMAIL)).map((m) => m.id))
  await page.goto(`${FRONTEND_URL}/forgot-password`)
  await page.locator('.forgot-password-form input[name="email"]').fill(CUSTOMER_EMAIL)
  await page.locator('.forgot-password-form button[type="submit"]').click()
  // Sent state: the form hides and the confirmation block shows. Before
  // the fix the form stayed put with "Invalid email address" and zero
  // requests left the browser.
  await expect(page.locator('.forgot-password-form form')).toBeHidden()
  const reset = await waitForMailpitMessageTo(CUSTOMER_EMAIL, /Réinitialisation du mot de passe/i, 30_000, mailBefore)
  expect(reset.subject.length).toBeGreaterThan(0)
})

test('invalid email shows the client-side error and sends nothing', async ({ page }) => {
  const mailBefore = new Set((await mailpitMessagesTo(CUSTOMER_EMAIL)).map((m) => m.id))
  await page.goto(`${FRONTEND_URL}/forgot-password`)
  await page.locator('.forgot-password-form input[name="email"]').fill('not-an-email')
  await page.locator('.forgot-password-form button[type="submit"]').click()
  // Still on the form, with the validation error showing (language-free:
  // any non-empty helper text under the email field).
  await expect(page.locator('.forgot-password-form form')).toBeVisible()
  await expect(page.locator('.forgot-password-form .MuiFormHelperText-root').first()).not.toBeEmpty()
  // No reset mail was triggered by the invalid submit.
  await page.waitForTimeout(3_000)
  expect((await mailpitMessagesTo(CUSTOMER_EMAIL)).filter((m) => !mailBefore.has(m.id))).toHaveLength(0)
})
