import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import {
  autoDamageChargeReason,
  buildInsuranceSnapshot,
  damageChargePlan,
  damageLiability,
  depositFranchiseSplit,
} from '../src/utils/ownerControls'

// 22 Dec 2026 - financing guide per case + deposit vs franchise.
// Pure tests: the schedule engine per financing type, and the
// deposit/franchise split the completion settlement enforces
// (kept from deposit, extra owed by client, rest returned).

const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12)
const loan = (type: bookcarsTypes.CarFinancingType): bookcarsTypes.CarFinancing => ({
  type,
  purchasePrice: 180000,
  downPayment: 30000,
  instalmentAmount: 3200,
  durationMonths: 48,
  firstDueDate: at(2026, 1, 5),
})

describe('financing types - what the app actually tracks', () => {
  it('Cash tracks nothing, even with stale loan fields', () => {
    const schedule = bookcarsHelper.financingSchedule(loan(bookcarsTypes.CarFinancingType.Cash), at(2026, 6, 1), 0)
    expect(schedule.finished).toBe(true)
    expect(schedule.remainingAmount).toBe(0)
    expect(schedule.nextDueDate).toBeUndefined()
    expect(schedule.overdueAmount).toBe(0)
  })

  it('Credit, Instalments and Leasing share one tracking engine', () => {
    const schedules = [
      bookcarsTypes.CarFinancingType.Credit,
      bookcarsTypes.CarFinancingType.Instalments,
      bookcarsTypes.CarFinancingType.Leasing,
    ].map((type) => bookcarsHelper.financingSchedule(loan(type), at(2026, 6, 1), 12800))
    // 4 instalments recorded paid (Jan-Apr), May past due unrecorded.
    for (const schedule of schedules) {
      expect(schedule.totalInstalments).toBe(153600)
      expect(schedule.remainingAmount).toBe(153600 - 12800)
      expect(schedule.overdueAmount).toBe(3200)
      expect(schedule.paymentsLeft).toBe(44)
    }
    expect(schedules[0]).toEqual(schedules[1])
    expect(schedules[1]).toEqual(schedules[2])
  })

  it('down payment is prepaid, never part of remaining', () => {
    const schedule = bookcarsHelper.financingSchedule(loan(bookcarsTypes.CarFinancingType.Credit), at(2025, 12, 1), 0)
    expect(schedule.financedAmount).toBe(150000)
    expect(schedule.remainingAmount).toBe(153600)
  })

  it('auto-debit is a payment method, not proof of payment: recorded 0 stays arrears, preview assumes paid', () => {
    const autoDebit = { ...loan(bookcarsTypes.CarFinancingType.Credit), autoDebit: true }
    // 26 Dec money audit: with recorded payments supplied (here 0)
    // the recorded truth wins - Jan-May instalments are arrears
    // until the owner records the debits.
    const recorded = bookcarsHelper.financingSchedule(autoDebit, at(2026, 6, 1), 0)
    expect(recorded.overdueAmount).toBe(5 * 3200)
    expect(recorded.remainingAmount).toBe(153600)
    // Only a preview with no recorded amount assumes past
    // instalments were paid on their date.
    const preview = bookcarsHelper.financingSchedule(autoDebit, at(2026, 6, 1))
    expect(preview.overdueAmount).toBe(0)
    expect(preview.remainingAmount).toBe(153600 - 5 * 3200)
  })

  it('incomplete loan fields fall back to the manual pair only', () => {
    const schedule = bookcarsHelper.financingSchedule(
      { type: bookcarsTypes.CarFinancingType.Credit, remainingAmount: 9000, nextDueDate: at(2026, 5, 1) },
      at(2026, 6, 1),
      0,
    )
    expect(schedule.remainingAmount).toBe(9000)
    expect(schedule.overdueAmount).toBe(9000)
    expect(schedule.paymentsLeft).toBeUndefined()
  })

  it('no financing block tracks nothing', () => {
    expect(bookcarsHelper.financingSchedule(undefined, at(2026, 6, 1), 0)).toEqual({ finished: false })
  })
})

describe('deposit vs franchise - the worked example', () => {
  const car = {
    insuranceType: bookcarsTypes.CarInsuranceType.TousRisques,
    franchiseAmount: 5000,
    franchiseReducedAmount: 2000,
    franchiseBuybackDailyRate: 70,
    deposit: 3000,
  }

  it('quote 12,000, franchise 5,000, deposit 3,000: client 5,000, insurance 7,000, still owes 2,000', () => {
    const snap = buildInsuranceSnapshot(car, {})
    const liability = damageLiability(12000, false, snap)
    expect(liability).toBe(5000)
    expect(12000 - liability).toBe(7000)
    expect(depositFranchiseSplit(3000, liability)).toEqual({
      keptFromDeposit: 3000,
      stillOwedByClient: 2000,
      depositReturned: 0,
    })
  })

  it('quote below franchise: client pays the quote, deposit covers it', () => {
    const snap = buildInsuranceSnapshot(car, {})
    expect(damageLiability(3000, false, snap)).toBe(3000)
    expect(depositFranchiseSplit(3000, 3000)).toEqual({
      keptFromDeposit: 3000,
      stillOwedByClient: 0,
      depositReturned: 0,
    })
    expect(depositFranchiseSplit(5000, 3000).depositReturned).toBe(2000)
  })

  it('buyback (CDW) drops the cap to the reduced franchise', () => {
    const snap = buildInsuranceSnapshot(car, { collisionDamageWaiver: true })
    expect(damageLiability(12000, false, snap)).toBe(2000)
  })

  it('zero franchise / full insurance: client pays 0, no charge created', () => {
    const snap = buildInsuranceSnapshot({ ...car, insuranceType: bookcarsTypes.CarInsuranceType.ZeroFranchise }, {})
    expect(damageLiability(12000, false, snap)).toBe(0)
    expect(damageChargePlan(0, false)).toEqual({ create: false, amount: 0 })
  })

  it('RC-only and excluded damage: no cap, full quote', () => {
    const snap = buildInsuranceSnapshot({ ...car, insuranceType: bookcarsTypes.CarInsuranceType.RcOnly }, {})
    expect(damageLiability(12000, false, snap)).toBe(12000)
    expect(damageLiability(12000, true, buildInsuranceSnapshot(car, {}))).toBe(12000)
  })

  it('deposit 0: nothing held, whole share still owed', () => {
    expect(depositFranchiseSplit(0, 5000)).toEqual({
      keptFromDeposit: 0,
      stillOwedByClient: 5000,
      depositReturned: 0,
    })
  })

  it('charge plan: one pending charge, never double, reason names the split', () => {
    expect(damageChargePlan(5000, false)).toEqual({ create: true, amount: 5000 })
    expect(damageChargePlan(5000, true)).toEqual({ create: false, amount: 5000 })
    const reason = autoDamageChargeReason(12000, 5000, false, 3000, 'Garage X')
    expect(reason).toContain('Damage devis (auto)')
    expect(reason).toContain('kept from deposit up to 3000')
    expect(reason).toContain('still owed by client 2000')
  })
})
