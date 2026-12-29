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
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import BankDetails from '../src/models/BankDetails'
import Quote from '../src/models/Quote'
import Invoice from '../src/models/Invoice'
import Approval from '../src/models/Approval'
import ContractCharge from '../src/models/ContractCharge'
import { providerRefundAmountForLeg, reverseRentalPayment, LedgerError } from '../src/utils/ledger'
import { getContractReceivable, getContractReceivables } from '../src/utils/contractReceivable'
import { isWhatsAppClaimStale, parseWhatsAppClaimExpiryDays } from '../src/utils/whatsappClaim'
import { renderContractSnapshotPdf } from '../src/utils/contractSnapshotPdf'
// R16 P3-8 — the pad's pure ink metrics (no canvas needed).
import { signatureInkMetrics } from ':bookcars-helper'

// R16 P3 fix wave (P3-2..P3-9): queue pagination + batched receivable,
// stale rejection + pending-claim expiry, provider-refund minor-unit
// floor / currency exponents, reversal replay identity, quote-convert
// stickiness + tied/consumed approval, deadline-override audit/bounds,
// signature-pad minimum ink, contract-PDF signature placeholder.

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
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)

const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const locationValueIds: mongoose.Types.ObjectId[] = []
const bookingIds: mongoose.Types.ObjectId[] = []
const bankDetailsIds: mongoose.Types.ObjectId[] = []
const quoteIds: mongoose.Types.ObjectId[] = []
const invoiceIds: mongoose.Types.ObjectId[] = []

let supplier: any
let supplierToken: string
let driver: any
let location: any
let car: any
let bookingSeq = 0

const makeBooking = async (label: string, rentalTotal = 900) => {
  bookingSeq += 1
  const dayOffset = 40 + bookingSeq * 10
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(Date.now() + dayOffset * 86400000), to: new Date(Date.now() + (dayOffset + 3) * 86400000),
    status: bookcarsTypes.BookingStatus.Pending,
    lifecycle: bookcarsTypes.ContractLifecycle.Draft,
    expireAt: new Date(Date.now() + 2 * 86400000),
    price: rentalTotal,
    reference: `P3-${label}-${rand()}`,
    sessionId: `p3-session-${label}-${rand()}`,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.PayLater,
      rentalTotal, depositAmount: 1500, amountDueNow: 0, amountDueNowInPaymentCurrency: 0, quotedAt: new Date(),
    },
  } as any)
  bookingIds.push(booking._id)
  return booking
}

const declare = (booking: any, amount?: number) => appRequest(app)
  .post(`/api/bookings/${booking._id}/whatsapp-payment`)
  .send({ sessionId: booking.sessionId, ...(amount !== undefined ? { amount } : {}) })

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await User.create({
    email: `p3-supplier-${rand()}@test.bookcars.ma`, fullName: 'P3 Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
    blacklisted: false, payLater: true, whatsappNumber: '+212612345678',
  })
  userIds.push(supplier._id)
  supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  driver = await User.create({
    email: `p3-driver-${rand()}@test.bookcars.ma`, fullName: 'P3 Driver', phone: '+212600000002',
    language: 'en', type: bookcarsTypes.UserType.User, active: true, verified: true, blacklisted: false,
  })
  userIds.push(driver._id)
  const bankDetails = await BankDetails.create({
    supplier: supplier._id, accountHolder: 'P3 Supplier SARL', bankName: 'Test Bank',
    iban: 'MA64011519000001205000534921', swiftBic: 'BCMAMAMC',
  } as any)
  bankDetailsIds.push(bankDetails._id)
  const valueEn = await LocationValue.create({ language: 'en', value: `P3 Casablanca ${rand()}` })
  locationValueIds.push(valueEn._id)
  location = await Location.create({ country: oid(), values: [valueEn._id] })
  locationIds.push(location._id)
  car = await Car.create({
    name: 'P3 car', supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1500, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  carIds.push(car._id)
})

afterAll(async () => {
  await RentalPayment.deleteMany({ booking: { $in: bookingIds } })
  await ContractCharge.deleteMany({ booking: { $in: bookingIds } })
  await Invoice.deleteMany({ _id: { $in: invoiceIds } })
  await Quote.deleteMany({ _id: { $in: quoteIds } })
  await Approval.deleteMany({ supplier: supplier._id })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await BankDetails.deleteMany({ _id: { $in: bankDetailsIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: locationValueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('R16 P3-2 — WhatsApp queue pagination + batched receivable', () => {
  it('paginates with a total count and keeps rows/count backward-compatible', async () => {
    const bookings = [await makeBooking('q1'), await makeBooking('q2'), await makeBooking('q3')]
    for (const booking of bookings) {
      const res = await declare(booking)
      expect(res.status).toBe(201)
    }
    const page1 = await appRequest(app).get('/api/rental-payments/whatsapp-queue?page=1&size=2').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(page1.status).toBe(200)
    expect(page1.body.rows).toHaveLength(2)
    expect(page1.body.total).toBeGreaterThanOrEqual(3)
    expect(page1.body.count).toBe(page1.body.total)
    expect(page1.body.page).toBe(1)
    expect(page1.body.size).toBe(2)
    const page2 = await appRequest(app).get('/api/rental-payments/whatsapp-queue?page=2&size=2').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(page2.status).toBe(200)
    expect(page2.body.rows.length).toBeGreaterThanOrEqual(1)
    const ids1 = page1.body.rows.map((r: any) => r.payment._id)
    const ids2 = page2.body.rows.map((r: any) => r.payment._id)
    expect(ids1.filter((id: string) => ids2.includes(id))).toHaveLength(0)
    // No params: sane default page, still rows + count.
    const dflt = await appRequest(app).get('/api/rental-payments/whatsapp-queue').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(dflt.status).toBe(200)
    expect(dflt.body.size).toBe(50)
    expect(dflt.body.count).toBe(dflt.body.total)
    const invalid = await appRequest(app).get('/api/rental-payments/whatsapp-queue?size=0').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(invalid.status).toBe(400)
    const tooBig = await appRequest(app).get('/api/rental-payments/whatsapp-queue?size=5000').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(tooBig.status).toBe(400)
  })

  it('batched receivable matches the single-booking definition', async () => {
    const a = await makeBooking('batch-a', 1000)
    const b = await makeBooking('batch-b', 2000)
    await RentalPayment.create({
      supplier: supplier._id, booking: a._id, date: new Date(), amount: 400, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit, source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any)
    await ContractCharge.create({
      supplier: supplier._id, booking: a._id, type: bookcarsTypes.ContractChargeType.Fee,
      reason: 'P3 batch charge', amount: 150, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    const inputs = [a, b].map((booking: any) => ({
      _id: booking._id, price: booking.price, financialSnapshot: booking.financialSnapshot,
      to: booking.to, lifecycle: booking.lifecycle, supplier: booking.supplier, car: booking.car,
    }))
    const batched = await getContractReceivables(inputs as any)
    for (const booking of [a, b]) {
      const single = await getContractReceivable(booking as any)
      const batch = batched.get(String(booking._id))!
      expect(batch.outstandingBalance).toBe(single.outstandingBalance)
      expect(batch.postedPayments).toBe(single.postedPayments)
      expect(batch.approvedCharges).toBe(single.approvedCharges)
      expect(batch.currency).toBe(single.currency)
    }
    expect(batched.get(String(a._id))!.outstandingBalance).toBe(750)
  })
})

describe('R16 P3-3 — stale rejection + pending claim expiry', () => {
  it('expiry parsing clamps and stale check honours the window', () => {
    expect(parseWhatsAppClaimExpiryDays(undefined)).toBe(7)
    expect(parseWhatsAppClaimExpiryDays('nope')).toBe(7)
    expect(parseWhatsAppClaimExpiryDays('0')).toBe(1)
    expect(parseWhatsAppClaimExpiryDays('365')).toBe(90)
    expect(parseWhatsAppClaimExpiryDays('3')).toBe(3)
    const declaredAt = new Date('2026-12-01T00:00:00.000Z')
    expect(isWhatsAppClaimStale(declaredAt, new Date('2026-12-07T23:59:59.000Z'), 7)).toBe(false)
    expect(isWhatsAppClaimStale(declaredAt, new Date('2026-12-08T00:00:00.000Z'), 7)).toBe(true)
  })

  it('a rejection superseded by a later posted payment no longer shows', async () => {
    const booking = await makeBooking('stale-rejection')
    const declared = await declare(booking)
    expect(declared.status).toBe(201)
    const rejected = await appRequest(app)
      .post(`/api/rental-payments/${declared.body._id}/reject-whatsapp`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({ reason: 'Transfer not received' })
    expect(rejected.status).toBe(200)
    const detail1 = await appRequest(app).get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail1.body.whatsappPayment.lastRejection.reason).toBe('Transfer not received')
    // Customer pays part at the counter after the rejection.
    await RentalPayment.create({
      supplier: supplier._id, booking: booking._id, date: new Date(), amount: 100, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit, source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any)
    const detail2 = await appRequest(app).get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail2.body.whatsappPayment.lastRejection).toBeNull()
    expect(detail2.body.whatsappPayment.amountDue).toBe(800)
  })

  it('stale pending claim is flagged and a different-amount redeclare supersedes it to refund-owed', async () => {
    const booking = await makeBooking('expiry')
    const declared = await declare(booking, 900)
    expect(declared.status).toBe(201)
    // Fresh claim still blocks a different amount.
    const blocked = await declare(booking, 450)
    expect(blocked.status).toBe(409)
    // Age the claim past the expiry window (default 7 days).
    // Raw driver update: Mongoose timestamps make createdAt immutable
    // through the model layer, but a real claim ages naturally.
    await RentalPayment.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(declared.body._id) },
      { $set: { createdAt: new Date(Date.now() - (env.WHATSAPP_CLAIM_EXPIRY_DAYS + 1) * 86400000) } },
    )
    const queue = await appRequest(app).get('/api/rental-payments/whatsapp-queue?size=100').set(env.X_ACCESS_TOKEN, supplierToken)
    const row = queue.body.rows.find((r: any) => r.payment._id === declared.body._id)
    expect(row).toBeDefined()
    expect(row.stale).toBe(true)
    expect(row.needsReview).toBe(true)
    const detail = await appRequest(app).get(`/api/booking/${booking._id}/en?sessionId=${booking.sessionId}`)
    expect(detail.body.whatsappPayment.pendingClaim.stale).toBe(true)
    // Redeclare with a different amount: new Pending claim, old one
    // explicitly refund-owed (never silently rejected).
    const redeclared = await declare(booking, 450)
    expect(redeclared.status).toBe(201)
    expect(redeclared.body._id).not.toBe(declared.body._id)
    const old = await RentalPayment.findById(declared.body._id).lean()
    expect(old?.status).toBe(bookcarsTypes.RentalPaymentStatus.RefundOwed)
    expect(old?.refundOwedReason).toContain('Superseded')
    const pending = await RentalPayment.find({
      booking: booking._id, source: bookcarsTypes.RentalPaymentSource.WhatsApp,
      status: bookcarsTypes.RentalPaymentStatus.Pending,
    }).lean()
    expect(pending).toHaveLength(1)
    expect(pending[0].amount).toBe(450)
  })
})

describe('R16 P3-4 — provider refund minor-unit floor + exponents', () => {
  it('sub-minor-unit share refunds 0, never a forced 1 minor unit', () => {
    // EUR leg: settled 0.92 for 1000 MAD; reversing 1 MAD prorates to
    // 0.00092 EUR — below half a cent.
    const tiny = providerRefundAmountForLeg(
      { amount: 1000, currency: 'MAD', settledAmount: 0.92, settledCurrency: 'EUR' }, 1,
    )
    expect(tiny).toEqual({ amount: 0, currency: 'EUR' })
    // 0-exponent JPY: 0.4 yen rounds to 0, 1 yen stays 1.
    expect(providerRefundAmountForLeg({ amount: 1000, currency: 'JPY' }, 0.4)).toEqual({ amount: 0, currency: 'JPY' })
    expect(providerRefundAmountForLeg({ amount: 1000, currency: 'JPY' }, 1)).toEqual({ amount: 1, currency: 'JPY' })
    // 3-exponent KWD: fils precision is kept.
    expect(providerRefundAmountForLeg({ amount: 10, currency: 'KWD' }, 1.2346)).toEqual({ amount: 1.235, currency: 'KWD' })
    expect(providerRefundAmountForLeg({ amount: 10, currency: 'KWD' }, 1.2344)).toEqual({ amount: 1.234, currency: 'KWD' })
    // Normal legs unchanged.
    expect(providerRefundAmountForLeg({ amount: 250, currency: 'MAD' }, 250)).toEqual({ amount: 250, currency: 'MAD' })
  })
})

describe('R16 P3-5 — reversal idempotency replay identity', () => {
  it('same payload replays; different amount/note/date under the key is a 409', async () => {
    const booking = await makeBooking('reverse-replay', 1000)
    const payment = await RentalPayment.create({
      supplier: supplier._id, booking: booking._id, date: new Date(), amount: 500, currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Cash, purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit, source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    } as any)
    const key = `p3-reverse-${rand()}`
    const date = new Date()
    const first = await reverseRentalPayment({
      paymentId: payment._id, actorId: supplier._id, idempotencyKey: key, amount: 200, note: 'partial back', date,
    })
    const replay = await reverseRentalPayment({
      paymentId: payment._id, actorId: supplier._id, idempotencyKey: key, amount: 200, note: 'partial back', date: new Date(),
    })
    expect(replay._id.toString()).toBe(first._id.toString())
    await expect(reverseRentalPayment({
      paymentId: payment._id, actorId: supplier._id, idempotencyKey: key, amount: 201, note: 'partial back', date,
    })).rejects.toMatchObject({ code: 'DUPLICATE_IDEMPOTENCY_KEY' })
    await expect(reverseRentalPayment({
      paymentId: payment._id, actorId: supplier._id, idempotencyKey: key, amount: 200, note: 'other note', date,
    })).rejects.toBeInstanceOf(LedgerError)
    await expect(reverseRentalPayment({
      paymentId: payment._id, actorId: supplier._id, idempotencyKey: key, amount: 200, note: 'partial back',
      date: new Date(Date.now() + 86400000),
    })).rejects.toMatchObject({ code: 'DUPLICATE_IDEMPOTENCY_KEY' })
    // Exactly one reversal row exists.
    const reversals = await RentalPayment.find({ idempotencyKey: key }).lean()
    expect(reversals).toHaveLength(1)
  })
})

describe('R16 P3-6 — quote convert stickiness + tied/consumed approval', () => {
  const makeQuote = async (booking: any, total: number, taxAmount = 0) => {
    const quote = await Quote.create({
      supplier: supplier._id, booking: booking._id, status: bookcarsTypes.QuoteStatus.Accepted,
      number: `DV-P3-${rand()}`, currency: 'MAD', subtotal: total - taxAmount, taxAmount, taxRate: null, total,
    } as any)
    quoteIds.push(quote._id)
    return quote
  }
  const convert = (quote: any) => appRequest(app)
    .post(`/api/quotes/${quote._id}/convert`)
    .set(env.X_ACCESS_TOKEN, supplierToken)
    .send({})

  it('retry finishes marking converted when its own active invoice exists', async () => {
    const booking = await makeBooking('quote-sticky', 900)
    const quote = await makeQuote(booking, 900)
    const invoice = await Invoice.create({
      supplier: supplier._id, booking: booking._id, sourceQuote: quote._id,
      status: bookcarsTypes.InvoiceStatus.Draft, currency: 'MAD',
      subtotal: 900, taxAmount: 0, taxRate: null, taxOverride: true, total: 900,
    } as any)
    invoiceIds.push(invoice._id)
    const res = await convert(quote)
    expect(res.status).toBe(200)
    expect(res.body.quote.status).toBe(bookcarsTypes.QuoteStatus.Converted)
    expect(String(res.body.invoice._id)).toBe(String(invoice._id))
    expect(await Invoice.countDocuments({ booking: booking._id })).toBe(1)
  })

  it('legacy verbatim-totals invoice also completes; a foreign invoice still 409s', async () => {
    const booking = await makeBooking('quote-legacy', 900)
    const quote = await makeQuote(booking, 800)
    const invoice = await Invoice.create({
      supplier: supplier._id, booking: booking._id,
      status: bookcarsTypes.InvoiceStatus.Draft, currency: 'MAD',
      subtotal: 800, taxAmount: 0, taxRate: null, taxOverride: true, total: 800,
    } as any)
    invoiceIds.push(invoice._id)
    const res = await convert(quote)
    expect(res.status).toBe(200)
    expect(res.body.quote.status).toBe(bookcarsTypes.QuoteStatus.Converted)

    const booking2 = await makeBooking('quote-foreign', 900)
    const quote2 = await makeQuote(booking2, 800)
    const foreign = await Invoice.create({
      supplier: supplier._id, booking: booking2._id,
      status: bookcarsTypes.InvoiceStatus.Draft, currency: 'MAD',
      subtotal: 900, taxAmount: 0, taxRate: null, taxOverride: false, total: 900,
    } as any)
    invoiceIds.push(foreign._id)
    const res2 = await convert(quote2)
    expect(res2.status).toBe(409)
  })

  it('approval gate is tied to quote+booking and consumed on conversion', async () => {
    const booking = await makeBooking('quote-gate', 20000)
    const quote = await makeQuote(booking, 5000)
    const first = await convert(quote)
    expect(first.status).toBe(409)
    expect(first.text).toContain('QUOTE_CONVERT_APPROVAL_REQUIRED')
    const requestRow = await Approval.findOne({
      supplier: supplier._id, subjectType: 'quote-convert',
      subject: `${quote._id.toString()}:${booking._id.toString()}`,
    }).lean()
    expect(requestRow).toBeTruthy()
    expect(requestRow?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    // A generic booking-subject approval no longer opens the gate.
    await Approval.create({
      supplier: supplier._id, subjectType: 'booking', subject: booking._id.toString(),
      amount: 99999, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    const stillBlocked = await convert(quote)
    expect(stillBlocked.status).toBe(409)
    // Approving the tied request opens it exactly once.
    await Approval.updateOne({ _id: requestRow!._id }, { $set: { status: bookcarsTypes.ApprovalDecision.Approved } })
    const converted = await convert(quote)
    expect(converted.status).toBe(201)
    expect(converted.body.quote.status).toBe(bookcarsTypes.QuoteStatus.Converted)
    expect(String(converted.body.invoice.sourceQuote)).toBe(String(quote._id))
    invoiceIds.push(converted.body.invoice._id)
    const consumed = await Approval.findById(requestRow!._id).lean() as any
    expect(consumed.consumedAt).toBeTruthy()
    expect(consumed.consumptionRef).toContain('quote-convert:')
  })
})

describe('R16 P3-7 — deadline override audit + bounds', () => {
  it('rejects zero/fractional/string/both, audits overrides, bounds repeats', async () => {
    const booking = await makeBooking('deadline', 900)
    const confirm = (body: Record<string, unknown>) => appRequest(app)
      .post(`/api/bookings/${booking._id}/confirm-reservation`)
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send(body)
    expect((await confirm({ paymentDueInDays: 0 })).status).toBe(400)
    expect((await confirm({ paymentDueInDays: 1.5 })).status).toBe(400)
    expect((await confirm({ paymentDueInDays: -3 })).status).toBe(400)
    expect((await confirm({ paymentDueInDays: '3' })).status).toBe(400)
    expect((await confirm({ paymentDueInDays: 3, paymentDueBy: new Date(Date.now() + 3 * 86400000).toISOString() })).status).toBe(400)
    expect((await confirm({ paymentDueBy: new Date(Date.now() - 86400000).toISOString() })).status).toBe(400)

    const first = await confirm({ paymentDueInDays: 3 })
    expect(first.status).toBe(200)
    let stored = await Booking.findById(booking._id).lean() as any
    expect(stored.paymentDueOverride.count).toBe(1)
    expect(stored.paymentDueOverride.source).toBe('days')
    expect(stored.paymentDueOverride.days).toBe(3)
    expect(String(stored.paymentDueOverride.lastBy)).toBe(supplier._id.toString())
    expect(stored.paymentDueOverride.lastAt).toBeTruthy()

    // Re-confirm moves are audited and bounded at 5 explicit overrides.
    for (const days of [4, 5, 6, 7]) {
      const res = await confirm({ paymentDueInDays: days })
      expect(res.status).toBe(200)
    }
    stored = await Booking.findById(booking._id).lean() as any
    expect(stored.paymentDueOverride.count).toBe(5)
    expect(stored.paymentDueOverride.previousDueBy).toBeTruthy()
    const sixth = await confirm({ paymentDueInDays: 8 })
    expect(sixth.status).toBe(409)
    stored = await Booking.findById(booking._id).lean() as any
    expect(stored.paymentDueOverride.count).toBe(5)
  })
})

describe('R16 P3-8 — signature pad minimum ink', () => {
  it('a dot or jitter is not sufficient; a real scrawl is', () => {
    expect(signatureInkMetrics([[{ x: 0.5, y: 0.5 }]]).sufficient).toBe(false)
    expect(signatureInkMetrics([[{ x: 0.5, y: 0.5 }, { x: 0.505, y: 0.505 }]]).sufficient).toBe(false)
    const scrawl = [[
      { x: 0.1, y: 0.6 }, { x: 0.2, y: 0.3 }, { x: 0.3, y: 0.7 },
      { x: 0.45, y: 0.35 }, { x: 0.6, y: 0.65 }, { x: 0.8, y: 0.5 },
    ]]
    const metrics = signatureInkMetrics(scrawl)
    expect(metrics.sufficient).toBe(true)
    expect(metrics.boxWidth).toBeCloseTo(0.7)
    expect(signatureInkMetrics([]).sufficient).toBe(false)
  })
})

describe('R16 P3-9 — contract PDF signature placeholder', () => {
  const baseInput = {
    reference: 'GA-P3-1',
    rentalTotal: 1500,
    currency: 'MAD',
    inspections: [
      { type: 'handover', occurredAt: new Date('2026-12-11T10:00:00.000Z'), odometer: 10000, fuelLevel: 80 },
      { type: 'return', occurredAt: new Date('2026-12-14T10:00:00.000Z'), odometer: 10400, fuelLevel: 75 },
    ],
    charges: [],
    stampRequested: false,
    qrPayload: 'GA-P3-1',
    generatedAt: new Date('2026-12-14T11:00:00.000Z'),
  }
  it('WebP/PDF signature on file renders an explicit placeholder note', async () => {
    const withPlaceholder = await renderContractSnapshotPdf({
      ...baseInput,
      handoverSignature: { signedAt: new Date('2026-12-11T10:05:00.000Z') },
      signaturePlaceholder: 'Client signature: on file (signature-handover-abc.webp) but this format cannot be embedded in the contract PDF - see the contract attachments.',
    })
    const without = await renderContractSnapshotPdf({
      ...baseInput,
      handoverSignature: { signedAt: new Date('2026-12-11T10:05:00.000Z') },
    })
    expect(withPlaceholder.subarray(0, 4).toString()).toBe('%PDF')
    expect(withPlaceholder.length).toBeGreaterThan(without.length)
  })
  it('corrupt signature bytes still render, with the placeholder line', async () => {
    const bytes = await renderContractSnapshotPdf({
      ...baseInput,
      handoverSignature: { signedAt: new Date('2026-12-11T10:05:00.000Z') },
      signatureImage: Buffer.from('RIFF....WEBP not embeddable'),
    })
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
  })
})
