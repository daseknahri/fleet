import React, { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { strings } from '@/lang/commercial'
import * as CommercialService from '@/services/CommercialService'

import '@/assets/css/commercial.css'

/**
 * Commercial P0 — in-app dunning banner. Silent when there is no
 * session, no subscription warning, or the request fails: billing
 * must never break the admin shell.
 */
const SubscriptionBanner = () => {
  const location = useLocation()
  const [warning, setWarning] = useState<string | null>(null)
  const [status, setStatus] = useState('')

  useEffect(() => {
    if (['/sign-in', '/forgot-password', '/reset-password', '/activate'].includes(location.pathname)) {
      setWarning(null)
      return undefined
    }
    let cancelled = false
    CommercialService.getStatus()
      .then((data) => {
        if (!cancelled) {
          setWarning(data.enforcement.warning)
          setStatus(data.subscription?.derivedStatus || 'none')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWarning(null)
        }
      })
    return () => {
 cancelled = true 
}
  }, [location.pathname])

  if (!warning || location.pathname === '/billing' || location.pathname === '/sign-in') {
    return null
  }
  const blocked = status === 'paused' || status === 'suspended' || status === 'cancelled'
  return (
    <div className={`subscription-banner ${blocked ? 'block' : 'warn'}`} role="status">
      {strings.BILLING_TITLE}: {status}. {strings.ENFORCEMENT_WARN}{' '}
      <Link to="/billing">{strings.OPEN_PAGE}</Link>
    </div>
  )
}

export default SubscriptionBanner
