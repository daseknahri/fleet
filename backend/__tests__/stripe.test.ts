import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import { nanoid } from 'nanoid'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import * as env from '../src/config/env.config'
import Booking from '../src/models/Booking'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'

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

describe('POST /api/create-checkout-session', () => {
  it('should create checkout session', async () => {
    jest.resetModules()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        customers: {
          list: jest.fn(() =>
            Promise.resolve({
              data: [{ id: 'cus_123', email: receiptEmail }],
            })
          ),
          create: jest.fn(() =>
            Promise.resolve({
              id: 'cus_new_456',
              email: 'new@example.com',
              name: 'John Doe',
            })
          ),
        },
        checkout: {
          sessions: {
            create: jest.fn(() =>
              Promise.resolve({
                id: 'cs_test_123',
                status: 'open',
                url: 'https://mocked-stripe-session.com',
                client_secret: nanoid(),
              })
            ),
          },
        },
      },
    }))
    let stripeAPI = (await import('../src/payment/stripe.js')).default

    let session = await stripeAPI.checkout.sessions.create({})

    expect(session.id).toBe('cs_test_123')
    expect(stripeAPI.checkout.sessions.create).toHaveBeenCalled()

    // test success (create checkout session with non existant user)
    let receiptEmail = testHelper.GetRandomEmail()
    let payload: bookcarsTypes.CreatePaymentPayload = {
      amount: 234,
      currency: env.BASE_CURRENCY.toLowerCase(),
      receiptEmail,
      customerName: 'John Doe',
      locale: 'en',
      name: 'BMW X1',
      description: 'BookCars Testing Service',
    }
    let res = await appRequest(app)
      .post('/api/create-checkout-session')
      .send(payload)
    // Direct session creation is gone (410): sessions are created
    // from a server-priced booking checkout only.
    expect(res.statusCode).toBe(410)
    expect(res.text).toContain('server-priced booking checkout')

    // test success (create checkout session with existant user)
    try {
      res = await appRequest(app)
        .post('/api/create-checkout-session')
        .send(payload)
      expect(res.statusCode).toBe(410)
    } catch (err) {
      console.error(err)
    } finally {
      // const customers = await stripeAPI.customers.list({ email: receiptEmail })
      // if (customers.data.length > 0) {
      //   for (const customer of customers.data) {
      //     await stripeAPI.customers.del(customer._id.toString())
      //   }
      // }
    }

    // test success (create new user)
    jest.resetModules()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        customers: {
          list: jest.fn(() =>
            Promise.resolve({
              data: [],
            })
          ),
          create: jest.fn(() =>
            Promise.resolve({
              id: 'cus_new_456',
              email: 'new@example.com',
              name: 'John Doe',
            })
          ),
        },
        checkout: {
          sessions: {
            create: jest.fn(() =>
              Promise.resolve({
                id: 'cs_test_123',
                status: 'open',
                url: 'https://mocked-stripe-session.com',
                client_secret: nanoid(),
              })
            ),
          },
        },
      },
    }))
    stripeAPI = (await import('../src/payment/stripe.js')).default

    session = await stripeAPI.checkout.sessions.create({})

    expect(session.id).toBe('cs_test_123')
    expect(stripeAPI.checkout.sessions.create).toHaveBeenCalled()

    // test success (create checkout session with non existant user)
    receiptEmail = testHelper.GetRandomEmail()
    res = await appRequest(app)
      .post('/api/create-checkout-session')
      .send(payload)
    expect(res.statusCode).toBe(410)

    // test failure (create checkout sessions failure)
    jest.resetModules()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        customers: {
          list: jest.fn(() =>
            Promise.reject(new Error('Stripe error'))
          ),
          create: jest.fn(() =>
            Promise.resolve({
              id: 'cus_new_456',
              email: 'new@example.com',
              name: 'John Doe',
            })
          ),
        },
        checkout: {
          sessions: {
            create: jest.fn(() =>
              Promise.resolve({
                id: 'cs_test_123',
                status: 'open',
                url: 'https://mocked-stripe-session.com',
                client_secret: nanoid(),
              })
            ),
          },
        },
      },
    }))
    stripeAPI = (await import('../src/payment/stripe.js')).default
    payload.receiptEmail = 'xxxxxxxxxxxxxxx'
    res = await appRequest(app)
      .post('/api/create-checkout-session')
      .send(payload)
    // Gone regardless of payload validity.
    expect(res.statusCode).toBe(410)
  })
})

describe('POST /api/check-checkout-session/:sessionId', () => {
  it('should check checkout session', async () => {
    const baseCurrency = env.BASE_CURRENCY.toLowerCase()

    // Mock Stripe: unknown session = resource_missing (404, not the
    // old silent 204 and not a live call with the fake test key);
    // a known session with no booking keeps the 204.
    const sessionId = nanoid()
    jest.resetModules()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        checkout: {
          sessions: {
            retrieve: jest.fn((id: string) => (id === sessionId
              ? Promise.resolve({ payment_status: 'unpaid', amount_total: 31200, currency: baseCurrency, metadata: {} })
              : Promise.reject(Object.assign(new Error('No such checkout.session'), { code: 'resource_missing', statusCode: 404 })))),
          },
        },
        paymentIntents: { retrieve: jest.fn() },
        refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
      },
    }))

    // test failure (checkout session does not exist)
    let res = await appRequest(app)
      .post('/api/check-checkout-session/xxxxxxxxxx')
    expect(res.statusCode).toBe(404)

    // test failure (checkout session exists but booking does not exist)
    res = await appRequest(app)
      .post(`/api/check-checkout-session/${sessionId}`)
    expect(res.statusCode).toBe(204)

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
    const carCanceled = await createTestCar()
    const carMissingMembers = await createTestCar()

    const locationId = await testHelper.createLocation('location en', 'location fr', testHelper.GetRandromObjectIdAsString())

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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
      additionalDriver: true,
      sessionId,
    })
    let booking2: typeof booking | undefined
    let booking3: typeof booking | undefined
    try {
      await booking.save()

      // test success
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.resolve({ payment_status: 'paid', amount_total: 31200, currency: baseCurrency, payment_intent: 'pi_test_123', metadata: { bookingId: booking._id.toString() } })),
            },
          },
          // R7 stale sweep: check-checkout-session now verifies the
          // succeeded intent against the snapshot before finalising.
          paymentIntents: {
            retrieve: jest.fn(() => Promise.resolve({
              id: 'pi_test_123',
              status: 'succeeded',
              amount_received: 31200,
              currency: baseCurrency,
              metadata: { bookingId: booking._id.toString() },
            })),
          },
          // R8 five-hundreds: refund paths (missing members, mismatch,
          // finalise failure) call refunds.create before answering.
          refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
          charges: { retrieve: jest.fn(async () => ({ amount: 31200, amount_refunded: 0, refunded: false })) },
        },
      }))

      let stripeAPI = (await import('../src/payment/stripe.js')).default
      
      await expect(stripeAPI.checkout.sessions.retrieve('123')).resolves.toStrictEqual({ payment_status: 'paid', amount_total: 31200, currency: baseCurrency, payment_intent: 'pi_test_123', metadata: { bookingId: booking._id.toString() } })

      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      expect(res.statusCode).toBe(200)
      await testHelper.deleteNotifications(booking._id.toString())

      // test failure (amount mismatch)
      await booking.deleteOne()
      booking = new Booking({
        supplier: supplierId,
        car: car._id.toString(),
        driver: driver._id.toString(),
        pickupLocation: locationId,
        dropOffLocation: locationId,
        from: new Date(2024, 2, 1),
        to: new Date(2024, 2, 4),
        status: bookcarsTypes.BookingStatus.Void,
        sessionId,
        expireAt,
        cancellation: true,
        amendments: true,
        theftProtection: false,
        collisionDamageWaiver: false,
        fullInsurance: false,
        price: 312,
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
      })
      await booking.save()
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.resolve({ payment_status: 'paid', amount_total: 1000, currency: baseCurrency, metadata: { bookingId: booking._id.toString() } })),
            },
          },
          refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
        },
      }))
      stripeAPI = (await import('../src/payment/stripe.js')).default
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      expect(res.statusCode).toBe(400)
      expect(res.text).toContain('Payment amount mismatch')
      let unconfirmedBooking = await Booking.findById(booking._id)
      expect(unconfirmedBooking?.status).not.toBe(bookcarsTypes.BookingStatus.Paid)

      // test failure (currency mismatch)
      const invalidCurrency = baseCurrency === 'usd' ? 'eur' : 'usd'
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.resolve({ payment_status: 'paid', amount_total: 31200, currency: invalidCurrency, metadata: { bookingId: booking._id.toString() } })),
            },
          },
          refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
        },
      }))
      stripeAPI = (await import('../src/payment/stripe.js')).default
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      expect(res.statusCode).toBe(400)
      expect(res.text).toContain('Payment currency mismatch')
      unconfirmedBooking = await Booking.findById(booking._id)
      expect(unconfirmedBooking?.status).not.toBe(bookcarsTypes.BookingStatus.Paid)

      // test failure (booking not found)
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${nanoid()}`)
      expect(res.statusCode).toBe(204)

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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId,
      })
      await booking.save()
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.resolve({ payment_status: 'paid', amount_total: 31200, currency: baseCurrency, payment_intent: 'pi_test_123', metadata: { bookingId: booking._id.toString() } })),
            },
          },
          // R7 stale sweep: check-checkout-session now verifies the
          // succeeded intent against the snapshot before finalising.
          paymentIntents: {
            retrieve: jest.fn(() => Promise.resolve({
              id: 'pi_test_123',
              status: 'succeeded',
              amount_received: 31200,
              currency: baseCurrency,
              metadata: { bookingId: booking._id.toString() },
            })),
          },
          // R8 five-hundreds: refund paths (missing members, mismatch,
          // finalise failure) call refunds.create before answering.
          refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
          charges: { retrieve: jest.fn(async () => ({ amount: 31200, amount_refunded: 0, refunded: false })) },
        },
      }))
      stripeAPI = (await import('../src/payment/stripe.js')).default
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      expect(res.statusCode).toBe(200)
      await testHelper.deleteNotifications(booking._id.toString())

      // test failure (stripe order error)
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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId,
      })
      await booking.save()
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.reject(new Error('Simulated error'))),
            },
          },
        },
      }))

      stripeAPI = (await import('../src/payment/stripe.js')).default

      await expect(stripeAPI.checkout.sessions.retrieve('123')).rejects.toThrow('Simulated error')
      expect(stripeAPI.checkout.sessions.retrieve).toHaveBeenCalledWith('123')

      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      // Provider retrieve failure is 503 unavailable + support
      // review (deliberate), not the old silent 204.
      expect(res.statusCode).toBe(503)
      jest.resetModules()

      // test failure (booking exists, order does not exist)
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.reject(Object.assign(new Error('No such checkout.session'), { code: 'resource_missing', statusCode: 404 }))),
            },
          },
          paymentIntents: { retrieve: jest.fn() },
          refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
        },
      }))
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      expect(res.statusCode).toBe(404)

      // test failure (payment canceled)
      // res = await appRequest(app)
      //   .post('/api/create-checkout-session')
      //   .send(payload)
      // expect(res.statusCode).toBe(200)
      // const { sessionId: sessionId2 } = res.body
      const sessionId2 = nanoid()
      booking2 = new Booking({
        supplier: supplierId,
        car: carCanceled._id.toString(),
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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId: sessionId2,
      })
      await booking2.save()
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.resolve({ payment_status: 'canceled', metadata: { bookingId: booking2?._id.toString() } })),
            },
          },
        },
      }))

      stripeAPI = (await import('../src/payment/stripe.js')).default

      await expect(stripeAPI.checkout.sessions.retrieve('123')).resolves.toMatchObject({ payment_status: 'canceled' })
      expect(stripeAPI.checkout.sessions.retrieve).toHaveBeenCalledWith('123')

      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId2}`)
      expect(res.statusCode).toBe(400)
      const b = await Booking.findById(booking2._id.toString())
      expect(b).toBeFalsy()
      booking2 = undefined
      jest.resetModules()

      // test failure (missing members)
      const sessionId3 = nanoid()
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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId: sessionId3,
      })
      await booking3.save()
      // R9 integrator: the paid session + succeeded intent verify
      // against each recreated booking3 snapshot (mutable holder),
      // so finalisation reaches the missing-member refusal, refunds,
      // and answers 400 - the behaviour under test.
      let missingMemberBookingId = booking3._id.toString()
      jest.resetModules()
      await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
        default: {
          checkout: {
            sessions: {
              retrieve: jest.fn(() => Promise.resolve({
                payment_status: 'paid',
                amount_total: 31200,
                currency: baseCurrency,
                payment_intent: 'pi_test_123',
                metadata: { bookingId: missingMemberBookingId },
              })),
            },
          },
          paymentIntents: {
            retrieve: jest.fn(() => Promise.resolve({
              id: 'pi_test_123',
              status: 'succeeded',
              amount_received: 31200,
              currency: baseCurrency,
              metadata: { bookingId: missingMemberBookingId },
            })),
          },
          // R8 five-hundreds: missing-member finalisation refunds first.
          refunds: { create: jest.fn(async () => ({ id: 're_test' })) },
          charges: { retrieve: jest.fn(async () => ({ amount: 31200, amount_refunded: 0, refunded: false })) },
        },
      }))

      stripeAPI = (await import('../src/payment/stripe.js')).default

      await expect(stripeAPI.checkout.sessions.retrieve('123')).resolves.toMatchObject({ payment_status: 'paid' })
      expect(stripeAPI.checkout.sessions.retrieve).toHaveBeenCalledWith('123')

      // car missing
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId3}`)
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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId: sessionId3,
      })
      await booking3.save()
      missingMemberBookingId = booking3._id.toString()
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId3}`)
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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId: sessionId3,
      })
      await booking3.save()
      missingMemberBookingId = booking3._id.toString()
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId3}`)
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
        financialSnapshot: {
          rentalTotal: 312,
          amountDueNow: 312,
          amountDueNowInPaymentCurrency: 312,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
        },
        additionalDriver: true,
        sessionId: sessionId3,
      })
      await booking3.save()
      missingMemberBookingId = booking3._id.toString()
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId3}`)
      expect(res.statusCode).toBe(400)
      jest.resetModules()
    } catch (err) {
      console.error(err)
      throw new Error(`Error during /api/check-checkout-session/: ${err}`)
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
      await carCanceled.deleteOne()
      await carMissingMembers.deleteOne()
      await driver.deleteOne()
      await Notification.deleteMany({ user: driver._id.toString() })
      await NotificationCounter.deleteMany({ user: driver._id.toString() })
      await testHelper.deleteLocation(locationId)
      await testHelper.deleteSupplier(supplierId)
    }

    // test failure (lost db connection)
    try {
      databaseHelper.close()
      res = await appRequest(app)
        .post(`/api/check-checkout-session/${sessionId}`)
      expect(res.statusCode).toBe(400)
    } catch (err) {
      console.error(err)
    } finally {
      const dbRes = await databaseHelper.connect(env.DB_URI, false, false)
      expect(dbRes).toBeTruthy()
    }
  })
})

describe('POST /api/create-payment-intent', () => {
  it('should create payment intents', async () => {
    jest.resetModules()
    const receiptEmail = testHelper.GetRandomEmail()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        customers: {
          list: jest.fn(() =>
            Promise.resolve({
              data: [{ id: 'cus_123', email: receiptEmail }],
            })
          ),
          create: jest.fn(() =>
            Promise.resolve({
              id: 'cus_new_456',
              email: 'new@example.com',
              name: 'John Doe',
            })
          ),
        },
        paymentIntents: {
          create: jest.fn(() =>
            Promise.resolve({
              id: 'pi_123456',
              status: 'succeeded',
              clientSecret: nanoid(),
            })
          ),
        },
      },
    }))
    let stripeAPI = (await import('../src/payment/stripe.js')).default

    let customer = await stripeAPI.customers.create({
      email: 'new@example.com',
      name: 'John Doe',
    })

    expect(customer.id).toBe('cus_new_456')
    expect(stripeAPI.customers.create).toHaveBeenCalled()

    //
    // Test create payment intent with non existant user
    //
    const payload: bookcarsTypes.CreatePaymentPayload = {
      amount: 234,
      currency: env.BASE_CURRENCY.toLowerCase(),
      receiptEmail,
      customerName: 'John Doe',
      locale: 'en',
      name: 'BookCars Testing Service',
      description: '',
    }
    let res = await appRequest(app)
      .post('/api/create-payment-intent')
      .send(payload)
    // Direct intent creation is gone (410), like checkout sessions.
    expect(res.statusCode).toBe(410)
    expect(res.text).toContain('server-priced booking checkout')

    //
    // Test create payment intent with existant user
    //
    try {
      res = await appRequest(app)
        .post('/api/create-payment-intent')
        .send(payload)
      expect(res.statusCode).toBe(410)
    } catch (err) {
      console.error(err)
    } finally {
      // const customers = await stripeAPI.customers.list({ email: receiptEmail })
      // if (customers.data.length > 0) {
      //   for (const customer of customers.data) {
      //     await stripeAPI.customers.del(customer._id.toString())
      //   }
      // }
    }

    //
    // Test success (create user)
    //
    jest.resetModules()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        customers: {
          list: jest.fn(() =>
            Promise.resolve({
              data: [],
            })
          ),
          create: jest.fn(() =>
            Promise.resolve({
              id: 'cus_new_456',
              email: 'new@example.com',
              name: 'John Doe',
            })
          ),
        },
        paymentIntents: {
          create: jest.fn(() =>
            Promise.resolve({
              id: 'pi_123456',
              status: 'succeeded',
              clientSecret: nanoid(),
            })
          ),
        },
      },
    }))
    stripeAPI = (await import('../src/payment/stripe.js')).default

    customer = await stripeAPI.customers.create({
      email: 'new@example.com',
      name: 'John Doe',
    })

    expect(customer.id).toBe('cus_new_456')
    expect(stripeAPI.customers.create).toHaveBeenCalled()
    res = await appRequest(app)
      .post('/api/create-payment-intent')
      .send(payload)
    expect(res.statusCode).toBe(410)

    //
    // Test create payment intent failure
    //
    jest.resetModules()
    await jest.unstable_mockModule('../src/payment/stripe.js', () => ({
      default: {
        customers: {
          list: jest.fn(() =>
            Promise.reject(new Error('Stripe Error'))
          ),
          create: jest.fn(() =>
            Promise.resolve({
              id: 'cus_new_456',
              email: 'new@example.com',
              name: 'John Doe',
            })
          ),
        },
        paymentIntents: {
          create: jest.fn(() =>
            Promise.resolve({
              id: 'pi_123456',
              status: 'succeeded',
              clientSecret: nanoid(),
            })
          ),
        },
      },
    }))
    stripeAPI = (await import('../src/payment/stripe.js')).default

    payload.receiptEmail = 'xxxxxxxxxxxxxxx'
    res = await appRequest(app)
      .post('/api/create-payment-intent')
      .send(payload)
    expect(res.statusCode).toBe(410)
  })
})
