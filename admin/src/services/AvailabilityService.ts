import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

export interface DateBlockPayload {
  scope: 'agency' | 'car'
  car?: string
  reason: string
  label?: string
  from: Date
  to: Date
}

export const listDateBlocks = (): Promise<bookcarsTypes.DateBlock[]> =>
  axiosInstance
    .get('/api/date-blocks', { withCredentials: true })
    .then((res) => res.data)

export const createDateBlock = (data: DateBlockPayload): Promise<bookcarsTypes.DateBlockResult> =>
  axiosInstance
    .post('/api/date-blocks', data, { withCredentials: true })
    .then((res) => res.data)

export const deleteDateBlock = (id: string): Promise<{ deleted: boolean }> =>
  axiosInstance
    .delete(`/api/date-blocks/${encodeURIComponent(id)}`, { withCredentials: true })
    .then((res) => res.data)

export const listWaitlistEntries = (): Promise<bookcarsTypes.WaitlistEntry[]> =>
  axiosInstance
    .get('/api/waitlist-entries', { withCredentials: true })
    .then((res) => res.data)

export const deleteWaitlistEntry = (id: string): Promise<{ deleted: boolean }> =>
  axiosInstance
    .delete(`/api/waitlist-entries/${encodeURIComponent(id)}`, { withCredentials: true })
    .then((res) => res.data)
