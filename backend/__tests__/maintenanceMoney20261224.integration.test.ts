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
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import MaintenanceScheduleAudit from '../src/models/MaintenanceScheduleAudit'
import User from '../src/models/User'

// 24 Dec 2026 Track B — maintenance expense money integrity:
// card/other payments leave a bank-journal trace, paid expenses
// cannot be deleted or edited below paid, a wrong payment reverses
// with a compensating movement, and schedule delete is
// Owner/Manager only with a reason + audit snapshot.

const rand = () => Math.random().toString(36).slice(2)
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  values: [] as mongoose.Types.ObjectId[],
  expenses: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
  sessions: [] as mongoose.Types.ObjectId[],
  schedules: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
}
let adminToken: string
let supplierId: string
let expenseId: string
let mechanicToken: string
let cardPaymentId: string

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const admin = await User.create({
    fullName: 'maint-money-admin', email: `maint-money-admin-${rand()}@test.bookcars.ma`, language: 'en',
    type: bookcarsTypes.UserType.Admin, active: true, verified: true, blacklisted: false,
  })
  ids.users.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })

  const supplier = await User.create({
    email: `maint-money-supplier-${rand()}@test.bookcars.ma`, fullName: 'Maint Money Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  supplierId = supplier._id.toString()
  ids.users.push(supplier._id)

  const mechanic = await User.create({
    email: `maint-money-mechanic-${rand()}@test.bookcars.ma`, fullName: 'Maint Money Mechanic',
    language: 'en', type: bookcarsTypes.UserType.Staff,
    active: true, verified: true, blacklisted: false,
  })
  ids.users.push(mechanic._id)
  mechanicToken = await authHelper.encryptJWT({ id: mechanic._id.toString() })
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: mechanic._id,
    role: bookcarsTypes.AgencyRole.Mechanic, status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  ids.memberships.push(membership._id)

  const expense = await MaintenanceExpense.create({
    supplier: supplier._id, date: new Date(),
    type: bookcarsTypes.MaintenanceExpenseType.Maintenance,
    amount: 500, vendor: 'Maint Money Garage',
  })
  ids.expenses.push(expense._id)
  expenseId = expense._id.toString()
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplierId })
  await MaintenanceExpensePayment.deleteMany({ _id: { $in: ids.payments } })
  await CashSession.deleteMany({ _id: { $in: ids.sessions } })
  await MaintenanceScheduleAudit.deleteMany({ schedule: { $in: ids.schedules } })
  await MaintenanceSchedule.deleteMany({ _id: { $in: ids.schedules } })
  await MaintenanceExpense.deleteMany({ _id: { $in: ids.expenses } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.values } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('maintenance expense money integrity (Track B)', () => {
  const recordPayment = (method: bookcarsTypes.RentalPaymentMethod, amount: number) => appRequest(app)
    .post(`/api/maintenance-expenses/${expenseId}/payments`)
    .set(env.X_ACCESS_TOKEN, adminToken)
    .send({ date: new Date().toISOString(), amount, method })

  test('a card payment with no bank session waits in the unlinked list, then links to the bank session', async () => {
    const res = await recordPayment(bookcarsTypes.RentalPaymentMethod.Card, 100)
    expect(res.status).toBe(201)
    cardPaymentId = res.body.payment._id as string
    ids.payments.push(new mongoose.Types.ObjectId(cardPaymentId))
    expect(res.body.payment.bankMovement ?? null).toBeNull()

    const unlinked = await appRequest(app)
      .get('/api/maintenance-expenses/unlinked-payments')
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(unlinked.status).toBe(200)
    expect(unlinked.body.some((row: { _id: string }) => row._id === cardPaymentId)).toBe(true)

    const session = await appRequest(app)
      .post('/api/cash/sessions')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ account: bookcarsTypes.CashAccountType.Bank, supplier: supplierId })
    expect(session.status).toBe(201)
    ids.sessions.push(new mongoose.Types.ObjectId(session.body._id))

    const link = await appRequest(app)
      .post(`/api/maintenance-expenses/${expenseId}/payments/${cardPaymentId}/link-bank-session`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ bankSessionId: session.body._id })
    expect(link.status).toBe(200)
    expect(link.body.movement.direction).toBe(bookcarsTypes.CashMovementDirection.Out)
    expect(link.body.movement.account).toBe(bookcarsTypes.CashAccountType.Bank)

    const after = await appRequest(app)
      .get('/api/maintenance-expenses/unlinked-payments')
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(after.body.some((row: { _id: string }) => row._id === cardPaymentId)).toBe(false)
  })

  test('an other-method payment posts a bank Out at record time', async () => {
    const res = await recordPayment(bookcarsTypes.RentalPaymentMethod.Other, 50)
    expect(res.status).toBe(201)
    ids.payments.push(new mongoose.Types.ObjectId(res.body.payment._id))
    expect(res.body.payment.bankMovement).toBeTruthy()
    const movement = await CashMovement.findById(res.body.payment.bankMovement)
    expect(movement?.direction).toBe(bookcarsTypes.CashMovementDirection.Out)
    expect(movement?.account).toBe(bookcarsTypes.CashAccountType.Bank)
    expect(res.body.expense.paidAmount).toBe(150)
  })

  test('editing the amount below already-paid is blocked plainly', async () => {
    const res = await appRequest(app)
      .put(`/api/maintenance-expenses/${expenseId}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        date: new Date().toISOString(), type: bookcarsTypes.MaintenanceExpenseType.Maintenance,
        amount: 100, vendor: 'Maint Money Garage', reason: 'trying to shrink the bill',
      })
    expect(res.status).toBe(409)
    expect(res.text).toContain('EXPENSE_AMOUNT_BELOW_PAID')
  })

  test('changing a money field with payments requires a reason, then succeeds with one', async () => {
    const noReason = await appRequest(app)
      .put(`/api/maintenance-expenses/${expenseId}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        date: new Date().toISOString(), type: bookcarsTypes.MaintenanceExpenseType.Maintenance,
        amount: 600, vendor: 'Maint Money Garage',
      })
    expect(noReason.status).toBe(400)
    expect(noReason.text).toContain('EXPENSE_EDIT_REASON_REQUIRED')

    const withReason = await appRequest(app)
      .put(`/api/maintenance-expenses/${expenseId}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        date: new Date().toISOString(), type: bookcarsTypes.MaintenanceExpenseType.Maintenance,
        amount: 600, vendor: 'Maint Money Garage', reason: 'garage corrected the bill',
      })
    expect(withReason.status).toBe(200)
    expect(withReason.body.amount).toBe(600)
    expect(withReason.body.paidAmount).toBe(150)
  })

  test('deleting a paid expense is blocked with a coded plain refusal', async () => {
    const res = await appRequest(app)
      .delete(`/api/maintenance-expenses/${expenseId}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ reason: 'entered by mistake' })
    expect(res.status).toBe(409)
    expect(res.text).toContain('EXPENSE_HAS_PAYMENTS')
    expect(await MaintenanceExpense.findById(expenseId)).toBeTruthy()
  })

  test('reversing a payment nets the journal, recomputes paid, and replays idempotently', async () => {
    const noReason = await appRequest(app)
      .post(`/api/maintenance-expenses/${expenseId}/payments/${cardPaymentId}/reverse`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({})
    expect(noReason.status).toBe(400)
    expect(noReason.text).toContain('EXPENSE_REVERSAL_REASON_REQUIRED')

    const res = await appRequest(app)
      .post(`/api/maintenance-expenses/${expenseId}/payments/${cardPaymentId}/reverse`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ reason: 'card payment was a duplicate' })
    expect(res.status).toBe(200)
    expect(res.body.payment.reversedAt).toBeTruthy()
    expect(res.body.expense.paidAmount).toBe(50)
    expect(res.body.movement.direction).toBe(bookcarsTypes.CashMovementDirection.In)
    expect(res.body.movement.amount).toBe(100)

    const replay = await appRequest(app)
      .post(`/api/maintenance-expenses/${expenseId}/payments/${cardPaymentId}/reverse`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ reason: 'card payment was a duplicate' })
    expect(replay.status).toBe(200)
    const ins = await CashMovement.countDocuments({
      expensePayment: cardPaymentId, direction: bookcarsTypes.CashMovementDirection.In,
    })
    expect(ins).toBe(1)
  })

  test('schedule delete is Owner/Manager only, with reason and audit snapshot', async () => {
    const value = await new LocationValue({ language: 'en', value: `Maint money location ${rand()}` }).save()
    ids.values.push(value._id)
    const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
    ids.locations.push(location._id)
    const car = await new Car({
      name: 'Maint money car', supplier: supplierId, minimumAge: 21, locations: [location._id],
      dailyPrice: 100, deposit: 500, available: true, type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic, aircon: true, seats: 5, doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
      amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
      additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
    }).save()
    ids.cars.push(car._id)
    const schedule = await MaintenanceSchedule.create({
      supplier: supplierId, car: car._id, type: bookcarsTypes.MaintenanceExpenseType.Oil,
      title: 'Oil service', nextDueDate: new Date(Date.now() - 86400000), intervalDays: 90,
      status: bookcarsTypes.MaintenanceScheduleStatus.Overdue,
    })
    ids.schedules.push(schedule._id)

    const mechanicDelete = await appRequest(app)
      .delete(`/api/maintenance-schedules/${schedule._id.toString()}?supplier=${supplierId}`)
      .set(env.X_ACCESS_TOKEN, mechanicToken)
      .send({ reason: 'mechanic trying to unblock the car' })
    expect(mechanicDelete.status).toBe(403)
    expect(mechanicDelete.text).toContain('SCHEDULE_DELETE_FORBIDDEN')
    expect(await MaintenanceSchedule.findById(schedule._id)).toBeTruthy()

    const noReason = await appRequest(app)
      .delete(`/api/maintenance-schedules/${schedule._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({})
    expect(noReason.status).toBe(400)

    const ownerDelete = await appRequest(app)
      .delete(`/api/maintenance-schedules/${schedule._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ reason: 'car sold, schedule no longer needed' })
    expect(ownerDelete.status).toBe(200)
    expect(await MaintenanceSchedule.findById(schedule._id)).toBeNull()
    const audit = await MaintenanceScheduleAudit.findOne({ schedule: schedule._id })
    expect(audit?.reason).toBe('car sold, schedule no longer needed')
    expect(audit?.changes?.some((change) => change.field === 'title' && change.before === 'Oil service')).toBe(true)
  })
})
