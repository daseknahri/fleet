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
