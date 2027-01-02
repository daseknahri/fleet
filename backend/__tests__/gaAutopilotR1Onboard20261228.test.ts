import { describe, expect, test } from '@jest/globals'
import { computeSetupProgress } from '../../admin/src/utils/setupProgress'
import {
  evaluatePreflight, isRealMoroccanWhatsapp, ribReadiness, smtpStatus,
} from '../src/utils/commercial'

// GA autopilot round 1 lane D (28 Dec 2026): onboarding readiness
// truth. Setup ticks and the go-live gate must agree with what the
// storefront actually shows a customer.
const readySnapshot = () => ({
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
    publiclyListed: true as boolean | undefined,
  },
  bankIban: '',
  locations: [{
    name: 'Agence Tanger Centre',
    values: [
      { language: 'fr', value: 'Agence Tanger Centre' },
      { language: 'ar', value: 'وكالة طنجة' },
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
    images: [] as string[],
    locations: [{ _id: 'loc1' }],
    insuranceType: 'tousRisques',
    insurancePolicyNumber: 'POL-1',
    insuranceExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    franchiseAmount: 5000,
    technicalInspectionExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    vignetteExpiryDate: new Date(Date.now() + 395 * 86400000).toISOString().slice(0, 10),
    documents: [{ file: 'carte-grise.pdf' }],
    comingSoon: false as boolean | undefined,
    fullyBooked: false as boolean | undefined,
    operationalStatus: 'inService' as string | undefined,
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

const stepOf = (p: ReturnType<typeof computeSetupProgress>, id: string) => (
  p.steps.find((s) => s.id === id)
)

describe('setup readiness vs storefront visibility', () => {
  test('baseline ready agency is ready to receive bookings', () => {
    const p = computeSetupProgress(readySnapshot())
    expect(stepOf(p, 'cars')?.status).toBe('done')
    expect(p.readyToReceiveBookings).toBe(true)
  })

  test.each([
    ['comingSoon', { comingSoon: true }],
    ['fullyBooked', { fullyBooked: true }],
    ['maintenance', { operationalStatus: 'maintenance' }],
    ['stopped', { operationalStatus: 'stopped' }],
  ])('a %s car never ticks the cars step', (_label, patch) => {
    const snap = readySnapshot()
    Object.assign(snap.cars[0], patch)
    const p = computeSetupProgress(snap)
    expect(stepOf(p, 'cars')?.status).toBe('todo')
    expect(p.readyToReceiveBookings).toBe(false)
  })

  test('legacy car without visibility fields keeps the old rule', () => {
    const snap = readySnapshot()
    delete snap.cars[0].comingSoon
    delete snap.cars[0].fullyBooked
    delete snap.cars[0].operationalStatus
    expect(stepOf(computeSetupProgress(snap), 'cars')?.status).toBe('done')
  })

  test('hidden storefront is not ready and says why', () => {
    const snap = readySnapshot()
    snap.supplier.publiclyListed = false
    const p = computeSetupProgress(snap)
    expect(p.readyToReceiveBookings).toBe(false)
    expect(stepOf(p, 'profile')?.status).toBe('todo')
    expect(stepOf(p, 'profile')?.missing).toContain('STOREFRONT_HIDDEN')
  })

  test('absent publiclyListed stays listed (legacy default)', () => {
    const snap = readySnapshot()
    delete snap.supplier.publiclyListed
    const p = computeSetupProgress(snap)
    expect(stepOf(p, 'profile')?.status).toBe('done')
    expect(p.readyToReceiveBookings).toBe(true)
  })
})

describe('go-live gate strictness aligned with setup', () => {
  test('whatsapp: Moroccan real only', () => {
    expect(isRealMoroccanWhatsapp('+212661428579')).toBe(true)
    expect(isRealMoroccanWhatsapp('0661428579')).toBe(true)
    expect(isRealMoroccanWhatsapp('12345678')).toBe(false) // old >=8 digits passed
    expect(isRealMoroccanWhatsapp('+33612345678')).toBe(false) // foreign
    expect(isRealMoroccanWhatsapp('0600000000')).toBe(false) // placeholder
    expect(isRealMoroccanWhatsapp('')).toBe(false)
  })

  test('rib: one single real 24-digit RIB across homes', () => {
    const rib = '230780123456789012345678'
    expect(ribReadiness([rib, ''])).toEqual({ configured: true, mismatch: false })
    expect(ribReadiness([`MA64${rib}`])).toEqual({ configured: true, mismatch: false })
    expect(ribReadiness([rib, `MA64${rib}`])).toEqual({ configured: true, mismatch: false })
    expect(ribReadiness([rib, '310780123456789012345678']))
      .toEqual({ configured: false, mismatch: true })
    expect(ribReadiness(['1234567890'])).toEqual({ configured: false, mismatch: false })
    expect(ribReadiness([])).toEqual({ configured: false, mismatch: false })
  })

  const preflight = (availableCars: number) => evaluatePreflight({
    testCarsAvailable: 0,
    availableCars,
    testLocations: 0,
    seedSupplierPresent: false,
    seedSupplierPubliclyListed: false,
    whatsappConfigured: true,
    whatsappIsTest: false,
    ribConfigured: true,
    ribIsTest: false,
    fiscalComplete: true,
    insuranceExtrasPricedCars: 0,
    smtp: smtpStatus({
      host: 'smtp.example.ma', port: 587, user: 'u', pass: 'p', from: 'no-reply@example.ma',
    }),
    stripeEnabled: false,
    paypalEnabled: false,
    brandName: 'Atlas Location',
    contactEmail: 'contact@atlas-location.ma',
    entityComplete: true,
    legalReviewed: true,
    priceRuled: true,
    subscriptionStatus: 'trial',
    backupLastAt: new Date().toISOString(),
    now: new Date(),
  })

  test('empty fleet blocks go-live even when everything else passes', () => {
    const empty = preflight(0)
    expect(empty.checks.find((c) => c.id === 'fleet')?.status).toBe('fail')
    expect(empty.checks.find((c) => c.id === 'fleet')?.severity).toBe('blocking')
    expect(empty.ready).toBe(false)
    expect(preflight(1).ready).toBe(true)
  })
})
