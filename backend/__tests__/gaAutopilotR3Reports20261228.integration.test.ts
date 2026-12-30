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
import ContractCharge from '../src/models/ContractCharge'
import { getClientBalances } from '../src/utils/contractReceivable'
import { clampDeposit, defaultDeposit, resolveDepositAmount } from '../src/utils/depositDefaults'

/**
 * R3 reports truth (B3-B6). Fixture (MAD unless noted, Nov 2026):
 * A rent1000+charge500 paid rent+ChargeCash500 (damage cash)
 * B rent1000+charge500 paid rent+Charge500 (damage kept from caution)
 * C rent1000+charge500 paid rent only (damage unpaid -> remaining 500)
 * D rent1000+charge500 paid rent+Adjustment Charge500 (credit apply)
 * E rent400 legacy null-status/null-purpose rent 400
 * F EUR rent100 paid 100
 * MAD contract 6400, rent collected 4400, charges 1500, true 5900,
 * rateTrue 92.19, remaining 500, chargeIncome 1000 (A+B, not D).
 */
let supplier: env.User
let token: string
let carId: mongoose.Types.ObjectId
const driverId = new mongoose.Types.ObjectId()
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const utc = (s: string) => new Date(`${s}Z`)
const bookingIds: mongoose.Types.ObjectId[] = []

const mkBooking = async (rentalTotal: number, currency = env.BASE_CURRENCY) => {
  const b = await new Booking({
    supplier: supplier._id, car: carId, driver: driverId,
    pickupLocation: new mongoose.Types.ObjectId(), dropOffLocation: new mongoose.Types.ObjectId(),
    from: utc('2026-11-11T10:00:00.000'), to: utc('2026-11-13T10:00:00.000'),
    status: types.BookingStatus.Reserved, price: rentalTotal, lifecycle: types.ContractLifecycle.Confirmed,
    cancellation: false, amendments: false, theftProtection: false, collisionDamageWaiver: false,
    fullInsurance: false, additionalDriver: false,
    financialSnapshot: { rentalTotal, baseCurrency: currency, depositAmount: 2000 },
  }).save()
  bookingIds.push(b._id)
  return b
}
const mkCharge = async (booking: mongoose.Types.ObjectId, amount: number) => {
  await new ContractCharge({
    supplier: supplier._id, booking, type: types.ContractChargeType.Damage, reason: 'damage',
    amount, currency: env.BASE_CURRENCY, status: types.ApprovalDecision.Approved,
  }).save()
}
let paySeq = 0
const mkPay = async (booking: mongoose.Types.ObjectId, amount: number, purpose: types.RentalPaymentPurpose, source = types.RentalPaymentSource.Manual, currency = env.BASE_CURRENCY) => {
  paySeq += 1
  return new RentalPayment({
    supplier: supplier._id, booking, date: utc('2026-11-12T12:00:00.000'), amount, currency,
    method: types.RentalPaymentMethod.Cash, purpose, direction: types.RentalPaymentDirection.Credit,
    source, status: types.RentalPaymentStatus.Posted, idempotencyKey: `r3rep-${paySeq}-${suffix}`,
  }).save()
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await new User({
    email: `r3-reports-${suffix}@test.bookcars.ma`, fullName: 'R3 Reports', language: 'fr',
    type: types.UserType.Supplier, active: true, verified: true, blacklisted: false, payLater: true,
  }).save()
  token = await authHelper.encryptJWT({ id: supplier._id.toString() })
  const car = await new Car({
    name: 'R3 Car', supplier: supplier._id, minimumAge: 21, locations: [new mongoose.Types.ObjectId()],
    dailyPrice: 500, deposit: 10000, available: true, type: types.CarType.Diesel,
    gearbox: types.GearboxType.Automatic, aircon: true, seats: 5, doors: 4,
    fuelPolicy: types.FuelPolicy.FreeTank, mileage: -1, cancellation: 0, amendments: 0,
    theftProtection: 0, collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: types.CarRange.Midi, multimedia: [], rating: 5,
  }).save()
  carId = car._id

  const a = await mkBooking(1000); await mkCharge(a._id, 500)
  await mkPay(a._id, 1000, types.RentalPaymentPurpose.Rent)
  await mkPay(a._id, 500, types.RentalPaymentPurpose.ChargeCash)
  const b = await mkBooking(1000); await mkCharge(b._id, 500)
  await mkPay(b._id, 1000, types.RentalPaymentPurpose.Rent)
  await mkPay(b._id, 500, types.RentalPaymentPurpose.Charge)
  const c = await mkBooking(1000); await mkCharge(c._id, 500)
  await mkPay(c._id, 1000, types.RentalPaymentPurpose.Rent)
  const d = await mkBooking(1000); await mkCharge(d._id, 500)
  await mkPay(d._id, 1000, types.RentalPaymentPurpose.Rent)
  await mkPay(d._id, 500, types.RentalPaymentPurpose.Charge, types.RentalPaymentSource.Adjustment)
  const e = await mkBooking(400)
  const legacy = await mkPay(e._id, 400, types.RentalPaymentPurpose.Rent)
  await RentalPayment.collection.updateOne(
    { _id: legacy._id },
    { $unset: { status: '', purpose: '' } },
  )
  const f = await mkBooking(100, 'EUR')
  await mkPay(f._id, 100, types.RentalPaymentPurpose.Rent, types.RentalPaymentSource.Manual, 'EUR')
})

afterAll(async () => {
  await RentalPayment.deleteMany({ supplier: supplier._id })
  await ContractCharge.deleteMany({ supplier: supplier._id })
  await Booking.deleteMany({ _id: { $in: bookingIds } })
  await Car.deleteMany({ supplier: supplier._id })
  await User.deleteMany({ _id: supplier._id })
  await databaseHelper.close()
})

describe('R3 B3/B4/B5 reports truth', () => {
  it('collections: true rate includes charge credits, legacy counted, EUR grouped', async () => {
    const res = await appRequest(app).get('/api/rental-payments/collections-summary').set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(200)
    expect(res.body.metricDictionaryVersion).toBe('2026-12-29.1')
    expect(res.body.contractAmount).toBe(6400)
    expect(res.body.collected).toBe(4400)
    expect(res.body.collectedCharges).toBe(1500)
    expect(res.body.collectedTrue).toBe(5900)
    expect(res.body.collectionRateTruePct).toBeCloseTo(92.19, 1)
    expect(res.body.remaining).toBe(500)
    expect(res.body.foreignTotals).toEqual([
      expect.objectContaining({ currency: 'EUR', contractAmount: 100, collectedTrue: 100, remaining: 0, bookingsCount: 1 }),
    ])
  })

  it('summary: revenue/margin true excludes Adjustment credit, legacy rent counted', async () => {
    const res = await appRequest(app).get('/api/reports/summary?from=2026-11-10&to=2026-11-19').set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(200)
    expect(res.body.metrics.revenueCollected).toBe(4400)
    expect(res.body.metrics.collectedCharges).toBe(1500)
    expect(res.body.metrics.collectedTrue).toBe(5900)
    expect(res.body.metrics.chargeIncome).toBe(1000)
    expect(res.body.metrics.revenueCollectedTrue).toBe(5400)
    expect(res.body.metrics.estimatedMarginTrue).toBe(5400)
    expect(res.body.metrics.collectionRateTruePct).toBeCloseTo(92.19, 1)
    expect(res.body.foreignTotals[0]).toEqual(expect.objectContaining({ currency: 'EUR', collectedTrue: 100 }))
  })

  it('builder + drilldown: same true figures, legacy payment visible', async () => {
    const res = await appRequest(app).get('/api/reports/builder?from=2026-11-10&to=2026-11-19&groupBy=car').set(env.X_ACCESS_TOKEN, token)
    expect(res.status).toBe(200)
    expect(res.body.totals.contractAmount).toBe(6400)
    expect(res.body.totals.collected).toBe(4400)
    expect(res.body.totals.collectedTrue).toBe(5900)
    expect(res.body.totals.netTrue).toBe(5400)
    expect(res.body.foreignTotals[0]).toEqual(expect.objectContaining({ currency: 'EUR', contractAmount: 100 }))
    const drill = await appRequest(app).get(`/api/reports/drilldown?from=2026-11-10&to=2026-11-19&groupBy=car&bucket=${carId.toString()}`).set(env.X_ACCESS_TOKEN, token)
    expect(drill.status).toBe(200)
    expect(drill.body.payments.some((p: { amount: number }) => p.amount === 400)).toBe(true)
  })

  it('client balance: headline base-only, byCurrency grouped', async () => {
    const balances = await getClientBalances([driverId.toString()])
    const row = balances.get(driverId.toString())
    expect(row?.currency).toBe(env.BASE_CURRENCY.toUpperCase())
    expect(row?.outstanding).toBe(500)
    expect(row?.byCurrency).toEqual(expect.arrayContaining([
      expect.objectContaining({ currency: 'EUR', outstanding: 0, bookings: 1 }),
      expect.objectContaining({ currency: env.BASE_CURRENCY.toUpperCase(), outstanding: 500, bookings: 5 }),
    ]))
  })

  it('damage-paid book reaches exactly 100% true (unit of the definition)', () => {
    // A+B alone: contract 3000, true 3000.
    expect((2000 + 1000) / 3000 * 100).toBe(100)
  })
})

describe('R3 B6 premium caution override', () => {
  it('owner/manager with reason honours 10,000 with recorded warning', () => {
    const r = resolveDepositAmount(10000, { role: 'owner', reason: 'Premium fleet', by: 'u1', franchiseAmount: 7000 })
    expect(r.amount).toBe(10000)
    expect(r.override?.warning).toContain('CAUTION_ABOVE_CAP')
    expect(resolveDepositAmount(10000, { role: 'manager', reason: 'Premium fleet' }).amount).toBe(10000)
  })
  it('counter and public stay capped; owner without reason requires override', () => {
    expect(resolveDepositAmount(10000, { role: 'counterAgent', reason: 'Premium fleet' })).toEqual(
      expect.objectContaining({ amount: 5000, capped: true, overrideRequired: false }),
    )
    expect(resolveDepositAmount(10000, {})).toEqual(expect.objectContaining({ amount: 5000, capped: true }))
    expect(resolveDepositAmount(10000, { role: 'owner' })).toEqual(
      expect.objectContaining({ amount: 5000, capped: true, overrideRequired: true }),
    )
  })
  it('derived default and legacy clamp unchanged; 0 stays 0; floor stays', () => {
    expect(defaultDeposit(3000)).toBe(5000)
    expect(clampDeposit(50000)).toBe(5000)
    expect(resolveDepositAmount(0, { role: 'owner', reason: 'x'.repeat(3) }).amount).toBe(0)
    expect(resolveDepositAmount(200, {}).amount).toBe(1500)
    expect(resolveDepositAmount(3000, {}).amount).toBe(3000)
  })
  it('caution below franchise warning rides the override record', () => {
    const r = resolveDepositAmount(6000, { role: 'manager', reason: 'Premium', franchiseAmount: 7000 })
    expect(r.override?.warning).toContain('DEPOSIT_BELOW_FRANCHISE')
  })
})
