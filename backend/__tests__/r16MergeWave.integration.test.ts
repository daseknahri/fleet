import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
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
import AgencyMembership from '../src/models/AgencyMembership'
import BankDetails from '../src/models/BankDetails'
import { postRentalPayment } from '../src/utils/ledger'
import { getContractReceivable } from '../src/utils/contractReceivable'
import { normalizeWhatsAppNumber } from '../src/utils/whatsappNumber'

// Round-16 merge wave: WhatsApp flow merged into Wave D, with the
// round-16 P1/P2 fixes. Mocked providers, real Mongo-backed app
// (same harness as whatsappPayment / wave2 / r15Money).

const stripeIntentRetrieve: any = jest.fn()
const stripeRefundCreate: any = jest.fn(async () => ({ id: 're_r16_test' }))
const stripeChargeRetrieve: any = jest.fn(async () => ({ id: 'ch_r16', amount_refunded: 0, refunded: false }))
const mailSendMock: any = jest.fn(async () => ({}))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: stripeIntentRetrieve },
    refunds: { create: stripeRefundCreate },
    charges: { retrieve: stripeChargeRetrieve },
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
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const cleanup: Array<() => Promise<unknown>> = []
const track = <T extends { _id: mongoose.Types.ObjectId }>(model: any, doc: T): T => {
  cleanup.push(() => model.deleteOne({ _id: doc._id }))
  return doc
}

let supplier: any
let supplierToken: string
let driver: any
let driverToken: string
let counterToken: string
let location: any
let car: any
let bookingSeq = 0

const makeBooking = async (label: string, opts: {
  rentalTotal?: number, depositAmount?: number, status?: bookcarsTypes.BookingStatus,
  lifecycle?: bookcarsTypes.ContractLifecycle, payBalancePaymentIntentId?: string,
  overpaidDisposition?: Record<string, unknown>,
} = {}) => {
  const rentalTotal = opts.rentalTotal ?? 900
  bookingSeq += 1
  const dayOffset = 10 + bookingSeq * 10
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(Date.now() + dayOffset * 86400000),
    to: new Date(Date.now() + (dayOffset + 3) * 86400000),
    status: opts.status ?? bookcarsTypes.BookingStatus.Pending,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Draft,
    expireAt: new Date(Date.now() + 2 * 86400000),
    price: rentalTotal,
    reference: `R16-${label}-${rand()}`,
    sessionId: `r16-session-${label}-${rand()}`,
    ...(opts.payBalancePaymentIntentId ? { payBalancePaymentIntentId: opts.payBalancePaymentIntentId } : {}),
    ...(opts.overpaidDisposition ? { overpaidDisposition: opts.overpaidDisposition } : {}),
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      rentalTotal, depositAmount: opts.depositAmount ?? 1500,
      amountDueNow: 0, amountDueNowInPaymentCurrency: 0, quotedAt: new Date(),
    },
  } as any)
  cleanup.push(async () => {
    await RentalPayment.deleteMany({ booking: booking._id })
    await ContractCharge.deleteMany({ booking: booking._id })
    await Booking.deleteOne({ _id: booking._id })
  })
  return booking
}

const postManual = async (booking: any, purpose: bookcarsTypes.RentalPaymentPurpose, amount: number, method = bookcarsTypes.RentalPaymentMethod.Cash) =>
  postRentalPayment({
    bookingId: booking._id.toString(), date: new Date(), amount, currency: 'MAD',
    method, purpose, source: bookcarsTypes.RentalPaymentSource.Manual, actorId: supplier._id,
  })

const approveCharge = async (booking: any, amount: number, label: string) =>
  ContractCharge.create({
    supplier: supplier._id, booking: booking._id,
    type: bookcarsTypes.ContractChargeType.ExtraKm,
    reason: `R16 charge ${label}`, amount, currency: 'MAD',
    status: bookcarsTypes.ApprovalDecision.Approved,
    requestedBy: supplier._id, decidedBy: supplier._id, decidedAt: new Date(),
  } as any)

const declare = (booking: any, body: Record<string, unknown> = {}) =>
  appRequest(app).post(`/api/bookings/${booking._id}/whatsapp-payment`).send({ sessionId: booking.sessionId, ...body })

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  await RentalPayment.createIndexes()

  supplier = track(User, await User.create({
    email: `r16-supplier-${rand()}@test.bookcars.ma`, fullName: 'R16 Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
    blacklisted: false, payLater: true, whatsappNumber: '+212612345678',
  } as any))
  supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  driver = track(User, await User.create({
    email: `r16-driver-${rand()}@test.bookcars.ma`, fullName: 'R16 Driver', phone: '+212600000001',
    language: 'en', type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false,
  } as any))
  driverToken = await authHelper.encryptJWT({ id: driver._id.toString() })
  const counter = track(User, await User.create({
    email: `r16-counter-${rand()}@test.bookcars.ma`, fullName: 'R16 Counter',
    language: 'en', type: bookcarsTypes.UserType.Staff, active: true, verified: true, blacklisted: false,
  } as any))
  counterToken = await authHelper.encryptJWT({ id: counter._id.toString() })
  track(AgencyMembership, await AgencyMembership.create({
    supplier: supplier._id, user: counter._id,
    role: bookcarsTypes.AgencyRole.CounterAgent, status: bookcarsTypes.AgencyMembershipStatus.Active,
  } as any))
  track(BankDetails, await BankDetails.create({
    supplier: supplier._id, accountHolder: 'R16 Supplier SARL', bankName: 'Test Bank',
    iban: 'MA64011519000001205000534921', swiftBic: 'BCMAMAMC',
  } as any))
  const valueEn = track(LocationValue, await LocationValue.create({ language: 'en', value: `R16 Casablanca ${rand()}` }))
  location = track(Location, await Location.create({ country: oid(), values: [valueEn._id] }))
  car = track(Car, await Car.create({
    name: 'R16 car', supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any))
})

afterAll(async () => {
  for (const fn of cleanup.reverse()) {
    try {
      await fn()
    } catch {
      /* already gone */
    }
  }
  await databaseHelper.close()
})

describe('R16 P1-1 — multi-charge deposit settlement completes', () => {
  it('settles two approved charges from the kept deposit at completion', async () => {
    const booking = await makeBooking('multi-charge', {
      rentalTotal: 1000, depositAmount: 500, status: bookcarsTypes.BookingStatus.Paid,
    })
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Rent, 1000)
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 500)
    // Rental period already elapsed, so completion is not an early
    // return with an overpaid-rent disposition gate.
    await Booking.updateOne({ _id: booking._id }, {
      $set: { from: new Date(Date.now() - 4 * 86400000), to: new Date(Date.now() - 86400000) },
    })
    const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])
    for (const name of ['handover.jpg', 'return.jpg']) {
      const filename = `inspection_${booking._id}_${name}`
      fs.writeFileSync(path.resolve(env.CDN_CONTRACTS, filename), photoBytes)
      cleanup.push(async () => {
        try {
          fs.unlinkSync(path.resolve(env.CDN_CONTRACTS, filename))
        } catch {
          /* gone */
        }
      })
    }
    const base = `/api/contract-operations/${booking._id}`
    const handed = await appRequest(app).post(`${base}/handover`).set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ occurredAt: new Date(Date.now() - 4 * 86400000).toISOString(), odometer: 100, fuelLevel: 80, photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    const returned = await appRequest(app).post(`${base}/return`).set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ occurredAt: new Date(Date.now() - 86400000).toISOString(), odometer: 130, fuelLevel: 70, photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    const charge1 = await approveCharge(booking, 250, 'km')
    const charge2 = await approveCharge(booking, 250, 'fuel')
    const snapshot = await appRequest(app).post(`${base}/snapshots`).set(env.X_ACCESS_TOKEN, supplierToken)
    expect(snapshot.status).toBe(201)

    const res = await appRequest(app).post(`${base}/complete`).set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ depositSettlement: { heldAmount: 500, keptAmount: 500, returnedAmount: 0, method: 'cash' } })
    expect({ status: res.status, text: res.text }).toMatchObject({ status: 200 })
    expect(res.body.booking.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Completed)
    const credits = await RentalPayment.find({
      booking: booking._id, purpose: bookcarsTypes.RentalPaymentPurpose.Charge,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }).lean()
    expect(credits).toHaveLength(2)
    expect(credits.reduce((sum, c) => sum + c.amount, 0)).toBe(500)
    for (const charge of [charge1, charge2]) {
      const fresh = await ContractCharge.findById(charge._id).lean()
      expect(fresh?.settledAt).toBeTruthy()
    }
    // No new allowance against the settled charges.
    await expect(postManual(booking, bookcarsTypes.RentalPaymentPurpose.Charge, 1))
      .rejects.toThrow(/approved charge total/)
  })
})

describe('R16 P1-2 — pay-balance partial-post compensation', () => {
  it('refunds in full and deletes the posted rent leg when the charge leg fails', async () => {
    const booking = await makeBooking('pb-comp', {
      rentalTotal: 1000, depositAmount: 500, status: bookcarsTypes.BookingStatus.Deposit,
      payBalancePaymentIntentId: 'pi_r16_pb',
    })
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Rent, 800)
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 500)
    await approveCharge(booking, 250, 'pb')
    // A mutated row squatting on the charge leg's idempotency key makes
    // the second leg fail after the rent leg has posted.
    await RentalPayment.create({
      supplier: supplier._id, booking: booking._id, date: new Date(), amount: 1,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Other,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
      idempotencyKey: 'stripe-pay-balance-pi_r16_pb-charge',
    } as any)
    stripeIntentRetrieve.mockResolvedValue({
      id: 'pi_r16_pb', status: 'succeeded', amount: 45000, amount_received: 45000,
      currency: 'mad', latest_charge: 'ch_pi_r16_pb',
      metadata: { bookingId: booking._id.toString(), kind: 'pay-balance' },
    })
    stripeRefundCreate.mockClear()
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id}/confirm-pay-balance`)
      .set(env.X_ACCESS_TOKEN, driverToken)
      .send({ paymentIntentId: 'pi_r16_pb' })
    expect(res.status).toBe(409)
    expect(stripeRefundCreate).toHaveBeenCalled()
    const legs = await RentalPayment.find({
      booking: booking._id, status: bookcarsTypes.RentalPaymentStatus.Posted,
      providerReference: 'pi_r16_pb',
    }).lean()
    expect(legs).toHaveLength(0)
  })
})

describe('R16 P1-3 / P2-1 / P2-2 — WhatsApp declare', () => {
  it('accepts the guest token from reference + email lookup', async () => {
    const booking = await makeBooking('guest')
    const rawToken = `r16-guest-${rand()}`
    await Booking.updateOne({ _id: booking._id }, {
      $set: {
        guestAccessTokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'),
        guestAccessExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    })
    const res = await appRequest(app)
      .post(`/api/bookings/${booking._id}/whatsapp-payment`)
      .send({ sessionId: rawToken })
    expect(res.status).toBe(201)
    expect(res.body.amount).toBe(900)
  })

  it('caps amountDue at the rent remaining and surfaces charges as counter-only', async () => {
    const booking = await makeBooking('cap')
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Rent, 400)
    await approveCharge(booking, 250, 'cap')
    const detail = await appRequest(app).get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail.status).toBe(200)
    expect(detail.body.whatsappPayment.amountDue).toBe(500)
    expect(detail.body.whatsappPayment.chargeAmountDue).toBe(250)
    expect(detail.body.whatsappPayment.bankDetails.iban).toBeTruthy()
    const over = await declare(booking, { amount: 750 })
    expect(over.status).toBe(409)
    const ok = await declare(booking)
    expect(ok.status).toBe(201)
    expect(ok.body.amount).toBe(500)
  })

  it('charge-only balance: no bank details, declare refused as counter-only', async () => {
    const booking = await makeBooking('charge-only')
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    await approveCharge(booking, 250, 'only')
    const detail = await appRequest(app).get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail.body.whatsappPayment.amountDue).toBe(0)
    expect(detail.body.whatsappPayment.chargeAmountDue).toBe(250)
    expect(detail.body.whatsappPayment.bankDetails).toBeNull()
    expect(detail.body.whatsappPayment.rib).toBeUndefined()
    const res = await declare(booking)
    expect(res.status).toBe(409)
    expect(String(res.text)).toMatch(/counter/)
  })

  it('concurrent declares create exactly one pending claim', async () => {
    const booking = await makeBooking('dup')
    const [a, b] = await Promise.all([declare(booking), declare(booking)])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(a.body._id).toBe(b.body._id)
    const pending = await RentalPayment.countDocuments({
      booking: booking._id, source: bookcarsTypes.RentalPaymentSource.WhatsApp,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
    })
    expect(pending).toBe(1)
  })
})

describe('R16 P2-3 / P2-5 / P2-6 — claim lifecycle', () => {
  it('cancel flags the pending claim refund-owed; queue surfaces it; reject clears it', async () => {
    const booking = await makeBooking('orphan')
    const declared = await declare(booking)
    expect(declared.status).toBe(201)
    const cancelled = await appRequest(app).post(`/api/bookings/${booking._id}/cancel`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ reason: 'Customer asked to cancel', refundDecision: 'none' })
    expect(cancelled.status).toBe(200)
    const claim = await RentalPayment.findById(declared.body._id).lean()
    expect(claim?.status).toBe(bookcarsTypes.RentalPaymentStatus.RefundOwed)
    expect(claim?.refundOwedReason).toMatch(/cancelled/i)
    const queue = await appRequest(app).get('/api/rental-payments/whatsapp-queue').set(env.X_ACCESS_TOKEN, supplierToken)
    const row = queue.body.rows.find((r: any) => r.payment._id === declared.body._id)
    expect(row).toBeDefined()
    expect(row.needsReview).toBe(true)
    const cleared = await appRequest(app).post(`/api/rental-payments/${declared.body._id}/reject-whatsapp`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ reason: 'Transfer refunded to the customer' })
    expect(cleared.status).toBe(200)
    expect(cleared.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Rejected)
  })

  it('generic edit/delete refuse WhatsApp claims; counter agents cannot edit debits', async () => {
    const booking = await makeBooking('guard-edit')
    const declared = await declare(booking)
    expect(declared.status).toBe(201)
    const edited = await appRequest(app).patch(`/api/rental-payments/${declared.body._id}`)
      .set(env.X_ACCESS_TOKEN, supplierToken).send({ amount: 1 })
    expect(edited.status).toBe(409)
    const deleted = await appRequest(app).delete(`/api/rental-payments/${declared.body._id}`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(deleted.status).toBe(409)
    const debit = await RentalPayment.create({
      supplier: supplier._id, booking: booking._id, date: new Date(), amount: 100,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Other,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
    } as any)
    const counterEdit = await appRequest(app).patch(`/api/rental-payments/${debit._id}`)
      .set(env.X_ACCESS_TOKEN, counterToken).send({ amount: 50 })
    expect(counterEdit.status).toBe(403)
  })

  it('confirm corrects the received amount and settles/links on confirmation date', async () => {
    const booking = await makeBooking('confirm-correct')
    const declared = await declare(booking)
    expect(declared.status).toBe(201)
    // Declared three days ago; the bank session opened today.
    await RentalPayment.updateOne({ _id: declared.body._id }, { $set: { date: new Date(Date.now() - 3 * 86400000) } })
    const session = track(CashSession, await CashSession.create({
      supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank, currency: 'MAD',
      openedAt: new Date(), openedBy: supplier._id, openingBalance: 0,
      status: bookcarsTypes.CashSessionStatus.Open,
    } as any))
    cleanup.push(() => CashMovement.deleteMany({ session: session._id }))
    const confirmed = await appRequest(app).post(`/api/rental-payments/${declared.body._id}/confirm`)
      .set(env.X_ACCESS_TOKEN, supplierToken).send({ amount: 880 })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.amount).toBe(880)
    expect(String(confirmed.body.note)).toMatch(/Declared 900/)
    expect(new Date(confirmed.body.settledAt).getTime()).toBeGreaterThan(Date.now() - 60000)
    expect(String(confirmed.body.bankSession)).toBe(session._id.toString())
    const movement = await CashMovement.findOne({ rentalPayment: declared.body._id }).lean()
    expect(movement?.amount).toBe(880)
    expect(new Date(movement!.date).getTime()).toBeGreaterThan(Date.now() - 60000)
  })
})

describe('R16 P2-4 — overpaid shortfall counts only disposition debits', () => {
  it('posts the full disposition when an earlier rent debit already reduced the receivable', async () => {
    const booking = await makeBooking('overpaid', {
      rentalTotal: 1000, status: bookcarsTypes.BookingStatus.Paid,
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      overpaidDisposition: {
        action: 'refund', reason: 'Early return overpayment', amount: 200,
        recordedAt: new Date(Date.now() + 1000), refundStatus: 'pending',
      },
    })
    const leg = (amount: number, direction: bookcarsTypes.RentalPaymentDirection) => RentalPayment.create({
      supplier: supplier._id, booking: booking._id, date: new Date(), amount,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any)
    await leg(1500, bookcarsTypes.RentalPaymentDirection.Credit)
    await leg(300, bookcarsTypes.RentalPaymentDirection.Debit)
    const done = await appRequest(app).post(`/api/bookings/${booking._id}/mark-manual-refund-done`)
      .set(env.X_ACCESS_TOKEN, supplierToken).send({ refundedAmount: 200 })
    expect(done.status).toBe(200)
    const receivable = await getContractReceivable(booking as any)
    expect(receivable.overpaidAmount).toBe(0)
  })
})

describe('R16 P2-7 — WhatsApp number normalisation', () => {
  it('normalises local/international forms and refuses unusable numbers', () => {
    expect(normalizeWhatsAppNumber('0612345678')).toEqual({ ok: true, value: '+212612345678' })
    expect(normalizeWhatsAppNumber('+212 6 12 34 56 78')).toEqual({ ok: true, value: '+212612345678' })
    expect(normalizeWhatsAppNumber('00212612345678')).toEqual({ ok: true, value: '+212612345678' })
    expect(normalizeWhatsAppNumber('')).toEqual({ ok: true, value: '' })
    expect(normalizeWhatsAppNumber('12345').ok).toBe(false)
    expect(normalizeWhatsAppNumber('06abc').ok).toBe(false)
  })

  it('supplier update stores the canonical number and refuses a bad one', async () => {
    const body = {
      _id: supplier._id.toString(), fullName: supplier.fullName, phone: '', location: '',
      bio: '', payLater: true, licenseRequired: false, minimumRentalDays: 1,
    }
    const bad = await appRequest(app).put('/api/update-supplier').set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ...body, whatsappNumber: '123' })
    expect(bad.status).toBe(400)
    const ok = await appRequest(app).put('/api/update-supplier').set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ ...body, whatsappNumber: '0612345678' })
    expect(ok.status).toBe(200)
    expect(ok.body.whatsappNumber).toBe('+212612345678')
  })
})

describe('R16 P2-8 — signature kind binding', () => {
  it('binds signature uploads to their inspection type and refuses reuse/misuse', async () => {
    const booking = await makeBooking('sig-bind', { rentalTotal: 900, depositAmount: 1500, status: bookcarsTypes.BookingStatus.Paid })
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Rent, 900)
    await postManual(booking, bookcarsTypes.RentalPaymentPurpose.Deposit, 1500)
    const base = `/api/contract-operations/${booking._id}`
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
    const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])

    const noType = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, supplierToken)
      .field('kind', 'signature')
      .attach('file', pngBytes, { filename: 'sig.png', contentType: 'image/png' })
    expect(noType.status).toBe(400)

    const sigUpload = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, supplierToken)
      .field('kind', 'signature').field('inspectionType', 'handover')
      .attach('file', pngBytes, { filename: 'sig.png', contentType: 'image/png' })
    expect(sigUpload.status).toBe(201)
    expect(sigUpload.body.filename).toMatch(/^signature-handover-/)
    const photoUpload = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, supplierToken)
      .field('kind', 'photo')
      .attach('file', photoBytes, { filename: 'car.jpg', contentType: 'image/jpeg' })
    expect(photoUpload.status).toBe(201)
    expect(photoUpload.body.filename).toMatch(/^photo-/)
    for (const name of [sigUpload.body.filename, photoUpload.body.filename]) {
      cleanup.push(async () => {
        try {
          fs.unlinkSync(path.resolve(env.CDN_CONTRACTS, `inspection_${booking._id}_${name}`))
        } catch {
          /* gone */
        }
      })
    }

    // Signature file referenced as a photo: refused.
    const misuse = await appRequest(app).post(`${base}/handover`).set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80, photoFiles: [sigUpload.body.filename] })
    expect(misuse.status).toBe(400)

    const handed = await appRequest(app).post(`${base}/handover`).set(env.X_ACCESS_TOKEN, supplierToken)
      .send({
        occurredAt: new Date().toISOString(), odometer: 100, fuelLevel: 80,
        photoFiles: [photoUpload.body.filename], signatureFile: sigUpload.body.filename,
      })
    expect(handed.status).toBe(201)

    // The handover signature cannot be re-attached to the return.
    const photo2 = await appRequest(app).post(`${base}/files`).set(env.X_ACCESS_TOKEN, supplierToken)
      .field('kind', 'photo')
      .attach('file', photoBytes, { filename: 'car2.jpg', contentType: 'image/jpeg' })
    expect(photo2.status).toBe(201)
    cleanup.push(async () => {
      try {
        fs.unlinkSync(path.resolve(env.CDN_CONTRACTS, `inspection_${booking._id}_${photo2.body.filename}`))
      } catch {
        /* gone */
      }
    })
    const reuse = await appRequest(app).post(`${base}/return`).set(env.X_ACCESS_TOKEN, supplierToken)
      .send({
        occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70,
        photoFiles: [photo2.body.filename], signatureFile: sigUpload.body.filename,
      })
    expect(reuse.status).toBe(400)
  })
})
