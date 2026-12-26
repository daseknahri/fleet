import axios from 'axios'
import env from '@/config/env.config'
import { networkRetryDelayMs } from '@/utils/networkRetry'
import { shouldEndSessionOn401 } from '@/utils/sessionExpiry'

// R15 (B3) — a hung request on a throttled VPS must resolve: 30s,
// then the caller shows the localized check-before-retrying message.
const axiosInstance = axios.create({ baseURL: env.API_HOST, timeout: 30000 })

// GA-Q4-4 (#54): mutations require network — honest offline state, no
// silent queuing. When the browser reports offline, non-GET requests are
// rejected here, before anything is sent, and the OfflineBanner is told
// (via a window event) so it can show the localized reason. The banner
// owns the message because this module cannot import the lang strings
// itself (langHelper -> UserService -> this module would be circular).
// Reads go through untouched: the API is network-only in the service
// worker too, so a read either reaches the server or fails honestly.
axiosInstance.interceptors.request.use((config) => {
  // R22 — tell the backend the app language so validation errors
  // come back localized (stable code + message). Read storage
  // directly: importing UserService here would be circular.
  try {
    const storedUser = JSON.parse(localStorage.getItem('bc-be-user') ?? 'null') as { language?: string } | null
    const appLanguage = storedUser?.language || localStorage.getItem('bc-be-language') || ''
    if (['en', 'fr', 'ar', 'es'].includes(appLanguage)) {
      config.headers.set('Accept-Language', appLanguage)
    }
  } catch {
    // Language is best-effort; the backend falls back to English.
  }
  const method = (config.method ?? 'get').toLowerCase()
  if (method !== 'get' && method !== 'head' && method !== 'options' && typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('ga:offline-mutation-blocked'))
    }
    return Promise.reject(Object.assign(new Error('OFFLINE_NO_NETWORK'), { code: 'OFFLINE_NO_NETWORK' }))
  }
  return config
})

// Console-network 25 Dec 2026: a deploy cutover closes in-flight
// connections (ERR_CONNECTION_CLOSED / AxiosError "Network Error")
// on every endpoint at once. GET/HEAD requests retry silently with
// backoff (utils/networkRetry) so pages and badge polls recover
// when the API container is back seconds later. Mutations, HTTP
// error responses and timeouts are never retried here.
type NetworkRetryConfig = import('axios').InternalAxiosRequestConfig & { __gaNetworkRetryCount?: number }

axiosInstance.interceptors.response.use(undefined, async (error: unknown) => {
  // Harden 26 Dec 2026 - a 401 mid-action ends the dead session and
  // lands on sign-in instead of stranding the operator (see
  // utils/sessionExpiry). The rejection still propagates so callers
  // stop their spinners; navigation happens once because the stored
  // user is cleared first.
  try {
    const status = (error as { response?: { status?: number } } | null)?.response?.status
    const url = (error as { config?: { url?: string } } | null)?.config?.url
    const hasStoredUser = typeof localStorage !== 'undefined' && !!localStorage.getItem('bc-be-user')
    if (typeof window !== 'undefined' && shouldEndSessionOn401(status, url, window.location.pathname, hasStoredUser)) {
      localStorage.removeItem('bc-be-user')
      window.location.assign('/sign-in')
    }
  } catch {
    // Session-expiry redirect is best-effort; never mask the error.
  }
  const config = (error as { config?: NetworkRetryConfig } | null)?.config
  const attempt = config?.__gaNetworkRetryCount ?? 0
  const delay = config ? networkRetryDelayMs(error, attempt) : null
  if (!config || delay === null) {
    return Promise.reject(error)
  }
  config.__gaNetworkRetryCount = attempt + 1
  await new Promise((resolve) => {
 setTimeout(resolve, delay)
})
  return axiosInstance(config)
})

export default axiosInstance
