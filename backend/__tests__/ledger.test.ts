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
