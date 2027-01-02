import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import {
  computeSetupProgress,
  ESSENTIAL_STEP_IDS,
  FIRST_SUCCESS_STEP_IDS,
  LATER_STEP_IDS,
  NEXT_STEP_ORDER,
} from '../../admin/src/utils/setupProgress'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const car = {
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
  locations: ['loc1'],
}

const bilingualLocation = [{
  name: 'Agence Tanger Centre',
  values: [
    { language: 'fr', value: 'Agence Tanger Centre' },
    { language: 'ar', value: 'وكالة طنجة المركز' },
  ],
}]

// Brand-new agency: nothing filled, everything readable.
const fresh = () => ({
  supplier: {},
  bankIban: '',
  locations: [] as never[],
  cars: [] as never[],
  clients: [] as never[],
  memberships: [{ role: 'owner', status: 'active' }],
  currentRole: 'owner',
  cashSessions: [] as never[],
  bookings: [] as never[],
  preflightReady: false,
})

const essentialDone = () => ({
  ...fresh(),
  supplier: { whatsappNumber: '+212661000000', rib: '230780123456789012345678' },
  locations: bilingualLocation,
  cars: [car],
})

describe('lane B first-time simplification (29 Dec 2026)', () => {
  test('groups partition the 9 steps exactly once', () => {
    const all = [...ESSENTIAL_STEP_IDS, ...LATER_STEP_IDS, ...FIRST_SUCCESS_STEP_IDS]
    expect(all).toHaveLength(9)
    expect(new Set(all).size).toBe(9)
    expect(ESSENTIAL_STEP_IDS).toEqual(['locations', 'cars', 'whatsapp-rib'])
    expect([...NEXT_STEP_ORDER].sort()).toEqual([...all].sort())
    // Manager login is last: a solo owner is never blocked by it.
    expect(NEXT_STEP_ORDER[NEXT_STEP_ORDER.length - 1]).toBe('logins')
  })

  test('fresh agency: next step is the pickup location, not fiscal papers', () => {
    const progress = computeSetupProgress(fresh() as never)
    expect(progress.essentialDoneCount).toBe(0)
    expect(progress.essentialTotal).toBe(3)
    expect(progress.nextStepId).toBe('locations')
    expect(progress.readyToReceiveBookings).toBe(false)
    expect(progress.complete).toBe(false)
  })

  test('location done: next is the car even while profile is empty', () => {
    const progress = computeSetupProgress({ ...fresh(), locations: bilingualLocation } as never)
    expect(progress.essentialDoneCount).toBe(1)
    expect(progress.nextStepId).toBe('cars')
  })

  test('essential done: ready, 3/3, next defers to fiscal profile', () => {
    const progress = computeSetupProgress(essentialDone() as never)
    expect(progress.essentialDoneCount).toBe(3)
    expect(progress.readyToReceiveBookings).toBe(true)
    expect(progress.complete).toBe(false)
    expect(progress.nextStepId).toBe('profile')
  })

  test('profile done: go-live before first client; logins never hijack', () => {
    const supplier = {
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
    }
    let progress = computeSetupProgress({ ...essentialDone(), supplier } as never)
    expect(progress.nextStepId).toBe('go-live')
    progress = computeSetupProgress({ ...essentialDone(), supplier, preflightReady: true } as never)
    // Solo owner (no manager): first client wins over manager login.
    expect(progress.nextStepId).toBe('clients')
  })

  test('unknown essential step never hijacks the next action', () => {
    const progress = computeSetupProgress({ ...fresh(), locations: null } as never)
    expect(progress.steps.find((s) => s.id === 'locations')?.status).toBe('unknown')
    expect(progress.nextStepId).toBe('cars')
    expect(progress.essentialDoneCount).toBe(0)
  })

  test('done rules unchanged: incomplete car still blocks essential', () => {
    const progress = computeSetupProgress({
      ...essentialDone(),
      cars: [{ ...car, documents: [], insurancePolicyNumber: '' }],
    } as never)
    expect(progress.essentialDoneCount).toBe(2)
    expect(progress.readyToReceiveBookings).toBe(false)
    expect(progress.nextStepId).toBe('cars')
  })

  test('setup page: grouped, collapsed later, direct create doors', () => {
    const setup = read('admin/src/pages/Setup.tsx')
    expect(setup).toContain('ESSENTIAL_STEP_IDS')
    expect(setup).toContain('<details')
    expect(setup).toContain("'/create-location'")
    expect(setup).toContain("'/create-car'")
    expect(setup).toContain("'/create-booking'")
    expect(setup).toContain('essentialDoneCount')
    // Done steps carry no door; only the next step explains itself.
    expect(setup).toContain("step.status !== 'done'")
    expect(setup).toContain('isNext && <p>{info.body}</p>')
    const banner = read('admin/src/components/SetupBanner.tsx')
    expect(banner).toContain('essentialDoneCount')
    expect(banner).not.toContain('progress.doneCount')
  })

  test('new setup strings exist in all 4 languages', () => {
    const lang = read('admin/src/lang/setup.ts')
    for (const key of ['GROUP_NOW', 'GROUP_LATER', 'GROUP_SUCCESS', 'ESSENTIAL_PROGRESS', 'MISSING_MORE']) {
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
  })
})
