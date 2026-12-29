import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
import RecurringObligation from '../src/models/RecurringObligation'
import User from '../src/models/User'
import { syncCarPaperObligations } from '../src/utils/carPaperObligations'

// Fix round 2 (26 Dec 2026, head a55c08ec + ga-deploy a58aef9f):
// P0 legacy loan partial adoption is amount-aware; P1 manager car
// detail gets its agency context and paperRows amounts are gated;
// reversing a paper renewal moves the due anchor back; UpdateCar
// load-back must not blank amounts when the obligation fetch fails.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const day = 86400000
const at = (offset: number) => new Date(Date.now() + offset * day)
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const periodOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, d.getDate())
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

let supplier: any
let ownerToken: string
let managerToken: string
let mechanicToken: string
let accountantToken: string
let location: any
let locationValue: any
const carIds: mongoose.Types.ObjectId[] = []
const userIds: mongoose.Types.ObjectId[] = []
const membershipIds: mongoose.Types.ObjectId[] = []

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await User.create({
    email: `r2-${label}-${suffix}@test.bookcars.ma`, fullName: `R2 ${label}`,
    language: 'fr', type, active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  userIds.push(row._id)
  return row
}
const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: user._id, role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any)
  membershipIds.push(membership._id)
  return authHelper.encryptJWT({ id: user._id.toString() })
}
const makeCar = async (name: string, extra: Record<string, unknown>) => {
  const car = await Car.create({
    name: `${name} ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 5000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
    blockOnPay: true, odometerKm: 50000,
    ...extra,
  } as any)
  carIds.push(car._id)
  return car
}
const post = (p: string, token = ownerToken) => appRequest(app).post(p).set(env.X_ACCESS_TOKEN, token)
const get = (p: string, token = ownerToken) => appRequest(app).get(p).set(env.X_ACCESS_TOKEN, token)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  managerToken = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  mechanicToken = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  accountantToken = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  locationValue = await LocationValue.create({ language: 'en', value: `R2 ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
    openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await AgencyMembership.deleteMany({ _id: { $in: membershipIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('ga fix round 2', () => {
  it('P1: manager car detail has agency context; paperRows amounts gated for mechanic/accountant', async () => {
    const car = await makeCar('Manager car', {
      insuranceAmount: 6000, insuranceExpiryDate: at(-1),
      documents: [{ kind: 'insurance', file: 'old-insurance.pdf', expiryDate: at(-1) }],
      financing: {
        type: bookcarsTypes.CarFinancingType.Credit, instalmentAmount: 2500,
        firstDueDate: at(-40), durationMonths: 12, lender: 'BankCo', autoDebit: false,
      },
    })
    await syncCarPaperObligations(car)
    const insurance = await RecurringObligation.findOne({
      supplier: supplier._id, car: car._id, autoSource: 'car:insurance',
    }).lean()
    await MaintenanceExpense.create({
      supplier: supplier._id, car: car._id, type: 'insurance',
      amount: 6000, paidAmount: 6000, date: at(-1),
      recurringKey: `obl:${insurance?._id.toString()}`,
      recurringPeriod: String(at(-1).getFullYear()),
      recurringObligation: insurance?._id,
    } as any)

    const managerCar = await get(`/api/car/${car._id}/fr`, managerToken)
    expect(managerCar.status).toBe(200)
    expect(managerCar.body.financing?.instalmentAmount).toBe(2500)
    expect(managerCar.body.insuranceAmount).toBe(6000)
    const managerRow = managerCar.body.paperRows?.find((r: any) => r.kind === 'insurance')
    expect(managerRow?.amount).toBe(6000)
    expect(managerRow?.lastExpense?.amount).toBe(6000)
    expect(managerCar.body.documents).toBeDefined()

    for (const token of [mechanicToken, accountantToken]) {
      const staffCar = await get(`/api/car/${car._id}/fr`, token)
      expect(staffCar.status).toBe(200)
      expect(staffCar.body.financing).toBeUndefined()
      expect(staffCar.body.insuranceAmount).toBeUndefined()
      expect(staffCar.body.documents).toBeUndefined()
      const row = staffCar.body.paperRows?.find((r: any) => r.kind === 'insurance')
      // Amounts never leak through paperRows, last expense included.
      expect(row?.amount).toBeUndefined()
      expect(row?.lastExpense?.amount).toBeUndefined()
      expect(row?.lastExpense?.paidAmount).toBeUndefined()
    }
  })

  it('P0: legacy loan partial bills adopt amount-aware (merge same period, bill = instalment)', async () => {
    const anchor = at(-70)
    const car = await makeCar('Legacy loan car', {
      financing: {
        type: bookcarsTypes.CarFinancingType.Credit, instalmentAmount: 3000,
        firstDueDate: anchor, durationMonths: 12, lender: 'BankCo', autoDebit: false,
      },
    })
    // Operator recorded partial payments as their own bills:
    // 1000 + 2000 complete instalment 1; 1500 is half of instalment 2.
    await MaintenanceExpense.create([
      {
        supplier: supplier._id, car: car._id, type: 'loanPayment',
        amount: 1000, paidAmount: 1000, date: at(-69),
      },
      {
        supplier: supplier._id, car: car._id, type: 'loanPayment',
        amount: 2000, paidAmount: 2000, date: at(-68),
      },
      {
        supplier: supplier._id, car: car._id, type: 'loanPayment',
        amount: 1500, paidAmount: 1500, date: at(-35),
      },
    ] as any)
    await syncCarPaperObligations(car)

    const loan = await RecurringObligation.findOne({
      supplier: supplier._id, car: car._id, autoSource: 'car:loan',
    }).lean()
    expect(loan).toBeTruthy()
    const keyed = await MaintenanceExpense.find({
      supplier: supplier._id, recurringKey: `obl:${loan?._id.toString()}`,
    }).sort({ recurringPeriod: 1 }).lean()
    expect(keyed).toHaveLength(2)
    expect(keyed[0].recurringPeriod).toBe(periodOf(anchor))
    expect(keyed[0].amount).toBe(3000)
    expect(keyed[0].paidAmount).toBe(3000)
    expect(keyed[1].recurringPeriod).toBe(periodOf(addMonths(anchor, 1)))
    // A partial-amount bill must not close the period.
    expect(keyed[1].amount).toBe(3000)
    expect(keyed[1].paidAmount).toBe(1500)
    // No unkeyed legacy bill is left behind to double-count.
    expect(await MaintenanceExpense.countDocuments({
      supplier: supplier._id, car: car._id, type: bookcarsTypes.MaintenanceExpenseType.LoanPayment,
      $or: [{ recurringKey: { $exists: false } }, { recurringKey: null }, { recurringKey: '' }],
    })).toBe(0)

    const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const item = due.body.items.find((r: any) => r.superCategory === 'credit'
      && r.car?._id === car._id.toString() && r.period === periodOf(addMonths(anchor, 1)))
    expect(item).toBeDefined()
    expect(item.paidAmount).toBe(1500)
    expect(item.remainingAmount).toBe(1500)

    // Topping up the partial asks only the remaining 1500 and the
    // declared legacy paid part survives the payment recompute.
    const topUp = await post('/api/recurring-obligations/record-payment').send({
      key: `obl:${loan?._id.toString()}`,
      period: periodOf(addMonths(anchor, 1)),
      dueDate: addMonths(anchor, 1).toISOString(),
      amount: 1500, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(),
    })
    expect(topUp.status).toBe(201)
    expect(topUp.body.remainingAfter).toBe(0)
    const settled = await MaintenanceExpense.findById(keyed[1]._id).lean()
    expect(settled?.paidAmount).toBe(3000)
  })

  it('reversal: reversing a paper renewal moves the due anchor back', async () => {
    const expiry = at(-2)
    const car = await makeCar('Reversal car', {
      insuranceAmount: 4000, insuranceExpiryDate: expiry,
    })
    await syncCarPaperObligations(car)
    const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const item = due.body.items.find((r: any) => r.kind === 'insurance'
      && r.car?._id === car._id.toString())
    expect(item).toBeDefined()
    const pay = await post('/api/recurring-obligations/record-payment').send({
      key: item.key, period: item.period,
      dueDate: new Date(item.dueDate).toISOString(),
      amount: 4000, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(), newExpiryDate: at(363).toISOString(),
    })
    expect(pay.status).toBe(201)
    const renewed = await RecurringObligation.findOne({
      supplier: supplier._id, car: car._id, autoSource: 'car:insurance',
    }).lean()
    expect(new Date(renewed?.firstDueDate as Date).getTime()).toBeGreaterThan(Date.now() + 300 * day)

    const expense = await MaintenanceExpense.findOne({
      supplier: supplier._id, recurringKey: item.key, recurringPeriod: item.period,
    }).lean()
    const payment = await MaintenanceExpensePayment.findOne({ expense: expense?._id }).lean()
    const reverse = await post(
      `/api/maintenance-expenses/${expense?._id.toString()}/payments/${payment?._id.toString()}/reverse`,
    ).send({ reason: 'wrong payment recorded' })
    expect(reverse.status).toBe(200)

    const savedCar = await Car.findById(car._id).lean()
    expect(new Date(savedCar?.insuranceExpiryDate as Date).getTime())
      .toBeLessThan(Date.now())
    const rolledBack = await RecurringObligation.findOne({
      supplier: supplier._id, car: car._id, autoSource: 'car:insurance',
    }).lean()
    // The anchor returns to the unpaid due date, not next year.
    expect(Math.abs(new Date(rolledBack?.firstDueDate as Date).getTime()
      - new Date(item.dueDate).getTime())).toBeLessThan(day)
    const dueAfter = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const itemAfter = dueAfter.body.items.find((r: any) => r.kind === 'insurance'
      && r.car?._id === car._id.toString() && r.period === item.period)
    expect(itemAfter).toBeDefined()
    expect(itemAfter.remainingAmount).toBe(4000)
  })

  it('load-back: car amounts load before the obligation fetch, failure cannot blank them', () => {
    const update = fs.readFileSync(path.join(root, 'admin/src/pages/UpdateCar.tsx'), 'utf8')
    const carFirst = update.indexOf("setValue('insuranceAmount', String(_car.insuranceAmount))")
    const fetchAt = update.indexOf('RecurringObligationService.list()')
    expect(carFirst).toBeGreaterThan(-1)
    expect(fetchAt).toBeGreaterThan(-1)
    expect(carFirst).toBeLessThan(fetchAt)
    expect(update).not.toContain('Amounts stay blank')
  })
})
