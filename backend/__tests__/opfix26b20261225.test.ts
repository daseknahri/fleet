import fs from 'fs'
import path from 'path'
import {
  isAgencyMidnight,
  plannedTimesUnconfirmed,
  isLowFuel,
  proofUiVisibility,
} from '../../admin/src/utils/bookingTruth'
import { defaultPaymentDueBy } from '../src/utils/paymentDue'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Opfix26 B - midnight day-count truth', () => {
  it('25->27 at stored 00:00 both ends is unconfirmed/provisional, real times are not', () => {
    expect(plannedTimesUnconfirmed('2026-12-25T00:00:00.000Z', '2026-12-27T00:00:00.000Z')).toBe(true)
    expect(plannedTimesUnconfirmed('2026-12-25T03:10:00.000Z', '2026-12-27T00:00:00.000Z')).toBe(true)
    expect(plannedTimesUnconfirmed('2026-12-25T03:10:00.000Z', '2026-12-27T03:10:00.000Z')).toBe(false)
    expect(isAgencyMidnight('2026-12-25T00:00:00.000Z')).toBe(true)
  })

  it('day count is labelled provisional where shown, pricing formula untouched', () => {
    expect(read('../admin/src/components/BookingList.tsx')).toContain('DAY_COUNT_PROVISIONAL')
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('DAY_COUNT_PROVISIONAL')
    expect(read('../admin/src/pages/CreateBooking.tsx')).toContain('DAY_COUNT_PROVISIONAL')
    // wall-calendar ceil rule stays the priced count (no silent money change)
    expect(read('src/utils/casablancaWall.ts')).toContain('Math.ceil((toMs - fromMs) / 86400000)')
  })

  it('new bookings cannot be created with a midnight placeholder time', () => {
    const create = read('../admin/src/pages/CreateBooking.tsx')
    expect(create).toContain('PICKUP_TIME_HINT')
    expect(create).toContain('plannedTimesUnconfirmed(data.from, data.to)')
    const update = read('../admin/src/pages/UpdateBooking.tsx')
    expect(update).toContain('PICKUP_TIME_HINT')
  })
})

describe('Opfix26 B - payment due derivation', () => {
  const now = new Date('2026-12-25T02:20:00.000Z')
  it('pickup within 7 days: due at pickup, never before it / never the confirm instant', () => {
    expect(defaultPaymentDueBy('2026-12-25T03:10:00.000Z', now).toISOString()).toBe('2026-12-25T03:10:00.000Z')
    expect(defaultPaymentDueBy('2026-12-28T10:00:00.000Z', now).toISOString()).toBe('2026-12-28T10:00:00.000Z')
  })
  it('pickup more than 7 days out keeps the deliberate pickup-7d deadline', () => {
    expect(defaultPaymentDueBy('2027-01-10T10:00:00.000Z', now).toISOString()).toBe('2027-01-03T10:00:00.000Z')
  })
  it('pickup already past and unpaid is due now (immediate chase)', () => {
    expect(defaultPaymentDueBy('2026-12-25T00:00:00.000Z', now).toISOString()).toBe(now.toISOString())
  })
  it('ledger re-exports the shared derivation so callers keep one rule', () => {
    expect(read('src/utils/ledger.ts')).toContain("from './paymentDue'")
  })
})

describe('Opfix26 B - proof mode UI truth', () => {
  it('video-only hides guided photos, QR is video; photos-only hides video', () => {
    expect(proofUiVisibility('videoOnly', true)).toEqual({
      guidedPhotos: false, qr: true, qrKind: 'video', photoUpload: false, videoUpload: true,
    })
    expect(proofUiVisibility('photosOnly', true)).toEqual({
      guidedPhotos: true, qr: true, qrKind: 'photos', photoUpload: true, videoUpload: false,
    })
    expect(proofUiVisibility('photosAndVideo', true)).toEqual({
      guidedPhotos: true, qr: true, qrKind: 'photos-video', photoUpload: true, videoUpload: true,
    })
    expect(proofUiVisibility('none', true)).toEqual({
      guidedPhotos: false, qr: false, qrKind: null, photoUpload: false, videoUpload: false,
    })
    // non-explicit default is video-only (24 Dec ruling)
    expect(proofUiVisibility('videoOnly', false).guidedPhotos).toBe(false)
    expect(proofUiVisibility('videoOnly', false).qrKind).toBe('video')
  })

  it('component uses the visibility rule and mode-truthful QR labels', () => {
    const ops = read('../admin/src/components/ContractOperations.tsx')
    expect(ops).toContain('proofUiVisibility')
    expect(ops).toContain('QR_HANDOVER_VIDEO')
    expect(ops).toContain('QR_HANDOVER_PHOTOS')
    expect(ops).toContain('proofUi.guidedPhotos')
  })
})

describe('Opfix26 B - inspection labels + low fuel', () => {
  it('fuel below a quarter tank is flagged, 12% included', () => {
    expect(isLowFuel(12)).toBe(true)
    expect(isLowFuel(24)).toBe(true)
    expect(isLowFuel(25)).toBe(false)
    expect(isLowFuel(80)).toBe(false)
    expect(isLowFuel(undefined)).toBe(false)
    expect(isLowFuel(null)).toBe(false)
  })

  it('recorded readings are labelled, form has its own heading, low fuel shows', () => {
    const ops = read('../admin/src/components/ContractOperations.tsx')
    expect(ops).toContain('LOW_FUEL')
    expect(ops).toContain('NEW_INSPECTION_READINGS')
    expect(ops).toContain('isLowFuel(x.fuelLevel)')
    // recorded row no longer hides condition behind damage (or vice versa)
    expect(ops).not.toContain('x.damageNote || x.condition')
  })
})
