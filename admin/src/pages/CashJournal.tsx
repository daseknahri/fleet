import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Card, CardContent, Chip, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, Typography } from '@mui/material'
import MoneyCard from '@/components/MoneyCard'
import AccountBalanceWalletRoundedIcon from '@mui/icons-material/AccountBalanceWalletRounded'
import SavingsRoundedIcon from '@mui/icons-material/SavingsRounded'
import ScaleRoundedIcon from '@mui/icons-material/ScaleRounded'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import * as CashService from '@/services/CashService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as UserService from '@/services/UserService'
import * as SupplierService from '@/services/SupplierService'
import * as CarService from '@/services/CarService'
import * as LocationService from '@/services/LocationService'
import { DueCountBanner } from '@/components/RecurringObligations'
import * as helper from '@/utils/helper'
import env from '@/config/env.config'
import { strings } from '@/lang/cash-journal'
import { strings as maintStrings } from '@/lang/maintenance'
import { strings as dashboardStrings } from '@/lang/dashboard'
import { fetchAllPages } from '@/utils/fetchAllPages'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as feedbackStrings } from '@/lang/action-feedback'

import '@/assets/css/cash-journal.css'
import { formatAmount as formatSharedAmount, formatDate as formatAgencyDate, agencyDateInputBoundsMs, MAX_MONEY_AMOUNT } from '@/utils/format'
import { cashBalanceValid, isMoneyValue } from '@/utils/formValidation'

interface JournalRow {
  id: string
  date: Date
  direction: 'in' | 'out'
  reason: string
  context: string
  method: string
  amount: number
  searchText: string
  // F6 / W3 C-5 — server-computed journal rows carry the movement's
  // status and ledger purpose: pending entries are shown, never
  // counted; deposit-purpose cash is held, never income.
  status?: 'pending' | 'confirmed'
  purpose?: bookcarsTypes.RentalPaymentPurpose
  rentalPayment?: string
  // OpFix26 A: linked booking is in Trash; money stays in balance.
  bookingTrashed?: boolean
}

const formatAmount = (amount: number) => formatSharedAmount(amount)

const formatDate = (date: Date) => formatAgencyDate(date)

// 25 Dec 2026 (fullproc C) - expense-payment Out rows name what
// they paid (Assurance / Vignette / Visite / Loan payment + plate),
// using the same type words as the Maintenance page.
const expenseTypeLabel = (type?: bookcarsTypes.MaintenanceExpenseType): string => {
  switch (type) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance: return maintStrings.INSURANCE
    case bookcarsTypes.MaintenanceExpenseType.Vignette: return maintStrings.VIGNETTE
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique: return maintStrings.VISITE_TECHNIQUE
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return maintStrings.LOAN_PAYMENT
    case bookcarsTypes.MaintenanceExpenseType.Oil: return maintStrings.OIL
    case bookcarsTypes.MaintenanceExpenseType.Tyres: return maintStrings.TYRES
    case bookcarsTypes.MaintenanceExpenseType.Repair: return maintStrings.REPAIR
    case bookcarsTypes.MaintenanceExpenseType.Fuel: return maintStrings.FUEL
    case bookcarsTypes.MaintenanceExpenseType.Maintenance: return maintStrings.MAINTENANCE
    default: return strings.MAINTENANCE
  }
}

const accountName = (account: bookcarsTypes.CashAccountType) => (account === bookcarsTypes.CashAccountType.Bank ? strings.BANK_ACCOUNT : strings.CASH)

// R6-32 — the linked payment's own method (same shape as
// Payments.tsx's methodLabel): a bank row reads Bank, not Cash.
const methodLabel = (method: bookcarsTypes.RentalPaymentMethod) => {
  switch (method) {
    case bookcarsTypes.RentalPaymentMethod.BankTransfer: return strings.BANK
    case bookcarsTypes.RentalPaymentMethod.Card: return strings.CARD
    case bookcarsTypes.RentalPaymentMethod.Cheque: return strings.CHEQUE
    case bookcarsTypes.RentalPaymentMethod.Other: return strings.OTHER
    default: return strings.CASH
  }
}

// REA Car-Pro #12 - other-income category words (journal row + door).
const incomeCategoryLabel = (category?: bookcarsTypes.OtherIncomeCategory): string => {
  switch (category) {
    case bookcarsTypes.OtherIncomeCategory.Sale: return strings.CAT_SALE
    case bookcarsTypes.OtherIncomeCategory.Penalty: return strings.CAT_PENALTY
    case bookcarsTypes.OtherIncomeCategory.Service: return strings.CAT_SERVICE
    case bookcarsTypes.OtherIncomeCategory.Refund: return strings.CAT_REFUND
    case bookcarsTypes.OtherIncomeCategory.Float: return strings.CAT_FLOAT
    case bookcarsTypes.OtherIncomeCategory.Other: return strings.CAT_OTHER
    default: return strings.MANUAL_MOVEMENT
  }
}

const CashJournal = () => {
  const agencyPermissions = useAgencyPermissions()
  const cashDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadCash)
  // Eye batch 24 Dec: cash mutation gates fail CLOSED while
  // permissions load - never offer transfer/open/close on a guess.
  const canManageCash = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageCash)
  const canRecordCash = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.RecordCash)
  const [user, setUser] = useState<bookcarsTypes.User | null>(null)
  const [agencies, setAgencies] = useState<bookcarsTypes.User[]>([])
  const [agencyId, setAgencyId] = useState('')
  const [rows, setRows] = useState<JournalRow[]>([])
  const [journalTotals, setJournalTotals] = useState<bookcarsTypes.CashJournalTotals | null>(null)
  const [unlinkedCashPayments, setUnlinkedCashPayments] = useState<bookcarsTypes.UnlinkedCashPaymentRow[]>([])
  const [unlinkedCashTotal, setUnlinkedCashTotal] = useState(0)
  const [unlinkedCashCount, setUnlinkedCashCount] = useState<number | undefined>(undefined)
  const [unlinkedBankPayments, setUnlinkedBankPayments] = useState<bookcarsTypes.UnlinkedCashPaymentRow[]>([])
  const [unlinkedBankTotal, setUnlinkedBankTotal] = useState(0)
  const [unlinkedBankCount, setUnlinkedBankCount] = useState<number | undefined>(undefined)
  const [linkingId, setLinkingId] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [session, setSession] = useState<bookcarsTypes.CashSession | null>(null)
  const [sessions, setSessions] = useState<bookcarsTypes.CashSession[]>([])
  const [accountFocus, setAccountFocus] = useState<bookcarsTypes.CashAccountType>(bookcarsTypes.CashAccountType.Cash)
  const [currentByAccount, setCurrentByAccount] = useState<Partial<Record<bookcarsTypes.CashAccountType, bookcarsTypes.CashSession | null>>>({})
  const [openAccount, setOpenAccount] = useState<bookcarsTypes.CashAccountType>(bookcarsTypes.CashAccountType.Cash)
  // GA #9 slice 3 - branch drawer chosen in the open dialog ('' =
  // agency-wide; branch-scoped staff default server-side to their
  // branch and must choose when scoped to several).
  const [openLocationId, setOpenLocationId] = useState('')
  const [branchOptions, setBranchOptions] = useState<bookcarsTypes.Location[]>([])
  const [transferDialog, setTransferDialog] = useState(false)
  const [transferFrom, setTransferFrom] = useState('')
  const [transferTo, setTransferTo] = useState('')
  const [transferAmount, setTransferAmount] = useState('')
  const [transferReference, setTransferReference] = useState('')
  const [transferNote, setTransferNote] = useState('')
  const [transferIdempotencyKey, setTransferIdempotencyKey] = useState('')
  const [sessionDialog, setSessionDialog] = useState<'open' | 'close' | 'movement' | null>(null)
  const [openingBalance, setOpeningBalance] = useState('0')
  // R18 — counted starts blank: count first, never anchor on expected.
  const [countedBalance, setCountedBalance] = useState('')
  const [closingNote, setClosingNote] = useState('')
  // F6 / W3 C-1 — chained opening from the previous counted close.
  const [previousCloseBalance, setPreviousCloseBalance] = useState<number | null>(null)
  const [openingDifferenceReason, setOpeningDifferenceReason] = useState('')
  // F6 / W3 C-4 — close-time pending carry + discrepancy approval.
  const [closePreview, setClosePreview] = useState<{ pendingCount: number, pendingIn: number, pendingOut: number, expectedBalance: number } | null>(null)
  const [pendingCarryReason, setPendingCarryReason] = useState('')
  const [discrepancyReason, setDiscrepancyReason] = useState('')
  const [sessionError, setSessionError] = useState(false)
  const [sessionErrorMessage, setSessionErrorMessage] = useState('')
  const [movementDirection, setMovementDirection] = useState<bookcarsTypes.CashMovementDirection>(bookcarsTypes.CashMovementDirection.In)
  const [movementAmount, setMovementAmount] = useState('')
  const [movementReference, setMovementReference] = useState('')
  const [movementNote, setMovementNote] = useState('')
  // REA Car-Pro #12 - the 5-field other-income door: amount, method,
  // category, vehicle (optional), comment. Date is today (the open
  // session's drawer day); method picks the open session it lands in.
  const [movementCategory, setMovementCategory] = useState<bookcarsTypes.OtherIncomeCategory | ''>('')
  const [movementMethod, setMovementMethod] = useState<bookcarsTypes.RentalPaymentMethod>(bookcarsTypes.RentalPaymentMethod.Cash)
  const [movementCarId, setMovementCarId] = useState('')
  // R15 (B1) — one saving flag for every cash mutation + a stable
  // idempotency key per movement-dialog open + in-dialog error +
  // success message in words. A double-tap on a slow VPS must not
  // create two movements.
  const [saving, setSaving] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const [movementIdempotencyKey, setMovementIdempotencyKey] = useState('')
  const [movementCars, setPaperCars] = useState<bookcarsTypes.Car[]>([])
  const [carsPartial, setCarsPartial] = useState(false)
  const canReadReports = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadReports)

  const isAdmin = user?.type === bookcarsTypes.RecordType.Admin
  const supplierScope = isAdmin ? (agencyId || undefined) : undefined
  const canMutate = !isAdmin || !!supplierScope
  const canMutateCash = canMutate && canManageCash
  const canAddMovement = canMutate && (canManageCash || canRecordCash)
  // R18 — counter (RecordCash) may open at chained balance and close
  // at discrepancy 0 (backend enforces); transfer stays ManageCash.
  const canOpenCloseCash = canAddMovement

  const onLoad = useCallback(async (currentUser?: bookcarsTypes.User) => {
    if (!currentUser) {
 setLoading(false); return
}
    // R19 (gap-hunt #6): denied / permissions-pending staff never fire
    // the cash APIs (route guard owns the denied screen).
    if (cashDenied || (currentUser.type === bookcarsTypes.UserType.Staff && !agencyPermissions?.loaded)) {
      setLoading(false)
      return
    }
    setUser(currentUser)
    // Admin pages must select an agency before mutating; reads stay unscoped
    // until the operator picks one so the list can show every agency.
    const scope = currentUser.type === bookcarsTypes.RecordType.Admin
      ? (agencyId || undefined)
      : undefined
    if (currentUser.type === bookcarsTypes.RecordType.Admin && !agencies.length) {
      try {
        const suppliers = await SupplierService.getAllSuppliers()
        // The all-suppliers endpoint intentionally returns the agency identity projection without `type`.
        // Treat every returned row as an agency option; filtering on the omitted field leaves admins
        // with an empty selector and makes every cash mutation look unavailable.
        setAgencies(suppliers)
        // Select the first available agency so a platform admin can begin a
        // controlled cash operation immediately; the operator can change it.
        if (!agencyId && suppliers[0]?._id) {
          setAgencyId(suppliers[0]._id)
        }
      } catch (error) {
        helper.error(error)
      }
    }
    setLoading(true)
    setLoadError(false)
    try {
      const [listedPage, currentCash, currentBank] = await Promise.all([
        // R31: one bounded page of the newest sessions; the open
        // sessions (currentCash/currentBank) are merged in below, so
        // an open drawer older than the page can never vanish from
        // the transfer selects.
        CashService.listSessions(scope, { page: 1, size: 100 }),
        CashService.current(bookcarsTypes.CashAccountType.Cash, scope),
        CashService.current(bookcarsTypes.CashAccountType.Bank, scope),
      ])
      const currents: Partial<Record<bookcarsTypes.CashAccountType, bookcarsTypes.CashSession | null>> = {
        [bookcarsTypes.CashAccountType.Cash]: currentCash,
        [bookcarsTypes.CashAccountType.Bank]: currentBank,
      }
      setCurrentByAccount(currents)
      const listedSessions = [...(listedPage?.rows || [])]
      for (const currentSession of [currentCash, currentBank]) {
        if (currentSession && !listedSessions.some((item) => item._id === currentSession._id)) {
          listedSessions.push(currentSession)
        }
      }
      const orderedSessions = listedSessions.sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime())
      const selectedSession = currents[accountFocus] || orderedSessions.find((item) => item.account === accountFocus) || null
      setSessions(orderedSessions)
      setSession(selectedSession)
      // R18 — do not prefill counted from opening/last-counted.
      // F6 / W3 C-5 — the journal is computed server-side from the
      // selected session's movements under one scope (confirmed-only
      // income/expenses, deposits held separately, pending listed, never
      // counted). The page no longer merges all agency payments and all
      // expenses client-side: that merge counted reversed/pending/deposit
      // payments as income and unpaid expenses as outflows, and its scope
      // could not reconcile to any session. Maintenance expenses are not
      // drawer movements and stay on Maintenance + Reports.
      const journal = selectedSession?._id
        ? await CashService.journal(selectedSession._id, scope, { from: from || undefined, to: to || undefined })
        : null
      setJournalTotals(journal?.totals || null)
      setUnlinkedCashPayments(journal?.unlinkedCashPayments || [])
      setUnlinkedCashTotal(journal?.unlinkedCashTotal || 0)
      setUnlinkedCashCount(journal?.unlinkedCashCount)
      setUnlinkedBankPayments(journal?.unlinkedBankPayments || [])
      setUnlinkedBankTotal(journal?.unlinkedBankTotal || 0)
      setUnlinkedBankCount(journal?.unlinkedBankCount)
      const movementRows: JournalRow[] = (journal?.rows || []).map((row) => ({
        id: row.id,
        date: new Date(row.date),
        direction: row.direction,
        reason: row.source === bookcarsTypes.CashMovementSource.Transfer
          ? strings.TRANSFER
          : row.source === bookcarsTypes.CashMovementSource.ExpensePayment
            ? [expenseTypeLabel(row.expenseType), row.expenseCarPlate].filter(Boolean).join(' · ')
            : row.rentalPayment
              ? strings.PAYMENT
              : incomeCategoryLabel(row.incomeCategory),
        context: [row.bookingReference, row.expenseCarName, row.expenseVendor, row.carName, row.carPlate, row.reference, row.note].filter(Boolean).join(' · ') || '—',
        // R6-32 — a linked row shows the payment's own method
        // (BankTransfer, Card, Cash, Other): the old code rendered
        // every linked row as Cash. Unlinked/manual rows keep the
        // session-account fallback.
        method: row.method
          ? methodLabel(row.method)
          : selectedSession?.account === bookcarsTypes.CashAccountType.Bank ? strings.BANK : strings.CASH,
        amount: row.amount,
        searchText: `${row.reference || ''} ${row.note || ''} ${row.source} ${row.incomeCategory || ''} ${row.carName || ''} ${row.carPlate || ''} ${row.bookingReference || ''} ${row.expenseType || ''} ${row.expenseCarName || ''} ${row.expenseCarPlate || ''} ${row.expenseVendor || ''}`.toLocaleLowerCase(),
        status: row.status,
        purpose: row.purpose,
        rentalPayment: row.rentalPayment,
        bookingTrashed: row.bookingTrashed,
      }))
      setRows(movementRows.sort((a, b) => b.date.getTime() - a.date.getTime()))
      // 25 Dec 2026 (simplify) - car papers / monthly payments panel
      // needs the car list for its add-premium form; best-effort.
      try {
        const supplierIds = currentUser.type === bookcarsTypes.RecordType.Admin
          ? (scope ? [scope] : agencies.map((agency) => agency._id || '').filter(Boolean))
          : [currentUser._id || '']
        if (supplierIds.length) {
          // R19: walk every page (was: silent 1,000-car cap).
          const carResult = await fetchAllPages((page, size) => CarService.getCars('', { suppliers: supplierIds, includeAlreadyBookedCars: true, includeComingSoonCars: true }, page, size))
          setPaperCars(carResult.rows || [])
          setCarsPartial(carResult.partial)
        }
      } catch {
        setPaperCars([])
      }
    } catch (error) {
 setLoadError(true); helper.error(error) 
} finally {
 setLoading(false) 
}
  }, [agencies.length, agencyId, accountFocus, from, to, cashDenied, agencyPermissions?.loaded])

  useEffect(() => {
    if (user?.type === bookcarsTypes.RecordType.Admin && agencyId) {
      void onLoad(user)
    }
  }, [agencyId, onLoad, user]) // reload the selected admin agency scope

  useEffect(() => {
    if (user) {
      void onLoad(user)
    }
  }, [accountFocus, onLoad, user]) // reload when the operator switches the focused cash/bank account

  // R9-26 — a disabled LINK with no explanation is a dead end: say
  // why, and what to do. A payment links into the VIEWED session
  // only, so the account switcher above must show the payment's
  // account with an open session. Empty string = the link is enabled.
  const linkHint = (account: bookcarsTypes.CashAccountType) => {
    const current = currentByAccount[account]
    if (current?.status === bookcarsTypes.CashSessionStatus.Open) {
      return session?._id === current._id ? '' : strings.LINK_SWITCH_ACCOUNT.replace('{account}', accountName(account))
    }
    return current ? strings.LINK_SESSION_CLOSED : strings.LINK_NO_SESSION
  }

  // GH-33 - link an unlinked payment into the VIEWED session (the journal
  // is per-session: linking into a different session than the one being
  // viewed would be a surprise, so the button is disabled unless the
  // viewed session is open and of the matching account).
  const linkingRef = useRef(false)
  const savingRef = useRef(false)
  const movementDateRef = useRef<Date>(new Date())
  const transferDateRef = useRef<string>(new Date().toISOString())
  const handleLinkUnlinked = async (paymentId: string, kind: 'cash' | 'bank') => {
    // Synchronous ref lock: linkingId state alone lets a same-tick
    // double tap fire two POSTs (second one 409s).
    if (!session?._id || linkingRef.current) return
    linkingRef.current = true
    setLinkingId(paymentId)
    try {
      if (kind === 'cash') {
        await RentalPaymentService.linkCashSession(paymentId, session._id)
      } else {
        await RentalPaymentService.linkBankSession(paymentId, session._id)
      }
      await onLoad(UserService.getCurrentUser() || undefined)
    } catch (error) {
      helper.error(error)
      // Refresh after a refusal: the row may already be linked (stale
      // list) or the session closed elsewhere. Without this the stale
      // row stays tappable and every retry repeats the same 409.
      await onLoad(UserService.getCurrentUser() || undefined)
    } finally {
      linkingRef.current = false
      setLinkingId('')
    }
  }

  const filtered = useMemo(() => {
    const query = keyword.trim().toLocaleLowerCase()
    // Wave D (B10) — date-input bounds are agency calendar days.
    const start = from ? agencyDateInputBoundsMs(from).start : undefined
    const end = to ? agencyDateInputBoundsMs(to).end : undefined
    return rows.filter((row) => {
      const time = row.date.getTime()
      return (!query || row.searchText.includes(query))
        && (start === undefined || time >= start)
        && (end === undefined || time <= end)
    })
  }, [rows, keyword, from, to])

  const openTransfer = () => {
    if (!session || !canMutate) {
      if (isAdmin && !canMutate) {
        setSessionError(true)
        setSessionErrorMessage(strings.AGENCY_REQUIRED)
      }
      return
    }
    setTransferFrom(session._id || '')
    setTransferTo('')
    setTransferAmount('')
    setTransferReference('')
    setTransferNote('')
    setTransferIdempotencyKey(`cash-transfer-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    transferDateRef.current = new Date().toISOString()
    setTransferDialog(true)
  }

  const saveTransfer = async () => {
    if (savingRef.current) {
      return
    }
    if (!transferFrom || !transferTo || transferFrom === transferTo || !isMoneyValue(transferAmount)) {
      setDialogError(strings.TRANSFER_ERROR)
      return
    }
    savingRef.current = true
    setSaving(true)
    setDialogError('')
    try {
      setSessionError(false)
      setSessionErrorMessage('')
      await CashService.transfer({
        ...(supplierScope ? { supplier: supplierScope } : {}),
        fromSession: transferFrom,
        toSession: transferTo,
        amount: Number(transferAmount),
        date: transferDateRef.current,
        idempotencyKey: transferIdempotencyKey,
        reference: transferReference || undefined,
        note: transferNote || undefined,
      })
      setTransferDialog(false)
      setSuccessMessage(`${strings.TRANSFER}: ${formatAmount(Number(transferAmount))}`)
      await onLoad(UserService.getCurrentUser() || undefined)
    } catch (error) {
      setDialogError(helper.getErrorMessage(error, strings.SESSION_ERROR))
      await onLoad(UserService.getCurrentUser() || undefined).catch(() => undefined)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const saveMovement = async () => {
    if (savingRef.current) {
      return
    }
    if (!session?._id || !canMutate) {
      setDialogError(strings.AGENCY_REQUIRED)
      return
    }
    if (!isMoneyValue(movementAmount)) {
      setDialogError(strings.AMOUNT_INVALID)
      return
    }
    // REA Car-Pro #12 - a cash-in is classified before it saves, and
    // lands in the open session of its method (cash drawer vs bank),
    // never in whichever session happens to be on screen.
    const isIncome = movementDirection === bookcarsTypes.CashMovementDirection.In
    if (isIncome && !movementCategory) {
      setDialogError(strings.CATEGORY_REQUIRED)
      return
    }
    const targetAccount = movementMethod === bookcarsTypes.RentalPaymentMethod.Cash
      ? bookcarsTypes.CashAccountType.Cash
      : bookcarsTypes.CashAccountType.Bank
    const targetSession = isIncome ? currentByAccount[targetAccount] : session
    if (isIncome && (!targetSession?._id || targetSession.status !== bookcarsTypes.CashSessionStatus.Open)) {
      setDialogError(strings.METHOD_NO_SESSION.replace('{account}', accountName(targetAccount)))
      return
    }
    savingRef.current = true
    setSaving(true)
    setDialogError('')
    try {
      const movementKey = movementIdempotencyKey || `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const createAttempt = (confirmDuplicate = false) => CashService.createMovement(targetSession?._id || session._id || '', {
        date: movementDateRef.current,
        direction: movementDirection,
        amount: Number(movementAmount),
        source: bookcarsTypes.CashMovementSource.Manual,
        ...(isIncome ? {
          incomeCategory: movementCategory as bookcarsTypes.OtherIncomeCategory,
          method: movementMethod,
          ...(movementCarId ? { car: movementCarId } : {}),
        } : { reference: movementReference }),
        idempotencyKey: movementKey,
        note: movementNote,
        ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
      }, supplierScope)
      try {
        await createAttempt()
      } catch (attemptError) {
        const detail = helper.getErrorMessage(attemptError, '')
        const code = (attemptError as { response?: { data?: { code?: unknown } } })?.response?.data?.code
        if ((code === 'NATURAL_DUPLICATE_SUSPECTED' || detail.includes('NATURAL_DUPLICATE_SUSPECTED'))
          && globalThis.confirm(detail.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, ''))) {
          await createAttempt(true)
        } else {
          throw attemptError
        }
      }
      const recordedAmount = Number(movementAmount)
      setMovementAmount('')
      setMovementReference('')
      setMovementNote('')
      setMovementCategory('')
      setMovementCarId('')
      setSessionDialog(null)
      setSuccessMessage(`${isIncome ? strings.OTHER_INCOME : strings.ADD_MOVEMENT}: ${formatAmount(recordedAmount)}`)
      // Show the drawer the money landed in, not the previous one.
      if (isIncome && targetAccount !== accountFocus) {
        setAccountFocus(targetAccount)
      }
      await onLoad(UserService.getCurrentUser() || undefined)
    } catch (error) {
      setDialogError(helper.getErrorMessage(error, strings.SESSION_ERROR))
      await onLoad(UserService.getCurrentUser() || undefined).catch(() => undefined)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const saveSession = async () => {
    if (savingRef.current) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setDialogError('')
    try {
      if (!canMutate) {
        setDialogError(strings.AGENCY_REQUIRED)
        return
      }
      if (sessionDialog === 'open') {
        // F6 / W3 C-1 — a blank opening chains from the previous counted
        // close (the server defaults it); a value that differs from the
        // chain needs a recorded reason. The server enforces both.
        // E2E-A: a negative/huge opening balance refuses here.
        if (openingBalance.trim() !== '' && !cashBalanceValid(openingBalance)) {
          setDialogError(strings.AMOUNT_INVALID)
          return
        }
        const entered = openingBalance.trim() === '' ? undefined : Number(openingBalance)
        if (previousCloseBalance !== null && entered !== undefined && entered !== previousCloseBalance && openingDifferenceReason.trim().length < 3) {
          setDialogError(strings.OPENING_DIFFERENCE_REASON_REQUIRED)
          return
        }
        const opened = await CashService.open({ account: openAccount, openingBalance: entered, openingDifferenceReason: openingDifferenceReason.trim() || undefined, supplier: supplierScope, locationId: openLocationId || undefined })
        setSessionDialog(null)
        setSuccessMessage(strings.SESSION_OPEN_DETAIL.replace('{opening}', formatAmount(opened.openingBalance)))
        await onLoad(UserService.getCurrentUser() || undefined)
        return
      } else if (sessionDialog === 'close' && session?._id) {
        // F6 / W3 C-4 — pending entries are carried only with a reason,
        // and any discrepancy needs an approved reason (tolerance is
        // ZERO). The server re-checks both against the live session.
        if (!cashBalanceValid(countedBalance)) {
          setDialogError(strings.COUNTED_REQUIRED)
          return
        }
        const counted = Number(countedBalance)
        const expected = closePreview?.expectedBalance ?? session.expectedClosingBalance ?? counted
        const discrepancy = Number((counted - expected).toFixed(2))
        const pendingCount = closePreview?.pendingCount ?? 0
        if (pendingCount > 0 && pendingCarryReason.trim().length < 3) {
          setDialogError(strings.PENDING_CARRY_REASON_REQUIRED)
          return
        }
        if (discrepancy !== 0 && discrepancyReason.trim().length < 3) {
          setDialogError(strings.DISCREPANCY_REASON_REQUIRED)
          return
        }
        const closed = await CashService.close(session._id, { countedClosingBalance: counted, closingNote, acknowledgePending: pendingCount > 0, pendingCarryReason: pendingCarryReason.trim() || undefined, discrepancyApproved: discrepancy !== 0, discrepancyReason: discrepancyReason.trim() || undefined }, supplierScope)
        setSessionDialog(null)
        setSuccessMessage(strings.SESSION_CLOSED_DETAIL
          .replace('{expected}', formatAmount(closed.expectedClosingBalance ?? expected))
          .replace('{counted}', formatAmount(closed.countedClosingBalance ?? counted))
          .replace('{discrepancy}', formatAmount(closed.discrepancy ?? discrepancy)))
        await onLoad(UserService.getCurrentUser() || undefined)
        return
      }
      setSessionDialog(null)
      setSuccessMessage(strings.SESSION_CLOSED)
      await onLoad(UserService.getCurrentUser() || undefined)
    } catch (error) {
      setDialogError(helper.getErrorMessage(error, strings.SESSION_ERROR))
      await onLoad(UserService.getCurrentUser() || undefined).catch(() => undefined)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // F6 / W3 C-5 — headline figures come from the server-side journal
  // totals (one scope, confirmed-only, deposits held separately).
  // They are never re-summed from the rendered rows: a reversed,
  // pending or deposit row must not leak back into income/expenses.
  const income = journalTotals?.income ?? 0
  const expenses = journalTotals?.expenses ?? 0
  const net = journalTotals?.net ?? 0
  const deposits = journalTotals?.deposits ?? 0
  const depositRefunds = journalTotals?.depositRefunds ?? 0
  const pendingIn = journalTotals?.pendingIn ?? 0
  const pendingOut = journalTotals?.pendingOut ?? 0
  // OpFix26 A: trashed-linked part of the balance (included, labelled).
  const trashedNet = journalTotals?.trashedNet ?? 0
  const trashedCount = journalTotals?.trashedCount ?? 0

  // GA-PAR-24 — on-demand Z-report PDF for the closed focused session.
  // Same blob-download pattern as the Reports car PDF; the button renders
  // only for a closed session and shares the close action's gating.
  const downloadZReport = async () => {
    if (!session?._id) {
      return
    }
    try {
      setSessionError(false)
      setSessionErrorMessage('')
      const blob = await CashService.zReport(session._id, supplierScope)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `gestion-auto-z-report-${session._id}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      setSessionError(true)
      setSessionErrorMessage(helper.getErrorMessage(error, strings.Z_REPORT_ERROR))
      helper.error(error, helper.getErrorMessage(error, strings.Z_REPORT_ERROR))
    }
  }

  const otherAccount = accountFocus === bookcarsTypes.CashAccountType.Cash ? bookcarsTypes.CashAccountType.Bank : bookcarsTypes.CashAccountType.Cash
  const otherCurrent = currentByAccount[otherAccount]

  // F6 / W3 C-1 — prefill the opening balance from the previous
  // counted close of the chosen account (null on a first session).
  const loadPreviousClose = async (account: bookcarsTypes.CashAccountType, locationId = openLocationId) => {
    try {
      const prev = await CashService.previousClose(account, supplierScope, locationId || undefined)
      setPreviousCloseBalance(prev ? prev.countedClosingBalance : null)
      setOpeningBalance(prev ? String(prev.countedClosingBalance) : '0')
      setOpeningDifferenceReason('')
    } catch {
      setPreviousCloseBalance(null)
    }
  }

  const openSessionDialog = async () => {
    setDialogError('')
    // Default the dialog to the focused account, or to the other account when
    // the focused one already has an open session.
    const account = !currentByAccount[accountFocus] ? accountFocus : (!otherCurrent ? otherAccount : accountFocus)
    setOpenAccount(account)
    setOpenLocationId('')
    setSessionDialog('open')
    // Branch options load lazily for the open dialog only.
    const supplierId = supplierScope || agencyPermissions?.supplier || undefined
    if (supplierId) {
      try {
        const result = await LocationService.getLocations('', 1, 100, supplierId)
        setBranchOptions(result?.[0]?.resultData || [])
      } catch {
        setBranchOptions([])
      }
    }
    await loadPreviousClose(account, '')
  }

  // F6 / W3 C-4 — the close dialog previews the whole session's pending
  // entries and the expected balance (unfiltered: the journal table
  // itself may be date-filtered), so the closer sees what will be
  // carried and what discrepancy they are approving.
  const openCloseDialog = async () => {
    setDialogError('')
    // Count the cash, then type the total: never anchor on expected.
    setCountedBalance('')
    setSessionDialog('close')
    setPendingCarryReason('')
    setDiscrepancyReason('')
    setClosePreview(null)
    if (!session?._id) {
      return
    }
    try {
      const journal = await CashService.journal(session._id, supplierScope)
      const pending = (journal.rows || []).filter((row) => row.status === 'pending')
      setClosePreview({
        pendingCount: pending.length,
        pendingIn: pending.filter((row) => row.direction === bookcarsTypes.CashMovementDirection.In).reduce((sum, row) => sum + row.amount, 0),
        pendingOut: pending.filter((row) => row.direction === bookcarsTypes.CashMovementDirection.Out).reduce((sum, row) => sum + row.amount, 0),
        expectedBalance: journal.totals.expectedBalance,
      })
    } catch {
      setClosePreview(null)
    }
  }

  // F6 / W3 C-5 — journal CSV export (same filters + server totals as
  // the page). Same blob-download pattern as the Z-report.
  const downloadJournalCsv = async () => {
    if (!session?._id) {
      return
    }
    try {
      setSessionError(false)
      setSessionErrorMessage('')
      const blob = await CashService.journalCsv(session._id, supplierScope, { from: from || undefined, to: to || undefined })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `gestion-auto-cash-journal-${session._id}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      setSessionError(true)
      setSessionErrorMessage(helper.getErrorMessage(error, strings.JOURNAL_EXPORT_ERROR))
      helper.error(error, helper.getErrorMessage(error, strings.JOURNAL_EXPORT_ERROR))
    }
  }

  return (
    <Layout strict onLoad={onLoad}>
      {cashDenied ? <AccessDenied /> : (
      <div className="agency-cash">
        <div className="agency-cash__heading">
          <Typography component="h1" className="agency-cash__title">{strings.TITLE}<HelpIcon text={`${helpStrings.HELP_CASH_EQUATION} ${helpStrings.HELP_CASH_CLOSE}`} /></Typography>
          <Typography className="agency-cash__subtitle">{strings.SUBTITLE}</Typography>
          <div className="agency-cash__session">
            <TextField select size="small" label={strings.ACCOUNT} value={accountFocus} onChange={(event) => setAccountFocus(event.target.value as bookcarsTypes.CashAccountType)} SelectProps={{ native: true }}>
              <option value={bookcarsTypes.CashAccountType.Cash}>{strings.CASH}</option>
              <option value={bookcarsTypes.CashAccountType.Bank}>{strings.BANK_ACCOUNT}</option>
            </TextField>
            {otherCurrent ? <span>{`${accountName(otherAccount)} · ${strings.SESSION_OPEN}`}</span> : null}
            <span>{session ? `${accountName(session.account)} · ${session.status === bookcarsTypes.CashSessionStatus.Open ? strings.SESSION_OPEN : strings.SESSION_CLOSED} · ${session.currency}` : strings.NO_SESSION}</span>
            {session && <span className="agency-cash__session-balances">{strings.OPENING_BALANCE}: {formatAmount(session.openingBalance)} · {strings.EXPECTED}: {session.expectedClosingBalance === undefined ? '—' : formatAmount(session.expectedClosingBalance)} · {strings.COUNTED_BALANCE}: {session.countedClosingBalance === undefined ? '—' : formatAmount(session.countedClosingBalance)} · {strings.DISCREPANCY}: {session.discrepancy === undefined ? '—' : formatAmount(session.discrepancy)}</span>}
            {session?.status === bookcarsTypes.CashSessionStatus.Open ? <span className="agency-cash__session-actions"><Button disabled={!canAddMovement} variant="contained" onClick={() => { setMovementIdempotencyKey(`manual-${Date.now()}-${Math.random().toString(36).slice(2)}`); movementDateRef.current = new Date(); setDialogError(''); setMovementDirection(bookcarsTypes.CashMovementDirection.In); setMovementCategory(''); setMovementCarId(''); setMovementMethod(session?.account === bookcarsTypes.CashAccountType.Bank ? bookcarsTypes.RentalPaymentMethod.BankTransfer : bookcarsTypes.RentalPaymentMethod.Cash); setSessionDialog('movement') }}>{strings.ADD_MOVEMENT}</Button><Button disabled={!canMutateCash} variant="outlined" onClick={openTransfer}>{strings.TRANSFER}</Button><Button disabled={!canOpenCloseCash} variant="outlined" onClick={openCloseDialog}>{strings.CLOSE_SESSION}</Button></span> : <span className="agency-cash__session-actions"><Button disabled={!canMutateCash} variant="outlined" onClick={downloadZReport}>{strings.Z_REPORT}</Button><Button disabled={!canOpenCloseCash} variant="contained" onClick={openSessionDialog}>{strings.OPEN_SESSION}</Button></span>}
          </div>
        </div>
        {loadError && <Alert severity="error" className="agency-cash__alert" action={<Button color="inherit" size="small" onClick={() => void onLoad(UserService.getCurrentUser() || undefined)}>{feedbackStrings.RETRY}</Button>}>{strings.LOAD_ERROR}</Alert>}
        {carsPartial && <Alert severity="warning" className="agency-cash__alert">{dashboardStrings.PARTIAL_DATA}</Alert>}
        {successMessage && <Alert severity="success" className="agency-cash__alert" onClose={() => setSuccessMessage('')}>{successMessage}</Alert>}
        {sessionError && <Alert severity="error" className="agency-cash__alert">{sessionErrorMessage || strings.SESSION_ERROR}</Alert>}
        {isAdmin && <div className="agency-cash__toolbar"><TextField select size="small" label={strings.AGENCY} value={agencyId} onChange={(event) => setAgencyId(event.target.value)}><MenuItem value="">{strings.ALL_AGENCIES}</MenuItem>{agencies.map((agency) => <MenuItem key={agency._id} value={agency._id || ''}>{agency.fullName}</MenuItem>)}</TextField>{!agencyId && <Typography variant="caption">{strings.AGENCY_REQUIRED}</Typography>}</div>}
        <div className="agency-cash__summary">
          <Card><CardContent><span className="agency-cash__summary-icon"><AccountBalanceWalletRoundedIcon /></span><small>{strings.INCOME}</small><strong>{loading ? '—' : formatAmount(income)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-cash__summary-icon agency-cash__summary-icon--out">−</span><small>{strings.EXPENSES}</small><strong>{loading ? '—' : formatAmount(expenses)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-cash__summary-icon agency-cash__summary-icon--net"><ScaleRoundedIcon /></span><small>{strings.NET}</small><strong className={!loading && net < 0 ? 'agency-cash__amount--out' : undefined}>{loading ? '—' : formatAmount(net)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-cash__summary-icon"><SavingsRoundedIcon /></span><small>{strings.DEPOSITS}</small><strong>{loading ? '—' : formatAmount(deposits)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-cash__summary-icon agency-cash__summary-icon--out">−</span><small>{strings.DEPOSIT_REFUNDS}</small><strong>{loading ? '—' : formatAmount(depositRefunds)}</strong></CardContent></Card>
        </div>
        {canReadReports && (!isAdmin || !!agencyId) && <DueCountBanner />}
        {!loading && (pendingIn > 0 || pendingOut > 0) && <Typography variant="caption" className="agency-cash__pending">{strings.PENDING}: +{formatAmount(pendingIn)} / −{formatAmount(pendingOut)}</Typography>}
        {!loading && ((journalTotals?.unclassifiedManualIn || 0) > 0 || (journalTotals?.floatIn || 0) > 0) && <Typography variant="caption" className="agency-cash__pending">{strings.UNCLASSIFIED_IN}: {formatAmount(journalTotals?.unclassifiedManualIn || 0)} · {strings.FLOAT_IN}: {formatAmount(journalTotals?.floatIn || 0)}</Typography>}
        {!loading && trashedCount > 0 && <Alert severity="info" className="agency-cash__alert">{strings.TRASHED_IN_BALANCE.replace('{amount}', formatAmount(trashedNet)).replace('{count}', String(trashedCount))}</Alert>}
        {!loading && unlinkedCashPayments.length > 0 && <Alert severity="warning" className="agency-cash__alert">{strings.UNLINKED_CASH}: {formatAmount(unlinkedCashTotal)} ({unlinkedCashCount ?? unlinkedCashPayments.length})</Alert>}
        {!loading && unlinkedBankPayments.length > 0 && <Alert severity="warning" className="agency-cash__alert">{strings.UNLINKED_BANK}: {formatAmount(unlinkedBankTotal)} ({unlinkedBankCount ?? unlinkedBankPayments.length})</Alert>}
        {!loading && unlinkedCashPayments.length > 0 && (
          <section className="agency-cash__panel">
            <Typography variant="subtitle2">{strings.UNLINKED_CASH}</Typography>
            {linkHint(bookcarsTypes.CashAccountType.Cash) && <Typography variant="caption">{linkHint(bookcarsTypes.CashAccountType.Cash)}</Typography>}
            {unlinkedCashPayments.map((row) => (
              <MoneyCard
                key={row.id}
                title={row.bookingReference || '—'}
                statusLabel={row.purpose}
                status="unpaid"
                date={formatDate(row.date)}
                money={`${row.direction === bookcarsTypes.RentalPaymentDirection.Debit ? '−' : '+'}${formatAmount(row.amount)}`}
                primaryLabel={strings.LINK}
                primaryDisabled={linkingId === row.id || session?.account !== bookcarsTypes.CashAccountType.Cash || session?.status !== bookcarsTypes.CashSessionStatus.Open}
                onPrimary={() => handleLinkUnlinked(row.id, 'cash')}
              />
            ))}
          </section>
        )}
        {!loading && unlinkedBankPayments.length > 0 && (
          <section className="agency-cash__panel">
            <Typography variant="subtitle2">{strings.UNLINKED_BANK}</Typography>
            {linkHint(bookcarsTypes.CashAccountType.Bank) && <Typography variant="caption">{linkHint(bookcarsTypes.CashAccountType.Bank)}</Typography>}
            {unlinkedBankPayments.map((row) => (
              <MoneyCard
                key={row.id}
                title={row.bookingReference || '—'}
                statusLabel={row.purpose}
                status="unpaid"
                date={formatDate(row.date)}
                money={`${row.direction === bookcarsTypes.RentalPaymentDirection.Debit ? '−' : '+'}${formatAmount(row.amount)}`}
                primaryLabel={strings.LINK}
                primaryDisabled={linkingId === row.id || session?.account !== bookcarsTypes.CashAccountType.Bank || session?.status !== bookcarsTypes.CashSessionStatus.Open}
                onPrimary={() => handleLinkUnlinked(row.id, 'bank')}
              />
            ))}
          </section>
        )}
        <section className="agency-cash__panel">
          <div className="agency-cash__toolbar">
            <TextField size="small" placeholder={strings.SEARCH} slotProps={{ htmlInput: { 'aria-label': strings.SEARCH } }} value={keyword} onChange={(event) => setKeyword(event.target.value)} />
            <TextField size="small" type="date" label={strings.FROM} value={from} onChange={(event) => setFrom(event.target.value)} InputLabelProps={{ shrink: true }} />
            <TextField size="small" type="date" label={strings.TO} value={to} onChange={(event) => setTo(event.target.value)} InputLabelProps={{ shrink: true }} />
            <Button variant="outlined" disabled={!session} onClick={downloadJournalCsv}>{strings.EXPORT_CSV}</Button>
          </div>
          {loading ? <div className="agency-cash__empty">…</div> : filtered.length === 0 ? (
            <div className="agency-cash__empty"><AccountBalanceWalletRoundedIcon /><p>{loadError ? strings.LOAD_ERROR : strings.EMPTY}</p></div>
          ) : filtered.map((row) => (
            <MoneyCard
              key={row.id}
              title={`${row.reason}${row.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? ` · ${strings.DEPOSIT}` : ''}${row.bookingTrashed ? ` · ${strings.TRASHED_BOOKING}` : ''}`}
              statusLabel={`${row.direction === 'in' ? strings.INCOMING : strings.OUTGOING}${row.status === 'pending' ? ` · ${strings.PENDING}` : ''}`}
              status={row.status === 'pending' ? 'unpaid' : row.direction === 'in' ? 'paid' : 'neutral'}
              date={formatDate(row.date)}
              pairs={[
                { label: strings.METHOD, value: row.method },
                ...(row.context ? [{ label: strings.CONTEXT, value: row.context }] : []),
              ]}
              money={`${row.direction === 'out' ? '−' : '+'}${formatAmount(row.amount)}`}
            />
          ))}
        </section>
        <Dialog className="agency-cash__dialog-root" open={sessionDialog !== null} onClose={saving ? undefined : () => setSessionDialog(null)} fullWidth maxWidth="xs">
          <DialogTitle>{sessionDialog === 'open' ? strings.OPEN_SESSION : sessionDialog === 'close' ? strings.CLOSE_SESSION : strings.ADD_MOVEMENT}</DialogTitle>
          <DialogContent className="agency-cash__dialog">
            {dialogError && <Alert severity="error">{dialogError}</Alert>}
            {sessionDialog === 'open' ? <><TextField select label={strings.ACCOUNT} value={openAccount} onChange={(event) => { const account = event.target.value as bookcarsTypes.CashAccountType; setOpenAccount(account); loadPreviousClose(account) }} SelectProps={{ native: true }}><option value={bookcarsTypes.CashAccountType.Cash} disabled={!!currentByAccount[bookcarsTypes.CashAccountType.Cash]}>{strings.CASH}</option><option value={bookcarsTypes.CashAccountType.Bank} disabled={!!currentByAccount[bookcarsTypes.CashAccountType.Bank]}>{strings.BANK_ACCOUNT}</option></TextField>{branchOptions.length > 1 && <TextField select InputLabelProps={{ shrink: true }} label={strings.BRANCH} value={openLocationId} onChange={(event) => { setOpenLocationId(event.target.value); loadPreviousClose(openAccount, event.target.value) }} SelectProps={{ native: true }}><option value="">{strings.ALL_BRANCHES}</option>{branchOptions.map((branch) => <option key={branch._id} value={branch._id}>{branch.name || branch.values?.[0]?.value || branch._id}</option>)}</TextField>}<TextField autoFocus type="number" label={strings.OPENING_BALANCE} value={openingBalance} onChange={(event) => setOpeningBalance(event.target.value)} inputProps={{ min: 0, step: 0.01, max: MAX_MONEY_AMOUNT }} />{previousCloseBalance !== null && <Typography variant="body2">{strings.OPENING_CHAINED}: {formatAmount(previousCloseBalance)}</Typography>}{previousCloseBalance !== null && openingBalance !== '' && Number(openingBalance) !== previousCloseBalance && <TextField label={strings.OPENING_DIFFERENCE_REASON} value={openingDifferenceReason} onChange={(event) => setOpeningDifferenceReason(event.target.value)} multiline minRows={2} />}</> : sessionDialog === 'close' ? <>{!canMutateCash && <Typography variant="body2">{strings.COUNTER_CLOSE_HINT}</Typography>}<TextField autoFocus type="number" label={strings.COUNTED_BALANCE} value={countedBalance} onChange={(event) => setCountedBalance(event.target.value)} inputProps={{ min: 0, step: 0.01, max: MAX_MONEY_AMOUNT }} /><TextField label={strings.CLOSE_NOTE} value={closingNote} onChange={(event) => setClosingNote(event.target.value)} multiline minRows={2} />{closePreview && closePreview.pendingCount > 0 && <Typography variant="body2">{strings.CLOSE_PENDING_WARNING}: {closePreview.pendingCount} (<bdi dir="ltr">{formatAmount(closePreview.pendingIn)} / {formatAmount(closePreview.pendingOut)}</bdi>)</Typography>}{closePreview && closePreview.pendingCount > 0 && <TextField label={strings.PENDING_CARRY_REASON} value={pendingCarryReason} onChange={(event) => setPendingCarryReason(event.target.value)} multiline minRows={2} />}{closePreview && Number((Number(countedBalance) - closePreview.expectedBalance).toFixed(2)) !== 0 && <Typography variant="body2">{strings.CLOSE_DISCREPANCY_WARNING}: {formatAmount(Number((Number(countedBalance) - closePreview.expectedBalance).toFixed(2)))}</Typography>}{closePreview && Number((Number(countedBalance) - closePreview.expectedBalance).toFixed(2)) !== 0 && <TextField label={strings.DISCREPANCY_REASON} value={discrepancyReason} onChange={(event) => setDiscrepancyReason(event.target.value)} multiline minRows={2} />}</> : <><div role="group" aria-label={strings.DIRECTION} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Chip label={strings.OTHER_INCOME} color={movementDirection === bookcarsTypes.CashMovementDirection.In ? 'primary' : 'default'} variant={movementDirection === bookcarsTypes.CashMovementDirection.In ? 'filled' : 'outlined'} onClick={() => setMovementDirection(bookcarsTypes.CashMovementDirection.In)} sx={{ minHeight: 40 }} />
              <Chip label={strings.OUTGOING} color={movementDirection === bookcarsTypes.CashMovementDirection.Out ? 'primary' : 'default'} variant={movementDirection === bookcarsTypes.CashMovementDirection.Out ? 'filled' : 'outlined'} onClick={() => setMovementDirection(bookcarsTypes.CashMovementDirection.Out)} sx={{ minHeight: 40 }} />
            </div><TextField autoFocus type="number" label={strings.AMOUNT} value={movementAmount} onChange={(event) => setMovementAmount(event.target.value)} inputProps={{ min: 0, step: 0.01, max: MAX_MONEY_AMOUNT }} />{movementDirection === bookcarsTypes.CashMovementDirection.In ? <><div role="group" aria-label={strings.METHOD} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {([
                [bookcarsTypes.RentalPaymentMethod.Cash, strings.CASH],
                [bookcarsTypes.RentalPaymentMethod.BankTransfer, strings.BANK],
                [bookcarsTypes.RentalPaymentMethod.Card, strings.CARD],
                [bookcarsTypes.RentalPaymentMethod.Cheque, strings.CHEQUE],
              ] as const).map(([value, label]) => (
                <Chip key={value} label={label} color={movementMethod === value ? 'primary' : 'default'} variant={movementMethod === value ? 'filled' : 'outlined'} onClick={() => setMovementMethod(value)} sx={{ minHeight: 40 }} />
              ))}
            </div><div role="group" aria-label={strings.CATEGORY} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {([
                [bookcarsTypes.OtherIncomeCategory.Sale, strings.CAT_SALE],
                [bookcarsTypes.OtherIncomeCategory.Penalty, strings.CAT_PENALTY],
                [bookcarsTypes.OtherIncomeCategory.Service, strings.CAT_SERVICE],
                [bookcarsTypes.OtherIncomeCategory.Refund, strings.CAT_REFUND],
                [bookcarsTypes.OtherIncomeCategory.Other, strings.CAT_OTHER],
                [bookcarsTypes.OtherIncomeCategory.Float, strings.CAT_FLOAT],
              ] as const).map(([value, label]) => (
                <Chip key={value} label={label} color={movementCategory === value ? 'primary' : 'default'} variant={movementCategory === value ? 'filled' : 'outlined'} onClick={() => setMovementCategory(value)} sx={{ minHeight: 40 }} />
              ))}
            </div><TextField select InputLabelProps={{ shrink: true }} label={strings.VEHICLE_OPTIONAL} value={movementCarId} onChange={(event) => setMovementCarId(event.target.value)} SelectProps={{ native: true }}><option value="">{strings.NO_VEHICLE}</option>{movementCars.map((car) => <option key={car._id} value={car._id || ''}>{car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name}</option>)}</TextField><TextField label={strings.COMMENT} value={movementNote} onChange={(event) => setMovementNote(event.target.value)} multiline minRows={2} /><Typography variant="body2">{strings.OTHER_INCOME_HINT}</Typography></> : <><TextField label={strings.REFERENCE} value={movementReference} onChange={(event) => setMovementReference(event.target.value)} /><TextField label={strings.NOTE} value={movementNote} onChange={(event) => setMovementNote(event.target.value)} multiline minRows={2} /><Typography variant="body2">{strings.MANUAL_GUARD}</Typography></>}</>}
          </DialogContent>
          <DialogActions><Button onClick={() => setSessionDialog(null)} disabled={saving}>{strings.CANCEL}</Button><Button variant="contained" onClick={sessionDialog === 'movement' ? saveMovement : saveSession} disabled={saving}>{saving ? feedbackStrings.WORKING : sessionDialog === 'open' ? strings.OPEN_SESSION : sessionDialog === 'close' ? strings.CLOSE_SESSION : strings.SAVE}</Button></DialogActions>
        </Dialog>
        <Dialog className="agency-cash__dialog-root" open={transferDialog} onClose={saving ? undefined : () => setTransferDialog(false)} fullWidth maxWidth="xs">
          <DialogTitle>{strings.TRANSFER}</DialogTitle>
          <DialogContent className="agency-cash__dialog">
            {dialogError && <Alert severity="error">{dialogError}</Alert>}
            <TextField select label={strings.FROM} value={transferFrom} onChange={(event) => setTransferFrom(event.target.value)} SelectProps={{ native: true }}>
              <option value="" />
              {sessions.filter((item) => item.status === bookcarsTypes.CashSessionStatus.Open).map((item) => <option key={item._id} value={item._id}>{accountName(item.account)} · {item.currency}</option>)}
            </TextField>
            <TextField select label={strings.TO} value={transferTo} onChange={(event) => setTransferTo(event.target.value)} SelectProps={{ native: true }}>
              <option value="" />
              {sessions.filter((item) => item.status === bookcarsTypes.CashSessionStatus.Open && item._id !== transferFrom).map((item) => <option key={item._id} value={item._id}>{accountName(item.account)} · {item.currency}</option>)}
            </TextField>
            <TextField autoFocus type="number" label={strings.AMOUNT} value={transferAmount} onChange={(event) => setTransferAmount(event.target.value)} inputProps={{ min: 0, step: 0.01, max: MAX_MONEY_AMOUNT }} />
            <TextField label={strings.REFERENCE} value={transferReference} onChange={(event) => setTransferReference(event.target.value)} />
            <TextField label={strings.NOTE} value={transferNote} onChange={(event) => setTransferNote(event.target.value)} multiline minRows={2} />
          </DialogContent>
          <DialogActions><Button onClick={() => setTransferDialog(false)} disabled={saving}>{strings.CANCEL}</Button><Button variant="contained" onClick={saveTransfer} disabled={saving}>{saving ? feedbackStrings.WORKING : strings.TRANSFER}</Button></DialogActions>
        </Dialog>
      </div>
      )}
    </Layout>
  )
}

export default CashJournal


