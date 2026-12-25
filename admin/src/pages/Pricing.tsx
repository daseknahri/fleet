import React, { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Paper } from '@mui/material'
import * as bookcarsHelper from ':bookcars-helper'
import { strings } from '@/lang/pricing'
import Layout from '@/components/Layout'
import * as CommercialService from '@/services/CommercialService'
import * as langHelper from '@/utils/langHelper'

import '@/assets/css/pricing.css'

/**
 * Platform pricing (operator test 25 Dec 2026, gap 11). This page
 * used to show the inherited BookCars Free/Basic/Premium plans with
 * a Basic price in dollars, contradicting the Subscription page.
 * There is one offer and one source: GET /api/commercial/pricing
 * (the same commercial config the public storefront reads). If the
 * API cannot be read the page says so instead of inventing a price.
 */
const Pricing = () => {
  const [pricing, setPricing] = useState<CommercialService.PublicPricing | null>(null)
  const [error, setError] = useState(false)

  const load = useCallback(async () => {
    try {
      setError(false)
      setPricing(await CommercialService.getPricing())
    } catch {
      setPricing(null)
      setError(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const language = langHelper.getLanguage()
  const included = [strings.INCLUDED_1, strings.INCLUDED_2, strings.INCLUDED_3, strings.INCLUDED_4]

  return (
    <Layout onLoad={() => {}} strict>
      <div className="pricing">
        <h1 className="pricing-title">{strings.TITLE}</h1>
        <p className="pricing-subtitle">{strings.SUBTITLE}</p>
        {!pricing && !error && <p role="status">{strings.LOADING}</p>}
        {error && (
          <div className="pricing-error" role="alert">
            <p>{strings.LOAD_ERROR}</p>
            <Button variant="outlined" onClick={() => void load()}>{strings.RETRY}</Button>
          </div>
        )}
        {pricing && (
          <Paper className="pricing-card" elevation={10}>
            <h2 className="pricing-plan-title">{strings.FOUNDING_PLAN}</h2>
            <p className="pricing-plan-price">
              {bookcarsHelper.formatPrice(pricing.monthlyAmount, pricing.currency, language)}
              {' '}{strings.PER_MONTH}
            </p>
            <div className="pricing-row">
              <span>{strings.SETUP}</span>
              <strong>{bookcarsHelper.formatPrice(pricing.setupAmount, pricing.currency, language)}</strong>
            </div>
            <div className="pricing-row">
              <span>{strings.TRIAL}</span>
              <strong>{pricing.trialDays} {strings.DAYS}</strong>
            </div>
            <div className="pricing-row">
              <span>{strings.GRACE}</span>
              <strong>{pricing.graceDays} {strings.DAYS}</strong>
            </div>
            {!pricing.priceRuled && <p className="pricing-note">{strings.PRICE_PROPOSED}</p>}
            <p className="pricing-note">{strings.MANUAL_COLLECTION}</p>
            <h3>{strings.INCLUDED_TITLE}</h3>
            <ul className="pricing-plan-features">
              {included.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <p className="pricing-actions">
              <Link to="/billing">{strings.BILLING_LINK}</Link>
            </p>
          </Paper>
        )}
      </div>
    </Layout>
  )
}

export default Pricing
