import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { SendMailOptions } from 'nodemailer'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import User from '../models/User'
import Notification from '../models/Notification'
import NotificationCounter from '../models/NotificationCounter'
import * as logger from './logger'
import * as mailHelper from './mailHelper'
import { evaluateBackupHealth, parseBackupMaxAgeHours } from './backupHealth'
import type { BackupHealth } from './backupHealth'
import { collectDiskHealth } from './diskHealth'
import { escapeHtml } from './emailHtml'
import { isValidEmail } from './helper'
import { isSeedSupplier } from './seedGuard'

/**
 * R33 (gap-hunt #1) - health watchdog: /health already knew when the
 * backup went stale, the disk filled or production mail fell back to
 * the catcher, but nothing ever told a human. Those three states
 * deliberately do not flip the HTTP status (a first deploy must
 * start), so even an uptime pinger saw green while the nightly backup
 * job silently died - the failure discovered at restore time.
 *
 * This watchdog rides the existing 15-minute checkout-sweeper tick
 * (no new service, no new timer) and evaluates the SAME three states
 * /health reports, through the same collectors below, so the alert
 * and the endpoint can never disagree.
 *
 * Alerting rules (operator-shaped, anti-spam):
 * - A state must be non-ok on 2 consecutive ticks before it alerts:
 *   a disk that fills during the backup dump and frees after it, or
 *   a crash-looping backend, never mails anyone.
 * - One mail per tick at most, listing every alerting / recovering
 *   signal. The same signal+state re-alerts at most once per 24 h
 *   while it stays broken; a state change (stale -> missing) is a
 *   new alert, and breaking again after a recovery is a new incident.
 * - Recovery mails once, after 2 consecutive ok ticks, only for a
 *   signal that actually alerted.
 * - A missing backup stamp gets a 60-minute grace from first sight:
 *   a first deploy (backup job not scheduled yet) does not spam,
 *   but a copy that never gets a backup does get told, then daily.
 * - Recipient: BC_HEALTH_ALERT_EMAIL when set, else the agency
 *   owner (oldest active Supplier with an email, seed excluded),
 *   else BC_ADMIN_EMAIL. The alert also lands as an in-app
 *   notification for that account and as a structured error log
 *   line, because the mail-catcher case cannot deliver its own
 *   alert mail to a real inbox - the log / in-app copy is the one
 *   that survives mail death.
 * - Enabled in production by default; BC_HEALTH_WATCHDOG=off
 *   disables, =on forces it on outside production (staging).
 *   Dev/test mailpit + missing stamps stay silent by default.
 *
 * Dedupe state is in-memory per process: a restart re-alerts a
 * still-broken state once (after the 2-tick persistence rule),
 * which is the desired deploy-time signal, not a flood.
 */

export const HEALTH_ALERT_DEDUPE_MS = 24 * 60 * 60 * 1000
export const HEALTH_MISSING_BACKUP_GRACE_MS = 60 * 60 * 1000
export const HEALTH_REQUIRED_CONSECUTIVE_TICKS = 2
export const HEALTH_SEND_RETRY_MS = 60 * 60 * 1000

export type HealthSignalKey = 'backup' | 'disk' | 'mail'

export interface HealthSignal {
  key: HealthSignalKey
  state: string
  ok: boolean
  detail: string
  /** Missing-backup grace still running: neither alert nor recovery. */
  pendingGrace?: boolean
}

/**
 * Backup truth, shared with /health: BC_BACKUP_LAST_AT env stamp, or
 * the BC_BACKUP_STAMP_FILE the backup job writes on a shared volume
 * when the env stamp is empty (scheduled backups visible without a
 * redeploy).
 */
export const collectBackupHealthState = async (now: Date = new Date()): Promise<BackupHealth> => {
  let raw = (process.env.BC_BACKUP_LAST_AT || env.BACKUP_LAST_AT || '').trim()
  if (!raw && env.BACKUP_STAMP_FILE) {
    try {
      raw = (await readFile(env.BACKUP_STAMP_FILE, 'utf8')).trim()
    } catch {
      raw = ''
    }
  }
  return evaluateBackupHealth(raw, now, env.BACKUP_MAX_AGE_HOURS)
}

/** Disk volumes /health reports: labels only, never host paths. */
export const diskHealthTargets = (): Array<{ label: string, path: string }> => [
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
]

export const collectHealthSignals = async (now: Date = new Date()): Promise<HealthSignal[]> => {
  const backup = await collectBackupHealthState(now)
  const disk = await collectDiskHealth(diskHealthTargets())
  const mailState = env.MAIL_HEALTH.state
  const backupLimit = parseBackupMaxAgeHours(env.BACKUP_MAX_AGE_HOURS)
  const diskDetail = disk.volumes
    .filter((volume) => volume.state !== 'ok')
    .map((volume) => (volume.state === 'low'
      ? `${volume.label} ${volume.freePct}% free`
      : `${volume.label} free space unknown`))
    .join(', ')
  return [
    {
      key: 'backup',
      state: backup.state,
      ok: backup.state === 'ok',
      detail: backup.state === 'ok'
        ? `last verified backup ${backup.ageHours}h ago`
        : backup.state === 'stale'
          ? `last verified backup ${backup.ageHours}h ago (limit ${backupLimit}h) - the backup job may have stopped`
          : backup.state === 'missing'
            ? 'no verified backup stamp - the backup job may never have run'
            : 'backup stamp is unparsable or in the future - the backup job or its clock is broken',
    },
    {
      key: 'disk',
      state: disk.state,
      ok: disk.state === 'ok',
      detail: disk.state === 'ok' ? 'all volumes above the free-space floor' : diskDetail,
    },
    {
      key: 'mail',
      state: mailState,
      ok: mailState === 'ok',
      detail: mailState === 'ok'
        ? 'mail delivers to real inboxes'
        : `production mail state is ${mailState} - password-reset and activation mail is not delivered to real inboxes`,
    },
  ]
}

export interface HealthAlertRecipient {
  email: string
  userId?: string
  source: 'env' | 'owner' | 'admin-env'
}

export interface HealthWatchdogDeps {
  collectSignals: (now: Date) => Promise<HealthSignal[]>
  sendMail: (options: SendMailOptions) => Promise<unknown>
  resolveRecipient: () => Promise<HealthAlertRecipient | null>
  notifyInApp?: (userId: string, message: string) => Promise<void>
  enabled?: () => boolean
  websiteName?: string
  from?: string
}

export interface HealthWatchdogResult {
  enabled: boolean
  signals: HealthSignal[]
  alerts: HealthSignal[]
  recoveries: HealthSignal[]
  mailed: boolean
  recipientSource?: string
}

interface SignalWatchState {
  consecutiveNonOk: number
  consecutiveOk: number
  alertedState: string | null
  lastAlertAt: number | null
  lastAttemptAt: number | null
  firstMissingAt: number | null
}

const freshWatchState = (): SignalWatchState => ({
  consecutiveNonOk: 0,
  consecutiveOk: 0,
  alertedState: null,
  lastAlertAt: null,
  lastAttemptAt: null,
  firstMissingAt: null,
})

const signalLine = (signal: HealthSignal): string => `${signal.key} ${signal.state}: ${signal.detail}`

export const createHealthWatchdog = (deps: HealthWatchdogDeps) => {
  const watch = new Map<HealthSignalKey, SignalWatchState>()
  const stateFor = (key: HealthSignalKey): SignalWatchState => {
    let entry = watch.get(key)
    if (!entry) {
      entry = freshWatchState()
      watch.set(key, entry)
    }
    return entry
  }

  const tick = async (now: Date = new Date()): Promise<HealthWatchdogResult> => {
    const enabled = deps.enabled ? deps.enabled() : true
    if (!enabled) {
      return { enabled: false, signals: [], alerts: [], recoveries: [], mailed: false }
    }
    const signals = await deps.collectSignals(now)
    const nowMs = now.getTime()
    const alerts: HealthSignal[] = []
    const recoveries: HealthSignal[] = []

    for (const signal of signals) {
      const entry = stateFor(signal.key)
      if (signal.key === 'backup' && signal.state !== 'missing') {
        entry.firstMissingAt = null
      }
      if (signal.ok) {
        entry.consecutiveOk += 1
        entry.consecutiveNonOk = 0
        if (entry.alertedState !== null && entry.consecutiveOk >= HEALTH_REQUIRED_CONSECUTIVE_TICKS) {
          recoveries.push(signal)
        }
        continue
      }
      // Missing-backup grace: first deploy must not spam, but the
      // clock starts at first sight and the alert lands once the
      // stamp is still missing an hour later (then daily).
      if (signal.key === 'backup' && signal.state === 'missing') {
        if (entry.firstMissingAt === null) {
          entry.firstMissingAt = nowMs
        }
        if (nowMs - entry.firstMissingAt < HEALTH_MISSING_BACKUP_GRACE_MS) {
          signal.pendingGrace = true
          entry.consecutiveNonOk += 1
          entry.consecutiveOk = 0
          continue
        }
      }
      entry.consecutiveNonOk += 1
      entry.consecutiveOk = 0
      const deduped = entry.alertedState === signal.state
        && entry.lastAlertAt !== null
        && nowMs - entry.lastAlertAt < HEALTH_ALERT_DEDUPE_MS
      if (entry.consecutiveNonOk >= HEALTH_REQUIRED_CONSECUTIVE_TICKS && !deduped) {
        alerts.push(signal)
      }
    }

    if (alerts.length === 0 && recoveries.length === 0) {
      return { enabled: true, signals, alerts, recoveries, mailed: false }
    }

    // Send-failure throttle: a broken SMTP must not be retried (and
    // logged) every 15 minutes; the pending alert retries hourly
    // and is only committed once a mail actually goes out.
    const throttled = [...alerts, ...recoveries].some((signal) => {
      const entry = stateFor(signal.key)
      return entry.lastAttemptAt !== null && nowMs - entry.lastAttemptAt < HEALTH_SEND_RETRY_MS
    })
    if (throttled) {
      return { enabled: true, signals, alerts: [], recoveries: [], mailed: false }
    }
    for (const signal of [...alerts, ...recoveries]) {
      stateFor(signal.key).lastAttemptAt = nowMs
    }

    const recipient = await deps.resolveRecipient()
    if (!recipient) {
      logger.error(
        '[healthWatchdog] ALERT with no recipient (set BC_HEALTH_ALERT_EMAIL): '
        + [...alerts, ...recoveries].map(signalLine).join('; '),
      )
      return { enabled: true, signals, alerts: [], recoveries: [], mailed: false }
    }

    const website = deps.websiteName || env.WEBSITE_NAME
    const subjectParts = [
      ...alerts.map((signal) => `${signal.key} ${signal.state}`),
      ...recoveries.map((signal) => `${signal.key} recovered`),
    ]
    const subject = `[${website}] Health ${alerts.length > 0 ? 'alert' : 'recovered'}: ${subjectParts.join(', ')}`
    const lines = [
      ...alerts.map((signal) => `ALERT ${signalLine(signal)}`),
      ...recoveries.map((signal) => `RECOVERED ${signal.key} is ok again (${signal.detail})`),
    ]
    const text = [
      `${website} health watchdog`,
      '',
      ...lines,
      '',
      'Check GET /health for the live state. Backup/disk/mail states do not flip the HTTP status, which is why this mail exists.',
      'Alerts repeat at most once per state per 24h while broken; a recovery mail follows the fix.',
    ].join('\n')
    const html = `<p>${escapeHtml(website)} health watchdog</p>`
      + lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')
      + '<p>Check GET /health for the live state. Alerts repeat at most once per state per 24h while broken; a recovery mail follows the fix.</p>'

    try {
      await deps.sendMail({
        from: deps.from || env.SMTP_FROM,
        to: recipient.email,
        subject,
        text,
        html,
      })
    } catch (err) {
      logger.error('[healthWatchdog] alert mail failed; will retry within the hour', err)
      return { enabled: true, signals, alerts: [], recoveries: [], mailed: false, recipientSource: recipient.source }
    }

    // Commit only after the mail went out. Clearing lastAttemptAt on
    // success keeps the hourly throttle for failed attempts only: a
    // recovery or state-change mail must not wait on the alert mail
    // that preceded it.
    for (const signal of alerts) {
      const entry = stateFor(signal.key)
      entry.alertedState = signal.state
      entry.lastAlertAt = nowMs
      entry.lastAttemptAt = null
    }
    for (const signal of recoveries) {
      const entry = stateFor(signal.key)
      entry.alertedState = null
      entry.lastAlertAt = null
      entry.lastAttemptAt = null
    }
    if (alerts.length > 0) {
      logger.error(`[healthWatchdog] ALERT ${alerts.map(signalLine).join('; ')}`)
    }
    if (recoveries.length > 0) {
      logger.info(`[healthWatchdog] RECOVERED ${recoveries.map((signal) => signal.key).join(', ')}`)
    }
    if (recipient.userId && deps.notifyInApp) {
      try {
        await deps.notifyInApp(recipient.userId, `${subject} - ${lines.join('; ')}`)
      } catch (err) {
        logger.error('[healthWatchdog] in-app health notification failed', err)
      }
    }
    return {
      enabled: true,
      signals,
      alerts,
      recoveries,
      mailed: true,
      recipientSource: recipient.source,
    }
  }

  return {
    tick,
    reset: (): void => watch.clear(),
  }
}

const userIdForEmail = async (email: string): Promise<string | undefined> => {
  const user = await User.findOne({ email }).select('_id').lean()
  return user ? String(user._id) : undefined
}

/**
 * Recipient order: BC_HEALTH_ALERT_EMAIL, else the agency owner
 * (oldest active Supplier with a real email, seed supplier excluded),
 * else BC_ADMIN_EMAIL. An invalid env value warns and falls through
 * - it must never silently swallow the alert.
 */
export const resolveHealthAlertRecipient = async (): Promise<HealthAlertRecipient | null> => {
  const configured = (env.HEALTH_ALERT_EMAIL || '').trim().toLowerCase()
  if (configured) {
    if (isValidEmail(configured)) {
      return { email: configured, userId: await userIdForEmail(configured), source: 'env' }
    }
    logger.warn('[healthWatchdog] BC_HEALTH_ALERT_EMAIL is not a valid email; falling back to the agency owner / admin email')
  }
  const suppliers = await User.find({
    type: bookcarsTypes.UserType.Supplier,
    active: { $ne: false },
    blacklisted: { $ne: true },
    deletedAt: null,
    email: { $exists: true, $nin: [null, ''] },
  }).select('_id email fullName').sort({ createdAt: 1, _id: 1 }).lean()
  const owner = suppliers.find((supplier) => supplier.email
    && isValidEmail(supplier.email)
    && !isSeedSupplier(supplier.fullName))
  if (owner?.email) {
    return { email: owner.email, userId: String(owner._id), source: 'owner' }
  }
  const adminEmail = (env.ADMIN_EMAIL || '').trim().toLowerCase()
  if (isValidEmail(adminEmail)) {
    return { email: adminEmail, userId: await userIdForEmail(adminEmail), source: 'admin-env' }
  }
  return null
}

const notifyInApp = async (userId: string, message: string): Promise<void> => {
  await new Notification({ user: userId, message }).save()
  try {
    await NotificationCounter.findOneAndUpdate(
      { user: userId },
      { $inc: { count: 1 } },
      { upsert: true },
    )
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      await NotificationCounter.updateOne({ user: userId }, { $inc: { count: 1 } })
      return
    }
    throw err
  }
}

export const healthWatchdogEnabled = (): boolean => {
  const mode = (env.HEALTH_WATCHDOG || '').trim().toLowerCase()
  if (mode === 'off') {
    return false
  }
  if (mode === 'on') {
    return true
  }
  return process.env.NODE_ENV === 'production'
}

const watchdog = createHealthWatchdog({
  collectSignals: collectHealthSignals,
  sendMail: (options) => mailHelper.sendMail(options),
  resolveRecipient: resolveHealthAlertRecipient,
  notifyInApp,
  enabled: healthWatchdogEnabled,
})

/** One watchdog evaluation; rides the checkout-sweeper tick. */
export const runHealthWatchdogTick = (now: Date = new Date()): Promise<HealthWatchdogResult> => watchdog.tick(now)

export const resetHealthWatchdogForTests = (): void => watchdog.reset()
