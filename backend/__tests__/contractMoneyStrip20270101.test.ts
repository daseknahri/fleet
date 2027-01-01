import 'dotenv/config'
import * as bookcarsTypes from ':bookcars-types'
import { buildBookingMoneySummary } from '../src/utils/contractMoneySummary'
import type { ContractReceivable } from '../src/utils/contractReceivable'
import { maskMoneyForRole } from '../src/utils/moneyMasking'

// Contract-card money strip (1 Jan 2027, laneB §2): the list summary
// reshapes the batched contractReceivable figures — paid excludes the
// deposit liability, remaining is the shared outstanding balance,
// overpaid is explicit, caution is held-only, commission follows the
// payable-on-collected derivation, dead contracts never present a
// collectable restant, and the mechanic mask deletes the whole nest.

const receivable = (over: Partial<ContractReceivable>): ContractReceivable => ({
  currency: 'MAD',
  rentalTotal: 500,
  refundableDeposit: 5000,
  postedPayments: 0,
  depositPayments: 0,
  approvedCharges: 0,
  chargeCredits: 0,
  chargeCash: 0,
  depositKept: 0,
  depositHeld: 0,
  depositSettled: false,
  depositDue: 5000,
  contractDue: 500,
  cashToCollect: 5500,
  vatRate: 0,
  vatAmount: 0,
  rentalTotalInclVat: 500,
  outstandingBalance: 500,
  overpaidAmount: 0,
  overdue: false,
  ...over,
})

const booking = (over: Record<string, unknown> = {}) => ({
  _id: '64b64c2f4f1a2b3c4d5e6f70',
  status: bookcarsTypes.BookingStatus.Deposit,
  lifecycle: bookcarsTypes.ContractLifecycle.Active,
  from: new Date('2027-01-02T10:00:00Z'),
  to: new Date('2027-01-04T10:00:00Z'),
  price: 500,
  financialSnapshot: { rentalTotal: 500, baseCurrency: 'MAD' },
  ...over,
})

describe('contract money strip summary', () => {
  test('part-paid: Payé 300/500, restant 200, caution held 5000, no commission segment', () => {
    const summary = buildBookingMoneySummary(booking(), receivable({
      postedPayments: 300,
      depositPayments: 5000,
      depositHeld: 5000,
      depositDue: 0,
      outstandingBalance: 200,
    }))
    expect(summary).toEqual({
      currency: 'MAD',
      contractTotal: 500,
      paid: 300,
      remaining: 200,
      overpaid: 0,
      cautionHeld: 5000,
    })
    expect(summary).not.toHaveProperty('commissionAccrued')
  })

  test('paid in full incl. approved charge settled from kept deposit reconciles', () => {
    const summary = buildBookingMoneySummary(booking(), receivable({
      approvedCharges: 100,
      contractDue: 600,
      postedPayments: 500,
      chargeCredits: 100,
      depositKept: 100,
      depositHeld: 4900,
      outstandingBalance: 0,
    }))
    expect(summary?.paid).toBe(600)
    expect(summary?.contractTotal).toBe(600)
    expect(summary?.remaining).toBe(0)
    expect(summary?.cautionHeld).toBe(4900)
  })

  test('overpaid is explicit, never a negative restant', () => {
    const summary = buildBookingMoneySummary(booking(), receivable({
      postedPayments: 650,
      outstandingBalance: 0,
      overpaidAmount: 150,
    }))
    expect(summary?.paid).toBe(650)
    expect(summary?.remaining).toBe(0)
    expect(summary?.overpaid).toBe(150)
  })

  test('caution part-kept reads held-only; settled caution reads 0', () => {
    const partKept = buildBookingMoneySummary(booking(), receivable({
      postedPayments: 500, outstandingBalance: 0, depositHeld: 4600,
    }))
    expect(partKept?.cautionHeld).toBe(4600)
    const settled = buildBookingMoneySummary(booking(), receivable({
      postedPayments: 500, outstandingBalance: 0, depositHeld: 0, depositSettled: true,
    }))
    expect(settled?.cautionHeld).toBe(0)
  })

  test('commission: accrued vs payable-on-collected; full collection unlocks all', () => {
    const withAgent = booking({
      agent: { mode: bookcarsTypes.CommissionMode.Percent, value: 10, amount: 50 },
    })
    const partial = buildBookingMoneySummary(withAgent, receivable({
      postedPayments: 250, outstandingBalance: 250,
    }))
    expect(partial?.commissionAccrued).toBe(50)
    expect(partial?.commissionPayable).toBe(25)
    const full = buildBookingMoneySummary(withAgent, receivable({
      postedPayments: 500, outstandingBalance: 0,
    }))
    expect(full?.commissionAccrued).toBe(50)
    expect(full?.commissionPayable).toBe(50)
    const unpaid = buildBookingMoneySummary(withAgent, receivable({}))
    expect(unpaid?.commissionAccrued).toBe(50)
    expect(unpaid?.commissionPayable).toBe(0)
  })

  test('cancelled/void/trashed: no collectable restant, commission counted-set rules', () => {
    const agent = { mode: bookcarsTypes.CommissionMode.Percent, value: 10, amount: 50 }
    const cancelled = buildBookingMoneySummary(
      booking({
        status: bookcarsTypes.BookingStatus.Cancelled,
        lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
        agent,
        cancellationRecord: { forfeitedAmount: 100 },
      }),
      receivable({ postedPayments: 0, outstandingBalance: 0, overpaidAmount: 0 }),
    )
    expect(cancelled?.remaining).toBe(0)
    // Kept first-day money is rent collected: 100/500 unlocks 10 of 50,
    // and accrued collapses to that kept-money figure.
    expect(cancelled?.commissionAccrued).toBe(10)
    expect(cancelled?.commissionPayable).toBe(10)

    const voided = buildBookingMoneySummary(
      booking({ status: bookcarsTypes.BookingStatus.Void, agent }),
      receivable({ outstandingBalance: 500, overpaidAmount: 0 }),
    )
    expect(voided?.remaining).toBe(0)
    expect(voided).not.toHaveProperty('commissionAccrued')

    const trashed = buildBookingMoneySummary(
      booking({ deletedAt: new Date(), agent }),
      receivable({ postedPayments: 300, outstandingBalance: 200 }),
    )
    expect(trashed?.remaining).toBe(0)
    expect(trashed?.paid).toBe(300)
    expect(trashed).not.toHaveProperty('commissionAccrued')
  })

  test('no money at all: summary absent, never a false zero strip', () => {
    const summary = buildBookingMoneySummary(booking(), receivable({
      rentalTotal: 0,
      contractDue: 0,
      outstandingBalance: 0,
      depositHeld: 0,
      refundableDeposit: 0,
      depositDue: 0,
    }))
    expect(summary).toBeUndefined()
  })

  test('live rows reconcile: paid + remaining - overpaid = contractTotal', () => {
    const cases = [
      receivable({ postedPayments: 300, outstandingBalance: 200 }),
      receivable({ postedPayments: 650, outstandingBalance: 0, overpaidAmount: 150 }),
      receivable({
        approvedCharges: 100, contractDue: 600, postedPayments: 450,
        chargeCredits: 50, outstandingBalance: 100,
      }),
    ]
    for (const row of cases) {
      const summary = buildBookingMoneySummary(booking(), row)
      expect(summary).toBeDefined()
      const reconciled = Number((
        (summary?.paid || 0) + (summary?.remaining || 0) - (summary?.overpaid || 0)
      ).toFixed(2))
      expect(reconciled).toBe(summary?.contractTotal)
    }
  })

  test('mechanic mask deletes the whole moneySummary nest; owner keeps it', () => {
    const row = {
      reference: 'GA-TEST-1',
      moneySummary: {
        currency: 'MAD', contractTotal: 500, paid: 300, remaining: 200,
        overpaid: 0, cautionHeld: 5000, commissionAccrued: 50, commissionPayable: 25,
      },
    }
    const masked = maskMoneyForRole({ ...row }, bookcarsTypes.AgencyRole.Mechanic)
    expect(masked).not.toHaveProperty('moneySummary')
    expect(masked.reference).toBe('GA-TEST-1')
    const owner = maskMoneyForRole({ ...row }, bookcarsTypes.AgencyRole.Owner)
    expect(owner.moneySummary).toEqual(row.moneySummary)
  })
})
