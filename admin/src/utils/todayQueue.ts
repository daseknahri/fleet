/**
 * Full-SAAS gap hunt 2026-12-24 (Track D) — Today queue ordering.
 * Pure: given the bookings the dashboard already loads, produce the
 * one-next-action order (now/overdue, awaiting confirmation, today
 * pickups, today returns, tomorrow preview). No new endpoint.
 */
export interface TodayBookingLike {
  _id?: string
  from?: string | Date
  to?: string | Date
  lifecycle?: string
  status?: string
  channel?: string
  expireAt?: string | Date | null
  deletedAt?: string | Date | null
}
const t = (d?: string | Date) => (d ? new Date(d).getTime() : Number.NaN)
const sameDay = (a: number, b: Date) => {
  const d = new Date(a)
  return d.getFullYear() === b.getFullYear() && d.getMonth() === b.getMonth() && d.getDate() === b.getDate()
}
// Full-process 25 Dec 2026: lifecycle-cancelled (no-show/breakdown
// close) and trashed rows are terminal too — they queued as
// pickups/awaiting and sent the operator to dead contracts.
const terminal = (b: TodayBookingLike) => ['cancelled', 'void'].includes(String(b.status || '').toLowerCase())
  || ['completed', 'cancelled'].includes(String(b.lifecycle || '').toLowerCase())
  || !!b.deletedAt

/** Website (or any) Draft that still needs a human confirmation. */
export const awaitingConfirmation = <T extends TodayBookingLike>(bookings: T[], now = new Date()): T[] => (bookings || [])
  .filter((b) => !terminal(b) && (!b.lifecycle || b.lifecycle === 'draft')
    // An expired checkout hold and a past-pickup draft can no longer
    // be confirmed (CONFIRM_PAST_PICKUP) — never queue them as the
    // operator's next action.
    && !(b.expireAt && t(b.expireAt) <= now.getTime())
    && !(t(b.from) < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()))
  .sort((a, b) => t(a.from) - t(b.from))

export const buildTodayQueue = <T extends TodayBookingLike>(bookings: T[], now = new Date()) => {
  const live = (bookings || []).filter((b) => !terminal(b))
  const overdueReturns = live
    .filter((b) => b.lifecycle === 'active' && t(b.to) < now.getTime())
    .sort((a, b) => t(a.to) - t(b.to))
  const awaiting = awaitingConfirmation(live, now)
  const pickupsToday = live
    .filter((b) => sameDay(t(b.from), now) && b.lifecycle !== 'active' && b.lifecycle !== 'returnReview')
    .sort((a, b) => t(a.from) - t(b.from))
  const returnsToday = live
    .filter((b) => sameDay(t(b.to), now) && b.lifecycle === 'active')
    .sort((a, b) => t(a.to) - t(b.to))
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const tomorrowPickups = live.filter((b) => sameDay(t(b.from), tomorrow) && b.lifecycle !== 'active' && b.lifecycle !== 'returnReview')
  const tomorrowReturns = live.filter((b) => sameDay(t(b.to), tomorrow) && b.lifecycle === 'active')
  return { overdueReturns, awaiting, pickupsToday, returnsToday, tomorrowPickups, tomorrowReturns }
}

/** Evening closing checklist state, derived from figures already on screen. */
export const closingChecklist = (input: {
  cashSessionOpen: boolean | null
  unlinkedCount: number | null
  receivablesToday: number
  tomorrowPickups: number
  depositsHeldCount: number
}) => ([
  // null = not loaded / not readable for this role: unknown, never
  // rendered as done (truthful closing, Fullproc-D).
  { key: 'countDrawer', done: input.cashSessionOpen === null ? null : !input.cashSessionOpen },
  { key: 'linkUnlinked', done: input.unlinkedCount === null ? null : input.unlinkedCount === 0, count: input.unlinkedCount ?? undefined },
  { key: 'receivables', done: input.receivablesToday === 0, count: input.receivablesToday },
  { key: 'depositsHeld', done: true, count: input.depositsHeldCount },
  { key: 'tomorrow', done: true, count: input.tomorrowPickups },
])
