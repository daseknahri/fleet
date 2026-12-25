/**
 * 25 Dec 2026 — reservation time defaults.
 *
 * Root cause of the "00:00 everywhere" report: the create forms had no
 * from/to defaults, so picking a day in the MUI date-time picker
 * landed at midnight and that midnight was stored as the planned
 * pickup/return time, even when the client took the car at 15:00.
 *
 * A walk-in / WhatsApp / phone reservation usually starts now, so the
 * pickup defaults to the current time (rounded to the picker's
 * 5-minute step) and the return to the same time the next day. Both
 * stay fully editable; changing the pickup day keeps its time, and a
 * return that would fall before the pickup is pushed to pickup + 1
 * day at the same time instead of being cleared back to midnight.
 */

export const roundedNow = (now = new Date()): Date => {
  const rounded = new Date(now)
  rounded.setSeconds(0, 0)
  const step = 5
  const minutes = Math.round(rounded.getMinutes() / step) * step
  rounded.setMinutes(minutes)
  return rounded
}

export const plusOneDaySameTime = (date: Date): Date => {
  const next = new Date(date)
  next.setDate(next.getDate() + 1)
  return next
}

export const defaultBookingWindow = (now = new Date()): { from: Date, to: Date } => {
  const from = roundedNow(now)
  return { from, to: plusOneDaySameTime(from) }
}

/**
 * Calendar-slot prefill (?from=&to=) can carry date-only midnights.
 * A midnight slot means "that day, no time chosen yet" — apply the
 * current time to the pickup and the same time to the return day so
 * the stored plan is never a misleading 00:00. A slot with a real
 * time is taken as-is.
 */
export const normalizeSlotWindow = (
  from: Date | null,
  to: Date | null,
  now = new Date(),
): { from?: Date, to?: Date } => {
  const isMidnight = (date: Date) => date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0
  const result: { from?: Date, to?: Date } = {}
  if (from && !Number.isNaN(from.getTime())) {
    result.from = new Date(from)
    if (isMidnight(result.from)) {
      const time = roundedNow(now)
      result.from.setHours(time.getHours(), time.getMinutes(), 0, 0)
    }
  }
  if (to && !Number.isNaN(to.getTime())) {
    result.to = new Date(to)
    if (isMidnight(result.to)) {
      const time = result.from || roundedNow(now)
      result.to.setHours(time.getHours(), time.getMinutes(), 0, 0)
    }
  }
  if (result.from && result.to && result.to <= result.from) {
    result.to = plusOneDaySameTime(result.from)
  }
  return result
}
