// (a) Full book → pay → return → refund (round-10 flow A).
// Customer books payLater via the UI; admin confirms; rent + deposit are
// recorded in cash via the API; handover + return go through the admin UI
// (photo upload included); a fresh PDF snapshot is created via the API;
// the contract completes via the UI with the deposit returned. The
// customer then sees "Nothing due" and no pay-balance button, and the
// settlement email + delivery row exist. Runs on desktop AND mobile
// (Pixel 5 project) — the mobile run is the hard bar for GA.
import { test, expect } from '@playwright/test'
import { Api } from '../helpers/api'
import { ADMIN_URL } from '../helpers/test-data'
import { CustomerSearchPage } from '../pages/customer-search.page'
import { CustomerCheckoutPage } from '../pages/customer-checkout.page'
import { CustomerBookingPage } from '../pages/customer-booking.page'
import { AdminBookingDetailPage } from '../pages/admin-booking-detail.page'
import { payBookingInFull, outstandingRemaining } from '../helpers/payments'
import { mailpitMessagesTo, waitForMailpitMessageTo } from '../helpers/mailpit'

const CUSTOMER_EMAIL = 'dev-seed-customer@bookcars.ma'

test('full book → pay → return → refund', async ({ page, browser }, testInfo) => {
  const adminContext = await browser.newContext({ storageState: './e2e/.auth/admin.json' })
  const adminPage = await adminContext.newPage()
  const adminApi = new Api(adminPage.request, ADMIN_URL)
  try {
    // 1. Customer books pay at pickup. The desktop run books the Golf
    // for the default +3d window; the mobile run (same file, same
    // window) must use a different car, or the Golf is already booked
    // by the desktop run and missing from the results.
    const carName = testInfo.project.name === 'mobile' ? 'Ford Mustang Convertible' : 'Volkswagen Golf'
    const search = new CustomerSearchPage(page)
    await search.goto()
    await search.pickLocation('pickup', 'San Francisco')
    await search.search()
    await search.chooseCar(carName)
    const checkout = new CustomerCheckoutPage(page)
    await checkout.choosePayLater()
    const bookingId = await checkout.submitAndCaptureBookingId()
    await checkout.expectPayLaterSuccess()

    // 2. The customer sees Pending + an amount due at pickup.
    // Status via the language-free CSS class; balance text bilingual
    // (the seed customer renders the frontend in French).
    const customerBooking = new CustomerBookingPage(page)
    await customerBooking.goto(bookingId)
    expect(await customerBooking.statusValue()).toBe('pending')
    expect(await customerBooking.balanceText()).toMatch(/Amount due at pickup|Montant dû à la prise en charge/i)
    expect(await customerBooking.payBalanceButtonVisible()).toBe(true)

    // 3. Admin confirms the reservation.
    const detail = new AdminBookingDetailPage(adminPage)
    await detail.goto(bookingId)
    await detail.confirmReservation()
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId)).lifecycle as string, { timeout: 30_000 })
      .toBe('confirmed')

    // 4. Staff records rent + deposit in cash; nothing remains due.
    await payBookingInFull(adminApi, bookingId)
    expect(await outstandingRemaining(adminApi, bookingId)).toBe(0)

    // 5. Handover, then return (UI, photo included).
    await detail.handover('50000', '80')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId)).lifecycle as string, { timeout: 30_000 })
      .toBe('active')
    await detail.returnCar('50250', '75')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId)).lifecycle as string, { timeout: 30_000 })
      .toBe('returnReview')

    // 6. Fresh PDF snapshot (mandatory, after the last change), then
    // complete with the deposit returned in full (no charges).
    const mailBefore = new Set((await mailpitMessagesTo(CUSTOMER_EMAIL)).map((m) => m.id))
    await adminApi.createSnapshot(bookingId)
    // A cash deposit return needs an open cash session, or the
    // complete refuses 409 DEPOSIT_SETTLEMENT_NO_CASH_SESSION.
    await adminApi.ensureCashSessionForBooking(bookingId)
    await detail.complete('0', 'Espèces')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId)).lifecycle as string, { timeout: 30_000 })
      .toBe('completed')

    // 7. The customer sees a settled booking: nothing due, no pay button.
    await customerBooking.goto(bookingId)
    expect(await customerBooking.balanceText()).toMatch(/Nothing due at pickup|Rien à payer à la prise en charge/i)
    expect(await customerBooking.payBalanceButtonVisible()).toBe(false)

    // 8. The settlement reached the customer (delivery log + email).
    // The deliveries list is agency-scoped — the supplier comes off
    // the booking itself (string id, or a populated object).
    const booked = (await adminApi.getBooking(bookingId)) as Record<string, unknown>
    const supplierId =
      typeof booked.supplier === 'string'
        ? booked.supplier
        : String((booked.supplier as Record<string, unknown> | undefined)?._id ?? '')
    const deliveries = await adminApi.listNotificationDeliveries(supplierId)
    expect(deliveries.some((d) => String(d.subjectId) === bookingId)).toBe(true)
    const settlement = await waitForMailpitMessageTo(
      CUSTOMER_EMAIL,
      // The customer renders French: the settlement subject is
      // 'Solde final : ...', not 'Final settlement: ...'.
      /settlement|solde final|règlement|reglement/i,
      30_000,
      mailBefore,
    )
    expect(settlement.subject.length).toBeGreaterThan(0)
  } finally {
    await adminContext.close()
  }
})
