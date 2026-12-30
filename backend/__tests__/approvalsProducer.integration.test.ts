import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Invoice from '../src/models/Invoice'
import Approval from '../src/models/Approval'
import ContractCharge from '../src/models/ContractCharge'
import RentalPayment from '../src/models/RentalPayment'
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'
import AgencyMembership from '../src/models/AgencyMembership'
import Notification from '../src/models/Notification'
import AdminAccessLog from '../src/models/AdminAccessLog'
import { produceApprovalRequest } from '../src/utils/approvalProducer'
import { getCumulativeRefundTotal } from '../src/utils/ledger'

// GA-P1-APPROVALS-PRODUCER-02 — end-to-end proof of the approvals producer
// wiring decided in GA-P10-DECISIONS-01 (2026-11-05, decision pack section
// 1, all defaults approved by the owner):
//   1.1 triggers: invoice issued + contract charge created
//   1.2 threshold: requests only at or above 10,000 MAD
//   1.3 deciders: Owner + Manager (existing DecideInvoices permission)
//   1.4 single decider; requester never decides their own request
//   1.5 blocking at/above threshold; counter-agent CASH entries stay
//       pending until an accountant or above confirms them. Q15 (owner
//       decision 2026-11-21): the four-eyes rule for counter-agent
//       RENTAL payments is dropped â€” they post immediately; only an
//       approval-gated refund stays pending until approved + confirmed.
//   1.6 the Approval queue record is the single source of truth
// All fixtures are synthetic and removed by exact ID in afterAll
// (Approval records included — deleted through the model, as the API
// intentionally exposes no delete route).
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  invoices: [] as mongoose.Types.ObjectId[],
  charges: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
  cashSessions: [] as mongoose.Types.ObjectId[],
  cashMovements: [] as mongoose.Types.ObjectId[],
}

let supplierA: any
let supplierB: any
let adminUser: any
let tokenA = ''
let tokenB = ''
let adminToken = ''
let managerToken = ''
let accountantToken = ''
let counterToken = ''
let bookingBig: any
let bookingSmall: any
let bookingCashier: any

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `ga-q10-${label}-${suffix}@test.bookcars.ma`,
    fullName: `GA Q10 ${label}`,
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

const makeBooking = async (price: number, label: string) => {
  const value = await new LocationValue({ language: 'en', value: `GA Q10 ${label} ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: `GA Q10 Car ${label}`,
    supplier: supplierA._id,
    minimumAge: 21,
    locations: [location._id],
    dailyPrice: 100,
    deposit: 500,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1,
    cancellation: 0,
    amendments: 0,
    theftProtection: 0,
    collisionDamageWaiver: 0,
    fullInsurance: 0,
    additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi,
    multimedia: [],
    rating: 5,
  }).save()
  ids.cars.push(car._id)
  const driver = await makeUser(`driver-${label}`, bookcarsTypes.UserType.User)
  const booking = await new Booking({
    supplier: supplierA._id,
    car: car._id,
    driver: driver._id,
    pickupLocation: location._id,
    dropOffLocation: location._id,
    from: new Date(Date.now() + 2 * 86400000),
    to: new Date(Date.now() + 4 * 86400000),
    status: bookcarsTypes.BookingStatus.Reserved,
    price,
    cancellation: false,
    amendments: false,
    theftProtection: false,
    collisionDamageWaiver: false,
    fullInsurance: false,
    additionalDriver: false,
  }).save()
  ids.bookings.push(booking._id)
  return booking
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplierA = await makeUser('agency-a', bookcarsTypes.UserType.Supplier)
  supplierB = await makeUser('agency-b', bookcarsTypes.UserType.Supplier)
  adminUser = await makeUser('platform-admin', bookcarsTypes.UserType.Admin)
  const manager = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  const accountant = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  const counter = await makeStaff('counter', bookcarsTypes.AgencyRole.CounterAgent)
  tokenA = await authHelper.encryptJWT({ id: supplierA._id.toString() })
  tokenB = await authHelper.encryptJWT({ id: supplierB._id.toString() })
  adminToken = await authHelper.encryptJWT({ id: adminUser._id.toString() })
  managerToken = await authHelper.encryptJWT({ id: manager._id.toString() })
  accountantToken = await authHelper.encryptJWT({ id: accountant._id.toString() })
  counterToken = await authHelper.encryptJWT({ id: counter._id.toString() })
  bookingBig = await makeBooking(20000, 'big')
  bookingSmall = await makeBooking(500, 'small')
  bookingCashier = await makeBooking(1000, 'cashier')
})

afterAll(async () => {
  await Approval.deleteMany({ supplier: supplierA._id })
  await ContractCharge.deleteMany({ _id: { $in: ids.charges } })
  await Invoice.deleteMany({ _id: { $in: ids.invoices } })
  await RentalPayment.deleteMany({ _id: { $in: ids.payments } })
  await CashMovement.deleteMany({ _id: { $in: ids.cashMovements } })
  await CashSession.deleteMany({ _id: { $in: ids.cashSessions } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

const listApprovals = async (token: string) => {
  const res = await appRequest(app).get('/api/approvals').set(env.X_ACCESS_TOKEN, token)
  expect(res.status).toBe(200)
  return res.body.rows as any[]
}

describe('Approvals producer wiring (GA-P1-APPROVALS-PRODUCER-02)', () => {
  it('invoice issued at/above threshold produces a request; payments block until the request is approved', async () => {
    const created = await appRequest(app).post('/api/invoices').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: bookingBig._id.toString() })
    expect(created.status).toBe(201)
    const invoiceId = created.body._id
    ids.invoices.push(invoiceId)
    expect(created.body.total).toBe(20000)

    const issued = await appRequest(app).post(`/api/invoices/${invoiceId}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(issued.status).toBe(200)
    expect(issued.body.status).toBe(bookcarsTypes.InvoiceStatus.Issued)

    const list = await listApprovals(tokenA)
    const approval = list.find((row) => row.subject === invoiceId && row.subjectType === 'invoice')
    expect(approval).toBeTruthy()
    expect(approval.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    expect(approval.amount).toBe(20000)
    // Invoice.approvalDecision* stays unused (decision 1.6)
    const storedInvoice = await Invoice.findById(invoiceId)
    expect(storedInvoice?.approvalDecision).toBeFalsy()

    const payment = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({
        booking: bookingBig._id.toString(), date: new Date().toISOString(), amount: 15000,
        method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-inv-pay-${suffix}`,
      })
    expect(payment.status).toBe(201)
    ids.payments.push(payment.body._id)

    const blocked = await appRequest(app).post(`/api/invoices/${invoiceId}/payments`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ payment: payment.body._id })
    expect(blocked.status).toBe(409)

    const foreignDecide = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, tokenB)
      .send({ decision: 'approved', reason: 'foreign attempt' })
    expect(foreignDecide.status).toBe(404)

    // 2026-12-22 owner ruling: the owner may decide their own
    // request (a solo agency has no second person), with a reason,
    // stamped as self-approval. Manager/counter self-decide stays
    // refused (covered by the policy tests below).
    const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ decision: 'approved', reason: 'producer-02 owner approve' })
    expect(decided.status).toBe(200)
    expect(String(decided.body.decisionReason || '')).toContain('[Owner self-approval]')
    expect(decided.body.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    expect(decided.body.decidedBy).toBeTruthy()
    expect(decided.body.decidedAt).toBeTruthy()

    const linked = await appRequest(app).post(`/api/invoices/${invoiceId}/payments`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ payment: payment.body._id })
    expect(linked.status).toBe(200)
    expect(linked.body.paymentStatus).toBe('partial')
  })

  it('invoice below threshold produces no request and takes payments immediately', async () => {
    const created = await appRequest(app).post('/api/invoices').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: bookingSmall._id.toString() })
    expect(created.status).toBe(201)
    const invoiceId = created.body._id
    ids.invoices.push(invoiceId)

    const issued = await appRequest(app).post(`/api/invoices/${invoiceId}/issue`).set(env.X_ACCESS_TOKEN, tokenA).send({})
    expect(issued.status).toBe(200)

    const list = await listApprovals(tokenA)
    expect(list.some((row) => row.subject === invoiceId)).toBe(false)

    const payment = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({
        booking: bookingSmall._id.toString(), date: new Date().toISOString(), amount: 500,
        method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-small-pay-${suffix}`,
      })
    expect(payment.status).toBe(201)
    ids.payments.push(payment.body._id)

    // GA5: a rent payment posted after issue joins the invoice at once,
    // so the manual link is a duplicate and is refused (409) - the
    // below-threshold invoice still takes the payment immediately.
    const linked = await appRequest(app).post(`/api/invoices/${invoiceId}/payments`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ payment: payment.body._id })
    expect(linked.status).toBe(409)
    const listed = await appRequest(app).get('/api/invoices').set(env.X_ACCESS_TOKEN, tokenA)
    const row = (listed.body.rows as Array<{ _id: string; paidAmount: number; paymentStatus: string }>).find((inv) => inv._id === invoiceId)
    expect(row?.paidAmount).toBe(500)
    expect(row?.paymentStatus).toBe('paid')
  })

  it('contract charge at/above threshold produces a request; decisions mirror both ways', async () => {
    const charge = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ type: bookcarsTypes.ContractChargeType.Damage, reason: 'GA Q10 producer charge one', amount: 12000, currency: 'MAD' })
    expect(charge.status).toBe(201)
    ids.charges.push(charge.body._id)

    const list = await listApprovals(tokenA)
    const approval = list.find((row) => row.subject === charge.body._id && row.subjectType === 'contract-charge')
    expect(approval).toBeTruthy()
    expect(approval.status).toBe(bookcarsTypes.ApprovalDecision.Pending)

    // Decide in the domain workflow -> queue record mirrors the decision
    const decidedCharge = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges/${charge.body._id}/decide`)
      .set(env.X_ACCESS_TOKEN, managerToken).send({ decision: 'approved', note: 'domain decision' })
    expect(decidedCharge.status).toBe(200)
    const afterDomain = await listApprovals(tokenA)
    expect(afterDomain.find((row) => row._id === approval._id)?.status).toBe(bookcarsTypes.ApprovalDecision.Approved)

    // Decide in the queue -> domain record mirrors the decision
    const charge2 = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: 'GA Q10 producer charge two', amount: 13000, currency: 'MAD' })
    expect(charge2.status).toBe(201)
    ids.charges.push(charge2.body._id)
    const list2 = await listApprovals(tokenA)
    const approval2 = list2.find((row) => row.subject === charge2.body._id && row.subjectType === 'contract-charge')
    expect(approval2).toBeTruthy()
    const decidedQueue = await appRequest(app).post(`/api/approvals/${approval2._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'rejected', reason: 'queue decision' })
    expect(decidedQueue.status).toBe(200)
    const storedCharge = await ContractCharge.findById(charge2.body._id)
    expect(storedCharge?.status).toBe(bookcarsTypes.ApprovalDecision.Rejected)
    expect(storedCharge?.decidedBy).toBeTruthy()

    // Below-threshold charge produces no queue request
    const charge3 = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: 'GA Q10 small charge', amount: 250, currency: 'MAD' })
    expect(charge3.status).toBe(201)
    ids.charges.push(charge3.body._id)
    const list3 = await listApprovals(tokenA)
    expect(list3.some((row) => row.subject === charge3.body._id)).toBe(false)
  })

  it('counter-agent payment entries post immediately (Q15: four-eyes dropped); only approval-gated refunds stay pending', async () => {
    // Q15 (owner decision 2026-11-21): one person is good â€” a counter
    // agent's credit posts at once, no Confirm step.
    const counter = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, counterToken)
      .send({
        booking: bookingCashier._id.toString(), date: new Date().toISOString(), amount: 300,
        method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-counter-pay-${suffix}`,
      })
    expect(counter.status).toBe(201)
    expect(counter.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    ids.payments.push(counter.body._id)

    const full = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({
        booking: bookingCashier._id.toString(), date: new Date().toISOString(), amount: 700,
        method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-owner-pay-${suffix}`,
      })
    expect(full.status).toBe(201)
    expect(full.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    ids.payments.push(full.body._id)

    // The confirm flow now only exists for an approval-gated refund: a
    // manual refund at or above 10,000 MAD stays pending until its queue
    // request is approved, then an accountant confirms it. It runs on a
    // fresh booking: bookingBig already carries a 15000 rent payment
    // from the invoice test above, so only 5000 of rent remains there.
    const refundBooking = await makeBooking(20000, 'q15-refund')
    const funded = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({
        booking: refundBooking._id.toString(), date: new Date().toISOString(), amount: 15000,
        method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-big-fund-${suffix}`,
      })
    expect(funded.status).toBe(201)
    ids.payments.push(funded.body._id)

    const refund = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({
        booking: refundBooking._id.toString(), date: new Date().toISOString(), amount: 12000,
        method: bookcarsTypes.RentalPaymentMethod.Cash, direction: bookcarsTypes.RentalPaymentDirection.Debit,
        reason: 'GA Q10 big refund', idempotencyKey: `ga-q10-big-refund-${suffix}`,
      })
    expect(refund.status).toBe(201)
    expect(refund.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    ids.payments.push(refund.body._id)

    // Counter agents never confirm, not even other entries
    const selfConfirm = await appRequest(app).post(`/api/rental-payments/${refund.body._id}/confirm`).set(env.X_ACCESS_TOKEN, counterToken).send({})
    expect(selfConfirm.status).toBe(403)

    // Confirming before the approval lands refuses
    const earlyConfirm = await appRequest(app).post(`/api/rental-payments/${refund.body._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(earlyConfirm.status).toBe(409)
    expect(String(earlyConfirm.text)).toContain('pending')

    // Approve the queue request, then the accountant confirms it
    const list = await listApprovals(tokenA)
    const approval = list.find((row) => row.subject === refund.body._id && row.subjectType === 'rental-payment')
    expect(approval).toBeTruthy()
    const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'GA Q10 approve big refund' })
    expect(decided.status).toBe(200)

    const confirmed = await appRequest(app).post(`/api/rental-payments/${refund.body._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(confirmed.body.confirmedBy).toBeTruthy()
    expect(confirmed.body.confirmedAt).toBeTruthy()

    const reconfirm = await appRequest(app).post(`/api/rental-payments/${refund.body._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(reconfirm.status).toBe(409)
  })

  it('counter-agent cash entries stay pending and out of the balance until confirmed', async () => {
    const open = await appRequest(app).post('/api/cash/sessions').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ account: bookcarsTypes.CashAccountType.Cash, openingBalance: 1000 })
    expect(open.status).toBe(201)
    const sessionId = open.body._id
    ids.cashSessions.push(sessionId)

    const movement = await appRequest(app).post(`/api/cash/sessions/${sessionId}/movements`).set(env.X_ACCESS_TOKEN, counterToken)
      .send({
        date: new Date().toISOString(), direction: bookcarsTypes.CashMovementDirection.In, amount: 500,
        source: bookcarsTypes.CashMovementSource.Manual, idempotencyKey: `ga-q10-counter-cash-${suffix}`, reference: 'GA Q10 counter cash',
      })
    expect(movement.status).toBe(201)
    expect(movement.body.status).toBe('pending')
    ids.cashMovements.push(movement.body._id)

    // Close before confirmation: the pending-entries gate refuses a
    // bare close (acknowledgePending + carry reason required, the
    // cashController close gate); carried explicitly, the pending
    // entry stays out of the expected balance.
    const refused = await appRequest(app).post(`/api/cash/sessions/${sessionId}/close`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ countedClosingBalance: 1000 })
    expect(refused.status).toBe(409)
    const closed = await appRequest(app).post(`/api/cash/sessions/${sessionId}/close`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ countedClosingBalance: 1000, acknowledgePending: true, pendingCarryReason: 'Counter entry awaiting confirmation' })
    expect(closed.status).toBe(200)
    expect(closed.body.expectedClosingBalance).toBe(1000)
    expect(closed.body.discrepancy).toBe(0)

    // Second session: confirm first, then the entry counts
    const open2 = await appRequest(app).post('/api/cash/sessions').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ account: bookcarsTypes.CashAccountType.Bank, openingBalance: 1000 })
    expect(open2.status).toBe(201)
    const session2Id = open2.body._id
    ids.cashSessions.push(session2Id)

    const movement2 = await appRequest(app).post(`/api/cash/sessions/${session2Id}/movements`).set(env.X_ACCESS_TOKEN, counterToken)
      .send({
        date: new Date().toISOString(), direction: bookcarsTypes.CashMovementDirection.In, amount: 500,
        source: bookcarsTypes.CashMovementSource.Manual, idempotencyKey: `ga-q10-counter-cash2-${suffix}`, reference: 'GA Q10 counter cash 2',
      })
    expect(movement2.status).toBe(201)
    ids.cashMovements.push(movement2.body._id)

    const confirm = await appRequest(app).post(`/api/cash/sessions/${session2Id}/movements/${movement2.body._id}/confirm`).set(env.X_ACCESS_TOKEN, managerToken).send({})
    expect(confirm.status).toBe(200)
    expect(confirm.body.status).toBe('confirmed')
    expect(confirm.body.confirmedBy).toBeTruthy()

    const closed2 = await appRequest(app).post(`/api/cash/sessions/${session2Id}/close`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ countedClosingBalance: 1500 })
    expect(closed2.status).toBe(200)
    expect(closed2.body.expectedClosingBalance).toBe(1500)
    expect(closed2.body.discrepancy).toBe(0)
  })

  describe('Approvals policy defaults 2026-11-17 (GA-P10-DECISIONS-01 + owner approval)', () => {
    it('a charge requester cannot decide their own charge; another decider can', async () => {
      const charge = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges`).set(env.X_ACCESS_TOKEN, managerToken)
        .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: 'GA Q10 policy self-decide', amount: 11000, currency: 'MAD' })
      expect(charge.status).toBe(201)
      ids.charges.push(charge.body._id)

      // Self-decide as the same manager who created the charge -> 403
      const self = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges/${charge.body._id}/decide`)
        .set(env.X_ACCESS_TOKEN, managerToken).send({ decision: 'approved', note: 'self attempt' })
      expect(self.status).toBe(403)
      const stillPending = await ContractCharge.findById(charge.body._id)
      expect(stillPending?.status).toBe(bookcarsTypes.ApprovalDecision.Pending)

      // The Owner, a different decider, can decide it
      const decided = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges/${charge.body._id}/decide`)
        .set(env.X_ACCESS_TOKEN, tokenA).send({ decision: 'approved', note: 'owner decision' })
      expect(decided.status).toBe(200)
      expect(decided.body.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
    })

    it('a manual refund at/above 10,000 MAD stays pending until approved; the owner may self-approve (2026-12-22 ruling)', async () => {
      const booking = await makeBooking(20000, 'refund')
      const rent = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 20000, method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-refund-rent-${suffix}` })
      expect(rent.status).toBe(201)
      expect(rent.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
      ids.payments.push(rent.body._id)

      const refund = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 12000, direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: 'GA Q10 policy refund', idempotencyKey: `ga-q10-refund-debit-${suffix}` })
      expect(refund.status).toBe(201)
      expect(refund.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
      ids.payments.push(refund.body._id)

      const list = await listApprovals(tokenA)
      const approval = list.find((row) => row.subject === refund.body._id && row.subjectType === 'rental-payment')
      expect(approval).toBeTruthy()
      expect(approval.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
      expect(approval.amount).toBe(12000)

      const blocked = await appRequest(app).post(`/api/rental-payments/${refund.body._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
      expect(blocked.status).toBe(409)

      // 2026-12-22 owner ruling: tokenA is the agency owner (the
      // principal) - self-approval is allowed and stamped, a solo
      // agency has no second person. Manager self-approval stays
      // refused (charge test above).
      const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, tokenA)
        .send({ decision: 'approved', reason: 'owner self approve' })
      expect(decided.status).toBe(200)
      expect(decided.body.status).toBe(bookcarsTypes.ApprovalDecision.Approved)
      expect(decided.body.decisionReason).toContain('[Owner self-approval]')

      const confirmed = await appRequest(app).post(`/api/rental-payments/${refund.body._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
      expect(confirmed.status).toBe(200)
      expect(confirmed.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    })

    it('a manual refund below 10,000 MAD posts immediately with no queue request', async () => {
      const booking = await makeBooking(20000, 'refundsmall')
      const rent = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 20000, method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `ga-q10-refundsmall-rent-${suffix}` })
      expect(rent.status).toBe(201)
      ids.payments.push(rent.body._id)

      const refund = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 500, direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: 'GA Q10 small refund', idempotencyKey: `ga-q10-refundsmall-debit-${suffix}` })
      expect(refund.status).toBe(201)
      expect(refund.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
      ids.payments.push(refund.body._id)

      const list = await listApprovals(tokenA)
      expect(list.some((row) => row.subject === refund.body._id)).toBe(false)
    })

    it('a price reduction of 10,000 MAD or more needs approval before it can be saved', async () => {
      const booking = await makeBooking(20000, 'pricegate')
      const fetched = await appRequest(app).get(`/api/booking/${booking._id}/en`).set(env.X_ACCESS_TOKEN, tokenA)
      expect(fetched.status).toBe(200)
      // GET returns populated refs; the update endpoint expects ids, as
      // the admin client sends them - convert before resubmitting.
      const b = fetched.body
      const payload = {
        ...b,
        supplier: b.supplier._id, car: b.car._id, driver: b.driver._id,
        pickupLocation: b.pickupLocation._id, dropOffLocation: b.dropOffLocation._id,
        price: 8000,
      }

      const blocked = await appRequest(app).put('/api/update-booking').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ booking: payload })
      expect(blocked.status).toBe(409)

      const created = await appRequest(app).post('/api/approvals').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ supplier: supplierA._id.toString(), subject: booking._id.toString(), subjectType: 'booking', amount: 12000, currency: 'MAD', reason: 'GA Q10 policy price override' })
      expect(created.status).toBe(201)

      const decided = await appRequest(app).post(`/api/approvals/${created.body._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
        .send({ decision: 'approved', reason: 'policy price approve' })
      expect(decided.status).toBe(200)

      const updated = await appRequest(app).put('/api/update-booking').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ booking: payload })
      expect(updated.status).toBe(200)
      expect(updated.body.price).toBe(8000)
    })
  })
})

describe('R7-05 + R7-06 — approval-amount bypass and Void/Cancelled confirm guard', () => {
  const fundBooking = async (label: string, rent: number) => {
    const booking = await makeBooking(20000, label)
    const funded = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: rent, method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `r705-fund-${label}-${suffix}` })
    expect(funded.status).toBe(201)
    ids.payments.push(funded.body._id)
    return booking
  }
  const openRefund = async (booking: any, amount: number, key: string) => {
    const refund = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount, direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: `R7-05 ${key}`, idempotencyKey: key })
    expect(refund.status).toBe(201)
    expect(refund.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    ids.payments.push(refund.body._id)
    return refund.body
  }
  const approveFor = async (paymentId: string) => {
    const list = await listApprovals(tokenA)
    const approval = list.find((row) => row.subject === paymentId && row.subjectType === 'rental-payment')
    expect(approval).toBeTruthy()
    const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R7-05 approve' })
    expect(decided.status).toBe(200)
    return approval
  }

  it('R7-05 (a) approve 10,000, edit the amount to 50,000, confirm refuses and opens a top-up', async () => {
    const booking = await fundBooking('r705a', 20000)
    const refund = await openRefund(booking, 10000, `r705-refund-a-${suffix}`)
    await approveFor(refund._id)
    // The pre-fix edit path (update() now refuses this — see (b)):
    // simulate the edited amount directly, as the old code allowed.
    await RentalPayment.updateOne({ _id: refund._id }, { $set: { amount: 50000 } })
    const confirmed = await appRequest(app).post(`/api/rental-payments/${refund._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(confirmed.status).toBe(409)
    expect(String(confirmed.text)).toContain('insufficient')
    const list = await listApprovals(tokenA)
    const topUp = list.find((row) => row.subject === refund._id && row.subjectType === 'rental-payment' && row.status === bookcarsTypes.ApprovalDecision.Pending)
    expect(topUp).toBeTruthy()
    expect(topUp.amount).toBe(50000)
    const stored = await RentalPayment.findById(refund._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
  })

  it('R7-05 (b) editing the amount up while a request is pending or approved is refused; a decrease is allowed', async () => {
    const booking = await fundBooking('r705b', 20000)
    const refund = await openRefund(booking, 10000, `r705-refund-b-${suffix}`)
    // Pending request: increase refused (the cap passes — 15,000 fits
    // the 20,000 recorded — so the 409 is the approval guard, not the cap).
    const upPending = await appRequest(app).patch(`/api/rental-payments/${refund._id}`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ amount: 15000 })
    expect(upPending.status).toBe(409)
    // Approved request: increase still refused.
    await approveFor(refund._id)
    const upApproved = await appRequest(app).patch(`/api/rental-payments/${refund._id}`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ amount: 15000 })
    expect(upApproved.status).toBe(409)
    // Decrease stays allowed, and the smaller refund then confirms
    // without a gate (below threshold).
    const down = await appRequest(app).patch(`/api/rental-payments/${refund._id}`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ amount: 9000 })
    expect(down.status).toBe(200)
    expect(down.body.amount).toBe(9000)
    const confirmed = await appRequest(app).post(`/api/rental-payments/${refund._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
  })

  it('R7-06 (a) confirming a pending entry on a Void booking is refused and the entry stays Pending', async () => {
    const booking = await makeBooking(20000, 'r706-void')
    const entry = await RentalPayment.create({
      supplier: supplierA._id, booking: booking._id, date: new Date(), amount: 100,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Pending,
    })
    ids.payments.push(entry._id)
    // The pay-later hold expired: the sweeper voided the booking
    // after the entry was recorded.
    await Booking.updateOne({ _id: booking._id }, { $set: { status: bookcarsTypes.BookingStatus.Void } })
    const confirmed = await appRequest(app).post(`/api/rental-payments/${entry._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    // BOOKING_NOT_FOUND, as postWithinSession maps it (controller: 404).
    expect(confirmed.status).toBe(404)
    const stored = await RentalPayment.findById(entry._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
  })

  it('R7-06 (b) same for a staff-cancelled booking', async () => {
    const booking = await makeBooking(20000, 'r706-cancelled')
    const entry = await RentalPayment.create({
      supplier: supplierA._id, booking: booking._id, date: new Date(), amount: 100,
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent, direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Pending,
    })
    ids.payments.push(entry._id)
    await Booking.updateOne({ _id: booking._id }, { $set: { status: bookcarsTypes.BookingStatus.Cancelled } })
    const confirmed = await appRequest(app).post(`/api/rental-payments/${entry._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(confirmed.status).toBe(404)
    const stored = await RentalPayment.findById(entry._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
  })
})

describe('R8-06 — the 10,000 MAD refund threshold is read cumulatively', () => {
  // A large refund used to be structured into sub-threshold entries:
  // each debit was gated on its own amount only. The threshold now
  // reads the booking's cumulative refunds (Posted + Pending debits),
  // and the queue request carries the cumulative figure.
  const fundBooking = async (label: string, rent: number) => {
    const booking = await makeBooking(20000, label)
    const funded = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: rent, method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `r806-fund-${label}-${suffix}` })
    expect(funded.status).toBe(201)
    ids.payments.push(funded.body._id)
    return booking
  }
  const postDebit = async (booking: any, amount: number, keySuffix: string, label: string) => {
    const res = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount, direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: `R8-06 ${keySuffix}`, idempotencyKey: `r806-${label}-${keySuffix}-${suffix}` })
    expect(res.status).toBe(201)
    ids.payments.push(res.body._id)
    return res.body
  }
  const findRefundRequest = async (paymentId: string) => {
    const list = await listApprovals(tokenA)
    return list.find((row) => row.subject === paymentId && row.subjectType === 'rental-payment')
  }

  it('two 9,999 refunds: the first posts, the second stays Pending with a queue request for 19,998', async () => {
    const booking = await fundBooking('r806a', 20000)
    const first = await postDebit(booking, 9999, 'first', 'r806a')
    expect(first.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const second = await postDebit(booking, 9999, 'second', 'r806a')
    expect(second.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    const approval = await findRefundRequest(second._id)
    expect(approval).toBeTruthy()
    expect(approval.amount).toBe(19998)
    expect(approval.status).toBe(bookcarsTypes.ApprovalDecision.Pending)
    // Pre-fix this confirmed straight through: 9,999 alone is below
    // the threshold, so no gate was ever checked.
    const confirmed = await appRequest(app).post(`/api/rental-payments/${second._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(confirmed.status).toBe(409)
    expect(String(confirmed.text)).toContain('pending')
  })

  it('approving the cumulative 19,998 lets the second refund confirm', async () => {
    const booking = await fundBooking('r806b', 20000)
    const first = await postDebit(booking, 9999, 'first', 'r806b')
    expect(first.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const second = await postDebit(booking, 9999, 'second', 'r806b')
    expect(second.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    const approval = await findRefundRequest(second._id)
    expect(approval).toBeTruthy()
    expect(approval.amount).toBe(19998)
    const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R8-06 approve cumulative' })
    expect(decided.status).toBe(200)
    const confirmed = await appRequest(app).post(`/api/rental-payments/${second._id}/confirm`).set(env.X_ACCESS_TOKEN, accountantToken).send({})
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    const debits = await RentalPayment.find({ booking: booking._id, direction: bookcarsTypes.RentalPaymentDirection.Debit }).lean()
    expect(debits).toHaveLength(2)
    expect(debits.every((row) => row.status === bookcarsTypes.RentalPaymentStatus.Posted)).toBe(true)
  })

  it('a single 10,000 refund is still gated (control)', async () => {
    const booking = await fundBooking('r806c', 20000)
    const refund = await postDebit(booking, 10000, 'single', 'r806c')
    expect(refund.status).toBe(bookcarsTypes.RentalPaymentStatus.Pending)
    const approval = await findRefundRequest(refund._id)
    expect(approval).toBeTruthy()
    expect(approval.amount).toBe(10000)
  })
})

describe('R8-07 — price reductions are measured against a fixed original-price baseline', () => {
  // A large discount used to be structured as several small ones:
  // each reduction was measured from the current (already
  // discounted) price. The reduction is now cumulative from the
  // booking's original price, captured lazily on the first edit.
  const toUpdatePayload = async (bookingId: mongoose.Types.ObjectId, price: number) => {
    const fetched = await appRequest(app).get(`/api/booking/${bookingId.toString()}/en`).set(env.X_ACCESS_TOKEN, tokenA)
    expect(fetched.status).toBe(200)
    const b = fetched.body
    return {
      ...b,
      supplier: b.supplier._id, car: b.car._id, driver: b.driver._id,
      pickupLocation: b.pickupLocation._id, dropOffLocation: b.dropOffLocation._id,
      price,
    }
  }
  const putPrice = async (bookingId: mongoose.Types.ObjectId, price: number) =>
    appRequest(app).put('/api/update-booking').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: await toUpdatePayload(bookingId, price) })

  it('30,000 to 21,000 is allowed and captures the baseline; to 12,000 needs the cumulative 18,000 approved', async () => {
    const booking = await makeBooking(30000, 'r807a')
    const first = await putPrice(booking._id, 21000)
    expect(first.status).toBe(200)
    expect(first.body.price).toBe(21000)
    const storedAfterFirst = await Booking.findById(booking._id).lean()
    expect(storedAfterFirst?.originalPrice).toBe(30000)
    // Second step alone is 9,000 — below the threshold — but the
    // cumulative reduction from the 30,000 baseline is 18,000.
    const blocked = await putPrice(booking._id, 12000)
    expect(blocked.status).toBe(409)
    const created = await appRequest(app).post('/api/approvals').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ supplier: supplierA._id.toString(), subject: booking._id.toString(), subjectType: 'booking', amount: 18000, currency: 'MAD', reason: 'R8-07 cumulative price reduction' })
    expect(created.status).toBe(201)
    const decided = await appRequest(app).post(`/api/approvals/${created.body._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R8-07 approve cumulative' })
    expect(decided.status).toBe(200)
    const updated = await putPrice(booking._id, 12000)
    expect(updated.status).toBe(200)
    expect(updated.body.price).toBe(12000)
    const stored = await Booking.findById(booking._id).lean()
    expect(stored?.originalPrice).toBe(30000)
    expect(stored?.price).toBe(12000)
  })
})

describe('R8-25 — deciding a charge via the approvals queue refreshes the booking status', () => {
  // decideCharge runs refreshBookingPaymentStatus after an approval
  // (Paid falls back to Deposit when the charge creates an
  // outstanding balance); the queue decide endpoint synced the charge
  // record but never ran the refresh, so the Paid label went stale
  // until some other refresh ran.
  const makePaidBooking = async (label: string) => {
    const booking = await makeBooking(1000, label)
    const funded = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 1000, method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `r825-fund-${label}-${suffix}` })
    expect(funded.status).toBe(201)
    ids.payments.push(funded.body._id)
    // R15-B5: the snapshot-less fixture owes the car deposit (500)
    // clamped to 1,500; record it so the Deposit downgrade landing
    // is earned (R13-PAY-04: deposit-unpaid falls back to Pending).
    const deposit = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({
        booking: booking._id.toString(), date: new Date().toISOString(), amount: 1500,
        method: bookcarsTypes.RentalPaymentMethod.Cash,
        purpose: bookcarsTypes.RentalPaymentPurpose.Deposit,
        idempotencyKey: `r825-deposit-${label}-${suffix}`,
      })
    expect(deposit.status).toBe(201)
    ids.payments.push(deposit.body._id)
    const stored = await Booking.findById(booking._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.BookingStatus.Paid)
    return booking
  }
  const createCharge = async (booking: any, label: string) => {
    const charge = await appRequest(app).post(`/api/contract-operations/${booking._id}/charges`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: `R8-25 ${label}`, amount: 12000, currency: 'MAD' })
    expect(charge.status).toBe(201)
    ids.charges.push(charge.body._id)
    const approval = (await listApprovals(tokenA)).find((row) => row.subject === charge.body._id && row.subjectType === 'contract-charge')
    expect(approval).toBeTruthy()
    return { charge: charge.body, approval }
  }

  it('approve a charge via the queue → booking status falls back to Deposit', async () => {
    const booking = await makePaidBooking('r825-approve')
    const { approval } = await createCharge(booking, 'approve')
    const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R8-25 queue approval' })
    expect(decided.status).toBe(200)
    const stored = await Booking.findById(booking._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.BookingStatus.Deposit)
  })

  it('reject a charge via the queue → booking status unchanged', async () => {
    const booking = await makePaidBooking('r825-reject')
    const { approval } = await createCharge(booking, 'reject')
    const decided = await appRequest(app).post(`/api/approvals/${approval._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'rejected', reason: 'R8-25 queue rejection' })
    expect(decided.status).toBe(200)
    const stored = await Booking.findById(booking._id).lean()
    expect(stored?.status).toBe(bookcarsTypes.BookingStatus.Paid)
  })
})

describe('R8-38 — a manual approval request needs a positive amount', () => {
  it('create with amount 0 or negative is refused 400; a positive amount still creates', async () => {
    const booking = await makeBooking(500, 'r838')
    const base = {
      supplier: supplierA._id.toString(), subject: booking._id.toString(), subjectType: 'booking',
      currency: 'MAD', reason: 'R8-38 amount validation',
    }
    for (const amount of [0, -5]) {
      const refused = await appRequest(app).post('/api/approvals').set(env.X_ACCESS_TOKEN, tokenA)
        .send({ ...base, amount })
      expect(refused.status).toBe(400)
    }
    const created = await appRequest(app).post('/api/approvals').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ ...base, amount: 100 })
    expect(created.status).toBe(201)
  })
})

describe('R13-ADM-01 — the approval threshold is currency-aware', () => {
  // Same fund-via-API shape as the R8-06 block: a 20,000 MAD rent credit
  // funds the booking, so manual debits pass the ledger's recorded-total
  // check and only the approval gate is under test.
  const fundBooking = async (label: string, rent: number) => {
    const booking = await makeBooking(20000, label)
    const funded = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: rent, method: bookcarsTypes.RentalPaymentMethod.Cash, idempotencyKey: `r13adm-fund-${label}-${suffix}` })
    expect(funded.status).toBe(201)
    ids.payments.push(funded.body._id)
    return booking
  }

  it('a €9,500 manual refund with no rate is refused 400 and records nothing', async () => {
    // The fix refuses foreign-currency manual payments in create(),
    // before the gate — so a foreign amount can never be compared raw
    // against the MAD threshold. (Pre-fix the same 400 came from
    // postRentalPayment's INVALID_CURRENCY, after the gate had already
    // read the raw figure; the contract — refused, nothing recorded,
    // no queue request — is unchanged.)
    const booking = await fundBooking('r13adm-a', 20000)
    const res = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 9500, currency: 'EUR', direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: 'R13-ADM-01 EUR refund', idempotencyKey: `r13adm-a-${suffix}` })
    expect(res.status).toBe(400)
    expect(await RentalPayment.countDocuments({ booking: booking._id, direction: bookcarsTypes.RentalPaymentDirection.Debit })).toBe(0)
  })

  it('mixed-currency cumulative refunds convert per leg: €5,000 + 5,000 MAD does not trip the gate', async () => {
    const booking = await fundBooking('r13adm-b', 20000)
    // Legacy EUR debit leg, inserted directly (postRentalPayment only
    // accepts base-currency rows): €5,000 at 10.8 EUR/MAD is ~463 MAD,
    // not 5,000 MAD.
    const eurLeg = await RentalPayment.create({
      supplier: supplierA._id, booking: booking._id, date: new Date(),
      amount: 5000, currency: 'EUR', fxRate: 10.8,
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Debit,
      source: bookcarsTypes.RentalPaymentSource.Adjustment,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
      idempotencyKey: `r13adm-b-eur-${suffix}`,
      actor: supplierA._id, note: 'R13-ADM-01 legacy EUR leg',
    })
    ids.payments.push(eurLeg._id)
    expect(await getCumulativeRefundTotal(booking._id)).toBeCloseTo(462.96, 2)
    // A 5,000 MAD debit: the raw sum would read 10,000 and gate it; the
    // converted total is ~5,463, so it posts immediately.
    const mad = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 5000, direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: 'R13-ADM-01 MAD leg', idempotencyKey: `r13adm-b-mad-${suffix}` })
    expect(mad.status).toBe(201)
    ids.payments.push(mad.body._id)
    expect(mad.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
    expect(await getCumulativeRefundTotal(booking._id)).toBeCloseTo(5462.96, 2)
    // A further 4,000 MAD debit stays below the threshold too.
    const more = await appRequest(app).post('/api/rental-payments').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ booking: booking._id.toString(), date: new Date().toISOString(), amount: 4000, direction: bookcarsTypes.RentalPaymentDirection.Debit, method: bookcarsTypes.RentalPaymentMethod.Cash, reason: 'R13-ADM-01 MAD leg 2', idempotencyKey: `r13adm-b-mad2-${suffix}` })
    expect(more.status).toBe(201)
    expect(more.body.status).toBe(bookcarsTypes.RentalPaymentStatus.Posted)
  })

  it('reversing a €9,500 credit with no rate needs approval (fail closed), not a raw comparison', async () => {
    // Pre-fix the gate read 9,500 raw (< 10,000) and the reversal went
    // straight through; now the unconvertible leg fails closed and a
    // MAD-denominated queue request is opened instead.
    const booking = await fundBooking('r13adm-c', 20000)
    const eurCredit = await RentalPayment.create({
      supplier: supplierA._id, booking: booking._id, date: new Date(),
      amount: 9500, currency: 'EUR',
      method: bookcarsTypes.RentalPaymentMethod.Cash,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
      idempotencyKey: `r13adm-c-eur-${suffix}`,
      actor: supplierA._id, note: 'R13-ADM-01 EUR credit, no rate',
    })
    ids.payments.push(eurCredit._id)
    const res = await appRequest(app).post(`/api/rental-payments/${eurCredit._id.toString()}/reverse`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ idempotencyKey: `r13adm-c-rev-${suffix}`, note: 'R13-ADM-01 reverse EUR' })
    expect(res.status).toBe(409)
    expect(String(res.text)).toContain('approval request')
    const stored = await Approval.findOne({ subject: eurCredit._id.toString(), subjectType: 'rental-payment' }).lean()
    expect(stored).toBeTruthy()
    expect(stored!.currency).toBe('MAD')
    // Unconvertible by design: the request carries +Infinity, so the
    // gate can never read it as below the threshold.
    expect(stored!.amount).toBe(Number.POSITIVE_INFINITY)
    expect(await RentalPayment.countDocuments({ reversedFrom: eurCredit._id })).toBe(0)
  })

  it('a EUR contract charge still 400s (base-currency rule preserved)', async () => {
    const booking = await makeBooking(1000, 'r13adm-d')
    const res = await appRequest(app).post(`/api/contract-operations/${booking._id}/charges`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: 'R13-ADM-01 EUR charge', amount: 100, currency: 'EUR' })
    expect(res.status).toBe(400)
  })
})

describe('R13-ADM-02/03/04 — approval decisions: audit, reason split, notifications', () => {
  const createManual = async (reason: string) => {
    const res = await appRequest(app).post('/api/approvals').set(env.X_ACCESS_TOKEN, tokenA)
      .send({ supplier: supplierA._id.toString(), subject: bookingBig._id.toString(), subjectType: 'booking', amount: 15000, currency: 'MAD', reason })
    expect(res.status).toBe(201)
    return res.body as any
  }

  it('ADM-03: queue decide keeps the request reason and records the decision reason; an empty decide leaves decisionReason undefined', async () => {
    const created = await createManual('R13 ADM-03 request reason')
    const decided = await appRequest(app).post(`/api/approvals/${created._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R13 ADM-03 decision note' })
    expect(decided.status).toBe(200)
    const stored = await Approval.findById(created._id).lean()
    expect(stored?.reason).toBe('R13 ADM-03 request reason')
    expect(stored?.decisionReason).toBe('R13 ADM-03 decision note')

    const created2 = await createManual('R13 ADM-03 second request')
    const decided2 = await appRequest(app).post(`/api/approvals/${created2._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'rejected' })
    expect(decided2.status).toBe(200)
    const stored2 = await Approval.findById(created2._id).lean()
    expect(stored2?.reason).toBe('R13 ADM-03 second request')
    expect(stored2?.decisionReason).toBeUndefined()
  })

  it('ADM-03 (mirror): deciding a charge in the domain workflow keeps the request reason and records the decision reason', async () => {
    const charge = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges`).set(env.X_ACCESS_TOKEN, tokenA)
      .send({ type: bookcarsTypes.ContractChargeType.Fee, reason: 'R13 ADM-03 mirror request', amount: 11000, currency: 'MAD' })
    expect(charge.status).toBe(201)
    ids.charges.push(charge.body._id)
    const decided = await appRequest(app).post(`/api/contract-operations/${bookingBig._id}/charges/${charge.body._id}/decide`)
      .set(env.X_ACCESS_TOKEN, managerToken).send({ decision: 'approved', note: 'R13 ADM-03 mirror decision' })
    expect(decided.status).toBe(200)
    const stored = await Approval.findOne({ subject: charge.body._id, subjectType: 'contract-charge' }).lean()
    expect(stored?.reason).toContain('R13 ADM-03 mirror request')
    expect(stored?.decisionReason).toBe('R13 ADM-03 mirror decision')
    const storedCharge = await ContractCharge.findById(charge.body._id).lean()
    expect(storedCharge?.decisionNote).toBe('R13 ADM-03 mirror decision')
  })

  it('ADM-02: a platform-admin decide leaves an AdminAccessLog row; a manager decide leaves none', async () => {
    const beforeCount = await AdminAccessLog.countDocuments({ action: 'approval:decide' })
    const created = await createManual('R13 ADM-02 manager-decided request')
    const decided = await appRequest(app).post(`/api/approvals/${created._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R13 ADM-02 manager decision' })
    expect(decided.status).toBe(200)
    expect(await AdminAccessLog.countDocuments({ action: 'approval:decide' })).toBe(beforeCount)

    const created2 = await createManual('R13 ADM-02 admin-decided request')
    const decided2 = await appRequest(app).post(`/api/approvals/${created2._id}/decide`).set(env.X_ACCESS_TOKEN, adminToken)
      .send({ decision: 'rejected', reason: 'R13 ADM-02 admin decision' })
    expect(decided2.status).toBe(200)
    const row = await AdminAccessLog.findOne({ actor: adminUser._id, action: 'approval:decide', agency: supplierA._id }).lean()
    expect(row).toBeTruthy()
    expect(row?.method).toBe('POST')
  })

  it('ADM-04: produce notifies Owner/Manager once; decide notifies the requester; idempotent re-produce notifies nobody again', async () => {
    const subject = new mongoose.Types.ObjectId().toString()
    const created = await produceApprovalRequest({
      supplier: supplierA._id,
      subjectType: 'booking',
      subject,
      amount: 12000,
      currency: 'MAD',
      requestedBy: supplierA._id,
      reason: 'R13 ADM-04 produce',
    })
    const createdNotes = await Notification.find({ subjectType: 'approval', subjectId: created._id.toString() }).lean()
    // R24 (gap-hunt #1): Owner (supplierA) + Manager ONLY. The accountant
    // and counter staff who used to receive the amount + reason no
    // longer resolve as approval recipients.
    expect(createdNotes.length).toBe(2)
    expect(createdNotes.map((n) => n.user.toString())).toContain(supplierA._id.toString())
    expect(createdNotes[0].message).toContain('Approval requested')
    expect(createdNotes[0].message).toContain('12,000.00 MAD')

    const again = await produceApprovalRequest({
      supplier: supplierA._id,
      subjectType: 'booking',
      subject,
      amount: 12000,
      currency: 'MAD',
      requestedBy: supplierA._id,
      reason: 'R13 ADM-04 produce',
    })
    expect(again._id.toString()).toBe(created._id.toString())
    const afterReproduce = await Notification.find({ subjectType: 'approval', subjectId: created._id.toString() }).lean()
    expect(afterReproduce.length).toBe(2)

    // Decide as a non-requester: the requester (supplierA) is notified
    // of the decision; the deciders are not notified again.
    const decided = await appRequest(app).post(`/api/approvals/${created._id}/decide`).set(env.X_ACCESS_TOKEN, managerToken)
      .send({ decision: 'approved', reason: 'R13 ADM-04 decision note' })
    expect(decided.status).toBe(200)
    const requesterNotes = await Notification.find({ user: supplierA._id, subjectType: 'approval', subjectId: created._id.toString() }).lean()
    expect(requesterNotes.length).toBe(2)
    expect(requesterNotes[1].message).toContain('approved')
    expect(requesterNotes[1].message).toContain('R13 ADM-04 decision note')
    const totalNotes = await Notification.find({ subjectType: 'approval', subjectId: created._id.toString() }).lean()
    expect(totalNotes.length).toBe(3)
  })
})
