import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

const base = '/api/contract-operations'

const config = (supplierId?: string) => ({ withCredentials: true, ...(supplierId ? { params: { supplier: supplierId } } : {}) })
const withSupplier = (url: string, supplierId?: string) => (supplierId ? `${url}?supplier=${encodeURIComponent(supplierId)}` : url)

export const list = (bookingId: string, supplierId?: string) => axiosInstance.get(`${base}/${bookingId}`, config(supplierId)).then((res) => res.data as bookcarsTypes.ContractInspection[])
export const createInspection = (bookingId: string, type: 'handover' | 'return', data: bookcarsTypes.CreateContractInspectionPayload, supplierId?: string) => axiosInstance.post(withSupplier(`${base}/${bookingId}/${type}`, supplierId), data, config()).then((res) => res.data as { booking: bookcarsTypes.Booking; inspection: bookcarsTypes.ContractInspection })
export const listCharges = (bookingId: string, supplierId?: string) => axiosInstance.get(`${base}/${bookingId}/charges`, config(supplierId)).then((res) => res.data as bookcarsTypes.ContractCharge[])
export const createCharge = (bookingId: string, data: { type: bookcarsTypes.ContractChargeType; amount: number; currency?: string; reason: string; idempotencyKey?: string }, supplierId?: string) => axiosInstance.post(withSupplier(`${base}/${bookingId}/charges`, supplierId), data, config()).then((res) => res.data as bookcarsTypes.ContractCharge)
export const decideCharge = (bookingId: string, chargeId: string, decision: bookcarsTypes.ApprovalDecision, note?: string, supplierId?: string) => axiosInstance.post(withSupplier(`${base}/${bookingId}/charges/${chargeId}/decide`, supplierId), { decision, note }, config()).then((res) => res.data as bookcarsTypes.ContractCharge)
// GA-PAR-14: withStamp requests the agency stamp in the generated PDF
// (explicit opt-in per generation; absent = without stamp).
export const createSnapshot = (bookingId: string, supplierId?: string, withStamp?: boolean) => axiosInstance.post(withSupplier(`${base}/${bookingId}/snapshots`, supplierId), withStamp === undefined ? null : { withStamp }, config()).then((res) => res.data as bookcarsTypes.ContractSnapshot)
export const fetchPrintContractUrl = async (bookingId: string, supplierId?: string) => {
  const res = await axiosInstance.get(withSupplier(`${base}/${bookingId}/print-contract`, supplierId), { ...config(), responseType: 'blob' })
  return URL.createObjectURL(res.data as Blob)
}
export const listSnapshots = (bookingId: string, supplierId?: string) => axiosInstance.get(withSupplier(`${base}/${bookingId}/snapshots`, supplierId), config()).then((res) => res.data as bookcarsTypes.ContractSnapshot[])
export const complete = (bookingId: string, supplierId?: string, depositSettlement?: bookcarsTypes.DepositSettlement, closeWithBalanceReason?: string, depositDisposition?: { kind: string, reason: string }, overpaidDisposition?: { action: string, reason: string }) => {
  // GH-06 — the close-with-balance reason rides in the same POST body
  // the backend's complete() already reads (closeWithBalanceReason,
  // 1–1000 chars when a balance remains). Sent only when non-empty.
  // R13-LIFE-07 — the explicit deposit disposition rides the same way
  // (returned-outside-system or waived, with a reason); only sent when
  // the operator chose one — never a silent default.
  const body: Record<string, unknown> = {}
  if (depositSettlement) {
    body.depositSettlement = depositSettlement
  }
  if (closeWithBalanceReason) {
    body.closeWithBalanceReason = closeWithBalanceReason
  }
  if (depositDisposition) {
    body.depositDisposition = depositDisposition
  }
  if (overpaidDisposition) {
    body.overpaidDisposition = overpaidDisposition
  }
  return axiosInstance.post(withSupplier(`${base}/${bookingId}/complete`, supplierId), Object.keys(body).length > 0 ? body : null, config()).then((res) => res.data as { booking: bookcarsTypes.Booking; receivable: { approvedCharges: number; outstandingBalance: number; overdue: boolean } })
}
export const settlementPreview = (bookingId: string, supplierId?: string) => axiosInstance.get(withSupplier(`${base}/${bookingId}/settlement-preview`, supplierId), config()).then((res) => res.data as bookcarsTypes.SettlementPreview)

const filePath = (bookingId: string, filename: string, supplierId?: string) => withSupplier(`${base}/${bookingId}/files/${encodeURIComponent(filename)}`, supplierId)

export const uploadFile = (bookingId: string, file: File, kind: 'photo' | 'signature' | 'video' = 'photo', supplierId?: string, inspectionType?: 'handover' | 'return') => {
  const data = new FormData()
  data.append('file', file)
  data.append('kind', kind)
  // R16 P2-8 — signatures are bound to their inspection type server-side.
  if (inspectionType) {
    data.append('inspectionType', inspectionType)
  }
  return axiosInstance.post(withSupplier(`${base}/${bookingId}/files`, supplierId), data, { ...config(), headers: { 'Content-Type': 'multipart/form-data' } }).then((res) => res.data as { filename: string; kind: string; inspectionType?: string })
}

// R16 P2-8 — delete a still-unreferenced upload (orphan cleanup for a
// replaced/abandoned pending signature or photo).
export const deleteFile = (bookingId: string, filename: string, supplierId?: string) =>
  axiosInstance.delete(filePath(bookingId, filename, supplierId), config()).then((res) => res.data)

export const getFileUrl = (bookingId: string, filename: string, supplierId?: string) => `${axiosInstance.defaults.baseURL}${filePath(bookingId, filename, supplierId)}`

// Fetches a private contract file through the authenticated axios instance and returns a blob URL.
export const fetchFileUrl = async (bookingId: string, filename: string, supplierId?: string) => {
  const res = await axiosInstance.get(filePath(bookingId, filename, supplierId), { ...config(), responseType: 'blob' })
  return URL.createObjectURL(res.data as Blob)
}

export const getSnapshotUrl = (bookingId: string, filename: string, supplierId?: string) => `${axiosInstance.defaults.baseURL}${withSupplier(`${base}/${bookingId}/snapshots/${encodeURIComponent(filename)}`, supplierId)}`

// Fetches the private snapshot PDF through the authenticated axios instance and returns a blob URL.
export const fetchSnapshotUrl = async (bookingId: string, filename: string, supplierId?: string) => {
  const res = await axiosInstance.get(withSupplier(`${base}/${bookingId}/snapshots/${encodeURIComponent(filename)}`, supplierId), { ...config(), responseType: 'blob' })
  return URL.createObjectURL(res.data as Blob)
}

export const issueInspectionUploadLink = (bookingId: string, type: 'handover' | 'return', supplierId?: string) =>
  axiosInstance.post(withSupplier(`${base}/${bookingId}/inspection-upload-link`, supplierId), { type }, config()).then((res) => res.data as bookcarsTypes.InspectionUploadLinkResponse)

export const revokeInspectionUploadLink = (bookingId: string, supplierId?: string) =>
  axiosInstance.post(withSupplier(`${base}/${bookingId}/inspection-upload-link/revoke`, supplierId), null, config()).then((res) => res.data)

export const listPendingInspectionMedia = (bookingId: string, supplierId?: string) =>
  axiosInstance.get(`${base}/${bookingId}/inspection-media`, config(supplierId)).then((res) => res.data as { type: string, kind: 'photo' | 'video', slot?: bookcarsTypes.InspectionPhotoSlot, file: string, createdAt?: string, sizeBytes?: number, source?: string, attached?: boolean }[])

export const getInspectionProof = (bookingId: string, supplierId?: string) =>
  axiosInstance.get(`${base}/${bookingId}/inspection-proof`, config(supplierId)).then((res) => res.data as bookcarsTypes.InspectionProofState)

export const updateInspectionProof = (bookingId: string, mode: bookcarsTypes.InspectionProofMode | null, noneReason: string | undefined, supplierId?: string) =>
  axiosInstance.put(withSupplier(`${base}/${bookingId}/inspection-proof`, supplierId), { mode, noneReason }, config()).then((res) => res.data as bookcarsTypes.InspectionProofState)

export const damageReport = (bookingId: string, supplierId?: string) =>
  axiosInstance.get(`${base}/${bookingId}/damage-report`, config(supplierId)).then((res) => res.data as bookcarsTypes.VehicleDamageReport)
