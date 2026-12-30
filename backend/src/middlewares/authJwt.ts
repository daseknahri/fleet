import type { Request, Response, NextFunction } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import * as helper from '../utils/helper'
import * as authHelper from '../utils/authHelper'
import * as logger from '../utils/logger'
import { AgencyContext, hasUniqueActiveMembershipCount } from '../utils/agencyAuthorization'
import User from '../models/User'
import AgencyMembership from '../models/AgencyMembership'
import RevokedSession from '../models/RevokedSession'
import { touchSession } from '../utils/sessionRegistry'

// Extend Express Request interface to include user property
declare module 'express-serve-static-core' {
  interface Request {
    user?: { _id: string, type: bookcarsTypes.UserType }
    agency?: AgencyContext
    // R34 (gap-hunt #5): the presented token's session id, so the
    // session list can mark the current device and revoke-others
    // can keep it. Absent on pre-H-007 tokens.
    sessionSid?: string
  }
}

/**
 * Verify authentication token middleware.
 *
 * @param {Request} req
 * @param {Response} res
 * @param {NextFunction} next
 */
const verifyToken = async (req: Request, res: Response, next: NextFunction) => {
  // 1. Get token from cookies or headers
  let token: string
  const isAdmin = authHelper.isAdmin(req)
  const isFrontend = authHelper.isFrontend(req)

  if (isAdmin) {
    token = req.signedCookies[env.ADMIN_AUTH_COOKIE_NAME] as string // admin
  } else if (isFrontend) {
    token = req.signedCookies[env.FRONTEND_AUTH_COOKIE_NAME] as string // frontend
  } else {
    token = req.headers[env.X_ACCESS_TOKEN] as string // mobile app and unit tests
  }

  if (!token) {
    res.status(403).send({ message: 'No token provided!' })
    return
  }

  try {
    // 2. Decrypt and verify the token
    const sessionData = await authHelper.decryptJWT(token)

    // R35 (gap-hunt #1): a two-factor challenge token is not a
    // session, even though it is signed with the same key.
    if (!sessionData || sessionData.purpose || !helper.isValidObjectId(sessionData.id)) {
      res.status(401).send({ message: 'Unauthorized!' })
      return
    }

    // 3. Fetch the user and attach to the request object
    const user = await User.findById(sessionData.id)

    // R15 — uniform account-state wall for every role: a trashed,
    // explicitly deactivated (deactivatedAt) or
    // must-change-password account's live JWT dies here, not just
    // at next sign-in. `active === false` alone only walls Staff
    // (as before): User.active defaults false, so legacy
    // customer/supplier/admin rows carry it without ever having
    // been deactivated and must not be locked out.
    if (!user || user.blacklisted || user.deletedAt || user.deactivatedAt
      || (user.type === bookcarsTypes.UserType.Staff && user.active === false)
      || (user as { mustChangePassword?: boolean }).mustChangePassword) {
      res.status(401).send({ message: 'Unauthorized!' })
      return
    }

    // H-007: server-side revocation. The token's version claim must match
    // the user's current tokenVersion (a password change bumps it, which
    // revokes every token issued before the change), and the token's
    // session id must not be on the sign-out denylist. Tokens issued before
    // H-007 carry neither claim and read as version 0 with no session id.
    if ((sessionData.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      res.status(401).send({ message: 'Unauthorized!' })
      return
    }

    if (sessionData.sid && await RevokedSession.exists({ sid: sessionData.sid })) {
      res.status(401).send({ message: 'Unauthorized!' })
      return
    }

    if (user.type === bookcarsTypes.UserType.Staff) {
      // inactive/deactivated staff already refused by the wall above
      const memberships = await AgencyMembership.find({
        user: user._id,
        status: bookcarsTypes.AgencyMembershipStatus.Active,
      }).select('_id supplier role').limit(2).lean()
      if (!hasUniqueActiveMembershipCount(memberships.length)) {
        res.status(403).send({
          message: memberships.length === 0
            ? 'Staff account has no active agency membership'
            : 'Staff account has ambiguous active agency memberships',
        })
        return
      }
      const [membership] = memberships
      req.agency = {
        supplierId: membership.supplier.toString(),
        role: membership.role,
        membershipId: membership._id.toString(),
      }
    }

    // 4. Attach user to request for use in the next middleware/controller
    req.user = { _id: user._id.toString(), type: user.type as bookcarsTypes.UserType }
    req.sessionSid = sessionData.sid
    // R34 (gap-hunt #5): keep the registry row's lastSeenAt fresh
    // (throttled in-process, fire-and-forget - never blocks auth).
    touchSession(sessionData.sid)
    next()
  } catch (err) {
    logger.info('Token verification failed', err)
    res.status(401).send({ message: 'Unauthorized!' })
  }
}

/**
 * Optional token verification middleware.
 * Attaches req.user if a valid token is provided, but continues if unauthenticated.
 */
const verifyTokenOptional = async (req: Request, res: Response, next: NextFunction) => {
  let token: string | undefined
  const isAdmin = authHelper.isAdmin(req)
  const isFrontend = authHelper.isFrontend(req)

  if (isAdmin) {
    token = req.signedCookies[env.ADMIN_AUTH_COOKIE_NAME] as string
  } else if (isFrontend) {
    token = req.signedCookies[env.FRONTEND_AUTH_COOKIE_NAME] as string
  } else {
    token = req.headers[env.X_ACCESS_TOKEN] as string
  }

  if (!token) {
    next()
    return
  }

  try {
    const sessionData = await authHelper.decryptJWT(token)
    if (sessionData && !sessionData.purpose && helper.isValidObjectId(sessionData.id)) {
      const user = await User.findById(sessionData.id)
      if (
        user
        && !user.blacklisted
        && !user.deletedAt
        && !user.deactivatedAt
        && !(user.type === bookcarsTypes.UserType.Staff && user.active === false)
        && !(user as { mustChangePassword?: boolean }).mustChangePassword
        && (sessionData.tv ?? 0) === (user.tokenVersion ?? 0)
        && !(sessionData.sid && await RevokedSession.exists({ sid: sessionData.sid }))
      ) {
        req.user = { _id: user._id.toString(), type: user.type as bookcarsTypes.UserType }
        // Fix round 2 (26 Dec 2026): staff carry their agency
        // context on optional routes too (getCar car detail is
        // one). Without it a manager read as public: credit/paper
        // amounts stripped, and a car save then cleared them.
        // Ambiguous/no membership stays anonymous-agency, never 403
        // on a public route.
        if (user.type === bookcarsTypes.UserType.Staff) {
          const memberships = await AgencyMembership.find({
            user: user._id,
            status: bookcarsTypes.AgencyMembershipStatus.Active,
          }).select('_id supplier role').limit(2).lean()
          if (hasUniqueActiveMembershipCount(memberships.length)) {
            const [membership] = memberships
            req.agency = {
              supplierId: membership.supplier.toString(),
              role: membership.role,
              membershipId: membership._id.toString(),
            }
          }
        }
      }
    }
  } catch (err) {
    logger.info('Optional token verification failed, proceeding anonymously', err)
  }

  next()
}

/**
 * Auth for Admin only.
 *
 * @param {Request} req 
 * @param {Response} res 
 * @param {NextFunction} next 
 */
const authAdmin = (req: Request, res: Response, next: NextFunction) => {
  const { user } = req
  if (user && user.type === bookcarsTypes.UserType.Admin) {
    next()
  } else {
    res.status(403).send({ message: 'Require Admin Role!' })
  }
}

/**
 * Auth for Admin and Supplier.
 *
 * @param {Request} req 
 * @param {Response} res 
 * @param {NextFunction} next 
 */
const authSupplier = (req: Request, res: Response, next: NextFunction) => {
  const { user } = req
  if (user && (user.type === bookcarsTypes.UserType.Admin || user.type === bookcarsTypes.UserType.Supplier)) {
    next()
  } else {
    res.status(403).send({ message: 'Require Supplier or Admin Role!' })
  }
}

export default { verifyToken, verifyTokenOptional, authAdmin, authSupplier }
