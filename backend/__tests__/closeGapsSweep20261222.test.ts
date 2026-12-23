import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Close-gaps sweep 22 Dec 2026 — same two bug classes as the
// maintenance-payments 409 and agents/kpis 400 fixes, hunted across
// the codebase before the combined deploy:
//  (a) GET /api/quotes: controller scope() is platform-wide ({}) for
//      an admin with no selector, exactly like invoices, and the
//      admin Quotes tab sends no selector — but the route lacked
//      allowPlatformAdminAll, so the platform admin got 400 'Agency
//      is required'. Mutations keep the selector requirement.
//  (b) Agent settle dialog: backend honours an idempotency key, but
//      the payload type did not declare it and the UI sent none, with
//      a state-only busy lock — a same-tick double tap on a partial
//      settle recorded it twice. Stable key per attempt + sync lock.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('close-gaps sweep (22 Dec 2026)', () => {
  test('quotes list is platform-wide for admin like invoices list', () => {
    const routes = read('backend/src/routes/quoteRoutes.ts')
    expect(routes).toContain('ReadInvoices, { allowPlatformAdminAll: true }), controller.list')
    expect(routes).toContain('ManageInvoices), controller.create')
    expect(routes).not.toContain('ManageInvoices, { allowPlatformAdminAll: true })')
  })

  test('quote controller scope stays platform-wide without a selector', () => {
    const ctrl = read('backend/src/controllers/quoteController.ts')
    expect(ctrl).toContain('return selected ? { supplier: selected } : {}')
  })

  test('settle payload declares the idempotency key', () => {
    expect(read('packages/bookcars-types/index.ts')).toContain('idempotencyKey?: string')
  })

  test('agents settle sends a stable key behind a synchronous lock', () => {
    const ui = read('admin/src/pages/Agents.tsx')
    expect(ui).toContain('const settleKeyRef = useRef')
    expect(ui).toContain('settleSavingRef.current')
    expect(ui).toContain('idempotencyKey: settleKeyRef.current.key')
  })
})
