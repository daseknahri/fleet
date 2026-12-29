import React, { useState } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import ContactForm from '@/components/ContactForm'
import Footer from '@/components/Footer'
import brand from '@/config/brand'
import * as UserService from '@/services/UserService'

import '@/assets/css/contact.css'

const Contact = () => {
  const [user, setUser] = useState<bookcarsTypes.User>()
  const language = UserService.getLanguage()
  const en = language === 'en'

  const onLoad = (_user?: bookcarsTypes.User) => {
    setUser(_user)
  }

  // Only contact channels this client actually configured are shown;
  // an unconfigured copy never borrows another agency's identity.
  const direct = [
    brand.phoneHref && <a key="phone" href={brand.phoneHref}>{brand.phoneDisplay}</a>,
    brand.whatsappHref && <a key="whatsapp" href={brand.whatsappHref} target="_blank" rel="noopener noreferrer">WhatsApp</a>,
    brand.email && <a key="email" href={`mailto:${brand.email}`}>{brand.email}</a>,
  ].filter(Boolean)
  const social = [
    brand.mapsHref && <a key="maps" href={brand.mapsHref} target="_blank" rel="noopener noreferrer">Google Maps</a>,
    brand.youtubeHref && <a key="youtube" href={brand.youtubeHref} target="_blank" rel="noopener noreferrer">{brand.youtubeLabel}</a>,
    brand.facebookHref && <a key="facebook" href={brand.facebookHref} target="_blank" rel="noopener noreferrer">Facebook</a>,
  ].filter(Boolean)
  const join = (items: React.ReactNode[]) => items.map((item, i) => (
    <React.Fragment key={i}>{i > 0 && ' \u00b7 '}{item}</React.Fragment>
  ))

  return (
    <Layout onLoad={onLoad} strict={false}>
      <div className="contact">
        <section className="zho-contact-card" aria-label={brand.name}>
          {brand.logoSrc && <img src={brand.logoSrc} alt="" width={72} height={72} />}
          <h1>{brand.name}</h1>
          <p className="zho-contact-tagline">{en ? brand.taglineEn : brand.taglineFr}</p>
          {brand.address && <p>{brand.address}</p>}
          {direct.length > 0 && <p>{join(direct)}</p>}
          {social.length > 0 && <p>{join(social)}</p>}
        </section>
        <ContactForm user={user} className="form" />
      </div>
      <Footer />
    </Layout>
  )
}

export default Contact
