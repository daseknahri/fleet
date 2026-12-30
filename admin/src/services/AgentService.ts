import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

// GA-PAR-07 — apporteur (business referrer) API. The list/get responses are
// enriched server-side with the agent's outstanding `due` and
// `rentalBrought` (declared on the shared Agent type); getOne additionally
// carries the agent's settlement history.
export type AgentWithSettlements = bookcarsTypes.Agent & {
  settlements?: bookcarsTypes.AgentSettlement[]
  // R28 #6: settlements are one bounded page with a truthful total.
  settlementsTotal?: number
  settlementsPage?: number
  settlementsSize?: number
}

// R28 (gap-hunt #6): one bounded server page {rows,total,page,size};
// keyword/active filters run server-side across every page.
export interface ListAgentsParams {
  page?: number
  size?: number
  keyword?: string
  active?: boolean
}

export const list = (
  supplier?: string,
  params: ListAgentsParams = {},
): Promise<bookcarsTypes.PagedResult<bookcarsTypes.Agent>> =>
  axiosInstance.get('/api/agents', {
    withCredentials: true,
    params: { ...(supplier ? { supplier } : {}), ...params },
  }).then((res) => res.data)

// Booking-form picker: every active agent, fetched page by page
// (each response bounded at the server page cap) so agent 101 is
// never silently missing from the picker.
export const listActivePicker = async (supplier?: string): Promise<bookcarsTypes.Agent[]> => {
  const size = 100
  const first = await list(supplier, { page: 1, size, active: true })
  const rows = [...first.rows]
  const pages = Math.ceil(first.total / size)
  for (let page = 2; page <= pages; page += 1) {
    const next = await list(supplier, { page, size, active: true })
    rows.push(...next.rows)
  }
  return rows
}

export const kpis = (supplier?: string): Promise<bookcarsTypes.AgentKpis> =>
  axiosInstance.get('/api/agents/kpis', { withCredentials: true, params: supplier ? { supplier } : undefined }).then((res) => res.data)

export const getOne = (
  id: string,
  params: { page?: number, size?: number } = {},
): Promise<AgentWithSettlements> =>
  axiosInstance.get(`/api/agents/${encodeURIComponent(id)}`, { withCredentials: true, params }).then((res) => res.data)

export const create = (data: bookcarsTypes.CreateAgentPayload): Promise<bookcarsTypes.Agent> =>
  axiosInstance.post('/api/agents', data, { withCredentials: true }).then((res) => res.data)

export const update = (id: string, data: bookcarsTypes.UpdateAgentPayload): Promise<bookcarsTypes.Agent> =>
  axiosInstance.put(`/api/agents/${encodeURIComponent(id)}`, data, { withCredentials: true }).then((res) => res.data)

export const remove = (id: string): Promise<number> =>
  axiosInstance.delete(`/api/agents/${encodeURIComponent(id)}`, { withCredentials: true }).then((res) => res.status)

export const settle = (id: string, data: bookcarsTypes.SettleAgentPayload): Promise<bookcarsTypes.SettleAgentResult> =>
  axiosInstance.post(`/api/agents/${encodeURIComponent(id)}/settle`, data, { withCredentials: true }).then((res) => res.data)
