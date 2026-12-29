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
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import RecurringObligation from '../src/models/RecurringObligation'
import RentalPayment from '../src/models/RentalPayment'
import User from '../src/models/User'

// 25 Dec 2026 Track B — monthly car payment + assurance in cash
// flow: derived loan due, stored insurance obligation, insurance
// hint, one expense+payment+journal Out per period (duplicate
// period 409, never double-post), partial top-up on the same
// expense, cash-flow groups with deposit excluded.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const now = new Date()
const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
const dueDay = new Date(now.getFullYear(), now.getMonth(), 5, 12)

let supplier: any
let token: string
let loanCar: any
let hintCar: any
let location: any
let locationValue: any
const cleanup = { users: [] as mongoose.Types.ObjectId[], cars: [] as mongoose.Types.ObjectId[] }

const makeCar = async (name: string, extra: Record<string, unknown>) => {
  const car = await Car.create({
    name, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 0, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    ...extra,
  } as any)
  cleanup.cars.push(car._id)
  return car
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await User.create({
    email: `recurring-supplier-${suffix}@test.bookcars.ma`, fullName: 'Recurring Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  cleanup.users.push(supplier._id)
  token = await authHelper.encryptJWT({ id: supplier._id.toString() })
  locationValue = await LocationValue.create({ language: 'en', value: `Recurring ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  loanCar = await makeCar(`Recurring loan car ${suffix}`, {
    financing: {
      type: bookcarsTypes.CarFinancingType.Credit,
      purchasePrice: 180000, downPayment: 30000, instalmentAmount: 3200,
      durationMonths: 48, firstDueDate: dueDay, lender: 'Test Bank',
    },
  })
  hintCar = await makeCar(`Recurring hint car ${suffix}`, {
    insuranceProvider: 'Test Assurance',
    insuranceExpiryDate: dueDay,
  })
  await RecurringObligation.create({
    supplier: supplier._id, car: loanCar._id,
    kind: bookcarsTypes.RecurringObligationKind.Insurance,
    title: 'Assurance loan car', amount: 450,
    frequency: bookcarsTypes.RecurringFrequency.Monthly,
    firstDueDate: dueDay, vendor: 'Test Assurance', active: true,
  })
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
    openingBalance: 10000, status: bookcarsTypes.CashSessionStatus.Open,
  })
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
    openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
  })
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await RentalPayment.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Car.deleteMany({ _id: { $in: cleanup.cars } })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await User.deleteMany({ _id: { $in: cleanup.users } })
  await databaseHelper.close()
})

const dueList = async () => {
  const res = await appRequest(app)
    .get(`/api/recurring-obligations/due?month=${monthKey}`)
    .set(env.X_ACCESS_TOKEN, token)
  expect(res.status).toBe(200)
  return res.body.items as bookcarsTypes.RecurringDueItem[]
}

describe('recurring obligations + cash flow', () => {
  it('due list derives the loan, lists assurance, hints missing premium', async () => {
    const items = await dueList()
    const loan = items.find((i) => i.key === `loan:${loanCar._id.toString()}`)
    expect(loan).toBeDefined()
    expect(loan!.amount).toBe(3200)
    expect(loan!.period).toBe(monthKey)
    expect(loan!.source).toBe('financing')
    const insurance = items.find((i) => i.kind === 'insurance' && !i.needsAmount)
    expect(insurance).toBeDefined()
    expect(insurance!.amount).toBe(450)
    const hint = items.find((i) => i.key === `insurance-hint:${hintCar._id.toString()}`)
    expect(hint).toBeDefined()
    expect(hint!.needsAmount).toBe(true)
    expect(hint!.vendor).toBe('Test Assurance')
  })

  it('record loan payment posts expense + payment + bank Out exactly once; duplicate period 409', async () => {
    const payload = {
      key: `loan:${loanCar._id.toString()}`,
      period: monthKey,
      dueDate: dueDay.toISOString(),
      amount: 3200,
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(),
    }
    const res = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.status).toBe(201)
    expect(res.body.expense.type).toBe('loanPayment')
    expect(res.body.expense.recurringPeriod).toBe(monthKey)
    expect(res.body.payment.bankMovement).toBeTruthy()
    const movements = await CashMovement.find({ supplier: supplier._id, direction: bookcarsTypes.CashMovementDirection.Out }).lean()
    expect(movements).toHaveLength(1)
    expect(movements[0].account).toBe(bookcarsTypes.CashAccountType.Bank)
    expect(movements[0].amount).toBe(3200)

    const again = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(again.status).toBe(409)
    expect(String(again.text)).toContain('RECURRING_PERIOD_ALREADY_PAID')
    expect(await MaintenanceExpense.countDocuments({ supplier: supplier._id, recurringKey: payload.key })).toBe(1)
    expect(await MaintenanceExpensePayment.countDocuments({ supplier: supplier._id })).toBe(1)
    expect(await CashMovement.countDocuments({ supplier: supplier._id, direction: bookcarsTypes.CashMovementDirection.Out })).toBe(1)

    const items = await dueList()
    const loan = items.find((i) => i.key === payload.key && i.period === monthKey)
    expect(loan!.status).toBe('paid')
    expect(loan!.remainingAmount).toBe(0)
  })

  it('assurance paid in cash leaves the drawer; cash-flow groups it, deposit excluded', async () => {
    const items = await dueList()
    const insurance = items.find((i) => i.kind === 'insurance' && !i.needsAmount)!
    const res = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        key: insurance.key, period: insurance.period,
        dueDate: new Date(insurance.dueDate).toISOString(),
        amount: 450, method: bookcarsTypes.RentalPaymentMethod.Cash,
        date: new Date().toISOString(),
      })
    expect(res.status).toBe(201)
    expect(res.body.expense.type).toBe('insurance')
    expect(res.body.payment.cashMovement).toBeTruthy()

    const booking = new mongoose.Types.ObjectId()
    const base = {
      supplier: supplier._id, booking, date: new Date(), currency: env.BASE_CURRENCY.toUpperCase(),
      method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }
    await RentalPayment.create({ ...base, amount: 18000, purpose: bookcarsTypes.RentalPaymentPurpose.Rent } as any)
    await RentalPayment.create({ ...base, amount: 3000, purpose: bookcarsTypes.RentalPaymentPurpose.Deposit } as any)

    const cf = await appRequest(app)
      .get(`/api/recurring-obligations/cashflow?month=${monthKey}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(cf.status).toBe(200)
    expect(cf.body.income).toBe(18000)
    expect(cf.body.depositsExcluded).toBe(3000)
    expect(cf.body.outs.loan).toBe(3200)
    expect(cf.body.outs.insurance).toBe(450)
    expect(cf.body.outs.total).toBe(3650)
    expect(cf.body.net).toBe(18000 - 3650)
  })

  it('partial payment tops up the same expense, then the period closes', async () => {
    const created = await appRequest(app)
      .post('/api/recurring-obligations')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        kind: 'vignette', car: loanCar._id.toString(), title: 'Vignette',
        amount: 700, frequency: 'annual', firstDueDate: dueDay.toISOString(), vendor: 'Tax office',
      })
    expect(created.status).toBe(201)
    const key = `obl:${created.body._id}`
    const period = String(now.getFullYear())
    const pay = (amount: number) => appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        key, period, dueDate: dueDay.toISOString(), amount,
        method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
        date: new Date().toISOString(),
      })
    expect((await pay(300)).status).toBe(201)
    expect((await pay(400)).status).toBe(201)
    expect((await pay(1)).status).toBe(409)
    const expenses = await MaintenanceExpense.find({ supplier: supplier._id, recurringKey: key }).lean()
    expect(expenses).toHaveLength(1)
    expect(expenses[0].paidAmount).toBe(700)
    expect(expenses[0].type).toBe('vignette')
  })

  // 25 Dec 2026 screenshot: platform admin pays Vignette 2000 cash and
  // got 400 'Agency is required' - the admin due list is platform-wide
  // but the pay payload named no agency. Due items now carry supplier
  // and the pay call sends it; a wrong selector is refused.
  it('platform admin pays vignette naming the agency from the due item', async () => {
    const admin = await User.create({
      email: `recurring-admin-${suffix}@test.bookcars.ma`, fullName: 'Recurring Admin',
      language: 'en', type: bookcarsTypes.UserType.Admin,
      active: true, verified: true, blacklisted: false, payLater: true,
    } as any)
    cleanup.users.push(admin._id)
    const adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
    const obligation = await RecurringObligation.create({
      supplier: supplier._id, car: hintCar._id,
      kind: bookcarsTypes.RecurringObligationKind.Vignette,
      title: 'Vignette hint car', amount: 2000,
      frequency: bookcarsTypes.RecurringFrequency.Annual,
      firstDueDate: dueDay, active: true,
    })
    const due = await appRequest(app)
      .get(`/api/recurring-obligations/due?month=${monthKey}`)
      .set(env.X_ACCESS_TOKEN, adminToken)
    expect(due.status).toBe(200)
    const item = (due.body.items as bookcarsTypes.RecurringDueItem[])
      .find((i) => i.key === `obl:${obligation._id.toString()}`)
    expect(item).toBeDefined()
    expect(item!.supplier).toBe(supplier._id.toString())

    const payload = {
      key: item!.key, period: item!.period,
      dueDate: new Date(item!.dueDate).toISOString(), amount: 2000,
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      date: new Date().toISOString(),
    }
    const noAgency = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, adminToken).send(payload)
    expect(noAgency.status).toBe(400)
    expect(String(noAgency.body?.message || noAgency.text)).toContain('Agency is required')

    const wrongAgency = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ ...payload, supplier: admin._id.toString() })
    expect(wrongAgency.status).toBe(404)
    expect(String(wrongAgency.text)).toContain('RECURRING_NOT_FOUND')

    const paid = await appRequest(app)
      .post('/api/recurring-obligations/record-payment')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ ...payload, supplier: item!.supplier })
    expect(paid.status).toBe(201)
    expect(paid.body.expense.type).toBe('vignette')
    expect(paid.body.payment.cashMovement).toBeTruthy()
    expect(await MaintenanceExpense.countDocuments({
      supplier: supplier._id, recurringKey: item!.key,
    })).toBe(1)
  })
})
