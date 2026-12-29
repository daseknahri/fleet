import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import { nanoid } from 'nanoid'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import * as env from '../src/config/env.config'
import Booking from '../src/models/Booking'
import Car from '../src/models/Car'
import User from '../src/models/User'

// GA Round 8 — the four real 500s left by the Round 7 stale sweep
// (stale.md "Remaining"): unknown temp car image, Stripe deposit
// finalisation, PayPal second create-order, PayPal check-order with
// missing booking members. Providers are fully mocked — no real
// Stripe/PayPal calls.

const mockGetOrder = jest.fn<(...args: any[]) => Promise<any>>()
const mockCreateOrder = jest.fn<(...args: any[]) => Promise<any>>()
const mockRefundCapture = jest.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve(undefined))

await jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: mockGetOrder,
  getToken: jest.fn(() => Promise.resolve('fake-token')),
  createOrder: mockCreateOrder,
  refundCapture: mockRefundCapture,
}))

const mockSessionRetrieve = jest.fn<(...args: any[]) => Promise<any>>()
const mockIntentRetrieve = jest.fn<(...args: any[]) => Promise<any>>()
const mockRefundCreate = jest.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve({ id: 're_r8' }))
const mockChargeRetrieve = jest.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve({ amount: 31200, amount_refunded: 0, refunded: false }))

await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: mockSessionRetrieve } },
    paymentIntents: { retrieve: mockIntentRetrieve },
    refunds: { create: mockRefundCreate },
    charges: { retrieve: mockChargeRetrieve },
  },
}))

const { default: app } = await import('../src/app')

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
})

afterAll(async () => {
  await databaseHelper.close()
})

const expireAt = () => new Date(Date.now() + 60 * 60 * 1000)
const from = () => { const d = new Date(); d.setDate(d.getDate() + 1); return d }
const to = () => { const d = from(); d.setDate(d.getDate() + 3); return d }

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  baseCurrency: env.BASE_CURRENCY,
  rentalTotal: 312,
  depositAmount: 950,
  amountDueNow: 312,
  amountDueNowInPaymentCurrency: 312,
  paymentCurrency: env.BASE_CURRENCY,
  mode: bookcarsTypes.CheckoutPaymentMode.Full,
  ...overrides,
})

let supplierId: string
let driverId: string
let locationId: string

const seedMembers = async () => {
  if (supplierId) return
  const name = nanoid()
  supplierId = await testHelper.createSupplier(`${name}@test.bookcars.ma`, name)
  const driver = new User({
    fullName: 'driver',
    email: testHelper.GetRandomEmail(),
    language: testHelper.LANGUAGE,
    type: bookcarsTypes.UserType.User,
  })
  await driver.save()
  driverId = driver._id.toString()
  locationId = await testHelper.createLocation('location en', 'location fr', testHelper.GetRandromObjectIdAsString())
}

const createCar = async () => {
  const car = new Car({
    name: 'BMW X1',
    supplier: supplierId,
    minimumAge: 21,
    locations: [testHelper.GetRandromObjectId()],
    dailyPrice: 78,
    deposit: 950,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true,
    seats: 6,
    doors: 5,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: 1000,
    cancellation: 0,
    amendments: 0,
    theftProtection: 9,
    collisionDamageWaiver: 12,
    fullInsurance: 20,
    additionalDriver: 20,
    range: bookcarsTypes.CarRange.Midi,
    rating: 4,
    multimedia: [bookcarsTypes.CarMultimedia.AndroidAuto],
  } as any)
  await car.save()
  return car
}

const createBooking = async (overrides: Record<string, unknown> = {}) => {
  const car = await createCar()
  const booking = new Booking({
    supplier: supplierId,
    car: car._id.toString(),
    driver: driverId,
    pickupLocation: locationId,
    dropOffLocation: locationId,
    from: from(),
    to: to(),
    status: bookcarsTypes.BookingStatus.Void,
    expireAt: expireAt(),
    cancellation: true,
    amendments: true,
    theftProtection: false,
    collisionDamageWaiver: false,
    fullInsurance: false,
    price: 312,
    financialSnapshot: snapshot(),
    additionalDriver: true,
    ...overrides,
  } as any)
  await booking.save()
  return booking
}

describe('GA R8 real 500s', () => {
  it('unknown temp car image on create-car is a 400, not a 500', async () => {
    await seedMembers()
    const token = await testHelper.signinAsAdmin()
    const plate = `R8-${nanoid(6).toUpperCase()}`
    const res = await appRequest(app)
      .post('/api/create-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        loggedUser: supplierId,
        name: 'BMW X1',
        licensePlate: plate,
        supplier: supplierId,
        minimumAge: 21,
        locations: [locationId],
        dailyPrice: 78,
        deposit: 950,
        available: false,
        type: bookcarsTypes.CarType.Diesel,
        gearbox: bookcarsTypes.GearboxType.Automatic,
        aircon: false,
        image: 'unknown-r8.jpg',
        seats: 5,
        doors: 4,
        fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
        mileage: -1,
        cancellation: 0,
        amendments: 0,
        theftProtection: 9,
        collisionDamageWaiver: 12,
        fullInsurance: 20,
        additionalDriver: 20,
        range: bookcarsTypes.CarRange.Mini,
        multimedia: [bookcarsTypes.CarMultimedia.Bluetooth],
        isDateBasedPrice: false,
        dateBasedPrices: [],
      })
    console.log(`[r8] create-car unknown image status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(400)
    // The failed create must not leave a car behind.
    expect(await Car.findOne({ licensePlate: plate })).toBeFalsy()

    const del = await appRequest(app)
      .post('/api/delete-temp-car-image/unknown-r8.jpg')
      .set(env.X_ACCESS_TOKEN, token)
    console.log(`[r8] delete-temp unknown image status=${del.statusCode} body=${del.text}`)
    expect(del.statusCode).toBe(404)
    await testHelper.signout(token)
  })

  it('paypal second create-order on the same booking does not 500', async () => {
    await seedMembers()
    const booking = await createBooking({
      financialSnapshot: snapshot({ rentalTotal: 234, amountDueNow: 234, amountDueNowInPaymentCurrency: 234, paymentCurrency: 'USD' }),
      price: 234,
    })
    const payload = {
      amount: 1,
      currency: 'USD',
      name: 'BMW X1',
      description: 'BMW X1',
      bookingId: booking._id.toString(),
    }
    mockCreateOrder.mockImplementation(() => Promise.resolve('ORDER-R8-1'))
    let res = await appRequest(app).post('/api/create-paypal-order').send(payload)
    console.log(`[r8] paypal first create status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(200)

    // Second create: the stored order's validity lookup fails the way
    // the R7 rerun saw it (lookup resolves nothing usable). A failed
    // lookup must create a fresh order, never 500.
    mockGetOrder.mockImplementation((() => undefined) as any)
    mockCreateOrder.mockImplementation(() => Promise.resolve('ORDER-R8-2'))
    res = await appRequest(app).post('/api/create-paypal-order').send({ ...payload, currency: 'xxxxxxxxxxxxxxx' })
    console.log(`[r8] paypal second create status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('ORDER-R8-2')

    // Third create: stored order still CREATED at PayPal — reuse it.
    mockGetOrder.mockImplementation(() => Promise.resolve({ id: 'ORDER-R8-2', status: 'CREATED' }))
    res = await appRequest(app).post('/api/create-paypal-order').send(payload)
    console.log(`[r8] paypal third create (reuse) status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('ORDER-R8-2')
    await booking.deleteOne()
  })

  it('stripe deposit finalisation does not 500 after a prior finalisation', async () => {
    await seedMembers()
    const sessionId = nanoid()
    const intentId = 'pi_r8_shared'
    const baseCurrency = env.BASE_CURRENCY.toLowerCase()
    const wireStripe = (bookingId: string) => {
      mockSessionRetrieve.mockImplementation(() => Promise.resolve({
        payment_status: 'paid',
        amount_total: 31200,
        currency: baseCurrency,
        payment_intent: intentId,
        metadata: { bookingId },
      }))
      mockIntentRetrieve.mockImplementation(() => Promise.resolve({
        id: intentId,
        status: 'succeeded',
        amount_received: 31200,
        currency: baseCurrency,
        metadata: { bookingId },
      }))
    }

    // First booking finalises (the R7 success case).
    const first = await createBooking({ sessionId })
    wireStripe(first._id.toString())
    let res = await appRequest(app).post(`/api/check-checkout-session/${sessionId}`)
    console.log(`[r8] stripe first finalise status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(200)
    await first.deleteOne()

    // Deposit booking, same session/intent ids as the R7 fixture.
    const deposit = await createBooking({ sessionId, isDeposit: true })
    wireStripe(deposit._id.toString())
    res = await appRequest(app).post(`/api/check-checkout-session/${sessionId}`)
    console.log(`[r8] stripe deposit finalise status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(200)
    const saved = await Booking.findById(deposit._id)
    expect(saved?.status).not.toBe(bookcarsTypes.BookingStatus.Void)
    await deposit.deleteOne()
  })

  it.each([
    ['car', () => ({ car: testHelper.GetRandromObjectId() })],
    ['supplier', () => ({ supplier: testHelper.GetRandromObjectId() })],
    ['driver', () => ({ driver: testHelper.GetRandromObjectId() })],
    ['pickupLocation', () => ({ pickupLocation: testHelper.GetRandromObjectId() })],
  ])('paypal check-order with missing %s is a 400, not a 500', async (_label, overrides) => {
    await seedMembers()
    const orderId = nanoid()
    const booking = await createBooking({ paypalOrderId: orderId, ...overrides() })
    mockGetOrder.mockImplementation(() => Promise.resolve({
      id: orderId,
      status: 'COMPLETED',
      purchase_units: [{
        invoice_id: booking._id.toString(),
        amount: { value: '312.00', currency_code: env.BASE_CURRENCY },
        payments: {
          captures: [{
            id: `CAPTURE-${nanoid(6)}`,
            status: 'COMPLETED',
            amount: { value: '312.00', currency_code: env.BASE_CURRENCY },
          }],
        },
      }],
    }))
    const res = await appRequest(app).post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
    console.log(`[r8] paypal missing ${_label} status=${res.statusCode} body=${res.text}`)
    expect(res.statusCode).toBe(400)
    await booking.deleteOne()
  })
})
