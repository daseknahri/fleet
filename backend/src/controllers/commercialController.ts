import { Request, Response, NextFunction } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import i18n from '../lang/i18n'
import {
  addMonths,
  commercialConfigFromProcessEnv,
  deriveSubscriptionState,
  enforcementDecision,
  evaluatePreflight,
  isDeliverableEmail,
  isTestValue,
  smtpStatus,
  SubscriptionStatus,
} from '../utils/commercial'
import { isSupplierPubliclyListed } from '../utils/publicSupplier'
import { isSeedSupplier } from '../utils/seedGuard'
import { notifyAgencyStaff } from '../utils/staffNotify'
import * as mailHelper from '../utils/mailHelper'
import PlatformSubscription from '../models/PlatformSubscription'
import SubscriptionInvoice from '../models/SubscriptionInvoice'
import SubscriptionPayment from '../models/SubscriptionPayment'
import Counter from '../models/Counter'
import User from '../models/User'
import Car from '../models/Car'
import LocationValue from '../models/LocationValue'
import BankDetails from '../models/BankDetails'
import Notification from '../models/Notification'
import NotificationCounter from '../models/NotificationCounter'

/**
 * Commercial P0 — subscription cash ledger, SMTP readiness and
 * go-live pre-flight. Platform-admin writes, agency reads. Money is
 * manual (cash/transfer recorded by the platform admin); there is no
 * online collection and enforcement is warn-only by default.
 */

export const commercialConfig = commercialConfigFromProcessEnv

export const currentSmtpStatus = () => smtpStatus({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  user: env.SMTP_USER,
  pass: env.SMTP_PASS,
  from: env.SMTP_FROM,
  ci: env.CI,
  declaredMode: env.SMTP_MODE,
  autoVerifyOnSignup: env.AUTO_VERIFY_ON_SIGNUP,
})

/** Agency-side readers: platform admin, supplier (owner), staff. */
export const requireCommercialReader = (req: Request, res: Response, next: NextFunction) => {
  const type = req.user?.type
  // UIUX-roles 17 Dec: subscription/preflight/SMTP state is the agency
  // owner's commercial position (fiscal identity, contact email, TEST
  // blockers). Manager + Accountant read it for their jobs; counter,
  // mechanic and read-only staff must not.
  if (type === bookcarsTypes.UserType.Admin
    || type === bookcarsTypes.UserType.Supplier
    || (type === bookcarsTypes.UserType.Staff
      && (req.agency?.role === bookcarsTypes.AgencyRole.Manager
        || req.agency?.role === bookcarsTypes.AgencyRole.Accountant))) {
    next()
    return
  }
  res.status(403).send({ message: 'Require agency owner, manager, accountant or admin role' })
}

const latestSubscription = () => PlatformSubscription.findOne({}).sort({ createdAt: -1 })

const serializeSubscription = (doc: InstanceType<typeof PlatformSubscription> | null) => {
  if (!doc) {
    return null
  }
  const config = commercialConfig()
  const derived = deriveSubscriptionState(
    doc as unknown as { status: SubscriptionStatus },
    new Date(),
    config.graceDays,
  )
  return {
    ...doc.toObject(),
    derivedStatus: derived.status,
    dunningStage: derived.dunningStage,
    daysOverdue: derived.daysOverdue,
    effectiveGraceEndsAt: derived.effectiveGraceEndsAt,
  }
}

const publicConfig = () => {
  const config = commercialConfig()
  return {
    monthlyAmount: config.monthlyAmount,
    setupAmount: config.setupAmount,
    currency: config.currency,
    trialDays: config.trialDays,
    graceDays: config.graceDays,
    priceRuled: config.priceRuled,
    enforcement: config.enforcement,
    // Never publish a placeholder contact: a dead .local CTA is
    // worse than no CTA (the page falls back to /contact).
    contactEmail: isDeliverableEmail(env.CONTACT_EMAIL) ? env.CONTACT_EMAIL : '',
    brandName: env.WEBSITE_NAME,
  }
}

/** GET /api/commercial/pricing — public, honest founding offer. */
export const getPricing = async (req: Request, res: Response) => {
  res.json({
    ...publicConfig(),
    // Manual collection only at launch: no card checkout is promised.
    collection: 'manual-cash-or-transfer',
    onlinePayment: env.STRIPE_ENABLED || env.PAYPAL_ENABLED,
  })
}

/** GET /api/commercial/status — agency/admin commercial summary. */
export const getStatus = async (req: Request, res: Response) => {
  try {
    const config = commercialConfig()
    const subscription = await latestSubscription()
    const [invoices, payments] = subscription
      ? await Promise.all([
        SubscriptionInvoice.find({ subscription: subscription._id }).sort({ issuedAt: -1 }).limit(24).lean(),
        SubscriptionPayment.find({ subscription: subscription._id }).sort({ receivedAt: -1 }).limit(50).lean(),
      ])
      : [[], []]
    res.json({
      config: {
        ...publicConfig(),
        entity: config.entity,
        manualPayment: config.manualPayment,
        legalReviewed: config.legalReviewed,
      },
      subscription: serializeSubscription(subscription),
      invoices,
      payments,
      smtp: currentSmtpStatus(),
      enforcement: enforcementDecision(
        subscription as unknown as { status: SubscriptionStatus } | null,
        new Date(),
        config,
      ),
    })
  } catch (err) {
    logger.error(`[commercial.getStatus] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

const parseDate = (value: unknown): Date | undefined | null => {
  if (typeof value === 'undefined') {
    return undefined
  }
  if (value === null || value === '') {
    return null
  }
  const date = new Date(String(value))
  return Number.isFinite(date.getTime()) ? date : null
}

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000000

/**
 * POST /api/commercial/subscription — platform admin creates or
 * updates the per-deployment licence. Defaults come from env config
 * (founding 149 + 1000, trial window) and stay editable.
 */
export const upsertSubscription = async (req: Request, res: Response) => {
  try {
    const config = commercialConfig()
    const body = (req.body || {}) as Record<string, unknown>
    const statuses = ['trial', 'active', 'grace', 'paused', 'suspended', 'cancelled']
    if ((typeof body.monthlyAmount !== 'undefined' && !isAmount(body.monthlyAmount))
      || (typeof body.setupAmount !== 'undefined' && !isAmount(body.setupAmount))
      || (typeof body.status !== 'undefined' && !statuses.includes(String(body.status)))
      || (typeof body.supplier !== 'undefined' && body.supplier !== null && !mongoose.isValidObjectId(String(body.supplier)))) {
      res.status(400).send('Invalid subscription')
      return
    }
    let doc = await latestSubscription()
    const now = new Date()
    if (!doc) {
      const trialEndsAt = parseDate(body.trialEndsAt) ?? new Date(now.getTime() + config.trialDays * 24 * 60 * 60 * 1000)
      doc = new PlatformSubscription({
        monthlyAmount: config.monthlyAmount,
        setupAmount: config.setupAmount,
        currency: config.currency,
        status: 'trial',
        trialEndsAt,
        nextDueAt: trialEndsAt,
        createdBy: req.user?._id,
      })
    }
    if (typeof body.supplier !== 'undefined') {
      doc.supplier = body.supplier ? new mongoose.Types.ObjectId(String(body.supplier)) : undefined
    }
    if (typeof body.planName === 'string' && body.planName.trim()) {
      doc.planName = body.planName.trim().slice(0, 80)
    }
    if (typeof body.status !== 'undefined') {
      doc.status = String(body.status) as SubscriptionStatus
    }
    if (isAmount(body.monthlyAmount)) {
      doc.monthlyAmount = body.monthlyAmount
    }
    if (isAmount(body.setupAmount)) {
      doc.setupAmount = body.setupAmount
    }
    if (typeof body.currency === 'string' && body.currency.trim()) {
      doc.currency = body.currency.trim().toUpperCase().slice(0, 8)
    }
    for (const field of ['trialEndsAt', 'currentPeriodStart', 'currentPeriodEnd', 'nextDueAt', 'graceEndsAt'] as const) {
      const parsed = parseDate(body[field])
      if (parsed === null && typeof body[field] !== 'undefined' && body[field] !== null && body[field] !== '') {
        res.status(400).send('Invalid subscription date')
        return
      }
      if (typeof parsed !== 'undefined') {
        doc[field] = parsed || undefined
      }
    }
    if (typeof body.notes === 'string') {
      doc.notes = body.notes.trim().slice(0, 2000)
    }
    doc.updatedBy = req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined
    await doc.save()
    res.json(serializeSubscription(doc))
  } catch (err) {
    logger.error(`[commercial.upsertSubscription] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

/** POST /api/commercial/subscription/transition — explicit lifecycle. */
export const transitionSubscription = async (req: Request, res: Response) => {
  try {
    const action = String((req.body || {}).action || '')
    const doc = await latestSubscription()
    if (!doc) {
      res.status(404).send('No subscription record')
      return
    }
    const config = commercialConfig()
    const now = new Date()
    if (action === 'pause') {
      doc.status = 'paused'
      doc.pausedAt = now
    } else if (action === 'suspend') {
      doc.status = 'suspended'
      doc.suspendedAt = now
    } else if (action === 'cancel') {
      doc.status = 'cancelled'
      doc.cancelledAt = now
    } else if (action === 'reactivate') {
      doc.status = 'active'
      doc.pausedAt = undefined
      doc.suspendedAt = undefined
      doc.cancelledAt = undefined
      if (!doc.currentPeriodEnd || doc.currentPeriodEnd.getTime() < now.getTime()) {
        doc.currentPeriodStart = now
        doc.currentPeriodEnd = addMonths(now, 1)
      }
      doc.nextDueAt = doc.currentPeriodEnd
      doc.graceEndsAt = new Date(doc.currentPeriodEnd.getTime() + config.graceDays * 24 * 60 * 60 * 1000)
    } else if (action === 'start-trial') {
      doc.status = 'trial'
      doc.trialEndsAt = new Date(now.getTime() + config.trialDays * 24 * 60 * 60 * 1000)
      doc.nextDueAt = doc.trialEndsAt
      doc.pausedAt = undefined
      doc.suspendedAt = undefined
      doc.cancelledAt = undefined
    } else {
      res.status(400).send('Invalid transition')
      return
    }
    doc.updatedBy = req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined
    await doc.save()
    res.json(serializeSubscription(doc))
  } catch (err) {
    logger.error(`[commercial.transitionSubscription] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

/** POST /api/commercial/invoices — issue a SaaS invoice record. */
export const issueInvoice = async (req: Request, res: Response) => {
  try {
    const doc = await latestSubscription()
    if (!doc) {
      res.status(404).send('No subscription record')
      return
    }
    const config = commercialConfig()
    const body = (req.body || {}) as Record<string, unknown>
    const now = new Date()
    const periodStart = parseDate(body.periodStart)
      || (doc.currentPeriodEnd && doc.currentPeriodEnd.getTime() > now.getTime() ? doc.currentPeriodEnd : now)
    const periodEnd = parseDate(body.periodEnd) || addMonths(periodStart, 1)
    if (periodEnd.getTime() <= periodStart.getTime()) {
      res.status(400).send('Invalid invoice period')
      return
    }
    const includeSetup = body.includeSetup === true
      || (typeof body.includeSetup === 'undefined' && !doc.setupPaidAt && doc.setupAmount > 0)
    const setupAmount = includeSetup ? doc.setupAmount : 0
    const year = now.getUTCFullYear()
    const counter = await Counter.findOneAndUpdate(
      { supplier: doc.supplier || req.user?._id, name: 'subscription-invoice', year },
      { $inc: { value: 1 } },
      { upsert: true, new: true },
    )
    const agency = doc.supplier
      ? await User.findById(doc.supplier).select('fullName email ice').lean()
      : null
    const invoice = await new SubscriptionInvoice({
      subscription: doc._id,
      number: `SUB-${year}-${String(counter.value).padStart(6, '0')}`,
      status: 'issued',
      periodStart,
      periodEnd,
      dueAt: parseDate(body.dueAt) || periodStart,
      monthlyAmount: doc.monthlyAmount,
      setupAmount,
      totalAmount: Math.round((doc.monthlyAmount + setupAmount) * 100) / 100,
      currency: doc.currency,
      issuedAt: now,
      entityComplete: config.entity.complete,
      entitySnapshot: {
        name: config.entity.name,
        ice: config.entity.ice,
        registreCommerce: config.entity.registreCommerce,
        identifiantFiscal: config.entity.identifiantFiscal,
        patente: config.entity.patente,
        address: config.entity.address,
        city: config.entity.city,
      },
      agencySnapshot: {
        name: agency?.fullName || '',
        email: agency?.email || '',
        ice: agency?.ice || '',
      },
      createdBy: req.user?._id,
    }).save()
    res.status(201).json(invoice)
  } catch (err) {
    logger.error(`[commercial.issueInvoice] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

/**
 * POST /api/commercial/payments — record manual cash/transfer.
 * Idempotent on idempotencyKey; paying an invoice in full extends
 * the licence period and reactivates a paused/suspended agency.
 */
export const recordPayment = async (req: Request, res: Response) => {
  try {
    const doc = await latestSubscription()
    if (!doc) {
      res.status(404).send('No subscription record')
      return
    }
    const body = (req.body || {}) as Record<string, unknown>
    if (!isAmount(body.amount) || (body.amount as number) <= 0
      || (typeof body.method !== 'undefined' && !['cash', 'transfer', 'other'].includes(String(body.method)))
      || (typeof body.invoice !== 'undefined' && body.invoice !== null && !mongoose.isValidObjectId(String(body.invoice)))) {
      res.status(400).send('Invalid payment')
      return
    }
    const idempotencyKey = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
      ? body.idempotencyKey.trim().slice(0, 120)
      : undefined
    if (idempotencyKey) {
      const existing = await SubscriptionPayment.findOne({ idempotencyKey })
      if (existing) {
        res.json({ payment: existing, subscription: serializeSubscription(doc), idempotentReplay: true })
        return
      }
    }
    const invoice = body.invoice
      ? await SubscriptionInvoice.findOne({ _id: String(body.invoice), subscription: doc._id })
      : null
    if (body.invoice && !invoice) {
      res.status(404).send('Invoice not found')
      return
    }
    const receivedAt = parseDate(body.receivedAt) || new Date()
    const payment = await new SubscriptionPayment({
      subscription: doc._id,
      invoice: invoice?._id,
      amount: body.amount,
      currency: typeof body.currency === 'string' && body.currency.trim()
        ? body.currency.trim().toUpperCase().slice(0, 8)
        : doc.currency,
      method: typeof body.method === 'string' ? body.method : 'cash',
      receivedAt,
      reference: typeof body.reference === 'string' ? body.reference.trim().slice(0, 120) : undefined,
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : undefined,
      recordedBy: req.user?._id,
      idempotencyKey,
    }).save()

    const config = commercialConfig()
    if (invoice) {
      invoice.paidAmount = Math.round((invoice.paidAmount + (body.amount as number)) * 100) / 100
      if (invoice.paidAmount >= invoice.totalAmount) {
        invoice.status = 'paid'
        invoice.paidAt = receivedAt
        if (invoice.setupAmount > 0 && !doc.setupPaidAt) {
          doc.setupPaidAt = receivedAt
        }
        if (!doc.currentPeriodEnd || invoice.periodEnd.getTime() > doc.currentPeriodEnd.getTime()) {
          doc.currentPeriodStart = invoice.periodStart
          doc.currentPeriodEnd = invoice.periodEnd
        }
        doc.nextDueAt = doc.currentPeriodEnd
        doc.graceEndsAt = doc.currentPeriodEnd
          ? new Date(doc.currentPeriodEnd.getTime() + config.graceDays * 24 * 60 * 60 * 1000)
          : undefined
        if (doc.status !== 'cancelled') {
          doc.status = 'active'
          doc.pausedAt = undefined
          doc.suspendedAt = undefined
        }
      }
      await invoice.save()
    } else if ((body.amount as number) >= doc.monthlyAmount && doc.status !== 'cancelled') {
      // Cash without an invoice still reactivates/extends one month
      // from the later of now / current period end — never backwards.
      const base = doc.currentPeriodEnd && doc.currentPeriodEnd.getTime() > receivedAt.getTime()
        ? doc.currentPeriodEnd
        : receivedAt
      doc.currentPeriodStart = base
      doc.currentPeriodEnd = addMonths(base, 1)
      doc.nextDueAt = doc.currentPeriodEnd
      doc.graceEndsAt = new Date(doc.currentPeriodEnd.getTime() + config.graceDays * 24 * 60 * 60 * 1000)
      doc.status = 'active'
      doc.pausedAt = undefined
      doc.suspendedAt = undefined
    }
    doc.updatedBy = req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined
    await doc.save()
    res.status(201).json({ payment, invoice, subscription: serializeSubscription(doc) })
  } catch (err) {
    logger.error(`[commercial.recordPayment] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

/**
 * POST /api/commercial/dunning/run — evaluate + in-app notify.
 * Idempotent per stage per UTC day unless force=true. Never pauses
 * or suspends by itself: that stays an explicit admin decision.
 */
export const runDunning = async (req: Request, res: Response) => {
  try {
    const doc = await latestSubscription()
    if (!doc) {
      res.json({ notified: 0, stage: 'none', status: 'none' })
      return
    }
    const config = commercialConfig()
    const now = new Date()
    const derived = deriveSubscriptionState(
      doc as unknown as { status: SubscriptionStatus },
      now,
      config.graceDays,
    )
    const force = (req.body || {}).force === true
    const sameDay = doc.lastDunningAt
      && doc.lastDunningAt.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)
    if (derived.dunningStage === 'none' || (!force && sameDay && doc.lastDunningStage === derived.dunningStage)) {
      res.json({ notified: 0, stage: derived.dunningStage, status: derived.status, skipped: derived.dunningStage !== 'none' })
      return
    }
    const detail = `${doc.monthlyAmount} ${doc.currency}`
    let notified = 0
    if (doc.supplier) {
      notified = await notifyAgencyStaff({
        supplierId: doc.supplier.toString(),
        messageKey: 'SUBSCRIPTION_DUNNING_NOTIFICATION',
        displayId: derived.dunningStage,
        detail,
        adminPath: 'billing',
        subjectType: 'subscription',
      })
    } else {
      const admins = await User.find({ type: bookcarsTypes.UserType.Admin, deletedAt: null }).select('_id').lean()
      for (const admin of admins) {
        await new Notification({
          user: admin._id,
          message: `${i18n.t('SUBSCRIPTION_DUNNING_NOTIFICATION')} ${derived.dunningStage} ${detail}.`,
          subjectType: 'subscription',
          subjectId: doc._id.toString(),
        }).save()
        await NotificationCounter.findOneAndUpdate(
          { user: admin._id },
          { $inc: { count: 1 } },
          { upsert: true, new: true },
        )
        notified += 1
      }
    }
    doc.lastDunningAt = now
    doc.lastDunningStage = derived.dunningStage
    await doc.save()
    res.json({ notified, stage: derived.dunningStage, status: derived.status, daysOverdue: derived.daysOverdue })
  } catch (err) {
    logger.error(`[commercial.runDunning] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}

/** GET /api/commercial/smtp-status — booleans only, no secrets. */
export const getSmtpStatus = async (req: Request, res: Response) => {
  res.json(currentSmtpStatus())
}

/**
 * POST /api/commercial/smtp-test — platform admin only, sends to the
 * admin's own address (or the contact inbox), never an arbitrary
 * recipient: this must not become a mail relay.
 */
export const sendSmtpTest = async (req: Request, res: Response) => {
  const status = currentSmtpStatus()
  try {
    const admin = req.user?._id
      ? await User.findById(req.user._id).select('email').lean()
      : null
    const to = admin?.email || env.CONTACT_EMAIL
    const info = await mailHelper.sendMail({
      from: env.SMTP_FROM,
      to,
      subject: `${env.WEBSITE_NAME} — SMTP test (${status.mode})`,
      text: `SMTP test from ${env.WEBSITE_NAME}. Mode: ${status.mode}. `
        + (status.deliversToRealInboxes
          ? 'This deployment is configured for real delivery.'
          : 'WARNING: this deployment is in catcher/unconfigured mode; this message was captured locally and does not prove real delivery.'),
    })
    res.json({
      sent: true,
      mode: status.mode,
      deliversToRealInboxes: status.deliversToRealInboxes,
      accepted: Array.isArray(info.accepted) ? info.accepted.length : 0,
    })
  } catch (err) {
    logger.error('[commercial.sendSmtpTest] SMTP test failed', err)
    res.status(502).json({ sent: false, mode: status.mode, deliversToRealInboxes: status.deliversToRealInboxes })
  }
}

/** GET /api/commercial/preflight — go-live gate facts + verdict. */
export const getPreflight = async (req: Request, res: Response) => {
  try {
    const config = commercialConfig()
    const [suppliers, testCarsAvailable, insuranceExtrasPricedCars, testLocations, bankDetails, subscription] = await Promise.all([
      User.find({ type: bookcarsTypes.UserType.Supplier, deletedAt: null })
        .select('fullName whatsappNumber rib ice registreCommerce identifiantFiscal publiclyListed')
        .lean(),
      Car.countDocuments({ available: true, name: /^TEST -/ }),
      Car.countDocuments({
        available: true,
        $or: [{ theftProtection: { $gt: 0 } }, { collisionDamageWaiver: { $gt: 0 } }, { fullInsurance: { $gt: 0 } }],
      }),
      LocationValue.countDocuments({ value: /^TEST -/ }),
      BankDetails.find({}).select('iban').lean(),
      latestSubscription(),
    ])
    const seed = suppliers.find((s) => isSeedSupplier(s.fullName))
    const primary = suppliers.find((s) => !isSeedSupplier(s.fullName)) || suppliers[0]
    const whatsapp = primary?.whatsappNumber || ''
    const ribValues = [
      primary?.rib || '',
      ...bankDetails.map((b) => b.iban || ''),
    ].filter(Boolean)
    const derived = deriveSubscriptionState(
      subscription as unknown as { status: SubscriptionStatus } | null,
      new Date(),
      config.graceDays,
    )
    const result = evaluatePreflight({
      testCarsAvailable,
      testLocations,
      seedSupplierPresent: Boolean(seed),
      seedSupplierPubliclyListed: seed ? isSupplierPubliclyListed(seed) : false,
      whatsappConfigured: whatsapp.replace(/\D/g, '').length >= 8,
      whatsappIsTest: isTestValue(whatsapp),
      ribConfigured: ribValues.some((rib) => rib.replace(/\s+/g, '').length >= 10),
      ribIsTest: ribValues.length > 0 && ribValues.every((rib) => isTestValue(rib)),
      fiscalComplete: Boolean(primary?.ice && primary?.registreCommerce && primary?.identifiantFiscal && primary?.rib),
      insuranceExtrasPricedCars,
      smtp: currentSmtpStatus(),
      stripeEnabled: env.STRIPE_ENABLED,
      paypalEnabled: env.PAYPAL_ENABLED,
      brandName: env.WEBSITE_NAME,
      contactEmail: env.CONTACT_EMAIL,
      entityComplete: config.entity.complete,
      legalReviewed: config.legalReviewed,
      priceRuled: config.priceRuled,
      subscriptionStatus: derived.status,
      backupLastAt: config.backupLastAt,
      now: new Date(),
    })
    res.json({
      ...result,
      smtp: currentSmtpStatus(),
      subscriptionStatus: derived.status,
      checkedAt: new Date().toISOString(),
    })
  } catch (err) {
    logger.error(`[commercial.getPreflight] ${i18n.t('ERROR')}`, err)
    res.status(500).send(i18n.t('ERROR'))
  }
}
