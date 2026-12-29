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
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'

//
// Configuration des mocks ESM avant l'importation de l'application
//
const mockGetOrder = jest.fn<(...args: any[]) => Promise<any>>()
const mockCreateOrder = jest.fn<(...args: any[]) => Promise<any>>()
// R8 five-hundreds: missing-member / mismatch check-order paths refund
// the capture before answering 400 - the mock must offer refundCapture
// or the refund itself faults and the answer degrades to 500.
const mockRefundCapture = jest.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve(undefined))

await jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: mockGetOrder,
  getToken: jest.fn(() => Promise.resolve('fake-token')),
  createOrder: mockCreateOrder,
  refundCapture: mockRefundCapture,
}))

const { default: app } = await import('../src/app')
const paypal = await import('../src/payment/paypal.js')

//
// Connecting and initializing the database before running the test suite
//
beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)
})

//
// Closing and cleaning the database connection after running the test suite
//
afterAll(async () => {
  await databaseHelper.close()
})

describe('POST /api/create-paypal-order', () => {
  it('should create paypal order', async () => {
    mockCreateOrder.mockImplementation(() => Promise.resolve('ORDER-MOCK-123'))

    const orderId = await paypal.createOrder('booking123', 100, 'USD', 'Test Name', 'Test Description', 'US')

    expect(orderId).toBe('ORDER-MOCK-123')
    expect(paypal.createOrder).toHaveBeenCalledWith(
      'booking123',
      100,
      'USD',
      'Test Name',
      'Test Description',
      'US'
    )

    // Create a real booking record to verify server-side price lookup.
    // It must be a live (unexpired) Void checkout carrying the server
    // financial snapshot - without expireAt/snapshot the endpoint
    // truthfully answers 204/400 before ever calling PayPal.
    const booking = new Booking({
      supplier: testHelper.GetRandromObjectId(),
      car: testHelper.GetRandromObjectId(),
      driver: testHelper.GetRandromObjectId(),
      pickupLocation: testHelper.GetRandromObjectId(),
      dropOffLocation: testHelper.GetRandromObjectId(),
      from: new Date(),
      to: new Date(),
      status: bookcarsTypes.BookingStatus.Void,
      expireAt: new Date(Date.now() + 60 * 60 * 1000),
      price: 234,
      financialSnapshot: {
        rentalTotal: 234,
        amountDueNow: 234,
        amountDueNowInPaymentCurrency: 234,
        paymentCurrency: 'USD',
        mode: bookcarsTypes.CheckoutPaymentMode.Full,
      },
    } as any)
    await booking.save()

    // test success (create paypal order)
    const payload: bookcarsTypes.CreatePayPalOrderPayload = {
      amount: 1, // Client sends manipulated amount, server uses booking.price (234)
      currency: 'USD',
      name: 'BMW X1',
      description: 'BMW X1',
      bookingId: booking._id.toString(),
    }
    let res = await appRequest(app)
      .post('/api/create-paypal-order')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)

    // test failure (create paypal order with non-existent booking)
    payload.bookingId = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .post('/api/create-paypal-order')
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test failure (create paypal order failure)
    mockCreateOrder.mockImplementation(() => Promise.reject(new Error('Simulated error')))

    await expect(paypal.createOrder('booking123', 100, 'USD', 'Test Name', 'Test Description', 'US')).rejects.toThrow('Simulated error')

    // R7 stale sweep: the order is server-priced from the booking
    // snapshot - a garbage client currency is ignored, not a 400.
    mockCreateOrder.mockImplementation(() => Promise.resolve('ORDER-MOCK-123'))
    payload.bookingId = booking._id.toString()
    payload.currency = 'xxxxxxxxxxxxxxx'
    res = await appRequest(app)
      .post('/api/create-paypal-order')
      .send(payload)
    expect(res.statusCode).toBe(200)

    await booking.deleteOne()
  })
})

describe('POST /api/check-paypal-order/:bookingId/:orderId', () => {
  it('should check paypal order', async () => {
    // test failure (order exists, booking exists and payment failed)
    const expireAt = new Date()
    expireAt.setSeconds(expireAt.getSeconds() + env.BOOKING_EXPIRE_AT)
    const from = new Date()
    from.setDate(from.getDate() + 1)
    const to = new Date(from)
    to.setDate(to.getDate() + 3)

    const supplierName = nanoid()
    const supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    const driver = new User({
      fullName: 'driver',
      email: testHelper.GetRandomEmail(),
      language: testHelper.LANGUAGE,
      type: bookcarsTypes.UserType.User,
    })
    await driver.save()

    const createTestCar = async () => {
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
        image: undefined,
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
        multimedia: [
          bookcarsTypes.CarMultimedia.AndroidAuto,
        ],
      })
      await car.save()
      return car
    }

    const car = await createTestCar()
    const carDeposit = await createTestCar()
    const carError = await createTestCar()
    const carExpired = await createTestCar()
    const carMissingMembers = await createTestCar()

    const locationId = await testHelper.createLocation('location en', 'location fr', testHelper.GetRandromObjectIdAsString())

    const orderId = nanoid()
    let booking = new Booking({
      supplier: supplierId,
      car: car._id.toString(),
      driver: driver._id.toString(),
      pickupLocation: locationId,
      dropOffLocation: locationId,
      from,
      to,
      status: bookcarsTypes.BookingStatus.Void,
      expireAt,
      cancellation: true,
      amendments: true,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
      additionalDriver: true,
    })
    let booking2: typeof booking | undefined
    let booking3: typeof booking | undefined

    try {
      await booking.save()


      const mockPayPalOrder = (overrides = {}, unitOverrides = {}) => ({
        // R7 stale sweep: check-paypal-order verifies order id + a
        // COMPLETED capture with matching amount/currency (F1).
        id: orderId,
        status: 'COMPLETED',
        purchase_units: [
          {
            invoice_id: booking._id.toString(),
            amount: {
              value: '312.00',
              currency_code: env.BASE_CURRENCY,
            },
            payments: {
              captures: [{
              id: 'CAPTURE-123',
              status: 'COMPLETED',
              amount: { value: '312.00', currency_code: env.BASE_CURRENCY },
            }],
            },
            ...unitOverrides,
          },
        ],
        ...overrides,
      })

      // test success
      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder()))

      await expect(paypal.getOrder('123')).resolves.toStrictEqual(mockPayPalOrder())
      expect(paypal.getOrder).toHaveBeenCalledWith('123')

      let res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(200)
      await testHelper.deleteNotifications(booking._id.toString())

      // test failure (price mismatch)
      await booking.deleteOne()
      booking = new Booking({
        supplier: supplierId,
        car: car._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder({}, {
        invoice_id: booking._id.toString(),
        amount: { value: '1.00', currency_code: env.BASE_CURRENCY },
      })))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
      // Mismatch with a completed capture refunds first: 409
      // refunded (respondMismatch), not the old bare 400.
      expect(res.statusCode).toBe(409)
      expect(res.text).toContain('Payment amount mismatch; the payment was refunded')

      // test failure (currency mismatch)
      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder({}, {
        invoice_id: booking._id.toString(),
        amount: { value: '312.00', currency_code: 'EUR' },
      })))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(409)
      expect(res.text).toContain('Payment currency mismatch; the payment was refunded')

      // test failure (invoice id / booking id mismatch)
      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder({}, {
        invoice_id: testHelper.GetRandromObjectIdAsString(),
      })))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(409)
      expect(res.text).toContain('Booking ID mismatch; the payment was refunded')

      // test success (deposit)
      await booking.deleteOne()
      booking = new Booking({
        supplier: supplierId,
        car: carDeposit._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        isDeposit: true,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder({}, {
        invoice_id: booking._id.toString(),
      })))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(200)
      await testHelper.deleteNotifications(booking._id.toString())

      // test failure (paypal order error)
      await booking.deleteOne()
      booking = new Booking({
        supplier: supplierId,
        car: carError._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking.save()

      mockGetOrder.mockImplementation(() => Promise.reject(new Error('Simulated error')))

      await expect(paypal.getOrder('123')).rejects.toThrow('Simulated error')
      expect(paypal.getOrder).toHaveBeenCalledWith('123')

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${orderId}`)
      // Provider lookup failure is 503 unavailable + support
      // review (deliberate), not the old silent 204.
      expect(res.statusCode).toBe(503)

      // test failure (booking exists, order does not exist)
      mockGetOrder.mockImplementation(() => Promise.resolve(undefined))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking._id.toString()}/${testHelper.GetRandromObjectIdAsString()}`)
      expect(res.statusCode).toBe(204)

      // test failure (payment expired)
      booking2 = new Booking({
        supplier: supplierId,
        car: carExpired._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking2.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder(
        { status: 'EXPIRED' },
        { invoice_id: booking2!._id.toString() }
      )))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking2._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(400)
      const b = await Booking.findById(booking2._id.toString())
      expect(b).toBeFalsy()
      booking2 = undefined

      // test failure (missing members)
      booking3 = new Booking({
        supplier: supplierId,
        car: testHelper.GetRandromObjectId(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking3.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder(
        {},
        { invoice_id: booking3!._id.toString() }
      )))

      await expect(paypal.getOrder('123')).resolves.toStrictEqual(mockPayPalOrder({}, { invoice_id: booking3._id.toString() }))
      expect(paypal.getOrder).toHaveBeenCalledWith('123')

      // car missing
      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking3._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(400)

      // supplier missing
      await booking3.deleteOne()
      booking3 = new Booking({
        supplier: testHelper.GetRandromObjectId(),
        car: carMissingMembers._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking3.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder(
        {},
        { invoice_id: booking3!._id.toString() }
      )))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking3._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(400)

      // driver missing
      await booking3.deleteOne()
      booking3 = new Booking({
        supplier: supplierId,
        car: carMissingMembers._id.toString(),
        driver: testHelper.GetRandromObjectId(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking3.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder(
        {},
        { invoice_id: booking3!._id.toString() }
      )))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking3._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(400)

      // pickupLocation missing
      await booking3.deleteOne()
      booking3 = new Booking({
        supplier: supplierId,
        car: carMissingMembers._id.toString(),
        driver: driver,
        pickupLocation: testHelper.GetRandromObjectId(),
        dropOffLocation: locationId,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Void,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        // R7 stale sweep: check-paypal-order verifies against the frozen
        // server snapshot (F1), not the legacy price field alone.
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        paypalOrderId: orderId,
        additionalDriver: true,
      })
      await booking3.save()

      mockGetOrder.mockImplementation(() => Promise.resolve(mockPayPalOrder(
        {},
        { invoice_id: booking3!._id.toString() }
      )))

      res = await appRequest(app)
        .post(`/api/check-paypal-order/${booking3._id.toString()}/${orderId}`)
      expect(res.statusCode).toBe(400)
    } catch (err) {
      console.error(err)
      throw new Error(`Error during /api/check-paypal-order/: ${err}`)
    } finally {
      await booking.deleteOne()
      if (booking2) {
        await booking2.deleteOne()
      }
      if (booking3) {
        await booking3.deleteOne()
      }
      await car.deleteOne()
      await carDeposit.deleteOne()
      await carError.deleteOne()
      await carExpired.deleteOne()
      await carMissingMembers.deleteOne()
      await driver.deleteOne()
      await Notification.deleteMany({ user: driver._id.toString() })
      await NotificationCounter.deleteMany({ user: driver._id.toString() })
      await testHelper.deleteLocation(locationId)
      await testHelper.deleteSupplier(supplierId)
    }

    // test failure (booking does not exist)
    let res = await appRequest(app)
      .post(`/api/check-paypal-order/${testHelper.GetRandromObjectIdAsString()}/${testHelper.GetRandromObjectIdAsString()}`)
    expect(res.statusCode).toBe(204)

    // test failure (lost db connection)
    try {
      databaseHelper.close()
      res = await appRequest(app)
        .post(`/api/check-paypal-order/${testHelper.GetRandromObjectIdAsString()}/${testHelper.GetRandromObjectIdAsString()}`)
      expect(res.statusCode).toBe(400)
    } catch (err) {
      console.error(err)
    } finally {
      const dbRes = await databaseHelper.connect(env.DB_URI, false, false)
      expect(dbRes).toBeTruthy()
    }
  })
})
