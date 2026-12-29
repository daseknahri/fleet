import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Invoice from '../src/models/Invoice'
import RentalPayment from '../src/models/RentalPayment'
import { linkPostedRentPaymentToInvoice, recomputeInvoicePayment } from '../src/utils/invoicePayment'
import {
  BOOKING_PICKER_MAX_PAGE,
  normalizePickerDigits,
  pickerSearchPatterns,
} from '../src/controllers/bookingPickerController'

// R24 fix lane C (29 Dec 2026, gap-hunt #5 picker + #7 invoice):
//  - picker driver lookup is agency-scoped before the 200 cap, so a
//    common fragment across >200 other-agency drivers cannot hide
//    this agency's own contract; page is bounded; one-character
//    queries are anchored; phone/plate matching normalizes
//    separators, +212/00212/0 trunk forms and Arabic-Indic digits.
//  - invoice auto-link gate reads the payment amount (a 50,000 MAD
//    payment must not auto-link to a 9,000 MAD invoice), the
//    linked-elsewhere check is session-aware, and recompute counts
//    only the invoice's own linked legs (void + reissue must not
//    count the same charge legs as paid twice).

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
let supplierAToken: string
let supplierA: any
let supplierB: any
let ownBooking: any

const day = 86400000
const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const valueIds: mongoose.Types.ObjectId[] = []
const bookingIds: mongoose.Types.ObjectId[] = []
const invoiceIds: mongoose.Types.ObjectId[] = []
const paymentIds: mongoose.Types.ObjectId[] = []

const OTHER_DRIVERS = 210
const snapshot = {
  version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
  mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
  rentalTotal: 900, depositAmount: 2000, amountDueNow: 900,
  amountDueNowInPaymentCurrency: 900, quotedAt: new Date(),
}
const allStatuses = Object.values(bookcarsTypes.BookingStatus)
const postPicker = (body: Record<string, unknown>, token = adminToken) => appRequest(app)
  .post('/api/bookings/picker')
  .set(env.X_ACCESS_TOKEN, token)
  .send(body)

const mkInvoice = async (booking: mongoose.Types.ObjectId, total: number, extra: Record<string, unknown> = {}) => {
  const invoice = await Invoice.create({
    supplier: supplierA._id, booking, currency: 'MAD',
    subtotal: total, taxAmount: 0, total,
    status: bookcarsTypes.InvoiceStatus.Issued,
    paidAmount: 0, paymentStatus: 'unpaid', payments: [],
    ...extra,
  } as any)
  invoiceIds.push(invoice._id)
  return invoice
}

const mkPayment = async (
  booking: mongoose.Types.ObjectId,
  amount: number,
  purpose: bookcarsTypes.RentalPaymentPurpose,
) => {
  const payment = await RentalPayment.create({
    supplier: supplierA._id, booking, date: new Date(), amount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  paymentIds.push(payment._id)
  return payment
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  const admin = await User.create({
    fullName: 'r24picker-admin', email: `r24picker-admin-${rand()}@test.bookcars.ma`,
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
  } as any)
  userIds.push(admin._id)
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })

  const mkSupplier = async (label: string) => {
    const supplier = await User.create({
      email: `r24picker-${label}-${rand()}@test.bookcars.ma`, fullName: `R24 ${label}`,
      language: 'en', type: bookcarsTypes.UserType.Supplier, active: true, verified: true,
      blacklisted: false, payLater: true,
    } as any)
    userIds.push(supplier._id)
    return supplier
  }
  supplierA = await mkSupplier('supplier-a')
  supplierB = await mkSupplier('supplier-b')
  supplierAToken = await authHelper.encryptJWT({ id: supplierA._id.toString() })

  const valueFr = await LocationValue.create({ language: 'fr', value: `R24 Tanger ${rand()}` })
  valueIds.push(valueFr._id)
  const location = await Location.create({
    country: oid(), values: [valueFr._id], supplier: supplierA._id,
  } as any)
  locationIds.push(location._id)

  const mkCar = async (name: string, plate: string, supplier: any) => {
    const car = await Car.create({
      name, licensePlate: plate, supplier: supplier._id,
      minimumAge: 21, locations: [location._id], dailyPrice: 300, deposit: 2000,
      available: true, type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Manual, aircon: true, seats: 5, doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank, mileage: -1, cancellation: 0,
      amendments: 0, theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0,
      additionalDriver: 0, range: bookcarsTypes.CarRange.Midi, multimedia: [],
      rating: 5, blockOnPay: true,
    } as any)
    carIds.push(car._id)
    return car
  }
  const carA = await mkCar('R24 Car A', '12345-A-6', supplierA)
  const carB = await mkCar('R24 Car B', '44444-B-6', supplierB)

  // >200 other-agency drivers sharing the fragment, seeded FIRST so
  // an unscoped capped lookup fills its 200 with them; this
  // agency's own matching driver is seeded last.
  const otherDrivers = await User.insertMany(Array.from({ length: OTHER_DRIVERS }, (_, i) => ({
    email: `r24picker-other-${i}-${rand()}@test.bookcars.ma`,
    fullName: `R24Common Other${i}`,
    phone: `06${String(20000000 + i)}`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })) as any[])
  userIds.push(...otherDrivers.map((driver: any) => driver._id))

  const ownDriver = await User.create({
    email: `r24picker-own-${rand()}@test.bookcars.ma`,
    fullName: 'R24Common Own \u0641\u0627\u0637\u0645\u0629',
    phone: '0612345678', language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  } as any)
  userIds.push(ownDriver._id)

  const now = Date.now()
  const mkBooking = (supplier: any, car: any, driver: any, reference: string, i: number) => ({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(now - day), to: new Date(now + 2 * day),
    status: bookcarsTypes.BookingStatus.Paid,
    lifecycle: bookcarsTypes.ContractLifecycle.Active,
    price: 900, financialSnapshot: snapshot, reference,
    createdAt: new Date(now - i * 60000), updatedAt: new Date(now - i * 60000),
  })
  const otherBookings = await Booking.insertMany(
    otherDrivers.map((driver: any, i: number) => mkBooking(supplierB, carB, driver, `R24B-${i}`, i)) as any[],
  )
  bookingIds.push(...otherBookings.map((row: any) => row._id))
  const own = await Booking.insertMany([mkBooking(supplierA, carA, ownDriver, 'R24OWN-1', 0)] as any[])
  bookingIds.push(...own.map((row: any) => row._id))
  ownBooking = own[0]
}, 120000)

afterAll(async () => {
  await Invoice.deleteMany({ _id: { $in: invoiceIds } })
  await RentalPayment.deleteMany({ _id: { $in: paymentIds } })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: valueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('R24 picker scope, page bound and normalization', () => {
  test('common fragment across >200 other-agency drivers still finds the own contract', async () => {
    const res = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, query: 'R24Common', page: 1, size: 50,
    })
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.rows.map((row: any) => row.reference)).toEqual(['R24OWN-1'])

    // Supplier session is re-pinned to its own agency even when the
    // body names the other one.
    const pinned = await postPicker({
      suppliers: [supplierB._id.toString()], statuses: allStatuses, query: 'R24Common', page: 1, size: 50,
    }, supplierAToken)
    expect(pinned.status).toBe(200)
    expect(pinned.body.rows.map((row: any) => row.reference)).toEqual(['R24OWN-1'])
  })

  test('page is bounded', async () => {
    const res = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, page: 99999, size: 50,
    })
    expect(res.status).toBe(200)
    expect(res.body.page).toBe(BOOKING_PICKER_MAX_PAGE)
    expect(res.body.rows).toHaveLength(0)
    expect(res.body.total).toBe(1)
  })

  test('phone and plate normalization: separators, trunk forms, Arabic-Indic digits', async () => {
    const queries = [
      '+212 612-345-678', // stored 0612345678
      '06 12 34 56 78',
      '00212612345678',
      '\u0660\u0666\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668', // Arabic-Indic 0612345678
      '12345 A 6', // stored plate 12345-A-6
      '\u0661\u0662\u0663\u0664\u0665-A-\u0666', // Arabic-Indic plate digits
      '\u0641\u0627\u0637\u0645\u0647', // name typed with heh for teh marbuta
    ]
    for (const query of queries) {
      const res = await postPicker({
        suppliers: [supplierA._id.toString()], statuses: allStatuses, query, page: 1, size: 50,
      })
      expect(res.status).toBe(200)
      expect(res.body.rows.map((row: any) => row.reference)).toContain('R24OWN-1')
    }
  })

  test('one-character query is anchored; regex metacharacters are literal', async () => {
    const anchored = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, query: 'o', page: 1, size: 50,
    })
    expect(anchored.status).toBe(200)
    expect(anchored.body.total).toBe(0)

    const prefix = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, query: 'R', page: 1, size: 50,
    })
    expect(prefix.body.rows.map((row: any) => row.reference)).toContain('R24OWN-1')

    const literal = await postPicker({
      suppliers: [supplierA._id.toString()], statuses: allStatuses, query: 'R24.*', page: 1, size: 50,
    })
    expect(literal.body.total).toBe(0)
  })

  test('pattern helpers normalize digits and trunk forms', () => {
    expect(normalizePickerDigits('\u0660\u0666\u06F1\u06F2')).toBe('0612')
    const phone = pickerSearchPatterns('0612345678').phone
    expect(phone?.test('+212612345678')).toBe(true)
    expect(phone?.test('00212 612 345 678')).toBe(true)
    expect(phone?.test('06-12-34-56-78')).toBe(true)
    expect(phone?.test('0612345679')).toBe(false)
    expect(pickerSearchPatterns('o').text.test('R24Common Own')).toBe(false)
    expect(pickerSearchPatterns('o').phone).toBeNull()
  })
})

describe('R24 invoice auto-link gate and recompute scope', () => {
  test('50,000 MAD payment does not auto-link to a 9,000 MAD invoice', async () => {
    const booking = oid()
    const invoice = await mkInvoice(booking, 9000)
    const payment = await mkPayment(booking, 50000, bookcarsTypes.RentalPaymentPurpose.Rent)
    const result = await linkPostedRentPaymentToInvoice(payment as any)
    expect(result).toBeNull()
    const fresh = await Invoice.findById(invoice._id)
    expect(fresh?.payments || []).toHaveLength(0)
    expect(fresh?.paidAmount).toBe(0)
  })

  test('below-threshold payment still auto-links; unknown amount fails closed', async () => {
    const booking = oid()
    const invoice = await mkInvoice(booking, 9000)
    const payment = await mkPayment(booking, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    const linked = await linkPostedRentPaymentToInvoice(payment as any)
    expect(linked?.paidAmount).toBe(1000)
    expect(linked?.paymentStatus).toBe('partial')

    const booking2 = oid()
    const invoice2 = await mkInvoice(booking2, 9000)
    const payment2 = await mkPayment(booking2, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    const slim = {
      _id: payment2._id, booking: booking2, supplier: supplierA._id,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      status: bookcarsTypes.RentalPaymentStatus.Posted, currency: 'MAD',
    }
    expect(await linkPostedRentPaymentToInvoice(slim as any)).toBeNull()
    const fresh2 = await Invoice.findById(invoice2._id)
    expect(fresh2?.payments || []).toHaveLength(0)
    expect(invoice._id.toString()).not.toBe(invoice2._id.toString())
  })

  test('linked-elsewhere check sees uncommitted links inside the caller session', async () => {
    const booking = oid()
    await mkInvoice(booking, 9000)
    const payment = await mkPayment(booking, 1000, bookcarsTypes.RentalPaymentPurpose.Rent)
    const session = await mongoose.startSession()
    try {
      session.startTransaction()
      const [other] = await Invoice.create([{
        supplier: supplierA._id, booking: oid(), currency: 'MAD',
        subtotal: 9000, taxAmount: 0, total: 9000,
        status: bookcarsTypes.InvoiceStatus.Issued,
        paidAmount: 0, paymentStatus: 'unpaid', payments: [payment._id],
      }], { session })
      invoiceIds.push(other._id)
      const result = await linkPostedRentPaymentToInvoice(payment as any, session)
      expect(result).toBeNull()
      await session.abortTransaction()
    } finally {
      await session.endSession()
    }
    // Rolled back: the payment was never linked anywhere.
    const linked = await Invoice.findOne({ payments: payment._id })
    expect(linked).toBeNull()
  })

  test('void + reissue counts charge legs once; deliberate relink restores them', async () => {
    const booking = oid()
    const chargeLeg = await mkPayment(booking, 2000, bookcarsTypes.RentalPaymentPurpose.Charge)
    const chargeCashLeg = await mkPayment(booking, 3000, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const first = await mkInvoice(booking, 5000, { depositKept: 2000 })

    const recomputed = await recomputeInvoicePayment(first._id)
    expect(recomputed?.paidAmount).toBe(5000)
    expect(recomputed?.paymentStatus).toBe('paid')
    // Claimed into this invoice's own link set.
    expect((recomputed?.payments || []).map((id: any) => id.toString()).sort())
      .toEqual([chargeLeg._id.toString(), chargeCashLeg._id.toString()].sort())

    // Void exactly as voidInvoice does: snapshot, clear live links,
    // keep the claimed ids as voidedPayments provenance.
    await Invoice.findByIdAndUpdate(first._id, {
      $set: {
        status: bookcarsTypes.InvoiceStatus.Voided,
        voidedPaidAmount: recomputed?.paidAmount,
        voidedPaymentStatus: recomputed?.paymentStatus,
        voidedPayments: recomputed?.payments || [],
        paidAmount: 0, paymentStatus: 'unpaid', payments: [],
      },
    })
    // Recompute must not resurrect the voided invoice's paid state.
    const voidedFresh = await recomputeInvoicePayment(first._id)
    expect(voidedFresh?.paidAmount).toBe(0)

    const successor = await mkInvoice(booking, 5000, { depositKept: 2000 })
    const successorFresh = await recomputeInvoicePayment(successor._id)
    // Kept-deposit snapshot counts on the successor; the charge
    // legs claimed by the voided predecessor do NOT count again.
    expect(successorFresh?.paidAmount).toBe(2000)
    expect(successorFresh?.paymentStatus).toBe('partial')
    expect(successorFresh?.payments || []).toHaveLength(0)

    // The operator's deliberate relink (recordPayment) is the way
    // back for the cash leg.
    await Invoice.findByIdAndUpdate(successor._id, { $addToSet: { payments: chargeCashLeg._id } })
    const relinked = await recomputeInvoicePayment(successor._id)
    expect(relinked?.paidAmount).toBe(5000)
    expect(relinked?.paymentStatus).toBe('paid')
    expect(ownBooking).toBeTruthy()
  })

  test('unlinked charge legs do not count on a draft; issuing claims them', async () => {
    const booking = oid()
    await mkPayment(booking, 3000, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const draft = await mkInvoice(booking, 5000, { status: bookcarsTypes.InvoiceStatus.Draft })
    const draftFresh = await recomputeInvoicePayment(draft._id)
    expect(draftFresh?.paidAmount).toBe(0)
    expect(draftFresh?.payments || []).toHaveLength(0)

    await Invoice.findByIdAndUpdate(draft._id, { $set: { status: bookcarsTypes.InvoiceStatus.Issued } })
    const issuedFresh = await recomputeInvoicePayment(draft._id)
    expect(issuedFresh?.paidAmount).toBe(3000)
    expect(issuedFresh?.payments || []).toHaveLength(1)
  })
})
