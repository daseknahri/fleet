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

import { agencyTimeZone } from './agencyDateCore'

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
    // R35: configured agency zone (VITE_BC_TIMEZONE), not a literal.
    timeZone: agencyTimeZone(), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0)
  return get('hour') % 24 === 0 && get('minute') === 0 && get('second') === 0
}

/**
 * Opfix26 B - a planned endpoint at stored 00:00 means the hour was
 * never chosen, so the priced day count (wall-calendar ceil, e.g.
 * 25->27 Dec 00:00 = exactly 2) is provisional: correcting one end
 * to a real hour can move the ceil. The count itself is NOT changed
 * here (money truth needs the real times first); screens label it
 * provisional and new bookings must pick real times.
 */
export const plannedTimesUnconfirmed = (
  from: Date | string | undefined | null,
  to: Date | string | undefined | null,
): boolean => isAgencyMidnight(from) || isAgencyMidnight(to)

/** Opfix26 B - below a quarter tank at handover/return is flagged. */
export const LOW_FUEL_THRESHOLD_PERCENT = 25

export const isLowFuel = (fuelLevel: number | undefined | null): boolean => (
  typeof fuelLevel === 'number' && Number.isFinite(fuelLevel)
  && fuelLevel < LOW_FUEL_THRESHOLD_PERCENT
)

export type ProofUiVisibility = {
  guidedPhotos: boolean
  qr: boolean
  qrKind: 'photos-video' | 'video' | 'photos' | null
  photoUpload: boolean
  videoUpload: boolean
}

/**
 * Opfix26 B - what the inspection proof UI may offer per effective
 * mode. Video-only (incl. the non-explicit default) must not show a
 * guided-photos progress or a "photos+video" QR label; photos-only
 * must not offer video; none offers neither. The QR itself stays
 * available wherever phone proof is accepted, labelled by what it
 * actually captures for the mode.
 */
export const proofUiVisibility = (mode: string, explicit: boolean): ProofUiVisibility => {
  if (explicit && mode === 'none') {
    return { guidedPhotos: false, qr: false, qrKind: null, photoUpload: false, videoUpload: false }
  }
  if (explicit && mode === 'photosOnly') {
    return { guidedPhotos: true, qr: true, qrKind: 'photos', photoUpload: true, videoUpload: false }
  }
  if (explicit && mode === 'photosAndVideo') {
    return { guidedPhotos: true, qr: true, qrKind: 'photos-video', photoUpload: true, videoUpload: true }
  }
  // Explicit video-only, and the non-explicit video default.
  return { guidedPhotos: false, qr: true, qrKind: 'video', photoUpload: false, videoUpload: true }
}

/**
 * Opfix27 A - mirror of backend paymentDue.effectivePaymentDueBy
 * (keep the two in sync): a stored due strictly between pickup-7d
 * and pickup with no audited explicit override is an old
 * confirm-instant stamp and reads as due at pickup, never overdue
 * before handover. The deliberate pickup-7d advance deadline, dues
 * at/after pickup, and explicit overrides read exactly as stored.
 * The stored row is never rewritten.
 */
export const effectivePaymentDueBy = (
  stored: Date | string | undefined | null,
  from: Date | string | undefined | null,
  explicitOverride = false,
): Date | undefined => {
  if (!stored) return undefined
  const dueAt = new Date(stored).getTime()
  if (Number.isNaN(dueAt)) return undefined
  if (explicitOverride || !from) return new Date(dueAt)
  const pickupAt = new Date(from).getTime()
  if (Number.isNaN(pickupAt)) return new Date(dueAt)
  const advanceDeadline = pickupAt - 7 * 24 * 60 * 60 * 1000
  if (dueAt > advanceDeadline && dueAt < pickupAt) return new Date(pickupAt)
  return new Date(dueAt)
}

export const isPaymentOverdue = (
  stored: Date | string | undefined | null,
  from: Date | string | undefined | null,
  now = new Date(),
  explicitOverride = false,
): boolean => {
  const effective = effectivePaymentDueBy(stored, from, explicitOverride)
  return !!effective && effective.getTime() < now.getTime()
}
