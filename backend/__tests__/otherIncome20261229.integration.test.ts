import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as types from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import AgencyMembership from '../src/models/AgencyMembership'
import Car from '../src/models/Car'
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'

// REA Car-Pro #12 (29 Dec 2026) - manual other-income classification:
// category/car/method on a manual cash-in, journal sub-buckets, and
// report truth (other income in margin exactly once; owner float and
// unclassified legacy ins named and excluded; pending never counts;
// rent money never double-counted through the drawer).

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
let keyCounter = 0
const key = (prefix: string) => `oi-${prefix}-${suffix}-${keyCounter++}`

let supplier: env.User
let otherSupplier: env.User
let ownerToken: string
let counterToken: string
let car: env.Car
let foreignCar: env.Car
const ids: mongoose.Types.ObjectId[] = []

const get = (token: string, url: string) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, token)
const post = (token: string, url: string, body: unknown) => appRequest(app).post(url).set(env.X_ACCESS_TOKEN, token).send(body as object)

const openSession = async (account: types.CashAccountType, openingBalance = 0) => {
  const res = await post(ownerToken, '/api/cash/sessions', {
    account, openingBalance, openingDifferenceReason: 'OI fixture',
  })
  expect(res.status).toBe(201)
  return res.body as { _id: string }
}

const addMovement = (sessionId: string, body: Record<string, unknown>, token = ownerToken) => post(
  token,
  `/api/cash/sessions/${sessionId}/movements`,
  { date: new Date().toISOString(), idempotencyKey: key('mv'), ...body },
)

const journal = async (sessionId: string) => {
  const res = await get(ownerToken, `/api/cash/journal?sessionId=${sessionId}`)
  expect(res.status).toBe(200)
  return res.body
}

const summary = async () => {
  const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const res = await get(ownerToken, `/api/reports/summary?from=${from}&to=${to}`)
  expect(res.status).toBe(200)
  return res.body
}

const makeCar = async (owner: mongoose.Types.ObjectId, name: string) => {
  const doc = await new Car({
    name, supplier: owner, minimumAge: 21, licensePlate: `OI-${suffix.slice(0, 6)}-${name}`,
    locations: [new mongoose.Types.ObjectId()], dailyPrice: 100, deposit: 0,
    available: true, type: types.CarType.Diesel, gearbox: types.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: types.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: types.CarRange.Midi, multimedia: [], rating: 5,
  }).save()
  ids.push(doc._id)
  return doc
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await new User({
    email: `oi-${suffix}@test.bookcars.ma`, fullName: 'OI Fixture', language: 'fr',
    type: types.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  }).save()
  otherSupplier = await new User({
    email: `oi-other-${suffix}@test.bookcars.ma`, fullName: 'OI Other', language: 'fr',
    type: types.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  }).save()
  ids.push(supplier._id, otherSupplier._id)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  const counter = await new User({
    email: `oi-counter-${suffix}@test.bookcars.ma`, fullName: 'OI Counter', language: 'fr',
    type: types.UserType.Staff, active: true, verified: true, blacklisted: false, payLater: true,
  }).save()
  ids.push(counter._id)
  counterToken = await authHelper.encryptJWT({ id: counter._id.toString() })
  const membership = await new AgencyMembership({
    supplier: supplier._id, user: counter._id,
    role: types.AgencyRole.CounterAgent, status: types.AgencyMembershipStatus.Active,
  }).save()
  ids.push(membership._id)
  car = await makeCar(supplier._id, 'GPS car')
  foreignCar = await makeCar(otherSupplier._id, 'Foreign car')
})

afterEach(async () => {
  for (const account of ['cash', 'bank']) {
    const current = await get(ownerToken, `/api/cash/sessions/current?account=${account}`)
    if (current.status === 200 && current.body?._id) {
      const j = await journal(current.body._id)
      await post(ownerToken, `/api/cash/sessions/${current.body._id}/close`, {
        countedClosingBalance: j.totals.expectedBalance,
        closingNote: 'OI cleanup',
        acknowledgePending: true,
        pendingCarryReason: 'OI cleanup',
      })
    }
  }
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: { $in: [supplier._id, otherSupplier._id] } })
  await CashSession.deleteMany({ supplier: { $in: [supplier._id, otherSupplier._id] } })
  await Car.deleteMany({ _id: { $in: ids } })
  await AgencyMembership.deleteMany({ supplier: supplier._id })
  await User.deleteMany({ _id: { $in: ids } })
})

describe('REA Car-Pro #12 - other-income classification', () => {
  it('classified sale with car lands in journal sub-bucket and report margin exactly once', async () => {
    const session = await openSession(types.CashAccountType.Cash, 1000)
    const sale = await addMovement(session._id, {
      direction: 'in', amount: 350, incomeCategory: 'sale',
      method: 'cash', car: car._id.toString(), note: 'GPS revendu',
    })
    expect(sale.status).toBe(201)
    expect(sale.body.incomeCategory).toBe('sale')
    expect(sale.body.method).toBe('cash')
    expect(String(sale.body.car)).toBe(car._id.toString())

    const penalty = await addMovement(session._id, {
      direction: 'in', amount: 200, incomeCategory: 'penalty', note: 'Penalite hors contrat',
    })
    expect(penalty.status).toBe(201)
    expect(penalty.body.method).toBe('cash') // derived from the drawer

    const j = await journal(session._id)
    expect(j.totals.income).toBe(550)
    expect(j.totals.otherIncome).toBe(550)
    expect(j.totals.floatIn).toBe(0)
    expect(j.totals.unclassifiedManualIn).toBe(0)
    expect(j.totals.expectedBalance).toBe(1550)
    const row = j.rows.find((r: { id: string }) => r.id === sale.body._id)
    expect(row.incomeCategory).toBe('sale')
    expect(row.method).toBe('cash')
    expect(row.carPlate).toBe(car.licensePlate)

    const report = await summary()
    expect(report.metricDictionaryVersion).toBe('2026-12-29.1')
    expect(report.metrics.otherIncome).toBe(550)
    expect(report.metrics.otherIncomeSale).toBe(350)
    expect(report.metrics.otherIncomePenalty).toBe(200)
    // Contract money stays contract money; other income joins margin once.
    expect(report.metrics.revenueCollectedTrue).toBe(0)
    expect(report.metrics.totalIncomeTrue).toBe(550)
    expect(report.metrics.estimatedMarginTrue).toBe(550)
    expect(report.metrics.accruedMarginTrue).toBe(550)
  })

  it('float and unclassified ins are named and excluded from income and margin', async () => {
    const session = await openSession(types.CashAccountType.Cash)
    const before = await summary()
    const float = await addMovement(session._id, {
      direction: 'in', amount: 500, incomeCategory: 'float', note: 'Apport caisse',
    })
    expect(float.status).toBe(201)
    const legacy = await addMovement(session._id, {
      direction: 'in', amount: 125, note: 'Entree sans categorie',
    })
    expect(legacy.status).toBe(201)
    expect(legacy.body.incomeCategory).toBeUndefined()

    const j = await journal(session._id)
    // Drawer truth: both are real cash in the session balance.
    expect(j.totals.income).toBe(625)
    expect(j.totals.expectedBalance).toBe(j.totals.openingBalance + 625)
    expect(j.totals.floatIn).toBe(500)
    expect(j.totals.unclassifiedManualIn).toBe(125)
    expect(j.totals.otherIncome).toBe(0)

    const report = await summary()
    expect(report.metrics.floatIn).toBe(500)
    expect(report.metrics.unclassifiedManualIn).toBe(125)
    // Other income/margin unchanged by float + unclassified (550 from test 1).
    expect(report.metrics.otherIncome).toBe(before.metrics.otherIncome)
    expect(report.metrics.estimatedMarginTrue).toBe(before.metrics.estimatedMarginTrue)
  })

  it('refuses classification on an Out, a method that contradicts the drawer, a bad category and a foreign car', async () => {
    const session = await openSession(types.CashAccountType.Cash, 1000)
    const out = await addMovement(session._id, {
      direction: 'out', amount: 50, incomeCategory: 'other', note: 'Sortie classee',
    })
    expect(out.status).toBe(400)
    expect(String(out.text)).toContain('CASH_MOVEMENT_CLASSIFICATION')

    const cardInDrawer = await addMovement(session._id, {
      direction: 'in', amount: 90, incomeCategory: 'service', method: 'card',
    })
    expect(cardInDrawer.status).toBe(400)
    expect(String(cardInDrawer.text)).toContain('CASH_MOVEMENT_CLASSIFICATION')

    const badCategory = await addMovement(session._id, {
      direction: 'in', amount: 91, incomeCategory: 'rent',
    })
    expect(badCategory.status).toBe(400)

    const foreign = await addMovement(session._id, {
      direction: 'in', amount: 92, incomeCategory: 'sale', car: foreignCar._id.toString(),
    })
    expect(foreign.status).toBe(400)
    expect(String(foreign.text)).toContain('CASH_MOVEMENT_CAR')

    const count = await CashMovement.countDocuments({ supplier: supplier._id, session: session._id })
    expect(count).toBe(0)
  })

  it('bank session takes card/bank-transfer income and refuses cash method', async () => {
    const session = await openSession(types.CashAccountType.Bank)
    const before = await summary()
    const card = await addMovement(session._id, {
      direction: 'in', amount: 275, incomeCategory: 'service', method: 'card', note: 'Prestation carte',
    })
    expect(card.status).toBe(201)
    expect(card.body.method).toBe('card')
    const cash = await addMovement(session._id, {
      direction: 'in', amount: 276, incomeCategory: 'service', method: 'cash',
    })
    expect(cash.status).toBe(400)
    const report = await summary()
    expect(report.metrics.otherIncomeService).toBe(before.metrics.otherIncomeService + 275)
    expect(report.metrics.otherIncome).toBe(before.metrics.otherIncome + 275)
  })

  it('counter pending classified income counts only after confirmation', async () => {
    const session = await openSession(types.CashAccountType.Cash)
    const before = await summary()
    const pending = await addMovement(session._id, {
      direction: 'in', amount: 180, incomeCategory: 'refund', note: 'Remboursement fournisseur',
    }, counterToken)
    expect(pending.status).toBe(201)
    expect(pending.body.status).toBe('pending')

    let j = await journal(session._id)
    expect(j.totals.otherIncome).toBe(0)
    expect(j.totals.pendingIn).toBe(180)
    let report = await summary()
    expect(report.metrics.otherIncome).toBe(before.metrics.otherIncome)

    const confirm = await post(ownerToken, `/api/cash/sessions/${session._id}/movements/${pending.body._id}/confirm`, {})
    expect(confirm.status).toBe(200)
    j = await journal(session._id)
    expect(j.totals.otherIncome).toBe(180)
    report = await summary()
    expect(report.metrics.otherIncomeRefund).toBe(before.metrics.otherIncomeRefund + 180)
  })

  it('idempotency replay must match the classification', async () => {
    const session = await openSession(types.CashAccountType.Cash)
    const body = {
      direction: 'in', amount: 140, incomeCategory: 'other',
      idempotencyKey: key('replay'), date: new Date().toISOString(),
    }
    const first = await post(ownerToken, `/api/cash/sessions/${session._id}/movements`, body)
    expect(first.status).toBe(201)
    const replay = await post(ownerToken, `/api/cash/sessions/${session._id}/movements`, body)
    expect(replay.status).toBe(200)
    expect(replay.body._id).toBe(first.body._id)
    const conflict = await post(ownerToken, `/api/cash/sessions/${session._id}/movements`, {
      ...body, incomeCategory: 'sale',
    })
    expect(conflict.status).toBe(409)
    const count = await CashMovement.countDocuments({ idempotencyKey: body.idempotencyKey })
    expect(count).toBe(1)
  })
})
