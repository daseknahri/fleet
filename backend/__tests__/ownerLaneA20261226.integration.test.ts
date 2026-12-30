import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { MongoMemoryServer } from 'mongodb-memory-server'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'

/**
 * Owner lane A (26 Dec 2026) — booking lifecycle + clients + cars +
 * cash + trash gap hunt on prod 26c3eb59. Disposable in-memory Mongo,
 * real HTTP, dummy env, mail/Stripe/PayPal/Redis mocked (e2eC pattern).
 * Covers what e2eC did not: double-book/adjacent, paid staff cancel
 * refund (D2), invalid transitions, extension into next booking,
 * clean complete deposit return, invoice link/unlink/delivery/void,
 * cash manual movement/duplicate/transfer/discrepancy close,
 * payment reverse/overpay, trash purge + purge-live refusal.
 */
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async () => ({})),
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn(async () => ({ id: 're_lane_a' })) },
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
const rand = () => Math.random().toString(36).slice(2, 10)
const suffix = `${Date.now().toString(36)}${rand()}`
const DAY = 86400000
const at = (days: number, hour = 10) => {
  const d = new Date(Date.now() + days * DAY)
  d.setHours(hour, 0, 0, 0)
  return d
}
// R33: car create generates WebP derivatives, so the fixture
// must be a decodable JPEG, not just magic bytes.
const jpeg = fsSync.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'img', 'bmw-x1.jpg'))
const S: Record<string, any> = {}
const auth = (token: string) => ({ [env.X_ACCESS_TOKEN]: token })
const key = (label: string) => `lanea-${label}-${suffix}-${rand()}`
const signin = (email: string, password: string) => appRequest(app)
  .post('/api/sign-in/admin').send({ email, password, stayConnected: true, mobile: true })
const tokenOf = (res: any): string => {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] || [])
  const cookie = cookies.find((c) => c.includes('x-access-token'))
  if (cookie) {
    return decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('=')).replace(/^s:/, '').split('.')[0]
  }
  return res.body?.accessToken || res.body?.token || ''
}
const expectNo500 = (res: any, label: string) => {
  if (res.status >= 500) {
    throw new Error(`${label}: got ${res.status}: ${String(res.text).slice(0, 300)}`)
  }
}
const carPayload = (plate: string) => ({
  name: 'LaneA Logan', licensePlate: plate, supplier: S.agencyId,
  minimumAge: 23, locations: [S.locationId], dailyPrice: 300, deposit: 1500,
  available: true, type: bookcarsTypes.CarType.Diesel,
  gearbox: bookcarsTypes.GearboxType.Manual, aircon: true, seats: 5, doors: 4,
  fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
  amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
  additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [],
  rating: 5, blockOnPay: true, odometerKm: 50000,
  insuranceType: bookcarsTypes.CarInsuranceType.TousRisques, franchiseAmount: 5000,
})
const bookingPayload = (carId: string, from: Date, to: Date, price = 600) => ({
  booking: {
    supplier: S.agencyId, car: carId, driver: S.clientId,
    pickupLocation: S.locationId, dropOffLocation: S.locationId,
    from: from.toISOString(), to: to.toISOString(),
    status: bookcarsTypes.BookingStatus.Pending,
    channel: bookcarsTypes.BookingChannel.WalkIn,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false,
    additionalDriver: false, price,
  },
})
const createBooking = async (carId: string, from: Date, to: Date, price = 600) => {
  const res = await appRequest(app).post('/api/create-booking').set(auth(S.ownerToken))
    .send(bookingPayload(carId, from, to, price))
  expectNo500(res, 'create-booking')
  return res
}
const confirm = (id: string) => appRequest(app).post(`/api/bookings/${id}/confirm-reservation`)
  .set(auth(S.ownerToken)).send({})
const pay = (bookingId: string, amount: number, purpose: string, label: string) => appRequest(app)
  .post('/api/rental-payments').set(auth(S.ownerToken)).send({
    booking: bookingId, date: new Date().toISOString(), amount,
    method: bookcarsTypes.RentalPaymentMethod.Cash, purpose,
    idempotencyKey: key(label),
  })

beforeAll(async () => {
  // launchTimeout: the 10s default instance-start budget fails
  // under full-Jest shard load before the hook timeout even
  // matters (e2eC/trash500 precedent).
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 120000 } })
  await mongoose.connect(mongo.getUri('lane_a_test'))
  app = (await import('../src/app')).default
  for (const dir of [env.CDN_USERS, env.CDN_TEMP_USERS, env.CDN_CARS, env.CDN_TEMP_CARS,
    env.CDN_LOCATIONS, env.CDN_TEMP_LOCATIONS, env.CDN_CONTRACTS, env.CDN_TEMP_CONTRACTS,
    env.CDN_LICENSES, env.CDN_TEMP_LICENSES, env.CDN_MAINTENANCE, env.CDN_TEMP_MAINTENANCE]) {
    await fs.mkdir(path.resolve(dir), { recursive: true })
  }
  await User.ensureIndexes()
  await Car.ensureIndexes()
  const admin = await User.create({
    fullName: 'LaneA Admin', email: `lanea-admin-${suffix}@test.bookcars.ma`,
    language: 'en', type: bookcarsTypes.UserType.Admin,
    active: true, verified: true, blacklisted: false,
    password: await authHelper.hashPassword('AdminPass123'),
  } as any)
  S.adminToken = tokenOf(await signin(admin.email!, 'AdminPass123'))
  if (S.adminToken.length <= 10) {
 throw new Error('admin sign-in failed') 
}

  const agencyEmail = `lanea-agency-${suffix}@test.bookcars.ma`
  const agencyRes = await appRequest(app).post('/api/create-user').set(auth(S.adminToken)).send({
    email: agencyEmail, password: 'OwnerPass123', fullName: 'LaneA Agency SARL',
    language: 'fr', type: bookcarsTypes.UserType.Supplier,
    phone: '+212661234567', whatsappNumber: '+212661234567', payLater: true,
  })
  if (agencyRes.status !== 200) {
 throw new Error(`agency create ${agencyRes.status}`) 
}
  S.agencyId = (await User.findOne({ email: agencyEmail }).lean() as any)._id.toString()
  S.ownerToken = tokenOf(await signin(agencyEmail, 'OwnerPass123'))
  if (S.ownerToken.length <= 10) {
 throw new Error('owner sign-in failed') 
}

  const country = await appRequest(app).post('/api/create-country').set(auth(S.ownerToken)).send({
    names: [{ language: 'en', name: `Morocco ${suffix}` }], supplier: S.agencyId,
  })
  if (country.status !== 200) {
 throw new Error(`country create ${country.status}`) 
}
  const location = await appRequest(app).post('/api/create-location').set(auth(S.ownerToken)).send({
    country: country.body._id,
    names: [{ language: 'en', name: `Tangier ${suffix}` }],
    latitude: 35.7595, longitude: -5.834, supplier: S.agencyId,
  })
  if (location.status !== 200) {
 throw new Error(`location create ${location.status}`) 
}
  S.locationId = location.body._id

  for (const [label, plate] of [['carId', 'A'], ['car2Id', 'B']] as const) {
    await fs.writeFile(path.join(path.resolve(env.CDN_TEMP_CARS), `lanea-${plate}.jpg`), jpeg)
    const car = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`LANEA-${suffix.slice(0, 6)}-${plate}`), image: `lanea-${plate}.jpg` })
    if (car.status !== 200) {
 throw new Error(`car create ${car.status}`) 
}
    S[label] = car.body._id
  }
  const clientEmail = `lanea-client-${suffix}@test.bookcars.ma`
  const client = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send({
    email: clientEmail, fullName: 'LaneA Client', language: 'fr', birthDate: '1990-05-17',
    phone: '+212612345679', type: bookcarsTypes.UserType.User, supplier: S.agencyId,
    clientType: bookcarsTypes.ClientType.Individual,
    clientStatus: bookcarsTypes.ClientStatus.Active,
    cinNumber: `LANEACIN${suffix.slice(0, 6).toUpperCase()}`,
    licenseNumber: `LIC${suffix.slice(0, 6).toUpperCase()}`,
    licenseExpiry: at(700).toISOString(),
  })
  if (client.status !== 200) {
 throw new Error(`client create ${client.status}`) 
}
  S.clientId = (await User.findOne({ email: clientEmail }).lean() as any)._id.toString()

  const cash = await appRequest(app).post('/api/cash/sessions').set(auth(S.ownerToken))
    .send({ account: 'cash', openingBalance: 1000, openingDifferenceReason: 'LaneA float' })
  if (cash.status !== 201) {
 throw new Error(`cash open ${cash.status}`) 
}
  S.cashSessionId = cash.body._id
  const bank = await appRequest(app).post('/api/cash/sessions').set(auth(S.ownerToken))
    .send({ account: 'bank', openingBalance: 0 })
  expectNo500(bank, 'open bank session')
  S.bankSessionId = bank.body?._id
  // 300s, not 120s: MongoMemoryServer start + app import + seed
  // exceeded 120s under full-Jest shard load (R9: 7/7 hook timeouts
  // in-shard, 7/7 pass isolated in 56s) - harness, not product.
}, 300000)

afterAll(async () => {
  await mongoose.disconnect()
  await mongo.stop()
}, 60000)

describe('LaneA 1 - double-book, adjacent, paid cancel refund', () => {
  it('overlap refused, adjacent allowed, paid cancel refunds rent+deposit and frees car', async () => {
    const a = await createBooking(S.carId, at(5), at(7))
    expect(a.status).toBe(200)
    S.bookingA = a.body._id
    expect((await confirm(S.bookingA)).status).toBe(200)

    const overlap = await createBooking(S.carId, at(6), at(8))
    expect([400, 409]).toContain(overlap.status)

    const adjacent = await createBooking(S.carId, at(7), at(9))
    expectNo500(adjacent, 'adjacent booking')
    // Adjacent (return 10:00 = next pickup 10:00) must not be a hard
    // double-book; if policy refuses, it must say so with 4xx.
    if (adjacent.status === 200) {
      const cancelAdj = await appRequest(app).post(`/api/bookings/${adjacent.body._id}/cancel`)
        .set(auth(S.ownerToken)).send({ reason: 'LaneA adjacent cleanup' })
      expectNo500(cancelAdj, 'cancel adjacent')
      expect(cancelAdj.status).toBe(200)
    }

    expect((await pay(S.bookingA, 600, bookcarsTypes.RentalPaymentPurpose.Rent, 'rentA')).status).toBe(201)
    expect((await pay(S.bookingA, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit, 'depA')).status).toBe(201)

    const plan = await appRequest(app).get(`/api/bookings/${S.bookingA}/refund-plan`).set(auth(S.ownerToken))
    expectNo500(plan, 'refund-plan')
    expect(plan.status).toBe(200)

    const noReason = await appRequest(app).post(`/api/bookings/${S.bookingA}/cancel`)
      .set(auth(S.ownerToken)).send({})
    expect(noReason.status).toBe(400)

    const cancelled = await appRequest(app).post(`/api/bookings/${S.bookingA}/cancel`)
      .set(auth(S.ownerToken)).send({ reason: 'Client cancelled by phone', refundDecision: 'full' })
    expectNo500(cancelled, 'staff cancel')
    expect(cancelled.status).toBe(200)
    // Pickup >24h away: D2 full refund of rent + deposit.
    expect(cancelled.body.refund.refundedRent).toBe(600)
    expect(cancelled.body.refund.refundedDeposit).toBe(1500)
    const saved = await Booking.findById(S.bookingA).lean() as any
    expect(saved.status).toBe(bookcarsTypes.BookingStatus.Cancelled)
    expect(saved.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Cancelled)

    const again = await appRequest(app).post(`/api/bookings/${S.bookingA}/cancel`)
      .set(auth(S.ownerToken)).send({ reason: 'Cancel twice', refundDecision: 'full' })
    expect([400, 409]).toContain(again.status)

    const rebook = await createBooking(S.carId, at(5), at(7))
    expect(rebook.status).toBe(200)
    S.bookingRebook = rebook.body._id
  })
})

describe('LaneA 2 - invalid transitions + overpay', () => {
  it('handover/return/complete out of order refused; overpay refused; confirm twice safe', async () => {
    const b = await createBooking(S.car2Id, at(5), at(7))
    expect(b.status).toBe(200)
    const id = b.body._id
    S.bookingB = id

    const earlyHandover = await appRequest(app).post(`/api/contract-operations/${id}/handover`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50000, fuelLevel: 90,
        condition: 'Too early', photoFiles: ['x.jpg'],
      })
    expectNo500(earlyHandover, 'early handover')
    expect([400, 409]).toContain(earlyHandover.status)

    const earlyReturn = await appRequest(app).post(`/api/contract-operations/${id}/return`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50100, fuelLevel: 80,
        photoFiles: ['x.jpg'],
      })
    expectNo500(earlyReturn, 'early return')
    expect([400, 409]).toContain(earlyReturn.status)

    const earlyComplete = await appRequest(app).post(`/api/contract-operations/${id}/complete`)
      .set(auth(S.ownerToken)).send({})
    expectNo500(earlyComplete, 'early complete')
    expect([400, 409]).toContain(earlyComplete.status)

    expect((await confirm(id)).status).toBe(200)
    const confirm2 = await confirm(id)
    expectNo500(confirm2, 'confirm twice')
    expect([200, 409]).toContain(confirm2.status)
    expect((await Booking.findById(id).lean() as any).lifecycle)
      .toBe(bookcarsTypes.ContractLifecycle.Confirmed)

    const overRent = await pay(id, 601, bookcarsTypes.RentalPaymentPurpose.Rent, 'overRent')
    expectNo500(overRent, 'overpay rent')
    expect([400, 409]).toContain(overRent.status)
    const overDep = await pay(id, 1501, bookcarsTypes.RentalPaymentPurpose.Deposit, 'overDep')
    expectNo500(overDep, 'overpay deposit')
    expect([400, 409]).toContain(overDep.status)

    const remaining = await appRequest(app)
      .get(`/api/rental-payments/bookings/${id}/purpose-remaining?purpose=rent`).set(auth(S.ownerToken))
    expectNo500(remaining, 'purpose-remaining')
    expect(remaining.status).toBe(200)
  })
})

describe('LaneA 3 - extension conflict', () => {
  it('amend into next booking refused; amend to invalid range refused', async () => {
    const c = await createBooking(S.carId, at(10), at(12))
    expect(c.status).toBe(200)
    await confirm(c.body._id)
    const d = await createBooking(S.carId, at(12), at(14))
    expectNo500(d, 'next booking')
    if (d.status === 200) {
      await confirm(d.body._id)
      const extend = await appRequest(app).post(`/api/bookings/${c.body._id}/amend`)
        .set(auth(S.ownerToken)).send({ reason: 'Keep one more day', to: at(13).toISOString() })
      expectNo500(extend, 'extend into next')
      expect([400, 409]).toContain(extend.status)
      expect(new Date((await Booking.findById(c.body._id).lean() as any).to).getTime())
        .toBe(at(12).getTime())
    }
    const invalid = await appRequest(app).post(`/api/bookings/${c.body._id}/amend`)
      .set(auth(S.ownerToken)).send({ reason: 'Backwards', to: at(9).toISOString() })
    expectNo500(invalid, 'amend backwards')
    expect([400, 409]).toContain(invalid.status)
    S.bookingC = c.body._id
  })
})

describe('LaneA 4 - clean complete, deposit return, invoice', () => {
  it('full clean journey returns whole deposit; invoice link/unlink/delivery', async () => {
    const e = await createBooking(S.car2Id, at(2), at(4))
    expect(e.status).toBe(200)
    const id = e.body._id
    S.bookingE = id
    await confirm(id)
    expect((await pay(id, 600, bookcarsTypes.RentalPaymentPurpose.Rent, 'rentE')).status).toBe(201)
    expect((await pay(id, 1500, bookcarsTypes.RentalPaymentPurpose.Deposit, 'depE')).status).toBe(201)

    await fs.writeFile(path.resolve(env.CDN_CONTRACTS, `inspection_${id}_handover.jpg`), jpeg)
    const handed = await appRequest(app).post(`/api/contract-operations/${id}/handover`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50000, fuelLevel: 90,
        condition: 'Clean', photoFiles: ['handover.jpg'],
      })
    expect(handed.status).toBe(201)

    await fs.writeFile(path.resolve(env.CDN_CONTRACTS, `inspection_${id}_return.jpg`), jpeg)
    const returned = await appRequest(app).post(`/api/contract-operations/${id}/return`)
      .set(auth(S.ownerToken)).send({
        occurredAt: new Date().toISOString(), odometer: 50200, fuelLevel: 90,
        photoFiles: ['return.jpg'],
        checklist: { washed: true, spareWheelAndTools: true, radio: true },
      })
    expect(returned.status).toBe(201)

    const charges = await appRequest(app).get(`/api/contract-operations/${id}/charges`)
      .set(auth(S.ownerToken))
    expectNo500(charges, 'list charges')
    const chargeRows = Array.isArray(charges.body) ? charges.body : charges.body.resultData || []
    for (const charge of chargeRows.filter((c: any) => c.status === bookcarsTypes.ApprovalDecision.Pending)) {
      const decided = await appRequest(app)
        .post(`/api/contract-operations/${id}/charges/${charge._id}/decide`)
        .set(auth(S.ownerToken))
        .send({ decision: bookcarsTypes.ApprovalDecision.Rejected, note: 'LaneA waived on clean return' })
      expectNo500(decided, 'decide charge')
      expect([200, 201]).toContain(decided.status)
    }
    const preview = await appRequest(app).get(`/api/contract-operations/${id}/settlement-preview`)
      .set(auth(S.ownerToken))
    expectNo500(preview, 'settlement preview')
    const snapshot = await appRequest(app).post(`/api/contract-operations/${id}/snapshots`)
      .set(auth(S.ownerToken)).send({})
    expect([200, 201]).toContain(snapshot.status)

    const keptTooMuch = await appRequest(app).post(`/api/contract-operations/${id}/complete`)
      .set(auth(S.ownerToken)).send({ depositSettlement: { keptAmount: 2000, returnedAmount: 0 } })
    expectNo500(keptTooMuch, 'keep more than held')
    expect([400, 409]).toContain(keptTooMuch.status)

    const completed = await appRequest(app).post(`/api/contract-operations/${id}/complete`)
      .set(auth(S.ownerToken)).send({ depositSettlement: { keptAmount: 0, returnedAmount: 1500 }, overpaidDisposition: { action: 'refund', reason: 'LaneA early return refund' } })
    expectNo500(completed, 'clean complete')
    if (completed.status !== 200) {
      throw new Error(`clean complete ${completed.status}: ${String(completed.text).slice(0, 400)}`)
    }
    expect((await Booking.findById(id).lean() as any).lifecycle)
      .toBe(bookcarsTypes.ContractLifecycle.Completed)

    const payments = await RentalPayment.find({ booking: id }).lean() as any[]
    const depositNet = payments
      .filter((p) => p.purpose === bookcarsTypes.RentalPaymentPurpose.Deposit)
      .reduce((sum, p) => sum + (p.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -p.amount : p.amount), 0)
    expect(depositNet).toBe(0)

    const complete2 = await appRequest(app).post(`/api/contract-operations/${id}/complete`)
      .set(auth(S.ownerToken)).send({ depositSettlement: { keptAmount: 0, returnedAmount: 1500 } })
    expectNo500(complete2, 'complete twice')
    expect([400, 409]).toContain(complete2.status)

    // Invoice: issue, link rent payment, duplicate link, delivery, unlink, relink.
    const list = await appRequest(app).get('/api/invoices').set(auth(S.ownerToken))
    expect(list.status).toBe(200)
    const draft = (list.body.rows as any[]).find((inv) => String(inv.booking?._id || inv.booking) === id)
    expect(draft).toBeTruthy()
    const issued = await appRequest(app).post(`/api/invoices/${draft._id}/issue`)
      .set(auth(S.ownerToken)).send({})
    expect(issued.status).toBe(200)
    const rentPayment = payments.find((p) => p.purpose === bookcarsTypes.RentalPaymentPurpose.Rent)
    // Rent payment is auto-linked on issue; linking again is a named 409.
    expect((issued.body.payments || []).map(String)).toContain(rentPayment._id.toString())
    const link2 = await appRequest(app).post(`/api/invoices/${draft._id}/payments`)
      .set(auth(S.ownerToken)).send({ payment: rentPayment._id.toString() })
    expect(link2.status).toBe(409)
    expect(String(link2.text)).toContain('already linked')
    const delivery = await appRequest(app).post(`/api/invoices/${draft._id}/deliveries`)
      .set(auth(S.ownerToken)).send({ channel: bookcarsTypes.InvoiceDeliveryChannel.Whatsapp })
    expectNo500(delivery, 'invoice delivery')
    expect([200, 201]).toContain(delivery.status)
    const unlink = await appRequest(app).post(`/api/invoices/${draft._id}/payments/unlink`)
      .set(auth(S.ownerToken)).send({ payment: rentPayment._id.toString(), reason: 'LaneA unlink test' })
    expectNo500(unlink, 'invoice unlink')
    expect([200, 201]).toContain(unlink.status)
    const relink = await appRequest(app).post(`/api/invoices/${draft._id}/payments`)
      .set(auth(S.ownerToken)).send({ payment: rentPayment._id.toString() })
    expectNo500(relink, 'invoice relink')
    expect([200, 201]).toContain(relink.status)
    S.invoiceE = draft._id

    // Void-draft on a fresh booking's draft invoice.
    const f = await createBooking(S.car2Id, at(20), at(22))
    expect(f.status).toBe(200)
    const list2 = await appRequest(app).get('/api/invoices').set(auth(S.ownerToken))
    const draftF = (list2.body.rows as any[]).find((inv) => String(inv.booking?._id || inv.booking) === f.body._id)
    if (draftF) {
      const voided = await appRequest(app).post(`/api/invoices/${draftF._id}/void-draft`)
        .set(auth(S.ownerToken)).send({ reason: 'LaneA void draft test' })
      expectNo500(voided, 'void draft')
      expect(voided.status).toBe(200)
      const issueVoided = await appRequest(app).post(`/api/invoices/${draftF._id}/issue`)
        .set(auth(S.ownerToken)).send({})
      expectNo500(issueVoided, 'issue voided draft')
      expect([400, 409]).toContain(issueVoided.status)
    }
    S.bookingF = f.body._id
  })
})

describe('LaneA 5 - payment reverse', () => {
  it('reverse posted rent once; second reverse refused', async () => {
    const id = S.bookingF
    await confirm(id)
    const paid = await pay(id, 300, bookcarsTypes.RentalPaymentPurpose.Rent, 'rentF')
    expect(paid.status).toBe(201)
    const paymentId = paid.body._id || (await RentalPayment.findOne({ booking: id }).lean() as any)._id.toString()
    const reversed = await appRequest(app).post(`/api/rental-payments/${paymentId}/reverse`)
      .set(auth(S.ownerToken)).send({ idempotencyKey: key('reverseF'), note: 'LaneA reverse test' })
    expectNo500(reversed, 'reverse payment')
    expect([200, 201]).toContain(reversed.status)
    const reversed2 = await appRequest(app).post(`/api/rental-payments/${paymentId}/reverse`)
      .set(auth(S.ownerToken)).send({ idempotencyKey: key('reverseF2'), note: 'Reverse twice' })
    expectNo500(reversed2, 'reverse twice')
    expect([400, 409]).toContain(reversed2.status)
  })
})

describe('LaneA 6 - cash movement, transfer, discrepancy close', () => {
  it('manual out needs reason, duplicate suspected, transfer to bank, close variance gated', async () => {
    const noReason = await appRequest(app)
      .post(`/api/cash/sessions/${S.cashSessionId}/movements`).set(auth(S.ownerToken))
      .send({ date: new Date().toISOString(), amount: 50, direction: 'out', idempotencyKey: key('mov0') })
    expect(noReason.status).toBe(400)

    const movement = () => appRequest(app)
      .post(`/api/cash/sessions/${S.cashSessionId}/movements`).set(auth(S.ownerToken))
      .send({
        date: new Date().toISOString(), amount: 50, direction: 'out',
        note: 'LaneA fuel advance', idempotencyKey: key('mov1'),
      })
    const first = await movement()
    expectNo500(first, 'manual movement')
    expect(first.status).toBe(201)
    const dup = await movement()
    expectNo500(dup, 'duplicate movement')
    expect(dup.status).toBe(409)
    expect(String(dup.text)).toContain('NATURAL_DUPLICATE_SUSPECTED')

    if (S.bankSessionId) {
      const transfer = await appRequest(app).post('/api/cash/transfers').set(auth(S.ownerToken))
        .send({
          fromSession: S.cashSessionId, toSession: S.bankSessionId, amount: 200,
          date: new Date().toISOString(), idempotencyKey: key('transfer1'),
          reference: 'LaneA deposit to bank',
        })
      expectNo500(transfer, 'cash transfer')
      expect([200, 201]).toContain(transfer.status)
      const transferReplay = await appRequest(app).post('/api/cash/transfers').set(auth(S.ownerToken))
        .send({
          fromSession: S.cashSessionId, toSession: S.bankSessionId, amount: 200,
          date: new Date().toISOString(), idempotencyKey: key('transfer1'),
          reference: 'LaneA deposit to bank',
        })
      expectNo500(transferReplay, 'transfer replay diff key label same value')
    }

    const journal = await appRequest(app).get(`/api/cash/journal?sessionId=${S.cashSessionId}`)
      .set(auth(S.ownerToken))
    expect(journal.status).toBe(200)
    const expected = journal.body.totals.expectedBalance
    expect(typeof expected).toBe('number')

    const closeShort = await appRequest(app).post(`/api/cash/sessions/${S.cashSessionId}/close`)
      .set(auth(S.ownerToken)).send({ countedClosingBalance: expected - 10 })
    expectNo500(closeShort, 'close with discrepancy no approval')
    expect([400, 409]).toContain(closeShort.status)

    const closed = await appRequest(app).post(`/api/cash/sessions/${S.cashSessionId}/close`)
      .set(auth(S.ownerToken)).send({
        countedClosingBalance: expected - 10, discrepancyApproved: true,
        discrepancyReason: 'LaneA counted short, owner approved',
      })
    expectNo500(closed, 'close with approved discrepancy')
    expect(closed.status).toBe(200)

    const movementClosed = await appRequest(app)
      .post(`/api/cash/sessions/${S.cashSessionId}/movements`).set(auth(S.ownerToken))
      .send({
        date: new Date().toISOString(), amount: 10, direction: 'in',
        note: 'After close', idempotencyKey: key('movClosed'),
      })
    expectNo500(movementClosed, 'movement on closed session')
    expect([400, 404, 409]).toContain(movementClosed.status)

    const previous = await appRequest(app).get('/api/cash/sessions/previous-close?account=cash')
      .set(auth(S.ownerToken))
    expectNo500(previous, 'previous-close')
    expect(previous.status).toBe(200)

    const current = await appRequest(app).get('/api/cash/sessions/current?account=cash')
      .set(auth(S.ownerToken))
    expectNo500(current, 'current session after close')
  })
})

describe('LaneA 7 - trash purge + reads', () => {
  it('purge live refused; trash then purge booking/car/client; reads sane', async () => {
    // Reads
    const reserved = await appRequest(app).get(`/api/car/${S.carId}/reserved-periods`)
      .set(auth(S.ownerToken))
    expectNo500(reserved, 'reserved periods')
    expect(reserved.status).toBe(200)
    const balance = await appRequest(app).get(`/api/users/${S.clientId}/balance`)
      .set(auth(S.ownerToken))
    expectNo500(balance, 'client balance')
    expect(balance.status).toBe(200)
    const calendar = await appRequest(app).get('/api/calendar-bookings').set(auth(S.ownerToken))
    expectNo500(calendar, 'calendar bookings')

    // Disposable trio
    await fs.writeFile(path.join(path.resolve(env.CDN_TEMP_CARS), 'lanea-trash.jpg'), jpeg)
    const car = await appRequest(app).post('/api/create-car').set(auth(S.ownerToken))
      .send({ ...carPayload(`LANEA-${suffix.slice(0, 6)}-T`), image: 'lanea-trash.jpg' })
    expect(car.status).toBe(200)
    const trashCarId = car.body._id

    const purgeLiveCar = await appRequest(app).delete(`/api/delete-car/${trashCarId}`)
      .set(auth(S.ownerToken)).send({ reason: 'LaneA purge test' })
    expectNo500(purgeLiveCar, 'purge live car')
    expect([400, 409]).toContain(purgeLiveCar.status)
    expect(await Car.findById(trashCarId).lean()).toBeTruthy()

    expect((await appRequest(app).post(`/api/trash-car/${trashCarId}`)
      .set(auth(S.ownerToken)).send({ reason: 'LaneA trash' })).status).toBe(200)
    const purgedCar = await appRequest(app).delete(`/api/delete-car/${trashCarId}`)
      .set(auth(S.ownerToken)).send({ reason: 'LaneA purge test' })
    expectNo500(purgedCar, 'purge trashed car')
    expect(purgedCar.status).toBe(200)
    expect(await Car.findById(trashCarId).lean()).toBeFalsy()
    const restorePurged = await appRequest(app).post(`/api/restore-car/${trashCarId}`)
      .set(auth(S.ownerToken)).send({})
    expectNo500(restorePurged, 'restore purged car')
    // Siblings (users/bookings) refuse missing with 400 *_NOT_FOUND;
    // a purged car must not report restore success (204).
    expect(restorePurged.status).toBe(400)
    expect(String(restorePurged.text)).toContain('RESTORE_NOT_FOUND')
    const trashPurged = await appRequest(app).post(`/api/trash-car/${trashCarId}`)
      .set(auth(S.ownerToken)).send({ reason: 'LaneA trash purged' })
    expect(trashPurged.status).toBe(400)
    expect(String(trashPurged.text)).toContain('TRASH_NOT_FOUND')
    const purgePurged = await appRequest(app).delete(`/api/delete-car/${trashCarId}`)
      .set(auth(S.ownerToken)).send({ reason: 'LaneA purge purged' })
    expect(purgePurged.status).toBe(400)
    expect(String(purgePurged.text)).toContain('PURGE_NOT_FOUND')

    const clientEmail = `lanea-trash-client-${suffix}@test.bookcars.ma`
    const client = await appRequest(app).post('/api/create-user').set(auth(S.ownerToken)).send({
      email: clientEmail, fullName: 'LaneA Trash Client', language: 'fr',
      phone: '+212612345670', type: bookcarsTypes.UserType.User, supplier: S.agencyId,
    })
    expect(client.status).toBe(200)
    const trashClientId = (await User.findOne({ email: clientEmail }).lean() as any)._id.toString()
    const purgeLiveClient = await appRequest(app).post('/api/delete-users')
      .set(auth(S.ownerToken)).send({ ids: [trashClientId], reason: 'LaneA purge test' })
    expectNo500(purgeLiveClient, 'purge live client')
    expect([400, 409]).toContain(purgeLiveClient.status)
    expect((await appRequest(app).post('/api/trash-users').set(auth(S.ownerToken))
      .send({ ids: [trashClientId], reason: 'LaneA trash' })).status).toBe(200)
    const purgedClient = await appRequest(app).post('/api/delete-users')
      .set(auth(S.ownerToken)).send({ ids: [trashClientId], reason: 'LaneA purge test' })
    expectNo500(purgedClient, 'purge trashed client')
    expect(purgedClient.status).toBe(200)
    expect(await User.findById(trashClientId).lean()).toBeFalsy()

    const bk = await createBooking(S.car2Id, at(30), at(32))
    expect(bk.status).toBe(200)
    const purgeLiveBooking = await appRequest(app).post('/api/delete-bookings')
      .set(auth(S.ownerToken)).send({ ids: [bk.body._id], reason: 'LaneA purge test' })
    expectNo500(purgeLiveBooking, 'purge live booking')
    expect([400, 409]).toContain(purgeLiveBooking.status)
    expect((await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken))
      .send({ ids: [bk.body._id], reason: 'LaneA trash' })).status).toBe(200)
    const purgedBooking = await appRequest(app).post('/api/delete-bookings')
      .set(auth(S.ownerToken)).send({ ids: [bk.body._id], reason: 'LaneA purge test' })
    expectNo500(purgedBooking, 'purge trashed booking')
    if (purgedBooking.status !== 200) {
      throw new Error(`purge trashed booking ${purgedBooking.status}: ${String(purgedBooking.text).slice(0, 300)}`)
    }
    expect(await Booking.findById(bk.body._id).lean()).toBeFalsy()
    // Issued invoice still blocks purge (fiscal history).
    const trashE = await appRequest(app).post('/api/trash-bookings').set(auth(S.ownerToken))
      .send({ ids: [S.bookingE], reason: 'LaneA trash completed' })
    if (trashE.status === 200) {
      const purgeE = await appRequest(app).post('/api/delete-bookings')
        .set(auth(S.ownerToken)).send({ ids: [S.bookingE], reason: 'LaneA purge completed' })
      expect(purgeE.status).toBe(409)
      expect(String(purgeE.text)).toContain('PURGE_BLOCKED')
      expect((await appRequest(app).post('/api/restore-bookings').set(auth(S.ownerToken))
        .send({ ids: [S.bookingE] })).status).toBe(200)
    }
  })
})
