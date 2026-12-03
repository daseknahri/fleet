/**
 * Seeds the late-return fixture for spec (d) — run by global-setup after
 * seed-dev (it needs the seeded users/cars/locations).
 *
 * Why a DB seed, not the API: the server's validateBookingWindow refuses
 * any pickup less than minPickupHours from now (create-booking and
 * checkout both call it), so a booking with a PAST rental window cannot
 * be created through the API or the UI. The late-return predicate needs
 * exactly that: an Active booking past `to` with no return inspection.
 * This mirrors the Wave-6 Jest fixture (makeBooking with from=-5d,
 * to=-1d, lifecycle Active) — the fixture is data, the behavior under
 * test (search exclusion, dashboard counts, bookable-again after
 * return+complete) still goes through the real UI/API.
 *
 * The fixture uses the Toyota Camry, so it never interferes with the
 * other specs (which use the Golf, Model 3, X3 and Mustang). Run with
 * cwd=backend so `mongoose` resolves from backend/node_modules; the
 * compiled models come from backend/dist. Writes the booking + car ids
 * into e2e/.test-env.json under `lateReturn`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// mongoose lives in backend/node_modules (a backend dep, not a root one),
// and ESM resolves bare imports from the importing file's location —
// e2e/ has no mongoose, so import it by explicit relative path.
import mongoose from '../../backend/node_modules/mongoose/index.js'
import * as bookcarsTypes from '../../packages/bookcars-types/index.js'
import Booking from '../../backend/dist/src/models/Booking.js'
import User from '../../backend/dist/src/models/User.js'
import Car from '../../backend/dist/src/models/Car.js'
import Location from '../../backend/dist/src/models/Location.js'
import LocationValue from '../../backend/dist/src/models/LocationValue.js'
import ContractInspection from '../../backend/dist/src/models/ContractInspection.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const envFile = path.join(__dirname, '..', '.test-env.json')
const day = 86400000

async function main() {
  const uri = process.env.BC_DB_URI
  if (!uri) {
    throw new Error('seed-late-return: BC_DB_URI is not set')
  }
  await mongoose.connect(uri)

  const supplier = await User.findOne({ email: 'dev-seed-supplier@bookcars.ma' }).lean()
  const driver = await User.findOne({ email: 'dev-seed-customer@bookcars.ma' }).lean()
  if (!supplier || !driver) {
    throw new Error('seed-late-return: seed supplier/driver not found — run seed-dev first')
  }
  const sfoValue = await LocationValue.findOne({ language: 'en', value: 'San Francisco Airport (SFO)' }).lean()
  if (!sfoValue) {
    throw new Error('seed-late-return: SFO location value not found')
  }
  const location = await Location.findOne({ values: sfoValue._id }).lean()
  const car = await Car.findOne({ supplier: supplier._id, name: 'Toyota Camry' }).lean()
  if (!location || !car) {
    throw new Error('seed-late-return: SFO location / Camry not found')
  }

  const booking = await Booking.create({
    supplier: supplier._id,
    car: car._id,
    driver: driver._id,
    pickupLocation: location._id,
    dropOffLocation: location._id,
    from: new Date(Date.now() - 5 * day),
    to: new Date(Date.now() - 1 * day),
    status: 'deposit',
    lifecycle: 'active',
    price: 200,
    sessionId: 'e2e-late-return',
    financialSnapshot: {
      version: 1,
      baseCurrency: 'MAD',
      paymentCurrency: 'MAD',
      mode: 'deposit',
      rentalTotal: 200,
      depositAmount: 350,
      amountDueNow: 200,
      amountDueNowInPaymentCurrency: 200,
      quotedAt: new Date(),
    },
  })

  const env = JSON.parse(fs.readFileSync(envFile, 'utf8'))
  env.lateReturn = { bookingId: booking._id.toString(), carId: car._id.toString() }
  fs.writeFileSync(envFile, JSON.stringify(env, null, 2))
  console.log(`[e2e setup] late-return fixture seeded: booking ${booking._id} on Camry ${car._id}`)

  // The handover inspection a real Active booking would carry — the
  // return leg compares its odometer against this one, so the fixture
  // must have it (same shape as the Wave-6 Jest fixture's Return
  // inspection, but type Handover).
  await ContractInspection.create({
    supplier: supplier._id,
    booking: booking._id,
    car: car._id,
    type: bookcarsTypes.InspectionType.Handover,
    occurredAt: new Date(Date.now() - 5 * day),
    odometer: 50000,
    fuelLevel: 80,
  })
  console.log('[e2e setup] late-return handover inspection seeded (odometer 50000, fuel 80)')
  await mongoose.disconnect()
}

main().catch((err) => {
  console.error('[e2e setup] seed-late-return failed:', err)
  process.exit(1)
})
