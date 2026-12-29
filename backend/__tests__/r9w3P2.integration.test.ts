import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs/promises'
import path from 'node:path'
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
import RentalPayment from '../src/models/RentalPayment'
import CashMovement from '../src/models/CashMovement'
import CashSession from '../src/models/CashSession'
import ContractInspection from '../src/models/ContractInspection'
import { postRentalPayment } from '../src/utils/ledger'

// GA round-9 Wave 3 (R9-11 + R9-12): P2 money/data fixes.
//   R9-11 reversing a Charge credit posts no drawer/bank movement:
//         the credit never entered a session, so its reversal must
//         not post a phantom Out (which drove the drawer negative
//         and bricked close()).
//   R9-12 handover refuses a Maintenance/Stopped car with
//         CAR_NOT_BOOKABLE (409); flipping back to InService lets
//         the same handover through.
// All fixtures are synthetic and removed by exact ID in afterAll.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const oid = () => new mongoose.Types.ObjectId()
const day = 86400000
const at = (days: number) => new Date(Date.now() + days * day)

const ids = {
  users: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  bookings: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  payments: [] as mongoose.Types.ObjectId[],
  cashMovements: [] as mongoose.Types.ObjectId[],
  cashSessions: [] as mongoose.Types.ObjectId[],
  inspections: [] as mongoose.Types.ObjectId[],
}
const fixtureFiles: string[] = []

let supplierA: any
let admin: any
let tokenA = ''
let cashSession: any
let bankSession: any

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `r9w3-${label}-${suffix}@test.bookcars.ma`,
    fullName: `R9W3 ${label}`,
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

const makeBooking = async (
  label: string,
  opts: {
    price: number, deposit?: number, from?: Date, to?: Date,
    status?: bookcarsTypes.BookingStatus, lifecycle?: bookcarsTypes.ContractLifecycle,
  },
) => {
  const value = await new LocationValue({ language: 'en', value: `R9W3 ${label} ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: oid(), values: [value._id] }).save()
  ids.locations.push(location._id)
  const car = await new Car({
    name: `R9W3 Car ${label}`, supplier: supplierA._id, minimumAge: 21,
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
    financialSnapshot: {
      version: 1, baseCurrency: 'MAD', paymentCurrency: 'MAD',
      mode: bookcarsTypes.CheckoutPaymentMode.Full,
      rentalTotal, depositAmount,
      amountDueNow: rentalTotal, amountDueNowInPaymentCurrency: rentalTotal,
      quotedAt: new Date(),
    },
  } as any).save()
  ids.bookings.push(booking._id)
  return { booking, car, location, driver }
}

const makePostedCredit = async (
  bookingId: mongoose.Types.ObjectId, amount: number,
  method: bookcarsTypes.RentalPaymentMethod, purpose = bookcarsTypes.RentalPaymentPurpose.Rent,
) => {
  const payment = await RentalPayment.create({
    supplier: supplierA._id, booking: bookingId, date: new Date(), amount,
    currency: 'MAD', method,
    purpose, direction: bookcarsTypes.RentalPaymentDirection.Credit,
    source: bookcarsTypes.RentalPaymentSource.Manual, status: bookcarsTypes.RentalPaymentStatus.Posted,
  } as any)
  ids.payments.push(payment._id)
  return payment
}

const reversePayment = (paymentId: string, token: string, key: string) =>
  appRequest(app).post(`/api/rental-payments/${paymentId}/reverse`).set(env.X_ACCESS_TOKEN, token)
    .send({ idempotencyKey: key, note: 'R9W3 test reversal' })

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
  }
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplierA = await makeUser('agency-a', bookcarsTypes.UserType.Supplier)
  const passwordHash = await authHelper.hashPassword('Un1tTest5')
  admin = await new User({
    email: `r9w3-admin-${suffix}@test.bookcars.ma`, fullName: 'R9W3 admin',
    language: 'en', password: passwordHash, type: bookcarsTypes.UserType.Admin,
    active: true, verified: true,
  }).save()
  ids.users.push(admin._id)
  tokenA = await authHelper.encryptJWT({ id: supplierA._id.toString() })
  cashSession = await CashSession.create({
    supplier: supplierA._id, account: bookcarsTypes.CashAccountType.Cash, currency: 'MAD',
    openedAt: new Date(), openedBy: supplierA._id, openingBalance: 0,
    status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
  ids.cashSessions.push(cashSession._id)
  bankSession = await CashSession.create({
    supplier: supplierA._id, account: bookcarsTypes.CashAccountType.Bank, currency: 'MAD',
    openedAt: new Date(), openedBy: supplierA._id, openingBalance: 0,
    status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
  ids.cashSessions.push(bankSession._id)
})

afterAll(async () => {
  await ContractInspection.deleteMany({ _id: { $in: ids.inspections } })
  await CashMovement.deleteMany({ _id: { $in: ids.cashMovements } })
  await RentalPayment.deleteMany({ _id: { $in: ids.payments } })
  await Booking.deleteMany({ _id: { $in: ids.bookings } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await CashSession.deleteMany({ _id: { $in: ids.cashSessions } })
  await User.deleteMany({ _id: { $in: ids.users } })
  for (const file of fixtureFiles) {
    await fs.unlink(path.resolve(env.CDN_CONTRACTS, file)).catch(() => undefined)
  }
  await databaseHelper.close()
})

describe('R9-11 — reversing a Charge credit posts no drawer/bank movement', () => {
  it('a reversed Charge cash credit posts no movement and stamps no shortfall', async () => {
    const { booking } = await makeBooking('r911-cash', { price: 500, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 100, bookcarsTypes.RentalPaymentMethod.Cash, bookcarsTypes.RentalPaymentPurpose.Charge)
    const res = await reversePayment(credit._id.toString(), tokenA, `r9w3-charge-cash-${suffix}`)
    expect(res.status).toBe(201)
    ids.payments.push(res.body._id)
    expect(res.body.purpose).toBe(bookcarsTypes.RentalPaymentPurpose.Charge)
    expect((await RentalPayment.findById(credit._id).lean())?.status).toBe(bookcarsTypes.RentalPaymentStatus.Reversed)
    expect(await CashMovement.countDocuments({ rentalPayment: res.body._id })).toBe(0)
    const session = await CashSession.findById(cashSession._id).lean()
    expect(session?.reversalShortfall).toBeUndefined()
  })

  it('a reversed Charge bank credit posts no movement and stamps no shortfall', async () => {
    const { booking } = await makeBooking('r911-bank', { price: 500, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 100, bookcarsTypes.RentalPaymentMethod.BankTransfer, bookcarsTypes.RentalPaymentPurpose.Charge)
    const res = await reversePayment(credit._id.toString(), tokenA, `r9w3-charge-bank-${suffix}`)
    expect(res.status).toBe(201)
    ids.payments.push(res.body._id)
    expect(await CashMovement.countDocuments({ rentalPayment: res.body._id })).toBe(0)
    const session = await CashSession.findById(bankSession._id).lean()
    expect(session?.reversalShortfall).toBeUndefined()
  })
})

describe('R9-11 — control: a reversed Rent credit DOES post its Out movement', () => {
  it('the Rent reversal links an Out movement into the open cash session', async () => {
    const { booking } = await makeBooking('r911-control', { price: 500, status: bookcarsTypes.BookingStatus.Paid })
    const credit = await makePostedCredit(booking._id, 100, bookcarsTypes.RentalPaymentMethod.Cash, bookcarsTypes.RentalPaymentPurpose.Rent)
    const res = await reversePayment(credit._id.toString(), tokenA, `r9w3-rent-control-${suffix}`)
    expect(res.status).toBe(201)
    ids.payments.push(res.body._id)
    const movements = await CashMovement.find({ rentalPayment: res.body._id }).lean()
    expect(movements).toHaveLength(1)
    expect(movements[0].direction).toBe(bookcarsTypes.CashMovementDirection.Out)
    expect(movements[0].amount).toBe(100)
    expect(String(movements[0].session)).toBe(String(cashSession._id))
    ids.cashMovements.push(movements[0]._id)
  })
})

describe('R9-12 — handover refuses a Maintenance/Stopped car', () => {
  const handoverBody = (from: Date) => ({ occurredAt: from.toISOString(), odometer: 100, fuelLevel: 80, condition: 'Clean at handover', photoFiles: ['handover.jpg'] })

  it('a Maintenance car is refused 409 CAR_NOT_BOOKABLE and nothing moves', async () => {
    const from = new Date(at(-1).getTime() + 6 * 3600000)
    const { booking, car } = await makeBooking('r912-maint', {
      price: 1000, deposit: 250, from, to: at(2), status: bookcarsTypes.BookingStatus.Paid,
    })
    await prepPhotos(booking._id)
    await payInFull(booking._id, 1000, 250)
    await Car.updateOne({ _id: car._id }, { operationalStatus: bookcarsTypes.CarOperationalStatus.Maintenance })
    const res = await ops(booking._id, tokenA).handover(handoverBody(from))
    expect(res.status).toBe(409)
    expect(res.text).toMatch(/CAR_NOT_BOOKABLE/)
    expect(res.text).toMatch(/maintenance/)
    expect((await Booking.findById(booking._id).lean())?.lifecycle).toBe(bookcarsTypes.ContractLifecycle.Draft)
    expect(await ContractInspection.countDocuments({ booking: booking._id })).toBe(0)
  })

  it('a Stopped car is refused 409; flipping back to InService lets the handover through', async () => {
    const from = new Date(at(-1).getTime() + 6 * 3600000)
    const { booking, car } = await makeBooking('r912-stopped', {
      price: 1000, deposit: 250, from, to: at(2), status: bookcarsTypes.BookingStatus.Paid,
    })
    await prepPhotos(booking._id)
    await payInFull(booking._id, 1000, 250)
    await Car.updateOne({ _id: car._id }, { operationalStatus: bookcarsTypes.CarOperationalStatus.Stopped })
    const refused = await ops(booking._id, tokenA).handover(handoverBody(from))
    expect(refused.status).toBe(409)
    expect(refused.text).toMatch(/CAR_NOT_BOOKABLE/)
    expect(refused.text).toMatch(/stopped/)
    expect(await ContractInspection.countDocuments({ booking: booking._id })).toBe(0)
    await Car.updateOne({ _id: car._id }, { operationalStatus: bookcarsTypes.CarOperationalStatus.InService })
    const handed = await ops(booking._id, tokenA).handover(handoverBody(from))
    expect(handed.status).toBe(201)
    ids.inspections.push(handed.body.inspection._id)
  })
})
