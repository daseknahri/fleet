import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import AgencyMembership from '../src/models/AgencyMembership'
import Booking from '../src/models/Booking'
import Car from '../src/models/Car'
import CashMovement from '../src/models/CashMovement'
import CashSession from '../src/models/CashSession'
import ClientCredit from '../src/models/ClientCredit'
import ContractCharge from '../src/models/ContractCharge'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpenseAudit from '../src/models/MaintenanceExpenseAudit'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import MaintenanceScheduleAudit from '../src/models/MaintenanceScheduleAudit'
import RecurringObligation from '../src/models/RecurringObligation'
import RentalPayment from '../src/models/RentalPayment'
import User from '../src/models/User'

// 25 Dec 2026 (maint money/dup) — P0/P1 backend hardening:
// unpaid expense is not paid (paidAmount 0, legacy null = 0 +
// untracked), rent refund counts in cash-flow + reports, expense
// create idempotency, client-credit stable key + duplicate-before-
// caps + Counter pending refund, Mechanic cannot API-pay recurring,
// schedule money types refused, damage release cancels the approved
// auto charge, natural-duplicate soft warnings (cross-door papers,
// expense payment, manual movement) with confirm bypass.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const now = new Date()
const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
const monthStart = `${monthKey}-01`
const monthEndDate = new Date(now.getFullYear(), now.getMonth() + 1, 0)
const monthEnd = `${monthKey}-${String(monthEndDate.getDate()).padStart(2, '0')}`
const dueDay = new Date(now.getFullYear(), now.getMonth(), 5, 12)
const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12)

let supplier: any
let token: string
let mechanicToken: string
let counterToken: string
let client: any
let car: any
let plainCar: any
let location: any
let locationValue: any
let cashSession: any
let booking: any
let creditBooking: any
const cleanup = { users: [] as mongoose.Types.ObjectId[], cars: [] as mongoose.Types.ObjectId[], bookings: [] as mongoose.Types.ObjectId[] }

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const user = await User.create({
    email: `maintdup-${label}-${suffix}@test.bookcars.ma`, fullName: `MaintDup ${label}`,
    language: 'en', type, active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  cleanup.users.push(user._id)
  return user
}

const makeCar = async (name: string, extra: Record<string, unknown> = {}) => {
  const created = await Car.create({
    name, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 0, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    ...extra,
  } as any)
  cleanup.cars.push(created._id)
  return created
}

const makeBooking = async (extra: Record<string, unknown> = {}) => {
  const created = await Booking.create({
    supplier: supplier._id, car: plainCar._id, driver: client._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(now.getTime() - 86400000), to: new Date(now.getTime() + 2 * 86400000),
    status: bookcarsTypes.BookingStatus.Reserved, price: 1000,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    financialSnapshot: { rentalTotal: 1000, baseCurrency: env.BASE_CURRENCY.toUpperCase() },
    ...extra,
  } as any)
  cleanup.bookings.push(created._id)
  return created
}

const cashflow = async () => {
  const res = await appRequest(app)
    .get(`/api/recurring-obligations/cashflow?month=${monthKey}`)
    .set(env.X_ACCESS_TOKEN, token)
  expect(res.status).toBe(200)
  return res.body
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  await MaintenanceExpense.ensureIndexes()
  supplier = await makeUser('supplier', bookcarsTypes.UserType.Supplier)
  token = await authHelper.encryptJWT({ id: supplier._id.toString() })
  client = await makeUser('client', bookcarsTypes.UserType.User)
  const mechanic = await makeUser('mechanic', bookcarsTypes.UserType.Staff)
  mechanicToken = await authHelper.encryptJWT({ id: mechanic._id.toString() })
  await AgencyMembership.create({
    supplier: supplier._id, user: mechanic._id,
    role: bookcarsTypes.AgencyRole.Mechanic, status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  const counter = await makeUser('counter', bookcarsTypes.UserType.Staff)
  counterToken = await authHelper.encryptJWT({ id: counter._id.toString() })
  await AgencyMembership.create({
    supplier: supplier._id, user: counter._id,
    role: bookcarsTypes.AgencyRole.CounterAgent, status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  locationValue = await LocationValue.create({ language: 'en', value: `MaintDup ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  car = await makeCar(`MaintDup loan car ${suffix}`, {
    financing: {
      type: bookcarsTypes.CarFinancingType.Credit,
      purchasePrice: 120000, downPayment: 20000, instalmentAmount: 2000,
      durationMonths: 48, firstDueDate: dueDay, lender: 'Test Bank',
    },
  })
  plainCar = await makeCar(`MaintDup plain car ${suffix}`)
  cashSession = await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(now.getTime() - 3600000),
    openingBalance: 10000, status: bookcarsTypes.CashSessionStatus.Open,
  })
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(now.getTime() - 3600000),
    openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
  })
  booking = await makeBooking()
  creditBooking = await makeBooking({ car: car._id })
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpenseAudit.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await MaintenanceScheduleAudit.deleteMany({ supplier: supplier._id })
  await MaintenanceSchedule.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await RentalPayment.deleteMany({ supplier: supplier._id })
  await ContractCharge.deleteMany({ supplier: supplier._id })
  await ClientCredit.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await AgencyMembership.deleteMany({ supplier: supplier._id })
  await Booking.deleteMany({ _id: { $in: cleanup.bookings } })
  await Car.deleteMany({ _id: { $in: cleanup.cars } })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await User.deleteMany({ _id: { $in: cleanup.users } })
  await databaseHelper.close()
})

describe('maint money + duplicate hardening', () => {
  it('P0: unpaid oil 300 is paidAmount 0 and cash-flow net 0; legacy null is untracked only', async () => {
    const created = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        car: plainCar._id.toString(), date: todayNoon.toISOString(),
        type: bookcarsTypes.MaintenanceExpenseType.Oil, amount: 300, vendor: 'Oil Garage',
        idempotencyKey: `oil-unpaid-${suffix}`,
      })
    expect(created.status).toBe(201)
    expect(created.body.paidAmount).toBe(0)
    expect(created.body.paymentStatus).toBe(bookcarsTypes.MaintenanceExpensePaymentStatus.Unpaid)
    expect(created.body.idempotencyKey).toBeUndefined()

    let cf = await cashflow()
    expect(cf.outs.total).toBe(0)
    expect(cf.net).toBe(0)
    expect(cf.untrackedOuts).toBe(0)
    expect(cf.untrackedCount).toBe(0)

    // Legacy row: no paidAmount at all (pre-fix plain create shape).
    await MaintenanceExpense.create({
      supplier: supplier._id, car: plainCar._id, date: todayNoon,
      type: bookcarsTypes.MaintenanceExpenseType.Repair, amount: 120, vendor: 'Legacy Garage',
    })
    cf = await cashflow()
    expect(cf.outs.total).toBe(0)
    expect(cf.net).toBe(0)
    expect(cf.untrackedOuts).toBe(120)
    expect(cf.untrackedCount).toBe(1)
  })

  it('P0: unpaid loan bill does not cover the instalment; cross-door warning first', async () => {
    const payload = {
      car: car._id.toString(), date: todayNoon.toISOString(),
      type: bookcarsTypes.MaintenanceExpenseType.LoanPayment, amount: 2000, vendor: 'Test Bank',
      idempotencyKey: `loan-unpaid-${suffix}`,
    }
    const warned = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(warned.status).toBe(409)
    expect(String(warned.text)).toContain('NATURAL_DUPLICATE_SUSPECTED')
    expect(await MaintenanceExpense.countDocuments({ supplier: supplier._id, type: bookcarsTypes.MaintenanceExpenseType.LoanPayment })).toBe(0)

    const confirmed = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ ...payload, confirmDuplicate: true })
    expect(confirmed.status).toBe(201)
    expect(confirmed.body.paidAmount).toBe(0)

    const due = await appRequest(app)
      .get(`/api/recurring-obligations/due?month=${monthKey}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(due.status).toBe(200)
    const loan = due.body.items.find((i: any) => i.key === `loan:${car._id.toString()}`)
    expect(loan).toBeDefined()
    expect(loan.paidAmount).toBe(0)
    expect(loan.remainingAmount).toBe(2000)
    expect(loan.status).not.toBe('paid')

    const cf = await cashflow()
    expect(cf.outs.loan).toBe(0)
    expect(cf.net).toBe(0)
  })

  it('P0: collect 1000 refund 200 — cash-flow + report income 800, refunded 200, Adjustment legs not double-counted', async () => {
    const collect = await appRequest(app)
      .post('/api/rental-payments')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        booking: booking._id.toString(), date: now.toISOString(), amount: 1000,
        currency: env.BASE_CURRENCY.toUpperCase(), method: bookcarsTypes.RentalPaymentMethod.Cash,
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
        direction: bookcarsTypes.RentalPaymentDirection.Credit,
        idempotencyKey: `rent-collect-${suffix}`,
      })
    expect(collect.status).toBe(201)

    const refund = await appRequest(app)
      .post('/api/rental-payments')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        booking: booking._id.toString(), date: now.toISOString(), amount: 200,
        currency: env.BASE_CURRENCY.toUpperCase(), method: bookcarsTypes.RentalPaymentMethod.Cash,
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
        direction: bookcarsTypes.RentalPaymentDirection.Debit,
        reason: 'Client refund test',
        idempotencyKey: `rent-refund-${suffix}`,
      })
    expect(refund.status).toBe(201)
    expect(refund.body.source).toBe(bookcarsTypes.RentalPaymentSource.Manual)

    let cf = await cashflow()
    expect(cf.rentIncome).toBe(800)
    expect(cf.income).toBe(800)
    expect(cf.rentRefunded).toBe(200)
    expect(cf.net).toBe(800)

    const summary = await appRequest(app)
      .get(`/api/reports/summary?from=${monthStart}&to=${monthEnd}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(summary.status).toBe(200)
    expect(summary.body.metrics.revenueCollected).toBe(800)
    expect(summary.body.metrics.rentRefunded).toBe(200)
    expect(summary.body.metrics.paidExpenses).toBe(0)
    expect(summary.body.metrics.untrackedExpenses).toBe(1)
    expect(summary.body.metrics.untrackedExpenseAmount).toBe(120)
    expect(summary.body.metrics.estimatedMargin).toBe(800)

    // Legacy Adjustment rent debit (pre-fix manual refund shape)
    // counts too; breakdown deposit carry legs stay excluded.
    const base = {
      supplier: supplier._id, booking: booking._id, date: now,
      currency: env.BASE_CURRENCY.toUpperCase(), method: bookcarsTypes.RentalPaymentMethod.Other,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }
    await RentalPayment.create({
      ...base, amount: 50, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      idempotencyKey: `legacy-adj-refund-${suffix}`,
    } as any)
    await RentalPayment.create({
      ...base, amount: 500, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      idempotencyKey: `carry-out-${suffix}`,
    } as any)
    await RentalPayment.create({
      ...base, amount: 500, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      idempotencyKey: `carry-in-${suffix}`,
    } as any)
    cf = await cashflow()
    expect(cf.rentIncome).toBe(750)
    expect(cf.rentRefunded).toBe(250)
    expect(cf.depositsExcluded).toBe(0)
    expect(cf.income).toBe(750)
  })

  it('P0: expense create idempotency — replay 200 duplicate:true, mismatch plain 409, header key works', async () => {
    const body = {
      car: plainCar._id.toString(), date: todayNoon.toISOString(),
      type: bookcarsTypes.MaintenanceExpenseType.Repair, amount: 300, vendor: 'Dup Garage',
      idempotencyKey: `exp-dup-${suffix}`,
    }
    const first = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send(body)
    expect(first.status).toBe(201)

    const replay = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send(body)
    expect(replay.status).toBe(200)
    expect(replay.body._id).toBe(first.body._id)
    expect(replay.body.duplicate).toBe(true)
    expect(replay.body.message).toContain('Already recorded')
    expect(await MaintenanceExpense.countDocuments({ supplier: supplier._id, vendor: 'Dup Garage' })).toBe(1)

    const mismatch = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ ...body, amount: 301 })
    expect(mismatch.status).toBe(409)
    expect(String(mismatch.text)).toContain('EXPENSE_IDEMPOTENCY_MISMATCH')
    expect(String(mismatch.text)).toContain('Already recorded — nothing recorded twice')
    expect(await MaintenanceExpense.countDocuments({ supplier: supplier._id, vendor: 'Dup Garage' })).toBe(1)

    const headerBody = {
      car: plainCar._id.toString(), date: todayNoon.toISOString(),
      type: bookcarsTypes.MaintenanceExpenseType.Cleaning, amount: 80, vendor: 'Header Wash',
    }
    const viaHeader = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .set('Idempotency-Key', `exp-header-${suffix}`)
      .send(headerBody)
    expect(viaHeader.status).toBe(201)
    const viaField = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ ...headerBody, idempotencyKey: `exp-header-${suffix}` })
    expect(viaField.status).toBe(200)
    expect(viaField.body._id).toBe(viaHeader.body._id)
    expect(viaField.body.duplicate).toBe(true)
  })

  it('schedule money types refused via API; schedule-complete deterministic expense key replays', async () => {
    for (const type of [bookcarsTypes.MaintenanceExpenseType.Insurance, bookcarsTypes.MaintenanceExpenseType.LoanPayment]) {
      const refused = await appRequest(app)
        .post('/api/maintenance-schedules')
        .set(env.X_ACCESS_TOKEN, token)
        .send({
          car: plainCar._id.toString(), title: 'Paper schedule', type,
          intervalDays: 30, nextDueDate: todayNoon.toISOString(),
        })
      expect(refused.status).toBe(400)
      expect(String(refused.text)).toContain('SCHEDULE_MONEY_TYPE')
    }

    const schedule = await appRequest(app)
      .post('/api/maintenance-schedules')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        car: plainCar._id.toString(), title: 'Oil service',
        type: bookcarsTypes.MaintenanceExpenseType.Oil,
        intervalDays: 90, nextDueDate: todayNoon.toISOString(),
      })
    expect(schedule.status).toBe(201)
    const completed = await appRequest(app)
      .post(`/api/maintenance-schedules/${schedule.body._id}/complete-service`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ serviceDate: todayNoon.toISOString() })
    expect(completed.status).toBe(200)

    const costBody = {
      car: plainCar._id.toString(), date: todayNoon.toISOString(),
      type: bookcarsTypes.MaintenanceExpenseType.Oil, amount: 250, vendor: '',
      idempotencyKey: `schedule-complete:${schedule.body._id}`,
    }
    const cost = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send(costBody)
    expect(cost.status).toBe(201)
    const costReplay = await appRequest(app)
      .post('/api/maintenance-expenses')
      .set(env.X_ACCESS_TOKEN, token)
      .send(costBody)
    expect(costReplay.status).toBe(200)
    expect(costReplay.body._id).toBe(cost.body._id)
    expect(costReplay.body.duplicate).toBe(true)
  })

  it('expense payment natural-duplicate warning; confirmed partials still record', async () => {
    const expense = await MaintenanceExpense.findOne({ supplier: supplier._id, vendor: 'Dup Garage' }).lean()
    expect(expense).toBeTruthy()
    const pay = (key: string, method: bookcarsTypes.RentalPaymentMethod, extra: Record<string, unknown> = {}) => appRequest(app)
      .post(`/api/maintenance-expenses/${expense!._id.toString()}/payments`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ date: now.toISOString(), amount: 100, method, idempotencyKey: key, ...extra })

    const first = await pay(`pay-one-${suffix}`, bookcarsTypes.RentalPaymentMethod.Cash)
    expect(first.status).toBe(201)
    expect(first.body.expense.paidAmount).toBe(100)

    const suspected = await pay(`pay-two-${suffix}`, bookcarsTypes.RentalPaymentMethod.Cash)
    expect(suspected.status).toBe(409)
    expect(String(suspected.text)).toContain('NATURAL_DUPLICATE_SUSPECTED')

    const confirmed = await pay(`pay-two-${suffix}`, bookcarsTypes.RentalPaymentMethod.Cash, { confirmDuplicate: true })
    expect(confirmed.status).toBe(201)
    expect(confirmed.body.expense.paidAmount).toBe(200)
    expect(confirmed.body.expense.paymentStatus).toBe(bookcarsTypes.MaintenanceExpensePaymentStatus.Partial)

    // Different method = no warning; third partial closes the bill.
    const third = await pay(`pay-three-${suffix}`, bookcarsTypes.RentalPaymentMethod.BankTransfer)
    expect(third.status).toBe(201)
    expect(third.body.expense.paidAmount).toBe(300)
    expect(third.body.expense.paymentStatus).toBe(bookcarsTypes.MaintenanceExpensePaymentStatus.Paid)
    expect(await MaintenanceExpensePayment.countDocuments({ expense: expense!._id })).toBe(3)
  })

  it('P1: Mechanic cannot API-pay a recurring obligation', async () => {
    const res = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, mechanicToken)
      .send({
        key: `loan:${car._id.toString()}`, period: monthKey,
        dueDate: dueDay.toISOString(), amount: 2000,
        method: bookcarsTypes.RentalPaymentMethod.BankTransfer, date: now.toISOString(),
      })
    expect(res.status).toBe(403)
    expect(await MaintenanceExpense.countDocuments({ supplier: supplier._id, recurringKey: `loan:${car._id.toString()}` })).toBe(0)
  })

  it('P1: client-credit apply needs a stable key; same-key retry duplicate:true, second partial with new key records', async () => {
    await ClientCredit.create({
      supplier: supplier._id, client: client._id, kind: 'grant', amount: 1000,
      currency: env.BASE_CURRENCY.toUpperCase(), reason: 'Test grant',
      idempotencyKey: `grant-${suffix}`,
    })
    const noKey = await appRequest(app)
      .post('/api/client-credits/apply')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ booking: creditBooking._id.toString(), amount: 300 })
    expect(noKey.status).toBe(400)

    const applied = await appRequest(app)
      .post('/api/client-credits/apply')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ booking: creditBooking._id.toString(), amount: 300, idempotencyKey: `credit-apply-one-${suffix}` })
    expect(applied.status).toBe(200)
    expect(applied.body.applied).toBe(300)
    expect(applied.body.balance).toBe(700)

    const retry = await appRequest(app)
      .post('/api/client-credits/apply')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ booking: creditBooking._id.toString(), amount: 300, idempotencyKey: `credit-apply-one-${suffix}` })
    expect(retry.status).toBe(200)
    expect(retry.body.duplicate).toBe(true)
    expect(retry.body.applied).toBe(300)
    expect(retry.body.balance).toBe(700)
    expect(await ClientCredit.countDocuments({ supplier: supplier._id, kind: 'apply' })).toBe(1)
    expect(await RentalPayment.countDocuments({
      supplier: supplier._id, booking: creditBooking._id,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    })).toBe(1)

    const second = await appRequest(app)
      .post('/api/client-credits/apply')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ booking: creditBooking._id.toString(), amount: 300, idempotencyKey: `credit-apply-two-${suffix}` })
    expect(second.status).toBe(200)
    expect(second.body.applied).toBe(300)
    expect(second.body.balance).toBe(400)

    // Adjustment credit-apply legs never add income a second time.
    const cf = await cashflow()
    expect(cf.rentIncome).toBe(750)
    expect(cf.income).toBe(750)
  })

  it('P1: Counter credit refund journal Out stays pending until ManageCash confirms', async () => {
    const refunded = await appRequest(app)
      .post('/api/client-credits/refund')
      .set(env.X_ACCESS_TOKEN, counterToken)
      .send({
        client: client._id.toString(), amount: 100, reason: 'Counter refund test',
        method: bookcarsTypes.RentalPaymentMethod.Cash,
        idempotencyKey: `credit-refund-one-${suffix}`,
      })
    expect(refunded.status).toBe(200)
    expect(refunded.body.refunded).toBe(100)
    expect(refunded.body.journalLinked).toBe(true)
    expect(refunded.body.journalPending).toBe(true)

    const movements = await CashMovement.find({
      supplier: supplier._id, source: bookcarsTypes.CashMovementSource.Adjustment,
      direction: bookcarsTypes.CashMovementDirection.Out, amount: 100,
    }).lean()
    expect(movements).toHaveLength(1)
    expect(movements[0].status).toBe('pending')

    const retry = await appRequest(app)
      .post('/api/client-credits/refund')
      .set(env.X_ACCESS_TOKEN, counterToken)
      .send({
        client: client._id.toString(), amount: 100, reason: 'Counter refund test',
        method: bookcarsTypes.RentalPaymentMethod.Cash,
        idempotencyKey: `credit-refund-one-${suffix}`,
      })
    expect(retry.status).toBe(200)
    expect(retry.body.duplicate).toBe(true)
    expect(await CashMovement.countDocuments({
      supplier: supplier._id, source: bookcarsTypes.CashMovementSource.Adjustment, amount: 100,
    })).toBe(1)

    const confirmed = await appRequest(app)
      .post(`/api/cash/sessions/${cashSession._id.toString()}/movements/${movements[0]._id.toString()}/confirm`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({})
    expect(confirmed.status).toBe(200)
    const after = await CashMovement.findById(movements[0]._id).lean()
    expect(after?.status).toBe('confirmed')
  })

  it('manual movement natural-duplicate warning with confirm bypass', async () => {
    const move = (key: string, amount: number, extra: Record<string, unknown> = {}) => appRequest(app)
      .post(`/api/cash/sessions/${cashSession._id.toString()}/movements`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        date: now.toISOString(), direction: bookcarsTypes.CashMovementDirection.Out,
        amount, source: bookcarsTypes.CashMovementSource.Manual,
        idempotencyKey: key, note: 'Owner cash out test', ...extra,
      })
    const first = await move(`manual-one-${suffix}`, 50)
    expect(first.status).toBe(201)
    const suspected = await move(`manual-two-${suffix}`, 50)
    expect(suspected.status).toBe(409)
    expect(String(suspected.text)).toContain('NATURAL_DUPLICATE_SUSPECTED')
    const confirmed = await move(`manual-two-${suffix}`, 50, { confirmDuplicate: true })
    expect(confirmed.status).toBe(201)
    const different = await move(`manual-three-${suffix}`, 60)
    expect(different.status).toBe(201)
  })

  it('damage release cancels the Approved auto charge; release refused once charge money moved', async () => {
    const damageBooking = await makeBooking({ lifecycle: bookcarsTypes.ContractLifecycle.Active })
    const recorded = await appRequest(app)
      .post(`/api/bookings/${damageBooking._id.toString()}/damage`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ devisAmount: 500, mechanicName: 'Test Garage' })
    expect(recorded.status).toBe(200)
    let charge = await ContractCharge.findOne({ booking: damageBooking._id, type: bookcarsTypes.ContractChargeType.Damage }).lean()
    expect(charge?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)

    const released = await appRequest(app)
      .post(`/api/bookings/${damageBooking._id.toString()}/damage/settle`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ released: true })
    expect(released.status).toBe(200)
    charge = await ContractCharge.findOne({ booking: damageBooking._id, type: bookcarsTypes.ContractChargeType.Damage }).lean()
    expect(charge?.status).toBe(bookcarsTypes.ApprovalDecision.Rejected)

    const paidBooking = await makeBooking({ lifecycle: bookcarsTypes.ContractLifecycle.Active })
    const recorded2 = await appRequest(app)
      .post(`/api/bookings/${paidBooking._id.toString()}/damage`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ devisAmount: 500, mechanicName: 'Test Garage' })
    expect(recorded2.status).toBe(200)
    await RentalPayment.create({
      supplier: supplier._id, booking: paidBooking._id, date: now, amount: 100,
      currency: env.BASE_CURRENCY.toUpperCase(), method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.ChargeCash,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
      idempotencyKey: `charge-cash-${suffix}`,
    } as any)
    const refused = await appRequest(app)
      .post(`/api/bookings/${paidBooking._id.toString()}/damage/settle`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ released: true })
    expect(refused.status).toBe(409)
    expect(String(refused.text)).toContain('DAMAGE_RELEASE_CHARGE_PAID')
    const charge2 = await ContractCharge.findOne({ booking: paidBooking._id, type: bookcarsTypes.ContractChargeType.Damage }).lean()
    expect(charge2?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    const bookingAfter = await Booking.findById(paidBooking._id).lean()
    expect(bookingAfter?.damage?.depositHoldStatus).toBe('held')
  })
})
