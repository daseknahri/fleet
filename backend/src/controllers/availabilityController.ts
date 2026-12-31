import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import DateBlock from '../models/DateBlock'
import WaitlistEntry from '../models/WaitlistEntry'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'
import * as logger from '../utils/logger'
import { tForRequest } from '../utils/apiError'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { reservationStatusOr } from '../utils/bookingReservationHelper'
import {
  ABANDONED_REMINDER_DELAY_MS,
  WAITLIST_CONSENT_VERSION,
  asSupportedLocale,
  invalidDateBlockField,
  invalidWaitlistField,
  normalizeWaitlistContact,
  waitlistDedupeKey,
  waitlistExpiresAt,
} from '../utils/availabilityBlocks'
import { notifyMatchingWaitlist, notifySupplierWaitlist } from '../utils/waitlistNotify'

/**
 * R36 (gap-hunt #1 + #3) - date blocks (agency closure / car
 * garage weeks) + waitlist/abandoned demand capture.
 * Staff doors are agency-scoped by the route permission
 * middleware (ManageFleet for blocks, ManageBookings for the
 * demand list with its contact PII); public capture doors are
 * rate-limited and consent-gated, and an entry always belongs
 * to exactly one agency (from its car, or an explicit supplier)
 * so the staff list can never leak across agencies.
 */

const supplierFor = (req: Request): string | undefined => (req.user?.type === bookcarsTypes.UserType.Admin
  ? (typeof req.query.supplier === 'string' && req.query.supplier)
    || (typeof req.body?.supplier === 'string' && req.body.supplier)
    || agencySupplierId(req)
  : agencySupplierId(req))

/** Existing reserving bookings overlapping a proposed block - warn, never cancel. */
const overlappingBookingWarnings = async (
  supplierId: string,
  scope: 'agency' | 'car',
  carId: string | undefined,
  from: Date,
  to: Date,
) => {
  const now = new Date()
  const rows = await Booking.find({
    supplier: new mongoose.Types.ObjectId(supplierId),
    ...(scope === 'car' && carId ? { car: new mongoose.Types.ObjectId(carId) } : {}),
    deletedAt: null,
    from: { $lt: to },
    to: { $gt: from },
    $or: reservationStatusOr(now),
    lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled] },
  }).select('_id reference car from to').sort({ from: 1 }).limit(50).lean()
  return rows.map((row) => ({
    bookingId: row._id.toString(),
    reference: row.reference,
    car: row.car?.toString(),
    from: row.from,
    to: row.to,
  }))
}

const presentBlock = (block: Record<string, unknown>) => ({
  _id: String(block._id),
  scope: block.scope,
  supplier: String(block.supplier),
  car: block.car ? String(block.car) : undefined,
  reason: block.reason,
  label: block.label,
  from: block.from,
  to: block.to,
  createdAt: block.createdAt,
  updatedAt: block.updatedAt,
})

export const listDateBlocks = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.status(400).send('INVALID_SUPPLIER: Agency is required')
      return
    }
    const blocks = await DateBlock.find({ supplier })
      .sort({ from: 1 })
      .limit(500)
      .lean()
    res.json(blocks.map((block) => presentBlock(block as unknown as Record<string, unknown>)))
  } catch (err) {
    logger.error('[availability.listDateBlocks]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const createDateBlock = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.status(400).send('INVALID_SUPPLIER: Agency is required')
      return
    }
    const body = (req.body || {}) as Record<string, unknown>
    const invalid = invalidDateBlockField(body)
    if (invalid) {
      res.status(400).send(`${invalid}: Invalid date block`)
      return
    }
    const scope = body.scope as 'agency' | 'car'
    let carId: string | undefined
    if (scope === 'car') {
      if (!mongoose.isValidObjectId(body.car as string)) {
        res.status(400).send('DATE_BLOCK_CAR: Invalid car')
        return
      }
      const car = await Car.findOne({ _id: body.car as string, supplier: new mongoose.Types.ObjectId(supplier), deletedAt: null }).select('_id').lean()
      if (!car) {
        res.status(404).send('Car not found')
        return
      }
      carId = String(car._id)
    }
    const from = new Date(body.from as string)
    const to = new Date(body.to as string)
    const warnings = await overlappingBookingWarnings(supplier, scope, carId, from, to)
    const block = await DateBlock.create({
      scope,
      supplier: new mongoose.Types.ObjectId(supplier),
      car: carId ? new mongoose.Types.ObjectId(carId) : undefined,
      reason: ((body.reason as string) || (scope === 'agency' ? 'closure' : 'maintenance')) as 'closure' | 'maintenance' | 'ownerUse' | 'other',
      label: typeof body.label === 'string' ? body.label.trim() : undefined,
      from,
      to,
      createdBy: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
    })
    res.status(201).json({
      block: presentBlock(block.toObject() as unknown as Record<string, unknown>),
      // Existing bookings are unaffected; staff see exactly which
      // ones overlap so they can call the customer if needed.
      overlappingBookings: warnings,
    })
  } catch (err) {
    logger.error('[availability.createDateBlock]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const updateDateBlock = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const { id } = req.params
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid date block')
      return
    }
    const existing = await DateBlock.findOne({ _id: id, supplier })
    if (!existing) {
      res.status(404).send('Date block not found')
      return
    }
    const body = (req.body || {}) as Record<string, unknown>
    const merged = {
      scope: existing.scope,
      car: existing.car?.toString(),
      reason: body.reason !== undefined ? body.reason : existing.reason,
      label: body.label !== undefined ? body.label : existing.label,
      from: body.from !== undefined ? body.from : existing.from,
      to: body.to !== undefined ? body.to : existing.to,
    }
    const invalid = invalidDateBlockField(merged)
    if (invalid) {
      res.status(400).send(`${invalid}: Invalid date block`)
      return
    }
    const from = new Date(merged.from as string)
    const to = new Date(merged.to as string)
    const warnings = await overlappingBookingWarnings(
      supplier,
      existing.scope,
      existing.car?.toString(),
      from,
      to,
    )
    existing.reason = merged.reason as typeof existing.reason
    existing.label = typeof merged.label === 'string' ? merged.label.trim() : undefined
    existing.from = from
    existing.to = to
    await existing.save()
    // Shortening a block frees dates: notify matching waitlist.
    if (existing.scope === 'car' && existing.car) {
      void notifyMatchingWaitlist({
        supplierId: supplier,
        carId: existing.car.toString(),
        from,
        to,
      })
    }
    res.json({
      block: presentBlock(existing.toObject() as unknown as Record<string, unknown>),
      overlappingBookings: warnings,
    })
  } catch (err) {
    logger.error('[availability.updateDateBlock]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const deleteDateBlock = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const { id } = req.params
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid date block')
      return
    }
    const existing = await DateBlock.findOneAndDelete({ _id: id, supplier }).lean()
    if (!existing) {
      res.status(404).send('Date block not found')
      return
    }
    // Unblocking is an availability return: notify the waitlist once.
    if (existing.scope === 'car' && existing.car) {
      void notifyMatchingWaitlist({
        supplierId: supplier,
        carId: existing.car.toString(),
        from: existing.from,
        to: existing.to,
      })
    } else {
      void notifySupplierWaitlist(supplier, existing.from, existing.to)
    }
    res.json({ deleted: true })
  } catch (err) {
    logger.error('[availability.deleteDateBlock]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

const captureEntry = async (
  req: Request,
  res: Response,
  source: 'waitlist' | 'abandoned',
) => {
  const body = (req.body || {}) as Record<string, unknown>
  const invalid = invalidWaitlistField(body)
  if (invalid) {
    res.status(400).send(`${invalid}: ${invalid === 'WAITLIST_CONSENT_REQUIRED'
      ? 'Consent is required to contact you about availability.'
      : 'Invalid waitlist request'}`)
    return
  }
  if (source === 'abandoned' && body.contactType !== 'email') {
    res.status(400).send('WAITLIST_CONTACT: An email is required for the reminder')
    return
  }
  const contact = normalizeWaitlistContact(body.contactType, body.contact)!
  let supplierId: string | undefined
  let carId: string | undefined
  let carType: string | undefined
  if (body.car !== undefined && body.car !== null && body.car !== '') {
    if (!mongoose.isValidObjectId(body.car as string)) {
      res.status(400).send('WAITLIST_CAR: Invalid car')
      return
    }
    const car = await Car.findOne({ _id: body.car, deletedAt: null })
      .select('_id supplier type')
      .lean()
    if (!car) {
      res.status(404).send('Car not found')
      return
    }
    carId = String(car._id)
    supplierId = String(car.supplier)
    carType = car.type
  } else if (typeof body.supplier === 'string' && body.supplier) {
    if (!mongoose.isValidObjectId(body.supplier)) {
      res.status(400).send('WAITLIST_SUPPLIER: Invalid agency')
      return
    }
    const supplier = await User.findOne({
      _id: body.supplier,
      type: bookcarsTypes.UserType.Supplier,
      blacklisted: false,
    }).select('_id').lean()
    if (!supplier) {
      res.status(404).send('Agency not found')
      return
    }
    supplierId = String(supplier._id)
    if (typeof body.carType === 'string' && body.carType.length <= 40) {
      carType = body.carType
    }
  }
  if (!supplierId) {
    // No agency = no owner for the contact PII; refuse rather
    // than store an entry every agency could read.
    res.status(400).send('WAITLIST_SUPPLIER: Agency or car is required')
    return
  }
  const from = new Date(body.from as string)
  const to = new Date(body.to as string)
  const dedupeKey = waitlistDedupeKey({
    supplier: supplierId,
    car: carId,
    carType,
    contactType: contact.contactType,
    contact: contact.contact,
    from,
    to,
    source,
  })
  const now = new Date()
  // Dedupe: resubmitting the same opt-in returns the same entry,
  // never a second one (and never resets a notified entry).
  const entry = await WaitlistEntry.findOneAndUpdate(
    { dedupeKey },
    {
      $setOnInsert: {
        supplier: supplierId,
        car: carId,
        carType,
        contactType: contact.contactType,
        contact: contact.contact,
        from,
        to,
        locale: asSupportedLocale(body.locale),
        source,
        status: 'pending',
        consentAt: now,
        consentVersion: WAITLIST_CONSENT_VERSION,
        dedupeKey,
        expiresAt: waitlistExpiresAt(to),
        ...(source === 'abandoned'
          ? { remindAt: new Date(now.getTime() + ABANDONED_REMINDER_DELAY_MS) }
          : {}),
      },
    },
    { upsert: true, new: true },
  ).lean()
  res.status(201).json({ _id: String(entry._id), status: entry.status })
}

export const createWaitlistEntry = async (req: Request, res: Response) => {
  try {
    await captureEntry(req, res, 'waitlist')
  } catch (err) {
    logger.error('[availability.createWaitlistEntry]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const createAbandonedCapture = async (req: Request, res: Response) => {
  try {
    await captureEntry(req, res, 'abandoned')
  } catch (err) {
    logger.error('[availability.createAbandonedCapture]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const listWaitlistEntries = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.status(400).send('INVALID_SUPPLIER: Agency is required')
      return
    }
    const status = typeof req.query.status === 'string' ? req.query.status : undefined
    const entries = await WaitlistEntry.find({
      supplier: new mongoose.Types.ObjectId(supplier),
      ...(status && ['pending', 'notified', 'expired', 'reminded'].includes(status)
        ? { status: status as 'pending' | 'notified' | 'expired' | 'reminded' }
        : {}),
    })
      .sort({ createdAt: -1 })
      .limit(500)
      .populate('car', 'name licensePlate')
      .lean() as unknown as Array<Record<string, unknown> & {
        _id: mongoose.Types.ObjectId
        car?: { _id: mongoose.Types.ObjectId, name?: string, licensePlate?: string } | mongoose.Types.ObjectId
      }>
    res.json(entries.map((entry) => ({
      _id: String(entry._id),
      car: entry.car && typeof entry.car === 'object' && 'name' in entry.car
        ? {
          _id: String(entry.car._id),
          name: entry.car.name,
          licensePlate: entry.car.licensePlate,
        }
        : undefined,
      carType: entry.carType,
      contactType: entry.contactType,
      contact: entry.contact,
      from: entry.from,
      to: entry.to,
      locale: entry.locale,
      source: entry.source,
      status: entry.status,
      consentAt: entry.consentAt,
      expiresAt: entry.expiresAt,
      notifiedAt: entry.notifiedAt,
      remindedAt: entry.remindedAt,
      notifyChannel: entry.notifyChannel,
      createdAt: entry.createdAt,
    })))
  } catch (err) {
    logger.error('[availability.listWaitlistEntries]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const deleteWaitlistEntry = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    const { id } = req.params
    if (!supplier || !mongoose.isValidObjectId(supplier) || !mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid waitlist entry')
      return
    }
    const deleted = await WaitlistEntry.findOneAndDelete({ _id: id, supplier }).lean()
    if (!deleted) {
      res.status(404).send('Waitlist entry not found')
      return
    }
    res.json({ deleted: true })
  } catch (err) {
    logger.error('[availability.deleteWaitlistEntry]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
