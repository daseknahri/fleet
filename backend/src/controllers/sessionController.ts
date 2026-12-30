import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import { sendCaughtError } from '../utils/httpError'
import { tForRequest } from '../utils/apiError'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import User from '../models/User'
import UserSession from '../models/UserSession'
import RevokedSession from '../models/RevokedSession'
import AgencyMembership from '../models/AgencyMembership'
import { revokeSessionRows } from '../utils/sessionRegistry'

/**
 * R34 (gap-hunt #5) - active-session list + per-device revocation.
 *
 * Who may see/revoke whose sessions:
 * - anyone: their own (own-account "sign out everywhere" is
 *   revoke-others, which keeps the presented session alive);
 * - the agency Owner (Supplier account): staff of their own agency;
 * - a Manager: staff of the agency their membership belongs to
 *   (req.agency is resolved by verifyToken, never from the body);
 * - the platform Admin: any account.
 * Staff below Manager, customers, and cross-agency callers get 403
 * for anyone but themselves. Revoking writes the RevokedSession
 * denylist, so the revoked token is refused on its next request;
 * no password change or deactivation is needed for a lost phone.
 */

type SessionTarget = {
  _id: string
  type?: bookcarsTypes.UserType
  tokenVersion?: number
  lastLoginAt?: Date
  self: boolean
}

const resolveTarget = async (req: Request, res: Response): Promise<SessionTarget | null> => {
  const actor = req.user
  if (!actor) {
    res.status(401).send({ message: 'Unauthorized!' })
    return null
  }

  const targetId = req.params.userId
  if (!targetId || !helper.isValidObjectId(targetId)) {
    res.status(400).send({ message: 'userId is not valid' })
    return null
  }

  const target = await User.findById(targetId)
    .select('_id type tokenVersion lastLoginAt')
    .lean()
  if (!target) {
    res.status(404).send({ message: 'User not found' })
    return null
  }

  const base = {
    _id: target._id.toString(),
    type: target.type as bookcarsTypes.UserType | undefined,
    tokenVersion: target.tokenVersion,
    lastLoginAt: target.lastLoginAt,
  }

  if (actor._id === base._id) {
    return { ...base, self: true }
  }
  if (actor.type === bookcarsTypes.UserType.Admin) {
    return { ...base, self: false }
  }

  // Owner/Manager over staff of their own agency only. The agency
  // is the caller's own account (Owner) or their verified
  // membership (Manager) - a supplier id in the request is never
  // trusted here.
  const supplierId = actor.type === bookcarsTypes.UserType.Supplier
    ? actor._id
    : (actor.type === bookcarsTypes.UserType.Staff
      && req.agency?.role === bookcarsTypes.AgencyRole.Manager
      ? req.agency.supplierId
      : null)

  if (!supplierId || base.type !== bookcarsTypes.UserType.Staff) {
    res.status(403).send({ message: 'Forbidden: You cannot manage sessions for this user' })
    return null
  }

  const membership = await AgencyMembership.exists({
    supplier: supplierId,
    user: base._id,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  })
  if (!membership) {
    res.status(403).send({ message: 'Forbidden: You cannot manage sessions for this user' })
    return null
  }

  return { ...base, self: false }
}

// Live registry rows for the target: current tokenVersion only (a
// password change orphans older rows), unexpired, and not already
// on the denylist (revoke race / pre-registry sign-out).
const liveSessionRows = async (target: SessionTarget) => {
  const rows = await UserSession.find({
    user: target._id,
    tokenVersion: target.tokenVersion ?? 0,
    expireAt: { $gt: new Date() },
  }).sort({ lastSeenAt: -1 }).limit(100).lean()

  if (rows.length === 0) {
    return rows
  }
  const revoked = await RevokedSession.find({ sid: { $in: rows.map((row) => row.sid) } })
    .select('sid')
    .lean()
  if (revoked.length === 0) {
    return rows
  }
  const revokedSids = new Set(revoked.map((row) => row.sid))
  return rows.filter((row) => !revokedSids.has(row.sid))
}

/**
 * List active sessions for a user (self, or staff for Owner/Manager).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const listSessions = async (req: Request, res: Response) => {
  try {
    const target = await resolveTarget(req, res)
    if (!target) {
      return
    }
    const rows = await liveSessionRows(target)
    res.status(200).send({
      userId: target._id,
      lastLoginAt: target.lastLoginAt ?? null,
      sessions: rows.map((row) => ({
        sid: row.sid,
        deviceLabel: row.deviceLabel ?? 'Unknown device',
        userAgent: row.userAgent ?? null,
        ip: row.ip ?? null,
        createdAt: row.createdAt ?? null,
        lastSeenAt: row.lastSeenAt,
        expireAt: row.expireAt,
        current: !!req.sessionSid && row.sid === req.sessionSid,
      })),
    })
  } catch (err) {
    logger.error('[session.list] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Revoke one session by sid. The revoked token is refused on its
 * next request (RevokedSession denylist); other sessions of the
 * same account stay valid.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const revokeSession = async (req: Request, res: Response) => {
  try {
    const target = await resolveTarget(req, res)
    if (!target) {
      return
    }
    const sid = (req.body ?? {}).sid
    if (typeof sid !== 'string' || !sid || sid.length > 128) {
      res.status(400).send({ message: 'sid is not valid' })
      return
    }
    const row = await UserSession.findOne({ sid, user: target._id })
      .select('sid expireAt')
      .lean()
    if (!row) {
      res.status(404).send({ message: 'Session not found' })
      return
    }
    const revoked = await revokeSessionRows([{ sid: row.sid, expireAt: row.expireAt }], target._id)
    res.status(200).send({ revoked })
  } catch (err) {
    logger.error('[session.revoke] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Revoke every other session. For the caller's own account the
 * presented session stays alive ("sign out everywhere else"); for
 * a staff target managed by Owner/Manager there is no presented
 * session of theirs, so all of their sessions are revoked.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const revokeOtherSessions = async (req: Request, res: Response) => {
  try {
    const target = await resolveTarget(req, res)
    if (!target) {
      return
    }
    const rows = await liveSessionRows(target)
    const keepSid = target.self ? req.sessionSid : undefined
    const toRevoke = rows
      .filter((row) => row.sid !== keepSid)
      .map((row) => ({ sid: row.sid, expireAt: row.expireAt }))
    const revoked = await revokeSessionRows(toRevoke, target._id)
    res.status(200).send({ revoked })
  } catch (err) {
    logger.error('[session.revokeOthers] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
