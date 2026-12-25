import * as bookcarsTypes from ':bookcars-types'
import {
  cashFlowGroupForExpenseType,
  expenseTypeForKind,
  isOnePerCarKind,
} from '../src/utils/recurringObligations'
import { journalRowOf } from '../src/controllers/cashController'

// 25 Dec 2026 (fullproc C) - maintenance/papers/cashflow
// simplification: visite is a named paper kind, car papers are
// one-per-car (no double due / double pay), and a journal Out for an
// expense payment names type + plate.
describe('fullproc C papers', () => {
  it('visite kind lands as visiteTechnique expense in maintenance cash flow', () => {
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Visite))
      .toBe(bookcarsTypes.MaintenanceExpenseType.VisiteTechnique)
    expect(cashFlowGroupForExpenseType(bookcarsTypes.MaintenanceExpenseType.VisiteTechnique))
      .toBe('maintenance')
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Insurance))
      .toBe(bookcarsTypes.MaintenanceExpenseType.Insurance)
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Vignette))
      .toBe(bookcarsTypes.MaintenanceExpenseType.Vignette)
    expect(expenseTypeForKind(bookcarsTypes.RecurringObligationKind.Loan))
      .toBe(bookcarsTypes.MaintenanceExpenseType.LoanPayment)
  })

  it('assurance/vignette/visite/loan are one-per-car; tax/other repeatable', () => {
    const K = bookcarsTypes.RecurringObligationKind
    expect([K.Loan, K.Insurance, K.Vignette, K.Visite].every(isOnePerCarKind)).toBe(true)
    expect(isOnePerCarKind(K.Tax)).toBe(false)
    expect(isOnePerCarKind(K.Other)).toBe(false)
  })

  it('journal row for an expense payment carries type, car, plate, vendor, method', () => {
    const row = journalRowOf({
      _id: { toString: () => 'm1' },
      date: new Date('2026-12-25T12:00:00'),
      direction: bookcarsTypes.CashMovementDirection.Out,
      source: bookcarsTypes.CashMovementSource.ExpensePayment,
      status: 'confirmed',
      amount: 450,
      expensePayment: {
        method: bookcarsTypes.RentalPaymentMethod.Cash,
        expense: {
          type: bookcarsTypes.MaintenanceExpenseType.Insurance,
          vendor: 'Assurance Co',
          car: { name: 'Peugeot 208', licensePlate: '85695-B-15' },
        },
      },
    } as never)
    expect(row.expenseType).toBe(bookcarsTypes.MaintenanceExpenseType.Insurance)
    expect(row.expenseCarName).toBe('Peugeot 208')
    expect(row.expenseCarPlate).toBe('85695-B-15')
    expect(row.expenseVendor).toBe('Assurance Co')
    expect(row.method).toBe(bookcarsTypes.RentalPaymentMethod.Cash)
    expect(row.amount).toBe(450)
  })

  it('journal row without expense payment stays generic (manual movement)', () => {
    const row = journalRowOf({
      _id: { toString: () => 'm2' },
      date: new Date('2026-12-25T12:00:00'),
      direction: bookcarsTypes.CashMovementDirection.Out,
      source: bookcarsTypes.CashMovementSource.Manual,
      status: 'confirmed',
      amount: 100,
    } as never)
    expect(row.expenseType).toBeUndefined()
    expect(row.expenseCarPlate).toBeUndefined()
  })
})
