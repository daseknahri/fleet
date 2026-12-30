import mongoose from 'mongoose'
import * as logger from './logger'
import { readBakedCommit } from './buildCommit'
import { collectBackupHealthState, collectHealthSignals } from './healthWatchdog'
import { createNonOverlappingTick } from './nonOverlappingTick'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'

/**
 * R36 (gap-hunt #8) - copy fleet registry heartbeat + support
 * bundle, DARK by default.
 *
 * Phone-home consent is jyoti's ruling and is still owed, so
 * this lane builds the mechanism and sends NOTHING by default:
 * BC_FLEET_REGISTRY_ENABLED defaults to false, and even with it
 * true an empty BC_FLEET_REGISTRY_URL sends nothing. No client
 * copy may enable it until the consent shape is ruled (what the
 * agency is told, provision-time consent line, opt-out).
 *
 * The payload is an ALLOWLIST built field by field below:
 * copy slug, version/commit, health states, backup age,
 * applied migration ids, and COUNTS only. No client PII, no
 * agency name/email, no config values, no host paths - by
 * construction, not by filtering a bigger object.
 */

export interface FleetRegistryConfig {
  enabled: boolean
  url: string
  token: string
  copySlug: string
}

export const fleetRegistryConfig = (
  source: Record<string, string | undefined> = process.env,
): FleetRegistryConfig => ({
  enabled: (source.BC_FLEET_REGISTRY_ENABLED || '').trim().toLowerCase() === 'true',
  url: (source.BC_FLEET_REGISTRY_URL || '').trim(),
  token: (source.BC_FLEET_REGISTRY_TOKEN || '').trim(),
  copySlug: (source.BC_COPY_SLUG || '').trim(),
})

export interface HeartbeatInput {
  copySlug: string
  version: string
  commit: string
  generatedAt: Date
  dbState: string
  health: Array<{ key: string, state: string, ok: boolean }>
  backupState: string
  backupAgeHours: number | null
  migrationIds: string[]
  counts: { cars: number, bookings: number, users: number }
}

export interface HeartbeatPayload {
  copySlug: string
  version: string
  commit: string
  generatedAt: string
  dbState: string
  health: Array<{ key: string, state: string, ok: boolean }>
  backup: { state: string, ageHours: number | null }
  migrations: string[]
  counts: { cars: number, bookings: number, users: number }
}

/** Pure allowlist builder - the only shape that can ever leave the copy. */
export const buildHeartbeatPayload = (input: HeartbeatInput): HeartbeatPayload => ({
  copySlug: input.copySlug,
  version: input.version,
  commit: input.commit,
  generatedAt: input.generatedAt.toISOString(),
  dbState: input.dbState,
  health: input.health.map((signal) => ({
    key: signal.key,
    state: signal.state,
    ok: signal.ok,
  })),
  backup: {
    state: input.backupState,
    ageHours: input.backupAgeHours,
  },
  migrations: [...input.migrationIds],
  counts: {
    cars: input.counts.cars,
    bookings: input.counts.bookings,
    users: input.counts.users,
  },
})

const backendVersion = async (): Promise<string> => {
  try {
    const { readFile } = await import('node:fs/promises')
    const path = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = path.dirname(fileURLToPath(import.meta.url))
    for (const candidate of [
      path.resolve(here, '..', '..', '..', 'package.json'),
      path.resolve(here, '..', '..', 'package.json'),
    ]) {
      try {
        const pkg = JSON.parse(await readFile(candidate, 'utf8')) as { name?: unknown, version?: unknown }
        if (pkg.name === 'bookcars-backend' && typeof pkg.version === 'string') {
          return pkg.version
        }
      } catch {
        // Try the next candidate.
      }
    }
  } catch {
    // Fall through to unknown.
  }
  return 'unknown'
}

/** Applied migration ids from the R35 ledger collection (names only). */
export const appliedMigrationIds = async (): Promise<string[]> => {
  try {
    const db = mongoose.connection.db
    if (!db) {
      return []
    }
    const rows = await db.collection('SchemaMigration')
      .find({}, { projection: { name: 1 } })
      .sort({ name: 1 })
      .toArray()
    return rows.map((row) => String(row.name)).filter(Boolean)
  } catch {
    return []
  }
}

export const collectHeartbeatPayload = async (
  config: FleetRegistryConfig = fleetRegistryConfig(),
  now: Date = new Date(),
): Promise<HeartbeatPayload> => {
  const [version, commit, backup, signals, migrations, cars, bookings, users] = await Promise.all([
    backendVersion(),
    readBakedCommit(),
    collectBackupHealthState(now),
    collectHealthSignals(now).catch(() => []),
    appliedMigrationIds(),
    Car.estimatedDocumentCount().catch(() => 0),
    Booking.estimatedDocumentCount().catch(() => 0),
    User.estimatedDocumentCount().catch(() => 0),
  ])
  return buildHeartbeatPayload({
    copySlug: config.copySlug,
    version,
    commit,
    generatedAt: now,
    dbState: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    health: signals.map((signal) => ({ key: signal.key, state: signal.state, ok: signal.ok })),
    backupState: backup.state,
    backupAgeHours: backup.ageHours,
    migrationIds: migrations,
    counts: { cars, bookings, users },
  })
}

export type HeartbeatFetch = (url: string, init: {
  method: string
  headers: Record<string, string>
  body: string
  signal: AbortSignal
}) => Promise<{ status: number }>

export interface HeartbeatResult {
  sent: boolean
  reason?: 'disabled' | 'no-url' | 'error'
  status?: number
}

/**
 * Send one heartbeat IF the copy opted in. Off by default:
 * with the flag unset/false (the shipped state) this returns
 * { sent: false, reason: 'disabled' } without touching the
 * network - pinned by test.
 */
export const sendHeartbeat = async (
  config: FleetRegistryConfig = fleetRegistryConfig(),
  fetchFn?: HeartbeatFetch,
  payload?: HeartbeatPayload,
): Promise<HeartbeatResult> => {
  if (!config.enabled) {
    return { sent: false, reason: 'disabled' }
  }
  if (!config.url) {
    return { sent: false, reason: 'no-url' }
  }
  try {
    const body = JSON.stringify(payload ?? await collectHeartbeatPayload(config))
    const doFetch: HeartbeatFetch = fetchFn ?? (async (url, init) => {
      const response = await fetch(url, init)
      return { status: response.status }
    })
    const response = await doFetch(config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
      },
      body,
      signal: AbortSignal.timeout(10_000),
    })
    return { sent: response.status >= 200 && response.status < 300, status: response.status }
  } catch (err) {
    logger.error('[fleetRegistry] heartbeat send failed', err)
    return { sent: false, reason: 'error' }
  }
}

export const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000

/**
 * Started ONLY from index.ts. The timer exists but every tick
 * re-checks the opt-in flag, so a dark copy does no network
 * work at all; enabling is an env change + restart, which is
 * the deliberate consent gate until jyoti rules otherwise.
 */
export const startFleetHeartbeatScheduler = (): void => {
  const tick = createNonOverlappingTick(async () => {
    await sendHeartbeat()
  })
  const timer = setInterval(() => {
    void tick()
  }, HEARTBEAT_INTERVAL_MS)
  timer.unref()
}

/**
 * Support bundle redaction (shared shape with
 * scripts/support-bundle.mjs, which is standalone and cannot
 * import this module - keep the rules in sync).
 *
 * Config section: NAMES ONLY with set/unset - never values.
 * Log lines: secret-looking assignments, bearer tokens, URL
 * credentials and long token-like strings are replaced.
 */
const SECRET_ASSIGNMENT = /\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH)[A-Za-z0-9_]*)\s*[:=]\s*\S+/gi
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi
const GA_KEY = /\bga_live_[A-Za-z0-9_-]+\b/g
const WHSEC = /\bwhsec_[A-Za-z0-9_-]+\b/g

export const redactLogLine = (line: string): string => line
  // Bearer first: 'Authorization: Bearer <token>' would otherwise
  // match the assignment rule on 'Authorization: Bearer' and
  // leave the token behind.
  .replace(BEARER, 'Bearer [redacted]')
  .replace(SECRET_ASSIGNMENT, '$1=[redacted]')
  .replace(URL_CREDENTIALS, '$1[redacted]@')
  .replace(GA_KEY, 'ga_live_[redacted]')
  .replace(WHSEC, 'whsec_[redacted]')

export interface SupportBundleInput {
  generatedAt: Date
  version: string
  commit: string
  /** Config NAMES the copy knows about (e.g. from .env.example). */
  configNames: string[]
  /** Presence lookup - values are never read into the bundle. */
  isConfigSet: (name: string) => boolean
  logLines: string[]
  heartbeat?: HeartbeatPayload
}

export const buildSupportBundle = (input: SupportBundleInput) => ({
  generatedAt: input.generatedAt.toISOString(),
  version: input.version,
  commit: input.commit,
  config: [...new Set(input.configNames)]
    .sort()
    .map((name) => ({ name, set: input.isConfigSet(name) })),
  ...(input.heartbeat ? { heartbeat: input.heartbeat } : {}),
  logTail: input.logLines.map((line) => redactLogLine(line)),
})
