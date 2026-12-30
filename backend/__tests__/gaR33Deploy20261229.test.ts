import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as feReporting from '../../frontend/src/utils/errorReportingCore'
import * as adminReporting from '../../admin/src/utils/errorReportingCore'
import {
  STOREFRONT_LANGUAGES,
  buildHreflangLinkTags,
  buildRobotsTxt,
  buildSitemapXml,
  hreflangAlternates,
  isSitemapPath,
  languageFromPathname,
  localizedPath,
  stripLanguagePrefix,
} from '../../frontend/src/config/seoCore'

/**
 * GA R33 deploy lane (30 Dec 2026, base 8be36d86) - gap-hunt
 * #5 (no frontend/admin error reporting), #6 (no language
 * routes/hreflang), #7 (no rollback procedure):
 *  - #5 DSN-env error reporting in both SPAs, dark by default:
 *    no/invalid/placeholder DSN = no handlers, no network;
 *    enabled = one scrubbed Sentry envelope (surface/route
 *    tags, token paths + query + email redacted)
 *  - #6 /fr /en /ar /es public routes, reciprocal hreflang in
 *    sitemap + shell, canonical per language, robots disallows
 *    prefixed auth/checkout, unprefixed links keep working
 *  - #7 compose images tagged per deploy head (per-stack
 *    prefix), scripts/rollback.mjs retain/plan/prune-plan/drill
 *    dry-run plans with no build/down/volume step, runbook
 * Pure suite: cores + rollback plan builders imported directly,
 * surfaces pinned by source reads. Targeted Jest/tsc/vite/compose
 * renders are the round's checks, recorded in the round record.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const DSN = 'https://abc123publickey@o0.ingest.sentry.io/4501234567'

describe('R33 #5 error reporting core (both SPAs, identical)', () => {
  for (const [name, core] of [['frontend', feReporting], ['admin', adminReporting]] as const) {
    test(`${name}: DSN parse - valid only, placeholder/malformed dark`, () => {
      const parsed = core.parseSentryDsn(DSN)
      expect(parsed?.endpoint).toBe('https://o0.ingest.sentry.io/api/4501234567/envelope/')
      expect(parsed?.publicKey).toBe('abc123publickey')
      for (const bad of ['', '  ', undefined, null, 'REPLACE_IN_COOLIFY_ENV',
        'https://your_dsn@o0.ingest.sentry.io/your_project_id',
        'not-a-url', 'ftp://key@host/123', 'https://@host/123',
        'https://key@host/abc']) {
        expect(core.parseSentryDsn(bad as string)).toBeNull()
      }
    })

    test(`${name}: scrubbing drops query/hash and redacts tokens/email`, () => {
      expect(core.scrubErrorUrl('https://agency.example.com/sign/SECRETTOKEN123?x=1#y'))
        .toBe('https://agency.example.com/sign/[redacted]')
      expect(core.scrubErrorUrl('https://agency.example.com/ar/search?from=2026-01-01&guest=tok'))
        .toBe('https://agency.example.com/ar/search')
      const text = core.scrubErrorText(
        'boom for owner@agency.example.com Bearer abc.def token=supersecretvalue at /inspect/TOK123',
      )
      expect(text).not.toContain('owner@agency.example.com')
      expect(text).not.toContain('supersecretvalue')
      expect(text).not.toContain('TOK123')
      expect(text).toContain('[email]')
    })

    test(`${name}: no DSN = no-op reporter, fetch never called, no handlers`, async () => {
      let calls = 0
      const fetchFn = async () => {
 calls += 1
}
      for (const dsn of ['', undefined, 'REPLACE_IN_COOLIFY_ENV', 'garbage']) {
        const reporter = core.createErrorReporter({
          dsn, surface: name, fetchFn, getUrl: () => 'https://agency.example.com/search',
        })
        expect(reporter.enabled).toBe(false)
        await expect(reporter.capture(new Error('crash'))).resolves.toBe(false)
        let added = 0
        const uninstall = core.installGlobalErrorHandlers(reporter, {
          addEventListener: () => {
 added += 1
},
          removeEventListener: () => undefined,
        })
        expect(added).toBe(0)
        uninstall()
      }
      expect(calls).toBe(0)
    })

    test(`${name}: DSN set = one scrubbed envelope with surface/route`, async () => {
      const seen: Array<{ url: string, init: Record<string, unknown> }> = []
      const reporter = core.createErrorReporter({
        dsn: DSN,
        surface: name,
        fetchFn: async (url, init) => {
 seen.push({ url, init: init as Record<string, unknown> })
},
        getUrl: () => 'https://agency.example.com/sign/SECRETTOKEN123?email=owner@agency.example.com',
      })
      expect(reporter.enabled).toBe(true)
      await expect(reporter.capture(
        new Error('checkout crashed for owner@agency.example.com'),
        'at Checkout (token=supersecretvalue)',
      )).resolves.toBe(true)
      expect(seen).toHaveLength(1)
      expect(seen[0].url).toBe('https://o0.ingest.sentry.io/api/4501234567/envelope/')
      const body = String(seen[0].init.body)
      expect(body).not.toContain('SECRETTOKEN123')
      expect(body).not.toContain('owner@agency.example.com')
      expect(body).not.toContain('supersecretvalue')
      const event = JSON.parse(body.split('\n')[2])
      expect(event.tags.surface).toBe(name)
      expect(event.tags.route).toBe('/sign/[redacted]')
      expect(event.request.url).toBe('https://agency.example.com/sign/[redacted]')
      expect(event.exception.values[0].value).toContain('[email]')
      expect(String((seen[0].init.headers as Record<string, string>)['X-Sentry-Auth']))
        .toContain('sentry_key=abc123publickey')
    })

    test(`${name}: enabled handlers install/uninstall; cap stops a crash loop`, async () => {
      let calls = 0
      const reporter = core.createErrorReporter({
        dsn: DSN, surface: name, maxEvents: 2,
        fetchFn: async () => {
 calls += 1
},
        getUrl: () => 'https://agency.example.com/',
      })
      const listeners = new Map<string, unknown>()
      const uninstall = core.installGlobalErrorHandlers(reporter, {
        addEventListener: (type, listener) => {
 listeners.set(type, listener)
},
        removeEventListener: (type) => {
 listeners.delete(type)
},
      })
      expect([...listeners.keys()].sort()).toEqual(['error', 'unhandledrejection'])
      uninstall()
      expect(listeners.size).toBe(0)
      await reporter.capture(new Error('one'))
      await reporter.capture(new Error('two'))
      await expect(reporter.capture(new Error('three'))).resolves.toBe(false)
      expect(calls).toBe(2)
    })
  }

  test('wiring: env DSN per surface, ErrorBoundary + main init, dark provision', async () => {
    expect(read('frontend/src/config/env.config.ts')).toContain('VITE_BC_SENTRY_DSN_FRONTEND')
    expect(read('admin/src/config/env.config.ts')).toContain('VITE_BC_SENTRY_DSN_ADMIN')
    for (const app of ['frontend', 'admin']) {
      expect(read(`${app}/src/components/ErrorBoundary.tsx`)).toContain('captureError(error')
      expect(read(`${app}/src/components/ErrorBoundary.tsx`))
        .not.toContain('You can log the error to an external service here')
      expect(read(`${app}/src/main.tsx`)).toContain('initErrorReporting()')
      expect(read(`${app}/Dockerfile`)).toContain(`ARG VITE_BC_SENTRY_DSN_${app.toUpperCase()}=`)
      expect(read(`${app}/.env.example`)).toContain(`VITE_BC_SENTRY_DSN_${app.toUpperCase()}=`)
      expect(read(`${app}/.env.docker`)).toContain(`VITE_BC_SENTRY_DSN_${app.toUpperCase()}=`)
    }
    const compose = read('docker-compose.prod.yml')
    expect(compose).toContain('VITE_BC_SENTRY_DSN_FRONTEND: ${VITE_BC_SENTRY_DSN_FRONTEND:-}')
    expect(compose).toContain('VITE_BC_SENTRY_DSN_ADMIN: ${VITE_BC_SENTRY_DSN_ADMIN:-}')
    // @ts-expect-error - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const { env, checklist } = prov.buildProvisionFiles({
      slug: 'agency2', brand: 'Agency Two', domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma',
    }, { mongoPassword: 'fixture' })
    expect(env).toContain('\nVITE_BC_SENTRY_DSN_FRONTEND=\n')
    expect(env).toContain('\nVITE_BC_SENTRY_DSN_ADMIN=\n')
    expect(checklist).toContain('ship empty = dark')
  })
})

describe('R33 #6 language routes + hreflang', () => {
  test('prefix helpers: parse, strip, localize, sitemap membership', () => {
    expect(STOREFRONT_LANGUAGES).toEqual(['fr', 'en', 'ar', 'es'])
    expect(languageFromPathname('/ar/search')).toBe('ar')
    expect(languageFromPathname('/search')).toBeNull()
    expect(languageFromPathname('/sign/abc')).toBeNull()
    expect(stripLanguagePrefix('/ar/search')).toEqual({ language: 'ar', path: '/search' })
    expect(stripLanguagePrefix('/fr')).toEqual({ language: 'fr', path: '/' })
    expect(stripLanguagePrefix('/search')).toEqual({ language: null, path: '/search' })
    expect(localizedPath('/search', 'ar')).toBe('/ar/search')
    expect(localizedPath('/', 'fr')).toBe('/fr/')
    expect(localizedPath('/en/contact', 'es')).toBe('/es/contact')
    expect(isSitemapPath('/ar/search')).toBe(true)
    expect(isSitemapPath('/checkout')).toBe(false)
    expect(isSitemapPath('/fr/checkout')).toBe(false)
  })

  test('hreflang alternates are reciprocal with fr x-default', () => {
    const alternates = hreflangAlternates('https://agency.example.com/', '/search')
    expect(alternates).toEqual([
      { hreflang: 'fr', href: 'https://agency.example.com/fr/search' },
      { hreflang: 'en', href: 'https://agency.example.com/en/search' },
      { hreflang: 'ar', href: 'https://agency.example.com/ar/search' },
      { hreflang: 'es', href: 'https://agency.example.com/es/search' },
      { hreflang: 'x-default', href: 'https://agency.example.com/fr/search' },
    ])
    expect(hreflangAlternates('', '/search')).toEqual([])
    const tags = buildHreflangLinkTags('https://agency.example.com', '/', true)
    expect(tags).toContain('<link rel="alternate" hreflang="ar" href="https://agency.example.com/ar/" />')
    expect(tags).toContain('hreflang="x-default"')
    expect(buildHreflangLinkTags('https://agency.example.com', '/', false)).toBe('')
  })

  test('sitemap: every public page per language, full alternate set, no auth', () => {
    const sitemap = buildSitemapXml('https://agency.example.com')
    expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"')
    expect(sitemap.match(/<url>/g)).toHaveLength(40) // 10 pages x 4 languages
    expect(sitemap).toContain('<loc>https://agency.example.com/ar/search</loc>')
    expect(sitemap).toContain('<xhtml:link rel="alternate" hreflang="fr" href="https://agency.example.com/fr/search" />')
    expect(sitemap).not.toMatch(/<loc>[^<]*\/(checkout|sign-in|bookings|sign\/|inspect\/)/)
    expect(sitemap).not.toContain('<loc>https://agency.example.com/search</loc>')
  })

  test('robots disallows prefixed auth/checkout too', () => {
    const robots = buildRobotsTxt('https://agency.example.com', true)
    expect(robots).toContain('Disallow: /checkout')
    expect(robots).toContain('Disallow: /fr/checkout')
    expect(robots).toContain('Disallow: /ar/sign-in')
    expect(robots).toContain('Disallow: /es/sign/')
    expect(robots).toContain('Sitemap: https://agency.example.com/sitemap.xml')
  })

  test('routing/boot/shell wiring pins', () => {
    const app = read('frontend/src/App.tsx')
    expect(app).toContain('STOREFRONT_LANGUAGES.map')
    expect(app).toContain('children: appChildren')
    expect(app).toContain('syncSeoLinks(location.pathname)')
    // Token routes stay unprefixed.
    expect(app).toContain("{ path: '/sign/:token'")
    expect(read('frontend/src/main.tsx'))
      .toContain('languageFromPathname(window.location.pathname)')
    expect(read('frontend/src/components/Header.tsx')).toContain('refreshPage(code)')
    expect(read('frontend/vite.config.ts')).toContain('buildHreflangLinkTags')
    expect(read('frontend/index.html')).toContain('BRAND_HREFLANG_LINKS')
    const verify = read('scripts/deploy-verify.mjs')
    expect(verify).toContain('frontend.hreflang')
    expect(verify).toContain('hreflang="x-default"')
  })
})

describe('R33 #7 rollback retention', () => {
  const loadRollback = async () => {
    // @ts-expect-error - plain .mjs script, no type declarations
    return import('../../scripts/rollback.mjs')
  }

  test('rollback plan: inspect retained images, restart --no-build, nothing destructive', async () => {
    const rb = await loadRollback()
    const plan = rb.buildRollbackPlan({ prefix: 'ga-agency2', to: 'abc1234deadbeef' })
    const commands = plan.steps.map((step: { command: string[] }) => step.command.join(' '))
    expect(commands).toContain('docker image inspect ga-agency2-backend:abc1234deadbeef')
    expect(commands).toContain('docker image inspect ga-agency2-admin:abc1234deadbeef')
    expect(commands).toContain('docker image inspect ga-agency2-frontend:abc1234deadbeef')
    const up = commands.find((command: string) => command.includes('compose'))
    expect(up).toContain('up -d --no-build bc-backend bc-admin bc-frontend')
    expect(plan.env).toEqual({
      GA_IMAGE_PREFIX: 'ga-agency2',
      GA_IMAGE_TAG: 'abc1234deadbeef',
      GIT_COMMIT: 'abc1234deadbeef',
    })
    const all = commands.join('\n')
    expect(all).not.toMatch(/\bdown\b|--build|volume|prune|rm\b/)
    expect(plan.verify.join('\n')).toContain('--expect-commit abc1234deadbeef')
    expect(plan.caveats.join('\n')).toMatch(/forward-only/i)
  })

  test('floating tags and bad prefixes are refused as targets', async () => {
    const rb = await loadRollback()
    expect(() => rb.buildRollbackPlan({ to: 'latest' })).toThrow(/floating/)
    expect(() => rb.buildRollbackPlan({ to: '' })).toThrow(/missing/)
    expect(() => rb.buildRollbackPlan({ prefix: 'Bad Prefix', to: 'abc1234' })).toThrow(/prefix/)
    expect(() => rb.buildDrillPlan({ from: 'abc1234', to: 'abc1234' })).toThrow(/differ/)
  })

  test('retain aliases previous; prune-plan keeps current+previous; drill is build-free', async () => {
    const rb = await loadRollback()
    const retain = rb.buildRetainPlan({ prefix: 'ga-agency2', tag: 'abc1234' })
    const retainCommands = retain.steps.map((s: { command: string[] }) => s.command.join(' '))
    expect(retainCommands).toContain('docker image tag ga-agency2-backend:abc1234 ga-agency2-backend:previous')
    const prune = rb.buildPrunePlan({
      prefix: 'ga-agency2',
      keep: ['newhead1', 'abc1234'],
      existingTags: [
        'ga-agency2-backend:newhead1', 'ga-agency2-backend:abc1234',
        'ga-agency2-backend:oldhead9', 'ga-agency2-admin:oldhead9',
        'ga-agency2-frontend:previous', 'other-backend:oldhead9',
      ],
    })
    expect(prune.remove).toEqual(['ga-agency2-admin:oldhead9', 'ga-agency2-backend:oldhead9'])
    const drill = rb.buildDrillPlan({ prefix: 'ga-agency2', from: 'newhead1', to: 'abc1234' })
    expect(drill.sequence.join('\n')).toContain('rollback')
    expect(rb.formatPlan(drill)).toContain('ROLLBACK DRILL (dry-run)')
    expect(rb.formatPlan(drill)).not.toContain('up -d --build bc-backend bc-admin bc-frontend\n# verify')
  })

  test('compose/provision/runbook parity', async () => {
    const compose = read('docker-compose.prod.yml')
    for (const service of ['backend', 'admin', 'frontend']) {
      expect(compose).toContain(
        `image: \${GA_IMAGE_PREFIX:-gestionauto}-${service}:\${GA_IMAGE_TAG:-latest}`,
      )
    }
    // @ts-expect-error - plain .mjs script, no type declarations
    const prov = await import('../../scripts/provision-client.mjs')
    const { env, checklist } = prov.buildProvisionFiles({
      slug: 'agency2', brand: 'Agency Two', domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma',
    }, { mongoPassword: 'fixture' })
    expect(env).toContain('GA_IMAGE_PREFIX=ga-agency2')
    expect(env).toContain('GA_IMAGE_TAG=latest')
    expect(env).toContain('VITE_BC_DEFAULT_LANGUAGE=fr')
    expect(checklist).toContain('Rollback retention (R33)')
    expect(checklist).toContain('Language routes (R33)')
    const runbook = read('docs/rollback-runbook.md')
    expect(runbook).toContain('scripts/rollback.mjs plan --to')
    expect(runbook).toMatch(/forward-only/i)
    expect(runbook).toContain('--no-build')
  })
})
