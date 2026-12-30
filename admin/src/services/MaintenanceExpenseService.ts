import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// R31 (gap-hunt #5): one bounded server page {rows,total,page,size}
// (no page/size defaults server-side to page 1 x 50). Surfaces that
// need the whole operational set (Maintenance counts/filters, one
// car's fixed rows) use listAll, which walks the bounded pages —
// every response stays bounded, nothing past page 1 vanishes.
export interface ListParams {
  page?: number
  size?: number
  type?: bookcarsTypes.MaintenanceExpenseType
  car?: string
  category?: string
  from?: string
  to?: string
}

export const list = (params: ListParams = {}): Promise<bookcarsTypes.PagedResult<bookcarsTypes.MaintenanceExpense>> =>
  axiosInstance
    .get('/api/maintenance-expenses', { params, withCredentials: true })
    .then((res) => res.data)

export const listAll = async (params: Omit<ListParams, 'page' | 'size'> = {}): Promise<bookcarsTypes.MaintenanceExpense[]> => {
  const size = 100
  const first = await list({ ...params, page: 1, size })
  const rows = [...first.rows]
  const pages = Math.ceil(first.total / size)
  for (let page = 2; page <= pages; page += 1) {
    // Sequential on purpose: one bounded page at a time (small VPS).
    const next = await list({ ...params, page, size })
    rows.push(...next.rows)
  }
  return rows
}


export const create = (data: bookcarsTypes.UpsertMaintenanceExpensePayload): Promise<bookcarsTypes.MaintenanceExpense> =>
  axiosInstance
    .post('/api/maintenance-expenses', data, { withCredentials: true })
    .then((res) => res.data)

export const update = (id: string, data: bookcarsTypes.UpsertMaintenanceExpensePayload, reason?: string): Promise<bookcarsTypes.MaintenanceExpense> =>
  axiosInstance
    .put(`/api/maintenance-expenses/${encodeURIComponent(id)}`, { ...data, reason }, { withCredentials: true })
    .then((res) => res.data)

export const remove = (id: string, reason?: string): Promise<number> =>
  axiosInstance
    .delete(`/api/maintenance-expenses/${encodeURIComponent(id)}`, { data: { reason }, withCredentials: true })
    .then((res) => res.status)


export const uploadReceipt = (file: File): Promise<{ filename: string }> => {
  const data = new FormData()
  data.append('file', file)
  return axiosInstance.post('/api/maintenance-expenses/receipts', data, { withCredentials: true }).then((res) => res.data)
}

export const report = (from?: string, to?: string): Promise<{ currency: string; total: number; paidTotal: number; untrackedCount: number; categories: Array<{ category: string; count: number; total: number; paidTotal: number; untracked: number; receipts: number }>; byCategory: Array<{ category: string | null; name: string | null; systemKey?: string | null; count: number; total: number; paidTotal: number; untracked: number; receipts: number }> }> =>
  axiosInstance.get('/api/maintenance-expenses/report', { params: { from, to }, withCredentials: true }).then((res) => res.data)

// F7 / W3 M-2 — record one payment against an expense (append-only;
// the server recomputes paidAmount from the payment records and, for
// cash, links a confirmed movement in the open cash session).
export const recordPayment = (id: string, data: bookcarsTypes.CreateMaintenanceExpensePaymentPayload): Promise<{ payment: bookcarsTypes.MaintenanceExpensePayment, expense: bookcarsTypes.MaintenanceExpense }> =>
  axiosInstance
    .post(`/api/maintenance-expenses/${encodeURIComponent(id)}/payments`, data, { withCredentials: true })
    .then((res) => res.data)

export const listPayments = (id: string): Promise<bookcarsTypes.MaintenanceExpensePayment[]> =>
  axiosInstance
    .get(`/api/maintenance-expenses/${encodeURIComponent(id)}/payments`, { withCredentials: true })
    .then((res) => res.data)

// GH-24 — repair path for expense payments posted unlinked: link one into
// a chosen open session, and the unlinked list the repair works from.
export const listUnlinkedPayments = (): Promise<bookcarsTypes.MaintenanceExpensePayment[]> =>
  axiosInstance
    .get('/api/maintenance-expenses/unlinked-payments', { withCredentials: true })
    .then((res) => res.data)

export const linkExpenseBankSession = (expenseId: string, paymentId: string, bankSessionId: string): Promise<{ payment: bookcarsTypes.MaintenanceExpensePayment, movement: bookcarsTypes.CashMovement }> =>
  axiosInstance
    .post(`/api/maintenance-expenses/${encodeURIComponent(expenseId)}/payments/${encodeURIComponent(paymentId)}/link-bank-session`, { bankSessionId }, { withCredentials: true })
    .then((res) => res.data)

export const linkExpenseCashSession = (expenseId: string, paymentId: string, cashSessionId: string): Promise<{ payment: bookcarsTypes.MaintenanceExpensePayment, movement: bookcarsTypes.CashMovement }> =>
  axiosInstance
    .post(`/api/maintenance-expenses/${encodeURIComponent(expenseId)}/payments/${encodeURIComponent(paymentId)}/link-cash-session`, { cashSessionId }, { withCredentials: true })
    .then((res) => res.data)

// F7 / W3 M-7 — append-only audit trail (survives a hard delete).
export const listAudit = (id: string): Promise<bookcarsTypes.MaintenanceExpenseAudit[]> =>
  axiosInstance
    .get(`/api/maintenance-expenses/${encodeURIComponent(id)}/audit`, { withCredentials: true })
    .then((res) => res.data)

// 24 Dec 2026 (Track B) — reverse one expense payment: compensating
// journal movement + audit on the server; the expense comes back with
// its recomputed paidAmount.
export const reversePayment = (expenseId: string, paymentId: string, reason: string): Promise<{ payment: bookcarsTypes.MaintenanceExpensePayment, expense: bookcarsTypes.MaintenanceExpense, movement: bookcarsTypes.CashMovement | null }> =>
  axiosInstance
    .post(`/api/maintenance-expenses/${encodeURIComponent(expenseId)}/payments/${encodeURIComponent(paymentId)}/reverse`, { reason }, { withCredentials: true })
    .then((res) => res.data)
