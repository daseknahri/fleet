import * as bookcarsTypes from ':bookcars-types'
import { expenseStoredKey, DUPLICATE_RECORDED_MESSAGE } from '../src/controllers/maintenanceExpenseController'
import { SCHEDULE_MONEY_TYPES } from '../src/controllers/maintenanceScheduleController'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// 25 Dec 2026 (maint money/dup) — pure pins: supplier-namespaced
// expense keys, schedule money-type set, plain duplicate message
// localized fr/ar/es (Arabic native check standing).
describe('maint money/dup pure rules', () => {
  it('expense stored key is supplier-namespaced and stable', () => {
    const a = expenseStoredKey('supplier-a', 'exp-test-0001')
    const b = expenseStoredKey('supplier-b', 'exp-test-0001')
    expect(a).toBe(expenseStoredKey('supplier-a', 'exp-test-0001'))
    expect(a).not.toBe(b)
    expect(a.startsWith('exp:supplier-a:')).toBe(true)
    expect(a).not.toContain('exp-test-0001')
  })

  it('plain duplicate message is exact', () => {
    expect(DUPLICATE_RECORDED_MESSAGE).toBe('Already recorded — nothing recorded twice.')
  })

  it('schedule money types are the Monthly-payments papers, visite stays work', () => {
    expect([...SCHEDULE_MONEY_TYPES].sort()).toEqual([
      bookcarsTypes.MaintenanceExpenseType.Insurance,
      bookcarsTypes.MaintenanceExpenseType.LoanPayment,
      bookcarsTypes.MaintenanceExpenseType.Rent,
      bookcarsTypes.MaintenanceExpenseType.Salaries,
      bookcarsTypes.MaintenanceExpenseType.Vignette,
      bookcarsTypes.MaintenanceExpenseType.Agents,
      bookcarsTypes.MaintenanceExpenseType.Accounting,
      bookcarsTypes.MaintenanceExpenseType.BankFees,
      bookcarsTypes.MaintenanceExpenseType.Gps,
    ].sort())
    expect(SCHEDULE_MONEY_TYPES).not.toContain(bookcarsTypes.MaintenanceExpenseType.VisiteTechnique)
    expect(SCHEDULE_MONEY_TYPES).not.toContain(bookcarsTypes.MaintenanceExpenseType.Oil)
  })

  it('new refusal codes localize fr/ar/es with code kept', () => {
    const raws = [
      'EXPENSE_IDEMPOTENCY_MISMATCH: Already recorded — nothing recorded twice.',
      'NATURAL_DUPLICATE_SUSPECTED: A payment was already recorded today.',
      'SCHEDULE_MONEY_TYPE: insurance is paid in Monthly payments.',
      'DAMAGE_RELEASE_CHARGE_PAID: Money was already recorded toward a charge.',
    ]
    for (const raw of raws) {
      for (const lang of ['fr', 'ar', 'es'] as const) {
        const localized = localizeErrorMessage(raw, 409, lang)
        expect(localized.code).toBe(raw.split(':')[0])
        expect(localized.specific).toBe(true)
        expect(localized.message).not.toContain('Already recorded')
      }
    }
  })
})
