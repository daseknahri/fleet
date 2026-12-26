import 'dotenv/config'
import request from 'supertest'
import mongoose from 'mongoose'
import url from 'url'
import path from 'path'
import asyncFs from 'node:fs/promises'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import app from '../src/app'
import Car from '../src/models/Car'
import CashMovement from '../src/models/CashMovement'
import CashSession from '../src/models/CashSession'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import MaintenanceCategory from '../src/models/MaintenanceCategory'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import RecurringObligation from '../src/models/RecurringObligation'
import User from '../src/models/User'
import { desiredCarObligations } from '../src/utils/carPaperObligations'
import { expiredDocumentOf } from '../src/utils/maintenanceSchedule'

// 26 Dec 2026 adjusted C (backend): car papers (insurance / vignette /
// technical / GPS) + credit/leasing on the car auto-create/update the
// recurrent expense obligation (idempotent); oil/other work stays
// Maintenance only; expense-tab dues are paid with the method chosen
// at pay time and manual agency obligations still work; a paper
// renewal is manual in car detail (delete old / add new file, edit
// expiry there syncs the obligation; pay never forces an upload);
// expired (incl. expiring during the rental)
// blocks. 30-day alert already exists (autoReminders horizon30) -
// GPS joins its field list.
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const __dirname = path.dirname(url.fileURLToPath(import.meta.url))
const IMAGE_PATH = path.join(__dirname, './img/bmw-x1.jpg')
const day = 86400000
const at = (offsetDays: number) => new Date(Date.now() + offsetDays * day)
const isoDay = (d: Date) => d.toISOString().slice(0, 10)

let supplier: any
let ownerToken: string
let location: any
let locationValue: any
let carId: string
const docFiles: string[] = []
const carImages: string[] = []

const post = (p: string) => request(app).post(p).set(env.X_ACCESS_TOKEN, ownerToken)
const put = (p: string) => request(app).put(p).set(env.X_ACCESS_TOKEN, ownerToken)
const get = (p: string) => request(app).get(p).set(env.X_ACCESS_TOKEN, ownerToken)

const payload = (overrides: Record<string, unknown> = {}) => ({
  name: `PaperC car ${suffix}`,
  licensePlate: `PC-${suffix.slice(-6).toUpperCase()}`,
  supplier: supplier._id.toString(),
  minimumAge: 21,
  locations: [location._id.toString()],
  dailyPrice: 300, deposit: 5000, available: true,
  type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Manual,
  aircon: true, image: 'bmw-x1.jpg', seats: 5, doors: 4,
  fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull, mileage: -1,
  cancellation: 0, amendments: 0, theftProtection: 0,
  collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
  range: bookcarsTypes.CarRange.Midi, multimedia: [],
  isDateBasedPrice: false, dateBasedPrices: [],
  ...overrides,
})

const obligations = () => RecurringObligation.find({ supplier: supplier._id }).sort({ kind: 1, title: 1 }).lean()

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await User.create({
    email: `paperc-${suffix}@test.bookcars.ma`, fullName: 'PaperC Owner',
    language: 'fr', type: bookcarsTypes.UserType.Supplier,
    active: true, verified: true, blacklisted: false, payLater: true,
  } as any)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  locationValue = await LocationValue.create({ language: 'en', value: `PaperC ${suffix}` })
  location = await Location.create({ country: new mongoose.Types.ObjectId(), values: [locationValue._id] })
  await CashSession.create({
    supplier: supplier._id, account: bookcarsTypes.CashAccountType.Bank,
    currency: env.BASE_CURRENCY.toUpperCase(), openedAt: new Date(),
    openingBalance: 100000, status: bookcarsTypes.CashSessionStatus.Open,
  } as any)
  await asyncFs.mkdir(env.CDN_TEMP_CARS, { recursive: true })
  await asyncFs.copyFile(IMAGE_PATH, path.join(env.CDN_TEMP_CARS, 'bmw-x1.jpg'))
})

afterAll(async () => {
  await CashMovement.deleteMany({ supplier: supplier._id })
  await MaintenanceExpensePayment.deleteMany({ supplier: supplier._id })
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await RecurringObligation.deleteMany({ supplier: supplier._id })
  await MaintenanceSchedule.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await CashSession.deleteMany({ supplier: supplier._id })
  if (carId) {
    await Car.deleteMany({ _id: carId })
  }
  for (const f of docFiles) {
    await asyncFs.unlink(path.join(env.CDN_CAR_DOCUMENTS, f)).catch(() => undefined)
  }
  for (const f of carImages) {
    await asyncFs.unlink(path.join(env.CDN_CARS, f)).catch(() => undefined)
  }
  await Location.deleteMany({ _id: location._id })
  await LocationValue.deleteMany({ _id: locationValue._id })
  await User.deleteMany({ _id: supplier._id })
  await databaseHelper.close()
})

describe('adjusted C - pure desired obligations + expiry window', () => {
  it('papers+GPS annual at expiry, credit monthly capped, cash/none and oil produce nothing', () => {
    const specs = desiredCarObligations({
      name: 'X', insuranceAmount: 6000, insuranceExpiryDate: at(300),
      vignetteAmount: 700, vignetteExpiryDate: at(200),
      technicalInspectionAmount: 350, technicalInspectionExpiryDate: at(100),
      gpsAmount: 600, gpsExpiryDate: at(150),
      financing: {
        type: bookcarsTypes.CarFinancingType.Leasing, instalmentAmount: 2500,
        firstDueDate: at(10), durationMonths: 12, lender: 'LeaseCo',
      },
    } as any)
    expect(specs.map((s) => [s.identity, s.amount, s.frequency])).toEqual([
      ['insurance', 6000, 'annual'], ['vignette', 700, 'annual'],
      ['visite', 350, 'annual'], ['gps', 600, 'annual'], ['loan', 2500, 'monthly'],
    ])
    expect(specs[4].endDate).toBeTruthy()
    // Amount without expiry (or expiry without amount) invents nothing.
    expect(desiredCarObligations({ name: 'X', insuranceAmount: 6000 } as any)).toEqual([])
    expect(desiredCarObligations({ name: 'X', insuranceExpiryDate: at(10) } as any)).toEqual([])
    expect(desiredCarObligations({
      name: 'X',
      financing: { type: bookcarsTypes.CarFinancingType.Cash, instalmentAmount: 2500, firstDueDate: at(10) },
    } as any)).toEqual([])
  })

  it('expired blocks, expiring during rental blocks, return on expiry day passes, GPS counts', () => {
    const expiry = at(5)
    const car = { insuranceExpiryDate: expiry } as any
    expect(expiredDocumentOf(car, { from: at(1), to: at(4) })).toBeNull()
    expect(expiredDocumentOf(car, { from: at(1), to: expiry })).toBeNull()
    expect(expiredDocumentOf(car, { from: at(1), to: at(9) })?.label).toBe('Insurance')
    expect(expiredDocumentOf({ gpsExpiryDate: at(-1) } as any)?.label).toBe('GPS')
    expect(expiredDocumentOf({ documents: [{ kind: 'gps', expiryDate: at(-1) }] } as any)?.label).toBe('GPS')
  })
})

describe('adjusted C - car create/update sync', () => {
  it('create with papers+GPS+credit auto-creates one obligation each; re-update is idempotent and updates amounts', async () => {
    const created = await post('/api/create-car').send(payload({
      insuranceAmount: 6000, insuranceExpiryDate: isoDay(at(300)),
      vignetteAmount: 700, vignetteExpiryDate: isoDay(at(200)),
      technicalInspectionAmount: 350, technicalInspectionExpiryDate: isoDay(at(100)),
      gpsAmount: 600, gpsExpiryDate: isoDay(at(150)),
      financing: {
        type: 'credit', instalmentAmount: 2500, firstDueDate: isoDay(at(10)),
        durationMonths: 12, lender: 'BankCo',
      },
    }))
    expect(created.status).toBe(200)
    carId = created.body._id
    if (created.body.image) {
      carImages.push(created.body.image)
    }
    expect(created.body.gpsAmount).toBe(600)
    expect(created.body.insuranceAmount).toBe(6000)

    let rows = await obligations()
    expect(rows).toHaveLength(5)
    expect(rows.filter((r: any) => r.active)).toHaveLength(5)
    const gps = rows.find((r: any) => r.title === 'GPS')
    expect(gps?.amount).toBe(600)
    expect(gps?.category).toBeTruthy()
    const loan = rows.find((r: any) => r.kind === 'loan')
    expect(loan?.amount).toBe(2500)
    expect(loan?.frequency).toBe('monthly')
    expect(loan?.endDate).toBeTruthy()

    // Same update again: still 5 rows, same ids. Changed amount updates in place.
    const upd = await put('/api/update-car').send({
      ...payload({
        insuranceAmount: 6500, insuranceExpiryDate: isoDay(at(300)),
        vignetteAmount: 700, vignetteExpiryDate: isoDay(at(200)),
        technicalInspectionAmount: 350, technicalInspectionExpiryDate: isoDay(at(100)),
        gpsAmount: 600, gpsExpiryDate: isoDay(at(150)),
        financing: {
          type: 'credit', instalmentAmount: 2500, firstDueDate: isoDay(at(10)),
          durationMonths: 12, lender: 'BankCo',
        },
      }),
      _id: carId, blockOnPay: true,
    })
    expect(upd.status).toBe(200)
    rows = await obligations()
    expect(rows).toHaveLength(5)
    expect(rows.find((r: any) => r.kind === 'insurance')?.amount).toBe(6500)
    expect(rows.find((r: any) => r.kind === 'insurance')?._id.toString())
      .toBeTruthy()

    // Clearing GPS amount deactivates only the GPS obligation.
    const upd2 = await put('/api/update-car').send({
      ...payload({
        insuranceAmount: 6500, insuranceExpiryDate: isoDay(at(300)),
        vignetteAmount: 700, vignetteExpiryDate: isoDay(at(200)),
        technicalInspectionAmount: 350, technicalInspectionExpiryDate: isoDay(at(100)),
        gpsAmount: null, gpsExpiryDate: isoDay(at(150)),
        financing: {
          type: 'credit', instalmentAmount: 2500, firstDueDate: isoDay(at(10)),
          durationMonths: 12, lender: 'BankCo',
        },
      }),
      _id: carId, blockOnPay: true,
    })
    expect(upd2.status).toBe(200)
    rows = await obligations()
    expect(rows.find((r: any) => r.title === 'GPS')?.active).toBe(false)
    expect(rows.filter((r: any) => r.active)).toHaveLength(4)
  })

  it('rejects a negative paper amount naming the field', async () => {
    const res = await put('/api/update-car').send({
      ...payload({ insuranceAmount: -5 }), _id: carId, blockOnPay: true,
    })
    expect(res.status).toBe(400)
    expect(res.text).toContain('insuranceAmount')
  })
})

describe('adjusted C - renewal upload', () => {
  it('manual file replace needs no expiry; file+expiry+amount moves car, doc and obligation next due', async () => {
    const before = (await obligations()).find((r: any) => r.kind === 'insurance')
    // Adjustment: user deletes old / adds new paper manually in car
    // detail - upload is never forced to carry a new expiry, and
    // paying a due never forces an upload either.
    const plain = await post(`/api/upload-car-document/${carId}`)
      .attach('file', IMAGE_PATH)
      .field('kind', 'insurance')
    expect(plain.status).toBe(200)
    docFiles.push(plain.body.file)

    const newExpiry = at(660)
    const renewed = await post(`/api/upload-car-document/${carId}`)
      .attach('file', IMAGE_PATH)
      .field('kind', 'insurance')
      .field('expiryDate', isoDay(newExpiry))
      .field('amount', '6800')
    expect(renewed.status).toBe(200)
    docFiles.push(renewed.body.file)
    const car = await Car.findById(carId).lean() as any
    expect(isoDay(new Date(car.insuranceExpiryDate))).toBe(isoDay(newExpiry))
    expect(car.insuranceAmount).toBe(6800)
    expect(car.documents.some((d: any) => d.file === renewed.body.file
      && isoDay(new Date(d.expiryDate)) === isoDay(newExpiry))).toBe(true)
    const after = (await obligations()).find((r: any) => r.kind === 'insurance')
    expect(after?._id.toString()).toBe(before?._id.toString())
    expect(after?.amount).toBe(6800)
    expect(isoDay(new Date(after?.firstDueDate as Date))).toBe(isoDay(newExpiry))
  })
})

describe('adjusted C - expense tab: pay method at pay, manual agency, oil maintenance-only', () => {
  it('manual agency obligation (no car) pays with the method chosen at pay time', async () => {
    const created = await post('/api/recurring-obligations').send({
      kind: 'other', title: 'Agency rent', amount: 4000,
      frequency: 'monthly', firstDueDate: isoDay(at(0)),
    })
    expect(created.status).toBe(201)
    expect(created.body.car).toBeFalsy()
    const month = isoDay(at(0)).slice(0, 7)
    const due = await get(`/api/recurring-obligations/due?month=${month}`)
    const item = due.body.items.find((r: any) => r.key === `obl:${created.body._id}`)
    expect(item).toBeDefined()
    const paid = await post('/api/recurring-obligations/record-payment').send({
      key: item.key, period: item.period, dueDate: item.dueDate,
      amount: 4000, method: bookcarsTypes.RentalPaymentMethod.BankTransfer,
    })
    expect(paid.status).toBe(201)
    const payment = await MaintenanceExpensePayment.findOne({ expense: paid.body.expense._id }).lean() as any
    expect(payment.method).toBe(bookcarsTypes.RentalPaymentMethod.BankTransfer)
  })

  it('oil schedule completion creates maintenance expense/next schedule, never a recurrent obligation', async () => {
    const before = (await obligations()).length
    const sched = await post('/api/maintenance-schedules').send({
      car: carId, type: 'oil', title: 'Oil change',
      intervalKm: 10000, lastServiceMileage: 50000, nextDueMileage: 60000,
    })
    expect([200, 201]).toContain(sched.status)
    const done = await post(`/api/maintenance-schedules/${sched.body._id}/complete-service`).send({
      serviceDate: isoDay(at(0)), odometerKm: 60000,
    })
    expect(done.status).toBe(200)
    expect((await obligations()).length).toBe(before)
    expect(await MaintenanceSchedule.countDocuments({ supplier: supplier._id, car: carId })).toBeGreaterThanOrEqual(1)
  })
})
