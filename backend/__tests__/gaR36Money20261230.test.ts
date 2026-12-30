import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as bookcarsHelper from ':bookcars-helper'
import {
  buildPricingLines, evaluatePromo, normalizePromoCode,
  parseExtraSelections, priceExtraLine,
} from '../src/utils/pricingLinesCore'
import { buildInvoiceLines } from '../src/utils/invoiceLines'

/**
 * GA R36 lane 2 — money growth (gap-hunt #2 promo codes + #5
 * duration pricing + #4 extras catalogue), base 7282288d.
 * One server-priced-line discipline: the client sends a code and
 * extra ids/quantities only; every amount is computed server-side.
 * Pure suite: cores imported directly, DB/atomic surfaces pinned
 * by source reads (the conditional-increment shape is the cap).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const NOW = new Date('2026-12-30T10:00:00Z')
const promo = (over: Record<string, unknown> = {}) => ({
  code: 'EID15', kind: 'percent' as const, value: 15, active: true,
  validFrom: null, validTo: null, usageCap: null, perClientCap: null,
  usageCount: 0, minDays: null, minAmount: null, carIds: [], categories: [],
  ...over,
})
const ctx = (over: Record<string, unknown> = {}) => ({
  now: NOW, rentalDays: 5, eligibleAmount: 2000, carId: 'car1', carCategory: 'mini',
  ...over,
})

describe('promo validity + pricing', () => {
  test('percent and fixed discounts price server-side', () => {
    expect(evaluatePromo(promo(), ctx())).toEqual({ ok: true, discountAmount: 300 })
    expect(evaluatePromo(promo({ kind: 'fixed', value: 250 }), ctx()))
      .toEqual({ ok: true, discountAmount: 250 })
    // Fixed is capped at the eligible gross: never negative rent.
    expect(evaluatePromo(promo({ kind: 'fixed', value: 99999 }), ctx()))
      .toEqual({ ok: true, discountAmount: 2000 })
    expect(normalizePromoCode(' eid 15 ')).toBe('EID15')
  })

  test('window, active, caps, minimums and scope refuse with codes', () => {
    expect(evaluatePromo(null, ctx())).toEqual({ ok: false, code: 'PROMO_NOT_FOUND' })
    expect(evaluatePromo(promo({ active: false }), ctx())).toEqual({ ok: false, code: 'PROMO_INACTIVE' })
    expect(evaluatePromo(promo({ validFrom: '2027-01-01' }), ctx()))
      .toEqual({ ok: false, code: 'PROMO_NOT_YET_VALID' })
    expect(evaluatePromo(promo({ validTo: '2026-12-01' }), ctx()))
      .toEqual({ ok: false, code: 'PROMO_EXPIRED' })
    expect(evaluatePromo(promo({ usageCap: 3, usageCount: 3 }), ctx()))
      .toEqual({ ok: false, code: 'PROMO_EXHAUSTED' })
    expect(evaluatePromo(promo({ perClientCap: 1 }), ctx({ clientUsageCount: 1 })))
      .toEqual({ ok: false, code: 'PROMO_CLIENT_CAP' })
    expect(evaluatePromo(promo({ minDays: 7 }), ctx())).toEqual({ ok: false, code: 'PROMO_MIN_DAYS' })
    expect(evaluatePromo(promo({ minAmount: 3000 }), ctx()))
      .toEqual({ ok: false, code: 'PROMO_MIN_AMOUNT' })
    expect(evaluatePromo(promo({ carIds: ['other'] }), ctx()))
      .toEqual({ ok: false, code: 'PROMO_CAR_SCOPE' })
    expect(evaluatePromo(promo({ categories: ['suv'] }), ctx()))
      .toEqual({ ok: false, code: 'PROMO_CATEGORY_SCOPE' })
    // Both scopes set = both must match (narrowing).
    expect(evaluatePromo(promo({ carIds: ['car1'], categories: ['mini'] }), ctx()).ok).toBe(true)
    expect(evaluatePromo(promo({ carIds: ['car1'], categories: ['suv'] }), ctx()).ok).toBe(false)
  })
})

describe('extras pricing + tamper-proof selections', () => {
  const childSeat = {
    _id: 'extra1', name: { fr: 'Siège enfant', en: 'Child seat' },
    price: 30, pricingMode: 'perDay' as const, stock: 2, active: true,
  }
  const gps = {
    _id: 'extra2', name: { fr: 'GPS' },
    price: 100, pricingMode: 'perRental' as const, stock: null, active: true,
  }

  test('per-day and per-rental lines price from the catalogue', () => {
    expect(priceExtraLine(childSeat, 2, 5).amount).toBe(300)
    expect(priceExtraLine(gps, 1, 5).amount).toBe(100)
    expect(priceExtraLine(gps, 3, 5).amount).toBe(300)
  })

  test('client-sent amounts are dropped by shape', () => {
    const parsed = parseExtraSelections([
      { extraId: 'extra1', quantity: 2, price: 0.01, amount: 0.01, total: 0 },
      { extraId: 'extra1', quantity: 1 },
    ])
    expect(parsed).toEqual([{ extraId: 'extra1', quantity: 3 }])
    expect(parseExtraSelections([{ extraId: 'x', quantity: 0 }])).toBeNull()
    expect(parseExtraSelections([{ quantity: 1 }])).toBeNull()
    expect(parseExtraSelections('extra1')).toBeNull()
    expect(parseExtraSelections(undefined)).toEqual([])
  })
})

describe('duration pricing tiers', () => {
  const car = {
    dailyPrice: 300, weeklyPrice: 1500, monthlyPrice: 5000,
    cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    isDateBasedPrice: false, dateBasedPrices: [],
  } as never
  const from = new Date('2027-01-10T10:00:00')
  const plusDays = (days: number) => new Date(from.getTime() + days * 86400000)

  test('6/7/29/30-day boundaries price exactly per tier', () => {
    const total = (days: number) => bookcarsHelper.calculateTotalPrice(car, from, plusDays(days), 0)
    expect(total(6)).toBe(1800) // 6 x daily (weekly block would be 1500+... DP: 6 daily)
    expect(total(7)).toBe(1500) // one weekly block
    expect(total(29)).toBe(6300) // 4 weekly + 1 daily
    expect(total(30)).toBe(5000) // one monthly block
    expect(total(37)).toBe(6500) // monthly + weekly
  })

  test('breakdown shows the tier blocks and sums to the total', () => {
    const breakdown = bookcarsHelper.calculatePriceBreakdown(car, from, plusDays(37), 0)
    expect(breakdown.total).toBe(bookcarsHelper.calculateTotalPrice(car, from, plusDays(37), 0))
    expect(breakdown.lines).toEqual([
      expect.objectContaining({ label: 'monthly', tierDays: 30, quantity: 1, amount: 5000 }),
      expect.objectContaining({ label: 'weekly', tierDays: 7, quantity: 1, amount: 1500 }),
    ])
    expect(breakdown.subtotal).toBe(6500)
  })

  test('no tiers set = daily x days fallback, unchanged', () => {
    const plain = { ...(car as object), weeklyPrice: undefined, monthlyPrice: undefined } as never
    expect(bookcarsHelper.calculateTotalPrice(plain, from, plusDays(30), 0)).toBe(9000)
    const breakdown = bookcarsHelper.calculatePriceBreakdown(plain, from, plusDays(30), 0)
    expect(breakdown.lines).toEqual([
      expect.objectContaining({ label: 'daily', quantity: 30, amount: 9000 }),
    ])
  })

  test('seasonal date prices win; tiers never stack on them', () => {
    const seasonal = {
      ...(car as object),
      isDateBasedPrice: true,
      dateBasedPrices: [{
        startDate: new Date('2027-01-01'), endDate: new Date('2027-02-28'), dailyPrice: 400,
      }],
    } as never
    // 7 seasonal days at 400, NOT the 1500 weekly block.
    expect(bookcarsHelper.calculateTotalPrice(seasonal, from, plusDays(7), 0)).toBe(2800)
    const breakdown = bookcarsHelper.calculatePriceBreakdown(seasonal, from, plusDays(7), 0)
    expect(breakdown.seasonal).toBe(true)
    expect(breakdown.lines).toEqual([
      expect.objectContaining({ label: 'seasonal', quantity: 7, amount: 2800 }),
    ])
    expect(breakdown.total).toBe(2800)
  })

  test('breakdown total always equals calculateTotalPrice (rate + options)', () => {
    const withOptions = { ...(car as object), fullInsurance: 50, cancellation: 100 } as never
    const options = { fullInsurance: true, cancellation: true }
    const breakdown = bookcarsHelper.calculatePriceBreakdown(withOptions, from, plusDays(10), 10, options)
    expect(breakdown.total)
      .toBe(bookcarsHelper.calculateTotalPrice(withOptions, from, plusDays(10), 10, options))
    expect(breakdown.lines.some((line) => line.label === 'fullInsurance')).toBe(true)
  })
})

describe('pricing lines assembly', () => {
  test('lines sum exactly to the booking price incl. extras/promo/staff', () => {
    const assembled = buildPricingLines({
      breakdownLines: [
        { kind: 'rental', label: 'weekly', tierDays: 7, quantity: 1, unitPrice: 1500, amount: 1500 },
        { kind: 'option', label: 'fullInsurance', quantity: 7, unitPrice: 50, amount: 350 },
      ],
      baseTotal: 2035, // (1500+350) x 1.1 price-change rate
      priceChangeRate: 10,
      oneWayFee: 200,
      extraLines: [{
        extraId: 'e1', name: { fr: 'Siège enfant' }, pricingMode: 'perDay',
        unitPrice: 30, quantity: 1, days: 7, amount: 210,
      }],
      promo: { code: 'EID15', discountAmount: 300 },
      staffDiscount: 100,
    })
    expect(assembled.extrasTotal).toBe(210)
    expect(assembled.grossTotal).toBe(2445)
    expect(assembled.total).toBe(2045)
    expect(assembled.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(2045)
    expect(assembled.lines.find((line) => line.kind === 'promoDiscount')?.amount).toBe(-300)
    expect(assembled.lines.find((line) => line.kind === 'extra')?.label).toBe('Siège enfant')
  })
})

describe('invoice lines', () => {
  test('extras + promo lines reach the invoice, total unchanged', () => {
    const truth = buildInvoiceLines({
      rentalTotal: 2045,
      pricingLines: [
        { kind: 'rental', label: 'weekly', amount: 1650 },
        { kind: 'option', label: 'fullInsurance', amount: 385 },
        { kind: 'fee', label: 'oneWayFee', amount: 200 },
        { kind: 'extra', label: 'Siège enfant', amount: 210 },
        { kind: 'promoDiscount', label: 'Promo EID15', amount: -300 },
        { kind: 'staffDiscount', label: 'staffDiscount', amount: -100 },
      ],
      approvedCharges: [],
    })
    expect(truth.subtotal).toBe(2045)
    expect(truth.lines.find((line) => line.kind === 'extra')?.amount).toBe(210)
    expect(truth.lines.find((line) => line.kind === 'promoDiscount')?.amount).toBe(-300)
  })

  test('a non-reconciling breakdown falls back to the rent line', () => {
    const truth = buildInvoiceLines({
      rentalTotal: 1000,
      pricingLines: [{ kind: 'extra', label: 'GPS', amount: 10 }],
      approvedCharges: [],
    })
    expect(truth.lines).toEqual([{ kind: 'rent', label: 'Rental', amount: 1000 }])
    expect(truth.subtotal).toBe(1000)
  })
})

describe('atomicity / release / wiring pins', () => {
  const catalog = read('backend/src/utils/pricingCatalog.ts')
  const booking = read('backend/src/controllers/bookingController.ts')
  const sweeper = read('backend/src/utils/checkoutSweeper.ts')

  test('cap check + increment are one conditional update', () => {
    expect(catalog).toContain('usageCount = { $lt: promo.usageCap }')
    expect(catalog).toContain('count: { $lt: promo.perClientCap }')
    expect(catalog).toContain('findOneAndUpdate')
    expect(catalog).toContain('{ $inc: { usageCount: 1 } }')
  })

  test('release is claimed idempotently on the booking row', () => {
    expect(catalog).toContain("'promo.releasedAt': { $exists: false }")
    expect(catalog).toContain('releasePromoForBooking')
    // Cancel (staff + bulk), no-show, expire and refund arms release.
    expect(booking.match(/releasePromoForBooking/g)?.length).toBeGreaterThanOrEqual(5)
    expect(sweeper.match(/releasePromoForBooking/g)?.length).toBeGreaterThanOrEqual(2)
  })

  test('approval aggregate guards promo + staff discount together', () => {
    expect(booking).toContain('const totalReduction')
    expect(booking).toContain('approvalRequiredWithAggregate(totalReduction')
  })

  test('checkout + staff create send code/ids only, server prices', () => {
    expect(booking).toContain('parseExtraSelections')
    expect(booking).toContain('resolvePromo')
    expect(booking).toContain('redeemPromo')
    const checkout = read('frontend/src/pages/Checkout.tsx')
    expect(checkout).toContain('promoCode: appliedPromo?.code')
    expect(checkout).toContain('extraSelections')
    const createBooking = read('admin/src/pages/CreateBooking.tsx')
    expect(createBooking).toContain('payload.promoCode')
    expect(createBooking).toContain('payload.extraSelections')
  })

  test('catalogue CRUD + quote routes exist, fleet permissions', () => {
    const routes = read('backend/src/routes/pricingCatalogRoutes.ts')
    expect(routes).toContain('ManageFleet')
    expect(routes).toContain('ReadFleet')
    expect(routes).toContain('controller.quote')
    expect(read('backend/src/app.ts')).toContain('pricingCatalogRoutes')
  })

  test('fr/ar/en/es strings on checkout + catalogue + create-booking', () => {
    const checkoutLang = read('frontend/src/lang/checkout.ts')
    expect(checkoutLang.match(/PROMO_CODE:/g)?.length).toBe(4)
    expect(checkoutLang.match(/TIER_WEEKLY:/g)?.length).toBe(4)
    const catalogLang = read('admin/src/lang/pricing-catalog.ts')
    expect(catalogLang.match(/\bTITLE:/g)?.length).toBe(4)
    expect(catalogLang.match(/CARS:/g)?.length).toBe(4)
    const catalogPage = read('admin/src/pages/PricingCatalog.tsx')
    expect(catalogPage).toContain('carIds: pCarIds')
    expect(catalogPage).toContain('CarService.getCars')
    const createLang = read('admin/src/lang/create-booking.ts')
    expect(createLang.match(/PROMO_CODE:/g)?.length).toBe(4)
  })

  test('extras stock counts overlapping live bookings only', () => {
    expect(catalog).toContain('reservedExtraQuantity')
    expect(catalog).toContain('EXTRA_OUT_OF_STOCK')
    expect(booking).toContain('extra:${selection.extraId}')
  })
})
