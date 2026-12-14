/**
 * Wave 2 remainder — Q13 (answered YES by the user 2026-11-21).
 *
 * Default deposit for a car: 5× the daily rate, rounded to the
 * nearest 500 MAD, bounded to [1,500 – 5,000] MAD. Used at car create
 * when the manager leaves the deposit blank; the manager may still
 * override the deposit per car (an explicit value, including 0, is
 * never replaced). A non-positive or non-finite daily price cannot
 * produce a rate — it defaults to the 1,500 floor.
 *
 * Note: the design doc's worked examples (Clio 320/day → 2,000;
 * Golf 420/day → 2,000) are mutually inconsistent with any single
 * rounding of 5× (Clio 1,600 → nearest-500 = 1,500; Golf 2,100 →
 * nearest-500 = 2,000) — the seeded deposits were hand-picked round
 * numbers. The rule as the user answered it is "nearest 500"
 * (Math.round), and that is what this helper implements.
 */
export const DEPOSIT_MIN = 1500
export const DEPOSIT_MAX = 5000
export const DEPOSIT_MULTIPLE = 5
export const DEPOSIT_ROUNDING = 500

export const defaultDeposit = (dailyPrice: unknown): number => {
  const price = typeof dailyPrice === 'number' && Number.isFinite(dailyPrice) ? dailyPrice : 0
  if (price <= 0) {
    return DEPOSIT_MIN
  }
  const raw = price * DEPOSIT_MULTIPLE
  const rounded = Math.round(raw / DEPOSIT_ROUNDING) * DEPOSIT_ROUNDING
  return Math.min(DEPOSIT_MAX, Math.max(DEPOSIT_MIN, rounded))
}

/**
 * NEW-P2-01 — the [1,500–5,000] MAD deposit cap as a money invariant.
 *
 * defaultDeposit bounds only the car-create DEFAULT; a manager override
 * (including 0 = deposit-free) is stored verbatim, and checkout used to
 * take car.deposit x (1 + priceChangeRate%) with no clamp — a stored
 * 50,000 MAD deposit (or a large uplift) became money taken. Clamp the
 * amount actually charged at checkout / amendment instead: 0 (and any
 * non-positive / non-finite value) stays 0 so a deposit-free car stays
 * deposit-free; any other amount is clamped into [DEPOSIT_MIN,
 * DEPOSIT_MAX]. The stored car.deposit is left as the manager set it
 * (the override is a display/quote value, never money taken).
 */
export const clampDeposit = (amount: unknown): number => {
  const value = typeof amount === 'number' && Number.isFinite(amount) ? amount : 0
  if (value <= 0) {
    return 0
  }
  return Math.min(DEPOSIT_MAX, Math.max(DEPOSIT_MIN, value))
}
