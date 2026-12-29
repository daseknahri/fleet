import fs from 'node:fs'
import path from 'node:path'
import { localizeErrorMessage } from '../src/utils/errorLocalization'
import { withExpensePaymentLock } from '../src/controllers/maintenanceExpenseController'
import { buildInvoiceLines, invoiceReconciles } from '../src/utils/invoiceLines'

// Full-proc Track B 2026-12-25 — money robustness: journal truth for
// agent settlements / credit refunds, no double income from credit
// apply, base-currency reports, expense-payment race lock, recurring
// overpay/structure guards, quote currency gate, invoice pending
// charges + VAT-on-rent-only, mechanic masking. Pure rules + source
// pins here; DB behaviour rides the existing integration suites.
const src = (rel: string) => fs.readFileSync(path.join(process.cwd(), 'src', rel), 'utf8')

describe('full-proc money guards (source pins)', () => {
  it('agent settlement and credit refund post a journal Out', () => {
    expect(src('controllers/agentController.ts')).toContain('postJournalOut')
    expect(src('controllers/agentController.ts')).toContain('assertJournalOutPossible')
    expect(src('controllers/clientCreditController.ts')).toContain('postJournalOut')
    expect(src('utils/journalOut.ts')).toContain('NO_CASH_SESSION')
  })

  it('credit apply is an Adjustment leg, excluded from cash-flow income', () => {
    expect(src('controllers/clientCreditController.ts')).toContain('RentalPaymentSource.Adjustment')
    const recurring = src('controllers/recurringObligationController.ts')
    expect(recurring).toContain("source: { $ne: bookcarsTypes.RentalPaymentSource.Adjustment }")
    expect(recurring).toContain('currency: env.BASE_CURRENCY.toUpperCase()')
    expect(recurring).toContain('AgentSettlement.aggregate')
    expect(recurring).toContain('ClientCredit.aggregate')
  })

  it('recurring overpay, duplicate loan and structure lock refuse plainly', () => {
    const recurring = src('controllers/recurringObligationController.ts')
    expect(recurring).toContain('RECURRING_OVERPAY')
    expect(recurring).toContain('RECURRING_DUPLICATE_LOAN')
    expect(recurring).toContain('RECURRING_STRUCTURE_LOCKED')
  })

  it('quote convert refuses a foreign currency; invoice issue waits for pending charges', () => {
    expect(src('controllers/quoteController.ts')).toContain('QUOTE_CURRENCY_MISMATCH')
    const invoice = src('controllers/invoiceController.ts')
    expect(invoice).toContain('INVOICE_PENDING_CHARGES')
    // VAT on the rent only, never on approved charges.
    expect(invoice).toContain('truth.rentalTotal * (invoice.taxRate / 100)')
    expect(invoice).not.toContain('truth.subtotal * (invoice.taxRate / 100)')
  })

  it('mechanic sees no charge amounts, settlement preview or contract PDF', () => {
    const ops = src('controllers/contractOperationController.ts')
    expect(ops).toContain('MONEY_MASKED')
    // R27: charges list routed through the deep mechanic mask (was delete row.amount only)
    expect(ops).toContain('maskMoneyForRole(')
    expect(ops).toContain('AgencyRole.Mechanic')
    const routes = src('routes/recurringObligationRoutes.ts')
    expect(routes).toContain('ReadReports')
  })

  it('report summary is base-currency and carries agent/credit outs', () => {
    const report = src('controllers/reportController.ts')
    expect(report).toContain('agentSettlements')
    expect(report).toContain('creditRefunds')
    expect(report).toContain('currency: env.BASE_CURRENCY.toUpperCase()')
  })
})

describe('expense payment lock serialises concurrent payments', () => {
  it('second payment waits for the first (cap re-check sees it)', async () => {
    const order: string[] = []
    const slow = withExpensePaymentLock('exp-1', async () => {
      order.push('a-start')
      await new Promise((resolve) => setTimeout(resolve, 30))
      order.push('a-end')
    })
    const fast = withExpensePaymentLock('exp-1', async () => {
      order.push('b')
    })
    await Promise.all([slow, fast])
    expect(order).toEqual(['a-start', 'a-end', 'b'])
  })
})

describe('invoice truth with VAT on rent only reconciles', () => {
  it('rent 1000 + damage 500, VAT 20% on rent = total 1700, not 1800', () => {
    const truth = buildInvoiceLines({
      rentalTotal: 1000,
      approvedCharges: [{ id: 'c1', type: 'damage', reason: 'Damage', amount: 500 }],
      depositKept: 500,
      depositReturned: 2500,
    })
    const tax = Math.round(truth.rentalTotal * 0.2 * 100) / 100
    const total = truth.subtotal + tax
    expect(truth.subtotal).toBe(1500)
    expect(total).toBe(1700)
    // paid: rent+VAT 1200 cash + kept 500 = 1700, receivable 0.
    expect(invoiceReconciles({
      subtotal: truth.subtotal, taxAmount: tax, total, paidAmount: 1700, receivable: 0, depositKept: 500,
    })).toBe(true)
  })
})

describe('new refusals localize fr/ar/es', () => {
  const cases: Array<[string, number]> = [
    ['NO_CASH_SESSION: No cash session is open.', 409],
    ['RECURRING_OVERPAY: period still owes 100 MAD.', 409],
    ['RECURRING_DUPLICATE_LOAN: already has a loan.', 409],
    ['RECURRING_STRUCTURE_LOCKED: recorded periods exist.', 409],
    ['QUOTE_CURRENCY_MISMATCH: quote EUR, contract MAD.', 409],
    ['INVOICE_PENDING_CHARGES: decide charges first.', 409],
    ['CLIENT_CREDIT_IDEMPOTENCY_MISMATCH: key reused.', 409],
    ['MONEY_MASKED: mechanic role.', 403],
  ]
  it('every refusal is specific in fr/ar/es', () => {
    for (const [raw, status] of cases) {
      for (const lang of ['fr', 'ar', 'es'] as const) {
        const localized = localizeErrorMessage(raw, status, lang)
        expect(localized.code).toBe(raw.split(':')[0])
        expect(localized.specific).toBe(true)
        expect(localized.message).not.toContain('No cash session')
      }
    }
  })
})
