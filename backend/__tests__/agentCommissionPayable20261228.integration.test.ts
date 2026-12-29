import 'dotenv/config'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Agent from '../src/models/Agent'
import AgentSettlement from '../src/models/AgentSettlement'
import RentalPayment from '../src/models/RentalPayment'
import { fifoBookingRefs, getAgentFigures } from '../src/utils/agentCommission'
import * as agentController from '../src/controllers/agentController'

// Round 2 Money B1 (28 Dec 2026, hard-questions §4) — commission accrues
// on booking but is PAYABLE only in proportion to rent collected.
// Unpaid/Pending/Draft = 0 payable, partial payment = partial unlock,
// paid in full = full, refund/cancel/no-show/early-return re-rate, and
// settle validates against payable (FIFO over payable bookings only).
// Deposit/charge legs never unlock; trashed bookings count nowhere;
// legacy settled history is preserved (negative due = clawback).

const DAY = 86400000
const rand = () => Math.random().toString(36).slice(2)

const fixtureIds: Record<string, mongoose.Types.ObjectId[]> = {
  users: [], cars: [], locations: [], locationValues: [], bookings: [], agents: [], payments: [], settlements: [],
}

let supplierId: string
let driverId: mongoose.Types.ObjectId
let carId: mongoose.Types.ObjectId
let locationId: mongoose.Types.ObjectId

const makeAgent = async (name: string) => {
  const agent = await Agent.create({
    supplier: supplierId, name, type: bookcarsTypes.AgentType.Other,
    commissionMode: bookcarsTypes.CommissionMode.Percent, commissionValue: 10, active: true,
  })
  fixtureIds.agents.push(agent._id)
  return agent
}

// Default booking: 2 days, rentalTotal 1000, 10% commission snapshot 100.
const makeBooking = async (agentId: mongoose.Types.ObjectId, overrides: Record<string, unknown> = {}) => {
  const now = Date.now()
  const booking = await Booking.create({
    supplier: supplierId, car: carId, driver: driverId,
    pickupLocation: locationId, dropOffLocation: locationId,
    from: new Date(now - 5 * DAY),
    to: new Date(now - 3 * DAY),
    status: bookcarsTypes.BookingStatus.Reserved,
    lifecycle: bookcarsTypes.ContractLifecycle.Confirmed,
    price: 1000,
    cancellation: true,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal: 1000, depositAmount: 1000,
      amountDueNow: 1000, amountDueNowInPaymentCurrency: 1000,
      quotedAt: new Date(),
    },
    agent: { agent: agentId, mode: bookcarsTypes.CommissionMode.Percent, value: 10, amount: 100 },
    ...overrides,
  } as any)
  fixtureIds.bookings.push(booking._id)
  return booking
}

const pay = async (
  bookingId: mongoose.Types.ObjectId,
  amount: number,
  purpose: bookcarsTypes.RentalPaymentPurpose = bookcarsTypes.RentalPaymentPurpose.Rent,
  direction: bookcarsTypes.RentalPaymentDirection = bookcarsTypes.RentalPaymentDirection.Credit,
) => {
  const payment = await RentalPayment.create({
    supplier: supplierId, booking: bookingId, date: new Date(), amount,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    purpose, direction,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  fixtureIds.payments.push(payment._id)
  return payment
}

const settleCall = async (agentId: string, amount: number) => {
  const req: any = {
    params: { id: agentId },
    body: { amount, method: bookcarsTypes.AgentSettlementMethod.BankTransfer },
    query: {},
    user: { _id: supplierId, type: bookcarsTypes.UserType.Supplier },
  }
  const res: any = {
    statusCode: 0, body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this },
    send(body: unknown) { this.body = body; return this },
    json(body: unknown) { this.body = body; return this },
    sendStatus(code: number) { this.statusCode = code; return this },
  }
  await agentController.settle(req, res)
  return res
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const supplier = await User.create({
    email: `b1-supplier-${rand()}@test.bookcars.ma`, fullName: 'B1 Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  supplierId = supplier._id.toString()
  fixtureIds.users.push(supplier._id)
  const driver = await User.create({
    email: `b1-driver-${rand()}@test.bookcars.ma`, fullName: 'B1 Driver',
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })
  driverId = driver._id
  fixtureIds.users.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: 'B1 Tangier' })
  fixtureIds.locationValues.push(valueEn._id)
  const location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [valueEn._id] })
  fixtureIds.locations.push(location._id)
  locationId = location._id
  const car = await Car.create({
    name: 'B1 car', supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 500, deposit: 1000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureIds.cars.push(car._id)
  carId = car._id
})

afterAll(async () => {
  await RentalPayment.deleteMany({ _id: { $in: fixtureIds.payments } })
  await AgentSettlement.deleteMany({ _id: { $in: fixtureIds.settlements } })
  await Booking.deleteMany({ _id: { $in: fixtureIds.bookings } })
  await Agent.deleteMany({ _id: { $in: fixtureIds.agents } })
  await Car.deleteMany({ _id: { $in: fixtureIds.cars } })
  await Location.deleteMany({ _id: { $in: fixtureIds.locations } })
  await LocationValue.deleteMany({ _id: { $in: fixtureIds.locationValues } })
  await User.deleteMany({ _id: { $in: fixtureIds.users } })
  await databaseHelper.close()
})

describe('commission payable-on-collected (Round 2 Money B1)', () => {
  test('unpaid Pending booking: accrued 100, payable 0, due 0; deposit/charge legs never unlock', async () => {
    const agent = await makeAgent('B1 unpaid')
    const booking = await makeBooking(agent._id, { status: bookcarsTypes.BookingStatus.Pending })
    await pay(booking._id, 1000, bookcarsTypes.RentalPaymentPurpose.Deposit)
    await pay(booking._id, 200, bookcarsTypes.RentalPaymentPurpose.ChargeCash)
    const figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.accrued).toBe(100)
    expect(figures.gross).toBe(100)
    expect(figures.payable).toBe(0)
    expect(figures.due).toBe(0)
    expect(figures.rentalBrought).toBe(1000)
  })

  test('partial payment unlocks proportionally, full payment unlocks all', async () => {
    const agent = await makeAgent('B1 partial')
    const booking = await makeBooking(agent._id)
    await pay(booking._id, 500)
    let figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.accrued).toBe(100)
    expect(figures.payable).toBe(50)
    expect(figures.due).toBe(50)
    await pay(booking._id, 500)
    figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.payable).toBe(100)
    expect(figures.due).toBe(100)
  })

  test('refund claws back unsettled payable proportionally', async () => {
    const agent = await makeAgent('B1 refund')
    const booking = await makeBooking(agent._id)
    await pay(booking._id, 1000)
    expect((await getAgentFigures(supplierId, agent._id)).payable).toBe(100)
    await pay(booking._id, 400, bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentDirection.Debit)
    const figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.accrued).toBe(100)
    expect(figures.payable).toBe(60)
    expect(figures.due).toBe(60)
  })

  test('settle above payable is refused and records nothing; settle at payable succeeds FIFO over payable only', async () => {
    const agent = await makeAgent('B1 settle')
    const unpaid = await makeBooking(agent._id, { status: bookcarsTypes.BookingStatus.Pending })
    const halfPaid = await makeBooking(agent._id)
    await pay(halfPaid._id, 500)
    // Accrued 200 but payable only 50: settling 100 (the old due) refuses.
    const refused = await settleCall(agent._id.toString(), 100)
    expect(refused.statusCode).toBe(400)
    expect(String(refused.body)).toContain('payable')
    expect(await AgentSettlement.countDocuments({ agent: agent._id })).toBe(0)
    const ok = await settleCall(agent._id.toString(), 50)
    expect(ok.statusCode).toBe(201)
    expect(ok.body.due).toBe(0)
    expect(ok.body.accrued).toBe(200)
    expect(ok.body.payable).toBe(50)
    expect(ok.body.settled).toBe(50)
    const settlement = await AgentSettlement.findOne({ agent: agent._id }).lean()
    fixtureIds.settlements.push(settlement!._id)
    // FIFO refs only the payable booking, never the unpaid one.
    expect((settlement!.bookingRefs || []).map((id) => id.toString())).toEqual([halfPaid._id.toString()])
    expect((settlement!.bookingRefs || []).map((id) => id.toString())).not.toContain(unpaid._id.toString())
    const figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.settled).toBe(50)
    expect(figures.due).toBe(0)
  })

  test('legacy settled history preserved: refund after settle leaves negative due (clawback), no new settle', async () => {
    const agent = await makeAgent('B1 legacy')
    const booking = await makeBooking(agent._id)
    await pay(booking._id, 1000)
    const legacy = await AgentSettlement.create({
      supplier: supplierId, agent: agent._id, amount: 100,
      method: bookcarsTypes.AgentSettlementMethod.Cash, confirmedAt: new Date(),
      bookingRefs: [booking._id],
    } as any)
    fixtureIds.settlements.push(legacy._id)
    await pay(booking._id, 400, bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentDirection.Debit)
    const figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.payable).toBe(60)
    expect(figures.settled).toBe(100)
    expect(figures.due).toBe(-40)
    const refused = await settleCall(agent._id.toString(), 1)
    expect(refused.statusCode).toBe(400)
  })

  test('cancelled fully refunded accrues/payable 0; no-show kept first day counts proportionally incl. deposit top-up', async () => {
    const agent = await makeAgent('B1 cancelled')
    const refunded = await makeBooking(agent._id, {
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
    })
    await pay(refunded._id, 1000)
    await pay(refunded._id, 1000, bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentDirection.Debit)
    // No-show: 2-day 1000 rental, first day 500 kept = 200 rent kept
    // (800 refunded) + 300 deposit top-up forfeited toward the first day.
    const noShow = await makeBooking(agent._id, {
      status: bookcarsTypes.BookingStatus.Cancelled,
      lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
      noShowAt: new Date(),
      cancellationRecord: {
        reason: 'No-show', cancelledBy: new mongoose.Types.ObjectId(supplierId), cancelledAt: new Date(),
        refundDecision: 'full', refundStatus: 'refunded',
        rentPaid: 1000, depositPaid: 1000, refundedRent: 800, refundedDeposit: 700,
        keptPerD2: 200, forfeitedAmount: 300, pendingRefundAmount: 0,
      },
    })
    await pay(noShow._id, 1000)
    await pay(noShow._id, 800, bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentDirection.Debit)
    await pay(noShow._id, 1000, bookcarsTypes.RentalPaymentPurpose.Deposit)
    const figures = await getAgentFigures(supplierId, agent._id)
    // Only the kept 500 of 1000 earns: accrued collapses to payable 50.
    expect(figures.accrued).toBe(50)
    expect(figures.payable).toBe(50)
    expect(figures.due).toBe(50)
    expect(figures.rentalBrought).toBe(0)
    const refs = await fifoBookingRefs(supplierId, agent._id, 50, 0)
    expect(refs.map((id) => id.toString())).toEqual([noShow._id.toString()])
  })

  test('early return re-rates accrued from the adjusted rental total', async () => {
    const agent = await makeAgent('B1 early return')
    // Snapshot amount still says 100 (10% of the original 1000); the
    // early return re-priced rentalTotal to 500 and the client had
    // prepaid 1000. Accrued re-rates to 50 and payable caps there.
    const booking = await makeBooking(agent._id, {
      status: bookcarsTypes.BookingStatus.PaidInFull,
      lifecycle: bookcarsTypes.ContractLifecycle.Completed,
      price: 500,
      financialSnapshot: {
        version: 2, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.Full,
        rentalTotal: 500, depositAmount: 1000,
        amountDueNow: 500, amountDueNowInPaymentCurrency: 500,
        quotedAt: new Date(),
      },
    })
    await pay(booking._id, 1000)
    const figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.accrued).toBe(50)
    expect(figures.payable).toBe(50)
    expect(figures.due).toBe(50)
  })

  test('trashed booking excluded from accrued/payable/FIFO even when paid', async () => {
    const agent = await makeAgent('B1 trashed')
    const trashed = await makeBooking(agent._id, { deletedAt: new Date(), deleteReason: 'B1 test trash' })
    await pay(trashed._id, 1000)
    const figures = await getAgentFigures(supplierId, agent._id)
    expect(figures.accrued).toBe(0)
    expect(figures.payable).toBe(0)
    expect(figures.due).toBe(0)
    expect(await fifoBookingRefs(supplierId, agent._id, 100, 0)).toEqual([])
  })
})
