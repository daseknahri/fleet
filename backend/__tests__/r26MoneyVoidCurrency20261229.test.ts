import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Booking from '../src/models/Booking'
import Invoice from '../src/models/Invoice'
import RentalPayment from '../src/models/RentalPayment'
import ContractCharge from '../src/models/ContractCharge'
import Approval from '../src/models/Approval'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import { recomputeInvoicePayment } from '../src/utils/invoicePayment'
import { voidDraftInvoicesForBooking } from '../src/utils/invoiceCreation'

// R26 lane A (residuals #1 + #3, 29 Dec 2026):
//  #1 void provenance: the approval-rejected auto-void in
//     settleApprovalDomain cleared `payments` without stamping
//     `voidedPayments`, recreating the pre-R24 hole live - a
//     successor invoice's recompute re-claimed the voided
//     invoice's charge legs as paid again. Draft voids stamped
//     nothing either. All four void paths now share one snapshot
//     builder (utils/invoiceVoid).
//  #3 manual-approval currency trust: create capped the amount
//     numerically but stored the caller's currency as-is, so a
//     EUR approval against a MAD subject passed at ~10x value.
//     Currency now fails closed against the subject (invoice /
//     charge / payment required currency; booking snapshot base
//     currency), omitted currency is pinned to the subject's,
//     and a booking subject is capped at its own figure.
//     decide: object reason 400s instead of storing
//     "[object Object]"; garbage :id 400s instead of 500ing.
// All fixtures synthetic, removed by exact ID in afterAll.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  invoices: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
  charges: [] as mongoose.Types.ObjectId[],
}
let supplier: any
let ownerToken = ''
let adminToken = ''

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `ga-r26-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA R26 ${label}`,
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

const mkBooking = async (price: number, baseCurrency?: string) => {
  const booking = await Booking.create({
    supplier: supplier._id,
    car: new mongoose.Types.ObjectId(),
    driver: new mongoose.Types.ObjectId(),
    pickupLocation: new mongoose.Types.ObjectId(),
    dropOffLocation: new mongoose.Types.ObjectId(),
    from: new Date(Date.now() + 86400000),
    to: new Date(Date.now() + 3 * 86400000),
    status: bookcarsTypes.BookingStatus.Pending,
    price,
    ...(baseCurrency ? {
      financialSnapshot: {
        version: 1, baseCurrency, paymentCurrency: baseCurrency,
        mode: bookcarsTypes.CheckoutPaymentMode.Deposit,
        rentalTotal: price, depositAmount: 0, amountDueNow: price,
        amountDueNowInPaymentCurrency: price, quotedAt: new Date(),
      },
    } : {}),
  } as any)
  ids.bookings.push(booking._id)
  return booking
}

const mkInvoice = async (booking: mongoose.Types.ObjectId, total: number, extra: Record<string, unknown> = {}) => {
  const invoice = await Invoice.create({
    supplier: supplier._id, booking, currency: 'MAD',
    subtotal: total, taxAmount: 0, total,
    status: bookcarsTypes.InvoiceStatus.Issued,
    paidAmount: 0, paymentStatus: 'unpaid', payments: [],
    ...extra,
  } as any)
  ids.invoices.push(invoice._id)
  return invoice
}

const mkPayment = async (
  booking: mongoose.Types.ObjectId,
  amount: number,
  purpose: bookcarsTypes.RentalPaymentPurpose,
) => {
  const payment = await RentalPayment.create({
    supplier: supplier._id, booking, date: new Date(), amount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
    purpose, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  ids.payments.push(payment._id)
  return payment
}

const createApproval = (body: Record<string, unknown>) => appRequest(app)
  .post('/api/approvals')
  .set(env.X_ACCESS_TOKEN, adminToken)
  .send({ supplier: supplier._id.toString(), ...body })

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  const admin = await makeUser('admin', bookcarsTypes.UserType.Admin)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
})

afterAll(async () => {
  await Approval.deleteMany({ supplier: supplier._id })
  await Invoice.deleteMany({ _id: { $in: ids.invoices } })
  await RentalPayment.deleteMany({ _id: { $in: ids.payments } })
  await ContractCharge.deleteMany({ _id: { $in: ids.charges } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Notification.deleteMany({ user: { $in: ids.users } })
  await NotificationCounter.deleteMany({ user: { $in: ids.users } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R26 #1 - approval-rejected void keeps voidedPayments provenance', () => {
  it('reject-approval void stamps the legs; successor recompute must not re-claim them', async () => {
    const booking = new mongoose.Types.ObjectId()
    const chargeLeg = await mkPayment(booking, 2000, bookcarsTypes.RentalPaymentPurpose.Charge)
    const chargeCashLeg = await mkPayment(booking, 3000, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const first = await mkInvoice(booking, 5000, { depositKept: 2000 })

    const recomputed = await recomputeInvoicePayment(first._id)
    expect(recomputed?.paidAmount).toBe(5000)
    expect((recomputed?.payments || []).map((id: any) => id.toString()).sort())
      .toEqual([chargeLeg._id.toString(), chargeCashLeg._id.toString()].sort())

    // Manual approval on the MAD invoice: EUR is refused, omitted
    // currency is pinned to the subject's MAD.
    const eur = await createApproval({
      subject: first._id.toString(), subjectType: 'invoice',
      amount: 5000, currency: 'EUR', reason: 'R26 eur-on-mad',
    })
    expect(eur.status).toBe(400)
    expect(await Approval.countDocuments({ supplier: supplier._id, subject: first._id.toString() })).toBe(0)

    const created = await createApproval({
      subject: first._id.toString(), subjectType: 'invoice',
      amount: 5000, reason: 'R26 reject-void provenance',
    })
    expect(created.status).toBe(201)
    expect(created.body.currency).toBe('MAD')

    const rejected = await appRequest(app)
      .post(`/api/approvals/${created.body._id}/decide`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ decision: 'rejected', reason: 'R26 not approved' })
    expect(rejected.status).toBe(200)

    const voided = await Invoice.findById(first._id).lean()
    expect(voided?.status).toBe(bookcarsTypes.InvoiceStatus.Voided)
    expect(voided?.payments || []).toHaveLength(0)
    expect(voided?.paidAmount).toBe(0)
    expect(voided?.voidedPaidAmount).toBe(5000)
    // The stamp the settle path used to omit:
    expect((voided?.voidedPayments || []).map((id: any) => id.toString()).sort())
      .toEqual([chargeLeg._id.toString(), chargeCashLeg._id.toString()].sort())

    // Successor: kept-deposit snapshot counts, the predecessor's
    // charge legs do NOT count again and are not re-claimed.
    const successor = await mkInvoice(booking, 5000, { depositKept: 2000 })
    const successorFresh = await recomputeInvoicePayment(successor._id)
    expect(successorFresh?.paidAmount).toBe(2000)
    expect(successorFresh?.paymentStatus).toBe('partial')
    expect(successorFresh?.payments || []).toHaveLength(0)
  })

  it('manual void and both draft voids stamp the same snapshot', async () => {
    // Manual void (below the approval threshold, no gate).
    const manualBooking = new mongoose.Types.ObjectId()
    const manualLeg = await mkPayment(manualBooking, 700, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const manual = await mkInvoice(manualBooking, 4000, {
      paidAmount: 700, paymentStatus: 'partial', payments: [manualLeg._id],
    })
    const manualRes = await appRequest(app)
      .post(`/api/invoices/${manual._id}/void`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ reason: 'R26 manual void' })
    expect(manualRes.status).toBe(200)
    expect((manualRes.body.voidedPayments || []).map(String)).toEqual([manualLeg._id.toString()])
    expect(manualRes.body.payments || []).toHaveLength(0)
    expect(manualRes.body.voidedPaidAmount).toBe(700)

    // Single draft void endpoint.
    const draftBooking = new mongoose.Types.ObjectId()
    const draftLeg = await mkPayment(draftBooking, 700, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const draft = await mkInvoice(draftBooking, 4000, {
      status: bookcarsTypes.InvoiceStatus.Draft,
      paidAmount: 700, paymentStatus: 'partial', payments: [draftLeg._id],
    })
    const draftRes = await appRequest(app)
      .post(`/api/invoices/${draft._id}/void-draft`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ reason: 'R26 draft void' })
    expect(draftRes.status).toBe(200)
    expect((draftRes.body.voidedPayments || []).map(String)).toEqual([draftLeg._id.toString()])
    expect(draftRes.body.payments || []).toHaveLength(0)
    expect(draftRes.body.paidAmount).toBe(0)
    expect(draftRes.body.voidedPaidAmount).toBe(700)

    // Bulk draft sweeper (pipeline twin).
    const bulkBooking = new mongoose.Types.ObjectId()
    const bulkLeg = await mkPayment(bulkBooking, 700, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const bulkDraft = await mkInvoice(bulkBooking, 4000, {
      status: bookcarsTypes.InvoiceStatus.Draft,
      paidAmount: 700, paymentStatus: 'partial', payments: [bulkLeg._id],
    })
    const swept = await voidDraftInvoicesForBooking(bulkBooking, { reason: 'R26 bulk draft void' })
    expect(swept).toBe(1)
    const bulkFresh = await Invoice.findById(bulkDraft._id).lean()
    expect(bulkFresh?.status).toBe(bookcarsTypes.InvoiceStatus.Voided)
    expect((bulkFresh?.voidedPayments || []).map((id: any) => id.toString())).toEqual([bulkLeg._id.toString()])
    expect(bulkFresh?.payments || []).toHaveLength(0)
    expect(bulkFresh?.paidAmount).toBe(0)
    expect(bulkFresh?.voidedPaidAmount).toBe(700)
    expect(bulkFresh?.voidedPaymentStatus).toBe('partial')
  })
})

describe('R26 #3 - manual approval currency fails closed against the subject', () => {
  it('charge and rental-payment subjects pin their required currency', async () => {
    const booking = await mkBooking(20000)
    const charge = await ContractCharge.create({
      supplier: supplier._id, booking: booking._id,
      type: bookcarsTypes.ContractChargeType.Fee, reason: 'R26 charge',
      amount: 3000, currency: 'MAD',
      status: bookcarsTypes.ApprovalDecision.Approved,
    } as any)
    ids.charges.push(charge._id)

    const eurCharge = await createApproval({
      subject: charge._id.toString(), subjectType: 'contract-charge',
      amount: 3000, currency: 'eur', reason: 'R26 eur-on-mad charge',
    })
    expect(eurCharge.status).toBe(400)

    // Case-insensitive match is stored as the subject currency.
    const madCharge = await createApproval({
      subject: charge._id.toString(), subjectType: 'contract-charge',
      amount: 3000, currency: 'mad', reason: 'R26 mad-on-mad charge',
    })
    expect(madCharge.status).toBe(201)
    expect(madCharge.body.currency).toBe('MAD')

    const payment = await mkPayment(booking._id, 1500, bookcarsTypes.RentalPaymentPurpose.Rent)
    const eurPayment = await createApproval({
      subject: payment._id.toString(), subjectType: 'rental-payment',
      amount: 1500, currency: 'EUR', reason: 'R26 eur-on-mad payment',
    })
    expect(eurPayment.status).toBe(400)

    const pinnedPayment = await createApproval({
      subject: payment._id.toString(), subjectType: 'rental-payment',
      amount: 1500, reason: 'R26 omitted currency payment',
    })
    expect(pinnedPayment.status).toBe(201)
    expect(pinnedPayment.body.currency).toBe('MAD')
  })

  it('booking subject pins snapshot/base currency and caps at its own figure', async () => {
    // No snapshot: base currency pin, cap = price.
    const booking = await mkBooking(2000)
    const eur = await createApproval({
      subject: booking._id.toString(), subjectType: 'booking',
      amount: 1250, currency: 'EUR', reason: 'R26 eur-on-booking',
    })
    expect(eur.status).toBe(400)

    const overCap = await createApproval({
      subject: booking._id.toString(), subjectType: 'booking',
      amount: 2500, currency: 'MAD', reason: 'R26 over booking figure',
    })
    expect(overCap.status).toBe(400)

    const pinned = await createApproval({
      subject: booking._id.toString(), subjectType: 'booking',
      amount: 1250, reason: 'R26 booking pinned',
    })
    expect(pinned.status).toBe(201)
    expect(pinned.body.currency).toBe(env.BASE_CURRENCY.toUpperCase())

    // Snapshot base currency wins over the base-currency default.
    const eurBooking = await mkBooking(1000, 'EUR')
    const madOnEur = await createApproval({
      subject: eurBooking._id.toString(), subjectType: 'booking',
      amount: 500, currency: 'MAD', reason: 'R26 mad-on-eur booking',
    })
    expect(madOnEur.status).toBe(400)

    const eurPinned = await createApproval({
      subject: eurBooking._id.toString(), subjectType: 'booking',
      amount: 500, reason: 'R26 eur booking pinned',
    })
    expect(eurPinned.status).toBe(201)
    expect(eurPinned.body.currency).toBe('EUR')
  })

  it('decide refuses object reason and garbage id with 400, storing nothing', async () => {
    const booking = await mkBooking(2000)
    const created = await createApproval({
      subject: booking._id.toString(), subjectType: 'booking',
      amount: 500, currency: 'MAD', reason: 'R26 decide typing',
    })
    expect(created.status).toBe(201)
    const approvalId = created.body._id

    const objectReason = await appRequest(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ decision: 'rejected', reason: { note: 'not a string' } })
    expect(objectReason.status).toBe(400)

    const garbageId = await appRequest(app)
      .post('/api/approvals/not-an-object-id/decide')
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ decision: 'rejected', reason: 'R26 garbage id' })
    expect(garbageId.status).toBe(400)

    const stillPending = await Approval.findById(approvalId).lean()
    expect(stillPending?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    expect(stillPending?.decisionReason).toBeUndefined()

    const decided = await appRequest(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ decision: 'rejected', reason: 'R26 typed reason' })
    expect(decided.status).toBe(200)
    expect(decided.body.decisionReason).toBe('R26 typed reason')
  })
})
