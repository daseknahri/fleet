/**
 * 22 Dec 2026 — maintenance-expense payment cap, shared rule.
 *
 * Payments on an expense never exceed the expense amount. The amount
 * already paid is the sum of the payment records, falling back to the
 * legacy declared paidAmount when that is higher (declared money was
 * paid before records existed). The admin Maintenance dialog mirrors
 * this rule (paymentRemainingOf) so it never offers a payment the
 * server can only refuse with EXPENSE_OVERPAY.
 */
export const expenseAlreadyPaid = (recordedTotal: number, declaredPaid?: number | null): number => Math.max(recordedTotal || 0, declaredPaid || 0)

export const expensePaymentRemaining = (amount: number, recordedTotal: number, declaredPaid?: number | null): number => Math.max(0, amount - expenseAlreadyPaid(recordedTotal, declaredPaid))

export const isExpenseOverpay = (amount: number, alreadyPaid: number, paymentAmount: number): boolean => alreadyPaid + paymentAmount > amount + 0.000001
