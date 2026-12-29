import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import fs from 'node:fs'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import * as env from '../src/config/env.config'
import Booking from '../src/models/Booking'
import BankDetails from '../src/models/BankDetails'
import * as helper from '../src/utils/helper'
import * as logger from '../src/utils/logger'

//
// R13 Wave B Group C2 (ROB-03/04/05/06) — forced-failure status tests.
//
// Mocks ESM before importing the application (same pattern as
// paypal.test.ts).
//
const mockCreateOrder = jest.fn<(...args: any[]) => Promise<any>>()

jest.unstable_mockModule('../src/payment/paypal.js', () => ({
  getOrder: jest.fn(() => Promise.resolve({})),
  getToken: jest.fn(() => Promise.resolve('fake-token')),
  createOrder: mockCreateOrder,
}))

const { default: app } = await import('../src/app')

beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
})

afterAll(async () => {
  await testHelper.close()
  await databaseHelper.close()
})

const makeVoidBooking = async (withSnapshot: boolean) => {
  const from = new Date()
  from.setDate(from.getDate() + 1)
  const to = new Date(from)
  to.setDate(to.getDate() + 2)
  const expireAt = new Date()
  expireAt.setDate(expireAt.getDate() + 1)
  const booking = new Booking({
    supplier: testHelper.GetRandromObjectId(),
    car: testHelper.GetRandromObjectId(),
    driver: testHelper.GetRandromObjectId(),
    pickupLocation: testHelper.GetRandromObjectId(),
    dropOffLocation: testHelper.GetRandromObjectId(),
    from,
    to,
    expireAt,
    status: bookcarsTypes.BookingStatus.Void,
    price: 234,
    ...(withSnapshot
      ? {
        financialSnapshot: {
          version: 1,
          baseCurrency: env.BASE_CURRENCY,
          paymentCurrency: env.BASE_CURRENCY,
          mode: bookcarsTypes.CheckoutPaymentMode.Full,
          rentalTotal: 234,
          depositAmount: 0,
          amountDueNow: 234,
          amountDueNowInPaymentCurrency: 234,
          quotedAt: new Date(),
        },
      }
      : {}),
  })
  await booking.save()
  return booking
}

describe('R13-ROB-06 provider failure is a server error', () => {
  it('forced PayPal failure on create-paypal-order answers 500, not 400', async () => {
    const booking = await makeVoidBooking(true)
    try {
      mockCreateOrder.mockImplementation(() => Promise.reject(new Error('Simulated provider failure')))
      const res = await appRequest(app)
        .post('/api/create-paypal-order')
        .send({
          amount: 234,
          currency: env.BASE_CURRENCY,
          name: 'Test Car',
          description: 'Test Car',
          bookingId: booking._id.toString(),
        })
      expect(res.statusCode).toBe(500)
    } finally {
      await booking.deleteOne()
    }
  })
})

describe('R13-ROB-06 DB failure is a server error', () => {
  it('forced DB failure on get bank-details answers 500, not 400', async () => {
    const token = await testHelper.signinAsAdmin()
    jest.spyOn(BankDetails, 'findOne').mockImplementation(() => {
      throw new Error('DB failure')
    })
    try {
      const res = await appRequest(app)
        .get('/api/bank-details')
        .set(env.X_ACCESS_TOKEN, token)
      expect(res.statusCode).toBe(500)
      // The message is i18n ERROR in BC_DEFAULT_LANGUAGE (fr in the
      // gate harness, en in the baseline runner); either proves the
      // generic server-error body, which is the ROB-06 point.
      expect(res.text).toMatch(/Internal Error|Erreur interne/)
    } finally {
      jest.restoreAllMocks()
    }
  })
})

describe('R13-ROB-06 validation failures still answer 400', () => {
  it('create-paypal-order with no payable amount still answers 400 with the specific message', async () => {
    const booking = await makeVoidBooking(false)
    try {
      const res = await appRequest(app)
        .post('/api/create-paypal-order')
        .send({
          amount: 234,
          currency: env.BASE_CURRENCY,
          name: 'Test Car',
          description: 'Test Car',
          bookingId: booking._id.toString(),
        })
      expect(res.statusCode).toBe(400)
      expect(res.text).toContain('Booking has no payable checkout amount')
    } finally {
      await booking.deleteOne()
    }
  })

  it('validate-email with an invalid email still answers 400', async () => {
    const res = await appRequest(app)
      .post('/api/validate-email')
      .send({ email: 'not-an-email' })
    expect(res.statusCode).toBe(400)
  })
})

describe('R13-ROB-04 error log carries no IBAN', () => {
  it('bankDetails.upsert error path writes a redacted log line', async () => {
    // testHelper.initializeLogger() disables logging by default, so
    // re-enable it here: the assertion is about the written log line.
    logger.enableLogging()
    const token = await testHelper.signinAsAdmin()
    const uniqueIban = `C2REDACT${Date.now().toString().slice(-8)}`
    const sentId = testHelper.GetRandromObjectIdAsString()
    const logPath = path.join(process.cwd(), 'logs', 'error.log')

    jest.spyOn(BankDetails, 'findById').mockImplementation(() => {
      throw new Error('DB failure')
    })
    try {
      const res = await appRequest(app)
        .post('/api/upsert-bank-details')
        .set(env.X_ACCESS_TOKEN, token)
        .send({
          _id: sentId,
          accountHolder: 'C2 Test',
          bankName: 'C2 Bank',
          iban: uniqueIban,
          swiftBic: 'C2TESTXX',
          showBankDetailsPage: false,
        })
      expect(res.statusCode).toBe(500)
    } finally {
      jest.restoreAllMocks()
      logger.disableLogging()
    }

    // Winston flushes the file write asynchronously, and parallel
    // suites share this file, so poll for OUR line by content (the
    // sent _id is unique to this test), not by file-size delta — a
    // size slice races with other workers' writes and can lag
    // several seconds under parallel load.
    let fileText = ''
    for (let i = 0; i < 30; i++) {
      await helper.delay(500)
      if (fs.existsSync(logPath)) {
        fileText = fs.readFileSync(logPath, 'utf8')
        if (fileText.includes(sentId)) {
          break
        }
      }
    }
    expect(fileText).toContain(sentId)
    expect(fileText).toContain('[bankDetails.upsert]')
    // The IBAN is unique to this test: its absence from the whole
    // file proves no unredacted write happened anywhere.
    expect(fileText).not.toContain(uniqueIban)
    // The redacted form of our own line is present.
    const lineStart = fileText.indexOf(sentId)
    expect(fileText.slice(Math.max(0, lineStart - 2000), lineStart + 500)).toContain('[REDACTED]')
  })
})
