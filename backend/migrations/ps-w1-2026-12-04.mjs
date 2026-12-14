/**
 * PS-W1 data migration (PS-01 + PS-06) — decisions D5 + D3.
 *
 * (a) PS-01 (D5): retire the CENTRE Logan — the pre-existing record
 *     "Dacia Logan GA Test", plate GA-TEST-001, id
 *     6af25966b7e6b4f5b6a897d9. Retire = trash it (deletedAt + reason +
 *     trashHistory), NEVER hard-delete. The airport TEST-001
 *     (id 6aff9f53a4fc7502d15e73ae) is KEPT — this script aborts unless
 *     that car exists, is named "TEST - Dacia Logan" and is not trashed.
 * (b) PS-06 (D3): set mileage = -1 (unlimited) on every live TEST-fleet
 *     car (name starting with "TEST - "), so the homepage "Unlimited
 *     Mileage" claim is true car-for-car.
 *
 * Usage (from the repo root):
 *   node backend/migrations/ps-w1-2026-12-04.mjs [--apply] [--confirm <db>]
 *   BC_DB_URI must point at the target database.
 *   R13-DATA-07: --apply refuses to run unless --confirm names the
 *   database the URI actually points at (printed as "Target database"
 *   by the dry run) - a typo'd URI must not retire/seed in the wrong
 *   database.
 *
 * Without --apply this is a DRY RUN: it prints exactly what it would
 * change and exits 0 without writing anything. With --apply it writes,
 * then re-reads and prints the after-state as verification.
 *
 * R13-DATA-04: the migration is safe to re-run — an already-retired
 * Centre Logan with the expected reason logs and continues (a different
 * reason still aborts), and both writes run in one transaction when the
 * topology supports it (standalone mongod: sequential writes + warning;
 * the re-run completes a half-applied state).
 *
 * Live-DB instructions (deploy step): run the dry run against the
 * production database first, confirm the counts (1 car to retire,
 * 8 cars to unlimit - TEST-006 is already -1), then run with
 * --apply --confirm <db> (the database name the dry run printed),
 * then verify with:
 *   db.Car.countDocuments({ _id: ObjectId('6af25966b7e6b4f5b6a897d9'), deletedAt: { $ne: null } }) // 1
 *   db.Car.countDocuments({ name: /^TEST - /, deletedAt: null, mileage: -1 })                 // 9
 *   db.Car.countDocuments({ name: /^TEST - /, deletedAt: null })                              // 9
 */
import { MongoClient, ObjectId } from 'mongodb'

const CENTRE_LOGAN_ID = '6af25966b7e6b4f5b6a897d9'
const CENTRE_LOGAN_NAME = 'Dacia Logan GA Test'
const CENTRE_LOGAN_PLATE = 'GA-TEST-001'
const AIRPORT_LOGAN_ID = '6aff9f53a4fc7502d15e73ae'
const AIRPORT_LOGAN_NAME = 'TEST - Dacia Logan'
const RETIRE_REASON = 'PS-01 (D5): retired duplicate Dacia Logan — keep airport TEST-001'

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
  // R13-DATA-07 - target-database identity check: print the database
  // the URI actually points at, and refuse --apply unless the operator
  // confirms it by name. A typo'd BC_DB_URI used to retire/seed in
  // whatever database it pointed at; the dry-run printout was the
  // only check.
  const dbName = client.db().databaseName
  console.log(`Target database: ${dbName}`)
  const confirmIndex = process.argv.indexOf('--confirm')
  const confirmDb = confirmIndex >= 0 ? process.argv[confirmIndex + 1] : undefined
  if (apply && confirmDb !== dbName) {
    fail(`--apply requires --confirm <database> matching the target database "${dbName}" - re-run with --apply --confirm ${dbName} after checking the dry-run printout`)
  }
  const cars = client.db().collection('Car')
  const now = new Date()

  // (a) Centre Logan — verify identity before touching anything.
  const centre = await cars.findOne({ _id: new ObjectId(CENTRE_LOGAN_ID) })
  if (!centre) {
    fail(`Centre Logan ${CENTRE_LOGAN_ID} not found — refusing to guess`)
  }
  if (centre.name !== CENTRE_LOGAN_NAME || centre.licensePlate !== CENTRE_LOGAN_PLATE) {
    fail(`Centre Logan identity mismatch: name=${centre.name} plate=${centre.licensePlate} — refusing to touch it`)
  }
  if (centre.deletedAt) {
    // R13-DATA-04 — an already-trashed Centre Logan with the expected
    // reason is OK: log and continue to the mileage step, so a re-run
    // after a partial apply exits 0. A different reason still aborts
    // (refusing to guess what trashed it).
    if (centre.deleteReason === RETIRE_REASON) {
      console.log('Centre Logan is already retired (PS-01 reason matches) — continuing with the mileage step')
    } else {
      fail(`Centre Logan is already trashed with a different reason (${centre.deleteReason}) — refusing to guess`)
    }
  }

  // Airport TEST-001 must exist and be live, or the whole run aborts.
  const airport = await cars.findOne({ _id: new ObjectId(AIRPORT_LOGAN_ID) })
  if (!airport) {
    fail(`Airport TEST-001 ${AIRPORT_LOGAN_ID} not found — refusing to retire its twin`)
  }
  if (airport.name !== AIRPORT_LOGAN_NAME) {
    fail(`Airport TEST-001 identity mismatch: name=${airport.name} — refusing`)
  }
  if (airport.deletedAt) {
    fail('Airport TEST-001 is trashed — refusing to retire the Centre Logan')
  }

  // (b) TEST fleet mileage — live TEST cars that are not unlimited yet.
  const testCars = await cars
    .find({ name: /^TEST - /, deletedAt: null })
    .project({ _id: 1, name: 1, mileage: 1 })
    .toArray()
  const toUnlimit = testCars.filter((car) => car.mileage !== -1)

  console.log(`Centre Logan to retire: ${centre.deletedAt ? '0 (already retired)' : `1 (${centre.name}, plate ${centre.licensePlate})`}`)
  console.log(`Airport TEST-001 kept: ${airport.name} (mileage ${airport.mileage})`)
  console.log(`TEST fleet live: ${testCars.length}, already unlimited: ${testCars.length - toUnlimit.length}, to set mileage=-1: ${toUnlimit.length}`)
  for (const car of toUnlimit) {
    console.log(`  mileage ${car.mileage} -> -1: ${car.name} (${car._id})`)
  }

  if (!apply) {
    console.log('DRY RUN — no changes written. Re-run with --apply to apply.')
    process.exit(0)
  }

  // R13-DATA-04 — both writes run in one transaction when the topology
  // supports it (same supportsTransactions rule as the ledger: anything
  // but a standalone mongod). On a standalone topology the writes run in
  // order with a loud warning, and the idempotent re-run above is the
  // recovery path: the retire step is skipped when already retired, the
  // mileage step only touches cars that are not -1 yet.
  const alreadyRetired = !!centre.deletedAt
  const retireCentre = (session) => cars.updateOne(
    { _id: centre._id },
    {
      $set: { deletedAt: now, deleteReason: RETIRE_REASON },
      $push: { trashHistory: { at: now, action: 'trashed', reason: RETIRE_REASON } },
    },
    { session },
  )
  const unlimitFleet = (session) => (toUnlimit.length > 0
    ? cars.updateMany(
      { _id: { $in: toUnlimit.map((car) => car._id) } },
      { $set: { mileage: -1 } },
      { session },
    )
    : Promise.resolve())
  const applyWrites = async (session) => {
    if (!alreadyRetired) {
      await retireCentre(session)
    }
    await unlimitFleet(session)
  }
  const topologyType = client.topology?.description?.type
  const supportsTransactions = !!topologyType && topologyType !== 'Single' && topologyType !== 'Unknown'
  const session = client.startSession()
  try {
    if (supportsTransactions) {
      await session.withTransaction(() => applyWrites(session))
    } else {
      console.warn('WARNING: database topology does not support transactions (standalone mongod) — the migration runs non-atomically; a failure between the two writes leaves a half-applied state that the idempotent re-run completes')
      await applyWrites(session)
    }
  } finally {
    await session.endSession()
  }

  // Verification — re-read, never trust the write result alone.
  const afterCentre = await cars.findOne({ _id: centre._id })
  const afterUnlimited = await cars.countDocuments({ name: /^TEST - /, deletedAt: null, mileage: -1 })
  const afterLive = await cars.countDocuments({ name: /^TEST - /, deletedAt: null })
  console.log(`After: Centre Logan deletedAt=${afterCentre.deletedAt?.toISOString() || null}`)
  console.log(`After: TEST fleet live=${afterLive}, unlimited=${afterUnlimited}`)
  if (!afterCentre.deletedAt || afterUnlimited !== afterLive) {
    fail('verification failed — check the database state')
  }
  console.log('OK — migration applied and verified.')
} finally {
  await client.close()
}
