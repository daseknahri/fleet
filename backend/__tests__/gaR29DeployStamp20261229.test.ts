import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { normalizeBakedCommit, readBakedCommit } from '../src/utils/buildCommit'

/**
 * GA Round 29 stamp lane (29 Dec 2026, base fd07bd24) - gap-hunt
 * #2: the deploy commit stamp was an env claim (runtime
 * BC_GIT_COMMIT won over the baked build arg, so an env edit +
 * restart of an old image reported the new head), and the
 * admin/frontend images were never stamped or verified, so a
 * partial build passed deploy-verify on the API alone.
 * Fix pinned here: bake-only backend stamp (.build-commit from the
 * GIT_COMMIT build arg, runtime env ignored), baked
 * /version.json in both SPA images, deploy-verify --deploy asserts
 * all three (missing/stale admin or frontend stamp FAILs), and
 * provision/compose parity on the single GIT_COMMIT build arg.
 * Pure + mock-server suite: no DB, no prod/eye, no secret values.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const runNode = (script: string, args: string[]) => new Promise<{ code: number, out: string }>((resolve) => {
  execFile(process.execPath, [script, ...args], { timeout: 60000 }, (error, stdout, stderr) => {
    resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: `${stdout}\n${stderr}` })
  })
})

describe('R29 bake-only backend stamp (runtime env cannot override)', () => {
  test('baked file wins over runtime env; missing/TODO stamp is unknown despite env', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r29-stamp-'))
    const stamp = path.join(dir, '.build-commit')
    const savedBc = process.env.BC_GIT_COMMIT
    const savedGit = process.env.GIT_COMMIT
    try {
      // Operator edits Coolify env to the new head and restarts the
      // OLD image: the baked stamp must still report the old head.
      process.env.BC_GIT_COMMIT = 'fffffff0000000'
      process.env.GIT_COMMIT = 'fffffff0000000'
      fs.writeFileSync(stamp, 'abc1234deadbeef\n')
      expect(await readBakedCommit(stamp)).toBe('abc1234deadbeef')
      // No baked stamp + runtime claim: unknown, never the claim.
      expect(await readBakedCommit(path.join(dir, 'missing'))).toBe('unknown')
      // Provision TODO placeholder baked by mistake: unknown.
      fs.writeFileSync(stamp, 'TODO-set-to-ga-deploy-head')
      expect(await readBakedCommit(stamp)).toBe('unknown')
      expect(normalizeBakedCommit(' ABC1234DEADBEEF ')).toBe('abc1234deadbeef')
      expect(normalizeBakedCommit('')).toBe('unknown')
      expect(normalizeBakedCommit('not a sha!')).toBe('unknown')
    } finally {
      if (savedBc === undefined) {
        delete process.env.BC_GIT_COMMIT
      } else {
        process.env.BC_GIT_COMMIT = savedBc
      }
      if (savedGit === undefined) {
        delete process.env.GIT_COMMIT
      } else {
        process.env.GIT_COMMIT = savedGit
      }
    }
  })

  test('health + Dockerfiles + compose carry no runtime stamp path', () => {
    const health = read('backend/src/routes/healthRoutes.ts')
    expect(health).toContain('readBakedCommit')
    expect(health).not.toContain('BC_GIT_COMMIT')
    const util = read('backend/src/utils/buildCommit.ts')
    expect(util).not.toContain('process.env')
    const backendDocker = read('backend/Dockerfile')
    expect(backendDocker).toContain('ARG GIT_COMMIT')
    expect(backendDocker).toContain('.build-commit')
    expect(backendDocker).not.toContain('ENV BC_GIT_COMMIT')
    for (const component of ['admin', 'frontend']) {
      const docker = read(`${component}/Dockerfile`)
      expect(docker).toContain('ARG GIT_COMMIT')
      expect(docker).toContain('build/version.json')
      expect(docker).toContain(`"component":"${component}"`)
      const nginx = read(`${component}/nginx.conf`)
      expect(nginx).toContain('location = /version.json')
      expect(nginx).toContain('try_files $uri =404;')
    }
    const compose = read('docker-compose.prod.yml')
    // One build arg per image (backend/admin/frontend), no runtime
    // forwarding line that could override the baked stamp.
    expect(compose.split('GIT_COMMIT: ${GIT_COMMIT:-}').length - 1).toBe(3)
    expect(compose).not.toContain('BC_GIT_COMMIT:')
    expect(compose).not.toContain('Runtime commit wins')
    const localCompose = read('docker-compose.yml')
    expect(localCompose.split('GIT_COMMIT: ${GIT_COMMIT:-}').length - 1).toBe(3)
    expect(read('.github/workflows/containerize.yml'))
      .toContain('--build-arg GIT_COMMIT=${{ github.sha }}')
  })

  test('provision emits GIT_COMMIT only and its gate asserts both SPA stamps', async () => {
    // Plain .mjs script, no type declarations.
    const prov = await import('../../scripts/provision-client.mjs')
    const { env, checklist } = prov.buildProvisionFiles({
      slug: 'agency2', brand: 'Agency Two', domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma', email: 'contact@agency.example.co.ma',
      phone: '+212 6 00 00 00 00', city: 'Tanger', address: '1 Rue Exemple, Tanger',
      logo: '/agency2-logo.png', banner: '/agency2-banner.jpg',
    }, { mongoPassword: 'fixture' })
    expect(env).toContain('GIT_COMMIT=TODO-set-to-ga-deploy-head')
    expect(env).not.toContain('\nBC_GIT_COMMIT=')
    expect(checklist).toContain('--admin-url https://admin.agency.example.co.ma')
    expect(checklist).toContain('--frontend-url https://agency.example.co.ma')
    expect(checklist).not.toContain('GIT_COMMIT/BC_GIT_COMMIT')
  })
})

const BRAND23 = [
  'VITE_BC_BRAND_ADDRESS', 'VITE_BC_BRAND_BANNER_SRC', 'VITE_BC_BRAND_CITY',
  'VITE_BC_BRAND_DESCRIPTION_FR', 'VITE_BC_BRAND_EMAIL',
  'VITE_BC_BRAND_EMPTY_FLEET_AR', 'VITE_BC_BRAND_EMPTY_FLEET_EN',
  'VITE_BC_BRAND_EMPTY_FLEET_ES', 'VITE_BC_BRAND_EMPTY_FLEET_FR',
  'VITE_BC_BRAND_FACEBOOK_HREF', 'VITE_BC_BRAND_LOGO_SRC',
  'VITE_BC_BRAND_MAPS_HREF', 'VITE_BC_BRAND_NAME',
  'VITE_BC_BRAND_OG_IMAGE_SRC', 'VITE_BC_BRAND_PHONE_DISPLAY',
  'VITE_BC_BRAND_PHONE_HREF', 'VITE_BC_BRAND_SITE_URL',
  'VITE_BC_BRAND_TAGLINE_EN', 'VITE_BC_BRAND_TAGLINE_FR',
  'VITE_BC_BRAND_TWITTER_DESCRIPTION_FR', 'VITE_BC_BRAND_WHATSAPP_HREF',
  'VITE_BC_BRAND_YOUTUBE_HREF', 'VITE_BC_BRAND_YOUTUBE_LABEL',
]

const goodHealth = () => ({
  status: 'ok', db: 'ok', redis: 'ok', indexes: 'ok',
  missingIndexes: [], missingPerfIndexes: [],
  version: '9.1.0', commit: 'abc1234deadbeef',
  mail: { state: 'ok', deliversToRealInboxes: true, catcherAcknowledged: false, warnings: [] },
  backup: { state: 'ok', lastAt: new Date(Date.now() - 3600000).toISOString(), ageHours: 1 },
  disk: {
    state: 'ok', minFreePct: 10, minFreeBytes: 1073741824,
    volumes: [{ label: 'cdn', state: 'ok', freeBytes: 50000000000, totalBytes: 100000000000, freePct: 50 }],
  },
})

type MockReply = { status: number, body: unknown }
const withServers = async (
  replies: { health: MockReply, admin: MockReply, frontend: MockReply },
  fn: (urls: { baseUrl: string, adminUrl: string, frontendUrl: string }) => Promise<void>,
) => {
  const servers: http.Server[] = []
  const start = async (reply: MockReply) => {
    const server = http.createServer((req, res) => {
      // R31: deploy-verify also asserts the generated frontend
      // robots/sitemap surface and that previous-client /zho-*
      // assets 404 - serve that shape (origin from the Host header).
      const origin = `http://${req.headers.host}`
      // R32: deploy-verify asserts the AutoRental JSON-LD in the
      // shell (name matches the env brand fixture, url = origin).
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end(`<!doctype html><html><head><link rel="alternate" hreflang="fr" href="${origin}/fr/" /><link rel="alternate" hreflang="en" href="${origin}/en/" /><link rel="alternate" hreflang="ar" href="${origin}/ar/" /><link rel="alternate" hreflang="es" href="${origin}/es/" /><link rel="alternate" hreflang="x-default" href="${origin}/fr/" /><script type="application/ld+json">{"@context":"https://schema.org","@type":"AutoRental","name":"fixture","url":"${origin}/"}</script></head><body></body></html>`)
        return
      }
      // R35: deploy-verify asserts both brand-templated manifests
      // (name carries the env brand fixture, icons present).
      if (req.url === '/manifest.json') {
        res.writeHead(200, { 'content-type': 'application/manifest+json' })
        res.end(JSON.stringify({ name: 'fixture', short_name: 'fixture', icons: [{ src: '/icon.png', sizes: '180x180', type: 'image/png' }] }))
        return
      }
      if (req.url === '/robots.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(`User-agent: *\nAllow: /\nDisallow: /checkout\n\nSitemap: ${origin}/sitemap.xml\n`)
        return
      }
      if (req.url === '/sitemap.xml') {
        res.writeHead(200, { 'content-type': 'application/xml' })
        res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n  <url><loc>${origin}/fr/</loc><xhtml:link rel="alternate" hreflang="ar" href="${origin}/ar/" /><xhtml:link rel="alternate" hreflang="x-default" href="${origin}/fr/" /></url>\n</urlset>\n`)
        return
      }
      // R31: fixed frontend nginx 404s /cdn (private CDN probe)
      // and previous-client /zho-* assets 404 on this storefront.
      if (req.url && (req.url.startsWith('/cdn/') || req.url.startsWith('/zho-'))) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
        return
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' })
      res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
    })
    servers.push(server)
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`
  }
  try {
    await fn({
      baseUrl: await start(replies.health),
      adminUrl: await start(replies.admin),
      frontendUrl: await start(replies.frontend),
    })
  } finally {
    servers.forEach((server) => server.close())
  }
}

const writeEnvFixtures = (dir: string, commitLines: string[]) => {
  const appEnv = path.join(dir, 'coolify-env.txt')
  fs.writeFileSync(appEnv, [
    ...BRAND23.map((key) => `${key}=fixture`),
    'BC_SUBSCRIPTION_PRICE_RULED=true',
    'BC_SUBSCRIPTION_SETUP_MAD=0',
    'BC_SUBSCRIPTION_MONTHLY_MAD=149',
    'BC_SMTP_HOST=fixture', 'BC_SMTP_PORT=587', 'BC_SMTP_USER=fixture',
    'BC_SMTP_PASS=fixture', 'BC_SMTP_FROM=fixture@example.co.ma',
    'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    ...commitLines,
    '',
  ].join('\n'))
  const backupEnv = path.join(dir, 'backup-job.env')
  fs.writeFileSync(backupEnv, [
    'BC_BACKUP_DIR=/backups',
    'BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars',
    'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    '',
  ].join('\n'))
  return { appEnv, backupEnv }
}

const goodReplies = (): { health: MockReply, admin: MockReply, frontend: MockReply } => ({
  health: { status: 200, body: goodHealth() },
  admin: { status: 200, body: { commit: 'abc1234deadbeef', component: 'admin' } },
  frontend: { status: 200, body: { commit: 'abc1234deadbeef', component: 'frontend' } },
})

describe('R29 deploy-verify asserts all three baked stamps (partial build fails)', () => {
  test('backend + admin + frontend at the expected head passes --deploy', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r29-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, ['GIT_COMMIT=abc1234deadbeef'])
    await withServers(goodReplies(), async ({ baseUrl, adminUrl, frontendUrl }) => {
      const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
        '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
        '--admin-url', adminUrl, '--frontend-url', frontendUrl,
        '--env-file', appEnv, '--backup-env-file', backupEnv,
      ])
      expect(run.out).toContain('PASS commit')
      expect(run.out).toContain('PASS admin.commit')
      expect(run.out).toContain('PASS frontend.commit')
      expect(run.out).toContain('PASS frontend.privateCdn')
    expect(run.out).toContain('PASS frontend.robots')
      expect(run.out).toContain('PASS frontend.sitemap')
    expect(run.out).toContain('PASS frontend.jsonLd')
      expect(run.out).toContain('PASS frontend.brand-assets')
      expect(run.out).toContain('PASS env.commit')
      expect(run.code).toBe(0)
    })
  }, 30000)

  test('missing admin/frontend URLs under --deploy fail (partial build not proven)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r29-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, ['GIT_COMMIT=abc1234deadbeef'])
    await withServers(goodReplies(), async ({ baseUrl }) => {
      const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
        '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
        '--env-file', appEnv, '--backup-env-file', backupEnv,
      ])
      expect(run.out).toContain('PASS commit')
      expect(run.out).toContain('FAIL admin.commit')
      expect(run.out).toContain('FAIL frontend.commit')
      expect(run.code).toBe(1)
    })
  }, 30000)

  test('missing frontend stamp (404) and stale admin stamp (wrong SHA) fail by name', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r29-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, ['GIT_COMMIT=abc1234deadbeef'])
    const replies = goodReplies()
    replies.admin = { status: 200, body: { commit: '0000000dead000', component: 'admin' } }
    replies.frontend = { status: 404, body: 'not found' }
    await withServers(replies, async ({ baseUrl, adminUrl, frontendUrl }) => {
      const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
        '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
        '--admin-url', adminUrl, '--frontend-url', frontendUrl,
        '--env-file', appEnv, '--backup-env-file', backupEnv,
      ])
      expect(run.out).toContain('FAIL admin.commit')
      expect(run.out).toContain('FAIL frontend.commit')
      expect(run.code).toBe(1)
    })
  }, 30000)

  test('runtime BC_GIT_COMMIT in env file stamps nothing; missing GIT_COMMIT fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r29-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, ['BC_GIT_COMMIT=abc1234deadbeef'])
    await withServers(goodReplies(), async ({ baseUrl, adminUrl, frontendUrl }) => {
      const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
        '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
        '--admin-url', adminUrl, '--frontend-url', frontendUrl,
        '--env-file', appEnv, '--backup-env-file', backupEnv,
      ])
      expect(run.out).toContain('FAIL env.commit')
      expect(run.out).toContain('WARN env.commit.runtimeIgnored')
      expect(run.code).toBe(1)
    })
  }, 30000)
})
