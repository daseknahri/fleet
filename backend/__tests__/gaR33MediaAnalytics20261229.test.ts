import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { appRequest } from './appRequest'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'
import {
  CAR_IMAGE_DERIVATIVE_WIDTHS,
  carImageDerivativeFilename,
  carImageStoredPaths,
  generateCarImageDerivatives,
  isCarImageDerivativeFilename,
  removeCarImageFiles,
} from '../src/utils/carImageDerivatives'
import { PUBLIC_CDN_CACHE_CONTROL, publicCdnStatic } from '../src/utils/publicCdn'
import { resolveAnalyticsConfig } from '../../frontend/src/config/analytics'
import {
  analyticsCookieSentence,
  analyticsPrivacySentence,
  analyticsSharingFragment,
} from '../../frontend/src/lang/analyticsDisclosure'
import { carImageUrls } from '../../frontend/src/utils/carImage'

/**
 * GA R33 (29 Dec 2026, base 8be36d86) - gap-hunt #2 + #3:
 *  #2 car photos: originals preserved private, bounded WebP
 *     derivatives (320/640/1280) public with srcset, immutable
 *     public-CDN cache headers, dry-run-default backfill script.
 *  #3 analytics privacy: Histats/GA are build-env driven through
 *     one resolver; privacy + cookie disclosure (fr/ar/en/es) is
 *     generated from that config so it names exactly what loads;
 *     provision pack ships analytics disabled for a new client.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

describe('R33 #2 car image derivatives', () => {
  let dir: string
  let publicDir: string
  let privateDir: string

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r33-media-'))
    publicDir = path.join(dir, 'cars')
    privateDir = path.join(dir, 'cars-private')
    fs.mkdirSync(publicDir, { recursive: true })
    fs.mkdirSync(privateDir, { recursive: true })
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('bounded WebP derivatives at 320/640/1280, original byte-identical', async () => {
    const original = path.join(privateDir, 'car1_123.jpg')
    await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: { r: 120, g: 60, b: 30 } },
    }).jpeg({ quality: 95 }).toFile(original)
    const before = fs.readFileSync(original)

    const written = await generateCarImageDerivatives(original, publicDir, 'car1_123.jpg')
    expect(written).toEqual(['car1_123_w320.webp', 'car1_123_w640.webp', 'car1_123_w1280.webp'])
    for (const width of CAR_IMAGE_DERIVATIVE_WIDTHS) {
      const file = path.join(publicDir, carImageDerivativeFilename('car1_123.jpg', width))
      const metadata = await sharp(file).metadata()
      expect(metadata.format).toBe('webp')
      expect(metadata.width).toBe(width)
      expect(metadata.height).toBe(width / 2)
      expect(fs.statSync(file).size).toBeLessThan(before.length)
    }
    expect(fs.readFileSync(original).equals(before)).toBe(true)
    // The original itself is never copied into the public store.
    expect(fs.existsSync(path.join(publicDir, 'car1_123.jpg'))).toBe(false)
  })

  test('never enlarges a small original', async () => {
    const original = path.join(privateDir, 'small.png')
    await sharp({
      create: { width: 200, height: 100, channels: 3, background: { r: 10, g: 20, b: 30 } },
    }).png().toFile(original)
    await generateCarImageDerivatives(original, publicDir, 'small.png')
    for (const width of CAR_IMAGE_DERIVATIVE_WIDTHS) {
      const metadata = await sharp(path.join(publicDir, carImageDerivativeFilename('small.png', width))).metadata()
      expect(metadata.width).toBe(200)
    }
  })

  test('corrupt original throws and writes no derivative', async () => {
    const original = path.join(privateDir, 'broken.jpg')
    fs.writeFileSync(original, 'not an image')
    await expect(generateCarImageDerivatives(original, publicDir, 'broken.jpg')).rejects.toThrow()
    expect(fs.existsSync(path.join(publicDir, 'broken_w640.webp'))).toBe(false)
  })

  test('stored paths cover private original, legacy public original and derivatives; traversal owns nothing', async () => {
    expect(carImageStoredPaths(publicDir, privateDir, 'car1_123.jpg')).toEqual([
      path.join(privateDir, 'car1_123.jpg'),
      path.join(publicDir, 'car1_123.jpg'),
      path.join(publicDir, 'car1_123_w320.webp'),
      path.join(publicDir, 'car1_123_w640.webp'),
      path.join(publicDir, 'car1_123_w1280.webp'),
    ])
    expect(carImageStoredPaths(publicDir, privateDir, '../secret.jpg')).toEqual([])
    expect(isCarImageDerivativeFilename('car1_123_w640.webp')).toBe(true)
    expect(isCarImageDerivativeFilename('car1_123.jpg')).toBe(false)

    await removeCarImageFiles(publicDir, privateDir, 'car1_123.jpg')
    expect(fs.existsSync(path.join(privateDir, 'car1_123.jpg'))).toBe(false)
    expect(fs.existsSync(path.join(publicDir, 'car1_123_w640.webp'))).toBe(false)
  })

  test('frontend srcset points at derivatives, original only as fallback', () => {
    const urls = carImageUrls('https://api.example.com/cdn/bookcars/cars', 'car1_123.jpg')
    expect(urls?.src).toBe('https://api.example.com/cdn/bookcars/cars/car1_123_w640.webp')
    expect(urls?.srcSet).toBe(
      'https://api.example.com/cdn/bookcars/cars/car1_123_w320.webp 320w, '
      + 'https://api.example.com/cdn/bookcars/cars/car1_123_w640.webp 640w, '
      + 'https://api.example.com/cdn/bookcars/cars/car1_123_w1280.webp 1280w',
    )
    expect(urls?.originalUrl).toBe('https://api.example.com/cdn/bookcars/cars/car1_123.jpg')
    expect(carImageUrls('https://api.example.com/cdn/bookcars/cars', '')).toBeUndefined()
  })

  test('upload/delete surfaces use private originals + derivatives; backfill is dry-run by default', () => {
    const controller = read('backend/src/controllers/carController.ts')
    expect(controller).toContain('generateCarImageDerivatives(newPath, carsDir, filename)')
    expect(controller).toContain('env.CDN_CARS_PRIVATE')
    expect(controller).not.toContain('await asyncFs.writeFile(path.join(env.CDN_CARS, filename), req.file.buffer)')
    expect(read('frontend/src/components/Car.tsx')).toContain('srcSet={urls?.srcSet}')
    expect(read('admin/src/components/CarMedia.tsx')).toContain('carImageUrls(env.CDN_CARS, image)')
    const backfill = read('backend/scripts/backfill-car-image-derivatives.mjs')
    expect(backfill).toContain("const apply = args.includes('--apply')")
    expect(backfill).toContain("mode: apply ? 'apply' : 'dry-run'")
    expect(backfill).toContain('const WIDTHS = [320, 640, 1280]')
  })
})

describe('R33 #2 immutable public CDN headers', () => {
  test('public media serves public, max-age=31536000, immutable + nosniff; dotfiles never served', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r33-cdn-'))
    try {
      fs.writeFileSync(path.join(dir, 'car_w640.webp'), 'webp-bytes')
      fs.writeFileSync(path.join(dir, '.hidden'), 'secret')
      const app = express()
      app.use('/cdn/bookcars/cars', publicCdnStatic(dir))
      app.use('/cdn', (req, res) => res.status(404).type('text/plain').send('Not found'))

      const ok = await appRequest(app).get('/cdn/bookcars/cars/car_w640.webp')
      expect(ok.status).toBe(200)
      expect(ok.headers['cache-control']).toBe(PUBLIC_CDN_CACHE_CONTROL)
      expect(ok.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(ok.headers['x-content-type-options']).toBe('nosniff')

      const dotfile = await appRequest(app).get('/cdn/bookcars/cars/.hidden')
      // dotfiles:'deny' falls through to the plain-text CDN 404;
      // the file content is never served.
      expect(dotfile.status).toBe(404)
      expect(dotfile.text).not.toContain('secret')

      const miss = await appRequest(app).get('/cdn/bookcars/cars/nope_w640.webp')
      expect(miss.status).toBe(404)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('app mounts only public stores through the immutable static; private originals unmounted', () => {
    const app = read('backend/src/app.ts')
    expect(app).toContain("app.use('/cdn/bookcars/cars', publicCdnStatic(env.CDN_CARS))")
    expect(app).toContain("app.use('/cdn/bookcars/users', publicCdnStatic(env.CDN_USERS))")
    expect(app).toContain("app.use('/cdn/bookcars/locations', publicCdnStatic(env.CDN_LOCATIONS))")
    expect(app).not.toContain('publicCdnStatic(env.CDN_CARS_PRIVATE)')
    expect(app).not.toContain('express.static(env.CDN_CARS)')
  })
})

describe('R33 #3 analytics env + privacy disclosure', () => {
  const langs = ['fr', 'ar', 'en', 'es'] as const

  test('defaults reproduce current prod: Histats on its hostnames, GA off', () => {
    const config = resolveAnalyticsConfig({})
    expect(config.histatsEnabled).toBe(true)
    expect(config.histatsCounterId).toBe('5069485')
    expect(config.histatsHostnames).toContain('gestionauto.ibnbatoutaweb.com')
    expect(config.googleAnalyticsEnabled).toBe(false)
    expect(config.providers).toEqual(['Histats'])
  })

  test('client copy disabled: nothing loads, disclosure says so in 4 languages', () => {
    const config = resolveAnalyticsConfig({
      VITE_BC_HISTATS_ENABLED: 'false',
      VITE_BC_HISTATS_COUNTER_ID: '',
      VITE_BC_HISTATS_HOSTNAMES: '',
      VITE_BC_GOOGLE_ANALYTICS_ENABLED: 'false',
      VITE_BC_GOOGLE_ANALYTICS_ID: '',
    })
    expect(config.providers).toEqual([])
    for (const lang of langs) {
      const sentence = analyticsPrivacySentence(lang, config)
      expect(sentence).not.toContain('Histats')
      expect(sentence).not.toContain('Google Analytics')
      expect(analyticsSharingFragment(lang, config)).toBe('')
      expect(analyticsCookieSentence(lang, config)).not.toContain('Histats')
    }
  })

  test('GA only: disclosed, Histats absent; placeholder id never enables GA', () => {
    const config = resolveAnalyticsConfig({
      VITE_BC_HISTATS_ENABLED: 'false',
      VITE_BC_GOOGLE_ANALYTICS_ENABLED: 'true',
      VITE_BC_GOOGLE_ANALYTICS_ID: 'G-ABC123XYZ',
    })
    expect(config.providers).toEqual(['Google Analytics'])
    for (const lang of langs) {
      expect(analyticsPrivacySentence(lang, config)).toContain('Google Analytics')
      expect(analyticsPrivacySentence(lang, config)).not.toContain('Histats')
      expect(analyticsCookieSentence(lang, config)).toContain('Google Analytics')
    }
    const placeholder = resolveAnalyticsConfig({
      VITE_BC_HISTATS_ENABLED: 'false',
      VITE_BC_GOOGLE_ANALYTICS_ENABLED: 'true',
      VITE_BC_GOOGLE_ANALYTICS_ID: 'G-XXXXXXXXXX',
    })
    expect(placeholder.googleAnalyticsEnabled).toBe(false)
    expect(placeholder.providers).toEqual([])
  })

  test('both providers: both named in every language; own Histats counter/hostnames honoured', () => {
    const config = resolveAnalyticsConfig({
      VITE_BC_HISTATS_ENABLED: 'true',
      VITE_BC_HISTATS_COUNTER_ID: '1234567',
      VITE_BC_HISTATS_HOSTNAMES: 'agency.example.com, www.agency.example.com',
      VITE_BC_GOOGLE_ANALYTICS_ENABLED: 'true',
      VITE_BC_GOOGLE_ANALYTICS_ID: 'G-ABC123XYZ',
    })
    expect(config.histatsCounterId).toBe('1234567')
    expect(config.histatsHostnames).toEqual(['agency.example.com', 'www.agency.example.com'])
    expect(config.providers).toEqual(['Histats', 'Google Analytics'])
    for (const lang of langs) {
      const sentence = analyticsPrivacySentence(lang, config)
      expect(sentence).toContain('Histats')
      expect(sentence).toContain('Google Analytics')
      expect(analyticsSharingFragment(lang, config)).toContain('Histats')
    }
  })

  test('blank counter or hostnames disables Histats even when enabled flag is true', () => {
    expect(resolveAnalyticsConfig({ VITE_BC_HISTATS_COUNTER_ID: '' }).histatsEnabled).toBe(false)
    expect(resolveAnalyticsConfig({ VITE_BC_HISTATS_HOSTNAMES: '' }).histatsEnabled).toBe(false)
    expect(resolveAnalyticsConfig({ VITE_BC_HISTATS_COUNTER_ID: 'not-a-number' }).histatsEnabled).toBe(false)
  })

  test('legal pages generate disclosure from config; no hardcoded provider claim remains', () => {
    const privacy = read('frontend/src/lang/privacy.ts')
    const cookie = read('frontend/src/lang/cookie-policy.ts')
    for (const lang of langs) {
      expect(privacy).toContain(`analyticsPrivacySentence('${lang}', env.ANALYTICS)`)
      expect(privacy).toContain(`analyticsSharingFragment('${lang}', env.ANALYTICS)`)
      expect(cookie).toContain(`analyticsCookieSentence('${lang}', env.ANALYTICS)`)
    }
    expect(privacy).not.toMatch(/par Histats|by Histats|con Histats|عبر Histats/)
    expect(cookie).not.toMatch(/utilisons Histats|we use Histats|utilizamos Histats|نستعمل Histats/)
    const histats = read('frontend/src/utils/histats.ts')
    expect(histats).toContain('env.ANALYTICS.histatsCounterId')
    expect(histats).not.toContain("const HISTATS_COUNTER_ID = '5069485'")
  })

  test('env forwarded end to end; provision pack ships analytics disabled with checklist step', async () => {
    for (const rel of ['frontend/Dockerfile', 'docker-compose.prod.yml']) {
      const text = read(rel)
      for (const name of [
        'VITE_BC_HISTATS_ENABLED',
        'VITE_BC_HISTATS_COUNTER_ID',
        'VITE_BC_HISTATS_HOSTNAMES',
        'VITE_BC_GOOGLE_ANALYTICS_ENABLED',
        'VITE_BC_GOOGLE_ANALYTICS_ID',
      ]) {
        expect(text).toContain(name)
      }
    }
    // @ts-expect-error - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const { env, checklist } = prov.buildProvisionFiles({
      slug: 'agency2',
      brand: 'Agency Two',
      domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma',
      email: 'contact@agency.example.co.ma',
      phone: '+212 6 00 00 00 00',
      city: 'Tanger',
      address: '1 Rue Exemple, 90000 Tanger, Maroc',
      logo: '/agency2-logo.png',
      banner: '/agency2-banner.jpg',
    }, { mongoPassword: 'fixture' })
    expect(env).toContain('VITE_BC_HISTATS_ENABLED=false')
    expect(env).toContain('VITE_BC_HISTATS_COUNTER_ID=')
    expect(env).toContain('VITE_BC_GOOGLE_ANALYTICS_ENABLED=false')
    expect(env).not.toContain('5069485')
    expect(checklist).toContain('Analytics call (R33)')
    expect(read('docs/provisioning-client.md')).toContain('VITE_BC_HISTATS_ENABLED')
  })
})
