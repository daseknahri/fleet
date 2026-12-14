import axios from 'axios'
import env from '@/config/env.config'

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

export default axiosInstance
