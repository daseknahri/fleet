import axiosInstance from './axiosInstance'

// Autopilot 2026-12-25 — client credit ledger API (Track A backend).
// R32 (gap-hunt #4): entries arrive as one bounded page with the
// whole-book balance + total pinned; the panel reads the balance,
// a history view pages through entries/total.
export interface ClientCreditEntry {
  _id: string
  kind: 'grant' | 'apply' | 'refund' | 'expire'
  amount: number
  currency?: string
  reason?: string
  createdAt?: string
}

export interface ClientCreditBalance {
  client: string
  currency: string
  balance: number
  entries: ClientCreditEntry[]
  total: number
  page: number
  size: number
}

export const getClientCredit = (
  clientId: string,
  supplierId?: string,
  page = 1,
  size = 50,
) => axiosInstance
  .get(`/api/client-credits/${clientId}`, {
    withCredentials: true,
    params: { page, size, ...(supplierId ? { supplier: supplierId } : {}) },
  })
  .then((res) => res.data as ClientCreditBalance)

// 25 Dec 2026 (maint money/dup): the caller owns a stable
// fingerprint key per attempt — a Date.now() key per tap defeated
// the server dedupe and double-applied on double-tap/retry.
export const applyClientCredit = (bookingId: string, amount: number, idempotencyKey: string, supplierId?: string) => axiosInstance
  .post('/api/client-credits/apply', {
    booking: bookingId,
    amount,
    idempotencyKey,
    ...(supplierId ? { supplier: supplierId } : {}),
  }, { withCredentials: true })
  .then((res) => res.data as { applied: number, currency: string, balance: number, duplicate?: boolean })
