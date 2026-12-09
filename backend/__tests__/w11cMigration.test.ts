import 'dotenv/config'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import url from 'node:url'
import { MongoClient, ObjectId } from 'mongodb'
import * as env from '../src/config/env.config'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// R13-DATA-07 — the migration is exercised end-to-end (spawned as a
// subprocess, exactly as an operator runs it) against a throwaway
// database on the same mongod as the test run — never the ga-test
// database the suites share, and never a live database.
const throwawayUri = () => {
  const uri = new URL(env.DB_URI)
  uri.pathname = '/ga-test-w11c'
  return uri.toString()
}

const migrationPath = path.resolve(__dirname, '../migrations/w11c-2026-12-04.mjs')

const runMigration = (args: string[]) => spawnSync(process.execPath, [migrationPath, ...args], {
  env: { ...process.env, BC_DB_URI: throwawayUri() },
  encoding: 'utf8',
  timeout: 60000,
})

const seedCars = async (client: MongoClient) => {
  const cars = client.db().collection('Car')
  await cars.deleteMany({})
  await cars.insertMany([
    { _id: new ObjectId(), name: 'Live Missing', licensePlate: 'W11C-001' },
    { _id: new ObjectId(), name: 'Live Seeded', licensePlate: 'W11C-002', bookingReservationVersion: 0 },
    { _id: new ObjectId(), name: 'Trashed Missing', licensePlate: 'W11C-003', deletedAt: new Date() },
    { _id: new ObjectId(), name: 'Trashed Seeded', licensePlate: 'W11C-004', bookingReservationVersion: 0, deletedAt: new Date() },
  ])
}

const state = async (client: MongoClient) => {
  const cars = client.db().collection('Car')
  return {
    liveMissing: await cars.countDocuments({ bookingReservationVersion: { $exists: false }, deletedAt: null }),
    liveZero: await cars.countDocuments({ bookingReservationVersion: 0, deletedAt: null }),
    trashedMissing: await cars.countDocuments({ bookingReservationVersion: { $exists: false }, deletedAt: { $ne: null } }),
  }
}

describe('R13-DATA-07 w11c migration', () => {
  it('dry run writes nothing; --apply seeds live cars only and leaves trashed cars untouched', async () => {
    const client = new MongoClient(throwawayUri())
    try {
      await client.connect()
      await seedCars(client)

      const dry = runMigration([])
      expect(dry.status).toBe(0)
      expect(dry.stdout).toContain('Target database: ga-test-w11c')
      const afterDry = await state(client)
      expect(afterDry.liveMissing).toBe(1)
      expect(afterDry.trashedMissing).toBe(1)

      const first = runMigration(['--apply', '--confirm', 'ga-test-w11c'])
      expect(first.status).toBe(0)
      expect(first.stdout).toContain('OK — migration applied and verified.')
      const afterFirst = await state(client)
      expect(afterFirst.liveMissing).toBe(0)
      expect(afterFirst.liveZero).toBe(2)
      expect(afterFirst.trashedMissing).toBe(1)

      const second = runMigration(['--apply', '--confirm', 'ga-test-w11c'])
      expect(second.status).toBe(0)
      expect(second.stdout).toContain('OK — migration applied and verified.')
      const afterSecond = await state(client)
      expect(afterSecond.liveMissing).toBe(0)
      expect(afterSecond.trashedMissing).toBe(1)
    } finally {
      await client.close()
    }
  })

  it('--apply without --confirm, or with the wrong database, aborts before writing anything', async () => {
    const client = new MongoClient(throwawayUri())
    try {
      await client.connect()
      await seedCars(client)

      const noConfirm = runMigration(['--apply'])
      expect(noConfirm.status).toBe(1)
      expect(noConfirm.stderr).toContain('--confirm')
      expect(noConfirm.stdout).toContain('Target database: ga-test-w11c')
      const wrongDb = runMigration(['--apply', '--confirm', 'ga-test'])
      expect(wrongDb.status).toBe(1)
      expect(wrongDb.stderr).toContain('--confirm')
      const after = await state(client)
      expect(after.liveMissing).toBe(1)
      expect(after.trashedMissing).toBe(1)
    } finally {
      await client.close()
    }
  })
})
