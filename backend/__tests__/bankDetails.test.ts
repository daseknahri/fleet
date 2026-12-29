import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import BankDetails from '../src/models/BankDetails'
import mongoose from 'mongoose'

let bankDetails: bookcarsTypes.BankDetails | null = null
let id: string

//
// Connecting and initializing the database before running the test suite
//
beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()

  bankDetails = await BankDetails.findOne()
  if (bankDetails) {
    await BankDetails.deleteMany()
  }
})

//
// Closing and cleaning the database connection after running the test suite
//
afterAll(async () => {
  if (!bankDetails || (id && (new mongoose.Types.ObjectId(bankDetails?._id)).equals(id))) {
    await BankDetails.deleteOne({ _id: id })
  }
  if (bankDetails) {
    await BankDetails.deleteMany()
    const _bankDetails = new BankDetails({
      accountHolder: bankDetails.accountHolder,
      bankName: bankDetails.bankName,
      iban: bankDetails.iban,
      swiftBic: bankDetails.swiftBic,
      showBankDetailsPage: bankDetails.showBankDetailsPage,
    })
    await _bankDetails.save()
  }
  await testHelper.close()
  await databaseHelper.close()
})

describe('POST /api/upsert-bank-details', () => {
  it('should upsert bank settings', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success with no bank details. F8 / W5 S5: IBAN (mod-97) +
    // SWIFT/BIC are validated server-side, so the fixtures are real
    // valid values - random ObjectId strings are correctly refused 400.
    let payload: bookcarsTypes.UpsertBankDetailsPayload = {
      accountHolder: testHelper.GetRandromObjectIdAsString(),
      bankName: testHelper.GetRandromObjectIdAsString(),
      iban: 'FR1420041010050500013M02606',
      swiftBic: 'BNPAFRPP',
      showBankDetailsPage: false,
    }

    let res = await appRequest(app)
      .post('/api/upsert-bank-details')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    id = res.body._id
    expect(res.body._id).toBeTruthy()
    expect(res.body.accountHolder).toBe(payload.accountHolder)
    expect(res.body.bankName).toBe(payload.bankName)
    expect(res.body.iban).toBe(payload.iban)
    expect(res.body.swiftBic).toBe(payload.swiftBic)
    expect(res.body.showBankDetailsPage).toBe(payload.showBankDetailsPage)

    // test success with bank details
    payload = {
      _id: res.body._id,
      accountHolder: testHelper.GetRandromObjectIdAsString(),
      bankName: testHelper.GetRandromObjectIdAsString(),
      iban: 'DE89370400440532013000',
      swiftBic: 'DEUTDEFF',
      showBankDetailsPage: true,
    }
    res = await appRequest(app)
      .post('/api/upsert-bank-details')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.accountHolder).toBe(payload.accountHolder)
    expect(res.body.bankName).toBe(payload.bankName)
    expect(res.body.iban).toBe(payload.iban)
    expect(res.body.swiftBic).toBe(payload.swiftBic)
    expect(res.body.showBankDetailsPage).toBe(payload.showBankDetailsPage)

    // an invalid IBAN is refused 400 and stores nothing new
    res = await appRequest(app)
      .post('/api/upsert-bank-details')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ ...payload, iban: 'FR00INVALIDIBAN' })
    expect(res.statusCode).toBe(400)

    // test failure
    jest.spyOn(BankDetails, 'findById').mockImplementation(() => {
      throw new Error('DB failure')
    })
    res = await appRequest(app)
      .post('/api/upsert-bank-details')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    // R13-ROB-06 — a DB failure is a server error now (500), not a
    // client error.
    expect(res.statusCode).toBe(500)
    // Caught errors are sanitised: the internal DB message is logged,
    // never returned to the caller.
    expect(res.text).toContain('Internal Error')
    expect(res.text).not.toContain('DB failure')
    jest.restoreAllMocks()
  })
})

describe('GET /api/bank-details', () => {
  it('should get bank settings', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .get('/api/bank-details')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body.accountHolder).toBeTruthy()
    expect(res.body.bankName).toBeTruthy()
    expect(res.body.iban).toBeTruthy()
    expect(res.body.swiftBic).toBeTruthy()
    expect(res.body.showBankDetailsPage).toBeTruthy()

    // test failure
    jest.spyOn(BankDetails, 'findOne').mockImplementation(() => {
      throw new Error('DB failure')
    })
    res = await appRequest(app)
      .get('/api/bank-details')
      .set(env.X_ACCESS_TOKEN, token)
    // R13-ROB-06 — a DB failure is a server error now (500), not a
    // client error.
    expect(res.statusCode).toBe(500)
    expect(res.text).toContain('Internal Error')
    expect(res.text).not.toContain('DB failure')
    jest.restoreAllMocks()
  })
})
