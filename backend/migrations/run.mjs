#!/usr/bin/env node
/**
 * R35 (gap-hunt #10) - migration ledger runner CLI.
 *
 * Usage (from the repo root, BC_DB_URI pointing at the target copy):
 *   node backend/migrations/run.mjs              # dry-run plan (default)
 *   node backend/migrations/run.mjs --status     # same plan, status wording
 *   node backend/migrations/run.mjs --apply --confirm <database>
 *
 * Dry-run is the default and writes nothing. --apply refuses unless
 * --confirm names the database the URI actually points at (same
 * R13-DATA-07 guard as the legacy one-off scripts): a typo'd URI
 * must not migrate the wrong client copy. Applied migrations are
 * recorded in the SchemaMigration ledger (name/hash/appliedAt);
 * a re-run is a no-op; a hash mismatch or an unknown ledger entry
 * refuses loud. See backend/migrations/README.md.
 */
import { MongoClient } from 'mongodb'
import { applyMigrations, LEDGER_COLLECTION } from './ledger.mjs'

const argv = process.argv.slice(2)
const KNOWN = ['--apply', '--status', '--confirm', '--help', '-h']
for (let i = 0; i < argv.length; i += 1) {
  if (!KNOWN.includes(argv[i])) {
    console.error(`unknown argument: ${argv[i]} (known: ${KNOWN.join(' ')})`)
    process.exit(2)
  }
  if (argv[i] === '--confirm') i += 1
}
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('Usage: node backend/migrations/run.mjs [--status] [--apply --confirm <database>]')
  console.log('Dry-run plan by default (writes nothing). --apply records pending migrations in the SchemaMigration ledger, in order, idempotently.')
  process.exit(0)
}

const apply = argv.includes('--apply')
const uri = process.env.BC_DB_URI
if (!uri) {
  console.error('BC_DB_URI is required (point it at the target database)')
  process.exit(2)
}

const client = new MongoClient(uri)
try {
  await client.connect()
  const db = client.db()
  const dbName = db.databaseName
  console.log(`Target database: ${dbName}`)
  const confirmIndex = argv.indexOf('--confirm')
  const confirmDb = confirmIndex >= 0 ? argv[confirmIndex + 1] : undefined
  if (apply && confirmDb !== dbName) {
    console.error(`ABORT: --apply requires --confirm <database> matching the target database "${dbName}" - run the dry-run first, read the plan, then re-run with --apply --confirm ${dbName}`)
    process.exit(1)
  }

  const result = await applyMigrations(db, { dryRun: !apply })
  for (const entry of result.applied) {
    const at = entry.appliedAt ? new Date(entry.appliedAt).toISOString() : 'unknown time'
    console.log(`applied  ${entry.name}${entry.baseline ? ' (baseline)' : ''} at ${at}`)
  }
  for (const entry of result.ranNow) {
    console.log(`ran now  ${entry.name}${entry.baseline ? ' (baseline)' : ''} hash=${entry.hash.slice(0, 12)}`)
  }
  if (result.dryRun) {
    for (const entry of result.pending) {
      console.log(`pending  ${entry.name}${entry.baseline ? ' (baseline)' : ''} hash=${entry.hash.slice(0, 12)}`)
    }
    console.log(result.pending.length === 0
      ? `OK - ledger ${LEDGER_COLLECTION} is up to date, nothing pending.`
      : `DRY RUN - ${result.pending.length} migration(s) pending, nothing written. Re-run with --apply --confirm ${dbName} to apply.`)
  } else {
    console.log(result.ranNow.length === 0
      ? `OK - nothing to do, ledger ${LEDGER_COLLECTION} already up to date (idempotent no-op).`
      : `OK - applied ${result.ranNow.length} migration(s), recorded in ${LEDGER_COLLECTION}.`)
  }
} catch (error) {
  console.error(`ABORT: ${error.message}`)
  process.exit(1)
} finally {
  await client.close()
}
