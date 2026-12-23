import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material'
import {
  DataGrid,
  GridColDef,
  GridPaginationModel,
  GridRenderCellParams,
} from '@mui/x-data-grid'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import AccessDenied from '@/components/AccessDenied'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import env from '@/config/env.config'
import { strings } from '@/lang/amend-requests'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as commonStrings } from '@/lang/common'
import * as helper from '@/utils/helper'
import * as langHelper from '@/utils/langHelper'
import * as BookingService from '@/services/BookingService'
import * as SupplierService from '@/services/SupplierService'

/**
 * R10-C16 — amend-request queue (admin surface), mirroring the
 * cancel-request queue.
 *
 * Lists pending customer amend requests (requested dates / locations /
 * reason, resolved in the queue language) so staff can decide each one
 * with the change in view. Approve executes the stored request through
 * the existing amend handler (re-price, availability, history); deny
 * clears the flag and leaves the booking untouched.
 */
const AmendRequests = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [suppliers, setSuppliers] = useState<string[]>()
  const [rows, setRows] = useState<bookcarsTypes.AmendRequestRow[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [paginationModel, setPaginationModel] = useState<GridPaginationModel>({ page: 0, pageSize: env.PAGE_SIZE })
  const [loading, setLoading] = useState(true)

  const [openDialog, setOpenDialog] = useState(false)
  const [pendingRow, setPendingRow] = useState<bookcarsTypes.AmendRequestRow | null>(null)
  const [decision, setDecision] = useState<'approve' | 'deny'>('approve')
  const [reason, setReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [busy, setBusy] = useState(false)

  const language = langHelper.getLanguage() || env.DEFAULT_LANGUAGE
  const reasonValid = reason.trim().length >= 3 && reason.trim().length <= 1000
  const canConfirm = reasonValid

  const onLoad = async (_user?: bookcarsTypes.User) => {
    if (_user) {
      const _admin = helper.admin(_user)
      setUser(_user)
      try {
        const _allSuppliers = await SupplierService.getAllSuppliers()
        setSuppliers(_admin ? bookcarsHelper.flattenSuppliers(_allSuppliers) : [_user._id ?? ''])
      } catch (err) {
        helper.error(err)
        setSuppliers(_admin ? [] : [_user._id ?? ''])
      }
    }
  }

  const fetchData = async () => {
    // Empty supplier scope = the supplier fetch already failed (its
    // toast showed) or there is no agency: fetching with [] only adds
    // a second 400 toast. Show the empty list instead.
    if (suppliers !== undefined && suppliers.length === 0) {
      setRows([])
      setRowCount(0)
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      const data = await BookingService.getAmendRequests(suppliers || [], paginationModel.page + 1, paginationModel.pageSize)
      const _data = data?.[0] ?? { pageInfo: { totalRecord: 0 }, resultData: [] }
      setRows(_data.resultData || [])
      setRowCount(Array.isArray(_data.pageInfo) && _data.pageInfo.length > 0 ? _data.pageInfo[0].totalRecords : 0)
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (user && suppliers) {
      fetchData()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, suppliers, paginationModel])

  const openDecide = (row: bookcarsTypes.AmendRequestRow, _decision: 'approve' | 'deny') => {
    setPendingRow(row)
    setDecision(_decision)
    setReason('')
    setReasonTouched(false)
    setOpenDialog(true)
  }

  const handleConfirm = async () => {
    if (!pendingRow?.booking._id || !canConfirm) {
      setReasonTouched(true)
      return
    }
    setBusy(true)
    try {
      await BookingService.decideAmendRequest(pendingRow.booking._id, {
        decision,
        reason: reason.trim(),
      })
      setRows(rows.filter((row) => row.booking._id !== pendingRow.booking._id))
      setRowCount(Math.max(0, rowCount - 1))
      setOpenDialog(false)
      helper.info(decision === 'approve' ? strings.APPROVED : strings.DENIED)
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const driverName = (row: bookcarsTypes.AmendRequestRow) => {
    const driver = row.booking.driver
    return typeof driver === 'string' ? driver : driver?.fullName || ''
  }

  const carName = (row: bookcarsTypes.AmendRequestRow) => {
    const car = row.booking.car
    return typeof car === 'string' ? car : car?.name || ''
  }

  const columns: GridColDef<bookcarsTypes.AmendRequestRow>[] = [
    {
      field: 'reference',
      headerName: strings.REFERENCE,
      flex: 1,
      valueGetter: (_value, row) => row.booking.reference || row.booking._id || '',
    },
    {
      field: 'driver',
      headerName: strings.DRIVER,
      flex: 1,
      valueGetter: (_value, row) => driverName(row),
    },
    {
      field: 'car',
      headerName: strings.CAR,
      flex: 1,
      valueGetter: (_value, row) => carName(row),
    },
    {
      field: 'dates',
      headerName: strings.DATES,
      flex: 1.2,
      valueGetter: (_value, row) => `${new Date(row.booking.from).toLocaleDateString(language)} → ${new Date(row.booking.to).toLocaleDateString(language)}`,
    },
    {
      field: 'requestedDates',
      headerName: strings.REQUESTED_DATES,
      flex: 1.2,
      valueGetter: (_value, row) => (row.requestedFrom && row.requestedTo ? `${new Date(row.requestedFrom).toLocaleDateString(language)} → ${new Date(row.requestedTo).toLocaleDateString(language)}` : ''),
    },
    {
      field: 'requestedPickup',
      headerName: strings.REQUESTED_PICKUP,
      flex: 1,
      valueGetter: (_value, row) => row.requestedPickupLocation || '',
    },
    {
      field: 'requestedDropOff',
      headerName: strings.REQUESTED_DROPOFF,
      flex: 1,
      valueGetter: (_value, row) => row.requestedDropOffLocation || '',
    },
    {
      field: 'requestedReason',
      headerName: strings.REQUESTED_REASON,
      flex: 1.2,
      valueGetter: (_value, row) => row.requestedReason || '',
    },
    {
      field: 'requestedAt',
      headerName: strings.REQUESTED,
      flex: 1,
      valueGetter: (_value, row) => (row.requestedAt ? new Date(row.requestedAt).toLocaleString(language) : ''),
    },
    {
      field: 'actions',
      headerName: '',
      flex: 1.4,
      sortable: false,
      renderCell: (params: GridRenderCellParams<bookcarsTypes.AmendRequestRow>) => (
        <>
          <Button size="small" variant="contained" className="btn-primary" onClick={() => openDecide(params.row, 'approve')}>
            {strings.APPROVE}
          </Button>
          <Button size="small" variant="contained" className="btn-secondary" onClick={() => openDecide(params.row, 'deny')} style={{ marginLeft: 8 }}>
            {strings.DENY}
          </Button>
          <Button size="small" variant="text" onClick={() => navigate(`/update-booking?b=${params.row.booking._id}`)}>
            {strings.VIEW_BOOKING}
          </Button>
        </>
      ),
    },
  ]

  return (
    <Layout onLoad={onLoad} strict>
      {user && (
        <div className="amend-requests">
          <h2>{strings.TITLE}<HelpIcon text={helpStrings.BK_H31} /></h2>
          {!canManageBookings ? (
            <AccessDenied />
          ) : (
            <>
              {rows.length === 0 && !loading ? (
                <Typography>{strings.EMPTY}</Typography>
              ) : (
                <DataGrid
                  getRowId={(row: bookcarsTypes.AmendRequestRow): string => row.booking._id as string}
                  columns={columns}
                  rows={rows}
                  rowCount={rowCount}
                  loading={loading}
                  initialState={{ pagination: { paginationModel: { pageSize: env.PAGE_SIZE } } }}
                  pageSizeOptions={[env.PAGE_SIZE, 50, 100]}
                  pagination
                  paginationMode="server"
                  paginationModel={paginationModel}
                  onPaginationModelChange={setPaginationModel}
                  disableRowSelectionOnClick
                />
              )}
              <Dialog maxWidth="sm" fullWidth open={openDialog} onClose={() => setOpenDialog(false)}>
                <DialogTitle className="dialog-header">
                  {decision === 'approve' ? strings.DECISION_TITLE_APPROVE : strings.DECISION_TITLE_DENY}
                </DialogTitle>
                <DialogContent>
                  <TextField
                    label={strings.DECISION_REASON}
                    fullWidth
                    multiline
                    rows={2}
                    value={reason}
                    onChange={(e) => { setReason(e.target.value); setReasonTouched(true) }}
                    error={reasonTouched && !reasonValid}
                    helperText={reasonTouched && !reasonValid ? strings.DECISION_REASON : ''}
                    margin="normal"
                  />
                </DialogContent>
                <DialogActions className="dialog-actions">
                  <Button onClick={() => setOpenDialog(false)} variant="contained" className="btn-secondary">
                    {commonStrings.CANCEL}
                  </Button>
                  <Button onClick={handleConfirm} variant="contained" color="primary" disabled={busy || !canConfirm}>
                    {decision === 'approve' ? strings.CONFIRM_APPROVE : strings.CONFIRM_DENY}
                  </Button>
                </DialogActions>
              </Dialog>
            </>
          )}
        </div>
      )}
    </Layout>
  )
}

export default AmendRequests
