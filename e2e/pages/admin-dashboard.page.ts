// Admin dashboard page (admin app, /dashboard) — French UI.
// Availability card (`.agency-dashboard__metric--blue`): label
// "Véhicules disponibles", value "{available} / {total}", detail
// "{onRent} En location". Fleet counts come from
// GET /api/dashboard/summary: fleet { total, available, onRent }.
// A late-return car counts in onRent (Wave 6).
import type { Page } from '@playwright/test'
import { ADMIN_URL } from '../helpers/test-data'

export class AdminDashboardPage {
  constructor(private page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto(`${ADMIN_URL}/dashboard`)
    await this.page.locator('.agency-dashboard__metric--blue').first().waitFor()
  }

  /** Raw text of the availability card, e.g. "Véhicules disponibles 4 / 5 1 En location". */
  async availabilityText(): Promise<string> {
    const card = this.page.locator('.agency-dashboard__metric--blue').first()
    return ((await card.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  }
}
