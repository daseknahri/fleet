import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Trash 409 fix (24 Dec 2026): user clicked in Trash, got a console
// AxiosError 409. Root cause: purge dialog warning counted only
// posted payments / non-void invoices / pending charges, while the
// purge routes block on ANY linked record - so a clean-looking
// dialog confirmed straight into a 409, shown only as a toast.
// Fix: warning endpoints return exact purgeBlockers, dialog
// disables impossible purge/restore and shows refusals inline.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('trash 409 (24 Dec 2026)', () => {
  test('warning endpoints return exact purge blockers', () => {
    const booking = read('backend/src/controllers/bookingController.ts')
    for (const code of ['RENTAL_PAYMENT', 'INVOICE', 'CONTRACT_CHARGE', 'QUOTE', 'CONTRACT_SNAPSHOT', 'CONTRACT_INSPECTION', 'AGENT_SETTLEMENT']) {
      expect(booking).toContain(`'${code}'`)
    }
    // OpFix27 D: client purge also blocks on credit/quotes/ratings.
    const user = read('backend/src/controllers/userController.ts')
    for (const code of ['BOOKING', 'CLIENT_CREDIT', 'QUOTE', 'RATING']) {
      expect(user).toContain(`'${code}'`)
    }
    const car = read('backend/src/controllers/carController.ts')
    expect(car).toContain("'SEED_PROTECTED'")
    expect(car).toContain("'CAR_HISTORY'")
    // Car booking-history 409 is coded (was uncoded 'Conflict: ...').
    expect(car).toContain('PURGE_BLOCKED_CAR_HISTORY: This car has booking history')
    expect(read('packages/bookcars-types/index.ts')).toContain('purgeBlockers?: string[]')
  })

  test('cancelled/completed booking restores as exact reversal', () => {
    const booking = read('backend/src/controllers/bookingController.ts')
    expect(booking).toContain('booking.status === bookcarsTypes.BookingStatus.Cancelled')
    expect(booking).toContain('restore is an exact reversal')
  })

  test('dialog disables impossible actions and errors inline', () => {
    const ui = read('admin/src/pages/Trash.tsx')
    expect(ui).toContain('const purgeBlocked = pendingIds.length === 1 && !!warning?.purgeBlockers?.length')
    expect(ui).toContain('disabled={busy || !reasonValid || purgeBlocked}')
    expect(ui).toContain('const restorePastPickup')
    expect(ui).toContain('disabled={busy || restorePastPickup}')
    expect(ui).toContain('helper.getErrorCode(err)')
    expect(ui).toContain("code.startsWith('PURGE_BLOCKED')")
    expect(ui.match(/<Alert severity="error">\{dialogError\}<\/Alert>/g)).toHaveLength(2)
    // No toast-only refusal left in confirm handlers.
    expect(ui.match(/handleDialogError\(err\)/g)).toHaveLength(2)
  })

  test('new trash strings exist in all four locales', () => {
    const lang = read('admin/src/lang/trash.ts')
    for (const key of ['PURGE_BLOCKED_NOTE', 'WARNING_UNAVAILABLE', 'ERR_NOT_TRASHED', 'ERR_PURGE_BLOCKED_BOOKING', 'ERR_PURGE_BLOCKED_CLIENT', 'ERR_PURGE_BLOCKED_CAR', 'ERR_RESTORE_PAST_PICKUP', 'ERR_OVERLAP', 'ERR_GENERIC']) {
      expect(lang.match(new RegExp(`${key}:`, 'g'))).toHaveLength(4)
    }
  })
})
