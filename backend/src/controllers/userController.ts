import { sendCaughtError } from '../utils/httpError'
import path from 'node:path'
import asyncFs from 'node:fs/promises'
import bcrypt from 'bcrypt'
import { nanoid } from 'nanoid'
import escapeStringRegexp from 'escape-string-regexp'
import mongoose from 'mongoose'
import { CookieOptions, Request, Response } from 'express'
import * as nodemailer from 'nodemailer'
import type { SendMailOptions } from 'nodemailer'
import * as bookcarsTypes from ':bookcars-types'
import { tDefault, tFor } from '../lang/i18n'
import * as env from '../config/env.config'
import User from '../models/User'
import Booking from '../models/Booking'
import Token from '../models/Token'
import RevokedSession from '../models/RevokedSession'
import UserSession from '../models/UserSession'
import { recordLoginSession, forgetSession } from '../utils/sessionRegistry'
import PushToken from '../models/PushToken'
import * as helper from '../utils/helper'
import * as authHelper from '../utils/authHelper'
import * as mailHelper from '../utils/mailHelper'
import { emailParagraphAttrs, escapeHtml } from '../utils/emailHtml'
import * as recaptchaHelper from '../utils/recaptchaHelper'
import Notification from '../models/Notification'
import AgencyMembership from '../models/AgencyMembership'
import NotificationCounter from '../models/NotificationCounter'
import Car from '../models/Car'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import AdditionalDriver from '../models/AdditionalDriver'
import * as logger from '../utils/logger'
import { sendApiError, tForRequest } from '../utils/apiError'
import { clientAttentionMatch, isPlausiblePhone, normalizePhone, phoneChangeAllowed, INVALID_PHONE_MESSAGE } from '../utils/clientAttention'
import { normalizeDigits } from '../utils/digits'
import { strictPage, strictSize } from '../utils/pagination'
import { canDeleteOwnedTempFile } from '../utils/authorization'
import { createLicenseCapabilityFilename, isValidLicenseCapabilityFilename } from '../utils/tempFileCapability'
import { contentMatchesExtension } from '../utils/fileContent'
import { agencySupplierId, AgencyPermission, hasAgencyPermission, hasUniqueActiveMembershipCount, logAdminCrossAgencyAccess } from '../utils/agencyAuthorization'
import { normalizeFiscalFields, applyFiscalFields, FISCAL_STRING_KEYS } from '../utils/fiscal'
import { normalizeClientIdentityFields, normalizeIdentityNumber, applyClientIdentityFields, consentAtForTransition, CLIENT_IDENTITY_KEYS } from '../utils/clientIdentity'
import { getClientBalances } from '../utils/contractReceivable'
import { applyRestore, applyTrash, isValidTrashReason, liveBookingTrashFilter, persistRestore, persistTrash, trashedMessage } from '../utils/trash'
import RentalPayment from '../models/RentalPayment'
import { cascadeSupplierOwnedRows, findSupplierPurgeBlocker } from './supplierController'
import ReportView from '../models/ReportView'
import ClientCredit from '../models/ClientCredit'
import Quote from '../models/Quote'
import Rating from '../models/Rating'
import { isSeedSupplier } from '../utils/seedGuard'
import { newSupplierPubliclyListed } from '../utils/publicSupplier'
import { supportsTransactions } from '../utils/ledger'
import { resolveStoredFilePath, unlinkStoredFile } from '../utils/storedFile'
import {
  assertDecodableImage,
  avatarImageStoredPaths,
  carImageStoredPaths,
  generateAvatarImageDerivatives,
  removeAvatarImageFiles,
} from '../utils/carImageDerivatives'
import { issueAccountToken, peekAccountToken, consumeAccountToken, revokeAccountTokens, hashAccountToken } from '../utils/accountToken'
import { contactMailGate } from '../utils/commercial'
import { normalizeWhatsAppNumber, whatsappChangeAllowed } from '../utils/whatsappNumber'
import { validatePassword } from '../utils/passwordPolicy'

/**
 * Get status message as HTML.
 *
 * @param {string} lang
 * @param {string} msg
 * @returns {string}
 */
const getStatusMessage = (lang: string, msg: string) => (
  `<!DOCTYPE html><html lang="'${lang}'"><head></head><body><p>${msg}</p></body></html>`
)

const isDuplicateEmailError = (err: unknown) =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 11000

/**
 * Create-user 409 fix (19 Dec 2026): a duplicate email on the admin
 * create path answers a structured 409
 * `{ code: 'EMAIL_ALREADY_EXISTS', message, field: 'email', existing? }`
 * so the forms can highlight the email field and offer to open the
 * existing client, instead of a generic toast carrying raw server
 * text. `existing` ({ id, fullName, type }) is included ONLY when the
 * caller may already see that record: platform admin, the caller's
 * own account, or a client of the caller's agency. A duplicate held
 * by another agency or another account type leaks no identity — the
 * operator just learns the email is taken. The email index is partial
 * on live rows, so the lookup ignores trashed records exactly like
 * the index does.
 */
const sendDuplicateEmail = async (
  req: Request,
  res: Response,
  sessionUser: { _id: unknown, type?: string } | undefined,
  normalizedEmail: string,
) => {
  const holder = await User.findOne({ email: normalizedEmail, deletedAt: null })
    .select('_id fullName type supplier')
    .lean() as {
      _id: mongoose.Types.ObjectId,
      fullName?: string,
      type?: string,
      supplier?: mongoose.Types.ObjectId,
    } | null
  const agencyId = agencySupplierId(req)
  const maySee = !!holder && !!sessionUser && (
    sessionUser.type === bookcarsTypes.UserType.Admin
    || holder._id.toString() === String(sessionUser._id)
    || (holder.type === bookcarsTypes.UserType.User
      && !!agencyId
      && holder.supplier?.toString() === String(agencyId))
  )
  sendApiError(req, res, 409, 'EMAIL_ALREADY_EXISTS', {
    field: 'email',
    ...(maySee && holder
      ? { existing: { id: holder._id.toString(), fullName: holder.fullName, type: holder.type } }
      : {}),
  })
}

/**
 * R15 — mass-assignment allowlist picker. User documents are built
 * ONLY from the fields named here per path; everything else in the
 * payload (`_id`, `supplier` on signup, verification/consent/
 * document status, token/trash/lockout fields, `customerId`,
 * fiscal identity on a customer, raw stored filenames, ...) is
 * dropped and server-set or defaulted instead.
 */
// R26 — profile fields the User model validates (email format,
// fullName required, phone mobile format, language alpha-2,
// birthDate a real date) used to surface as Mongoose
// ValidationError/CastError 500s on signup and admin create.
// Validate up front and answer 400 naming the field. Empty phone
// stays allowed (the model allows it); absent optional fields stay
// absent. Returns the invalid field name, or null.
export const invalidUserProfileField = (
  body: Record<string, unknown>,
  // Phone-only walk-in client (ruling 21 Dec 2026): the admin create
  // path passes emailOptional for client records only. Self-signup
  // never does - a login account always needs a real email.
  options: { emailOptional?: boolean } = {},
): string | null => {
  const email = typeof body.email === 'string' ? helper.trim(body.email, ' ').toLowerCase() : body.email
  const emailAbsent = email === undefined || email === null || email === ''
  if (emailAbsent ? !options.emailOptional : !helper.isValidEmail(email)) {
    return 'email'
  }
  if (typeof body.fullName !== 'string' || body.fullName.trim().length === 0 || body.fullName.trim().length > 200) {
    return 'fullName'
  }
  if (body.phone !== undefined && body.phone !== null && body.phone !== ''
    && (typeof body.phone !== 'string' || body.phone.trim().length > 32 || !helper.isValidPhone(body.phone.trim()))) {
    return 'phone'
  }
  if (body.whatsappNumber !== undefined && body.whatsappNumber !== null && body.whatsappNumber !== ''
    && (typeof body.whatsappNumber !== 'string' || !normalizeWhatsAppNumber(body.whatsappNumber).ok)) {
    return 'whatsappNumber'
  }
  if (body.language !== undefined && body.language !== null
    && (typeof body.language !== 'string' || !/^[a-z]{2}$/i.test(body.language.trim()))) {
    return 'language'
  }
  if (body.birthDate !== undefined && body.birthDate !== null && body.birthDate !== ''
    && (typeof body.birthDate !== 'string' || Number.isNaN(new Date(body.birthDate).getTime()))) {
    return 'birthDate'
  }
  return null
}

/**
 * Client WhatsApp (ruling 21 Dec 2026): the stored value is the
 * normalised WhatsApp number, defaulting to the client's phone when
 * no separate WhatsApp was given. A phone that does not normalise
 * (non-Moroccan local shape) is kept as typed rather than dropped -
 * it is still the number staff call. Returns '' only when neither a
 * WhatsApp nor a phone exists.
 */
export const resolveClientWhatsApp = (whatsappNumber: unknown, phone: unknown): string => {
  const explicit = typeof whatsappNumber === 'string' ? whatsappNumber.trim() : ''
  if (explicit) {
    const normalized = normalizeWhatsAppNumber(explicit)
    return normalized.ok ? normalized.value : explicit
  }
  const phoneValue = typeof phone === 'string' ? phone.trim() : ''
  if (!phoneValue) {
    return ''
  }
  const normalized = normalizeWhatsAppNumber(phoneValue)
  return normalized.ok && normalized.value ? normalized.value : phoneValue
}

const pickUserFields = (body: Record<string, unknown>, fields: string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const field of fields) {
    if (body[field] !== undefined) {
      out[field] = body[field]
    }
  }
  return out
}

// R13-SEC-03 — per-account sign-in throttling: 5 failed password
// attempts lock the account for 15 minutes. Chosen defaults, not a
// user decision. The counter lives in Mongo (see the User model), so
// it holds even when the IP limiter fails open, and it keys on the
// account, so spraying from many IPs still caps at 5 guesses.
// Wave D (auth P3-1) — bcrypt hash of a throwaway value, compared
// against on the unknown/unflagged forced-change path for timing
// parity. Not a credential for any account.
const DUMMY_PASSWORD_HASH = `$2b$10$${'A'.repeat(53)}`
const SIGNIN_MAX_FAILED_ATTEMPTS = 5
const SIGNIN_LOCKOUT_MS = 15 * 60 * 1000

/**
 * F5b (W2-07): agency-scoped duplicate check for the identity numbers
 * that are unique per person (CIN / passport). Phone is deliberately
 * NOT checked — shared family phones are legitimate. The scope is the
 * agency the client belongs to; an admin create without a supplier
 * scopes to supplier-less rows (`supplier: null` also matches rows
 * where the field is absent). Case-insensitive (strength-2 collation),
 * matching the importer's existing checks. Returns the colliding field
 * or null. There is intentionally NO unique index behind this (see
 * F5B-REPORT.md): a partial index that fails to build on production
 * duplicates is a boot failure for a P1, and the supplier is optional
 * on clients — so the check is explicit and the race window is the
 * same narrow one the F5a plate check had before its index.
 */
export interface DuplicateClientIdentity {
  field: 'cinNumber' | 'passportNumber',
  existing: { id: string, fullName?: string, type?: string },
}

export const findDuplicateClientIdentityRecord = async (
  supplierId: string | undefined | null,
  cinNumber: string | undefined,
  passportNumber: string | undefined,
  excludeId?: string,
): Promise<DuplicateClientIdentity | null> => {
  // Full-process 25 Dec 2026: match however the number was typed
  // or stored ("AB 123456" = "ab-123456" = "AB123456"), including
  // legacy rows saved before write-side normalization.
  const identityPattern = (value: string) => new RegExp(
    `^${normalizeIdentityNumber(value).split('').map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]*')}$`,
    'i',
  )
  const or: Record<string, unknown>[] = []
  if (cinNumber) {
    or.push({ cinNumber: identityPattern(cinNumber) })
  }
  if (passportNumber) {
    or.push({ passportNumber: identityPattern(passportNumber) })
  }
  if (or.length === 0) {
    return null
  }
  const filter: Record<string, unknown> = {
    supplier: supplierId ? new mongoose.Types.ObjectId(supplierId) : null,
    type: bookcarsTypes.UserType.User,
    $or: or,
  }
  if (excludeId) {
    filter._id = { $ne: new mongoose.Types.ObjectId(excludeId) }
  }
  const dup = await User.findOne(filter)
    .collation({ locale: env.DEFAULT_LANGUAGE, strength: 2 })
    .select('_id fullName type cinNumber passportNumber')
    .lean() as {
      _id: mongoose.Types.ObjectId,
      fullName?: string,
      type?: string,
      cinNumber?: string,
      passportNumber?: string,
    } | null
  if (!dup) {
    return null
  }
  // The match is agency-scoped by construction, so naming the
  // existing client to the caller reveals nothing they cannot
  // already see in their own client list.
  const existing = { id: dup._id.toString(), fullName: dup.fullName, type: dup.type }
  if (cinNumber && typeof dup.cinNumber === 'string' && normalizeIdentityNumber(dup.cinNumber) === normalizeIdentityNumber(cinNumber)) {
    return { field: 'cinNumber', existing }
  }
  return { field: 'passportNumber', existing }
}

export const findDuplicateClientIdentity = async (
  supplierId: string | undefined | null,
  cinNumber: string | undefined,
  passportNumber: string | undefined,
  excludeId?: string,
): Promise<'cinNumber' | 'passportNumber' | null> => {
  const dup = await findDuplicateClientIdentityRecord(supplierId, cinNumber, passportNumber, excludeId)
  return dup ? dup.field : null
}

/**
 * Sign Up.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @param {bookcarsTypes.UserType} userType
 * @returns {unknown}
 */
const _signup = async (req: Request, res: Response, userType: bookcarsTypes.UserType) => {
  // R10 user lane: a post with no JSON body leaves req.body
  // undefined (Express 5); every handler below reads body fields
  // directly, so an empty post 500'd instead of answering its
  // malformed-input 400/204. Default to an empty object.
  const body = (req.body ?? {}) as bookcarsTypes.SignUpPayload

  //
  // Create user
  //
  let user: env.User
  try {
    // R15 (auth P1 promotion) — strict signup allowlist. The old
    // `new User(body)` persisted caller-chosen `_id`, `supplier`
    // (inject into any agency's client list), forged verified
    // clientDocuments, consent, identity numbers, fiscal/RIB,
    // customerId, tokenVersion, trash/expireAt and raw
    // avatar/license/contracts filenames (the unlink-traversal
    // chain). Only the profile fields below are caller-set; the
    // avatar is a temp-file reference handled after save and is
    // never stored raw.
    const email = typeof body.email === 'string' ? helper.trim(body.email, ' ').toLowerCase() : body.email
    // R26 — malformed profile input is a 400, never a model 500.
    const invalidProfile = invalidUserProfileField(body as unknown as Record<string, unknown>)
    if (invalidProfile) {
      // Opfix27 B - name the phone/WhatsApp rule, not a bare field name.
      res.status(400).send(invalidProfile === 'phone'
        ? INVALID_PHONE_MESSAGE
        : invalidProfile === 'whatsappNumber'
          ? 'Invalid whatsappNumber: use international format (e.g. +212612345678) or a Moroccan local number (06...) (whatsappNumber)'
          : `Invalid ${invalidProfile}`)
      return
    }
    if (body.avatar && (typeof body.avatar !== 'string' || path.basename(body.avatar) !== body.avatar || body.avatar.includes('\\'))) {
      res.status(400).send('Invalid avatar filename')
      return
    }
    const { password } = body
    // R33 (gap-hunt #4) - one password floor on every set path
    // (utils/passwordPolicy): clients 8+, Admin/Supplier/Staff 10+,
    // common passwords refused on all paths. Existing passwords are
    // never invalidated; sign-in does not consult the policy.
    const passwordCheck = validatePassword(password, userType)
    if (!passwordCheck.ok) {
      res.status(400).send(passwordCheck.message)
      return
    }
    const passwordHash = await authHelper.hashPassword(password)

    user = new User({
      ...pickUserFields(body as unknown as Record<string, unknown>, [
        'fullName', 'phone', 'language', 'birthDate',
      ]),
      email,
      password: passwordHash,
      active: true,
      verified: false,
      blacklisted: false,
      type: userType,
      signupOrigin: 'self',
    })
    await user.save()

    // avatar
    if (body.avatar) {
      // -----------------------------
      // 1️. Sanitize filename
      // -----------------------------
      const safeAvatar = path.basename(body.avatar)

      // If basename changed it, it's a traversal attempt
      if (safeAvatar !== body.avatar) {
        logger.warn('[user.signup] Directory traversal attempt (avatar)')
        res.status(400).send('Invalid avatar filename')
        return
      }

      const tempDir = path.resolve(env.CDN_TEMP_USERS)
      // R34 (gap-hunt #1): the original goes to the PRIVATE users
      // store; only bounded WebP derivatives are public.
      const usersDir = path.resolve(env.CDN_USERS_PRIVATE)

      const avatarPath = path.resolve(tempDir, safeAvatar)

      // -----------------------------
      // 2️. Ensure source is inside temp directory
      // -----------------------------
      if (!avatarPath.startsWith(tempDir + path.sep)) {
        logger.warn('[user.signup] Avatar source path escape attempt')
        res.status(400).send('Invalid avatar path')
        return
      }

      if (await helper.pathExists(avatarPath)) {
        const ext = path.extname(safeAvatar)

        // security check: restrict allowed extensions
        if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
          res.status(400).send('Invalid avatar file type')
          return
        }

        const filename = `${user._id}_${Date.now()}${ext}`
        const newPath = path.resolve(usersDir, filename)

        // -----------------------------
        // 3. Ensure destination is inside users directory
        // -----------------------------
        if (!newPath.startsWith(usersDir + path.sep)) {
          logger.warn('[user.signup] Avatar destination path escape attempt')
          res.status(400).send('Invalid avatar destination')
          return
        }

        await asyncFs.mkdir(usersDir, { recursive: true })
        await asyncFs.rename(avatarPath, newPath)
        try {
          await generateAvatarImageDerivatives(newPath, env.CDN_USERS, filename)
        } catch (derivativeErr) {
          // Corrupt/oversize avatar: 400 before the record ever
          // references it, and no orphan file is left behind.
          logger.warn('[user.signup] Avatar derivative generation failed', derivativeErr)
          await removeAvatarImageFiles(env.CDN_USERS, env.CDN_USERS_PRIVATE, filename)
          res.status(400).send('Invalid avatar file type')
          return
        }

        user.avatar = filename
        await user.save()
      }
    }
  } catch (err) {
    if (isDuplicateEmailError(err)) {
      res.sendStatus(200)
      return
    }
    logger.error(`[user.signup] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
    return
  }

  //
  // Send confirmation email
  //
  try {
    // R15 — purpose-bound, hashed, single-use token (accountToken).
    const rawToken = await issueAccountToken(user._id, 'confirm-email')

    // Send email

    // H-006: the emailed link is built from the configured API base URL
    // (BC_API_HOST) only — never from the request Host header, which is
    // attacker-controlled (Host-header injection). If BC_API_HOST is not
    // configured, fail safe: no link is generated and the signup follows
    // the existing mail-failure path below.
    if (!env.API_HOST) {
      throw new Error('BC_API_HOST is not configured')
    }

    const activationLink = `${helper.joinURL(env.API_HOST, 'api/confirm-email')}/${user.email}/${rawToken}`

    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: user.email,
      subject: tFor(user.language, 'ACCOUNT_ACTIVATION_SUBJECT'),
      html:
        `<div ${emailParagraphAttrs(user.language)} style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
          <p style="font-size: 16px; color: #555;">
            ${tFor(user.language, 'HELLO')} ${escapeHtml(user.fullName)},<br><br>
            ${tFor(user.language, 'ACCOUNT_ACTIVATION_LINK')}<br><br>
            <a href="${escapeHtml(activationLink)}" target="_blank">${escapeHtml(activationLink)}</a><br><br>
            ${tFor(user.language, 'REGARDS')}<br>
          </p>
        </div>`,
    }
    await mailHelper.sendMail(mailOptions)
    res.sendStatus(200)
  } catch (err) {
    if (env.AUTO_VERIFY_ON_SIGNUP) {
      logger.warn('[user.signup] Email sending failed with AUTO_VERIFY_ON_SIGNUP enabled. Activating user account for local testing:', err)
      user.verified = true
      user.verifiedAt = new Date()
      await user.save()
      res.sendStatus(200)
      return
    }

    // R13-ROB-01 - the user and confirmation token are kept when the
    // activation mail fails: deleting the just-created account while
    // answering 200 told the caller signup succeeded and left no way to
    // retry. The account stays unverified; the caller gets 503 and can
    // resend the confirmation mail via /api/resend.
    logger.error(`[user.signup] ${tDefault('SMTP_ERROR')}`, err)
    res.status(503).send(tForRequest(req, 'SMTP_ERROR'))
  }
}

/**
 * Frontend Sign Up.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 */
export const signup = async (req: Request, res: Response) => {
  await _signup(req, res, bookcarsTypes.UserType.User)
}

/**
 * Admin Sign Up.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 */
export const adminSignup = async (req: Request, res: Response) => {
  await _signup(req, res, bookcarsTypes.UserType.Admin)
}

/**
 * Create a User.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const create = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as bookcarsTypes.CreateUserPayload
  // Kept in outer scope so the duplicate-email race fallback in the
  // catch below can apply the same identity-reveal scope rules.
  let createSessionUser: env.User | undefined

  try {
    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    createSessionUser = sessionUser ?? undefined
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[user.create] Unauthorized attempt to create user by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot create user')
      return
    }
    if (
      sessionUser.type !== bookcarsTypes.UserType.Admin
      && sessionUser.type !== bookcarsTypes.UserType.Supplier
      && sessionUser.type !== bookcarsTypes.UserType.Staff
    ) {
      logger.error(`[user.create] Unsupported caller role ${sessionUser.type}`)
      res.status(403).send('Forbidden: You cannot create user')
      return
    }

    const targetType = body.type ?? bookcarsTypes.UserType.User
    if (!Object.values(bookcarsTypes.UserType).includes(targetType as bookcarsTypes.UserType)) {
      res.status(400).send('Invalid user type')
      return
    }
    if (targetType === bookcarsTypes.UserType.Staff) {
      logger.error(`[user.create] Staff creation attempted through the generic user endpoint by ${sessionUserId}`)
      res.status(403).send('Staff accounts must be created through agency membership management')
      return
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      if (targetType !== bookcarsTypes.UserType.User) {
        logger.error(`[user.create] Supplier ${sessionUserId} attempted to create user type ${targetType}`)
        res.status(403).send('Forbidden: Suppliers can only create users')
        return
      }
      const agencyId = agencySupplierId(req)
      if (body.supplier && (!helper.isValidObjectId(body.supplier) || body.supplier !== agencyId)) {
        logger.error(`[user.create] Supplier ${sessionUserId} attempted to assign a user to another supplier`)
        res.status(403).send('Forbidden: You cannot assign users to another supplier')
        return
      }
      body.supplier = agencySupplierId(req)
    }
    if (sessionUser.type === bookcarsTypes.UserType.Admin && targetType === bookcarsTypes.UserType.User && body.supplier) {
      const agency = helper.isValidObjectId(body.supplier)
        ? await User.exists({ _id: body.supplier, type: bookcarsTypes.UserType.Supplier, deletedAt: null })
        : null
      if (!agency) { res.status(400).send('INVALID_SUPPLIER: Agency not found'); return }
    }
    body.type = targetType
    // end of security check

    // R26 — malformed profile input is a 400, never a model 500.
    // Phone-only walk-in client: email is optional for client records
    // when a phone is present; supplier/admin accounts (login
    // accounts) always require a real email, and no email is ever
    // invented for a client who has none.
    const isClientRecord = targetType === bookcarsTypes.UserType.User
    const hasEmail = typeof body.email === 'string' && helper.trim(body.email, ' ').length > 0
    const hasPhone = typeof body.phone === 'string' && body.phone.trim().length > 0
    const invalidProfile = invalidUserProfileField(
      body as unknown as Record<string, unknown>,
      { emailOptional: isClientRecord && hasPhone },
    )
    if (invalidProfile) {
      // Opfix27 B - name the phone/WhatsApp rule, not a bare field name.
      res.status(400).send(invalidProfile === 'phone'
        ? INVALID_PHONE_MESSAGE
        : invalidProfile === 'whatsappNumber'
          ? 'Invalid whatsappNumber: use international format (e.g. +212612345678) or a Moroccan local number (06...) (whatsappNumber)'
          : `Invalid ${invalidProfile}`)
      return
    }
    if (isClientRecord && !hasEmail && !hasPhone) {
      res.status(400).send('Phone is required when the client has no email (phone)')
      return
    }
    // A password without an email would create a login nobody can use
    // (sign-in is by email) - refuse it instead of storing a dead
    // credential on a phone-only client record.
    if (!hasEmail && body.password) {
      res.status(400).send('Email is required to set a password (email)')
      return
    }

    // Create-user 409 fix (19 Dec 2026): pre-check the normalized
    // email against live rows (the unique index is partial on live
    // rows) so a duplicate answers the structured 409 naming the
    // field — and the existing client when in scope — instead of
    // surfacing only as an E11000 at save time. The catch below keeps
    // the same shape for the race window.
    const normalizedEmail = hasEmail && typeof body.email === 'string'
      ? helper.trim(body.email, ' ').toLowerCase()
      : undefined
    if (normalizedEmail && await User.exists({ email: normalizedEmail, deletedAt: null })) {
      await sendDuplicateEmail(req, res, sessionUser, normalizedEmail)
      return
    }

    // GA-PAR-01: fiscal identity + VAT fields belong to supplier records
    // only. On supplier creation they are validated (trimmed, length-capped,
    // vatRate 0-100) and normalised; on any other target type they are
    // stripped so they can never land on a customer record.
    if (targetType === bookcarsTypes.UserType.Supplier) {
      const fiscal = normalizeFiscalFields(body as unknown as Record<string, unknown>)
      if (!fiscal.ok) {
        res.status(400).send(fiscal.error)
        return
      }
      const fiscalTarget: Record<string, any> = {}
      applyFiscalFields(fiscalTarget, fiscal)
      for (const key of fiscal.present) {
        ;(body as unknown as Record<string, unknown>)[key] = fiscalTarget[key]
      }
      if (fiscal.present.has('vatEnabled') || fiscal.present.has('vatRate')) {
        body.vatEnabled = !!fiscalTarget.vatEnabled
        body.vatRate = fiscalTarget.vatRate
      }
    } else {
      for (const key of [...FISCAL_STRING_KEYS, 'vatEnabled', 'vatRate']) {
        delete (body as unknown as Record<string, unknown>)[key]
      }
    }

    // GA-PAR-04: client identity pack belongs to customer records
    // (type=User) only. For customers the fields are validated (malformed
    // expiry date -> 400 naming the field) and normalised; for every other
    // target type they are stripped, so staff/supplier creation cannot
    // regress or silently gain identity validation.
    if (targetType === bookcarsTypes.UserType.User) {
      const identity = normalizeClientIdentityFields(body as unknown as Record<string, unknown>)
      if (!identity.ok) {
        res.status(400).send(identity.error)
        return
      }
      const identityTarget: Record<string, any> = {}
      applyClientIdentityFields(identityTarget, identity)
      for (const key of identity.present) {
        ;(body as unknown as Record<string, unknown>)[key] = identityTarget[key]
      }
      // F5b (W2-05): the consent timestamp is server-derived — a
      // payload value is ignored, never stored.
      delete (body as unknown as Record<string, unknown>).consentAt
      const consentAt = consentAtForTransition(undefined, identityTarget.consentGiven)
      if (consentAt) {
        ;(body as unknown as Record<string, unknown>).consentAt = consentAt
      }
      // F5b (W2-18): a company client needs a company name (the merged
      // type on create is the payload type, defaulting to Individual —
      // the form always sends it).
      const mergedClientType = identityTarget.clientType ?? bookcarsTypes.ClientType.Individual
      if (mergedClientType === bookcarsTypes.ClientType.Company && !identityTarget.companyName) {
        res.status(400).send('Company name is required for company clients (companyName)')
        return
      }
      // F5b (W2-07): agency-scoped duplicate CIN / passport.
      // Create-user 409 fix: structured body naming the field and
      // the existing client (same agency by construction).
      const duplicateIdentity = await findDuplicateClientIdentityRecord(
        body.supplier,
        identityTarget.cinNumber,
        identityTarget.passportNumber,
      )
      if (duplicateIdentity) {
        sendApiError(req, res, 400, 'DUPLICATE_CLIENT_IDENTITY', {
          field: duplicateIdentity.field,
          existing: duplicateIdentity.existing,
        })
        return
      }
    } else {
      for (const key of CLIENT_IDENTITY_KEYS) {
        delete (body as unknown as Record<string, unknown>)[key]
      }
    }

    // R15 (auth P2-5) — per-path create allowlist. The old
    // `new User(body)` let ManageClients staff forge verified
    // clientDocuments, claim a Stripe customerId, set tokenVersion/
    // mustChangePassword/lockout/expireAt/trash/isSocial/contracts
    // and raw avatar/license filenames. Verification, consent
    // timestamp, document status and every token/trash field are
    // server-set; avatar/license/contracts are temp-file references
    // handled below and never stored raw. Platform commercial
    // fields (priceChangeRate/supplierCarLimit) ride only the
    // admin->supplier path (agency callers can only create clients,
    // enforced above).
    if (body.password !== undefined && body.password !== null && body.password !== '') {
      const passwordCheck = validatePassword(body.password, targetType)
      if (!passwordCheck.ok) {
        res.status(400).send(passwordCheck.message)
        return
      }
    }
    const passwordHash = body.password ? await authHelper.hashPassword(body.password) : undefined
    const { contracts } = body
    const commonFields = [
      'fullName', 'phone', 'location', 'bio', 'birthDate', 'language',
      'enableEmailNotifications',
    ]
    // Publish gate: a new agency starts hidden (publiclyListed=false)
    // unless the creator explicitly publishes it; legacy rows without
    // the flag stay listed. Non-boolean values are refused.
    const createdPubliclyListed = targetType === bookcarsTypes.UserType.Supplier
      ? newSupplierPubliclyListed(body.publiclyListed)
      : undefined
    if (createdPubliclyListed === null) {
      res.status(400).send('Invalid publiclyListed')
      return
    }
    const targetFields = targetType === bookcarsTypes.UserType.Supplier
      ? [
        'payLater', 'licenseRequired', 'minimumRentalDays', 'notifyAdminOnNewCar',
        // Admin-only path (see above): platform commercial controls.
        'priceChangeRate', 'supplierCarLimit',
        ...FISCAL_STRING_KEYS, 'vatEnabled', 'vatRate',
      ]
      : targetType === bookcarsTypes.UserType.User
        ? [...CLIENT_IDENTITY_KEYS]
        : []
    // Opfix27 B - a supplier WhatsApp given at create was validated
    // above but silently dropped; store it normalised like the
    // supplier-update path does.
    const normalizedSupplierWhatsapp = targetType === bookcarsTypes.UserType.Supplier
      ? normalizeWhatsAppNumber(body.whatsappNumber)
      : null
    const user = new User({
      ...pickUserFields(body as unknown as Record<string, unknown>, [...commonFields, ...targetFields]),
      ...(normalizedSupplierWhatsapp?.ok && normalizedSupplierWhatsapp.value
        ? { whatsappNumber: normalizedSupplierWhatsapp.value }
        : {}),
      ...(createdPubliclyListed !== undefined ? { publiclyListed: createdPubliclyListed } : {}),
      // Absent email stays absent on a phone-only client (never ''
      // or an invented address) so the partial unique index and
      // every mail path see "no email", not a fake one.
      ...(normalizedEmail ? { email: normalizedEmail } : {}),
      ...(isClientRecord
        ? { whatsappNumber: resolveClientWhatsApp(body.whatsappNumber, body.phone) }
        : {}),
      ...(passwordHash ? { password: passwordHash } : {}),
      ...(targetType === bookcarsTypes.UserType.User && body.supplier ? { supplier: body.supplier } : {}),
      type: targetType,
      verified: false,
      blacklisted: false,
      signupOrigin: 'admin',
      // A password supplied at create means the account is usable
      // now (no activation link is sent); without one it stays
      // inactive until the activation link sets a password. This
      // pairs with the uniform active check in signin/verifyToken.
      active: !!passwordHash,
    })
    await user.save()

    // R10-C07 — seed sensible return-rate defaults at agency setup
    // so a fresh agency never settles with null rates.
    // Best-effort: a seeding failure is logged, never fails the
    // creation. The late / one-way / no-show fees are left unset
    // for the owner to choose.
    if (targetType === bookcarsTypes.UserType.Supplier) {
      try {
        // R18 / D3 — mileage is UNLIMITED by default: no included-km
        // cap and no per-km price are seeded for a new agency.
        await AgencyReturnSettings.create({
          supplier: user._id,
          fuelPricePerLitre: 15,
          washFee: 50,
        })
      } catch (seedErr) {
        logger.error('[user.create] Agency return settings could not be seeded', seedErr)
      }
    }

    // contracts
    const finalContracts: bookcarsTypes.Contract[] = []
    if (contracts) {
      for (const contract of contracts) {
        if (!contract.language || !contract.file) {
          continue
        }

        // -----------------------------
        // 1. Validate language (ISO 639-1)
        // -----------------------------
        const language = contract.language.toLowerCase().trim()

        // Exactly 2 letters, a–z only
        if (!helper.validateLanguage(language)) {
          logger.warn(`[contract] Invalid ISO 639-1 language: ${contract.language}`)
          continue
        }

        // -----------------------------
        // 2. Sanitize filename (prevent traversal)
        // -----------------------------
        const safeFile = path.basename(contract.file)

        // If basename changed it, it's a traversal attempt
        if (safeFile !== contract.file) {
          logger.warn(`[contract] Directory traversal attempt (file): ${contract.file}`)
          continue
        }

        // security check: restrict allowed extensions
        const ext = path.extname(safeFile)
        if (!env.allowedContractExtensions.includes(ext.toLowerCase())) {
          res.status(400).send('Invalid contract file type')
          return
        }

        const tempDir = path.resolve(env.CDN_TEMP_CONTRACTS)
        const contractsDir = path.resolve(env.CDN_CONTRACTS)

        const tempFile = path.resolve(tempDir, safeFile)

        // Ensure source stays inside temp directory
        if (!tempFile.startsWith(tempDir + path.sep)) {
          logger.warn(`[contract] Source path escape attempt: ${tempFile}`)
          continue
        }

        if (await helper.pathExists(tempFile)) {
          const ext = path.extname(safeFile)

          const filename = `${user._id.toString()}_${language}${ext}`
          const newPath = path.resolve(contractsDir, filename)

          // Ensure destination stays inside contracts directory
          if (!newPath.startsWith(contractsDir + path.sep)) {
            logger.warn(`[contract] Destination path escape attempt: ${newPath}`)
            continue
          }

          await asyncFs.rename(tempFile, newPath)

          finalContracts.push({
            language,
            file: filename
          })
        }
      }

      user.contracts = finalContracts
      await user.save()
    }

    // avatar
    if (body.avatar) {
      // -----------------------------
      // 1️. Sanitize filename
      // -----------------------------
      const safeAvatar = path.basename(body.avatar)

      // If basename changed it, it's a traversal attempt
      if (safeAvatar !== body.avatar) {
        logger.warn('[user.create] Directory traversal attempt (avatar)')
        res.status(400).send('Invalid avatar filename')
        return
      }

      const tempDir = path.resolve(env.CDN_TEMP_USERS)
      // R34 (gap-hunt #1): the original goes to the PRIVATE users
      // store; only bounded WebP derivatives are public.
      const usersDir = path.resolve(env.CDN_USERS_PRIVATE)

      const avatarPath = path.resolve(tempDir, safeAvatar)

      // -----------------------------
      // 2️. Ensure source is inside temp directory
      // -----------------------------
      if (!avatarPath.startsWith(tempDir + path.sep)) {
        logger.warn('[user.create] Avatar source path escape attempt')
        res.status(400).send('Invalid avatar path')
        return
      }

      if (await helper.pathExists(avatarPath)) {
        const ext = path.extname(safeAvatar)

        // security check: restrict allowed extensions
        if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
          res.status(400).send('Invalid avatar file type')
          return
        }

        const filename = `${user._id}_${Date.now()}${ext}`
        const newPath = path.resolve(usersDir, filename)

        // -----------------------------
        // 3. Ensure destination is inside users directory
        // -----------------------------
        if (!newPath.startsWith(usersDir + path.sep)) {
          logger.warn('[user.create] Avatar destination path escape attempt')
          res.status(400).send('Invalid avatar destination')
          return
        }

        await asyncFs.mkdir(usersDir, { recursive: true })
        await asyncFs.rename(avatarPath, newPath)
        try {
          await generateAvatarImageDerivatives(newPath, env.CDN_USERS, filename)
        } catch (derivativeErr) {
          // Corrupt/oversize avatar: 400 before the record ever
          // references it, and no orphan file is left behind.
          logger.warn('[user.create] Avatar derivative generation failed', derivativeErr)
          await removeAvatarImageFiles(env.CDN_USERS, env.CDN_USERS_PRIVATE, filename)
          res.status(400).send('Invalid avatar file type')
          return
        }

        user.avatar = filename
        await user.save()
      }
    }

    // license
    if (body.license && user.type === bookcarsTypes.UserType.User) {
      // -----------------------------
      // 1. Sanitize filename
      // -----------------------------
      const safeLicense = path.basename(body.license)

      // If basename changed it, it's a traversal attempt
      if (safeLicense !== body.license) {
        logger.warn('[user.create] Directory traversal attempt (license)')
        res.status(400).send('Invalid license filename')
        return
      }

      const tempDir = path.resolve(env.CDN_TEMP_LICENSES)
      const licensesDir = path.resolve(env.CDN_LICENSES)

      if (!isValidLicenseCapabilityFilename(safeLicense)) {
        res.status(400).send('Invalid or expired license capability')
        return
      }

      const licensePath = path.resolve(tempDir, safeLicense)

      // -----------------------------
      // 2. Ensure source stays inside temp directory
      // -----------------------------
      if (!licensePath.startsWith(tempDir + path.sep)) {
        logger.warn('[user.create] License source path escape attempt')
        res.status(400).send('Invalid license path')
        return
      }

      if (await helper.pathExists(licensePath)) {
        // security check: restrict allowed extensions
        const ext = path.extname(safeLicense)
        if (!env.allowedLicenseExtensions.includes(ext.toLowerCase())) {
          res.status(400).send('Invalid license file type')
          return
        }

        const filename = `${user._id}${ext}`
        const newPath = path.resolve(licensesDir, filename)

        // -----------------------------
        // 3. Ensure destination stays inside licenses directory
        // -----------------------------
        if (!newPath.startsWith(licensesDir + path.sep)) {
          logger.warn('[user.create] License destination path escape attempt')
          res.status(400).send('Invalid license destination')
          return
        }

        await asyncFs.rename(licensePath, newPath)

        user.license = filename
        await user.save()
      }
    }

    if (body.password || !user.email) {
      // Phone-only client: no activation token and no mail - there is
      // no login account to activate. The record is bookable as-is;
      // adding a real email later (update) enables activation then.
      res.sendStatus(200)
      return
    }

    // R15 — purpose-bound, hashed, single-use activation token.
    const rawToken = await issueAccountToken(user._id, 'activate')

    // Send email

    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: user.email,
      subject: tFor(user.language, 'ACCOUNT_ACTIVATION_SUBJECT'),
      html:
        `<p ${emailParagraphAttrs(user.language)}>
        ${tFor(user.language, 'HELLO')}${escapeHtml(user.fullName)},<br><br>
        ${tFor(user.language, 'ACCOUNT_ACTIVATION_LINK')}<br><br>
        ${escapeHtml(`${helper.joinURL(
          user.type === bookcarsTypes.UserType.User ? env.FRONTEND_HOST : env.ADMIN_HOST,
          'activate',
        )}/?u=${encodeURIComponent(user._id.toString())}&e=${encodeURIComponent(user.email)}&t=${encodeURIComponent(rawToken)}`)}<br><br>
        ${tFor(user.language, 'REGARDS')}<br>
        </p>`,
    }

    // F5b (W2-05/07/16/18): the client record is already persisted
    // above — the activation email is a notification side effect, so a
    // mail failure (e.g. SMTP unreachable from this host) must not turn
    // the create into a 400. The caller would retry and hit the
    // duplicate-email 409 for a client that already exists. Log the
    // failure and still report success; the client can be activated
    // from the Clients page (its Token above is already stored).
    try {
      await mailHelper.sendMail(mailOptions)
    } catch (mailErr) {
      logger.error(`[user.create] ${tDefault('SMTP_ERROR')}`, mailErr)
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.create] ${tDefault('ERROR')}`, err)
    // F5b (W2-16): a duplicate email is a 409 naming the problem, not
    // the generic 400. The self-sign-up path keeps its silent 200
    // (anti-enumeration) and is untouched. Create-user 409 fix: the
    // E11000 race fallback answers the same structured body as the
    // pre-check above.
    if (isDuplicateEmailError(err)) {
      const normalizedEmail = typeof body.email === 'string'
        ? helper.trim(body.email, ' ').toLowerCase()
        : ''
      await sendDuplicateEmail(req, res, createSessionUser, normalizedEmail)
      return
    }
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check a Validation Token.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkToken = async (req: Request, res: Response) => {
  const { userId, email } = req.params

  try {
    // R13-SEC-11 — the old shape was an existence oracle: 200 vs 204
    // revealed whether an inactive, unverified user with a pending token
    // existed for a given userId+email, without presenting the token.
    // Now the answer is uniform (204) unless the caller presents the
    // token itself: the presented token is looked up first, and only a
    // matching token for an inactive user of the right type earns a 200.
    // Every caller (Activate / ResetPassword, frontend + admin) presents
    // the token from the link, so the legit flow is unchanged.
    // R15 — purpose-bound peek (activate / password-reset only; a
    // confirm-email token no longer passes here), hashed at rest,
    // legacy plaintext rows still recognised. Not consumed: the
    // activate call consumes it atomically.
    const token = helper.isValidObjectId(userId)
      ? await peekAccountToken(userId, req.params.token, ['activate', 'password-reset'])
      : null

    if (!token) {
      res.sendStatus(204)
      return
    }

    const user = await User.findOne({
      _id: new mongoose.Types.ObjectId(userId),
      email: email.toLowerCase(),
    })

    if (!user) {
      res.sendStatus(204)
      return
    }

    const type = req.params.type.toLowerCase() as bookcarsTypes.AppType

    if (
      ![bookcarsTypes.AppType.Frontend, bookcarsTypes.AppType.Admin].includes(type)
      || (type === bookcarsTypes.AppType.Admin && user.type === bookcarsTypes.UserType.User)
      || (type === bookcarsTypes.AppType.Frontend && user.type !== bookcarsTypes.UserType.User)
      || user.blacklisted
      || user.deletedAt
      // R15 — resend no longer deactivates the account, so an
      // active user holding a password-reset token is legitimate;
      // an activate token still requires an inactive account.
      // Legacy purpose-less tokens keep the old either-way proof
      // (possession of the emailed link), consumed on use.
      || (user.active && token.purpose === 'activate')
    ) {
      res.sendStatus(204)
      return
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.checkToken] ${tDefault('ERROR')} user ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete Validation Tokens.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteTokens = async (req: Request, res: Response) => {
  const { userId } = req.params
  const bodyToken: string | undefined = typeof req.body?.token === 'string' ? req.body.token : undefined

  try {
    if (!helper.isValidObjectId(userId)) {
      throw new Error('User id not valid')
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null

    // Self-service activation/reset page: prove token ownership via check-token parameters.
    // Do not allow arbitrary callers to enumerate or destroy another account's reset tokens.
    const tokenUser = await User.findById(userId).select('_id type active verified')
    if (!tokenUser || (!sessionUser || sessionUser._id.toString() !== userId)) {
      // R15 — the presented token must match a stored row (hash or
      // legacy plaintext), not an arbitrary first token of the user.
      const token = bodyToken
        ? await Token.findOne({
          user: userId,
          $or: [{ token: hashAccountToken(bodyToken) }, { token: bodyToken }],
        })
        : null
      if (!token) {
        res.status(403).send('Forbidden: You cannot delete these tokens')
        return
      }
    }

    const result = await Token.deleteMany({
      user: new mongoose.Types.ObjectId(userId),
    })

    if (result.deletedCount > 0) {
      res.sendStatus(200)
      return
    }

    res.sendStatus(400)
  } catch (err) {
    logger.error(`[user.deleteTokens] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Resend Validation email.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const resend = async (req: Request, res: Response) => {
  // Round 6: never report reset/activation success when production
  // mail only reaches the internal catcher (or is unconfigured). The
  // 503 is identical for known and unknown emails (checked before any
  // user lookup), so it leaks no account existence, and no token is
  // minted for a mail that cannot arrive. Dev mailpit is unchanged.
  if (process.env.NODE_ENV === 'production' && !env.MAIL_HEALTH.deliversToRealInboxes) {
    logger.error('[user.resend] mail not delivering in production, state=' + env.MAIL_HEALTH.state)
    res.status(503).json({
      code: 'MAIL_NOT_CONFIGURED',
      message: 'Email is not configured on this deployment; no reset or activation email was sent.',
    })
    return
  }
  const email = typeof req.params.email === 'string' ? req.params.email.trim().toLowerCase() : req.params.email

  if (!helper.isValidEmail(email)) {
    res.status(400).send(tForRequest(req, 'ERROR'))
    return
  }

  try {
    const user = await User.findOne({ email })

    if (user) {
      const type = req.params.type.toLowerCase() as bookcarsTypes.AppType

      if (
        [bookcarsTypes.AppType.Frontend, bookcarsTypes.AppType.Admin].includes(type)
        && !(type === bookcarsTypes.AppType.Admin && user.type === bookcarsTypes.UserType.User)
        && !(type === bookcarsTypes.AppType.Frontend && user.type !== bookcarsTypes.UserType.User)
        && !user.blacklisted
        && !user.deletedAt
      ) {
        // R15 (auth P2 promotion) — resend no longer deactivates
        // the account (an unauthenticated caller could repeatably
        // lock staff out), and issuing revokes prior tokens of the
        // same purpose instead of accumulating live links.

        const reset = req.params.reset === 'true'
        const rawToken = await issueAccountToken(user._id, reset ? 'password-reset' : 'activate')
        const activationOrResetLink = `${helper.joinURL(
          user.type === bookcarsTypes.UserType.User ? env.FRONTEND_HOST : env.ADMIN_HOST,
          reset ? 'reset-password' : 'activate',
        )}/?u=${encodeURIComponent(user._id.toString())}&e=${encodeURIComponent(user.email || '')}&t=${encodeURIComponent(rawToken)}`

        const mailOptions: SendMailOptions = {
          from: env.SMTP_FROM,
          to: user.email,
          subject: reset ? tFor(user.language, 'PASSWORD_RESET_SUBJECT') : tFor(user.language, 'ACCOUNT_ACTIVATION_SUBJECT'),
          html:
            `<div ${emailParagraphAttrs(user.language)} style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
              <p style="font-size: 16px; color: #555;">
                ${tFor(user.language, 'HELLO')} ${escapeHtml(user.fullName)},<br><br>
                ${reset ? tFor(user.language, 'PASSWORD_RESET_LINK') : tFor(user.language, 'ACCOUNT_ACTIVATION_LINK')}<br><br>
                <a href="${escapeHtml(activationOrResetLink)}" target="_blank">${escapeHtml(activationOrResetLink)}</a><br><br>
                ${tFor(user.language, 'REGARDS')}<br>
              </p>
            </div>`,
        }
        await mailHelper.sendMail(mailOptions)
      }
    }
  } catch (err) {
    // R13-ROB-01 - a mail failure for a known user is visible (503)
    // instead of a silent 200. Unknown users never reach sendMail, so
    // they still get 200 (enumeration resistance).
    logger.error('[user.resend] Failed to process account email request', err)
    res.sendStatus(503)
    return
  }

  res.sendStatus(200)
}

/**
 * Activate a User and set his Password.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const activate = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as bookcarsTypes.ActivatePayload
  const { userId } = body

  try {
    // R21: malformed activation body is a 400, not a 500.
    if (!helper.isValidObjectId(userId)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const user = await User.findById(userId)

    if (user && !user.blacklisted && !user.deletedAt) {
      const { password } = body
      // R15 — minimum length on the plaintext (the schema only ever
      // saw the 60-char hash), checked before consuming the token
      // so a too-short attempt does not burn the link.
      const passwordCheck = validatePassword(password, user.type)
      if (!passwordCheck.ok) {
        res.status(400).send(passwordCheck.message)
        return
      }
      // R15 — atomic single-use consume, purpose-bound
      // (activate / password-reset; never confirm-email).
      const token = await consumeAccountToken(userId, body.token, ['activate', 'password-reset'])

      if (token) {
        const passwordHash = await authHelper.hashPassword(password)
        user.password = passwordHash
        // H-007: setting a password (activation / email reset) revokes any
        // session issued before it.
        user.tokenVersion = (user.tokenVersion ?? 0) + 1

        user.active = true
        user.deactivatedAt = undefined
        user.verified = true
        // NEW-P1-01 — setting a password via the activation / reset
        // link also clears the forced-change flag: the seeded admin
        // reaches this path through the reset-password email, and
        // without the clear the account could never sign in (the
        // only other clearer, changePassword, needs a JWT the
        // flagged account cannot obtain).
        user.set('mustChangePassword', false)
        user.expireAt = undefined
        await user.save()
        // R15 — every other outstanding link dies with the reset.
        await revokeAccountTokens(user._id)

        res.sendStatus(200)
        return
      }
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[user.activate] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Sign In.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const signin = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as bookcarsTypes.SignInPayload
  const { email: emailFromBody, password, stayConnected, mobile } = body

  try {
    // R21: malformed body (non-string email/password, empty body) gets
    // the same generic 204 as every other sign-in failure — never a
    // 500, and no oracle about which field was wrong.
    if (typeof emailFromBody !== 'string' || typeof password !== 'string' || !password) {
      res.sendStatus(204)
      return
    }

    const email = helper.trim(emailFromBody, ' ').toLowerCase()

    if (!helper.isValidEmail(email)) {
      res.sendStatus(204)
      return
    }

    const user = await User.findOne({ email })
    const type = req.params.type.toLowerCase() as bookcarsTypes.AppType

    if (
      !password
      || !user
      || !user.password
      || ![bookcarsTypes.AppType.Frontend, bookcarsTypes.AppType.Admin].includes(type)
      || (type === bookcarsTypes.AppType.Admin && user.type === bookcarsTypes.UserType.User)
      || (type === bookcarsTypes.AppType.Frontend && user.type !== bookcarsTypes.UserType.User)
    ) {
      res.sendStatus(204)
      return
    }
    // R13-SEC-03 — per-account lockout, checked after the user is
    // loaded and before the password is verified: a locked account
    // answers the same generic 204 as any other failure, so nothing
    // about the account leaks (no oracle: locked vs wrong password
    // vs unknown user are indistinguishable). socialSignin is
    // token-based (Facebook/Google), there is no password to spray,
    // so this applies to password sign-in only. The IP bucket stays
    // as-is (defence in depth).
    if (user.signInLockedUntil && new Date(user.signInLockedUntil).getTime() > Date.now()) {
      res.sendStatus(204)
      return
    }
    const passwordMatch = await bcrypt.compare(password, user.password)

    if (passwordMatch) {
      // A correct password clears the throttle: the counter resets
      // to 0 and any lock clears. Best-effort — a counter write
      // failure must not fail a legitimate sign-in.
      try {
        await User.updateOne({ _id: user._id }, { $set: { failedSignInAttempts: 0 }, $unset: { signInLockedUntil: '' } })
      } catch (counterErr) {
        logger.error('[user.signin] Failed to reset sign-in throttle', counterErr)
      }
    }

    // Owner decision F-SEC-7 (GA-P10-DECISIONS-01): self-signup accounts
    // must verify their email before signing in; admin-created accounts
    // (and legacy rows without the 'self' marker) stay exempt, keeping
    // the admin-onboarding flow intact. The denial is the same 204 as
    // every other sign-in failure, so nothing about the account leaks.
    // R15 — uniform account-state enforcement: blacklisted, trashed
    // or explicitly deactivated accounts cannot sign in (generic
    // 204, no oracle). `active === false` alone only refuses Staff:
    // it is the schema default, so legacy customer/supplier/admin
    // rows carry it without having been deactivated. Self-signup
    // unverified accounts are still refused by the verified check
    // below; password-less rows cannot match a password at all.
    if (passwordMatch && (user.blacklisted || user.deletedAt || user.deactivatedAt
      || (user.type === bookcarsTypes.UserType.Staff && user.active === false))) {
      res.sendStatus(204)
      return
    }

    if (passwordMatch && user.verified === false && (user as { signupOrigin?: string }).signupOrigin === 'self') {
      res.sendStatus(204)
      return
    }

    // R13-INF-02 — an account flagged mustChangePassword (today: the
    // seeded admin, setup.ts) cannot sign in until the password has
    // been changed. Checked only after the password matched, so a
    // wrong password still answers the same 204 as any other failure
    // and nothing about the flag leaks. No token is issued here; the
    // flag is cleared by changePassword, by activate (reset link),
    // or by changePasswordForced (current-password proof, no session).
    if (passwordMatch && (user as { mustChangePassword?: boolean }).mustChangePassword) {
      res.status(403).send('MUST_CHANGE_PASSWORD: You must change your password before signing in.')
      return
    }

    if (passwordMatch) {
      // R2-C02 — fail fast: a Staff user with 0 or 2+ active agency
      // memberships would get a token that verifyToken 403s on first
      // use (RL-08). Count exactly as verifyToken does (same filter,
      // same limit(2)) and refuse here instead. Staff only — Supplier
      // (agency owner) and customer accounts have no membership check
      // in verifyToken either.
      if (user.type === bookcarsTypes.UserType.Staff) {
        const memberships = await AgencyMembership.find({
          user: user._id,
          status: bookcarsTypes.AgencyMembershipStatus.Active,
        }).select('_id').limit(2).lean()
        if (!hasUniqueActiveMembershipCount(memberships.length)) {
          res.sendStatus(204)
          return
        }
      }

      //
      // On production, authentication cookies are httpOnly, signed, secure and strict sameSite.
      // These options prevent XSS, CSRF and MITM attacks.
      // Authentication cookies are protected against XST attacks as well via allowedMethods middleware.
      //
      const cookieOptions: CookieOptions = helper.clone(env.COOKIE_OPTIONS)

      if (stayConnected) {
        //
        // R13-SEC-07 — the stay-connected cookie used to run 400 days
        // (the browser cap) while the JWT itself never expired. The
        // cookie now matches the capped 30-day JWT expiry.
        //
        cookieOptions.maxAge = authHelper.STAY_CONNECTED_JWT_EXPIRE_SECONDS * 1000
      } else {
        //
        // Cookie maxAge option is set in milliseconds.
        //
        cookieOptions.maxAge = env.JWT_EXPIRE_AT * 1000
      }

      const sid = nanoid()
      const payload: authHelper.SessionData = { id: user._id.toString(), sid, tv: user.tokenVersion ?? 0 }
      const token = await authHelper.encryptJWT(payload, stayConnected)
      // R34 (gap-hunt #5): last-login stamp + session registry row
      // (best-effort inside; never fails the sign-in).
      await recordLoginSession(req, user._id.toString(), sid, user.tokenVersion ?? 0, stayConnected)

      const loggedUser: bookcarsTypes.User = {
        _id: user._id.toString(),
        email: user.email,
        fullName: user.fullName,
        language: user.language,
        enableEmailNotifications: user.enableEmailNotifications,
        emailNotificationCategories: user.emailNotificationCategories,
        blacklisted: user.blacklisted,
        avatar: user.avatar,
        type: user.type,
        supplier: user.supplier?.toString(),
      }

      //
      // On mobile, we return the token in the response body.
      //
      if (mobile) {
        loggedUser.accessToken = token

        res
          .status(200)
          .send(loggedUser)
        return
      }

      //
      // On web, we return the token in a httpOnly, signed, secure and strict sameSite cookie.
      //
      const cookieName = authHelper.getAuthCookieName(req)

      res
        .clearCookie(cookieName)
        .cookie(cookieName, token, cookieOptions)
        .status(200)
        .send(loggedUser)
      return
    }

    // R13-SEC-03 — a wrong password counts against the ACCOUNT (not
    // the IP): at 5 failures the account locks for 15 min. Only this
    // path increments — the early 204 above (no user, no password,
    // wrong app type) never touches the counter. A targeted
    // updateOne, not a load-then-save of the whole user. Best-effort:
    // a counter write failure must not change the 204 answer.
    // NEW-P2-07 — the increment is atomic ($inc in a single
    // findOneAndUpdate returning the new count): N parallel wrong
    // passwords used to all read the same count and $set count+1,
    // so a burst counted as 1. The lock is set in a second targeted
    // update only when the freshly incremented count reaches the
    // threshold; setting the same lock twice is harmless.
    try {
      const updatedUser = await User.findOneAndUpdate(
        { _id: user._id },
        { $inc: { failedSignInAttempts: 1 } },
        { returnDocument: 'after', projection: { failedSignInAttempts: 1 } },
      ).lean()
      const attempts = updatedUser?.failedSignInAttempts ?? (user.failedSignInAttempts || 0) + 1
      if (attempts >= SIGNIN_MAX_FAILED_ATTEMPTS) {
        await User.updateOne({ _id: user._id }, { $set: { signInLockedUntil: new Date(Date.now() + SIGNIN_LOCKOUT_MS) } })
        // Id only, never the email (ROB-04 — no PII in logs).
        logger.warn('[user.signin] Account locked after repeated failed sign-in attempts', user._id.toString())
      }
    } catch (counterErr) {
      logger.error('[user.signin] Failed to record failed sign-in attempt', counterErr)
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[user.signin] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Sign In.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const socialSignin = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as bookcarsTypes.SignInPayload
  const { socialSignInType, accessToken, email: emailFromBody, fullName, avatar, stayConnected, mobile } = body

  try {
    if (!socialSignInType) {
      throw new Error('body.socialSignInType not found')
    }

    if (typeof emailFromBody !== 'string' || !emailFromBody) {
      throw new Error('body.email not found')
    }

    const email = helper.trim(emailFromBody, ' ').toLowerCase()

    if (!helper.isValidEmail(email)) {
      throw new Error('body.email is not valid')
    }

    if (!accessToken) {
      throw new Error('body.accessToken not found')
    }

    if (!(await authHelper.validateAccessToken(socialSignInType, accessToken, email))) {
      throw new Error('body.accessToken is not valid')
    }

    let user = await User.findOne({ email })

    if (user && user.type !== bookcarsTypes.UserType.User) {
      res.sendStatus(204)
      return
    }

    // R15 — same account-state wall as password sign-in (social
    // accounts are customers, so the staff-only active rule does
    // not apply; explicit deactivation does).
    if (user && (user.blacklisted || user.deletedAt || user.deactivatedAt
      || (user as { mustChangePassword?: boolean }).mustChangePassword)) {
      res.sendStatus(204)
      return
    }

    if (!user) {
      user = new User({
        email,
        fullName,
        active: true,
        verified: true,
        language: 'en',
        enableEmailNotifications: true,
        type: bookcarsTypes.UserType.User,
        blacklisted: false,
        avatar,
        isSocial: true,
      })
      await user.save()
    }

    //
    // On production, authentication cookies are httpOnly, signed, secure and strict sameSite.
    // These options prevent XSS, CSRF and MITM attacks.
    // Authentication cookies are protected against XST attacks as well via allowedMethods middleware.
    //
    const cookieOptions: CookieOptions = helper.clone(env.COOKIE_OPTIONS)

    if (stayConnected) {
      //
      // R13-SEC-07 — the stay-connected cookie used to run 400 days
      // (the browser cap) while the JWT itself never expired. The
      // cookie now matches the capped 30-day JWT expiry.
      //
      cookieOptions.maxAge = authHelper.STAY_CONNECTED_JWT_EXPIRE_SECONDS * 1000
    } else {
      //
      // Cookie maxAge option is set in milliseconds.
      //
      cookieOptions.maxAge = env.JWT_EXPIRE_AT * 1000
    }

    const sid = nanoid()
    const payload: authHelper.SessionData = { id: user._id.toString(), sid, tv: user.tokenVersion ?? 0 }
    const token = await authHelper.encryptJWT(payload, stayConnected)
    // R34 (gap-hunt #5): last-login stamp + session registry row.
    await recordLoginSession(req, user._id.toString(), sid, user.tokenVersion ?? 0, stayConnected)

    const loggedUser: bookcarsTypes.User = {
      _id: user._id.toString(),
      email: user.email,
      fullName: user.fullName,
      language: user.language,
      enableEmailNotifications: user.enableEmailNotifications,
      blacklisted: user.blacklisted,
      avatar: user.avatar,
      type: user.type,
      supplier: user.supplier?.toString(),
    }

    //
    // On mobile, we return the token in the response body.
    //
    if (mobile) {
      loggedUser.accessToken = token

      res
        .status(200)
        .send(loggedUser)
      return
    }

    //
    // On web, we return the token in a httpOnly, signed, secure and strict sameSite cookie.
    //
    const cookieName = authHelper.getAuthCookieName(req)

    res
      .clearCookie(cookieName)
      .cookie(cookieName, token, cookieOptions)
      .status(200)
      .send(loggedUser)
  } catch (err) {
    logger.error(`[user.socialSignin] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Sign out.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const signout = async (req: Request, res: Response) => {
  const cookieName = authHelper.getAuthCookieName(req)

  // H-007: revoke the presented session server-side — the current session
  // only; the user's other sessions stay valid. The token is resolved
  // exactly as in authJwt.verifyToken (signed admin/frontend cookie, or the
  // x-access-token header). An absent or invalid token keeps sign-out a
  // cookie-clearing no-op, as before.
  try {
    let sessionToken: string | undefined
    if (authHelper.isAdmin(req)) {
      sessionToken = req.signedCookies[env.ADMIN_AUTH_COOKIE_NAME]
    } else if (authHelper.isFrontend(req)) {
      sessionToken = req.signedCookies[env.FRONTEND_AUTH_COOKIE_NAME]
    } else {
      sessionToken = req.headers[env.X_ACCESS_TOKEN] as string | undefined
    }

    if (sessionToken) {
      const sessionData = await authHelper.decryptJWT(sessionToken)
      if (sessionData?.sid && helper.isValidObjectId(sessionData.id)) {
        const expireAt = sessionData.exp
          ? new Date(sessionData.exp * 1000)
          : new Date(Date.now() + authHelper.STAY_CONNECTED_JWT_EXPIRE_SECONDS * 1000) // R13-SEC-07: stay-connected tokens now expire (30 days); the fallback matches that cap, not the old 400-day cookie cap
        await RevokedSession.updateOne(
          { sid: sessionData.sid },
          { $setOnInsert: { sid: sessionData.sid, user: sessionData.id, expireAt } },
          { upsert: true },
        )
        // R34 (gap-hunt #5): the signed-out device leaves the
        // active-session list at once, not at token expiry.
        await forgetSession(sessionData.sid)
      }
    }
  } catch (err) {
    logger.info('[user.signout] Session revocation skipped', err)
  }

  res
    .clearCookie(cookieName)
    .sendStatus(200)
}

/**
 * Get Push Notification Token.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getPushToken = async (req: Request, res: Response) => {
  const { userId } = req.params

  try {
    if (!helper.isValidObjectId(userId)) {
      throw new Error('userId is not valid')
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    if (!sessionUser || (sessionUser.type !== bookcarsTypes.UserType.Admin && sessionUser._id.toString() !== userId)) {
      res.status(403).send('Forbidden: You cannot read this push token')
      return
    }

    const pushToken = await PushToken.findOne({ user: userId })
    if (pushToken) {
      res.json(pushToken.token)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[user.pushToken] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Create Push Notification Token.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createPushToken = async (req: Request, res: Response) => {
  const { userId, token } = req.params

  try {
    if (!helper.isValidObjectId(userId)) {
      throw new Error('userId is not valid')
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    if (!sessionUser || (sessionUser.type !== bookcarsTypes.UserType.Admin && sessionUser._id.toString() !== userId)) {
      res.status(403).send('Forbidden: You cannot create this push token')
      return
    }

    // GH-23 - re-registration heals: a user who reinstalls the app gets
    // a new Expo token; the old endpoint 400d because a row already
    // existed, so the stale token could never be replaced. Upsert
    // instead and reset the failure counter.
    const exist = await PushToken.findOne({ user: userId })

    if (!exist) {
      const pushToken = new PushToken({
        user: userId,
        token,
      })
      await pushToken.save()
      res.sendStatus(200)
      return
    }

    await PushToken.updateOne({ _id: exist._id }, { $set: { token, consecutiveFailures: 0, lastFailureAt: undefined, lastFailureReason: undefined } })
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.createPushToken] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete Push Notification Token.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deletePushToken = async (req: Request, res: Response) => {
  const { userId } = req.params

  try {
    if (!helper.isValidObjectId(userId)) {
      throw new Error('userId is not valid')
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    if (!sessionUser || (sessionUser.type !== bookcarsTypes.UserType.Admin && sessionUser._id.toString() !== userId)) {
      res.status(403).send('Forbidden: You cannot delete this push token')
      return
    }

    await PushToken.deleteMany({ user: userId })
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.deletePushToken] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Validate email.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const validateEmail = async (req: Request, res: Response) => {
  const { email }: bookcarsTypes.ValidateEmailPayload = req.body

  try {
    if (!helper.isValidEmail(email)) {
      res.status(400).send(tForRequest(req, 'ERROR'))
      return
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error('[user.validateEmail] Failed to validate email syntax', err)
    res.status(400).send(tForRequest(req, 'ERROR'))
  }
}

/**
 * Validate JWT token.
 *
 * @param {Request} req
 * @param {Response} res
 * @returns {*}
 */
export const validateAccessToken = async (req: Request, res: Response) => {
  res.sendStatus(200)
}

/**
 * Get Validation result as HTML.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const confirmEmail = async (req: Request, res: Response) => {
  try {
    const { token: _token, email: _email } = req.params

    if (!helper.isValidEmail(_email)) {
      throw new Error('email is not valid')
    }

    const user = await User.findOne({ email: _email.toLowerCase() })

    if (!user) {
      logger.error('[user.confirmEmail] User not found')
      res.status(204).send(tForRequest(req, 'ACCOUNT_ACTIVATION_LINK_ERROR'))
      return
    }

    // R15 — purpose-bound atomic consume (confirm-email only).
    const token = user.blacklisted || user.deletedAt
      ? null
      : await consumeAccountToken(user._id, _token, ['confirm-email'])

    // token is not found into database i.e. token may have expired
    if (!token) {
      logger.error(`[user.confirmEmail] link expired or invalid for user ${user._id}`)
      res.status(400).send(getStatusMessage(user.language, tFor(user.language, 'ACCOUNT_ACTIVATION_LINK_EXPIRED')))
      return
    }

    // if token is found then check valid user
    // not valid user
    if (user.verified) {
      // user is already verified
      res.status(200).send(getStatusMessage(user.language, tFor(user.language, 'ACCOUNT_ACTIVATION_ACCOUNT_VERIFIED')))
      return
    }

    // verify user
    // change verified to true
    user.verified = true
    user.verifiedAt = new Date()
    await user.save()
    res.status(200).send(getStatusMessage(user.language, tFor(user.language, 'ACCOUNT_ACTIVATION_SUCCESS')))
  } catch (err) {
    logger.error(`[user.confirmEmail] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Resend Validation email.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const resendLink = async (req: Request, res: Response) => {
  // Round 6: same honest gate as resend - no activation success
  // message when production mail cannot reach a real inbox.
  if (process.env.NODE_ENV === 'production' && !env.MAIL_HEALTH.deliversToRealInboxes) {
    logger.error('[user.resendLink] mail not delivering in production, state=' + env.MAIL_HEALTH.state)
    res.status(503).json({
      code: 'MAIL_NOT_CONFIGURED',
      message: 'Email is not configured on this deployment; no activation email was sent.',
    })
    return
  }
  const body = (req.body ?? {}) as bookcarsTypes.ResendLinkPayload
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : body.email

  try {
    // R26 — a malformed/non-string email is a 400 (same body as
    // user-not-found below), never a thrown 500.
    if (!email || !helper.isValidEmail(email)) {
      res.status(400).send(getStatusMessage(env.DEFAULT_LANGUAGE, tFor(env.DEFAULT_LANGUAGE, 'ACCOUNT_ACTIVATION_RESEND_ERROR')))
      return
    }

    const user = await User.findOne({ email })

    // user is not found into database
    if (!user) {
      logger.error('[user.resendLink] User not found')
      res.status(400).send(getStatusMessage(env.DEFAULT_LANGUAGE, tFor(env.DEFAULT_LANGUAGE, 'ACCOUNT_ACTIVATION_RESEND_ERROR')))
      return
    }

    // R15 — session tie: the authenticated caller may only resend
    // for itself (admins excepted), not spray confirm links at
    // arbitrary addresses.
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    if (!sessionUser || (sessionUser._id.toString() !== user._id.toString()
      && sessionUser.type !== bookcarsTypes.UserType.Admin)) {
      res.status(403).send('Forbidden: You cannot resend this link')
      return
    }

    if (user.verified) {
      // user has been already verified
      // R15 — return: the old code fell through, minted a token,
      // sent mail and attempted a second response.
      res.status(200).send(getStatusMessage(user.language, tFor(user.language, 'ACCOUNT_ACTIVATION_ACCOUNT_VERIFIED')))
      return
    }

    // H-006: fail safe when no configured API base URL exists — no token is
    // created and no link is built from the untrusted request Host header.
    if (!env.API_HOST) {
      throw new Error('BC_API_HOST is not configured')
    }

    // R15 — purpose-bound hashed token, revoking priors.
    const rawToken = await issueAccountToken(user._id, 'confirm-email')

    // Send email

    const activateLink = `${helper.joinURL(env.API_HOST, 'api/confirm-email')}/${user.email}/${rawToken}`

    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: user.email,
      subject: tFor(user.language, 'ACCOUNT_ACTIVATION_SUBJECT'),
      html:
        `<div ${emailParagraphAttrs(user.language)} style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
          <p style="font-size: 16px; color: #555;">
            ${tFor(user.language, 'HELLO')} ${escapeHtml(user.fullName)},<br><br>
            ${tFor(user.language, 'ACCOUNT_ACTIVATION_LINK')}<br><br>
            <a href="${escapeHtml(activateLink)}" target="_blank">${escapeHtml(activateLink)}</a><br><br>
            ${tFor(user.language, 'REGARDS')}<br>
          </p>
        </div>`,
    }

    await mailHelper.sendMail(mailOptions)
    res
      .status(200)
      .send(getStatusMessage(user.language, tFor(user.language, 'ACCOUNT_ACTIVATION_EMAIL_SENT_PART_1') + user.email + tFor(user.language, 'ACCOUNT_ACTIVATION_EMAIL_SENT_PART_2')))
  } catch (err) {
    logger.error(`[user.resendLink] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update User.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const update = async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as bookcarsTypes.UpdateUserPayload
    const { _id } = body

    if (!helper.isValidObjectId(_id)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const user = await User.findById(_id)

    if (!user) {
      logger.error(`[user.update] User not found: ${_id}`)
      res.sendStatus(204)
      return
    }

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const isSelf = !!sessionUser && sessionUser._id.equals(user._id)
    const agencyId = agencySupplierId(req)
    const isAuthorizedSupplierUser = !!sessionUser
      && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
      && user.type === bookcarsTypes.UserType.User
      && !!agencyId
      && user.supplier?.toString() === agencyId
      && (sessionUser.type !== bookcarsTypes.UserType.Staff
        || hasAgencyPermission(req.agency, AgencyPermission.ManageClients))
    if (!sessionUser
      || (sessionUser.type === bookcarsTypes.UserType.User && !isSelf)
      || ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
        && !isSelf
        && !isAuthorizedSupplierUser)
      || (
        sessionUser.type !== bookcarsTypes.UserType.Admin
        && sessionUser.type !== bookcarsTypes.UserType.Supplier
        && sessionUser.type !== bookcarsTypes.UserType.Staff
        && sessionUser.type !== bookcarsTypes.UserType.User
      )
    ) {
      logger.error(`[user.update] Unauthorized attempt to update user ${_id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot update user information')
      return
    }
    // end of security check

    // GA-PAR-22: a trashed client cannot be updated — not even by the
    // client themself (wall after the ownership check above, before
    // any other business validation). Staff/Supplier rows are never
    // trashed, so the wall applies to client rows only.
    if (user.type === bookcarsTypes.UserType.User && user.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }

    const {
      fullName,
      phone,
      bio,
      location,
      type,
      birthDate,
      enableEmailNotifications,
      payLater,
      licenseRequired,
      minimumRentalDays,
      priceChangeRate,
      supplierCarLimit,
      notifyAdminOnNewCar,
      blacklisted,
      active,
    } = body

    if (fullName) {
      user.fullName = fullName
    }
    // Phone-only client (ruling 21 Dec 2026): the merged record must
    // always keep a reachable contact. Clearing the phone of a client
    // with no email (and no email being added in this same update) is
    // a 400, never a contactless record. An omitted phone keeps the
    // stored one instead of wiping it.
    const payloadEmail = typeof body.email === 'string' ? helper.trim(body.email, ' ').toLowerCase() : ''
    const mergedPhone = phone !== undefined ? phone : user.phone
    if (user.type === bookcarsTypes.UserType.User && !user.email && !payloadEmail
      && !(typeof mergedPhone === 'string' && mergedPhone.trim())) {
      res.status(400).send('Phone is required when the client has no email (phone)')
      return
    }
    // Opfix27 B - a changed number must be plausible (9-15 digits);
    // the unchanged already-saved implausible number stays editable.
    if (phone !== undefined && mergedPhone && (typeof mergedPhone !== 'string' || mergedPhone.trim().length > 32
      || !phoneChangeAllowed(mergedPhone, user.phone))) {
      res.status(400).send(INVALID_PHONE_MESSAGE)
      return
    }
    // Adding a real email to a phone-only client: admin or the owning
    // agency only (never self-service - the record has no login yet),
    // format-checked, duplicate-checked with the same structured 409
    // as create. The account stays unverified/password-less until the
    // activation link is resent to the new address. An email change
    // on a record that already has one is NOT done here (existing
    // confirm-email flow owns that) and the payload value is ignored.
    if (user.type === bookcarsTypes.UserType.User && !user.email && payloadEmail) {
      if (sessionUser.type !== bookcarsTypes.UserType.Admin && !isAuthorizedSupplierUser) {
        res.status(403).send('Forbidden: You cannot add an email to this client')
        return
      }
      if (!helper.isValidEmail(payloadEmail)) {
        res.status(400).send('Invalid email')
        return
      }
      if (await User.exists({ email: payloadEmail, deletedAt: null, _id: { $ne: user._id } })) {
        await sendDuplicateEmail(req, res, sessionUser, payloadEmail)
        return
      }
      user.email = payloadEmail
    }
    // Client WhatsApp: explicit value wins (normalised, invalid is a
    // 400); an explicit empty value or a missing stored value defaults
    // to the phone. Supplier WhatsApp keeps its own endpoint.
    if (user.type === bookcarsTypes.UserType.User) {
      if (body.whatsappNumber !== undefined) {
        if (typeof body.whatsappNumber !== 'string'
          || (body.whatsappNumber.trim() && !whatsappChangeAllowed(body.whatsappNumber, user.whatsappNumber))) {
          res.status(400).send('Invalid whatsappNumber: use international format (e.g. +212612345678) or a Moroccan local number (06...) (whatsappNumber)')
          return
        }
        // Unchanged legacy value: keep the stored string exactly so
        // the save never rewrites (or re-validates) it.
        user.whatsappNumber = body.whatsappNumber.trim()
          && body.whatsappNumber.trim() === user.whatsappNumber?.trim()
          ? user.whatsappNumber
          : resolveClientWhatsApp(body.whatsappNumber, mergedPhone)
      } else if (!user.whatsappNumber && mergedPhone) {
        user.whatsappNumber = resolveClientWhatsApp(undefined, mergedPhone)
      }
    }
    // R28 #7: a provided phone is stored digit-normalised (Arabic-
    // Indic -> ASCII) even when it is the same number as stored.
    if (phone !== undefined) {
      user.phone = typeof mergedPhone === 'string' ? normalizePhone(mergedPhone) : mergedPhone
    }
    user.location = location
    user.bio = bio
    user.birthDate = birthDate ? new Date(birthDate) : undefined
    if (typeof enableEmailNotifications !== 'undefined') {
      user.enableEmailNotifications = enableEmailNotifications
    }
    // H-008 (hardening Wave 2): the supplier-commercial fields below only
    // have meaning on a supplier's own record - checkout and pricing read
    // them from the supplier, never from a customer (verified Wave 1).
    // They are applied only when the target account is a supplier and the
    // actor is the platform admin or that supplier themself; on any other
    // target they are ignored, so they can no longer be written onto (or
    // wiped from) customer records through this endpoint.
    // R10 user lane: the commercial fields follow the MERGED type.
    // An admin converting a customer to Supplier in this same payload
    // sets payLater/minimumRentalDays/licenseRequired in the same
    // form; keying on the stored type silently dropped them (the
    // type change is only applied at the end, below). Only an admin
    // payload type counts — a customer claiming Supplier in the body
    // still cannot write commercial fields onto its own record.
    const mergedType = sessionUser.type === bookcarsTypes.UserType.Admin && type
      ? type
      : user.type
    const canEditSupplierCommercial = mergedType === bookcarsTypes.UserType.Supplier
      && (sessionUser.type === bookcarsTypes.UserType.Admin || isSelf)
    if (canEditSupplierCommercial) {
      // GA-PAR-01: fiscal identity + VAT, same guard as the other
      // supplier-commercial fields (supplier target, admin or self only).
      const fiscal = normalizeFiscalFields(body as unknown as Record<string, unknown>)
      if (!fiscal.ok) {
        res.status(400).send(fiscal.error)
        return
      }
      applyFiscalFields(user as unknown as Record<string, any>, fiscal)
      // R24: same strict JSON-number rule as supplier update.
      const numericChecks: [string, unknown][] = [['minimumRentalDays', minimumRentalDays]]
      if (sessionUser.type === bookcarsTypes.UserType.Admin) {
        numericChecks.push(['priceChangeRate', priceChangeRate], ['supplierCarLimit', supplierCarLimit])
      }
      const invalidNumeric = numericChecks.find(([, v]) => v !== undefined && v !== null && v !== '' && (typeof v !== 'number' || !Number.isFinite(v)))
      if (invalidNumeric) {
        res.status(400).send(`Invalid ${invalidNumeric[0]}`)
        return
      }
      user.minimumRentalDays = minimumRentalDays
      // R15 (auth P2-6) — platform commercial controls are
      // admin-only even on this path: a supplier editing itself
      // keeps its stored cap/rate.
      if (sessionUser.type === bookcarsTypes.UserType.Admin) {
        user.priceChangeRate = priceChangeRate
        user.supplierCarLimit = supplierCarLimit
      }
      user.notifyAdminOnNewCar = notifyAdminOnNewCar
      if (typeof payLater !== 'undefined') {
        user.payLater = payLater
      }
      if (typeof licenseRequired !== 'undefined') {
        user.licenseRequired = licenseRequired
      }
    }
    // R15 — blacklisting a supplier/admin/staff account is
    // admin-only (a supplier must not clear its own blacklist);
    // an authorised agency caller may still blacklist its own
    // client. Newly blacklisting bumps tokenVersion so live
    // sessions die immediately.
    if (typeof blacklisted !== 'undefined'
      && (sessionUser.type === bookcarsTypes.UserType.Admin
        || (isAuthorizedSupplierUser && user.type === bookcarsTypes.UserType.User))) {
      const wasBlacklisted = !!user.blacklisted
      user.blacklisted = blacklisted
      if (blacklisted && !wasBlacklisted) {
        user.tokenVersion = (user.tokenVersion ?? 0) + 1
      }
    }
    // R15 gate repair — explicit deactivation toggle. Admin may
    // deactivate/reactivate any account; an authorised agency
    // caller may do the same for its own client. Never
    // self-service (a deactivated account must not reactivate
    // itself, and self-deactivation is not a supported flow).
    // Deactivation stamps deactivatedAt (the wall key — legacy
    // active:false rows without the stamp keep working) and bumps
    // tokenVersion so live sessions die immediately; reactivation
    // clears the stamp.
    if (typeof active !== 'undefined' && !isSelf
      && (sessionUser.type === bookcarsTypes.UserType.Admin
        || (isAuthorizedSupplierUser && user.type === bookcarsTypes.UserType.User))) {
      if (active === false) {
        if (!user.deactivatedAt) {
          user.deactivatedAt = new Date()
          user.tokenVersion = (user.tokenVersion ?? 0) + 1
        }
        user.active = false
      } else if (active === true) {
        user.active = true
        user.deactivatedAt = undefined
      }
    }
    // GA-PAR-04: client identity pack — customer records only, edited by
    // the platform admin or an agency caller already authorised for this
    // client (ManageClients was enforced for staff above). Partial-PUT
    // preservation (H-026): only keys present in the payload are applied.
    // `clientStatus` never touches `blacklisted` / `active` (decision N5).
    if (user.type === bookcarsTypes.UserType.User
      && (sessionUser.type === bookcarsTypes.UserType.Admin || isAuthorizedSupplierUser)) {
      const identity = normalizeClientIdentityFields(body as unknown as Record<string, unknown>)
      if (!identity.ok) {
        res.status(400).send(identity.error)
        return
      }
      // F5b (W2-05): the consent timestamp follows the transition from
      // the STORED value — computed before the apply below mutates it.
      // A payload `consentAt` is never read.
      const consentAt = consentAtForTransition(
        user.consentGiven,
        identity.present.has('consentGiven') ? identity.value.consentGiven : undefined,
      )
      applyClientIdentityFields(user as unknown as Record<string, any>, identity)
      if (typeof consentAt !== 'undefined') {
        user.consentAt = consentAt
      }
      // F5b (W2-18): company-name requirement against the MERGED type
      // (payload type when present, stored type otherwise) and the
      // MERGED company name (payload when present, stored otherwise).
      const mergedClientType = identity.value.clientType ?? user.clientType
      const mergedCompanyName = identity.present.has('companyName') ? identity.value.companyName : user.companyName
      if (mergedClientType === bookcarsTypes.ClientType.Company && !mergedCompanyName) {
        res.status(400).send('Company name is required for company clients (companyName)')
        return
      }
      // F5b (W2-07): agency-scoped duplicate CIN / passport, excluding
      // this client (an unchanged own number is not a duplicate).
      if (identity.present.has('cinNumber') || identity.present.has('passportNumber')) {
        const duplicateIdentity = await findDuplicateClientIdentityRecord(
          user.supplier?.toString(),
          identity.present.has('cinNumber') ? identity.value.cinNumber : undefined,
          identity.present.has('passportNumber') ? identity.value.passportNumber : undefined,
          user._id.toString(),
        )
        if (duplicateIdentity) {
          sendApiError(req, res, 400, 'DUPLICATE_CLIENT_IDENTITY', {
            field: duplicateIdentity.field,
            existing: duplicateIdentity.existing,
          })
          return
        }
      }
    }
    // only admins can update user type
    if (sessionUser.type === bookcarsTypes.UserType.Admin) {
      if (type === bookcarsTypes.UserType.Staff) {
        res.status(403).send('Staff accounts must be managed through agency membership management')
        return
      }
      if (type && type !== user.type) {
        // Wave D (auth P3-8) — a type change revokes live sessions,
        // drops orphaned agency memberships, and never removes the
        // last platform admin.
        if (user.type === bookcarsTypes.UserType.Admin
          && await User.countDocuments({ type: bookcarsTypes.UserType.Admin }) <= 1) {
          res.status(409).send('LAST_ADMIN: The last platform admin cannot change type.')
          return
        }
        user.type = type as bookcarsTypes.UserType
        user.tokenVersion = (user.tokenVersion ?? 0) + 1
        await AgencyMembership.deleteMany({ user: user._id })
      }
    }
    await user.save()
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.update] ${tDefault('ERROR')}`, { body: req.body, err })
    // Add-email race: same structured 409 as create, not a 500.
    if (isDuplicateEmailError(err) && typeof req.body?.email === 'string' && req.body.email.trim()) {
      await sendDuplicateEmail(
        req,
        res,
        req.user ? { _id: req.user._id, type: req.user.type } : undefined,
        helper.trim(req.body.email, ' ').toLowerCase(),
      )
      return
    }
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update email notifications setting.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateEmailNotifications = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as bookcarsTypes.UpdateEmailNotificationsPayload

  try {
    const { _id } = body

    if (!helper.isValidObjectId(_id)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const user = await User.findById(_id)

    if (!user) {
      logger.error('[user.updateEmailNotifications] User not found:', body._id)
      res.sendStatus(204)
      return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const agencyId = agencySupplierId(req)
    const canUpdate = !!sessionUser && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || sessionUser._id.equals(user._id)
      || ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
        && user.type === bookcarsTypes.UserType.User
        && !!agencyId
        && user.supplier?.toString() === agencyId
        && (sessionUser.type !== bookcarsTypes.UserType.Staff
          || hasAgencyPermission(req.agency, AgencyPermission.ManageClients)))
    )
    if (!canUpdate) {
      res.status(403).send('Forbidden: You cannot update this user notification setting')
      return
    }

    // GA-PAR-13 (#43): partial-PUT preservation (H-026 pattern) — an
    // omitted field keeps its stored value. The master boolean's
    // behaviour for callers that send it is exactly as before; the
    // per-category object merges key-by-key over the stored values
    // (defaults all true), accepting boolean values only.
    const { enableEmailNotifications, emailNotificationCategories } = body
    if (typeof enableEmailNotifications !== 'undefined') {
      user.enableEmailNotifications = enableEmailNotifications
    }
    if (typeof emailNotificationCategories !== 'undefined') {
      if (typeof emailNotificationCategories !== 'object' || emailNotificationCategories === null) {
        res.status(400).send('Invalid email notification categories')
        return
      }
      const keys: (keyof bookcarsTypes.EmailNotificationCategories)[] = [
        'returnsDue', 'carDueDates', 'signedContracts', 'weeklyRecap', 'tips', 'news',
      ]
      const merged: bookcarsTypes.EmailNotificationCategories = { ...(user.emailNotificationCategories || {}) }
      for (const key of keys) {
        const val = (emailNotificationCategories as Record<string, unknown>)[key]
        if (typeof val !== 'undefined') {
          if (typeof val !== 'boolean') {
            res.status(400).send('Invalid email notification categories')
            return
          }
          merged[key] = val
        }
      }
      user.emailNotificationCategories = merged
    }
    await user.save()

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.updateEmailNotifications] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update language.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateLanguage = async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as bookcarsTypes.UpdateLanguagePayload
    const { id, language } = body

    if (!helper.isValidObjectId(id)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const user = await User.findById(id)
    if (!user) {
      logger.error('[user.updateLanguage] User not found:', id)
      res.sendStatus(204)
      return
    }

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser) {
      logger.error(`[user.updateLanguage] Invalid session user: ${sessionUserId}`)
      res.status(403).send('Forbidden: Invalid session')
      return
    }
    // users can only update their own language
    if (
      [
        bookcarsTypes.UserType.User,
        bookcarsTypes.UserType.Supplier,
        bookcarsTypes.UserType.Staff,
      ].includes(sessionUser.type as bookcarsTypes.UserType)
      && sessionUserId !== user._id.toString()
    ) {
      logger.error(`[user.updateLanguage] User ${sessionUserId} tried to update another user's language`)
      res.status(403).send('Forbidden: You cannot update another user')
      return
    }
    // end of security check

    if (!helper.validateLanguage(language)) {
      throw new Error('Invalid language code')
    }

    user.language = language
    await user.save()
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.updateLanguage] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get User by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getUser = async (req: Request, res: Response) => {
  const { id } = req.params
  try {
    if (!helper.isValidObjectId(id)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const user = await User.findById(id, {
      supplier: 1,
      email: 1,
      phone: 1,
      whatsappNumber: 1,
      fullName: 1,
      verified: 1,
      language: 1,
      enableEmailNotifications: 1,
      emailNotificationCategories: 1,
      avatar: 1,
      bio: 1,
      location: 1,
      type: 1,
      blacklisted: 1,
      birthDate: 1,
      payLater: 1,
      customerId: 1,
      licenseRequired: 1,
      license: 1,
      cinNumber: 1,
      cinExpiry: 1,
      passportNumber: 1,
      passportExpiry: 1,
      licenseNumber: 1,
      licenseExpiry: 1,
      clientType: 1,
      clientStatus: 1,
      companyName: 1,
      companyRegistration: 1,
      companyContactName: 1,
      companyIce: 1,
      consentGiven: 1,
      consentAt: 1,
      consentScope: 1,
      clientDocuments: 1,
      minimumRentalDays: 1,
      priceChangeRate: 1,
      supplierCarLimit: 1,
      notifyAdminOnNewCar: 1,
      // GA-PAR-22: single-gets return the trash fields + full history
      // to agency/admin callers (§3).
      deletedAt: 1,
      deletedBy: 1,
      deleteReason: 1,
      trashHistory: 1,
    }).lean()

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUserType = req.user?.type

    const isSelf = sessionUserId === id
    const isSupplierUser = sessionUserType === bookcarsTypes.UserType.Supplier
      && user?.type === bookcarsTypes.UserType.User
      && user?.supplier?.toString() === sessionUserId
    const isStaffSelf = sessionUserType === bookcarsTypes.UserType.Staff && isSelf
    const isStaffAgencyCustomer = sessionUserType === bookcarsTypes.UserType.Staff
      && user?.type === bookcarsTypes.UserType.User
      && !!user.supplier
      && agencySupplierId(req) === user.supplier.toString()
      && hasAgencyPermission(req.agency, AgencyPermission.ReadClients)

    // GA hardening Wave 5: an agency owner must be able to resolve staff who
    // hold an active membership in their agency (e.g. Approbations requester
    // names), and staff must be able to resolve their own agency owner. Both
    // stay inside the agency boundary; the projection above is unchanged.
    let isSupplierAgencyStaff = false
    if (sessionUserType === bookcarsTypes.UserType.Supplier && !isSelf && user?.type === bookcarsTypes.UserType.Staff) {
      isSupplierAgencyStaff = !!(await AgencyMembership.exists({
        supplier: sessionUserId,
        user: id,
        status: bookcarsTypes.AgencyMembershipStatus.Active,
      }))
    }
    const isStaffAgencyOwner = sessionUserType === bookcarsTypes.UserType.Staff
      && user?.type === bookcarsTypes.UserType.Supplier
      && agencySupplierId(req) === id

    if (user && isStaffAgencyCustomer && !hasAgencyPermission(req.agency, AgencyPermission.ReadPrivateDocuments)) {
      user.license = undefined
      // GA-PAR-04: identity numbers/documents get the same PII treatment
      // as the licence file for staff without ReadPrivateDocuments.
      user.cinNumber = undefined
      user.passportNumber = undefined
      user.licenseNumber = undefined
      user.clientDocuments = undefined
    }

    if (
      (sessionUserType === bookcarsTypes.UserType.User && !isSelf)
      || (sessionUserType === bookcarsTypes.UserType.Staff && !isStaffSelf && !isStaffAgencyCustomer && !isStaffAgencyOwner)
    ) {
      logger.error(`[user.getUser] Forbidden: user ${sessionUserId} tried to read user ${id}`)
      res.status(403).send('Forbidden')
      return
    }

    if (
      sessionUserType === bookcarsTypes.UserType.Supplier && !isSelf && !isSupplierUser && !isSupplierAgencyStaff
    ) {
      logger.error(`[user.getUser] Forbidden: supplier ${sessionUserId} tried to read user ${id}`)
      res.status(403).send('Forbidden')
      return
    }
    // end of security check

    // GA-PAR-22: a trashed client row is never returned to a customer
    // caller — not even to the client themself (silent 204). The
    // owning agency / platform admin see the full row above.
    if (user?.type === bookcarsTypes.UserType.User && user.deletedAt
      && !isSupplierUser && !isStaffAgencyCustomer && sessionUserType !== bookcarsTypes.UserType.Admin) {
      res.sendStatus(204)
      return
    }

    if (!user) {
      logger.error('[user.getUser] User not found:', id)
      res.sendStatus(204)
      return
    }

    res.json(user)
  } catch (err) {
    logger.error(`[user.getUser] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Upload avatar to temp folder.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createAvatar = async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      throw new Error('[user.createAvatar] req.file not found')
    }

    const filename = `${req.user?._id}_${helper.getFilenameWithoutExtension(req.file.originalname)}_${nanoid()}_${Date.now()}${path.extname(req.file.originalname)}`
    const filepath = path.join(env.CDN_TEMP_USERS, filename)

    // security check: restrict allowed extensions
    const ext = path.extname(filename)
    if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
      res.status(400).send('Invalid avatar file type')
      return
    }

    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid avatar file type')
      return
    }

    // R34 (gap-hunt #1): bounded decode at the temp door too — a
    // corrupt/oversize image is a 400 before it is stored, so it
    // can never be promoted into a referenced avatar later.
    try {
      await assertDecodableImage(req.file.buffer)
    } catch {
      res.status(400).send('Invalid avatar file type')
      return
    }

    await asyncFs.writeFile(filepath, req.file.buffer)
    res.json(filename)
  } catch (err) {
    logger.error(`[user.createAvatar] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update avatar.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateAvatar = async (req: Request, res: Response) => {
  const { userId } = req.params

  try {
    if (!req.file) {
      const msg = 'req.file not found'
      logger.error(`[user.updateAvatar] ${msg}`)
      res.status(400).send(msg)
      return
    }

    const user = await User.findById(userId)

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const canManageAvatar = !!sessionUser && !!user && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || sessionUser._id.equals(user._id)
      || (sessionUser.type === bookcarsTypes.UserType.Supplier
        && user.type === bookcarsTypes.UserType.User
        && user.supplier?.equals(sessionUser._id))
    )
    if (!canManageAvatar || !user) {
      res.status(403).send('Forbidden: You cannot update this avatar')
      return
    }

    // GA-PAR-22: a trashed client's avatar cannot change.
    if (user.type === bookcarsTypes.UserType.User && user.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }

    const previousAvatar = user.avatar
    const filename = `${user._id}_${Date.now()}${path.extname(req.file.originalname)}`
    // R34 (gap-hunt #1): original to the PRIVATE users store,
    // bounded WebP derivatives public (like car photos, R33).
    const filepath = path.join(env.CDN_USERS_PRIVATE, filename)

    // Validate BEFORE touching the stored file: a rejected upload
    // must leave the current avatar file and record intact.
    // security check: restrict allowed extensions
    const ext = path.extname(filename)
    if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
      res.status(400).send('Invalid avatar file type')
      return
    }

    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid avatar file type')
      return
    }

    await asyncFs.mkdir(env.CDN_USERS_PRIVATE, { recursive: true })
    await asyncFs.writeFile(filepath, req.file.buffer)
    try {
      await generateAvatarImageDerivatives(filepath, env.CDN_USERS, filename)
    } catch (derivativeErr) {
      // Corrupt/oversize replacement: 400, previous avatar and
      // record intact, no orphan private/public file.
      logger.warn('[user.updateAvatar] Avatar derivative generation failed', derivativeErr)
      await removeAvatarImageFiles(env.CDN_USERS, env.CDN_USERS_PRIVATE, filename).catch(() => undefined)
      res.status(400).send('Invalid avatar file type')
      return
    }
    try {
      user.avatar = filename
      await user.save()
    } catch (saveErr) {
      // The record still points at the previous avatar; do not
      // leave the unreferenced new files behind.
      await removeAvatarImageFiles(env.CDN_USERS, env.CDN_USERS_PRIVATE, filename).catch(() => undefined)
      throw saveErr
    }
    if (previousAvatar && previousAvatar !== filename) {
      // Private original + derivatives + any legacy public
      // original; shared default avatars are never removed.
      await removeAvatarImageFiles(env.CDN_USERS, env.CDN_USERS_PRIVATE, previousAvatar).catch((unlinkErr) => {
        logger.warn(`[user.updateAvatar] Failed to delete previous avatar for user ${userId}`, unlinkErr)
      })
    }
    res.json(filename)
  } catch (err) {
    logger.error(`[user.updateAvatar] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete avatar.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteAvatar = async (req: Request, res: Response) => {
  const { userId } = req.params

  try {
    const user = await User.findById(userId)

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const canManageAvatar = !!sessionUser && !!user && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || sessionUser._id.equals(user._id)
      || (sessionUser.type === bookcarsTypes.UserType.Supplier
        && user.type === bookcarsTypes.UserType.User
        && user.supplier?.equals(sessionUser._id))
    )
    if (!canManageAvatar || !user) {
      res.status(403).send('Forbidden: You cannot delete this avatar')
      return
    }

    // GA-PAR-22: a trashed client's avatar cannot be deleted.
    if (user.type === bookcarsTypes.UserType.User && user.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }
    if (user.avatar) {
      // R34: private original + derivatives + legacy public
      // original (shared defaults are kept).
      await removeAvatarImageFiles(env.CDN_USERS, env.CDN_USERS_PRIVATE, user.avatar)
    }
    await User.updateOne({ _id: user._id }, { $unset: { avatar: '' } })
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.deleteAvatar] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete temp avatar.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteTempAvatar = async (req: Request, res: Response) => {
  const { avatar } = req.params

  try {
    // prevent null bytes
    if (avatar.includes('\0')) {
      res.status(400).send('Invalid filename')
      return
    }

    const sessionUser = req.user
    if (!sessionUser || !canDeleteOwnedTempFile(sessionUser, avatar)) {
      res.status(403).send('Forbidden')
      return
    }

    const baseDir = path.resolve(env.CDN_TEMP_USERS)
    const targetPath = path.resolve(baseDir, avatar)

    // critical security check: prevent directory traversal
    if (!targetPath.startsWith(baseDir + path.sep)) {
      logger.warn('[user.deleteTempAvatar] Directory traversal attempt')
      res.status(403).send('Forbidden')
      return
    }

    if (await helper.pathExists(targetPath)) {
      await asyncFs.unlink(targetPath)
    } else {
      throw new Error(`[user.deleteTempAvatar] temp avatar ${avatar} not found`)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.deleteTempAvatar] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Change password.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const changePassword = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as bookcarsTypes.ChangePasswordPayload
  const {
    _id,
    password: currentPassword,
    newPassword,
    strict,
  } = body

  try {
    if (!helper.isValidObjectId(_id)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const user = await User.findOne({ _id })
    if (!user) {
      logger.error('[user.changePassword] User not found:', _id)
      res.sendStatus(204)
      return
    }

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)

    const isSelf = !!sessionUser && sessionUser._id.equals(user._id)
    const isAdmin = !!sessionUser && sessionUser.type === bookcarsTypes.UserType.Admin
    const isAuthorizedSupplierUser = !!sessionUser
      && sessionUser.type === bookcarsTypes.UserType.Supplier
      && user.type === bookcarsTypes.UserType.User
      && user.supplier?.equals(sessionUser._id)

    const isAuthorized = isAdmin || isSelf || isAuthorizedSupplierUser

    if (!sessionUser || !isAuthorized) {
      logger.error(`[user.changePassword] Unauthorized attempt to change user password ${_id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot change user password')
      return
    }
    // end of security check

    // R33 (gap-hunt #4) - same password floor as every set path,
    // by the target account's type (client 8+, privileged 10+,
    // common refused). The current password is never re-judged:
    // an existing weak password can always be changed away from.
    const passwordCheck = validatePassword(newPassword, user.type)
    if (!passwordCheck.ok) {
      res.status(400).send(passwordCheck.message)
      return
    }

    // Social accounts do not require current password
    const isSocial = !!user.isSocial && !user.password
    const requireCurrentPassword = strict || (isSelf && !isSocial)
    if (requireCurrentPassword && !user.password) {
      logger.error('[user.changePassword] User.password not found:', _id)
      res.sendStatus(204)
      return
    }

    const _changePassword = async () => {
      const password = newPassword
      const passwordHash = await authHelper.hashPassword(password)
      user.password = passwordHash
      // H-007: a password change revokes every session issued so far.
      user.tokenVersion = (user.tokenVersion ?? 0) + 1
      // R13-INF-02 — a successful password change clears the forced-
      // change flag, so the account can sign in again.
      user.set('mustChangePassword', false)
      await user.save()
      // R15 — outstanding account links die with the password change.
      await revokeAccountTokens(user._id)
      res.sendStatus(200)
    }

    if (requireCurrentPassword) {
      // R22 — a non-string current password made bcrypt throw (500);
      // it is simply a wrong password: same generic 204.
      if (typeof currentPassword !== 'string') {
        res.sendStatus(204)
        return
      }
      const passwordMatch = await bcrypt.compare(currentPassword, user.password!)
      if (passwordMatch) {
        await _changePassword()
        return
      }

      res.sendStatus(204)
      return
    }

    return await _changePassword()
  } catch (err) {
    logger.error(`[user.changePassword] ${tDefault('ERROR')} ${_id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * NEW-P1-01 — Change the password of a flagged account without a
 * session. The seeded admin (setup.ts) is flagged mustChangePassword,
 * sign-in refuses it, and the only other clearer (changePassword)
 * needs a JWT the flagged account cannot obtain. The credential here
 * is the current password itself (the one-time password from the
 * setup log), verified with bcrypt — the same check changePassword
 * performs for a signed-in self change. It only ever runs while the
 * flag is set, only for the account whose password matches, and it
 * clears the flag and bumps tokenVersion (H-007) on success. No
 * token is issued and failures answer the same generic 204 as every
 * other sign-in failure, so nothing about the account leaks. The
 * one-time password is 128-bit random and the route is rate-limited
 * like sign-in, so online guessing is infeasible. This is the
 * in-product path that works before any mailbox is configured;
 * activate (reset link) clears the flag too, once SMTP is real.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const changePasswordForced = async (req: Request, res: Response) => {
  const { email: emailFromBody, password: currentPassword, newPassword } = req.body as {
    email?: unknown
    password?: unknown
    newPassword?: unknown
  }

  try {
    if (typeof emailFromBody !== 'string' || !helper.isValidEmail(helper.trim(emailFromBody, ' '))) {
      res.sendStatus(204)
      return
    }
    const email = helper.trim(emailFromBody, ' ').toLowerCase()

    if (typeof currentPassword !== 'string' || !currentPassword
      || !validatePassword(newPassword, bookcarsTypes.UserType.User).ok) {
      res.sendStatus(204)
      return
    }

    const user = await User.findOne({ email })
    if (!user || !user.password || !(user as { mustChangePassword?: boolean }).mustChangePassword) {
      // Unknown user, social account, or an account that is not
      // flagged: same generic 204, nothing leaks. Wave D (auth
      // P3-1) — run a dummy bcrypt compare so the flagged path is
      // not distinguishable by timing.
      await bcrypt.compare(currentPassword, DUMMY_PASSWORD_HASH)
      res.sendStatus(204)
      return
    }
    if (user.signInLockedUntil && new Date(user.signInLockedUntil).getTime() > Date.now()) {
      await bcrypt.compare(currentPassword, DUMMY_PASSWORD_HASH)
      res.sendStatus(204)
      return
    }

    const passwordMatch = await bcrypt.compare(currentPassword, user.password)
    if (!passwordMatch) {
      // Wave D (auth P3-1) — failures count against the same
      // per-account lockout as sign-in.
      try {
        const updatedUser = await User.findOneAndUpdate(
          { _id: user._id },
          { $inc: { failedSignInAttempts: 1 } },
          { returnDocument: 'after', projection: { failedSignInAttempts: 1 } },
        ).lean()
        const attempts = updatedUser?.failedSignInAttempts ?? (user.failedSignInAttempts || 0) + 1
        if (attempts >= SIGNIN_MAX_FAILED_ATTEMPTS) {
          await User.updateOne({ _id: user._id }, { $set: { signInLockedUntil: new Date(Date.now() + SIGNIN_LOCKOUT_MS) } })
        }
      } catch (counterErr) {
        logger.error('[user.changePasswordForced] Failed to record failed attempt', counterErr)
      }
      res.sendStatus(204)
      return
    }
    if (!validatePassword(newPassword, user.type).ok) {
      // R33 - privileged floor (10+) for Admin/Supplier/Staff forced
      // changes; same generic 204, the flag stays set for a retry
      // with a stronger password.
      res.sendStatus(204)
      return
    }
    if (newPassword === currentPassword) {
      // A forced change that keeps the one-time password is no change.
      res.sendStatus(204)
      return
    }

    const passwordHash = await authHelper.hashPassword(newPassword as string)
    user.password = passwordHash
    user.failedSignInAttempts = 0
    user.signInLockedUntil = undefined
    // H-007: a password change revokes every session issued so far.
    user.tokenVersion = (user.tokenVersion ?? 0) + 1
    // NEW-P1-01 — the forced change clears the flag, so the account
    // can sign in again.
    user.set('mustChangePassword', false)
    await user.save()
    await revokeAccountTokens(user._id)
    res.sendStatus(200)
  } catch (err) {
    logger.error('[user.changePasswordForced] ' + tDefault('ERROR'), err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check password.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkPassword = async (req: Request, res: Response) => {
  const { id } = req.params
  // H-005: the password travels in the JSON body only, never in the
  // URL. The legacy GET variant was removed 2026-12-07 (R13-SEC-02).
  const password = (req.body as { password?: unknown } | undefined)?.password

  try {
    if (!helper.isValidObjectId(id)) {
      // Validation failure, not a server error (ROB-06).
      res.status(400).send('User id is not valid')
      return
    }

    if (typeof password !== 'string' || !password) {
      res.status(400).send('Password is not valid')
      return
    }

    const user = await User.findById(id)
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const canCheckPassword = !!sessionUser && !!user && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || sessionUser._id.equals(user._id)
      || (sessionUser.type === bookcarsTypes.UserType.Supplier
        && user.type === bookcarsTypes.UserType.User
        && user.supplier?.equals(sessionUser._id))
    )
    if (!canCheckPassword) {
      res.status(403).send('Forbidden: You cannot check this password')
      return
    }
    if (user) {
      if (!user.password) {
        logger.error('[user.changePassword] User.password not found')
        res.sendStatus(204)
        return
      }

      const passwordMatch = await bcrypt.compare(password, user.password)
      if (passwordMatch) {
        res.sendStatus(200)
        return
      }

      res.sendStatus(204)
      return
    }

    logger.error('[user.checkPassword] User not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[user.checkPassword] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Users.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getUsers = async (req: Request, res: Response) => {
  try {
    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      res.status(403).send('Forbidden: You cannot fetch users')
      return
    }
    // end of security check

    const keyword = escapeStringRegexp(normalizeDigits(String(req.query.s || ''))) // R28 #7: Arabic-Indic search digits match ASCII stored phones
    const options = 'i'
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 2000)
    const body = (req.body ?? {}) as bookcarsTypes.GetUsersBody
    const { types, user: userId, filters, supplier: supplierFilter, bookableOnly } = body || ({} as bookcarsTypes.GetUsersBody)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (!Array.isArray(types) || types.some((type) => typeof type !== 'string')) {
      sendApiError(req, res, 400, 'INVALID_USER_TYPES')
      return
    }
    if (userId && !mongoose.Types.ObjectId.isValid(userId)) {
      sendApiError(req, res, 400, 'INVALID_USER_ID')
      return
    }

    const $match: mongoose.QueryFilter<env.User> = {
      $and: [
        {
          type: { $in: types },
        },
        {
          $or: [
            { fullName: { $regex: keyword, $options: options } },
            { email: { $regex: keyword, $options: options } },
            // F5b (W2-04): keyword search also matches phone and the
            // identity numbers.
            { phone: { $regex: keyword, $options: options } },
            // Phone-only clients are found by their WhatsApp too.
            { whatsappNumber: { $regex: keyword, $options: options } },
            { cinNumber: { $regex: keyword, $options: options } },
            { passportNumber: { $regex: keyword, $options: options } },
            { licenseNumber: { $regex: keyword, $options: options } },
          ],
        },
        {
          expireAt: null,
        },
        // GA-PAR-22: live rows only — trashed clients never leak into
        // the live list (the trash view has its own endpoint).
        {
          deletedAt: null,
        },
      ],
    }

    // CreateBooking 400 fix (19 Dec 2026): the driver picker scopes
    // to the booking agency. Staff/owner are already agency-scoped
    // below; a platform admin previously saw every client and could
    // pick another agency's, which 400s at create. An explicit
    // supplier filter therefore applies the same visibility rule for
    // admins, and must match the caller's own agency for staff.
    if (supplierFilter !== undefined && !mongoose.Types.ObjectId.isValid(supplierFilter)) {
      res.status(400).send('INVALID_SUPPLIER: The agency id is not valid.')
      return
    }
    if (supplierFilter && sessionUser.type === bookcarsTypes.UserType.Admin) {
      const bookingDriverIds = await Booking.distinct('driver', { supplier: supplierFilter })
      $match.$and!.push({
        type: bookcarsTypes.UserType.User,
        $or: [
          { supplier: new mongoose.Types.ObjectId(supplierFilter) },
          { _id: { $in: bookingDriverIds } },
          // Driver-picker fix (21 Dec 2026): a client the admin just
          // created has no agency link yet (CreateUser sends no
          // supplier for admins) and no booking history, so it
          // vanished from the picker the moment the agency was
          // selected. The create path accepts platform customers
          // (supplier null) and links them to the agency on first
          // booking, so bookableOnly must list them. The plain
          // clients list (no bookableOnly) stays agency-strict.
          ...(bookableOnly === true
            ? [{ supplier: null }, { supplier: { $exists: false } }]
            : []),
        ],
      } as mongoose.QueryFilter<env.User>)
    }

    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const agencyId = agencySupplierId(req)
      if (!agencyId) {
        res.status(403).send('Agency membership is required')
        return
      }
      if (supplierFilter && supplierFilter !== agencyId) {
        res.status(403).send('Agency membership is required')
        return
      }
      // Aggregations do not cast string ids: without the ObjectId cast this
      // filter never matches and agency users see an empty client list.
      // R18 — a customer is visible to an agency when linked to it OR
      // when they have a booking with it (multi-agency customers keep a
      // single supplier link; booking history is the other proof).
      const bookingDriverIds = await Booking.distinct('driver', { supplier: agencyId })
      $match.$and!.push({
        type: bookcarsTypes.UserType.User,
        $or: [
          { supplier: new mongoose.Types.ObjectId(agencyId) },
          { _id: { $in: bookingDriverIds } },
          // Same driver-picker fix as the admin branch above:
          // unlinked platform clients are bookable (create links
          // them on first booking), so the picker lists them;
          // the plain clients list stays agency-strict.
          ...(bookableOnly === true
            ? [{ supplier: null }, { supplier: { $exists: false } }]
            : []),
        ],
      } as mongoose.QueryFilter<env.User>)
    }

    // CreateBooking 400 fix: bookableOnly (driver picker) hides
    // clients the create path would refuse — blocked/blacklisted
    // (403 CLIENT_BLOCKED) and, when an agency scope is known,
    // another agency's client (400 'Booking customer not found').
    // Platform customers (supplier null) stay bookable. The clients
    // list does not send this flag and still shows everyone.
    if (bookableOnly === true) {
      $match.$and!.push({
        blacklisted: { $ne: true },
        clientStatus: { $ne: bookcarsTypes.ClientStatus.Blocked },
      } as mongoose.QueryFilter<env.User>)
      const scopeAgencyId = sessionUser.type === bookcarsTypes.UserType.Admin
        ? supplierFilter
        : agencySupplierId(req)
      if (scopeAgencyId) {
        $match.$and!.push({
          $or: [
            { supplier: new mongoose.Types.ObjectId(scopeAgencyId) },
            { supplier: null },
            { supplier: { $exists: false } },
          ],
        } as mongoose.QueryFilter<env.User>)
      }
    }

    if (userId) {
      $match.$and!.push({ _id: { $ne: new mongoose.Types.ObjectId(userId) } })
    }

    // F5b (W2-04): client-list filters (Clients page toolbar). Unknown
    // enum values are ignored — the UI only sends select values.
    if (filters?.clientStatus && Object.values(bookcarsTypes.ClientStatus).includes(filters.clientStatus as bookcarsTypes.ClientStatus)) {
      $match.$and!.push({ clientStatus: filters.clientStatus as bookcarsTypes.ClientStatus })
    }
    if (filters?.clientType && Object.values(bookcarsTypes.ClientType).includes(filters.clientType as bookcarsTypes.ClientType)) {
      $match.$and!.push({ clientType: filters.clientType as bookcarsTypes.ClientType })
    }
    if (filters?.missingDocs === true) {
      // "Missing documents" = no client documents at all, or any
      // expired identity date. A missing expiry date is NOT an expired
      // one — only a stored past date counts.
      const now = new Date()
      $match.$and!.push({
        $or: [
          { clientDocuments: { $exists: false } },
          { clientDocuments: { $size: 0 } },
          { cinExpiry: { $lt: now } },
          { passportExpiry: { $lt: now } },
          { licenseExpiry: { $lt: now } },
        ],
      })
    }
    if (filters?.attention === true) {
      // Opfix26 C (operator gap 12) - dashboard action queue count:
      // missing/expired documents OR an invalid stored phone.
      $match.$and!.push({ $or: clientAttentionMatch(new Date()) } as mongoose.QueryFilter<env.User>)
    }
    if (filters?.hasContracts === true) {
      $match.$and!.push({ 'contracts.0': { $exists: true } } as mongoose.QueryFilter<env.User>)
    }

    const users = await User.aggregate(
      [
        {
          $match,
        },
        {
          $project: {
            supplier: 1,
            email: 1,
            phone: 1,
            whatsappNumber: 1,
            fullName: 1,
            verified: 1,
            language: 1,
            enableEmailNotifications: 1,
            emailNotificationCategories: 1,
            avatar: 1,
            bio: 1,
            location: 1,
            type: 1,
            blacklisted: 1,
            birthDate: 1,
            customerId: 1,
            clientType: 1,
            clientStatus: 1,
            companyName: 1,
            companyRegistration: 1,
            companyContactName: 1,
            companyIce: 1,
            consentGiven: 1,
            consentAt: 1,
            consentScope: 1,
            // F5b (W2-04): the three expiries feed the per-row
            // documentsMissing/documentsExpired flags below (stripped
            // again for callers without ReadPrivateDocuments, like the
            // identity numbers in getUser).
            cinExpiry: 1,
            passportExpiry: 1,
            licenseExpiry: 1,
            clientDocuments: 1,
            // GA-PAR-22: lists carry the trash scalars, never the
            // history (§3).
            deletedAt: 1,
            deletedBy: 1,
            deleteReason: 1,
          },
        },
        {
          $facet: {
            resultData: [{ $sort: { fullName: 1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
            pageInfo: [
              {
                $count: 'totalRecords',
              },
            ],
          },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    // GA-PAR-04: per-client balance due on customer rows, computed with
    // the exact contractReceivable semantics (deposit never netted).
    // GA-PAR-04-FIX (QA assertion 04-13): the list must not leak
    // client-document metadata to callers without ReadPrivateDocuments
    // (getUser already strips it for the same callers). Every row carries
    // a server-computed clientDocumentsCount so the Clients-list documents
    // column keeps working for everyone; the array itself is removed for
    // callers without the permission.
    const canReadPrivateDocuments = hasAgencyPermission(req.agency, AgencyPermission.ReadPrivateDocuments)
    const resultData = users?.[0]?.resultData as env.User[] | undefined
    if (Array.isArray(resultData) && resultData.length > 0) {
      const rows = resultData as unknown as Record<string, unknown>[]
      for (const row of rows) {
        const documents = row.clientDocuments
        row.clientDocumentsCount = Array.isArray(documents) ? documents.length : 0
        // F5b (W2-04): per-row document flags for customer rows (the
        // list needs them for the missing-docs filter and any future
        // badge; staff/supplier rows carry no documents). Computed
        // BEFORE the strip below — the raw expiries never leave the
        // server for callers without ReadPrivateDocuments.
        if (row.type === bookcarsTypes.UserType.User) {
          const now = new Date()
          const expired = [row.cinExpiry, row.passportExpiry, row.licenseExpiry]
            .some((d) => !!d && new Date(d as string).getTime() < now.getTime())
          row.documentsExpired = expired
          row.documentsMissing = !Array.isArray(documents) || documents.length === 0 || expired
          // Opfix26 C - a stored phone that cannot be dialled (e.g.
          // 0521454) is flagged, never presented as usable contact.
          row.phoneInvalid = typeof row.phone === 'string' && row.phone.trim() !== ''
            && !isPlausiblePhone(row.phone)
        }
        if (!canReadPrivateDocuments) {
          delete row.clientDocuments
          delete row.cinExpiry
          delete row.passportExpiry
          delete row.licenseExpiry
        }
      }
      const clientIds = resultData
        .filter((row) => row.type === bookcarsTypes.UserType.User && row._id)
        .map((row) => row._id!.toString())
      if (clientIds.length > 0) {
        const balances = await getClientBalances(clientIds)
        for (const row of rows) {
          if (row.type === bookcarsTypes.UserType.User && row._id) {
            row.balanceDue = balances.get(String(row._id))?.outstanding ?? 0
          }
        }
      }
    }

    res.json(users)
  } catch (err) {
    logger.error(`[user.getUsers] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete Users.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteUsers = async (req: Request, res: Response) => {
  try {
    // GA-PAR-22: two body shapes. The legacy plain array keeps
    // today's hard-delete behaviour byte-for-byte for staff/supplier
    // targets. The object shape `{ ids, reason }` is the purge path,
    // called only from the Trash view. FIX22 (F1): the client
    // precondition (design §4.1) applies in BOTH shapes — a live
    // client → 409 NOT_TRASHED, a client with any booking → 409
    // PURGE_BLOCKED_BOOKING — with no exception for body shape.
    // The reason is required (3–1000 chars, D-22.4) in purge mode.
    const body = req.body as { ids?: unknown, reason?: unknown } | string[]
    const purgeMode = !Array.isArray(body)
    const idsRaw: unknown = purgeMode ? (body as { ids?: unknown }).ids : body
    const reason = purgeMode ? (body as { reason?: unknown }).reason : undefined
    if (!Array.isArray(idsRaw) || idsRaw.length === 0
      || idsRaw.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      res.status(400).send('Invalid user ids')
      return
    }
    if (purgeMode && !isValidTrashReason(reason)) {
      res.status(400).send('PURGE_REASON: Purging a trashed client requires a reason of 3 to 1000 characters.')
      return
    }
    const ids: mongoose.Types.ObjectId[] = (idsRaw as string[]).map((id: string) => new mongoose.Types.ObjectId(id))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)

    // H-025 (hardening Wave 4): validate every target BEFORE deleting any.
    // The previous single pass deleted each authorized user as it went and
    // only reported 403 at the end, so a mixed [own, foreign] request removed
    // the caller's own users while telling the caller the request had failed.
    // The per-user check below stays as defence in depth.
    for (const id of ids) {
      const target = await User.findById(id)
      if (target
        && (!sessionUser
          || sessionUser.type === bookcarsTypes.UserType.User
          || ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType) && agencySupplierId(req) !== target.supplier?.toString()))) {
        logger.error(`[user.delete] Unauthorized attempt to delete user ${id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot delete some of the users')
        return
      }
    }
    // GA-PAR-22 FIX22 (F1): validate every client target before
    // deleting any — trashed state + the booking guard (any Booking,
    // live OR trashed, blocks the client purge, D-22.11) — in BOTH
    // body shapes (design §4.1 makes no exception for body shape).
    // Staff/Supplier targets keep today's hard-delete path exactly.
    // A missing target keeps its per-shape behaviour (purge mode:
    // 400 PURGE_NOT_FOUND; legacy: skipped below, as today).
    // Wave D (auth P3-8) — no self-delete, no last-admin delete.
    if (sessionUserId && ids.some((id) => id.toString() === sessionUserId.toString())) {
      res.status(409).send('SELF_DELETE: You cannot delete your own account.')
      return
    }
    const adminTargets = await User.countDocuments({ _id: { $in: ids }, type: bookcarsTypes.UserType.Admin })
    if (adminTargets > 0) {
      const totalAdmins = await User.countDocuments({ type: bookcarsTypes.UserType.Admin })
      if (totalAdmins - adminTargets < 1) {
        res.status(409).send('LAST_ADMIN: The last platform admin cannot be deleted.')
        return
      }
    }
    for (const id of ids) {
      const target = await User.findById(id)
      if (!target) {
        if (purgeMode) {
          res.status(400).send('PURGE_NOT_FOUND: One or more users were not found.')
          return
        }
        continue
      }
      if (target.type === bookcarsTypes.UserType.User) {
        if (!target.deletedAt) {
          res.status(409).send(`NOT_TRASHED: User ${id} is not trashed. Trash it before purging.`)
          return
        }
        const hasBooking = await Booking.findOne({ driver: id }).select('_id').lean()
        if (hasBooking) {
          res.status(409).send(`PURGE_BLOCKED_BOOKING: Client ${id} still has bookings and cannot be purged. Purge the bookings first.`)
          return
        }
        // OpFix27 D: credit is money owed to this client, a quote is
        // a fiscal document, a rating is contract history — purging
        // the client orphaned all three before.
        const [hasCredit, hasQuote, hasRating] = await Promise.all([
          ClientCredit.findOne({ client: id }).select('_id').lean(),
          Quote.findOne({ client: id }).select('_id').lean(),
          Rating.findOne({ driver: id }).select('_id').lean(),
        ])
        if (hasCredit) {
          res.status(409).send(`PURGE_BLOCKED_CLIENT_CREDIT: Client ${id} still has client credit and cannot be purged.`)
          return
        }
        if (hasQuote) {
          res.status(409).send(`PURGE_BLOCKED_QUOTE: Client ${id} still has quotes and cannot be purged.`)
          return
        }
        if (hasRating) {
          res.status(409).send(`PURGE_BLOCKED_RATING: Client ${id} still has ratings and cannot be purged.`)
          return
        }
      }
      if (target.type === bookcarsTypes.UserType.Supplier) {
        // NEW-P2-11 — the GA supplier is seed data; the bulk path
        // must not delete it either, even with zero linked rows.
        if (isSeedSupplier(target.fullName)) {
          res.status(409).send(`SEED_PROTECTED: Supplier ${id} is seed data and cannot be deleted.`)
          return
        }
        // R13-DATA-01 — the same guard as deleteSupplier: any linked
        // booking, money row or open cash session blocks the delete.
        // Runs here, before any delete, so a blocked bulk request
        // changes nothing.
        const blocker = await findSupplierPurgeBlocker(id.toString())
        if (blocker) {
          res.status(409).send(`PURGE_BLOCKED_${blocker.type}: Supplier ${id} has ${blocker.label} and cannot be deleted.`)
          return
        }
      }
    }

    // Wave 2.11 fix — the admin reached these users through a bulk
    // array body (no selector); collect each target's agency for the
    // audit row written after the loop.
    const deletedAgencies = new Set<string>()
    let unauthorizedAttemptLogged = false
    for (const id of ids) {
      const user = await User.findById(id)

      if (user) {
        // begin of security check
        if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User || ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType) && agencySupplierId(req) !== user.supplier?.toString())) {
          logger.error(`[user.delete] Unauthorized attempt to delete user ${id} by user ${sessionUserId}`)
          unauthorizedAttemptLogged = true
          continue
        }
        // end of security check

        if (sessionUser?.type === bookcarsTypes.UserType.Admin) {
          const agency = user.supplier?.toString() || (user.type === bookcarsTypes.UserType.Supplier ? user._id.toString() : undefined)
          if (agency) {
            deletedAgencies.add(agency)
          }
        }

        // R13-DATA-01 — the per-user delete runs in one transaction
        // (the supportsTransactions() pattern from
        // contractOperationController.ts) so a mid-cascade failure
        // cannot half-delete an agency. The purge-blocker guard for
        // supplier targets already ran in the pre-validation loop
        // above, before any delete. Owned files are collected first
        // and unlinked AFTER the commit, best-effort: files are not
        // transactional, and a failed unlink must not 400 a delete
        // that already committed. Money rows are never deleted here —
        // the guard blocks the delete instead (block-don't-delete,
        // same as the booking and client purge precedents).
        const supplierCars = user.type === bookcarsTypes.UserType.Supplier
          ? await Car.find({ supplier: id })
          : []
        const supplierAdditionalDrivers = user.type === bookcarsTypes.UserType.Supplier
          ? (
            await Booking
              .find(
                { supplier: id, _additionalDriver: { $ne: null } },
              )
              .select('_additionalDriver -_id')
              .lean()
          ).map((b) => b._additionalDriver)
          : []
        // R15 — containment-checked stored filenames only.
        const filesToDelete: string[] = []
        const collectStored = (dir: string, name?: string | null) => {
          const resolved = resolveStoredFilePath(dir, name)
          if (resolved) filesToDelete.push(resolved)
        }
        // R34: private original + derivatives + legacy public
        // original (shared defaults own no deletable path).
        if (user.avatar) {
          for (const file of avatarImageStoredPaths(env.CDN_USERS, env.CDN_USERS_PRIVATE, user.avatar)) {
            filesToDelete.push(file)
          }
        }
        if (user.contracts && user.contracts.length > 0) {
          for (const contract of user.contracts) {
            collectStored(env.CDN_CONTRACTS, contract.file)
          }
        }
        collectStored(env.CDN_CONTRACTS, user.stampFile)
        collectStored(env.CDN_LICENSES, user.license)
        for (const doc of user.clientDocuments || []) {
          collectStored(env.CDN_CLIENT_DOCUMENTS, doc.file)
        }
        for (const car of supplierCars) {
          // R33: private original + public derivatives (+ legacy
          // public original) for cover and gallery alike.
          for (const image of [car.image, ...(car.images || [])]) {
            if (image) {
              for (const file of carImageStoredPaths(env.CDN_CARS, env.CDN_CARS_PRIVATE, image)) {
                filesToDelete.push(file)
              }
            }
          }
          for (const doc of car.documents || []) {
            collectStored(env.CDN_CAR_DOCUMENTS, doc.file)
          }
        }

        const deleteUserDbRows = async (dbSession?: mongoose.ClientSession) => {
          const opts = dbSession ? { session: dbSession } : {}
          await User.deleteOne({ _id: id }, opts)

          // Owner decision F-SEC-5 (GA-P10-DECISIONS-01): agency memberships
          // cascade with the user - both the rows where they are a staff
          // member and, for an agency owner, the rows of their agency.
          await AgencyMembership.deleteMany({ $or: [{ user: id }, { supplier: id }] }, opts)

          if (user.type === bookcarsTypes.UserType.Supplier) {
            await AdditionalDriver.deleteMany({ _id: { $in: supplierAdditionalDrivers } }, opts)
            await Booking.deleteMany({ supplier: id }, opts)
            await Car.deleteMany({ supplier: id }, opts)
            // Wave D (R14 #11 + auth P3-8) — seasonal prices, bank
            // details, return settings, report views and owned
            // locations/countries cascade with the agency.
            filesToDelete.push(...await cascadeSupplierOwnedRows(id.toString(), supplierCars, opts))
          }
          await NotificationCounter.deleteMany({ user: id }, opts)
          await Notification.deleteMany({ user: id }, opts)
          // Wave D (auth P3-8) — credential/session/report rows of
          // the deleted user never orphan.
          await Token.deleteMany({ user: id }, opts)
          await PushToken.deleteMany({ user: id }, opts)
          await RevokedSession.deleteMany({ user: id }, opts)
          await UserSession.deleteMany({ user: id }, opts)
          await ReportView.deleteMany({ user: id }, opts)
        }

        const dbSession = await mongoose.startSession()
        try {
          if (supportsTransactions()) {
            await dbSession.withTransaction(() => deleteUserDbRows(dbSession))
          } else {
            await deleteUserDbRows()
          }
        } finally {
          await dbSession.endSession()
        }
        for (const file of filesToDelete) {
          try {
            if (await helper.pathExists(file)) {
              await asyncFs.unlink(file)
            }
          } catch (unlinkErr) {
            logger.warn(`[user.delete] Failed to delete file for user ${id}`, unlinkErr)
          }
        }
        if (user.type === bookcarsTypes.UserType.User) {
          // GA-PAR-22 FIX22 (F1): the blind Booking.deleteMany
          // cascade is GONE in both shapes — the booking guard above
          // proves the client has no bookings before any delete runs
          // (D-22.11). The durable trace is the server log (D-22.8):
          // exactly one `Purged client` line per purged client id.
          logger.info(`[user.delete] Purged client ${id} by user ${sessionUserId} (reason: ${purgeMode ? (reason as string).trim() : 'legacy delete'})`)
        }
      } else {
        logger.error('User not found:', id)
      }
    }

    if (sessionUser?.type === bookcarsTypes.UserType.Admin && deletedAgencies.size > 0) {
      await logAdminCrossAgencyAccess(req, [...deletedAgencies], 'user:delete-users')
    }

    if (unauthorizedAttemptLogged) {
      res.status(403).send('Forbidden: You cannot delete some of the users')
      return
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.delete] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Validate Google reCAPTCHA v3 token.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const verifyRecaptcha = async (req: Request, res: Response) => {
  try {
    // Wave D (R14 #23) — token travels in the POST body, not the URL
    // path (logs). The path form stays as a fallback until the
    // frontends switch; the route is rate-limited either way.
    const token = (typeof req.body?.token === 'string' && req.body.token)
      || (req.params as { token: string }).token
    if (!token || token.length > 4096) {
      res.sendStatus(400)
      return
    }

    const verified = await recaptchaHelper.verifyRecaptchaToken(
      token,
      req.ip || req.socket.remoteAddress || ''
    )
    if (verified) {
      res.sendStatus(200)
      return
    }
    res.sendStatus(204)
  } catch {
    logger.error('[user.verifyRecaptcha] Verification service unavailable')
    res.status(503).send(tForRequest(req, 'ERROR'))
  }
}

/**
 * Send an email. reCAPTCHA is mandatory.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const sendEmail = async (req: Request, res: Response) => {
  try {
    const whitelist = [
      helper.trimEnd(env.ADMIN_HOST, '/'),
      helper.trimEnd(env.FRONTEND_HOST, '/'),
    ]
    const { origin } = req.headers
    if (!origin || whitelist.indexOf(helper.trimEnd(origin, '/')) === -1) {
      // R10 user lane: a missing/foreign Origin is a clean 403
      // denial (same as the CORS guard, F-SEC-4), never a thrown
      // 500 that pollutes error monitoring.
      res.sendStatus(403)
      return
    }

    const body = (req.body ?? {}) as bookcarsTypes.SendEmailPayload
    // R13-SEC-01 - the recipient is server-side only. The contact and
    // newsletter forms send to: env.CONTACT_EMAIL, but the backend used
    // to take `to` verbatim from the request body, turning this open
    // endpoint into a mail relay. body.to is ignored entirely.
    const { from, subject, message, isContactForm, recaptchaToken } = body

    // R13-SEC-01 - `from` is echoed into the mail body, so it must be a
    // well-formed address; subject/message are unbounded into the HTML
    // body, so cap them.
    if (!helper.isValidEmail(from)) {
      res.status(400).json({ message: 'A valid sender email address is required.' })
      return
    }
    if ((subject !== undefined && typeof subject !== 'string')
      || (message !== undefined && typeof message !== 'string')
      || (subject && subject.length > 200) || (message && message.length > 10000)) {
      res.status(400).json({ message: 'Subject or message is too long.' })
      return
    }

    // Launch-tomorrow P1: never tell a visitor "message sent" when
    // the inbox is a placeholder or SMTP only captures mail. The
    // frontend shows its generic error on non-200, so the lead is
    // not silently lost behind a success toast.
    const gate = contactMailGate({
      isProduction: process.env.NODE_ENV === 'production',
      contactEmail: env.CONTACT_EMAIL,
      smtp: {
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
        from: env.SMTP_FROM,
        ci: env.CI,
        declaredMode: env.SMTP_MODE,
        autoVerifyOnSignup: env.AUTO_VERIFY_ON_SIGNUP,
      },
    })
    if (!gate.ok) {
      logger.error('[user.sendEmail] contact mail not deliverable', gate.reason)
      res.status(503).json({ message: 'Contact email is not available yet. Please try again later.' })
      return
    }

    if (env.RECAPTCHA_REQUIRED) {
      if (!recaptchaToken) {
        res.status(400).json({ message: 'reCAPTCHA verification is required.' })
        return
      }
      if (!env.RECAPTCHA_SECRET || env.RECAPTCHA_SECRET === 'RECAPTCHA_SECRET') {
        logger.error('[user.sendEmail] reCAPTCHA is required but its secret is not configured')
        res.status(503).json({ message: 'reCAPTCHA verification is unavailable.' })
        return
      }

      try {
        const verified = await recaptchaHelper.verifyRecaptchaToken(
          recaptchaToken,
          req.ip || req.socket.remoteAddress || ''
        )
        if (!verified) {
          res.status(400).json({ message: 'reCAPTCHA verification failed.' })
          return
        }
      } catch {
        logger.error('[user.sendEmail] reCAPTCHA verification service unavailable')
        res.status(503).json({ message: 'reCAPTCHA verification is unavailable.' })
        return
      }
    }

    // Wave D (R14 #15) - every caller-supplied interpolation is
    // HTML-escaped (shared escapeHtml, R27) before it lands in the
    // site inbox (stored HTML).
    const mailOptions: SendMailOptions = {
      from: env.SMTP_FROM,
      to: env.CONTACT_EMAIL,
      subject: isContactForm ? tForRequest(req, 'CONTACT_SUBJECT') : subject,
      html:
        `<p>
              ${tForRequest(req, 'FROM')}: ${escapeHtml(from)}<br>
              ${(isContactForm && `${tForRequest(req, 'SUBJECT')}: ${escapeHtml(subject)}<br>`) || ''}
              ${(message && `${tForRequest(req, 'MESSAGE')}:<br>${escapeHtml(message).replace(/(?:\r\n|\r|\n)/g, '<br>')}<br>`) || ''}
         </p>`,
    }
    await mailHelper.sendMail(mailOptions)

    res.sendStatus(200)
  } catch (err) {
    // R15 — never log the contact body (sender, subject, message,
    // reCAPTCHA token); the error alone is enough.
    logger.error('[user.sendEmail] failed to send contact email', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check if password exists.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const hasPassword = async (req: Request, res: Response) => {
  const { id } = req.params
  try {
    if (!helper.isValidObjectId(id)) {
      // R10 user lane: malformed id is a 400 (checkPassword shape),
      // never a thrown 500.
      res.status(400).send('User id is not valid')
      return
    }
    const targetUser = await User.findById(id).select('_id type supplier')
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const canReadPasswordState = !!sessionUser && !!targetUser && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || sessionUser._id.equals(targetUser._id)
      || (sessionUser.type === bookcarsTypes.UserType.Supplier
        && targetUser.type === bookcarsTypes.UserType.User
        && targetUser.supplier?.equals(sessionUser._id))
    )
    if (!canReadPasswordState) {
      res.status(403).send('Forbidden: You cannot read this password state')
      return
    }
    const passwordExists = await User.exists({ _id: id, password: { $ne: null } })

    if (passwordExists) {
      res.sendStatus(200)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[user.hasPassword] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Upload a license to temp folder.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createLicense = async (req: Request, res: Response) => {
  try {
    // R10 user lane: a missing/extensionless upload is the caller's
    // 400, never a thrown 500.
    if (!req.file) {
      res.status(400).send('License file not found')
      return
    }
    if (!req.file.originalname.includes('.')) {
      res.status(400).send('Invalid license file type')
      return
    }

    const ext = path.extname(req.file.originalname).toLowerCase()
    // security check: restrict allowed extensions
    if (!env.allowedLicenseExtensions.includes(ext)) {
      res.status(400).send('Invalid license file type')
      return
    }

    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid license file type')
      return
    }

    const filename = createLicenseCapabilityFilename(ext)
    const filepath = path.join(env.CDN_TEMP_LICENSES, filename)
    await asyncFs.writeFile(filepath, req.file.buffer)
    res.json(filename)
  } catch (err) {
    logger.error(`[user.createLicense] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
* Update a license.
*
* @export
* @async
* @param {Request} req
* @param {Response} res
* @returns {unknown}
*/
export const updateLicense = async (req: Request, res: Response) => {
  const { id } = req.params
  const { file } = req

  try {
    // R10 user lane: a missing/extensionless upload is the caller's
    // 400, never a thrown 500.
    if (!file) {
      res.status(400).send('License file not found')
      return
    }
    if (!file.originalname.includes('.')) {
      res.status(400).send('Invalid license file type')
      return
    }
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('User Id not valid')
      return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const user = await User.findOne({ _id: id, type: bookcarsTypes.UserType.User })
    const canManageLicense = !!sessionUser && !!user && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.User && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Supplier
        && user.supplier?.toString() === sessionUser._id.toString())
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && user.supplier?.toString() === agencySupplierId(req)
        && hasAgencyPermission(req.agency, AgencyPermission.ManagePrivateDocuments))
    )
    if (!canManageLicense || !user) {
      res.status(403).send('Forbidden: You cannot update this license')
      return
    }

    // GA-PAR-22: a trashed client's licence cannot change.
    if (user.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }

    const previousLicense = user.license
    const filename = `${user._id.toString()}${path.extname(file.originalname)}`
    const filepath = path.join(env.CDN_LICENSES, filename)

    // Validate BEFORE touching the stored file: a rejected upload
    // must leave the current licence file and record intact (the
    // operator verifies the driver from this image at handover).
    // security check: restrict allowed extensions
    const ext = path.extname(filename)
    if (!env.allowedLicenseExtensions.includes(ext.toLowerCase())) {
      res.status(400).send('Invalid license file type')
      return
    }

    if (!contentMatchesExtension(file.buffer, ext)) {
      res.status(400).send('Invalid license file type')
      return
    }

    await asyncFs.writeFile(filepath, file.buffer)
    try {
      user.license = filename
      await user.save()
    } catch (saveErr) {
      // Same filename (same extension): the write already replaced
      // the file the record points at, so it must not be deleted.
      // A different name is unreferenced; remove it.
      if (filename !== previousLicense) {
        await unlinkStoredFile(env.CDN_LICENSES, filename).catch(() => undefined)
      }
      throw saveErr
    }
    if (previousLicense && previousLicense !== filename) {
      await unlinkStoredFile(env.CDN_LICENSES, previousLicense).catch((unlinkErr) => {
        logger.warn(`[user.updateLicense] Failed to delete previous license for user ${id}`, unlinkErr)
      })
    }
    res.json(filename)
  } catch (err) {
    logger.error(`[user.updateLicense] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
* Delete a license.
*
* @export
* @async
* @param {Request} req
* @param {Response} res
* @returns {unknown}
*/
export const deleteLicense = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('User Id not valid')
      return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const user = await User.findOne({ _id: id, type: bookcarsTypes.UserType.User })
    const canManageLicense = !!sessionUser && !!user && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.User && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && user.supplier?.toString() === sessionUser._id.toString())
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && user.supplier?.toString() === agencySupplierId(req)
        && hasAgencyPermission(req.agency, AgencyPermission.ManagePrivateDocuments))
    )
    if (!canManageLicense || !user) {
      res.status(403).send('Forbidden: You cannot delete this license')
      return
    }

    // GA-PAR-22: a trashed client's licence cannot be deleted.
    if (user.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }
    if (user.license) {
      await unlinkStoredFile(env.CDN_LICENSES, user.license)
      await User.updateOne({ _id: user._id }, { $set: { license: null } })
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.deleteLicense] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
* Delete a temp license.
*
* @export
* @async
* @param {Request} req
* @param {Response} res
* @returns {*}
*/
export const deleteTempLicense = async (req: Request, res: Response) => {
  const { file } = req.params

  try {
    // prevent null bytes
    if (file.includes('\0')) {
      res.status(400).send('Invalid filename')
      return
    }

    if (!isValidLicenseCapabilityFilename(file)) {
      res.status(403).send('Invalid or expired file capability')
      return
    }

    const baseDir = path.resolve(env.CDN_TEMP_LICENSES)
    const targetPath = path.resolve(baseDir, file)

    // critical security check: prevent directory traversal
    if (!targetPath.startsWith(baseDir + path.sep)) {
      logger.warn('[user] Directory traversal attempt')
      res.status(403).send('Forbidden')
      return
    }

    if (await helper.pathExists(targetPath)) {
      await asyncFs.unlink(targetPath)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.deleteTempLicense] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-04: shared agency-scope check for client-document writes.
 * Mirrors the licence handlers: platform admin, the owning supplier, or
 * agency staff of the client's agency with ManageClients.
 */
const canManageClientDocuments = async (req: Request, clientId: string) => {
  const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
  const client = await User.findOne({ _id: clientId, type: bookcarsTypes.UserType.User })
  const allowed = !!sessionUser && !!client && (
    sessionUser.type === bookcarsTypes.UserType.Admin
    || (sessionUser.type === bookcarsTypes.UserType.Supplier
      && client.supplier?.toString() === sessionUser._id.toString())
    || (sessionUser.type === bookcarsTypes.UserType.Staff
      && client.supplier?.toString() === agencySupplierId(req)
      && hasAgencyPermission(req.agency, AgencyPermission.ManageClients))
  )
  return { sessionUser, client, allowed }
}

/**
 * GA-PAR-04: upload one client document into the private client-document
 * store. Validation mirrors the licence/inspection uploads: extension
 * allowlist (same list as licences) + content sniffing; anything else is
 * a 400 and nothing is stored.
 */
export const uploadClientDocument = async (req: Request, res: Response) => {
  const { id } = req.params
  const { file } = req

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('User Id not valid')
      return
    }

    const { client, allowed } = await canManageClientDocuments(req, id)
    if (!client) {
      res.sendStatus(404)
      return
    }
    if (!allowed) {
      res.status(403).send('Forbidden: You cannot manage this client\'s documents')
      return
    }
    // GA-PAR-22: a trashed client's documents cannot change.
    if (client.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }

    if (!file) {
      res.status(400).send('No file provided')
      return
    }
    if (!file.originalname.includes('.')) {
      res.status(400).send('Invalid client document file type')
      return
    }

    const ext = path.extname(file.originalname).toLowerCase()
    if (!env.allowedLicenseExtensions.includes(ext)) {
      res.status(400).send('Invalid client document file type')
      return
    }
    if (!contentMatchesExtension(file.buffer, ext)) {
      res.status(400).send('Invalid client document file type')
      return
    }

    const rawKind = typeof req.body?.kind === 'string' ? req.body.kind.trim().toLowerCase() : ''
    const kind = Object.values(bookcarsTypes.ClientDocumentKind).includes(rawKind as bookcarsTypes.ClientDocumentKind)
      ? rawKind
      : bookcarsTypes.ClientDocumentKind.Other

    await asyncFs.mkdir(env.CDN_CLIENT_DOCUMENTS, { recursive: true })
    const filename = `clientdoc_${client._id.toString()}_${nanoid(12)}${ext}`
    const filepath = path.join(env.CDN_CLIENT_DOCUMENTS, filename)
    await asyncFs.writeFile(filepath, file.buffer)

    const document: bookcarsTypes.ClientDocument = {
      kind,
      file: filename,
      originalName: path.basename(file.originalname).slice(0, 255),
      uploadedAt: new Date(),
      // F5b (W2-06): every upload starts pending; verification is a
      // separate, audited decision (verifyClientDocument).
      status: bookcarsTypes.ClientDocumentStatus.Pending,
    }
    client.clientDocuments = [...(client.clientDocuments || []), document]
    await client.save()
    res.json(document)
  } catch (err) {
    logger.error(`[user.uploadClientDocument] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-04: delete exactly one client document (record + stored file);
 * the client's other documents are untouched.
 */
export const deleteClientDocument = async (req: Request, res: Response) => {
  const { id, file } = req.params

  try {
    if (!helper.isValidObjectId(id) || file !== path.basename(file)) {
      res.status(400).send('Invalid document reference')
      return
    }

    const { client, allowed } = await canManageClientDocuments(req, id)
    if (!client) {
      res.sendStatus(404)
      return
    }
    if (!allowed) {
      res.status(403).send('Forbidden: You cannot manage this client\'s documents')
      return
    }
    // GA-PAR-22: a trashed client's documents cannot be deleted.
    if (client.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }

    const documents = client.clientDocuments || []
    const target = documents.find((doc) => doc.file === file)
    if (!target) {
      res.sendStatus(404)
      return
    }

    await User.updateOne({ _id: client._id }, { $pull: { clientDocuments: { file } } })

    await unlinkStoredFile(env.CDN_CLIENT_DOCUMENTS, target.file)
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.deleteClientDocument] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F5b (W2-06): verify or reject one client document. Gating mirrors
 * upload/delete (canManageClientDocuments — ManageClients for agency
 * staff), NOT ManagePrivateDocuments: verification is a document-
 * management mutation like upload/delete, while ManagePrivateDocuments
 * guards READING the private files. Sets the status plus who decided
 * it and when (`verifiedAt` is the decision instant for both
 * outcomes); a trashed client's documents cannot change.
 */
export const verifyClientDocument = async (req: Request, res: Response) => {
  const { id, file } = req.params

  try {
    if (!helper.isValidObjectId(id) || file !== path.basename(file)) {
      res.status(400).send('Invalid document reference')
      return
    }

    const rawStatus = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : ''
    if (![bookcarsTypes.ClientDocumentStatus.Verified, bookcarsTypes.ClientDocumentStatus.Rejected].includes(rawStatus as bookcarsTypes.ClientDocumentStatus)) {
      res.status(400).send('Invalid document status')
      return
    }
    const status = rawStatus as bookcarsTypes.ClientDocumentStatus

    const { client, allowed, sessionUser } = await canManageClientDocuments(req, id)
    if (!client) {
      res.sendStatus(404)
      return
    }
    if (!allowed) {
      res.status(403).send('Forbidden: You cannot manage this client\'s documents')
      return
    }
    // GA-PAR-22: a trashed client's documents cannot change.
    if (client.deletedAt) {
      res.status(409).send(trashedMessage('client'))
      return
    }

    const documents = client.clientDocuments || []
    const target = documents.find((doc) => doc.file === file)
    if (!target) {
      res.sendStatus(404)
      return
    }

    target.status = status
    // Stored as an ObjectId by the schema; the string form casts
    // cleanly and is what the JSON response carries.
    target.verifiedBy = sessionUser?._id?.toString()
    target.verifiedAt = new Date()
    await client.save()
    res.json(target)
  } catch (err) {
    logger.error(`[user.verifyClientDocument] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-04: per-client balance. Agency-scoped exactly like getUser:
 * admin, the owning supplier, agency staff with ReadClients, or the
 * client themself. Amounts come from getClientBalances, which applies
 * the contractReceivable formula per booking (deposit never netted).
 */
export const getClientBalance = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('User id is not valid')
      return
    }

    const client = await User.findOne({ _id: id, type: bookcarsTypes.UserType.User }).select('_id supplier').lean()
    if (!client) {
      res.sendStatus(404)
      return
    }

    const sessionUserId = req.user?._id
    const sessionUserType = req.user?.type
    const isSelf = sessionUserId === id
    const isSupplierUser = sessionUserType === bookcarsTypes.UserType.Supplier
      && client.supplier?.toString() === sessionUserId
    const isStaffAgencyCustomer = sessionUserType === bookcarsTypes.UserType.Staff
      && !!client.supplier
      && agencySupplierId(req) === client.supplier.toString()
      && hasAgencyPermission(req.agency, AgencyPermission.ReadClients)
    // R18 — booking-linked access: the agency that holds a booking for
    // this customer may read the balance even when the single supplier
    // link points elsewhere / is unset (multi-agency model question
    // flagged in the R18 record).
    const agencyIdForBalance = agencySupplierId(req)
    const hasBookingWithAgency = !!agencyIdForBalance
      && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUserType as bookcarsTypes.UserType)
      && !!(await Booking.exists({ driver: id, supplier: agencyIdForBalance }))
      && (sessionUserType === bookcarsTypes.UserType.Supplier
        || hasAgencyPermission(req.agency, AgencyPermission.ReadClients))

    if (sessionUserType !== bookcarsTypes.UserType.Admin && !isSelf && !isSupplierUser && !isStaffAgencyCustomer && !hasBookingWithAgency) {
      res.status(403).send('Forbidden')
      return
    }

    const balances = await getClientBalances([id])
    const balance = balances.get(id) || {
      currency: env.BASE_CURRENCY.toUpperCase(),
      outstanding: 0,
      overdue: 0,
      depositHeld: 0,
      bookings: 0,
    }
    res.json({
      currency: balance.currency,
      outstanding: balance.outstanding,
      overdue: balance.overdue,
      depositHeld: balance.depositHeld,
      bookings: balance.bookings,
    })
  } catch (err) {
    logger.error(`[user.getClientBalance] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Trash Clients (scorecard #47, D-22.3/D-22.4).
 *
 * Client rows (`type=User`) only — Staff/Supplier rows keep today's
 * hard-delete path (a non-client target refuses 409 NOT_CLIENT).
 * Exactly `deletedAt` / `deletedBy` / `deleteReason` are written and
 * one `trashHistory` row is appended (exact-reversal invariant
 * D-22.2). All-or-nothing per request (H-025). Refusals: already
 * trashed → 409 TRASHED; a temporary (`expireAt`-set) row → 409
 * TEMP_USER. Trash does NOT block sign-in, does NOT touch existing
 * bookings, and does NOT free the email (§2.4).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const trashUsers = async (req: Request, res: Response) => {
  try {
    const body = req.body as { ids?: unknown, reason?: unknown }
    const { ids: idsRaw, reason } = body
    if (!Array.isArray(idsRaw) || idsRaw.length === 0
      || idsRaw.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      res.status(400).send('Invalid user ids')
      return
    }
    if (!isValidTrashReason(reason)) {
      res.status(400).send('TRASH_REASON: Trashing a client requires a reason of 3 to 1000 characters.')
      return
    }
    const ids = (idsRaw as string[]).map((id) => new mongoose.Types.ObjectId(id))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[user.trashUsers] Unauthorized trash attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot trash clients')
      return
    }
    const isAgencyUser = [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    const sessionAgencyId = agencySupplierId(req)

    const users = await User.find({ _id: { $in: ids } })
    if (users.length !== ids.length) {
      res.status(400).send('TRASH_NOT_FOUND: One or more users were not found.')
      return
    }
    for (const user of users) {
      if (user.type !== bookcarsTypes.UserType.User) {
        res.status(409).send(`NOT_CLIENT: User ${user._id.toString()} is not a client. Staff and suppliers keep the hard-delete path.`)
        return
      }
      if (isAgencyUser && sessionAgencyId !== user.supplier?.toString()) {
        logger.error(`[user.trashUsers] Unauthorized trash attempt on user ${user._id.toString()} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot trash some of the clients')
        return
      }
      if (user.deletedAt) {
        res.status(409).send(`TRASHED: User ${user._id.toString()} is already trashed.`)
        return
      }
      if (user.expireAt) {
        res.status(409).send(`TEMP_USER: User ${user._id.toString()} is a temporary account and cannot be trashed.`)
        return
      }
      // Full-process 25 Dec 2026: never trash a client under a live
      // rental — handover/return/settlement would run against a
      // vanished client. Cancel or complete that booking first.
      const liveBooking = await Booking.findOne(liveBookingTrashFilter('driver', user._id.toString()))
        .select('_id reference').lean()
      if (liveBooking) {
        res.status(409).send(`TRASH_CLIENT_HAS_BOOKINGS: This client has a live booking${liveBooking.reference ? ` (${liveBooking.reference})` : ''} and cannot be trashed. Cancel or complete that booking first.`)
        return
      }
    }

    for (const user of users) {
      applyTrash(user, sessionUser._id.toString(), reason as string)
      if (!(await persistTrash(User, user))) {
        res.status(409).send(`TRASHED: User ${user._id.toString()} is already trashed.`)
        return
      }
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.trashUsers] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Restore Clients (scorecard #47, D-22.6).
 *
 * Exact reversal of trash. No re-validation for clients (§2.6c): a
 * restore of a blocked/blacklisted client succeeds and the client
 * stays blocked/blacklisted. The reason is optional (≤1000).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const restoreUsers = async (req: Request, res: Response) => {
  try {
    const body = req.body as { ids?: unknown, reason?: unknown }
    const { ids: idsRaw, reason } = body
    if (!Array.isArray(idsRaw) || idsRaw.length === 0
      || idsRaw.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      res.status(400).send('Invalid user ids')
      return
    }
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
      res.status(400).send('RESTORE_REASON: A restore reason must be at most 1000 characters.')
      return
    }
    const ids = (idsRaw as string[]).map((id) => new mongoose.Types.ObjectId(id))

    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      logger.error(`[user.restoreUsers] Unauthorized restore attempt by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot restore clients')
      return
    }
    const isAgencyUser = [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    const sessionAgencyId = agencySupplierId(req)

    const users = await User.find({ _id: { $in: ids } })
    if (users.length !== ids.length) {
      res.status(400).send('RESTORE_NOT_FOUND: One or more users were not found.')
      return
    }
    for (const user of users) {
      if (user.type !== bookcarsTypes.UserType.User) {
        res.status(409).send(`NOT_CLIENT: User ${user._id.toString()} is not a client.`)
        return
      }
      if (isAgencyUser && sessionAgencyId !== user.supplier?.toString()) {
        logger.error(`[user.restoreUsers] Unauthorized restore attempt on user ${user._id.toString()} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot restore some of the clients')
        return
      }
      if (!user.deletedAt) {
        res.status(409).send(`NOT_TRASHED: User ${user._id.toString()} is not trashed.`)
        return
      }
      // R13-DATA-06 - the email index is partial on live rows, so a
      // live user may now hold this trashed client's email. Restoring
      // over it would throw E11000 (500); refuse with a named 409.
      const liveHolder = await User.findOne({
        email: user.email,
        deletedAt: null,
        _id: { $ne: user._id },
      }).select('_id').lean()
      if (liveHolder) {
        res.status(409).send(`RESTORE_EMAIL_CONFLICT: ${user.email} is already in use by a live client.`)
        return
      }
    }

    for (const user of users) {
      applyRestore(user, sessionUser._id.toString(), typeof reason === 'string' ? reason : undefined)
      if (!(await persistRestore(User, user))) {
        res.status(409).send(`NOT_TRASHED: User ${user._id.toString()} is not trashed.`)
        return
      }
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[user.restoreUsers] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Get Trashed Clients (scorecard #47, §5.2/§5.3).
 *
 * The trash view's read path is a separate dedicated endpoint — live
 * endpoints can never return trashed rows. Same response shape as
 * `getUsers` (`{ resultData, pageInfo }` inside the aggregate-style
 * array), same keyword behaviour (full name, email), sorted by
 * trashed-at descending. Rows carry the trash scalars and the
 * trashed-by name, never the history (§3).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getTrashedUsers = async (req: Request, res: Response) => {
  try {
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User) {
      res.status(403).send('Forbidden: You cannot fetch users')
      return
    }

    const keyword = escapeStringRegexp(normalizeDigits(String(req.query.s || ''))) // R28 #7: Arabic-Indic search digits match ASCII stored phones
    const options = 'i'
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R22 — no validation existed here: abc/xyz was a Mongo 500.
    if (!Number.isInteger(page) || !Number.isInteger(size)) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }

    const $match: mongoose.QueryFilter<env.User> = {
      $and: [
        { type: bookcarsTypes.UserType.User },
        {
          $or: [
            { fullName: { $regex: keyword, $options: options } },
            { email: { $regex: keyword, $options: options } },
          ],
        },
        { expireAt: null },
        { deletedAt: { $ne: null } },
      ],
    }
    if ([bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)) {
      const agencyId = agencySupplierId(req)
      if (!agencyId) {
        res.status(403).send('Agency membership is required')
        return
      }
      $match.$and!.push({ supplier: new mongoose.Types.ObjectId(agencyId) })
    }

    const users = await User.aggregate(
      [
        { $match },
        {
          $project: {
            supplier: 1,
            email: 1,
            phone: 1,
            whatsappNumber: 1,
            fullName: 1,
            verified: 1,
            language: 1,
            avatar: 1,
            type: 1,
            blacklisted: 1,
            clientType: 1,
            clientStatus: 1,
            // GA-PAR-22: lists carry the trash scalars, never the
            // history (§3).
            deletedAt: 1,
            deletedBy: 1,
            deleteReason: 1,
          },
        },
        {
          $facet: {
            resultData: [{ $sort: { deletedAt: -1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
            pageInfo: [{ $count: 'totalRecords' }],
          },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    const resultData = users?.[0]?.resultData as unknown as Record<string, unknown>[] | undefined
    if (Array.isArray(resultData) && resultData.length > 0) {
      // Aggregate rows carry `deletedBy` as an ObjectId.
      const byIds = resultData
        .map((row) => row.deletedBy)
        .filter((id): id is mongoose.Types.ObjectId => !!id)
        .map((id) => id.toString())
      const actors = byIds.length > 0
        ? await User.find({ _id: { $in: byIds.map((id) => new mongoose.Types.ObjectId(id)) } }).select('_id fullName').lean()
        : []
      const names = new Map(actors.map((a) => [a._id.toString(), a.fullName]))
      for (const row of resultData) {
        row.deletedByName = row.deletedBy ? (names.get(String(row.deletedBy)) || '') : ''
      }
    }

    res.json(users)
  } catch (err) {
    logger.error(`[user.getTrashedUsers] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Client trash-warning figures (§5.7).
 *
 * Live counts behind the trash confirm dialog: bookings of the client
 * (any state — the purge guard blocks on ANY booking, D-22.11) and
 * posted payments on those bookings + MAD collected.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getUserTrashWarning = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('User id is not valid')
      return
    }
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const client = await User.findOne({ _id: id, type: bookcarsTypes.UserType.User }).select('_id supplier deletedAt').lean()
    if (!client) {
      res.sendStatus(204)
      return
    }
    const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    if (!sessionUser || sessionUser.type === bookcarsTypes.UserType.User
      || (isAgencyUser && agencySupplierId(req) !== client.supplier?.toString())) {
      logger.error(`[user.getUserTrashWarning] Forbidden access to user ${id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: Access denied')
      return
    }

    const bookings = await Booking.find({ driver: client._id }).select('_id').lean()
    const [hasCredit, hasQuote, hasRating] = await Promise.all([
      ClientCredit.findOne({ client: client._id }).select('_id').lean(),
      Quote.findOne({ client: client._id }).select('_id').lean(),
      Rating.findOne({ driver: client._id }).select('_id').lean(),
    ])
    const bookingIds = bookings.map((b) => b._id)
    const payments = bookingIds.length > 0
      ? await RentalPayment.find({ booking: { $in: bookingIds }, status: bookcarsTypes.RentalPaymentStatus.Posted }).select('amount direction').lean()
      : []
    const collected = payments.reduce((sum, p) => sum + (p.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -Number(p.amount || 0) : Number(p.amount || 0)), 0)
    const warning: bookcarsTypes.TrashWarning = {
      bookingsCount: bookings.length,
      paymentsCount: payments.length,
      paymentsCollected: Number(collected.toFixed(2)),
      // Trash 409 fix: any booking blocks client purge. OpFix27 D:
      // credit/quotes/ratings block too, same guards as deleteUsers.
      purgeBlockers: [
        ...(bookings.length > 0 ? ['BOOKING'] : []),
        ...(hasCredit ? ['CLIENT_CREDIT'] : []),
        ...(hasQuote ? ['QUOTE'] : []),
        ...(hasRating ? ['RATING'] : []),
      ],
    }
    res.json(warning)
  } catch (err) {
    logger.error(`[user.getUserTrashWarning] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Backfill: platform admin assigns an UNLINKED client to an agency.
 * Conditional update only — an already-linked client is never moved
 * (409), trashed clients are not assignable, and the target agency's
 * duplicate CIN/passport check runs first. No visibility widening:
 * plain getUsers stays agency-strict.
 */
export const assignClientAgency = async (req: Request, res: Response) => {
  try {
    const sessionUser = await User.findById(req.user?._id).select('type').lean() as { type?: string } | null
    if (sessionUser?.type !== bookcarsTypes.UserType.Admin) {
      res.status(403).send('Forbidden')
      return
    }
    const { clientId, supplierId } = req.body as { clientId?: string, supplierId?: string }
    if (!clientId || !helper.isValidObjectId(clientId) || !supplierId || !helper.isValidObjectId(supplierId)) {
      res.status(400).send('INVALID_SUPPLIER: Agency not found')
      return
    }
    const agency = await User.exists({ _id: supplierId, type: bookcarsTypes.UserType.Supplier, deletedAt: null })
    if (!agency) {
      res.status(400).send('INVALID_SUPPLIER: Agency not found')
      return
    }
    const client = await User.findOne({ _id: clientId, type: bookcarsTypes.UserType.User, deletedAt: null })
      .select('_id supplier cinNumber passportNumber').lean() as {
        _id: mongoose.Types.ObjectId, supplier?: mongoose.Types.ObjectId, cinNumber?: string, passportNumber?: string,
      } | null
    if (!client) {
      res.status(404).send('Client not found')
      return
    }
    if (client.supplier) {
      res.status(409).send('CLIENT_ALREADY_LINKED: Client already belongs to an agency')
      return
    }
    const duplicate = await findDuplicateClientIdentityRecord(supplierId, client.cinNumber, client.passportNumber, clientId)
    if (duplicate) {
      sendApiError(req, res, 400, 'DUPLICATE_CLIENT_IDENTITY', { field: duplicate.field, existing: duplicate.existing })
      return
    }
    const result = await User.updateOne(
      { _id: clientId, type: bookcarsTypes.UserType.User, deletedAt: null, $or: [{ supplier: null }, { supplier: { $exists: false } }] },
      { $set: { supplier: new mongoose.Types.ObjectId(supplierId) } },
    )
    if (result.modifiedCount !== 1) {
      res.status(409).send('CLIENT_ALREADY_LINKED: Client already belongs to an agency')
      return
    }
    await logAdminCrossAgencyAccess(req, [supplierId], 'client:assign-agency')
    res.json({ ok: true, clientId, supplierId })
  } catch (err) {
    logger.error('[user.assignClientAgency]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
