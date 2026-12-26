import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 26 Dec 2026 screenshot (lane B): car form documents duplicated —
// three expiry date fields, then CarMedia repeating the same papers
// as a kind+expiry+upload list, with long help paragraphs. Compact:
// ONE documents block, one row per paper (label + date + its own
// upload, filed files inline view/delete, Other row), long help
// behind HelpIcon/details. UI compact only: paper/credit creation
// and pay-expiry model are on hold, existing data flows untouched.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('car documents compact rows (26 Dec 2026)', () => {
  test('CarMedia: per-kind rows, no kind select, no second expiry field', () => {
    const ui = read('admin/src/components/CarMedia.tsx')
    expect(ui).toContain('export const CarPaperRows')
    expect(ui).toContain('car-paper-row')
    expect(ui).toContain('car-paper-doc')
    // The old duplicated upload row is gone.
    expect(ui).not.toContain('car-media-kind')
    expect(ui).not.toContain('car-media-expiry')
    expect(ui).not.toContain('<Select')
    // Each dated paper + Other gets a row; upload is per kind and
    // carries that row date; renewed paper syncs the form date.
    for (const kind of ['Insurance', 'TechnicalInspection', 'Vignette', 'Other']) {
      expect(ui).toContain(`bookcarsTypes.CarDocumentKind.${kind}`)
    }
    expect(ui).toContain('uploadCarDocument(car._id!, file, kind, expiryDate)')
    expect(ui).toContain('handleExpiryChange(kind, new Date(res.data.expiryDate))')
    expect(ui).toContain('openAuthenticatedDocument')
    expect(ui).toContain('deleteCarDocument')
  })

  test('UpdateCar + CreateCar: one documents block, help collapsed', () => {
    for (const page of ['admin/src/pages/UpdateCar.tsx', 'admin/src/pages/CreateCar.tsx']) {
      const ui = read(page)
      expect(ui.split('strings.DOCUMENTS_HEADING').length - 1).toBe(1)
      // Long help is behind the (?) icon, not a paragraph.
      expect(ui).toContain('HelpIcon text={`${strings.DOCUMENTS_HELP} ${helpStrings.CAR_C30}`}')
      expect(ui).not.toContain('<p style={{ fontSize: 13, margin: \'8px 0 0\' }}>{strings.DOCUMENTS_HELP}</p>')
      // No separate full-width expiry pickers left.
      expect(ui).not.toContain('label={strings.INSURANCE_EXPIRY}')
      expect(ui).not.toContain('label={strings.TECHNICAL_INSPECTION_EXPIRY}')
      expect(ui).not.toContain('label={strings.VIGNETTE_EXPIRY}')
      expect(ui).toContain('onExpiryChange={handlePaperExpiryChange}')
      // Insurance long help collapsed into details.
      expect(ui).toContain('<details className="car-help-details">')
      expect(ui).toContain('strings.INSURANCE_HELP_TITLE')
    }
    const update = read('admin/src/pages/UpdateCar.tsx')
    expect(update).toContain('section="documents"')
    expect(update).toContain('expiries={{')
    const create = read('admin/src/pages/CreateCar.tsx')
    expect(create).toContain('<CarPaperRows')
    // 26 Dec 2026 late: files stage on create and upload after
    // save (uploadDisabled made "add file" do nothing on new cars).
    expect(create).not.toContain('uploadDisabled')
    expect(create).toContain('pendingDocuments')
    expect(create).toContain('strings.DOCUMENTS_AFTER_SAVE')
  })

  test('compact CSS: small rows, RTL logical properties', () => {
    const css = read('admin/src/assets/css/car-media.css')
    expect(css).toMatch(/\.car-paper-row \{[^}]*min-height: 44px/)
    expect(css).toContain('margin-inline-start: 12px')
    expect(css).toContain('text-align: start')
    expect(css).toContain('unicode-bidi: isolate')
    expect(css).not.toContain('.car-media-kind')
    const formCss = read('admin/src/assets/css/create-car.css')
    expect(formCss).toContain('.car-help-details summary')
    expect(formCss).toContain('.car-documents-hint')
  })

  test('new strings exist in all four languages', () => {
    const car = read('admin/src/lang/create-car.ts')
    expect(car.split('INSURANCE_HELP_TITLE:').length - 1).toBe(4)
  })
})
