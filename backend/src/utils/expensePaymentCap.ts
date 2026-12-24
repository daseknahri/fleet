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

/**
 * 24 Dec 2026 (Track B) — editing an expense amount below what was
 * already paid would make paidAmount exceed the bill (negative
 * remaining, drawer money with no bill behind it). Blocked plainly;
 * reverse a wrong payment first, then lower the amount.
 */
export const isExpenseAmountBelowPaid = (amount: number, alreadyPaid: number): boolean => amount + 0.005 < alreadyPaid

/**
 * 24 Dec 2026 (Track B) — which expense-payment methods settle through
 * the bank journal. Cash leaves the drawer; every other method the
 * dialog offers (wire, card, other) settles through the bank account,
 * so each one must leave a bank-session Out trace (or sit in the
 * unlinked repair list until a bank session opens) — never nowhere.
 */
export const isBankLikeExpenseMethod = (method: string): boolean => method !== 'cash'
