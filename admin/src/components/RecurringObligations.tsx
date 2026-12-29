import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Skeleton,
  TextField,
  Typography,
} from '@mui/material'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import { formatAmount, formatDate } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'
import { strings } from '@/lang/recurring-obligations'
import { strings as maintenanceStrings } from '@/lang/maintenance'
import { strings as simpleStrings } from '@/lang/expense-simple'
import AddExpenseWizard, { AddExpenseInitial } from '@/components/AddExpenseWizard'
import { addMonthsClamped, frequencyMonthsOf as simpleFrequencyMonthsOf } from '@/utils/expenseSimple'
import { Link } from 'react-router-dom'
import * as helper from '@/utils/helper'

/**
 * 25 Dec 2026 (Track B) — car instalment (monthly) + assurance/vignette/visite
 * (usually yearly) + other recurring costs, inside the Maintenance & expenses tab:
 * due/upcoming list (loan derived from car financing, stored
 * obligations, insurance-expiry hints), one-tap Record payment
 * (server creates expense + payment through the existing flow, so
 * cash/bank journals and reports count it exactly once), and the
 * monthly cash-flow summary. Deposit مبلغ الضمان never counts.
 */

interface Props {
  cars: bookcarsTypes.Car[]
  // Platform admin only: agencies an agency-level recurring payment
  // (no car) can belong to. Empty for agency users.
  suppliers?: bookcarsTypes.User[]
  canManage: boolean
  // only (Cash Journal: car papers / recurring payments where the
  // money is counted). Full panel keeps obligations + cash flow.
  onPaid?: () => void
  defaultMethod?: bookcarsTypes.RentalPaymentMethod
  /** False = credit rows are stripped for this role; label it. */
  canSeeCredit?: boolean
}

const currentMonth = (): string => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

const kindLabel = (kind: bookcarsTypes.RecurringObligationKind): string => {
  switch (kind) {
    case bookcarsTypes.RecurringObligationKind.Loan: return strings.KIND_LOAN
    case bookcarsTypes.RecurringObligationKind.Insurance: return strings.KIND_INSURANCE
    case bookcarsTypes.RecurringObligationKind.Vignette: return strings.KIND_VIGNETTE
    case bookcarsTypes.RecurringObligationKind.Visite: return strings.KIND_VISITE
    case bookcarsTypes.RecurringObligationKind.Tax: return strings.KIND_TAX
    default: return strings.KIND_OTHER
  }
}

// System type label for the one owner list. The category's stored
// name wins once the owner renames a default. Full maintenance
// labels (26 Dec audit): Manage types from this door lists every
// system type, and rent/salaries/accounting obligations must not
// read "Other" just because their kind mirror is other.
const systemTypeLabel = (key: bookcarsTypes.MaintenanceExpenseType): string => {
  switch (key) {
    case bookcarsTypes.MaintenanceExpenseType.Maintenance: return maintenanceStrings.MAINTENANCE
    case bookcarsTypes.MaintenanceExpenseType.Repair: return maintenanceStrings.REPAIR
    case bookcarsTypes.MaintenanceExpenseType.Cleaning: return maintenanceStrings.CLEANING
    case bookcarsTypes.MaintenanceExpenseType.Fuel: return maintenanceStrings.FUEL
    case bookcarsTypes.MaintenanceExpenseType.Insurance: return strings.KIND_INSURANCE
    case bookcarsTypes.MaintenanceExpenseType.Oil: return maintenanceStrings.OIL
    case bookcarsTypes.MaintenanceExpenseType.Tyres: return maintenanceStrings.TYRES
    case bookcarsTypes.MaintenanceExpenseType.Battery: return maintenanceStrings.BATTERY
    case bookcarsTypes.MaintenanceExpenseType.Vignette: return strings.KIND_VIGNETTE
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique: return strings.KIND_VISITE
    case bookcarsTypes.MaintenanceExpenseType.AdBlue: return maintenanceStrings.ADBLUE
    case bookcarsTypes.MaintenanceExpenseType.Fines: return maintenanceStrings.FINES
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return strings.KIND_LOAN
    case bookcarsTypes.MaintenanceExpenseType.Rent: return strings.KIND_RENT
    case bookcarsTypes.MaintenanceExpenseType.Salaries: return strings.KIND_SALARIES
    case bookcarsTypes.MaintenanceExpenseType.Agents: return strings.KIND_AGENTS
    case bookcarsTypes.MaintenanceExpenseType.Gps: return maintenanceStrings.GPS
    case bookcarsTypes.MaintenanceExpenseType.Accounting: return strings.KIND_ACCOUNTING
    case bookcarsTypes.MaintenanceExpenseType.BankFees: return strings.KIND_BANK_FEES
    case bookcarsTypes.MaintenanceExpenseType.Bodywork: return maintenanceStrings.BODYWORK
    case bookcarsTypes.MaintenanceExpenseType.Glass: return maintenanceStrings.GLASS
    case bookcarsTypes.MaintenanceExpenseType.Electrical: return maintenanceStrings.ELECTRICAL
    case bookcarsTypes.MaintenanceExpenseType.AirConditioning: return maintenanceStrings.AIR_CONDITIONING
    case bookcarsTypes.MaintenanceExpenseType.Exhaust: return maintenanceStrings.EXHAUST
    default: return strings.KIND_OTHER
  }
}

// Usual payment types, in the order the owner meets them. Work
// types (oil, tyres...) are not offered here - this door is money
// out, no garage job. Custom types (GPS) come first in the picker.
const PAPER_SYSTEM_KEYS = [
  bookcarsTypes.MaintenanceExpenseType.Insurance,
  bookcarsTypes.MaintenanceExpenseType.Vignette,
  bookcarsTypes.MaintenanceExpenseType.VisiteTechnique,
  bookcarsTypes.MaintenanceExpenseType.Rent,
  bookcarsTypes.MaintenanceExpenseType.Salaries,
  bookcarsTypes.MaintenanceExpenseType.Accounting,
  bookcarsTypes.MaintenanceExpenseType.BankFees,
  bookcarsTypes.MaintenanceExpenseType.Agents,
]

/** Due/obligation label: the owner's type name (GPS), not Other. */
const typeLabelOf = (input: {
  kind: bookcarsTypes.RecurringObligationKind
  categoryName?: string
  categorySystemKey?: bookcarsTypes.MaintenanceExpenseType
}): string => (
  input.categoryName && input.categoryName !== input.categorySystemKey
    ? input.categoryName
    : input.categorySystemKey
      ? systemTypeLabel(input.categorySystemKey)
      : kindLabel(input.kind)
)

const frequencyMonthsOf = (frequency: bookcarsTypes.RecurringFrequency, customMonths?: number): number | null => {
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

const frequencyLabel = (frequency: bookcarsTypes.RecurringFrequency, customMonths?: number): string => {
  switch (frequency) {
    // Fixed one-off due row: never read as Monthly.
    case bookcarsTypes.RecurringFrequency.Once: return simpleStrings.KIND_FIXED
    case bookcarsTypes.RecurringFrequency.Quarterly: return strings.FREQ_QUARTERLY
    case bookcarsTypes.RecurringFrequency.Semiannual: return strings.FREQ_SEMIANNUAL
    case bookcarsTypes.RecurringFrequency.Annual: return strings.FREQ_ANNUAL
    case bookcarsTypes.RecurringFrequency.Custom:
      return customMonths
        ? strings.FREQ_EVERY_MONTHS.replace('{count}', String(customMonths))
        : strings.FREQ_CUSTOM
    default: return strings.FREQ_MONTHLY
  }
}

/** Next due preview, same clamp rule as the backend: anchored day,
 * month-end clamps (31 Jan + 1 month = 28 Feb, + 12 = 31 Jan). */
const nextDuePreview = (firstDueDate: string, frequency: bookcarsTypes.RecurringFrequency | '', customMonths: string): Date | null => {
  if (!firstDueDate || !frequency) {
return null
}
  const step = frequencyMonthsOf(frequency, Number(customMonths))
  if (!step) {
return null
}
  const anchor = new Date(`${firstDueDate}T12:00:00`)
  if (Number.isNaN(anchor.getTime())) {
return null
}
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  d.setMonth(d.getMonth() + step)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(anchor.getDate(), lastDay))
  return d
}

// Papers are usually yearly - suggested, never forced: prefill only
// when the operator has not chosen a frequency yet.
const YEARLY_SUGGESTED_KINDS = [
  bookcarsTypes.RecurringObligationKind.Insurance,
  bookcarsTypes.RecurringObligationKind.Vignette,
  bookcarsTypes.RecurringObligationKind.Visite,
]

const superLabel = (value?: bookcarsTypes.CarExpenseSuperCategory): string => {
  switch (value) {
    case bookcarsTypes.CarExpenseSuperCategory.Paper: return strings.SUPER_PAPER
    case bookcarsTypes.CarExpenseSuperCategory.Credit: return strings.SUPER_CREDIT
    default: return strings.SUPER_OTHERS
  }
}

const isPaperItem = (item: bookcarsTypes.RecurringDueItem): boolean => (
  item.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper
)

// Only the three car papers and the GPS auto row carry a car date
// to renew at pay (GPS is Others/alert-only, but a paid GPS must
// stop showing expired). Tax / owner Paper types are Paper for
// grouping and chips, but the backend refuses a new expiry for
// them. GPS identity is the autoSource, never the title.
const isCarPaperItem = (item: bookcarsTypes.RecurringDueItem): boolean => (
  item.kind === bookcarsTypes.RecurringObligationKind.Insurance
  || item.kind === bookcarsTypes.RecurringObligationKind.Vignette
  || item.kind === bookcarsTypes.RecurringObligationKind.Visite
  || item.autoSource === 'car:gps'
)

// Any Paper-super row may carry a new expiry at pay (backend
// accepts it for agency/custom papers too; agency paper is
// reminder-only and its expiry/file update at full pay).
const isPaperPayItem = (item: bookcarsTypes.RecurringDueItem): boolean => (
  isCarPaperItem(item)
  || item.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper
)

const suggestedNewExpiry = (item: bookcarsTypes.RecurringDueItem): string => {
  const due = new Date(item.dueDate)
  if (Number.isNaN(due.getTime())) {
return ''
}
  if (item.kind === bookcarsTypes.RecurringObligationKind.Vignette) {
    return `${due.getFullYear() + 1}-12-31`
  }
  if (isCarPaperItem(item)) {
    const next = new Date(due)
    next.setFullYear(next.getFullYear() + 1)
    return next.toISOString().slice(0, 10)
  }
  // Agency/custom paper: prefill the next cycle date (due +
  // rhythm) - the backend cycle follows the anchor rhythm, so a
  // far-off typed expiry would not re-anchor it.
  const step = simpleFrequencyMonthsOf(item.frequency, item.frequencyMonths) || 12
  return addMonthsClamped(due, step).toISOString().slice(0, 10)
}

/** Credit truth line: balance when the end is known, an honest
 * "end not set" when it is not (legacy open-ended loans). */
const creditLine = (input: {
  creditBalance?: number | null
  paymentsRemaining?: number | null
}): string => (typeof input.creditBalance === 'number'
  ? `${simpleStrings.CREDIT_BALANCE.replace('{amount}', formatAmount(input.creditBalance))}${
    typeof input.paymentsRemaining === 'number'
      ? ` · ${simpleStrings.PAYMENTS_LEFT.replace('{count}', String(input.paymentsRemaining))}`
      : ''}`
  : simpleStrings.CREDIT_END_NOT_SET)

const statusLabel = (status: bookcarsTypes.RecurringDueItem['status']): string => {
  switch (status) {
    case 'overdue': return strings.STATUS_OVERDUE
    case 'due': return strings.STATUS_DUE
    case 'partial': return strings.STATUS_PARTIAL
    case 'paid': return strings.STATUS_PAID
    default: return strings.STATUS_UPCOMING
  }
}

const RecurringObligations = ({ cars, suppliers, canManage, onPaid, defaultMethod, canSeeCredit = true }: Props) => {
  const [month, setMonth] = useState(currentMonth())
  const [items, setItems] = useState<bookcarsTypes.RecurringDueItem[]>([])
  const [comingLater, setComingLater] = useState<bookcarsTypes.RecurringDueItem[]>([])
  const [obligations, setObligations] = useState<bookcarsTypes.RecurringObligation[]>([])
  const [cashflow, setCashflow] = useState<bookcarsTypes.CashFlowSummary | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [notice, setNotice] = useState<{ severity: 'success' | 'warning' | 'error', text: string } | null>(null)
  const [payTarget, setPayTarget] = useState<bookcarsTypes.RecurringDueItem | null>(null)
  const [payAmount, setPayAmount] = useState('')
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10))
  const [payMethod, setPayMethod] = useState<bookcarsTypes.RentalPaymentMethod>(bookcarsTypes.RentalPaymentMethod.Cash)
  const [payReference, setPayReference] = useState('')
  const [payNewExpiry, setPayNewExpiry] = useState('')
  const [payDocument, setPayDocument] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const savingRef = useRef(false)
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])
  // 27 Dec 2026 - creation goes through the one wizard door.
  const [wizardInitial, setWizardInitial] = useState<AddExpenseInitial | null>(null)
  // Lender search (28 Dec): car / plate / lender(vendor) / title.
  const [search, setSearch] = useState('')
  // Loan schedule import preview (parse-only, saves nothing).
  const [loanOpen, setLoanOpen] = useState(false)
  const [loanText, setLoanText] = useState('')
  const [loanPreview, setLoanPreview] = useState<RecurringObligationService.LoanSchedulePreview | null>(null)
  const [loanBusy, setLoanBusy] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [dueResult, obligationRows, cashflowResult, categoryRows] = await Promise.all([
        RecurringObligationService.due(month),
        RecurringObligationService.list(),
        RecurringObligationService.cashflow(month),
        // The one owner type list; a role without expense read just
        // gets no picker entries (the due list still works).
        MaintenanceCategoryService.list().catch(() => []),
      ])
      setCategories(categoryRows || [])
      setItems(dueResult.items || [])
      // A setup already waiting in To pay must not also show its
      // following occurrence in Coming later (rent twice). Once
      // this period is paid, the next one appears there.
      // Paid in-month rows do not hide the next cycle: after
      // paying the patente, its renewal shows in Coming later.
      const waitingKeys = new Set(
        (dueResult.items || [])
          .filter((item) => item.remainingAmount > 0.005)
          .map((item) => item.key),
      )
      setComingLater((dueResult.comingLater || []).filter((item) => !waitingKeys.has(item.key)))
      setObligations((obligationRows || []).filter((o) => o.active))
      setCashflow(cashflowResult)
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [month])

  useEffect(() => {
    void load()
  }, [load])

  const openPay = (item: bookcarsTypes.RecurringDueItem) => {
    setPayTarget(item)
    setPayAmount(String(item.remainingAmount || item.amount || ''))
    setPayDate(new Date().toISOString().slice(0, 10))
    setPayMethod(defaultMethod || bookcarsTypes.RentalPaymentMethod.Cash)
    setPayReference('')
    setPayNewExpiry(isPaperPayItem(item) ? suggestedNewExpiry(item) : '')
    setPayDocument(item.document || '')
  }

  const confirmPay = async () => {
    if (savingRef.current || !payTarget) {
      return
    }
    const amount = Number(payAmount)
    // E2E-A: strict money, a real date, and never above the
    // remaining amount for the period.
    const remaining = payTarget.remainingAmount ?? payTarget.amount
    if (!isMoneyValue(payAmount) || !payDate || (isCarPaperItem(payTarget) && !payNewExpiry)
      || (isPaperPayItem(payTarget) && payNewExpiry
        && new Date(`${payNewExpiry}T12:00:00`).getTime() <= new Date(payTarget.dueDate).getTime())) {
      setNotice({ severity: 'error', text: strings.SAVE_ERROR })
      return
    }
    // Credit is a fixed bank instalment: never above remaining.
    // Paper/Others amount is editable at pay (new premium becomes
    // the next recurrent amount server-side).
    if (payTarget.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
      && remaining !== undefined && remaining !== null && amount > remaining + 0.005) {
      setNotice({ severity: 'error', text: strings.REMAINING.replace('{amount}', formatAmount(remaining)) })
      return
    }
    // Pay asks money + method, and for a paper its NEW expiry
    // (prefilled). Full payment moves expiry/unblocks. The paper
    // FILE stays manual in car detail (separate chip).
    savingRef.current = true
    setSaving(true)
    try {
      if (payTarget.source === 'expense' && payTarget.expenseId) {
        // Unpaid Fixed one-off: pay the expense itself, never
        // record-payment (that door is for recurrent setups).
        await MaintenanceExpenseService.recordPayment(payTarget.expenseId, {
          date: new Date(`${payDate}T12:00:00`),
          amount,
          method: payMethod,
          reference: payReference.trim() || undefined,
          idempotencyKey: `exp-simple-pay:${payTarget.expenseId}:${payTarget.remainingAmount}:${amount}`,
        })
      } else {
        await RecurringObligationService.recordPayment({
          // Name the owning agency: a platform admin's due list spans
          // every agency, and the agency gate refuses a pay call that
          // names none ('Agency is required', 25 Dec vignette 400).
          supplier: payTarget.supplier,
          key: payTarget.key,
          period: payTarget.period,
          dueDate: payTarget.dueDate,
          amount,
          method: payMethod,
          date: new Date(`${payDate}T12:00:00`),
          reference: payReference.trim() || undefined,
          ...(isPaperPayItem(payTarget) && payNewExpiry
            ? { newExpiryDate: new Date(`${payNewExpiry}T12:00:00`) }
            : {}),
            ...(isPaperPayItem(payTarget) && !payTarget.car && payDocument.trim()
              ? { document: payDocument.trim() }
              : {}),
        })
      }
      setPayTarget(null)
      setNotice({ severity: 'success', text: strings.PAID_OK })
      await load()
      onPaid?.()
    } catch (error) {
      const status = (error as { response?: { status?: number, data?: unknown } })?.response?.status
      const detail = (error as { response?: { data?: unknown } })?.response?.data
      if (status === 409 && typeof detail === 'string' && detail.includes('RECURRING_PERIOD_ALREADY_PAID')) {
        // Already paid elsewhere: close and reload, nothing doubled.
        setPayTarget(null)
        setNotice({ severity: 'warning', text: strings.DUPLICATE })
        await load()
      } else {
        // Keep the dialog open with the typed amount/date (fullproc
        // C): e.g. cash with no open session - open the session or
        // switch method and confirm again, do not re-type.
        setNotice({ severity: 'error', text: helper.getErrorMessage(error, strings.SAVE_ERROR) })
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const cfRows: Array<[string, number]> = cashflow ? [
    [strings.CF_INCOME, cashflow.income],
    [strings.CF_LOAN, -cashflow.outs.loan],
    [strings.CF_INSURANCE, -cashflow.outs.insurance],
    [strings.CF_MAINTENANCE, -cashflow.outs.maintenance],
    [strings.CF_OTHER, -cashflow.outs.other],
    [strings.CF_TOTAL_OUT, -cashflow.outs.total],
    [strings.CF_NET, cashflow.net],
    // Accountant: credit rows are stripped server-side, so this
    // total is smaller - label it, never present it as complete.
    [`${strings.CF_DUE_UNPAID}${canSeeCredit ? '' : ` ${simpleStrings.TOTAL_EXCLUDES_CREDIT}`}`, cashflow.dueUnpaidTotal],
  ] : []

  const matchesSearch = (item: bookcarsTypes.RecurringDueItem): boolean => {
    const q = search.trim().toLowerCase()
    if (!q) return true
    const haystack = [item.vendor, item.title, item.identity, item.car?.name, item.car?.licensePlate, typeLabelOf(item)]
      .filter(Boolean).join(' ').toLowerCase()
    return haystack.includes(q)
  }
  const visibleItems = items.filter(matchesSearch)
  const visibleComingLater = comingLater.filter(matchesSearch)
  const runLoanPreview = async () => {
    setLoanBusy(true)
    try {
      setLoanPreview(await RecurringObligationService.loanImportPreview(loanText))
    } catch {
      setLoanPreview(null)
      setNotice({ severity: 'error', text: strings.SAVE_ERROR })
    } finally {
      setLoanBusy(false)
    }
  }

  return (
    <section className="agency-maintenance__panel" aria-label={strings.TITLE}>
      <div className="agency-maintenance__section-heading">
        <Typography component="h2">{strings.TITLE}</Typography>
      </div>
      <p className="agency-maintenance__door-help">{strings.DOOR_HELP}</p>
      {!canSeeCredit && <p className="agency-maintenance__door-help">{simpleStrings.CREDIT_HIDDEN_NOTE}</p>}
      <div className="agency-maintenance__recurring-body">
      {loadError && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void load()}>{strings.RETRY}</Button>}>{strings.LOAD_ERROR}</Alert>}
      {notice && !payTarget && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.text}</Alert>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField size="small" label={strings.SEARCH_LENDER} value={search} onChange={(e) => setSearch(e.target.value)} sx={{ minWidth: 260 }} />
        {canManage && canSeeCredit && (
          <Button variant="outlined" size="small" onClick={() => { setLoanOpen(true); setLoanPreview(null) }}>{strings.LOAN_IMPORT}</Button>
        )}
      </div>
      <Typography component="h3">{strings.DUE_TITLE}</Typography>
      {loading && <div className="agency-maintenance__skeletons" aria-busy="true" aria-live="polite" aria-label={strings.LOADING}><Skeleton height={64} /><Skeleton height={64} /></div>}
      {!loading && !loadError && items.length === 0 && <p className="agency-maintenance__hint">{strings.EMPTY}</p>}
      {!loading && !loadError && items.length > 0 && visibleItems.length === 0 && <p className="agency-maintenance__hint">{strings.SEARCH_NO_MATCH}</p>}
      {visibleItems.map((item) => (
        <Card key={`${item.key}|${item.period}`} className="agency-maintenance__recurring-card">
          <CardContent className="agency-maintenance__recurring-card-body">
            <div>
              <strong>{typeLabelOf(item)}{item.title && item.title !== typeLabelOf(item) ? ` — ${item.title}` : ''}</strong>
              {item.car?.licensePlate ? <> (<bdi dir="ltr">{item.car.licensePlate}</bdi>)</> : ''}
              <div>
                {strings.DUE_ON.replace('{date}', formatDate(item.dueDate))}
                {' · '}{frequencyLabel(item.frequency, item.frequencyMonths)}
                {item.identity ? ` · ${item.identity}` : item.vendor ? ` · ${item.vendor}` : ''}
              </div>
              {item.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
                && item.source !== 'expense' && (
                <div>{creditLine(item)}</div>
              )}
              <div className="car-paper-chips">
                <span className="car-paper-chip car-paper-chip--warn">{item.expenseKind === bookcarsTypes.ExpenseKind.Fixed ? simpleStrings.KIND_FIXED : superLabel(item.superCategory)}</span>
                {isPaperItem(item) && (
                  <>
                    <span className={`car-paper-chip ${item.status === 'paid' ? 'car-paper-chip--ok' : 'car-paper-chip--warn'}`}>
                      {item.status === 'paid' ? strings.STATUS_PAID : item.status === 'partial' ? strings.STATUS_PARTIAL : strings.PAPER_NOT_PAID}
                    </span>
                    <span className={`car-paper-chip ${item.paperFiled ? 'car-paper-chip--ok' : 'car-paper-chip--warn'}`}>
                      {item.paperFiled ? strings.PAPER_FILED : strings.PAPER_REPLACE}
                    </span>
                  </>
                )}
              </div>
              <div>
                <strong>{statusLabel(item.status)}</strong>
                {item.needsAmount
                  ? ` · ${strings.NEEDS_AMOUNT}`
                  : ` · ${formatAmount(item.amount)}${item.remainingAmount > 0 && item.remainingAmount !== item.amount ? ` · ${strings.REMAINING.replace('{amount}', formatAmount(item.remainingAmount))}` : ''}`}
                {item.source === 'financing' ? ` · ${strings.FROM_FINANCING}` : ''}
                {item.autoDebit ? ` · ${strings.AUTO_DEBIT}` : ''}
              </div>
            </div>
            {canManage && item.needsAmount && (
              <Button
                className="agency-maintenance__pay-action"
                variant="outlined"
                onClick={() => setWizardInitial({
                  scope: item.car?._id ? 'car' : 'agency',
                  carId: item.car?._id || '',
                  kind: 'paper',
                  categoryId: categories.find((row) => (
                    (item.kind === bookcarsTypes.RecurringObligationKind.Insurance
                      && row.systemKey === bookcarsTypes.MaintenanceExpenseType.Insurance)
                    || (item.kind === bookcarsTypes.RecurringObligationKind.Vignette
                      && row.systemKey === bookcarsTypes.MaintenanceExpenseType.Vignette)
                    || (item.kind === bookcarsTypes.RecurringObligationKind.Visite
                      && row.systemKey === bookcarsTypes.MaintenanceExpenseType.VisiteTechnique)
                  ))?._id || '',
                  firstDueDate: new Date(item.dueDate).toISOString().slice(0, 10),
                })}
              >
                {strings.ADD_PREMIUM}
              </Button>
            )}
            {canManage && !item.needsAmount && item.status !== 'paid' && (
              <Button variant="contained" className="agency-maintenance__pay-action" onClick={() => openPay(item)}>
                {strings.RECORD_PAYMENT} {typeLabelOf(item)}{item.car?.licensePlate ? <> · <bdi dir="ltr">{item.car.licensePlate}</bdi></> : ''}
              </Button>
            )}
          </CardContent>
        </Card>
      ))}

      {(
        // Coming later (27 Dec 2026): backend due read - every
        // active setup's next unpaid occurrence beyond +30 days
        // (incl. future Fixed one-offs and paper needs-amount
        // hints), so a save is visible immediately, however far.
        <Accordion className="agency-maintenance__door-collapse agency-maintenance__door-collapse--inner" disableGutters elevation={0}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
            <Typography component="h3">{simpleStrings.COMING_LATER} · {visibleComingLater.length}</Typography>
          </AccordionSummary>
          <AccordionDetails className="agency-maintenance__collapse-body">
            <p className="agency-maintenance__door-help">{simpleStrings.COMING_LATER_HELP}</p>
            {comingLater.length === 0 && obligations.length === 0 && (
              <p className="agency-maintenance__example-row">{simpleStrings.EXAMPLE_ROW}</p>
            )}
            {visibleComingLater.map((row) => (
              <div key={`${row.key}|${row.period}`} className="agency-maintenance__expense-row">
                <div>
                  <strong>{typeLabelOf(row)}{row.title && row.title !== typeLabelOf(row) ? ` — ${row.title}` : ''}</strong>
                  {row.car?.licensePlate ? <> · <bdi dir="ltr">{row.car.licensePlate}</bdi></> : ''}
                  <div>
                    {simpleStrings.NEXT_DUE.replace('{date}', formatDate(row.dueDate))}
                    {' · '}{frequencyLabel(row.frequency, row.frequencyMonths)}
                    {row.identity ? ` · ${row.identity}` : ''}
                    {row.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
                      && row.source !== 'expense' ? ` · ${creditLine(row)}` : ''}
                  </div>
                </div>
                <strong>{row.needsAmount ? strings.NEEDS_AMOUNT : formatAmount(row.amount)}</strong>
              </div>
            ))}
          </AccordionDetails>
        </Accordion>
      )}

      {(<Accordion className="agency-maintenance__door-collapse agency-maintenance__door-collapse--inner" disableGutters elevation={0}>
        <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
          <Typography component="h3">{strings.ALL_MONTHLY_CASHFLOW} · {obligations.length}</Typography>
        </AccordionSummary>
        <AccordionDetails className="agency-maintenance__collapse-body">
      {<div className="agency-maintenance__recurring-toolbar">
        <TextField
          size="small"
          type="month"
          label={strings.MONTH}
          slotProps={{ inputLabel: { shrink: true } }}
          value={month}
          onChange={(event) => setMonth(event.target.value || currentMonth())}
        />
      </div>}

      {cashflow && (
        <>
          <Typography component="h3">{strings.CF_TITLE}</Typography>
          <div className="agency-maintenance__cashflow-grid">
            {cfRows.map(([label, value]) => (
              <Card key={label}><CardContent><small>{label}</small><div><strong>{formatAmount(value, cashflow.currency)}</strong></div></CardContent></Card>
            ))}
          </div>
          <p>{strings.CF_DEPOSIT_NOTE.replace('{amount}', formatAmount(cashflow.depositsExcluded, cashflow.currency))}</p>
          {cashflow.untrackedOuts > 0 && (
            <p>{strings.CF_UNTRACKED_NOTE.replace('{amount}', formatAmount(cashflow.untrackedOuts, cashflow.currency))}</p>
          )}
        </>
      )}

        </AccordionDetails>
      </Accordion>)}
      </div>
      <Dialog open={loanOpen} onClose={() => setLoanOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.LOAN_IMPORT}</DialogTitle>
        <DialogContent className="agency-maintenance__form">
          <p className="agency-maintenance__hint">{strings.LOAN_IMPORT_HELP}</p>
          <TextField label={strings.LOAN_IMPORT} placeholder={strings.LOAN_IMPORT_PLACEHOLDER} value={loanText} onChange={(e) => setLoanText(e.target.value)} multiline minRows={6} fullWidth slotProps={{ htmlInput: { dir: 'ltr' } }} />
          {loanPreview && (
            <div>
              <Typography sx={{ mt: 1 }}>
                {strings.LOAN_IMPORT_TOTAL.replace('{count}', String(loanPreview.rows.length)).replace('{total}', formatAmount(loanPreview.totalInstalments)).replace('{from}', loanPreview.firstDueDate || '—').replace('{to}', loanPreview.lastDueDate || '—')}
              </Typography>
              {loanPreview.warnings.map((warning) => <Alert key={warning} severity="warning" sx={{ mt: 1 }}>{warning}</Alert>)}
              {loanPreview.rows.slice(0, 24).map((row) => (
                <Typography key={`${row.dueDate}-${row.instalment}`} variant="body2">
                  <bdi dir="ltr">{row.dueDate}</bdi> · {formatAmount(row.instalment)}
                  {row.principal !== undefined ? ` · ${formatAmount(row.principal)}` : ''}
                  {row.interest !== undefined ? ` · ${formatAmount(row.interest)}` : ''}
                  {row.balanceAfter !== undefined ? ` · ${formatAmount(row.balanceAfter)}` : ''}
                </Typography>
              ))}
              <Alert severity="info" sx={{ mt: 1 }}>{strings.LOAN_IMPORT_NOT_SAVED}</Alert>
            </div>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setLoanOpen(false)}>{strings.CLOSE}</Button>
          <Button variant="contained" disabled={loanBusy || !loanText.trim()} onClick={() => void runLoanPreview()}>{strings.LOAN_IMPORT_RUN}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={!!payTarget} onClose={() => !saving && setPayTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>{payTarget ? strings.PAY_TITLE.replace('{title}', payTarget.title) : ''}</DialogTitle>
        <DialogContent className="agency-maintenance__form">
          {notice && notice.severity === 'error' && <Alert severity="error" onClose={() => setNotice(null)}>{notice.text}</Alert>}
          {payTarget && payTarget.remainingAmount > 0 && (
            <p className="agency-maintenance__hint">{strings.REMAINING.replace('{amount}', formatAmount(payTarget.remainingAmount))} · {typeLabelOf(payTarget)}{payTarget.car?.licensePlate ? <> · <bdi dir="ltr">{payTarget.car.licensePlate}</bdi></> : ''}</p>
          )}
          <TextField label={strings.AMOUNT} type="number" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }} />
          {payTarget && isPaperPayItem(payTarget) && (
            <>
              <TextField
                required={isCarPaperItem(payTarget)}
                label={strings.NEW_EXPIRY}
                type="date"
                value={payNewExpiry}
                onChange={(e) => setPayNewExpiry(e.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
              />
              <p className="agency-maintenance__hint">
                {payTarget.car ? strings.NEW_EXPIRY_HELP : simpleStrings.AGENCY_PAPER_REMINDER}
              </p>
              {!payTarget.car && (
                <TextField
                  label={simpleStrings.PAPER_DOCUMENT}
                  value={payDocument}
                  onChange={(e) => setPayDocument(e.target.value)}
                  helperText={simpleStrings.PAPER_DOCUMENT_HELP}
                  slotProps={{ htmlInput: { maxLength: 255 } }}
                />
              )}
            </>
          )}
          <TextField label={strings.DATE} type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
          <TextField select label={strings.METHOD} value={payMethod} onChange={(e) => setPayMethod(e.target.value as bookcarsTypes.RentalPaymentMethod)}>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.Cash}>{strings.METHOD_CASH}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.BankTransfer}>{strings.METHOD_BANK}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.Card}>{strings.METHOD_CARD}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentMethod.Other}>{strings.METHOD_OTHER}</MenuItem>
          </TextField>
          <TextField label={strings.REFERENCE} value={payReference} onChange={(e) => setPayReference(e.target.value)} />
        </DialogContent>
        <DialogActions className="agency-maintenance__dialog-actions">
          <Button onClick={() => setPayTarget(null)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={saving || !(Number(payAmount) > 0)} onClick={() => void confirmPay()}>{strings.CONFIRM_PAY}</Button>
        </DialogActions>
      </Dialog>

      <AddExpenseWizard
        open={!!wizardInitial}
        onClose={() => setWizardInitial(null)}
        cars={cars}
        suppliers={suppliers}
        initial={wizardInitial || undefined}
        canSeeCredit={canSeeCredit}
        onSaved={() => {
          setNotice({ severity: 'success', text: simpleStrings.SAVED })
          void load()
          onPaid?.()
        }}
      />
    </section>
  )
}

/**
 * Cash Journal strip (27 Dec 2026): read-only banner, ONE pay door.
 * The journal shows how many expenses wait and links to To pay;
 * paying (method chosen at pay) happens only there. The count is
 * the backend To-pay list: unpaid recurrent + unpaid Fixed
 * one-offs (source 'expense'); paid rows and needs-amount hints
 * (no amount to pay yet) do not count.
 */
export const DueCountBanner = () => {
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    RecurringObligationService.due(currentMonth())
      .then((result) => {
        if (!cancelled) {
          setCount((result.items || []).filter((item) => item.status !== 'paid' && !item.needsAmount).length)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCount(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])
  if (count === null) {
    return null
  }
  return (
    <div className="agency-maintenance__due-banner">
      <strong>{simpleStrings.TO_PAY_BANNER.replace('{count}', String(count))}</strong>
      <Button component={Link} to="/maintenance?tab=to-pay" variant="outlined">
        {simpleStrings.OPEN_TO_PAY}
      </Button>
    </div>
  )
}

export default RecurringObligations
