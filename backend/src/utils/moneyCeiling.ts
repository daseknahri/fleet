import { toMad } from './approvalPolicy'

/**
 * R29 — one money ceiling for every amount entry point.
 *
 * Before this, amount validation was `> 0` and finite with no upper
 * bound: a quote with subtotal 1e15 MAD was accepted (201, live-verified
 * 2026-12-15), and a fat-fingered extra-zeros cash/payment/expense
 * amount posted silently and poisoned reports and receivables. The
 * 10,000 MAD approval threshold gates some paths, but a quote converts
 * to an invoice and cash movements post directly.
 *
 * Ceiling: 10,000,000 MAD-equivalent per single amount. That is
 * ~1,000x the approval threshold and far above any real single
 * transaction for a car-rental agency (a 900 MAD/day car rented for a
 * full year is ~330k MAD; a fleet quote of 20 cars x 500 MAD x 90 days
 * is 900k), so no legitimate entry is refused, while absurd magnitudes
 * are a clean 400 at the door.
 *
 * Currency handling: when a usable stored fxRate is supplied the amount
 * is converted with the same convention as the approval gate
 * (approvalPolicy.toMad) and compared in MAD. Without a rate we do NOT
 * fail closed to +Infinity (that would refuse every foreign-currency
 * amount): the nominal amount is compared against the same ceiling.
 * 10,000,000 nominal units is an absurd single rental transaction in
 * every currency this app settles in (EUR/USD/GBP/CHF/MAD), and for
 * low-unit currencies (JPY) it is stricter than the MAD bound, never
 * looser in a way that matters for a fat-finger guard.
 */
export const MAX_MONEY_AMOUNT_MAD = 10_000_000

/** True when a single money amount is above the ceiling. NaN/non-finite
 *  are left to the caller's existing finite checks (returns false). */
export const exceedsMoneyCeiling = (amount: number, currency?: string, fxRate?: number): boolean => {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return false
  }
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : ''
  if (code && code !== 'MAD' && typeof fxRate === 'number' && Number.isFinite(fxRate) && fxRate > 0) {
    return toMad(amount, code, fxRate) > MAX_MONEY_AMOUNT_MAD
  }
  return amount > MAX_MONEY_AMOUNT_MAD
}
