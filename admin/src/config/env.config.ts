import * as bookcarsTypes from ':bookcars-types'
import Const from './const'
import { setAgencyTimeZone } from '../utils/agencyDateCore'

//
// ISO 639-1 language codes and their labels
// https://en.wikipedia.org/wiki/List_of_ISO_639-1_codes
//
const LANGUAGES = [
  {
    code: 'en',
    label: 'English',
  },
  {
    code: 'fr',
    label: 'Français',
  },
  {
    code: 'es',
    label: 'Español',
  },
  {
    code: 'ar',
    label: 'العربية',
  },
]


// Sign-out 405 fix (2026-12-23): prod bundle baked VITE_BC_API_HOST=""
// (empty Coolify build arg), so every /api call went relative to the
// static admin/frontend origin and nginx answered POST with 405.
// Resolve a sane API host when the build arg is empty/undefined:
// admin.<domain> / <domain> -> https://api.<domain>, localhost -> :4002.
const resolveApiHost = (): string => {
  const raw = String(import.meta.env.VITE_BC_API_HOST || '').trim()
  if (raw && raw !== 'undefined' && raw !== 'null') {
    return raw.replace(/\/$/, '')
  }
  const host = window.location.hostname
  if (host === 'localhost' || host === '127.0.0.1') {
    return 'http://localhost:4002'
  }
  const domain = host.startsWith('admin.') ? host.slice('admin.'.length) : host
  return `https://api.${domain}`
}

// Heavy 26 Dec 2026 (round b) - same missing-build-arg class as the
// API-host fix above: String(undefined) baked the literal
// "undefined" into every CDN image URL. Derive the public media
// path from the API host instead (backend serves /cdn/bookcars/*);
// a correctly set build arg still wins. Temp folders are not
// served publicly, so their fallback is the public folder - a
// just-uploaded preview may miss, but never points at "undefined".
const resolveCdn = (raw: string | undefined, folder: string): string => {
  const value = String(raw || '').trim()
  if (value && value !== 'undefined' && value !== 'null') {
    return value.replace(/\/$/, '')
  }
  return `${resolveApiHost()}/cdn/bookcars/${folder}`
}

const env = {
  // Wave D (B13) — live getter: rotation/resize updates layout reads
  // instead of freezing the boot-time width.
  get isMobile() {
    return window.innerWidth <= 960
  },
  isSafari: /^((?!chrome|android).)*safari/i.test(navigator.userAgent),

  WEBSITE_NAME: String(import.meta.env.VITE_BC_WEBSITE_NAME || 'Gestion Auto'),

  APP_TYPE: bookcarsTypes.AppType.Admin,
  API_HOST: resolveApiHost(),
  LANGUAGES: LANGUAGES.map((l) => l.code),
  _LANGUAGES: LANGUAGES,
  DEFAULT_LANGUAGE: String(import.meta.env.VITE_BC_DEFAULT_LANGUAGE || 'fr'),
  PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_PAGE_SIZE), 10) || 30,
  CARS_PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_CARS_PAGE_SIZE), 10) || 15,
  BOOKINGS_PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_BOOKINGS_PAGE_SIZE), 10) || 20,
  BOOKINGS_MOBILE_PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_BOOKINGS_MOBILE_PAGE_SIZE), 10) || 10,
  CDN_USERS: resolveCdn(import.meta.env.VITE_BC_CDN_USERS, 'users'),
  CDN_TEMP_USERS: resolveCdn(import.meta.env.VITE_BC_CDN_TEMP_USERS, 'users'),
  CDN_CARS: resolveCdn(import.meta.env.VITE_BC_CDN_CARS, 'cars'),
  CDN_TEMP_CARS: resolveCdn(import.meta.env.VITE_BC_CDN_TEMP_CARS, 'cars'),
  CDN_LOCATIONS: resolveCdn(import.meta.env.VITE_BC_CDN_LOCATIONS, 'locations'),
  CDN_TEMP_LOCATIONS: resolveCdn(import.meta.env.VITE_BC_CDN_TEMP_LOCATIONS, 'locations'),
  PAGE_OFFSET: 200,
  INFINITE_SCROLL_OFFSET: 40,
  SUPPLIER_IMAGE_WIDTH: Number.parseInt(String(import.meta.env.VITE_BC_SUPPLIER_IMAGE_WIDTH), 10) || 60,
  SUPPLIER_IMAGE_HEIGHT: Number.parseInt(String(import.meta.env.VITE_BC_SUPPLIER_IMAGE_HEIGHT), 10) || 30,
  CAR_IMAGE_WIDTH: Number.parseInt(String(import.meta.env.VITE_BC_CAR_IMAGE_WIDTH), 10) || 300,
  CAR_IMAGE_HEIGHT: Number.parseInt(String(import.meta.env.VITE_BC_CAR_IMAGE_HEIGHT), 10) || 200,
  CAR_OPTION_IMAGE_HEIGHT: 85,
  SELECTED_CAR_OPTION_IMAGE_HEIGHT: 30,
  MINIMUM_AGE: Number.parseInt(String(import.meta.env.VITE_BC_MINIMUM_AGE), 10) || 21,
  // PAGINATION_MODE: CLASSIC or INFINITE_SCROLL
  // If you choose CLASSIC, you will get a classic pagination with next and previous buttons on desktop and infinite scroll on mobile.
  // If you choose INFINITE_SCROLL, you will get infinite scroll on desktop and mobile.
  // Defaults to CLASSIC
  PAGINATION_MODE:
    (import.meta.env.VITE_BC_PAGINATION_MODE && import.meta.env.VITE_BC_PAGINATION_MODE.toUpperCase()) === Const.PAGINATION_MODE.INFINITE_SCROLL
      ? Const.PAGINATION_MODE.INFINITE_SCROLL
      : Const.PAGINATION_MODE.CLASSIC,
  // R35 (gap-hunt #5b/#5c): base currency + agency timezone are
  // build-time values provision writes from the same --currency /
  // --timezone as the backend BC_BASE_CURRENCY / BC_TIMEZONE, so
  // operator money labels and day bounds can never diverge from the
  // API on a non-MAD / non-Casablanca copy. Defaults reproduce the
  // current production build exactly.
  CURRENCY: import.meta.env.VITE_BC_CURRENCY || 'MAD',
  TIMEZONE: setAgencyTimeZone(import.meta.env.VITE_BC_TIMEZONE),
  DEPOSIT_FILTER_VALUE_1: Number.parseInt(String(import.meta.env.VITE_BC_DEPOSIT_FILTER_VALUE_1), 10),
  DEPOSIT_FILTER_VALUE_2: Number.parseInt(String(import.meta.env.VITE_BC_DEPOSIT_FILTER_VALUE_2), 10),
  DEPOSIT_FILTER_VALUE_3: Number.parseInt(String(import.meta.env.VITE_BC_DEPOSIT_FILTER_VALUE_3), 10),
  CONTACT_EMAIL: String(import.meta.env.VITE_BC_CONTACT_EMAIL || ''),
  RECAPTCHA_ENABLED: (import.meta.env.VITE_BC_RECAPTCHA_ENABLED && import.meta.env.VITE_BC_RECAPTCHA_ENABLED.toLowerCase()) === 'true',
  RECAPTCHA_SITE_KEY: String(import.meta.env.VITE_BC_RECAPTCHA_SITE_KEY || ''),
  // R33 (gap-hunt #5): Sentry DSN for browser error reporting.
  // Empty (the provision default) = dark: no handlers, no network.
  SENTRY_DSN: String(import.meta.env.VITE_BC_SENTRY_DSN_ADMIN || ''),
  // R33: privileged set paths (staff/owner/admin) floor; sign-in and
  // current-password fields are not gated on it (existing passwords).
  PASSWORD_MIN_LENGTH: 10,
}

export default env
