import fs from 'fs'
import path from 'path'
import {
  buildCarListBaseConditions,
  buildTrashedCarListConditions,
  normalizeCarListRow,
} from '../src/utils/fleetVisibility'
import {
  DELIVERY_PROBLEM_STATUSES,
  parseDeliveryStatusFilter,
  deliveryStatusQuery,
} from '../src/utils/notificationDeliveryFilter'
import {
  AccessLogDedupeStore,
  accessLogRowKey,
  bulkInsertInsertedCount,
} from '../src/utils/accessLogDedupe'
import {
  accessLogRowKey as adminAccessLogRowKey,
  accessLogBoundaryContinuation,
  collapseAccessLogRows,
} from '../../admin/src/utils/accessLogLabels'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
const readAdmin = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

// Minimal evaluator for the exact $and conditions buildCarListBaseConditions
// emits, so the test proves the mechanism (which live cars the Mongo match
// admits) instead of only asserting source strings.
type FixtureCar = {
  _id: string
  name?: string | null
  licensePlate?: string | null
  supplier: string
  deletedAt: Date | null
}
const matchesConditions = (car: FixtureCar, conditions: Record<string, unknown>[]): boolean => (
  conditions.every((condition) => {
    if ('deletedAt' in condition) {
      const spec = condition.deletedAt as { $ne: unknown } | Date | null
      if (spec && typeof spec === 'object' && '$ne' in spec) {
        return car.deletedAt !== spec.$ne
      }
      return car.deletedAt === spec
    }
    if ('supplier' in condition) {
      const supplier = condition.supplier as { $in: unknown[] }
      return supplier.$in.map(String).includes(car.supplier)
    }
    if ('$or' in condition) {
      const clauses = condition.$or as Array<Record<string, { $regex: string, $options: string }>>
      return clauses.some((clause) => {
        const [field, spec] = Object.entries(clause)[0]
        const value = car[field as 'name' | 'licensePlate']
        // Mongo $regex only matches string values: a missing/null
        // name AND plate can never match, even the empty pattern.
        return typeof value === 'string' && new RegExp(spec.$regex, spec.$options).test(value)
      })
    }
    throw new Error(`unhandled condition ${JSON.stringify(condition)}`)
  })
)

describe('Opfix27 C - hidden live cars (orphan supplier, name/plate-less)', () => {
  const fleet: FixtureCar[] = [
    { _id: 'normal', name: 'Peugeot 208', licensePlate: '12345-A-6', supplier: 'agency1', deletedAt: null },
    { _id: 'orphan', name: 'Renault Clio', licensePlate: '999-B-6', supplier: 'deleted-agency', deletedAt: null },
    { _id: 'nameless', name: null, licensePlate: null, supplier: 'agency1', deletedAt: null },
    { _id: 'blank', name: '  ', licensePlate: '', supplier: 'agency1', deletedAt: null },
    { _id: 'trashed', name: 'Old Car', licensePlate: '1-A-1', supplier: 'agency1', deletedAt: new Date() },
    { _id: 'other-agency', name: 'Dacia Logan', licensePlate: '2-A-2', supplier: 'agency2', deletedAt: null },
  ]
  // Dashboard denominator (reportController fleetCounts): live cars in scope.
  const dashboardTotal = (supplier: string | null) => fleet
    .filter((car) => car.deletedAt === null && (!supplier || car.supplier === supplier)).length

  it('empty keyword admits every live car in scope: Cars count == dashboard denominator', () => {
    // Agency scope: orphan of another (deleted) agency is out of scope,
    // nameless/blank live cars of this agency are IN.
    const agencyConditions = buildCarListBaseConditions({
      keyword: '', supplierIds: ['agency1'], adminAggregate: false,
    })
    const agencyList = fleet.filter((car) => matchesConditions(car, agencyConditions))
    expect(agencyList.map((car) => car._id)).toEqual(['normal', 'nameless', 'blank'])
    expect(agencyList).toHaveLength(dashboardTotal('agency1'))

    // Platform-admin aggregate (no supplier selected): the orphan-supplier
    // car is counted by the dashboard, so the Cars list must show it too.
    const adminConditions = buildCarListBaseConditions({
      keyword: '   ', supplierIds: [], adminAggregate: true,
    })
    const adminList = fleet.filter((car) => matchesConditions(car, adminConditions))
    expect(adminList.map((car) => car._id)).toEqual(['normal', 'orphan', 'nameless', 'blank', 'other-agency'])
    expect(adminList).toHaveLength(dashboardTotal(null))

    // No name/plate regex clause at all when the keyword is empty -
    // that clause is what hid name/plate-less live cars.
    expect(JSON.stringify(adminConditions)).not.toContain('$regex')
    expect(JSON.stringify(adminConditions)).toContain('deletedAt')
  })

  it('a real keyword still searches name/plate and never matches a nameless car', () => {
    const conditions = buildCarListBaseConditions({
      keyword: 'clio', supplierIds: [], adminAggregate: true,
    })
    const list = fleet.filter((car) => matchesConditions(car, conditions))
    expect(list.map((car) => car._id)).toEqual(['orphan'])
    // Regex metacharacters in the keyword stay literal.
    const dotted = buildCarListBaseConditions({
      keyword: '208.', supplierIds: [], adminAggregate: true,
    })
    expect(fleet.filter((car) => matchesConditions(car, dotted))).toHaveLength(0)
  })

  it('orphan supplier row survives with a truthful placeholder, never dropped/crashing', () => {
    const orphan: Record<string, unknown> = {
      _id: 'orphan', name: 'Renault Clio', licensePlate: '999-B-6',
      supplier: null, _supplierId: 'deleted-agency',
    }
    normalizeCarListRow(orphan)
    expect(orphan.supplierMissing).toBe(true)
    expect(orphan.identityMissing).toBe(false)
    expect(orphan.supplier).toEqual({ _id: 'deleted-agency', fullName: '' })
    expect(orphan).not.toHaveProperty('_supplierId')

    const nameless: Record<string, unknown> = {
      _id: 'nameless', name: null, licensePlate: null,
      supplier: { _id: 'agency1', fullName: 'Agency One', avatar: 'a.png', email: 'secret@x' },
      _supplierId: 'agency1',
    }
    normalizeCarListRow(nameless)
    expect(nameless.supplierMissing).toBe(false)
    expect(nameless.identityMissing).toBe(true)
    // Supplier is trimmed to the public list shape exactly as before.
    expect(nameless.supplier).toEqual({ _id: 'agency1', fullName: 'Agency One', avatar: 'a.png' })
  })

  it('getCars pipeline preserves orphan rows; storefront search is untouched', () => {
    const car = read('src/controllers/carController.ts')
    expect(car).toContain('buildCarListBaseConditions')
    expect(car).toContain('preserveNullAndEmptyArrays: true')
    expect(car).toContain('normalizeCarListRow')
    const list = readAdmin('admin/src/components/CarList.tsx')
    expect(list).toContain('SUPPLIER_MISSING')
    expect(list).toContain('UNNAMED_CAR')
    const types = readAdmin('packages/bookcars-types/index.ts')
    expect(types).toContain('supplierMissing')
    expect(types).toContain('identityMissing')
  })

  // Opfix27 integrate residual (lane C): a trashed orphan car was
  // hidden in Trash - getTrashedCars unwound supplier without
  // preserve, and the admin scope only ever listed existing
  // suppliers, so the orphan id never matched the $in either.
  it('trashed orphan + nameless cars are visible to platform admin, scoped for agencies', () => {
    const trashedFleet: FixtureCar[] = [
      { _id: 'trashed-normal', name: 'Peugeot 208', licensePlate: '1-A-1', supplier: 'agency1', deletedAt: new Date() },
      { _id: 'trashed-orphan', name: 'Renault Clio', licensePlate: '2-B-2', supplier: 'deleted-agency', deletedAt: new Date() },
      { _id: 'trashed-nameless', name: null, licensePlate: null, supplier: 'agency1', deletedAt: new Date() },
      { _id: 'live-orphan', name: 'Dacia Logan', licensePlate: '3-C-3', supplier: 'deleted-agency', deletedAt: null },
      { _id: 'trashed-other', name: 'Fiat Tipo', licensePlate: '4-D-4', supplier: 'agency2', deletedAt: new Date() },
    ]
    // Platform admin aggregate: every trashed car, orphan included;
    // live cars never leak into Trash.
    const adminConditions = buildTrashedCarListConditions({
      keyword: '', supplierIds: [], adminAggregate: true,
    })
    expect(trashedFleet.filter((car) => matchesConditions(car, adminConditions)).map((car) => car._id))
      .toEqual(['trashed-normal', 'trashed-orphan', 'trashed-nameless', 'trashed-other'])
    expect(JSON.stringify(adminConditions)).not.toContain('$regex')
    // Agency scope: own trashed cars only (nameless included), never
    // another agency's or a deleted agency's.
    const agencyConditions = buildTrashedCarListConditions({
      keyword: '  ', supplierIds: ['agency1'], adminAggregate: false,
    })
    expect(trashedFleet.filter((car) => matchesConditions(car, agencyConditions)).map((car) => car._id))
      .toEqual(['trashed-normal', 'trashed-nameless'])
    // A real keyword still searches name/plate only.
    const keywordConditions = buildTrashedCarListConditions({
      keyword: 'clio', supplierIds: [], adminAggregate: true,
    })
    expect(trashedFleet.filter((car) => matchesConditions(car, keywordConditions)).map((car) => car._id))
      .toEqual(['trashed-orphan'])
  })

  it('getTrashedCars preserves orphan rows and Trash labels them', () => {
    const car = read('src/controllers/carController.ts')
    const start = car.indexOf('export const getTrashedCars')
    expect(start).toBeGreaterThan(-1)
    const section = car.slice(start, start + 4000)
    expect(section).toContain('buildTrashedCarListConditions')
    expect(section).toContain("preserveNullAndEmptyArrays: true")
    expect(section).toContain('normalizeCarListRow(row)')
    const trash = readAdmin('admin/src/pages/Trash.tsx')
    expect(trash).toContain('SUPPLIER_MISSING')
    expect(trash).toContain('UNNAMED_CAR')
  })
})

describe('Opfix27 C - delivery problems bounded server-side (status list + limit/total)', () => {
  it('parses a comma status list, dedupes, refuses anything unknown', () => {
    expect(DELIVERY_PROBLEM_STATUSES).toEqual(['failed', 'queued', 'sending'])
    expect(parseDeliveryStatusFilter(undefined)).toBeUndefined()
    expect(parseDeliveryStatusFilter('failed')).toEqual(['failed'])
    expect(parseDeliveryStatusFilter('failed,queued,sending')).toEqual(['failed', 'queued', 'sending'])
    expect(parseDeliveryStatusFilter('failed, failed')).toEqual(['failed'])
    expect(parseDeliveryStatusFilter('')).toBeNull()
    expect(parseDeliveryStatusFilter('failed,')).toBeNull()
    expect(parseDeliveryStatusFilter('bogus')).toBeNull()
    expect(parseDeliveryStatusFilter(['failed'])).toBeNull()
    expect(deliveryStatusQuery(['failed'])).toBe('failed')
    expect(deliveryStatusQuery(['failed', 'queued'])).toEqual({ $in: ['failed', 'queued'] })
  })

  it('Notifications fetches ONE bounded page (latest 20) with the exact total', () => {
    const ctrl = read('src/controllers/notificationDeliveryController.ts')
    expect(ctrl).toContain('parseDeliveryStatusFilter')
    expect(ctrl).toContain('deliveryStatusQuery')
    const svc = readAdmin('admin/src/services/NotificationDeliveryService.ts')
    expect(svc).toContain('listPaged')
    const list = readAdmin('admin/src/components/NotificationList.tsx')
    expect(list).toContain('listPaged')
    expect(list).toContain('deliveryTotal')
    // The old unbounded per-status triple fetch is gone.
    expect(list).not.toContain("status: 'failed'")
    expect(list).not.toContain('Promise.allSettled')
  })
})

describe('Opfix27 C - access log page-boundary collapse + write-dedupe release', () => {
  const row = (id: string, at: string, p = '/api/rental-payments/whatsapp-queue') => ({
    _id: id, actor: { _id: 'admin1' }, agency: null,
    action: 'agency:readPayments', method: 'GET', path: p, createdAt: at,
  })

  it('backend and admin row keys agree, so boundary keys compare equal', () => {
    const backendKey = accessLogRowKey({
      actor: 'admin1', agency: null, action: 'agency:readPayments',
      method: 'GET', path: '/api/rental-payments/whatsapp-queue',
    })
    expect(adminAccessLogRowKey(row('1', '2026-12-25T10:00:00Z') as never)).toBe(backendKey)
    // Populated and raw-id shapes key the same.
    expect(accessLogRowKey({
      actor: { _id: 'admin1' }, agency: { _id: 'agency1' },
      action: 'a', method: 'GET', path: '/p',
    })).toBe(accessLogRowKey({
      actor: 'admin1', agency: 'agency1', action: 'a', method: 'GET', path: '/p',
    }))
  })

  it('a repeat group split by the page boundary is labelled as continuing', () => {
    const collapsed = collapseAccessLogRows([
      row('1', '2026-12-25T10:00:10Z'),
      row('2', '2026-12-25T10:00:05Z'),
      row('3', '2026-12-25T09:59:00Z', '/api/rental-payments/pending-refunds'),
    ] as never)
    const sameKey = adminAccessLogRowKey(row('x', '2026-12-25T10:01:00Z') as never)
    const otherKey = adminAccessLogRowKey(row('y', '2026-12-25T09:58:00Z', '/api/approvals') as never)
    expect(accessLogBoundaryContinuation(collapsed, { prevKey: sameKey, nextKey: otherKey }))
      .toEqual({ firstContinuesFromPrev: true, lastContinuesToNext: false })
    expect(accessLogBoundaryContinuation(collapsed, { prevKey: null, nextKey: null }))
      .toEqual({ firstContinuesFromPrev: false, lastContinuesToNext: false })
    expect(accessLogBoundaryContinuation([], { prevKey: sameKey, nextKey: sameKey }))
      .toEqual({ firstContinuesFromPrev: false, lastContinuesToNext: false })

    const ctrl = read('src/controllers/adminAccessLogController.ts')
    expect(ctrl).toContain('boundary')
    expect(ctrl).toContain('accessLogRowKey')
    const page = readAdmin('admin/src/pages/AdminAccessLog.tsx')
    expect(page).toContain('CONTINUES_FROM_PREV')
    expect(page).toContain('CONTINUES_ON_NEXT')
  })

  it('a failed insert releases its dedupe slot; a newer claim is never erased', () => {
    const store = new AccessLogDedupeStore()
    const t0 = 1_000_000
    const claim = store.claim('k', 'GET', t0)
    expect(claim).toBe(t0)
    // Identical polling read inside the window is suppressed...
    expect(store.claim('k', 'GET', t0 + 5_000)).toBeNull()
    // ...but the insert failed, so the slot is released and the next
    // read logs again instead of the minute being silently lost.
    expect(store.release('k', claim as number)).toBe(true)
    expect(store.claim('k', 'GET', t0 + 6_000)).toBe(t0 + 6_000)
    // Releasing with the OLD timestamp must not erase the newer claim.
    expect(store.release('k', t0)).toBe(false)
    expect(store.claim('k', 'GET', t0 + 7_000)).toBeNull()
    // Writes always claim; after the window a read claims again.
    expect(store.claim('k', 'POST', t0 + 8_000)).toBe(t0 + 8_000)
    expect(store.claim('k', 'GET', t0 + 8_000 + 61_000)).toBe(t0 + 69_000)
  })

  it('dedupe store is bounded by pruning oldest, never by clearing all', () => {
    const store = new AccessLogDedupeStore(3)
    store.claim('a', 'GET', 1)
    store.claim('b', 'GET', 2)
    store.claim('c', 'GET', 3)
    store.claim('d', 'GET', 4)
    expect(store.size).toBe(3)
    // 'a' (oldest) was pruned; b/c/d still suppress inside the window.
    expect(store.claim('b', 'GET', 5)).toBeNull()
    expect(store.claim('a', 'GET', 6)).toBe(6)
  })

  it('partial bulk inserts are detected so only total failures release slots', () => {
    expect(bulkInsertInsertedCount(new Error('boom'))).toBe(0)
    expect(bulkInsertInsertedCount({ insertedCount: 2 })).toBe(2)
    expect(bulkInsertInsertedCount({ result: { insertedCount: 1 } })).toBe(1)
    expect(bulkInsertInsertedCount({ insertedDocs: [{}, {}] })).toBe(2)
    const auth = read('src/utils/agencyAuthorization.ts')
    expect(auth).toContain('AccessLogDedupeStore')
    expect(auth).toContain('release')
    expect(auth).toContain('bulkInsertInsertedCount')
  })
})
