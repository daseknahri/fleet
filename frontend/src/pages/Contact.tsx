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

  return (
    <Layout onLoad={onLoad} strict={false}>
      <div className="contact">
        <section className="zho-contact-card" aria-label="ZHO Luxury Car">
          <img src={brand.logoSrc} alt="" width={72} height={72} />
          <h1>ZHO Luxury Car</h1>
          <p className="zho-contact-tagline">{en ? brand.taglineEn : brand.taglineFr}</p>
          <p>{brand.address}</p>
          <p>
            <a href={brand.phoneHref}>{brand.phoneDisplay}</a>
            {' · '}
            <a href={brand.whatsappHref} target="_blank" rel="noopener noreferrer">WhatsApp</a>
            {' · '}
            <a href={`mailto:${brand.email}`}>{brand.email}</a>
          </p>
          <p>
            <a href={brand.mapsHref} target="_blank" rel="noopener noreferrer">Google Maps</a>
            {' · '}
            <a href={brand.youtubeHref} target="_blank" rel="noopener noreferrer">YouTube @ZhoLuxurycar</a>
            {' · '}
            <a href={brand.facebookHref} target="_blank" rel="noopener noreferrer">Facebook</a>
          </p>
        </section>
        <ContactForm user={user} className="form" />
      </div>
      <Footer />
    </Layout>
  )
}

export default Contact
