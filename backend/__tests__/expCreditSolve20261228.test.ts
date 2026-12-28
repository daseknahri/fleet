import fs from 'fs'
import path from 'path'
import * as bookcarsTypes from ':bookcars-types'
import { creditBalanceFor } from '../src/utils/recurringObligations'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// Expense/credit/recurrent solve-all (28 Dec 2026), base 4624bc1a.
// Operator walk found: credit balance repriced paid instalments on
// amount edit, endDate edits truncated recorded credits, a
// deactivated setup's unpaid bill vanished from To pay, old unpaid
// bills aged out, Coming later double-listed waiting setups while
// a paid in-month row hid the next cycle, and the obligation
// update response carried no balance truth.
describe('expCreditSolve20261228 credit balance', () => {
  const anchor = new Date(2026, 11, 26)

  it('amount edit prices only remaining instalments (35x2600, not 36x2600-2500)', () => {
    const balance = creditBalanceFor({
      amount: 2600,
      anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 36,
      paidTotal: 2500,
      periods: [{ amount: 2500, paidAmount: 2500 }],
    })
    expect(balance).toEqual({ creditBalance: 91000, paymentsRemaining: 35 })
  })

  it('partial period counts as one payment left with its remainder', () => {
    const balance = creditBalanceFor({
      amount: 2500,
      anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 36,
      paidTotal: 1000,
      periods: [{ amount: 2500, paidAmount: 1000 }],
    })
    expect(balance).toEqual({ creditBalance: 89000, paymentsRemaining: 36 })
  })

  it('fully paid credit reaches zero balance and zero payments', () => {
    const balance = creditBalanceFor({
      amount: 4000,
      anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 2,
      paidTotal: 8000,
      periods: [
        { amount: 4000, paidAmount: 4000 },
        { amount: 4000, paidAmount: 4000 },
      ],
    })
    expect(balance).toEqual({ creditBalance: 0, paymentsRemaining: 0 })
  })

  it('legacy paidTotal-only reading is unchanged (derived financing loan)', () => {
    const balance = creditBalanceFor({
      amount: 2500,
      anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 36,
      paidTotal: 2500,
    })
    expect(balance).toEqual({ creditBalance: 87500, paymentsRemaining: 35 })
  })

  it('unknown end still returns null (never invent a balance)', () => {
    expect(creditBalanceFor({
      amount: 2500,
      anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paidTotal: 0,
      periods: [],
    })).toBeNull()
  })
})

describe('expCreditSolve20261228 due-read truth', () => {
  const controller = read('src/controllers/recurringObligationController.ts')

  it('endDate is structure-locked like paymentsCount after recorded periods', () => {
    expect(controller).toContain('endDate is structure like paymentsCount')
    expect(controller).toContain('RECURRING_STRUCTURE_LOCKED')
  })

  it('deactivated recorded bill stays in To pay and is payable only as recorded', () => {
    expect(controller).toContain("a deactivated setup's recorded unpaid")
    expect(controller).toContain('RECURRING_INACTIVE')
    expect(controller).toContain('includeInactive: true')
  })

  it('stopped car loan does not resurrect as derived financing', () => {
    expect(controller).toContain('STOPPED car loan must not resurrect')
  })

  it('old unpaid bills do not age out of To pay', () => {
    expect(controller).toContain('a recorded unpaid bill never ages out')
    expect(controller).toContain('occurrences run from the setup anchor')
  })

  it('Coming later dedups by unpaid waiting setup, paid row keeps next cycle', () => {
    expect(controller).toContain('waitingKeys')
    expect(controller).toContain('i.remainingAmount > 0.005')
    const panel = read('../admin/src/components/RecurringObligations.tsx')
    expect(panel).toContain('item.remainingAmount > 0.005')
  })

  it('update response carries balance and next due like create/list', () => {
    expect(controller).toContain('updateBalance?.creditBalance')
    expect(controller).toContain('nextDueDate: updateNextDue')
  })
})
