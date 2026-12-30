import 'dotenv/config'
import { spawnSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Quote from '../src/models/Quote'
import MaintenanceWorkOrder from '../src/models/MaintenanceWorkOrder'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceSchedule from '../src/models/MaintenanceSchedule'
import { normalizeWhatsAppPhone } from '../../admin/src/utils/whatsapp'

// GA R29 lane (gap-hunt #4/#5/#6):
//  #4 scripts/restore.mjs: preflight/dry-run verifies a fixture
//     backup read-only, execute refuses without --confirm naming
//     the exact backup, tampered files/archive and unverified
//     manifests refuse before any drop. NO real restore runs here.
//  #5 quotes / work orders / schedules lists are one bounded
//     server page ({rows,total,page,size}, filters in the query,
//     truthful totals, work-order totals only for page rows).
//  #6 return-alert WhatsApp routes through normalizeWhatsAppPhone
//     (local 06... -> wa.me/2126..., implausible -> disabled).
// All fixtures synthetic, removed by exact ID / supplier in afterAll.

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  cars: [] as mongoose.Types.ObjectId[],
  locations: [] as mongoose.Types.ObjectId[],
  locationValues: [] as mongoose.Types.ObjectId[],
  quotes: [] as mongoose.Types.ObjectId[],
  workOrders: [] as mongoose.Types.ObjectId[],
  expenses: [] as mongoose.Types.ObjectId[],
  schedules: [] as mongoose.Types.ObjectId[],
}

let supplier: any
let otherSupplier: any
let ownerToken = ''
let car: any
const quoteIds: string[] = []
const workOrderIds: string[] = []

const get = (url: string) => appRequest(app).get(url).set(env.X_ACCESS_TOKEN, ownerToken)
const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  await databaseHelper.prepareUserEmailIndex()
  await User.ensureIndexes()

  const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
    const row = await new User({
      email: `ga-r29-${label}-${suffix}@test.bookcars.ma`,
      fullName: `GA R29 ${label}`,
      language: 'fr',
      type,
      active: true,
      verified: true,
      blacklisted: false,
      payLater: true,
    }).save()
    ids.users.push(row._id)
    return row
  }
  supplier = await makeUser('agency', bookcarsTypes.UserType.Supplier)
  otherSupplier = await makeUser('other-agency', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })

  const value = await new LocationValue({ language: 'en', value: `GA R29 ${suffix}` }).save()
  ids.locationValues.push(value._id)
  const location = await new Location({ country: new mongoose.Types.ObjectId(), values: [value._id] }).save()
  ids.locations.push(location._id)
  car = await new Car({
    name: 'R29 Car',
    licensePlate: '54321-B-6',
    supplier: supplier._id,
    minimumAge: 21,
    locations: [location._id],
    dailyPrice: 100,
    deposit: 500,
    available: true,
    type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
    aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
    mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
    collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
    range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
    odometerKm: 60000,
  } as any).save()
  ids.cars.push(car._id)

  // 7 quotes: 5 draft, 2 sent; 2 carry the keyword in the snapshot.
  for (let i = 0; i < 7; i += 1) {
    const quote = await Quote.create({
      supplier: supplier._id,
      number: `DV-2026-${String(900000 + i)}`,
      status: i < 5 ? bookcarsTypes.QuoteStatus.Draft : bookcarsTypes.QuoteStatus.Sent,
      currency: 'MAD',
      subtotal: 100 + i,
      taxAmount: 0,
      total: 100 + i,
      clientSnapshot: { name: i < 2 ? `R29Keyword Client ${i}` : `R29 Client ${i}` },
      carLabel: 'R29 Car',
    } as any)
    ids.quotes.push(quote._id)
    quoteIds.push(quote._id.toString())
    // Deterministic createdAt order (newest = highest i).
    await Quote.updateOne({ _id: quote._id }, { $set: { createdAt: new Date(Date.UTC(2026, 0, i + 1)) } })
  }
  const foreignQuote = await Quote.create({
    supplier: otherSupplier._id,
    number: 'DV-2026-999999',
    status: bookcarsTypes.QuoteStatus.Draft,
    currency: 'MAD', subtotal: 1, taxAmount: 0, total: 1,
    clientSnapshot: { name: 'R29Keyword Foreign' },
  } as any)
  ids.quotes.push(foreignQuote._id)

  // 6 work orders, scheduledStart ascending; 2 completed.
  for (let i = 0; i < 6; i += 1) {
    const row = await MaintenanceWorkOrder.create({
      supplier: supplier._id,
      car: car._id,
      title: `R29 job ${i}`,
      type: bookcarsTypes.MaintenanceExpenseType.Repair,
      status: i < 2 ? bookcarsTypes.WorkOrderStatus.Completed : bookcarsTypes.WorkOrderStatus.Scheduled,
      scheduledStart: new Date(Date.UTC(2026, 1, i + 1)),
      scheduledEnd: new Date(Date.UTC(2026, 1, i + 2)),
    } as any)
    ids.workOrders.push(row._id)
    workOrderIds.push(row._id.toString())
  }
  // Expenses on job 4 (page 2 at size 3): totals must follow the row.
  for (const amount of [30, 50.5]) {
    const expense = await MaintenanceExpense.create({
      supplier: supplier._id,
      car: car._id,
      date: new Date(Date.UTC(2026, 1, 10)),
      type: bookcarsTypes.MaintenanceExpenseType.Repair,
      amount,
      workOrder: ids.workOrders[4],
    } as any)
    ids.expenses.push(expense._id)
  }
  const foreignJob = await MaintenanceWorkOrder.create({
    supplier: otherSupplier._id,
    car: car._id,
    title: 'R29 foreign job',
    type: bookcarsTypes.MaintenanceExpenseType.Repair,
    status: bookcarsTypes.WorkOrderStatus.Scheduled,
    scheduledStart: new Date(Date.UTC(2026, 1, 1)),
    scheduledEnd: new Date(Date.UTC(2026, 1, 2)),
  } as any)
  ids.workOrders.push(foreignJob._id)

  // 5 schedules: nextDueDate ascending; one overdue by mileage
  // (stored Upcoming, presented Overdue - the GH-18 shape), one
  // completed history row.
  const scheduleSeeds = [
    { title: 'R29 sched overdue-km', nextDueDate: new Date(Date.now() + 90 * 86400000), nextDueMileage: 59000, status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming },
    { title: 'R29 sched upcoming 1', nextDueDate: new Date(Date.now() + 120 * 86400000), status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming },
    { title: 'R29 sched upcoming 2', nextDueDate: new Date(Date.now() + 150 * 86400000), status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming },
    { title: 'R29 sched upcoming 3', nextDueDate: new Date(Date.now() + 180 * 86400000), status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming },
    { title: 'R29 sched completed', nextDueDate: new Date(Date.now() - 86400000), status: bookcarsTypes.MaintenanceScheduleStatus.Completed },
  ]
  for (const seed of scheduleSeeds) {
    const row = await MaintenanceSchedule.create({
      supplier: supplier._id,
      car: car._id,
      type: bookcarsTypes.MaintenanceExpenseType.Oil,
      intervalDays: 90,
      ...seed,
    } as any)
    ids.schedules.push(row._id)
  }
})

afterAll(async () => {
  await Quote.deleteMany({ _id: { $in: ids.quotes } })
  await MaintenanceExpense.deleteMany({ _id: { $in: ids.expenses } })
  await MaintenanceWorkOrder.deleteMany({ _id: { $in: ids.workOrders } })
  await MaintenanceSchedule.deleteMany({ _id: { $in: ids.schedules } })
  await Car.deleteMany({ _id: { $in: ids.cars } })
  await Location.deleteMany({ _id: { $in: ids.locations } })
  await LocationValue.deleteMany({ _id: { $in: ids.locationValues } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

describe('R29 #5 bounded quotes / work orders / schedules lists', () => {
  it('quotes: default is one bounded page, total truthful, foreign excluded', async () => {
    const res = await get('/api/quotes')
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(7)
    expect(res.body.page).toBe(1)
    expect(res.body.size).toBe(50)
    expect(res.body.rows).toHaveLength(7)
    // Newest first.
    expect(res.body.rows[0]._id).toBe(quoteIds[6])
  })

  it('quotes: page 2 at size 3, status + keyword filters span pages, invalid params 400', async () => {
    const page2 = await get('/api/quotes?page=2&size=3')
    expect(page2.status).toBe(200)
    expect(page2.body.total).toBe(7)
    expect(page2.body.rows.map((row: any) => row._id)).toEqual([quoteIds[3], quoteIds[2], quoteIds[1]])

    const sent = await get('/api/quotes?status=sent&size=1&page=2')
    expect(sent.body.total).toBe(2)
    expect(sent.body.rows).toHaveLength(1)
    expect(sent.body.rows[0].status).toBe('sent')

    const keyword = await get('/api/quotes?keyword=r29keyword')
    expect(keyword.body.total).toBe(2)
    expect(keyword.body.rows.every((row: any) => row.clientSnapshot.name.includes('R29Keyword'))).toBe(true)

    expect((await get('/api/quotes?page=0')).status).toBe(400)
    expect((await get('/api/quotes?size=5000')).status).toBe(400)
    expect((await get('/api/quotes?status=bogus')).status).toBe(400)
    expect((await get(`/api/quotes?keyword=${'x'.repeat(101)}`)).status).toBe(400)
  })

  it('work orders: bounded page, truthful total, totals only follow page rows', async () => {
    const page1 = await get('/api/maintenance-work-orders?size=3&page=1')
    expect(page1.status).toBe(200)
    expect(page1.body.total).toBe(6)
    expect(page1.body.rows.map((row: any) => row._id)).toEqual(workOrderIds.slice(0, 3))
    expect(page1.body.rows.every((row: any) => row.expenseTotal === 0 && row.expenseCount === 0)).toBe(true)

    const page2 = await get('/api/maintenance-work-orders?size=3&page=2')
    expect(page2.body.rows.map((row: any) => row._id)).toEqual(workOrderIds.slice(3))
    const job4 = page2.body.rows.find((row: any) => row._id === workOrderIds[4])
    expect(job4.expenseTotal).toBe(80.5)
    expect(job4.expenseCount).toBe(2)

    const completed = await get('/api/maintenance-work-orders?status=completed')
    expect(completed.body.total).toBe(2)
    expect((await get('/api/maintenance-work-orders?page=abc')).status).toBe(400)
    expect((await get('/api/maintenance-work-orders?status=bogus')).status).toBe(400)
  })

  it('schedules: bounded page; presented-status filter paginates with truthful total', async () => {
    const page1 = await get('/api/maintenance-schedules?size=2&page=1')
    expect(page1.status).toBe(200)
    expect(page1.body.total).toBe(5)
    expect(page1.body.rows).toHaveLength(2)

    const page3 = await get('/api/maintenance-schedules?size=2&page=3')
    expect(page3.body.rows).toHaveLength(1)

    // Presented overdue (mileage) is findable and paginated.
    const overdue = await get('/api/maintenance-schedules?status=overdue&size=1&page=1')
    expect(overdue.body.total).toBe(1)
    expect(overdue.body.rows[0].title).toBe('R29 sched overdue-km')
    expect(overdue.body.rows[0].status).toBe('overdue')

    const upcoming = await get('/api/maintenance-schedules?status=upcoming&size=2&page=2')
    expect(upcoming.body.total).toBe(3)
    expect(upcoming.body.rows).toHaveLength(1)

    expect((await get('/api/maintenance-schedules?size=0')).status).toBe(400)
    expect((await get('/api/maintenance-schedules?status=bogus')).status).toBe(400)
  })

  it('admin services consume the paged shape (quotes pager, listAll walks)', () => {
    const quotes = read('../admin/src/services/QuoteService.ts')
    expect(quotes).toContain('PagedResult<bookcarsTypes.Quote>')
    const invoices = read('../admin/src/pages/Invoices.tsx')
    expect(invoices).toContain('page: targetPage')
    expect(invoices).toContain('quoteTotal')
    for (const service of ['MaintenanceWorkOrderService.ts', 'MaintenanceScheduleService.ts']) {
      const src = read(`../admin/src/services/${service}`)
      expect(src).toContain('PagedResult<')
      expect(src).toContain('export const listAll')
    }
    const maintenance = read('../admin/src/pages/Maintenance.tsx')
    expect(maintenance).toContain('MaintenanceScheduleService.listAll()')
    expect(maintenance).toContain('MaintenanceWorkOrderService.listAll()')
    expect(maintenance).not.toContain('MaintenanceScheduleService.list()')
    expect(maintenance).not.toContain('MaintenanceWorkOrderService.list()')
  })
})

describe('R29 #6 return-alert WhatsApp normalisation', () => {
  it('local Moroccan format becomes wa.me international, implausible is null', () => {
    expect(normalizeWhatsAppPhone('0612345678')).toBe('212612345678')
    expect(`https://wa.me/${normalizeWhatsAppPhone('0612345678')}`).toBe('https://wa.me/212612345678')
    expect(normalizeWhatsAppPhone('+212 612-345-678')).toBe('212612345678')
    expect(normalizeWhatsAppPhone('123')).toBeNull()
    expect(normalizeWhatsAppPhone('')).toBeNull()
    expect(normalizeWhatsAppPhone(undefined)).toBeNull()
  })

  it('popup routes through the normaliser and disables on null (no raw wa.me)', () => {
    const popup = read('../admin/src/components/ReturnAlertsPopup.tsx')
    expect(popup).toContain('import { normalizeWhatsAppPhone } from \'@/utils/whatsapp\'')
    expect(popup).toContain('const waPhone = normalizeWhatsAppPhone(alert.clientPhone)')
    expect(popup).toContain('disabled={!waPhone}')
    expect(popup).toContain('https://wa.me/${waPhone}')
    expect(popup).not.toContain('wa.me/${alert.clientPhone')
  })
})

describe('R29 #4 restore script guards (no real restore)', () => {
  const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex')
  let root = ''
  let backupDir = ''
  let backupName = ''
  let cdnDir = ''
  let manifest: any

  const runRestore = (args: string[], extraEnv: Record<string, string> = {}) => spawnSync(
    process.execPath,
    [path.join(process.cwd(), '..', 'scripts', 'restore.mjs'), ...args],
    {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        BC_BACKUP_DB_URI: '',
        BC_DB_URI: '',
        BC_BACKUP_DB_NAME: '',
        BC_BACKUP_DIR: path.join(root, 'backups'),
        BC_BACKUP_CDN_DIR: cdnDir,
        ...extraEnv,
      },
    },
  )

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r29-restore-'))
    backupName = 'ga-backup-2026-12-29_03-00-00-000Z'
    backupDir = path.join(root, 'backups', backupName)
    cdnDir = path.join(root, 'cdn')
    fs.mkdirSync(path.join(backupDir, 'files', 'cdn', 'docs'), { recursive: true })
    const archive = Buffer.from('fake-archive-bytes-for-preflight-only')
    fs.writeFileSync(path.join(backupDir, 'db.archive.gz'), archive)
    const fileBody = 'identity-file-body'
    fs.writeFileSync(path.join(backupDir, 'files', 'cdn', 'docs', 'id.txt'), fileBody)
    manifest = {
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
    }
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  })

  afterAll(() => {
    if (root) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('--help exits 0; runbook + package name the script', () => {
    const help = runRestore(['--help'])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('restore.mjs')
    expect(read('../package.json')).toContain('"restore": "node scripts/restore.mjs"')
    const runbook = read('../docs/backup-restore-runbook.md')
    expect(runbook).toContain('scripts/restore.mjs')
    expect(runbook).toContain("--confirm 'ga-backup-")
    expect(runbook).toContain('pre-restore-<timestamp>')
  })

  it('dry-run/preflight verifies counts + manifest and writes nothing', () => {
    for (const mode of ['--preflight', '--dry-run']) {
      const res = runRestore([backupDir, mode])
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('docs=3')
      expect(res.stdout).toContain('"cars":2')
      expect(res.stdout).toContain('files verified against manifest: 1 file(s)')
      expect(res.stdout).toContain('nothing written, nothing dropped')
      // R30: confirm names backup+target (db@host+cdn), not backup alone.
      expect(res.stdout).toContain(`--confirm '${backupName}@bookcars@<target-host>+${cdnDir}'`)
    }
    // Nothing landed: no CDN dir, no snapshot, no lock.
    expect(fs.existsSync(cdnDir)).toBe(false)
    expect(fs.readdirSync(path.join(root, 'backups'))).toEqual([backupName])
  })

  it('execute refuses without --confirm, and with a wrong confirm name', () => {
    const uri = { BC_DB_URI: 'mongodb://127.0.0.1:1/bookcars' }
    const noConfirm = runRestore([backupDir], uri)
    expect(noConfirm.status).toBe(1)
    expect(noConfirm.stderr).toContain(`--confirm '${backupName}@bookcars@127.0.0.1:1+${cdnDir}'`)

    const wrong = runRestore([backupDir, '--confirm', 'ga-backup-1999-01-01_00-00-00-000Z'], uri)
    expect(wrong.status).toBe(1)
    expect(wrong.stderr).toContain('does not name the backup+target being restored')

    // R30: the old R29 backup-only confirm form refuses too.
    const backupOnly = runRestore([backupDir, '--confirm', backupName], uri)
    expect(backupOnly.status).toBe(1)
    expect(backupOnly.stderr).toContain('does not name the backup+target being restored')

    expect(fs.existsSync(cdnDir)).toBe(false)
    expect(fs.readdirSync(path.join(root, 'backups'))).toEqual([backupName])
  })

  it('tampered files entry refuses preflight before any drop', () => {
    const file = path.join(backupDir, 'files', 'cdn', 'docs', 'id.txt')
    fs.writeFileSync(file, 'tampered-body!')
    try {
      const res = runRestore([backupDir, '--preflight'])
      expect(res.status).toBe(1)
      expect(res.stderr).toContain('preflight FAILED')
      expect(res.stderr).toMatch(/sha256 mismatch|size .* != manifest/)
    } finally {
      fs.writeFileSync(file, 'identity-file-body')
    }
    expect(runRestore([backupDir, '--preflight']).status).toBe(0)
  })

  it('unverified manifest refuses; --allow-unverified is the explicit ack', () => {
    const manifestPath = path.join(backupDir, 'manifest.json')
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, status: 'failed' }, null, 2))
    try {
      const refused = runRestore([backupDir, '--preflight'])
      expect(refused.status).toBe(1)
      expect(refused.stderr).toContain('not verified')
      const acked = runRestore([backupDir, '--preflight', '--allow-unverified'])
      expect(acked.status).toBe(0)
    } finally {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    }
  })

  it('pure helpers: confirm decision, manifest gate, snapshot naming', async () => {
    const lib = await import('../../scripts/backup-lib.mjs')
    const target = { backupName: 'ga-backup-x', targetDbName: 'bookcars', targetHost: 'mongo:27017', targetCdnDir: '/var/www/cdn/bookcars' }
    expect(lib.evaluateRestoreConfirm({ ...target, dryRun: true }).ok).toBe(true)
    expect(lib.evaluateRestoreConfirm({ ...target }).ok).toBe(false)
    expect(lib.evaluateRestoreConfirm({ ...target, confirm: 'other' }).ok).toBe(false)
    expect(lib.evaluateRestoreConfirm({ ...target, confirm: 'ga-backup-x' }).ok).toBe(false)
    expect(lib.evaluateRestoreConfirm({ ...target, confirm: lib.restoreConfirmToken(target) }).ok).toBe(true)
    expect(lib.restoreManifestFailures(manifest, { targetDbName: 'bookcars' })).toEqual([])
    expect(lib.restoreManifestFailures(manifest, { targetDbName: 'otherdb' }).join(' ')).toContain('does not match')
    expect(lib.restoreManifestFailures({ ...manifest, db: { ...manifest.db, totalDocs: 99 } }, {}).join(' '))
      .toContain('totalDocs')
    const snapshotName = lib.preRestoreDirName(new Date('2026-12-29T04:05:06.000Z'))
    expect(snapshotName).toBe('pre-restore-2026-12-29_04-05-06-000Z')
    expect(lib.isBackupDirName(snapshotName)).toBe(false)

    const script = read('../scripts/restore.mjs')
    // Ordering guard: snapshot completes before the destructive restore.
    const snapshotDone = script.indexOf('snapshot complete')
    const destructive = script.indexOf('await restoreArchive(')
    expect(snapshotDone).toBeGreaterThan(-1)
    expect(destructive).toBeGreaterThan(snapshotDone)
    expect(script).toContain('POST-RESTORE VERIFICATION FAILED')
    expect(script).toContain('compareCounts(manifest.db.collections, restoredCounts)')
  })
})
