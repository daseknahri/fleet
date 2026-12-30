import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// R29 (gap-hunt #5): one bounded server page {rows,total,page,size};
// the status filter is the presented (live-merged) status and runs
// server-side across every page. The Maintenance page also needs
// the complete operational set (due-now list, active count,
// ?complete= deep link), so listAll walks the bounded pages -
// every response stays bounded (R28 agent-picker pattern).
export interface ListSchedulesParams {
  page?: number
  size?: number
  status?: bookcarsTypes.MaintenanceScheduleStatus
}

export const list = (params: ListSchedulesParams = {}): Promise<bookcarsTypes.PagedResult<bookcarsTypes.MaintenanceSchedule>> => axiosInstance.get('/api/maintenance-schedules', {
  params: {
    ...(params.page ? { page: params.page } : {}),
    ...(params.size ? { size: params.size } : {}),
    ...(params.status ? { status: params.status } : {}),
  },
  withCredentials: true,
}).then((res) => res.data)

export const listAll = async (params: Omit<ListSchedulesParams, 'page' | 'size'> = {}): Promise<bookcarsTypes.MaintenanceSchedule[]> => {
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

export const create = (data: bookcarsTypes.UpsertMaintenanceSchedulePayload): Promise<bookcarsTypes.MaintenanceSchedule> => axiosInstance.post('/api/maintenance-schedules', data, { withCredentials: true }).then((res) => res.data)
export const update = (id: string, data: bookcarsTypes.UpsertMaintenanceSchedulePayload): Promise<bookcarsTypes.MaintenanceSchedule> => axiosInstance.put(`/api/maintenance-schedules/${encodeURIComponent(id)}`, data, { withCredentials: true }).then((res) => res.data)
export const remove = (id: string, reason?: string): Promise<number> => axiosInstance.delete(`/api/maintenance-schedules/${encodeURIComponent(id)}`, { data: { reason }, withCredentials: true }).then((res) => res.status)
export const completeService = (id: string, data: bookcarsTypes.CompleteServicePayload): Promise<bookcarsTypes.CompleteServiceResult> => axiosInstance.post(`/api/maintenance-schedules/${encodeURIComponent(id)}/complete-service`, data, { withCredentials: true }).then((res) => res.data)
