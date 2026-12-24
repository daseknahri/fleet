import { isBankLikeExpenseMethod, isExpenseAmountBelowPaid } from '../src/utils/expensePaymentCap'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// 24 Dec 2026 Track B — maintenance expense money integrity: bank
// trace for every non-cash method, paid-expense delete/edit guards,
// payment reversal, schedule-delete role guard. These pin the pure
// rules and the plain localized refusals; the DB behaviour is in
// maintenanceMoney20261224.integration.test.ts.
describe('expense money rules (Track B)', () => {
  it('every non-cash method settles through the bank journal', () => {
    expect(isBankLikeExpenseMethod('cash')).toBe(false)
    expect(isBankLikeExpenseMethod('bankTransfer')).toBe(true)
    expect(isBankLikeExpenseMethod('card')).toBe(true)
    expect(isBankLikeExpenseMethod('other')).toBe(true)
  })

  it('amount below already-paid is blocked, equal or above is allowed', () => {
    expect(isExpenseAmountBelowPaid(100, 150)).toBe(true)
    expect(isExpenseAmountBelowPaid(150, 150)).toBe(false)
    expect(isExpenseAmountBelowPaid(600, 150)).toBe(false)
    expect(isExpenseAmountBelowPaid(500, 0)).toBe(false)
  })
})

describe('expense money refusal localization (Track B)', () => {
  const cases: Array<[string, number]> = [
    ['EXPENSE_HAS_PAYMENTS: This expense has payments and cannot be deleted. Reverse a wrong payment instead of deleting the expense.', 409],
    ['EXPENSE_AMOUNT_BELOW_PAID: The amount cannot be less than what was already paid (150 MAD). Reverse a payment first, then lower the amount.', 409],
    ['EXPENSE_EDIT_REASON_REQUIRED: This expense has payments. Give a reason (at least 3 characters) to change its amount, vehicle, type or date.', 400],
    ['EXPENSE_REVERSAL_REASON_REQUIRED: Give a reason (at least 3 characters) to reverse this payment.', 400],
    ['EXPENSE_REVERSAL_FORBIDDEN: Only the owner, manager or accountant can reverse an expense payment.', 403],
    ['EXPENSE_REVERSAL_NO_SESSION: No session is open to receive the reversed money. Open a session first, then reverse the payment.', 409],
    ['EXPENSE_PAYMENT_REVERSED: This payment was reversed and cannot be linked to a session.', 409],
    ['SCHEDULE_DELETE_FORBIDDEN: Only the owner or manager can delete a maintenance schedule.', 403],
  ]

  it('every refusal is a plain sentence in fr/ar/es, code kept, no English', () => {
    for (const [raw, status] of cases) {
      const code = raw.split(':')[0]
      for (const lang of ['fr', 'ar', 'es'] as const) {
        const localized = localizeErrorMessage(raw, status, lang)
        expect(localized.code).toBe(code)
        expect(localized.specific).toBe(true)
        expect(localized.message).not.toContain(code)
        expect(localized.message).not.toContain('This expense')
        expect(localized.message).not.toContain('Only the owner')
      }
    }
  })
})
