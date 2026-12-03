// API client for the specs. Takes Playwright's APIRequestContext —
// `page.request` shares the page's cookies, so calls run as the signed-in
// user of the current storage state (customer by default, admin where the
// spec overrides). All paths verified against the backend routes.
//
// Auth note: the backend's verifyToken picks the auth cookie by the
// request's Origin header (admin origin -> admin cookie, frontend origin
// -> frontend cookie, anything else -> X_ACCESS_TOKEN header). A bare
// APIRequestContext sends NO Origin, so without one every call is
// unauthenticated (403 "No token provided!"). The Api therefore sends
// the Origin of the app whose cookies it carries on every request.
import type { APIRequestContext } from '@playwright/test'
import { API_URL, ADMIN_URL, FRONTEND_URL } from './test-data'

async function mustOk(res: { ok: () => boolean; status: () => number; text: () => Promise<string> }, label: string) {
  if (!res.ok()) {
    throw new Error(`${label} failed: ${res.status()} ${await res.text()}`)
  }
}

export class Api {
  constructor(
    private request: APIRequestContext,
    private origin: string = FRONTEND_URL,
  ) {}

  private headers(): Record<string, string> {
    return { Origin: this.origin }
  }

  private async get<T>(path: string, label: string): Promise<T> {
    const res = await this.request.get(`${API_URL}${path}`, { headers: this.headers() })
    await mustOk(res, label)
    return res.json() as Promise<T>
  }

  private async post<T>(path: string, data: unknown, label: string): Promise<T> {
    const res = await this.request.post(`${API_URL}${path}`, { data, headers: this.headers() })
    await mustOk(res, label)
    return res.json() as Promise<T>
  }

  // ---- bookings ----
  async getBooking(id: string, lang = 'en') {
    return this.get<Record<string, unknown>>(`/api/booking/${id}/${lang}`, 'getBooking')
  }

  async createBooking(booking: Record<string, unknown>, additionalDriver?: Record<string, unknown>) {
    return this.post<Record<string, unknown>>('/api/create-booking', { booking, additionalDriver }, 'createBooking')
  }

  /** Raw result for endpoints the specs assert status codes on: returns
   * the status, the parsed JSON body (null when the server answered
   * plain text, e.g. a 400 validation message), AND the raw text so a
   * failure message can show what the server actually said. */
  private async rawResult(res: { status: () => number; text: () => Promise<string> }): Promise<{
    status: number
    body: Record<string, unknown> | null
    text: string
  }> {
    const text = await res.text()
    let body: Record<string, unknown> | null = null
    try {
      body = JSON.parse(text) as Record<string, unknown>
    } catch {
      // Plain-text response (validation 400s) — body stays null, text carries it.
    }
    return { status: res.status(), body, text }
  }
  async createBookingRaw(booking: Record<string, unknown>, additionalDriver?: Record<string, unknown>) {
    const res = await this.request.post(`${API_URL}/api/create-booking`, {
      data: { booking, additionalDriver },
      headers: this.headers(),
    })
    return this.rawResult(res)
  }

  /** Raw customer checkout (POST /api/checkout): same raw shape as above. */
  async checkoutRaw(payload: Record<string, unknown>) {
    const res = await this.request.post(`${API_URL}/api/checkout`, { data: payload, headers: this.headers() })
    return this.rawResult(res)
  }

  async confirmReservation(id: string) {
    return this.post<Record<string, unknown>>(`/api/bookings/${id}/confirm-reservation`, {}, 'confirmReservation')
  }

  // ---- payments ----
  async recordPayment(payload: Record<string, unknown>) {
    return this.post<Record<string, unknown>>('/api/rental-payments', payload, 'recordPayment')
  }

  /** Raw record-payment: returns status + body + text instead of
   * throwing, so specs can assert on 409 conflict refusals (a payment
   * on a conflicted booking is recorded but refused, reversalRequired). */
  async recordPaymentRaw(payload: Record<string, unknown>) {
    const res = await this.request.post(`${API_URL}/api/rental-payments`, {
      data: payload,
      headers: this.headers(),
    })
    return this.rawResult(res)
  }

  /** Remaining amount recordable for a purpose (rent/deposit/charge) on a booking. */
  async getPurposeRemaining(bookingId: string, purpose: string) {
    return this.get<Record<string, unknown>>(
      `/api/rental-payments/bookings/${bookingId}/purpose-remaining?purpose=${purpose}`,
      'getPurposeRemaining',
    )
  }

  async getOverduePayments() {
    // The endpoint returns an object { rows, paidInFullRows, totals... },
    // not a bare array — unwrap the rows the specs assert on.
    const body = await this.get<Record<string, unknown>>('/api/rental-payments/overdue', 'getOverduePayments')
    return (body.rows ?? []) as Array<Record<string, unknown>>
  }

  // ---- contract operations ----
  async handover(bookingId: string, payload: Record<string, unknown>) {
    return this.post<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/handover`,
      payload,
      'handover',
    )
  }

  /** Raw handover: returns status + body for the 409 gate assertion. */
  async handoverRaw(bookingId: string, payload: Record<string, unknown>) {
    const res = await this.request.post(`${API_URL}/api/contract-operations/${bookingId}/handover`, {
      data: payload,
      headers: this.headers(),
    })
    return this.rawResult(res)
  }

  async returnCar(bookingId: string, payload: Record<string, unknown>) {
    return this.post<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/return`,
      payload,
      'returnCar',
    )
  }

  async createCharge(bookingId: string, payload: Record<string, unknown>) {
    return this.post<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/charges`,
      payload,
      'createCharge',
    )
  }

  async decideCharge(bookingId: string, chargeId: string, decision: 'approved' | 'rejected', note?: string) {
    return this.post<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/charges/${chargeId}/decide`,
      { decision, note },
      'decideCharge',
    )
  }

  async settlementPreview(bookingId: string) {
    return this.get<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/settlement-preview`,
      'settlementPreview',
    )
  }

  /** Contract PDF snapshot — required (fresh, after the last charge
   * decision) before complete() will accept the contract. */
  async createSnapshot(bookingId: string) {
    return this.post<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/snapshots`,
      { withStamp: false },
      'createSnapshot',
    )
  }

  async completeBooking(bookingId: string, payload: Record<string, unknown>) {
    return this.post<Record<string, unknown>>(
      `/api/contract-operations/${bookingId}/complete`,
      payload,
      'completeBooking',
    )
  }

  // ---- cash sessions (ledger) ----
  /** Opens a cash session for the supplier (needed before a contract
   * completes with a cash deposit return — the settlement refuses 409
   * DEPOSIT_SETTLEMENT_NO_CASH_SESSION without one). Idempotent: a
   * 409 'already exists' just means the session is open. The admin
   * selects the agency via the supplier id; an agency user opens its
   * own. Returns the session, or null when one was already open. */
  async openCashSession(supplierId?: string) {
    const res = await this.request.post(`${API_URL}/api/cash/sessions`, {
      data: supplierId ? { supplier: supplierId } : {},
      headers: this.headers(),
    })
    if (res.status() === 409) {
      return null
    }
    await mustOk(res, 'openCashSession')
    return res.json() as Promise<Record<string, unknown>>
  }

  /** Opens the cash session for the agency that owns the booking. */
  async ensureCashSessionForBooking(bookingId: string) {
    const booking = await this.getBooking(bookingId)
    const supplier = booking.supplier as string | { _id: string } | undefined
    const supplierId = typeof supplier === 'string' ? supplier : supplier?._id
    if (!supplierId) {
      throw new Error(`ensureCashSessionForBooking: no supplier on booking ${bookingId}`)
    }
    return this.openCashSession(supplierId)
  }
  async dashboardSummary(from: string, to: string) {
    return this.get<Record<string, unknown>>(
      `/api/dashboard/summary?from=${from}&to=${to}`,
      'dashboardSummary',
    )
  }

  // ---- public search ----
  async searchCars(payload: Record<string, unknown>, page = 1, size = 10) {
    const res = await this.request.post(`${API_URL}/api/frontend-cars/${page}/${size}`, {
      data: payload,
      headers: this.headers(),
    })
    await mustOk(res, 'searchCars')
    const body = await res.json()
    // The endpoint returns [ { resultData: [...] } ] (one page object).
    if (Array.isArray(body)) {
      return ((body[0] as Record<string, unknown>)?.resultData ?? []) as Array<Record<string, unknown>>
    }
    return ((body as Record<string, unknown>).resultData ?? []) as Array<Record<string, unknown>>
  }

  // ---- pay-balance (Wave 6, R10-C02; customer-facing) ----
  async payBalanceIntent(bookingId: string) {
    const res = await this.request.post(`${API_URL}/api/bookings/${bookingId}/pay-balance-intent`, {
      // A literal null body is rejected 400 "Invalid request body" —
      // send an empty object like the UI does.
      data: {},
      headers: this.headers(),
    })
    return this.rawResult(res)
  }

  async confirmPayBalance(bookingId: string, paymentIntentId: string) {
    const res = await this.request.post(`${API_URL}/api/bookings/${bookingId}/confirm-pay-balance`, {
      data: { paymentIntentId },
      headers: this.headers(),
    })
    return this.rawResult(res)
  }

  // ---- notifications (Wave 6, R10-C03) ----
  // The list route is agency-scoped: the caller must name the
  // supplier (?supplier=), otherwise the agency middleware refuses
  // 400 "Agency is required".
  async listNotificationDeliveries(supplierId: string) {
    return this.get<Array<Record<string, unknown>>>(
      `/api/notification-deliveries?supplier=${encodeURIComponent(supplierId)}`,
      'listNotificationDeliveries',
    )
  }

  async getNotifications(userId: string, page = 0, size = 20) {
    return this.get<Array<Record<string, unknown>>>(
      `/api/notifications/${userId}/${page}/${size}`,
      'getNotifications',
    )
  }
}
