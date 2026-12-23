// Admin booking detail page (admin app, /update-booking?b=<id>) — French UI.
// ContractOperations lives in `[data-testid="contract-operations"]`:
// one shared inspection form (Odomètre, Carburant %, photo/signature
// uploads) serves both the Handover ("Remise", lifecycle draft/confirmed)
// and Return ("Retour", lifecycle active) legs. The three hidden file
// inputs are, in DOM order, slot / photo / signature — the photo input
// is nth(1). Charges: Type select + Montant + Motif, button
// "Ajouter des frais"; Approve/Reject per pending row. Complete
// ("Terminer le contrat", lifecycle returnReview only) needs a fresh PDF
// snapshot after the last charge decision — the spec creates it via the
// API (see Api.createSnapshot). Record payment is NOT on this page —
// it lives on /payments (the suite records payments via the API).
import type { Page } from '@playwright/test'
import { ADMIN_URL } from '../helpers/test-data'

/** A valid 1x1 transparent PNG, for the mandatory inspection photo. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

export class AdminBookingDetailPage {
  constructor(private page: Page) {}

  private get ops() {
    return this.page.locator('[data-testid="contract-operations"]')
  }

  async goto(bookingId: string): Promise<void> {
    await this.page.goto(`${ADMIN_URL}/update-booking?b=${bookingId}`)
    await this.ops.waitFor()
  }

  /** "Confirmer la réservation" — Owner/Manager, lifecycle draft, status pending/reserved. */
  async confirmReservation(): Promise<void> {
    // R13-FE-05: the booking-state strip duplicates this action above
    // the form, so scope to the form (the stack button), not the strip.
    await this.page.locator('form').getByRole('button', { name: 'Confirmer la réservation' }).click()
    await this.page.getByText('Réservation confirmée').waitFor()
  }

  private async fillInspection(odometer: string, fuelLevel: string): Promise<void> {
    await this.ops.getByLabel('Odomètre').fill(odometer)
    await this.ops.getByLabel('Carburant %').fill(fuelLevel)
  }

  private async uploadPhoto(): Promise<void> {
    const photoInput = this.ops.locator('input[type="file"]').nth(1)
    await photoInput.setInputFiles({ name: 'inspection.png', mimeType: 'image/png', buffer: TINY_PNG })
  }

  /** Handover: fills the inspection form, uploads a photo, clicks "Remise". */
  async handover(odometer: string, fuelLevel: string): Promise<void> {
    await this.fillInspection(odometer, fuelLevel)
    await this.uploadPhoto()
    await this.ops.getByRole('button', { name: 'Remise', exact: true }).click()
  }

  /** Return: fills the inspection form, checks "Lavé", uploads a photo, clicks "Retour". */
  async returnCar(odometer: string, fuelLevel: string): Promise<void> {
    await this.fillInspection(odometer, fuelLevel)
    await this.uploadPhoto()
    // The wash answer is required at completion when a wash fee is
    // configured; checking it is harmless when it is not.
    await this.ops.getByLabel('Lavé').check().catch(() => {})
    await this.ops.getByRole('button', { name: 'Retour', exact: true }).click()
  }

  async addCharge(typeLabel: string, amount: string, reason: string): Promise<void> {
    await this.ops.getByLabel('Type').first().click()
    await this.page.getByRole('option', { name: typeLabel, exact: false }).first().click()
    // R13-FE-05: getByLabel('Montant') also matches the charges help-icon
    // button (its aria-label mentions 'montant'); scope to the input.
    await this.ops.getByRole('spinbutton', { name: 'Montant' }).fill(amount)
    // Same help-icon collision for 'Motif' (aria-label mentions 'motif').
    await this.ops.getByRole('textbox', { name: 'Motif', exact: true }).fill(reason)
    await this.ops.getByRole('button', { name: 'Ajouter des frais' }).click()
  }

  /** Approves the first pending charge row (must NOT be the creator — four-eyes). */
  async approveFirstPendingCharge(): Promise<void> {
    await this.ops.getByRole('button', { name: 'Approuver' }).first().click()
  }

  /** Completes the contract: deposit kept/returned are automatic
   * (read-only, reservation core 2026-12-23); verify the auto kept
   * amount, pick the return method, then "Terminer le contrat". */
  async complete(kept: string, method: string): Promise<void> {
    // Capture the complete response: a refused complete (e.g. no open
    // cash session) must fail fast with the server's reason, not hang
    // on the success text until the test times out.
    const responsePromise = this.page.waitForResponse(
      (res) => res.url().includes('/complete') && res.request().method() === 'POST',
    )
    const keptField = this.ops.getByLabel(/Conservé sur la caution/)
    if ((await keptField.inputValue()) !== kept) {
      throw new Error(`auto kept-from-deposit ${await keptField.inputValue()} !== expected ${kept}`)
    }
    // 'Méthode' is a select (cash/wire) in the settlement section.
    await this.ops.getByRole('combobox', { name: 'Méthode' }).click()
    await this.page.getByRole('option', { name: method, exact: false }).first().click()
    await this.ops.getByRole('button', { name: 'Terminer le contrat' }).click()
    const response = await responsePromise
    if (response.status() >= 300) {
      throw new Error(`complete failed: ${response.status()} ${await response.text()}`)
    }
    // No UI confirmation to wait for: COMPLETED_BANNER ('Contrat
    // terminé') is defined in the lang files but never rendered by the
    // admin app, so the success text does not exist. The caller polls
    // the lifecycle to 'completed' via the API instead.
  }

  async isCompleted(): Promise<boolean> {
    return this.page
      .getByText('Ce contrat est terminé')
      .isVisible()
      .catch(() => false)
  }
}
