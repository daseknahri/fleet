import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { sendApiError, tForRequest } from '../utils/apiError'
import { AgencyPermission, agencySupplierId, bookingLocationScopeClause, hasAgencyPermission, locationScope } from '../utils/agencyAuthorization'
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
 *
 * R24 (gap-hunt #5): the driver lookup used to be a global,
 * unsorted User.find capped at 200, so a common fragment filled
 * the cap with other agencies' drivers and the agency's own
 * contract false-emptied. Driver ids are now scoped through the
 * in-scope bookings first, sorted, and only then capped. `page`
 * is bounded, a one-character query is an anchored prefix search
 * (substring search needs 2+ characters), and phone/plate/reference
 * matching normalizes separators, the Moroccan +212/00212/0 trunk
 * forms and Arabic-Indic digits on both sides.
 */

const MAX_SIZE = 1000
export const BOOKING_PICKER_MAX_PAGE = 200
const SEARCH_ID_LIMIT = 200
const MIN_SUBSTRING_LENGTH = 2

const ROW_SELECT = [
  'reference', 'supplier', 'car', 'driver', 'from', 'to', 'status',
  'lifecycle', 'price', 'financialSnapshot', 'createdAt',
  'depositSettlement', 'depositDisposition',
].join(' ')

type Row = Record<string, any>

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Arabic-Indic (U+0660-0669) and Extended Arabic-Indic (U+06F0-06F9) digits to Western. */
export const normalizePickerDigits = (value: string) => value.replace(
  /[\u0660-\u0669\u06F0-\u06F9]/g,
  (ch) => String(ch.charCodeAt(0) % 0x10),
)

// One typed digit matches the same digit stored in any of the three
// digit scripts; separators between digits/letters are optional, so
// "06 12-34", "061234" and the Arabic-Indic spelling all agree.
const digitClass = (digit: string) => `[${digit}${String.fromCharCode(0x0660 + Number(digit))}${String.fromCharCode(0x06F0 + Number(digit))}]`
const SEPARATOR = '[\\s\\-().]*'

const digitSequencePattern = (digits: string) => [...digits].map(digitClass).join(SEPARATOR)

/**
 * Phone pattern for a digits-and-separators query, or null. The
 * Moroccan trunk forms are interchangeable: a typed 06... also
 * matches a stored +2126... / 002126... and vice versa.
 */
const phonePattern = (query: string): RegExp | null => {
  const normalized = normalizePickerDigits(query)
  if (!/^\+?[\d\s\-().]+$/.test(normalized)) {
    return null
  }
  const digits = normalized.replace(/\D/g, '')
  if (digits.length < 3) {
    return null
  }
  const variants = new Set<string>([digits])
  if (digits.startsWith('00212')) {
    variants.add(`0${digits.slice(5)}`)
    variants.add(digits.slice(2))
  } else if (digits.startsWith('212') && digits.length > 3) {
    variants.add(`0${digits.slice(3)}`)
    variants.add(`00${digits}`)
  } else if (digits.startsWith('0')) {
    variants.add(`212${digits.slice(1)}`)
    variants.add(`00212${digits.slice(1)}`)
  }
  return new RegExp(`\\+?(?:${[...variants].map(digitSequencePattern).join('|')})`)
}

/**
 * Separator-insensitive pattern for plate/reference queries that
 * carry a digit ("12345 A 6" finds "12345-A-6", Arabic-Indic
 * digits included), or null when the query has no digit to anchor
 * the compaction on.
 */
const compactPattern = (query: string): RegExp | null => {
  const normalized = normalizePickerDigits(query).toUpperCase()
  if (!/\d/.test(normalized)) {
    return null
  }
  // Only letters/digits plus plate/reference separators compact:
  // a query carrying regex metacharacters ('R24.*') must stay a
  // literal text search, not silently become 'R24'.
  if (!/^[\p{L}\p{N}\s\-()./_]+$/u.test(normalized)) {
    return null
  }
  const compact = normalized.replace(/[^A-Z0-9\u0600-\u06FF]/g, '')
  if (compact.length < MIN_SUBSTRING_LENGTH) {
    return null
  }
  const parts = [...compact].map((ch) => (/\d/.test(ch) ? digitClass(ch) : escapeRegex(ch)))
  return new RegExp(parts.join(SEPARATOR), 'i')
}

// Arabic name spellings an operator types interchangeably; stored
// diacritics/tatweel between letters are optional.
const ARABIC_VARIANTS: Record<string, string> = {
  '\u0629': '[\u0629\u0647]', // teh marbuta / heh
  '\u0647': '[\u0647\u0629]',
  '\u064A': '[\u064A\u0649]', // yeh / alef maksura
  '\u0649': '[\u0649\u064A]',
  '\u0627': '[\u0627\u0623\u0625\u0622]', // alef forms
  '\u0623': '[\u0623\u0627\u0625\u0622]',
  '\u0625': '[\u0625\u0627\u0623\u0622]',
  '\u0622': '[\u0622\u0627\u0623\u0625]',
}
const ARABIC_MARKS = '[\u064B-\u0652\u0670\u0640]*'

const namePattern = (query: string, anchored: boolean): RegExp => {
  const stripped = query.replace(/[\u064B-\u0652\u0670\u0640]/g, '')
  if (!/[\u0600-\u06FF]/.test(stripped)) {
    return new RegExp(`${anchored ? '^' : ''}${escapeRegex(query)}`, 'i')
  }
  const parts = [...stripped].map((ch) => ARABIC_VARIANTS[ch] || escapeRegex(ch))
  return new RegExp(`${anchored ? '^' : ''}${parts.join(ARABIC_MARKS)}`, 'i')
}

export interface PickerSearchPatterns {
  /** Escaped text pattern (anchored prefix for a 1-character query). */
  text: RegExp
  /** Driver-name pattern with Arabic spelling variants. */
  name: RegExp
  phone: RegExp | null
  compact: RegExp | null
}

export const pickerSearchPatterns = (query: string): PickerSearchPatterns => {
  const anchored = query.length < MIN_SUBSTRING_LENGTH
  return {
    text: new RegExp(`${anchored ? '^' : ''}${escapeRegex(query)}`, 'i'),
    name: namePattern(query, anchored),
    phone: anchored ? null : phonePattern(query),
    compact: anchored ? null : compactPattern(query),
  }
}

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
    // R24: page is bounded - an unbounded skip is a cheap DB-cost
    // lever, and no picker walk legitimately passes this depth
    // (200 pages x 1,000 rows; typed search narrows far earlier).
    const page = Math.min(BOOKING_PICKER_MAX_PAGE, Math.max(1, Math.floor(Number(body.page)) || 1))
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

    // GA #9 slice 3 - picker confined to the staff branch scope
    // (in $and: the keyword search owns match.$or below).
    const branchClause = bookingLocationScopeClause(req.agency)
    const match: Record<string, unknown> = {
      deletedAt: null,
      // Same live-row definition as getBookings: Void checkout
      // placeholders (expireAt set) never enter the picker; a
      // pay-later Pending hold carrying expireAt stays.
      $and: [notTemporaryBookingFilter(), ...(branchClause ? [branchClause] : [])],
      ...(adminAggregate ? {} : { supplier: { $in: suppliers } }),
      ...(Array.isArray(body.statuses) && body.statuses.length > 0
        ? { status: { $in: body.statuses } }
        : {}),
      ...(sessionUser.type === bookcarsTypes.UserType.User
        ? { driver: new mongoose.Types.ObjectId(sessionUser._id) }
        : {}),
    }

    // R27 (gap-hunt #7 sibling) - driver email/phone matching and
    // the email/phone on returned rows are client-identity data:
    // staff need ReadClients for them (Mechanic has ReadBookings
    // only). A plain User is pinned to their own bookings above and
    // keeps the full search; Owner/Admin hold ReadClients.
    const clientContactAllowed = sessionUser.type === bookcarsTypes.UserType.User
      || hasAgencyPermission(req.agency, AgencyPermission.ReadClients)

    if (query) {
      const patterns = pickerSearchPatterns(query)
      // R24: scope drivers through the in-scope bookings BEFORE
      // matching/capping - a common fragment must not fill the cap
      // with other agencies' drivers and hide this agency's own
      // contract. Sorting makes the capped set deterministic.
      const scopedDriverIds = await Booking.distinct('driver', match)
      const [driverIds, carIds] = await Promise.all([
        User.find({
          _id: { $in: scopedDriverIds },
          $or: [
            { fullName: patterns.name },
            ...(clientContactAllowed
              ? [
                { email: patterns.text },
                { phone: patterns.text },
                ...(patterns.phone ? [{ phone: patterns.phone }] : []),
              ]
              : []),
          ],
        }).select('_id').sort({ fullName: 1, _id: 1 }).limit(SEARCH_ID_LIMIT).lean(),
        Car.find({
          ...(adminAggregate ? {} : { supplier: { $in: suppliers } }),
          // GA #9 slice 3 - car search only matches scoped branches' cars.
          ...(locationScope(req.agency) ? { locations: { $in: (locationScope(req.agency) as string[]).map((id) => new mongoose.Types.ObjectId(id)) } } : {}),
          $or: [
            { name: patterns.text },
            { licensePlate: patterns.text },
            ...(patterns.compact ? [{ licensePlate: patterns.compact }] : []),
          ],
        }).select('_id').sort({ name: 1, _id: 1 }).limit(SEARCH_ID_LIMIT).lean(),
      ])
      const or: Record<string, unknown>[] = [
        { reference: patterns.text },
        ...(patterns.compact ? [{ reference: patterns.compact }] : []),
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
      if (!clientContactAllowed && out.driver && typeof out.driver === 'object') {
        const driver = { ...out.driver }
        delete driver.email
        delete driver.phone
        out.driver = driver
      }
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
    logger.error(`[bookingPicker] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
