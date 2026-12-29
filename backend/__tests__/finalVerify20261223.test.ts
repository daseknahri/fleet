import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Final verification 23 Dec 2026 - remaining proven P1/P2 from the
// form-error sweep waiting list (quick items only; agency-picker UIs
// and client-link stay ranked, not half-built).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('final verify (23 Dec 2026)', () => {
  test('contract charge create is idempotent (model, replay, mismatch, race)', () => {
    const model = read('backend/src/models/ContractCharge.ts')
    expect(model).toContain('idempotencyKey: { type: String, maxlength: 200, trim: true }')
    expect(model).toContain("schema.index({ idempotencyKey: 1 }, { unique: true, sparse: true })")
    const ctrl = read('backend/src/controllers/contractOperationController.ts')
    expect(ctrl).toContain('CHARGE_IDEMPOTENCY_MISMATCH')
    expect(ctrl).toContain('const sameChargePayload')
    expect(ctrl).toContain("dup?.code === 11000")
    expect(ctrl).toContain('res.status(200).json(existing)')
  })

  test('add charge and settlement confirm send stable keys under a ref lock', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('const busyRef = useRef(false)')
    expect(ui).toContain('chargeKeyRef.current = `charge-${globalThis.crypto.randomUUID()}`')
    expect(ui).toContain('settlementKeyRef.current = `settlement-${globalThis.crypto.randomUUID()}`')
    expect(ui).toContain('idempotencyKey: `${settlementKeyRef.current}:${line.kind}`')
    expect(read('admin/src/services/ContractOperationService.ts')).toContain('idempotencyKey?: string')
  })

  test('snapshot and complete are disabled with reasons in dead states', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('const snapshotReady = !!handoverInsp && !!returnInsp && !hasPendingCharge')
    expect(ui).toContain('disabled={busy || !snapshotReady}')
    expect(ui).toContain('strings.SNAPSHOT_DISABLED_REASON')
    expect(ui).toContain('strings.COMPLETE_BLOCKED_PENDING')
    expect(ui).toContain('strings.COMPLETE_BLOCKED_SNAPSHOT')
    expect(ui).toContain('|| !!completeBlockedReason')
    const lang = read('admin/src/lang/contract-operations.ts')
    expect(lang.match(/SNAPSHOT_DISABLED_REASON:/g)).toHaveLength(4)
    expect(lang.match(/COMPLETE_BLOCKED_PENDING:/g)).toHaveLength(4)
    expect(lang.match(/COMPLETE_BLOCKED_SNAPSHOT:/g)).toHaveLength(4)
  })

  test('bulk Pending is disabled for paid/cancelled selections', () => {
    const list = read('admin/src/components/BookingList.tsx')
    expect(list).toContain('const selectedPendingBlocked = selectedHasPaymentStatus || selectedHasCancelled')
    expect(list).toContain('disablePending={selectedPendingBlocked}')
    expect(list).toContain('const bulkBusyRef = useRef(false)')
    expect(list).toContain('disabled={!status}')
    const status = read('admin/src/components/StatusList.tsx')
    expect(status).toContain('disablePending?: boolean')
    expect(status).toContain('disabled={disablePending}')
    expect(read('admin/src/lang/booking-list.ts').match(/PENDING_DISABLED_BULK:/g)).toHaveLength(4)
  })

  test('maintenance deletes lock synchronously and dead deletes are disabled', () => {
    const ui = read('admin/src/pages/Maintenance.tsx')
    expect(ui).toContain('const deleteBusyRef = useRef(false)')
    expect(ui.match(/if \(deleteBusyRef\.current\) \{/g)).toHaveLength(4)
    expect(ui.match(/disabled=\{deleteBusy \|\| deleteReason\.trim\(\)\.length < 3\}/g)).toHaveLength(4)
    expect(ui).toContain('disabled={(rowMenu?.expense.paidAmount ?? 0) > 0}')
    expect(ui).toContain('strings.DELETE_BLOCKED_PAID')
    expect(ui).toContain('disabled={(workOrder.expenseCount || 0) > 0}')
    expect(ui).toContain('strings.DELETE_BLOCKED_LINKED')
    const lang = read('admin/src/lang/maintenance.ts')
    expect(lang.match(/DELETE_BLOCKED_PAID:/g)).toHaveLength(4)
    expect(lang.match(/DELETE_BLOCKED_LINKED:/g)).toHaveLength(4)
  })

  test('trash restore/purge hold a ref lock and disable while busy', () => {
    const ui = read('admin/src/pages/Trash.tsx')
    expect(ui).toContain('const busyRef = useRef(false)')
    expect(ui.match(/if \(busyRef\.current\) return/g)).toHaveLength(2)
    expect(ui).toContain('disabled={busy || !reasonValid || purgeBlocked}')
  })

  test('update-booking delete on a live booking explains the trash-first guard', () => {
    const ui = read('admin/src/pages/UpdateBooking.tsx')
    expect(ui).toContain('const bookingTrashed')
    expect(ui).toContain('trashStrings.NOT_TRASHED_GUARD')
    expect(ui).toContain('disabled={!bookingTrashed || !deleteReasonValid}')
    expect(read('admin/src/lang/trash.ts').match(/NOT_TRASHED_GUARD:/g)).toHaveLength(4)
  })

  test('payments cannot save before the cap answers', () => {
    const ui = read('admin/src/pages/Payments.tsx')
    expect(ui).toContain('|| cap === null')
    expect(ui).toContain('(!!form.booking && cap === null)')
    expect(ui).toContain('strings.CAP_LOADING')
    expect(read('admin/src/lang/payments.ts').match(/CAP_LOADING:/g)).toHaveLength(4)
  })

  test('empty supplier scope does not fire a second fetch/toast', () => {
    for (const rel of ['admin/src/pages/Trash.tsx', 'admin/src/pages/CancelRequests.tsx', 'admin/src/pages/AmendRequests.tsx']) {
      expect(read(rel)).toContain('suppliers.length === 0')
    }
    expect(read('admin/src/components/GlobalSearch.tsx')).toContain('(!suppliers || suppliers.length === 0)')
    expect(read('admin/src/pages/Dashboard.tsx')).toContain('helper.admin(u) && supplierIds.length === 0')
  })
})
