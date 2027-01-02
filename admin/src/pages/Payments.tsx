import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Alert, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, Menu, MenuItem, TextField, Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import PaymentsRoundedIcon from '@mui/icons-material/PaymentsRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import * as BookingService from '@/services/BookingService'
import * as SupplierService from '@/services/SupplierService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as UserService from '@/services/UserService'
import * as helper from '@/utils/helper'
import { strings } from '@/lang/payments'
import { strings as helpStrings } from '@/lang/help-texts'
import { strings as commonStrings } from '@/lang/common'
import HelpIcon from '@/components/HelpIcon'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { formatAmount as formatSharedAmount, formatAmountForLanguage, formatDate as formatAgencyDate, formatDateForLanguage, MAX_MONEY_AMOUNT } from '@/utils/format'
import env from '@/config/env.config'
import { buildWhatsAppUrl, clientTemplate, formatTemplate } from '@/utils/whatsapp'
import { strings as dashboardStrings } from '@/lang/dashboard'
import BookingPickerAutocomplete from '@/components/BookingPickerAutocomplete'
import MoneyCard from '@/components/MoneyCard'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import { mergePickerRows } from '@/components/bookingPickerSearch'

import '@/assets/css/payments.css'

interface PaymentForm {
  booking: string
  date: string
  amount: string
  method: bookcarsTypes.RentalPaymentMethod
  purpose: bookcarsTypes.RentalPaymentPurpose
  // F6 / W3 P-8 — a debit is a manual debit / standalone refund entry
  // (ledger only, accountant-or-above, reason required).
  direction: bookcarsTypes.RentalPaymentDirection
  reason: string
  reference: string
  note: string
}

const emptyForm = (): PaymentForm => ({
  booking: '', date: new Date().toISOString().slice(0, 10), amount: '',
  method: bookcarsTypes.RentalPaymentMethod.Cash, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
  direction: bookcarsTypes.RentalPaymentDirection.Credit, reason: '', reference: '', note: '',
})

// F6 / W3 X-1 — the payments table is server-paginated.
const PAGE_SIZE = 50

const getBooking = (payment: bookcarsTypes.RentalPayment): bookcarsTypes.Booking | undefined => (
  typeof payment.booking === 'string' ? undefined : payment.booking
)

// Visible contract label: the human reference (GA-PAR-02) when the booking
// has one. R9-24 — a reference-less booking (pre-GA-PAR-02 legacy rows)
// must never read as a bare id fragment ("B6A897DD"): fall back to a
// readable identifier — vehicle + customer + rental end — the same
// facts the neighbouring columns already show.
const bookingLabel = (booking?: bookcarsTypes.Booking) => {
  if (booking?.reference) return booking.reference
  const car = carName(booking)
  const customer = customerName(booking)
  const when = booking?.to ? formatDate(new Date(booking.to)) : ''
  const parts = [car === '—' ? '' : car, customer === '—' ? '' : customer, when].filter(Boolean)
  return parts.length ? parts.join(' — ') : '—'
}

const carName = (booking?: bookcarsTypes.Booking) => {
  if (!booking || typeof booking.car === 'string') {
    return '—'
  }
  return `${booking.car.name}${booking.car.licensePlate ? ` · ${booking.car.licensePlate}` : ''}`
}

const customerName = (booking?: bookcarsTypes.Booking) => (
  booking?.driver && typeof booking.driver !== 'string' ? booking.driver.fullName || booking.driver.email || '—' : '—'
)

// R5-05 — the hold-reason label for a Void-hold row: the sweeper's
// stamped reason, in the user's language. Unknown / unstamped rows
// (older holds carry no reason) show nothing.
const holdReasonLabel = (reason?: string) => {
  if (reason === 'held') return strings.HOLD_REASON_HELD
  if (reason === 'refund-failed') return strings.HOLD_REASON_REFUND_FAILED
  if (reason === 'provider-error') return strings.HOLD_REASON_PROVIDER_ERROR
  return ''
}

// Wave D (B9/B10) — shared 2dp money + Casablanca-pinned dates.
const formatDate = (date: Date) => formatAgencyDate(date)

const formatAmount = (amount: number) => formatSharedAmount(amount)

// GH-02 — the extended receivable row: a local extension of the
// shared OverdueReceivableRow until the shared type gains these
// fields (see the optional types script). Payments.tsx reads the new
// fields through this cast.
interface ReceivableRow extends bookcarsTypes.OverdueReceivableRow {
  daysOverdue: number
  paymentDueAt?: string | Date
  daysToPaymentDue: number | null
  depositHeld: number
  lastRemindedAt?: string | Date
  reminderCount: number
  paidInFull: boolean
  paidRent: number
  contractTotal: number
  ageBucket: string
  lifecycle?: bookcarsTypes.ContractLifecycle
  status?: bookcarsTypes.BookingStatus
  pickupAt?: string | Date
  holdExpiresAt?: string | Date
  actions: { canTakePayment: boolean, canConfirm: boolean, canCancel: boolean, canMarkNoShow: boolean }
}

const Payments = () => {
  const agencyPermissions = useAgencyPermissions()
  const paymentsDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadPayments)
  const canRecordPayments = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.RecordPayments)
  // R18 — completing a manual refund is Owner/Manager (DecideRefunds);
  // backend enforces regardless of this visibility gate.
  const canDecideRefunds = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.DecideRefunds)
  // R10-B-03 — the retry-confirmation condition (R4-02 / R3-01),
  // shared by the overflow menu and the row: a Void hold's
  // outstandingBalance is NOT gated on <= 0.
  const canRetryConfirmation = (row: ReceivableRow) => (row.outstandingBalance <= 0 && row.lifecycle === bookcarsTypes.ContractLifecycle.Draft && [bookcarsTypes.BookingStatus.Pending, bookcarsTypes.BookingStatus.Reserved, bookcarsTypes.BookingStatus.Deposit, bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull].includes(row.status as bookcarsTypes.BookingStatus))
    || (row.lifecycle === bookcarsTypes.ContractLifecycle.Draft && row.status === bookcarsTypes.BookingStatus.Void)
  const hasSecondaryActions = (row: ReceivableRow) => row.actions.canConfirm || row.actions.canCancel || row.actions.canMarkNoShow || canRetryConfirmation(row)
  const closeActionsMenu = () => { setActionsMenuAnchor(null); setActionsMenuRow(null) }
  const [bookings, setBookings] = useState<bookcarsTypes.Booking[]>([])
  // R23 picker: one recent page up front, typed search goes to the
  // server `query` param. pickerPartial now means the loud fallback
  // walk answered (a first page being partial is normal, not a warning).
  const [pickerPartial, setPickerPartial] = useState(false)
  const [pickerSuppliers, setPickerSuppliers] = useState<string[]>([])
  const [pickerTotal, setPickerTotal] = useState(0)
  const [payments, setPayments] = useState<bookcarsTypes.RentalPayment[]>([])
  const [collections, setCollections] = useState<bookcarsTypes.CollectionsSummary | null>(null)
  // F6 / W3 P-3 — the receivables table from the server's shared
  // outstanding definition (null until the endpoint answers).
  const [serverOverdue, setServerOverdue] = useState<bookcarsTypes.OverdueReceivableResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  // Wave D — tab/filter/search/page in the URL query (shareable,
  // back button restores). Defaults stay param-less.
  const [searchParams, setSearchParams] = useSearchParams()
  const updateParams = (updates: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(searchParams)
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === '') {
        next.delete(key)
      } else {
        next.set(key, value)
      }
    })
    setSearchParams(next, { replace })
  }
  const keyword = searchParams.get('q') || ''
  const setKeyword = (value: string) => updateParams({ q: value || null }, true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState(false)
  const [form, setForm] = useState<PaymentForm>(emptyForm)
  // F6 / W3 X-1 — server pagination for the payments table; the page
  // lives in ?page= (1-based, param-less = page 1).
  const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1)
  const loadedPageRef = useRef(0)
  const loadedTrashedRef = useRef<'exclude' | 'only' | 'include' | null>(null)
  const [paymentsTotal, setPaymentsTotal] = useState(0)
  // F6 / W3 P-8 — the Pending entry being edited (null = new entry).
  const [editingPayment, setEditingPayment] = useState<bookcarsTypes.RentalPayment | null>(null)
  // R2-B12 - the booking a pending refund is being resolved for
  // (null unless the payment dialog was opened from the refunds tab).
  const [refundBooking, setRefundBooking] = useState<bookcarsTypes.Booking | null>(null)
  // R6-26 — the Rent/Deposit caps for the booking selected in the
  // dialog come from the purpose-remaining endpoint (server side):
  // the old client-side list fetch was paginated at 100, so it could
  // miss payments and understate the caps. Null until the fetch
  // answers. (The Charge cap already came from the same endpoint —
  // R6-13 — see selectedChargeRemaining below.)
  const [selectedRentRemaining, setSelectedRentRemaining] = useState<{ remaining: number, recorded: number } | null>(null)
  const [selectedDepositRemaining, setSelectedDepositRemaining] = useState<{ remaining: number, recorded: number } | null>(null)
  // R6-13 — the Charge cap comes from the server (approved charges
  // remaining); the dialog cannot derive it from the posted totals.
  const [selectedChargeRemaining, setSelectedChargeRemaining] = useState<{ remaining: number, recorded: number } | null>(null)
  const [reversingId, setReversingId] = useState('')
  const [notice, setNotice] = useState('')
  // Audit-fix 2026-11-24 (F-02) — a payment whose confirmation was
  // blocked (e.g. an overdue maintenance schedule): the 201 carries the
  // conflict, and the manager retries from here once it is cleared.
  const [refreshConflict, setRefreshConflict] = useState<{ bookingId: string, reason: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const navigate = useNavigate()
  // GH-02 / Wave 3.1 + GH-11 — Payments tabs: the receivables chase
  // ('receivables', the morning view), the ledger ('payments') and
  // the pending refunds ('refunds').
  type PaymentsTab = 'payments' | 'receivables' | 'refunds' | 'cautions' | 'cheques'
  type ReceivablesFilter = 'all' | 'overdue-due-soon' | 'overdue' | 'due-soon' | 'confirmed-unpaid' | 'paid-unconfirmed' | 'holds-expiring' | 'paid-in-full' | 'age-current' | 'age-1-7' | 'age-8-30' | 'age-30-plus'
  const tabParam = searchParams.get('tab')
  const activeTab: PaymentsTab = tabParam === 'payments' || tabParam === 'refunds' || tabParam === 'cautions' || tabParam === 'cheques' ? tabParam : 'receivables'
  const setActiveTab = (tab: PaymentsTab) => updateParams({ tab: tab === 'receivables' ? null : tab })
  const filterParam = searchParams.get('filter') || 'overdue-due-soon'
  const receivablesFilter: ReceivablesFilter = ([
    'all', 'overdue-due-soon', 'overdue', 'due-soon', 'confirmed-unpaid', 'paid-unconfirmed',
    'holds-expiring', 'paid-in-full', 'age-current', 'age-1-7', 'age-8-30', 'age-30-plus',
  ] as string[]).includes(filterParam) ? filterParam as ReceivablesFilter : 'overdue-due-soon'
  const setReceivablesFilter = (filter: ReceivablesFilter) => updateParams({ filter: filter === 'overdue-due-soon' ? null : filter })
  // OpFix26 A: payments rows/CSV trashed universe. Default exclude
  // (matches the headline totals); only = reconciliation view;
  // include = full ledger, trashed rows labelled either way.
  type TrashedFilter = 'exclude' | 'only' | 'include'
  const trashedParam = searchParams.get('trashed')
  const trashedFilter: TrashedFilter = trashedParam === 'only' || trashedParam === 'include' ? trashedParam : 'exclude'
  const setTrashedFilter = (value: TrashedFilter) => updateParams({ trashed: value === 'exclude' ? null : value, page: null })
  // R2-B03 - GH-04 links land here with ?clientId=<userId> (User list
  // balance, client-detail balance + oldest-due). The id is read once
  // on mount (same URLSearchParams convention as UpdateBooking's ?b=)
  // and kept in state so the chip can clear it without a reload. An
  // invalid id clears to undefined (show all) rather than breaking
  // the page - the endpoint would 400 it otherwise.
  const clientIdParam = searchParams.get('clientId')
  const clientIdFilter = clientIdParam && /^[0-9a-fA-F]{24}$/.test(clientIdParam) ? clientIdParam : undefined
  const [pendingRefunds, setPendingRefunds] = useState<RentalPaymentService.PendingRefundsResponse | null>(null)
  // Car-Pro R2 — cautions ledger + per-contract costs dialog.
  const [cautionsData, setCautionsData] = useState<bookcarsTypes.CautionsResponse | null>(null)
  const [costsFor, setCostsFor] = useState<{ booking: bookcarsTypes.Booking, costs: bookcarsTypes.ContractCostsResponse | null } | null>(null)
  const [chasingId, setChasingId] = useState('')
  const [markingRefundId, setMarkingRefundId] = useState<string | null>(null)
  const [confirmingId, setConfirmingId] = useState('')
  // R10-B-03 — overflow-menu state for the receivables row actions.
  const [actionsMenuAnchor, setActionsMenuAnchor] = useState<HTMLElement | null>(null)
  const [actionsMenuRow, setActionsMenuRow] = useState<ReceivableRow | null>(null)
  const reversalInFlight = useRef<Set<string>>(new Set())
  // Keep one key per payment interaction so a lost response can be safely retried.
  // A new payment ID gets a new key; the server remains the final idempotency authority.
  const reversalKeys = useRef<Record<string, string>>({})
  // Wave 1.5 — one idempotency key per new-payment dialog session (same
  // pattern as reversalKeys): a retry after a lost response re-sends the
  // SAME key, so the server replays the original payment instead of
  // posting a second one. A fresh UUID per save attempt defeated the
  // server-side dedupe.
  const createKey = useRef<string>('')

  // R2-B11 - the refunds tab fetch and the collections summary,
  // extracted from reload() so the payment handlers can refresh
  // them too (same degrade rule: a failure leaves the tab/card
  // empty, never the page).
  const refreshPendingRefunds = useCallback(async () => {
    try {
      setPendingRefunds(await RentalPaymentService.pendingRefunds())
    } catch {
      setPendingRefunds(null)
    }
  }, [])

  const refreshCollections = useCallback(async () => {
    try {
      setCollections(await RentalPaymentService.collectionsSummary())
    } catch {
      setCollections(null)
    }
  }, [])

  const userRef = useRef<bookcarsTypes.User | undefined>(undefined)
  const reload = useCallback(async (user?: bookcarsTypes.User) => {
    if (!user) {
      setLoading(false)
      return
    }
    userRef.current = user
    // QA 12 Dec — staff loads wait for permissions; denied roles get the
    // AccessDenied state without firing 403 requests.
    if (user.type === bookcarsTypes.UserType.Staff && !agencyPermissions?.loaded) {
      return
    }
    if (paymentsDenied) {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(false)
    try {
      const supplierIds = helper.admin(user)
        ? bookcarsHelper.flattenSuppliers(await SupplierService.getAllSuppliers())
        : [user._id || '']
      const [bookingResult, paymentPage] = await Promise.all([
        // R23: ONE recent slim page (was: walk the whole slim book);
        // typing in the dialog searches server-side. Loud fallback
        // walk inside the service if the slim endpoint fails.
        BookingService.searchBookingPicker(supplierIds, Object.values(bookcarsTypes.BookingStatus), ''),
        RentalPaymentService.list({
          page: Math.max(1, Number.parseInt(new URLSearchParams(window.location.search).get('page') || '1', 10) || 1),
          size: PAGE_SIZE,
          trashed: (['only', 'include'] as string[]).includes(new URLSearchParams(window.location.search).get('trashed') || '')
            ? new URLSearchParams(window.location.search).get('trashed') as 'only' | 'include'
            : 'exclude',
        }),
      ])
      setPickerSuppliers(supplierIds)
      setBookings(bookingResult?.rows || [])
      setPickerTotal(bookingResult?.total || 0)
      setPickerPartial(Boolean(bookingResult?.fallback))
      // F6 / W3 X-1 — the table is server-paginated. R31: the
      // envelope {rows,total,page,size} is the only shape.
      setPayments(paymentPage.rows)
      setPaymentsTotal(paymentPage.total)
      loadedPageRef.current = Math.max(1, Number.parseInt(new URLSearchParams(window.location.search).get('page') || '1', 10) || 1)
      loadedTrashedRef.current = (['only', 'include'] as string[]).includes(new URLSearchParams(window.location.search).get('trashed') || '')
        ? new URLSearchParams(window.location.search).get('trashed') as 'only' | 'include'
        : 'exclude'
      // GA-PAR-17 — collections KPI (dictionary v2026-11-15.1). A failure
      // degrades this card only, never the page.
      await refreshCollections()
      // GH-11 — pending wire/manual refunds. A failure leaves the
      // tab empty rather than breaking the page. (The receivables
      // table itself is fetched by the filter effect below, so the
      // default overdue + due-today view applies on mount.)
      await refreshPendingRefunds()
    } catch (error) {
      setLoadError(true)
      helper.error(error)
    } finally {
      setLoading(false)
    }
  }, [agencyPermissions?.loaded, paymentsDenied])

  const onLoad = reload

  useEffect(() => {
    if (agencyPermissions?.loaded && userRef.current) {
      void reload(userRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyPermissions?.loaded])

  // GH-02 — the receivables table is fetched per filter (the
  // 'overdue-due-soon' default view fetches 'all' and narrows
  // client-side, since it is the union of two server filters).
  const refreshReceivables = useCallback(async () => {
    try {
      setServerOverdue(await RentalPaymentService.overdue({
        ...(receivablesFilter === 'overdue-due-soon' ? { filter: 'all' } : { filter: receivablesFilter }),
        ...(clientIdFilter ? { clientId: clientIdFilter } : {}),
      }))
    } catch {
      setServerOverdue(null)
    }
  }, [receivablesFilter, clientIdFilter])

  useEffect(() => {
    if (agencyPermissions?.loaded && !paymentsDenied) {
      void refreshReceivables()
    }
  }, [refreshReceivables, agencyPermissions?.loaded, paymentsDenied])

  // Car-Pro R2 — cautions ledger fetch (degrades to empty, never
  // breaks the page, same rule as collections/refunds).
  const refreshCautions = useCallback(async () => {
    try {
      setCautionsData(await RentalPaymentService.cautions())
    } catch {
      setCautionsData(null)
    }
  }, [])

  useEffect(() => {
    if (agencyPermissions?.loaded && !paymentsDenied && activeTab === 'cautions') {
      void refreshCautions()
    }
  }, [refreshCautions, agencyPermissions?.loaded, paymentsDenied, activeTab])

  // Lane C — Cheques list: payments recorded by cheque (rent/charges
  // only; a deposit is cash/wire by ruling and the server refuses a
  // cheque deposit). Server-filtered by method, newest page first.
  const [chequeRows, setChequeRows] = useState<bookcarsTypes.RentalPayment[]>([])
  const [chequeKeyword, setChequeKeyword] = useState('')
  const [cautionKeyword, setCautionKeyword] = useState('')
  useEffect(() => {
    if (!agencyPermissions?.loaded || paymentsDenied || activeTab !== 'cheques') {
      return
    }
    let cancelled = false
    RentalPaymentService.list({ page: 1, size: PAGE_SIZE, method: bookcarsTypes.RentalPaymentMethod.Cheque, trashed: 'exclude' })
      .then((result) => { if (!cancelled) setChequeRows(Array.isArray(result) ? result : result.rows) })
      .catch(() => { if (!cancelled) setChequeRows([]) })
    return () => { cancelled = true }
  }, [agencyPermissions?.loaded, paymentsDenied, activeTab])

  // R6-26 — the dialog's Rent/Deposit caps come from the
  // purpose-remaining endpoint (server side, VAT-inclusive cap,
  // Charge credits never netting the rent cap): the list fetch it
  // replaces was paginated at 100, so the old totals could miss
  // payments and understate the caps. Cleared whenever the dialog
  // closes or the booking changes.
  useEffect(() => {
    if (!dialogOpen || !form.booking) {
      setSelectedRentRemaining(null)
      setSelectedDepositRemaining(null)
      return
    }
    let cancelled = false
    Promise.all([
      RentalPaymentService.purposeRemaining(form.booking, bookcarsTypes.RentalPaymentPurpose.Rent),
      RentalPaymentService.purposeRemaining(form.booking, bookcarsTypes.RentalPaymentPurpose.Deposit),
    ]).then(([rent, deposit]) => {
      if (!cancelled) {
        setSelectedRentRemaining({ remaining: rent.remaining, recorded: rent.recorded })
        setSelectedDepositRemaining({ remaining: deposit.remaining, recorded: deposit.recorded })
      }
    }).catch(() => {
      if (!cancelled) {
        setSelectedRentRemaining(null)
        setSelectedDepositRemaining(null)
      }
    })
    return () => { cancelled = true }
  }, [dialogOpen, form.booking])

  // R6-13 — fetch the Charge cap when the dialog is open on a Charge
  // purpose (approved charges remaining, server-side). Cleared whenever
  // the dialog closes, the booking changes, or the purpose leaves Charge.
  useEffect(() => {
    if (!dialogOpen || !form.booking || form.purpose !== bookcarsTypes.RentalPaymentPurpose.ChargeCash) {
      setSelectedChargeRemaining(null)
      return
    }
    let cancelled = false
    RentalPaymentService.purposeRemaining(form.booking, bookcarsTypes.RentalPaymentPurpose.ChargeCash).then((res) => {
      if (!cancelled) {
        setSelectedChargeRemaining({ remaining: res.remaining, recorded: res.recorded })
      }
    }).catch(() => {
      if (!cancelled) {
        setSelectedChargeRemaining(null)
      }
    })
    return () => { cancelled = true }
  }, [dialogOpen, form.booking, form.purpose])

  // F6 / W3 P-3 — the receivables table comes from the server's shared
  // outstanding definition (dictionary v2026-11-15.1): rentalTotal +
  // APPROVED charges − posted rent, overdue per the shared due rule.
  // The client-side fallback that used to live here needed the full
  // payment list; the list is server-paginated now (X-1), so the
  // endpoint is the single source — when it fails, the table stays
  // empty and the OVERDUE card shows '—' rather than a wrong number.
  // GH-02 — the full extended rows (cast until the shared type
  // gains the new fields) + the paid-in-full rows from the same
  // response.
  const receivableRows = (serverOverdue?.rows || []) as unknown as ReceivableRow[]
  const paidInFullRows = ((serverOverdue || {}) as unknown as { paidInFullRows?: ReceivableRow[] }).paidInFullRows || []
  const overdueRows = receivableRows.map((row) => ({
    booking: row.booking,
    outstanding: row.outstandingBalance,
    depositDue: row.depositDue,
    dueAt: row.dueAt ? new Date(row.dueAt) : undefined,
    overdue: row.overdue,
  }))
  // The default view (overdue + due today/tomorrow) is the union of
  // two server filters, narrowed client-side from the 'all' fetch.
  const visibleReceivableRows = receivablesFilter === 'overdue-due-soon'
    ? receivableRows.filter((row) => row.overdue || (row.daysToPaymentDue !== null && row.daysToPaymentDue >= 0 && row.daysToPaymentDue <= 1))
    : receivablesFilter === 'paid-in-full' ? paidInFullRows : receivableRows
  // R2-B03 - resolve the chip label from the loaded rows first (they
  // already carry the populated driver); fall back to the raw id
  // (shortened) when no row matches - a client with no outstanding
  // rows still gets a chip, and the table correctly shows empty.
  const clientNameFor = (id: string) => {
    const row = receivableRows.find((r) => {
      const driver = r.booking?.driver as unknown
      return typeof driver === 'string' ? driver === id : (driver as { _id?: unknown })?._id?.toString() === id
    })
    const name = (row?.booking?.driver as unknown as { fullName?: string } | undefined)?.fullName
    return name || `...${id.slice(-6)}`
  }
  const clearClientFilter = () => {
    updateParams({ clientId: null }, true)
  }

  // The OVERDUE card sums only the rows whose due date has passed;
  // the table itself lists every outstanding receivable.
  const overdueTotal = serverOverdue ? serverOverdue.overdueTotal : null

  // F6 / W3 X-1 — the TOTAL card is the server's net posted total
  // (collections summary): the paged list cannot sum it client-side.
  const postedNetTotal = collections?.postedNetTotal ?? null
  const depositsHeldTotal = collections?.depositsHeldTotal ?? null

  // A booking can take a payment when it still owes rent (it appears
  // in the server receivables table) or still owes a deposit (its
  // snapshot carries a deposit — the dialog's on-demand totals show
  // the true remaining and block the save when it is 0). When the
  // receivables endpoint failed, every live booking is offered and the
  // dialog caps decide. Paid/PaidInFull bookings are never offered.
  const overdueBookingIds = new Set(overdueRows.map((row) => row.booking._id))
  const isEligibleBooking = (booking: bookcarsTypes.Booking) => Boolean(booking._id
    && booking.price !== undefined
    && ![bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled,
      bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull].includes(booking.status)
    && (overdueBookingIds.has(booking._id)
      || Number(booking.financialSnapshot?.depositAmount || 0) > 0
      || !serverOverdue))
  const eligibleBookings = bookings.filter(isEligibleBooking)

  // R23: debounced typed search from the dialog picker. Searched
  // rows merge into the known book (so selectedBooking/caps resolve
  // for a contract outside the first page) and the same eligibility
  // rule filters what is offered - except the already-chosen /
  // exact-id-looked-up booking, which stays visible in edit/refund.
  const searchPickerBookings = async (query: string) => {
    const result = await BookingService.searchBookingPicker(
      pickerSuppliers, Object.values(bookcarsTypes.BookingStatus), query,
    )
    setBookings((prev) => mergePickerRows(prev, result.rows))
    if (!query) {
      setPickerTotal(result.total)
    }
    if (result.fallback) {
      setPickerPartial(true)
    }
    return {
      ...result,
      rows: result.rows.filter((booking) => isEligibleBooking(booking)
        || booking._id === form.booking || booking._id === query),
    }
  }

  const filtered = useMemo(() => {
    const query = keyword.trim().toLocaleLowerCase()
    if (!query) {
      return payments
    }
    return payments.filter((payment) => {
      const booking = getBooking(payment)
      const contract = booking?.reference || booking?._id || (typeof payment.booking === 'string' ? payment.booking : '')
      return `${contract} ${customerName(booking)} ${carName(booking)} ${payment.reference || ''} ${payment.note || ''}`.toLocaleLowerCase().includes(query)
    })
  }, [payments, keyword])

  const selectedBooking = bookings.find((booking) => booking._id === form.booking)
  // Caps for the dialog, from the purpose-remaining endpoint (null
  // until the fetch answers — the server re-enforces both caps on
  // save). A credit is capped by what remains; a debit by what was
  // recorded.
  const remainingRent = selectedRentRemaining?.remaining ?? null
  const remainingDeposit = selectedDepositRemaining?.remaining ?? null
  const recordedRent = selectedRentRemaining?.recorded ?? null
  const recordedDeposit = selectedDepositRemaining?.recorded ?? null
  const remainingCharge = selectedChargeRemaining?.remaining ?? null
  const recordedCharge = selectedChargeRemaining?.recorded ?? null
  const remaining = form.purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
    ? remainingCharge
    : form.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? remainingDeposit : remainingRent
  const recorded = form.purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
    ? recordedCharge
    : form.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? recordedDeposit : recordedRent
  const cap = form.direction === bookcarsTypes.RentalPaymentDirection.Debit ? recorded : remaining

  // F6 / W3 P-8 — in edit mode the edited booking is offered even when
  // it is no longer eligible for a new payment.
  const dialogBookings = (editingPayment || refundBooking) && selectedBooking
    ? [selectedBooking, ...eligibleBookings.filter((booking) => booking._id !== selectedBooking._id)]
    : eligibleBookings

  const openNew = (bookingId?: string) => {
    setEditingPayment(null)
    createKey.current = globalThis.crypto.randomUUID()
    setForm({ ...emptyForm(), booking: bookingId || eligibleBookings[0]?._id || '' })
    setFormError(false)
    setDialogOpen(true)
  }

  // R2-B12 - resolve a pending refund: open the payment dialog
  // prefilled as a debit for the refund amount, on the cancelled
  // booking. The booking is offered even though it is Cancelled
  // (dialogBookings rule above, same as edit mode). R18: the queue
  // recomputes the row from manual debits posted since cancellation,
  // so recording the refund shrinks/clears the row; Mark refund done
  // (Owner/Manager) stamps the record for cash already handed back.
  // R18 — wire the pending-refund row to markManualRefundDone with the
  // remaining row amount (backend accepts full or remaining figure).
  const handleMarkRefundDone = async (refund: RentalPaymentService.PendingRefundRow) => {
    const bookingId = refund.booking._id
    if (!bookingId) return
    if (!globalThis.confirm(strings.MARK_REFUND_DONE_CONFIRM.replace('{amount}', formatAmount(refund.amount)))) return
    setMarkingRefundId(bookingId)
    try {
      await BookingService.markManualRefundDone(bookingId, refund.amount)
      await refreshPendingRefunds()
      await refreshCollections()
      setNotice(strings.REFUND_DONE)
    } catch (error) {
      helper.error(error, helper.getErrorMessage(error, strings.SAVE_ERROR))
    } finally {
      setMarkingRefundId(null)
    }
  }

  const openRefund = (refund: RentalPaymentService.PendingRefundRow) => {
    setEditingPayment(null)
    setRefundBooking(refund.booking)
    createKey.current = globalThis.crypto.randomUUID()
    const rentRefundable = Math.max(0, refund.rentPaid - refund.refundedRent)
    const depositRefundable = Math.max(0, refund.depositPaid - refund.refundedDeposit)
    // The dialog records one purpose per entry: prefer the leg that
    // covers the amount; a split refund needs two entries (see pack 5e).
    const purpose = rentRefundable >= refund.amount
      ? bookcarsTypes.RentalPaymentPurpose.Rent
      : bookcarsTypes.RentalPaymentPurpose.Deposit
    setForm({
      ...emptyForm(),
      booking: refund.booking._id || '',
      amount: String(refund.amount),
      method: refund.method ?? bookcarsTypes.RentalPaymentMethod.Cash,
      purpose,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      reason: refund.reason || '',
    })
    setFormError(false)
    setDialogOpen(true)
  }

  // F6 / W3 P-8 — edit a stuck Pending entry, prefilled in the same
  // dialog. The direction is fixed (a credit never becomes a debit by
  // editing); the booking is offered even when it is no longer
  // eligible for a new payment.
  const openEdit = (payment: bookcarsTypes.RentalPayment) => {
    const bookingId = typeof payment.booking === 'string' ? payment.booking : payment.booking?._id || ''
    setEditingPayment(payment)
    setForm({
      booking: bookingId,
      date: new Date(payment.date).toISOString().slice(0, 10),
      amount: String(payment.amount),
      method: payment.method,
      purpose: payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: payment.direction || bookcarsTypes.RentalPaymentDirection.Credit,
      reason: '',
      reference: payment.reference || '',
      note: payment.note || '',
    })
    setFormError(false)
    setDialogOpen(true)
  }

  const handleSave = async () => {
    const amount = Number(form.amount)
    // F6 / W3 P-8 — a debit needs a recorded reason (>= 3 chars); the
    // cap is the recorded total for a debit, the remaining balance for
    // a credit. The server re-enforces both on save.
    // Final-verify 23 Dec: cap === null means the purpose-remaining
    // fetch has not answered (or failed) - saving then bypassed the
    // client cap check entirely and only the server refused. Wait
    // for the cap instead of offering a dead save.
    if (!form.booking || !form.date || !Number.isFinite(amount) || amount <= 0
      || cap === null
      || amount > cap + 0.005
      || (form.direction === bookcarsTypes.RentalPaymentDirection.Debit && form.reason.trim().length < 3)) {
      setFormError(true)
      return
    }
    setSaving(true)
    setFormError(false)
    try {
      if (editingPayment?._id) {
        const payment = await RentalPaymentService.update(editingPayment._id, {
          date: new Date(`${form.date}T12:00:00`),
          amount,
          method: form.method,
          purpose: form.purpose,
          reference: form.reference.trim(),
          note: form.note.trim(),
        })
        setPayments((rows) => rows.map((row) => (row._id === payment._id ? payment : row)))
        await refreshReceivables()
        await refreshPendingRefunds()
        await refreshCollections()
        setRefundBooking(null)
        setDialogOpen(false)
        setEditingPayment(null)
        setNotice(feedbackStrings.PAYMENT_RECORDED.replace('{amount}', formatAmount(amount)).replace('{reference}', bookingLabel(selectedBooking)))
        return
      }
      const payment = await RentalPaymentService.create({
        booking: form.booking,
        date: new Date(`${form.date}T12:00:00`),
        amount,
        method: form.method,
        purpose: form.purpose,
        direction: form.direction,
        reason: form.reason.trim() || undefined,
        idempotencyKey: createKey.current || (createKey.current = globalThis.crypto.randomUUID()),
        reference: form.reference.trim(),
        note: form.note.trim(),
      })
      setPayments((rows) => [payment, ...rows])
      setPaymentsTotal((total) => total + 1)
      await refreshReceivables()
      await refreshPendingRefunds()
      await refreshCollections()
      setRefundBooking(null)
      setDialogOpen(false)
      createKey.current = ''
      setNotice(feedbackStrings.PAYMENT_RECORDED.replace('{amount}', formatAmount(amount)).replace('{reference}', bookingLabel(selectedBooking)))
      if (payment.statusRefresh?.conflict) {
        setRefreshConflict({ bookingId: form.booking, reason: payment.statusRefresh.conflictReason || '' })
      } else {
        setRefreshConflict(null)
      }
    } catch (error) {
      // R10-A02 (b) - the payment posted but its confirmation conflicts
      // (409 with the conflict in the body): the payment stays on the
      // list for reversal and the blocking banner shows, instead of a
      // bare save error with the dialog left open.
      const conflictBody = (error as { response?: { data?: { statusRefresh?: { conflict?: boolean, conflictReason?: string } } } })?.response?.data
      if (conflictBody?.statusRefresh?.conflict) {
        const conflictPayment = conflictBody as unknown as bookcarsTypes.RentalPayment
        setPayments((rows) => [conflictPayment, ...rows])
        setPaymentsTotal((total) => total + 1)
        await refreshReceivables()
        await refreshPendingRefunds()
        await refreshCollections()
        setRefundBooking(null)
        setDialogOpen(false)
        createKey.current = ''
        setNotice('')
        setRefreshConflict({ bookingId: form.booking, reason: conflictBody.statusRefresh.conflictReason || '' })
        setFormError(false)
      } else {
        helper.error(error, helper.getErrorMessage(error, strings.SAVE_ERROR))
        setFormError(true)
      }
    } finally {
      setSaving(false)
    }
  }

  // Audit-fix 2026-11-24 (F-02) — retry a blocked payment confirmation
  // once the blocking condition is cleared. The endpoint re-runs the
  // refresh and returns its outcome; a confirmed booking clears the
  // warning, a still-blocked one refreshes the reason.
  // GH-32 — the F-02 retry, callable with an explicit conflict (the
  // banner passes the stored one, a paid-unconfirmed row passes its own).
  const runRetryConfirmation = async (conflict: { bookingId?: string, reason: string }) => {
    if (refreshing || !conflict.bookingId) {
      return
    }
    setRefreshing(true)
    try {
      const result = await RentalPaymentService.refreshPaymentStatus(conflict.bookingId)
      if (result.conflict) {
        setRefreshConflict({ bookingId: conflict.bookingId, reason: result.conflictReason || conflict.reason })
      } else {
        setRefreshConflict(null)
        setNotice(strings.REFRESH_CONFIRMED)
        await refreshReceivables()
      }
    } catch (error) {
      helper.error(error)
    } finally {
      setRefreshing(false)
    }
  }

  const handleRetryConfirmation = async () => {
    if (!refreshConflict) {
      return
    }
    await runRetryConfirmation(refreshConflict)
  }

  // F6 / W3 P-8 — delete a stuck Pending entry (never-posted money).
  const handleDelete = async (payment: bookcarsTypes.RentalPayment) => {
    if (!payment._id || !globalThis.window.confirm(strings.DELETE_CONFIRM)) {
      return
    }
    try {
      await RentalPaymentService.remove(payment._id)
      setPayments((rows) => rows.filter((row) => row._id !== payment._id))
      setPaymentsTotal((total) => Math.max(0, total - 1))
      await refreshReceivables()
      await refreshPendingRefunds()
      await refreshCollections()
      setNotice(strings.DELETED)
    } catch (error) {
      helper.error(error, helper.getErrorMessage(error, strings.SAVE_ERROR))
    }
  }

  // F6 / W3 X-1 — the pager fetches the requested page from the
  // server. Wave D: the page is the ?page= param, so pager clicks
  // and back/forward both drive the same fetch effect.
  const goToPage = (nextPage: number) => {
    if (nextPage < 1 || nextPage === page) {
      return
    }
    updateParams({ page: nextPage > 1 ? String(nextPage) : null })
  }

  useEffect(() => {
    if (loadedPageRef.current === 0
      || (loadedPageRef.current === page && loadedTrashedRef.current === trashedFilter)) {
      return
    }
    let cancelled = false
    setLoading(true)
    RentalPaymentService.list({ page, size: PAGE_SIZE, trashed: trashedFilter })
      .then((res) => {
        if (cancelled) {
          return
        }
        setPayments(res.rows)
        setPaymentsTotal(res.total)
        loadedPageRef.current = page
        loadedTrashedRef.current = trashedFilter
      })
      .catch((error) => {
        if (!cancelled) {
          helper.error(error)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [page, trashedFilter])

  const handleReverse = async (payment: bookcarsTypes.RentalPayment) => {
    if (!payment._id || !globalThis.window.confirm(strings.REVERSE_CONFIRM)) {
      return
    }
    if (reversalInFlight.current.has(payment._id)) {
      return
    }
    reversalInFlight.current.add(payment._id)
    setReversingId(payment._id)
    setNotice('')
    try {
      const idempotencyKey = reversalKeys.current[payment._id]
        || (reversalKeys.current[payment._id] = globalThis.crypto.randomUUID())
      const reversal = await RentalPaymentService.reverse(payment._id, idempotencyKey, strings.REVERSE)
      setPayments((rows) => [reversal, ...rows.map((row) => (
        row._id === payment._id ? { ...row, status: bookcarsTypes.RentalPaymentStatus.Reversed } : row
      ))])
      await refreshReceivables()
      await refreshPendingRefunds()
      await refreshCollections()
      setNotice(strings.REVERSED)
    } catch (error) {
      helper.error(error, helper.getErrorMessage(error, strings.SAVE_ERROR))
    } finally {
      reversalInFlight.current.delete(payment._id)
      setReversingId('')
    }
  }

  const handleExportCsv = async () => {
    try {
      const blob = await RentalPaymentService.exportCsv(trashedFilter)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'gestion-auto-payments.csv'
      a.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      helper.error(error)
    }
  }

  // GH-02 — receivables action column. Take payment reuses the
  // existing dialog (openNew); Confirm / Mark no-show call the
  // booking endpoints and refresh the table; Cancel opens the booking
  // page, where the staff-cancel flow (reason + explicit refund
  // decision) lives.
  const handleConfirmReservation = async (bookingId?: string) => {
    if (!bookingId || confirmingId) {
      return
    }
    setConfirmingId(bookingId)
    try {
      await BookingService.confirmReservation(bookingId)
      setNotice(strings.CONFIRMED_OK)
      await refreshReceivables()
    } catch (error) {
      helper.error(error)
    } finally {
      setConfirmingId('')
    }
  }

  const handleLogCall = async (bookingId?: string) => {
    if (!bookingId) return
    const outcome = (globalThis.prompt(strings.LOG_CALL_PROMPT) || '').trim()
    if (!outcome) return
    try {
      await BookingService.contactLogBooking(bookingId, 'call', outcome, 'confirm-queue')
      setNotice(strings.LOG_CALL_DONE)
    } catch (error) {
      helper.error(error)
    }
  }

  // Car-Pro R2 — WhatsApp chase on the receivables row: prefilled
  // balance + due date in the CLIENT's stored language (R32 gap-hunt
  // #6; operator language only when the client has none), opened in
  // the operator's own WhatsApp. The click logs a CONTACT
  // (context receivables-chase) — never a payment, never money moved.
  const chaseUrlFor = (row: ReceivableRow): string | null => {
    const driver = row.booking?.driver
    const phone = driver && typeof driver !== 'string' ? driver.phone : undefined
    const clientLanguage = driver && typeof driver !== 'string' ? driver.language : undefined
    const due = row.paymentDueAt || row.dueAt || row.booking.to
    const message = formatTemplate(clientTemplate(strings, 'WA_CHASE_MSG', clientLanguage), {
      client: customerName(row.booking),
      reference: bookingLabel(row.booking),
      amount: formatAmountForLanguage(row.outstandingBalance + row.depositDue, row.currency || env.CURRENCY, clientLanguage),
      currency: row.currency || env.CURRENCY,
      due: due ? formatDateForLanguage(new Date(due), clientLanguage) : '—',
    })
    return buildWhatsAppUrl(phone, message)
  }

  const handleWhatsAppChase = async (row: ReceivableRow) => {
    const url = chaseUrlFor(row)
    const bookingId = row.booking._id
    if (!url || chasingId || !bookingId) {
      return
    }
    globalThis.open(url, '_blank', 'noopener')
    setChasingId(bookingId)
    try {
      await BookingService.contactLogBooking(bookingId, 'whatsapp', 'whatsapp-chase', 'receivables-chase')
      setNotice(strings.WA_CHASE_LOGGED)
      await refreshReceivables()
    } catch (error) {
      helper.error(error)
    } finally {
      setChasingId('')
    }
  }

  const cautionChipLabel = (chip: bookcarsTypes.CautionStatusChip) => (
    chip === 'active' ? strings.CAUTION_ACTIVE
      : chip === 'late' ? strings.CAUTION_LATE
        : chip === 'reserved' ? strings.CAUTION_RESERVED
          : chip === 'waiting' ? strings.CAUTION_WAITING
            : chip === 'completed' ? strings.CAUTION_COMPLETED
              : strings.CAUTION_CANCELLED
  )

  const openContractCosts = async (booking: bookcarsTypes.Booking) => {
    if (!booking._id) {
      return
    }
    setCostsFor({ booking, costs: null })
    try {
      const costs = await RentalPaymentService.contractCosts(booking._id)
      setCostsFor((current) => (current && current.booking._id === booking._id ? { booking, costs } : current))
    } catch (error) {
      helper.error(error)
      setCostsFor(null)
    }
  }

  const ageLabel = (row: ReceivableRow) => {
    if (row.overdue) {
      return strings.OVERDUE_BY.replace('{days}', String(row.daysOverdue))
    }
    if (row.daysToPaymentDue === 0) {
      return strings.DUE_TODAY
    }
    if (row.daysToPaymentDue !== null && row.daysToPaymentDue > 0) {
      return strings.DUE_IN.replace('{days}', String(row.daysToPaymentDue))
    }
    return '—'
  }

  const methodLabel = (method: bookcarsTypes.RentalPaymentMethod) => {
    switch (method) {
      case bookcarsTypes.RentalPaymentMethod.BankTransfer: return strings.BANK
      case bookcarsTypes.RentalPaymentMethod.Card: return strings.CARD
      case bookcarsTypes.RentalPaymentMethod.Cheque: return strings.CHEQUE
      case bookcarsTypes.RentalPaymentMethod.Other: return strings.OTHER
      default: return strings.CASH
    }
  }

  // R6-27 — Charge rows label as Charge (the dialog's purpose
  // select already did; the table column still said Rent).
  const purposeLabel = (purpose: bookcarsTypes.RentalPaymentPurpose) => purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? strings.DEPOSIT : purpose === bookcarsTypes.RentalPaymentPurpose.Charge ? strings.CHARGE : purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash ? strings.CHARGE_CASH : strings.RENT
  const statusLabel = (status?: bookcarsTypes.RentalPaymentStatus) => status === bookcarsTypes.RentalPaymentStatus.Reversed ? strings.REVERSED : status === bookcarsTypes.RentalPaymentStatus.Pending ? strings.PENDING : status === bookcarsTypes.RentalPaymentStatus.Rejected ? strings.REJECTED : status === bookcarsTypes.RentalPaymentStatus.RefundOwed ? strings.REFUND_OWED : strings.POSTED
  const setField = (key: keyof PaymentForm) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm((current) => {
      const next = { ...current, [key]: event.target.value }
      // Help+simplify: deposit is cash/wire only — never offer or
      // keep card/other for a deposit purpose.
      if (next.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
        && next.method !== bookcarsTypes.RentalPaymentMethod.Cash
        && next.method !== bookcarsTypes.RentalPaymentMethod.BankTransfer) {
        next.method = bookcarsTypes.RentalPaymentMethod.Cash
      }
      return next
    })
  }

  return (
    <Layout strict onLoad={onLoad}>
      {paymentsDenied ? <AccessDenied /> : (
      <div className="agency-payments">
        <div className="agency-payments__heading">
          <div>
            <Typography component="h1" className="agency-payments__title">{strings.TITLE}<HelpIcon text={`${strings.HELP_PAYMENTS} ${helpStrings.HELP_PAYMENTS_CARDS}`} /></Typography>
            <Typography className="agency-payments__subtitle">{strings.SUBTITLE}</Typography>
          </div>
          {canRecordPayments && <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => openNew()} disabled={!pickerTotal && !bookings.length}>{strings.ADD}</Button>}
        </div>
        {loadError && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void reload(UserService.getCurrentUser() || undefined)}>{feedbackStrings.RETRY}</Button>}>{strings.LOAD_ERROR}</Alert>}
        {pickerPartial && <Alert severity="warning">{dashboardStrings.PARTIAL_DATA}</Alert>}
        {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
        {refreshConflict && (
          <Alert
            severity="warning"
            action={<Button size="small" disabled={refreshing} onClick={() => void handleRetryConfirmation()}>{strings.RETRY_CONFIRMATION}</Button>}
          >
            {strings.REFRESH_CONFLICT.replace('{reason}', helper.localizeConflictReason(refreshConflict.reason))}
          </Alert>
        )}
        <div className="agency-payments__summary">
          <Card><CardContent><span className="agency-payments__summary-icon"><PaymentsRoundedIcon /></span><small>{strings.TOTAL}</small><strong>{loading ? (<span className="agency-payments__loading"><CircularProgress size={16} /> {commonStrings.LOADING}</span>) : postedNetTotal === null ? '—' : formatAmount(postedNetTotal)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-payments__summary-icon"><PaymentsRoundedIcon /></span><small>{strings.DEPOSITS_HELD_TOTAL}</small><strong>{loading ? (<span className="agency-payments__loading"><CircularProgress size={16} /> {commonStrings.LOADING}</span>) : depositsHeldTotal === null ? '—' : formatAmount(depositsHeldTotal)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-payments__summary-icon"><ReceiptLongRoundedIcon /></span><small>{strings.ENTRIES}</small><strong>{loading ? (<span className="agency-payments__loading"><CircularProgress size={16} /> {commonStrings.LOADING}</span>) : paymentsTotal}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-payments__summary-icon agency-payments__summary-icon--warning"><WarningAmberRoundedIcon /></span><small>{strings.OVERDUE}</small><strong>{loading ? (<span className="agency-payments__loading"><CircularProgress size={16} /> {commonStrings.LOADING}</span>) : overdueTotal === null ? '—' : formatAmount(overdueTotal)}</strong></CardContent></Card>
          <Card><CardContent><span className="agency-payments__summary-icon"><PaymentsRoundedIcon /></span><small>{strings.COLLECTIONS}</small><strong>{loading ? (<span className="agency-payments__loading"><CircularProgress size={16} /> {commonStrings.LOADING}</span>) : !collections ? '—' : <bdi dir="ltr">{`${formatAmount(collections.collectedTrue ?? collections.collected)} / ${formatAmount(collections.contractAmount)}`}</bdi>}</strong>{collections && <small>{strings.COLLECTION_RATE}: {typeof (collections.collectionRateTruePct ?? collections.collectionRatePct) !== 'number' || !Number.isFinite(collections.collectionRateTruePct ?? collections.collectionRatePct) ? '—' : `${(collections.collectionRateTruePct ?? collections.collectionRatePct ?? 0).toFixed(0)}%`} · {strings.COLLECTION_FORMULA}{collections.trashedCollected ? ` · ${strings.TRASHED_EXCLUDED.replace('{amount}', formatAmount(collections.trashedCollected))}` : ''}{collections.foreignTotals?.length ? ` · ${strings.FOREIGN_TOTALS.replace('{list}', collections.foreignTotals.map((f) => `${f.currency} \u2066${f.collectedTrue}/${f.contractAmount}\u2069`).join(' · '))}` : ''}</small>}</CardContent></Card>
        </div>
        <div className="agency-payments__tabs" role="tablist">
          {([
            ['receivables', strings.TAB_RECEIVABLES],
            ['payments', strings.TAB_PAYMENTS],
            ['cautions', strings.TAB_CAUTIONS],
            ['cheques', strings.TAB_CHEQUES],
            ['refunds', `${strings.TAB_REFUNDS}${pendingRefunds && pendingRefunds.count > 0 ? ` (${pendingRefunds.count})` : ''}`],
          ] as const).map(([value, label]) => (
            <Chip
              key={value}
              role="tab"
              aria-selected={activeTab === value}
              label={label}
              color={activeTab === value ? 'primary' : 'default'}
              variant={activeTab === value ? 'filled' : 'outlined'}
              onClick={() => setActiveTab(value)}
              sx={{ minHeight: 40 }}
            />
          ))}
        </div>
        {activeTab === 'receivables' && (
        <section className="agency-payments__panel agency-payments__receivables">
          <div className="agency-payments__panel-title">{strings.RECEIVABLES}<HelpIcon text={`${strings.HELP_RECEIVABLES} ${helpStrings.HELP_RECEIVABLE_ROW} ${helpStrings.HELP_DUE_DATES}`} /></div>
          {clientIdFilter && (
            <div className="agency-payments__client-filter" title={strings.CLEAR_CLIENT_FILTER}>
              <Chip
                label={strings.CLIENT_FILTER.replace('{name}', clientNameFor(clientIdFilter))}
                onDelete={clearClientFilter}
              />
            </div>
          )}
          <div className="agency-payments__toolbar">
            <TextField select size="small" label={strings.FILTER_LABEL} value={receivablesFilter} onChange={(event) => setReceivablesFilter(event.target.value as typeof receivablesFilter)}>
              <MenuItem value="overdue-due-soon">{strings.FILTER_OVERDUE_DUE_SOON}</MenuItem>
              <MenuItem value="all">{strings.FILTER_ALL}</MenuItem>
              <MenuItem value="overdue">{strings.FILTER_OVERDUE}</MenuItem>
              <MenuItem value="due-soon">{strings.FILTER_DUE_SOON}</MenuItem>
              <MenuItem value="confirmed-unpaid">{strings.FILTER_CONFIRMED_UNPAID}</MenuItem>
              <MenuItem value="paid-unconfirmed">{strings.FILTER_PAID_UNCONFIRMED}</MenuItem>
              <MenuItem value="holds-expiring">{strings.FILTER_HOLDS_EXPIRING}</MenuItem>
              <MenuItem value="paid-in-full">{strings.FILTER_PAID_IN_FULL}</MenuItem>
              <MenuItem value="age-current">{strings.FILTER_AGE_CURRENT}</MenuItem>
              <MenuItem value="age-1-7">{strings.FILTER_AGE_1_7}</MenuItem>
              <MenuItem value="age-8-30">{strings.FILTER_AGE_8_30}</MenuItem>
              <MenuItem value="age-30-plus">{strings.FILTER_AGE_30_PLUS}</MenuItem>
            </TextField>
          </div>
          {loading ? <div className="agency-payments__empty"><CircularProgress size={20} /> {commonStrings.LOADING}</div> : visibleReceivableRows.length === 0 ? (
            <div className="agency-payments__empty"><WarningAmberRoundedIcon /><p>{strings.NO_OVERDUE}</p></div>
          ) : visibleReceivableRows.map((row) => (
            <MoneyCard
              key={row.booking._id}
              title={bookingLabel(row.booking)}
              statusLabel={row.paidInFull ? strings.PAID : ageLabel(row)}
              status={row.paidInFull ? 'paid' : 'unpaid'}
              date={`${strings.DUE}: ${formatDate(new Date(row.paymentDueAt || row.dueAt || row.booking.to))}${row.holdReason ? ` · ${holdReasonLabel(row.holdReason)}` : ''}`}
              pairs={[
                { label: strings.PAID, value: `${formatAmount(row.paidRent)}${row.overpaidAmount ? ` · ${strings.OVERPAID}: ${formatAmount(row.overpaidAmount)}` : ''}` },
                { label: strings.DEPOSIT_DUE, value: formatAmount(row.depositDue) },
                { label: strings.DEPOSIT_HELD, value: formatAmount(row.depositHeld) },
                { label: strings.LAST_REMINDED, value: row.lastRemindedAt ? formatDate(new Date(row.lastRemindedAt)) : '—' },
              ]}
              linked={<><bdi>{customerName(row.booking)}</bdi>{' · '}<bdi dir="ltr">{carName(row.booking)}</bdi></>}
              money={formatAmount(row.outstandingBalance)}
              moneyLabel={strings.OUTSTANDING}
              primaryLabel={row.actions.canTakePayment && canRecordPayments ? strings.TAKE_PAYMENT : undefined}
              onPrimary={row.actions.canTakePayment && canRecordPayments ? () => openNew(row.booking._id) : undefined}
              actions={<>
                {(row.outstandingBalance > 0 || row.depositDue > 0) && (
                  <IconButton
                    size="small"
                    aria-label={strings.WA_CHASE}
                    title={chaseUrlFor(row) ? strings.WA_CHASE : strings.WA_CHASE_NO_PHONE}
                    disabled={!chaseUrlFor(row) || chasingId === row.booking._id}
                    onClick={() => void handleWhatsAppChase(row)}
                    sx={{ width: 44, height: 44 }}
                  >
                    <WhatsAppIcon />
                  </IconButton>
                )}
                {hasSecondaryActions(row) && (
                  <IconButton size="small" aria-label={strings.MORE_ACTIONS} onClick={(e) => { setActionsMenuAnchor(e.currentTarget); setActionsMenuRow(row) }} sx={{ width: 44, height: 44 }}>
                    <MoreVertIcon />
                  </IconButton>
                )}
              </>}
            />
          ))}
        </section>
        )}
        {activeTab === 'cautions' && (
        <section className="agency-payments__panel agency-payments__receivables">
          <div className="agency-payments__panel-title">{strings.CAUTIONS_TITLE}<HelpIcon text={strings.CAUTIONS_HELP} /></div>
          <div className="agency-payments__toolbar">
            <TextField size="small" fullWidth placeholder={strings.SEARCH} value={cautionKeyword} onChange={(event) => setCautionKeyword(event.target.value)} />
          </div>
          {!cautionsData || cautionsData.rows.length === 0 ? (
            <div className="agency-payments__empty"><WarningAmberRoundedIcon /><p>{strings.NO_CAUTIONS}</p></div>
          ) : cautionsData.rows
            .filter((row) => !cautionKeyword.trim() || `${bookingLabel(row.booking)} ${customerName(row.booking)} ${carName(row.booking)}`.toLowerCase().includes(cautionKeyword.trim().toLowerCase()))
            .map((row) => (
            <MoneyCard
              key={row.booking._id}
              title={bookingLabel(row.booking)}
              statusLabel={cautionChipLabel(row.statusChip)}
              status={row.depositDue > 0 ? 'unpaid' : 'paid'}
              pairs={[
                { label: strings.DEPOSIT_AMOUNT, value: formatAmount(row.depositAmount) },
                { label: strings.DEPOSIT_DUE, value: formatAmount(row.depositDue) },
                { label: strings.DEPOSIT_RETURNED, value: formatAmount(row.depositReturned) },
                { label: strings.DEPOSIT_KEPT, value: formatAmount(row.depositKept) },
              ]}
              linked={<><bdi>{customerName(row.booking)}</bdi>{' · '}<bdi dir="ltr">{carName(row.booking)}</bdi></>}
              money={formatAmount(row.depositStillHeld)}
              moneyLabel={strings.DEPOSIT_STILL_HELD}
              primaryLabel={row.depositDue > 0 && canRecordPayments ? strings.TAKE_PAYMENT : strings.CONTRACT_COSTS}
              onPrimary={row.depositDue > 0 && canRecordPayments ? () => openNew(row.booking._id) : () => void openContractCosts(row.booking)}
              secondary={row.depositDue > 0 && canRecordPayments
                ? <Button size="small" variant="text" onClick={() => void openContractCosts(row.booking)}>{strings.CONTRACT_COSTS}</Button>
                : undefined}
            />
          ))}
          {cautionsData && cautionsData.rows.length > 0 && (
            <MoneyCard
              title={strings.CAUTIONS_TOTAL}
              pairs={[
                { label: strings.DEPOSIT_DUE, value: formatAmount(cautionsData.totals.depositDue) },
                { label: strings.DEPOSIT_RETURNED, value: formatAmount(cautionsData.totals.depositReturned) },
                { label: strings.DEPOSIT_KEPT, value: formatAmount(cautionsData.totals.depositKept) },
              ]}
              money={formatAmount(cautionsData.totals.depositStillHeld)}
              moneyLabel={strings.DEPOSIT_STILL_HELD}
            />
          )}
        </section>
        )}
        {activeTab === 'cheques' && (
        <section className="agency-payments__panel agency-payments__receivables">
          <div className="agency-payments__panel-title">{strings.CHEQUES_TITLE}<HelpIcon text={strings.CHEQUES_HELP} /></div>
          <div className="agency-payments__toolbar">
            <TextField size="small" fullWidth placeholder={strings.SEARCH} value={chequeKeyword} onChange={(event) => setChequeKeyword(event.target.value)} />
          </div>
          {chequeRows.length === 0 ? (
            <div className="agency-payments__empty"><PaymentsRoundedIcon /><p>{strings.NO_CHEQUES}</p></div>
          ) : chequeRows
            .filter((payment) => {
              const booking = getBooking(payment)
              return !chequeKeyword.trim() || `${bookingLabel(booking)} ${customerName(booking)} ${carName(booking)} ${payment.reference || ''}`.toLowerCase().includes(chequeKeyword.trim().toLowerCase())
            })
            .map((payment) => {
              const booking = getBooking(payment)
              const pending = payment.status === bookcarsTypes.RentalPaymentStatus.Pending && canRecordPayments
              return (
                <MoneyCard
                  key={payment._id}
                  title={bookingLabel(booking)}
                  statusLabel={statusLabel(payment.status)}
                  status={payment.status === bookcarsTypes.RentalPaymentStatus.Posted ? 'paid' : 'unpaid'}
                  date={formatDate(payment.date)}
                  pairs={[
                    { label: strings.PURPOSE, value: purposeLabel(payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) },
                    { label: strings.REFERENCE, value: payment.reference || payment.note || '—' },
                  ]}
                  linked={<><bdi>{customerName(booking)}</bdi>{' · '}<bdi dir="ltr">{carName(booking)}</bdi></>}
                  money={formatAmount(payment.amount)}
                  moneyLabel={strings.CHEQUE}
                  primaryLabel={pending ? strings.EDIT : undefined}
                  onPrimary={pending ? () => openEdit(payment) : undefined}
                  actions={pending ? (
                    <IconButton size="small" color="error" aria-label={strings.DELETE} onClick={() => handleDelete(payment)} sx={{ width: 44, height: 44 }}>
                      <DeleteOutlineRoundedIcon />
                    </IconButton>
                  ) : undefined}
                />
              )
            })}
        </section>
        )}
        {activeTab === 'refunds' && (
        <section className="agency-payments__panel agency-payments__receivables">
          <div className="agency-payments__panel-title">{strings.REFUNDS_TITLE}</div>
          {loading ? <div className="agency-payments__empty"><CircularProgress size={20} /> {commonStrings.LOADING}</div> : !pendingRefunds || pendingRefunds.rows.length === 0 ? (
            <div className="agency-payments__empty"><WarningAmberRoundedIcon /><p>{strings.NO_REFUNDS}</p></div>
          ) : pendingRefunds.rows.map((refund) => (
            <MoneyCard
              key={refund.booking._id}
              title={<Button size="small" variant="text" onClick={() => navigate(`/update-booking?b=${refund.booking._id}`)}>{bookingLabel(refund.booking)}</Button>}
              statusLabel={strings.REFUND_OWED}
              status="unpaid"
              date={refund.since ? `${strings.REFUND_SINCE}: ${formatDate(new Date(refund.since))}` : undefined}
              pairs={[
                { label: strings.REFUND_METHOD, value: `${refund.method ? methodLabel(refund.method) : '—'}${refund.wireRefundPending ? ` · ${strings.WIRE_PENDING}` : ''}` },
                { label: strings.REFUND_REASON, value: refund.reason || '—' },
              ]}
              linked={<><bdi>{customerName(refund.booking)}</bdi>{' · '}<bdi dir="ltr">{carName(refund.booking)}</bdi></>}
              money={formatAmount(refund.amount)}
              moneyLabel={strings.AMOUNT}
              primaryLabel={canDecideRefunds ? strings.MARK_REFUND_DONE : strings.RECORD_REFUND}
              primaryDisabled={canDecideRefunds && markingRefundId === refund.booking._id}
              onPrimary={canDecideRefunds ? () => void handleMarkRefundDone(refund) : () => openRefund(refund)}
              secondary={canDecideRefunds
                ? <Button size="small" variant="text" onClick={() => openRefund(refund)}>{strings.RECORD_REFUND}</Button>
                : undefined}
            />
          ))}
        </section>
        )}
        {activeTab === 'payments' && (
        <section className="agency-payments__panel">
          <div className="agency-payments__toolbar">
            <TextField size="small" fullWidth placeholder={strings.SEARCH} value={keyword} onChange={(event) => setKeyword(event.target.value)} />
            <TextField select size="small" label={strings.TRASHED_FILTER} value={trashedFilter} onChange={(event) => setTrashedFilter(event.target.value as TrashedFilter)}>
              <MenuItem value="exclude">{strings.TRASHED_EXCLUDE}</MenuItem>
              <MenuItem value="only">{strings.TRASHED_ONLY}</MenuItem>
              <MenuItem value="include">{strings.TRASHED_INCLUDE}</MenuItem>
            </TextField>
            <Button variant="outlined" startIcon={<DownloadRoundedIcon />} onClick={handleExportCsv}>{strings.EXPORT_CSV}</Button>
          </div>
          {loading ? <div className="agency-payments__empty"><CircularProgress size={20} /> {commonStrings.LOADING}</div> : filtered.length === 0 ? (
            <div className="agency-payments__empty"><PaymentsRoundedIcon /><p>{strings.EMPTY}</p></div>
          ) : filtered.map((payment) => {
            const booking = getBooking(payment)
            // R6-16 — REVERSE only on Posted entries: the backend
            // refuses Pending entries with INVALID_REVERSAL (their
            // correction path is edit/delete, never reverse).
            const canReverse = !!payment._id
              && payment.status === bookcarsTypes.RentalPaymentStatus.Posted
              && payment.direction !== bookcarsTypes.RentalPaymentDirection.Debit
              && canRecordPayments
            const pending = payment.status === bookcarsTypes.RentalPaymentStatus.Pending && canRecordPayments
            return (
              <MoneyCard
                key={payment._id}
                title={bookingLabel(booking)}
                statusLabel={payment.bookingTrashed ? strings.TRASHED_BOOKING : statusLabel(payment.status)}
                status={payment.status === bookcarsTypes.RentalPaymentStatus.Posted && !payment.bookingTrashed ? 'paid' : 'unpaid'}
                date={formatDate(payment.date)}
                pairs={[
                  { label: strings.PURPOSE, value: purposeLabel(payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent) },
                  { label: strings.METHOD, value: methodLabel(payment.method) },
                  { label: strings.REFERENCE, value: payment.reference || payment.note || '—' },
                ]}
                linked={<><bdi>{customerName(booking)}</bdi>{' · '}<bdi dir="ltr">{carName(booking)}</bdi></>}
                money={formatAmount(payment.amount)}
                moneyLabel={strings.AMOUNT}
                primaryLabel={pending ? strings.EDIT : undefined}
                onPrimary={pending ? () => openEdit(payment) : undefined}
                actions={pending ? (
                  <IconButton size="small" color="error" aria-label={strings.DELETE} onClick={() => handleDelete(payment)} sx={{ width: 44, height: 44 }}>
                    <DeleteOutlineRoundedIcon />
                  </IconButton>
                ) : undefined}
                secondary={canReverse ? (
                  <Button size="small" color="error" variant="text" disabled={reversingId === payment._id} onClick={() => handleReverse(payment)}>
                    {payment.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? strings.REVERSE_DEPOSIT : strings.REVERSE}
                  </Button>
                ) : undefined}
              />
            )
          })}
          {paymentsTotal > 0 && (
            <div className="agency-payments__pager">
              <Button size="small" disabled={page <= 1 || loading} onClick={() => goToPage(page - 1)}>{strings.PREVIOUS}</Button>
              <span>{strings.SHOWING} {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, paymentsTotal)} / {paymentsTotal}</span>
              <Button size="small" disabled={page * PAGE_SIZE >= paymentsTotal || loading} onClick={() => goToPage(page + 1)}>{strings.NEXT}</Button>
            </div>
          )}
        </section>
        )}
      </div>
      )}
      <Menu anchorEl={actionsMenuAnchor} open={!!actionsMenuRow} onClose={closeActionsMenu}>
        {actionsMenuRow?.actions.canConfirm && (
          <MenuItem disabled={confirmingId === actionsMenuRow.booking._id} onClick={() => { if (!actionsMenuRow) return; const id = actionsMenuRow.booking._id; closeActionsMenu(); handleConfirmReservation(id) }}>{strings.CONFIRM_RESERVATION}</MenuItem>
        )}
        {actionsMenuRow && canRetryConfirmation(actionsMenuRow) && (
          <MenuItem disabled={refreshing} onClick={() => { if (!actionsMenuRow) return; const id = actionsMenuRow.booking._id; closeActionsMenu(); void runRetryConfirmation({ bookingId: id, reason: strings.PAID_UNCONFIRMED_REASON }) }}>{strings.RETRY_CONFIRMATION}</MenuItem>
        )}
        {actionsMenuRow && (
          <MenuItem onClick={() => { if (!actionsMenuRow) return; const id = actionsMenuRow.booking._id; closeActionsMenu(); void handleLogCall(id) }}>{strings.LOG_CALL}</MenuItem>
        )}
        {actionsMenuRow?.actions.canCancel && (
          <MenuItem onClick={() => { if (!actionsMenuRow) return; const id = actionsMenuRow.booking._id; closeActionsMenu(); navigate(`/update-booking?b=${id}`) }}>{strings.OPEN_BOOKING}</MenuItem>
        )}
        {actionsMenuRow?.actions.canMarkNoShow && (
          <MenuItem onClick={() => { if (!actionsMenuRow) return; const id = actionsMenuRow.booking._id; closeActionsMenu(); navigate(`/update-booking?b=${id}#resv-noshow`) }}>{strings.NO_SHOW_ROUTE}</MenuItem>
        )}
      </Menu>
      {/* Car-Pro R2 — per-contract costs: linked expenses (agency
          cost) and approved client charges as separate totals. */}
      <Dialog open={!!costsFor} onClose={() => setCostsFor(null)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.CONTRACT_COSTS}{costsFor ? ` — ${bookingLabel(costsFor.booking)}` : ''}</DialogTitle>
        <DialogContent className="agency-payments__form">
          {!costsFor?.costs ? (
            <div className="agency-payments__empty"><CircularProgress size={20} /> {commonStrings.LOADING}</div>
          ) : (
            <>
              {costsFor.costs.expenses.length === 0 ? (
                <Typography variant="body2" color="text.secondary">{strings.NO_CONTRACT_EXPENSES}</Typography>
              ) : costsFor.costs.expenses.map((expense) => (
                <div className="agency-payments__cost-line" key={expense._id}>
                  <span>{formatDate(new Date(expense.date))} · {expense.vendor || expense.type}{expense.note ? ` — ${expense.note}` : ''}</span>
                  <strong>{formatAmount(expense.amount)}</strong>
                </div>
              ))}
              <div className="agency-payments__cost-line"><span>{strings.EXPENSES_TOTAL}</span><strong>{formatAmount(costsFor.costs.expensesTotal)}</strong></div>
              <div className="agency-payments__cost-line"><span>{strings.EXPENSES_PAID} / {strings.EXPENSES_UNPAID}</span><strong><bdi dir="ltr">{formatAmount(costsFor.costs.expensesPaid)} / {formatAmount(costsFor.costs.expensesUnpaid)}</bdi></strong></div>
              <div className="agency-payments__cost-line"><span>{strings.APPROVED_CHARGES_TOTAL}</span><strong>{formatAmount(costsFor.costs.approvedChargesTotal)}</strong></div>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCostsFor(null)} sx={{ minHeight: 44 }}>{strings.CLOSE}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={dialogOpen} onClose={() => { if (!saving) { setDialogOpen(false); setRefundBooking(null) } }} fullWidth maxWidth="sm">
        <DialogTitle>{editingPayment ? strings.EDIT_PAYMENT : strings.NEW}<HelpIcon text={`${helpStrings.HELP_RECORD_PAYMENT} ${helpStrings.HELP_PARTIAL_OVERPAY} ${helpStrings.HELP_CHARGE_KEPT_VS_CASH}`} /></DialogTitle>
        <DialogContent className="agency-payments__form">
          {formError && <Alert severity="error">{strings.SAVE_ERROR}</Alert>}
          <BookingPickerAutocomplete
            label={strings.BOOKING}
            required
            bookings={dialogBookings}
            value={form.booking}
            onChange={(bookingId) => setForm((prev) => ({ ...prev, booking: bookingId }))}
            onSearch={searchPickerBookings}
          />
          <TextField select fullWidth required label={strings.PURPOSE_FIELD} value={form.purpose} onChange={setField('purpose')}>
            <MenuItem value={bookcarsTypes.RentalPaymentPurpose.Rent}>{purposeLabel(bookcarsTypes.RentalPaymentPurpose.Rent)}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentPurpose.Deposit}>{purposeLabel(bookcarsTypes.RentalPaymentPurpose.Deposit)}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentPurpose.ChargeCash}>{strings.CHARGE_CASH}</MenuItem>
          </TextField>
          {selectedBooking && <Typography variant="body2" color="text.secondary">{form.direction === bookcarsTypes.RentalPaymentDirection.Debit ? strings.DEBIT_CAP : strings.REMAINING}: {cap === null ? strings.CAP_LOADING : formatAmount(cap)}{form.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? ` · ${strings.REFUNDABLE}` : ''}</Typography>}
          <TextField select fullWidth required label={strings.DIRECTION} value={form.direction} disabled={!!editingPayment} onChange={setField('direction')}>
            <MenuItem value={bookcarsTypes.RentalPaymentDirection.Credit}>{strings.CREDIT}</MenuItem>
            <MenuItem value={bookcarsTypes.RentalPaymentDirection.Debit}>{strings.DEBIT}</MenuItem>
          </TextField>
          {form.direction === bookcarsTypes.RentalPaymentDirection.Debit && !editingPayment && <TextField fullWidth required label={strings.REASON} value={form.reason} onChange={setField('reason')} inputProps={{ maxLength: 1000 }} />}
          <div className="agency-payments__form-grid">
            <TextField fullWidth required type="date" label={strings.DATE_FIELD} value={form.date} onChange={setField('date')} InputLabelProps={{ shrink: true }} />
            <TextField fullWidth required type="number" label={strings.AMOUNT} value={form.amount} onChange={setField('amount')} inputProps={{ min: 0.01, step: 0.01, max: Math.min(cap ?? MAX_MONEY_AMOUNT, MAX_MONEY_AMOUNT) }} />
            <TextField select fullWidth required label={strings.METHOD} value={form.method} onChange={setField('method')} helperText={form.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? helpStrings.HELP_DEPOSIT_METHOD : undefined}>
              {(form.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit
                ? [bookcarsTypes.RentalPaymentMethod.Cash, bookcarsTypes.RentalPaymentMethod.BankTransfer]
                : Object.values(bookcarsTypes.RentalPaymentMethod)).map((method) => <MenuItem key={method} value={method}>{methodLabel(method)}</MenuItem>)}
            </TextField>
            <TextField fullWidth label={strings.REFERENCE} value={form.reference} onChange={setField('reference')} inputProps={{ maxLength: 160 }} />
          </div>
          <TextField fullWidth multiline minRows={2} label={strings.NOTE} value={form.note} onChange={setField('note')} inputProps={{ maxLength: 1000 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)} disabled={saving}>{strings.CANCEL}</Button>
          <Button variant="contained" onClick={handleSave} disabled={saving || !dialogBookings.length || (!!form.booking && cap === null)}>{strings.SAVE}</Button>
        </DialogActions>
      </Dialog>
    </Layout>
  )
}

export default Payments