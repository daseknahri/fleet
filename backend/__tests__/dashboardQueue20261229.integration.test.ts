import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import { postRentalPayment } from '../src/utils/ledger'
import { casablancaDayBounds, casablancaDayBoundsShifted } from '../src/utils/casablancaDate'

// R16 aggregate queue (29 Dec 2026, R14 perf residual): the
// dashboard queues derived from walking every booking page at
// ~2.9 KB/row (1,000-row page = 2,882,563 bytes in R14). This
// suite seeds prod-shaped volume (1,250 completed for agency A +
// 400 for agency B + trashed/void/cancelled noise) plus crafted
// queue rows at every definition edge, and pins:
//  (a) exact counts + top rows per queue (upcoming / active /
//      departures / returns buckets / awaiting / deadlines),
//      latest, tomorrow counts, deposits-held, on-rent ids;
//  (b) definition edges: expired hold and past-pickup draft never
//      await, a paid contract never queues as a deadline, an
//      old confirm-instant due stamp reads due-at-pickup
//      (effectivePaymentDueBy), returns past the +3d horizon are
//      out, completed/trashed/void/cancelled never queue;
//  (c) scoping: supplier token re-pinned to its agency even when
//      the body names another, no B leakage, bad suppliers 400;
//  (d) payload: the whole answer is a small fraction of one
//      1,000-row getBookings page at the same volume (logged).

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
let adminId: string
let supplierA: any
let supplierB: any
let supplierAToken: string
let carA: any
let carB: any
const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const valueIds: mongoose.Types.ObjectId[] = []
const bookingIds: mongoose.Types.ObjectId[] = []
const byRef = new Map<string, mongoose.Types.ObjectId>()

const day = 86400000
const hour = 3600000
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const now = new Date()
const [dayStart, dayEnd] = casablancaDayBounds(now)
const [tomorrowStart] = casablancaDayBoundsShifted(now, 1)

const snapshot = {
  version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
  rentalTotal: 900, depositAmount: 2000, amountDueNow: 900,
  amountDueNowInPaymentCurrency: 900, quotedAt: new Date(),
}

const postQueue = (token: string, suppliers: string[]) => appRequest(app)
  .post('/api/dashboard/queue')
  .set(env.X_ACCESS_TOKEN, token)
  .send({ suppliers })

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r16queue-admin', email: `r16queue-admin-${rand()}@test.bookcars.ma`,
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
  } as any)
  adminId = admin._id.toString()
  userIds.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: adminId })

  const mkSupplier = async (label: string) => {
    const supplier = await User.create({
      email: `r16queue-${label}-${rand()}@test.bookcars.ma`, fullName: `R16 ${label}`,
      language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Supplier,
      active: true, verified: true, blacklisted: false, payLater: true,
    } as any)
    userIds.push(supplier._id)
    return supplier
  }
  supplierA = await mkSupplier('supplier-a')
  supplierB = await mkSupplier('supplier-b')
  supplierAToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })

  const driver = await User.create({
    email: `r16queue-driver-${rand()}@test.bookcars.ma`, fullName: 'R16 Driver',
    phone: '0612345678', language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  } as any)
  userIds.push(driver._id)

  const valueFr = await LocationValue.create({ language: 'fr', value: `R16 Tanger ${rand()}` })
  valueIds.push(valueFr._id)
  const location = await Location.create({
    country: oid(), values: [valueFr._id], supplier: supplierA._id,
  } as any)
  locationIds.push(location._id)

  const mkCar = async (name: string, supplier: any) => {
    const car = await Car.create({
      name, licensePlate: '16161-A-6', supplier: supplier._id,
      minimumAge: 21, locations: [location._id], dailyPrice: 300, deposit: 2000,
      available: true, type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Manual, aircon: true, seats: 5, doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
      amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
      additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [],
      rating: 5, blockOnPay: true,
    } as any)
    carIds.push(car._id)
    return car
  }
  carA = await mkCar('R16 Car A', supplierA)
  carB = await mkCar('R16 Car B', supplierB)

  const base = (supplier: any, car: any) => ({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    price: 900, financialSnapshot: snapshot,
  })
  const t = now.getTime()
  // Bulk history: completed, past due stamps - must never queue,
  // and must not inflate the answer.
  const bulkA = Array.from({ length: 1250 }, (_, i) => ({
    ...base(supplierA, carA),
    from: new Date(t - (30 + (i % 300)) * day), to: new Date(t - (27 + (i % 300)) * day),
    status: bookcarsTypes.BookingStatus.PaidInFull,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed,
    paymentDueBy: new Date(t - 40 * day),
    reference: `R16DONE-${i}`,
    createdAt: new Date(t - (100 + i) * 60000), updatedAt: new Date(t - (100 + i) * 60000),
  }))
  const bulkB = Array.from({ length: 400 }, (_, i) => ({
    ...base(supplierB, carB),
    from: new Date(t - 10 * day), to: new Date(t - 7 * day),
    status: bookcarsTypes.BookingStatus.PaidInFull,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed,
    reference: `R16B-${i}`,
    createdAt: new Date(t - (100 + i) * 60000), updatedAt: new Date(t - (100 + i) * 60000),
  }))
  // B live noise: would queue everywhere if scoping leaked.
  const liveB = Array.from({ length: 5 }, (_, i) => ({
    ...base(supplierB, carB),
    from: new Date(dayEnd.getTime() + 2 * day + i * hour),
    to: new Date(dayEnd.getTime() + 5 * day + i * hour),
    status: bookcarsTypes.BookingStatus.Reserved,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    reference: `R16BUP-${i}`,
    createdAt: new Date(t - 50 * 60000), updatedAt: new Date(t - 50 * 60000),
  }))
  const noise = [
    ...Array.from({ length: 25 }, (_, i) => ({
      ...base(supplierA, carA), from: new Date(t + 2 * day), to: new Date(t + 5 * day),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      reference: `R16TRASH-${i}`, deletedAt: new Date(t),
      createdAt: new Date(t - 90 * 60000), updatedAt: new Date(t - 90 * 60000),
    })),
    ...Array.from({ length: 25 }, (_, i) => ({
      ...base(supplierA, carA), from: new Date(t + 2 * day), to: new Date(t + 5 * day),
      status: bookcarsTypes.BookingStatus.Void,
      reference: `R16VOID-${i}`, expireAt: new Date(t + day),
      createdAt: new Date(t - 90 * 60000), updatedAt: new Date(t - 90 * 60000),
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      ...base(supplierA, carA), from: new Date(t + 2 * day), to: new Date(t + 5 * day),
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      reference: `R16CANC-${i}`,
      createdAt: new Date(t - 90 * 60000), updatedAt: new Date(t - 90 * 60000),
    })),
  ]

  // Crafted queue rows. createdAt newest-first order is the latest
  // queue; keep them all newer than bulk, staggered by index.
  let seq = 0
  const crafted = (row: Record<string, unknown>) => {
    seq += 1
    return {
      ...base(supplierA, carA),
      createdAt: new Date(t - seq * 60000), updatedAt: new Date(t - seq * 60000),
      ...row,
    }
  }
  const rows = [
    // Upcoming x12 (confirmed, from day+3): count 12+, top row UP-0.
    // Due tomorrow: not a deadline today.
    ...Array.from({ length: 12 }, (_, i) => crafted({
      from: new Date(dayEnd.getTime() + 2 * day + i * hour),
      to: new Date(dayEnd.getTime() + 5 * day + i * hour),
      status: bookcarsTypes.BookingStatus.Reserved,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: new Date(dayEnd.getTime() + 12 * hour),
      reference: `R16UP-${i}`,
    })),
    // Departures today x3 (confirmed, from inside the agency day).
    ...[1, 2, 3].map((h) => crafted({
      from: new Date(dayStart.getTime() + h * hour),
      to: new Date(dayStart.getTime() + h * hour + 2 * day),
      status: bookcarsTypes.BookingStatus.Reserved,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: new Date(dayEnd.getTime() + 12 * hour),
      reference: `R16DEP-${h}`,
    })),
    // Tomorrow pickups x2.
    ...[2, 4].map((h) => crafted({
      from: new Date(tomorrowStart.getTime() + h * hour),
      to: new Date(tomorrowStart.getTime() + h * hour + 2 * day),
      status: bookcarsTypes.BookingStatus.Reserved,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: new Date(dayEnd.getTime() + 12 * hour),
      reference: `R16TOM-${h}`,
    })),
    // Active returns: overdue x2, today x1, tomorrow x1, +5d x1
    // (past the +3d returns horizon: active but not a return row).
    crafted({
      from: new Date(t - 5 * day), to: new Date(dayStart.getTime() - 2 * hour),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active, reference: 'R16RET-OVER1',
    }),
    crafted({
      from: new Date(t - 5 * day), to: new Date(dayStart.getTime() - hour),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active, reference: 'R16RET-OVER2',
    }),
    crafted({
      from: new Date(t - 2 * day), to: new Date(dayStart.getTime() + 20 * hour),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active, reference: 'R16RET-TODAY',
    }),
    crafted({
      from: new Date(t - day), to: new Date(tomorrowStart.getTime() + 10 * hour),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active, reference: 'R16RET-TOM',
    }),
    crafted({
      from: new Date(t - day), to: new Date(dayStart.getTime() + 5 * day),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active, reference: 'R16RET-FAR',
    }),
    // ReturnReview counts active, never a returns row. Anchored to
    // dayStart-3h (earliest active return at any hour): t-day flips
    // behind R16RET-OVER1 (dayStart-2h) after 22:00 UTC.
    crafted({
      from: new Date(t - 3 * day), to: new Date(dayStart.getTime() - 3 * hour),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.ReturnReview, reference: 'R16REVIEW',
    }),
    // Awaiting x2 (draft, future pickup, hold alive) + edges that
    // must NOT await: expired hold, past-pickup draft.
    crafted({
      from: new Date(dayEnd.getTime() + 3 * day), to: new Date(dayEnd.getTime() + 6 * day),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      expireAt: new Date(t + day), reference: 'R16AWAIT-1',
    }),
    crafted({
      from: new Date(dayEnd.getTime() + 4 * day), to: new Date(dayEnd.getTime() + 7 * day),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      expireAt: new Date(t + day), reference: 'R16AWAIT-2',
    }),
    crafted({
      from: new Date(dayEnd.getTime() + 3 * day), to: new Date(dayEnd.getTime() + 6 * day),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      expireAt: new Date(t - hour), reference: 'R16AWAIT-EXPIRED',
    }),
    crafted({
      from: new Date(dayStart.getTime() - 2 * day), to: new Date(dayStart.getTime() + day),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
      expireAt: new Date(t + day), reference: 'R16AWAIT-PAST',
    }),
    // Deadlines: unpaid advance deadline passed (pickup >7d out,
    // stored due at/before pickup-7d: queues), paid-in-full same
    // shape (never queues), old confirm-instant stamp inside
    // the 7d window with pickup tomorrow (effective due = pickup,
    // not today: never queues today).
    crafted({
      from: new Date(dayEnd.getTime() + 10 * day), to: new Date(dayEnd.getTime() + 13 * day),
      status: bookcarsTypes.BookingStatus.Reserved,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: new Date(dayStart.getTime() - day), reference: 'R16DUE-UNPAID',
    }),
    crafted({
      from: new Date(dayEnd.getTime() + 10 * day), to: new Date(dayEnd.getTime() + 13 * day),
      status: bookcarsTypes.BookingStatus.PaidInFull,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: new Date(dayStart.getTime() - day), reference: 'R16DUE-PAID',
    }),
    crafted({
      from: new Date(tomorrowStart.getTime() + 9 * hour),
      to: new Date(tomorrowStart.getTime() + 9 * hour + 2 * day),
      status: bookcarsTypes.BookingStatus.Reserved,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
      paymentDueBy: new Date(tomorrowStart.getTime() + 8 * hour), reference: 'R16DUE-STAMP',
    }),
    // Deposit held: active, rent+deposit posted (held 2000).
    crafted({
      from: new Date(t - day), to: new Date(dayStart.getTime() + 6 * day),
      status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Active, reference: 'R16HELD',
    }),
  ]

  for (const batch of [bulkA, bulkB, liveB, noise, rows]) {
    // eslint-disable-next-line no-await-in-loop
    const inserted = await Booking.insertMany(batch as any[])
    for (const row of inserted as any[]) {
      bookingIds.push(row._id)
      if (row.reference) byRef.set(row.reference, row._id)
    }
  }

  const pay = (ref: string, amount: number, purpose: bookcarsTypes.RentalPaymentPurpose) => postRentalPayment({
    bookingId: byRef.get(ref)!.toString(), date: new Date(), amount, currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Cash, purpose,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
  } as any)
  // Paid deadline row: rent + deposit fully posted, cash 0.
  await pay('R16DUE-PAID', 900, bookcarsTypes.RentalPaymentPurpose.Rent)
  await pay('R16DUE-PAID', 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
  // Held row: rent + deposit posted, caution still in hand.
  await pay('R16HELD', 900, bookcarsTypes.RentalPaymentPurpose.Rent)
  await pay('R16HELD', 2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
}, 120000)

afterAll(async () => {
  await RentalPayment.deleteMany({ booking: { $in: bookingIds } })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: valueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

const refs = (rows: any[]) => rows.map((row) => row.reference)

describe('R16 dashboard aggregate queue', () => {
  it('exact counts + top rows per queue at 1,250-booking volume', async () => {
    const started = Date.now()
    const res = await postQueue(adminToken, [supplierA._id.toString()])
    const ms = Date.now() - started
    expect(res.status).toBe(200)
    const q = res.body
    const bytes = Buffer.byteLength(JSON.stringify(q))
    // eslint-disable-next-line no-console
    console.log(`r16-queue ms=${ms} bytes=${bytes}`)
    expect(bytes).toBeLessThan(60000)

    // Upcoming: 12 UP + 3 DEP if still ahead + 2 TOM + 2 AWAIT +
    // 1 AWAIT-EXPIRED (draft future, still upcoming) + 2 DUE future
    // pickups + 1 DUE-STAMP = at least the 12; top row is soonest.
    expect(q.upcoming.count).toBeGreaterThanOrEqual(12)
    expect(q.upcoming.rows.length).toBe(10)
    const upcomingFrom = q.upcoming.rows.map((row: any) => new Date(row.from).getTime())
    expect([...upcomingFrom].sort((a: number, b: number) => a - b)).toEqual(upcomingFrom)
    expect(refs(q.upcoming.rows)).not.toContain('R16BUP-0')
    // Slim projection: no snapshot bulk, no signing/trash history.
    for (const row of q.upcoming.rows) {
      expect(row.car.name).toBe('R16 Car A')
      expect(row.driver.fullName).toBe('R16 Driver')
      expect(row.financialSnapshot).toEqual({ rentalTotal: 900 })
      expect(row.signingNonce).toBeUndefined()
      expect(row.trashHistory).toBeUndefined()
      expect(typeof row.cashToCollect).toBe('number')
    }

    // Active: 5 RET + 1 REVIEW + 1 HELD = 7, soonest return first.
    expect(q.active.count).toBe(7)
    expect(refs(q.active.rows)[0]).toBe('R16REVIEW')

    // Departures today: exactly the 3 DEP rows.
    expect(q.departures.count).toBe(3)
    expect(refs(q.departures.rows)).toEqual(['R16DEP-1', 'R16DEP-2', 'R16DEP-3'])

    // Returns: overdue 2 + today 1 + tomorrowPlus 1 (FAR is past
    // the +3d horizon, REVIEW is not Active).
    expect(q.returns.count).toBe(4)
    expect(q.returns.overdue).toBe(2)
    expect(q.returns.today).toBe(1)
    expect(q.returns.tomorrowPlus).toBe(1)
    expect(q.returns.rows.map((row: any) => row.booking.reference))
      .toEqual(['R16RET-OVER1', 'R16RET-OVER2', 'R16RET-TODAY', 'R16RET-TOM'])
    expect(q.returns.rows.map((row: any) => row.overdue)).toEqual([true, true, false, false])

    // Awaiting: only the 2 live drafts.
    expect(q.awaiting.count).toBe(2)
    expect(refs(q.awaiting.rows)).toEqual(['R16AWAIT-1', 'R16AWAIT-2'])

    // Deadlines: only the unpaid one; paid and confirm-stamp rows
    // never queue. Remaining = rent 900 + deposit due 2000.
    expect(q.deadlines.count).toBe(1)
    expect(q.deadlines.rows[0].booking.reference).toBe('R16DUE-UNPAID')
    expect(q.deadlines.rows[0].remaining).toBe(2900)

    // Latest: 8 newest crafted rows, newest first (UP-0 first).
    expect(q.latest.rows.length).toBe(8)
    expect(q.latest.rows[0].reference).toBe('R16UP-0')

    // Tomorrow: 2 TOM pickups + 1 DUE-STAMP pickup; 1 return.
    expect(q.tomorrow.pickups).toBe(3)
    expect(q.tomorrow.returns).toBe(1)

    // Deposits held: HELD (active) only - DUE-PAID is confirmed
    // with deposit posted too, so it also holds: 2.
    expect(q.depositsHeldCount).toBe(2)

    // On rent now: car A (active rows overlap now), never car B.
    expect(q.onRentCarIds).toContain(carA._id.toString())
    expect(q.onRentCarIds).not.toContain(carB._id.toString())
  })

  it('supplier token is re-pinned to its agency; bad suppliers 400', async () => {
    const res = await postQueue(supplierAToken, [supplierB._id.toString()])
    expect(res.status).toBe(200)
    expect(res.body.departures.count).toBe(3)
    expect(refs(res.body.upcoming.rows)).not.toContain('R16BUP-0')

    const bad = await appRequest(app)
      .post('/api/dashboard/queue')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ suppliers: ['not-an-id'] })
    expect(bad.status).toBe(400)

    const anon = await appRequest(app)
      .post('/api/dashboard/queue')
      .send({ suppliers: [] })
    expect([401, 403]).toContain(anon.status)
  })

  it('payload is a small fraction of one 1,000-row bookings page', async () => {
    const queueRes = await postQueue(adminToken, [supplierA._id.toString()])
    expect(queueRes.status).toBe(200)
    const queueBytes = Buffer.byteLength(JSON.stringify(queueRes.body))
    const pageStarted = Date.now()
    const pageRes = await appRequest(app)
      .post('/api/bookings/1/1000/en')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        suppliers: [supplierA._id.toString()],
        statuses: Object.values(bookcarsTypes.BookingStatus),
      })
    const pageMs = Date.now() - pageStarted
    expect(pageRes.status).toBe(200)
    const pageBytes = Buffer.byteLength(JSON.stringify(pageRes.body))
    // eslint-disable-next-line no-console
    console.log(`r16-queue bytes=${queueBytes} page1000 bytes=${pageBytes} pageMs=${pageMs} ratio=${(queueBytes / pageBytes).toFixed(4)}`)
    expect(queueBytes).toBeLessThan(pageBytes * 0.05)
  })
})
