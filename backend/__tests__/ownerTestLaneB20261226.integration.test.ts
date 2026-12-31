import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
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
import MaintenanceCategoryAudit from '../src/models/MaintenanceCategoryAudit'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import NotificationDelivery from '../src/models/NotificationDelivery'
import RecurringObligation from '../src/models/RecurringObligation'
import User from '../src/models/User'
import { syncCarPaperObligations } from '../src/utils/carPaperObligations'
import { expiredDocumentOf } from '../src/utils/maintenanceSchedule'
import { runAutoReminderPass } from '../src/utils/autoReminders'
import { getFinancingPaidByCar } from '../src/utils/financingPaid'

// Owner test lane B (26 Dec 2026, prod 26c3eb59): one disposable
// owner journey over Paper/Credit/Others supercategories -
// subcategory add/edit/move/delete, auto due, pay method at pay,
// Paid/Paper chips, expired block, credit balance, oil with no
// duplicate obligation, notifications, Arabic RTL + compact UI.
// Disposable supplier/car only; afterAll removes every row and the
// disposable Mongo container is removed by the runner script.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const day = 86400000
const at = (offset: number) => new Date(Date.now() + offset * day)
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

let supplier: any
let ownerToken: string
let location: any
let locationValue: any
let car: any
let parkingCategory: any
let parkingObligation: any

const post = (p: string) => appRequest(app).post(p).set(env.X_ACCESS_TOKEN, ownerToken)
const put = (p: string) => appRequest(app).put(p).set(env.X_ACCESS_TOKEN, ownerToken)
const get = (p: string) => appRequest(app).get(p).set(env.X_ACCESS_TOKEN, ownerToken)
const del = (p: string) => appRequest(app).delete(p).set(env.X_ACCESS_TOKEN, ownerToken)
const dueItems = async () => {
  const res = await get(`/api/recurring-obligations/due?month=${monthKey()}`)
  expect(res.status).toBe(200)
  return res.body.items as any[]
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await User.create({
    email: `ownerb-${suffix}@test.bookcars.ma`, fullName: 'Owner B',
    language: 'ar', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  locationValue = await LocationValue.create({ language: 'en', value: `OwnerB ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  car = await Car.create({
    name: `OwnerB car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 5000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Manual,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
    blockOnPay: true, odometerKm: 50000, licensePlate: '12345-B-6',
    insuranceAmount: 6000, insuranceExpiryDate: at(-1),
    vignetteAmount: 700, vignetteExpiryDate: at(10),
    technicalInspectionAmount: 350, technicalInspectionExpiryDate: at(20),
    gpsAmount: 600, gpsExpiryDate: at(-2),
    otherDocumentExpiryDate: at(90),
    documents: [{ kind: 'insurance', file: 'old-insurance.pdf', expiryDate: at(-1) }],
    financing: {
      type: bookcarsTypes.CarFinancingType.Credit, instalmentAmount: 2500,
      firstDueDate: at(-40), durationMonths: 12, lender: 'BankCo', autoDebit: true,
    },
  } as any)
  for (const account of [bookcarsTypes.CashAccountType.Bank, bookcarsTypes.CashAccountType.Cash]) {
    await CashSession.create({
      supplier: supplier._id, account,
      currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
      openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
    } as any)
  }
  // The car-save door: sync is what a car save calls.
  await syncCarPaperObligations(car)
})

afterAll(async () => {
  await NotificationDelivery.deleteMany({ supplier: supplier._id })
  await Notification.deleteMany({ user: supplier._id })
  await NotificationCounter.deleteMany({ user: supplier._id })
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await MaintenanceSchedule.deleteMany({ supplier: supplier._id })
  await MaintenanceCategoryAudit.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Car.deleteMany({ _id: car._id })
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await User.deleteMany({ _id: supplier._id })
  const left = await Promise.all([
    Car.countDocuments({ supplier: supplier._id }),
    RecurringObligation.countDocuments({ supplier: supplier._id }),
    MaintenanceExpense.countDocuments({ supplier: supplier._id }),
    MaintenanceCategory.countDocuments({ supplier: supplier._id }),
    Notification.countDocuments({ user: supplier._id }),
  ])
  if (left.some((n) => n !== 0)) {
    throw new Error(`disposable cleanup left rows: ${left.join(',')}`)
  }
  await databaseHelper.close()
})

describe('owner lane B: supercategories', () => {
  it('auto due: Paper/Credit/Others appear from the car, grouped, advance-30', async () => {
    const items = await dueItems()
    const insurance = items.find((r) => r.kind === 'insurance')
    const vignette = items.find((r) => r.kind === 'vignette')
    const visite = items.find((r) => r.kind === 'visite')
    const gps = items.find((r) => r.title === 'GPS')
    const loans = items.filter((r) => r.superCategory === 'credit')
    expect(insurance?.superCategory).toBe('paper')
    expect(insurance?.status).toBe('overdue')
    expect(insurance?.paperFiled).toBe(false)
    expect(vignette?.superCategory).toBe('paper')
    expect(vignette?.status).toBe('upcoming')
    expect(visite?.superCategory).toBe('paper')
    expect(gps?.superCategory).toBe('others')
    expect(loans.length).toBeGreaterThan(0)
    expect(loans[0].autoDebit).toBe(true)
    // Auto-debit is a method, not proof paid.
    expect(loans[0].paidAmount).toBe(0)
    expect(loans[0].remainingAmount).toBe(2500)
    // Exactly the three supercategories, nothing else.
    expect([...new Set(items.map((r) => r.superCategory))].sort())
      .toEqual(['credit', 'others', 'paper'])
  })

  it('subcategory add/edit/move: owner type carries its group into Due', async () => {
    const created = await post('/api/maintenance-categories').send({
      name: `Parking ${suffix}`, superCategory: 'others',
    })
    expect(created.status).toBe(201)
    expect(created.body.superCategory).toBe('others')
    parkingCategory = created.body

    const duplicate = await post('/api/maintenance-categories').send({
      name: ` parking  ${suffix} `, superCategory: 'paper',
    })
    expect(duplicate.status).toBe(409)

    const obligation = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: parkingCategory._id, amount: 200,
      frequency: 'monthly', firstDueDate: at(3).toISOString(),
    })
    expect(obligation.status).toBe(201)
    expect(obligation.body.superCategory).toBe('others')
    parkingObligation = obligation.body
    let item = (await dueItems()).find((r) => r.category === parkingCategory._id)
    expect(item?.superCategory).toBe('others')
    expect(item?.remainingAmount).toBe(200)

    // Rename + move Others -> Paper: Due grouping follows the
    // subcategory's stored choice (kind stays the 'other' mirror).
    const moved = await put(`/api/maintenance-categories/${parkingCategory._id}`).send({
      name: `Parking paper ${suffix}`, superCategory: 'paper',
    })
    expect(moved.status).toBe(200)
    expect(moved.body.superCategory).toBe('paper')
    item = (await dueItems()).find((r) => r.category === parkingCategory._id)
    expect(item?.superCategory).toBe('paper')
    expect(item?.categoryName).toBe(`Parking paper ${suffix}`)

    // Move back to Others for the pay journey; system super is fixed.
    const back = await put(`/api/maintenance-categories/${parkingCategory._id}`).send({
      name: `Parking ${suffix}`, superCategory: 'others',
    })
    expect(back.status).toBe(200)
    const categories = await get('/api/maintenance-categories')
    const insuranceCat = categories.body.find((r: any) => r.systemKey === 'insurance')
    expect(insuranceCat.superCategory).toBe('paper')
    const fixed = await put(`/api/maintenance-categories/${insuranceCat._id}`).send({
      name: insuranceCat.name, superCategory: 'others',
    })
    expect(fixed.status).toBe(400)
    expect(fixed.text).toContain('SUPER_CATEGORY_FIXED')
  })

  it('subcategory delete: in-use and system refused, unused deleted with audit', async () => {
    const inUse = await del(`/api/maintenance-categories/${parkingCategory._id}`)
      .send({ reason: 'owner test cleanup' })
    expect(inUse.status).toBe(409)
    expect(inUse.text).toContain('in use')

    const categories = await get('/api/maintenance-categories')
    const oilCat = categories.body.find((r: any) => r.systemKey === 'oil')
    const systemDelete = await del(`/api/maintenance-categories/${oilCat._id}`)
      .send({ reason: 'owner test cleanup' })
    expect(systemDelete.status).toBe(409)

    const temp = await post('/api/maintenance-categories').send({
      name: `Temp ${suffix}`, superCategory: 'credit',
    })
    expect(temp.status).toBe(201)
    const noReason = await del(`/api/maintenance-categories/${temp.body._id}`).send({})
    expect(noReason.status).toBe(400)
    const removed = await del(`/api/maintenance-categories/${temp.body._id}`)
      .send({ reason: 'owner test cleanup' })
    expect(removed.status).toBe(200)
    const audit = await get(`/api/maintenance-categories/${temp.body._id}/audit`)
    expect(audit.status).toBe(200)
    expect(audit.body.length).toBe(1)
    const after = await get('/api/maintenance-categories')
    expect(after.body.some((r: any) => r._id === temp.body._id)).toBe(false)
  })

  it('expired block: insurance blocks, GPS/missing never, expiry day is valid', async () => {
    const saved = await Car.findById(car._id).lean()
    expect(expiredDocumentOf(saved as any)?.label).toBe('Insurance')
    expect(expiredDocumentOf({ gpsExpiryDate: at(-30) } as any)).toBeNull()
    expect(expiredDocumentOf({} as any)).toBeNull()
    expect(expiredDocumentOf({ insuranceExpiryDate: new Date() } as any)).toBeNull()
    // Paper expiring during the rental blocks; return on expiry day ok.
    expect(expiredDocumentOf(
      { vignetteExpiryDate: at(10) } as any,
      { from: at(1), to: at(12) },
    )?.label).toBe('Vignette')
    expect(expiredDocumentOf(
      { vignetteExpiryDate: at(10) } as any,
      { from: at(1), to: at(10) },
    )).toBeNull()
  })

  it('pay method + chips: partial paper pay keeps block, full pay unblocks, file chip separate', async () => {
    const insurance = (await dueItems()).find((r) => r.kind === 'insurance')
    const badMethod = await post('/api/recurring-obligations/record-payment').send({
      key: insurance.key, period: insurance.period,
      dueDate: new Date(insurance.dueDate).toISOString(),
      amount: 100, method: 'bitcoin', date: new Date().toISOString(), // 'cheque' valid since exact lane C
    })
    expect(badMethod.status).toBe(400)

    const newExpiry = at(364)
    const partial = await post('/api/recurring-obligations/record-payment').send({
      key: insurance.key, period: insurance.period,
      dueDate: new Date(insurance.dueDate).toISOString(),
      amount: 2000, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(), newExpiryDate: newExpiry.toISOString(),
    })
    expect(partial.status).toBe(201)
    expect(partial.body.payment.method).toBe('bankTransfer')
    expect(partial.body.remainingAfter).toBe(4000)

    // Partial: still expired/blocked, Due shows partial, paper not filed.
    let saved = await Car.findById(car._id).lean()
    expect(expiredDocumentOf(saved as any)?.label).toBe('Insurance')
    let item = (await dueItems()).find((r) => r.kind === 'insurance')
    expect(item?.status).toBe('partial')
    expect(item?.paidAmount).toBe(2000)
    expect(item?.paperFiled).toBe(false)

    // Top-up in cash (method chosen at pay): full pay applies the
    // stored new expiry and unblocks; the FILE is still the old one.
    const topUp = await post('/api/recurring-obligations/record-payment').send({
      key: insurance.key, period: insurance.period,
      dueDate: new Date(insurance.dueDate).toISOString(),
      amount: 4000, method: bookcarsTypes.RentalPaymentMethod.Cash,
      date: new Date().toISOString(),
    })
    expect(topUp.status).toBe(201)
    expect(topUp.body.payment.method).toBe('cash')
    expect(topUp.body.remainingAfter).toBe(0)
    saved = await Car.findById(car._id).lean()
    expect(new Date(saved?.insuranceExpiryDate as Date).getTime()).toBeGreaterThan(Date.now())
    expect(expiredDocumentOf(saved as any)).toBeNull()

    const ownerCar = await get(`/api/car/${car._id}/ar`)
    expect(ownerCar.status).toBe(200)
    const row = ownerCar.body.paperRows.find((r: any) => r.kind === 'insurance')
    expect(row.paid).toBe(true)
    expect(row.paperFiled).toBe(false)

    // Both methods landed as payment rows + cash movements.
    const payments = await MaintenanceExpensePayment.find({ supplier: supplier._id })
      .sort({ createdAt: 1 }).lean()
    expect(payments.map((p) => p.method)).toEqual(['bankTransfer', 'cash'])
    expect(await CashMovement.countDocuments({ supplier: supplier._id })).toBe(2)

    // Re-paying the settled period refuses (no double post).
    const again = await post('/api/recurring-obligations/record-payment').send({
      key: insurance.key, period: insurance.period,
      dueDate: new Date(insurance.dueDate).toISOString(),
      amount: 100, method: bookcarsTypes.RentalPaymentMethod.Cash,
      date: new Date().toISOString(),
    })
    // Anchor moved to the new expiry, so the old period is refused
    // as an invalid period - either way no second posting.
    expect(again.status).toBe(400)
    expect(again.text).toContain('RECURRING_INVALID_PERIOD')
    expect(await MaintenanceExpensePayment.countDocuments({ supplier: supplier._id })).toBe(2)
  })

  it('credit balance: partial reduces remaining, overpay refused, balance reads recorded only', async () => {
    const loan = (await dueItems())
      .filter((r) => r.superCategory === 'credit')
      .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())[0]
    expect(loan).toBeDefined()

    const overpay = await post('/api/recurring-obligations/record-payment').send({
      key: loan.key, period: loan.period,
      dueDate: new Date(loan.dueDate).toISOString(),
      amount: 2501, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(),
    })
    expect(overpay.status).toBe(409)
    expect(overpay.text).toContain('RECURRING_OVERPAY')

    const partial = await post('/api/recurring-obligations/record-payment').send({
      key: loan.key, period: loan.period,
      dueDate: new Date(loan.dueDate).toISOString(),
      amount: 1000, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(),
    })
    expect(partial.status).toBe(201)
    expect(partial.body.remainingAfter).toBe(1500)

    const item = (await dueItems()).find(
      (r) => r.superCategory === 'credit' && r.period === loan.period,
    )
    expect(item?.status).toBe('partial')
    expect(item?.paidAmount).toBe(1000)
    expect(item?.remainingAmount).toBe(1500)

    // Balance: 12 x 2500 = 30000 total, 1000 recorded, auto-debit
    // does not invent the rest.
    const paidByCar = await getFinancingPaidByCar([car._id])
    const saved = await Car.findById(car._id).lean()
    const schedule = bookcarsHelper.financingSchedule(
      saved?.financing as any, new Date(), paidByCar.get(car._id.toString()) || 0,
    )
    expect(schedule.totalInstalments).toBe(30000)
    expect(schedule.paidAmount).toBe(1000)
    expect(schedule.remainingAmount).toBe(29000)
    expect(schedule.paymentsMade).toBe(0)
    expect(schedule.overdueAmount).toBeGreaterThan(0)
  })

  it('others pay: changed amount at pay becomes the recurrent amount', async () => {
    const item = (await dueItems()).find((r) => r.category === parkingCategory._id)
    const pay = await post('/api/recurring-obligations/record-payment').send({
      key: item.key, period: item.period,
      dueDate: new Date(item.dueDate).toISOString(),
      amount: 260, method: bookcarsTypes.RentalPaymentMethod.Card,
      date: new Date().toISOString(),
    })
    expect(pay.status).toBe(201)
    const obligation = await RecurringObligation.findById(parkingObligation._id).lean()
    expect(obligation?.amount).toBe(260)
  })

  it('maintenance/oil: recurrent oil allowed once, manual duplicate warned, complete rolls once', async () => {
    const categories = await get('/api/maintenance-categories')
    const oilCat = categories.body.find((r: any) => r.systemKey === 'oil')
    expect(oilCat.superCategory).toBe('others')

    // 28 Dec 2026 (jyoti): recurrent oil is a money expense.
    const recurrentOil = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: oilCat._id, amount: 300,
      frequency: 'annual', firstDueDate: at(30).toISOString(),
    })
    expect(recurrentOil.status).toBe(201)
    const recurrentOilDuplicate = await post('/api/recurring-obligations').send({
      car: car._id.toString(), category: oilCat._id, amount: 300,
      frequency: 'annual', firstDueDate: at(30).toISOString(),
    })
    expect(recurrentOilDuplicate.status).toBe(409)
    expect(recurrentOilDuplicate.text).toContain('RECURRING_DUPLICATE_CATEGORY')

    // Manual oil beside the active recurrent oil: duplicate warning.
    const manualOil = await post('/api/maintenance-expenses').send({
      car: car._id.toString(), category: oilCat._id, type: 'oil',
      amount: 300, date: new Date().toISOString(),
    })
    expect(manualOil.status).toBe(409)
    expect(manualOil.text).toContain('NATURAL_DUPLICATE_SUSPECTED')

    const schedule = await MaintenanceSchedule.create({
      supplier: supplier._id, car: car._id, category: oilCat._id,
      title: 'Oil', type: 'oil', intervalKm: 10000, lastServiceMileage: 50000,
      nextDueMileage: 60000, nextDueDate: at(-1), active: true,
      status: bookcarsTypes.MaintenanceScheduleStatus.Overdue,
    } as any)
    const complete = await post(`/api/maintenance-schedules/${schedule._id}/complete-service`).send({
      serviceDate: new Date().toISOString(), odometerKm: 60500,
    })
    expect(complete.status).toBe(200)
    expect(complete.body.nextSchedule).toBeTruthy()
    expect(complete.body.nextSchedule.nextDueMileage).toBe(70500)

    const again = await post(`/api/maintenance-schedules/${schedule._id}/complete-service`).send({
      serviceDate: new Date().toISOString(), odometerKm: 60600,
    })
    expect(again.status).toBe(409)

    // Exactly one next oil schedule, and exactly one oil obligation.
    expect(await MaintenanceSchedule.countDocuments({
      supplier: supplier._id, car: car._id, category: oilCat._id,
      status: { $ne: bookcarsTypes.MaintenanceScheduleStatus.Completed },
    })).toBe(1)
    expect(await RecurringObligation.countDocuments({
      supplier: supplier._id, car: car._id, category: oilCat._id,
    })).toBe(1)
    const saved = await Car.findById(car._id).lean()
    expect(saved?.odometerKm).toBe(60500)
  })

  it('notifications: paper/credit/GPS/schedule notify once, dedupe on re-run', async () => {
    // Re-expire vignette soon + keep credit overdue + GPS expired:
    // insurance was renewed above, so it must NOT notify as expired.
    await Car.updateOne({ _id: car._id }, { $set: { vignetteExpiryDate: at(5) } })
    const first = await runAutoReminderPass(new Date(), { force: true })
    expect(first.expiries).toBeGreaterThan(0)
    const notes = await Notification.find({ user: supplier._id }).lean()
    const messages = notes.map((n) => n.message).join('\n')
    expect(messages).toContain('Vignette')
    expect(messages).toContain('GPS')
    expect(messages).toContain('Credit payment overdue')
    expect(messages).not.toContain('Insurance')
    const countAfterFirst = notes.length
    expect(countAfterFirst).toBeGreaterThan(0)

    await runAutoReminderPass(new Date(), { force: true })
    expect(await Notification.countDocuments({ user: supplier._id }))
      .toBe(countAfterFirst)
  })

  it('GPS pay renews the GPS date: paid GPS stops expiring/notifying', async () => {
    const gps = (await dueItems()).find((r) => r.title === 'GPS')
    expect(gps).toBeDefined()
    expect(gps.superCategory).toBe('others')
    expect(gps.autoSource).toBe('car:gps')
    const newExpiry = at(363)
    const pay = await post('/api/recurring-obligations/record-payment').send({
      key: gps.key, period: gps.period,
      dueDate: new Date(gps.dueDate).toISOString(),
      amount: 600, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
      date: new Date().toISOString(), newExpiryDate: newExpiry.toISOString(),
    })
    expect(pay.status).toBe(201)
    const saved = await Car.findById(car._id).lean()
    expect(new Date(saved?.gpsExpiryDate as Date).getTime()).toBeGreaterThan(Date.now())
    // GPS still never blocks, and the next due is the renewed date.
    expect(expiredDocumentOf(saved as any)).toBeNull()
    // Renewed anchor is ~1 year out: beyond advance-30, so no GPS
    // row in the inbox until it approaches again.
    const next = (await dueItems()).find((r) => r.title === 'GPS')
    expect(next).toBeUndefined()
    const gpsObligation = await RecurringObligation.findOne({
      supplier: supplier._id, autoSource: 'car:gps',
    }).lean()
    expect(new Date(gpsObligation?.firstDueDate as Date).getTime())
      .toBeGreaterThan(Date.now() + 300 * day)
    const gpsNotesBefore = await Notification.countDocuments({
      user: supplier._id, message: /GPS/,
    })
    await runAutoReminderPass(new Date(), { force: true })
    expect(await Notification.countDocuments({
      user: supplier._id, message: /GPS/,
    })).toBe(gpsNotesBefore)
    // UI asks the new date for the GPS auto row (Others, not Paper).
    const due = read('admin/src/components/RecurringObligations.tsx')
    expect(due).toContain("item.autoSource === 'car:gps'")
  })

  it('Arabic RTL + compact UI: strings, logical CSS, 44px/16px, bidi plates', () => {
    const lang = read('admin/src/lang/recurring-obligations.ts')
    expect(lang).toContain('الأوراق')
    expect(lang).toContain('القرض')
    expect(lang).toContain('مصاريف أخرى')
    const css = read('admin/src/assets/css/car-media.css')
    expect(css).toContain('font-size: 16px')
    expect(css).toContain('min-height: 44px')
    expect(css).toContain('flex-wrap: wrap')
    // RTL-safe: logical properties, no physical left/right pinning
    // in the paper-row rules.
    const paperCss = css.slice(css.indexOf('.car-paper'))
    expect(paperCss).not.toMatch(/(margin|padding|inset)-(left|right)\s*:/)
    const due = read('admin/src/components/RecurringObligations.tsx')
    expect(due).toContain('<bdi dir="ltr">')
    expect(due).toContain('PAPER_FILED')
    expect(due).toContain('PAPER_REPLACE')
    const section = read('admin/src/components/CarExpensesSection.tsx')
    // Exact-copy lane C: one list, kind derives from supercategory.
    expect(section).toContain('form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper')
    expect(section).toContain('form.superCategory === bookcarsTypes.CarExpenseSuperCategory.Credit')
  })
})
