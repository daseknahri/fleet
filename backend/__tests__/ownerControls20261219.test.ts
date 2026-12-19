import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import {
  applyOwnerControlOverride,
  buildInsuranceSnapshot,
  damageLiability,
  depositFranchiseWarning,
} from '../src/utils/ownerControls'
import { commercialConfigFromEnv } from '../src/utils/commercial'

// User ruling 19 Dec 2026: insurance/franchise/deposit depend on car
// AND client - owner-manageable per car and per booking, defaults are
// editable starting values only. Price 149 ok at start, setup waived.
describe('owner controls: per-car snapshot', () => {
  test('RC-only is not tous risques: no cap, full devis, options do not invent cover', () => {
    const snap = buildInsuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.RcOnly, franchiseAmount: 5000, deposit: 5000 },
      { collisionDamageWaiver: true, fullInsurance: true },
    )
    expect(snap.liabilityCap).toBeUndefined()
    expect(snap.rcOnlyFullLiability).toBe(true)
    expect(damageLiability(9000, false, snap)).toBe(9000)
    expect(damageLiability(1200, false, snap)).toBe(1200)
  })
  test('legacy RC-only snapshot without cap flag still owes full devis', () => {
    expect(damageLiability(9000, false, { type: bookcarsTypes.CarInsuranceType.RcOnly, franchiseAmount: 7000 })).toBe(9000)
  })
  test('tous risques cap, rachat reduced, zero, excluded full', () => {
    const car = { insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 6000, franchiseReducedAmount: 2500, franchiseBuybackDailyRate: 80, deposit: 6000 }
    expect(buildInsuranceSnapshot(car, {}).liabilityCap).toBe(6000)
    const reduced = buildInsuranceSnapshot(car, { collisionDamageWaiver: true })
    expect(reduced.liabilityCap).toBe(2500)
    expect(reduced.buybackTaken).toBe('reduced')
    expect(reduced.franchiseBuybackDailyRate).toBe(80)
    expect(damageLiability(9000, false, reduced)).toBe(2500)
    expect(damageLiability(9000, true, reduced)).toBe(9000)
    expect(buildInsuranceSnapshot(car, { fullInsurance: true }).liabilityCap).toBe(0)
  })
  test('deposit below franchise is flagged and warned, not capped', () => {
    const snap = buildInsuranceSnapshot({ franchiseAmount: 7000, deposit: 5000 }, {})
    expect(snap.depositAmount).toBe(5000)
    expect(snap.depositBelowFranchise).toBe(true)
    expect(depositFranchiseWarning(5000, 7000)).toContain('DEPOSIT_BELOW_FRANCHISE')
    expect(depositFranchiseWarning(7000, 7000)).toBeNull()
  })
})

describe('owner controls: per-booking override', () => {
  const at = new Date('2026-12-19T10:00:00Z')
  test('deposit + method + cap override audits who/when/old/new and warns below franchise', () => {
    const current = buildInsuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.RcOnly, franchiseAmount: 5000, deposit: 3000 },
      {},
    )
    const result = applyOwnerControlOverride(
      current,
      bookcarsTypes.DepositMethod.Cash,
      { depositAmount: 4000, depositMethod: bookcarsTypes.DepositMethod.Wire, liabilityCap: 2000, reason: 'Trusted client, owner caps RC-only risk' },
      'owner-1',
      at,
    )
    expect(result.insurance.depositAmount).toBe(4000)
    expect(result.depositMethod).toBe('wire')
    expect(result.insurance.liabilityCap).toBe(2000)
    expect(result.insurance.rcOnlyFullLiability).toBe(false)
    expect(result.warnings.some((w) => w.includes('DEPOSIT_BELOW_FRANCHISE'))).toBe(true)
    expect(result.warnings.some((w) => w.includes('RC_ONLY_CAPPED_BY_OWNER'))).toBe(true)
    expect(result.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'depositAmount', oldValue: 3000, newValue: 4000, by: 'owner-1', at }),
      expect.objectContaining({ field: 'depositMethod', oldValue: 'cash', newValue: 'wire' }),
      expect.objectContaining({ field: 'liabilityCap', oldValue: null, newValue: 2000 }),
    ]))
    expect(damageLiability(9000, false, result.insurance)).toBe(2000)
  })
  test('buyback taken derives the cap; clearing cap returns to full liability', () => {
    const current = buildInsuranceSnapshot({ franchiseAmount: 5000, franchiseReducedAmount: 2000, deposit: 5000 }, {})
    const reduced = applyOwnerControlOverride(current, undefined, { buybackTaken: 'reduced', reason: 'Client paid rachat cash' }, 'mgr-1', at)
    expect(reduced.insurance.liabilityCap).toBe(2000)
    const cleared = applyOwnerControlOverride(
      { ...current, type: bookcarsTypes.CarInsuranceType.RcOnly },
      undefined,
      { liabilityCap: null, reason: 'Back to RC-only truth' },
      'mgr-1',
      at,
    )
    expect(cleared.insurance.liabilityCap).toBeUndefined()
    expect(cleared.insurance.rcOnlyFullLiability).toBe(true)
  })
  test('reason required, cash/wire only, reduced cannot exceed franchise, no-change refused', () => {
    const current = buildInsuranceSnapshot({ deposit: 5000 }, {})
    expect(() => applyOwnerControlOverride(current, undefined, { depositAmount: 1 }, 'o', at)).toThrow('OWNER_CONTROL_REASON')
    expect(() => applyOwnerControlOverride(current, undefined, { depositMethod: 'card' as never, reason: 'card please' }, 'o', at)).toThrow('DEPOSIT_METHOD')
    expect(() => applyOwnerControlOverride(current, undefined, { franchiseReducedAmount: 9000, reason: 'bad maths' }, 'o', at)).toThrow('OWNER_CONTROL_INVALID')
    expect(() => applyOwnerControlOverride(current, undefined, { depositAmount: 5000, reason: 'same value' }, 'o', at)).toThrow('OWNER_CONTROL_NO_CHANGE')
    expect(() => applyOwnerControlOverride(current, undefined, { depositAmount: -5, reason: 'negative' }, 'o', at)).toThrow('OWNER_CONTROL_INVALID')
  })
})

describe('commercial ruling 19 Dec 2026', () => {
  test('149 ruled for start, setup waived default, env can still set setup later, warn-only', () => {
    const config = commercialConfigFromEnv({})
    expect(config.monthlyAmount).toBe(149)
    expect(config.setupAmount).toBe(0)
    expect(config.priceRuled).toBe(true)
    expect(config.enforcement).toBe('warn')
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_SETUP_MAD: '1000' }).setupAmount).toBe(1000)
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_PRICE_RULED: 'false' }).priceRuled).toBe(false)
  })
})
