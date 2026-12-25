import fs from 'fs'
import path from 'path'
import {
  drawerTrashedReconciliation,
  invoicePdfTrashedNotice,
  isAllEnumValuesSelected,
  parseTrashedPaymentsFilter,
} from '../src/utils/moneyTruth'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
const readAdmin = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

describe('OpFix26 A - money residuals (payments rows/CSV, invoice PDF, drawer, fleet)', () => {
  it('payments trashed filter: default exclude, explicit only/include, invalid refused', () => {
    expect(parseTrashedPaymentsFilter(undefined)).toBe('exclude')
    expect(parseTrashedPaymentsFilter('')).toBe('exclude')
    expect(parseTrashedPaymentsFilter('exclude')).toBe('exclude')
    expect(parseTrashedPaymentsFilter('only')).toBe('only')
    expect(parseTrashedPaymentsFilter('include')).toBe('include')
    expect(parseTrashedPaymentsFilter('all')).toBeNull()
    expect(parseTrashedPaymentsFilter(['only'])).toBeNull()
    const src = read('src/controllers/rentalPaymentController.ts')
    // List + CSV share the filter; default universe matches totals.
    expect(src).toContain('parseTrashedPaymentsFilter(req.query.trashed)')
    expect(src).toContain('bookingTrashed')
    expect(src).toContain('bookingTrashed,bookingDeletedAt')
    const page = readAdmin('admin/src/pages/Payments.tsx')
    expect(page).toContain('TRASHED_FILTER')
    expect(page).toContain('bookingTrashed')
    const svc = readAdmin('admin/src/services/RentalPaymentService.ts')
    expect(svc).toContain('trashed')
  })

  it('invoice PDF of a trashed booking is stamped, never clean', () => {
    expect(invoicePdfTrashedNotice(null)).toBeNull()
    expect(invoicePdfTrashedNotice(undefined)).toBeNull()
    const notice = invoicePdfTrashedNotice('2026-12-23T10:00:00.000Z')
    expect(notice).toContain('TRASHED BOOKING')
    expect(notice).toContain('2026-12-23')
    expect(notice).toContain('not live work')
    const ctrl = read('src/controllers/invoiceController.ts')
    expect(ctrl).toContain('trashedNotice')
    const pdf = read('src/utils/invoicePdf.ts')
    expect(pdf).toContain('trashedNotice')
    // Customer invoice read hides trashed bookings like the list does.
    expect(ctrl).toContain("select('driver deletedAt')")
  })

  it('drawer reconciliation names trashed-linked money inside the balance', () => {
    const result = drawerTrashedReconciliation([
      { amount: 1000, direction: 'in', status: 'confirmed', bookingTrashed: true },
      { amount: 200, direction: 'out', status: 'confirmed', bookingTrashed: true },
      { amount: 500, direction: 'in', status: 'confirmed', bookingTrashed: false },
      { amount: 300, direction: 'in', status: 'pending', bookingTrashed: true },
      { amount: 50, direction: 'in', bookingTrashed: true },
    ])
    expect(result).toEqual({
      trashedIn: 1050,
      trashedOut: 200,
      trashedNet: 850,
      trashedCount: 3,
      trashedPendingIn: 300,
      trashedPendingOut: 0,
    })
    expect(drawerTrashedReconciliation([]).trashedNet).toBe(0)
    const cash = read('src/controllers/cashController.ts')
    expect(cash).toContain('drawerTrashedReconciliation')
    expect(cash).toContain('bookingTrashed')
    expect(cash).toContain('trashedNet')
    const page = readAdmin('admin/src/pages/CashJournal.tsx')
    expect(page).toContain('TRASHED_IN_BALANCE')
    expect(page).toContain('bookingTrashed')
  })

  it('fleet denominators are live-only; all-selected car filters hide nothing', () => {
    expect(isAllEnumValuesSelected(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(isAllEnumValuesSelected(['b', 'a', 'a'], ['a', 'b'])).toBe(true)
    expect(isAllEnumValuesSelected(['a'], ['a', 'b'])).toBe(false)
    expect(isAllEnumValuesSelected(undefined, ['a'])).toBe(false)
    expect(isAllEnumValuesSelected([], [])).toBe(false)
    // Go-live preflight must not count trashed cars.
    const commercial = read('src/controllers/commercialController.ts')
    expect(commercial).toContain("Car.countDocuments({ available: true, deletedAt: null, name: /^TEST -/ })")
    expect(commercial).toContain('deletedAt: null,')
    // Dashboard / reports / suppliers denominators stay live-only.
    const report = read('src/controllers/reportController.ts')
    expect(report).toContain('const carFilter: Record<string, unknown> = { deletedAt: null }')
    expect(report).toContain('Car.find({ supplier, deletedAt: null })')
    const supplier = read('src/controllers/supplierController.ts')
    expect((supplier.match(/deletedAt: null/g) || []).length).toBeGreaterThanOrEqual(3)
    // Cars list: every value selected = no filter (unset-field cars stay visible).
    const car = read('src/controllers/carController.ts')
    expect(car).toContain('isAllEnumValuesSelected')
  })
})
