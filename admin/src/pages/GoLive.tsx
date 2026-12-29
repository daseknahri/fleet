import React, { useCallback, useEffect, useState } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { strings } from '@/lang/commercial'
import * as CommercialService from '@/services/CommercialService'
import { useUserContext, UserContextType } from '@/context/UserContext'
import * as helper from '@/utils/helper'

import '@/assets/css/commercial.css'

const checkLabel = (id: string) => {
  const labels: Record<string, string> = {
    fleet: strings.CHECK_FLEET,
    'test-cars': strings.CHECK_TEST_CARS,
    'test-locations': strings.CHECK_TEST_LOCATIONS,
    'seed-supplier': strings.CHECK_SEED_SUPPLIER,
    whatsapp: strings.CHECK_WHATSAPP,
    rib: strings.CHECK_RIB,
    'fiscal-identity': strings.CHECK_FISCAL,
    'insurance-extras': strings.CHECK_INSURANCE,
    smtp: strings.CHECK_SMTP,
    'contact-email': strings.CHECK_CONTACT_EMAIL,
    'payment-providers': strings.CHECK_PAYMENTS,
    brand: strings.CHECK_BRAND,
    'invoicing-entity': strings.CHECK_ENTITY,
    'legal-review': strings.CHECK_LEGAL,
    'price-ruled': strings.CHECK_PRICE,
    subscription: strings.CHECK_SUBSCRIPTION,
    backup: strings.CHECK_BACKUP,
  }
  return labels[id] || id
}

/**
 * Commercial P0 — go-live pre-flight gate + SMTP readiness.
 * Blocking failures must be fixed before real customers; warnings
 * are honest states the owner accepts knowingly.
 */
const GoLive = () => {
  const { user } = useUserContext() as UserContextType
  const isAdmin = user?.type === bookcarsTypes.UserType.Admin
  const [data, setData] = useState<CommercialService.Preflight | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setError(false)
      setData(await CommercialService.getPreflight())
    } catch {
      setError(true)
    }
  }, [])

  useEffect(() => {
 void load() 
}, [load])

  const smtpText = !data
    ? ''
    : data.smtp.deliversToRealInboxes
      ? strings.SMTP_REAL
      : data.smtp.mode === 'catcher' || data.smtp.mode === 'ci-test'
        ? strings.SMTP_CATCHER
        : strings.SMTP_UNCONFIGURED

  return (
    <Layout onLoad={() => {}} strict>
      <div className="commercial-page">
        <h1>{strings.GO_LIVE_TITLE}</h1>
        <p className="subtitle">{strings.GO_LIVE_SUBTITLE}</p>
        {error && (
          <div className="commercial-alert block" role="alert">
            {strings.LOAD_ERROR}{' '}
            <button type="button" className="commercial-btn" onClick={() => void load()}>{strings.RETRY}</button>
          </div>
        )}
        {!data && !error && <p>{strings.LOADING}</p>}
        {data && (
          <>
            <div className={`commercial-alert ${data.ready ? 'ok' : 'block'}`} role="status">
              {data.ready ? strings.READY : strings.NOT_READY}
              {' '}({strings.BLOCKING}: {data.blockingFailures} · {strings.WARNING}: {data.warnings})
            </div>
            <section className="commercial-card">
              {data.checks.map((check) => (
                <div className="commercial-check" key={check.id}>
                  <span className={`commercial-badge ${check.status === 'pass' ? 'pass' : check.severity}`}>
                    {check.status === 'pass' ? strings.PASS : check.severity === 'blocking' ? strings.BLOCKING : strings.WARNING}
                  </span>
                  <div className="grow">
                    <strong>{checkLabel(check.id)}</strong>
                    <div>{Object.entries(check.detail).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}</div>
                  </div>
                </div>
              ))}
            </section>
            <section className="commercial-card">
              <h2>{strings.SMTP_TITLE}</h2>
              <p>{smtpText}</p>
              <div className="commercial-row">
                <span className="label">{strings.STATUS}</span>
                <span className="value">{data.smtp.mode}</span>
              </div>
              {isAdmin && (
                <div className="commercial-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      try {
                        await CommercialService.sendSmtpTest()
                        helper.info(strings.TEST_MAIL_SENT)
                      } catch (err) {
                        helper.error(err, strings.TEST_MAIL_FAILED)
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    {strings.SEND_TEST_MAIL}
                  </button>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </Layout>
  )
}

export default GoLive
