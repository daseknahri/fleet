import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import { models, createCollection, auditUniqueIndexes } from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Invoice from '../src/models/Invoice'
import Approval from '../src/models/Approval'
import RentalPayment from '../src/models/RentalPayment'
import CashMovement from '../src/models/CashMovement'
import ContractInspection from '../src/models/ContractInspection'
import ContractSnapshot from '../src/models/ContractSnapshot'
import Notification from '../src/models/Notification'
import NotificationDelivery from '../src/models/NotificationDelivery'
import AgencyMembership from '../src/models/AgencyMembership'
import { voidDraftInvoicesForBooking } from '../src/utils/invoiceCreation'
import { countOrphanRows, deleteOrphanRows, findOrphanBookingIds } from '../src/utils/orphanAudit'
import { claimNotificationDelivery } from '../src/utils/reminderNotify'
import { getContractReceivable } from '../src/utils/contractReceivable'
import { postRentalPayment } from '../src/utils/ledger'

// GA round-9 Wave 1 (R9-01–R9-04 + R9-14): P1 money/data fixes.
//   R9-01 reverse() refund-approval gate + booking status refresh
//   R9-02 NotificationDelivery dedupe index registered + boot audit
//   R9-03 early return / update() re-price moves the Draft invoice
//   R9-04 issue() refuses orphan / Cancelled / fully-refunded Drafts
//        + Draft-void route with stamps + sweeper TTL guard
//   R9-14 orphan audit + cleanup path for out-of-app-deleted bookings
// All fixtures are synthetic and removed by exact ID in afterAll.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const oid = () => new mongoose.Types.ObjectId()
const day = 86400000
const at = (days: number) => new Date(Date.now() + days * day)

const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  invoices: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
  approvals: [] as mongoose.Types.ObjectId[],
  cashMovements: [] as mongoose.Types.ObjectId[],
  inspections: [] as mongoose.Types.ObjectId[],
  snapshots: [] as mongoose.Types.ObjectId[],
  notifications: [] as mongoose.Types.ObjectId[],
  deliveries: [] as mongoose.Types.ObjectId[],
}
const fixtureFiles: string[] = []

let supplierA: any
let manager1: any
let manager2: any
let counter: any
let admin: any
let tokenA = ''
let manager1Token = ''
let manager2Token = ''
let counterToken = ''
let adminToken = ''

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `r9w1-${label}-${suffix}@test.bookcars.ma`,
    fullName: `R9W1 ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  }).save()
  ids.users.push(row._id)
  return row
}

const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await new AgencyMembership({
    supplier: supplierA._id,
    user: user._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  }).save()
  ids.memberships.push(membership._id)
  return user
}

const makeBooking = async (
  label: string,
  opts: {
    price: number, deposit?: number, from?: Date, to?: Date,
    status?: bookcarsTypes.BookingStatus, lifecycle?: bookcarsTypes.ContractLifecycle,
    snapshot?: boolean,
  },
) => {
  const value = await new LocationValue({ language: 'en', value: `R9W1 ${label} ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: oid(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: `R9W1 Car ${label}`, supplier: supplierA._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 100, deposit: opts.deposit ?? 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any).save()
  ids.cars.push(car._id)
  const driver = await makeUser(`driver-${label}`, bookcarsTypes.UserType.User)
  const rentalTotal = opts.price
  const depositAmount = opts.deposit ?? 250
  const booking = await new Booking({
    supplier: supplierA._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: opts.from ?? at(1), to: opts.to ?? at(3),
    status: opts.status ?? bookcarsTypes.BookingStatus.Pending,
    lifecycle: opts.lifecycle ?? bookcarsTypes.ContractLifecycle.Draft,
    price: rentalTotal,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
    ...(opts.snapshot === false ? {} : {
      financialSnapshot: {
        version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
        mode: bookcarsTypes.CheckoutPaymentMode.Full,
        rentalTotal, depositAmount,
        amountDueNow: rentalTotal, amountDueNowInPaymentCurrency: rentalTotal,
        quotedAt: new Date(),
      },
    }),
  } as any).save()
  ids.bookings.push(booking._id)
  return { booking, car, location, driver }
}

const makePostedCredit = async (bookingId: mongoose.Types.ObjectId, amount: number, purpose = bookcarsTypes.RentalPaymentPurpose.Rent) => {
  const payment = await RentalPayment.create({
    supplier: supplierA._id, booking: bookingId, date: new Date(), amount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  ids.payments.push(payment._id)
  return payment
}

const makeDraftInvoice = async (bookingId: mongoose.Types.ObjectId, total: number, status = bookcarsTypes.InvoiceStatus.Draft) => {
  const invoice = await Invoice.create({
    supplier: supplierA._id, booking: bookingId, status,
    currency: 'MAD', subtotal: total, taxAmount: 0, taxRate: null, total,
    paidAmount: 0, paymentStatus: 'unpaid', payments: [],
    ...(status === bookcarsTypes.InvoiceStatus.Issued ? { number: `GA-2026-99${String(ids.invoices.length).padStart(4, '0')}` } : {}),
  } as any)
  ids.invoices.push(invoice._id)
  return invoice
}

const reversePayment = (paymentId: string, token: string, key: string) =>
  appRequest(app).post(`/api/rental-payments/${paymentId}/reverse`).set(env.X_ACCESS_TOKEN, token)
    .send({ idempotencyKey: key, note: 'R9W1 test reversal' })

const decideApproval = (approvalId: string, token: string, decision: string) =>
  appRequest(app).post(`/api/approvals/${approvalId}/decide`).set(env.X_ACCESS_TOKEN, token)
    .send({ decision, reason: 'R9W1 test decision' })

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplierA = await makeUser('agency-a', bookcarsTypes.UserType.Supplier)
  manager1 = await makeStaff('manager1', bookcarsTypes.AgencyRole.Manager)
  manager2 = await makeStaff('manager2', bookcarsTypes.AgencyRole.Manager)
  counter = await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  admin = await new User({
    email: `r9w1-admin-${suffix}@test.bookcars.ma`, fullName: 'R9W1 admin',
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
    active: true, verified: true,
  }).save()
  ids.users.push(admin._id)
  tokenA = await authHelper.encryptJWT({ id: supplierA._id.toString() })
  manager1Token = await authHelper.encryptJWT({ id: manager1._id.toString() })
  manager2Token = await authHelper.encryptJWT({ id: manager2._id.toString() })
  counterToken = await authHelper.encryptJWT({ id: counter._id.toString() })
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
})

afterAll(async () => {
  // Every approval this file produced (gate + top-up rows the
  // controller opens) belongs to the synthetic supplier.
  await Approval.deleteMany({ supplier: supplierA._id })
  await NotificationDelivery.deleteMany({ _id: { $in: ids.deliveries } })
  await Notification.deleteMany({ _id: { $in: ids.notifications } })
  await ContractSnapshot.deleteMany({ _id: { $in: ids.snapshots } })
  await ContractInspection.deleteMany({ _id: { $in: ids.inspections } })
  await CashMovement.deleteMany({ _id: { $in: ids.cashMovements } })
  await RentalPayment.deleteMany({ _id: { $in: ids.payments } })
  await Invoice.deleteMany({ _id: { $in: ids.invoices } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await User.deleteMany({ _id: { $in: ids.users } })
  for (const file of fixtureFiles) {
    await fs.unlink(path.resolve(env.CDN_CONTRACTS, file)).catch(() => undefined)
  }
  await databaseHelper.close()
})

describe('R9-01 — reverse() goes through the refund approval gate', () => {
  it('a Counter Agent reversing a Posted credit is refused 403 and nothing moves', async () => {
    const { booking } = await makeBooking('r901-counter', { price: 1000, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 1000)
    const res = await reversePayment(credit._id.toString(), counterToken, `r9w1-counter-${suffix}`)
    expect(res.status).toBe(403)
    expect(res.text).toMatch(/Counter agents cannot reverse credit entries/)
    const stored = await RentalPayment.findById(credit._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(await RentalPayment.countDocuments({ reversedFrom: credit._id })).toBe(0)
  })

  it('a small Posted credit reverses and the booking status falls from Paid', async () => {
    const { booking } = await makeBooking('r901-small', { price: 1000, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 1000)
    // R13-PAY-04 — the Deposit landing is earned only by a fully-paid
    // deposit (snapshot depositAmount 250): post it, so this test still
    // verifies the fall to Deposit; the deposit-unpaid fall to Pending
    // is covered by receivablesDowngrade.
    const deposit = await makePostedCredit(booking._id, 250, bookcarsTypes.RentalPaymentPurpose.Deposit)
    ids.payments.push(deposit._id)
    const res = await reversePayment(credit._id.toString(), tokenA, `r9w1-small-${suffix}`)
    expect(res.status).toBe(201)
    expect(res.body.direction).toBe(bookcarsTypes.RentalPaymentDirection.Debit)
    expect(res.body.reversedFrom).toBe(credit._id.toString())
    ids.payments.push(res.body._id)
    const original = await RentalPayment.findById(credit._id).lean()
    expect(original?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    // The booking's payment status follows the ledger (R9-01 refresh):
    // Paid falls to Deposit and the balance reopens.
    const refreshed = await Booking.findById(booking._id).lean()
    expect(refreshed?.status).toBe(bookcarsTypes.BookingStatus.Deposit)
    const receivable = await getContractReceivable(refreshed as never)
    expect(receivable.outstandingBalance).toBe(1000)
  })

  it('a large Posted credit is refused 409 and opens an approval request; approving it lets the reversal through', async () => {
    const { booking } = await makeBooking('r901-big', { price: 20000, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 12000)
    // Manager is the requester: since the 22 Dec owner ruling the
    // Owner may self-approve (stamped), but a Manager approving
    // their own request stays 403 — that is the self-decide rule
    // this test pins.
    const refused = await reversePayment(credit._id.toString(), manager1Token, `r9w1-big-${suffix}`)
    expect(refused.status).toBe(409)
    expect(refused.text).toMatch(/approval request first/)
    const stored = await RentalPayment.findById(credit._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(await RentalPayment.countDocuments({ reversedFrom: credit._id })).toBe(0)
    // The request is open in the queue for the cumulative figure.
    const gate = await Approval.findOne({ supplier: supplierA._id, subjectType: 'rental-payment', subject: credit._id.toString() }).lean()
    expect(gate).toBeTruthy()
    expect(gate?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    expect(gate?.amount).toBe(12000)
    ids.approvals.push(gate!._id)
    // The requester (manager) cannot decide their own request; a second manager can.
    const selfDecide = await decideApproval(gate!._id.toString(), manager1Token, 'approved')
    expect(selfDecide.status).toBe(403)
    const pending = await reversePayment(credit._id.toString(), manager1Token, `r9w1-big2-${suffix}`)
    expect(pending.status).toBe(409)
    expect(pending.text).toMatch(/approval is pending/)
    const decided = await decideApproval(gate!._id.toString(), manager2Token, 'approved')
    expect(decided.status).toBe(200)
    const res = await reversePayment(credit._id.toString(), manager1Token, `r9w1-big3-${suffix}`)
    expect(res.status).toBe(201)
    ids.payments.push(res.body._id)
    expect((await RentalPayment.findById(credit._id).lean())?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
  })

  it('an Approved-but-insufficient gate refuses and opens a top-up; approving the top-up lets the reversal through', async () => {
    const { booking } = await makeBooking('r901-topup', { price: 20000, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 12000)
    // An older approval for only 5,000 of this reversal.
    const short = await Approval.create({
      supplier: supplierA._id, subjectType: 'rental-payment', subject: credit._id.toString(),
      amount: 5000, currency: 'MAD', status: bookcarsTypes.ApprovalDecision.Approved,
      requestedBy: supplierA._id, decidedBy: manager1._id, decidedAt: new Date(),
      reason: 'R9W1 test short approval',
    } as any)
    ids.approvals.push(short._id)
    const refused = await reversePayment(credit._id.toString(), tokenA, `r9w1-topup-${suffix}`)
    expect(refused.status).toBe(409)
    expect(refused.text).toMatch(/insufficient/)
    expect((await RentalPayment.findById(credit._id).lean())?.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const topUp = await Approval.findOne({
      supplier: supplierA._id, subjectType: 'rental-payment', subject: credit._id.toString(),
      status: bookcarsTypes.ApprovalDecision.Pending,
    }).lean()
    expect(topUp).toBeTruthy()
    expect(topUp?.amount).toBe(12000)
    ids.approvals.push(topUp!._id)
    const decided = await decideApproval(topUp!._id.toString(), manager2Token, 'approved')
    expect(decided.status).toBe(200)
    const res = await reversePayment(credit._id.toString(), tokenA, `r9w1-topup2-${suffix}`)
    expect(res.status).toBe(201)
    ids.payments.push(res.body._id)
  })
})

describe('R9-02 — NotificationDelivery dedupe index is registered and enforced', () => {
  it('the five models are registered for boot-time index creation', () => {
    const names = (models as readonly unknown[]).map((m) => (m as { modelName: string }).modelName)
    for (const name of ['NotificationDelivery', 'MaintenanceExpensePayment', 'AgencyReturnSettings', 'Quote', 'MaintenanceCategory']) {
      expect(names).toContain(name)
    }
  })

  it('boot index creation builds every declared unique index; the audit finds none missing', async () => {
    for (const model of models as readonly { modelName: string }[]) {
      await createCollection(model as never)
    }
    const missing = await auditUniqueIndexes()
    expect(missing).toEqual([])
  })

  it('a duplicate delivery claim fails E11000 and the second claim returns duplicate', async () => {
    const tuple = {
      supplier: supplierA._id, templateKey: 'auto.overdue',
      subjectType: 'booking', subjectId: `r9w1-${suffix}`, dedupeKey: `overdue:r9w1-${suffix}:2026-W49`,
      channel: 'email', recipient: supplierA._id,
      subject: 'R9W1', body: 'R9W1 duplicate test', status: 'sent',
    }
    const first = await NotificationDelivery.create({ ...tuple } as any)
    ids.deliveries.push(first._id)
    let code = 0
    try {
      await NotificationDelivery.create({ ...tuple } as any)
    } catch (err) {
      code = (err as { code?: number }).code || 0
    }
    expect(code).toBe(11000)
    const claim = {
      templateKey: 'auto.overdue' as const, subjectType: 'booking',
      subjectId: `r9w1-claim-${suffix}`, dedupeKey: `overdue:r9w1-claim-${suffix}:2026-W49`,
      channel: 'email' as const, recipient: supplierA._id, body: 'R9W1 claim test',
    }
    const claimed = await claimNotificationDelivery(supplierA._id.toString(), claim)
    expect(claimed).not.toBe('duplicate')
    if (claimed && claimed !== 'duplicate') {
      ids.deliveries.push(claimed._id)
    }
    const second = await claimNotificationDelivery(supplierA._id.toString(), claim)
    expect(second).toBe('duplicate')
  })
})

describe('R9-03 — early return / update() re-price moves the Draft invoice', () => {
  const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9])

  const prepPhotos = async (bookingId: mongoose.Types.ObjectId) => {
    for (const name of ['handover.jpg', 'return.jpg']) {
      const filename = `inspection_${bookingId}_${name}`
      await fs.writeFile(path.resolve(env.CDN_CONTRACTS, filename), photoBytes)
      fixtureFiles.push(filename)
    }
  }

  const payInFull = async (bookingId: mongoose.Types.ObjectId, rentalTotal: number, depositAmount: number) => {
    await postRentalPayment({
      bookingId: bookingId.toString(), date: new Date(), amount: rentalTotal,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: admin._id,
    })
    await postRentalPayment({
      bookingId: bookingId.toString(), date: new Date(), amount: depositAmount,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
      source: bookcarsTypes.RentalPaymentSource.Manual, actorId: admin._id,
    })
  }

  const ops = (bookingId: mongoose.Types.ObjectId, token: string) => {
    const base = `/api/contract-operations/${bookingId.toString()}`
    const header = { [env.X_ACCESS_TOKEN]: token }
    return {
      handover: (body: object) => appRequest(app).post(`${base}/handover`).set(header).send(body),
      return: (body: object) => appRequest(app).post(`${base}/return`).set(header).send(body),
    }
  }

  it('early return re-prices the Draft invoice; issue numbers the new total', async () => {
    // 14-day rental, 7,000 MAD; return on day 7 -> 3,500.
    // `from` is shifted +6h: wallDaysBetween is a CEIL, so a from
    // exactly 7 days before the return ceils to 8 days whenever the
    // return lands >=1 wall-second after fixture creation (the full
    // suite hit 4000 = 7000/14*8 this way). With +6h, scheduled is
    // ceil(13d18h)=14 and actual is ceil(6d18h)=7 deterministically.
    const from = new Date(at(-7).getTime() + 6 * 3600000)
    const { booking } = await makeBooking('r903-early', {
      price: 7000, deposit: 250, from, to: at(7),
      status: bookcarsTypes.BookingStatus.Paid,
    })
    const invoice = await makeDraftInvoice(booking._id, 7000)
    await prepPhotos(booking._id)
    await payInFull(booking._id, 7000, 250)
    const api = ops(booking._id, tokenA)
    const handed = await api.handover({ occurredAt: from.toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    ids.inspections.push(handed.body.inspection._id)
    const returned = await api.return({ occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(201)
    ids.inspections.push(returned.body.inspection._id)
    const refreshedBooking = await Booking.findById(booking._id).lean()
    expect(refreshedBooking?.price).toBe(3500)
    const refreshedInvoice = await Invoice.findById(invoice._id).lean()
    expect(refreshedInvoice?.subtotal).toBe(3500)
    expect(refreshedInvoice?.total).toBe(3500)
    const issued = await appRequest(app).post(`/api/invoices/${invoice._id}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(issued.status).toBe(200)
    expect(issued.body.total).toBe(3500)
    expect(issued.body.number).toMatch(/^GA-\d{4}-/)
  })

  it('early return is refused 409 while an invoice is Issued; the contract is untouched', async () => {
    // Same +6h shift as the re-price test above (ceil boundary).
    const from = new Date(at(-7).getTime() + 6 * 3600000)
    const { booking } = await makeBooking('r903-issued', {
      price: 7000, deposit: 250, from, to: at(7),
      status: bookcarsTypes.BookingStatus.Paid,
    })
    const invoice = await makeDraftInvoice(booking._id, 7000, bookcarsTypes.InvoiceStatus.Issued)
    await prepPhotos(booking._id)
    await payInFull(booking._id, 7000, 250)
    const api = ops(booking._id, tokenA)
    const handed = await api.handover({ occurredAt: from.toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })
    expect(handed.status).toBe(201)
    ids.inspections.push(handed.body.inspection._id)
    const returned = await api.return({ occurredAt: new Date().toISOString(), odometer: 130, fuelLevel: 70, damageNote: 'Small bumper mark', photoFiles: ['return.jpg'] })
    expect(returned.status).toBe(409)
    expect(returned.text).toMatch(/EARLY_RETURN_ISSUED_INVOICE/)
    const stored = await Booking.findById(booking._id).lean()
    expect(stored?.price).toBe(7000)
    expect(stored?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Active)
    expect(await ContractInspection.countDocuments({ booking: booking._id, type: bookcarsTypes.InspectionType.Return })).toBe(0)
    expect((await Invoice.findById(invoice._id).lean())?.total).toBe(7000)
  })

  it('update() price change on a snapshot-less booking moves the Draft invoice', async () => {
    const { booking, car, location, driver } = await makeBooking('r903-update', {
      price: 7000, from: at(30), to: at(33), snapshot: false,
    })
    const invoice = await makeDraftInvoice(booking._id, 7000)
    const payload = {
      booking: {
        _id: booking._id.toString(), supplier: supplierA._id.toString(),
        car: car._id.toString(), driver: driver._id.toString(),
        pickupLocation: location._id.toString(), dropOffLocation: location._id.toString(),
        from: at(30).toISOString(), to: at(33).toISOString(),
        status: bookcarsTypes.BookingStatus.Pending,
        cancellation: false, amendments: false, theftProtection: false,
        collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
        price: 3500,
      },
    }
    const res = await appRequest(app).put('/api/update-booking').set(env.X_ACCESS_TOKEN, adminToken).send(payload)
    expect(res.status).toBe(200)
    expect(res.body.price).toBe(3500)
    const refreshedInvoice = await Invoice.findById(invoice._id).lean()
    expect(refreshedInvoice?.subtotal).toBe(3500)
    expect(refreshedInvoice?.total).toBe(3500)
  })
})

describe('R9-04 — issue() refuses dead Drafts; Draft-void route stamps them', () => {
  it('issue refuses an orphan Draft with BOOKING_NOT_FOUND and consumes no number', async () => {
    const invoice = await makeDraftInvoice(oid(), 1050)
    const res = await appRequest(app).post(`/api/invoices/${invoice._id}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(res.status).toBe(409)
    expect(res.text).toMatch(/BOOKING_NOT_FOUND/)
    const stored = await Invoice.findById(invoice._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.InvoiceStatus.Draft)
    expect(stored?.number).toBeFalsy()
  })

  it('issue refuses a Draft on a Cancelled booking', async () => {
    const { booking } = await makeBooking('r904-cancelled', {
      price: 960, status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
    })
    const invoice = await makeDraftInvoice(booking._id, 960)
    const res = await appRequest(app).post(`/api/invoices/${invoice._id}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(res.status).toBe(409)
    expect(res.text).toMatch(/CANCELLED_INVOICE/)
    expect((await Invoice.findById(invoice._id).lean())?.number).toBeFalsy()
  })

  it('issue refuses a Draft on a fully-refunded booking (nothing kept)', async () => {
    const { booking } = await makeBooking('r904-refunded', { price: 1000 })
    // Original credit fully reversed: the pair is Reversed/Reversed.
    const original = await RentalPayment.create({
      supplier: supplierA._id, booking: booking._id, date: new Date(), amount: 1000,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Reversed,
    } as any)
    ids.payments.push(original._id)
    const reversal = await RentalPayment.create({
      supplier: supplierA._id, booking: booking._id, date: new Date(), amount: 1000,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment, status: bookcarsTypes.RentalPaymentStatus.Reversed,
      idempotencyKey: `r9w1-fully-refunded-${suffix}`, reversedFrom: original._id,
    } as any)
    ids.payments.push(reversal._id)
    const invoice = await makeDraftInvoice(booking._id, 1000)
    const res = await appRequest(app).post(`/api/invoices/${invoice._id}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(res.status).toBe(409)
    expect(res.text).toMatch(/FULLY_REFUNDED_INVOICE/)
  })

  it('issue still works on a live booking Draft', async () => {
    const { booking } = await makeBooking('r904-live', { price: 500 })
    const invoice = await makeDraftInvoice(booking._id, 500)
    const res = await appRequest(app).post(`/api/invoices/${invoice._id}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(res.status).toBe(200)
    expect(res.body.status).toBe(bookcarsTypes.InvoiceStatus.Issued)
    expect(res.body.number).toMatch(/^GA-\d{4}-/)
  })

  it('void-draft route stamps the void; the Draft can no longer be issued or voided again', async () => {
    const invoice = await makeDraftInvoice(oid(), 840)
    const badReason = await appRequest(app).post(`/api/invoices/${invoice._id}/void-draft`).set(env.X_ACCESS_TOKEN, tokenA).send({ reason: 'x' })
    expect(badReason.status).toBe(400)
    const res = await appRequest(app).post(`/api/invoices/${invoice._id}/void-draft`).set(env.X_ACCESS_TOKEN, tokenA).send({ reason: 'R9W1 test: orphan draft voided' })
    expect(res.status).toBe(200)
    expect(res.body.status).toBe(bookcarsTypes.InvoiceStatus.Voided)
    expect(res.body.voidedAt).toBeTruthy()
    expect(res.body.voidedBy).toBe(supplierA._id.toString())
    expect(res.body.voidReason).toBe('R9W1 test: orphan draft voided')
    const issue = await appRequest(app).post(`/api/invoices/${invoice._id}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(issue.status).toBe(409)
    const again = await appRequest(app).post(`/api/invoices/${invoice._id}/void-draft`).set(env.X_ACCESS_TOKEN, tokenA).send({ reason: 'R9W1 test: second void' })
    expect(again.status).toBe(400)
  })

  it('voidDraftInvoicesForBooking stamps the void like voidInvoice', async () => {
    const { booking } = await makeBooking('r904-util', { price: 750 })
    const invoice = await makeDraftInvoice(booking._id, 750)
    const count = await voidDraftInvoicesForBooking(booking._id, { by: supplierA._id.toString(), reason: 'R9W1 test util void' })
    expect(count).toBe(1)
    const stored = await Invoice.findById(invoice._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.InvoiceStatus.Voided)
    expect(stored?.voidedAt).toBeTruthy()
    expect(stored?.voidedBy?.toString()).toBe(supplierA._id.toString())
    expect(stored?.voidReason).toBe('R9W1 test util void')
    // Idempotent: a second call finds no Draft left.
    expect(await voidDraftInvoicesForBooking(booking._id)).toBe(0)
  })
})

describe('R9-14 — orphan audit finds and cleans out-of-app-deleted bookings', () => {
  it('audit counts seeded orphan rows, cleanup deletes them, live rows survive', async () => {
    const deadA = oid()
    const deadB = oid()
    // Seed the R9-D03 shape for two dead bookings.
    const seedOrphan = async (deadId: mongoose.Types.ObjectId) => {
      const inv = await makeDraftInvoice(deadId, 900)
      const pay = await RentalPayment.create({
        supplier: supplierA._id, booking: deadId, date: new Date(), amount: 100,
        currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
        purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
        source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Reversed,
      } as any)
      ids.payments.push(pay._id)
      const mov = await CashMovement.create({
        supplier: supplierA._id, session: oid(), account: bookcarsTypes.CashAccountType.Cash,
        currency: 'MAD', date: new Date(), direction: bookcarsTypes.CashMovementDirection.Out,
        amount: 100, source: bookcarsTypes.CashMovementSource.RentalPayment, status: 'confirmed',
        rentalPayment: pay._id,
      } as any)
      ids.cashMovements.push(mov._id)
      const insp = await ContractInspection.create({
        supplier: supplierA._id, booking: deadId, car: oid(), type: bookcarsTypes.InspectionType.Handover,
        occurredAt: new Date(), odometer: 10, fuelLevel: 80,
      } as any)
      ids.inspections.push(insp._id)
      const snap = await ContractSnapshot.create({
        supplier: supplierA._id, booking: deadId, version: 1,
        pdfFile: 'r9w1-test-snapshot.pdf', contentHash: 'r9w1-test-hash',
        generatedAt: new Date(),
      } as any)
      ids.snapshots.push(snap._id)
      const note = await Notification.create({
        user: supplierA._id, booking: deadId, message: 'R9W1 orphan notification',
      } as any)
      ids.notifications.push(note._id)
      return inv._id
    }
    const invA = await seedOrphan(deadA)
    const invB = await seedOrphan(deadB)
    // A live booking with the same shapes must survive the cleanup.
    const { booking: live } = await makeBooking('r914-live', { price: 400 })
    const livePay = await makePostedCredit(live._id, 400)
    const liveNote = await Notification.create({ user: supplierA._id, booking: live._id, message: 'R9W1 live notification' } as any)
    ids.notifications.push(liveNote._id)

    const found = await findOrphanBookingIds()
    expect(found).toContain(deadA.toString())
    expect(found).toContain(deadB.toString())
    expect(found).not.toContain(live._id.toString())
    const before = await countOrphanRows()
    expect(before.draftInvoices).toBeGreaterThanOrEqual(2)
    expect(before.payments).toBeGreaterThanOrEqual(2)
    expect(before.cashMovements).toBeGreaterThanOrEqual(2)
    expect(before.inspections).toBeGreaterThanOrEqual(2)
    expect(before.snapshots).toBeGreaterThanOrEqual(2)
    expect(before.notifications).toBeGreaterThanOrEqual(2)

    // Draft invoices go through the void route (never deleted here).
    for (const invId of [invA, invB]) {
      const voided = await appRequest(app).post(`/api/invoices/${invId}/void-draft`).set(env.X_ACCESS_TOKEN, tokenA).send({ reason: 'R9W1 test: orphan draft voided' })
      expect(voided.status).toBe(200)
    }
    const cleaned = await deleteOrphanRows([deadA.toString(), deadB.toString()])
    expect(cleaned.refusedBookingIds).toEqual([])
    expect(cleaned.deleted.payments).toBe(2)
    expect(cleaned.deleted.cashMovements).toBe(2)
    expect(cleaned.deleted.inspections).toBe(2)
    expect(cleaned.deleted.snapshots).toBe(2)
    expect(cleaned.deleted.notifications).toBe(2)
    expect(cleaned.keptPostedPayments).toBe(0)

    const after = await countOrphanRows([deadA.toString(), deadB.toString()])
    expect(after.draftInvoices).toBe(0)
    expect(after.actionableTotal).toBe(0)
    // The voided invoices stay as cancelled records.
    expect(after.voidedInvoices).toBe(2)
    // Live rows untouched.
    expect(await RentalPayment.findById(livePay._id).lean()).not.toBeNull()
    expect(await Notification.findById(liveNote._id).lean()).not.toBeNull()
  })

  it('deleteOrphanRows refuses a live booking id', async () => {
    const { booking } = await makeBooking('r914-refuse', { price: 300 })
    const pay = await makePostedCredit(booking._id, 300)
    const result = await deleteOrphanRows([booking._id.toString()])
    expect(result.refusedBookingIds).toEqual([booking._id.toString()])
    expect(result.cleanedBookingIds).toEqual([])
    expect(await RentalPayment.findById(pay._id).lean()).not.toBeNull()
  })
})
