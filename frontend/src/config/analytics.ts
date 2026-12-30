/**
 * R33 (gap-hunt #3) — one env-driven analytics truth.
 *
 * Before this, Histats was a hardcoded counter + hostname list in
 * utils/histats.ts while the privacy/cookie pages claimed Histats
 * unconditionally, and Google Analytics was env-gated but never
 * disclosed (and its env vars were not even forwarded into the
 * Docker build, so it could never turn on). A copy-per-client
 * storefront would have disclosed the wrong providers.
 *
 * Now the build env decides, this resolver is the single source,
 * and the loaders (histats.ts / ga4.ts via env.config) plus the
 * privacy/cookie disclosure (lang/analyticsDisclosure.ts) all read
 * the same resolved config, so what loads is what is disclosed.
 *
 * Defaults reproduce the current production storefront exactly
 * (Histats counter 5069485 on the gestionauto hostnames, GA off).
 * A new client copy gets analytics OFF from the provision pack
 * (scripts/provision-client.mjs) until it supplies its OWN counter
 * / measurement id — never the previous client's.
 */

export interface AnalyticsConfig {
  histatsEnabled: boolean
  histatsCounterId: string
  histatsHostnames: string[]
  googleAnalyticsEnabled: boolean
  googleAnalyticsId: string
  /** Provider display names actually enabled, for disclosure text. */
  providers: string[]
}

export const DEFAULT_HISTATS_COUNTER_ID = '5069485'
export const DEFAULT_HISTATS_HOSTNAMES = [
  'gestionauto.ibnbatoutaweb.com',
  'www.gestionauto.ibnbatoutaweb.com',
]

const truthy = (value: unknown): boolean => String(value ?? '').trim().toLowerCase() === 'true'
const falsy = (value: unknown): boolean => String(value ?? '').trim().toLowerCase() === 'false'

/** A real GA4 measurement id, never the shipped placeholder. */
export const isValidGoogleAnalyticsId = (value: unknown): boolean => {
  const id = String(value ?? '').trim().toUpperCase()
  return /^G-[A-Z0-9]{4,}$/.test(id) && !/^G-X+$/.test(id)
}

export const resolveAnalyticsConfig = (raw: Record<string, unknown>): AnalyticsConfig => {
  // Histats: on by default (current prod), explicitly off with
  // VITE_BC_HISTATS_ENABLED=false. An explicitly empty counter or
  // hostname list also disables it: a client copy that blanks the
  // values must not silently keep counting into another counter.
  const counterRaw = raw.VITE_BC_HISTATS_COUNTER_ID
  const hostnamesRaw = raw.VITE_BC_HISTATS_HOSTNAMES
  const histatsCounterId = counterRaw === undefined
    ? DEFAULT_HISTATS_COUNTER_ID
    : String(counterRaw).trim()
  const histatsHostnames = hostnamesRaw === undefined
    ? [...DEFAULT_HISTATS_HOSTNAMES]
    : String(hostnamesRaw).split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
  const histatsEnabled = !falsy(raw.VITE_BC_HISTATS_ENABLED)
    && /^\d+$/.test(histatsCounterId)
    && histatsHostnames.length > 0

  // GA: only when explicitly enabled AND the id is a real
  // measurement id (the G-XXXXXXXXXX placeholder never loads and
  // is never disclosed).
  const googleAnalyticsId = String(raw.VITE_BC_GOOGLE_ANALYTICS_ID ?? '').trim().toUpperCase()
  const googleAnalyticsEnabled = truthy(raw.VITE_BC_GOOGLE_ANALYTICS_ENABLED)
    && isValidGoogleAnalyticsId(googleAnalyticsId)

  const providers: string[] = []
  if (histatsEnabled) {
    providers.push('Histats')
  }
  if (googleAnalyticsEnabled) {
    providers.push('Google Analytics')
  }

  return {
    histatsEnabled,
    histatsCounterId: histatsEnabled ? histatsCounterId : '',
    histatsHostnames: histatsEnabled ? histatsHostnames : [],
    googleAnalyticsEnabled,
    googleAnalyticsId: googleAnalyticsEnabled ? googleAnalyticsId : '',
    providers,
  }
}
