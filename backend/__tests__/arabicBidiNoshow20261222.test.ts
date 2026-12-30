import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { noShowQueueEligible, noShowQueuePhase } from '../src/controllers/bookingController'

// Arabic bidi numbers + no-show queue false claim (22 Dec 2026).
// Screenshots: (1) Arabic booking detail money strip rendered
// grouped amounts scrambled ("2 700 MAD" digit groups reversed in
// RTL) and date/time parts out of order; (2) the no-show queue
// heading "Pickups passed, car not collected" sat above the empty
// state on a booking whose car was already handed over.

const LRI = '\u2066'
const PDI = '\u2069'

describe('formatPrice / formatNumber bidi isolation (money strip)', () => {
  test('Arabic amount is one LTR isolate: groups + currency keep order', () => {
    expect(bookcarsHelper.formatPrice(2700, 'MAD', 'ar')).toBe(`${LRI}2 700 MAD${PDI}`)
    expect(bookcarsHelper.formatPrice(1200.5, 'MAD', 'ar')).toBe(`${LRI}1 200.50 MAD${PDI}`)
    expect(bookcarsHelper.formatPrice(1000000, 'MAD', 'ar')).toBe(`${LRI}1 000 000 MAD${PDI}`)
  })

  test('Arabic negative amount keeps sign, groups and currency together', () => {
    expect(bookcarsHelper.formatPrice(-1500, 'MAD', 'ar')).toBe(`${LRI}-1 500 MAD${PDI}`)
  })

  test('Arabic bare number is isolated (callers append currency/km)', () => {
    expect(bookcarsHelper.formatNumber(2700, 'ar')).toBe(`${LRI}2 700${PDI}`)
  })

  test('FR/EN/ES output is byte-identical to before (no isolates)', () => {
    expect(bookcarsHelper.formatPrice(2700, 'MAD', 'fr')).toBe('2 700 MAD')
    expect(bookcarsHelper.formatPrice(2700, 'MAD', 'es')).toBe('2 700 MAD')
    expect(bookcarsHelper.formatPrice(2700, 'MAD', 'en')).toBe('2,700 MAD')
    expect(bookcarsHelper.formatNumber(2700, 'fr')).toBe('2 700')
  })
})

describe('noShowQueueEligible (handed-over car never queues)', () => {
  const base = {
    status: bookcarsTypes.BookingStatus.Reserved,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
  }

  test('draft/confirmed pre-pickup bookings are eligible', () => {
    expect(noShowQueueEligible(base)).toBe(true)
    expect(noShowQueueEligible({ ...base, lifecycle: bookcarsTypes.ContractLifecycle.Draft })).toBe(true)
    expect(noShowQueueEligible({ ...base, status: bookcarsTypes.BookingStatus.PaidInFull })).toBe(true)
  })

  test('car out / closed lifecycles are excluded whatever the status says', () => {
    for (const lifecycle of [
      bookcarsTypes.ContractLifecycle.Active,
      bookcarsTypes.ContractLifecycle.ReturnReview,
      bookcarsTypes.ContractLifecycle.Completed,
      bookcarsTypes.ContractLifecycle.Cancelled,
    ]) {
      expect(noShowQueueEligible({ ...base, lifecycle })).toBe(false)
    }
    expect(noShowQueueEligible({ ...base, lifecycle: undefined })).toBe(false)
  })

  test('handed over but lifecycle stale (still confirmed): inspection excludes', () => {
    // The screenshot case class: car handed to the customer, next
    // action Return — a handover inspection exists even if the
    // booking fields still look pre-pickup.
    expect(noShowQueueEligible(base, true)).toBe(false)
  })

  test('returned / breakdown-closed / settled proofs exclude despite stale lifecycle', () => {
    const at = new Date('2026-12-22T10:00:00.000Z')
    expect(noShowQueueEligible({ ...base, earlyReturn: { returnedAt: at } })).toBe(false)
    expect(noShowQueueEligible({ ...base, breakdown: { closedAt: at } })).toBe(false)
    expect(noShowQueueEligible({ ...base, depositSettlement: { recordedAt: at } })).toBe(false)
    expect(noShowQueueEligible({ ...base, closeWithBalance: { recordedAt: at } })).toBe(false)
  })

  test('cancelled/void/trashed are excluded', () => {
    expect(noShowQueueEligible({ ...base, status: bookcarsTypes.BookingStatus.Cancelled })).toBe(false)
    expect(noShowQueueEligible({ ...base, status: bookcarsTypes.BookingStatus.Void })).toBe(false)
    expect(noShowQueueEligible({ ...base, deletedAt: new Date() })).toBe(false)
    expect(noShowQueueEligible({ ...base, deletedAt: null })).toBe(true)
  })

  test('phase logic unchanged for a genuinely uncollected pickup', () => {
    const pickup = new Date('2026-12-22T10:00:00.000Z')
    expect(noShowQueuePhase(pickup, undefined, pickup.getTime() + 30 * 60 * 1000).phase).toBe('call-now')
    expect(noShowQueuePhase(pickup, undefined, pickup.getTime() + 3 * 60 * 60 * 1000).phase).toBe('cancel-now')
  })
})

// Source contracts for the surfaces jest cannot render here.
const readRepo = (rel: string): string => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, '..', '..', rel),
    path.resolve(here, '..', '..', '..', rel),
  ]
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  if (!found) {
    throw new Error(`source not found: ${rel} (tried ${candidates.join(', ')})`)
  }
  return fs.readFileSync(found, 'utf-8').replace(/\r\n/g, '\n')
}

describe('admin bidi + queue heading source contract', () => {
  const format = readRepo('admin/src/utils/format.ts')
  const component = readRepo('admin/src/components/BookingSituationActions.tsx')
  const lang = readRepo('admin/src/lang/booking-situations.ts')
  const updateBooking = readRepo('admin/src/pages/UpdateBooking.tsx')

  test('shared admin dates carry a first-strong isolate in Arabic', () => {
    expect(format).toContain('export const isolateBidi')
    // R31: the isolate itself moved to the pure agencyDateCore
    // (format.ts binds it to the signed-in language); pin both halves.
    const core = readRepo('admin/src/utils/agencyDateCore.ts')
    expect(core).toContain('\\u2068')
    expect(format).toContain('isolateBidiForLanguage(text, UserService.getLanguage())')
    expect(format).toContain('isolateBidi(formatAgencyDateTimeValue(value, uiLocale()))')
    expect(format).toContain('isolateBidi(formatAgencyDateValue(value, uiLocale()))')
    // Amounts were already LTR-isolated; keep that rule pinned.
    // R35: the amount isolate moved to the pure moneyCore
    // (format.ts binds it to locale + env.CURRENCY); pin both halves.
    const moneyCore = readRepo('admin/src/utils/moneyCore.ts')
    expect(moneyCore).toContain('\\u2066')
    expect(format).toContain('formatMoneyAmount(amount, currency || env.CURRENCY, uiLocale())')
  })

  test('money strip still goes through formatPrice (now isolated) and keeps مبلغ الضمان', () => {
    expect(updateBooking).toContain('MONEY_DEPOSIT_HELD')
    expect(updateBooking).toContain('bookcarsHelper.formatPrice(moneyRow.depositHeld')
    const bookingLang = readRepo('admin/src/lang/booking.ts')
    expect(bookingLang).toContain('مبلغ الضمان')
  })

  test('queue heading is neutral; assertive line only above real rows', () => {
    expect(component).toContain('{strings.NOSHOW_QUEUE_HEADING}')
    expect(component).toContain('queueStatus === \'loaded\' && queue.length > 0')
    const titleAt = component.indexOf('{strings.NOSHOW_QUEUE_TITLE}')
    const guardAt = component.lastIndexOf('queue.length > 0', titleAt)
    expect(titleAt).toBeGreaterThan(-1)
    expect(guardAt).toBeGreaterThan(-1)
    // The empty state must not sit under the assertive heading.
    expect(component).toContain('NOSHOW_QUEUE_EMPTY')
  })

  test('rows on a handed-over booking are labelled as other reservations', () => {
    expect(component).toContain('NOSHOW_QUEUE_OTHERS')
    expect(component).toContain('!noShowEligible')
    expect(component).toContain('NOSHOW_NOT_APPLICABLE')
    // Client-side defence: handed-over/closed rows are filtered out.
    expect(component).toContain('noShowEligible || String(row.booking._id) !== String(booking._id)')
  })

  test('new queue strings exist in all four locales (fr/en/ar/es)', () => {
    for (const key of ['NOSHOW_QUEUE_HEADING', 'NOSHOW_QUEUE_OTHERS', 'NOSHOW_NOT_APPLICABLE']) {
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
    expect(lang).toContain('قائمة مكالمات الاستلام')
    expect(lang).toContain('لا حجز بانتظار مكالمة — لا موعد استلام فائت دون استلام السيارة.')
  })

  test('backend queue drops handover-inspected bookings', () => {
    const controller = readRepo('backend/src/controllers/bookingController.ts')
    expect(controller).toContain('ContractInspection.distinct')
    expect(controller).toContain('noShowQueueEligible(row, inspected.has(String(row._id)))')
  })
})
