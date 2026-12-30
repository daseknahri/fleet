/**
 * Full-SAAS gap hunt 2026-12-24 (Track A) — invoice truth.
 * One money source: an issued invoice carries rent + every APPROVED
 * charge as lines; kept/returned deposit are non-revenue lines (the
 * deposit was security, never rent). Pure so the equation is testable
 * without a database: subtotal = rent + approved charges, and
 * paid + receivable + kept reconciles to totalDue.
 */
export interface InvoiceLineInput {
  kind: 'rent' | 'charge' | 'depositKept' | 'depositReturned' | 'extra' | 'promoDiscount' | 'rentalLine'
  label: string
  amount: number
  chargeId?: string
  chargeType?: string
}
export interface InvoiceTruthInput {
  rentalTotal: number
  /** R36 — booking pricing-breakdown lines (duration tiers,
   * options, fees, extras, promo). When present and summing to
   * rentalTotal they replace the single 'Rental' line, so the
   * paper shows the same named lines the customer booked. */
  pricingLines?: Array<{ kind: string, label: string, amount: number }>
  approvedCharges: Array<{ id?: string, type?: string, reason?: string, amount: number }>
  depositKept?: number
  depositReturned?: number
  rentalFrom?: Date | string | null
  rentalTo?: Date | string | null
}
const r2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100
const nonNeg = (n: number | undefined) => Math.max(0, r2(Number(n || 0)))

export const buildInvoiceLines = (input: InvoiceTruthInput) => {
  const rent = nonNeg(input.rentalTotal)
  const chargeLines: InvoiceLineInput[] = (input.approvedCharges || [])
    .filter((c) => nonNeg(c.amount) > 0)
    .map((c) => ({
      kind: 'charge' as const,
      label: (c.reason || c.type || 'Charge').slice(0, 300),
      amount: nonNeg(c.amount),
      ...(c.id ? { chargeId: String(c.id) } : {}),
      ...(c.type ? { chargeType: c.type } : {}),
    }))
  const approvedChargesTotal = r2(chargeLines.reduce((s, l) => s + l.amount, 0))
  const depositKept = nonNeg(input.depositKept)
  const depositReturned = nonNeg(input.depositReturned)
  // R36 — breakdown lines are trusted only when they reconcile to
  // the rental total to the centime; anything else falls back to
  // the single rent line (a stale/foreign breakdown can never
  // rewrite the fiscal total).
  const breakdown = (input.pricingLines || [])
    .filter((line) => line && typeof line.label === 'string' && Number.isFinite(line.amount))
  const breakdownSum = r2(breakdown.reduce((sum, line) => sum + line.amount, 0))
  const rentLines: InvoiceLineInput[] = breakdown.length > 0 && Math.abs(breakdownSum - rent) <= 0.01
    ? breakdown.map((line) => ({
      kind: (line.kind === 'extra' ? 'extra'
        : line.kind === 'promoDiscount' ? 'promoDiscount'
          : 'rentalLine') as InvoiceLineInput['kind'],
      label: line.label.slice(0, 300),
      amount: r2(line.amount),
    }))
    : [{ kind: 'rent', label: 'Rental', amount: rent }]
  const lines: InvoiceLineInput[] = [
    ...rentLines,
    ...chargeLines,
    ...(depositKept > 0 ? [{ kind: 'depositKept' as const, label: 'Deposit kept (settles charges above)', amount: depositKept }] : []),
    ...(depositReturned > 0 ? [{ kind: 'depositReturned' as const, label: 'Deposit returned', amount: depositReturned }] : []),
  ]
  return {
    lines,
    rentalTotal: rent,
    approvedChargesTotal,
    depositKept,
    depositReturned,
    // Revenue subtotal: rent + approved charges. Deposit lines are
    // settlement information, never added again (double-count guard).
    subtotal: r2(rent + approvedChargesTotal),
    rentalPeriod: {
      from: input.rentalFrom ? new Date(input.rentalFrom) : undefined,
      to: input.rentalTo ? new Date(input.rentalTo) : undefined,
    },
  }
}

/** Reconciliation identity every surface must satisfy. */
export const invoiceReconciles = (args: {
  subtotal: number, taxAmount?: number, total: number,
  paidAmount: number, receivable: number, depositKept?: number,
}) => {
  const total = r2(args.subtotal + nonNeg(args.taxAmount))
  if (Math.abs(total - r2(args.total)) > 0.01) return false
  // paidAmount already includes kept deposit as a paid leg (see
  // invoicePayment recompute), so paid + receivable = total.
  return Math.abs(r2(args.paidAmount + args.receivable) - r2(args.total)) <= 0.01
}
