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

/**
 * R3 B6 (2026-12-28) — premium caution above DEPOSIT_MAX.
 * The derived default stays clamped [1,500–5,000] and 0 stays 0.
 * An explicit per-car caution above 5,000 is honoured ONLY when an
 * Owner/Manager records an override reason (3–1000 chars); the
 * warning below is stamped on the booking (who/when/reason/amount)
 * so the unsecured-above-cap decision is auditable. Counter agents
 * and the public checkout are always capped at 5,000 — they cannot
 * raise a caution, and a legacy 50,000 typo on a snapshot-less
 * booking stays guarded by clampDeposit in the receivable/ledger
 * fallback (no override record = no honour).
 */
export interface DepositOverrideInput {
  role?: string | null
  reason?: unknown
  by?: string
  franchiseAmount?: unknown
}
export interface ResolvedDeposit {
  amount: number
  capped: boolean
  /** Owner/Manager asked for > cap without a usable reason: caller 409s. */
  overrideRequired: boolean
  override?: { amount: number, cap: number, reason: string, by?: string, at: Date, warning: string }
}
export const resolveDepositAmount = (amount: unknown, input: DepositOverrideInput = {}): ResolvedDeposit => {
  const value = typeof amount === 'number' && Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0
  if (value <= 0) return { amount: 0, capped: false, overrideRequired: false }
  if (value <= DEPOSIT_MAX) return { amount: Math.max(DEPOSIT_MIN, value), capped: false, overrideRequired: false }
  const isOwnerManager = input.role === 'owner' || input.role === 'manager'
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (isOwnerManager && reason.length >= 3 && reason.length <= 1000) {
    const franchise = Number(input.franchiseAmount)
    const below = Number.isFinite(franchise) && franchise > 0 && value < franchise
    return {
      amount: value,
      capped: false,
      overrideRequired: false,
      override: {
        amount: value,
        cap: DEPOSIT_MAX,
        reason,
        ...(input.by ? { by: input.by } : {}),
        at: new Date(),
        warning: `CAUTION_ABOVE_CAP: Caution ${value} exceeds the standard ${DEPOSIT_MAX} cap under an Owner/Manager override.${below ? ` DEPOSIT_BELOW_FRANCHISE: Deposit ${value} is below the franchise ${franchise}; the difference is unsecured if the client does not pay the damage.` : ''}`,
      },
    }
  }
  return { amount: DEPOSIT_MAX, capped: true, overrideRequired: isOwnerManager }
}
