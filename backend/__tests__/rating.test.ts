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
import User from '../src/models/User'

//
// PS-03 (D4) — post-reservation rating: one rating per booking, guest
// identity by session token or reference + email, rateable only after
// the return date has passed and only when the booking was not
// cancelled/voided; the car's rating/ratingCount aggregate is recomputed
// from real ratings only.
//
let SUPPLIER_ID: string
let DRIVER_ID: string
let DRIVER_EMAIL: string
let LOCATION_ID: string
let CAR_ID: string
let PAST_BOOKING_ID: string
let PAST2_BOOKING_ID: string
let FUTURE_BOOKING_ID: string
let CANCELLED_BOOKING_ID: string

const DAY = 24 * 60 * 60 * 1000

// R11-N02 — the "completed booking" fixtures carry lifecycle
// Completed: submitRating gates on the contract lifecycle now,
// not just on the return date.
const makeBooking = (from: Date, to: Date, status: bookcarsTypes.BookingStatus, reference: string, sessionId: string, lifecycle?: bookcarsTypes.ContractLifecycle) =>
  new Booking({
    supplier: SUPPLIER_ID,
    car: CAR_ID,
    driver: DRIVER_ID,
    pickupLocation: LOCATION_ID,
    dropOffLocation: LOCATION_ID,
    from,
    to,
    status,
    lifecycle,
    price: 100,
    reference,
    sessionId,
  })

beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)

  await testHelper.initialize()

  const supplierName = testHelper.getSupplierName()
  SUPPLIER_ID = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)

  const driver = new User({
    fullName: 'rating-driver',
    email: testHelper.GetRandomEmail(),
    language: testHelper.LANGUAGE,
    type: bookcarsTypes.UserType.User,
  })
  await driver.save()
  DRIVER_ID = driver._id.toString()
  DRIVER_EMAIL = driver.email as string

  LOCATION_ID = await testHelper.createLocation('Rating Location EN', 'Rating Location FR')

  const car = new Car({
    loggedUser: testHelper.GetRandromObjectIdAsString(),
    name: 'Rating Test Car',
    supplier: SUPPLIER_ID,
    minimumAge: 21,
    locations: [LOCATION_ID],
    dailyPrice: 50,
    discountedDailyPrice: null,
    hourlyPrice: null,
    discountedHourlyPrice: null,
    biWeeklyPrice: null,
    discountedBiWeeklyPrice: null,
    weeklyPrice: null,
    discountedWeeklyPrice: null,
    monthlyPrice: null,
    discountedMonthlyPrice: null,
    deposit: 500,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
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
  CAR_ID = car._id.toString()

  const now = Date.now()
  const past = makeBooking(new Date(now - 10 * DAY), new Date(now - 5 * DAY), bookcarsTypes.BookingStatus.Paid, 'GA-RATE-0001', 'sess-rate-0001', bookcarsTypes.ContractLifecycle.Completed)
  await past.save()
  PAST_BOOKING_ID = past._id.toString()

  const past2 = makeBooking(new Date(now - 10 * DAY), new Date(now - 5 * DAY), bookcarsTypes.BookingStatus.Paid, 'GA-RATE-0002', 'sess-rate-0002', bookcarsTypes.ContractLifecycle.Completed)
  await past2.save()
  PAST2_BOOKING_ID = past2._id.toString()

  const future = makeBooking(new Date(now + 5 * DAY), new Date(now + 10 * DAY), bookcarsTypes.BookingStatus.Paid, 'GA-RATE-0003', 'sess-rate-0003')
  await future.save()
  FUTURE_BOOKING_ID = future._id.toString()

  const cancelled = makeBooking(new Date(now - 10 * DAY), new Date(now - 5 * DAY), bookcarsTypes.BookingStatus.Cancelled, 'GA-RATE-0004', 'sess-rate-0004')
  await cancelled.save()
  CANCELLED_BOOKING_ID = cancelled._id.toString()
})

afterAll(async () => {
  await testHelper.close()
  await testHelper.deleteSupplier(SUPPLIER_ID)
  await testHelper.deleteLocation(LOCATION_ID)
  await Car.deleteMany({ _id: CAR_ID })
  await Booking.deleteMany({ _id: { $in: [PAST_BOOKING_ID, PAST2_BOOKING_ID, FUTURE_BOOKING_ID, CANCELLED_BOOKING_ID] } })
  await Rating.deleteMany({ car: CAR_ID })
  await User.deleteMany({ _id: DRIVER_ID })
  await databaseHelper.close()
})

describe('POST /api/bookings/:id/rate', () => {
  it('should rate a completed booking by session token and recompute the car aggregate', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${PAST_BOOKING_ID}/rate`)
      .send({ stars: 5, comment: 'Great car', sessionId: 'sess-rate-0001' })
    expect(res.statusCode).toBe(201)
    expect(res.body.stars).toBe(5)
    expect(res.body.rating).toBe(5)
    expect(res.body.ratingCount).toBe(1)

    const car = await Car.findById(CAR_ID).lean()
    expect(car?.rating).toBe(5)
    expect(car?.ratingCount).toBe(1)
  })

  it('should reject a second rating for the same booking', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${PAST_BOOKING_ID}/rate`)
      .send({ stars: 4, sessionId: 'sess-rate-0001' })
    expect(res.statusCode).toBe(409)
  })

  it('should rate a completed booking by reference + email and average the aggregate', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${PAST2_BOOKING_ID}/rate`)
      .send({ stars: 3, reference: 'GA-RATE-0002', email: DRIVER_EMAIL })
    expect(res.statusCode).toBe(201)
    expect(res.body.rating).toBe(4)
    expect(res.body.ratingCount).toBe(2)

    const car = await Car.findById(CAR_ID).lean()
    expect(car?.rating).toBe(4)
    expect(car?.ratingCount).toBe(2)
  })

  it('should not reveal a booking for a wrong session token', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${PAST2_BOOKING_ID}/rate`)
      .send({ stars: 5, sessionId: 'wrong-session' })
    expect(res.statusCode).toBe(404)
  })

  it('should not reveal a booking for a wrong email', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${PAST2_BOOKING_ID}/rate`)
      .send({ stars: 5, reference: 'GA-RATE-0002', email: 'not-the-driver@test.bookcars.ma' })
    expect(res.statusCode).toBe(404)
  })

  it('should reject a rating for a booking that has not ended yet', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${FUTURE_BOOKING_ID}/rate`)
      .send({ stars: 5, sessionId: 'sess-rate-0003' })
    expect(res.statusCode).toBe(409)
  })

  it('should reject a rating for a cancelled booking', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${CANCELLED_BOOKING_ID}/rate`)
      .send({ stars: 5, sessionId: 'sess-rate-0004' })
    expect(res.statusCode).toBe(409)
  })

  it('should reject out-of-range stars', async () => {
    const res = await appRequest(app)
      .post(`/api/bookings/${FUTURE_BOOKING_ID}/rate`)
      .send({ stars: 6, sessionId: 'sess-rate-0003' })
    expect(res.statusCode).toBe(400)
  })
})

describe('GET /api/bookings/:id/rating', () => {
  it('should return the rating left for a booking', async () => {
    const res = await appRequest(app)
      .get(`/api/bookings/${PAST_BOOKING_ID}/rating`)
      .query({ sessionId: 'sess-rate-0001' })
    expect(res.statusCode).toBe(200)
    expect(res.body.stars).toBe(5)
    expect(res.body.comment).toBe('Great car')
  })

  it('should return 404 when the booking has no rating yet', async () => {
    const res = await appRequest(app)
      .get(`/api/bookings/${FUTURE_BOOKING_ID}/rating`)
      .query({ sessionId: 'sess-rate-0003' })
    expect(res.statusCode).toBe(404)
  })

  it('should not reveal a rating without the right identity', async () => {
    const res = await appRequest(app)
      .get(`/api/bookings/${PAST_BOOKING_ID}/rating`)
      .query({ sessionId: 'wrong-session' })
    expect(res.statusCode).toBe(404)
  })
})
