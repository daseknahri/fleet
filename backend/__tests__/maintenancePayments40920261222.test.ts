import { expenseAlreadyPaid, expensePaymentRemaining, isExpenseOverpay } from '../src/utils/expensePaymentCap'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// 22 Dec 2026: POST /api/maintenance-expenses/:id/payments 409'd twice
// from the Maintenance page. The dialog offered Record payment on
// every expense (including fully paid), prefilled nothing, defaulted
// to Cash with no open-session check, sent no idempotency key, and
// never refreshed after a refusal — so each tap re-hit the same 409
// (EXPENSE_OVERPAY / no cash session). The server refusals are the
// correct money discipline; these tests pin the cap rule the dialog
// now mirrors and the plain localized refusal sentences.
describe('expense payment cap (maintenance payments 409)', () => {
  it('remaining is the expense amount when nothing is paid', () => {
    expect(expensePaymentRemaining(500, 0, null)).toBe(500)
    expect(expensePaymentRemaining(500, 0, undefined)).toBe(500)
  })

  it('remaining shrinks by recorded payments', () => {
    expect(expensePaymentRemaining(500, 200, 200)).toBe(300)
  })

  it('legacy declared paidAmount counts when it exceeds the records', () => {
    expect(expenseAlreadyPaid(0, 500)).toBe(500)
    expect(expensePaymentRemaining(500, 0, 500)).toBe(0)
    expect(expensePaymentRemaining(500, 100, 300)).toBe(200)
  })

  it('a fully paid expense accepts no further payment', () => {
    expect(isExpenseOverpay(500, expenseAlreadyPaid(500, 500), 0.01)).toBe(true)
  })

  it('paying exactly the remaining amount is allowed, more is overpay', () => {
    expect(isExpenseOverpay(500, 200, 300)).toBe(false)
    expect(isExpenseOverpay(500, 200, 300.01)).toBe(true)
    expect(isExpenseOverpay(500, 0, 600)).toBe(true)
  })
})

describe('expense payment refusal localization', () => {
  it('no-cash-session refusal is a plain sentence in fr/ar/es, code kept', () => {
    const raw = 'EXPENSE_NO_CASH_SESSION: No cash session is open. Open a cash session first, then record the payment.'
    for (const lang of ['fr', 'ar', 'es'] as const) {
      const localized = localizeErrorMessage(raw, 409, lang)
      expect(localized.code).toBe('EXPENSE_NO_CASH_SESSION')
      expect(localized.specific).toBe(true)
      expect(localized.message).not.toContain('EXPENSE_NO_CASH_SESSION')
      expect(localized.message).not.toContain('No cash session')
    }
  })

  it('overpay and idempotency-mismatch refusals localize by code', () => {
    const over = localizeErrorMessage('EXPENSE_OVERPAY: This payment would exceed the expense amount (500 MAD; 500 already paid).', 409, 'fr')
    expect(over.code).toBe('EXPENSE_OVERPAY')
    expect(over.specific).toBe(true)
    const mismatch = localizeErrorMessage('EXPENSE_PAYMENT_IDEMPOTENCY_MISMATCH: This idempotency key was already used with a different expense payment payload.', 409, 'ar')
    expect(mismatch.code).toBe('EXPENSE_PAYMENT_IDEMPOTENCY_MISMATCH')
    expect(mismatch.specific).toBe(true)
    expect(mismatch.message).not.toContain('idempotency')
  })
})
