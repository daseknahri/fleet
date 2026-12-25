import React from 'react'
import * as bookcarsTypes from ':bookcars-types'
import SupplierLogo from '@/components/SupplierLogo'

import '@/assets/css/supplier-badge.css'

interface SupplierBadgeProps {
    supplier: bookcarsTypes.User
}

const SupplierBadge = ({ supplier }: SupplierBadgeProps) => {
    return supplier && (
        <div className="supplier-badge" title={supplier.fullName}>
            <span className="supplier-badge-logo">
                <SupplierLogo name={supplier.fullName} avatar={supplier.avatar} />
            </span>
            <a href={`/supplier?c=${supplier._id}`} className="supplier-badge-info">
                {supplier.fullName}
            </a>
        </div>
    )
}

export default SupplierBadge
