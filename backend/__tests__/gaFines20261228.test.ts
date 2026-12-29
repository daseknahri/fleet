import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import {
  canTransitionFine, daysToDeadline, fineAlertLevel, fineDeadline,
  fineDepositHoldWarning, isFineOpen, rechargeAmount, suggestFineBooking,
} from '../src/utils/fines'
import { AgencyPermission, rolePermissions } from '../src/utils/agencyAuthorization'

// R4 canonical union: lane 7db66cea designate-first rules adapted onto
// the base docs/fines model (recorded/matched/recharged/paid/
// dismissed + designated; invoice permissions, counter read-only).
const { FineStatus, BookingStatus, AgencyRole } = bookcarsTypes

describe('fine deadline + alerts', () => {
  const notified = new Date('2026-12-01T10:00:00Z')
  test('deadline is notification + 30 days', () => {
    expect(fineDeadline(notified).toISOString()).toBe('2026-12-31T10:00:00.000Z')
  })
  test('daysToDeadline counts down and goes negative', () => {
    expect(daysToDeadline(fineDeadline(notified), new Date('2026-12-21T10:00:00Z'))).toBe(10)
    expect(daysToDeadline(fineDeadline(notified), new Date('2027-01-02T10:00:00Z'))).toBe(-2)
  })
  test('alert ladder -10/-3/-1/overdue, only while open', () => {
    const deadline = fineDeadline(notified)
    expect(fineAlertLevel(FineStatus.Recorded, deadline, new Date('2026-12-15T10:00:00Z'))).toBe('none')
    expect(fineAlertLevel(FineStatus.Matched, deadline, new Date('2026-12-22T10:00:00Z'))).toBe('d10')
    expect(fineAlertLevel(FineStatus.Matched, deadline, new Date('2026-12-29T10:00:00Z'))).toBe('d3')
    expect(fineAlertLevel(FineStatus.Recorded, deadline, new Date('2026-12-31T09:00:00Z'))).toBe('d1')
    expect(fineAlertLevel(FineStatus.Recorded, deadline, new Date('2027-01-01T11:00:00Z'))).toBe('overdue')
    expect(fineAlertLevel(FineStatus.Designated, deadline, new Date('2027-01-05T10:00:00Z'))).toBe('none')
    expect(fineAlertLevel(FineStatus.Recharged, deadline, new Date('2027-01-05T10:00:00Z'))).toBe('none')
  })
})

describe('fine lifecycle (one canonical model)', () => {
  test('matched can designate / recharge / pay / dismiss', () => {
    for (const to of [FineStatus.Designated, FineStatus.Recharged, FineStatus.Paid, FineStatus.Dismissed]) {
      expect(canTransitionFine(FineStatus.Matched, to)).toBe(true)
    }
    expect(isFineOpen(FineStatus.Recorded)).toBe(true)
    expect(isFineOpen(FineStatus.Matched)).toBe(true)
    expect(isFineOpen(FineStatus.Designated)).toBe(false)
  })
  test('designated/paid/dismissed never reopen; recharged only closes via paid', () => {
    for (const from of [FineStatus.Designated, FineStatus.Paid, FineStatus.Dismissed]) {
      for (const to of Object.values(FineStatus)) {
        expect(canTransitionFine(from, to)).toBe(false)
      }
    }
    expect(canTransitionFine(FineStatus.Recharged, FineStatus.Paid)).toBe(true)
    expect(canTransitionFine(FineStatus.Recharged, FineStatus.Designated)).toBe(false)
  })
  test('recharge = amount + admin fee (default fee 0)', () => {
    expect(rechargeAmount(300)).toBe(300)
    expect(rechargeAmount(300, 50)).toBe(350)
    expect(rechargeAmount(299.99, 0.01)).toBe(300)
  })
})

describe('booking suggestion safety', () => {
  const occurred = new Date('2026-12-10T14:00:00Z')
  const covering = {
    _id: 'b1', from: new Date('2026-12-09T09:00:00Z'), to: new Date('2026-12-12T09:00:00Z'),
    status: BookingStatus.PaidInFull,
  }
  test('single covering booking is suggested', () => {
    expect(suggestFineBooking([covering], occurred)).toBe('b1')
  })
  test('cancelled / void / trashed are never suggested as payer', () => {
    expect(suggestFineBooking([{ ...covering, status: BookingStatus.Cancelled }], occurred)).toBeUndefined()
    expect(suggestFineBooking([{ ...covering, status: BookingStatus.Void }], occurred)).toBeUndefined()
    expect(suggestFineBooking([{ ...covering, deletedAt: new Date() }], occurred)).toBeUndefined()
  })
  test('no cover or ambiguous cover suggests nothing', () => {
    expect(suggestFineBooking([covering], new Date('2026-12-20T14:00:00Z'))).toBeUndefined()
    expect(suggestFineBooking([covering, { ...covering, _id: 'b2' }], occurred)).toBeUndefined()
  })
})

describe('deposit hold warning (never auto-deduct)', () => {
  test('open fine on unsettled booking warns', () => {
    expect(fineDepositHoldWarning({ status: FineStatus.Matched, booking: 'b1', depositSettled: false })).toBe(true)
  })
  test('settled deposit, designated fine, or no booking does not warn', () => {
    expect(fineDepositHoldWarning({ status: FineStatus.Matched, booking: 'b1', depositSettled: true })).toBe(false)
    expect(fineDepositHoldWarning({ status: FineStatus.Designated, booking: 'b1' })).toBe(false)
    expect(fineDepositHoldWarning({ status: FineStatus.Recorded, booking: null })).toBe(false)
  })
})

describe('fine roles: counter reads, manager/accountant act (invoice permissions)', () => {
  test('counter + readonly read fines, never manage', () => {
    for (const role of [AgencyRole.CounterAgent, AgencyRole.ReadOnly]) {
      expect(rolePermissions[role]).toContain(AgencyPermission.ReadInvoices)
      expect(rolePermissions[role]).not.toContain(AgencyPermission.ManageInvoices)
    }
  })
  test('owner/manager/accountant manage; mechanic has no fine money access', () => {
    for (const role of [AgencyRole.Owner, AgencyRole.Manager, AgencyRole.Accountant]) {
      expect(rolePermissions[role]).toContain(AgencyPermission.ManageInvoices)
    }
    expect(rolePermissions[AgencyRole.Mechanic]).not.toContain(AgencyPermission.ReadInvoices)
    expect(rolePermissions[AgencyRole.Mechanic]).not.toContain(AgencyPermission.ManageInvoices)
  })
})
