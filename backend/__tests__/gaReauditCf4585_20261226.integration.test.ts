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

// Independent re-audit of cf4585f4 (26 Dec 2026): four P1 candidates.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const day = 86400000
const at = (offset: number) => new Date(Date.now() + offset * day)
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const periodOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

let supplier: any
let ownerToken: string
let location: any
let locationValue: any
const carIds: mongoose.Types.ObjectId[] = []
const userIds: mongoose.Types.ObjectId[] = []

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
const post = (p: string) => appRequest(app).post(p).set(env.X_ACCESS_TOKEN, ownerToken)
const get = (p: string) => appRequest(app).get(p).set(env.X_ACCESS_TOKEN, ownerToken)

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await User.create({
    email: `reaudit-owner-${suffix}@test.bookcars.ma`, fullName: 'Reaudit owner',
    language: 'fr', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  userIds.push(supplier._id)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  locationValue = await LocationValue.create({ language: 'en', value: `Reaudit ${suffix}` })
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
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('ga re-audit cf4585f4', () => {
  it('P1: sync never raises a keyed period bill below the instalment (invented arrears)', async () => {
    const anchor = at(-70)
    const car = await makeCar('Keyed bill car', {
      financing: {
        type: bookcarsTypes.CarFinancingType.Credit, instalmentAmount: 3000,
        firstDueDate: anchor, durationMonths: 12, lender: 'BankCo', autoDebit: false,
      },
    })
    await syncCarPaperObligations(car)
    const loan = await RecurringObligation.findOne({
      supplier: supplier._id, car: car._id, autoSource: 'car:loan',
    }).lean()
    // a58-era top-up bill: 1000 was already covered by legacy records,
    // so the period bill recorded the 2000 remainder, paid in full.
    const bill = await MaintenanceExpense.create({
      supplier: supplier._id, car: car._id, type: 'loanPayment',
      amount: 2000, paidAmount: 2000, date: anchor,
      recurringKey: `obl:${loan?._id.toString()}`,
      recurringPeriod: periodOf(anchor),
      recurringObligation: loan?._id,
    } as any)
    await syncCarPaperObligations(car)
    const after = await MaintenanceExpense.findById(bill._id).lean()
    expect(after?.amount).toBe(2000)
    expect(after?.paidAmount).toBe(2000)
  })

  it('P1: paper expiry edit forward does not orphan an unpaid recorded period', async () => {
    const car = await makeCar('Renewal orphan car', {
      insuranceAmount: 4000, insuranceExpiryDate: at(-2),
    })
    await syncCarPaperObligations(car)
    const due = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const item = due.body.items.find((r: any) => r.kind === 'insurance'
      && r.car?._id === car._id.toString())
    expect(item).toBeDefined()
    const partial = await post('/api/recurring-obligations/record-payment').send({
      key: item.key, period: item.period,
      dueDate: new Date(item.dueDate).toISOString(),
      amount: 1000, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(), newExpiryDate: at(363).toISOString(),
    })
    expect(partial.status).toBe(201)
    // Operator edits the expiry forward in car detail before the
    // remaining 3000 is paid: the unpaid due must stay in the inbox.
    car.insuranceExpiryDate = at(363)
    await car.save()
    await syncCarPaperObligations(car)
    const dueAfter = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
    const itemAfter = dueAfter.body.items.find((r: any) => r.kind === 'insurance'
      && r.car?._id === car._id.toString() && r.period === item.period)
    expect(itemAfter).toBeDefined()
    expect(itemAfter.remainingAmount).toBe(3000)
  })

  it('P1: a fake schedule-complete key grants no allowance (oil itself is allowed since 28 Dec)', async () => {
    const car = await makeCar('Oil bypass car', {})
    const categories = await get('/api/maintenance-categories')
    const oilCategory = categories.body.find((r: any) => r.systemKey === 'oil')
    expect(oilCategory).toBeDefined()
    // 28 Dec 2026 (jyoti): manual oil is a money expense, so this
    // records - the fake key is not what lets it through.
    const fake = await post('/api/maintenance-expenses').send({
      car: car._id.toString(), category: oilCategory._id,
      amount: 300, date: new Date().toISOString(),
      idempotencyKey: `schedule-complete:${new mongoose.Types.ObjectId().toString()}`,
    })
    expect(fake.status).toBe(201)
    expect(fake.body.type).toBe('oil')
    // What the fake key must never do is resurrect an archived
    // category: the allowance only applies when the named schedule
    // really carries that category.
    const archived = await MaintenanceCategory.create({
      supplier: supplier._id, name: `Archived ${suffix}`,
      superCategory: 'others', active: false,
    } as any)
    const bypass = await post('/api/maintenance-expenses').send({
      car: car._id.toString(), category: archived._id.toString(),
      amount: 300, date: new Date().toISOString(),
      idempotencyKey: `schedule-complete:${new mongoose.Types.ObjectId().toString()}`,
    })
    expect(bypass.status).toBe(400)
    expect(String(bypass.text)).toContain('CATEGORY_NOT_AVAILABLE')
  })

  it('P1: Due pay expiry is asked only for car papers, not tax/custom Paper', () => {
    const source = fs.readFileSync(
      path.join(root, 'admin/src/components/RecurringObligations.tsx'), 'utf8',
    )
    // Backend refuses newExpiryDate for tax/other kinds, so forcing
    // it in the pay dialog makes those dues unpayable from the UI.
    expect(source).toContain('isCarPaperItem')
    expect(source).toMatch(/isCarPaperItem[\s\S]{0,400}RecurringObligationKind\.Insurance/)
  })
})
