import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as bookcarsTypes from ':bookcars-types'
import { emailParagraphAttrs, emailShell, escapeHtml } from '../src/utils/emailHtml'
import { renderNotificationTemplate } from '../src/utils/notificationTemplates'

/**
 * GA Round 27 lane (29 Dec 2026, base dbea9e30) - gap-hunt #3/#4/#5:
 *  #3 email HTML interpolated names/notes/reasons unescaped in every
 *     fan-out except approval mail (phishing-grade injection from
 *     the agency's own SMTP identity).
 *  #4 notification templates rendered raw amounts, no Arabic bidi
 *     isolates, English directionless shell.
 *  #5 backup "verified" stamp on the DB drill alone (missing CDN
 *     files stamped green), drill-only never re-hashed files, and
 *     the provision checklist emitted no backup env/command.
 * Pure suite: no DB (backup script runs against tmp dirs and fails
 * before any DB/Docker work), no secret values.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const LRI = '\u2066'
const FSI = '\u2068'
const PDI = '\u2069'
const PAYLOAD = '<a href="https://evil.example">Verify your booking</a><img src=x onerror=alert(1)>'

describe('R27 #3 email HTML escaping', () => {
  test('escapeHtml neutralises tags, quotes and ampersands', () => {
    expect(escapeHtml(PAYLOAD)).toBe(
      '&lt;a href=&quot;https://evil.example&quot;&gt;Verify your booking&lt;/a&gt;&lt;img src=x onerror=alert(1)&gt;',
    )
    expect(escapeHtml('O\'Brien & <Co>')).toBe('O&#39;Brien &amp; &lt;Co&gt;')
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
    expect(escapeHtml(12000.5)).toBe('12000.5')
  })

  test('shell escapes name, body and note - no live tag survives', () => {
    const html = emailShell({
      language: 'en',
      name: PAYLOAD,
      body: `Charge reason: ${PAYLOAD}`,
      note: `Reminder note\n${PAYLOAD}`,
    })
    expect(html).not.toContain('<a href=')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;')
    // Note line breaks stay readable.
    expect(html).toContain('Reminder note<br>&lt;a')
  })

  test('a driver named with a payload gets an escaped receipt shell', () => {
    const rendered = renderNotificationTemplate('payment.receipt' as bookcarsTypes.NotificationTemplateKey, 'en', {
      amount: 12000.5, currency: 'MAD', method: 'cash', reference: 'BK-1', car: PAYLOAD,
    })
    const html = emailShell({ language: 'en', name: PAYLOAD, body: rendered.body })
    expect(html).not.toContain('<a href=')
    expect(html).not.toContain('<img')
    expect(html).toContain('12,000.5 MAD')
    // Plain-text body stays unescaped (in-app/push/subject truth).
    expect(rendered.body).toContain(PAYLOAD)
  })

  test('no html: template interpolates a raw name/body/note/message', () => {
    const srcFiles = [
      'backend/src/controllers/approvalController.ts',
      'backend/src/controllers/bookingController.ts',
      'backend/src/controllers/carController.ts',
      'backend/src/controllers/notificationDeliveryController.ts',
      'backend/src/controllers/stripeController.ts',
      'backend/src/controllers/userController.ts',
      'backend/src/utils/approvalProducer.ts',
      'backend/src/utils/autoReminders.ts',
      'backend/src/utils/checkoutSweeper.ts',
      'backend/src/utils/driverEmail.ts',
      'backend/src/utils/reminderNotify.ts',
      'backend/src/utils/staffNotify.ts',
    ]
    const forbidden = [
      'Hello ${',
      '${rendered.body}<br>',
      '${row.body}<br>',
      'html: `<p>${body}</p>`',
      '${reminder.note ?',
      '${user.fullName},<br>',
      '${driver.fullName},<br>',
      '${owner.fullName},<br>',
      '${recipient.fullName},<br>',
      '${admin.fullName},<br>',
      '${message}<br>',
      '${car.name}${',
      '${car.supplier.fullName}${',
    ]
    for (const rel of srcFiles) {
      const src = read(rel)
      // Every mail-sending file goes through the shared escape/shell.
      expect(src).toContain('emailHtml')
      for (const pattern of forbidden) {
        expect(src).not.toContain(pattern)
      }
    }
  })
})

describe('R27 #4 localized shell + grouped amounts + Arabic isolates', () => {
  test('shell greeting/sign-off/dir/lang per locale (fr/ar/en/es)', () => {
    expect(emailShell({ language: 'en', name: 'Jane', body: 'Body' }))
      .toBe('<p dir="ltr" lang="en">Hello Jane,<br><br>Body<br><br>Regards<br></p>')
    expect(emailShell({ language: 'fr', name: 'Jane', body: 'Corps' }))
      .toBe('<p dir="ltr" lang="fr">Bonjour Jane,<br><br>Corps<br><br>Cordialement<br></p>')
    const ar = emailShell({ language: 'ar', name: 'Jane', body: 'نص' })
    expect(ar).toContain('<p dir="rtl" lang="ar">مرحباً Jane,')
    expect(ar).toContain('مع أطيب التحيات<br></p>')
    expect(emailShell({ language: 'es', name: 'Jane', body: 'Texto' }))
      .toContain('Hola Jane,')
    expect(emailShell({ language: 'de', name: 'Jane', body: 'Body' }))
      .toContain('Hello Jane,')
    expect(emailParagraphAttrs('ar')).toBe('dir="rtl" lang="ar"')
    expect(emailParagraphAttrs(undefined)).toBe('dir="ltr" lang="en"')
  })

  test('amounts group per locale, fraction only as needed', () => {
    const vars = {
      amount: 12000.5, currency: 'MAD', method: 'cash', reference: 'BK-1', car: 'Clio',
    }
    const en = renderNotificationTemplate('payment.receipt' as bookcarsTypes.NotificationTemplateKey, 'en', vars)
    expect(en.subject).toContain('12,000.5 MAD')
    expect(en.body).toContain('12,000.5 MAD')
    const fr = renderNotificationTemplate('payment.receipt' as bookcarsTypes.NotificationTemplateKey, 'fr', vars)
    expect(fr.body).toContain('12.000,5 MAD')
    // Whole amounts stay whole (grouping only, no forced 2dp).
    const whole = renderNotificationTemplate('auto.holdExpiring' as bookcarsTypes.NotificationTemplateKey, 'fr', {
      date: '2026-11-25', car: 'Clio', driver: 'Jane Doe', amount: 300, currency: 'MAD',
    })
    expect(whole.body).toMatch(/300 MAD/)
    // Counts group too; references never do.
    const recap = renderNotificationTemplate('weekly.recap', 'en', {
      pickups: 1200, returns: 3, overdueCount: 2, overdueAmount: 45000, currency: 'MAD', expiring: 1,
    })
    expect(recap.subject).toContain('1,200 pickups')
    expect(recap.body).toContain('45,000 MAD')
  })

  test('Arabic receipt: amount+currency, reference and car isolated', () => {
    const ar = renderNotificationTemplate('payment.receipt' as bookcarsTypes.NotificationTemplateKey, 'ar', {
      amount: 12000.5, currency: 'MAD', method: 'cash', reference: 'BK-2026-001', car: 'Clio (AA-123-AA)',
    })
    expect(ar.subject).toContain(`${LRI}12.000,5 MAD${PDI}`)
    expect(ar.subject).toContain(`${LRI}BK-2026-001${PDI}`)
    expect(ar.body).toContain(`${LRI}12.000,5 MAD${PDI}`)
    expect(ar.body).toContain(`${FSI}Clio (AA-123-AA)${PDI}`)
    // The shell around it is RTL Arabic, not English LTR.
    const html = emailShell({ language: 'ar', name: 'Jane', body: ar.body })
    expect(html).toContain('dir="rtl" lang="ar"')
    expect(html).toContain(`${LRI}12.000,5 MAD${PDI}`)
  })

  test('Arabic return reminder isolates phone, date, time and balance', () => {
    const ar = renderNotificationTemplate('auto.return', 'ar', {
      whenAr: 'غداً', time: '10:30', date: '2026-12-30', car: 'Clio',
      driver: 'Jane Doe', phone: '+212600000001', amount: 15000, currency: 'MAD',
    })
    expect(ar.body).toContain(`${LRI}+212600000001${PDI}`)
    expect(ar.body).toContain(`${LRI}2026-12-30${PDI}`)
    expect(ar.body).toContain(`${LRI}10:30${PDI}`)
    expect(ar.body).toContain(`${LRI}15.000 MAD${PDI}`)
    expect(ar.body).toContain(`${FSI}Jane Doe${PDI}`)
  })

  test('en/fr/es carry no isolates', () => {
    for (const language of ['en', 'fr', 'es']) {
      const rendered = renderNotificationTemplate('payment.receipt' as bookcarsTypes.NotificationTemplateKey, language, {
        amount: 12000.5, currency: 'MAD', method: 'cash', reference: 'BK-1', car: 'Clio',
      })
      expect(rendered.subject).not.toContain(LRI)
      expect(rendered.body).not.toContain(FSI)
      expect(rendered.body).not.toContain(PDI)
    }
  })
})

describe('R27 #5 backup stamp truth', () => {
  const runBackupScript = (args: string[], env: Record<string, string | undefined>) => {
    const childEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        childEnv[key] = value
      }
    }
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete childEnv[key]
      } else {
        childEnv[key] = value
      }
    }
    return spawnSync(process.execPath, [path.join(root, 'scripts', 'backup.mjs'), ...args], {
      cwd: root, env: childEnv, encoding: 'utf8', timeout: 60000,
    })
  }

  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

  const makeBackupDir = (files: unknown, fileContents: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r27-backup-'))
    const backupDir = path.join(dir, 'ga-backup-2026-12-29_03-00-00-000Z')
    fs.mkdirSync(backupDir, { recursive: true })
    fs.writeFileSync(path.join(backupDir, 'db.archive.gz'), 'archive-bytes')
    for (const [rel, content] of Object.entries(fileContents)) {
      const dest = path.join(backupDir, 'files', 'cdn', rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, content)
    }
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      status: 'verified',
      createdAt: '2026-12-29T03:00:00.000Z',
      db: {
        name: 'bookcars', archive: 'db.archive.gz',
        archiveSha256: sha256('archive-bytes'), collections: {}, oplog: false,
      },
      files,
    }))
    const stampFile = path.join(dir, 'stamp.txt')
    fs.writeFileSync(stampFile, '2026-12-28T03:00:00.000Z\n')
    return { dir, backupDir, stampFile }
  }

  const copiedFiles = (entries: Array<{ path: string, content: string }>) => [{
    label: 'cdn', source: '/var/www/cdn/bookcars', state: 'copied',
    fileCount: entries.length,
    entries: entries.map((e) => ({
      path: e.path, type: 'file', bytes: Buffer.byteLength(e.content), sha256: sha256(e.content),
    })),
  }]

  test('unset BC_BACKUP_CDN_DIR fails before any stamp', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r27-nocdn-'))
    const stampFile = path.join(dir, 'stamp.txt')
    const result = runBackupScript([], {
      BC_BACKUP_DB_URI: 'mongodb://127.0.0.1:1/bookcars',
      BC_DB_URI: undefined,
      BC_BACKUP_CDN_DIR: undefined,
      BC_BACKUP_DIR: dir,
      BC_BACKUP_STAMP_FILE: stampFile,
    })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('BC_BACKUP_CDN_DIR is not set')
    expect(fs.existsSync(stampFile)).toBe(false)
  })

  test('drill-only re-hashes: deleted file fails, stamp untouched, manifest failed', () => {
    const { dir, backupDir, stampFile } = makeBackupDir(
      copiedFiles([{ path: 'contracts/a.pdf', content: 'contract-a' }]),
      {},
    )
    const result = runBackupScript(['--drill-only', backupDir], {
      BC_BACKUP_DIR: dir, BC_BACKUP_STAMP_FILE: stampFile,
    })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('missing from backup dir')
    expect(fs.readFileSync(stampFile, 'utf8')).toBe('2026-12-28T03:00:00.000Z\n')
    const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'))
    expect(manifest.status).toBe('failed')
  })

  test('drill-only re-hashes: tampered file fails', () => {
    const { dir, backupDir, stampFile } = makeBackupDir(
      copiedFiles([{ path: 'a.txt', content: 'original' }]),
      { 'a.txt': 'tampered!' },
    )
    const result = runBackupScript(['--drill-only', backupDir], {
      BC_BACKUP_DIR: dir, BC_BACKUP_STAMP_FILE: stampFile,
    })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/sha256 mismatch|size .* != manifest/)
    expect(fs.readFileSync(stampFile, 'utf8')).toBe('2026-12-28T03:00:00.000Z\n')
  })

  test('drill-only refuses a missing-files manifest without the ack', () => {
    const { dir, backupDir, stampFile } = makeBackupDir(
      [{ label: 'cdn', source: '/var/www/cdn/bookcars', state: 'missing', fileCount: 0, entries: [] }],
      {},
    )
    const result = runBackupScript(['--drill-only', backupDir], {
      BC_BACKUP_DIR: dir, BC_BACKUP_STAMP_FILE: stampFile,
    })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('refusing to stamp a backup without its files')
    expect(fs.readFileSync(stampFile, 'utf8')).toBe('2026-12-28T03:00:00.000Z\n')
  })

  test('backup-lib files gate: copied passes, missing/empty fail, ack passes', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    expect(lib.backupFilesGateFailures(copiedFiles([{ path: 'a.txt', content: 'x' }]))).toEqual([])
    expect(lib.backupFilesGateFailures([]).length).toBe(1)
    expect(lib.backupFilesGateFailures(undefined).length).toBe(1)
    expect(lib.backupFilesGateFailures([{ label: 'cdn', state: 'missing' }]).length).toBe(1)
    expect(lib.backupFilesGateFailures(
      [{ label: 'cdn', state: 'missing' }], { allowMissingFiles: true },
    )).toEqual([])
  })

  test('provision checklist emits the backup env block + command', async () => {
    const prov = await import('../../scripts/provision-client.mjs')
    const { env, checklist } = prov.buildProvisionFiles({
      slug: 'agency2', brand: 'Agency Two', domain: 'agency.example.co.ma',
      'admin-email': 'owner@agency.example.co.ma',
    }, { mongoPassword: 'fixture' })
    expect(checklist).toContain('BC_BACKUP_DIR=/backups')
    expect(checklist).toContain('BC_BACKUP_CDN_DIR=/var/www/cdn/bookcars')
    expect(checklist).toContain('BC_BACKUP_STAMP_FILE=/bookcars/backend/logs/backup-last-at.txt')
    expect(checklist).toContain('node scripts/backup.mjs')
    expect(checklist).toContain('--allow-missing-files')
    // Job env stays out of the app env file (compose parity).
    expect(env).not.toMatch(/^BC_BACKUP_CDN_DIR=/m)
    expect(env).not.toMatch(/^BC_BACKUP_DIR=/m)
  })
})
