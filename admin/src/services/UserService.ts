import axios from 'axios'
import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'
import env from '@/config/env.config'
import { persistLanguageChoice, resolveStoredLanguage } from '@/utils/languagePersistence'

/**
 * Create a User.
 *
 * @param {bookcarsTypes.CreateUserPayload} data
 * @returns {Promise<number>}
 */
export const create = (data: bookcarsTypes.CreateUserPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/create-user',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Sign up.
 *
 * @param {bookcarsTypes.SignUpPayload} data
 * @returns {Promise<number>}
 */
export const assignClientAgency = (clientId: string, supplierId: string): Promise<number> =>
  axiosInstance.post('/api/assign-client-agency', { clientId, supplierId }, { withCredentials: true }).then((res) => res.status)

export const signup = (data: bookcarsTypes.SignUpPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/admin-sign-up',
      data
    )
    .then((res) => res.status)

/**
 * Check a validation token.
 *
 * @param {string} userId
 * @param {string} email
 * @param {string} token
 * @returns {Promise<number>}
 */
export const checkToken = (userId: string, email: string, token: string): Promise<number> =>
  axiosInstance
    .get(
      `/api/check-token/${env.APP_TYPE}/${encodeURIComponent(userId)}/${encodeURIComponent(email)}/${encodeURIComponent(token)}`
    )
    .then((res) => res.status)

/**
 * Delete validation tokens.
 *
 * @param {string} userId
 * @returns {Promise<number>}
 */
export const deleteTokens = (userId: string): Promise<number> =>
  axiosInstance
    .delete(
      `/api/delete-tokens/${encodeURIComponent(userId)}`
    )
    .then((res) => res.status)

/**
 * Resend a forgotten password or activation email.
 *
 * @param {?string} [email]
 * @param {boolean} [reset=false]
 * @param {string} [appType=bookcarsTypes.AppType.Admin]
 * @returns {Promise<number>}
 */
export const resend = (email?: string, reset = false, appType: string = bookcarsTypes.AppType.Admin): Promise<number> =>
  axiosInstance
    .post(
      `/api/resend/${appType}/${encodeURIComponent(email || '')}/${reset}`
    )
    .then((res) => res.status)

/**
 * Activate an account.
 *
 * @param {bookcarsTypes.ActivatePayload} data
 * @returns {Promise<number>}
 */
export const activate = (data: bookcarsTypes.ActivatePayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/activate',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Sign in.
 *
 * @param {bookcarsTypes.SignInPayload} data
 * @returns {Promise<{ status: number, data: bookcarsTypes.User }>}
 */
// R35 (gap-hunt #1): an enrolled account's password sign-in answers
// a two-factor challenge instead of a user - never stored as the
// signed-in user.
export interface TwoFactorChallengeResponse {
  twoFactorRequired: true
  challengeToken: string
}

export type SignInResponse = bookcarsTypes.User | TwoFactorChallengeResponse

export const isTwoFactorChallenge = (
  data: SignInResponse,
): data is TwoFactorChallengeResponse => (
  (data as TwoFactorChallengeResponse).twoFactorRequired === true
)

export const signin = (data: bookcarsTypes.SignInPayload): Promise<{ status: number, data: SignInResponse }> =>
  axiosInstance
    .post(
      `/api/sign-in/${env.APP_TYPE}`,
      data,
      { withCredentials: true }
    )
    .then((res) => {
      if (res.data && res.data._id) {
        localStorage.setItem('bc-be-user', JSON.stringify(res.data))
      }
      return { status: res.status, data: res.data }
    })

export const twoFactorChallenge = (
  challengeToken: string,
  code: string,
  stayConnected?: boolean,
): Promise<{ status: number, data: bookcarsTypes.User }> =>
  axiosInstance
    .post(
      '/api/two-factor/challenge',
      { challengeToken, code, stayConnected },
      { withCredentials: true }
    )
    .then((res) => {
      if (res.data && res.data._id) {
        localStorage.setItem('bc-be-user', JSON.stringify(res.data))
      }
      return { status: res.status, data: res.data }
    })

/**
 * Sign out.
 *
 * @param {boolean} [redirect=true]
 */
export const signout = async (redirect = true) => {
  const deleteAllCookies = () => {
    const cookies = document.cookie.split(';')

    for (const cookie of cookies) {
      const eqPos = cookie.indexOf('=')
      const name = (eqPos > -1 ? cookie.substring(0, eqPos) : cookie).trim()
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
    }
  }

  sessionStorage.clear()
  localStorage.removeItem('bc-be-user')
  deleteAllCookies()

  // Best-effort server revocation: local session is already cleared
  // above, so a network/405 failure must never surface as an uncaught
  // error or block the redirect (2026-12-23 sign-out 405).
  try {
    await axiosInstance
      .post(
        '/api/sign-out',
        null,
        { withCredentials: true }
      )
  } catch {
    // already signed out locally
  }

  if (redirect) {
    window.location.href = '/sign-in'
  }
}

/**
 * Validate autentication access token.
 *
 * @returns {Promise<number>}
 */
export const validateAccessToken = (): Promise<number> =>
  axiosInstance
    .post(
      '/api/validate-access-token',
      { admin: true },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Confirm an email.
 *
 * @param {string} email
 * @param {string} token
 * @returns {Promise<number>}
 */
export const confirmEmail = (email: string, token: string): Promise<number> => (
  axiosInstance
    .get(
      `/api/confirm-email/${encodeURIComponent(email)}/${encodeURIComponent(token)}`
    )
    .then((res) => res.status)
)

/**
 * Resend validation email.
 *
 * @param {bookcarsTypes.ResendLinkPayload} data
 * @returns {Promise<number>}
 */
export const resendLink = (data: bookcarsTypes.ResendLinkPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/resend-link',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Get current language.
 *
 * @returns {string}
 */
export const getLanguage = (): string => resolveStoredLanguage(
  localStorage, 'bc-be-user', 'bc-be-language', env.LANGUAGES, env.DEFAULT_LANGUAGE,
)

/**
 * Get language from query strings.
 *
 * @returns {(string | null)}
 */
export const getQueryLanguage = (): string | null => {
  const params = new URLSearchParams(window.location.search)
  if (params.has('l')) {
    return params.get('l') || ''
  }
  return ''
}

/**
 * Update language.
 *
 * @param {bookcarsTypes.UpdateLanguagePayload} data
 * @returns {Promise<number>}
 */
export const updateLanguage = async (data: bookcarsTypes.UpdateLanguagePayload): Promise<number> => {
  // Local persistence first (opfix26-d): the choice applies on this
  // device immediately and survives reload and sign-out even if the
  // account sync fails, and a missing/corrupted user snapshot must
  // never throw into the language menu.
  persistLanguageChoice(localStorage, 'bc-be-user', 'bc-be-language', data.language)
  try {
    const res = await axiosInstance.post(
      '/api/update-language',
      data,
      { withCredentials: true }
    )
    return res.status
  } catch {
    // Applied locally; the account preference syncs on the next change.
    return 200
  }
}

/**
 * Set language.
 *
 * @param {string} lang
 */
export const setLanguage = (lang: string) => {
  persistLanguageChoice(localStorage, 'bc-be-user', 'bc-be-language', lang)
}

/**
 * Get current User.
 *
 * @returns {bookcarsTypes.User|null}
 */
// Heavy 26 Dec 2026 (round b) - a corrupted stored-user value must
// sign out cleanly, not crash every page on JSON.parse.
const parseStoredUser = (key: string): bookcarsTypes.User | null => {
  try {
    const user = JSON.parse(localStorage.getItem(key) ?? 'null') as bookcarsTypes.User | null
    return user && typeof user === 'object' ? user : null
  } catch {
    return null
  }
}

export const getCurrentUser = (): bookcarsTypes.User | null => parseStoredUser('bc-be-user')

/**
 * Get User by ID.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.User|null>}
 */
export const getUser = (id?: string): Promise<bookcarsTypes.User | null> => {
  if (id) {
    return axiosInstance
      .get(
        `/api/user/${encodeURIComponent(id)}`,
        { withCredentials: true }
      )
      .then((res) => res.data)
  }
  return new Promise((resolve) => {
    resolve(null)
  })
}

/**
 * Get customers.
 *
 * @param {string} keyword
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.User>>}
 */
export const getDrivers = (keyword: string, page: number, size: number, supplierId?: string): Promise<bookcarsTypes.Result<bookcarsTypes.User>> =>
  axiosInstance
    .post(
      `/api/users/${page}/${size}/?s=${encodeURIComponent(keyword)}`,
      // CreateBooking 400 fix: scope the driver picker to the booking
      // agency and to bookable clients only (blocked/blacklisted and
      // another agency's client 400/403 at create).
      { types: [bookcarsTypes.RecordType.User], supplier: supplierId, bookableOnly: !!supplierId },
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Get Users.
 *
 * @param {bookcarsTypes.GetUsersBody} payload
 * @param {string} keyword
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.User>>}
 */
export const getUsers = (
  payload: bookcarsTypes.GetUsersBody,
  keyword: string,
  page: number,
  size: number
): Promise<bookcarsTypes.Result<bookcarsTypes.User>> =>
  axiosInstance
    .post(
      `/api/users/${page}/${size}/?s=${encodeURIComponent(keyword)}`,
      payload,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Update a User.
 *
 * @param {bookcarsTypes.UpdateUserPayload} data
 * @returns {Promise<number>}
 */
export const updateUser = (data: bookcarsTypes.UpdateUserPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/update-user',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Update email notifications flag.
 *
 * @param {bookcarsTypes.UpdateEmailNotificationsPayload} data
 * @returns {Promise<number>}
 */
export const updateEmailNotifications = (data: bookcarsTypes.UpdateEmailNotificationsPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/update-email-notifications',
      data,
      { withCredentials: true }
    )
    .then((res) => {
      if (res.status === 200) {
        const user = getCurrentUser()
        if (user) {
          user.enableEmailNotifications = data.enableEmailNotifications
          localStorage.setItem('bc-be-user', JSON.stringify(user))
        }
      }
      return res.status
    })

/**
 * Create a temporary avatar.
 *
 * @param {Blob} file
 * @returns {Promise<string>}
 */
export const createAvatar = (file: Blob): Promise<string> => {
  const formData = new FormData()
  formData.append('image', file)

  return axiosInstance
    .post(
      '/api/create-avatar',
      formData,
      {
        withCredentials: true,
        headers: { 'Content-Type': 'multipart/form-data' }
      },
    )
    .then((res) => res.data)
}

/**
 * Update Avatar.
 *
 * @param {string} userId
 * @param {Blob} file
 * @returns {Promise<number>}
 */
export const updateAvatar = (userId: string, file: Blob): Promise<number> => {
  const formData = new FormData()
  formData.append('image', file)

  return axiosInstance
    .post(
      `/api/update-avatar/${encodeURIComponent(userId)}`,
      formData,
      {
        withCredentials: true,
        headers: { 'Content-Type': 'multipart/form-data' }
      },
    )
    .then((res) => res.status)
}

/**
 * Delete Avatar.
 *
 * @param {string} userId
 * @returns {Promise<number>}
 */
export const deleteAvatar = (userId: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/delete-avatar/${encodeURIComponent(userId)}`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Delete temporary Avatar.
 *
 * @param {string} avatar
 * @returns {Promise<number>}
 */
export const deleteTempAvatar = (avatar: string): Promise<number> => (
  axiosInstance
    .post(
      `/api/delete-temp-avatar/${encodeURIComponent(avatar)}`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.status)
)

/**
 * Check Password.
 *
 * @param {string} id
 * @param {string} pass
 * @returns {Promise<number>}
 */
export const checkPassword = (id: string, pass: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/check-password/${encodeURIComponent(id)}`,
      { password: pass },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Change Password.
 *
 * @param {bookcarsTypes.ChangePasswordPayload} data
 * @returns {Promise<number>}
 */
export const changePassword = (data: bookcarsTypes.ChangePasswordPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/change-password',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

// R34 (gap-hunt #5) - active-session list + per-device revocation.
export interface UserSessionInfo {
  sid: string
  deviceLabel: string
  userAgent: string | null
  ip: string | null
  createdAt: string | null
  lastSeenAt: string
  expireAt: string
  current: boolean
}

export interface UserSessionsResponse {
  userId: string
  lastLoginAt: string | null
  sessions: UserSessionInfo[]
}

export const getSessions = (userId: string): Promise<UserSessionsResponse> =>
  axiosInstance
    .get(`/api/sessions/${encodeURIComponent(userId)}`, { withCredentials: true })
    .then((res) => res.data as UserSessionsResponse)

export const revokeSession = (userId: string, sid: string): Promise<number> =>
  axiosInstance
    .post(`/api/sessions/${encodeURIComponent(userId)}/revoke`, { sid }, { withCredentials: true })
    .then((res) => (res.data as { revoked: number }).revoked)

export const revokeOtherSessions = (userId: string): Promise<number> =>
  axiosInstance
    .post(`/api/sessions/${encodeURIComponent(userId)}/revoke-others`, null, { withCredentials: true })
    .then((res) => (res.data as { revoked: number }).revoked)

// R35 (gap-hunt #1) - optional TOTP two-factor self-service.
export interface TwoFactorStatus {
  eligible: boolean
  enabled: boolean
  enabledAt: string | null
  recoveryCodesRemaining: number
}

export interface TwoFactorSetup {
  otpauthUri: string
  qrCodeDataUrl: string
  secret: string
  expiresAt: string
}

export const getTwoFactorStatus = (): Promise<TwoFactorStatus> =>
  axiosInstance
    .get('/api/two-factor/status', { withCredentials: true })
    .then((res) => res.data as TwoFactorStatus)

export const setupTwoFactor = (password: string): Promise<TwoFactorSetup> =>
  axiosInstance
    .post('/api/two-factor/setup', { password }, { withCredentials: true })
    .then((res) => res.data as TwoFactorSetup)

export const enableTwoFactor = (code: string): Promise<{ enabled: boolean, recoveryCodes: string[], sessionsRevoked: boolean }> =>
  axiosInstance
    .post('/api/two-factor/enable', { code }, { withCredentials: true })
    .then((res) => res.data)

export const disableTwoFactor = (password: string, code: string): Promise<{ enabled: boolean, sessionsRevoked: boolean }> =>
  axiosInstance
    .post('/api/two-factor/disable', { password, code }, { withCredentials: true })
    .then((res) => res.data)

/**
 * Delete Users.
 *
 * Legacy plain-array body: Staff/Supplier targets keep today's
 * hard-delete byte-for-byte. Client targets must go through the
 * trash flow (trashUsers) or the purge flow (purgeUsers) instead.
 *
 * @param {string[]} ids
 * @returns {Promise<number>}
 */
export const deleteUsers = (ids: string[]): Promise<number> => (
  axiosInstance
    .post(
      '/api/delete-users',
      ids,
      { withCredentials: true }
    )
    .then((res) => res.status)
)

/**
 * Purge Clients from trash (GA-PAR-22).
 *
 * Refuses live clients (409 NOT_TRASHED) and clients with any booking
 * (409 PURGE_BLOCKED_BOOKING). Called only from the Trash view; the
 * reason is required (3–1000).
 *
 * @param {string[]} ids
 * @param {string} reason
 * @returns {Promise<number>}
 */
export const purgeUsers = (ids: string[], reason: string): Promise<number> => (
  axiosInstance
    .post(
      '/api/delete-users',
      { ids, reason },
      { withCredentials: true }
    )
    .then((res) => res.status)
)

/**
 * Trash Clients (GA-PAR-22).
 *
 * @param {string[]} ids
 * @param {string} reason
 * @returns {Promise<number>}
 */
export const trashUsers = (ids: string[], reason: string): Promise<number> =>
  axiosInstance
    .post(
      '/api/trash-users',
      { ids, reason },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Restore Clients (GA-PAR-22).
 *
 * @param {string[]} ids
 * @param {string} [reason]
 * @returns {Promise<number>}
 */
export const restoreUsers = (ids: string[], reason?: string): Promise<number> =>
  axiosInstance
    .post(
      '/api/restore-users',
      { ids, reason },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Get Trashed Clients (GA-PAR-22).
 *
 * @param {string} keyword
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.User>>}
 */
export const getTrashedUsers = (keyword: string, page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.User>> =>
  axiosInstance
    .post(
      `/api/trashed-users/${page}/${size}/${getLanguage()}/?s=${encodeURIComponent(keyword)}`,
      {},
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Get the trash-warning figures for one Client (GA-PAR-22, §5.7).
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.TrashWarning>}
 */
export const getUserTrashWarning = (id: string): Promise<bookcarsTypes.TrashWarning> =>
  axiosInstance
    .get(
      `/api/users/${encodeURIComponent(id)}/trash-warning`,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
* Create temporary license.
*
* @param {Blob} file
* @returns {Promise<string>}
*/
export const createLicense = (file: Blob): Promise<string> => {
  const formData = new FormData()
  formData.append('file', file)

  return axiosInstance
    .post(
      '/api/create-license',
      formData,
      {
        withCredentials: true,
        headers: { 'Content-Type': 'multipart/form-data' }
      },
    )
    .then((res) => res.data)
}

/**
 * Update license.
 *
 * @param {string} userId

 * @param {Blob} file
 * @returns {Promise<bookcarsTypes.Response<string>>}
 */
export const updateLicense = (userId: string, file: Blob): Promise<bookcarsTypes.Response<string>> => {
  const formData = new FormData()
  formData.append('file', file)

  return axiosInstance
    .post(
      `/api/update-license/${userId}`,
      formData,
      {
        withCredentials: true,
        headers: { 'Content-Type': 'multipart/form-data' }
      },
    )
    .then((res) => ({ status: res.status, data: res.data }))
}

/**
 * Delete license.
 *
 * @param {string} userId
 * @param {string} language
 * @returns {Promise<number>}
 */
export const deleteLicense = (userId: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/delete-license/${userId}`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
* Delete a temporary license file.
*
* @param {string} file
* @returns {Promise<number>}
*/
export const deleteTempLicense = (file: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/delete-temp-license/${encodeURIComponent(file)}`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
* Get client IP.
*
* @async
* @returns {Promise<string>}
*/
export const getIP = async (): Promise<string> => {
  const res = await axios.get('https://api.ipify.org/?format=json', { timeout: 3000 })
  return String(res.data.ip)
}

/**
* Validate Google reCAPTCHA v3 token.
*
* @param {string} token
* @param {string} ip
* @returns {Promise<number>}
*/
export const verifyRecaptcha = (token: string, ip: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/verify-recaptcha/${encodeURIComponent(token)}/${encodeURIComponent(ip)}`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
* Send an email. reCAPTCHA is mandatory.
*
* @param {bookcarsTypes.SendEmailPayload} payload
* @returns {Promise<number>}
*/
export const sendEmail = (payload: bookcarsTypes.SendEmailPayload): Promise<number> =>
  axiosInstance
    .post(
      '/api/send-email',
      payload,
    )
    .then((res) => res.status)

/**
* Check if password exists.
*
* @param {string} id
* @returns {Promise<bookcarsTypes.User|null>}
*/
export const hasPassword = (id: string): Promise<number> => axiosInstance
  .get(
    `/api/has-password/${encodeURIComponent(id)}`,
    { withCredentials: true }
  )
  .then((res) => res.status)
/**
 * GA-PAR-04: upload one client document (private store).
 *
 * @param {string} userId
 * @param {Blob} file
 * @param {string} kind
 * @returns {Promise<bookcarsTypes.Response<bookcarsTypes.ClientDocument>>}
 */
export const uploadClientDocument = (userId: string, file: Blob, kind: string): Promise<bookcarsTypes.Response<bookcarsTypes.ClientDocument>> => {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('kind', kind)

  return axiosInstance
    .post(
      `/api/client-documents/${encodeURIComponent(userId)}`,
      formData,
      {
        withCredentials: true,
        headers: { 'Content-Type': 'multipart/form-data' }
      },
    )
    .then((res) => ({ status: res.status, data: res.data }))
}

/**
 * GA-PAR-04: delete exactly one client document.
 *
 * @param {string} userId
 * @param {string} file
 * @returns {Promise<number>}
 */
export const deleteClientDocument = (userId: string, file: string): Promise<number> => (
  axiosInstance
    .post(
      `/api/delete-client-document/${encodeURIComponent(userId)}/${encodeURIComponent(file)}`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.status)
)

/**
 * F5b (W2-06): verify or reject one client document. `status` must be
 * 'verified' or 'rejected'; returns the updated document.
 *
 * @param {string} userId
 * @param {string} file
 * @param {string} status
 * @returns {Promise<bookcarsTypes.Response<bookcarsTypes.ClientDocument>>}
 */
export const verifyClientDocument = (userId: string, file: string, status: string): Promise<bookcarsTypes.Response<bookcarsTypes.ClientDocument>> => (
  axiosInstance
    .post(
      `/api/verify-client-document/${encodeURIComponent(userId)}/${encodeURIComponent(file)}`,
      { status },
      { withCredentials: true }
    )
    .then((res) => ({ status: res.status, data: res.data }))
)

/**
 * GA-PAR-04: get a client's balance (contractReceivable semantics,
 * deposit reported separately, never netted).
 *
 * @param {string} userId
 * @returns {Promise<bookcarsTypes.ClientBalance>}
 */
export const getClientBalance = (userId: string): Promise<bookcarsTypes.ClientBalance> => (
  axiosInstance
    .get(
      `/api/users/${encodeURIComponent(userId)}/balance`,
      { withCredentials: true }
    )
    .then((res) => res.data)
)
