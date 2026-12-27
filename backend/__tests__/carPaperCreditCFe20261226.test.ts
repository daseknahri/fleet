import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 26 Dec 2026 adjusted C (frontend, base b070a9f8 compact docs):
// car form paper rows = amount + expiry + upload, GPS row =
// amount + next due, credit/leasing = amount + next due compact,
// with a note that saving makes the auto recurrent expense.
// Expense tab: dues pay dialog is money + method, and for a paper
// its new expiry (prefilled, final model). The paper FILE is
// separate in the car detail: manual
// delete old / add new, and editing its expiry there syncs the
// next due. Manual agency expense stays; manual bills are
// oil/other maintenance only.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const count = (text: string, needle: string) => text.split(needle).length - 1

describe('car form paper/credit rows (adjusted C)', () => {
  test('CarMedia rows carry amount + expiry + upload, plus GPS amount + next due', () => {
    const ui = read('admin/src/components/CarMedia.tsx')
    expect(ui).toContain('CarPaperAmounts')
    expect(ui).toContain('car-paper-amount')
    expect(ui).toContain("amountKey: 'insurance'")
    expect(ui).toContain("amountKey: 'technicalInspection'")
    expect(ui).toContain("amountKey: 'vignette'")
    expect(ui).toContain('strings.GPS_NEXT_DUE')
    // 26 Dec 2026 late: the auto-expense note is collapsed help,
    // not a paragraph under the rows.
    expect(ui).not.toContain('strings.PAPER_AUTO_EXPENSE_NOTE')
    // Upload stays per paper kind with the row date.
    expect(ui).toContain('uploadCarDocument(car._id!, file, kind, expiryDate)')
  })

  test('amounts ride the car payload; backend owns the sync (one door)', () => {
    const util = read('admin/src/utils/carPaperObligations.ts')
    expect(util).toContain('BACKEND owns')
    expect(util).not.toContain('RecurringObligationService.create')
    // GPS identity is autoSource, never its name.
    expect(util).toContain("obligation.autoSource === 'car:gps'")
    for (const page of ['admin/src/pages/CreateCar.tsx', 'admin/src/pages/UpdateCar.tsx']) {
      const ui = read(page)
      expect(ui).not.toContain('syncCarPaperObligations({')
      expect(ui).toContain('insuranceAmount:')
      expect(ui).toContain('gpsExpiryDate:')
      expect(ui).toContain('onAmountChange={handlePaperAmountChange}')
      expect(ui).toContain('gpsNextDue={gpsNextDueDate || null}')
      // 27 Dec 2026 simplify: ALL financing behind the collapsed
      // optional More (money managed in Due/Finance).
      expect(ui).toContain('strings.CAR_MORE_OPTIONAL')
      expect(ui).not.toContain('strings.FINANCING_MORE_DETAILS')
      expect(ui.indexOf("register('financingInstalmentAmount')"))
        .toBeGreaterThan(ui.indexOf('strings.CAR_MORE_OPTIONAL'))
      expect(ui.indexOf('label={strings.NEXT_DUE_DATE}'))
        .toBeGreaterThan(ui.indexOf('strings.CAR_MORE_OPTIONAL'))
    }
    // Update loads amounts back from obligations / paperRows.
    const update = read('admin/src/pages/UpdateCar.tsx')
    expect(update).toContain('findCarPaperObligation(obligations, _car._id, kind)')
    expect(update).toContain('_car.paperRows')
  })

  test('form validation: amount needs its date, GPS date needs its amount', () => {
    const form = read('admin/src/models/CarForm.ts')
    for (const field of ['insuranceAmount', 'technicalInspectionAmount', 'vignetteAmount', 'gpsAmount', 'gpsNextDueDate']) {
      expect(form).toContain(field)
    }
    expect(form).toContain('PAPER_AMOUNT_NEEDS_EXPIRY')
  })
})

describe('expense dues pay dialog (adjusted C)', () => {
  test('pay dialog money + method + paper new expiry, no forced upload', () => {
    const ui = read('admin/src/components/RecurringObligations.tsx')
    expect(ui).toContain('label={strings.METHOD}')
    expect(ui).toContain('method: payMethod')
    expect(ui).toContain('label={strings.AMOUNT}')
    expect(ui).not.toContain('PAPER_RENEWAL')
    expect(ui).toContain('payNewExpiry')
    expect(ui).not.toContain('uploadCarDocument')
    expect(ui).toContain('newExpiryDate')
    const maint = read('admin/src/pages/Maintenance.tsx')
    expect(maint).toContain('label={strings.PAYMENT_METHOD}')
    expect(maint).not.toContain('PAPER_RENEWAL')
    expect(maint).not.toContain('paymentNewExpiry')
    expect(maint).not.toContain('newExpiryDate')
  })

  test('paper separate in car detail: compact delete old / add new rows', () => {
    const ui = read('admin/src/components/CarMedia.tsx')
    expect(ui).toContain('car-paper-add')
    // 26 Dec 2026 late: upload is an icon button (one line).
    expect(ui).not.toContain('strings.PAPER_ADD_NEW')
    expect(ui).toContain('car-paper-add')
    expect(ui).toContain('car-paper-delete')
    expect(ui).toContain('deleteCarDocument')
    expect(ui).toContain('uploadCarDocument(car._id!, file, kind, expiryDate)')
  })

  test('expiry edit in car detail syncs next due (backend)', () => {
    const sync = read('backend/src/utils/carPaperObligations.ts')
    expect(sync).toContain('syncCarPaperObligations')
    expect(sync).toContain('renewalMove')
  })

  test('manual bills oil/other maintenance only; agency expense stays', () => {
    const ui = read('admin/src/pages/Maintenance.tsx')
    const paperTypes = ui.slice(ui.indexOf('const PAPER_TYPES'), ui.indexOf('const typeLabel'))
    for (const type of ['Insurance', 'Vignette', 'VisiteTechnique', 'LoanPayment', 'Rent', 'Salaries']) {
      expect(paperTypes).toContain(`MaintenanceExpenseType.${type}`)
    }
    // Recurrent work keeps oil + visite work.
    const scheduleTypes = ui.slice(ui.indexOf('const SCHEDULE_TYPES'), ui.indexOf('const PAPER_TYPES'))
    expect(scheduleTypes).toContain('MaintenanceExpenseType.Oil')
    expect(scheduleTypes).toContain('MaintenanceExpenseType.VisiteTechnique')
    // Manual agency (no car) expense door unchanged.
    expect(ui).toContain('<MenuItem value="agency">{strings.GENERAL_EXPENSE}</MenuItem>')
  })

  test('types carry newExpiryDate + paperRows (lane A coordination)', () => {
    const types = read('packages/bookcars-types/index.ts')
    expect(count(types, 'newExpiryDate?: Date | string')).toBe(3)
    expect(types).toContain('export interface CarPaperRow')
    expect(types).toContain('paperRows?: CarPaperRow[]')
    expect(types).toContain('paperNewExpiryDate?: Date | string')
  })

  test('new strings exist in all four languages', () => {
    const car = read('admin/src/lang/create-car.ts')
    for (const key of ['PAPER_AMOUNT:', 'GPS_NEXT_DUE:', 'PAPER_AUTO_EXPENSE_NOTE:', 'PAPER_AMOUNT_NEEDS_EXPIRY:', 'CAR_MORE_OPTIONAL:']) {
      expect(count(car, key)).toBe(4)
    }
    expect(count(car, 'PAPER_ADD_NEW:')).toBe(4)
  })
})
