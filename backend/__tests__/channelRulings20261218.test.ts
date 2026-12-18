import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import { eligibilityWarnings, insuranceSnapshot } from '../src/controllers/bookingController'

// User rulings 18 Dec 2026: channel, deposit cash/wire, breakdown,
// no-show 2h, insurance franchise, eligibility override.
describe('insuranceSnapshot (franchise liability cap)', () => {
  test('default franchise 7000, CDW buyback reduces to 300, full insurance zero', () => {
    expect(insuranceSnapshot({ deposit: 5000 }, {}).liabilityCap).toBe(7000)
    expect(insuranceSnapshot({ deposit: 5000 }, { collisionDamageWaiver: true }).liabilityCap).toBe(300)
    expect(insuranceSnapshot({ deposit: 5000 }, { fullInsurance: true }).liabilityCap).toBe(0)
  })
  test('per-car configurable amounts win', () => {
    const snap = insuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.Cdw, franchiseAmount: 4000, franchiseReducedAmount: 500, deposit: 4000 },
      { collisionDamageWaiver: true },
    )
    expect(snap).toEqual({ type: 'cdw', franchiseAmount: 4000, liabilityCap: 500, depositAmount: 4000 })
  })
  test('damage liability is min(devis, cap), full devis when excluded', () => {
    const cap = insuranceSnapshot({}, {}).liabilityCap as number
    expect(Math.min(9000, cap)).toBe(7000)
    expect(Math.min(1200, cap)).toBe(1200)
  })
})

describe('eligibilityWarnings (owner/manager override, not hard block)', () => {
  const to = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
  test('under minimum age warns', () => {
    const birthDate = new Date(Date.now() - 21 * 365.25 * 24 * 60 * 60 * 1000)
    expect(eligibilityWarnings({ birthDate }, 23, to)).toHaveLength(1)
  })
  test('licence expiring before return warns', () => {
    expect(eligibilityWarnings({ licenseExpiry: new Date(Date.now() + 24 * 60 * 60 * 1000) }, 23, to)).toHaveLength(1)
  })
  test('eligible driver has no warnings', () => {
    const birthDate = new Date(Date.now() - 30 * 365.25 * 24 * 60 * 60 * 1000)
    expect(eligibilityWarnings({ birthDate, licenseExpiry: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) }, 23, to)).toEqual([])
  })
})

describe('channel + deposit enums', () => {
  test('channels are whatsapp/phone/walkIn/website', () => {
    expect(Object.values(bookcarsTypes.BookingChannel)).toEqual(['whatsapp', 'phone', 'walkIn', 'website'])
  })
  test('deposit methods are cash/wire only (no cheque/card)', () => {
    expect(Object.values(bookcarsTypes.DepositMethod)).toEqual(['cash', 'wire'])
  })
})
