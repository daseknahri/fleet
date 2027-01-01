import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import Car from '../models/Car'
import Rating from '../models/Rating'
import ReviewModerationAudit from '../models/ReviewModerationAudit'
import User from '../models/User'
import * as logger from '../utils/logger'
import { isPublishableReview, toPublicReview, visibleAggregate } from '../utils/publicReviews'

/**
 * R36 gap-hunt #11 (2027-01-01) — public review text on the car page.
 *
 * Ratings already store booking-linked comment text (PS-03); this
 * controller publishes it under a strict whitelist, and gives the
 * agency a moderation list. Publish rule: booking-linked, completed
 * rental only. Default state is published (a small agency cannot
 * pre-moderate every review); hide-with-reason is the control and is
 * audit-logged. Review text is never edited. No fake reviews ever —
 * an empty list is answered honestly.
 */

const PUBLIC_PAGE_SIZE = 10
const ADMIN_PAGE_SIZE_MAX = 50

const parsePositiveInt = (value: unknown, fallback: number): number => {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

const carModelLabel = (car: { make?: string, model?: string, name?: string }): string => {
  const label = [car.make, car.model].filter(Boolean).join(' ').trim()
  return label || car.name || ''
}

interface PopulatedRating {
  _id: mongoose.Types.ObjectId
  booking?: {
    _id: mongoose.Types.ObjectId
    reference?: string
    lifecycle?: string
    status?: string
    deletedAt?: Date | null
    car?: mongoose.Types.ObjectId
  } | null
  car: mongoose.Types.ObjectId | { _id: mongoose.Types.ObjectId, name?: string, supplier?: mongoose.Types.ObjectId }
  driver?: { _id: mongoose.Types.ObjectId, fullName?: string } | null
  stars: number
  comment?: string
  hiddenAt?: Date | null
  hiddenBy?: { _id: mongoose.Types.ObjectId, fullName?: string } | mongoose.Types.ObjectId | null
  hiddenReason?: string
  attributionStrippedAt?: Date | null
  createdAt?: Date
}

const loadCarRatings = async (carId: string): Promise<PopulatedRating[]> => {
  const rows = await Rating.find({ car: carId })
    .sort({ createdAt: -1, _id: -1 })
    .populate('booking', 'reference lifecycle status deletedAt car')
    .populate('driver', 'fullName')
    .lean()
  return rows as unknown as PopulatedRating[]
}

/**
 * GET /api/car/:id/reviews?page=1 — public, paginated (10/page),
 * newest first. Payload whitelist only (see utils/publicReviews).
 * The aggregate header reflects visible reviews only; with nothing
 * hidden it equals the car's stored rating/ratingCount.
 */
export const getCarReviews = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(404).send('Car not found')
      return
    }
    const car = await Car.findOne({ _id: id, deletedAt: null })
      .select('name make model rating ratingCount')
      .lean()
    if (!car) {
      res.status(404).send('Car not found')
      return
    }
    const page = parsePositiveInt(req.query.page, 1)
    const rows = await loadCarRatings(id)
    const publishable = rows.filter((row) => isPublishableReview({
      stars: row.stars,
      comment: row.comment,
      createdAt: row.createdAt,
      hiddenAt: row.hiddenAt,
      attributionStrippedAt: row.attributionStrippedAt,
      driverFullName: row.driver?.fullName,
      booking: row.booking
        ? {
          lifecycle: row.booking.lifecycle,
          status: row.booking.status,
          deletedAt: row.booking.deletedAt,
          car: row.booking.car,
        }
        : null,
    }, id))
    const aggregate = visibleAggregate(publishable)
    const total = publishable.length
    const start = (page - 1) * PUBLIC_PAGE_SIZE
    const reviews = publishable
      .slice(start, start + PUBLIC_PAGE_SIZE)
      .map((row) => toPublicReview({
        stars: row.stars,
        comment: row.comment,
        createdAt: row.createdAt,
        hiddenAt: row.hiddenAt,
        attributionStrippedAt: row.attributionStrippedAt,
        driverFullName: row.driver?.fullName,
      }, carModelLabel(car)))
    res.json({
      reviews,
      aggregate,
      page,
      pageSize: PUBLIC_PAGE_SIZE,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / PUBLIC_PAGE_SIZE),
    })
  } catch (err) {
    logger.error('[review.getCarReviews]', err)
    res.status(500).send('Could not load reviews')
  }
}

const callerSupplierId = (req: Request): string | undefined => {
  if (req.agency?.supplierId) {
    return String(req.agency.supplierId)
  }
  if (req.user?.type === bookcarsTypes.UserType.Supplier) {
    return String(req.user._id)
  }
  return undefined
}

const adminReviewRow = (row: PopulatedRating) => {
  const carId = typeof row.car === 'object' && row.car !== null && '_id' in row.car
    ? String(row.car._id)
    : String(row.car)
  const carName = typeof row.car === 'object' && row.car !== null && 'name' in row.car
    ? row.car.name || ''
    : ''
  const hiddenByName = row.hiddenBy && typeof row.hiddenBy === 'object' && 'fullName' in row.hiddenBy
    ? row.hiddenBy.fullName || null
    : null
  return {
    _id: String(row._id),
    car: carId,
    carName,
    bookingReference: row.booking?.reference || null,
    reviewerName: row.attributionStrippedAt ? null : (row.driver?.fullName || null),
    stars: row.stars,
    text: row.attributionStrippedAt ? null : (row.comment || null),
    published: isPublishableReview({
      stars: row.stars,
      hiddenAt: row.hiddenAt,
      booking: row.booking
        ? {
          lifecycle: row.booking.lifecycle,
          status: row.booking.status,
          deletedAt: row.booking.deletedAt,
          car: row.booking.car,
        }
        : null,
    }, carId),
    hidden: !!row.hiddenAt,
    hiddenAt: row.hiddenAt || null,
    hiddenByName,
    hiddenReason: row.hiddenReason || null,
    createdAt: row.createdAt || null,
  }
}

/**
 * GET /api/agency-reviews?page=&size= — agency moderation list: every
 * booking-linked rating on the agency's cars, hidden included.
 * ManageFleet-gated at the route.
 */
export const listAgencyReviews = async (req: Request, res: Response) => {
  try {
    const supplierId = callerSupplierId(req)
    if (!supplierId) {
      res.status(403).send('Agency access required')
      return
    }
    const page = parsePositiveInt(req.query.page, 1)
    const size = Math.min(parsePositiveInt(req.query.size, 20), ADMIN_PAGE_SIZE_MAX)
    const cars = await Car.find({ supplier: supplierId }).select('_id').lean()
    const carIds = cars.map((car) => car._id)
    const total = await Rating.countDocuments({ car: { $in: carIds } })
    const rows = await Rating.find({ car: { $in: carIds } })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * size)
      .limit(size)
      .populate('booking', 'reference lifecycle status deletedAt car')
      .populate('car', 'name supplier')
      .populate('driver', 'fullName')
      .populate('hiddenBy', 'fullName')
      .lean()
    res.json({
      resultData: (rows as unknown as PopulatedRating[]).map(adminReviewRow),
      pageInfo: { page, size, totalRecords: total, totalPages: total === 0 ? 0 : Math.ceil(total / size) },
    })
  } catch (err) {
    logger.error('[review.listAgencyReviews]', err)
    res.status(500).send('Could not load reviews')
  }
}

const loadAgencyRating = async (req: Request, ratingId: string) => {
  const supplierId = callerSupplierId(req)
  if (!supplierId || !mongoose.isValidObjectId(ratingId)) {
    return null
  }
  const rating = await Rating.findById(ratingId)
  if (!rating) {
    return null
  }
  const car = await Car.findById(rating.car).select('supplier').lean()
  if (!car || String(car.supplier) !== supplierId) {
    // Another agency's review answers exactly like a missing one.
    return null
  }
  return { rating, supplierId }
}

const reloadAdminRow = async (ratingId: string) => {
  const row = await Rating.findById(ratingId)
    .populate('booking', 'reference lifecycle status deletedAt car')
    .populate('car', 'name supplier')
    .populate('driver', 'fullName')
    .populate('hiddenBy', 'fullName')
    .lean()
  return row ? adminReviewRow(row as unknown as PopulatedRating) : null
}

/**
 * POST /api/agency-reviews/:id/hide { reason } — reason mandatory,
 * text immutable, audit-logged with who/when.
 */
export const hideReview = async (req: Request, res: Response) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!reason || reason.length > 500) {
      res.status(400).send('A hide reason of at most 500 characters is required')
      return
    }
    const loaded = await loadAgencyRating(req, req.params.id)
    if (!loaded) {
      res.status(404).send('Review not found')
      return
    }
    const { rating, supplierId } = loaded
    if (rating.hiddenAt) {
      res.status(409).send('This review is already hidden')
      return
    }
    rating.hiddenAt = new Date()
    rating.hiddenBy = new mongoose.Types.ObjectId(String(req.user?._id))
    rating.hiddenReason = reason
    await rating.save()
    await ReviewModerationAudit.create({
      rating: rating._id,
      car: rating.car,
      supplier: supplierId,
      actor: req.user?._id,
      action: 'hide',
      reason,
    })
    res.json(await reloadAdminRow(String(rating._id)))
  } catch (err) {
    logger.error('[review.hideReview]', err)
    res.status(500).send('Could not hide the review')
  }
}

/** POST /api/agency-reviews/:id/unhide — restores public visibility. */
export const unhideReview = async (req: Request, res: Response) => {
  try {
    const loaded = await loadAgencyRating(req, req.params.id)
    if (!loaded) {
      res.status(404).send('Review not found')
      return
    }
    const { rating, supplierId } = loaded
    if (!rating.hiddenAt) {
      res.status(409).send('This review is not hidden')
      return
    }
    rating.hiddenAt = undefined
    rating.hiddenBy = undefined
    rating.hiddenReason = undefined
    await rating.save()
    await ReviewModerationAudit.create({
      rating: rating._id,
      car: rating.car,
      supplier: supplierId,
      actor: req.user?._id,
      action: 'unhide',
    })
    res.json(await reloadAdminRow(String(rating._id)))
  } catch (err) {
    logger.error('[review.unhideReview]', err)
    res.status(500).send('Could not unhide the review')
  }
}

/**
 * Erasure hook (#6): strip attribution + free text from every review
 * by this driver, keep the stars for aggregate integrity, audit each
 * strip. The erasure mechanism itself waits its legal ruling; this
 * hook is what it will call for the ratings slice.
 */
export const stripReviewAttribution = async (driverId: string): Promise<number> => {
  if (!mongoose.isValidObjectId(driverId)) {
    return 0
  }
  const rows = await Rating.find({ driver: driverId, attributionStrippedAt: null })
    .select('_id car')
    .lean()
  if (rows.length === 0) {
    return 0
  }
  const now = new Date()
  await Rating.updateMany(
    { _id: { $in: rows.map((row) => row._id) } },
    { $unset: { comment: '' }, $set: { attributionStrippedAt: now } },
  )
  const cars = await Car.find({ _id: { $in: rows.map((row) => row.car) } })
    .select('supplier')
    .lean()
  const supplierByCar = new Map(cars.map((car) => [String(car._id), car.supplier]))
  await ReviewModerationAudit.insertMany(rows.map((row) => ({
    rating: row._id,
    car: row.car,
    supplier: supplierByCar.get(String(row.car)),
    action: 'strip',
  })))
  return rows.length
}

// Referenced so the Booking/User models register for populate in
// every entrypoint that loads this controller first.
void Booking
void User
