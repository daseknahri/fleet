import type { Request } from 'express'
import * as env from '../config/env.config'
import * as authHelper from './authHelper'
import * as logger from './logger'
import User from '../models/User'
import UserSession from '../models/UserSession'
import RevokedSession from '../models/RevokedSession'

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
 * Record a fresh sign-in: last-login stamp + registry row.
 * Best-effort by design (same shape as the sign-in throttle reset):
 * a registry write failure is logged and must not fail a legitimate
 * sign-in; the token itself is already valid either way.
 */
export const recordLoginSession = async (
  req: Request,
  userId: string,
  sid: string,
  tokenVersion: number,
  stayConnected?: boolean,
): Promise<void> => {
  const now = new Date()
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 256)
  const ip = String(req.ip || req.socket?.remoteAddress || '').slice(0, 64)
  try {
    await UserSession.updateOne(
      { sid },
      {
        $setOnInsert: {
          sid,
          user: userId,
          tokenVersion,
          deviceLabel: deviceLabelFromUserAgent(userAgent),
          ...(userAgent ? { userAgent } : {}),
          ...(ip ? { ip } : {}),
          lastSeenAt: now,
          expireAt: sessionExpireAt(stayConnected),
        },
      },
      { upsert: true },
    )
    await User.updateOne({ _id: userId }, { $set: { lastLoginAt: now } })
    lastTouchBySid.set(sid, now.getTime())
  } catch (err) {
    logger.error('[session] Failed to record login session', err)
  }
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
