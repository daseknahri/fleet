// Staff-side cash payments via the API (POST /api/rental-payments).
// The /payments dialog is not driven in the first suite — the API body is
// the verified contract (Payments.tsx + rentalPaymentController): booking,
// date (noon local), amount, method, purpose, direction credit, a
// random idempotencyKey, reference + note. Amounts always come from the
// server-side purpose-remaining caps, never from a hard-coded price.
import { randomUUID } from 'node:crypto'
import { Api } from './api'
import { isoDate } from './test-data'

export function cashPaymentBody(bookingId: string, amount: number, purpose: string): Record<string, unknown> {
  return {
    booking: bookingId,
    date: `${isoDate(new Date())}T12:00:00`,
    amount,
    method: 'cash',
    purpose,
    direction: 'credit',
    idempotencyKey: randomUUID(),
    reference: '',
    note: '',
  }
}

/** Pays the full remaining rent + deposit on a booking, in cash. */
export async function payBookingInFull(api: Api, bookingId: string): Promise<void> {
  for (const purpose of ['rent', 'deposit']) {
    const remaining = await api.getPurposeRemaining(bookingId, purpose)
    const amount = Number(remaining.remaining ?? 0)
    if (amount > 0) {
      await api.recordPayment(cashPaymentBody(bookingId, amount, purpose))
    }
  }
}

/**
 * Pays rent + deposit on a CONFLICTED draft (R10-A02): the payments are
 * recorded but refused 409 — the refresh reports the conflict and the
 * payment is flagged reversalRequired. Mirrors the Wave-5 Jest test
 * (r9w5DoubleBooking: payment posts, refresh reports conflict).
 */
export async function payConflictedBookingInFull(api: Api, bookingId: string): Promise<void> {
  for (const purpose of ['rent', 'deposit']) {
    const remaining = await api.getPurposeRemaining(bookingId, purpose)
    const amount = Number(remaining.remaining ?? 0)
    if (amount > 0) {
      const res = await api.recordPaymentRaw(cashPaymentBody(bookingId, amount, purpose))
      if (res.status !== 409) {
        throw new Error(`payConflictedBookingInFull: ${purpose} payment should be refused 409, got ${res.status} ${res.text}`)
      }
      const body = res.body as Record<string, unknown>
      const refresh = body.statusRefresh as Record<string, unknown> | undefined
      if (refresh?.conflict !== true || body.reversalRequired !== true) {
        throw new Error(`payConflictedBookingInFull: ${purpose} 409 without conflict/reversal flags: ${res.text}`)
      }
    }
  }
}

/** Remaining amount (rent + deposit) still due on a booking. */
export async function outstandingRemaining(api: Api, bookingId: string): Promise<number> {
  let total = 0
  for (const purpose of ['rent', 'deposit']) {
    const remaining = await api.getPurposeRemaining(bookingId, purpose)
    total += Number(remaining.remaining ?? 0)
  }
  return total
}
