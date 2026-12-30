#!/usr/bin/env node
/**
 * GA real restore (R29 gap-hunt #4) - the guarded disaster half of
 * scripts/backup.mjs. The manual runbook steps (stop backend,
 * mongorestore --drop, copy files/cdn back) had no confirmation
 * naming the target, no snapshot of the current data before --drop
 * destroyed it, and no proof this restore landed complete.
 *
 * One execute run:
 *   1. preflight (always, also standalone): manifest shape/status,
 *      archive size+sha256, every files-manifest entry re-hashed,
 *      target identity (redacted URI + db + CDN dir) printed.
 *      Any mismatch refuses BEFORE anything is written or dropped.
 *   2. explicit confirmation (R30 gap-hunt #5): --confirm must name
 *      BOTH the backup and the target -
 *      '<backup-dir-name>@<targetDb>@<targetHost>+<cdnDir>' -
 *      exactly as preflight prints it (URI redacted). The R29
 *      backup-only form refuses: a stale target env from another
 *      client's job must never silently receive this backup.
 *   3. pre-restore snapshot of the CURRENT database + CDN/files
 *      into <backupRoot>/pre-restore-<timestamp>/ (archive +
 *      manifest + files copy, hash-verified). If the snapshot
 *      cannot be taken, the restore does not start.
 *   4. mongorestore --drop of the backup archive, then the files
 *      half mirrored back (target contents replaced; the snapshot
 *      in step 3 is the way back).
 *   5. post-restore verification: collection counts compared
 *      exactly against the manifest, and every restored file
 *      re-hashed against the manifest. Any mismatch exits
 *      non-zero and names the pre-restore snapshot.
 *
 * --preflight / --dry-run run step 1 only and write nothing.
 * Stop the backend before executing (no writes during restore);
 * this script cannot stop it for you. The DB URI (which carries
 * the password) is passed to tools via the environment / a 0600
 * config file, never on a command line, and is redacted from
 * every log line - same discipline as backup.mjs.
 *
 * Config (env): BC_BACKUP_DB_URI|BC_DB_URI, BC_BACKUP_DB_NAME,
 * BC_BACKUP_DIR (snapshot root; default: the backup's parent),
 * BC_BACKUP_CDN_DIR, BC_BACKUP_MONGO_TOOLS (auto|local|docker),
 * BC_BACKUP_MONGO_IMAGE (mongo:7.0.12), BC_BACKUP_DOCKER_NETWORK,
 * BC_BACKUP_LOCK_MAX_AGE_HOURS (6).
 *
 * Flags: <backupDir> [--preflight|--dry-run]
 *        [--confirm '<backup>@<targetDb>@<targetHost>+<cdnDir>']
 *        [--cdn-dir <dir>]
 *        [--snapshot-dir <dir>] [--allow-missing-files]
 *        [--allow-unverified]
 * --allow-missing-files / --allow-unverified are deliberate
 * disaster acks (restore a backup whose files half is absent, or
 * whose drill never verified it); neither is ever a default.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  backupFilesGateFailures,
  compareCounts,
  DEFAULT_LOCK_MAX_AGE_HOURS,
  evaluateBackupLock,
  evaluateRestoreConfirm,
  restoreConfirmToken,
  targetHostFromUri,
  dbNameFromUri,
  parsePositiveInt,
  preRestoreDirName,
  redactUri,
  restoreManifestFailures,
} from './backup-lib.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')

const args = process.argv.slice(2)
const VALUE_FLAGS = ['--confirm', '--cdn-dir', '--snapshot-dir']
const BOOL_FLAGS = ['--preflight', '--dry-run', '--allow-missing-files', '--allow-unverified', '--help', '-h']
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
  console.log('Usage: node scripts/restore.mjs <backupDir> [--preflight|--dry-run]')
  console.log("       node scripts/restore.mjs <backupDir> --confirm '<backup>@<targetDb>@<targetHost>+<cdnDir>' [--cdn-dir <dir>]")
  console.log('Run --preflight first: it prints the exact --confirm token naming backup+target (URI redacted).')
  console.log('See docs/backup-restore-runbook.md (FR/EN). Stop the backend before executing.')
  process.exit(0)
}

const env = process.env
const dryRun = flag('--preflight') || flag('--dry-run')
const allowMissingFiles = flag('--allow-missing-files')
const allowUnverified = flag('--allow-unverified')
const targetUri = (env.BC_BACKUP_DB_URI || env.BC_DB_URI || '').trim()
const backupDir = positional[0] ? path.resolve(positional[0]) : ''
const backupName = backupDir ? path.basename(backupDir) : ''
const snapshotRoot = path.resolve(opt('--snapshot-dir') || env.BC_BACKUP_DIR || (backupDir ? path.dirname(backupDir) : path.join(repoRoot, 'backups')))
const cdnDirRaw = opt('--cdn-dir') || env.BC_BACKUP_CDN_DIR || ''
const cdnDir = cdnDirRaw ? path.resolve(cdnDirRaw) : ''
const mongoImage = (env.BC_BACKUP_MONGO_IMAGE || 'mongo:7.0.12').trim()
const dockerNetwork = (env.BC_BACKUP_DOCKER_NETWORK || '').trim()
const toolsMode = (env.BC_BACKUP_MONGO_TOOLS || 'auto').trim().toLowerCase()
const lockMaxAgeHours = parsePositiveInt(env.BC_BACKUP_LOCK_MAX_AGE_HOURS, DEFAULT_LOCK_MAX_AGE_HOURS, 1, 168)

const redact = (text) => {
  let out = String(text ?? '')
  if (targetUri) out = out.split(targetUri).join(redactUri(targetUri))
  return out.replace(/mongodb(\+srv)?:\/\/([^:@/\s]+):([^@/\s]+)@/g, 'mongodb$1://$2:***@')
}
const log = (msg) => console.log(`[restore] ${redact(msg)}`)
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

const dockerUri = () => {
  if (dockerNetwork) return targetUri
  return targetUri.replace(/@(127\.0\.0\.1|localhost)([:/])/, '@host.docker.internal$2')
    .replace(/\/\/127\.0\.0\.1([:/])/, '//host.docker.internal$1')
    .replace(/\/\/localhost([:/])/, '//host.docker.internal$1')
}

const dockerRunArgs = (extra = []) => [
  'run', '--rm',
  ...(dockerNetwork ? ['--network', dockerNetwork] : []),
  '-e', 'BC_RESTORE_TARGET_URI',
  '-e', 'BC_RESTORE_DB_NAME',
  ...extra,
  mongoImage,
]

const toolEnv = async (dbName) => {
  const mode = await resolveTools()
  return {
    mode,
    env: { BC_RESTORE_TARGET_URI: mode === 'docker' ? dockerUri() : targetUri, BC_RESTORE_DB_NAME: dbName },
  }
}

const countsScript = `
const conn = connect(process.env.BC_RESTORE_TARGET_URI);
const dbx = conn.getSiblingDB(process.env.BC_RESTORE_DB_NAME);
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

const targetCounts = async (dbName) => {
  const { mode, env: extraEnv } = await toolEnv(dbName)
  const r = mode === 'docker'
    ? await runOk('docker', [...dockerRunArgs(), 'mongosh', '--quiet', '--nodb', '--eval', countsScript], { env: extraEnv })
    : await runOk('mongosh', ['--quiet', '--nodb', '--eval', countsScript], { env: extraEnv })
  return parseCounts(r.stdout)
}

/** mongodump the CURRENT target into dir/db.archive.gz (snapshot). */
const dumpCurrent = async (dir, dbName) => {
  const archive = path.join(dir, 'db.archive.gz')
  const { mode, env: extraEnv } = await toolEnv(dbName)
  if (mode === 'docker') {
    await runOk('docker', [
      ...dockerRunArgs(['-v', `${dir}:/backup`]),
      'sh', '-c',
      'mongodump --uri="$BC_RESTORE_TARGET_URI" --db="$BC_RESTORE_DB_NAME" --archive=/backup/db.archive.gz --gzip',
    ], { env: extraEnv })
  } else {
    const cfg = path.join(dir, '.mongodump-config.yml')
    await fsp.writeFile(cfg, `uri: ${JSON.stringify(targetUri)}\ndb: ${JSON.stringify(dbName)}\narchive: ${JSON.stringify(archive)}\ngzip: true\n`, { mode: 0o600 })
    try {
      await runOk('mongodump', ['--config', cfg])
    } finally {
      await fsp.rm(cfg, { force: true })
    }
  }
  const stat = await fsp.stat(archive).catch(() => null)
  if (!stat || stat.size === 0) fail('pre-restore snapshot mongodump produced no archive (or an empty one) - restore NOT started')
  return archive
}

/** mongorestore --drop the backup archive into the target. */
const restoreArchive = async (archive, dbName, { oplog = false, configDir = os.tmpdir() } = {}) => {
  const { mode, env: extraEnv } = await toolEnv(dbName)
  if (mode === 'docker') {
    const oplogArg = oplog ? ' --oplogReplay' : ''
    await runOk('docker', [
      ...dockerRunArgs(['-v', `${path.dirname(archive)}:/backup:ro`]),
      'sh', '-c',
      `mongorestore --uri="$BC_RESTORE_TARGET_URI" --archive=/backup/${path.basename(archive)} --gzip --drop --nsInclude="$BC_RESTORE_DB_NAME.*"${oplogArg}`,
    ], { env: extraEnv })
  } else {
    // Config (carries the URI) lives in the snapshot dir, never in
    // the backup dir being restored from.
    const cfg = path.join(configDir, `.mongorestore-config-${process.pid}.yml`)
    await fsp.writeFile(cfg, `uri: ${JSON.stringify(targetUri)}\narchive: ${JSON.stringify(archive)}\ngzip: true\ndrop: true\nnsInclude: ${JSON.stringify(`${dbName}.*`)}\n${oplog ? 'oplogReplay: true\n' : ''}`, { mode: 0o600 })
    try {
      await runOk('mongorestore', ['--config', cfg])
    } finally {
      await fsp.rm(cfg, { force: true })
    }
  }
}

// --- files manifest walk / verify / mirror (backup.mjs discipline) ---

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

const safeJoin = (root, rel) => {
  const dest = path.resolve(root, ...String(rel || '').split('/'))
  return dest.startsWith(path.resolve(root) + path.sep) ? dest : null
}

/** Re-hash every manifest file entry under root; returns failures. */
const verifyFilesUnder = async (root, fileset) => {
  const failures = []
  let checked = 0
  for (const entry of fileset.entries || []) {
    if (!entry || entry.type !== 'file') continue
    const dest = safeJoin(root, entry.path)
    if (!dest) {
      failures.push(`files ${fileset.label}/${entry.path}: path escapes its root`)
      continue
    }
    const stat = await fsp.stat(dest).catch(() => null)
    if (!stat || !stat.isFile()) {
      failures.push(`files ${fileset.label}/${entry.path}: missing`)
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
  return { checked, failures }
}

const copiedFilesets = (manifest) => (manifest.files || []).filter((f) => f && f.state === 'copied')

/** Where a fileset lands: cdn -> configured CDN dir, extra -> its recorded source. */
const filesetTarget = (fileset) => {
  if (fileset.label === 'cdn') return cdnDir || null
  const source = typeof fileset.source === 'string' ? path.resolve(fileset.source) : ''
  return source || null
}

const assertSafeMirrorTarget = (target, label) => {
  const resolved = path.resolve(target)
  const root = path.parse(resolved).root
  if (resolved === root || resolved === path.resolve(os.homedir()) || resolved === repoRoot) {
    fail(`refusing to mirror-restore files ${label} into ${resolved} (filesystem root / home / repo root)`)
  }
  if (resolved === backupDir || backupDir.startsWith(resolved + path.sep) || resolved.startsWith(backupDir + path.sep)) {
    fail(`refusing to mirror-restore files ${label} into ${resolved} (overlaps the backup dir ${backupDir})`)
  }
  if (resolved === snapshotRoot || snapshotRoot.startsWith(resolved + path.sep)) {
    fail(`refusing to mirror-restore files ${label} into ${resolved} (contains the snapshot root ${snapshotRoot})`)
  }
}

/** Copy a live dir into the snapshot (hash-verified), backup-style. */
const snapshotFilesDir = async (snapshotDir, label, sourceDir) => {
  const exists = sourceDir && fs.existsSync(sourceDir) && fs.statSync(sourceDir).isDirectory()
  if (!exists) {
    log(`snapshot files ${label}: ${sourceDir || '(unconfigured)'} missing - recorded as missing in the snapshot manifest`)
    return { label, source: sourceDir || null, state: 'missing', fileCount: 0, totalBytes: 0, entries: [] }
  }
  const entries = await walkFiles(sourceDir)
  const destRoot = path.join(snapshotDir, 'files', label)
  let totalBytes = 0
  for (const entry of entries) {
    if (entry.type !== 'file') continue
    const dest = safeJoin(destRoot, entry.path)
    if (!dest) fail(`snapshot files ${label}/${entry.path}: path escapes the snapshot dir`)
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    await fsp.copyFile(path.join(sourceDir, ...entry.path.split('/')), dest)
    if (await sha256File(dest) !== entry.sha256) fail(`snapshot files copy hash mismatch: ${label}/${entry.path} - restore NOT started`)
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

/** Mirror one backup fileset into its target (contents replaced). */
const mirrorFileset = async (fileset, target) => {
  assertSafeMirrorTarget(target, fileset.label)
  const sourceRoot = path.join(backupDir, 'files', String(fileset.label))
  await fsp.mkdir(target, { recursive: true })
  for (const item of await fsp.readdir(target)) {
    await fsp.rm(path.join(target, item), { recursive: true, force: true })
  }
  for (const entry of fileset.entries || []) {
    const dest = safeJoin(target, entry.path)
    if (!dest) fail(`files ${fileset.label}/${entry.path}: path escapes the restore target`)
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    if (entry.type === 'symlink') {
      await fsp.symlink(String(entry.target || ''), dest).catch((err) => {
        log(`WARNING files ${fileset.label}/${entry.path}: symlink not recreated (${err?.message || err})`)
      })
    } else if (entry.type === 'file') {
      await fsp.copyFile(path.join(sourceRoot, ...String(entry.path).split('/')), dest)
    }
  }
}

// --- lock: the same .backup.lock, so restore never races a backup ---

const pidAlive = (pid) => {
  if (!pid || pid === process.pid) return pid === process.pid
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

const acquireLock = async () => {
  await fsp.mkdir(snapshotRoot, { recursive: true })
  const lock = path.join(snapshotRoot, '.backup.lock')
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
    if (!stat) continue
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
      fail(`a backup/restore holds ${lock} (${verdict.reason}) - refusing to restore concurrently`)
    }
    const aside = `${lock}.stale-${Date.now()}-${process.pid}`
    try {
      await fsp.rename(lock, aside)
    } catch {
      continue
    }
    log(`WARNING stale backup lock takeover: ${verdict.reason}; old lock moved to ${aside}, proceeding`)
  }
  fail(`could not acquire ${lock} after repeated attempts - another backup/restore is racing this one`)
}

// --- preflight: verify the backup + name the target, write nothing ---

const preflight = async () => {
  if (!backupDir) fail('a backup directory is required: node scripts/restore.mjs <backupDir> --preflight')
  const unknown = positional.slice(1)
  if (unknown.length) fail(`unknown argument(s): ${unknown.join(' ')}`)
  const manifestPath = path.join(backupDir, 'manifest.json')
  let manifest
  try {
    manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
  } catch {
    fail(`no readable manifest.json in ${backupDir} - refusing to restore an unidentified directory`)
  }
  const targetDbName = (env.BC_BACKUP_DB_NAME || '').trim() || dbNameFromUri(targetUri) || manifest?.db?.name || 'bookcars'
  const failures = restoreManifestFailures(manifest, { allowUnverified, allowMissingFiles, targetDbName })

  const archiveName = typeof manifest?.db?.archive === 'string' ? manifest.db.archive : 'db.archive.gz'
  const archive = path.join(backupDir, archiveName)
  const archiveStat = await fsp.stat(archive).catch(() => null)
  if (!archiveStat || !archiveStat.isFile() || archiveStat.size === 0) {
    failures.push(`archive ${archiveName} missing or empty in the backup dir`)
  } else {
    if (manifest.db.archiveBytes !== undefined && archiveStat.size !== manifest.db.archiveBytes) {
      failures.push(`archive size ${archiveStat.size} != manifest ${manifest.db.archiveBytes}`)
    }
    if (manifest.db.archiveSha256 && await sha256File(archive) !== manifest.db.archiveSha256) {
      failures.push('archive sha256 does not match manifest (tampered or truncated)')
    }
  }

  failures.push(...backupFilesGateFailures(manifest.files, { allowMissingFiles }))
  let filesChecked = 0
  let filesBytes = 0
  for (const fileset of copiedFilesets(manifest)) {
    const { checked, failures: fileFailures } = await verifyFilesUnder(
      path.join(backupDir, 'files', String(fileset.label)), fileset,
    )
    filesChecked += checked
    filesBytes += Number(fileset.totalBytes) || 0
    failures.push(...fileFailures)
    const target = filesetTarget(fileset)
    if (!target) {
      failures.push(fileset.label === 'cdn'
        ? 'BC_BACKUP_CDN_DIR is not set (and no --cdn-dir): the files half has nowhere to land'
        : `files ${fileset.label}: manifest records no source dir to restore into`)
    } else if (fileset.label === 'cdn' && !cdnDirRaw) {
      failures.push('BC_BACKUP_CDN_DIR is not set (and no --cdn-dir)')
    }
  }

  const counts = manifest?.db?.collections || {}
  log(`backup ${backupDir} createdAt=${manifest?.createdAt || '?'} status=${manifest?.status || '?'}${allowUnverified && manifest?.status !== 'verified' ? ' (--allow-unverified ack)' : ''}`)
  log(`archive ${archiveName} bytes=${archiveStat?.size ?? 0} collections=${Object.keys(counts).length} docs=${manifest?.db?.totalDocs ?? '?'} ${JSON.stringify(counts)}`)
  log(`files verified against manifest: ${filesChecked} file(s), ${filesBytes} bytes${allowMissingFiles ? ' (--allow-missing-files ack)' : ''}`)
  const targetHost = targetHostFromUri(targetUri)
  const confirmToken = restoreConfirmToken({ backupName, targetDbName, targetHost, targetCdnDir: cdnDir })
  log(`target db=${targetDbName} host=${targetHost || '(unknown)'} uri=${targetUri ? redactUri(targetUri) : '(BC_BACKUP_DB_URI/BC_DB_URI not set)'} cdn=${cdnDir || '(not set)'}`)
  log(`confirm token (names backup+target, copy verbatim to execute): --confirm '${confirmToken}'`)
  for (const fileset of copiedFilesets(manifest)) {
    log(`files ${fileset.label} -> ${filesetTarget(fileset) || '(no target)'}`)
  }
  log(`pre-restore snapshot would land in ${path.join(snapshotRoot, 'pre-restore-<timestamp>')}`)
  if (failures.length) {
    fail(`preflight FAILED, nothing written or dropped: ${[...new Set(failures)].join('; ')}`)
  }
  return { manifest, archive, targetDbName, targetHost, confirmToken, filesBytes }
}

const execute = async () => {
  if (!targetUri) fail('BC_BACKUP_DB_URI (or BC_DB_URI) is required to execute a restore')
  // Preflight first (read-only): it identifies the target the
  // confirmation must name. The confirm gate runs after it and
  // before the lock/snapshot/drop - a wrong-target confirm still
  // refuses before a single byte is written or dropped (R30 #5).
  const { manifest, archive, targetDbName, targetHost, filesBytes } = await preflight()
  const confirmVerdict = evaluateRestoreConfirm({
    backupName, targetDbName, targetHost, targetCdnDir: cdnDir,
    confirm: opt('--confirm'), dryRun: false,
  })
  if (!confirmVerdict.ok) fail(confirmVerdict.reason)
  log(confirmVerdict.reason)

  // Free-space sanity before the snapshot: snapshot + restored
  // files need roughly the archive + files bytes again.
  const stats = await fsp.statfs(snapshotRoot).catch(() => null)
  const requiredBytes = (Number(manifest.db.archiveBytes) || 0) + filesBytes
  if (!stats) fail(`free space on ${snapshotRoot} is unknown (statfs failed) - refusing to start a restore that could fill the disk`)
  const freeBytes = stats.bavail * stats.bsize
  if (freeBytes < requiredBytes) {
    fail(`free space on ${snapshotRoot}: ${freeBytes} bytes < required ~${requiredBytes} bytes (snapshot + restored files) - free space first, nothing dropped`)
  }
  log(`free-space check ok: ${freeBytes} bytes free >= ~${requiredBytes} required`)

  const release = await acquireLock()
  const snapshotDir = path.join(snapshotRoot, preRestoreDirName(new Date()))
  try {
    // Step 3: snapshot the CURRENT data before --drop destroys it.
    await fsp.mkdir(snapshotDir, { recursive: true })
    log(`pre-restore snapshot: ${snapshotDir}`)
    const currentCounts = await targetCounts(targetDbName)
    log(`current target collections=${Object.keys(currentCounts).length} docs=${Object.values(currentCounts).reduce((a, b) => a + b, 0)} ${JSON.stringify(currentCounts)}`)
    const snapshotArchive = await dumpCurrent(snapshotDir, targetDbName)
    const snapshotFiles = []
    for (const fileset of copiedFilesets(manifest)) {
      snapshotFiles.push(await snapshotFilesDir(snapshotDir, String(fileset.label), filesetTarget(fileset)))
    }
    if (snapshotFiles.length === 0 && cdnDir) {
      snapshotFiles.push(await snapshotFilesDir(snapshotDir, 'cdn', cdnDir))
    }
    const snapshotManifest = {
      schemaVersion: 1,
      status: 'pre-restore-snapshot',
      createdAt: new Date().toISOString(),
      restoringBackup: backupName,
      db: {
        name: targetDbName,
        source: redactUri(targetUri),
        archive: 'db.archive.gz',
        archiveBytes: (await fsp.stat(snapshotArchive)).size,
        archiveSha256: await sha256File(snapshotArchive),
        oplog: false,
        collections: currentCounts,
        totalDocs: Object.values(currentCounts).reduce((a, b) => a + b, 0),
      },
      files: snapshotFiles,
      allowMissingFiles,
      drill: null,
    }
    await writeJsonAtomic(path.join(snapshotDir, 'manifest.json'), snapshotManifest)
    log(`snapshot complete: archive ${snapshotManifest.db.archiveBytes} bytes, files ${snapshotFiles.map((f) => `${f.label}:${f.state}/${f.fileCount}`).join(' ') || 'none'}`)

    // Step 4: the destructive half, only now.
    log(`restoring database ${targetDbName} from ${backupName} (mongorestore --drop${manifest.db.oplog ? ' --oplogReplay' : ''}) - backend must be stopped`)
    await restoreArchive(archive, targetDbName, { oplog: Boolean(manifest.db.oplog), configDir: snapshotDir })
    for (const fileset of copiedFilesets(manifest)) {
      const target = filesetTarget(fileset)
      log(`restoring files ${fileset.label} -> ${target} (mirror: target contents replaced)`)
      await mirrorFileset(fileset, target)
    }

    // Step 5: prove this restore landed complete.
    const restoredCounts = await targetCounts(targetDbName)
    const { match, mismatches } = compareCounts(manifest.db.collections, restoredCounts)
    const verifyFailures = []
    if (!match) verifyFailures.push(`collection counts mismatch ${JSON.stringify(mismatches)}`)
    let restoredFilesChecked = 0
    for (const fileset of copiedFilesets(manifest)) {
      const { checked, failures } = await verifyFilesUnder(filesetTarget(fileset), fileset)
      restoredFilesChecked += checked
      verifyFailures.push(...failures)
    }
    if (verifyFailures.length) {
      fail(`POST-RESTORE VERIFICATION FAILED: ${verifyFailures.join('; ')} - the pre-restore snapshot of the previous data is at ${snapshotDir} (restore it back with: node scripts/restore.mjs ${snapshotDir} --confirm '${restoreConfirmToken({ backupName: path.basename(snapshotDir), targetDbName, targetHost, targetCdnDir: cdnDir })}' --allow-unverified)`)
    }
    log(`post-restore verification ok: counts match manifest ${JSON.stringify(restoredCounts)}, ${restoredFilesChecked} file(s) re-hashed in place`)
    log(`done: ${backupName} restored into db=${targetDbName}; previous data snapshot kept at ${snapshotDir} (delete it by hand once the restore is trusted)`)
    log('next: start the backend, check /health, log in, spot-check counts, then run a fresh backup + drill')
  } finally {
    await release()
  }
}

try {
  if (dryRun) {
    const { confirmToken } = await preflight()
    log(`dry-run/preflight ok: nothing written, nothing dropped. To execute (backend stopped): node scripts/restore.mjs ${backupDir} --confirm '${confirmToken}'`)
  } else {
    await execute()
  }
} catch (err) {
  console.error(`[restore] FAILED: ${redact(err?.message || err)}`)
  process.exit(1)
}
