import fs from 'fs'
import path from 'path'
import { isCasablancaMidnight, unconfirmedMidnightError } from '../src/utils/casablancaWall'
import { effectivePaymentDueBy, isPaymentOverdue } from '../src/utils/paymentDue'
import {
  effectivePaymentDueBy as adminEffectivePaymentDueBy,
  isPaymentOverdue as adminIsPaymentOverdue,
} from '../../admin/src/utils/bookingTruth'
import {
  isCasablancaMidnight as frontendIsCasablancaMidnight,
  effectivePaymentDueBy as frontendEffectivePaymentDueBy,
} from '../../frontend/src/utils/bookingTimes'
import { inspectUploadVisibility } from '../../frontend/src/utils/inspectUploadProof'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Opfix27 A - backend/storefront midnight creation guard', () => {
  it('Casablanca midnight is detected in agency time, real times are not', () => {
    // December: Casablanca is UTC+0, so 00:00Z is wall midnight.
    expect(isCasablancaMidnight('2026-12-27T00:00:00.000Z')).toBe(true)
    expect(isCasablancaMidnight('2026-12-27T03:10:00.000Z')).toBe(false)
    expect(isCasablancaMidnight('2026-12-27T00:00:30.000Z')).toBe(false)
    expect(isCasablancaMidnight(undefined)).toBe(false)
    expect(isCasablancaMidnight('not-a-date')).toBe(false)
    expect(frontendIsCasablancaMidnight('2026-12-27T00:00:00.000Z')).toBe(true)
    expect(frontendIsCasablancaMidnight('2026-12-27T10:00:00.000Z')).toBe(false)
  })

  it('creation with a midnight endpoint is refused with a clear code unless explicitly confirmed', () => {
    const pickup = unconfirmedMidnightError({
      from: '2026-12-27T00:00:00.000Z', to: '2026-12-29T10:00:00.000Z',
    })
    expect(pickup).toContain('BOOKING_TIME_UNCONFIRMED')
    expect(pickup).toContain('pickup')
    expect(pickup).toContain('confirmMidnightTimes')
    const ret = unconfirmedMidnightError({
      from: '2026-12-27T10:00:00.000Z', to: '2026-12-29T00:00:00.000Z',
    })
    expect(ret).toContain('BOOKING_TIME_UNCONFIRMED')
    expect(ret).toContain('return')
    const both = unconfirmedMidnightError({
      from: '2026-12-27T00:00:00.000Z', to: '2026-12-29T00:00:00.000Z',
    })
    expect(both).toContain('pickup and return')
    // A legitimate agreed 00:00 stays possible with the explicit flag.
    expect(unconfirmedMidnightError({
      from: '2026-12-27T00:00:00.000Z', to: '2026-12-29T00:00:00.000Z', confirmed: true,
    })).toBeNull()
    // Only the exact boolean confirms; truthy strings do not.
    expect(unconfirmedMidnightError({
      from: '2026-12-27T00:00:00.000Z', to: '2026-12-29T10:00:00.000Z',
      confirmed: 'yes' as unknown as boolean,
    })).toContain('BOOKING_TIME_UNCONFIRMED')
    expect(unconfirmedMidnightError({
      from: '2026-12-27T10:00:00.000Z', to: '2026-12-29T10:00:00.000Z',
    })).toBeNull()
  })

  it('editing an existing midnight booking is not trapped; moving to a new midnight is', () => {
    // Unchanged stored midnight endpoints (other-field edit): no refusal.
    expect(unconfirmedMidnightError({
      from: '2026-12-27T00:00:00.000Z', to: '2026-12-29T00:00:00.000Z',
      previousFrom: '2026-12-27T00:00:00.000Z', previousTo: '2026-12-29T00:00:00.000Z',
    })).toBeNull()
    // Moving the return to a different midnight day introduces a new
    // placeholder: refused without confirmation.
    expect(unconfirmedMidnightError({
      from: '2026-12-27T00:00:00.000Z', to: '2026-12-30T00:00:00.000Z',
      previousFrom: '2026-12-27T00:00:00.000Z', previousTo: '2026-12-29T00:00:00.000Z',
    })).toContain('BOOKING_TIME_UNCONFIRMED')
    // Correcting a midnight to a real time never needs confirmation.
    expect(unconfirmedMidnightError({
      from: '2026-12-27T03:10:00.000Z', to: '2026-12-29T03:10:00.000Z',
      previousFrom: '2026-12-27T00:00:00.000Z', previousTo: '2026-12-29T00:00:00.000Z',
    })).toBeNull()
  })

  it('create, checkout, update, amend and breakdown replacement all run the guard', () => {
    const controller = read('src/controllers/bookingController.ts')
    // create + checkout + update + breakdown replacement
    expect(controller.match(/unconfirmedMidnightError\(/g)?.length).toBeGreaterThanOrEqual(4)
    expect(controller).toContain('confirmMidnightTimes')
    const amend = read('src/controllers/bookingAmendmentController.ts')
    expect(amend).toContain('unconfirmedMidnightError(')
    expect(amend).toContain('confirmMidnightTimes')
    const types = read('../packages/bookcars-types/index.ts')
    expect(types.match(/confirmMidnightTimes\?: boolean/g)?.length).toBeGreaterThanOrEqual(3)
  })

  it('admin create and storefront checkout offer the explicit confirmation', () => {
    const create = read('../admin/src/pages/CreateBooking.tsx')
    expect(create).toContain('MIDNIGHT_CONFIRM')
    expect(create).toContain('confirmMidnightTimes')
    const checkout = read('../frontend/src/pages/Checkout.tsx')
    expect(checkout).toContain('CHECKOUT_MIDNIGHT_CONFIRM')
    expect(checkout).toContain('confirmMidnightTimes')
    expect(checkout).toContain('BOOKING_TIME_UNCONFIRMED')
    const update = read('../admin/src/pages/UpdateBooking.tsx')
    expect(update).toContain('confirmMidnightTimes')
  })
})

describe('Opfix27 A - stored paymentDueBy before pickup truth', () => {
  const pickup = '2026-12-25T03:10:00.000Z'
  const oldStamp = '2026-12-25T02:20:00.000Z' // confirm instant, before pickup

  it('old confirm-instant stamp inside the 7-day window reads as due at pickup', () => {
    expect(effectivePaymentDueBy(oldStamp, pickup)?.toISOString()).toBe(pickup)
    expect(adminEffectivePaymentDueBy(oldStamp, pickup)?.toISOString()).toBe(pickup)
    expect(frontendEffectivePaymentDueBy(oldStamp, pickup)?.toISOString()).toBe(pickup)
    // Not overdue before pickup, overdue once pickup has passed unpaid.
    expect(isPaymentOverdue(oldStamp, pickup, new Date('2026-12-25T02:50:00.000Z'))).toBe(false)
    expect(adminIsPaymentOverdue(oldStamp, pickup, new Date('2026-12-25T02:50:00.000Z'))).toBe(false)
    expect(isPaymentOverdue(oldStamp, pickup, new Date('2026-12-25T03:11:00.000Z'))).toBe(true)
  })

  it('the deliberate pickup-7d advance deadline and later dues are untouched', () => {
    const farPickup = '2027-01-10T10:00:00.000Z'
    expect(effectivePaymentDueBy('2027-01-03T10:00:00.000Z', farPickup)?.toISOString())
      .toBe('2027-01-03T10:00:00.000Z')
    expect(isPaymentOverdue('2027-01-03T10:00:00.000Z', farPickup, new Date('2027-01-04T10:00:00.000Z'))).toBe(true)
    // Due at/after pickup (extension delta etc.) stays as stored.
    expect(effectivePaymentDueBy('2026-12-27T10:00:00.000Z', pickup)?.toISOString())
      .toBe('2026-12-27T10:00:00.000Z')
    expect(effectivePaymentDueBy(undefined, pickup)).toBeUndefined()
    expect(effectivePaymentDueBy('not-a-date', pickup)).toBeUndefined()
  })

  it('an audited explicit staff override inside the window is respected', () => {
    expect(effectivePaymentDueBy(oldStamp, pickup, true)?.toISOString()).toBe(oldStamp)
    expect(isPaymentOverdue(oldStamp, pickup, new Date('2026-12-25T02:50:00.000Z'), true)).toBe(true)
  })

  it('display, queue and reminder callers derive the effective due, stored data unrewritten', () => {
    expect(read('../admin/src/pages/Dashboard.tsx')).toContain('effectivePaymentDueBy')
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('effectivePaymentDueBy')
    expect(read('../frontend/src/pages/Booking.tsx')).toContain('effectivePaymentDueBy')
    const reminders = read('src/utils/autoReminders.ts')
    expect(reminders).toContain('effectivePaymentDueBy')
    expect(read('src/controllers/bookingController.ts')).toContain('effectivePaymentDueBy')
    // Derivation only: no caller rewrites the stored stamp from it.
    expect(reminders).not.toContain('booking.paymentDueBy = effectivePaymentDueBy')
  })
})

describe('Opfix27 A - phone QR upload proof-mode truth', () => {
  it('video-only offers no guided photo slots, photos-only no video, none neither', () => {
    expect(inspectUploadVisibility('videoOnly')).toEqual({
      showPhotos: false, showVideo: true, titleKind: 'video',
    })
    expect(inspectUploadVisibility('photosOnly')).toEqual({
      showPhotos: true, showVideo: false, titleKind: 'photos',
    })
    expect(inspectUploadVisibility('photosAndVideo')).toEqual({
      showPhotos: true, showVideo: true, titleKind: 'proof',
    })
    expect(inspectUploadVisibility('none')).toEqual({
      showPhotos: false, showVideo: false, titleKind: 'proof',
    })
    // Absent/unknown mode keeps the standing video default.
    expect(inspectUploadVisibility(undefined)).toEqual({
      showPhotos: false, showVideo: true, titleKind: 'video',
    })
  })

  it('page renders slots/inputs/title from the visibility rule, grandfathered media noted', () => {
    const page = read('../frontend/src/pages/InspectUpload.tsx')
    expect(page).toContain('inspectUploadVisibility')
    expect(page).toContain('TITLE_HANDOVER_VIDEO')
    expect(page).toContain('PROOF_NONE_TITLE')
    expect(page).toContain('PHOTOS_KEPT_NOTE')
    expect(page).toContain('VIDEO_KEPT_NOTE')
    // The hidden photo input must not exist under video-only/none.
    expect(page).toContain('{showPhotos && (')
    // Backend keeps accepting grandfathered photos (no new block).
    const controller = read('src/controllers/inspectionUploadController.ts')
    expect(controller).not.toContain('PHOTO_NOT_REQUIRED')
  })
})
