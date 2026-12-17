import React from 'react'
import { strings } from '@/lang/saas-terms'
import Layout from '@/components/Layout'
import Footer from '@/components/Footer'

import '@/assets/css/tos.css'

const SaasTerms = () => (
  <Layout onLoad={() => {}} strict={false}>
    <div className="tos">
      <h1>{strings.TITLE}</h1>
      <p>{strings.SAAS_TERMS}</p>
    </div>
    <Footer />
  </Layout>
)

export default SaasTerms
