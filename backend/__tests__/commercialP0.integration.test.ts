import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as types from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import User from '../src/models/User'
import Notification from '../src/models/Notification'
import NotificationCounter from '../src/models/NotificationCounter'
import PlatformSubscription from '../src/models/PlatformSubscription'
import SubscriptionInvoice from '../src/models/SubscriptionInvoice'
import SubscriptionPayment from '../src/models/SubscriptionPayment'
import Counter from '../src/models/Counter'
import {
  commercialConfigFromEnv,
  deriveSubscriptionState,
  enforcementDecision,
  evaluatePreflight,
  isDeliverableEmail,
  smtpStatus,
} from '../src/utils/commercial'
import * as testHelper from './testHelper'

/**
 * Commercial P0: subscription cash ledger (trial/invoice/cash/
 * reactivate), warn-only enforcement default, SMTP readiness
 * honesty, go-live pre-flight gate, public pricing.
 */

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const userIds: mongoose.Types.ObjectId[] = []
let adminToken: string
let supplierToken: string
let customerToken: string
let supplierId: string

const makeUser = async (label: string, type: types.UserType) => {
  const row = await new User({
    email: `commercial-${label}-${suffix}@test.bookcars.ma`,
    fullName: `Commercial ${label}`,
    language: 'en',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
    avatar: 'avatar.jpg',
  }).save()
  userIds.push(row._id)
  return row
}

beforeAll(async () => {
  testHelper.initializeLogger()
  await databaseHelper.connect(env.DB_URI, false, false)
  const admin = await makeUser('admin', types.UserType.Admin)
  const supplier = await makeUser('agency', types.UserType.Supplier)
  const customer = await makeUser('customer', types.UserType.User)
  supplierId = supplier._id.toString()
  adminToken = await authHelper.encryptJWT({ id: admin._id.toString() })
  supplierToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  customerToken = await authHelper.encryptJWT({ id: customer._id.toString() })
})

afterAll(async () => {
  await SubscriptionPayment.deleteMany({})
  await SubscriptionInvoice.deleteMany({})
  await PlatformSubscription.deleteMany({})
  await Counter.deleteMany({ name: 'subscription-invoice' })
  await Notification.deleteMany({ user: { $in: userIds } })
  await NotificationCounter.deleteMany({ user: { $in: userIds } })
  await User.deleteMany({ _id: { $in: userIds } })
  await databaseHelper.close()
})

describe('Commercial config defaults (unit)', () => {
  it('founding price ruled for start (19 Dec 2026): 149, setup waived, warn-only, entity incomplete by default', () => {
    const config = commercialConfigFromEnv({})
    expect(config.monthlyAmount).toBe(149)
    expect(config.setupAmount).toBe(0)
    expect(config.priceRuled).toBe(true)
    expect(config.enforcement).toBe('warn')
    expect(config.entity.complete).toBe(false)
    expect(config.manualPayment.ribConfigured).toBe(false)
  })

  it('a typo enforcement value can never lock anyone out', () => {
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_ENFORCEMENT: 'ENFORCE!!' }).enforcement).toBe('warn')
    expect(commercialConfigFromEnv({ BC_SUBSCRIPTION_ENFORCEMENT: 'enforce' }).enforcement).toBe('enforce')
  })

  it('warn mode always allows; enforce blocks only paused/suspended/cancelled', () => {
    const now = new Date()
    const suspended = { status: 'suspended' as const }
    expect(enforcementDecision(suspended, now, { enforcement: 'warn', graceDays: 14 }).allowed).toBe(true)
    expect(enforcementDecision(suspended, now, { enforcement: 'warn', graceDays: 14 }).warning).toBeTruthy()
    expect(enforcementDecision(suspended, now, { enforcement: 'enforce', graceDays: 14 }).allowed).toBe(false)
    expect(enforcementDecision({ status: 'active' as const }, now, { enforcement: 'enforce', graceDays: 14 }).allowed).toBe(true)
    expect(enforcementDecision(null, now, { enforcement: 'enforce', graceDays: 14 }).allowed).toBe(true)
  })

  it('past-due derives grace, never auto-suspends', () => {
    const now = new Date('2026-12-17T00:00:00Z')
    const derived = deriveSubscriptionState(
      { status: 'active', nextDueAt: new Date('2026-12-01T00:00:00Z') },
      now,
      14,
    )
    expect(derived.status).toBe('grace')
    expect(derived.dunningStage).toBe('grace')
    expect(derived.daysOverdue).toBe(16)
  })

  it('SMTP catcher is honest; real needs credentials; no secrets in shape', () => {
    const catcher = smtpStatus({ host: 'mailpit', port: 1025, user: 'x', pass: 'y', from: 'no-reply@example.ma' })
    expect(catcher.mode).toBe('catcher')
    expect(catcher.deliversToRealInboxes).toBe(false)
    expect(catcher.warnings).toContain('smtp-catcher-only')
    const real = smtpStatus({ host: 'smtp.example.ma', port: 587, user: 'real-user', pass: 'real-pass-value', from: 'no-reply@example.ma' })
    expect(real.mode).toBe('real')
    expect(real.deliversToRealInboxes).toBe(true)
    expect(JSON.stringify(real)).not.toContain('real-pass-value')
    expect(JSON.stringify(real)).not.toContain('real-user')
  })

  it('preflight separates blocking from warning', () => {
    const result = evaluatePreflight({
      testCarsAvailable: 2,
      availableCars: 0,
      testLocations: 1,
      seedSupplierPresent: true,
      seedSupplierPubliclyListed: false,
      whatsappConfigured: false,
      whatsappIsTest: true,
      ribConfigured: false,
      ribIsTest: false,
      fiscalComplete: false,
      insuranceExtrasPricedCars: 3,
      smtp: smtpStatus({ host: 'mailpit', port: 1025, from: 'no-reply@example.ma' }),
      stripeEnabled: false,
      paypalEnabled: false,
      brandName: 'Gestion Auto',
      contactEmail: 'info@fleetrent.local',
      entityComplete: false,
      legalReviewed: false,
      priceRuled: false,
      subscriptionStatus: 'none',
      backupLastAt: '',
      now: new Date(),
    })
    expect(result.ready).toBe(false)
    expect(result.blockingFailures).toBeGreaterThanOrEqual(4)
    expect(result.warnings).toBeGreaterThanOrEqual(4)
    expect(result.checks.find((c) => c.id === 'seed-supplier')?.status).toBe('pass')
    // The exact prod placeholder must block go-live, not pass unseen.
    expect(result.checks.find((c) => c.id === 'contact-email')?.status).toBe('fail')
    expect(result.checks.find((c) => c.id === 'contact-email')?.severity).toBe('blocking')
  })

  it('placeholder contact/from emails are not deliverable', () => {
    expect(isDeliverableEmail('info@fleetrent.local')).toBe(false)
    expect(isDeliverableEmail('info@agency.test')).toBe(false)
    expect(isDeliverableEmail('info@example.com')).toBe(false)
    expect(isDeliverableEmail('')).toBe(false)
    expect(isDeliverableEmail('contact@agency.ma')).toBe(true)
    const deadFrom = smtpStatus({ host: 'smtp-relay.brevo.com', port: 587, user: 'u', pass: 'p', from: 'no-reply@fleetrent.local' })
    expect(deadFrom.deliversToRealInboxes).toBe(false)
    expect(deadFrom.warnings).toContain('smtp-from-invalid')
  })
})

describe('Commercial API (HTTP)', () => {
  it('public pricing is honest and exposes no RIB', async () => {
    const res = await appRequest(app).get('/api/commercial/pricing')
    expect(res.status).toBe(200)
    expect(res.body.monthlyAmount).toBeGreaterThan(0)
    expect(res.body.collection).toBe('manual-cash-or-transfer')
    expect(JSON.stringify(res.body)).not.toMatch(/rib/i)
    // A .local/test contact is never published as the public CTA.
    expect(res.body.contactEmail || '').not.toMatch(/\.(local|test|invalid)$/)
  })

  it('status requires agency/admin; customers and anonymous are refused', async () => {
    expect((await appRequest(app).get('/api/commercial/status')).status).toBe(403)
    expect((await appRequest(app).get('/api/commercial/status').set(env.X_ACCESS_TOKEN, customerToken)).status).toBe(403)
    const ok = await appRequest(app).get('/api/commercial/status').set(env.X_ACCESS_TOKEN, supplierToken)
    expect(ok.status).toBe(200)
    expect(ok.body.config.enforcement).toBe('warn')
    expect(JSON.stringify(ok.body)).not.toContain(env.SMTP_PASS)
  })

  it('admin creates licence; agency cannot write its own licence', async () => {
    const denied = await appRequest(app)
      .post('/api/commercial/subscription')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(denied.status).toBe(403)
    const created = await appRequest(app)
      .post('/api/commercial/subscription')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ supplier: supplierId })
    expect(created.status).toBe(200)
    expect(created.body.status).toBe('trial')
    expect(created.body.monthlyAmount).toBe(149)
    expect(created.body.setupAmount).toBe(0)
  })

  it('invoice + cash payment pays, extends and reactivates; replay is idempotent', async () => {
    const invoiceRes = await appRequest(app)
      .post('/api/commercial/invoices')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({})
    expect(invoiceRes.status).toBe(201)
    expect(invoiceRes.body.number).toMatch(/^SUB-\d{4}-\d{6}$/)
    expect(invoiceRes.body.totalAmount).toBe(149) // 149 monthly, setup waived (19 Dec ruling)
    // Entity placeholders are empty in test env: honest, not invented.
    expect(invoiceRes.body.entityComplete).toBe(false)

    const paused = await appRequest(app)
      .post('/api/commercial/subscription/transition')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ action: 'pause' })
    expect(paused.body.status).toBe('paused')

    const payload = {
      amount: 149,
      method: 'cash',
      invoice: invoiceRes.body._id,
      reference: 'cash-001',
      idempotencyKey: `commercial-test-${suffix}`,
    }
    const paid = await appRequest(app)
      .post('/api/commercial/payments')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(payload)
    expect(paid.status).toBe(201)
    expect(paid.body.invoice.status).toBe('paid')
    expect(paid.body.subscription.status).toBe('active')
    expect(paid.body.subscription.setupPaidAt).toBeFalsy() // setup waived: nothing to mark paid

    const replay = await appRequest(app)
      .post('/api/commercial/payments')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(payload)
    expect(replay.status).toBe(200)
    expect(replay.body.idempotentReplay).toBe(true)
    const payments = await SubscriptionPayment.find({ idempotencyKey: payload.idempotencyKey })
    expect(payments).toHaveLength(1)
  })

  it('hardening 17 Dec: void/paid/overpay/currency/future payments refused, issue replay idempotent', async () => {
    // Issue with a stable key; replay returns the same invoice, no duplicate.
    const issueKey = `issue-test-${suffix}`
    const first = await appRequest(app)
      .post('/api/commercial/invoices')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ idempotencyKey: issueKey })
    expect(first.status).toBe(201)
    const replay = await appRequest(app)
      .post('/api/commercial/invoices')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({ idempotencyKey: issueKey })
    expect(replay.status).toBe(200)
    expect(replay.body._id).toBe(first.body._id)
    expect(replay.body.number).toBe(first.body.number)
    const issued = await SubscriptionInvoice.find({ idempotencyKey: issueKey })
    expect(issued).toHaveLength(1)

    const invoiceId = first.body._id
    const total = first.body.totalAmount
    const pay = (payload: Record<string, unknown>) => appRequest(app)
      .post('/api/commercial/payments')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send(payload)

    // Overpayment refused, nothing recorded.
    const over = await pay({ amount: total + 1, method: 'cash', invoice: invoiceId, idempotencyKey: `over-${suffix}` })
    expect(over.status).toBe(409)
    // Currency mismatch refused.
    const fx = await pay({ amount: total, method: 'cash', invoice: invoiceId, currency: 'EUR', idempotencyKey: `fx-${suffix}` })
    expect(fx.status).toBe(400)
    // Future-dated cash refused (would grant free months).
    const future = await pay({
      amount: total,
      method: 'cash',
      invoice: invoiceId,
      receivedAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      idempotencyKey: `future-${suffix}`,
    })
    expect(future.status).toBe(400)
    expect(await SubscriptionPayment.countDocuments({ invoice: invoiceId })).toBe(0)

    // Void invoice cannot be paid or flipped to paid.
    await SubscriptionInvoice.updateOne({ _id: invoiceId }, { $set: { status: 'void' } })
    const voidPay = await pay({ amount: total, method: 'cash', invoice: invoiceId, idempotencyKey: `void-${suffix}` })
    expect(voidPay.status).toBe(409)
    const voidRow = await SubscriptionInvoice.findById(invoiceId).lean()
    expect(voidRow?.status).toBe('void')
    expect(voidRow?.paidAmount).toBe(0)

    // Restore, pay in full once; a second payment with a fresh key is
    // refused, and the same key with a different amount is a mismatch.
    await SubscriptionInvoice.updateOne({ _id: invoiceId }, { $set: { status: 'issued' } })
    const paid = await pay({ amount: total, method: 'cash', invoice: invoiceId, idempotencyKey: `pay-${suffix}` })
    expect(paid.status).toBe(201)
    expect(paid.body.invoice.status).toBe('paid')
    const again = await pay({ amount: total, method: 'cash', invoice: invoiceId, idempotencyKey: `again-${suffix}` })
    expect(again.status).toBe(409)
    const mismatch = await pay({ amount: 1, method: 'cash', invoice: invoiceId, idempotencyKey: `pay-${suffix}` })
    expect(mismatch.status).toBe(409)
    expect(await SubscriptionPayment.countDocuments({ invoice: invoiceId })).toBe(1)
    const paidRow = await SubscriptionInvoice.findById(invoiceId).lean()
    expect(paidRow?.paidAmount).toBe(total)
  })

  it('dunning notifies agency staff in-app and is idempotent per day', async () => {
    // Force overdue: next due in the past.
    await PlatformSubscription.updateOne({}, {
      $set: { status: 'active', nextDueAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) },
      $unset: { lastDunningAt: 1, lastDunningStage: 1 },
    })
    const first = await appRequest(app)
      .post('/api/commercial/dunning/run')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({})
    expect(first.status).toBe(200)
    expect(first.body.stage).toBe('grace')
    expect(first.body.notified).toBeGreaterThanOrEqual(1)
    const second = await appRequest(app)
      .post('/api/commercial/dunning/run')
      .set(env.X_ACCESS_TOKEN, adminToken)
      .send({})
    expect(second.body.notified).toBe(0)
    const notes = await Notification.find({ user: supplierId })
    expect(notes.length).toBeGreaterThanOrEqual(1)
  })

  it('preflight and smtp-status are agency-readable, secret-free', async () => {
    const preflight = await appRequest(app)
      .get('/api/commercial/preflight')
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(preflight.status).toBe(200)
    expect(Array.isArray(preflight.body.checks)).toBe(true)
    expect(preflight.body.checks.map((c: { id: string }) => c.id)).toContain('smtp')
    expect(JSON.stringify(preflight.body)).not.toContain(env.SMTP_PASS)
    const smtp = await appRequest(app)
      .get('/api/commercial/smtp-status')
      .set(env.X_ACCESS_TOKEN, supplierToken)
    expect(smtp.status).toBe(200)
    expect(['real', 'catcher', 'ci-test', 'unconfigured']).toContain(smtp.body.mode)
    expect(JSON.stringify(smtp.body)).not.toContain(env.SMTP_PASS)
  })

  it('smtp-test is platform-admin only', async () => {
    const denied = await appRequest(app)
      .post('/api/commercial/smtp-test')
      .set(env.X_ACCESS_TOKEN, supplierToken)
      .send({})
    expect(denied.status).toBe(403)
  })
})
