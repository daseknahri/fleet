import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as types from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import AgencyMembership from '../src/models/AgencyMembership'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import { isSupplierFullyHidden, isSupplierPubliclyListed, maskSupplierIdentity } from '../src/utils/publicSupplier'
import { computeFleetAnalytics, deltaPct } from '../src/utils/fleetAnalytics'
import { notifyAgencyStaff } from '../src/utils/staffNotify'
import * as testHelper from './testHelper'

/**
 * R30 heavy continuation:
 * 1. test/seed supplier hidden from the public storefront listing,
 *    fully-hidden supplier excluded, agency sessions unaffected;
 * 2. staff notifications fan out to supplier + active members only;
 * 7. fleet occupancy / per-car analytics (idle cars included) and
 *    the monthly owner value summary.
 * (3) nginx headers, (4) CI branch, (5) brand env and (6) provisioning
 * are config/script surfaces verified outside jest.)
 */

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const ids: { users: mongoose.Types.ObjectId[], cars: mongoose.Types.ObjectId[], bookings: mongoose.Types.ObjectId[], memberships: mongoose.Types.ObjectId[] } = {
  users: [], cars: [], bookings: [], memberships: [],
}
let supplier: env.User
let token: string

const makeUser = async (label: string, type: types.UserType, extra: Record<string, unknown> = {}) => {
  const row = await new User({
    email: `r30-${label}-${suffix}@test.bookcars.ma`,
    fullName: `R30 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    avatar: 'avatar.jpg',
    ...extra,
  }).save()
  ids.users.push(row._id)
  return row
}

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency', types.UserType.Supplier)
  token = await authHelper.encryptJWT({ id: supplier._id.toString() })
})

afterAll(async () => {
  await Notification.deleteMany({ user: { $in: ids.users } })
  await NotificationCounter.deleteMany({ user: { $in: ids.users } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R30 public supplier visibility (unit)', () => {
  it('seed supplier is unlisted by default, listed when explicit, hidden when false', () => {
    expect(isSupplierPubliclyListed({ fullName: 'GA Qualification Agency' })).toBe(false)
    expect(isSupplierPubliclyListed({ fullName: 'GA Qualification Agency', publiclyListed: true })).toBe(true)
    expect(isSupplierPubliclyListed({ fullName: 'Real Agency' })).toBe(true)
    expect(isSupplierPubliclyListed({ fullName: 'Real Agency', publiclyListed: false })).toBe(false)
    expect(isSupplierFullyHidden({ fullName: 'GA Qualification Agency' })).toBe(false)
    expect(isSupplierFullyHidden({ publiclyListed: false })).toBe(true)
  })

  it('masking replaces name/avatar only for non-listed suppliers', () => {
    const seed = maskSupplierIdentity({ fullName: 'GA Qualification Agency', avatar: 'a.jpg' }, 'Brand')
    expect(seed.fullName).toBe('Brand')
    expect(seed.avatar).toBeNull()
    const real = maskSupplierIdentity({ fullName: 'Real Agency', avatar: 'b.jpg' }, 'Brand')
    expect(real.fullName).toBe('Real Agency')
    expect(real.avatar).toBe('b.jpg')
  })
})

describe('R30 all-suppliers public listing (HTTP)', () => {
  it('anonymous callers do not see seed or fully-hidden suppliers; agency sessions do', async () => {
    const seed = await makeUser('seed', types.UserType.Supplier, { fullName: 'GA Qualification Agency' })
    const hidden = await makeUser('hidden', types.UserType.Supplier, { publiclyListed: false })

    const anon = await appRequest(app).get('/api/all-suppliers')
    expect(anon.status).toBe(200)
    const anonIds = anon.body.map((s: { _id: string }) => s._id)
    expect(anonIds).toContain(supplier._id.toString())
    expect(anonIds).not.toContain(seed._id.toString())
    expect(anonIds).not.toContain(hidden._id.toString())

    const agency = await appRequest(app).get('/api/all-suppliers').set(env.X_ACCESS_TOKEN, token)
    expect(agency.status).toBe(200)
    const agencyIds = agency.body.map((s: { _id: string }) => s._id)
    expect(agencyIds).toContain(seed._id.toString())
    expect(agencyIds).toContain(hidden._id.toString())
  })
})

describe('R30 staff notifications', () => {
  it('fans out to supplier + active members, never suspended, with counter bumps', async () => {
    const counter = await makeUser('counter', types.UserType.Staff)
    const suspended = await makeUser('suspended', types.UserType.Staff)
    for (const [user, status] of [
      [counter, types.AgencyMembershipStatus.Active],
      [suspended, types.AgencyMembershipStatus.Suspended],
    ] as const) {
      const membership = await new AgencyMembership({
        supplier: supplier._id,
        user: user._id,
        role: types.AgencyRole.CounterAgent,
        status,
      }).save()
      ids.memberships.push(membership._id)
    }

    const delivered = await notifyAgencyStaff({
      supplierId: supplier._id.toString(),
      actorName: 'Customer',
      messageKey: 'WHATSAPP_DECLARATION_NOTIFICATION',
      displayId: 'GA-TEST-1',
      detail: '(500 MAD)',
      adminPath: 'whatsapp-payments',
    })
    expect(delivered).toBe(2)

    const supplierNotes = await Notification.find({ user: supplier._id }).lean()
    const counterNotes = await Notification.find({ user: counter._id }).lean()
    const suspendedNotes = await Notification.find({ user: suspended._id }).lean()
    expect(supplierNotes).toHaveLength(1)
    expect(counterNotes).toHaveLength(1)
    expect(counterNotes[0].message).toContain('GA-TEST-1')
    expect(counterNotes[0].message).toContain('500 MAD')
    expect(suspendedNotes).toHaveLength(0)

    const counterRow = await NotificationCounter.findOne({ user: counter._id }).lean()
    expect(counterRow?.count).toBe(1)
  })
})

describe('R30 fleet analytics (unit)', () => {
  it('caps rented days, includes idle cars, fleet occupancy is car-days based', () => {
    const result = computeFleetAnalytics([
      { carId: 'a', carName: 'A', bookingsCount: 3, rentedDaysRaw: 40, contractAmount: 3000, collected: 2500, remaining: 500, expenses: 300, paidExpenses: 200 },
      { carId: 'b', carName: 'B', bookingsCount: 0, rentedDaysRaw: 0, contractAmount: 0, collected: 0, remaining: 0, expenses: 0, paidExpenses: 0 },
    ], 30)
    expect(result.rows[0].rentedDays).toBe(30)
    expect(result.rows[0].occupancyPct).toBe(100)
    expect(result.rows[0].net).toBe(2300)
    expect(result.fleetSize).toBe(2)
    expect(result.idleCars).toBe(1)
    expect(result.availableCarDays).toBe(60)
    expect(result.fleetOccupancyPct).toBe(50)
    expect(computeFleetAnalytics([], 30).fleetOccupancyPct).toBeNull()
    expect(deltaPct(150, 100)).toBe(50)
    expect(deltaPct(10, 0)).toBeNull()
  })
})

describe('R30 fleet analytics + monthly value (HTTP)', () => {
  it('lists every car including idle ones and summarises the month', async () => {
    const carDoc = (name: string) => ({
      name, supplier: supplier._id, minimumAge: 21, locations: [new mongoose.Types.ObjectId()],
      dailyPrice: 100, deposit: 200, available: true, type: types.CarType.Diesel,
      gearbox: types.GearboxType.Automatic, aircon: true, seats: 5, doors: 4,
      fuelPolicy: types.FuelPolicy.FreeTank, mileage: -1, cancellation: 0, amendments: 0,
      theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
      range: types.CarRange.Midi, multimedia: [], rating: 5,
    })
    const car1 = await new Car(carDoc('R30 Car 1')).save(); ids.cars.push(car1._id)
    const car2 = await new Car(carDoc('R30 Car 2 idle')).save(); ids.cars.push(car2._id)
    const booking = await new Booking({
      supplier: supplier._id, car: car1._id, driver: new mongoose.Types.ObjectId(),
      pickupLocation: new mongoose.Types.ObjectId(), dropOffLocation: new mongoose.Types.ObjectId(),
      from: new Date('2026-12-05T10:00:00Z'), to: new Date('2026-12-08T10:00:00Z'),
      status: types.BookingStatus.Paid, price: 300, lifecycle: types.ContractLifecycle.Confirmed,
      cancellation: false, amendments: false, theftProtection: false,
      collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
      financialSnapshot: { rentalTotal: 300 },
    }).save()
    ids.bookings.push(booking._id)

    const fleet = await appRequest(app)
      .get('/api/reports/fleet-analytics?from=2026-12-01&to=2026-12-10')
      .set(env.X_ACCESS_TOKEN, token)
    expect(fleet.status).toBe(200)
    expect(fleet.body.fleetSize).toBe(2)
    expect(fleet.body.idleCars).toBe(1)
    expect(fleet.body.rows).toHaveLength(2)
    const rented = fleet.body.rows.find((r: { carId: string }) => r.carId === car1._id.toString())
    expect(rented.bookingsCount).toBe(1)
    expect(rented.rentedDays).toBe(3)
    expect(rented.contractAmount).toBe(300)
    expect(fleet.body.fleetOccupancyPct).toBeGreaterThan(0)

    const monthly = await appRequest(app)
      .get('/api/reports/monthly-value?month=2026-12')
      .set(env.X_ACCESS_TOKEN, token)
    expect(monthly.status).toBe(200)
    expect(monthly.body.month).toBe('2026-12')
    expect(monthly.body.previousMonth).toBe('2026-11')
    expect(monthly.body.current.bookings).toBe(1)
    expect(monthly.body.current.fleetSize).toBe(2)

    const invalid = await appRequest(app)
      .get('/api/reports/monthly-value?month=2026-13-99')
      .set(env.X_ACCESS_TOKEN, token)
    expect(invalid.status).toBe(400)
  })
})
