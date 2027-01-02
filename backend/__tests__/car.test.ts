import 'dotenv/config'
import { appRequest } from './appRequest'
import url from 'url'
import path from 'path'
import asyncFs from 'node:fs/promises'
import { nanoid } from 'nanoid'
import { jest } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import * as databaseHelper from '../src/utils/databaseHelper'
import app from '../src/app'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import * as helper from '../src/utils/helper'
import Car from '../src/models/Car'
import AgencyReturnSettings from '../src/models/AgencyReturnSettings'
import Booking from '../src/models/Booking'
import DateBasedPrice from '../src/models/DateBasedPrice'
import User from '../src/models/User'
import NotificationCounter from '../src/models/NotificationCounter'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const IMAGE1 = 'bmw-x1.jpg'
const IMAGE1_PATH = path.join(__dirname, `./img/${IMAGE1}`)
const IMAGE2 = 'bmw-x5.jpg'
const IMAGE2_PATH = path.join(__dirname, `./img/${IMAGE2}`)

let SUPPLIER1_ID: string
let SUPPLIER2_ID: string
let LOCATION1_ID: string
let LOCATION2_ID: string
let CAR1_ID: string
let CAR2_ID: string

//
// Connecting and initializing the database before running the test suite
//
beforeAll(async () => {
  testHelper.initializeLogger()

  await databaseHelper.connect(env.DB_URI, false, false)

  await testHelper.initialize()

  // create two suppliers
  const supplierName1 = testHelper.getSupplierName()
  SUPPLIER1_ID = await testHelper.createSupplier(`${supplierName1}@test.bookcars.ma`, supplierName1)
  const supplierName2 = testHelper.getSupplierName()
  SUPPLIER2_ID = await testHelper.createSupplier(`${supplierName2}@test.bookcars.ma`, supplierName2)

  // create two locations
  LOCATION1_ID = await testHelper.createLocation('Location 1 EN', 'Location 1 FR')
  LOCATION2_ID = await testHelper.createLocation('Location 2 EN', 'Location 2 FR')
})

//
// Closing and cleaning the database connection after running the test suite
//
afterAll(async () => {
  await testHelper.close()

  // delete suppliers
  await testHelper.deleteSupplier(SUPPLIER1_ID)
  await testHelper.deleteSupplier(SUPPLIER2_ID)

  // delete locations
  await testHelper.deleteLocation(LOCATION1_ID)
  await testHelper.deleteLocation(LOCATION2_ID)

  await databaseHelper.close()
})

//
// Unit tests
//

describe('POST /api/create-car', () => {
  it('should create a car', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const tempImage = path.join(env.CDN_TEMP_CARS, IMAGE1)
    if (!(await helper.pathExists(tempImage))) {
      await asyncFs.copyFile(IMAGE1_PATH, tempImage)
    }
    const admin = await User.findOne({ email: env.ADMIN_EMAIL, type: bookcarsTypes.UserType.Admin })
    expect(admin).toBeTruthy()
    let notificationCounter = await NotificationCounter.findOne({ user: admin!._id })
    const notificationCount = notificationCounter?.count || 0
    await NotificationCounter.deleteMany({ user: admin!._id })

    const payload: bookcarsTypes.CreateCarPayload = {
      loggedUser: SUPPLIER1_ID,
      name: 'BMW X1',
      licensePlate: 'ABC-1234',
      supplier: SUPPLIER1_ID,
      minimumAge: 21,
      locations: [LOCATION1_ID],
      dailyPrice: 78,
      discountedDailyPrice: 70,
      hourlyPrice: 10,
      discountedHourlyPrice: 9,
      biWeeklyPrice: 210,
      discountedBiWeeklyPrice: 200,
      weeklyPrice: 490,
      discountedWeeklyPrice: 470,
      monthlyPrice: 2100,
      discountedMonthlyPrice: 2000,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: false,
      image: IMAGE1,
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
      rating: 3,
      comingSoon: true,
      fullyBooked: true,
      isDateBasedPrice: false,
      dateBasedPrices: [],
    }
    let res = await appRequest(app)
      .post('/api/create-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const car = res.body
    expect(car.name).toBe(payload.name)
    expect(car.licensePlate).toBe(payload.licensePlate)
    expect(car.supplier).toBe(payload.supplier)
    expect(car.minimumAge).toBe(payload.minimumAge)
    expect(car.locations).toStrictEqual(payload.locations)
    expect(car.dailyPrice).toBe(payload.dailyPrice)
    expect(car.discountedDailyPrice).toBe(payload.discountedDailyPrice)
    expect(car.hourlyPrice).toBe(payload.hourlyPrice)
    expect(car.discountedHourlyPrice).toBe(payload.discountedHourlyPrice)
    expect(car.biWeeklyPrice).toBe(payload.biWeeklyPrice)
    expect(car.discountedBiWeeklyPrice).toBe(payload.discountedBiWeeklyPrice)
    expect(car.weeklyPrice).toBe(payload.weeklyPrice)
    expect(car.discountedWeeklyPrice).toBe(payload.discountedWeeklyPrice)
    expect(car.monthlyPrice).toBe(payload.monthlyPrice)
    expect(car.discountedMonthlyPrice).toBe(payload.discountedMonthlyPrice)
    expect(car.deposit).toBe(payload.deposit)
    expect(car.available).toBe(payload.available)
    expect(car.type).toBe(payload.type)
    expect(car.gearbox).toBe(payload.gearbox)
    expect(car.aircon).toBe(payload.aircon)
    expect(car.seats).toBe(payload.seats)
    expect(car.doors).toBe(payload.doors)
    expect(car.fuelPolicy).toBe(payload.fuelPolicy)
    expect(car.mileage).toBe(payload.mileage)
    expect(car.cancellation).toBe(payload.cancellation)
    expect(car.amendments).toBe(payload.amendments)
    expect(car.theftProtection).toBe(payload.theftProtection)
    expect(car.collisionDamageWaiver).toBe(payload.collisionDamageWaiver)
    expect(car.fullInsurance).toBe(payload.fullInsurance)
    expect(car.additionalDriver).toBe(payload.additionalDriver)
    expect(car.range).toBe(payload.range)
    expect(car.multimedia).toStrictEqual(payload.multimedia)
    expect(car.rating).toBeUndefined() // R15: rating is server-maintained, payload value ignored
    expect(car.blockOnPay).toBe(true)
    CAR1_ID = res.body._id
    await testHelper.deleteCarNotifications(CAR1_ID)

    // test success date based price
    if (!(await helper.pathExists(tempImage))) {
      await asyncFs.copyFile(IMAGE1_PATH, tempImage)
    }
    const startDate1 = new Date()
    const endDate1 = new Date(startDate1)
    endDate1.setDate(endDate1.getDate() + 1)
    // F5b (W2-10): back-to-back means next start = previous end + 1 day;
    // a start equal to the previous end is an overlap (400).
    const startDate2 = new Date(endDate1)
    startDate2.setDate(startDate2.getDate() + 1)
    const endDate2 = new Date(startDate2)
    endDate2.setDate(endDate2.getDate() + 1)

    payload.loggedUser = SUPPLIER2_ID
    payload.name = 'BMW X3'
    // F5a (W2-01): the plate is unique per agency now — the second car
    // cannot reuse CAR1's plate under the same supplier.
    payload.licensePlate = 'ABC-1235'
    payload.isDateBasedPrice = true
    payload.dateBasedPrices = [
      {
        startDate: startDate1,
        endDate: endDate1,
        dailyPrice: 30,
      },
      {
        startDate: startDate2,
        endDate: endDate2,
        dailyPrice: 40,
      },
      // Simulate the unfinished draft row submitted by the admin editor.
      { startDate: '', endDate: '', dailyPrice: '' } as any,
    ]
    res = await appRequest(app)
      .post('/api/create-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body._id).toBeDefined()
    CAR2_ID = res.body._id
    // R15: rating aggregate is server-maintained; seed it directly
    // (as recomputeCarRating would) for the rating-filter cases below.
    await Car.updateOne({ _id: CAR2_ID }, { $set: { rating: 5, ratingCount: 3, trips: 3 } })
    expect(res.body.isDateBasedPrice).toBeTruthy()
    expect(res.body.dateBasedPrices.length).toBe(2)
    for (const dbp of res.body.dateBasedPrices) {
      const dailyBasedPrice = await DateBasedPrice.findById(dbp)
      expect(dailyBasedPrice).toBeTruthy()
    }
    payload.isDateBasedPrice = false
    payload.dateBasedPrices = []
    await testHelper.deleteCarNotifications(CAR2_ID)

    // reset notificationCount
    notificationCounter = await NotificationCounter.findOne({ user: admin!._id })
    if (notificationCounter) {
      notificationCounter.count = notificationCount
    } else {
      notificationCounter = new NotificationCounter({ user: admin!._id, count: notificationCount })
    }
    await notificationCounter.save()

    // test failure (no image)
    // L6: fresh plate — the payload still carries CAR2's plate
    // ('ABC-1235' under SUPPLIER2_ID) and the duplicate-plate check
    // runs before the image check, so these cases would 409
    // PLATE_IN_USE instead of exercising the image validation.
    payload.licensePlate = 'ABC-1236'
    payload.image = undefined
    res = await appRequest(app)
      .post('/api/create-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    // Missing image is a client validation fault (400), not a 500.
    expect(res.statusCode).toBe(400)

    // test failure (image not found)
    // Unknown temp image is a client fault: 400 Invalid image (R8
    // five-hundreds fix; was a generic throw -> 500, pinned in R7).
    payload.image = 'unknown.jpg'
    res = await appRequest(app)
      .post('/api/create-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('PUT /api/update-car', () => {
  it('should update a car', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const startDate1 = new Date()
    startDate1.setDate(startDate1.getDate() + 1)
    const endDate1 = new Date(startDate1)
    endDate1.setDate(endDate1.getDate() + 2)
    // F5b (W2-10): as in create above — back-to-back is previous end + 1 day.
    const startDate2 = new Date(endDate1)
    startDate2.setDate(startDate2.getDate() + 1)
    const endDate2 = new Date(startDate2)
    endDate2.setDate(endDate2.getDate() + 2)

    const startDate3 = new Date(endDate2)
    startDate3.setDate(startDate3.getDate() + 1)
    const endDate3 = new Date(startDate3)
    endDate3.setDate(endDate3.getDate() + 2)

    const car2 = await Car.findById(CAR2_ID)
    expect(car2?.dateBasedPrices.length).toBe(2)

    const dateBasedPrices: bookcarsTypes.DateBasedPrice[] = [
      {
        _id: car2?.dateBasedPrices[0].toString(),
        startDate: startDate1,
        endDate: endDate1,
        dailyPrice: 70,
      },
      {
        startDate: startDate2,
        endDate: endDate2,
        dailyPrice: 80,
      },
      {
        startDate: startDate3,
        endDate: endDate3,
        dailyPrice: 90,
      },
    ]

    const payload: bookcarsTypes.UpdateCarPayload = {
      loggedUser: testHelper.GetRandromObjectIdAsString(),
      _id: CAR2_ID,
      name: 'BMW X5',
      licensePlate: 'DEF-5678',
      supplier: SUPPLIER2_ID,
      minimumAge: 23,
      locations: [LOCATION2_ID],
      dailyPrice: 98,
      discountedDailyPrice: 90,
      hourlyPrice: 12,
      discountedHourlyPrice: 11,
      biWeeklyPrice: 270,
      discountedBiWeeklyPrice: 250,
      weeklyPrice: 630,
      discountedWeeklyPrice: 600,
      monthlyPrice: 2700,
      discountedMonthlyPrice: 2500,
      deposit: 1050,
      available: true,
      type: bookcarsTypes.CarType.Gasoline,
      gearbox: bookcarsTypes.GearboxType.Manual,
      aircon: true,
      seats: 6,
      doors: 5,
      fuelPolicy: bookcarsTypes.FuelPolicy.LikeForLike,
      mileage: 30000,
      cancellation: 7,
      amendments: 3,
      theftProtection: 10,
      collisionDamageWaiver: 13,
      fullInsurance: 21,
      additionalDriver: 22,
      range: bookcarsTypes.CarRange.Midi,
      multimedia: [bookcarsTypes.CarMultimedia.AndroidAuto],
      rating: 4,
      comingSoon: false,
      fullyBooked: false,
      isDateBasedPrice: true,
      dateBasedPrices,
      blockOnPay: false,
    }
    let res = await appRequest(app)
      .put('/api/update-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    const car = res.body
    expect(car.name).toBe(payload.name)
    expect(car.licensePlate).toBe(payload.licensePlate)
    expect(car.supplier).toBe(payload.supplier)
    expect(car.minimumAge).toBe(payload.minimumAge)
    expect(car.locations).toStrictEqual(payload.locations)
    expect(car.dailyPrice).toBe(payload.dailyPrice)
    expect(car.discountedDailyPrice).toBe(payload.discountedDailyPrice)

    expect(car.hourlyPrice).toBe(payload.hourlyPrice)
    expect(car.discountedHourlyPrice).toBe(payload.discountedHourlyPrice)

    expect(car.biWeeklyPrice).toBe(payload.biWeeklyPrice)
    expect(car.discountedBiWeeklyPrice).toBe(payload.discountedBiWeeklyPrice)
    expect(car.weeklyPrice).toBe(payload.weeklyPrice)
    expect(car.discountedWeeklyPrice).toBe(payload.discountedWeeklyPrice)
    expect(car.monthlyPrice).toBe(payload.monthlyPrice)
    expect(car.discountedMonthlyPrice).toBe(payload.discountedMonthlyPrice)
    expect(car.deposit).toBe(payload.deposit)
    expect(car.available).toBe(payload.available)
    expect(car.type).toBe(payload.type)
    expect(car.gearbox).toBe(payload.gearbox)
    expect(car.aircon).toBe(payload.aircon)
    expect(car.seats).toBe(payload.seats)
    expect(car.doors).toBe(payload.doors)
    expect(car.fuelPolicy).toBe(payload.fuelPolicy)
    expect(car.mileage).toBe(payload.mileage)
    expect(car.cancellation).toBe(payload.cancellation)
    expect(car.amendments).toBe(payload.amendments)
    expect(car.theftProtection).toBe(payload.theftProtection)
    expect(car.collisionDamageWaiver).toBe(payload.collisionDamageWaiver)
    expect(car.fullInsurance).toBe(payload.fullInsurance)
    expect(car.additionalDriver).toBe(payload.additionalDriver)
    expect(car.range).toBe(payload.range)
    expect(car.multimedia).toStrictEqual(payload.multimedia)
    expect(car.rating).toBe(5) // R15: stored aggregate preserved, payload rating ignored
    expect(car.comingSoon).toBe(payload.comingSoon)
    expect(car.fullyBooked).toBe(payload.fullyBooked)
    expect(car.isDateBasedPrice).toBe(payload.isDateBasedPrice)
    expect(car.dateBasedPrices.length).toBe(payload.dateBasedPrices.length)
    expect(car.blockOnPay).toBe(false)

    // test success (dateBasedPrices undefined)
    const car3 = new Car({
      name: 'Renault Clio',
      supplier: SUPPLIER1_ID,
      minimumAge: 21,
      locations: [LOCATION1_ID],
      dailyPrice: 78,
      deposit: 950,
      available: false,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      image: 'clio.png',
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
    await car3.save()

    payload._id = car3._id.toString()
    // F5a (W2-01): car3 takes its own plate — 'DEF-5678' already belongs
    // to CAR2 under the same supplier after the update above.
    payload.licensePlate = 'GHI-9012'
    payload.dateBasedPrices[0] = {
      _id: testHelper.GetRandromObjectIdAsString(),
      startDate: startDate1,
      endDate: endDate1,
      dailyPrice: 23,
    }
    res = await appRequest(app)
      .put('/api/update-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.dateBasedPrices.length).toBe(2)
    await car3.deleteOne()
    await DateBasedPrice.deleteMany({ _id: { $in: res.body.dateBasedPrices } })
    payload._id = CAR2_ID

    // test success (booking not found)
    payload._id = testHelper.GetRandromObjectIdAsString()
    res = await appRequest(app)
      .put('/api/update-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(204)

    // test failure (wrong id: malformed ObjectId is a 400)
    payload._id = '0'
    res = await appRequest(app)
      .put('/api/update-car')
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    // test failure (no payload)
    // Wave 2.11 fix — the agency gate refuses an admin call with no
    // payload (and no selector) with 400 before the controller's 500;
    // the refusal is the gate, not a server error.
    res = await appRequest(app)
      .put('/api/update-car')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-car-image/:id', () => {
  it('should delete a car image', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const car = await Car.findById(CAR1_ID)
    // R33: originals are private, bounded WebP derivatives public.
    const image = path.join(env.CDN_CARS_PRIVATE, car?.image as string)
    const derivative = path.join(env.CDN_CARS, (car?.image as string).replace(/\.[^.]+$/, '_w640.webp'))
    let imageExists = await helper.pathExists(image)
    expect(imageExists).toBeTruthy()
    expect(await helper.pathExists(derivative)).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CARS, car?.image as string))).toBeFalsy()
    let res = await appRequest(app)
      .post(`/api/delete-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    imageExists = await helper.pathExists(image)
    expect(imageExists).toBeFalsy()
    expect(await helper.pathExists(derivative)).toBeFalsy()

    // test success (no image)
    car!.image = ''
    await car?.save()
    res = await appRequest(app)
      .post(`/api/delete-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (image not found)
    car!.image = `${nanoid()}.jpg`
    await car?.save()
    res = await appRequest(app)
      .post(`/api/delete-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (car not found)
    res = await appRequest(app)
      .post(`/api/delete-car-image/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test failure (wrong car id)
    res = await appRequest(app)
      .post('/api/delete-car-image/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/create-car-image', () => {
  it('should create a car image', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .post('/api/create-car-image')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', IMAGE1_PATH)
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    const filePath = path.join(env.CDN_TEMP_CARS, filename)
    const imageExists = await helper.pathExists(filePath)
    expect(imageExists).toBeTruthy()
    await asyncFs.unlink(filePath)

    // test failure (image file not attached)
    res = await appRequest(app)
      .post('/api/create-car-image')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(500)

    await testHelper.signout(token)
  })
})

describe('POST /api/update-car-image/:id', () => {
  it('should update a car image', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    let res = await appRequest(app)
      .post(`/api/update-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', IMAGE2_PATH)
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    // R33: updated cover original lands private, derivative public.
    const imageExists = await helper.pathExists(path.join(env.CDN_CARS_PRIVATE, filename))
    expect(imageExists).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CARS, filename.replace(/\.[^.]+$/, '_w640.webp')))).toBeTruthy()
    expect(await helper.pathExists(path.join(env.CDN_CARS, filename))).toBeFalsy()
    const car = await Car.findById(CAR1_ID)
    expect(car).not.toBeNull()
    expect(car?.image).toBe(filename)

    // test success (image not found)
    car!.image = `${nanoid()}.jpg`
    await car?.save()
    res = await appRequest(app)
      .post(`/api/update-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', IMAGE2_PATH)
    expect(res.statusCode).toBe(200)
    car!.image = filename
    await car?.save()

    // test failure (image not attached)
    res = await appRequest(app)
      .post(`/api/update-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test success (car not found)
    res = await appRequest(app)
      .post(`/api/update-car-image/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', IMAGE1_PATH)
    expect(res.statusCode).toBe(204)

    // test success (car found)
    res = await appRequest(app)
      .post(`/api/update-car-image/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', IMAGE1_PATH)
    expect(res.statusCode).toBe(200)

    // test failure (wrong car id)
    res = await appRequest(app)
      .post('/api/update-car-image/0')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', IMAGE1_PATH)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/delete-temp-car-image/:image', () => {
  it('should delete a temporary car image', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const tempImage = path.join(env.CDN_TEMP_CARS, IMAGE1)
    if (!(await helper.pathExists(tempImage))) {
      await asyncFs.copyFile(IMAGE1_PATH, tempImage)
    }
    let res = await appRequest(app)
      .post(`/api/delete-temp-car-image/${IMAGE1}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    const tempImageExists = await helper.pathExists(tempImage)
    expect(tempImageExists).toBeFalsy()

    // test failure (image not found)
    // Unknown temp image -> 404 Temp image not found (R8
    // five-hundreds fix; was a generic throw -> 500).
    res = await appRequest(app)
      .post('/api/delete-temp-car-image/unknown.jpg')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(404)

    await testHelper.signout(token)
  })
})

describe('GET /api/car/:id/:language', () => {
  it('should return a car', async () => {
    // test success
    let res = await appRequest(app)
      .get(`/api/car/${CAR1_ID}/${testHelper.LANGUAGE}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.name).toBe('BMW X1')

    res = await appRequest(app)
      .get(`/api/car/${CAR2_ID}/${testHelper.LANGUAGE}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.name).toBe('BMW X5')

    // test success (car not found)
    res = await appRequest(app)
      .get(`/api/car/${testHelper.GetRandromObjectIdAsString()}/${testHelper.LANGUAGE}`)
    expect(res.statusCode).toBe(204)

    // test failure (wrong car id: malformed ObjectId is a 400)
    res = await appRequest(app)
      .get(`/api/car/0/${testHelper.LANGUAGE}`)
    expect(res.statusCode).toBe(400)
  })
})

describe('POST /api/cars/:page/:size', () => {
  it('should return cars', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (full filter)
    const payload: bookcarsTypes.GetCarsPayload = {
      suppliers: [SUPPLIER2_ID],
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      mileage: [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited],
      availability: [bookcarsTypes.Availablity.Available, bookcarsTypes.Availablity.Unavailable],
      deposit: -1,
      ranges: [
        bookcarsTypes.CarRange.Mini,
        bookcarsTypes.CarRange.Midi,
        bookcarsTypes.CarRange.Maxi,
        bookcarsTypes.CarRange.Scooter,
      ],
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
      fuelPolicy: [bookcarsTypes.FuelPolicy.LikeForLike],
    }
    let res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test success (filter)
    payload.rating = undefined
    payload.ranges = undefined
    payload.multimedia = undefined
    payload.fuelPolicy = undefined
    payload.carSpecs!.aircon = undefined
    payload.carSpecs!.moreThanFourDoors = undefined
    payload.carSpecs!.moreThanFiveSeats = undefined
    payload.seats = -1
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    payload.rating = 4
    payload.ranges = [
      bookcarsTypes.CarRange.Mini,
      bookcarsTypes.CarRange.Midi,
      bookcarsTypes.CarRange.Maxi,
      bookcarsTypes.CarRange.Scooter,
    ]
    payload.multimedia = [bookcarsTypes.CarMultimedia.AndroidAuto]
    payload.fuelPolicy = [bookcarsTypes.FuelPolicy.LikeForLike]

    // test success (no seats no carSpecs)
    payload.seats = undefined
    payload.carSpecs = undefined
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    payload.carSpecs = {}
    payload.carSpecs!.aircon = true
    payload.carSpecs!.moreThanFourDoors = true
    payload.carSpecs!.moreThanFiveSeats = true

    // test success (seats no carSpecs)
    payload.seats = 5
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)
    payload.seats = 6

    // test success (filter)
    payload.carType = undefined
    payload.gearbox = undefined
    payload.mileage = undefined
    payload.availability = undefined
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test failure (no payload)
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    // test success (mileage)
    payload.mileage = [bookcarsTypes.Mileage.Unlimited]
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    // test success (mileage)
    payload.mileage = [bookcarsTypes.Mileage.Limited]
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test success (no mileage)
    payload.mileage = []
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    // test success (deposit)
    payload.mileage = [bookcarsTypes.Mileage.Limited]
    payload.deposit = 12000
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test success (availability)
    payload.availability = [bookcarsTypes.Availablity.Available]
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test success (availability)
    payload.availability = [bookcarsTypes.Availablity.Unavailable]
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    // test success (no availability)
    payload.availability = []
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    await testHelper.signout(token)
  })
})

// R13-CX-01 — the list endpoint must attach the agency's flat one-way
// fee per car (same value getCar attaches), so the search card can
// price it. A supplier with no return settings reads as 0.
describe('R13-CX-01 — getCars attaches oneWayFee per car', () => {
  it('should attach oneWayFee from the agency return settings', async () => {
    const token = await testHelper.signinAsAdmin()

    // Remember the pre-existing settings so the suite is left as found
    // (the seed writes km/fuel/wash on the same document).
    const previousSettings = await AgencyReturnSettings.findOne({ supplier: SUPPLIER1_ID }).lean()
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: SUPPLIER1_ID },
      { supplier: SUPPLIER1_ID, oneWayFee: 150 },
      { upsert: true, new: true },
    )

    const payload: bookcarsTypes.GetCarsPayload = {
      suppliers: [SUPPLIER1_ID],
    }
    let res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    for (const car of res.body[0].resultData) {
      expect(car.oneWayFee).toBe(150)
    }

    // supplier with no fee configured -> 0, never undefined
    payload.suppliers = [SUPPLIER2_ID]
    res = await appRequest(app)
      .post(`/api/cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    for (const car of res.body[0].resultData) {
      expect(car.oneWayFee).toBe(0)
    }

    if (previousSettings) {
      await AgencyReturnSettings.findOneAndUpdate(
        { supplier: SUPPLIER1_ID },
        { oneWayFee: previousSettings.oneWayFee },
      )
    } else {
      await AgencyReturnSettings.deleteOne({ supplier: SUPPLIER1_ID })
    }
    await testHelper.signout(token)
  })
})

// R13-CX-01 — same attach on the endpoint the customer search actually
// calls (/api/frontend-cars -> getFrontendCars). The first CX-01 fix
// landed on getCars (admin list) only, so the search card never saw the
// fee while checkout (getCar) did — caught by the visual gate. Uses the
// SUPPLIER2_ID + LOCATION2_ID pairing the frontend-cars test below
// proves returns cars; the no-fee leg re-queries the same pairing with
// the fee cleared instead of assuming a second pairing.
describe('R13-CX-01 — getFrontendCars attaches oneWayFee per car', () => {
  it('should attach oneWayFee from the agency return settings', async () => {
    // Remember the pre-existing settings so the suite is left as found.
    const previousSettings = await AgencyReturnSettings.findOne({ supplier: SUPPLIER2_ID }).lean()
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: SUPPLIER2_ID },
      { supplier: SUPPLIER2_ID, oneWayFee: 150 },
      { upsert: true, new: true },
    )

    const payload: bookcarsTypes.GetCarsPayload = {
      suppliers: [SUPPLIER2_ID],
      pickupLocation: LOCATION2_ID,
      from: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      to: new Date(Date.now() + 37 * 24 * 60 * 60 * 1000),
    }
    let res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    for (const car of res.body[0].resultData) {
      expect(car.oneWayFee).toBe(150)
    }

    // supplier with no fee configured -> 0, never undefined
    await AgencyReturnSettings.findOneAndUpdate(
      { supplier: SUPPLIER2_ID },
      { oneWayFee: 0 },
    )
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    for (const car of res.body[0].resultData) {
      expect(car.oneWayFee).toBe(0)
    }

    if (previousSettings) {
      await AgencyReturnSettings.findOneAndUpdate(
        { supplier: SUPPLIER2_ID },
        { oneWayFee: previousSettings.oneWayFee },
      )
    } else {
      await AgencyReturnSettings.deleteOne({ supplier: SUPPLIER2_ID })
    }
  })
})

// R13-CX-07 — the sort the customer picks is applied server-side,
// before pagination: price-desc comes back in descending dailyPrice
// order, rating best-first. The two probe cars are made in-test and
// deleted after, and the assertions compare their relative order
// (never exact positions), so other cars in the list cannot break
// them. The invalid-sort leg casts, like the unfinished-draft-row
// cast above — 'newest' is not a CarSortKey by design.
describe('R13-CX-07 — getFrontendCars sorts server-side', () => {
  const basePayload = (): bookcarsTypes.GetCarsPayload => ({
    suppliers: [SUPPLIER2_ID],
    pickupLocation: LOCATION2_ID,
    from: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    to: new Date(Date.now() + 37 * 24 * 60 * 60 * 1000),
  })
  const mkProbe = (overrides: object) => new Car({
    name: 'Sort Probe',
    supplier: SUPPLIER2_ID,
    minimumAge: 21,
    locations: [LOCATION2_ID],
    dailyPrice: 100,
    deposit: 100,
    available: true,
    type: bookcarsTypes.CarType.Diesel,
    gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true,
    seats: 5,
    doors: 4,
    fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: 100,
    cancellation: 0,
    amendments: 0,
    theftProtection: 0,
    collisionDamageWaiver: 0,
    fullInsurance: 0,
    additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi,
    ...overrides,
  })
  let probeHighId: string
  let probeLowId: string

  beforeAll(async () => {
    const probeHigh = mkProbe({ name: 'Sort Probe High', dailyPrice: 500, rating: 2 })
    await probeHigh.save()
    probeHighId = String(probeHigh._id)
    const probeLow = mkProbe({ name: 'Sort Probe Low', dailyPrice: 100, rating: 5 })
    await probeLow.save()
    probeLowId = String(probeLow._id)
  })

  afterAll(async () => {
    await Car.deleteOne({ _id: probeHighId })
    await Car.deleteOne({ _id: probeLowId })
  })

  it('should return price-desc with the dearer probe car first', async () => {
    const res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send({ ...basePayload(), sort: 'price-desc' })
    expect(res.statusCode).toBe(200)
    const rows = res.body[0].resultData as { _id: string, dailyPrice: number }[]
    const names = rows.map((row) => String(row._id))
    expect(names).toContain(probeHighId)
    expect(names).toContain(probeLowId)
    expect(names.indexOf(probeHighId)).toBeLessThan(names.indexOf(probeLowId))
  })

  it('should return rating with the better-rated probe car first', async () => {
    const res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send({ ...basePayload(), sort: 'rating' })
    expect(res.statusCode).toBe(200)
    const rows = res.body[0].resultData as { _id: string, rating?: number | null }[]
    const names = rows.map((row) => String(row._id))
    expect(names).toContain(probeHighId)
    expect(names).toContain(probeLowId)
    expect(names.indexOf(probeLowId)).toBeLessThan(names.indexOf(probeHighId))
  })

  it('should refuse an unknown sort with 400', async () => {
    const res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send({ ...basePayload(), sort: 'newest' as bookcarsTypes.CarSortKey })
    expect(res.statusCode).toBe(400)
  })
})

describe('POST /api/booking-cars/:page/:size', () => {
  it('should return booking cars', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success
    const payload: bookcarsTypes.GetBookingCarsPayload = {
      supplier: SUPPLIER2_ID,
      pickupLocation: LOCATION2_ID,
    }
    let res = await appRequest(app)
      .post(`/api/booking-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body.length).toBeGreaterThan(0)

    // test failure (wrong page: non-numeric page is a 400)
    res = await appRequest(app)
      .post(`/api/booking-cars/unknown/${testHelper.SIZE}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send(payload)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('POST /api/frontend-cars/:page/:size', () => {
  it('should return frontend cars', async () => {
    // test success (full filter)
    const payload: bookcarsTypes.GetCarsPayload = {
      suppliers: [SUPPLIER2_ID],
      pickupLocation: LOCATION2_ID,
      carType: [bookcarsTypes.CarType.Diesel, bookcarsTypes.CarType.Gasoline],
      gearbox: [bookcarsTypes.GearboxType.Manual, bookcarsTypes.GearboxType.Automatic],
      mileage: [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited],
      deposit: -1,
      ranges: [
        bookcarsTypes.CarRange.Mini,
        bookcarsTypes.CarRange.Midi,
        bookcarsTypes.CarRange.Maxi,
        bookcarsTypes.CarRange.Scooter,
      ],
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
      fuelPolicy: [bookcarsTypes.FuelPolicy.LikeForLike],
      // C06: the booking window must be in the future - the window
      // enforcement refuses a past window with 400.
      from: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      to: new Date(Date.now() + 37 * 24 * 60 * 60 * 1000),
    }
    let res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    payload.includeAlreadyBookedCars = true
    payload.includeComingSoonCars = true
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    payload.includeAlreadyBookedCars = false
    payload.includeComingSoonCars = false

    // test success (filter)
    payload.rating = undefined
    payload.ranges = undefined
    payload.multimedia = undefined
    payload.fuelPolicy = undefined
    payload.carSpecs!.aircon = undefined
    payload.carSpecs!.moreThanFourDoors = undefined
    payload.carSpecs!.moreThanFiveSeats = undefined
    payload.seats = -1
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    payload.rating = 4
    payload.ranges = [
      bookcarsTypes.CarRange.Mini,
      bookcarsTypes.CarRange.Midi,
      bookcarsTypes.CarRange.Maxi,
      bookcarsTypes.CarRange.Scooter,
    ]
    payload.multimedia = [bookcarsTypes.CarMultimedia.AndroidAuto]
    payload.fuelPolicy = [bookcarsTypes.FuelPolicy.LikeForLike]

    // test success (no seats no carSpecs)
    payload.seats = undefined
    payload.carSpecs = undefined
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
    payload.carSpecs = {}
    payload.carSpecs.aircon = true
    payload.carSpecs.moreThanFourDoors = true
    payload.carSpecs.moreThanFiveSeats = true

    // test success (seats no carSpecs)
    payload.seats = 5
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)
    payload.seats = 6

    // test success (no mileage)
    payload.mileage = undefined
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test failure (from missing)
    payload.from = undefined
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(500)
    payload.from = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

    // test failure (to missing)
    payload.to = undefined
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(500)
    payload.to = new Date(Date.now() + 37 * 24 * 60 * 60 * 1000)

    // test failure (no payload)
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
    expect(res.statusCode).toBe(500)

    // test success (mileage)
    payload.mileage = [bookcarsTypes.Mileage.Unlimited]
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    // test success (mileage)
    payload.mileage = [bookcarsTypes.Mileage.Limited]
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)

    // test success (no mileage)
    payload.mileage = []
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBe(0)

    // test success (deposit)
    payload.mileage = [bookcarsTypes.Mileage.Limited]
    payload.deposit = 12000
    res = await appRequest(app)
      .post(`/api/frontend-cars/${testHelper.PAGE}/${testHelper.SIZE}`)
      .send(payload)
    expect(res.statusCode).toBe(200)
    expect(res.body[0].resultData.length).toBeGreaterThan(0)
  })
})

describe('GET /api/check-car/:id', () => {
  it('should check a car', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (car related not to a booking)
    let res = await appRequest(app)
      .get(`/api/check-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)

    // test success (car related to a booking)
    const booking = new Booking({
      supplier: SUPPLIER1_ID,
      car: CAR1_ID,
      driver: testHelper.getUserId(),
      pickupLocation: LOCATION1_ID,
      dropOffLocation: LOCATION1_ID,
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
    })
    await booking.save()
    res = await appRequest(app)
      .get(`/api/check-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // R13-DATA-08 - a trashed booking does not count: the car is free
    booking.deletedAt = new Date()
    await booking.save()
    res = await appRequest(app)
      .get(`/api/check-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)
    await Booking.deleteOne({ _id: booking._id })

    // test failure (wrong car id)
    res = await appRequest(app)
      .get('/api/check-car/0')
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

describe('GET /api/frontend-fleet-summary', () => {
  it('should exclude fully-booked and coming-soon cars (R13-CX-06)', async () => {
    const base = await appRequest(app).get('/api/frontend-fleet-summary')
    expect(base.statusCode).toBe(200)
    const before = base.body.totalCars

    const mkCar = (overrides: object) => new Car({
      name: 'Fleet Summary Probe',
      supplier: SUPPLIER1_ID,
      minimumAge: 21,
      locations: [LOCATION1_ID],
      dailyPrice: 50,
      deposit: 100,
      available: true,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true,
      seats: 5,
      doors: 4,
      fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: 100,
      cancellation: 0,
      amendments: 0,
      theftProtection: 0,
      collisionDamageWaiver: 0,
      fullInsurance: 0,
      additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi,
      ...overrides,
    })

    // a bookable car counts
    const bookable = mkCar({})
    await bookable.save()
    let res = await appRequest(app).get('/api/frontend-fleet-summary')
    expect(res.statusCode).toBe(200)
    expect(res.body.totalCars).toBe(before + 1)

    // fully-booked and coming-soon cars do not count
    const fullyBooked = mkCar({ name: 'Fleet Summary Probe FB', fullyBooked: true })
    await fullyBooked.save()
    const comingSoon = mkCar({ name: 'Fleet Summary Probe CS', comingSoon: true })
    await comingSoon.save()
    res = await appRequest(app).get('/api/frontend-fleet-summary')
    expect(res.statusCode).toBe(200)
    expect(res.body.totalCars).toBe(before + 1)

    await Car.deleteMany({ _id: { $in: [bookable._id, fullyBooked._id, comingSoon._id] } })
  })
})

describe('GET /api/validate-license-plate/:licensePlate', () => {
  it('should check a car', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (valid license plate)
    let res = await appRequest(app)
      .get(`/api/validate-license-plate/${`LP-${nanoid()}`}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (not valid license plate)
    const lp = `LP-${nanoid()}`
    const car = await Car.findById(CAR1_ID)
    car!.licensePlate = lp
    await car?.save()
    res = await appRequest(app)
      .get(`/api/validate-license-plate/${lp}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)
    car!.licensePlate = ''
    await car?.save()

    // test failure (simulate DB error)
    const spy = jest.spyOn(Car, 'findOne').mockImplementationOnce(() => {
      throw new Error('DB failure')
    })

    res = await appRequest(app)
      .get(`/api/validate-license-plate/${`LP-${nanoid()}`}`)
      .set(env.X_ACCESS_TOKEN, token)

    // R13-ROB-06 — a DB failure is a server error now (500), not a
    // client error; the body is still the generic i18n.t('ERROR').
    expect(res.statusCode).toBe(500)
    // Catches send the generic i18n.t('ERROR') ('Internal Error: ') —
    // never DB_ERROR or the thrown message — so assert that string.
    expect(res.text).toContain('Internal Error')

    // restore original function
    spy.mockRestore()

    await testHelper.signout(token)
  })
})

describe('GET /api/validate-license-plate/:id/:licensePlate', () => {
  it('should check a car', async () => {
    const token = await testHelper.signinAsAdmin()

    // test success (valid license plate for update)
    let res = await appRequest(app)
      .get(`/api/validate-license-plate/${CAR1_ID}/${`LP-${nanoid()}`}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)

    // test success (not valid license plate for update)
    const lp = `LP-${nanoid()}`
    const car = await Car.findById(CAR2_ID)
    car!.licensePlate = lp
    await car?.save()
    res = await appRequest(app)
      .get(`/api/validate-license-plate/${CAR1_ID}/${lp}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(204)
    car!.licensePlate = ''
    await car?.save()

    // test failure (simulate DB error)
    const spy = jest.spyOn(Car, 'findOne').mockImplementationOnce(() => {
      throw new Error('DB failure')
    })

    res = await appRequest(app)
      .get(`/api/validate-license-plate/${CAR1_ID}/${`LP-${nanoid()}`}`)
      .set(env.X_ACCESS_TOKEN, token)

    // R13-ROB-06 — a DB failure is a server error now (500), not a
    // client error; the body is still the generic i18n.t('ERROR').
    expect(res.statusCode).toBe(500)
    // Catches send the generic i18n.t('ERROR') ('Internal Error: ') —
    // never DB_ERROR or the thrown message — so assert that string.
    expect(res.text).toContain('Internal Error')

    // restore original function
    spy.mockRestore()

    await testHelper.signout(token)
  })
})

describe('DELETE /api/delete-car/:id', () => {
  it('should delete a car', async () => {
    const token = await testHelper.signinAsAdmin()

    // GA-PAR-22: deleteCar is purge-from-trash ONLY — a live car
    // refuses 409 NOT_TRASHED, and a purge without a reason 400s
    // PURGE_REASON. Probe both guards on CAR1 first.
    let res = await appRequest(app)
      .delete(`/api/delete-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(409)
    expect(res.text).toContain('NOT_TRASHED')

    // test success (trash first, then purge with a reason)
    res = await appRequest(app)
      .post(`/api/trash-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test trash' })
    expect(res.statusCode).toBe(200)

    res = await appRequest(app)
      .delete(`/api/delete-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(400)
    expect(res.text).toContain('PURGE_REASON')

    res = await appRequest(app)
      .delete(`/api/delete-car/${CAR1_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(200)

    // test success (date based prices)
    let car = await Car.findById(CAR2_ID)
    let dbps = await DateBasedPrice.find({ _id: { $in: car?.dateBasedPrices } })
    expect(dbps.length).toBe(3)
    res = await appRequest(app)
      .post(`/api/trash-car/${CAR2_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test trash' })
    expect(res.statusCode).toBe(200)
    res = await appRequest(app)
      .delete(`/api/delete-car/${CAR2_ID}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(200)
    dbps = await DateBasedPrice.find({ _id: { $in: car?.dateBasedPrices } })
    expect(dbps.length).toBe(0)

    // test success (no image)
    car = new Car({
      name: 'BMW X1',
      supplier: SUPPLIER1_ID,
      minimumAge: 21,
      locations: [testHelper.GetRandromObjectId()],
      dailyPrice: 78,
      deposit: 95,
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
      .post(`/api/trash-car/${car._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test trash' })
    expect(res.statusCode).toBe(200)
    res = await appRequest(app)
      .delete(`/api/delete-car/${car._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(200)

    // test success (image not found)
    car = new Car({
      name: 'BMW X1',
      supplier: SUPPLIER1_ID,
      minimumAge: 21,
      locations: [testHelper.GetRandromObjectId()],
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
      .post(`/api/trash-car/${car._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test trash' })
    expect(res.statusCode).toBe(200)
    res = await appRequest(app)
      .delete(`/api/delete-car/${car._id.toString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(200)

    // test failure (car not found): purge of a missing car is a
    // truthful 400 PURGE_NOT_FOUND, never a silent 204. The reason
    // is validated before the lookup, so send a valid one.
    res = await appRequest(app)
      .delete(`/api/delete-car/${testHelper.GetRandromObjectIdAsString()}`)
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(400)
    expect(res.text).toContain('PURGE_NOT_FOUND')

    // test failure (wrong car id)
    // A valid reason is sent so the 400 comes from the invalid id
    // (CastError), not from the missing-reason guard.
    res = await appRequest(app)
      .delete('/api/delete-car/0')
      .set(env.X_ACCESS_TOKEN, token)
      .send({ reason: 'test purge' })
    expect(res.statusCode).toBe(400)

    await testHelper.signout(token)
  })
})

