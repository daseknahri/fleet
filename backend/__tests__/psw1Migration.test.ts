import 'dotenv/config'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import url from 'node:url'
import { MongoClient, ObjectId } from 'mongodb'
import * as env from '../src/config/env.config'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const CENTRE_LOGAN_ID = new ObjectId('6af25966b7e6b4f5b6a897d9')
const AIRPORT_LOGAN_ID = new ObjectId('6aff9f53a4fc7502d15e73ae')
const RETIRE_REASON = 'PS-01 (D5): retired duplicate Dacia Logan — keep airport TEST-001'

// R13-DATA-04 — the migration is exercised end-to-end (spawned as a
// subprocess, exactly as an operator runs it) against a throwaway
// database on the same mongod as the test run — never the ga-test
// database the suites share, and never a live database.
const throwawayUri = () => {
  const uri = new URL(env.DB_URI)
  uri.pathname = '/ga-test-psw1'
  return uri.toString()
}

const migrationPath = path.resolve(__dirname, '../migrations/ps-w1-2026-12-04.mjs')

const runMigration = (args: string[]) => spawnSync(process.execPath, [migrationPath, ...args], {
  env: { ...process.env, BC_DB_URI: throwawayUri() },
  encoding: 'utf8',
  timeout: 60000,
})

const seedFleet = async (client: MongoClient) => {
  const cars = client.db().collection('Car')
  await cars.deleteMany({})
  await cars.insertMany([
    { _id: CENTRE_LOGAN_ID, name: 'Dacia Logan GA Test', licensePlate: 'GA-TEST-001', mileage: 100 },
    { _id: AIRPORT_LOGAN_ID, name: 'TEST - Dacia Logan', licensePlate: 'GA-TEST-002', mileage: -1 },
    { _id: new ObjectId(), name: 'TEST - Dacia Sandero', licensePlate: 'GA-TEST-003', mileage: 120 },
    { _id: new ObjectId(), name: 'TEST - Dacia Duster', licensePlate: 'GA-TEST-004', mileage: 0 },
    { _id: new ObjectId(), name: 'Renault Clio', licensePlate: 'GA-TEST-005', mileage: 50 },
  ])
}

const fleetState = async (client: MongoClient) => {
  const cars = client.db().collection('Car')
  const centre = await cars.findOne({ _id: CENTRE_LOGAN_ID })
  const unlimited = await cars.countDocuments({ name: /^TEST - /, deletedAt: null, mileage: -1 })
  const live = await cars.countDocuments({ name: /^TEST - /, deletedAt: null })
  return { centre, unlimited, live }
}

describe('R13-DATA-04 ps-w1 migration', () => {
  it('dry run writes nothing; two --apply runs exit 0 with identical fleet state', async () => {
    const client = new MongoClient(throwawayUri())
    try {
      await client.connect()
      await seedFleet(client)

      const dry = runMigration([])
      expect(dry.status).toBe(0)
      const afterDry = await fleetState(client)
      expect(afterDry.centre?.deletedAt).toBeUndefined()
      expect(afterDry.unlimited).toBe(1)

      const first = runMigration(['--apply', '--confirm', 'ga-test-psw1'])
      expect(first.status).toBe(0)
      expect(first.stdout).toContain('OK — migration applied and verified.')
      const afterFirst = await fleetState(client)
      expect(afterFirst.centre?.deletedAt).toBeTruthy()
      expect(afterFirst.centre?.deleteReason).toBe(RETIRE_REASON)
      expect(afterFirst.unlimited).toBe(afterFirst.live)
      expect(afterFirst.live).toBe(3)

      const second = runMigration(['--apply', '--confirm', 'ga-test-psw1'])
      expect(second.status).toBe(0)
      expect(second.stdout).toContain('already retired')
      expect(second.stdout).toContain('OK — migration applied and verified.')
      const afterSecond = await fleetState(client)
      expect(afterSecond.centre?.deletedAt?.toISOString()).toBe(afterFirst.centre?.deletedAt?.toISOString())
      expect(afterSecond.unlimited).toBe(afterFirst.unlimited)
      expect(afterSecond.live).toBe(afterFirst.live)
    } finally {
      await client.close()
    }
  })

  it('a re-run after a partial apply (centre already retired, fleet not unlimited) completes the mileage step', async () => {
    const client = new MongoClient(throwawayUri())
    try {
      await client.connect()
      await seedFleet(client)
      const cars = client.db().collection('Car')
      const retiredAt = new Date()
      await cars.updateOne({ _id: CENTRE_LOGAN_ID }, {
        $set: { deletedAt: retiredAt, deleteReason: RETIRE_REASON },
        $push: { trashHistory: { at: retiredAt, action: 'trashed', reason: RETIRE_REASON } },
      } as any)

      const run = runMigration(['--apply', '--confirm', 'ga-test-psw1'])
      expect(run.status).toBe(0)
      expect(run.stdout).toContain('already retired')
      const after = await fleetState(client)
      expect(after.centre?.deletedAt?.toISOString()).toBe(retiredAt.toISOString())
      expect(after.unlimited).toBe(after.live)
      expect(after.live).toBe(3)
    } finally {
      await client.close()
    }
  })

  it('a centre trashed with a different reason still aborts', async () => {
    const client = new MongoClient(throwawayUri())
    try {
      await client.connect()
      await seedFleet(client)
      const cars = client.db().collection('Car')
      await cars.updateOne({ _id: CENTRE_LOGAN_ID }, { $set: { deletedAt: new Date(), deleteReason: 'somebody trashed it by hand' } })

      const run = runMigration(['--apply', '--confirm', 'ga-test-psw1'])
      expect(run.status).toBe(1)
      expect(run.stderr).toContain('ABORT')
      const after = await fleetState(client)
      expect(after.unlimited).toBe(1)
    } finally {
      await client.close()
    }
  })
})

describe('R13-DATA-07 ps-w1 migration --confirm gate', () => {
  it('--apply without --confirm, or with the wrong database, aborts before writing anything', async () => {
    const client = new MongoClient(throwawayUri())
    try {
      await client.connect()
      await seedFleet(client)

      const noConfirm = runMigration(['--apply'])
      expect(noConfirm.status).toBe(1)
      expect(noConfirm.stderr).toContain('--confirm')
      expect(noConfirm.stdout).toContain('Target database: ga-test-psw1')
      const wrongDb = runMigration(['--apply', '--confirm', 'ga-test'])
      expect(wrongDb.status).toBe(1)
      expect(wrongDb.stderr).toContain('--confirm')
      const after = await fleetState(client)
      expect(after.centre?.deletedAt).toBeUndefined()
      expect(after.unlimited).toBe(1)
    } finally {
      await client.close()
    }
  })
})
