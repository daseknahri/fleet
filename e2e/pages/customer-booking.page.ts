// Customer booking page (frontend app, /booking?b=<id>).
// Status renders as a disabled StatusList: a span `.bs-s-<value>` with
// the status text ("Pending", "Paid", ...). The balance line
// (`.booking-balance`) reads "Amount due at pickup: …" or "Nothing due
// at pickup — fully paid." The pay-balance button (`.booking-pay-balance`,
// "Pay the balance online") is visible only when outstandingBalance > 0
// AND the gateway is Stripe AND the signed-in user is the booking driver.
import type { Page } from '@playwright/test'
import { FRONTEND_URL } from '../helpers/test-data'

export class CustomerBookingPage {
  constructor(private page: Page) {}

  async goto(bookingId: string): Promise<void> {
    await this.page.goto(`${FRONTEND_URL}/booking?b=${bookingId}`)
    await this.page.locator('.booking-balance, .bs-s-pending, .bs-s-paid').first().waitFor({ timeout: 15_000 })
  }

  /** Status text shown on the page (e.g. "Pending"). */
  async statusText(): Promise<string> {
    const span = this.page.locator('span[class*="bs-s-"]').first()
    return (await span.textContent())?.trim() ?? ''
  }

  /** Status VALUE from the language-free CSS class (bs-s-<value>).
   * The seed customer renders the frontend in French, so the status
   * TEXT is localised — the class is the reliable assertion. The span
   * carries TWO bs-s-* classes (`bs-s-sv bs-s-pending`), so the value
   * must be matched against the known status list, not the first
   * `bs-s-` prefix (which would capture "sv"). */
  async statusValue(): Promise<string> {
    const cls = (await this.page.locator('span[class*="bs-s-"]').first().getAttribute('class')) ?? ''
    return cls.match(/bs-s-(void|pending|deposit|paidInFull|paid|reserved|cancelled)/)?.[1] ?? ''
  }

  /** Raw balance line text (e.g. "Amount due at pickup: $105"). */
  async balanceText(): Promise<string> {
    return (await this.page.locator('.booking-balance').first().textContent())?.trim() ?? ''
  }

  async payBalanceButtonVisible(): Promise<boolean> {
    return this.page.locator('.booking-pay-balance').isVisible().catch(() => false)
  }
}
