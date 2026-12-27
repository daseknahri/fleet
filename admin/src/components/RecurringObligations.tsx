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
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import {
  AddMaintenanceTypeDialog,
  MaintenanceTypeSelect,
  ManageMaintenanceTypesDialog,
} from '@/components/MaintenanceTypeSelect'
import {
  categoryDisplayLabel,
} from '@/utils/maintenanceTypes'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import { formatAmount, formatDate } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'
import { strings } from '@/lang/recurring-obligations'
import { strings as maintenanceStrings } from '@/lang/maintenance'
import { strings as simpleStrings } from '@/lang/expense-simple'
import AddExpenseWizard, { AddExpenseInitial } from '@/components/AddExpenseWizard'
import { RECURRING_FREQUENCIES, addMonthsClamped, frequencyMonthsOf as simpleFrequencyMonthsOf } from '@/utils/expenseSimple'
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
  // 25 Dec 2026 (simplify) - compact = due list + Record payment
  // only (Cash Journal: car papers / recurring payments where the
  // money is counted). Full panel keeps obligations + cash flow.
  compact?: boolean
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

const kindForCategory = (
  category: bookcarsTypes.MaintenanceCategory,
): bookcarsTypes.RecurringObligationKind => {
  switch (category.systemKey) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance:
      return bookcarsTypes.RecurringObligationKind.Insurance
    case bookcarsTypes.MaintenanceExpenseType.Vignette:
      return bookcarsTypes.RecurringObligationKind.Vignette
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique:
      return bookcarsTypes.RecurringObligationKind.Visite
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment:
      return bookcarsTypes.RecurringObligationKind.Loan
    default:
      return bookcarsTypes.RecurringObligationKind.Other
  }
}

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

interface ObligationForm {
  id?: string
  supplier: string
  // '' = not chosen yet: no hurried Insurance + Monthly + today
  // default creating a wrong due (track B).
  kind: bookcarsTypes.RecurringObligationKind | ''
  // Owner type id from the one list ('' = tax / legacy other).
  category: string
  car: string
  title: string
  amount: string
  frequency: bookcarsTypes.RecurringFrequency | ''
  frequencyMonths: string
  firstDueDate: string
  vendor: string
}
const emptyForm = (): ObligationForm => ({
  supplier: '',
  kind: '',
  category: '',
  car: '',
  title: '',
  amount: '',
  frequency: '',
  frequencyMonths: '',
  firstDueDate: '',
  vendor: '',
})
const CAR_KINDS = [
  bookcarsTypes.RecurringObligationKind.Insurance,
  bookcarsTypes.RecurringObligationKind.Vignette,
  bookcarsTypes.RecurringObligationKind.Visite,
]


const RecurringObligations = ({ cars, suppliers, canManage, compact, onPaid, defaultMethod, canSeeCredit = true }: Props) => {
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
  const titleTouchedRef = useRef(false)
  const [stopTarget, setStopTarget] = useState<bookcarsTypes.RecurringObligation | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<ObligationForm>(emptyForm())
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])
  const [addTypeOpen, setAddTypeOpen] = useState(false)
  // 27 Dec 2026 - creation goes through the one wizard door.
  const [wizardInitial, setWizardInitial] = useState<AddExpenseInitial | null>(null)
  const [manageTypesOpen, setManageTypesOpen] = useState(false)
  // Owner/Manager add/rename/archive types; staff only pick.
  const agencyPermissions = useAgencyPermissions()
  const canManageTypes = !!agencyPermissions?.loaded
    && agencyPermissions.can(AgencyPermission.ManageExpenseCategories)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [dueResult, obligationRows, cashflowResult, categoryRows] = await Promise.all([
        RecurringObligationService.due(month),
        compact ? Promise.resolve([]) : RecurringObligationService.list(),
        compact ? Promise.resolve(null) : RecurringObligationService.cashflow(month),
        // The one owner type list; a role without expense read just
        // gets no picker entries (the due list still works).
        MaintenanceCategoryService.list().catch(() => []),
      ])
      setCategories(categoryRows || [])
      setItems(dueResult.items || [])
      // A setup already waiting in To pay must not also show its
      // following occurrence in Coming later (rent twice). Once
      // this period is paid, the next one appears there.
      const waitingKeys = new Set((dueResult.items || []).map((item) => item.key))
      setComingLater((dueResult.comingLater || []).filter((item) => !waitingKeys.has(item.key)))
      setObligations((obligationRows || []).filter((o) => o.active))
      setCashflow(cashflowResult)
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [month, compact])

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
  const openEdit = (obligation: bookcarsTypes.RecurringObligation) => {
    titleTouchedRef.current = true
    setForm({
      id: obligation._id,
      supplier: typeof obligation.supplier === 'string' ? obligation.supplier : obligation.supplier?._id || '',
      kind: obligation.kind,
      category: !obligation.category
        ? ''
        : typeof obligation.category === 'string'
          ? obligation.category
          : obligation.category._id || '',
      car: typeof obligation.car === 'string' ? obligation.car : obligation.car?._id || '',
      title: obligation.title,
      amount: String(obligation.amount),
      frequency: obligation.frequency,
      frequencyMonths: obligation.frequencyMonths ? String(obligation.frequencyMonths) : '',
      firstDueDate: new Date(obligation.firstDueDate).toISOString().slice(0, 10),
      vendor: obligation.vendor || '',
    })
    setFormOpen(true)
  }

  const saveForm = async () => {
    if (savingRef.current) {
return
}
    const amount = Number(form.amount)
    const customMonths = form.frequency === bookcarsTypes.RecurringFrequency.Custom
      ? frequencyMonthsOf(form.frequency, Number(form.frequencyMonths))
      : null
    const missing = !form.kind ? strings.FIELD_KIND
      : form.kind && CAR_KINDS.includes(form.kind) && !form.car ? strings.FIELD_CAR
        : form.kind === bookcarsTypes.RecurringObligationKind.Other && !form.title.trim() ? strings.FIELD_TITLE
          : !isMoneyValue(form.amount) ? strings.FIELD_AMOUNT
            : !form.frequency ? strings.FIELD_FREQUENCY
              : form.frequency === bookcarsTypes.RecurringFrequency.Custom && !customMonths ? strings.FIELD_FREQUENCY_MONTHS
                : !form.firstDueDate ? strings.FIELD_FIRST_DUE : ''
    if (missing || !form.kind || !form.frequency) {
      setNotice({ severity: 'error', text: `${strings.REQUIRED_FIELD}${missing}` })
      return
    }
    const car = cars.find((row) => row._id === form.car)
    const carSupplier = typeof car?.supplier === 'string' ? car.supplier : car?.supplier?._id
    const payload: bookcarsTypes.UpsertRecurringObligationPayload = {
      supplier: carSupplier || form.supplier || (suppliers?.length === 1 ? suppliers[0]._id : undefined),
      kind: form.kind,
      category: form.category || null,
      car: form.car || null,
      title: form.title.trim() || `${kindLabel(form.kind)}${car ? ` ${car.name}` : ''}`,
      amount,
      frequency: form.frequency,
      frequencyMonths: customMonths || undefined,
      firstDueDate: new Date(`${form.firstDueDate}T12:00:00`),
      vendor: form.vendor.trim() || undefined,
      active: true,
    }
    savingRef.current = true
    setSaving(true)
    try {
      if (form.id) {
        await RecurringObligationService.update(form.id, payload)
      } else {
        await RecurringObligationService.create(payload)
      }
      setFormOpen(false)
      await load()
    } catch (error) {
      const detail = (error as { response?: { data?: unknown } })?.response?.data
      setNotice({
        severity: 'error',
        text: typeof detail === 'string' && detail.includes('RECURRING_DUPLICATE_KIND')
          ? strings.DUPLICATE_KIND
          : helper.getErrorMessage(error, strings.SAVE_ERROR),
      })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const deactivate = async () => {
    if (savingRef.current || !stopTarget?._id) {
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      await RecurringObligationService.deactivate(stopTarget._id)
      setStopTarget(null)
      await load()
    } catch (error) {
      setNotice({ severity: 'error', text: helper.getErrorMessage(error, strings.SAVE_ERROR) })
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

  return (
    <section className="agency-maintenance__panel" aria-label={strings.TITLE}>
      <div className="agency-maintenance__section-heading">
        <Typography component="h2">{strings.TITLE}</Typography>
        {canManage && (
          <Button
            className="agency-maintenance__recurring-action"
            variant="contained"
            startIcon={<AddRoundedIcon />}
            onClick={() => setWizardInitial({ scope: 'agency' })}
          >
            {strings.ADD}
          </Button>
        )}
      </div>
      <p className="agency-maintenance__door-help">{strings.DOOR_HELP}</p>
      {!canSeeCredit && <p className="agency-maintenance__door-help">{simpleStrings.CREDIT_HIDDEN_NOTE}</p>}
      <div className="agency-maintenance__recurring-body">
      {loadError && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void load()}>{strings.RETRY}</Button>}>{strings.LOAD_ERROR}</Alert>}
      {notice && !payTarget && !formOpen && !stopTarget && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.text}</Alert>}
      <Typography component="h3">{strings.DUE_TITLE}</Typography>
      {loading && <div className="agency-maintenance__skeletons" aria-busy="true" aria-live="polite" aria-label={strings.LOADING}><Skeleton height={64} /><Skeleton height={64} /></div>}
      {!loading && !loadError && (compact ? items.filter((item) => item.status !== 'paid' || item.needsAmount) : items).length === 0 && <p className="agency-maintenance__hint">{strings.EMPTY}</p>}
      {(compact ? items.filter((item) => item.status !== 'paid' || item.needsAmount) : items).map((item) => (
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

      {!compact && (
        // Coming later (27 Dec 2026): backend due read - every
        // active setup's next unpaid occurrence beyond +30 days
        // (incl. future Fixed one-offs and paper needs-amount
        // hints), so a save is visible immediately, however far.
        <Accordion className="agency-maintenance__door-collapse agency-maintenance__door-collapse--inner" disableGutters elevation={0}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
            <Typography component="h3">{simpleStrings.COMING_LATER} · {comingLater.length}</Typography>
          </AccordionSummary>
          <AccordionDetails className="agency-maintenance__collapse-body">
            <p className="agency-maintenance__door-help">{simpleStrings.COMING_LATER_HELP}</p>
            {comingLater.length === 0 && obligations.length === 0 && (
              <p className="agency-maintenance__example-row">{simpleStrings.EXAMPLE_ROW}</p>
            )}
            {comingLater.map((row) => (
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

      {!compact && (<Accordion className="agency-maintenance__door-collapse agency-maintenance__door-collapse--inner" disableGutters elevation={0}>
        <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
          <Typography component="h3">{strings.ALL_MONTHLY_CASHFLOW} · {obligations.length}</Typography>
        </AccordionSummary>
        <AccordionDetails className="agency-maintenance__collapse-body">
      {!compact && <div className="agency-maintenance__recurring-toolbar">
        <TextField
          size="small"
          type="month"
          label={strings.MONTH}
          slotProps={{ inputLabel: { shrink: true } }}
          value={month}
          onChange={(event) => setMonth(event.target.value || currentMonth())}
        />
      </div>}

      {obligations.length > 0 && (
        <>
          <Typography component="h3">{strings.OBLIGATIONS}</Typography>
          {obligations.map((obligation) => (
            <Card key={obligation._id} className="agency-maintenance__recurring-card">
              <CardContent className="agency-maintenance__recurring-card-body">
                <div>
                  <strong>{obligation.title}</strong>
                  <div>
                    {typeLabelOf({
                      kind: obligation.kind,
                      categoryName: typeof obligation.category === 'object'
                        ? obligation.category?.name
                        : undefined,
                      categorySystemKey: typeof obligation.category === 'object'
                        ? obligation.category?.systemKey
                        : undefined,
                    })}
                    {' · '}{superLabel(obligation.superCategory)}
                    {' · '}{formatAmount(obligation.amount)}
                    {' · '}{frequencyLabel(obligation.frequency, obligation.frequencyMonths)}
                    {obligation.identity ? ` · ${obligation.identity}` : obligation.vendor ? ` · ${obligation.vendor}` : ''}
                    {obligation.nextDueDate ? <> {' · '}{simpleStrings.NEXT_DUE.replace('{date}', formatDate(obligation.nextDueDate))}</> : ''}
                    {obligation.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit
                      ? ` · ${creditLine(obligation)}` : ''}
                  </div>
                </div>
                {canManage && (
                  <span>
                    <Button className="agency-maintenance__recurring-action" onClick={() => openEdit(obligation)}>{strings.EDIT}</Button>
                    <Button className="agency-maintenance__recurring-action" color="error" onClick={() => setStopTarget(obligation)}>{strings.DEACTIVATE}</Button>
                  </span>
                )}
              </CardContent>
            </Card>
          ))}
        </>
      )}

      {!compact && cashflow && (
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

      <Dialog open={formOpen} onClose={() => !saving && setFormOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{form.id ? strings.FORM_TITLE_EDIT : strings.FORM_TITLE_NEW}</DialogTitle>
        <DialogContent className="agency-maintenance__form">
          {notice && notice.severity === 'error' && <Alert severity="error" onClose={() => setNotice(null)}>{notice.text}</Alert>}
          <MaintenanceTypeSelect
            categories={categories}
            value={form.category
              ? `cat:${form.category}`
              : form.kind
                ? `kind:${form.kind}`
                : ''}
            onSelect={(value) => {
              const car = cars.find((row) => row._id === form.car)
              if (value.startsWith('cat:')) {
                const category = categories.find((row) => row._id === value.slice(4))
                if (!category) {
return
}
                const kind = kindForCategory(category)
                const label = categoryDisplayLabel(category, systemTypeLabel)
                setForm({
                  ...form,
                  category: category._id || '',
                  kind,
                  frequency: !form.frequency && YEARLY_SUGGESTED_KINDS.includes(kind)
                    ? bookcarsTypes.RecurringFrequency.Annual
                    : form.frequency,
                  title: titleTouchedRef.current ? form.title : `${label}${car ? ` ${car.name}` : ''}`,
                })
                return
              }
              const kind = value.slice(5) as bookcarsTypes.RecurringObligationKind
              setForm({
                ...form,
                category: '',
                kind,
                frequency: !form.frequency && YEARLY_SUGGESTED_KINDS.includes(kind)
                  ? bookcarsTypes.RecurringFrequency.Annual
                  : form.frequency,
                title: titleTouchedRef.current ? form.title : `${kindLabel(kind)}${car ? ` ${car.name}` : ''}`,
              })
            }}
            usualSystemKeys={form.id && form.kind === bookcarsTypes.RecurringObligationKind.Loan
              ? [...PAPER_SYSTEM_KEYS, bookcarsTypes.MaintenanceExpenseType.LoanPayment]
              : PAPER_SYSTEM_KEYS}
            specials={[
              { value: 'kind:tax', label: strings.KIND_TAX },
              ...(form.id && form.kind === bookcarsTypes.RecurringObligationKind.Other && !form.category
                ? [{ value: 'kind:other', label: strings.KIND_OTHER }]
                : []),
            ]}
            systemLabel={systemTypeLabel}
            label={strings.FIELD_KIND}
            helperText={strings.PAYMENT_TYPE_HELP}
            required
            canManageTypes={canManageTypes}
            onAddType={() => setAddTypeOpen(true)}
            onManageTypes={() => setManageTypesOpen(true)}
          />
          <TextField
            required={form.kind === bookcarsTypes.RecurringObligationKind.Other}
            label={strings.FIELD_TITLE}
            placeholder={strings.FIELD_TITLE_PLACEHOLDER}
            value={form.title}
            onChange={(e) => {
 titleTouchedRef.current = true; setForm({ ...form, title: e.target.value })
}}
          />
          <TextField select required={!!form.kind && CAR_KINDS.includes(form.kind)} label={strings.FIELD_CAR} value={form.car} onChange={(e) => {
            const carId = e.target.value
            const car = cars.find((row) => row._id === carId)
            setForm({
              ...form,
              car: carId,
              title: titleTouchedRef.current || !form.kind
                ? form.title
                : `${form.category
                  ? categoryDisplayLabel(
                    categories.find((row) => row._id === form.category)
                      || { name: kindLabel(form.kind), active: true, supplier: '' },
                    systemTypeLabel,
                  )
                  : kindLabel(form.kind)}${car ? ` ${car.name}` : ''}`,
            })
          }}>
            <MenuItem value="">{strings.NO_CAR}</MenuItem>
            {cars.map((car) => (
              <MenuItem key={car._id} value={car._id}>{car.name}{car.licensePlate ? ` (${car.licensePlate})` : ''}</MenuItem>
            ))}
          </TextField>
          {!!suppliers?.length && !form.car && (
            <TextField select required label={strings.FIELD_AGENCY} value={form.supplier || (suppliers.length === 1 ? suppliers[0]._id : '')} onChange={(e) => setForm({ ...form, supplier: e.target.value })}>
              <MenuItem value="" disabled>{strings.CHOOSE}</MenuItem>
              {suppliers.map((supplier) => (
                <MenuItem key={supplier._id} value={supplier._id}>{supplier.fullName || supplier.email}</MenuItem>
              ))}
            </TextField>
          )}
          <TextField required label={strings.FIELD_AMOUNT} type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }} />
          <TextField select required label={strings.FIELD_FREQUENCY} value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as bookcarsTypes.RecurringFrequency })}>
            <MenuItem value="" disabled>{strings.CHOOSE}</MenuItem>
            {RECURRING_FREQUENCIES.map((frequency) => (
              <MenuItem key={frequency} value={frequency}>{frequencyLabel(frequency)}</MenuItem>
            ))}
          </TextField>
          {!!form.kind && YEARLY_SUGGESTED_KINDS.includes(form.kind) && (
            <p className="agency-maintenance__hint">{strings.FREQ_SUGGESTED_YEARLY}</p>
          )}
          {form.kind === bookcarsTypes.RecurringObligationKind.Other && (
            <p className="agency-maintenance__hint">{strings.OTHER_HELP}</p>
          )}
          {form.frequency === bookcarsTypes.RecurringFrequency.Custom && (
            <>
              <TextField
                required
                label={strings.FIELD_FREQUENCY_MONTHS}
                type="number"
                value={form.frequencyMonths}
                onChange={(e) => setForm({ ...form, frequencyMonths: e.target.value })}
                slotProps={{ htmlInput: { min: 1, max: 60, step: 1, inputMode: 'numeric', dir: 'ltr' } }}
              />
              <p className="agency-maintenance__hint">{strings.FREQ_CUSTOM_HELP}</p>
            </>
          )}
          <TextField required label={strings.FIELD_FIRST_DUE} type="date" value={form.firstDueDate} onChange={(e) => setForm({ ...form, firstDueDate: e.target.value })} slotProps={{ inputLabel: { shrink: true } }} />
          {(() => {
            const next = nextDuePreview(form.firstDueDate, form.frequency, form.frequencyMonths)
            return next && form.frequency ? (
              <Alert severity="info">{strings.NEXT_AFTER
                .replace('{date}', formatDate(new Date(`${form.firstDueDate}T12:00:00`)))
                .replace('{next}', formatDate(next))
                .replace('{frequency}', frequencyLabel(form.frequency, Number(form.frequencyMonths) || undefined))}</Alert>
            ) : null
          })()}
          <TextField label={strings.FIELD_VENDOR} value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} />
        </DialogContent>
        <DialogActions className="agency-maintenance__dialog-actions">
          <Button onClick={() => setFormOpen(false)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={saving} onClick={() => void saveForm()}>{strings.SAVE}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={!!stopTarget} onClose={() => !saving && setStopTarget(null)} fullWidth maxWidth="xs">
        <DialogTitle>{stopTarget ? strings.STOP_TITLE.replace('{title}', stopTarget.title) : ''}</DialogTitle>
        <DialogContent>
          {notice && notice.severity === 'error' && <Alert severity="error" onClose={() => setNotice(null)}>{notice.text}</Alert>}
          <p>{strings.DEACTIVATE_CONFIRM}</p>
        </DialogContent>
        <DialogActions className="agency-maintenance__dialog-actions">
          <Button onClick={() => setStopTarget(null)} disabled={saving}>{strings.CANCEL}</Button>
          <Button color="error" variant="contained" disabled={saving} onClick={() => void deactivate()}>{strings.DEACTIVATE}</Button>
        </DialogActions>
      </Dialog>
      <AddMaintenanceTypeDialog
        open={addTypeOpen}
        categories={categories}
        systemLabel={systemTypeLabel}
        namePlaceholder={strings.FIELD_TITLE_PLACEHOLDER}
        supplier={form.supplier || undefined}
        defaultSuperCategory={form.kind === bookcarsTypes.RecurringObligationKind.Loan
          ? bookcarsTypes.CarExpenseSuperCategory.Credit
          : form.kind && CAR_KINDS.includes(form.kind)
            ? bookcarsTypes.CarExpenseSuperCategory.Paper
            : bookcarsTypes.CarExpenseSuperCategory.Others}
        onClose={() => setAddTypeOpen(false)}
        onCreated={(category) => {
          setCategories((rows) => [...rows, category])
          setAddTypeOpen(false)
          const car = cars.find((row) => row._id === form.car)
          setForm({
            ...form,
            category: category._id || '',
            kind: kindForCategory(category),
            title: titleTouchedRef.current
              ? form.title
              : `${category.name}${car ? ` ${car.name}` : ''}`,
          })
        }}
        onUseExisting={(category) => {
          setAddTypeOpen(false)
          const car = cars.find((row) => row._id === form.car)
          setForm({
            ...form,
            category: category._id || '',
            kind: kindForCategory(category),
            title: titleTouchedRef.current
              ? form.title
              : `${categoryDisplayLabel(category, systemTypeLabel)}${car ? ` ${car.name}` : ''}`,
          })
        }}
      />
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
      <ManageMaintenanceTypesDialog
        open={manageTypesOpen}
        categories={categories}
        systemLabel={systemTypeLabel}
        onClose={() => setManageTypesOpen(false)}
        onChanged={() => {
          void MaintenanceCategoryService.list()
            .then((rows) => setCategories(rows || []))
            .catch(() => undefined)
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
