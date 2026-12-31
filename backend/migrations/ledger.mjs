/**
 * R35 (gap-hunt #10) - schema migration ledger + ordered idempotent
 * runner core.
 *
 * Why: copy-per-client means every schema/data change must land on
 * N databases, and until now there was no record of which copy ran
 * what (backend/migrations held two dated one-off scripts, referenced
 * by nothing). Everything since was additive, which is why it never
 * bit; the first non-additive change would have had no proof of
 * application per copy.
 *
 * Shape:
 * - Ledger collection `SchemaMigration`, one row per applied
 *   migration: { name (unique), hash, appliedAt, baseline }.
 * - MIGRATIONS below is the ordered registry. Order is the array
 *   order; names are prefixed 0001-, 0002-, ... and never reused.
 * - hash = sha256 over the migration definition (name + description
 *   + up-source, or the legacy script bytes for a baseline entry).
 *   If the ledger hash differs from the registry hash, the runner
 *   REFUSES: an applied migration was edited after the fact. Never
 *   edit an applied migration - add a new one.
 * - Dry-run is the default everywhere; applying is explicit
 *   (run.mjs --apply --confirm <db>).
 * - No destructive migrations: up() functions must be idempotent
 *   and additive/backfill-shaped. Anything that deletes or renames
 *   needs its own owner ruling and a backup first, not this runner.
 *
 * Baseline: the two 2026-12-04 one-off scripts are registered as
 * baseline entries. 0001 (ps-w1) was pilot-specific data surgery
 * (retire one named TEST car) - it is RECORDED, never executed by
 * this runner, so a fresh client copy baselines cleanly instead of
 * aborting on a car it never had. 0002 (w11c) is a safe idempotent
 * seed, so its up() performs the same seed: a copy that never ran
 * the one-off gets the data, a copy that did sees a no-op.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const LEDGER_COLLECTION = 'SchemaMigration'

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

const legacyScriptHash = (fileName) => {
  const here = dirname(fileURLToPath(import.meta.url))
  return sha256(readFileSync(join(here, fileName)))
}

/**
 * Ordered migration registry. Append only; never edit or reorder an
 * entry that any copy may have applied (the hash check refuses).
 * Each entry: { name, description, baseline?, up?(db), hash? }.
 * A baseline entry without up() is recorded only. A normal entry
 * must carry an idempotent up(db) using the raw mongodb driver.
 */
export const MIGRATIONS = [
  {
    name: '0001-ps-w1-2026-12-04',
    description: 'Baseline: PS-W1 pilot data fix (retire Centre Logan TEST duplicate, unlimited mileage on TEST fleet). Recorded, never executed by the runner - pilot-specific, a fresh copy never had that car.',
    baseline: true,
    hash: () => legacyScriptHash('ps-w1-2026-12-04.mjs'),
  },
  {
    name: '0002-w11c-2026-12-04',
    description: 'Baseline: seed bookingReservationVersion=0 on live cars missing the field (W11-C). Idempotent seed, safe on every copy.',
    baseline: true,
    up: async (db) => {
      await db.collection('Car').updateMany(
        { bookingReservationVersion: { $exists: false }, deletedAt: null },
        { $set: { bookingReservationVersion: 0 } },
      )
    },
  },
]

/** sha256 of a migration definition (tamper evidence for the ledger). */
export const migrationHash = (migration) => {
  if (typeof migration.hash === 'function') return migration.hash()
  if (typeof migration.hash === 'string' && migration.hash) return migration.hash
  return sha256([
    migration.name,
    migration.description || '',
    migration.baseline ? 'baseline' : 'normal',
    migration.up ? migration.up.toString() : 'record-only',
  ].join('\n'))
}

const validateRegistry = (migrations) => {
  const seen = new Set()
  for (const migration of migrations) {
    if (!migration.name || typeof migration.name !== 'string') {
      throw new Error('migration registry entry without a name')
    }
    if (seen.has(migration.name)) {
      throw new Error(`duplicate migration name in registry: ${migration.name}`)
    }
    seen.add(migration.name)
    if (!migration.baseline && typeof migration.up !== 'function') {
      throw new Error(`migration ${migration.name} has no up() and is not a baseline entry`)
    }
  }
}

/**
 * Plan against a database: which registry entries are applied,
 * pending, or hash-mismatched. Read-only; creates nothing (a missing
 * ledger collection reads as empty). Throws on a hash mismatch or a
 * ledger row the registry does not know (a copy ahead of this code:
 * deploy the matching head instead of guessing).
 */
export const planMigrations = async (db, migrations = MIGRATIONS) => {
  validateRegistry(migrations)
  const rows = await db.collection(LEDGER_COLLECTION).find({}).toArray()
  const byName = new Map(rows.map((row) => [row.name, row]))
  const known = new Set(migrations.map((m) => m.name))
  const unknown = rows.filter((row) => !known.has(row.name)).map((row) => row.name)
  if (unknown.length > 0) {
    throw new Error(
      `ledger contains migration(s) this code does not know: ${unknown.join(', ')} `
      + '- this copy is ahead of the deployed head; refusing to plan against it',
    )
  }
  const applied = []
  const pending = []
  for (const migration of migrations) {
    const row = byName.get(migration.name)
    const hash = migrationHash(migration)
    if (!row) {
      pending.push({ name: migration.name, hash, baseline: Boolean(migration.baseline) })
    } else if (row.hash !== hash) {
      throw new Error(
        `migration ${migration.name} hash mismatch: ledger ${row.hash} != registry ${hash} `
        + '- an applied migration was edited; refusing. Restore the original definition '
        + 'and add a new migration instead',
      )
    } else {
      applied.push({ name: migration.name, hash, appliedAt: row.appliedAt || null, baseline: Boolean(row.baseline) })
    }
  }
  return { applied, pending }
}

/**
 * Apply pending migrations in registry order, recording each in the
 * ledger after its up() succeeds. Idempotent: applied entries are
 * skipped, so a second run writes nothing. With dryRun (the default
 * at the CLI), returns the plan and writes nothing at all - not even
 * the ledger collection or its index.
 *
 * A failure mid-run stops the run: earlier entries stay recorded
 * (their up() already committed), the failed entry is not recorded,
 * and a re-run after the fix resumes from it. up() must therefore
 * be idempotent.
 */
export const applyMigrations = async (db, { migrations = MIGRATIONS, dryRun = true, now = () => new Date() } = {}) => {
  const plan = await planMigrations(db, migrations)
  if (dryRun) {
    return { ...plan, ranNow: [], dryRun: true }
  }
  const ledger = db.collection(LEDGER_COLLECTION)
  await ledger.createIndex({ name: 1 }, { unique: true })
  const byName = new Map(migrations.map((m) => [m.name, m]))
  const ranNow = []
  for (const entry of plan.pending) {
    const migration = byName.get(entry.name)
    if (typeof migration.up === 'function') {
      await migration.up(db)
    }
    const appliedAt = now()
    await ledger.insertOne({
      name: migration.name,
      hash: entry.hash,
      appliedAt,
      baseline: Boolean(migration.baseline),
    })
    ranNow.push({ name: migration.name, hash: entry.hash, appliedAt, baseline: Boolean(migration.baseline) })
  }
  return { applied: plan.applied, pending: [], ranNow, dryRun: false }
}
