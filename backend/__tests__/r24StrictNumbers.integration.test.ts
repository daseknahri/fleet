import 'dotenv/config'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import { validateInspectionFields } from '../src/utils/contractLifecycle'
import { isValidCommission } from '../src/utils/agentCommission'

// R24 — remaining amount/reading type-coercion paths. Money and
// inspection readings must be JSON numbers: true->[1], [100]->100,
// '100' and ''->0 casts hid caller bugs ('' odometer even defeated
// the handover-required gate). Admin forms already send numbers.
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

describe('R24 strict numbers (unit)', () => {
  it('inspection odometer/fuel must be JSON numbers', () => {
    const photo = { photoFiles: ['handover.jpg'] }
    for (const bad of ['', '50000', true, [50000], { value: 50000 }]) {
      expect(validateInspectionFields({ ...photo, odometer: bad, fuelLevel: 50 }, bookcarsTypes.InspectionType.Handover).ok).toBe(false)
      expect(validateInspectionFields({ ...photo, odometer: 50000, fuelLevel: bad }, bookcarsTypes.InspectionType.Handover).ok).toBe(false)
    }
    const good = validateInspectionFields({ ...photo, odometer: 50000, fuelLevel: 50 }, bookcarsTypes.InspectionType.Handover)
    expect(good.ok).toBe(true)
    if (good.ok) {
      expect(good.value.odometer).toBe(50000)
      expect(good.value.fuelLevel).toBe(50)
    }
  })

  it('commission value must be a JSON number', () => {
    for (const bad of ['10', true, [10], '', null, undefined]) {
      expect(isValidCommission(bookcarsTypes.CommissionMode.Percent, bad)).toBe(false)
    }
    expect(isValidCommission(bookcarsTypes.CommissionMode.Percent, 10)).toBe(true)
    expect(isValidCommission(bookcarsTypes.CommissionMode.Percent, 101)).toBe(false)
  })
})

describe('R24 strict numbers (HTTP)', () => {
  it('agency return-settings rates reject coerced types, accept numbers', async () => {
    for (const bad of [true, [100], '100', { value: 100 }]) {
      const res = await appRequest(app).put('/api/agency-return-settings').set(env.X_ACCESS_TOKEN, TOKEN).send({ oneWayFee: bad })
      expect(res.status).toBe(400)
    }
    const ok = await appRequest(app).put('/api/agency-return-settings').set(env.X_ACCESS_TOKEN, TOKEN).send({ oneWayFee: 25 })
    expect(ok.status).toBe(200)
    const cleared = await appRequest(app).put('/api/agency-return-settings').set(env.X_ACCESS_TOKEN, TOKEN).send({ oneWayFee: null })
    expect(cleared.status).toBe(200)
  })

  it('booking create rejects a coerced price type', async () => {
    for (const bad of [true, [100], '100', '']) {
      const res = await appRequest(app).post('/api/create-booking').set(env.X_ACCESS_TOKEN, TOKEN).send({
        booking: {
          supplier: SUPPLIER_ID,
          car: FAKE_ID,
          driver: FAKE_ID_2,
          pickupLocation: FAKE_ID,
          dropOffLocation: FAKE_ID,
          status: bookcarsTypes.BookingStatus.Pending,
          price: bad,
        },
      })
      expect(res.status).toBe(400)
    }
  })
})
