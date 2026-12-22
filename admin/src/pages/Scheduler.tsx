import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings } from '@/lang/bookings'
import env from '@/config/env.config'
import * as helper from '@/utils/helper'
import * as SupplierService from '@/services/SupplierService'
import VehicleScheduler from '@/components/VehicleScheduler'
import SupplierFilter from '@/components/SupplierFilter'
import StatusFilter from '@/components/StatusFilter'
import VehicleSchedulerFilter from '@/components/VehicleSchedulerFilter'

import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'

import '@/assets/css/scheduler.css'

// Calendar heavy fix 21 Dec 2026: the 320px left panel and the second
// Grid/Month toggle are gone. Filters sit in one compact toolbar row
// above a full-width calendar; the single Vehicles/Month/Week/Day
// control lives in VehicleScheduler, which owns view + date state.
const Scheduler = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [admin, setAdmin] = useState(false)
  const [allSuppliers, setAllSuppliers] = useState<bookcarsTypes.User[]>([])
  const [suppliers, setSuppliers] = useState<string[]>()
  const [filter, setFilter] = useState<bookcarsTypes.Filter | null>(null)
  // Live statuses by default; Cancelled/Void are opt-in via the
  // status filter (Void included there since this fix).
  const [statuses, setStatuses] = useState<bookcarsTypes.BookingStatus[]>([
    bookcarsTypes.BookingStatus.Pending,
    bookcarsTypes.BookingStatus.Deposit,
    bookcarsTypes.BookingStatus.Paid,
    bookcarsTypes.BookingStatus.PaidInFull,
    bookcarsTypes.BookingStatus.Reserved,
  ])

  const onLoad = async (_user?: bookcarsTypes.User) => {
    if (_user) {
      const _admin = helper.admin(_user)
      setUser(_user)
      setAdmin(_admin)

      try {
        const _allSuppliers = await SupplierService.getAllSuppliers()
        const _suppliers = _admin ? bookcarsHelper.flattenSuppliers(_allSuppliers) : [_user._id ?? '']
        setAllSuppliers(_allSuppliers)
        setSuppliers(_suppliers)
      } catch (err) {
        helper.error(err)
        setSuppliers(_admin ? [] : [_user._id ?? ''])
      }
    }
  }

  return (
    <Layout onLoad={onLoad} strict>
      {user && suppliers && (
        <div className="scheduler">
          <div className="scheduler-filters">
            {canManageBookings && (
              <Button variant="contained" className="btn-primary cl-new-booking" size="small" onClick={() => navigate('/create-booking')}>
                {strings.NEW_BOOKING}
              </Button>
            )}
            {admin && (
              <SupplierFilter
                suppliers={allSuppliers}
                onChange={setSuppliers}
                className="cl-supplier-filter"
              />
            )}
            <StatusFilter
              onChange={setStatuses}
              className="cl-status-filter"
              initialStatuses={statuses}
              includeVoid
              emptyMeansAll={false}
            />
            <VehicleSchedulerFilter
              onSubmit={setFilter}
              className="cl-scheduler-filter"
              collapse={!env.isMobile}
            />
          </div>
          <VehicleScheduler
            suppliers={suppliers}
            statuses={statuses}
            filter={filter}
            language={user.language!}
            canCreate={canManageBookings}
          />
        </div>
      )}
    </Layout>
  )
}

export default Scheduler
