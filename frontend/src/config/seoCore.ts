/**
 * R31 (gap-hunt #7) - storefront robots.txt / sitemap.xml, generated
 * at build time from the brand env (vite.config.ts emits both).
 *
 * Before this, frontend/public/robots.txt was allow-all with no
 * Sitemap line and there was no sitemap at all, while the storefront
 * is the agency's Google-rank surface. The catalogue is
 * client-rendered and there is no per-car route (cars live behind
 * /search), so the sitemap honestly lists only the public static
 * pages - no invented car URLs, no fake lastmod freshness.
 *
 * Indexing is a per-client call: VITE_BC_ROBOTS_INDEXABLE=false
 * (pre-launch copy, hidden agency) emits a disallow-all robots with
 * no Sitemap line. Default is indexable. The toggle deliberately
 * sits outside the VITE_BC_BRAND_* set: it is a deployment choice,
 * not brand identity, and the brand23 parity contract stays exact.
 */

export interface SeoEnv {
  [key: string]: string | undefined
}

/** Public static routes worth ranking (App.tsx children). Auth,
 * checkout, account and token routes are excluded here AND
 * disallowed in robots; /pricing duplicates /for-agencies, and
 * /suppliers only exists when suppliers are not hidden, so neither
 * is advertised. */
export const SITEMAP_PATHS = [
  '/',
  '/search',
  '/locations',
  '/about',
  '/contact',
  '/faq',
  '/for-agencies',
  '/tos',
  '/privacy',
  '/cookie-policy',
] as const

/** Routes crawlers must never index: sign-in/account/checkout/token. */
export const ROBOTS_DISALLOW_PATHS = [
  '/sign-in',
  '/sign-up',
  '/activate',
  '/forgot-password',
  '/reset-password',
  '/checkout',
  '/checkout-session/',
  '/bookings',
  '/booking',
  '/booking-lookup',
  '/settings',
  '/notifications',
  '/change-password',
  '/sign/',
  '/inspect/',
] as const

/** Indexable unless the deployment explicitly opts out. */
export const robotsIndexable = (env: SeoEnv): boolean => (
  String(env.VITE_BC_ROBOTS_INDEXABLE ?? '').trim().toLowerCase() !== 'false'
)

const cleanSiteUrl = (siteUrl: string): string => String(siteUrl || '').trim().replace(/\/+$/, '')

export const buildRobotsTxt = (siteUrl: string, indexable: boolean): string => {
  if (!indexable) {
    return [
      '# Indexing held back for this deployment (VITE_BC_ROBOTS_INDEXABLE=false).',
      'User-agent: *',
      'Disallow: /',
      '',
    ].join('\n')
  }
  const base = cleanSiteUrl(siteUrl)
  return [
    'User-agent: *',
    'Allow: /',
    ...ROBOTS_DISALLOW_PATHS.map((path) => `Disallow: ${path}`),
    ...(base ? ['', `Sitemap: ${base}/sitemap.xml`] : []),
    '',
  ].join('\n')
}

const escapeXml = (text: string): string => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;')

/**
 * Sitemap for the public static pages. loc values must be absolute,
 * so without a brand site URL (dev build) the urlset is honestly
 * empty; production builds require the site URL in brand env.
 * No lastmod: the build cannot prove page freshness, so it does
 * not claim any.
 */
export const buildSitemapXml = (siteUrl: string): string => {
  const base = cleanSiteUrl(siteUrl)
  const urls = base
    ? SITEMAP_PATHS.map((path) => `  <url><loc>${escapeXml(`${base}${path}`)}</loc></url>`)
    : []
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n')
}

/**
 * R32 (gap-hunt #3) - LocalBusiness/AutoRental JSON-LD for the
 * storefront shell, built at build time from the same brand env as
 * the OG tags (vite.config.ts injects it into index.html).
 *
 * Honest-fields rule: only identity the brand env actually supplies
 * is emitted - name, description, url, telephone, email, postal
 * address (street/locality from env; addressCountry MA is the
 * platform fact, every provisioned copy is a Moroccan agency),
 * logo/image, hasMap and sameAs socials. NEVER invented geo
 * coordinates, opening hours, price range or ratings: the agency
 * has declared none of those in env, so structured data must not
 * claim them (deploy-verify frontend.jsonLd asserts their absence).
 *
 * Indexing held back (VITE_BC_ROBOTS_INDEXABLE=false) omits the
 * block entirely, with the disallow-all robots: a pre-launch copy
 * does not advertise a local-business identity to crawlers. No
 * brand name or no site URL (dev placeholder) also emits nothing,
 * like the canonical link.
 *
 * The returned string is safe to inline in a <script> tag: brand
 * strings are operator input, so <, > and & are unicode-escaped
 * after JSON.stringify - a name containing </script> cannot break
 * out of the block.
 */
export interface LocalBusinessBrandInput {
  name: string
  descriptionFr?: string
  address?: string
  city?: string
  phoneDisplay?: string
  phoneHref?: string
  email?: string
  siteUrl?: string
  logoSrc?: string
  ogImageSrc?: string
  mapsHref?: string
  facebookHref?: string
  youtubeHref?: string
}

const httpUrl = (value: string | undefined): string => {
  const text = String(value ?? '').trim()
  return /^https?:\/\//i.test(text) ? text : ''
}

const absoluteBrandUrl = (siteUrl: string, src: string | undefined): string => {
  const direct = httpUrl(src)
  if (direct) {
    return direct
  }
  const path = String(src ?? '').trim()
  return path.startsWith('/') && siteUrl ? `${siteUrl}${path}` : ''
}

export const buildLocalBusinessJsonLd = (
  brand: LocalBusinessBrandInput,
  indexable = true,
): string => {
  if (!indexable) {
    return ''
  }
  const name = String(brand.name ?? '').trim()
  const siteUrl = cleanSiteUrl(brand.siteUrl ?? '')
  if (!name || !siteUrl) {
    return ''
  }
  const telephone = String(brand.phoneHref ?? '').trim().replace(/^tel:/i, '')
    || String(brand.phoneDisplay ?? '').trim()
  const email = String(brand.email ?? '').trim()
  const description = String(brand.descriptionFr ?? '').trim()
  const streetAddress = String(brand.address ?? '').trim()
  const addressLocality = String(brand.city ?? '').trim()
  const logo = absoluteBrandUrl(siteUrl, brand.logoSrc)
  const image = absoluteBrandUrl(siteUrl, brand.ogImageSrc)
  const hasMap = httpUrl(brand.mapsHref)
  const sameAs = [brand.facebookHref, brand.youtubeHref].map(httpUrl).filter(Boolean)
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'AutoRental',
    name,
    url: `${siteUrl}/`,
    ...(description ? { description } : {}),
    ...(telephone ? { telephone } : {}),
    ...(email ? { email } : {}),
    ...(streetAddress || addressLocality
      ? {
        address: {
          '@type': 'PostalAddress',
          ...(streetAddress ? { streetAddress } : {}),
          ...(addressLocality ? { addressLocality } : {}),
          addressCountry: 'MA',
        },
      }
      : {}),
    ...(logo ? { logo } : {}),
    ...(image ? { image } : {}),
    ...(hasMap ? { hasMap } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  }
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}
