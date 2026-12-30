#!/usr/bin/env node
/**
 * GA backup + restore drill (Round 5, P0 — docs/backup-restore-runbook.md).
 *
 * One run:
 *   1. mongodump --archive --gzip of the app database
 *   2. CDN/files dirs copied with a sha256 manifest
 *   3. env NAMES only recorded (never values)
 *   4. restore drill into a throwaway Docker Mongo, collection counts
 *      compared exactly against the source counts captured pre-dump
 *   5. ONLY after a verified drill: stamp BC_BACKUP_LAST_AT (stamp file
 *      and/or env file). The stamp value is the backup's creation time,
 *      never the drill time — re-drilling an old backup cannot fake
 *      freshness.
 *   6. retention prune of old verified backups (min-keep always survives)
 *
 * Any failure exits non-zero and leaves the previous stamp untouched.
 * The DB URI (which carries the password) is passed to tools via the
 * environment / a 0600 config file, never on a command line, and is
 * redacted from every log line.
 *
 * Config (env): BC_BACKUP_DB_URI|BC_DB_URI, BC_BACKUP_DB_NAME,
 * BC_BACKUP_DIR, BC_BACKUP_CDN_DIR, BC_BACKUP_FILES_DIRS (comma list),
 * BC_BACKUP_STAMP_FILE, BC_BACKUP_ENV_FILE, BC_BACKUP_ENV_FILES,
 * BC_BACKUP_RETENTION_DAYS (14), BC_BACKUP_RETENTION_MIN_KEEP (3),
 * BC_BACKUP_MAX_AGE_HOURS (36, health threshold), BC_BACKUP_OPLOG,
 * BC_BACKUP_MONGO_TOOLS (auto|local|docker), BC_BACKUP_MONGO_IMAGE
 * (mongo:7.0.12), BC_BACKUP_DOCKER_NETWORK,
 * BC_BACKUP_LOCK_MAX_AGE_HOURS (6, stale-lock takeover threshold),
 * BC_BACKUP_MIN_FREE_BYTES (1 GiB floor) and
 * BC_BACKUP_FREE_SPACE_FACTOR (2, estimate multiplier) for the
 * free-space precheck (R28 gap-hunt #4/#5).
 *
 * Flags: --dry-run, --allow-empty, --no-drill (never stamps),
 * --drill-only <backupDir>, --prune-only, --preflight (config +
 * lock + free-space checks only: no dump, no drill, no stamp),
 * --out-dir, --cdn-dir, --stamp-file, --env-file,
 * --allow-missing-files (explicit ack: stamp without the CDN/files
 * half - R27 gap-hunt #5; without it a missing/unset
 * BC_BACKUP_CDN_DIR fails and never stamps).
 */
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  backupDirName,
  backupFilesGateFailures,
  compareCounts,
  DEFAULT_FREE_SPACE_FACTOR,
  DEFAULT_LOCK_MAX_AGE_HOURS,
  DEFAULT_MIN_FREE_BYTES,
  evaluateBackupLock,
  evaluateFreeSpace,
  dbNameFromUri,
  envNamesFromDotenvText,
  envNamesOnly,
  isBackupDirName,
  parseMaxAgeHours,
  parsePositiveInt,
  redactUri,
  selectRetentionPrune,
} from './backup-lib.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

if (flag('--help') || flag('-h')) {
  console.log('Usage: node scripts/backup.mjs [--dry-run] [--allow-empty] [--no-drill] [--drill-only <dir>] [--prune-only] [--preflight] [--allow-missing-files]')
  console.log('See docs/backup-restore-runbook.md (FR/EN) for config and scheduling.')
  process.exit(0)
}

const env = process.env
const sourceUri = (env.BC_BACKUP_DB_URI || env.BC_DB_URI || '').trim()
const dbName = (env.BC_BACKUP_DB_NAME || '').trim() || dbNameFromUri(sourceUri) || 'bookcars'
const backupRoot = path.resolve(opt('--out-dir') || env.BC_BACKUP_DIR || path.join(repoRoot, 'backups'))
const cdnDirRaw = opt('--cdn-dir') || env.BC_BACKUP_CDN_DIR || ''
const cdnExplicit = Boolean(cdnDirRaw)
const cdnDir = cdnDirRaw ? path.resolve(cdnDirRaw) : '/var/www/cdn/bookcars'
const extraDirs = (env.BC_BACKUP_FILES_DIRS || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => path.resolve(s))
const stampFile = path.resolve(opt('--stamp-file') || env.BC_BACKUP_STAMP_FILE || path.join(backupRoot, 'BC_BACKUP_LAST_AT.txt'))
const envFile = opt('--env-file') || env.BC_BACKUP_ENV_FILE || ''
const retentionDays = parsePositiveInt(env.BC_BACKUP_RETENTION_DAYS, 14, 1, 3650)
const retentionMinKeep = parsePositiveInt(env.BC_BACKUP_RETENTION_MIN_KEEP, 3, 0, 1000)
const maxAgeHours = parseMaxAgeHours(env.BC_BACKUP_MAX_AGE_HOURS)
const useOplog = String(env.BC_BACKUP_OPLOG || '').trim().toLowerCase() === 'true'
const mongoImage = (env.BC_BACKUP_MONGO_IMAGE || 'mongo:7.0.12').trim()
const dockerNetwork = (env.BC_BACKUP_DOCKER_NETWORK || '').trim()
const toolsMode = (env.BC_BACKUP_MONGO_TOOLS || 'auto').trim().toLowerCase()
const dryRun = flag('--dry-run')
const allowMissingFiles = flag('--allow-missing-files')
const lockMaxAgeHours = parsePositiveInt(env.BC_BACKUP_LOCK_MAX_AGE_HOURS, DEFAULT_LOCK_MAX_AGE_HOURS, 1, 168)
const minFreeBytes = parsePositiveInt(env.BC_BACKUP_MIN_FREE_BYTES, DEFAULT_MIN_FREE_BYTES, 1, Number.MAX_SAFE_INTEGER)
const freeSpaceFactor = (() => {
  const n = Number(env.BC_BACKUP_FREE_SPACE_FACTOR)
  return Number.isFinite(n) && n >= 1 && n <= 20 ? n : DEFAULT_FREE_SPACE_FACTOR
})()

const redact = (text) => {
  let out = String(text ?? '')
  if (sourceUri) out = out.split(sourceUri).join(redactUri(sourceUri))
  return out.replace(/mongodb(\+srv)?:\/\/([^:@/\s]+):([^@/\s]+)@/g, 'mongodb$1://$2:***@')
}
const log = (msg) => console.log(`[backup] ${redact(msg)}`)
const fail = (msg) => { throw new Error(redact(msg)) }

const run = (cmd, cmdArgs, { env: extraEnv = {}, timeoutMs = 600000 } = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, cmdArgs, { env: { ...env, ...extraEnv }, windowsHide: true })
  let stdout = ''
  let stderr = ''
  const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${cmd} timed out after ${timeoutMs}ms`)) }, timeoutMs)
  child.stdout.on('data', (d) => { stdout += d })
  child.stderr.on('data', (d) => { stderr += d })
  child.on('error', (err) => { clearTimeout(timer); reject(err) })
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
})

const runOk = async (cmd, cmdArgs, opts) => {
  const r = await run(cmd, cmdArgs, opts)
  if (r.code !== 0) fail(`${cmd} ${cmdArgs[0] || ''} exited ${r.code}: ${(r.stderr || r.stdout).trim().split('\n').slice(-5).join(' | ')}`)
  return r
}

const sha256File = (file) => new Promise((resolve, reject) => {
  const hash = createHash('sha256')
  fs.createReadStream(file).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject)
})

const writeJsonAtomic = async (file, data) => {
  const tmp = `${file}.tmp-${process.pid}`
  await fsp.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await fsp.rename(tmp, file)
}

const writeTextAtomic = async (file, text) => {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  await fsp.writeFile(tmp, text, 'utf8')
  await fsp.rename(tmp, file)
}

// --- mongo tools (local binary or docker image; URI via env, never argv) ---

let resolvedTools = null
const resolveTools = async () => {
  if (resolvedTools) return resolvedTools
  if (toolsMode === 'local' || toolsMode === 'docker') {
    resolvedTools = toolsMode
    return resolvedTools
  }
  const probe = await run('mongodump', ['--version'], { timeoutMs: 15000 }).catch(() => ({ code: 1 }))
  resolvedTools = probe.code === 0 ? 'local' : 'docker'
  return resolvedTools
}

/** URI as seen from inside a tools container (host loopback rewrite). */
const dockerUri = () => {
  if (dockerNetwork) return sourceUri
  return sourceUri.replace(/@(127\.0\.0\.1|localhost)([:/])/, '@host.docker.internal$2')
    .replace(/\/\/127\.0\.0\.1([:/])/, '//host.docker.internal$1')
    .replace(/\/\/localhost([:/])/, '//host.docker.internal$1')
}

const dockerRunArgs = (extra = []) => [
  'run', '--rm',
  ...(dockerNetwork ? ['--network', dockerNetwork] : []),
  '-e', 'BC_BACKUP_SOURCE_URI',
  '-e', 'BC_BACKUP_DB_NAME',
  ...extra,
  mongoImage,
]

const countsScript = `
const conn = connect(process.env.BC_BACKUP_SOURCE_URI);
const dbx = conn.getSiblingDB(process.env.BC_BACKUP_DB_NAME);
const out = {};
for (const name of dbx.getCollectionNames().filter((n) => !n.startsWith('system.')).sort()) {
  out[name] = dbx.getCollection(name).countDocuments({});
}
print('COUNTS=' + JSON.stringify(out));
`

const parseCounts = (stdout) => {
  const line = String(stdout).split(/\r?\n/).find((l) => l.startsWith('COUNTS='))
  if (!line) fail(`collection counts not returned: ${String(stdout).trim().split('\n').slice(-3).join(' | ')}`)
  return JSON.parse(line.slice('COUNTS='.length))
}

const sourceCounts = async () => {
  const mode = await resolveTools()
  const toolEnv = { BC_BACKUP_SOURCE_URI: mode === 'docker' ? dockerUri() : sourceUri, BC_BACKUP_DB_NAME: dbName }
  const r = mode === 'docker'
    ? await runOk('docker', [...dockerRunArgs(), 'mongosh', '--quiet', '--nodb', '--eval', countsScript], { env: toolEnv })
    : await runOk('mongosh', ['--quiet', '--nodb', '--eval', countsScript], { env: toolEnv })
  return parseCounts(r.stdout)
}

const dumpArchive = async (backupDir) => {
  const archive = path.join(backupDir, 'db.archive.gz')
  const mode = await resolveTools()
  if (mode === 'docker') {
    const oplog = useOplog ? ' --oplog' : ''
    await runOk('docker', [
      ...dockerRunArgs(['-v', `${backupDir}:/backup`]),
      'sh', '-c',
      `mongodump --uri="$BC_BACKUP_SOURCE_URI" --db="$BC_BACKUP_DB_NAME" --archive=/backup/db.archive.gz --gzip${oplog}`,
    ], { env: { BC_BACKUP_SOURCE_URI: dockerUri(), BC_BACKUP_DB_NAME: dbName } })
  } else {
    // Local tools: URI goes in a 0600 config file, never on the argv.
    const cfg = path.join(backupDir, '.mongodump-config.yml')
    await fsp.writeFile(cfg, `uri: ${JSON.stringify(sourceUri)}\ndb: ${JSON.stringify(dbName)}\narchive: ${JSON.stringify(archive)}\ngzip: true\n${useOplog ? 'oplog: true\n' : ''}`, { mode: 0o600 })
    try {
      await runOk('mongodump', ['--config', cfg])
    } finally {
      await fsp.rm(cfg, { force: true })
    }
  }
  const stat = await fsp.stat(archive).catch(() => null)
  if (!stat || stat.size === 0) fail('mongodump produced no archive (or an empty one)')
  return archive
}

// --- restore drill into a throwaway Docker Mongo ---

const drillRestore = async (archive, expectedCounts, { oplog = useOplog } = {}) => {
  const started = Date.now()
  const name = `ga-backup-drill-${Date.now()}-${randomBytes(3).toString('hex')}`
  await runOk('docker', ['run', '-d', '--name', name, mongoImage], { timeoutMs: 120000 })
  try {
    let ready = false
    for (let i = 0; i < 60 && !ready; i += 1) {
      const ping = await run('docker', ['exec', name, 'mongosh', '--quiet', '--eval', 'db.adminCommand({ping:1}).ok'], { timeoutMs: 15000 }).catch(() => ({ code: 1, stdout: '' }))
      ready = ping.code === 0 && String(ping.stdout).trim().endsWith('1')
      if (!ready) await new Promise((r) => setTimeout(r, 1000))
    }
    if (!ready) fail('throwaway drill Mongo did not become ready in 60s')
    await runOk('docker', ['cp', archive, `${name}:/tmp/db.archive.gz`], { timeoutMs: 300000 })
    const restoreArgs = ['exec', name, 'mongorestore', '--archive=/tmp/db.archive.gz', '--gzip', `--nsInclude=${dbName}.*`]
    if (oplog) restoreArgs.push('--oplogReplay')
    await runOk('docker', restoreArgs, { timeoutMs: 600000 })
    const countsEval = `
const dbx = connect('mongodb://127.0.0.1:27017').getSiblingDB(${JSON.stringify(dbName)});
const out = {};
for (const n of dbx.getCollectionNames().filter((x) => !x.startsWith('system.')).sort()) {
  out[n] = dbx.getCollection(n).countDocuments({});
}
print('COUNTS=' + JSON.stringify(out));
`
    const r = await runOk('docker', ['exec', name, 'mongosh', '--quiet', '--nodb', '--eval', countsEval])
    const restoredCounts = parseCounts(r.stdout)
    const { match, mismatches } = compareCounts(expectedCounts, restoredCounts)
    return { match, mismatches, restoredCounts, durationMs: Date.now() - started, target: 'throwaway-docker-mongo' }
  } finally {
    await run('docker', ['rm', '-f', '-v', name], { timeoutMs: 60000 }).catch(() => {})
  }
}

// --- files (CDN) manifest + copy ---

const walkFiles = async (root) => {
  const entries = []
  const walk = async (dir) => {
    for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name)
      const rel = path.relative(root, full).split(path.sep).join('/')
      if (item.isSymbolicLink()) {
        entries.push({ path: rel, type: 'symlink', target: await fsp.readlink(full) })
      } else if (item.isDirectory()) {
        await walk(full)
      } else if (item.isFile()) {
        const stat = await fsp.stat(full)
        entries.push({ path: rel, type: 'file', bytes: stat.size, mtime: stat.mtime.toISOString(), sha256: await sha256File(full) })
      }
    }
  }
  await walk(root)
  return entries.sort((a, b) => a.path.localeCompare(b.path))
}

const backupFilesDir = async (backupDir, label, sourceDir, explicit) => {
  const exists = fs.existsSync(sourceDir) && fs.statSync(sourceDir).isDirectory()
  if (!exists) {
    if (explicit) fail(`files dir configured but missing: ${sourceDir} (refusing to stamp a backup without it)`)
    log(`files dir ${label}: ${sourceDir} missing (not configured) — recorded as missing in manifest`)
    return { label, source: sourceDir, state: 'missing', fileCount: 0, totalBytes: 0, entries: [] }
  }
  const entries = await walkFiles(sourceDir)
  const destRoot = path.join(backupDir, 'files', label)
  let totalBytes = 0
  for (const entry of entries) {
    if (entry.type !== 'file') continue
    const dest = path.join(destRoot, ...entry.path.split('/'))
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    await fsp.copyFile(path.join(sourceDir, ...entry.path.split('/')), dest)
    const copiedHash = await sha256File(dest)
    if (copiedHash !== entry.sha256) fail(`files copy hash mismatch: ${label}/${entry.path}`)
    totalBytes += entry.bytes
  }
  return {
    label,
    source: sourceDir,
    state: 'copied',
    fileCount: entries.filter((e) => e.type === 'file').length,
    totalBytes,
    entries,
  }
}

/**
 * R27 (gap-hunt #5) - re-verify the files half of an existing
 * backup dir against its manifest: every fileset must be 'copied'
 * (unless --allow-missing-files ack) and every file entry must
 * still exist under files/<label>/ with the recorded size+sha256.
 * A file deleted/tampered after the backup fails here, so a
 * files-less backup can no longer be re-verified forever.
 */
const verifyBackupFiles = async (backupDir, manifest) => {
  const failures = backupFilesGateFailures(manifest.files, { allowMissingFiles })
  let checked = 0
  for (const fileset of manifest.files || []) {
    if (!fileset || fileset.state !== 'copied') continue
    const root = path.resolve(backupDir, 'files', String(fileset.label || ''))
    for (const entry of fileset.entries || []) {
      if (!entry || entry.type !== 'file') continue
      const dest = path.resolve(root, ...String(entry.path || '').split('/'))
      if (!dest.startsWith(root + path.sep)) {
        failures.push(`files ${fileset.label}/${entry.path}: path escapes the backup dir`)
        continue
      }
      const stat = await fsp.stat(dest).catch(() => null)
      if (!stat || !stat.isFile()) {
        failures.push(`files ${fileset.label}/${entry.path}: missing from backup dir`)
        continue
      }
      if (entry.bytes !== undefined && stat.size !== entry.bytes) {
        failures.push(`files ${fileset.label}/${entry.path}: size ${stat.size} != manifest ${entry.bytes}`)
        continue
      }
      if (entry.sha256 && await sha256File(dest) !== entry.sha256) {
        failures.push(`files ${fileset.label}/${entry.path}: sha256 mismatch (tampered or truncated)`)
        continue
      }
      checked += 1
    }
  }
  return { checked, failures }
}

const requireVerifiedFiles = async (backupDir, manifest, when) => {
  const { checked, failures } = await verifyBackupFiles(backupDir, manifest)
  if (failures.length) {
    fail(`backup files verification failed (${when}): ${failures.join('; ')} - stamp NOT updated (set BC_BACKUP_CDN_DIR explicitly, or pass --allow-missing-files only as a deliberate ack that this backup has no files half)`)
  }
  log(`files verified (${when}): ${checked} file(s) re-hashed against the manifest${allowMissingFiles ? ' (--allow-missing-files ack)' : ''}`)
  return checked
}

const collectEnvNames = async () => {
  const names = new Set(envNamesOnly(env))
  const files = (env.BC_BACKUP_ENV_FILES || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (files.length === 0) {
    const example = path.join(repoRoot, 'backend', '.env.example')
    if (fs.existsSync(example)) files.push(example)
  }
  for (const file of files) {
    try {
      for (const name of envNamesFromDotenvText(await fsp.readFile(file, 'utf8'))) names.add(name)
    } catch {
      log(`env-names file unreadable, skipped: ${file}`)
    }
  }
  return [...names].sort()
}

// --- stamp: ONLY after a verified drill ---

const writeStamp = async (backupCreatedAtIso) => {
  await writeTextAtomic(stampFile, `${backupCreatedAtIso}\n`)
  log(`stamp written: ${stampFile} = ${backupCreatedAtIso}`)
  if (envFile) {
    let text = ''
    try { text = await fsp.readFile(envFile, 'utf8') } catch { text = '' }
    const line = `BC_BACKUP_LAST_AT=${backupCreatedAtIso}`
    text = /^BC_BACKUP_LAST_AT=.*$/m.test(text)
      ? text.replace(/^BC_BACKUP_LAST_AT=.*$/m, line)
      : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`
    await writeTextAtomic(path.resolve(envFile), text)
    log(`stamp written: ${envFile} BC_BACKUP_LAST_AT=${backupCreatedAtIso} (restart/redeploy backend to pick it up, or point BC_BACKUP_STAMP_FILE at the stamp file)`)
  }
  console.log(`BC_BACKUP_LAST_AT=${backupCreatedAtIso}`)
}

// --- retention ---

const readBackupEntries = async () => {
  if (!fs.existsSync(backupRoot)) return []
  const entries = []
  for (const name of await fsp.readdir(backupRoot)) {
    if (!isBackupDirName(name)) continue
    let manifest = null
    try { manifest = JSON.parse(await fsp.readFile(path.join(backupRoot, name, 'manifest.json'), 'utf8')) } catch { manifest = null }
    entries.push({
      name,
      createdAt: manifest?.createdAt || null,
      verified: Boolean(manifest && manifest.status === 'verified' && manifest.drill?.match),
    })
  }
  return entries
}

const pruneRetention = async () => {
  const entries = await readBackupEntries()
  const prune = selectRetentionPrune(entries, new Date(), retentionDays, retentionMinKeep)
  const unverified = entries.filter((e) => !e.verified).map((e) => e.name)
  if (unverified.length) log(`retention: ${unverified.length} unverified/partial backup dir(s) kept for manual review: ${unverified.join(', ')}`)
  for (const name of prune) {
    const target = path.join(backupRoot, name)
    if (!target.startsWith(backupRoot + path.sep) || !isBackupDirName(name)) fail(`retention refused unsafe target: ${target}`)
    if (dryRun) {
      log(`retention (dry-run): would delete ${name}`)
    } else {
      await fsp.rm(target, { recursive: true, force: true })
      log(`retention: deleted ${name} (>${retentionDays}d, beyond newest ${retentionMinKeep} verified)`)
    }
  }
  if (!prune.length) log(`retention: nothing to prune (keep ${retentionDays}d, min ${retentionMinKeep} verified)`)
  return prune
}

// --- main flows ---

const pidAlive = (pid) => {
  if (!pid || pid === process.pid) return pid === process.pid
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // ESRCH: no such process. EPERM: exists, owned by someone else.
    return err?.code === 'EPERM'
  }
}

/**
 * R28 (gap-hunt #4): a backup killed by reboot/OOM/docker-kill used
 * to leave .backup.lock behind and brick every future nightly run
 * until a human deleted it. Now a stale lock (age beyond
 * BC_BACKUP_LOCK_MAX_AGE_HOURS, or same-host dead pid - decision in
 * backup-lib evaluateBackupLock) is taken over LOUDLY: the old lock
 * is renamed aside (atomic: only one taker wins the rename) and a
 * fresh lock is created. A fresh/live lock still refuses hard.
 * Release only removes the lock if it still carries our token, so
 * a takeover by a later run is never undone by our exit.
 */
const acquireLock = async () => {
  await fsp.mkdir(backupRoot, { recursive: true })
  const lock = path.join(backupRoot, '.backup.lock')
  const token = `${process.pid} ${new Date().toISOString()} ${os.hostname()}\n`
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const handle = await fsp.open(lock, 'wx')
      await handle.writeFile(token)
      await handle.close()
      return async () => {
        const current = await fsp.readFile(lock, 'utf8').catch(() => null)
        if (current === token) await fsp.rm(lock, { force: true })
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
    const [content, stat] = await Promise.all([
      fsp.readFile(lock, 'utf8').catch(() => ''),
      fsp.stat(lock).catch(() => null),
    ])
    if (!stat) continue // holder released between create and read: retry
    const parsedPid = Number.parseInt(String(content).trim().split(/\s+/)[0], 10)
    const verdict = evaluateBackupLock({
      content,
      mtimeMs: stat.mtimeMs,
      now: new Date(),
      hostname: os.hostname(),
      pidAlive: Number.isInteger(parsedPid) ? pidAlive(parsedPid) : null,
      maxAgeMs: lockMaxAgeHours * 3600000,
    })
    if (verdict.state !== 'stale') {
      fail(`another backup holds ${lock} (${verdict.reason}) - refusing to run concurrently; if that backup is truly dead, wait for the ${lockMaxAgeHours}h stale threshold or delete the lock file by hand`)
    }
    const aside = `${lock}.stale-${Date.now()}-${process.pid}`
    try {
      await fsp.rename(lock, aside)
    } catch {
      continue // another taker won the rename: re-evaluate their lock
    }
    log(`WARNING stale backup lock takeover: ${verdict.reason}; old lock moved to ${aside}, proceeding`)
  }
  fail(`could not acquire ${lock} after repeated attempts - another backup is racing this one`)
}

/** Light size walk (stat only, no hashing) for the space estimate. */
const dirSizeBytes = async (root) => {
  let total = 0
  const walk = async (dir) => {
    let items
    try {
      items = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      const full = path.join(dir, item.name)
      if (item.isDirectory()) await walk(full)
      else if (item.isFile()) total += (await fsp.stat(full).catch(() => ({ size: 0 }))).size
    }
  }
  await walk(root)
  return total
}

/**
 * R28 (gap-hunt #5): free-space precheck before any dump/copy.
 * Estimate = newest previous archive bytes + current files-dirs
 * bytes; required = max(BC_BACKUP_MIN_FREE_BYTES floor, estimate x
 * BC_BACKUP_FREE_SPACE_FACTOR). Unknown free space (statfs failed)
 * refuses too - fail loud, no partial backup dir, no stamp.
 */
const freeSpacePrecheck = async () => {
  await fsp.mkdir(backupRoot, { recursive: true })
  let previousArchiveBytes = 0
  for (const entry of await readBackupEntries()) {
    try {
      const manifest = JSON.parse(await fsp.readFile(path.join(backupRoot, entry.name, 'manifest.json'), 'utf8'))
      previousArchiveBytes = Math.max(previousArchiveBytes, Number(manifest?.db?.archiveBytes) || 0)
    } catch { /* unreadable manifest: estimate from files + floor */ }
  }
  let filesBytes = 0
  if (!allowMissingFiles) filesBytes += await dirSizeBytes(cdnDir)
  for (const dir of extraDirs) filesBytes += await dirSizeBytes(dir)
  const estimateBytes = previousArchiveBytes + filesBytes
  const stats = await fsp.statfs(backupRoot).catch(() => null)
  const verdict = evaluateFreeSpace({
    freeBytes: stats ? stats.bavail * stats.bsize : null,
    estimateBytes,
    minFreeBytes,
    safetyFactor: freeSpaceFactor,
  })
  if (!verdict.ok) {
    fail(`free-space precheck failed for ${backupRoot}: ${verdict.reason} - refusing to start a backup that could fill the disk (free space, prune verified backups, or lower BC_BACKUP_MIN_FREE_BYTES/BC_BACKUP_FREE_SPACE_FACTOR deliberately); stamp NOT updated`)
  }
  log(`free-space precheck ok: ${verdict.reason}`)
  return verdict
}

const runBackup = async () => {
  if (!sourceUri) fail('BC_BACKUP_DB_URI (or BC_DB_URI) is required')
  // R27 (gap-hunt #5): an unset BC_BACKUP_CDN_DIR used to fall back
  // to the default path and, when that was missing, stamp green
  // with zero identity/contract files backed up. Explicit config
  // (env or --cdn-dir) is now required; the only way past is the
  // deliberate --allow-missing-files ack, recorded in the manifest.
  if (!cdnExplicit && !allowMissingFiles) {
    fail('BC_BACKUP_CDN_DIR is not set (and no --cdn-dir): refusing to stamp a backup whose files half is unconfigured - set BC_BACKUP_CDN_DIR explicitly (prod: /var/www/cdn/bookcars), or pass --allow-missing-files as a deliberate ack')
  }
  const createdAt = new Date()
  const backupDir = path.join(backupRoot, backupDirName(createdAt))
  log(`source ${redactUri(sourceUri)} db=${dbName} tools=${await resolveTools()} oplog=${useOplog}`)
  log(`target ${backupDir} retention=${retentionDays}d minKeep=${retentionMinKeep} healthMaxAge=${maxAgeHours}h`)
  if (dryRun) {
    log('dry-run: no dump, no drill, no stamp')
    await freeSpacePrecheck()
    await pruneRetention()
    return
  }
  const release = await acquireLock()
  try {
    await freeSpacePrecheck()
    await fsp.mkdir(backupDir, { recursive: true })
    const counts = await sourceCounts()
    const totalDocs = Object.values(counts).reduce((a, b) => a + b, 0)
    log(`source collections=${Object.keys(counts).length} docs=${totalDocs} ${JSON.stringify(counts)}`)
    if ((Object.keys(counts).length === 0 || totalDocs === 0) && !flag('--allow-empty')) {
      fail('source database is empty — refusing to stamp a verified backup of nothing (use --allow-empty only for a deliberate empty provision)')
    }
    const archive = await dumpArchive(backupDir)
    const archiveStat = await fsp.stat(archive)
    const files = [await backupFilesDir(backupDir, 'cdn', cdnDir, cdnExplicit)]
    for (let i = 0; i < extraDirs.length; i += 1) {
      files.push(await backupFilesDir(backupDir, `extra${i + 1}`, extraDirs[i], true))
    }
    const manifest = {
      schemaVersion: 1,
      status: 'unverified',
      createdAt: createdAt.toISOString(),
      db: {
        name: dbName,
        source: redactUri(sourceUri),
        archive: 'db.archive.gz',
        archiveBytes: archiveStat.size,
        archiveSha256: await sha256File(archive),
        oplog: useOplog,
        collections: counts,
        totalDocs,
      },
      files,
      allowMissingFiles,
      envNames: await collectEnvNames(),
      retention: { days: retentionDays, minKeep: retentionMinKeep },
      healthMaxAgeHours: maxAgeHours,
      drill: null,
    }
    await writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest)
    log(`archive ${archiveStat.size} bytes sha256=${manifest.db.archiveSha256.slice(0, 12)}… files=${files.map((f) => `${f.label}:${f.state}/${f.fileCount}`).join(' ')} envNames=${manifest.envNames.length} (names only)`)

    await requireVerifiedFiles(backupDir, manifest, 'pre-drill')
    if (flag('--no-drill')) {
      log('WARNING --no-drill: backup is UNVERIFIED and BC_BACKUP_LAST_AT was NOT stamped')
      return
    }
    const drill = await drillRestore(archive, counts)
    if (drill.match) {
      await requireVerifiedFiles(backupDir, manifest, 'pre-stamp')
    }
    manifest.drill = { ...drill, verifiedAt: drill.match ? new Date().toISOString() : null }
    manifest.status = drill.match ? 'verified' : 'failed'
    await writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest)
    if (!drill.match) {
      fail(`restore drill count mismatch ${JSON.stringify(drill.mismatches)} — stamp NOT updated (writes during dump? rerun in a quiet window or set BC_BACKUP_OPLOG=true on a replica set)`)
    }
    log(`drill verified in ${drill.durationMs}ms: restored counts match source ${JSON.stringify(drill.restoredCounts)}`)
    // Stamp only now, with the backup creation time.
    await writeStamp(manifest.createdAt)
    await pruneRetention()
    log(`done: ${backupDir}`)
  } finally {
    await release()
  }
}

const runDrillOnly = async (dir) => {
  const backupDir = path.resolve(dir)
  const manifest = JSON.parse(await fsp.readFile(path.join(backupDir, 'manifest.json'), 'utf8'))
  const archive = path.join(backupDir, manifest.db?.archive || 'db.archive.gz')
  const hash = await sha256File(archive)
  if (manifest.db?.archiveSha256 && hash !== manifest.db.archiveSha256) {
    fail('archive sha256 does not match manifest — refusing to drill/stamp a tampered or truncated archive')
  }
  const requireFilesOrMarkFailed = async (when) => {
    try {
      await requireVerifiedFiles(backupDir, manifest, when)
    } catch (err) {
      manifest.status = 'failed'
      await writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest).catch(() => {})
      throw err
    }
  }
  await requireFilesOrMarkFailed('drill-only')
  if (dryRun) { log(`dry-run drill-only: would restore ${archive} and compare ${JSON.stringify(manifest.db.collections)}`); return }
  const release = await acquireLock()
  try {
    const drill = await drillRestore(archive, manifest.db.collections, { oplog: Boolean(manifest.db.oplog) })
    if (!drill.match) {
      manifest.drill = { ...drill, verifiedAt: null }
      manifest.status = 'failed'
      await writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest)
      fail(`drill-only count mismatch ${JSON.stringify(drill.mismatches)} - stamp NOT updated`)
    }
    await requireFilesOrMarkFailed('drill-only pre-stamp')
    manifest.drill = { ...drill, verifiedAt: new Date().toISOString() }
    manifest.status = 'verified'
    await writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest)
    log(`drill-only verified in ${drill.durationMs}ms`)
    await writeStamp(manifest.createdAt)
  } finally {
    await release()
  }
}

/**
 * R28: --preflight proves the scheduled job CAN run (config present,
 * lock acquirable incl. stale takeover, disk has room) without
 * dumping, drilling or stamping. Exit non-zero = tonight's backup
 * would fail; wire it into monitoring next to the nightly job.
 */
const runPreflight = async () => {
  if (!sourceUri) fail('BC_BACKUP_DB_URI (or BC_DB_URI) is required')
  if (!cdnExplicit && !allowMissingFiles) {
    fail('BC_BACKUP_CDN_DIR is not set (and no --cdn-dir): the nightly backup would refuse to stamp a files-less backup - set BC_BACKUP_CDN_DIR explicitly, or pass --allow-missing-files as a deliberate ack')
  }
  if (cdnExplicit && !(fs.existsSync(cdnDir) && fs.statSync(cdnDir).isDirectory())) {
    fail(`BC_BACKUP_CDN_DIR configured but missing: ${cdnDir} (the nightly backup would fail and never stamp)`)
  }
  const release = await acquireLock()
  try {
    await freeSpacePrecheck()
  } finally {
    await release()
  }
  log('preflight ok: config present, lock acquirable, free space sufficient (no dump, no stamp)')
}

try {
  if (opt('--drill-only')) await runDrillOnly(opt('--drill-only'))
  else if (flag('--prune-only')) await pruneRetention()
  else if (flag('--preflight')) await runPreflight()
  else await runBackup()
} catch (err) {
  console.error(`[backup] FAILED: ${redact(err?.message || err)}`)
  process.exit(1)
}
