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
import AgencyReturnSettings from '../src/models/AgencyReturnSettings'
import DateBasedPrice from '../src/models/DateBasedPrice'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceWorkOrder from '../src/models/MaintenanceWorkOrder'
import { PRIVATE_CAR_FIELDS, PUBLIC_CAR_FIELDS, publicCarRow, stripCarPrivate } from '../src/utils/carPublicRow'

// GA R29 car-leak lane (gap-hunt #1 + #3):
//  #1 P1 - POST /api/frontend-cars is unauthenticated and returned
//     the whole car document (financing, lastKnownLocation,
//     insurance policy, franchise/paper amounts + expiries, private
//     documents array, garage/service, aggregate by-products);
//     POST /api/booking-cars did the same for Mechanic /
//     CounterAgent / Accountant / ReadOnly. Both now leave through
//     the shared public allowlist (utils/carPublicRow); booking-cars
//     keeps the whole row only for Owner / Manager / Admin
//     (canSeeCarCredit), frontend-cars for nobody.
//  #3 - the work-order list handed Mechanic every job's
//     expenseTotal (all linked expenses, incl. manager-recorded
//     costs above his cap). Mechanic rows now carry expenseCount
//     only; the total key is absent. Other roles unchanged.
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
  dateBasedPrices: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let car: any
let location: any
let workOrder: any
const tokens: Record<string, string> = {}
let ownerToken = ''

const LENDER = `R29-LENDER-${suffix}`
const POLICY = `R29-POLICY-${suffix}`
const PROVIDER = `R29-PROVIDER-${suffix}`
const DOC_FILE = `r29-private-doc-${suffix}.pdf`
const GARAGE = `R29-GARAGE-${suffix}`
const SENTINELS = [LENDER, POLICY, PROVIDER, DOC_FILE, GARAGE]

const deepKeys = (value: unknown, into = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) {
    for (const item of value) {
      deepKeys(item, into)
    }
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      into.add(key)
      deepKeys(item, into)
    }
  }
  return into
}

const expectNoPrivate = (row: any) => {
  const keys = deepKeys(row)
  for (const field of PRIVATE_CAR_FIELDS) {
    expect(keys.has(field)).toBe(false)
  }
  const json = JSON.stringify(row)
  for (const sentinel of SENTINELS) {
    expect(json).not.toContain(sentinel)
  }
}

// frontend-cars populates dateBasedPrices; booking-cars has always
// carried the raw ids (the picker re-reads the chosen car via
// getCar) - the allowlist preserves each door's existing shape.
const expectPublicFlow = (row: any, datePricesPopulated = true) => {
  // Everything the public card / checkout / picker prices or renders.
  expect(row._id.toString()).toBe(car._id.toString())
  expect(row.name).toContain('GA R29 Car')
  expect(row.licensePlate).toBe('99999-C-9')
  expect(row.make).toBe('Dacia')
  expect(row.year).toBe(2024)
  expect(row.dailyPrice).toBe(300)
  expect(row.discountedDailyPrice).toBe(270)
  expect(row.weeklyPrice).toBe(1800)
  expect(row.deposit).toBe(1500)
  expect(row.minimumAge).toBe(21)
  expect(row.seats).toBe(5)
  expect(row.doors).toBe(4)
  expect(row.aircon).toBe(true)
  expect(row.gearbox).toBe(bookcarsTypes.GearboxType.Automatic)
  expect(row.fuelPolicy).toBe(bookcarsTypes.FuelPolicy.FreeTank)
  expect(row.mileage).toBe(-1)
  expect(row.cancellation).toBe(50)
  expect(row.fullInsurance).toBe(60)
  expect(row.collisionDamageWaiver).toBe(40)
  expect(row.additionalDriver).toBe(20)
  expect(row.rating).toBe(5)
  expect(row.available).toBe(true)
  expect(row.locations.map((id: unknown) => String(id))).toContain(location._id.toString())
  expect(row.supplier._id.toString()).toBe(supplier._id.toString())
  expect(row.supplier.fullName).toContain('GA R29 agency')
  expect(row.supplier.priceChangeRate).toBe(5)
  expect(row.isDateBasedPrice).toBe(true)
  expect(row.dateBasedPrices).toHaveLength(1)
  if (datePricesPopulated) {
    expect(row.dateBasedPrices[0].dailyPrice).toBe(250)
  } else {
    expect(typeof row.dateBasedPrices[0]).toBe('string')
  }
  // No key outside the allowlist, nested supplier included.
  for (const key of Object.keys(row)) {
    expect(PUBLIC_CAR_FIELDS).toContain(key)
  }
  expect(Object.keys(row.supplier).sort()).toEqual(['_id', 'avatar', 'fullName', 'priceChangeRate'].filter((k) => k in row.supplier).sort())
}

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `ga-r29-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R29 ${label}`,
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
  tokens[label] = await authHelper.encryptJWT({ id: user._id.toString() })
  return user
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier, {
    phone: '+212612345678',
    priceChangeRate: 5,
    publiclyListed: true,
  })
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  await makeStaff('readonly', bookcarsTypes.AgencyRole.ReadOnly)

  const value = await LocationValue.create({ language: 'en', value: `GA R29 ${suffix}` })
  ids.locationValues.push(value._id)
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [value._id] })
  ids.locations.push(location._id)
  await AgencyReturnSettings.create({ supplier: supplier._id, oneWayFee: 120 })

  const datePrice = await DateBasedPrice.create({
    startDate: new Date(Date.now() + 24 * 3600 * 1000),
    endDate: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    dailyPrice: 250,
  })
  ids.dateBasedPrices.push(datePrice._id)

  car = await Car.create({
    name: `GA R29 Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, discountedDailyPrice: 270,
    weeklyPrice: 1800, deposit: 1500, available: true,
    licensePlate: '99999-C-9', make: 'Dacia', model: 'Logan', year: 2024,
    odometerKm: 81234,
    lastKnownLocation: location._id, lastKnownLocationAt: new Date(),
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 50, amendments: 40, theftProtection: 30,
    collisionDamageWaiver: 40, fullInsurance: 60, additionalDriver: 20,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, ratingCount: 3,
    isDateBasedPrice: true, dateBasedPrices: [datePrice._id],
    financing: {
      type: bookcarsTypes.CarFinancingType.Credit, purchasePrice: 180000,
      lender: LENDER, instalmentAmount: 3200, remainingAmount: 96000,
    },
    insuranceProvider: PROVIDER, insuranceType: bookcarsTypes.CarInsuranceType.TousRisques,
    insurancePolicyNumber: POLICY, franchiseAmount: 7000,
    franchiseReducedAmount: 300, franchiseBuybackDailyRate: 90,
    insuranceAmount: 6500, vignetteAmount: 700, technicalInspectionAmount: 350, gpsAmount: 1200,
    insuranceExpiryDate: new Date(Date.now() + 90 * 24 * 3600 * 1000),
    technicalInspectionExpiryDate: new Date(Date.now() + 90 * 24 * 3600 * 1000),
    vignetteExpiryDate: new Date(Date.now() + 90 * 24 * 3600 * 1000),
    gpsExpiryDate: new Date(Date.now() + 90 * 24 * 3600 * 1000),
    otherDocumentExpiryDate: new Date(Date.now() + 90 * 24 * 3600 * 1000),
    documents: [{ kind: 'insurance', file: DOC_FILE, originalName: DOC_FILE }],
    garage: { garageName: GARAGE },
    service: { lastOilChangeKm: 80000, nextOilChangeKm: 90000 },
    blockOnPay: true,
  } as any)
  ids.cars.push(car._id)

  workOrder = await MaintenanceWorkOrder.create({
    supplier: supplier._id, car: car._id, title: `GA R29 job ${suffix}`,
    type: bookcarsTypes.MaintenanceExpenseType.Repair,
    status: bookcarsTypes.WorkOrderStatus.Scheduled,
    scheduledStart: new Date(Date.now() + 24 * 3600 * 1000),
    scheduledEnd: new Date(Date.now() + 26 * 3600 * 1000),
  })
  // Manager-recorded cost above the mechanic cap + a second bill:
  // the mechanic must not read either through the job total.
  await MaintenanceExpense.create({
    supplier: supplier._id, car: car._id, workOrder: workOrder._id,
    date: new Date(), type: bookcarsTypes.MaintenanceExpenseType.Repair, amount: 5000,
  } as any)
  await MaintenanceExpense.create({
    supplier: supplier._id, car: car._id, workOrder: workOrder._id,
    date: new Date(), type: bookcarsTypes.MaintenanceExpenseType.Repair, amount: 2500,
  } as any)
})

afterAll(async () => {
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await MaintenanceWorkOrder.deleteMany({ supplier: supplier._id })
  await AgencyReturnSettings.deleteMany({ supplier: supplier._id })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await DateBasedPrice.deleteMany({ _id: { $in: ids.dateBasedPrices } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R29 #1 - shared allowlist (unit)', () => {
  it('publicCarRow keeps only public keys, trims nested supplier/prices, never mutates', () => {
    const row: Record<string, unknown> = {
      _id: 'c1', name: 'Car', dailyPrice: 300, oneWayFee: 120,
      financing: { lender: LENDER }, insurancePolicyNumber: POLICY,
      documents: [{ file: DOC_FILE }], lastKnownLocation: 'loc',
      overlappingBookings: [{ _id: 'b1' }], maxAllowedCars: 3,
      someFuturePrivateField: 'secret',
      supplier: { _id: 's1', fullName: 'Agency', priceChangeRate: 5, rib: '0115', publiclyListed: true },
      dateBasedPrices: [{ _id: 'd1', dailyPrice: 250, startDate: 'a', endDate: 'b', internalNote: 'x' }],
    }
    const out = publicCarRow(row)
    expectNoPrivate(out)
    expect('someFuturePrivateField' in out).toBe(false)
    expect(out.dailyPrice).toBe(300)
    expect(out.oneWayFee).toBe(120)
    expect(out.supplier).toEqual({ _id: 's1', fullName: 'Agency', priceChangeRate: 5 })
    expect(out.dateBasedPrices).toEqual([{ _id: 'd1', dailyPrice: 250, startDate: 'a', endDate: 'b' }])
    // Raw ObjectId entries (booking-cars shape) pass through whole.
    const rawId = new mongoose.Types.ObjectId()
    const rawRow = publicCarRow({ _id: 'c2', dateBasedPrices: [rawId] })
    expect((rawRow.dateBasedPrices as unknown[])[0]).toBe(rawId)
    expect(row.financing).toEqual({ lender: LENDER })
    expect((row.supplier as any).rib).toBe('0115')
  })

  it('stripCarPrivate removes every private key in place, keeps the rest', () => {
    const row: Record<string, unknown> = { _id: 'c1', name: 'Car' }
    for (const field of PRIVATE_CAR_FIELDS) {
      row[field] = 'x'
    }
    const out = stripCarPrivate(row)
    expect(out).toBe(row)
    expectNoPrivate(out)
    expect(out.name).toBe('Car')
  })

  it('allowlist and private list are disjoint', () => {
    for (const field of PUBLIC_CAR_FIELDS) {
      expect(PRIVATE_CAR_FIELDS).not.toContain(field)
    }
  })
})

describe('R29 #1 - POST /api/frontend-cars (unauthenticated)', () => {
  const search = (token?: string) => {
    const req = appRequest(app).post('/api/frontend-cars/1/10')
    if (token) {
      req.set(env.X_ACCESS_TOKEN, token)
    }
    return req.send({
      suppliers: [supplier._id.toString()],
      pickupLocation: location._id.toString(),
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      mileage: [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited],
      fuelPolicy: [bookcarsTypes.FuelPolicy.FreeTank, bookcarsTypes.FuelPolicy.LikeForLike],
      deposit: -1,
      from: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString(),
      to: new Date(Date.now() + 4 * 24 * 3600 * 1000).toISOString(),
    })
  }

  it('anonymous: deep scan finds no private key or sentinel; public flow fields intact', async () => {
    const res = await search()
    expect(res.status).toBe(200)
    const rows = res.body[0].resultData as any[]
    const row = rows.find((r) => r._id.toString() === car._id.toString())
    expect(row).toBeTruthy()
    expectNoPrivate(row)
    expectPublicFlow(row)
    expect(row.oneWayFee).toBe(120)
    expect(res.body[0].pageInfo[0].totalRecords).toBeGreaterThanOrEqual(1)
  })

  it('even an owner token gets the public row here (door has no auth)', async () => {
    const res = await search(ownerToken)
    expect(res.status).toBe(200)
    const row = (res.body[0].resultData as any[]).find((r) => r._id.toString() === car._id.toString())
    expect(row).toBeTruthy()
    expectNoPrivate(row)
  })
})

describe('R29 #1 - POST /api/booking-cars role matrix', () => {
  const bookingCars = (token?: string) => {
    const req = appRequest(app).post('/api/booking-cars/1/10')
    if (token) {
      req.set(env.X_ACCESS_TOKEN, token)
    }
    return req.send({ supplier: supplier._id.toString(), pickupLocation: location._id.toString() })
  }
  const findRow = (res: any) => (res.body as any[]).find((r) => r._id.toString() === car._id.toString())

  it.each(['mechanic', 'counter', 'accountant', 'readonly'])(
    '%s: allowlisted row, no private key/sentinel, picker fields intact',
    async (label) => {
      const res = await bookingCars(tokens[label])
      expect(res.status).toBe(200)
      const row = findRow(res)
      expect(row).toBeTruthy()
      expectNoPrivate(row)
      expectPublicFlow(row, false)
    },
  )

  it.each([['owner', () => ownerToken], ['manager', () => tokens.manager]])(
    '%s: credit-privileged row unchanged (financing/documents/policy present)',
    async (_label, token) => {
      const res = await bookingCars(token())
      expect(res.status).toBe(200)
      const row = findRow(res)
      expect(row).toBeTruthy()
      expect(row.financing.lender).toBe(LENDER)
      expect(row.financing.remainingAmount).toBe(96000)
      expect(row.insurancePolicyNumber).toBe(POLICY)
      expect(row.documents[0].file).toBe(DOC_FILE)
      expect(row.dailyPrice).toBe(300)
    },
  )

  it('anonymous: refused, no sentinel in the body', async () => {
    const res = await bookingCars()
    expect(res.status).not.toBe(200)
    const json = JSON.stringify(res.body)
    for (const sentinel of SENTINELS) {
      expect(json).not.toContain(sentinel)
    }
  })
})

describe('R29 #1 - getCars regression (existing strip untouched)', () => {
  const getCars = (token: string) => appRequest(app)
    .post('/api/cars/1/10')
    .set(env.X_ACCESS_TOKEN, token)
    .send({ suppliers: [supplier._id.toString()] })
  const findRow = (res: any) => (res.body[0].resultData as any[])
    .find((r) => r._id.toString() === car._id.toString())

  it('owner: financing + documents still present', async () => {
    const res = await getCars(ownerToken)
    expect(res.status).toBe(200)
    const row = findRow(res)
    expect(row.financing.lender).toBe(LENDER)
    expect(row.documents[0].file).toBe(DOC_FILE)
  })

  it('mechanic: financing + documents still stripped', async () => {
    const res = await getCars(tokens.mechanic)
    expect(res.status).toBe(200)
    const row = findRow(res)
    expect('financing' in row).toBe(false)
    expect('documents' in row).toBe(false)
    expect(JSON.stringify(row)).not.toContain(LENDER)
  })
})

describe('R29 #3 - work-order list expenseTotal masking', () => {
  const list = (token: string) => appRequest(app)
    .get('/api/maintenance-work-orders')
    .set(env.X_ACCESS_TOKEN, token)
  const findRow = (res: any) => (res.body.rows as any[])
    .find((r) => r._id.toString() === workOrder._id.toString())

  it('mechanic: expenseTotal key absent, expenseCount + job fields intact', async () => {
    const res = await list(tokens.mechanic)
    expect(res.status).toBe(200)
    const row = findRow(res)
    expect(row).toBeTruthy()
    expect('expenseTotal' in row).toBe(false)
    expect(row.expenseCount).toBe(2)
    expect(row.title).toContain('GA R29 job')
    expect(JSON.stringify(row)).not.toContain('7500')
  })

  it.each([['owner', () => ownerToken], ['manager', () => tokens.manager], ['accountant', () => tokens.accountant], ['readonly', () => tokens.readonly]])(
    '%s: expenseTotal unchanged (7500, count 2)',
    async (_label, token) => {
      const res = await list(token())
      expect(res.status).toBe(200)
      const row = findRow(res)
      expect(row.expenseTotal).toBe(7500)
      expect(row.expenseCount).toBe(2)
    },
  )

  it('counter: no ReadExpenses, door stays refused', async () => {
    const res = await list(tokens.counter)
    expect(res.status).toBe(403)
  })
})
