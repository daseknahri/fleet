import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SendMailOptions } from 'nodemailer'
import * as bookcarsTypes from ':bookcars-types'
import {
  CLIENT_PASSWORD_MIN_LENGTH,
  PRIVILEGED_PASSWORD_MIN_LENGTH,
  isCommonPassword,
  validatePassword,
} from '../src/utils/passwordPolicy'
import {
  createHealthWatchdog,
  HEALTH_ALERT_DEDUPE_MS,
  HEALTH_MISSING_BACKUP_GRACE_MS,
} from '../src/utils/healthWatchdog'
import type { HealthSignal } from '../src/utils/healthWatchdog'

/**
 * GA Round 33 lane (30 Dec 2026, base 8be36d86) - gap-hunt #1 + #4:
 *  #1 health watchdog: backup stale/missing, disk low and production
 *     mail catcher/missing mail a human (one mail per tick, once per
 *     state per 24 h, recovery mail, missing-backup grace).
 *  #4 password floor: clients 8+, Admin/Supplier/Staff 10+, common
 *     passwords refused on every set path, existing passwords and
 *     sign-in untouched.
 * Pure suite: watchdog deps are injected fakes, no DB writes, no mail
 * leaves the process. The API set paths are pinned by the companion
 * r33WatchPasswordPaths20261229.integration suite.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const MIN = 60 * 1000
const TICK = 15 * MIN
const t0 = new Date('2026-12-30T00:00:00.000Z')
const at = (ms: number) => new Date(t0.getTime() + ms)

const okSignals = (): HealthSignal[] => [
  { key: 'backup', state: 'ok', ok: true, detail: 'last verified backup 2h ago' },
  { key: 'disk', state: 'ok', ok: true, detail: 'all volumes above the free-space floor' },
  { key: 'mail', state: 'ok', ok: true, detail: 'mail delivers to real inboxes' },
]

const withSignal = (signal: HealthSignal): HealthSignal[] => okSignals()
  .map((entry) => (entry.key === signal.key ? signal : entry))

const makeWatchdog = (overrides: {
  recipient?: { email: string, userId?: string, source: 'env' | 'owner' | 'admin-env' } | null
  failSendTimes?: number
  enabled?: boolean
} = {}) => {
  const sent: SendMailOptions[] = []
  const inApp: Array<{ userId: string, message: string }> = []
  let signals = okSignals()
  let collectCalls = 0
  let sendAttempts = 0
  let recipient = overrides.recipient === undefined
    ? { email: 'owner@agency.example', userId: 'owner-id', source: 'owner' as const }
    : overrides.recipient
  const watchdog = createHealthWatchdog({
    collectSignals: async () => {
      collectCalls += 1
      return signals.map((signal) => ({ ...signal }))
    },
    sendMail: async (options) => {
      sendAttempts += 1
      if (overrides.failSendTimes && sendAttempts <= overrides.failSendTimes) {
        throw new Error('smtp down')
      }
      sent.push(options)
      return { messageId: 'r33-test' }
    },
    resolveRecipient: async () => recipient,
    notifyInApp: async (userId, message) => {
      inApp.push({ userId, message })
    },
    enabled: () => overrides.enabled !== false,
    websiteName: 'Gestion Auto',
    from: 'no-reply@agency.example',
  })
  return {
    watchdog,
    sent,
    inApp,
    setSignals: (next: HealthSignal[]) => {
      signals = next
    },
    setRecipient: (next: typeof recipient) => {
      recipient = next
    },
    collectCalls: () => collectCalls,
    sendAttempts: () => sendAttempts,
  }
}

describe('R33 #1 health watchdog alerting', () => {
  test('all ok never mails', async () => {
    const h = makeWatchdog()
    for (let i = 0; i < 4; i++) {
      const result = await h.watchdog.tick(at(i * TICK))
      expect(result.mailed).toBe(false)
      expect(result.alerts).toEqual([])
    }
    expect(h.sent).toHaveLength(0)
  })

  test('stale backup alerts once after 2 ticks, dedupes 24h, re-alerts after', async () => {
    const h = makeWatchdog()
    h.setSignals(withSignal({
      key: 'backup', state: 'stale', ok: false,
      detail: 'last verified backup 50h ago (limit 36h) - the backup job may have stopped',
    }))
    // First sight: persistence rule, no mail yet.
    expect((await h.watchdog.tick(at(0))).mailed).toBe(false)
    const alert = await h.watchdog.tick(at(TICK))
    expect(alert.mailed).toBe(true)
    expect(alert.alerts.map((s) => s.key)).toEqual(['backup'])
    expect(alert.recipientSource).toBe('owner')
    expect(h.sent).toHaveLength(1)
    expect(String(h.sent[0].to)).toBe('owner@agency.example')
    expect(String(h.sent[0].subject)).toContain('backup stale')
    expect(String(h.sent[0].text)).toContain('50h ago')
    expect(h.inApp).toHaveLength(1)
    expect(h.inApp[0].userId).toBe('owner-id')
    // Persistent within 24 h: no repeat.
    for (const offset of [2 * TICK, 6 * 60 * MIN, 23 * 60 * MIN]) {
      expect((await h.watchdog.tick(at(offset))).mailed).toBe(false)
    }
    expect(h.sent).toHaveLength(1)
    // Still broken after the dedupe window: one reminder.
    const reminder = await h.watchdog.tick(at(TICK + HEALTH_ALERT_DEDUPE_MS + TICK))
    expect(reminder.mailed).toBe(true)
    expect(h.sent).toHaveLength(2)
  })

  test('recovery mails once after 2 ok ticks; breaking again is a new incident', async () => {
    const h = makeWatchdog()
    const stale = withSignal({ key: 'backup', state: 'stale', ok: false, detail: 'stale detail' })
    h.setSignals(stale)
    await h.watchdog.tick(at(0))
    await h.watchdog.tick(at(TICK))
    expect(h.sent).toHaveLength(1)
    h.setSignals(okSignals())
    expect((await h.watchdog.tick(at(2 * TICK))).mailed).toBe(false)
    const recovery = await h.watchdog.tick(at(3 * TICK))
    expect(recovery.mailed).toBe(true)
    expect(recovery.recoveries.map((s) => s.key)).toEqual(['backup'])
    expect(String(h.sent[1].subject)).toContain('recovered')
    // No second recovery mail.
    expect((await h.watchdog.tick(at(4 * TICK))).mailed).toBe(false)
    // Breaks again well inside 24 h of the first alert: new incident.
    h.setSignals(stale)
    await h.watchdog.tick(at(5 * TICK))
    expect((await h.watchdog.tick(at(6 * TICK))).mailed).toBe(true)
    expect(h.sent).toHaveLength(3)
  })

  test('disk low + mail catcher in one tick send ONE mail listing both', async () => {
    const h = makeWatchdog()
    h.setSignals([
      { key: 'backup', state: 'ok', ok: true, detail: 'fresh' },
      { key: 'disk', state: 'low', ok: false, detail: 'cdn 4.2% free' },
      { key: 'mail', state: 'catcher', ok: false, detail: 'production mail state is catcher' },
    ])
    await h.watchdog.tick(at(0))
    const result = await h.watchdog.tick(at(TICK))
    expect(result.mailed).toBe(true)
    expect(result.alerts.map((s) => s.key).sort()).toEqual(['disk', 'mail'])
    expect(h.sent).toHaveLength(1)
    expect(String(h.sent[0].subject)).toContain('disk low')
    expect(String(h.sent[0].subject)).toContain('mail catcher')
    expect(String(h.sent[0].text)).toContain('cdn 4.2% free')
  })

  test('missing backup: 60-minute first-deploy grace, then one alert, daily dedupe', async () => {
    const h = makeWatchdog()
    h.setSignals(withSignal({
      key: 'backup', state: 'missing', ok: false,
      detail: 'no verified backup stamp - the backup job may never have run',
    }))
    for (const offset of [0, TICK, 2 * TICK, 3 * TICK]) {
      const result = await h.watchdog.tick(at(offset))
      expect(result.mailed).toBe(false)
      expect(result.signals[0].pendingGrace).toBe(true)
    }
    const alert = await h.watchdog.tick(at(HEALTH_MISSING_BACKUP_GRACE_MS))
    expect(alert.mailed).toBe(true)
    expect(String(h.sent[0].subject)).toContain('backup missing')
    expect((await h.watchdog.tick(at(HEALTH_MISSING_BACKUP_GRACE_MS + TICK))).mailed).toBe(false)
    expect(h.sent).toHaveLength(1)
  })

  test('missing backup that appears inside the grace never alerts', async () => {
    const h = makeWatchdog()
    h.setSignals(withSignal({ key: 'backup', state: 'missing', ok: false, detail: 'missing' }))
    await h.watchdog.tick(at(0))
    await h.watchdog.tick(at(TICK))
    h.setSignals(okSignals())
    await h.watchdog.tick(at(2 * TICK))
    await h.watchdog.tick(at(HEALTH_MISSING_BACKUP_GRACE_MS + TICK))
    expect(h.sent).toHaveLength(0)
  })

  test('state change while alerted is a new alert, not deduped', async () => {
    const h = makeWatchdog()
    h.setSignals(withSignal({ key: 'backup', state: 'stale', ok: false, detail: 'stale' }))
    await h.watchdog.tick(at(0))
    await h.watchdog.tick(at(TICK))
    expect(h.sent).toHaveLength(1)
    h.setSignals(withSignal({ key: 'backup', state: 'unknown', ok: false, detail: 'stamp broken' }))
    const result = await h.watchdog.tick(at(2 * TICK))
    expect(result.mailed).toBe(true)
    expect(String(h.sent[1].subject)).toContain('backup unknown')
  })

  test('flapping disk never reaches the persistence rule', async () => {
    const h = makeWatchdog()
    const low = withSignal({ key: 'disk', state: 'low', ok: false, detail: 'cdn 9% free' })
    for (let i = 0; i < 6; i++) {
      h.setSignals(i % 2 === 0 ? low : okSignals())
      expect((await h.watchdog.tick(at(i * TICK))).mailed).toBe(false)
    }
    expect(h.sent).toHaveLength(0)
  })

  test('send failure retries hourly, commits dedupe only on success', async () => {
    const h = makeWatchdog({ failSendTimes: 1 })
    h.setSignals(withSignal({ key: 'disk', state: 'low', ok: false, detail: 'cdn 3% free' }))
    await h.watchdog.tick(at(0))
    expect((await h.watchdog.tick(at(TICK))).mailed).toBe(false)
    expect(h.sendAttempts()).toBe(1)
    // Next tick inside the retry hour: no new attempt.
    expect((await h.watchdog.tick(at(2 * TICK))).mailed).toBe(false)
    expect(h.sendAttempts()).toBe(1)
    // After the hour: retry succeeds and dedupe starts from success.
    const retry = await h.watchdog.tick(at(TICK + 61 * MIN))
    expect(retry.mailed).toBe(true)
    expect(h.sendAttempts()).toBe(2)
    expect((await h.watchdog.tick(at(TICK + 76 * MIN))).mailed).toBe(false)
    expect(h.sent).toHaveLength(1)
  })

  test('no recipient: no mail, alert stays pending for a later recipient', async () => {
    const h = makeWatchdog({ recipient: null })
    h.setSignals(withSignal({ key: 'mail', state: 'missing', ok: false, detail: 'mail missing' }))
    await h.watchdog.tick(at(0))
    expect((await h.watchdog.tick(at(TICK))).mailed).toBe(false)
    expect(h.sent).toHaveLength(0)
    h.setRecipient({ email: 'alerts@agency.example', source: 'env' })
    const result = await h.watchdog.tick(at(TICK + 61 * MIN))
    expect(result.mailed).toBe(true)
    expect(result.recipientSource).toBe('env')
    expect(String(h.sent[0].to)).toBe('alerts@agency.example')
  })

  test('disabled watchdog does not even collect', async () => {
    const h = makeWatchdog({ enabled: false })
    h.setSignals(withSignal({ key: 'backup', state: 'stale', ok: false, detail: 'stale' }))
    const result = await h.watchdog.tick(at(0))
    expect(result.enabled).toBe(false)
    expect(h.collectCalls()).toBe(0)
    expect(h.sent).toHaveLength(0)
  })
})

describe('R33 #4 password floor policy', () => {
  test('client floor is 8, privileged floor is 10, unknown type fails strong', () => {
    expect(CLIENT_PASSWORD_MIN_LENGTH).toBe(8)
    expect(PRIVILEGED_PASSWORD_MIN_LENGTH).toBe(10)
    expect(validatePassword('Tr7!kQ9', bookcarsTypes.UserType.User).ok).toBe(false)
    expect(validatePassword('Tr7!kQ9z', bookcarsTypes.UserType.User).ok).toBe(true)
    for (const type of [bookcarsTypes.UserType.Admin, bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff]) {
      const weak = validatePassword('Tr7!kQ9z2', type)
      expect(weak.ok).toBe(false)
      expect(weak.message).toBe('Password must be at least 10 characters long')
      expect(validatePassword('Tr7!kQ9z2x', type).ok).toBe(true)
    }
    expect(validatePassword('Tr7!kQ9z2', undefined).ok).toBe(false)
    expect(validatePassword(undefined, bookcarsTypes.UserType.User).ok).toBe(false)
    expect(validatePassword(12345678, bookcarsTypes.UserType.User).ok).toBe(false)
  })

  test('common passwords refused on every path, incl. leet / suffix variants', () => {
    const common = [
      'password123', 'Password2024!', 'p@ssw0rd123', 'qwerty123',
      'azerty2024', '12345678', '123456789', 'aaaaaaaaaa',
      'abcdefgh', '98765432', 'maroc1234', 'gestionauto1',
      'welcome123', 'admin12345', 'letmein123', 'changeme1',
    ]
    for (const password of common) {
      expect(isCommonPassword(password)).toBe(true)
      expect(validatePassword(password, bookcarsTypes.UserType.User).reason).toBe('too-common')
      expect(validatePassword(password, bookcarsTypes.UserType.Staff).ok).toBe(false)
    }
  })

  test('passphrases and ordinary strong passwords pass', () => {
    for (const password of [
      'correct horse battery staple',
      'Tangier-sunrise-42',
      'StaffPass123',
      'ClientPass123',
      'my-agency-2026-rentals',
    ]) {
      expect(validatePassword(password, bookcarsTypes.UserType.Staff).ok).toBe(true)
    }
    // 9 chars: passes the client floor, not the staff floor.
    expect(validatePassword('Secret123', bookcarsTypes.UserType.User).ok).toBe(true)
    expect(validatePassword('Secret123', bookcarsTypes.UserType.Staff).ok).toBe(false)
  })

  test('bcrypt 72-byte ceiling is refused instead of silently truncated', () => {
    expect(validatePassword('x'.repeat(72), bookcarsTypes.UserType.User).reason).toBe('too-common')
    const pattern = 'aB3!'.repeat(18)
    expect(pattern).toHaveLength(72)
    expect(validatePassword(pattern, bookcarsTypes.UserType.User).ok).toBe(true)
    expect(validatePassword(`${pattern}z`, bookcarsTypes.UserType.User).reason).toBe('too-long')
  })
})

describe('R33 wiring pins', () => {
  test('every password-set path goes through validatePassword, no 6-char rule left', () => {
    const userController = read('backend/src/controllers/userController.ts')
    const membership = read('backend/src/controllers/agencyMembershipController.ts')
    // signup, operator-create, activate, change, forced x2
    expect(userController.match(/validatePassword\(/g)?.length).toBeGreaterThanOrEqual(6)
    expect(membership).toContain('validatePassword(body.password, bookcarsTypes.UserType.Staff)')
    for (const src of [userController, membership]) {
      expect(src).not.toContain('password.length < 6')
      expect(src).not.toContain('newPassword.length < 6')
      expect(src).not.toContain('at least 6 characters')
    }
    // Sign-in never consults the policy: existing passwords keep working.
    const signin = userController.slice(userController.indexOf('export const signin'))
    expect(signin.slice(0, signin.indexOf('export const', 10))).not.toContain('validatePassword')
  })

  test('watchdog rides the sweeper tick and /health shares its collectors', () => {
    const sweeper = read('backend/src/utils/checkoutSweeper.ts')
    expect(sweeper).toContain('runHealthWatchdogTick(now)')
    expect(sweeper).toContain('healthAlerts')
    const health = read('backend/src/routes/healthRoutes.ts')
    expect(health).toContain('collectBackupHealthState()')
    expect(health).toContain('diskHealthTargets()')
  })

  test('recipient env is wired through env, compose, provision and example', () => {
    expect(read('backend/src/config/env.config.ts')).toContain('BC_HEALTH_ALERT_EMAIL')
    expect(read('docker-compose.prod.yml')).toContain('BC_HEALTH_ALERT_EMAIL: ${BC_HEALTH_ALERT_EMAIL:-}')
    expect(read('scripts/provision-client.mjs')).toContain('BC_HEALTH_ALERT_EMAIL=')
    expect(read('backend/.env.example')).toContain('BC_HEALTH_ALERT_EMAIL=')
  })

  test('UI floors match the backend and sign-in is never gated', () => {
    expect(read('admin/src/config/env.config.ts')).toContain('PASSWORD_MIN_LENGTH: 10')
    expect(read('frontend/src/config/env.config.ts')).toContain('PASSWORD_MIN_LENGTH: 8')
    for (const app of ['admin', 'frontend']) {
      expect(read(`${app}/src/models/SignInForm.ts`)).toContain('min(1,')
      expect(read(`${app}/src/models/ChangePasswordForm.ts`)).toContain('currentPassword: z.string().min(1,')
      expect(read(`${app}/src/lang/common.ts`)).not.toContain('at least 6 characters')
    }
  })
})
