import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Chip, FormControlLabel, MenuItem, Select, TextField, Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as SupplierService from '@/services/SupplierService'
import * as AgencyMembershipService from '@/services/AgencyMembershipService'
import * as LocationService from '@/services/LocationService'
import Layout from '@/components/Layout'
import SessionList from '@/components/SessionList'
import * as helper from '@/utils/helper'
import { teamMemberFormValid } from '@/utils/formValidation'
import env from '@/config/env.config'
import * as UserService from '@/services/UserService'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { strings } from '@/lang/team'
import { strings as helpStrings } from '@/lang/help-texts'
import { useAgencyPermissions } from '@/context/AgencyPermissionContext'

import '@/assets/css/team.css'

interface MembershipForm {
  email: string
  fullName: string
  password: string
  role: bookcarsTypes.AgencyRole
}

interface MembershipRow extends bookcarsTypes.AgencyMembership {}

const emptyForm = (): MembershipForm => ({
  email: '', fullName: '', password: '', role: bookcarsTypes.AgencyRole.CounterAgent,
})

const roleLabel = (role: bookcarsTypes.AgencyRole) => {
  switch (role) {
    case bookcarsTypes.AgencyRole.Manager: return strings.MANAGER
    case bookcarsTypes.AgencyRole.CounterAgent: return strings.COUNTER_AGENT
    case bookcarsTypes.AgencyRole.Accountant: return strings.ACCOUNTANT
    case bookcarsTypes.AgencyRole.Mechanic: return strings.MECHANIC
    case bookcarsTypes.AgencyRole.ReadOnly: return strings.READ_ONLY
    default: return role
  }
}

// GA #9 (1 Jan 2027) - operator-meaningful permissions the owner can
// grant/revoke per person. Values are the backend AgencyPermission
// strings; the backend validates every save (unknown or
// owner-equivalent grants are refused), so this list is presentation
// only and can never widen access by itself.
const EXCEPTION_PERMISSIONS: { value: string, label: () => string }[] = [
  { value: 'decideRefunds', label: () => strings.PERM_DECIDE_REFUNDS },
  { value: 'deleteBookings', label: () => strings.PERM_DELETE_BOOKINGS },
  { value: 'manageCash', label: () => strings.PERM_MANAGE_CASH },
  { value: 'manageBookings', label: () => strings.PERM_MANAGE_BOOKINGS },
  { value: 'manageFleet', label: () => strings.PERM_MANAGE_FLEET },
  { value: 'manageClients', label: () => strings.PERM_MANAGE_CLIENTS },
  { value: 'manageInvoices', label: () => strings.PERM_MANAGE_INVOICES },
  { value: 'decideInvoices', label: () => strings.PERM_DECIDE_INVOICES },
  { value: 'manageExpenses', label: () => strings.PERM_MANAGE_EXPENSES },
  { value: 'recordPayments', label: () => strings.PERM_RECORD_PAYMENTS },
  { value: 'readReports', label: () => strings.PERM_READ_REPORTS },
  { value: 'manageAgents', label: () => strings.PERM_MANAGE_AGENTS },
  { value: 'manageLocations', label: () => strings.PERM_MANAGE_LOCATIONS },
  { value: 'managePrivateDocuments', label: () => strings.PERM_MANAGE_PRIVATE_DOCUMENTS },
]

const statusLabel = (status: bookcarsTypes.AgencyMembershipStatus) => {
  switch (status) {
    case bookcarsTypes.AgencyMembershipStatus.Active: return strings.ACTIVE
    case bookcarsTypes.AgencyMembershipStatus.Suspended: return strings.SUSPENDED
    case bookcarsTypes.AgencyMembershipStatus.Pending: return strings.PENDING
    default: return status
  }
}

const Team = () => {
  const [user, setUser] = useState<bookcarsTypes.User>()
  const [language] = useState(UserService.getLanguage())
  const isRtl = language === 'ar'
  const isAdmin = helper.admin(user)
  const isAgencyOwner = user?.type === bookcarsTypes.UserType.Supplier
  const [agencies, setAgencies] = useState<bookcarsTypes.User[]>([])
  const [selectedAgencyId, setSelectedAgencyId] = useState<string>('')
  const [memberships, setMemberships] = useState<MembershipRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [networkError, setNetworkError] = useState(false)
  const [unauthorized, setUnauthorized] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  // F8 / W5 T4 — membership removal: the row awaiting confirmation.
  const [removeTarget, setRemoveTarget] = useState<MembershipRow | null>(null)
  // R34 (gap-hunt #5) - staff session list/revoke dialog target.
  const [sessionsTarget, setSessionsTarget] = useState<{ userId: string, name: string } | null>(null)
  // GA #9 - exceptions dialog target + its editable state.
  const [exceptionsTarget, setExceptionsTarget] = useState<MembershipRow | null>(null)
  const [grantSet, setGrantSet] = useState<string[]>([])
  const [revokeSet, setRevokeSet] = useState<string[]>([])
  const [scopeIds, setScopeIds] = useState<string[]>([])
  const [branchOptions, setBranchOptions] = useState<bookcarsTypes.Location[]>([])
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState(false)
  const [form, setForm] = useState<MembershipForm>(emptyForm)

  const canManage = useMemo(() => isAdmin || isAgencyOwner, [isAdmin, isAgencyOwner])
  // Help+simplify: Manager sees Team read-only (backend canReadMemberships
  // = Owner+Manager, manage = Owner only) instead of a dead end.
  const agencyPermissions = useAgencyPermissions()
  const isManager = agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager

  const loadAgencies = useCallback(async () => {
    if (!isAdmin) {
      return
    }
    try {
      const rows = await SupplierService.getAllSuppliers()
      setAgencies(rows)
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status
      setLoadError(true)
      setUnauthorized(status === 401 || status === 403)
      setNetworkError(!(status === 401 || status === 403))
      helper.error(error, status === 401 || status === 403 ? strings.UNAUTHORIZED : strings.NETWORK_ERROR)
    }
  }, [isAdmin])

  const loadMemberships = useCallback(async (supplierId: string) => {
    setLoading(true)
    setLoadError(false)
    setNetworkError(false)
    setUnauthorized(false)
    try {
      const rows = isAdmin || isAgencyOwner
        ? await AgencyMembershipService.list(supplierId)
        : await AgencyMembershipService.listCurrent()
      setMemberships(rows as MembershipRow[])
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status
      setLoadError(true)
      setUnauthorized(status === 401 || status === 403)
      setNetworkError(!(status === 401 || status === 403))
      helper.error(error, status === 401 || status === 403 ? strings.UNAUTHORIZED : strings.NETWORK_ERROR)
    } finally {
      setLoading(false)
    }
  }, [isAdmin, isAgencyOwner])

  useEffect(() => {
    if (isAdmin) {
      void loadAgencies()
    }
  }, [isAdmin, loadAgencies])

  useEffect(() => {
    if (isAdmin && agencies.length && !selectedAgencyId) {
      setSelectedAgencyId(agencies[0]._id || '')
    }
    if (isAgencyOwner && user?._id && !selectedAgencyId) {
      setSelectedAgencyId(user._id)
    }
    if (isAdmin && !agencies.length && !selectedAgencyId) {
      setLoading(false)
    }
  }, [isAdmin, isAgencyOwner, user?._id, agencies, selectedAgencyId])

  const userKnown = !!user

  useEffect(() => {
    document.documentElement.dir = isRtl ? 'rtl' : 'ltr'
    if (!userKnown) {
      // Identity is not known yet (Layout onLoad is async). Loading now would
      // fire a spurious /current request that the backend rejects with 400
      // for admin and supplier sessions, which have no implicit current agency.
      return
    }
    if ((isAdmin || isAgencyOwner) && selectedAgencyId) {
      void loadMemberships(selectedAgencyId)
    } else if (isManager) {
      void loadMemberships('')
    } else if (!isAdmin && !isAgencyOwner && agencyPermissions?.loaded) {
      // QA 12 Dec — team administration is owner/manager only; other
      // staff get the unauthorized state without a 403 request.
      setLoading(false)
      setUnauthorized(true)
    }
  }, [selectedAgencyId, isAdmin, isAgencyOwner, isManager, agencyPermissions?.loaded, isRtl, loadMemberships, userKnown])

  const handleCreate = async () => {
    // E2E-A: whitespace name, invalid email and short password
    // refuse here (the dialog is not a native form submit).
    if (!teamMemberFormValid(form, env.PASSWORD_MIN_LENGTH)) {
      setFormError(true)
      return
    }
    const supplierId = isAdmin || isAgencyOwner ? selectedAgencyId : memberships[0]?.supplier || ''
    if (!supplierId) {
      setFormError(true)
      return
    }
    setSaving(true)
    setFormError(false)
    try {
      await AgencyMembershipService.create(supplierId, {
        email: form.email.trim().toLowerCase(),
        fullName: form.fullName.trim(),
        password: form.password,
        role: form.role,
      })
      setDialogOpen(false)
      setForm(emptyForm())
      void loadMemberships(supplierId)
    } catch (error) {
      helper.error(error, strings.CREATE_ERROR)
      setFormError(true)
    } finally {
      setSaving(false)
    }
  }

  const handleUpdate = async (membership: MembershipRow, field: 'role' | 'status', value: string) => {
    const supplierId = isAdmin || isAgencyOwner ? selectedAgencyId : memberships[0]?.supplier || ''
    if (!membership._id || !supplierId) {
      return
    }
    setSaving(true)
    try {
      if (field === 'role') {
        await AgencyMembershipService.update(supplierId, membership._id, { role: value as bookcarsTypes.AgencyRole })
      } else {
        await AgencyMembershipService.update(supplierId, membership._id, { status: value as bookcarsTypes.AgencyMembershipStatus })
      }
      setMemberships((rows) => rows.map((row) =>
        row._id === membership._id ? { ...row, [field]: value } : row,
      ))
    } catch (error) {
      helper.error(error, strings.UPDATE_ERROR)
    } finally {
      setSaving(false)
    }
  }

  // GA #9 - open the exceptions dialog seeded from the row; branch
  // options load lazily (owner/admin only, like the dialog itself).
  const openExceptions = async (membership: MembershipRow) => {
    setExceptionsTarget(membership)
    setGrantSet([...(membership.permissionOverrides?.grant || [])])
    setRevokeSet([...(membership.permissionOverrides?.revoke || [])])
    setScopeIds([...(membership.locationIds || [])])
    const supplierId = isAdmin || isAgencyOwner ? selectedAgencyId : memberships[0]?.supplier || ''
    if (supplierId) {
      try {
        const result = await LocationService.getLocations('', 1, 100, supplierId)
        setBranchOptions(result?.[0]?.resultData || [])
      } catch {
        setBranchOptions([])
      }
    }
  }

  const toggleIn = (list: string[], value: string) => (
    list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]
  )

  const handleSaveExceptions = async () => {
    const supplierId = isAdmin || isAgencyOwner ? selectedAgencyId : memberships[0]?.supplier || ''
    if (!exceptionsTarget?._id || !supplierId) {
      return
    }
    setSaving(true)
    try {
      await AgencyMembershipService.update(supplierId, exceptionsTarget._id, {
        permissionOverrides: { grant: grantSet, revoke: revokeSet },
        locationIds: scopeIds,
      })
      setMemberships((rows) => rows.map((row) => (
        row._id === exceptionsTarget._id
          ? { ...row, permissionOverrides: { grant: grantSet, revoke: revokeSet }, locationIds: scopeIds }
          : row
      )))
      setExceptionsTarget(null)
    } catch (error) {
      helper.error(error, strings.UPDATE_ERROR)
    } finally {
      setSaving(false)
    }
  }

  const openCreate = () => {
    setForm(emptyForm())
    setFormError(false)
    setDialogOpen(true)
  }

  // F8 / W5 T4 — remove the membership row only (the staff User stays
  // and can be re-linked). A 409 from the backend means the member
  // still has pending approval requests.
  const handleRemove = async () => {
    const supplierId = isAdmin || isAgencyOwner ? selectedAgencyId : memberships[0]?.supplier || ''
    if (!removeTarget?._id || !supplierId) {
      return
    }
    setSaving(true)
    try {
      await AgencyMembershipService.remove(supplierId, removeTarget._id)
      setMemberships((rows) => rows.filter((row) => row._id !== removeTarget._id))
      setRemoveTarget(null)
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status
      helper.error(error, status === 409 ? strings.REMOVE_BLOCKED : strings.REMOVE_ERROR)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Layout strict onLoad={setUser} style={{ direction: isRtl ? 'rtl' : 'ltr' }}>
      {user && (
        <div className="agency-team">
          <div className="agency-team__heading">
            <div>
              <Typography component="h1" className="agency-team__title">{strings.TITLE}</Typography>
              <Typography className="agency-team__subtitle">{strings.SUBTITLE}</Typography>
            </div>
            {canManage && (
              <Button
                variant="contained"
                startIcon={<AddRoundedIcon />}
                disabled={loading || !selectedAgencyId}
                onClick={openCreate}
              >
                {strings.ADD_MEMBER}
              </Button>
            )}
          </div>

          {(loadError || networkError) && (
            <Alert
              severity="error"
              action={(
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => {
                    void loadAgencies()
                    if (selectedAgencyId) {
                      void loadMemberships(selectedAgencyId)
                    }
                  }}
                >
                  {feedbackStrings.RETRY}
                </Button>
              )}
            >
              {networkError ? strings.NETWORK_ERROR : strings.LOAD_ERROR}
            </Alert>
          )}
          {unauthorized && <Alert severity="warning">{strings.UNAUTHORIZED}</Alert>}
          {isManager && !canManage && <Alert severity="info">{helpStrings.TEAM_READONLY_NOTE}</Alert>}

          {isAdmin && (
            <div className="agency-team__agency-picker">
              <TextField
                select
                fullWidth
                label={strings.SELECT_AGENCY}
                value={selectedAgencyId}
                onChange={(event) => setSelectedAgencyId(event.target.value)}
                disabled={loading}
              >
                {agencies.map((agency) => (
                  <MenuItem key={agency._id} value={agency._id}>
                    {agency.fullName}
                  </MenuItem>
                ))}
              </TextField>
            </div>
          )}

          <section className="agency-team__table" aria-label={strings.TITLE}>
            {loading ? (
              <div className="agency-team__empty"><CircularProgress size={36} /></div>
            ) : memberships.length === 0 ? (
              <div className="agency-team__empty"><Typography>{strings.EMPTY}</Typography></div>
            ) : (
              <>
              <div className="agency-team__table-head">
                <span>{strings.FULL_NAME}</span>
                <span>{strings.EMAIL}</span>
                <span>{strings.ROLE}</span>
                <span>{strings.STATUS}</span>
                <span>{strings.ACTIONS}</span>
              </div>
              {memberships.map((membership) => {
                const member = typeof membership.user === 'string' ? undefined : membership.user
                const isOwner = membership.role === bookcarsTypes.AgencyRole.Owner
                return (
                  <div className="agency-team__row" key={membership._id}>
                    <span>
                      {member?.fullName || '—'}
                      {membership.dormant && (
                        <Chip
                          size="small"
                          color="warning"
                          sx={{ ml: 1 }}
                          label={strings.DORMANT}
                          title={strings.DORMANT_HINT}
                        />
                      )}
                      {((membership.permissionOverrides?.grant?.length || 0)
                        + (membership.permissionOverrides?.revoke?.length || 0)) > 0 && (
                        <Chip size="small" sx={{ ml: 1 }} label={strings.EXCEPTIONS_BADGE} />
                      )}
                      {(membership.locationIds?.length || 0) > 0 && (
                        <Chip size="small" color="info" sx={{ ml: 1 }} label={strings.SCOPE_BADGE} />
                      )}
                    </span>
                    <span>{member?.email || '—'}</span>
                    <span>
                      {isOwner ? strings.OWNER : (
                        <Select
                          displayEmpty
                          inputProps={{ 'aria-label': strings.ROLE }}
                          value={membership.role}
                          onChange={(event) => handleUpdate(membership, 'role', event.target.value)}
                          disabled={!canManage || isOwner || saving}
                        >
                          <MenuItem value="" disabled>
                            {strings.ROLE}
                          </MenuItem>
                          {[bookcarsTypes.AgencyRole.Manager, bookcarsTypes.AgencyRole.CounterAgent,
                            bookcarsTypes.AgencyRole.Accountant, bookcarsTypes.AgencyRole.Mechanic,
                            bookcarsTypes.AgencyRole.ReadOnly].map((role) => (
                            <MenuItem key={role} value={role}>{roleLabel(role)}</MenuItem>
                          ))}
                        </Select>
                      )}
                    </span>
                    <span>
                      <Select
                        displayEmpty
                        inputProps={{ 'aria-label': strings.STATUS }}
                        value={membership.status}
                        onChange={(event) => handleUpdate(membership, 'status', event.target.value)}
                        disabled={!canManage || isOwner || saving}
                        renderValue={(value) => statusLabel(value as bookcarsTypes.AgencyMembershipStatus)}
                      >
                        <MenuItem value={bookcarsTypes.AgencyMembershipStatus.Active}>{strings.ACTIVE}</MenuItem>
                        <MenuItem value={bookcarsTypes.AgencyMembershipStatus.Suspended}>{strings.SUSPENDED}</MenuItem>
                        <MenuItem value={bookcarsTypes.AgencyMembershipStatus.Pending}>{strings.PENDING}</MenuItem>
                      </Select>
                    </span>
                    <span>
                      {!isOwner && member?._id && (canManage || isManager) && (
                        <Button
                          variant="text"
                          disabled={saving}
                          onClick={() => setSessionsTarget({ userId: member._id as string, name: member.fullName || '' })}
                        >
                          {strings.SESSIONS}
                        </Button>
                      )}
                      {!isOwner && canManage && (
                        <Button
                          variant="text"
                          disabled={saving}
                          onClick={() => void openExceptions(membership)}
                        >
                          {strings.EXCEPTIONS}
                        </Button>
                      )}
                      {!isOwner && (
                        <Button
                          variant="text"
                          color="error"
                          disabled={!canManage || saving}
                          onClick={() => setRemoveTarget(membership)}
                        >
                          {strings.REMOVE}
                        </Button>
                      )}
                    </span>
                  </div>
                )
              })}
              </>
            )}
          </section>

          <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} fullWidth maxWidth="sm">
            <DialogTitle>{strings.CREATE}</DialogTitle>
            <DialogContent className="agency-team__form">
              {formError && <Alert severity="error">{strings.FORM_ERROR}</Alert>}
              <TextField
                autoFocus
                fullWidth
                required
                label={strings.FULL_NAME}
                value={form.fullName}
                onChange={(event) => setForm({ ...form, fullName: event.target.value })}
              />
              <TextField
                fullWidth
                required
                type="email"
                label={strings.EMAIL}
                value={form.email}
                onChange={(event) => setForm({ ...form, email: event.target.value })}
              />
              <TextField
                fullWidth
                required
                type="password"
                label={strings.PASSWORD}
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
                inputProps={{ maxLength: 128 }}
              />
              <TextField
                select
                fullWidth
                required
                label={strings.ROLE}
                helperText={({
                  [bookcarsTypes.AgencyRole.Manager]: helpStrings.DASH_HELP_ROLE_MANAGER,
                  [bookcarsTypes.AgencyRole.CounterAgent]: helpStrings.DASH_HELP_ROLE_COUNTER,
                  [bookcarsTypes.AgencyRole.Accountant]: helpStrings.DASH_HELP_ROLE_ACCOUNTANT,
                  [bookcarsTypes.AgencyRole.Mechanic]: helpStrings.DASH_HELP_ROLE_MECHANIC,
                  [bookcarsTypes.AgencyRole.ReadOnly]: helpStrings.DASH_HELP_ROLE_READONLY,
                  [bookcarsTypes.AgencyRole.Owner]: helpStrings.DASH_HELP_ROLE_OWNER,
                } as Record<string, string>)[form.role]}
                value={form.role}
                onChange={(event) => setForm({ ...form, role: event.target.value as bookcarsTypes.AgencyRole })}
              >
                {[bookcarsTypes.AgencyRole.Manager, bookcarsTypes.AgencyRole.CounterAgent,
                  bookcarsTypes.AgencyRole.Accountant, bookcarsTypes.AgencyRole.Mechanic,
                  bookcarsTypes.AgencyRole.ReadOnly].map((role) => (
                  <MenuItem key={role} value={role}>{roleLabel(role)}</MenuItem>
                ))}
              </TextField>
              <Typography variant="caption" color="text.secondary">
                {helpStrings.DASH_PASSWORD_HINT}
              </Typography>
              <Typography variant="caption" color="text.secondary" display="block">
                {helpStrings.DASH_HELP_STATUS}
              </Typography>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setDialogOpen(false)} disabled={saving}>{strings.CANCEL}</Button>
              <Button variant="contained" onClick={handleCreate} disabled={saving || !selectedAgencyId}>
                {strings.SAVE}
              </Button>
            </DialogActions>
          </Dialog>

                    <Dialog open={sessionsTarget !== null} onClose={() => setSessionsTarget(null)} fullWidth maxWidth="sm">
            <DialogTitle>{sessionsTarget?.name ? `${strings.SESSIONS} - ${sessionsTarget.name}` : strings.SESSIONS}</DialogTitle>
            <DialogContent>
              {sessionsTarget && <SessionList userId={sessionsTarget.userId} />}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setSessionsTarget(null)}>{strings.CANCEL}</Button>
            </DialogActions>
          </Dialog>

          {/* D1: shell chrome (floating pills/bottom nav/header, z 1398-1400)
              sat above the MUI dialog (z 1300), covering title + save at 390.
              Raise this dialog, cap paper to the viewport, scroll content. */}
          <Dialog
            open={exceptionsTarget !== null}
            onClose={() => !saving && setExceptionsTarget(null)}
            fullWidth
            maxWidth="sm"
            sx={{ zIndex: 1403 }}
            slotProps={{ paper: { sx: { maxHeight: 'calc(100dvh - 32px)' } } }}
          >
            <DialogTitle sx={{ flexShrink: 0 }}>{strings.EXCEPTIONS}</DialogTitle>
            <DialogContent className="agency-team__form" sx={{ overflowY: 'auto', minHeight: 0 }}>
              <Typography variant="body2" color="text.secondary">{strings.EXCEPTIONS_HINT}</Typography>
              <Typography variant="subtitle2" sx={{ mt: 2 }}>{strings.GRANT}</Typography>
              {EXCEPTION_PERMISSIONS.map((permission) => (
                <FormControlLabel
                  key={`grant-${permission.value}`}
                  control={(
                    <Checkbox
                      checked={grantSet.includes(permission.value)}
                      onChange={() => setGrantSet(toggleIn(grantSet, permission.value))}
                    />
                  )}
                  label={permission.label()}
                />
              ))}
              <Typography variant="subtitle2" sx={{ mt: 2 }}>{strings.REVOKE}</Typography>
              {EXCEPTION_PERMISSIONS.map((permission) => (
                <FormControlLabel
                  key={`revoke-${permission.value}`}
                  control={(
                    <Checkbox
                      checked={revokeSet.includes(permission.value)}
                      onChange={() => setRevokeSet(toggleIn(revokeSet, permission.value))}
                    />
                  )}
                  label={permission.label()}
                />
              ))}
              <Typography variant="subtitle2" sx={{ mt: 2 }}>{strings.BRANCH_SCOPE}</Typography>
              <Typography variant="caption" color="text.secondary" display="block">{strings.ALL_BRANCHES}</Typography>
              {branchOptions.map((branch) => (
                <FormControlLabel
                  key={branch._id}
                  control={(
                    <Checkbox
                      checked={scopeIds.includes(branch._id)}
                      onChange={() => setScopeIds(toggleIn(scopeIds, branch._id))}
                    />
                  )}
                  label={branch.name || branch.values?.[0]?.value || branch._id}
                />
              ))}
            </DialogContent>
            <DialogActions sx={{ flexShrink: 0 }}>
              <Button onClick={() => setExceptionsTarget(null)} disabled={saving}>{strings.CANCEL}</Button>
              <Button variant="contained" onClick={handleSaveExceptions} disabled={saving}>
                {strings.SAVE}
              </Button>
            </DialogActions>
          </Dialog>

          <Dialog open={removeTarget !== null} onClose={() => !saving && setRemoveTarget(null)} fullWidth maxWidth="sm">
            <DialogTitle>{strings.REMOVE}</DialogTitle>
            <DialogContent>
              <Typography>{strings.REMOVE_CONFIRM}</Typography>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setRemoveTarget(null)} disabled={saving}>{strings.CANCEL}</Button>
              <Button variant="contained" color="error" onClick={handleRemove} disabled={saving}>
                {strings.REMOVE}
              </Button>
            </DialogActions>
          </Dialog>
        </div>
      )}
    </Layout>
  )
}

export default Team
