import env from '@/config/env.config'
import { formatMoneyAmount } from '@/utils/moneyCore'
import { isAgencyMidnight } from '@/utils/bookingTruth'
import * as UserService from '@/services/UserService'
import {
  agencyTimeZone,
  agencyDateInputBoundsMs,
  agencyDateParts,
  agencyDayEndMs,
  agencyDayStartMs,
  agencyLocaleForLanguage,
  formatAgencyDateTimeValue,
  formatAgencyDateValue,
  formatCalendarDateValue,
  isolateBidiForLanguage,
} from '@/utils/agencyDateCore'

// Wave D (R15 B9/B10) - one money/date formatter for the admin.
// Currency: always 2 decimals (Invoices already forced 2dp while
// Dashboard/Payments/CashJournal dropped trailing zeros, so the same
// amount read differently per page). Default currency comes from
// env.CURRENCY, whose fallback is MAD (never '$').
// Dates: pinned to the configured agency timezone (R35:
// VITE_BC_TIMEZONE, default Africa/Casablanca), so an
// owner travelling abroad sees the agency day, not the browser day.
// R31 (gap-hunt #6): the pure date logic lives in agencyDateCore.ts
// (Jest-pinned at the timezone boundary); this file only binds it to
// the signed-in user's language. Every admin date surface goes
// through these helpers - no bare toLocaleDateString(language),
// which rendered the browser's day in the user's language.

export {
  agencyDateInputBoundsMs,
  agencyDateParts,
  agencyDayEndMs,
  agencyDayStartMs,
}

// R35 (gap-hunt #5c): the CONFIGURED agency timezone
// (VITE_BC_TIMEZONE via env.config, default Africa/Casablanca).
// env is imported first above, so the setter has already run when
// this const is evaluated. Scheduler/dashboard/invoice surfaces
// import this name and follow the provisioned zone.
export const AGENCY_TIME_ZONE = agencyTimeZone()

// R29 - client mirror of the server money ceiling
// (backend/src/utils/moneyCeiling.ts): a single amount above
// 10,000,000 MAD-equivalent is refused by the API with 400; money
// inputs carry it as their max so a fat-fingered amount is caught
// before submit. The server stays authoritative.
export const MAX_MONEY_AMOUNT = 10_000_000

export const uiLocale = () => agencyLocaleForLanguage(UserService.getLanguage())

/**
 * R32 (gap-hunt #6): locale for a message addressed to the client -
 * the client's stored language when supported, else the operator's.
 */
export const localeForClientLanguage = (language?: string | null): string => {
  const code = typeof language === 'string' ? language.trim().toLowerCase().slice(0, 2) : ''
  return code === 'en' || code === 'fr' || code === 'ar' || code === 'es'
    ? agencyLocaleForLanguage(code)
    : uiLocale()
}

// Help+simplify 21 Dec 2026 (M-P0-7): wrap every amount in a bidi
// isolate (U+2066..U+2069) so number+currency+sign never reorder
// inside an Arabic sentence (the "MAD 500 1" bug class). UI only:
// backend formatPrice (PDF/email) is deliberately untouched.
export const formatAmount = (amount: number | undefined | null, currency?: string) => (
  formatMoneyAmount(amount, currency || env.CURRENCY, uiLocale())
)

// Arabic bidi isolate for dates (see agencyDateCore): FSI..PDI in
// Arabic, byte-identical in FR/EN/ES.
export const isolateBidi = (text: string) => isolateBidiForLanguage(text, UserService.getLanguage())

export const formatDateTime = (value: Date | string | undefined | null) => (
  value ? isolateBidi(formatAgencyDateTimeValue(value, uiLocale())) : '—'
)

// Opfix25 B - a planned 00:00 is date-only, not an exact hour: render
// the date plus the caller's "time to confirm" label instead of 00:00.
export const formatPlannedDateTime = (
  value: Date | string | undefined | null,
  timeToConfirmLabel: string,
) => (value && isAgencyMidnight(value)
  ? `${formatDate(value)} · ${timeToConfirmLabel}`
  : formatDateTime(value))

/** Agency-wall date for an instant (booking day, due day, billing). */
export const formatDate = (value: Date | string | undefined | null) => (
  value ? isolateBidi(formatAgencyDateValue(value, uiLocale())) : '—'
)

/** Same helper under its explicit name for new call sites. */
export const formatAgencyDate = formatDate

/** R32: agency-wall date in the client's language (WhatsApp prefill). */
export const formatDateForLanguage = (
  value: Date | string | undefined | null,
  language?: string | null,
) => (value
  ? isolateBidiForLanguage(
    formatAgencyDateValue(value, localeForClientLanguage(language)),
    language || undefined,
  )
  : '—')

/** R32: agency-wall date+time in the client's language (WhatsApp prefill). */
export const formatDateTimeForLanguage = (
  value: Date | string | undefined | null,
  language?: string | null,
) => (value
  ? isolateBidiForLanguage(
    formatAgencyDateTimeValue(value, localeForClientLanguage(language)),
    language || undefined,
  )
  : '—')

/** R32: amount in the client's language (WhatsApp prefill). */
export const formatAmountForLanguage = (
  amount: number | undefined | null,
  currency: string | undefined,
  language?: string | null,
) => (
  formatMoneyAmount(amount, currency || env.CURRENCY, localeForClientLanguage(language))
)

/** R32: bare amount number in the client's language (template carries currency). */
export const formatAmountValueForLanguage = (
  amount: number | undefined | null,
  language?: string | null,
) => new Intl.NumberFormat(localeForClientLanguage(language), {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(amount || 0)

/**
 * Calendar date for a document expiry (CIN/passport/licence): the
 * printed day, identical in every browser timezone.
 */
export const formatCalendarDate = (value: Date | string | undefined | null) => (
  value ? isolateBidi(formatCalendarDateValue(value, uiLocale())) : '—'
)
