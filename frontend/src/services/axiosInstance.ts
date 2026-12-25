import axios from 'axios'
import env from '@/config/env.config'
import { networkRetryDelayMs } from '@/utils/networkRetry'

// R15 (B3) — 30s timeout: a hung checkout/save must resolve with an
// honest error instead of spinning forever.
const axiosInstance = axios.create({ baseURL: env.API_HOST, timeout: 30000 })

axiosInstance.interceptors.request.use((config) => {
  // R22 — tell the backend the app language so validation errors
  // come back localized (stable code + message). Read storage
  // directly: importing UserService here would be circular.
  try {
    const storedUser = JSON.parse(localStorage.getItem('bc-fe-user') ?? 'null') as { language?: string } | null
    const appLanguage = storedUser?.language || localStorage.getItem('bc-fe-language') || ''
    if (['en', 'fr', 'ar', 'es'].includes(appLanguage)) {
      config.headers.set('Accept-Language', appLanguage)
    }
  } catch {
    // Language is best-effort; the backend falls back to English.
  }
  // Fullproc-D: mutations require network (admin parity). Offline
  // non-GET requests are rejected before sending - a checkout or QR
  // upload must fail honestly, never queue silently or spin.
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
