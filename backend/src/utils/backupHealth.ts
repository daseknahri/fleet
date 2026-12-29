/**
 * Backup freshness truth (GA Round 5, backup/restore P0).
 *
 * BC_BACKUP_LAST_AT is stamped by scripts/backup.mjs ONLY after a
 * restore-into-throwaway drill verifies collection counts — never by
 * hand, never on dump alone. This module is the single definition of
 * what that stamp means for /health and the go-live pre-flight.
 * Mirror of scripts/backup-lib.mjs evaluateBackupHealth — keep in sync.
 */

export type BackupState = 'ok' | 'stale' | 'missing' | 'unknown'

export interface BackupHealth {
  lastAt: string | null
  ageHours: number | null
  state: BackupState
}

export const DEFAULT_BACKUP_MAX_AGE_HOURS = 36

/** Clamp BC_BACKUP_MAX_AGE_HOURS to a sane 1..720, default 36. */
export const parseBackupMaxAgeHours = (raw: string | number | undefined | null): number => {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(n)) {
    return DEFAULT_BACKUP_MAX_AGE_HOURS
  }
  return Math.min(720, Math.max(1, n))
}

/**
 * States:
 *  - 'missing' : no stamp at all (never backed up / not configured)
 *  - 'unknown' : stamp present but unparsable, or >1h in the future
 *                (broken clock/job — never a fresh backup)
 *  - 'ok'      : age <= maxAgeHours
 *  - 'stale'   : age >  maxAgeHours
 */
export const evaluateBackupHealth = (
  raw: string | undefined | null,
  now: Date = new Date(),
  maxAgeHours: string | number | undefined | null = DEFAULT_BACKUP_MAX_AGE_HOURS,
): BackupHealth => {
  const value = String(raw ?? '').trim()
  if (!value) {
    return { lastAt: null, ageHours: null, state: 'missing' }
  }
  const at = new Date(value)
  if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + 3600000) {
    return { lastAt: null, ageHours: null, state: 'unknown' }
  }
  const ageHours = Math.round(((now.getTime() - at.getTime()) / 3600000) * 10) / 10
  const limit = parseBackupMaxAgeHours(maxAgeHours)
  return { lastAt: at.toISOString(), ageHours, state: ageHours <= limit ? 'ok' : 'stale' }
}
