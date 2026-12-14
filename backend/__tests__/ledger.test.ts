import { currencyExponent, toMinorUnits } from '../src/utils/paymentAmount'
import { normalizeLedgerAmount, remainingLedgerBalance } from '../src/utils/ledger'
import { approvalRequiredFor, toMad } from '../src/utils/approvalPolicy'

describe('ledger money invariants', () => {
  it('rounds amounts using the currency precision before comparing balances', () => {
    expect(currencyExponent('JPY')).toBe(0)
    expect(normalizeLedgerAmount(100.005, 'USD')).toBe(100)
    expect(remainingLedgerBalance(100, 33.33, 'USD')).toBe(66.67)
  })

  it('compares minor units without floating point overpayment drift', () => {
    expect(toMinorUnits(66.67, 'USD')).toBe(6667)
    expect(toMinorUnits(66.67000001, 'USD')).toBe(6667)
    expect(toMinorUnits(66.68, 'USD')).toBeGreaterThan(toMinorUnits(66.67, 'USD'))
  })
})

describe('R13-ADM-01 — the approval threshold converts to MAD', () => {
  it('MAD amounts compare raw: 9,999 passes, 10,000 needs approval', () => {
    expect(approvalRequiredFor(9999, 'MAD')).toBe(false)
    expect(approvalRequiredFor(10000, 'MAD')).toBe(true)
    expect(approvalRequiredFor(9999)).toBe(false)
    expect(approvalRequiredFor(10000)).toBe(true)
  })

  it('a foreign amount converts at its stored rate (MAD * fxRate = foreign)', () => {
    // €108,000 at 10.8 EUR/MAD is exactly 10,000 MAD (108000 / 10.8).
    expect(toMad(108000, 'EUR', 10.8)).toBeCloseTo(10000)
    expect(approvalRequiredFor(108000, 'EUR', 10.8)).toBe(true)
    // €9,500 at the same rate is ~880 MAD — far below the threshold.
    expect(toMad(9500, 'EUR', 10.8)).toBeCloseTo(879.63)
    expect(approvalRequiredFor(9500, 'EUR', 10.8)).toBe(false)
  })

  it('a non-MAD amount with no usable rate fails closed (needs approval)', () => {
    expect(toMad(1, 'EUR')).toBe(Number.POSITIVE_INFINITY)
    expect(approvalRequiredFor(9500, 'EUR')).toBe(true)
    expect(approvalRequiredFor(9500, 'EUR', 0)).toBe(true)
    expect(approvalRequiredFor(9500, 'EUR', -3)).toBe(true)
    expect(approvalRequiredFor(9500, 'EUR', Number.NaN)).toBe(true)
  })

  it('NaN keeps the old behaviour (no gate)', () => {
    expect(approvalRequiredFor(Number.NaN)).toBe(false)
  })
})

import { providerRefundAmountForLeg } from '../src/utils/ledger'

describe('R15-B2/B3 — provider reversal amount is explicit in settled currency', () => {
  it('full deposit-leg return refunds only the deposit settled share, never the whole charge', () => {
    // Full checkout: rent 1000 MAD (92 EUR) + deposit 250 MAD (23 EUR)
    // on one intent. Reversing the deposit leg must refund 23 EUR.
    const depositLeg = { amount: 250, currency: 'MAD', settledAmount: 23, settledCurrency: 'EUR', fxRate: 0.092 }
    expect(providerRefundAmountForLeg(depositLeg, 250)).toEqual({ amount: 23, currency: 'EUR' })
  })

  it('partial reversal prorates the settled amount', () => {
    const rentLeg = { amount: 1000, currency: 'MAD', settledAmount: 92, settledCurrency: 'EUR', fxRate: 0.092 }
    expect(providerRefundAmountForLeg(rentLeg, 500)).toEqual({ amount: 46, currency: 'EUR' })
    expect(providerRefundAmountForLeg(rentLeg, 333.33).amount).toBeCloseTo(30.67, 2)
  })

  it('legacy leg without settled fields converts at fxRate', () => {
    const leg = { amount: 1000, currency: 'MAD', settledCurrency: 'EUR', fxRate: 0.092 }
    expect(providerRefundAmountForLeg(leg, 250)).toEqual({ amount: 23, currency: 'EUR' })
  })

  it('plain MAD leg refunds the leg amount in MAD', () => {
    expect(providerRefundAmountForLeg({ amount: 250, currency: 'MAD' }, 250)).toEqual({ amount: 250, currency: 'MAD' })
    expect(providerRefundAmountForLeg({ amount: 250, currency: 'MAD', settledAmount: 250, settledCurrency: 'MAD' }, 100)).toEqual({ amount: 100, currency: 'MAD' })
  })

  it('refuses when a foreign charge has no settled currency recorded', () => {
    expect(() => providerRefundAmountForLeg({ amount: 1000, currency: 'MAD', fxRate: 0.092 }, 500)).toThrow()
  })
})
