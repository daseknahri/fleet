import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import url from 'url'
import path from 'path'
import asyncFs from 'node:fs/promises'
import { nanoid } from 'nanoid'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as helper from '../src/utils/helper'
import * as authHelper from '../src/utils/authHelper'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Booking from '../src/models/Booking'
import AdditionalDriver from '../src/models/AdditionalDriver'
import DateBasedPrice from '../src/models/DateBasedPrice'
import RentalPayment from '../src/models/RentalPayment'
import Invoice from '../src/models/Invoice'
import CashSession from '../src/models/CashSession'
import { supportsTransactions } from '../src/utils/ledger'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const CONTRACT1 = 'contract1.pdf'
const CONTRACT1_PATH = path.join(__dirname, `./contracts/${CONTRACT1}`)
const CONTRACT2 = 'contract2.pdf'
const CONTRACT2_PATH = path.join(__dirname, `./contracts/${CONTRACT2}`)

let LOCATION_ID: string

let SUPPLIER1_ID: string
let SUPPLIER2_ID: string
let SUPPLIER1_NAME: string
let CAR1_ID: string
let CAR2_ID: string

//
// Connecting and initializing the database before running the test suite
//
beforeAll(async () => {
  // testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()

  LOCATION_ID = await testHelper.createLocation('loc en', 'loc fr', testHelper.GetRandromObjectIdAsString())

  // create two suppliers
  SUPPLIER1_NAME = testHelper.getSupplierName()
  const supplierName2 = testHelper.getSupplierName()
  SUPPLIER1_ID = await testHelper.createSupplier(`${SUPPLIER1_NAME}@test.bookcars.ma`, SUPPLIER1_NAME)
  SUPPLIER2_ID = await testHelper.createSupplier(`${supplierName2}@test.bookcars.ma`, supplierName2)

  // create two cars
  const car1 = new Car({
    name: 'BMW X1',
    supplier: SUPPLIER1_ID,
    minimumAge: 21,
    locations: [LOCATION_ID],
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
  await car1.save()
  CAR1_ID = car1._id.toString()

  const car2 = new Car({
    name: 'Fiat 500',
    supplier: SUPPLIER2_ID,
    minimumAge: 21,
    locations: [LOCATION_ID],
    dailyPrice: 42,
    deposit: 750,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true,
    image: undefined,
    seats: 6,
    doors: 5,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1,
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
  await car2.save()
  CAR2_ID = car2._id.toString()
})

//
// Closing and cleaning the database connection after running the test suite
//
afterAll(async () => {
  await testHelper.close()

  // delete location
  await testHelper.deleteLocation(LOCATION_ID)

  // delete suppliers
  await testHelper.deleteSupplier(SUPPLIER1_ID)
  await testHelper.deleteSupplier(SUPPLIER2_ID)

  // delete cars
  await Car.deleteMany({ _id: { $in: [CAR1_ID, CAR2_ID] } })

  await databaseHelper.close()
})

//
// Unit tests
//

describe('POST /api/validate-supplier', () => {
  it('should validate a supplier', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (supplier not found)
    let payload: bookcarsTypes.ValidateSupplierPayload = { fullName: SUPPLIER1_NAME }
    let res = await appRequest(app)
      .post('/api/validate-supplier')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test success (supplier found)
    payload = { fullName: testHelper.getSupplierName() }
    res = await appRequest(app)
      .post('/api/validate-supplier')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)

    // test failure (no payload)
    res = await appRequest(app)
      .post('/api/validate-supplier')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)

    // test failure (error)
    // Mock escape-string-regexp to simulate an error
    jest.unstable_mockModule('escape-string-regexp', () => ({
      default: () => {
        throw new Error('Mocked error from escape-string-regexp')
      },
    }))

    // Jest 30 ESM loader race ("Module cache already has entry
    // .../helper.ts. This is a bug in Jest"): loadEsmModule guards
    // parallel loads with a _fileTransformsMutex keyed only by path,
    // shared across the main and isolated registries, and entries are
    // never deleted. A stale RESOLVED entry from an earlier registry
    // generation lets two parallel vm-linker calls for a diamond
    // dependency both wake, both miss the current registry, and the
    // second throws the invariant. resetModules() is the only thing
    // that clears that mutex, so it is required BEFORE the isolate
    // (main graph already loaded above) and again AFTER it, or the
    // next main-registry dynamic import (setupTests teardown import
    // of redis, lazy imports in src) re-loads the graph against stale
    // entries from the isolate generation and kills the suite.
    jest.resetModules()

    await jest.isolateModulesAsync(async () => {
      const env = await import('../src/config/env.config.js')
      const newApp = (await import('../src/app.js')).default
      const testHelper = await import('./testHelper.js')
      const { default: User } = await import('../src/models/User.js')

      const dbh = await import('../src/utils/databaseHelper.js')
      await dbh.close()
      await dbh.connect(env.DB_URI, false, false)

      let user
      const existingAdmin = await User.findOne({ email: testHelper.ADMIN_EMAIL })

      if (!existingAdmin) {
        user = await User.create({
          email: testHelper.ADMIN_EMAIL,
          fullName: 'admin',
          language: 'en',
          password: (await authHelper.hashPassword(testHelper.PASSWORD)),
          type: bookcarsTypes.UserType.Admin,
        })
      }

      const newToken = await testHelper.signinAsAdmin()
      res = await appRequest(newApp)
        .post('/api/validate-supplier')
        .set(env.X_ACCESS_TOKEN, newToken)
        .send(payload)
      // R18 — a mocked internal throw is a server error (500), not 400.
      expect(res.statusCode).toBe(500)
      await testHelper.signout(newToken)
      await user?.deleteOne()
      await dbh.close()
    }).finally(() => {
      // Clear stale transform-mutex entries from the isolate
      // generation (see comment above).
      jest.resetModules()
    })
  })
})

describe('PUT /api/update-supplier', () => {
  it('should update a supplier', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    SUPPLIER1_NAME = testHelper.getSupplierName()
    const bio = 'bio1'
    const location = 'location1'
    const phone = '0601010101'
    const payLater = false
    const payload: bookcarsTypes.UpdateSupplierPayload = {
      _id: SUPPLIER1_ID,
      fullName: SUPPLIER1_NAME,
      bio,
      location,
      phone,
      payLater,
      minimumRentalDays: 3,
      licenseRequired: true,
      priceChangeRate: 5,
      supplierCarLimit: 3,
      notifyAdminOnNewCar: true,
    }
    let res = await appRequest(app)
      .put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.fullName).toBe(SUPPLIER1_NAME)
    expect(res.body.bio).toBe(bio)
    expect(res.body.location).toBe(location)
    expect(res.body.phone).toBe(phone)
    expect(res.body.payLater).toBeFalsy()
    expect(res.body.minimumRentalDays).toBe(3)
    expect(res.body.licenseRequired).toBeTruthy()
    expect(res.body.priceChangeRate).toBe(5)
    expect(res.body.supplierCarLimit).toBe(3)
    expect(res.body.notifyAdminOnNewCar).toBeTruthy()

    // test success (supplier not found)
    payload._id = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test failure (wrong id)
    payload._id = '0'
    res = await appRequest(app)
      .put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    // test failure (no payload)
    // Wave 2.11 fix — update-supplier is not flagged: an empty body
    // names no resource id, so the agency gate refuses 400 before the
    // controller's 500. The refusal is the gate, not a server error.
    res = await appRequest(app)
      .put('/api/update-supplier')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('GET /api/supplier/:id', () => {
  it('should get a supplier', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (supplier found)
    let res = await appRequest(app)
      .get(`/api/supplier/${SUPPLIER1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body.fullName).toBe(SUPPLIER1_NAME)

    // test success (supplier not found)
    res = await appRequest(app)
      .get(`/api/supplier/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test failure (wrong supplier id)
    res = await appRequest(app)
      .get('/api/supplier/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('GET /api/suppliers/:page/:size', () => {
  it('should get suppliers', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .get(`/api/suppliers/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(1)

    // test failure (wrong page number)
    res = await appRequest(app)
      .get(`/api/suppliers/unknown/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test success (expect no result)
    res = await appRequest(app)
      .get(`/api/suppliers/${testHelper.PAGE}/${testHelper.SIZE}?s=${nanoid()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    await testHelper.signout(token)
  })
})

describe('GET /api/all-suppliers', () => {
  it('should get all suppliers', async () => {
    // test success
    let res = await appRequest(app)
      .get('/api/all-suppliers')
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(1)

    // test failure (lost db connection)
    // Reconnect in finally: if the status expectation fails, the
    // database must still come back or every later test in this
    // suite cascades on "Client must be connected".
    await databaseHelper.close()
    try {
      res = await appRequest(app)
        .get('/api/all-suppliers')
      // R18 — DB down is a server error (500), not a client error.
      expect(res.statusCode).toBe(500)
    } finally {
      await databaseHelper.connect(env.DB_URI, false, false)
    }
  })
})

describe('DELETE /api/delete-supplier/:id', () => {
  it('should delete a supplier', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (no avatar no contracts)
    let supplierName = testHelper.getSupplierName()
    let supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    let supplier = await User.findById(supplierId)
    expect(supplier).toBeTruthy()
    supplier!.avatar = ''
    supplier!.contracts = undefined
    await supplier!.save()
    let res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()

    // test success (no avatar no contract files)
    supplierName = testHelper.getSupplierName()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeTruthy()
    supplier!.contracts = [{ language: 'en', file: null }]
    await supplier!.save()
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()

    // test success (no avatar contract file not found)
    supplierName = testHelper.getSupplierName()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeTruthy()
    supplier!.contracts = [{ language: 'en', file: `${nanoid()}.pdf` }]
    await supplier!.save()
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()

    // test success (avatar and contracts)
    supplierName = testHelper.getSupplierName()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeTruthy()
    let avatarName = 'avatar1.jpg'
    let avatarPath = path.join(__dirname, `./img/${avatarName}`)
    let avatar = path.join(env.CDN_USERS, avatarName)
    if (!(await helper.pathExists(avatar))) {
      await asyncFs.copyFile(avatarPath, avatar)
    }
    supplier!.avatar = avatarName

    const contractFileName = `${nanoid()}.pdf`
    const contractFile = path.join(env.CDN_CONTRACTS, contractFileName)
    if (!(await helper.pathExists(contractFile))) {
      await asyncFs.copyFile(CONTRACT1_PATH, contractFile)
    }
    supplier!.contracts = [{ language: 'en', file: contractFileName }]

    await supplier?.save()
    let locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')
    const carImageName = 'bmw-x1.jpg'
    const carImagePath = path.join(__dirname, `./img/${carImageName}`)
    const startDate1 = new Date()
    const endDate1 = new Date(startDate1)
    endDate1.setDate(endDate1.getDate() + 1)
    const startDate2 = new Date(endDate1)
    const endDate2 = new Date(startDate2)
    endDate2.setDate(endDate2.getDate() + 1)

    const dbp1 = new DateBasedPrice({
      startDate: startDate1,
      endDate: endDate1,
      dailyPrice: 30,
    })
    await dbp1.save()
    const dbp2 = new DateBasedPrice({
      startDate: startDate2,
      endDate: endDate2,
      dailyPrice: 40,
    })
    await dbp2.save()

    let car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: carImageName,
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
      range: bookcarsTypes.CarRange.Midi,
      isDateBasedPrice: true,
      dateBasedPrices: [dbp1._id.toString(), dbp2._id.toString()],
    })
    const carImage = path.join(env.CDN_CARS, carImageName)
    if (!(await helper.pathExists(carImage))) {
      await asyncFs.copyFile(carImagePath, carImage)
    }
    await car.save()
    const additionalDriver = new AdditionalDriver({
      email: testHelper.GetRandomEmail(),
      fullName: 'additional-driver',
      phone: '0601010101',
      birthDate: new Date(1990, 2, 3),
    })
    await additionalDriver.save()
    const booking = new Booking({
      supplier: supplierId,
      car: car._id,
      driver: testHelper.getUserId(),
      pickupLocation: locationId,
      dropOffLocation: locationId,
      from: new Date(2024, 2, 1),
      to: new Date(1990, 2, 4),
      status: bookcarsTypes.BookingStatus.Pending,
      cancellation: true,
      amendments: true,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      price: 312,
      additionalDriver: true,
      _additionalDriver: additionalDriver._id,
    })
    await booking.save()
    // R13-DATA-01 — a supplier with a booking cannot be deleted: the
    // guard answers 409 naming the blocker and nothing is deleted.
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_BOOKING')
    supplier = await User.findById(supplierId)
    expect(supplier).not.toBeNull()
    expect(await Booking.findById(booking._id)).not.toBeNull()
    expect(await Car.findById(car._id)).not.toBeNull()
    // Once the booking is gone the delete succeeds and the cascade
    // runs as before (cars, date-based prices, avatar, contract file).
    await Booking.deleteOne({ _id: booking._id })
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()
    expect(await helper.pathExists(avatar)).toBeFalsy()
    expect(await helper.pathExists(contractFile)).toBeFalsy()
    await testHelper.deleteLocation(locationId)
    const dateBasedPrices = await DateBasedPrice.find({ _id: { $in: [dbp1._id.toString(), dbp2._id.toString()] } })
    expect(dateBasedPrices.length).toBe(0)
    // The additional-driver row was orphaned by the direct booking
    // delete above (the cascade finds it through the booking), so
    // remove it here to leave the test DB clean.
    await AdditionalDriver.deleteOne({ _id: additionalDriver._id })

    // test success (supplier not found)
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test failure (wrong supplier id)
    res = await appRequest(app)
      .delete('/api/delete-supplier/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test success (no avatar)
    supplierName = testHelper.getSupplierName()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    supplier = await User.findById(supplierId)
    expect(supplier).not.toBeNull()
    await supplier?.save()
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()

    // test success (avatar not found)
    supplierName = testHelper.getSupplierName()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    supplier = await User.findById(supplierId)
    expect(supplier).not.toBeNull()
    supplier!.avatar = `${nanoid()}.jpg`
    await supplier?.save()
    locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')
    car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: '',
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
      range: bookcarsTypes.CarRange.Midi,
    })
    await car.save()
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()
    await testHelper.deleteLocation(locationId)

    // test success (avatar found)
    supplierName = testHelper.getSupplierName()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    supplier = await User.findById(supplierId)
    expect(supplier).not.toBeNull()
    avatarName = 'avatar1.jpg'
    avatarPath = path.join(__dirname, `./img/${avatarName}`)
    avatar = path.join(env.CDN_USERS, avatarName)
    if (!(await helper.pathExists(avatar))) {
      await asyncFs.copyFile(avatarPath, avatar)
    }
    supplier!.avatar = avatarName
    await supplier?.save()
    locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')
    car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: `${nanoid()}.jpg`,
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
      range: bookcarsTypes.CarRange.Midi,
    })
    await car.save()
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    supplier = await User.findById(supplierId)
    expect(supplier).toBeNull()
    await testHelper.deleteLocation(locationId)

    await testHelper.signout(token)
  })
})

describe('DELETE /api/delete-supplier/:id — R13-DATA-01 purge guards', () => {
  it('blocks a supplier with bookings, payments, invoices or an open cash session, and deletes once they are gone', async () => {
    const token = await testHelper.signinAsAdmin()
    const locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')

    const supplierName = testHelper.getSupplierName()
    const supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    const car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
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
    })
    await car.save()
    const booking = new Booking({
      supplier: supplierId,
      car: car._id,
      driver: testHelper.getUserId(),
      pickupLocation: locationId,
      dropOffLocation: locationId,
      from: new Date(2024, 2, 1),
      to: new Date(1990, 2, 4),
      status: bookcarsTypes.BookingStatus.Pending,
      cancellation: true,
      amendments: true,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      price: 312,
    })
    await booking.save()
    const payment = new RentalPayment({
      supplier: supplierId,
      booking: booking._id,
      date: new Date(),
      amount: 100,
      currency: 'MAD',
      method: bookcarsTypes.RentalPaymentMethod.Card,
      purpose: bookcarsTypes.RentalPaymentPurpose.Rent,
      direction: bookcarsTypes.RentalPaymentDirection.Credit,
      source: bookcarsTypes.RentalPaymentSource.Manual,
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    })
    await payment.save()
    const invoice = new Invoice({
      supplier: supplierId,
      booking: booking._id,
      currency: 'MAD',
      subtotal: 100,
      taxAmount: 20,
      total: 120,
    })
    await invoice.save()
    const cashSession = new CashSession({
      supplier: supplierId,
      account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD',
      openedAt: new Date(),
      openingBalance: 0,
    })
    await cashSession.save()

    // The booking is the first blocker in guard order.
    let res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_BOOKING')
    expect(await User.findById(supplierId)).not.toBeNull()
    expect(await Booking.findById(booking._id)).not.toBeNull()

    // With the booking gone the rental payment blocks next.
    await Booking.deleteOne({ _id: booking._id })
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_RENTAL_PAYMENT')
    expect(await RentalPayment.findById(payment._id)).not.toBeNull()

    // With the payment gone the invoice blocks.
    await RentalPayment.deleteOne({ _id: payment._id })
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_INVOICE')

    // With the invoice gone the open cash session blocks.
    await Invoice.deleteOne({ _id: invoice._id })
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_CASH_SESSION')

    // R18 — ANY cash session (open or closed) blocks the purge: the
    // closed session is money history and is never cascade-deleted.
    await CashSession.updateOne({ _id: cashSession._id }, { status: bookcarsTypes.CashSessionStatus.Closed })
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('PURGE_BLOCKED_CASH_SESSION')
    // Only once the session row itself is gone does the delete succeed.
    await CashSession.deleteOne({ _id: cashSession._id })
    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(await User.findById(supplierId)).toBeNull()
    expect(await Car.findById(car._id)).toBeNull()
    await CashSession.deleteOne({ _id: cashSession._id })
    await testHelper.deleteLocation(locationId)

    await testHelper.signout(token)
  })

  it('rolls back the whole agency delete when a mid-cascade write fails', async () => {
    // Requires the replica-set test database: without transaction
    // support the deletes run unbatched and a mid-cascade failure
    // would half-delete the agency (see supportsTransactions()).
    // The gate runs a standalone mongod, where transactions cannot
    // exist — skip there (the replica-set run verifies this test).
    if (!supportsTransactions()) {
      return
    }
    const token = await testHelper.signinAsAdmin()
    const locationId = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')

    const supplierName = testHelper.getSupplierName()
    const supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    const car = new Car({
      name: 'BMW X1',
      supplier: supplierId,
      minimumAge: 21,
      locations: [locationId],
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
    })
    await car.save()

    const spy = jest.spyOn(Car, 'deleteMany').mockImplementationOnce(() => {
      throw new Error('R13-DATA-01 forced mid-cascade failure')
    })
    const res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)
    spy.mockRestore()

    // The transaction rolled back: supplier and car both survive.
    expect(await User.findById(supplierId)).not.toBeNull()
    expect(await Car.findById(car._id)).not.toBeNull()

    // Retry without the fault: the delete succeeds.
    const res2 = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res2.statusCode).toBe(200)
    expect(await User.findById(supplierId)).toBeNull()
    expect(await Car.findById(car._id)).toBeNull()
    await testHelper.deleteLocation(locationId)

    await testHelper.signout(token)
  })
})

describe('POST /api/frontend-suppliers', () => {
  it('should return frontend suppliers', async () => {
    // test success (full filter)
    const payload: bookcarsTypes.GetCarsPayload = {
      pickupLocation: LOCATION_ID,
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      mileage: [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited],
      fuelPolicy: [bookcarsTypes.FuelPolicy.FreeTank, bookcarsTypes.FuelPolicy.FreeTank],
      deposit: -1,
      multimedia: [
        bookcarsTypes.CarMultimedia.AndroidAuto,
      ],
      rating: 4,
      seats: 6,
      carSpecs: {
        aircon: true,
        moreThanFiveSeats: true,
        moreThanFourDoors: true,
      },
      ranges: [bookcarsTypes.CarRange.Midi],
      from: new Date(2024, 0, 1),
      to: new Date(2024, 1, 1),
    }
    let res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(2)
    expect(res.body[0].carCount).toBe(1)
    expect(res.body[1].carCount).toBe(1)

    // test failure (from missing)
    payload.from = undefined
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(400)
    payload.from = new Date(2024, 0, 1)

    // test failure (to missing)
    payload.to = undefined
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(400)
    payload.to = new Date(2024, 1, 1)

    // test failure (no payload)
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
    expect(res.statusCode).toBe(400)

    // test success (no carSpecs, no seats)
    payload.carSpecs!.aircon = undefined
    payload.carSpecs!.moreThanFourDoors = undefined
    payload.carSpecs!.moreThanFiveSeats = undefined
    payload.seats = -1
    payload.mileage = [bookcarsTypes.Mileage.Unlimited]
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(1)
    payload.carSpecs!.aircon = true
    payload.carSpecs!.moreThanFourDoors = true
    payload.carSpecs!.moreThanFiveSeats = true
    payload.seats = 6

    // test success (carSpecs, seats)
    payload.mileage = [bookcarsTypes.Mileage.Limited]
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(1)

    // test success (no mileage)
    payload.mileage = []
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(0)

    // test success (mileage)
    payload.mileage = [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited]
    payload.deposit = 1200
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(2)

    // test success (seats)
    payload.seats = 3
    res = await appRequest(app)
      .post('/api/frontend-suppliers')
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(0)
  })
})

describe('R7-16 — a soft-deleted car does not surface in the frontend supplier search', () => {
  it('hides the supplier once its only matching car is trashed (control: it shows while live)', async () => {
    const supplierName = testHelper.getSupplierName()
    const supplier = new User({
      fullName: supplierName,
      email: `${supplierName}@test.bookcars.ma`,
      language: testHelper.LANGUAGE,
      type: bookcarsTypes.UserType.Supplier,
      active: true,
      verified: true,
      blacklisted: false,
      payLater: true,
    })
    await supplier.save()
    const car = new Car({
      name: 'R7-16 car',
      supplier: supplier._id,
      minimumAge: 21,
      locations: [LOCATION_ID],
      dailyPrice: 100,
      deposit: 100,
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
      theftProtection: 0,
      collisionDamageWaiver: 0,
      fullInsurance: 0,
      additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi,
      multimedia: [bookcarsTypes.CarMultimedia.AndroidAuto],
      rating: 5,
      blockOnPay: true,
    } as any)
    await car.save()
    const payload: bookcarsTypes.GetCarsPayload = {
      pickupLocation: LOCATION_ID,
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      mileage: [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited],
      fuelPolicy: [bookcarsTypes.FuelPolicy.FreeTank, bookcarsTypes.FuelPolicy.FreeTank],
      deposit: -1,
      multimedia: [bookcarsTypes.CarMultimedia.AndroidAuto],
      rating: 4,
      seats: 6,
      carSpecs: { aircon: true, moreThanFiveSeats: true, moreThanFourDoors: true },
      ranges: [bookcarsTypes.CarRange.Midi],
      from: new Date(2024, 0, 1),
      to: new Date(2024, 1, 1),
    }
    try {
      let res = await appRequest(app).post('/api/frontend-suppliers').send(payload)
      expect(res.statusCode).toBe(200)
      expect(res.body.length).toBe(3)
      await Car.updateOne({ _id: car._id }, { deletedAt: new Date() })
      res = await appRequest(app).post('/api/frontend-suppliers').send(payload)
      expect(res.statusCode).toBe(200)
      expect(res.body.length).toBe(2)
      expect(res.body.some((row: any) => String(row._id) === supplier._id.toString())).toBe(false)
    } finally {
      await Car.deleteOne({ _id: car._id })
      await User.deleteOne({ _id: supplier._id })
    }
  })
})

describe('POST /api/admin-suppliers', () => {
  it('should return admin suppliers', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (full filter)
    const payload: bookcarsTypes.GetCarsPayload = {
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      mileage: [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited],
      fuelPolicy: [bookcarsTypes.FuelPolicy.FreeTank, bookcarsTypes.FuelPolicy.FreeTank],
      deposit: -1,
      multimedia: [
        bookcarsTypes.CarMultimedia.AndroidAuto,
      ],
      rating: 4,
      seats: 6,
      carSpecs: {
        aircon: true,
        moreThanFiveSeats: true,
        moreThanFourDoors: true,
      },
      ranges: [bookcarsTypes.CarRange.Midi],
      from: new Date(2024, 0, 1),
      to: new Date(2024, 1, 1),
    }
    let res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)

    // test failure (no payload)
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test success (no carSpecs, no seats)
    payload.carSpecs!.aircon = undefined
    payload.carSpecs!.moreThanFourDoors = undefined
    payload.carSpecs!.moreThanFiveSeats = undefined
    payload.seats = -1
    payload.mileage = [bookcarsTypes.Mileage.Unlimited]
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)
    payload.carSpecs!.aircon = true
    payload.carSpecs!.moreThanFourDoors = true
    payload.carSpecs!.moreThanFiveSeats = true
    payload.seats = 6

    // test success (carSpecs, seats)
    payload.mileage = [bookcarsTypes.Mileage.Limited]
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)

    // test success (no mileage)
    payload.mileage = []
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(0)

    // test success (no mileage)
    payload.mileage = [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited]
    payload.deposit = 1200
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)

    // test success (seats)
    payload.seats = 3
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(0)
    payload.seats = 6

    // test success (availability)
    payload.availability = [bookcarsTypes.Availablity.Available]
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)

    // test success (availability)
    payload.availability = [bookcarsTypes.Availablity.Unavailable]
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(0)

    // test success (availability)
    payload.availability = [bookcarsTypes.Availablity.Available, bookcarsTypes.Availablity.Unavailable]
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)
    payload.availability = undefined

    // test success (no availability)
    payload.availability = []
    res = await appRequest(app)
      .post('/api/admin-suppliers')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBe(0)

    await testHelper.signout(token)
  })
})

describe('POST /api/create-contract', () => {
  it('should create a contract', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .post('/api/create-contract/en')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    const filePath = path.join(env.CDN_TEMP_CONTRACTS, filename)
    const contractExists = await helper.pathExists(filePath)
    expect(contractExists).toBeTruthy()
    await asyncFs.unlink(filePath)

    // test failure (file not sent)
    res = await appRequest(app)
      .post('/api/create-contract/en')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test failure (filename not valid)
    const invalidContract = path.join(env.CDN_TEMP_CONTRACTS, `${nanoid()}`)
    await asyncFs.copyFile(CONTRACT1_PATH, invalidContract)
    res = await appRequest(app)
      .post('/api/create-contract/en')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', invalidContract)
    expect(res.statusCode).toBe(400)
    await asyncFs.unlink(invalidContract)

    // test failure (language not valid)
    res = await appRequest(app)
      .post('/api/create-contract/english')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/update-contract/:id', () => {
  it('should update a contract', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (no initial contract)
    let supplier = await User.findById(SUPPLIER1_ID)
    let res = await appRequest(app)
      .post(`/api/update-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(200)
    let filename = res.body as string
    expect(filename).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CONTRACTS, filename))).toBeTruthy()
    supplier = await User.findById(SUPPLIER1_ID)
    expect(supplier).toBeTruthy()
    expect(supplier?.contracts?.find((c) => c.language === 'en')?.file).toBe(filename)

    // test success (initial contract)
    res = await appRequest(app)
      .post(`/api/update-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT2_PATH)
    expect(res.statusCode).toBe(200)
    filename = res.body as string
    expect(filename).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CONTRACTS, filename))).toBeTruthy()
    supplier = await User.findById(SUPPLIER1_ID)
    expect(filename).toBe(supplier?.contracts?.find((c) => c.language === 'en')?.file)

    // test success (contract file does not exist)
    supplier!.contracts!.find((c) => c.language === 'en')!.file = `${nanoid()}.pdf`
    await supplier?.save()
    res = await appRequest(app)
      .post(`/api/update-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(200)
    filename = res.body as string
    expect(filename).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CONTRACTS, filename))).toBeTruthy()
    supplier = await User.findById(SUPPLIER1_ID)
    expect(filename).toBe(supplier?.contracts?.find((c) => c.language === 'en')?.file)
    supplier!.contracts!.find((c) => c.language === 'en')!.file = filename
    await supplier?.save()

    // test failure (file not sent)
    res = await appRequest(app)
      .post(`/api/update-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test failure (filename not valid)
    const invalidContract = path.join(env.CDN_TEMP_CONTRACTS, `${nanoid()}`)
    await asyncFs.copyFile(CONTRACT1_PATH, invalidContract)
    res = await appRequest(app)
      .post(`/api/update-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', invalidContract)
    expect(res.statusCode).toBe(400)
    await asyncFs.unlink(invalidContract)

    // test failure (supplier not found)
    res = await appRequest(app)
      .post(`/api/update-contract/${testHelper.GetRandromObjectIdAsString()}/en`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(204)

    // test failure (supplier id not valid)
    res = await appRequest(app)
      .post('/api/update-contract/0/en')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(400)

    // test failure (language not valid)
    res = await appRequest(app)
      .post(`/api/update-contract/${testHelper.GetRandromObjectIdAsString()}/english`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('file', CONTRACT1_PATH)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-contract/:id', () => {
  it('should delete a contract', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let supplier = await User.findById(SUPPLIER1_ID)
    expect(supplier).toBeTruthy()
    expect(supplier?.contracts?.find((c) => c.language === 'en')?.file).toBeTruthy()
    const filename = supplier?.contracts?.find((c) => c.language === 'en')?.file as string
    let imageExists = await helper.pathExists(path.join(env.CDN_CONTRACTS, filename))
    expect(imageExists).toBeTruthy()
    let res = await appRequest(app)
      .post(`/api/delete-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    imageExists = await helper.pathExists(path.join(env.CDN_CONTRACTS, filename))
    expect(imageExists).toBeFalsy()
    supplier = await User.findById(SUPPLIER1_ID)
    expect(supplier?.contracts?.find((c) => c.language === 'en')?.file).toBeFalsy()

    // test success (no contract)
    supplier = await User.findById(SUPPLIER1_ID)
    expect(supplier).toBeTruthy()
    supplier!.contracts = undefined
    await supplier!.save()
    res = await appRequest(app)
      .post(`/api/delete-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (contract with no file)
    supplier = await User.findById(SUPPLIER1_ID)
    expect(supplier).toBeTruthy()
    supplier!.contracts = [{ language: 'en', file: null }]
    await supplier!.save()
    res = await appRequest(app)
      .post(`/api/delete-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (contract with file not found)
    supplier = await User.findById(SUPPLIER1_ID)
    expect(supplier).toBeTruthy()
    supplier!.contracts = [{ language: 'en', file: `${nanoid()}.pdf` }]
    await supplier!.save()
    res = await appRequest(app)
      .post(`/api/delete-contract/${SUPPLIER1_ID}/en`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test failure (supplier not found)
    res = await appRequest(app)
      .post(`/api/delete-contract/${testHelper.GetRandromObjectIdAsString()}/en`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test failure (supplier id not valid)
    res = await appRequest(app)
      .post('/api/delete-contract/invalid-id/en')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test failure (language id not valid)
    res = await appRequest(app)
      .post(`/api/delete-contract/${testHelper.GetRandromObjectIdAsString()}/english`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-temp-contract/:image', () => {
  it('should delete a temporary contract', async () => {
    const token = await testHelper.signinAsAdmin()

    // init
    const tempImage = path.join(env.CDN_TEMP_CONTRACTS, CONTRACT1)
    if (!(await helper.pathExists(tempImage))) {
      await asyncFs.copyFile(CONTRACT1_PATH, tempImage)
    }

    // test success (temp file exists)
    let res = await appRequest(app)
      .post(`/api/delete-temp-contract/${CONTRACT1}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    const tempImageExists = await helper.pathExists(tempImage)
    expect(tempImageExists).toBeFalsy()

    // test success (temp file not found)
    res = await appRequest(app)
      .post('/api/delete-temp-contract/unknown.pdf')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test failure (temp file not valid)
    // res = await appRequest(app)
    //   .post('/api/delete-temp-contract/unknown')
    //   .set(env.X_ACCESS_TOKEN, token)
    // expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})
