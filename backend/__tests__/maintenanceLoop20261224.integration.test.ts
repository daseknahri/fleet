import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import { findBlockingScheduleForHandover } from '../src/utils/maintenanceSchedule'
import app from '../src/app'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import MaintenanceWorkOrder from '../src/models/MaintenanceWorkOrder'
import MaintenanceCategory from '../src/models/MaintenanceCategory'

// Track A 24 Dec 2026 - the maintenance loop closes from every door:
// completing a work order (linked, or the single active schedule of
// the same car + type) completes that schedule and rolls the next
// interval forward, idempotently; ticking a schedule Completed does
// the same; km due-soon warns without blocking; odometer updates
// are monotonic; the handover re-check sees the handover reading.

const rand = () => Math.random().toString(36).slice(2)
const DAY = 86400000
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString()

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureValueIds: mongoose.Types.ObjectId[] = []
const fixtureCategoryIds: mongoose.Types.ObjectId[] = []

let adminToken: string
let adminId: string
let supplierId: string
let locationId: mongoose.Types.ObjectId
let categoryId: string
let category2Id: string

const makeCar = async (label: string, odometerKm: number) => {
  const car = await Car.create({
    name: `ML car ${label}`, supplier: supplierId, minimumAge: 21,
    locations: [locationId], dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    odometerKm,
  } as any)
  fixtureCarIds.push(car._id)
  return car._id.toString()
}

const createSchedule = (body: Record<string, unknown>) => appRequest(app)
  .post('/api/maintenance-schedules')
  .set(env.X_ACCESS_TOKEN, adminToken)
  .send(body)

const oilSchedule = (car: string, extra: Record<string, unknown> = {}) => createSchedule({
  car,
  title: 'ML oil',
  type: bookcarsTypes.MaintenanceExpenseType.Oil,
  intervalDays: 180,
  intervalKm: 10000,
  lastServiceDate: iso(-170),
  lastServiceMileage: 40000,
  nextDueDate: iso(10),
  nextDueMileage: 50000,
  ...extra,
})

const createWorkOrder = (body: Record<string, unknown>) => appRequest(app)
  .post('/api/maintenance-work-orders')
  .set(env.X_ACCESS_TOKEN, adminToken)
  .send(body)

const updateWorkOrder = (id: string, body: Record<string, unknown>) => appRequest(app)
  .put(`/api/maintenance-work-orders/${id}`)
  .set(env.X_ACCESS_TOKEN, adminToken)
  .send(body)

const oilWorkOrder = (car: string, extra: Record<string, unknown> = {}) => ({
  car,
  title: 'ML oil job',
  type: bookcarsTypes.MaintenanceExpenseType.Oil,
  status: bookcarsTypes.WorkOrderStatus.Scheduled,
  scheduledStart: iso(0),
  scheduledEnd: iso(1),
  vendor: 'ML Garage',
  ...extra,
})

const schedulesOf = (car: string) => MaintenanceSchedule.find({ car }).sort({ createdAt: 1 }).lean()

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'ml-admin', email: `ml-admin-${rand()}@test.bookcars.ma`, language: 'en',
    password: passwordHash, type: bookcarsTypes.UserType.Admin,
    active: true, verified: true, blacklisted: false,
  } as any)
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })

  const supplier = await User.create({
    email: `ml-supplier-${rand()}@test.bookcars.ma`, fullName: 'ML Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  fixtureUserIds.push(supplier._id)
  supplierId = supplier._id.toString()

  const value = await LocationValue.create({ language: 'en', value: `ML Airport ${rand()}` })
  fixtureValueIds.push(value._id)
  const location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  locationId = location._id

  const category = await MaintenanceCategory.create({ supplier: supplier._id, name: 'ML Category' } as any)
  const category2 = await MaintenanceCategory.create({ supplier: supplier._id, name: 'ML Category 2' } as any)
  fixtureCategoryIds.push(category._id, category2._id)
  categoryId = category._id.toString()
  category2Id = category2._id.toString()
})

afterAll(async () => {
  await MaintenanceWorkOrder.deleteMany({ car: { $in: fixtureCarIds } })
  await MaintenanceSchedule.deleteMany({ car: { $in: fixtureCarIds } })
  await MaintenanceCategory.deleteMany({ _id: { $in: fixtureCategoryIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

describe('maintenance loop 2026-12-24', () => {
  it('completing a work order closes the matching schedule and rolls the next one', async () => {
    const car = await makeCar('A', 49800)
    const schedule = await oilSchedule(car, { category: categoryId })
    expect(schedule.status).toBe(201)
    const scheduleId = (schedule.body as any)._id as string

    const wo = await createWorkOrder(oilWorkOrder(car))
    expect(wo.status).toBe(201)
    const woId = (wo.body as any)._id as string

    const done = await updateWorkOrder(woId, oilWorkOrder(car, {
      status: bookcarsTypes.WorkOrderStatus.Completed,
      odometer: 50100,
    }))
    expect(done.status).toBe(200)
    expect((done.body as any).completedScheduleId).toBe(scheduleId)
    expect((done.body as any).nextScheduleId).toBeTruthy()

    const rows = await schedulesOf(car)
    expect(rows).toHaveLength(2)
    const [closed, next] = rows
    expect(closed.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
    expect(closed.lastServiceMileage).toBe(50100)
    expect(next.status).not.toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
    expect(next.nextDueMileage).toBe(60100)
    expect(next.category?.toString()).toBe(categoryId)
    expect(next.intervalDays).toBe(180)
    expect(next.intervalKm).toBe(10000)
    const dueInDays = (new Date(next.nextDueDate as Date).getTime() - Date.now()) / DAY
    expect(dueInDays).toBeGreaterThan(179)
    expect(dueInDays).toBeLessThan(181)

    // The job reading advanced the car odometer.
    const carRow = await Car.findById(car).select('odometerKm').lean()
    expect(carRow?.odometerKm).toBe(50100)

    // Re-saving the completed job must not close the next schedule
    // nor create another one.
    const again = await updateWorkOrder(woId, oilWorkOrder(car, {
      status: bookcarsTypes.WorkOrderStatus.Completed,
      odometer: 50100,
    }))
    expect(again.status).toBe(200)
    expect(await schedulesOf(car)).toHaveLength(2)
  })

  it('a work order created already completed closes the loop once', async () => {
    const car = await makeCar('B', 49900)
    expect((await oilSchedule(car)).status).toBe(201)
    const wo = await createWorkOrder(oilWorkOrder(car, {
      status: bookcarsTypes.WorkOrderStatus.Completed,
      odometer: 50050,
    }))
    expect(wo.status).toBe(201)
    const rows = await schedulesOf(car)
    expect(rows).toHaveLength(2)
    expect(rows[0].status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
    expect(rows[1].nextDueMileage).toBe(60050)
  })

  it('an explicit schedule link wins when two categories share the type', async () => {
    const car = await makeCar('C', 49800)
    const first = await oilSchedule(car, { category: categoryId })
    const second = await oilSchedule(car, { category: category2Id, title: 'ML oil 2' })
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    const secondId = (second.body as any)._id as string

    const wo = await createWorkOrder(oilWorkOrder(car, {
      status: bookcarsTypes.WorkOrderStatus.Completed,
      odometer: 50100,
      schedule: secondId,
    }))
    expect(wo.status).toBe(201)
    expect((wo.body as any).completedScheduleId).toBe(secondId)
    const rows = await schedulesOf(car)
    expect(rows).toHaveLength(3)
    expect(rows.find((row) => row._id.toString() === secondId)?.status)
      .toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
    expect(rows.find((row) => row._id.toString() === (first.body as any)._id)?.status)
      .not.toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
  })

  it('ambiguous same-type schedules are left alone and flagged', async () => {
    const car = await makeCar('D', 49800)
    expect((await oilSchedule(car, { category: categoryId })).status).toBe(201)
    expect((await oilSchedule(car, { category: category2Id, title: 'ML oil 2' })).status).toBe(201)
    const wo = await createWorkOrder(oilWorkOrder(car, {
      status: bookcarsTypes.WorkOrderStatus.Completed,
      odometer: 50100,
    }))
    expect(wo.status).toBe(201)
    expect((wo.body as any).scheduleMatchAmbiguous).toBe(true)
    const rows = await schedulesOf(car)
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.status !== bookcarsTypes.MaintenanceScheduleStatus.Completed)).toBe(true)
  })

  it('ticking a schedule Completed rolls the next one, once', async () => {
    const car = await makeCar('E', 49800)
    const schedule = await oilSchedule(car)
    const scheduleId = (schedule.body as any)._id as string
    const body = {
      car,
      title: 'ML oil',
      type: bookcarsTypes.MaintenanceExpenseType.Oil,
      intervalDays: 180,
      intervalKm: 10000,
      lastServiceDate: iso(0),
      lastServiceMileage: 50020,
      nextDueDate: iso(10),
      nextDueMileage: 50000,
      status: bookcarsTypes.MaintenanceScheduleStatus.Completed,
    }
    const updated = await appRequest(app)
      .put(`/api/maintenance-schedules/${scheduleId}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(body)
    expect(updated.status).toBe(200)
    let rows = await schedulesOf(car)
    expect(rows).toHaveLength(2)
    expect(rows[1].nextDueMileage).toBe(60020)

    const again = await appRequest(app)
      .put(`/api/maintenance-schedules/${scheduleId}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(body)
    expect(again.status).toBe(200)
    rows = await schedulesOf(car)
    expect(rows).toHaveLength(2)
  })

  it('complete-service is idempotent and never lowers the car odometer', async () => {
    const car = await makeCar('F', 52000)
    const schedule = await oilSchedule(car)
    const scheduleId = (schedule.body as any)._id as string
    const complete = (odometerKm: number) => appRequest(app)
      .post(`/api/maintenance-schedules/${scheduleId}/complete-service`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ serviceDate: iso(0), odometerKm })
    // ODOMETER_MONOTONIC: the car already reads 52,000, so a service
    // recorded at 50,100 cannot be entered at all (409, nothing
    // rolled) - it used to complete and merely not lower the car.
    const belowFloor = await complete(50100)
    expect(belowFloor.status).toBe(409)
    expect(belowFloor.text).toContain('ODOMETER_MONOTONIC')
    expect(await schedulesOf(car)).toHaveLength(1)
    // At the current reading it completes exactly once.
    expect((await complete(52000)).status).toBe(200)
    expect((await complete(52000)).status).toBe(409)
    expect(await schedulesOf(car)).toHaveLength(2)
    const carRow = await Car.findById(car).select('odometerKm').lean()
    expect(carRow?.odometerKm).toBe(52000)
  })

  it('km due soon shows as Due in the list and the status filter', async () => {
    const car = await makeCar('G', 49500)
    const schedule = await oilSchedule(car, { nextDueDate: iso(300) })
    expect(schedule.status).toBe(201)
    const scheduleId = (schedule.body as any)._id as string
    const list = await appRequest(app)
      .get('/api/maintenance-schedules?status=due')
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(list.status).toBe(200)
    const row = (list.body.rows as any[]).find((item) => item._id === scheduleId)
    expect(row).toBeTruthy()
    expect(row.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Due)
    expect(row.dueSoonByMileage).toBe(true)
    expect(row.kmUntilDue).toBe(500)
  })

  it('handover re-check sees the handover odometer reading', async () => {
    const car = await makeCar('H', 49000)
    expect((await oilSchedule(car, { nextDueDate: iso(300) })).status).toBe(201)
    const from = new Date(Date.now() + DAY)
    const to = new Date(Date.now() + 3 * DAY)
    expect(await findBlockingScheduleForHandover(supplierId, car, from, to)).toBeNull()
    const blocking = await findBlockingScheduleForHandover(supplierId, car, from, to, undefined, 50001)
    expect(blocking).toBeTruthy()
    expect(blocking?.title).toBe('ML oil')
  })
})
