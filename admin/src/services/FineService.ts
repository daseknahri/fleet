import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// Car-Pro R2 (P2.1) — fines (contraventions) API client. Fines live on
// their own backend resource (/api/fines) gated by the invoices
// permissions; this service mirrors QuoteService conventions.
// R28 (gap-hunt #6): one bounded server page {rows,total,page,size}.
export interface ListFinesParams {
  page?: number
  size?: number
  status?: bookcarsTypes.FineStatus
}

export const list = (params: ListFinesParams = {}): Promise<bookcarsTypes.PagedResult<bookcarsTypes.Fine>> =>
  axiosInstance.get('/api/fines', { withCredentials: true, params }).then((res) => res.data)

export const create = (data: bookcarsTypes.CreateFinePayload): Promise<bookcarsTypes.Fine> =>
  axiosInstance.post('/api/fines', data, { withCredentials: true }).then((res) => res.data)

export const suggestions = (id: string): Promise<bookcarsTypes.FineBookingSuggestion[]> =>
  axiosInstance.get(`/api/fines/${encodeURIComponent(id)}/suggestions`, { withCredentials: true }).then((res) => res.data)

export const attach = (id: string, booking: string): Promise<bookcarsTypes.Fine> =>
  axiosInstance.post(`/api/fines/${encodeURIComponent(id)}/attach`, { booking }, { withCredentials: true }).then((res) => res.data)

export const recharge = (id: string): Promise<bookcarsTypes.Fine> =>
  axiosInstance.post(`/api/fines/${encodeURIComponent(id)}/recharge`, {}, { withCredentials: true }).then((res) => res.data)

export const markPaid = (id: string): Promise<bookcarsTypes.Fine> =>
  axiosInstance.post(`/api/fines/${encodeURIComponent(id)}/paid`, {}, { withCredentials: true }).then((res) => res.data)

export const dismiss = (id: string, reason: string): Promise<bookcarsTypes.Fine> =>
  axiosInstance.post(`/api/fines/${encodeURIComponent(id)}/dismiss`, { reason }, { withCredentials: true }).then((res) => res.data)

export const designate = (id: string, designationProof?: string): Promise<bookcarsTypes.Fine> =>
  axiosInstance.post(`/api/fines/${encodeURIComponent(id)}/designate`, { designationProof }, { withCredentials: true }).then((res) => res.data)
