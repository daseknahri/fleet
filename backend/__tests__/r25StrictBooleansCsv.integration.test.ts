import 'dotenv/config'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import { escapeCsvCell } from '../src/utils/csv'
import { hasInvalidBookingFlags } from '../src/controllers/bookingController'

// R25 — paid-option/money flags must be JSON booleans ('false' is
// truthy and charged the option), CSV exports must not carry
// spreadsheet formulas from user-controlled text, and malformed ids
// on the public checkout/temp-delete surfaces are 400, never 500.
let SUPPLIER_ID: string
let TOKEN: string
const FAKE_ID = '64b64c2f4f1a2b3c4d5e6f70'
const FAKE_ID_2 = '64b64c2f4f1a2b3c4d5e6f71'

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
  const supplierName = testHelper.getSupplierName()
  const email = `${supplierName}@test.bookcars.ma`
  SUPPLIER_ID = await testHelper.createSupplier(email, supplierName)
  TOKEN = await testHelper.signin(email)
})

afterAll(async () => {
  await testHelper.signout(TOKEN)
  await testHelper.deleteSupplier(SUPPLIER_ID)
  await testHelper.close()
  await databaseHelper.close()
})

describe('R25 strict booleans + CSV (unit)', () => {
  it('option flags accept booleans/unset, reject coerced types', () => {
    expect(hasInvalidBookingFlags({ fullInsurance: true, cancellation: false })).toBe(false)
    expect(hasInvalidBookingFlags({})).toBe(false)
    expect(hasInvalidBookingFlags({ fullInsurance: null, cancellation: undefined })).toBe(false)
    for (const bad of ['false', 'true', 0, 1, [], {}]) {
      expect(hasInvalidBookingFlags({ fullInsurance: bad })).toBe(true)
      expect(hasInvalidBookingFlags({ additionalDriver: bad })).toBe(true)
    }
    expect(hasInvalidBookingFlags({ isPayedInFull: 'false' }, ['isDeposit', 'isPayedInFull'])).toBe(true)
    expect(hasInvalidBookingFlags({ isPayedInFull: true }, ['isDeposit', 'isPayedInFull'])).toBe(false)
  })

  it('CSV cells neutralise formulas, keep plain numbers numeric', () => {
    expect(escapeCsvCell('=2+5')).toBe('"\'=2+5"')
    expect(escapeCsvCell('+HYPERLINK("x")')).toBe('"\'+HYPERLINK(""x"")"')
    expect(escapeCsvCell('@SUM(A1:A9)')).toBe('"\'@SUM(A1:A9)"')
    expect(escapeCsvCell('  =2+5')).toBe('"\'  =2+5"')
    expect(escapeCsvCell('-12.00')).toBe('"-12.00"')
    expect(escapeCsvCell('1200.50')).toBe('"1200.50"')
    expect(escapeCsvCell('Client "A"')).toBe('"Client ""A"""')
    expect(escapeCsvCell(null)).toBe('""')
    expect(escapeCsvCell(undefined)).toBe('""')
  })
})

describe('R25 strict booleans + malformed ids (HTTP)', () => {
  it('booking create rejects a string option flag', async () => {
    for (const bad of ['false', 0, 1]) {
      const res = await appRequest(app).post('/api/create-booking').set(env.X_ACCESS_TOKEN, TOKEN).send({
        booking: {
          supplier: SUPPLIER_ID,
          car: FAKE_ID,
          driver: FAKE_ID_2,
          pickupLocation: FAKE_ID,
          dropOffLocation: FAKE_ID,
          status: bookcarsTypes.BookingStatus.Pending,
          fullInsurance: bad,
        },
      })
      expect(res.status).toBe(400)
    }
  })

  it('checkout rejects malformed ids and string option flags with 400', async () => {
    const base = {
      supplier: SUPPLIER_ID,
      car: FAKE_ID,
      pickupLocation: FAKE_ID,
      dropOffLocation: FAKE_ID,
      from: new Date(Date.now() + 86400000).toISOString(),
      to: new Date(Date.now() + 2 * 86400000).toISOString(),
      status: bookcarsTypes.BookingStatus.Pending,
      price: 0,
    }
    const badCar = await appRequest(app).post('/api/checkout').send({ booking: { ...base, car: 'not-an-id' } })
    expect(badCar.status).toBe(400)
    const badFlag = await appRequest(app).post('/api/checkout').send({ booking: { ...base, fullInsurance: 'false' } })
    expect(badFlag.status).toBe(400)
    const missingLocation = await appRequest(app).post('/api/checkout').send({ booking: { ...base, pickupLocation: undefined } })
    expect(missingLocation.status).toBe(400)
  })

  it('delete-temp-booking rejects a malformed booking id with 400', async () => {
    const res = await appRequest(app).delete('/api/delete-temp-booking/not-an-id/some-session')
    expect(res.status).toBe(400)
    const okShape = await appRequest(app).delete(`/api/delete-temp-booking/${FAKE_ID}/some-session`)
    expect(okShape.status).toBe(200)
  })
})
