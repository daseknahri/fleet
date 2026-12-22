import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import MaintenanceExpense from '../models/MaintenanceExpense'

/**
 * 22 Dec 2026 financing arrears — recorded instalment payments.
 *
 * The owner records each real instalment as a MaintenanceExpense of
 * type LoanPayment on the car (the car-form help says so). The sum
 * that counts as paid toward the loan is, per expense, `paidAmount`
 * when payment records exist (the server-maintained sum of
 * MaintenanceExpensePayment rows; 0 = recorded as a bill, nothing
 * paid yet) and the expense `amount` when paidAmount is absent/null
 * (legacy/untracked: recording the expense was the payment record).
 * The down payment must not be recorded as a Loan payment expense —
 * it is the prepaid part, already in financing.downPayment.
 *
 * Returns a map carId -> paid total for the cars that have any such
 * expense; callers default missing cars to 0 ("nothing recorded"),
 * which financingSchedule reads as arrears for past instalments
 * unless the car is on auto-debit.
 */
export const getFinancingPaidByCar = async (
  carIds: Array<mongoose.Types.ObjectId | string>,
): Promise<Map<string, number>> => {
  const paidByCar = new Map<string, number>()
  const ids = [...new Set(carIds.map((id) => id.toString()))]
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id))
  if (ids.length === 0) {
    return paidByCar
  }
  const rows = await MaintenanceExpense.aggregate<{ _id: mongoose.Types.ObjectId, total: number }>([
    {
      $match: {
        car: { $in: ids },
        type: bookcarsTypes.MaintenanceExpenseType.LoanPayment,
      },
    },
    {
      $group: {
        _id: '$car',
        total: { $sum: { $ifNull: ['$paidAmount', '$amount'] } },
      },
    },
  ])
  for (const row of rows) {
    paidByCar.set(row._id.toString(), Math.round(Number(row.total || 0) * 100) / 100)
  }
  return paidByCar
}
