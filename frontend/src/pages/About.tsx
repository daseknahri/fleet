import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@mui/material'
import { strings } from '@/lang/about'
import Layout from '@/components/Layout'
import Footer from '@/components/Footer'
import env from '@/config/env.config'
import * as SupplierService from '@/services/SupplierService'
import { resolveAboutIdentity } from '@/utils/aboutIdentity'

import '@/assets/css/about.css'

/**
 * About (opfix26-d, 25 Dec 2026): agency-identity-ready. When the
 * configured data holds exactly one real agency, the page names
 * that agency (the public all-suppliers endpoint already hides
 * seed/hidden suppliers from anonymous visitors); otherwise it
 * falls back to the platform brand. Copy states only what the
 * service does - no invented identity, city, contact details or
 * marketing claims.
 */
const About = () => {
  const navigate = useNavigate()
  const [agencyName, setAgencyName] = useState(env.WEBSITE_NAME)

  useEffect(() => {
    let cancelled = false
    SupplierService.getAllSuppliers()
      .then((suppliers) => {
        if (!cancelled) {
          setAgencyName(resolveAboutIdentity(suppliers, env.WEBSITE_NAME).name)
        }
      })
      .catch(() => {
        // Brand fallback already shown; About must never break on load.
      })
    return () => {
      cancelled = true
    }
  }, [])

  const named = (text: string) => text.replace(/\{name\}/g, agencyName)
  const onLoad = () => { }

  return (
    <Layout onLoad={onLoad} strict={false}>
      <div className="about">
        <h1>{named(strings.TITLE1)}</h1>
        <h2>{named(strings.SUBTITLE1)}</h2>
        <p>{named(strings.CONTENT1)}</p>

        <h2>{named(strings.TITLE2)}</h2>
        <h2>{named(strings.SUBTITLE2)}</h2>
        <p>{named(strings.CONTENT2)}</p>

        <Button
          variant="contained"
          className="btn-primary"
          aria-label={strings.FIND_DEAL}
          onClick={() => navigate('/')}
        >
          {strings.FIND_DEAL}
        </Button>
      </div>

      <Footer />
    </Layout>
  )
}

export default About
