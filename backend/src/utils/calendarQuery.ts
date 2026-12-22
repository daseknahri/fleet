import escapeStringRegexp from 'escape-string-regexp'
import { bookingDateOverlapClauses } from './casablancaDate'

/**
 * Calendar truth endpoint 22 Dec 2026 — pure query construction for
 * POST /api/calendar-bookings, split out so the scoping / overlap /
 * preserveNull / truncation semantics are unit-testable without a DB.
 *
 * Why not getBookings: the scheduler used page 1 x 10,000 full
 * booking documents, and getBookings unwinds supplier/car/driver/
 * locations with preserveNullAndEmptyArrays:false BEFORE its $match,
 * so a booking whose car/driver/supplier document was deleted
 * silently disappeared from the calendar. Here the $match runs on
 * the booking's own raw fields first, lookups project only the
 * fields the calendar renders, and every unwind preserves nulls —
 * a deleted car/driver/supplier yields a visible row with a null
 * sub-document plus the raw *Id reference, never a hidden booking.
 */

// Hard row cap for one visible window (month view = 42 days). The
// response carries the exact total + a truncated flag, so hitting
// the cap is loud in the UI instead of silently dropping rows.
export const CALENDAR_BOOKING_LIMIT = 2000
export const CALENDAR_MAINTENANCE_LIMIT = 500
// Widest legitimate window is the 42-day month grid; 92 days leaves
// headroom without allowing an unbounded scan.
export const CALENDAR_MAX_WINDOW_DAYS = 92

export interface CalendarScope {
  /** Effective supplier ids (strings) the query is confined to. */
  suppliers: string[]
  /** Plain User sessions see only their own bookings. */
  driverId?: string
  /** Supplier/Staff session with no agency membership. */
  forbidden?: boolean
  /** Plain User sessions never receive agency maintenance. */
  includeMaintenance: boolean
}

/**
 * Agency scoping, mirroring getBookings: Supplier/Staff are re-pinned
 * to their agency whatever the payload asked for; a plain User is
 * pinned to itself as driver (payload suppliers still bound the
 * agencies, exactly as in getBookings); Admin honours the payload
 * supplier list.
 */
export const resolveCalendarScope = (args: {
  sessionType: string
  sessionUserId: string
  agencySupplierId?: string
  requestedSuppliers: string[]
}): CalendarScope => {
  const { sessionType, sessionUserId, agencySupplierId: agencyId, requestedSuppliers } = args
  if (sessionType === 'supplier' || sessionType === 'staff') {
    if (!agencyId) {
      return { suppliers: [], forbidden: true, includeMaintenance: false }
    }
    return { suppliers: [agencyId], includeMaintenance: true }
  }
  if (sessionType === 'user') {
    return { suppliers: requestedSuppliers, driverId: sessionUserId, includeMaintenance: false }
  }
  return { suppliers: requestedSuppliers, includeMaintenance: true }
}

export const isValidCalendarWindow = (from: Date | null, to: Date | null): boolean => {
  if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return false
  }
  if (from.getTime() > to.getTime()) {
    return false
  }
  return to.getTime() - from.getTime() <= CALENDAR_MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000
}

export interface CalendarPipelineArgs {
  /** ObjectId instances (controller-converted); typed loosely for tests. */
  supplierIds: unknown[]
  statuses: string[]
  from: Date
  to: Date
  driverId?: unknown
  pickupLocationId?: unknown
  dropOffLocationId?: unknown
  /** Raw keyword; escaped here. ObjectId keywords match _id. */
  keyword?: string
  keywordId?: unknown
  /** Extra raw-field clauses (e.g. notTemporaryBookingFilter()). */
  extraClauses?: Record<string, unknown>[]
  limit?: number
}

const lookupStage = (from: string, localField: string, as: string, project: Record<string, 1>) => ({
  $lookup: {
    from,
    let: { refId: `$${localField}` },
    pipeline: [
      { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
      { $project: project },
    ],
    as,
  },
})

export const buildCalendarPipeline = (args: CalendarPipelineArgs): Record<string, unknown>[] => {
  const limit = args.limit ?? CALENDAR_BOOKING_LIMIT
  // Match on the booking's OWN fields before any lookup: this is
  // what keeps deleted car/driver/supplier bookings visible.
  const and: Record<string, unknown>[] = [
    { supplier: { $in: args.supplierIds } },
    { status: { $in: args.statuses } },
    { deletedAt: null },
    ...(args.extraClauses || []),
    // Overlap, not containment (Casablanca bounds resolved by caller).
    ...bookingDateOverlapClauses(args.from, args.to),
  ]
  if (args.driverId) {
    and.push({ driver: { $eq: args.driverId } })
  }
  if (args.pickupLocationId) {
    and.push({ pickupLocation: { $eq: args.pickupLocationId } })
  }
  if (args.dropOffLocationId) {
    and.push({ dropOffLocation: { $eq: args.dropOffLocationId } })
  }

  const stages: Record<string, unknown>[] = [
    { $match: { $and: and } },
    lookupStage('User', 'supplier', 'supplierDoc', { _id: 1, fullName: 1 }),
    { $unwind: { path: '$supplierDoc', preserveNullAndEmptyArrays: true } },
    lookupStage('Car', 'car', 'carDoc', { _id: 1, name: 1, licensePlate: 1 }),
    { $unwind: { path: '$carDoc', preserveNullAndEmptyArrays: true } },
    lookupStage('User', 'driver', 'driverDoc', { _id: 1, fullName: 1 }),
    { $unwind: { path: '$driverDoc', preserveNullAndEmptyArrays: true } },
  ]

  const keyword = (args.keyword || '').trim()
  if (keyword) {
    if (args.keywordId) {
      stages.push({ $match: { _id: { $eq: args.keywordId } } })
    } else {
      const pattern = escapeStringRegexp(keyword)
      stages.push({
        $match: {
          $or: [
            { reference: { $regex: pattern, $options: 'i' } },
            { 'supplierDoc.fullName': { $regex: pattern, $options: 'i' } },
            { 'driverDoc.fullName': { $regex: pattern, $options: 'i' } },
            { 'carDoc.name': { $regex: pattern, $options: 'i' } },
            { 'carDoc.licensePlate': { $regex: pattern, $options: 'i' } },
          ],
        },
      })
    }
  }

  stages.push(
    {
      $project: {
        _id: 1,
        reference: 1,
        status: 1,
        from: 1,
        to: 1,
        channel: 1,
        supplierId: '$supplier',
        carId: '$car',
        driverId: '$driver',
        pickupLocationId: '$pickupLocation',
        dropOffLocationId: '$dropOffLocation',
        delivery: 1,
        returnCollection: 1,
        supplier: { $ifNull: ['$supplierDoc', null] },
        car: { $ifNull: ['$carDoc', null] },
        driver: { $ifNull: ['$driverDoc', null] },
      },
    },
    {
      $facet: {
        rows: [{ $sort: { from: 1, _id: 1 } }, { $limit: limit }],
        pageInfo: [{ $count: 'totalRecords' }],
      },
    },
  )
  return stages
}

/** Honest truncation: exact total vs rows actually returned. */
export const calendarTruncation = (total: number, returned: number): boolean => total > returned

/**
 * Maintenance due inside the window for the same agencies.
 * Completed schedules are excluded server-side (the calendar never
 * renders them); km-only schedules carry no nextDueDate and cannot
 * sit on a calendar day, so the window match excludes them too —
 * same visible behaviour as the old list-then-filter client path.
 */
export const buildMaintenanceMatch = (args: {
  supplierIds: unknown[]
  from: Date
  to: Date
}): Record<string, unknown> => ({
  supplier: { $in: args.supplierIds },
  status: { $ne: 'completed' },
  nextDueDate: { $gte: args.from, $lte: args.to },
})
