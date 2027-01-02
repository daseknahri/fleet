import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import AgencyMembership from '../src/models/AgencyMembership'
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

// 26 Dec 2026 (recurrent types) - ONE owner type list everywhere:
// the owner adds GPS once, uses it as a yearly recurrent payment
// (paid money reports as GPS, not Other, duplicate period still
// blocked) and owner work types on schedules/jobs (completion
// matches car + category, not the shared 'other' mirror). Staff
// pick types but cannot create them; cross-agency and archived
// types are refused; legacy kind/type payloads converge.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const now = new Date()
const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
// Due today, not day-5: on Jan 2 day-5 is future, the period expense is dated the due date, and the report default range (Jan 1 to now) excludes it - fixture timing, product accrual date correct.
const dueDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12)
const iso = (d: Date) => d.toISOString()

let supplier: any
let otherSupplier: any
let ownerToken: string
let accountantToken: string
let mechanicToken: string
let car: any
let car2: any
let location: any
let locationValue: any
let gpsCategory: any
let gpsObligation: any
const userIds: mongoose.Types.ObjectId[] = []
const membershipIds: mongoose.Types.ObjectId[] = []

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await User.create({
    email: `rectypes-${label}-${suffix}@test.bookcars.ma`,
    fullName: `Rec Types ${label}`,
    language: 'fr',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  } as any)
  userIds.push(row._id)
  return row
}
const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id,
    user: user._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any)
  membershipIds.push(membership._id)
  return authHelper.encryptJWT({ id: user._id.toString() })
}
const makeCar = async (name: string) => Car.create({
  name,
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

const post = (path: string, token = ownerToken) => appRequest(app).post(path).set(env.X_ACCESS_TOKEN, token)
const put = (path: string, token = ownerToken) => appRequest(app).put(path).set(env.X_ACCESS_TOKEN, token)
const get = (path: string, token = ownerToken) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, token)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  otherSupplier = await makeUser('other', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  accountantToken = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  mechanicToken = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  locationValue = await LocationValue.create({ language: 'en', value: `RecTypes ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  car = await makeCar(`RecTypes car ${suffix}`)
  car2 = await makeCar(`RecTypes car2 ${suffix}`)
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
  for (const owner of [supplier._id, otherSupplier._id]) {
    await CashMovement.deleteMany({ supplier: owner })
    await MaintenanceExpensePayment.deleteMany({ supplier: owner })
    await MaintenanceExpense.deleteMany({ supplier: owner })
    await RecurringObligation.deleteMany({ supplier: owner })
    await MaintenanceWorkOrder.deleteMany({ supplier: owner })
    await MaintenanceSchedule.deleteMany({ supplier: owner })
    await MaintenanceCategory.deleteMany({ supplier: owner })
    await CashSession.deleteMany({ supplier: owner })
  }
  await Car.deleteMany({ _id: { $in: [car._id, car2._id] } })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await AgencyMembership.deleteMany({ _id: { $in: membershipIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('recurrent owner types (one list)', () => {
  it('owner creates GPS type; yearly obligation by category only; pay lands in GPS, duplicate blocked', async () => {
    const created = await post('/api/maintenance-categories').send({ name: 'GPS' })
    expect(created.status).toBe(201)
    gpsCategory = created.body

    const obligation = await post('/api/recurring-obligations').send({
      category: gpsCategory._id,
      car: car._id.toString(),
      amount: 600,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(obligation.status).toBe(201)
    expect(obligation.body.kind).toBe('other')
    expect(obligation.body.title).toBe('GPS')
    expect(obligation.body.category?._id).toBe(gpsCategory._id)
    gpsObligation = obligation.body

    const due = await get(`/api/recurring-obligations/due?month=${monthKey}`)
    expect(due.status).toBe(200)
    const item = due.body.items.find((row: any) => row.key === `obl:${gpsObligation._id}`)
    expect(item).toBeDefined()
    expect(item.category).toBe(gpsCategory._id)
    expect(item.categoryName).toBe('GPS')

    const pay = () => post('/api/recurring-obligations/record-payment').send({
      key: item.key,
      period: item.period,
      dueDate: iso(new Date(item.dueDate)),
      amount: 600,
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: iso(new Date()),
    })
    const paid = await pay()
    expect(paid.status).toBe(201)
    expect(paid.body.expense.type).toBe('other')
    expect(String(paid.body.expense.category)).toBe(gpsCategory._id)

    const again = await pay()
    expect(again.status).toBe(409)
    expect(String(again.text)).toContain('RECURRING_PERIOD_ALREADY_PAID')
    expect(await MaintenanceExpense.countDocuments({
      supplier: supplier._id,
      recurringKey: item.key,
    })).toBe(1)

    const report = await get('/api/maintenance-expenses/report')
    expect(report.status).toBe(200)
    expect(report.body.byCategory).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'GPS', total: 600 }),
    ]))
  })

  it('paid GPS obligation: re-typing locked, legacy amount edit keeps the type', async () => {
    const tracker = await post('/api/maintenance-categories').send({ name: 'Tracker' })
    expect(tracker.status).toBe(201)
    const retyped = await put(`/api/recurring-obligations/${gpsObligation._id}`).send({
      category: tracker.body._id,
      car: car._id.toString(),
      title: 'Tracker',
      amount: 600,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(retyped.status).toBe(409)
    expect(String(retyped.text)).toContain('RECURRING_STRUCTURE_LOCKED')

    const legacyEdit = await put(`/api/recurring-obligations/${gpsObligation._id}`).send({
      kind: 'other',
      car: car._id.toString(),
      title: 'GPS',
      amount: 650,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(legacyEdit.status).toBe(200)
    expect(legacyEdit.body.amount).toBe(650)
    expect(legacyEdit.body.category?._id).toBe(gpsCategory._id)
  })

  it('system category derives the paper kind and one-per-car guard; legacy kind converges', async () => {
    const categories = await get('/api/maintenance-categories')
    const assurance = categories.body.find((row: any) => row.systemKey === 'insurance')
    const first = await post('/api/recurring-obligations').send({
      category: assurance._id,
      car: car._id.toString(),
      title: 'Assurance',
      amount: 5400,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(first.status).toBe(201)
    expect(first.body.kind).toBe('insurance')

    const second = await post('/api/recurring-obligations').send({
      kind: 'insurance',
      car: car._id.toString(),
      title: 'Assurance 2',
      amount: 5400,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(second.status).toBe(409)
    expect(String(second.text)).toContain('RECURRING_DUPLICATE_KIND')

    const vignette = await post('/api/recurring-obligations').send({
      kind: 'vignette',
      car: car._id.toString(),
      title: 'Vignette',
      amount: 700,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(vignette.status).toBe(201)
    expect(vignette.body.category?.systemKey).toBe('vignette')

    // Tax stays kind-only and repeatable (no fake Tax category).
    for (const title of ['Taxe A', 'Taxe B']) {
      const tax = await post('/api/recurring-obligations').send({
        kind: 'tax',
        title,
        amount: 100,
        frequency: 'annual',
        firstDueDate: iso(dueDay),
      })
      expect(tax.status).toBe(201)
      expect(tax.body.category).toBeUndefined()
    }
  })

  it('custom work type: schedule + job by category, completion closes that alarm only', async () => {
    const polish = await post('/api/maintenance-categories').send({ name: 'Polissage phares' })
    const deepClean = await post('/api/maintenance-categories').send({ name: 'Nettoyage profond' })
    expect(polish.status).toBe(201)
    expect(deepClean.status).toBe(201)

    const scheduleBody = (category: string, title: string) => ({
      car: car._id.toString(),
      title,
      category,
      intervalDays: 180,
      nextDueDate: iso(new Date(Date.now() + 10 * 86400000)),
    })
    const polishSchedule = await post('/api/maintenance-schedules')
      .send(scheduleBody(polish.body._id, 'Polissage phares'))
    expect(polishSchedule.status).toBe(201)
    expect(polishSchedule.body.type).toBe('other')
    expect(polishSchedule.body.category?._id).toBe(polish.body._id)

    const cleanSchedule = await post('/api/maintenance-schedules')
      .send(scheduleBody(deepClean.body._id, 'Nettoyage profond'))
    expect(cleanSchedule.status).toBe(201)

    const job = await post('/api/maintenance-work-orders').send({
      car: car._id.toString(),
      title: 'Polissage phares',
      category: polish.body._id,
      status: bookcarsTypes.WorkOrderStatus.Completed,
      scheduledStart: iso(new Date()),
      scheduledEnd: iso(new Date(Date.now() + 86400000)),
      odometer: 50100,
    })
    expect(job.status).toBe(201)
    expect(job.body.type).toBe('other')
    expect(job.body.category?._id).toBe(polish.body._id)
    expect(job.body.completedScheduleId).toBe(polishSchedule.body._id)
    expect(job.body.nextScheduleId).toBeTruthy()

    const rows = await MaintenanceSchedule.find({ supplier: supplier._id, car: car._id }).lean()
    const closed = rows.find((row) => row._id.toString() === polishSchedule.body._id)
    const next = rows.find((row) => row._id.toString() === job.body.nextScheduleId)
    const untouched = rows.find((row) => row._id.toString() === cleanSchedule.body._id)
    expect(closed?.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
    expect(next?.category?.toString()).toBe(polish.body._id)
    expect(untouched?.status).not.toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)

    // Re-saving the completed job closes nothing twice.
    const again = await put(`/api/maintenance-work-orders/${job.body._id}`).send({
      car: car._id.toString(),
      title: 'Polissage phares',
      category: polish.body._id,
      status: bookcarsTypes.WorkOrderStatus.Completed,
      scheduledStart: iso(new Date()),
      scheduledEnd: iso(new Date(Date.now() + 86400000)),
      odometer: 50100,
    })
    expect(again.status).toBe(200)
    expect(await MaintenanceSchedule.countDocuments({ supplier: supplier._id, car: car._id }))
      .toBe(rows.length)
  })

  it('staff pick existing types but cannot create them (403)', async () => {
    const forbidden = await post('/api/maintenance-categories', mechanicToken)
      .send({ name: 'Interdit' })
    expect(forbidden.status).toBe(403)
    const forbidden2 = await post('/api/maintenance-categories', accountantToken)
      .send({ name: 'Interdit 2' })
    expect(forbidden2.status).toBe(403)

    const obligation = await post('/api/recurring-obligations', accountantToken).send({
      category: gpsCategory._id,
      car: car2._id.toString(),
      title: 'GPS car2',
      amount: 600,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(obligation.status).toBe(201)

    const schedule = await post('/api/maintenance-schedules', mechanicToken).send({
      car: car2._id.toString(),
      title: 'GPS check',
      category: gpsCategory._id,
      intervalDays: 365,
      nextDueDate: iso(new Date(Date.now() + 30 * 86400000)),
    })
    expect(schedule.status).toBe(201)
  })

  it('cross-agency and archived types are refused; money category refused as work', async () => {
    const foreign = await MaintenanceCategory.create({
      supplier: otherSupplier._id,
      name: 'Foreign GPS',
    } as any)
    const obligation = await post('/api/recurring-obligations').send({
      category: foreign._id.toString(),
      title: 'Foreign',
      amount: 100,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(obligation.status).toBe(400)
    const schedule = await post('/api/maintenance-schedules').send({
      car: car._id.toString(),
      title: 'Foreign',
      category: foreign._id.toString(),
      intervalDays: 90,
      nextDueDate: iso(new Date(Date.now() + 86400000)),
    })
    expect(schedule.status).toBe(400)

    const old = await post('/api/maintenance-categories').send({ name: 'Ancien type' })
    expect(old.status).toBe(201)
    const archived = await put(`/api/maintenance-categories/${old.body._id}`)
      .send({ name: 'Ancien type', active: false })
    expect(archived.status).toBe(200)
    const archivedObligation = await post('/api/recurring-obligations').send({
      category: old.body._id,
      title: 'Ancien',
      amount: 100,
      frequency: 'annual',
      firstDueDate: iso(dueDay),
    })
    expect(archivedObligation.status).toBe(400)
    const archivedSchedule = await post('/api/maintenance-schedules').send({
      car: car._id.toString(),
      title: 'Ancien',
      category: old.body._id,
      intervalDays: 90,
      nextDueDate: iso(new Date(Date.now() + 86400000)),
    })
    expect(archivedSchedule.status).toBe(400)

    const categories = await get('/api/maintenance-categories')
    const assurance = categories.body.find((row: any) => row.systemKey === 'insurance')
    const moneySchedule = await post('/api/maintenance-schedules').send({
      car: car2._id.toString(),
      title: 'Assurance as work',
      category: assurance._id,
      intervalDays: 365,
      nextDueDate: iso(new Date(Date.now() + 86400000)),
    })
    expect(moneySchedule.status).toBe(400)
    expect(String(moneySchedule.text)).toContain('SCHEDULE_MONEY_TYPE')
    const moneyJob = await post('/api/maintenance-work-orders').send({
      car: car2._id.toString(),
      title: 'Assurance job',
      category: assurance._id,
      status: bookcarsTypes.WorkOrderStatus.Scheduled,
      scheduledStart: iso(new Date()),
      scheduledEnd: iso(new Date(Date.now() + 86400000)),
    })
    expect(moneyJob.status).toBe(400)
    expect(String(moneyJob.text)).toContain('SCHEDULE_MONEY_TYPE')
  })

  it('legacy type-only schedule converges; legacy twin still duplicates', async () => {
    const oil = await post('/api/maintenance-schedules').send({
      car: car._id.toString(),
      title: 'Vidange',
      type: 'oil',
      intervalDays: 180,
      nextDueDate: iso(new Date(Date.now() + 10 * 86400000)),
    })
    expect(oil.status).toBe(201)
    expect(oil.body.category?.systemKey).toBe('oil')

    await MaintenanceSchedule.create({
      supplier: supplier._id,
      car: car2._id,
      title: 'Legacy tyres',
      type: bookcarsTypes.MaintenanceExpenseType.Tyres,
      intervalDays: 365,
      nextDueDate: new Date(Date.now() + 10 * 86400000),
      status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming,
    } as any)
    const twin = await post('/api/maintenance-schedules').send({
      car: car2._id.toString(),
      title: 'Pneus',
      type: 'tyres',
      intervalDays: 365,
      nextDueDate: iso(new Date(Date.now() + 10 * 86400000)),
    })
    expect(twin.status).toBe(409)
  })

  it('delete guard counts obligations/work orders; archived GPS still pays its next period', async () => {
    const deleted = await appRequest(app)
      .delete(`/api/maintenance-categories/${gpsCategory._id}`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ reason: 'trying to delete GPS in use' })
    expect(deleted.status).toBe(409)
    expect(String(deleted.text)).toContain('recurring payment')

    const archived = await put(`/api/maintenance-categories/${gpsCategory._id}`)
      .send({ name: 'GPS', active: false })
    expect(archived.status).toBe(200)

    const nextYear = new Date(dueDay.getFullYear() + 1, dueDay.getMonth(), dueDay.getDate(), 12)
    const paid = await post('/api/recurring-obligations/record-payment').send({
      key: `obl:${gpsObligation._id}`,
      period: String(nextYear.getFullYear()),
      dueDate: iso(nextYear),
      amount: 650,
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: iso(new Date()),
    })
    expect(paid.status).toBe(201)
    expect(String(paid.body.expense.category)).toBe(gpsCategory._id)
  })
})
