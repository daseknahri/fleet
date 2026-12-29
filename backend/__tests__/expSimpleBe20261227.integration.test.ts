import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import Car from '../src/models/Car'
import CashSession from '../src/models/CashSession'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'

// 27 Dec 2026 (exp-simple BE) - the owner's four words, car AND agency:
// Paper / Credit / Recurrent / Fixed (one-time). Explicit scope
// car|agency, identity so two salaries same period both pay, agency
// paper reminds and never blocks a car, agency credit carries a
// balance, Fixed never renews, Recurrent does. Disposable in-memory
// Mongo, real HTTP (ownerLaneA mock pattern).
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async () => ({})),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_exp_simple' })) },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(),
  refundCapture: jest.fn(async () => ({})),
}))
const mockRedis = {
  eval: async () => [1, 999], on: () => undefined, quit: async () => undefined,
  disconnect: () => undefined, get: async () => null, set: async () => 'OK',
  del: async () => 0, expire: async () => 0, hgetall: async () => ({}),
  hmget: async () => [], hmset: async () => 'OK', exists: async () => 0,
  keys: async () => [],
}
jest.unstable_mockModule('../src/config/redis.js', () => ({
  default: mockRedis, redis: mockRedis,
}))

let app: any
let mongo: MongoMemoryServer
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const now = new Date()
const day5 = new Date(now.getFullYear(), now.getMonth(), 5, 12)
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const addMonths = (d: Date, m: number) => new Date(d.getFullYear(), d.getMonth() + m, d.getDate(), 12)
const iso = (d: Date) => d.toISOString()

let supplier: any
let ownerToken: string
let car: any
const post = (path: string) => appRequest(app).post(path).set(env.X_ACCESS_TOKEN, ownerToken)
const get = (path: string) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, ownerToken)
const dueItems = async (month: string) => {
  const res = await get(`/api/recurring-obligations/due?month=${month}`)
  expect(res.status).toBe(200)
  return res.body.items as any[]
}
const comingLater = async (month: string) => {
  const res = await get(`/api/recurring-obligations/due?month=${month}`)
  expect(res.status).toBe(200)
  return res.body.comingLater as any[]
}
const pay = (item: any, extra: Record<string, unknown> = {}) => post('/api/recurring-obligations/record-payment').send({
  key: item.key, period: item.period, dueDate: item.dueDate,
  method: 'bankTransfer', ...extra,
})

beforeAll(async () => {
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri('exp_simple_test'))
  app = (await import('../src/app')).default
  supplier = await User.create({
    email: `expsimple-owner-${suffix}@test.bookcars.ma`,
    fullName: 'Exp Simple Owner', language: 'fr',
    type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  const locationValue = await LocationValue.create({ language: 'en', value: `ExpSimple ${suffix}` })
  const location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  car = await Car.create({
    name: `ExpSimple car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 0, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5,
    blockOnPay: true, odometerKm: 50000,
  } as any)
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
    openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
})

afterAll(async () => {
  await mongoose.disconnect()
  await mongo.stop()
})

describe('simple expense model (paper/credit/recurrent/fixed, car|agency)', () => {
  it('agency Paper (patente): due + pay + new expiry/file, never blocks a car', async () => {
    const cat = await post('/api/maintenance-categories').send({ name: 'Patente', superCategory: 'paper' })
    expect(cat.status).toBe(201)
    const created = await post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'paper', category: cat.body._id,
      title: 'Patente', identity: 'patente', amount: 1200,
      frequency: 'annual', firstDueDate: iso(day5),
      paperExpiryDate: iso(day5), document: 'patente.pdf',
    })
    expect(created.status).toBe(201)
    expect(created.body.scope).toBe('agency')
    expect(created.body.expenseKind).toBe('paper')
    expect(created.body.car).toBeFalsy()
    expect(created.body.blocksCar).toBe(false)
    expect(new Date(created.body.paperExpiryDate).getDate()).toBe(5)

    const item = (await dueItems(monthKey(day5))).find((i) => i.title === 'Patente')
    expect(item).toBeTruthy()
    expect(item.scope).toBe('agency')
    expect(item.expenseKind).toBe('paper')
    expect(item.blocksCar).toBe(false)
    expect(item.car).toBeFalsy()
    expect(item.paperFiled).toBe(true)
    expect(item.remainingAmount).toBe(1200)

    const paid = await pay(item, { newExpiryDate: iso(addMonths(day5, 12)), document: 'patente-next.pdf' })
    expect(paid.status).toBe(201)
    expect(paid.body.expense.car).toBeFalsy()
    expect(paid.body.remainingAfter).toBe(0)

    const list = await get('/api/recurring-obligations')
    const row = list.body.find((r: any) => r.title === 'Patente')
    expect(row.document).toBe('patente-next.pdf')
    expect(new Date(row.paperExpiryDate).getFullYear()).toBe(day5.getFullYear() + 1)

    const nextYear = (await dueItems(monthKey(addMonths(day5, 12)))).find((i) => i.title === 'Patente')
    expect(nextYear.remainingAmount).toBe(1200)
    expect(new Date(nextYear.paperExpiryDate).getFullYear()).toBe(day5.getFullYear() + 1)
  })

  it('explicit scope: mismatch and missing scope on the simple door are refused', async () => {
    const base = { expenseKind: 'recurrent', kind: 'other', title: 'Scope probe', amount: 100, frequency: 'monthly', firstDueDate: iso(day5) }
    expect((await post('/api/recurring-obligations').send({ ...base, scope: 'agency', car: car._id.toString() })).status).toBe(400)
    expect((await post('/api/recurring-obligations').send({ ...base, scope: 'car' })).status).toBe(400)
    expect((await post('/api/recurring-obligations').send({ ...base })).status).toBe(400)
    const carRow = await post('/api/recurring-obligations').send({ ...base, scope: 'car', car: car._id.toString(), title: 'Car parking' })
    expect(carRow.status).toBe(201)
    expect(carRow.body.scope).toBe('car')
  })

  it('agency Credit (business loan): balance, pay down, end required, no car', async () => {
    const noEnd = await post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'credit', kind: 'loan', title: 'Loan no end',
      identity: 'loan-no-end', amount: 1000, frequency: 'monthly', firstDueDate: iso(day5),
    })
    expect(noEnd.status).toBe(400)

    const created = await post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'credit', kind: 'loan', title: 'Business loan',
      identity: 'loan-1', amount: 1000, frequency: 'monthly',
      firstDueDate: iso(day5), paymentsCount: 3,
    })
    expect(created.status).toBe(201)
    expect(created.body.scope).toBe('agency')
    expect(created.body.expenseKind).toBe('credit')
    expect(created.body.creditBalance).toBe(3000)
    expect(created.body.paymentsRemaining).toBe(3)

    const item = (await dueItems(monthKey(day5))).find((i) => i.title === 'Business loan')
    expect(item.creditBalance).toBe(3000)
    expect(item.car).toBeFalsy()
    const paid = await pay(item)
    expect(paid.status).toBe(201)
    expect(paid.body.expense.car).toBeFalsy()
    expect(paid.body.expense.type).toBe('loanPayment')

    const after = (await dueItems(monthKey(day5))).find((i) => i.title === 'Business loan')
    expect(after.creditBalance).toBe(2000)
    expect(after.paymentsRemaining).toBe(2)
    // Fourth month: contract finished - no occurrence is generated
    // for it (earlier unpaid instalments still show overdue).
    const fourthPeriod = monthKey(addMonths(day5, 3))
    const fourth = (await dueItems(fourthPeriod)).filter((i) => i.title === 'Business loan' && i.period === fourthPeriod)
    expect(fourth).toHaveLength(0)
    const laterLoan = (await comingLater(monthKey(day5))).filter((i) => i.title === 'Business loan')
    expect(laterLoan.every((i: any) => i.period <= monthKey(addMonths(day5, 2)))).toBe(true)
  })

  it('Fixed is one-time: unpaid one-off in To pay, pay via expense payments, never renews', async () => {
    const cat = await post('/api/maintenance-categories').send({ name: 'Office repair' })
    expect(cat.status).toBe(201)
    // Fixed on the obligation door is refused with a pointer.
    const wrongDoor = await post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'fixed', category: cat.body._id,
      title: 'Office door repair', amount: 500, firstDueDate: iso(day5),
    })
    expect(wrongDoor.status).toBe(400)
    expect(wrongDoor.text).toContain('EXPENSE_KIND_FIXED_USE_EXPENSE')

    const created = await post('/api/maintenance-expenses').send({
      scope: 'agency', expenseKind: 'fixed', category: cat.body._id,
      identity: 'door-1', vendor: 'Office door repair', amount: 500,
      date: iso(day5), idempotencyKey: `exp-simple-door-${suffix}`,
    })
    expect(created.status).toBe(201)
    expect(created.body.expenseKind).toBe('fixed')
    expect(created.body.scope).toBe('agency')

    const item = (await dueItems(monthKey(day5))).find((i) => i.title === 'Office door repair')
    expect(item).toBeTruthy()
    expect(item.source).toBe('expense')
    expect(item.expenseKind).toBe('fixed')
    expect(item.frequency).toBe('once')
    expect(item.remainingAmount).toBe(500)
    expect(item.expenseId).toBe(created.body._id)

    const paid = await post(`/api/maintenance-expenses/${created.body._id}/payments`).send({
      date: iso(new Date()), amount: 500, method: 'bankTransfer',
      idempotencyKey: `exp-simple-door-pay-${suffix}`,
    })
    expect(paid.status).toBe(201)
    for (const m of [0, 1, 12]) {
      const later = (await dueItems(monthKey(addMonths(day5, m)))).filter((i) => i.title === 'Office door repair' && i.remainingAmount > 0)
      expect(later).toHaveLength(0)
    }
  })

  it('Coming later: setup beyond +30d visible immediately; cashflow dueUnpaid unchanged', async () => {
    const cat = await post('/api/maintenance-categories').send({ name: 'RC pro', superCategory: 'paper' })
    expect(cat.status).toBe(201)
    const expiry = addMonths(day5, 8)
    const created = await post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'paper', category: cat.body._id,
      title: 'RC professionnelle', identity: 'rc-pro', amount: 2400,
      firstDueDate: iso(expiry), paperExpiryDate: iso(expiry),
    })
    expect(created.status).toBe(201)
    expect(created.body.frequency).toBe('annual')
    const items = await dueItems(monthKey(day5))
    expect(items.find((i) => i.title === 'RC professionnelle')).toBeFalsy()
    const later = (await comingLater(monthKey(day5))).find((i) => i.title === 'RC professionnelle')
    expect(later).toBeTruthy()
    expect(later.status).toBe('upcoming')
    expect(later.remainingAmount).toBe(2400)
    expect(new Date(later.dueDate).getMonth()).toBe(expiry.getMonth())
    const list = await get('/api/recurring-obligations')
    const row = list.body.find((r: any) => r.title === 'RC professionnelle')
    expect(new Date(row.nextDueDate).getMonth()).toBe(expiry.getMonth())
    const cashflow = await get(`/api/recurring-obligations/cashflow?month=${monthKey(day5)}`)
    expect(cashflow.status).toBe(200)
    // Coming-later money is not due-unpaid.
    const dueUnpaidTitles = items.filter((i) => i.remainingAmount > 0 && i.status !== 'upcoming' && i.source !== 'expense')
    expect(cashflow.body.dueUnpaidTotal).toBe(
      Math.round(dueUnpaidTitles.reduce((sum: number, i: any) => sum + i.remainingAmount, 0) * 100) / 100,
    )
  })

  it('identical agency rent warns once, confirm creates; identity tells leases apart', async () => {
    const cats = await get('/api/maintenance-categories')
    const rent = cats.body.find((c: any) => c.systemKey === 'rent')
    const mk = (extra: Record<string, unknown> = {}) => post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'recurrent', category: rent._id,
      title: 'Office rent', amount: 4000, frequency: 'monthly',
      firstDueDate: iso(day5), ...extra,
    })
    expect((await mk()).status).toBe(201)
    const warn = await mk()
    expect(warn.status).toBe(409)
    expect(warn.text).toContain('NATURAL_DUPLICATE_SUSPECTED')
    expect((await mk({ identity: 'lease-2' })).status).toBe(201)
  })

  it('duplicate identity: two salaries same period both pay; same employee twice refused; recurrent renews', async () => {
    const cats = await get('/api/maintenance-categories')
    const salaries = cats.body.find((c: any) => c.systemKey === 'salaries')
    expect(salaries).toBeTruthy()
    const mk = (identity: string) => post('/api/recurring-obligations').send({
      scope: 'agency', expenseKind: 'recurrent', category: salaries._id,
      title: `Salary ${identity}`, identity, amount: 3000,
      frequency: 'monthly', firstDueDate: iso(day5),
    })
    expect((await mk('Ahmed')).status).toBe(201)
    expect((await mk('Sara')).status).toBe(201)
    const dup = await mk(' ahmed ')
    expect(dup.status).toBe(409)
    expect(dup.text).toContain('RECURRING_DUPLICATE_IDENTITY')

    const items = (await dueItems(monthKey(day5))).filter((i) => i.title.startsWith('Salary ') && i.period === monthKey(day5))
    expect(items).toHaveLength(2)
    for (const item of items) {
      expect((await pay(item)).status).toBe(201)
    }
    const next = (await dueItems(monthKey(addMonths(day5, 1)))).filter((i) => i.title.startsWith('Salary ') && i.period === monthKey(addMonths(day5, 1)))
    expect(next).toHaveLength(2)
    expect(next.every((i: any) => i.remainingAmount === 3000)).toBe(true)
  })

  it('plain expense door: fixed + explicit scope + identity; recurrent refused there', async () => {
    const cats = await get('/api/maintenance-categories')
    const salaries = cats.body.find((c: any) => c.systemKey === 'salaries')
    const bonus = await post('/api/maintenance-expenses').send({
      scope: 'agency', expenseKind: 'fixed', identity: 'bonus-ahmed',
      category: salaries._id, date: iso(day5), amount: 500,
      idempotencyKey: `exp-simple-bonus-${suffix}`,
    })
    expect(bonus.status).toBe(201)
    expect(bonus.body.scope).toBe('agency')
    expect(bonus.body.expenseKind).toBe('fixed')
    expect(bonus.body.identity).toBe('bonus-ahmed')
    expect(bonus.body.car).toBeFalsy()

    const mismatch = await post('/api/maintenance-expenses').send({
      scope: 'agency', expenseKind: 'fixed', car: car._id.toString(),
      category: salaries._id, date: iso(day5), amount: 10,
      idempotencyKey: `exp-simple-mismatch-${suffix}`,
    })
    expect(mismatch.status).toBe(400)
    const recurrent = await post('/api/maintenance-expenses').send({
      scope: 'agency', expenseKind: 'recurrent',
      category: salaries._id, date: iso(day5), amount: 10,
      idempotencyKey: `exp-simple-recurrent-${suffix}`,
    })
    expect(recurrent.status).toBe(400)
  })
})
