import 'dotenv/config'
import { jest } from '@jest/globals'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import fs from 'node:fs'
import asyncFs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../src/config/env.config'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import { clientCreditBalance } from '../src/utils/clientCredit'
import { sweepExpiredTempUploads, TEMP_UPLOAD_SWEEP_MAX_AGE_MS } from '../src/utils/tempLicenseSweep'
import { createLicenseCapabilityFilename } from '../src/utils/tempFileCapability'
import User from '../src/models/User'
import Car from '../src/models/Car'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import CashSession from '../src/models/CashSession'
import ClientCredit from '../src/models/ClientCredit'
import MaintenanceExpense from '../src/models/MaintenanceExpense'
import MaintenanceExpenseAudit from '../src/models/MaintenanceExpenseAudit'
import MaintenanceExpensePayment from '../src/models/MaintenanceExpensePayment'

// GA R32 ops lane — gap-hunt #2 + #4 + #7.
//  #2 age sweep over ALL temp upload stores (five CDN temp dirs +
//     licences by capability expiry + prefixed tmpdir leaks),
//     referenced files never deleted, young files kept.
//  #4 per-record money histories are one bounded page with the
//     whole-book total/balance pinned; the credit balance is an
//     aggregate, identical to the derived-from-entries balance.
//  #7 commercial pricing joins the search bucket, signout gets its
//     own bucket, and a route-table pin asserts every
//     unauthenticated route carries a limiter.
// Same harness as r13wbGroupA: mocked Redis token bucket (the real
// client would fail open in the test env), mocked Stripe/mailer,
// real Mongo-backed app imported after the mocks register.
const mockBuckets = new Map<string, { tokens: number, lastTime: number }>()
const mockRedis = {
  eval: async (_script: string, _numKeys: number, key: string, capacity: number, refillRateMs: number, now: number) => {
    let bucket = mockBuckets.get(key)
    if (!bucket) {
      bucket = { tokens: capacity, lastTime: now }
      mockBuckets.set(key, bucket)
    } else {
      const passed = now - bucket.lastTime
      const add = Math.floor(passed / refillRateMs)
      if (add > 0) {
        bucket.tokens = Math.min(capacity, bucket.tokens + add)
        bucket.lastTime += add * refillRateMs
      }
    }
    if (bucket.tokens > 0) {
      bucket.tokens -= 1
      return [1, bucket.tokens]
    }
    return [0, bucket.tokens]
  },
  on: () => undefined,
  quit: async () => undefined,
  disconnect: () => undefined,
  get: async () => null,
  set: async () => 'OK',
  del: async () => 0,
  expire: async () => 0,
  hgetall: async () => ({}),
  hmget: async () => [],
  hmset: async () => 'OK',
  exists: async () => 0,
  keys: async () => [],
}
jest.unstable_mockModule('../src/config/redis.js', () => ({
  default: mockRedis,
  redis: mockRedis,
}))
jest.unstable_mockModule('../src/payment/stripe.js', () => ({
  default: {
    checkout: { sessions: { retrieve: jest.fn(), create: jest.fn() } },
    customers: { list: jest.fn(), create: jest.fn() },
    paymentIntents: { create: jest.fn(), retrieve: jest.fn() },
    refunds: { create: jest.fn() },
    charges: { retrieve: jest.fn() },
    webhooks: { constructEvent: jest.fn() },
  },
}))
jest.unstable_mockModule('../src/utils/mailHelper.js', () => ({
  sendMail: jest.fn(async () => ({})),
}))

let app: any
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const hour = 3600000
let supplier: any
let otherSupplier: any
let client: any
let token = ''
let otherToken = ''
const userIds: mongoose.Types.ObjectId[] = []
const carIds: mongoose.Types.ObjectId[] = []
const locationIds: mongoose.Types.ObjectId[] = []
const locationValueIds: mongoose.Types.ObjectId[] = []
let sweepRoot = ''

const makeUser = async (label: string, type: bookcarsTypes.UserType, extra: Record<string, unknown> = {}) => {
  const row = await User.create({
    email: `r32ops-${label}-${suffix}@test.bookcars.ma`,
    fullName: `R32Ops ${label}`, language: 'en', type,
    active: true, verified: true, blacklisted: false, payLater: true,
    ...extra,
  } as any)
  userIds.push(row._id)
  return row
}

const exists = async (filepath: string) => {
  try {
    await asyncFs.access(filepath)
    return true
  } catch {
    return false
  }
}

const seedFile = async (dir: string, name: string, ageMs: number) => {
  const filepath = path.join(dir, name)
  await asyncFs.writeFile(filepath, 'r32ops')
  const when = new Date(Date.now() - ageMs)
  await asyncFs.utimes(filepath, when, when)
  return filepath
}

beforeAll(async () => {
  app = (await import('../src/app')).default
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('supplier', bookcarsTypes.UserType.Supplier)
  token = await authHelper.encryptJWT({ id: supplier._id.toString() })
  otherSupplier = await makeUser('other', bookcarsTypes.UserType.Supplier)
  otherToken = await authHelper.encryptJWT({ id: otherSupplier._id.toString() })
  client = await makeUser('client', bookcarsTypes.UserType.User)
  sweepRoot = await asyncFs.mkdtemp(path.join(os.tmpdir(), 'ga-r32ops-'))
})

afterAll(async () => {
  await ClientCredit.deleteMany({ supplier: { $in: [supplier._id, otherSupplier._id] } })
  await MaintenanceExpensePayment.deleteMany({ supplier: { $in: [supplier._id, otherSupplier._id] } })
  await MaintenanceExpenseAudit.deleteMany({ supplier: { $in: [supplier._id, otherSupplier._id] } })
  await MaintenanceExpense.deleteMany({ supplier: { $in: [supplier._id, otherSupplier._id] } })
  await CashSession.deleteMany({ supplier: supplier._id })
  await Car.deleteMany({ _id: { $in: carIds } })
  await Location.deleteMany({ _id: { $in: locationIds } })
  await LocationValue.deleteMany({ _id: { $in: locationValueIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  if (sweepRoot) {
    await asyncFs.rm(sweepRoot, { recursive: true, force: true })
  }
  await databaseHelper.close()
})

beforeEach(() => {
  mockBuckets.clear()
})

describe('R32 #2 — temp upload age sweep over every store, referenced-safe', () => {
  it('deletes old, keeps young and referenced in all six CDN temp dirs + prefixed tmpdir leaks', async () => {
    const kinds = ['users', 'cars', 'locations', 'contracts', 'licenses', 'maintenance'] as const
    const dirs: Record<string, string> = {}
    for (const kind of [...kinds, 'tmp', 'permanent']) {
      dirs[kind] = path.join(sweepRoot, kind)
      await asyncFs.mkdir(dirs[kind], { recursive: true })
    }
    const oldAge = TEMP_UPLOAD_SWEEP_MAX_AGE_MS + hour
    const youngAge = hour
    const referencedName = (kind: string) => `r32ops-referenced-${kind}-${suffix}.bin`
    // Records pointing at the referenced temp names (the legacy /
    // partial-save shape the sweep must never break).
    await makeUser('ref-avatar', bookcarsTypes.UserType.User, { avatar: referencedName('users') })
    await makeUser('ref-license', bookcarsTypes.UserType.User, { license: referencedName('licenses') })
    await makeUser('ref-contract', bookcarsTypes.UserType.Supplier, {
      contracts: [{ language: 'fr', file: referencedName('contracts') }],
    })
    const value = await LocationValue.create({ language: 'en', value: `R32Ops ${suffix}` })
    locationValueIds.push(value._id)
    const location = await Location.create({
      country: new mongoose.Types.ObjectId(), values: [value._id], image: referencedName('locations'),
    })
    locationIds.push(location._id)
    const car = await Car.create({
      name: `R32Ops car ${suffix}`, supplier: supplier._id, minimumAge: 21,
      locations: [location._id], dailyPrice: 100, deposit: 0, available: true,
      type: bookcarsTypes.CarType.Diesel, gearbox: bookcarsTypes.GearboxType.Automatic,
      aircon: true, seats: 5, doors: 4, fuelPolicy: bookcarsTypes.FuelPolicy.FreeTank,
      mileage: -1, cancellation: 0, amendments: 0, theftProtection: 0,
      collisionDamageWaiver: 0, fullInsurance: 0, additionalDriver: 0,
      range: bookcarsTypes.CarRange.Midi, multimedia: [], rating: 5, blockOnPay: true,
      dateBasedPrices: [], image: referencedName('cars'),
    } as any)
    carIds.push(car._id)
    await MaintenanceExpense.create({
      supplier: supplier._id, date: new Date(), type: bookcarsTypes.MaintenanceExpenseType.Oil,
      amount: 10, paidAmount: 0, receipt: referencedName('maintenance'),
    })

    for (const kind of kinds) {
      await seedFile(dirs[kind], `old-${suffix}.bin`, oldAge)
      await seedFile(dirs[kind], `young-${suffix}.bin`, youngAge)
      await seedFile(dirs[kind], referencedName(kind), oldAge)
    }
    // Licence capability rules: expired capability dies even with a
    // fresh mtime; a live capability survives an old mtime; a stale
    // plain name older than TOKEN_EXPIRE_AT dies (R13 rule).
    const expiredCap = `r32ops-nonce.${Math.floor(Date.now() / 1000) - 3600}.r32ops-signature.pdf`
    const liveCap = createLicenseCapabilityFilename('.pdf')
    await seedFile(dirs.licenses, expiredCap, youngAge)
    await seedFile(dirs.licenses, liveCap, oldAge)
    await seedFile(dirs.licenses, `stale-plain-${suffix}.pdf`, (env.TOKEN_EXPIRE_AT + 3600) * 1000)
    // A subdirectory and (where the OS allows) a symlink out of the
    // store are never touched.
    await asyncFs.mkdir(path.join(dirs.users, `nested-${suffix}`))
    const outside = await seedFile(dirs.permanent, `outside-${suffix}.bin`, oldAge)
    let symlinkMade = false
    try {
      await asyncFs.symlink(outside, path.join(dirs.users, `link-${suffix}.bin`))
      symlinkMade = true
    } catch {
      symlinkMade = false
    }
    // Prefixed tmpdir leaks; an unprefixed old file is not ours.
    await seedFile(dirs.tmp, 'ga-contract-old-leak', oldAge)
    await seedFile(dirs.tmp, 'ga-inspect-old-leak', oldAge)
    await seedFile(dirs.tmp, 'ga-contract-young-leak', youngAge)
    await seedFile(dirs.tmp, `someone-elses-${suffix}`, oldAge)

    const result = await sweepExpiredTempUploads({
      dirs: {
        users: dirs.users, cars: dirs.cars, locations: dirs.locations,
        contracts: dirs.contracts, licenses: dirs.licenses, maintenance: dirs.maintenance,
      },
      tmpDir: dirs.tmp,
    })

    for (const kind of kinds) {
      expect(await exists(path.join(dirs[kind], `old-${suffix}.bin`))).toBe(false)
      expect(await exists(path.join(dirs[kind], `young-${suffix}.bin`))).toBe(true)
      expect(await exists(path.join(dirs[kind], referencedName(kind)))).toBe(true)
      expect(result.byKind[kind]).toBe(kind === 'licenses' ? 3 : 1)
    }
    expect(await exists(path.join(dirs.licenses, expiredCap))).toBe(false)
    expect(await exists(path.join(dirs.licenses, liveCap))).toBe(true)
    expect(await exists(path.join(dirs.licenses, `stale-plain-${suffix}.pdf`))).toBe(false)
    expect(result.keptReferenced).toBe(6)
    expect(await exists(path.join(dirs.users, `nested-${suffix}`))).toBe(true)
    expect(await exists(outside)).toBe(true)
    if (symlinkMade) {
      expect(await exists(path.join(dirs.users, `link-${suffix}.bin`))).toBe(true)
    }
    expect(result.byKind.tmpdir).toBe(2)
    expect(await exists(path.join(dirs.tmp, 'ga-contract-old-leak'))).toBe(false)
    expect(await exists(path.join(dirs.tmp, 'ga-inspect-old-leak'))).toBe(false)
    expect(await exists(path.join(dirs.tmp, 'ga-contract-young-leak'))).toBe(true)
    expect(await exists(path.join(dirs.tmp, `someone-elses-${suffix}`))).toBe(true)
    // A save referencing a young temp file still succeeds after a
    // sweep: the file is there to rename into permanent storage.
    const youngReceipt = path.join(dirs.maintenance, `young-${suffix}.bin`)
    const saved = path.join(dirs.permanent, `saved-receipt-${suffix}.bin`)
    await asyncFs.rename(youngReceipt, saved)
    expect(await exists(saved)).toBe(true)
  })

  it('a missing store dir sweeps zero, and the checkout tick calls the all-store sweep', async () => {
    const result = await sweepExpiredTempUploads({
      dirs: { users: path.join(sweepRoot, 'does-not-exist') },
      tmpDir: false,
      referencedNames: {},
    })
    expect(result.total).toBe(0)
    const here = path.dirname(url.fileURLToPath(import.meta.url))
    const sweeper = fs.readFileSync(path.join(here, '../src/utils/checkoutSweeper.ts'), 'utf8')
    expect(sweeper).toContain('sweepExpiredTempUploads()')
    expect(sweeper).toContain('tempUploadsSwept')
  })
})

describe('R32 #4 — per-record money histories: bounded page, whole-book totals', () => {
  it('client credit: page of entries, total pinned, aggregate balance identical to derived', async () => {
    const seeded: Array<{ kind: string, amount: number, currency: string }> = []
    const docs: any[] = []
    for (let i = 0; i < 60; i++) {
      const kind = i % 3 === 2 ? 'apply' : 'grant'
      const amount = kind === 'grant' ? 10.25 : 4.5
      seeded.push({ kind, amount, currency: 'MAD' })
      docs.push({
        supplier: supplier._id, client: client._id, kind, amount,
        currency: 'MAD', reason: `r32ops ${i}`,
        createdAt: new Date(Date.now() - (60 - i) * 60000),
        updatedAt: new Date(Date.now() - (60 - i) * 60000),
      })
    }
    seeded.push({ kind: 'grant', amount: 999, currency: 'EUR' })
    docs.push({
      supplier: supplier._id, client: client._id, kind: 'grant', amount: 999,
      currency: 'EUR', reason: 'r32ops eur',
      createdAt: new Date(), updatedAt: new Date(),
    })
    await ClientCredit.insertMany(docs)
    const expected = clientCreditBalance(seeded as never, 'MAD')

    const page1 = await appRequest(app)
      .get(`/api/client-credits/${client._id}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(page1.status).toBe(200)
    expect(page1.body.entries).toHaveLength(50)
    expect(page1.body.total).toBe(61)
    expect(page1.body.page).toBe(1)
    expect(page1.body.size).toBe(50)
    expect(page1.body.balance).toBe(expected)

    const page2 = await appRequest(app)
      .get(`/api/client-credits/${client._id}?page=2&size=50`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(page2.status).toBe(200)
    expect(page2.body.entries).toHaveLength(11)
    expect(page2.body.total).toBe(61)
    expect(page2.body.balance).toBe(expected)
    const ids1 = new Set(page1.body.entries.map((e: any) => String(e._id)))
    expect(page2.body.entries.every((e: any) => !ids1.has(String(e._id)))).toBe(true)

    for (const bad of ['page=0', 'size=101', 'size=abc']) {
      const res = await appRequest(app)
        .get(`/api/client-credits/${client._id}?${bad}`)
        .set(env.X_ACCESS_TOKEN, token)
      expect(res.status).toBe(400)
    }

    // Refund through the aggregate balance + duplicate replay.
    await CashSession.create({
      supplier: supplier._id, account: bookcarsTypes.CashAccountType.Cash,
      currency: 'MAD', openedAt: new Date(Date.now() - hour),
      openingBalance: 10000, status: bookcarsTypes.CashSessionStatus.Open,
    })
    const refundBody = {
      client: client._id.toString(), amount: 20, reason: 'r32ops refund',
      currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
      idempotencyKey: `r32ops-refund-${suffix}`,
    }
    const refund = await appRequest(app)
      .post('/api/client-credits/refund')
      .set(env.X_ACCESS_TOKEN, token)
      .send(refundBody)
    expect(refund.status).toBe(200)
    expect(refund.body.balance).toBe(Math.round((expected - 20) * 100) / 100)
    const replay = await appRequest(app)
      .post('/api/client-credits/refund')
      .set(env.X_ACCESS_TOKEN, token)
      .send(refundBody)
    expect(replay.status).toBe(200)
    expect(replay.body.duplicate).toBe(true)
    expect(replay.body.balance).toBe(Math.round((expected - 20) * 100) / 100)
  })

  it('expense payments + audit: bounded pages tile the whole history, scope held', async () => {
    const expense = await MaintenanceExpense.create({
      supplier: supplier._id, date: new Date(), type: bookcarsTypes.MaintenanceExpenseType.Repair,
      amount: 6000, paidAmount: 0, vendor: `R32Ops ${suffix}`,
    })
    const payments: any[] = []
    const audits: any[] = []
    for (let i = 0; i < 60; i++) {
      payments.push({
        supplier: supplier._id, expense: expense._id,
        date: new Date(Date.now() - (60 - i) * 60000),
        amount: 1, currency: 'MAD', method: bookcarsTypes.RentalPaymentMethod.Cash,
        reference: `r32ops-${i}`,
        createdAt: new Date(Date.now() - (60 - i) * 60000),
        updatedAt: new Date(Date.now() - (60 - i) * 60000),
      })
      audits.push({
        supplier: supplier._id, expense: expense._id,
        action: bookcarsTypes.MaintenanceExpenseAuditAction.Updated,
        reason: `r32ops ${i}`,
        createdAt: new Date(Date.now() - (60 - i) * 60000),
        updatedAt: new Date(Date.now() - (60 - i) * 60000),
      })
    }
    await MaintenanceExpensePayment.insertMany(payments)
    await MaintenanceExpenseAudit.insertMany(audits)

    for (const door of ['payments', 'audit'] as const) {
      const page1 = await appRequest(app)
        .get(`/api/maintenance-expenses/${expense._id}/${door}`)
        .set(env.X_ACCESS_TOKEN, token)
      expect(page1.status).toBe(200)
      expect(page1.body.rows).toHaveLength(50)
      expect(page1.body.total).toBe(60)
      const page2 = await appRequest(app)
        .get(`/api/maintenance-expenses/${expense._id}/${door}?page=2&size=50`)
        .set(env.X_ACCESS_TOKEN, token)
      expect(page2.body.rows).toHaveLength(10)
      expect(page2.body.total).toBe(60)
      const ids1 = new Set(page1.body.rows.map((r: any) => String(r._id)))
      expect(page2.body.rows.every((r: any) => !ids1.has(String(r._id)))).toBe(true)
      const bad = await appRequest(app)
        .get(`/api/maintenance-expenses/${expense._id}/${door}?size=101`)
        .set(env.X_ACCESS_TOKEN, token)
      expect(bad.status).toBe(400)
    }
    // Newest payment first, as before.
    const first = await appRequest(app)
      .get(`/api/maintenance-expenses/${expense._id}/payments?size=1`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(first.body.rows[0].reference).toBe('r32ops-59')

    // Another agency sees nothing: payments 404, audit empty page.
    const foreignPayments = await appRequest(app)
      .get(`/api/maintenance-expenses/${expense._id}/payments`)
      .set(env.X_ACCESS_TOKEN, otherToken)
    expect(foreignPayments.status).toBe(404)
    const foreignAudit = await appRequest(app)
      .get(`/api/maintenance-expenses/${expense._id}/audit`)
      .set(env.X_ACCESS_TOKEN, otherToken)
    expect(foreignAudit.status).toBe(200)
    expect(foreignAudit.body.total).toBe(0)
    expect(foreignAudit.body.rows).toHaveLength(0)
  })

  it('admin services consume the paged envelopes', () => {
    const here = path.dirname(url.fileURLToPath(import.meta.url))
    const maint = fs.readFileSync(path.join(here, '../../admin/src/services/MaintenanceExpenseService.ts'), 'utf8')
    expect(maint).toContain('listPaymentsPage')
    expect(maint).toContain('listAuditPage')
    expect(maint).toContain('first.total')
    const credit = fs.readFileSync(path.join(here, '../../admin/src/services/ClientCreditService.ts'), 'utf8')
    expect(credit).toContain('entries: ClientCreditEntry[]')
    expect(credit).toContain('total: number')
  })
})

describe('R32 #7 — pricing + signout rate buckets, route-table pin', () => {
  it('pricing bursts to 429 in the search bucket without draining signout', async () => {
    const statuses: number[] = []
    let limitHeader = ''
    for (let i = 0; i < 65; i++) {
      const res = await appRequest(app)
        .get('/api/commercial/pricing')
        .set('x-test-rate-limit', '1')
      statuses.push(res.status)
      limitHeader = String(res.headers['ratelimit-limit'] || limitHeader)
      if (res.status === 429) {
        break
      }
    }
    expect(statuses[0]).toBe(200)
    expect(statuses).toContain(429)
    expect(limitHeader).toBe('60')
    // Search abuse never drains the signout bucket.
    const signout = await appRequest(app)
      .post('/api/sign-out')
      .set('x-test-rate-limit', '1')
      .send({})
    expect(signout.status).toBe(200)
  })

  it('signout bursts to 429 in its own bucket; normal signout and pricing unaffected', async () => {
    const statuses: number[] = []
    let limitHeader = ''
    for (let i = 0; i < 15; i++) {
      const res = await appRequest(app)
        .post('/api/sign-out')
        .set('x-test-rate-limit', '1')
        .send({})
      statuses.push(res.status)
      limitHeader = String(res.headers['ratelimit-limit'] || limitHeader)
      if (res.status === 429) {
        break
      }
    }
    expect(statuses[0]).toBe(200)
    expect(statuses).toContain(429)
    expect(limitHeader).toBe('10')
    // Signout abuse never drains the search (pricing) bucket.
    const pricing = await appRequest(app)
      .get('/api/commercial/pricing')
      .set('x-test-rate-limit', '1')
    expect(pricing.status).toBe(200)
  })

  it('every unauthenticated route carries a limiter (route-table pin)', () => {
    const here = path.dirname(url.fileURLToPath(import.meta.url))
    const routesDir = path.join(here, '../src/routes')
    const violations: string[] = []
    let registrations = 0
    let pricingChunk = ''
    let signoutChunk = ''
    for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith('.ts'))) {
      const source = fs.readFileSync(path.join(routesDir, file), 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('//'))
        .join('\n')
      const pattern = /\b(?:routes|router)\.(?:route|get|post|put|delete|patch)\s*\(/g
      let match: RegExpExecArray | null
      while ((match = pattern.exec(source)) !== null) {
        registrations += 1
        // Balance parens from the registration, following chained
        // .method(...) calls (routes.route(x).post(...)).
        let i = match.index + match[0].length
        let depth = 1
        while (i < source.length && depth > 0) {
          if (source[i] === '(') {
            depth += 1
          } else if (source[i] === ')') {
            depth -= 1
          }
          i += 1
        }
        for (;;) {
          const chained = /^\s*\.(?:get|post|put|delete|patch)\s*\(/.exec(source.slice(i))
          if (!chained) {
            break
          }
          i += chained[0].length
          depth = 1
          while (i < source.length && depth > 0) {
            if (source[i] === '(') {
            depth += 1
          } else if (source[i] === ')') {
            depth -= 1
          }
            i += 1
          }
        }
        const chunk = source.slice(match.index, i)
        if (chunk.includes('routeNames.pricing')) {
          pricingChunk = chunk
        }
        if (chunk.includes('routeNames.signout')) {
          signoutChunk = chunk
        }
        // R36 outbound API: requireApiKey(scope) is the auth guard
        // (scoped API keys, no session) — authenticated, not public.
        const authenticated = /authJwt\.verifyToken(?![A-Za-z])/.test(chunk) || /requireApiKey\(/.test(chunk)
        const limited = /[Rr]ateLimiter/.test(chunk)
        // Named exceptions, each with its reason:
        // - GET /health: the compose liveness probe must never 429.
        // - import perEntity: authJwt.verifyToken is inside the
        //   perEntity helper (asserted below), not the registration.
        const excepted = chunk.includes("'/health'") || chunk.includes('perEntity(')
        if (!authenticated && !limited && !excepted) {
          violations.push(`${file}: ${chunk.replace(/\s+/g, ' ').slice(0, 120)}`)
        }
      }
      if (file === 'importRoutes.ts') {
        expect(source).toContain('const perEntity')
        expect(source.slice(source.indexOf('const perEntity'))).toContain('authJwt.verifyToken')
      }
    }
    expect(registrations).toBeGreaterThan(100)
    expect(violations).toEqual([])
    expect(pricingChunk).toContain('searchRateLimiter')
    expect(signoutChunk).toContain('signoutRateLimiter')
  })
})
