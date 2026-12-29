/**
 * Commercial P0 (17 Dec 2026) — pure helpers for the platform
 * subscription cash ledger, SMTP readiness and the go-live
 * pre-flight gate.
 *
 * Copy-per-client model: each deployment carries ONE licence state
 * (its agency). There is no multi-tenant billing here and no online
 * collection: the platform admin records cash / transfer payments by
 * hand, exactly like the Rostoy cash-ledger pattern adapted to a
 * per-deployment licence.
 *
 * Safety rule that must never regress: enforcement defaults to
 * "warn" (report only). A pilot agency is never locked out by this
 * code unless BC_SUBSCRIPTION_ENFORCEMENT=enforce is set explicitly
 * in the deployment environment.
 */

import { evaluateBackupHealth } from './backupHealth'

export type SubscriptionStatus = 'trial' | 'active' | 'grace' | 'paused' | 'suspended' | 'cancelled'
export type EnforcementMode = 'off' | 'warn' | 'enforce'
export type SmtpMode = 'real' | 'catcher' | 'ci-test' | 'unconfigured'

export interface CommercialConfig {
  monthlyAmount: number
  setupAmount: number
  currency: string
  trialDays: number
  graceDays: number
  enforcement: EnforcementMode
  /** Founding price ruled for the start 19 Dec 2026: 149 MAD/mo,
   * setup waived for the first agencies (default 0). Money
   * collection comes later; enforcement stays warn-only. */
  priceRuled: boolean
  entity: {
    name: string
    ice: string
    registreCommerce: string
    identifiantFiscal: string
    patente: string
    address: string
    city: string
    complete: boolean
  }
  manualPayment: {
    accountHolder: string
    bankName: string
    ribConfigured: boolean
    /** Masked tail only — the full RIB is never returned by the API. */
    ribTail: string
  }
  legalReviewed: boolean
  backupLastAt: string
}

const clampInt = (raw: string | undefined, fallback: number, min: number, max: number): number => {
  const value = Number.parseInt(raw || '', 10)
  if (!Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, value))
}

const clampAmount = (raw: string | undefined, fallback: number): number => {
  // A set-but-blank env var (empty Coolify value) is "not
  // configured", never a real 0 price: Number('') is 0 and used to
  // turn the founding monthly amount into 0 on every surface.
  if (raw === undefined || raw.trim() === '') {
    return fallback
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || value > 1000000) {
    return fallback
  }
  return Math.round(value * 100) / 100
}

export const parseEnforcementMode = (raw: string | undefined): EnforcementMode => {
  const value = (raw || '').trim().toLowerCase()
  if (value === 'enforce' || value === 'off') {
    return value
  }
  // Anything else (unset, 'warn', typo) is warn/report only: a typo
  // must never silently lock a paying agency out of its own stack.
  return 'warn'
}

const isPlaceholder = (value: string | undefined): boolean => {
  const v = (value || '').trim()
  return !v || /^(todo|placeholder|test|xxx+|your[-_ ])/i.test(v)
}

const RESERVED_EMAIL_DOMAINS = ['example.com', 'example.net', 'example.org']

/**
 * A contact/from address a real customer can actually reach.
 * Reserved or local-only domains (.local, .test, .invalid,
 * .example, example.com/net/org) are placeholders, however
 * well-formed: prod shipped info@fleetrent.local as the public
 * pricing CTA and legal contact, and no gate flagged it
 * (17 Dec 2026 gap hunt).
 */
export const isDeliverableEmail = (value: string | undefined | null): boolean => {
  const email = (value || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isPlaceholder(email)) {
    return false
  }
  const domain = email.split('@').pop() || ''
  if (RESERVED_EMAIL_DOMAINS.includes(domain)) {
    return false
  }
  return !/\.(local|test|invalid|example|localhost)$/.test(domain)
}

/**
 * Build the commercial config from an env-like map. Pure so tests can
 * prove defaults (149 ruled for start, setup waived default 0,
 * warn-only) without booting.
 */
export const commercialConfigFromEnv = (envMap: Record<string, string | undefined>): CommercialConfig => {
  const entity = {
    name: (envMap.BC_PLATFORM_ENTITY_NAME || '').trim(),
    ice: (envMap.BC_PLATFORM_ENTITY_ICE || '').trim(),
    registreCommerce: (envMap.BC_PLATFORM_ENTITY_RC || '').trim(),
    identifiantFiscal: (envMap.BC_PLATFORM_ENTITY_IF || '').trim(),
    patente: (envMap.BC_PLATFORM_ENTITY_PATENTE || '').trim(),
    address: (envMap.BC_PLATFORM_ENTITY_ADDRESS || '').trim(),
    city: (envMap.BC_PLATFORM_ENTITY_CITY || '').trim(),
  }
  const rib = (envMap.BC_PLATFORM_RIB || '').replace(/\s+/g, '')
  return {
    // Founding price ruled for the start (user 19 Dec 2026): 149
    // MAD/mo is OK at start, money later; setup waived for the first
    // agencies, so the default setup is 0 (env can set a real setup
    // fee later without a code change).
    monthlyAmount: clampAmount(envMap.BC_SUBSCRIPTION_MONTHLY_MAD, 149),
    setupAmount: clampAmount(envMap.BC_SUBSCRIPTION_SETUP_MAD, 0),
    currency: (envMap.BC_SUBSCRIPTION_CURRENCY || envMap.BC_BASE_CURRENCY || 'MAD').trim().toUpperCase().slice(0, 8) || 'MAD',
    trialDays: clampInt(envMap.BC_SUBSCRIPTION_TRIAL_DAYS, 30, 0, 365),
    graceDays: clampInt(envMap.BC_SUBSCRIPTION_GRACE_DAYS, 14, 0, 90),
    enforcement: parseEnforcementMode(envMap.BC_SUBSCRIPTION_ENFORCEMENT),
    priceRuled: (envMap.BC_SUBSCRIPTION_PRICE_RULED || '').trim().toLowerCase() !== 'false',
    entity: {
      ...entity,
      // A SaaS invoice is only a fiscal document once the invoicing
      // entity is real. No ICE/RC/IF is ever invented here.
      complete: Boolean(entity.name && entity.ice && entity.registreCommerce && entity.identifiantFiscal && entity.address),
    },
    manualPayment: {
      accountHolder: (envMap.BC_PLATFORM_ACCOUNT_HOLDER || '').trim(),
      bankName: (envMap.BC_PLATFORM_BANK_NAME || '').trim(),
      ribConfigured: rib.length >= 10 && !isPlaceholder(rib),
      ribTail: rib.length >= 4 ? rib.slice(-4) : '',
    },
    legalReviewed: (envMap.BC_LEGAL_REVIEWED || '').trim().toLowerCase() === 'true',
    backupLastAt: (envMap.BC_BACKUP_LAST_AT || '').trim(),
  }
}

export interface SubscriptionShape {
  status: SubscriptionStatus
  trialEndsAt?: Date | string | null
  currentPeriodEnd?: Date | string | null
  nextDueAt?: Date | string | null
  graceEndsAt?: Date | string | null
}

const toTime = (value: Date | string | null | undefined): number | null => {
  if (!value) {
    return null
  }
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

export type DunningStage = 'none' | 'trial-ending' | 'due-soon' | 'overdue' | 'grace' | 'paused' | 'suspended'

/**
 * Derive the effective status + dunning stage at `now` without
 * mutating the stored row. Stored paused/suspended/cancelled always
 * win; time only moves trial -> grace and active -> grace.
 */
export const deriveSubscriptionState = (
  subscription: SubscriptionShape | null,
  now: Date,
  graceDays: number,
): { status: SubscriptionStatus | 'none', dunningStage: DunningStage, daysOverdue: number, effectiveGraceEndsAt: string | null } => {
  if (!subscription) {
    return { status: 'none', dunningStage: 'none', daysOverdue: 0, effectiveGraceEndsAt: null }
  }
  const nowMs = now.getTime()
  if (subscription.status === 'paused' || subscription.status === 'suspended' || subscription.status === 'cancelled') {
    return {
      status: subscription.status,
      dunningStage: subscription.status === 'cancelled' ? 'none' : subscription.status,
      daysOverdue: 0,
      effectiveGraceEndsAt: null,
    }
  }
  const dueMs = toTime(subscription.nextDueAt) ?? toTime(subscription.currentPeriodEnd) ?? toTime(subscription.trialEndsAt)
  const graceEndMs = toTime(subscription.graceEndsAt)
    ?? (dueMs !== null ? dueMs + graceDays * 24 * 60 * 60 * 1000 : null)
  const effectiveGraceEndsAt = graceEndMs !== null ? new Date(graceEndMs).toISOString() : null
  if (dueMs === null) {
    return { status: subscription.status, dunningStage: 'none', daysOverdue: 0, effectiveGraceEndsAt }
  }
  const dayMs = 24 * 60 * 60 * 1000
  if (nowMs > dueMs) {
    const daysOverdue = Math.floor((nowMs - dueMs) / dayMs)
    // Past due but inside grace: grace. Past grace with no stored
    // pause/suspend: still reported grace (never auto-suspends a
    // pilot); the platform admin decides pause/suspend explicitly.
    return { status: 'grace', dunningStage: 'grace', daysOverdue, effectiveGraceEndsAt }
  }
  const daysUntilDue = Math.ceil((dueMs - nowMs) / dayMs)
  if (subscription.status === 'trial' && daysUntilDue <= 7) {
    return { status: 'trial', dunningStage: 'trial-ending', daysOverdue: 0, effectiveGraceEndsAt }
  }
  if (daysUntilDue <= 7) {
    return { status: subscription.status, dunningStage: 'due-soon', daysOverdue: 0, effectiveGraceEndsAt }
  }
  return { status: subscription.status, dunningStage: 'none', daysOverdue: 0, effectiveGraceEndsAt }
}

export interface EnforcementDecision {
  allowed: boolean
  warning: string | null
  mode: EnforcementMode
  status: SubscriptionStatus | 'none'
}

/**
 * The only place a subscription can block work. Default warn mode
 * always allows and only reports; enforce mode blocks new work
 * (car/booking creation) while paused/suspended/cancelled. Reads,
 * exports and existing bookings are never blocked by this helper.
 */
export const enforcementDecision = (
  subscription: SubscriptionShape | null,
  now: Date,
  config: Pick<CommercialConfig, 'enforcement' | 'graceDays'>,
): EnforcementDecision => {
  const derived = deriveSubscriptionState(subscription, now, config.graceDays)
  const blockedStatus = derived.status === 'paused' || derived.status === 'suspended' || derived.status === 'cancelled'
  const warning = derived.status === 'none'
    ? 'no-subscription-record'
    : (blockedStatus || derived.dunningStage === 'grace' || derived.dunningStage === 'trial-ending' || derived.dunningStage === 'due-soon'
      ? `subscription-${derived.dunningStage === 'none' ? derived.status : derived.dunningStage}`
      : null)
  if (config.enforcement === 'enforce' && blockedStatus) {
    return { allowed: false, warning, mode: config.enforcement, status: derived.status }
  }
  return {
    allowed: true,
    warning: config.enforcement === 'off' ? null : warning,
    mode: config.enforcement,
    status: derived.status,
  }
}

export interface SmtpShape {
  host?: string
  port?: number
  user?: string
  pass?: string
  from?: string
  ci?: boolean
  /** Explicit operator declaration: 'catcher' | 'real'. Wins over heuristics. */
  declaredMode?: string
  autoVerifyOnSignup?: boolean
}

export interface SmtpStatus {
  mode: SmtpMode
  configured: boolean
  hostConfigured: boolean
  port: number | null
  secure: boolean
  userConfigured: boolean
  passConfigured: boolean
  fromConfigured: boolean
  fromDomain: string
  autoVerifyOnSignup: boolean
  /** Activation/reset mail reaches real inboxes only in real mode. */
  deliversToRealInboxes: boolean
  warnings: string[]
}

const CATCHER_HOSTS = ['mailpit', 'mailhog', 'localhost', '127.0.0.1', '::1', 'smtp.ethereal.email']

/**
 * Honest SMTP readiness, booleans only — never a secret, never the
 * username. A mailpit/local host is a catcher: mail is captured, not
 * delivered, and the UI must say so instead of implying email works.
 */
export const smtpStatus = (smtp: SmtpShape): SmtpStatus => {
  const host = (smtp.host || '').trim().toLowerCase()
  const userConfigured = Boolean((smtp.user || '').trim()) && !isPlaceholder(smtp.user)
  const passConfigured = Boolean(smtp.pass) && !isPlaceholder(smtp.pass)
  const from = (smtp.from || '').trim()
  const fromConfigured = isDeliverableEmail(from)
  const declared = (smtp.declaredMode || '').trim().toLowerCase()
  let mode: SmtpMode
  if (smtp.ci) {
    mode = 'ci-test'
  } else if (!host) {
    mode = 'unconfigured'
  } else if (declared === 'catcher' || declared === 'real') {
    mode = declared
  } else if (CATCHER_HOSTS.some((catcher) => host === catcher || host.endsWith(`.${catcher}`))) {
    mode = 'catcher'
  } else {
    mode = 'real'
  }
  const warnings: string[] = []
  if (mode === 'catcher') {
    warnings.push('smtp-catcher-only')
  }
  if (mode === 'unconfigured') {
    warnings.push('smtp-not-configured')
  }
  if (mode === 'real' && (!userConfigured || !passConfigured)) {
    warnings.push('smtp-credentials-incomplete')
  }
  if (!fromConfigured) {
    warnings.push('smtp-from-invalid')
  }
  if (mode !== 'real' && !smtp.autoVerifyOnSignup) {
    warnings.push('signup-activation-email-will-not-arrive')
  }
  return {
    mode,
    configured: Boolean(host && fromConfigured && (mode !== 'real' || (userConfigured && passConfigured))),
    hostConfigured: Boolean(host),
    port: typeof smtp.port === 'number' && Number.isFinite(smtp.port) ? smtp.port : null,
    secure: smtp.port === 465,
    userConfigured,
    passConfigured,
    fromConfigured,
    fromDomain: fromConfigured ? from.split('@').pop() || '' : '',
    autoVerifyOnSignup: Boolean(smtp.autoVerifyOnSignup),
    deliversToRealInboxes: mode === 'real' && userConfigured && passConfigured && fromConfigured,
    warnings,
  }
}

/**
 * Can a public contact/newsletter message actually reach a human?
 * Prod 17 Dec 2026: pricing hid the placeholder contact email, yet
 * the contact + newsletter forms still returned success while
 * BC_CONTACT_EMAIL was a placeholder and SMTP was catcher-only --
 * a silently lost lead on the eve of the first business. The forms
 * must fail honestly (503) until both the inbox is deliverable and
 * SMTP delivers to real inboxes.
 */
export const contactMailGate = (input: {
  contactEmail: string | undefined | null
  smtp: SmtpShape
  /** Only production visitors must never see a fake success; local
   * dev/test stacks capture mail in mailpit on purpose (mocked
   * mailer in Jest), so the gate is a no-op there. */
  isProduction?: boolean
}): { ok: boolean, reason: 'ok' | 'contact-email-undeliverable' | 'smtp-not-delivering' } => {
  if (input.isProduction === false) {
    return { ok: true, reason: 'ok' }
  }
  if (!isDeliverableEmail(input.contactEmail)) {
    return { ok: false, reason: 'contact-email-undeliverable' }
  }
  if (!smtpStatus(input.smtp).deliversToRealInboxes) {
    return { ok: false, reason: 'smtp-not-delivering' }
  }
  return { ok: true, reason: 'ok' }
}

/**
 * Round 6 (29 Dec 2026) - production mail fail-loud. One honest state
 * for /health, the boot guard and the reset/activation gate:
 *  - 'ok'      real SMTP configured, mail reaches real inboxes
 *  - 'catcher' mailpit/local/CI capture: sends succeed, nothing is
 *              delivered (prod shipped this silently: reset and
 *              activation mail landed in the internal mailpit)
 *  - 'missing' unconfigured or real-but-incomplete (missing/placeholder
 *              credentials, undeliverable From) - also never delivered
 */
export type MailHealthState = 'missing' | 'catcher' | 'ok'

export interface MailHealth {
  state: MailHealthState
  mode: SmtpMode
  deliversToRealInboxes: boolean
  catcherAcknowledged: boolean
  warnings: string[]
}

/** Only an explicit true/1 acknowledges catcher mail in production. */
export const parseMailCatcherAck = (raw: string | undefined | null): boolean => {
  const value = (raw || '').trim().toLowerCase()
  return value === 'true' || value === '1'
}

export const mailHealthState = (smtp: SmtpShape, catcherAcknowledged = false): MailHealth => {
  const status = smtpStatus(smtp)
  const state: MailHealthState = status.deliversToRealInboxes
    ? 'ok'
    : status.mode === 'catcher' || status.mode === 'ci-test'
      ? 'catcher'
      : 'missing'
  return {
    state,
    mode: status.mode,
    deliversToRealInboxes: status.deliversToRealInboxes,
    catcherAcknowledged,
    warnings: status.warnings,
  }
}

/**
 * Production boot refusal when mail cannot reach real inboxes and the
 * operator has not explicitly acknowledged catcher mode. Returns the
 * refusal message (variable names only, never values) or null to boot.
 * Dev/test/CI are untouched: mailpit capture there is intentional.
 */
export const productionMailBootError = (input: {
  isProduction: boolean
  ci?: boolean
  catcherAcknowledged?: boolean
  smtp: SmtpShape
}): string | null => {
  if (!input.isProduction || input.ci) {
    return null
  }
  const health = mailHealthState(input.smtp, Boolean(input.catcherAcknowledged))
  if (health.state === 'ok' || health.catcherAcknowledged) {
    return null
  }
  return 'Refusing to boot in production: mail state is \'' + health.state + '\' '
    + '(password-reset and activation email would not be delivered). '
    + 'Set real BC_SMTP_HOST, BC_SMTP_PORT, BC_SMTP_USER, BC_SMTP_PASS, '
    + 'BC_SMTP_FROM (deliverable From address) and BC_SMTP_MODE=real in the '
    + 'Coolify environment, or set MAIL_CATCHER_ACK=true to explicitly '
    + 'acknowledge internal mailpit capture with no external delivery.'
}

export interface PreflightCheck {
  id: string
  severity: 'blocking' | 'warning'
  status: 'pass' | 'fail'
  /** Machine-readable detail (counts/flags only, no secrets/PII). */
  detail: Record<string, number | boolean | string>
}

export interface PreflightInput {
  testCarsAvailable: number
  /** Real bookable cars (available, in service, not coming-soon). */
  availableCars: number
  testLocations: number
  seedSupplierPresent: boolean
  seedSupplierPubliclyListed: boolean
  whatsappConfigured: boolean
  whatsappIsTest: boolean
  ribConfigured: boolean
  ribIsTest: boolean
  fiscalComplete: boolean
  insuranceExtrasPricedCars: number
  smtp: SmtpStatus
  stripeEnabled: boolean
  paypalEnabled: boolean
  brandName: string
  contactEmail: string
  entityComplete: boolean
  legalReviewed: boolean
  priceRuled: boolean
  subscriptionStatus: SubscriptionStatus | 'none'
  backupLastAt: string
  now: Date
}

const isTestValue = (value: string | undefined | null): boolean =>
  Boolean(value) && /\btest\b|000000|123456|placeholder/i.test(String(value))

export { isTestValue }

/**
 * Go-live pre-flight: blocking = must fix before real customers /
 * first SaaS invoice; warning = honest known state the owner must
 * consciously accept. Pure: the controller feeds it DB facts.
 */
export const evaluatePreflight = (input: PreflightInput): { checks: PreflightCheck[], blockingFailures: number, warnings: number, ready: boolean } => {
  // One backup truth with /health (utils/backupHealth): missing,
  // unparsable and future stamps fail; age is never clamped to a
  // fake-fresh 0. Threshold BC_BACKUP_MAX_AGE_HOURS via input is not
  // plumbed here, so the shared default (36h) applies.
  const backup = evaluateBackupHealth(input.backupLastAt, input.now)
  const backupAgeHours = backup.ageHours === null ? -1 : Math.floor(backup.ageHours)
  const checks: PreflightCheck[] = [
    {
      // An empty storefront cannot receive bookings: ready with
      // zero bookable cars (prod cars=0) is a false green.
      id: 'fleet',
      severity: 'blocking',
      status: input.availableCars > 0 ? 'pass' : 'fail',
      detail: { availableCars: input.availableCars },
    },
    {
      id: 'test-cars',
      severity: 'blocking',
      status: input.testCarsAvailable === 0 ? 'pass' : 'fail',
      detail: { count: input.testCarsAvailable },
    },
    {
      id: 'test-locations',
      severity: 'warning',
      status: input.testLocations === 0 ? 'pass' : 'fail',
      detail: { count: input.testLocations },
    },
    {
      id: 'seed-supplier',
      severity: 'blocking',
      status: !input.seedSupplierPubliclyListed ? 'pass' : 'fail',
      detail: { present: input.seedSupplierPresent, publiclyListed: input.seedSupplierPubliclyListed },
    },
    {
      id: 'whatsapp',
      severity: 'blocking',
      status: input.whatsappConfigured && !input.whatsappIsTest ? 'pass' : 'fail',
      detail: { configured: input.whatsappConfigured, isTest: input.whatsappIsTest },
    },
    {
      id: 'rib',
      severity: 'blocking',
      status: input.ribConfigured && !input.ribIsTest ? 'pass' : 'fail',
      detail: { configured: input.ribConfigured, isTest: input.ribIsTest },
    },
    {
      id: 'fiscal-identity',
      severity: 'warning',
      status: input.fiscalComplete ? 'pass' : 'fail',
      detail: { complete: input.fiscalComplete },
    },
    {
      // Priced insurance extras are only sellable if this agency
      // actually sells them (Electri modification list) — a human
      // must confirm; code can only surface the count.
      id: 'insurance-extras',
      severity: 'warning',
      status: 'fail',
      detail: { pricedCars: input.insuranceExtrasPricedCars, needsOwnerConfirmation: true },
    },
    {
      id: 'smtp',
      severity: 'blocking',
      status: input.smtp.deliversToRealInboxes ? 'pass' : 'fail',
      detail: { mode: input.smtp.mode, autoVerifyOnSignup: input.smtp.autoVerifyOnSignup },
    },
    {
      // Public pricing CTA, legal contact and contact/newsletter
      // forms all point at BC_CONTACT_EMAIL: a .local/test value
      // silently dead-ends every lead and legal notice.
      id: 'contact-email',
      severity: 'blocking',
      status: isDeliverableEmail(input.contactEmail) ? 'pass' : 'fail',
      detail: { deliverable: isDeliverableEmail(input.contactEmail) },
    },
    {
      // Disabled providers are the honest launch model (cash /
      // WhatsApp transfer), not a failure — but the owner must see
      // that no card payment will be taken online.
      id: 'payment-providers',
      severity: 'warning',
      status: input.stripeEnabled || input.paypalEnabled ? 'pass' : 'fail',
      detail: { stripe: input.stripeEnabled, paypal: input.paypalEnabled },
    },
    {
      id: 'brand',
      severity: 'warning',
      status: input.brandName.trim().toLowerCase() !== 'gestion auto' ? 'pass' : 'fail',
      detail: { brandIsDefault: input.brandName.trim().toLowerCase() === 'gestion auto' },
    },
    {
      id: 'invoicing-entity',
      severity: 'blocking',
      status: input.entityComplete ? 'pass' : 'fail',
      detail: { complete: input.entityComplete },
    },
    {
      id: 'legal-review',
      severity: 'warning',
      status: input.legalReviewed ? 'pass' : 'fail',
      detail: { reviewed: input.legalReviewed },
    },
    {
      id: 'price-ruled',
      severity: 'warning',
      status: input.priceRuled ? 'pass' : 'fail',
      detail: { ruled: input.priceRuled },
    },
    {
      id: 'subscription',
      severity: 'warning',
      status: input.subscriptionStatus !== 'none' ? 'pass' : 'fail',
      detail: { status: input.subscriptionStatus },
    },
    {
      id: 'backup',
      severity: 'warning',
      status: backup.state === 'ok' ? 'pass' : 'fail',
      detail: { ageHours: backupAgeHours, configured: backup.state !== 'missing', state: backup.state },
    },
  ]
  const blockingFailures = checks.filter((c) => c.severity === 'blocking' && c.status === 'fail').length
  const warnings = checks.filter((c) => c.severity === 'warning' && c.status === 'fail').length
  return { checks, blockingFailures, warnings, ready: blockingFailures === 0 }
}

/**
 * Strict readiness validators for the go-live gate, aligned with the
 * admin setup checklist (setupProgress.ts): the pre-flight used to
 * pass any 8-digit WhatsApp and any 10-char RIB while /setup said
 * todo, so "ready" and the checklist disagreed on the same agency.
 */
const isPlaceholderDigits = (d: string): boolean => (
  /^(\d)\1+$/.test(d) || /(\d)\1{6,}$/.test(d)
  || '0123456789'.includes(d) || '9876543210'.includes(d)
)

/** Moroccan WhatsApp only (05/06/07 or +212/00212), no placeholder filler. */
export const isRealMoroccanWhatsapp = (value: string | undefined | null): boolean => {
  const compact = String(value || '').trim().replace(/[\s.()-]/g, '')
  const match = /^(?:\+212|00212|0)([5-7]\d{8})$/.exec(compact)
  if (!match) return false
  const sub = match[1]
  return !isPlaceholderDigits(sub)
    && !/^(\d{2})\1{3,}/.test(sub) && !/^(\d{3})\1{2,}/.test(sub)
}

/** Canonical 24-digit RIB (MA IBAN unwrapped), '' when not a real RIB. */
export const canonicalRibValue = (value: string | undefined | null): string => {
  const compact = String(value || '').trim().replace(/[\s-]/g, '').toUpperCase()
  const rib = /^MA\d{2}(\d{24})$/.test(compact) ? compact.slice(4) : compact
  return /^\d{24}$/.test(rib) && !isPlaceholderDigits(rib) ? rib : ''
}

/**
 * One single RIB across every home (profile + bank details): at
 * least one real RIB and no second, different real RIB.
 */
export const ribReadiness = (values: (string | undefined | null)[]): { configured: boolean, mismatch: boolean } => {
  const real = [...new Set(values.map(canonicalRibValue).filter(Boolean))]
  return { configured: real.length === 1, mismatch: real.length > 1 }
}

/** Add whole months, clamping the day (31 Jan + 1 month = 28 Feb). */
export const addMonths = (date: Date, months: number): Date => {
  const result = new Date(date.getTime())
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(day, lastDay))
  return result
}

/** Config from the live process environment (server use). */
export const commercialConfigFromProcessEnv = (): CommercialConfig => commercialConfigFromEnv(process.env)
