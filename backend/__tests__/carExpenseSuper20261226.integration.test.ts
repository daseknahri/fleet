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
import RecurringObligation from '../src/models/RecurringObligation'
import User from '../src/models/User'
import { syncCarPaperObligations } from '../src/utils/carPaperObligations'
import { expiredDocumentOf } from '../src/utils/maintenanceSchedule'

// Final supercategory model + audit P0/P1 integration proof.
// Mapping used (exact audit numbering was not supplied):
// 1 structure lock, 2 amount non-retroactive, 3 adoption/GPS,
// 4 credit one paid source, 11 role leak, 12 oil guard,
// 13 duplicate subcategory, 16 pay paper new expiry/chips,
// 17 GPS non-block + advance30, 18 manual stop/odometer.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const day = 86400000
const at = (offset: number) => new Date(Date.now() + offset * day)
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

let supplier: any
let ownerToken: string
let mechanicToken: string
let accountantToken: string
let location: any
let locationValue: any
let car: any
const userIds: mongoose.Types.ObjectId[] = []
const membershipIds: mongoose.Types.ObjectId[] = []

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await User.create({
    email: `super-${label}-${suffix}@test.bookcars.ma`, fullName: `Super ${label}`,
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
const post = (path: string, token = ownerToken) => appRequest(app).post(path).set(env.X_ACCESS_TOKEN, token)
const put = (path: string, token = ownerToken) => appRequest(app).put(path).set(env.X_ACCESS_TOKEN, token)
const get = (path: string, token = ownerToken) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, token)
const del = (path: string, token = ownerToken) => appRequest(app).delete(path).set(env.X_ACCESS_TOKEN, token)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  mechanicToken = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  accountantToken = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  locationValue = await LocationValue.create({ language: 'en', value: `Super ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  car = await Car.create({
    name: `Super car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 5000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
    blockOnPay: true, odometerKm: 50000,
    insuranceAmount: 6000, insuranceExpiryDate: at(-1),
    gpsAmount: 600, gpsExpiryDate: at(20),
    otherDocumentExpiryDate: at(90),
    documents: [{ kind: 'insurance', file: 'old-insurance.pdf', expiryDate: at(-1) }],
    financing: {
      type: bookcarsTypes.CarFinancingType.Credit, instalmentAmount: 2500,
      firstDueDate: at(-40), durationMonths: 12, lender: 'BankCo', autoDebit: true,
    },
  } as any)
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
    openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
  await syncCarPaperObligations(car)
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await MaintenanceSchedule.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Car.deleteMany({ _id: car._id })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await AgencyMembership.deleteMany({ _id: { $in: membershipIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('car expense supercategories', () => {
  it('11: mechanic/accountant/public cannot see credit or auto paper server-side', async () => {
    const ownerCar = await get(`/api/car/${car._id}/fr`)
    expect(ownerCar.status).toBe(200)
    expect(ownerCar.body.financing?.instalmentAmount).toBe(2500)
    expect(ownerCar.body.paperRows?.find((r: any) => r.kind === 'insurance')?.superCategory).toBe('paper')
    expect(ownerCar.body.paperRows?.find((r: any) => r.kind === 'other')?.expiryDate).toBeTruthy()

    for (const token of [mechanicToken, accountantToken]) {
      const staffCar = await get(`/api/car/${car._id}/fr`, token)
      expect(staffCar.status).toBe(200)
      expect(staffCar.body.financing).toBeUndefined()
      expect(staffCar.body.insuranceAmount).toBeUndefined()
      const list = await get('/api/recurring-obligations', token)
      // R5 roles: the mechanic recurring door is closed outright
      // (403); the accountant gets the list with credit/auto-paper
      // filtered server-side.
      if (token === mechanicToken) {
        expect(list.status).toBe(403)
      } else {
        expect(list.status).toBe(200)
        expect(list.body.some((r: any) => r.superCategory === 'credit')).toBe(false)
        expect(list.body.some((r: any) => r.autoSource === 'car:insurance')).toBe(false)
      }
      const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`, token)
      // Mechanic has no Due-list permission at all; accountant gets
      // the list with credit/auto-paper filtered server-side.
      expect(due.status === 403
        || !(due.body.items || []).some((r: any) => r.superCategory === 'credit')).toBe(true)
    }
    const publicCar = await appRequest(app).get(`/api/car/${car._id}/fr`)
    expect(publicCar.body.financing).toBeUndefined()
    expect(publicCar.body.documents).toBeUndefined()

    const loan = await RecurringObligation.findOne({ supplier: supplier._id, autoSource: 'car:loan' }).lean()
    const edit = await put(`/api/recurring-obligations/${loan?._id}`, mechanicToken).send({
      car: car._id.toString(), kind: 'loan', title: 'Loan', amount: 1,
      frequency: 'monthly', firstDueDate: at(1).toISOString(),
    })
    expect(edit.status).toBe(403)
    const remove = await del(`/api/recurring-obligations/${loan?._id}`, mechanicToken)
    expect(remove.status).toBe(403)
  })

  it('17: GPS never blocks; advance30 shows GPS due in 20 days', async () => {
    expect(expiredDocumentOf({ gpsExpiryDate: at(-1) } as any)).toBeNull()
    const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const gps = due.body.items.find((r: any) => r.title === 'GPS')
    expect(gps).toBeDefined()
    expect(gps.superCategory).toBe('others')
    expect(gps.status).toBe('upcoming')
  })

  it('16+1+2: pay paper asks new expiry, unblocks, file chip separate; amount/structure not retroactive', async () => {
    const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const insurance = due.body.items.find((r: any) => r.kind === 'insurance')
    expect(insurance).toBeDefined()
    expect(insurance.superCategory).toBe('paper')
    expect(insurance.paperFiled).toBe(false)
    const newExpiry = at(364)
    const pay = await post('/api/recurring-obligations/record-payment').send({
      key: insurance.key, period: insurance.period,
      dueDate: new Date(insurance.dueDate).toISOString(),
      amount: 6500, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(), newExpiryDate: newExpiry.toISOString(),
    })
    expect(pay.status).toBe(201)
    const savedCar = await Car.findById(car._id).lean()
    expect(new Date(savedCar?.insuranceExpiryDate as Date).getTime()).toBeGreaterThan(Date.now())
    expect(savedCar?.insuranceAmount).toBe(6500)
    expect(expiredDocumentOf(savedCar as any)).toBeNull()

    const ownerCar = await get(`/api/car/${car._id}/fr`)
    const row = ownerCar.body.paperRows.find((r: any) => r.kind === 'insurance')
    expect(row.paid).toBe(true)
    // File was not replaced: Paid and Paper remain separate truths.
    expect(row.paperFiled).toBe(false)

    const obligation = await RecurringObligation.findOne({
      supplier: supplier._id, autoSource: 'car:insurance',
    }).lean()
    expect(obligation?.amount).toBe(6500)
    expect(new Date(obligation?.firstDueDate as Date).getTime())
      .toBeGreaterThan(Date.now() + 300 * day)
    const expense = await MaintenanceExpense.findOne({
      supplier: supplier._id, recurringKey: insurance.key, recurringPeriod: insurance.period,
    }).lean()
    expect(expense?.amount).toBe(6500)
    expect(expense?.paperNewExpiryDate).toBeTruthy()

    // A later stale car save with an old anchor cannot orphan the
    // recorded period: sync keeps the renewal anchor.
    const stale = await Car.findById(car._id)
    if (stale) {
      stale.insuranceExpiryDate = at(-1)
      stale.insuranceAmount = 7000
      await syncCarPaperObligations(stale)
    }
    const after = await RecurringObligation.findOne({
      supplier: supplier._id, autoSource: 'car:insurance',
    }).lean()
    expect(new Date(after?.firstDueDate as Date).getTime())
      .toBeGreaterThan(Date.now() + 300 * day)
    expect(after?.amount).toBe(7000)
    const expenseAfter = await MaintenanceExpense.findById(expense?._id).lean()
    expect(expenseAfter?.amount).toBe(6500)
    // Restore the true expiry for later tests.
    await Car.updateOne({ _id: car._id }, { $set: { insuranceExpiryDate: newExpiry, insuranceAmount: 6500 } })
    const restored = await Car.findById(car._id)
    if (restored) await syncCarPaperObligations(restored)
  })

  it('3+18: GPS rename spawns no twin; manual stop is not resurrected by same save', async () => {
    const gps = await RecurringObligation.findOne({ supplier: supplier._id, autoSource: 'car:gps' })
    expect(gps).toBeTruthy()
    await MaintenanceCategory.updateOne({ _id: gps?.category }, { $set: { name: 'Tracker' } })
    const savedCar = await Car.findById(car._id)
    if (savedCar) await syncCarPaperObligations(savedCar)
    expect(await RecurringObligation.countDocuments({
      supplier: supplier._id, car: car._id, autoSource: 'car:gps',
    })).toBe(1)

    await RecurringObligation.updateOne({ _id: gps?._id }, { $set: { active: false } })
    if (savedCar) await syncCarPaperObligations(savedCar)
    const stopped = await RecurringObligation.findById(gps?._id).lean()
    expect(stopped?.active).toBe(false)
    await RecurringObligation.updateOne({ _id: gps?._id }, { $set: { active: true } })
  })

  it('4: stored credit reads one paid source; auto-debit does not assume paid', async () => {
    const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const loans = due.body.items.filter((r: any) => r.superCategory === 'credit')
    expect(loans.length).toBeGreaterThan(0)
    expect(loans[0].autoDebit).toBe(true)
    expect(loans[0].paidAmount).toBe(0)
    expect(loans[0].remainingAmount).toBe(2500)

    // Legacy unkeyed instalment is adopted onto the stored loan
    // period on the next car sync instead of showing due again.
    await MaintenanceExpense.create({
      supplier: supplier._id, car: car._id, type: 'loanPayment',
      amount: 2500, paidAmount: 2500, date: at(-40),
    })
    const savedCar = await Car.findById(car._id)
    if (savedCar) await syncCarPaperObligations(savedCar)
    const dueAfter = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const loanAfter = dueAfter.body.items.find((r: any) => r.superCategory === 'credit' && r.period === loans[0].period)
    // Fully paid periods leave the Due inbox; if still listed, it
    // must read paid with nothing remaining.
    expect(!loanAfter || (loanAfter.paidAmount === 2500 && loanAfter.remainingAmount === 0)).toBe(true)
    const adopted = await MaintenanceExpense.findOne({
      supplier: supplier._id, car: car._id, type: 'loanPayment',
    }).lean()
    expect(adopted?.recurringKey).toMatch(/^obl:/)
    expect(adopted?.recurringPeriod).toBe(loans[0].period)
  })

  it('12+13: oil is a money expense (28 Dec) with duplicate guards; subcategory one-per-car', async () => {
    const oilObligation = await post('/api/recurring-obligations').send({
      car: car._id.toString(), kind: 'other', title: 'Oil', amount: 300,
      frequency: 'annual', firstDueDate: at(30).toISOString(),
    })
    // kind-only other is not oil; use the system oil category.
    const categories = await get('/api/maintenance-categories')
    const oilCategory = categories.body.find((r: any) => r.systemKey === 'oil')
    expect(oilCategory).toBeDefined()
    expect(oilCategory.superCategory).toBe('others')
    // 28 Dec 2026 (jyoti): oil is also a money expense - recurrent
    // oil is allowed (the old OIL_IN_MAINTENANCE 409 is gone); the
    // oil-change alarm stays separate.
    const oilByCategory = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: oilCategory._id, amount: 300,
      frequency: 'annual', firstDueDate: at(30).toISOString(),
    })
    expect(oilByCategory.status).toBe(201)
    expect(oilByCategory.body.superCategory).toBe('others')
    // A second recurrent oil for the same car is still a duplicate.
    const oilDuplicate = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: oilCategory._id, amount: 300,
      frequency: 'annual', firstDueDate: at(30).toISOString(),
    })
    expect(oilDuplicate.status).toBe(409)
    expect(oilDuplicate.text).toContain('RECURRING_DUPLICATE_CATEGORY')
    if (oilObligation.status === 201) {
      await del(`/api/recurring-obligations/${oilObligation.body._id}`)
    }

    // Manual oil beside the active recurrent oil would count the
    // same oil twice: the cross-door duplicate warning fires...
    const manualOil = await post('/api/maintenance-expenses').send({
      car: car._id.toString(), category: oilCategory._id, type: 'oil',
      amount: 300, date: new Date().toISOString(),
    })
    expect(manualOil.status).toBe(409)
    expect(manualOil.text).toContain('NATURAL_DUPLICATE_SUSPECTED')
    // ...and an explicitly confirmed separate one-time oil records.
    const confirmedOil = await post('/api/maintenance-expenses').send({
      car: car._id.toString(), category: oilCategory._id, type: 'oil',
      amount: 300, date: new Date().toISOString(), confirmDuplicate: true,
    })
    expect(confirmedOil.status).toBe(201)
    expect(confirmedOil.body.type).toBe('oil')

    const parking = await post('/api/maintenance-categories').send({
      name: `Parking ${suffix}`, superCategory: 'others',
    })
    expect(parking.status).toBe(201)
    expect(parking.body.superCategory).toBe('others')
    const first = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: parking.body._id, amount: 200,
      frequency: 'monthly', firstDueDate: at(5).toISOString(),
    })
    expect(first.status).toBe(201)
    expect(first.body.superCategory).toBe('others')
    const duplicate = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: parking.body._id, amount: 200,
      frequency: 'monthly', firstDueDate: at(5).toISOString(),
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.text).toContain('RECURRING_DUPLICATE_CATEGORY')
  })

  it('18: odometer monotonic on maintenance complete', async () => {
    const categories = await get('/api/maintenance-categories')
    const oilCategory = categories.body.find((r: any) => r.systemKey === 'oil')
    const schedule = await MaintenanceSchedule.create({
      supplier: supplier._id, car: car._id, category: oilCategory._id,
      title: 'Oil', type: 'oil', intervalKm: 10000, lastServiceMileage: 50000,
      nextDueMileage: 60000, active: true,
    } as any)
    const complete = await post(`/api/maintenance-schedules/${schedule._id}/complete-service`).send({
      serviceDate: new Date().toISOString(), odometerKm: 49999,
    })
    expect(complete.status).toBe(409)
    expect(complete.text).toContain('ODOMETER_MONOTONIC')
  })
})
