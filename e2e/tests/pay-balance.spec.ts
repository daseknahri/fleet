// (e) Pay-balance online + customer notifications (round-10 flows E,
// R10-C02 / R10-C03).
// Guards: a non-driver gets 403 on pay-balance-intent, a fully-paid
// booking gets 409. The live card charge through Stripe Elements is OUT
// OF SCOPE here — no Stripe test keys exist locally (see the setup
// record); the intent-creation success path needs them. Notifications:
// an approved charge emails the driver (delivery row + Mailpit) and a
// completed contract sends the settlement email. The weekly overdue
// email itself is scheduler-driven (no HTTP trigger) — the overdue list
// it reads is asserted in the late-return spec instead.
import { test, expect } from '@playwright/test'
import { Api } from '../helpers/api'
import { CustomerBookingPage } from '../pages/customer-booking.page'
import { AdminBookingDetailPage } from '../pages/admin-booking-detail.page'
import { resolveSeedContext, findSeedCar } from '../helpers/seed-ids'
import { futureRange, ADMIN_URL } from '../helpers/test-data'
import { payBookingInFull } from '../helpers/payments'
import { mailpitMessagesTo, waitForMailpitMessageTo } from '../helpers/mailpit'

const CUSTOMER_EMAIL = 'dev-seed-customer@bookcars.ma'

test('pay-balance guards + charge-approved and settlement notifications', async ({ page, browser }) => {
  // Six legs (two checkouts, guards, charge, full contract cycle) —
  // the default 120s budget is too tight once every leg runs.
  test.setTimeout(300_000)
  const adminContext = await browser.newContext({ storageState: './e2e/.auth/admin.json' })
  const supplierContext = await browser.newContext({ storageState: './e2e/.auth/supplier.json' })
  const adminPage = await adminContext.newPage()
  const supplierPage = await supplierContext.newPage()
  const adminApi = new Api(adminPage.request, ADMIN_URL)
  const supplierApi = new Api(supplierPage.request, ADMIN_URL)
  const customerApi = new Api(page.request)
  try {
    const { supplierId, driverId, locationId, searchBody } = await resolveSeedContext(page, supplierPage)
    const { from, to } = futureRange(10, 2)
    const car = await findSeedCar(adminApi, searchBody, 'Ford Mustang Convertible', from, to)
    const price = car.dailyPrice * 2

    const checkoutPayload = (fromDate: Date, toDate: Date): Record<string, unknown> => ({
      booking: {
        supplier: supplierId,
        car: car._id,
        driver: driverId,
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        status: 'Pending',
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        additionalDriver: false,
        price: 0,
      },
      paymentMode: 'payLater',
      currency: 'MAD',
      paymentGateway: 'stripe',
    })

    // 1. Two payLater bookings on the Mustang (different ranges).
    const first = await customerApi.checkoutRaw(checkoutPayload(from, to))
    expect(first.status, `first checkout should succeed, got ${first.status} ${first.text}`).toBeLessThan(300)
    const bookingId = (first.body as Record<string, unknown>).bookingId as string
    expect(bookingId).toBeTruthy()
    const secondFrom = new Date(from)
    secondFrom.setDate(secondFrom.getDate() + 10)
    const secondTo = new Date(to)
    secondTo.setDate(secondTo.getDate() + 10)
    const second = await customerApi.checkoutRaw(checkoutPayload(secondFrom, secondTo))
    expect(second.status, `second checkout should succeed, got ${second.status} ${second.text}`).toBeLessThan(300)
    const bookingId2 = (second.body as Record<string, unknown>).bookingId as string

    // 2. Guard: a non-driver (admin) gets 403 on the intent.
    const nonDriver = await adminApi.payBalanceIntent(bookingId)
    expect(nonDriver.status, `non-driver intent should be 403, got ${nonDriver.status} ${nonDriver.text}`).toBe(403)

    // 3. The driver sees the pay-balance button while a balance is due.
    const customerBooking = new CustomerBookingPage(page)
    await customerBooking.goto(bookingId)
    expect(await customerBooking.payBalanceButtonVisible()).toBe(true)

    // 4. Guard: a fully-paid booking gets 409 on the intent.
    await payBookingInFull(adminApi, bookingId2)
    const zeroBalance = await customerApi.payBalanceIntent(bookingId2)
    expect(zeroBalance.status).toBe(409)
    await customerBooking.goto(bookingId2)
    expect(await customerBooking.payBalanceButtonVisible()).toBe(false)

    // 5. Charge-approved notification: supplier charges, admin approves.
    await adminApi.confirmReservation(bookingId)
    const charge = await supplierApi.createCharge(bookingId, {
      type: 'damage',
      amount: 300,
      currency: 'MAD',
      reason: 'Rayure pare-chocs E2E',
    })
    const chargeBody = charge as unknown as Record<string, unknown>
    const chargeId = String(chargeBody._id ?? (chargeBody.charge as Record<string, unknown>)?._id ?? '')
    expect(chargeId).toBeTruthy()
    const mailBefore = new Set((await mailpitMessagesTo(CUSTOMER_EMAIL)).map((m) => m.id))
    await adminApi.decideCharge(bookingId, chargeId, 'approved')
    const deliveries = await adminApi.listNotificationDeliveries(supplierId)
    expect(deliveries.some((d) => String(d.subjectId) === bookingId)).toBe(true)
    const chargeMail = await waitForMailpitMessageTo(
      CUSTOMER_EMAIL,
      /charge|frais|damage|dommage/i,
      30_000,
      mailBefore,
    )
    expect(chargeMail.subject.length).toBeGreaterThan(0)

    // 6. Settlement notification: the paid booking completes.
    // Confirm via the API, not the UI: the UI confirm button is
    // disabled once the booking is paid in full, so the UI click
    // hangs. Reload the detail page after the API confirm so it
    // shows the confirmed state.
    const detail = new AdminBookingDetailPage(adminPage)
    await detail.goto(bookingId2)
    await adminApi.confirmReservation(bookingId2)
    await detail.goto(bookingId2)
    await detail.handover('50000', '80')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId2)).lifecycle as string, { timeout: 30_000 })
      .toBe('active')
    await detail.returnCar('50250', '75')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId2)).lifecycle as string, { timeout: 30_000 })
      .toBe('returnReview')
    const mailBeforeSettlement = new Set((await mailpitMessagesTo(CUSTOMER_EMAIL)).map((m) => m.id))
    await adminApi.createSnapshot(bookingId2)
    // A cash deposit return needs an open cash session, or the
    // complete refuses 409 DEPOSIT_SETTLEMENT_NO_CASH_SESSION.
    await adminApi.ensureCashSessionForBooking(bookingId2)
    await detail.complete('0', 'Espèces')
    await expect
      .poll(async () => (await adminApi.getBooking(bookingId2)).lifecycle as string, { timeout: 30_000 })
      .toBe('completed')
    const settlement = await waitForMailpitMessageTo(
      CUSTOMER_EMAIL,
      // The customer renders French: the settlement subject is
      // 'Solde final : ...', not 'Final settlement: ...'.
      /settlement|solde final|règlement|reglement/i,
      30_000,
      mailBeforeSettlement,
    )
    expect(settlement.subject.length).toBeGreaterThan(0)
  } finally {
    await adminContext.close()
    await supplierContext.close()
  }
})
