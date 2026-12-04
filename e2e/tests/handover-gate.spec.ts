// (c) Handover gate (round-10 flow C, R10-A02).
// A conflicted draft must NOT go Active via payment + handover.
// Mirrors the Wave-5 Jest test (r9w5DoubleBooking, 'R10-A02 -
// conflicted draft must not go Active'): the draft itself reserves
// nothing, so a pay-later HOLD (customer checkout) overlapping it is
// what blocks the car. Payments on the conflicted draft are recorded
// but refused 409 (refresh reports the conflict, reversalRequired),
// and the handover — UI and API — refuses 409 'no longer available'
// while the lifecycle stays `draft`.
import { test, expect } from '@playwright/test'
import { Api } from '../helpers/api'
import { AdminBookingDetailPage, TINY_PNG } from '../pages/admin-booking-detail.page'
import { resolveSeedContext, findSeedCar } from '../helpers/seed-ids'
import { futureRange, ADMIN_URL } from '../helpers/test-data'
import { payConflictedBookingInFull } from '../helpers/payments'
import { API_URL } from '../helpers/test-data'

test('a conflicted draft must not go Active via payment + handover', async ({ page, browser }) => {
  const supplierContext = await browser.newContext({ storageState: './e2e/.auth/supplier.json' })
  const supplierPage = await supplierContext.newPage()
  const supplierApi = new Api(supplierPage.request, ADMIN_URL)
  const customerApi = new Api(page.request)
  try {
    const { supplierId, driverId, locationId, searchBody } = await resolveSeedContext(page, supplierPage)
    const { from, to } = futureRange(10, 2)
    const car = await findSeedCar(supplierApi, searchBody, 'BMW X3', from, to)
    const price = car.dailyPrice * 2

    const baseBooking = {
      supplier: supplierId,
      car: car._id,
      driver: driverId,
      pickupLocation: locationId,
      dropOffLocation: locationId,
      status: 'pending',
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
      price,
    }

    // 1. The draft (X3, +10d → +12d). It reserves nothing on its own.
    const first = await supplierApi.createBookingRaw({ ...baseBooking, from: from.toISOString(), to: to.toISOString() })
    expect(first.status, `draft should succeed, got ${JSON.stringify(first.body)}`).toBeLessThan(300)
    const firstBody = (first.body?.booking ?? first.body) as Record<string, unknown>
    const bookingId = firstBody._id as string
    expect(bookingId).toBeTruthy()
    expect(((await supplierApi.getBooking(bookingId)).lifecycle as string)).toBe('draft')

    // 2. The blocker: a pay-later HOLD (customer checkout) overlapping
    // the draft (+11d → +13d). The hold reserves the car.
    const overlapFrom = new Date(from)
    overlapFrom.setDate(overlapFrom.getDate() + 1)
    const overlapTo = new Date(to)
    overlapTo.setDate(overlapTo.getDate() + 1)
    const hold = await customerApi.checkoutRaw({
      booking: {
        ...baseBooking,
        from: overlapFrom.toISOString(),
        to: overlapTo.toISOString(),
        status: 'Pending',
        price: 0,
      },
      paymentMode: 'payLater',
      currency: 'MAD',
      paymentGateway: 'stripe',
    })
    expect(hold.status, `hold checkout should succeed, got ${hold.status} ${hold.text}`).toBeLessThan(300)
    expect((hold.body as Record<string, unknown>).bookingId).toBeTruthy()

    // 3. Payments on the conflicted draft are recorded but refused 409.
    await payConflictedBookingInFull(supplierApi, bookingId)

    // 4. UI handover attempt: the button is enabled for a draft, but the
    // server refuses with 409 — and the lifecycle stays draft.
    const detail = new AdminBookingDetailPage(supplierPage)
    await detail.goto(bookingId)
    const handoverResponse = supplierPage.waitForResponse(
      (res) => res.url().includes('/handover') && res.request().method() === 'POST',
    )
    await detail.handover('50000', '80')
    const handoverRes = await handoverResponse
    expect(handoverRes.status()).toBe(409)
    expect(((await supplierApi.getBooking(bookingId)).lifecycle as string)).toBe('draft')

    // 5. API handover is a 409 too (with a photo uploaded first, so the
    // refusal is the conflict gate, not the photo rule).
    const upload = await supplierPage.request.post(
      `${API_URL}/api/contract-operations/${bookingId}/files`,
      {
        multipart: { file: { name: 'inspection.png', mimeType: 'image/png', buffer: TINY_PNG }, kind: 'photo' },
        headers: { Origin: ADMIN_URL },
      },
    )
    expect(upload.ok(), `photo upload failed: ${upload.status()} ${await upload.text()}`).toBe(true)
    const { filename } = (await upload.json()) as { filename: string }
    const handover = await supplierApi.handoverRaw(bookingId, {
      occurredAt: new Date().toISOString(),
      odometer: 50000,
      fuelLevel: 80,
      photoFiles: [filename],
    })
    expect(handover.status).toBe(409)
    expect(handover.text).toContain('no longer available')
    expect(((await supplierApi.getBooking(bookingId)).lifecycle as string)).toBe('draft')
    expect(((await supplierApi.getBooking(bookingId)).status as string)).toBe('pending')
  } finally {
    await supplierContext.close()
  }
})
