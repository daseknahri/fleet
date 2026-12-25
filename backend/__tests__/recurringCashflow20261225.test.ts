import * as bookcarsTypes from ':bookcars-types'
import {
  cashFlowGroupForExpenseType,
  dueStatusFor,
  expenseTypeForKind,
  isOccurrence,
  loanCoveredForOccurrence,
  monthRange,
  occurrencesBetween,
  periodKeyFor,
} from '../src/utils/recurringObligations'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// 25 Dec 2026 Track B — monthly car payment + assurance + other
// recurring costs: pure period/occurrence/group rules. DB behaviour
// (duplicate period, journal posting) is in the integration suite.
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12)
const F = bookcarsTypes.RecurringFrequency

describe('recurring periods', () => {
  it('period keys are stable and distinct per frequency', () => {
    expect(periodKeyFor(at(2026, 12, 5), F.Monthly)).toBe('2026-12')
    expect(periodKeyFor(at(2026, 12, 5), F.Quarterly)).toBe('2026-Q4')
    expect(periodKeyFor(at(2026, 2, 5), F.Quarterly)).toBe('2026-Q1')
    expect(periodKeyFor(at(2026, 12, 5), F.Semiannual)).toBe('2026-H2')
    expect(periodKeyFor(at(2026, 3, 5), F.Semiannual)).toBe('2026-H1')
    expect(periodKeyFor(at(2026, 12, 5), F.Annual)).toBe('2026')
  })

  it('monthly occurrences clamp month-end without drifting', () => {
    const occ = occurrencesBetween(at(2026, 1, 31), F.Monthly, at(2026, 1, 1), at(2026, 4, 30))
    expect(occ.map((o) => [o.dueDate.getMonth() + 1, o.dueDate.getDate(), o.period])).toEqual([
      [1, 31, '2026-01'], [2, 28, '2026-02'], [3, 31, '2026-03'], [4, 30, '2026-04'],
    ])
  })

  it('annual assurance occurs once a year; duration caps a loan', () => {
    const annual = occurrencesBetween(at(2025, 6, 15), F.Annual, at(2025, 1, 1), at(2027, 12, 31))
    expect(annual.map((o) => o.period)).toEqual(['2025', '2026', '2027'])
    const loan = occurrencesBetween(at(2026, 1, 5), F.Monthly, at(2026, 1, 1), at(2027, 12, 31), { maxCount: 12 })
    expect(loan).toHaveLength(12)
    expect(loan[11].period).toBe('2026-12')
  })

  it('isOccurrence rejects a wrong day and a wrong period', () => {
    expect(isOccurrence(at(2026, 1, 5), F.Monthly, at(2026, 12, 5), '2026-12')).toBe(true)
    expect(isOccurrence(at(2026, 1, 5), F.Monthly, at(2026, 12, 6), '2026-12')).toBe(false)
    expect(isOccurrence(at(2026, 1, 5), F.Monthly, at(2026, 12, 5), '2026-11')).toBe(false)
  })

  it('monthRange parses YYYY-MM only', () => {
    expect(monthRange('2026-12')?.start.getMonth()).toBe(11)
    expect(monthRange('2026-13')).toBeNull()
    expect(monthRange('Dec 2026')).toBeNull()
  })
})

describe('recurring money rules', () => {
  it('kinds land as the right expense types', () => {
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Loan)).toBe('loanPayment')
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Insurance)).toBe('insurance')
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Vignette)).toBe('vignette')
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Tax)).toBe('other')
  })

  it('cash-flow groups: loan / insurance / maintenance / other', () => {
    expect(cashFlowGroupForExpenseType('loanPayment')).toBe('loan')
    expect(cashFlowGroupForExpenseType('insurance')).toBe('insurance')
    expect(cashFlowGroupForExpenseType('repair')).toBe('maintenance')
    expect(cashFlowGroupForExpenseType('oil')).toBe('maintenance')
    expect(cashFlowGroupForExpenseType('vignette')).toBe('other')
    expect(cashFlowGroupForExpenseType('rent')).toBe('other')
    expect(cashFlowGroupForExpenseType('fuel')).toBe('other')
  })

  it('legacy loan payments cover instalments oldest-first', () => {
    expect(loanCoveredForOccurrence(0, 3200, 3200)).toBe(3200)
    expect(loanCoveredForOccurrence(1, 3200, 3200)).toBe(0)
    expect(loanCoveredForOccurrence(1, 3200, 4000)).toBe(800)
    expect(loanCoveredForOccurrence(0, 3200, 0)).toBe(0)
  })

  it('due status: paid / partial / overdue / due / upcoming', () => {
    const now = at(2026, 12, 25)
    expect(dueStatusFor(at(2026, 12, 5), 0, 3200, now)).toBe('paid')
    expect(dueStatusFor(at(2026, 12, 5), 400, 2800, now)).toBe('partial')
    expect(dueStatusFor(at(2026, 12, 5), 3200, 0, now)).toBe('overdue')
    expect(dueStatusFor(at(2026, 12, 25), 3200, 0, now)).toBe('due')
    expect(dueStatusFor(at(2027, 1, 5), 3200, 0, now)).toBe('upcoming')
  })

  it('duplicate-period refusal is plain fr/ar/es, code kept', () => {
    const raw = 'RECURRING_PERIOD_ALREADY_PAID: 2026-12 is already recorded as paid for this obligation.'
    for (const lang of ['fr', 'ar', 'es'] as const) {
      const localized = localizeErrorMessage(raw, 409, lang)
      expect(localized.code).toBe('RECURRING_PERIOD_ALREADY_PAID')
      expect(localized.specific).toBe(true)
      expect(localized.message).not.toContain('already recorded')
    }
  })
})
