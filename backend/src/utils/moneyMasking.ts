/**
 * Full-SAAS gap hunt 2026-12-24 (Track C) — role money masking +
 * approval anti-splitting.
 *
 * Default ruling applied (reversible, flagged for Electri): Mechanic
 * sees no money amounts at all (their surface is cars/inspections);
 * CounterAgent sees the amounts needed to collect on a booking but not
 * agency aggregates (revenue, treasury, reports — already permission
 * gated) and not client identity documents in lists; ReadOnly is the
 * audit role and keeps read access (masking it would defeat its job).
 * Masking is server-side field removal, never UI hiding.
 */
export type MaskRole = 'owner' | 'manager' | 'counterAgent' | 'accountant' | 'mechanic' | 'readOnly' | string

export const MONEY_FIELDS = [
  'price', 'originalPrice', 'oneWayFee', 'outstandingBalance', 'depositHeld',
  'rentOutstanding', 'cashToCollect', 'paidAmount', 'total', 'subtotal',
  'taxAmount', 'heldRentAmount', 'amount', 'balance', 'revenue',
] as const

export const roleSeesMoney = (role: MaskRole | undefined): boolean => role !== 'mechanic'

/** Return a copy with money fields removed for roles that must not see them. */
export const maskMoneyForRole = <T extends Record<string, unknown>>(row: T, role: MaskRole | undefined): T => {
  if (roleSeesMoney(role) || !row || typeof row !== 'object') return row
  const copy: Record<string, unknown> = { ...row }
  for (const field of MONEY_FIELDS) {
    if (field in copy) delete copy[field]
  }
  if (copy.financialSnapshot && typeof copy.financialSnapshot === 'object') {
    const snap = { ...(copy.financialSnapshot as Record<string, unknown>) }
    for (const field of ['rentalTotal', 'depositAmount', 'amountDueNow', 'oneWayFee', 'deliveryFee', 'collectionFee']) {
      delete snap[field]
    }
    copy.financialSnapshot = snap
  }
  // Autopilot 2026-12-25: nested money survived the first mask
  // (deposit settlement, overpaid disposition, breakdown carry,
  // insurance franchise, delivery/collection fees, list read-models).
  for (const nest of ['depositSettlement', 'overpaidDisposition', 'breakdown', 'insurance', 'delivery', 'returnCollection']) {
    const value = copy[nest]
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const inner = { ...(value as Record<string, unknown>) }
      for (const field of ['keptAmount', 'returnedAmount', 'heldAmount', 'amount', 'carryOverDeposit',
        'carryOverRentCredit', 'franchiseAmount', 'franchiseReducedAmount', 'franchiseBuybackDailyRate', 'fee']) {
        delete inner[field]
      }
      copy[nest] = inner
    }
  }
  for (const field of ['depositPaid', 'rentOutstanding', 'depositDue', 'originalPrice']) {
    if (field in copy) delete copy[field]
  }
  copy.moneyMasked = true
  return copy as T
}

/**
 * Anti-splitting: approval is required when a single amount reaches
 * the threshold OR the actor's same-day aggregate (including this one)
 * reaches it. Repeated 9,999 discounts under a 10,000 threshold queue
 * from the second one. Pure; caller supplies today's prior total.
 */
export const approvalRequiredWithAggregate = (
  amountMad: number,
  priorTodayMad: number,
  thresholdMad: number,
): boolean => {
  const amount = Number(amountMad)
  if (!Number.isFinite(amount)) return true // fail closed, mirror approvalPolicy
  if (amount >= thresholdMad) return true
  const prior = Number.isFinite(priorTodayMad) ? Math.max(0, priorTodayMad) : 0
  return prior + amount >= thresholdMad && prior > 0
}

/** Casablanca calendar day key (Morocco is permanently UTC+0). */
export const casablancaDayKey = (date: Date): string => date.toISOString().slice(0, 10)
