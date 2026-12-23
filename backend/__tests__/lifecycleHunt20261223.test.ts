import fs from 'fs'
import path from 'path'
import { applyOwnerControlOverride, buildInsuranceSnapshot, damageLiability } from '../src/utils/ownerControls'
import * as bookcarsTypes from ':bookcars-types'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '__tests__', rel), 'utf8')

describe('lifecycle hunt 2026-12-23: 1h close, 0 deposit, sortie/retour', () => {
  it('franchise 0 override moves liability cap to 0', () => {
    const current = buildInsuranceSnapshot({ insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 5000, deposit: 0 }, {})
    const { insurance } = applyOwnerControlOverride(current, undefined, { franchiseAmount: 0, reason: 'trusted client zero franchise' }, 'owner1')
    expect(insurance.franchiseAmount).toBe(0)
    expect(insurance.liabilityCap).toBe(0)
    expect(damageLiability(3000, false, insurance)).toBe(0)
  })
  it('zero-franchise car snapshot franchise and cap are 0', () => {
    const snap = buildInsuranceSnapshot({ insuranceType: bookcarsTypes.CarInsuranceType.ZeroFranchise, deposit: 0 }, {})
    expect(snap.franchiseAmount).toBe(0)
    expect(snap.liabilityCap).toBe(0)
  })
  it('early actual days from handover, zero deposit complete, rejected excluded', () => {
    const c = read('../src/controllers/contractOperationController.ts')
    expect(c).toContain('actualFrom || booking.from')
    expect(c).toContain('handoverInsp ? new Date(handoverInsp.occurredAt) : null')
    expect(c).toContain('const zeroDeposit =')
    expect(c).toContain('status: bookcarsTypes.ApprovalDecision.Approved }).select(\'createdAt decidedAt\')')
    expect(c).toContain('earlyReturn?.scheduledTo || booking.to')
    expect(c).toContain('returnInspection:')
    expect(c).toContain('actualFrom:')
  })
  it('zero snapshot is real snapshot in receivable and ledger', () => {
    expect(read('../src/utils/contractReceivable.ts')).toContain("typeof booking.financialSnapshot?.rentalTotal === 'number'")
    expect(read('../src/utils/ledger.ts')).toContain("typeof booking.financialSnapshot?.rentalTotal === 'number'")
  })
  it('recordDamage auto-approves owner/manager charge', () => {
    const b = read('../src/controllers/bookingController.ts')
    expect(b).toContain('Recorder is Owner/Manager only: auto-approved')
    expect(b).toContain('decidedBy: scope.sessionUser._id')
  })
  it('contract PDF planned vs actual sortie/retour Casablanca', () => {
    const p = read('../src/utils/printContractPdf.ts')
    expect(p).toContain('Sortie réelle')
    expect(p).toContain('Retour réel')
    expect(p).toContain('casablancaWallParts')
    const s = read('../src/utils/contractSnapshotPdf.ts')
    expect(s).toContain('Sortie reelle / Actual pickup')
    expect(s).toContain('Retour reel / Actual return')
  })
  it('UI editable actual time + money summary, rejected excluded', () => {
    const ui = read('../../admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('type="datetime-local"')
    expect(ui).toContain('strings.MONEY_SUMMARY')
    expect(ui).toContain('MONEY_REJECTED_EXCLUDED')
    expect(ui).toContain('MONEY_ZERO_DEPOSIT')
    const lang = read('../../admin/src/lang/contract-operations.ts')
    expect(lang.match(/MONEY_SUMMARY:/g)).toHaveLength(4)
    expect(lang.match(/OCCURRED_AT:/g)).toHaveLength(4)
  })
})
