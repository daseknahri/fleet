import React, { useEffect, useState } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import SupplierLogo from '@/components/SupplierLogo'
import * as SupplierService from '@/services/SupplierService'
import { strings as commonStrings } from '@/lang/common'
import Progress from '@/components/Progress'

import '@/assets/css/supplier-list.css'

const SupplierList = () => {
  const [suppliers, setSuppliers] = useState<bookcarsTypes.User[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const fetch = async () => {
      try {
        const _suppliers = await SupplierService.getAllSuppliers()
        setSuppliers(_suppliers)
      } finally {
        setLoading(false)
      }
    }

    fetch()
  }, [])

  return (
    <div className="supplier-list">
      {loading ? (
        <Progress />
      ) : suppliers.length === 0 ? (
        <div style={{ width: '100%', textAlign: 'center', marginTop: 15, color: '#717171' }}>{commonStrings.NO_SUPPLIERS}</div>
      ) : (
        suppliers.map((supplier) => (
          <div key={supplier._id} className="supplier" title={supplier.fullName}>
            <div className="img">
              <SupplierLogo name={supplier.fullName} avatar={supplier.avatar} />
            </div>
            <div className="name">{supplier.fullName}</div>
            {(supplier.location || supplier.city || supplier.phone) && (
              <div className="meta">{[supplier.location || supplier.city, supplier.phone].filter(Boolean).join(' · ')}</div>
            )}
          </div>
        ))
      )}
    </div>
  )
}

export default SupplierList
