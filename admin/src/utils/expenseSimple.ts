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

/** Rhythm picker values: 'once' is only the due-read marker of a
 * Fixed one-off, never a rhythm an obligation can be saved with
 * (the backend refuses it), so every picker excludes it. */
export const RECURRING_FREQUENCIES: bookcarsTypes.RecurringFrequency[] = Object
  .values(bookcarsTypes.RecurringFrequency)
  .filter((value) => value !== bookcarsTypes.RecurringFrequency.Once)

export const isExpenseKind = (value: string | null | undefined): value is ExpenseKind => (
  value === 'paper' || value === 'credit' || value === 'recurrent' || value === 'fixed'
)

/**
 * 28 Dec 2026 (jyoti screenshot) - type defaults are scope x kind.
 * This car + Recurrent showed agency types (rent, salaries,
 * accounting, bank fees, agents) because defaults were keyed by
 * kind alone. Car papers are assurance/vignette/visite; car
 * recurrent is GPS/cleaning; agency recurrent is rent/salary/etc.
 * Owner custom types carry their own scope (category.scope);
 * absent scope = both (legacy).
 */
export const USUAL_TYPE_KEYS: Record<ExpenseScope, Record<ExpenseKind, bookcarsTypes.MaintenanceExpenseType[]>> = {
  car: {
    paper: [
      bookcarsTypes.MaintenanceExpenseType.Insurance,
      bookcarsTypes.MaintenanceExpenseType.Vignette,
      bookcarsTypes.MaintenanceExpenseType.VisiteTechnique,
    ],
    credit: [bookcarsTypes.MaintenanceExpenseType.LoanPayment],
    recurrent: [
      bookcarsTypes.MaintenanceExpenseType.Oil,
      bookcarsTypes.MaintenanceExpenseType.Gps,
      bookcarsTypes.MaintenanceExpenseType.Cleaning,
      bookcarsTypes.MaintenanceExpenseType.Other,
    ],
    fixed: [
      bookcarsTypes.MaintenanceExpenseType.Oil,
      bookcarsTypes.MaintenanceExpenseType.Repair,
      bookcarsTypes.MaintenanceExpenseType.Maintenance,
      bookcarsTypes.MaintenanceExpenseType.Tyres,
      bookcarsTypes.MaintenanceExpenseType.Battery,
      bookcarsTypes.MaintenanceExpenseType.Fuel,
      bookcarsTypes.MaintenanceExpenseType.Cleaning,
      bookcarsTypes.MaintenanceExpenseType.Fines,
      bookcarsTypes.MaintenanceExpenseType.Bodywork,
      bookcarsTypes.MaintenanceExpenseType.Glass,
      bookcarsTypes.MaintenanceExpenseType.Electrical,
      bookcarsTypes.MaintenanceExpenseType.AirConditioning,
      bookcarsTypes.MaintenanceExpenseType.Exhaust,
      bookcarsTypes.MaintenanceExpenseType.AdBlue,
      bookcarsTypes.MaintenanceExpenseType.Other,
    ],
  },
  agency: {
    paper: [
      bookcarsTypes.MaintenanceExpenseType.Insurance,
      bookcarsTypes.MaintenanceExpenseType.Other,
    ],
    credit: [bookcarsTypes.MaintenanceExpenseType.LoanPayment],
    recurrent: [
      bookcarsTypes.MaintenanceExpenseType.Rent,
      bookcarsTypes.MaintenanceExpenseType.Salaries,
      bookcarsTypes.MaintenanceExpenseType.Accounting,
      bookcarsTypes.MaintenanceExpenseType.BankFees,
      bookcarsTypes.MaintenanceExpenseType.Agents,
      bookcarsTypes.MaintenanceExpenseType.Other,
    ],
    fixed: [
      bookcarsTypes.MaintenanceExpenseType.Accounting,
      bookcarsTypes.MaintenanceExpenseType.BankFees,
      bookcarsTypes.MaintenanceExpenseType.Agents,
      bookcarsTypes.MaintenanceExpenseType.Other,
    ],
  },
}

/** Does this type belong in the scope x kind picker? System types
 * follow the matrix; custom types follow their stored scope. */
export const categoryInScopeKind = (
  category: bookcarsTypes.MaintenanceCategory,
  scope: ExpenseScope,
  kind: ExpenseKind,
): boolean => {
  if (category.systemKey) {
    return USUAL_TYPE_KEYS[scope][kind].includes(category.systemKey)
  }
  return !category.scope || category.scope === scope
}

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
  obligation: Pick<bookcarsTypes.RecurringObligation, 'kind' | 'autoSource' | 'superCategory' | 'category' | 'expenseKind'>,
): ExpenseKind => {
  // Backend-stored chip wins (27 Dec integration); derivation below
  // is only for legacy rows saved before the simple model.
  if (obligation.expenseKind && obligation.expenseKind !== bookcarsTypes.ExpenseKind.Fixed) {
    return obligation.expenseKind as ExpenseKind
  }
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
 * one-time) and identity (employee/lease/meter/policy/loan,
 * part of the duplicate key so two salaries both pay).
 *
 * They are built ONLY here and spread into create payloads. The
 * backend persists + validates them under these exact names
 * (scope / expenseKind / identity - integrated 27 Dec; the FE
 * lane's draft name identityLabel never reached the API).
 * Do not scatter them elsewhere.
 */
export interface ExpenseContractFields {
  scope: bookcarsTypes.ExpenseScope
  // Named expenseKind, not kind: the obligation payload already
  // carries kind (insurance/vignette/loan/other mirror) and the
  // operator kind must never overwrite it.
  expenseKind: bookcarsTypes.ExpenseKind
  identity?: string
}

export const expenseContractFields = (
  scope: ExpenseScope,
  kind: ExpenseKind,
  identity?: string,
): ExpenseContractFields => ({
  scope: scope === 'car'
    ? bookcarsTypes.ExpenseScope.Car
    : bookcarsTypes.ExpenseScope.Agency,
  expenseKind: kind === 'paper' ? bookcarsTypes.ExpenseKind.Paper
    : kind === 'credit' ? bookcarsTypes.ExpenseKind.Credit
      : kind === 'recurrent' ? bookcarsTypes.ExpenseKind.Recurrent
        : bookcarsTypes.ExpenseKind.Fixed,
  ...(identity?.trim() ? { identity: identity.trim() } : {}),
})

/**
 * Unpaid Fixed (one-time) expenses from the loaded list
 * (remaining > 0, no recurringKey: period bills belong to the due
 * list). Since integration the backend due read already merges
 * unpaid one-offs into To pay (source 'expense'), so this list is
 * ONLY the Mechanic's door - that role has no due read at all.
 * Showing both for a due-reader would be two pay doors.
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
    const sameIdentity = norm(row.identity || row.vendor || '') === norm(input.identity)
      || norm(row.title) === norm(input.title)
    return sameType && sameIdentity && Math.abs(row.amount - input.amount) < 0.005
  })
}

/**
 * 29 Dec 2026 (Car-Pro shape) - the operator never picks an
 * abstract kind first. One plain modal: car/agency, "What is it?"
 * common chips, amount, paid/to-pay. Tapping a chip sets BOTH the
 * type and its kind (Insurance = paper/yearly, Rent = recurrent/
 * monthly, Repair = fixed/once), so storage semantics are exactly
 * the four-kind model above - only the asking order changed.
 * Everything else (full type list, kind, frequency, date, contract,
 * name, note) lives under More options.
 */
export interface CommonExpenseChip {
  kind: ExpenseKind
  systemKey: bookcarsTypes.MaintenanceExpenseType
}

const COMMON_CHIPS: Record<ExpenseScope, CommonExpenseChip[]> = {
  car: [
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Repair },
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Fuel },
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Cleaning },
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Oil },
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Tyres },
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Fines },
    { kind: 'paper', systemKey: bookcarsTypes.MaintenanceExpenseType.Insurance },
    { kind: 'paper', systemKey: bookcarsTypes.MaintenanceExpenseType.Vignette },
    { kind: 'credit', systemKey: bookcarsTypes.MaintenanceExpenseType.LoanPayment },
    { kind: 'recurrent', systemKey: bookcarsTypes.MaintenanceExpenseType.Gps },
  ],
  agency: [
    { kind: 'recurrent', systemKey: bookcarsTypes.MaintenanceExpenseType.Rent },
    { kind: 'recurrent', systemKey: bookcarsTypes.MaintenanceExpenseType.Salaries },
    { kind: 'recurrent', systemKey: bookcarsTypes.MaintenanceExpenseType.Accounting },
    { kind: 'recurrent', systemKey: bookcarsTypes.MaintenanceExpenseType.BankFees },
    { kind: 'paper', systemKey: bookcarsTypes.MaintenanceExpenseType.Insurance },
    { kind: 'credit', systemKey: bookcarsTypes.MaintenanceExpenseType.LoanPayment },
    { kind: 'fixed', systemKey: bookcarsTypes.MaintenanceExpenseType.Other },
  ],
}

/** Common chips this role may save (credit/recurrent gates hide
 * their chips, never a dead button). */
export const commonExpenseChips = (
  scope: ExpenseScope,
  visibleKinds: ExpenseKind[],
): CommonExpenseChip[] => COMMON_CHIPS[scope].filter((chip) => visibleKinds.includes(chip.kind))

/** Can this type repeat as a recurrent expense? Only types in the
 * scope x recurrent matrix (Oil/GPS/Cleaning/Other for a car;
 * rent/salary/... for the agency). A repair stays one-time. */
export const canRepeatAsRecurrent = (
  scope: ExpenseScope,
  category?: bookcarsTypes.MaintenanceCategory | null,
): boolean => !!category && categoryInScopeKind(category, scope, 'recurrent')
  && superCategoryOfCategoryKind(category) === bookcarsTypes.CarExpenseSuperCategory.Others

// Local mirror of MaintenanceTypeSelect.superCategoryOfCategory
// (kept here so this pure module never imports a component).
const superCategoryOfCategoryKind = (
  category: bookcarsTypes.MaintenanceCategory,
): bookcarsTypes.CarExpenseSuperCategory => {
  if (category.superCategory) {
    return category.superCategory
  }
  switch (category.systemKey) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance:
    case bookcarsTypes.MaintenanceExpenseType.Vignette:
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique:
      return bookcarsTypes.CarExpenseSuperCategory.Paper
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment:
      return bookcarsTypes.CarExpenseSuperCategory.Credit
    default:
      return bookcarsTypes.CarExpenseSuperCategory.Others
  }
}

/**
 * 29 Dec 2026 (Car-Pro shape) - maintenance plan presets.
 * One plain modal: vehicle, "What job?" chips, "Every…" preset
 * chips, one summary sentence. Presets are plain interval choices
 * (km OR days), never a claim about a car: the only job-specific
 * suggestion is Oil 10000 km / 180 days, the example already in
 * the in-app guide (GUIDE_EXAMPLE_BODY), and the operator can
 * change it before saving. Remind/last-service/cost stay out:
 * cost is recorded when the job is done (complete-service), the
 * next-due fields live under More options.
 */
export interface PlanPreset {
  intervalKm?: number
  intervalDays?: number
}

export const PLAN_PRESETS: PlanPreset[] = [
  { intervalKm: 5000 },
  { intervalKm: 10000 },
  { intervalDays: 30 },
  { intervalDays: 90 },
  { intervalDays: 180 },
  { intervalDays: 365 },
]

export const OIL_PLAN_PRESET: PlanPreset = { intervalKm: 10000, intervalDays: 180 }

/** Job chips for the plan modal, in operator order. */
export const PLAN_JOB_KEYS: bookcarsTypes.MaintenanceExpenseType[] = [
  bookcarsTypes.MaintenanceExpenseType.Oil,
  bookcarsTypes.MaintenanceExpenseType.Maintenance,
  bookcarsTypes.MaintenanceExpenseType.Tyres,
  bookcarsTypes.MaintenanceExpenseType.Battery,
  bookcarsTypes.MaintenanceExpenseType.Cleaning,
  bookcarsTypes.MaintenanceExpenseType.VisiteTechnique,
  bookcarsTypes.MaintenanceExpenseType.Repair,
  bookcarsTypes.MaintenanceExpenseType.Other,
]
