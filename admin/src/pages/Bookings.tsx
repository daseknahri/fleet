import React, { useMemo, useState, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Typography } from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import env from '@/config/env.config'
import { strings } from '@/lang/bookings'
import { strings as commonStrings } from '@/lang/common'
import { strings as filterStrings } from '@/lang/booking-filter'
import { strings as helpStrings } from '@/lang/help-texts'
import { strings as trashStrings } from '@/lang/trash'
import { strings as cancelStrings } from '@/lang/cancel-requests'
import { strings as amendStrings } from '@/lang/amend-requests'
import * as helper from '@/utils/helper'
import BookingList from '@/components/BookingList'
import ReturnAlertsPopup from '@/components/ReturnAlertsPopup'
import HelpIcon from '@/components/HelpIcon'
import SupplierFilter from '@/components/SupplierFilter'
import StatusFilter from '@/components/StatusFilter'
import BookingFilter from '@/components/BookingFilter'
import * as SupplierService from '@/services/SupplierService'

import '@/assets/css/bookings.css'

const Bookings = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [leftPanel, setLeftPanel] = useState(false)
  const [admin, setAdmin] = useState(false)
  const [allSuppliers, setAllSuppliers] = useState<bookcarsTypes.User[]>([])
  const [defaultSuppliers, setDefaultSuppliers] = useState<string[]>()
  // Wave D — status/search/date/location/supplier filters live in
  // the URL query (shareable; back from a booking restores the
  // list view). No params = the previous defaults (all statuses,
  // no search filter, all suppliers).
  const [searchParams, setSearchParams] = useSearchParams()
  const updateParams = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams)
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === '') {
        next.delete(key)
      } else {
        next.set(key, value)
      }
    })
    setSearchParams(next)
  }
  const statusParam = searchParams.get('status') || ''
  const selectedStatuses = useMemo(() => {
    const known = helper.getBookingStatuses().map((status) => status.value)
    return statusParam.split(',').filter((value) => known.includes(value as bookcarsTypes.BookingStatus)) as bookcarsTypes.BookingStatus[]
  }, [statusParam])
  const statuses = useMemo(() => helper.expandBookingStatuses(
    selectedStatuses.length > 0 ? selectedStatuses : helper.getBookingStatuses().map((status) => status.value),
  ), [selectedStatuses])
  const supplierParam = searchParams.get('suppliers') || ''
  const suppliers = useMemo(
    () => (supplierParam ? supplierParam.split(',').filter(Boolean) : defaultSuppliers),
    [supplierParam, defaultSuppliers],
  )
  const filter = useMemo<bookcarsTypes.Filter | null>(() => {
    const keyword = searchParams.get('q') || undefined
    const from = searchParams.get('from')
    const to = searchParams.get('to')
    const pickupLocation = searchParams.get('pickup') || undefined
    const dropOffLocation = searchParams.get('dropoff') || undefined
    const channelParam = searchParams.get('channel') || undefined
    const channel = channelParam && Object.values(bookcarsTypes.BookingChannel).includes(channelParam as bookcarsTypes.BookingChannel) ? channelParam as bookcarsTypes.BookingChannel : undefined
    if (!keyword && !from && !to && !pickupLocation && !dropOffLocation && !channel) {
      return null
    }
    return {
      keyword,
      from: from ? new Date(`${from}T00:00:00`) : undefined,
      to: to ? new Date(`${to}T00:00:00`) : undefined,
      pickupLocation,
      dropOffLocation,
      channel,
    }
  }, [searchParams])
  // Remount key for the uncontrolled filter widgets so back/forward
  // restores their checkboxes/fields from the URL.
  const filterKey = searchParams.toString()
  const [loadingSuppliers, setLoadingSuppliers] = useState(true)
  // Filter collapse 22 Dec 2026: collapsed by default on every
  // viewport (was: rail always open on desktop, toggle mobile-only).
  // Active filters show as a count badge + chips while collapsed,
  // with clear-all next to the toggle.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const activeChips: string[] = [
    ...(statusParam ? [commonStrings.STATUS] : []),
    ...(supplierParam ? [commonStrings.SUPPLIER] : []),
    ...(filter?.keyword ? [`${commonStrings.SEARCH}: ${filter.keyword}`] : []),
    ...(filter?.from ? [`${commonStrings.FROM}: ${searchParams.get('from')}`] : []),
    ...(filter?.to ? [`${commonStrings.TO}: ${searchParams.get('to')}`] : []),
    ...(filter?.pickupLocation ? [filterStrings.PICK_UP_LOCATION] : []),
    ...(filter?.dropOffLocation ? [filterStrings.DROP_OFF_LOCATION] : []),
    ...(filter?.channel ? [filterStrings.CHANNEL] : []),
  ]
  const activeCount = activeChips.length
  const clearAllFilters = () => {
    const next = new URLSearchParams(searchParams)
    ;['status', 'suppliers', 'q', 'from', 'to', 'pickup', 'dropoff', 'channel'].forEach((key) => next.delete(key))
    setSearchParams(next)
  }
  const [rowCount, setRowCount] = useState<number | null>(null)
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    if (user && user.verified) {
      const col1 = document.querySelector('div.col-1')
      if (col1) {
        setOffset(col1.clientHeight)
      }
    }
  }, [user])

  const handleSupplierFilterChange = (_suppliers: string[]) => {
    const all = bookcarsHelper.flattenSuppliers(allSuppliers)
    updateParams({ suppliers: _suppliers.length === 0 || _suppliers.length >= all.length ? null : _suppliers.join(',') })
  }

  const handleStatusFilterChange = (_statuses: bookcarsTypes.BookingStatus[]) => {
    // The widget reports the expanded set; store the displayed
    // statuses (Paid covers PaidInFull) so the URL stays readable.
    const known = helper.getBookingStatuses().map((status) => status.value)
    const selected = known.filter((value) => _statuses.includes(value))
    updateParams({ status: selected.length === 0 || selected.length === known.length ? null : selected.join(',') })
  }

  const handleBookingFilterSubmit = (_filter: bookcarsTypes.Filter | null) => {
    const day = (value?: Date) => (value ? new Date(value).toISOString().slice(0, 10) : null)
    updateParams({
      q: _filter?.keyword || null,
      from: day(_filter?.from),
      to: day(_filter?.to),
      pickup: _filter?.pickupLocation || null,
      dropoff: _filter?.dropOffLocation || null,
      channel: _filter?.channel || null,
    })
  }

  const onLoad = async (_user?: bookcarsTypes.User) => {
    if (_user) {
      const _admin = helper.admin(_user)
      setUser(_user)
      setAdmin(_admin)
      setLeftPanel(!_admin)
      setLoadingSuppliers(_admin)

      try {
        const _allSuppliers = await SupplierService.getAllSuppliers()
        const _suppliers = _admin ? bookcarsHelper.flattenSuppliers(_allSuppliers) : [_user._id ?? '']
        setAllSuppliers(_allSuppliers)
        setDefaultSuppliers(_suppliers)
      } catch (err) {
        helper.error(err)
        setDefaultSuppliers(_admin ? [] : [_user._id ?? ''])
      } finally {
        setLeftPanel(true)
        setLoadingSuppliers(false)
      }
    }
  }

  return (
    <Layout onLoad={onLoad} strict>
      {canManageBookings && <ReturnAlertsPopup />}
      {user && (
        <div className="bookings">
          <div className="bookings-head">
            <div className="bookings-head__title">
              <Typography component="h1" className="bookings__title">{strings.TITLE}<HelpIcon text={`${helpStrings.BK_H14} ${helpStrings.BK_H16}`} /></Typography>
              {rowCount !== null && <span className="bookings-head__count">{rowCount}</span>}
              <HelpIcon text={strings.HELP_BOOKINGS} />
            </div>
            <div className="bookings-head__actions">
              {canManageBookings && (
                <Button variant="text" size="small" className="bookings-queue-link" onClick={() => navigate('/trash')}>
                  {trashStrings.VIEW_TRASH}
                </Button>
              )}
              {canManageBookings && (
                <Button variant="text" size="small" className="bookings-queue-link" onClick={() => navigate('/cancel-requests')}>
                  {cancelStrings.TITLE}
                </Button>
              )}
              {canManageBookings && (
                <Button variant="text" size="small" className="bookings-queue-link" onClick={() => navigate('/amend-requests')}>
                  {amendStrings.TITLE}
                </Button>
              )}
              <Button variant="outlined" startIcon={<TuneRoundedIcon />} className="bookings-filters-toggle" aria-expanded={filtersOpen} aria-controls="bookings-filters-panel" onClick={() => setFiltersOpen((v) => !v)}>
                {strings.FILTERS}
                {activeCount > 0 && (
                  <span className="bookings-filters-count" aria-label={`${activeCount}`}>{activeCount}</span>
                )}
              </Button>
              {canManageBookings && (
                <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => navigate('/create-booking')}>
                  {strings.NEW_BOOKING}
                </Button>
              )}
            </div>
          </div>
          {activeCount > 0 && (
            <div className="bookings-active-filters">
              {!filtersOpen && activeChips.map((chip) => (
                <span key={chip} className="bookings-filter-chip">{chip}</span>
              ))}
              <Button variant="text" size="small" className="bookings-filters-clear" onClick={clearAllFilters}>
                {strings.CLEAR_FILTERS}
              </Button>
            </div>
          )}
          <div className={`bookings-body${filtersOpen ? ' bookings-body-filters-open' : ''}`}>
          <div className="col-1" id="bookings-filters-panel">
            {leftPanel && (
              <>
                {admin
                  && (
                    <SupplierFilter
                      key={`suppliers-${filterKey}`}
                      suppliers={allSuppliers}
                      initialSuppliers={supplierParam ? supplierParam.split(',').filter(Boolean) : undefined}
                      onChange={handleSupplierFilterChange}
                      className="cl-supplier-filter"
                      collapse
                    />
                  )}
                <StatusFilter
                  key={`status-${filterKey}`}
                  initialStatuses={selectedStatuses}
                  onChange={handleStatusFilterChange}
                  className="cl-status-filter"
                  collapse
                />
                <BookingFilter
                  key={`filter-${filterKey}`}
                  initialFilter={filter}
                  onSubmit={handleBookingFilterSubmit}
                  language={(user && user.language) || env.DEFAULT_LANGUAGE}
                  className="cl-booking-filter"
                  collapse
                />
              </>
            )}
          </div>
          <div className="col-2">
            <BookingList
              containerClassName="bookings"
              offset={offset}
              language={user.language}
              loggedUser={user}
              suppliers={suppliers}
              statuses={statuses}
              filter={filter}
              loading={loadingSuppliers}
              hideDates={env.isMobile}
              checkboxSelection={!env.isMobile}
              onLoad={(data) => setRowCount(data?.rowCount ?? null)}
            />
          </div>
          </div>
        </div>
      )}
    </Layout>
  )
}

export default Bookings
