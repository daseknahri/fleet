import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// GA-PAR-13 — reminders API (scorecard #30). Reads are gated server-side
// by ReadReminders; mutations and the firing history by ManageReminders.
// R28 (gap-hunt #6): one bounded server page {rows,total,page,size}.
export interface ListRemindersParams {
  page?: number
  size?: number
  active?: boolean
  category?: bookcarsTypes.ReminderCategory
}

export const list = (
  supplier?: string,
  params: ListRemindersParams = {},
): Promise<bookcarsTypes.PagedResult<bookcarsTypes.Reminder>> =>
  axiosInstance.get('/api/reminders', {
    withCredentials: true,
    params: { ...(supplier ? { supplier } : {}), ...params },
  }).then((res) => res.data)

export const getOne = (id: string): Promise<bookcarsTypes.Reminder> =>
  axiosInstance.get(`/api/reminders/${encodeURIComponent(id)}`, { withCredentials: true }).then((res) => res.data)

export const create = (data: bookcarsTypes.CreateReminderPayload): Promise<bookcarsTypes.Reminder> =>
  axiosInstance.post('/api/reminders', data, { withCredentials: true }).then((res) => res.data)

export const update = (id: string, data: bookcarsTypes.UpdateReminderPayload): Promise<bookcarsTypes.Reminder> =>
  axiosInstance.put(`/api/reminders/${encodeURIComponent(id)}`, data, { withCredentials: true }).then((res) => res.data)

export const remove = (id: string): Promise<number> =>
  axiosInstance.delete(`/api/reminders/${encodeURIComponent(id)}`, { withCredentials: true }).then((res) => res.status)

export const firings = (
  id: string,
  params: { page?: number, size?: number } = {},
): Promise<bookcarsTypes.PagedResult<bookcarsTypes.ReminderFiring>> =>
  axiosInstance.get(`/api/reminders/${encodeURIComponent(id)}/firings`, { withCredentials: true, params }).then((res) => res.data)
