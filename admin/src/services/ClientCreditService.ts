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

export const applyClientCredit = (bookingId: string, amount: number, supplierId?: string) => axiosInstance
  .post('/api/client-credits/apply', {
    booking: bookingId,
    amount,
    idempotencyKey: `ui-credit-apply-${bookingId}-${Date.now()}`,
    ...(supplierId ? { supplier: supplierId } : {}),
  }, { withCredentials: true })
  .then((res) => res.data as { applied: number, currency: string, balance: number })
