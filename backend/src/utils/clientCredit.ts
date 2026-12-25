/**
 * Full-SAAS gap hunt 2026-12-24 (Track A) — client credit ledger math.
 * Overpaid "credit" used to evaporate: disposition recorded, no
 * spendable balance. Entries are append-only (grant / apply / refund /
 * expire); balance is always derived, never stored, so it cannot drift.
 */
export type ClientCreditKind = 'grant' | 'apply' | 'refund' | 'expire'
export interface ClientCreditEntryLike {
  kind: ClientCreditKind
  amount: number
  currency?: string
}
const r2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100

export const clientCreditBalance = (entries: ClientCreditEntryLike[], currency = 'MAD'): number => {
  const cur = currency.toUpperCase()
  let bal = 0
  for (const e of entries || []) {
    if ((e.currency || 'MAD').toUpperCase() !== cur) continue
    const amt = Math.max(0, r2(Number(e.amount || 0)))
    bal = r2(bal + (e.kind === 'grant' ? amt : -amt))
  }
  return Math.max(0, bal)
}

/** How much of `requested` may be applied/refunded from the balance. */
export const creditSpendable = (balance: number, requested: number, cap?: number): number => {
  const want = Math.max(0, r2(Number(requested || 0)))
  const ceiling = cap === undefined ? Number.POSITIVE_INFINITY : Math.max(0, r2(cap))
  return r2(Math.min(Math.max(0, r2(balance)), want, ceiling))
}

/**
 * Phantom-receivable guard: once an overpayment disposition is recorded
 * (refund pending / credit granted / keep final), the overpaid amount
 * is no longer an open receivable in either direction.
 */
export const effectiveOverpaid = (
  overpaidAmount: number,
  disposition?: { action?: string, amount?: number } | null,
): number => {
  const over = Math.max(0, r2(Number(overpaidAmount || 0)))
  if (!disposition?.action) return over
  return Math.max(0, r2(over - Math.max(0, r2(Number(disposition.amount || 0)))))
}
