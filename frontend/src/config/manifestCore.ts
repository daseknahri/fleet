/**
 * R35 (gap-hunt #3) - storefront PWA manifest, brand-templated at
 * build time (vite.config.ts emits manifest.json beside the
 * generated robots.txt/sitemap.xml, same plugin shape).
 *
 * Before this the storefront shipped no manifest at all, so
 * "add to home screen" fell back to the page title/favicon and
 * the agency brand never reached the installed-app surface.
 * Identity comes from the same brand env as the shell OG tags
 * (brandCore.ts): name/description are the client's, never a
 * baked platform string. No service worker is registered for
 * the storefront (the admin SW is network-only; offline
 * storefront is a separate, larger feature) - the manifest is
 * installability/identity only, and says so by omission.
 *
 * Icons are the files frontend/public actually ships:
 * apple-touch-icon.png is 180x180 (verified). A local SVG brand
 * logo is added at sizes "any" when the brand env points at one;
 * a gated raster logo (e.g. /zho-logo.png) is NOT listed because
 * its pixel size is not known here and a wrong `sizes` claim is
 * worse than the honest 180px icon.
 */

export interface StorefrontManifestBrand {
  name: string
  descriptionFr?: string
  taglineFr?: string
  logoSrc?: string
}

export interface WebAppManifest {
  name: string
  short_name: string
  description: string
  lang: string
  start_url: string
  scope: string
  display: string
  orientation: string
  background_color: string
  theme_color: string
  icons: Array<{ src: string, sizes: string, type: string, purpose: string }>
}

const clean = (value: string | undefined): string => String(value ?? '').trim()

export const buildStorefrontManifest = (brand: StorefrontManifestBrand): WebAppManifest => {
  const name = clean(brand.name) || 'Gestion Auto'
  const description = clean(brand.descriptionFr) || `${name} — ${clean(brand.taglineFr) || 'Location de voitures au Maroc'}`
  const icons: WebAppManifest['icons'] = [
    { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
  ]
  const logoSrc = clean(brand.logoSrc)
  if (/\.svg($|\?)/i.test(logoSrc) && logoSrc.startsWith('/')) {
    icons.push({ src: logoSrc, sizes: 'any', type: 'image/svg+xml', purpose: 'any' })
  }
  return {
    name,
    short_name: name,
    description,
    lang: 'fr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0A0A0A',
    theme_color: '#0A0A0A',
    icons,
  }
}
