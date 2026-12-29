import React, { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { strings } from '@/lang/pricing'
import Layout from '@/components/Layout'
import Footer from '@/components/Footer'
import * as CommercialService from '@/services/CommercialService'
import env from '@/config/env.config'
import * as bookcarsHelper from ':bookcars-helper'
import * as langHelper from '@/utils/langHelper'

import '@/assets/css/pricing.css'

/**
 * Commercial P0 — agency pricing page. Prices come from the backend
 * commercial config (env-driven, founding price labelled proposed
 * until ruled). No invented claims, no online-payment promise.
 */
const isDeliverableEmail = (value?: string): boolean => {
  const email = (value || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return false
  }
  const domain = email.split('@').pop() || ''
  return !['example.com', 'example.net', 'example.org'].includes(domain)
    && !/\.(local|test|invalid|example|localhost)$/.test(domain)
}

const Pricing = () => {
  // R5 (gap-hunt #10) — loading / ready / error are three states:
  // an API failure must never read as infinite "Loading".
  const [pricing, setPricing] = useState<CommercialService.PublicPricing | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')

  const load = useCallback(() => {
    let cancelled = false
    setLoadState('loading')
    CommercialService.getPricing()
      .then((data) => {
        if (!cancelled) {
          setPricing(data)
          setLoadState('ready')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPricing(null)
          setLoadState('error')
        }
      })
    return () => { cancelled = true }
  }, [])

  useEffect(() => load(), [load])

  // A placeholder (.local/test) contact must never become a dead
  // mailto CTA; without a real address the CTA goes to /contact.
  const contactEmail = [pricing?.contactEmail, env.CONTACT_EMAIL].find(isDeliverableEmail)
  const included = [strings.INCLUDED_1, strings.INCLUDED_2, strings.INCLUDED_3, strings.INCLUDED_4]

  return (
    <Layout onLoad={() => {}} strict={false}>
      <div className="pricing-page">
        <h1>{strings.TITLE}</h1>
        <p className="subtitle">{strings.SUBTITLE}</p>
        {loadState === 'loading' && <p>{strings.LOADING}</p>}
        {loadState === 'error' && (
          <section className="pricing-card" role="alert">
            <p className="note">{strings.LOAD_ERROR}</p>
            <div className="actions">
              <button type="button" className="cta" onClick={() => load()}>{strings.RETRY}</button>
              {contactEmail
                ? <a className="secondary" href={`mailto:${contactEmail}`}>{strings.CTA}</a>
                : <Link className="secondary" to="/contact">{strings.CTA}</Link>}
            </div>
          </section>
        )}
        {pricing && (
          <section className="pricing-card">
            <div className="price">
              <span className="amount">{bookcarsHelper.formatPrice(pricing.monthlyAmount, pricing.currency, langHelper.getLanguage())}</span>
              <span> {strings.PER_MONTH}</span>
            </div>
            <div className="row"><span>{strings.SETUP}</span><strong>{bookcarsHelper.formatPrice(pricing.setupAmount, pricing.currency, langHelper.getLanguage())}</strong></div>
            <div className="row"><span>{strings.TRIAL}</span><strong>{pricing.trialDays} {strings.DAYS}</strong></div>
            <div className="row"><span>{strings.GRACE}</span><strong>{pricing.graceDays} {strings.DAYS}</strong></div>
            {!pricing.priceRuled && <p className="note">{strings.PRICE_PROPOSED}</p>}
            <p className="note">{strings.MANUAL_COLLECTION}</p>
            <h2>{strings.INCLUDED_TITLE}</h2>
            <ul>
              {included.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <div className="actions">
              {contactEmail
                ? <a className="cta" href={`mailto:${contactEmail}`}>{strings.CTA}</a>
                : <Link className="cta" to="/contact">{strings.CTA}</Link>}
              <Link className="secondary" to="/saas-terms">{strings.SAAS_TERMS_LINK}</Link>
            </div>
          </section>
        )}
      </div>
      <Footer />
    </Layout>
  )
}

export default Pricing
