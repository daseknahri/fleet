import fs from 'fs'
import path from 'path'
import { awaitingConfirmation, buildTodayQueue } from '../../admin/src/utils/todayQueue'
import { normalizeClientIdentityFields, normalizeIdentityNumber } from '../src/utils/clientIdentity'
import { isInProgressLifecycle, liveBookingTrashFilter } from '../src/utils/trash'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Full-process Track A 2026-12-25 - operator dead ends', () => {
  it('trash guards: in-progress contracts and live car/client rentals', () => {
    expect(isInProgressLifecycle('active')).toBe(true)
    expect(isInProgressLifecycle('returnReview')).toBe(true)
    expect(isInProgressLifecycle('confirmed')).toBe(false)
    expect(isInProgressLifecycle(undefined)).toBe(false)
    const filter = liveBookingTrashFilter('car', '507f1f77bcf86cd799439011', new Date('2026-12-25T10:00:00Z'))
    expect(filter.deletedAt).toBeNull()
    expect(filter.$or).toHaveLength(2)
    const booking = read('src/controllers/bookingController.ts')
    expect(booking).toContain('TRASH_ACTIVE_CONTRACT')
    // Legacy in-progress restore is exact reversal, not past-pickup dead end.
    expect(booking).toContain('|| isInProgressLifecycle(booking.lifecycle))')
    expect(read('src/controllers/carController.ts')).toContain('TRASH_CAR_HAS_BOOKINGS')
    expect(read('src/controllers/userController.ts')).toContain('TRASH_CLIENT_HAS_BOOKINGS')
    const ops = read('src/controllers/contractOperationController.ts')
    expect(ops).toContain('CAR_TRASHED: This car is trashed and cannot be handed over')
    expect(ops).toContain('CLIENT_BLOCKED: This client is blocked and cannot be handed over to')
  })

  it('new trash refusals localize fr/ar/es, never raw English', () => {
    for (const code of ['TRASH_ACTIVE_CONTRACT', 'TRASH_CAR_HAS_BOOKINGS', 'TRASH_CLIENT_HAS_BOOKINGS', 'CAR_TRASHED']) {
      for (const lang of ['fr', 'ar', 'es'] as const) {
        const localized = localizeErrorMessage(`${code}: English detail`, 409, lang)
        expect(localized.specific).toBe(true)
        expect(localized.message).not.toContain('English detail')
      }
    }
  })

  it('accepted quote can expire instead of sitting accepted forever', () => {
    const quote = read('src/controllers/quoteController.ts')
    expect(quote).toContain('[bookcarsTypes.QuoteStatus.Accepted]: [bookcarsTypes.QuoteStatus.Expired]')
    const invoices = read('../admin/src/pages/Invoices.tsx')
    expect(invoices).toContain('handleQuoteConvert(quote)')
    expect(invoices).toContain('QuoteStatus.Expired, strings.Q_EXPIRED_OK')
  })

  it('identity numbers normalize however typed', () => {
    expect(normalizeIdentityNumber('ab 123-456')).toBe('AB123456')
    const result = normalizeClientIdentityFields({ cinNumber: ' ab 123456 ', companyName: ' Acme SARL ' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.cinNumber).toBe('AB123456')
      expect(result.value.companyName).toBe('Acme SARL')
    }
    expect(read('src/controllers/userController.ts')).toContain('identityPattern(cinNumber)')
  })

  it('car picker searches plate, breakdown replacement keeps additional driver, checkout age at pickup', () => {
    expect(read('src/controllers/carController.ts')).toContain('{ licensePlate: { $regex: keyword, $options: options } }')
    const booking = read('src/controllers/bookingController.ts')
    expect(booking).toContain('_additionalDriver: booking._additionalDriver')
    expect(booking).toContain('age at PICKUP, not at checkout')
  })

  it('today queue never queues dead contracts', () => {
    const now = new Date(2026, 11, 25, 10, 0)
    const rows = [
      { _id: 'live', lifecycle: 'draft', status: 'pending', from: new Date(2026, 11, 25, 12) },
      { _id: 'cancelled-lifecycle', lifecycle: 'cancelled', status: 'pending', from: new Date(2026, 11, 25, 12) },
      { _id: 'expired-hold', lifecycle: 'draft', status: 'pending', from: new Date(2026, 11, 26, 12), expireAt: new Date(2026, 11, 25, 9) },
      { _id: 'past', lifecycle: 'draft', status: 'pending', from: new Date(2026, 11, 24, 12) },
      { _id: 'trashed', lifecycle: 'draft', status: 'pending', from: new Date(2026, 11, 25, 13), deletedAt: now },
    ]
    expect(awaitingConfirmation(rows, now).map((r) => r._id)).toEqual(['live'])
    const queue = buildTodayQueue([
      { _id: 'out', lifecycle: 'active', status: 'paid', from: new Date(2026, 11, 25, 8), to: new Date(2026, 11, 25, 9) },
      { _id: 'pickup', lifecycle: 'confirmed', status: 'pending', from: new Date(2026, 11, 25, 12), to: new Date(2026, 11, 26, 12) },
    ], now)
    expect(queue.pickupsToday.map((r) => r._id)).toEqual(['pickup'])
    expect(queue.overdueReturns.map((r) => r._id)).toEqual(['out'])
  })

  it('dashboard/next-action use lifecycle truth and localized returns summary', () => {
    const dashboard = read('../admin/src/pages/Dashboard.tsx')
    expect(dashboard).toContain('strings.RETURNS_TOMORROW_PLUS')
    expect(dashboard).not.toContain('`Late ${')
    expect(dashboard).toContain('ContractLifecycle.ReturnReview)')
    const update = read('../admin/src/pages/UpdateBooking.tsx')
    expect(update).toContain('bookingDead')
    expect(update).toContain('Trash refuses in-progress contracts')
  })
})
