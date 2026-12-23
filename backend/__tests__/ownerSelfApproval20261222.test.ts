import fs from 'fs'
import path from 'path'
import {
  isSelfApproval,
  selfDecisionAllowed,
  stampSelfApprovalNote,
  OWNER_SELF_APPROVAL_STAMP,
} from '../src/utils/approvalPolicy'

// 2026-12-22 owner ruling: "owner can approve his charges, who is
// the second person, it does not exist in most cases." Four-eyes
// controls employees, not the principal.
describe('owner self-approval policy 2026-12-22', () => {
  it('owner may approve own item; manager and platform admin may not', () => {
    expect(selfDecisionAllowed('owner', 'approved', 'supplier')).toBe(true)
    expect(selfDecisionAllowed('owner', 'approved', 'staff')).toBe(true)
    expect(selfDecisionAllowed('manager', 'approved', 'staff')).toBe(false)
    expect(selfDecisionAllowed('owner', 'approved', 'admin')).toBe(false)
    expect(selfDecisionAllowed('counterAgent', 'approved', 'staff')).toBe(false)
    expect(selfDecisionAllowed(undefined, 'approved', 'supplier')).toBe(false)
  })

  it('any decider may reject (withdraw) their own pending item', () => {
    expect(selfDecisionAllowed('manager', 'rejected', 'staff')).toBe(true)
    expect(selfDecisionAllowed('owner', 'rejected', 'admin')).toBe(true)
  })

  it('self-approval is stamped for audit; other notes untouched', () => {
    expect(stampSelfApprovalNote(undefined, true)).toBe(OWNER_SELF_APPROVAL_STAMP)
    expect(stampSelfApprovalNote('devis checked', true)).toBe(`${OWNER_SELF_APPROVAL_STAMP} devis checked`)
    expect(stampSelfApprovalNote('manager decision', false)).toBe('manager decision')
    expect(stampSelfApprovalNote(undefined, false)).toBeUndefined()
  })

  it('isSelfApproval is id equality only', () => {
    expect(isSelfApproval('abc', 'abc')).toBe(true)
    expect(isSelfApproval('abc', 'def')).toBe(false)
    expect(isSelfApproval(undefined, 'abc')).toBe(false)
  })

  it('both decide endpoints use the policy; UI explains owner vs staff', () => {
    const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '__tests__', rel), 'utf8')
    const charge = read('../src/controllers/contractOperationController.ts')
    const queue = read('../src/controllers/approvalController.ts')
    const cash = read('../src/controllers/cashController.ts')
    const booking = read('../src/controllers/bookingController.ts')
    for (const src of [queue, cash]) {
      expect(src).toContain('selfDecisionAllowed')
    }
    expect(charge).toContain('stampSelfApprovalNote')
    expect(charge).toContain('chargeAutoApprovalAllowed')
    expect(queue).toContain('stampSelfApprovalNote')
    expect(booking).toContain('ownerSelfDiscount')
    const approvalsUi = read('../../admin/src/pages/Approbations.tsx')
    const chargeUi = read('../../admin/src/components/ContractOperations.tsx')
    expect(approvalsUi).toContain('isOwnerPrincipal')
    expect(chargeUi).toContain('SELF_OWNER_CHARGE')
    expect(chargeUi).toContain('SELF_STAFF_CHARGE')
  })
})
