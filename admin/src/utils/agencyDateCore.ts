/**
 * R31 (gap-hunt #6) - pure agency date core for the admin.
 *
 * No imports on purpose: admin/src/utils/format.ts wraps these with
 * the signed-in user's language, and the backend Jest suite imports
 * this file directly to pin the timezone boundary behaviour (the
 * wrapper's env/UserService imports cannot load under Jest).
 *
 * House rule: every operator date renders on the agency wall clock
 * (configured VITE_BC_TIMEZONE, default Africa/Casablanca - R35),
 * never the browser's timezone. An owner
 * travelling abroad, or a phone left on another zone, must still
 * read the day the agency means - a midnight pickup rendered in
 * America/New_York is the previous day, which is exactly how a
 * booking/expiry gets misread. Morocco's Ramadan clock change
 * (UTC+1, dropping to UTC+0) is honoured by Intl, never hardcoded.
 */

export const DEFAULT_AGENCY_TIME_ZONE = 'Africa/Casablanca'

/**
 * R35 (gap-hunt #5c) - the agency timezone is configuration, not a
 * constant: the backend reads BC_TIMEZONE and each SPA build carries
 * the same value as VITE_BC_TIMEZONE (provision writes both from one
 * --timezone flag; deploy-verify asserts the pair match). Before
 * this, both SPAs hardcoded Africa/Casablanca, so a copy provisioned
 * outside Morocco split money days differently on each side of the
 * API. The configured zone lives here (pure, no imports, Jest-pinned)
 * and admin/src/config/env.config.ts sets it once at module init
 * from the build env; every helper below reads it at call time.
 * Unset/invalid keeps the historical Africa/Casablanca default, so
 * the current production build is byte-identical.
 */
export const resolveAgencyTimeZone = (value?: string | null): string => {
  const candidate = typeof value === 'string' ? value.trim() : ''
  if (!candidate) {
    return DEFAULT_AGENCY_TIME_ZONE
  }
  try {
    // Throws RangeError on a non-IANA name; a typo'd build arg must
    // fall back loud-and-safe to the default, never crash Intl at
    // render time on every operator screen.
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

/**
 * Historical name, kept as the DEFAULT zone for direct core imports
 * (tests pin the boundary behaviour against it). UI code imports
 * AGENCY_TIME_ZONE from utils/format, which is the configured zone.
 */
export const AGENCY_TIME_ZONE = DEFAULT_AGENCY_TIME_ZONE

/** UI locale for an admin language code (Arabic = ar-MA, not bare ar). */
export const agencyLocaleForLanguage = (language?: string): string => (
  language === 'ar' ? 'ar-MA' : language === 'fr' ? 'fr-MA' : language === 'es' ? 'es-ES' : 'en-GB'
)

/**
 * Arabic bidi fix (22 Dec 2026): an ar-MA date mixes RTL month text
 * with digit groups; embedded in an Arabic sentence its parts
 * reorder. A first-strong isolate (U+2068..U+2069) keeps the date
 * one unit with its own internal order. FR/EN/ES stay byte-identical.
 */
export const isolateBidiForLanguage = (text: string, language?: string): string => (
  language === 'ar' ? `\u2068${text}\u2069` : text
)

const toValidDate = (value: Date | string | undefined | null): Date | null => {
  if (!value) {
    return null
  }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Agency-wall date for an instant, e.g. a booking pickup day. */
export const formatAgencyDateValue = (
  value: Date | string | undefined | null,
  locale: string,
): string => {
  const date = toValidDate(value)
  return date
    ? new Intl.DateTimeFormat(locale, {
      timeZone: agencyTimeZone(),
      year: 'numeric', month: 'short', day: 'numeric',
    }).format(date)
    : '—'
}

/** Agency-wall date + time for an instant, e.g. a request timestamp. */
export const formatAgencyDateTimeValue = (
  value: Date | string | undefined | null,
  locale: string,
): string => {
  const date = toValidDate(value)
  return date
    ? new Intl.DateTimeFormat(locale, {
      timeZone: agencyTimeZone(),
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(date)
    : '—'
}

// Offset (ms) of the agency timezone at the given instant, derived
// from Intl so a future Morocco clock change is honoured.
const agencyOffsetMs = (date: Date): number => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: agencyTimeZone(),
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

/** Agency-calendar parts (year/month/day) for an instant. */
export const agencyDateParts = (date: Date): { year: number, month: number, day: number } => {
  const shifted = new Date(date.getTime() + agencyOffsetMs(date))
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() }
}

/**
 * Calendar date (CIN/passport/licence expiry): a day printed on a
 * document, not an instant. A bare yyyy-mm-dd value is that literal
 * day in every timezone; a stored timestamp (the date picker saves
 * 10:00 browser-local, paper scan saves UTC midnight) resolves to
 * its Africa/Casablanca calendar day. Either way the rendered day
 * never shifts with the viewer's browser zone.
 */
export const formatCalendarDateValue = (
  value: Date | string | undefined | null,
  locale: string,
): string => {
  if (!value) {
    return '—'
  }
  let parts: { year: number, month: number, day: number } | null = null
  if (typeof value === 'string') {
    const bare = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (bare) {
      parts = { year: Number(bare[1]), month: Number(bare[2]) - 1, day: Number(bare[3]) }
    }
  }
  if (!parts) {
    const date = toValidDate(value)
    if (!date) {
      return '—'
    }
    parts = agencyDateParts(date)
  }
  // Noon UTC on the calendar day, formatted in UTC: the literal day,
  // with the locale's month name and digit shapes.
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    year: 'numeric', month: 'short', day: 'numeric',
  }).format(new Date(Date.UTC(parts.year, parts.month, parts.day, 12)))
}

// Start/end (epoch ms) of the agency day containing `date`, or of an
// explicit agency calendar date (month is 0-based).
export const agencyDayStartMs = (date: Date): number => {
  const { year, month, day } = agencyDateParts(date)
  const utcMidnight = Date.UTC(year, month, day)
  return utcMidnight - agencyOffsetMs(new Date(utcMidnight))
}

export const agencyDayEndMs = (date: Date): number => (
  agencyDayStartMs(new Date(agencyDayStartMs(date) + 36 * 60 * 60 * 1000)) - 1
)

// Bounds for a yyyy-mm-dd agency calendar date (date-input value).
export const agencyDateInputBoundsMs = (value: string): { start: number, end: number } => {
  const [year, month, day] = value.split('-').map(Number)
  const utcMidnight = Date.UTC(year, (month || 1) - 1, day || 1)
  const start = utcMidnight - agencyOffsetMs(new Date(utcMidnight))
  const nextUtcMidnight = Date.UTC(year, (month || 1) - 1, (day || 1) + 1)
  const end = nextUtcMidnight - agencyOffsetMs(new Date(nextUtcMidnight)) - 1
  return { start, end }
}
