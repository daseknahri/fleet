import axiosInstance from './axiosInstance'

// Autopilot 2026-12-25 — client credit ledger API (Track A backend).
export interface ClientCreditBalance {
  client: string
  currency: string
  balance: number
}

export const getClientCredit = (clientId: string, supplierId?: string) => axiosInstance
  .get(`/api/client-credits/${clientId}`, {
    withCredentials: true,
    ...(supplierId ? { params: { supplier: supplierId } } : {}),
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
