import { describe, expect, test } from '@jest/globals'
import {
  CALENDAR_BOOKING_LIMIT,
  buildCalendarPipeline,
  buildMaintenanceMatch,
  calendarTruncation,
  isValidCalendarWindow,
  resolveCalendarScope,
} from '../src/utils/calendarQuery'
import { parseDateRange } from '../src/utils/casablancaDate'

// Calendar truth endpoint 22 Dec 2026 — dedicated lightweight
// scheduler projection. These tests pin the semantics that made
// the old page-1x10000 getBookings path untruthful: deleted
// car/driver/supplier bookings hidden by preserveNull:false
// unwinds, silent truncation at the cap, and agency scoping.

const from = new Date('2026-12-01T00:00:00.000Z')
const to = new Date('2026-12-31T23:59:59.999Z')
const baseArgs = {
  supplierIds: ['agency-1'],
  statuses: ['reserved', 'paid'],
  from,
  to,
}

describe('resolveCalendarScope', () => {
  test('Supplier is re-pinned to its agency, payload suppliers ignored', () => {
    const scope = resolveCalendarScope({
      sessionType: 'supplier', sessionUserId: 'agency-1', agencySupplierId: 'agency-1', requestedSuppliers: ['other'],
    })
    expect(scope.suppliers).toEqual(['agency-1'])
    expect(scope.driverId).toBeUndefined()
    expect(scope.includeMaintenance).toBe(true)
  })

  test('Staff is re-pinned to its agency membership', () => {
    const scope = resolveCalendarScope({
      sessionType: 'staff', sessionUserId: 'staff-1', agencySupplierId: 'agency-9', requestedSuppliers: ['other'],
    })
    expect(scope.suppliers).toEqual(['agency-9'])
  })

  test('Supplier/Staff without agency membership is forbidden', () => {
    for (const sessionType of ['supplier', 'staff']) {
      const scope = resolveCalendarScope({
        sessionType, sessionUserId: 'x', agencySupplierId: undefined, requestedSuppliers: ['agency-1'],
      })
      expect(scope.forbidden).toBe(true)
      expect(scope.suppliers).toEqual([])
    }
  })

  test('plain User is pinned to itself as driver and gets no maintenance', () => {
    const scope = resolveCalendarScope({
      sessionType: 'user', sessionUserId: 'client-1', agencySupplierId: undefined, requestedSuppliers: ['agency-1'],
    })
    expect(scope.driverId).toBe('client-1')
    expect(scope.suppliers).toEqual(['agency-1'])
    expect(scope.includeMaintenance).toBe(false)
  })

  test('Admin honours the payload supplier list', () => {
    const scope = resolveCalendarScope({
      sessionType: 'admin', sessionUserId: 'admin-1', agencySupplierId: undefined, requestedSuppliers: ['a', 'b'],
    })
    expect(scope.suppliers).toEqual(['a', 'b'])
    expect(scope.driverId).toBeUndefined()
    expect(scope.includeMaintenance).toBe(true)
  })
})

describe('isValidCalendarWindow', () => {
  test('accepts the 42-day month grid and rejects open/inverted/huge windows', () => {
    expect(isValidCalendarWindow(from, to)).toBe(true)
    expect(isValidCalendarWindow(null, to)).toBe(false)
    expect(isValidCalendarWindow(from, null)).toBe(false)
    expect(isValidCalendarWindow(to, from)).toBe(false)
    expect(isValidCalendarWindow(from, new Date('2027-06-01T00:00:00.000Z'))).toBe(false)
  })

  test('date-only bounds are Casablanca wall days (to = end of wall day)', () => {
    const range = parseDateRange('2026-12-01', '2026-12-31')
    expect(range.invalid).toBe(false)
    expect(isValidCalendarWindow(range.from, range.to)).toBe(true)
    // End-of-day, not midnight at the start of the `to` day.
    expect((range.to as Date).getTime() - (range.from as Date).getTime()).toBeGreaterThan(30 * 24 * 3600 * 1000)
  })
})

describe('buildCalendarPipeline', () => {
  test('matches raw booking fields before any lookup (deleted docs stay visible)', () => {
    const pipeline = buildCalendarPipeline(baseArgs)
    const first = pipeline[0] as { $match: { $and: Record<string, unknown>[] } }
    expect(first.$match).toBeDefined()
    const and = first.$match.$and
    expect(and).toContainEqual({ supplier: { $in: ['agency-1'] } })
    expect(and).toContainEqual({ status: { $in: ['reserved', 'paid'] } })
    expect(and).toContainEqual({ deletedAt: null })
    // Overlap, not containment.
    expect(and).toContainEqual({ to: { $gt: from } })
    expect(and).toContainEqual({ from: { $lte: to } })
    // No dotted sub-document match pre-lookup.
    expect(JSON.stringify(and)).not.toContain('supplier._id')
    expect(JSON.stringify(and)).not.toContain('car._id')
    expect(JSON.stringify(and)).not.toContain('driver._id')
  })

  test('every unwind preserves nulls; lookups project only calendar fields', () => {
    const pipeline = buildCalendarPipeline(baseArgs)
    const unwinds = pipeline.filter((stage) => '$unwind' in stage) as { $unwind: { path: string, preserveNullAndEmptyArrays: boolean } }[]
    expect(unwinds.map((u) => u.$unwind.path)).toEqual(['$supplierDoc', '$carDoc', '$driverDoc'])
    for (const u of unwinds) {
      expect(u.$unwind.preserveNullAndEmptyArrays).toBe(true)
    }
    const lookups = pipeline.filter((stage) => '$lookup' in stage) as { $lookup: { from: string, pipeline: Record<string, unknown>[] } }[]
    expect(lookups.map((l) => l.$lookup.from)).toEqual(['User', 'Car', 'User'])
    const carProject = lookups[1].$lookup.pipeline[1] as { $project: Record<string, number> }
    expect(carProject.$project).toEqual({ _id: 1, name: 1, licensePlate: 1 })
  })

  test('projection is lightweight and carries raw ids + null-safe sub-documents', () => {
    const pipeline = buildCalendarPipeline(baseArgs)
    const project = pipeline.find((stage) => '$project' in stage) as { $project: Record<string, unknown> }
    expect(Object.keys(project.$project).sort()).toEqual([
      '_id', 'car', 'carId', 'channel', 'delivery', 'driver', 'driverId', 'dropOffLocationId',
      'from', 'pickupLocationId', 'reference', 'returnCollection', 'status', 'supplier', 'supplierId', 'to',
    ])
    expect(project.$project.carId).toBe('$car')
    expect(project.$project.car).toEqual({ $ifNull: ['$carDoc', null] })
    expect(project.$project.driver).toEqual({ $ifNull: ['$driverDoc', null] })
    expect(project.$project.supplier).toEqual({ $ifNull: ['$supplierDoc', null] })
    // No money/signature/history fields leak into the calendar payload.
    expect(JSON.stringify(project)).not.toContain('price')
    expect(JSON.stringify(project)).not.toContain('signingNonce')
  })

  test('driver pin and location filters match raw ids', () => {
    const pipeline = buildCalendarPipeline({
      ...baseArgs, driverId: 'client-1', pickupLocationId: 'loc-1', dropOffLocationId: 'loc-2',
    })
    const and = (pipeline[0] as { $match: { $and: Record<string, unknown>[] } }).$match.$and
    expect(and).toContainEqual({ driver: { $eq: 'client-1' } })
    expect(and).toContainEqual({ pickupLocation: { $eq: 'loc-1' } })
    expect(and).toContainEqual({ dropOffLocation: { $eq: 'loc-2' } })
  })

  test('keyword matches reference, names and plate, escaped; ObjectId keyword matches _id', () => {
    const pipeline = buildCalendarPipeline({ ...baseArgs, keyword: '12-A.*' })
    const keywordStage = pipeline.find((stage) => JSON.stringify(stage).includes('licensePlate')
      && '$match' in stage) as { $match: { $or: Record<string, { $regex: string }>[] } }
    const fields = keywordStage.$match.$or.map((clause) => Object.keys(clause)[0])
    expect(fields).toEqual([
      'reference', 'supplierDoc.fullName', 'driverDoc.fullName', 'carDoc.name', 'carDoc.licensePlate',
    ])
    for (const clause of keywordStage.$match.$or) {
      expect(Object.values(clause)[0].$regex).toBe('12\\x2dA\\.\\*')
    }
    const byId = buildCalendarPipeline({ ...baseArgs, keyword: '507f1f77bcf86cd799439011', keywordId: 'oid' })
    expect(byId).toContainEqual({ $match: { _id: { $eq: 'oid' } } })
  })

  test('facet returns capped rows sorted by start plus exact total', () => {
    const pipeline = buildCalendarPipeline(baseArgs)
    const facet = pipeline[pipeline.length - 1] as {
      $facet: { rows: Record<string, unknown>[], pageInfo: Record<string, unknown>[] }
    }
    expect(facet.$facet.rows).toEqual([{ $sort: { from: 1, _id: 1 } }, { $limit: CALENDAR_BOOKING_LIMIT }])
    expect(facet.$facet.pageInfo).toEqual([{ $count: 'totalRecords' }])
  })
})

describe('calendarTruncation', () => {
  test('true only when rows were actually dropped (no cap false-positive)', () => {
    expect(calendarTruncation(0, 0)).toBe(false)
    expect(calendarTruncation(CALENDAR_BOOKING_LIMIT, CALENDAR_BOOKING_LIMIT)).toBe(false)
    expect(calendarTruncation(CALENDAR_BOOKING_LIMIT + 1, CALENDAR_BOOKING_LIMIT)).toBe(true)
  })
})

describe('buildMaintenanceMatch', () => {
  test('same agencies, due inside window, completed excluded', () => {
    expect(buildMaintenanceMatch({ supplierIds: ['agency-1'], from, to })).toEqual({
      supplier: { $in: ['agency-1'] },
      status: { $ne: 'completed' },
      nextDueDate: { $gte: from, $lte: to },
    })
  })
})
