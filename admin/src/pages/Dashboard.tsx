import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded'
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded'
import CalendarMonthRoundedIcon from '@mui/icons-material/CalendarMonthRounded'
import DirectionsCarRoundedIcon from '@mui/icons-material/DirectionsCarRounded'
import EventAvailableRoundedIcon from '@mui/icons-material/EventAvailableRounded'
import KeyRoundedIcon from '@mui/icons-material/KeyRounded'
import PaymentsRoundedIcon from '@mui/icons-material/PaymentsRounded'
import ReceiptLongRoundedIcon from '@mui/icons-material/ReceiptLongRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded'
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import * as bookcarsTypes from ':bookcars-types'
import { Booking, BookingStatus, Car, User } from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import * as BookingService from '@/services/BookingService'
import * as ApprovalService from '@/services/ApprovalService'
import * as CarService from '@/services/CarService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import * as ReportService from '@/services/ReportService'
import * as SupplierService from '@/services/SupplierService'
import * as UserService from '@/services/UserService'
import env from '@/config/env.config'
import * as helper from '@/utils/helper'
import { formatAmount as formatSharedAmount, uiLocale, AGENCY_TIME_ZONE, agencyDayStartMs, agencyDayEndMs, agencyDateParts, agencyDateInputBoundsMs, isolateBidi } from '@/utils/format'
import { effectivePaymentDueBy, isAgencyMidnight } from '@/utils/bookingTruth'
import { strings } from '@/lang/dashboard'
import { strings as commonStrings } from '@/lang/common'
import { strings as helpStrings } from '@/lang/help-texts'
import { strings as deliveryStrings } from '@/lang/delivery'
import HelpIcon from '@/components/HelpIcon'
import SetupBanner from '@/components/SetupBanner'
import { awaitingConfirmation, buildTodayQueue, closingChecklist } from '@/utils/todayQueue'
import { fetchAllPages } from '@/utils/fetchAllPages'

import '@/assets/css/dashboard.css'

/*
 * GA-PAR-09 — dashboard parity (Phase A: client-side composition only, no
 * new backend endpoint). Every block loads and fails independently.
 *
 * Semantics (coordinator decisions, do not silently change):
 * - Period amounts use whole-contract attribution: a contract counts in
 *   full in every period its [from,to] overlaps. No prorating.
 * - Collected / remaining use the F6 shared contractReceivable
 *   definition (rentalTotal + APPROVED charges − posted rent, clamped
 *   per booking; deposits never counted): the amounts and contracts
 *   cards come from GET /api/dashboard/summary (Phase B server
 *   aggregate) for Admin AND agency users, and the overdue list comes
 *   from GET /api/rental-payments/overdue (same definition). No card
 *   computes its own outstanding/overdue any more (F8 / W5 D2).
 *   Roles without ReadPayments (CounterAgent, Mechanic) keep the
 *   capped Phase A composition — they cannot call the aggregate, and
 *   the overdue section shows an inline error with retry instead of a
 *   wrong number.
 * - R16 aggregate queue (29 Dec 2026): the booking row queues come
 *   from POST /api/dashboard/queue (exact counts + top rows, slim
 *   projection). If that endpoint fails or answers a bad shape, the
 *   dashboard falls back to walking every booking page (R14) and
 *   deriving the same queues client-side, with the partial-data
 *   flag telling the truth past the walk ceiling. Cars still walk
 *   their pages (fleet scale, not booking scale).
 * - GA-PAR-14 (Phase B): for agency users the period-KPI amounts and
 *   the period-contracts count come from GET /api/dashboard/summary
 *   (server-side aggregate, dictionary v2026-11-16.2 — contractAmount
 *   INCLUDES approved contract charges, exact at any scale, no fetch
 *   cap). If that endpoint errors, those two cards show their own
 *   inline error state; they NEVER fall back to the capped Phase A
 *   composition. The platform-Admin view uses the same endpoint with
 *   the all-agency aggregate (no ?supplier=), so Admin and agency
 *   totals agree exactly. The availability card also reads the
 *   summary's server-side fleet block in summary mode (F8 / W5 D3);
 *   the remaining cards keep the Phase A composition.
 *   The platform-Admin all-suppliers view keeps Phase A composition
 *   only for roles that cannot read the aggregate (see above).
 * - New aggregations never use the platform-Admin all-suppliers
 *   flattening: payments, cash and schedules are scoped by the backend
 *   from the caller's agency membership (agencySupplierId). The
 *   bookings/cars flattening for platform Admin is the pre-existing
 *   dashboard behaviour and is kept unchanged.
 * - R5 dashboard truth (29 Dec 2026, gap-hunt #5/#8): money is
 *   single-source server truth. Per-booking chips/queues consume the
 *   getBookings read-model (outstandingBalance incl. APPROVED
 *   charges, depositDue, cashToCollect, depositHeld — the shared
 *   contractReceivable definition); there is NO client money formula
 *   and NO fallback number: absent fields (masked role) render no
 *   money claim. The full payments/cash/schedules list fetches are
 *   gone: amounts/contracts/fleet/documents/credit/treasury all come
 *   from GET /api/dashboard/summary (exact server aggregate, no row
 *   cap). Roles without ReadPayments (Mechanic) see a role-denied
 *   line on those cards instead of a recomputed figure. Bookings/
 *   cars row lists stay paged at 1,000 with partial-data flags —
 *   they feed row queues only, never a money total.
 */

const PAGE_SIZE = 1000
const statuses = Object.values(BookingStatus)

type BlockStatus = 'loading' | 'ready' | 'error'

interface ListBlock<T> {
  status: BlockStatus
  data: T[]
  partial: boolean
}

const emptyListBlock = <T, >(): ListBlock<T> => ({ status: 'loading', data: [], partial: false })

// Wave D (B10) — agency (Africa/Casablanca) day bounds, not the
// browser's, so "today"/period buckets match the agency day when
// the owner is travelling.
const startOfDay = (d: Date) => new Date(agencyDayStartMs(d))
const endOfDay = (d: Date) => new Date(agencyDayEndMs(d))
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 24 * 60 * 60 * 1000)

const formatDate = (value: Date | string) => isolateBidi(new Intl.DateTimeFormat(uiLocale(), {
  timeZone: AGENCY_TIME_ZONE, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
}).format(new Date(value)))

// Opfix25 B - planned 00:00 is date-only, not an exact hour.
const formatPlanned = (value: Date | string) => (isAgencyMidnight(value)
  ? `${isolateBidi(new Intl.DateTimeFormat(uiLocale(), { timeZone: AGENCY_TIME_ZONE, day: '2-digit', month: 'short' }).format(new Date(value)))} · ${strings.TIME_TO_CONFIRM}`
  : formatDate(value))

const formatDay = (value: Date | string) => isolateBidi(new Intl.DateTimeFormat(uiLocale(), {
  timeZone: AGENCY_TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric',
}).format(new Date(value)))

// F-06 — a return-before-from booking (an early return moved `to` before
// `from`) must not render an inverted range: show the earlier date first.
const formatRange = (from: Date | string, to: Date | string) => {
  const start = new Date(from) <= new Date(to) ? from : to
  const end = new Date(from) <= new Date(to) ? to : from
  return `${formatDay(start)} → ${formatDay(end)}`
}

const formatAmount = (amount: number) => formatSharedAmount(amount)

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

const getBookingDate = (booking: Booking, field: 'from' | 'to') => new Date(booking[field]).getTime()

// Full-process 25 Dec 2026: lifecycle-cancelled (no-show/breakdown
// close) and trashed rows are not live work either.
const isExcluded = (booking: Booking) => booking.status === BookingStatus.Void || booking.status === BookingStatus.Cancelled
  || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled || !!booking.deletedAt
const isCompleted = (booking: Booking) => booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed

const rentalTotalOf = (booking: Booking) => Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)

const bookingLabel = (booking: Booking) => booking.reference || (booking._id || '').slice(-8).toUpperCase() || '—'

const getCarName = (booking: Booking) => {
  if (typeof booking.car === 'object' && booking.car) {
    const car = booking.car as Car
    return car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name
  }
  return strings.CAR_FALLBACK
}

const getCustomerName = (booking: Booking) => {
  if (typeof booking.driver === 'object' && booking.driver) {
    return booking.driver.fullName || booking.driver.email || strings.CLIENT_FALLBACK
  }
  return strings.CLIENT_FALLBACK
}


type PeriodKind = 'all' | 'today' | 'month' | '7' | '14' | '28' | 'custom'

interface PeriodRange { start: number, end: number }

const periodRangeFor = (kind: PeriodKind, customFrom: string, customTo: string): PeriodRange | null => {
  const now = new Date()
  switch (kind) {
    case 'all': return null
    case 'today': return { start: startOfDay(now).getTime(), end: endOfDay(now).getTime() }
    case 'month': {
      const { year, month } = agencyDateParts(now)
      const pad = (n: number) => String(n).padStart(2, '0')
      const first = agencyDateInputBoundsMs(`${year}-${pad(month + 1)}-01`)
      const nextMonth = agencyDateInputBoundsMs(`${month === 11 ? year + 1 : year}-${pad(month === 11 ? 1 : month + 2)}-01`)
      return { start: first.start, end: nextMonth.start - 1 }
    }
    case '7': return { start: startOfDay(addDays(now, -6)).getTime(), end: endOfDay(now).getTime() }
    case '14': return { start: startOfDay(addDays(now, -13)).getTime(), end: endOfDay(now).getTime() }
    case '28': return { start: startOfDay(addDays(now, -27)).getTime(), end: endOfDay(now).getTime() }
    case 'custom': {
      if (!customFrom || !customTo) return null
      const start = agencyDateInputBoundsMs(customFrom).start
      const end = agencyDateInputBoundsMs(customTo).end
      if (Number.isNaN(start) || Number.isNaN(end) || start > end) return null
      return { start, end }
    }
    default: return null
  }
}

type WidgetSection = 'kpi' | 'attention' | 'lists'

const DEFAULT_WIDGET_ORDER: Record<WidgetSection, string[]> = {
  // Car-Pro R2 operator: Disponibles lives once, in the resume
  // strip below; the old KPI availability widget was a duplicate door.
  kpi: ['amounts', 'contracts', 'treasury'],
  attention: ['credit', 'documents', 'upcoming', 'active'],
  lists: ['departures', 'returns', 'latest'],
}

const WIDGET_TITLES: Record<string, () => string> = {
  amounts: () => strings.CONTRACT_AMOUNTS,
  availability: () => strings.AVAILABLE_CARS,
  contracts: () => strings.PERIOD_CONTRACTS,
  treasury: () => strings.TREASURY,
  credit: () => strings.CREDIT_DUE,
  documents: () => strings.EXPIRING_DOCUMENTS,
  upcoming: () => strings.UPCOMING_CONTRACTS,
  active: () => strings.ACTIVE_CONTRACTS,
  departures: () => strings.DEPARTURES_TODAY,
  returns: () => strings.RETURNS_TITLE,
  latest: () => strings.LATEST_CONTRACTS,
}

interface WidgetPrefs { order: Record<WidgetSection, string[]>, hidden: string[] }

const defaultPrefs = (): WidgetPrefs => ({
  order: {
    kpi: [...DEFAULT_WIDGET_ORDER.kpi],
    attention: [...DEFAULT_WIDGET_ORDER.attention],
    lists: [...DEFAULT_WIDGET_ORDER.lists],
  },
  hidden: [],
})

// R19 (gap-hunt #7): see loadBookings - survives the Layout
// double-mount so one dashboard load makes one queue call.
interface DashboardBookingsResult { queueAgg: bookcarsTypes.DashboardQueue | null, rows: Booking[], partial: boolean }
let dashboardBookingsCache: { key: string, at: number, promise: Promise<DashboardBookingsResult | null> } | null = null

const Dashboard = () => {
  const agencyPermissions = useAgencyPermissions()
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)
  const navigate = useNavigate()
  // FRAR D-AR-07: mirror forward arrows in RTL.
  const isAr = UserService.getLanguage() === 'ar'

  const [user, setUser] = useState<User | null>(null)
  const userRef = useRef<User | null>(null)
  const supplierIdsRef = useRef<string[]>([])
  const isAdminRef = useRef(false)
  const agencySupplierRef = useRef<string | null>(null)
  // QA 12 Dec — permission-aware widget loads: a role that cannot read
  // payments/cash/schedules must not fire those requests (403 console
  // errors + false "Unpaid" rows). Staff loads wait for the permission
  // list; the effect below runs them once it lands.
  const permissionsRef = useRef(agencyPermissions)
  const permLoadsDoneRef = useRef(false)
  // R19 (gap-hunt #7): one queue call per dashboard load. Layout
  // refires onLoad when the user object identity changes and the
  // permission/supplier effects used to reload on top - 3 aggregate
  // calls per load. onLoad now runs once per user, staff wait for
  // permissions (correct supplier first time), and loadBookings
  // dedupes concurrent calls for the same supplier set.
  const onLoadStartedForRef = useRef<string>('')
  const staffLoadDeferredRef = useRef(false)

  useEffect(() => {
    agencySupplierRef.current = agencyPermissions?.supplier || null
    permissionsRef.current = agencyPermissions
  }, [agencyPermissions])

  const widgetDenied = (permission: (typeof AgencyPermission)[keyof typeof AgencyPermission]) => {
    const perms = permissionsRef.current
    return !isAdminRef.current && !!perms?.loaded && !perms.can(permission)
  }

  const [bookingsBlock, setBookingsBlock] = useState<ListBlock<Booking>>(emptyListBlock)
  // R16: aggregate queue answer when the endpoint served the queues;
  // null = the paged-walk fallback below derived them client-side.
  const [queueAgg, setQueueAgg] = useState<bookcarsTypes.DashboardQueue | null>(null)
  const [carsBlock, setCarsBlock] = useState<ListBlock<Car>>(emptyListBlock)
  const [summaryBlock, setSummaryBlock] = useState<{ status: BlockStatus, data: bookcarsTypes.DashboardSummary | null }>({ status: 'loading', data: null })
  // F8 / W5 D2 — the overdue list is the F6 shared definition
  // (GET /api/rental-payments/overdue: outstanding includes APPROVED
  // charges, overdue per the shared due rule). It is never recomputed
  // client-side from posted rent.
  const [overdueBlock, setOverdueBlock] = useState<{ status: BlockStatus, data: bookcarsTypes.OverdueReceivableResponse | null }>({ status: 'loading', data: null })
  // Car-Pro R2 operator: Charges a payer = the Maintenance To-pay
  // list (recurring-obligations/due items: loans, papers, recurring
  // charges, unpaid one-off bills), summed on remainingAmount. Same
  // source, same definition - never a dashboard-only recomputation.
  // Roles without ReadReports never call it and never see the card
  // (a hidden card, not a false zero).
  const [chargesBlock, setChargesBlock] = useState<{ status: BlockStatus, total: number, count: number, denied: boolean }>({ status: 'loading', total: 0, count: 0, denied: false })

  const [period, setPeriod] = useState<PeriodKind>('month')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')

  const [customizeMode, setCustomizeMode] = useState(false)
  // R15 — action-queue counts (approvals / cancel / amend / refunds).
  // null = that count could not be loaded (permission or error): the
  // chip shows a dash, never a false zero.
  const [queue, setQueue] = useState<{ status: BlockStatus, approvals: number | null, cancels: number | null, amends: number | null, refunds: number | null, whatsapp: number | null, customers: number | null }>({ status: 'loading', approvals: null, cancels: null, amends: null, refunds: null, whatsapp: null, customers: null })
  const [widgetPrefs, setWidgetPrefs] = useState<WidgetPrefs>(defaultPrefs)
  const prefsLoadedForRef = useRef<string>('')

  const loadBookings = useCallback((supplierIds: string[]): Promise<void> => {
    const key = supplierIds.join(',')
    // Module-level (not a ref): Layout unmounts the page while the
    // user revalidates on navigation, so refs reset and the remount
    // loaded again. A 5s same-key cache makes the remount await the
    // first load's answer instead of a second queue call; a failed
    // load clears it so the retry buttons always refetch.
    const applyResult = (result: DashboardBookingsResult | null) => {
      if (!result) {
        return
      }
      setQueueAgg(result.queueAgg)
      setBookingsBlock({ status: 'ready', data: result.rows, partial: result.partial })
    }
    if (dashboardBookingsCache?.key === key && Date.now() - dashboardBookingsCache.at < 5000) {
      return dashboardBookingsCache.promise.then(applyResult)
    }
    const promise = (async (): Promise<DashboardBookingsResult | null> => {
    setBookingsBlock((b) => ({ ...b, status: 'loading' }))
    try {
      // R16: server aggregate queue - exact counts + top rows in one
      // slim answer (~2.9 KB/row x every booking was the R14
      // residual). Shape-validated in the service.
      const data = await BookingService.getDashboardQueue(supplierIds)
      return { queueAgg: data, rows: [], partial: false }
    } catch {
      // Fall through to the paged walk: an aggregate failure (old
      // backend, bad shape, timeout) must never render guessed
      // zeros. The walk is exact below its ceiling and flags
      // partial honestly past it.
    }
    try {
      // R14: walk every server page (1,000/page) until totalRecords
      // is exhausted - queues must not truncate at 1,000 bookings.
      const { rows, partial } = await fetchAllPages(
        (page, size) => BookingService.getBookings({ suppliers: supplierIds, statuses }, page, size),
        PAGE_SIZE,
      )
      return { queueAgg: null, rows, partial }
    } catch (error) {
      setBookingsBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
      return null
    }
    })()
    dashboardBookingsCache = { key, at: Date.now(), promise }
    void promise.then((result) => {
      if (!result && dashboardBookingsCache?.promise === promise) {
        dashboardBookingsCache = null
      }
    })
    return promise.then(applyResult)
  }, [])

  const loadCars = useCallback(async (supplierIds: string[]) => {
    setCarsBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const { rows, partial } = await fetchAllPages(
        (page, size) => CarService.getCars('', {
          suppliers: supplierIds,
          includeAlreadyBookedCars: true,
          includeComingSoonCars: true,
        }, page, size),
        PAGE_SIZE,
      )
      setCarsBlock({ status: 'ready', data: rows, partial })
    } catch (error) {
      setCarsBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  // F8 / W5 D2 — the overdue list comes from the F6 endpoint (shared
  // definition). On failure the section shows its own inline error with
  // retry; it never falls back to a client-side rent-only computation.
  const loadOverdue = useCallback(async () => {
    if (widgetDenied(AgencyPermission.ReadPayments)) {
      setOverdueBlock({ status: 'ready', data: null })
      return
    }
    setOverdueBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const data = await RentalPaymentService.overdue()
      setOverdueBlock({ status: 'ready', data })
    } catch (error) {
      setOverdueBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  const loadCharges = useCallback(async () => {
    if (widgetDenied(AgencyPermission.ReadReports)) {
      setChargesBlock({ status: 'ready', total: 0, count: 0, denied: true })
      return
    }
    setChargesBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const { year, month } = agencyDateParts(new Date())
      const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`
      const data = await RecurringObligationService.due(monthKey)
      const items = (data.items || []).filter((item) => item.remainingAmount > 0.005)
      setChargesBlock({
        status: 'ready',
        total: round2(items.reduce((sum, item) => sum + item.remainingAmount, 0)),
        count: items.length,
        denied: false,
      })
    } catch (error) {
      setChargesBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  // GA-PAR-14 Phase B: period-KPI aggregate for agency users AND the
  // platform Admin (F8 / W5 D2: Admin gets the all-agency aggregate, no
  // ?supplier=). Roles without ReadPayments cannot call the endpoint and
  // keep the Phase A composition — the loader no-ops for them instead
  // of erroring.
  const loadSummary = useCallback(async () => {
    if (!isAdminRef.current && agencyPermissions && agencyPermissions.loaded && !agencyPermissions.can(AgencyPermission.ReadPayments)) {
      return
    }
    setSummaryBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const r = periodRangeFor(period, customFrom, customTo)
      const from = r ? new Date(r.start).toISOString() : '1970-01-01'
      const to = r ? new Date(r.end).toISOString() : '2100-01-01'
      const data = await ReportService.dashboardSummary(from, to)
      setSummaryBlock({ status: 'ready', data })
    } catch (error) {
      // Degradation rule: the KPI cards show their own error state;
      // there is deliberately NO fallback to capped Phase A figures.
      setSummaryBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [period, customFrom, customTo, agencyPermissions])

  useEffect(() => {
    if (!user) {
      return
    }
    if (!isAdminRef.current && agencyPermissions && agencyPermissions.loaded && !agencyPermissions.can(AgencyPermission.ReadPayments)) {
      return
    }
    void loadSummary()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, period, customFrom, customTo, agencyPermissions])

  const loadQueue = useCallback(async (supplierIds: string[]) => {
    setQueue((q) => ({ ...q, status: 'loading' }))
    const totalOf = (data: unknown) => {
      const row = (data as { 0?: { pageInfo?: unknown, resultData?: unknown[] } })?.[0]
      const info = row?.pageInfo as { totalRecords?: number }[] | { totalRecord?: number } | undefined
      if (Array.isArray(info)) return info[0]?.totalRecords ?? row?.resultData?.length ?? 0
      return info?.totalRecord ?? row?.resultData?.length ?? 0
    }
    const [approvals, cancels, amends, refunds, whatsapp, customers] = await Promise.allSettled([
      // UIUX-roles 17 Dec: never call queues the role cannot read
      // (accountant/mechanic/read-only dashboard 403 console errors).
      widgetDenied(AgencyPermission.ReadApprovals)
        ? Promise.reject(new Error('no-read-approvals'))
        : ApprovalService.list({ status: bookcarsTypes.ApprovalDecision.Pending, page: 1, size: 1 }),
      widgetDenied(AgencyPermission.ManageBookings)
        ? Promise.reject(new Error('no-manage-bookings'))
        : BookingService.getCancelRequests(supplierIds, 1, 1),
      widgetDenied(AgencyPermission.ManageBookings)
        ? Promise.reject(new Error('no-manage-bookings'))
        : BookingService.getAmendRequests(supplierIds, 1, 1),
      widgetDenied(AgencyPermission.ReadPayments)
        ? Promise.reject(new Error('no-read-payments'))
        : RentalPaymentService.pendingRefunds(),
      // R30: WhatsApp declarations awaiting confirmation join the
      // action queue — they were invisible outside their own page.
      widgetDenied(AgencyPermission.ReadPayments)
        ? Promise.reject(new Error('no-read-payments'))
        : RentalPaymentService.whatsappQueue(1, 1),
      // Opfix26 C (operator gap 12) - customers with missing/expired
      // documents or an invalid stored phone join the action queue;
      // they were invisible until someone opened the Clients list.
      widgetDenied(AgencyPermission.ReadClients)
        ? Promise.reject(new Error('no-read-clients'))
        : UserService.getUsers(
          { user: userRef.current?._id || '', types: [bookcarsTypes.UserType.User], filters: { attention: true } },
          '', 1, 1,
        ),
    ])
    setQueue({
      status: [approvals, cancels, amends, refunds, whatsapp, customers].every((r) => r.status === 'rejected') ? 'error' : 'ready',
      approvals: approvals.status === 'fulfilled' ? approvals.value.pendingTotal : null,
      cancels: cancels.status === 'fulfilled' ? totalOf(cancels.value) : null,
      amends: amends.status === 'fulfilled' ? totalOf(amends.value) : null,
      refunds: refunds.status === 'fulfilled' ? refunds.value.count : null,
      whatsapp: whatsapp.status === 'fulfilled' ? whatsapp.value.count : null,
      customers: customers.status === 'fulfilled' ? totalOf(customers.value) : null,
    })
  }, [])

  const onLoad = useCallback(async (u?: User) => {
    if (!u) {
      setBookingsBlock((b) => ({ ...b, status: 'error' }))
      setCarsBlock((b) => ({ ...b, status: 'error' }))
      setOverdueBlock((b) => ({ ...b, status: 'error' }))
      setChargesBlock((b) => ({ ...b, status: 'error' }))
      return
    }
    if (onLoadStartedForRef.current === u._id) {
      return
    }
    onLoadStartedForRef.current = u._id || ''
    setUser(u)
    userRef.current = u
    isAdminRef.current = helper.admin(u)
    // Staff: wait for the permission list before widget loads (the
    // effect below fires them); owner/admin hold every permission.
    if (u.type !== bookcarsTypes.UserType.Staff || permissionsRef.current?.loaded) {
      permLoadsDoneRef.current = true
      void loadOverdue()
      void loadCharges()
    } else {
      // R19: staff bookings/cars/queue also wait - the first load
      // used the staff member's own id as supplier and the correction
      // effect then loaded everything a second time.
      staffLoadDeferredRef.current = true
      return
    }
    try {
      // F8 / W5 D6 — the supplier filter is the AGENCY id, never the
      // viewer's own _id: a staff member's _id is not an agency. The
      // agency id arrives with the permissions (async, possibly after
      // this load), so use it when it is already known and let the
      // reload effect below correct the first load when it lands late.
      const supplierIds = helper.admin(u)
        ? bookcarsHelper.flattenSuppliers(await SupplierService.getAllSuppliers())
        : [agencySupplierRef.current || u._id || '']
      supplierIdsRef.current = supplierIds
      if (helper.admin(u) && supplierIds.length === 0) {
        // Supplier fetch returned no agency: bookings/cars/queue calls
        // with [] only add second error toasts. Show empty blocks.
        setBookingsBlock({ status: 'ready', data: [], partial: false })
        setCarsBlock({ status: 'ready', data: [], partial: false })
        setQueue({ status: 'ready', approvals: null, cancels: null, amends: null, refunds: null, whatsapp: null, customers: null })
        return
      }
      void loadBookings(supplierIds)
      void loadCars(supplierIds)
      void loadQueue(supplierIds)
    } catch (error) {
      setBookingsBlock((b) => ({ ...b, status: 'error' }))
      setCarsBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [loadBookings, loadCars, loadOverdue, loadCharges, loadQueue])

  // F8 / W5 D6 — when the agency permissions land after the first
  // load and carry a supplier id different from the ids the first
  // load used (a staff member's own _id), reload bookings + cars with
  // the real agency id. The backend's silent rewrite stays as a
  // safety net, but the frontend no longer depends on it.
  useEffect(() => {
    if (!user || isAdminRef.current) {
      return
    }
    const supplier = agencyPermissions?.supplier
    if (!supplier || supplierIdsRef.current[0] === supplier) {
      return
    }
    supplierIdsRef.current = [supplier]
    void loadBookings([supplier])
    void loadCars([supplier])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyPermissions, user])

  // QA 12 Dec — staff widget loads deferred until permissions land.
  useEffect(() => {
    if (!user || permLoadsDoneRef.current || !agencyPermissions?.loaded) {
      return
    }
    permLoadsDoneRef.current = true
    void loadOverdue()
    void loadCharges()
    if (staffLoadDeferredRef.current) {
      // R19: the one staff load, with the real agency supplier id.
      staffLoadDeferredRef.current = false
      const supplierIds = [agencyPermissions.supplier || user._id || '']
      supplierIdsRef.current = supplierIds
      void loadBookings(supplierIds)
      void loadCars(supplierIds)
      void loadQueue(supplierIds)
    } else {
      void loadQueue(supplierIdsRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyPermissions, user])

  // ---- widget customisation (localStorage per user, no backend) ----
  useEffect(() => {
    const uid = user?._id
    if (!uid || prefsLoadedForRef.current === uid) return
    prefsLoadedForRef.current = uid
    try {
      const raw = globalThis.localStorage.getItem(`ga-par09-dashboard-widgets:${uid}`)
      if (raw) {
        const parsed = JSON.parse(raw) as WidgetPrefs
        const merged = defaultPrefs()
        ;(Object.keys(DEFAULT_WIDGET_ORDER) as WidgetSection[]).forEach((section) => {
          const saved = Array.isArray(parsed.order?.[section]) ? parsed.order[section] : []
          merged.order[section] = [...saved.filter((id) => DEFAULT_WIDGET_ORDER[section].includes(id)),
            ...DEFAULT_WIDGET_ORDER[section].filter((id) => !saved.includes(id))]
        })
        merged.hidden = Array.isArray(parsed.hidden) ? parsed.hidden.filter((id) => !!WIDGET_TITLES[id]) : []
        setWidgetPrefs(merged)
      }
    } catch { /* corrupted prefs fall back to defaults */ }
  }, [user])

  useEffect(() => {
    const uid = user?._id
    if (!uid || prefsLoadedForRef.current !== uid) return
    try {
      globalThis.localStorage.setItem(`ga-par09-dashboard-widgets:${uid}`, JSON.stringify(widgetPrefs))
    } catch { /* storage unavailable: customisation stays session-only */ }
  }, [widgetPrefs, user])

  const moveWidget = (section: WidgetSection, id: string, dir: -1 | 1) => {
    setWidgetPrefs((prefs) => {
      const order = [...prefs.order[section]]
      const idx = order.indexOf(id)
      const next = idx + dir
      if (idx < 0 || next < 0 || next >= order.length) return prefs
      const [item] = order.splice(idx, 1)
      order.splice(next, 0, item)
      return { ...prefs, order: { ...prefs.order, [section]: order } }
    })
  }

  const toggleWidgetHidden = (id: string) => {
    setWidgetPrefs((prefs) => ({
      ...prefs,
      hidden: prefs.hidden.includes(id) ? prefs.hidden.filter((h) => h !== id) : [...prefs.hidden, id],
    }))
  }

  // ---- derived data ----
  const now = Date.now()

  // R5 dashboard truth — per-booking money is the server read-model
  // on each booking row (outstandingBalance / depositDue /
  // cashToCollect / depositHeld, shared contractReceivable
  // definition incl. APPROVED charges). No client formula, no
  // weaker fallback: absent fields mean unknown/masked and render
  // no money claim.
  const serverCashToCollect = (booking: Booking): number | null => (
    typeof booking.cashToCollect === 'number' ? booking.cashToCollect : null
  )

  // F8 / W5 D2 — the overdue list is the F6 endpoint's rows (shared
  // definition, charges included, overdue per the shared due rule).
  // It is NOT derived from the capped bookings page or from posted
  // rent alone.
  const overdueRows = useMemo(
    () => (overdueBlock.data?.rows || []).filter((row) => row.overdue),
    [overdueBlock.data],
  )

  const liveBookings = useMemo(() => bookingsBlock.data.filter((b) => !isExcluded(b)), [bookingsBlock.data])

  // F8 / W5 D2 — the summary aggregate serves Admin AND agency users;
  // only roles without ReadPayments (CounterAgent, Mechanic) keep the
  // capped Phase A composition. While permissions are still loading the
  // aggregate is assumed (the loader no-ops once the role is known).
  const summaryMode = !!user && (helper.admin(user) || !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ReadPayments))

  // Fleet statuses (scorecard #15): a car in maintenance or stopped is
  // NOT available, even when its `available` flag is true (a legacy car
  // with no stored status reads as in service).
  // F8 / W5 D3 — availability is NOT the flag alone: a car out on a
  // live booking overlapping now is on rent, even when its flag is
  // true. The summary aggregate (fleet block) is the server-side
  // version of the same rule; this client-side version serves only
  // roles that cannot read the aggregate.
  const onRentCarIds = useMemo(() => {
    if (queueAgg) {
      return new Set(queueAgg.onRentCarIds)
    }
    const ids = new Set<string>()
    for (const booking of liveBookings) {
      if (isCompleted(booking) || getBookingDate(booking, 'from') > now || getBookingDate(booking, 'to') < now) continue
      const carId = typeof booking.car === 'string' ? booking.car : (booking.car as Car | undefined)?._id
      if (carId) ids.add(String(carId))
    }
    return ids
  }, [liveBookings, now, queueAgg])

  const availableCars = useMemo(
    () => carsBlock.data.filter(
      (car) => car.available
        && car.operationalStatus !== bookcarsTypes.CarOperationalStatus.Maintenance
        && car.operationalStatus !== bookcarsTypes.CarOperationalStatus.Stopped
        && !(car._id && onRentCarIds.has(car._id)),
    ).length,
    [carsBlock.data, onRentCarIds],
  )

  const onRentCars = useMemo(
    () => carsBlock.data.filter((car) => car._id && onRentCarIds.has(car._id)).length,
    [carsBlock.data, onRentCarIds],
  )

  // R5 — credit-due and expiring-documents come from the summary
  // aggregate (server scan of every financed car / document, exact
  // totals, soonest rows). No cars/schedules list composition.
  const creditData = summaryBlock.data?.credit || null
  const documentsData = {
    rows: summaryBlock.data?.documents || [],
    usesSchedules: !!summaryBlock.data?.documentsUseSchedules,
    total: summaryBlock.data?.documentsExpiring ?? 0,
  }
  const documentLabel = (row: bookcarsTypes.DashboardDocumentRow) => (
    row.kind === 'insurance' ? strings.DOC_INSURANCE
      : row.kind === 'inspection' ? strings.DOC_INSPECTION
        : row.kind === 'vignette' ? strings.DOC_VIGNETTE
          : `${strings.SCHEDULE_SOURCE} · ${row.scheduleTitle || ''}`
  )

  const upcomingBookings = useMemo(() => liveBookings
    .filter((b) => !isCompleted(b) && b.lifecycle !== bookcarsTypes.ContractLifecycle.Active
      && b.lifecycle !== bookcarsTypes.ContractLifecycle.ReturnReview && getBookingDate(b, 'from') > now)
    .sort((a, b) => getBookingDate(a, 'from') - getBookingDate(b, 'from')), [liveBookings, now])

  // Full-process 25 Dec 2026: "active" is the lifecycle truth (car
  // out, or back and unsettled), not the date window — a confirmed
  // booking whose client is late was shown active, and a late
  // return (to < now) vanished from this panel.
  const activeBookings = useMemo(() => liveBookings
    .filter((b) => b.lifecycle === bookcarsTypes.ContractLifecycle.Active
      || b.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview)
    .sort((a, b) => getBookingDate(a, 'to') - getBookingDate(b, 'to')), [liveBookings, now])

  const departuresToday = useMemo(() => {
    const start = startOfDay(new Date()).getTime()
    const end = endOfDay(new Date()).getTime()
    return liveBookings
      .filter((b) => !isCompleted(b) && b.lifecycle !== bookcarsTypes.ContractLifecycle.Active
        && b.lifecycle !== bookcarsTypes.ContractLifecycle.ReturnReview
        && getBookingDate(b, 'from') >= start && getBookingDate(b, 'from') <= end)
      .sort((a, b) => getBookingDate(a, 'from') - getBookingDate(b, 'from'))
  }, [liveBookings])

  const returnsList = useMemo(() => {
    const start = startOfDay(new Date()).getTime()
    const horizon = endOfDay(addDays(new Date(), 3)).getTime()
    const overdue = liveBookings
      .filter((b) => b.lifecycle === bookcarsTypes.ContractLifecycle.Active && getBookingDate(b, 'to') < start)
      .sort((a, b) => getBookingDate(a, 'to') - getBookingDate(b, 'to'))
      .map((booking) => ({ booking, overdue: true }))
    const upcoming = liveBookings
      .filter((b) => b.lifecycle === bookcarsTypes.ContractLifecycle.Active && getBookingDate(b, 'to') >= start && getBookingDate(b, 'to') <= horizon)
      .sort((a, b) => getBookingDate(a, 'to') - getBookingDate(b, 'to'))
      .map((booking) => ({ booking, overdue: false }))
    return [...overdue, ...upcoming]
  }, [liveBookings])

  // R15 — LIFE-08 staff queue: payment deadlines passed or due
  // today with cash still to collect (server read-model figure,
  // same definition as the departure chip; absent = unknown and
  // the row is not chased on a guessed number).
  const paymentDeadlines = useMemo(() => {
    const end = endOfDay(new Date()).getTime()
    // Opfix27 A - queue reads the effective due, so an old
    // confirm-instant stamp does not chase before pickup.
    const dueOf = (b: Booking) => effectivePaymentDueBy(
      b.paymentDueBy, b.from, (b.paymentDueOverride?.count || 0) > 0,
    )
    return liveBookings
      .filter((b) => !isCompleted(b) && dueOf(b) && (dueOf(b) as Date).getTime() <= end)
      .map((booking) => ({
        booking,
        remaining: serverCashToCollect(booking),
        due: dueOf(booking) as Date,
      }))
      .filter((row): row is { booking: Booking, remaining: number, due: Date } => (
        row.remaining !== null && row.remaining > 0.005
      ))
      .sort((a, b) => a.due.getTime() - b.due.getTime())
  }, [liveBookings])

  const latestBookings = useMemo(() => {
    const createdMs = (b: Booking) => {
      const created = (b as unknown as { createdAt?: string }).createdAt
      const t = created ? new Date(created).getTime() : Number.NaN
      return Number.isNaN(t) ? 0 : t
    }
    return [...liveBookings]
      .sort((a, b) => createdMs(b) - createdMs(a) || String(b._id || '').localeCompare(String(a._id || '')))
      .slice(0, 8)
  }, [liveBookings])

  // R5 — treasury state is the summary cash block; closing checklist
  // reads open-session presence from it (unknown while loading or
  // for roles that cannot read the aggregate).
  const cashSummary = summaryBlock.data?.cash || null
  const cashSessionOpen = summaryMode && summaryBlock.status === 'ready' && cashSummary
    ? cashSummary.accounts.some((account) => account.openExpected !== null)
    : null

  const awaitingList = useMemo(
    () => (bookingsBlock.status === 'ready' ? awaitingConfirmation(liveBookings) : []),
    [bookingsBlock.status, liveBookings],
  )
  const tomorrowQueue = useMemo(() => buildTodayQueue(liveBookings), [liveBookings])
  const closingItems = useMemo(() => closingChecklist({
    cashSessionOpen,
    unlinkedCount: null,
    receivablesToday: queueAgg ? queueAgg.deadlines.count : paymentDeadlines.length,
    tomorrowPickups: queueAgg ? queueAgg.tomorrow.pickups : tomorrowQueue.tomorrowPickups.length,
    // B2/R5 — count cautions still refundable-held from the server
    // depositHeld read-model (settled/disposed/completed hold 0).
    depositsHeldCount: queueAgg ? queueAgg.depositsHeldCount : liveBookings.filter((b) => !isCompleted(b)
      && typeof b.depositHeld === 'number' && b.depositHeld > 0.005).length,
  }), [cashSessionOpen, paymentDeadlines, tomorrowQueue, liveBookings, queueAgg])
  // UI compact 2026-12-26: summary count for the collapsed
  // evening-closing line. Unknown (null) is never counted as done.
  const closingDone = closingItems.filter((item) => item.done === true).length

  // R16: one view per queue - aggregate count + top rows when the
  // endpoint served them, the client derivation above on the
  // paged-walk fallback. Counts are exact in both paths (fallback
  // past the walk ceiling carries the partial chip / '+' suffix).
  const upcomingCount = queueAgg ? queueAgg.upcoming.count : upcomingBookings.length
  const upcomingRows = queueAgg ? queueAgg.upcoming.rows : upcomingBookings
  const activeCount = queueAgg ? queueAgg.active.count : activeBookings.length
  const activeRows = queueAgg ? queueAgg.active.rows : activeBookings
  const departuresCount = queueAgg ? queueAgg.departures.count : departuresToday.length
  const departuresRows = queueAgg ? queueAgg.departures.rows : departuresToday
  const returnsCount = queueAgg ? queueAgg.returns.count : returnsList.length
  const returnsRowsView = queueAgg ? queueAgg.returns.rows : returnsList
  const returnsOverdueCount = queueAgg ? queueAgg.returns.overdue : returnsList.filter((r) => r.overdue).length
  const returnsTodayCount = queueAgg ? queueAgg.returns.today
    : returnsList.filter((r) => !r.overdue && getBookingDate(r.booking, 'to') < endOfDay(new Date()).getTime()).length
  const returnsTomorrowPlusCount = queueAgg ? queueAgg.returns.tomorrowPlus
    : returnsList.filter((r) => !r.overdue && getBookingDate(r.booking, 'to') >= endOfDay(new Date()).getTime()).length
  const awaitingCount = queueAgg ? queueAgg.awaiting.count : awaitingList.length
  const awaitingRows = queueAgg ? queueAgg.awaiting.rows : awaitingList
  const deadlineCount = queueAgg ? queueAgg.deadlines.count : paymentDeadlines.length
  const deadlineRows = queueAgg
    ? queueAgg.deadlines.rows.map((row) => ({ booking: row.booking, remaining: row.remaining, due: new Date(row.due) }))
    : paymentDeadlines
  const latestRows = queueAgg ? queueAgg.latest.rows : latestBookings
  const tomorrowPickupsCount = queueAgg ? queueAgg.tomorrow.pickups : tomorrowQueue.tomorrowPickups.length
  const tomorrowReturnsCount = queueAgg ? queueAgg.tomorrow.returns : tomorrowQueue.tomorrowReturns.length

  // Arabic P1 (1 Jan 2027) five-second test: when today already
  // has an action, the action queue leads and setup/resume follow
  // it. Quiet or first-run agency: setup leads, as before. Pure
  // reorder of existing blocks, no new data. P2-2 fix (1 Jan
  // 2027): departures today, overdue returns and charges-to-pay
  // (all already in the dashboard payload) also count as today's
  // action - a trading day whose only action is an overdue
  // return no longer leads with setup. Charges count only once
  // loaded ready (denied/error never invents an action).
  const hasTodayAction = (queue.approvals ?? 0) > 0 || (queue.cancels ?? 0) > 0
    || (queue.amends ?? 0) > 0 || (queue.refunds ?? 0) > 0
    || (queue.whatsapp ?? 0) > 0 || (queue.customers ?? 0) > 0
    || awaitingCount > 0 || deadlineCount > 0
    || departuresCount > 0 || returnsOverdueCount > 0
    || (chargesBlock.status === 'ready' && chargesBlock.count > 0)
  // P3-1 fix (1 Jan 2027): counts start at 0/null while loading,
  // so deciding setup-first immediately flipped the layout when
  // data landed. Hold the reorder until queue/bookings/charges
  // settle: while loading, setup/resume sit below the action
  // queue (action-first provisional); a quiet agency then moves
  // setup above once, with real zeros. Exactly one copy either
  // way, and the setup banner stays reachable below the queue.
  const todayActionKnown = queue.status !== 'loading'
    && bookingsBlock.status !== 'loading'
    && chargesBlock.status !== 'loading'
  const setupFirst = todayActionKnown && !hasTodayAction

  // ---- widget existence (data-driven omission) ----
  const existingWidgets: Record<WidgetSection, string[]> = {
    kpi: DEFAULT_WIDGET_ORDER.kpi,
    attention: [
      ...(summaryMode && summaryBlock.status === 'ready' && creditData && !creditData.exists ? [] : ['credit']),
      'documents',
      'upcoming',
      'active',
    ],
    lists: DEFAULT_WIDGET_ORDER.lists,
  }

  const orderedVisible = (section: WidgetSection) => {
    const order = widgetPrefs.order[section].filter((id) => existingWidgets[section].includes(id))
    const missing = existingWidgets[section].filter((id) => !order.includes(id))
    return [...order, ...missing].filter((id) => !widgetPrefs.hidden.includes(id))
  }

  const renderCustomControls = (section: WidgetSection, id: string) => {
    if (!customizeMode) return null
    const order = widgetPrefs.order[section]
    const idx = order.indexOf(id)
    return (
      <span className="agency-dashboard__widget-controls">
        <IconButton size="small" aria-label={strings.MOVE_UP} disabled={idx <= 0} onClick={() => moveWidget(section, id, -1)}><ArrowUpwardRoundedIcon fontSize="small" /></IconButton>
        <IconButton size="small" aria-label={strings.MOVE_DOWN} disabled={idx < 0 || idx >= order.length - 1} onClick={() => moveWidget(section, id, 1)}><ArrowDownwardRoundedIcon fontSize="small" /></IconButton>
        <IconButton size="small" aria-label={strings.HIDE} onClick={() => toggleWidgetHidden(id)}><VisibilityOffRoundedIcon fontSize="small" /></IconButton>
      </span>
    )
  }

  const partialChip = (partial: boolean) => (partial ? (
    <Tooltip title={strings.PARTIAL_DATA}><Chip size="small" color="warning" label={strings.PARTIAL_DATA} className="agency-dashboard__partial-chip" /></Tooltip>
  ) : null)

  const blockBody = (status: BlockStatus, onRetry: () => void, ready: React.ReactNode) => {
    if (status === 'loading') return <div className="agency-dashboard__loading"><CircularProgress size={24} /></div>
    if (status === 'error') {
      return (
        <div className="agency-dashboard__empty">
          <WarningAmberRoundedIcon />
          <Typography>{strings.BLOCK_ERROR}</Typography>
          <Button onClick={onRetry}>{strings.RETRY}</Button>
        </div>
      )
    }
    return ready
  }

  // R15 — departure state in words: confirmed/unconfirmed + paid or
  // the unpaid amount, so an unpaid hold never looks like a ready
  // pickup.
  const departureChip = (booking: Booking) => {
    const confirmed = booking.lifecycle !== bookcarsTypes.ContractLifecycle.Draft
      && booking.status !== bookcarsTypes.BookingStatus.Pending
      && booking.status !== bookcarsTypes.BookingStatus.Reserved
    const head = confirmed ? strings.CONFIRMED : strings.UNCONFIRMED
    // R5 — server read-model only. Absent fields (masked role) make
    // no money claim at all; there is no client fallback figure.
    const cash = serverCashToCollect(booking)
    const outstanding = typeof booking.outstandingBalance === 'number'
      ? booking.outstandingBalance : null
    const rentDue = typeof booking.rentOutstanding === 'number'
      ? booking.rentOutstanding : null
    if (booking.status === bookcarsTypes.BookingStatus.PaidInFull
      || (cash !== null && cash <= 0.005)) {
      return `${head} · ${strings.PAID}`
    }
    if (cash === null || outstanding === null) return head
    // Ruling 21 Dec 2026 — rent unpaid at handover is named as rent
    // due, but only when rent is the whole balance: unpaid approved
    // charges/deposit must not hide behind the rent label, and a
    // booking with unpaid damage never reads paid-in-full.
    const depositDue = typeof booking.depositDue === 'number' ? booking.depositDue : 0
    if (rentDue !== null && rentDue > 0.005
      && outstanding - rentDue <= 0.005 && depositDue <= 0.005) {
      return `${head} · ${commonStrings.BOOKING_RENT_DUE_UNPAID.replace('{amount}', formatAmount(rentDue))}`
    }
    return `${head} · ${strings.UNPAID_AMOUNT.replace('{amount}', formatAmount(cash))}`
  }

  const bookingRow = (booking: Booking, dateField: 'from' | 'to', dateLabel: string, extra?: string, tone?: 'danger' | 'warning') => {
    const phone = typeof booking.driver === 'object' && booking.driver ? (booking.driver as { phone?: string }).phone : undefined
    // Delivery/collection (22 Dec 2026): departure rows say where to
    // take the car, return rows where to collect it from.
    const leg = dateField === 'from' ? booking.delivery : booking.returnCollection
    const legLabel = leg?.requested
      ? `${dateField === 'from' ? deliveryStrings.DELIVER_TO : deliveryStrings.COLLECT_FROM} ${leg.address || ''}${leg.phone ? ` (${leg.phone})` : ''}`
      : ''
    return (
    <button type="button" className="agency-dashboard__booking-row" key={`${dateField}-${booking._id}`} onClick={() => navigate(`/update-booking?b=${booking._id}`)}>
      <span className="agency-dashboard__booking-car"><DirectionsCarRoundedIcon /></span>
      <span className="agency-dashboard__booking-info">
        <strong>{getCarName(booking)}</strong>
        <span>{getCustomerName(booking)}{legLabel ? <> · <strong>{legLabel}</strong></> : null}{phone ? <> · <span role="link" tabIndex={0} style={{ textDecoration: 'underline', minHeight: 44, display: 'inline-flex', alignItems: 'center' }} onClick={(event) => { event.stopPropagation(); globalThis.location.href = `tel:${phone.replace(/[^+\d]/g, '')}` }} onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); globalThis.location.href = `tel:${phone.replace(/[^+\d]/g, '')}` } }}>{phone}</span></> : null}</span>
      </span>
      <span className="agency-dashboard__booking-date">
        <span>{dateLabel}</span>
        <strong>{(dateField === 'from' ? booking.actualFrom : booking.actualTo) ? formatDate((dateField === 'from' ? booking.actualFrom : booking.actualTo) as Date) : formatPlanned(booking[dateField])}</strong>
      </span>
      <Chip size="small" label={extra || bookingLabel(booking)} className={`agency-dashboard__status${tone ? ` agency-dashboard__status--${tone}` : ''}`} />
    </button>
    )
  }

  // ---- widgets ----
  const renderAmountsWidget = () => (
    <Card className="agency-dashboard__metric agency-dashboard__metric--mint" key="amounts">
      <CardContent>
        <div className="agency-dashboard__widget-head">
          <span className="agency-dashboard__metric-icon"><PaymentsRoundedIcon /></span>
          {renderCustomControls('kpi', 'amounts')}
        </div>
        <Typography className="agency-dashboard__metric-label">{strings.CONTRACT_AMOUNTS}<HelpIcon text={`${strings.HELP_AMOUNTS} ${helpStrings.HELP_DASHBOARD_MONEY}`} /></Typography>
        {summaryMode ? blockBody(summaryBlock.status, () => void loadSummary(), (
          <>
            <Tooltip title={strings.AMOUNTS_TOOLTIP}>
              <Typography component="p" className="agency-dashboard__metric-value">{formatAmount(summaryBlock.data?.contractAmount || 0)}</Typography>
            </Tooltip>
            {/* R5: collectedTrue (rent + charge credits) so collected
                + remaining = contractAmount, which includes approved
                charges; rent-only `collected` broke that identity. */}
            <Typography className="agency-dashboard__metric-detail">{`${strings.COLLECTED}: ${formatAmount(summaryBlock.data?.collectedTrue ?? summaryBlock.data?.collected ?? 0)}`}</Typography>
            {!!summaryBlock.data?.trashedCollected && (
              <Typography className="agency-dashboard__metric-detail">{strings.TRASHED_EXCLUDED.replace('{amount}', formatAmount(summaryBlock.data.trashedCollected))}</Typography>
            )}
            <Typography className="agency-dashboard__metric-detail">{`${strings.REMAINING}: ${formatAmount(summaryBlock.data?.remaining || 0)}`}</Typography>
            {overdueBlock.status === 'ready' && (
              <Typography className="agency-dashboard__metric-detail">{`${strings.OVERDUE_TOTAL}: ${formatAmount(overdueBlock.data?.overdueTotal || 0)}`}</Typography>
            )}
          </>
        )) : (
          <Typography className="agency-dashboard__metric-detail">{strings.SUMMARY_ROLE_DENIED}</Typography>
        )}
      </CardContent>
    </Card>
  )

  const renderAvailabilityWidget = () => (
    <Card className="agency-dashboard__metric agency-dashboard__metric--blue" key="availability">
      <CardContent>
        <div className="agency-dashboard__widget-head">
          <span className="agency-dashboard__metric-icon"><DirectionsCarRoundedIcon /></span>
          {renderCustomControls('kpi', 'availability')}
        </div>
        <Typography className="agency-dashboard__metric-label">{strings.AVAILABLE_CARS}</Typography>
        {summaryMode ? blockBody(summaryBlock.status, () => void loadSummary(), (
          <>
            <Typography component="p" className="agency-dashboard__metric-value"><bdi dir="ltr">{`${summaryBlock.data?.fleet?.available ?? 0} / ${summaryBlock.data?.fleet?.total ?? 0}`}</bdi></Typography>
            <Typography className="agency-dashboard__metric-detail">{`${summaryBlock.data?.fleet?.onRent ?? 0} ${strings.ON_RENT}`}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.READY_TO_RENT}</Typography>
          </>
        )) : blockBody(carsBlock.status, () => void loadCars(supplierIdsRef.current), (
          <>
            <Typography component="p" className="agency-dashboard__metric-value"><bdi dir="ltr">{`${availableCars} / ${carsBlock.data.length}`}</bdi></Typography>
            <Typography className="agency-dashboard__metric-detail">{`${onRentCars} ${strings.ON_RENT}`}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.READY_TO_RENT}</Typography>
            {partialChip(carsBlock.partial)}
          </>
        ))}
      </CardContent>
    </Card>
  )

  const renderContractsWidget = () => (
    <Card className="agency-dashboard__metric agency-dashboard__metric--amber" key="contracts">
      <CardContent>
        <div className="agency-dashboard__widget-head">
          <span className="agency-dashboard__metric-icon"><CalendarMonthRoundedIcon /></span>
          {renderCustomControls('kpi', 'contracts')}
        </div>
        <Typography className="agency-dashboard__metric-label">{strings.PERIOD_CONTRACTS}</Typography>
        {summaryMode ? blockBody(summaryBlock.status, () => void loadSummary(), (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{String(summaryBlock.data?.contracts || 0)}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.PERIOD_CONTRACTS_DETAIL}</Typography>
          </>
        )) : (
          <Typography className="agency-dashboard__metric-detail">{strings.SUMMARY_ROLE_DENIED}</Typography>
        )}
      </CardContent>
    </Card>
  )

  const renderTreasuryWidget = () => (
    <Card className="agency-dashboard__metric agency-dashboard__metric--violet" key="treasury">
      <CardContent>
        <div className="agency-dashboard__widget-head">
          <span className="agency-dashboard__metric-icon"><KeyRoundedIcon /></span>
          {renderCustomControls('kpi', 'treasury')}
        </div>
        <Typography className="agency-dashboard__metric-label">{strings.TREASURY}<HelpIcon text={helpStrings.DASH_HELP_TREASURY} /></Typography>
        {!summaryMode ? (
          <Typography className="agency-dashboard__metric-detail">{strings.SUMMARY_ROLE_DENIED}</Typography>
        ) : blockBody(summaryBlock.status, () => void loadSummary(), (
          !cashSummary || cashSummary.openExpectedTotal === null ? (
            <>
              <Typography className="agency-dashboard__metric-detail">{strings.NO_OPEN_SESSION}</Typography>
              {(cashSummary?.accounts || []).map((account) => (
                <React.Fragment key={account.account}>
                  {!!account.lastClosedAt && (
                    <Typography className="agency-dashboard__metric-detail">
                      {`${strings.TREASURY_LAST_CLOSED}: ${formatDay(account.lastClosedAt)} — ${formatAmount(account.lastClosedAmount || 0)}`}
                    </Typography>
                  )}
                  {account.closedTodayCount > 0 && (
                    <Typography className="agency-dashboard__metric-detail">
                      {`${strings.TREASURY_CLOSED_TODAY}: ${formatAmount(account.closedTodayTotal)}`}
                    </Typography>
                  )}
                </React.Fragment>
              ))}
            </>
          ) : (
            <>
              {cashSummary.accounts.map((account) => (
                <React.Fragment key={account.account}>
                  <Typography className={`agency-dashboard__metric-detail${account.openExpected !== null && account.openExpected < 0 ? ' agency-dashboard__metric-detail--negative' : ''}`}>
                    {`${account.account === bookcarsTypes.CashAccountType.Bank ? strings.TREASURY_BANK : strings.TREASURY_CASH}: ${account.openExpected === null ? strings.NO_OPEN_SESSION : formatAmount(account.openExpected)}`}
                  </Typography>
                  {!!account.lastClosedAt && (
                    <Typography className="agency-dashboard__metric-detail">
                      {`${strings.TREASURY_LAST_CLOSED}: ${formatDay(account.lastClosedAt)} — ${formatAmount(account.lastClosedAmount || 0)}`}
                    </Typography>
                  )}
                  {account.closedTodayCount > 0 && (
                    <Typography className="agency-dashboard__metric-detail">
                      {`${strings.TREASURY_CLOSED_TODAY}: ${formatAmount(account.closedTodayTotal)}`}
                    </Typography>
                  )}
                </React.Fragment>
              ))}
              <Typography className="agency-dashboard__metric-detail">
                {`${strings.EXPECTED_BALANCE}: ${formatAmount(cashSummary.openExpectedTotal)}`}
              </Typography>
            </>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderCreditWidget = () => (
    <Card className="agency-dashboard__panel" key="credit">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{strings.CREDIT_DUE}<HelpIcon text={`${helpStrings.DASH_HELP_CREDIT} ${helpStrings.HELP_CREDIT_DUE_30D}`} /></Typography>
          <span>{renderCustomControls('attention', 'credit')}</span>
        </div>
        {!summaryMode ? (
          <div className="agency-dashboard__empty"><Typography>{strings.SUMMARY_ROLE_DENIED}</Typography></div>
        ) : blockBody(summaryBlock.status, () => void loadSummary(), (
          !creditData || creditData.due.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NOTHING_DUE}</Typography></div> : (
            <>
              <div className="agency-dashboard__booking-list">
                {creditData.due.map((row) => {
                  const overdue = row.overdueAmount > 0
                  return (
                    <div className="agency-dashboard__attention-row" key={row.carId}>
                      <span className="agency-dashboard__booking-info">
                        <strong>{row.carLabel}</strong>
                        <span>{`${strings.LENDER}: ${row.lender || '—'}`}</span>
                      </span>
                      <span className="agency-dashboard__booking-date">
                        <span>{strings.NEXT_DUE}</span>
                        <strong>{formatDay(row.nextDueDate)}</strong>
                      </span>
                      <span className="agency-dashboard__booking-date">
                        <span>{strings.INSTALMENT}</span>
                        <strong>{row.instalmentAmount !== undefined ? formatAmount(Number(row.instalmentAmount)) : '—'}</strong>
                      </span>
                      <span className="agency-dashboard__booking-date">
                        <span>{strings.REMAINING_AMOUNT}</span>
                        <strong>{row.remainingAmount !== undefined ? formatAmount(Number(row.remainingAmount)) : '—'}</strong>
                      </span>
                      {overdue && (
                        <Chip
                          size="small"
                          color="error"
                          label={`${strings.CREDIT_OVERDUE}: ${formatAmount(row.overdueAmount)} · ${row.overdueDays} ${strings.CREDIT_OVERDUE_DAYS}`}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
              <Typography className="agency-dashboard__panel-copy">{`${strings.CREDIT_TOTAL_LABEL}: ${formatAmount(creditData.total)}`}</Typography>
            </>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderDocumentsWidget = () => (
    <Card className="agency-dashboard__panel" key="documents">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.EXPIRING_DOCUMENTS} (${summaryMode && summaryBlock.status === 'ready' ? documentsData.total : '…'})`}</Typography>
          <span>{renderCustomControls('attention', 'documents')}</span>
        </div>
        {documentsData.usesSchedules && <Chip size="small" label={strings.INCLUDES_SCHEDULES} className="agency-dashboard__source-chip" />}
        {!summaryMode ? (
          <div className="agency-dashboard__empty"><Typography>{strings.SUMMARY_ROLE_DENIED}</Typography></div>
        ) : blockBody(summaryBlock.status, () => void loadSummary(), (
          documentsData.rows.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NOTHING_EXPIRING}</Typography></div> : (
            <div className="agency-dashboard__booking-list">
              {documentsData.rows.map((row) => (
                <div className="agency-dashboard__attention-row" key={row.key}>
                  <span className="agency-dashboard__booking-info">
                    <strong>{row.carLabel || strings.CAR_FALLBACK}</strong>
                    <span>{documentLabel(row)}</span>
                  </span>
                  <span className="agency-dashboard__booking-date">
                    <span>{strings.DUE_LABEL}</span>
                    <strong>{formatDay(row.date)}</strong>
                  </span>
                  {row.expired && <Chip size="small" color="error" label={strings.EXPIRED} />}
                </div>
              ))}
            </div>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderUpcomingWidget = () => (
    <Card className="agency-dashboard__panel" key="upcoming">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.UPCOMING_CONTRACTS} (${bookingsBlock.status === 'ready' ? upcomingCount : bookingsBlock.status === 'loading' ? '…' : '—'})`}</Typography>
          <span>{partialChip(bookingsBlock.partial)}{renderCustomControls('attention', 'upcoming')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          upcomingCount === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NO_UPCOMING}</Typography></div> : (
            <><div className="agency-dashboard__booking-list">{upcomingRows.slice(0, 5).map((b) => bookingRow(b, 'from', strings.DEPARTURE, departureChip(b)))}</div>{upcomingCount > 5 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}</>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderActiveWidget = () => (
    <Card className="agency-dashboard__panel" key="active">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.ACTIVE_CONTRACTS} (${bookingsBlock.status === 'ready' ? activeCount : bookingsBlock.status === 'loading' ? '…' : '—'})`}</Typography>
          <span>{partialChip(bookingsBlock.partial)}{renderCustomControls('attention', 'active')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          activeCount === 0 && overdueRows.length === 0 && overdueBlock.status === 'ready'
            ? <div className="agency-dashboard__empty"><Typography>{strings.NO_ACTIVE}</Typography></div> : (
              <>
                {overdueBlock.status === 'ready' && overdueRows.length > 0 && (
                  <>
                    <Typography className="agency-dashboard__panel-copy">{`${strings.PAYMENT_OVERDUE}: ${overdueRows.length}`}{overdueRows.length > 5 && <Button size="small" onClick={() => navigate('/payments')}>{strings.VIEW_ALL}</Button>}</Typography>
                    <div className="agency-dashboard__booking-list">
                      {overdueRows.slice(0, 5).map((row) => bookingRow(row.booking, 'to', strings.RETURN_LABEL, `${strings.PAYMENT_OVERDUE} · ${commonStrings.BOOKING_RENT_DUE_UNPAID.replace('{amount}', formatAmount(row.outstandingBalance))}`, 'danger'))}
                    </div>
                  </>
                )}
                {overdueBlock.status === 'error' && (
                  <span className="agency-dashboard__inline-error">{strings.BLOCK_ERROR} <Button size="small" onClick={() => void loadOverdue()}>{strings.RETRY}</Button></span>
                )}
                <div className="agency-dashboard__booking-list">{activeRows.slice(0, 5).map((b) => bookingRow(b, 'to', strings.RETURN_LABEL, departureChip(b)))}</div>
                {activeCount > 5 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}
              </>
            )
        ))}
      </CardContent>
    </Card>
  )

  const renderDeparturesWidget = () => (
    <Card className="agency-dashboard__panel" key="departures">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.DEPARTURES_TODAY} (${bookingsBlock.status === 'ready' ? departuresCount : '…'})`}</Typography>
          <span>{partialChip(bookingsBlock.partial)}{departuresCount > 10 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}{renderCustomControls('lists', 'departures')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          departuresCount === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NO_DEPARTURES}</Typography></div> : (
            <div className="agency-dashboard__booking-list">{departuresRows.slice(0, 10).map((b) => bookingRow(b, 'from', strings.DEPARTURE, departureChip(b)))}</div>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderReturnsWidget = () => (
    <Card className="agency-dashboard__panel" key="returns">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.RETURNS_TITLE} (${bookingsBlock.status === 'ready' ? returnsCount : '…'})`}</Typography>
          {bookingsBlock.status === 'ready' && (
            <Typography className="agency-dashboard__metric-detail">
              {`${strings.RETURN_OVERDUE} ${returnsOverdueCount} · ${strings.PERIOD_TODAY} ${returnsTodayCount} · ${strings.RETURNS_TOMORROW_PLUS} ${returnsTomorrowPlusCount}`}
            </Typography>
          )}
          <span>{partialChip(bookingsBlock.partial)}{returnsCount > 10 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}{renderCustomControls('lists', 'returns')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          returnsCount === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NO_RETURNS}</Typography></div> : (
            <div className="agency-dashboard__booking-list">
              {returnsRowsView.slice(0, 10).map(({ booking, overdue }) => bookingRow(booking, 'to', strings.RETURN_LABEL, overdue ? `${strings.RETURN_OVERDUE} · ${formatPlanned(booking.to)}` : departureChip(booking), overdue ? 'danger' : undefined))}
            </div>
          )
        ))}
      </CardContent>
    </Card>
  )

  const paymentChipFor = (booking: Booking) => {
    // C NEW-05 (W4b) — anchor on the stored status, the same source
    // the bookings table shows. R5: the amount side is the server
    // read-model only (outstanding incl. approved charges); absent
    // fields render unknown, never a client-computed paid claim.
    const lifecycleCompleted = booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
    if (lifecycleCompleted || booking.status === bookcarsTypes.BookingStatus.PaidInFull) {
      return <Chip size="small" label={strings.PAID_IN_FULL} className="agency-dashboard__status" />
    }
    const cash = serverCashToCollect(booking)
    if (cash === null) {
      return <Chip size="small" label="—" className="agency-dashboard__status agency-dashboard__status--muted" />
    }
    if (cash <= 0.005) {
      return <Chip size="small" label={strings.PAID_IN_FULL} className="agency-dashboard__status" />
    }
    if (booking.status === bookcarsTypes.BookingStatus.Paid) {
      // Rent paid, caution still due (server depositDue).
      return <Chip size="small" color="warning" label={strings.PARTIALLY_PAID} />
    }
    if (booking.status === bookcarsTypes.BookingStatus.Deposit) {
      // Ruling 21 Dec 2026: deposit in, rent still due — name it,
      // unless approved charges make the balance more than rent.
      const outstanding = typeof booking.outstandingBalance === 'number'
        ? booking.outstandingBalance : cash
      const rentDue = typeof booking.rentOutstanding === 'number'
        ? booking.rentOutstanding : null
      if (rentDue !== null && rentDue > 0.005 && outstanding - rentDue <= 0.005) {
        return <Chip size="small" color="warning" label={commonStrings.BOOKING_RENT_DUE_UNPAID.replace('{amount}', formatAmount(rentDue))} />
      }
      return <Chip size="small" color="warning" label={strings.UNPAID_AMOUNT.replace('{amount}', formatAmount(cash))} />
    }
    return <Chip size="small" color="error" label={strings.UNPAID_AMOUNT.replace('{amount}', formatAmount(cash))} />
  }

  const renderLatestWidget = () => (
    <Card className="agency-dashboard__panel" key="latest">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <div>
            <Typography component="h2" className="agency-dashboard__panel-title">{strings.LATEST_CONTRACTS}</Typography>
            <Typography className="agency-dashboard__panel-copy">{strings.FOLLOW_UP_COPY}</Typography>
          </div>
          <span>
            {partialChip(bookingsBlock.partial)}
            {renderCustomControls('lists', 'latest')}
            <Button endIcon={isAr ? <ArrowBackRoundedIcon /> : <ArrowForwardRoundedIcon />} onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>
          </span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          latestRows.length === 0 ? (
            <div className="agency-dashboard__empty">
              <EventAvailableRoundedIcon />
              <Typography>{strings.EMPTY_BOOKINGS}</Typography>
              {canManageBookings && <Button onClick={() => navigate('/create-booking')}>{strings.CREATE_BOOKING}</Button>}
            </div>
          ) : (
            <div className="agency-dashboard__table-wrap">
              <table className="agency-dashboard__table">
                <thead>
                  <tr>
                    <th>{strings.TABLE_CONTRACT}</th>
                    <th>{strings.TABLE_CLIENT}</th>
                    <th>{strings.TABLE_CAR}</th>
                    <th>{strings.TABLE_DATES}</th>
                    <th>{strings.TABLE_AMOUNT}</th>
                    <th>{strings.TABLE_PAYMENT}</th>
                  </tr>
                </thead>
                <tbody>
                  {latestRows.map((booking) => (
                    <tr key={booking._id} onClick={() => navigate(`/update-booking?b=${booking._id}`)}>
                      <td data-label={strings.TABLE_CONTRACT}><strong>{bookingLabel(booking)}</strong></td>
                      <td data-label={strings.TABLE_CLIENT}>{getCustomerName(booking)}</td>
                      <td data-label={strings.TABLE_CAR}>{getCarName(booking)}</td>
                      <td data-label={strings.TABLE_DATES}>{formatRange(booking.from, booking.to)}</td>
                      <td data-label={strings.TABLE_AMOUNT}>{formatAmount(rentalTotalOf(booking))}</td>
                      <td data-label={strings.TABLE_PAYMENT}>{paymentChipFor(booking)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ))}
      </CardContent>
    </Card>
  )

  // Car-Pro R2 operator resume: Flotte / Disponibles / En location /
  // Charges a payer - the four numbers the owner opens the app for,
  // each card one door to the screen that owns the work. Fleet
  // figures reuse the summary aggregate (summary mode) or the same
  // client composition the old availability widget used.
  const fleetTotal = summaryMode ? (summaryBlock.data?.fleet?.total ?? 0) : carsBlock.data.length
  const fleetAvailable = summaryMode ? (summaryBlock.data?.fleet?.available ?? 0) : availableCars
  const fleetOnRent = summaryMode ? (summaryBlock.data?.fleet?.onRent ?? 0) : onRentCars
  const fleetStatus: BlockStatus = summaryMode ? summaryBlock.status : carsBlock.status
  const resumeCard = (
    key: string,
    label: string,
    icon: React.ReactNode,
    tone: string,
    target: string,
    body: React.ReactNode,
  ) => (
    <Card
      component="button"
      type="button"
      key={key}
      data-testid={`resume-${key}`}
      className={`agency-dashboard__metric agency-dashboard__metric--${tone} agency-dashboard__resume-card`}
      onClick={() => navigate(target)}
    >
      <CardContent>
        <span className="agency-dashboard__metric-icon">{icon}</span>
        <Typography className="agency-dashboard__metric-label">{label}</Typography>
        {body}
      </CardContent>
    </Card>
  )
  const resumeBody = (status: BlockStatus, ready: React.ReactNode) => {
    if (status === 'loading') {
      return <div className="agency-dashboard__loading"><CircularProgress size={24} /></div>
    }
    if (status === 'error') {
      return <Typography className="agency-dashboard__metric-detail">{strings.BLOCK_ERROR}</Typography>
    }
    return ready
  }
  const renderResume = () => (
    <Box className="agency-dashboard__resume" role="group" aria-label={strings.RESUME_TITLE} data-testid="dashboard-resume">
      {resumeCard('fleet', strings.FLEET, <DirectionsCarRoundedIcon />, 'blue', '/cars',
        resumeBody(fleetStatus, (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{String(fleetTotal)}</Typography>
            <Typography className="agency-dashboard__metric-detail">{fleetTotal === 0 ? strings.FLEET_EMPTY : strings.FLEET_DETAIL}</Typography>
          </>
        )))}
      {resumeCard('available', strings.AVAILABLE_CARS, <EventAvailableRoundedIcon />, 'green', '/cars',
        resumeBody(fleetStatus, (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{String(fleetAvailable)}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.READY_TO_RENT}</Typography>
          </>
        )))}
      {resumeCard('on-rent', strings.ON_RENT, <KeyRoundedIcon />, 'amber', '/bookings',
        resumeBody(fleetStatus, (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{String(fleetOnRent)}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.ON_RENT_DETAIL}</Typography>
          </>
        )))}
      {!chargesBlock.denied && resumeCard('charges', strings.CHARGES_TO_PAY, <ReceiptLongRoundedIcon />, 'violet', '/maintenance',
        resumeBody(chargesBlock.status, (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{formatAmount(chargesBlock.total)}</Typography>
            <Typography className="agency-dashboard__metric-detail">
              {chargesBlock.count === 0 ? strings.CHARGES_NONE : strings.CHARGES_TO_PAY_DETAIL.replace('{count}', String(chargesBlock.count))}
            </Typography>
          </>
        )))}
    </Box>
  )

  const widgetRenderers: Record<string, () => React.ReactNode> = {
    amounts: renderAmountsWidget,
    availability: renderAvailabilityWidget,
    contracts: renderContractsWidget,
    treasury: renderTreasuryWidget,
    credit: renderCreditWidget,
    documents: renderDocumentsWidget,
    upcoming: renderUpcomingWidget,
    active: renderActiveWidget,
    departures: renderDeparturesWidget,
    returns: renderReturnsWidget,
    latest: renderLatestWidget,
  }

  const hiddenExisting = (Object.keys(DEFAULT_WIDGET_ORDER) as WidgetSection[])
    .flatMap((section) => existingWidgets[section].filter((id) => widgetPrefs.hidden.includes(id)))

  const periodButtons: { kind: PeriodKind, label: string }[] = [
    { kind: 'all', label: strings.PERIOD_ALL },
    { kind: 'today', label: strings.PERIOD_TODAY },
    { kind: 'month', label: strings.PERIOD_MONTH },
    { kind: '7', label: strings.PERIOD_7D },
    { kind: '14', label: strings.PERIOD_14D },
    { kind: '28', label: strings.PERIOD_28D },
    { kind: 'custom', label: strings.PERIOD_CUSTOM },
  ]

  return (
    <Layout strict onLoad={onLoad}>
      <div className="agency-dashboard">
        <Box className="agency-dashboard__heading">
          <div>
            <Typography component="h1" className="agency-dashboard__title">{strings.TITLE}</Typography>
            <Typography className="agency-dashboard__subtitle">{strings.SUBTITLE}</Typography>
          </div>
          <Stack direction="row" spacing={1} flexWrap="wrap" className="agency-dashboard__heading-actions">
            {canManageBookings && (
              <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => navigate('/create-booking')} className="agency-dashboard__primary-action">
                {strings.NEW_BOOKING}
              </Button>
            )}
          </Stack>
        </Box>

        {/* First-run setup banner: x/9 until auto-detected complete.
            Demoted below the action queue when today has an action
            (see hasTodayAction) - setup is not today's operation
            once the agency is trading. */}
        {setupFirst && <SetupBanner />}

        {setupFirst && renderResume()}

        {/* R15 — action queue FIRST: counts with deep links, payment
            deadlines, then departures/returns. KPIs below. */}
        <Card className="agency-dashboard__panel agency-dashboard__action-panel">
          <CardContent>
            <div className="agency-dashboard__panel-heading">
              <Typography component="h2" className="agency-dashboard__panel-title">{strings.ACTION_QUEUE}<HelpIcon text={helpStrings.DASH_HELP_QUEUE} /></Typography>
              {queue.status === 'error' && (
                <span className="agency-dashboard__inline-error">{strings.QUEUE_LOAD_ERROR} <Button size="small" onClick={() => void loadQueue(supplierIdsRef.current)}>{strings.RETRY}</Button></span>
              )}
            </div>
            <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap className="agency-dashboard__queue-actions">
              {(queue.status === 'loading' || (queue.approvals ?? 0) > 0) && (
                <Button className={queue.approvals ? undefined : 'agency-dashboard__queue-zero'} variant="outlined" color={queue.approvals ? 'warning' : 'inherit'} onClick={() => navigate('/approbations')}>{`${strings.PENDING_APPROVALS}: ${queue.status === 'loading' ? '…' : queue.approvals ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.cancels ?? 0) > 0) && (
                <Button className={queue.cancels ? undefined : 'agency-dashboard__queue-zero'} variant="outlined" color={queue.cancels ? 'warning' : 'inherit'} onClick={() => navigate('/cancel-requests')}>{`${strings.CANCEL_REQUESTS}: ${queue.status === 'loading' ? '…' : queue.cancels ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.amends ?? 0) > 0) && (
                <Button className={queue.amends ? undefined : 'agency-dashboard__queue-zero'} variant="outlined" color={queue.amends ? 'warning' : 'inherit'} onClick={() => navigate('/amend-requests')}>{`${strings.AMEND_REQUESTS}: ${queue.status === 'loading' ? '…' : queue.amends ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.refunds ?? 0) > 0) && (
                <Button className={queue.refunds ? undefined : 'agency-dashboard__queue-zero'} variant="outlined" color={queue.refunds ? 'error' : 'inherit'} onClick={() => navigate('/payments')}>{`${strings.PENDING_REFUNDS}: ${queue.status === 'loading' ? '…' : queue.refunds ?? '—'}`}</Button>
              )}
              {/* Full-SAAS 2026-12-24 (Track D): awaiting-confirmation
                  queue — staff must confirm every website reservation,
                  paid or not; it must not depend on memory. */}
              {awaitingCount > 0 && awaitingRows.length > 0 && (
                <Button variant="outlined" color="warning" onClick={() => navigate(`/update-booking?b=${awaitingRows[0]._id}`)}>{`${strings.AWAITING_CONFIRMATION}: ${awaitingCount}${bookingsBlock.partial ? '+' : ''}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.whatsapp ?? 0) > 0) && (
                <Button className={queue.whatsapp ? undefined : 'agency-dashboard__queue-zero'} variant="outlined" color={queue.whatsapp ? 'warning' : 'inherit'} onClick={() => navigate('/whatsapp-payments')}>{`${strings.PENDING_WHATSAPP}: ${queue.status === 'loading' ? '…' : queue.whatsapp ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.customers ?? 0) > 0) && (
                <Button className={queue.customers ? undefined : 'agency-dashboard__queue-zero'} variant="outlined" color={queue.customers ? 'warning' : 'inherit'} onClick={() => navigate('/clients?attention=1')}>{`${strings.CUSTOMERS_ATTENTION}: ${queue.status === 'loading' ? '…' : queue.customers ?? '—'}`}</Button>
              )}
            </Stack>
            {queue.status === 'ready' && !queue.approvals && !queue.cancels && !queue.amends && !queue.refunds && !queue.whatsapp && !queue.customers && awaitingCount === 0 && (
              <Typography color="text.secondary">{helpStrings.NO_DECISIONS_TODAY}</Typography>
            )}
            <Typography component="h3" className="agency-dashboard__panel-title agency-dashboard__panel-subtitle" sx={{ mt: 1.25 }}>{`${strings.PAYMENT_DEADLINES} (${bookingsBlock.status === 'ready' ? deadlineCount : '…'})`}</Typography>
            {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
              deadlineCount === 0
                ? <div className="agency-dashboard__empty"><Typography>{strings.NO_PAYMENT_DEADLINES}</Typography></div>
                : (
                  <>
                    <div className="agency-dashboard__booking-list">
                      {deadlineRows.slice(0, 10).map(({ booking, remaining, due }) => bookingRow(booking, 'from', strings.DEPARTURE, `${due.getTime() < Date.now() ? strings.PAYMENT_DEADLINE_PASSED : strings.DUE_BY.replace('{date}', formatDate(due))} \u00b7 ${formatAmount(remaining)}`, due.getTime() < Date.now() ? 'danger' : 'warning'))}
                    </div>
                    {deadlineCount > 10 && <Button size="small" onClick={() => navigate('/payments')}>{strings.VIEW_ALL}</Button>}
                  </>
                )
            ))}
            {awaitingCount > 0 && (
              <>
                <Typography component="h3" className="agency-dashboard__panel-title agency-dashboard__panel-subtitle" sx={{ mt: 1.25 }}>{`${strings.AWAITING_CONFIRMATION} (${awaitingCount}${bookingsBlock.partial ? '+' : ''})`}</Typography>
                <div className="agency-dashboard__booking-list">
                  {awaitingRows.slice(0, 10).map((booking) => bookingRow(booking, 'from', strings.DEPARTURE, strings.AWAITING_CONFIRMATION, 'warning'))}
                </div>
              </>
            )}
            {bookingsBlock.status === 'ready' && (
              <Typography color="text.secondary" className="agency-dashboard__tomorrow-preview" sx={{ mt: 1 }}>
                {strings.TOMORROW_PREVIEW.replace('{pickups}', String(tomorrowPickupsCount)).replace('{returns}', String(tomorrowReturnsCount))}
              </Typography>
            )}
            {/* UI compact 2026-12-26: evening closing is one small
                collapsed line by default; every item, count and
                deep link stays inside, one tap away. */}
            <details className="agency-dashboard__closing">
              <summary className="agency-dashboard__closing-summary">
                <span>{strings.CLOSING_TITLE}</span>
                <span className="agency-dashboard__closing-count" dir="ltr">{`${closingDone}/${closingItems.length}`}</span>
              </summary>
              <Stack spacing={0.25} className="agency-dashboard__closing-items">
                {closingItems.map((item) => {
                  const label = item.key === 'countDrawer' ? strings.CLOSING_COUNT_DRAWER
                    : item.key === 'linkUnlinked' ? strings.CLOSING_LINK_UNLINKED
                      : item.key === 'receivables' ? strings.CLOSING_RECEIVABLES.replace('{count}', String(item.count ?? 0))
                        : item.key === 'depositsHeld' ? strings.CLOSING_DEPOSITS_HELD.replace('{count}', String(item.count ?? 0))
                          : strings.CLOSING_TOMORROW.replace('{count}', String(item.count ?? 0))
                  const target = item.key === 'receivables' ? '/payments' : item.key === 'tomorrow' ? '/bookings' : '/caisse'
                  const mark = item.done === null ? '?' : item.done ? '\u2713' : '\u25cb'
                  return (
                    <Button key={item.key} variant="text" className={`agency-dashboard__closing-item${item.done ? ' agency-dashboard__closing-item--done' : ''}`} onClick={() => navigate(target)}>
                      <span aria-hidden="true" className="agency-dashboard__closing-mark">{mark}</span>
                      <span>{label + (item.done === null ? ' - ' + strings.CLOSING_UNKNOWN : '')}</span>
                    </Button>
                  )
                })}
              </Stack>
            </details>
          </CardContent>
        </Card>

        {!setupFirst && <SetupBanner />}

        {!setupFirst && renderResume()}

        <Box className="agency-dashboard__content">
          <div className="agency-dashboard__lists">
            {orderedVisible('lists').filter((id) => id !== 'latest').map((id) => widgetRenderers[id]())}
          </div>
        </Box>

        {hiddenExisting.length > 0 && !customizeMode && (
          <Box className="agency-dashboard__customize-bar">
            <Typography className="agency-dashboard__period-label">{strings.SECTIONS_HIDDEN.replace('{count}', String(hiddenExisting.length))}</Typography>
            <Button size="small" startIcon={<VisibilityRoundedIcon />} onClick={() => setWidgetPrefs((prefs) => ({ ...prefs, hidden: [] }))}>{strings.SHOW_ALL}</Button>
          </Box>
        )}

        {/* Lane D daily-simple: period figures, KPIs, attention and
            latest contracts are reference, not the day. One fold,
            closed by default; customize mode forces it open so the
            block controls stay reachable. Nothing removed. */}
        <details className="agency-dashboard__more" open={customizeMode ? true : undefined}>
          <summary className="agency-dashboard__closing-summary">{strings.MORE_FIGURES}</summary>
        <Box className="agency-dashboard__period-bar">
          <Typography className="agency-dashboard__period-label">{strings.PERIOD_FIGURES_ONLY}</Typography>
          <Stack direction="row" spacing={0.75} flexWrap="wrap" className="agency-dashboard__period-buttons">
            {periodButtons.map(({ kind, label }) => (
              <Button key={kind} size="small" variant={period === kind ? 'contained' : 'outlined'} onClick={() => setPeriod(kind)}>{label}</Button>
            ))}
          </Stack>
          {period === 'custom' && (
            <Stack direction="row" spacing={1}>
              <TextField size="small" type="date" label={strings.CUSTOM_FROM} value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} InputLabelProps={{ shrink: true }} />
              <TextField size="small" type="date" label={strings.CUSTOM_TO} value={customTo} onChange={(e) => setCustomTo(e.target.value)} InputLabelProps={{ shrink: true }} />
            </Stack>
          )}
        </Box>

        {customizeMode && (
          <Box className="agency-dashboard__customize-bar">
            <Button size="small" startIcon={<VisibilityRoundedIcon />} onClick={() => setWidgetPrefs(defaultPrefs())}>{strings.RESET_WIDGETS}</Button>
            {hiddenExisting.length > 0 && (
              <>
                <Typography className="agency-dashboard__period-label">{strings.HIDDEN_WIDGETS}</Typography>
                {hiddenExisting.map((id) => (
                  <Chip key={id} size="small" label={WIDGET_TITLES[id]()} onDelete={() => toggleWidgetHidden(id)} deleteIcon={<VisibilityRoundedIcon />} />
                ))}
              </>
            )}
          </Box>
        )}

        <Box className="agency-dashboard__metrics">
          {orderedVisible('kpi').map((id) => widgetRenderers[id]())}
        </Box>

        <Typography component="h2" className="agency-dashboard__section-title">{strings.ATTENTION_TITLE}</Typography>
        <Box className="agency-dashboard__attention">
          {orderedVisible('attention').map((id) => widgetRenderers[id]())}
        </Box>

        <Box className="agency-dashboard__content">
          <div className="agency-dashboard__lists">
            {orderedVisible('lists').filter((id) => id === 'latest').map((id) => widgetRenderers[id]())}
          </div>
        </Box>

        </details>

        {/* Car-Pro R2 operator: Customize is rare - one quiet door at
            the bottom, never competing with New booking in the head. */}
        <Box className="agency-dashboard__customize-foot">
          <Button size="small" variant="text" startIcon={<TuneRoundedIcon />} onClick={() => setCustomizeMode((v) => !v)}>
            {customizeMode ? strings.CUSTOMIZE_DONE : strings.CUSTOMIZE}
          </Button>
          <HelpIcon text={helpStrings.DASH_HELP_CUSTOMIZE} />
        </Box>
      </div>
    </Layout>
  )
}

export default Dashboard
