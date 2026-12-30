import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { collectDiskHealth, evaluateDiskHealth } from '../src/utils/diskHealth'

/**
 * GA Round 28 ops lane (29 Dec 2026, base 58b30142) - gap-hunt
 * #3 deploy-verify not in repo, #4 stale .backup.lock bricks
 * backups, #5 /health has no disk signal + backup has no
 * free-space precheck.
 * Pure + spawn-against-temp-dirs suite: mock health server, mock
 * statfs, planted lock files. No DB, no prod/eye, no secret values
 * (env fixtures carry dummy non-secret values, names asserted).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const runNode = (script: string, args: string[], env: Record<string, string | undefined> = {}) => new Promise<{ code: number, out: string }>((resolve) => {
  execFile(process.execPath, [script, ...args], { env: { ...process.env, ...env }, timeout: 60000 }, (error, stdout, stderr) => {
    resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: `${stdout}\n${stderr}` })
  })
})

describe('R28 #3 deploy-verify lives in the repo, checklist names its real path', () => {
  test('scripts/deploy-verify.mjs exists, --help runs, provision checklist pins the path', async () => {
    expect(fs.existsSync(path.join(root, 'scripts/deploy-verify.mjs'))).toBe(true)
    const help = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), ['--help'])
    expect(help.code).toBe(0)
    expect(help.out).toContain('node scripts/deploy-verify.mjs')
    const prov = await import('../../scripts/provision-client.mjs')
    const { checklist } = prov.buildProvisionFiles({
      slug: 'agency2', brand: 'Agency Two', domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma', email: 'contact@agency.example.co.ma',
      phone: '+212 6 00 00 00 00', city: 'Tanger', address: '1 Rue Exemple, Tanger',
      logo: '/agency2-logo.png', banner: '/agency2-banner.jpg',
    }, { mongoPassword: 'fixture' })
    expect(checklist).toContain('node scripts/deploy-verify.mjs --base-url https://api.agency.example.co.ma --deploy')
    expect(checklist).toContain('--backup-env-file')
    expect(checklist).toContain('node scripts/backup.mjs --preflight')
    const verify = read('scripts/deploy-verify.mjs')
    expect(verify).toContain('disk.state')
    expect(verify).toContain('env.backupCdn')
    expect(verify).toContain('BC_SMTP_HOST')
    expect(read('package.json')).toContain('"deploy-verify": "node scripts/deploy-verify.mjs"')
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

const withHealthServer = async (body: unknown, fn: (baseUrl: string) => Promise<void>) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address() as { port: number }
    await fn(`http://127.0.0.1:${address.port}`)
  } finally {
    server.close()
  }
}

// R29: --deploy also asserts the baked admin/frontend
// /version.json stamps, so the mock deploy needs both origins.
const withVersionServers = async (fn: (adminUrl: string, frontendUrl: string) => Promise<void>) => {
  const servers: http.Server[] = []
  const start = async (component: string) => {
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
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ commit: 'abc1234deadbeef', component }))
    })
    servers.push(server)
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`
  }
  try {
    await fn(await start('admin'), await start('frontend'))
  } finally {
    servers.forEach((server) => server.close())
  }
}

const writeEnvFixtures = (dir: string, backupEnvLines: string[]) => {
  const appEnv = path.join(dir, 'coolify-env.txt')
  fs.writeFileSync(appEnv, [
    ...BRAND23.map((key) => `${key}=fixture`),
    'BC_SUBSCRIPTION_PRICE_RULED=true',
    'BC_SUBSCRIPTION_SETUP_MAD=0',
    'BC_SUBSCRIPTION_MONTHLY_MAD=149',
    'BC_SMTP_HOST=fixture', 'BC_SMTP_PORT=587', 'BC_SMTP_USER=fixture',
    'BC_SMTP_PASS=fixture', 'BC_SMTP_FROM=fixture@example.co.ma',
    'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    'GIT_COMMIT=abc1234deadbeef',
    '',
  ].join('\n'))
  const backupEnv = path.join(dir, 'backup-job.env')
  fs.writeFileSync(backupEnv, `${backupEnvLines.join('\n')}\n`)
  return { appEnv, backupEnv }
}

describe('R28 deploy-verify against mock /health (disk + backup CDN)', () => {
  test('good health + BC_SMTP env + backup CDN env passes --deploy', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r28-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, [
      'BC_BACKUP_DIR=/backups',
      'BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars',
      'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    ])
    await withHealthServer(goodHealth(), async (baseUrl) => {
      await withVersionServers(async (adminUrl, frontendUrl) => {
        const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
          '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
          '--admin-url', adminUrl, '--frontend-url', frontendUrl,
          '--env-file', appEnv, '--backup-env-file', backupEnv,
        ])
        expect(run.out).toContain('PASS disk.state')
        expect(run.out).toContain('PASS admin.commit')
        expect(run.out).toContain('PASS frontend.commit')
        expect(run.out).toContain('PASS frontend.privateCdn')
    expect(run.out).toContain('PASS frontend.robots')
        expect(run.out).toContain('PASS frontend.sitemap')
    expect(run.out).toContain('PASS frontend.jsonLd')
        expect(run.out).toContain('PASS frontend.brand-assets')
        expect(run.out).toContain('PASS env.backupCdn')
        expect(run.out).toContain('PASS env.mail')
        expect(run.code).toBe(0)
      })
    })
  }, 30000)

  test('disk low fails the gate even though HTTP is 200; absent disk (old build) fails too', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r28-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, [
      'BC_BACKUP_DIR=/backups',
      'BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars',
      'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    ])
    const low = goodHealth()
    low.disk = {
      state: 'low', minFreePct: 10, minFreeBytes: 1073741824,
      volumes: [{ label: 'cdn', state: 'low', freeBytes: 1000000000, totalBytes: 100000000000, freePct: 1 }],
    }
    await withHealthServer(low, async (baseUrl) => {
      await withVersionServers(async (adminUrl, frontendUrl) => {
        const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
          '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
          '--admin-url', adminUrl, '--frontend-url', frontendUrl,
          '--env-file', appEnv, '--backup-env-file', backupEnv,
        ])
        expect(run.out).toContain('PASS http.status')
        expect(run.out).toContain('FAIL disk.state')
        expect(run.code).toBe(1)
      })
    })
    const old = goodHealth() as Record<string, unknown>
    delete old.disk
    await withHealthServer(old, async (baseUrl) => {
      const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), ['--base-url', baseUrl])
      expect(run.out).toContain('FAIL disk.state')
      expect(run.code).toBe(1)
    })
  }, 30000)

  test('backup-job env without BC_BACKUP_CDN_DIR fails loud (R27)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r28-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, [
      'BC_BACKUP_DIR=/backups',
      'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    ])
    await withHealthServer(goodHealth(), async (baseUrl) => {
      await withVersionServers(async (adminUrl, frontendUrl) => {
        const run = await runNode(path.join(root, 'scripts/deploy-verify.mjs'), [
          '--base-url', baseUrl, '--deploy', '--expect-commit', 'abc1234',
          '--admin-url', adminUrl, '--frontend-url', frontendUrl,
          '--env-file', appEnv, '--backup-env-file', backupEnv,
        ])
        expect(run.out).toContain('FAIL env.backupCdn')
        expect(run.code).toBe(1)
      })
    })
  }, 30000)
})

describe('R28 #5 disk health evaluation (mock statfs)', () => {
  test('low by pct, low by bytes, unknown on failure, ok when roomy', () => {
    const gib = 1024 * 1024 * 1024
    expect(evaluateDiskHealth([{ label: 'cdn', freeBytes: 50 * gib, totalBytes: 100 * gib }]).state).toBe('ok')
    const lowPct = evaluateDiskHealth([{ label: 'cdn', freeBytes: 5 * gib, totalBytes: 100 * gib }])
    expect(lowPct.state).toBe('low')
    expect(lowPct.volumes[0].freePct).toBe(5)
    // Plenty of pct on a tiny volume still warns under the 1 GiB floor.
    expect(evaluateDiskHealth([{ label: 'logs', freeBytes: gib / 2, totalBytes: gib }]).state).toBe('low')
    expect(evaluateDiskHealth([{ label: 'cdn', freeBytes: null, totalBytes: null }]).state).toBe('unknown')
    expect(evaluateDiskHealth([]).state).toBe('unknown')
    // Any low volume wins over unknown siblings.
    expect(evaluateDiskHealth([
      { label: 'cdn', freeBytes: null, totalBytes: null },
      { label: 'logs', freeBytes: gib / 2, totalBytes: 100 * gib },
    ]).state).toBe('low')
  })

  test('collectDiskHealth mocks statfs, dedupes paths, never throws', async () => {
    const gib = 1024 * 1024 * 1024
    const low = await collectDiskHealth(
      [{ label: 'cdn', path: '/cdn' }, { label: 'logs', path: '/cdn' }],
      {},
      async () => ({ bsize: 4096, blocks: (100 * gib) / 4096, bavail: (2 * gib) / 4096 }),
    )
    expect(low.state).toBe('low')
    expect(low.volumes).toHaveLength(1)
    const unknown = await collectDiskHealth(
      [{ label: 'cdn', path: '/missing' }],
      {},
      async () => {
        throw new Error('ENOENT')
      },
    )
    expect(unknown.state).toBe('unknown')
    expect(unknown.volumes[0]).toMatchObject({ label: 'cdn', state: 'unknown', freeBytes: null })
  })

  test('/health wires disk without flipping HTTP status', () => {
    const health = read('backend/src/routes/healthRoutes.ts')
    expect(health).toContain('collectDiskHealth')
    expect(health).toContain('disk: await collectDiskHealth')
    // The ok/503 decision stays db+redis+indexes only.
    expect(health).toContain("const ok = dbOk && redisState !== 'error' && indexes !== 'missing'")
  })
})

describe('R28 #4/#5 backup lock + free-space decisions (pure lib)', () => {
  test('stale by age, stale by dead same-host pid, live otherwise', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    const now = new Date('2026-12-29T12:00:00Z')
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600000).toISOString()
    // Old lock from any host: takeover.
    expect(lib.evaluateBackupLock({
      content: `4242 ${hoursAgo(7)} other-host`, now, hostname: 'this-host', pidAlive: true,
    }).state).toBe('stale')
    // Fresh lock, same host, dead pid: takeover.
    expect(lib.evaluateBackupLock({
      content: `4242 ${hoursAgo(0.1)} this-host`, now, hostname: 'this-host', pidAlive: false,
    }).state).toBe('stale')
    // Fresh lock, same host, live pid: refuse.
    expect(lib.evaluateBackupLock({
      content: `4242 ${hoursAgo(0.1)} this-host`, now, hostname: 'this-host', pidAlive: true,
    }).state).toBe('live')
    // Fresh lock, other host, pid dead LOCALLY: still live (pid
    // means nothing across hosts; age alone judges it).
    expect(lib.evaluateBackupLock({
      content: `4242 ${hoursAgo(0.1)} other-host`, now, hostname: 'this-host', pidAlive: false,
    }).state).toBe('live')
    // Fresh unparsable lock: refuse; old unparsable (mtime): takeover.
    expect(lib.evaluateBackupLock({
      content: 'garbage', mtimeMs: now.getTime() - 60000, now, hostname: 'this-host',
    }).state).toBe('live')
    expect(lib.evaluateBackupLock({
      content: 'garbage', mtimeMs: now.getTime() - 7 * 3600000, now, hostname: 'this-host',
    }).state).toBe('stale')
  })

  test('free-space precheck: floor, estimate x factor, unknown fails closed', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    const gib = 1024 * 1024 * 1024
    expect(lib.evaluateFreeSpace({ freeBytes: 5 * gib, estimateBytes: gib }).ok).toBe(true)
    expect(lib.evaluateFreeSpace({ freeBytes: gib / 2, estimateBytes: 0 }).ok).toBe(false)
    const factored = lib.evaluateFreeSpace({ freeBytes: 3 * gib, estimateBytes: 2 * gib })
    expect(factored.ok).toBe(false)
    expect(factored.requiredBytes).toBe(4 * gib)
    expect(lib.evaluateFreeSpace({ freeBytes: null, estimateBytes: 0 }).ok).toBe(false)
  })
})

describe('R28 backup --preflight spawn (lock stale vs live, disk low)', () => {
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r28-backup-'))
    const backupDir = path.join(dir, 'backups')
    const cdnDir = path.join(dir, 'cdn')
    fs.mkdirSync(backupDir, { recursive: true })
    fs.mkdirSync(cdnDir, { recursive: true })
    const env: Record<string, string | undefined> = {
      BC_DB_URI: 'mongodb://127.0.0.1:27017/bookcars',
      BC_BACKUP_DIR: backupDir,
      BC_BACKUP_CDN_DIR: cdnDir,
      BC_BACKUP_STAMP_FILE: path.join(dir, 'stamp.txt'),
      BC_BACKUP_MIN_FREE_BYTES: '1',
    }
    return { dir, backupDir, cdnDir, env }
  }
  const preflight = (env: Record<string, string | undefined>) => runNode(path.join(root, 'scripts/backup.mjs'), ['--preflight'], env)

  test('clean preflight passes, stamps nothing, leaves no lock', async () => {
    const { dir, backupDir, env } = setup()
    const run = await preflight(env)
    expect(run.out).toContain('preflight ok')
    expect(run.code).toBe(0)
    expect(fs.existsSync(path.join(dir, 'stamp.txt'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, '.backup.lock'))).toBe(false)
  }, 30000)

  test('stale lock (old) is taken over loudly and preflight passes', async () => {
    const { backupDir, env } = setup()
    const lock = path.join(backupDir, '.backup.lock')
    const old = new Date(Date.now() - 7 * 3600000)
    fs.writeFileSync(lock, `424242 ${old.toISOString()} other-host\n`)
    fs.utimesSync(lock, old, old)
    const run = await preflight(env)
    expect(run.out).toContain('stale backup lock takeover')
    expect(run.code).toBe(0)
    expect(fs.existsSync(lock)).toBe(false)
    expect(fs.readdirSync(backupDir).some((name) => name.startsWith('.backup.lock.stale-'))).toBe(true)
  }, 30000)

  test('live lock (fresh, same host, alive pid) refuses and is untouched', async () => {
    const { backupDir, env } = setup()
    const lock = path.join(backupDir, '.backup.lock')
    const content = `${process.pid} ${new Date().toISOString()} ${os.hostname()}\n`
    fs.writeFileSync(lock, content)
    const run = await preflight(env)
    expect(run.out).toContain('another backup holds')
    expect(run.code).toBe(1)
    expect(fs.readFileSync(lock, 'utf8')).toBe(content)
  }, 30000)

  test('fresh lock with dead same-host pid is taken over', async () => {
    const { backupDir, env } = setup()
    const child = spawnSync(process.execPath, ['-e', ''])
    expect(child.pid).toBeGreaterThan(0)
    const lock = path.join(backupDir, '.backup.lock')
    fs.writeFileSync(lock, `${child.pid} ${new Date().toISOString()} ${os.hostname()}\n`)
    const run = await preflight(env)
    expect(run.out).toContain('stale backup lock takeover')
    expect(run.code).toBe(0)
  }, 30000)

  test('low free space fails loud, no stamp; unset CDN dir fails loud', async () => {
    const { dir, env } = setup()
    const low = await preflight({ ...env, BC_BACKUP_MIN_FREE_BYTES: '999999999999999' })
    expect(low.out).toContain('free-space precheck failed')
    expect(low.code).toBe(1)
    expect(fs.existsSync(path.join(dir, 'stamp.txt'))).toBe(false)
    const noCdn = { ...env }
    delete noCdn.BC_BACKUP_CDN_DIR
    const run = await runNode(path.join(root, 'scripts/backup.mjs'), ['--preflight'], {
      ...noCdn, BC_BACKUP_CDN_DIR: '',
    })
    expect(run.out).toContain('BC_BACKUP_CDN_DIR is not set')
    expect(run.code).toBe(1)
  }, 30000)
})
