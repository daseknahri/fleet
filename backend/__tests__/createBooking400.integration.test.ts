import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Setting from '../src/models/Setting'

// CreateBooking 400 fix (19 Dec 2026): staff walk-in/WhatsApp/phone
// create must not 400 on the customer lead time, refusals must name
// the cause, the eligibility override must work for Owner/Manager,
// and the location/driver pickers must be agency-scoped.

let ownerToken: string
let adminToken: string
let supplierId: string
let otherSupplierId: string
let carId: string
let driverId: string
let youngDriverId: string
let agencyLocationId: string
let sharedLocationId: string
let otherLocationId: string
let originalMinPickupHours = 1

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const prefix = `CB400${Date.now()}${rand()}`

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

const makeLocation = async (label: string, supplier?: mongoose.Types.ObjectId) => {
  const value = await LocationValue.create({ language: 'en', value: `${prefix} ${label}` })
  fixtureLocationValueIds.push(value._id)
  const location = await Location.create({
    country: oid(), values: [value._id], ...(supplier ? { supplier } : {}),
  } as any)
  fixtureLocationIds.push(location._id)
  return location
}

const makeDriver = async (label: string, extra: Record<string, unknown>) => {
  const driver = await User.create({
    email: `${prefix}-${label}-${rand()}@test.bookcars.ma`,
    fullName: `${prefix} ${label}`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
    birthDate: new Date('1990-01-01'),
    ...extra,
  } as any)
  fixtureUserIds.push(driver._id)
  return driver
}

const createPayload = (overrides: Record<string, unknown> = {}) => ({
  booking: {
    supplier: supplierId, car: carId, driver: driverId,
    pickupLocation: agencyLocationId, dropOffLocation: agencyLocationId,
    from: new Date(Date.now() + 10 * 86400000),
    to: new Date(Date.now() + 12 * 86400000),
    status: bookcarsTypes.BookingStatus.Pending,
    channel: bookcarsTypes.BookingChannel.WalkIn,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false,
    additionalDriver: false, price: 200,
    ...overrides,
  },
})

const create = (payload: object) =>
  appRequest(app).post('/api/create-booking').set(env.X_ACCESS_TOKEN, ownerToken).send(payload)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const setting = await Setting.findOne({}).lean() as any
  originalMinPickupHours = setting?.minPickupHours ?? 1

  const supplier = await User.create({
    email: `${prefix}-owner-${rand()}@test.bookcars.ma`, fullName: `${prefix} Owner`,
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
    password: await authHelper.hashPassword('Un1tTest5'),
  } as any)
  supplierId = supplier._id.toString()
  fixtureUserIds.push(supplier._id)
  ownerToken = await authHelper.encryptJWT({ id: supplierId })

  const otherSupplier = await User.create({
    email: `${prefix}-other-${rand()}@test.bookcars.ma`, fullName: `${prefix} Other Agency`,
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  otherSupplierId = otherSupplier._id.toString()
  fixtureUserIds.push(otherSupplier._id)

  const agencyLocation = await makeLocation('Agency', supplier._id)
  agencyLocationId = agencyLocation._id.toString()
  const sharedLocation = await makeLocation('Shared')
  sharedLocationId = sharedLocation._id.toString()
  const otherLocation = await makeLocation('OtherAgency', otherSupplier._id)
  otherLocationId = otherLocation._id.toString()

  const car = await Car.create({
    name: `${prefix} car`, supplier: supplier._id, minimumAge: 23,
    locations: [agencyLocation._id, sharedLocation._id],
    dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  carId = car._id.toString()
  fixtureCarIds.push(car._id)

  driverId = (await makeDriver('Driver', { supplier: supplier._id }))._id.toString()
  const youngBirth = new Date()
  youngBirth.setFullYear(youngBirth.getFullYear() - 20)
  youngDriverId = (await makeDriver('Young', {
    supplier: supplier._id, birthDate: youngBirth,
  }))._id.toString()
  await makeDriver('Foreign', { supplier: otherSupplier._id })
  await makeDriver('Blocked', {
    supplier: supplier._id, clientStatus: bookcarsTypes.ClientStatus.Blocked,
  })
  // Driver-picker fix (21 Dec 2026): a client created by the platform
  // admin has no agency link and no booking yet ('saad' in the bug
  // report) — it must still appear once the agency is selected.
  await makeDriver('Unlinked', {})
  const admin = await User.create({
    email: `${prefix}-admin-${rand()}@test.bookcars.ma`, fullName: `${prefix} Admin`,
    language: 'en', type: bookcarsTypes.UserType.Admin,
    active: true, verified: true, blacklisted: false,
    password: await authHelper.hashPassword('Un1tTest5'),
  } as any)
  fixtureUserIds.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
})

afterAll(async () => {
  await Setting.updateOne({}, { $set: { minPickupHours: originalMinPickupHours } }, { upsert: true })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('CreateBooking 400 fix', () => {
  test('walk-in pickup now succeeds despite a 24h customer lead time', async () => {
    await Setting.updateOne({}, { $set: { minPickupHours: 24 } }, { upsert: true })
    try {
      const from = new Date(Date.now() + 5 * 60000)
      const res = await create(createPayload({
        from, to: new Date(from.getTime() + 2 * 86400000),
      }))
      expect(res.status).toBe(200)
      expect(res.body.channel).toBe('walkIn')
      expect(res.body.status).toBe('pending')
      fixtureBookingIds.push(new mongoose.Types.ObjectId(res.body._id))
    } finally {
      await Setting.updateOne({}, { $set: { minPickupHours: originalMinPickupHours } })
    }
  })

  test('cancelled status at create is a named 400', async () => {
    const res = await create(createPayload({
      status: bookcarsTypes.BookingStatus.Cancelled,
      from: new Date(Date.now() + 20 * 86400000),
      to: new Date(Date.now() + 22 * 86400000),
    }))
    expect(res.status).toBe(400)
    expect(String(res.text)).toContain('only be created as Pending')
  })

  test('missing driver is a named BOOKING_FIELDS_REQUIRED 400', async () => {
    const res = await create(createPayload({ driver: undefined }))
    expect(res.status).toBe(400)
    expect(String(res.text)).toContain('BOOKING_FIELDS_REQUIRED')
  })

  test('drop-off location the car does not serve is refused', async () => {
    const res = await create(createPayload({
      dropOffLocation: otherLocationId,
      from: new Date(Date.now() + 30 * 86400000),
      to: new Date(Date.now() + 32 * 86400000),
    }))
    expect(res.status).toBe(400)
    expect(String(res.text)).toContain('Vehicle and locations')
  })

  test('under-age driver: 409 without override, 200 with Owner override reason recorded', async () => {
    const dates = {
      driver: youngDriverId,
      from: new Date(Date.now() + 40 * 86400000),
      to: new Date(Date.now() + 42 * 86400000),
    }
    const refused = await create(createPayload(dates))
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('ELIGIBILITY_WARNING')

    const allowed = await create({
      ...createPayload(dates),
      eligibilityOverride: { reason: 'Known client, licence checked at counter' },
    })
    expect(allowed.status).toBe(200)
    expect(allowed.body.eligibilityOverride.reason).toContain('licence checked')
    expect(allowed.body.eligibilityOverride.by).toBe(supplierId)
    fixtureBookingIds.push(new mongoose.Types.ObjectId(allowed.body._id))
  })

  test('location picker scope: agency + shared/car locations only, other agency excluded', async () => {
    const res = await appRequest(app)
      .get(`/api/locations/1/100/en?s=${encodeURIComponent(prefix)}&supplier=${supplierId}`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
    expect(res.status).toBe(200)
    const ids = (res.body[0].resultData as { _id: string }[]).map((row) => row._id)
    expect(ids).toContain(agencyLocationId)
    expect(ids).toContain(sharedLocationId)
    expect(ids).not.toContain(otherLocationId)
  })

  test('driver picker scope: bookable agency clients only', async () => {
    const res = await appRequest(app)
      .post(`/api/users/1/100/?s=${encodeURIComponent(prefix)}`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ types: [bookcarsTypes.UserType.User], supplier: supplierId, bookableOnly: true })
    expect(res.status).toBe(200)
    const names = (res.body[0].resultData as { fullName: string }[]).map((row) => row.fullName)
    expect(names).toContain(`${prefix} Driver`)
    expect(names).toContain(`${prefix} Young`)
    expect(names).toContain(`${prefix} Unlinked`)
    expect(names).not.toContain(`${prefix} Foreign`)
    expect(names).not.toContain(`${prefix} Blocked`)
  })

  test('admin driver picker: unlinked new client shows after agency selected, foreign/blocked hidden', async () => {
    const res = await appRequest(app)
      .post(`/api/users/1/100/?s=${encodeURIComponent(prefix)}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ types: [bookcarsTypes.UserType.User], supplier: supplierId, bookableOnly: true })
    expect(res.status).toBe(200)
    const names = (res.body[0].resultData as { fullName: string }[]).map((row) => row.fullName)
    expect(names).toContain(`${prefix} Unlinked`)
    expect(names).toContain(`${prefix} Driver`)
    expect(names).not.toContain(`${prefix} Foreign`)
    expect(names).not.toContain(`${prefix} Blocked`)
  })

  test('plain clients list stays agency-strict: unlinked client hidden without bookableOnly', async () => {
    const res = await appRequest(app)
      .post(`/api/users/1/100/?s=${encodeURIComponent(prefix)}`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ types: [bookcarsTypes.UserType.User], supplier: supplierId })
    expect(res.status).toBe(200)
    const names = (res.body[0].resultData as { fullName: string }[]).map((row) => row.fullName)
    expect(names).toContain(`${prefix} Driver`)
    expect(names).not.toContain(`${prefix} Unlinked`)
  })

  test('driver picker scope for another agency is refused for agency callers', async () => {
    const res = await appRequest(app)
      .post(`/api/users/1/100/?s=${encodeURIComponent(prefix)}`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ types: [bookcarsTypes.UserType.User], supplier: otherSupplierId, bookableOnly: true })
    expect(res.status).toBe(403)
  })
})
