import express from 'express'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import * as databaseHelper from '../utils/databaseHelper'
import * as env from '../config/env.config'
import { evaluateBackupHealth } from '../utils/backupHealth'
import { collectDiskHealth } from '../utils/diskHealth'
import { redis } from '../config/redis'

const routes = express.Router()

/**
 * Backend version, read once from backend/package.json. The file is
 * resolved relative to this module and verified by package name, so it
 * works both from src/ (tests, dev) and from dist/src/ (built server):
 * src/routes -> ../../package.json, dist/src/routes -> ../../../package.json.
 * 'unknown' when unreadable — never a fabricated value.
 */
let cachedVersion: string | null = null
const getVersion = async (): Promise<string> => {
  if (cachedVersion !== null) {
    return cachedVersion
  }
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const candidates = [
      path.resolve(here, '..', '..', '..', 'package.json'),
      path.resolve(here, '..', '..', 'package.json'),
    ]
    for (const candidate of candidates) {
      try {
        const pkg = JSON.parse(await readFile(candidate, 'utf8')) as { name?: unknown; version?: unknown }
        if (pkg.name === 'bookcars-backend' && typeof pkg.version === 'string' && pkg.version) {
          cachedVersion = pkg.version
          return cachedVersion
        }
      } catch {
        // Try the next candidate.
      }
    }
    cachedVersion = 'unknown'
  } catch {
    cachedVersion = 'unknown'
  }
  return cachedVersion
}

/**
 * Deployment commit SHA, supplied by the deploy environment as
 * BC_GIT_COMMIT (runtime, wins) or baked into the image at build time
 * from the GIT_COMMIT build arg (R13-INF-08 fallback). 'unknown' when
 * neither is set — the endpoint never invents one.
 */
const getCommit = (): string => {
  const commit = (process.env.BC_GIT_COMMIT || '').trim()
  return commit || 'unknown'
}

/**
 * R15 (FE C1) — Redis is configured unless BC_REDIS_URL is explicitly
 * emptied / 'none' / 'disabled'. The compose stacks always configure
 * it (rate limiters fail closed without it), so configured-but-down
 * is degraded/503; explicitly disabled reports redis:'disabled'
 * with 200. Ping is time-boxed so /health never hangs on Redis.
 */
const redisConfigured = (): boolean => {
  const url = (env.REDIS_URL || '').trim().toLowerCase()
  return url !== '' && url !== 'none' && url !== 'disabled'
}

const pingRedis = async (): Promise<'ok' | 'error' | 'disabled'> => {
  if (!redisConfigured()) {
    return 'disabled'
  }
  try {
    const pong = await Promise.race([
      redis.ping(),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('redis ping timeout')), 1000)
      }),
    ])
    return pong === 'PONG' ? 'ok' : 'error'
  } catch {
    return 'error'
  }
}

/**
 * GET /health — unauthenticated liveness/readiness probe.
 *
 * R15 (FE C1): body now carries db, redis and unique-index state.
 * 503 + status "degraded" when Mongo ping fails, configured Redis
 * ping fails, or the boot unique-index audit found missing indexes.
 * indexes:'unknown' before initialize() completes does not degrade
 * (the server listens after initialize, so this is a test/dev shape).
 * Compose note: bc-frontend/bc-admin depends_on bc-backend
 * service_healthy gates STARTUP only — a later unhealthy backend
 * does not stop running frontends, but a deploy whose indexes or
 * Redis are broken will hold frontend start until fixed, which is
 * the intended readiness signal.
 */
routes.get('/health', async (_req, res) => {
  const [dbOk, redisState] = await Promise.all([databaseHelper.ping(), pingRedis()])
  const missing = databaseHelper.getMissingUniqueIndexes()
  // R19: required perf indexes (Booking list/deadline/picker shapes)
  // are ensured at boot and audited alongside the unique ones; a
  // miss degrades /health by name instead of silently slowing
  // every list/queue/picker query in prod.
  const missingPerf = databaseHelper.getMissingPerfIndexes()
  const missingAll = [...(missing || []), ...(missingPerf || [])]
  const indexes = missing === null && missingPerf === null
    ? 'unknown'
    : missingAll.length > 0 ? 'missing' : 'ok'
  const ok = dbOk && redisState !== 'error' && indexes !== 'missing'
  const body = {
    status: ok ? 'ok' : 'degraded',
    db: dbOk ? 'ok' : 'error',
    redis: redisState,
    indexes,
    missingIndexes: missingAll.map((miss) => `${miss.model}.${miss.indexName}`),
    missingPerfIndexes: (missingPerf || []).map((miss) => `${miss.model}.${miss.indexName}`),
    version: await getVersion(),
    commit: getCommit(),
    // Round 6: mail state missing/catcher/ok, booleans only (no host,
    // user or From). 'catcher'/'missing' in production means reset and
    // activation mail is NOT delivered; boot already refused that
    // state unless MAIL_CATCHER_ACK=true, so an acknowledged catcher
    // deploy stays HTTP 200 and monitoring must alert on
    // mail.state !== 'ok' (see GESTIONAUTO-RUNBOOK.md mail section).
    mail: {
      state: env.MAIL_HEALTH.state,
      deliversToRealInboxes: env.MAIL_HEALTH.deliversToRealInboxes,
      catcherAcknowledged: env.MAIL_CATCHER_ACK,
      warnings: env.MAIL_HEALTH.warnings,
    },
    // Backup age for external alerting (Round 5 P0): BC_BACKUP_LAST_AT
    // is stamped by scripts/backup.mjs ONLY after a restore drill into
    // a throwaway Mongo verifies collection counts. States are honest:
    // 'missing' (no stamp), 'unknown' (unparsable / future stamp),
    // 'stale' (older than BC_BACKUP_MAX_AGE_HOURS, default 36), 'ok'.
    // When the env stamp is empty, BC_BACKUP_STAMP_FILE (written by the
    // backup job on a shared volume) is read so scheduled backups show
    // up without a redeploy. Backup state does NOT flip the HTTP status:
    // a first deploy with no backup yet must still start; alert on
    // state !== 'ok' instead.
    backup: await (async () => {
      let raw = (process.env.BC_BACKUP_LAST_AT || env.BACKUP_LAST_AT || '').trim()
      if (!raw && env.BACKUP_STAMP_FILE) {
        try {
          raw = (await readFile(env.BACKUP_STAMP_FILE, 'utf8')).trim()
        } catch {
          raw = ''
        }
      }
      return evaluateBackupHealth(raw, new Date(), env.BACKUP_MAX_AGE_HOURS)
    })(),
    // R28 (gap-hunt #5): free disk per volume (CDN uploads, logs /
    // backup-stamp volume, backup dir when BC_BACKUP_DIR is set in
    // the backend env). state 'low' under 10% free or 1 GiB,
    // 'unknown' when statfs fails. Like backup/mail, disk state
    // does NOT flip the HTTP status - a first deploy must still
    // start; alert / deploy-verify on disk.state !== 'ok'. Labels
    // and numbers only, never host paths (unauthenticated route).
    disk: await collectDiskHealth([
      { label: 'cdn', path: env.CDN_ROOT },
      {
        label: 'logs',
        path: env.BACKUP_STAMP_FILE
          ? path.dirname(env.BACKUP_STAMP_FILE)
          : path.join(process.cwd(), 'logs'),
      },
      ...((process.env.BC_BACKUP_DIR || '').trim()
        ? [{ label: 'backup', path: (process.env.BC_BACKUP_DIR || '').trim() }]
        : []),
    ]),
  }
  res.status(ok ? 200 : 503).send(body)
})

export default routes
