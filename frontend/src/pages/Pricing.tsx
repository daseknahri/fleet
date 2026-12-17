import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { strings } from '@/lang/pricing'
import Layout from '@/components/Layout'
import Footer from '@/components/Footer'
import * as CommercialService from '@/services/CommercialService'
import env from '@/config/env.config'

import '@/assets/css/pricing.css'

/**
 * Commercial P0 — agency pricing page. Prices come from the backend
 * commercial config (env-driven, founding price labelled proposed
 * until ruled). No invented claims, no online-payment promise.
 */
const Pricing = () => {
  const [pricing, setPricing] = useState<CommercialService.PublicPricing | null>(null)

  useEffect(() => {
    let cancelled = false
    CommercialService.getPricing()
      .then((data) => {
 if (!cancelled) {
setPricing(data)
} 
})
      .catch(() => {
 if (!cancelled) {
setPricing(null)
} 
})
    return () => {
 cancelled = true 
}
  }, [])

  const contactEmail = pricing?.contactEmail || env.CONTACT_EMAIL
  const included = [strings.INCLUDED_1, strings.INCLUDED_2, strings.INCLUDED_3, strings.INCLUDED_4]

  return (
    <Layout onLoad={() => {}} strict={false}>
      <div className="pricing-page">
        <h1>{strings.TITLE}</h1>
        <p className="subtitle">{strings.SUBTITLE}</p>
        {!pricing && <p>{strings.LOADING}</p>}
        {pricing && (
          <section className="pricing-card">
            <div className="price">
              <span className="amount">{pricing.monthlyAmount.toLocaleString()} {pricing.currency}</span>
              <span> {strings.PER_MONTH}</span>
            </div>
            <div className="row"><span>{strings.SETUP}</span><strong>{pricing.setupAmount.toLocaleString()} {pricing.currency}</strong></div>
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
