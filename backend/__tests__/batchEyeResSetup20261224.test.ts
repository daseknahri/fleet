import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { computeSetupProgress } from '../../admin/src/utils/setupProgress'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const base = () => ({
  supplier: {
    fullName: 'Atlas Location SARL',
    email: 'contact@atlas-location.ma',
    phone: '0661428579',
    fiscalAddress: '12 rue des Oliviers, Tanger',
    ice: '001234567000089',
    registreCommerce: '12345',
    identifiantFiscal: '5678901',
    patente: '90123456',
    stampFile: 'stamp.png',
    whatsappNumber: '+212661428579',
    rib: '230780123456789012345678',
  },
  bankIban: '',
  locationNames: ['Agence Tanger Centre'],
  cars: [] as unknown[],
  clients: [] as unknown[],
  memberships: [
    { role: 'owner', status: 'active' },
    { role: 'manager', status: 'active' },
  ],
  currentRole: 'owner',
  cashSessions: [] as unknown[],
  bookings: [] as unknown[],
  preflightReady: false,
})

const byId = (snapshot: never) => Object.fromEntries(
  computeSetupProgress(snapshot).steps.map((s) => [s.id, s]),
)

describe('batch eye reservation+setup fixes (24 Dec 2026)', () => {
  test('RIB is exactly 24 digits: 25 digits and letters never tick; MA IBAN canonicalises', () => {
    for (const rib of [
      '2307801234567890123456789', // 25 digits
      '23078012345678901234567', // 23 digits
      'FR1420041010050500013M02606', // foreign IBAN
      '23078012345678901234567A', // letter inside
      '000000000000000000000000', // placeholder zeros
    ]) {
      const snapshot = base()
      snapshot.supplier.rib = rib
      expect(byId(snapshot as never)['whatsapp-rib'].missing).toContain('RIB')
    }
    const ok = base()
    ok.supplier.rib = '230 780 123456789012345678'
    expect(byId(ok as never)['whatsapp-rib'].status).toBe('done')
    // A Moroccan IBAN (MA + 2 check digits + the 24-digit RIB) names
    // the same account and ticks via canonicalRib; the two-homes
    // mismatch guard compares canonical forms.
    const iban = base()
    iban.supplier.rib = 'MA64230780123456789012345678'
    expect(byId(iban as never)['whatsapp-rib'].status).toBe('done')
  })

  test('ICE is 15 digits only: letters around 15 digits never tick', () => {
    for (const ice of ['ABC001234567000089', '001234567000089XYZ', '00123456700008', '0012345670000890', '111111111111111']) {
      const snapshot = base()
      snapshot.supplier.ice = ice
      expect(byId(snapshot as never).profile.missing).toContain('ICE')
    }
    const ok = base()
    ok.supplier.ice = '001 234567 000089'
    expect(byId(ok as never).profile.missing).not.toContain('ICE')
  })

  test('phone must be Moroccan and non-sequential', () => {
    for (const phone of [
      '+33612345678', // French
      '0612345678', // sequential subscriber
      '0601234567', // sequential run of 8
      '0654321098', // descending sequential
      '0606060606', // repeated pair
      '0812345678', // not a Moroccan 05/06/07 prefix
      '066123456', // too short
      '06612345678', // too long
    ]) {
      const snapshot = base()
      snapshot.supplier.phone = phone
      snapshot.supplier.whatsappNumber = phone
      const steps = byId(snapshot as never)
      expect(steps.profile.missing).toContain('PHONE')
      expect(steps['whatsapp-rib'].missing).toContain('WHATSAPP')
    }
    for (const phone of ['0661428579', '+212661428579', '00212661428579', '06 61 42 85 79', '0539142857']) {
      const snapshot = base()
      snapshot.supplier.whatsappNumber = phone
      expect(byId(snapshot as never)['whatsapp-rib'].missing).not.toContain('WHATSAPP')
    }
  })

  test('email needs a dot in the domain, no dot tricks', () => {
    for (const email of ['contact@atlas', 'contact@.ma', 'contact@atlas.', '.contact@atlas.ma', 'contact..x@atlas.ma', 'contact@atlas..ma', 'contact@atlas.local', 'contact atlas@atlas.ma']) {
      const snapshot = base()
      snapshot.supplier.email = email
      expect(byId(snapshot as never).profile.missing).toContain('EMAIL')
    }
    const ok = base()
    ok.supplier.email = 'first.last+tag@atlas-location.ma'
    expect(byId(ok as never).profile.missing).not.toContain('EMAIL')
  })

  test('nextStep is the first todo; unknowns never hijack it (retry handles them)', () => {
    const snapshot = base()
    // Profile unreadable (unknown), locations known-missing (todo).
    delete (snapshot as { supplier?: unknown }).supplier
    snapshot.locationNames = []
    const progress = computeSetupProgress(snapshot as never)
    expect(progress.steps[0].status).toBe('unknown')
    expect(progress.nextStepId).toBe('locations')
    // No todo at all, only unknowns: no next CTA, retry is the action.
    const unknownOnly = computeSetupProgress(null)
    expect(unknownOnly.nextStepId).toBeNull()
    expect(unknownOnly.unknownCount).toBe(9)
    const page = read('admin/src/pages/Setup.tsx')
    expect(page).toContain('progress.unknownCount > 0')
    expect(page).toContain('onClick={reload}')
  })

  test('money unknown: no false zeros, no no-deposit claim, complete disabled', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('const moneyKnown = !!money')
    expect(ui).toContain('strings.MONEY_UNKNOWN')
    // Zero-deposit claim only when money is known.
    expect(ui).toContain("moneyKnown && depositState === 'none'")
    expect(ui).not.toContain('depositAmount === undefined || depositAmount === null || Number(depositAmount) <= 0')
    // Complete button + ask + action all refuse unknown money.
    expect(ui).toContain('disabled={busy || loading || !moneyKnown')
    expect(ui.match(/if \(!money\) \{/g)?.length).toBeGreaterThanOrEqual(2)
    // Deposit fields blank (unknown), not 0.
    expect(ui).toContain('value={moneyKnown ? heldAuto : \'\'}')
    const update = read('admin/src/pages/UpdateBooking.tsx')
    expect(update).toContain('Money unknown is not paid-zero')
  })

  test('paid chip is rent + charge cash, labelled; charge currency locked to booking', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('const paidTotal = Math.round((paidRent + chargeCash) * 100) / 100')
    expect(ui).toContain('strings.MONEY_PAID_RENT')
    expect(ui).toContain('strings.MONEY_PAID_CHARGES_CASH')
    expect(ui).toContain('label={paidLabel}')
    // No free MAD/EUR/USD choice; create sends the booking currency.
    expect(ui).not.toContain('<MenuItem value="EUR">EUR</MenuItem>')
    expect(ui).toContain('value={cur} disabled')
    // R35: fallback is the configured base currency, not literal MAD.
    expect(ui).toContain('currency: money?.currency || env.CURRENCY')
    const lang = read('admin/src/lang/contract-operations.ts')
    for (const key of ['MONEY_UNKNOWN', 'MONEY_PAID_RENT', 'MONEY_PAID_CHARGES_CASH']) {
      expect(lang.match(new RegExp(`${key}:`, 'g'))?.length).toBe(4)
    }
  })

  test('BookingList loadError resets and stale rows get a banner; phones bidi-isolated', () => {
    const list = read('admin/src/components/BookingList.tsx')
    expect(list).toContain('setLoadError(false)')
    expect(list.match(/LOAD_ERROR_STALE/g)?.length).toBe(2)
    expect(list).toContain('loadError && rows.length > 0')
    // Driver + delivery/collection phones isolated for Arabic RTL.
    expect(list.match(/isolateBidi\(String\(/g)?.length).toBeGreaterThanOrEqual(6)
    const lang = read('admin/src/lang/booking-list.ts')
    expect(lang.match(/LOAD_ERROR_STALE:/g)?.length).toBe(4)
  })
})
