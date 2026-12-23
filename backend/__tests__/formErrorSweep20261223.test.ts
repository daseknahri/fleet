import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Form-error sweep 23 Dec 2026 — user: "as many form show me error".
// Same classes as the 22 Dec fixes, remaining known instances:
//  (a) Return-alerts popup sends no agency selector; route lacked
//      allowPlatformAdminAll and controller required membership, so
//      the platform admin got 400/403 on Bookings. Decision: admin
//      aggregates all agencies, agency staff stay own-agency, admin
//      ack/snooze/contact scope through the booking's own agency.
//  (b) WhatsAppPayments confirm/reject + Invoices runAction
//      (create/issue/void/link/unlink/quotes) used state-only busy
//      locks — same-tick double tap fired twice; refusal left the
//      stale row/action on screen to repeat the error.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('form-error sweep (23 Dec 2026)', () => {
  test('return-alerts list is platform-wide for admin, mutations are not', () => {
    const routes = read('backend/src/routes/bookingRoutes.ts')
    expect(routes).toContain('ManageBookings, { allowPlatformAdminAll: true }), returnAlertController.listReturnAlerts')
    expect(routes).toContain('ManageBookings), returnAlertController.ackReturnAlert')
    expect(routes).not.toContain('allowPlatformAdminAll: true }), returnAlertController.ackReturnAlert')
  })

  test('return-alerts controller aggregates for admin, scopes staff', () => {
    const ctrl = read('backend/src/controllers/returnAlertController.ts')
    expect(ctrl).toContain('supplierId: string | null')
    expect(ctrl).toContain('req.user?.type === bookcarsTypes.UserType.Admin ? null : undefined')
    expect(ctrl).toContain('...(supplierId ? { supplier: supplierId } : {})')
    expect(ctrl).toContain('logAdminResourceAccess(req, bookingSupplierId')
  })

  test('whatsapp confirm/reject has a synchronous lock and reloads on refusal', () => {
    const ui = read('admin/src/pages/WhatsAppPayments.tsx')
    expect(ui).toContain('const busyRef = useRef(false)')
    expect(ui).toContain('if (busyRef.current || !pendingRow')
    expect(ui).toContain('busyRef.current = true')
    expect(ui).toContain('busyRef.current = false')
  })

  test('invoices runAction has a synchronous lock', () => {
    const ui = read('admin/src/pages/Invoices.tsx')
    expect(ui).toContain('const busyRef = React.useRef(false)')
    expect(ui).toContain('if (busyRef.current) {')
    expect(ui).toContain('busyRef.current = true')
    expect(ui).toContain('busyRef.current = false')
  })

  test('error code is read from data.code, not matched in localized text', () => {
    const helper = read('admin/src/utils/helper.ts')
    expect(helper).toContain('export const getErrorCode')
    expect(read('admin/src/pages/CreateBooking.tsx')).toContain("errorCode === 'ELIGIBILITY_WARNING'")
    expect(read('admin/src/components/QuickCreate.tsx')).toContain("helper.getErrorCode(err) === 'ELIGIBILITY_WARNING'")
    expect(read('admin/src/pages/UpdateBooking.tsx')).toContain('helper.getErrorCode(err)')
    expect(read('admin/src/components/ContractOperations.tsx')).toContain('helper.getErrorCode(err)')
  })

  test('server refusal text is not swallowed by generic toasts', () => {
    expect(read('admin/src/pages/Billing.tsx')).toContain('helper.error(err, strings.ACTION_ERROR)')
    expect(read('admin/src/pages/Billing.tsx')).not.toContain('helper.error(strings.ACTION_ERROR)')
    expect(read('admin/src/pages/GoLive.tsx')).toContain('helper.error(err, strings.TEST_MAIL_FAILED)')
    expect(read('admin/src/pages/Imports.tsx')).toContain('helper.getErrorMessage(err, strings.ACTION_ERROR)')
    // helper.error(plainString) shows the string instead of generic.
    expect(read('admin/src/utils/helper.ts')).toContain("typeof err === 'string'")
  })

  test('admin creates derive agency from the linked resource', () => {
    expect(read('backend/src/routes/importRoutes.ts')).toContain('withUpload ? undefined : { allowPlatformAdminAll: true }')
    expect(read('backend/src/controllers/invoiceController.ts')).toContain("logAdminResourceAccess(req, supplierId, 'invoice:create')")
    expect(read('backend/src/controllers/quoteController.ts')).toContain("logAdminResourceAccess(req, supplierId, 'quote:create')")
  })

  test('central locks are synchronous and lists reload on refusal', () => {
    expect(read('admin/src/components/ConfirmActionDialog.tsx')).toContain('busyRef.current')
    expect(read('admin/src/pages/Agents.tsx')).toContain('busyRef.current')
    expect(read('admin/src/pages/Reminders.tsx')).toContain('busyRef.current')
    expect(read('admin/src/pages/CashJournal.tsx')).toContain('savingRef.current')
    expect(read('admin/src/pages/CashJournal.tsx')).toContain('movementDateRef.current')
  })

  test('dead actions are not offered', () => {
    expect(read('admin/src/components/QuickCreate.tsx')).not.toContain('expensePaidAmount')
    expect(read('admin/src/pages/Invoices.tsx')).toContain('disabled={busy || !quote.booking}')
  })

  test('empty lists: agency without avatar still scopes admin lists', () => {
    const supplier = read('backend/src/controllers/supplierController.ts')
    expect(supplier).toContain('agencySession')
    expect(supplier).toContain('? { type: bookcarsTypes.UserType.Supplier }')
    expect(read('backend/src/controllers/bookingController.ts')).toContain('adminAggregate')
    expect(read('backend/src/controllers/carController.ts')).toContain('adminAggregate')
    expect(read('backend/src/routes/bookingRoutes.ts')).toContain('ReadBookings, { allowPlatformAdminAll: true }')
    expect(read('backend/src/routes/carRoutes.ts')).toContain('ReadFleet, { allowPlatformAdminAll: true }')
  })
})
