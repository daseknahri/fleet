import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 26 Dec 2026 23:13 UTC screenshot + "can't add file in car
// documents": the car form (insurance 2000, expiry 26/06/2027,
// tech/vignette date missing, GPS/other rows) showed unpaid /
// replace / date-missing chips and long help, and the upload
// button did nothing. Root cause: CreateCar hard-disabled uploads
// (uploadDisabled, no onUpload) until after first save, so a new
// car could never take a file from the form the user was filling.
// Fix: stage files in CreateCar, upload them right after create;
// one line per paper (name + status dot + amount + expiry +
// upload icon), no chips, help collapsed behind the (?) icon.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('car document upload + one-line papers (26 Dec 2026)', () => {
  test('CreateCar: no staged upload in the form; papers door after create (27 Dec dedup)', () => {
    const ui = read('admin/src/pages/CreateCar.tsx')
    expect(ui).not.toContain('uploadDisabled')
    expect(ui).not.toContain('pendingDocuments')
    // One next step after save: add papers/expenses in Expenses > Cars,
    // where the saved-car upload path (CarMedia) owns the files.
    expect(ui).toContain('simpleStrings.ADD_PAPERS_EXPENSES')
    expect(ui).toContain('/maintenance?tab=cars&car=${createdCarId}&add=car')
    const section = read('admin/src/components/CarExpensesSection.tsx')
    expect(section).toContain('<CarMedia car={car} section="documents" filesOnly />')
  })

  test('CarMedia: status dot only, no chips, upload icon, accept+validate', () => {
    const ui = read('admin/src/components/CarMedia.tsx')
    expect(ui).not.toContain('car-paper-chip')
    expect(ui).not.toContain('PAPER_NOT_PAID')
    expect(ui).not.toContain('PAPER_DATE_MISSING')
    expect(ui).not.toContain('PAPER_AUTO_EXPENSE_NOTE')
    expect(ui).toContain('car-paper-dot')
    expect(ui).toContain('pendingDocuments')
    expect(ui).toContain('accept={CAR_DOCUMENT_ACCEPT}')
    expect(ui).toContain('validateCarDocumentFile')
    expect(ui).toContain('PAPER_FILE_INVALID')
    // Saved-car path untouched: upload/delete/view endpoints.
    expect(ui).toContain('uploadCarDocument(car._id!, file, kind, expiryDate)')
    expect(ui).toContain('deleteCarDocument')
    expect(ui).toContain('openAuthenticatedDocument')
  })

  test('CSS: one line, 44px targets, RTL logical, Due uses MoneyCard not chips', () => {
    const css = read('admin/src/assets/css/car-media.css')
    // Exact-copy lane C: Due rows are MoneyCards (status chip inside
    // the card grammar); car-paper-chip markup is gone everywhere.
    expect(css).toContain('.car-paper-chip')
    const due = read('admin/src/components/RecurringObligations.tsx')
    expect(due).toContain('MoneyCard')
    expect(due).not.toContain('car-paper-chip')
    expect(css).toMatch(/\.car-paper-row \{[^}]*flex-wrap: nowrap/)
    expect(css).toMatch(/\.car-paper-row \{[^}]*min-height: 44px/)
    expect(css).toContain('.car-paper-dot')
    expect(css).toMatch(/\.car-paper-add \{[^}]*min-width: 44px/)
    expect(css).toMatch(/\.car-paper-add \{[^}]*min-height: 44px/)
    expect(css).toContain('text-align: start')
  })

  test('strings in all four languages', () => {
    const car = read('admin/src/lang/create-car.ts')
    expect(car.split('PAPER_FILE_INVALID:').length - 1).toBe(4)
    expect(car.split('DOCUMENTS_UPLOAD_FAILED:').length - 1).toBe(4)
    expect(car.split('DOCUMENTS_AFTER_SAVE:').length - 1).toBe(4)
  })

  test('backend upload route unchanged: auth, 10MB, kind/expiry', () => {
    const routes = read('backend/src/routes/carRoutes.ts')
    expect(routes).toContain('uploadCarDocument')
    expect(routes).toContain('10 * 1024 * 1024')
    const controller = read('backend/src/controllers/carController.ts')
    expect(controller).toContain('allowedLicenseExtensions')
    expect(controller).toContain('contentMatchesExtension(file.buffer, ext)')
  })
})
