// Pure helpers for scripts/backup.mjs (GA Round 5, backup/restore P0).
// No I/O, no secrets: everything here is unit-testable and safe to log.
// The backend mirror of evaluateBackupHealth lives in
// backend/src/utils/backupHealth.ts — keep the two in sync.

export const DEFAULT_MAX_AGE_HOURS = 36
export const DEFAULT_RETENTION_DAYS = 14
export const DEFAULT_RETENTION_MIN_KEEP = 3

/** Clamp BC_BACKUP_MAX_AGE_HOURS to a sane 1..720, default 36. */
export const parseMaxAgeHours = (raw) => {
  const n = Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(n)) return DEFAULT_MAX_AGE_HOURS
  return Math.min(720, Math.max(1, n))
}

export const parsePositiveInt = (raw, fallback, min, max) => {
  const n = Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * Backup freshness truth, shared by /health and the go-live pre-flight.
 * States:
 *  - 'missing' : no stamp at all (never backed up / not configured)
 *  - 'unknown' : stamp present but unparsable, or >1h in the future
 *                (broken clock/job — never a fresh backup)
 *  - 'ok'      : age <= maxAgeHours
 *  - 'stale'   : age >  maxAgeHours
 */
export const evaluateBackupHealth = (raw, now = new Date(), maxAgeHours = DEFAULT_MAX_AGE_HOURS) => {
  const value = String(raw ?? '').trim()
  if (!value) return { lastAt: null, ageHours: null, state: 'missing' }
  const at = new Date(value)
  if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + 3600000) {
    return { lastAt: null, ageHours: null, state: 'unknown' }
  }
  const ageHours = Math.round(((now.getTime() - at.getTime()) / 3600000) * 10) / 10
  const limit = parseMaxAgeHours(maxAgeHours)
  return { lastAt: at.toISOString(), ageHours, state: ageHours <= limit ? 'ok' : 'stale' }
}

/** Redact credentials from a Mongo URI for logs/manifests. Never log raw. */
export const redactUri = (uri) => String(uri ?? '').replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@')

/** Database name from a Mongo URI path, or null when absent. */
export const dbNameFromUri = (uri) => {
  try {
    const name = decodeURIComponent(new URL(String(uri)).pathname.replace(/^\//, ''))
    return name || null
  } catch {
    return null
  }
}

/**
 * Env NAMES only (never values) worth recording in a backup manifest so a
 * restore knows which variables must exist again. Matches the app's own
 * namespaces; anything else in the environment is not ours to inventory.
 */
export const envNamesOnly = (env) => Object.keys(env || {})
  .filter((name) => /^(BC_|VITE_BC_|SERVICE_)/.test(name))
  .sort()

/** Env names declared in a dotenv-style text (names only, values dropped). */
export const envNamesFromDotenvText = (text) => {
  const names = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)
    if (m) names.push(m[1])
  }
  return [...new Set(names)].sort()
}

/**
 * Compare source vs restored collection counts.
 * Returns { match, mismatches: [{collection, source, restored}] }.
 * A collection present on only one side is a mismatch (count null).
 */
export const compareCounts = (source, restored) => {
  const names = [...new Set([...Object.keys(source || {}), ...Object.keys(restored || {})])].sort()
  const mismatches = []
  for (const name of names) {
    const s = Object.prototype.hasOwnProperty.call(source || {}, name) ? source[name] : null
    const r = Object.prototype.hasOwnProperty.call(restored || {}, name) ? restored[name] : null
    if (s !== r) mismatches.push({ collection: name, source: s, restored: r })
  }
  return { match: mismatches.length === 0, mismatches }
}

/**
 * Retention selection. entries: [{ name, createdAt (Date|ISO), verified }]
 * Only verified backups are ever pruned, only when older than
 * retentionDays, and the newest minKeep verified backups always survive
 * regardless of age. Unverified/partial dirs are reported, never deleted
 * by retention (an operator looks at those by hand).
 */
export const selectRetentionPrune = (entries, now = new Date(), retentionDays = DEFAULT_RETENTION_DAYS, minKeep = DEFAULT_RETENTION_MIN_KEEP) => {
  const days = parsePositiveInt(retentionDays, DEFAULT_RETENTION_DAYS, 1, 3650)
  const keep = parsePositiveInt(minKeep, DEFAULT_RETENTION_MIN_KEEP, 0, 1000)
  const verified = (entries || [])
    .filter((e) => e && e.verified)
    .map((e) => ({ ...e, time: new Date(e.createdAt).getTime() }))
    .filter((e) => Number.isFinite(e.time))
    .sort((a, b) => b.time - a.time)
  const cutoff = now.getTime() - days * 24 * 3600000
  const prune = []
  verified.forEach((entry, index) => {
    if (index >= keep && entry.time < cutoff) prune.push(entry.name)
  })
  return prune
}

/** Timestamped backup directory name (UTC, sortable, filesystem-safe). */
export const backupDirName = (date = new Date()) => `ga-backup-${date.toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', 'Z')}`

export const isBackupDirName = (name) => /^ga-backup-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}/.test(String(name ?? ''))

/**
 * R27 (gap-hunt #5) - files gate for the verified stamp. A backup
 * whose files half is absent (CDN dir missing / BC_BACKUP_CDN_DIR
 * unset) must never stamp green: every manifest fileset must be
 * state 'copied', unless the operator explicitly acknowledged the
 * missing files (--allow-missing-files). Returns failure strings;
 * the script additionally re-hashes every copied file entry.
 */
export const backupFilesGateFailures = (files, { allowMissingFiles = false } = {}) => {
  if (allowMissingFiles) return []
  if (!Array.isArray(files) || files.length === 0) {
    return ['manifest records no files backup (files half missing)']
  }
  return files
    .filter((f) => !f || f.state !== 'copied')
    .map((f) => `files ${f?.label || '?'}: state ${f?.state || 'unknown'} (source ${f?.source || '?'}) - refusing to stamp a backup without its files`)
}

/**
 * R28 (gap-hunt #4) - stale backup lock takeover decision (pure).
 *
 * Lock content written by scripts/backup.mjs: "<pid> <ISO> <hostname>"
 * (hostname added R28; legacy locks are "<pid> <ISO>"). A lock is
 * stale - safe to take over, loudly - when:
 *  - its age (lock timestamp, else file mtime) exceeds maxAgeMs
 *    (default 6h, far beyond any plausible dump+drill), OR
 *  - it names THIS host and its pid is no longer alive.
 * A fresh lock from another host, a fresh lock with a live pid, and
 * a fresh unparsable lock are all LIVE: refuse, never steal. Pid
 * liveness is only trusted for same-host locks - on a shared volume
 * another host's pid means nothing locally, so those locks are
 * judged by age alone.
 */
export const DEFAULT_LOCK_MAX_AGE_HOURS = 6

export const parseBackupLock = (text) => {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return null
  const pid = Number.parseInt(parts[0], 10)
  const at = parts[1] ? new Date(parts[1]) : null
  return {
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    at: at && !Number.isNaN(at.getTime()) ? at : null,
    hostname: parts[2] || null,
  }
}

export const evaluateBackupLock = ({
  content = '',
  mtimeMs = null,
  now = new Date(),
  hostname = '',
  pidAlive = null,
  maxAgeMs = DEFAULT_LOCK_MAX_AGE_HOURS * 3600000,
} = {}) => {
  const lock = parseBackupLock(content)
  const lockTimeMs = lock?.at ? lock.at.getTime() : (typeof mtimeMs === 'number' ? mtimeMs : null)
  const ageMs = lockTimeMs === null ? null : now.getTime() - lockTimeMs
  const base = { pid: lock?.pid ?? null, hostname: lock?.hostname ?? null, ageMs }
  if (ageMs !== null && ageMs > maxAgeMs) {
    return { ...base, state: 'stale', reason: `lock age ${Math.round(ageMs / 36000) / 100}h exceeds max ${Math.round(maxAgeMs / 36000) / 100}h` }
  }
  const sameHost = Boolean(lock?.hostname && hostname && lock.hostname === hostname)
  if (sameHost && lock.pid && pidAlive === false) {
    return { ...base, state: 'stale', reason: `lock pid ${lock.pid} on this host is not alive` }
  }
  if (!lock || (!lock.pid && !lock.at)) {
    return { ...base, state: 'live', reason: 'lock content unparsable and not old enough to take over' }
  }
  return {
    ...base,
    state: 'live',
    reason: sameHost
      ? `lock pid ${lock.pid} on this host is alive or unverifiable`
      : 'lock is fresh (other/unknown host: judged by age only)',
  }
}

/**
 * R28 (gap-hunt #5) - backup free-space precheck decision (pure).
 * Required free space is the larger of an absolute floor and the
 * estimated archive+files size times a safety factor, so a backup
 * cannot be the thing that fills the disk it protects. Unknown
 * free space (statfs failed) fails closed: refuse, never guess.
 */
export const DEFAULT_MIN_FREE_BYTES = 1024 * 1024 * 1024
export const DEFAULT_FREE_SPACE_FACTOR = 2

/** Pre-restore snapshot directory name (UTC, sortable, never pruned
 * by retention: it does not match isBackupDirName on purpose). */
export const preRestoreDirName = (date = new Date()) => `pre-restore-${date.toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', 'Z')}`

/**
 * R30 (gap-hunt #5) - target host (hostname[:port], never userinfo)
 * from a Mongo URI, or '' when absent/unparsable. Safe to log: the
 * password never leaves the URI through this helper.
 */
export const targetHostFromUri = (uri) => {
  try {
    return new URL(String(uri ?? '')).host || ''
  } catch {
    return ''
  }
}

/**
 * R30 (gap-hunt #5) - the exact --confirm token for a restore:
 *   <backup-dir-name>@<targetDbName>@<targetHost>+<targetCdnDir>
 * ('no-cdn' when no CDN dir is configured, e.g. a deliberate
 * --allow-missing-files disaster ack; '<target-host>' when the URI
 * host is unknown, which execute then refuses - see below).
 * R29 bound only the backup name, so a stale BC_BACKUP_DB_URI /
 * BC_BACKUP_CDN_DIR from the previous client's job restored client
 * A's backup over client B's live DB + CDN. The token now names
 * BOTH halves; preflight prints it verbatim (URI redacted) and the
 * operator copies it back - acknowledging the target, not just
 * the backup. No secret is in the token (host/db/path only).
 */
export const restoreConfirmToken = ({ backupName = '', targetDbName = '', targetHost = '', targetCdnDir = '' } = {}) =>
  `${backupName}@${targetDbName || '<target-db>'}@${targetHost || '<target-host>'}+${targetCdnDir || 'no-cdn'}`

/**
 * R29 (gap-hunt #4) + R30 (gap-hunt #5) - restore confirmation
 * decision (pure). Executing a restore requires --confirm naming
 * the exact backup AND target (db + host + CDN dir, see
 * restoreConfirmToken); a dry-run/preflight never needs it.
 * Anything else - including the old R29 backup-only form - refuses
 * before a single byte is written or dropped. The supplied confirm
 * is never echoed back (names-only/redacted discipline).
 */
export const evaluateRestoreConfirm = ({
  backupName = '', targetDbName = '', targetHost = '', targetCdnDir = '',
  confirm = undefined, dryRun = false,
} = {}) => {
  if (dryRun) return { ok: true, reason: 'dry-run/preflight: read-only, no confirmation needed' }
  if (!backupName) return { ok: false, reason: 'a backup directory is required' }
  if (!targetDbName || !targetHost) {
    return { ok: false, reason: 'refusing to restore: the target database/host could not be identified from BC_BACKUP_DB_URI/BC_DB_URI - set a valid target URI and re-run --preflight so the confirmation can name the target' }
  }
  const expected = restoreConfirmToken({ backupName, targetDbName, targetHost, targetCdnDir })
  if (!confirm) {
    return { ok: false, reason: `refusing to restore without confirmation naming backup+target: re-run with --confirm '${expected}' (backend stopped), or --preflight to verify read-only first` }
  }
  if (confirm !== expected) {
    return { ok: false, reason: `--confirm does not name the backup+target being restored (expected '${expected}') - refusing, nothing written or dropped; re-run --preflight and copy the exact token for THIS target` }
  }
  return { ok: true, reason: `confirmed restore of ${backupName} into db=${targetDbName} host=${targetHost} cdn=${targetCdnDir || 'no-cdn'}` }
}

/** Normalise a path for identity comparison (pure, no I/O). */
const normalizePathForCompare = (value) => {
  let out = String(value ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^[a-zA-Z]:\//.test(out)) out = out.toLowerCase()
  return out
}

const pathsOverlap = (a, b) => {
  const x = normalizePathForCompare(a)
  const y = normalizePathForCompare(b)
  if (!x || !y) return false
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}

/**
 * R30 (gap-hunt #5) - throwaway restore-drill target decision
 * (pure). The provision drill must exercise the REAL restore.mjs
 * execute path, but only into a throwaway Mongo + temp CDN: it
 * refuses when the drill target is missing/unidentifiable, when it
 * is the live stack (same host+db or same CDN dir as the live
 * backup env in the same shell), or when the drill CDN/snapshot
 * overlaps the backup dir (the mirror would delete the backup).
 * The drill db NAME must equal the backup db name (the manifest
 * gate in restoreManifestFailures enforces that) - throwaway means
 * a different Mongo instance/host, not a renamed database.
 * Returns failure strings; empty = drill target is throwaway-safe.
 * URIs are compared by host+db only - credentials never compared
 * or echoed.
 */
export const evaluateRestoreDrillTarget = ({
  backupDir = '', drillUri = '', drillCdnDir = '', drillSnapshotDir = '',
  liveUri = '', liveCdnDir = '',
} = {}) => {
  const failures = []
  const drillHost = targetHostFromUri(drillUri)
  const drillDb = dbNameFromUri(drillUri)
  if (!String(drillUri ?? '').trim()) {
    failures.push('BC_RESTORE_DRILL_DB_URI is not set - the drill needs an explicit throwaway Mongo URI (never the live stack URI)')
  } else if (!drillHost || !drillDb) {
    failures.push('BC_RESTORE_DRILL_DB_URI does not name a host and database - refusing an unidentifiable drill target')
  }
  if (!String(drillCdnDir ?? '').trim()) {
    failures.push('BC_RESTORE_DRILL_CDN_DIR is not set - the drill needs an explicit temp CDN dir (never the live CDN dir)')
  }
  const liveHost = targetHostFromUri(liveUri)
  const liveDb = dbNameFromUri(liveUri)
  if (drillHost && liveHost && drillHost === liveHost && drillDb && liveDb && drillDb === liveDb) {
    failures.push(`drill target db=${drillDb} host=${drillHost} is the LIVE stack target from BC_BACKUP_DB_URI/BC_DB_URI - refusing to drill a restore over live data; point BC_RESTORE_DRILL_DB_URI at a throwaway Mongo`)
  }
  if (drillCdnDir && liveCdnDir && normalizePathForCompare(drillCdnDir) === normalizePathForCompare(liveCdnDir)) {
    failures.push('BC_RESTORE_DRILL_CDN_DIR is the LIVE BC_BACKUP_CDN_DIR - refusing to mirror-restore over the live CDN; use a temp dir')
  }
  if (backupDir && drillCdnDir && pathsOverlap(backupDir, drillCdnDir)) {
    failures.push('BC_RESTORE_DRILL_CDN_DIR overlaps the backup dir - the mirror would delete the backup being drilled')
  }
  if (backupDir && drillSnapshotDir && pathsOverlap(backupDir, drillSnapshotDir)) {
    failures.push('drill snapshot dir overlaps the backup dir - keep snapshots outside the backup being drilled')
  }
  if (drillCdnDir && drillSnapshotDir && pathsOverlap(drillCdnDir, drillSnapshotDir)) {
    failures.push('drill snapshot dir overlaps BC_RESTORE_DRILL_CDN_DIR - the mirror would delete the pre-restore snapshot')
  }
  return failures
}

/**
 * R29 (gap-hunt #4) - restore manifest gate (pure). A backup is
 * restorable only when its manifest identifies it, its drill
 * verified it (unless the operator acks --allow-unverified in a
 * disaster), the archive is named safely with a sha256, the
 * collection counts are present and self-consistent, and the
 * target database is the database the backup was taken from.
 * Returns failure strings; the script additionally re-hashes the
 * archive and every files-manifest entry.
 */
export const restoreManifestFailures = (manifest, { allowUnverified = false, allowMissingFiles = false, targetDbName = '' } = {}) => {
  const failures = []
  if (!manifest || typeof manifest !== 'object') return ['manifest is missing or not an object']
  if (manifest.status !== 'verified' && !allowUnverified) {
    failures.push(`manifest status is ${manifest.status || 'unknown'}, not verified - refusing to restore an unverified backup (pass --allow-unverified only as a deliberate disaster ack)`)
  }
  const createdAt = new Date(manifest.createdAt || '')
  if (Number.isNaN(createdAt.getTime())) failures.push('manifest createdAt is missing or unparsable')
  const db = manifest.db || {}
  if (!db.name || typeof db.name !== 'string') failures.push('manifest db.name is missing')
  if (targetDbName && db.name && db.name !== targetDbName) {
    failures.push(`target database ${targetDbName} does not match the backup database ${db.name} - refusing to restore into a differently-named database`)
  }
  const archive = typeof db.archive === 'string' ? db.archive : ''
  if (!archive || archive.includes('/') || archive.includes('\\') || archive === '.' || archive === '..') {
    failures.push(`manifest db.archive ${archive || '(missing)'} is not a plain file name inside the backup dir`)
  }
  if (!/^[0-9a-f]{64}$/i.test(String(db.archiveSha256 || ''))) {
    failures.push('manifest db.archiveSha256 is missing or not a sha256 - the archive cannot be verified before --drop')
  }
  const collections = db.collections
  if (!collections || typeof collections !== 'object' || Array.isArray(collections)) {
    failures.push('manifest db.collections counts are missing - post-restore verification would have nothing to prove against')
  } else {
    let sum = 0
    for (const [name, count] of Object.entries(collections)) {
      if (!Number.isInteger(count) || count < 0) failures.push(`manifest count for ${name} is not a non-negative integer`)
      else sum += count
    }
    if (db.totalDocs !== undefined && db.totalDocs !== sum) {
      failures.push(`manifest db.totalDocs ${db.totalDocs} does not equal the collection counts sum ${sum}`)
    }
  }
  failures.push(...backupFilesGateFailures(manifest.files, { allowMissingFiles }))
  return failures
}

export const evaluateFreeSpace = ({
  freeBytes = null,
  estimateBytes = 0,
  minFreeBytes = DEFAULT_MIN_FREE_BYTES,
  safetyFactor = DEFAULT_FREE_SPACE_FACTOR,
} = {}) => {
  const floor = Number.isFinite(minFreeBytes) && minFreeBytes > 0 ? Math.floor(minFreeBytes) : DEFAULT_MIN_FREE_BYTES
  const factor = Number.isFinite(safetyFactor) && safetyFactor >= 1 ? safetyFactor : DEFAULT_FREE_SPACE_FACTOR
  const estimate = Number.isFinite(estimateBytes) && estimateBytes > 0 ? Math.floor(estimateBytes) : 0
  const requiredBytes = Math.max(floor, Math.ceil(estimate * factor))
  if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes) || freeBytes < 0) {
    return { ok: false, requiredBytes, freeBytes: null, estimateBytes: estimate, reason: 'free space unknown (statfs failed) - refusing to start' }
  }
  const free = Math.floor(freeBytes)
  return {
    ok: free >= requiredBytes,
    requiredBytes,
    freeBytes: free,
    estimateBytes: estimate,
    reason: free >= requiredBytes
      ? `free ${free} bytes >= required ${requiredBytes} bytes (estimate ${estimate} x${factor}, floor ${floor})`
      : `free ${free} bytes < required ${requiredBytes} bytes (estimate ${estimate} x${factor}, floor ${floor})`,
  }
}
