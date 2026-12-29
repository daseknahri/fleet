import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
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
import Quote from '../src/models/Quote'
import Invoice from '../src/models/Invoice'

// Devis TVA incluse/excluse (Car-Pro parity, 2026-12-29): explicit rate
// chips + VAT-included entered price, derived server-side in minor
// units so HT + TVA = TTC exactly. Manual taxAmount override unchanged.

const mailSendMock: any = jest.fn(async () => ({}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({ sendMail: mailSendMock }))

let app: any
const rand = () => Math.random().toString(36).slice(2)
const cleanup: Array<() => Promise<unknown>> = []
const track = <T extends { _id: mongoose.Types.ObjectId }>(model: any, doc: T): T => {
  cleanup.push(() => model.deleteOne({ _id: doc._id }))
  return doc
}
const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const password = await authHelper.hashPassword('Secret123')
  const user = await User.create({
    email: `qtva-${label}-${rand()}@test.bookcars.ma`,
    fullName: `QTVA ${label}`, language: 'fr', type,
    active: true, verified: true, blacklisted: false, password, ...extra,
  } as any)
  return track(User, user)
}
const tokenFor = async (user: any) => authHelper.encryptJWT({ id: user._id.toString(), tv: user.tokenVersion ?? 0 })

const makeAgency = async (label: string, supplierExtra: Record<string, unknown> = {}) => {
  const supplier = await makeUser(`supplier-${label}`, bookcarsTypes.UserType.Supplier, {
    payLater: true, supplierCarLimit: 7, priceChangeRate: 5, ...supplierExtra,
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
  const value = track(LocationValue, await LocationValue.create({ language: 'fr', value: `QTVA Loc ${label} ${rand()}` }))
  const countryValue = track(LocationValue, await LocationValue.create({ language: 'fr', value: `QTVA Country ${label} ${rand()}` }))
  const country = track(Country, await Country.create({ values: [countryValue._id], supplier: supplier._id } as any))
  const location = track(Location, await Location.create({
    country: country._id, values: [value._id], supplier: supplier._id, parkingSpots: [],
  } as any))
  const car = track(Car, await Car.create({
    name: `QTVA car ${label}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 4.5, ratingCount: 9, trips: 12,
    licensePlate: `QT-${label}-${rand()}`.slice(0, 30),
  } as any))
  return { supplier, staff, client, location, car }
}

const createQuote = async (token: string, body: Record<string, unknown>) => {
  const res = await appRequest(app).post('/api/quotes').set(env.X_ACCESS_TOKEN, token).send(body)
  if (res.status === 201) cleanup.push(() => Quote.deleteOne({ _id: res.body._id }))
  return res
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
})
afterAll(async () => {
  for (const fn of cleanup.reverse()) {
    try { await fn() } catch { /* already gone */ }
  }
  await databaseHelper.close()
})

describe('devis TVA incluse/excluse', () => {
  it('incluse 20%: entered TTC 1200 derives HT 1000 + TVA 200', async () => {
    const agency = await makeAgency('incl20')
    const token = await tokenFor(agency.staff)
    const res = await createQuote(token, { subtotal: 1200, taxRate: 20, taxIncluded: true })
    expect(res.status).toBe(201)
    expect(res.body.subtotal).toBe(1000)
    expect(res.body.taxAmount).toBe(200)
    expect(res.body.total).toBe(1200)
    expect(res.body.taxRate).toBe(20)
    expect(res.body.taxIncluded).toBe(true)
  })

  it('excluse 10%: HT 1000 + TVA 100 = TTC 1100; rounding incluse 100@20 exact', async () => {
    const agency = await makeAgency('excl10')
    const token = await tokenFor(agency.staff)
    const excl = await createQuote(token, { subtotal: 1000, taxRate: 10, taxIncluded: false })
    expect(excl.status).toBe(201)
    expect([excl.body.subtotal, excl.body.taxAmount, excl.body.total]).toEqual([1000, 100, 1100])
    expect(excl.body.taxIncluded).toBe(false)
    const round = await createQuote(token, { subtotal: 100, taxRate: 20, taxIncluded: true })
    expect(round.status).toBe(201)
    expect(round.body.subtotal).toBe(83.33)
    expect(round.body.taxAmount).toBe(16.67)
    expect(round.body.total).toBe(100)
    expect(round.body.subtotal + round.body.taxAmount).toBeCloseTo(round.body.total, 2)
  })

  it('days x dailyRate incluse, rate 0, and agency-rate incluse', async () => {
    const agency = await makeAgency('days', { vatEnabled: true, vatRate: 10 })
    const token = await tokenFor(agency.staff)
    const days = await createQuote(token, { days: 3, dailyRate: 400, taxRate: 20, taxIncluded: true })
    expect([days.body.subtotal, days.body.taxAmount, days.body.total]).toEqual([1000, 200, 1200])
    const zero = await createQuote(token, { subtotal: 500, taxRate: 0, taxIncluded: true })
    expect([zero.body.subtotal, zero.body.taxAmount, zero.body.total]).toEqual([500, 0, 500])
    const agencyRate = await createQuote(token, { subtotal: 1100, taxIncluded: true })
    expect([agencyRate.body.subtotal, agencyRate.body.taxAmount, agencyRate.body.total, agencyRate.body.taxRate]).toEqual([1000, 100, 1100, 10])
  })

  it('manual override unchanged; conflicts and bad rate/basis refused 400', async () => {
    const agency = await makeAgency('manual')
    const token = await tokenFor(agency.staff)
    const manual = await createQuote(token, { subtotal: 1000, taxAmount: 40 })
    expect(manual.status).toBe(201)
    expect(manual.body.taxRate ?? null).toBeNull()
    expect(manual.body.taxIncluded).toBe(false)
    for (const body of [
      { subtotal: 1200, taxAmount: 200, taxIncluded: true },
      { subtotal: 1000, taxRate: 101 },
      { subtotal: 1000, taxRate: -1 },
      { subtotal: 1000, taxRate: '20' },
      { subtotal: 1000, taxRate: 20, taxIncluded: 'yes' },
    ]) {
      const res = await createQuote(token, body as Record<string, unknown>)
      expect(res.status).toBe(400)
    }
  })

  it('update: partial no-tax preserves verbatim; reopen TTC unchanged is stable', async () => {
    const agency = await makeAgency('update')
    const token = await tokenFor(agency.staff)
    const created = await createQuote(token, { subtotal: 100, taxRate: 20, taxIncluded: true })
    expect(created.status).toBe(201)
    const partial = await appRequest(app).put(`/api/quotes/${created.body._id}`).set(env.X_ACCESS_TOKEN, token).send({})
    expect(partial.status).toBe(200)
    expect([partial.body.subtotal, partial.body.taxAmount, partial.body.total]).toEqual([83.33, 16.67, 100])
    const reopen = await appRequest(app).put(`/api/quotes/${created.body._id}`).set(env.X_ACCESS_TOKEN, token)
      .send({ subtotal: 100, taxRate: 20, taxIncluded: true })
    expect(reopen.status).toBe(200)
    expect([reopen.body.subtotal, reopen.body.taxAmount, reopen.body.total]).toEqual([83.33, 16.67, 100])
  })

  it('conversion carries incluse basis and verbatim totals to the invoice', async () => {
    const agency = await makeAgency('convert')
    const token = await tokenFor(agency.staff)
    const booking = track(Booking, await Booking.create({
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
    } as any))
    const created = await createQuote(token, { booking: booking._id.toString(), subtotal: 1200, taxRate: 20, taxIncluded: true, currency: 'MAD' })
    expect(created.status).toBe(201)
    for (const status of [bookcarsTypes.QuoteStatus.Sent, bookcarsTypes.QuoteStatus.Accepted]) {
      const moved = await appRequest(app).post(`/api/quotes/${created.body._id}/transition`).set(env.X_ACCESS_TOKEN, token).send({ status })
      expect(moved.status).toBe(200)
    }
    const converted = await appRequest(app).post(`/api/quotes/${created.body._id}/convert`).set(env.X_ACCESS_TOKEN, token).send({})
    expect(converted.status).toBe(201)
    const invoiceId = converted.body.invoice?._id || converted.body.quote?.convertedInvoice?._id || converted.body.quote?.convertedInvoice
    expect(invoiceId).toBeTruthy()
    cleanup.push(() => Invoice.deleteOne({ _id: invoiceId }))
    const invoice = await Invoice.findById(invoiceId).lean() as any
    expect([invoice.subtotal, invoice.taxAmount, invoice.total]).toEqual([1000, 200, 1200])
    expect(invoice.taxIncluded).toBe(true)
    expect(invoice.taxRate).toBe(20)
  })
})
