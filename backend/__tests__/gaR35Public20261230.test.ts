import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as feFieldA11y from '../../frontend/src/utils/fieldA11yCore'
import * as adminFieldA11y from '../../admin/src/utils/fieldA11yCore'
import { buildStorefrontManifest } from '../../frontend/src/config/manifestCore'
import { buildAdminManifest, resolveAdminBrandName } from '../../admin/src/config/manifestCore'
import {
  buildCarMeta,
  buildRouteMeta,
  carPagePath,
  metaTagPlan,
  whatsappShareUrl,
} from '../../frontend/src/utils/routeMetaCore'

/**
 * GA R35 public-path lane (30 Dec 2026, base b3f33e86) -
 * gap-hunt #2 (a11y), #3 (manifest/cover), #4 (per-car share
 * preview):
 *  - #2 aria-describedby/invalid/errormessage wired in the
 *    shared fields of both SPAs (fieldA11yCore), skip-to-content
 *    first tab stop, Toast close is a focusable button with a
 *    live region, AvailabilityFilter/CarRatingFilter dead tab
 *    stops removed (labels + named radio group), focus-visible
 *    ring preserved
 *  - #3 admin + storefront manifests brand-templated at build
 *    (manifestCore, vite emit + dev middleware), static admin
 *    manifest and unreferenced cover.mp4 deleted, deploy-verify
 *    asserts the served manifest name carries the brand
 *  - #4 per-route title/meta/OG (client-side only, no SSR
 *    claim), shareable /<lang>/car/<id> page setting car
 *    name/price/photo-derivative meta, WhatsApp + copy-link +
 *    native share, fr/ar/en/es strings
 * Pure suite: cores imported directly, surfaces pinned by
 * source reads. Targeted Jest/tsc/eslint/vite are the round's
 * checks, recorded in the round record.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const exists = (rel: string) => fs.existsSync(path.join(root, rel))

const ZHO = {
  name: 'ZHO Luxury Car',
  taglineFr: 'Location de voitures à Tanger',
  taglineEn: 'Car rental in Tangier',
  descriptionFr: 'ZHO Luxury Car — location de voitures à Tanger.',
  city: 'Tanger',
  siteUrl: 'https://zho.example.com',
  ogImageSrc: '/zho-og.jpg',
  logoSrc: '/zho-logo.png',
}
const OTHER = {
  ...ZHO,
  name: 'Atlas Rent',
  descriptionFr: 'Atlas Rent — location de voitures à Agadir.',
  city: 'Agadir',
  siteUrl: 'https://atlas.example.com',
  ogImageSrc: '/cover.png',
  logoSrc: '/brand-logo.svg',
}

describe('R35 #2 fieldA11yCore (both SPAs, identical)', () => {
  for (const [name, core] of [['frontend', feFieldA11y], ['admin', adminFieldA11y]] as const) {
    test(`${name}: error + helper wires describedby/invalid/errormessage to the helper id`, () => {
      const a11y = core.fieldA11yProps('email', { error: true, helperText: 'Required' })
      expect(a11y.helperId).toBe('email-helper-text')
      expect(a11y.inputProps).toEqual({
        'aria-describedby': 'email-helper-text',
        'aria-invalid': true,
        'aria-errormessage': 'email-helper-text',
      })
    })

    test(`${name}: helper without error is describedby only; no helper = no dangling reference`, () => {
      expect(core.fieldA11yProps('x', { helperText: 'Hint' }).inputProps)
        .toEqual({ 'aria-describedby': 'x-helper-text' })
      expect(core.fieldA11yProps('x', { error: true }).inputProps)
        .toEqual({ 'aria-invalid': true })
      expect(core.fieldA11yProps('x', {}).inputProps).toEqual({})
      expect(core.fieldA11yProps('x', { error: true, helperText: '   ' }).inputProps)
        .toEqual({ 'aria-invalid': true })
    })

    test(`${name}: caller describedby tokens are preserved and deduped`, () => {
      const a11y = core.fieldA11yProps('x', {
        error: true,
        helperText: 'Bad',
        describedBy: 'hint x-helper-text hint',
      })
      expect(a11y.inputProps['aria-describedby']).toBe('hint x-helper-text')
    })
  }

  test('the two SPA copies of fieldA11yCore are byte-identical', () => {
    expect(read('frontend/src/utils/fieldA11yCore.ts'))
      .toBe(read('admin/src/utils/fieldA11yCore.ts'))
  })
})

describe('R35 #2 shared-field wiring pins', () => {
  const sharedFields = [
    'frontend/src/components/PasswordInput.tsx',
    'admin/src/components/PasswordInput.tsx',
    'frontend/src/components/DatePicker.tsx',
    'admin/src/components/DatePicker.tsx',
    'frontend/src/components/DateTimePicker.tsx',
    'admin/src/components/DateTimePicker.tsx',
    'frontend/src/components/MultipleSelect.tsx',
    'admin/src/components/MultipleSelect.tsx',
    'frontend/src/components/LocationSelectList.tsx',
    'admin/src/components/LocationSelectList.tsx',
  ]
  test.each(sharedFields)('%s accepts error/helperText', (rel) => {
    const src = read(rel)
    expect(src).toContain('error?: boolean')
    expect(src).toContain('helperText?: React.ReactNode')
  })

  test.each(sharedFields.filter((rel) => !rel.includes('LocationSelectList')))(
    '%s derives aria wiring from fieldA11yCore',
    (rel) => {
      expect(read(rel)).toContain("from '@/utils/fieldA11yCore'")
      expect(read(rel)).toContain('fieldA11yProps(')
    },
  )

  test('SearchForm passes field errors into the fields (no visual-only helper)', () => {
    const src = read('frontend/src/components/SearchForm.tsx')
    expect(src).toContain('error={!!errors.pickupLocation}')
    expect(src).toContain('error={!!errors.from}')
    expect(src).toContain('error={!!errors.to}')
    expect(src).toContain('error={!!errors.dropOffLocation}')
    expect(src).not.toContain('<FormHelperText')
  })

  test('skip-to-content is the first shell element with a focusable target, both SPAs', () => {
    for (const app of ['frontend', 'admin']) {
      const appSrc = read(`${app}/src/App.tsx`)
      expect(appSrc).toContain('<SkipLink />')
      expect(appSrc.indexOf('<SkipLink />')).toBeLessThan(appSrc.indexOf('<Header />'))
      expect(appSrc).toContain('id="main-content" tabIndex={-1}')
      const skip = read(`${app}/src/components/SkipLink.tsx`)
      expect(skip).toContain('href="#main-content"')
      expect(skip).toContain('SKIP_TO_CONTENT')
      const css = read(`${app}/src/assets/css/common.css`)
      expect(css).toContain('.skip-link:focus-visible')
      // The global focus-visible ring is preserved, not removed.
      expect(css).toContain('button:focus-visible')
      expect(css).toContain('outline: 2px solid #005fcc')
      const lang = read(`${app}/src/lang/common.ts`)
      expect(lang.match(/SKIP_TO_CONTENT/g)).toHaveLength(4)
    }
  })

  test('Toast close is a focusable button and the toast is a live region', () => {
    const src = read('frontend/src/components/Toast.tsx')
    expect(src).toContain('<button')
    expect(src).toContain('aria-label={commonStrings.CLOSE}')
    expect(src).toContain("aria-live={status === 'error' ? 'assertive' : 'polite'}")
    expect(src).not.toContain('role="presentation"')
    expect(read('frontend/src/assets/css/toast.css')).toContain('button.close')
  })

  test('AvailabilityFilter has no dead tab stops (labels + real button)', () => {
    const src = read('admin/src/components/AvailabilityFilter.tsx')
    expect(src).not.toContain('tabIndex={0}')
    expect(src).not.toContain('role="button"')
    expect(src).toContain('<label htmlFor={availableId}>')
    expect(src).toContain('<label htmlFor={unavailableId}>')
    expect(src).toContain('<button type="button" onClick={handleUncheckAllChange}')
  })

  test('CarRatingFilter is a named radio group with labels, both SPAs', () => {
    for (const app of ['frontend', 'admin']) {
      const src = read(`${app}/src/components/CarRatingFilter.tsx`)
      expect(src).toContain('name={groupName}')
      expect(src).toContain('htmlFor={ratingId(')
      expect(src).not.toContain('role="presentation"')
      expect(src).not.toContain('tabIndex={0}')
    }
  })
})

describe('R35 #3 manifest generation', () => {
  test('storefront manifest carries the brand, never a baked platform name for another client', () => {
    const zho = buildStorefrontManifest(ZHO)
    expect(zho.name).toBe('ZHO Luxury Car')
    expect(zho.short_name).toBe('ZHO Luxury Car')
    expect(zho.display).toBe('standalone')
    expect(zho.icons).toContainEqual(
      { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
    )
    const other = buildStorefrontManifest(OTHER)
    expect(other.name).toBe('Atlas Rent')
    expect(JSON.stringify(other)).not.toContain('Gestion Auto')
    expect(JSON.stringify(other)).not.toContain('ZHO')
    expect(other.icons).toContainEqual(
      { src: '/brand-logo.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    )
  })

  test('admin manifest name follows the provision brand env', () => {
    expect(resolveAdminBrandName({ VITE_BC_WEBSITE_NAME: 'Atlas Rent' })).toBe('Atlas Rent')
    expect(resolveAdminBrandName({ VITE_BC_BRAND_NAME: 'Atlas Rent' })).toBe('Atlas Rent')
    expect(resolveAdminBrandName({ VITE_BC_WEBSITE_NAME: 'TODO-brand' })).toBe('Gestion Auto')
    expect(resolveAdminBrandName({})).toBe('Gestion Auto')
    const manifest = buildAdminManifest('Atlas Rent')
    expect(manifest.name).toBe('Atlas Rent — Admin')
    expect(manifest.short_name).toBe('Atlas Rent')
    expect(JSON.stringify(manifest)).not.toContain('Gestion Auto')
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(['192x192', '512x512', '512x512'])
  })

  test('both vite configs emit + dev-serve the generated manifest; shells link it', () => {
    const fe = read('frontend/vite.config.ts')
    expect(fe).toContain('buildStorefrontManifest(brand)')
    expect(fe).toContain("emit('manifest.json', manifestJson)")
    expect(fe).toContain("url === '/manifest.json'")
    expect(read('frontend/index.html')).toContain('<link rel="manifest" href="/manifest.json" />')
    const admin = read('admin/vite.config.ts')
    expect(admin).toContain('buildAdminManifest(brandName)')
    expect(admin).toContain("fileName: 'manifest.json'")
    expect(admin).toContain('resolveAdminBrandName(process.env)')
    expect(read('admin/index.html')).toContain('<link rel="manifest" href="/manifest.json" />')
  })

  test('static admin manifest and unreferenced cover.mp4 are gone', () => {
    expect(exists('admin/public/manifest.json')).toBe(false)
    expect(exists('frontend/public/cover.mp4')).toBe(false)
  })

  test('deploy-verify asserts the served manifest name carries the brand', () => {
    const src = read('scripts/deploy-verify.mjs')
    expect(src).toContain('assertManifest')
    expect(src).toContain("await assertManifest('admin', opt.adminUrl)")
    expect(src).toContain("await assertManifest('frontend', opt.frontendUrl)")
    expect(src).toContain('manifest name does not carry the env brand name')
  })
})

describe('R35 #4 route + car meta (client-side only)', () => {
  test('route meta is per-route and per-language, brand-templated', () => {
    expect(buildRouteMeta('/fr/', ZHO).title).toBe('ZHO Luxury Car — Location de voitures à Tanger')
    expect(buildRouteMeta('/en/search', ZHO).title).toBe('Our cars — ZHO Luxury Car')
    expect(buildRouteMeta('/ar/search', ZHO).title).toContain('سياراتنا')
    expect(buildRouteMeta('/es/contact', ZHO).title).toBe('Contacto — ZHO Luxury Car')
    expect(buildRouteMeta('/search', OTHER).title).toBe('Nos voitures — Atlas Rent')
    expect(buildRouteMeta('/fr/checkout', ZHO).ogUrl).toBe('https://zho.example.com/fr/checkout')
    expect(buildRouteMeta('/fr/', ZHO).ogImage).toBe('https://zho.example.com/zho-og.jpg')
  })

  test('car meta carries name, price/day and the derivative photo', () => {
    const meta = buildCarMeta(
      {
        name: 'Dacia Logan',
        pricePerDayLabel: '300 MAD',
        imageUrl: 'https://cdn.example.com/cars/logan_w1280.webp',
        url: 'https://zho.example.com/fr/car/abc123',
      },
      ZHO,
      'fr',
    )
    expect(meta.title).toBe('Dacia Logan — ZHO Luxury Car')
    expect(meta.description).toContain('Dacia Logan')
    expect(meta.description).toContain('300 MAD par jour')
    expect(meta.ogImage).toBe('https://cdn.example.com/cars/logan_w1280.webp')
    expect(meta.ogUrl).toBe('https://zho.example.com/fr/car/abc123')
    const ar = buildCarMeta({ name: 'Dacia Logan', pricePerDayLabel: '300 MAD' }, ZHO, 'ar')
    expect(ar.description).toContain('في اليوم')
    // No price known = no invented price in the preview.
    expect(buildCarMeta({ name: 'Dacia Logan' }, ZHO, 'en').description).not.toContain('MAD')
  })

  test('meta tag plan covers description/OG/twitter and skips empty values', () => {
    const plan = metaTagPlan(buildCarMeta({ name: 'Dacia Logan' }, { name: 'Atlas Rent' }, 'en'))
    const keys = plan.map((entry) => entry.key)
    expect(keys).toContain('description')
    expect(keys).toContain('og:title')
    expect(keys).toContain('twitter:title')
    expect(keys).not.toContain('og:image')
    expect(keys).not.toContain('og:url')
  })

  test('share path + WhatsApp share URL carry car text and link', () => {
    expect(carPagePath('abc 123', 'ar')).toBe('/ar/car/abc%20123')
    expect(carPagePath('abc', 'xx')).toBe('/fr/car/abc')
    const url = whatsappShareUrl('Regarde cette voiture — Dacia Logan', 'https://zho.example.com/fr/car/abc')
    expect(url.startsWith('https://wa.me/?text=')).toBe(true)
    expect(decodeURIComponent(url)).toContain('Dacia Logan')
    expect(decodeURIComponent(url)).toContain('https://zho.example.com/fr/car/abc')
  })

  test('car page route, share buttons and meta application are wired', () => {
    const app = read('frontend/src/App.tsx')
    expect(app).toContain("{ path: 'car/:carId', element: <CarPage /> }")
    expect(app).toContain('applyRouteMeta(buildRouteMeta(location.pathname, brand')
    const page = read('frontend/src/pages/CarPage.tsx')
    expect(page).toContain('buildCarMeta(')
    expect(page).toContain("replace('_w640.webp', '_w1280.webp')")
    expect(page).toContain('<ShareCar')
    expect(page).toContain('no SSR')
    const share = read('frontend/src/components/ShareCar.tsx')
    expect(share).toContain('whatsappShareUrl(text, url)')
    expect(share).toContain('navigator.clipboard.writeText(url)')
    expect(share).toContain('navigator.share')
    const card = read('frontend/src/components/Car.tsx')
    expect(card).toContain('carPagePath(car._id, language)')
    const lang = read('frontend/src/lang/cars.ts')
    for (const key of ['SHARE_CAR', 'SHARE_WHATSAPP', 'COPY_LINK', 'LINK_COPIED', 'SHARE_TEXT']) {
      expect(lang.match(new RegExp(key, 'g'))).toHaveLength(4)
    }
  })
})
