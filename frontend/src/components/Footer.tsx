import React from 'react'
import { useNavigate } from 'react-router-dom'
import { Link } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/footer'
import NewsletterForm from '@/components/NewsletterForm'
import env from '@/config/env.config'
import brand from '@/config/brand'
import { useSetting } from '@/context/SettingContext'

import Stripe from '@/assets/img/stripe.png'
import PayPal from '@/assets/img/paypal.png'
import '@/assets/css/footer.css'

const SecurePayment = env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe ? Stripe : PayPal

const Footer = () => {
  const navigate = useNavigate()
  const { settings } = useSetting()
  // R28 - never advertise a secure-payment provider that is not
  // configured: same backend boolean the checkout uses, with the
  // frontend-key fallback until settings load.
  const frontendKeyPresent = env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe
    ? Boolean(env.STRIPE_PUBLISHABLE_KEY) && env.STRIPE_PUBLISHABLE_KEY !== 'undefined'
    : Boolean(env.PAYPAL_CLIENT_ID) && env.PAYPAL_CLIENT_ID !== 'undefined'
  const onlinePaymentAvailable = settings?.paymentProviders
    ? (env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe ? settings.paymentProviders.stripe : settings.paymentProviders.paypal)
    : frontendKeyPresent

  // B-F-13: footer links are real links; keep SPA navigation.
  const go = (path: string) => (e: React.MouseEvent) => {
    e.preventDefault()
    navigate(path)
  }

  return (
    <div className="footer">
      <div className="header">{brand.logoSrc && <img className="zho-logo" src={brand.logoSrc} alt="" width={48} height={48} />}<span>{env.WEBSITE_NAME}</span></div>
      <div className="footer-tagline">{brand.taglineFr}{brand.city ? ` \u00b7 ${brand.city}` : ''}</div>
      <section className="main">
        <div className="main-section">
          <div className="title">{strings.CORPORATE}</div>
          <ul className="links">
            <li><Link href="/about" underline="hover" color="inherit" onClick={go('/about')}>{strings.ABOUT}</Link></li>
            <li><Link href="/cookie-policy" underline="hover" color="inherit" onClick={go('/cookie-policy')}>{strings.COOKIE_POLICY}</Link></li>
            <li><Link href="/privacy" underline="hover" color="inherit" onClick={go('/privacy')}>{strings.PRIVACY_POLICY}</Link></li>
            <li><Link href="/tos" underline="hover" color="inherit" onClick={go('/tos')}>{strings.TOS}</Link></li>
            <li><Link href="/for-agencies" underline="hover" color="inherit" onClick={go('/for-agencies')}>{strings.FOR_AGENCIES}</Link></li>
            <li><Link href="/saas-terms" underline="hover" color="inherit" onClick={go('/saas-terms')}>{strings.SAAS_TERMS}</Link></li>
          </ul>
        </div>
        <div className="main-section">
          <div className="title">{strings.CONTACT}</div>
          {brand.address && <p className="footer-address">{brand.address}</p>}
          <ul className="links">
            {brand.phoneHref && <li><Link href={brand.phoneHref} underline="hover" color="inherit">{brand.phoneDisplay}</Link></li>}
            {brand.whatsappHref && <li><Link href={brand.whatsappHref} target="_blank" rel="noopener noreferrer" underline="hover" color="inherit">WhatsApp</Link></li>}
            {brand.email && <li><Link href={`mailto:${brand.email}`} underline="hover" color="inherit">{brand.email}</Link></li>}
            {brand.mapsHref && <li><Link href={brand.mapsHref} target="_blank" rel="noopener noreferrer" underline="hover" color="inherit">Google Maps</Link></li>}
            {brand.youtubeHref && <li><Link href={brand.youtubeHref} target="_blank" rel="noopener noreferrer" underline="hover" color="inherit">{brand.youtubeLabel}</Link></li>}
            {brand.facebookHref && <li><Link href={brand.facebookHref} target="_blank" rel="noopener noreferrer" underline="hover" color="inherit">Facebook</Link></li>}
          </ul>
        </div>
        <div className="main-section">
          <div className="title">{strings.RENT}</div>
          <ul className="links">
            {!env.HIDE_SUPPLIERS && <li><Link href="/suppliers" underline="hover" color="inherit" onClick={go('/suppliers')}>{strings.SUPPLIERS}</Link></li>}
            <li><Link href="/locations" underline="hover" color="inherit" onClick={go('/locations')}>{strings.LOCATIONS}</Link></li>
          </ul>
        </div>
        <div className="main-section">
          <div className="title">{strings.SUPPORT}</div>
          <ul className="links">
            <li><Link href="/contact" underline="hover" color="inherit" onClick={go('/contact')}>{strings.CONTACT}</Link></li>
            <li><Link href="/faq" underline="hover" color="inherit" onClick={go('/faq')}>{strings.FAQ}</Link></li>
          </ul>
          {/* B-F-43: social icons removed — they linked to the platforms'
              homepages, not the business's profiles, and no real profile
              URLs exist in the repo or config. */}
          <div className="newsletter">
            <NewsletterForm />
          </div>
        </div>
      </section>
      {onlinePaymentAvailable && (
        <section className="payment">
          <div className="payment-text">
            {strings.SECURE_PAYMENT}
          </div>
          <img
            src={SecurePayment}
            alt=""
            style={{ height: env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.PayPal ? 64 : 'auto' }}
          />
        </section>
      )}
      <section className="copyright">
        <div className="copyright">
          <span>{strings.COPYRIGHT_PART1}</span>
          <span>{strings.COPYRIGHT_PART2}</span>
        </div>
      </section>
    </div>
  )
}
export default Footer
