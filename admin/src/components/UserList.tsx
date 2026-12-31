import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import {
  DataGrid,
  GridColDef,
  GridColumnVisibilityModel,
  GridRenderCellParams,
  GridRowId,
  GridLocaleText,
} from '@mui/x-data-grid'
import {
  Tooltip,
  IconButton,
  Link,
  useMediaQuery,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Avatar,
  Badge,
  Box,
  TextField,
  Typography
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import {
  Edit as EditIcon,
  Delete as DeleteIcon,
  AccountCircle, Check as VerifiedIcon, WarningAmber as WarningIcon
} from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { formatAmount } from '@/utils/format'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/user-list'
import { strings as trashStrings } from '@/lang/trash'
import * as helper from '@/utils/helper'
import { avatarImageUrls } from '@/utils/publicImage'
import * as UserService from '@/services/UserService'
import { clientStatusLabel, clientTypeLabel } from '@/components/ClientDocuments'
import { isPlausiblePhone } from '@/utils/clientWarnings'

import '@/assets/css/user-list.css'

interface UserListProps {
  types?: bookcarsTypes.UserType[]
  keyword?: string
  user?: bookcarsTypes.User
  hideDesktopColumns?: boolean
  checkboxSelection?: boolean
  // GA-PAR-04: client-mode columns (balance due, status chip, client type,
  // documents count). Default OFF so the staff list (pages/Users.tsx)
  // keeps byte-identical behaviour.
  clientMode?: boolean
  // F5b (W2-04): client-list filters (Clients page toolbar), sent as
  // GetUsersBody.filters.
  filters?: bookcarsTypes.ClientListFilters
  onLoad?: bookcarsTypes.DataEvent<bookcarsTypes.User>
}

const UserList = ({
  types: userListTypes,
  keyword: userListKeyword,
  user: userListUser,
  hideDesktopColumns,
  checkboxSelection,
  clientMode,
  filters: userListFilters,
  onLoad
}: UserListProps) => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageClients = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageClients)
  const theme = useTheme()
  // B-A-17: live breakpoint model — same columns hideDesktopColumns drops
  // at load time, so resizing a desktop load down to phone width behaves
  // the same. Exact-copy lane B: the balance stays visible in client
  // mode (it is the card's big number); documents/type still fold away.
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('sm'))
  const [columnVisibilityModel, setColumnVisibilityModel] = useState<GridColumnVisibilityModel>({})

  useEffect(() => {
    setColumnVisibilityModel(isSmallScreen ? {
      email: false, phone: false, type: false, ...(clientMode ? {} : { balanceDue: false }), clientDocuments: false, clientType: false,
    } : {})
  }, [isSmallScreen, clientMode])
  // MUI X takes a localeText prop as a wholesale replacement of the theme's
  // MuiDataGrid localeText (the per-language locale wired in main.tsx), so the
  // theme locale is merged back in here and only the empty-list label is
  // overridden with the app's own string. (GA queue #17)
  const gridLocaleText: Partial<GridLocaleText> = {
    ...((theme.components as any)?.MuiDataGrid?.defaultProps?.localeText as Partial<GridLocaleText> | undefined),
    noRowsLabel: strings.EMPTY_LIST,
  }

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(env.PAGE_SIZE)
  const [columns, setColumns] = useState<GridColDef<bookcarsTypes.User>[]>([])
  const [rows, setRows] = useState<bookcarsTypes.User[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [openDeleteDialog, setOpenDeleteDialog] = useState(false)
  // GA-PAR-22: for clients (type=User) the delete dialog is now a trash
  // dialog (reason required, money-warning figures for a single client).
  // Staff/Supplier rows keep today's hard-delete dialog unchanged.
  const [trashReason, setTrashReason] = useState('')
  const [trashReasonTouched, setTrashReasonTouched] = useState(false)
  const [trashWarning, setTrashWarning] = useState<bookcarsTypes.TrashWarning | null>(null)
  const [deleteTargetsClients, setDeleteTargetsClients] = useState(false)
  const [deleteClientIds, setDeleteClientIds] = useState<string[]>([])
  const [deleteStaffIds, setDeleteStaffIds] = useState<string[]>([])
  const trashReasonValid = trashReason.trim().length >= 3 && trashReason.trim().length <= 1000
  const [types, setTypes] = useState<bookcarsTypes.UserType[]>()
  const [keyword, setKeyword] = useState(userListKeyword)
  const [reloadColumns, setReloadColumns] = useState(false)
  const [paginationModel, setPaginationModel] = useState({
    pageSize: env.PAGE_SIZE,
    page: 0,
  })

  useEffect(() => {
    setPage(paginationModel.page)
    setPageSize(paginationModel.pageSize)
  }, [paginationModel])

  const fetchData = async (_page: number, _user?: bookcarsTypes.User) => {
    try {
      if (_user && types) {
        setLoading(true)

        const payload: bookcarsTypes.GetUsersBody = {
          user: (_user && _user._id) || '',
          types,
          filters: userListFilters
        }

        const data = await UserService.getUsers(payload, keyword || '', _page + 1, pageSize)
        const _data = data && data.length > 0 ? data[0] : { pageInfo: { totalRecord: 0 }, resultData: [] }
        if (!_data) {
          helper.error()
          return
        }
        const totalRecords = Array.isArray(_data.pageInfo) && _data.pageInfo.length > 0 ? _data.pageInfo[0].totalRecords : 0
        const _rows = _data.resultData

        setRows(_rows)
        setRowCount(totalRecords)

        if (onLoad) {
          onLoad({ rows: _data.resultData, rowCount: totalRecords })
        }
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setTypes(userListTypes)
  }, [userListTypes])

  useEffect(() => {
    setKeyword(userListKeyword || '')
  }, [userListKeyword])

  useEffect(() => {
    if (types) {
      fetchData(page, user)
    }
  }, [page]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (types) {
      if (page === 0) {
        fetchData(0, user)
      } else {
        const _paginationModel = bookcarsHelper.clone(paginationModel)
        _paginationModel.page = 0
        setPaginationModel(_paginationModel)
      }
    }
  }, [pageSize]) // eslint-disable-line react-hooks/exhaustive-deps

  const getColumns = (_user: bookcarsTypes.User): GridColDef<bookcarsTypes.User>[] => {
    const _columns: GridColDef<bookcarsTypes.User>[] = [
      {
        field: 'fullName',
        headerName: commonStrings.USER,
        flex: 1,
        minWidth: 150,
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.User, string>) => {
          const __user = row
          let userAvatar

          if (__user.avatar) {
            if (__user.type === bookcarsTypes.RecordType.Supplier) {
              // R34 (gap-hunt #1): bounded WebP derivative; the original is private.
              userAvatar = <img src={avatarImageUrls(env.CDN_USERS, row.avatar)?.src} srcSet={avatarImageUrls(env.CDN_USERS, row.avatar)?.srcSet} sizes="60px" alt="" />
            } else {
              const userAvatarUrls = avatarImageUrls(env.CDN_USERS, __user.avatar)
              const userAvatarUrl = userAvatarUrls?.src || ''

              const avatar = <Avatar src={userAvatarUrl} slotProps={{ img: { srcSet: userAvatarUrls?.srcSet, sizes: '32px' } }} alt="" className="avatar-small" />
              if (__user.verified) {
                userAvatar = (
                  <Badge
                    overlap="circular"
                    anchorOrigin={{
                      vertical: 'bottom',
                      horizontal: 'right',
                    }}
                    badgeContent={(
                      <Tooltip title={commonStrings.VERIFIED}>
                        <Box borderRadius="50%" className="user-avatar-verified-small">
                          <VerifiedIcon className="user-avatar-verified-icon-small" />
                        </Box>
                      </Tooltip>
                    )}
                  >
                    {avatar}
                  </Badge>
                )
              } else {
                userAvatar = (
                  <Badge
                    overlap="circular"
                  >
                    {avatar}
                  </Badge>
                )
              }
            }
          } else {
            const avatar = <AccountCircle className="avatar-small" color="disabled" />

            if (__user.verified) {
              userAvatar = (
                <Badge
                  overlap="circular"
                  anchorOrigin={{
                    vertical: 'bottom',
                    horizontal: 'right',
                  }}
                  badgeContent={(
                    <Tooltip title={commonStrings.VERIFIED}>
                      <Box borderRadius="50%" className="user-avatar-verified-small">
                        <VerifiedIcon className="user-avatar-verified-icon-small" />
                      </Box>
                    </Tooltip>
                  )}
                >
                  {avatar}
                </Badge>
              )
            } else {
              userAvatar = (
                <Badge
                  overlap="circular"
                >
                  {avatar}
                </Badge>
              )
            }
          }

          return (
            <Link href={`/user?u=${row._id}`} className="us-user">
              <span className="us-avatar">{userAvatar}</span>
              <Tooltip title={value || ''}><span>{value}</span></Tooltip>
            </Link>
          )
        },
        valueGetter: (value: string) => value,
      },
      {
        field: 'email',
        headerName: commonStrings.EMAIL,
        flex: 1,
        minWidth: 200,
        renderCell: ({ value }: GridRenderCellParams<bookcarsTypes.User, string>) => (
          <Tooltip title={value || ''}><span>{value}</span></Tooltip>
        ),
        valueGetter: (value: string) => value,
      },
      {
        field: 'phone',
        headerName: commonStrings.PHONE,
        flex: 1,
        minWidth: 150,
        // Opfix26 C - a stored short/invalid phone is flagged in the
        // list, never presented as a usable contact number.
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.User, string>) => {
          const invalid = row.phoneInvalid ?? (!!value?.trim() && !isPlausiblePhone(value))
          return invalid ? (
            <Tooltip title={strings.PHONE_INVALID_WARNING}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <WarningIcon color="warning" fontSize="small" />
                <span>{value}</span>
              </span>
            </Tooltip>
          ) : <span>{value}</span>
        },
        valueGetter: (value: string) => value,
      },
      {
        field: 'type',
        headerName: commonStrings.TYPE,
        flex: 1,
        minWidth: 120,
        renderCell: ({ value }: GridRenderCellParams<bookcarsTypes.User, bookcarsTypes.UserType>) => <span className={`bs us-${value?.toLowerCase()}`}>{helper.getUserType(value)}</span>,
        valueGetter: (value: string) => value,
      },
      {
        field: 'action',
        headerName: commonStrings.ACTIONS,
        width: 104,
        sortable: false,
        disableColumnMenu: true,
        renderCell: ({ row }: GridRenderCellParams<bookcarsTypes.User>) => {
          const handleDelete = (e: React.MouseEvent<HTMLElement>) => {
            e.stopPropagation() // don't select this row after clicking
            setSelectedId(row._id || '')
            prepareDeleteDialog([row._id || ''])
          }

          const __user = row
          return _user.type === bookcarsTypes.RecordType.Admin || __user.supplier === _user._id ? (
            <div>
              <Tooltip title={commonStrings.UPDATE}>
                <IconButton aria-label={commonStrings.UPDATE} onClick={() => navigate(`/update-user?u=${row._id}`)}>
                  <EditIcon />
                </IconButton>
              </Tooltip>
              <Tooltip title={commonStrings.DELETE}>
                <IconButton aria-label={commonStrings.DELETE} onClick={handleDelete}>
                  <DeleteIcon />
                </IconButton>
              </Tooltip>
            </div>
          ) : (
            <></>
          )
        },
        renderHeader: () => (canManageClients && selectedIds.length > 0 ? (
          <div>
            <div style={{ width: 40, display: 'inline-block' }} />
            <Tooltip title={strings.DELETE_SELECTION}>
              <IconButton
                aria-label={strings.DELETE_SELECTION}
                onClick={() => {
                  prepareDeleteDialog(selectedIds)
                }}
              >
                <DeleteIcon />
              </IconButton>
            </Tooltip>
          </div>
        ) : (
          <span className="sr-only">{commonStrings.ACTIONS}</span>
        )),
      },
    ]

    if (clientMode) {
      const clientColumns: GridColDef<bookcarsTypes.User>[] = [
        {
          field: 'clientType',
          headerName: commonStrings.CLIENT_TYPE,
          flex: 1,
          minWidth: 130,
          renderCell: ({ value }: GridRenderCellParams<bookcarsTypes.User, string>) => <span>{clientTypeLabel(value)}</span>,
          valueGetter: (value: string) => value,
        },
        {
          field: 'clientStatus',
          headerName: strings.CLIENT_STATUS,
          flex: 1,
          minWidth: 112,
          // F5b (W2-17): the chip shows the EFFECTIVE block state — a
          // blacklisted client reads as blocked whatever its
          // clientStatus says, because booking refuses both. The row
          // class below follows the same rule; the two mechanisms are
          // NOT merged on write (owner decision, see F5B-REPORT.md).
          renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.User, string>) => {
            const blocked = row.blacklisted || value === bookcarsTypes.ClientStatus.Blocked
            return (
              <span
                className={`bs us-client-status-${blocked ? 'blocked' : (value || bookcarsTypes.ClientStatus.Active).toLowerCase()}`}
                title={row.blacklisted ? commonStrings.BLACKLISTED_TOOLTIP : undefined}
              >
                {blocked ? clientStatusLabel(bookcarsTypes.ClientStatus.Blocked) : clientStatusLabel(value)}
              </span>
            )
          },
          valueGetter: (value: string) => value,
        },
        {
          field: 'balanceDue',
          align: 'right',
          headerAlign: 'right',
          headerName: strings.BALANCE_DUE,
          flex: 1,
          minWidth: 140,
          // GH-04 — a positive balance links to the Payments
          // receivables view filtered to this client (?clientId=<id>,
          // the param the receivables tab accepts). Zero stays plain
          // text: there is nothing to filter to.
          renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.User, number>) => (
            (value || 0) > 0 ? (
              <Link href={`/payments?clientId=${row._id}`} className="client-balance-big">
                <span>{bookcarsHelper.formatPrice(value || 0, commonStrings.CURRENCY, UserService.getLanguage())}</span>
              </Link>
            ) : (
              <span className="client-balance-zero">{bookcarsHelper.formatPrice(value || 0, commonStrings.CURRENCY, UserService.getLanguage())}</span>
            )
          ),
          valueGetter: (value: number) => value,
        },
        {
          field: 'clientDocuments',
          headerName: strings.DOCUMENTS,
          flex: 1,
          minWidth: 150,
          // GA-PAR-04-FIX: read the server-computed count (present for
          // every caller); callers without ReadPrivateDocuments no longer
          // receive the documents array. Fall back to the array length
          // when the array is present.
          // Opfix26 C - 0 documents / expired identity is a warning,
          // not a bare number the operator has to interpret.
          renderCell: ({ row }: GridRenderCellParams<bookcarsTypes.User>) => {
            const count = row.clientDocumentsCount ?? row.clientDocuments?.length ?? 0
            const warning = row.documentsExpired
              ? strings.DOCUMENTS_EXPIRED
              : (row.documentsMissing || count === 0) ? strings.DOCUMENTS_MISSING : ''
            return warning ? (
              <Tooltip title={warning}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <WarningIcon color="warning" fontSize="small" />
                  <span>{`${count} — ${warning}`}</span>
                </span>
              </Tooltip>
            ) : <span>{count}</span>
          },
          valueGetter: (value: bookcarsTypes.ClientDocument[] | undefined, row: bookcarsTypes.User) => row.clientDocumentsCount ?? row.clientDocuments?.length ?? value?.length ?? 0,
        },
      ]
      // Insert before the action column (always last).
      _columns.splice(_columns.length - 1, 0, ...clientColumns)
      // Exact-copy client card (29 Dec 2026): in client mode the
      // email and record-type columns are noise (every row is a
      // client; the phone is the contact that matters) — the row
      // reads name, phone, type of client, status chip, balance,
      // documents, actions. Staff list keeps both columns.
      const emailAt = _columns.findIndex((column) => column.field === 'email')
      if (emailAt > -1) {
        _columns.splice(emailAt, 1)
      }
      const typeAt = _columns.findIndex((column) => column.field === 'type')
      if (typeAt > -1) {
        _columns.splice(typeAt, 1)
      }
    }

    if (hideDesktopColumns) {
      if (clientMode) {
        // Phone width: name + status chip + big balance + actions,
        // the card grammar in one row. Phone/documents/type stay
        // one tap away on the client page.
        const keep = ['fullName', 'clientStatus', 'balanceDue', 'action']
        const widths: Record<string, number> = { fullName: 100, clientStatus: 76, balanceDue: 100, action: 74 }
        for (let i = _columns.length - 1; i >= 0; i--) {
          if (!keep.includes(_columns[i].field)) {
            _columns.splice(i, 1)
          } else {
            _columns[i].minWidth = widths[_columns[i].field]
            _columns[i].width = widths[_columns[i].field]
            _columns[i].flex = undefined
          }
        }
      } else {
        _columns.splice(1, 3)
      }
    }

    return _columns
  }

  useEffect(() => {
    if (userListUser && types) {
      setUser(userListUser)
      const _columns = getColumns(userListUser)
      setColumns(_columns)

      if (page === 0) {
        fetchData(0, userListUser)
      } else {
        const _paginationModel = bookcarsHelper.clone(paginationModel)
        _paginationModel.page = 0
        setPaginationModel(_paginationModel)
      }
    }
  }, [userListUser, types, keyword, userListFilters]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (user && reloadColumns) {
      const _columns = getColumns(user)
      setColumns(_columns)
      setReloadColumns(false)
    }
  }, [user, selectedIds, reloadColumns]) // eslint-disable-line react-hooks/exhaustive-deps

  // GA-PAR-22 FIX22 (F1): split a selection so client rows go
  // through trash (reason required) and staff/supplier rows keep the
  // legacy hard-delete path. A mixed selection does both, one half
  // at a time, and each half removes only its own rows on 200.
  const partitionDeleteTargets = (ids: string[]) => {
    const clientIds = ids.filter((id) => rows.find((row) => row._id === id)?.type === bookcarsTypes.RecordType.User)
    const staffIds = ids.filter((id) => !clientIds.includes(id))
    return { clientIds, staffIds }
  }

  // GA-PAR-22: opens the delete dialog. Client targets (type=User) get
  // the trash dialog; staff/supplier targets keep the legacy hard-delete
  // dialog. For a single client it fetches the live §5.7 figures.
  const prepareDeleteDialog = async (ids: string[]) => {
    const { clientIds, staffIds } = partitionDeleteTargets(ids)
    setDeleteClientIds(clientIds)
    setDeleteStaffIds(staffIds)
    setDeleteTargetsClients(clientIds.length > 0)
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
    setOpenDeleteDialog(true)
    if (clientIds.length === 1 && clientIds[0]) {
      try {
        setTrashWarning(await UserService.getUserTrashWarning(clientIds[0]))
      } catch (err) {
        // advisory only
      }
    }
  }

  const handleCancelDelete = () => {
    setOpenDeleteDialog(false)
    setSelectedId('')
    setDeleteClientIds([])
    setDeleteStaffIds([])
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
  }

  const handleConfirmDelete = async () => {
    try {
      // GA-PAR-22 FIX22 (F1): split the selection — clients are
      // trashed (reason required), staff/supplier rows keep the
      // legacy hard-delete. Each half removes only its own rows on 200.
      const { clientIds, staffIds } = partitionDeleteTargets(
        selectedIds.length > 0 ? selectedIds : [selectedId],
      )
      if (clientIds.length > 0 && !trashReasonValid) {
        setTrashReasonTouched(true)
        return
      }
      setOpenDeleteDialog(false)

      const removedIds: string[] = []
      let failed = false
      if (clientIds.length > 0) {
        const status = await UserService.trashUsers(clientIds, trashReason.trim())
        if (status === 200) {
          removedIds.push(...clientIds)
        } else {
          failed = true
        }
      }
      if (staffIds.length > 0) {
        const status = await UserService.deleteUsers(staffIds)
        if (status === 200) {
          removedIds.push(...staffIds)
        } else {
          failed = true
        }
      }
      if (removedIds.length > 0) {
        setRows(rows.filter((row) => !removedIds.includes(row._id as string)))
      }
      if (failed) {
        helper.error()
      }
      setDeleteClientIds([])
      setDeleteStaffIds([])
      setTrashReason('')
      setTrashReasonTouched(false)
      setTrashWarning(null)
    } catch (err) {
      helper.error(err)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="us-list">
      {user && columns.length > 0 && (
        <DataGrid
          checkboxSelection={checkboxSelection}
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
            if (_selectedIds.type === 'exclude' && _selectedIds.ids.size === 0) {
              _selectedIds = { type: 'include', ids: new Set(rows.map((row) => row._id as GridRowId)) }
            }
            setSelectedIds(Array.from(new Set(_selectedIds.ids)).map((id) => id.toString()))
            setReloadColumns(true)
          }}
          localeText={gridLocaleText}
          columnVisibilityModel={columnVisibilityModel}
          onColumnVisibilityModelChange={setColumnVisibilityModel}
          // F5b (W2-17): effective-blocked rows (blacklisted OR
          // clientStatus Blocked) share the blocked row style.
          getRowClassName={(params: any) => ((params.row.blacklisted || params.row.clientStatus === bookcarsTypes.ClientStatus.Blocked) ? 'us-blacklisted' : '')}
          disableRowSelectionOnClick
          getRowHeight={() => 'auto'}
        />
      )}

      <Dialog disableEscapeKeyDown maxWidth="xs" open={openDeleteDialog}>
        <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
        <DialogContent className="dialog-content">
          {deleteStaffIds.length > 0 && (deleteStaffIds.length === 1 && deleteClientIds.length === 0 ? strings.DELETE_USER : strings.DELETE_USERS)}
          {deleteTargetsClients && (deleteClientIds.length === 1 ? trashStrings.TRASH_CLIENT : trashStrings.TRASH_CLIENTS)}
          {deleteTargetsClients && trashWarning && (trashWarning.bookingsCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_BOOKINGS}: ${trashWarning.bookingsCount}`}</Typography>
          )}
          {deleteTargetsClients && trashWarning && (trashWarning.paymentsCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_PAYMENTS}: ${trashWarning.paymentsCount} — ${formatAmount(trashWarning.paymentsCollected)}`}</Typography>
          )}
          {deleteTargetsClients && (
            <TextField
              label={trashStrings.REASON_LABEL}
              fullWidth
              multiline
              rows={2}
              value={trashReason}
              onChange={(e) => { setTrashReason(e.target.value); setTrashReasonTouched(true) }}
              error={trashReasonTouched && !trashReasonValid}
              helperText={trashReasonTouched && !trashReasonValid ? trashStrings.REASON_REQUIRED : ''}
              margin="normal"
            />
          )}
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={handleCancelDelete} variant="contained" className="btn-secondary">
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={handleConfirmDelete} variant="contained" color="error" disabled={deleteTargetsClients && !trashReasonValid}>
            {commonStrings.DELETE}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  )
}

export default UserList
