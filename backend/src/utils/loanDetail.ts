import * as bookcarsTypes from ':bookcars-types'
import {
  addMonthsClamped,
  dayStart,
  frequencyMonthsFor,
  loanCoveredForOccurrence,
  occurrencesBetween,
  periodKeyFor,
  round2,
} from './recurringObligations'

/**
 * 29 Dec 2026 (loan/import simplicity lane) — pure loan-detail
 * arithmetic, Car-Pro shape read in plain owner words.
 *
 * Money truth rules (never change an amount silently):
 * - The instalment is the bank's fixed amount. Left-to-pay is the
 *   sum of what each instalment still owes — the same reading as
 *   creditBalanceFor with recorded periods, so the detail and the
 *   To-pay card can never disagree.
 * - Capital/interest split exists ONLY when the bank table was
 *   imported (loanSchedule rows carry principal+interest). Without
 *   it the split is absent, never invented from a rate.
 * - When the split exists it must reconcile: capital left +
 *   interest left = left-to-pay. If the imported rows do not
 *   reconcile (bank rounding, edited row), `splitReconciles` is
 *   false and the UI labels the split as bank-table figures that
 *   do not add up to the instalments — amounts stay as imported.
 * - "Capital left" is not an early-settlement quote: the bank may
 *   add accrued interest/fees. The UI says so in one line.
 * - Open-ended credit (no count, no end): left-to-pay is null
 *   ("end not set"), rows are the recorded periods plus the next
 *   unpaid occurrence only.
 */

export interface LoanDetailPeriod {
  period: string
  amount: number
  paidAmount: number
}

export interface LoanDetailInput {
  amount: number
  anchor: Date
  frequency: bookcarsTypes.RecurringFrequency
  frequencyMonths?: number | null
  endDate?: Date | null
  paymentsCount?: number | null
  /** Recorded period bills (stored obligation reading). */
  periods?: LoanDetailPeriod[]
  /** Legacy derived loan: total recorded instalment money, allocated oldest-first. */
  legacyPaidTotal?: number
  /** Imported bank table (capital/interest split), when present. */
  schedule?: bookcarsTypes.LoanScheduleRow[]
  now?: Date
}

const isoDay = (d: Date): string => {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export const buildLoanDetail = (input: LoanDetailInput): Omit<
  bookcarsTypes.LoanDetail,
  'key' | 'title' | 'supplier' | 'car' | 'vendor' | 'identity' | 'active' | 'source' | 'autoDebit'
> => {
  const now = dayStart(input.now || new Date())
  const step = frequencyMonthsFor(input.frequency, input.frequencyMonths) || 1
  const anchor = dayStart(new Date(input.anchor))
  const periodByKey = new Map((input.periods || []).map((p) => [p.period, p]))
  const scheduleByPeriod = new Map(
    (input.schedule || []).map((row) => [
      periodKeyFor(new Date(`${row.dueDate}T12:00:00`), input.frequency),
      row,
    ]),
  )

  let totalCount: number | null = null
  if (input.paymentsCount && Number.isInteger(input.paymentsCount) && input.paymentsCount > 0) {
    totalCount = input.paymentsCount
  } else if (input.endDate) {
    totalCount = occurrencesBetween(
      anchor, input.frequency, anchor, input.endDate,
      { frequencyMonths: input.frequencyMonths, endDate: input.endDate },
    ).length || null
  }

  // Occurrence indexes to show: the whole contract when its end is
  // known; otherwise recorded periods + the next unpaid one.
  const indexes: number[] = []
  if (totalCount) {
    for (let i = 0; i < Math.min(totalCount, 600); i += 1) indexes.push(i)
  } else {
    const recordedIndexes = new Set<number>()
    for (let i = 0; i < 600; i += 1) {
      const due = addMonthsClamped(anchor, i * step)
      if (periodByKey.has(periodKeyFor(due, input.frequency))) recordedIndexes.add(i)
      if (due > now && recordedIndexes.size >= (input.periods || []).length) break
    }
    indexes.push(...[...recordedIndexes].sort((a, b) => a - b))
    // Next unpaid occurrence after the last recorded one.
    let next = indexes.length ? indexes[indexes.length - 1] + 1 : 0
    while (next < 600 && addMonthsClamped(anchor, next * step) < anchor) next += 1
    if (!indexes.includes(next)) indexes.push(next)
  }

  const rawRows = indexes.map((index) => {
    const dueDate = addMonthsClamped(anchor, index * step)
    const period = periodKeyFor(dueDate, input.frequency)
    const recorded = periodByKey.get(period)
    const bankRow = scheduleByPeriod.get(period)
    // A recorded period keeps its own bill; an imported row keeps
    // the bank instalment; otherwise the contract amount prices it.
    const amount = round2(recorded ? Number(recorded.amount || input.amount)
      : bankRow ? Number(bankRow.instalment)
        : input.amount)
    const paidAmount = round2(recorded
      ? Math.min(amount, Math.max(0, Number(recorded.paidAmount || 0)))
      : input.legacyPaidTotal !== undefined
        ? loanCoveredForOccurrence(index, input.amount, input.legacyPaidTotal)
        : 0)
    const remainingAmount = round2(Math.max(0, amount - paidAmount))
    return {
      index,
      dueDate: isoDay(dueDate),
      period,
      amount,
      paidAmount,
      remainingAmount,
      ...(bankRow?.principal !== undefined ? { principal: round2(Number(bankRow.principal)) } : {}),
      ...(bankRow?.interest !== undefined ? { interest: round2(Number(bankRow.interest)) } : {}),
      ...(bankRow?.balanceAfter !== undefined ? { balanceAfter: round2(Number(bankRow.balanceAfter)) } : {}),
      overdue: remainingAmount > 0.005 && dueDate < now,
    }
  })

  const firstUnpaid = rawRows.findIndex((row) => row.remainingAmount > 0.005)
  const rows: bookcarsTypes.LoanDetailRow[] = rawRows.map((row, i) => ({
    index: row.index,
    dueDate: row.dueDate,
    period: row.period,
    amount: row.amount,
    paidAmount: row.paidAmount,
    remainingAmount: row.remainingAmount,
    ...(row.principal !== undefined ? { principal: row.principal } : {}),
    ...(row.interest !== undefined ? { interest: row.interest } : {}),
    ...(row.balanceAfter !== undefined ? { balanceAfter: row.balanceAfter } : {}),
    group: row.remainingAmount <= 0.005 ? 'paid' : i === firstUnpaid ? 'next' : 'later',
    overdue: row.overdue,
  }))

  const paymentsDone = rows.filter((row) => row.remainingAmount <= 0.005).length
  const paidTotal = round2(rows.reduce((sum, row) => sum + row.paidAmount, 0))
  const leftToPay = totalCount
    ? round2(rows.reduce((sum, row) => sum + row.remainingAmount, 0))
    : null
  const totalContract = totalCount
    ? round2(rows.reduce((sum, row) => sum + row.amount, 0))
    : null
  const nextRow = firstUnpaid >= 0 ? rows[firstUnpaid] : null

  // Capital/interest split: only from a complete imported table.
  const splitRows = rows.filter((row) => row.principal !== undefined && row.interest !== undefined)
  const hasSplit = totalCount !== null && splitRows.length === rows.length && rows.length > 0
  let split: bookcarsTypes.LoanDetail['split'] = null
  if (hasSplit) {
    const capitalTotal = round2(splitRows.reduce((s, r) => s + (r.principal || 0), 0))
    const interestTotal = round2(splitRows.reduce((s, r) => s + (r.interest || 0), 0))
    // Paid split counts fully-paid instalments only; a partial
    // instalment's capital/interest order is the bank's, not ours.
    const paidSplitRows = splitRows.filter((row) => row.remainingAmount <= 0.005)
    const capitalPaid = round2(paidSplitRows.reduce((s, r) => s + (r.principal || 0), 0))
    const interestPaid = round2(paidSplitRows.reduce((s, r) => s + (r.interest || 0), 0))
    const capitalLeft = round2(capitalTotal - capitalPaid)
    const interestLeft = round2(interestTotal - interestPaid)
    split = {
      capitalTotal,
      interestTotal,
      capitalPaid,
      interestPaid,
      capitalLeft,
      interestLeft,
      // The one-line reconciliation the owner reads. Partial rows
      // keep their unpaid part inside capital+interest left, so the
      // sum must equal left-to-pay plus what partial rows already
      // paid toward their split.
      splitReconciles: leftToPay !== null
        && Math.abs(capitalLeft + interestLeft - leftToPay
          - splitRows.filter((r) => r.paidAmount > 0.005 && r.remainingAmount > 0.005)
            .reduce((s, r) => s + r.paidAmount, 0)) <= 0.02,
    }
  }

  return {
    monthlyAmount: round2(input.amount),
    frequency: input.frequency,
    firstDueDate: isoDay(anchor),
    lastDueDate: totalCount && rows.length ? rows[rows.length - 1].dueDate : null,
    paymentsTotal: totalCount,
    paymentsDone,
    paymentsLeft: totalCount ? rows.filter((row) => row.remainingAmount > 0.005).length : null,
    percentPaid: totalCount && totalContract && totalContract > 0
      ? Math.min(100, Math.round((paidTotal / totalContract) * 100))
      : null,
    totalContract,
    paidTotal,
    leftToPay,
    nextPayment: nextRow
      ? {
        dueDate: nextRow.dueDate,
        period: nextRow.period,
        amount: nextRow.remainingAmount,
        instalment: nextRow.amount,
        overdue: nextRow.overdue,
      }
      : null,
    split,
    rows,
  }
}
