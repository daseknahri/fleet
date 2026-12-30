import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Autocomplete,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded'
import BuildRoundedIcon from '@mui/icons-material/BuildRounded'
import LocalGasStationRoundedIcon from '@mui/icons-material/LocalGasStationRounded'
import CleaningServicesRoundedIcon from '@mui/icons-material/CleaningServicesRounded'
import OpacityRoundedIcon from '@mui/icons-material/OpacityRounded'
import DonutLargeRoundedIcon from '@mui/icons-material/DonutLargeRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'
import ShieldRoundedIcon from '@mui/icons-material/ShieldRounded'
import AccountBalanceRoundedIcon from '@mui/icons-material/AccountBalanceRounded'
import HomeRoundedIcon from '@mui/icons-material/HomeRounded'
import PaymentsRoundedIcon from '@mui/icons-material/PaymentsRounded'
import CalculateRoundedIcon from '@mui/icons-material/CalculateRounded'
import CreditCardRoundedIcon from '@mui/icons-material/CreditCardRounded'
import GpsFixedRoundedIcon from '@mui/icons-material/GpsFixedRounded'
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import * as BookingService from '@/services/BookingService'
import {
  AddMaintenanceTypeDialog,
  MaintenanceTypeSelect,
  ManageMaintenanceTypesDialog,
  superCategoryOfCategory,
} from '@/components/MaintenanceTypeSelect'
import { categoryDisplayLabel } from '@/utils/maintenanceTypes'
import {
  EXPENSE_KINDS,
  RECURRING_FREQUENCIES,
  ExpenseKind,
  ExpenseScope,
  creditEndDate,
  defaultFrequencyOfKind,
  expenseContractFields,
  findDuplicateAgencySetup,
  obligationKindFor,
  superCategoryOfKind,
  USUAL_TYPE_KEYS,
  categoryInScopeKind,
  commonExpenseChips,
  canRepeatAsRecurrent,
} from '@/utils/expenseSimple'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import { formatAmount, formatDate } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'
import { strings } from '@/lang/expense-simple'
import { strings as recurringStrings } from '@/lang/recurring-obligations'
import { strings as maintenanceStrings } from '@/lang/maintenance'
import * as helper from '@/utils/helper'
import '@/assets/css/maintenance.css'

/**
 * 27 Dec 2026 - the ONE expense door.
 *
 * 29 Dec 2026 (Car-Pro shape, user verdict): ONE plain modal -
 * Car/agency (preselected from context) -> What is it? (common
 * chips; a chip sets type AND kind) -> Amount -> Paid / To pay ->
 * Save. Repeat, full type list, kind, date, contract, name and
 * note live under More options. Common expense = 2 required
 * actions (tap type, write amount) when the car is preselected.
 *
 * Fixed = one-time (user ruling): a single MaintenanceExpense,
 * never a recurring setup. Paper/Credit/Recurrent save a
 * RecurringObligation through the existing API. Every old creation
 * door (car page groups, Expenses tabs, QuickCreate, Cash Journal
 * banner link) opens this wizard prefilled instead of its own form.
 *
 * Roles: kinds the API would refuse are absent, not dead buttons -
 * Mechanic (no ReadReports) gets Fixed only; credit is hidden when
 * the role cannot see credit (Accountant/Mechanic/ReadOnly).
 */

export interface AddExpenseInitial {
  scope?: ExpenseScope
  carId?: string
  /** Prefilled contract link (fixed one-time car expense only). */
  bookingId?: string
  kind?: ExpenseKind
  categoryId?: string
  firstDueDate?: string
  title?: string
}

interface Props {
  open: boolean
  onClose: () => void
  cars: bookcarsTypes.Car[]
  /** Platform admin only: agencies an agency expense can belong to. */
  suppliers?: bookcarsTypes.User[]
  initial?: AddExpenseInitial
  /** False hides the Credit chip (credit-stripped roles). */
  canSeeCredit?: boolean
  /** False (Mechanic) leaves only Fixed · one-time. */
  canSeeRecurrent?: boolean
  onSaved?: (kind: ExpenseKind) => void
}

const kindLabel = (kind: ExpenseKind): string => {
  switch (kind) {
    case 'paper': return strings.KIND_PAPER
    case 'credit': return strings.KIND_CREDIT
    case 'recurrent': return strings.KIND_RECURRENT
    default: return strings.KIND_FIXED
  }
}

const kindHelp = (kind: ExpenseKind, scope: ExpenseScope): string => {
  switch (kind) {
    case 'paper':
      return scope === 'agency'
        ? `${strings.KIND_PAPER_HELP} ${strings.AGENCY_PAPER_REMINDER}`
        : strings.KIND_PAPER_HELP
    case 'credit': return strings.KIND_CREDIT_HELP
    case 'recurrent': return scope === 'car' ? strings.KIND_RECURRENT_HELP_CAR : strings.KIND_RECURRENT_HELP_AGENCY
    default: return strings.KIND_FIXED_HELP
  }
}

const systemLabel = (key: bookcarsTypes.MaintenanceExpenseType): string => {
  switch (key) {
    case bookcarsTypes.MaintenanceExpenseType.Maintenance: return maintenanceStrings.MAINTENANCE
    case bookcarsTypes.MaintenanceExpenseType.Repair: return maintenanceStrings.REPAIR
    case bookcarsTypes.MaintenanceExpenseType.Cleaning: return maintenanceStrings.CLEANING
    case bookcarsTypes.MaintenanceExpenseType.Fuel: return maintenanceStrings.FUEL
    case bookcarsTypes.MaintenanceExpenseType.Insurance: return recurringStrings.KIND_INSURANCE
    case bookcarsTypes.MaintenanceExpenseType.Oil: return maintenanceStrings.OIL
    case bookcarsTypes.MaintenanceExpenseType.Tyres: return maintenanceStrings.TYRES
    case bookcarsTypes.MaintenanceExpenseType.Battery: return maintenanceStrings.BATTERY
    case bookcarsTypes.MaintenanceExpenseType.Vignette: return recurringStrings.KIND_VIGNETTE
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique: return recurringStrings.KIND_VISITE
    case bookcarsTypes.MaintenanceExpenseType.AdBlue: return maintenanceStrings.ADBLUE
    case bookcarsTypes.MaintenanceExpenseType.Fines: return maintenanceStrings.FINES
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return recurringStrings.KIND_LOAN
    case bookcarsTypes.MaintenanceExpenseType.Rent: return recurringStrings.KIND_RENT
    case bookcarsTypes.MaintenanceExpenseType.Salaries: return recurringStrings.KIND_SALARIES
    case bookcarsTypes.MaintenanceExpenseType.Agents: return recurringStrings.KIND_AGENTS
    case bookcarsTypes.MaintenanceExpenseType.Gps: return maintenanceStrings.GPS
    case bookcarsTypes.MaintenanceExpenseType.Accounting: return recurringStrings.KIND_ACCOUNTING
    case bookcarsTypes.MaintenanceExpenseType.BankFees: return recurringStrings.KIND_BANK_FEES
    case bookcarsTypes.MaintenanceExpenseType.Bodywork: return maintenanceStrings.BODYWORK
    case bookcarsTypes.MaintenanceExpenseType.Glass: return maintenanceStrings.GLASS
    case bookcarsTypes.MaintenanceExpenseType.Electrical: return maintenanceStrings.ELECTRICAL
    case bookcarsTypes.MaintenanceExpenseType.AirConditioning: return maintenanceStrings.AIR_CONDITIONING
    case bookcarsTypes.MaintenanceExpenseType.Exhaust: return maintenanceStrings.EXHAUST
    default: return maintenanceStrings.OTHER
  }
}

const frequencyLabel = (
  frequency: bookcarsTypes.RecurringFrequency,
  customMonths?: number,
): string => {
  switch (frequency) {
    case bookcarsTypes.RecurringFrequency.Quarterly: return recurringStrings.FREQ_QUARTERLY
    case bookcarsTypes.RecurringFrequency.Semiannual: return recurringStrings.FREQ_SEMIANNUAL
    case bookcarsTypes.RecurringFrequency.Annual: return recurringStrings.FREQ_ANNUAL
    case bookcarsTypes.RecurringFrequency.Custom:
      return customMonths
        ? recurringStrings.FREQ_EVERY_MONTHS.replace('{count}', String(customMonths))
        : recurringStrings.FREQ_CUSTOM
    default: return recurringStrings.FREQ_MONTHLY
  }
}

const AddExpenseWizard = ({
  open,
  onClose,
  cars,
  suppliers,
  initial,
  canSeeCredit = true,
  canSeeRecurrent = true,
  onSaved,
}: Props) => {
  const agencyPermissions = useAgencyPermissions()
  const canManageTypes = !!agencyPermissions?.loaded
    && agencyPermissions.can(AgencyPermission.ManageExpenseCategories)

  const visibleKinds = EXPENSE_KINDS.filter((kind) => (
    (canSeeRecurrent || kind === 'fixed')
    && (canSeeCredit || kind !== 'credit')
  ))

  const [scope, setScope] = useState<ExpenseScope>('agency')
  const [carId, setCarId] = useState('')
  const [kind, setKind] = useState<ExpenseKind>('recurrent')
  const [categoryId, setCategoryId] = useState('')
  const [taxPaper, setTaxPaper] = useState(false)
  const [identity, setIdentity] = useState('')
  const [amount, setAmount] = useState('')
  const [frequency, setFrequency] = useState<bookcarsTypes.RecurringFrequency | ''>('')
  const [frequencyMonths, setFrequencyMonths] = useState('')
  const [date, setDate] = useState('')
  const [paymentsCount, setPaymentsCount] = useState('')
  const [paperDocument, setPaperDocument] = useState('')
  const [paidHow, setPaidHow] = useState<'unpaid' | 'cash' | 'bank'>('unpaid')
  const [note, setNote] = useState('')
  const [supplier, setSupplier] = useState('')
  // R5 (gap-hunt #9) — optional contract link for a fixed one-time
  // car expense (agency-paid fine/damage leg). The backend already
  // validates same-agency + same-car; this picker is the missing UI.
  const [bookingId, setBookingId] = useState('')
  const [contractOptions, setContractOptions] = useState<bookcarsTypes.Booking[]>([])
  const [categories, setCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])
  const [obligations, setObligations] = useState<bookcarsTypes.RecurringObligation[]>([])
  const [addTypeOpen, setAddTypeOpen] = useState(false)
  const [manageTypesOpen, setManageTypesOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [duplicateWarned, setDuplicateWarned] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [triedSave, setTriedSave] = useState(false)
  const savingRef = useRef(false)
  const expenseKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })

  const loadLists = useCallback(async () => {
    const [categoryRows, obligationRows] = await Promise.all([
      MaintenanceCategoryService.list().catch(() => []),
      RecurringObligationService.list().catch(() => []),
    ])
    setCategories(categoryRows || [])
    setObligations(obligationRows || [])
  }, [])

  // Each open starts from the door's prefill, never from a previous
  // half-filled expense.
  useEffect(() => {
    if (!open) {
      return
    }
    const kinds = EXPENSE_KINDS.filter((value) => (
      (canSeeRecurrent || value === 'fixed') && (canSeeCredit || value !== 'credit')
    ))
    const startKind = initial?.kind && kinds.includes(initial.kind)
      ? initial.kind
      : 'fixed'
    setScope(initial?.scope || (initial?.carId ? 'car' : 'agency'))
    setCarId(initial?.carId || '')
    setBookingId(initial?.bookingId || '')
    setContractOptions([])
    setKind(startKind)
    setCategoryId(initial?.categoryId || '')
    setTaxPaper(false)
    setIdentity(initial?.title || '')
    setAmount('')
    setFrequency(defaultFrequencyOfKind(startKind))
    setFrequencyMonths('')
    setDate(initial?.firstDueDate || (startKind === 'paper' ? '' : new Date().toISOString().slice(0, 10)))
    setPaymentsCount('')
    setPaperDocument('')
    setPaidHow('unpaid')
    setNote('')
    setSupplier(suppliers?.length === 1 ? suppliers[0]._id || '' : '')
    setError('')
    setDuplicateWarned(false)
    setMoreOpen(false)
    setTriedSave(false)
    void loadLists()
  }, [open, initial, suppliers, loadLists, canSeeCredit, canSeeRecurrent])

  const car = cars.find((row) => row._id === carId)

  // Recent contracts of the chosen car for the optional picker.
  // Search filters client-side over reference/client/plate/dates;
  // the list is the car's 20 most recent bookings, never a guess.
  useEffect(() => {
    if (!open || scope !== 'car' || kind !== 'fixed' || !carId) {
      return undefined
    }
    let cancelled = false
    const carSupplier = typeof car?.supplier === 'string' ? car.supplier : car?.supplier?._id
    const supplierId = carSupplier || agencyPermissions?.supplier || supplier
      || (suppliers?.length === 1 ? suppliers[0]._id : '')
    if (!supplierId) {
      setContractOptions([])
      return undefined
    }
    BookingService.getBookings({
      suppliers: [supplierId],
      statuses: Object.values(bookcarsTypes.BookingStatus),
      car: carId,
    }, 1, 20)
      .then((result) => {
        if (!cancelled) {
          setContractOptions(result?.[0]?.resultData || [])
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContractOptions([])
        }
      })
    return () => { cancelled = true }
    // car identity is covered by carId; supplier fields settle on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scope, kind, carId])

  const contractLabel = (booking: bookcarsTypes.Booking) => {
    const driver = typeof booking.driver === 'object' && booking.driver
      ? booking.driver.fullName || booking.driver.email || ''
      : ''
    const reference = booking.reference || (booking._id || '').slice(-8).toUpperCase()
    const dates = `${formatDate(new Date(booking.from))} → ${formatDate(new Date(booking.to))}`
    return [reference, driver, car?.licensePlate || '', dates].filter(Boolean).join(' · ')
  }
  const selectedContract = contractOptions.find((row) => row._id === bookingId)
    || (bookingId ? ({ _id: bookingId } as bookcarsTypes.Booking) : null)
  const category = categories.find((row) => row._id === categoryId)
  const typeLabel = taxPaper
    ? strings.TAX
    : category
      ? categoryDisplayLabel(category, systemLabel)
      : kindLabel(kind)

  // The one Type list, narrowed to this kind's group so storage
  // stays coherent (a Paper type can never land under Others).
  const pickerCategories = useMemo(() => categories.filter((row) => (
    // Scope x kind (28 Dec): car recurrent never shows agency types
    // and vice versa; custom types follow their stored scope. A row
    // already carrying an out-of-scope type (legacy / prefill) still
    // renders so the select never goes out-of-range.
    (categoryInScopeKind(row, scope, kind)
      && superCategoryOfCategory(row) === superCategoryOfKind(kind))
    || row._id === categoryId
  )), [categories, scope, kind, categoryId])

  const pickKind = (next: ExpenseKind) => {
    setKind(next)
    if (next !== 'fixed') setBookingId('')
    setFrequency(defaultFrequencyOfKind(next))
    setTaxPaper(false)
    setDuplicateWarned(false)
    // A type from another group would store incoherently: clear it,
    // the operator picks from this kind's list (one tap).
    if (category && !categoryInScopeKind(category, scope, next)) {
      setCategoryId('')
    }
    if (next !== 'paper' && !date) {
      setDate(new Date().toISOString().slice(0, 10))
    }
  }

  const pickScope = (next: ExpenseScope) => {
    setScope(next)
    if (next !== 'car') setBookingId('')
    setDuplicateWarned(false)
    // A type from the other scope would store incoherently: clear
    // it, the operator picks from this scope's list (one tap).
    if (category && !categoryInScopeKind(category, next, kind)) {
      setCategoryId('')
    }
  }

  // Car-Pro shape: common chips. A chip sets type AND kind in one
  // tap; the category row must exist (seeded defaults) - a chip
  // whose type row is missing is absent, Other type still works.
  const chips = commonExpenseChips(scope, visibleKinds)
    .map((chip) => ({
      ...chip,
      category: categories.find((row) => row.systemKey === chip.systemKey && row.active),
    }))
    .filter((chip) => !!chip.category)
  const chipIcon = (key: bookcarsTypes.MaintenanceExpenseType) => {
    switch (key) {
      case bookcarsTypes.MaintenanceExpenseType.Repair: return <BuildRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Fuel: return <LocalGasStationRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Cleaning: return <CleaningServicesRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Oil: return <OpacityRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Tyres: return <DonutLargeRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Fines: return <ReceiptLongRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Insurance:
      case bookcarsTypes.MaintenanceExpenseType.Vignette: return <ShieldRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return <AccountBalanceRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Rent: return <HomeRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Salaries: return <PaymentsRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Accounting: return <CalculateRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.BankFees: return <CreditCardRoundedIcon />
      case bookcarsTypes.MaintenanceExpenseType.Gps: return <GpsFixedRoundedIcon />
      default: return <MoreHorizRoundedIcon />
    }
  }
  const pickChip = (chipKind: ExpenseKind, chipCategoryId: string) => {
    setKind(chipKind)
    setCategoryId(chipCategoryId)
    setTaxPaper(false)
    setDuplicateWarned(false)
    setFrequency(defaultFrequencyOfKind(chipKind))
    if (chipKind !== 'fixed') {
      setBookingId('')
    }
    if (chipKind !== 'paper' && !date) {
      setDate(new Date().toISOString().slice(0, 10))
    }
  }
  // Repeat row: only for types that can repeat (fixed <-> recurrent).
  // Paper/credit already repeat by nature; their rhythm is in More.
  const showRepeat = (kind === 'fixed' || kind === 'recurrent')
    && canSeeRecurrent && canRepeatAsRecurrent(scope, category)
    && !!category && categoryInScopeKind(category, scope, 'fixed')
  const pickRepeat = (next: 'once' | 'monthly' | 'annual') => {
    if (next === 'once') {
      setKind('fixed')
      setFrequency('')
      return
    }
    setKind('recurrent')
    setBookingId('')
    setFrequency(next === 'monthly'
      ? bookcarsTypes.RecurringFrequency.Monthly
      : bookcarsTypes.RecurringFrequency.Annual)
    if (!date) {
      setDate(new Date().toISOString().slice(0, 10))
    }
  }
  const repeatValue = kind === 'fixed' ? 'once'
    : frequency === bookcarsTypes.RecurringFrequency.Annual ? 'annual' : 'monthly'

  const preview = useMemo(() => {
    if (!isMoneyValue(amount) || !date || (kind !== 'fixed' && !frequency)) {
      return ''
    }
    const amountText = formatAmount(Number(amount))
    const dateText = formatDate(new Date(`${date}T12:00:00`))
    const freqText = frequency
      ? frequencyLabel(frequency, Number(frequencyMonths) || undefined)
      : ''
    let line = ''
    if (kind === 'paper') {
      line = strings.PREVIEW_PAPER
        .replace('{type}', typeLabel).replace('{amount}', amountText)
        .replace('{date}', dateText).replace('{frequency}', freqText)
    } else if (kind === 'credit') {
      const count = Number(paymentsCount)
      line = strings.PREVIEW_CREDIT
        .replace('{type}', typeLabel).replace('{amount}', amountText)
        .replace('{frequency}', freqText).replace('{date}', dateText)
        .replace('{payments}', Number.isInteger(count) && count > 0
          ? strings.PREVIEW_CREDIT_PAYMENTS.replace('{count}', String(count))
          : '')
    } else if (kind === 'recurrent') {
      line = strings.PREVIEW_RECURRENT
        .replace('{type}', typeLabel).replace('{amount}', amountText)
        .replace('{frequency}', freqText).replace('{date}', dateText)
    } else {
      line = (paidHow === 'unpaid' ? strings.PREVIEW_FIXED_UNPAID : strings.PREVIEW_FIXED_PAID)
        .replace('{type}', typeLabel).replace('{amount}', amountText)
        .replace('{date}', dateText)
    }
    const forLine = scope === 'car'
      ? (car ? strings.FOR_CAR_LINE.replace('{car}', `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`) : '')
      : strings.FOR_AGENCY_LINE
    return forLine ? `${forLine}. ${line}` : line
  }, [amount, date, frequency, frequencyMonths, kind, paidHow, paymentsCount, scope, car, typeLabel])

  const save = async () => {
    if (savingRef.current) {
      return
    }
    setTriedSave(true)
    const missing = scope === 'car' && !carId ? strings.FIELD_CAR
      : !categoryId && !taxPaper ? strings.FIELD_TYPE
        : !isMoneyValue(amount) ? strings.FIELD_AMOUNT
          : !date ? strings.FIELD_DATE
            : kind !== 'fixed' && !frequency ? strings.FIELD_FREQUENCY
              : kind !== 'fixed' && frequency === bookcarsTypes.RecurringFrequency.Custom
                && !(Number.isInteger(Number(frequencyMonths)) && Number(frequencyMonths) >= 1 && Number(frequencyMonths) <= 60)
                ? strings.FIELD_FREQUENCY
                : kind === 'credit'
                  && !(Number.isInteger(Number(paymentsCount)) && Number(paymentsCount) >= 1)
                  ? strings.FIELD_PAYMENTS_COUNT
                : !!suppliers?.length && scope === 'agency' && !supplier ? strings.FIELD_AGENCY
                  : ''
    if (missing) {
      // A missing field hidden under More opens More - never a
      // dead-end error pointing at an invisible field.
      if ([strings.FIELD_DATE, strings.FIELD_FREQUENCY,
        strings.FIELD_PAYMENTS_COUNT, strings.FIELD_AGENCY].includes(missing)) {
        setMoreOpen(true)
      }
      setError(missing === strings.FIELD_TYPE ? strings.TYPE_REQUIRED
        : missing === strings.FIELD_AMOUNT ? strings.AMOUNT_REQUIRED
          : `${strings.REQUIRED}${missing}`)
      return
    }
    const title = `${typeLabel}${identity.trim() ? ` — ${identity.trim()}` : ''}${scope === 'car' && car ? ` ${car.name}` : ''}`
    // Agency duplicate warn (acceptance B5): identical agency setup
    // warns once; two salaries differ by identity and never warn.
    if (kind !== 'fixed' && scope === 'agency' && !duplicateWarned
      && findDuplicateAgencySetup(obligations, {
        categoryId, identity, amount: Number(amount), title,
      })) {
      setDuplicateWarned(true)
      setError(strings.DUPLICATE_AGENCY_WARN)
      return
    }
    const carSupplier = typeof car?.supplier === 'string' ? car.supplier : car?.supplier?._id
    const effectiveSupplier = scope === 'car'
      ? carSupplier || supplier || undefined
      : supplier || (suppliers?.length === 1 ? suppliers[0]._id : undefined)
    const contract = expenseContractFields(scope, kind, identity)
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      if (kind === 'fixed') {
        const payload: bookcarsTypes.UpsertMaintenanceExpensePayload = {
          supplier: effectiveSupplier,
          car: scope === 'car' ? carId : null,
          // Optional contract link; omitted = unlinked (backend
          // validates same-agency + same-car when present).
          ...(scope === 'car' && bookingId ? { booking: bookingId } : {}),
          category: categoryId || null,
          date: new Date(`${date}T12:00:00`),
          amount: Number(amount),
          vendor: identity.trim() || undefined,
          note: note.trim() || undefined,
        }
        const fingerprint = JSON.stringify(payload)
        if (expenseKeyRef.current.fingerprint !== fingerprint) {
          expenseKeyRef.current = {
            fingerprint,
            key: `exp-simple:${Date.now()}:${Math.random().toString(36).slice(2)}`,
          }
        }
        const created = await MaintenanceExpenseService.create({
          ...payload,
          idempotencyKey: expenseKeyRef.current.key,
          // Contract fields (scope/expenseKind/identity) - the
          // backend validates + persists them (expenseSimple.ts).
          ...contract,
        })
        // Payment idempotency key makes a retry after a partial
        // failure safe even when create replays as duplicate.
        if (paidHow !== 'unpaid' && created._id) {
          await MaintenanceExpenseService.recordPayment(created._id, {
            date: new Date(`${date}T12:00:00`),
            amount: Number(amount),
            method: paidHow === 'cash'
              ? bookcarsTypes.RentalPaymentMethod.Cash
              : bookcarsTypes.RentalPaymentMethod.BankTransfer,
            idempotencyKey: `${expenseKeyRef.current.key}:pay`,
          })
        }
      } else {
        const count = Number(paymentsCount)
        const endDate = kind === 'credit' && Number.isInteger(count) && count > 0 && frequency
          ? creditEndDate(date, frequency, Number(frequencyMonths) || undefined, count)
          : null
        await RecurringObligationService.create({
          supplier: effectiveSupplier,
          car: scope === 'car' ? carId : null,
          kind: obligationKindFor(kind, taxPaper ? null : category),
          category: taxPaper ? null : categoryId || null,
          title,
          amount: Number(amount),
          frequency: frequency as bookcarsTypes.RecurringFrequency,
          frequencyMonths: frequency === bookcarsTypes.RecurringFrequency.Custom
            ? Number(frequencyMonths)
            : undefined,
          firstDueDate: new Date(`${date}T12:00:00`),
          endDate: endDate || undefined,
          // Credit end is required server-side (balance to zero):
          // send the count itself, not only the derived end date.
          ...(kind === 'credit' && Number.isInteger(count) && count > 0
            ? { paymentsCount: count }
            : {}),
          // Agency paper is reminder-only: expiry + filed document
          // name live on the obligation, never block a car.
          ...(kind === 'paper' && scope === 'agency'
            ? {
              paperExpiryDate: new Date(`${date}T12:00:00`),
              document: paperDocument.trim() || undefined,
            }
            : {}),
          vendor: identity.trim() || undefined,
          note: note.trim() || undefined,
          active: true,
          // Second tap after the duplicate warn is the confirm the
          // backend identical-setup guard asks for.
          ...(duplicateWarned ? { confirmDuplicate: true } : {}),
          ...contract,
        })
      }
      onSaved?.(kind)
      onClose()
    } catch (err) {
      const detail = (err as { response?: { data?: unknown } })?.response?.data
      const code = typeof detail === 'string' ? detail : ''
      if (code.includes('NATURAL_DUPLICATE_SUSPECTED')) {
        // Backend identical-setup guard: warn once, next tap sends
        // confirmDuplicate (same flow as the client-side warn).
        setDuplicateWarned(true)
        setError(strings.DUPLICATE_AGENCY_WARN)
      } else if (code.includes('RECURRING_DUPLICATE_IDENTITY')
        || code.includes('RECURRING_DUPLICATE_KIND')
        || code.includes('RECURRING_DUPLICATE_CATEGORY')) {
        setError(strings.DUPLICATE_IDENTITY_ERROR)
      } else if (code.includes('CREDIT_END_REQUIRED')) {
        setError(`${strings.REQUIRED}${strings.FIELD_PAYMENTS_COUNT}`)
      } else {
        setError(helper.getErrorMessage(err, strings.SAVE_ERROR))
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const identityLabel = kind === 'paper' ? strings.IDENTITY_PAPER
    : kind === 'credit' ? strings.IDENTITY_CREDIT
      : kind === 'recurrent' ? strings.IDENTITY_RECURRENT
        : strings.IDENTITY_FIXED
  const saveLabel = duplicateWarned ? strings.CONFIRM_ANYWAY
    : kind === 'paper' ? strings.SAVE_PAPER
      : kind === 'credit' ? strings.SAVE_CREDIT
        : kind === 'recurrent' ? strings.SAVE_RECURRENT
          : strings.SAVE_FIXED

  return (
    <>
      <Dialog open={open} onClose={() => !saving && onClose()} fullWidth maxWidth="sm">
        <DialogTitle>{strings.ADD_EXPENSE.replace('+ ', '')}</DialogTitle>
        <DialogContent className="agency-maintenance__form">
          {error && <Alert severity={duplicateWarned ? 'warning' : 'error'}>{error}</Alert>}

          {/* Car-Pro shape: one vehicle/agency choice, preselected
              from the door that opened this (car page / tab). */}
          <TextField
            select
            required
            label={strings.VEHICLE_OR_AGENCY}
            value={scope === 'car' ? carId : 'agency'}
            onChange={(event) => {
              const value = event.target.value
              if (value === 'agency') {
                pickScope('agency')
                setCarId('')
              } else {
                pickScope('car')
                setCarId(value)
              }
              setBookingId('')
            }}
          >
            <MenuItem value="" disabled>{strings.CHOOSE_CAR}</MenuItem>
            <MenuItem value="agency">{strings.FOR_AGENCY}</MenuItem>
            {cars.map((row) => (
              <MenuItem key={row._id} value={row._id}>
                {row.name}{row.licensePlate ? ` · ${row.licensePlate}` : ''}
              </MenuItem>
            ))}
          </TextField>

          <div>
            <Typography component="h3" className="agency-maintenance__wizard-label">{strings.WHAT}</Typography>
            <div className="agency-maintenance__what-chips" role="group" aria-label={strings.WHAT}>
              {chips.map((chip) => (
                <Button
                  key={`${chip.kind}-${chip.systemKey}`}
                  variant={categoryId === chip.category?._id && kind === chip.kind ? 'contained' : 'outlined'}
                  className="agency-maintenance__what-chip"
                  aria-pressed={categoryId === chip.category?._id && kind === chip.kind}
                  startIcon={chipIcon(chip.systemKey)}
                  onClick={() => pickChip(chip.kind, chip.category?._id || '')}
                >
                  {systemLabel(chip.systemKey)}
                </Button>
              ))}
              <Button
                variant="text"
                className="agency-maintenance__what-chip agency-maintenance__what-chip--other"
                startIcon={<MoreHorizRoundedIcon />}
                onClick={() => setMoreOpen(true)}
              >
                {strings.OTHER_TYPE}
              </Button>
            </div>
            {triedSave && !categoryId && !taxPaper && (
              <p className="agency-maintenance__field-error" role="alert">{strings.TYPE_REQUIRED}</p>
            )}
            {category?.systemKey === bookcarsTypes.MaintenanceExpenseType.Oil && (
              <Alert severity="info">{strings.OIL_MONEY_HELP}</Alert>
            )}
          </div>

          <TextField
            required
            autoFocus
            label={kind === 'paper' ? strings.AMOUNT_PAPER : kind === 'credit' ? strings.AMOUNT_CREDIT : strings.AMOUNT}
            type="number"
            value={amount}
            error={triedSave && !isMoneyValue(amount)}
            helperText={triedSave && !isMoneyValue(amount) ? strings.AMOUNT_REQUIRED : undefined}
            onChange={(event) => {
              setAmount(event.target.value)
              setDuplicateWarned(false)
            }}
            slotProps={{ htmlInput: { min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
          />

          {kind === 'fixed' && (
            <div className="agency-maintenance__kind-chips" role="group" aria-label={strings.PAID_HOW}>
              {([
                ['cash', strings.PAID_CASH_SHORT],
                ['bank', strings.PAID_BANK_SHORT],
                ['unpaid', strings.TO_PAY_SHORT],
              ] as const).map(([value, label]) => (
                <Button
                  key={value}
                  variant={paidHow === value ? 'contained' : 'outlined'}
                  className="agency-maintenance__kind-chip"
                  aria-pressed={paidHow === value}
                  onClick={() => setPaidHow(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}

          {showRepeat && (
            <div>
              <Typography component="h3" className="agency-maintenance__wizard-label">{strings.REPEAT}</Typography>
              <div className="agency-maintenance__kind-chips" role="group" aria-label={strings.REPEAT}>
                {([
                  ['once', strings.ONCE],
                  ['monthly', strings.EVERY_MONTH],
                  ['annual', strings.EVERY_YEAR],
                ] as const).map(([value, label]) => (
                  <Button
                    key={value}
                    variant={repeatValue === value ? 'contained' : 'outlined'}
                    className="agency-maintenance__kind-chip"
                    aria-pressed={repeatValue === value}
                    onClick={() => pickRepeat(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {(kind === 'paper' || kind === 'credit') && (
            <p className="agency-maintenance__hint">
              {strings.REPEATS_LINE.replace('{frequency}', frequency ? frequencyLabel(frequency, Number(frequencyMonths) || undefined) : '')}
            </p>
          )}

          {/* Required fields for paper/credit stay visible - More
              never hides a field the operator must fill. */}
          {kind === 'paper' && (
            <TextField
              required
              label={strings.EXPIRY_DATE}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              slotProps={{ inputLabel: { shrink: true } }}
            />
          )}
          {kind === 'credit' && (
            <TextField
              required
              label={strings.PAYMENTS_COUNT}
              type="number"
              value={paymentsCount}
              onChange={(event) => setPaymentsCount(event.target.value)}
              helperText={strings.PAYMENTS_COUNT_HELP}
              slotProps={{ htmlInput: { min: 1, step: 1, inputMode: 'numeric', dir: 'ltr' } }}
            />
          )}

          {preview && <Alert severity="info">{preview}</Alert>}

          <Button
            variant="text"
            className="agency-maintenance__more-toggle"
            aria-expanded={moreOpen}
            startIcon={moreOpen ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
            onClick={() => setMoreOpen((openNow) => !openNow)}
          >
            {moreOpen ? strings.LESS_OPTIONS : strings.MORE_OPTIONS}
          </Button>

          {moreOpen && (
            <>
              <div>
                <Typography component="h3" className="agency-maintenance__wizard-label">{strings.KIND}</Typography>
                <div className="agency-maintenance__kind-chips" role="group" aria-label={strings.KIND}>
                  {visibleKinds.map((value) => (
                    <Button
                      key={value}
                      variant={kind === value ? 'contained' : 'outlined'}
                      className="agency-maintenance__kind-chip"
                      aria-pressed={kind === value}
                      onClick={() => pickKind(value)}
                    >
                      {kindLabel(value)}
                    </Button>
                  ))}
                </div>
                <p className="agency-maintenance__hint">{kindHelp(kind, scope)}</p>
                {!canSeeCredit && canSeeRecurrent && (
                  <p className="agency-maintenance__hint">{strings.CREDIT_HIDDEN_NOTE}</p>
                )}
              </div>

              <MaintenanceTypeSelect
                categories={pickerCategories}
                value={taxPaper ? 'kind:tax' : categoryId ? `cat:${categoryId}` : ''}
                onSelect={(value) => {
                  if (value === 'kind:tax') {
                    setTaxPaper(true)
                    setCategoryId('')
                    return
                  }
                  setTaxPaper(false)
                  setCategoryId(value.startsWith('cat:') ? value.slice(4) : '')
                  setDuplicateWarned(false)
                }}
                usualSystemKeys={USUAL_TYPE_KEYS[scope][kind]}
                specials={kind === 'paper' ? [{ value: 'kind:tax', label: strings.TAX }] : []}
                systemLabel={systemLabel}
                label={strings.TYPE}
                helperText={canManageTypes ? strings.TYPE_HELP : strings.ASK_OWNER_TYPE}
                required
                canManageTypes={canManageTypes}
                onAddType={() => setAddTypeOpen(true)}
                onManageTypes={() => setManageTypesOpen(true)}
              />

              {scope === 'car' && kind === 'fixed' && !!carId && (
                <Autocomplete
                  options={contractOptions}
                  value={selectedContract}
                  onChange={(_event, value) => setBookingId(value?._id || '')}
                  getOptionLabel={(option) => (option.from ? contractLabel(option) : (option._id || ''))}
                  isOptionEqualToValue={(option, value) => option._id === value._id}
                  noOptionsText={strings.CONTRACT_SEARCH}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label={strings.CONTRACT_OPTIONAL}
                      placeholder={strings.CONTRACT_SEARCH}
                      helperText={strings.CONTRACT_HELP}
                    />
                  )}
                />
              )}
              {scope === 'agency' && !!suppliers?.length && (
                <TextField
                  select
                  required
                  label={strings.AGENCY_SELECT}
                  value={supplier}
                  onChange={(event) => setSupplier(event.target.value)}
                >
                  <MenuItem value="" disabled>{strings.CHOOSE}</MenuItem>
                  {suppliers.map((row) => (
                    <MenuItem key={row._id} value={row._id}>{row.fullName || row.email}</MenuItem>
                  ))}
                </TextField>
              )}

              <TextField
                label={identityLabel}
                value={identity}
                onChange={(event) => {
                  setIdentity(event.target.value)
                  setDuplicateWarned(false)
                }}
                helperText={kind === 'recurrent' ? strings.IDENTITY_HELP : undefined}
                slotProps={{ htmlInput: { maxLength: 160 } }}
              />

              {kind !== 'fixed' && (
                <TextField
                  select
                  required
                  label={strings.FREQUENCY}
                  value={frequency}
                  onChange={(event) => setFrequency(event.target.value as bookcarsTypes.RecurringFrequency)}
                >
                  <MenuItem value="" disabled>{strings.CHOOSE}</MenuItem>
                  {RECURRING_FREQUENCIES.map((value) => (
                    <MenuItem key={value} value={value}>{frequencyLabel(value)}</MenuItem>
                  ))}
                </TextField>
              )}
              {kind !== 'fixed' && frequency === bookcarsTypes.RecurringFrequency.Custom && (
                <TextField
                  required
                  label={recurringStrings.FIELD_FREQUENCY_MONTHS}
                  type="number"
                  value={frequencyMonths}
                  onChange={(event) => setFrequencyMonths(event.target.value)}
                  slotProps={{ htmlInput: { min: 1, max: 60, step: 1, inputMode: 'numeric', dir: 'ltr' } }}
                />
              )}

              {kind !== 'paper' && (
                <TextField
                  required
                  label={kind === 'fixed' ? strings.DATE : strings.FIRST_DUE}
                  type="date"
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                  slotProps={{ inputLabel: { shrink: true } }}
                />
              )}

              {kind === 'paper' && scope === 'agency' && (
                <TextField
                  label={strings.PAPER_DOCUMENT}
                  value={paperDocument}
                  onChange={(event) => setPaperDocument(event.target.value)}
                  helperText={strings.PAPER_DOCUMENT_HELP}
                  slotProps={{ htmlInput: { maxLength: 255 } }}
                />
              )}

              <TextField
                label={strings.NOTE}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 1000 } }}
              />
            </>
          )}
        </DialogContent>
        <DialogActions className="agency-maintenance__dialog-actions">
          <Button onClick={onClose} disabled={saving}>{strings.CANCEL}</Button>
          <Button
            variant="contained"
            startIcon={<AddRoundedIcon />}
            onClick={() => void save()}
            disabled={saving}
          >
            {saveLabel}
          </Button>
        </DialogActions>
      </Dialog>

      <AddMaintenanceTypeDialog
        open={addTypeOpen}
        categories={categories.filter((row) => categoryInScopeKind(row, scope, kind))}
        systemLabel={systemLabel}
        supplier={supplier || undefined}
        defaultSuperCategory={superCategoryOfKind(kind)}
        hideSuperCategory
        scope={scope === 'car' ? bookcarsTypes.ExpenseScope.Car : bookcarsTypes.ExpenseScope.Agency}
        onClose={() => setAddTypeOpen(false)}
        onCreated={(created) => {
          setCategories((rows) => [...rows, created])
          setAddTypeOpen(false)
          setTaxPaper(false)
          setCategoryId(created._id || '')
        }}
        onUseExisting={(existing) => {
          setAddTypeOpen(false)
          setTaxPaper(false)
          setCategoryId(existing._id || '')
        }}
      />
      <ManageMaintenanceTypesDialog
        open={manageTypesOpen}
        categories={categories}
        systemLabel={systemLabel}
        onClose={() => setManageTypesOpen(false)}
        onChanged={() => void loadLists()}
      />
    </>
  )
}

export default AddExpenseWizard
