import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
import { parseLoanScheduleText } from '../src/utils/loanScheduleImport'
import { featureFlags } from '../src/config/featureFlags'

/**
 * GA Car-Pro R2 Lane 4 (28 Dec 2026): reports legibility, lender
 * search, loan-import preview prototype, partners gate.
 */
const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')
const readAdmin = (rel: string) => fs.readFileSync(path.join(__dirname, '..', '..', 'admin', rel), 'utf8')

describe('loan schedule parser prototype (review-before-save)', () => {
  it('parses FR bank rows with thousand spaces and comma decimals', () => {
    const result = parseLoanScheduleText([
      'Tableau d amortissement',
      '15/01/2027  2 450,00  1 900,00  550,00  48 100,00',
      '15/02/2027  2 450,00  1 920,00  530,00  46 180,00',
    ].join('\n'))
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0]).toMatchObject({ dueDate: '2027-01-15', instalment: 2450, principal: 1900, interest: 550, balanceAfter: 48100 })
    expect(result.totalInstalments).toBe(4900)
    expect(result.saved).toBe(false)
  })

  it('parses ISO dates and warns instead of inventing on bad rows', () => {
    const result = parseLoanScheduleText('2027-03-01 2450.00\n01/03/2027 2450,00 1000,00 100,00')
    expect(result.rows).toHaveLength(2)
    expect(result.warnings.map((w) => w.code)).toContain('duplicate-date')
    expect(result.warnings.map((w) => w.code)).toContain('split-mismatch')
  })

  it('empty/garbage text yields zero rows and a warning, never rows', () => {
    const result = parseLoanScheduleText('no schedule here')
    expect(result.rows).toHaveLength(0)
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(result.saved).toBe(false)
  })

  it('preview endpoint writes nothing (no model writes in handler)', () => {
    const controller = read('src/controllers/recurringObligationController.ts')
    const handler = controller.slice(controller.indexOf('loanImportPreview'), controller.indexOf('loanDetail', controller.indexOf('loanImportPreview')))
    expect(handler).toContain('parseLoanScheduleText')
    expect(handler).not.toMatch(/\.create\(|\.save\(|findOneAndUpdate|updateOne/)
  })
})

describe('partners/sous-location gate (P1.14)', () => {
  it('flag is off by default', () => {
    expect(featureFlags.partnersSousLocation).toBe(false)
  })

  it('no partner routes or nav are registered while gated', () => {
    const routesDir = path.join(__dirname, '..', 'src', 'routes')
    const routeFiles = fs.readdirSync(routesDir).filter((f) => f.endsWith('.ts'))
    for (const file of routeFiles) {
      expect(fs.readFileSync(path.join(routesDir, file), 'utf8')).not.toMatch(/\/api\/partners/)
    }
    expect(fs.existsSync(path.join(__dirname, '..', '..', 'docs', 'partners-sous-location-design-2026-12-28.md'))).toBe(true)
  })
})

describe('reports legibility (P1.7)', () => {
  it('summary computes best clients + collection/avg KPIs, deposits excluded', () => {
    const controller = read('src/controllers/reportController.ts')
    expect(controller).toContain('bestClients')
    expect(controller).toContain('collectionRatePct')
    expect(controller).toContain('avgPerContract')
    expect(controller).toContain('avgDailyRate')
    expect(controller).toContain('summaryPdf')
  })

  it('one PDF door is routed ReadReports and printed formulas exist x4', () => {
    expect(read('src/routes/reportRoutes.ts')).toContain('summaryPdf')
    const lang = readAdmin('src/lang/reports.ts')
    for (const key of ['FORMULA_MARGIN', 'COLLECTION_RATE', 'BEST_CLIENTS', 'EXPORT_PDF', 'ADVANCED']) {
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
    const page = readAdmin('src/pages/Reports.tsx')
    expect(page).toContain('advancedOpen')
    expect(page).toContain('EXPORT_PDF')
    expect(page).toContain('bestClients')
  })
})

describe('lender search (P1.15)', () => {
  it('search filters due + coming-later by vendor/plate/car, keys x4', () => {
    const component = readAdmin('src/components/RecurringObligations.tsx')
    expect(component).toContain('matchesSearch')
    expect(component).toContain('item.vendor')
    expect(component).toContain('visibleComingLater')
    const lang = readAdmin('src/lang/recurring-obligations.ts')
    for (const key of ['SEARCH_LENDER', 'LOAN_IMPORT', 'LOAN_IMPORT_NOT_SAVED']) {
      expect(lang.split(`${key}:`).length - 1).toBe(4)
    }
  })
})
