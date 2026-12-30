/**
 * R36 money growth — ONE server-priced-line discipline.
 *
 * Promo codes, duration tiers and the extras catalogue are all
 * named lines computed SERVER-side: the client sends a code and
 * extra ids/quantities only, never an amount. Any amount a client
 * sends alongside (promoDiscount, extra price, total) is ignored
 * by construction — nothing in this module reads one.
 *
 * Pure core (no DB, no env) so validity/cap/tier/extras math is
 * unit-testable; the atomic counter writes live in
 * utils/pricingCatalog.ts.
 */
import type * as bookcarsTypes from ':bookcars-types'

export const r2 = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(2))

/** Codes are case-insensitive, trimmed, inner spaces removed. */
export const normalizePromoCode = (value: unknown): string => (
  typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '') : ''
)

export const isValidPromoCodeShape = (code: string): boolean => /^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)

export interface PromoLike {
  code: string
  kind: 'percent' | 'fixed'
  value: number
  active: boolean
  validFrom?: Date | string | null
  validTo?: Date | string | null
  usageCap?: number | null
  perClientCap?: number | null
  usageCount?: number
  minDays?: number | null
  minAmount?: number | null
  carIds?: Array<string | { toString(): string }>
  categories?: string[]
}

export type PromoRefusal =
  | 'PROMO_NOT_FOUND'
  | 'PROMO_INACTIVE'
  | 'PROMO_NOT_YET_VALID'
  | 'PROMO_EXPIRED'
  | 'PROMO_EXHAUSTED'
  | 'PROMO_CLIENT_CAP'
  | 'PROMO_MIN_DAYS'
  | 'PROMO_MIN_AMOUNT'
  | 'PROMO_CAR_SCOPE'
  | 'PROMO_CATEGORY_SCOPE'

export interface PromoContext {
  now: Date
  rentalDays: number
  /** Gross eligible amount (rental + options + fees + extras). */
  eligibleAmount: number
  carId: string
  carCategory?: string
  /** Redeemed count for this client, when known (quote may omit). */
  clientUsageCount?: number
}

export type PromoVerdict =
  | { ok: true, discountAmount: number }
  | { ok: false, code: PromoRefusal }

/**
 * Validate a promo against a rental and price its discount.
 * Percent applies to the eligible gross; fixed is capped at the
 * eligible gross so a code can never make a booking negative.
 * Scope: empty carIds/categories = all; when both are set BOTH
 * must match (narrowing, never widening). The validity window is
 * judged at booking-creation time, not rental dates.
 */
export const evaluatePromo = (promo: PromoLike | null | undefined, ctx: PromoContext): PromoVerdict => {
  if (!promo) {
    return { ok: false, code: 'PROMO_NOT_FOUND' }
  }
  if (!promo.active) {
    return { ok: false, code: 'PROMO_INACTIVE' }
  }
  if (promo.validFrom && ctx.now < new Date(promo.validFrom)) {
    return { ok: false, code: 'PROMO_NOT_YET_VALID' }
  }
  if (promo.validTo && ctx.now > new Date(promo.validTo)) {
    return { ok: false, code: 'PROMO_EXPIRED' }
  }
  if (typeof promo.usageCap === 'number' && (promo.usageCount || 0) >= promo.usageCap) {
    return { ok: false, code: 'PROMO_EXHAUSTED' }
  }
  if (typeof promo.perClientCap === 'number'
    && typeof ctx.clientUsageCount === 'number'
    && ctx.clientUsageCount >= promo.perClientCap) {
    return { ok: false, code: 'PROMO_CLIENT_CAP' }
  }
  if (typeof promo.minDays === 'number' && ctx.rentalDays < promo.minDays) {
    return { ok: false, code: 'PROMO_MIN_DAYS' }
  }
  if (typeof promo.minAmount === 'number' && ctx.eligibleAmount < promo.minAmount) {
    return { ok: false, code: 'PROMO_MIN_AMOUNT' }
  }
  const carIds = (promo.carIds || []).map((id) => String(id))
  if (carIds.length > 0 && !carIds.includes(ctx.carId)) {
    return { ok: false, code: 'PROMO_CAR_SCOPE' }
  }
  const categories = promo.categories || []
  if (categories.length > 0 && (!ctx.carCategory || !categories.includes(ctx.carCategory))) {
    return { ok: false, code: 'PROMO_CATEGORY_SCOPE' }
  }
  const eligible = Math.max(0, r2(ctx.eligibleAmount))
  const raw = promo.kind === 'percent'
    ? eligible * (Math.min(100, Math.max(0, promo.value)) / 100)
    : Math.max(0, promo.value)
  return { ok: true, discountAmount: Math.min(eligible, r2(raw)) }
}

export interface ExtraLike {
  _id?: string | { toString(): string }
  name: { fr?: string, ar?: string, en?: string, es?: string }
  price: number
  pricingMode: 'perDay' | 'perRental'
  stock?: number | null
  active: boolean
}

export const MAX_EXTRA_QUANTITY = 10
export const MAX_EXTRA_SELECTIONS = 20

/**
 * Parse client extra selections: ids + quantities ONLY. Any
 * amount/price/total fields travelling with a selection are
 * dropped here and never read again (tamper-proof by shape).
 * Duplicate ids merge; quantity clamps to 1..MAX_EXTRA_QUANTITY.
 * Returns null on a malformed payload.
 */
export const parseExtraSelections = (value: unknown): bookcarsTypes.ExtraSelection[] | null => {
  if (value === undefined || value === null) {
    return []
  }
  if (!Array.isArray(value) || value.length > MAX_EXTRA_SELECTIONS) {
    return null
  }
  const merged = new Map<string, number>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return null
    }
    const { extraId, quantity } = entry as { extraId?: unknown, quantity?: unknown }
    if (typeof extraId !== 'string' || !extraId.trim()) {
      return null
    }
    const qty = quantity === undefined || quantity === null ? 1 : quantity
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > MAX_EXTRA_QUANTITY) {
      return null
    }
    merged.set(extraId.trim(), Math.min(MAX_EXTRA_QUANTITY, (merged.get(extraId.trim()) || 0) + qty))
  }
  return [...merged.entries()].map(([extraId, quantity]) => ({ extraId, quantity }))
}

/** Price one extra line server-side from the catalogue row. */
export const priceExtraLine = (
  extra: ExtraLike,
  quantity: number,
  rentalDays: number,
): bookcarsTypes.BookingExtraLine => {
  const days = Math.max(1, Math.floor(rentalDays) || 1)
  const unitPrice = r2(Math.max(0, extra.price))
  const amount = extra.pricingMode === 'perDay'
    ? r2(unitPrice * quantity * days)
    : r2(unitPrice * quantity)
  return {
    extraId: String(extra._id),
    name: { ...extra.name },
    pricingMode: extra.pricingMode,
    unitPrice,
    quantity,
    days: extra.pricingMode === 'perDay' ? days : 1,
    amount,
  }
}

export const extraDisplayName = (
  name: { fr?: string, ar?: string, en?: string, es?: string } | undefined,
  language?: string,
): string => {
  if (!name) {
    return 'Extra'
  }
  const order = [language, 'fr', 'en', 'ar', 'es'].filter(Boolean) as string[]
  for (const lang of order) {
    const value = name[lang as keyof typeof name]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return 'Extra'
}

export interface BreakdownLineLike {
  kind: 'rental' | 'option'
  label: string
  tierDays?: number
  quantity: number
  unitPrice: number
  amount: number
}

/**
 * Assemble the booking's named pricing lines. Invariant:
 * sum(lines.amount) === totalPrice (the stored booking price),
 * to the centime — the last rental/option line absorbs rounding
 * from the agency price-change rate. Discount lines are negative.
 */
export const buildPricingLines = (input: {
  breakdownLines: BreakdownLineLike[]
  /** calculateTotalPrice result (rate already applied). */
  baseTotal: number
  priceChangeRate: number
  oneWayFee?: number
  deliveryFee?: number
  collectionFee?: number
  extraLines?: bookcarsTypes.BookingExtraLine[]
  promo?: { code: string, discountAmount: number } | null
  staffDiscount?: number
  language?: string
}): { lines: bookcarsTypes.PricingLine[], grossTotal: number, extrasTotal: number, total: number } => {
  const rateFactor = 1 + (input.priceChangeRate || 0) / 100
  const lines: bookcarsTypes.PricingLine[] = input.breakdownLines.map((line) => ({
    kind: line.kind,
    label: line.label,
    amount: r2(line.amount * rateFactor),
    quantity: line.quantity,
    unitPrice: r2(line.unitPrice * rateFactor),
    ...(line.tierDays ? { tierDays: line.tierDays } : {}),
  }))
  // Rounding absorption so rental+option lines sum to baseTotal.
  const lineSum = r2(lines.reduce((sum, line) => sum + line.amount, 0))
  const drift = r2(r2(input.baseTotal) - lineSum)
  if (drift !== 0 && lines.length > 0) {
    lines[lines.length - 1].amount = r2(lines[lines.length - 1].amount + drift)
  }
  if (lines.length === 0 && r2(input.baseTotal) !== 0) {
    lines.push({ kind: 'rental', label: 'daily', amount: r2(input.baseTotal), quantity: 1 })
  }
  const fee = (label: string, amount?: number) => {
    if (amount && r2(amount) > 0) {
      lines.push({ kind: 'fee', label, amount: r2(amount), quantity: 1 })
    }
  }
  fee('oneWayFee', input.oneWayFee)
  fee('deliveryFee', input.deliveryFee)
  fee('collectionFee', input.collectionFee)
  const extraLines = input.extraLines || []
  extraLines.forEach((extra) => {
    lines.push({
      kind: 'extra',
      label: extraDisplayName(extra.name, input.language),
      amount: r2(extra.amount),
      quantity: extra.quantity,
      unitPrice: r2(extra.unitPrice),
      days: extra.days,
    })
  })
  const extrasTotal = r2(extraLines.reduce((sum, extra) => sum + extra.amount, 0))
  const grossTotal = r2(lines.reduce((sum, line) => sum + line.amount, 0))
  if (input.promo && r2(input.promo.discountAmount) > 0) {
    lines.push({
      kind: 'promoDiscount',
      label: `Promo ${input.promo.code}`,
      amount: -r2(input.promo.discountAmount),
      quantity: 1,
    })
  }
  if (input.staffDiscount && r2(input.staffDiscount) > 0) {
    lines.push({
      kind: 'staffDiscount',
      label: 'staffDiscount',
      amount: -r2(input.staffDiscount),
      quantity: 1,
    })
  }
  const total = r2(lines.reduce((sum, line) => sum + line.amount, 0))
  return { lines, grossTotal, extrasTotal, total }
}
