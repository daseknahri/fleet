import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

export interface Approval {
  _id: string
  supplier: string
  subject: string
  subjectType: string
  // F8 / W5 A5 — the record the subject navigates to, when it exists.
  subjectUrl?: string
  // R9-22 — the human label for the subject (invoice number / booking
  // reference), resolved by the backend; the heading falls back to
  // type + amount without it, never to the raw subject id.
  subjectLabel?: string
  amount?: number
  currency?: string
  status: bookcarsTypes.ApprovalDecision
  requestedBy?: string
  requestedByName?: string
  decidedBy?: string
  decidedByName?: string
  decidedAt?: string
  reason?: string
  // R21 - structured system reason beside the English audit prose;
  // the queue renders the localized template from code + params.
  reasonCode?: string
  reasonParams?: Record<string, string | number | boolean>
  // R13-ADM-03 — the decider's note; `reason` keeps the requester's
  // justification forever.
  decisionReason?: string
  decisionReasonCode?: string
  decisionReasonParams?: Record<string, string | number | boolean>
  createdAt?: string
  updatedAt?: string
}

export interface CreateApprovalPayload {
  supplier?: string
  subject: string
  subjectType: string
  amount: number
  currency?: string
  reason?: string
}

export interface ApprovalPage extends bookcarsTypes.PagedResult<Approval> {
  // Pending count under the same scope/filters except status:
  // the queue heading stays truthful while browsing history.
  pendingTotal: number
}

export interface ListApprovalsParams {
  page?: number
  size?: number
  status?: bookcarsTypes.ApprovalDecision
  subjectType?: string
  // Platform-admin agency selector only; the backend pins staff
  // and supplier callers to their own agency regardless.
  supplier?: string
  subject?: string
}

// R27 (residual #4) - one bounded server page, pending first.
// The endpoint no longer returns the whole queue history.
export const list = (params: ListApprovalsParams = {}): Promise<ApprovalPage> => axiosInstance
  .get('/api/approvals', { params, withCredentials: true })
  .then((res) => res.data)

export const create = (data: CreateApprovalPayload): Promise<Approval> => axiosInstance
  .post('/api/approvals', data, { withCredentials: true })
  .then((res) => res.data)

export const decide = (
  id: string,
  decision: bookcarsTypes.ApprovalDecision.Approved | bookcarsTypes.ApprovalDecision.Rejected,
  reason?: string,
): Promise<Approval> => axiosInstance
  .post(`/api/approvals/${encodeURIComponent(id)}/decide`, { decision, ...(reason ? { reason } : {}) }, { withCredentials: true })
  .then((res) => res.data)
