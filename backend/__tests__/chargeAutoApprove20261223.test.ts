import fs from 'fs'
import path from 'path'
import {
  chargeAutoApprovalAllowed,
  chargeAutoApprovalAllowedForAmount,
  CHARGE_AUTO_APPROVAL_STAMP,
  CHARGE_RECOVERY_STAMP,
} from '../src/utils/approvalPolicy'

// 2026-12-23 owner ruling: damage fee 100 MAD 'jant' was Rejected and
// the owner could not approve his own charge. Owner/Manager charges
// auto-approve; Counter stays Pending; Rejected is recoverable.
describe('charge auto-approval 2026-12-23', () => {
  it('owner and manager auto-approve; counter and other staff do not', () => {
    expect(chargeAutoApprovalAllowed('owner')).toBe(true)
    expect(chargeAutoApprovalAllowed('manager')).toBe(true)
    expect(chargeAutoApprovalAllowed('counterAgent')).toBe(false)
    expect(chargeAutoApprovalAllowed('accountant')).toBe(false)
    expect(chargeAutoApprovalAllowed('mechanic')).toBe(false)
    expect(chargeAutoApprovalAllowed('readOnly')).toBe(false)
    expect(chargeAutoApprovalAllowed(undefined)).toBe(false)
  })

  it('auto-approval stops at the 10,000 MAD threshold (R7 producer fix)', () => {
    // Below threshold: the 2026-12-23 ruling stands.
    expect(chargeAutoApprovalAllowedForAmount('owner', 100, 'MAD')).toBe(true)
    expect(chargeAutoApprovalAllowedForAmount('manager', 9999.99, 'MAD')).toBe(true)
    // At/above threshold: Pending + queue request + second person,
    // for owner and manager alike - no silent self-approval.
    expect(chargeAutoApprovalAllowedForAmount('owner', 10000, 'MAD')).toBe(false)
    expect(chargeAutoApprovalAllowedForAmount('manager', 12000, 'MAD')).toBe(false)
    expect(chargeAutoApprovalAllowedForAmount('counterAgent', 100, 'MAD')).toBe(false)
    expect(chargeAutoApprovalAllowedForAmount(undefined, 100, 'MAD')).toBe(false)
  })

  it('stamps record auto-approval and recovery', () => {
    expect(CHARGE_AUTO_APPROVAL_STAMP).toContain('Auto-approved')
    expect(CHARGE_RECOVERY_STAMP).toContain('Recovered after rejection')
  })

  it('create auto-approves with who/when; decide recovers rejected with reason', () => {
    const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '__tests__', rel), 'utf8')
    const controller = read('../src/controllers/contractOperationController.ts')
    expect(controller).toContain('chargeAutoApprovalAllowedForAmount(req.agency?.role, amount, currency)')
    expect(controller).toContain('decidedBy: actor, decidedAt: new Date(), decisionNote: CHARGE_AUTO_APPROVAL_STAMP')
    // R7: threshold charges produce a queue request; an already-
    // Approved charge decides idempotently instead of 404ing.
    expect(controller).toContain('if (approvalRequired) {')
    expect(controller).toContain('CHARGE_ALREADY_DECIDED')
    expect(controller).toContain('emailChargeApproved(booking, charge)')
    expect(controller).toContain('CHARGE_RECOVERY_REASON')
    expect(controller).toContain('recoverRejected: recovering')
    // manager/counter own charge still blocked from self-approval:
    // self-decision is owner-only, not the creation auto-approve rule
    expect(controller).toContain('selfDecisionAllowed(req.agency?.role, decision, req.user?.type)')
    expect(controller).toContain('the owner must decide')
  })

  it('UI: self-approved label only on Approved, rejected recover button, Arabic strings', () => {
    const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '__tests__', rel), 'utf8')
    const ui = read('../../admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('x.status === bookcarsTypes.ApprovalDecision.Approved && x.requestedBy')
    expect(ui).toContain('strings.RECOVER_CHARGE')
    expect(ui).toContain('AgencyRole.Manager')
    const lang = read('../../admin/src/lang/contract-operations.ts')
    expect(lang.match(/RECOVER_CHARGE:/g)).toHaveLength(4)
    // Arabic recover label + auto-approve help present (UTF-8)
    expect(lang).toContain('الاعتماد رغم الرفض')
    expect(lang).toContain('تُعتمد تلقائيًا')
  })
})
