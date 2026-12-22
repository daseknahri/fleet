import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@mui/material'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings } from '@/lang/bookings'
import { strings as commonStrings } from '@/lang/common'
import { strings as filterStrings } from '@/lang/booking-filter'
import * as helper from '@/utils/helper'
import * as SupplierService from '@/services/SupplierService'
import VehicleScheduler from '@/components/VehicleScheduler'
import SupplierFilter from '@/components/SupplierFilter'
import StatusFilter from '@/components/StatusFilter'
import VehicleSchedulerFilter from '@/components/VehicleSchedulerFilter'

import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'

import '@/assets/css/scheduler.css'

// Live statuses by default; Cancelled/Void are opt-in via the
// status filter (Void included there since the calendar fix).
const DEFAULT_STATUSES: bookcarsTypes.BookingStatus[] = [
  bookcarsTypes.BookingStatus.Pending,
  bookcarsTypes.BookingStatus.Deposit,
  bookcarsTypes.BookingStatus.Paid,
  bookcarsTypes.BookingStatus.PaidInFull,
  bookcarsTypes.BookingStatus.Reserved,
]

// Calendar heavy fix 21 Dec 2026: the 320px left panel and the second
// Grid/Month toggle are gone. Filters sit in one compact toolbar row
// above a full-width calendar; the single Vehicles/Month/Week/Day
// control lives in VehicleScheduler, which owns view + date state.
//
// Filter collapse 22 Dec 2026 (his words: "keep the filter collapse
// by default, it took half screen"): the whole filter panel is
// collapsed on every viewport and every load — one Filters toggle
// opens it. Active filters stay visible as a count badge + chips
// while collapsed, with a clear-all next to the toggle, so a hidden
// filter never silently hides bookings. The panel stays mounted
// (hidden) so typed search/locations survive closing it.
const Scheduler = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [admin, setAdmin] = useState(false)
  const [allSuppliers, setAllSuppliers] = useState<bookcarsTypes.User[]>([])
  const [suppliers, setSuppliers] = useState<string[]>()
  const [defaultSuppliers, setDefaultSuppliers] = useState<string[]>()
  const [filter, setFilter] = useState<bookcarsTypes.Filter | null>(null)
  const [statuses, setStatuses] = useState<bookcarsTypes.BookingStatus[]>([...DEFAULT_STATUSES])
  const [filtersOpen, setFiltersOpen] = useState(false)
  // Bumped by clear-all to remount the filter widgets with their
  // internal fields/checkboxes back at the defaults.
  const [filterResetKey, setFilterResetKey] = useState(0)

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
        setDefaultSuppliers(_suppliers)
      } catch (err) {
        helper.error(err)
        const _suppliers = _admin ? [] : [_user._id ?? '']
        setSuppliers(_suppliers)
        setDefaultSuppliers(_suppliers)
      }
    }
  }

  const statusActive = [...statuses].sort().join(',') !== [...DEFAULT_STATUSES].sort().join(',')
  const supplierActive = !!(
    admin
    && suppliers
    && defaultSuppliers
    && (suppliers.length !== defaultSuppliers.length
      || suppliers.some((id) => !defaultSuppliers.includes(id)))
  )
  const activeChips: string[] = [
    ...(statusActive ? [commonStrings.STATUS] : []),
    ...(supplierActive ? [commonStrings.SUPPLIER] : []),
    ...(filter?.keyword ? [`${commonStrings.SEARCH}: ${filter.keyword}`] : []),
    ...(filter?.pickupLocation ? [filterStrings.PICK_UP_LOCATION] : []),
    ...(filter?.dropOffLocation ? [filterStrings.DROP_OFF_LOCATION] : []),
  ]
  const activeCount = activeChips.length

  const clearAllFilters = () => {
    setFilter(null)
    setStatuses([...DEFAULT_STATUSES])
    if (defaultSuppliers) {
      setSuppliers([...defaultSuppliers])
    }
    setFilterResetKey((key) => key + 1)
  }

  return (
    <Layout onLoad={onLoad} strict>
      {user && suppliers && (
        <div className="scheduler">
          <div className="scheduler-toolbar">
            {canManageBookings && (
              <Button variant="contained" className="btn-primary cl-new-booking" size="small" onClick={() => navigate('/create-booking')}>
                {strings.NEW_BOOKING}
              </Button>
            )}
            <Button
              variant="outlined"
              startIcon={<TuneRoundedIcon />}
              className="scheduler-filters-toggle"
              aria-expanded={filtersOpen}
              aria-controls="scheduler-filters-panel"
              onClick={() => setFiltersOpen((open) => !open)}
            >
              {strings.FILTERS}
              {activeCount > 0 && (
                <span className="scheduler-filters-count" aria-label={`${activeCount}`}>{activeCount}</span>
              )}
            </Button>
            {!filtersOpen && activeChips.map((chip) => (
              <span key={chip} className="scheduler-filter-chip">{chip}</span>
            ))}
            {activeCount > 0 && (
              <Button variant="text" size="small" className="scheduler-filters-clear" onClick={clearAllFilters}>
                {strings.CLEAR_FILTERS}
              </Button>
            )}
          </div>
          <div
            id="scheduler-filters-panel"
            className="scheduler-filters"
            hidden={!filtersOpen}
          >
            {admin && (
              <SupplierFilter
                key={`suppliers-${filterResetKey}`}
                suppliers={allSuppliers}
                onChange={setSuppliers}
                className="cl-supplier-filter"
                collapse
              />
            )}
            <StatusFilter
              key={`status-${filterResetKey}`}
              onChange={setStatuses}
              className="cl-status-filter"
              initialStatuses={statuses}
              includeVoid
              emptyMeansAll={false}
              collapse
            />
            <VehicleSchedulerFilter
              key={`search-${filterResetKey}`}
              onSubmit={setFilter}
              className="cl-scheduler-filter"
              collapse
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
