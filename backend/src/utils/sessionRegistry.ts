import type { Request } from 'express'
import * as env from '../config/env.config'
import * as authHelper from './authHelper'
import * as logger from './logger'
import { tFor } from '../lang/i18n'
import User from '../models/User'
import UserSession from '../models/UserSession'
import RevokedSession from '../models/RevokedSession'
import Notification from '../models/Notification'
import NotificationCounter from '../models/NotificationCounter'
import * as mailHelper from './mailHelper'
import { emailParagraphAttrs, escapeHtml } from './emailHtml'
import { twoFactorEligible } from './twoFactor'

/**
 * R34 (gap-hunt #5) - session visibility + per-device revocation.
 *
 * Sign-in stamps User.lastLoginAt and writes one UserSession
 * registry row keyed by the JWT sid. Listing/revoking reads that
 * registry; revoking writes the existing RevokedSession denylist
 * (authJwt refuses the sid on the very next request) and drops the
 * registry row. Nothing here changes token lifetimes: stay-connected
 * stays capped at 30 days, normal sessions keep JWT_EXPIRE_AT.
 */

// lastSeenAt is refreshed at most once per this window per session,
// tracked in-process so verifyToken does not write on every request.
export const SESSION_LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000
const lastTouchBySid = new Map<string, number>()

/**
 * Coarse device label from a user agent: browser family + OS family.
 * Deliberately not a fingerprint - no version numbers, no device model.
 */
export const deviceLabelFromUserAgent = (userAgent?: string | null): string => {
  const ua = (userAgent || '').trim()
  if (!ua) {
    return 'Unknown device'
  }
  let browser = 'Browser'
  if (/Edg\//.test(ua)) {
    browser = 'Edge'
  } else if (/OPR\/|Opera/.test(ua)) {
    browser = 'Opera'
  } else if (/Firefox\//.test(ua)) {
    browser = 'Firefox'
  } else if (/Chrome\//.test(ua)) {
    browser = 'Chrome'
  } else if (/Safari\//.test(ua)) {
    browser = 'Safari'
  } else if (/okhttp|Expo|ReactNative/i.test(ua)) {
    browser = 'Mobile app'
  }

  let os = ''
  if (/Android/.test(ua)) {
    os = 'Android'
  } else if (/iPhone|iPad|iPod/.test(ua)) {
    os = 'iOS'
  } else if (/Windows/.test(ua)) {
    os = 'Windows'
  } else if (/Macintosh|Mac OS/.test(ua)) {
    os = 'macOS'
  } else if (/Linux/.test(ua)) {
    os = 'Linux'
  }

  return os ? `${browser} on ${os}` : browser
}

export const sessionExpireAt = (stayConnected?: boolean): Date => new Date(
  Date.now() + (stayConnected ? authHelper.STAY_CONNECTED_JWT_EXPIRE_SECONDS : env.JWT_EXPIRE_AT) * 1000,
)

/**
 * R35 (gap-hunt #11) - new-device notice. The holder of a
 * money-moving account (Admin/Supplier/Staff) is told once per
 * coarse device label they have never signed in from before:
 * in-app notification + counter (admin header badge) and an email
 * when email notifications are on and SMTP is configured.
 * Best-effort: a notice failure never fails the sign-in.
 */
const notifyNewDevice = async (
  user: {
    _id: unknown
    email?: string
    fullName?: string
    language?: string
    enableEmailNotifications?: boolean
  },
  deviceLabel: string,
): Promise<void> => {
  const locale = user.language || env.DEFAULT_LANGUAGE
  const message = `${tFor(locale, 'NEW_DEVICE_SIGNIN_NOTIFICATION')} ${deviceLabel}. ${tFor(locale, 'NEW_DEVICE_SIGNIN_ADVICE')}`
  try {
    await new Notification({
      user: user._id as never,
      message,
      subjectType: 'new-device-signin',
      subjectId: deviceLabel,
    }).save()
    await NotificationCounter.findOneAndUpdate(
      { user: user._id as never },
      { $inc: { count: 1 } },
      { upsert: true, new: true },
    )
  } catch (err) {
    logger.error('[session] New-device in-app notice failed', err)
  }
  if (user.enableEmailNotifications !== false && user.email && env.SMTP_FROM) {
    try {
      await mailHelper.sendMail({
        from: env.SMTP_FROM,
        to: user.email,
        subject: tFor(locale, 'NEW_DEVICE_SIGNIN_SUBJECT'),
        html: `<p ${emailParagraphAttrs(locale)}>${tFor(locale, 'HELLO')}${escapeHtml(user.fullName || '')},<br><br>${escapeHtml(message)}<br><br>${escapeHtml(env.ADMIN_HOST)}<br><br>${tFor(locale, 'REGARDS')}<br></p>`,
      })
    } catch (err) {
      logger.error('[session] New-device email notice failed', err)
    }
  }
}

export interface RecordLoginResult {
  deviceLabel: string
  /** True when this label was never seen for the account before. */
  newDevice: boolean
  /** True when a new-device notice was sent for this sign-in. */
  notified: boolean
}

/**
 * Record a fresh sign-in: last-login stamp + registry row.
 * Best-effort by design (same shape as the sign-in throttle reset):
 * a registry write failure is logged and must not fail a legitimate
 * sign-in; the token itself is already valid either way.
 *
 * R35 (gap-hunt #11): also tracks the coarse device labels seen for
 * the account (persisted on the user, seeded from the live session
 * registry for pre-R35 accounts). A sign-in from a label never seen
 * before notifies the holder once - except the first-ever sign-in,
 * which seeds the list silently.
 */
export const recordLoginSession = async (
  req: Request,
  userId: string,
  sid: string,
  tokenVersion: number,
  stayConnected?: boolean,
): Promise<RecordLoginResult> => {
  const now = new Date()
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 256)
  const ip = String(req.ip || req.socket?.remoteAddress || '').slice(0, 64)
  const deviceLabel = deviceLabelFromUserAgent(userAgent)
  const result: RecordLoginResult = { deviceLabel, newDevice: false, notified: false }
  try {
    // Decide known-vs-new BEFORE writing this session, from the
    // persisted label list plus any live registry row with the
    // same label (pre-R35 accounts have registry rows but no list).
    const holder = await User.findById(userId)
      .select('_id email fullName language enableEmailNotifications type lastLoginAt knownDeviceLabels')
      .lean()
    const knownLabels = new Set(
      (holder?.knownDeviceLabels ?? []).map((entry) => entry.label),
    )
    let known = knownLabels.has(deviceLabel)
    if (!known && holder) {
      known = !!(await UserSession.exists({ user: userId, deviceLabel }))
    }
    const firstEverSignIn = !!holder && !holder.lastLoginAt && knownLabels.size === 0
      && !(await UserSession.exists({ user: userId }))
    result.newDevice = !!holder && !known && !firstEverSignIn

    await UserSession.updateOne(
      { sid },
      {
        $setOnInsert: {
          sid,
          user: userId,
          tokenVersion,
          deviceLabel,
          ...(userAgent ? { userAgent } : {}),
          ...(ip ? { ip } : {}),
          lastSeenAt: now,
          expireAt: sessionExpireAt(stayConnected),
        },
      },
      { upsert: true },
    )

    // Stamp last-login and remember the label (bounded: coarse
    // labels are a small closed set, the cap only guards abuse).
    const labels = (holder?.knownDeviceLabels ?? [])
      .filter((entry) => entry.label !== deviceLabel)
      .slice(-19)
    labels.push({
      label: deviceLabel,
      firstSeenAt: (holder?.knownDeviceLabels ?? [])
        .find((entry) => entry.label === deviceLabel)?.firstSeenAt ?? now,
      lastSeenAt: now,
    })
    await User.updateOne(
      { _id: userId },
      { $set: { lastLoginAt: now, knownDeviceLabels: labels } },
    )
    lastTouchBySid.set(sid, now.getTime())

    if (result.newDevice && holder && twoFactorEligible(holder.type)) {
      await notifyNewDevice(holder, deviceLabel)
      result.notified = true
    }
  } catch (err) {
    logger.error('[session] Failed to record login session', err)
  }
  return result
}

/**
 * Refresh lastSeenAt, throttled in-process. Fire-and-forget from
 * verifyToken; the conditional update keeps concurrent processes
 * from writing more than once per window either.
 */
export const touchSession = (sid?: string): void => {
  if (!sid) {
    return
  }
  const now = Date.now()
  const last = lastTouchBySid.get(sid)
  if (last && now - last < SESSION_LAST_SEEN_THROTTLE_MS) {
    return
  }
  lastTouchBySid.set(sid, now)
  if (lastTouchBySid.size > 5000) {
    for (const [key, value] of lastTouchBySid) {
      if (now - value >= SESSION_LAST_SEEN_THROTTLE_MS) {
        lastTouchBySid.delete(key)
      }
    }
  }
  UserSession.updateOne(
    { sid, lastSeenAt: { $lt: new Date(now - SESSION_LAST_SEEN_THROTTLE_MS) } },
    { $set: { lastSeenAt: new Date(now) } },
  ).catch((err) => {
    logger.info('[session] lastSeenAt refresh skipped', err)
  })
}

/** Drop the registry row for a session (sign-out path). */
export const forgetSession = async (sid: string): Promise<void> => {
  lastTouchBySid.delete(sid)
  await UserSession.deleteOne({ sid })
}

export type RevocableSessionRow = {
  sid: string
  expireAt: Date
}

/**
 * Revoke registry rows: denylist each sid until its token would
 * have expired anyway, then drop the registry rows. Returns the
 * number of sessions revoked.
 */
export const revokeSessionRows = async (
  rows: RevocableSessionRow[],
  userId: string,
): Promise<number> => {
  if (rows.length === 0) {
    return 0
  }
  await RevokedSession.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { sid: row.sid },
        update: {
          $setOnInsert: { sid: row.sid, user: userId, expireAt: row.expireAt },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  )
  await UserSession.deleteMany({ sid: { $in: rows.map((row) => row.sid) } })
  for (const row of rows) {
    lastTouchBySid.delete(row.sid)
  }
  return rows.length
}

/**
 * R35 (gap-hunt #1) - revoke every live session of an account
 * (two-factor enable/disable). Callers also bump tokenVersion, so
 * even pre-registry tokens die; this drops the registry rows and
 * denylists their sids so the session list is truthful at once.
 */
export const revokeAllSessions = async (userId: string): Promise<number> => {
  const rows = await UserSession.find({ user: userId })
    .select('sid expireAt')
    .lean()
  return revokeSessionRows(
    rows.map((row) => ({ sid: row.sid, expireAt: row.expireAt })),
    userId,
  )
}
