import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import i18n from '../lang/i18n'
import { sendApiError } from '../utils/apiError'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { getContractReceivables } from '../utils/contractReceivable'
import { maskMoneyForRole } from '../utils/moneyMasking'
import { notTemporaryBookingFilter } from '../utils/bookingReservationHelper'

/**
 * R19 slim booking picker (29 Dec 2026, R18 gap-hunt #2) -
 * POST /api/bookings/picker.
 *
 * The Payments/Invoices contract pickers used to walk EVERY
 * getBookings page at ~2.9 KB/row (populated supplier/car/driver/
 * locations + receivable read-model): a 3,650-booking agency
 * downloaded ~10 MB across sequential pages to pick one contract,
 * with a 20,000-row ceiling past which rows silently went partial.
 * This endpoint answers the picker server-side: paged, searchable
 * (reference / driver name-email-phone / car name-plate / exact id),
 * slim projection only (reference, driver, car, dates, status,
 * lifecycle, price, deposit+rental snapshot figures, receivable
 * balance figures for the returned page). Definitions/scoping/
 * masking are getBookings'/dashboardQueue's: Supplier/Staff are
 * re-pinned to their agency (the body can never widen), a platform
 * Admin may name suppliers or send [] for every agency, a plain
 * User is pinned to itself, mechanic money is masked, trashed rows
 * never appear. The client walks slim pages (or typeaheads with
 * `query`) and falls back to the old getBookings walk only when
 * this endpoint fails - it never renders a guessed empty picker.
 */

const MAX_SIZE = 1000
const SEARCH_ID_LIMIT = 200

const ROW_SELECT = [
  'reference', 'supplier', 'car', 'driver', 'from', 'to', 'status',
  'lifecycle', 'price', 'financialSnapshot', 'createdAt',
  'depositSettlement', 'depositDisposition',
].join(' ')

type Row = Record<string, any>

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const getBookingPicker = async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as {
      suppliers?: unknown, statuses?: unknown, query?: unknown, page?: unknown, size?: unknown,
    }
    if (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !helper.isValidObjectId(id))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_SUPPLIERS')
      return
    }
    const validStatuses = Object.values(bookcarsTypes.BookingStatus) as string[]
    if (body.statuses !== undefined
      && (!Array.isArray(body.statuses) || body.statuses.some((s) => !validStatuses.includes(s as string)))) {
      sendApiError(req, res, 400, 'INVALID_BOOKING_STATUSES')
      return
    }
    const query = typeof body.query === 'string' ? body.query.trim().slice(0, 100) : ''
    const page = Math.max(1, Math.floor(Number(body.page)) || 1)
    const size = Math.min(MAX_SIZE, Math.max(1, Math.floor(Number(body.size)) || 50))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser) {
      logger.error(`[bookingPicker] Unauthorized attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot get booking information')
      return
    }

    let suppliers = (body.suppliers as string[]).map((id) => new mongoose.Types.ObjectId(id))
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      suppliers = [new mongoose.Types.ObjectId(supplierId)]
    }
    const adminAggregate = sessionUser.type === bookcarsTypes.UserType.Admin && suppliers.length === 0

    const match: Record<string, unknown> = {
      deletedAt: null,
      // Same live-row definition as getBookings: Void checkout
      // placeholders (expireAt set) never enter the picker; a
      // pay-later Pending hold carrying expireAt stays.
      $and: [notTemporaryBookingFilter()],
      ...(adminAggregate ? {} : { supplier: { $in: suppliers } }),
      ...(Array.isArray(body.statuses) && body.statuses.length > 0
        ? { status: { $in: body.statuses } }
        : {}),
      ...(sessionUser.type === bookcarsTypes.UserType.User
        ? { driver: new mongoose.Types.ObjectId(sessionUser._id) }
        : {}),
    }

    if (query) {
      const rx = new RegExp(escapeRegex(query), 'i')
      const [driverIds, carIds] = await Promise.all([
        User.find({ $or: [{ fullName: rx }, { email: rx }, { phone: rx }] })
          .select('_id').limit(SEARCH_ID_LIMIT).lean(),
        Car.find({
          ...(adminAggregate ? {} : { supplier: { $in: suppliers } }),
          $or: [{ name: rx }, { licensePlate: rx }],
        }).select('_id').limit(SEARCH_ID_LIMIT).lean(),
      ])
      const or: Record<string, unknown>[] = [
        { reference: rx },
        { driver: { $in: driverIds.map((d: Row) => d._id) } },
        { car: { $in: carIds.map((c: Row) => c._id) } },
      ]
      if (helper.isValidObjectId(query)) {
        or.push({ _id: new mongoose.Types.ObjectId(query) })
      }
      match.$or = or
    }

    const mechanic = req.agency?.role === bookcarsTypes.AgencyRole.Mechanic
    const [total, rows] = await Promise.all([
      Booking.countDocuments(match),
      Booking.find(match)
        .select(ROW_SELECT)
        .populate('car', 'name licensePlate')
        .populate('driver', 'fullName email phone')
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .lean() as unknown as Promise<Row[]>,
    ])

    const receivables = mechanic ? new Map() : await getContractReceivables(
      rows as unknown as Parameters<typeof getContractReceivables>[0],
      new Date(),
    )

    const presented = rows.map((row) => {
      const out: Row = { ...row }
      const receivable = receivables.get(String(row._id))
      if (receivable) {
        out.depositPaid = receivable.depositPayments
        out.rentOutstanding = Math.max(0, Number((
          receivable.rentalTotal - receivable.postedPayments - receivable.chargeCredits
        ).toFixed(2)))
        out.outstandingBalance = receivable.outstandingBalance
        out.depositDue = receivable.depositDue
        out.cashToCollect = receivable.cashToCollect
        out.depositHeld = receivable.depositHeld
      }
      // Only the figures the picker/dialog consume cross the wire:
      // rental total + deposit amount (Payments eligibility reads
      // depositAmount; caps re-fetch purpose-remaining on open).
      if (out.financialSnapshot) {
        out.financialSnapshot = {
          rentalTotal: out.financialSnapshot.rentalTotal,
          depositAmount: out.financialSnapshot.depositAmount,
        }
      }
      delete out.depositSettlement
      delete out.depositDisposition
      return mechanic
        ? maskMoneyForRole(out, bookcarsTypes.AgencyRole.Mechanic)
        : out
    })

    const payload: bookcarsTypes.BookingPickerResult = {
      rows: presented as bookcarsTypes.Booking[],
      total,
      page,
      size,
      partial: total > page * size,
    }
    res.json(payload)
  } catch (err) {
    logger.error(`[bookingPicker] ${i18n.t('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, i18n.t('ERROR'))
  }
}
