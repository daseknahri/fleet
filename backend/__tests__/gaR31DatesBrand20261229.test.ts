import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AGENCY_TIME_ZONE,
  agencyLocaleForLanguage,
  formatAgencyDateTimeValue,
  formatAgencyDateValue,
  formatCalendarDateValue,
  isolateBidiForLanguage,
} from '../../admin/src/utils/agencyDateCore'
import {
  brandAssetPlan,
  GENERIC_BRAND_BANNER_SRC,
  GENERIC_BRAND_LOGO_SRC,
  GENERIC_BRAND_OG_IMAGE_SRC,
  resolveBrand,
  ZHO_BRAND_ASSETS,
} from '../../frontend/src/config/brandCore'
import {
  buildRobotsTxt,
  buildSitemapXml,
  ROBOTS_DISALLOW_PATHS,
  robotsIndexable,
  SITEMAP_PATHS,
} from '../../frontend/src/config/seoCore'

/**
 * R31 (gap-hunt #6 + #7) - Casablanca admin dates + brand
 * assets/robots/sitemap. Pure suite: the date core and the
 * brand/seo cores are imported directly; the surfaces and build
 * wiring are pinned by source reads. The real vite build emitting
 * the gated assets + robots/sitemap is exercised by the round's
 * targeted build, not Jest.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const exists = (rel: string) => fs.existsSync(path.join(root, rel))

describe('agency date core (gap-hunt #6)', () => {
  test('timezone is Africa/Casablanca and Arabic resolves ar-MA', () => {
    expect(AGENCY_TIME_ZONE).toBe('Africa/Casablanca')
    expect(agencyLocaleForLanguage('ar')).toBe('ar-MA')
    expect(agencyLocaleForLanguage('fr')).toBe('fr-MA')
    expect(agencyLocaleForLanguage('es')).toBe('es-ES')
    expect(agencyLocaleForLanguage('en')).toBe('en-GB')
    expect(agencyLocaleForLanguage(undefined)).toBe('en-GB')
  })

  test('midnight boundary: the agency day wins over any browser day', () => {
    // Summer (UTC+1): 23:30Z is 00:30 next day in Casablanca, but
    // still the previous evening in New York and already morning
    // in Tokyo. The rendered day must be the Casablanca day.
    expect(formatAgencyDateValue('2026-07-05T23:30:00.000Z', 'fr-MA')).toContain('6')
    expect(formatAgencyDateValue('2026-07-05T23:30:00.000Z', 'fr-MA')).not.toMatch(/^5\b/)
    // 22:30Z is 23:30 the same Casablanca day (already next day in Tokyo).
    expect(formatAgencyDateValue('2026-07-05T22:30:00.000Z', 'fr-MA')).toMatch(/^5\b/)
    // January is also UTC+1 (outside Ramadan).
    expect(formatAgencyDateValue('2026-01-14T23:30:00.000Z', 'fr-MA')).toContain('15')
    expect(formatAgencyDateValue('2026-01-14T22:30:00.000Z', 'fr-MA')).toMatch(/^14\b/)
  })

  test('Ramadan clock (UTC+0) is honoured, not a hardcoded +1', () => {
    // Early March 2026 is Ramadan: Casablanca midnight = UTC
    // midnight, so 23:30Z is still that Casablanca day. A fixed
    // UTC+1 formatter would wrongly roll to the next day.
    expect(formatAgencyDateValue('2026-03-05T23:30:00.000Z', 'fr-MA')).toMatch(/^5\b/)
    expect(formatAgencyDateValue('2026-03-06T00:30:00.000Z', 'fr-MA')).toMatch(/^6\b/)
  })

  test('Arabic rendering: ar-MA month, correct day, bidi isolate', () => {
    const rendered = formatAgencyDateValue('2026-07-05T23:30:00.000Z', agencyLocaleForLanguage('ar'))
    // Arabic month text present, day is the Casablanca 6th.
    expect(rendered).toMatch(/[\u0600-\u06FF]/)
    expect(rendered).toContain('6')
    expect(rendered).not.toContain('5')
    const isolated = isolateBidiForLanguage(rendered, 'ar')
    expect(isolated.startsWith('\u2068')).toBe(true)
    expect(isolated.endsWith('\u2069')).toBe(true)
    // Non-Arabic stays byte-identical.
    expect(isolateBidiForLanguage('6 juil. 2026', 'fr')).toBe('6 juil. 2026')
  })

  test('calendar dates (document expiries) never shift a day', () => {
    // Bare date = literal printed day in every timezone.
    expect(formatCalendarDateValue('2027-01-15', 'fr-MA')).toContain('15')
    expect(formatCalendarDateValue('2027-01-15', 'fr-MA')).toContain('2027')
    // Date-picker shape: 10:00 Casablanca = 09:00Z.
    expect(formatCalendarDateValue('2027-01-15T09:00:00.000Z', 'fr-MA')).toContain('15')
    // Paper-scan shape: UTC midnight is 01:00 Casablanca, same day.
    expect(formatCalendarDateValue('2027-01-15T00:00:00.000Z', 'fr-MA')).toContain('15')
    // A timestamp just after Casablanca midnight is that day.
    expect(formatCalendarDateValue('2026-07-05T23:30:00.000Z', 'fr-MA')).toContain('6')
    expect(formatCalendarDateValue(undefined, 'fr-MA')).toBe('—')
    expect(formatCalendarDateValue('not-a-date', 'fr-MA')).toBe('—')
  })

  test('date-time renders agency wall time', () => {
    const rendered = formatAgencyDateTimeValue('2026-07-05T23:30:00.000Z', 'fr-MA')
    expect(rendered).toContain('6')
    expect(rendered).toContain('00:30')
    expect(formatAgencyDateTimeValue(null, 'fr-MA')).toBe('—')
    expect(formatAgencyDateValue(undefined, 'fr-MA')).toBe('—')
  })

  test('the 11 gap surfaces (and bare-Intl siblings) use the helper', () => {
    const surfaces: Record<string, string[]> = {
      'admin/src/components/QuickCreate.tsx': ['formatAgencyDate(period.from)', 'formatAgencyDate(period.to)'],
      'admin/src/pages/CreateBooking.tsx': ['formatAgencyDate(period.from)', 'formatAgencyDate(period.to)'],
      'admin/src/pages/AmendRequests.tsx': ['formatAgencyDate(row.booking.from)', 'formatAgencyDate(row.requestedFrom)', 'formatDateTime(row.requestedAt)'],
      'admin/src/pages/CancelRequests.tsx': ['formatAgencyDate(row.booking.from)', 'formatDateTime(row.requestedAt)'],
      'admin/src/pages/User.tsx': ['formatCalendarDate(user.cinExpiry)', 'formatCalendarDate(user.passportExpiry)', 'formatCalendarDate(user.licenseExpiry)', 'formatAgencyDate(oldestDue)'],
      'admin/src/pages/Billing.tsx': ['formatAgencyDate(value)'],
      'admin/src/pages/AdminAccessLog.tsx': ['formatDateTime(value)'],
      'admin/src/pages/Reminders.tsx': ['formatDateTime(value)'],
      'admin/src/pages/Trash.tsx': ['formatDateTime(value)'],
    }
    for (const [rel, needles] of Object.entries(surfaces)) {
      const source = read(rel)
      for (const needle of needles) {
        expect(source).toContain(needle)
      }
      // No bare browser-timezone date rendering left on the surface.
      expect(source).not.toMatch(/\.toLocaleDateString\(/)
      expect(source).not.toMatch(/\.toLocaleString\(language\)/)
    }
    // The shared wrapper binds the core to the user language.
    const format = read('admin/src/utils/format.ts')
    expect(format).toContain('formatAgencyDateValue')
    expect(format).toContain('formatCalendarDateValue')
    expect(format).toContain('export const formatAgencyDate = formatDate')
  })
})

describe('brand assets build gate (gap-hunt #7)', () => {
  const zho = resolveBrand({
    VITE_BC_BRAND_NAME: 'ZHO Luxury Car',
    VITE_BC_BRAND_LOGO_SRC: '/zho-logo.png',
    VITE_BC_BRAND_BANNER_SRC: '/zho-banner.jpg',
    VITE_BC_BRAND_OG_IMAGE_SRC: '/zho-og.jpg',
  })
  const agency2 = resolveBrand({
    VITE_BC_BRAND_NAME: 'Agency Two',
    VITE_BC_BRAND_LOGO_SRC: GENERIC_BRAND_LOGO_SRC,
    VITE_BC_BRAND_BANNER_SRC: GENERIC_BRAND_BANNER_SRC,
    VITE_BC_BRAND_OG_IMAGE_SRC: GENERIC_BRAND_OG_IMAGE_SRC,
  })
  const publicExists = (publicPath: string) => exists(path.join('frontend/public', `.${publicPath}`))

  test('ZHO build emits exactly its three gated files', () => {
    const plan = brandAssetPlan(zho, publicExists)
    expect(plan.errors).toEqual([])
    expect(plan.emit.sort()).toEqual(['/zho-banner.jpg', '/zho-logo.png', '/zho-og.jpg'])
  })

  test('non-ZHO build emits no ZHO file and placeholders ship', () => {
    const plan = brandAssetPlan(agency2, publicExists)
    expect(plan.errors).toEqual([])
    expect(plan.emit).toEqual([])
    expect(exists('frontend/public/brand-logo.svg')).toBe(true)
    expect(exists('frontend/public/brand-banner.svg')).toBe(true)
    expect(exists('frontend/public/cover.png')).toBe(true)
  })

  test('non-ZHO build referencing a previous-client asset fails', () => {
    const leaked = { ...agency2, logoSrc: '/zho-logo.png' }
    const plan = brandAssetPlan(leaked, publicExists)
    expect(plan.emit).toEqual([])
    expect(plan.errors.join(' ')).toMatch(/previous client/)
  })

  test('local asset path with no shipped file fails; https passes', () => {
    const missing = { ...agency2, logoSrc: '/agency2-logo.png' }
    expect(brandAssetPlan(missing, publicExists).errors.join(' ')).toMatch(/does not exist in frontend\/public/)
    const remote = { ...agency2, logoSrc: 'https://cdn.example.com/logo.png' }
    expect(brandAssetPlan(remote, publicExists)).toEqual({ emit: [], errors: [] })
  })

  test('files live outside public/ and vite emits them gated', () => {
    for (const [publicPath, source] of Object.entries(ZHO_BRAND_ASSETS)) {
      expect(exists(path.join('frontend', source))).toBe(true)
      expect(exists(path.join('frontend/public', `.${publicPath}`))).toBe(false)
    }
    const vite = read('frontend/vite.config.ts')
    expect(vite).toContain('brandAssetPlan')
    expect(vite).toContain('ZHO_BRAND_ASSETS')
    expect(vite).toContain("emit('robots.txt', robotsTxt)")
    expect(vite).toContain("emit('sitemap.xml', sitemapXml)")
    // The static allow-all robots is gone; generation owns it.
    expect(exists('frontend/public/robots.txt')).toBe(false)
    const nginx = read('frontend/nginx.conf')
    expect(nginx).toContain('location = /robots.txt')
    expect(nginx).toContain('location = /sitemap.xml')
  })
})

describe('robots/sitemap per brand env (gap-hunt #7)', () => {
  test('indexable robots: public allow, auth/checkout disallow, sitemap line', () => {
    const robots = buildRobotsTxt('https://agency2.example.com/', true)
    expect(robots).toContain('User-agent: *')
    expect(robots).toContain('Allow: /')
    expect(robots).toContain('Disallow: /checkout')
    expect(robots).toContain('Disallow: /sign-in')
    expect(robots).toContain('Disallow: /sign/')
    expect(robots).toContain('Sitemap: https://agency2.example.com/sitemap.xml')
    expect(robots).not.toMatch(/^Disallow:\s*\/$/m)
    for (const path of ROBOTS_DISALLOW_PATHS) {
      expect(robots).toContain(`Disallow: ${path}`)
    }
  })

  test('held-back indexing: disallow-all, no sitemap advertised', () => {
    const robots = buildRobotsTxt('https://agency2.example.com', false)
    expect(robots).toMatch(/^Disallow:\s*\/$/m)
    expect(robots).not.toContain('Sitemap:')
    expect(robotsIndexable({})).toBe(true)
    expect(robotsIndexable({ VITE_BC_ROBOTS_INDEXABLE: 'true' })).toBe(true)
    expect(robotsIndexable({ VITE_BC_ROBOTS_INDEXABLE: 'false' })).toBe(false)
    expect(robotsIndexable({ VITE_BC_ROBOTS_INDEXABLE: ' FALSE ' })).toBe(false)
  })

  test('sitemap lists only public pages on the brand origin', () => {
    // R33 (gap-hunt #6): loc values are language-prefixed with
    // reciprocal hreflang alternates; unprefixed URLs are not
    // advertised (the prefixed URL is canonical).
    const sitemap = buildSitemapXml('https://agency2.example.com/')
    expect(sitemap).toContain('<loc>https://agency2.example.com/fr/</loc>')
    expect(sitemap).toContain('<loc>https://agency2.example.com/ar/search</loc>')
    expect(sitemap).toContain('<loc>https://agency2.example.com/fr/contact</loc>')
    expect(sitemap).toContain('hreflang="x-default" href="https://agency2.example.com/fr/"')
    for (const path of SITEMAP_PATHS) {
      const suffix = path === '/' ? '/' : path
      expect(sitemap).toContain(`<loc>https://agency2.example.com/fr${suffix}</loc>`)
      expect(sitemap).not.toContain(`<loc>https://agency2.example.com${path}</loc>`)
    }
    expect(sitemap).not.toMatch(/checkout|sign-in|bookings|settings|inspect/)
    // No fake freshness.
    expect(sitemap).not.toContain('lastmod')
    // No site URL (dev): honestly empty, never relative loc values.
    expect(buildSitemapXml('')).not.toContain('<loc>')
    // Robots without a site URL carries no invented sitemap host.
    expect(buildRobotsTxt('', true)).not.toContain('Sitemap:')
  })

  test('provision defaults to placeholders + indexable, checklist pins 404s', async () => {
    // @ts-expect-error - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const args = {
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency2.example.com',
      'admin-email': 'owner@agency2.example.com',
    }
    expect(prov.validateProvisionArgs(args)).toEqual([])
    const { env, checklist } = prov.buildProvisionFiles(args, { mongoPassword: 'fixture' })
    expect(env).toContain(`VITE_BC_BRAND_LOGO_SRC=${GENERIC_BRAND_LOGO_SRC}`)
    expect(env).toContain(`VITE_BC_BRAND_BANNER_SRC=${GENERIC_BRAND_BANNER_SRC}`)
    expect(env).toContain(`VITE_BC_BRAND_OG_IMAGE_SRC=${GENERIC_BRAND_OG_IMAGE_SRC}`)
    expect(env).toContain('VITE_BC_ROBOTS_INDEXABLE=true')
    expect(env).not.toMatch(/zho/i)
    expect(checklist).toContain('/zho-logo.png')
    expect(checklist).toMatch(/404/)
    expect(checklist).toContain('VITE_BC_ROBOTS_INDEXABLE')
    expect(checklist).toContain('/sitemap.xml')
  })

  test('toggle is wired through Dockerfile and compose', () => {
    expect(read('frontend/Dockerfile')).toContain('ARG VITE_BC_ROBOTS_INDEXABLE=true')
    expect(read('frontend/Dockerfile')).toContain('ENV VITE_BC_ROBOTS_INDEXABLE=$VITE_BC_ROBOTS_INDEXABLE')
    expect(read('docker-compose.prod.yml')).toContain('VITE_BC_ROBOTS_INDEXABLE: ${VITE_BC_ROBOTS_INDEXABLE:-true}')
    const verify = read('scripts/deploy-verify.mjs')
    expect(verify).toContain('frontend.robots')
    expect(verify).toContain('frontend.sitemap')
    expect(verify).toContain('frontend.brand-assets')
  })
})
