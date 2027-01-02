import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { computeSetupProgress } from '../../admin/src/utils/setupProgress'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const completeSnapshot = () => ({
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
  cars: [{
    _id: 'car1',
    name: 'Dacia Logan',
    licensePlate: '12345-A-6',
    dailyPrice: 300,
    deposit: 5000,
    available: true,
    image: 'logan.jpg',
    images: [],
    insuranceType: 'tousRisques',
    insurancePolicyNumber: 'POL-1',
    insuranceExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    franchiseAmount: 5000,
    technicalInspectionExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    vignetteExpiryDate: new Date(Date.now() + 395 * 86400000).toISOString().slice(0, 10),
    documents: [{ file: 'carte-grise.pdf' }],
  }],
  clients: [{ cinNumber: 'K123456', passportNumber: null, licenseNumber: '12/345678' }],
  memberships: [
    { role: 'owner', status: 'active' },
    { role: 'manager', status: 'active' },
  ],
  currentRole: 'owner',
  cashSessions: [{ status: 'open', openingBalance: 0 }],
  bookings: [{ lifecycle: 'completed', status: 'paidInFull' }],
  preflightReady: true,
})

const byId = (snapshot: never) => Object.fromEntries(
  computeSetupProgress(snapshot).steps.map((s) => [s.id, s]),
)

describe('setup perfect-UI + pilot blockers (24 Dec 2026)', () => {
  test('complete data still ticks 9/9 with zero unknown', () => {
    const progress = computeSetupProgress(completeSnapshot() as never)
    expect(progress.doneCount).toBe(9)
    expect(progress.unknownCount).toBe(0)
    expect(progress.complete).toBe(true)
  })

  test('car without photos is not ready; available is reported last', () => {
    const snapshot = completeSnapshot()
    snapshot.cars[0].image = ''
    snapshot.cars[0].available = false
    snapshot.cars[0].dailyPrice = 0
    const cars = byId(snapshot as never).cars
    expect(cars.status).toBe('todo')
    expect(cars.missing).toContain('CAR_PHOTOS')
    expect(cars.missing).toContain('PRICE')
    expect(cars.missing[cars.missing.length - 1]).toBe('CAR')
    expect(cars.carId).toBe('car1')
  })

  test('expired insurance/technical/vignette never tick the car step', () => {
    const snapshot = completeSnapshot()
    snapshot.cars[0].insuranceExpiryDate = '2020-01-01'
    snapshot.cars[0].vignetteExpiryDate = '2020-01-31'
    const cars = byId(snapshot as never).cars
    expect(cars.status).toBe('todo')
    expect(cars.missing).toEqual(expect.arrayContaining(['INSURANCE_EXPIRY', 'VIGNETTE']))
  })

  test('short ICE, short RIB and placeholder WhatsApp do not tick', () => {
    const snapshot = completeSnapshot()
    snapshot.supplier.ice = '12345'
    snapshot.supplier.rib = '2307801234'
    snapshot.supplier.whatsappNumber = '0600000000'
    const steps = byId(snapshot as never)
    expect(steps.profile.missing).toContain('ICE')
    expect(steps['whatsapp-rib'].status).toBe('todo')
    expect(steps['whatsapp-rib'].missing).toEqual(expect.arrayContaining(['WHATSAPP', 'RIB']))
  })

  test('unreadable bank details: RIB is unknown, never falsely missing', () => {
    const snapshot = completeSnapshot()
    snapshot.supplier.rib = ''
    // Manager/accountant: bank details not read at all.
    delete (snapshot as { bankIban?: string }).bankIban
    const step = byId(snapshot as never)['whatsapp-rib']
    expect(step.status).toBe('unknown')
    expect(step.missing).toEqual([])
    // Read and empty + empty profile RIB: known missing.
    snapshot.bankIban = ''
    expect(byId(snapshot as never)['whatsapp-rib'].missing).toEqual(['RIB'])
  })

  test('unreadable memberships: logins unknown, not missing accounts', () => {
    const snapshot = completeSnapshot()
    delete (snapshot as { memberships?: unknown }).memberships
    snapshot.currentRole = 'accountant'
    const progress = computeSetupProgress(snapshot as never)
    const logins = progress.steps.find((s) => s.id === 'logins')
    expect(logins?.status).toBe('unknown')
    expect(logins?.missing).toEqual([])
    expect(progress.unknownCount).toBeGreaterThan(0)
    expect(progress.complete).toBe(false)
  })

  test('page: loading is not unknown, permission state, retry, next CTA, labelled links', () => {
    const page = read('admin/src/pages/Setup.tsx')
    expect(page).toContain('NO_PERMISSION_TITLE')
    expect(page).toContain('UNKNOWN_HINT')
    expect(page).toContain('setup-next-link')
    expect(page).toContain('onClick={reload}')
    expect(page).toContain('aria-label={`${strings.OPEN_PAGE} : ${info.title}`}')
    expect(page).toContain('/update-car?cr=')
    const hook = read('admin/src/hooks/useSetupProgress.ts')
    expect(hook).toContain('bannerEligible')
    expect(hook).toContain("snapshot.bankIban = bank.iban || ''")
    const banner = read('admin/src/components/SetupBanner.tsx')
    expect(banner).toContain('bannerEligible')
    expect(banner).toContain('NEXT_STEP')
    expect(banner).toContain('UNKNOWN_COUNT')
  })

  test('css: 44px targets and 16px text on setup controls', () => {
    const css = read('admin/src/assets/css/setup.css')
    expect(css).toContain('.setup-next-link')
    expect(css).toContain('min-height: 44px')
    expect(css).toContain('.setup-page { font-size: 16px')
    expect(css).toContain('.setup-retry')
  })

  test('new strings exist in fr/ar/en/es', () => {
    const lang = read('admin/src/lang/setup.ts')
    for (const key of ['RETRY', 'UNKNOWN_COUNT', 'UNKNOWN_HINT', 'NO_PERMISSION_TITLE', 'FIELD_CAR_PHOTOS']) {
      expect(lang.match(new RegExp(`${key}:`, 'g'))?.length).toBe(4)
    }
  })
})
