import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {

  Accordion,

  AccordionDetails,

  AccordionSummary,

  Alert,

  Button,

  Checkbox,

  Card,

  CardContent,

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
import CalendarMonthRoundedIcon from '@mui/icons-material/CalendarMonthRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'

import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'

import EditRoundedIcon from '@mui/icons-material/EditRounded'

import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'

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
import { dateRangeValid, isMoneyValue } from '@/utils/formValidation'

import * as helper from '@/utils/helper'

import env from '@/config/env.config'

import { strings } from '@/lang/maintenance'
import RecurringObligations from '@/components/RecurringObligations'
import { completionFeedbackForService, completionFeedbackForWorkOrder, CompletionFeedback } from '@/utils/maintenanceCompletion'


import '@/assets/css/maintenance.css'


// The API returns actionable validation text (e.g. "Invalid supplier").

// Surface it so operators can fix the form instead of seeing only a generic failure.

const apiErrorMessage = (error: unknown): string => {
  const detail = (error as { response?: { data?: unknown } })?.response?.data

  if (typeof detail === 'string' && detail.trim()) {
    return detail.trim()
  }

  if (detail && typeof detail === 'object') {
    const message = (detail as { message?: unknown }).message

    if (typeof message === 'string' && message.trim()) {
      return message.trim()
    }
  }

  return ''
}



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

const MaintenanceGuide = () => {
  const sections: Array<[string, string]> = [
    [strings.GUIDE_PARTS_TITLE, strings.GUIDE_PARTS_BODY],
    [strings.GUIDE_RHYTHM_TITLE, strings.GUIDE_RHYTHM_BODY],
    [strings.GUIDE_EXAMPLE_TITLE, strings.GUIDE_EXAMPLE_BODY],
    [strings.GUIDE_DEPOSIT_TITLE, strings.GUIDE_DEPOSIT_BODY],
    [strings.GUIDE_SEPARATE_TITLE, strings.GUIDE_SEPARATE_BODY],
    [strings.GUIDE_MONEY_TITLE, strings.GUIDE_MONEY_BODY],
    [strings.GUIDE_ROLES_TITLE, strings.GUIDE_ROLES_BODY],
  ]

  return (
    <section className="agency-maintenance__panel agency-maintenance__guide" aria-label={strings.GUIDE_TITLE}>
      <div className="agency-maintenance__section-heading">
        <Typography component="h2">{strings.GUIDE_TITLE}</Typography>
      </div>
      <p className="agency-maintenance__guide-intro">{strings.GUIDE_INTRO}</p>
      {sections.map(([title, body]) => (
        <Accordion key={title} disableGutters elevation={0} className="agency-maintenance__guide-section">
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />} className="agency-maintenance__guide-summary">
            <Typography component="h3">{title}</Typography>
          </AccordionSummary>
          <AccordionDetails className="agency-maintenance__guide-body">
            {body.split('\n').map((line, index) => guideLine(line, index))}
          </AccordionDetails>
        </Accordion>
      ))}
    </section>
  )
}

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

  nextDueDate: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),

  intervalDays: '90',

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

  const [expenses, setExpenses] = useState<bookcarsTypes.MaintenanceExpense[]>([])

  const [schedules, setSchedules] = useState<bookcarsTypes.MaintenanceSchedule[]>([])

  const [report, setReport] = useState<Awaited<ReturnType<typeof MaintenanceExpenseService.report>> | null>(null)

  // Next pass - item 3: the agency's own expense categories.
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])

  const [categoryFilter, setCategoryFilter] = useState('')

  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)

  const [selectedCategory, setSelectedCategory] = useState<bookcarsTypes.MaintenanceCategory | null>(null)

  const [categoryForm, setCategoryForm] = useState({ name: '', color: '', active: true })

  const [categorySaving, setCategorySaving] = useState(false)

  const [categoryFormError, setCategoryFormError] = useState(false)

  const [categoryFormErrorMessage, setCategoryFormErrorMessage] = useState('')

  const [categoryDeleteTarget, setCategoryDeleteTarget] = useState<bookcarsTypes.MaintenanceCategory | null>(null)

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

  const [loading, setLoading] = useState(true)

  const [loadError, setLoadError] = useState(false)

  const [keyword, setKeyword] = useState('')

  const [typeFilter, setTypeFilter] = useState('')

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
      if (next.nextDueDate) dueParts.push(formatDate(new Date(next.nextDueDate)))
      const dueKm = next.effectiveNextDueMileage ?? next.nextDueMileage
      if (dueKm !== undefined && dueKm !== null) dueParts.push(`${new Intl.NumberFormat(uiLocale()).format(dueKm)} km`)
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
  // Final-verify 23 Dec: one synchronous lock for every delete dialog
  // (state-only/no lock let a double tap fire the hard delete twice).
  const deleteBusyRef = useRef(false)
  const [deleteBusy, setDeleteBusy] = useState(false)

  const linkingRef = useRef(false)

  // Stable idempotency key per payment attempt: same payload replays,
  // an edited payload gets a fresh key (never a mismatch 409).
  const paymentKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })
  // 25 Dec 2026 (maint money/dup): expense create + complete-service
  // get the same protection — synchronous locks (state alone let a
  // double-tap fire two creates, the cash-session await widened the
  // window) and a stable fingerprint key per expense form attempt.
  const expenseSavingRef = useRef(false)
  const completeSavingRef = useRef(false)
  const expenseKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })

  // GH-24 — expense payments posted unlinked, and the open session each
  // row could link into (keyed supplier:account). The Link button posts
  // to that session; when none is open it is disabled with the reason.
  const [unlinkedPayments, setUnlinkedPayments] = useState<bookcarsTypes.MaintenanceExpensePayment[]>([])

  const [openSessions, setOpenSessions] = useState<Record<string, bookcarsTypes.CashSession | null>>({})

  const [sessionsLoaded, setSessionsLoaded] = useState(false)

  const [linkingId, setLinkingId] = useState('')

  const [linkError, setLinkError] = useState('')

  const [linkSuccess, setLinkSuccess] = useState(false)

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
      const supplierIds = [...new Set((rows || []).map((row) => (typeof row.supplier === 'string' ? row.supplier : row.supplier?._id)).filter(Boolean))] as string[]
      const entries = await Promise.allSettled(supplierIds.flatMap((supplierId) => [
        CashService.current(bookcarsTypes.CashAccountType.Cash, supplierId).then((session) => [`${supplierId}:${bookcarsTypes.CashAccountType.Cash}`, session] as const),
        CashService.current(bookcarsTypes.CashAccountType.Bank, supplierId).then((session) => [`${supplierId}:${bookcarsTypes.CashAccountType.Bank}`, session] as const),
      ]))
      const map: Record<string, bookcarsTypes.CashSession | null> = {}
      for (const entry of entries) {
        if (entry.status === 'fulfilled') {
          map[entry.value[0]] = entry.value[1]
        }
      }
      setOpenSessions(map)
      setSessionsLoaded(true)
    } catch (error) {
      helper.error(error)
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
      const expensesAllowed = adminUser || !agencyPermissions?.loaded || agencyPermissions.can(AgencyPermission.ReadExpenses)
      const deniedCall = () => Promise.reject(new Error('no-read-expenses'))
      const [carResult, expenseRows, scheduleRows, workOrderRows, reportData, categoryRows] = await Promise.allSettled([

        CarService.getCars('', { suppliers: supplierIds, includeAlreadyBookedCars: true, includeComingSoonCars: true }, 1, 1000),

        expensesAllowed ? MaintenanceExpenseService.list() : deniedCall(),

        MaintenanceScheduleService.list(),

        expensesAllowed ? MaintenanceWorkOrderService.list() : deniedCall(),

        expensesAllowed ? MaintenanceExpenseService.report() : deniedCall(),

        expensesAllowed ? MaintenanceCategoryService.list() : deniedCall(),

      ])

      if (carResult.status === 'fulfilled') {
        setCars(carResult.value?.[0]?.resultData || [])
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
    } catch (error) {
      setLoadError(true)

      helper.error(error)
    } finally {
      setLoading(false)
    }
  }, [])


  // 25 Dec 2026 (simplify) - notification fast button lands here:
  // /maintenance?complete=<scheduleId> opens the complete form once
  // the schedules are loaded, then clears the param so a refresh
  // does not reopen it.
  const completeParamHandledRef = useRef(false)
  useEffect(() => {
    if (completeParamHandledRef.current || loading || schedules.length === 0) {
      return
    }
    const params = new URLSearchParams(window.location.search)
    const completeId = params.get('complete')
    if (!completeId) {
      completeParamHandledRef.current = true
      return
    }
    const target = schedules.find((schedule) => schedule._id === completeId)
    completeParamHandledRef.current = true
    params.delete('complete')
    const query = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`)
    if (target && target.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed && canManageExpenses) {
      openCompleteService(target)
    }
    // openCompleteService is stable enough for this one-shot landing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, schedules, canManageExpenses])

  const filtered = useMemo(() => {
    const query = keyword.trim().toLocaleLowerCase()

    return expenses.filter((expense) => {
      const matchesType = !typeFilter || expense.type === typeFilter

      const categoryId = !expense.category ? '' : typeof expense.category === 'string' ? expense.category : expense.category._id || ''

      const matchesCategory = !categoryFilter || (categoryFilter === 'none' ? !categoryId : categoryId === categoryFilter)

      const categoryName = !expense.category ? '' : typeof expense.category === 'string' ? (categories.find((category) => category._id === expense.category)?.name || '') : expense.category.name || ''

      const matchesQuery = !query || `${carName(expense)} ${expense.vendor || ''} ${expense.note || ''} ${categoryName}`.toLocaleLowerCase().includes(query)

      return matchesType && matchesCategory && matchesQuery
    })
  }, [expenses, keyword, typeFilter, categoryFilter, categories])

  const total = expenses.reduce((sum, expense) => sum + expense.amount, 0)


  const openNew = () => {
    setSelected(null)

    setReceiptFile(null)

    setForm({ ...emptyForm(), car: '' })

    setFormError(false)

    setFormErrorMessage('')

    setDialogOpen(true)
  }


  const openEdit = (expense: bookcarsTypes.MaintenanceExpense) => {
    setSelected(expense)

    setReceiptFile(null)

    setForm({

      car: typeof expense.car === 'string' ? expense.car : expense.car?._id || '',

      workOrder: !expense.workOrder ? '' : typeof expense.workOrder === 'string' ? expense.workOrder : expense.workOrder._id || '',

      category: !expense.category ? '' : typeof expense.category === 'string' ? expense.category : expense.category._id || '',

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

    setDialogOpen(true)
  }


  const handleSave = async () => {
    if (expenseSavingRef.current) {
      return
    }
    const amount = Number(form.amount)

    const mileage = form.mileage.trim() ? Number(form.mileage) : undefined

    if (!form.date || !isMoneyValue(form.amount)

      || (mileage !== undefined && (!Number.isFinite(mileage) || mileage < 0))) {
      setFormError(true)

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
        || (form.car || '') !== selectedCarId
        || form.type !== selected.type
        || form.date !== new Date(selected.date).toISOString().slice(0, 10)
      if (moneyFieldChanged && form.reason.trim().length < 3) {
        setFormError(true)
        setFormErrorMessage(strings.EDIT_REASON_REQUIRED_PAID)
        return
      }
    }


    expenseSavingRef.current = true
    // Cash paid now needs an open cash session: say so before the
    // expense exists, not after (same rule as complete-service).
    // Platform admin naming a car is checked after creation instead
    // (the car's agency is only certain from the created row).
    if (!selected && form.paidHow === 'cash' && (!isAdmin || (!form.car && adminSupplier))) {
      try {
        const session = await CashService.current(bookcarsTypes.CashAccountType.Cash, isAdmin ? adminSupplier : undefined)
        if (!session) {
          expenseSavingRef.current = false
          setFormError(true)
          setFormErrorMessage(strings.PAYMENT_NO_CASH_SESSION)
          return
        }
      } catch {
        // Session check unavailable: the payment leg below still
        // fails honestly and opens the payment form.
      }
    }

    setSaving(true)

    setFormError(false)


    try {
      let receipt: string | undefined

      if (receiptFile) {
receipt = (await MaintenanceExpenseService.uploadReceipt(receiptFile)).filename
}

      const payload: bookcarsTypes.UpsertMaintenanceExpensePayload = {

        car: form.car || undefined,

        workOrder: form.workOrder || null,

        category: form.category || null,

        date: new Date(`${form.date}T12:00:00`),

        type: form.type,

        amount,

        mileage,

        vendor: form.vendor.trim(),

        note: form.note.trim(),

        receipt,

        ...(isAdmin && !selected && !form.car && adminSupplier ? { supplier: adminSupplier } : {}),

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
      const detail = apiErrorMessage(error)

      helper.error(error, detail || undefined)

      setFormError(true)

      setFormErrorMessage(detail)
    } finally {
      expenseSavingRef.current = false
      setSaving(false)
    }
  }


  const openScheduleNew = () => {
    setSelectedSchedule(null)

    setScheduleForm(emptyScheduleForm(cars[0]?._id || ''))
    setScheduleDueTouched({ date: false, km: false })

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

      category: !schedule.category ? '' : typeof schedule.category === 'string' ? schedule.category : schedule.category._id || '',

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
    setScheduleFormError(false)

    setScheduleFormErrorMessage('')

    setScheduleDialogOpen(true)
  }


  const handleScheduleSave = async () => {
    const intervalDays = scheduleForm.intervalDays.trim() ? Number(scheduleForm.intervalDays) : undefined

    const intervalKm = scheduleForm.intervalKm.trim() ? Number(scheduleForm.intervalKm) : undefined

    const nextDueMileage = scheduleForm.nextDueMileage.trim() ? Number(scheduleForm.nextDueMileage) : undefined

    const failScheduleValidation = (message: string) => {
      setScheduleFormError(true)

      setScheduleFormErrorMessage(message)
    }

    if (!scheduleForm.car) {
      failScheduleValidation(`${strings.SCHEDULE_REQUIRED_FIELD}${strings.VEHICLE}`)

      return
    }

    if (!scheduleForm.title.trim()) {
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
      failScheduleValidation(strings.SCHEDULE_INTERVAL_REQUIRED)

      return
    }

    if (intervalDays !== undefined && (!Number.isInteger(intervalDays) || intervalDays < 1)) {
      failScheduleValidation(`${strings.SCHEDULE_INVALID_FIELD}${strings.INTERVAL_DAYS}`)

      return
    }

    if (intervalKm !== undefined && (!Number.isInteger(intervalKm) || intervalKm < 1)) {
      failScheduleValidation(`${strings.SCHEDULE_INVALID_FIELD}${strings.INTERVAL_KM}`)

      return
    }

    if (nextDueMileage !== undefined && (!Number.isFinite(nextDueMileage) || nextDueMileage < 0)) {
      failScheduleValidation(`${strings.SCHEDULE_INVALID_FIELD}${strings.NEXT_MILEAGE}`)

      return
    }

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

      status: scheduleForm.status,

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
      const detail = apiErrorMessage(error)

      helper.error(error, detail || undefined)

      setScheduleFormError(true)

      setScheduleFormErrorMessage(detail)
    } finally {
      setScheduleSaving(false)
    }
  }


  // Next pass - item 3: the agency's own categories (create / edit /
  // deactivate / delete). A platform admin names the agency in the
  // dialog; an agency user always works in their own agency.
  const openCategoryNew = () => {

    setSelectedCategory(null)

    setCategoryForm({ name: '', color: '', active: true })

    setCategoryFormError(false)

    setCategoryFormErrorMessage('')

    setCategoryDialogOpen(true)

  }


  const openCategoryEdit = (category: bookcarsTypes.MaintenanceCategory) => {

    setSelectedCategory(category)

    setCategoryForm({ name: category.name, color: category.color || '', active: category.active })

    setCategoryFormError(false)

    setCategoryFormErrorMessage('')

    setCategoryDialogOpen(true)

  }


  const handleCategorySave = async () => {

    if (!categoryForm.name.trim()) {

      setCategoryFormError(true)

      setCategoryFormErrorMessage(strings.CATEGORY_SAVE_ERROR)

      return

    }

    setCategorySaving(true)

    setCategoryFormError(false)

    try {

      const payload: bookcarsTypes.UpsertMaintenanceCategoryPayload = {

        name: categoryForm.name.trim(),

        color: categoryForm.color.trim() || undefined,

        ...(isAdmin && adminSupplier ? { supplier: adminSupplier } : {}),

      }

      if (selectedCategory?._id) {

        const updated = await MaintenanceCategoryService.update(selectedCategory._id, { ...payload, active: categoryForm.active })

        setCategories((rows) => rows.map((row) => row._id === selectedCategory._id ? updated : row))

      } else {

        const created = await MaintenanceCategoryService.create(payload)

        setCategories((rows) => [...rows, created].sort((a, b) => a.name.localeCompare(b.name)))

      }

      setCategoryDialogOpen(false)

    } catch (error) {

      const detail = apiErrorMessage(error)

      helper.error(error, detail || undefined)

      setCategoryFormError(true)

      setCategoryFormErrorMessage(detail || strings.CATEGORY_SAVE_ERROR)

    } finally {

      setCategorySaving(false)

    }

  }


  const handleCategoryDelete = async () => {
    if (deleteBusyRef.current) return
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

      const detail = apiErrorMessage(error)

      helper.error(error, detail || undefined)

      setCategoryFormError(true)

      setCategoryFormErrorMessage(detail || strings.CATEGORY_DELETE_ERROR)

      setCategoryDeleteTarget(null)

    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }

  }


  const handleScheduleDelete = async () => {
    if (deleteBusyRef.current) return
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
      helper.error(error)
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
    setForm({
      ...emptyForm(),
      car: input.car,
      workOrder: input.workOrderId,
      type: input.type,
      vendor: input.vendor || '',
      mileage: input.mileage === undefined ? '' : String(input.mileage),
    })
    setFormError(false)
    setFormErrorMessage('')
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
    if (!completeTarget?._id || completeSavingRef.current) {
      return
    }

    const odometerKm = completeForm.odometerKm.trim() === '' ? undefined : Number(completeForm.odometerKm)
    if (completeTarget.intervalKm && odometerKm === undefined) {
      setCompleteErrorMessage(strings.ODOMETER_REQUIRED)

      setCompleteError(true)

      return
    }

    if (odometerKm !== undefined && (!Number.isFinite(odometerKm) || odometerKm < 0)) {
      setCompleteErrorMessage(`${strings.SCHEDULE_INVALID_FIELD}${strings.MILEAGE}`)

      setCompleteError(true)

      return
    }

    const cost = completeForm.cost.trim() === '' ? undefined : Number(completeForm.cost)
    if (cost !== undefined && (!Number.isFinite(cost) || cost <= 0 || cost > MAX_MONEY_AMOUNT)) {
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
            } catch (paymentError) {
              setCompletionFeedback({ severity: 'warning', message: strings.COMPLETE_PAYMENT_FAILED })
              openPayment(created)
            }
          }
        } catch (expenseError) {
          setCompletionFeedback({ severity: 'warning', message: strings.COMPLETE_EXPENSE_FAILED })
          setSelected(null)
          setReceiptFile(null)
          setForm({
            ...emptyForm(),
            car: completedCar,
            workOrder: completedWorkOrderId,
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
      const detail = apiErrorMessage(error)

      setCompleteErrorMessage(detail || strings.COMPLETE_SERVICE_ERROR)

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
    if (deleteBusyRef.current) return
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
      helper.error(error)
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

    setWorkOrderForm(emptyWorkOrderForm(cars[0]?._id || ''))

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
    const odometer = workOrderForm.odometer.trim() ? Number(workOrderForm.odometer) : undefined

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

    if (!workOrderForm.scheduledStart || !workOrderForm.scheduledEnd) {
      failWorkOrderValidation(`${strings.WORK_ORDER_REQUIRED_FIELD}${strings.START}`)

      return
    }

    // E2E-A: same-day work orders are valid (end >= start).
    if (!dateRangeValid(workOrderForm.scheduledStart, workOrderForm.scheduledEnd)) {
      failWorkOrderValidation(`${strings.WORK_ORDER_INVALID_FIELD}${strings.END}`)

      return
    }

    if (odometer !== undefined && (!Number.isFinite(odometer) || odometer < 0)) {
      failWorkOrderValidation(`${strings.WORK_ORDER_INVALID_FIELD}${strings.MILEAGE}`)

      return
    }

    setWorkOrderSaving(true)

    setWorkOrderFormError(false)

    const payload: bookcarsTypes.UpsertMaintenanceWorkOrderPayload = {

      car: workOrderForm.car,

      title: workOrderForm.title.trim(),

      type: workOrderForm.type,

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
          type: payload.type,
          vendor: payload.vendor,
          mileage: payload.odometer,
        })
      }
    } catch (error) {
      const detail = apiErrorMessage(error)

      helper.error(error, detail || undefined)

      setWorkOrderFormError(true)

      setWorkOrderFormErrorMessage(detail)
    } finally {
      setWorkOrderSaving(false)
    }
  }


  const handleWorkOrderDelete = async () => {
    if (deleteBusyRef.current) return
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
      helper.error(error)
    } finally {
      deleteBusyRef.current = false
      setDeleteBusy(false)
    }
  }


  const paymentMethodLabel = (method: bookcarsTypes.RentalPaymentMethod) => {
    switch (method) {
      case bookcarsTypes.RentalPaymentMethod.BankTransfer: return strings.BANK_TRANSFER

      case bookcarsTypes.RentalPaymentMethod.Card: return strings.CARD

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


  // GH-24 — link one unlinked expense payment into its open session
  // (cash → current open cash session, bank → current open bank
  // session). Never auto-picks a session: the button is disabled when
  // none is open. After a successful link the list is reloaded.
  const handleLinkPayment = async (payment: bookcarsTypes.MaintenanceExpensePayment) => {
    const expenseId = typeof payment.expense === 'string' ? payment.expense : payment.expense?._id || ''
    if (!payment._id || !expenseId) {
      return
    }
    const supplierId = typeof payment.supplier === 'string' ? payment.supplier : payment.supplier?._id || ''
    const isBank = payment.method !== bookcarsTypes.RentalPaymentMethod.Cash
    const account = isBank ? bookcarsTypes.CashAccountType.Bank : bookcarsTypes.CashAccountType.Cash
    const session = openSessions[`${supplierId}:${account}`]
    if (!session?._id) {
      setLinkError(strings.NO_SESSION_OPEN)
      return
    }
    if (linkingRef.current) {
      return
    }
    linkingRef.current = true
    setLinkingId(payment._id)
    setLinkError('')
    setLinkSuccess(false)
    try {
      if (isBank) {
        await MaintenanceExpenseService.linkExpenseBankSession(expenseId, payment._id, session._id)
      } else {
        await MaintenanceExpenseService.linkExpenseCashSession(expenseId, payment._id, session._id)
      }
      setLinkSuccess(true)
      await loadUnlinkedPayments()
    } catch (error) {
      setLinkError(strings.EXPENSE_PAYMENT_LINK_ERROR)
      helper.error(error)
      // Refresh after a refusal so a stale row cannot be tapped again.
      await loadUnlinkedPayments()
    } finally {
      linkingRef.current = false
      setLinkingId('')
    }
  }

  const handlePaymentSave = async () => {
    if (!paymentTarget?._id || paymentSavingRef.current) {
      return
    }

    const amount = Number(paymentForm.amount)
    const remaining = paymentRemainingOf(paymentTarget)

    if (remaining <= 0) {
      setPaymentError(true)
      setPaymentErrorMessage(strings.PAYMENT_ALREADY_PAID)
      return
    }

    if (!paymentForm.date || !Number.isFinite(amount) || amount <= 0) {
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

      helper.error(error, detail || undefined)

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
      const detail = apiErrorMessage(error)
      helper.error(error, detail || undefined)
      setReverseError(detail.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '') || strings.REVERSE_ERROR)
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

            <Typography component="h1" className="agency-maintenance__title">{strings.TITLE}<HelpIcon text={`${strings.HELP_EXPENSE_FORM} ${helpStrings.HELP_EXPENSE_PAID}`} /></Typography>

            <Typography className="agency-maintenance__subtitle">{strings.SUBTITLE}</Typography>

          </div>

          <Button variant="contained" startIcon={<AddRoundedIcon />} className="agency-maintenance__action" onClick={openNew} disabled={!canManageExpenses}>

            {strings.ADD}

          </Button>

        </div>


        {loadError && <Alert severity="error" className="agency-maintenance__alert" action={<Button color="inherit" size="small" onClick={() => void onLoad(UserService.getCurrentUser() || undefined)}>{feedbackStrings.RETRY}</Button>}>{strings.LOAD_ERROR}</Alert>}

        {completionFeedback && <Alert severity={completionFeedback.severity} className="agency-maintenance__alert" aria-live="polite" onClose={() => setCompletionFeedback(null)}>{completionFeedback.message}</Alert>}



        {/* 25 Dec 2026 (simplify) - recurrent work first: what is due
            now, one Complete button, one form, next created auto. */}
        <section className="agency-maintenance__panel" aria-label={strings.DUE_NOW}>
          <div className="agency-maintenance__section-heading">
            <Typography component="h2">{strings.DUE_NOW}</Typography>
            <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={openScheduleNew} disabled={cars.length === 0 || !canManageExpenses}>{strings.ADD_SCHEDULE}</Button>
          </div>
          {(() => {
            const dueSchedules = schedules
              .filter((schedule) => schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue || schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Due)
              .sort((a, b) => {
                const rank = (row: bookcarsTypes.MaintenanceSchedule) => row.status === bookcarsTypes.MaintenanceScheduleStatus.Overdue ? 0 : 1
                if (rank(a) !== rank(b)) return rank(a) - rank(b)
                const at = a.nextDueDate ? new Date(a.nextDueDate).getTime() : Infinity
                const bt = b.nextDueDate ? new Date(b.nextDueDate).getTime() : Infinity
                return at - bt
              })
            if (dueSchedules.length === 0) {
              return <div className="agency-maintenance__empty">{strings.DUE_NOW_EMPTY}</div>
            }
            return dueSchedules.map((schedule) => (
              <div className="agency-maintenance__schedule-row" key={schedule._id}>
                <div><strong>{schedule.title}</strong><span>{!schedule.car || typeof schedule.car === 'string' ? '—' : `${schedule.car.name || '—'}${schedule.car.licensePlate ? ` · ${schedule.car.licensePlate}` : ''}`}</span></div>
                <span>{schedule.nextDueDate ? formatDate(schedule.nextDueDate) : '—'}{schedule.dueSoonByMileage && schedule.kmUntilDue !== undefined && schedule.kmUntilDue !== null ? ` · ${schedule.kmUntilDue} km` : ''}</span>
                <span className={`agency-maintenance__status agency-maintenance__status--${schedule.status}`}>{scheduleStatusLabel(schedule.status)}</span>
                {canManageExpenses && <span className="agency-maintenance__actions"><Button size="small" variant="contained" onClick={() => openCompleteService(schedule)}>{strings.COMPLETE_SERVICE}</Button></span>}
              </div>
            ))
          })()}
        </section>

        {canReadReports && <RecurringObligations cars={cars} canManage={canManageExpenses} />}


        {canReadExpenses && (<>
        <div className="agency-maintenance__summary">

          <Card><CardContent><span className="agency-maintenance__summary-icon"><BuildRoundedIcon /></span><small>{strings.TOTAL}</small><strong>{loading ? '—' : formatAmount(total)}</strong></CardContent></Card>

          <Card><CardContent><span className="agency-maintenance__summary-icon agency-maintenance__summary-icon--blue"><ReceiptLongRoundedIcon /></span><small>{strings.RECORDS}</small><strong>{loading ? '—' : expenses.length}</strong></CardContent></Card>

          <Card><CardContent><span className="agency-maintenance__summary-icon"><CalendarMonthRoundedIcon /></span><small>{strings.SCHEDULES}</small><strong>{loading ? '—' : schedules.length}</strong></CardContent></Card>

        </div>


        <section className="agency-maintenance__panel">

          <div className="agency-maintenance__toolbar">

            <TextField size="small" placeholder={strings.SEARCH} slotProps={{ htmlInput: { 'aria-label': strings.SEARCH } }} value={keyword} onChange={(event) => setKeyword(event.target.value)} />

            <TextField size="small" select label={strings.TYPE} value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>

              <MenuItem value="">{strings.ALL_TYPES}</MenuItem>

              {Object.values(bookcarsTypes.MaintenanceExpenseType).map((type) => <MenuItem value={type} key={type}>{typeLabel(type)}</MenuItem>)}

            </TextField>

            <TextField size="small" select label={strings.CATEGORY} value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>

              <MenuItem value="">{strings.ALL_CATEGORIES}</MenuItem>

              <MenuItem value="none">{strings.NO_CATEGORY}</MenuItem>

              {categories.filter((category) => category.active).map((category) => <MenuItem value={category._id} key={category._id}>{category.name}</MenuItem>)}

            </TextField>

          </div>

          <div className="agency-maintenance__table-head">

            <span>{strings.DATE}</span><span>{strings.TYPE}</span><span>{strings.VEHICLE}</span><span>{strings.AMOUNT}</span><span>{strings.MILEAGE}</span><span>{strings.VENDOR}</span><span>{strings.ACTIONS}</span>

          </div>

          {loading ? (

            <div className="agency-maintenance__empty">…</div>

          ) : filtered.length === 0 ? (

            <div className="agency-maintenance__empty"><BuildRoundedIcon /><p>{strings.EMPTY}</p></div>

          ) : filtered.map((expense) => (

            <div className="agency-maintenance__row" key={expense._id}>

              <span className="agency-maintenance__date">{formatDate(expense.date)}</span>

              <span><span className="agency-maintenance__type">{typeLabel(expense.type)}</span>{expense.category && <span className="agency-maintenance__type"> — {typeof expense.category === 'string' ? (categories.find((category) => category._id === expense.category)?.name || strings.NO_CATEGORY) : expense.category.name}</span>}</span>

              <strong className="agency-maintenance__vehicle">{carName(expense)}</strong>

              <span><strong>{formatAmount(expense.amount)}</strong>{' '}<span className="agency-maintenance__type">{paymentStatusLabel(paymentStatusOf(expense))}</span></span>

              <span>{expense.mileage ? `${new Intl.NumberFormat(uiLocale()).format(expense.mileage)} km` : '—'}</span>

              <span>{expense.vendor || expense.note || '—'}</span>

              {canManageExpenses && <span className="agency-maintenance__actions">

                <Button size="small" aria-label={strings.RECORD_PAYMENT} disabled={paymentRemainingOf(expense) <= 0} title={paymentRemainingOf(expense) <= 0 ? strings.PAYMENT_ALREADY_PAID : undefined} onClick={() => openPayment(expense)}>{strings.RECORD_PAYMENT}</Button>

                <Button size="small" aria-label={strings.EXPENSE_PAYMENTS} onClick={() => openPayments(expense)}>{strings.EXPENSE_PAYMENTS}</Button>

                <Button size="small" aria-label={strings.HISTORY} onClick={() => openHistory(expense)}>{strings.HISTORY}</Button>

                <Button size="small" aria-label={strings.EDIT} onClick={() => openEdit(expense)}><EditRoundedIcon /></Button>

                <Button size="small" color="error" aria-label={strings.DELETE} disabled={(expense.paidAmount ?? 0) > 0} title={(expense.paidAmount ?? 0) > 0 ? strings.DELETE_BLOCKED_PAID : undefined} onClick={() => { setDeleteTarget(expense); setDeleteReason(''); setDeleteError(false) }}><DeleteOutlineRoundedIcon /></Button>

              </span>}

            </div>

          ))}

        </section>

        {unlinkedPayments.length > 0 && <section className="agency-maintenance__panel" aria-label={strings.UNLINKED_PAYMENTS}>
          <div className="agency-maintenance__section-heading">
            <Typography component="h2">{strings.UNLINKED_PAYMENTS}</Typography>
          </div>
          {linkError && <Alert severity="error" className="agency-maintenance__alert">{linkError}</Alert>}
          {linkSuccess && <Alert severity="success" className="agency-maintenance__alert">{strings.EXPENSE_PAYMENT_LINKED}</Alert>}
          {unlinkedPayments.length === 0 ? <div className="agency-maintenance__empty">{strings.UNLINKED_PAYMENTS_NONE}</div> : unlinkedPayments.map((payment) => {
            const supplierId = typeof payment.supplier === 'string' ? payment.supplier : payment.supplier?._id || ''
            const isBank = payment.method !== bookcarsTypes.RentalPaymentMethod.Cash
            const account = isBank ? bookcarsTypes.CashAccountType.Bank : bookcarsTypes.CashAccountType.Cash
            const session = openSessions[`${supplierId}:${account}`]
            const noSession = sessionsLoaded && !session
            const vendor = typeof payment.expense === 'string' ? '' : payment.expense?.vendor || ''
            return (
              <div className="agency-maintenance__schedule-row" key={payment._id}>
                <div><strong>{formatAmount(payment.amount)}</strong><span>{formatDate(payment.date)}{vendor ? ` — ${vendor}` : ''}</span></div>
                <span>{paymentMethodLabel(payment.method)}</span>
                <span>{noSession ? strings.NO_SESSION_OPEN : ''}</span>
                {canManageExpenses && <span className="agency-maintenance__actions"><Button size="small" disabled={!sessionsLoaded || !session || linkingId === payment._id} onClick={() => handleLinkPayment(payment)}>{strings.LINK_SESSION}</Button></span>}
              </div>
            )
          })}
        </section>}
        </>)}

        <section className="agency-maintenance__panel" aria-label={strings.SCHEDULES}>

          <div className="agency-maintenance__section-heading">

            <Typography component="h2">{strings.SCHEDULES}</Typography>

            <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={openScheduleNew} disabled={cars.length === 0 || !canManageExpenses}>{strings.ADD_SCHEDULE}</Button>

          </div>

          {(() => {
            // Active alarms only (fullproc C): completed history grew
            // this list forever and hid the live alarms. The next
            // alarm created on completion is what the operator checks.
            const activeSchedules = schedules.filter((schedule) => schedule.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed)
            if (activeSchedules.length === 0) {
              return <div className="agency-maintenance__empty">{strings.NO_SCHEDULES}</div>
            }
            return activeSchedules.map((schedule) => {
              const dueKm = schedule.effectiveNextDueMileage ?? schedule.nextDueMileage
              return <div className="agency-maintenance__schedule-row" key={schedule._id}><div><strong>{schedule.title}</strong><span>{!schedule.car || typeof schedule.car === 'string' ? '—' : `${schedule.car.name || '—'}${schedule.car.licensePlate ? ` · ${schedule.car.licensePlate}` : ''}`}</span></div><span>{schedule.nextDueDate ? formatDate(schedule.nextDueDate) : '—'}{dueKm ? ` · ${new Intl.NumberFormat(uiLocale()).format(dueKm)} km` : ''}</span><span className={`agency-maintenance__status agency-maintenance__status--${schedule.status}`}>{scheduleStatusLabel(schedule.status)}{schedule.dueSoonByMileage && schedule.kmUntilDue !== undefined && schedule.kmUntilDue !== null ? ` · ${schedule.kmUntilDue} km` : ''}</span>{canManageExpenses && <span className="agency-maintenance__actions"><Button size="small" aria-label={strings.EDIT} onClick={() => openScheduleEdit(schedule)}><EditRoundedIcon /></Button><Button size="small" onClick={() => openCompleteService(schedule)}>{strings.COMPLETE_SERVICE}</Button><Button size="small" color="error" aria-label={strings.DELETE} disabled={!canDeleteSchedule} title={!canDeleteSchedule ? strings.SCHEDULE_DELETE_OWNER_ONLY : undefined} onClick={() => { setScheduleDeleteTarget(schedule); setDeleteReason(''); setDeleteError(false) }}><DeleteOutlineRoundedIcon /></Button></span>}</div>
            })
          })()}
        </section>

        {canReadExpenses && (<>
        <section className="agency-maintenance__panel" aria-label={strings.WORK_ORDERS}>

          <div className="agency-maintenance__section-heading">

            <Typography component="h2">{strings.WORK_ORDERS}</Typography>

            <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={openWorkOrderNew} disabled={cars.length === 0 || !canManageExpenses}>{strings.ADD_WORK_ORDER}</Button>

          </div>

          {workOrders.length === 0 ? <div className="agency-maintenance__empty">{strings.NO_WORK_ORDERS}</div> : workOrders.map((workOrder) => <div className="agency-maintenance__schedule-row" key={workOrder._id}><div><strong>{workOrder.title}</strong><span>{workOrderCarName(workOrder)}</span></div><span>{formatDate(workOrder.scheduledStart)} → {formatDate(workOrder.scheduledEnd)}</span><span className={`agency-maintenance__status agency-maintenance__status--${workOrder.status}`}>{workOrderStatusLabel(workOrder.status)}</span>{workOrder.stale && (<span className="agency-maintenance__status agency-maintenance__status--overdue">{strings.STALE}</span>)}<span>{strings.LINKED_EXPENSES}: {workOrder.expenseCount || 0} · {formatAmount(workOrder.expenseTotal || 0)}</span>{canManageExpenses && <span className="agency-maintenance__actions">{workOrder.status !== bookcarsTypes.WorkOrderStatus.Completed && workOrder.status !== bookcarsTypes.WorkOrderStatus.Cancelled && <Button size="small" variant="contained" onClick={() => openWorkOrderEdit(workOrder, true)}>{strings.COMPLETED}</Button>}<Button size="small" aria-label={strings.EDIT} onClick={() => openWorkOrderEdit(workOrder)}><EditRoundedIcon /></Button><Button size="small" color="error" aria-label={strings.DELETE} disabled={(workOrder.expenseCount || 0) > 0} title={(workOrder.expenseCount || 0) > 0 ? strings.DELETE_BLOCKED_LINKED : undefined} onClick={() => { setWorkOrderDeleteTarget(workOrder); setDeleteReason(''); setDeleteError(false) }}><DeleteOutlineRoundedIcon /></Button></span>}</div>)}

        </section>

        <section className="agency-maintenance__panel" aria-label={strings.CATEGORIES}>

          <div className="agency-maintenance__section-heading">

            <Typography component="h2">{strings.CATEGORIES}<HelpIcon text={strings.HELP_CATEGORY} /></Typography>

            <Button size="small" variant="outlined" startIcon={<AddRoundedIcon />} onClick={openCategoryNew} disabled={!canManageExpenses}>{strings.ADD_CATEGORY}</Button>

          </div>

          {categories.length === 0 ? <div className="agency-maintenance__empty">{strings.NO_CATEGORIES}</div> : categories.map((category) => <div className="agency-maintenance__schedule-row" key={category._id} style={{ opacity: category.active ? 1 : 0.5 }}><div><span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: category.color || '#9e9e9e', marginRight: 8 }} /><strong>{category.name}</strong></div>{canManageExpenses && <span className="agency-maintenance__actions"><Button size="small" aria-label={strings.EDIT} onClick={() => openCategoryEdit(category)}><EditRoundedIcon /></Button><Button size="small" color="error" aria-label={strings.DELETE} onClick={() => { setCategoryDeleteTarget(category); setDeleteReason(''); setDeleteError(false) }}><DeleteOutlineRoundedIcon /></Button></span>}</div>)}

        </section>

        {(report?.categories.length || report?.byCategory?.length) ? <section className="agency-maintenance__panel" aria-label={strings.CATEGORY_REPORT}>

          <div className="agency-maintenance__section-heading"><Typography component="h2">{strings.CATEGORY_REPORT}</Typography><strong>{report ? formatAmount(report.total) : '—'}</strong></div>

          {report?.categories.length ? report.categories.map((row) => <div className="agency-maintenance__report-row" key={row.category}><span>{typeLabel(row.category as bookcarsTypes.MaintenanceExpenseType)}</span><span>{row.count} · {row.receipts} {strings.RECEIPTS} · {strings.PAID} {formatAmount(row.paidTotal ?? 0)}{row.untracked ? ` (${row.untracked} ${strings.UNPAID})` : ''}</span><strong>{formatAmount(row.total)}</strong></div>) : <div className="agency-maintenance__empty">{strings.NO_REPORT}</div>}
          {report?.byCategory?.length ? (<><div className="agency-maintenance__section-heading"><Typography component="h3">{strings.BY_CATEGORY}<HelpIcon text={strings.HELP_REPORT} /></Typography></div>{report.byCategory.map((row) => <div className="agency-maintenance__report-row" key={row.category || 'none'}><span>{row.name || strings.UNCATEGORISED}</span><span>{row.count} - {row.receipts} {strings.RECEIPTS} - {strings.PAID} {formatAmount(row.paidTotal ?? 0)}{row.untracked ? ` (${row.untracked} ${strings.UNPAID})` : ''}</span><strong>{formatAmount(row.total)}</strong></div>)}</>) : null}

        </section> : null}
        </>)}

        <MaintenanceGuide />

      </div>

      )}


      <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} fullWidth maxWidth="sm">

        <DialogTitle>{selected ? strings.EDIT : strings.NEW}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {formError && <Alert severity="error">{formErrorMessage || strings.SAVE_ERROR}</Alert>}

          <TextField select fullWidth label={strings.VEHICLE} value={form.car} onChange={setField('car')}>

            <MenuItem value="">{strings.GENERAL_EXPENSE}</MenuItem>

            {cars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}

          </TextField>

          {isAdmin && !selected && !form.car && (
            <TextField select fullWidth required label={strings.AGENCY} value={adminSupplier} onChange={(event) => { setAdminSupplier(event.target.value); setForm((current) => ({ ...current, category: '', workOrder: '' })) }}>
              {suppliers.map((supplier) => <MenuItem value={supplier._id} key={supplier._id}>{supplier.fullName || supplier.email}</MenuItem>)}
            </TextField>
          )}

          <div className="agency-maintenance__form-grid">

            <TextField select fullWidth required label={strings.TYPE} value={form.type} onChange={setField('type')}>

              {Object.values(bookcarsTypes.MaintenanceExpenseType).map((type) => <MenuItem value={type} key={type}>{typeLabel(type)}</MenuItem>)}

            </TextField>

            <TextField fullWidth required type="date" label={strings.DATE} value={form.date} onChange={setField('date')} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth required type="number" label={strings.AMOUNT} value={form.amount} onChange={setField('amount')} inputProps={{ min: 0.01, step: 0.01, max: MAX_MONEY_AMOUNT }} />

            <TextField select fullWidth label={strings.CATEGORY} value={form.category} onChange={setField('category')}>

              <MenuItem value="">{strings.NO_CATEGORY}</MenuItem>

              {categories.filter((category) => category.active).map((category) => <MenuItem value={category._id} key={category._id}>{category.name}</MenuItem>)}

            </TextField>

            <TextField select fullWidth label={strings.WORK_ORDER} value={form.workOrder} onChange={setField('workOrder')}>

              <MenuItem value="">—</MenuItem>

              {workOrders.filter((workOrder) => !form.car || (typeof workOrder.car === 'string' ? workOrder.car === form.car : workOrder.car?._id === form.car)).map((workOrder) => <MenuItem value={workOrder._id} key={workOrder._id}>{workOrder.title}</MenuItem>)}

            </TextField>

            {selected && <Typography variant="body2">{strings.PAYMENT_STATUS}: {paymentStatusLabel(paymentStatusOf(selected))} · {strings.PAID}: {formatAmount(selected.paidAmount ?? 0)}</Typography>}

            <TextField fullWidth type="number" label={strings.MILEAGE} value={form.mileage} onChange={setField('mileage')} inputProps={{ min: 0, step: 1 }} />

          </div>

          <TextField fullWidth label={strings.VENDOR} value={form.vendor} onChange={setField('vendor')} inputProps={{ maxLength: 160 }} />

          {!selected && (
            <TextField select fullWidth label={strings.PAID_HOW} value={form.paidHow} onChange={(event) => setForm((current) => ({ ...current, paidHow: event.target.value as 'unpaid' | 'cash' | 'bank' }))}>
              <MenuItem value="unpaid">{strings.NOT_PAID_YET}</MenuItem>
              <MenuItem value="cash">{strings.PAID_CASH}</MenuItem>
              <MenuItem value="bank">{strings.PAID_BANK}</MenuItem>
            </TextField>
          )}

          <input aria-label={strings.RECEIPT} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setReceiptFile(event.target.files?.[0] || null)} />

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={form.note} onChange={setField('note')} inputProps={{ maxLength: 1000 }} />

          {selected && <TextField fullWidth label={strings.UPDATE_REASON} value={form.reason} onChange={setField('reason')} inputProps={{ maxLength: 1000 }} />}

        </DialogContent>

        <DialogActions>

          <Button onClick={() => setDialogOpen(false)} disabled={saving}>{strings.CANCEL}</Button>

          <Button variant="contained" onClick={handleSave} disabled={saving || (isAdmin && !selected && !form.car && !adminSupplier)}>{strings.SAVE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={categoryDialogOpen} onClose={() => !categorySaving && setCategoryDialogOpen(false)} fullWidth maxWidth="xs">

        <DialogTitle>{selectedCategory ? strings.EDIT_CATEGORY : strings.NEW_CATEGORY}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {categoryFormError && <Alert severity="error">{categoryFormErrorMessage || strings.CATEGORY_SAVE_ERROR}</Alert>}

          {isAdmin && (
            <TextField select fullWidth required label={strings.AGENCY} value={adminSupplier} onChange={(event) => setAdminSupplier(event.target.value)}>

              {suppliers.map((supplier) => <MenuItem value={supplier._id} key={supplier._id}>{supplier.fullName || supplier.email}</MenuItem>)}

            </TextField>
          )}

          <TextField fullWidth required label={strings.CATEGORY_NAME} value={categoryForm.name} onChange={(event) => setCategoryForm((current) => ({ ...current, name: event.target.value }))} inputProps={{ maxLength: 100 }} />

          <TextField fullWidth label={strings.CATEGORY_COLOR} value={categoryForm.color} onChange={(event) => setCategoryForm((current) => ({ ...current, color: event.target.value }))} inputProps={{ maxLength: 7 }} placeholder="#2e7d32" />

          {selectedCategory && <FormControlLabel control={<Checkbox checked={categoryForm.active} onChange={(event) => setCategoryForm((current) => ({ ...current, active: event.target.checked }))} />} label={strings.ACTIVE} />}

        </DialogContent>

        <DialogActions>

          <Button onClick={() => setCategoryDialogOpen(false)} disabled={categorySaving}>{strings.CANCEL}</Button>

          <Button variant="contained" onClick={handleCategorySave} disabled={categorySaving}>{strings.SAVE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={!!categoryDeleteTarget} onClose={() => setCategoryDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent>{strings.DELETE_CATEGORY_CONFIRM}<TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} /></DialogContent>

        <DialogActions>

          <Button onClick={() => setCategoryDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleCategoryDelete} disabled={deleteBusy}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={scheduleDialogOpen} onClose={() => !scheduleSaving && setScheduleDialogOpen(false)} fullWidth maxWidth="sm">

        <DialogTitle>{selectedSchedule ? strings.EDIT_SCHEDULE : strings.NEW_SCHEDULE}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {scheduleFormError && <Alert severity="error">{scheduleFormErrorMessage || strings.SCHEDULE_SAVE_ERROR}</Alert>}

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

            {cars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}

          </TextField>

          <TextField fullWidth required label={strings.SCHEDULE_TITLE} value={scheduleForm.title} onChange={(event) => setScheduleForm((current) => ({ ...current, title: event.target.value }))} inputProps={{ maxLength: 200 }} />

          <div className="agency-maintenance__form-grid">

            <TextField select fullWidth required label={strings.TYPE} value={scheduleForm.type} onChange={(event) => {
              const type = event.target.value as bookcarsTypes.MaintenanceExpenseType
              setScheduleForm((current) => ({
                ...current,
                type,
                // Title follows the type until the operator writes
                // his own (no more typing "Oil" twice).
                title: !current.title.trim() || current.title === typeLabel(current.type) ? typeLabel(type) : current.title,
              }))
            }}>
              {[...new Set([scheduleForm.type, ...SCHEDULE_TYPES])].map((type) => <MenuItem value={type} key={type}>{typeLabel(type)}</MenuItem>)}</TextField>
            {/* Category hidden in schedule setup (fullproc C): it was
                noise here and let the same service exist twice under
                two categories. Existing category is preserved. */}

            <TextField fullWidth required={!scheduleForm.intervalKm} type="date" label={strings.NEXT_DUE} value={scheduleForm.nextDueDate} onChange={(event) => { setScheduleDueTouched((current) => ({ ...current, date: true })); setScheduleForm((current) => ({ ...current, nextDueDate: event.target.value })) }} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth type="number" label={strings.INTERVAL_DAYS} value={scheduleForm.intervalDays} onChange={(event) => {
              const value = event.target.value
              const days = Number(value)
              setScheduleForm((current) => ({
                ...current,
                intervalDays: value,
                nextDueDate: scheduleDueTouched.date
                  ? current.nextDueDate
                  : Number.isFinite(days) && days > 0
                    ? new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
                    : '',
              }))
            }} inputProps={{ min: 1, step: 1 }} />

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
            }} inputProps={{ min: 1, step: 1 }} />

            <TextField fullWidth type="number" label={strings.NEXT_MILEAGE} value={scheduleForm.nextDueMileage} onChange={(event) => { setScheduleDueTouched((current) => ({ ...current, km: true })); setScheduleForm((current) => ({ ...current, nextDueMileage: event.target.value })) }} inputProps={{ min: 0, step: 1 }} />

            <div>

              <Typography variant="body2">{`${strings.STATUS}: ${scheduleStatusLabel(derivedScheduleStatus(scheduleForm.status, scheduleForm.nextDueDate))}`}</Typography>

              <Typography variant="caption" color="textSecondary">{strings.STATUS_DERIVED_HINT}</Typography>

              <FormControlLabel control={<Checkbox checked={scheduleForm.status === bookcarsTypes.MaintenanceScheduleStatus.Completed} onChange={(event) => setScheduleForm((current) => ({ ...current, status: event.target.checked ? bookcarsTypes.MaintenanceScheduleStatus.Completed : bookcarsTypes.MaintenanceScheduleStatus.Upcoming }))} />} label={strings.COMPLETED} />

            </div>

          </div>

          {(() => {
            const car = cars.find((row) => row._id === scheduleForm.car)
            const dueParts = [
              scheduleForm.nextDueDate ? formatDate(new Date(`${scheduleForm.nextDueDate}T12:00:00`)) : '',
              scheduleForm.nextDueMileage ? `${new Intl.NumberFormat(uiLocale()).format(Number(scheduleForm.nextDueMileage))} km` : '',
            ].filter(Boolean)
            if (!dueParts.length) return null
            return <Alert severity="info">{strings.SCHEDULE_PREVIEW.replace('{due}', dueParts.join(' · ')).replace('{current}', car?.odometerKm ? new Intl.NumberFormat(uiLocale()).format(car.odometerKm) : '—')}</Alert>
          })()}

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={scheduleForm.note} onChange={(event) => setScheduleForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions><Button onClick={() => setScheduleDialogOpen(false)} disabled={scheduleSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handleScheduleSave} disabled={scheduleSaving || cars.length === 0}>{strings.SAVE_SCHEDULE}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent>

          <Typography>{strings.DELETE_CONFIRM}</Typography>

          <TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} />

        </DialogContent>

        <DialogActions>

          <Button onClick={() => setDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleDelete} disabled={deleteBusy}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={!!scheduleDeleteTarget} onClose={() => setScheduleDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent>{strings.DELETE_SCHEDULE_CONFIRM}<TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} /></DialogContent>

        <DialogActions>

          <Button onClick={() => setScheduleDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleScheduleDelete} disabled={deleteBusy}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={completeTarget !== null} onClose={() => !completeSaving && setCompleteTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{strings.COMPLETE_SERVICE}{completeTarget ? ` — ${completeTarget.title}` : ''}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {completeTarget && <Typography variant="body2">{!completeTarget.car || typeof completeTarget.car === 'string' ? '—' : `${completeTarget.car.name || '—'}${completeTarget.car.licensePlate ? ` · ${completeTarget.car.licensePlate}` : ''}`}</Typography>}

          {completeError && <Alert severity="error">{completeErrorMessage || strings.COMPLETE_SERVICE_ERROR}</Alert>}

          <TextField fullWidth required type="date" label={strings.SERVICE_DATE} value={completeForm.serviceDate} onChange={(event) => setCompleteForm((current) => ({ ...current, serviceDate: event.target.value }))} InputLabelProps={{ shrink: true }} />

          <TextField fullWidth required={!!completeTarget?.intervalKm} type="number" label={strings.MILEAGE} value={completeForm.odometerKm} onChange={(event) => setCompleteForm((current) => ({ ...current, odometerKm: event.target.value }))} inputProps={{ min: 0, step: 1 }} />

          <TextField select fullWidth label={strings.WORK_ORDER} value={completeForm.workOrderId} onChange={(event) => setCompleteForm((current) => ({ ...current, workOrderId: event.target.value }))}>

            <MenuItem value="">—</MenuItem>

            {completeWorkOrders.map((workOrder) => <MenuItem value={workOrder._id} key={workOrder._id}>{workOrder.title}</MenuItem>)}

          </TextField>

          <div className="agency-maintenance__form-grid">
            <TextField fullWidth type="number" label={strings.COMPLETE_COST} value={completeForm.cost} onChange={(event) => setCompleteForm((current) => ({ ...current, cost: event.target.value }))} inputProps={{ min: 0.01, step: 0.01, max: MAX_MONEY_AMOUNT }} helperText={strings.COMPLETE_COST_HINT} />
            <TextField select fullWidth label={strings.PAID_HOW} value={completeForm.paidHow} onChange={(event) => setCompleteForm((current) => ({ ...current, paidHow: event.target.value as 'unpaid' | 'cash' | 'bank' }))} disabled={completeForm.cost.trim() === ''}>
              <MenuItem value="unpaid">{strings.NOT_PAID_YET}</MenuItem>
              <MenuItem value="cash">{strings.PAID_CASH}</MenuItem>
              <MenuItem value="bank">{strings.PAID_BANK}</MenuItem>
            </TextField>
          </div>

          <TextField fullWidth label={strings.VENDOR} value={completeForm.vendor} onChange={(event) => setCompleteForm((current) => ({ ...current, vendor: event.target.value }))} inputProps={{ maxLength: 160 }} />

          {completeForm.paidHow === 'cash' && completeCashSession === 'none' && <Alert severity="warning">{strings.PAYMENT_NO_CASH_SESSION}</Alert>}

          <Typography variant="body2">{strings.NEXT_AUTO}{completeTarget?.intervalDays ? ` · ${completeTarget.intervalDays}d` : ''}{completeTarget?.intervalKm ? ` · ${new Intl.NumberFormat(uiLocale()).format(completeTarget.intervalKm)} km` : ''}</Typography>

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={completeForm.note} onChange={(event) => setCompleteForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions><Button onClick={() => setCompleteTarget(null)} disabled={completeSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handleCompleteService} disabled={completeSaving || (completeForm.paidHow === 'cash' && completeCashSession === 'none')}>{strings.COMPLETE_SERVICE}</Button></DialogActions>

      </Dialog>


      <Dialog open={workOrderDialogOpen} onClose={() => !workOrderSaving && setWorkOrderDialogOpen(false)} fullWidth maxWidth="sm">

        <DialogTitle>{selectedWorkOrder ? strings.EDIT_WORK_ORDER : strings.NEW_WORK_ORDER}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {workOrderFormError && <Alert severity="error">{workOrderFormErrorMessage || strings.WORK_ORDER_SAVE_ERROR}</Alert>}

          <TextField select fullWidth required label={strings.VEHICLE} value={workOrderForm.car} onChange={(event) => setWorkOrderForm((current) => ({ ...current, car: event.target.value }))}>

            {cars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}

          </TextField>

          <TextField fullWidth required label={strings.WORK_ORDER_TITLE} value={workOrderForm.title} onChange={(event) => setWorkOrderForm((current) => ({ ...current, title: event.target.value }))} inputProps={{ maxLength: 200 }} />

          <TextField select fullWidth label={strings.LINKED_SCHEDULE} value={workOrderForm.schedule} onChange={(event) => setWorkOrderForm((current) => ({ ...current, schedule: event.target.value }))}>

            <MenuItem value="">{strings.NO_LINKED_SCHEDULE}</MenuItem>

            {schedules
              .filter((schedule) => schedule.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed
                && (typeof schedule.car === 'string' ? schedule.car : schedule.car?._id || '') === workOrderForm.car)
              .map((schedule) => <MenuItem value={schedule._id} key={schedule._id}>{schedule.title}</MenuItem>)}

          </TextField>

          <div className="agency-maintenance__form-grid">

            <TextField select fullWidth required label={strings.TYPE} value={workOrderForm.type} onChange={(event) => setWorkOrderForm((current) => ({ ...current, type: event.target.value as bookcarsTypes.MaintenanceExpenseType }))}>{Object.values(bookcarsTypes.MaintenanceExpenseType).map((type) => <MenuItem value={type} key={type}>{typeLabel(type)}</MenuItem>)}</TextField>

            <TextField select fullWidth required label={strings.STATUS} value={workOrderForm.status} onChange={(event) => setWorkOrderForm((current) => ({ ...current, status: event.target.value as bookcarsTypes.WorkOrderStatus }))}>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.Scheduled}>{strings.WO_SCHEDULED}</MenuItem>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.InProgress}>{strings.WO_IN_PROGRESS}</MenuItem>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.Completed}>{strings.COMPLETED}</MenuItem>

              <MenuItem value={bookcarsTypes.WorkOrderStatus.Cancelled}>{strings.WO_CANCELLED}</MenuItem>

            </TextField>

            <TextField fullWidth required type="date" label={strings.START} value={workOrderForm.scheduledStart} onChange={(event) => setWorkOrderForm((current) => ({ ...current, scheduledStart: event.target.value }))} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth required type="date" label={strings.END} value={workOrderForm.scheduledEnd} onChange={(event) => setWorkOrderForm((current) => ({ ...current, scheduledEnd: event.target.value }))} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth type="number" label={strings.MILEAGE} value={workOrderForm.odometer} onChange={(event) => setWorkOrderForm((current) => ({ ...current, odometer: event.target.value }))} inputProps={{ min: 0, step: 1 }} />

          </div>

          <TextField fullWidth label={strings.VENDOR} value={workOrderForm.vendor} onChange={(event) => setWorkOrderForm((current) => ({ ...current, vendor: event.target.value }))} inputProps={{ maxLength: 160 }} />

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={workOrderForm.note} onChange={(event) => setWorkOrderForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions><Button onClick={() => setWorkOrderDialogOpen(false)} disabled={workOrderSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handleWorkOrderSave} disabled={workOrderSaving || cars.length === 0}>{strings.SAVE_WORK_ORDER}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!workOrderDeleteTarget} onClose={() => setWorkOrderDeleteTarget(null)} maxWidth="xs" fullWidth>

        <DialogTitle>{strings.DELETE}</DialogTitle>

        <DialogContent>{strings.DELETE_WORK_ORDER_CONFIRM}<TextField fullWidth required label={strings.DELETE_REASON} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} error={deleteError} helperText={deleteError ? strings.DELETE_REASON_REQUIRED : ''} inputProps={{ maxLength: 1000 }} sx={{ mt: 2 }} /></DialogContent>

        <DialogActions>

          <Button onClick={() => setWorkOrderDeleteTarget(null)}>{strings.CANCEL}</Button>

          <Button color="error" variant="contained" onClick={handleWorkOrderDelete} disabled={deleteBusy}>{strings.DELETE}</Button>

        </DialogActions>

      </Dialog>


      <Dialog open={!!paymentTarget} onClose={() => !paymentSaving && setPaymentTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{strings.RECORD_PAYMENT}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {paymentError && <Alert severity="error">{paymentErrorMessage || strings.PAYMENT_SAVE_ERROR}</Alert>}

          {paymentTarget && <Typography variant="body2">{strings.PAYMENT_REMAINING.replace('{amount}', formatAmount(paymentRemainingOf(paymentTarget)))}</Typography>}

          {paymentForm.method === bookcarsTypes.RentalPaymentMethod.Cash && paymentCashSession === 'none' && <Alert severity="warning">{strings.PAYMENT_NO_CASH_SESSION}</Alert>}

          {paymentForm.method !== bookcarsTypes.RentalPaymentMethod.Cash && paymentBankSession === 'none' && <Alert severity="warning">{strings.PAYMENT_NO_BANK_SESSION}</Alert>}

          <div className="agency-maintenance__form-grid">

            <TextField fullWidth required type="date" label={strings.DATE} value={paymentForm.date} onChange={(event) => setPaymentForm((current) => ({ ...current, date: event.target.value }))} InputLabelProps={{ shrink: true }} />

            <TextField fullWidth required type="number" label={strings.AMOUNT} value={paymentForm.amount} onChange={(event) => setPaymentForm((current) => ({ ...current, amount: event.target.value }))} inputProps={{ min: 0.01, step: 0.01, max: paymentTarget ? paymentRemainingOf(paymentTarget) : MAX_MONEY_AMOUNT }} />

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

              <MenuItem value={bookcarsTypes.RentalPaymentMethod.Other}>{strings.OTHER}</MenuItem>

            </TextField>

            <TextField fullWidth label={strings.PAYMENT_REFERENCE} value={paymentForm.reference} onChange={(event) => setPaymentForm((current) => ({ ...current, reference: event.target.value }))} inputProps={{ maxLength: 160 }} />

          </div>

          <TextField fullWidth multiline minRows={3} label={strings.NOTE} value={paymentForm.note} onChange={(event) => setPaymentForm((current) => ({ ...current, note: event.target.value }))} inputProps={{ maxLength: 1000 }} />

        </DialogContent>

        <DialogActions><Button onClick={() => setPaymentTarget(null)} disabled={paymentSaving}>{strings.CANCEL}</Button><Button variant="contained" onClick={handlePaymentSave} disabled={paymentSaving || !paymentTarget || paymentRemainingOf(paymentTarget) <= 0 || (paymentForm.method === bookcarsTypes.RentalPaymentMethod.Cash && paymentCashSession === 'none')}>{strings.SAVE}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!paymentsTarget} onClose={() => !reverseBusy && setPaymentsTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{strings.EXPENSE_PAYMENTS}</DialogTitle>

        <DialogContent className="agency-maintenance__form">

          {reverseError && <Alert severity="error">{reverseError}</Alert>}

          {paymentsLoading ? <div className="agency-maintenance__empty">…</div> : paymentRows.length === 0 ? <div className="agency-maintenance__empty">{strings.NO_PAYMENTS}</div> : paymentRows.map((payment) => (
            <div key={payment._id} className="agency-maintenance__report-row">
              <span>{formatDate(payment.date)} · {paymentMethodLabel(payment.method)}{payment.reference ? ` · ${payment.reference}` : ''}</span>
              <span><strong>{formatAmount(payment.amount)}</strong>{payment.reversedAt ? ` · ${strings.REVERSED}` : ''}</span>
              {!payment.reversedAt && canManageExpenses && (
                <Button size="small" color="error" disabled={reverseBusy || !canReversePayment} title={!canReversePayment ? strings.REVERSE_OWNER_ONLY : undefined} onClick={() => {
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

        <DialogActions><Button onClick={() => setPaymentsTarget(null)} disabled={reverseBusy}>{strings.CANCEL}</Button></DialogActions>

      </Dialog>


      <Dialog open={!!historyTarget} onClose={() => setHistoryTarget(null)} fullWidth maxWidth="sm">

        <DialogTitle>{strings.HISTORY}</DialogTitle>

        <DialogContent>

          {historyLoading ? <div className="agency-maintenance__empty">…</div> : historyRows.length === 0 ? <div className="agency-maintenance__empty">{strings.NO_HISTORY}</div> : historyRows.map((row) => (

            <div key={row._id} className="agency-maintenance__report-row">

              <span>{auditActionLabel(row.action)} · {row.createdAt ? formatDate(new Date(row.createdAt)) : '—'}</span>

              <span>{row.actor && typeof row.actor === 'object' ? row.actor.fullName : ''}{row.reason ? ` — ${row.reason}` : ''}</span>

              <span>{row.changes?.length ? `${strings.CHANGES}: ${row.changes.map((change) => `${change.field}: ${change.before ?? '—'} → ${change.after ?? '—'}`).join('; ')}` : ''}</span>

            </div>

          ))}

        </DialogContent>

        <DialogActions><Button onClick={() => setHistoryTarget(null)}>{strings.CANCEL}</Button></DialogActions>

      </Dialog>

    </Layout>

  )
}


export default Maintenance

