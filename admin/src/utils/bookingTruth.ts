/**
 * Opfix25 B (25 Dec 2026) - display truth for deposit + planned times.
 *
 * Deposit: a planned deposit (financial snapshot) with nothing held is
 * NOT "deposit 0 / no settlement needed" - it was waived or simply not
 * collected, and the screen must say which. Only a recorded disposition
 * (waived / returned outside the system) may read as settled.
 *
 * Planned times: a stored 00:00 (agency timezone) is a date-only plan
 * whose hour was never chosen. It must render as date + "time to
 * confirm", never as a fake exact midnight pickup/return.
 */

export type DepositCollectionState = 'held' | 'partial' | 'not-collected' | 'waived' | 'returned-outside' | 'none'

export const depositCollectionState = (
  planned: number | undefined | null,
  held: number | undefined | null,
  dispositionKind?: string | null,
): DepositCollectionState => {
  if (dispositionKind === 'waived') return 'waived'
  if (dispositionKind === 'returned-outside-system') return 'returned-outside'
  const plannedAmount = Number(planned || 0)
  const heldAmount = Number(held || 0)
  if (heldAmount > 0.005) return plannedAmount > heldAmount + 0.005 ? 'partial' : 'held'
  if (plannedAmount > 0.005) return 'not-collected'
  return 'none'
}

export const isAgencyMidnight = (value: Date | string | undefined | null): boolean => {
  if (!value) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Casablanca', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0)
  return get('hour') % 24 === 0 && get('minute') === 0 && get('second') === 0
}
