import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import AgencyReturnSettings from '../src/models/AgencyReturnSettings'
import Invoice from '../src/models/Invoice'
import { getContractReceivable } from '../src/utils/contractReceivable'

// Delivery-to-customer / collection-from-customer (22 Dec 2026 —
// "the car deliver to the customer, i think this part we have
// missed"): staff create with legs, fees folded into the total,
// agency default fee, update add/remove with snapshot bump +
// history + draft-invoice refresh, amendment extension must not
// re-charge the flat fee per day, Active lock (delivery history,
// collection still arrangeable).

let ownerToken: string
let supplierId: string
let driverId: string
let locationId: string

const oid = () => new mongoose.Types.ObjectId()
const rand = () => Math.random().toString(36).slice(2)
const prefix = `DELIV${Date.now()}${rand()}`
const DAY = 86400000

const fixtureUserIds: mongoose.Types.ObjectId[] = []
const fixtureCarIds: mongoose.Types.ObjectId[] = []
const fixtureBookingIds: mongoose.Types.ObjectId[] = []
let locationValueId: mongoose.Types.ObjectId
let locationDocId: mongoose.Types.ObjectId

const makeCar = async () => {
  const car = await Car.create({
    name: `${prefix} car ${rand()}`, supplier: supplierId, minimumAge: 23,
    locations: [locationId],
    dailyPrice: 100, deposit: 250, available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
  } as any)
  fixtureCarIds.push(car._id)
  return car._id.toString()
}

const createPayload = async (overrides: Record<string, unknown> = {}) => ({
  booking: {
    supplier: supplierId, car: await makeCar(), driver: driverId,
    pickupLocation: locationId, dropOffLocation: locationId,
    from: new Date(Date.now() + 10 * DAY),
    to: new Date(Date.now() + 12 * DAY),
    status: bookcarsTypes.BookingStatus.Pending,
    channel: bookcarsTypes.BookingChannel.WhatsApp,
    cancellation: false, amendments: false, theftProtection: false,
    collisionDamageWaiver: false, fullInsurance: false,
    additionalDriver: false, price: 200,
    ...overrides,
  },
})

const create = async (overrides: Record<string, unknown> = {}) => {
  const res = await appRequest(app).post('/api/create-booking')
    .set(env.X_ACCESS_TOKEN, ownerToken).send(await createPayload(overrides))
  if (res.body?._id) {
    fixtureBookingIds.push(new mongoose.Types.ObjectId(res.body._id))
  }
  return res
}

const updateWith = async (bookingId: string, legs: Record<string, unknown>) => {
  const fetched = await appRequest(app).get(`/api/booking/${bookingId}/en`).set(env.X_ACCESS_TOKEN, ownerToken)
  expect(fetched.status).toBe(200)
  const b = fetched.body
  const payload = {
    ...b,
    supplier: b.supplier._id, car: b.car._id, driver: b.driver._id,
    pickupLocation: b.pickupLocation._id, dropOffLocation: b.dropOffLocation._id,
    ...legs,
  }
  return appRequest(app).put('/api/update-booking').set(env.X_ACCESS_TOKEN, ownerToken).send({ booking: payload })
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  const supplier = await User.create({
    email: `${prefix}-owner-${rand()}@test.bookcars.ma`, fullName: `${prefix} Owner`,
    language: 'en', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  supplierId = supplier._id.toString()
  fixtureUserIds.push(supplier._id)
  ownerToken = await authHelper.encryptJWT({ id: supplierId })

  const value = await LocationValue.create({ language: 'en', value: `${prefix} Agency` })
  locationValueId = value._id
  const location = await Location.create({ country: oid(), values: [value._id], supplier: supplier._id } as any)
  locationDocId = location._id
  locationId = location._id.toString()

  const driver = await User.create({
    email: `${prefix}-driver-${rand()}@test.bookcars.ma`, fullName: `${prefix} Driver`,
    language: 'en', type: bookcarsTypes.UserType.User,
    active: true, verified: true, blacklisted: false,
    birthDate: new Date('1990-01-01'), supplier: supplier._id,
  } as any)
  driverId = driver._id.toString()
  fixtureUserIds.push(driver._id)
})

afterAll(async () => {
  await Invoice.deleteMany({ booking: { $in: fixtureBookingIds } })
  await Booking.deleteMany({ _id: { $in: fixtureBookingIds } })
  await Car.deleteMany({ _id: { $in: fixtureCarIds } })
  await AgencyReturnSettings.deleteMany({ supplier: supplierId })
  await Location.deleteOne({ _id: locationDocId })
  await LocationValue.deleteOne({ _id: locationValueId })
  await User.deleteMany({ _id: { $in: fixtureUserIds } })
  await databaseHelper.close()
})

describe('delivery to customer', () => {
  test('create with delivery + collection folds both fees into price, snapshot, receivable and draft invoice', async () => {
    const res = await create({
      delivery: { requested: true, address: 'Hotel Marina, Tangier', phone: '0612345678', fee: 50 },
      returnCollection: { requested: true, address: 'Tangier Airport', fee: 30 },
    })
    expect(res.status).toBe(200)
    // 2 days x 100 rent + 50 delivery + 30 collection
    expect(res.body.price).toBe(280)
    expect(res.body.delivery).toMatchObject({ requested: true, address: 'Hotel Marina, Tangier', fee: 50 })
    expect(res.body.returnCollection).toMatchObject({ requested: true, address: 'Tangier Airport', fee: 30 })
    expect(res.body.financialSnapshot.rentalTotal).toBe(280)
    expect(res.body.financialSnapshot.deliveryFee).toBe(50)
    expect(res.body.financialSnapshot.collectionFee).toBe(30)

    const booking = await Booking.findById(res.body._id)
    const receivable = await getContractReceivable(booking as any)
    expect(receivable.rentalTotal).toBe(280)
    expect(receivable.outstandingBalance).toBe(280)

    const invoice = await Invoice.findOne({ booking: res.body._id }).lean() as any
    expect(invoice).toBeTruthy()
    expect(invoice.total).toBe(280)
  })

  test('validation: address required, negative fee and non-boolean requested refuse 400', async () => {
    const noAddress = await create({ delivery: { requested: true, fee: 10 } })
    expect(noAddress.status).toBe(400)
    expect(String(noAddress.text)).toContain('DELIVERY_ADDRESS')

    const negative = await create({ returnCollection: { requested: true, address: 'Airport', fee: -5 } })
    expect(negative.status).toBe(400)
    expect(String(negative.text)).toContain('COLLECTION_FEE')

    const stringFlag = await create({ delivery: { requested: 'yes', address: 'Hotel X' } })
    expect(stringFlag.status).toBe(400)
  })

  test('agency default fee applies when staff leave the fee empty; explicit 0 stays free', async () => {
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: supplierId },
      { $set: { supplier: supplierId, deliveryFee: 40, collectionFee: 25 } },
      { upsert: true },
    )
    try {
      const withDefault = await create({ delivery: { requested: true, address: 'Hotel Y' } })
      expect(withDefault.status).toBe(200)
      expect(withDefault.body.delivery.fee).toBe(40)
      expect(withDefault.body.price).toBe(240)

      const free = await create({ delivery: { requested: true, address: 'Hotel Y', fee: 0 } })
      expect(free.status).toBe(200)
      expect(free.body.delivery.fee).toBe(0)
      expect(free.body.price).toBe(200)
    } finally {
      await AgencyReturnSettings.deleteMany({ supplier: supplierId })
    }
  })

  test('update adds then removes delivery: total, snapshot version, history and draft invoice follow', async () => {
    const created = await create()
    expect(created.status).toBe(200)
    expect(created.body.price).toBe(200)
    const id = created.body._id

    const added = await updateWith(id, {
      delivery: { requested: true, address: 'Hotel Z, Corniche', phone: '0699999999', fee: 50 },
      returnCollection: { requested: false },
    })
    expect(added.status).toBe(200)
    expect(added.body.price).toBe(250)
    expect(added.body.financialSnapshot.rentalTotal).toBe(250)
    expect(added.body.financialSnapshot.version).toBe(2)
    expect(added.body.financialSnapshot.deliveryFee).toBe(50)
    const history = added.body.amendmentHistory || []
    expect(history[history.length - 1]).toMatchObject({ reason: 'Delivery/collection update', priceDelta: 50 })
    const invoice = await Invoice.findOne({ booking: id }).lean() as any
    expect(invoice.total).toBe(250)

    const removed = await updateWith(id, {
      delivery: { requested: false },
      returnCollection: { requested: false },
    })
    expect(removed.status).toBe(200)
    expect(removed.body.price).toBe(200)
    expect(removed.body.delivery.requested).toBe(false)
    expect(removed.body.financialSnapshot.rentalTotal).toBe(200)
  })

  test('amendment extension re-prices rent only: flat delivery fee is not re-charged per day', async () => {
    const created = await create({
      delivery: { requested: true, address: 'Hotel Marina', fee: 50 },
    })
    expect(created.body.price).toBe(250)
    const id = created.body._id
    const to = new Date(new Date(created.body.to).getTime() + DAY)
    const amended = await appRequest(app).post(`/api/bookings/${id}/amend`)
      .set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ to, reason: 'Client extends one day' })
    expect(amended.status).toBe(200)
    // 3 days rent (300) + flat delivery 50, never (250/2)*3 = 375
    expect(amended.body.price).toBe(350)
    expect(amended.body.financialSnapshot.deliveryFee).toBe(50)
  })

  test('Active contract: delivery leg is locked history, collection can still be arranged', async () => {
    const created = await create({
      delivery: { requested: true, address: 'Hotel Marina', fee: 50 },
    })
    const id = created.body._id
    await Booking.updateOne({ _id: id }, { $set: { lifecycle: bookcarsTypes.ContractLifecycle.Active } })

    const changeDelivery = await updateWith(id, {
      delivery: { requested: true, address: 'Other Hotel', fee: 50 },
      returnCollection: { requested: false },
    })
    expect(changeDelivery.status).toBe(409)
    expect(String(changeDelivery.text)).toContain('DELIVERY_LOCKED')

    const addCollection = await updateWith(id, {
      delivery: { requested: true, address: 'Hotel Marina', fee: 50 },
      returnCollection: { requested: true, address: 'Hotel Marina', fee: 20 },
    })
    expect(addCollection.status).toBe(200)
    expect(addCollection.body.price).toBe(270)
    expect(addCollection.body.returnCollection).toMatchObject({ requested: true, fee: 20 })
  })
})
