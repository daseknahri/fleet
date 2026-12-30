import asyncFs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as env from '../config/env.config'
import * as logger from './logger'

/**
 * R13-SEC-04 + R32 (gap-hunt #2) — age-sweep abandoned temp uploads.
 *
 * The licence sweep came first: the capability filename itself
 * expires (tempFileCapability: `nonce.expiresAt.signature.ext`,
 * expiresAt in epoch seconds), but before R13 nothing ever deleted
 * the file — orphaned 10 MB uploads accumulated indefinitely and
 * the anonymous endpoint could fill the disk. The same shape
 * existed, unswept, for the other five temp stores (avatars, car
 * images, location images, supplier contract templates, expense
 * receipts): every upload-then-abandon left a file nothing ever
 * deleted, private-ish material was retained past any intent, and
 * the whole CDN tree rides every nightly backup. The two disk
 * multer doors (contract attachments, inspection media) stream to
 * os.tmpdir() under attributable `ga-contract-` / `ga-inspect-`
 * prefixes and unlink on every exit path; a crash mid-upload is
 * the only leak there, swept by the same pass.
 *
 * Rules, per store:
 * - licences: a file whose capability `expiresAt` is past is
 *   deleted; a non-capability name falls back to mtime older than
 *   TOKEN_EXPIRE_AT (the R13 rule, unchanged).
 * - every other temp store (and the prefixed tmpdir leaks): mtime
 *   older than TEMP_UPLOAD_SWEEP_MAX_AGE_MS (72 h — a form left
 *   open overnight, or over a weekend, still saves).
 * - REFERENCED files are never deleted, however old: before any
 *   unlink, candidate names are checked against the records that
 *   could point at them (User.avatar / .license / .contracts.file,
 *   Car.image / .images, Location.image,
 *   MaintenanceExpense.receipt). Normal saves rename the temp file
 *   into its permanent store, so a temp name in a record is a
 *   legacy/partial-save shape — but the sweep must never be the
 *   thing that breaks it. If the reference check cannot run (DB
 *   down), the sweep deletes nothing in that store: fail-safe,
 *   never fail-open on someone's file.
 * - only regular files directly inside the store are candidates:
 *   symlinks, directories and anything nested are never touched,
 *   and nothing outside the store is ever listed.
 * - count-only logging, never filenames. Best-effort per file and
 *   per store: one unreadable entry/store never aborts the rest.
 *
 * Hooked into the periodic checkout sweeper (runCheckoutSweep), so
 * it runs on the 15-minute tick.
 */

export type TempUploadKind =
  | 'users'
  | 'cars'
  | 'locations'
  | 'contracts'
  | 'licenses'
  | 'maintenance'
  | 'tmpdir'

/** 72 h floor for the non-licence temp stores (see header). */
export const TEMP_UPLOAD_SWEEP_MAX_AGE_MS = 72 * 60 * 60 * 1000

/** Attributable tmpdir prefixes of the two disk-multer doors. */
export const TEMP_TMPDIR_PREFIXES = ['ga-contract-', 'ga-inspect-'] as const

export interface TempUploadSweepOptions {
  /** Store dirs to sweep. When given, ONLY these kinds run. */
  dirs?: Partial<Record<Exclude<TempUploadKind, 'tmpdir'>, string>>
  /** tmpdir to sweep for prefixed leaks; `false` disables it. */
  tmpDir?: string | false
  now?: Date
  maxAgeMs?: number
  licenseMaxAgeMs?: number
  /**
   * Referenced names per kind, supplied by tests. When omitted the
   * production DB lookup runs (and fails safe when it cannot).
   */
  referencedNames?: Partial<Record<TempUploadKind, Iterable<string>>>
  isReferenced?: (kind: TempUploadKind, names: string[]) => Promise<Set<string>>
}

export interface TempUploadSweepResult {
  total: number
  byKind: Record<TempUploadKind, number>
  keptReferenced: number
}

const emptyByKind = (): Record<TempUploadKind, number> => ({
  users: 0, cars: 0, locations: 0, contracts: 0, licenses: 0, maintenance: 0, tmpdir: 0,
})

const defaultDirs = (): Record<Exclude<TempUploadKind, 'tmpdir'>, string> => ({
  users: env.CDN_TEMP_USERS,
  cars: env.CDN_TEMP_CARS,
  locations: env.CDN_TEMP_LOCATIONS,
  contracts: env.CDN_TEMP_CONTRACTS,
  licenses: env.CDN_TEMP_LICENSES,
  maintenance: env.CDN_TEMP_MAINTENANCE,
})

/**
 * Which of `names` are still pointed at by a record, per store.
 * Throws when the check cannot run — the caller then deletes
 * nothing in that store.
 */
const referencedFromDb = async (kind: TempUploadKind, names: string[]): Promise<Set<string>> => {
  if (names.length === 0 || kind === 'tmpdir') {
    return new Set()
  }
  const mongoose = (await import('mongoose')).default
  if (mongoose.connection.readyState !== 1) {
    throw new Error('database not connected; reference check cannot run')
  }
  const found = new Set<string>()
  const collect = (values: unknown[]) => {
    for (const value of values) {
      if (typeof value === 'string' && names.includes(value)) {
        found.add(value)
      }
    }
  }
  if (kind === 'users' || kind === 'licenses' || kind === 'contracts') {
    const User = (await import('../models/User')).default
    const field = kind === 'users' ? 'avatar' : kind === 'licenses' ? 'license' : 'contracts.file'
    const rows = await User.find({ [field]: { $in: names } }).select('avatar license contracts').lean()
    for (const row of rows as Array<{ avatar?: string, license?: string, contracts?: Array<{ file?: string }> }>) {
      collect([row.avatar, row.license, ...(row.contracts || []).map((c) => c?.file)])
    }
  } else if (kind === 'cars') {
    const Car = (await import('../models/Car')).default
    const rows = await Car.find({ $or: [{ image: { $in: names } }, { images: { $in: names } }] })
      .select('image images').lean()
    for (const row of rows as Array<{ image?: string, images?: string[] }>) {
      collect([row.image, ...(row.images || [])])
    }
  } else if (kind === 'locations') {
    const Location = (await import('../models/Location')).default
    const rows = await Location.find({ image: { $in: names } }).select('image').lean()
    for (const row of rows as Array<{ image?: string }>) {
      collect([row.image])
    }
  } else if (kind === 'maintenance') {
    const MaintenanceExpense = (await import('../models/MaintenanceExpense')).default
    const rows = await MaintenanceExpense.find({ receipt: { $in: names } }).select('receipt').lean()
    for (const row of rows as Array<{ receipt?: string }>) {
      collect([row.receipt])
    }
  }
  return found
}

interface Candidate { name: string, filepath: string, mtimeMs: number, size: number }

const sweepStore = async (
  kind: TempUploadKind,
  dir: string,
  options: Required<Pick<TempUploadSweepOptions, 'now' | 'maxAgeMs' | 'licenseMaxAgeMs'>> & TempUploadSweepOptions,
): Promise<{ deleted: number, keptReferenced: number }> => {
  let entries: string[]
  try {
    entries = await asyncFs.readdir(dir)
  } catch (err) {
    // A missing temp dir is not an error — nothing to sweep.
    if ((err as { code?: unknown })?.code === 'ENOENT') {
      return { deleted: 0, keptReferenced: 0 }
    }
    logger.error(`[tempUploadSweep] Could not list the ${kind} temp dir`, err)
    return { deleted: 0, keptReferenced: 0 }
  }
  const nowMs = options.now.getTime()
  const nowSeconds = Math.floor(nowMs / 1000)
  const candidates: Candidate[] = []
  for (const entry of entries) {
    if (kind === 'tmpdir' && !TEMP_TMPDIR_PREFIXES.some((prefix) => entry.startsWith(prefix))) {
      continue
    }
    // A store entry is a bare filename; anything path-shaped is not
    // ours to touch.
    if (entry !== path.basename(entry)) {
      continue
    }
    const filepath = path.join(dir, entry)
    try {
      const stat = await asyncFs.lstat(filepath)
      // Regular files only: never follow a symlink out of the
      // store, never recurse into a directory.
      if (!stat.isFile()) {
        continue
      }
      let expired: boolean
      if (kind === 'licenses') {
        const extension = path.extname(entry).toLowerCase()
        const stem = extension ? entry.slice(0, -extension.length) : entry
        const parts = stem.split('.')
        const expiresAt = parts.length === 3 && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null
        expired = expiresAt !== null
          ? expiresAt < nowSeconds
          : nowMs - stat.mtimeMs > options.licenseMaxAgeMs
      } else {
        expired = nowMs - stat.mtimeMs > options.maxAgeMs
      }
      if (expired) {
        candidates.push({ name: entry, filepath, mtimeMs: stat.mtimeMs, size: stat.size })
      }
    } catch (err) {
      logger.error(`[tempUploadSweep] Could not inspect one ${kind} temp entry`, err)
    }
  }
  if (candidates.length === 0) {
    return { deleted: 0, keptReferenced: 0 }
  }

  // Referenced files are kept however old they are. If the check
  // cannot run, delete nothing in this store.
  let referenced: Set<string>
  try {
    const names = candidates.map((c) => c.name)
    if (options.referencedNames) {
      // Test-supplied reference set: a kind absent from it has no
      // referenced files (never fall through to the DB in a test).
      referenced = new Set(options.referencedNames[kind] || [])
    } else if (options.isReferenced) {
      referenced = await options.isReferenced(kind, names)
    } else {
      referenced = await referencedFromDb(kind, names)
    }
  } catch (err) {
    logger.error(`[tempUploadSweep] Reference check failed for ${kind}; deleting nothing there`, err)
    return { deleted: 0, keptReferenced: 0 }
  }

  let deleted = 0
  let keptReferenced = 0
  for (const candidate of candidates) {
    if (referenced.has(candidate.name)) {
      keptReferenced += 1
      continue
    }
    try {
      // Re-stat before unlink: a file rewritten since the listing
      // (a save racing the sweep) is young again and stays.
      const stat = await asyncFs.lstat(candidate.filepath)
      if (!stat.isFile() || stat.mtimeMs !== candidate.mtimeMs || stat.size !== candidate.size) {
        continue
      }
      await asyncFs.unlink(candidate.filepath)
      deleted += 1
    } catch (err) {
      // ENOENT = a save renamed it away first; that is the good race.
      if ((err as { code?: unknown })?.code !== 'ENOENT') {
        logger.error(`[tempUploadSweep] Could not sweep one ${kind} temp entry`, err)
      }
    }
  }
  return { deleted, keptReferenced }
}

/**
 * Sweep every temp upload store. Returns per-kind counts; the
 * checkout sweeper logs the total (counts only, never filenames).
 */
export const sweepExpiredTempUploads = async (
  options: TempUploadSweepOptions = {},
): Promise<TempUploadSweepResult> => {
  const resolved = {
    ...options,
    now: options.now || new Date(),
    maxAgeMs: options.maxAgeMs ?? TEMP_UPLOAD_SWEEP_MAX_AGE_MS,
    licenseMaxAgeMs: options.licenseMaxAgeMs ?? env.TOKEN_EXPIRE_AT * 1000,
  }
  const useDefaults = !options.dirs && options.tmpDir === undefined
  const dirs = options.dirs || (useDefaults ? defaultDirs() : {})
  const tmpDir = options.tmpDir === undefined
    ? (useDefaults ? os.tmpdir() : false)
    : options.tmpDir
  const byKind = emptyByKind()
  let keptReferenced = 0
  for (const [kind, dir] of Object.entries(dirs) as Array<[Exclude<TempUploadKind, 'tmpdir'>, string]>) {
    if (!dir) {
      continue
    }
    const result = await sweepStore(kind, dir, resolved)
    byKind[kind] = result.deleted
    keptReferenced += result.keptReferenced
  }
  if (tmpDir) {
    const result = await sweepStore('tmpdir', tmpDir, resolved)
    byKind.tmpdir = result.deleted
    keptReferenced += result.keptReferenced
  }
  const total = Object.values(byKind).reduce((sum, n) => sum + n, 0)
  if (total > 0 || keptReferenced > 0) {
    logger.info(`[tempUploadSweep] Deleted ${total} expired temp upload(s) ${JSON.stringify(byKind)}; kept ${keptReferenced} referenced`)
  }
  return { total, byKind, keptReferenced }
}

/**
 * R13-SEC-04 entry point, kept for its callers/tests: licences only.
 *
 * @returns {Promise<number>} number of files deleted
 */
export const sweepExpiredTempLicenses = async (): Promise<number> => {
  const result = await sweepExpiredTempUploads({
    dirs: { licenses: env.CDN_TEMP_LICENSES },
    tmpDir: false,
  })
  return result.byKind.licenses
}
