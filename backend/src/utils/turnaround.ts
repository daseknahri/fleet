/**
 * Full-SAAS gap hunt 2026-12-24 (Track D) — turnaround buffer.
 * Recommended 60 minutes between a return and the next pickup of the
 * same car (wash/fuel/inspect), agency-configurable 0..1440 in
 * AgencyReturnSettings.turnaroundMinutes. Enforcement applies only
 * when the agency sets it (absent = legacy back-to-back allowed), so
 * existing agencies are never silently re-ruled. Flagged for Electri.
 * Pure predicate; enforcement lives in
 * bookingReservationHelper.checkBookingAvailability.
 */
export const DEFAULT_TURNAROUND_MINUTES = 60
export const MAX_TURNAROUND_MINUTES = 1440

export const normalizeTurnaroundMinutes = (value: unknown): number => {
  if (value === undefined || value === null) return DEFAULT_TURNAROUND_MINUTES
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_TURNAROUND_MINUTES
  return Math.min(MAX_TURNAROUND_MINUTES, Math.max(0, Math.round(n)))
}

/**
 * True when [from,to) is closer than the buffer to an existing
 * [otherFrom,otherTo) on the same car. Exact back-to-back
 * (to === otherFrom) conflicts when buffer > 0, is fine at buffer 0.
 */
export const withinTurnaround = (
  from: Date, to: Date, otherFrom: Date, otherTo: Date, bufferMinutes: number,
): boolean => {
  const bufferMs = normalizeTurnaroundMinutes(bufferMinutes) * 60 * 1000
  if (bufferMs === 0) return from < otherTo && to > otherFrom
  return from.getTime() < otherTo.getTime() + bufferMs
    && to.getTime() + bufferMs > otherFrom.getTime()
}
