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
import * as CashService from '@/services/CashService'
import * as MaintenanceScheduleService from '@/services/MaintenanceScheduleService'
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
 * - Bookings/cars are fetched at a 1,000-row page; a full page sets a
 *   partial-data flag shown on every card derived from that source.
 *   Payments / cash / schedules list endpoints are unpaged.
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
 */

const PAGE_SIZE = 1000
const statuses = Object.values(BookingStatus)

type BlockStatus = 'loading' | 'ready' | 'error'

interface ListBlock<T> {
  status: BlockStatus
  data: T[]
  partial: boolean
}

interface CashBlock {
  status: BlockStatus
  sessions: bookcarsTypes.CashSession[]
  movements: Record<string, bookcarsTypes.CashMovement[]>
  movementErrors: Record<string, boolean>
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

const carLabel = (car: Car) => (car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name)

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

  useEffect(() => {
    agencySupplierRef.current = agencyPermissions?.supplier || null
    permissionsRef.current = agencyPermissions
  }, [agencyPermissions])

  const widgetDenied = (permission: (typeof AgencyPermission)[keyof typeof AgencyPermission]) => {
    const perms = permissionsRef.current
    return !isAdminRef.current && !!perms?.loaded && !perms.can(permission)
  }

  const [bookingsBlock, setBookingsBlock] = useState<ListBlock<Booking>>(emptyListBlock)
  const [carsBlock, setCarsBlock] = useState<ListBlock<Car>>(emptyListBlock)
  const [paymentsBlock, setPaymentsBlock] = useState<ListBlock<bookcarsTypes.RentalPayment>>(emptyListBlock)
  const [schedulesBlock, setSchedulesBlock] = useState<ListBlock<bookcarsTypes.MaintenanceSchedule>>(emptyListBlock)
  const [cashBlock, setCashBlock] = useState<CashBlock>({ status: 'loading', sessions: [], movements: {}, movementErrors: {} })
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

  const loadBookings = useCallback(async (supplierIds: string[]) => {
    setBookingsBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const result = await BookingService.getBookings({ suppliers: supplierIds, statuses }, 1, PAGE_SIZE)
      const rows = result?.[0]?.resultData || []
      setBookingsBlock({ status: 'ready', data: rows, partial: rows.length >= PAGE_SIZE })
    } catch (error) {
      setBookingsBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  const loadCars = useCallback(async (supplierIds: string[]) => {
    setCarsBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const result = await CarService.getCars('', {
        suppliers: supplierIds,
        includeAlreadyBookedCars: true,
        includeComingSoonCars: true,
      }, 1, PAGE_SIZE)
      const rows = result?.[0]?.resultData || []
      setCarsBlock({ status: 'ready', data: rows, partial: rows.length >= PAGE_SIZE })
    } catch (error) {
      setCarsBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  const loadPayments = useCallback(async () => {
    if (widgetDenied(AgencyPermission.ReadPayments)) {
      setPaymentsBlock({ status: 'ready', data: [], partial: false })
      return
    }
    setPaymentsBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const rows = await RentalPaymentService.list()
      setPaymentsBlock({ status: 'ready', data: (Array.isArray(rows) ? rows : rows.rows) || [], partial: false })
    } catch (error) {
      setPaymentsBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  const loadSchedules = useCallback(async () => {
    if (widgetDenied(AgencyPermission.ReadExpenses) && widgetDenied(AgencyPermission.ReadFleet)) {
      setSchedulesBlock({ status: 'ready', data: [], partial: false })
      return
    }
    setSchedulesBlock((b) => ({ ...b, status: 'loading' }))
    try {
      const rows = await MaintenanceScheduleService.list()
      setSchedulesBlock({ status: 'ready', data: rows || [], partial: false })
    } catch (error) {
      setSchedulesBlock((b) => ({ ...b, status: 'error' }))
      helper.error(error)
    }
  }, [])

  const loadCash = useCallback(async () => {
    if (widgetDenied(AgencyPermission.ReadCash)) {
      setCashBlock({ status: 'ready', sessions: [], movements: {}, movementErrors: {} })
      return
    }
    setCashBlock((b) => ({ ...b, status: 'loading' }))
    try {
      // Backend agency scoping decides the supplier for agency users;
      // platform Admin keeps its unscoped reporting view (no flattening
      // list is built here). CashJournal uses the same convention.
      const scope = isAdminRef.current ? undefined : (agencySupplierRef.current || undefined)
      const sessions = await CashService.listSessions(scope)
      const open = (sessions || []).filter((s) => s.status === bookcarsTypes.CashSessionStatus.Open)
      const movements: Record<string, bookcarsTypes.CashMovement[]> = {}
      const movementErrors: Record<string, boolean> = {}
      await Promise.all(open.map(async (session) => {
        if (!session._id) return
        try {
          movements[session._id] = await CashService.movements(session._id, scope)
        } catch {
          movementErrors[session._id] = true
        }
      }))
      setCashBlock({ status: 'ready', sessions: sessions || [], movements, movementErrors })
    } catch (error) {
      setCashBlock((b) => ({ ...b, status: 'error' }))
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
        : ApprovalService.list(),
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
      approvals: approvals.status === 'fulfilled' ? approvals.value.filter((a) => a.status === bookcarsTypes.ApprovalDecision.Pending).length : null,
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
      setPaymentsBlock((b) => ({ ...b, status: 'error' }))
      setSchedulesBlock((b) => ({ ...b, status: 'error' }))
      setCashBlock((b) => ({ ...b, status: 'error' }))
      setOverdueBlock((b) => ({ ...b, status: 'error' }))
      setChargesBlock((b) => ({ ...b, status: 'error' }))
      return
    }
    setUser(u)
    userRef.current = u
    isAdminRef.current = helper.admin(u)
    // Staff: wait for the permission list before widget loads (the
    // effect below fires them); owner/admin hold every permission.
    if (u.type !== bookcarsTypes.UserType.Staff || permissionsRef.current?.loaded) {
      permLoadsDoneRef.current = true
      void loadPayments()
      void loadSchedules()
      void loadCash()
      void loadOverdue()
      void loadCharges()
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
  }, [loadBookings, loadCars, loadPayments, loadSchedules, loadCash, loadOverdue, loadCharges, loadQueue])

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
    void loadPayments()
    void loadSchedules()
    void loadCash()
    void loadOverdue()
    void loadCharges()
    void loadQueue(supplierIdsRef.current)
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
  const range = useMemo(() => periodRangeFor(period, customFrom, customTo), [period, customFrom, customTo])

  // P0 2026-12-18 BookingMoney on the dashboard: rent + charge credits
  // (cash-paid and deposit-kept) reduce the balance; deposit held is
  // tracked separately so remaining = outstanding + depositDue.
  const postedByPurpose = useMemo(() => {
    const rent = new Map<string, number>()
    const charge = new Map<string, number>()
    const deposit = new Map<string, number>()
    // B2 — Charge credits kept from the deposit, apart from
    // ChargeCash: only the kept leg reduces the caution still held.
    const depositKept = new Map<string, number>()
    for (const payment of paymentsBlock.data) {
      if (payment.status && payment.status !== bookcarsTypes.RentalPaymentStatus.Posted) continue
      const purpose = payment.purpose || bookcarsTypes.RentalPaymentPurpose.Rent
      const bookingId = typeof payment.booking === 'string' ? payment.booking : payment.booking?._id
      if (!bookingId) continue
      const signed = payment.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -Number(payment.amount || 0) : Number(payment.amount || 0)
      const map = purpose === bookcarsTypes.RentalPaymentPurpose.Deposit ? deposit
        : purpose === bookcarsTypes.RentalPaymentPurpose.Charge || purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash ? charge : rent
      map.set(bookingId, round2((map.get(bookingId) || 0) + signed))
      if (purpose === bookcarsTypes.RentalPaymentPurpose.Charge) {
        depositKept.set(bookingId, round2((depositKept.get(bookingId) || 0) + signed))
      }
    }
    return { rent, charge, deposit, depositKept }
  }, [paymentsBlock.data])
  const postedRentByBooking = postedByPurpose.rent
  const bookingMoneyRemaining = useCallback((booking: Booking) => {
    const id = booking._id || ''
    const outstanding = Math.max(0, rentalTotalOf(booking)
      - (postedByPurpose.rent.get(id) || 0) - (postedByPurpose.charge.get(id) || 0))
    // B2 — same deposit truth as the server derivation: after
    // settlement the net Deposit leg equals the kept amount, so
    // refundable - net would tell staff to collect the returned
    // caution again. Settled/disposed/completed/cancelled owe no
    // deposit; cash to collect is then the rent balance only.
    const depositTerminal = Boolean(booking.depositSettlement || booking.depositDisposition)
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
    const depositDue = depositTerminal
      ? 0
      : Math.max(0, Number(booking.financialSnapshot?.depositAmount || 0) - (postedByPurpose.deposit.get(id) || 0))
    return { outstanding, depositDue, cashToCollect: round2(outstanding + depositDue) }
  }, [postedByPurpose])

  // F8 / W5 D2 — the overdue list is the F6 endpoint's rows (shared
  // definition, charges included, overdue per the shared due rule).
  // It is NOT derived from the capped bookings page or from posted
  // rent alone.
  const overdueRows = useMemo(
    () => (overdueBlock.data?.rows || []).filter((row) => row.overdue),
    [overdueBlock.data],
  )

  const liveBookings = useMemo(() => bookingsBlock.data.filter((b) => !isExcluded(b)), [bookingsBlock.data])

  const periodBookings = useMemo(() => {
    if (!range) return liveBookings
    return liveBookings.filter((b) => getBookingDate(b, 'from') <= range.end && getBookingDate(b, 'to') >= range.start)
  }, [liveBookings, range])

  const periodAmounts = useMemo(() => {
    let total = 0
    let collected = 0
    let remaining = 0
    for (const booking of periodBookings) {
      const rentalTotal = rentalTotalOf(booking)
      total = round2(total + rentalTotal)
      collected = round2(collected + (postedRentByBooking.get(booking._id || '') || 0))
      remaining = round2(remaining + bookingMoneyRemaining(booking).cashToCollect)
    }
    return { total, collected, remaining }
  }, [periodBookings, postedRentByBooking, bookingMoneyRemaining])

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
    const ids = new Set<string>()
    for (const booking of liveBookings) {
      if (isCompleted(booking) || getBookingDate(booking, 'from') > now || getBookingDate(booking, 'to') < now) continue
      const carId = typeof booking.car === 'string' ? booking.car : (booking.car as Car | undefined)?._id
      if (carId) ids.add(String(carId))
    }
    return ids
  }, [liveBookings, now])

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

  // Credit due (GA-PAR-08 financing, arrears 22 Dec 2026): omitted
  // entirely when no car carries a loan (cash cars never queue).
  // The schedule runs against recorded Loan payment expenses
  // (financingPaidAmount from getCars; missing = 0 recorded), so a
  // missed instalment stays in the queue as arrears - amount and
  // days late - instead of rolling forward as if paid. Auto-debit
  // cars are assumed paid on their date. Total = arrears + what
  // falls due in the next 30 days, not one instalment per car.
  const creditData = useMemo(() => {
    const financed = carsBlock.data.filter(
      (car) => !!car.financing && car.financing.type !== bookcarsTypes.CarFinancingType.Cash,
    )
    const horizon = endOfDay(addDays(new Date(), 30)).getTime()
    const withSchedule = financed.map((car) => ({
      car,
      schedule: bookcarsHelper.financingSchedule(car.financing, new Date(), car.financingPaidAmount ?? 0),
    }))
    const due = withSchedule
      .filter(({ schedule }) => schedule.nextDueDate && schedule.nextDueDate.getTime() <= horizon)
      .sort((a, b) => a.schedule.nextDueDate!.getTime() - b.schedule.nextDueDate!.getTime())
      .map(({ car, schedule }) => ({
        ...car,
        schedule,
        financing: {
          ...car.financing,
          nextDueDate: schedule.nextDueDate,
          remainingAmount: schedule.remainingAmount ?? car.financing?.remainingAmount,
        },
      }))
    const total = round2(due.reduce((sum, car) => sum + (car.schedule.amountDueWithin30Days || 0), 0))
    return { exists: financed.length > 0, due, total }
  }, [carsBlock.data])

  // Expiring documents: per car, PAR-08 fields win; a car with no document
  // fields falls back to its maintenance schedules. Never both sources.
  const documentsData = useMemo(() => {
    const horizon = endOfDay(addDays(new Date(), 30)).getTime()
    const todayStart = startOfDay(new Date()).getTime()
    const carById = new Map<string, Car>()
    carsBlock.data.forEach((car) => { if (car._id) carById.set(car._id, car) })
    const hasDocFields = (car: Car) => !!(car.insuranceExpiryDate || car.technicalInspectionExpiryDate || car.vignetteExpiryDate)
    const anyDocFields = carsBlock.data.some(hasDocFields)
    type DocRow = { key: string, carLabel: string, docLabel: string, date: Date, expired: boolean, fromSchedule: boolean }
    const rows: DocRow[] = []
    for (const car of carsBlock.data) {
      if (!hasDocFields(car)) continue
      const fields: [string, Date | string | undefined][] = [
        [strings.DOC_INSURANCE, car.insuranceExpiryDate as Date | string | undefined],
        [strings.DOC_INSPECTION, car.technicalInspectionExpiryDate as Date | string | undefined],
        [strings.DOC_VIGNETTE, car.vignetteExpiryDate as Date | string | undefined],
      ]
      for (const [label, value] of fields) {
        if (!value) continue
        const date = new Date(value)
        if (date.getTime() <= horizon) {
          rows.push({ key: `${car._id}-${label}`, carLabel: carLabel(car), docLabel: label, date, expired: date.getTime() < todayStart, fromSchedule: false })
        }
      }
    }
    let usesSchedules = false
    if (schedulesBlock.status === 'ready') {
      for (const schedule of schedulesBlock.data) {
        const carId = typeof schedule.car === 'string' ? schedule.car : schedule.car?._id
        const car = carId ? carById.get(carId) : undefined
        // Cars with PAR-08 fields are field-sourced only. A schedule whose
        // car is outside the fetched fleet is treated as field-less.
        if (car && hasDocFields(car)) continue
        if (schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) continue
        // GAP-MAINT-P0-1 — a km-only schedule has no due date and does
        // not belong in a date-sorted expiry list.
        if (!schedule.nextDueDate) continue
        const date = new Date(schedule.nextDueDate)
        if (date.getTime() > horizon) continue
        const scheduleCarLabel = car ? carLabel(car) : (typeof schedule.car === 'object' && schedule.car ? schedule.car.name : strings.CAR_FALLBACK)
        rows.push({
          key: `schedule-${schedule._id}`,
          carLabel: scheduleCarLabel,
          docLabel: `${strings.SCHEDULE_SOURCE} · ${schedule.title}`,
          date,
          expired: date.getTime() < todayStart,
          fromSchedule: true,
        })
        usesSchedules = true
      }
    }
    rows.sort((a, b) => Number(b.expired) - Number(a.expired) || a.date.getTime() - b.date.getTime())
    const exists = carsBlock.status === 'ready' && (anyDocFields || schedulesBlock.status === 'ready')
    return { exists, rows, usesSchedules, anyDocFields }
  }, [carsBlock, schedulesBlock])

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
  // today with rent still outstanding (posted-rent math, same
  // definition as the departure chip; the overdue endpoint remains
  // the money authority on Payments).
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
        remaining: bookingMoneyRemaining(booking).cashToCollect,
        due: dueOf(booking) as Date,
      }))
      .filter((row) => row.remaining > 0.005)
      .sort((a, b) => a.due.getTime() - b.due.getTime())
  }, [liveBookings, bookingMoneyRemaining])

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

  const openCashSessions = useMemo(() => cashBlock.sessions
    .filter((s) => s.status === bookcarsTypes.CashSessionStatus.Open)
    .sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime()), [cashBlock.sessions])

  // F8 / W5 D5 — closed sessions: the last closed session per account
  // and today's closed totals (counted balance at close). The
  // sessions list itself is already unpaged (legacy full array), so
  // no server change was needed for the closed side.
  // Fullproc-D 2026-12-25 - Today queue + evening closing, derived
  // only from blocks already loaded (no new endpoint, no invented
  // figures): awaiting list, tomorrow preview, closing checklist.
  // Unlinked payments are not loaded on the dashboard, so that item
  // stays unknown (null) and points at the cash journal.
  const awaitingList = useMemo(
    () => (bookingsBlock.status === 'ready' ? awaitingConfirmation(liveBookings) : []),
    [bookingsBlock.status, liveBookings],
  )
  const tomorrowQueue = useMemo(() => buildTodayQueue(liveBookings), [liveBookings])
  const closingItems = useMemo(() => closingChecklist({
    cashSessionOpen: cashBlock.status === 'ready' ? openCashSessions.length > 0 : null,
    unlinkedCount: null,
    receivablesToday: paymentDeadlines.length,
    tomorrowPickups: tomorrowQueue.tomorrowPickups.length,
    // B2 — count cautions still refundable-held (net Deposit minus
    // kept Charge credits), never a settled/disposed/completed one.
    depositsHeldCount: liveBookings.filter((b) => !isCompleted(b)
      && !b.depositSettlement && !b.depositDisposition
      && b.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled
      && ((postedByPurpose.deposit.get(b._id || '') || 0) - Math.max(0, postedByPurpose.depositKept.get(b._id || '') || 0)) > 0.005).length,
  }), [cashBlock.status, openCashSessions, paymentDeadlines, tomorrowQueue, liveBookings, postedByPurpose])
  // UI compact 2026-12-26: summary count for the collapsed
  // evening-closing line. Unknown (null) is never counted as done.
  const closingDone = closingItems.filter((item) => item.done === true).length

  const closedCashSessions = useMemo(() => cashBlock.sessions
    .filter((s) => s.status === bookcarsTypes.CashSessionStatus.Closed)
    .sort((a, b) => new Date(b.closedAt || b.openedAt).getTime() - new Date(a.closedAt || a.openedAt).getTime()), [cashBlock.sessions])

  const closedTodayByAccount = useMemo(() => {
    const todayStart = startOfDay(new Date()).getTime()
    const todayEnd = endOfDay(new Date()).getTime()
    const totals: Record<string, { total: number, count: number }> = {}
    for (const session of closedCashSessions) {
      const closedAt = session.closedAt ? new Date(session.closedAt).getTime() : NaN
      if (Number.isNaN(closedAt) || closedAt < todayStart || closedAt > todayEnd) continue
      const amount = Number(session.countedClosingBalance ?? session.expectedClosingBalance ?? 0)
      const entry = totals[session.account] || { total: 0, count: 0 }
      entry.total = round2(entry.total + amount)
      entry.count += 1
      totals[session.account] = entry
    }
    return totals
  }, [closedCashSessions])

  // F8 / W5 D5 — a movement load that failed renders a retry, not a
  // bare `—`: re-fetch that one session's movements only.
  const retryMovements = useCallback(async (sessionId: string) => {
    const scope = isAdminRef.current ? undefined : (agencySupplierRef.current || undefined)
    try {
      const movements = await CashService.movements(sessionId, scope)
      setCashBlock((b) => ({
        ...b,
        movements: { ...b.movements, [sessionId]: movements || [] },
        movementErrors: { ...b.movementErrors, [sessionId]: false },
      }))
    } catch (error) {
      setCashBlock((b) => ({ ...b, movementErrors: { ...b.movementErrors, [sessionId]: true } }))
      helper.error(error)
    }
  }, [])

  const treasuryExpected = useCallback((session: bookcarsTypes.CashSession): number | null => {
    if (session.expectedClosingBalance !== undefined && session.expectedClosingBalance !== null) {
      return Number(session.expectedClosingBalance)
    }
    if (!session._id || cashBlock.movementErrors[session._id]) return null
    const movements = cashBlock.movements[session._id]
    if (!movements) return null
    const confirmed = movements.filter((m) => {
      const status = (m as unknown as { status?: string }).status
      return !status || status === 'confirmed'
    })
    const delta = confirmed.reduce((sum, m) => sum + (m.direction === bookcarsTypes.CashMovementDirection.In ? Number(m.amount || 0) : -Number(m.amount || 0)), 0)
    return round2(Number(session.openingBalance || 0) + delta)
  }, [cashBlock])

  // ---- widget existence (data-driven omission) ----
  const existingWidgets: Record<WidgetSection, string[]> = {
    kpi: DEFAULT_WIDGET_ORDER.kpi,
    attention: [
      ...(carsBlock.status === 'ready' && !creditData.exists ? [] : ['credit']),
      ...(carsBlock.status === 'ready' && !documentsData.exists ? [] : ['documents']),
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
    const money = bookingMoneyRemaining(booking)
    // Ruling 21 Dec 2026 — rent unpaid at handover (deposit collected)
    // is named as rent due with its amount in every queue, not folded
    // into a generic unpaid total. rentOutstanding is the server
    // read-model; the local money math is the fallback.
    const rentDue = typeof booking.rentOutstanding === 'number' ? booking.rentOutstanding : money.outstanding
    const paid = money.cashToCollect <= 0.005 || booking.status === bookcarsTypes.BookingStatus.PaidInFull
    if (paid) return `${confirmed ? strings.CONFIRMED : strings.UNCONFIRMED} · ${strings.PAID}`
    if (rentDue > 0.005) return `${confirmed ? strings.CONFIRMED : strings.UNCONFIRMED} · ${commonStrings.BOOKING_RENT_DUE_UNPAID.replace('{amount}', formatAmount(rentDue))}`
    return `${confirmed ? strings.CONFIRMED : strings.UNCONFIRMED} · ${strings.UNPAID_AMOUNT.replace('{amount}', formatAmount(money.cashToCollect))}`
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
            <Typography className="agency-dashboard__metric-detail">{`${strings.COLLECTED}: ${formatAmount(summaryBlock.data?.collected || 0)}`}</Typography>
            {!!summaryBlock.data?.trashedCollected && (
              <Typography className="agency-dashboard__metric-detail">{strings.TRASHED_EXCLUDED.replace('{amount}', formatAmount(summaryBlock.data.trashedCollected))}</Typography>
            )}
            <Typography className="agency-dashboard__metric-detail">{`${strings.REMAINING}: ${formatAmount(summaryBlock.data?.remaining || 0)}`}</Typography>
            {overdueBlock.status === 'ready' && (
              <Typography className="agency-dashboard__metric-detail">{`${strings.OVERDUE_TOTAL}: ${formatAmount(overdueBlock.data?.overdueTotal || 0)}`}</Typography>
            )}
          </>
        )) : blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          <>
            <Tooltip title={strings.AMOUNTS_TOOLTIP}>
              <Typography component="p" className="agency-dashboard__metric-value">{formatAmount(periodAmounts.total)}</Typography>
            </Tooltip>
            {paymentsBlock.status === 'loading' ? <Typography className="agency-dashboard__metric-detail">…</Typography>
              : paymentsBlock.status === 'error' ? (
                <span className="agency-dashboard__inline-error">{strings.BLOCK_ERROR} <Button size="small" onClick={() => void loadPayments()}>{strings.RETRY}</Button></span>
              ) : (
                <>
                  <Typography className="agency-dashboard__metric-detail">{`${strings.COLLECTED}: ${formatAmount(periodAmounts.collected)}`}</Typography>
                  <Typography className="agency-dashboard__metric-detail">{`${strings.REMAINING}: ${formatAmount(periodAmounts.remaining)}`}</Typography>
                  {overdueBlock.status === 'ready' && (
                    <Typography className="agency-dashboard__metric-detail">{`${strings.OVERDUE_TOTAL}: ${formatAmount(overdueBlock.data?.overdueTotal || 0)}`}</Typography>
                  )}
                </>
              )}
            {partialChip(bookingsBlock.partial)}
          </>
        ))}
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
            <Typography component="p" className="agency-dashboard__metric-value">{`${summaryBlock.data?.fleet?.available ?? 0} / ${summaryBlock.data?.fleet?.total ?? 0}`}</Typography>
            <Typography className="agency-dashboard__metric-detail">{`${summaryBlock.data?.fleet?.onRent ?? 0} ${strings.ON_RENT}`}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.READY_TO_RENT}</Typography>
          </>
        )) : blockBody(carsBlock.status, () => void loadCars(supplierIdsRef.current), (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{`${availableCars} / ${carsBlock.data.length}`}</Typography>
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
        )) : blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          <>
            <Typography component="p" className="agency-dashboard__metric-value">{String(periodBookings.length)}</Typography>
            <Typography className="agency-dashboard__metric-detail">{strings.PERIOD_CONTRACTS_DETAIL}</Typography>
            {partialChip(bookingsBlock.partial)}
          </>
        ))}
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
        {blockBody(cashBlock.status, () => void loadCash(), (
          openCashSessions.length === 0 ? (
            <Typography className="agency-dashboard__metric-detail">{strings.NO_OPEN_SESSION}</Typography>
          ) : (
            <>
              {[bookcarsTypes.CashAccountType.Cash, bookcarsTypes.CashAccountType.Bank].map((account) => {
                const session = openCashSessions.find((s) => s.account === account)
                const expected = session ? treasuryExpected(session) : null
                const lastClosed = closedCashSessions.find((s) => s.account === account)
                const closedToday = closedTodayByAccount[account]
                return (
                  <React.Fragment key={account}>
                    <Typography className={`agency-dashboard__metric-detail${expected !== null && expected < 0 ? ' agency-dashboard__metric-detail--negative' : ''}`}>
                      {`${account === bookcarsTypes.CashAccountType.Bank ? strings.TREASURY_BANK : strings.TREASURY_CASH}: ${session ? (expected === null ? '—' : formatAmount(expected)) : strings.NO_OPEN_SESSION}`}
                    </Typography>
                    {session && session._id && expected === null && cashBlock.movementErrors[session._id] && (
                      <Button size="small" onClick={() => void retryMovements(session._id as string)}>{strings.RETRY}</Button>
                    )}
                    {lastClosed && (
                      <Typography className="agency-dashboard__metric-detail">
                        {`${strings.TREASURY_LAST_CLOSED}: ${formatDay(lastClosed.closedAt || lastClosed.openedAt)} — ${formatAmount(Number(lastClosed.countedClosingBalance ?? lastClosed.expectedClosingBalance ?? 0))}`}
                      </Typography>
                    )}
                    {closedToday && closedToday.count > 0 && (
                      <Typography className="agency-dashboard__metric-detail">
                        {`${strings.TREASURY_CLOSED_TODAY}: ${formatAmount(closedToday.total)}`}
                      </Typography>
                    )}
                  </React.Fragment>
                )
              })}
              {(() => {
                const expectedValues = openCashSessions.map((session) => treasuryExpected(session))
                const allKnown = expectedValues.length > 0 && expectedValues.every((value) => value !== null)
                const total = allKnown ? round2(expectedValues.reduce((sum, value) => sum + (value || 0), 0)) : null
                return (
                  <Typography className="agency-dashboard__metric-detail">
                    {total !== null ? `${strings.EXPECTED_BALANCE}: ${formatAmount(total)}` : `${strings.EXPECTED_BALANCE}: —`}
                  </Typography>
                )
              })()}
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
          <span>{partialChip(carsBlock.partial)}{renderCustomControls('attention', 'credit')}</span>
        </div>
        {blockBody(carsBlock.status, () => void loadCars(supplierIdsRef.current), (
          creditData.due.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NOTHING_DUE}</Typography></div> : (
            <>
              <div className="agency-dashboard__booking-list">
                {creditData.due.map((car) => {
                  const overdue = (car.schedule.overdueAmount || 0) > 0
                  return (
                    <div className="agency-dashboard__attention-row" key={car._id}>
                      <span className="agency-dashboard__booking-info">
                        <strong>{carLabel(car)}</strong>
                        <span>{`${strings.LENDER}: ${car.financing?.lender || '—'}`}</span>
                      </span>
                      <span className="agency-dashboard__booking-date">
                        <span>{strings.NEXT_DUE}</span>
                        <strong>{formatDay(car.financing!.nextDueDate!)}</strong>
                      </span>
                      <span className="agency-dashboard__booking-date">
                        <span>{strings.INSTALMENT}</span>
                        <strong>{car.financing?.instalmentAmount !== undefined ? formatAmount(Number(car.financing.instalmentAmount)) : '—'}</strong>
                      </span>
                      <span className="agency-dashboard__booking-date">
                        <span>{strings.REMAINING_AMOUNT}</span>
                        <strong>{car.financing?.remainingAmount !== undefined ? formatAmount(Number(car.financing.remainingAmount)) : '—'}</strong>
                      </span>
                      {overdue && (
                        <Chip
                          size="small"
                          color="error"
                          label={`${strings.CREDIT_OVERDUE}: ${formatAmount(car.schedule.overdueAmount || 0)} · ${car.schedule.overdueDays || 0} ${strings.CREDIT_OVERDUE_DAYS}`}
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
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.EXPIRING_DOCUMENTS} (${documentsData.rows.length})`}</Typography>
          {summaryMode && summaryBlock.status === 'ready' && (
            <Typography className="agency-dashboard__metric-detail">{`${summaryBlock.data?.documentsExpiring ?? 0} ${strings.EXPIRING_TOTAL}`}</Typography>
          )}
          <span>{partialChip(carsBlock.partial || schedulesBlock.partial)}{renderCustomControls('attention', 'documents')}</span>
        </div>
        {documentsData.usesSchedules && <Chip size="small" label={strings.INCLUDES_SCHEDULES} className="agency-dashboard__source-chip" />}
        {blockBody(carsBlock.status, () => void loadCars(supplierIdsRef.current), (
          documentsData.rows.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NOTHING_EXPIRING}</Typography></div> : (
            <div className="agency-dashboard__booking-list">
              {documentsData.rows.slice(0, 10).map((row) => (
                <div className="agency-dashboard__attention-row" key={row.key}>
                  <span className="agency-dashboard__booking-info">
                    <strong>{row.carLabel}</strong>
                    <span>{row.docLabel}</span>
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
        {schedulesBlock.status === 'error' && documentsData.anyDocFields && (
          <span className="agency-dashboard__inline-error">{strings.BLOCK_ERROR} <Button size="small" onClick={() => void loadSchedules()}>{strings.RETRY}</Button></span>
        )}
      </CardContent>
    </Card>
  )

  const renderUpcomingWidget = () => (
    <Card className="agency-dashboard__panel" key="upcoming">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.UPCOMING_CONTRACTS} (${bookingsBlock.status === 'ready' ? upcomingBookings.length : bookingsBlock.status === 'loading' ? '…' : '—'})`}</Typography>
          <span>{partialChip(bookingsBlock.partial)}{renderCustomControls('attention', 'upcoming')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          upcomingBookings.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NO_UPCOMING}</Typography></div> : (
            <><div className="agency-dashboard__booking-list">{upcomingBookings.slice(0, 5).map((b) => bookingRow(b, 'from', strings.DEPARTURE, departureChip(b)))}</div>{upcomingBookings.length > 5 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}</>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderActiveWidget = () => (
    <Card className="agency-dashboard__panel" key="active">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.ACTIVE_CONTRACTS} (${bookingsBlock.status === 'ready' ? activeBookings.length : bookingsBlock.status === 'loading' ? '…' : '—'})`}</Typography>
          <span>{partialChip(bookingsBlock.partial)}{renderCustomControls('attention', 'active')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          activeBookings.length === 0 && overdueRows.length === 0 && overdueBlock.status === 'ready'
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
                <div className="agency-dashboard__booking-list">{activeBookings.slice(0, 5).map((b) => bookingRow(b, 'to', strings.RETURN_LABEL, departureChip(b)))}</div>
                {activeBookings.length > 5 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}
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
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.DEPARTURES_TODAY} (${bookingsBlock.status === 'ready' ? departuresToday.length : '…'})`}</Typography>
          <span>{partialChip(bookingsBlock.partial)}{departuresToday.length > 10 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}{renderCustomControls('lists', 'departures')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          departuresToday.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NO_DEPARTURES}</Typography></div> : (
            <div className="agency-dashboard__booking-list">{departuresToday.slice(0, 10).map((b) => bookingRow(b, 'from', strings.DEPARTURE, departureChip(b)))}</div>
          )
        ))}
      </CardContent>
    </Card>
  )

  const renderReturnsWidget = () => (
    <Card className="agency-dashboard__panel" key="returns">
      <CardContent>
        <div className="agency-dashboard__panel-heading">
          <Typography component="h2" className="agency-dashboard__panel-title">{`${strings.RETURNS_TITLE} (${bookingsBlock.status === 'ready' ? returnsList.length : '…'})`}</Typography>
          {bookingsBlock.status === 'ready' && (
            <Typography className="agency-dashboard__metric-detail">
              {`${strings.RETURN_OVERDUE} ${returnsList.filter((r) => r.overdue).length} · ${strings.PERIOD_TODAY} ${returnsList.filter((r) => !r.overdue && getBookingDate(r.booking, 'to') < endOfDay(new Date()).getTime()).length} · ${strings.RETURNS_TOMORROW_PLUS} ${returnsList.filter((r) => !r.overdue && getBookingDate(r.booking, 'to') >= endOfDay(new Date()).getTime()).length}`}
            </Typography>
          )}
          <span>{partialChip(bookingsBlock.partial)}{returnsList.length > 10 && <Button size="small" onClick={() => navigate('/bookings')}>{strings.VIEW_ALL}</Button>}{renderCustomControls('lists', 'returns')}</span>
        </div>
        {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
          returnsList.length === 0 ? <div className="agency-dashboard__empty"><Typography>{strings.NO_RETURNS}</Typography></div> : (
            <div className="agency-dashboard__booking-list">
              {returnsList.slice(0, 10).map(({ booking, overdue }) => bookingRow(booking, 'to', strings.RETURN_LABEL, overdue ? `${strings.RETURN_OVERDUE} · ${formatPlanned(booking.to)}` : departureChip(booking), overdue ? 'danger' : undefined))}
            </div>
          )
        ))}
      </CardContent>
    </Card>
  )

  const paymentChipFor = (booking: Booking) => {
    if (paymentsBlock.status !== 'ready') return <Chip size="small" label={paymentsBlock.status === 'loading' ? '…' : '—'} className="agency-dashboard__status agency-dashboard__status--muted" />
    // C NEW-05 (W4b) — anchor on the stored status, the same source the
    // bookings table shows. The posted-rent math is only the fallback:
    // it cannot see deposit settlements or the Completed lifecycle, so
    // it used to call a fully-paid contract Partial.
    const lifecycleCompleted = booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
    const depositDue = booking.status === bookcarsTypes.BookingStatus.Paid
      && !booking.depositSettlement
      && !booking.depositDisposition
      && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled
      && !lifecycleCompleted
      && Number(booking.financialSnapshot?.depositAmount || 0) > Number(booking.depositPaid || 0)
    if (lifecycleCompleted || booking.status === bookcarsTypes.BookingStatus.PaidInFull) {
      return <Chip size="small" label={strings.PAID_IN_FULL} className="agency-dashboard__status" />
    }
    if (booking.status === bookcarsTypes.BookingStatus.Paid) {
      return depositDue
        ? <Chip size="small" color="warning" label={strings.PARTIALLY_PAID} />
        : <Chip size="small" label={strings.PAID_IN_FULL} className="agency-dashboard__status" />
    }
    if (booking.status === bookcarsTypes.BookingStatus.Deposit) {
      // Ruling 21 Dec 2026: deposit in, rent still due — name it.
      const rentDue = typeof booking.rentOutstanding === 'number' ? booking.rentOutstanding : bookingMoneyRemaining(booking).outstanding
      return rentDue > 0.005
        ? <Chip size="small" color="warning" label={commonStrings.BOOKING_RENT_DUE_UNPAID.replace('{amount}', formatAmount(rentDue))} />
        : <Chip size="small" color="warning" label={strings.PARTIALLY_PAID} />
    }
    const posted = postedRentByBooking.get(booking._id || '') || 0
    const total = rentalTotalOf(booking)
    if (total > 0 && posted >= total - 0.005) return <Chip size="small" label={strings.PAID_IN_FULL} className="agency-dashboard__status" />
    if (posted > 0.005) return <Chip size="small" color="warning" label={strings.PARTIALLY_PAID} />
    return <Chip size="small" color="error" label={strings.UNPAID} />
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
          latestBookings.length === 0 ? (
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
                  {latestBookings.map((booking) => (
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
      {resumeCard('available', strings.AVAILABLE_CARS, <EventAvailableRoundedIcon />, 'mint', '/cars',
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

        {/* First-run setup banner: x/9 until auto-detected complete. */}
        <SetupBanner />

        {renderResume()}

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
                <Button className={queue.approvals ? undefined : 'agency-dashboard__queue-zero'} variant={queue.approvals ? 'contained' : 'outlined'} color={queue.approvals ? 'warning' : 'inherit'} onClick={() => navigate('/approbations')}>{`${strings.PENDING_APPROVALS}: ${queue.status === 'loading' ? '…' : queue.approvals ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.cancels ?? 0) > 0) && (
                <Button className={queue.cancels ? undefined : 'agency-dashboard__queue-zero'} variant={queue.cancels ? 'contained' : 'outlined'} color={queue.cancels ? 'warning' : 'inherit'} onClick={() => navigate('/cancel-requests')}>{`${strings.CANCEL_REQUESTS}: ${queue.status === 'loading' ? '…' : queue.cancels ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.amends ?? 0) > 0) && (
                <Button className={queue.amends ? undefined : 'agency-dashboard__queue-zero'} variant={queue.amends ? 'contained' : 'outlined'} color={queue.amends ? 'warning' : 'inherit'} onClick={() => navigate('/amend-requests')}>{`${strings.AMEND_REQUESTS}: ${queue.status === 'loading' ? '…' : queue.amends ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.refunds ?? 0) > 0) && (
                <Button className={queue.refunds ? undefined : 'agency-dashboard__queue-zero'} variant={queue.refunds ? 'contained' : 'outlined'} color={queue.refunds ? 'error' : 'inherit'} onClick={() => navigate('/payments')}>{`${strings.PENDING_REFUNDS}: ${queue.status === 'loading' ? '…' : queue.refunds ?? '—'}`}</Button>
              )}
              {/* Full-SAAS 2026-12-24 (Track D): awaiting-confirmation
                  queue — staff must confirm every website reservation,
                  paid or not; it must not depend on memory. */}
              {awaitingList.length > 0 && (
                <Button variant="contained" color="warning" onClick={() => navigate(`/update-booking?b=${awaitingList[0]._id}`)}>{`${strings.AWAITING_CONFIRMATION}: ${awaitingList.length}${bookingsBlock.partial ? '+' : ''}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.whatsapp ?? 0) > 0) && (
                <Button className={queue.whatsapp ? undefined : 'agency-dashboard__queue-zero'} variant={queue.whatsapp ? 'contained' : 'outlined'} color={queue.whatsapp ? 'warning' : 'inherit'} onClick={() => navigate('/whatsapp-payments')}>{`${strings.PENDING_WHATSAPP}: ${queue.status === 'loading' ? '…' : queue.whatsapp ?? '—'}`}</Button>
              )}
              {(queue.status === 'loading' || (queue.customers ?? 0) > 0) && (
                <Button className={queue.customers ? undefined : 'agency-dashboard__queue-zero'} variant={queue.customers ? 'contained' : 'outlined'} color={queue.customers ? 'warning' : 'inherit'} onClick={() => navigate('/clients?attention=1')}>{`${strings.CUSTOMERS_ATTENTION}: ${queue.status === 'loading' ? '…' : queue.customers ?? '—'}`}</Button>
              )}
            </Stack>
            {queue.status === 'ready' && !queue.approvals && !queue.cancels && !queue.amends && !queue.refunds && !queue.whatsapp && !queue.customers && awaitingList.length === 0 && (
              <Typography color="text.secondary">{helpStrings.NO_DECISIONS_TODAY}</Typography>
            )}
            <Typography component="h3" className="agency-dashboard__panel-title agency-dashboard__panel-subtitle" sx={{ mt: 1.25 }}>{`${strings.PAYMENT_DEADLINES} (${bookingsBlock.status === 'ready' ? paymentDeadlines.length : '…'})`}</Typography>
            {blockBody(bookingsBlock.status, () => void loadBookings(supplierIdsRef.current), (
              paymentDeadlines.length === 0
                ? <div className="agency-dashboard__empty"><Typography>{strings.NO_PAYMENT_DEADLINES}</Typography></div>
                : (
                  <>
                    <div className="agency-dashboard__booking-list">
                      {paymentDeadlines.slice(0, 10).map(({ booking, remaining, due }) => bookingRow(booking, 'from', strings.DEPARTURE, `${due.getTime() < Date.now() ? strings.PAYMENT_DEADLINE_PASSED : strings.DUE_BY.replace('{date}', formatDate(due))} \u00b7 ${formatAmount(remaining)}`, due.getTime() < Date.now() ? 'danger' : 'warning'))}
                    </div>
                    {paymentDeadlines.length > 10 && <Button size="small" onClick={() => navigate('/payments')}>{strings.VIEW_ALL}</Button>}
                  </>
                )
            ))}
            {awaitingList.length > 0 && (
              <>
                <Typography component="h3" className="agency-dashboard__panel-title agency-dashboard__panel-subtitle" sx={{ mt: 1.25 }}>{`${strings.AWAITING_CONFIRMATION} (${awaitingList.length}${bookingsBlock.partial ? '+' : ''})`}</Typography>
                <div className="agency-dashboard__booking-list">
                  {awaitingList.slice(0, 10).map((booking) => bookingRow(booking, 'from', strings.DEPARTURE, strings.AWAITING_CONFIRMATION, 'warning'))}
                </div>
              </>
            )}
            {bookingsBlock.status === 'ready' && (
              <Typography color="text.secondary" className="agency-dashboard__tomorrow-preview" sx={{ mt: 1 }}>
                {strings.TOMORROW_PREVIEW.replace('{pickups}', String(tomorrowQueue.tomorrowPickups.length)).replace('{returns}', String(tomorrowQueue.tomorrowReturns.length))}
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
