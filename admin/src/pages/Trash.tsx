import React, { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  useMediaQuery,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { Restore as RestoreIcon, DeleteForever as PurgeIcon } from '@mui/icons-material'
import { useTheme } from '@mui/material/styles'
import {
  DataGrid,
  GridColDef,
  GridColumnVisibilityModel,
  GridPaginationModel,
  GridRenderCellParams,
} from '@mui/x-data-grid'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import AccessDenied from '@/components/AccessDenied'
import Search from '@/components/Search'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import env from '@/config/env.config'
import { strings } from '@/lang/trash'
import { strings as commonStrings } from '@/lang/common'
import { strings as csStrings } from '@/lang/cars'
import * as helper from '@/utils/helper'
import * as langHelper from '@/utils/langHelper'
import * as BookingService from '@/services/BookingService'
import * as UserService from '@/services/UserService'
import * as CarService from '@/services/CarService'
import * as SupplierService from '@/services/SupplierService'

type TrashTab = 'bookings' | 'clients' | 'cars'

const formatTrashedAt = (value: Date | string | null | undefined, language: string) => {
  if (!value) {
    return ''
  }
  // §5.3: trashed-at renders in Africa/Casablanca.
  return new Intl.DateTimeFormat(language, {
    timeZone: 'Africa/Casablanca',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

const Trash = () => {
  const agencyPermissions = useAgencyPermissions()
  // Staff-situations audit 18 Dec: booking trash/restore/purge is
  // Owner/Manager (DeleteBookings), matching the backend gate.
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.DeleteBookings)
  const canManageClients = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageClients)
  const canManageFleet = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageFleet)
  const trashDenied = !!agencyPermissions?.loaded && !canManageBookings && !canManageClients && !canManageFleet

  const [user, setUser] = useState<bookcarsTypes.User>()
  const theme = useTheme()
  // B-A-17: phones keep only the identifying columns + trashed-at + actions;
  // the audit trail (who / why) stays one tap away in the column menu.
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('sm'))
  const [columnVisibilityModel, setColumnVisibilityModel] = useState<GridColumnVisibilityModel>({})

  const [suppliers, setSuppliers] = useState<string[]>()
  const [tab, setTab] = useState<TrashTab>('bookings')

  useEffect(() => {
    if (!isSmallScreen) {
      setColumnVisibilityModel({})
    } else if (tab === 'bookings') {
      setColumnVisibilityModel({ driver: false, moneyFlags: false, deletedByName: false, deleteReason: false })
    } else if (tab === 'clients') {
      setColumnVisibilityModel({ email: false, phone: false, deletedByName: false, deleteReason: false })
    } else {
      setColumnVisibilityModel({ deletedByName: false, deleteReason: false })
    }
  }, [isSmallScreen, tab])
  const [keyword, setKeyword] = useState('')
  const [rows, setRows] = useState<(bookcarsTypes.Booking | bookcarsTypes.User | bookcarsTypes.Car)[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [paginationModel, setPaginationModel] = useState<GridPaginationModel>({ page: 0, pageSize: env.PAGE_SIZE })
  const [loading, setLoading] = useState(true)
  const [fetch, setFetch] = useState(false)

  const [openRestoreDialog, setOpenRestoreDialog] = useState(false)
  const [openPurgeDialog, setOpenPurgeDialog] = useState(false)
  const [pendingIds, setPendingIds] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [warning, setWarning] = useState<bookcarsTypes.TrashWarning | null>(null)
  const [warningUnavailable, setWarningUnavailable] = useState(false)
  // Trash 409 fix (24 Dec 2026): refusal shown inline in the dialog
  // (localized, plain), never only a toast + console AxiosError.
  const [dialogError, setDialogError] = useState('')
  // Final-verify 23 Dec: synchronous restore/purge lock (double tap
  // fired the purge twice; the dialog only closes on success).
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)

  const language = langHelper.getLanguage() || env.DEFAULT_LANGUAGE
  const visibleTabs: TrashTab[] = [
    ...(canManageBookings ? ['bookings' as TrashTab] : []),
    ...(canManageClients ? ['clients' as TrashTab] : []),
    ...(canManageFleet ? ['cars' as TrashTab] : []),
  ]
  const reasonValid = reason.trim().length >= 3 && reason.trim().length <= 1000
  // Exact purge blockers from the warning endpoint (same guards as
  // the purge routes). Non-empty = confirm would 409, so disable it.
  const purgeBlocked = pendingIds.length === 1 && !!warning?.purgeBlockers?.length
  // Restore of a past-pickup booking always 409s
  // (RESTORE_PAST_PICKUP) - knowable from the row, disable upfront.
  const restorePastPickup = tab === 'bookings' && rows.some((row) => {
    if (!pendingIds.includes(row._id as string)) return false
    const booking = row as bookcarsTypes.Booking
    if (!booking.from) return false
    // Mirror backend: cancelled/completed restores as exact
    // reversal; every other past-pickup restore 409s (R6-20,
    // Casablanca day boundary).
    if (booking.status === bookcarsTypes.BookingStatus.Cancelled
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
      // Legacy in-progress rows restore as exact reversal too.
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.Active
      || booking.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview) return false
    const day = (value: Date | string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date(value))
    return day(booking.from) < day(new Date())
  })

  const trashErrorMessage = (err: unknown): string => {
    const code = helper.getErrorCode(err)
    if (code === 'NOT_TRASHED' || code === 'TRASHED') return strings.ERR_NOT_TRASHED
    if (code.endsWith('_NOT_FOUND')) return strings.ERR_NOT_FOUND
    if (code === 'SEED_PROTECTED') return strings.ERR_SEED_PROTECTED
    if (code.startsWith('PURGE_BLOCKED')) {
      return tab === 'clients' ? strings.ERR_PURGE_BLOCKED_CLIENT : tab === 'cars' ? strings.ERR_PURGE_BLOCKED_CAR : strings.ERR_PURGE_BLOCKED_BOOKING
    }
    const byCode: Record<string, string> = {
      RESTORE_PAST_PICKUP: strings.ERR_RESTORE_PAST_PICKUP,
      CAR_TRASHED: strings.ERR_CAR_TRASHED,
      CLIENT_TRASHED: strings.ERR_CLIENT_TRASHED,
      CLIENT_BLOCKED: strings.ERR_CLIENT_BLOCKED,
      CAR_NOT_BOOKABLE: strings.ERR_CAR_NOT_BOOKABLE,
      EXPIRED_DOCUMENT_BLOCKS_RESTORE: strings.ERR_EXPIRED_DOCUMENT,
      OVERLAP: strings.ERR_OVERLAP,
      OVERDUE_MAINTENANCE: strings.ERR_OVERDUE_MAINTENANCE,
      RESTORE_EMAIL_CONFLICT: strings.ERR_RESTORE_EMAIL_CONFLICT,
      PLATE_IN_USE: strings.ERR_PLATE_IN_USE,
      LOCATION_MISSING: strings.ERR_LOCATION_MISSING,
      SUPPLIER_MISSING: strings.ERR_SUPPLIER_MISSING,
    }
    if (byCode[code]) return byCode[code]
    return helper.getErrorMessage(err, strings.ERR_GENERIC)
  }

  const handleDialogError = (err: unknown) => {
    const code = helper.getErrorCode(err)
    setDialogError(trashErrorMessage(err))
    // Stale row: refresh behind the open dialog so it disappears.
    if (code === 'NOT_TRASHED' || code.endsWith('_NOT_FOUND')) reload()
  }

  useEffect(() => {
    // Keep the active tab on a visible one once permissions resolve.
    if (agencyPermissions?.loaded && !visibleTabs.includes(tab)) {
      setTab(visibleTabs[0] || 'bookings')
    }
  }, [agencyPermissions?.loaded]) // eslint-disable-line react-hooks/exhaustive-deps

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
    if (suppliers !== undefined && suppliers.length === 0 && tab !== 'clients') {
      setRows([])
      setRowCount(0)
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      const page = paginationModel.page + 1
      const size = paginationModel.pageSize
      let data: bookcarsTypes.Result<bookcarsTypes.Booking | bookcarsTypes.User | bookcarsTypes.Car> | undefined
      if (tab === 'bookings') {
        data = await BookingService.getTrashedBookings(suppliers || [], keyword, page, size)
      } else if (tab === 'clients') {
        data = await UserService.getTrashedUsers(keyword, page, size)
      } else {
        data = await CarService.getTrashedCars(suppliers || [], keyword, page, size)
      }
      const _data = data?.[0] ?? { pageInfo: { totalRecord: 0 }, resultData: [] }
      setRows((_data.resultData || []) as (bookcarsTypes.Booking | bookcarsTypes.User | bookcarsTypes.Car)[])
      setRowCount(Array.isArray(_data.pageInfo) && _data.pageInfo.length > 0 ? _data.pageInfo[0].totalRecords : 0)
      setSelectedIds([])
    } catch (err) {
      helper.error(err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (user && suppliers) {
      fetchData()
    }
  }, [user, suppliers, tab, keyword, paginationModel, fetch]) // eslint-disable-line react-hooks/exhaustive-deps

  const reload = () => {
    setFetch((prev) => !prev)
  }

  const openRestore = (ids: string[]) => {
    setPendingIds(ids)
    setReason('')
    setReasonTouched(false)
    setWarning(null)
    setWarningUnavailable(false)
    setDialogError('')
    setOpenRestoreDialog(true)
  }

  const openPurge = async (ids: string[]) => {
    setPendingIds(ids)
    setReason('')
    setReasonTouched(false)
    setWarning(null)
    setWarningUnavailable(false)
    setDialogError('')
    setOpenPurgeDialog(true)
    // Single-row purge shows the live §5.7 figures behind the warning.
    if (ids.length === 1) {
      try {
        if (tab === 'bookings') {
          setWarning(await BookingService.getBookingTrashWarning(ids[0]))
        } else if (tab === 'clients') {
          setWarning(await UserService.getUserTrashWarning(ids[0]))
        } else {
          setWarning(await CarService.getCarTrashWarning(ids[0]))
        }
      } catch {
        setWarningUnavailable(true)
      }
    }
  }

  const handleConfirmRestore = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      let status = 0
      if (tab === 'bookings') {
        status = await BookingService.restoreBookings(pendingIds, reason.trim() || undefined)
      } else if (tab === 'clients') {
        status = await UserService.restoreUsers(pendingIds, reason.trim() || undefined)
      } else {
        // Cars restore one at a time (single-id route).
        status = await CarService.restoreCar(pendingIds[0], reason.trim() || undefined)
      }
      if (status === 200) {
        setOpenRestoreDialog(false)
        reload()
      } else {
        setDialogError(strings.ERR_GENERIC)
      }
    } catch (err) {
      handleDialogError(err)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const handleConfirmPurge = async () => {
    if (busyRef.current) return
    if (!reasonValid) {
      setReasonTouched(true)
      return
    }
    busyRef.current = true
    setBusy(true)
    try {
      let status = 0
      if (tab === 'bookings') {
        status = await BookingService.deleteBookings(pendingIds, reason.trim())
      } else if (tab === 'clients') {
        status = await UserService.purgeUsers(pendingIds, reason.trim())
      } else {
        status = await CarService.deleteCar(pendingIds[0], reason.trim())
      }
      if (status === 200) {
        setOpenPurgeDialog(false)
        reload()
      } else {
        setDialogError(strings.ERR_GENERIC)
      }
    } catch (err) {
      handleDialogError(err)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const confirmText = (verb: 'restore' | 'purge') => {
    const single = pendingIds.length === 1
    if (tab === 'bookings') {
      return verb === 'restore' ? (single ? strings.RESTORE_BOOKING : strings.RESTORE_BOOKINGS) : (single ? strings.PURGE_BOOKING : strings.PURGE_BOOKINGS)
    }
    if (tab === 'clients') {
      return verb === 'restore' ? (single ? strings.RESTORE_CLIENT : strings.RESTORE_CLIENTS) : (single ? strings.PURGE_CLIENT : strings.PURGE_CLIENTS)
    }
    return verb === 'restore' ? strings.RESTORE_CAR : strings.PURGE_CAR
  }

  const warningLines = () => {
    if (!warning) {
      return null
    }
    const lines: string[] = []
    if (tab === 'bookings') {
      if ((warning.paymentsCount || 0) > 0) {
        lines.push(`${strings.WARNING_PAYMENTS}: ${warning.paymentsCount} — ${warning.paymentsCollected} MAD. ${strings.MONEY_NOTE}`)
      }
      if ((warning.invoicesCount || 0) > 0) {
        lines.push(`${strings.WARNING_INVOICES}: ${warning.invoicesCount} (${warning.invoicesIssuedCount} ${strings.WARNING_ISSUED})`)
      }
      if ((warning.pendingChargesCount || 0) > 0) {
        lines.push(`${strings.WARNING_CHARGES}: ${warning.pendingChargesCount}`)
      }
    } else if (tab === 'clients') {
      if ((warning.bookingsCount || 0) > 0) {
        lines.push(`${strings.WARNING_BOOKINGS}: ${warning.bookingsCount}`)
      }
      if ((warning.paymentsCount || 0) > 0) {
        lines.push(`${strings.WARNING_PAYMENTS}: ${warning.paymentsCount} — ${warning.paymentsCollected} MAD`)
      }
    } else if ((warning.bookingsCount || 0) > 0) {
      lines.push(`${strings.WARNING_BOOKINGS}: ${warning.liveBookingsCount} ${strings.WARNING_LIVE}, ${warning.trashedBookingsCount} ${strings.WARNING_TRASHED}`)
    }
    return lines.length > 0 ? lines : null
  }

  const actionsColumn: GridColDef = {
    field: 'actions',
    headerName: '',
    width: 110,
    sortable: false,
    renderCell: (params: GridRenderCellParams) => (
      <>
        <Tooltip title={strings.RESTORE}>
          <IconButton
            onClick={() => openRestore([params.row._id as string])}
          >
            <RestoreIcon />
          </IconButton>
        </Tooltip>
        <Tooltip title={strings.PURGE}>
          <IconButton
            onClick={() => openPurge([params.row._id as string])}
          >
            <PurgeIcon />
          </IconButton>
        </Tooltip>
      </>
    ),
  }

  const trashedColumns: GridColDef[] = [
    { field: 'deletedAt', headerName: strings.TRASHED_AT, width: 190, valueFormatter: (value: Date | string) => formatTrashedAt(value, language) },
    { field: 'deletedByName', headerName: strings.TRASHED_BY, width: 150 },
    { field: 'deleteReason', headerName: strings.REASON, width: 260, flex: 1 },
  ]

  const columns: GridColDef[] = tab === 'bookings'
    ? [
      { field: 'reference', headerName: 'Ref', width: 130 },
      { field: 'car', headerName: 'Car', width: 160, valueGetter: (_value: unknown, row: bookcarsTypes.Booking) => (row.car as bookcarsTypes.Car)?.name || '' },
      { field: 'driver', headerName: 'Driver', width: 160, valueGetter: (_value: unknown, row: bookcarsTypes.Booking) => (row.driver as bookcarsTypes.User)?.fullName || '' },
      {
        field: 'moneyFlags',
        headerName: '',
        width: 150,
        sortable: false,
        valueGetter: (_value: unknown, row: bookcarsTypes.Booking) => [
          ...(row.hadPayments ? [strings.MONEY_FLAGS_PAYMENTS] : []),
          ...(row.hadInvoices ? [strings.MONEY_FLAGS_INVOICES] : []),
        ].join(' · '),
      },
      ...trashedColumns,
      actionsColumn,
    ]
    : tab === 'clients'
      ? [
        { field: 'fullName', headerName: 'Name', width: 200 },
        { field: 'email', headerName: 'Email', width: 240 },
        { field: 'phone', headerName: 'Phone', width: 150 },
        ...trashedColumns,
        actionsColumn,
      ]
      : [
        {
          field: 'name',
          headerName: 'Name',
          width: 320,
          // Opfix27 integrate: a trashed orphan car is labelled,
          // never a blank/dead-agency row; nameless reads as such.
          valueGetter: (_value: unknown, row: bookcarsTypes.Car) => [
            row.name?.trim() ? row.name : csStrings.UNNAMED_CAR,
            ...(row.supplierMissing ? [csStrings.SUPPLIER_MISSING] : []),
          ].join(' - '),
        },
        { field: 'licensePlate', headerName: 'Plate', width: 140 },
        ...trashedColumns,
        actionsColumn,
      ]

  return (
    <Layout strict onLoad={onLoad}>
      {user && trashDenied && <AccessDenied />}
      {user && !trashDenied && (
        <div className="trash">
          <Typography component="h1">{strings.TITLE}</Typography>
          <Tabs value={tab} onChange={(_e, value: TrashTab) => { setTab(value); setPaginationModel({ page: 0, pageSize: env.PAGE_SIZE }) }}>
            {canManageBookings && <Tab value="bookings" label={strings.TAB_BOOKINGS} />}
            {canManageClients && <Tab value="clients" label={strings.TAB_CLIENTS} />}
            {canManageFleet && <Tab value="cars" label={strings.TAB_CARS} />}
          </Tabs>
          <div>
            <Search onSubmit={setKeyword} />
            {tab !== 'cars' && selectedIds.length > 0 && (
              <div>
                <Button variant="contained" className="btn-primary" onClick={() => openRestore(selectedIds)}>
                  {strings.RESTORE}
                </Button>
                <Button variant="contained" color="error" onClick={() => openPurge(selectedIds)}>
                  {strings.PURGE}
                </Button>
              </div>
            )}
          </div>
          <DataGrid
            checkboxSelection={tab !== 'cars'}
            getRowId={(row) => row._id as string}
            columns={columns}
            rows={rows}
            rowCount={rowCount}
            loading={loading}
            initialState={{
              pagination: { paginationModel: { pageSize: env.PAGE_SIZE } },
            }}
            pageSizeOptions={[env.PAGE_SIZE, 50, 100]}
            pagination
            paginationMode="server"
            paginationModel={paginationModel}
            onPaginationModelChange={setPaginationModel}
            onRowSelectionModelChange={(_selectedIds) => {
              setSelectedIds(Array.from(_selectedIds.ids).map((id) => id.toString()))
            }}
            localeText={{ noRowsLabel: strings.EMPTY_LIST }}
            disableRowSelectionOnClick
            columnVisibilityModel={columnVisibilityModel}
            onColumnVisibilityModelChange={setColumnVisibilityModel}
          />
        </div>
      )}

      <Dialog disableEscapeKeyDown maxWidth="xs" open={openRestoreDialog}>
        <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
        <DialogContent className="dialog-content">
          {confirmText('restore')}
          {restorePastPickup && <Alert severity="warning">{strings.ERR_RESTORE_PAST_PICKUP}</Alert>}
          {dialogError && <Alert severity="error">{dialogError}</Alert>}
          <TextField
            label={strings.REASON}
            fullWidth
            multiline
            rows={2}
            value={reason}
            onChange={(e) => { setReason(e.target.value); setDialogError('') }}
            margin="normal"
            inputProps={{ maxLength: 1000 }}
          />
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={() => setOpenRestoreDialog(false)} variant="contained" className="btn-secondary" disabled={busy}>
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={handleConfirmRestore} variant="contained" className="btn-primary" disabled={busy || restorePastPickup}>
            {strings.RESTORE}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog disableEscapeKeyDown maxWidth="xs" open={openPurgeDialog}>
        <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
        <DialogContent className="dialog-content">
          {confirmText('purge')}
          {warningLines()?.map((line) => (
            <Typography key={line}>{line}</Typography>
          ))}
          {purgeBlocked && <Alert severity="warning">{strings.PURGE_BLOCKED_NOTE}</Alert>}
          {warningUnavailable && <Alert severity="warning">{strings.WARNING_UNAVAILABLE}</Alert>}
          {dialogError && <Alert severity="error">{dialogError}</Alert>}
          {!purgeBlocked && <Typography>{strings.PURGE_WARNING}</Typography>}
          <TextField
            label={strings.REASON_LABEL}
            fullWidth
            multiline
            rows={2}
            value={reason}
            onChange={(e) => { setReason(e.target.value); setReasonTouched(true); setDialogError('') }}
            error={reasonTouched && !reasonValid}
            helperText={reasonTouched && !reasonValid ? strings.REASON_REQUIRED : ''}
            margin="normal"
          />
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={() => setOpenPurgeDialog(false)} variant="contained" className="btn-secondary" disabled={busy}>
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={handleConfirmPurge} variant="contained" color="error" disabled={busy || !reasonValid || purgeBlocked}>
            {strings.PURGE}
          </Button>
        </DialogActions>
      </Dialog>
    </Layout>
  )
}

export default Trash
