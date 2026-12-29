import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as types from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import RentalPayment from '../src/models/RentalPayment'
import CashSession from '../src/models/CashSession'
import CashMovement from '../src/models/CashMovement'

// 25 Dec 2026 (cash409) — CashJournal Link tap 409'd on rows the journal
// itself listed as unlinked, and refresh never removed them:
//  1. a payment dated >24h before the viewed session opened (the normal
//     repair case: posted while no session was open, session opened days
//     later) hit the ledger util's AUTO-link date guard even though the
//     operator explicitly named the target session;
//  2. a legacy missing/null-status row passed the controller's
//     isPostedStatus check (22 Dec fix) but the util still required
//     status === Posted exactly;
//  3. a legacy missing-currency row was listed for the viewed session but
//     the util treated missing as a currency mismatch;
//  4. a Charge-purpose credit (held-deposit reclassification, never drawer
//     money) was listed as unlinked although it can never link.
// The fix: named-session repair links bypass the auto-link date guard,
// the util shares isPostedStatus + missing-currency tolerance with the
// controller/list, Charge rows leave the unlinked lists, and a direct
// Charge link 409s with the real reason. Genuine conflicts (already
// linked to a different session, currency mismatch, closed session)
// keep their existing refusals — covered by cashLedgerF6/gh33.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const day = 86400000
let supplier: env.User
let ownerToken: string
let booking: env.Booking
const ids: mongoose.Types.ObjectId[] = []

const get = (url: string) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, ownerToken)
const post = (url: string, body: unknown) => appRequest(app).post(url).set(env.X_ACCESS_TOKEN, ownerToken).send(body as object)

const makePayment = async (overrides: Record<string, unknown>) => {
  const payment = await new RentalPayment({
    supplier: supplier._id, booking: booking._id, date: new Date(), amount: 40,
    currency: env.BASE_CURRENCY, method: types.RentalPaymentMethod.Cash,
    purpose: types.RentalPaymentPurpose.Rent, direction: types.RentalPaymentDirection.Credit,
    source: types.RentalPaymentSource.Manual, status: types.RentalPaymentStatus.Posted,
    idempotencyKey: `cash409-${suffix}-${Math.random().toString(36).slice(2, 8)}`,
    ...overrides,
  }).save()
  ids.push(payment._id)
  return payment
}

const openSession = async (account: types.CashAccountType) => {
  const session = await new CashSession({
    supplier: supplier._id, account, currency: env.BASE_CURRENCY,
    openedAt: new Date(), openedBy: supplier._id, openingBalance: 0,
    status: types.CashSessionStatus.Open,
  }).save()
  ids.push(session._id)
  return session
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await new User({
    email: `cash409-${suffix}@test.bookcars.ma`, fullName: 'Cash409 Fixture', language: 'en',
    type: types.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  }).save()
  ids.push(supplier._id)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  const car = await new Car({
    name: 'Cash409 car', supplier: supplier._id, minimumAge: 21,
    locations: [new mongoose.Types.ObjectId()], dailyPrice: 100, deposit: 0,
    available: true, type: types.CarType.Diesel, gearbox: types.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: types.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: types.CarRange.Midi, multimedia: [], rating: 5,
  }).save()
  ids.push(car._id)
  booking = await new Booking({
    supplier: supplier._id, car: car._id, driver: new mongoose.Types.ObjectId(),
    pickupLocation: new mongoose.Types.ObjectId(), dropOffLocation: new mongoose.Types.ObjectId(),
    from: new Date(Date.now() - day), to: new Date(Date.now() + day),
    status: types.BookingStatus.Reserved, price: 500, lifecycle: types.ContractLifecycle.Confirmed,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false, additionalDriver: false,
  }).save()
  ids.push(booking._id)
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await RentalPayment.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Booking.deleteMany({ _id: { $in: ids } })
  await Car.deleteMany({ _id: { $in: ids } })
  await User.deleteMany({ _id: { $in: ids } })
  await databaseHelper.close()
})

describe('cash409 — manual repair link of listed unlinked payments', () => {
  it('links a payment dated days before the session opened, legacy status/currency rows, and keeps Charge out of the list', async () => {
    const session = await openSession(types.CashAccountType.Cash)
    const old = await makePayment({ date: new Date(Date.now() - 5 * day) })
    const legacyStatus = await makePayment({ date: new Date(Date.now() - 3 * day) })
    await RentalPayment.collection.updateOne({ _id: legacyStatus._id }, { $unset: { status: '' } })
    const legacyCurrency = await makePayment({ date: new Date(Date.now() - 2 * day) })
    await RentalPayment.collection.updateOne({ _id: legacyCurrency._id }, { $unset: { currency: '' } })
    const charge = await makePayment({ purpose: types.RentalPaymentPurpose.Charge })

    const journal = await get(`/api/cash/journal?sessionId=${session._id.toString()}`)
    expect(journal.status).toBe(200)
    const unlinkedIds = (journal.body.unlinkedCashPayments as Array<{ id: string }>).map((row) => row.id)
    expect(unlinkedIds).toContain(old._id.toString())
    expect(unlinkedIds).toContain(legacyStatus._id.toString())
    expect(unlinkedIds).toContain(legacyCurrency._id.toString())
    expect(unlinkedIds).not.toContain(charge._id.toString())

    for (const payment of [old, legacyStatus, legacyCurrency]) {
      const linked = await post(`/api/rental-payments/${payment._id.toString()}/link-cash-session`, { cashSessionId: session._id.toString() })
      expect(linked.status).toBe(200)
      expect(linked.body.movement.session).toBe(session._id.toString())
      // Same-session relink stays idempotent 200 (R7-03), never a 409.
      const again = await post(`/api/rental-payments/${payment._id.toString()}/link-cash-session`, { cashSessionId: session._id.toString() })
      expect(again.status).toBe(200)
    }

    const chargeLink = await post(`/api/rental-payments/${charge._id.toString()}/link-cash-session`, { cashSessionId: session._id.toString() })
    expect(chargeLink.status).toBe(409)
    expect(String(chargeLink.text).toLowerCase()).toContain('charge settlement')
  })

  it('bank mirror: links an old bank-transfer payment into the named bank session', async () => {
    const session = await openSession(types.CashAccountType.Bank)
    const old = await makePayment({
      date: new Date(Date.now() - 4 * day),
      method: types.RentalPaymentMethod.BankTransfer,
    })
    const linked = await post(`/api/rental-payments/${old._id.toString()}/link-bank-session`, { bankSessionId: session._id.toString() })
    expect(linked.status).toBe(200)
    expect(linked.body.movement.session).toBe(session._id.toString())
  })
})
