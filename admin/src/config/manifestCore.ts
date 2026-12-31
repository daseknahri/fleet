/**
 * R35 (gap-hunt #3) - admin PWA manifest, brand-templated at
 * build time (vite.config.ts emits manifest.json; dev serves it
 * from middleware, same shape as the storefront robots/sitemap
 * generation).
 *
 * Before this, admin/public/manifest.json was a static file
 * naming "Gestion Auto — Admin" in EVERY provisioned copy, so a
 * client agency installing its own admin got the platform name
 * on the home screen. The name now comes from the same build
 * env as the shell title (VITE_BC_WEBSITE_NAME, written by
 * scripts/provision-client.mjs from the agency brand; the
 * platform name remains only the no-env dev fallback, exactly
 * like admin/index.html's title). deploy-verify asserts the
 * served manifest name carries the env brand.
 *
 * Icons/background/theme are unchanged from the static file
 * this replaces (icon-192/512/maskable ship in admin/public).
 */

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

export const resolveAdminBrandName = (env: Record<string, string | undefined>): string => {
  const clean = (value: string | undefined): string => {
    const text = String(value ?? '').trim()
    return !text || text === 'undefined' || text === 'null' || /^TODO[-_ ]/i.test(text) ? '' : text
  }
  return clean(env.VITE_BC_WEBSITE_NAME) || clean(env.VITE_BC_BRAND_NAME) || 'Gestion Auto'
}

export const buildAdminManifest = (brandName: string): WebAppManifest => {
  const name = String(brandName ?? '').trim() || 'Gestion Auto'
  return {
    name: `${name} — Admin`,
    short_name: name,
    description: `${name} admin panel — fleet, bookings, clients and treasury for Moroccan rental agencies.`,
    lang: 'fr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#fafafa',
    theme_color: '#1a1a1a',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
