import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'
import * as UserService from './UserService'
import { fetchAllPages } from '@/utils/fetchAllPages'
import {
  applyPickerFallback,
  buildBookingPickerPayload,
  BOOKING_PICKER_PAGE_SIZE,
  type BookingPickerSearchResult,
} from '@/components/bookingPickerSearch'

/**
 * Create a Booking.
 *
 * @param {bookcarsTypes.UpsertBookingPayload} data
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const create = (data: bookcarsTypes.UpsertBookingPayload): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .post(
      '/api/create-booking',
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Update a Booking.
 *
 * @param {bookcarsTypes.UpsertBookingPayload} data
 * @returns {Promise<number>}
 */
export const update = (data: bookcarsTypes.UpsertBookingPayload): Promise<number> =>
  axiosInstance
    .put(
      '/api/update-booking',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Update a Booking status.
 *
 * @param {bookcarsTypes.UpdateStatusPayload} data
 * @returns {Promise<number>}
 */
export const updateStatus = (data: bookcarsTypes.UpdateStatusPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/update-booking-status',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Delete Bookings (purge-from-trash only, GA-PAR-22).
 *
 * The route refuses live bookings (409 NOT_TRASHED) and bookings with
 * linked payments/invoices/charges/quotes/snapshots/inspections. It is
 * called only from the Trash view; the reason is required (3–1000).
 *
 * @param {string[]} ids
 * @param {string} reason
 * @returns {Promise<number>}
 */
export const deleteBookings = (ids: string[], reason?: string): Promise<number> =>
  axiosInstance
    .post(
      '/api/delete-bookings',
      { ids, reason },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Trash Bookings (GA-PAR-22).
 *
 * @param {string[]} ids
 * @param {string} reason
 * @returns {Promise<number>}
 */
export const trashBookings = (ids: string[], reason: string): Promise<number> =>
  axiosInstance
    .post(
      '/api/trash-bookings',
      { ids, reason },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Restore Bookings (GA-PAR-22).
 *
 * @param {string[]} ids
 * @param {string} [reason]
 * @returns {Promise<number>}
 */
export const restoreBookings = (ids: string[], reason?: string): Promise<number> =>
  axiosInstance
    .post(
      '/api/restore-bookings',
      { ids, reason },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Get Trashed Bookings (GA-PAR-22).
 *
 * @param {string[]} suppliers
 * @param {string} keyword
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.Booking>>}
 */
export const getTrashedBookings = (suppliers: string[], keyword: string, page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.Booking>> =>
  axiosInstance
    .post(
      `/api/trashed-bookings/${page}/${size}/${UserService.getLanguage()}/?s=${encodeURIComponent(keyword)}`,
      { suppliers },
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Get the trash-warning figures for one Booking (GA-PAR-22, §5.7).
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.TrashWarning>}
 */
export const getBookingTrashWarning = (id: string): Promise<bookcarsTypes.TrashWarning> =>
  axiosInstance
    .get(
      `/api/bookings/${encodeURIComponent(id)}/trash-warning`,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Get a Booking by ID.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const getBooking = (id: string): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .get(
      `/api/booking/${encodeURIComponent(id)}/${UserService.getLanguage()}`,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Get Bookings.
 *
 * @param {bookcarsTypes.GetBookingsPayload} payload
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.Booking>>}
 */
export const getBookings = (payload: bookcarsTypes.GetBookingsPayload, page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.Booking>> =>
  axiosInstance
    .post(
      `/api/bookings/${page}/${size}/${UserService.getLanguage()}`,
      payload,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * R16 aggregate queue: exact dashboard queue counts + top rows in
 * one slim answer, instead of walking every booking page at
 * ~2.9 KB/row. Shape-validated like getNoShowQueue: a malformed
 * body (proxy/HTML error page with a 200, shape drift) throws, and
 * the dashboard falls back to the paged walk - it never renders a
 * guessed zero from a bad answer. 15s cap so a hung aggregate
 * settles into that fallback instead of an endless spinner.
 */
/**
 * R19 slim booking picker: paged/searchable contract rows
 * (reference, driver, car, dates, balance figures) instead of
 * walking every getBookings page at ~2.9 KB/row. Shape-validated
 * like getDashboardQueue; 15s cap.
 */
export const getBookingPicker = (payload: bookcarsTypes.BookingPickerPayload): Promise<bookcarsTypes.BookingPickerResult> =>
  axiosInstance
    .post('/api/bookings/picker', payload, { withCredentials: true, timeout: 15000 })
    .then((res) => {
      const data = res.data as bookcarsTypes.BookingPickerResult
      const valid = !!data && typeof data === 'object'
        && Array.isArray(data.rows)
        && typeof data.total === 'number'
        && typeof data.partial === 'boolean'
      if (!valid) {
        throw new Error('BOOKING_PICKER_BAD_RESPONSE')
      }
      return data
    })

/**
 * R23 server-side picker search (R23 gap-hunt #4): ONE page of slim
 * rows for the typed query (empty query = most recent page), sent
 * as the picker endpoint's `query` param. This replaces walking
 * the whole slim book (1,000-row pages to a 20,000 ceiling) on
 * every Payments/Invoices load. On any picker failure the heavy
 * R14 getBookings walk still answers - the picker never renders a
 * guessed empty list - but LOUDLY: console.warn here, fallback=true
 * in the result, and a visible notice in the Autocomplete. A
 * broken picker endpoint must read as an error, not "dialogs got
 * slow".
 */
export type BookingPickerFetchResult = BookingPickerSearchResult<bookcarsTypes.Booking>

const pickerFallbackLabel = (booking: bookcarsTypes.Booking): string => {
  const driver = booking.driver && typeof booking.driver !== 'string'
    ? `${booking.driver.fullName || ''} ${booking.driver.email || ''} ${booking.driver.phone || ''}`
    : ''
  const car = booking.car && typeof booking.car !== 'string'
    ? `${booking.car.name || ''} ${booking.car.licensePlate || ''}`
    : ''
  return `${booking.reference || ''} ${car} ${driver}`
}

export const searchBookingPicker = async (
  suppliers: string[],
  statuses: bookcarsTypes.BookingStatus[],
  query: string,
  size: number = BOOKING_PICKER_PAGE_SIZE,
): Promise<BookingPickerFetchResult> => {
  try {
    const result = await getBookingPicker(
      buildBookingPickerPayload(suppliers, statuses, query, size) as bookcarsTypes.BookingPickerPayload,
    )
    return { rows: result.rows, total: result.total, partial: result.partial, fallback: false }
  } catch (error) {
    console.warn('[booking-picker] slim picker search failed, falling back to the heavy getBookings walk', error)
    const walked = await fetchAllPages(
      (page, pageSize) => getBookings({ suppliers, statuses }, page, pageSize),
    )
    return applyPickerFallback(walked.rows, query, size, walked.partial, pickerFallbackLabel)
  }
}

/**
 * Walk every slim picker page (1,000/page, 20-page ceiling past
 * which partial=true honestly). Kept for callers that truly need
 * the whole book; the Payments/Invoices pickers use
 * searchBookingPicker instead. Fallback is loud + flagged, same
 * rule as searchBookingPicker - never silent.
 */
export const fetchBookingPickerAll = async (
  suppliers: string[],
  statuses: bookcarsTypes.BookingStatus[],
): Promise<BookingPickerFetchResult> => {
  try {
    const rows: bookcarsTypes.Booking[] = []
    const seen = new Set<string>()
    let total = 0
    let partial = false
    for (let page = 1; page <= 20; page += 1) {
      // Sequential on purpose (2-CPU VPS), same rule as fetchAllPages.
      const result = await getBookingPicker({ suppliers, statuses, page, size: 1000 })
      total = result.total
      for (const row of result.rows) {
        const id = row._id ? String(row._id) : ''
        if (id && seen.has(id)) {
          continue
        }
        if (id) {
          seen.add(id)
        }
        rows.push(row)
      }
      partial = total > rows.length
      if (!result.partial || result.rows.length === 0) {
        break
      }
    }
    return { rows, total, partial, fallback: false }
  } catch (error) {
    console.warn('[booking-picker] slim picker walk failed, falling back to the heavy getBookings walk', error)
    const fallback = await fetchAllPages(
      (page, size) => getBookings({ suppliers, statuses }, page, size),
    )
    return { rows: fallback.rows, total: fallback.total, partial: fallback.partial, fallback: true }
  }
}
export const getDashboardQueue = (suppliers: string[]): Promise<bookcarsTypes.DashboardQueue> =>
  axiosInstance
    .post('/api/dashboard/queue', { suppliers }, { withCredentials: true, timeout: 15000 })
    .then((res) => {
      const data = res.data as bookcarsTypes.DashboardQueue
      const section = (value: unknown) => !!value && typeof value === 'object'
        && typeof (value as { count?: unknown }).count === 'number'
        && Array.isArray((value as { rows?: unknown }).rows)
      const valid = !!data && typeof data === 'object'
        && section(data.upcoming) && section(data.active)
        && section(data.departures) && section(data.awaiting)
        && section(data.returns) && section(data.deadlines)
        && typeof data.returns?.overdue === 'number'
        && typeof data.returns?.today === 'number'
        && typeof data.returns?.tomorrowPlus === 'number'
        && Array.isArray(data.latest?.rows)
        && typeof data.tomorrow?.pickups === 'number'
        && typeof data.tomorrow?.returns === 'number'
        && typeof data.depositsHeldCount === 'number'
        && Array.isArray(data.onRentCarIds)
      if (!valid) {
        throw new Error('DASHBOARD_QUEUE_BAD_RESPONSE')
      }
      return data
    })

/**
 * Calendar truth endpoint 22 Dec 2026: lightweight scheduler
 * projection for one visible window (overlap, Casablanca wall
 * days), with exact totals + honest truncation flags and
 * maintenance due in the window. Deleted car/driver/supplier
 * bookings stay visible (null sub-documents + raw *Id fields).
 */
export const getCalendarBookings = (payload: bookcarsTypes.CalendarBookingsPayload): Promise<bookcarsTypes.CalendarBookingsResult> =>
  axiosInstance
    .post(
      '/api/calendar-bookings',
      payload,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * GA-PAR-11: Amend / extend a Booking (contract amendment workflow).
 *
 * @param {string} id
 * @param {bookcarsTypes.AmendBookingPayload} data
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const amend = (id: string, data: bookcarsTypes.AmendBookingPayload): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/amend`,
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * GA-PAR-12: Issue a shareable online-signing link for a Booking.
 * The response carries the only live copy of the capability token —
 * it is never persisted in any booking payload.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.SigningLinkResponse>}
 */
export const issueSigningLink = (id: string): Promise<bookcarsTypes.SigningLinkResponse> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/signing-link`,
      {},
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * F3 / W1 #1 — staff cancel of a Booking (reason + explicit refund
 * decision). The refund amount is never auto-decided: full refunds
 * everything collected, none keeps it, manual leaves the refund to
 * staff in the provider dashboard.
 *
 * @param {string} id
 * @param {bookcarsTypes.CancelBookingPayload} data
 * @returns {Promise<{ booking: bookcarsTypes.Booking, refund: { decision: bookcarsTypes.CancelRefundDecision, status: bookcarsTypes.CancelRefundStatus, rentPaid?: number, depositPaid?: number, refundedRent: number, refundedDeposit: number, refundProviderReferences: string[] } }>}
 */
export const cancelBookingStaff = (id: string, data: bookcarsTypes.CancelBookingPayload): Promise<{ booking: bookcarsTypes.Booking, refund: { decision: bookcarsTypes.CancelRefundDecision, status: bookcarsTypes.CancelRefundStatus, rentPaid?: number, depositPaid?: number, refundedRent: number, refundedDeposit: number, refundProviderReferences: string[], wireRefundPending?: boolean } }> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/cancel`,
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * F3 / W1 #9 — the cancel-request queue: pending customer cancel
 * requests with the amounts at stake.
 *
 * @param {string[]} suppliers
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.CancelRequestRow>>}
 */
/** R18 — mark a pending manual refund done (Owner/Manager, DecideRefunds). */
export const markManualRefundDone = (id: string, refundedAmount: number): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .post(`/api/bookings/${encodeURIComponent(id)}/mark-manual-refund-done`, { refundedAmount }, { withCredentials: true })
    .then((res) => res.data)

export const getCancelRequests = (suppliers: string[], page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.CancelRequestRow>> =>
  axiosInstance
    .post(
      `/api/cancel-requests/${page}/${size}/${UserService.getLanguage()}`,
      { suppliers },
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * F3 / W1 #9 — decide a customer cancel request (approve executes the
 * staff cancel; deny clears the flag).
 *
 * @param {string} id
 * @param {bookcarsTypes.DecideCancelRequestPayload} data
 * @returns {Promise<bookcarsTypes.Booking | { booking: bookcarsTypes.Booking, refund: { decision: bookcarsTypes.CancelRefundDecision, status: bookcarsTypes.CancelRefundStatus, rentPaid?: number, depositPaid?: number, refundedRent: number, refundedDeposit: number, refundProviderReferences: string[] } }>}
 */
export const decideCancelRequest = (id: string, data: bookcarsTypes.DecideCancelRequestPayload): Promise<bookcarsTypes.Booking | { booking: bookcarsTypes.Booking, refund: { decision: bookcarsTypes.CancelRefundDecision, status: bookcarsTypes.CancelRefundStatus, rentPaid?: number, depositPaid?: number, refundedRent: number, refundedDeposit: number, refundProviderReferences: string[], wireRefundPending?: boolean } }> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/decide-cancel-request`,
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * R10-C16 — the amend-request queue: pending customer amend requests
 * with the requested dates / locations resolved in the queue language.
 *
 * @param {string[]} suppliers
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.AmendRequestRow>>}
 */
export const getAmendRequests = (suppliers: string[], page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.AmendRequestRow>> =>
  axiosInstance
    .post(
      `/api/amend-requests/${page}/${size}/${UserService.getLanguage()}`,
      { suppliers },
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * R10-C16 — decide a customer amend request (approve executes the
 * stored request through the existing amend handler; deny clears
 * the flag).
 *
 * @param {string} id
 * @param {bookcarsTypes.DecideAmendRequestPayload} data
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const decideAmendRequest = (id: string, data: bookcarsTypes.DecideAmendRequestPayload): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/decide-amend-request`,
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Wave 2.3 — the refund plan for one booking, computed and shown BEFORE
 * a staff cancel is confirmed: amounts at stake, the per-method split,
 * whether approvals are required, and whether a cash/bank session is
 * open for the refund legs.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.RefundPlan>}
 */
export const getRefundPlan = (id: string): Promise<bookcarsTypes.RefundPlan> =>
  axiosInstance
    .get(
      `/api/bookings/${encodeURIComponent(id)}/refund-plan`,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Wave 2.1 — staff confirmation of a pay-later hold (Owner/Manager
 * only, enforced server-side). Lifecycle Draft → Confirmed, the hold
 * window is cleared, confirmedBy/confirmedAt are stamped and the
 * customer is notified.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const confirmReservation = (id: string): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/confirm-reservation`,
      {},
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * R2-B02 - re-send the confirmation email for this booking.
 *
 * @param {string} id
 * @returns {Promise<{ sent: boolean }>}
 */
export const resendConfirmation = (id: string): Promise<{ sent: boolean }> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/resend-confirmation`,
      {},
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * GH-02 / Wave 3.1 — mark a booking as no-show from the receivables
 * action column (F4 / W1 #7: Draft/Confirmed, unpaid, pickup passed;
 * the server enforces every guard and 409s otherwise). The booking
 * is cancelled and the car freed; no refund or fee is decided here.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const markNoShow = (id: string): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/mark-no-show`,
      {},
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Wave 2.1 — the "confirmed, unpaid" watchlist: Confirmed holds with
 * an outstanding balance, plus legacy Reserved rows (which still need
 * confirming).
 *
 * @param {string[]} suppliers
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.ConfirmedUnpaidRow>>}
 */
export const getConfirmedUnpaid = (suppliers: string[], page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.ConfirmedUnpaidRow>> =>
  axiosInstance
    .post(
      `/api/confirmed-unpaid-bookings/${page}/${size}/${UserService.getLanguage()}`,
      { suppliers },
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * GA-PAR-12: Revoke every outstanding signing link for a Booking
 * (server-side nonce rotation).
 *
 * @param {string} id
 * @returns {Promise<number>}
 */
export const revokeSigningLink = (id: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/signing-link/revoke`,
      {},
      { withCredentials: true }
    )
    .then((res) => res.status)

// User rulings 18 Dec 2026: breakdown close+link, held-money settle,
// no-show staff call + alert queue.
export const breakdown = (id: string, data: { reason?: string, confirmMidnightTimes?: boolean, replacement?: { car: string, from: Date, to: Date, pickupLocation?: string, dropOffLocation?: string } }): Promise<{ booking: bookcarsTypes.Booking, replacement: bookcarsTypes.Booking | null }> =>
  axiosInstance.post(`/api/bookings/${id}/breakdown`, data, { withCredentials: true }).then((res) => res.data)

export const settleBreakdown = (id: string): Promise<bookcarsTypes.Booking> =>
  axiosInstance.post(`/api/bookings/${id}/breakdown/settle`, {}, { withCredentials: true }).then((res) => res.data)

export const noShowCall = (id: string, outcome: 'wontShow' | 'noAnswer' | 'coming'): Promise<bookcarsTypes.Booking> =>
  axiosInstance.post(`/api/bookings/${id}/no-show-call`, { outcome }, { withCredentials: true }).then((res) => res.data)

export interface NoShowQueueRow { booking: bookcarsTypes.Booking, cancelAfter: string, phase: string }

// No-show queue (22 Dec 2026 hardening): a hung or malformed response
// must settle as an error the caller can show with a retry, never as
// an endless "Please wait...". 15s cap (below the 30s instance cap),
// caller abort signal, and response-shape validation: a non-array
// body (proxy/HTML error page with a 200, shape drift) throws, and
// malformed rows are dropped instead of crashing the render.
export const getNoShowQueue = (signal?: AbortSignal, supplierId?: string): Promise<NoShowQueueRow[]> =>
  axiosInstance
    // 22 Dec 2026 400 fix: a platform admin must name the agency
    // (Wave 2.11 selector) or the route refuses 400 'Agency is
    // required' — the booking's supplier is that agency. Staff /
    // supplier callers are scoped by membership server-side and the
    // selector is ignored for them.
    .get(`/api/no-show-queue/${UserService.getLanguage()}`, {
      withCredentials: true,
      signal,
      timeout: 15000,
      params: supplierId ? { supplier: supplierId } : undefined,
    })
    .then((res) => {
      if (!Array.isArray(res.data)) {
        throw new Error('NOSHOW_QUEUE_BAD_RESPONSE')
      }
      return (res.data as unknown[]).filter((row): row is NoShowQueueRow => {
        if (!row || typeof row !== 'object') {
          return false
        }
        const r = row as { booking?: unknown, cancelAfter?: unknown, phase?: unknown }
        return !!r.booking && typeof r.booking === 'object'
          && typeof r.cancelAfter === 'string' && typeof r.phase === 'string'
      })
    })

export const recordDamage = (id: string, data: { devisAmount: number, mechanicName?: string, excluded?: boolean, note?: string }): Promise<bookcarsTypes.Booking> =>
  axiosInstance.post(`/api/bookings/${id}/damage`, data, { withCredentials: true }).then((res) => res.data)

export const settleDamage = (id: string, released = false): Promise<bookcarsTypes.Booking> =>
  axiosInstance.post(`/api/bookings/${id}/damage/settle`, { released }, { withCredentials: true }).then((res) => res.data)

// Owner controls (19 Dec 2026): per-booking insurance/franchise/deposit
// override by Owner/Manager, reason required, audited server-side.
export interface OwnerControlPatch {
  insuranceType?: bookcarsTypes.CarInsuranceType
  franchiseAmount?: number
  franchiseReducedAmount?: number
  franchiseBuybackDailyRate?: number
  liabilityCap?: number | null
  buybackTaken?: 'none' | 'reduced' | 'zero'
  depositAmount?: number
  depositMethod?: bookcarsTypes.DepositMethod
  reason: string
}
export const updateOwnerControls = (id: string, data: OwnerControlPatch): Promise<{ booking: bookcarsTypes.Booking, warnings: string[] }> =>
  axiosInstance.post(`/api/bookings/${id}/owner-controls`, data, { withCredentials: true }).then((res) => res.data)
// P0 2026-12-18 — return alerts (agency-shared) + contact/call log.
export interface ReturnAlertRow {
  _id: string
  bookingId: string
  reference: string
  stage: 'tomorrow' | 'returnDay' | 'late'
  status: 'open' | 'acked' | 'snoozed'
  returnAt: string
  snoozeUntil?: string
  car?: string
  clientName?: string
  clientPhone?: string
  outstandingBalance: number
  depositDue: number
  cashToCollect: number
  currency?: string
  contactLog: Array<{ at: string, channel: string, outcome: string, note?: string }>
}

export const getReturnAlerts = (): Promise<{ alerts: ReturnAlertRow[], counts: { total: number, tomorrow: number, returnDay: number, late: number } }> =>
  axiosInstance.get('/api/return-alerts', { withCredentials: true }).then((res) => res.data)

export const ackReturnAlert = (bookingId: string, outcome: string): Promise<unknown> =>
  axiosInstance.post(`/api/bookings/${encodeURIComponent(bookingId)}/return-alert/ack`, { outcome }, { withCredentials: true }).then((res) => res.data)

export const snoozeReturnAlert = (bookingId: string, minutes = 60): Promise<unknown> =>
  axiosInstance.post(`/api/bookings/${encodeURIComponent(bookingId)}/return-alert/snooze`, { minutes }, { withCredentials: true }).then((res) => res.data)

export const contactLogReturnAlert = (bookingId: string, channel: string, outcome: string, note?: string): Promise<unknown> =>
  axiosInstance.post(`/api/bookings/${encodeURIComponent(bookingId)}/return-alert/contact-log`, { channel, outcome, note }, { withCredentials: true }).then((res) => res.data)

export const contactLogBooking = (bookingId: string, channel: string, outcome: string, context = 'confirm-queue'): Promise<unknown> =>
  axiosInstance.post(`/api/bookings/${encodeURIComponent(bookingId)}/contact-log`, { channel, outcome, context }, { withCredentials: true }).then((res) => res.data)
