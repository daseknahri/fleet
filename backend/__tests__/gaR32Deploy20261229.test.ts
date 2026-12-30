import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { resolveBrand } from '../../frontend/src/config/brandCore'
import { buildLocalBusinessJsonLd } from '../../frontend/src/config/seoCore'

/**
 * GA R32 deploy lane (29 Dec 2026, base 1b668ee0) - gap-hunt #3
 * (storefront JSON-LD) + #5 (container hardening):
 *  - AutoRental JSON-LD built from brand env only: honest fields,
 *    no invented geo/hours/rating/priceRange, omitted when indexing
 *    is held back, script-breakout-proof escaping
 *  - deploy-verify frontend.jsonLd + provision checklist pin it
 *  - prod compose: cap_drop ALL + minimal cap_add per service,
 *    no-new-privileges, read-only root + tmpfs write set
 *  - backend image two-stage: runtime carries dist + production
 *    node_modules only, no source/tests/devDependencies
 * Pure suite: cores imported directly, surfaces pinned by source
 * reads. Compose render + image build/boot spots are the round's
 * targeted checks, recorded in the round record, not Jest.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const ZHO_ENV = {
  VITE_BC_BRAND_NAME: 'ZHO Luxury Car',
  VITE_BC_BRAND_TAGLINE_FR: 'Location de voitures de luxe a Tanger',
  VITE_BC_BRAND_TAGLINE_EN: 'Luxury car rental in Tangier',
  VITE_BC_BRAND_DESCRIPTION_FR: 'ZHO Luxury Car - location de voitures a Tanger.',
  VITE_BC_BRAND_ADDRESS: '16 Rue 22 Salima Lt.299',
  VITE_BC_BRAND_CITY: 'Tanger',
  VITE_BC_BRAND_PHONE_DISPLAY: '+212 6 00 00 00 00',
  VITE_BC_BRAND_EMAIL: 'contact@zho.example.co.ma',
  VITE_BC_BRAND_MAPS_HREF: 'https://maps.example.co.ma/zho',
  VITE_BC_BRAND_FACEBOOK_HREF: 'https://facebook.example.co.ma/zho',
  VITE_BC_BRAND_YOUTUBE_HREF: 'https://youtube.example.co.ma/@zho',
  VITE_BC_BRAND_SITE_URL: 'https://zho.example.co.ma',
  VITE_BC_BRAND_LOGO_SRC: '/zho-logo.png',
  VITE_BC_BRAND_BANNER_SRC: '/zho-banner.jpg',
  VITE_BC_BRAND_OG_IMAGE_SRC: '/zho-og.jpg',
}

describe('R32 #3 AutoRental JSON-LD from brand env', () => {
  test('ZHO-shape build: valid JSON-LD, brand identity, nothing invented', () => {
    const jsonLd = buildLocalBusinessJsonLd(resolveBrand(ZHO_ENV), true)
    const data = JSON.parse(jsonLd)
    expect(data['@context']).toBe('https://schema.org')
    expect(data['@type']).toBe('AutoRental')
    expect(data.name).toBe('ZHO Luxury Car')
    expect(data.url).toBe('https://zho.example.co.ma/')
    expect(data.telephone).toBe('+212600000000')
    expect(data.email).toBe('contact@zho.example.co.ma')
    expect(data.address).toEqual({
      '@type': 'PostalAddress',
      streetAddress: '16 Rue 22 Salima Lt.299',
      addressLocality: 'Tanger',
      addressCountry: 'MA',
    })
    expect(data.logo).toBe('https://zho.example.co.ma/zho-logo.png')
    expect(data.image).toBe('https://zho.example.co.ma/zho-og.jpg')
    expect(data.hasMap).toBe('https://maps.example.co.ma/zho')
    expect(data.sameAs).toEqual([
      'https://facebook.example.co.ma/zho',
      'https://youtube.example.co.ma/@zho',
    ])
    // Honest-fields rule: the agency declared none of these in env.
    for (const invented of ['geo', 'openingHours', 'openingHoursSpecification', 'aggregateRating', 'priceRange']) {
      expect(data).not.toHaveProperty(invented)
    }
    expect(jsonLd).not.toMatch(/TODO|placeholder/i)
  })

  test('non-ZHO build carries its own identity, zero previous-client fields', () => {
    const brand = resolveBrand({
      ...ZHO_ENV,
      VITE_BC_BRAND_NAME: 'Agency Two',
      VITE_BC_BRAND_DESCRIPTION_FR: 'Agency Two - location a Agadir.',
      VITE_BC_BRAND_ADDRESS: '1 Rue Exemple',
      VITE_BC_BRAND_CITY: 'Agadir',
      VITE_BC_BRAND_EMAIL: 'contact@agency2.example.co.ma',
      VITE_BC_BRAND_MAPS_HREF: '',
      VITE_BC_BRAND_FACEBOOK_HREF: '',
      VITE_BC_BRAND_YOUTUBE_HREF: '',
      VITE_BC_BRAND_SITE_URL: 'https://agency2.example.co.ma/',
      VITE_BC_BRAND_LOGO_SRC: '/brand-logo.svg',
      VITE_BC_BRAND_OG_IMAGE_SRC: '/cover.png',
    })
    const jsonLd = buildLocalBusinessJsonLd(brand, true)
    const data = JSON.parse(jsonLd)
    expect(data.name).toBe('Agency Two')
    expect(data.url).toBe('https://agency2.example.co.ma/')
    expect(data.address.addressLocality).toBe('Agadir')
    expect(jsonLd).not.toMatch(/zho/i)
    // Socials/maps the agency does not have are omitted, not faked.
    expect(data).not.toHaveProperty('sameAs')
    expect(data).not.toHaveProperty('hasMap')
  })

  test('brand strings cannot break out of the script block', () => {
    const evil = 'Evil </script><script>alert(1)</script> "quoted" & <b>'
    const jsonLd = buildLocalBusinessJsonLd(
      { name: evil, siteUrl: 'https://evil.example.co.ma', descriptionFr: evil },
      true,
    )
    expect(jsonLd).not.toContain('</script')
    expect(jsonLd).not.toContain('<script')
    expect(jsonLd).not.toContain('<')
    // Still valid JSON carrying the exact operator string.
    expect(JSON.parse(jsonLd).name).toBe(evil)
  })

  test('held-back indexing and missing identity emit nothing', () => {
    const brand = resolveBrand(ZHO_ENV)
    // Decision pinned: JSON-LD goes with the disallow-all robots.
    expect(buildLocalBusinessJsonLd(brand, false)).toBe('')
    expect(buildLocalBusinessJsonLd({ name: 'Agency Two', siteUrl: '' }, true)).toBe('')
    expect(buildLocalBusinessJsonLd({ name: '', siteUrl: 'https://x.example.co.ma' }, true)).toBe('')
    // Optional fields absent from env are absent from the block.
    const bare = JSON.parse(buildLocalBusinessJsonLd(
      { name: 'Agency Two', siteUrl: 'https://agency2.example.co.ma' },
      true,
    ))
    for (const key of ['telephone', 'email', 'address', 'logo', 'image', 'hasMap', 'sameAs', 'description']) {
      expect(bare).not.toHaveProperty(key)
    }
  })

  test('shell, vite, deploy-verify and provision checklist are wired', () => {
    const index = read('frontend/index.html')
    expect(index).toContain('<script type="application/ld+json"><%- BRAND_JSON_LD %></script>')
    const vite = read('frontend/vite.config.ts')
    expect(vite).toContain('buildLocalBusinessJsonLd(brand, indexable)')
    expect(vite).toContain('BRAND_JSON_LD: brandJsonLd')
    const verify = read('scripts/deploy-verify.mjs')
    expect(verify).toContain('frontend.jsonLd')
    expect(verify).toContain("'geo', 'openingHours', 'openingHoursSpecification', 'aggregateRating', 'priceRange'")
    expect(read('scripts/provision-client.mjs')).toContain('frontend.jsonLd')
  })
})

describe('R32 #5 prod compose container hardening', () => {
  const compose = read('docker-compose.prod.yml')
  const serviceBlock = (name: string, next: string) => compose
    .split(`\n  ${name}:\n`)[1].split(`\n  ${next}:\n`)[0]

  const blocks: Record<string, string> = {
    mongo: serviceBlock('mongo', 'redis'),
    redis: serviceBlock('redis', 'bc-backend'),
    'bc-backend': serviceBlock('bc-backend', 'mailpit'),
    mailpit: serviceBlock('mailpit', 'bc-admin'),
    'bc-admin': serviceBlock('bc-admin', 'bc-frontend'),
    'bc-frontend': compose.split('\n  bc-frontend:\n')[1].split('\nvolumes:\n')[0],
  }

  test('every service drops ALL caps, no-new-privileges, read-only root + tmpfs', () => {
    for (const block of Object.values(blocks)) {
      expect(block).toContain('cap_drop: [ALL]')
      expect(block).toContain('security_opt: [no-new-privileges:true]')
      expect(block).toContain('read_only: true')
      expect(block).toContain('tmpfs:')
      expect(block).not.toContain('privileged:')
    }
    expect(compose.split('cap_drop: [ALL]').length - 1).toBe(6)
    expect(compose.split('read_only: true').length - 1).toBe(6)
  })

  test('cap_add is the proven minimum per service', () => {
    // Root chown + privilege drop (gosu/su-exec/nginx workers).
    expect(blocks.mongo).toContain('cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID]')
    expect(blocks.redis).toContain('cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID]')
    expect(blocks['bc-backend']).toContain('cap_add: [CHOWN, DAC_OVERRIDE, SETGID, SETUID]')
    expect(blocks['bc-admin']).toContain('cap_add: [CHOWN, DAC_OVERRIDE, SETGID, SETUID]')
    // Only the frontend nginx binds a privileged port.
    expect(blocks['bc-frontend']).toContain('cap_add: [CHOWN, DAC_OVERRIDE, NET_BIND_SERVICE, SETGID, SETUID]')
    expect(compose.split('NET_BIND_SERVICE, SETGID').length - 1).toBe(1) // one cap_add line only
    // Mailpit drops everything and adds nothing back.
    expect(blocks.mailpit).not.toContain('cap_add:')
    // No broad capabilities anywhere.
    for (const broad of ['SYS_ADMIN', 'NET_ADMIN', 'SYS_PTRACE', 'DAC_READ_SEARCH']) {
      expect(compose).not.toContain(broad)
    }
  })

  test('tmpfs covers exactly the known write set, volumes stay writable', () => {
    expect(blocks.mongo).toContain('tmpfs: [/tmp]')
    expect(blocks.mongo).toContain('mongodb_data:/data/db')
    expect(blocks.redis).toContain('tmpfs: [/tmp]')
    expect(blocks.redis).toContain('redis_data:/data')
    expect(blocks['bc-backend']).toContain('tmpfs: [/tmp]')
    expect(blocks['bc-backend']).toContain('cdn:/var/www/cdn/bookcars')
    expect(blocks['bc-backend']).toContain('backend_logs:/bookcars/backend/logs')
    expect(blocks.mailpit).toContain('tmpfs: [/tmp]')
    expect(blocks['bc-admin']).toContain('tmpfs: [/var/cache/nginx, /var/run, /tmp]')
    expect(blocks['bc-frontend']).toContain('tmpfs: [/var/cache/nginx, /var/run, /tmp]')
  })
})

describe('R32 #5 backend image is multi-stage, runtime has no source/tests/devDeps', () => {
  const dockerfile = read('backend/Dockerfile')
  const runtime = dockerfile.split('FROM node:26.15.0-alpine AS runtime')[1]

  test('build stage compiles, strips tests/scripts, prunes devDependencies', () => {
    expect(dockerfile.split('FROM node:26.15.0-alpine').length - 1).toBe(2)
    expect(dockerfile).toContain('FROM node:26.15.0-alpine AS build')
    expect(dockerfile).toContain('RUN npm ci')
    expect(dockerfile).toContain('RUN npm run build')
    expect(dockerfile).toContain('RUN rm -rf __tests__')
    expect(dockerfile).toContain('rm -rf dist/__tests__ dist/scripts')
    expect(dockerfile).toContain('npm prune --omit=dev')
  })

  test('runtime stage copies only dist + production deps + runtime files', () => {
    expect(runtime).toBeDefined()
    expect(runtime).toContain('COPY --from=build /bookcars/backend/dist ./dist')
    expect(runtime).toContain('COPY --from=build /bookcars/backend/node_modules ./node_modules')
    expect(runtime).toContain('COPY ./backend/package.json ./package.json')
    expect(runtime).toContain('COPY ./backend/.env.docker .env')
    expect(runtime).toContain('COPY ./backend/docker-entrypoint.sh ./docker-entrypoint.sh')
    expect(runtime).toContain('COPY ./backend/scripts/img ./scripts/img')
    expect(runtime).toContain('COPY ./backend/migrations ./migrations')
    expect(runtime).toContain('.build-commit')
    expect(runtime).toContain('ARG GIT_COMMIT')
    expect(runtime).toContain('RUN apk add --no-cache su-exec')
    expect(runtime).toContain('ENTRYPOINT ["./docker-entrypoint.sh"]')
    // No source tree, no install, no build in the shipped stage.
    expect(runtime).not.toContain('COPY ./backend ./')
    expect(runtime).not.toContain('npm ci')
    expect(runtime).not.toContain('npm run build')
    expect(runtime).not.toContain('__tests__')
    expect(runtime).not.toMatch(/^USER /m)
    // Runtime packages: compiled index.js only, never .ts source.
    for (const pkg of ['bookcars-types', 'bookcars-helper', 'currency-converter']) {
      expect(runtime).toContain(`/bookcars/packages/${pkg}/index.js`)
      expect(runtime).not.toContain(`/bookcars/packages/${pkg}/index.ts`)
    }
    expect(runtime).not.toContain('COPY ./packages')
  })
})
