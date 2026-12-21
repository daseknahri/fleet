import * as bookcarsTypes from ':bookcars-types'
import { expiredDocumentOf } from '../src/utils/maintenanceSchedule'
import { renderNotificationTemplate } from '../src/utils/notificationTemplates'

// R8-47 (D11) + R8-32 template — pure-function tests, no DB, no app.
// Dates are built at noon UTC on a Casablanca wall day: noon UTC is
// always inside the same Casablanca wall day (offset 0 or +1), so the
// "today / tomorrow / yesterday" cases hold whatever the runner's TZ.

const noonUtc = (wallDayOffset: number): Date => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  const base = Date.UTC(Number(get('year')), Number(get('month')) - 1, Number(get('day')), 12)
  return new Date(base + wallDayOffset * 86400000)
}

describe('R8-47 (D11) — the expiry day is the last valid day', () => {
  it('a document expiring today does not block', () => {
    expect(expiredDocumentOf({ insuranceExpiryDate: noonUtc(0) })).toBeNull()
  })

  it('a document expiring tomorrow does not block', () => {
    expect(expiredDocumentOf({ insuranceExpiryDate: noonUtc(1) })).toBeNull()
  })

  it('a document that expired yesterday blocks', () => {
    const date = noonUtc(-1)
    expect(expiredDocumentOf({ insuranceExpiryDate: date })).toEqual({ label: 'Insurance', date })
  })

  it('a filed document expiring today does not block; one from yesterday does', () => {
    expect(expiredDocumentOf({
      documents: [{ kind: 'Registration', expiryDate: noonUtc(0) }],
    })).toBeNull()
    const date = noonUtc(-1)
    expect(expiredDocumentOf({
      documents: [{ kind: 'Registration', expiryDate: date }],
    })).toEqual({ label: 'Registration document', date })
  })

  it('renewed car-level vignette overrides an old filed vignette', () => {
    expect(expiredDocumentOf({
      vignetteExpiryDate: noonUtc(365),
      documents: [{ kind: 'vignette', expiryDate: noonUtc(-4) }],
    })).toBeNull()
  })

  it('filed vignette still blocks when no car-level date is set', () => {
    const date = noonUtc(-4)
    expect(expiredDocumentOf({
      documents: [{ kind: 'vignette', expiryDate: date }],
    })).toEqual({ label: 'Vignette', date })
  })

  it('expired car-level vignette blocks even with a fresh filed copy', () => {
    const date = noonUtc(-1)
    expect(expiredDocumentOf({
      vignetteExpiryDate: date,
      documents: [{ kind: 'vignette', expiryDate: noonUtc(365) }],
    })).toEqual({ label: 'Vignette', date })
  })

  it('a missing date never blocks', () => {
    expect(expiredDocumentOf({})).toBeNull()
    expect(expiredDocumentOf(null)).toBeNull()
  })
})

describe('R8-32 — the overdue template carries the close reason only when present', () => {
  const vars = {
    date: '2026-11-28', car: 'Clio (AA-123-AA)', driver: 'Jane Doe',
    amount: 200, currency: 'MAD', repeatCount: 1, days: 3,
  }
  it('appends the close note when a reason is given', () => {
    const rendered = renderNotificationTemplate('auto.overdue', 'en', { ...vars, reason: 'Customer will wire the balance tomorrow' })
    expect(rendered.body).toMatch(/Close note: Customer will wire the balance tomorrow/)
  })

  it('renders unchanged when no reason is given', () => {
    const rendered = renderNotificationTemplate('auto.overdue', 'en', vars)
    expect(rendered.body).toMatch(/reminder #1\.$/)
    expect(rendered.body).not.toMatch(/Close note/)
  })
})
