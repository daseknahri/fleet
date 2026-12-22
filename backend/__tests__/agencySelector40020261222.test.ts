import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 22 Dec 2026 console 400s (user screenshot, platform admin):
//   GET  /api/no-show-queue/en          400
//   POST /api/trashed-users/1/30/en?s=  400
// Root cause: Wave 2.11 — a platform-admin collection call must
// name its agency or requireAgencyPermission refuses 400 'Agency
// is required'. The no-show queue UI sent no selector; the Trash
// clients tab sends none either. Fixes pinned here:
//  - queue call sends the booking's supplier as ?supplier= and the
//    controller scopes the admin to that agency;
//  - trashed-users is platform-wide user management for the admin
//    (allowPlatformAdminAll, like getUsers), still agency-scoped
//    in the controller for supplier/staff.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('agency selector 400 fix (22 Dec 2026)', () => {
  test('admin queue service sends the supplier selector', () => {
    const svc = read('admin/src/services/BookingService.ts')
    expect(svc).toContain('getNoShowQueue = (signal?: AbortSignal, supplierId?: string)')
    expect(svc).toContain('params: supplierId ? { supplier: supplierId } : undefined')
  })

  test('booking detail passes the booking supplier to the queue', () => {
    const ui = read('admin/src/components/BookingSituationActions.tsx')
    expect(ui).toContain('BookingService.getNoShowQueue(controller.signal, idOf(booking.supplier))')
  })

  test('queue controller scopes admin selector, staff still need membership', () => {
    const ctrl = read('backend/src/controllers/bookingController.ts')
    expect(ctrl).toContain('const queueSupplierId = agencySupplierId(req)')
    expect(ctrl).toContain('filter.supplier = new mongoose.Types.ObjectId(queueSupplierId)')
  })

  test('trashed-users route is platform-wide for admin like getUsers', () => {
    const routes = read('backend/src/routes/userRoutes.ts')
    expect(routes).toContain('routeNames.getTrashed).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients, { allowPlatformAdminAll: true })')
    expect(routes).toContain('routeNames.getUsers).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadClients, { allowPlatformAdminAll: true })')
  })

  test('buyback trio stays hidden behind the optional toggle (merged batch)', () => {
    const ui = read('admin/src/components/BookingSituationActions.tsx')
    expect(ui).toContain('OWNER_BUYBACK_OPTIONAL')
  })
})
