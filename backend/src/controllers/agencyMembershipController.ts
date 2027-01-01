import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import AgencyMembership from '../models/AgencyMembership'
import Approval from '../models/Approval'
import User from '../models/User'
import * as authHelper from '../utils/authHelper'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import {
  AgencyPermission, effectivePermissions, isStaffRole, validateAgencyOwner, validatePermissionOverrides,
} from '../utils/agencyAuthorization'
import Location from '../models/Location'
import MembershipAuditLog from '../models/MembershipAuditLog'
import { validatePassword } from '../utils/passwordPolicy'
import { isDormant } from '../utils/twoFactor'

// R35 (gap-hunt #11): lastLoginAt rides the Team list so dormant
// staff (>90 days without sign-in) can be flagged; the flag itself
// is computed server-side in mapMembership below.
const publicUserFields = '_id fullName email phone type active verified language avatar lastLoginAt createdAt'

/**
 * The caller's own agency context and effective permissions.
 *
 * H-038: the admin UI gates write actions on exactly the permissions the
 * backend enforces, so the matrix stays single-sourced here — this endpoint
 * returns the caller's role plus the permission list computed from
 * `rolePermissions`. Platform admins and agency owners hold every
 * permission, mirroring the bypass in the agency middleware. For staff,
 * `verifyToken` has already resolved the single active membership onto
 * `req.agency`.
 */
export const me = async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).send({ message: 'Unauthorized!' })
    return
  }

  if (req.user.type === bookcarsTypes.UserType.User) {
    res.status(403).send({ message: 'Agency access required' })
    return
  }

  if (req.user.type === bookcarsTypes.UserType.Admin) {
    res.json({
      supplier: null,
      role: bookcarsTypes.AgencyRole.Owner,
      permissions: Object.values(AgencyPermission),
    })
    return
  }

  if (req.user.type === bookcarsTypes.UserType.Supplier) {
    res.json({
      supplier: req.user._id,
      role: bookcarsTypes.AgencyRole.Owner,
      permissions: Object.values(AgencyPermission),
    })
    return
  }

  if (!req.agency) {
    res.status(403).send({ message: 'Agency access required' })
    return
  }

  res.json({
    supplier: req.agency.supplierId,
    role: req.agency.role,
    // GA #9 - effective permissions (role + grant - revoke), the
    // same list the backend enforces, plus branch scope.
    permissions: effectivePermissions(req.agency),
    permissionOverrides: req.agency.permissionOverrides || { grant: [], revoke: [] },
    locationIds: req.agency.locationIds || [],
  })
}

const getSupplierId = (req: Request) => req.params.supplierId

const sendError = (res: Response, status: number, message: string) => {
  res.status(status).send(message)
}

// R35 (gap-hunt #11): one row shape for current/list, with the
// dormant flag computed from lastLoginAt (falling back to the
// membership creation date for never-signed-in staff).
const mapMembership = (membership: {
  _id: unknown
  supplier: unknown
  role: unknown
  status: unknown
  permissionOverrides?: { grant?: string[], revoke?: string[] }
  locationIds?: unknown[]
  invitedBy?: unknown
  activatedAt?: Date
  suspendedAt?: Date
  createdAt?: Date
  updatedAt?: Date
  user: unknown
}) => {
  const member = (membership.user && typeof membership.user === 'object')
    ? membership.user as { lastLoginAt?: Date, createdAt?: Date }
    : undefined
  const lastLoginAt = member?.lastLoginAt ?? null
  return {
    _id: membership._id,
    supplier: membership.supplier,
    role: membership.role,
    status: membership.status,
    // GA #9 - exceptions + branch scope ride the Team list so the
    // owner sees who is exceptional without opening each member.
    permissionOverrides: {
      grant: [...(membership.permissionOverrides?.grant || [])],
      revoke: [...(membership.permissionOverrides?.revoke || [])],
    },
    locationIds: (membership.locationIds || []).map((id) => String(id)),
    invitedBy: membership.invitedBy,
    activatedAt: membership.activatedAt,
    suspendedAt: membership.suspendedAt,
    createdAt: membership.createdAt,
    updatedAt: membership.updatedAt,
    user: membership.user,
    lastLoginAt,
    dormant: isDormant(lastLoginAt, membership.createdAt ?? member?.createdAt),
  }
}

/** List memberships for the authenticated user's current agency. */
export const current = async (req: Request, res: Response) => {
  const supplierId = req.agency?.supplierId || (req.user?.type === bookcarsTypes.UserType.Supplier ? req.user._id : undefined)
  if (!supplierId) {
    sendError(res, 400, 'Current agency is unavailable')
    return
  }

  try {
    if (!(await validateAgencyOwner(supplierId))) {
      sendError(res, 400, 'Invalid agency')
      return
    }

    const memberships = await AgencyMembership.find({ supplier: supplierId })
      .sort({ createdAt: -1, _id: 1 })
      .populate('user', publicUserFields)
      .lean()

    res.json(memberships.map(mapMembership))
  } catch (err) {
    logger.error('[agencyMembership.current] Failed to list memberships', err)
    res.status(400).send('Unable to list agency memberships')
  }
}

/** List the agency's staff memberships without exposing credentials or identity documents. */
export const list = async (req: Request, res: Response) => {
  const supplierId = getSupplierId(req)
  try {
    if (!(await validateAgencyOwner(supplierId))) {
      sendError(res, 400, 'Invalid agency')
      return
    }

    const memberships = await AgencyMembership.find({ supplier: supplierId })
      .sort({ createdAt: -1, _id: 1 })
      .populate('user', publicUserFields)
      .lean()

    res.json(memberships.map(mapMembership))
  } catch (err) {
    logger.error('[agencyMembership.list] Failed to list memberships', err)
    res.status(400).send('Unable to list agency memberships')
  }
}

/**
 * Create an active staff membership. Existing staff users may be linked by ID;
 * otherwise the owner provisions a staff login with an explicit password.
 */
export const create = async (req: Request, res: Response) => {
  const supplierId = getSupplierId(req)
  const body: bookcarsTypes.CreateAgencyMembershipPayload = req.body || {}
  let createdStaffUserId: mongoose.Types.ObjectId | undefined
  let membershipSaved = false

  const cleanupCreatedUser = async () => {
    if (createdStaffUserId && !membershipSaved) {
      try {
        await User.deleteOne({ _id: createdStaffUserId, type: bookcarsTypes.UserType.Staff })
      } catch (cleanupErr) {
        logger.error('[agencyMembership.create] Failed to clean up unlinked staff user', cleanupErr)
      }
    }
  }

  try {
    if (!(await validateAgencyOwner(supplierId))) {
      sendError(res, 400, 'Invalid agency')
      return
    }
    if (!isStaffRole(body.role)) {
      sendError(res, 400, 'A staff role is required')
      return
    }
    if (body.user && !helper.isValidObjectId(body.user)) {
      sendError(res, 400, 'Invalid staff user')
      return
    }

    let staffUser: env.User | null = null
    if (body.user) {
      staffUser = await User.findOne({ _id: body.user, type: bookcarsTypes.UserType.Staff })
      if (!staffUser) {
        sendError(res, 404, 'Staff user not found')
        return
      }
    } else {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : ''
      if (!helper.isValidEmail(email) || fullName.length < 2) {
        sendError(res, 400, 'Email and full name are required')
        return
      }
      // R33 (gap-hunt #4) - staff guard cash/RIB/documents: the
      // privileged 10+ floor and the common-password refusal.
      const passwordCheck = validatePassword(body.password, bookcarsTypes.UserType.Staff)
      if (!passwordCheck.ok) {
        sendError(res, 400, passwordCheck.message || 'Invalid password')
        return
      }
      if (await User.exists({ email })) {
        sendError(res, 409, 'A user with this email already exists')
        return
      }
      staffUser = new User({
        email,
        fullName,
        password: await authHelper.hashPassword(body.password as string),
        language: env.DEFAULT_LANGUAGE,
        type: bookcarsTypes.UserType.Staff,
        active: true,
        verified: true,
        blacklisted: false,
      })
      await staffUser.save()
      createdStaffUserId = staffUser._id
    }

    if (staffUser._id.toString() === supplierId) {
      await cleanupCreatedUser()
      sendError(res, 400, 'The agency owner cannot be a staff member')
      return
    }

    const activeElsewhere = await AgencyMembership.exists({
      user: staffUser._id,
      status: bookcarsTypes.AgencyMembershipStatus.Active,
      supplier: { $ne: supplierId },
    })
    if (activeElsewhere) {
      await cleanupCreatedUser()
      sendError(res, 409, 'Staff user already has an active agency membership')
      return
    }

    const existing = await AgencyMembership.findOne({ supplier: supplierId, user: staffUser._id })
    if (existing) {
      await cleanupCreatedUser()
      sendError(res, 409, 'This staff user is already linked to the agency')
      return
    }

    // F8 / W5 T4 — the caller may create the membership as Pending
    // ("created but not yet activated"); Active stays the default.
    // Pending is NOT an invitation: no email is ever sent (T2 stays gated).
    const requestedStatus = body.status === bookcarsTypes.AgencyMembershipStatus.Pending
      ? bookcarsTypes.AgencyMembershipStatus.Pending
      : bookcarsTypes.AgencyMembershipStatus.Active
    const membership = new AgencyMembership({
      supplier: new mongoose.Types.ObjectId(supplierId),
      user: staffUser._id,
      role: body.role,
      status: requestedStatus,
      invitedBy: req.user?._id,
      activatedAt: requestedStatus === bookcarsTypes.AgencyMembershipStatus.Active ? new Date() : undefined,
    })
    await membership.save()
    membershipSaved = true
    // R15 gate repair — membership state drives explicit staff
    // deactivation: an Active link (re)activates the staff account
    // (clearing any deactivation stamp); a Pending link stamps it.
    if (requestedStatus === bookcarsTypes.AgencyMembershipStatus.Active) {
      if (staffUser.deactivatedAt || staffUser.active === false) {
        staffUser.active = true
        staffUser.deactivatedAt = undefined
        await staffUser.save()
      }
    } else if (!staffUser.deactivatedAt) {
      staffUser.deactivatedAt = new Date()
      staffUser.tokenVersion = (staffUser.tokenVersion ?? 0) + 1
      await staffUser.save()
    }

    res.status(201).json({
      _id: membership._id,
      supplier: membership.supplier,
      user: {
        _id: staffUser._id,
        fullName: staffUser.fullName,
        email: staffUser.email,
        type: staffUser.type,
        active: staffUser.active,
      },
      role: membership.role,
      status: membership.status,
      activatedAt: membership.activatedAt,
    })
  } catch (err) {
    if (createdStaffUserId && !membershipSaved) {
      try {
        await User.deleteOne({ _id: createdStaffUserId, type: bookcarsTypes.UserType.Staff })
      } catch (cleanupErr) {
        logger.error('[agencyMembership.create] Failed to clean up unlinked staff user', cleanupErr)
      }
    }
    // E2E-B: a duplicate race (email / supplier+user unique index)
    // is a 409; any other failure is a server fault, not a 400.
    if ((err as { code?: number })?.code === 11000) {
      sendError(res, 409, 'This staff user is already linked to the agency')
      return
    }
    logger.error('[agencyMembership.create] Failed to create membership', err)
    res.status(500).send('Unable to create agency membership')
  }
}

/** Change a staff role or suspend/reactivate the membership. */
export const update = async (req: Request, res: Response) => {
  const { supplierId, membershipId } = req.params
  const body: bookcarsTypes.UpdateAgencyMembershipPayload = req.body || {}

  try {
    if (!mongoose.isValidObjectId(supplierId) || !mongoose.isValidObjectId(membershipId)) {
      sendError(res, 400, 'Invalid membership reference')
      return
    }
    if (body.role !== undefined && !isStaffRole(body.role)) {
      sendError(res, 400, 'Invalid staff role')
      return
    }
    if (body.status !== undefined && ![
      bookcarsTypes.AgencyMembershipStatus.Active,
      bookcarsTypes.AgencyMembershipStatus.Suspended,
      // F8 / W5 T4 — Pending is now reachable ("created but not yet
      // activated"); it is not an invitation, so no email is sent.
      bookcarsTypes.AgencyMembershipStatus.Pending,
    ].includes(body.status)) {
      sendError(res, 400, 'Invalid membership status')
      return
    }

    const membership = await AgencyMembership.findOne({ _id: membershipId, supplier: supplierId })
    if (!membership) {
      res.sendStatus(404)
      return
    }

    // GA #9 - exceptions/scope are owner-only (route), never
    // self-edited, and validated before anything is stored: a
    // refused edit changes nothing and writes no audit row.
    const editsAccess = body.permissionOverrides !== undefined || body.locationIds !== undefined
    let nextOverrides: { grant: string[], revoke: string[] } | undefined
    let nextLocationIds: mongoose.Types.ObjectId[] | undefined
    if (editsAccess) {
      if (req.user && membership.user.toString() === req.user._id) {
        sendError(res, 403, 'You cannot edit your own access exceptions')
        return
      }
      if (body.permissionOverrides !== undefined) {
        const validation = validatePermissionOverrides(body.permissionOverrides)
        if (!validation.ok) {
          sendError(res, 400, validation.message)
          return
        }
        nextOverrides = validation.value
      }
      if (body.locationIds !== undefined) {
        if (!Array.isArray(body.locationIds)
          || body.locationIds.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
          sendError(res, 400, 'Invalid location scope')
          return
        }
        const uniqueIds = [...new Set(body.locationIds)]
        if (uniqueIds.length > 0) {
          // Scope ids must be this agency's own locations - a
          // foreign branch id would silently scope the member out
          // of everything (or worse, mean something later).
          const owned = await Location.countDocuments({ _id: { $in: uniqueIds }, supplier: supplierId })
          if (owned !== uniqueIds.length) {
            sendError(res, 400, 'Location scope must use this agency locations')
            return
          }
        }
        nextLocationIds = uniqueIds.map((id) => new mongoose.Types.ObjectId(id))
      }
    }
    const accessBefore = {
      grant: [...(membership.permissionOverrides?.grant || [])],
      revoke: [...(membership.permissionOverrides?.revoke || [])],
      locationIds: (membership.locationIds || []).map((id) => id.toString()),
    }

    const staffUser = await User.findOne({ _id: membership.user, type: bookcarsTypes.UserType.Staff }).select('_id active deactivatedAt tokenVersion')
    if (!staffUser) {
      sendError(res, 409, 'Membership target is not a staff account')
      return
    }

    // H-023 (hardening Wave 4): reactivation must enforce the same
    // single-active-agency invariant as create. Without this check an owner
    // could reactivate a membership while the staff user is active in another
    // agency, leaving the account with two active memberships — a state
    // verifyToken rejects outright, locking the staff user out completely.
    if (body.status === bookcarsTypes.AgencyMembershipStatus.Active
      && membership.status !== bookcarsTypes.AgencyMembershipStatus.Active) {
      const activeElsewhere = await AgencyMembership.exists({
        user: membership.user,
        status: bookcarsTypes.AgencyMembershipStatus.Active,
        supplier: { $ne: supplierId },
      })
      if (activeElsewhere) {
        sendError(res, 409, 'Staff user already has an active agency membership')
        return
      }
    }

    if (body.role !== undefined) {
      membership.role = body.role
    }
    if (body.status !== undefined) {
      membership.status = body.status
      if (body.status === bookcarsTypes.AgencyMembershipStatus.Active) {
        membership.activatedAt = new Date()
        membership.suspendedAt = undefined
      } else if (body.status === bookcarsTypes.AgencyMembershipStatus.Suspended) {
        membership.suspendedAt = new Date()
      } else if (body.status === bookcarsTypes.AgencyMembershipStatus.Pending) {
        // Not yet activated (and not suspended): clear both timestamps.
        membership.activatedAt = undefined
        membership.suspendedAt = undefined
      }
    }
    if (nextOverrides) {
      membership.permissionOverrides = nextOverrides
    }
    if (nextLocationIds) {
      membership.locationIds = nextLocationIds
    }
    await membership.save()

    // GA #9 - audit successful access edits with before/after.
    // Best-effort like the admin access log: a logging failure is
    // recorded server-side and never undoes the owner's edit.
    if (editsAccess && req.user) {
      try {
        await MembershipAuditLog.create({
          actor: new mongoose.Types.ObjectId(req.user._id),
          agency: new mongoose.Types.ObjectId(supplierId),
          membership: membership._id,
          targetUser: membership.user,
          before: accessBefore,
          after: {
            grant: [...(membership.permissionOverrides?.grant || [])],
            revoke: [...(membership.permissionOverrides?.revoke || [])],
            locationIds: (membership.locationIds || []).map((id) => id.toString()),
          },
        })
      } catch (auditErr) {
        logger.error('[agencyMembership.update] access audit failed', auditErr)
      }
    }

    // R15 gate repair — suspend/pending stamps explicit staff
    // deactivation (live sessions die via tokenVersion bump);
    // reactivation clears it and restores active.
    if (body.status === bookcarsTypes.AgencyMembershipStatus.Active) {
      if (staffUser.deactivatedAt || staffUser.active === false) {
        staffUser.active = true
        staffUser.deactivatedAt = undefined
        await staffUser.save()
      }
    } else if (body.status !== undefined && !staffUser.deactivatedAt) {
      staffUser.deactivatedAt = new Date()
      staffUser.tokenVersion = (staffUser.tokenVersion ?? 0) + 1
      await staffUser.save()
    }

    const publicStaffUser = await User.findById(membership.user).select(publicUserFields).lean()
    res.json({ ...membership.toObject(), user: publicStaffUser })
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      sendError(res, 409, 'This staff user is already linked to the agency')
      return
    }
    logger.error('[agencyMembership.update] Failed to update membership', err)
    res.status(500).send('Unable to update agency membership')
  }
}

/**
 * F8 / W5 T4 — Remove a membership row (owner-only, see routes).
 * Only the membership row is deleted: the staff User stays and can be
 * re-linked to the agency later. Blocked (409) while the member has
 * pending work — any Pending approval they requested — so their queue
 * entries never lose their requester mid-flight.
 */
export const remove = async (req: Request, res: Response) => {
  const { supplierId, membershipId } = req.params

  try {
    if (!mongoose.isValidObjectId(supplierId) || !mongoose.isValidObjectId(membershipId)) {
      sendError(res, 400, 'Invalid membership reference')
      return
    }
    const membership = await AgencyMembership.findOne({ _id: membershipId, supplier: supplierId })
    if (!membership) {
      res.sendStatus(404)
      return
    }
    const pendingWork = await Approval.exists({
      supplier: supplierId,
      requestedBy: membership.user,
      status: bookcarsTypes.ApprovalDecision.Pending,
    })
    if (pendingWork) {
      sendError(res, 409, 'Member has pending approval requests')
      return
    }
    await AgencyMembership.deleteOne({ _id: membership._id })
    // R15 gate repair — removing the link explicitly deactivates
    // the staff account until it is re-linked (create clears it).
    await User.updateOne(
      { _id: membership.user, type: bookcarsTypes.UserType.Staff, $or: [{ deactivatedAt: { $exists: false } }, { deactivatedAt: null }] },
      { $set: { deactivatedAt: new Date() }, $inc: { tokenVersion: 1 } },
    )
    res.sendStatus(204)
  } catch (err) {
    logger.error('[agencyMembership.remove] Failed to remove membership', err)
    res.status(500).send('Unable to remove agency membership')
  }
}
