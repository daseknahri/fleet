import axiosInstance from './axiosInstance'

/** Commercial P0 — subscription ledger / SMTP / pre-flight API. */

export interface CommercialConfig {
  monthlyAmount: number
  setupAmount: number
  currency: string
  trialDays: number
  graceDays: number
  priceRuled: boolean
  enforcement: string
  contactEmail: string
  brandName: string
  entity?: { name: string, ice: string, registreCommerce: string, identifiantFiscal: string, patente: string, address: string, city: string, complete: boolean }
  manualPayment?: { accountHolder: string, bankName: string, ribConfigured: boolean, ribTail: string }
  legalReviewed?: boolean
}

export interface Subscription {
  _id: string
  supplier?: string
  planName: string
  status: string
  derivedStatus: string
  dunningStage: string
  daysOverdue: number
  monthlyAmount: number
  setupAmount: number
  currency: string
  trialEndsAt?: string
  currentPeriodEnd?: string
  nextDueAt?: string
  setupPaidAt?: string
}

export interface SubscriptionInvoice {
  _id: string
  number: string
  status: string
  periodStart: string
  periodEnd: string
  dueAt: string
  totalAmount: number
  paidAmount: number
  currency: string
  entityComplete: boolean
}

export interface SubscriptionPayment {
  _id: string
  invoice?: string
  amount: number
  currency: string
  method: string
  receivedAt: string
  reference?: string
  note?: string
}

export interface SmtpStatus {
  mode: string
  configured: boolean
  deliversToRealInboxes: boolean
  autoVerifyOnSignup: boolean
  warnings: string[]
}

export interface CommercialStatus {
  config: CommercialConfig
  subscription: Subscription | null
  invoices: SubscriptionInvoice[]
  payments: SubscriptionPayment[]
  smtp: SmtpStatus
  enforcement: { allowed: boolean, warning: string | null, mode: string, status: string }
}

export interface PreflightCheck {
  id: string
  severity: 'blocking' | 'warning'
  status: 'pass' | 'fail'
  detail: Record<string, number | boolean | string>
}

export interface Preflight {
  checks: PreflightCheck[]
  blockingFailures: number
  warnings: number
  ready: boolean
  smtp: SmtpStatus
  subscriptionStatus: string
  checkedAt: string
}

const opts = { withCredentials: true }

/** Public founding offer — the same payload the storefront pricing
 * page reads, so admin and public can never show two prices. */
export interface PublicPricing {
  monthlyAmount: number
  setupAmount: number
  currency: string
  trialDays: number
  graceDays: number
  priceRuled: boolean
  contactEmail: string
  brandName: string
  collection: string
  onlinePayment: boolean
}

export const getPricing = (): Promise<PublicPricing> =>
  axiosInstance.get('/api/commercial/pricing', opts).then((res) => res.data)

export const getStatus = (): Promise<CommercialStatus> =>
  axiosInstance.get('/api/commercial/status', opts).then((res) => res.data)

export const getPreflight = (): Promise<Preflight> =>
  axiosInstance.get('/api/commercial/preflight', opts).then((res) => res.data)

export const createLicence = (): Promise<Subscription> =>
  axiosInstance.post('/api/commercial/subscription', {}, opts).then((res) => res.data)

export const transition = (action: string): Promise<Subscription> =>
  axiosInstance.post('/api/commercial/subscription/transition', { action }, opts).then((res) => res.data)

export const issueInvoice = (idempotencyKey?: string): Promise<SubscriptionInvoice> =>
  axiosInstance.post('/api/commercial/invoices', idempotencyKey ? { idempotencyKey } : {}, opts).then((res) => res.data)

export const recordPayment = (data: {
  amount: number
  method: string
  invoice?: string
  reference?: string
  note?: string
  idempotencyKey: string
}): Promise<unknown> =>
  axiosInstance.post('/api/commercial/payments', data, opts).then((res) => res.data)

export const runDunning = (): Promise<{ notified: number, stage: string }> =>
  axiosInstance.post('/api/commercial/dunning/run', {}, opts).then((res) => res.data)

export const sendSmtpTest = (): Promise<{ sent: boolean, mode: string, deliversToRealInboxes: boolean }> =>
  axiosInstance.post('/api/commercial/smtp-test', {}, opts).then((res) => res.data)
