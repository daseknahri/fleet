import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { computeSetupProgress } from '../../admin/src/utils/setupProgress'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

// Lane D onboarding/commercial slice (28 Dec 2026): readiness truth
// vs a demo-gated competitor -- one single RIB, bilingual pickup
// location, car actually collectable, and "ready to receive
// bookings" before first-success proof exists.
const baseSnapshot = () => ({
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
  locations: [{
    name: 'Agence Tanger Centre',
    values: [
      { language: 'fr', value: 'Agence Tanger Centre' },
      { language: 'ar', value: 'وكالة طنجة المركز' },
    ],
  }],
  cars: [{
    _id: 'car1',
    name: 'Dacia Logan',
    licensePlate: '12345-A-6',
    dailyPrice: 300,
    deposit: 5000,
    available: true,
    image: 'logan.jpg',
    images: [],
    locations: [{ _id: 'loc1' }],
    insuranceType: 'tousRisques',
    insurancePolicyNumber: 'POL-1',
    insuranceExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    franchiseAmount: 5000,
    technicalInspectionExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    vignetteExpiryDate: new Date(Date.now() + 395 * 86400000).toISOString().slice(0, 10),
    documents: [{ file: 'carte-grise.pdf' }],
  }],
  clients: [] as never[],
  memberships: [
    { role: 'owner', status: 'active' },
    { role: 'manager', status: 'active' },
  ],
  currentRole: 'owner',
  cashSessions: [] as never[],
  bookings: [] as never[],
  preflightReady: false,
})

const byId = (snapshot: never) => Object.fromEntries(
  computeSetupProgress(snapshot).steps.map((s) => [s.id, s]),
)

describe('lane D onboarding readiness (28 Dec 2026)', () => {
  test('ready to receive bookings before any client/cash/contract exists', () => {
    const progress = computeSetupProgress(baseSnapshot() as never)
    expect(progress.readyToReceiveBookings).toBe(true)
    expect(progress.complete).toBe(false)
    expect(progress.setupTotal).toBe(6)
    // profile, whatsapp-rib, locations, cars, logins done; go-live todo
    expect(progress.setupDoneCount).toBe(5)
    // Next action is the go-live check, not "find a client first".
    expect(progress.nextStepId).toBe('go-live')
  })

  test('two different real RIBs never tick done (customer sees two accounts)', () => {
    const snapshot = baseSnapshot()
    snapshot.bankIban = '310780987654321098765432'
    const steps = byId(snapshot as never)
    expect(steps['whatsapp-rib'].status).toBe('todo')
    expect(steps['whatsapp-rib'].missing).toContain('RIB_MISMATCH')
    expect(computeSetupProgress(snapshot as never).readyToReceiveBookings).toBe(false)
  })

  test('MA IBAN wrapping the same RIB matches the profile RIB', () => {
    const snapshot = baseSnapshot()
    snapshot.bankIban = 'MA64 2307 8012 3456 7890 1234 5678'
    const steps = byId(snapshot as never)
    expect(steps['whatsapp-rib'].status).toBe('done')
  })

  test('French-only location is not done: invisible to Arabic customers', () => {
    const snapshot = baseSnapshot()
    snapshot.locations = [{
      name: 'Agence Tanger Centre',
      values: [{ language: 'fr', value: 'Agence Tanger Centre' }],
    }]
    const steps = byId(snapshot as never)
    expect(steps.locations.status).toBe('todo')
    expect(steps.locations.missing).toContain('LOCATION_LANG')
    expect(computeSetupProgress(snapshot as never).readyToReceiveBookings).toBe(false)
  })

  test('legacy locationNames-only snapshot keeps the old rule', () => {
    const snapshot = baseSnapshot() as Record<string, unknown>
    delete snapshot.locations
    const steps = byId(snapshot as never)
    expect(steps.locations.status).toBe('done')
  })

  test('available car with no pickup location is not bookable-ready', () => {
    const snapshot = baseSnapshot()
    snapshot.cars[0].locations = []
    const steps = byId(snapshot as never)
    expect(steps.cars.status).toBe('todo')
    expect(steps.cars.missing).toContain('CAR_LOCATION')
    // Available stays last in the missing list.
    expect(steps.cars.missing[steps.cars.missing.length - 1]).not.toBe('CAR')
  })

  test('car locations unread (undefined) does not block legacy snapshots', () => {
    const snapshot = baseSnapshot() as { cars: Record<string, unknown>[] }
    delete snapshot.cars[0].locations
    const steps = byId(snapshot as never)
    expect(steps.cars.status).toBe('done')
  })

  test('malformed snapshot fails soft: not ready, nothing done', () => {
    const progress = computeSetupProgress(null)
    expect(progress.readyToReceiveBookings).toBe(false)
    expect(progress.setupDoneCount).toBe(0)
    expect(progress.setupTotal).toBe(6)
  })

  test('hook feeds localized locations; UI surfaces the ready state', () => {
    expect(read('admin/src/hooks/useSetupProgress.ts')).toContain('snapshot.locations')
    expect(read('admin/src/pages/Setup.tsx')).toContain('READY_TO_RECEIVE')
    expect(read('admin/src/components/SetupBanner.tsx')).toContain('readyToReceiveBookings')
    const lang = read('admin/src/lang/setup.ts')
    for (const key of ['FIELD_RIB_MISMATCH', 'FIELD_LOCATION_LANG', 'FIELD_CAR_LOCATION', 'READY_TO_RECEIVE']) {
      expect(lang.split(key).length - 1).toBe(4)
    }
  })
  test('locations list API populates every language value (live wiring)', () => {
    const controller = read('backend/src/controllers/locationController.ts')
    const getLocations = controller.slice(
      controller.indexOf('export const getLocations ='),
      controller.indexOf('export const getLocationsWithPosition'),
    )
    // Declared Location.values is LocationValue[]; raw ObjectIds made
    // the French+Arabic setup check unpassable on live data.
    expect(getLocations).toContain("as: 'values'")
  })
})
