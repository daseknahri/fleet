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
import RentalPayment from '../src/models/RentalPayment'
import { fifoBookingRefs, getAgentFigures, getAgentKpis } from '../src/utils/agentCommission'

// Lane C 28 Dec 2026 (Car-Pro money/collections audit) — a trashed
// booking is a deleted contract. Receivables, collections and reports
// all exclude it (deletedAt: null); commission due did not, so an
// agency could settle (pay cash out of the drawer) apporteur
// commission on a contract that no longer exists in any other money
// view. The counted set must exclude trashed bookings everywhere:
// figures (gross/due/rentalBrought), the KPI month sum and the FIFO
// settlement allocation. Restoring the booking brings it back.

const DAY = 86400000
const rand = () => Math.random().toString(36).slice(2)

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureLocationIds: mongoose.Types.ObjectId[] = []
const fixtureLocationValueIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
const fixtureAgentIds: mongoose.Types.ObjectId[] = []
const fixturePaymentIds: mongoose.Types.ObjectId[] = []

let supplierId: string
let agentId: string
let liveBookingId: string
let trashedBookingId: string

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const supplier = await User.create({
    email: `lanec-supplier-${rand()}@test.bookcars.ma`, fullName: 'Lane C Supplier',
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  })
  supplierId = supplier._id.toString()
  fixtureUserIds.push(supplier._id)
  const driver = await User.create({
    email: `lanec-driver-${rand()}@test.bookcars.ma`, fullName: 'Lane C Driver',
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
  })
  fixtureUserIds.push(driver._id)
  const valueEn = await LocationValue.create({ language: 'en', value: 'Lane C Tangier' })
  fixtureLocationValueIds.push(valueEn._id)
  const location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [valueEn._id] })
  fixtureLocationIds.push(location._id)
  const car = await Car.create({
    name: 'Lane C car', supplier: supplier._id, minimumAge: 21,
    locations: [location._id], dailyPrice: 300, deposit: 1000, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  const agent = await Agent.create({
    supplier: supplier._id, name: 'Lane C Agent', type: bookcarsTypes.AgentType.Other,
    commissionMode: bookcarsTypes.CommissionMode.Percent, commissionValue: 10, active: true,
  })
  fixtureAgentIds.push(agent._id)
  agentId = agent._id.toString()

  const now = Date.now()
  const makeBooking = (overrides: Record<string, unknown>) => Booking.create({
    supplier: supplier._id, car: car._id, driver: driver._id,
    pickupLocation: location._id, dropOffLocation: location._id,
    from: new Date(now - 5 * DAY),
    to: new Date(now - 3 * DAY),
    status: bookcarsTypes.BookingStatus.PaidInFull,
    lifecycle: bookcarsTypes.ContractLifecycle.Completed,
    price: 1000,
    cancellation: true,
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD', mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal: 1000, depositAmount: 1000,
      amountDueNow: 1000, amountDueNowInPaymentCurrency: 1000,
      quotedAt: new Date(),
    },
    agent: {
      agent: agent._id,
      mode: bookcarsTypes.CommissionMode.Percent,
      value: 10,
      amount: 100,
    },
    ...overrides,
  } as any)

  const live = await makeBooking({})
  liveBookingId = live._id.toString()
  fixtureBookingIds.push(live._id)
  // Round 2 Money B1: payable unlocks only on rent collected, so the
  // live booking carries a posted rent leg for its full 1000.
  const livePayment = await RentalPayment.create({
    supplier: supplier._id, booking: live._id, date: new Date(), amount: 1000,
    currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
    direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual,
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  fixturePaymentIds.push(livePayment._id)
  const trashed = await makeBooking({ deletedAt: new Date(), deletedBy: supplier._id, deleteReason: 'Lane C test trash' })
  trashedBookingId = trashed._id.toString()
  fixtureBookingIds.push(trashed._id)
  const cancelled = await makeBooking({
    status: bookcarsTypes.BookingStatus.Cancelled,
    lifecycle: bookcarsTypes.ContractLifecycle.Cancelled,
  })
  fixtureBookingIds.push(cancelled._id)
})

afterAll(async () => {
  await RentalPayment.deleteMany({ _id: { $in: fixturePaymentIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Agent.deleteMany({ _id: { $in: fixtureAgentIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await Location.deleteMany({ _id: { $in: fixtureLocationIds } })
  await LocationValue.deleteMany({ _id: { $in: fixtureLocationValueIds } })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('agent commission excludes trashed bookings (Lane C 28 Dec 2026)', () => {
  test('figures count only the live booking (trashed + cancelled excluded)', async () => {
    const figures = await getAgentFigures(supplierId, agentId)
    expect(figures.gross).toBe(100)
    expect(figures.accrued).toBe(100)
    expect(figures.payable).toBe(100)
    expect(figures.due).toBe(100)
    expect(figures.rentalBrought).toBe(1000)
  })

  test('KPI month sum and total due exclude the trashed booking', async () => {
    const kpis = await getAgentKpis(supplierId)
    expect(kpis.totalDue).toBe(100)
    expect(kpis.commissionsThisMonth).toBe(100)
    expect(kpis.rentalBrought).toBe(1000)
  })

  test('FIFO settlement allocation never refs the trashed booking', async () => {
    const refs = await fifoBookingRefs(supplierId, agentId, 100, 0)
    expect(refs.map((id) => id.toString())).toEqual([liveBookingId])
  })

  test('restoring the booking brings its commission back', async () => {
    await Booking.updateOne({ _id: trashedBookingId }, { $set: { deletedAt: null } })
    const figures = await getAgentFigures(supplierId, agentId)
    expect(figures.gross).toBe(200)
    expect(figures.accrued).toBe(200)
    // Restored but unpaid: accrues again, payable/due stay at the
    // collected booking's 100 (Round 2 Money B1).
    expect(figures.payable).toBe(100)
    expect(figures.due).toBe(100)
    expect(figures.rentalBrought).toBe(2000)
    await Booking.updateOne({ _id: trashedBookingId }, { $set: { deletedAt: new Date() } })
  })
})
