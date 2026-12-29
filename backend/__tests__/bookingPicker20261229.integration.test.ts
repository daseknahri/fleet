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

// R19 pickers/index (29 Dec 2026, R18 gap-hunt #2/#3/#5): the
// Payments/Invoices pickers walked every getBookings page at
// ~2.9 KB/row. This suite seeds prod-shaped volume (1,250 live
// bookings agency A + 400 agency B + trashed/Void-placeholder
// noise) and pins the slim picker: exact paged union, search by
// reference/driver/plate/id, supplier pinning, slim projection,
// payload ratio vs getBookings, and the required-perf-index
// ensure/audit/health shape.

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
let supplierAToken: string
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

const snapshot = {
  version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
  rentalTotal: 900, depositAmount: 2000, amountDueNow: 900,
  amountDueNowInPaymentCurrency: 900, quotedAt: new Date(),
}

const allStatuses = Object.values(bookcarsTypes.BookingStatus)
const postPicker = (body: Record<string, unknown>, token = adminToken) => appRequest(app)
  .post('/api/bookings/picker')
  .set(env.X_ACCESS_TOKEN, token)
  .send(body)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r19picker-admin', email: `r19picker-admin-${rand()}@test.bookcars.ma`,
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
  } as any)
  userIds.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })

  const mkSupplier = async (label: string) => {
    const supplier = await User.create({
      email: `r19picker-${label}-${rand()}@test.bookcars.ma`, fullName: `R19 ${label}`,
      language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
      blacklisted: false, payLater: true,
    } as any)
    userIds.push(supplier._id)
    return supplier
  }
  supplierA = await mkSupplier('supplier-a')
  supplierB = await mkSupplier('supplier-b')
  supplierAToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })

  const mkDriver = async (fullName: string) => {
    const driver = await User.create({
      email: `r19picker-driver-${rand()}@test.bookcars.ma`, fullName,
      phone: '0612345678', language: 'en', type: bookcarsTypes.UserType.User,
      active: true, verified: true, blacklisted: false,
    } as any)
    userIds.push(driver._id)
    return driver
  }
  driverNamed = await mkDriver(`R19 Nameddriver ${rand()}`)
  driverOther = await mkDriver('R19 Other Driver')

  const valueFr = await LocationValue.create({ language: 'fr', value: `R19 Tanger ${rand()}` })
  valueIds.push(valueFr._id)
  location = await Location.create({
    country: oid(), values: [valueFr._id], supplier: supplierA._id,
  } as any)
  locationIds.push(location._id)

  const mkCar = async (name: string, plate: string, supplier: any) => {
    const car = await Car.create({
      name, licensePlate: plate, supplier: supplier._id,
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
  carA = await mkCar('R19 Car A', '33333-A-6', supplierA)
  const carB = await mkCar('R19 Car B', '44444-B-6', supplierB)

  const statuses = [
    bookcarsTypes.BookingStatus.Paid,
    bookcarsTypes.BookingStatus.Reserved,
    bookcarsTypes.BookingStatus.Pending,
    bookcarsTypes.BookingStatus.PaidInFull,
  ]
  const now = Date.now()
  const rowsA = Array.from({ length: LIVE_A }, (_, i) => {
    const from = new Date(now - (i % 60) * day)
    return {
      supplier: supplierA._id, car: carA._id,
      driver: i < NAMED_DRIVER_ROWS ? driverNamed._id : driverOther._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from, to: new Date(from.getTime() + 3 * day),
      status: statuses[i % statuses.length],
      lifecycle: bookcarsTypes.ContractLifecycle.Active,
      price: 900, financialSnapshot: snapshot,
      reference: `R19A-${i}`,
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
    reference: `R19B-${i}`,
    createdAt: new Date(now - i * 60000),
    updatedAt: new Date(now - i * 60000),
  }))
  const noise = [
    ...Array.from({ length: 25 }, (_, i) => ({
      supplier: supplierA._id, car: carA._id, driver: driverOther._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: new Date(now), to: new Date(now + 3 * day),
      status: bookcarsTypes.BookingStatus.Paid, price: 900,
      financialSnapshot: snapshot, reference: `R19T-${i}`,
      deletedAt: new Date(now),
    })),
    ...Array.from({ length: 25 }, (_, i) => ({
      supplier: supplierA._id, car: carA._id, driver: driverOther._id,
      pickupLocation: location._id, dropOffLocation: location._id,
      from: new Date(now), to: new Date(now + 3 * day),
      status: bookcarsTypes.BookingStatus.Void, price: 900,
      financialSnapshot: snapshot, reference: `R19V-${i}`,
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
  databaseHelper.setMissingPerfIndexes(null)
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: valueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('R19 slim booking picker', () => {
  test('pages of 1,000 union to exactly agency A, partial flags honest, slim rows', async () => {
    const started = Date.now()
    const page1 = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, page: 1, size: 1000,
    })
    const page1Ms = Date.now() - started
    expect(page1.status).toBe(200)
    expect(page1.body.rows).toHaveLength(1000)
    expect(page1.body.total).toBe(LIVE_A)
    expect(page1.body.partial).toBe(true)
    // eslint-disable-next-line no-console
    console.log(`[r19-picker] page1 1000 slim rows: ${page1Ms}ms, payload ${JSON.stringify(page1.body).length} bytes, total ${page1.body.total}`)
    expect(page1Ms).toBeLessThan(10000)

    const page2 = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, page: 2, size: 1000,
    })
    expect(page2.status).toBe(200)
    expect(page2.body.rows).toHaveLength(LIVE_A - 1000)
    expect(page2.body.total).toBe(LIVE_A)
    expect(page2.body.partial).toBe(false)

    const ids = [...page1.body.rows, ...page2.body.rows].map((row: any) => String(row._id))
    expect(new Set(ids).size).toBe(LIVE_A)
    for (const row of [...page1.body.rows, ...page2.body.rows]) {
      expect(String(row.supplier)).toBe(supplierA._id.toString())
      expect(row.reference).toMatch(/^R19A-/)
      // Slim: no locations, no full snapshot, no terminal records.
      expect(row.pickupLocation).toBeUndefined()
      expect(row.dropOffLocation).toBeUndefined()
      expect(Object.keys(row.financialSnapshot).sort()).toEqual(['depositAmount', 'rentalTotal'])
      expect(row.depositSettlement).toBeUndefined()
      expect(row.car.name).toBe('R19 Car A')
      expect(row.driver.fullName).toBeTruthy()
      expect(typeof row.cashToCollect).toBe('number')
    }
  }, 60000)

  test('search by reference, driver name, plate and exact id', async () => {
    const byRef = await postPicker({ suppliers: [supplierA._id.toString()], query: 'R19A-1249' })
    expect(byRef.status).toBe(200)
    expect(byRef.body.total).toBe(1)
    expect(byRef.body.rows[0].reference).toBe('R19A-1249')

    const byDriver = await postPicker({ suppliers: [supplierA._id.toString()], query: driverNamed.fullName, size: 1000 })
    expect(byDriver.body.total).toBe(NAMED_DRIVER_ROWS)

    const byPlate = await postPicker({ suppliers: [supplierA._id.toString()], query: '33333-A-6', size: 5 })
    expect(byPlate.body.total).toBe(LIVE_A)
    expect(byPlate.body.rows).toHaveLength(5)
    expect(byPlate.body.partial).toBe(true)

    const target = await Booking.findOne({ reference: 'R19A-42' }).lean() as any
    const byId = await postPicker({ suppliers: [supplierA._id.toString()], query: target._id.toString() })
    expect(byId.body.total).toBe(1)
    expect(String(byId.body.rows[0]._id)).toBe(target._id.toString())
  }, 60000)

  test('supplier token naming agency B still reads agency A; bad input 400; anon refused', async () => {
    const pinned = await postPicker({ suppliers: [supplierB._id.toString()], size: 5 }, supplierAToken)
    expect(pinned.status).toBe(200)
    expect(pinned.body.total).toBe(LIVE_A)
    for (const row of pinned.body.rows) {
      expect(String(row.supplier)).toBe(supplierA._id.toString())
    }
    expect((await postPicker({ suppliers: ['nope'] })).status).toBe(400)
    expect((await postPicker({ suppliers: [], statuses: ['nope'] })).status).toBe(400)
    const anon = await appRequest(app).post('/api/bookings/picker').send({ suppliers: [] })
    expect([401, 403]).toContain(anon.status)
  }, 60000)

  test('picker payload is a fraction of a getBookings page at same volume', async () => {
    const picker = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, page: 1, size: 1000,
    })
    const full = await appRequest(app)
      .post('/api/bookings/1/1000/en')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ suppliers: [supplierA._id.toString()], statuses: allStatuses })
    expect(picker.status).toBe(200)
    expect(full.status).toBe(200)
    const pickerBytes = JSON.stringify(picker.body).length
    const fullBytes = JSON.stringify(full.body).length
    // eslint-disable-next-line no-console
    console.log(`[r19-picker] payload picker ${pickerBytes} vs getBookings ${fullBytes} ratio ${(pickerBytes / fullBytes).toFixed(4)}`)
    expect(pickerBytes).toBeLessThan(fullBytes / 4)
  }, 60000)

  test('required perf index: audit names the miss, ensure recreates, health reports it', async () => {
    await databaseHelper.ensureRequiredIndexes()
    expect(await databaseHelper.auditPerfIndexes()).toEqual([])

    await Booking.collection.dropIndex('booking_supplier_payment_due')
    const missing = await databaseHelper.auditPerfIndexes()
    expect(missing.map((m) => m.indexName)).toContain('booking_supplier_payment_due')

    databaseHelper.setMissingPerfIndexes(missing)
    const health = await appRequest(app).get('/health')
    expect(health.body.indexes).toBe('missing')
    expect(health.body.missingPerfIndexes).toContain('Booking.booking_supplier_payment_due')
    expect(health.body.missingIndexes).toContain('Booking.booking_supplier_payment_due')

    await databaseHelper.ensureRequiredIndexes()
    expect(await databaseHelper.auditPerfIndexes()).toEqual([])
    databaseHelper.setMissingPerfIndexes([])
  }, 60000)
})
