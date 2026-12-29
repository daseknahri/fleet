import fs from 'node:fs'
import path from 'node:path'
import { rankSetupCars, setupCarScore } from '../src/utils/setupCandidates'

// R5 dashboard/pricing truth (29 Dec 2026, gap-hunt #5/#8/#9/#10) —
// pure pins: setup ranking finds a complete car beyond any sample,
// and the client surfaces carry no weaker money fallback / infinite
// loading / French-only empty-fleet copy.

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

const completeCar = {
  name: 'Complete',
  image: 'cover.jpg',
  licensePlate: '12345-A-6',
  dailyPrice: 300,
  deposit: 2000,
  available: true,
  insuranceType: 'tous risques',
  insurancePolicyNumber: 'POL-1',
  insuranceExpiryDate: new Date(Date.now() + 90 * 86400000),
  franchiseAmount: 5000,
  technicalInspectionExpiryDate: new Date(Date.now() + 90 * 86400000),
  vignetteExpiryDate: new Date(Date.now() + 90 * 86400000),
  documents: [{ file: 'scan.pdf' }],
  locations: ['loc-1'],
}

describe('R5 setup candidate ranking', () => {
  it('a complete car scores the maximum and ranks first beyond row 200', () => {
    const incomplete = Array.from({ length: 250 }, (_, i) => ({
      name: `Incomplete ${i}`,
      available: false,
    }))
    const ranked = rankSetupCars([...incomplete, completeCar])
    expect(ranked[0].name).toBe('Complete')
    expect(setupCarScore(completeCar)).toBe(13)
    expect(ranked.length).toBe(20)
  })

  it('expired papers do not score as complete', () => {
    const expired = {
      ...completeCar,
      insuranceExpiryDate: new Date(Date.now() - 86400000),
    }
    expect(setupCarScore(expired)).toBeLessThan(setupCarScore(completeCar))
  })
})

describe('R5 client truth pins', () => {
  it('dashboard has no client money formula and no full-list fetches', () => {
    const dashboard = read('admin/src/pages/Dashboard.tsx')
    expect(dashboard).not.toContain('bookingMoneyRemaining')
    expect(dashboard).not.toContain('loadPayments')
    expect(dashboard).not.toContain('RentalPaymentService.list')
    expect(dashboard).not.toContain('CashService.listSessions')
    expect(dashboard).not.toContain('MaintenanceScheduleService.list')
    expect(dashboard).toContain('outstandingBalance')
    expect(dashboard).toContain('SUMMARY_ROLE_DENIED')
  })

  it('pricing has an error state with retry, not infinite loading', () => {
    const pricing = read('frontend/src/pages/Pricing.tsx')
    expect(pricing).toContain("'error'")
    expect(pricing).toContain('LOAD_ERROR')
    expect(pricing).toContain('RETRY')
  })

  it('empty-fleet copy exists in Arabic and Spanish, home uses it', () => {
    const brand = read('frontend/src/config/brandCore.ts')
    expect(brand).toContain('emptyFleetAr')
    expect(brand).toContain('VITE_BC_BRAND_EMPTY_FLEET_AR')
    expect(brand).toContain('emptyFleetEs')
    const home = read('frontend/src/pages/Home.tsx')
    expect(home).toContain('brand.emptyFleetAr')
    expect(home).toContain('FLEET_GENERIC')
  })

  it('expense wizard sends the optional contract link', () => {
    const wizard = read('admin/src/components/AddExpenseWizard.tsx')
    expect(wizard).toContain('CONTRACT_OPTIONAL')
    expect(wizard).toContain('booking: bookingId')
  })

  it('setup progress uses the server candidate scan, not samples', () => {
    const hook = read('admin/src/hooks/useSetupProgress.ts')
    expect(hook).toContain('setupCandidates')
    expect(hook).not.toContain('SAMPLE_SIZE')
  })
})
