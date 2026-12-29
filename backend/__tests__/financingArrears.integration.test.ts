import 'dotenv/config'
import { jest } from '@jest/globals'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import { getFinancingPaidByCar } from '../src/utils/financingPaid'
import NotificationDelivery from '../src/models/NotificationDelivery'
import Notification from '../src/models/Notification'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import MaintenanceExpense from '../src/models/MaintenanceExpense'

// 22 Dec 2026 — financing arrears. Prepaid (down payment) + monthly
// instalments: remaining/arrears derive from RECORDED Loan payment
// expenses, not from the calendar alone. Before this, nextDueDate
// always rolled forward past missed instalments, so the dashboard
// overdue chip and the weekly overdue reminder could never fire.

const mailSendMock: any = jest.fn(async () => ({ messageId: 'financing-test-message-id' }))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12)
const loan = (overrides: Partial<bookcarsTypes.CarFinancing> = {}): bookcarsTypes.CarFinancing => ({
  type: bookcarsTypes.CarFinancingType.Credit,
  purchasePrice: 200000,
  downPayment: 50000,
  instalmentAmount: 3000,
  durationMonths: 60,
  firstDueDate: at(2026, 1, 15),
  ...overrides,
})

// Schedule dates are calendar days (local midnight); compare y/m/d.
const expectDay = (date: Date | undefined, year: number, month: number, day: number) => {
  expect(date).toBeDefined()
  expect([date!.getFullYear(), date!.getMonth() + 1, date!.getDate()]).toEqual([year, month, day])
}

describe('financingSchedule — prepaid + monthly, recorded payments', () => {
  it('normal schedule: down payment prepaid, 12 instalments recorded paid', () => {
    const schedule = bookcarsHelper.financingSchedule(loan(), at(2026, 12, 22), 36000)
    expect(schedule.financedAmount).toBe(150000)
    expect(schedule.totalInstalments).toBe(180000)
    expect(schedule.paymentsMade).toBe(12)
    expect(schedule.paymentsLeft).toBe(48)
    expect(schedule.remainingAmount).toBe(144000)
    expectDay(schedule.nextDueDate, 2027, 1, 15)
    expect(schedule.overdueAmount).toBe(0)
    expect(schedule.overdueCount).toBe(0)
    expect(schedule.finished).toBe(false)
  })

  it('arrears: two missed instalments stay overdue with amount and days', () => {
    const schedule = bookcarsHelper.financingSchedule(loan(), at(2026, 12, 22), 30000)
    expect(schedule.paymentsMade).toBe(10)
    expect(schedule.overdueCount).toBe(2)
    expect(schedule.overdueAmount).toBe(6000)
    expectDay(schedule.overdueSince, 2026, 11, 15)
    expect(schedule.overdueDays).toBe(37)
    // Oldest unpaid due date, in the past — the dashboard queue and
    // the weekly reminder key off this date.
    expectDay(schedule.nextDueDate, 2026, 11, 15)
    expect(schedule.remainingAmount).toBe(150000)
    // Arrears 6000 + the 15 Jan instalment inside 30 days.
    expect(schedule.amountDueWithin30Days).toBe(9000)
  })

  it('partial payment leaves the part-paid instalment overdue for the rest', () => {
    const schedule = bookcarsHelper.financingSchedule(
      loan({ instalmentAmount: 3000, durationMonths: 12, firstDueDate: at(2026, 10, 15) }),
      at(2026, 12, 22),
      4500,
    )
    expect(schedule.paymentsMade).toBe(1)
    // Oct/Nov/Dec dues are past (9000), 4500 recorded: 4500 arrears
    // across the part-paid November and unpaid December instalments.
    expect(schedule.overdueCount).toBe(2)
    expect(schedule.overdueAmount).toBe(4500)
    expectDay(schedule.overdueSince, 2026, 11, 15)
    expect(schedule.remainingAmount).toBe(31500)
  })

  it('due today is due, not overdue', () => {
    const schedule = bookcarsHelper.financingSchedule(
      loan({ firstDueDate: at(2026, 12, 22), durationMonths: 12 }),
      at(2026, 12, 22),
      0,
    )
    expect(schedule.overdueAmount).toBe(0)
    expectDay(schedule.nextDueDate, 2026, 12, 22)
    expect(schedule.amountDueWithin30Days).toBe(3000)
  })

  it('month-end anchor clamps without drifting (31 Jan -> 28 Feb -> 31 Mar)', () => {
    const base = loan({ instalmentAmount: 1000, durationMonths: 3, firstDueDate: at(2026, 1, 31) })
    const arrears = bookcarsHelper.financingSchedule(base, at(2026, 3, 1), 0)
    expect(arrears.overdueCount).toBe(2)
    expect(arrears.overdueAmount).toBe(2000)
    expectDay(arrears.overdueSince, 2026, 1, 31)
    expectDay(arrears.lastDueDate, 2026, 3, 31)
    const onePaid = bookcarsHelper.financingSchedule(base, at(2026, 3, 1), 1000)
    expect(onePaid.overdueAmount).toBe(1000)
    expectDay(onePaid.overdueSince, 2026, 2, 28)
    const twoPaid = bookcarsHelper.financingSchedule(base, at(2026, 3, 1), 2000)
    expect(twoPaid.overdueAmount).toBe(0)
    expectDay(twoPaid.nextDueDate, 2026, 3, 31)
  })

  it('paid off from recorded payments finishes early; overpayment clamps', () => {
    const base = loan({ instalmentAmount: 1000, durationMonths: 12, firstDueDate: at(2026, 1, 15) })
    const paidOff = bookcarsHelper.financingSchedule(base, at(2026, 6, 1), 12000)
    expect(paidOff.finished).toBe(true)
    expect(paidOff.remainingAmount).toBe(0)
    expect(paidOff.nextDueDate).toBeUndefined()
    expect(paidOff.overdueAmount).toBe(0)
    const overpaid = bookcarsHelper.financingSchedule(base, at(2026, 6, 1), 99999)
    expect(overpaid.finished).toBe(true)
    expect(overpaid.paidAmount).toBe(12000)
    expect(overpaid.remainingAmount).toBe(0)
  })

  it('first due long past with nothing recorded is all arrears, not finished', () => {
    const base = loan({ instalmentAmount: 1000, durationMonths: 6, firstDueDate: at(2025, 1, 15) })
    const schedule = bookcarsHelper.financingSchedule(base, at(2026, 12, 22), 0)
    expect(schedule.finished).toBe(false)
    expect(schedule.overdueCount).toBe(6)
    expect(schedule.overdueAmount).toBe(6000)
    expectDay(schedule.nextDueDate, 2025, 1, 15)
    expect(schedule.remainingAmount).toBe(6000)
    // 26 Dec money audit: auto-debit is a payment method, not proof
    // of payment. When recorded payments are supplied (here 0) the
    // recorded truth wins and the arrears stand; only a preview
    // with no recorded amount assumes past instalments were paid.
    const autoDebitRecorded = bookcarsHelper.financingSchedule({ ...base, autoDebit: true }, at(2026, 12, 22), 0)
    expect(autoDebitRecorded.finished).toBe(false)
    expect(autoDebitRecorded.overdueAmount).toBe(6000)
    expect(bookcarsHelper.financingSchedule({ ...base, autoDebit: true }, at(2026, 12, 22)).finished).toBe(true)
    expect(bookcarsHelper.financingSchedule(base, at(2026, 12, 22)).finished).toBe(true)
  })

  it('cash type never schedules, whatever stale loan fields remain', () => {
    const schedule = bookcarsHelper.financingSchedule(
      loan({ type: bookcarsTypes.CarFinancingType.Cash }),
      at(2026, 12, 22),
      0,
    )
    expect(schedule.finished).toBe(true)
    expect(schedule.nextDueDate).toBeUndefined()
    expect(schedule.remainingAmount).toBe(0)
    expect(schedule.overdueAmount).toBe(0)
  })

  it('zero / negative / fractional inputs fall back to guarded manual figures', () => {
    for (const bad of [
      loan({ instalmentAmount: 0 }),
      loan({ instalmentAmount: -3000 }),
      loan({ instalmentAmount: Number.NaN }),
      loan({ durationMonths: 0 }),
      loan({ durationMonths: -12 }),
      loan({ durationMonths: 2.5 }),
      loan({ firstDueDate: new Date('not-a-date') }),
    ]) {
      const schedule = bookcarsHelper.financingSchedule(bad, at(2026, 12, 22), 0)
      expect(schedule.nextDueDate).toBeUndefined()
      expect(schedule.remainingAmount ?? 0).toBeGreaterThanOrEqual(0)
      expect(schedule.overdueAmount ?? 0).toBe(0)
    }
    const manualOverdue = bookcarsHelper.financingSchedule(
      loan({ instalmentAmount: 0, remainingAmount: 9000, nextDueDate: at(2026, 12, 1) }),
      at(2026, 12, 22),
      0,
    )
    expect(manualOverdue.overdueAmount).toBe(9000)
    expect(manualOverdue.overdueDays).toBe(21)
    const manualPaidOff = bookcarsHelper.financingSchedule(
      loan({ instalmentAmount: 0, remainingAmount: 0, nextDueDate: at(2026, 12, 1) }),
      at(2026, 12, 22),
      0,
    )
    expect(manualPaidOff.finished).toBe(true)
    expect(manualPaidOff.nextDueDate).toBeUndefined()
    const manualNegative = bookcarsHelper.financingSchedule(
      loan({ instalmentAmount: 0, remainingAmount: -500 }),
      at(2026, 12, 22),
      0,
    )
    expect(manualNegative.remainingAmount).toBe(0)
  })

  it('down payment above price clamps financed amount, schedule still runs', () => {
    const schedule = bookcarsHelper.financingSchedule(
      loan({ purchasePrice: 100000, downPayment: 120000 }),
      at(2026, 12, 22),
      36000,
    )
    expect(schedule.financedAmount).toBe(0)
    expect(schedule.remainingAmount).toBe(144000)
  })
})

describe('financing arrears — recorded expenses + reminder dedupe', () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const oid = () => new mongoose.Types.ObjectId()
  let runAutoReminderPass: (now?: Date, opts?: { force?: boolean }) => Promise<{ expiries: number }>
  let supplier: any
  let location: any
  let arrearsCar: any
  let cashCar: any
  const fixtureUserIds: mongoose.Types.ObjectId[] = []
  const fixtureCarIds: mongoose.Types.ObjectId[] = []
  const fixtureLocationIds: mongoose.Types.ObjectId[] = []
  const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []

  const makeCar = async (name: string, financing: bookcarsTypes.CarFinancing) => {
    const car = await Car.create({
      name, supplier: supplier._id, minimumAge: 21,
      locations: [location._id], dailyPrice: 100, deposit: 0, available: true,
      type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
      collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
      financing,
    } as any)
    fixtureCarIds.push(car._id)
    return car
  }

  beforeAll(async () => {
    ;({ runAutoReminderPass } = await import('../src/utils/autoReminders'))
    await databaseHelper.connect(env.DB_URI, false, false)
    const passwordHash = await authHelper.hashPassword('Un1tTest5')
    supplier = await User.create({
      email: `financing-supplier-${suffix}@test.bookcars.ma`, fullName: 'Financing Supplier',
      language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Supplier,
      active: true, verified: true,
    } as any)
    fixtureUserIds.push(supplier._id)
    const value = await LocationValue.create({ language: 'en', value: `Financing ${suffix}` })
    fixtureLocationValueIds.push(value._id)
    location = await Location.create({ country: oid(), values: [value._id] })
    fixtureLocationIds.push(location._id)
    const firstDue = new Date(Date.now() - 40 * 86400000)
    arrearsCar = await makeCar(`Financing arrears car ${suffix}`, {
      type: bookcarsTypes.CarFinancingType.Credit,
      purchasePrice: 180000, downPayment: 30000,
      instalmentAmount: 1000, durationMonths: 12, firstDueDate: firstDue,
    })
    cashCar = await makeCar(`Financing cash car ${suffix}`, {
      type: bookcarsTypes.CarFinancingType.Cash,
      purchasePrice: 180000, downPayment: 180000,
      instalmentAmount: 1000, durationMonths: 12, firstDueDate: firstDue,
    })
  })

  afterAll(async () => {
    await NotificationDelivery.deleteMany({ supplier: supplier._id })
    await Notification.deleteMany({ user: supplier._id })
    await MaintenanceExpense.deleteMany({ supplier: supplier._id })
    await Car.deleteMany({ _id: { $in: fixtureCarIds } })
    await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
    await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
    await User.deleteMany({ _id: { $in: fixtureUserIds } })
    await databaseHelper.close()
  })

  it('recorded paid sum: legacy null paidAmount counts 0 (25 Dec maint money/dup), partial paidAmount counts, other types do not', async () => {
    await MaintenanceExpense.create({
      supplier: supplier._id, car: arrearsCar._id, date: new Date(),
      type: bookcarsTypes.MaintenanceExpenseType.LoanPayment, amount: 1000,
    } as any)
    await MaintenanceExpense.create({
      supplier: supplier._id, car: arrearsCar._id, date: new Date(),
      type: bookcarsTypes.MaintenanceExpenseType.LoanPayment, amount: 1000, paidAmount: 500,
    } as any)
    await MaintenanceExpense.create({
      supplier: supplier._id, car: arrearsCar._id, date: new Date(),
      type: bookcarsTypes.MaintenanceExpenseType.Fuel, amount: 777,
    } as any)
    await MaintenanceExpense.create({
      supplier: supplier._id, car: cashCar._id, date: new Date(),
      type: bookcarsTypes.MaintenanceExpenseType.LoanPayment, amount: 555,
    } as any)
    const paidByCar = await getFinancingPaidByCar([arrearsCar._id, cashCar._id])
    // 25 Dec 2026: an untracked (null paidAmount) bill is NOT paid —
    // only the tracked 500 covers the loan. Legacy null rows surface
    // as untracked in cash-flow/reports until backfilled by decision.
    expect(paidByCar.get(arrearsCar._id.toString())).toBe(500)
    expect(paidByCar.get(cashCar._id.toString()) ?? 0).toBe(0)
  })

  it('overdue credit reminder fires once per week, cash car never, recording payment stops it', async () => {
    const creditDeliveries = (carId: string) => NotificationDelivery.find({
      supplier: supplier._id,
      subjectId: carId,
      dedupeKey: new RegExp(`^credit:${carId}:`),
      channel: 'inApp',
      status: 'sent',
    }).lean()

    const now = new Date()
    await runAutoReminderPass(now, { force: true })
    const first = await creditDeliveries(arrearsCar._id.toString())
    // Paid 500 of 2000 due (legacy untracked 1000 no longer covers
    // an instalment): one aggregated arrears delivery of 1500.
    expect(first).toHaveLength(1)
    expect(first[0].body).toContain('1500')
    expect(first[0].dedupeKey).toContain(':overdue:')
    expect(await creditDeliveries(cashCar._id.toString())).toHaveLength(0)

    // Same week, second pass: dedupe claim taken, nothing new.
    await runAutoReminderPass(now, { force: true })
    expect(await creditDeliveries(arrearsCar._id.toString())).toHaveLength(1)

    // Record the missing money (partial 500->1000 and the legacy
    // untracked bill tracked as paid 1000): arrears cleared, next
    // due is weeks away, so the same week's pass sends nothing more.
    await MaintenanceExpense.updateOne(
      { supplier: supplier._id, car: arrearsCar._id, type: bookcarsTypes.MaintenanceExpenseType.LoanPayment, paidAmount: 500 },
      { paidAmount: 1000 },
    )
    await MaintenanceExpense.updateOne(
      { supplier: supplier._id, car: arrearsCar._id, type: bookcarsTypes.MaintenanceExpenseType.LoanPayment, paidAmount: null },
      { paidAmount: 1000 },
    )
    await runAutoReminderPass(now, { force: true })
    expect(await creditDeliveries(arrearsCar._id.toString())).toHaveLength(1)
  })
})
