import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Fullproc-D 2026-12-25 - reliability, security, UX-easier', () => {
  it('public payment/capability endpoints are rate-limited', () => {
    expect(read('src/routes/paypalRoutes.ts')).toContain('checkoutRateLimiter, paypalController.createPayPalOrder')
    expect(read('src/routes/stripeRoutes.ts')).toContain('checkoutRateLimiter, stripeController.checkCheckoutSession')
    const booking = read('src/routes/bookingRoutes.ts')
    expect(booking).toContain('checkoutRateLimiter, bookingController.deleteTempBooking')
    expect(booking).toContain('checkoutRateLimiter, bookingController.getBookingId')
    const user = read('src/routes/userRoutes.ts')
    expect(user).toContain('rateLimiter, userController.checkToken')
    expect(user).toContain('rateLimiter, userController.deleteTokens')
    expect(user).toContain('rateLimiter, userController.validateEmail')
    expect(user).toContain('rateLimiter, userController.confirmEmail')
    expect(user).toContain('licenseRateLimiter, userController.deleteTempLicense')
  })

  it('global search finds contracts by phone fragment and plate, min 2 chars', () => {
    const search = read('src/controllers/globalSearchController.ts')
    expect(search).toContain('keyword.length < 2')
    expect(search).toContain('whatsappNumber: { $regex: flexPattern')
    expect(search).toContain('matchedCars')
    expect(search).toContain('car: { $in: matchedCars.map')
  })
  it('storefront offline parity: guard, banner, honest errors', () => {
    expect(read('../frontend/src/services/axiosInstance.ts')).toContain('OFFLINE_NO_NETWORK')
    expect(read('../frontend/src/App.tsx')).toContain('<OfflineBanner />')
    expect(read('../frontend/src/components/OfflineBanner.tsx')).toContain('ga:offline-mutation-blocked')
    expect(read('../frontend/src/utils/helper.ts')).toContain('response?: { data?: unknown }')
  })

  it('global search UI cannot be overwritten by a stale response', () => {
    const ui = read('../admin/src/components/GlobalSearch.tsx')
    expect(ui).toContain('requestSeqRef')
    expect(ui).toContain('seq !== requestSeqRef.current')
    expect(ui).toContain('minHeight: 44')
  })

  it('dashboard Today queue: awaiting list, tomorrow, closing checklist', () => {
    const dash = read('../admin/src/pages/Dashboard.tsx')
    expect(dash).toContain('buildTodayQueue(liveBookings)')
    expect(dash).toContain('closingChecklist({')
    // R17 union: rows come from the dashboard aggregate when present
    // (client-derived awaitingList is the fallback); top-10 unchanged.
    expect(dash).toContain('awaitingRows.slice(0, 10)')
    expect(dash).toContain('queueAgg.awaiting.rows')
    expect(dash).toContain('strings.CLOSING_TITLE')
    const queue = read('../admin/src/utils/todayQueue.ts')
    expect(queue).toContain('cashSessionOpen: boolean | null')
    expect(queue).toContain('unlinkedCount: number | null')
  })
})