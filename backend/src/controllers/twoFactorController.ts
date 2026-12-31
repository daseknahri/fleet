import { Request, Response } from 'express'
import bcrypt from 'bcrypt'
import QRCode from 'qrcode'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import { sendCaughtError } from '../utils/httpError'
import { tForRequest } from '../utils/apiError'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import * as authHelper from '../utils/authHelper'
import User from '../models/User'
import AgencyMembership from '../models/AgencyMembership'
import { completeLogin } from '../utils/loginSession'
import { revokeAllSessions } from '../utils/sessionRegistry'
import { hasUniqueActiveMembershipCount } from '../utils/agencyAuthorization'
import {
  TWO_FACTOR_CHALLENGE_TTL_SECONDS,
  TWO_FACTOR_LOCKOUT_MS,
  TWO_FACTOR_MAX_FAILED_ATTEMPTS,
  TWO_FACTOR_PENDING_TTL_MS,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUri,
  recoveryCodeIndex,
  twoFactorEligible,
  verifyTotp,
} from '../utils/twoFactor'

/**
 * R35 (gap-hunt #1) - optional TOTP two-factor authentication.
 *
 * OPTIONAL by default (required-vs-optional is jyoti's ruling, still
 * owed): enrolment is opt-in per Admin/Supplier/Staff account from
 * the admin security page, non-enrolled sign-in is unchanged, and
 * disabling needs password + TOTP. Enable/disable revoke every
 * session (tokenVersion bump + registry denylist), so the next
 * sign-in proves the new state - including this device.
 *
 * Sign-in shape: password sign-in for an enrolled account answers
 * `{ twoFactorRequired: true, challengeToken }` (5-minute signed
 * token, purpose claim, refused as a session by authJwt) instead of
 * a session. POST /api/two-factor/challenge with the challenge
 * token + a TOTP or recovery code completes the sign-in through
 * the same completeLogin path as a password-only sign-in. A code
 * may also ride the original sign-in payload (twoFactorCode).
 */

const SECRET_SELECT = '+twoFactorSecretEncrypted +twoFactorPendingSecretEncrypted +twoFactorRecoveryCodeHashes'

type TwoFactorUser = InstanceType<typeof User> & {
  twoFactorEnabled?: boolean
  twoFactorSecretEncrypted?: string
  twoFactorPendingSecretEncrypted?: string
  twoFactorPendingExpiresAt?: Date
  twoFactorRecoveryCodeHashes?: string[]
  twoFactorEnabledAt?: Date
  twoFactorFailedAttempts?: number
  twoFactorLockedUntil?: Date
  twoFactorLastUsedCounter?: number
}

const loadSelf = async (req: Request, res: Response): Promise<TwoFactorUser | null> => {
  if (!req.user) {
    res.status(401).send({ message: 'Unauthorized!' })
    return null
  }
  const user = await User.findById(req.user._id).select(SECRET_SELECT) as TwoFactorUser | null
  if (!user) {
    res.status(404).send({ message: 'User not found' })
    return null
  }
  if (!twoFactorEligible(user.type)) {
    res.status(403).send({ message: 'Two-factor authentication is not available for this account type' })
    return null
  }
  return user
}

const passwordMatches = async (user: TwoFactorUser, password: unknown): Promise<boolean> => (
  typeof password === 'string' && !!password && !!user.password
    ? bcrypt.compare(password, user.password)
    : false
)

/** Revoke every session: tokenVersion bump + registry denylist. */
const revokeEverySession = async (user: TwoFactorUser): Promise<void> => {
  user.tokenVersion = (user.tokenVersion ?? 0) + 1
  await user.save()
  await revokeAllSessions(user._id.toString())
}

const recordFailedAttempt = async (userId: string): Promise<void> => {
  try {
    const updated = await User.findOneAndUpdate(
      { _id: userId },
      { $inc: { twoFactorFailedAttempts: 1 } },
      { returnDocument: 'after', projection: { twoFactorFailedAttempts: 1 } },
    ).lean()
    if ((updated?.twoFactorFailedAttempts ?? 0) >= TWO_FACTOR_MAX_FAILED_ATTEMPTS) {
      await User.updateOne(
        { _id: userId },
        { $set: { twoFactorLockedUntil: new Date(Date.now() + TWO_FACTOR_LOCKOUT_MS) } },
      )
      logger.warn('[twoFactor] Second factor locked after repeated failures', userId)
    }
  } catch (err) {
    logger.error('[twoFactor] Failed to record failed attempt', err)
  }
}

const resetFailedAttempts = async (userId: string): Promise<void> => {
  try {
    await User.updateOne(
      { _id: userId },
      { $set: { twoFactorFailedAttempts: 0 }, $unset: { twoFactorLockedUntil: '' } },
    )
  } catch (err) {
    logger.error('[twoFactor] Failed to reset failed attempts', err)
  }
}

export type SecondFactorResult =
  | { ok: true, via: 'totp' | 'recovery' }
  | { ok: false, reason: 'locked' | 'invalid' }

/**
 * Verify a TOTP or recovery code against an enrolled account,
 * applying the per-account throttle and single-use rules. Shared
 * by the challenge endpoint and inline sign-in codes.
 */
export const verifySecondFactor = async (
  user: TwoFactorUser,
  code: unknown,
): Promise<SecondFactorResult> => {
  if (typeof code !== 'string' || !code.trim()) {
    return { ok: false, reason: 'invalid' }
  }
  if (user.twoFactorLockedUntil
    && new Date(user.twoFactorLockedUntil).getTime() > Date.now()) {
    return { ok: false, reason: 'locked' }
  }

  // Recovery code first when it is not a bare 6-digit TOTP shape:
  // the two namespaces never collide (recovery codes are grouped
  // alphanumeric), so order cannot weaken either check.
  const hashes = user.twoFactorRecoveryCodeHashes ?? []
  const recoveryIndex = /^\d{6}$/.test(code.replace(/[\s-]/g, ''))
    ? -1
    : recoveryCodeIndex(hashes, code)
  if (recoveryIndex >= 0) {
    // Single-use: consume atomically on the exact hash, so two
    // parallel uses of the same code cannot both succeed.
    const consumed = await User.updateOne(
      { _id: user._id, twoFactorRecoveryCodeHashes: hashes[recoveryIndex] },
      { $pull: { twoFactorRecoveryCodeHashes: hashes[recoveryIndex] } },
    )
    if (consumed.modifiedCount === 1) {
      await resetFailedAttempts(user._id.toString())
      return { ok: true, via: 'recovery' }
    }
    return { ok: false, reason: 'invalid' }
  }

  if (user.twoFactorSecretEncrypted) {
    let counter: number | null = null
    try {
      counter = verifyTotp(decryptTotpSecret(user.twoFactorSecretEncrypted), code, {
        lastUsedCounter: user.twoFactorLastUsedCounter,
      })
    } catch (err) {
      logger.error('[twoFactor] Stored secret could not be decrypted', err)
    }
    if (counter !== null) {
      // Replay guard: claim the counter atomically. A parallel
      // replay of the same code loses the conditional update.
      const claimed = await User.updateOne(
        {
          _id: user._id,
          $or: [
            { twoFactorLastUsedCounter: { $exists: false } },
            { twoFactorLastUsedCounter: { $lt: counter } },
          ],
        },
        { $set: { twoFactorLastUsedCounter: counter } },
      )
      if (claimed.modifiedCount === 1) {
        await resetFailedAttempts(user._id.toString())
        return { ok: true, via: 'totp' }
      }
      return { ok: false, reason: 'invalid' }
    }
  }

  await recordFailedAttempt(user._id.toString())
  return { ok: false, reason: 'invalid' }
}

/** Issue the 5-minute challenge token after a correct password. */
export const issueTwoFactorChallenge = async (
  user: { _id: unknown, tokenVersion?: number },
  options: { stayConnected?: boolean, mobile?: boolean, appType?: string },
): Promise<string> => authHelper.encryptJWT(
  {
    id: String(user._id),
    tv: user.tokenVersion ?? 0,
    purpose: 'two-factor',
    stayConnected: !!options.stayConnected,
    appType: options.appType,
  },
  false,
  TWO_FACTOR_CHALLENGE_TTL_SECONDS,
)

/** Own two-factor status for the security page. Never any secret. */
export const status = async (req: Request, res: Response) => {
  try {
    const user = await loadSelf(req, res)
    if (!user) {
      return
    }
    res.status(200).send({
      eligible: true,
      enabled: !!user.twoFactorEnabled,
      enabledAt: user.twoFactorEnabledAt ?? null,
      recoveryCodesRemaining: (user.twoFactorRecoveryCodeHashes ?? []).length,
    })
  } catch (err) {
    logger.error('[twoFactor.status] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Start enrolment: password proof, fresh pending secret, otpauth
 * URI + QR data URL for the authenticator app. Nothing is enabled
 * until enable() verifies a code from the pending secret; the
 * pending secret expires in 15 minutes and re-running setup
 * replaces it.
 */
export const setup = async (req: Request, res: Response) => {
  try {
    const user = await loadSelf(req, res)
    if (!user) {
      return
    }
    if (user.twoFactorEnabled) {
      res.status(409).send({ message: 'Two-factor authentication is already enabled' })
      return
    }
    if (!(await passwordMatches(user, (req.body ?? {}).password))) {
      res.status(403).send({ message: 'Password is not correct' })
      return
    }
    const secret = generateTotpSecret()
    user.twoFactorPendingSecretEncrypted = encryptTotpSecret(secret)
    user.twoFactorPendingExpiresAt = new Date(Date.now() + TWO_FACTOR_PENDING_TTL_MS)
    await user.save()

    const issuer = env.WEBSITE_NAME || 'Gestion Auto'
    const uri = otpauthUri(secret, user.email || user.fullName, issuer)
    const qrCodeDataUrl = await QRCode.toDataURL(uri, { margin: 1, width: 240 })
    res.status(200).send({
      otpauthUri: uri,
      qrCodeDataUrl,
      // Manual-entry fallback, shown once in this response only;
      // at rest only the encrypted envelope exists.
      secret,
      expiresAt: user.twoFactorPendingExpiresAt,
    })
  } catch (err) {
    logger.error('[twoFactor.setup] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Verify-on-enable: a correct code from the pending secret turns
 * two-factor on, mints single-use recovery codes (returned once,
 * hashed at rest) and revokes every session including this one.
 */
export const enable = async (req: Request, res: Response) => {
  try {
    const user = await loadSelf(req, res)
    if (!user) {
      return
    }
    if (user.twoFactorEnabled) {
      res.status(409).send({ message: 'Two-factor authentication is already enabled' })
      return
    }
    if (user.twoFactorLockedUntil
      && new Date(user.twoFactorLockedUntil).getTime() > Date.now()) {
      res.status(429).send({ message: 'Too many incorrect codes, try again later' })
      return
    }
    if (!user.twoFactorPendingSecretEncrypted
      || !user.twoFactorPendingExpiresAt
      || new Date(user.twoFactorPendingExpiresAt).getTime() <= Date.now()) {
      res.status(400).send({ message: 'Two-factor setup has expired, start again' })
      return
    }
    let counter: number | null = null
    try {
      counter = verifyTotp(
        decryptTotpSecret(user.twoFactorPendingSecretEncrypted),
        String((req.body ?? {}).code ?? ''),
      )
    } catch (err) {
      logger.error('[twoFactor.enable] Pending secret could not be decrypted', err)
    }
    if (counter === null) {
      await recordFailedAttempt(user._id.toString())
      res.status(403).send({ message: 'Code is not correct' })
      return
    }

    const recoveryCodes = generateRecoveryCodes()
    user.twoFactorEnabled = true
    user.twoFactorSecretEncrypted = user.twoFactorPendingSecretEncrypted
    user.twoFactorPendingSecretEncrypted = undefined
    user.twoFactorPendingExpiresAt = undefined
    user.twoFactorRecoveryCodeHashes = recoveryCodes.map(hashRecoveryCode)
    user.twoFactorEnabledAt = new Date()
    user.twoFactorFailedAttempts = 0
    user.twoFactorLockedUntil = undefined
    user.twoFactorLastUsedCounter = counter
    // Revokes every session (tokenVersion bump inside save path).
    await revokeEverySession(user)
    res.status(200).send({
      enabled: true,
      recoveryCodes,
      sessionsRevoked: true,
    })
  } catch (err) {
    logger.error('[twoFactor.enable] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Disable: password + current TOTP code (a recovery code alone is
 * not enough to turn the second factor off). Clears the secret and
 * recovery codes and revokes every session.
 */
export const disable = async (req: Request, res: Response) => {
  try {
    const user = await loadSelf(req, res)
    if (!user) {
      return
    }
    if (!user.twoFactorEnabled || !user.twoFactorSecretEncrypted) {
      res.status(409).send({ message: 'Two-factor authentication is not enabled' })
      return
    }
    const body = req.body ?? {}
    if (!(await passwordMatches(user, body.password))) {
      res.status(403).send({ message: 'Password is not correct' })
      return
    }
    if (user.twoFactorLockedUntil
      && new Date(user.twoFactorLockedUntil).getTime() > Date.now()) {
      res.status(429).send({ message: 'Too many incorrect codes, try again later' })
      return
    }
    let counter: number | null = null
    try {
      counter = verifyTotp(
        decryptTotpSecret(user.twoFactorSecretEncrypted),
        String(body.code ?? ''),
        { lastUsedCounter: user.twoFactorLastUsedCounter },
      )
    } catch (err) {
      logger.error('[twoFactor.disable] Stored secret could not be decrypted', err)
    }
    if (counter === null) {
      await recordFailedAttempt(user._id.toString())
      res.status(403).send({ message: 'Code is not correct' })
      return
    }

    user.twoFactorEnabled = false
    user.twoFactorSecretEncrypted = undefined
    user.twoFactorPendingSecretEncrypted = undefined
    user.twoFactorPendingExpiresAt = undefined
    user.twoFactorRecoveryCodeHashes = []
    user.twoFactorEnabledAt = undefined
    user.twoFactorFailedAttempts = 0
    user.twoFactorLockedUntil = undefined
    user.twoFactorLastUsedCounter = undefined
    await revokeEverySession(user)
    res.status(200).send({ enabled: false, sessionsRevoked: true })
  } catch (err) {
    logger.error('[twoFactor.disable] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Complete a challenged sign-in: challenge token (password already
 * proved, 5-minute expiry) + TOTP/recovery code. Wrong codes are
 * throttled per account (5 -> 15-minute second-factor lock) and
 * the route itself sits in the auth rate-limit bucket.
 */
export const challenge = async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {}
    const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken : ''
    let sessionData: authHelper.SessionData
    try {
      sessionData = await authHelper.decryptJWT(challengeToken)
    } catch {
      res.sendStatus(204)
      return
    }
    if (sessionData.purpose !== 'two-factor' || !helper.isValidObjectId(sessionData.id)) {
      res.sendStatus(204)
      return
    }

    const user = await User.findById(sessionData.id).select(SECRET_SELECT) as TwoFactorUser | null
    if (!user
      || !user.twoFactorEnabled
      || (sessionData.tv ?? 0) !== (user.tokenVersion ?? 0)
      || user.blacklisted || user.deletedAt || user.deactivatedAt
      || (user.type === bookcarsTypes.UserType.Staff && user.active === false)
      || user.mustChangePassword) {
      res.sendStatus(204)
      return
    }
    // Staff membership wall, same as password sign-in (R2-C02).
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

    const result = await verifySecondFactor(user, body.code)
    if (!result.ok) {
      if (result.reason === 'locked') {
        res.status(429).send({
          twoFactorRequired: true,
          message: 'Too many incorrect codes, try again later',
        })
        return
      }
      res.status(403).send({ twoFactorRequired: true, message: 'Code is not correct' })
      return
    }

    await completeLogin(req, res, user, {
      stayConnected: typeof body.stayConnected === 'boolean'
        ? body.stayConnected
        : sessionData.stayConnected,
      mobile: typeof body.mobile === 'boolean' ? body.mobile : false,
    })
  } catch (err) {
    logger.error('[twoFactor.challenge] Error', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
