import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import ContractCharge from '../src/models/ContractCharge'
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import { postRentalPayment } from '../src/utils/ledger'

// R5 dashboard/pricing truth (29 Dec 2026, gap-hunt #5/#8/#9/#10):
//  (a) booking list read-model carries the true receivable figure
//      (approved damage included) — rent paid + damage unpaid must
//      never read paid-in-full;
//  (b) dashboard summary carries documents/credit/cash blocks from
//      the server aggregate (no full-list client fetches);
//  (c) setup candidates scan is uncapped: the one complete car
//      beyond 200 incomplete cars is returned, client identity
//      numbers never cross the wire.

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
let adminToken: string
let adminId: string
let supplier: any
let driver: any
let location: any
let car: any
let bookingId: mongoose.Types.ObjectId

const day = 86400000
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const at = (days: number) => new Date(Date.now() + days * day)
const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const valueIds: mongoose.Types.ObjectId[] = []
const bookingIds: mongoose.Types.ObjectId[] = []

const snapshot = (rentalTotal: number, depositAmount: number) => ({
  version: 1,
  baseCurrency: 'MAD',
  paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
  rentalTotal,
  depositAmount,
  amountDueNow: rentalTotal,
  amountDueNowInPaymentCurrency: rentalTotal,
  quotedAt: new Date(),
})

const get = (path: string) => appRequest(app).get(path).set(env.X_ACCESS_TOKEN, adminToken)

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r5dash-admin', email: `r5dash-admin-${rand()}@test.bookcars.ma`,
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
  } as any)
  adminId = admin._id.toString()
  adminToken = await authHelper.encryptJWT({ id: adminId })

  supplier = await User.create({
    email: `r5dash-supplier-${rand()}@test.bookcars.ma`, fullName: 'R5 Dash Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
    blacklisted: false, payLater: true,
  } as any)
  userIds.push(supplier._id)
  driver = await User.create({
    email: `r5dash-driver-${rand()}@test.bookcars.ma`, fullName: 'R5 Dash Driver',
    phone: '0612345678', language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
    cinNumber: 'AB123456', licenseNumber: 'LIC-9988',
  } as any)
  userIds.push(driver._id)

  const valueFr = await LocationValue.create({ language: 'fr', value: `R5 Tanger ${rand()}` })
  const valueAr = await LocationValue.create({ language: 'ar', value: `طنجة ${rand()}` })
  valueIds.push(valueFr._id, valueAr._id)
  location = await Location.create({
    country: oid(), values: [valueFr._id, valueAr._id], supplier: supplier._id,
  } as any)
  locationIds.push(location._id)

  const carFields = {
    supplier: supplier._id, minimumAge: 21, locations: [location._id],
    dailyPrice: 300, deposit: 2000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  }
  // 205 incomplete cars first: the complete one sits beyond any
  // 200-row client sample.
  const incomplete = Array.from({ length: 205 }, (_, i) => ({
    name: `R5 incomplete ${i}`, ...carFields, available: false, dailyPrice: 0,
  }))
  const inserted = await Car.insertMany(incomplete as any[])
  carIds.push(...inserted.map((row: any) => row._id))

  car = await Car.create({
    name: 'R5 complete car', licensePlate: '54321-B-6', image: 'cover.jpg',
    insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, insurancePolicyNumber: 'POL-R5',
    insuranceExpiryDate: at(10), franchiseAmount: 5000,
    technicalInspectionExpiryDate: at(90), vignetteExpiryDate: at(90),
    documents: [{ kind: bookcarsTypes.CarDocumentKind.Insurance, file: 'scan.pdf' }],
    financing: {
      type: bookcarsTypes.CarFinancingType.Credit, lender: 'R5 Bank',
      instalmentAmount: 2500, durationMonths: 36, firstDueDate: at(5),
      nextDueDate: at(5), remainingAmount: 90000,
    },
    ...carFields,
  } as any)
  carIds.push(car._id)

  // Rent fully paid, deposit held, approved damage 700 unpaid.
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: at(-1), to: at(2), status: bookcarsTypes.BookingStatus.Paid,
    lifecycle: bookcarsTypes.ContractLifecycle.Active, price: 900,
    financialSnapshot: snapshot(900, 2000),
  } as any)
  bookingId = booking._id
  bookingIds.push(booking._id)
  const pay = (amount: number, purpose: bookcarsTypes.RentalPaymentPurpose) => postRentalPayment({
    bookingId: bookingId.toString(), date: new Date(), amount, currency: 'MAD',
    method: bookcarsTypes.RentalPaymentMethod.Cash, purpose,
    source: bookcarsTypes.RentalPaymentSource.Manual, actorId: adminId,
  } as any)
  await pay(900, bookcarsTypes.RentalPaymentPurpose.Rent)
  await pay(2000, bookcarsTypes.RentalPaymentPurpose.Deposit)
  await ContractCharge.create({
    supplier: supplier._id, booking: bookingId, amount: 700, currency: 'MAD',
    type: bookcarsTypes.ContractChargeType.Damage,
    status: bookcarsTypes.ApprovalDecision.Approved, reason: 'door dent',
  } as any)

  // One completed booking (setup first-contract) + open cash session.
  const completed = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: at(-9), to: at(-7), status: bookcarsTypes.BookingStatus.PaidInFull,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed, price: 600,
    financialSnapshot: snapshot(600, 2000),
  } as any)
  bookingIds.push(completed._id)

  const session = await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash,
    currency: 'MAD', openedAt: new Date(), openedBy: adminId,
    openingBalance: 1000, status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
  await CashMovement.create({
    supplier: supplier._id, session: session._id,
    account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD',
    date: new Date(), direction: bookcarsTypes.CashMovementDirection.In,
    amount: 450, source: bookcarsTypes.CashMovementSource.Manual, status: 'confirmed',
  } as any)
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await ContractCharge.deleteMany({ booking: { $in: bookingIds } })
  await RentalPayment.deleteMany({ booking: { $in: bookingIds } })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: valueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await User.deleteOne({ _id: adminId })
  await databaseHelper.close()
})

describe('R5 dashboard truth', () => {
  it('booking list read-model: unpaid approved damage is outstanding, never paid-in-full', async () => {
    const res = await appRequest(app)
      .post('/api/bookings/1/10/en')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({
        suppliers: [supplier._id.toString()],
        statuses: Object.values(bookcarsTypes.BookingStatus),
      })
    expect(res.status).toBe(200)
    const rows = res.body[0].resultData
    const row = rows.find((r: any) => r._id === bookingId.toString())
    expect(row).toBeTruthy()
    expect(row.rentOutstanding).toBe(0)
    expect(row.outstandingBalance).toBe(700)
    expect(row.depositDue).toBe(0)
    expect(row.depositHeld).toBe(2000)
    expect(row.cashToCollect).toBe(700)
  })

  it('dashboard summary carries documents/credit/cash server blocks', async () => {
    const from = at(-30).toISOString()
    const to = at(30).toISOString()
    const res = await get(`/api/dashboard/summary?from=${from}&to=${to}&supplier=${supplier._id}`)
    expect(res.status).toBe(200)
    expect(res.body.documentsExpiring).toBeGreaterThanOrEqual(1)
    const doc = res.body.documents.find((r: any) => r.kind === 'insurance')
    expect(doc).toBeTruthy()
    expect(doc.carLabel).toContain('54321-B-6')
    expect(res.body.credit.exists).toBe(true)
    const creditRow = res.body.credit.due.find((r: any) => r.carId === car._id.toString())
    expect(creditRow).toBeTruthy()
    expect(creditRow.lender).toBe('R5 Bank')
    const cash = res.body.cash.accounts.find((a: any) => a.account === 'cash')
    expect(cash.openExpected).toBe(1450)
    expect(res.body.cash.openExpectedTotal).toBe(1450)
  })

  it('setup candidates: complete car beyond row 200, presence flags only', async () => {
    const res = await get(`/api/dashboard/setup-candidates?supplier=${supplier._id}`)
    expect(res.status).toBe(200)
    expect(res.body.totals.cars).toBeGreaterThanOrEqual(206)
    expect(res.body.cars[0].name).toBe('R5 complete car')
    expect(res.body.clients[0].cinNumber).toBe('present')
    expect(res.body.clients[0].licenseNumber).toBe('present')
    expect(JSON.stringify(res.body)).not.toContain('AB123456')
    expect(JSON.stringify(res.body)).not.toContain('LIC-9988')
    const bilingual = res.body.locations.some((l: any) => (
      l.values.some((v: any) => v.language === 'fr' && v.value)
      && l.values.some((v: any) => v.language === 'ar' && v.value)
    ))
    expect(bilingual).toBe(true)
    expect(res.body.hasCashSession).toBe(true)
    expect(res.body.hasCompletedBooking).toBe(true)
  })
})
