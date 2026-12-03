// (d) Late-return availability (round-10 flow D, R10-C01).
// The Camry is out on a late (never returned) rental — seeded by
// global-setup as an Active booking past `to` with a handover inspection
// and no return inspection. While late it must NOT be bookable (public
// search excludes it, dashboard counts it onRent) and it must show up in
// the overdue list the weekly chase reads. After return + completion it
// is bookable again. Fleet assertions are relative (before/after) so the
// seed bookings cannot skew them.
import { test, expect } from '@playwright/test'
import { Api } from '../helpers/api'
import { CustomerSearchPage } from '../pages/customer-search.page'
import { AdminBookingDetailPage } from '../pages/admin-booking-detail.page'
import { resolveSeedContext } from '../helpers/seed-ids'
import { futureRange, isoDate, lateReturnFixture, ADMIN_URL } from '../helpers/test-data'
import { payBookingInFull } from '../helpers/payments'

test('a late-return car is not bookable until it is returned + completed', async ({ page, browser }) => {
  const adminContext = await browser.newContext({ storageState: './e2e/.auth/admin.json' })
  const supplierContext = await browser.newContext({ storageState: './e2e/.auth/supplier.json' })
  const adminPage = await adminContext.newPage()
  const supplierPage = await supplierContext.newPage()
  const adminApi = new Api(adminPage.request, ADMIN_URL)
  try {
    const { bookingId, carId } = lateReturnFixture()
    const { searchBody } = await resolveSeedContext(page, supplierPage)
    const { from, to } = futureRange(10, 2)

    const carIds = async (): Promise<string[]> => {
      const cars = await adminApi.searchCars({ ...searchBody, from: from.toISOString(), to: to.toISOString() })
      return cars.map((c) => String(c._id))
    }
    // Dashboard range overlapping the late booking's window (-5d → -1d).
    const dashFrom = new Date()
    dashFrom.setDate(dashFrom.getDate() - 6)
    const dashTo = new Date()
    dashTo.setDate(dashTo.getDate() + 1)
    const fleet = async (): Promise<{ total: number; available: number; onRent: number }> => {
      const summary = await adminApi.dashboardSummary(isoDate(dashFrom), isoDate(dashTo))
      return summary.fleet as { total: number; available: number; onRent: number }
    }

    // 1. Baseline: the Camry is blocked and counted on rent, and overdue.
    const fleetBefore = await fleet()
    expect(fleetBefore.total).toBe(5)
    expect(await carIds()).not.toContain(carId)
    const search = new CustomerSearchPage(page)
    await search.goto()
    await search.pickLocation('pickup', 'San Francisco')
    await search.search()
    expect(await search.listedCarNames()).not.toContain('Toyota Camry')
    const overdue = await adminApi.getOverduePayments()
    const overdueRows = overdue as unknown as Array<Record<string, unknown>>
    expect(
      overdueRows.some((r) => String(r.booking ?? '') === bookingId || JSON.stringify(r).includes(bookingId)),
    ).toBe(true)

    // 2. Return it (UI), pay it off, snapshot, complete (UI).
    const detail = new AdminBookingDetailPage(adminPage)
    await detail.goto(bookingId)
    await detail.returnCar('50250', '75')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId)).lifecycle as string, { timeout: 30_000 })
      .toBe('returnReview')
    await payBookingInFull(adminApi, bookingId)
    await adminApi.createSnapshot(bookingId)
    // A cash deposit return needs an open cash session, or the
    // complete refuses 409 DEPOSIT_SETTLEMENT_NO_CASH_SESSION.
    await adminApi.ensureCashSessionForBooking(bookingId)
    await detail.complete('0', 'Espèces')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId)).lifecycle as string, { timeout: 30_000 })
      .toBe('completed')

    // 3. Bookable again: search lists it, dashboard frees it.
    expect(await carIds()).toContain(carId)
    const fleetAfter = await fleet()
    expect(fleetAfter.total).toBe(5)
    expect(fleetAfter.available).toBe(fleetBefore.available + 1)
    expect(fleetAfter.onRent).toBe(fleetBefore.onRent - 1)
    await search.goto()
    await search.pickLocation('pickup', 'San Francisco')
    await search.search()
    expect(await search.listedCarNames()).toContain('Toyota Camry')
  } finally {
    await adminContext.close()
    await supplierContext.close()
  }
})
