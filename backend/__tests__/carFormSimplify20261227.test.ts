import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 27 Dec 2026 screenshot: financing + documents + insurance
// company/policy in the car form - "What is this, you can't manage
// it there." Money is managed in Due/Finance, not the car form.
// Fix: documents one-line rows stay visible (paper amount/expiry
// auto-due unchanged); ALL financing fields + insurance
// provider/policy/type/franchise collapse into one optional
// "More" <details>, values preserved and editable there (form
// state + payload untouched, no data loss).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const pages = ['admin/src/pages/CreateCar.tsx', 'admin/src/pages/UpdateCar.tsx']

describe('car form simplify: financing+insurance into collapsed More (27 Dec 2026)', () => {
  test.each(pages)('%s: documents visible, financing+insurance inside collapsed More', (page) => {
    const ui = read(page)
    const docs = ui.indexOf('strings.DOCUMENTS_HEADING')
    const more = ui.indexOf('strings.CAR_MORE_OPTIONAL')
    expect(docs).toBeGreaterThan(-1)
    expect(more).toBeGreaterThan(docs)
    // One-line paper rows stay, before More, with amount/expiry.
    const rows = ui.indexOf('amounts={{ insurance', docs)
    expect(rows).toBeGreaterThan(docs)
    expect(rows).toBeLessThan(more)
    // Everything money/insurance-detail sits after the More summary.
    for (const marker of [
      'strings.FINANCING_HEADING',
      "register('financingInstalmentAmount')",
      "register('financingPurchasePrice')",
      "register('financingLender')",
      "register('insuranceProvider')",
      "register('insurancePolicyNumber')",
      'strings.INSURANCE_TYPE',
      "register('franchiseAmount')",
    ]) {
      expect(ui.indexOf(marker)).toBeGreaterThan(more)
    }
    // No nested financing-only details: one More disclosure.
    expect(ui).not.toContain('FINANCING_MORE_DETAILS')
    // Collapsed by default: the More details is not forced open
    // except to reveal validation errors inside it.
    const detailsTag = ui.slice(ui.lastIndexOf('<details', more), more)
    expect(detailsTag).not.toMatch(/\bopen(?![\w={])/)
    expect(ui).toContain('moreHasErrors')
  })

  test.each(pages)('%s: payload + load-back preserved (no data loss)', (page) => {
    const ui = read(page)
    // Financing + insurance values still sent on save.
    expect(ui).toContain('financingType')
    expect(ui).toContain('insuranceProvider: data.insuranceProvider')
    expect(ui).toContain('insurancePolicyNumber: data.insurancePolicyNumber')
    expect(ui).toContain('insuranceType:')
    // Paper amount/expiry auto-due inputs untouched.
    expect(ui).toContain('insuranceAmount')
    expect(ui).toContain('handlePaperAmountChange')
    expect(ui).toContain('handlePaperExpiryChange')
  })

  test('UpdateCar: saved financing/insurance values load back into More fields', () => {
    const ui = read('admin/src/pages/UpdateCar.tsx')
    expect(ui).toContain("setValue('financingType'")
    expect(ui).toContain("setValue('insuranceProvider'")
    expect(ui).toContain("setValue('insurancePolicyNumber'")
  })

  test('i18n: CAR_MORE_OPTIONAL in all 4 languages', () => {
    const lang = read('admin/src/lang/create-car.ts')
    expect(lang.match(/CAR_MORE_OPTIONAL:/g)).toHaveLength(4)
  })
})
