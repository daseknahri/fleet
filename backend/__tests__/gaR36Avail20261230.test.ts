import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import {
  abandonedReminderDue,
  dateBlockRefusal,
  invalidDateBlockField,
  invalidWaitlistField,
  normalizeWaitlistContact,
  rangesOverlap,
  waitlistDedupeKey,
  waitlistExpired,
  waitlistMatchesFreedCar,
  waitlistNotificationText,
} from '../src/utils/availabilityBlocks'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

/**
 * GA R36 lane 1 (30 Dec 2026, base 7282288d) - gap-hunt #1
 * (agency closure + per-car date block) and #3 (waitlist /
 * abandoned capture). Pure core decisions + source pins for the
 * wiring (search exclusion, checkout refusal via the shared
 * availability helper, staff override, calendar band, public
 * doors rate-limited + consent-gated, notify-once claims).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8')

const SUPPLIER = 'supplier-1'
const CAR = 'car-1'
const closure = {
  _id: 'block-agency',
  scope: 'agency' as const,
  supplier: SUPPLIER,
  reason: 'closure' as const,
  from: new Date('2027-03-20T00:00:00Z'),
  to: new Date('2027-03-23T23:59:59Z'),
  createdAt: new Date('2027-03-01T00:00:00Z'),
}
const garage = {
  _id: 'block-car',
  scope: 'car' as const,
  supplier: SUPPLIER,
  car: CAR,
  reason: 'maintenance' as const,
  from: new Date('2027-04-05T00:00:00Z'),
  to: new Date('2027-04-12T00:00:00Z'),
  createdAt: new Date('2027-03-01T00:00:00Z'),
}

describe('R36 #1 date-block refusal', () => {
  test('agency closure refuses an overlapping new booking with AGENCY_CLOSED', () => {
    const refusal = dateBlockRefusal(
      [closure], SUPPLIER, CAR,
      new Date('2027-03-22T10:00:00Z'), new Date('2027-03-25T10:00:00Z'),
    )
    expect(refusal?.code).toBe('AGENCY_CLOSED')
    expect(refusal?.message).toContain('2027-03-20')
  })

  test('per-car block refuses only that car, with CAR_DATE_BLOCKED', () => {
    const refusal = dateBlockRefusal(
      [garage], SUPPLIER, CAR,
      new Date('2027-04-06T10:00:00Z'), new Date('2027-04-08T10:00:00Z'),
    )
    expect(refusal?.code).toBe('CAR_DATE_BLOCKED')
    expect(dateBlockRefusal(
      [garage], SUPPLIER, 'car-2',
      new Date('2027-04-06T10:00:00Z'), new Date('2027-04-08T10:00:00Z'),
    )).toBeNull()
  })

  test('adjacent non-overlapping dates are unaffected (touching boundary)', () => {
    expect(rangesOverlap('2027-04-12T00:00:00Z', '2027-04-14T00:00:00Z', garage.from, garage.to)).toBe(false)
    expect(dateBlockRefusal(
      [garage], SUPPLIER, CAR,
      new Date('2027-04-12T00:00:00Z'), new Date('2027-04-14T00:00:00Z'),
    )).toBeNull()
    expect(dateBlockRefusal(
      [closure], SUPPLIER, CAR,
      new Date('2027-03-17T10:00:00Z'), new Date('2027-03-20T00:00:00Z'),
    )).toBeNull()
  })

  test('existing booking created before the block is never refused', () => {
    expect(dateBlockRefusal(
      [closure], SUPPLIER, CAR,
      new Date('2027-03-22T10:00:00Z'), new Date('2027-03-25T10:00:00Z'),
      new Date('2027-02-15T00:00:00Z'),
    )).toBeNull()
    // A booking created after the block (no override) is refused.
    expect(dateBlockRefusal(
      [closure], SUPPLIER, CAR,
      new Date('2027-03-22T10:00:00Z'), new Date('2027-03-25T10:00:00Z'),
      new Date('2027-03-10T00:00:00Z'),
    )?.code).toBe('AGENCY_CLOSED')
  })

  test('another agency block never applies', () => {
    expect(dateBlockRefusal(
      [{ ...closure, supplier: 'supplier-2' }], SUPPLIER, CAR,
      new Date('2027-03-22T10:00:00Z'), new Date('2027-03-25T10:00:00Z'),
    )).toBeNull()
  })

  test('block payload validation', () => {
    expect(invalidDateBlockField({ scope: 'agency', from: '2027-03-20', to: '2027-03-23' })).toBeNull()
    expect(invalidDateBlockField({ scope: 'car', from: '2027-03-20', to: '2027-03-23' })).toBe('DATE_BLOCK_CAR')
    expect(invalidDateBlockField({ scope: 'agency', from: '2027-03-23', to: '2027-03-20' })).toBe('DATE_BLOCK_DATES')
    expect(invalidDateBlockField({ scope: 'nope', from: '2027-03-20', to: '2027-03-23' })).toBe('DATE_BLOCK_SCOPE')
    expect(invalidDateBlockField({ scope: 'agency', reason: 'nope', from: '2027-03-20', to: '2027-03-23' })).toBe('DATE_BLOCK_REASON')
  })

  test('refusal reasons localize fr/ar/es', () => {
    for (const lang of ['fr', 'ar', 'es'] as const) {
      const closed = localizeErrorMessage('AGENCY_CLOSED: The agency is closed', 409, lang)
      expect(closed.code).toBe('AGENCY_CLOSED')
      expect(closed.specific).toBe(true)
      expect(closed.message).not.toContain('The agency is closed')
      const blocked = localizeErrorMessage('CAR_DATE_BLOCKED: This car is unavailable', 409, lang)
      expect(blocked.specific).toBe(true)
    }
  })
})

const entry = {
  supplier: SUPPLIER,
  car: CAR,
  contactType: 'email' as const,
  contact: 'client@example.com',
  from: new Date('2027-05-01T10:00:00Z'),
  to: new Date('2027-05-04T10:00:00Z'),
  locale: 'fr',
  source: 'waitlist' as const,
  status: 'pending' as const,
  consentAt: new Date('2027-04-01T00:00:00Z'),
  expiresAt: new Date('2027-05-04T10:00:00Z'),
}
const freed = {
  supplierId: SUPPLIER,
  carId: CAR,
  carType: 'diesel',
  from: new Date('2027-05-02T10:00:00Z'),
  to: new Date('2027-05-03T10:00:00Z'),
}
const NOW = new Date('2027-04-20T00:00:00Z')

describe('R36 #3 waitlist capture + notify', () => {
  test('consent is required - no consent, no entry', () => {
    const base = {
      contactType: 'email',
      contact: 'client@example.com',
      from: '2027-05-01T10:00:00Z',
      to: '2027-05-04T10:00:00Z',
    }
    expect(invalidWaitlistField({ ...base, consent: false }, NOW)).toBe('WAITLIST_CONSENT_REQUIRED')
    expect(invalidWaitlistField({ ...base }, NOW)).toBe('WAITLIST_CONSENT_REQUIRED')
    expect(invalidWaitlistField({ ...base, consent: true }, NOW)).toBeNull()
  })

  test('contact normalization: email lowercased, WhatsApp to +digits, junk refused', () => {
    expect(normalizeWaitlistContact('email', ' Client@Example.COM '))
      .toEqual({ contactType: 'email', contact: 'client@example.com' })
    expect(normalizeWaitlistContact('whatsapp', '+212 6 61-23 45 67'))
      .toEqual({ contactType: 'whatsapp', contact: '+212661234567' })
    expect(normalizeWaitlistContact('email', 'not-an-email')).toBeNull()
    expect(normalizeWaitlistContact('whatsapp', '123')).toBeNull()
  })

  test('past and far-future windows refused', () => {
    const base = { contactType: 'email', contact: 'a@b.co', consent: true }
    expect(invalidWaitlistField({ ...base, from: '2027-04-01', to: '2027-04-10' }, NOW))
      .toBe('WAITLIST_DATES_PAST')
    expect(invalidWaitlistField({ ...base, from: '2028-05-01', to: '2028-05-04' }, NOW))
      .toBe('WAITLIST_DATES_TOO_FAR')
  })

  test('dedupe key is stable per contact/car/window/source', () => {
    const key = waitlistDedupeKey(entry)
    expect(waitlistDedupeKey({ ...entry })).toBe(key)
    expect(waitlistDedupeKey({ ...entry, source: 'abandoned' })).not.toBe(key)
    expect(waitlistDedupeKey({ ...entry, contact: 'other@example.com' })).not.toBe(key)
  })

  test('matching freed car notifies; wrong car/supplier/window does not', () => {
    expect(waitlistMatchesFreedCar(entry, freed, NOW)).toBe(true)
    expect(waitlistMatchesFreedCar(entry, { ...freed, carId: 'car-2' }, NOW)).toBe(false)
    expect(waitlistMatchesFreedCar(entry, { ...freed, supplierId: 'supplier-2' }, NOW)).toBe(false)
    expect(waitlistMatchesFreedCar(entry, {
      ...freed,
      from: new Date('2027-06-01T10:00:00Z'),
      to: new Date('2027-06-03T10:00:00Z'),
    }, NOW)).toBe(false)
  })

  test('notify-once: a notified entry never matches again; no consent never matches', () => {
    expect(waitlistMatchesFreedCar({ ...entry, status: 'notified' }, freed, NOW)).toBe(false)
    expect(waitlistMatchesFreedCar({ ...entry, consentAt: null }, freed, NOW)).toBe(false)
  })

  test('expired entries never notify', () => {
    const after = new Date('2027-05-05T00:00:00Z')
    expect(waitlistExpired(entry, after)).toBe(true)
    expect(waitlistMatchesFreedCar(entry, freed, after)).toBe(false)
    expect(waitlistExpired(entry, NOW)).toBe(false)
  })

  test('category entry matches car type; supplier-only entry matches any car', () => {
    const category = { ...entry, car: undefined, carType: 'diesel' }
    expect(waitlistMatchesFreedCar(category, freed, NOW)).toBe(true)
    expect(waitlistMatchesFreedCar(category, { ...freed, carType: 'electric' }, NOW)).toBe(false)
    const generic = { ...entry, car: undefined, carType: undefined }
    expect(waitlistMatchesFreedCar(generic, { ...freed, carId: 'car-9' }, NOW)).toBe(true)
  })

  test('abandoned reminder: due once after delay, never twice, never without consent', () => {
    const abandoned = {
      ...entry,
      source: 'abandoned' as const,
      remindAt: new Date('2027-04-20T02:00:00Z'),
    }
    expect(abandonedReminderDue(abandoned, new Date('2027-04-20T01:00:00Z'))).toBe(false)
    expect(abandonedReminderDue(abandoned, new Date('2027-04-20T03:00:00Z'))).toBe(true)
    expect(abandonedReminderDue(
      { ...abandoned, remindedAt: new Date('2027-04-20T03:00:00Z') },
      new Date('2027-04-21T03:00:00Z'),
    )).toBe(false)
    expect(abandonedReminderDue(
      { ...abandoned, status: 'reminded' },
      new Date('2027-04-21T03:00:00Z'),
    )).toBe(false)
    expect(abandonedReminderDue(
      { ...abandoned, consentAt: null },
      new Date('2027-04-21T03:00:00Z'),
    )).toBe(false)
  })

  test('notification text exists in fr/ar/en/es and names the car', () => {
    for (const locale of ['fr', 'ar', 'en', 'es'] as const) {
      const text = waitlistNotificationText(locale, 'Dacia Logan', entry.from, entry.to)
      expect(text.subject).toContain('Dacia Logan')
      expect(text.body).toContain('2027-05-01')
    }
  })
})

describe('R36 wiring pins', () => {
  test('booking funnel refuses blocks; staff override gated + stamped', () => {
    const helper = read('backend/src/utils/bookingReservationHelper.ts')
    expect(helper).toContain('DateBlockConflictError')
    expect(helper).toContain('dateBlockRefusal(')
    expect(helper).toContain('allowDateBlockOverride')
    expect(helper).toContain('hasStoredOverride')
    const controller = read('backend/src/controllers/bookingController.ts')
    expect(controller).toContain('bookingInput.dateBlockOverride')
    expect(controller).toContain("'dateBlock'")
    expect(controller).toContain('booking.dateBlockOverride = {')
    // Public checkout never sets the override.
    expect(controller).not.toContain('allowDateBlockOverride: true')
  })

  test('search excludes blocked cars; reserved periods + calendar carry blocks', () => {
    const car = read('backend/src/controllers/carController.ts')
    expect(car).toContain("from: 'DateBlock'")
    expect(car).toContain("as: 'dateBlocks'")
    expect(car).toContain('blocks: blocks.map')
    const calendar = read('backend/src/controllers/calendarController.ts')
    expect(calendar).toContain('dateBlocks')
    const scheduler = read('admin/src/components/VehicleScheduler.tsx')
    expect(scheduler).toContain("kind: 'block'")
    expect(scheduler).toContain('agencyClosed')
  })

  test('public capture doors rate-limited; staff doors permission-gated', () => {
    const routes = read('backend/src/routes/availabilityRoutes.ts')
    expect(routes).toContain('waitlistRateLimiter, availabilityController.createWaitlistEntry')
    expect(routes).toContain('waitlistRateLimiter, availabilityController.createAbandonedCapture')
    expect(routes).toContain('ManageFleet')
    expect(routes).toContain('ManageBookings')
    const limiter = read('backend/src/middlewares/rateLimiter.ts')
    expect(limiter).toContain("createRateLimiter('waitlist', 10, 60000)")
  })

  test('notify-once claim + cancel/unblock hooks + sweeper expiry/reminder', () => {
    const notify = read('backend/src/utils/waitlistNotify.ts')
    expect(notify).toContain("{ _id: entry._id, status: 'pending' }")
    expect(notify).toContain("status: 'notified'")
    expect(notify).toContain('expireWaitlistEntries')
    const controller = read('backend/src/controllers/bookingController.ts')
    expect(controller).toContain('notifyMatchingWaitlist({')
    const availability = read('backend/src/controllers/availabilityController.ts')
    expect(availability).toContain('notifySupplierWaitlist')
    expect(availability).toContain('overlappingBookings: warnings')
    expect(availability).toContain('WAITLIST_CONSENT_VERSION')
    const sweeper = read('backend/src/utils/checkoutSweeper.ts')
    expect(sweeper).toContain('sendDueAbandonedReminders')
    expect(sweeper).toContain('expireWaitlistEntries(now)')
  })

  test('storefront surfaces: empty search + car page + checkout reminder, consent unchecked', () => {
    const form = read('frontend/src/components/WaitlistForm.tsx')
    expect(form).toContain('useState(false)')
    expect(form).toContain('strings.CONSENT')
    expect(read('frontend/src/components/CarList.tsx')).toContain('<WaitlistForm')
    expect(read('frontend/src/pages/CarPage.tsx')).toContain('<WaitlistForm')
    const checkout = read('frontend/src/pages/Checkout.tsx')
    expect(checkout).toContain('reminderConsent')
    expect(checkout).toContain('createCheckoutReminder')
    const panel = read('admin/src/components/AvailabilityPanel.tsx')
    expect(panel).toContain('createDateBlock')
    expect(panel).toContain('listWaitlistEntries')
    expect(read('admin/src/pages/Settings.tsx')).toContain('<AvailabilityPanel')
  })

  test('i18n parity: waitlist + availability strings in fr/ar/en/es', () => {
    for (const rel of ['frontend/src/lang/waitlist.ts', 'admin/src/lang/availability.ts']) {
      const source = read(rel)
      for (const locale of ['fr:', 'ar:', 'en:', 'es:']) {
        expect(source).toContain(locale)
      }
    }
  })
})
