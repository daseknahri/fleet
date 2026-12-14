import asyncFs from 'node:fs/promises'
import path from 'node:path'
import * as env from '../config/env.config'
import * as logger from './logger'

/**
 * R13-SEC-04 — sweep expired anonymous license uploads out of the
 * temp-licenses dir. The capability filename itself expires
 * (tempFileCapability: `nonce.expiresAt.signature.ext`, expiresAt in
 * epoch seconds), but before this fix nothing ever deleted the file —
 * orphaned 10 MB uploads accumulated indefinitely and the anonymous
 * endpoint could fill the disk.
 *
 * Rules: a file whose capability `expiresAt` is past is deleted; a
 * file whose name is not a capability filename falls back to its
 * mtime (older than TOKEN_EXPIRE_AT is deleted); a file younger
 * than that is never touched, and nothing outside the temp dir is
 * ever listed. The count deleted is logged at info — never the
 * filenames. Best-effort per file: one unreadable entry never
 * aborts the sweep.
 *
 * Hooked into the periodic checkout sweeper (runCheckoutSweep), so
 * it runs on the 15-minute tick — at least hourly, as specified.
 *
 * @returns {Promise<number>} number of files deleted
 */
export const sweepExpiredTempLicenses = async (): Promise<number> => {
  const dir = env.CDN_TEMP_LICENSES
  let entries: string[]
  try {
    entries = await asyncFs.readdir(dir)
  } catch (err) {
    // A missing temp dir is not an error — nothing to sweep.
    if ((err as { code?: unknown })?.code === 'ENOENT') {
      return 0
    }
    logger.error('[tempLicenseSweep] Could not list the temp-licenses dir', err)
    return 0
  }
  const nowSeconds = Math.floor(Date.now() / 1000)
  const maxAgeMs = env.TOKEN_EXPIRE_AT * 1000
  let deleted = 0
  for (const entry of entries) {
    const filepath = path.join(dir, entry)
    try {
      const extension = path.extname(entry).toLowerCase()
      const stem = extension ? entry.slice(0, -extension.length) : entry
      const parts = stem.split('.')
      const expiresAt = parts.length === 3 && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null
      let expired = expiresAt !== null && expiresAt < nowSeconds
      if (!expired && expiresAt === null) {
        // Non-capability name: fall back to mtime. A file younger
        // than TOKEN_EXPIRE_AT is kept — it may be mid-upload or a
        // legacy name still in use.
        const stat = await asyncFs.stat(filepath)
        expired = Date.now() - stat.mtimeMs > maxAgeMs
      }
      if (expired) {
        await asyncFs.unlink(filepath)
        deleted += 1
      }
    } catch (err) {
      logger.error('[tempLicenseSweep] Could not sweep one temp-license entry', err)
    }
  }
  if (deleted > 0) {
    logger.info(`[tempLicenseSweep] Deleted ${deleted} expired temp license(s)`)
  }
  return deleted
}
