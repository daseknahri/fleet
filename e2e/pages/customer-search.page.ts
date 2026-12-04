// Customer search — home page SearchForm + /search results (frontend app).
// SearchForm lives inside `.home-search` on `/` (a second instance hides
// in closed dialogs — always scope to `.home-search`). Locations are MUI
// Autocomplete fields (LocationSelectList): click the input, type a
// substring, click the `option` row by role — the dropdown is portaled
// to the end of <body>, outside `.home-search`, so it must be matched
// on the whole page. Enter is swallowed, do not use it. Dates default to today+3d 10:00 → +3d and are already valid, so the
// suite leaves them alone. "Return to same location" is checked by
// default, so drop-off = pickup unless unchecked.
import type { Page } from '@playwright/test'
import { FRONTEND_URL } from '../helpers/test-data'

export class CustomerSearchPage {
  constructor(private page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto(`${FRONTEND_URL}/`)
    await this.page.locator('.home-search .home-search-form').waitFor()
    // The app sometimes reloads/redirects right after the first load
    // (language/session settle). Let it finish before touching the
    // Autocomplete, or a mid-fill navigation wipes the input.
    await this.page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
  }

  /** Picks a location in the pickup (or drop-off) Autocomplete.
   * The signed-in seed customer has language 'fr' (backend default),
   * so the frontend renders French — labels are matched bilingually.
   * The dropdown is a MUI Autocomplete popper portaled to the end of
   * <body> (OUTSIDE .home-search), so the option is matched by its
   * accessible role on the whole page, not inside the form scope. */
  async pickLocation(which: 'pickup' | 'dropoff', name: string): Promise<void> {
    const label =
      which === 'pickup'
        ? /Pick-up location|Lieu de prise en charge/i
        : /Drop-off location|Lieu de restitution/i
    const scope = this.page.locator('.home-search')
    // Retry once: if the app reloads mid-fill (navigation race) or the
    // form is left unresponsive after a reload, the input is wiped /
    // unclickable — reload and try again. Every action is bounded so a
    // stuck click fails fast instead of burning the test timeout.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const input = scope.getByLabel(label).first()
        await input.click({ timeout: 15_000 })
        await input.fill(name, { timeout: 15_000 })
        const option = this.page.getByRole('option', { name }).first()
        await option.waitFor({ state: 'visible', timeout: 10_000 })
        await option.click({ timeout: 10_000 })
        return
      } catch (err) {
        if (attempt === 1) {
          throw new Error(`pickLocation: no option for '${name}' after 2 attempts (last: ${err})`)
        }
        await this.page.goto(`${FRONTEND_URL}/`)
        await this.page.locator('.home-search .home-search-form').waitFor()
      }
    }
  }

  /** Unchecks "Return to same location" so the drop-off field appears. */
  async uncheckSameLocation(): Promise<void> {
    await this.page.locator('.home-search').getByLabel(/Return to same location|Restituer au même endroit/i).uncheck()
  }

  async search(): Promise<void> {
    await this.page.locator('.home-search .btn-search').click()
    await this.page.waitForURL((u) => u.pathname.includes('/search'))
  }

  /** Waits for the results and clicks "Choose this car" on the named card. */
  async chooseCar(name: string): Promise<void> {
    const card = this.page.locator('.car-container', { hasText: name }).first()
    await card.locator('.car-info-header .name').waitFor()
    await card.locator('.btn-book').click()
    await this.page.waitForURL((u) => u.pathname.includes('/checkout'))
  }

  /** Names of the cars currently listed (waits for the first card). */
  async listedCarNames(): Promise<string[]> {
    await this.page.locator('.car-container .car-info-header .name').first().waitFor()
    return this.page.locator('.car-container .car-info-header .name').allTextContents()
  }
}
