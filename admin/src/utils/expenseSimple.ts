import * as bookcarsTypes from ':bookcars-types'

/**
 * 27 Dec 2026 - the simple expense model, pure logic.
 *
 * User ruling: Fixed = one-time. Every expense, car or agency, is
 * one of four kinds the operator picks first:
 *   Paper     - expires and comes back (insurance, vignette, visite)
 *   Credit    - loan/leasing instalment until the balance ends
 *   Recurrent - the same cost comes back (rent, salary, GPS)
 *   Fixed     - ONE-TIME: paid once, never comes back by itself
 *
 * Storage is unchanged: Paper/Credit/Recurrent are
 * RecurringObligation rows (superCategory Paper/Credit/Others),
 * Fixed is a single MaintenanceExpense. This module is the only
 * place that translates between the four operator kinds and the
 * stored shapes, so the wizard, the car page and the agency tab
 * can never drift apart.
 */

export type ExpenseKind = 'paper' | 'credit' | 'recurrent' | 'fixed'
export type ExpenseScope = 'car' | 'agency'

export const EXPENSE_KINDS: ExpenseKind[] = ['paper', 'credit', 'recurrent', 'fixed']

export const isExpenseKind = (value: string | null | undefined): value is ExpenseKind => (
  value === 'paper' || value === 'credit' || value === 'recurrent' || value === 'fixed'
)

/** Stored supercategory behind each operator kind. Recurrent and
 * Fixed both live under Others; the rhythm (repeats vs once) is
 * what separates them, never a second type list. */
export const superCategoryOfKind = (
  kind: ExpenseKind,
): bookcarsTypes.CarExpenseSuperCategory => {
  switch (kind) {
    case 'paper': return bookcarsTypes.CarExpenseSuperCategory.Paper
    case 'credit': return bookcarsTypes.CarExpenseSuperCategory.Credit
    default: return bookcarsTypes.CarExpenseSuperCategory.Others
  }
}

/** Operator kind of a stored recurring obligation. */
export const kindOfObligation = (
  obligation: Pick<bookcarsTypes.RecurringObligation, 'kind' | 'autoSource' | 'superCategory' | 'category'>,
): ExpenseKind => {
  if (obligation.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper) {
    return 'paper'
  }
  if (obligation.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit) {
    return 'credit'
  }
  if (obligation.autoSource === 'car:loan'
    || obligation.kind === bookcarsTypes.RecurringObligationKind.Loan) {
    return 'credit'
  }
  if (obligation.autoSource && obligation.autoSource !== 'car:gps') {
    return 'paper'
  }
  if ([
    bookcarsTypes.RecurringObligationKind.Insurance,
    bookcarsTypes.RecurringObligationKind.Vignette,
    bookcarsTypes.RecurringObligationKind.Visite,
    bookcarsTypes.RecurringObligationKind.Tax,
  ].includes(obligation.kind)) {
    return 'paper'
  }
  const category = typeof obligation.category === 'object' ? obligation.category : null
  if (category?.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper) {
    return 'paper'
  }
  if (category?.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit) {
    return 'credit'
  }
  return 'recurrent'
}

/** Backend obligation kind mirror for a chosen type. The category
 * wins server-side; this keeps legacy kind-only readers correct. */
export const obligationKindFor = (
  kind: ExpenseKind,
  category?: bookcarsTypes.MaintenanceCategory | null,
): bookcarsTypes.RecurringObligationKind => {
  switch (category?.systemKey) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance:
      return bookcarsTypes.RecurringObligationKind.Insurance
    case bookcarsTypes.MaintenanceExpenseType.Vignette:
      return bookcarsTypes.RecurringObligationKind.Vignette
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique:
      return bookcarsTypes.RecurringObligationKind.Visite
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment:
      return bookcarsTypes.RecurringObligationKind.Loan
    default:
      return kind === 'paper' && !category
        ? bookcarsTypes.RecurringObligationKind.Tax
        : bookcarsTypes.RecurringObligationKind.Other
  }
}

/** Suggested rhythm per kind - prefilled, never forced. */
export const defaultFrequencyOfKind = (
  kind: ExpenseKind,
): bookcarsTypes.RecurringFrequency | '' => {
  switch (kind) {
    case 'paper': return bookcarsTypes.RecurringFrequency.Annual
    case 'credit':
    case 'recurrent': return bookcarsTypes.RecurringFrequency.Monthly
    default: return ''
  }
}

export const frequencyMonthsOf = (
  frequency: bookcarsTypes.RecurringFrequency | '',
  customMonths?: number,
): number | null => {
  switch (frequency) {
    case bookcarsTypes.RecurringFrequency.Monthly: return 1
    case bookcarsTypes.RecurringFrequency.Quarterly: return 3
    case bookcarsTypes.RecurringFrequency.Semiannual: return 6
    case bookcarsTypes.RecurringFrequency.Annual: return 12
    case bookcarsTypes.RecurringFrequency.Custom:
      return Number.isInteger(customMonths) && (customMonths as number) >= 1 && (customMonths as number) <= 60
        ? customMonths as number
        : null
    default: return null
  }
}

/** Month addition with the backend clamp rule: anchored day,
 * month-end clamps (31 Jan + 1 month = 28 Feb, + 12 = 31 Jan). */
export const addMonthsClamped = (anchor: Date, months: number): Date => {
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  d.setMonth(d.getMonth() + months)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(anchor.getDate(), lastDay))
  return d
}

const dayStart = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/**
 * Next occurrence of a recurring setup on/after `from`. A setup
 * whose first due is still in the future returns that first due -
 * this is what makes a paper expiring in 8 months visible the
 * moment it is saved ("Coming later"), instead of only when the
 * 30-day due horizon reaches it. Returns null once past endDate.
 */
export const nextOccurrence = (
  firstDueDate: Date | string,
  frequency: bookcarsTypes.RecurringFrequency,
  frequencyMonths: number | undefined,
  from: Date,
  endDate?: Date | string | null,
): Date | null => {
  const first = dayStart(new Date(firstDueDate))
  if (Number.isNaN(first.getTime())) {
    return null
  }
  const step = frequencyMonthsOf(frequency, frequencyMonths)
  if (!step) {
    return null
  }
  const start = dayStart(from)
  let next = first
  if (next < start) {
    const monthsDiff = (start.getFullYear() - first.getFullYear()) * 12
      + (start.getMonth() - first.getMonth())
    const steps = Math.max(0, Math.floor(monthsDiff / step))
    next = addMonthsClamped(first, steps * step)
    while (next < start) {
      next = addMonthsClamped(first, (Math.round(
        ((next.getFullYear() - first.getFullYear()) * 12 + (next.getMonth() - first.getMonth())) / step,
      ) + 1) * step)
    }
  }
  if (endDate) {
    const end = dayStart(new Date(endDate))
    if (!Number.isNaN(end.getTime()) && next > end) {
      return null
    }
  }
  return next
}

export interface ComingLaterRow {
  key: string
  title: string
  kind: ExpenseKind
  carName?: string
  amount: number
  nextDue: Date
}

/**
 * Saved setups whose next due is beyond the due horizon: the
 * "Coming later" list. Sorted soonest first. Car financing credit
 * (derived, no obligation row) is included from the car block so a
 * credit set on the car is visible too.
 */
export const comingLaterRows = (
  obligations: bookcarsTypes.RecurringObligation[],
  cars: bookcarsTypes.Car[],
  today: Date,
  horizonDays = 30,
): ComingLaterRow[] => {
  const horizon = dayStart(today)
  horizon.setDate(horizon.getDate() + horizonDays)
  const rows: ComingLaterRow[] = []
  obligations.filter((row) => row.active).forEach((row) => {
    const next = nextOccurrence(row.firstDueDate, row.frequency, row.frequencyMonths, today, row.endDate)
    if (!next || next <= horizon) {
      return
    }
    const car = typeof row.car === 'object' ? row.car : null
    rows.push({
      key: `obl:${row._id}`,
      title: row.title,
      kind: kindOfObligation(row),
      carName: car ? `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}` : undefined,
      amount: row.amount,
      nextDue: next,
    })
  })
  cars.forEach((car) => {
    const financing = car.financing
    if (!financing?.nextDueDate || !financing.instalmentAmount
      || financing.type === bookcarsTypes.CarFinancingType.Cash) {
      return
    }
    const next = dayStart(new Date(financing.nextDueDate))
    if (Number.isNaN(next.getTime()) || next <= horizon) {
      return
    }
    // A stored loan obligation for the same car already covers it.
    const covered = obligations.some((row) => row.active
      && kindOfObligation(row) === 'credit'
      && (typeof row.car === 'string' ? row.car : row.car?._id) === car._id)
    if (covered) {
      return
    }
    rows.push({
      key: `loan:${car._id}`,
      title: financing.lender || car.name,
      kind: 'credit',
      carName: `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`,
      amount: financing.instalmentAmount,
      nextDue: next,
    })
  })
  return rows.sort((a, b) => a.nextDue.getTime() - b.nextDue.getTime())
}

/** End date of a credit with a known payment count: the last
 * instalment date (first due + (count - 1) steps). */
export const creditEndDate = (
  firstDueDate: string,
  frequency: bookcarsTypes.RecurringFrequency | '',
  customMonths: number | undefined,
  paymentsCount: number,
): Date | null => {
  const step = frequencyMonthsOf(frequency, customMonths)
  const first = new Date(`${firstDueDate}T12:00:00`)
  if (!step || Number.isNaN(first.getTime()) || !Number.isInteger(paymentsCount) || paymentsCount < 1) {
    return null
  }
  return addMonthsClamped(first, (paymentsCount - 1) * step)
}

/**
 * CONTRACT FIELDS - coordinator/backend alignment point.
 *
 * The simple model needs three explicit facts the current API only
 * implies: scope (car vs agency - a blank car must never mean
 * "forgot the car"), kind (the operator's four words, Fixed =
 * one-time) and identityLabel (employee/lease/meter/policy/loan,
 * part of the duplicate key so two salaries both pay).
 *
 * They are built ONLY here and spread into create payloads. The
 * current backend normalises payloads to known fields, so sending
 * them today is inert; the backend lane persists + validates them
 * under these exact names. Do not scatter them elsewhere.
 */
export interface ExpenseContractFields {
  scope: ExpenseScope
  // Named expenseKind, not kind: the obligation payload already
  // carries kind (insurance/vignette/loan/other mirror) and the
  // operator kind must never overwrite it.
  expenseKind: ExpenseKind
  identityLabel?: string
}

export const expenseContractFields = (
  scope: ExpenseScope,
  kind: ExpenseKind,
  identityLabel?: string,
): ExpenseContractFields => ({
  scope,
  expenseKind: kind,
  ...(identityLabel?.trim() ? { identityLabel: identityLabel.trim() } : {}),
})

/**
 * ADAPTER - unpaid Fixed (one-time) expenses for To pay.
 * Today this reads the expenses list the page already loaded
 * (remaining > 0, no recurringKey: period bills belong to the due
 * list, showing both would be two pay doors for the same money).
 * The backend lane is adding a To-pay read that merges due items +
 * unpaid one-offs + Coming later; when it lands, only this
 * adapter's source changes, not the screens.
 */
export const unpaidOneOffs = (
  expenses: bookcarsTypes.MaintenanceExpense[],
): bookcarsTypes.MaintenanceExpense[] => expenses
  .filter((expense) => !expense.recurringKey
    && expense.amount - (expense.paidAmount ?? 0) > 0.005)
  .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

/** Instalments left on a credit setup with an end date, counting
 * the next occurrence. Null when open-ended (unknown balance). */
export const paymentsLeft = (
  firstDueDate: Date | string,
  frequency: bookcarsTypes.RecurringFrequency,
  frequencyMonths: number | undefined,
  endDate: Date | string | null | undefined,
  today: Date,
): number | null => {
  if (!endDate) {
    return null
  }
  const step = frequencyMonthsOf(frequency, frequencyMonths)
  const end = dayStart(new Date(endDate))
  const next = nextOccurrence(firstDueDate, frequency, frequencyMonths, today, endDate)
  if (!step || !next || Number.isNaN(end.getTime())) {
    return 0
  }
  const months = (end.getFullYear() - next.getFullYear()) * 12 + (end.getMonth() - next.getMonth())
  return Math.floor(months / step) + 1
}

/** Agency duplicate warn: same type + identity + amount already
 * active with no car. Two salaries differ by identity and pass;
 * an accidental second identical rent warns before saving. */
export const findDuplicateAgencySetup = (
  obligations: bookcarsTypes.RecurringObligation[],
  input: { categoryId: string, identity: string, amount: number, title: string },
): bookcarsTypes.RecurringObligation | undefined => {
  const norm = (value: string) => value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
  return obligations.find((row) => {
    if (!row.active || (typeof row.car === 'string' ? row.car : row.car?._id)) {
      return false
    }
    const rowCategory = typeof row.category === 'string' ? row.category : row.category?._id || ''
    const sameType = input.categoryId ? rowCategory === input.categoryId : true
    const sameIdentity = norm(row.vendor || '') === norm(input.identity)
      || norm(row.title) === norm(input.title)
    return sameType && sameIdentity && Math.abs(row.amount - input.amount) < 0.005
  })
}
