import fs from 'node:fs'
import path from 'node:path'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// R16 i18n - English leaks: approvals Charge subject, overlap 409,
// import field/code labels. Unit + source pins (no DB).
const LANGS = ['fr', 'ar', 'es'] as const

describe('R16 overlap 409 localization', () => {
  it('overlap message is specific in fr/ar/es, never the generic', () => {
    for (const lang of LANGS) {
      const out = localizeErrorMessage('The car is no longer available for the selected rental dates', 409, lang)
      expect(out.specific).toBe(true)
      expect(out.message).not.toContain('no longer available')
      expect(out.message.length).toBeGreaterThan(30)
    }
    expect(localizeErrorMessage('The car is no longer available for the selected rental dates', 409, 'ar').message)
      .toContain('السيارة')
  })

  it('coded BOOKING_CONFLICT / EXTENSION_CONFLICT localize by code', () => {
    for (const lang of LANGS) {
      expect(localizeErrorMessage('BOOKING_CONFLICT: The car is no longer available', 409, lang).specific).toBe(true)
      const ext = localizeErrorMessage(
        'EXTENSION_CONFLICT: The car is no longer available for the selected rental dates — reserved by booking GA-123 from 2027-01-02T10:00:00.000Z. Latest free return: 2027-01-02T09:00:00.000Z.',
        409, lang,
      )
      expect(ext.specific).toBe(true)
      expect(ext.message).toContain('GA-123')
      expect(ext.message).not.toContain('Latest free return')
    }
  })

  it('maintenance / expired-document conflicts keep their detail', () => {
    const overdue = localizeErrorMessage(
      'The car has an overdue maintenance schedule (Vidange: overdue 2026-12-01) and cannot be booked until it is serviced', 409, 'fr')
    expect(overdue.specific).toBe(true)
    expect(overdue.message).toContain('Vidange')
    const doc = localizeErrorMessage(
      'The car has an expired document (Assurance: expired 2026-11-30) and cannot be booked until it is renewed', 409, 'ar')
    expect(doc.specific).toBe(true)
    expect(doc.message).toContain('Assurance')
  })
})

describe('R16 import report localization', () => {
  const cases: Array<[string, string]> = [
    ['Missing required field: licensePlate', 'licensePlate'],
    ['Invalid dailyPrice: "abc"', 'dailyPrice'],
    ['Invalid date for from: "32/13/2027" (expected YYYY-MM-DD)', 'from'],
    ['Unknown car plate for this agency: "99999-Z-9"', '99999-Z-9'],
    ['Duplicate email in file: "a@b.ma" (first seen at row 3)', 'a@b.ma'],
    ['Car unavailable for these dates: conflicts with an existing booking', ''],
    ['Client could not be created (status 409)', ''],
    ['Import rolled back after a failure at row 5: 2 created row(s) removed - nothing from this file was kept', '5'],
    ['Missing required column: email (columns found: fullName, phone)', 'email'],
    ['Only .xlsx files are accepted', ''],
  ]
  it('every import shape is specific in fr/ar/es and keeps its data', () => {
    for (const [message, keep] of cases) {
      for (const lang of LANGS) {
        const out = localizeErrorMessage(message, 400, lang)
        expect(out.specific).toBe(true)
        if (keep) {
          expect(out.message).toContain(keep)
        }
      }
      const ar = localizeErrorMessage(message, 400, 'ar')
      expect(ar.message).toMatch(/[؀-ۿ]/)
    }
  })
})

describe('R16 source pins', () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

  it('approvals subjectLabel follows request language, English unchanged', () => {
    const src = read('backend/src/controllers/approvalController.ts')
    expect(src).toContain("charge: 'Charge'")
    expect(src).toContain("charge: 'رسوم'")
    expect(src).toContain('resolveRequestLanguage(req)')
    expect(src).not.toContain('`Charge \\u2014 ${ref}`')
  })

  it('import field/code are structured, not glued into the message', () => {
    const src = read('backend/src/utils/importWorkbook.ts')
    expect(src).not.toContain("join(' / ')")
    expect(src).toContain("code: 'BOOKING_CONFLICT'")
    const ui = read('admin/src/pages/Imports.tsx')
    expect(ui).toContain('strings.CODE')
    expect(ui).toContain('err.code')
    const lang = read('admin/src/lang/imports.ts')
    for (const code of ["CODE: 'Code'", "CODE: 'الرمز'", "CODE: 'Código'"]) {
      expect(lang).toContain(code)
    }
  })

  it('no raw English operator strings left in swept surfaces', () => {
    expect(read('admin/src/components/ContactForm.tsx')).not.toContain('aria-label="Send"')
    expect(read('frontend/src/components/Footer.tsx')).not.toContain('>Contact<')
    expect(read('frontend/src/pages/Home.tsx')).not.toContain("'Call us'")
    expect(read('admin/src/pages/Payments.tsx')).toContain('localizeConflictReason')
    expect(read('admin/src/components/RecordPaymentDialog.tsx')).toContain('localizeConflictReason')
  })
})
