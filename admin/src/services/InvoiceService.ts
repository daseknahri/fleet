import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// The invoice record also carries the approval fields written by the
// approvals flow (backend Invoice model); the shared Invoice type does not
// declare them yet, so the page reads them through this extension.
export type InvoiceWithApproval = bookcarsTypes.Invoice & {
  approvalDecision?: bookcarsTypes.ApprovalDecision
  approvalDecidedAt?: Date
  approvalNote?: string
}

// R31 (gap-hunt #5): one bounded server page {rows,total,page,size}
// (no page/size defaults server-side to page 1 x 50). The Invoices
// page filters/searches the whole book client-side, so listAll
// walks the bounded pages — every response stays bounded and no
// invoice past page 1 silently vanishes (work-order pattern).
export interface ListParams {
  page?: number
  size?: number
  status?: bookcarsTypes.InvoiceStatus
}

export const list = (params: ListParams = {}): Promise<bookcarsTypes.PagedResult<InvoiceWithApproval>> =>
  axiosInstance.get('/api/invoices', { params, withCredentials: true }).then((res) => res.data)

export const listAll = async (params: Omit<ListParams, 'page' | 'size'> = {}): Promise<InvoiceWithApproval[]> => {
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


export const create = (data: bookcarsTypes.CreateInvoicePayload): Promise<InvoiceWithApproval> =>
  axiosInstance.post('/api/invoices', data, { withCredentials: true }).then((res) => res.data)

export const issue = (id: string): Promise<InvoiceWithApproval> =>
  axiosInstance.post(`/api/invoices/${encodeURIComponent(id)}/issue`, {}, { withCredentials: true }).then((res) => res.data)

export const voidInvoice = (id: string, data: bookcarsTypes.VoidInvoicePayload): Promise<InvoiceWithApproval> =>
  axiosInstance.post(`/api/invoices/${encodeURIComponent(id)}/void`, data, { withCredentials: true }).then((res) => res.data)

export const recordPayment = (id: string, payment: string): Promise<InvoiceWithApproval> =>
  axiosInstance.post(`/api/invoices/${encodeURIComponent(id)}/payments`, { payment }, { withCredentials: true }).then((res) => res.data)

// F7 / W3 B-5 — unlink a payment (reason required, logged on the invoice).
export const unlinkPayment = (id: string, payment: string, reason: string): Promise<InvoiceWithApproval> =>
  axiosInstance.post(`/api/invoices/${encodeURIComponent(id)}/payments/unlink`, { payment, reason }, { withCredentials: true }).then((res) => res.data)

// F7 / W3 B-4 — record a delivery (status tracking only; sends nothing).
export const recordDelivery = (id: string, channel: bookcarsTypes.InvoiceDeliveryChannel): Promise<InvoiceWithApproval> =>
  axiosInstance.post(`/api/invoices/${encodeURIComponent(id)}/deliveries`, { channel }, { withCredentials: true }).then((res) => res.data)

export const downloadPdf = (id: string): Promise<Blob> =>
  axiosInstance.get(`/api/invoices/${encodeURIComponent(id)}/pdf`, { withCredentials: true, responseType: 'blob' }).then((res) => res.data as Blob)
