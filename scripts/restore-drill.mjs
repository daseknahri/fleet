#!/usr/bin/env node
/**
 * GA throwaway restore drill (R30 gap-hunt #5) - exercises the REAL
 * scripts/restore.mjs execute path (snapshot -> mongorestore --drop
 * -> CDN mirror -> count/hash verification) into a THROWAWAY Mongo
 * + temp CDN dir, so the first real execution of the disaster path
 * is a drill, not the disaster. The provision checklist runs this
 * once per client before go-live.
 *
 * Safety shape:
 *   - Drill target comes ONLY from BC_RESTORE_DRILL_DB_URI +
 *     BC_RESTORE_DRILL_CDN_DIR (explicit, separate names). The live
 *     backup env (BC_BACKUP_DB_URI/BC_DB_URI, BC_BACKUP_CDN_DIR),
 *     when present in the same shell, is used ONLY as a comparison:
 *     same host+db or same CDN dir = refusal before anything runs.
 *   - The drill database NAME must equal the backup's db name (the
 *     restore manifest gate enforces it): throwaway means a
 *     different Mongo instance/host, not a renamed database.
 *   - A backup with copied non-CDN filesets refuses: restore.mjs
 *     mirrors those into their recorded source dirs, which a drill
 *     cannot redirect - drilling them would overwrite live dirs.
 *   - Default run is plan + restore --preflight (read-only, writes
 *     nothing) and prints the exact execute command. --execute
 *     additionally requires --confirm '<backup>@<db>@<host>+<cdn>'
 *     naming the drill target, exactly as restore.mjs requires.
 *   - URIs pass to restore.mjs via the environment, never argv, and
 *     are redacted in every log line here.
 *
 * Env: BC_RESTORE_DRILL_DB_URI, BC_RESTORE_DRILL_CDN_DIR,
 *      BC_RESTORE_DRILL_SNAPSHOT_DIR (default: <tmp>/ga-restore-drill),
 *      BC_BACKUP_DB_URI|BC_DB_URI + BC_BACKUP_CDN_DIR (live, compare
 *      only), plus restore.mjs mongo-tools vars.
 *
 * Flags: <backupDir> [--execute --confirm '<token>'] [--allow-unverified]
 * After a successful drill: inspect the pre-restore snapshot dir
 * restore.mjs printed, confirm counts/hashes verified, then delete
 * the throwaway database, temp CDN dir, and snapshot dir by hand.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  dbNameFromUri,
  evaluateRestoreConfirm,
  evaluateRestoreDrillTarget,
  redactUri,
  restoreConfirmToken,
  targetHostFromUri,
} from './backup-lib.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const restoreScript = path.join(scriptDir, 'restore.mjs')

const args = process.argv.slice(2)
const VALUE_FLAGS = ['--confirm']
const BOOL_FLAGS = ['--execute', '--allow-unverified', '--help', '-h']
const flag = (name) => args.includes(name)
const opt = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const positional = []
for (let i = 0; i < args.length; i += 1) {
  if (VALUE_FLAGS.includes(args[i])) { i += 1; continue }
  if (BOOL_FLAGS.includes(args[i])) continue
  positional.push(args[i])
}

if (flag('--help') || flag('-h')) {
  console.log('Usage: node scripts/restore-drill.mjs <backupDir> [--execute --confirm \'<backup>@<targetDb>@<targetHost>+<cdnDir>\'] [--allow-unverified]')
  console.log('Env: BC_RESTORE_DRILL_DB_URI + BC_RESTORE_DRILL_CDN_DIR (throwaway target, required); BC_RESTORE_DRILL_SNAPSHOT_DIR (optional).')
  console.log('Default: plan + restore --preflight only (writes nothing). --execute runs the real restore into the throwaway target.')
  process.exit(0)
}

const env = process.env
const drillUri = (env.BC_RESTORE_DRILL_DB_URI || '').trim()
const liveUri = (env.BC_BACKUP_DB_URI || env.BC_DB_URI || '').trim()
const redact = (text) => {
  let out = String(text ?? '')
  if (drillUri) out = out.split(drillUri).join(redactUri(drillUri))
  if (liveUri) out = out.split(liveUri).join(redactUri(liveUri))
  return out.replace(/mongodb(\+srv)?:\/\/([^:@/\s]+):([^@/\s]+)@/g, 'mongodb$1://$2:***@')
}
const log = (msg) => console.log(`[restore-drill] ${redact(msg)}`)
const fail = (msg) => { throw new Error(redact(msg)) }

const backupDir = positional[0] ? path.resolve(positional[0]) : ''
const backupName = backupDir ? path.basename(backupDir) : ''
const drillCdnDir = env.BC_RESTORE_DRILL_CDN_DIR ? path.resolve(env.BC_RESTORE_DRILL_CDN_DIR) : ''
const liveCdnDir = env.BC_BACKUP_CDN_DIR ? path.resolve(env.BC_BACKUP_CDN_DIR) : ''
const snapshotDir = env.BC_RESTORE_DRILL_SNAPSHOT_DIR
  ? path.resolve(env.BC_RESTORE_DRILL_SNAPSHOT_DIR)
  : path.join(os.tmpdir(), 'ga-restore-drill')

const runRestore = (restoreArgs) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [restoreScript, ...restoreArgs], {
    env: {
      ...env,
      BC_BACKUP_DB_URI: drillUri,
      BC_DB_URI: drillUri,
      BC_BACKUP_DB_NAME: '',
      BC_BACKUP_CDN_DIR: drillCdnDir,
      BC_BACKUP_DIR: snapshotDir,
    },
    stdio: 'inherit',
    windowsHide: true,
  })
  child.on('error', reject)
  child.on('close', (code) => resolve(code ?? 1))
})

try {
  if (!backupDir) fail('a backup directory is required: node scripts/restore-drill.mjs <backupDir>')
  if (positional.length > 1) fail(`unknown argument(s): ${positional.slice(1).join(' ')}`)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'))
  } catch {
    fail(`no readable manifest.json in ${backupDir} - refusing to drill an unidentified directory`)
  }
  const extraFilesets = (manifest.files || [])
    .filter((f) => f && f.state === 'copied' && f.label !== 'cdn')
    .map((f) => String(f.label))
  if (extraFilesets.length) {
    fail(`backup has copied non-CDN fileset(s) ${extraFilesets.join(', ')}: restore mirrors those into their recorded source dirs, which a drill cannot redirect - refusing to drill over live dirs (drill a db+cdn backup, or extend restore.mjs with a fileset redirect first)`)
  }

  const failures = evaluateRestoreDrillTarget({
    backupDir,
    drillUri,
    drillCdnDir,
    drillSnapshotDir: snapshotDir,
    liveUri,
    liveCdnDir,
  })
  if (failures.length) {
    fail(`throwaway-target gate FAILED, nothing run: ${failures.join('; ')}`)
  }
  if (!liveUri && !liveCdnDir) {
    log('WARNING live backup env (BC_BACKUP_DB_URI/BC_DB_URI, BC_BACKUP_CDN_DIR) not set in this shell - cannot compare drill target against live; verify by eye that the drill target below is throwaway')
  }

  const targetDbName = dbNameFromUri(drillUri) || manifest?.db?.name || ''
  const targetHost = targetHostFromUri(drillUri)
  const confirmToken = restoreConfirmToken({ backupName, targetDbName, targetHost, targetCdnDir: drillCdnDir })
  log(`backup ${backupDir} (db=${manifest?.db?.name || '?'}, status=${manifest?.status || '?'})`)
  log(`throwaway target db=${targetDbName} host=${targetHost} uri=${redactUri(drillUri)} cdn=${drillCdnDir} snapshotRoot=${snapshotDir}`)
  log('drill database name must equal the backup db name (manifest gate); throwaway = different Mongo instance/host, same db name')

  const allowUnverified = flag('--allow-unverified') ? ['--allow-unverified'] : []
  if (!flag('--execute')) {
    const code = await runRestore([backupDir, '--preflight', ...allowUnverified])
    if (code !== 0) process.exit(code)
    log(`plan ok: preflight passed, nothing written. To execute the real restore into the throwaway target: node scripts/restore-drill.mjs ${backupDir} --execute --confirm '${confirmToken}'${allowUnverified.length ? ' --allow-unverified' : ''}`)
    log('after the drill: inspect the pre-restore snapshot dir restore.mjs prints, verify counts/hashes, then delete the throwaway database, temp CDN dir, and snapshot dir by hand')
    process.exit(0)
  }

  const verdict = evaluateRestoreConfirm({
    backupName, targetDbName, targetHost, targetCdnDir: drillCdnDir,
    confirm: opt('--confirm'), dryRun: false,
  })
  if (!verdict.ok) fail(verdict.reason)
  log(verdict.reason)
  const code = await runRestore([backupDir, '--confirm', confirmToken, ...allowUnverified])
  if (code !== 0) process.exit(code)
  log('drill restore verified by restore.mjs (counts + file hashes). Inspect the pre-restore snapshot dir it printed, then delete the throwaway database, temp CDN dir, and snapshot dir by hand')
} catch (err) {
  console.error(`[restore-drill] FAILED: ${redact(err?.message || err)}`)
  process.exit(1)
}
