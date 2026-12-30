/**
 * Disk-space signal for /health (GA Round 28, gap-hunt #5).
 *
 * The VPS is disk-tight and everything grows on the same volumes:
 * backups (14d retention), contract/identity uploads, inspection
 * video, logs. Without a signal the first symptom of a full disk
 * is Mongo/write failure — the outage itself. /health therefore
 * reports free bytes/% per volume (CDN, logs/backup-stamp, backup
 * dir when configured) via statfs.
 *
 * Contract mirrors backup/mail state: disk state NEVER flips the
 * HTTP status (a first deploy on a tight disk must still start);
 * monitoring / deploy-verify alert on state !== 'ok'. 'low' means
 * below either threshold; 'unknown' means statfs failed for a
 * volume (missing path in dev, unsupported fs) — reported, never
 * silently 'ok'. Labels only in the body: absolute host paths do
 * not belong on an unauthenticated endpoint.
 */
import { statfs } from 'node:fs/promises'

export type DiskState = 'ok' | 'low' | 'unknown'

export interface DiskVolumeHealth {
  label: string
  state: DiskState
  freeBytes: number | null
  totalBytes: number | null
  freePct: number | null
}

export interface DiskHealth {
  state: DiskState
  minFreePct: number
  minFreeBytes: number
  volumes: DiskVolumeHealth[]
}

/** Agent-proposed thresholds (R28): warn under 10% free or 1 GiB. */
export const DEFAULT_DISK_MIN_FREE_PCT = 10
export const DEFAULT_DISK_MIN_FREE_BYTES = 1024 * 1024 * 1024

export interface DiskThresholds {
  minFreePct?: number
  minFreeBytes?: number
}

const clampThresholds = (thresholds: DiskThresholds = {}): { minFreePct: number, minFreeBytes: number } => {
  const pct = Number(thresholds.minFreePct)
  const bytes = Number(thresholds.minFreeBytes)
  return {
    minFreePct: Number.isFinite(pct) ? Math.min(90, Math.max(1, pct)) : DEFAULT_DISK_MIN_FREE_PCT,
    minFreeBytes: Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : DEFAULT_DISK_MIN_FREE_BYTES,
  }
}

/**
 * Pure evaluation, unit-testable with mocked statfs numbers.
 * entries: [{ label, freeBytes, totalBytes }] — null/invalid
 * numbers (statfs failure) evaluate to 'unknown', never 'ok'.
 * Overall: any 'low' wins, else any 'unknown', else 'ok'.
 * An empty entry list is 'unknown' (nothing was checked).
 */
export const evaluateDiskHealth = (
  entries: Array<{ label: string, freeBytes: number | null, totalBytes: number | null }>,
  thresholds: DiskThresholds = {},
): DiskHealth => {
  const { minFreePct, minFreeBytes } = clampThresholds(thresholds)
  const volumes: DiskVolumeHealth[] = (entries || []).map((entry) => {
    const freeBytes = typeof entry.freeBytes === 'number' && Number.isFinite(entry.freeBytes) && entry.freeBytes >= 0
      ? Math.floor(entry.freeBytes)
      : null
    const totalBytes = typeof entry.totalBytes === 'number' && Number.isFinite(entry.totalBytes) && entry.totalBytes > 0
      ? Math.floor(entry.totalBytes)
      : null
    if (freeBytes === null || totalBytes === null) {
      return { label: entry.label, state: 'unknown' as DiskState, freeBytes, totalBytes, freePct: null }
    }
    const freePct = Math.round((freeBytes / totalBytes) * 1000) / 10
    const state: DiskState = freePct < minFreePct || freeBytes < minFreeBytes ? 'low' : 'ok'
    return { label: entry.label, state, freeBytes, totalBytes, freePct }
  })
  const state: DiskState = volumes.some((v) => v.state === 'low')
    ? 'low'
    : volumes.length === 0 || volumes.some((v) => v.state === 'unknown')
      ? 'unknown'
      : 'ok'
  return { state, minFreePct, minFreeBytes, volumes }
}

export interface StatfsLike {
  bsize: number
  blocks: number
  bavail: number
}

/**
 * Collect disk health for labelled paths. Duplicate paths are
 * checked once (first label wins). statfsFn is injectable so
 * tests can mock a low disk without touching the real one.
 * A statfs failure yields an 'unknown' volume, never a throw:
 * /health must answer even when a volume is missing.
 */
export const collectDiskHealth = async (
  targets: Array<{ label: string, path: string }>,
  thresholds: DiskThresholds = {},
  statfsFn: (path: string) => Promise<StatfsLike> = statfs,
): Promise<DiskHealth> => {
  const seen = new Set<string>()
  const unique = (targets || []).filter((target) => {
    if (!target || !target.path || seen.has(target.path)) {
      return false
    }
    seen.add(target.path)
    return true
  })
  const entries = await Promise.all(unique.map(async (target) => {
    try {
      const stats = await statfsFn(target.path)
      return {
        label: target.label,
        freeBytes: stats.bavail * stats.bsize,
        totalBytes: stats.blocks * stats.bsize,
      }
    } catch {
      return { label: target.label, freeBytes: null, totalBytes: null }
    }
  }))
  return evaluateDiskHealth(entries, thresholds)
}
