import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {

  Accordion,

  AccordionDetails,

  AccordionSummary,

  Alert,

  Button,

  Checkbox,

  Chip,

  IconButton,

  Menu,

  Skeleton,

  Dialog,

  DialogActions,

  DialogContent,

  DialogTitle,

  FormControlLabel,

  MenuItem,

  TextField,

  Typography,

} from '@mui/material'

import AddRoundedIcon from '@mui/icons-material/AddRounded'

import BuildRoundedIcon from '@mui/icons-material/BuildRounded'
import MoreVertRoundedIcon from '@mui/icons-material/MoreVertRounded'

import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'

import EditRoundedIcon from '@mui/icons-material/EditRounded'

import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded'
import OpacityRoundedIcon from '@mui/icons-material/OpacityRounded'
import DonutLargeRoundedIcon from '@mui/icons-material/DonutLargeRounded'
import BatteryFullRoundedIcon from '@mui/icons-material/BatteryFullRounded'
import CleaningServicesRoundedIcon from '@mui/icons-material/CleaningServicesRounded'
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded'
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded'

import * as bookcarsTypes from ':bookcars-types'

import * as bookcarsHelper from ':bookcars-helper'

import Layout from '@/components/Layout'

import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'

import AccessDenied from '@/components/AccessDenied'

import * as CarService from '@/services/CarService'

import * as SupplierService from '@/services/SupplierService'

import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'

import * as CashService from '@/services/CashService'

import * as MaintenanceScheduleService from '@/services/MaintenanceScheduleService'

import * as MaintenanceWorkOrderService from '@/services/MaintenanceWorkOrderService'

import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'

import HelpIcon from '@/components/HelpIcon'

import * as UserService from '@/services/UserService'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { strings as helpStrings } from '@/lang/help-texts'
import { formatAmount as formatSharedAmount, formatDate as formatAgencyDate, uiLocale, MAX_MONEY_AMOUNT } from '@/utils/format'
import { dateRangeValid, isIntervalValue, isMoneyValue, isOdometerValue, parseStrictNumber } from '@/utils/formValidation'

import * as helper from '@/utils/helper'


import { strings } from '@/lang/maintenance'
import RecurringObligations from '@/components/RecurringObligations'
import MoneyCard from '@/components/MoneyCard'
import CarExpensesSection from '@/components/CarExpensesSection'
import AddExpenseWizard, { AddExpenseInitial } from '@/components/AddExpenseWizard'
import { strings as simpleStrings } from '@/lang/expense-simple'
import { strings as dashboardStrings } from '@/lang/dashboard'
import { fetchAllPages } from '@/utils/fetchAllPages'
import {
  isExpenseKind,
  unpaidOneOffs,
  USUAL_TYPE_KEYS,
  categoryInScopeKind,
  PLAN_PRESETS,
  OIL_PLAN_PRESET,
  PLAN_JOB_KEYS,
  PlanPreset,
} from '@/utils/expenseSimple'
import { Link } from 'react-router-dom'
import {
  AddMaintenanceTypeDialog,
  MaintenanceTypeSelect,
} from '@/components/MaintenanceTypeSelect'
import {
  findDuplicateType,
} from '@/utils/maintenanceTypes'
import { completionFeedbackForService, completionFeedbackForWorkOrder, CompletionFeedback } from '@/utils/maintenanceCompletion'


import '@/assets/css/maintenance.css'


// The API returns actionable validation text (e.g. "Invalid supplier").

// Surface it so operators can fix the form instead of seeing only a generic failure.

// Sanitised operator error (track D P0-4): helper strips machine
// codes / HTML and caps length; raw backend text never reaches a dialog.
const apiErrorMessage = (error: unknown): string => helper.getErrorMessage(error, '')


// In-app maintenance guide (24 Dec 2026): the full how-it-works,
// reachable from this tab. Expandable sections, frontend-only.
// Numbers are wrapped dir="ltr" so Arabic text keeps 300 / 10000
// reading left-to-right inside right-to-left sentences.
const guideLine = (line: string, key: number) => (
  <p key={key}>
    {line.split(/(\d[\d.,:–-]*\d|\d)/g).map((part, index) => (
      /^\d/.test(part)
        ? <bdi key={index} dir="ltr">{part}</bdi>
        : <React.Fragment key={index}>{part}</React.Fragment>
    ))}
  </p>
)


interface ExpenseForm {

  car: string

  // F7 / W3 M-5 — the linked work order ('' = none).
  workOrder: string

  // Next pass - item 3: the agency's own category ('' = none).
  category: string

  date: string

  type: bookcarsTypes.MaintenanceExpenseType

  amount: string

  mileage: string

  vendor: string

  note: string

  // F7 / W3 M-7 — optional reason recorded on the update audit row.
  reason: string

  // 25 Dec 2026 (fullproc C) - new expense paid in the same form
  // (not yet / cash / bank), like the complete-service form. Edit
  // mode ignores it: payments stay their own recorded rows.
  paidHow: 'unpaid' | 'cash' | 'bank'

}


interface WorkOrderForm {

  car: string

  // 24 Dec 2026 - optional explicit link to the schedule this job
  // services ('' = match the single active same car + type schedule
  // on completion).
  schedule: string

  title: string

  type: bookcarsTypes.MaintenanceExpenseType

  // 26 Dec 2026 - owner type from the one list ('' = not chosen).
  category: string

  status: bookcarsTypes.WorkOrderStatus

  scheduledStart: string

  scheduledEnd: string

  odometer: string

  vendor: string

  note: string

}


interface PaymentForm {

  date: string

  amount: string

  method: bookcarsTypes.RentalPaymentMethod

  reference: string

  note: string

}


interface ScheduleForm {

  car: string

  title: string

  type: bookcarsTypes.MaintenanceExpenseType

  // Next pass - item 3: the agency's own category ('' = none).
  category: string

  nextDueDate: string

  intervalDays: string

  intervalKm: string

  nextDueMileage: string

  note: string

  status: bookcarsTypes.MaintenanceScheduleStatus

}


const emptyScheduleForm = (car = ''): ScheduleForm => ({

  car,

  // 25 Dec 2026 (fullproc C) - title follows the type until the
  // operator writes his own; next-due starts at today + interval
  // (was: today, contradicting the 90-day interval beside it).
  title: strings.MAINTENANCE,

  type: bookcarsTypes.MaintenanceExpenseType.Maintenance,

  category: '',

  // No phantom interval: the operator chooses days and/or km;
  // typing an interval fills the next due from today.
  nextDueDate: '',
  intervalDays: '',

  intervalKm: '',

  nextDueMileage: '',

  note: '',

  status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming,

})


const emptyWorkOrderForm = (car = ''): WorkOrderForm => ({

  car,

  schedule: '',

  title: '',

  type: bookcarsTypes.MaintenanceExpenseType.Maintenance,

  category: '',

  status: bookcarsTypes.WorkOrderStatus.Scheduled,

  scheduledStart: new Date().toISOString().slice(0, 10),

  scheduledEnd: new Date().toISOString().slice(0, 10),

  odometer: '',

  vendor: '',

  note: '',

})


const emptyPaymentForm = (): PaymentForm => ({

  date: new Date().toISOString().slice(0, 10),

  amount: '',

  method: bookcarsTypes.RentalPaymentMethod.Cash,

  reference: '',

  note: '',

})


const emptyForm = (): ExpenseForm => ({

  car: '',

  workOrder: '',

  category: '',

  date: new Date().toISOString().slice(0, 10),

  type: bookcarsTypes.MaintenanceExpenseType.Maintenance,

  amount: '',

  mileage: '',

  vendor: '',

  note: '',

  reason: '',

  paidHow: 'unpaid',

})


// Recurrent WORK types only (fullproc C): loan/insurance/vignette/
// rent/salaries are money, paid in Monthly payments - a schedule of
// those types completed with a cost would double-count them. The
// visite stays: it is work (its fee is the monthly payment).
const SCHEDULE_TYPES = [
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
  bookcarsTypes.MaintenanceExpenseType.Other,
]

const typeLabel = (type: bookcarsTypes.MaintenanceExpenseType) => {
  switch (type) {
    case bookcarsTypes.MaintenanceExpenseType.Maintenance: return strings.MAINTENANCE
    case bookcarsTypes.MaintenanceExpenseType.Repair: return strings.REPAIR
    case bookcarsTypes.MaintenanceExpenseType.Cleaning: return strings.CLEANING
    case bookcarsTypes.MaintenanceExpenseType.Fuel: return strings.FUEL
    case bookcarsTypes.MaintenanceExpenseType.Insurance: return strings.INSURANCE
    case bookcarsTypes.MaintenanceExpenseType.Oil: return strings.OIL
    case bookcarsTypes.MaintenanceExpenseType.Tyres: return strings.TYRES
    case bookcarsTypes.MaintenanceExpenseType.Battery: return strings.BATTERY
    case bookcarsTypes.MaintenanceExpenseType.Vignette: return strings.VIGNETTE
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique: return strings.VISITE_TECHNIQUE
    case bookcarsTypes.MaintenanceExpenseType.AdBlue: return strings.ADBLUE
    case bookcarsTypes.MaintenanceExpenseType.Fines: return strings.FINES
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return strings.LOAN_PAYMENT
    case bookcarsTypes.MaintenanceExpenseType.Rent: return strings.RENT
    case bookcarsTypes.MaintenanceExpenseType.Salaries: return strings.SALARIES
    case bookcarsTypes.MaintenanceExpenseType.Agents: return strings.AGENTS
    case bookcarsTypes.MaintenanceExpenseType.Gps: return strings.GPS
    case bookcarsTypes.MaintenanceExpenseType.Accounting: return strings.ACCOUNTING
    case bookcarsTypes.MaintenanceExpenseType.BankFees: return strings.BANK_FEES
    case bookcarsTypes.MaintenanceExpenseType.Bodywork: return strings.BODYWORK
    case bookcarsTypes.MaintenanceExpenseType.Glass: return strings.GLASS
    case bookcarsTypes.MaintenanceExpenseType.Electrical: return strings.ELECTRICAL
    case bookcarsTypes.MaintenanceExpenseType.AirConditioning: return strings.AIR_CONDITIONING
    case bookcarsTypes.MaintenanceExpenseType.Exhaust: return strings.EXHAUST
    default: return strings.OTHER
  }
}

// 25 Dec 2026 (merge) - ONE category list. A system default shows
// its localised label until the owner renames it (stored name stops
// equalling the key); a custom category shows its own name.
const categoryLabel = (category: bookcarsTypes.MaintenanceCategory) => (
  category.systemKey && category.name === category.systemKey
    ? typeLabel(category.systemKey)
    : category.name
)
const expenseCategoryLabel = (expense: bookcarsTypes.MaintenanceExpense, categories: bookcarsTypes.MaintenanceCategory[]) => {
  const category = !expense.category
    ? undefined
    : typeof expense.category === 'string'
      ? categories.find((row) => row._id === expense.category)
      : expense.category
  // Legacy row not yet backfilled: its type IS its category label.
  return category ? categoryLabel(category) : typeLabel(expense.type)
}
const SYSTEM_CATEGORY_ORDER = Object.values(bookcarsTypes.MaintenanceExpenseType)
// Owner's own small types first (they are the point), then the
// usual defaults in their fixed order.
const sortCategories = (rows: bookcarsTypes.MaintenanceCategory[]) => [...rows].sort((a, b) => {
  if (!a.systemKey && b.systemKey) {
return -1
}
  if (a.systemKey && !b.systemKey) {
return 1
}
  const aOrder = a.systemKey ? SYSTEM_CATEGORY_ORDER.indexOf(a.systemKey) : 0
  const bOrder = b.systemKey ? SYSTEM_CATEGORY_ORDER.indexOf(b.systemKey) : 0
  return aOrder - bOrder || categoryLabel(a).localeCompare(categoryLabel(b))
})

// GA-PAR-16: derived payment status — mirrors the backend rule
// (paidAmount >= amount = paid; 0 < paidAmount < amount = partial;
// 0 or untracked = unpaid). Prefer the server-computed status when present.
const paymentStatusOf = (expense: bookcarsTypes.MaintenanceExpense): bookcarsTypes.MaintenanceExpensePaymentStatus => {
  if (expense.paymentStatus) {
    return expense.paymentStatus
  }
  const paid = expense.paidAmount
  if (paid === undefined || paid === null || paid <= 0) {
    return bookcarsTypes.MaintenanceExpensePaymentStatus.Unpaid
  }
  return paid >= expense.amount
    ? bookcarsTypes.MaintenanceExpensePaymentStatus.Paid
    : bookcarsTypes.MaintenanceExpensePaymentStatus.Partial
}

const paymentStatusLabel = (status: bookcarsTypes.MaintenanceExpensePaymentStatus) => {
  switch (status) {
    case bookcarsTypes.MaintenanceExpensePaymentStatus.Paid: return strings.PAID
    case bookcarsTypes.MaintenanceExpensePaymentStatus.Partial: return strings.PARTIAL
    default: return strings.UNPAID
  }
}

// 22 Dec 2026 (maintenance payments 409) — what can still be recorded
// against this expense. Mirrors the backend cap
// (utils/expensePaymentCap): payments never exceed the expense amount,
// so a fully-paid expense has nothing left to record and must not
// offer a Record-payment action that can only 409.
const paymentRemainingOf = (expense: bookcarsTypes.MaintenanceExpense): number => Math.max(0, Math.round((expense.amount - (expense.paidAmount ?? 0)) * 100) / 100)

const expenseSupplierId = (expense: bookcarsTypes.MaintenanceExpense): string => (typeof expense.supplier === 'string' ? expense.supplier : expense.supplier?._id || '')


const carName = (expense: bookcarsTypes.MaintenanceExpense) => {
  if (!expense.car || typeof expense.car === 'string') {
return strings.GENERAL_EXPENSE
}

  return `${expense.car.name || '—'}${expense.car.licensePlate ? ` · ${expense.car.licensePlate}` : ''}`
}


// Identity line for money/delete dialogs: type · car plate · amount.
const expenseIdentity = (expense: bookcarsTypes.MaintenanceExpense, categories: bookcarsTypes.MaintenanceCategory[] = []) => `${expenseCategoryLabel(expense, categories)} · ${carName(expense)} · ${formatSharedAmount(expense.amount)}`
const scheduleCarLabel = (schedule: bookcarsTypes.MaintenanceSchedule) => (!schedule.car || typeof schedule.car === 'string' ? '—' : `${schedule.car.name || '—'}${schedule.car.licensePlate ? ` · ${schedule.car.licensePlate}` : ''}`)
const formatDate = (date: Date) => formatAgencyDate(date)


const formatAmount = (amount: number) => formatSharedAmount(amount)


// H-037: mirrors the backend's dueStatus derivation
// (backend/src/controllers/maintenanceScheduleController.ts): Completed is
// the only operator-set status; every other status is derived from the due
// date (overdue < today <= due within 30 days <= upcoming).
const derivedScheduleStatus = (status: bookcarsTypes.MaintenanceScheduleStatus, nextDueDate: string): bookcarsTypes.MaintenanceScheduleStatus => {
  if (status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
    return bookcarsTypes.MaintenanceScheduleStatus.Completed
  }
  const due = new Date(`${nextDueDate}T00:00:00`)
  if (Number.isNaN(due.getTime())) {
    return bookcarsTypes.MaintenanceScheduleStatus.Upcoming
  }
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const dueSoon = new Date(today)
  dueSoon.setDate(dueSoon.getDate() + 30)
  if (due.getTime() < today.getTime()) {
    return bookcarsTypes.MaintenanceScheduleStatus.Overdue
  }
  if (due.getTime() <= dueSoon.getTime()) {
    return bookcarsTypes.MaintenanceScheduleStatus.Due
  }
  return bookcarsTypes.MaintenanceScheduleStatus.Upcoming
}


const Maintenance = () => {
  const agencyPermissions = useAgencyPermissions()

  // Eye batch 24 Dec: mutation gates fail CLOSED while permissions
  // load (backend enforces anyway; never offer a dead/403 action).
  const canManageExpenses = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageExpenses)
  // Merge: the category list is owner-controlled (Owner/Manager).
  const canManageCategories = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageExpenseCategories)
  // Reversing an expense payment moves cash/bank money: the server
  // only allows Owner/Manager/Accountant (= ManageCash) - mirror it
  // instead of showing Reverse to every ManageExpenses role.
  const canReversePayment = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageCash)

  // 24 Dec 2026 (Track B) — deleting a schedule instantly unblocks
  // its car, so the server only allows Owner/Manager; mirror that
  // here so Mechanic/Accountant never tap into a 403.
  const canDeleteSchedule = !!agencyPermissions?.loaded
    && (agencyPermissions.role === bookcarsTypes.AgencyRole.Owner
      || agencyPermissions.role === bookcarsTypes.AgencyRole.Manager)

  // QA 12 Dec — schedules are fleet-operational: ReadFleet roles
  // (counter) see the schedules section only; expense sections and
  // their requests stay behind ReadExpenses.
  // 25 Dec 2026 (fullproc C + B) - fail CLOSED while permissions load:
  // the old fail-open mounted the monthly-papers panel (and its due
  // call) for Counter/Mechanic before their role was known; B gates
  // that panel on ReadReports (mechanic masking), also fail-closed.
  const canReadExpenses = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadExpenses)
  const canReadReports = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadReports)
  const maintenanceDenied = !!agencyPermissions?.loaded
    && !agencyPermissions.can(AgencyPermission.ReadExpenses)
    && !agencyPermissions.can(AgencyPermission.ReadFleet)
  const [cars, setCars] = useState<bookcarsTypes.Car[]>([])
  const [carsPartial, setCarsPartial] = useState(false)

  const [expenses, setExpenses] = useState<bookcarsTypes.MaintenanceExpense[]>([])

  const [schedules, setSchedules] = useState<bookcarsTypes.MaintenanceSchedule[]>([])

  const [report, setReport] = useState<Awaited<ReturnType<typeof MaintenanceExpenseService.report>> | null>(null)

  // Next pass - item 3: the agency's own expense categories.
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])

  const [categoryFilter, setCategoryFilter] = useState('')

  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)

  const [selectedCategory, setSelectedCategory] = useState<bookcarsTypes.MaintenanceCategory | null>(null)

  const [categoryForm, setCategoryForm] = useState({ name: '', color: '', active: true, scope: '' })

  const [categorySaving, setCategorySaving] = useState(false)

  const [categoryFormError, setCategoryFormError] = useState(false)

  const [categoryFormErrorMessage, setCategoryFormErrorMessage] = useState('')

  const [categoryDeleteTarget, setCategoryDeleteTarget] = useState<bookcarsTypes.MaintenanceCategory | null>(null)
  // Creating a category from inside the bill form selects it there.
  const [categoryForExpenseForm, setCategoryForExpenseForm] = useState(false)
  // 26 Dec 2026 - add/manage type dialogs stacked over the
  // recurrent-work / garage-job form, returning to it half-filled.
  const [typeDialogReturn, setTypeDialogReturn] = useState<'schedule' | 'workOrder' | null>(null)

  // Next pass - item 3: a platform admin names the agency a new
  // category belongs to (an agency user always works in their own).
  const [isAdmin, setIsAdmin] = useState(false)

  const [suppliers, setSuppliers] = useState<bookcarsTypes.User[]>([])

  const [adminSupplier, setAdminSupplier] = useState('')

  const [receiptFile, setReceiptFile] = useState<File | null>(null)

  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false)

  const [selectedSchedule, setSelectedSchedule] = useState<bookcarsTypes.MaintenanceSchedule | null>(null)

  const [scheduleSaving, setScheduleSaving] = useState(false)

  const [scheduleFormError, setScheduleFormError] = useState(false)

  const [scheduleFormErrorMessage, setScheduleFormErrorMessage] = useState('')

  const [scheduleForm, setScheduleForm] = useState<ScheduleForm>(emptyScheduleForm())
  // Next-due fields the operator typed himself are never overwritten
  // by the interval auto-fill (setup preview, fullproc C).
  const [scheduleDueTouched, setScheduleDueTouched] = useState({ date: false, km: false })
  // Car-Pro shape: plan modal shows vehicle + job chips + every
  // presets; title/full type/next-due/custom interval/note = More.
  const [scheduleMoreOpen, setScheduleMoreOpen] = useState(false)
  const [expenseMoreOpen, setExpenseMoreOpen] = useState(false)

  const [loading, setLoading] = useState(true)

  const [loadError, setLoadError] = useState(false)

  const [keyword, setKeyword] = useState('')

  const [billFilter, setBillFilter] = useState<'all' | 'paid'>('all')
  // 27 Dec 2026 - Expenses tabs + the one Add-expense door.
  const [tab, setTab] = useState<'to-pay' | 'cars' | 'agency' | 'history'>('to-pay')
  const [wizardInitial, setWizardInitial] = useState<AddExpenseInitial | null>(null)
  const [savedNotice, setSavedNotice] = useState('')
  const [expandedCarId, setExpandedCarId] = useState('')
  const [rowMenu, setRowMenu] = useState<{ anchor: HTMLElement, expense: bookcarsTypes.MaintenanceExpense } | null>(null)

  const [dialogOpen, setDialogOpen] = useState(false)

  const [selected, setSelected] = useState<bookcarsTypes.MaintenanceExpense | null>(null)

  const [deleteTarget, setDeleteTarget] = useState<bookcarsTypes.MaintenanceExpense | null>(null)

  const [scheduleDeleteTarget, setScheduleDeleteTarget] = useState<bookcarsTypes.MaintenanceSchedule | null>(null)

  // GAP-MAINT-P0-2 — "Complete service" dialog state.
  const [completeTarget, setCompleteTarget] = useState<bookcarsTypes.MaintenanceSchedule | null>(null)

  const [completeForm, setCompleteForm] = useState({ serviceDate: new Date().toISOString().slice(0, 10), odometerKm: '', workOrderId: '', note: '', cost: '', vendor: '', paidHow: 'unpaid' as 'unpaid' | 'cash' | 'bank' })

  const [completeSaving, setCompleteSaving] = useState(false)

  const [completeError, setCompleteError] = useState(false)

  const [completeErrorMessage, setCompleteErrorMessage] = useState('')

  const [completeCashSession, setCompleteCashSession] = useState<'unknown' | 'open' | 'none'>('unknown')

  // Eye batch 24 Dec: completion outcome in words (next due /
  // ambiguous / nothing closed), never a silent dialog close.
  const [completionFeedback, setCompletionFeedback] = useState<{ severity: 'success' | 'warning' | 'info', message: string } | null>(null)

  const showCompletionFeedback = (feedback: CompletionFeedback) => {
    if (feedback.kind === 'ambiguous') {
      setCompletionFeedback({ severity: 'warning', message: strings.COMPLETE_AMBIGUOUS })
      return
    }
    if (feedback.kind === 'noScheduleClosed') {
      setCompletionFeedback({ severity: 'info', message: strings.COMPLETE_NO_SCHEDULE })
      return
    }
    if (feedback.kind === 'nextDue' && feedback.nextSchedule) {
      const next = feedback.nextSchedule
      const dueParts: string[] = []
      if (next.nextDueDate) {
dueParts.push(formatDate(new Date(next.nextDueDate)))
}
      const dueKm = next.effectiveNextDueMileage ?? next.nextDueMileage
      if (dueKm !== undefined && dueKm !== null) {
dueParts.push(`${new Intl.NumberFormat(uiLocale()).format(dueKm)} km`)
}
      setCompletionFeedback({
        severity: 'success',
        message: dueParts.length
          ? strings.COMPLETE_NEXT_DUE.replace('{due}', dueParts.join(' · '))
          : strings.COMPLETE_NO_NEXT,
      })
      return
    }
    setCompletionFeedback({ severity: 'success', message: strings.COMPLETE_NO_NEXT })
  }

  // F7 / W3 M-5 — work orders (admin UI; the API existed, the page did not).
  const [workOrders, setWorkOrders] = useState<bookcarsTypes.MaintenanceWorkOrder[]>([])

  const [workOrderDialogOpen, setWorkOrderDialogOpen] = useState(false)

  const [selectedWorkOrder, setSelectedWorkOrder] = useState<bookcarsTypes.MaintenanceWorkOrder | null>(null)

  const [workOrderSaving, setWorkOrderSaving] = useState(false)

  const [workOrderFormError, setWorkOrderFormError] = useState(false)

  const [workOrderFormErrorMessage, setWorkOrderFormErrorMessage] = useState('')

  const [workOrderForm, setWorkOrderForm] = useState<WorkOrderForm>(emptyWorkOrderForm())

  const [workOrderDeleteTarget, setWorkOrderDeleteTarget] = useState<bookcarsTypes.MaintenanceWorkOrder | null>(null)

  // F7 / W3 M-2 — record-payment dialog (paidAmount is never typed in
  // the expense dialog any more; it is the sum of these records).
  const [paymentTarget, setPaymentTarget] = useState<bookcarsTypes.MaintenanceExpense | null>(null)

  const [paymentForm, setPaymentForm] = useState<PaymentForm>(emptyPaymentForm())

  const [paymentSaving, setPaymentSaving] = useState(false)

  const [paymentError, setPaymentError] = useState(false)

  const [paymentErrorMessage, setPaymentErrorMessage] = useState('')

  // 22 Dec 2026 — a cash payment is refused (409) when no cash session
  // is open, and Cash is the dialog default: check BEFORE offering
  // Save, so the operator opens a session or picks another method
  // instead of tapping into a refusal. 'unknown' never blocks (the
  // check itself may be denied for some roles; the server still rules).
  const [paymentCashSession, setPaymentCashSession] = useState<'unknown' | 'open' | 'none'>('unknown')

  // 24 Dec 2026 (Track B) — wire/card/other settle through the bank
  // journal. With no bank session open the payment still records
  // (deliberate: it waits in the unlinked repair list), but the
  // operator is told before saving, never surprised after.
  const [paymentBankSession, setPaymentBankSession] = useState<'unknown' | 'open' | 'none'>('unknown')

  // 24 Dec 2026 (Track B) — payments list per expense + reversal.
  const [paymentsTarget, setPaymentsTarget] = useState<bookcarsTypes.MaintenanceExpense | null>(null)
  const [paymentRows, setPaymentRows] = useState<bookcarsTypes.MaintenanceExpensePayment[]>([])
  const [paymentsLoading, setPaymentsLoading] = useState(false)
  const [reverseTarget, setReverseTarget] = useState<bookcarsTypes.MaintenanceExpensePayment | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [reverseBusy, setReverseBusy] = useState(false)
  const reverseBusyRef = useRef(false)
  const [reverseError, setReverseError] = useState('')

  // Synchronous locks: state alone lets a same-tick double tap fire
  // two POSTs (the second then 409s / double-records).
  const paymentSavingRef = useRef(false)
  // Synchronous double-submit locks (track B/E): set before any await.
  const expenseSavingRef = useRef(false)
  const scheduleSavingRef = useRef(false)
  const workOrderSavingRef = useRef(false)
  const categorySavingRef = useRef(false)
  const completeSavingRef = useRef(false)
  // Final-verify 23 Dec: one synchronous lock for every delete dialog
  // (state-only/no lock let a double tap fire the hard delete twice).
  const deleteBusyRef = useRef(false)
  const [deleteBusy, setDeleteBusy] = useState(false)

  // Stable idempotency key per payment attempt: same payload replays,
  // an edited payload gets a fresh key (never a mismatch 409).
  const paymentKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })
  // 25 Dec 2026 (maint money/dup): expense create + complete-service
  // get the same protection — synchronous locks (state alone let a
  // double-tap fire two creates, the cash-session await widened the
  // window) and a stable fingerprint key per expense form attempt.
  const expenseKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })

  // GH-24 — expense payments posted unlinked, and the open session each
  // row could link into (keyed supplier:account). The Link button posts
  // to that session; when none is open it is disabled with the reason.
  const [unlinkedPayments, setUnlinkedPayments] = useState<bookcarsTypes.MaintenanceExpensePayment[]>([])

  // F7 / W3 M-7 — audit history dialog + delete reason.
  const [historyTarget, setHistoryTarget] = useState<bookcarsTypes.MaintenanceExpense | null>(null)

  const [historyRows, setHistoryRows] = useState<bookcarsTypes.MaintenanceExpenseAudit[]>([])

  const [historyLoading, setHistoryLoading] = useState(false)

  const [deleteReason, setDeleteReason] = useState('')

  const [deleteError, setDeleteError] = useState(false)

  const [saving, setSaving] = useState(false)

  const [formError, setFormError] = useState(false)

  const [formErrorMessage, setFormErrorMessage] = useState('')

  const [form, setForm] = useState<ExpenseForm>(emptyForm)


  // GH-24 — unlinked expense payments + the open session of each
  // supplier/account they could link into. A failure here never blanks
  // the page (F-03 pattern): it only leaves the section empty.
  const loadUnlinkedPayments = useCallback(async () => {
    try {
      const rows = await MaintenanceExpenseService.listUnlinkedPayments()
      setUnlinkedPayments(rows || [])
    } catch {
      // Alert line only: a failure here never blanks the page.
    }
  }, [])
  const unlinkedLoadedRef = useRef(false)
  useEffect(() => {
    if (canManageExpenses && !unlinkedLoadedRef.current) {
      unlinkedLoadedRef.current = true
      void loadUnlinkedPayments()
    }
  }, [canManageExpenses, loadUnlinkedPayments])

  const onLoad = useCallback(async (user?: bookcarsTypes.User) => {
    if (!user) {
      setLoading(false)

      return
    }

    setLoading(true)

    setLoadError(false)

    try {
      const adminUser = helper.admin(user)

      setIsAdmin(adminUser)

      const allSuppliers = adminUser ? (await SupplierService.getAllSuppliers()) || [] : []

      setSuppliers(allSuppliers)

      if (adminUser && allSuppliers.length > 0) {
        setAdminSupplier(allSuppliers[0]._id || '')
      }

      const supplierIds = adminUser

        ? bookcarsHelper.flattenSuppliers(allSuppliers)

        : [user._id || '']

      // Audit-fix 2026-11-24 (F-03) — one failing call must not blank
      // the whole page: each list settles independently, and the banner
      // only flags the failure while the sections that loaded render.
      const expensesAllowed = adminUser || (!!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadExpenses))
      const deniedCall = () => Promise.reject(new Error('no-read-expenses'))
      const [carResult, expenseRows, scheduleRows, workOrderRows, reportData, categoryRows] = await Promise.allSettled([

        // R19: walk every page (was: silent 1,000-car cap).
        fetchAllPages((page, size) => CarService.getCars('', { suppliers: supplierIds, includeAlreadyBookedCars: true, includeComingSoonCars: true }, page, size)),

        expensesAllowed ? MaintenanceExpenseService.list() : deniedCall(),

        MaintenanceScheduleService.list(),

        expensesAllowed ? MaintenanceWorkOrderService.list() : deniedCall(),

        expensesAllowed ? MaintenanceExpenseService.report() : deniedCall(),

        expensesAllowed ? MaintenanceCategoryService.list() : deniedCall(),

      ])

      if (carResult.status === 'fulfilled') {
        setCars(carResult.value?.rows || [])
        setCarsPartial(Boolean(carResult.value?.partial))
      }

      if (expenseRows.status === 'fulfilled') {
        setExpenses(expenseRows.value || [])
      }

      if (scheduleRows.status === 'fulfilled') {
        setSchedules(scheduleRows.value || [])
      }

      if (workOrderRows.status === 'fulfilled') {
        setWorkOrders(workOrderRows.value || [])
      }

      if (reportData.status === 'fulfilled') {
        setReport(reportData.value || null)
      }

      if (categoryRows.status === 'fulfilled') {
        setCategories(categoryRows.value || [])
      }

      if ([carResult, scheduleRows].some((result) => result.status === 'rejected')
        || (expensesAllowed && [expenseRows, workOrderRows, reportData, categoryRows].some((result) => result.status === 'rejected'))) {
        setLoadError(true)
      }

      // UIUX-roles 17 Dec: unlinked-payment repair is ManageExpenses work;
      // read-only expense readers 403'd on this call.
      if (expensesAllowed && canManageExpenses) {
        await loadUnlinkedPayments()
      }
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [agencyPermissions, canManageExpenses, loadUnlinkedPayments])
  // Permissions resolve after first paint: re-run once loaded so a
  // ReadExpenses role gets its sections and Counter never 403s.
  const permissionsLoadedRef = useRef(false)
  useEffect(() => {
    if (agencyPermissions?.loaded && !permissionsLoadedRef.current) {
      permissionsLoadedRef.current = true
      const user = UserService.getCurrentUser()
      if (user) {
void onLoad(user)
}
    }
  }, [agencyPermissions?.loaded, onLoad])
  // 25 Dec 2026 (simplify) - notification fast button lands here:
  // /maintenance?complete=<scheduleId> opens the complete form once
  // the schedules are loaded, then clears the param so a refresh
  // does not reopen it.
  const completeParamHandledRef = useRef(false)
  useEffect(() => {
    if (completeParamHandledRef.current || loading || !agencyPermissions?.loaded) {
      return
    }
    const params = new URLSearchParams(window.location.search)
    const completeId = params.get('complete')
    if (!completeId) {
      completeParamHandledRef.current = true
      return
    }
    if (loadError) {
      // Keep the param: Retry reloads and this effect decides then.
      return
    }
    const target = schedules.find((schedule) => schedule._id === completeId)
    completeParamHandledRef.current = true
    params.delete('complete')
    const query = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`)
    if (!target) {
      setCompletionFeedback({ severity: 'info', message: strings.COMPLETE_NOT_FOUND })
    } else if (target.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
      setCompletionFeedback({ severity: 'info', message: strings.ALREADY_COMPLETED })
    } else if (!canManageExpenses) {
      setCompletionFeedback({ severity: 'warning', message: strings.COMPLETE_NO_PERMISSION })
    } else {
      openCompleteService(target)
    }
    // openCompleteService is stable enough for this one-shot landing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, schedules, canManageExpenses, agencyPermissions?.loaded, loadError])
  // Deep links: /maintenance?tab=agency, ?add=expense (QuickCreate),
  // ?tab=cars&car=<id> (car Papers & expenses link, expands that car),
  // ?add=car&car=<id> (after car create: wizard, kind asked there).
  const addParamHandledRef = useRef(false)
  useEffect(() => {
    if (addParamHandledRef.current) {
      return
    }
    addParamHandledRef.current = true
    const params = new URLSearchParams(window.location.search)
    const tabParam = params.get('tab')
    if (tabParam === 'to-pay' || tabParam === 'cars' || tabParam === 'agency' || tabParam === 'history') {
      setTab(tabParam)
    }
    const carParam = params.get('car') || ''
    if (carParam) {
      setExpandedCarId(carParam)
    }
    const addParam = params.get('add')
    if (addParam === 'expense') {
      // QuickCreate: the one wizard, kind asked there.
      setWizardInitial({ scope: 'agency' })
    } else if (addParam === 'car' && carParam) {
      setTab('cars')
      setWizardInitial({ scope: 'car', carId: carParam })
    } else if (isExpenseKind(addParam)) {
      setWizardInitial({
        kind: addParam,
        scope: carParam ? 'car' : 'agency',
        carId: carParam,
      })
    }
  }, [])

  const filtered = useMemo(() => {
    const query = keyword.trim().toLocaleLowerCase()

    return expenses.filter((expense) => {
      const categoryId = !expense.category ? '' : typeof expense.category === 'string' ? expense.category : expense.category._id || ''
      // Legacy uncategorised rows match their system category too.
      const filterCategory = categories.find((category) => category._id === categoryFilter)
      const matchesCategory = !categoryFilter
        || (categoryFilter === 'none' ? !categoryId : categoryId === categoryFilter
          || (!categoryId && !!filterCategory?.systemKey && expense.type === filterCategory.systemKey))
      const categoryName = expenseCategoryLabel(expense, categories)
      const matchesQuery = !query || `${carName(expense)} ${expense.vendor || ''} ${expense.note || ''} ${categoryName} ${expense.amount} ${paymentStatusLabel(paymentStatusOf(expense))}`.toLocaleLowerCase().includes(query)
      const matchesBill = billFilter === 'all' || paymentRemainingOf(expense) <= 0
      return matchesCategory && matchesQuery && matchesBill
    })
  }, [expenses, keyword, categoryFilter, categories, billFilter])


  const openEdit = (expense: bookcarsTypes.MaintenanceExpense) => {
    setSelected(expense)

    setReceiptFile(null)

    setForm({

      car: (typeof expense.car === 'string' ? expense.car : expense.car?._id || '') || 'agency',
      workOrder: !expense.workOrder ? '' : typeof expense.workOrder === 'string' ? expense.workOrder : expense.workOrder._id || '',

      // Legacy row without a category: preselect its system category.
      category: (!expense.category
        ? categories.find((category) => category.systemKey === expense.type)?._id || ''
        : typeof expense.category === 'string' ? expense.category : expense.category._id || ''),

      date: new Date(expense.date).toISOString().slice(0, 10),

      type: expense.type,

      amount: String(expense.amount),

      mileage: expense.mileage === undefined ? '' : String(expense.mileage),

      vendor: expense.vendor || '',

      note: expense.note || '',

      reason: '',

      paidHow: 'unpaid',

    })

    setFormError(false)

    setFormErrorMessage('')

    setExpenseMoreOpen(false)
    setDialogOpen(true)
  }


  const handleSave = async () => {
    if (expenseSavingRef.current) {
      return
    }
    const amount = parseStrictNumber(form.amount) ?? Number.NaN

    const mileage = form.mileage.trim() ? (parseStrictNumber(form.mileage) ?? Number.NaN) : undefined

    if (!form.car) {
      setFormError(true)
      setFormErrorMessage(strings.CHOOSE_CAR_OR_AGENCY)
      return
    }
    if (!form.category) {
      setFormError(true)
      setFormErrorMessage(strings.CHOOSE_CATEGORY)
      return
    }
    if (!form.date || !isMoneyValue(form.amount)
      || !isOdometerValue(form.mileage, true)) {
      setFormError(true)
      setFormErrorMessage('')
      return
    }

    // 24 Dec 2026 (Track B) — mirror the server money guards so the
    // operator gets a plain sentence here, not a refusal after Save:
    // amount never below already-paid, and a reason is required to
    // change money fields while payments exist.
    if (selected?._id && (selected.paidAmount ?? 0) > 0) {
      if (amount + 0.005 < (selected.paidAmount ?? 0)) {
        setFormError(true)
        setFormErrorMessage(strings.AMOUNT_BELOW_PAID)
        return
      }
      const selectedCarId = typeof selected.car === 'string' ? selected.car : selected.car?._id || ''
      const moneyFieldChanged = Math.abs(amount - selected.amount) > 0.005
        || (form.car === 'agency' ? '' : form.car) !== selectedCarId
        || form.category !== (!selected.category ? '' : typeof selected.category === 'string' ? selected.category : selected.category._id || '')
        || form.date !== new Date(selected.date).toISOString().slice(0, 10)
      if (moneyFieldChanged && form.reason.trim().length < 3) {
        setExpenseMoreOpen(true)
        setFormError(true)
        setFormErrorMessage(strings.EDIT_REASON_REQUIRED_PAID)
        return
      }
    }


    expenseSavingRef.current = true
    setSaving(true)
    // Cash paid now needs an open cash session: say so before the
    // expense exists, not after (same rule as complete-service).
    // Platform admin naming a car is checked after creation instead
    // (the car's agency is only certain from the created row).
    if (!selected && form.paidHow === 'cash' && (!isAdmin || (form.car === 'agency' && adminSupplier))) {
      try {
        const session = await CashService.current(bookcarsTypes.CashAccountType.Cash, isAdmin ? adminSupplier : undefined)
        if (!session) {
          expenseSavingRef.current = false
          setSaving(false)
          setFormError(true)
          setFormErrorMessage(strings.PAYMENT_NO_CASH_SESSION)
          return
        }
      } catch {
        // Session check unavailable: the payment leg below still
        // fails honestly and opens the payment form.
      }
    }

    setFormError(false)
    try {
      let receipt: string | undefined

      if (receiptFile) {
receipt = (await MaintenanceExpenseService.uploadReceipt(receiptFile)).filename
}

      const payload: bookcarsTypes.UpsertMaintenanceExpensePayload = {

        car: form.car === 'agency' ? undefined : form.car || undefined,

        workOrder: form.workOrder || null,

        category: form.category,

        date: new Date(`${form.date}T12:00:00`),

        amount,

        mileage,

        vendor: form.vendor.trim(),

        note: form.note.trim(),

        receipt,

        ...(isAdmin && !selected && form.car === 'agency' && adminSupplier ? { supplier: adminSupplier } : {}),

      }

      if (selected?._id) {
        const updated = await MaintenanceExpenseService.update(selected._id, payload, form.reason.trim() || undefined)

        setExpenses((rows) => rows.map((row) => row._id === selected._id ? updated : row))
      } else {
        // Stable fingerprint key: same form payload replays the
        // existing expense, an edited payload gets a fresh key.
        const fingerprint = JSON.stringify({ ...payload, date: form.date, paidHow: form.paidHow, receipt: undefined })
        if (expenseKeyRef.current.fingerprint !== fingerprint || !expenseKeyRef.current.key) {
          expenseKeyRef.current = { fingerprint, key: globalThis.crypto.randomUUID() }
        }
        const expenseKey = expenseKeyRef.current.key
        const createExpense = (confirmDuplicate = false) => MaintenanceExpenseService.create({
          ...payload,
          idempotencyKey: expenseKey,
          ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
        })
        let created: bookcarsTypes.MaintenanceExpense
        try {
          created = await createExpense()
        } catch (createError) {
          const detail = apiErrorMessage(createError)
          const code = (createError as { response?: { data?: { code?: unknown } } })?.response?.data?.code
          if ((code === 'NATURAL_DUPLICATE_SUSPECTED' || detail.includes('NATURAL_DUPLICATE_SUSPECTED'))
            && globalThis.confirm(detail.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, ''))) {
            created = await createExpense(true)
          } else {
            throw createError
          }
        }
        if (created.duplicate) {
          helper.info(strings.ALREADY_RECORDED)
        }
        setExpenses((rows) => (rows.some((row) => row._id === created._id) ? rows : [created, ...rows]))

        // Paid in the same form: one payment through the existing
        // flow, so the cash/bank journal counts it exactly once. If
        // the payment leg fails the expense stays (unpaid) and the
        // payment form opens - never re-type the bill.
        if (form.paidHow !== 'unpaid' && created._id) {
          try {
            const { expense } = await MaintenanceExpenseService.recordPayment(created._id, {
              date: new Date(`${form.date}T12:00:00`),
              amount,
              method: form.paidHow === 'cash' ? bookcarsTypes.RentalPaymentMethod.Cash : bookcarsTypes.RentalPaymentMethod.BankTransfer,
              // Derived, never fresh: a retry of the whole form
              // replays this payment instead of paying twice.
              idempotencyKey: `expense-create-payment:${expenseKey}`,
            })
            setExpenses((rows) => rows.map((row) => row._id === created._id ? expense : row))
          } catch {
            expenseKeyRef.current = { fingerprint: '', key: '' }
            setCompletionFeedback({ severity: 'warning', message: strings.EXPENSE_PAYMENT_FAILED })
            setDialogOpen(false)
            setReceiptFile(null)
            openPayment(created)
            return
          }
        }
      }

      expenseKeyRef.current = { fingerprint: '', key: '' }
      setDialogOpen(false)

      setReceiptFile(null)
    } catch (error) {
      setFormError(true)
      setFormErrorMessage(apiErrorMessage(error))
    } finally {
      expenseSavingRef.current = false
      setSaving(false)
    }
  }
  const openScheduleNew = () => {
    setSelectedSchedule(null)
    // Vehicle preselected when there is only one car to choose.
    setScheduleForm({
      ...emptyScheduleForm(cars.length === 1 ? cars[0]._id || '' : ''),
      title: '',
    })
    setScheduleDueTouched({ date: false, km: false })
    setScheduleMoreOpen(false)

    setScheduleFormError(false)

    setScheduleFormErrorMessage('')

    setScheduleDialogOpen(true)
  }


  const openScheduleEdit = (schedule: bookcarsTypes.MaintenanceSchedule) => {
    setSelectedSchedule(schedule)

    setScheduleForm({

      car: typeof schedule.car === 'string' ? schedule.car : schedule.car?._id || '',

      title: schedule.title,

      type: schedule.type,

      category: !schedule.category
        ? categories.find((category) => category.systemKey === schedule.type)?._id || ''
        : typeof schedule.category === 'string' ? schedule.category : schedule.category._id || '',

      // GAP-MAINT-P0-1 — a km-only schedule has no due date; the form
      // opens with an empty date instead of crashing on toISOString().
      nextDueDate: schedule.nextDueDate ? new Date(schedule.nextDueDate).toISOString().slice(0, 10) : '',

      intervalDays: schedule.intervalDays === undefined ? '' : String(schedule.intervalDays),

      intervalKm: schedule.intervalKm === undefined ? '' : String(schedule.intervalKm),

      nextDueMileage: schedule.nextDueMileage === undefined ? '' : String(schedule.nextDueMileage),

      note: schedule.note || '',

      status: schedule.status,

    })

    setScheduleDueTouched({ date: true, km: true })
    setScheduleMoreOpen(true)
    setScheduleFormError(false)

    setScheduleFormErrorMessage('')

    setScheduleDialogOpen(true)
  }


  const handleScheduleSave = async () => {
    if (scheduleSavingRef.current) {
return
}
    const intervalDays = scheduleForm.intervalDays.trim() ? (parseStrictNumber(scheduleForm.intervalDays) ?? Number.NaN) : undefined

    const intervalKm = scheduleForm.intervalKm.trim() ? (parseStrictNumber(scheduleForm.intervalKm) ?? Number.NaN) : undefined

    const nextDueMileage = scheduleForm.nextDueMileage.trim() ? (parseStrictNumber(scheduleForm.nextDueMileage) ?? Number.NaN) : undefined

    const failScheduleValidation = (message: string) => {
      setScheduleFormError(true)

      setScheduleFormErrorMessage(message)
    }

    if (!scheduleForm.car) {
      failScheduleValidation(`${strings.SCHEDULE_REQUIRED_FIELD}${strings.VEHICLE}`)

      return
    }

    if (!scheduleForm.category) {
      failScheduleValidation(strings.PLAN_PICK_JOB)

      return
    }

    if (!scheduleForm.title.trim()) {
      setScheduleMoreOpen(true)
      failScheduleValidation(`${strings.SCHEDULE_REQUIRED_FIELD}${strings.SCHEDULE_TITLE}`)

      return
    }

    // GAP-MAINT-P0-1 — a km-only schedule (intervalKm set) needs no
    // due date; the mileage leg governs it. Any other schedule still
    // needs a date (the form has no last-service date to derive one
    // from, so a date-less intervalDays schedule would never fire).
    if (!scheduleForm.nextDueDate && intervalKm === undefined) {
      failScheduleValidation(`${strings.SCHEDULE_REQUIRED_FIELD}${strings.NEXT_DUE}`)

      return
    }

    if (intervalDays === undefined && intervalKm === undefined) {
      failScheduleValidation(strings.PLAN_PICK_EVERY)

      return
    }

    if (scheduleForm.intervalDays.trim() && !isIntervalValue(scheduleForm.intervalDays, 3650)) {
      setScheduleMoreOpen(true)
      failScheduleValidation(`${strings.SCHEDULE_INVALID_FIELD}${strings.INTERVAL_DAYS}`)

      return
    }

    if (scheduleForm.intervalKm.trim() && !isIntervalValue(scheduleForm.intervalKm, 1_000_000)) {
      setScheduleMoreOpen(true)
      failScheduleValidation(`${strings.SCHEDULE_INVALID_FIELD}${strings.INTERVAL_KM}`)

      return
    }

    if (!isOdometerValue(scheduleForm.nextDueMileage, true)) {
      setScheduleMoreOpen(true)
      failScheduleValidation(`${strings.SCHEDULE_INVALID_FIELD}${strings.NEXT_MILEAGE}`)

      return
    }

    scheduleSavingRef.current = true
    setScheduleSaving(true)
    setScheduleFormError(false)

    const payload: bookcarsTypes.UpsertMaintenanceSchedulePayload = {

      car: scheduleForm.car,

      title: scheduleForm.title.trim(),

      type: scheduleForm.type,

      category: scheduleForm.category || null,

      nextDueDate: scheduleForm.nextDueDate ? new Date(`${scheduleForm.nextDueDate}T12:00:00`) : undefined,

      intervalDays,

      intervalKm,

      nextDueMileage,

      status: selectedSchedule?._id ? scheduleForm.status : bookcarsTypes.MaintenanceScheduleStatus.Upcoming,
      note: scheduleForm.note.trim(),

    }

    try {
      if (selectedSchedule?._id) {
        await MaintenanceScheduleService.update(selectedSchedule._id, payload)
      } else {
        await MaintenanceScheduleService.create(payload)
      }

      // Re-list: ticking Completed rolls the next schedule forward
      // server-side, and the new alarm must show without a reload.
      setSchedules(await MaintenanceScheduleService.list())

      setScheduleDialogOpen(false)
    } catch (error) {
      setScheduleFormError(true)
      setScheduleFormErrorMessage(apiErrorMessage(error))
    } finally {
      scheduleSavingRef.current = false
      setScheduleSaving(false)
    }
  }


  // Next pass - item 3: the agency's own categories (create / edit /
  // deactivate / delete). A platform admin names the agency in the
  // dialog; an agency user always works in their own agency.
  const openCategoryNew = (forExpenseForm = false) => {
    setCategoryForExpenseForm(forExpenseForm)

    setSelectedCategory(null)

    setCategoryForm({ name: '', color: '', active: true, scope: forExpenseForm && form.car ? (form.car === 'agency' ? 'agency' : 'car') : '' })

    setCategoryFormError(false)

    setCategoryFormErrorMessage('')

    setCategoryDialogOpen(true)
  }


  const openCategoryEdit = (category: bookcarsTypes.MaintenanceCategory) => {
    setCategoryForExpenseForm(false)

    setSelectedCategory(category)

    // System default not yet renamed: edit its visible label.
    setCategoryForm({ name: categoryLabel(category), color: category.color || '', active: category.active, scope: category.scope || '' })

    setCategoryFormError(false)

    setCategoryFormErrorMessage('')

    setCategoryDialogOpen(true)
  }


  const handleCategorySave = async () => {
    if (categorySavingRef.current) {
return
}

    // Duplicate guard: never create (or rename into) a twin.
    const duplicateType = findDuplicateType(
      categories.filter((row) => row._id !== selectedCategory?._id),
      categoryForm.name,
      typeLabel,
    )
    if (duplicateType
      && !(selectedCategory?.systemKey
        && selectedCategory.name === selectedCategory.systemKey
        && categoryForm.name.trim() === categoryLabel(selectedCategory))) {
      setCategoryFormError(true)

      setCategoryFormErrorMessage(strings.TYPE_EXISTS.replace(
        '{name}',
        categoryLabel(duplicateType),
      ))

      return
    }

    if (!categoryForm.name.trim()) {
      setCategoryFormError(true)

      setCategoryFormErrorMessage(strings.CATEGORY_SAVE_ERROR)

      return
    }

    categorySavingRef.current = true
    setCategorySaving(true)
    setCategoryFormError(false)

    try {
      // 26 Dec audit - unrenamed system type: keep the system-key
      // name so the label stays localised (see Manage types dialog).
      const unchangedSystemLabel = selectedCategory?.systemKey
        && selectedCategory.name === selectedCategory.systemKey
        && categoryForm.name.trim() === categoryLabel(selectedCategory)
      const payload: bookcarsTypes.UpsertMaintenanceCategoryPayload = {

        name: unchangedSystemLabel ? selectedCategory.name : categoryForm.name.trim(),

        color: categoryForm.color.trim() || undefined,

        ...(!selectedCategory?.systemKey
          ? { scope: (categoryForm.scope || null) as bookcarsTypes.ExpenseScope | null }
          : {}),

        ...(isAdmin && adminSupplier ? { supplier: adminSupplier } : {}),

      }

      if (selectedCategory?._id) {
        const updated = await MaintenanceCategoryService.update(selectedCategory._id, { ...payload, active: categoryForm.active })

        setCategories((rows) => rows.map((row) => row._id === selectedCategory._id ? updated : row))
      } else {
        const created = await MaintenanceCategoryService.create(payload)

        setCategories((rows) => sortCategories([...rows, created]))
        if (categoryForExpenseForm && created._id) {
          setForm((current) => ({ ...current, category: created._id || '' }))
        }
      }

      setCategoryForExpenseForm(false)
      setCategoryDialogOpen(false)
    } catch (error) {
      setCategoryFormError(true)
      setCategoryFormErrorMessage(apiErrorMessage(error) || strings.CATEGORY_SAVE_ERROR)
    } finally {
      categorySavingRef.current = false
      setCategorySaving(false)
    }
  }


  const handleCategoryDelete = async () => {
    if (deleteBusyRef.current) {
return
}
    if (!categoryDeleteTarget?._id) {
      return
    }

    // GH-36 - a hard delete requires a recorded reason (same as expenses).
    if (deleteReason.trim().length < 3) {
      setDeleteError(true)

      return
    }

    deleteBusyRef.current = true
    setDeleteBusy(true)
    try {
      await MaintenanceCategoryService.remove(categoryDeleteTarget._id, deleteReason.trim())

      setCategories((rows) => rows.filter((row) => row._id !== categoryDeleteTarget._id))

      setCategoryDeleteTarget(null)

      setDeleteReason('')

      setDeleteError(false)
    } catch (error) {
      // Keep the delete dialog open with the reason: the error must
      // be seen where the operator tapped (track B).
      setCompletionFeedback({ severity: 'warning', message: apiErrorMessage(error) || strings.CATEGORY_DELETE_ERROR })
    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }
  }


  const handleScheduleDelete = async () => {
    if (deleteBusyRef.current) {
return
}
    if (!scheduleDeleteTarget?._id) {
return
}

    // GH-09 — a hard delete requires a recorded reason (same as expenses).
    if (deleteReason.trim().length < 3) {
      setDeleteError(true)

      return
    }

    deleteBusyRef.current = true
    setDeleteBusy(true)
    try {
      await MaintenanceScheduleService.remove(scheduleDeleteTarget._id, deleteReason.trim())

      setSchedules((rows) => rows.filter((row) => row._id !== scheduleDeleteTarget._id))

      setScheduleDeleteTarget(null)

      setDeleteReason('')

      setDeleteError(false)
    } catch (error) {
      setCompletionFeedback({ severity: 'warning', message: apiErrorMessage(error) || strings.DELETE_ERROR })
    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }
  }

  // 24 Dec 2026 - completing a job must not silently lose its cost:
  // when no expense is linked yet, open the expense form prefilled
  // from the job (amount left blank - only the garage bill knows it;
  // cancelling records nothing).
  const openExpenseForWorkOrder = (input: {
    workOrderId: string
    car: string
    type: bookcarsTypes.MaintenanceExpenseType
    category?: string
    vendor?: string
    mileage?: number
  }) => {
    const alreadyLinked = expenses.some((expense) => {
      const linkedId = !expense.workOrder ? '' : typeof expense.workOrder === 'string' ? expense.workOrder : expense.workOrder._id || ''
      return linkedId === input.workOrderId
    })
    if (alreadyLinked) {
      return
    }
    setSelected(null)
    setReceiptFile(null)
    expenseKeyRef.current = { fingerprint: '', key: '' }
    setForm({
      ...emptyForm(),
      car: input.car,
      workOrder: input.workOrderId,
      type: input.type,
      category: input.category
        || categories.find((category) => category.systemKey === input.type)?._id
        || '',
      vendor: input.vendor || '',
      mileage: input.mileage === undefined ? '' : String(input.mileage),
    })
    setFormError(false)
    setFormErrorMessage('')
    setExpenseMoreOpen(false)
    setDialogOpen(true)
  }

  // GAP-MAINT-P0-2 — "Complete service": close the work order, record
  // the service date/odometer, complete the schedule and roll the next
  // interval forward, in one server call.
  const openCompleteService = (schedule: bookcarsTypes.MaintenanceSchedule) => {
    setCompleteTarget(schedule)

    // 25 Dec 2026 (simplify) - one fast form: prefill the car's
    // latest odometer so the operator only adjusts what changed.
    const scheduleCarId = typeof schedule.car === 'string' ? schedule.car : schedule.car?._id || ''
    const scheduleCar = cars.find((car) => car._id === scheduleCarId)
    setCompleteForm({ serviceDate: new Date().toISOString().slice(0, 10), odometerKm: scheduleCar?.odometerKm ? String(scheduleCar.odometerKm) : '', workOrderId: '', note: '', cost: '', vendor: '', paidHow: 'unpaid' })

    setCompleteError(false)

    setCompleteErrorMessage('')

    setCompleteCashSession('unknown')
    const supplierId = typeof schedule.supplier === 'string' ? schedule.supplier : schedule.supplier?._id || ''
    void CashService.current(bookcarsTypes.CashAccountType.Cash, supplierId || undefined)
      .then((session) => setCompleteCashSession(session ? 'open' : 'none'))
      .catch(() => setCompleteCashSession('unknown'))
  }

  const handleCompleteService = async () => {
    if (completeSavingRef.current) {
return
}
    if (!completeTarget?._id) {
      return
    }

    const odometerKm = completeForm.odometerKm.trim() === '' ? undefined : (parseStrictNumber(completeForm.odometerKm) ?? Number.NaN)
    if (completeTarget.intervalKm && odometerKm === undefined) {
      setCompleteErrorMessage(strings.ODOMETER_REQUIRED)

      setCompleteError(true)

      return
    }

    if (!isOdometerValue(completeForm.odometerKm, true)) {
      setCompleteErrorMessage(`${strings.SCHEDULE_INVALID_FIELD}${strings.MILEAGE}`)

      setCompleteError(true)

      return
    }

    const cost = completeForm.cost.trim() === '' ? undefined : (parseStrictNumber(completeForm.cost) ?? Number.NaN)
    if (completeForm.cost.trim() !== '' && !isMoneyValue(completeForm.cost)) {
      setCompleteErrorMessage(`${strings.SCHEDULE_INVALID_FIELD}${strings.AMOUNT}`)

      setCompleteError(true)

      return
    }

    if (cost !== undefined && completeForm.paidHow === 'cash' && completeCashSession === 'none') {
      setCompleteErrorMessage(strings.PAYMENT_NO_CASH_SESSION)

      setCompleteError(true)

      return
    }

    completeSavingRef.current = true
    setCompleteSaving(true)
    setCompleteError(false)

    try {
      const result = await MaintenanceScheduleService.completeService(completeTarget._id, {
        workOrderId: completeForm.workOrderId || undefined,
        serviceDate: completeForm.serviceDate ? new Date(`${completeForm.serviceDate}T12:00:00`) : undefined,
        odometerKm,
        note: completeForm.note.trim() || undefined,
      })

      setSchedules((rows) => {
        const updated = rows.map((row) => (row._id === result.schedule._id ? result.schedule : row))
        return result.nextSchedule ? [...updated, result.nextSchedule].sort((a, b) => (a.nextDueDate ? new Date(a.nextDueDate).getTime() : Infinity) - (b.nextDueDate ? new Date(b.nextDueDate).getTime() : Infinity)) : updated
      })

      // A closed work order leaves the open list.
      if (completeForm.workOrderId) {
        setWorkOrders((rows) => rows.map((row) => (row._id === completeForm.workOrderId ? { ...row, status: bookcarsTypes.WorkOrderStatus.Completed, completedAt: result.schedule.lastServiceDate } : row)))
      }

      showCompletionFeedback(completionFeedbackForService(result.nextSchedule))

      const completedWorkOrderId = completeForm.workOrderId
      const completedCar = typeof completeTarget.car === 'string' ? completeTarget.car : completeTarget.car?._id || ''
      const completedType = completeTarget.type

      setCompleteTarget(null)

      // 25 Dec 2026 (simplify) - cost in the same form: one expense,
      // and when paid now one payment through the existing flow, so
      // cash/bank journal count it exactly once. The schedule is
      // already completed and the next one created above; if the
      // money leg fails we open the money form prefilled instead of
      // asking the operator to complete the service again.
      if (cost !== undefined) {
        try {
          // Deterministic key: one cost bill per completed schedule.
          // A retry replays it; a genuinely second bill goes through
          // Add expense with its own key.
          const created = await MaintenanceExpenseService.create({
            car: completedCar || undefined,
            workOrder: completedWorkOrderId || null,
            category: !completeTarget.category ? null : typeof completeTarget.category === 'string' ? completeTarget.category : completeTarget.category._id || null,
            date: completeForm.serviceDate ? new Date(`${completeForm.serviceDate}T12:00:00`) : new Date(),
            type: completedType,
            amount: cost,
            mileage: odometerKm,
            vendor: completeForm.vendor.trim(),
            note: completeForm.note.trim(),
            idempotencyKey: `schedule-complete:${completeTarget._id}`,
          })
          if (created.duplicate) {
            helper.info(strings.ALREADY_RECORDED)
          }
          setExpenses((rows) => (rows.some((row) => row._id === created._id) ? rows : [created, ...rows]))
          if (completeForm.paidHow !== 'unpaid') {
            try {
              const { expense } = await MaintenanceExpenseService.recordPayment(created._id || '', {
                date: completeForm.serviceDate ? new Date(`${completeForm.serviceDate}T12:00:00`) : new Date(),
                amount: cost,
                method: completeForm.paidHow === 'cash' ? bookcarsTypes.RentalPaymentMethod.Cash : bookcarsTypes.RentalPaymentMethod.BankTransfer,
                idempotencyKey: `expense-create-payment:schedule-complete:${completeTarget._id}`,
              })
              setExpenses((rows) => rows.map((row) => row._id === created._id ? expense : row))
            } catch {
              setCompletionFeedback({ severity: 'warning', message: strings.COMPLETE_PAYMENT_FAILED })
              openPayment(created)
            }
          }
        } catch {
          setCompletionFeedback({ severity: 'warning', message: strings.COMPLETE_EXPENSE_FAILED })
          setSelected(null)
          setReceiptFile(null)
          setForm({
            ...emptyForm(),
            car: completedCar,
            workOrder: completedWorkOrderId,
            category: (!completeTarget.category
              ? categories.find((category) => category.systemKey === completedType)?._id || ''
              : typeof completeTarget.category === 'string' ? completeTarget.category : completeTarget.category._id || ''),
            type: completedType,
            amount: String(cost),
            vendor: completeForm.vendor.trim(),
            mileage: odometerKm === undefined ? '' : String(odometerKm),
            note: completeForm.note.trim(),
          })
          setFormError(false)
          setFormErrorMessage('')
          setDialogOpen(true)
        }
      }
      // Cost left empty = no bill (fullproc C): even with a linked
      // work order, do not open an expense form the operator must
      // cancel. A real bill is added with Add expense, linked there.
    } catch (error) {
      setCompleteErrorMessage(apiErrorMessage(error) || strings.COMPLETE_SERVICE_ERROR)
      setCompleteError(true)
    } finally {
      completeSavingRef.current = false
      setCompleteSaving(false)
    }
  }


  const scheduleStatusLabel = (status: bookcarsTypes.MaintenanceScheduleStatus) => {
    switch (status) {
      case bookcarsTypes.MaintenanceScheduleStatus.Due: return strings.DUE

      case bookcarsTypes.MaintenanceScheduleStatus.Overdue: return strings.OVERDUE

      case bookcarsTypes.MaintenanceScheduleStatus.Completed: return strings.COMPLETED

      default: return strings.UPCOMING
    }
  }


  const handleDelete = async () => {
    if (deleteBusyRef.current) {
return
}
    if (!deleteTarget?._id) {
return
}

    // F7 / W3 M-7 — a hard delete requires a recorded reason.
    if (deleteReason.trim().length < 3) {
      setDeleteError(true)

      return
    }

    deleteBusyRef.current = true
    setDeleteBusy(true)
    try {
      await MaintenanceExpenseService.remove(deleteTarget._id, deleteReason.trim())

      setExpenses((rows) => rows.filter((row) => row._id !== deleteTarget._id))

      setDeleteTarget(null)

      setDeleteReason('')

      setDeleteError(false)
    } catch (error) {
      setCompletionFeedback({ severity: 'warning', message: apiErrorMessage(error) || strings.DELETE_ERROR })
    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }
  }


  const workOrderStatusLabel = (status: bookcarsTypes.WorkOrderStatus) => {
    switch (status) {
      case bookcarsTypes.WorkOrderStatus.InProgress: return strings.WO_IN_PROGRESS

      case bookcarsTypes.WorkOrderStatus.Completed: return strings.COMPLETED

      case bookcarsTypes.WorkOrderStatus.Cancelled: return strings.WO_CANCELLED

      default: return strings.WO_SCHEDULED
    }
  }


  const workOrderCarName = (workOrder: bookcarsTypes.MaintenanceWorkOrder) => {
    if (!workOrder.car || typeof workOrder.car === 'string') {
return '—'
}

    return `${workOrder.car.name || '—'}${workOrder.car.licensePlate ? ` · ${workOrder.car.licensePlate}` : ''}`
  }


  const openWorkOrderNew = () => {
    setSelectedWorkOrder(null)

    const defaultCategory = categories.find((category) => category.systemKey === bookcarsTypes.MaintenanceExpenseType.Maintenance && category.active)
    setWorkOrderForm({
      ...emptyWorkOrderForm(''),
      category: defaultCategory?._id || '',
      title: defaultCategory ? categoryLabel(defaultCategory) : '',
    })

    setWorkOrderFormError(false)

    setWorkOrderFormErrorMessage('')

    setWorkOrderDialogOpen(true)
  }


  const openWorkOrderEdit = (workOrder: bookcarsTypes.MaintenanceWorkOrder, complete = false) => {
    setSelectedWorkOrder(workOrder)

    setWorkOrderForm({

      car: typeof workOrder.car === 'string' ? workOrder.car : workOrder.car?._id || '',

      schedule: !workOrder.schedule ? '' : typeof workOrder.schedule === 'string' ? workOrder.schedule : workOrder.schedule._id || '',

      title: workOrder.title,

      type: workOrder.type,

      category: !workOrder.category
        ? categories.find((category) => category.systemKey === workOrder.type)?._id || ''
        : typeof workOrder.category === 'string' ? workOrder.category : workOrder.category._id || '',

      // Complete button in the row (fullproc C): same form, status
      // already Completed - check dates/odometer, Save closes the
      // job + schedule and opens the bill form as before.
      status: complete ? bookcarsTypes.WorkOrderStatus.Completed : workOrder.status,

      scheduledStart: new Date(workOrder.scheduledStart).toISOString().slice(0, 10),

      scheduledEnd: new Date(workOrder.scheduledEnd).toISOString().slice(0, 10),

      odometer: workOrder.odometer === undefined ? '' : String(workOrder.odometer),

      vendor: workOrder.vendor || '',

      note: workOrder.note || '',

    })

    setWorkOrderFormError(false)

    setWorkOrderFormErrorMessage('')

    setWorkOrderDialogOpen(true)
  }


  const handleWorkOrderSave = async () => {
    if (workOrderSavingRef.current) {
return
}
    const odometer = workOrderForm.odometer.trim() ? (parseStrictNumber(workOrderForm.odometer) ?? Number.NaN) : undefined

    const failWorkOrderValidation = (message: string) => {
      setWorkOrderFormError(true)

      setWorkOrderFormErrorMessage(message)
    }

    if (!workOrderForm.car) {
      failWorkOrderValidation(`${strings.WORK_ORDER_REQUIRED_FIELD}${strings.VEHICLE}`)

      return
    }

    if (!workOrderForm.title.trim()) {
      failWorkOrderValidation(`${strings.WORK_ORDER_REQUIRED_FIELD}${strings.WORK_ORDER_TITLE}`)

      return
    }

    if (!workOrderForm.category) {
      failWorkOrderValidation(`${strings.WORK_ORDER_REQUIRED_FIELD}${strings.TYPE}`)

      return
    }

    if (!workOrderForm.scheduledStart || !workOrderForm.scheduledEnd) {
      failWorkOrderValidation(`${strings.WORK_ORDER_REQUIRED_FIELD}${strings.START}`)

      return
    }

    // E2E-A: same-day work orders are valid (end >= start).
    if (!dateRangeValid(workOrderForm.scheduledStart, workOrderForm.scheduledEnd)) {
      failWorkOrderValidation(`${strings.WORK_ORDER_INVALID_FIELD}${strings.END}`)

      return
    }

    if (!isOdometerValue(workOrderForm.odometer, true)) {
      failWorkOrderValidation(`${strings.WORK_ORDER_INVALID_FIELD}${strings.MILEAGE}`)

      return
    }

    workOrderSavingRef.current = true
    setWorkOrderSaving(true)
    setWorkOrderFormError(false)

    const payload: bookcarsTypes.UpsertMaintenanceWorkOrderPayload = {

      car: workOrderForm.car,

      title: workOrderForm.title.trim(),

      type: workOrderForm.type,

      category: workOrderForm.category || null,

      status: workOrderForm.status,

      scheduledStart: new Date(`${workOrderForm.scheduledStart}T12:00:00`),

      scheduledEnd: new Date(`${workOrderForm.scheduledEnd}T12:00:00`),

      odometer,

      vendor: workOrderForm.vendor.trim(),

      note: workOrderForm.note.trim(),

      schedule: workOrderForm.schedule || null,

    }

    try {
      const wasCompleted = selectedWorkOrder?.status === bookcarsTypes.WorkOrderStatus.Completed
      const saved = selectedWorkOrder?._id
        ? await MaintenanceWorkOrderService.update(selectedWorkOrder._id, payload)
        : await MaintenanceWorkOrderService.create(payload)

      // Re-list: the totals (expenseTotal / expenseCount) are computed
      // server-side on list, so the row is refreshed from the server.
      // Schedules too: completing the job closes its schedule and
      // rolls the next alarm forward server-side.
      setWorkOrders(await MaintenanceWorkOrderService.list())
      const refreshedSchedules = await MaintenanceScheduleService.list()
      setSchedules(refreshedSchedules)

      setWorkOrderDialogOpen(false)

      if (!wasCompleted && payload.status === bookcarsTypes.WorkOrderStatus.Completed) {
        showCompletionFeedback(completionFeedbackForWorkOrder(saved, refreshedSchedules))
      }

      if (!wasCompleted && payload.status === bookcarsTypes.WorkOrderStatus.Completed && saved._id) {
        openExpenseForWorkOrder({
          workOrderId: saved._id,
          car: payload.car,
          type: payload.type as bookcarsTypes.MaintenanceExpenseType,
          category: workOrderForm.category,
          vendor: payload.vendor,
          mileage: payload.odometer,
        })
      }
    } catch (error) {
      setWorkOrderFormError(true)
      setWorkOrderFormErrorMessage(apiErrorMessage(error))
    } finally {
      workOrderSavingRef.current = false
      setWorkOrderSaving(false)
    }
  }


  const handleWorkOrderDelete = async () => {
    if (deleteBusyRef.current) {
return
}
    if (!workOrderDeleteTarget?._id) {
return
}

    // GH-09 — a hard delete requires a recorded reason (same as expenses).
    if (deleteReason.trim().length < 3) {
      setDeleteError(true)

      return
    }

    deleteBusyRef.current = true
    setDeleteBusy(true)
    try {
      await MaintenanceWorkOrderService.remove(workOrderDeleteTarget._id, deleteReason.trim())

      setWorkOrders((rows) => rows.filter((row) => row._id !== workOrderDeleteTarget._id))

      setWorkOrderDeleteTarget(null)

      setDeleteReason('')

      setDeleteError(false)
    } catch (error) {
      setCompletionFeedback({ severity: 'warning', message: apiErrorMessage(error) || strings.DELETE_ERROR })
    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }
  }


  const paymentMethodLabel = (method: bookcarsTypes.RentalPaymentMethod) => {
    switch (method) {
      case bookcarsTypes.RentalPaymentMethod.BankTransfer: return strings.BANK_TRANSFER

      case bookcarsTypes.RentalPaymentMethod.Card: return strings.CARD

      case bookcarsTypes.RentalPaymentMethod.Cheque: return strings.CHEQUE

      case bookcarsTypes.RentalPaymentMethod.Other: return strings.OTHER

      default: return strings.CASH
    }
  }


  const checkPaymentCashSession = useCallback(async (expense: bookcarsTypes.MaintenanceExpense) => {
    setPaymentCashSession('unknown')
    setPaymentBankSession('unknown')
    try {
      const session = await CashService.current(bookcarsTypes.CashAccountType.Cash, expenseSupplierId(expense) || undefined)
      setPaymentCashSession(session?._id ? 'open' : 'none')
    } catch {
      setPaymentCashSession('unknown')
    }
    try {
      const bankSession = await CashService.current(bookcarsTypes.CashAccountType.Bank, expenseSupplierId(expense) || undefined)
      setPaymentBankSession(bankSession?._id ? 'open' : 'none')
    } catch {
      setPaymentBankSession('unknown')
    }
  }, [])

  const openPayment = (expense: bookcarsTypes.MaintenanceExpense) => {
    const remaining = paymentRemainingOf(expense)
    if (remaining <= 0) {
      return
    }
    setPaymentTarget(expense)

    // Prefill the remaining amount: typing the full expense amount on
    // a partially-paid expense was an overpay 409 waiting to happen.
    setPaymentForm({ ...emptyPaymentForm(), amount: String(remaining) })

    setPaymentError(false)

    setPaymentErrorMessage('')

    paymentKeyRef.current = { fingerprint: '', key: '' }

    void checkPaymentCashSession(expense)
  }


  const handlePaymentSave = async () => {
    if (!paymentTarget?._id || paymentSavingRef.current) {
      return
    }

    const amount = parseStrictNumber(paymentForm.amount) ?? Number.NaN
    const remaining = paymentRemainingOf(paymentTarget)

    if (remaining <= 0) {
      setPaymentError(true)
      setPaymentErrorMessage(strings.PAYMENT_ALREADY_PAID)
      return
    }

    if (!paymentForm.date || !isMoneyValue(paymentForm.amount)) {
      setPaymentError(true)
      setPaymentErrorMessage('')
      return
    }

    if (amount > remaining + 0.005) {
      setPaymentError(true)
      setPaymentErrorMessage(strings.PAYMENT_OVER_REMAINING.replace('{remaining}', formatAmount(remaining)))
      return
    }

    if (paymentForm.method === bookcarsTypes.RentalPaymentMethod.Cash && paymentCashSession === 'none') {
      setPaymentError(true)
      setPaymentErrorMessage(strings.PAYMENT_NO_CASH_SESSION)
      return
    }

    // 26 Dec 2026 (adjusted C): Pay is money + method only; the
    // paper is handled separately in the car detail (delete old,
    // add new, edit expiry there).
    const payload = {
      date: new Date(`${paymentForm.date}T12:00:00`),
      amount,
      method: paymentForm.method,
      reference: paymentForm.reference.trim() || undefined,
      note: paymentForm.note.trim() || undefined,
    }
    const fingerprint = JSON.stringify({ expense: paymentTarget._id, ...payload })
    if (paymentKeyRef.current.fingerprint !== fingerprint || !paymentKeyRef.current.key) {
      paymentKeyRef.current = { fingerprint, key: globalThis.crypto.randomUUID() }
    }

    paymentSavingRef.current = true
    setPaymentSaving(true)
    setPaymentError(false)
    setPaymentErrorMessage('')

    try {
      const recordAttempt = (confirmDuplicate = false) => MaintenanceExpenseService.recordPayment(paymentTarget._id || '', {
        ...payload,
        idempotencyKey: paymentKeyRef.current.key,
        ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
      })
      let expense: bookcarsTypes.MaintenanceExpense
      try {
        expense = (await recordAttempt()).expense
      } catch (attemptError) {
        const detail = apiErrorMessage(attemptError)
        const code = (attemptError as { response?: { data?: { code?: unknown } } })?.response?.data?.code
        if ((code === 'NATURAL_DUPLICATE_SUSPECTED' || detail.includes('NATURAL_DUPLICATE_SUSPECTED'))
          && globalThis.confirm(detail.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, ''))) {
          expense = (await recordAttempt(true)).expense
        } else {
          throw attemptError
        }
      }

      setExpenses((rows) => rows.map((row) => row._id === paymentTarget._id ? expense : row))

      setPaymentTarget(null)
    } catch (error) {
      const detail = apiErrorMessage(error)
      const code = (error as { response?: { data?: { code?: unknown } } })?.response?.data?.code
      const refusal = typeof code === 'string' ? code : detail
      // Refresh after a refusal: the row on screen may be stale
      // (already paid / partially paid elsewhere, session closed), and
      // a stale dialog must not invite the same tap again.
      let freshRemaining = remaining
      try {
        const rows = await MaintenanceExpenseService.list()
        setExpenses(rows || [])
        const fresh = (rows || []).find((row) => row._id === paymentTarget._id)
        if (fresh) {
          setPaymentTarget(fresh)
          freshRemaining = paymentRemainingOf(fresh)
          if (freshRemaining > 0 && Number(paymentForm.amount) > freshRemaining) {
            setPaymentForm((current) => ({ ...current, amount: String(freshRemaining) }))
          }
          void checkPaymentCashSession(fresh)
        }
      } catch {
        // Keep the refusal message; the list reload is best-effort.
      }

      setPaymentError(true)
      if (refusal.includes('EXPENSE_OVERPAY')) {
        setPaymentErrorMessage(freshRemaining <= 0
          ? strings.PAYMENT_ALREADY_PAID
          : strings.PAYMENT_OVER_REMAINING.replace('{remaining}', formatAmount(freshRemaining)))
      } else if (refusal.includes('EXPENSE_NO_CASH_SESSION') || detail.includes('No cash session is open')) {
        setPaymentCashSession('none')
        setPaymentErrorMessage(strings.PAYMENT_NO_CASH_SESSION)
      } else if (refusal.includes('EXPENSE_PAYMENT_IDEMPOTENCY_MISMATCH')) {
        paymentKeyRef.current = { fingerprint: '', key: '' }
        setPaymentErrorMessage(strings.PAYMENT_SAVE_ERROR)
      } else {
        // Strip a raw CODE: prefix; never show the operator a code.
        setPaymentErrorMessage(detail.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, ''))
      }
    } finally {
      paymentSavingRef.current = false
      setPaymentSaving(false)
    }
  }


  // 24 Dec 2026 (Track B) — payments of one expense, with reversal:
  // the correction path for a wrong payment (the expense itself can
  // never be deleted once payments exist).
  const openPayments = async (expense: bookcarsTypes.MaintenanceExpense) => {
    setPaymentsTarget(expense)
    setPaymentRows([])
    setReverseTarget(null)
    setReverseReason('')
    setReverseError('')
    setPaymentsLoading(true)
    try {
      setPaymentRows(await MaintenanceExpenseService.listPayments(expense._id || ''))
    } catch (error) {
      helper.error(error)
    } finally {
      setPaymentsLoading(false)
    }
  }

  const handleReversePayment = async () => {
    if (reverseBusyRef.current || !paymentsTarget?._id || !reverseTarget?._id) {
      return
    }
    if (reverseReason.trim().length < 3) {
      setReverseError(strings.DELETE_REASON_REQUIRED)
      return
    }
    reverseBusyRef.current = true
    setReverseBusy(true)
    setReverseError('')
    try {
      const { expense } = await MaintenanceExpenseService.reversePayment(paymentsTarget._id, reverseTarget._id, reverseReason.trim())
      setExpenses((rows) => rows.map((row) => row._id === paymentsTarget._id ? expense : row))
      setPaymentsTarget(expense)
      setPaymentRows(await MaintenanceExpenseService.listPayments(paymentsTarget._id))
      setReverseTarget(null)
      setReverseReason('')
      await loadUnlinkedPayments()
    } catch (error) {
      setReverseError(apiErrorMessage(error) || strings.REVERSE_ERROR)
    } finally {
      reverseBusyRef.current = false
      setReverseBusy(false)
    }
  }

  const openHistory = async (expense: bookcarsTypes.MaintenanceExpense) => {
    setHistoryTarget(expense)

    setHistoryRows([])

    setHistoryLoading(true)

    try {
      setHistoryRows(await MaintenanceExpenseService.listAudit(expense._id || ''))
    } catch (error) {
      helper.error(error)
    } finally {
      setHistoryLoading(false)
    }
  }


  const auditActionLabel = (action: bookcarsTypes.MaintenanceExpenseAuditAction) => {
    switch (action) {
      case bookcarsTypes.MaintenanceExpenseAuditAction.Updated: return strings.AUDIT_UPDATED

      case bookcarsTypes.MaintenanceExpenseAuditAction.Deleted: return strings.AUDIT_DELETED

      default: return strings.AUDIT_CREATED
    }
  }


  const setField = (key: keyof ExpenseForm) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm((current) => ({ ...current, [key]: event.target.value }))
  }

  // GAP-MAINT-P0-2 — open work orders for the car of the schedule
  // being completed, offered as the optional linked work order.
  const completeCarId = completeTarget ? (typeof completeTarget.car === 'string' ? completeTarget.car : completeTarget.car?._id || '') : ''
  const completeWorkOrders = completeTarget ? workOrders.filter((workOrder) => {
    const carId = typeof workOrder.car === 'string' ? workOrder.car : workOrder.car?._id || ''
    return carId === completeCarId && workOrder.status !== bookcarsTypes.WorkOrderStatus.Completed && workOrder.status !== bookcarsTypes.WorkOrderStatus.Cancelled
  }) : []


  return (

    <Layout strict onLoad={onLoad}>

      {maintenanceDenied ? <AccessDenied /> : (

      <div className="agency-maintenance">

        <div className="agency-maintenance__heading">

          <div>

            <Typography component="h1" className="agency-maintenance__title">{canReadExpenses ? simpleStrings.EXPENSES : strings.TITLE}<HelpIcon text={`${strings.HELP_EXPENSE_FORM} ${helpStrings.HELP_EXPENSE_PAID}`} /></Typography>

            <Typography className="agency-maintenance__subtitle">{canReadExpenses ? simpleStrings.EXPENSES_SUBTITLE : strings.SUBTITLE}</Typography>

            <p className="agency-maintenance__memory-line">{strings.GUIDE_MEMORY_LINE}</p>

          </div>

          {canManageExpenses && (
            <span className="agency-maintenance__top-actions">
              {/* ONE add door on the whole page (27 Dec dedup):
                  scope follows the tab, car follows the expanded
                  car; the wizard asks the kind. Work schedules are
                  added in their own accordion on To pay. */}
              <Button variant="contained" startIcon={<AddRoundedIcon />} className="agency-maintenance__action" onClick={() => setWizardInitial(tab === 'cars' ? { scope: 'car', carId: expandedCarId } : { scope: 'agency' })}>
                {simpleStrings.ADD_EXPENSE}
              </Button>
            </span>
          )}

        </div>


        {loadError && <Alert severity="error" className="agency-maintenance__alert" action={<Button color="inherit" size="small" onClick={() => void onLoad(UserService.getCurrentUser() || undefined)}>{feedbackStrings.RETRY}</Button>}>{strings.LOAD_ERROR}</Alert>}
        {carsPartial && <Alert severity="warning" className="agency-maintenance__alert">{dashboardStrings.PARTIAL_DATA}</Alert>}

        {completionFeedback && <Alert severity={completionFeedback.severity} className="agency-maintenance__alert" aria-live="polite" onClose={() => setCompletionFeedback(null)}>{completionFeedback.message}</Alert>}


        {savedNotice && <Alert severity="success" className="agency-maintenance__alert" aria-live="polite" onClose={() => setSavedNotice('')}>{savedNotice}</Alert>}

        {canReadExpenses && (
          <div className="agency-maintenance__tabs" role="tablist" aria-label={simpleStrings.EXPENSES}>
            {([
              ['to-pay', simpleStrings.TAB_TO_PAY],
              ['cars', simpleStrings.TAB_CARS],
              ['agency', simpleStrings.TAB_AGENCY],
              ['history', simpleStrings.TAB_HISTORY],
            ] as const).map(([value, label]) => (
              <Chip
                key={value}
                role="tab"
                aria-selected={tab === value}
                label={label}
                color={tab === value ? 'primary' : 'default'}
                variant={tab === value ? 'filled' : 'outlined'}
                onClick={() => setTab(value)}
                sx={{ minHeight: 40 }}
              />
            ))}
          </div>
        )}

        {(!canReadExpenses || tab === 'to-pay') && (<>
        {/* 25 Dec 2026 (simplify) - recurrent work first: what is due
            now, one Complete button, one form, next created auto. */}
        <section className="agency-maintenance__panel" aria-label={strings.DUE_NOW}>
          <div className="agency-maintenance__section-heading">
            <Typography component="h2">{strings.DUE_NOW}</Typography>
          </div>
          <p className="agency-maintenance__door-help">{strings.DOOR_DUE_HELP}</p>
          {loading ? (
            <div className="agency-maintenance__skeletons" aria-busy="true" aria-live="polite" aria-label={strings.LOADING}><Skeleton height={52} /><Skeleton height={52} /></div>
          ) : loadError ? null : (() => {
            const dueSchedules = schedules
              .filter((schedule) => schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue || schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Due)
              .sort((a, b) => {
                const rank = (row: bookcarsTypes.MaintenanceSchedule) => row.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue ? 0 : 1
                if (rank(a) !== rank(b)) {
return rank(a) - rank(b)
}
                const at = a.nextDueDate ? new Date(a.nextDueDate).getTime() : Infinity
                const bt = b.nextDueDate ? new Date(b.nextDueDate).getTime() : Infinity
                return at - bt
              })
            // One pay door: due-readers get unpaid Fixed one-offs
            // inside the backend To-pay list (source 'expense').
            // Only a role with no due read (Mechanic) keeps this
            // list, or its unpaid one-offs would be invisible.
            const billsToPay = canReadExpenses && !canReadReports ? unpaidOneOffs(expenses) : []
            if (dueSchedules.length === 0 && billsToPay.length === 0) {
              return <div className="agency-maintenance__empty agency-maintenance__empty--line">{strings.DUE_NOW_EMPTY}</div>
            }
            return (<>
              {dueSchedules.length > 0 && <Typography component="h3" className="agency-maintenance__door-sub">{strings.WORK_DUE} · {dueSchedules.length}</Typography>}
              {dueSchedules.map((schedule) => (
              <MoneyCard
                key={schedule._id}
                title={schedule.title}
                statusLabel={scheduleStatusLabel(schedule.status)}
                status="unpaid"
                date={schedule.nextDueDate ? `${strings.NEXT_DUE}: ${formatDate(schedule.nextDueDate)}` : undefined}
                pairs={schedule.dueSoonByMileage && schedule.kmUntilDue !== undefined && schedule.kmUntilDue !== null
                  ? [{ label: strings.MILEAGE, value: `${new Intl.NumberFormat(uiLocale()).format(schedule.kmUntilDue)} km` }]
                  : []}
                linked={<bdi dir="ltr">{!schedule.car || typeof schedule.car === 'string' ? '—' : `${schedule.car.name || '—'}${schedule.car.licensePlate ? ` · ${schedule.car.licensePlate}` : ''}`}</bdi>}
                primaryLabel={canManageExpenses ? strings.COMPLETE_SERVICE : undefined}
                onPrimary={canManageExpenses ? () => openCompleteService(schedule) : undefined}
              />
              ))}
              {billsToPay.length > 0 && <Typography component="h3" className="agency-maintenance__door-sub">{simpleStrings.ONE_OFFS_TO_PAY} · {billsToPay.length}</Typography>}
              {billsToPay.map((expense) => (
                <MoneyCard
                  key={expense._id}
                  title={expenseCategoryLabel(expense, categories)}
                  statusLabel={paymentStatusLabel(paymentStatusOf(expense))}
                  status="unpaid"
                  date={formatDate(expense.date)}
                  pairs={[{ label: strings.AMOUNT, value: formatAmount(expense.amount) }]}
                  linked={<bdi dir="ltr">{carName(expense)}</bdi>}
                  money={formatAmount(paymentRemainingOf(expense))}
                  moneyLabel={strings.PAYMENT_REMAINING.replace('{amount}', '').trim() || strings.AMOUNT}
                  primaryLabel={canManageExpenses ? strings.RECORD_PAYMENT : undefined}
                  onPrimary={canManageExpenses ? () => openPayment(expense) : undefined}
                />
              ))}
            </>)
          })()}
          {canManageExpenses && unlinkedPayments.length > 0 && (
            <Alert severity="warning" className="agency-maintenance__alert agency-maintenance__alert--inline" action={<Button color="inherit" size="small" component="a" href="/caisse">{strings.FIX_IN_CASH_JOURNAL}</Button>}>
              {strings.UNLINKED_ALERT.replace('{count}', String(unlinkedPayments.length))}
            </Alert>
          )}
        </section>

        {canReadReports && <RecurringObligations cars={cars} suppliers={isAdmin ? suppliers : undefined} canManage={canManageExpenses} canSeeCredit={isAdmin || canManageCategories} onPaid={() => void onLoad(UserService.getCurrentUser() || undefined)} />}
        </>)}

        {canReadExpenses && tab === 'cars' && (
          <section className="agency-maintenance__panel" aria-label={simpleStrings.TAB_CARS}>
            <div className="agency-maintenance__section-heading">
              <Typography component="h2">{simpleStrings.TAB_CARS}</Typography>
            </div>
            <p className="agency-maintenance__door-help">{simpleStrings.CARS_EXPENSES_HELP}</p>
            {cars.length === 0 ? (
              <div className="agency-maintenance__starter">
                <p className="agency-maintenance__hint">{simpleStrings.NO_CARS}</p>
                <Button variant="contained" component={Link} to="/create-car">{simpleStrings.ADD_CAR}</Button>
              </div>
            ) : cars.map((car) => (
              <div key={car._id}>
                <div className="agency-maintenance__expense-row">
                  <div>
                    <strong><bdi dir="ltr">{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</bdi></strong>
                  </div>
                  <Button
                    className="agency-maintenance__recurring-action"
                    aria-expanded={expandedCarId === car._id}
                    onClick={() => setExpandedCarId(expandedCarId === car._id ? '' : car._id)}
                  >
                    {simpleStrings.PAPERS_AND_EXPENSES}
                  </Button>
                </div>
                {expandedCarId === car._id && (
                  <CarExpensesSection
                    car={car}
                    supplier={typeof car.supplier === 'string' ? car.supplier : car.supplier?._id}
                    canSeeCredit={isAdmin || canManageCategories}
                    fixedOnly={!canReadReports}
                  />
                )}
              </div>
            ))}
          </section>
        )}

        {canReadExpenses && tab === 'agency' && (
          <section className="agency-maintenance__panel" aria-label={simpleStrings.AGENCY_EXPENSES}>
            <div className="agency-maintenance__section-heading">
              <Typography component="h2">{simpleStrings.AGENCY_EXPENSES}</Typography>
            </div>
            <p className="agency-maintenance__door-help">{simpleStrings.AGENCY_EXPENSES_HELP}</p>
            {!(isAdmin || canManageCategories) && <p className="agency-maintenance__door-help">{simpleStrings.CREDIT_HIDDEN_NOTE}</p>}
            <CarExpensesSection
              supplier={isAdmin && suppliers.length === 1 ? suppliers[0]._id : undefined}
              canSeeCredit={isAdmin || canManageCategories}
              fixedOnly={!canReadReports}
            />
          </section>
        )}


        {canReadExpenses && tab === 'history' && (<>
        <section className="agency-maintenance__panel" aria-label={strings.REPAIRS_HISTORY}>
          <div className="agency-maintenance__section-heading">
            <Typography component="h2">{strings.REPAIRS_HISTORY}</Typography>
            <span className="agency-maintenance__chips" role="group" aria-label={strings.REPAIRS_HISTORY}>
              <Chip label={strings.FILTER_ALL} color={billFilter === 'all' ? 'primary' : 'default'} variant={billFilter === 'all' ? 'filled' : 'outlined'} onClick={() => setBillFilter('all')} />
              <Chip label={strings.FILTER_PAID} color={billFilter === 'paid' ? 'primary' : 'default'} variant={billFilter === 'paid' ? 'filled' : 'outlined'} onClick={() => setBillFilter('paid')} />
            </span>
          </div>
          <p className="agency-maintenance__door-help">{strings.DOOR_HISTORY_HELP}</p>
          <div className="agency-maintenance__toolbar">

            <TextField size="small" label={strings.SEARCH} value={keyword} onChange={(event) => setKeyword(event.target.value)} />

            <TextField size="small" select label={strings.CATEGORY} value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>

              <MenuItem value="">{strings.ALL_CATEGORIES}</MenuItem>

              {sortCategories(categories).map((category) => <MenuItem value={category._id} key={category._id}>{categoryLabel(category)}{category.active ? '' : ` — ${strings.CATEGORY_ARCHIVED}`}</MenuItem>)}

            </TextField>

          </div>

          {loading ? (
            <div className="agency-maintenance__skeletons" aria-busy="true" aria-live="polite" aria-label={strings.LOADING}><Skeleton height={52} /><Skeleton height={52} /><Skeleton height={52} /></div>
          ) : loadError && expenses.length === 0 ? null : filtered.length === 0 ? (
            expenses.length === 0
              ? <div className="agency-maintenance__empty"><BuildRoundedIcon /><p>{strings.EMPTY}</p></div>
              : <div className="agency-maintenance__empty"><p>{strings.SEARCH_EMPTY}</p><Button size="small" onClick={() => {
 setKeyword(''); setCategoryFilter(''); setBillFilter('all')
}}>{strings.CLEAR_FILTERS}</Button></div>
          ) : filtered.map((expense) => {
            const remaining = paymentRemainingOf(expense)
            return (
              <MoneyCard
                key={expense._id}
                title={expenseCategoryLabel(expense, categories)}
                statusLabel={paymentStatusLabel(paymentStatusOf(expense))}
                status={remaining <= 0 ? 'paid' : 'unpaid'}
                date={formatDate(expense.date)}
                pairs={[
                  { label: strings.VENDOR, value: expense.vendor || expense.note || '—' },
                  ...(expense.mileage ? [{ label: strings.MILEAGE, value: `${new Intl.NumberFormat(uiLocale()).format(expense.mileage)} km` }] : []),
                  ...(remaining > 0 ? [{ label: strings.AMOUNT, value: formatAmount(expense.amount) }] : []),
                ]}
                linked={<bdi dir="ltr">{carName(expense)}</bdi>}
                money={formatAmount(remaining > 0 ? remaining : expense.amount)}
                moneyLabel={remaining > 0 ? strings.PAYMENT_REMAINING.replace('{amount}', '').trim() : strings.AMOUNT}
                primaryLabel={canManageExpenses ? (remaining > 0 ? strings.RECORD_PAYMENT : strings.EDIT) : undefined}
                onPrimary={canManageExpenses ? () => (remaining > 0 ? openPayment(expense) : openEdit(expense)) : undefined}
                actions={canManageExpenses ? (
                  <IconButton size="small" aria-label={strings.ACTIONS} onClick={(event) => setRowMenu({ anchor: event.currentTarget, expense })} sx={{ width: 44, height: 44 }}><MoreVertRoundedIcon /></IconButton>
                ) : undefined}
              />
            )
          })}
        </section>

        </>)}

        {(!canReadExpenses || tab === 'to-pay') && (
        <Accordion className="agency-maintenance__panel agency-maintenance__door-collapse" disableGutters elevation={0}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
            <Typography component="h2">{strings.ALL_RECURRENT_SETUP} · {schedules.filter((schedule) => schedule.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed).length}</Typography>
          </AccordionSummary>
          <AccordionDetails className="agency-maintenance__collapse-body">
          <p className="agency-maintenance__door-help">{strings.DOOR_WORK_HELP}</p>
          {canManageExpenses && (
            <div className="agency-maintenance__collapse-actions">
              <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={openScheduleNew} disabled={cars.length === 0}>{strings.ADD_SCHEDULE}</Button>
            </div>
          )}

          {(() => {
            // Active alarms only (fullproc C): completed history grew
            // this list forever and hid the live alarms. The next
            // alarm created on completion is what the operator checks.
            const activeSchedules = schedules.filter((schedule) => schedule.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed)
            if (loading) {
              return <div className="agency-maintenance__skeletons" aria-busy="true" aria-label={strings.LOADING}><Skeleton height={52} /></div>
            }
            if (activeSchedules.length === 0) {
              return <div className="agency-maintenance__empty agency-maintenance__empty--line">{strings.NO_SCHEDULES}</div>
            }
            return activeSchedules.map((schedule) => {
              const dueKm = schedule.effectiveNextDueMileage ?? schedule.nextDueMileage
              return (
                <MoneyCard
                  key={schedule._id}
                  title={schedule.title}
                  statusLabel={scheduleStatusLabel(schedule.status)}
                  status={schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue || schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Due ? 'unpaid' : 'neutral'}
                  date={schedule.nextDueDate ? `${strings.NEXT_DUE}: ${formatDate(schedule.nextDueDate)}` : undefined}
                  pairs={[
                    ...(dueKm ? [{ label: strings.NEXT_MILEAGE, value: `${new Intl.NumberFormat(uiLocale()).format(dueKm)} km` }] : []),
                    ...(schedule.dueSoonByMileage && schedule.kmUntilDue !== undefined && schedule.kmUntilDue !== null
                      ? [{ label: strings.MILEAGE, value: `${new Intl.NumberFormat(uiLocale()).format(schedule.kmUntilDue)} km` }] : []),
                  ]}
                  linked={<bdi dir="ltr">{!schedule.car || typeof schedule.car === 'string' ? '—' : `${schedule.car.name || '—'}${schedule.car.licensePlate ? ` · ${schedule.car.licensePlate}` : ''}`}</bdi>}
                  primaryLabel={canManageExpenses ? strings.EDIT : undefined}
                  onPrimary={canManageExpenses ? () => openScheduleEdit(schedule) : undefined}
                  actions={canManageExpenses && canDeleteSchedule ? (
                    <IconButton size="small" color="error" aria-label={strings.DELETE} sx={{ width: 44, height: 44 }} onClick={() => {
                      setScheduleDeleteTarget(schedule); setDeleteReason(''); setDeleteError(false)
                    }}><DeleteOutlineRoundedIcon /></IconButton>
                  ) : undefined}
                />
              )
            })
          })()}
          </AccordionDetails>
        </Accordion>
        )}

        {canReadExpenses && tab === 'to-pay' && (<>
        <Accordion className="agency-maintenance__panel agency-maintenance__door-collapse" disableGutters elevation={0}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
            <Typography component="h2">{strings.WORK_ORDERS} · {workOrders.length}</Typography>
          </AccordionSummary>
          <AccordionDetails className="agency-maintenance__collapse-body">
          <p className="agency-maintenance__hint">{strings.GARAGE_JOBS_HINT}</p>

          {canManageExpenses && <div className="agency-maintenance__collapse-actions">
            <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={openWorkOrderNew} disabled={cars.length === 0}>{strings.ADD_WORK_ORDER}</Button>
          </div>}

          {loading ? <div className="agency-maintenance__skeletons" aria-busy="true" aria-live="polite" aria-label={strings.LOADING}><Skeleton height={52} /></div> : workOrders.length === 0 ? <div className="agency-maintenance__empty agency-maintenance__empty--line">{strings.NO_WORK_ORDERS}</div> : workOrders.map((workOrder) => {
            const open = workOrder.status !== bookcarsTypes.WorkOrderStatus.Completed && workOrder.status !== bookcarsTypes.WorkOrderStatus.Cancelled
            return (
              <MoneyCard
                key={workOrder._id}
                title={workOrder.title}
                statusLabel={`${workOrderStatusLabel(workOrder.status)}${workOrder.stale ? ` · ${strings.STALE}` : ''}`}
                status={open ? 'unpaid' : 'neutral'}
                date={<bdi dir="ltr">{formatDate(workOrder.scheduledStart)} → {formatDate(workOrder.scheduledEnd)}</bdi>}
                pairs={[{ label: strings.LINKED_EXPENSES, value: String(workOrder.expenseCount || 0) }]}
                linked={<bdi dir="ltr">{workOrderCarName(workOrder)}</bdi>}
                money={formatAmount(workOrder.expenseTotal || 0)}
                moneyLabel={strings.LINKED_EXPENSES}
                primaryLabel={canManageExpenses ? (open ? strings.COMPLETE_JOB : strings.EDIT) : undefined}
                onPrimary={canManageExpenses ? () => openWorkOrderEdit(workOrder, open) : undefined}
                actions={canManageExpenses ? (<>
                  {open && (
                    <IconButton size="small" aria-label={strings.EDIT} onClick={() => openWorkOrderEdit(workOrder)} sx={{ width: 44, height: 44 }}><EditRoundedIcon /></IconButton>
                  )}
                  <IconButton size="small" color="error" aria-label={strings.DELETE} disabled={(workOrder.expenseCount || 0) > 0} title={(workOrder.expenseCount || 0) > 0 ? strings.DELETE_BLOCKED_LINKED : undefined} sx={{ width: 44, height: 44 }} onClick={() => {
                    setWorkOrderDeleteTarget(workOrder); setDeleteReason(''); setDeleteError(false)
                  }}><DeleteOutlineRoundedIcon /></IconButton>
                </>) : undefined}
              />
            )
          })}
          </AccordionDetails>
        </Accordion>
        </>)}
        {canReadExpenses && tab === 'history' && (<>
        <Accordion className="agency-maintenance__panel agency-maintenance__door-collapse" disableGutters elevation={0}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
            <Typography component="h2">{strings.CATEGORIES} · {categories.length}</Typography>
          </AccordionSummary>
          <AccordionDetails className="agency-maintenance__collapse-body">
        <section aria-label={strings.CATEGORIES}>

          <div className="agency-maintenance__section-heading">

            <Typography component="h3">{strings.CATEGORIES}<HelpIcon text={strings.HELP_CATEGORY} /></Typography>
            {canManageCategories && <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={() => openCategoryNew()}>{strings.ADD_CATEGORY}</Button>}

          </div>

          {loading ? <div className="agency-maintenance__skeletons" aria-busy="true" aria-live="polite" aria-label={strings.LOADING}><Skeleton height={52} /></div> : categories.length === 0 ? <div className="agency-maintenance__empty agency-maintenance__empty--line">{strings.NO_CATEGORIES}</div> : sortCategories(categories).map((category) => (
            <MoneyCard
              key={category._id}
              title={<><span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: category.color || '#9e9e9e', marginInlineEnd: 8 }} />{categoryLabel(category)}</>}
              statusLabel={category.active ? undefined : strings.CATEGORY_ARCHIVED}
              status="neutral"
              primaryLabel={canManageCategories ? strings.EDIT : undefined}
              onPrimary={canManageCategories ? () => openCategoryEdit(category) : undefined}
              actions={canManageCategories && !category.systemKey ? (
                <IconButton size="small" color="error" aria-label={strings.DELETE} sx={{ width: 44, height: 44 }} onClick={() => {
                  setCategoryDeleteTarget(category); setDeleteReason(''); setDeleteError(false)
                }}><DeleteOutlineRoundedIcon /></IconButton>
              ) : undefined}
            />
          ))}
        </section>

          </AccordionDetails>
        </Accordion>
        </>)}
      </div>

      )}


      <AddExpenseWizard
        open={!!wizardInitial}
        onClose={() => setWizardInitial(null)}
        cars={cars}
        suppliers={isAdmin ? suppliers : undefined}
        initial={wizardInitial || undefined}
        canSeeCredit={isAdmin || canManageCategories}
        canSeeRecurrent={canReadReports}
        onSaved={() => {
          setSavedNotice(simpleStrings.SAVED)
          setTab('to-pay')
          void onLoad(UserService.getCurrentUser() || undefined)
        }}
      />

      <Menu anchorEl={rowMenu?.anchor || null} open={!!rowMenu} onClose={() => setRowMenu(null)}>
        <MenuItem onClick={() => {
 if (rowMenu) {
void openPayments(rowMenu.expense)
} setRowMenu(null)
}}>{strings.EXPENSE_PAYMENTS}</MenuItem>
        <MenuItem onClick={() => {
 if (rowMenu) {
void openHistory(rowMenu.expense)
} setRowMenu(null)
}}>{strings.HISTORY}</MenuItem>
        <MenuItem onClick={() => {
 if (rowMenu) {
openEdit(rowMenu.expense)
} setRowMenu(null)
}}>{strings.EDIT}</MenuItem>
        <MenuItem disabled={(rowMenu?.expense.paidAmount ?? 0) > 0} onClick={() => {
 if (rowMenu) {
 setDeleteTarget(rowMenu.expense); setDeleteReason(''); setDeleteError(false)
} setRowMenu(null)
}}>
          {strings.DELETE}{(rowMenu?.expense.paidAmount ?? 0) > 0 ? ` — ${strings.DELETE_BLOCKED_PAID}` : ''}
        </MenuItem>
      </Menu>
      <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} fullWidth maxWidth="sm">

        <DialogTitle>{selected ? strings.EDIT_BILL_TITLE.replace('{identity}', expenseIdentity(selected, categories)) : strings.NEW}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {formError && <Alert severity="error">{formErrorMessage || strings.SAVE_ERROR}</Alert>}

          <TextField select fullWidth required label={strings.VEHICLE} value={form.car} onChange={(event) => {
              const nextCar = event.target.value
              const current = categories.find((row) => row._id === form.category)
              setForm((formState) => ({
                ...formState,
                car: nextCar,
                category: current && nextCar
                  && categoryInScopeKind(current, nextCar === 'agency' ? 'agency' : 'car', 'fixed')
                  ? formState.category
                  : '',
              }))
            }}>
            <MenuItem value="" disabled>{strings.CHOOSE_CAR_OR_AGENCY}</MenuItem>
            <MenuItem value="agency">{strings.GENERAL_EXPENSE}</MenuItem>

            {cars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}

          </TextField>

          <MaintenanceTypeSelect
              categories={categories.filter((category) => (
                category._id === form.category
                || (form.car
                  && categoryInScopeKind(category, form.car === 'agency' ? 'agency' : 'car', 'fixed'))
              ))}
              value={form.category ? `cat:${form.category}` : ''}
              onSelect={(value) => setForm((current) => ({
                ...current,
                category: value.startsWith('cat:') ? value.slice(4) : '',
              }))}
              usualSystemKeys={form.car
                ? USUAL_TYPE_KEYS[form.car === 'agency' ? 'agency' : 'car'].fixed
                : []}
              systemLabel={typeLabel}
              label={strings.CATEGORY}
              required
              canManageTypes={false}
              onAddType={() => openCategoryNew(true)}
            />

          <TextField fullWidth required type="number" label={strings.AMOUNT} value={form.amount} onChange={setField('amount')} inputProps={{ min: 0.01, step: 0.01, max: MAX_MONEY_AMOUNT, inputMode: 'decimal', dir: 'ltr' }} />

          {selected && <Typography variant="body2">{strings.PAYMENT_STATUS}: {paymentStatusLabel(paymentStatusOf(selected))} · {strings.PAID}: {formatAmount(selected.paidAmount ?? 0)}</Typography>}
          {!selected && (
            <div className="agency-maintenance__kind-chips" role="group" aria-label={strings.PAID_HOW}>
              {([
                ['cash', simpleStrings.PAID_CASH_SHORT],
                ['bank', simpleStrings.PAID_BANK_SHORT],
                ['unpaid', simpleStrings.TO_PAY_SHORT],
              ] as const).map(([value, label]) => (
                <Button
                  key={value}
                  variant={form.paidHow === value ? 'contained' : 'outlined'}
                  className="agency-maintenance__kind-chip"
                  aria-pressed={form.paidHow === value}
                  onClick={() => setForm((current) => ({ ...current, paidHow: value }))}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}

          <Button
            variant="text"
            className="agency-maintenance__more-toggle"
            aria-expanded={expenseMoreOpen}
            startIcon={expenseMoreOpen ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
            onClick={() => setExpenseMoreOpen((openNow) => !openNow)}
          >
            {expenseMoreOpen ? simpleStrings.LESS_OPTIONS : simpleStrings.MORE_OPTIONS}
          </Button>

          {expenseMoreOpen && (
            <>
              {isAdmin && !selected && form.car === 'agency' && (
                <TextField select fullWidth required label={strings.AGENCY} value={adminSupplier} onChange={(event) => {
 setAdminSupplier(event.target.value); setForm((current) => ({ ...current, category: '', workOrder: '' }))
}}>
                  {suppliers.map((supplier) => <MenuItem value={supplier._id} key={supplier._id}>{supplier.fullName || supplier.email}</MenuItem>)}
                </TextField>
              )}
              <TextField fullWidth required type="date" label={strings.DATE} value={form.date} onChange={setField('date')} InputLabelProps={{ shrink: true }} />
              <TextField select fullWidth label={strings.WORK_ORDER} value={form.workOrder} onChange={setField('workOrder')}>
                <MenuItem value="">—</MenuItem>
                {workOrders.filter((workOrder) => !form.car || (typeof workOrder.car === 'string' ? workOrder.car === form.car : workOrder.car?._id === form.car)).map((workOrder) => <MenuItem value={workOrder._id} key={workOrder._id}>{workOrder.title}</MenuItem>)}
              </TextField>
              <TextField fullWidth type="number" label={strings.MILEAGE} value={form.mileage} onChange={setField('mileage')} inputProps={{ min: 0, step: 1, inputMode: 'numeric', dir: 'ltr' }} />
              {!selected && <Alert severity="info">{strings.PAPERS_REDIRECT_HINT}</Alert>}
              <TextField fullWidth label={strings.VENDOR} value={form.vendor} onChange={setField('vendor')} inputProps={{ maxLength: 160 }} />
              <input aria-label={strings.RECEIPT} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setReceiptFile(event.target.files?.[0] || null)} />
              <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={form.note} onChange={setField('note')} inputProps={{ maxLength: 1000 }} />
              {selected && <TextField fullWidth label={strings.UPDATE_REASON} value={form.reason} onChange={setField('reason')} inputProps={{ maxLength: 1000 }} />}
            </>
          )}

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions">

          <Button onClick={() => setDialogOpen(false)} disabled={saving}>{strings.CANCEL}</Button>

          <Button variant="contained" onClick={handleSave} disabled={saving || !form.car || !form.category || (isAdmin && !selected && form.car === 'agency' && !adminSupplier)}>{strings.SAVE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={categoryDialogOpen} onClose={() => !categorySaving && setCategoryDialogOpen(false)} fullWidth maxWidth="xs">

        <DialogTitle>{selectedCategory ? strings.EDIT_CATEGORY : strings.NEW_CATEGORY}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {categoryFormError && <Alert severity="error">{categoryFormErrorMessage || strings.CATEGORY_SAVE_ERROR}</Alert>}

          {!selectedCategory && (() => {
            const duplicate = findDuplicateType(categories, categoryForm.name, typeLabel)
            if (!duplicate) {
return null
}
            return (
              <Alert
                severity="info"
                action={categoryForExpenseForm ? (
                  <Button
                    color="inherit"
                    size="small"
                    className="agency-maintenance__recurring-action"
                    onClick={() => {
                      // 26 Dec audit - archived duplicate: reactivate
                      // first, selecting it as-is would be refused.
                      void (async () => {
                        try {
                          const usable = duplicate.active || !duplicate._id
                            ? duplicate
                            : await MaintenanceCategoryService.update(duplicate._id, {
                              name: duplicate.name,
                              active: true,
                            })
                          if (!duplicate.active) {
                            setCategories((rows) => rows.map((row) => (row._id === usable._id ? usable : row)))
                          }
                          setForm((current) => ({ ...current, category: usable._id || '' }))
                          setCategoryForExpenseForm(false)
                          setCategoryDialogOpen(false)
                        } catch (error) {
                          setCategoryFormError(true)
                          setCategoryFormErrorMessage(apiErrorMessage(error) || strings.CATEGORY_SAVE_ERROR)
                        }
                      })()
                    }}
                  >
                    {strings.USE_EXISTING_TYPE.replace('{name}', categoryLabel(duplicate))}
                  </Button>
                ) : undefined}
              >
                {strings.TYPE_EXISTS.replace('{name}', categoryLabel(duplicate))}{duplicate.active ? '' : ` — ${strings.CATEGORY_ARCHIVED}`}
              </Alert>
            )
          })()}

          {isAdmin && (
            <TextField select fullWidth required label={strings.AGENCY} value={adminSupplier} onChange={(event) => setAdminSupplier(event.target.value)}>

              {suppliers.map((supplier) => <MenuItem value={supplier._id} key={supplier._id}>{supplier.fullName || supplier.email}</MenuItem>)}

            </TextField>
          )}

          <TextField fullWidth required label={strings.CATEGORY_NAME} value={categoryForm.name} onChange={(event) => setCategoryForm((current) => ({ ...current, name: event.target.value }))} inputProps={{ maxLength: 100 }} />

          {!selectedCategory?.systemKey && (
            <TextField select fullWidth label={strings.TYPE_SCOPE} value={categoryForm.scope} onChange={(event) => setCategoryForm((current) => ({ ...current, scope: event.target.value }))}>
              <MenuItem value="">{strings.SCOPE_BOTH}</MenuItem>
              <MenuItem value={bookcarsTypes.ExpenseScope.Car}>{strings.SCOPE_CAR}</MenuItem>
              <MenuItem value={bookcarsTypes.ExpenseScope.Agency}>{strings.SCOPE_AGENCY}</MenuItem>
            </TextField>
          )}

          {selectedCategory?.systemKey && <Alert severity="info">{strings.CATEGORY_SYSTEM_HINT}</Alert>}

          {selectedCategory && <FormControlLabel control={<Checkbox checked={categoryForm.active} onChange={(event) => setCategoryForm((current) => ({ ...current, active: event.target.checked }))} />} label={strings.ACTIVE} />}

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions">

          <Button onClick={() => setCategoryDialogOpen(false)} disabled={categorySaving}>{strings.CANCEL}</Button>

          <Button variant="contained" onClick={handleCategorySave} disabled={categorySaving}>{strings.SAVE_SCHEDULE}</Button>

        </DialogActions>

      </Dialog>


      <AddMaintenanceTypeDialog
        open={typeDialogReturn !== null}
        categories={categories}
        systemLabel={typeLabel}
        supplier={isAdmin && adminSupplier ? adminSupplier : undefined}
        scope={bookcarsTypes.ExpenseScope.Car}
        onClose={() => setTypeDialogReturn(null)}
        onCreated={(category) => {
          setCategories((rows) => sortCategories([...rows, category]))
          if (typeDialogReturn === 'schedule') {
            setScheduleForm((current) => ({
              ...current,
              category: category._id || '',
              type: bookcarsTypes.MaintenanceExpenseType.Other,
              title: !current.title.trim()
                || current.title === typeLabel(current.type)
                ? category.name
                : current.title,
            }))
          } else if (typeDialogReturn === 'workOrder') {
            setWorkOrderForm((current) => ({
              ...current,
              category: category._id || '',
              type: bookcarsTypes.MaintenanceExpenseType.Other,
              title: !current.title.trim()
                || current.title === typeLabel(current.type)
                ? category.name
                : current.title,
            }))
          }
          setTypeDialogReturn(null)
        }}
        onUseExisting={(category) => {
          if (typeDialogReturn === 'schedule') {
            setScheduleForm((current) => ({
              ...current,
              category: category._id || '',
              type: category.systemKey || bookcarsTypes.MaintenanceExpenseType.Other,
            }))
          } else if (typeDialogReturn === 'workOrder') {
            setWorkOrderForm((current) => ({
              ...current,
              category: category._id || '',
              type: category.systemKey || bookcarsTypes.MaintenanceExpenseType.Other,
            }))
          }
          setTypeDialogReturn(null)
        }}
      />
      <Dialog open={!!categoryDeleteTarget} onClose={() => setCategoryDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent><Typography>{categoryDeleteTarget ? categoryLabel(categoryDeleteTarget) : ''}</Typography>{strings.DELETE_CATEGORY_CONFIRM}<TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} /></DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions">

          <Button onClick={() => setCategoryDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleCategoryDelete} disabled={deleteBusy || deleteReason.trim().length < 3}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={scheduleDialogOpen} onClose={() => !scheduleSaving && setScheduleDialogOpen(false)} fullWidth maxWidth="sm">

        <DialogTitle>{selectedSchedule ? strings.EDIT_SCHEDULE : strings.NEW_SCHEDULE}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {scheduleFormError && <Alert severity="error">{scheduleFormErrorMessage || strings.SCHEDULE_SAVE_ERROR}</Alert>}

          {/* Car-Pro shape: vehicle, what job, every how much.
              Title, full type list, next-due date/km, custom
              interval and note live under More options. */}
          <TextField select fullWidth required label={strings.VEHICLE} value={scheduleForm.car} onChange={(event) => {
            const carId = event.target.value
            const car = cars.find((row) => row._id === carId)
            setScheduleForm((current) => {
              const intervalKm = Number(current.intervalKm)
              const nextDueMileage = !scheduleDueTouched.km && car?.odometerKm && Number.isFinite(intervalKm) && intervalKm > 0
                ? String(car.odometerKm + intervalKm)
                : current.nextDueMileage
              return { ...current, car: carId, nextDueMileage }
            })
          }}>

            <MenuItem value="" disabled>{strings.CHOOSE_VEHICLE}</MenuItem>
            {cars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}
          </TextField>

          <div>
            <Typography component="h3" className="agency-maintenance__wizard-label">{strings.PLAN_WHAT}</Typography>
            <div className="agency-maintenance__what-chips" role="group" aria-label={strings.PLAN_WHAT}>
              {PLAN_JOB_KEYS.map((key) => {
                const category = categories.find((row) => row.systemKey === key && row.active)
                if (!category) {
return null
}
                const selectedJob = scheduleForm.category === category._id
                return (
                  <Button
                    key={key}
                    variant={selectedJob ? 'contained' : 'outlined'}
                    className="agency-maintenance__what-chip"
                    aria-pressed={selectedJob}
                    startIcon={key === bookcarsTypes.MaintenanceExpenseType.Oil ? <OpacityRoundedIcon />
                      : key === bookcarsTypes.MaintenanceExpenseType.Tyres ? <DonutLargeRoundedIcon />
                        : key === bookcarsTypes.MaintenanceExpenseType.Battery ? <BatteryFullRoundedIcon />
                          : key === bookcarsTypes.MaintenanceExpenseType.Cleaning ? <CleaningServicesRoundedIcon />
                            : key === bookcarsTypes.MaintenanceExpenseType.VisiteTechnique ? <VisibilityRoundedIcon />
                              : key === bookcarsTypes.MaintenanceExpenseType.Repair ? <BuildRoundedIcon />
                                : <MoreHorizRoundedIcon />}
                    onClick={() => {
                      setScheduleForm((current) => {
                        const titleFollows = !current.title.trim()
                          || current.title === typeLabel(current.type)
                        // Oil suggestion = the guide example
                        // (10000 km / 180 days), only when the
                        // operator has not chosen an interval yet.
                        const oilPreset = key === bookcarsTypes.MaintenanceExpenseType.Oil
                          && !current.intervalKm && !current.intervalDays
                        const car = cars.find((row) => row._id === current.car)
                        return {
                          ...current,
                          category: category._id || '',
                          type: key,
                          title: titleFollows ? categoryLabel(category) : current.title,
                          intervalKm: oilPreset ? String(OIL_PLAN_PRESET.intervalKm) : current.intervalKm,
                          intervalDays: oilPreset ? String(OIL_PLAN_PRESET.intervalDays) : current.intervalDays,
                          nextDueDate: oilPreset && !scheduleDueTouched.date
                            ? new Date(Date.now() + (OIL_PLAN_PRESET.intervalDays || 0) * 86400000).toISOString().slice(0, 10)
                            : current.nextDueDate,
                          nextDueMileage: oilPreset && !scheduleDueTouched.km && car?.odometerKm
                            ? String(car.odometerKm + (OIL_PLAN_PRESET.intervalKm || 0))
                            : current.nextDueMileage,
                        }
                      })
                    }}
                  >
                    {typeLabel(key)}
                  </Button>
                )
              })}
              <Button
                variant="text"
                className="agency-maintenance__what-chip agency-maintenance__what-chip--other"
                startIcon={<MoreHorizRoundedIcon />}
                onClick={() => setScheduleMoreOpen(true)}
              >
                {strings.PLAN_OTHER_JOB}
              </Button>
            </div>
          </div>

          <div>
            <Typography component="h3" className="agency-maintenance__wizard-label">{strings.PLAN_EVERY}</Typography>
            <div className="agency-maintenance__what-chips" role="group" aria-label={strings.PLAN_EVERY}>
              {PLAN_PRESETS.map((preset: PlanPreset) => {
                const active = preset.intervalKm
                  ? scheduleForm.intervalKm === String(preset.intervalKm)
                  : scheduleForm.intervalDays === String(preset.intervalDays)
                return (
                  <Button
                    key={preset.intervalKm ? `km-${preset.intervalKm}` : `days-${preset.intervalDays}`}
                    variant={active ? 'contained' : 'outlined'}
                    className="agency-maintenance__what-chip"
                    aria-pressed={active}
                    onClick={() => {
                      const car = cars.find((row) => row._id === scheduleForm.car)
                      setScheduleForm((current) => ({
                        ...current,
                        intervalKm: preset.intervalKm ? String(preset.intervalKm) : '',
                        intervalDays: preset.intervalDays ? String(preset.intervalDays) : '',
                        nextDueDate: preset.intervalDays && !scheduleDueTouched.date
                          ? new Date(Date.now() + preset.intervalDays * 86400000).toISOString().slice(0, 10)
                          : preset.intervalKm && !scheduleDueTouched.date ? '' : current.nextDueDate,
                        nextDueMileage: preset.intervalKm && !scheduleDueTouched.km && car?.odometerKm
                          ? String(car.odometerKm + preset.intervalKm)
                          : preset.intervalDays && !scheduleDueTouched.km ? '' : current.nextDueMileage,
                      }))
                    }}
                  >
                    {preset.intervalKm
                      ? strings.PLAN_EVERY_KM.replace('{count}', new Intl.NumberFormat(uiLocale()).format(preset.intervalKm))
                      : strings.PLAN_EVERY_DAYS.replace('{count}', String(preset.intervalDays))}
                  </Button>
                )
              })}
            </div>
          </div>

          {(() => {
            const car = cars.find((row) => row._id === scheduleForm.car)
            const everyParts = [
              scheduleForm.intervalKm ? strings.PLAN_EVERY_KM.replace('{count}', new Intl.NumberFormat(uiLocale()).format(Number(scheduleForm.intervalKm))) : '',
              scheduleForm.intervalDays ? strings.PLAN_EVERY_DAYS.replace('{count}', scheduleForm.intervalDays) : '',
            ].filter(Boolean)
            if (!car || !scheduleForm.title.trim() || !everyParts.length) {
return null
}
            const dueParts = [
              scheduleForm.nextDueDate ? formatDate(new Date(`${scheduleForm.nextDueDate}T12:00:00`)) : '',
              scheduleForm.nextDueMileage ? `${new Intl.NumberFormat(uiLocale()).format(Number(scheduleForm.nextDueMileage))} km` : '',
            ].filter(Boolean)
            const summary = (dueParts.length ? strings.PLAN_SUMMARY : strings.PLAN_SUMMARY_NO_DUE)
              .replace('{job}', scheduleForm.title.trim())
              .replace('{car}', `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`)
              .replace('{every}', everyParts.join(' / '))
              .replace('{due}', dueParts.join(' · '))
            return <Alert severity="info">{summary}</Alert>
          })()}

          <Button
            variant="text"
            className="agency-maintenance__more-toggle"
            aria-expanded={scheduleMoreOpen}
            startIcon={scheduleMoreOpen ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
            onClick={() => setScheduleMoreOpen((openNow) => !openNow)}
          >
            {scheduleMoreOpen ? strings.PLAN_LESS : strings.PLAN_MORE}
          </Button>

          {scheduleMoreOpen && (
            <>
              <MaintenanceTypeSelect
                categories={categories}
                value={scheduleForm.category ? `cat:${scheduleForm.category}` : ''}
                onSelect={(value) => {
                  const category = categories.find((row) => row._id === value.slice(4))
                  if (!category) {
return
}
                  setScheduleForm((current) => ({
                    ...current,
                    category: category._id || '',
                    type: category.systemKey || bookcarsTypes.MaintenanceExpenseType.Other,
                    title: !current.title.trim()
                      || current.title === typeLabel(current.type)
                      || current.title === categoryLabel(
                        categories.find((row) => row._id === current.category)
                          || { name: current.title, active: true, supplier: '' },
                      )
                      ? categoryLabel(category)
                      : current.title,
                  }))
                }}
                usualSystemKeys={SCHEDULE_TYPES}
                systemLabel={typeLabel}
                label={strings.TYPE}
                helperText={strings.WORK_TYPE_HELP}
                required
                canManageTypes={false}
                onAddType={() => setTypeDialogReturn('schedule')}
              />
              <TextField fullWidth required label={strings.SCHEDULE_TITLE} value={scheduleForm.title} onChange={(event) => setScheduleForm((current) => ({ ...current, title: event.target.value }))} inputProps={{ maxLength: 200 }} />

              <div className="agency-maintenance__form-grid">

                <TextField fullWidth required={!(Number(scheduleForm.intervalKm) > 0)} type="date" label={strings.NEXT_DUE} value={scheduleForm.nextDueDate} onChange={(event) => {
 setScheduleDueTouched((current) => ({ ...current, date: true })); setScheduleForm((current) => ({ ...current, nextDueDate: event.target.value }))
}} InputLabelProps={{ shrink: true }} />

                <TextField fullWidth type="number" label={strings.INTERVAL_DAYS} value={scheduleForm.intervalDays} onChange={(event) => {
                  const value = event.target.value
                  const days = Number(value)
                  setScheduleForm((current) => ({
                    ...current,
                    intervalDays: value,
                    nextDueDate: scheduleDueTouched.date || !(Number.isFinite(days) && days > 0)
                      ? current.nextDueDate
                      : new Date(Date.now() + days * 86400000).toISOString().slice(0, 10),
                  }))
                }} inputProps={{ min: 1, step: 1, inputMode: 'numeric', dir: 'ltr' }} />

                <TextField fullWidth type="number" label={strings.INTERVAL_KM} value={scheduleForm.intervalKm} onChange={(event) => {
                  const value = event.target.value
                  const km = Number(value)
                  setScheduleForm((current) => {
                    const car = cars.find((row) => row._id === current.car)
                    return {
                      ...current,
                      intervalKm: value,
                      nextDueMileage: scheduleDueTouched.km
                        ? current.nextDueMileage
                        : car?.odometerKm && Number.isFinite(km) && km > 0
                          ? String(car.odometerKm + km)
                          : '',
                    }
                  })
                }} inputProps={{ min: 1, step: 1, inputMode: 'numeric', dir: 'ltr' }} />

                <TextField fullWidth type="number" label={strings.NEXT_MILEAGE} value={scheduleForm.nextDueMileage} onChange={(event) => {
 setScheduleDueTouched((current) => ({ ...current, km: true })); setScheduleForm((current) => ({ ...current, nextDueMileage: event.target.value }))
}} inputProps={{ min: 0, step: 1, inputMode: 'numeric', dir: 'ltr' }} />

                <div>

                  <Typography variant="body2">{`${strings.STATUS}: ${scheduleStatusLabel(derivedScheduleStatus(scheduleForm.status, scheduleForm.nextDueDate))}`}</Typography>

                  <Typography variant="caption" color="textSecondary">{strings.STATUS_DERIVED_HINT}</Typography>

                </div>

              </div>

              <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={scheduleForm.note} onChange={(event) => setScheduleForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />
            </>
          )}

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions"><Button onClick={() => setScheduleDialogOpen(false)} disabled={scheduleSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handleScheduleSave} disabled={scheduleSaving || cars.length === 0}>{strings.SAVE_SCHEDULE}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent>

          <Typography>{deleteTarget ? expenseIdentity(deleteTarget, categories) : ''}</Typography>
          <Typography>{strings.DELETE_CONFIRM}</Typography>

          <TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} />

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions">

          <Button onClick={() => setDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleDelete} disabled={deleteBusy || deleteReason.trim().length < 3}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={!!scheduleDeleteTarget} onClose={() => setScheduleDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent><Typography>{scheduleDeleteTarget ? `${scheduleDeleteTarget.title} · ${scheduleCarLabel(scheduleDeleteTarget)}` : ''}</Typography>{strings.DELETE_SCHEDULE_CONFIRM}<TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} /></DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions">

          <Button onClick={() => setScheduleDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleScheduleDelete} disabled={deleteBusy || deleteReason.trim().length < 3}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={completeTarget !== null} onClose={() => !completeSaving && setCompleteTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{strings.COMPLETE_SERVICE}{completeTarget ? ` — ${completeTarget.title}` : ''}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {completeTarget && <Typography variant="body2"><bdi dir="ltr">{!completeTarget.car || typeof completeTarget.car === 'string' ? '—' : `${completeTarget.car.name || '—'}${completeTarget.car.licensePlate ? ` · ${completeTarget.car.licensePlate}` : ''}`}</bdi></Typography>}

          {completeError && <Alert severity="error">{completeErrorMessage || strings.COMPLETE_SERVICE_ERROR}</Alert>}

          <TextField fullWidth required type="date" label={strings.SERVICE_DATE} value={completeForm.serviceDate} onChange={(event) => setCompleteForm((current) => ({ ...current, serviceDate: event.target.value }))} InputLabelProps={{ shrink: true }} />

          <TextField fullWidth required={!!completeTarget?.intervalKm} type="number" label={strings.MILEAGE} value={completeForm.odometerKm} onChange={(event) => setCompleteForm((current) => ({ ...current, odometerKm: event.target.value }))} inputProps={{ min: 0, step: 1, inputMode: 'numeric', dir: 'ltr' }} />

          <TextField select fullWidth label={strings.WORK_ORDER} value={completeForm.workOrderId} onChange={(event) => setCompleteForm((current) => ({ ...current, workOrderId: event.target.value }))}>

            <MenuItem value="">—</MenuItem>

            {completeWorkOrders.map((workOrder) => <MenuItem value={workOrder._id} key={workOrder._id}>{workOrder.title}</MenuItem>)}

          </TextField>

          <div className="agency-maintenance__form-grid">
            <TextField fullWidth type="number" label={strings.COMPLETE_COST} value={completeForm.cost} onChange={(event) => setCompleteForm((current) => ({ ...current, cost: event.target.value, paidHow: event.target.value.trim() === '' ? 'unpaid' : current.paidHow }))} inputProps={{ min: 0.01, step: 0.01, max: MAX_MONEY_AMOUNT, inputMode: 'decimal', dir: 'ltr' }} helperText={strings.COMPLETE_COST_HINT} />
            <TextField select fullWidth label={strings.PAID_HOW} value={completeForm.paidHow} onChange={(event) => setCompleteForm((current) => ({ ...current, paidHow: event.target.value as 'unpaid' | 'cash' | 'bank' }))} disabled={completeForm.cost.trim() === ''}>
              <MenuItem value="unpaid">{strings.NOT_PAID_YET}</MenuItem>
              <MenuItem value="cash">{strings.PAID_CASH}</MenuItem>
              <MenuItem value="bank">{strings.PAID_BANK}</MenuItem>
            </TextField>
          </div>

          <TextField fullWidth label={strings.VENDOR} value={completeForm.vendor} onChange={(event) => setCompleteForm((current) => ({ ...current, vendor: event.target.value }))} inputProps={{ maxLength: 160 }} />

          {completeForm.cost.trim() !== '' && completeForm.paidHow === 'cash' && completeCashSession === 'none' && <Alert severity="warning">{strings.PAYMENT_NO_CASH_SESSION}</Alert>}

          <Typography variant="body2">{strings.NEXT_AUTO}{completeTarget?.intervalDays ? ` · ${completeTarget.intervalDays} ${strings.DAYS_UNIT}` : ''}{completeTarget?.intervalKm ? ` · ${new Intl.NumberFormat(uiLocale()).format(completeTarget.intervalKm)} km` : ''}{(() => {
            const parts: string[] = []
            if (completeTarget?.intervalDays && completeForm.serviceDate) {
parts.push(formatDate(new Date(new Date(`${completeForm.serviceDate}T12:00:00`).getTime() + completeTarget.intervalDays * 86400000)))
}
            if (completeTarget?.intervalKm && completeForm.odometerKm.trim() !== '' && Number.isFinite(Number(completeForm.odometerKm))) {
parts.push(`${new Intl.NumberFormat(uiLocale()).format(Number(completeForm.odometerKm) + completeTarget.intervalKm)} km`)
}
            return parts.length ? ` — ${strings.NEXT_DUE}: ${parts.join(' · ')}` : ''
          })()}</Typography>

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={completeForm.note} onChange={(event) => setCompleteForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions"><Button onClick={() => setCompleteTarget(null)} disabled={completeSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handleCompleteService} disabled={completeSaving || (completeForm.cost.trim() !== '' && completeForm.paidHow === 'cash' && completeCashSession === 'none')}>{strings.COMPLETE_SERVICE}</Button></DialogActions>

      </Dialog>


      <Dialog open={workOrderDialogOpen} onClose={() => !workOrderSaving && setWorkOrderDialogOpen(false)} fullWidth maxWidth="sm">

        <DialogTitle>{selectedWorkOrder ? strings.EDIT_WORK_ORDER : strings.NEW_WORK_ORDER}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {workOrderFormError && <Alert severity="error">{workOrderFormErrorMessage || strings.WORK_ORDER_SAVE_ERROR}</Alert>}

          <TextField select fullWidth required label={strings.VEHICLE} value={workOrderForm.car} onChange={(event) => setWorkOrderForm((current) => ({ ...current, car: event.target.value }))}>
            <MenuItem value="" disabled>{strings.CHOOSE_VEHICLE}</MenuItem>
            {cars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}
          </TextField>

          <MaintenanceTypeSelect
            categories={categories}
            value={workOrderForm.category ? `cat:${workOrderForm.category}` : ''}
            onSelect={(value) => {
              const category = categories.find((row) => row._id === value.slice(4))
              if (!category) {
return
}
              setWorkOrderForm((current) => ({
                ...current,
                category: category._id || '',
                type: category.systemKey || bookcarsTypes.MaintenanceExpenseType.Other,
                title: !current.title.trim()
                  || current.title === typeLabel(current.type)
                  || current.title === categoryLabel(
                    categories.find((row) => row._id === current.category)
                      || { name: current.title, active: true, supplier: '' },
                  )
                  ? categoryLabel(category)
                  : current.title,
              }))
            }}
            usualSystemKeys={SCHEDULE_TYPES}
            systemLabel={typeLabel}
            label={strings.TYPE}
            helperText={strings.GARAGE_TYPE_HELP}
            required
            canManageTypes={false}
            onAddType={() => setTypeDialogReturn('workOrder')}
          />

          <TextField fullWidth required label={strings.WORK_ORDER_TITLE} value={workOrderForm.title} onChange={(event) => setWorkOrderForm((current) => ({ ...current, title: event.target.value }))} inputProps={{ maxLength: 200 }} />

          <TextField select fullWidth label={strings.LINKED_SCHEDULE} value={workOrderForm.schedule} onChange={(event) => setWorkOrderForm((current) => ({ ...current, schedule: event.target.value }))}>

            <MenuItem value="">{strings.NO_LINKED_SCHEDULE}</MenuItem>

            {schedules
              .filter((schedule) => schedule.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed
                && (typeof schedule.car === 'string' ? schedule.car : schedule.car?._id || '') === workOrderForm.car)
              .map((schedule) => <MenuItem value={schedule._id} key={schedule._id}>{schedule.title}</MenuItem>)}

          </TextField>

          <div className="agency-maintenance__form-grid">

            <TextField select fullWidth required label={strings.STATUS} value={workOrderForm.status} onChange={(event) => setWorkOrderForm((current) => ({ ...current, status: event.target.value as bookcarsTypes.WorkOrderStatus }))}>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.Scheduled}>{strings.WO_SCHEDULED}</MenuItem>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.InProgress}>{strings.WO_IN_PROGRESS}</MenuItem>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.Completed}>{strings.COMPLETED}</MenuItem>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.Cancelled}>{strings.WO_CANCELLED}</MenuItem>

            </TextField>

            <TextField fullWidth required type="date" label={strings.START} value={workOrderForm.scheduledStart} onChange={(event) => setWorkOrderForm((current) => ({ ...current, scheduledStart: event.target.value }))} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth required type="date" label={strings.END} value={workOrderForm.scheduledEnd} onChange={(event) => setWorkOrderForm((current) => ({ ...current, scheduledEnd: event.target.value }))} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth type="number" label={strings.MILEAGE} value={workOrderForm.odometer} onChange={(event) => setWorkOrderForm((current) => ({ ...current, odometer: event.target.value }))} inputProps={{ min: 0, step: 1, inputMode: 'numeric', dir: 'ltr' }} />

          </div>

          <TextField fullWidth label={strings.VENDOR} value={workOrderForm.vendor} onChange={(event) => setWorkOrderForm((current) => ({ ...current, vendor: event.target.value }))} inputProps={{ maxLength: 160 }} />

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={workOrderForm.note} onChange={(event) => setWorkOrderForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions"><Button onClick={() => setWorkOrderDialogOpen(false)} disabled={workOrderSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handleWorkOrderSave} disabled={workOrderSaving || cars.length === 0}>{strings.SAVE_WORK_ORDER}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!workOrderDeleteTarget} onClose={() => setWorkOrderDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent><Typography>{workOrderDeleteTarget ? `${workOrderDeleteTarget.title} · ${workOrderCarName(workOrderDeleteTarget)}` : ''}</Typography>{strings.DELETE_WORK_ORDER_CONFIRM}<TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} /></DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions">

          <Button onClick={() => setWorkOrderDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleWorkOrderDelete} disabled={deleteBusy || deleteReason.trim().length < 3}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={!!paymentTarget} onClose={() => !paymentSaving && setPaymentTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{paymentTarget ? strings.PAY_BILL_TITLE.replace('{identity}', expenseIdentity(paymentTarget, categories)) : strings.RECORD_PAYMENT}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {paymentError && <Alert severity="error">{paymentErrorMessage || strings.PAYMENT_SAVE_ERROR}</Alert>}

          {paymentTarget && <Typography variant="body2">{strings.PAYMENT_REMAINING.replace('{amount}', formatAmount(paymentRemainingOf(paymentTarget)))}</Typography>}

          {paymentForm.method === bookcarsTypes.RentalPaymentMethod.Cash && paymentCashSession === 'none' && <Alert severity="warning">{strings.PAYMENT_NO_CASH_SESSION}</Alert>}

          {paymentForm.method !== bookcarsTypes.RentalPaymentMethod.Cash && paymentBankSession === 'none' && <Alert severity="warning">{strings.PAYMENT_NO_BANK_SESSION}</Alert>}

          <div className="agency-maintenance__form-grid">

            <TextField fullWidth required type="date" label={strings.DATE} value={paymentForm.date} onChange={(event) => setPaymentForm((current) => ({ ...current, date: event.target.value }))} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth required type="number" label={strings.AMOUNT} value={paymentForm.amount} onChange={(event) => setPaymentForm((current) => ({ ...current, amount: event.target.value }))} inputProps={{ min: 0.01, step: 0.01, max: paymentTarget ? paymentRemainingOf(paymentTarget) : MAX_MONEY_AMOUNT, inputMode: 'decimal', dir: 'ltr' }} />

            <TextField
              select
              fullWidth
              required
              label={strings.PAYMENT_METHOD}
              value={paymentForm.method}
              onChange={(event) => {
                const method = event.target.value as bookcarsTypes.RentalPaymentMethod
                setPaymentForm((current) => ({ ...current, method }))
                if (paymentTarget) {
                  void checkPaymentCashSession(paymentTarget)
                }
              }}
            >

              <MenuItem value={bookcarsTypes.RentalPaymentMethod.Cash}>{strings.CASH}</MenuItem>

              <MenuItem value={bookcarsTypes.RentalPaymentMethod.BankTransfer}>{strings.BANK_TRANSFER}</MenuItem>

              <MenuItem value={bookcarsTypes.RentalPaymentMethod.Card}>{strings.CARD}</MenuItem>
              <MenuItem value={bookcarsTypes.RentalPaymentMethod.Cheque}>{strings.CHEQUE}</MenuItem>

              <MenuItem value={bookcarsTypes.RentalPaymentMethod.Other}>{strings.OTHER}</MenuItem>

            </TextField>

            <TextField fullWidth label={strings.PAYMENT_REFERENCE} value={paymentForm.reference} onChange={(event) => setPaymentForm((current) => ({ ...current, reference: event.target.value }))} inputProps={{ maxLength: 160 }} />

          </div>

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={paymentForm.note} onChange={(event) => setPaymentForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions"><Button onClick={() => setPaymentTarget(null)} disabled={paymentSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handlePaymentSave} disabled={paymentSaving || !paymentTarget || paymentRemainingOf(paymentTarget) <= 0 || (paymentForm.method === bookcarsTypes.RentalPaymentMethod.Cash && paymentCashSession === 'none') }>{strings.RECORD_PAYMENT}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!paymentsTarget} onClose={() => !reverseBusy && setPaymentsTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{paymentsTarget ? strings.PAYMENTS_MADE_TITLE.replace('{identity}', expenseIdentity(paymentsTarget, categories)) : strings.EXPENSE_PAYMENTS}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {reverseError && <Alert severity="error">{reverseError}</Alert>}

          {paymentsLoading ? <div className="agency-maintenance__empty">…</div> : paymentRows.length === 0 ? <div className="agency-maintenance__empty">{strings.NO_PAYMENTS}</div> : paymentRows.map((payment) => (
            <div key={payment._id} className="agency-maintenance__report-row">
              <span>{formatDate(payment.date)} · {paymentMethodLabel(payment.method)}{payment.reference ? ` · ${payment.reference}` : ''}</span>
              <span><strong>{formatAmount(payment.amount)}</strong>{payment.reversedAt ? ` · ${strings.REVERSED}` : ''}</span>
              {!payment.reversedAt && canManageExpenses && canReversePayment && (
                <Button size="small" color="error" disabled={reverseBusy} onClick={() => {
                  setReverseTarget(payment)
                  setReverseReason('')
                  setReverseError('')
                }}>{strings.REVERSE_PAYMENT}</Button>
              )}
            </div>
          ))}

          {reverseTarget && (
            <>
              <TextField fullWidth required label={strings.REVERSE_REASON} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} />
              <Button color="error" variant="contained" onClick={handleReversePayment} disabled={reverseBusy} sx={{ mt: 2 }}>{strings.REVERSE_PAYMENT} {formatAmount(reverseTarget.amount)}</Button>
            </>
          )}

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions"><Button onClick={() => setPaymentsTarget(null)} disabled={reverseBusy}>{strings.CANCEL}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!historyTarget} onClose={() => setHistoryTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{historyTarget ? strings.HISTORY_TITLE.replace('{identity}', expenseIdentity(historyTarget, categories)) : strings.HISTORY}</DialogTitle>

        <DialogContent>

          {historyLoading ? <div className="agency-maintenance__empty">…</div> : historyRows.length === 0 ? <div className="agency-maintenance__empty">{strings.NO_HISTORY}</div> : historyRows.map((row) => (

            <div key={row._id} className="agency-maintenance__report-row">

              <span>{auditActionLabel(row.action)} · {row.createdAt ? formatDate(new Date(row.createdAt)) : '—'}</span>

              <span>{row.actor && typeof row.actor === 'object' ? row.actor.fullName : ''}{row.reason ? ` — ${row.reason}` : ''}</span>

              <span>{row.changes?.length ? `${strings.CHANGES}: ${row.changes.map((change) => `${change.field}: ${change.before ?? '—'} → ${change.after ?? '—'}`).join('; ')}` : ''}</span>

            </div>

          ))}

        </DialogContent>

        <DialogActions className="agency-maintenance__dialog-actions"><Button onClick={() => setHistoryTarget(null)}>{strings.CANCEL}</Button></DialogActions>

      </Dialog>

    </Layout>

  )
}


export default Maintenance

