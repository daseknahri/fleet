import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import Car from '../src/models/Car'
import CashMovement from '../src/models/CashMovement'
import CashSession from '../src/models/CashSession'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import MaintenanceCategory from '../src/models/MaintenanceCategory'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import MaintenanceWorkOrder from '../src/models/MaintenanceWorkOrder'
import RecurringObligation from '../src/models/RecurringObligation'
import User from '../src/models/User'

// 26 Dec 2026 audit - one-category coherence gaps: cross-door
// double-count warning keys on category identity (GPS/rent, not only
// the four paper kinds), accounting/bank/agents refused as recurrent
// work, category twins folded server-side, archived type still
// records the cost of existing work, legacy period expense gains
// its type on top-up.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const now = new Date()
const dueDay = new Date(now.getFullYear(), now.getMonth(), 5, 12)
const iso = (d: Date) => d.toISOString()

let supplier: any
let ownerToken: string
let car: any
let location: any
let locationValue: any
const userIds: mongoose.Types.ObjectId[] = []

const post = (path: string) => appRequest(app).post(path).set(env.X_ACCESS_TOKEN, ownerToken)
const put = (path: string) => appRequest(app).put(path).set(env.X_ACCESS_TOKEN, ownerToken)
const get = (path: string) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, ownerToken)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await User.create({
    email: `maintaudit-owner-${suffix}@test.bookcars.ma`,
    fullName: 'Maint Audit Owner',
    language: 'fr',
    type: bookcarsTypes.UserType.Supplier,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  } as any)
  userIds.push(supplier._id)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  locationValue = await LocationValue.create({ language: 'en', value: `MaintAudit ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  car = await Car.create({
    name: `MaintAudit car ${suffix}`,
    supplier: supplier._id,
    minimumAge: 21,
    locations: [location._id],
    dailyPrice: 100,
    deposit: 0,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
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
    rating: 5,
    blockOnPay: true,
    odometerKm: 50000,
  } as any)
  await CashSession.create({
    supplier: supplier._id,
    account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(),
    openedAt: new Date(),
    openingBalance: 100000,
    status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await MaintenanceWorkOrder.deleteMany({ supplier: supplier._id })
  await MaintenanceSchedule.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Car.deleteMany({ _id: car._id })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('maintenance one-category coherence audit', () => {
  it('GPS bill beside a GPS recurrent payment warns, confirm records', async () => {
    const gps = await post('/api/maintenance-categories').send({ name: 'GPS' })
    expect(gps.status).toBe(201)
    const obligation = await post('/api/recurring-obligations').send({
      category: gps.body._id,
      car: car._id.toString(),
      amount: 600,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(obligation.status).toBe(201)

    const bill = {
      car: car._id.toString(),
      category: gps.body._id,
      date: iso(new Date()),
      amount: 600,
      vendor: 'GPS vendor',
      note: '',
    }
    const warned = await post('/api/maintenance-expenses').send(bill)
    expect(warned.status).toBe(409)
    expect(String(warned.text)).toContain('NATURAL_DUPLICATE_SUSPECTED')
    expect(String(warned.text)).toContain('GPS')

    const confirmed = await post('/api/maintenance-expenses')
      .send({ ...bill, confirmDuplicate: true })
    expect(confirmed.status).toBe(201)
    expect(String(confirmed.body.category?._id || confirmed.body.category)).toBe(gps.body._id)
  })

  it('agency rent bill beside an agency rent recurrent payment warns', async () => {
    const categories = await get('/api/maintenance-categories')
    const rent = categories.body.find((row: any) => row.systemKey === 'rent')
    expect(rent).toBeDefined()
    const obligation = await post('/api/recurring-obligations').send({
      category: rent._id,
      title: 'Rent',
      amount: 3000,
      frequency: 'monthly',
      firstDueDate: iso(dueDay),
    })
    expect(obligation.status).toBe(201)
    expect(obligation.body.kind).toBe('other')

    const warned = await post('/api/maintenance-expenses').send({
      category: rent._id,
      date: iso(new Date()),
      amount: 3000,
      vendor: 'Landlord',
      note: '',
    })
    expect(warned.status).toBe(409)
    expect(String(warned.text)).toContain('NATURAL_DUPLICATE_SUSPECTED')
  })

  it('accounting is recurrent money: schedule and garage job refuse it', async () => {
    const categories = await get('/api/maintenance-categories')
    const accounting = categories.body.find((row: any) => row.systemKey === 'accounting')
    const schedule = await post('/api/maintenance-schedules').send({
      car: car._id.toString(),
      title: 'Accounting',
      category: accounting._id,
      intervalDays: 30,
      nextDueDate: iso(dueDay),
    })
    expect(schedule.status).toBe(400)
    expect(String(schedule.text)).toContain('SCHEDULE_MONEY_TYPE')

    const job = await post('/api/maintenance-work-orders').send({
      car: car._id.toString(),
      title: 'Accounting',
      category: accounting._id,
      status: bookcarsTypes.WorkOrderStatus.Scheduled,
      scheduledStart: iso(dueDay),
      scheduledEnd: iso(new Date(dueDay.getTime() + 86400000)),
    })
    expect(job.status).toBe(400)
    expect(String(job.text)).toContain('SCHEDULE_MONEY_TYPE')
  })

  it('category twins fold server-side (spaces and Arabic)', async () => {
    const first = await post('/api/maintenance-categories').send({ name: 'GPS tracker' })
    expect(first.status).toBe(201)
    const twin = await post('/api/maintenance-categories').send({ name: 'gps  tracker' })
    expect(twin.status).toBe(409)

    const arabic = await post('/api/maintenance-categories').send({ name: 'صيانة' })
    expect(arabic.status).toBe(201)
    const arabicTwin = await post('/api/maintenance-categories').send({ name: 'صيانه' })
    expect(arabicTwin.status).toBe(409)
  })

  it('archived type: new bill refused, cost of existing job records', async () => {
    const polish = await post('/api/maintenance-categories').send({ name: 'Polissage' })
    expect(polish.status).toBe(201)
    const job = await post('/api/maintenance-work-orders').send({
      car: car._id.toString(),
      title: 'Polissage',
      category: polish.body._id,
      status: bookcarsTypes.WorkOrderStatus.InProgress,
      scheduledStart: iso(dueDay),
      scheduledEnd: iso(new Date(dueDay.getTime() + 86400000)),
    })
    expect(job.status).toBe(201)

    const archived = await put(`/api/maintenance-categories/${polish.body._id}`)
      .send({ name: 'Polissage', active: false })
    expect(archived.status).toBe(200)

    const plain = await post('/api/maintenance-expenses').send({
      car: car._id.toString(),
      category: polish.body._id,
      date: iso(new Date()),
      amount: 200,
      vendor: 'Garage',
      note: '',
    })
    expect(plain.status).toBe(400)
    expect(String(plain.text)).toContain('CATEGORY_NOT_AVAILABLE')

    const cost = await post('/api/maintenance-expenses').send({
      car: car._id.toString(),
      workOrder: job.body._id,
      category: polish.body._id,
      date: iso(new Date()),
      amount: 200,
      vendor: 'Garage',
      note: '',
    })
    expect(cost.status).toBe(201)
    expect(String(cost.body.category?._id || cost.body.category)).toBe(polish.body._id)
  })

  it('legacy category-less period expense gains the GPS type on top-up', async () => {
    const gps = await MaintenanceCategory.findOne({ supplier: supplier._id, name: 'GPS' })
    const obligation = await RecurringObligation.findOne({
      supplier: supplier._id,
      category: gps?._id,
    })
    expect(obligation).toBeDefined()
    const period = `${now.getFullYear()}`
    const legacy = await MaintenanceExpense.create({
      supplier: supplier._id,
      car: car._id,
      date: dueDay,
      type: bookcarsTypes.MaintenanceExpenseType.Other,
      amount: 600,
      paidAmount: 0,
      vendor: 'GPS vendor',
      note: 'GPS legacy',
      recurringKey: `obl:${obligation?._id.toString()}`,
      recurringPeriod: period,
      recurringObligation: obligation?._id,
    } as any)
    expect(legacy.category).toBeUndefined()

    const paid = await post('/api/recurring-obligations/record-payment').send({
      key: `obl:${obligation?._id.toString()}`,
      period,
      dueDate: iso(dueDay),
      amount: 100,
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: iso(new Date()),
    })
    expect(paid.status).toBe(201)
    const after = await MaintenanceExpense.findById(legacy._id).lean()
    expect(String(after?.category)).toBe(String(gps?._id))
  })
})
