import * as bookcarsTypes from ':bookcars-types'

/**
 * 25 Dec 2026 (Track B) — pure recurring-obligation arithmetic:
 * monthly car payment, assurance, vignette/tax and other fixed
 * costs. No DB here; the controller feeds it stored obligations,
 * car financing blocks and period expenses. Dates are local
 * calendar dates (agency timezone handling matches financingSchedule:
 * day-start local dates, month-end anchors clamp without drifting —
 * 31 Jan -> 28 Feb -> 31 Mar, each date derived from the anchor).
 */

export const FREQUENCY_MONTHS: Partial<Record<bookcarsTypes.RecurringFrequency, number>> = {
  [bookcarsTypes.RecurringFrequency.Monthly]: 1,
  [bookcarsTypes.RecurringFrequency.Quarterly]: 3,
  [bookcarsTypes.RecurringFrequency.Semiannual]: 6,
  [bookcarsTypes.RecurringFrequency.Annual]: 12,
}

export const MAX_FREQUENCY_MONTHS = 60

/** Step in months for a frequency. Custom carries its own step
 * (owner-chosen, 1-60); an invalid custom step returns null so
 * callers refuse instead of silently assuming monthly - the exact
 * confusion behind 'why is assurance monthly?'. */
export const frequencyMonthsFor = (
  frequency: bookcarsTypes.RecurringFrequency,
  frequencyMonths?: number | null,
): number | null => {
  if (frequency === bookcarsTypes.RecurringFrequency.Custom) {
    return Number.isInteger(frequencyMonths) && (frequencyMonths as number) >= 1
      && (frequencyMonths as number) <= MAX_FREQUENCY_MONTHS
      ? frequencyMonths as number
      : null
  }
  return FREQUENCY_MONTHS[frequency] ?? null
}

export const round2 = (n: number): number => Math.round(n * 100) / 100

export const dayStart = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate())

export const addMonthsClamped = (anchor: Date, months: number): Date => {
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  d.setMonth(d.getMonth() + months)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(anchor.getDate(), lastDay))
  return d
}

/** Next due date after `dueDate` for this frequency (month-end
 * clamps from the anchor day: 31 Jan yearly -> 31 Jan, monthly ->
 * 28 Feb then 31 Mar when derived from the anchor). Null when a
 * custom step is invalid. */
export const nextDueDate = (
  dueDate: Date,
  frequency: bookcarsTypes.RecurringFrequency,
  frequencyMonths?: number | null,
): Date | null => {
  const step = frequencyMonthsFor(frequency, frequencyMonths)
  return step ? addMonthsClamped(dayStart(dueDate), step) : null
}

/**
 * The period a due date pays. Monthly '2026-12', quarterly '2026-Q4',
 * semiannual '2026-H2', annual '2026', custom '2026-12' (the due
 * month - distinct for any step >= 1 month, including every 24
 * months). One expense per key+period is the duplicate guard, so
 * the period must be stable for a given occurrence and distinct
 * between occurrences. Existing named-frequency keys are unchanged,
 * so already-paid periods stay blocked after this change.
 */
export const periodKeyFor = (dueDate: Date, frequency: bookcarsTypes.RecurringFrequency): string => {
  const y = dueDate.getFullYear()
  const m = dueDate.getMonth() + 1
  switch (frequency) {
    case bookcarsTypes.RecurringFrequency.Quarterly:
      return `${y}-Q${Math.floor((m - 1) / 3) + 1}`
    case bookcarsTypes.RecurringFrequency.Semiannual:
      return `${y}-H${m <= 6 ? 1 : 2}`
    case bookcarsTypes.RecurringFrequency.Annual:
      return `${y}`
    default:
      return `${y}-${String(m).padStart(2, '0')}`
  }
}

export interface Occurrence {
  index: number
  dueDate: Date
  period: string
}

/**
 * Occurrences of an anchored schedule inside [from, to] (inclusive,
 * day granularity), optionally capped by a total count (loan
 * duration) and an end date. The anchor is occurrence 0.
 */
export const occurrencesBetween = (
  anchor: Date,
  frequency: bookcarsTypes.RecurringFrequency,
  from: Date,
  to: Date,
  options?: { maxCount?: number, endDate?: Date | null, frequencyMonths?: number | null },
): Occurrence[] => {
  const step = frequencyMonthsFor(frequency, options?.frequencyMonths)
  if (!step) {
    return []
  }
  const start = dayStart(anchor)
  const lo = dayStart(from)
  const hi = dayStart(to)
  const end = options?.endDate ? dayStart(new Date(options.endDate)) : null
  const out: Occurrence[] = []
  // Start near the window instead of walking from a years-old anchor.
  const monthsDiff = (lo.getFullYear() - start.getFullYear()) * 12 + (lo.getMonth() - start.getMonth())
  let index = Math.max(0, Math.floor(monthsDiff / step) - 1)
  for (; ; index += 1) {
    if (options?.maxCount !== undefined && index >= options.maxCount) {
      break
    }
    const dueDate = addMonthsClamped(start, index * step)
    if (dueDate > hi || (end && dueDate > end)) {
      break
    }
    if (dueDate >= lo) {
      out.push({ index, dueDate, period: periodKeyFor(dueDate, frequency) })
    }
    if (index > 1200) {
      break
    }
  }
  return out
}

/** Is `dueDate` a real occurrence of this schedule (period matches)? */
export const isOccurrence = (
  anchor: Date,
  frequency: bookcarsTypes.RecurringFrequency,
  dueDate: Date,
  period: string,
  options?: { maxCount?: number, endDate?: Date | null, frequencyMonths?: number | null },
): boolean => {
  const day = dayStart(dueDate)
  const found = occurrencesBetween(anchor, frequency, day, day, options)
  return found.length === 1 && found[0].period === period
}

/** Which expense type a paid obligation lands as. */
export const expenseTypeForKind = (kind: bookcarsTypes.RecurringObligationKind): bookcarsTypes.MaintenanceExpenseType => {
  switch (kind) {
    case bookcarsTypes.RecurringObligationKind.Loan:
      return bookcarsTypes.MaintenanceExpenseType.LoanPayment
    case bookcarsTypes.RecurringObligationKind.Insurance:
      return bookcarsTypes.MaintenanceExpenseType.Insurance
    case bookcarsTypes.RecurringObligationKind.Vignette:
      return bookcarsTypes.MaintenanceExpenseType.Vignette
    case bookcarsTypes.RecurringObligationKind.Visite:
      return bookcarsTypes.MaintenanceExpenseType.VisiteTechnique
    default:
      return bookcarsTypes.MaintenanceExpenseType.Other
  }
}

/** Car papers with exactly one live obligation per car: a second
 * active assurance/vignette/visite/loan for the same car would show
 * due twice and could be paid twice. Tax/Other stay repeatable
 * (several taxes / fixed costs per car or agency are real). */
export const ONE_PER_CAR_KINDS = new Set<bookcarsTypes.RecurringObligationKind>([
  bookcarsTypes.RecurringObligationKind.Loan,
  bookcarsTypes.RecurringObligationKind.Insurance,
  bookcarsTypes.RecurringObligationKind.Vignette,
  bookcarsTypes.RecurringObligationKind.Visite,
])

export const isOnePerCarKind = (kind: bookcarsTypes.RecurringObligationKind): boolean => ONE_PER_CAR_KINDS.has(kind)

export type CashFlowGroup = 'loan' | 'insurance' | 'maintenance' | 'other'

const MAINTENANCE_TYPES = new Set<string>([
  bookcarsTypes.MaintenanceExpenseType.Maintenance,
  bookcarsTypes.MaintenanceExpenseType.Repair,
  bookcarsTypes.MaintenanceExpenseType.Cleaning,
  bookcarsTypes.MaintenanceExpenseType.Oil,
  bookcarsTypes.MaintenanceExpenseType.Tyres,
  bookcarsTypes.MaintenanceExpenseType.Battery,
  bookcarsTypes.MaintenanceExpenseType.VisiteTechnique,
  bookcarsTypes.MaintenanceExpenseType.AdBlue,
  bookcarsTypes.MaintenanceExpenseType.Bodywork,
  bookcarsTypes.MaintenanceExpenseType.Glass,
  bookcarsTypes.MaintenanceExpenseType.Electrical,
  bookcarsTypes.MaintenanceExpenseType.AirConditioning,
  bookcarsTypes.MaintenanceExpenseType.Exhaust,
])

/** Cash-flow grouping of an expense type: loan / insurance /
 * maintenance (workshop & running repairs) / other (vignette, tax,
 * rent, salaries, fuel, fines, …). */
export const cashFlowGroupForExpenseType = (type: string): CashFlowGroup => {
  if (type === bookcarsTypes.MaintenanceExpenseType.LoanPayment) {
    return 'loan'
  }
  if (type === bookcarsTypes.MaintenanceExpenseType.Insurance) {
    return 'insurance'
  }
  return MAINTENANCE_TYPES.has(type) ? 'maintenance' : 'other'
}

export const emptyOuts = (): Record<CashFlowGroup, number> => ({
  loan: 0, insurance: 0, maintenance: 0, other: 0,
})

/**
 * Loan allocation: recorded Loan-payment money covers instalments
 * oldest-first (the same reading as financingSchedule's
 * paymentsMade). Returns how much of occurrence `index` is already
 * covered, so a legacy manually-recorded instalment never shows as
 * still due — and is never recorded a second time.
 */
export const loanCoveredForOccurrence = (index: number, instalment: number, recordedPaidTotal: number): number => {
  if (!(instalment > 0) || !(recordedPaidTotal > 0)) {
    return 0
  }
  return round2(Math.max(0, Math.min(instalment, recordedPaidTotal - index * instalment)))
}

export type DueStatus = bookcarsTypes.RecurringDueItem['status']

export const dueStatusFor = (dueDate: Date, remainingAmount: number, paidAmount: number, now: Date): DueStatus => {
  if (remainingAmount <= 0.005) {
    return 'paid'
  }
  if (paidAmount > 0.005) {
    return 'partial'
  }
  const today = dayStart(now)
  const due = dayStart(dueDate)
  if (due < today) {
    return 'overdue'
  }
  return due.getTime() === today.getTime() ? 'due' : 'upcoming'
}

/** Parse a 'YYYY-MM' month param into [start, endExclusive). */
export const monthRange = (month: string): { start: Date, end: Date } | null => {
  const match = /^(\d{4})-(\d{2})$/.exec(month || '')
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const mon = Number(match[2])
  if (mon < 1 || mon > 12) {
    return null
  }
  return { start: new Date(year, mon - 1, 1), end: new Date(year, mon, 1) }
}

export const currentMonthKey = (now: Date = new Date()): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`

/**
 * 27 Dec 2026 (simple expense model) — pure helpers shared by the
 * obligation + expense controllers.
 *
 * Identity is the duplicate key the owner actually means: the
 * employee for a salary, the lease for rent, the policy/loan
 * reference for paper/credit. Normalised (trim, collapse spaces,
 * lower-case, strip accents) so " Ahmed " and "ahmed" are one
 * identity, while Ahmed and Sara coexist and both pay.
 */
export const identityKeyFor = (identity?: string | null): string => (identity || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .trim()
  .replace(/\s+/g, ' ')
  .toLowerCase()

/** The owner's chip for a stored obligation, derived when the row
 * predates the simple door: Paper/Credit supercategories keep
 * their names, everything else recurrent is Recurrent. Fixed is
 * never an obligation (it is a one-off expense). */
export const expenseKindForObligation = (input: {
  expenseKind?: bookcarsTypes.ExpenseKind | string | null
  superCategory?: bookcarsTypes.CarExpenseSuperCategory | string | null
}): bookcarsTypes.ExpenseKind => {
  if (input.expenseKind
    && Object.values(bookcarsTypes.ExpenseKind).includes(input.expenseKind as bookcarsTypes.ExpenseKind)
    && input.expenseKind !== bookcarsTypes.ExpenseKind.Fixed) {
    return input.expenseKind as bookcarsTypes.ExpenseKind
  }
  if (input.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper) {
    return bookcarsTypes.ExpenseKind.Paper
  }
  if (input.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit) {
    return bookcarsTypes.ExpenseKind.Credit
  }
  return bookcarsTypes.ExpenseKind.Recurrent
}

export const scopeForCar = (carId?: string | null): bookcarsTypes.ExpenseScope => (
  carId ? bookcarsTypes.ExpenseScope.Car : bookcarsTypes.ExpenseScope.Agency
)

/**
 * Credit balance-to-zero: total contract (instalments x amount)
 * minus what period expenses already paid. Null when the contract
 * end is unknown (no paymentsCount and no endDate) — the UI must
 * say "end not set", never invent a balance. Principal/interest
 * are not split: the instalment is the bank's fixed amount.
 */
export const creditBalanceFor = (input: {
  amount: number
  anchor: Date
  frequency: bookcarsTypes.RecurringFrequency
  frequencyMonths?: number | null
  endDate?: Date | null
  paymentsCount?: number | null
  paidTotal: number
  // Recorded period bills (28 Dec 2026 solve): when present, the
  // balance is the sum of what each period still owes plus the
  // unrecorded instalments at the current amount. The old
  // totalCount x amount - paidTotal repriced already-paid
  // instalments whenever the amount was edited (36x2600-2500
  // showed 91,100 / 36 left instead of 35x2600 / 35).
  periods?: Array<{ amount: number, paidAmount: number }>
}): { creditBalance: number, paymentsRemaining: number } | null => {
  let totalCount: number | null = null
  if (input.paymentsCount && Number.isInteger(input.paymentsCount) && input.paymentsCount > 0) {
    totalCount = input.paymentsCount
  } else if (input.endDate) {
    totalCount = occurrencesBetween(
      input.anchor, input.frequency, input.anchor, input.endDate,
      { frequencyMonths: input.frequencyMonths, endDate: input.endDate },
    ).length
  }
  if (!totalCount || !(input.amount > 0)) {
    return null
  }
  if (input.periods) {
    const recordedRemaining = input.periods.reduce(
      (sum, p) => sum + Math.max(0, Number(p.amount || 0) - Number(p.paidAmount || 0)), 0,
    )
    const unrecorded = Math.max(0, totalCount - input.periods.length)
    const creditBalance = round2(recordedRemaining + unrecorded * input.amount)
    const openPeriods = input.periods.filter(
      (p) => Number(p.amount || 0) - Number(p.paidAmount || 0) > 0.005,
    ).length
    return {
      creditBalance,
      paymentsRemaining: creditBalance <= 0.005 ? 0 : openPeriods + unrecorded,
    }
  }
  const creditBalance = round2(Math.max(0, totalCount * input.amount - Math.max(0, input.paidTotal)))
  return {
    creditBalance,
    paymentsRemaining: creditBalance <= 0.005 ? 0 : Math.min(totalCount, Math.ceil(creditBalance / input.amount - 0.005)),
  }
}
