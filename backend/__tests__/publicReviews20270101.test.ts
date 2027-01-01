import 'dotenv/config'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import * as env from '../src/config/env.config'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Rating from '../src/models/Rating'
import ReviewModerationAudit from '../src/models/ReviewModerationAudit'
import User from '../src/models/User'
import { stripReviewAttribution } from '../src/controllers/reviewController'
import { isPublishableReview, toPublicReview, visibleAggregate } from '../src/utils/publicReviews'

//
// R36 gap-hunt #11 (2027-01-01) — public review text on the car page.
// Only booking-linked ratings from completed rentals publish, under a
// strict PII whitelist; agency moderation hides with a mandatory
// reason (audit-logged, text immutable) and unhide restores. The
// public aggregate reflects visible reviews only and equals the
// stored rating/ratingCount when nothing is hidden. No fake reviews:
// the empty state is an empty list.
//

let SUPPLIER_ID: string
let OTHER_SUPPLIER_ID: string
let DRIVER_ID: string
let LOCATION_ID: string
let CAR_ID: string
let EMPTY_CAR_ID: string
let PAGE_CAR_ID: string
let REVIEW_5_ID: string
let REVIEW_1_ID: string

const DAY = 24 * 60 * 60 * 1000
const bookingIds: string[] = []
const carIds: string[] = []

const makeCar = async (name: string, supplier = SUPPLIER_ID) => {
  const car = new Car({
    name,
    make: 'Dacia',
    model: 'Logan',
    supplier,
    minimumAge: 21,
    locations: [LOCATION_ID],
    dailyPrice: 300,
    deposit: 5000,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull,
    mileage: -1,
    cancellation: 0,
    amendments: 0,
    theftProtection: 0,
    collisionDamageWaiver: 0,
    fullInsurance: 0,
    additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi,
    multimedia: [],
    isDateBasedPrice: false,
    dateBasedPrices: [],
  })
  await car.save()
  carIds.push(car._id.toString())
  return car._id.toString()
}

let bookingSeq = 0
const makeBooking = async (
  carId: string,
  lifecycle: bookcarsTypes.ContractLifecycle,
  status = bookcarsTypes.BookingStatus.PaidInFull,
) => {
  bookingSeq += 1
  const now = Date.now()
  const booking = new Booking({
    supplier: SUPPLIER_ID,
    car: carId,
    driver: DRIVER_ID,
    pickupLocation: LOCATION_ID,
    dropOffLocation: LOCATION_ID,
    from: new Date(now - 10 * DAY),
    to: new Date(now - 5 * DAY),
    status,
    lifecycle,
    price: 1500,
    reference: `GA-REV-${String(bookingSeq).padStart(4, '0')}`,
    sessionId: `sess-rev-${bookingSeq}`,
  })
  await booking.save()
  bookingIds.push(booking._id.toString())
  return booking._id.toString()
}

const makeRating = async (
  bookingId: string,
  carId: string,
  stars: number,
  comment?: string,
  createdAt?: Date,
) => {
  const rating = new Rating({
    booking: bookingId,
    car: carId,
    driver: DRIVER_ID,
    stars,
    comment,
    ...(createdAt ? { createdAt, updatedAt: createdAt } : {}),
  })
  await rating.save()
  return rating._id.toString()
}

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()

  const supplierName = testHelper.getSupplierName()
  SUPPLIER_ID = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
  const otherName = testHelper.getSupplierName()
  OTHER_SUPPLIER_ID = await testHelper.createSupplier(`${otherName}@test.bookcars.ma`, otherName)

  const driver = new User({
    fullName: 'Yasmine Benali',
    email: testHelper.GetRandomEmail(),
    phone: '+212600000000',
    language: testHelper.LANGUAGE,
    type: bookcarsTypes.UserType.User,
  })
  await driver.save()
  DRIVER_ID = driver._id.toString()

  LOCATION_ID = await testHelper.createLocation('Reviews Location EN', 'Reviews Location FR')

  CAR_ID = await makeCar('Reviews Test Car')
  EMPTY_CAR_ID = await makeCar('Reviews Empty Car')
  PAGE_CAR_ID = await makeCar('Reviews Pagination Car')

  // Completed rentals: 5 stars with text, 4 stars star-only, 1 star
  // with text (the moderation target). Stored aggregate = 10/3.
  const b5 = await makeBooking(CAR_ID, bookcarsTypes.ContractLifecycle.Completed)
  REVIEW_5_ID = await makeRating(b5, CAR_ID, 5, 'Voiture propre, accueil parfait.', new Date('2026-12-20T10:00:00Z'))
  const b4 = await makeBooking(CAR_ID, bookcarsTypes.ContractLifecycle.Completed)
  await makeRating(b4, CAR_ID, 4, undefined, new Date('2026-12-10T10:00:00Z'))
  const b1 = await makeBooking(CAR_ID, bookcarsTypes.ContractLifecycle.Completed)
  REVIEW_1_ID = await makeRating(b1, CAR_ID, 1, 'Attente longue au comptoir.', new Date('2026-11-15T10:00:00Z'))
  await Car.updateOne({ _id: CAR_ID }, { $set: { rating: 3.33, ratingCount: 3 } })

  // Never publish: incomplete rental, cancelled booking, and a rating
  // whose booking belongs to another car (unlinked for this car).
  const bActive = await makeBooking(CAR_ID, bookcarsTypes.ContractLifecycle.Active)
  await makeRating(bActive, CAR_ID, 5, 'Incomplete rental review')
  const bCancelled = await makeBooking(
    CAR_ID,
    bookcarsTypes.ContractLifecycle.Completed,
    bookcarsTypes.BookingStatus.Cancelled,
  )
  await makeRating(bCancelled, CAR_ID, 5, 'Cancelled booking review')
  const bOtherCar = await makeBooking(EMPTY_CAR_ID, bookcarsTypes.ContractLifecycle.Completed)
  await makeRating(bOtherCar, CAR_ID, 5, 'Mismatched car review')

  // Pagination car: 12 completed reviews, newest first by createdAt.
  for (let i = 0; i < 12; i += 1) {
    const bookingId = await makeBooking(PAGE_CAR_ID, bookcarsTypes.ContractLifecycle.Completed)
    await makeRating(
      bookingId,
      PAGE_CAR_ID,
      5,
      `Review number ${i}`,
      new Date(Date.UTC(2026, 0, i + 1, 10, 0, 0)),
    )
  }
})

afterAll(async () => {
  await testHelper.close()
  await ReviewModerationAudit.deleteMany({ supplier: SUPPLIER_ID })
  await Rating.deleteMany({ car: { $in: carIds } })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await User.deleteMany({ _id: DRIVER_ID })
  await testHelper.deleteSupplier(SUPPLIER_ID)
  await testHelper.deleteSupplier(OTHER_SUPPLIER_ID)
  await testHelper.deleteLocation(LOCATION_ID)
  await databaseHelper.close()
})

describe('publicReviews helpers', () => {
  it('whitelist mapping keeps first name and month/year only', () => {
    const review = toPublicReview({
      stars: 5,
      comment: 'Great',
      createdAt: new Date('2026-12-20T10:00:00Z'),
      driverFullName: 'Yasmine Benali',
    }, 'Dacia Logan')
    expect(Object.keys(review).sort()).toEqual(
      ['carModel', 'monthYear', 'reviewerFirstName', 'stars', 'text'],
    )
    expect(review.reviewerFirstName).toBe('Yasmine')
    expect(review.monthYear).toBe('2026-12')
  })

  it('publish predicate refuses hidden, incomplete and unlinked rows', () => {
    const completed = {
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      status: bookcarsTypes.BookingStatus.PaidInFull,
      car: 'car-1',
    }
    expect(isPublishableReview({ stars: 5, booking: completed }, 'car-1')).toBe(true)
    expect(isPublishableReview({ stars: 5, hiddenAt: new Date(), booking: completed }, 'car-1')).toBe(false)
    expect(isPublishableReview({ stars: 5, booking: null }, 'car-1')).toBe(false)
    expect(isPublishableReview({
      stars: 5,
      booking: { ...completed, lifecycle: bookcarsTypes.ContractLifecycle.Active },
    }, 'car-1')).toBe(false)
    expect(visibleAggregate([{ stars: 5 }, { stars: 4 }, { stars: 1 }]))
      .toEqual({ average: 3.33, count: 3 })
    expect(visibleAggregate([])).toEqual({ average: null, count: 0 })
  })
})

describe('GET /api/car/:id/reviews', () => {
  it('publishes only completed booking-linked reviews, newest first, PII-whitelisted', async () => {
    const res = await appRequest(app).get(`/api/car/${CAR_ID}/reviews`)
    expect(res.statusCode).toBe(200)
    expect(res.body.total).toBe(3)
    expect(res.body.reviews.map((r: { stars: number }) => r.stars)).toEqual([5, 4, 1])
    const [first] = res.body.reviews
    expect(Object.keys(first).sort()).toEqual(
      ['carModel', 'monthYear', 'reviewerFirstName', 'stars', 'text'],
    )
    expect(first).toEqual({
      stars: 5,
      text: 'Voiture propre, accueil parfait.',
      reviewerFirstName: 'Yasmine',
      monthYear: '2026-12',
      carModel: 'Dacia Logan',
    })
    expect(res.body.reviews[1].text).toBeNull()
    const payload = JSON.stringify(res.body)
    expect(payload).not.toContain('Benali')
    expect(payload).not.toContain('GA-REV')
    expect(payload).not.toContain('@')
    expect(payload).not.toContain('+212')
    expect(payload).not.toContain('Incomplete rental')
    expect(payload).not.toContain('Cancelled booking')
    expect(payload).not.toContain('Mismatched car')
  })

  it('aggregate header equals stored rating/ratingCount when nothing is hidden', async () => {
    const res = await appRequest(app).get(`/api/car/${CAR_ID}/reviews`)
    const car = await Car.findById(CAR_ID).lean()
    expect(res.body.aggregate).toEqual({ average: car?.rating, count: car?.ratingCount })
  })

  it('empty state is honest: zero reviews, no invented content', async () => {
    const res = await appRequest(app).get(`/api/car/${EMPTY_CAR_ID}/reviews`)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({
      reviews: [],
      aggregate: { average: null, count: 0 },
      page: 1,
      pageSize: 10,
      total: 0,
      totalPages: 0,
    })
  })

  it('unknown car answers 404', async () => {
    const res = await appRequest(app).get(`/api/car/${testHelper.GetRandromObjectIdAsString()}/reviews`)
    expect(res.statusCode).toBe(404)
  })

  it('paginates 10 per page, stable newest-first', async () => {
    const page1 = await appRequest(app).get(`/api/car/${PAGE_CAR_ID}/reviews`).query({ page: 1 })
    const page2 = await appRequest(app).get(`/api/car/${PAGE_CAR_ID}/reviews`).query({ page: 2 })
    expect(page1.body.reviews).toHaveLength(10)
    expect(page1.body.reviews[0].text).toBe('Review number 11')
    expect(page1.body.total).toBe(12)
    expect(page1.body.totalPages).toBe(2)
    expect(page2.body.reviews).toHaveLength(2)
    expect(page2.body.reviews[1].text).toBe('Review number 0')
  })

  it('one review per booking is still enforced by the unique index', async () => {
    const existing = await Rating.findById(REVIEW_5_ID).lean()
    await expect(new Rating({
      booking: existing?.booking,
      car: CAR_ID,
      driver: DRIVER_ID,
      stars: 3,
    }).save()).rejects.toMatchObject({ code: 11000 })
  })
})

describe('agency moderation', () => {
  const supplierHeaders = async () => ({
    [env.X_ACCESS_TOKEN]: await testHelper.generateToken(SUPPLIER_ID),
  })

  it('admin list shows every review including unpublished ones', async () => {
    const res = await appRequest(app)
      .get('/api/agency-reviews')
      .set(await supplierHeaders())
      .query({ page: 1, size: 50 })
    expect(res.statusCode).toBe(200)
    const rows = res.body.resultData.filter((r: { car: string }) => r.car === CAR_ID)
    expect(rows).toHaveLength(6)
    expect(rows.filter((r: { published: boolean }) => r.published)).toHaveLength(3)
    expect(rows.find((r: { _id: string }) => r._id === REVIEW_1_ID)?.hidden).toBe(false)
  })

  it('hide without a reason is refused', async () => {
    const res = await appRequest(app)
      .post(`/api/agency-reviews/${REVIEW_1_ID}/hide`)
      .set(await supplierHeaders())
      .send({})
    expect(res.statusCode).toBe(400)
  })

  it('another agency cannot hide the review (404, no oracle)', async () => {
    const res = await appRequest(app)
      .post(`/api/agency-reviews/${REVIEW_1_ID}/hide`)
      .set(env.X_ACCESS_TOKEN, await testHelper.generateToken(OTHER_SUPPLIER_ID))
      .send({ reason: 'Not mine' })
    expect(res.statusCode).toBe(404)
  })

  it('hide removes it publicly, keeps it in admin with reason, audit-logged, text immutable', async () => {
    const res = await appRequest(app)
      .post(`/api/agency-reviews/${REVIEW_1_ID}/hide`)
      .set(await supplierHeaders())
      .send({ reason: 'Contains a phone number' })
    expect(res.statusCode).toBe(200)
    expect(res.body.hidden).toBe(true)
    expect(res.body.hiddenReason).toBe('Contains a phone number')
    expect(res.body.text).toBe('Attente longue au comptoir.')

    const publicRes = await appRequest(app).get(`/api/car/${CAR_ID}/reviews`)
    expect(publicRes.body.total).toBe(2)
    expect(publicRes.body.aggregate).toEqual({ average: 4.5, count: 2 })
    expect(JSON.stringify(publicRes.body)).not.toContain('Attente longue')

    // Stored aggregate still counts every booking-linked rating.
    const car = await Car.findById(CAR_ID).lean()
    expect(car?.ratingCount).toBe(3)

    const audit = await ReviewModerationAudit.findOne({ rating: REVIEW_1_ID, action: 'hide' }).lean()
    expect(audit?.reason).toBe('Contains a phone number')
    expect(String(audit?.actor)).toBe(SUPPLIER_ID)
    expect(audit?.createdAt).toBeTruthy()

    const again = await appRequest(app)
      .post(`/api/agency-reviews/${REVIEW_1_ID}/hide`)
      .set(await supplierHeaders())
      .send({ reason: 'Again' })
    expect(again.statusCode).toBe(409)
  })

  it('unhide restores public visibility and the aggregate', async () => {
    const res = await appRequest(app)
      .post(`/api/agency-reviews/${REVIEW_1_ID}/unhide`)
      .set(await supplierHeaders())
      .send({})
    expect(res.statusCode).toBe(200)
    expect(res.body.hidden).toBe(false)
    expect(res.body.hiddenReason).toBeNull()

    const publicRes = await appRequest(app).get(`/api/car/${CAR_ID}/reviews`)
    expect(publicRes.body.total).toBe(3)
    expect(publicRes.body.aggregate).toEqual({ average: 3.33, count: 3 })
    const audit = await ReviewModerationAudit.findOne({ rating: REVIEW_1_ID, action: 'unhide' }).lean()
    expect(audit).toBeTruthy()
  })

  it('erasure strip removes attribution and text, keeps stars', async () => {
    const stripped = await stripReviewAttribution(DRIVER_ID)
    expect(stripped).toBeGreaterThan(0)
    const res = await appRequest(app).get(`/api/car/${CAR_ID}/reviews`)
    expect(res.body.total).toBe(3)
    expect(res.body.aggregate).toEqual({ average: 3.33, count: 3 })
    for (const review of res.body.reviews) {
      expect(review.text).toBeNull()
      expect(review.reviewerFirstName).toBeNull()
    }
    const rating = await Rating.findById(REVIEW_5_ID).lean()
    expect(rating?.comment).toBeUndefined()
    expect(rating?.stars).toBe(5)
    // Idempotent: a second strip is a no-op.
    expect(await stripReviewAttribution(DRIVER_ID)).toBe(0)
  })
})
