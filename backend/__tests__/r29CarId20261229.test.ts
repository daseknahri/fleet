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
import {
  POLICY_FRANCHISE_GPS_FIELDS,
  PRIVATE_CAR_FIELDS,
  PUBLIC_CAR_FIELDS,
  stripPolicyFranchiseGps,
} from '../src/utils/carPublicRow'

// GA R29 residual (car-leak lane follow-up):
//  - GET /api/car/:id/:language is public (verifyTokenOptional) and
//    stripped only credit + documents, so an anonymous / customer /
//    foreign-agency caller who knew a car id still received
//    insurancePolicyNumber/Provider/Type, franchise amounts,
//    lastKnownLocation(+At), paper expiries, garage/service/
//    odometer. Non-agency/non-admin callers now get the shared
//    publicCarRow allowlist; owning-agency + platform-admin rows
//    are unchanged (counter franchise defaults, mechanic
//    service/garage, car form).
//  - POST /api/cars (getCars bulk list) ruling: policy/franchise/
//    GPS masked for CounterAgent / Mechanic / Accountant (no
//    proven need on the bulk door; mechanic keeps service/garage,
//    counter re-reads the chosen car via agency getCar). ReadOnly
//    (audit role), Owner, Manager, Admin unchanged.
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
const tokens: Record<string, string> = {}
let ownerToken = ''

const LENDER = `R29ID-LENDER-${suffix}`
const POLICY = `R29ID-POLICY-${suffix}`
const PROVIDER = `R29ID-PROVIDER-${suffix}`
const DOC_FILE = `r29id-private-doc-${suffix}.pdf`
const GARAGE = `R29ID-GARAGE-${suffix}`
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

// Everything frontend Checkout.tsx / Booking.tsx read off getCar:
// prices + options + deposit (calculateTotalPrice), oneWayFee,
// operationalStatus, supplier payLater/licenseRequired/
// priceChangeRate/fullName/avatar/_id, name, populated locations.
const expectCheckoutFields = (row: any) => {
  expect(row._id.toString()).toBe(car._id.toString())
  expect(row.name).toContain('GA R29ID Car')
  expect(row.licensePlate).toBe('88888-C-8')
  expect(row.dailyPrice).toBe(300)
  expect(row.discountedDailyPrice).toBe(270)
  expect(row.deposit).toBe(1500)
  expect(row.cancellation).toBe(50)
  expect(row.amendments).toBe(40)
  expect(row.theftProtection).toBe(30)
  expect(row.collisionDamageWaiver).toBe(40)
  expect(row.fullInsurance).toBe(60)
  expect(row.additionalDriver).toBe(20)
  expect(row.oneWayFee).toBe(120)
  expect(row.operationalStatus).toBe(bookcarsTypes.CarOperationalStatus.InService)
  expect(row.available).toBe(true)
  expect(row.minimumAge).toBe(21)
  expect(row.supplier._id.toString()).toBe(supplier._id.toString())
  expect(row.supplier.fullName).toContain('GA R29ID agency')
  expect(row.supplier.priceChangeRate).toBe(5)
  expect(row.supplier.payLater).toBe(true)
  expect(row.supplier.licenseRequired).toBe(true)
  expect(row.isDateBasedPrice).toBe(true)
  expect(row.dateBasedPrices).toHaveLength(1)
  expect(row.dateBasedPrices[0].dailyPrice).toBe(250)
  // Populated locations keep their display name for the picker.
  expect(row.locations).toHaveLength(1)
  expect(row.locations[0]._id.toString()).toBe(location._id.toString())
  expect(row.locations[0].name).toContain('GA R29ID')
  // No top-level key outside the allowlist.
  for (const key of Object.keys(row)) {
    expect(PUBLIC_CAR_FIELDS).toContain(key)
  }
}

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `ga-r29id-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R29ID ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    ...extra,
  } as any)
  ids.users.push(row._id)
  tokens[label] = await authHelper.encryptJWT({ id: row._id.toString() })
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await AgencyMembership.create({
    supplier: supplier._id, user: user._id, role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  ids.memberships.push(membership._id)
  return user
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)

  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier, {
    phone: '+212612345678',
    priceChangeRate: 5,
    publiclyListed: true,
    licenseRequired: true,
  })
  ownerToken = tokens.agency
  await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
  await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  await makeStaff('readonly', bookcarsTypes.AgencyRole.ReadOnly)
  await makeUser('admin', bookcarsTypes.UserType.Admin)
  await makeUser('customer', bookcarsTypes.UserType.User)
  await makeUser('foreign', bookcarsTypes.UserType.Supplier, { publiclyListed: true })

  const value = await LocationValue.create({ language: 'en', value: `GA R29ID ${suffix}` })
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
    name: `GA R29ID Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, discountedDailyPrice: 270,
    weeklyPrice: 1800, deposit: 1500, available: true,
    operationalStatus: bookcarsTypes.CarOperationalStatus.InService,
    licensePlate: '88888-C-8', make: 'Dacia', model: 'Logan', year: 2024,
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
})

afterAll(async () => {
  await AgencyReturnSettings.deleteMany({ supplier: supplier._id })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await DateBasedPrice.deleteMany({ _id: { $in: ids.dateBasedPrices } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R29 residual - stripPolicyFranchiseGps (unit)', () => {
  it('removes exactly the policy/franchise/GPS block, keeps service/garage/paper expiries', () => {
    const row: Record<string, unknown> = {
      _id: 'c1', name: 'Car', service: { nextOilChangeKm: 90000 },
      garage: { garageName: GARAGE }, insuranceExpiryDate: 'x',
      vignetteExpiryDate: 'x', technicalInspectionExpiryDate: 'x',
      odometerKm: 81234,
    }
    for (const field of POLICY_FRANCHISE_GPS_FIELDS) {
      row[field] = 'secret'
    }
    const out = stripPolicyFranchiseGps(row)
    expect(out).toBe(row)
    for (const field of POLICY_FRANCHISE_GPS_FIELDS) {
      expect(field in out).toBe(false)
    }
    expect(out.service).toEqual({ nextOilChangeKm: 90000 })
    expect(out.garage).toEqual({ garageName: GARAGE })
    expect(out.insuranceExpiryDate).toBe('x')
    expect(out.odometerKm).toBe(81234)
    // The masked block is a subset of the private list (no drift:
    // nothing masked here is ever public).
    for (const field of POLICY_FRANCHISE_GPS_FIELDS) {
      expect(PRIVATE_CAR_FIELDS).toContain(field)
    }
  })
})

describe('R29 residual - GET /api/car/:id/:language', () => {
  const getCar = (token?: string) => {
    const req = appRequest(app).get(`/api/car/${car._id.toString()}/en`)
    if (token) {
      req.set(env.X_ACCESS_TOKEN, token)
    }
    return req
  }

  it('anonymous: allowlisted row, deep scan clean, checkout fields intact', async () => {
    const res = await getCar()
    expect(res.status).toBe(200)
    expectNoPrivate(res.body)
    expectCheckoutFields(res.body)
  })

  it.each(['customer', 'foreign'])(
    '%s (non-agency): same allowlisted row, deep scan clean',
    async (label) => {
      const res = await getCar(tokens[label])
      expect(res.status).toBe(200)
      expectNoPrivate(res.body)
      expectCheckoutFields(res.body)
    },
  )

  it.each([
    ['owner', () => ownerToken],
    ['manager', () => tokens.manager],
    ['admin', () => tokens.admin],
  ])('%s: agency/admin row unchanged (policy/franchise/GPS/financing/documents/paperRows)', async (_label, token) => {
    const res = await getCar(token())
    expect(res.status).toBe(200)
    expect(res.body.insurancePolicyNumber).toBe(POLICY)
    expect(res.body.insuranceProvider).toBe(PROVIDER)
    expect(res.body.franchiseAmount).toBe(7000)
    expect(res.body.franchiseReducedAmount).toBe(300)
    expect(res.body.lastKnownLocation.toString()).toBe(location._id.toString())
    expect(res.body.gpsExpiryDate).toBeTruthy()
    expect(res.body.financing.lender).toBe(LENDER)
    expect(res.body.documents[0].file).toBe(DOC_FILE)
    expect(res.body.garage.garageName).toBe(GARAGE)
    expect(res.body.service.nextOilChangeKm).toBe(90000)
    expect(res.body.paperRows).toHaveLength(5)
    expect(res.body.oneWayFee).toBe(120)
  })

  // Agency staff keep the single-car door by design: counter reads
  // franchise/insurance defaults for the chosen car here
  // (CreateBooking/UpdateBooking), mechanic reads service/garage.
  // Only the bulk list masks them (below). Credit/documents strips
  // that already existed on this door still stand.
  it.each(['counter', 'mechanic', 'accountant', 'readonly'])(
    '%s (own agency): single-car row unchanged except pre-existing credit strip',
    async (label) => {
      const res = await getCar(tokens[label])
      expect(res.status).toBe(200)
      expect(res.body.franchiseAmount).toBe(7000)
      expect(res.body.insurancePolicyNumber).toBe(POLICY)
      expect(res.body.service.nextOilChangeKm).toBe(90000)
      expect(res.body.garage.garageName).toBe(GARAGE)
      expect('financing' in res.body).toBe(false)
      expect(JSON.stringify(res.body)).not.toContain(LENDER)
      expect(res.body.oneWayFee).toBe(120)
    },
  )
})

describe('R29 residual - POST /api/cars (getCars) policy/franchise/GPS ruling', () => {
  const getCars = (token: string) => appRequest(app)
    .post('/api/cars/1/10')
    .set(env.X_ACCESS_TOKEN, token)
    .send({ suppliers: [supplier._id.toString()] })
  const findRow = (res: any) => (res.body[0].resultData as any[])
    .find((r) => r._id.toString() === car._id.toString())

  it.each(['mechanic', 'counter', 'accountant'])(
    '%s: policy/franchise/GPS keys absent at any depth, operator fields kept',
    async (label) => {
      const res = await getCars(tokens[label])
      expect(res.status).toBe(200)
      const row = findRow(res)
      expect(row).toBeTruthy()
      const keys = deepKeys(row)
      for (const field of POLICY_FRANCHISE_GPS_FIELDS) {
        expect(keys.has(field)).toBe(false)
      }
      const json = JSON.stringify(row)
      expect(json).not.toContain(POLICY)
      expect(json).not.toContain(PROVIDER)
      expect(json).not.toContain(LENDER)
      // Pre-existing credit/documents strip still stands.
      expect('financing' in row).toBe(false)
      expect('documents' in row).toBe(false)
      // Operator surface kept: mechanic service/garage, paper
      // expiries (counter must not rent expired-paper cars),
      // odometer, prices, oneWayFee.
      expect(row.service.nextOilChangeKm).toBe(90000)
      expect(row.garage.garageName).toBe(GARAGE)
      expect(row.insuranceExpiryDate).toBeTruthy()
      expect(row.vignetteExpiryDate).toBeTruthy()
      expect(row.odometerKm).toBe(81234)
      expect(row.dailyPrice).toBe(300)
      expect(row.oneWayFee).toBe(120)
    },
  )

  it.each([
    ['owner', () => ownerToken],
    ['manager', () => tokens.manager],
    ['readonly', () => tokens.readonly],
    ['admin', () => tokens.admin],
  ])('%s: bulk row unchanged (policy/franchise/GPS present)', async (_label, token) => {
    const res = await getCars(token())
    expect(res.status).toBe(200)
    const row = findRow(res)
    expect(row).toBeTruthy()
    expect(row.insurancePolicyNumber).toBe(POLICY)
    expect(row.insuranceProvider).toBe(PROVIDER)
    expect(row.franchiseAmount).toBe(7000)
    expect(row.franchiseReducedAmount).toBe(300)
    expect(row.franchiseBuybackDailyRate).toBe(90)
    expect(row.lastKnownLocation.toString()).toBe(location._id.toString())
    expect(row.gpsExpiryDate).toBeTruthy()
    expect(row.service.nextOilChangeKm).toBe(90000)
  })

  it('owner/manager/admin bulk row still carries financing + documents', async () => {
    for (const token of [ownerToken, tokens.manager, tokens.admin]) {
      const res = await getCars(token)
      expect(res.status).toBe(200)
      const row = findRow(res)
      expect(row.financing.lender).toBe(LENDER)
      expect(row.documents[0].file).toBe(DOC_FILE)
    }
  })

  it('anonymous: bulk door refused, no sentinel in the body', async () => {
    const res = await appRequest(app)
      .post('/api/cars/1/10')
      .send({ suppliers: [supplier._id.toString()] })
    expect(res.status).not.toBe(200)
    const json = JSON.stringify(res.body)
    for (const sentinel of SENTINELS) {
      expect(json).not.toContain(sentinel)
    }
  })
})
