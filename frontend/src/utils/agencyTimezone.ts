/**
 * R35 (gap-hunt #5c) - configured agency timezone for the storefront.
 *
 * Pure module (no imports, Jest-pinned from the backend suite, same
 * shape as admin agencyDateCore): frontend/src/config/env.config.ts
 * sets the zone once at module init from VITE_BC_TIMEZONE, which
 * provision writes from the same --timezone value as the backend
 * BC_TIMEZONE and the admin build arg. Before R35 the storefront
 * hardcoded Africa/Casablanca, so a copy provisioned outside
 * Morocco rendered customer days on a different wall clock than the
 * backend day bounds. Unset/invalid keeps Africa/Casablanca, so
 * the current production build is unchanged.
 */

export const DEFAULT_AGENCY_TIME_ZONE = 'Africa/Casablanca'

export const resolveAgencyTimeZone = (value?: string | null): string => {
  const candidate = typeof value === 'string' ? value.trim() : ''
  if (!candidate) {
    return DEFAULT_AGENCY_TIME_ZONE
  }
  try {
    // Throws RangeError on a non-IANA name; fall back to the default
    // instead of crashing Intl at render time.
    new Intl.DateTimeFormat('en-US', { timeZone: candidate })
    return candidate
  } catch {
    return DEFAULT_AGENCY_TIME_ZONE
  }
}

let configuredTimeZone = DEFAULT_AGENCY_TIME_ZONE

/** Called once by env.config.ts with VITE_BC_TIMEZONE. */
export const setAgencyTimeZone = (value?: string | null): string => {
  configuredTimeZone = resolveAgencyTimeZone(value)
  return configuredTimeZone
}

/** The configured agency timezone (default Africa/Casablanca). */
export const agencyTimeZone = (): string => configuredTimeZone
