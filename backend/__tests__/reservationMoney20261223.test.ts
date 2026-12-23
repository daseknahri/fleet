import fs from 'fs'
import path from 'path'
import { computeReservationMoney } from '../src/utils/reservationMoney'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '__tests__', rel), 'utf8')

describe('reservation core money model 2026-12-23', () => {
  it('0 deposit, early close: overpaid rent is refund/credit/keep, nothing kept', () => {
    // Booked 3 days paid 900, returned after 1 day: actual rent 300.
    const m = computeReservationMoney({ actualRent: 300, approvedCharges: 0, paidRent: 900, depositHeld: 0 })
    expect(m).toEqual({ totalDue: 300, rentOverpayOffset: 0, keptFromDeposit: 0, depositReturned: 0, collectMore: 0, overpaid: 600 })
  })

  it('deposit > damage: keep damage only, refund the rest of the deposit', () => {
    const m = computeReservationMoney({ actualRent: 600, approvedCharges: 800, paidRent: 600, depositHeld: 3000 })
    expect(m.keptFromDeposit).toBe(800)
    expect(m.depositReturned).toBe(2200)
    expect(m.collectMore).toBe(0)
    expect(m.overpaid).toBe(0)
  })

  it('damage (franchise-capped share) > deposit: keep whole deposit, client adds the rest', () => {
    // Devis 12000, franchise cap 5000 = approved damage charge; deposit 3000.
    const m = computeReservationMoney({ actualRent: 600, approvedCharges: 5000, paidRent: 600, depositHeld: 3000 })
    expect(m.keptFromDeposit).toBe(3000) // never more than held
    expect(m.depositReturned).toBe(0)
    expect(m.collectMore).toBe(2000) // collect before complete or recorded receivable
    expect(m.overpaid).toBe(0)
  })

  it('overpaid rent offsets charges first; only the net is overpaid', () => {
    // Paid 900, actual rent 300, approved fuel+late 200, deposit 1000.
    const m = computeReservationMoney({ actualRent: 300, approvedCharges: 200, paidRent: 900, depositHeld: 1000 })
    expect(m.rentOverpayOffset).toBe(200)
    expect(m.keptFromDeposit).toBe(0)
    expect(m.depositReturned).toBe(1000)
    expect(m.overpaid).toBe(400)
    expect(m.collectMore).toBe(0)
  })

  it('owes more: unpaid rent + charges beyond deposit', () => {
    const m = computeReservationMoney({ actualRent: 600, approvedCharges: 200, paidRent: 0, depositHeld: 500 })
    expect(m.keptFromDeposit).toBe(200)
    expect(m.depositReturned).toBe(300)
    expect(m.collectMore).toBe(600)
  })

  it('charge cash already paid is never kept again from the deposit', () => {
    const m = computeReservationMoney({ actualRent: 600, approvedCharges: 800, paidRent: 600, chargeCashPaid: 800, depositHeld: 3000 })
    expect(m.keptFromDeposit).toBe(0)
    expect(m.depositReturned).toBe(3000)
    expect(m.collectMore).toBe(0)
  })

  it('collect-more paid in cash before complete zeroes the receivable', () => {
    const m = computeReservationMoney({ actualRent: 600, approvedCharges: 5000, paidRent: 600, chargeCashPaid: 2000, depositHeld: 3000 })
    expect(m.keptFromDeposit).toBe(3000)
    expect(m.collectMore).toBe(0)
  })

  it('backend settlement caps kept at held and explains collect-more', () => {
    const c = read('../src/controllers/contractOperationController.ts')
    expect(c).toContain('computeReservationMoney')
    expect(c).toContain('keptFromDeposit')
    expect(c).not.toContain('const expectedKept = Math.max(0, approvedTotal')
  })

  it('UI: sticky money bar, auto kept/returned, collapsed sections, collect-more + overpaid flows', () => {
    const ui = read('../../admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('data-testid="reservation-money-bar"')
    expect(ui).toContain('strings.MONEY_COLLECT_MORE')
    expect(ui).toContain('strings.SECTION_SETTLEMENT')
    expect(ui).toContain('keptAuto')
    // contractTotal already includes approved charges: no double count.
    expect(ui).not.toContain('const due = actualTotal + approvedTotal')
    const lang = read('../../admin/src/lang/contract-operations.ts')
    expect(lang.match(/MONEY_COLLECT_MORE:/g)).toHaveLength(4)
    expect(lang.match(/SECTION_SETTLEMENT:/g)).toHaveLength(4)
  })
})
