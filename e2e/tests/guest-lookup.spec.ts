// NEW-03 (W7) — guest booking lookup: a guest completes the lookup via
// the UI and lands on the booking without signing in; a signed-in
// user's flow is unaffected. Before the fix the Booking page's strict
// Layout signed the guest out and redirected home, so the ?session=
// capability path was unreachable from the UI.
import { test, expect, type Browser } from '@playwright/test'
import { Api } from '../helpers/api'
import { ADMIN_URL, FRONTEND_URL } from '../helpers/test-data'
import { CustomerSearchPage } from '../pages/customer-search.page'
import { CustomerCheckoutPage } from '../pages/customer-checkout.page'

const CUSTOMER_EMAIL = 'dev-seed-customer@bookcars.ma'

let cached: { bookingId: string; reference: string } | undefined

/** Books the Model 3 payLater via the UI (default +3d window — free:
 * overlap.spec uses the Model 3 only for +10d→+12d) and returns its
 * booking id + human reference. Created once per file run and reused. */
async function getLookupBooking(browser: Browser): Promise<{ bookingId: string; reference: string }> {
  if (cached) {
    return cached
  }
  const customerContext = await browser.newContext({ storageState: './e2e/.auth/customer.json' })
  try {
    const customerPage = await customerContext.newPage()
    const search = new CustomerSearchPage(customerPage)
    await search.goto()
    await search.pickLocation('pickup', 'San Francisco')
    await search.search()
    await search.chooseCar('Tesla Model 3')
    const checkout = new CustomerCheckoutPage(customerPage)
    await checkout.choosePayLater()
    const bookingId = await checkout.submitAndCaptureBookingId()
    await checkout.expectPayLaterSuccess()
    const adminContext = await browser.newContext({ storageState: './e2e/.auth/admin.json' })
    try {
      const adminPage = await adminContext.newPage()
      const adminApi = new Api(adminPage.request, ADMIN_URL)
      const booked = await adminApi.getBooking(bookingId)
      const reference = booked.reference as string | undefined
      if (!reference) {
        throw new Error(`booking ${bookingId} has no reference`)
      }
      cached = { bookingId, reference }
      return cached
    } finally {
      await adminContext.close()
    }
  } finally {
    await customerContext.close()
  }
}

test.describe('guest lookup', () => {
  // Signed-out guest: the desktop project signs in as the customer by
  // default, which would hide the defect (a signed-in user never hits
  // the strict Layout's sign-out).
  test.use({ storageState: { cookies: [], origins: [] } })

  test('guest completes the lookup and lands on the booking without signing in', async ({ page, browser }) => {
    const { bookingId, reference } = await getLookupBooking(browser)
    await page.goto(`${FRONTEND_URL}/booking-lookup`)
    await page.locator('.booking-lookup input[name="reference"]').fill(reference)
    await page.locator('.booking-lookup input[name="email"]').fill(CUSTOMER_EMAIL)
    await page.locator('.booking-lookup button[type="submit"]').click()
    // Lands on the booking detail with the session capability token —
    // before the fix the strict Layout signed the guest out to home.
    await expect(page).toHaveURL(new RegExp(`/booking\\?b=${bookingId}&session=`))
    await expect(page.locator('.booking')).toBeVisible()
  })
})

test.describe('signed-in flow unaffected', () => {
  test('signed-in customer opens the booking by id', async ({ page, browser }) => {
    const { bookingId } = await getLookupBooking(browser)
    await page.goto(`${FRONTEND_URL}/booking?b=${bookingId}`)
    await expect(page.locator('.booking')).toBeVisible()
  })
})
