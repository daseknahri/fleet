import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as testHelper from './testHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Invoice from '../src/models/Invoice'
import Notification from '../src/models/Notification'
import NotificationDelivery from '../src/models/NotificationDelivery'
import RentalPayment from '../src/models/RentalPayment'
import ContractInspection from '../src/models/ContractInspection'

// GA round-9 Wave 5 (R9-60 + R9-61): double-booking prevention.
//   R9-60 the admin create funnel used to skip the availability check
//         entirely for drafts (Pending, no expireAt, Draft lifecycle),
//         so two overlapping reservations could be created for the
//         same car and both showed live in the table. Every create now
//         runs the check (blocking on live Pending drafts too) under
//         one per-car lock, so a conflicting create 409s and two
//         overlapping creates fired at once leave exactly one winner.
//   R9-61 the reserved-periods endpoint serves the car's upcoming
//         taken ranges to the pickers (same conflict set as the
//         create-time check).
// All fixtures are synthetic and removed by exact ID in afterAll.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const oid = () => new mongoose.Types.ObjectId()
const day = 86400000
const at = (days: number) => new Date(Date.now() + days * day)

const ids = {
  users: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
}

let supplierA: any
let driverA: any
let locationA: any
let carA: any
let carB: any
let adminToken = ''
let supplierToken = ''

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `r9w5-${label}-${suffix}@test.bookcars.ma`,
    fullName: `R9W5 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  }).save()
  ids.users.push(row._id)
  return row
}

const makeLocation = async (label: string) => {
  const value = await new LocationValue({ language: 'en', value: `R9W5 ${label} ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: oid(), values: [value._id] }).save()
  ids.locations.push(location._id)
  return location
}

const makeCar = async (label: string, locationId: mongoose.Types.ObjectId) => {
  const car = await new Car({
    name: `R9W5 Car ${label}`, supplier: supplierA._id, minimumAge: 21,
    locations: [locationId], dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any).save()
  ids.cars.push(car._id)
  return car
}

const createBookingCall = (from: Date, to: Date, token: string, extra?: Record<string, unknown>) => {
  const booking: Record<string, unknown> = {
    supplier: supplierA._id.toString(),
    car: carA._id.toString(),
    driver: driverA._id.toString(),
    pickupLocation: locationA._id.toString(),
    dropOffLocation: locationA._id.toString(),
    from,
    to,
    status: bookcarsTypes.BookingStatus.Pending,
    cancellation: false,
    amendments: false,
    theftProtection: false,
    collisionDamageWaiver: false,
    fullInsurance: false,
    price: 200,
    additionalDriver: false,
    ...(extra || {}),
  }
  return appRequest(app)
    .post('/api/create-booking')
    .set(env.X_ACCESS_TOKEN, token)
    .send({ booking })
}

const checkoutCall = (from: Date, to: Date) => appRequest(app)
  .post('/api/checkout')
  .send({
    // R15 driver proof: send the driver object, as guest checkout does.
    driver: {
      email: driverA.email, fullName: driverA.fullName,
      phone: '+212600000000', birthDate: '1990-01-01', language: 'en',
    },
    booking: {
      supplier: supplierA._id.toString(),
      car: carA._id.toString(),
      driver: driverA._id.toString(),
      pickupLocation: locationA._id.toString(),
      dropOffLocation: locationA._id.toString(),
      from,
      to,
      status: bookcarsTypes.BookingStatus.Pending,
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      price: 200,
      additionalDriver: false,
    },
    paymentMode: bookcarsTypes.CheckoutPaymentMode.PayLater,
    currency: 'MAD',
    paymentGateway: bookcarsTypes.PaymentGateway.Stripe,
  })

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  // R9-60 fix: signinAsAdmin() signs in with testHelper's random
  // ADMIN_EMAIL - the user must exist first (initialize() creates it).
  await testHelper.initialize()
  supplierA = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  driverA = await makeUser('driver', bookcarsTypes.UserType.User)
  locationA = await makeLocation('loc')
  carA = await makeCar('a', locationA._id)
  carB = await makeCar('b', locationA._id)
  adminToken = await testHelper.signinAsAdmin()
  supplierToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })
})

afterAll(async () => {
  const bookingIdStrings = ids.bookings.map((id) => id.toString())
  await NotificationDelivery.deleteMany({ subjectId: { $in: bookingIdStrings } })
  await Notification.deleteMany({ booking: { $in: ids.bookings } })
  await Invoice.deleteMany({ booking: { $in: ids.bookings } })
  await RentalPayment.deleteMany({ booking: { $in: ids.bookings } })
  await ContractInspection.deleteMany({ booking: { $in: ids.bookings } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await testHelper.close()
  await User.deleteMany({ _id: { $in: ids.users } })
})

describe('R9-60 - admin create double-booking prevention', () => {
  it('rejects an overlapping admin create with 409', async () => {
    const first = await createBookingCall(at(10), at(12), adminToken)
    expect(first.statusCode).toBe(200)
    expect(first.body._id).toBeTruthy()
    ids.bookings.push(new mongoose.Types.ObjectId(first.body._id))

    const second = await createBookingCall(at(11), at(13), adminToken)
    expect(second.statusCode).toBe(409)
    expect(String(second.text)).toContain('no longer available')

    expect(await Booking.countDocuments({ car: carA._id })).toBe(1)

    // R10-A01 - a refused create burns no reference: the next create
    // for this supplier takes the immediately following number (the
    // sequence is per supplier per day, and only this file uses it).
    const third = await createBookingCall(at(14), at(16), adminToken)
    expect(third.statusCode).toBe(200)
    const firstRef = Number(String(first.body.reference).slice(-4))
    const thirdRef = Number(String(third.body.reference).slice(-4))
    expect(thirdRef).toBe(firstRef + 1)
    ids.bookings.push(new mongoose.Types.ObjectId(third.body._id))
  })

  it('rejects an admin create overlapping a pay-later hold', async () => {
    const hold = await checkoutCall(at(20), at(22))
    expect(hold.statusCode).toBe(200)
    expect(hold.body.bookingId).toBeTruthy()
    ids.bookings.push(new mongoose.Types.ObjectId(hold.body.bookingId))

    const second = await createBookingCall(at(21), at(23), adminToken)
    expect(second.statusCode).toBe(409)
    expect(String(second.text)).toContain('no longer available')
  })

  it('rejects an overlapping customer checkout with 409', async () => {
    const first = await checkoutCall(at(30), at(32))
    expect(first.statusCode).toBe(200)
    expect(first.body.bookingId).toBeTruthy()
    ids.bookings.push(new mongoose.Types.ObjectId(first.body.bookingId))

    const second = await checkoutCall(at(31), at(33))
    expect(second.statusCode).toBe(409)
    expect(String(second.text)).toContain('no longer available')
  })

  it('allows back-to-back admin creates (end == start)', async () => {
    const first = await createBookingCall(at(40), at(42), adminToken)
    expect(first.statusCode).toBe(200)
    ids.bookings.push(new mongoose.Types.ObjectId(first.body._id))

    const second = await createBookingCall(at(42), at(44), adminToken)
    expect(second.statusCode).toBe(200)
    expect(second.body._id).toBeTruthy()
    ids.bookings.push(new mongoose.Types.ObjectId(second.body._id))
  })

  it('concurrent overlapping admin creates: exactly one wins', async () => {
    const results = await Promise.allSettled([
      createBookingCall(at(50), at(52), adminToken),
      createBookingCall(at(51), at(53), adminToken),
    ])
    const statuses = results.map((result) => (result.status === 'fulfilled' ? result.value.statusCode : 'rejected'))
    expect(statuses.filter((status) => status === 200)).toHaveLength(1)
    expect(statuses.filter((status) => status === 409)).toHaveLength(1)
    const winner = results.find((result) => result.status === 'fulfilled' && result.value.statusCode === 200) as PromiseFulfilledResult<any>
    expect(String(winner.value.text)).not.toContain('no longer available')
    ids.bookings.push(new mongoose.Types.ObjectId(winner.value.body._id))

    expect(await Booking.countDocuments({
      car: carA._id,
      from: { $lt: at(53) },
      to: { $gt: at(50) },
    })).toBe(1)
  })

  it('a gated overlap exception still lets an Owner double-book', async () => {
    const first = await createBookingCall(at(60), at(62), adminToken)
    expect(first.statusCode).toBe(200)
    ids.bookings.push(new mongoose.Types.ObjectId(first.body._id))

    const second = await createBookingCall(at(61), at(63), supplierToken, {
      overlapException: { reason: 'R9W5 test exception - owner override' },
    })
    expect(second.statusCode).toBe(200)
    expect(second.body.overlapException?.reason).toBe('R9W5 test exception - owner override')
    ids.bookings.push(new mongoose.Types.ObjectId(second.body._id))
  })
})

describe('R9-61 - reserved-periods endpoint', () => {
  it('lists the draft period, skips cancelled and other-car bookings', async () => {
    const created = await createBookingCall(at(70), at(72), adminToken)
    expect(created.statusCode).toBe(200)
    ids.bookings.push(new mongoose.Types.ObjectId(created.body._id))
    const reference = created.body.reference as string

    const cancelled = await new Booking({
      supplier: supplierA._id, car: carA._id, driver: driverA._id,
      pickupLocation: locationA._id, dropOffLocation: locationA._id,
      from: at(71), to: at(73),
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      price: 200,
    } as any).save()
    ids.bookings.push(cancelled._id)
    const otherCar = await new Booking({
      supplier: supplierA._id, car: carB._id, driver: driverA._id,
      pickupLocation: locationA._id, dropOffLocation: locationA._id,
      from: at(70), to: at(72),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      price: 200,
    } as any).save()
    ids.bookings.push(otherCar._id)

    const res = await appRequest(app)
      .get(`/api/car/${carA._id.toString()}/reserved-periods`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.periods)).toBe(true)
    // The earlier tests in this file leave their own live bookings on
    // the same car, so the list is NOT exactly one row: assert by
    // identity, not by total.
    const periods = res.body.periods as { from: string, to: string, status: string, reference?: string }[]
    const mine = periods.find((p) => p.reference === reference)
    expect(mine).toBeDefined()
    expect(new Date(mine!.from).getTime()).toBe(new Date(created.body.from).getTime())
    expect(new Date(mine!.to).getTime()).toBe(new Date(created.body.to).getTime())
    // The cancelled booking on the same car is skipped (no period
    // starts at its window).
    expect(periods.filter((p) => new Date(p.from).getTime() === new Date(cancelled.from).getTime())).toHaveLength(0)
    // The other car's booking shares the same window: exactly one
    // period starts there (this car's draft), so it is not leaked in.
    expect(periods.filter((p) => new Date(p.from).getTime() === new Date(created.body.from).getTime())).toHaveLength(1)

    const unknown = await appRequest(app)
      .get(`/api/car/${oid().toString()}/reserved-periods`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(unknown.statusCode).toBe(404)
    const invalid = await appRequest(app)
      .get('/api/car/not-an-id/reserved-periods')
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(invalid.statusCode).toBe(400)
  })
})

describe('R10-A02 - conflicted draft must not go Active', () => {
  // Minimal JPEG (magic bytes only): contentMatchesExtension sniffs
  // FF D8 FF as jpeg, which is all the file upload checks.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9])
  // The agency owner posts the payment / photo / handover (staff flow);
  // the admin token is only used for the admin create above.
  const postPayment = (bookingId: string, amount: number, purpose: bookcarsTypes.RentalPaymentPurpose) => appRequest(app)
    .post('/api/rental-payments')
    .set(env.X_ACCESS_TOKEN, supplierToken)
    .send({
      booking: bookingId,
      date: new Date(),
      amount,
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      idempotencyKey: `r9w5-a02-${purpose}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      reference: 'R9W5-A02',
      note: 'R9W5 A02 test payment',
    })
  const uploadPhoto = async (bookingId: string) => {
    const res = await appRequest(app)
      .post(`/api/contract-operations/${bookingId}/files`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .attach('file', jpeg, 'handover.jpg')
    expect(res.statusCode).toBe(201)
    return res.body.filename as string
  }
  const handoverCall = (bookingId: string, photoFile: string) => appRequest(app)
    .post(`/api/contract-operations/${bookingId}/handover`)
    .set(env.X_ACCESS_TOKEN, supplierToken)
    .send({ occurredAt: new Date(), odometer: 12345, fuelLevel: 80, photoFiles: [photoFile] })
  // R10 overlap round - a staff create is born Confirmed and reserves
  // the car (Track B, 25 Dec), so no API funnel can create the blocker
  // on top of it anymore: the checkout below 409s, which is the guard
  // working. The conflicted-draft state A02 guards against now only
  // arises from legacy/import/exception rows, so the blocker is
  // inserted directly (the o02 makeReservingBooking shape).
  const makeBlocker = async (from: Date, to: Date) => {
    const blocker = await new Booking({
      supplier: supplierA._id, car: carA._id, driver: driverA._id,
      pickupLocation: locationA._id, dropOffLocation: locationA._id,
      from, to,
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      price: 200,
    } as any).save()
    ids.bookings.push(blocker._id)
    return blocker
  }

  it('overlapping staff booking + full payment: payment posts, refresh reports conflict', async () => {
    const draftA = await createBookingCall(at(80), at(82), adminToken)
    expect(draftA.statusCode).toBe(200)
    const aId = draftA.body._id as string
    ids.bookings.push(new mongoose.Types.ObjectId(aId))

    // A pay-later checkout overlapping the staff booking is refused:
    // the staff booking reserves the car from creation.
    const holdB = await checkoutCall(at(81), at(83))
    expect(holdB.statusCode).toBe(409)
    expect(String(holdB.text)).toContain('no longer available')
    // The blocker itself: a legacy/imported reserving row.
    await makeBlocker(at(81), at(83))

    const rent = await postPayment(aId, 200, bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(rent.statusCode).toBe(409)
    expect(rent.body.statusRefresh?.conflict).toBe(true)
    expect(String(rent.body.statusRefresh?.conflictReason || '')).toContain('no longer available')
    expect(rent.body.reversalRequired).toBe(true)
    expect(rent.body._id).toBeTruthy()
    expect(await RentalPayment.countDocuments({ booking: new mongoose.Types.ObjectId(aId) })).toBe(1)
    // R10 overlap round - born Confirmed means a live booking, so the
    // NEW-06 fallback persists the money truth (Paid/Confirmed: the
    // rent really posted) while the conflict is reported above with
    // reversalRequired. It must never read Active - handover is the
    // physical guard, pinned in the next test. (The old Pending/Draft
    // expectation was the pre-Track-B draft shape.)
    const storedA = await Booking.findById(aId)
    expect(storedA?.status).toBe(bookcarsTypes.BookingStatus.Paid)
    expect(storedA?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)

    // The deposit leg posts too, and now answers 201: the status flip
    // already happened (with its 409), so this refresh has no flip
    // left to refuse. The money is held against a conflicted contract
    // until staff reverse it - the rent leg's reversalRequired is the
    // signal; handover below is what keeps the car on the lot.
    const deposit = await postPayment(aId, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit)
    expect(deposit.statusCode).toBe(201)
    expect(deposit.body.statusRefresh?.conflict).toBe(false)
    expect(await RentalPayment.countDocuments({ booking: new mongoose.Types.ObjectId(aId) })).toBe(2)
  })

  it('handover on the conflicted booking refuses 409, never goes Active', async () => {
    const draftA = await createBookingCall(at(100), at(102), adminToken)
    expect(draftA.statusCode).toBe(200)
    const aId = draftA.body._id as string
    ids.bookings.push(new mongoose.Types.ObjectId(aId))

    const holdB = await checkoutCall(at(101), at(103))
    expect(holdB.statusCode).toBe(409)
    expect(String(holdB.text)).toContain('no longer available')
    await makeBlocker(at(101), at(103))

    const rent = await postPayment(aId, 200, bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(rent.statusCode).toBe(409)
    // Deposit posts (201, see the test above); handover is the guard.
    const deposit = await postPayment(aId, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit)
    expect(deposit.statusCode).toBe(201)

    const photo = await uploadPhoto(aId)
    const handover = await handoverCall(aId, photo)
    expect(handover.statusCode).toBe(409)
    expect(String(handover.text)).toContain('no longer available')
    const storedA = await Booking.findById(aId)
    expect(storedA?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)
    expect(storedA?.status).toBe(bookcarsTypes.BookingStatus.Paid)
  })

  it('non-conflicting draft + full payment hands over 201 as today', async () => {
    // R15-B5: snapshot-less deposit due is the car deposit (250)
    // clamped to the 1,500 floor, so the deposit leg is 1,500.
    const draftC = await createBookingCall(at(120), at(122), adminToken)
    expect(draftC.statusCode).toBe(200)
    const cId = draftC.body._id as string
    ids.bookings.push(new mongoose.Types.ObjectId(cId))

    const rent = await postPayment(cId, 200, bookcarsTypes.RentalPaymentPurpose.Rent)
    expect(rent.statusCode).toBe(201)
    expect(rent.body.statusRefresh?.conflict).toBe(false)
    const flipped = await Booking.findById(cId)
    expect(flipped?.status).toBe(bookcarsTypes.BookingStatus.Paid)
    expect(flipped?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Confirmed)

    const deposit = await postPayment(cId, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit)
    expect(deposit.statusCode).toBe(201)

    const photo = await uploadPhoto(cId)
    const handover = await handoverCall(cId, photo)
    expect(handover.statusCode).toBe(201)
    const storedC = await Booking.findById(cId)
    expect(storedC?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Active)
  })
})
