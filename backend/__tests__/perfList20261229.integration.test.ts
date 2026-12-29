import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'

// R14 perf/list (29 Dec 2026, R12 gap-hunt #10): the dashboard row
// queues fetched page 1 x 1,000 only, so an agency past 1,000
// bookings silently lost queue rows; and getBookings joined five
// collections for EVERY booking before $match. This suite seeds
// prod-shaped volume (1,250 live bookings for agency A + 400 for
// agency B + trashed/temporary noise) and pins:
//  (a) page 1 + page 2 at size 1,000 union to exactly A's 1,250
//      rows, totalRecords exact, no duplicates, no B leakage;
//  (b) the pre-match did not change semantics: keyword by driver
//      name (joined field), keyword by ObjectId, dateBetween day,
//      trashed + Void-expire exclusion all still exact;
//  (c) a 1,000-row page at this volume answers fast (loose bound,
//      logged) - the perf proof, not a benchmark gate.

const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let app: any
let adminToken: string
let supplierA: any
let supplierB: any
let driverNamed: any
let driverOther: any
let carA: any
let location: any

const day = 86400000
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const valueIds: mongoose.Types.ObjectId[] = []
const bookingIds: mongoose.Types.ObjectId[] = []

const LIVE_A = 1250
const LIVE_B = 400
const NAMED_DRIVER_ROWS = 37
// dateBetween target: a fixed past day; exactly these A rows overlap it.
const TARGET_DAY = new Date(Date.now() - 200 * day)
const TARGET_DAY_ROWS = 11

const snapshot = {
  version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
  rentalTotal: 900, depositAmount: 2000, amountDueNow: 900,
  amountDueNowInPaymentCurrency: 900, quotedAt: new Date(),
}

const postBookings = (page: number, size: number, body: Record<string, unknown>) => appRequest(app)
  .post(`/api/bookings/${page}/${size}/en`)
  .set(env.X_ACCESS_TOKEN, adminToken)
  .send(body)

const allStatuses = Object.values(bookcarsTypes.BookingStatus)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r14perf-admin', email: `r14perf-admin-${rand()}@test.bookcars.ma`,
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
  } as any)
  userIds.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })

  const mkSupplier = async (label: string) => {
    const supplier = await User.create({
      email: `r14perf-${label}-${rand()}@test.bookcars.ma`, fullName: `R14 ${label}`,
      language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
      blacklisted: false, payLater: true,
    } as any)
    userIds.push(supplier._id)
    return supplier
  }
  supplierA = await mkSupplier('supplier-a')
  supplierB = await mkSupplier('supplier-b')

  const mkDriver = async (fullName: string) => {
    const driver = await User.create({
      email: `r14perf-driver-${rand()}@test.bookcars.ma`, fullName,
      phone: '0612345678', language: 'en', type: bookcarsTypes.UserType.User,
      active: true, verified: true, blacklisted: false,
    } as any)
    userIds.push(driver._id)
    return driver
  }
  driverNamed = await mkDriver(`R14 Nameddriver ${rand()}`)
  driverOther = await mkDriver('R14 Other Driver')

  const valueFr = await LocationValue.create({ language: 'fr', value: `R14 Tanger ${rand()}` })
  valueIds.push(valueFr._id)
  location = await Location.create({
    country: oid(), values: [valueFr._id], supplier: supplierA._id,
  } as any)
  locationIds.push(location._id)

  carA = await Car.create({
    name: 'R14 Car A', licensePlate: '11111-A-6', supplier: supplierA._id,
    minimumAge: 21, locations: [location._id], dailyPrice: 300, deposit: 2000,
    available: true, type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Manual, aircon: true, seats: 5, doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
    amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
    additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [],
    rating: 5, blockOnPay: true,
  } as any)
  carIds.push(carA._id)
  const carB = await Car.create({
    name: 'R14 Car B', licensePlate: '22222-B-6', supplier: supplierB._id,
    minimumAge: 21, locations: [location._id], dailyPrice: 300, deposit: 2000,
    available: true, type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Manual, aircon: true, seats: 5, doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
    amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
    additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [],
    rating: 5, blockOnPay: true,
  } as any)
  carIds.push(carB._id)

  const statuses = [
    bookcarsTypes.BookingStatus.Paid,
    bookcarsTypes.BookingStatus.Reserved,
    bookcarsTypes.BookingStatus.Pending,
    bookcarsTypes.BookingStatus.PaidInFull,
  ]
  const now = Date.now()
  const rowsA = Array.from({ length: LIVE_A }, (_, i) => {
    // First TARGET_DAY_ROWS rows overlap the target day; the rest sit
    // in a recent window that never touches it.
    const onTargetDay = i < TARGET_DAY_ROWS
    const from = onTargetDay
      ? new Date(TARGET_DAY.getTime() - day)
      : new Date(now - (i % 60) * day)
    return {
      supplier: supplierA._id, car: carA._id,
      driver: i < NAMED_DRIVER_ROWS ? driverNamed._id : driverOther._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from, to: new Date(from.getTime() + 3 * day),
      status: statuses[i % statuses.length],
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      price: 900, financialSnapshot: snapshot,
      reference: `R14A-${i}`,
      createdAt: new Date(now - i * 60000),
      updatedAt: new Date(now - i * 60000),
    }
  })
  const rowsB = Array.from({ length: LIVE_B }, (_, i) => ({
    supplier: supplierB._id, car: carB._id, driver: driverOther._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(now - (i % 60) * day),
    to: new Date(now - (i % 60) * day + 3 * day),
    status: statuses[i % statuses.length],
    lifecycle: bookcarsTypes.ContractLifecycle.Active,
    price: 900, financialSnapshot: snapshot,
    reference: `R14B-${i}`,
    createdAt: new Date(now - i * 60000),
    updatedAt: new Date(now - i * 60000),
  }))
  // Noise that must never enter the live list/total: trashed rows and
  // Void checkout placeholders carrying expireAt.
  const noise = [
    ...Array.from({ length: 25 }, (_, i) => ({
      supplier: supplierA._id, car: carA._id, driver: driverOther._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: new Date(now), to: new Date(now + 3 * day),
      status: bookcarsTypes.BookingStatus.Paid, price: 900,
      financialSnapshot: snapshot, reference: `R14T-${i}`,
      deletedAt: new Date(now),
    })),
    ...Array.from({ length: 25 }, (_, i) => ({
      supplier: supplierA._id, car: carA._id, driver: driverOther._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: new Date(now), to: new Date(now + 3 * day),
      status: bookcarsTypes.BookingStatus.Void, price: 900,
      financialSnapshot: snapshot, reference: `R14V-${i}`,
      expireAt: new Date(now + day),
    })),
  ]
  for (const batch of [rowsA, rowsB, noise]) {
    // eslint-disable-next-line no-await-in-loop
    const inserted = await Booking.insertMany(batch as any[])
    bookingIds.push(...inserted.map((row: any) => row._id))
  }
}, 120000)

afterAll(async () => {
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: valueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('R14 perf/list - bookings pagination at prod volume', () => {
  test('pages of 1,000 union to exactly agency A rows, total exact, no B leakage', async () => {
    const started = Date.now()
    const page1 = await postBookings(1, 1000, {
      suppliers: [supplierA._id.toString()], statuses: allStatuses,
    })
    const page1Ms = Date.now() - started
    expect(page1.status).toBe(200)
    const rows1 = page1.body[0].resultData
    const total1 = page1.body[0].pageInfo[0].totalRecords
    // eslint-disable-next-line no-console
    console.log(`[r14-perf] page1 1000 rows: ${page1Ms}ms, payload ${JSON.stringify(page1.body).length} bytes, total ${total1}`)
    expect(rows1).toHaveLength(1000)
    expect(total1).toBe(LIVE_A)
    expect(page1Ms).toBeLessThan(10000)

    const page2 = await postBookings(2, 1000, {
      suppliers: [supplierA._id.toString()], statuses: allStatuses,
    })
    expect(page2.status).toBe(200)
    const rows2 = page2.body[0].resultData
    expect(rows2).toHaveLength(LIVE_A - 1000)
    expect(page2.body[0].pageInfo[0].totalRecords).toBe(LIVE_A)

    const ids = [...rows1, ...rows2].map((row: any) => String(row._id))
    expect(new Set(ids).size).toBe(LIVE_A)
    for (const row of [...rows1, ...rows2]) {
      expect(String(row.supplier._id)).toBe(supplierA._id.toString())
      expect(row.deletedAt ?? null).toBeNull()
    }
    // Newest first across the page boundary (createdAt desc, _id asc).
    const lastOfPage1 = new Date(rows1[rows1.length - 1].createdAt).getTime()
    const firstOfPage2 = new Date(rows2[0].createdAt).getTime()
    expect(lastOfPage1).toBeGreaterThanOrEqual(firstOfPage2)
  }, 60000)

  test('keyword by driver name (joined field) still exact after pre-match', async () => {
    const res = await postBookings(1, 1000, {
      suppliers: [supplierA._id.toString()],
      statuses: allStatuses,
      filter: { keyword: driverNamed.fullName },
    })
    expect(res.status).toBe(200)
    expect(res.body[0].pageInfo[0].totalRecords).toBe(NAMED_DRIVER_ROWS)
    expect(res.body[0].resultData).toHaveLength(NAMED_DRIVER_ROWS)
  }, 60000)

  test('keyword by ObjectId returns exactly that booking', async () => {
    const target = await Booking.findOne({ reference: 'R14A-42' }).lean() as any
    const res = await postBookings(1, 1000, {
      suppliers: [supplierA._id.toString()],
      statuses: allStatuses,
      filter: { keyword: target._id.toString() },
    })
    expect(res.status).toBe(200)
    expect(res.body[0].pageInfo[0].totalRecords).toBe(1)
    expect(String(res.body[0].resultData[0]._id)).toBe(target._id.toString())
  }, 60000)

  test('dateBetween day overlap still exact after pre-match', async () => {
    const res = await postBookings(1, 1000, {
      suppliers: [supplierA._id.toString()],
      statuses: allStatuses,
      filter: { dateBetween: TARGET_DAY.toISOString() },
    })
    expect(res.status).toBe(200)
    expect(res.body[0].pageInfo[0].totalRecords).toBe(TARGET_DAY_ROWS)
  }, 60000)

  test('status subset narrows total exactly (pre-match status clause)', async () => {
    const res = await postBookings(1, 1000, {
      suppliers: [supplierA._id.toString()],
      statuses: [bookcarsTypes.BookingStatus.Pending],
    })
    expect(res.status).toBe(200)
    // i % 4 === 2 for i in [0, 1250) -> 312 rows.
    expect(res.body[0].pageInfo[0].totalRecords).toBe(312)
    for (const row of res.body[0].resultData) {
      expect(row.status).toBe(bookcarsTypes.BookingStatus.Pending)
    }
  }, 60000)
})
