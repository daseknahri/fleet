import React, { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Button,
  Typography,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormControlLabel,
  Checkbox,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import env from '@/config/env.config'
import { strings } from '@/lang/clients'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as commonStrings } from '@/lang/common'
import Search from '@/components/Search'
import UserList from '@/components/UserList'

import '@/assets/css/clients.css'

const Clients = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const clientsDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadClients)
  const canManageClients = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageClients)
  const [user, setUser] = useState<bookcarsTypes.User>()
  const [keyword, setKeyword] = useState('')
  // F5b (W2-04): client-list filters, passed down to UserList (which
  // sends them as GetUsersBody.filters). Held in state so the object
  // identity only changes on user action.
  // Opfix26 C - dashboard action queue deep-links here with
  // ?attention=1 (missing documents / invalid phone).
  const [searchParams] = useSearchParams()
  const [filters, setFilters] = useState<bookcarsTypes.ClientListFilters>(() => ({
    ...(searchParams.get('attention') === '1' ? { attention: true } : {}),
    ...(searchParams.get('missingDocs') === '1' ? { missingDocs: true } : {}),
  }))
  const hasActiveFilters = !!(filters.clientStatus || filters.clientType || filters.missingDocs || filters.hasContracts || filters.attention)
  // App-shape list pattern (same as Cars/Bookings): search + Filters
  // toggle + one Add. The filter row starts folded, except when a
  // dashboard deep-link arrived with a filter already on - then it
  // opens so the operator sees why the list is narrowed.
  const [filtersOpen, setFiltersOpen] = useState(hasActiveFilters)

  return (
    <Layout strict onLoad={setUser}>
      {user && clientsDenied && <AccessDenied />}
      {user && !clientsDenied && (
        <div className="agency-clients">
          <div className="agency-clients__heading">
            <div>
              <Typography component="h1" className="agency-clients__title">{strings.TITLE}<HelpIcon text={helpStrings.USER_U17} /></Typography>
              <Typography className="agency-clients__subtitle">{strings.SUBTITLE}</Typography>
            </div>
            {canManageClients && (
              <Button
                variant="contained"
                startIcon={<AddRoundedIcon />}
                className="agency-clients__action"
                onClick={() => navigate('/create-user?type=user&from=clients')}
              >
                {strings.ADD_CLIENT}
              </Button>
            )}
            <Button variant="outlined" startIcon={<TuneRoundedIcon />} className="agency-clients__filters-toggle" aria-expanded={filtersOpen} aria-controls="clients-filters-panel" onClick={() => setFiltersOpen((v) => !v)}>
              {strings.FILTERS}
            </Button>
          </div>

          <div className="agency-clients__toolbar">
            <Search onSubmit={setKeyword} className="agency-clients__search" />
            {filtersOpen && (
            <div id="clients-filters-panel" style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginTop: 12, minWidth: 0 }}>
              <FormControl variant="outlined" size="small" style={{ minWidth: 150, flex: '1 1 150px' }}>
                <InputLabel id="clients-filter-status-label">{strings.FILTER_STATUS}</InputLabel>
                <Select
                  labelId="clients-filter-status-label"
                  label={strings.FILTER_STATUS}
                  value={filters.clientStatus || ''}
                  onChange={(e) => setFilters({ ...filters, clientStatus: e.target.value || undefined })}
                >
                  <MenuItem value="">{strings.FILTER_ALL}</MenuItem>
                  <MenuItem value={bookcarsTypes.ClientStatus.Active}>{commonStrings.CLIENT_STATUS_ACTIVE}</MenuItem>
                  <MenuItem value={bookcarsTypes.ClientStatus.UnderReview}>{commonStrings.CLIENT_STATUS_UNDER_REVIEW}</MenuItem>
                  <MenuItem value={bookcarsTypes.ClientStatus.Blocked}>{commonStrings.CLIENT_STATUS_BLOCKED}</MenuItem>
                </Select>
              </FormControl>
              <FormControl variant="outlined" size="small" style={{ minWidth: 150, flex: '1 1 150px' }}>
                <InputLabel id="clients-filter-type-label">{strings.FILTER_TYPE}</InputLabel>
                <Select
                  labelId="clients-filter-type-label"
                  label={strings.FILTER_TYPE}
                  value={filters.clientType || ''}
                  onChange={(e) => setFilters({ ...filters, clientType: e.target.value || undefined })}
                >
                  <MenuItem value="">{strings.FILTER_ALL}</MenuItem>
                  <MenuItem value={bookcarsTypes.ClientType.Individual}>{commonStrings.CLIENT_TYPE_INDIVIDUAL}</MenuItem>
                  <MenuItem value={bookcarsTypes.ClientType.Company}>{commonStrings.CLIENT_TYPE_COMPANY}</MenuItem>
                </Select>
              </FormControl>
              <FormControlLabel
                control={(
                  <Checkbox
                    checked={!!filters.missingDocs}
                    onChange={(e) => setFilters({ ...filters, missingDocs: e.target.checked || undefined })}
                    color="primary"
                  />
                )}
                label={strings.FILTER_MISSING_DOCS}
              />
              <FormControlLabel
                control={(
                  <Checkbox
                    checked={!!filters.attention}
                    onChange={(e) => setFilters({ ...filters, attention: e.target.checked || undefined })}
                    color="primary"
                  />
                )}
                label={strings.FILTER_ATTENTION}
              />
              <FormControlLabel
                control={(
                  <Checkbox
                    checked={!!filters.hasContracts}
                    onChange={(e) => setFilters({ ...filters, hasContracts: e.target.checked || undefined })}
                    color="primary"
                  />
                )}
                label={strings.FILTER_HAS_CONTRACTS}
              />
              {hasActiveFilters && (
                <Button variant="text" size="small" onClick={() => setFilters({})}>
                  {strings.FILTER_CLEAR}
                </Button>
              )}
            </div>
            )}
          </div>

          <section className="agency-clients__table" aria-label={strings.TITLE}>
            <UserList
              user={user}
              types={[bookcarsTypes.UserType.User]}
              keyword={keyword}
              filters={filters}
              checkboxSelection={!env.isMobile}
              hideDesktopColumns={env.isMobile}
              clientMode
            />
          </section>
        </div>
      )}
    </Layout>
  )
}

export default Clients
