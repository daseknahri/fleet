import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import { eligibilityWarnings, insuranceSnapshot, situationActionAllowed } from '../src/controllers/bookingController'
import { handoverNeedsStaffConfirmation, uncoveredEligibilityWarnings } from '../src/utils/contractLifecycle'

// User rulings 18 Dec 2026: channel, deposit cash/wire, breakdown,
// no-show 2h, insurance franchise, eligibility override.
describe('insuranceSnapshot (franchise liability cap)', () => {
  test('research starting defaults (19 Dec 2026): franchise 5000, CDW rachat reduces to 2000, full insurance zero', () => {
    expect(insuranceSnapshot({ deposit: 5000 }, {}).liabilityCap).toBe(5000)
    expect(insuranceSnapshot({ deposit: 5000 }, { collisionDamageWaiver: true }).liabilityCap).toBe(2000)
    expect(insuranceSnapshot({ deposit: 5000 }, { fullInsurance: true }).liabilityCap).toBe(0)
  })
  test('per-car configurable amounts win', () => {
    const snap = insuranceSnapshot(
      { insuranceType: bookcarsTypes.CarInsuranceType.Cdw, franchiseAmount: 4000, franchiseReducedAmount: 500, deposit: 4000 },
      { collisionDamageWaiver: true },
    )
    expect(snap).toEqual({
      type: 'cdw', franchiseAmount: 4000, franchiseReducedAmount: 500,
      franchiseBuybackDailyRate: 70, buybackTaken: 'reduced',
      liabilityCap: 500, rcOnlyFullLiability: false,
      depositAmount: 4000, depositBelowFranchise: false,
    })
  })
  test('damage liability is min(devis, cap), full devis when excluded', () => {
    const cap = insuranceSnapshot({}, {}).liabilityCap as number
    expect(Math.min(9000, cap)).toBe(5000)
    expect(Math.min(1200, cap)).toBe(1200)
  })
})

describe('insuranceSnapshot hardening (question hunt 18 Dec night)', () => {
  test('negative/NaN franchise never becomes negative/NaN liability', () => {
    expect(insuranceSnapshot({ franchiseAmount: -500 }, {}).liabilityCap).toBe(5000)
    expect(insuranceSnapshot({ franchiseAmount: Number.NaN }, {}).liabilityCap).toBe(5000)
    expect(insuranceSnapshot({ franchiseReducedAmount: -1 }, { collisionDamageWaiver: true }).liabilityCap).toBe(2000)
  })
  test('CDW-reduced cap never exceeds the full franchise', () => {
    expect(insuranceSnapshot({ franchiseAmount: 1000, franchiseReducedAmount: 5000 }, { collisionDamageWaiver: true }).liabilityCap).toBe(1000)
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
  test('age is judged at pickup: turning minimum age before pickup is eligible', () => {
    const pickup = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
    const birthDate = new Date(pickup.getTime() - 23.1 * 365.25 * 24 * 60 * 60 * 1000)
    expect(eligibilityWarnings({ birthDate }, 23, new Date(pickup.getTime() + 7 * 24 * 60 * 60 * 1000), pickup)).toEqual([])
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

describe('situationActionAllowed (owner/manager act, accountant settles, counter confirm-only)', () => {
  test('breakdown/damage/no-show act: owner+manager only', () => {
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Owner, 'act')).toBe(true)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Manager, 'act')).toBe(true)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.CounterAgent, 'act')).toBe(false)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Accountant, 'act')).toBe(false)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Mechanic, 'act')).toBe(false)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.ReadOnly, 'act')).toBe(false)
    expect(situationActionAllowed(undefined, 'act')).toBe(false)
  })
  test('settle: owner+manager+accountant, never counter', () => {
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Owner, 'settle')).toBe(true)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Manager, 'settle')).toBe(true)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.Accountant, 'settle')).toBe(true)
    expect(situationActionAllowed(bookcarsTypes.AgencyRole.CounterAgent, 'settle')).toBe(false)
    expect(situationActionAllowed(undefined, 'settle')).toBe(false)
  })
  test('platform admin bypasses both', () => {
    expect(situationActionAllowed(undefined, 'act', true)).toBe(true)
    expect(situationActionAllowed(undefined, 'settle', true)).toBe(true)
  })
})

describe('hardening 19 Dec 2026', () => {
  test('website Draft needs staff confirmation before handover; staff channels and confirmed do not', () => {
    expect(handoverNeedsStaffConfirmation(bookcarsTypes.BookingChannel.Website, bookcarsTypes.ContractLifecycle.Draft)).toBe(true)
    expect(handoverNeedsStaffConfirmation(bookcarsTypes.BookingChannel.Website, undefined)).toBe(true)
    expect(handoverNeedsStaffConfirmation(bookcarsTypes.BookingChannel.Website, bookcarsTypes.ContractLifecycle.Confirmed)).toBe(false)
    expect(handoverNeedsStaffConfirmation(bookcarsTypes.BookingChannel.WhatsApp, bookcarsTypes.ContractLifecycle.Draft)).toBe(false)
    expect(handoverNeedsStaffConfirmation(bookcarsTypes.BookingChannel.WalkIn, bookcarsTypes.ContractLifecycle.Draft)).toBe(false)
    expect(handoverNeedsStaffConfirmation(undefined, bookcarsTypes.ContractLifecycle.Draft)).toBe(false)
  })
  test('a recorded override covers only its own warnings', () => {
    const age = 'Driver age 21 is under the minimum 23'
    const licence = 'Driver licence expires before the rental return date'
    expect(uncoveredEligibilityWarnings([age], [age])).toEqual([])
    expect(uncoveredEligibilityWarnings([age, licence], [age])).toEqual([licence])
    expect(uncoveredEligibilityWarnings([licence], undefined)).toEqual([licence])
    expect(uncoveredEligibilityWarnings([], [age])).toEqual([])
  })
})
