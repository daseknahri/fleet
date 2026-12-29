import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import { deriveDepositFigures, isDepositSettled } from '../src/utils/depositState'

// Money lane B2 (2026-12-28) — deposit held/due truth after settlement.
//
// Settlement posts the return as Deposit reversals/debits and the keep
// as Charge credits, so the net posted Deposit leg afterwards equals
// the KEPT amount. These cases feed deriveDepositFigures the exact
// ledger nets each settlement shape leaves behind (refundable 2,000):
//   full return   net Deposit 0,    Charge kept 0
//   partial keep  net Deposit 500,  Charge kept 500 (1,500 returned)
//   full keep     net Deposit 2000, Charge kept 2000
// Before the fix, partial keep read depositDue 1,500 (collect the
// returned money again) and depositHeld 500 forever.

const settled = { depositSettlement: { heldAmount: 2000, recordedAt: new Date() } }
const completed = { lifecycle: bookcarsTypes.ContractLifecycle.Completed }
const active = { lifecycle: bookcarsTypes.ContractLifecycle.Active }

describe('deposit held/due after settlement (B2)', () => {
  test('full return: nothing due, nothing held', () => {
    expect(deriveDepositFigures({
      ...active, ...completed, ...settled,
      refundableDeposit: 2000, depositPayments: 0, depositKept: 0,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: true })
  })

  test('partial keep (500 kept, 1,500 returned): returned part is not due again, kept part is not held', () => {
    expect(deriveDepositFigures({
      ...completed, ...settled,
      refundableDeposit: 2000, depositPayments: 500, depositKept: 500,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: true })
  })

  test('full keep: nothing due, nothing held', () => {
    expect(deriveDepositFigures({
      ...completed, ...settled,
      refundableDeposit: 2000, depositPayments: 2000, depositKept: 2000,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: true })
  })

  test('disposition returned-outside-system / waived: ledger untouched, still nothing due or held', () => {
    for (const kind of ['returned-outside-system', 'waived']) {
      expect(deriveDepositFigures({
        ...completed,
        depositDisposition: { kind, recordedAt: new Date() },
        refundableDeposit: 2000, depositPayments: 2000, depositKept: 0,
      })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: true })
    }
  })

  test('settlement record alone (lifecycle not yet flipped) already zeroes due/held', () => {
    expect(deriveDepositFigures({
      ...active, ...settled,
      refundableDeposit: 2000, depositPayments: 500, depositKept: 500,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: true })
  })
})

describe('deposit held/due before settlement (unchanged)', () => {
  test('unsettled, fully collected: due 0, held is the caution in hand', () => {
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 2000, depositKept: 0,
    })).toEqual({ depositDue: 0, depositHeld: 2000, depositSettled: false })
  })

  test('unsettled, partly collected: due is the uncollected part, held what arrived', () => {
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 1000, depositKept: 0,
    })).toEqual({ depositDue: 1000, depositHeld: 1000, depositSettled: false })
  })

  test('unsettled, nothing collected: full caution due, nothing held', () => {
    expect(deriveDepositFigures({
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      refundableDeposit: 2000, depositPayments: 0, depositKept: 0,
    })).toEqual({ depositDue: 2000, depositHeld: 0, depositSettled: false })
  })

  test('damage charge kept from deposit before settlement (franchise first): held drops by the kept part, no new deposit due', () => {
    // Damage 500 within the franchise, kept via a manual Charge credit
    // while the rental is still active: 1,500 stays refundable-held.
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 2000, depositKept: 500,
    })).toEqual({ depositDue: 0, depositHeld: 1500, depositSettled: false })
  })

  test('damage above the deposit: whole caution kept, excess is charge outstanding — never deposit due', () => {
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 2000, depositKept: 2000,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: false })
  })

  test('charge-cash does not reduce held (only Charge credits are passed as depositKept)', () => {
    // Caller contract: depositKept is the Charge-purpose net only.
    // A client who paid damage in new money still has the full
    // caution held.
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 2000, depositKept: 0,
    }).depositHeld).toBe(2000)
  })
})

describe('terminal lifecycles without a settlement record', () => {
  test('legacy Completed, no settlement record: no deposit due, net still honestly held in the drawer', () => {
    expect(deriveDepositFigures({
      ...completed, refundableDeposit: 2000, depositPayments: 2000, depositKept: 0,
    })).toEqual({ depositDue: 0, depositHeld: 2000, depositSettled: false })
  })

  test('cancelled / no-show forfeit left in the net: nothing due, nothing held', () => {
    expect(deriveDepositFigures({
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      refundableDeposit: 2000, depositPayments: 500, depositKept: 0,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: false })
  })

  test('cancelled before collecting the caution: nothing due', () => {
    expect(deriveDepositFigures({
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      refundableDeposit: 2000, depositPayments: 0, depositKept: 0,
    }).depositDue).toBe(0)
  })
})

describe('exactness', () => {
  test('cent-exact partial keep', () => {
    expect(deriveDepositFigures({
      ...completed,
      depositSettlement: { heldAmount: 1999.99, recordedAt: new Date() },
      refundableDeposit: 1999.99, depositPayments: 499.99, depositKept: 499.99,
    })).toEqual({ depositDue: 0, depositHeld: 0, depositSettled: true })
  })

  test('unsettled due/held round to the currency exponent', () => {
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 1234.567, depositKept: 0,
    })).toEqual({ depositDue: 765.43, depositHeld: 1234.57, depositSettled: false })
  })

  test('kept above net (books error) clamps held at 0, never negative', () => {
    expect(deriveDepositFigures({
      ...active, refundableDeposit: 2000, depositPayments: 500, depositKept: 800,
    }).depositHeld).toBe(0)
  })

  test('isDepositSettled recognises settlement and disposition records only', () => {
    expect(isDepositSettled({})).toBe(false)
    expect(isDepositSettled({ depositSettlement: null, depositDisposition: null })).toBe(false)
    expect(isDepositSettled({ depositSettlement: { recordedAt: new Date() } })).toBe(true)
    expect(isDepositSettled({ depositSettlement: { heldAmount: 0 } })).toBe(true)
    expect(isDepositSettled({ depositDisposition: { kind: 'waived' } })).toBe(true)
  })
})
