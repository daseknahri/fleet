import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import User from '../models/User'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import DateBlock from '../models/DateBlock'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { sendApiError, tForRequest } from '../utils/apiError'
import { agencySupplierId, bookingLocationScopeClause } from '../utils/agencyAuthorization'
import { parseDateRange } from '../utils/casablancaDate'
import { notTemporaryBookingFilter } from '../utils/bookingReservationHelper'
import { resolveScheduleDue } from '../utils/maintenanceSchedule'
import { attachActualTimes } from './bookingController'
import { maskMoneyForRole } from '../utils/moneyMasking'
import {
  CALENDAR_BOOKING_LIMIT,
  CALENDAR_MAINTENANCE_LIMIT,
  buildCalendarPipeline,
  buildMaintenanceMatch,
  calendarTruncation,
  isValidCalendarWindow,
  resolveCalendarScope,
} from '../utils/calendarQuery'

/**
 * Calendar truth endpoint 22 Dec 2026 — POST /api/calendar-bookings.
 *
 * Dedicated lightweight projection for the vehicle scheduler,
 * replacing page 1 x 10,000 full getBookings documents. Semantics
 * (see utils/calendarQuery.ts): overlap window on Casablanca wall
 * days, agency scoping identical to getBookings (Supplier/Staff
 * re-pinned to their agency, plain User pinned to itself), deleted
 * car/driver/supplier bookings stay visible (preserveNull + raw
 * *Id fields), status/keyword (incl. plate)/location filters, and
 * maintenance due in the window as a separate field. Truncation is
 * honest: exact totals ride along and `truncated` is true only
 * when rows were actually dropped by the cap.
 */
export const getCalendarBookings = async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Partial<bookcarsTypes.CalendarBookingsPayload>

    if (!Array.isArray(body.statuses) || body.statuses.some((s) => typeof s !== 'string')) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_STATUSES')
      return
    }
    if (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !helper.isValidObjectId(id))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_SUPPLIERS')
      return
    }
    if (body.keyword !== undefined && typeof body.keyword !== 'string') {
      sendApiError(req, res, 400, 'INVALID_BOOKING_KEYWORD')
      return
    }
    if ((body.pickupLocation && !helper.isValidObjectId(body.pickupLocation))
      || (body.dropOffLocation && !helper.isValidObjectId(body.dropOffLocation))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_LOCATION_FILTER')
      return
    }
    // Casablanca wall-day bounds: a date-only `to` is the END of
    // that wall day; full datetimes are taken as-is (parseDateRange).
    const { from, to, invalid } = parseDateRange(
      body.from ? String(body.from) : undefined,
      body.to ? String(body.to) : undefined,
    )
    if (invalid || !isValidCalendarWindow(from, to)) {
      sendApiError(req, res, 400, 'INVALID_DATE_FILTER')
      return
    }

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser) {
      logger.error(`[calendar.getCalendarBookings] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }
    const scope = resolveCalendarScope({
      sessionType: String(sessionUser.type || ''),
      sessionUserId: sessionUser._id.toString(),
      agencySupplierId: agencySupplierId(req),
      requestedSuppliers: body.suppliers,
    })
    if (scope.forbidden) {
      res.status(403).send('Agency membership is required')
      return
    }

    const supplierIds = scope.suppliers.map((id) => new mongoose.Types.ObjectId(id))
    const keyword = (body.keyword || '').trim()
    const pipeline = buildCalendarPipeline({
      supplierIds,
      statuses: body.statuses,
      from: from as Date,
      to: to as Date,
      driverId: scope.driverId ? new mongoose.Types.ObjectId(scope.driverId) : undefined,
      pickupLocationId: body.pickupLocation ? new mongoose.Types.ObjectId(body.pickupLocation) : undefined,
      dropOffLocationId: body.dropOffLocation ? new mongoose.Types.ObjectId(body.dropOffLocation) : undefined,
      keyword,
      keywordId: keyword && helper.isValidObjectId(keyword) ? new mongoose.Types.ObjectId(keyword) : undefined,
      // GA #9 slice 3 - calendar confined to the staff branch scope.
      extraClauses: [
        notTemporaryBookingFilter(),
        ...(bookingLocationScopeClause(req.agency) ? [bookingLocationScopeClause(req.agency) as Record<string, unknown>] : []),
      ],
    })
    const data = await Booking.aggregate(pipeline as unknown as mongoose.PipelineStage[])
    const bookings = (data[0]?.rows || []) as bookcarsTypes.CalendarBooking[]
    // Opfix25 B - planning shows the real sortie time, not planned 00:00.
    await attachActualTimes(bookings as unknown as Record<string, unknown>[])
    // R27 (gap-hunt #1 sibling) - the projected delivery /
    // returnCollection legs carry their fee; the Mechanic planning
    // surface keeps the legs (address/phone) without the money.
    const visibleBookings = req.agency?.role === bookcarsTypes.AgencyRole.Mechanic
      ? bookings.map((booking) => maskMoneyForRole(
        booking as unknown as Record<string, unknown>, bookcarsTypes.AgencyRole.Mechanic,
      )) as unknown as bookcarsTypes.CalendarBooking[]
      : bookings
    const totalBookings = (data[0]?.pageInfo?.[0]?.totalRecords || 0) as number

    let maintenance: bookcarsTypes.CalendarMaintenance[] = []
    let totalMaintenance = 0
    if (scope.includeMaintenance && supplierIds.length > 0) {
      const match = buildMaintenanceMatch({ supplierIds, from: from as Date, to: to as Date })
      totalMaintenance = await MaintenanceSchedule.countDocuments(match)
      const rows = await MaintenanceSchedule.find(match)
        .sort({ nextDueDate: 1, _id: 1 })
        .limit(CALENDAR_MAINTENANCE_LIMIT)
        .populate('car', 'name licensePlate odometerKm')
        .lean()
      maintenance = rows
        .filter((row) => row.nextDueDate)
        .map((row) => {
          const car = row.car && typeof row.car === 'object'
            ? row.car as unknown as { _id: mongoose.Types.ObjectId, name?: string, licensePlate?: string, odometerKm?: number }
            : null
          // Live-merged due status (date + mileage legs), same as
          // the maintenance list's present().
          const due = resolveScheduleDue({
            status: row.status,
            nextDueDate: row.nextDueDate,
            nextDueMileage: row.nextDueMileage,
            intervalKm: row.intervalKm,
            lastServiceMileage: row.lastServiceMileage,
            car: car ? { odometerKm: car.odometerKm } : null,
          })
          return {
            _id: row._id.toString(),
            title: row.title,
            status: due.status,
            nextDueDate: row.nextDueDate as Date,
            carId: (car?._id || row.car).toString(),
            car: car ? { _id: car._id.toString(), name: car.name, licensePlate: car.licensePlate } : null,
            dueByMileage: due.dueByMileage,
          }
        })
        .filter((row) => row.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed)
    }

    // R36 (gap-hunt #1): closure/car blocks overlapping the
    // window, so the scheduler shows the band next to bookings.
    let dateBlocks: bookcarsTypes.CalendarDateBlock[] = []
    if (supplierIds.length > 0) {
      const blockRows = await DateBlock.find({
        supplier: { $in: supplierIds },
        from: { $lt: to as Date },
        to: { $gt: from as Date },
      }).sort({ from: 1 }).limit(500).lean()
      dateBlocks = blockRows.map((block) => ({
        _id: block._id.toString(),
        scope: block.scope,
        carId: block.car?.toString(),
        reason: block.reason,
        label: block.label,
        from: block.from,
        to: block.to,
      }))
    }

    const result: bookcarsTypes.CalendarBookingsResult = {
      bookings: visibleBookings,
      totalBookings,
      truncated: calendarTruncation(totalBookings, bookings.length),
      limit: CALENDAR_BOOKING_LIMIT,
      maintenance,
      totalMaintenance,
      maintenanceTruncated: calendarTruncation(totalMaintenance, maintenance.length),
      dateBlocks,
    }
    res.json(result)
  } catch (err) {
    logger.error(`[calendar.getCalendarBookings] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
