import axios from 'axios'
import env from '@/config/env.config'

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

export default axiosInstance
