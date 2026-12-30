import { execFile, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'

/**
 * GA Round 30 ops lane (29 Dec 2026, base fdce1333) - gap-hunt
 * #5 + #6, the scripts/checklist pair:
 *  #5 restore confirmation named only the backup, never the
 *     target: a stale BC_BACKUP_DB_URI/BC_BACKUP_CDN_DIR from the
 *     previous client's job could restore client A's backup over
 *     client B's live DB + CDN. Fix: --confirm must name
 *     '<backup>@<targetDb>@<targetHost>+<cdnDir>' exactly as
 *     preflight prints it (URI redacted); the old backup-only form
 *     refuses. Provisioning now also drills the REAL restore.mjs
 *     execute into a throwaway Mongo + temp CDN
 *     (scripts/restore-drill.mjs, refuses live targets).
 *  #6 deploy-verify env assertions were presence-only, so the
 *     provision pack's TODO placeholders passed the preflight.
 *     Fix: value shapes (GIT_COMMIT hex + expect match, brand23
 *     non-TODO, backup paths absolute, SMTP non-TODO), failing by
 *     key NAME only, run BEFORE any fetch; --env-only is that
 *     preflight alone.
 * Pure + spawn-fixture + mock-server suite: no DB, no real
 * restore, no prod/eye, no secret values (fixture passwords only,
 * asserted redacted).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex')

const runScript = (script: string, args: string[], extraEnv: Record<string, string> = {}) => spawnSync(
  process.execPath,
  [path.join(root, 'scripts', script), ...args],
  { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...extraEnv } },
)

describe('R30 #5 restore confirm names backup+target (pure)', () => {
  const target = {
    backupName: 'ga-backup-2026-12-29_03-00-00-000Z',
    targetDbName: 'bookcars',
    targetHost: 'mongo-client-b:27017',
    targetCdnDir: '/var/www/cdn/bookcars',
  }

  test('exact backup+target token passes; wrong db/host/cdn/backup-only refuse', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    const token = lib.restoreConfirmToken(target)
    expect(token).toBe(`${target.backupName}@bookcars@mongo-client-b:27017+/var/www/cdn/bookcars`)
    expect(lib.evaluateRestoreConfirm({ ...target, confirm: token }).ok).toBe(true)
    expect(lib.evaluateRestoreConfirm({ ...target, dryRun: true }).ok).toBe(true)
    // Wrong target halves refuse (the stale-env client-B case).
    for (const wrong of [
      `${target.backupName}@otherdb@mongo-client-b:27017+/var/www/cdn/bookcars`,
      `${target.backupName}@bookcars@mongo-client-a:27017+/var/www/cdn/bookcars`,
      `${target.backupName}@bookcars@mongo-client-b:27017+/var/www/cdn/other-client`,
      target.backupName,
      'other-backup@bookcars@mongo-client-b:27017+/var/www/cdn/bookcars',
    ]) {
      const verdict = lib.evaluateRestoreConfirm({ ...target, confirm: wrong })
      expect(verdict.ok).toBe(false)
      expect(verdict.reason).toContain('does not name the backup+target')
      expect(verdict.reason).toContain(token)
    }
    expect(lib.evaluateRestoreConfirm({ ...target }).ok).toBe(false)
    // Unidentifiable target refuses even with a token-shaped confirm.
    expect(lib.evaluateRestoreConfirm({ ...target, targetHost: '', confirm: token }).ok).toBe(false)
    expect(lib.targetHostFromUri('mongodb://user:fixturepass@mongo:27017/bookcars')).toBe('mongo:27017')
    expect(lib.targetHostFromUri('not a uri')).toBe('')
  })

  test('drill target gate: live target refuses, throwaway passes (pure)', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    const good = {
      backupDir: '/backups/ga-backup-x',
      drillUri: 'mongodb://u:fixturepass@127.0.0.1:27099/bookcars',
      drillCdnDir: '/tmp/ga-drill-cdn',
      drillSnapshotDir: '/tmp/ga-drill-snapshots',
      liveUri: 'mongodb://u:fixturepass@mongo:27017/bookcars',
      liveCdnDir: '/var/www/cdn/bookcars',
    }
    expect(lib.evaluateRestoreDrillTarget(good)).toEqual([])
    expect(lib.evaluateRestoreDrillTarget({ ...good, drillUri: '' }).join(' ')).toContain('BC_RESTORE_DRILL_DB_URI is not set')
    expect(lib.evaluateRestoreDrillTarget({ ...good, drillCdnDir: '' }).join(' ')).toContain('BC_RESTORE_DRILL_CDN_DIR is not set')
    const sameLive = lib.evaluateRestoreDrillTarget({
      ...good,
      drillUri: 'mongodb://other:fixturepass@mongo:27017/bookcars',
      drillCdnDir: '/var/www/cdn/bookcars',
    }).join(' ')
    expect(sameLive).toContain('LIVE stack target')
    expect(sameLive).toContain('LIVE BC_BACKUP_CDN_DIR')
    expect(sameLive).not.toContain('fixturepass')
    expect(lib.evaluateRestoreDrillTarget({ ...good, drillCdnDir: '/backups/ga-backup-x/files' }).join(' '))
      .toContain('overlaps the backup dir')
  })
})

describe('R30 #5 restore + restore-drill spawns (fixture, no real restore)', () => {
  let dir = ''
  let backupDir = ''
  let backupName = ''
  let cdnDir = ''
  let drillCdnDir = ''
  let drillSnapshotDir = ''

  const restoreEnv = (extra: Record<string, string> = {}) => ({
    BC_BACKUP_DB_URI: '',
    BC_DB_URI: 'mongodb://restoreuser:fixturepass@127.0.0.1:1/bookcars',
    BC_BACKUP_DB_NAME: '',
    BC_BACKUP_DIR: path.join(dir, 'backups'),
    BC_BACKUP_CDN_DIR: cdnDir,
    ...extra,
  })

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r30-ops-'))
    backupName = 'ga-backup-2026-12-29_03-00-00-000Z'
    backupDir = path.join(dir, 'backups', backupName)
    cdnDir = path.join(dir, 'cdn')
    drillCdnDir = path.join(dir, 'drill-cdn')
    drillSnapshotDir = path.join(dir, 'drill-snapshots')
    fs.mkdirSync(path.join(backupDir, 'files', 'cdn', 'docs'), { recursive: true })
    const archive = Buffer.from('fake-archive-bytes-for-preflight-only')
    fs.writeFileSync(path.join(backupDir, 'db.archive.gz'), archive)
    const fileBody = 'identity-file-body'
    fs.writeFileSync(path.join(backupDir, 'files', 'cdn', 'docs', 'id.txt'), fileBody)
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      status: 'verified',
      createdAt: '2026-12-29T03:00:00.000Z',
      db: {
        name: 'bookcars',
        source: 'mongodb://mongo:27017/bookcars',
        archive: 'db.archive.gz',
        archiveBytes: archive.length,
        archiveSha256: sha256(archive),
        oplog: false,
        collections: { cars: 2, bookings: 1 },
        totalDocs: 3,
      },
      files: [{
        label: 'cdn',
        source: '/var/www/cdn/bookcars',
        state: 'copied',
        fileCount: 1,
        totalBytes: Buffer.byteLength(fileBody),
        entries: [{ path: 'docs/id.txt', type: 'file', bytes: Buffer.byteLength(fileBody), sha256: sha256(fileBody) }],
      }],
      allowMissingFiles: false,
      envNames: ['BC_DB_URI'],
      drill: { match: true },
    }, null, 2))
  })

  afterAll(() => {
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('preflight prints redacted target + exact confirm token, writes nothing', () => {
    const res = runScript('restore.mjs', [backupDir, '--preflight'], restoreEnv())
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('target db=bookcars host=127.0.0.1:1')
    expect(res.stdout).toContain(`--confirm '${backupName}@bookcars@127.0.0.1:1+${cdnDir}'`)
    expect(res.stdout).not.toContain('fixturepass')
    expect(fs.existsSync(cdnDir)).toBe(false)
  })

  test('execute with wrong-target or backup-only confirm refuses before any write', () => {
    for (const wrong of [
      `${backupName}@otherdb@127.0.0.1:1+${cdnDir}`,
      `${backupName}@bookcars@other-host:27017+${cdnDir}`,
      `${backupName}@bookcars@127.0.0.1:1+${path.join(dir, 'other-cdn')}`,
      backupName,
    ]) {
      const res = runScript('restore.mjs', [backupDir, '--confirm', wrong], restoreEnv())
      expect(res.status).toBe(1)
      expect(res.stderr).toContain('does not name the backup+target being restored')
      expect(res.stdout + res.stderr).not.toContain('fixturepass')
    }
    const noConfirm = runScript('restore.mjs', [backupDir], restoreEnv())
    expect(noConfirm.status).toBe(1)
    expect(noConfirm.stderr).toContain('without confirmation naming backup+target')
    // Nothing landed: no CDN dir, no snapshot, no lock.
    expect(fs.existsSync(cdnDir)).toBe(false)
    expect(fs.readdirSync(path.join(dir, 'backups'))).toEqual([backupName])
  })

  const drillEnv = (extra: Record<string, string> = {}) => ({
    BC_RESTORE_DRILL_DB_URI: 'mongodb://drilluser:drillpass@127.0.0.1:27099/bookcars',
    BC_RESTORE_DRILL_CDN_DIR: drillCdnDir,
    BC_RESTORE_DRILL_SNAPSHOT_DIR: drillSnapshotDir,
    BC_BACKUP_DB_URI: '',
    BC_DB_URI: 'mongodb://liveuser:livepass@mongo-live:27017/bookcars',
    BC_BACKUP_CDN_DIR: path.join(dir, 'live-cdn'),
    ...extra,
  })

  test('restore-drill plan: preflight only, redacted, exact execute token', () => {
    const res = runScript('restore-drill.mjs', [backupDir], drillEnv())
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('throwaway target db=bookcars host=127.0.0.1:27099')
    expect(res.stdout).toContain(`--execute --confirm '${backupName}@bookcars@127.0.0.1:27099+${drillCdnDir}'`)
    expect(res.stdout).toContain('nothing written')
    expect(res.stdout + res.stderr).not.toContain('drillpass')
    expect(res.stdout + res.stderr).not.toContain('livepass')
    expect(fs.existsSync(drillCdnDir)).toBe(false)
    expect(fs.existsSync(drillSnapshotDir)).toBe(false)
  })

  test('restore-drill refuses the live target and wrong-confirm execute', () => {
    const sameLive = runScript('restore-drill.mjs', [backupDir], drillEnv({
      BC_RESTORE_DRILL_DB_URI: 'mongodb://drilluser:drillpass@mongo-live:27017/bookcars',
      BC_RESTORE_DRILL_CDN_DIR: path.join(dir, 'live-cdn'),
    }))
    expect(sameLive.status).toBe(1)
    expect(sameLive.stderr).toContain('LIVE')
    expect(sameLive.stdout + sameLive.stderr).not.toContain('drillpass')

    const wrongConfirm = runScript('restore-drill.mjs', [backupDir, '--execute', '--confirm', backupName], drillEnv())
    expect(wrongConfirm.status).toBe(1)
    expect(wrongConfirm.stderr).toContain('does not name the backup+target')
    expect(fs.existsSync(drillCdnDir)).toBe(false)
    expect(fs.existsSync(drillSnapshotDir)).toBe(false)
  })

  test('provision checklist + runbook + package carry the drill', async () => {
    const prov = await import('../../scripts/provision-client.mjs')
    const { checklist } = prov.buildProvisionFiles({
      slug: 'agency2', brand: 'Agency Two', domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma', email: 'contact@agency.example.co.ma',
      phone: '+212 6 00 00 00 00', city: 'Tanger', address: '1 Rue Exemple, Tanger',
      logo: '/agency2-logo.png', banner: '/agency2-banner.jpg',
    }, { mongoPassword: 'fixture' })
    expect(checklist).toContain('scripts/restore-drill.mjs')
    expect(checklist).toContain('BC_RESTORE_DRILL_DB_URI')
    expect(checklist).toContain('throwaway Mongo + temp CDN')
    expect(checklist).toContain('--env-only')
    expect(read('docs/backup-restore-runbook.md')).toContain('scripts/restore-drill.mjs')
    expect(read('package.json')).toContain('"restore-drill": "node scripts/restore-drill.mjs"')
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

const writeEnvFixtures = (
  dir: string,
  { commit = 'abc1234deadbeef', brandValue = 'fixture', backupLines }: {
    commit?: string, brandValue?: string, backupLines?: string
  } = {},
) => {
  const appEnv = path.join(dir, 'coolify-env.txt')
  fs.writeFileSync(appEnv, [
    ...BRAND23.map((key) => `${key}=${brandValue}`),
    'BC_SUBSCRIPTION_PRICE_RULED=true',
    'BC_SUBSCRIPTION_SETUP_MAD=0',
    'BC_SUBSCRIPTION_MONTHLY_MAD=149',
    'BC_SMTP_HOST=fixture', 'BC_SMTP_PORT=587', 'BC_SMTP_USER=fixture',
    'BC_SMTP_PASS=fixture', 'BC_SMTP_FROM=fixture@example.co.ma',
    'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    `GIT_COMMIT=${commit}`,
    '',
  ].join('\n'))
  const backupEnv = path.join(dir, 'backup-job.env')
  fs.writeFileSync(backupEnv, backupLines ?? [
    'BC_BACKUP_DIR=/backups',
    'BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars',
    'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
    '',
  ].join('\n'))
  return { appEnv, backupEnv }
}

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

const runScriptAsync = (script: string, args: string[]) => new Promise<{ status: number, stdout: string, stderr: string }>((resolve) => {
  execFile(process.execPath, [path.join(root, 'scripts', script), ...args], { timeout: 60000 }, (error, stdout, stderr) => {
    resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr })
  })
})

const withHealthServer = async (fn: (baseUrl: string) => Promise<void> | void) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(goodHealth()))
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    await fn(`http://127.0.0.1:${(server.address() as { port: number }).port}`)
  } finally {
    server.close()
  }
}

describe('R30 #6 deploy-verify env value shapes (names only)', () => {
  test('pure shapes: TODO/hex/absolute-path', async () => {
    const lib = await import('../../scripts/deploy-env-lib.mjs')
    expect(lib.isPlaceholderValue('TODO-set-to-ga-deploy-head')).toBe(true)
    expect(lib.isPlaceholderValue('TODO-agency-name')).toBe(true)
    expect(lib.isPlaceholderValue('<this stack mongo URI>')).toBe(true)
    expect(lib.isPlaceholderValue('Agency Two')).toBe(false)
    expect(lib.isHexCommit('abc1234')).toBe(true)
    expect(lib.isHexCommit('TODO-set-to-ga-deploy-head')).toBe(false)
    expect(lib.commitShapeMatches('abc1234deadbeef', 'abc1234')).toBe(true)
    expect(lib.commitShapeMatches('abc1234deadbeef', 'fffffff')).toBe(false)
    expect(lib.isAbsolutePathValue('/var/www/cdn/bookcars')).toBe(true)
    expect(lib.isAbsolutePathValue('D:\\Temp\\cdn')).toBe(true)
    expect(lib.isAbsolutePathValue('relative/cdn')).toBe(false)
    expect(lib.isAbsolutePathValue('TODO-backup-dir')).toBe(false)
    expect(lib.isUsableBrandValue('TODO-agency-city')).toBe(false)
    expect(lib.isUsableBrandValue('Tanger')).toBe(true)
  })

  test('--env-only: TODO GIT_COMMIT + TODO brand fail by name, no fetch, values not echoed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r30-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, {
      commit: 'TODO-set-to-ga-deploy-head',
      brandValue: 'TODO-agency-fixture',
    })
    const res = runScript('deploy-verify.mjs', [
      '--env-only', '--expect-commit', 'abc1234',
      '--env-file', appEnv, '--backup-env-file', backupEnv,
    ])
    const out = res.stdout + res.stderr
    expect(res.status).toBe(1)
    expect(out).toContain('FAIL env.commit')
    expect(out).toContain('FAIL env.brand23')
    expect(out).toContain('VITE_BC_BRAND_NAME')
    expect(out).not.toContain('TODO-set-to-ga-deploy-head')
    expect(out).not.toContain('TODO-agency-fixture')
    expect(out).not.toContain('http.status')
  })

  test('--env-only: good shapes pass; hex commit mismatching --expect-commit fails env.commit', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r30-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir)
    const good = runScript('deploy-verify.mjs', [
      '--env-only', '--expect-commit', 'abc1234',
      '--env-file', appEnv, '--backup-env-file', backupEnv,
    ])
    expect(good.stdout).toContain('PASS env.commit')
    expect(good.stdout).toContain('PASS env.brand23')
    expect(good.stdout).toContain('PASS env.backupCdn')
    expect(good.stdout).toContain('PASS env.backupJob')
    expect(good.status).toBe(0)

    const mismatch = runScript('deploy-verify.mjs', [
      '--env-only', '--expect-commit', 'fffffff',
      '--env-file', appEnv, '--backup-env-file', backupEnv,
    ])
    expect(mismatch.status).toBe(1)
    expect(mismatch.stdout).toContain('FAIL env.commit')
    expect(mismatch.stdout).not.toContain('abc1234deadbeef')
  })

  test('--env-only: placeholder/relative backup paths fail env.backupCdn + env.backupJob by name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r30-dv-'))
    const { appEnv, backupEnv } = writeEnvFixtures(dir, {
      backupLines: [
        'BC_BACKUP_DIR=TODO-backup-dir',
        'BC_BACKUP_CDN_DIR=relative/cdn',
        'BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt',
        '',
      ].join('\n'),
    })
    const res = runScript('deploy-verify.mjs', [
      '--env-only', '--env-file', appEnv, '--backup-env-file', backupEnv,
    ])
    expect(res.status).toBe(1)
    expect(res.stdout).toContain('FAIL env.backupCdn')
    expect(res.stdout).toContain('FAIL env.backupJob')
    expect(res.stdout).toContain('BC_BACKUP_DIR')
    expect(res.stdout).not.toContain('TODO-backup-dir')
    expect(res.stdout).not.toContain('relative/cdn')
  })

  test('full mode: env shape FAILs print before the health fetch; good env passes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r30-dv-'))
    const bad = writeEnvFixtures(dir, { commit: 'TODO-set-to-ga-deploy-head' })
    await withHealthServer(async (baseUrl) => {
      const res = await runScriptAsync('deploy-verify.mjs', [
        '--base-url', baseUrl, '--expect-commit', 'abc1234',
        '--env-file', bad.appEnv, '--backup-env-file', bad.backupEnv,
      ])
      expect(res.status).toBe(1)
      expect(res.stdout).toContain('FAIL env.commit')
      expect(res.stdout.indexOf('FAIL env.commit')).toBeLessThan(res.stdout.indexOf('PASS http.status'))
    })
    const good = writeEnvFixtures(dir)
    await withHealthServer(async (baseUrl) => {
      const res = await runScriptAsync('deploy-verify.mjs', [
        '--base-url', baseUrl, '--expect-commit', 'abc1234',
        '--env-file', good.appEnv, '--backup-env-file', good.backupEnv,
      ])
      expect(res.stdout).toContain('PASS env.commit')
      expect(res.stdout).toContain('PASS env.brand23')
      expect(res.status).toBe(0)
    })
  }, 30000)
})
