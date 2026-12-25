import fs from 'fs'
import path from 'path'

// Operator-test 25 Dec 2026, lane C: pricing single truth, storefront
// grammar/claims, cars filter clutter, approvals grammar, H1s, setup
// next-step label. Source assertions (same pattern as the other
// 20261225 suites) so the copy/structure cannot silently regress.
const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

describe('Opfix25 lane C - pricing/storefront/clutter', () => {
  it('admin pricing is the single founding offer from the commercial API, no $10 Basic', () => {
    const page = read('admin/src/pages/Pricing.tsx')
    const lang = read('admin/src/lang/pricing.ts')
    const service = read('admin/src/services/CommercialService.ts')
    expect(lang).not.toContain('$10')
    expect(lang).not.toContain('BASIC_PLAN')
    expect(lang).not.toContain('FREE_PLAN')
    expect(page).not.toContain('BASIC_PLAN')
    // Price comes from the commercial pricing API/config, never a
    // hardcoded amount in the page or its copy.
    expect(service).toContain("'/api/commercial/pricing'")
    expect(page).toContain('getPricing')
    expect(page).toContain('monthlyAmount')
    expect(page).not.toContain('149')
    expect(lang).not.toContain('149')
    // Honest states: loading + load error, not a stale invented price.
    expect(page).toContain('LOAD_ERROR')
  })

  it('storefront pricing note carries no second hardcoded amount', () => {
    const lang = read('frontend/src/lang/pricing.ts')
    expect(lang).not.toContain('149')
    expect(lang).not.toContain('$10')
  })

  it('storefront fleet count has singular forms in every language', () => {
    const lang = read('frontend/src/lang/home.ts')
    const home = read('frontend/src/pages/Home.tsx')
    for (const key of ['WHY_FLEET_ONE', 'TRUST_STRIP_ONE', 'SERVICES_FLEET_ONE']) {
      // one definition per language (fr/ar/en/es)
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
    expect(lang).toContain('1 car across Morocco')
    expect(lang).not.toContain('{count} cars across Morocco — from city cars to SUVs, at the price shown for your dates.\',\n    TRUST_STRIP_ONE')
    // Home picks the singular template exactly when the live count is 1.
    expect(home).toContain('fleetCount === 1')
    expect(home).toContain('WHY_FLEET_ONE')
    expect(home).toContain('TRUST_STRIP_ONE')
    expect(home).toContain('SERVICES_FLEET_ONE')
  })

  it('unlimited mileage is claimed only when every live car is unlimited', () => {
    const backend = read('backend/src/controllers/carController.ts')
    const home = read('frontend/src/pages/Home.tsx')
    expect(backend).toContain('allUnlimitedMileage: totalCars > 0 && unlimitedCars === totalCars')
    // Default (summary not loaded / failed) is the limited wording.
    expect(home).toContain('fleetSummary?.allUnlimitedMileage ?? false')
  })

  it('cars admin filters are collapsed by default at every width', () => {
    const page = read('admin/src/pages/Cars.tsx')
    const css = read('admin/src/assets/css/cars.css')
    expect(page).toContain('useState(false)')
    expect(page).toContain('cars-filters')
    // Toggle must be reachable on desktop too (was display:none
    // outside the mobile media query, so the wall was permanent).
    const desktopCss = css.split('@media')[0]
    expect(desktopCss).not.toMatch(/\.cars-filters-toggle\s*\{[^}]*display:\s*none/)
    expect(css).toContain('.cars-body--filters-open .cars-filters')
    expect(css).toMatch(/\.cars-filters\s*\{[^}]*display:\s*none/)
  })

  it('approvals subtitle is grammatical in every language', () => {
    const lang = read('admin/src/lang/approvals.ts')
    expect(lang).not.toContain(', Staff cannot')
    expect(lang).not.toContain(', Le personnel ne peut pas')
    expect(lang).not.toContain(', El personal no puede')
    expect(lang).toContain('. Staff cannot approve their own request')
    expect(lang).toContain('The owner may approve their own request, recorded as owner self-approval.')
  })

  it('Reminders, Agents and Imports titles are real H1s', () => {
    expect(read('admin/src/pages/Reminders.tsx')).toContain('component="h1" className="agency-reminders__title"')
    expect(read('admin/src/pages/Agents.tsx')).toContain('component="h1" className="agency-agents__title"')
    expect(read('admin/src/pages/Imports.tsx')).toContain('component="h1" className="imports-title"')
  })

  it('setup next-step label explains out-of-order completion', () => {
    const lang = read('admin/src/lang/setup.ts')
    expect(lang).toContain('Earliest unfinished step: {step}')
    expect(lang).not.toContain('Next step: {step}')
    expect(lang).not.toContain('Do these 9 steps in order')
  })
})
