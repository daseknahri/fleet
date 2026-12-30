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
