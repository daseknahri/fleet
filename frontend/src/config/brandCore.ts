/**
 * Storefront brand identity, env-driven (autopilot R2, 28 Dec 2026).
 *
 * One codebase serves every agency copy, so NO client identity may be
 * baked into source: name, taglines, address, phone/WhatsApp, email,
 * socials, logo and banner all come from VITE_BC_BRAND_* build-time
 * env. The current client (ZHO Luxury Car) values live only as the
 * explicit example in frontend/.env.example and
 * frontend/.env.docker.example; a new agency gets its own values from
 * scripts/provision-client.mjs.
 *
 * Production builds fail loud (vite.config.ts) when a required brand
 * var is missing or still a TODO placeholder, so a copy for agency #2
 * can never silently publish the previous client's identity. In dev,
 * absent vars resolve to the neutral platform placeholder below and
 * empty contact fields are hidden by the components.
 */
export interface BrandEnv {
  [key: string]: string | undefined
}

/** Identity vars a production storefront build must carry. */
export const REQUIRED_BRAND_ENV = [
  'VITE_BC_BRAND_NAME',
  'VITE_BC_BRAND_TAGLINE_FR',
  'VITE_BC_BRAND_TAGLINE_EN',
  'VITE_BC_BRAND_DESCRIPTION_FR',
  'VITE_BC_BRAND_ADDRESS',
  'VITE_BC_BRAND_CITY',
  'VITE_BC_BRAND_PHONE_DISPLAY',
  'VITE_BC_BRAND_EMAIL',
  'VITE_BC_BRAND_SITE_URL',
  'VITE_BC_BRAND_LOGO_SRC',
  'VITE_BC_BRAND_BANNER_SRC',
] as const

const clean = (value: string | undefined): string => {
  const text = String(value ?? '').trim()
  if (!text || text === 'undefined' || text === 'null' || /^TODO[-_ ]/i.test(text)) {
    return ''
  }
  return text
}

/** Required brand vars that are absent, empty or still TODO. */
export const missingBrandEnv = (env: BrandEnv): string[] =>
  REQUIRED_BRAND_ENV.filter((key) => !clean(env[key]))

export interface Brand {
  name: string
  taglineFr: string
  taglineEn: string
  descriptionFr: string
  twitterDescriptionFr: string
  address: string
  city: string
  phoneDisplay: string
  phoneHref: string
  whatsappHref: string
  email: string
  mapsHref: string
  youtubeHref: string
  youtubeLabel: string
  facebookHref: string
  siteUrl: string
  logoSrc: string
  bannerSrc: string
  ogImageSrc: string
  colors: { black: string, gold: string, lightGold: string, card: string, white: string }
  emptyFleetFr: string
  emptyFleetEn: string
  emptyFleetAr: string
  emptyFleetEs: string
}

export const resolveBrand = (env: BrandEnv): Brand => {
  const name = clean(env.VITE_BC_BRAND_NAME) || clean(env.VITE_BC_WEBSITE_NAME) || 'Gestion Auto'
  const taglineFr = clean(env.VITE_BC_BRAND_TAGLINE_FR) || 'Location de voitures au Maroc'
  const taglineEn = clean(env.VITE_BC_BRAND_TAGLINE_EN) || 'Car rental in Morocco'
  const city = clean(env.VITE_BC_BRAND_CITY)
  const phoneDisplay = clean(env.VITE_BC_BRAND_PHONE_DISPLAY)
  const digits = phoneDisplay.replace(/\D/g, '')
  const descriptionFr = clean(env.VITE_BC_BRAND_DESCRIPTION_FR) || `${name} \u2014 ${taglineFr}`
  return {
    name,
    taglineFr,
    taglineEn,
    descriptionFr,
    twitterDescriptionFr: clean(env.VITE_BC_BRAND_TWITTER_DESCRIPTION_FR) || descriptionFr,
    address: clean(env.VITE_BC_BRAND_ADDRESS),
    city,
    phoneDisplay,
    phoneHref: clean(env.VITE_BC_BRAND_PHONE_HREF) || (digits ? `tel:+${digits}` : ''),
    whatsappHref: clean(env.VITE_BC_BRAND_WHATSAPP_HREF)
      || (digits
        ? `https://wa.me/${digits}?text=${encodeURIComponent(`Bonjour ${name}, je veux louer une voiture. Dates: \u2026 / Ville: \u2026`)}`
        : ''),
    email: clean(env.VITE_BC_BRAND_EMAIL) || clean(env.VITE_BC_CONTACT_EMAIL),
    mapsHref: clean(env.VITE_BC_BRAND_MAPS_HREF),
    youtubeHref: clean(env.VITE_BC_BRAND_YOUTUBE_HREF),
    youtubeLabel: clean(env.VITE_BC_BRAND_YOUTUBE_LABEL) || 'YouTube',
    facebookHref: clean(env.VITE_BC_BRAND_FACEBOOK_HREF),
    siteUrl: clean(env.VITE_BC_BRAND_SITE_URL).replace(/\/$/, ''),
    logoSrc: clean(env.VITE_BC_BRAND_LOGO_SRC),
    bannerSrc: clean(env.VITE_BC_BRAND_BANNER_SRC),
    ogImageSrc: clean(env.VITE_BC_BRAND_OG_IMAGE_SRC),
    // Theme tokens (black/gold), not client identity text.
    colors: { black: '#0A0A0A', gold: '#C9A227', lightGold: '#E8C766', card: '#1A1A1A', white: '#FFFFFF' },
    emptyFleetFr: clean(env.VITE_BC_BRAND_EMPTY_FLEET_FR)
      || `Nos v\u00e9hicules arrivent bient\u00f4t${city ? ` \u00e0 ${city}` : ''}. Contactez-nous sur WhatsApp pour conna\u00eetre les disponibilit\u00e9s et les tarifs.`,
    emptyFleetEn: clean(env.VITE_BC_BRAND_EMPTY_FLEET_EN)
      || `Our vehicles are coming soon${city ? ` to ${city}` : ''}. Message us on WhatsApp for availability and rates.`,
    // R5 (gap-hunt #10) - Arabic/Spanish visitors must not get the
    // French empty-fleet copy. Arabic wording needs a native check
    // before it is treated as final (flagged in the round record).
    emptyFleetAr: clean(env.VITE_BC_BRAND_EMPTY_FLEET_AR)
      || `سياراتنا قادمة قريبًا${city ? ` إلى ${city}` : ''}. تواصل معنا عبر WhatsApp لمعرفة التوفر والأسعار.`,
    emptyFleetEs: clean(env.VITE_BC_BRAND_EMPTY_FLEET_ES)
      || `Nuestros vehículos llegan pronto${city ? ` a ${city}` : ''}. Escríbanos por WhatsApp para disponibilidad y tarifas.`,
  }
}

/**
 * R31 (gap-hunt #7) - brand asset files are build-time gated.
 *
 * The first client's logo/banner/OG files used to sit in
 * frontend/public/, so EVERY provisioned copy shipped them and
 * served the previous client's identity at /zho-logo.png etc. on
 * the new client's domain. They now live in
 * frontend/brand-assets/zho/ (outside public/) and vite.config.ts
 * emits a file into the build output ONLY when this build's brand
 * is that client and the matching env src points at it. A non-ZHO
 * build referencing a /zho-* asset fails loud (the provision pack
 * already rejects it; this closes a hand-pasted Coolify env).
 *
 * A new agency without artwork yet gets the neutral placeholders
 * below (provision defaults), never another client's files; the
 * provision checklist says to replace them before go-live.
 */
export const GENERIC_BRAND_LOGO_SRC = '/brand-logo.svg'
export const GENERIC_BRAND_BANNER_SRC = '/brand-banner.svg'
export const GENERIC_BRAND_OG_IMAGE_SRC = '/cover.png'

/** Gated asset: public URL path -> source file under frontend/. */
export const ZHO_BRAND_ASSETS: Record<string, string> = {
  '/zho-logo.png': 'brand-assets/zho/zho-logo.png',
  '/zho-banner.jpg': 'brand-assets/zho/zho-banner.jpg',
  '/zho-og.jpg': 'brand-assets/zho/zho-og.jpg',
}

export const isZhoBrand = (brand: Pick<Brand, 'name'>): boolean => /zho/i.test(brand.name)

/**
 * Which gated files this build emits, and what is wrong with the
 * asset env. `publicFileExists` is injected by vite.config.ts (fs)
 * so this stays pure and Jest-testable: a local /path logo/banner/
 * OG that ships in neither public/ nor the gated set would 404 on
 * the storefront, so production builds refuse it instead of
 * publishing a broken identity image.
 */
export const brandAssetPlan = (
  brand: Pick<Brand, 'name' | 'logoSrc' | 'bannerSrc' | 'ogImageSrc'>,
  publicFileExists: (publicPath: string) => boolean,
): { emit: string[], errors: string[] } => {
  const emit: string[] = []
  const errors: string[] = []
  const fields: Array<[string, string]> = [
    ['VITE_BC_BRAND_LOGO_SRC', brand.logoSrc],
    ['VITE_BC_BRAND_BANNER_SRC', brand.bannerSrc],
    ['VITE_BC_BRAND_OG_IMAGE_SRC', brand.ogImageSrc],
  ]
  for (const [key, src] of fields) {
    if (!src || /^https?:\/\//i.test(src)) {
      continue
    }
    if (Object.prototype.hasOwnProperty.call(ZHO_BRAND_ASSETS, src)) {
      if (isZhoBrand(brand)) {
        if (!emit.includes(src)) {
          emit.push(src)
        }
      } else {
        errors.push(`${key}=${src} is the previous client's asset file; a non-ZHO storefront must ship its own (or the generic placeholder)`)
      }
    } else if (src.startsWith('/') && !publicFileExists(src)) {
      errors.push(`${key}=${src} does not exist in frontend/public/; ship the file with the frontend or use an https:// URL`)
    }
  }
  return { emit, errors }
}
