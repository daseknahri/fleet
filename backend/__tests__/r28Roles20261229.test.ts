import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import AgencyMembership from '../src/models/AgencyMembership'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import MaintenanceExpenseAudit from '../src/models/MaintenanceExpenseAudit'
import MaintenanceCategory from '../src/models/MaintenanceCategory'
import CashMovement from '../src/models/CashMovement'
import {
  MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS,
  filterSupplierFiscalFields,
  mechanicAggregateExceeded,
  supplierFiscalAccess,
} from '../src/utils/agencyAuthorization'

// GA R28 roles lane (gap-hunt #1 + #2):
//  #1 GET /api/supplier/:id handed the agency RIB, fiscal IDs and
//     stamp filename to every ReadAgencyProfile holder, Mechanic
//     included, although the stamp image needs ReadPrivateDocuments
//     and bank details are Owner/Admin-only. Now tiered: Owner /
//     Manager / Accountant whole; CounterAgent fiscal + stamp but
//     RIB masked by default (owner ruling pending); Mechanic /
//     ReadOnly identity/contact/terms only, gated keys absent.
//  #2 The 2,000 MAD mechanic expense cap was per-row only, so
//     splitting (1,999 x N) bypassed it. Now a rolling-24h
//     aggregate per mechanic + agency, record ledger (create +
//     amount-raising edit) and pay ledger kept separate, server
//     time only (backdating cannot evade), replays never charged
//     twice, Owner/Manager/Accountant exempt.
// All fixtures synthetic, removed by exact ID in afterAll.

const mailSendMock: any = jest.fn(async () => ({}))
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

let app: any
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let car: any
let location: any
const staff: Record<string, any> = {}
const tokens: Record<string, string> = {}
let ownerToken = ''

const RIB = '011519000001205000534921'
const FISCAL = {
  rib: RIB,
  ice: '001234567000089',
  registreCommerce: '123456',
  identifiantFiscal: '50123456',
  patente: '12345678',
  fiscalAddress: '12 Rue Fiscale, Tanger',
  stampFile: 'stamp-r28-test.png',
}
const FISCAL_KEYS = Object.keys(FISCAL)

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `ga-r28-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R28 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    ...extra,
  } as any)
  ids.users.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: user._id, role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  ids.memberships.push(membership._id)
  staff[label] = user
  tokens[label] = await authHelper.encryptJWT({ id: user._id.toString() })
  return user
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier, {
    phone: '+212612345678',
    whatsappNumber: '+212612345678',
    city: 'Tanger',
    vatEnabled: true,
    vatRate: 20,
    ...FISCAL,
  })
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('mechanic2', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('mechanic3', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  await makeStaff('readonly', bookcarsTypes.AgencyRole.ReadOnly)

  const value = await LocationValue.create({ language: 'en', value: `GA R28 ${suffix}` })
  ids.locationValues.push(value._id)
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] })
  ids.locations.push(location._id)

  car = await Car.create({
    name: `GA R28 Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    licensePlate: '88888-B-8',
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 50, amendments: 40, theftProtection: 30,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  ids.cars.push(car._id)
})

afterAll(async () => {
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpenseAudit.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await CashMovement.deleteMany({ supplier: supplier._id })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R28 #1 - supplier fiscal tiers (unit)', () => {
  const ctx = (role: bookcarsTypes.AgencyRole) => ({ supplierId: 'agency-1', role })

  it('role matrix: owner/manager/accountant full, counter, mechanic/readonly masked', () => {
    expect(supplierFiscalAccess(ctx(bookcarsTypes.AgencyRole.Owner))).toBe('full')
    expect(supplierFiscalAccess(ctx(bookcarsTypes.AgencyRole.Manager))).toBe('full')
    expect(supplierFiscalAccess(ctx(bookcarsTypes.AgencyRole.Accountant))).toBe('full')
    expect(supplierFiscalAccess(ctx(bookcarsTypes.AgencyRole.CounterAgent))).toBe('counter')
    expect(supplierFiscalAccess(ctx(bookcarsTypes.AgencyRole.Mechanic))).toBe('masked')
    expect(supplierFiscalAccess(ctx(bookcarsTypes.AgencyRole.ReadOnly))).toBe('masked')
    expect(supplierFiscalAccess(null)).toBe('masked')
    expect(supplierFiscalAccess(undefined)).toBe('masked')
  })

  it('filter: full is identity, counter drops rib only, masked drops every fiscal key', () => {
    const row = { _id: 'x', fullName: 'Agency', phone: '+2126', ...FISCAL }
    expect(filterSupplierFiscalFields(row, 'full')).toBe(row)
    const counter = filterSupplierFiscalFields(row, 'counter')
    expect('rib' in counter).toBe(false)
    expect(counter.ice).toBe(FISCAL.ice)
    expect(counter.stampFile).toBe(FISCAL.stampFile)
    const masked = filterSupplierFiscalFields(row, 'masked')
    for (const key of FISCAL_KEYS) {
      expect(key in masked).toBe(false)
    }
    expect(masked.fullName).toBe('Agency')
    expect(masked.phone).toBe('+2126')
    // Original never mutated.
    expect(row.rib).toBe(RIB)
  })
})

describe('R28 #1 - GET /api/supplier/:id role matrix', () => {
  const getSupplier = (token: string) => appRequest(app)
    .get(`/api/supplier/${supplier._id.toString()}`)
    .set(env.X_ACCESS_TOKEN, token)

  it('mechanic: identity/contact only, no rib/fiscal/stampFile keys or values', async () => {
    const res = await getSupplier(tokens.mechanic)
    expect(res.status).toBe(200)
    for (const key of FISCAL_KEYS) {
      expect(key in res.body).toBe(false)
    }
    const json = JSON.stringify(res.body)
    expect(json).not.toContain(RIB)
    expect(json).not.toContain(FISCAL.ice)
    expect(json).not.toContain(FISCAL.stampFile)
    expect(res.body.fullName).toContain('GA R28 agency')
    expect(res.body.phone).toBe('+212612345678')
    expect(res.body.whatsappNumber).toBe('+212612345678')
  })

  it('readonly: no ReadAgencyProfile, door stays 403 (masking is defence in depth)', async () => {
    const res = await getSupplier(tokens.readonly)
    expect(res.status).toBe(403)
    expect(JSON.stringify(res.body)).not.toContain(RIB)
  })

  it('counter: RIB masked by default, fiscal IDs + stampFile kept (ReadPrivateDocuments)', async () => {
    const res = await getSupplier(tokens.counter)
    expect(res.status).toBe(200)
    expect('rib' in res.body).toBe(false)
    expect(JSON.stringify(res.body)).not.toContain(RIB)
    expect(res.body.ice).toBe(FISCAL.ice)
    expect(res.body.registreCommerce).toBe(FISCAL.registreCommerce)
    expect(res.body.identifiantFiscal).toBe(FISCAL.identifiantFiscal)
    expect(res.body.patente).toBe(FISCAL.patente)
    expect(res.body.stampFile).toBe(FISCAL.stampFile)
  })

  it.each([
    ['owner', () => ownerToken],
    ['manager', () => tokens.manager],
    ['accountant', () => tokens.accountant],
  ])('%s: whole profile unchanged, every fiscal field exact', async (_label, token) => {
    const res = await getSupplier(token())
    expect(res.status).toBe(200)
    for (const [key, value] of Object.entries(FISCAL)) {
      expect(res.body[key]).toBe(value)
    }
    expect(res.body.city).toBe('Tanger')
    expect(res.body.vatRate).toBe(20)
  })

  it('siblings: all-suppliers + frontend-suppliers carry no fiscal fields to mechanic', async () => {
    const all = await appRequest(app).get('/api/all-suppliers').set(env.X_ACCESS_TOKEN, tokens.mechanic)
    expect(all.status).toBe(200)
    expect(JSON.stringify(all.body)).not.toContain(RIB)
    const mine = (all.body as any[]).find((row) => row._id === supplier._id.toString())
    expect(mine).toBeDefined()
    expect(Object.keys(mine).sort()).toEqual(['_id', 'fullName'])

    const front = await appRequest(app).post('/api/frontend-suppliers').send({
      pickupLocation: location._id.toString(),
      from: new Date(Date.now() + 86400000).toISOString(),
      to: new Date(Date.now() + 3 * 86400000).toISOString(),
      carType: [bookcarsTypes.CarType.Diesel],
      gearbox: [bookcarsTypes.GearboxType.Automatic],
      fuelPolicy: [bookcarsTypes.FuelPolicy.FreeTank],
    })
    expect(front.status).toBe(200)
    expect(JSON.stringify(front.body)).not.toContain(RIB)
    expect(JSON.stringify(front.body)).not.toContain(FISCAL.stampFile)
  })
})

describe('R28 #2 - mechanic aggregate cap (unit)', () => {
  const ctx = (role: bookcarsTypes.AgencyRole) => ({ supplierId: 'agency-1', role })

  it('window is rolling 24h; split sums over cap refused, at cap passes, others exempt', () => {
    expect(MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS).toBe(24 * 60 * 60 * 1000)
    expect(mechanicAggregateExceeded(ctx(bookcarsTypes.AgencyRole.Mechanic), 1999, 1999)).toBe(true)
    expect(mechanicAggregateExceeded(ctx(bookcarsTypes.AgencyRole.Mechanic), 1999, 1)).toBe(false)
    expect(mechanicAggregateExceeded(ctx(bookcarsTypes.AgencyRole.Mechanic), 2000, 0.01)).toBe(true)
    expect(mechanicAggregateExceeded(ctx(bookcarsTypes.AgencyRole.Mechanic), 0, 2000)).toBe(false)
    for (const role of [
      bookcarsTypes.AgencyRole.Owner,
      bookcarsTypes.AgencyRole.Manager,
      bookcarsTypes.AgencyRole.Accountant,
      bookcarsTypes.AgencyRole.CounterAgent,
    ]) {
      expect(mechanicAggregateExceeded(ctx(role), 1999, 1999)).toBe(false)
    }
    expect(mechanicAggregateExceeded(null, 1999, 1999)).toBe(false)
  })
})

describe('R28 #2 - aggregate guard on create / edit / pay', () => {
  const today = new Date()
  today.setHours(12, 0, 0, 0)
  const yesterday = new Date(today.getTime() - 86400000)

  const createExpense = (token: string, amount: number, vendor: string, key: string, date = today) => appRequest(app)
    .post('/api/maintenance-expenses')
    .set(env.X_ACCESS_TOKEN, token)
    .send({
      car: car._id.toString(),
      date: date.toISOString(),
      type: bookcarsTypes.MaintenanceExpenseType.Oil,
      amount,
      vendor,
      idempotencyKey: key,
    })

  it('create split 1999 + 1999 refused (backdated too); replay free; exact cap passes', async () => {
    const first = await createExpense(tokens.mechanic, 1999, `R28 Split A ${suffix}`, `r28-split-a-${suffix}`)
    expect(first.status).toBe(201)

    // Second split row, backdated a day: server-time window still catches it.
    const second = await createExpense(tokens.mechanic, 1999, `R28 Split B ${suffix}`, `r28-split-b-${suffix}`, yesterday)
    expect(second.status).toBe(403)
    expect(String(second.text)).toContain('EXPENSE_MECHANIC_CAP')
    expect(String(second.text)).toContain('in total in 24 hours')
    expect(await MaintenanceExpense.countDocuments({ supplier: supplier._id, vendor: `R28 Split B ${suffix}` })).toBe(0)

    // Idempotent replay of the first row is never charged twice.
    const replay = await createExpense(tokens.mechanic, 1999, `R28 Split A ${suffix}`, `r28-split-a-${suffix}`)
    expect(replay.status).toBe(200)
    expect(replay.body.duplicate).toBe(true)
    expect(replay.body._id).toBe(first.body._id)

    // Up to the cap exactly is still mechanic work; one dirham more is not.
    const topUp = await createExpense(tokens.mechanic, 1, `R28 Split C ${suffix}`, `r28-split-c-${suffix}`)
    expect(topUp.status).toBe(201)
    const over = await createExpense(tokens.mechanic, 1, `R28 Split D ${suffix}`, `r28-split-d-${suffix}`)
    expect(over.status).toBe(403)
  })

  it('manager/accountant/owner exempt: manager records 5000 while mechanic ledger is full', async () => {
    const big = await createExpense(tokens.manager, 5000, `R28 Manager Big ${suffix}`, `r28-mgr-big-${suffix}`)
    expect(big.status).toBe(201)
    const acc = await createExpense(tokens.accountant, 3000, `R28 Accountant ${suffix}`, `r28-acc-${suffix}`)
    expect(acc.status).toBe(201)
  })

  it('edit: raising another row past the aggregate refused; note edit + lowering free', async () => {
    const own = await createExpense(tokens.mechanic2, 1999, `R28 Edit Own ${suffix}`, `r28-edit-own-${suffix}`)
    expect(own.status).toBe(201)
    const managerRow = await createExpense(tokens.manager, 100, `R28 Edit Mgr ${suffix}`, `r28-edit-mgr-${suffix}`)
    expect(managerRow.status).toBe(201)

    const put = (id: string, amount: number, note: string) => appRequest(app)
      .put(`/api/maintenance-expenses/${id}`)
      .set(env.X_ACCESS_TOKEN, tokens.mechanic2)
      .send({
        car: car._id.toString(),
        date: today.toISOString(),
        type: bookcarsTypes.MaintenanceExpenseType.Oil,
        amount,
        vendor: `R28 Edit ${suffix}`,
        note,
      })

    // Raising the manager's 100 bill to 1500: 1999 (own window) + 1500 > cap.
    const raise = await put(managerRow.body._id, 1500, 'raise')
    expect(raise.status).toBe(403)
    expect(String(raise.text)).toContain('in total in 24 hours')
    const unchanged = await MaintenanceExpense.findById(managerRow.body._id).lean()
    expect(unchanged?.amount).toBe(100)

    // Note-only edit of his own 1999 row: not charged.
    const noteEdit = await put(own.body._id, 1999, 'note only')
    expect(noteEdit.status).toBe(200)

    // Lowering frees window room: 1999 -> 1000, then a fresh 1000 fits exactly.
    const lower = await put(own.body._id, 1000, 'lower')
    expect(lower.status).toBe(200)
    const refill = await createExpense(tokens.mechanic2, 1000, `R28 Edit Refill ${suffix}`, `r28-edit-refill-${suffix}`)
    expect(refill.status).toBe(201)
  })

  it('pay split 1999 + 1999 refused; replay free; manager pays the rest', async () => {
    const billA = await createExpense(tokens.manager, 1999, `R28 Pay A ${suffix}`, `r28-pay-a-${suffix}`)
    const billB = await createExpense(tokens.manager, 1999, `R28 Pay B ${suffix}`, `r28-pay-b-${suffix}`)
    expect(billA.status).toBe(201)
    expect(billB.status).toBe(201)

    const payDate = new Date().toISOString()
    const pay = (token: string, expenseId: string, key: string) => appRequest(app)
      .post(`/api/maintenance-expenses/${expenseId}/payments`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        date: payDate,
        amount: 1999,
        method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
        idempotencyKey: key,
      })

    const first = await pay(tokens.mechanic3, billA.body._id, `r28-pay-first-${suffix}`)
    expect(first.status).toBe(201)

    const second = await pay(tokens.mechanic3, billB.body._id, `r28-pay-second-${suffix}`)
    expect(second.status).toBe(403)
    expect(String(second.text)).toContain('EXPENSE_MECHANIC_CAP')
    expect(String(second.text)).toContain('in total in 24 hours')
    expect(await MaintenanceExpensePayment.countDocuments({ supplier: supplier._id, expense: billB.body._id })).toBe(0)

    const replay = await pay(tokens.mechanic3, billA.body._id, `r28-pay-first-${suffix}`)
    expect(replay.status).toBe(200)
    expect(replay.body.duplicate).toBe(true)

    const managerPay = await pay(tokens.manager, billB.body._id, `r28-pay-mgr-${suffix}`)
    expect(managerPay.status).toBe(201)
  })

  it('window reset: rows older than 24h no longer count (record + pay ledgers)', async () => {
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await MaintenanceExpenseAudit.collection.updateMany(
      { supplier: supplier._id, actor: staff.mechanic._id },
      { $set: { createdAt: old } },
    )
    const again = await createExpense(tokens.mechanic, 1999, `R28 Next Day ${suffix}`, `r28-next-day-${suffix}`)
    expect(again.status).toBe(201)

    await MaintenanceExpensePayment.collection.updateMany(
      { supplier: supplier._id, actor: staff.mechanic3._id },
      { $set: { createdAt: old } },
    )
    const bill = await createExpense(tokens.manager, 500, `R28 Pay Next ${suffix}`, `r28-pay-next-${suffix}`)
    expect(bill.status).toBe(201)
    const pay = await appRequest(app)
      .post(`/api/maintenance-expenses/${bill.body._id}/payments`)
      .set(env.X_ACCESS_TOKEN, tokens.mechanic3)
      .send({
        date: new Date().toISOString(),
        amount: 500,
        method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
        idempotencyKey: `r28-pay-next-mech-${suffix}`,
      })
    expect(pay.status).toBe(201)
  })
})
