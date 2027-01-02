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
    phone: '0661000000',
    fiscalAddress: '12 rue des Oliviers, Tanger',
    ice: '001234567000089',
    registreCommerce: '12345',
    identifiantFiscal: '5678901',
    patente: '90123456',
    stampFile: 'stamp.png',
    whatsappNumber: '+212661000000',
    rib: '230780123456789012345678',
  },
  bankIban: null,
  locationNames: ['Agence Tanger Centre'],
  cars: [{
    name: 'Dacia Logan',
    licensePlate: '12345-A-6',
    dailyPrice: 300,
    deposit: 5000,
    available: true,
    insuranceType: 'tousRisques',
    insurancePolicyNumber: 'POL-1',
    insuranceExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    franchiseAmount: 5000,
    technicalInspectionExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    vignetteExpiryDate: new Date(Date.now() + 395 * 86400000).toISOString().slice(0, 10),
    image: 'logan.jpg',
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

describe('first-run setup help (23 Dec 2026)', () => {
  test('complete real data ticks all 9 steps', () => {
    const progress = computeSetupProgress(completeSnapshot())
    expect(progress.total).toBe(9)
    expect(progress.doneCount).toBe(9)
    expect(progress.complete).toBe(true)
    expect(progress.nextStepId).toBeNull()
    expect(progress.steps.map((s) => s.id)).toEqual([
      'profile', 'whatsapp-rib', 'locations', 'cars', 'clients',
      'logins', 'cash', 'first-contract', 'go-live',
    ])
  })

  test('unknown/unreadable is never done and never crashes', () => {
    for (const snapshot of [null, undefined, {}, { supplier: null, cars: null }]) {
      const progress = computeSetupProgress(snapshot as never)
      expect(progress.doneCount).toBe(0)
      expect(progress.complete).toBe(false)
      expect(progress.steps.every((s) => s.status === 'unknown')).toBe(true)
    }
    const malformed = computeSetupProgress({
      supplier: 'nope', cars: [null, 42], clients: 'x', bookings: [null],
    } as never)
    expect(malformed.complete).toBe(false)
  })

  test('TEST/.local placeholders do not tick profile or locations', () => {
    const snapshot = completeSnapshot()
    snapshot.supplier.fullName = 'TEST Agency'
    snapshot.supplier.email = 'admin@fleetrent.local'
    snapshot.locationNames = ['TEST location']
    const progress = computeSetupProgress(snapshot)
    const byId = Object.fromEntries(progress.steps.map((s) => [s.id, s]))
    expect(byId.profile.status).toBe('todo')
    expect(byId.profile.missing).toEqual(expect.arrayContaining(['LEGAL_NAME', 'EMAIL']))
    expect(byId.locations.status).toBe('todo')
    // Lane B 29 Dec: essential steps (location/car/WhatsApp) come
    // before the fiscal profile in the next-action order.
    expect(progress.nextStepId).toBe('locations')
  })

  test('partial car reports only the best car gaps; zero-franchise type needs none', () => {
    const snapshot = completeSnapshot()
    snapshot.cars = [
      { ...snapshot.cars[0], documents: [], insurancePolicyNumber: '' },
      { name: 'Bare', available: false } as never,
    ]
    let progress = computeSetupProgress(snapshot)
    let cars = progress.steps.find((s) => s.id === 'cars')
    expect(cars?.status).toBe('todo')
    expect(cars?.missing).toEqual(expect.arrayContaining(['INSURANCE_POLICY', 'CAR_SCAN']))
    expect(cars?.missing).not.toContain('PLATE')

    snapshot.cars = [{ ...completeSnapshot().cars[0], insuranceType: 'zeroFranchise', franchiseAmount: 0 }]
    progress = computeSetupProgress(snapshot)
    cars = progress.steps.find((s) => s.id === 'cars')
    expect(cars?.status).toBe('done')
  })

  test('logins need active owner AND manager; cash opening may be 0', () => {
    const snapshot = completeSnapshot()
    snapshot.memberships = [
      { role: 'owner', status: 'active' },
      { role: 'manager', status: 'suspended' },
    ]
    snapshot.currentRole = 'owner'
    const progress = computeSetupProgress(snapshot)
    const logins = progress.steps.find((s) => s.id === 'logins')
    expect(logins?.status).toBe('todo')
    expect(logins?.missing).toEqual(['MANAGER'])
    expect(progress.steps.find((s) => s.id === 'cash')?.status).toBe('done')
  })

  test('route, nav, banner and deep links are wired to real screens', () => {
    expect(read('admin/src/App.tsx')).toContain("{ path: 'setup', element: <Setup /> }")
    const header = read('admin/src/components/Header.tsx')
    expect(header).toContain("{ path: '/setup', label: strings.SETUP")
    expect(read('admin/src/pages/Dashboard.tsx')).toContain('<SetupBanner />')
    const page = read('admin/src/pages/Setup.tsx')
    // Lane B 29 Dec: direct create doors (no empty-list click).
    for (const route of ['/create-location', '/locations', '/create-car', '/update-car?cr=', '/clients', '/team', '/caisse', '/create-booking', '/go-live', '/update-supplier?c=']) {
      expect(page).toContain(route)
    }
    const banner = read('admin/src/components/SetupBanner.tsx')
    expect(banner).toContain('progress.complete')
    expect(banner).not.toContain('localStorage')
  })

  test('detection reuses existing services, permission-gated, fail-soft', () => {
    const hook = read('admin/src/hooks/useSetupProgress.ts')
    for (const call of [
      'SupplierService.getSupplier', 'BankDetailsService.getBankDetails',
      // Locations/cars/clients/cash/bookings now come from one
      // aggregate instead of five per-service list calls.
      'ReportService.setupCandidates',
      'AgencyMembershipService.list', 'CommercialService.getPreflight',
    ]) {
      expect(hook).toContain(call)
    }
    // The aggregate must still feed every detection step.
    for (const assigned of [
      'snapshot.cars = candidates.cars',
      'snapshot.clients = candidates.clients',
      'snapshot.locations = candidates.locations',
      'snapshot.cashSessions = candidates.hasCashSession',
      'snapshot.bookings = candidates.hasCompletedBooking',
    ]) {
      expect(hook).toContain(assigned)
    }
    expect(hook).toContain('AgencyPermission.ReadAgencyProfile')
    // Cash detection is now the aggregate's hasCashSession boolean
    // behind the eligible-role gate (Owner/Manager/Accountant/
    // Admin/Supplier), not a ReadCash-gated cash list call; the
    // aggregate read itself fails soft to unknown.
    expect(hook).toContain('bookcarsTypes.AgencyRole.Accountant')
    expect(hook).toContain('orNull(() => ReportService.setupCandidates')
    expect(hook).not.toContain('helper.error')
  })

  test('setup strings exist in fr/ar/en/es with the same keys', () => {
    const lang = read('admin/src/lang/setup.ts')
    for (const code of ['fr', 'ar', 'en', 'es']) {
      expect(lang).toContain(`  ${code}: {`)
    }
    for (const key of ['STEP1_TITLE', 'STEP9_BODY', 'BANNER_TITLE', 'FIELD_STAMP', 'FIELD_GOLIVE']) {
      expect(lang.match(new RegExp(`${key}:`, 'g'))?.length).toBe(4)
    }
    expect(read('admin/src/lang/header.ts').match(/SETUP:/g)?.length).toBe(4)
  })
})
