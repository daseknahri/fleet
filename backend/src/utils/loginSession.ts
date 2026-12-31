import { CookieOptions, Request, Response } from 'express'
import { nanoid } from 'nanoid'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import * as helper from './helper'
import * as authHelper from './authHelper'
import { recordLoginSession } from './sessionRegistry'

/**
 * R35 (gap-hunt #1) - the one place a successful sign-in becomes a
 * session: JWT + cookie (or mobile body token) + registry row +
 * last-login stamp + new-device notice. Extracted from
 * userController.signin so the two-factor challenge completion
 * issues exactly the same session as a password-only sign-in -
 * there is no second, weaker session shape.
 */

export interface LoginUser {
  _id: unknown
  email?: string
  fullName: string
  language?: string
  enableEmailNotifications?: boolean
  emailNotificationCategories?: bookcarsTypes.EmailNotificationCategories
  blacklisted?: boolean
  avatar?: string
  type?: bookcarsTypes.UserType
  supplier?: unknown
  tokenVersion?: number
}

export const completeLogin = async (
  req: Request,
  res: Response,
  user: LoginUser,
  options: { stayConnected?: boolean, mobile?: boolean },
): Promise<void> => {
  const { stayConnected, mobile } = options

  // On production, authentication cookies are httpOnly, signed,
  // secure and strict sameSite (see env.COOKIE_OPTIONS).
  const cookieOptions: CookieOptions = helper.clone(env.COOKIE_OPTIONS)
  cookieOptions.maxAge = stayConnected
    // R13-SEC-07: stay-connected cookie matches the 30-day JWT cap.
    ? authHelper.STAY_CONNECTED_JWT_EXPIRE_SECONDS * 1000
    : env.JWT_EXPIRE_AT * 1000

  const sid = nanoid()
  const payload: authHelper.SessionData = {
    id: String(user._id),
    sid,
    tv: user.tokenVersion ?? 0,
  }
  const token = await authHelper.encryptJWT(payload, stayConnected)
  // R34 registry row + last-login stamp; R35 new-device notice.
  // Best-effort inside: never fails the sign-in.
  await recordLoginSession(req, String(user._id), sid, user.tokenVersion ?? 0, stayConnected)

  const loggedUser: bookcarsTypes.User = {
    _id: String(user._id),
    email: user.email,
    fullName: user.fullName,
    language: user.language,
    enableEmailNotifications: user.enableEmailNotifications,
    emailNotificationCategories: user.emailNotificationCategories,
    blacklisted: user.blacklisted,
    avatar: user.avatar,
    type: user.type,
    supplier: user.supplier ? String(user.supplier) : undefined,
  }

  if (mobile) {
    loggedUser.accessToken = token
    res.status(200).send(loggedUser)
    return
  }

  const cookieName = authHelper.getAuthCookieName(req)
  res
    .clearCookie(cookieName)
    .cookie(cookieName, token, cookieOptions)
    .status(200)
    .send(loggedUser)
}
