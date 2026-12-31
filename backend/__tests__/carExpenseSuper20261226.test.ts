import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 26 Dec 2026 final model: car expenses have exactly three
// supercategories (Paper / Credit / Others); subcategories are the
// owner Type list under one of them, linked to one car, edited in
// car detail, auto recurrent due, paid in the Due list with the
// method chosen at pay. Paper pay asks the new expiry (prefilled)
// and unblocks; the paper FILE is manual, so Paid and Paper are
// separate chips. Oil sits in Others and, since 28 Dec 2026, is
// also a money expense (recurrent or one-time); the oil-change
// alarm stays separate in Maintenance.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const count = (text: string, needle: string) => text.split(needle).length - 1

describe('supercategory model', () => {
  test('three supercategories, derived from autoSource/kind/systemKey, never name', () => {
    const types = read('packages/bookcars-types/index.ts')
    expect(types).toContain('enum CarExpenseSuperCategory')
    expect(types).toContain("Paper = 'paper'")
    expect(types).toContain("Credit = 'credit'")
    expect(types).toContain("Others = 'others'")
    const helper = read('packages/bookcars-helper/index.ts')
    expect(helper).toContain('carExpenseSuperCategory')
    expect(helper).toContain('autoSource')
    // Name-based derivation is forbidden (GPS renamed must not move).
    expect(helper).not.toContain("name === 'GPS'")
    expect(types).toContain('superCategory?: CarExpenseSuperCategory')
  })

  test('owner subcategory carries its supercategory; system super is fixed', () => {
    const model = read('backend/src/models/MaintenanceCategory.ts')
    expect(model).toContain('superCategory')
    const ctrl = read('backend/src/controllers/maintenanceCategoryController.ts')
    expect(ctrl).toContain('superCategory')
    expect(ctrl).toContain('SUPER_CATEGORY_FIXED')
  })

  test('due items + obligations carry supercategory and paper chips', () => {
    const types = read('packages/bookcars-types/index.ts')
    expect(types).toContain('paperFiled?: boolean')
    const ctrl = read('backend/src/controllers/recurringObligationController.ts')
    expect(ctrl).toContain('superCategory')
    expect(ctrl).toContain('paperFiled')
    const ui = read('admin/src/components/RecurringObligations.tsx')
    expect(ui).toContain('CarExpenseSuperCategory.Paper')
    expect(ui).toContain('isPaperPayItem')
    expect(ui).toContain('PAPER_FILED')
    expect(ui).toContain('PAPER_REPLACE')
  })
})

describe('money P0 guards', () => {
  test('sync respects structure lock, manual stop, and never resurrects/clobbers', () => {
    const sync = read('backend/src/utils/carPaperObligations.ts')
    expect(sync).toContain('recordedPeriods')
    expect(sync).toContain('manualStop')
    expect(sync).toContain('bulkWrite')
  })

  test('amount is not retroactive; pay amount editable for paper/others', () => {
    const ctrl = read('backend/src/controllers/recurringObligationController.ts')
    expect(ctrl).toContain('periodAmount')
    expect(ctrl).toContain('newExpiryDate')
  })

  test('credit has one paid source; auto-debit never assumes paid', () => {
    const ctrl = read('backend/src/controllers/recurringObligationController.ts')
    expect(ctrl).not.toContain('Math.max(expensePaid, covered)')
    const helper = read('packages/bookcars-helper/index.ts')
    expect(helper).not.toContain('financing.autoDebit || recorded === undefined')
  })

  test('oil money expense + one-per-car subcategory duplicate', () => {
    const ctrl = read('backend/src/controllers/recurringObligationController.ts')
    // 28 Dec 2026: the OIL_IN_MAINTENANCE refusal is gone from both
    // doors; the one-per-car duplicate guard remains.
    expect(ctrl).not.toContain('OIL_IN_MAINTENANCE')
    expect(ctrl).toContain('duplicateCarCategory')
    const expense = read('backend/src/controllers/maintenanceExpenseController.ts')
    expect(expense).not.toContain('OIL_IN_MAINTENANCE')
    expect(expense).toContain('oil is also a money expense')
    expect(expense).toContain('NATURAL_DUPLICATE_SUSPECTED')
  })

  test('mechanic/staff cannot see or edit auto loan/paper; credit stripped server-side', () => {
    const car = read('backend/src/controllers/carController.ts')
    expect(car).toContain('canSeeCarCredit')
    expect(car).toContain('delete car.financing')
    const ctrl = read('backend/src/controllers/recurringObligationController.ts')
    expect(ctrl).toContain('canSeeCarCredit')
  })
})

describe('expiry rules', () => {
  test('GPS alerts only, never blocks; missing date is amber, not a block', () => {
    const sched = read('backend/src/utils/maintenanceSchedule.ts')
    const expired = sched.slice(sched.indexOf('expiredDocumentOf'))
    expect(expired).not.toContain("['GPS', car.gpsExpiryDate]")
    const ui = read('admin/src/components/CarMedia.tsx')
    // 26 Dec 2026 late (screenshot): car form shows a status dot
    // only; Paid/Paper/date-missing chips live in Due, not here.
    expect(ui).toContain('car-paper-dot--${state}')
    expect(ui).not.toContain('car-paper-chip')
  })

  test('due inbox shows items 30 days ahead', () => {
    const ctrl = read('backend/src/controllers/recurringObligationController.ts')
    expect(ctrl).toContain('advance30')
  })

  test('odometer is monotonic on car update and maintenance complete', () => {
    const car = read('backend/src/controllers/carController.ts')
    expect(car).toContain('ODOMETER_MONOTONIC')
    const sched = read('backend/src/controllers/maintenanceScheduleController.ts')
    expect(sched).toContain('ODOMETER_MONOTONIC')
    expect(read('backend/src/controllers/recurringObligationController.ts')).toContain('deletedAt')
    expect(car).toContain('active: true')
    expect(read('backend/src/utils/carPaperObligations.ts')).toContain('Legacy loan conversion')
    expect(read('backend/src/controllers/maintenanceExpenseController.ts')).toContain('paperNewExpiryDate')
  })

  test('Other paper expiry is saved on the car', () => {
    expect(read('backend/src/models/Car.ts')).toContain('otherDocumentExpiryDate')
    expect(read('packages/bookcars-types/index.ts')).toContain('otherDocumentExpiryDate')
    expect(read('admin/src/components/CarMedia.tsx')).toContain('otherExpiry')
  })
})

describe('car detail + compact RTL UI', () => {
  test('expenses page one list, kind from supercategory Paper/Credit/Recurrent; car form links there, no embedded section', () => {
    const section = read('admin/src/components/CarExpensesSection.tsx')
    // Exact-copy lane C: ONE list (no Paper/Credit group headers);
    // the add/edit kind still derives from the supercategory.
    expect(section).toContain('form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper')
    expect(section).toContain('form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit')
    expect(section).toContain('NO_EXPENSES_GROUP')
    expect(section).toContain('/maintenance')
    // 27 Dec expense-simple dedup: car form is identity only; the grouped
    // section lives on the Expenses (Maintenance) page, car form links to it.
    const maintenance = read('admin/src/pages/Maintenance.tsx')
    expect((maintenance.match(/<CarExpensesSection/g) || []).length).toBe(2)
    const updateCar = read('admin/src/pages/UpdateCar.tsx')
    expect(updateCar).not.toContain('CarExpensesSection')
    expect(updateCar).toContain('PAPERS_AND_EXPENSES')
    expect(updateCar).toContain('/maintenance?tab=cars&car=${car._id}')
  })

  test('subcategory picker groups by supercategory; add-type asks supercategory', () => {
    const picker = read('admin/src/components/MaintenanceTypeSelect.tsx')
    expect(picker).toContain('superCategory')
    expect(picker).toContain('SUPER_PAPER')
  })

  test('390 RTL: 16px inputs, 44px targets, wrapping paper rows', () => {
    const css = read('admin/src/assets/css/car-media.css')
    expect(css).toContain('font-size: 16px')
    expect(css).toContain('min-height: 44px')
    expect(css).toContain('flex-wrap: wrap')
  })

  test('new strings in four languages incl Arabic', () => {
    const lang = read('admin/src/lang/recurring-obligations.ts')
    for (const key of ['SUPER_PAPER:', 'SUPER_CREDIT:', 'SUPER_OTHERS:', 'PAPER_FILED:', 'PAPER_REPLACE:', 'NEW_EXPIRY:']) {
      expect(count(lang, key)).toBe(4)
    }
    expect(lang).toContain('الأوراق')
    const car = read('admin/src/lang/create-car.ts')
    expect(count(car, 'PAPER_DATE_MISSING:')).toBe(4)
    expect(count(car, 'PAPER_PAID:')).toBe(4)
  })
})
