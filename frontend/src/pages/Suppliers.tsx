import React from 'react'
import Layout from '@/components/Layout'
import SupplierList from '@/components/SupplierList'
import Footer from '@/components/Footer'
import { strings } from '@/lang/suppliers'

import '@/assets/css/suppliers.css'

const Suppliers = () => {
  const onLoad = () => {
  }

  return (
    <Layout onLoad={onLoad} strict={false}>
      <div className="suppliers">
        <h1>{strings.TITLE}</h1>
        <p>{strings.INTRO}</p>
        <SupplierList />
      </div>
      <Footer />
    </Layout>
  )
}

export default Suppliers
