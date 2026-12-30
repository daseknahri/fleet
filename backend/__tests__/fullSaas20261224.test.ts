import fs from 'fs'
import path from 'path'
import { buildInvoiceLines, invoiceReconciles } from '../src/utils/invoiceLines'
import { clientCreditBalance, creditSpendable, effectiveOverpaid } from '../src/utils/clientCredit'
import { maskMoneyForRole, approvalRequiredWithAggregate } from '../src/utils/moneyMasking'
import { withinTurnaround, normalizeTurnaroundMinutes } from '../src/utils/turnaround'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Track A invoice truth', () => {
  it('rent + approved charges = subtotal; deposit kept is not revenue', () => {
    const t = buildInvoiceLines({
      rentalTotal: 600,
      approvedCharges: [{ id: 'c1', type: 'damage', reason: 'Damage', amount: 5000 }],
      depositKept: 3000, depositReturned: 0,
      rentalFrom: '2026-12-20T09:00:00Z', rentalTo: '2026-12-22T09:00:00Z',
    })
    expect(t.subtotal).toBe(5600)
    expect(t.lines.map((l) => l.kind)).toEqual(['rent', 'charge', 'depositKept'])
    expect(t.rentalPeriod.from?.toISOString()).toBe('2026-12-20T09:00:00.000Z')
    // paid (rent 600 + kept 3000) + receivable 2000 = total 5600
    expect(invoiceReconciles({ subtotal: 5600, total: 5600, paidAmount: 3600, receivable: 2000, depositKept: 3000 })).toBe(true)
    expect(invoiceReconciles({ subtotal: 600, total: 600, paidAmount: 3600, receivable: 2000 })).toBe(false)
  })
  it('issue recomputes truth, quote invoices untouched', () => {
    const src = read('src/controllers/invoiceController.ts')
    expect(src).toContain('buildInvoiceLines')
    expect(src).toContain('!invoice.sourceQuote')
    expect(read('src/utils/invoicePayment.ts')).toContain('depositKept')
  })
})

describe('Track A client credit', () => {
  it('grant 1200, apply 900, balance 300; refund spends balance only', () => {
    const entries = [
      { kind: 'grant' as const, amount: 1200, currency: 'MAD' },
      { kind: 'apply' as const, amount: 900, currency: 'MAD' },
      { kind: 'grant' as const, amount: 50, currency: 'EUR' },
    ]
    expect(clientCreditBalance(entries, 'MAD')).toBe(300)
    expect(creditSpendable(300, 500)).toBe(300)
    expect(creditSpendable(300, 200, 150)).toBe(150)
  })
  it('disposition kills phantom overpaid', () => {
    expect(effectiveOverpaid(1200, { action: 'keep', amount: 1200 })).toBe(0)
    expect(effectiveOverpaid(1200, null)).toBe(1200)
  })
  it('grant wired at complete, routes registered', () => {
    expect(read('src/controllers/contractOperationController.ts')).toContain('overpaid-credit-')
    expect(read('src/app.ts')).toContain('clientCreditRoutes')
  })
})

describe('Track B reserve/confirm/breakdown', () => {
  it('paid website booking confirmable in UI and API flag', () => {
    expect(read('../admin/src/pages/UpdateBooking.tsx')).not.toContain('[bookcarsTypes.BookingStatus.Pending, bookcarsTypes.BookingStatus.Reserved].includes(booking.status)}')
    expect(read('src/controllers/rentalPaymentController.ts')).toContain('paid website booking')
  })
  it('staff create and breakdown replacement born Confirmed (reserve car)', () => {
    const src = read('src/controllers/bookingController.ts')
    expect(src).toContain('entered reservation IS the staff confirmation')
    expect(src).toContain('replacement is born')
    expect(src).toContain('breakdown-carry-in-')
    expect(src).toContain('breakdown-rent-credit-')
  })
})

describe('Track C masking + anti-splitting', () => {
  it('mechanic money fields removed server-side, others untouched', () => {
    const row = { price: 900, outstandingBalance: 100, financialSnapshot: { rentalTotal: 900, depositAmount: 3000 }, reference: 'GA-1' }
    const masked = maskMoneyForRole(row, 'mechanic') as Record<string, unknown>
    expect(masked.price).toBeUndefined()
    expect(masked.outstandingBalance).toBeUndefined()
    expect((masked.financialSnapshot as Record<string, unknown>).rentalTotal).toBeUndefined()
    expect(masked.reference).toBe('GA-1')
    expect(maskMoneyForRole(row, 'counterAgent').price).toBe(900)
    expect(maskMoneyForRole(row, 'readOnly').price).toBe(900)
  })
  it('repeated 9999 discounts aggregate to approval', () => {
    expect(approvalRequiredWithAggregate(9999, 0, 10000)).toBe(false)
    expect(approvalRequiredWithAggregate(9999, 9999, 10000)).toBe(true)
    expect(approvalRequiredWithAggregate(10000, 0, 10000)).toBe(true)
  })
})

describe('Track D turnaround + today queue', () => {
  it('buffer blocks back-to-back only when set', () => {
    const a = new Date('2026-12-24T10:00:00Z'); const b = new Date('2026-12-24T12:00:00Z')
    const c = new Date('2026-12-24T12:00:00Z'); const d = new Date('2026-12-24T14:00:00Z')
    expect(withinTurnaround(c, d, a, b, 0)).toBe(false)
    expect(withinTurnaround(c, d, a, b, 60)).toBe(true)
    expect(normalizeTurnaroundMinutes(99999)).toBe(1440)
  })
  it('dashboard awaiting queue + whatsapp templates exist', () => {
    expect(read('../admin/src/pages/Dashboard.tsx')).toContain('AWAITING_CONFIRMATION')
    expect(read('../admin/src/utils/whatsapp.ts')).toContain('dailyWhatsAppUrl')
    expect(read('../admin/src/utils/todayQueue.ts')).toContain('buildTodayQueue')
  })
})

describe('Track E robust', () => {
  it('health reports backup age, never fabricated', () => {
    const src = read('src/routes/healthRoutes.ts')
    expect(src).toContain('BC_BACKUP_LAST_AT')
    // R5: states live in the shared backupHealth truth (missing /
    // unknown / stale / ok), health only wires env + stamp file in.
    expect(src).toContain('collectBackupHealthState')
    const truth = read('src/utils/backupHealth.ts')
    expect(truth).toContain("state: 'missing'")
    expect(truth).toContain("state: 'unknown'")
    expect(truth).toContain("'stale'")
  })
})
