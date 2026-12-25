import fs from 'fs'
import path from 'path'
import {
  cappedRentedCarDays,
  collectionRatePct,
  invoiceReceivedTruth,
  isReturnAlertVisible,
  reportCarLabel,
} from '../src/utils/moneyTruth'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
const readAdmin = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

describe('OpFix25 A - money truth (operator test gaps 1,2,3,5,6)', () => {
  it('collection rate is never silently capped and matches displayed collected', () => {
    expect(collectionRatePct(5700, 3300)).toBe(172.73)
    expect(collectionRatePct(600, 600)).toBe(100)
    expect(collectionRatePct(300, 600)).toBe(50)
    expect(collectionRatePct(100, 0)).toBeNull()
    const src = read('src/controllers/rentalPaymentController.ts')
    // Headline collected is live-only; trashed rent is a separate
    // reconciliation figure, never folded into collected/rate.
    expect(src).toContain('trashedCollected')
    expect(src).toContain('collectionRatePct(collected, contractAmount)')
    expect(src).not.toContain('collected += trashedBookingIds.reduce')
    // postedNet/deposits universes are live bookings only too.
    expect(src).toContain('booking: { $in: bookingIds }')
  })

  it('reports/dashboard exclude trashed bookings from money, keep reconciliation', () => {
    const src = read('src/controllers/reportController.ts')
    expect(src).not.toContain('const paymentBookingIds = [...bookingIds, ...trashedBookingIds]')
    expect(src).toContain('trashedCollected')
    // Summary invoice totals exclude invoices of trashed bookings.
    expect(src).toContain('booking: { $nin: trashedInvoiceBookingIds }')
    // Utilization numerator: live fleet cars only, capped per car -
    // same definition as fleet occupancy.
    expect(src).toContain('cappedRentedCarDays')
    // Builder rows carry a human car label (trashed/deleted included).
    expect(src).toContain('carName')
    expect(src).toContain('reportCarLabel')
  })

  it('utilization equals occupancy definition: capped rented days / live fleet days', () => {
    // Live booking on opel 1 day + booking on trashed car 4 days,
    // 2 live cars, 25-day period: 1/50 = 2%, not 5/50 = 10%.
    const result = cappedRentedCarDays(
      [{ carId: 'opel', intersectDays: 1 }, { carId: 'trashed-car', intersectDays: 4 }],
      ['opel', 'idle-live'],
      25,
    )
    expect(result).toEqual({ rentedCarDays: 1, availableCarDays: 50, utilizationPct: 2 })
    // Overlapping bookings on one car cannot exceed the period.
    expect(cappedRentedCarDays([{ carId: 'a', intersectDays: 40 }], ['a'], 25).utilizationPct).toBe(100)
    expect(cappedRentedCarDays([], [], 25)).toEqual({ rentedCarDays: 0, availableCarDays: 0, utilizationPct: 0 })
  })

  it('deleted/trashed car label is never a raw id', () => {
    expect(reportCarLabel(null)).toBe('Deleted car')
    expect(reportCarLabel(undefined)).toBe('Deleted car')
    expect(reportCarLabel({ name: 'Peugeot 208', licensePlate: '123-A-1', deletedAt: new Date() }))
      .toBe('Peugeot 208 · 123-A-1 (trashed)')
    expect(reportCarLabel({ name: 'opel corsa' })).toBe('opel corsa')
    const reports = readAdmin('admin/src/pages/Reports.tsx')
    expect(reports).not.toContain(": (id || '')")
    expect(reports).toContain('row.carName')
  })

  it('invoice received truth: paid booking never reads Draft/Unpaid/0', () => {
    const truth = invoiceReceivedTruth({ total: 600, paidAmount: 0, heldRentAmount: 600, status: 'draft' })
    expect(truth.linkedReceivedAmount).toBe(0)
    expect(truth.unlinkedReceivedAmount).toBe(600)
    expect(truth.totalReceivedOnBooking).toBe(600)
    expect(truth.derivedPaymentStatus).toBe('paid')
    expect(truth.receivedNotLinked).toBe(true)
    expect(invoiceReceivedTruth({ total: 600, paidAmount: 200, heldRentAmount: 100, status: 'issued' }).derivedPaymentStatus).toBe('partial')
    expect(invoiceReceivedTruth({ total: 600, paidAmount: 0, heldRentAmount: 0, status: 'issued' }).derivedPaymentStatus).toBe('unpaid')
    const src = read('src/controllers/invoiceController.ts')
    // Invoices of trashed bookings leave the list (restore brings them back).
    expect(src).toContain('filter.booking = { $nin: trashedBookingIds }')
    expect(src).toContain('totalReceivedOnBooking')
    expect(src).toContain('derivedPaymentStatus')
    const page = readAdmin('admin/src/pages/Invoices.tsx')
    expect(page).toContain('totalReceivedOnBooking')
    expect(page).toContain('RECEIVED_NOT_LINKED')
  })

  it('cash unlinked counts exclude trashed bookings; returns exclude trashed', () => {
    const cash = read('src/controllers/cashController.ts')
    expect(cash).toContain('booking: { $nin: trashedBookingIds }')
    expect(isReturnAlertVisible({ deletedAt: new Date(), lifecycle: 'active', status: 'paid' })).toBe(false)
    expect(isReturnAlertVisible({ deletedAt: null, lifecycle: 'active', status: 'paid' })).toBe(true)
    expect(isReturnAlertVisible({ deletedAt: null, lifecycle: 'completed', status: 'paid' })).toBe(false)
    expect(isReturnAlertVisible(null)).toBe(false)
    const alerts = read('src/controllers/returnAlertController.ts')
    expect(alerts).toContain('isReturnAlertVisible')
  })
})
