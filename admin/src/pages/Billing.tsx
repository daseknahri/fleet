import React, { useCallback, useEffect, useRef, useState } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { strings } from '@/lang/commercial'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import * as CommercialService from '@/services/CommercialService'
import { useUserContext, UserContextType } from '@/context/UserContext'
import * as helper from '@/utils/helper'
import { formatAgencyDate, isolateBidi, uiLocale } from '@/utils/format'
import { isMoneyValue } from '@/utils/formValidation'

import '@/assets/css/commercial.css'

// Agency-wall date (Africa/Casablanca, R31 gap-hunt #6): the
// shared helper is bidi-isolated and UI-locale pinned, and the
// day no longer shifts with the browser timezone.
const fmtDate = (value?: string) => formatAgencyDate(value)
const fmtMoney = (amount: number, currency: string) =>
  isolateBidi(`${amount.toLocaleString(uiLocale(), { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency}`)

const statusLabel = (status: string) => {
  const labels: Record<string, string> = {
    trial: strings.STATUS_TRIAL,
    active: strings.STATUS_ACTIVE,
    grace: strings.STATUS_GRACE,
    paused: strings.STATUS_PAUSED,
    suspended: strings.STATUS_SUSPENDED,
    cancelled: strings.STATUS_CANCELLED,
    none: strings.STATUS_NONE,
    issued: strings.STATUS_ISSUED,
    paid: strings.STATUS_PAID,
    overdue: strings.STATUS_OVERDUE,
    void: strings.STATUS_VOID,
  }
  return labels[status] || status
}

/**
 * Commercial P0 — platform subscription: licence state, SaaS
 * invoices, manual cash/transfer ledger. Agency reads; only the
 * platform admin writes. Enforcement is warn-only by default.
 */
const Billing = () => {
  const { user } = useUserContext() as UserContextType
  const isAdmin = user?.type === bookcarsTypes.UserType.Admin
  const [data, setData] = useState<CommercialService.CommercialStatus | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('cash')
  const [invoiceId, setInvoiceId] = useState('')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  // Hardening loop 17 Dec: one stable idempotency key per payment/issue
  // intent, reset only after success. A retry after a lost response
  // replays server-side instead of recording the cash twice (the old
  // per-submit key defeated the server idempotency entirely).
  const paymentKey = useRef('')
  const issueKey = useRef('')
  const intentKey = (ref: React.MutableRefObject<string>) =>
    ref.current || (ref.current = `admin-${Date.now()}-${Math.random().toString(36).slice(2)}`)

  const load = useCallback(async () => {
    try {
      setError(false)
      setData(await CommercialService.getStatus())
    } catch {
      setError(true)
    }
  }, [])

  useEffect(() => {
 void load() 
}, [load])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
      helper.info(strings.ACTION_DONE)
      await load()
    } catch (err) {
      helper.error(err, strings.ACTION_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const subscription = data?.subscription
  const config = data?.config

  return (
    <Layout onLoad={() => {}} strict>
      <div className="commercial-page">
        <h1>{strings.BILLING_TITLE}<HelpIcon text={helpStrings.HELP_SUBSCRIPTION} /></h1>
        <p className="subtitle">{strings.BILLING_SUBTITLE}</p>
        {error && (
          <div className="commercial-alert block" role="alert">
            {strings.LOAD_ERROR}{' '}
            <button type="button" className="commercial-btn" onClick={() => void load()}>{strings.RETRY}</button>
          </div>
        )}
        {!data && !error && <p>{strings.LOADING}</p>}
        {data && config && (
          <>
            <div className={`commercial-alert ${config.priceRuled ? 'ok' : 'warn'}`}>
              {config.priceRuled ? strings.PRICE_RULED : strings.PRICE_PROPOSED}
              {' '}{fmtMoney(config.monthlyAmount, config.currency)} / {strings.MONTHLY.toLowerCase()}
              {' + '}{fmtMoney(config.setupAmount, config.currency)} {strings.SETUP_FEE.toLowerCase()}.
              {' '}{strings.ENFORCEMENT_WARN}
            </div>
            {!subscription && (
              <div className="commercial-card">
                <p>{strings.NO_SUBSCRIPTION}</p>
                {isAdmin && (
                  <div className="commercial-actions">
                    <button type="button" disabled={busy} onClick={() => void run(() => CommercialService.createLicence())}>
                      {strings.CREATE_LICENCE}
                    </button>
                  </div>
                )}
              </div>
            )}
            {subscription && (
              <section className="commercial-card" aria-label={strings.BILLING_TITLE}>
                <div className="commercial-row"><span className="label">{strings.STATUS}</span><span className="value">{statusLabel(subscription.derivedStatus)}</span></div>
                <div className="commercial-row"><span className="label">{strings.PLAN}</span><span className="value">{subscription.planName}</span></div>
                <div className="commercial-row"><span className="label">{strings.MONTHLY}</span><span className="value">{fmtMoney(subscription.monthlyAmount, subscription.currency)}</span></div>
                <div className="commercial-row"><span className="label">{strings.SETUP_FEE}</span><span className="value">{fmtMoney(subscription.setupAmount, subscription.currency)}{subscription.setupPaidAt ? ` (${strings.STATUS_PAID})` : ''}</span></div>
                <div className="commercial-row"><span className="label">{strings.TRIAL_ENDS}</span><span className="value">{fmtDate(subscription.trialEndsAt)}</span></div>
                <div className="commercial-row"><span className="label">{strings.PERIOD_END}</span><span className="value">{fmtDate(subscription.currentPeriodEnd)}</span></div>
                <div className="commercial-row"><span className="label">{strings.NEXT_DUE}</span><span className="value">{fmtDate(subscription.nextDueAt)}</span></div>
                <div className="commercial-row"><span className="label">{strings.ENFORCEMENT}</span><span className="value">{config.enforcement}</span></div>
                {isAdmin && (
                  <div className="commercial-actions">
                    <button type="button" disabled={busy} onClick={() => void run(() => CommercialService.transition('pause'))}>{strings.PAUSE}</button>
                    <button type="button" disabled={busy} onClick={() => void run(() => CommercialService.transition('suspend'))}>{strings.SUSPEND}</button>
                    <button type="button" disabled={busy} onClick={() => void run(() => CommercialService.transition('reactivate'))}>{strings.REACTIVATE}</button>
                    <button type="button" disabled={busy} onClick={() => void run(() => CommercialService.transition('start-trial'))}>{strings.START_TRIAL}</button>
                    <button type="button" disabled={busy} onClick={() => void run(() => CommercialService.runDunning())}>{strings.RUN_DUNNING}</button>
                  </div>
                )}
              </section>
            )}
            <section className="commercial-card">
              <h2>{strings.ENTITY}</h2>
              <p>{config.entity?.complete ? strings.ENTITY_COMPLETE : strings.ENTITY_INCOMPLETE}</p>
              {config.entity?.name && (
                <div className="commercial-row"><span className="label">{strings.ENTITY}</span><span className="value">{config.entity.name}</span></div>
              )}
              <div className="commercial-row">
                <span className="label">{strings.MANUAL_PAYMENT}</span>
                <span className="value">
                  {config.manualPayment?.ribConfigured
                    ? `${config.manualPayment.bankName || ''} ••••${config.manualPayment.ribTail}`.trim()
                    : strings.RIB_NOT_CONFIGURED}
                </span>
              </div>
            </section>
            <section className="commercial-card">
              <h2>{strings.INVOICES}</h2>
              {data.invoices.length === 0 && <p>{strings.NO_INVOICES}</p>}
              {data.invoices.map((invoice) => (
                <div className="commercial-row" key={invoice._id}>
                  <span className="label">{invoice.number} · {statusLabel(invoice.status)}</span>
                  <span className="value">
                    <bdi dir="ltr">{fmtMoney(invoice.paidAmount, invoice.currency)} / {fmtMoney(invoice.totalAmount, invoice.currency)}</bdi>
                    {' · '}{strings.DUE} {fmtDate(invoice.dueAt)}
                  </span>
                </div>
              ))}
              {isAdmin && subscription && (
                <div className="commercial-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      await CommercialService.issueInvoice(intentKey(issueKey))
                      issueKey.current = ''
                    })}
                  >
                    {strings.ISSUE_INVOICE}
                  </button>
                </div>
              )}
            </section>
            <section className="commercial-card">
              <h2>{strings.PAYMENTS}</h2>
              {data.payments.length === 0 && <p>{strings.NO_PAYMENTS}</p>}
              {data.payments.map((payment) => (
                <div className="commercial-row" key={payment._id}>
                  <span className="label">{fmtDate(payment.receivedAt)} · {payment.method}</span>
                  <span className="value">{fmtMoney(payment.amount, payment.currency)}{payment.reference ? ` · ${payment.reference}` : ''}</span>
                </div>
              ))}
              {isAdmin && subscription && (
                <form
                  className="commercial-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const value = Number(amount)
                    if (!isMoneyValue(amount)) {
                      helper.error(undefined, strings.ACTION_ERROR)
                      return
                    }
                    void run(async () => {
                      await CommercialService.recordPayment({
                        amount: value,
                        method,
                        invoice: invoiceId || undefined,
                        reference: reference.trim() || undefined,
                        note: note.trim() || undefined,
                        idempotencyKey: intentKey(paymentKey),
                      })
                      paymentKey.current = ''
                      setAmount('')
                      setReference('')
                      setNote('')
                    })
                  }}
                >
                  <label>
                    {strings.AMOUNT} ({subscription.currency})
                    <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
                  </label>
                  <label>
                    {strings.METHOD}
                    <select value={method} onChange={(e) => setMethod(e.target.value)}>
                      <option value="cash">{strings.CASH}</option>
                      <option value="transfer">{strings.TRANSFER}</option>
                      <option value="other">{strings.OTHER}</option>
                    </select>
                  </label>
                  <label>
                    {strings.INVOICE}
                    <select value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
                      <option value="">{strings.NONE}</option>
                      {data.invoices.filter((i) => i.status !== 'paid' && i.status !== 'void').map((invoice) => (
                        <option key={invoice._id} value={invoice._id}>
                          {invoice.number} — {fmtMoney(invoice.totalAmount - invoice.paidAmount, invoice.currency)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {strings.REFERENCE}
                    <input value={reference} onChange={(e) => setReference(e.target.value)} />
                  </label>
                  <label>
                    {strings.NOTE}
                    <input value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <div className="commercial-actions">
                    <button type="submit" disabled={busy}>{strings.RECORD_PAYMENT}</button>
                  </div>
                </form>
              )}
              {!isAdmin && <p>{strings.ADMIN_ONLY_NOTE}</p>}
            </section>
          </>
        )}
      </div>
    </Layout>
  )
}

export default Billing
