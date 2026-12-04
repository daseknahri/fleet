// Customer checkout page (frontend app, /checkout).
// Signed-in customers see no driver form (it renders for guests only),
// so the suite's main flow signs in first and only touches the payment
// radios + the Book button. payLater ("Pay at pickup") is never the
// default — it must be clicked explicitly. On payLater success there is
// NO navigation: the same page renders "Congratulations!" inline, and the
// bookingId comes from the POST /api/checkout response, not the URL.
import type { Page } from '@playwright/test'

export class CustomerCheckoutPage {
  constructor(private page: Page) {}

  async choosePayLater(): Promise<void> {
    await this.page.locator('.payment-options input[value="payLater"]').click()
  }

  /** Clicks "Book now" and returns the bookingId from the checkout response. */
  async submitAndCaptureBookingId(): Promise<string> {
    const responsePromise = this.page.waitForResponse(
      (res) => res.url().includes('/api/checkout') && res.request().method() === 'POST',
    )
    await this.page.locator('#checkout-form .btn-checkout').click()
    const response = await responsePromise
    const body = (await response.json()) as { bookingId?: string }
    if (!body.bookingId) {
      throw new Error(`checkout response had no bookingId: ${JSON.stringify(body)}`)
    }
    return body.bookingId
  }

  /** Asserts the inline payLater success state on the same page.
   * Bilingual: the seed customer renders the frontend in French
   * ('Félicitation!' / 'Référence de réservation'). */
  async expectPayLaterSuccess(): Promise<void> {
    await this.page.getByText(/Congratulations|Félicitation/i).waitFor()
    await this.page.getByText(/Booking reference|Référence de réservation/i).waitFor()
  }
}
