import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { missingBrandEnv, resolveBrand, REQUIRED_BRAND_ENV } from '../../frontend/src/config/brandCore'
import {
  isSupplierFullyHidden,
  isSupplierPubliclyListed,
  newSupplierPubliclyListed,
} from '../src/utils/publicSupplier'

/**
 * Autopilot R2 (28 Dec 2026) - storefront identity P0 + publish gate.
 * Pure suite: brand env resolution, provision pack, publish defaults.
 * The production-build fail-loud itself lives in frontend/vite.config.ts
 * (missingBrandEnv) and is exercised by real builds, not jest.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const ZHO_ENV: Record<string, string> = {
  VITE_BC_BRAND_NAME: 'ZHO Luxury Car',
  VITE_BC_BRAND_TAGLINE_FR: 'Location de Voitures de Luxe au Maroc',
  VITE_BC_BRAND_TAGLINE_EN: 'Luxury Car Rental in Morocco',
  VITE_BC_BRAND_DESCRIPTION_FR: 'ZHO Luxury Car \u2014 Location de voitures de luxe \u00e0 Tanger, Maroc. D\u00e9couvrez nos v\u00e9hicules premium, nos nouveaut\u00e9s et nos offres.',
  VITE_BC_BRAND_ADDRESS: '16 Rue 22 Salima, Lot Salima LT.299 RDC MA.22, 90000 Tanger, Maroc',
  VITE_BC_BRAND_CITY: 'Tanger',
  VITE_BC_BRAND_PHONE_DISPLAY: '+212 6 65 67 12 63',
  VITE_BC_BRAND_EMAIL: 'zholuxurycar86@gmail.com',
  VITE_BC_BRAND_MAPS_HREF: 'https://maps.app.goo.gl/EMJN8zCTnpM1B7jAA',
  VITE_BC_BRAND_YOUTUBE_HREF: 'https://www.youtube.com/@ZhoLuxurycar',
  VITE_BC_BRAND_YOUTUBE_LABEL: 'YouTube @ZhoLuxurycar',
  VITE_BC_BRAND_FACEBOOK_HREF: 'https://www.facebook.com/profile.php?id=61597884187638',
  VITE_BC_BRAND_SITE_URL: 'https://zholuxurycar.ibnbatoutaweb.com',
  VITE_BC_BRAND_LOGO_SRC: '/zho-logo.png',
  VITE_BC_BRAND_BANNER_SRC: '/zho-banner.jpg',
  VITE_BC_BRAND_OG_IMAGE_SRC: '/zho-og.jpg',
  VITE_BC_BRAND_EMPTY_FLEET_EN: 'Our vehicles are coming soon to Tangier. Message us on WhatsApp for availability and rates.',
}

describe('brand env resolution', () => {
  it('current client (ZHO) storefront is identical when its env is set', () => {
    expect(missingBrandEnv(ZHO_ENV)).toEqual([])
    const brand = resolveBrand(ZHO_ENV)
    expect(brand.name).toBe('ZHO Luxury Car')
    expect(brand.taglineFr).toBe('Location de Voitures de Luxe au Maroc')
    expect(brand.address).toBe('16 Rue 22 Salima, Lot Salima LT.299 RDC MA.22, 90000 Tanger, Maroc')
    expect(brand.phoneDisplay).toBe('+212 6 65 67 12 63')
    expect(brand.phoneHref).toBe('tel:+212665671263')
    expect(brand.whatsappHref).toBe(
      'https://wa.me/212665671263?text=Bonjour%20ZHO%20Luxury%20Car%2C%20je%20veux%20louer%20une%20voiture.%20Dates%3A%20%E2%80%A6%20%2F%20Ville%3A%20%E2%80%A6',
    )
    expect(brand.email).toBe('zholuxurycar86@gmail.com')
    expect(brand.logoSrc).toBe('/zho-logo.png')
    expect(brand.bannerSrc).toBe('/zho-banner.jpg')
    expect(brand.emptyFleetFr).toBe(
      'Nos v\u00e9hicules arrivent bient\u00f4t \u00e0 Tanger. Contactez-nous sur WhatsApp pour conna\u00eetre les disponibilit\u00e9s et les tarifs.',
    )
    expect(brand.emptyFleetEn).toBe(
      'Our vehicles are coming soon to Tangier. Message us on WhatsApp for availability and rates.',
    )
  })

  it('absent brand env resolves neutral, never the previous client', () => {
    const brand = resolveBrand({})
    const serialized = JSON.stringify(brand)
    expect(serialized).not.toMatch(/zho|665671263/i)
    expect(brand.name).toBe('Gestion Auto')
    expect(brand.phoneHref).toBe('')
    expect(brand.whatsappHref).toBe('')
    expect(brand.email).toBe('')
    expect(brand.logoSrc).toBe('')
    expect(brand.bannerSrc).toBe('')
    expect(missingBrandEnv({})).toEqual([...REQUIRED_BRAND_ENV])
  })

  it('TODO placeholders count as missing (production build fails loud)', () => {
    const env = { ...ZHO_ENV, VITE_BC_BRAND_PHONE_DISPLAY: 'TODO-agency-phone', VITE_BC_BRAND_LOGO_SRC: '' }
    expect(missingBrandEnv(env)).toEqual(['VITE_BC_BRAND_PHONE_DISPLAY', 'VITE_BC_BRAND_LOGO_SRC'])
    expect(resolveBrand(env).phoneHref).toBe('')
  })

  it('every required var is wired through example, Dockerfile and compose', () => {
    const example = read('frontend/.env.example')
    const dockerExample = read('frontend/.env.docker.example')
    const dockerfile = read('frontend/Dockerfile')
    const compose = read('docker-compose.prod.yml')
    for (const key of REQUIRED_BRAND_ENV) {
      expect(example).toContain(`${key}=`)
      expect(example).not.toContain(`${key}=TODO`)
      expect(dockerExample).toContain(`${key}=`)
      expect(dockerfile).toContain(`ARG ${key}=`)
      expect(compose).toContain(`${key}:`)
    }
  })

  it('no client identity is baked into storefront source', () => {
    const identity = /zholuxurycar|665671263|ZhoLuxurycar|'ZHO Luxury Car'|\"ZHO Luxury Car\"/
    for (const rel of [
      'frontend/src/config/brand.ts',
      'frontend/src/config/brandCore.ts',
      'frontend/index.html',
      'frontend/src/components/Header.tsx',
      'frontend/src/components/Footer.tsx',
      'frontend/src/pages/Contact.tsx',
      'frontend/src/pages/Home.tsx',
    ]) {
      expect(read(rel)).not.toMatch(identity)
    }
    // env.config keeps only the current-client API-host routing
    // special case; name/email fallbacks must stay neutral.
    const envConfig = read('frontend/src/config/env.config.ts')
    expect(envConfig).not.toMatch(/665671263|zholuxurycar86/)
    expect(envConfig).not.toContain("'ZHO Luxury Car'")
  })
})

describe('provision pack brand env', () => {
  it('writes the full brand set with TODOs, never the previous client', async () => {
    // @ts-ignore - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const args = {
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency2.example.com',
      'admin-email': 'owner@agency2.example.com',
    }
    expect(prov.validateProvisionArgs(args)).toEqual([])
    const { env, checklist } = prov.buildProvisionFiles(args, {
      jwtSecret: 'x', cookieSecret: 'y', mongoPassword: 'z',
    })
    for (const key of REQUIRED_BRAND_ENV) {
      expect(env).toContain(`${key}=`)
    }
    expect(env).toContain('VITE_BC_BRAND_NAME=Agency Two')
    expect(env).toContain('VITE_BC_BRAND_PHONE_DISPLAY=TODO-agency-phone')
    expect(env).not.toMatch(/zho|665671263/i)
    expect(checklist).toMatch(/created HIDDEN/)
    expect(checklist).toMatch(/Published on the public website/)
    expect(checklist).toMatch(/VITE_BC_BRAND_\*/)
  })

  it('supplied brand values land ready, with derived phone/WhatsApp hrefs', async () => {
    // @ts-ignore - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const args = {
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency2.example.com',
      'admin-email': 'owner@agency2.example.com',
      phone: '+212 6 11 22 33 44',
      address: '1 Rue Exemple, Agadir, Maroc',
      city: 'Agadir',
      logo: '/agency2-logo.png',
      banner: '/agency2-banner.jpg',
    }
    expect(prov.validateProvisionArgs(args)).toEqual([])
    const { env } = prov.buildProvisionFiles(args, {
      jwtSecret: 'x', cookieSecret: 'y', mongoPassword: 'z',
    })
    const brandLines = env.split('\n').filter((l: string) => l.startsWith('VITE_BC_BRAND_'))
    expect(brandLines.join('\n')).not.toContain('TODO')
    expect(env).toContain('VITE_BC_BRAND_PHONE_HREF=tel:+212611223344')
    expect(env).toContain('https://wa.me/212611223344')
    expect(env).toContain('VITE_BC_BRAND_SITE_URL=https://agency2.example.com')
  })

  it('rejects a pack still carrying the previous client identity', async () => {
    // @ts-ignore - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const base = {
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency2.example.com',
      'admin-email': 'owner@agency2.example.com',
    }
    expect(prov.validateProvisionArgs({ ...base, phone: '+212 6 65 67 12 63' }).join(' ')).toMatch(/previous client/)
    expect(prov.validateProvisionArgs({ ...base, logo: '/zho-logo.png' }).join(' ')).toMatch(/previous client/)
    expect(prov.validateProvisionArgs({ ...base, phone: '123' }).join(' ')).toMatch(/--phone/)
    expect(prov.validateProvisionArgs({ ...base, maps: 'http://example.com' }).join(' ')).toMatch(/--maps/)
  })
})

describe('publish gate defaults', () => {
  it('legacy absent flag stays listed; explicit false hides fully', () => {
    expect(isSupplierPubliclyListed({ fullName: 'Real Agency' })).toBe(true)
    expect(isSupplierFullyHidden({ fullName: 'Real Agency' })).toBe(false)
    expect(isSupplierPubliclyListed({ fullName: 'Real Agency', publiclyListed: true })).toBe(true)
    expect(isSupplierPubliclyListed({ fullName: 'Real Agency', publiclyListed: false })).toBe(false)
    expect(isSupplierFullyHidden({ publiclyListed: false })).toBe(true)
    // Seed supplier: identity hidden by default, cars stay bookable.
    expect(isSupplierPubliclyListed({ fullName: 'GA Qualification Agency' })).toBe(false)
    expect(isSupplierFullyHidden({ fullName: 'GA Qualification Agency' })).toBe(false)
  })

  it('new agency starts hidden unless explicitly published', () => {
    expect(newSupplierPubliclyListed(undefined)).toBe(false)
    expect(newSupplierPubliclyListed(true)).toBe(true)
    expect(newSupplierPubliclyListed(false)).toBe(false)
    expect(newSupplierPubliclyListed('false')).toBeNull()
    expect(newSupplierPubliclyListed(0)).toBeNull()
    expect(newSupplierPubliclyListed(null)).toBeNull()
  })

  it('admin surfaces default hidden and expose the toggle', () => {
    expect(read('admin/src/pages/CreateSupplier.tsx')).toContain('publiclyListed: false')
    expect(read('admin/src/pages/CreateSupplier.tsx')).toContain('PUBLICLY_LISTED')
    expect(read('admin/src/pages/UpdateSupplier.tsx')).toContain('PUBLICLY_LISTED')
    // Legacy-absent preservation: only send the flag when changed.
    expect(read('admin/src/pages/UpdateSupplier.tsx')).toContain('supplier.publiclyListed !== false')
    expect(read('admin/src/pages/CreateCar.tsx')).toContain('available: false')
    const lang = read('admin/src/lang/create-supplier.ts')
    expect(lang.match(/PUBLICLY_LISTED:/g)).toHaveLength(4)
    expect(lang.match(/PUBLICLY_LISTED_HELP:/g)).toHaveLength(4)
  })
})
