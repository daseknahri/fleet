import 'dotenv/config'
import { appRequest } from './appRequest'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import * as helper from '../src/utils/helper'
import { invalidUserProfileField } from '../src/controllers/userController'

// R26 — malformed profile/car/location input used to surface as
// Mongoose ValidationError/CastError (or a path.basename /
// validator throw) 500s. It is a 400 naming the field now.
let SUPPLIER_ID: string
let TOKEN: string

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

describe('R26 validation 400s (unit)', () => {
  it('isValidEmail/isValidPhone never throw on non-strings', () => {
    for (const bad of [{ $gt: '' }, ['a@b.co'], 42, null, undefined, true]) {
      expect(helper.isValidEmail(bad)).toBe(false)
      expect(helper.isValidPhone(bad)).toBe(false)
    }
    expect(helper.isValidEmail('a@b.co')).toBe(true)
  })

  it('invalidUserProfileField names the bad field, passes a valid profile', () => {
    const ok = { email: 'a@b.co', fullName: 'A B', phone: '', language: 'fr', birthDate: '1990-01-01' }
    expect(invalidUserProfileField(ok)).toBeNull()
    expect(invalidUserProfileField({ ...ok, email: 'not-an-email' })).toBe('email')
    expect(invalidUserProfileField({ ...ok, email: { $gt: '' } })).toBe('email')
    expect(invalidUserProfileField({ ...ok, fullName: '' })).toBe('fullName')
    expect(invalidUserProfileField({ ...ok, fullName: { x: 1 } })).toBe('fullName')
    expect(invalidUserProfileField({ ...ok, phone: 'abc' })).toBe('phone')
    expect(invalidUserProfileField({ ...ok, language: 'english' })).toBe('language')
    expect(invalidUserProfileField({ ...ok, birthDate: 'not-a-date' })).toBe('birthDate')
  })
})

describe('R26 validation 400s (HTTP)', () => {
  it('signup rejects malformed profile input with 400, never 500', async () => {
    const base = { email: 'r26-signup@test.bookcars.ma', password: 'Secret123!', fullName: 'R26 Probe' }
    for (const payload of [
      { ...base, email: 'not-an-email' },
      { ...base, email: { $gt: '' } },
      { email: base.email, password: base.password },
      { ...base, fullName: { x: 1 } },
      { ...base, phone: 'abc' },
      { ...base, language: 'english' },
    ]) {
      const res = await appRequest(app).post('/api/sign-up').send(payload)
      expect(res.status).toBe(400)
    }
  })

  it('validate-email and resend-link reject a non-string email with 400', async () => {
    const validate = await appRequest(app).post('/api/validate-email').send({ email: { $gt: '' } })
    expect(validate.status).toBe(400)
    const resend = await appRequest(app).post('/api/resend-link').set(env.X_ACCESS_TOKEN, TOKEN).send({ email: { $gt: '' } })
    expect(resend.status).toBe(400)
  })

  it('admin create-user rejects a malformed email with 400', async () => {
    const res = await appRequest(app).post('/api/create-user').set(env.X_ACCESS_TOKEN, TOKEN)
      .send({ email: 'bad', fullName: 'Probe', type: 'user', supplier: SUPPLIER_ID })
    expect(res.status).toBe(400)
  })

  it('car create rejects a numeric image / missing name with 400', async () => {
    const base = { supplier: SUPPLIER_ID, licensePlate: 'R26-TEST-1', name: 'Probe Car', dailyPrice: 100, locations: [] }
    const numericImage = await appRequest(app).post('/api/create-car').set(env.X_ACCESS_TOKEN, TOKEN)
      .send({ ...base, image: 123 })
    expect(numericImage.status).toBe(400)
    const missingName = await appRequest(app).post('/api/create-car').set(env.X_ACCESS_TOKEN, TOKEN)
      .send({ ...base, name: undefined, image: 'x.jpg' })
    expect(missingName.status).toBe(400)
  })

  it('location create rejects a numeric image / non-array parkingSpots with 400', async () => {
    const base = { supplier: SUPPLIER_ID, names: [{ language: 'en', name: 'Probe Loc' }] }
    const numericImage = await appRequest(app).post('/api/create-location').set(env.X_ACCESS_TOKEN, TOKEN)
      .send({ ...base, image: 123 })
    expect(numericImage.status).toBe(400)
    const badSpots = await appRequest(app).post('/api/create-location').set(env.X_ACCESS_TOKEN, TOKEN)
      .send({ ...base, parkingSpots: 'x' })
    expect(badSpots.status).toBe(400)
  })
})
