import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// 25 Dec 2026 (Track B) — monthly car payment + assurance + other
// recurring costs: due list, one-tap period payment (creates the
// expense + expense payment server-side), monthly cash-flow summary.
export const list = (): Promise<bookcarsTypes.RecurringObligation[]> =>
  axiosInstance.get('/api/recurring-obligations', { withCredentials: true }).then((res) => res.data)

export const create = (data: bookcarsTypes.UpsertRecurringObligationPayload): Promise<bookcarsTypes.RecurringObligation> =>
  axiosInstance.post('/api/recurring-obligations', data, { withCredentials: true }).then((res) => res.data)

export const update = (id: string, data: bookcarsTypes.UpsertRecurringObligationPayload): Promise<bookcarsTypes.RecurringObligation> =>
  axiosInstance.put(`/api/recurring-obligations/${encodeURIComponent(id)}`, data, { withCredentials: true }).then((res) => res.data)

export const deactivate = (id: string): Promise<bookcarsTypes.RecurringObligation> =>
  axiosInstance.delete(`/api/recurring-obligations/${encodeURIComponent(id)}`, { withCredentials: true }).then((res) => res.data)

// items = To pay (incl. unpaid Fixed one-offs, source 'expense');
// comingLater = every active setup's next due beyond +30 days.
export const due = (month: string): Promise<{ month: string, items: bookcarsTypes.RecurringDueItem[], comingLater: bookcarsTypes.RecurringDueItem[] }> =>
  axiosInstance.get('/api/recurring-obligations/due', { params: { month }, withCredentials: true }).then((res) => res.data)

export const recordPayment = (data: bookcarsTypes.RecordRecurringPaymentPayload): Promise<{ payment: bookcarsTypes.MaintenanceExpensePayment, expense: bookcarsTypes.MaintenanceExpense, period: string, remainingAfter: number }> =>
  axiosInstance.post('/api/recurring-obligations/record-payment', data, { withCredentials: true }).then((res) => res.data)

export const cashflow = (month: string): Promise<bookcarsTypes.CashFlowSummary> =>
  axiosInstance.get('/api/recurring-obligations/cashflow', { params: { month }, withCredentials: true }).then((res) => res.data)

// Loan amortisation import preview: parse-only, server writes nothing.
export interface LoanSchedulePreviewRow { dueDate: string; instalment: number; principal?: number; interest?: number; balanceAfter?: number }
export interface LoanSchedulePreviewWarning { code: string; detail?: string }
export interface LoanSchedulePreview { rows: LoanSchedulePreviewRow[]; warnings: LoanSchedulePreviewWarning[]; totalInstalments: number; firstDueDate?: string; lastDueDate?: string; saved: false }
export const loanImportPreview = (text: string): Promise<LoanSchedulePreview> =>
  axiosInstance.post('/api/recurring-obligations/loan-import/preview', { text }, { withCredentials: true }).then((res) => res.data)
export const loanImportPreviewPdf = (file: File): Promise<LoanSchedulePreview> => {
  const form = new FormData()
  form.append('file', file)
  return axiosInstance.post('/api/recurring-obligations/loan-import/preview', form, { withCredentials: true }).then((res) => res.data)
}
// Reviewed rows only — the owner confirms in step 3, never auto-save.
export const loanImportConfirm = (data: bookcarsTypes.LoanImportConfirmPayload): Promise<{ obligationId: string; key: string; instalments: number; pastPaidCount: number; monthlyAmount: number }> =>
  axiosInstance.post('/api/recurring-obligations/loan-import/confirm', data, { withCredentials: true }).then((res) => res.data)
// Plain loan detail read (next payment, left-to-pay, schedule).
export const loanDetail = (key: string): Promise<bookcarsTypes.LoanDetail> =>
  axiosInstance.get('/api/recurring-obligations/loan-detail', { params: { key }, withCredentials: true }).then((res) => res.data)
