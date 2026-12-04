import 'dotenv/config'
import { jest } from '@jest/globals'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import NotificationDelivery from '../src/models/NotificationDelivery'
import Notification from '../src/models/Notification'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'

// GA round-9 Wave 3 (R9-13 + R9-16): P2 reminder fixes.
//   R9-13 the pending-refund chase subtracts refundedCharge, so the
//         chased amount agrees with the pending-refunds row
//         (rentPaid + depositPaid - refundedRent - refundedDeposit
//         - refundedCharge = 500 + 250 - 0 - 0 - 100 = 650, not 750).
//   R9-16 an abandoned Draft-lifecycle booking is no longer chased
//         as overdue (the Nov 10 draft); a Confirmed control booking
//         with the same dates still is.
// The mailer is mocked so the email leg actually sends (status
// 'sent'); runAutoReminderPass is imported dynamically in beforeAll,
// AFTER the mocks are registered. No HTTP app is booted here.

const stripeRefundCreate: any = jest.fn()
const paypalGetOrder: any = jest.fn()
const paypalRefundCapture: any = jest.fn()
const mailSendMock: any = jest.fn(async () => ({ messageId: 'r9w3-test-message-id' }))

jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn() } },
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: stripeRefundCreate },
  },
}))
jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: paypalGetOrder,
  refundCapture: paypalRefundCapture,
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: mailSendMock,
}))

let runAutoReminderPass: (now?: Date, opts?: { force?: boolean }) => Promise<{
  skipped: boolean, pickups: number, returns: number, holdExpiring: number, paymentDue: number,
  missedPickup: number, overdue: number, overdueEscalated: number, confirmedUnpaid: number,
  expiries: number, recaps: number, staleWorkOrders: number, pendingRefunds: number,
}>

const day = 86400000
const oid = () => new mongoose.Types.ObjectId()
const at = (days: number) => new Date(Date.now() + days * day)
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const CASABLANCA_TZ = 'Africa/Casablanca'
const dateKey = (date: Date | string): string => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: CASABLANCA_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(date))
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}
const isoWeekKey = (date: Date): string => {
  const wall = new Date(dateKey(date))
  const d = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()))
  const dow = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - dow + 3)
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4))
  const firstDay = (firstThursday.getUTCDay() + 6) % 7
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3)
  const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000))
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []

let supplier: any
let driver: any
let location: any
let car: any

const deliveries = (filter: Record<string, unknown>) =>
  NotificationDelivery.find({ supplier: supplier._id, ...filter }).lean()

const makeBooking = async (label: string, opts: {
  price: number, from: Date, to: Date,
  status: bookcarsTypes.BookingStatus, lifecycle: bookcarsTypes.ContractLifecycle,
  cancellationRecord?: Record<string, unknown>,
}) => {
  const booking = await Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.from, to: opts.to,
    status: opts.status,
    lifecycle: opts.lifecycle,
    price: opts.price,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal: opts.price, depositAmount: 0,
      amountDueNow: opts.price, amountDueNowInPaymentCurrency: opts.price,
      quotedAt: new Date(),
    },
    ...(opts.cancellationRecord ? { cancellationRecord: opts.cancellationRecord } : {}),
  } as any)
  fixtureBookingIds.push(booking._id)
  return booking
}

beforeAll(async () => {
  ;({ runAutoReminderPass } = await import('../src/utils/autoReminders'))
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  supplier = await User.create({
    email: `r9w3-reminders-supplier-${suffix}@test.bookcars.ma`, fullName: 'R9W3 Reminders Supplier',
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true,
  } as any)
  fixtureUserIds.push(supplier._id)
  driver = await User.create({
    email: `r9w3-reminders-driver-${suffix}@test.bookcars.ma`, fullName: 'R9W3 Reminders Driver',
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.User,
    active: true, verified: true,
  } as any)
  fixtureUserIds.push(driver._id)
  const value = await LocationValue.create({ language: 'en', value: `R9W3 Reminders ${suffix}` })
  fixtureLocationValueIds.push(value._id)
  location = await Location.create({ country: oid(), values: [value._id] })
  fixtureLocationIds.push(location._id)
  car = await Car.create({
    name: `R9W3 Reminders Car ${suffix}`, supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: 0, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
})

afterAll(async () => {
  await NotificationDelivery.deleteMany({ supplier: supplier._id })
  await Notification.deleteMany({ user: supplier._id })
  await RentalPayment.deleteMany({ supplier: supplier._id })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('R9-13 — the pending-refund chase subtracts refundedCharge', () => {
  it('chases 650 MAD, not 750, when 100 of the charge was already reversed', async () => {
    await makeBooking('r913', {
      price: 750, from: at(-5), to: at(-2),
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      cancellationRecord: {
        reason: 'manual refund', cancelledBy: supplier._id, cancelledAt: new Date(),
        refundDecision: 'manual', refundStatus: 'pending',
        rentPaid: 500, depositPaid: 250, refundedRent: 0, refundedDeposit: 0, refundedCharge: 100,
      },
    })
    const result = await runAutoReminderPass(new Date(), { force: true })
    expect(result.pendingRefunds).toBeGreaterThanOrEqual(1)
    // The in-app notification carries the rendered chase amount.
    const chased = await Notification.find({ user: supplier._id, message: /Refund of 650 MAD/ }).lean()
    expect(chased).toHaveLength(1)
    expect(await Notification.find({ user: supplier._id, message: /Refund of 750 MAD/ }).lean()).toHaveLength(0)
    // One email delivery for the same chase, sent.
    const emailRows = await deliveries({ templateKey: 'auto.pendingRefund', channel: 'email', status: 'sent' })
    expect(emailRows).toHaveLength(1)
    expect(emailRows[0].subject).toMatch(/650 MAD/)
  })
})

describe('R9-16 — an abandoned Draft booking is not chased as overdue', () => {
  it('the Draft gets zero auto.overdue rows while the Confirmed control gets one per channel', async () => {
    const draft = await makeBooking('r916-draft', {
      price: 2100, from: at(-5), to: at(-2),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Draft,
    })
    const control = await makeBooking('r916-control', {
      price: 200, from: at(-5), to: at(-2),
      status: bookcarsTypes.BookingStatus.Pending,
      lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    })
    const week = new Date()
    const result = await runAutoReminderPass(week, { force: true })
    expect(result.overdue).toBeGreaterThanOrEqual(1)
    const key = `overdue:${control._id}:${isoWeekKey(week)}`
    // The abandoned draft: no overdue delivery, no overdue notification.
    expect(await deliveries({ templateKey: 'auto.overdue', subjectId: String(draft._id) })).toHaveLength(0)
    expect((await Notification.find({ user: supplier._id, booking: draft._id, message: /^Overdue rental:/ }).lean()).length).toBe(0)
    // The Confirmed control: exactly one delivery per channel, both sent.
    const emailRows = await deliveries({ templateKey: 'auto.overdue', subjectId: String(control._id), dedupeKey: key, channel: 'email', status: 'sent' })
    expect(emailRows).toHaveLength(1)
    const inAppRows = await deliveries({ templateKey: 'auto.overdue', subjectId: String(control._id), dedupeKey: key, channel: 'inApp', status: 'sent' })
    expect(inAppRows).toHaveLength(1)
    expect((await Notification.find({ user: supplier._id, booking: control._id, message: /^Overdue rental:/ }).lean()).length).toBe(1)
  })
})
