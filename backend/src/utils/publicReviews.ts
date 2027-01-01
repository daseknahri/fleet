import * as bookcarsTypes from ':bookcars-types'

/**
 * R36 gap-hunt #11 (2027-01-01) — public review text on the car page.
 *
 * Pure mapping/predicate helpers so the PII whitelist and the publish
 * rule are unit-testable without a database. The public payload is a
 * whitelist ONLY: stars, text, reviewer first name, month/year and car
 * model. Never email, phone, plate, booking reference, full name or an
 * exact date. No fake reviews ever: an empty list stays empty.
 */

export interface PublicReview {
  stars: number
  text: string | null
  reviewerFirstName: string | null
  monthYear: string
  carModel: string
}

export interface ReviewBookingShape {
  lifecycle?: string
  status?: string
  deletedAt?: Date | string | null
  car?: unknown
}

export interface ReviewRowShape {
  stars: number
  comment?: string | null
  createdAt?: Date | string
  hiddenAt?: Date | string | null
  attributionStrippedAt?: Date | string | null
  driverFullName?: string | null
  booking?: ReviewBookingShape | null
}

/** First name only — the rest of the name never leaves the server. */
export const reviewerFirstName = (
  fullName?: string | null,
  attributionStrippedAt?: Date | string | null,
): string | null => {
  if (attributionStrippedAt) {
    return null
  }
  const first = String(fullName || '').trim().split(/\s+/)[0]
  return first || null
}

/** 'YYYY-MM' — month/year precision only, never an exact date. */
export const monthYearOf = (date?: Date | string): string => {
  const d = date ? new Date(date) : new Date()
  const month = String(d.getUTCMonth() + 1).padStart(2, '0')
  return `${d.getUTCFullYear()}-${month}`
}

/**
 * Publish rule: only a booking-linked rating from a completed rental
 * publishes. No booking link, an incomplete/cancelled/void/trashed
 * booking, a booking for another car, or a hidden review never appears
 * publicly. Default state is published; hide is the agency's control.
 */
export const isPublishableReview = (row: ReviewRowShape, carId: string): boolean => {
  if (row.hiddenAt) {
    return false
  }
  const booking = row.booking
  if (!booking) {
    return false
  }
  if (booking.deletedAt) {
    return false
  }
  if (booking.lifecycle !== bookcarsTypes.ContractLifecycle.Completed) {
    return false
  }
  if (booking.status === bookcarsTypes.BookingStatus.Cancelled
    || booking.status === bookcarsTypes.BookingStatus.Void) {
    return false
  }
  if (booking.car !== undefined && booking.car !== null
    && String(booking.car) !== String(carId)) {
    return false
  }
  return true
}

export const toPublicReview = (row: ReviewRowShape, carModel: string): PublicReview => ({
  stars: row.stars,
  // Erasure (#6): stripped attribution also removes the free text,
  // which can identify the person; stars stay for aggregate integrity.
  text: row.attributionStrippedAt ? null : (row.comment?.trim() ? row.comment.trim() : null),
  reviewerFirstName: reviewerFirstName(row.driverFullName, row.attributionStrippedAt),
  monthYear: monthYearOf(row.createdAt),
  carModel,
})

/**
 * Aggregate header over the VISIBLE (publishable) set only. With
 * nothing hidden this equals the car's stored rating/ratingCount,
 * which keep counting every booking-linked rating — one source of
 * rows, no second truth.
 */
export const visibleAggregate = (rows: { stars: number }[]): { average: number | null, count: number } => {
  const count = rows.length
  if (count === 0) {
    return { average: null, count: 0 }
  }
  const total = rows.reduce((sum, row) => sum + row.stars, 0)
  return { average: Math.round((total / count) * 100) / 100, count }
}
