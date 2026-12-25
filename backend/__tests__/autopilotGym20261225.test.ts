import fs from 'fs'
import path from 'path'
import { journalOutStoredKey } from '../src/utils/journalOut'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Autopilot gym 2026-12-25 - idempotency scope + search separators', () => {
  it('journal Out stored key is supplier-namespaced and hash-full', () => {
    const a = journalOutStoredKey('supplier-a', 'credit-refund-key-1')
    const b = journalOutStoredKey('supplier-b', 'credit-refund-key-1')
    expect(a).not.toBe(b)
    expect(a).toContain('supplier-a')
    expect(a.length).toBeLessThanOrEqual(200)
    // Keys differing only after char 200 must not collide (no truncation).
    const long1 = journalOutStoredKey('supplier-a', `${'x'.repeat(210)}1`)
    const long2 = journalOutStoredKey('supplier-a', `${'x'.repeat(210)}2`)
    expect(long1).not.toBe(long2)
    const src = read('src/utils/journalOut.ts')
    // Legacy rows match only inside the same supplier.
    expect(src).toContain('idempotencyKey: input.idempotencyKey, supplier: input.supplier')
    expect(src).not.toContain('idempotencyKey.slice(0, 200)')
  })

  it('client credit debit cannot false-duplicate across agencies', () => {
    const src = read('src/controllers/clientCreditController.ts')
    expect(src).toContain('creditStoredKey')
    expect(src).toContain('creditKeyForms(supplier, idempotencyKey)')
    // The 11000 rescue re-checks same-supplier before duplicate.
    expect(src).toContain('const raced = verdict(await findExisting())')
    expect(src).not.toContain("if ((err as { code?: number })?.code === 11000) return 'duplicate'")
    // Rent leg is namespaced too (global RentalPayment index).
    expect(src).toContain('rent-${creditStoredKey(supplier, idempotencyKey)}')
  })

  it('global search matches spaced or compact phone/plate/CIN', () => {
    const src = read('src/controllers/globalSearchController.ts')
    expect(src).toContain('flexPattern')
    expect(src).toContain('phone: { $regex: flexPattern')
    expect(src).toContain('whatsappNumber: { $regex: flexPattern')
    expect(src).toContain('licensePlate: { $regex: flexPattern')
    expect(src).toContain('cinNumber: { $regex: flexPattern')
    // Names/reference keep the exact escaped pattern.
    expect(src).toContain('fullName: { $regex: pattern')
    expect(src).toContain('reference: { $regex: pattern')
    // The flexible regex itself: spaced query form matches compact stored.
    const compact = '06 12-34'.replace(/[\s-]+/g, '')
    const flex = new RegExp(compact.split('').join('[\\s-]*'), 'i')
    expect(flex.test('0612345678')).toBe(true)
    expect(flex.test('06 12 34 56 78')).toBe(true)
    expect(flex.test('0699999999')).toBe(false)
  })
})
