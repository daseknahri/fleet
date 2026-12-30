import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// R29 (gap-hunt #5): one bounded server page {rows,total,page,size};
// status/stale filters run server-side across every page. The
// Maintenance page also needs the complete operational set (counts,
// expense-form picker, complete-service link), so listAll walks the
// bounded pages - every response stays bounded, nothing past page 1
// silently vanishes (R28 agent-picker pattern).
export interface ListWorkOrdersParams {
  page?: number
  size?: number
  status?: string
  stale?: boolean
}

export const list = (params: ListWorkOrdersParams = {}): Promise<bookcarsTypes.PagedResult<bookcarsTypes.MaintenanceWorkOrder>> => axiosInstance.get('/api/maintenance-work-orders', {
  params: {
    ...(params.page ? { page: params.page } : {}),
    ...(params.size ? { size: params.size } : {}),
    ...(params.status ? { status: params.status } : {}),
    ...(params.stale ? { stale: 'true' } : {}),
  },
  withCredentials: true,
}).then((res) => res.data)

export const listAll = async (params: Omit<ListWorkOrdersParams, 'page' | 'size'> = {}): Promise<bookcarsTypes.MaintenanceWorkOrder[]> => {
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

export const create = (data: bookcarsTypes.UpsertMaintenanceWorkOrderPayload): Promise<bookcarsTypes.MaintenanceWorkOrder> => axiosInstance.post('/api/maintenance-work-orders', data, { withCredentials: true }).then((res) => res.data)
export const update = (id: string, data: bookcarsTypes.UpsertMaintenanceWorkOrderPayload): Promise<bookcarsTypes.MaintenanceWorkOrder> => axiosInstance.put(`/api/maintenance-work-orders/${encodeURIComponent(id)}`, data, { withCredentials: true }).then((res) => res.data)
export const remove = (id: string, reason?: string): Promise<number> => axiosInstance.delete(`/api/maintenance-work-orders/${encodeURIComponent(id)}`, { data: { reason }, withCredentials: true }).then((res) => res.status)
