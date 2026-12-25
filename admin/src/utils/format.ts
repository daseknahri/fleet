import env from '@/config/env.config'
import { isAgencyMidnight } from '@/utils/bookingTruth'
import * as UserService from '@/services/UserService'

// Wave D (R15 B9/B10) — one money/date formatter for the admin.
// Currency: always 2 decimals (Invoices already forced 2dp while
// Dashboard/Payments/CashJournal dropped trailing zeros, so the same
// amount read differently per page). Default currency comes from
// env.CURRENCY, whose fallback is MAD (never '$').
// Dates: pinned to Africa/Casablanca, the agency timezone, so an
// owner travelling abroad sees the agency day, not the browser day.

export const AGENCY_TIME_ZONE = 'Africa/Casablanca'

// R29 — client mirror of the server money ceiling
// (backend/src/utils/moneyCeiling.ts): a single amount above
// 10,000,000 MAD-equivalent is refused by the API with 400; money
// inputs carry it as their max so a fat-fingered amount is caught
// before submit. The server stays authoritative.
export const MAX_MONEY_AMOUNT = 10_000_000

export const uiLocale = () => {
  const language = UserService.getLanguage()
  return language === 'ar' ? 'ar-MA' : language === 'fr' ? 'fr-MA' : language === 'es' ? 'es-ES' : 'en-GB'
}

// Help+simplify 21 Dec 2026 (M-P0-7): wrap every amount in a bidi
// isolate (U+2066..U+2069) so number+currency+sign never reorder
// inside an Arabic sentence (the "MAD 500 1" bug class). UI only:
// backend formatPrice (PDF/email) is deliberately untouched.
export const formatAmount = (amount: number | undefined | null, currency?: string) => (
  `\u2066${new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount || 0)} ${currency || env.CURRENCY}\u2069`
)

// Arabic bidi fix (22 Dec 2026): an ar-MA date ("21 دجنبر 2026،
// 20:46") mixes RTL month text with digit groups; embedded in an
// Arabic sentence its parts reorder. A first-strong isolate
// (U+2068..U+2069) keeps the date one unit with its own internal
// order. Amounts above already carry an LTR isolate; dates need
// FSI, not LRI, because the month name is Arabic. FR/EN/ES strings
// stay byte-identical.
export const isolateBidi = (text: string) => (
  UserService.getLanguage() === 'ar' ? `\u2068${text}\u2069` : text
)

export const formatDateTime = (value: Date | string | undefined | null) => (value
  ? isolateBidi(new Intl.DateTimeFormat(uiLocale(), {
    timeZone: AGENCY_TIME_ZONE,
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value)))
  : '—')

// Opfix25 B - a planned 00:00 is date-only, not an exact hour: render
// the date plus the caller's "time to confirm" label instead of 00:00.
export const formatPlannedDateTime = (
  value: Date | string | undefined | null,
  timeToConfirmLabel: string,
) => (value && isAgencyMidnight(value)
  ? `${formatDate(value)} \u00b7 ${timeToConfirmLabel}`
  : formatDateTime(value))

export const formatDate = (value: Date | string | undefined | null) => (value
  ? isolateBidi(new Intl.DateTimeFormat(uiLocale(), {
    timeZone: AGENCY_TIME_ZONE,
    year: 'numeric', month: 'short', day: 'numeric',
  }).format(new Date(value)))
  : '—')

// Offset (ms) of the agency timezone at the given instant, derived
// from Intl so a future Morocco clock change is honoured.
const agencyOffsetMs = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: AGENCY_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

// Agency-calendar parts (year/month/day) for an instant.
export const agencyDateParts = (date: Date) => {
  const shifted = new Date(date.getTime() + agencyOffsetMs(date))
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() }
}

// Start/end (epoch ms) of the agency day containing `date`, or of an
// explicit agency calendar date (month is 0-based).
export const agencyDayStartMs = (date: Date) => {
  const { year, month, day } = agencyDateParts(date)
  const utcMidnight = Date.UTC(year, month, day)
  return utcMidnight - agencyOffsetMs(new Date(utcMidnight))
}

export const agencyDayEndMs = (date: Date) => agencyDayStartMs(new Date(agencyDayStartMs(date) + 36 * 60 * 60 * 1000)) - 1

// Bounds for a yyyy-mm-dd agency calendar date (date-input value).
export const agencyDateInputBoundsMs = (value: string) => {
  const [year, month, day] = value.split('-').map(Number)
  const utcMidnight = Date.UTC(year, (month || 1) - 1, day || 1)
  const start = utcMidnight - agencyOffsetMs(new Date(utcMidnight))
  const nextUtcMidnight = Date.UTC(year, (month || 1) - 1, (day || 1) + 1)
  const end = nextUtcMidnight - agencyOffsetMs(new Date(nextUtcMidnight)) - 1
  return { start, end }
}
