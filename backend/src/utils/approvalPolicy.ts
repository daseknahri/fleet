/**
 * Gestion Auto approvals policy - owner-approved defaults.
 *
 * Decision Pack GA-P10-DECISIONS-01 section 1 (2026-11-05) and the
 * owner approval of these defaults on 2026-11-17 ("go with the default,
 * we will adjust when we apply it to the real business"):
 *
 * 1. Trigger - any refund, discount / price override, or manual charge
 *    above the threshold. In this codebase that is: an invoice issued,
 *    a contract charge created (a manual charge), a manual rental
 *    payment debit (a refund), and a price reduction on a snapshot-less
 *    booking (a discount / price override). A contract amendment
 *    re-prices from the snapshot basis and is NOT a discretionary
 *    discount, so it is not a trigger.
 * 2. Threshold - 10,000 MAD. Approval is required at or above it.
 *    Amounts are compared in MAD: the gate converts the record's own
 *    currency at its stored rate (see toMad below); a non-MAD amount
 *    with no usable rate fails closed (requires approval).
 * 3. Approver - the agency manager / owner. That is the
 *    DecideInvoices permission: Owner holds every permission and
 *    Manager holds DecideInvoices; Accountant and CounterAgent do
 *    not. The routes enforce it.
 * 4. Self-approval - rethought 2026-12-22 (owner ruling: "owner can
 *    approve his charges, who is the second person, it does not
 *    exist in most cases"). Four-eyes controls EMPLOYEES, not the
 *    principal: a Manager can never approve their own charge /
 *    refund / discount (the owner is their second person), but the
 *    Owner - and the platform admin acting as owner - MAY approve
 *    their own, explicitly, and the decision is stamped as owner
 *    self-approval in the decision note (requestedBy == decidedBy
 *    stays visible in history). In a solo agency there is no second
 *    person; blocking the owner deadlocked charge approval, deposit
 *    settlement and contract completion. Rejecting your own pending
 *    item is allowed for any decider - withdrawing your own mistake
 *    never needs a second person.
 * 5. Effect - BLOCKING. The item waits in the queue until approved:
 *    an invoice cannot take payments while its request is pending or
 *    rejected, a manual refund stays a pending ledger entry until its
 *    request is approved, and a price reduction cannot be saved until
 *    its request is approved. A rejected request stops the item.
 */
export const APPROVAL_THRESHOLD_MAD = 10000
export const APPROVAL_CURRENCY = 'MAD'

/** Subject types the approvals queue accepts. */
export const APPROVAL_SUBJECT_TYPES = ['invoice', 'contract-charge', 'rental-payment', 'booking'] as const
export type ApprovalSubjectType = (typeof APPROVAL_SUBJECT_TYPES)[number]

/** The policy trigger each queue subject type stands for. */
export const APPROVAL_SUBJECT_TRIGGERS: Record<ApprovalSubjectType, string> = {
  invoice: 'invoice',
  'contract-charge': 'manual-charge',
  'rental-payment': 'refund',
  booking: 'price-override',
}

/**
 * R13-ADM-01 — convert an amount to MAD for the threshold comparison.
 * fxRate is the record's stored rate in the repo-wide convention
 * (foreign units per 1 MAD: MAD * fxRate = foreign, see the checkout
 * pricing in bookingController.ts), so foreign -> MAD divides.
 * MAD/undefined -> the amount unchanged. A non-MAD amount with no
 * usable rate fails CLOSED: it converts to +Infinity, so the gate
 * always requires approval instead of silently comparing foreign
 * units against a MAD threshold.
 */
export const toMad = (amount: number, currency?: string, fxRate?: number): number => {
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : ''
  if (!code || code === APPROVAL_CURRENCY) {
    return amount
  }
  if (typeof fxRate === 'number' && Number.isFinite(fxRate) && fxRate > 0) {
    return amount / fxRate
  }
  return Number.POSITIVE_INFINITY
}

/** True when an amount needs approval: at or above 10,000 MAD. */
export const approvalRequiredFor = (amount: number, currency?: string, fxRate?: number) => {
  const mad = toMad(amount, currency, fxRate)
  // +Infinity is the fail-closed conversion above (non-MAD, no rate):
  // it always needs approval. NaN keeps the old behaviour (no gate).
  return mad === Number.POSITIVE_INFINITY
    ? true
    : Number.isFinite(mad) && mad >= APPROVAL_THRESHOLD_MAD
}

/** True when the decider is the same person who requested approval. */
export const isSelfApproval = (requestedBy: unknown, deciderId: unknown) => (
  !!requestedBy && !!deciderId && String(requestedBy) === String(deciderId)
)

/**
 * 2026-12-22 owner ruling - may this decider decide their OWN item?
 * The agency Owner (role 'owner', never the platform admin - the
 * vendor is not the principal) is the principal and may
 * self-approve, audited. Any decider may self-REJECT (withdraw
 * their own pending item). A Manager approving their own item stays
 * refused: the owner is the manager's second person.
 */
export const selfDecisionAllowed = (role: unknown, decision: unknown, userType?: unknown) => (
  decision === 'rejected' || (role === 'owner' && userType !== 'admin')
)

/** Audit stamp prefixed to the decision note on owner self-approval. */
export const OWNER_SELF_APPROVAL_STAMP = '[Owner self-approval]'

/**
 * 2026-12-23 owner ruling (damage fee 100 MAD 'jant' rejected):
 * "I add damage but I can't approve it, since I add it, I am the
 * owner it should be auto approve." Contract charges created by
 * the agency Owner or Manager are auto-approved at creation,
 * recorded with decidedBy/decidedAt + stamp below. Counter (and
 * other staff) charges stay Pending for Owner/Manager approval.
 * Platform admin reaches charges with agency role Owner (audited
 * cross-agency access), so the operator-as-owner is covered.
 */
export const chargeAutoApprovalAllowed = (role: unknown) => (
  role === 'owner' || role === 'manager'
)

/**
 * R7 (2026-12-29) - auto-approval stops at the approvals threshold.
 * The 2026-12-23 ruling was a 100 MAD damage fee the owner could not
 * approve; read without a ceiling it also auto-approved every
 * Owner/Manager charge at or above 10,000 MAD, so the threshold
 * producer never fired (createCharge gated it on !autoApproved),
 * a Manager silently self-approved large charges (four-eyes dead),
 * and decideCharge then 404'd on the already-Approved row. At or
 * above the threshold a charge stays Pending, the queue request is
 * produced, and a second person (or the owner, explicitly, stamped)
 * decides it - exactly like an invoice or a refund at threshold.
 */
export const chargeAutoApprovalAllowedForAmount = (role: unknown, amount: number, currency?: string) => (
  chargeAutoApprovalAllowed(role) && !approvalRequiredFor(amount, currency)
)

export const CHARGE_AUTO_APPROVAL_STAMP = '[Auto-approved: owner/manager creator]'
export const CHARGE_RECOVERY_STAMP = '[Recovered after rejection]'

export const stampSelfApprovalNote = (note: string | undefined, selfApproved: boolean) => {
  if (!selfApproved) {
    return note || undefined
  }
  const trimmed = (note || '').trim()
  return trimmed ? `${OWNER_SELF_APPROVAL_STAMP} ${trimmed}` : OWNER_SELF_APPROVAL_STAMP
}
