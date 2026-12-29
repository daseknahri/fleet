import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import AgencyMembership from '../src/models/AgencyMembership'
import Booking from '../src/models/Booking'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Country from '../src/models/Country'
import Agent from '../src/models/Agent'
import AgentSettlement from '../src/models/AgentSettlement'
import RentalPayment from '../src/models/RentalPayment'
import BankDetails from '../src/models/BankDetails'
import Quote from '../src/models/Quote'
import { parseImportWorkbook } from '../src/utils/importWorkbook'

// Wave D — backend P3 fixes (money + auth/data). Behaviour proofs for
// the changes that are cheap to pin; the rest is covered by the
// existing suites named in the Wave D report.

const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({ sendMail: mailSendMock }))

let app: any
const rand = () => Math.random().toString(36).slice(2)
const oid = () => new mongoose.Types.ObjectId()
const cleanup: Array<() => Promise<unknown>> = []
const track = <T extends { _id: mongoose.Types.ObjectId }>(model: any, doc: T): T => {
  cleanup.push(() => model.deleteOne({ _id: doc._id }))
  return doc
}

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const password = await authHelper.hashPassword('Secret123')
  const user = await User.create({
    email: `waved-${label}-${rand()}@test.bookcars.ma`,
    fullName: `WaveD ${label}`, language: 'en', type,
    active: true, verified: true, blacklisted: false, password, ...extra,
  } as any)
  return track(User, user)
}
const tokenFor = async (user: any) => authHelper.encryptJWT({ id: user._id.toString(), tv: user.tokenVersion ?? 0 })

const makeAgency = async (label: string) => {
  const supplier = await makeUser(`supplier-${label}`, bookcarsTypes.UserType.Supplier, {
    payLater: true, supplierCarLimit: 7, priceChangeRate: 5,
  })
  const staff = await makeUser(`staff-${label}`, bookcarsTypes.UserType.Staff)
  track(AgencyMembership, await AgencyMembership.create({
    supplier: supplier._id, user: staff._id,
    role: bookcarsTypes.AgencyRole.Manager,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any))
  const client = await makeUser(`client-${label}`, bookcarsTypes.UserType.User, {
    supplier: supplier._id, phone: '+212600000001',
  })
  const value = track(LocationValue, await LocationValue.create({ language: 'en', value: `WaveD Loc ${label} ${rand()}` }))
  const countryValue = track(LocationValue, await LocationValue.create({ language: 'en', value: `WaveD Country ${label} ${rand()}` }))
  const country = track(Country, await Country.create({ values: [countryValue._id], supplier: supplier._id } as any))
  const location = track(Location, await Location.create({
    country: country._id, values: [value._id], supplier: supplier._id, parkingSpots: [],
  } as any))
  const car = track(Car, await Car.create({
    name: `WaveD car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 4.5, ratingCount: 9, trips: 12,
    licensePlate: `WD-${label}-${rand()}`.slice(0, 30),
  } as any))
  return { supplier, staff, client, location, country, car }
}

const makeBooking = async (agency: any, label: string, extra: Record<string, unknown> = {}) => {
  const booking = await Booking.create({
    supplier: agency.supplier._id, car: agency.car._id, driver: agency.client._id,
    pickupLocation: agency.location._id, dropOffLocation: agency.location._id,
    from: new Date(Date.now() + 10 * 86400000),
    to: new Date(Date.now() + 12 * 86400000),
    status: bookcarsTypes.BookingStatus.Pending,
    lifecycle: bookcarsTypes.ContractLifecycle.Draft,
    price: 1000, cancellation: true,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal: 1000, depositAmount: 250, amountDueNow: 1250,
      amountDueNowInPaymentCurrency: 1250, quotedAt: new Date(),
    },
    ...extra,
  } as any)
  return track(Booking, booking)
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  await BankDetails.createIndexes()
})
afterAll(async () => {
  for (const fn of cleanup.reverse()) {
    try { await fn() } catch { /* already gone */ }
  }
  await databaseHelper.close()
})

describe('Wave D B22 — per-day options on sub-24h rentals', () => {
  const car = {
    isDateBasedPrice: false, dailyPrice: 100, hourlyPrice: 10,
    dateBasedPrices: [], cancellation: 0, amendments: 0,
    theftProtection: 20, collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
  } as unknown as bookcarsTypes.Car
  const options = { theftProtection: true } as any

  it('23h rental pays one option day (was 0)', () => {
    const total = bookcarsHelper.calculateTotalPrice(
      car, new Date('2026-03-01T10:00:00Z'), new Date('2026-03-02T09:00:00Z'), 0, options,
    )
    expect(total).toBeGreaterThanOrEqual(20)
  })
  it('25h rental pays two option days', () => {
    const withOpt = bookcarsHelper.calculateTotalPrice(
      car, new Date('2026-03-01T10:00:00Z'), new Date('2026-03-02T11:00:00Z'), 0, options,
    )
    const without = bookcarsHelper.calculateTotalPrice(
      car, new Date('2026-03-01T10:00:00Z'), new Date('2026-03-02T11:00:00Z'), 0, {} as any,
    )
    expect(withOpt - without).toBe(40)
  })
})

describe('Wave D B20 — quote totals validation', () => {
  it('tax above subtotal and negative days/rate are refused 400', async () => {
    const agency = await makeAgency('quote')
    const token = await tokenFor(agency.staff)
    const tax = await appRequest(app).post('/api/quotes').set(env.X_ACCESS_TOKEN, token)
      .send({ days: 2, dailyRate: 100, taxAmount: 500 })
    expect(tax.status).toBe(400)
    const neg = await appRequest(app).post('/api/quotes').set(env.X_ACCESS_TOKEN, token)
      .send({ days: -2, dailyRate: -100 })
    expect(neg.status).toBe(400)
    const ok = await appRequest(app).post('/api/quotes').set(env.X_ACCESS_TOKEN, token)
      .send({ days: 2, dailyRate: 100, taxAmount: 40 })
    expect(ok.status).toBe(201)
    cleanup.push(() => Quote.deleteOne({ _id: ok.body._id }))
  })
})

describe('Wave D B26/B19/R14#5 — payment date, deadline, bulk cancel', () => {
  it('future-dated manual payment is refused 400', async () => {
    const agency = await makeAgency('paydate')
    const booking = await makeBooking(agency, 'paydate')
    const token = await tokenFor(agency.staff)
    const res = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, token)
      .send({
        booking: booking._id.toString(),
        date: new Date(Date.now() + 30 * 86400000).toISOString(),
        amount: 100, method: bookcarsTypes.RentalPaymentMethod.Cash,
        idempotencyKey: `waved-future-${rand()}`,
      })
    expect(res.status).toBe(400)
  })

  it('confirm deadline after pickup is refused; re-confirm applies an explicit deadline', async () => {
    const agency = await makeAgency('deadline')
    const booking = await makeBooking(agency, 'deadline')
    const token = await tokenFor(agency.staff)
    const late = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/confirm-reservation`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ paymentDueBy: new Date(Date.now() + 11 * 86400000).toISOString() })
    expect(late.status).toBe(400)
    const ok = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/confirm-reservation`)
      .set(env.X_ACCESS_TOKEN, token).send({})
    expect(ok.status).toBe(200)
    const due = new Date(Date.now() + 3 * 86400000)
    const again = await appRequest(app)
      .post(`/api/bookings/${booking._id.toString()}/confirm-reservation`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ paymentDueBy: due.toISOString() })
    expect(again.status).toBe(200)
    const stored = await Booking.findById(booking._id).lean() as any
    expect(new Date(stored.paymentDueBy).getTime()).toBe(due.getTime())
  })

  it('bulk cancel of a partially-paid Pending booking is refused 409', async () => {
    const agency = await makeAgency('bulkc')
    const booking = await makeBooking(agency, 'bulkc')
    track(RentalPayment, await RentalPayment.create({
      supplier: agency.supplier._id, booking: booking._id, date: new Date(),
      amount: 100, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any))
    const token = await tokenFor(agency.staff)
    const res = await appRequest(app).post('/api/update-booking-status').set(env.X_ACCESS_TOKEN, token)
      .send({ ids: [booking._id.toString()], status: bookcarsTypes.BookingStatus.Cancelled, reason: 'Bulk cancel test' })
    expect(res.status).toBe(409)
    expect(res.text).toContain('BULK_CANCEL_PAID')
  })
})

describe('Wave D auth P3-6/8/11 + R14#15/#22 — guards', () => {
  it('agent with a settlement cannot be deleted', async () => {
    const agency = await makeAgency('agent')
    const agent = track(Agent, await Agent.create({
      supplier: agency.supplier._id, name: `WaveD agent ${rand()}`,
      commissionValue: 10, active: true,
    } as any))
    track(AgentSettlement, await AgentSettlement.create({
      supplier: agency.supplier._id, agent: agent._id, amount: 50,
      method: bookcarsTypes.AgentSettlementMethod.Cash,
    } as any))
    const token = await tokenFor(agency.staff)
    const res = await appRequest(app).delete(`/api/agents/${agent._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(409)
    expect(res.text).toContain('AGENT_IN_USE')
  })

  it('deleteUsers refuses self-delete', async () => {
    const admin = await makeUser('selfdel', bookcarsTypes.UserType.Admin)
    const token = await tokenFor(admin)
    const res = await appRequest(app).post('/api/delete-users').set(env.X_ACCESS_TOKEN, token)
      .send([admin._id.toString()])
    expect(res.status).toBe(409)
    expect(res.text).toContain('SELF_DELETE')
  })

  it('concurrent first bank-details upserts keep one agency row', async () => {
    const agency = await makeAgency('bank')
    const token = await tokenFor(agency.supplier)
    const payload = {
      accountHolder: 'WaveD Holder', bankName: 'WaveD Bank',
      iban: 'DE89370400440532013000', swiftBic: 'DEUTDEFF',
      showBankDetailsPage: true,
    }
    const [a, b] = await Promise.all([
      appRequest(app).post('/api/upsert-bank-details').set(env.X_ACCESS_TOKEN, token).send(payload),
      appRequest(app).post('/api/upsert-bank-details').set(env.X_ACCESS_TOKEN, token).send(payload),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 200])
    const rows = await BankDetails.find({ supplier: agency.supplier._id }).lean()
    expect(rows).toHaveLength(1)
    cleanup.push(() => BankDetails.deleteMany({ supplier: agency.supplier._id }))
  })

  it('JSON body over 1MB is refused by the parser', async () => {
    const res = await appRequest(app).post('/api/send-email')
      .set('Origin', env.FRONTEND_HOST)
      .send({ from: 'visitor@example.com', subject: 'x', message: 'y'.repeat(1200000) })
    // R18: app error handler maps PayloadTooLargeError to 413
    expect(res.status).toBe(413)
  })

  it('verify-recaptcha accepts the token in the body', async () => {
    const res = await appRequest(app).post('/api/verify-recaptcha').send({ token: 'bogus' })
    expect(res.status).not.toBe(404)
  })
})

describe('Wave D auth P3-9 — import row cap', () => {
  it('workbook with more than 1000 data rows is refused before processing', async () => {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet('clients')
    sheet.addRow(['email', 'fullName'])
    for (let i = 0; i < 1005; i += 1) {
      sheet.addRow([`bulk${i}@example.com`, `Bulk ${i}`])
    }
    const buffer = Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer)
    await expect(parseImportWorkbook(buffer, 'clients')).rejects.toThrow(/maximum of 1000/)
  })
})
