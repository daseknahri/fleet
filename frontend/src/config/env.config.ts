import * as bookcarsTypes from ':bookcars-types'
import Const from './const'
import { resolveAnalyticsConfig } from './analytics'
import { setAgencyTimeZone } from '../utils/agencyTimezone'

type Language = { code: string, countryCode: string, label: string }

/**
 * ISO 639-1 language codes and their labels
 * https://en.wikipedia.org/wiki/List_of_ISO_639-1_codes
 *
 * @type {Language[]}
 */
const LANGUAGES: Language[] = [
  {
    code: 'en',
    countryCode: 'us',
    label: 'English',
  },
  {
    code: 'fr',
    countryCode: 'fr',
    label: 'Français',
  },
  {
    code: 'es',
    countryCode: 'es',
    label: 'Español',
  },
  {
    code: 'ar',
    countryCode: 'ma',
    label: 'العربية',
  },
]

type Currency = { code: string, symbol: string }

/**
 * The three-letter ISO 4217 alphabetic currency codes, e.g. "USD" or "EUR" and their symbols.
 * https://docs.stripe.com/currencies
 *
 * @type {Currency[]}
 */
const CURRENCIES: Currency[] = [
  {
    code: 'MAD',
    symbol: 'MAD',
  },
  {
    code: 'USD',
    symbol: '$',
  },
  {
    code: 'EUR',
    symbol: '€',
  },
  {
    code: 'GBP',
    symbol: '£',
  },
  {
    code: 'AUD',
    symbol: '$',
  },
]

const getPaymentGateway = () => {
  const paymentGateway = String(import.meta.env.VITE_BC_PAYMENT_GATEWAY || 'stripe').toUpperCase()

  if (paymentGateway === 'PAYPAL') {
    return bookcarsTypes.PaymentGateway.PayPal
  }

  // Default is Stripe
  return bookcarsTypes.PaymentGateway.Stripe
}

const PAYMENT_GATEWAY = getPaymentGateway()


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
  // ZHO brand front (26 Dec 2026): zholuxurycar.<domain> is a second
  // storefront host for the same GA backend - api.<that host> does not
  // exist. The API stays api.gestionauto.ibnbatoutaweb.com until the
  // integrator moves it; a correctly set VITE_BC_API_HOST still wins.
  if (host.startsWith('zholuxurycar.')) {
    return 'https://api.gestionauto.ibnbatoutaweb.com'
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

// R33 (gap-hunt #3): resolved once; loaders + legal disclosure
// read this same object (see config/analytics.ts).
const ANALYTICS = resolveAnalyticsConfig(import.meta.env)

const env = {
  // B-F-15: live viewport flag — read on every access instead of once at
  // module load, so resize/rotate across the 960px breakpoint is picked
  // up by any component that re-renders. Components that must re-render
  // on the crossing itself (Header) subscribe via matchMedia.
  get isMobile() {
    return window.innerWidth <= 960
  },
  isProduction: import.meta.env.VITE_NODE_ENV === 'production',
  isSafari: /^((?!chrome|android).)*safari/i.test(navigator.userAgent),

  // Storefront identity comes from VITE_BC_BRAND_NAME (brandCore.ts);
  // the platform name is only the neutral dev placeholder. A
  // production build without brand env fails in vite.config.ts.
  WEBSITE_NAME: String(import.meta.env.VITE_BC_BRAND_NAME || '').trim()
    || String(import.meta.env.VITE_BC_WEBSITE_NAME || '').trim()
    || 'Gestion Auto',

  APP_TYPE: bookcarsTypes.AppType.Frontend,
  API_HOST: resolveApiHost(),
  LANGUAGES: LANGUAGES.map((l) => l.code),
  _LANGUAGES: LANGUAGES,
  DEFAULT_LANGUAGE: String(import.meta.env.VITE_BC_DEFAULT_LANGUAGE || 'fr'),
  BASE_CURRENCY: String(import.meta.env.VITE_BC_BASE_CURRENCY || 'MAD'),
  // R35 (gap-hunt #5c): agency timezone, build-time. Provision
  // writes VITE_BC_TIMEZONE from the same value as backend
  // BC_TIMEZONE; deploy-verify asserts the pair match. Default
  // Africa/Casablanca reproduces the current build exactly.
  TIMEZONE: setAgencyTimeZone(import.meta.env.VITE_BC_TIMEZONE),
  CURRENCIES,
  PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_PAGE_SIZE), 10) || 30,
  CARS_PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_CARS_PAGE_SIZE), 10) || 15,
  BOOKINGS_PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_BOOKINGS_PAGE_SIZE), 10) || 20,
  BOOKINGS_MOBILE_PAGE_SIZE: Number.parseInt(String(import.meta.env.VITE_BC_BOOKINGS_MOBILE_PAGE_SIZE), 10) || 10,
  CDN_USERS: resolveCdn(import.meta.env.VITE_BC_CDN_USERS, 'users'),
  CDN_CARS: resolveCdn(import.meta.env.VITE_BC_CDN_CARS, 'cars'),
  CDN_LOCATIONS: resolveCdn(import.meta.env.VITE_BC_CDN_LOCATIONS, 'locations'),
  PAGE_OFFSET: 200,
  INFINITE_SCROLL_OFFSET: 40,
  SUPPLIER_IMAGE_WIDTH: Number.parseInt(String(import.meta.env.VITE_BC_SUPPLIER_IMAGE_WIDTH), 10) || 60,
  SUPPLIER_IMAGE_HEIGHT: Number.parseInt(String(import.meta.env.VITE_BC_SUPPLIER_IMAGE_HEIGHT), 10) || 30,
  CAR_IMAGE_WIDTH: Number.parseInt(String(import.meta.env.VITE_BC_CAR_IMAGE_WIDTH), 10) || 300,
  CAR_IMAGE_HEIGHT: Number.parseInt(String(import.meta.env.VITE_BC_CAR_IMAGE_HEIGHT), 10) || 200,
  CAR_OPTION_IMAGE_HEIGHT: 85,
  SELECTED_CAR_OPTION_IMAGE_HEIGHT: 30,
  RECAPTCHA_ENABLED: (import.meta.env.VITE_BC_RECAPTCHA_ENABLED && import.meta.env.VITE_BC_RECAPTCHA_ENABLED.toLowerCase()) === 'true',
  RECAPTCHA_SITE_KEY: String(import.meta.env.VITE_BC_RECAPTCHA_SITE_KEY || ''),
  MINIMUM_AGE: Number.parseInt(String(import.meta.env.VITE_BC_MINIMUM_AGE), 10) || 21,
  /**
   * PAGINATION_MODE: CLASSIC or INFINITE_SCROLL
   * If you choose CLASSIC, you will get a classic pagination with next and previous buttons on desktop and infinite scroll on mobile.
   * If you choose INFINITE_SCROLL, you will get infinite scroll on desktop and mobile.
   * Default is CLASSIC
   */
  PAGINATION_MODE:
    (import.meta.env.VITE_BC_PAGINATION_MODE && import.meta.env.VITE_BC_PAGINATION_MODE.toUpperCase()) === Const.PAGINATION_MODE.INFINITE_SCROLL
      ? Const.PAGINATION_MODE.INFINITE_SCROLL
      : Const.PAGINATION_MODE.CLASSIC,
  PAYMENT_GATEWAY,
  STRIPE_PUBLISHABLE_KEY: String(import.meta.env.VITE_BC_STRIPE_PUBLISHABLE_KEY),
  PAYPAL_CLIENT_ID: String(import.meta.env.VITE_BC_PAYPAL_CLIENT_ID),
  PAYPAL_DEBUG: (import.meta.env.VITE_BC_PAYPAL_DEBUG && import.meta.env.VITE_BC_PAYPAL_DEBUG.toLowerCase()) === 'true',
  SET_LANGUAGE_FROM_IP: (import.meta.env.VITE_BC_SET_LANGUAGE_FROM_IP && import.meta.env.VITE_BC_SET_LANGUAGE_FROM_IP.toLowerCase()) === 'true',
  // R33 (gap-hunt #5): Sentry DSN for browser error reporting.
  // Empty (the provision default) = dark: no handlers, no network.
  SENTRY_DSN: String(import.meta.env.VITE_BC_SENTRY_DSN_FRONTEND || ''),
  // R33 (gap-hunt #3): analytics is resolved once from build env
  // (config/analytics.ts) and the SAME config drives the loaders
  // and the privacy/cookie disclosure, so what loads is what is
  // disclosed. GA only counts as enabled with a real measurement
  // id; Histats defaults reproduce current prod, a client copy
  // disables/replaces it via the provision pack.
  ANALYTICS,
  GOOGLE_ANALYTICS_ENABLED: ANALYTICS.googleAnalyticsEnabled,
  GOOGLE_ANALYTICS_ID: ANALYTICS.googleAnalyticsId,
  CONTACT_EMAIL: import.meta.env.VITE_BC_CONTACT_EMAIL || import.meta.env.VITE_BC_BRAND_EMAIL || '',
  DEPOSIT_FILTER_VALUE_1: Number.parseInt(String(import.meta.env.VITE_BC_DEPOSIT_FILTER_VALUE_1), 10),
  DEPOSIT_FILTER_VALUE_2: Number.parseInt(String(import.meta.env.VITE_BC_DEPOSIT_FILTER_VALUE_2), 10),
  DEPOSIT_FILTER_VALUE_3: Number.parseInt(String(import.meta.env.VITE_BC_DEPOSIT_FILTER_VALUE_3), 10),
  FB_APP_ID: String(import.meta.env.VITE_BC_FB_APP_ID),
  APPLE_ID: String(import.meta.env.VITE_BC_APPLE_ID),
  GG_APP_ID: String(import.meta.env.VITE_BC_GG_APP_ID),
  /**
   * Minimum number of locations required for country tabs in homepage.
   */
  MIN_LOCATIONS: Number.parseInt(String(import.meta.env.VITE_BC_MIN_LOCATIONS), 10) || 4,
  HIDE_SUPPLIERS: (import.meta.env.VITE_BC_HIDE_SUPPLIERS && import.meta.env.VITE_BC_HIDE_SUPPLIERS.toLowerCase()) === 'true',
  // R9-17 — the fallback centre is Casablanca (the fleet is
  // Moroccan): the old default was Algeria (34.0268755, 1.65284),
  // and the deployed env still points at New York — neither is a
  // useful fallback for this site.
  MAP_LATITUDE: Number(String(import.meta.env.VITE_BC_MAP_LATITUDE || '35.7595')), // default map centre; per-client env overrides
  MAP_LONGITUDE: Number(String(import.meta.env.VITE_BC_MAP_LONGITUDE || '-5.8340')),
  MAP_ZOOM: Number(String(import.meta.env.VITE_BC_MAP_ZOOM || '12')),
  // R33: client set paths floor; sign-in and current-password fields
  // are not gated on it (existing passwords keep working).
  PASSWORD_MIN_LENGTH: 8,
}

export default env

