/**
 * W11-C data migration (R11-N08) — seed bookingReservationVersion: 0 on
 * every car missing the field.
 *
 * The Car schema defaults new cars to 0 (Car.ts), so only cars created
 * before the field existed (or inserted outside Mongoose) lack it. Those
 * legacy cars match the $exists leg of the optimistic bump in
 * bookingReservationHelper.ts and stamp version 1 on their first bump.
 * Seeding 0 closes that legacy path: after this migration runs, no car
 * matches the $exists leg, and a follow-up wave can drop it.
 *
 * Idempotent: only cars where the field does not exist are touched, and
 * re-running reports 0 to seed. Safe to run before or after the W11-C
 * deploy — the seeded value (0) is exactly what the first bump would
 * have produced as its starting point.
 *
 * Usage (from the repo root):
 *   node backend/migrations/w11c-2026-12-04.mjs [--apply]
 *   BC_DB_URI must point at the target database.
 *
 * Without --apply this is a DRY RUN: it prints exactly what it would
 * change and exits 0 without writing anything. With --apply it writes,
 * then re-reads and prints the after-state as verification.
 */
import { MongoClient } from 'mongodb'

const apply = process.argv.includes('--apply')
const uri = process.env.BC_DB_URI

if (!uri) {
  console.error('BC_DB_URI is required (point it at the target database)')
  process.exit(2)
}

const fail = (message) => {
  console.error(`ABORT: ${message}`)
  process.exit(1)
}

const client = new MongoClient(uri)

try {
  await client.connect()
  const cars = client.db().collection('Car')

  const missing = await cars
    .find({ bookingReservationVersion: { $exists: false } })
    .project({ _id: 1, name: 1, licensePlate: 1, deletedAt: 1 })
    .toArray()
  const live = await cars.countDocuments({ deletedAt: null })
  const total = await cars.countDocuments({})

  console.log(`Cars total: ${total}, live (not trashed): ${live}`)
  console.log(`Cars missing bookingReservationVersion: ${missing.length}`)
  for (const car of missing) {
    console.log(`  seed 0: ${car.name} (${car._id}) plate=${car.licensePlate || '-'} trashed=${!!car.deletedAt}`)
  }

  if (!apply) {
    console.log('DRY RUN — no changes written. Re-run with --apply to apply.')
    process.exit(0)
  }

  if (missing.length > 0) {
    await cars.updateMany(
      { bookingReservationVersion: { $exists: false } },
      { $set: { bookingReservationVersion: 0 } },
    )
  }

  // Verification — re-read, never trust the write result alone.
  const afterMissing = await cars.countDocuments({ bookingReservationVersion: { $exists: false } })
  const afterZero = await cars.countDocuments({ bookingReservationVersion: 0 })
  console.log(`After: missing=${afterMissing}, version 0=${afterZero}`)
  if (afterMissing !== 0) {
    fail('verification failed — cars still missing bookingReservationVersion')
  }
  console.log('OK — migration applied and verified.')
} finally {
  await client.close()
}
