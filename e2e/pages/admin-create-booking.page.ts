// Admin create-booking page (admin app, /create-booking) — French UI.
// The five pickers are MUI Autocomplete (MultipleSelect, single mode):
// click the input, type to filter, click the listbox option — Enter is
// swallowed, never press it. Status is a MUI Select (not Autocomplete):
// only "En cours" (pending) / "Annulée" (cancelled) are selectable at
// create. Dates are MUI DateTimePicker section inputs, fr locale
// dd/MM/yyyy HH:mm, From >= today, To >= From + 1 day. Submit button
// "Créer" navigates to `/` on success (no toast). Overlap: the picker
// itself refuses overlapping dates (shouldDisableDate reverts them to
// the previous values once the car's reserved periods load), so the
// submit-time warning text is unreachable in this build — the refusal
// is asserted by the reverted dates + no navigation, not by the text.
import type { Page } from '@playwright/test'
import { ADMIN_URL } from '../helpers/test-data'

export interface CreateBookingForm {
  supplier: string
  driver: string
  pickupLocation: string
  dropOffLocation: string
  car: string
  from: string // dd/MM/yyyy HH:mm
  to: string // dd/MM/yyyy HH:mm
  status: string // e.g. 'En cours'
}

export class AdminCreateBookingPage {
  constructor(private page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto(`${ADMIN_URL}/create-booking`)
    await this.page.getByRole('button', { name: 'Créer', exact: true }).waitFor()
  }

  /** Picks an option from a MUI Autocomplete labelled `label`. */
  private async pick(label: string, option: string): Promise<void> {
    const field = this.page.getByLabel(label, { exact: false }).first()
    await field.click()
    await field.fill(option)
    await this.page.getByRole('option', { name: option, exact: false }).first().click()
  }

  /** Picks an option from a MUI Select labelled `label`. */
  private async select(label: string, option: string): Promise<void> {
    await this.page.getByLabel(label, { exact: false }).first().click()
    await this.page.getByRole('option', { name: option, exact: false }).first().click()
  }

  private async fillDate(label: string, value: string): Promise<void> {
    // MUI X picker with SECTION inputs (day/month/year/hour/minute as
    // contenteditable spinbuttons). Typing digits into the focused
    // section is the interaction the field is built for — fill() sets
    // the text but the field can drop it, and Escape reverts an
    // uncommitted edit. So: click each section, type its digits, Tab
    // out to commit, then read the sections back and fail loudly if
    // they did not take.
    const [datePart, timePart] = value.split(' ')
    const [day, month, year] = datePart.split('/')
    const [hour, minute] = timePart.split(':')
    const parts = [day, month, year, hour, minute]
    const group = this.page.getByLabel(label, { exact: false }).first()
    const sections = group.locator('[role="spinbutton"]')
    for (let i = 0; i < parts.length; i++) {
      await sections.nth(i).click()
      await this.page.keyboard.type(parts[i])
    }
    await this.page.keyboard.press('Tab')
    const got = await sections.allTextContents()
    if (got.join('/') !== parts.join('/')) {
      throw new Error(`fillDate ${label}: sections are ${JSON.stringify(got)}, wanted ${JSON.stringify(parts)}`)
    }
  }

  async fill(form: CreateBookingForm): Promise<void> {
    await this.pick('Fournisseur', form.supplier)
    await this.pick('Conducteur', form.driver)
    await this.pick('Lieu de prise en charge', form.pickupLocation)
    await this.pick('Lieu de restitution', form.dropOffLocation)
    await this.pick('Voiture', form.car)
    await this.fillDate('Début', form.from)
    await this.fillDate('Fin', form.to)
    await this.select('Statut', form.status)
  }

  /** Submits and returns the created booking id from the API response. */
  async submitAndCaptureBookingId(): Promise<string> {
    const responsePromise = this.page.waitForResponse(
      (res) => res.url().includes('/api/create-booking') && res.request().method() === 'POST',
    )
    await this.page.getByRole('button', { name: 'Créer', exact: true }).click()
    const response = await responsePromise
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null
    const booking = (body?.booking ?? body) as Record<string, unknown> | null
    const id = booking?._id as string | undefined
    if (!id) {
      throw new Error(`create-booking response had no booking id: ${JSON.stringify(body)}`)
    }
    return id
  }

  /** Submits the form with overlapping dates. */
  async submitOverlapAttempt(form: CreateBookingForm): Promise<void> {
    // The guard reads the chosen car's reserved periods, loaded by
    // GET /api/car/:id/reserved-periods when the car is picked — arm
    // the wait BEFORE filling so the request cannot slip past it.
    const reservedPromise = this.page
      .waitForResponse((res) => res.url().includes('/reserved-periods'), { timeout: 10_000 })
      .catch(() => null)
    // ORDER: the dates go in BEFORE the car is picked. Once the car
    // is picked the reserved periods load and the picker's
    // shouldDisableDate rejects overlapping typed dates (the field
    // keeps its old value, so the form never holds an overlap).
    await this.pick('Fournisseur', form.supplier)
    await this.pick('Conducteur', form.driver)
    await this.pick('Lieu de prise en charge', form.pickupLocation)
    await this.pick('Lieu de restitution', form.dropOffLocation)
    await this.fillDate('Début', form.from)
    await this.fillDate('Fin', form.to)
    await this.pick('Voiture', form.car)
    await this.select('Statut', form.status)
    await reservedPromise
    await this.page.getByRole('button', { name: 'Créer', exact: true }).click()
  }

  /** Reads the Début/Fin pickers' current values as 'dd/MM/yyyy HH:mm'. */
  async dateValues(): Promise<{ from: string; to: string }> {
    const read = async (label: string): Promise<string> => {
      const sections = this.page
        .getByLabel(label, { exact: false })
        .first()
        .locator('[role="spinbutton"]')
      const parts = await sections.allTextContents()
      return `${parts[0]}/${parts[1]}/${parts[2]} ${parts[3]}:${parts[4]}`
    }
    return { from: await read('Début'), to: await read('Fin') }
  }
}
