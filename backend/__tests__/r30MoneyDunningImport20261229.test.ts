import 'dotenv/config'
import ExcelJS from 'exceljs'
import { nanoid } from 'nanoid'
import { appRequest } from './appRequest'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as env from '../src/config/env.config'
import * as testHelper from './testHelper'
import { runReminderTick } from '../src/utils/reminderScheduler'
import { runSubscriptionDunning } from '../src/utils/subscriptionDunning'
import Booking from '../src/models/Booking'
import Car from '../src/models/Car'
import Invoice from '../src/models/Invoice'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import PlatformSubscription from '../src/models/PlatformSubscription'
import Token from '../src/models/Token'
import User from '../src/models/User'

/**
 * R30 money #2 + #3 (29 Dec 2026):
 * - #2 subscription dunning fires from the 60 s reminder scheduler
 *   tick by itself (was manual Billing button only), deduped per
 *   stage per UTC day, stage-change and next-day re-notify, and a
 *   concurrent claim race notifies exactly once.
 * - #3 bulk car/booking import commit runs the same subscription
 *   enforcement as single create: enforce + suspended -> 402
 *   SUBSCRIPTION_INACTIVE with zero rows created, dry-run free,
 *   clients import ungated; warn + suspended -> proceeds with the
 *   X-Subscription-Warning header and creates the rows.
 */

const DAY = 24 * 60 * 60 * 1000
let SUPPLIER_ID: string
let LOCATION_ID: string
let LOCATION_NAME: string
let supplierToken: string
let clientEmail: string
const plate = `R30-${nanoid(6).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}`
const savedEnforcement = process.env.BC_SUBSCRIPTION_ENFORCEMENT

const buildWorkbook = async (headers: string[], rows: unknown[][]): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Data')
  sheet.addRow(headers)
  for (const row of rows) {
    sheet.addRow(row)
  }
  const out = await workbook.xlsx.writeBuffer()
  return Buffer.from(out as unknown as ArrayBuffer)
}

const carWorkbook = () => buildWorkbook(
  ['name', 'licensePlate', 'locations', 'dailyPrice', 'deposit'],
  [['Dacia Logan', plate, LOCATION_NAME, '300', '5000']],
)

const bookingWorkbook = () => {
  const from = new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10)
  const to = new Date(Date.now() + 13 * DAY).toISOString().slice(0, 10)
  return buildWorkbook(
    ['carPlate', 'clientEmail', 'from', 'to', 'price'],
    [[plate, clientEmail, from, to, '900']],
  )
}

const postImport = async (entity: string, buffer: Buffer, dryRun: boolean) => appRequest(app)
  .post(`/api/imports/${entity}`)
  .set(env.X_ACCESS_TOKEN, supplierToken)
  .field('dryRun', dryRun ? 'true' : 'false')
  .attach('file', buffer, `${entity}.xlsx`)

const dunningNotes = async (stage: string) => Notification.countDocuments({
  user: SUPPLIER_ID,
  message: { $regex: stage },
})

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  await testHelper.initialize()
  const supplierName = testHelper.getSupplierName()
  SUPPLIER_ID = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
  supplierToken = await testHelper.generateToken(SUPPLIER_ID)
  LOCATION_NAME = `R30 Money Loc ${nanoid(6)}`
  LOCATION_ID = await testHelper.createLocation(LOCATION_NAME, `R30 Money Loc FR ${nanoid(6)}`)
  clientEmail = `r30-money-client-${nanoid(8)}@test.bookcars.ma`
  await new User({
    email: clientEmail,
    fullName: 'R30 Money Client',
    language: 'en',
    type: bookcarsTypes.UserType.User,
    supplier: SUPPLIER_ID,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    avatar: 'avatar.jpg',
  }).save()
  await PlatformSubscription.deleteMany({})
})

afterAll(async () => {
  if (savedEnforcement === undefined) {
    delete process.env.BC_SUBSCRIPTION_ENFORCEMENT
  } else {
    process.env.BC_SUBSCRIPTION_ENFORCEMENT = savedEnforcement
  }
  await Booking.deleteMany({ supplier: SUPPLIER_ID })
  await Invoice.deleteMany({ supplier: SUPPLIER_ID })
  await Car.deleteMany({ supplier: SUPPLIER_ID })
  await PlatformSubscription.deleteMany({})
  await Notification.deleteMany({ user: SUPPLIER_ID })
  await NotificationCounter.deleteMany({ user: SUPPLIER_ID })
  const clients = await User.find({ supplier: SUPPLIER_ID, type: bookcarsTypes.UserType.User }).select('_id').lean()
  await Token.deleteMany({ user: { $in: clients.map((c) => c._id) } })
  await User.deleteMany({ _id: { $in: clients.map((c) => c._id) } })
  const location = await Location.findByIdAndDelete(LOCATION_ID)
  if (location) {
    await LocationValue.deleteMany({ _id: { $in: location.values } })
  }
  await testHelper.deleteSupplier(SUPPLIER_ID)
  await testHelper.close()
  await databaseHelper.close()
})

describe('R30 #2 dunning in the 60s scheduler tick', () => {
  it('tick notifies once per stage per UTC day; next day and stage change re-notify', async () => {
    const now = new Date()
    await new PlatformSubscription({
      supplier: SUPPLIER_ID,
      status: 'active',
      monthlyAmount: 149,
      setupAmount: 0,
      currency: 'MAD',
      nextDueAt: new Date(now.getTime() + 3 * DAY),
    }).save()

    // First tick: due-soon notifies agency staff by itself.
    await runReminderTick(now)
    expect(await dunningNotes('due-soon')).toBe(1)
    // Second tick same day, same stage: deduped, no new notification.
    await runReminderTick(new Date(now.getTime() + 60_000))
    expect(await dunningNotes('due-soon')).toBe(1)
    // Next UTC day, same stage: notifies again.
    await runReminderTick(new Date(now.getTime() + DAY))
    expect(await dunningNotes('due-soon')).toBe(2)
    // Stage change same day (now past due -> grace): notifies again.
    await PlatformSubscription.updateOne({}, { $set: { nextDueAt: new Date(now.getTime() - 2 * DAY) } })
    await runReminderTick(new Date(now.getTime() + DAY + 60_000))
    expect(await dunningNotes('grace')).toBe(1)
    await runReminderTick(new Date(now.getTime() + DAY + 120_000))
    expect(await dunningNotes('grace')).toBe(1)
    // Never auto-suspends: stored status is untouched.
    const stored = await PlatformSubscription.findOne({}).lean()
    expect(stored?.status).toBe('active')
    expect(stored?.lastDunningStage).toBe('grace')
  })

  it('concurrent claims (tick racing manual run) notify exactly once', async () => {
    await PlatformSubscription.updateOne({}, { $unset: { lastDunningAt: 1, lastDunningStage: 1 } })
    const before = await dunningNotes('grace')
    const now = new Date()
    const results = await Promise.all([
      runSubscriptionDunning({ now }),
      runSubscriptionDunning({ now }),
      runSubscriptionDunning({ now }),
    ])
    const totalNotified = results.reduce((sum, r) => sum + r.notified, 0)
    expect(totalNotified).toBe(1)
    expect(results.filter((r) => r.skipped).length).toBe(2)
    expect(await dunningNotes('grace')).toBe(before + 1)
  })
})

describe('R30 #3 bulk import subscription enforcement parity', () => {
  it('enforce + suspended: car and booking import commits 402, zero rows; dry-run free; clients ungated', async () => {
    await PlatformSubscription.updateOne({}, { $set: { status: 'suspended' } })
    process.env.BC_SUBSCRIPTION_ENFORCEMENT = 'enforce'
    try {
      const cars = await postImport('cars', await carWorkbook(), false)
      expect(cars.status).toBe(402)
      expect(cars.body.code).toBe('SUBSCRIPTION_INACTIVE')
      expect(cars.body.status).toBe('suspended')
      expect(cars.headers['x-subscription-warning']).toBe('subscription-suspended')
      expect(await Car.countDocuments({ supplier: SUPPLIER_ID, licensePlate: plate })).toBe(0)

      const bookings = await postImport('bookings', await bookingWorkbook(), false)
      expect(bookings.status).toBe(402)
      expect(bookings.body.code).toBe('SUBSCRIPTION_INACTIVE')
      expect(await Booking.countDocuments({ supplier: SUPPLIER_ID })).toBe(0)

      // Dry-run creates nothing and stays free even in enforce mode.
      const dry = await postImport('cars', await carWorkbook(), true)
      expect(dry.status).toBe(200)
      expect(dry.body.validRows).toBe(1)
      expect(dry.body.created).toBe(0)
      expect(await Car.countDocuments({ supplier: SUPPLIER_ID, licensePlate: plate })).toBe(0)

      // Clients import is not "new work": ungated, same as single create.
      const clients = await postImport('clients', await buildWorkbook(
        ['fullName', 'email'],
        [['R30 Imported Client', `r30-imported-${nanoid(8)}@test.bookcars.ma`]],
      ), false)
      expect(clients.status).toBe(200)
      expect(clients.body.created).toBe(1)
    } finally {
      delete process.env.BC_SUBSCRIPTION_ENFORCEMENT
    }
  })

  it('warn + suspended: car and booking import commits proceed with warning header', async () => {
    process.env.BC_SUBSCRIPTION_ENFORCEMENT = 'warn'
    try {
      const cars = await postImport('cars', await carWorkbook(), false)
      expect(cars.status).toBe(200)
      expect(cars.headers['x-subscription-warning']).toBe('subscription-suspended')
      expect(cars.body.created).toBe(1)
      expect(await Car.countDocuments({ supplier: SUPPLIER_ID, licensePlate: plate })).toBe(1)

      const bookings = await postImport('bookings', await bookingWorkbook(), false)
      expect(bookings.status).toBe(200)
      expect(bookings.headers['x-subscription-warning']).toBe('subscription-suspended')
      expect(bookings.body.created).toBe(1)
      expect(bookings.body.errors).toEqual([])
      expect(await Booking.countDocuments({ supplier: SUPPLIER_ID })).toBe(1)
    } finally {
      delete process.env.BC_SUBSCRIPTION_ENFORCEMENT
    }
  })
})
