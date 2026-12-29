import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// GA autopilot Round 4 — duplicate doors v2 (29 Dec 2026), base 34c13245.
// One no-show door (Situation staff-call trio), Amend-only dates,
// status select cannot bypass lifecycle, completed/cancelled locked.
// No money-logic change: the shared no-show/cancel engines are untouched.
describe('Doors v2: one no-show door', () => {
  it('booking detail danger zone routes to the Situation trio, never marks itself', () => {
    const src = read('../admin/src/pages/UpdateBooking.tsx')
    expect(src).not.toContain('handleMarkNoShow')
    expect(src).not.toContain('BookingService.markNoShow')
    expect(src).toContain('data-testid="noshow-route"')
    expect(src).toContain('strings.NO_SHOW_ROUTE')
    expect(src).toContain("document.getElementById('resv-noshow')")
    // Arriving from Payments lands on the same door.
    expect(src).toContain("window.location.hash === '#resv-noshow'")
  })

  it('Payments receivables menu routes to the booking situation panel', () => {
    const src = read('../admin/src/pages/Payments.tsx')
    expect(src).not.toContain('handleMarkNoShow')
    expect(src).not.toContain('BookingService.markNoShow')
    expect(src).toContain('navigate(`/update-booking?b=${id}#resv-noshow`)')
    expect(src).toContain('strings.NO_SHOW_ROUTE')
  })

  it('the Situation trio is still the acting door', () => {
    const src = read('../admin/src/components/BookingSituationActions.tsx')
    expect(src).toContain("noShowCall('wontShow')")
    expect(src).toContain("noShowCall('noAnswer')")
    expect(src).toContain("noShowCall('coming')")
    expect(src).toContain('id="resv-noshow"')
  })
})

describe('Doors v2: Amend-only dates, terminal locked', () => {
  it('edit-form date pickers are read-only and Save sends stored dates/status', () => {
    const src = read('../admin/src/pages/UpdateBooking.tsx')
    expect(src).not.toContain('showClear')
    expect(src.split('readOnly\r\n').length - 1 + src.split('readOnly\n').length - 1).toBeGreaterThanOrEqual(2)
    expect(src).toContain('from: new Date(booking.from)')
    expect(src).toContain('to: new Date(booking.to)')
    expect(src).toContain('status: booking.status')
    expect(src).toContain('data-testid="dates-amend-route"')
    expect(src).toContain('strings.DATES_AMEND_ONLY')
    expect(src).toContain('strings.DATES_LOCKED_TERMINAL')
  })

  it('completed/cancelled locks the form, Save and Amend', () => {
    const src = read('../admin/src/pages/UpdateBooking.tsx')
    expect(src).toContain('const bookingTerminal')
    expect(src).toContain('disabled={readOnlyInspection || bookingTerminal}')
    expect(src).toContain('{!readOnlyInspection && !bookingTerminal && (')
    expect(src).toContain('const canAmend = !readOnlyInspection && !!booking && !bookingTerminal')
    expect(src).toContain('data-testid="terminal-locked-notice"')
  })

  it('backend update locks rental terms on Cancelled too', () => {
    const src = read('src/controllers/bookingController.ts')
    const lock = src.slice(src.indexOf('const lifecycleTermsChanged'), src.indexOf('const lifecycleTermsChanged') + 700)
    expect(lock).toContain('ContractLifecycle.Completed')
    expect(lock).toContain('ContractLifecycle.Cancelled')
  })
})

describe('Doors v2: status select cannot bypass lifecycle', () => {
  it('edit-form status is a read-only chip with the route help', () => {
    const src = read('../admin/src/pages/UpdateBooking.tsx')
    const statusBlock = src.slice(src.indexOf('Doors v2: status is read-only'), src.indexOf('Doors v2: status is read-only') + 700)
    expect(statusBlock).toContain('<StatusList')
    expect(statusBlock).toContain('disabled')
    expect(statusBlock).not.toContain('onChange')
    expect(src).toContain('strings.STATUS_ROUTE_HELP')
  })

  it('bulk dialog never offers Cancelled', () => {
    const src = read('../admin/src/components/BookingList.tsx')
    expect(src).toContain('disableCancelled cancelDisabledReason={strings.CANCEL_DISABLED_BULK}')
    expect(src).not.toContain('disableCancelled={selectedHasPaymentStatus}')
  })

  it('backend cancel flips require explicit reason (+ refund decision on update)', () => {
    const src = read('src/controllers/bookingController.ts')
    expect(src).not.toContain("flipReasonRaw || 'Cancelled via booking edit.'")
    expect(src).not.toContain("let bulkCancelReason = 'Cancelled via bulk status change.'")
    expect(src).toContain('CANCEL_REFUND_DECISION_REQUIRED')
    expect(src).toContain('if (flipReasonRaw.length < 3')
    expect(src).toContain('flipsLiveBooking && (bulkReasonRaw.length < 3')
  })
})

describe('Doors v2: i18n keys in FR/EN/AR/ES', () => {
  it('booking lang carries the five new keys four times each', () => {
    const src = read('../admin/src/lang/booking.ts')
    for (const key of ['NO_SHOW_ROUTE', 'DATES_AMEND_ONLY', 'DATES_LOCKED_TERMINAL', 'STATUS_ROUTE_HELP', 'TERMINAL_LOCKED_NOTICE']) {
      expect(src.split(`${key}:`).length - 1).toBe(4)
    }
  })

  it('payments and booking-list route keys exist four times each', () => {
    expect(read('../admin/src/lang/payments.ts').split('NO_SHOW_ROUTE:').length - 1).toBe(4)
    expect(read('../admin/src/lang/booking-list.ts').split('CANCEL_DISABLED_BULK:').length - 1).toBe(4)
  })
})
