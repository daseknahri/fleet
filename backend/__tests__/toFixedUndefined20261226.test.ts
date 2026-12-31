import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as bookcarsHelper from ':bookcars-helper'

// 26 Dec 2026 — update-booking crash: TypeError reading 'toFixed' of
// undefined (UserContext > UpdateBooking). Root: the shared money
// formatter did `x % 1 !== 0 ? x.toFixed(2) : x`; for undefined,
// `undefined % 1` is NaN (!== 0), so it called undefined.toFixed().
// Any optional money field (booking.price, moneyRow.outstanding from
// a row without outstandingBalance, franchiseAmount, refund-plan
// fields, depositSettlement amounts...) crashed the whole page.
// Unknown money must render as a dash, never crash and never a
// false 0 / "null MAD" / "NaN MAD".

const here = path.dirname(fileURLToPath(import.meta.url))
const readRepo = (rel: string) => fs.readFileSync(path.join(here, '..', '..', rel), 'utf8')

describe('formatPrice / formatNumber never throw on unknown amounts', () => {
  test('undefined / null / NaN / Infinity / non-number render as a dash', () => {
    for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '2700.5', {}]) {
      expect(bookcarsHelper.formatPrice(bad as never, 'MAD', 'fr')).toBe('—')
      expect(bookcarsHelper.formatPrice(bad as never, 'MAD', 'ar')).toBe('—')
      expect(bookcarsHelper.formatNumber(bad as never, 'fr')).toBe('—')
    }
  })

  test('real amounts are byte-identical to before (0 stays 0)', () => {
    expect(bookcarsHelper.formatPrice(0, 'MAD', 'fr')).toBe('0 MAD')
    expect(bookcarsHelper.formatPrice(2700, 'MAD', 'fr')).toBe('2 700 MAD')
    expect(bookcarsHelper.formatPrice(1200.5, 'MAD', 'en')).toBe('1,200.50 MAD')
    expect(bookcarsHelper.formatPrice(-1500, 'MAD', 'fr')).toBe('-1 500 MAD')
    expect(bookcarsHelper.formatNumber(2700, 'fr')).toBe('2 700')
    expect(bookcarsHelper.formatNumber(0, 'fr')).toBe('0')
  })

  test('formatDistance unknown distance is empty, never Infinity Km', () => {
    for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(bookcarsHelper.formatDistance(bad as never, 'fr')).toBe('')
    }
    expect(bookcarsHelper.formatDistance(12.5, 'fr')).toBe('12.50 Km')
  })
})

describe('direct .toFixed sweep (admin + frontend)', () => {
  test('Reports percentages go through one finite-checked helper', () => {
    const reports = readRepo('admin/src/pages/Reports.tsx')
    // No null-only / undefined-only guard may reach .toFixed: the
    // other empty value slips through and crashes the page.
    expect(reports).not.toMatch(/!== null \? `\$\{[^}]*\.toFixed/)
    expect(reports).not.toMatch(/!== undefined \? `\$\{[^}]*\.toFixed/)
    expect(reports).not.toMatch(/occupancyPct\.toFixed/)
    expect(reports).not.toMatch(/deltaPct\.toFixed/)
    expect(reports).not.toMatch(/fleetOccupancyPct\.toFixed/)
    expect(reports).toContain('Number.isFinite')
  })

  test('Payments collection rate treats undefined like null', () => {
    const payments = readRepo('admin/src/pages/Payments.tsx')
    expect(payments).not.toMatch(/collectionRatePct === null \? '—' : `\$\{collections\.collectionRatePct\.toFixed/)
    expect(payments).toContain('collectionRatePct')
    expect(payments).toContain('Number.isFinite(collections.collectionRateTruePct ?? collections.collectionRatePct)')
  })

  test('car rating renders only for a finite number (frontend; admin fleet list drops rating)', () => {
    const carList = readRepo('admin/src/components/CarList.tsx')
    const car = readRepo('frontend/src/components/Car.tsx')
    // Exact-copy fleet list: rating/trips block removed, no toFixed.
    expect(carList).not.toContain('car.rating.toFixed')
    expect(car).toContain("typeof car.rating === 'number'")
  })

  test('UpdateBooking normalizes the money row outstanding like its siblings', () => {
    const updateBooking = readRepo('admin/src/pages/UpdateBooking.tsx')
    expect(updateBooking).toContain('outstanding: Number(row.outstandingBalance || 0)')
    expect(updateBooking).toContain('amount: Number(row.outstandingBalance || 0)')
  })

  test('convertPrice refuses a non-finite converter result instead of crashing', () => {
    const helper = readRepo('packages/bookcars-helper/index.ts')
    expect(helper).toContain('Number.isFinite(res)')
  })
})
