/**
 * R35 (gap-hunt #4) - per-route document title + meta/OG, and
 * the per-car share preview. Pure core; App.tsx / CarPage.tsx
 * apply the plan to the live document.
 *
 * Honest scope: this is CLIENT-SIDE meta only. There is no SSR
 * and no crawler-UA shim in this lane, so a WhatsApp/Facebook
 * crawler that does not run JS still sees the static brand
 * shell tags from index.html. What this does fix: the browser
 * tab/history/bookmark title per route and language, the meta
 * a JS-running previewer or an in-app webview reads after load,
 * and - with the share buttons on the car page - the exact
 * car link + text a customer forwards on WhatsApp (the link
 * lands on /<lang>/car/<id>, which sets car name/price/photo
 * derivative as title/description/OG once loaded).
 *
 * Brand identity comes from brandCore env, never baked copy.
 * Route labels are the four storefront languages; Arabic labels
 * need the same native check as other Arabic copy (flagged in
 * the round record, not treated as final).
 */

export type MetaLanguage = 'fr' | 'en' | 'ar' | 'es'

export interface RouteMetaBrand {
  name: string
  taglineFr?: string
  taglineEn?: string
  descriptionFr?: string
  city?: string
  siteUrl?: string
  ogImageSrc?: string
}

export interface RouteMeta {
  title: string
  description: string
  ogTitle: string
  ogDescription: string
  ogType: string
  ogImage: string
  ogUrl: string
  twitterTitle: string
  twitterDescription: string
  twitterImage: string
}

const LANGUAGES: MetaLanguage[] = ['fr', 'en', 'ar', 'es']

export const metaLanguage = (value: string | undefined | null): MetaLanguage => (
  (LANGUAGES as string[]).includes(String(value || '')) ? value as MetaLanguage : 'fr'
)

/** '/ar/search' -> { language: 'ar', path: '/search' } (seoCore twin, kept local so this core stays dependency-free for Jest). */
export const stripMetaLanguagePrefix = (
  pathname: string,
): { language: MetaLanguage | null, path: string } => {
  const clean = `/${String(pathname || '').split(/[?#]/)[0].replace(/^\/+/, '')}`
  const first = clean.split('/').filter(Boolean)[0]
  if (!first || !(LANGUAGES as string[]).includes(first)) {
    return { language: null, path: clean }
  }
  const rest = clean.slice(first.length + 1)
  return { language: first as MetaLanguage, path: rest === '' ? '/' : rest }
}

const ROUTE_LABELS: Record<string, Record<MetaLanguage, string>> = {
  '/search': { fr: 'Nos voitures', en: 'Our cars', ar: 'سياراتنا', es: 'Nuestros coches' },
  '/locations': { fr: 'Nos agences', en: 'Our locations', ar: 'وكالاتنا', es: 'Nuestras agencias' },
  '/about': { fr: 'À propos', en: 'About us', ar: 'من نحن', es: 'Quiénes somos' },
  '/contact': { fr: 'Contact', en: 'Contact', ar: 'اتصل بنا', es: 'Contacto' },
  '/faq': { fr: 'Questions fréquentes', en: 'FAQ', ar: 'الأسئلة الشائعة', es: 'Preguntas frecuentes' },
  '/for-agencies': { fr: 'Pour les agences', en: 'For agencies', ar: 'للوكالات', es: 'Para agencias' },
  '/pricing': { fr: 'Pour les agences', en: 'For agencies', ar: 'للوكالات', es: 'Para agencias' },
  '/tos': { fr: 'Conditions générales', en: 'Terms of service', ar: 'الشروط العامة', es: 'Condiciones generales' },
  '/privacy': { fr: 'Confidentialité', en: 'Privacy', ar: 'الخصوصية', es: 'Privacidad' },
  '/cookie-policy': { fr: 'Cookies', en: 'Cookie policy', ar: 'ملفات تعريف الارتباط', es: 'Cookies' },
  '/suppliers': { fr: 'Nos partenaires', en: 'Our partners', ar: 'شركاؤنا', es: 'Nuestros socios' },
  '/sign-in': { fr: 'Connexion', en: 'Sign in', ar: 'تسجيل الدخول', es: 'Iniciar sesión' },
  '/sign-up': { fr: 'Créer un compte', en: 'Create account', ar: 'إنشاء حساب', es: 'Crear cuenta' },
  '/checkout': { fr: 'Réservation', en: 'Booking', ar: 'الحجز', es: 'Reserva' },
  '/bookings': { fr: 'Mes réservations', en: 'My bookings', ar: 'حجوزاتي', es: 'Mis reservas' },
  '/settings': { fr: 'Mon compte', en: 'My account', ar: 'حسابي', es: 'Mi cuenta' },
}

const brandDescription = (brand: RouteMetaBrand, language: MetaLanguage): string => {
  const name = String(brand.name || '').trim() || 'Gestion Auto'
  const city = String(brand.city || '').trim()
  if (language === 'fr') {
    return String(brand.descriptionFr || '').trim()
      || `${name} — ${String(brand.taglineFr || '').trim() || 'Location de voitures au Maroc'}`
  }
  if (language === 'en') {
    return `${name} — ${String(brand.taglineEn || '').trim() || 'Car rental in Morocco'}${city ? ` (${city})` : ''}`
  }
  if (language === 'ar') {
    return `${name} — تأجير السيارات في المغرب${city ? ` (${city})` : ''}`
  }
  return `${name} — Alquiler de coches en Marruecos${city ? ` (${city})` : ''}`
}

const absoluteUrl = (siteUrl: string | undefined, src: string | undefined): string => {
  const value = String(src || '').trim()
  if (!value) {
    return ''
  }
  if (/^https?:\/\//i.test(value)) {
    return value
  }
  const base = String(siteUrl || '').trim().replace(/\/+$/, '')
  return value.startsWith('/') && base ? `${base}${value}` : value
}

const toRouteMeta = (
  title: string,
  description: string,
  ogType: string,
  ogImage: string,
  ogUrl: string,
): RouteMeta => ({
  title,
  description,
  ogTitle: title,
  ogDescription: description,
  ogType,
  ogImage,
  ogUrl,
  twitterTitle: title,
  twitterDescription: description,
  twitterImage: ogImage,
})

/** Title/meta for a storefront route (any language prefix). */
export const buildRouteMeta = (
  pathname: string,
  brand: RouteMetaBrand,
  fallbackLanguage?: string | null,
): RouteMeta => {
  const { language: prefixed, path } = stripMetaLanguagePrefix(pathname)
  const language = prefixed || metaLanguage(fallbackLanguage)
  const name = String(brand.name || '').trim() || 'Gestion Auto'
  const normalized = path.length > 1 ? path.replace(/\/+$/, '') : path
  const description = brandDescription(brand, language)
  const ogImage = absoluteUrl(brand.siteUrl, brand.ogImageSrc)
  const origin = String(brand.siteUrl || '').trim().replace(/\/+$/, '')
  const ogUrl = origin ? `${origin}/${language}${normalized === '/' ? '/' : normalized}` : ''
  if (normalized === '/') {
    const tagline = language === 'en'
      ? (String(brand.taglineEn || '').trim() || 'Car rental in Morocco')
      : language === 'fr'
        ? (String(brand.taglineFr || '').trim() || 'Location de voitures au Maroc')
        : language === 'ar' ? 'تأجير السيارات في المغرب' : 'Alquiler de coches en Marruecos'
    return toRouteMeta(`${name} — ${tagline}`, description, 'website', ogImage, ogUrl)
  }
  const carMatch = normalized.match(/^\/car\/[^/]+$/)
  const label = carMatch
    ? { fr: 'Voiture', en: 'Car', ar: 'سيارة', es: 'Coche' }[language]
    : ROUTE_LABELS[normalized]?.[language]
  return toRouteMeta(label ? `${label} — ${name}` : name, description, 'website', ogImage, ogUrl)
}

export interface CarMetaInput {
  name: string
  /** Daily price in the base currency, already formatted for display (e.g. "300 MAD"). Empty = price unknown, omitted. */
  pricePerDayLabel?: string
  /** Absolute derivative photo URL (never the private original). */
  imageUrl?: string
  /** Canonical car-page URL. */
  url?: string
}

const CAR_META_TEXT: Record<MetaLanguage, { perDay: string, rent: string }> = {
  fr: { perDay: 'par jour', rent: 'Location' },
  en: { perDay: 'per day', rent: 'Rent' },
  ar: { perDay: 'في اليوم', rent: 'تأجير' },
  es: { perDay: 'por día', rent: 'Alquiler' },
}

/** Title/meta for one car: name + price/day + photo derivative. */
export const buildCarMeta = (
  car: CarMetaInput,
  brand: RouteMetaBrand,
  languageValue?: string | null,
): RouteMeta => {
  const language = metaLanguage(languageValue)
  const brandName = String(brand.name || '').trim() || 'Gestion Auto'
  const carName = String(car.name || '').trim()
  const price = String(car.pricePerDayLabel || '').trim()
  const text = CAR_META_TEXT[language]
  const title = carName ? `${carName} — ${brandName}` : brandName
  const description = [
    carName ? `${text.rent} ${carName}` : text.rent,
    price ? `${price} ${text.perDay}` : '',
    brandName,
    String(brand.city || '').trim(),
  ].filter(Boolean).join(' · ')
  return toRouteMeta(
    title,
    description,
    'website',
    String(car.imageUrl || '').trim() || absoluteUrl(brand.siteUrl, brand.ogImageSrc),
    String(car.url || '').trim(),
  )
}

/** Shareable car-page path for one language ('/fr/car/<id>'). */
export const carPagePath = (carId: string, languageValue?: string | null): string => (
  `/${metaLanguage(languageValue)}/car/${encodeURIComponent(String(carId || '').trim())}`
)

/** WhatsApp forward link carrying the car text + URL (wa.me share shape, no recipient). */
export const whatsappShareUrl = (text: string, url: string): string => (
  `https://wa.me/?text=${encodeURIComponent([text, url].filter(Boolean).join(' '))}`
)

/**
 * The <head> mutations for a RouteMeta, as data: App/CarPage
 * walk this plan against the live document (create the tag when
 * the shell lacks it, update content when present, never touch
 * canonical/hreflang - syncSeoLinks owns those). An empty value
 * removes nothing: the shell brand tag stays as the fallback.
 */
export interface MetaTagPlanEntry {
  selector: string
  attribute: 'name' | 'property'
  key: string
  content: string
}

export const metaTagPlan = (meta: RouteMeta): MetaTagPlanEntry[] => {
  const entries: Array<[MetaTagPlanEntry['attribute'], string, string]> = [
    ['name', 'description', meta.description],
    ['property', 'og:title', meta.ogTitle],
    ['property', 'og:description', meta.ogDescription],
    ['property', 'og:type', meta.ogType],
    ['property', 'og:image', meta.ogImage],
    ['property', 'og:url', meta.ogUrl],
    ['name', 'twitter:title', meta.twitterTitle],
    ['name', 'twitter:description', meta.twitterDescription],
    ['name', 'twitter:image', meta.twitterImage],
  ]
  return entries
    .filter(([, , content]) => String(content || '').trim() !== '')
    .map(([attribute, key, content]) => ({
      selector: `meta[${attribute}="${key}"]`,
      attribute,
      key,
      content,
    }))
}
