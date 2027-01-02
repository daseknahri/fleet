import React, { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import {
  DataGrid,
  GridPaginationModel,
  GridColDef,
  GridColumnVisibilityModel,
  GridRowId,
  GridRenderCellParams,
  GridLocaleText,
} from '@mui/x-data-grid'
import {
  Tooltip,
  IconButton,
  useMediaQuery,
  Link,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Card,
  CardContent,
  Typography,
  Chip,
  TextField,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { Edit as EditIcon, Delete as DeleteIcon, WarningAmberRounded as WarningIcon } from '@mui/icons-material'
import { format } from 'date-fns'
import { ar as dfnsAR, fr as dfnsFR, enUS as dfnsENUS, es as dfnsES } from 'date-fns/locale'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as csStrings } from '@/lang/cars'
import { strings } from '@/lang/booking-list'
import { strings as trashStrings } from '@/lang/trash'
import { strings as deliveryStrings } from '@/lang/delivery'
import * as helper from '@/utils/helper'
import * as langHelper from '@/utils/langHelper'
import * as BookingService from '@/services/BookingService'
import StatusList from './StatusList'
import SupplierLogo from '@/components/SupplierLogo'
import BookingStatus from './BookingStatus'

import { formatDateTime as formatAgencyDateTime, formatPlannedDateTime, formatAmount, isolateBidi } from '@/utils/format'
import { isAgencyMidnight, plannedTimesUnconfirmed } from '@/utils/bookingTruth'

import '@/assets/css/booking-list.css'

interface BookingListProps {
  suppliers?: string[]
  statuses?: string[]
  filter?: bookcarsTypes.Filter | null
  car?: string
  offset?: number
  user?: bookcarsTypes.User
  loggedUser?: bookcarsTypes.User
  containerClassName?: string
  hideDates?: boolean
  hideCarColumn?: boolean
  hideDriverColumn?: boolean
  hideSupplierColumn?: boolean
  language?: string
  loading?: boolean
  checkboxSelection?: boolean
  onLoad?: bookcarsTypes.DataEvent<bookcarsTypes.Booking>
}

const BookingList = ({
  suppliers: bookingSuppliers,
  statuses: bookingStatuses,
  filter: bookingFilter,
  car: bookingCar,
  offset: bookingOffset,
  user: bookingUser,
  loggedUser: bookingLoggedUser,
  containerClassName,
  hideDates,
  hideCarColumn,
  hideDriverColumn,
  hideSupplierColumn,
  language,
  checkboxSelection,
  onLoad,
}: BookingListProps) => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageBookings = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)
  // R17 (QA P2): trashing a booking is an owner/manager action —
  // counter staff keep Open/Edit but no longer see DELETE.
  const canDeleteBookings = !agencyPermissions?.loaded
    || agencyPermissions.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions.role === bookcarsTypes.AgencyRole.Manager
  const theme = useTheme()
  // B-A-17: narrow desktop widths hide the low-value columns instead of
  // squeezing all seven flex columns (the grid itself only renders on
  // desktop — phones already get the card list below).
  const isNarrowGrid = useMediaQuery(theme.breakpoints.down('xl'))
  const [columnVisibilityModel, setColumnVisibilityModel] = useState<GridColumnVisibilityModel>({})

  useEffect(() => {
    setColumnVisibilityModel(isNarrowGrid ? { to: false, supplier: false } : {})
  }, [isNarrowGrid])
  // MUI X takes a localeText prop as a wholesale replacement of the theme's
  // MuiDataGrid localeText (the per-language locale wired in main.tsx), so the
  // theme locale is merged back in here and only the empty-list label is
  // overridden with the app's own string. (GA queue #17)
  const gridLocaleText: Partial<GridLocaleText> = {
    ...((theme.components as any)?.MuiDataGrid?.defaultProps?.localeText as Partial<GridLocaleText> | undefined),
    noRowsLabel: strings.EMPTY_LIST,
  }
  // Use the active session language so formatting stays aligned with the visible shell.
  const _language = langHelper.getLanguage() || language || env.DEFAULT_LANGUAGE

  // Contract-card money strip (laneB \u00a72): one read-only line, zero new
  // buttons \u2014 Pay\u00e9 X/Y \u00b7 Restant (red only when owed) / Trop-per\u00e7u \u00b7
  // Commission \u2212payable/accrued (payable-on-collected basis) \u00b7 Caution
  // en cours (held only). Absent summary (masked role / no money) =
  // no strip and no false zero. Cancelled/void/trashed rows never
  // present a collectable restant.
  const renderMoneyStrip = (booking: bookcarsTypes.Booking) => {
    const summary = booking.moneySummary
    if (!summary) {
      return null
    }
    const dead = booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
      || booking.status === bookcarsTypes.BookingStatus.Cancelled
      || booking.status === bookcarsTypes.BookingStatus.Void
      || !!booking.deletedAt
    const fmt = (amount: number) => formatAmount(amount, summary.currency)
    const commission = summary.commissionAccrued !== undefined
      && summary.commissionPayable !== undefined
      && summary.commissionPayable < summary.commissionAccrued - 0.005
      ? `${fmt(-summary.commissionPayable)}/${fmt(summary.commissionAccrued)}`
      : summary.commissionAccrued !== undefined
        ? fmt(-summary.commissionAccrued)
        : null
    return (
      <div className="booking-money-strip">
        <span>{strings.MONEY_PAID} <bdi dir="ltr">{`${fmt(summary.paid)}/${fmt(summary.contractTotal)}`}</bdi></span>
        {!dead && summary.remaining > 0.005 && (
          <span className="booking-money-strip__remaining">{`${strings.MONEY_REMAINING} ${fmt(summary.remaining)}`}</span>
        )}
        {!dead && summary.remaining <= 0.005 && summary.overpaid <= 0.005 && (
          <span className="booking-money-strip__settled">{`${strings.MONEY_REMAINING} ${fmt(0)}`}</span>
        )}
        {!dead && summary.overpaid > 0.005 && (
          <span className="booking-money-strip__overpaid">{`${strings.MONEY_OVERPAID} ${fmt(summary.overpaid)}`}</span>
        )}
        {commission && <span>{strings.MONEY_COMMISSION} <bdi dir="ltr">{commission}</bdi></span>}
        {summary.cautionHeld > 0.005 && (
          <span>{`${strings.MONEY_CAUTION_HELD} ${fmt(summary.cautionHeld)}`}</span>
        )}
      </div>
    )
  }

  const [loggedUser, setLoggedUser] = useState<bookcarsTypes.User>()
  const [user, setUser] = useState<bookcarsTypes.User>()
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(env.isMobile ? env.BOOKINGS_MOBILE_PAGE_SIZE : env.BOOKINGS_PAGE_SIZE)
  const [columns, setColumns] = useState<GridColDef<bookcarsTypes.Booking>[]>([])
  const [rows, setRows] = useState<bookcarsTypes.Booking[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [fetch, setFetch] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [suppliers, setSuppliers] = useState<string[] | undefined>(bookingSuppliers)
  const [statuses, setStatuses] = useState<string[] | undefined>(bookingStatuses)
  const [status, setStatus] = useState<bookcarsTypes.BookingStatus>()
  const [filter, setFilter] = useState<bookcarsTypes.Filter | undefined | null>(bookingFilter)
  const [car, setCar] = useState<string>(bookingCar || '')
  const [openUpdateDialog, setOpenUpdateDialog] = useState(false)
  const bulkBusyRef = useRef(false)
  const [openDeleteDialog, setopenDeleteDialog] = useState(false)
  // GA-PAR-22: the delete dialog is now a trash dialog (reason required,
  // money-warning figures for a single booking).
  const [trashReason, setTrashReason] = useState('')
  const [trashReasonTouched, setTrashReasonTouched] = useState(false)
  const [trashWarning, setTrashWarning] = useState<bookcarsTypes.TrashWarning | null>(null)
  const trashReasonValid = trashReason.trim().length >= 3 && trashReason.trim().length <= 1000
  const [offset, setOffset] = useState(0)
  const [paginationModel, setPaginationModel] = useState<GridPaginationModel>({
    pageSize: env.BOOKINGS_PAGE_SIZE,
    page: 0,
  })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)

  useEffect(() => {
    if (!env.isMobile) {
      setPage(paginationModel.page)
      setPageSize(paginationModel.pageSize)
    }
  }, [paginationModel])

  const fetchData = async (_page: number, _user?: bookcarsTypes.User, _car?: string) => {
    try {
      const _pageSize = env.isMobile ? env.BOOKINGS_MOBILE_PAGE_SIZE : pageSize

      if (suppliers && statuses) {
        setLoading(true)
        // A new fetch clears the previous failure: a stale loadError
        // must not turn a later genuinely-empty list into an error.
        setLoadError(false)
        const payload: bookcarsTypes.GetBookingsPayload = {
          suppliers,
          statuses,
          filter: filter || undefined,
          // Detail pages pin the list to one car/driver via props.
          // Props win over component state: effects firing before the
          // state sync used to fetch unfiltered and overwrite the
          // filtered rows (car page showed every reservation).
          car: _car || bookingCar || undefined,
          user: ((_user && _user._id) || (bookingUser && bookingUser._id)) || undefined,
        }

        const data = await BookingService.getBookings(
          payload,
          _page + 1,
          _pageSize,
        )
        const _data = data && data.length > 0 ? data[0] : { pageInfo: { totalRecord: 0 }, resultData: [] }
        if (!_data) {
          helper.error()
          return
        }
        const totalRecords = Array.isArray(_data.pageInfo) && _data.pageInfo.length > 0 ? _data.pageInfo[0].totalRecords : 0

        if (env.isMobile) {
          const _rows = _page === 0 ? _data.resultData : [...rows, ..._data.resultData]
          setRows(_rows)
          setRowCount(totalRecords)
          setFetch(_data.resultData.length > 0)
          if (onLoad) {
            onLoad({ rows: _data.resultData, rowCount: totalRecords })
          }
        } else {
          setRows(_data.resultData)
          setRowCount(totalRecords)
          if (onLoad) {
            onLoad({ rows: _data.resultData, rowCount: totalRecords })
          }
        }
      } else {
        setLoadError(false)
        setRows([])
        setRowCount(0)
        if (onLoad) {
          onLoad({ rows: [], rowCount: 0 })
        }
      }
    } catch (err) {
      setLoadError(true)
      helper.error(err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setSuppliers(bookingSuppliers)
  }, [bookingSuppliers])

  useEffect(() => {
    setStatuses(bookingStatuses)
  }, [bookingStatuses])

  useEffect(() => {
    setFilter(bookingFilter)
  }, [bookingFilter])

  useEffect(() => {
    setCar(bookingCar || '')

    if (bookingCar) {
      fetchData(page)
    }
  }, [bookingCar]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setOffset(bookingOffset || 0)
  }, [bookingOffset])

  useEffect(() => {
    setUser(bookingUser)

    if (bookingUser) {
      fetchData(page)
    }
  }, [bookingUser]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (suppliers && statuses && loggedUser) {
      fetchData(page)
    }
  }, [page]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (suppliers && statuses && loggedUser) {
      if (page === 0) {
        fetchData(0)
      } else {
        const _paginationModel = bookcarsHelper.clone(paginationModel)
        _paginationModel.page = 0
        setPaginationModel(_paginationModel)
      }
    }
  }, [pageSize]) // eslint-disable-line react-hooks/exhaustive-deps

  const getDate = (date?: string) => {
    if (date) {
      const d = new Date(date)
      // R15 — pickup/return TIME matters at the desk, not just the day.
      // Bidi isolate: "21-12-2026 20:46" digit groups reorder in RTL.
      return isolateBidi(`${bookcarsHelper.formatDatePart(d.getDate())}-${bookcarsHelper.formatDatePart(d.getMonth() + 1)}-${d.getFullYear()} ${bookcarsHelper.formatDatePart(d.getHours())}:${bookcarsHelper.formatDatePart(d.getMinutes())}`)
    }

    throw new Error('Invalid date')
  }

  // 25 Dec 2026 — once the car is out/back, the cell shows the real
  // sortie/retour time (inspection occurredAt) as the main value and
  // the planned time labelled underneath, so a planned 00:00 is never
  // read as the moment the client took the car.
  const renderTimeCell = (plannedRaw: Date | string | undefined, actual: Date | string | undefined, actualLabel: string, plannedLabel: string) => {
    // Opfix25 B - planned 00:00 is date-only: date + time-to-confirm,
    // never a fake exact midnight. Actual sortie/retour leads.
    const planned = plannedRaw ? formatPlannedDateTime(plannedRaw, strings.TIME_TO_CONFIRM) : ''
    if (!actual) {
      return planned
    }
    return (
      <span style={{ display: 'inline-flex', flexDirection: 'column', lineHeight: 1.35 }}>
        <span>{`${actualLabel}: ${getDate(String(actual))}`}</span>
        <small style={{ opacity: 0.75 }}>{`${plannedLabel}: ${planned}`}</small>
      </span>
    )
  }

  // R9-63 - plain-language lifecycle under the status chip / banner.
  const getLifecycleLabel = (lifecycle?: bookcarsTypes.ContractLifecycle) => {
    switch (lifecycle) {
      case bookcarsTypes.ContractLifecycle.Draft: return strings.LIFECYCLE_DRAFT
      case bookcarsTypes.ContractLifecycle.Confirmed: return strings.LIFECYCLE_CONFIRMED
      case bookcarsTypes.ContractLifecycle.Active: return strings.LIFECYCLE_ACTIVE
      case bookcarsTypes.ContractLifecycle.ReturnReview: return strings.LIFECYCLE_RETURN_REVIEW
      case bookcarsTypes.ContractLifecycle.Completed: return strings.LIFECYCLE_COMPLETED
      case bookcarsTypes.ContractLifecycle.Cancelled: return strings.LIFECYCLE_CANCELLED
      default: return ''
    }
  }

  const getColumns = (): GridColDef<bookcarsTypes.Booking>[] => {
    const _columns: GridColDef<bookcarsTypes.Booking>[] = [
      {
        field: 'reference',
        headerName: strings.REFERENCE,
        flex: 1,
        minWidth: 150,
        sortable: false,
        renderCell: ({ row }: GridRenderCellParams<bookcarsTypes.Booking>) => (
          <span dir="ltr" className="booking-ref">
            {row.reference || (row._id || '').slice(-8).toUpperCase()}
            {row.overlapException && (
              <Tooltip title={`${strings.OVERLAP_EXCEPTION}: ${row.overlapException.reason}`}>
                <Chip size="small" color="warning" label={strings.OVERLAP_EXCEPTION} style={{ marginInlineStart: 6 }} />
              </Tooltip>
            )}
            {row.onlineSignature?.signedAt && (
              <Tooltip title={`${strings.SIGNED_ONLINE}: ${formatAgencyDateTime(row.onlineSignature.signedAt)}`}>
                <Chip size="small" color="success" label={strings.SIGNED_ONLINE} style={{ marginInlineStart: 6 }} />
              </Tooltip>
            )}
            {row.delivery?.requested && (
              <Tooltip title={`${deliveryStrings.DELIVER_TO} ${row.delivery.address || ''}${row.delivery.phone ? ` (${isolateBidi(String(row.delivery.phone))})` : ''}`}>
                <Chip size="small" color="info" label={deliveryStrings.DELIVERY_SHORT} style={{ marginInlineStart: 6 }} />
              </Tooltip>
            )}
            {row.returnCollection?.requested && (
              <Tooltip title={`${deliveryStrings.COLLECT_FROM} ${row.returnCollection.address || ''}${row.returnCollection.phone ? ` (${isolateBidi(String(row.returnCollection.phone))})` : ''}`}>
                <Chip size="small" color="info" variant="outlined" label={deliveryStrings.COLLECTION_SHORT} style={{ marginInlineStart: 6 }} />
              </Tooltip>
            )}
          </span>
        ),
        valueGetter: (value: string, row: bookcarsTypes.Booking) => value || (row._id || '').slice(-8).toUpperCase(),
      },
      {
        field: 'driver',
        headerName: strings.DRIVER,
        flex: 1.1,
        minWidth: 138,
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => (<span><Link href={`/user?u=${(row.driver as bookcarsTypes.User)._id}`}>{value}</Link>{(row.driver as bookcarsTypes.User).phone ? <> · <a href={`tel:${String((row.driver as bookcarsTypes.User).phone).replace(/[^+\d]/g, '')}`}>{isolateBidi(String((row.driver as bookcarsTypes.User).phone))}</a></> : null}</span>),
        valueGetter: (value: bookcarsTypes.User) => value?.fullName,
      },
      {
        field: 'from',
        headerName: commonStrings.FROM,
        flex: 1,
        minWidth: 138,
        valueGetter: (value: string) => getDate(value),
        renderCell: ({ row }: GridRenderCellParams<bookcarsTypes.Booking, string>) => renderTimeCell(row.from, row.actualFrom, strings.ACTUAL_PICKUP, strings.PLANNED_PICKUP),
      },
      {
        field: 'to',
        headerName: commonStrings.TO,
        flex: 1,
        minWidth: 138,
        valueGetter: (value: string) => getDate(value),
        // R9-21 — a stored From-after-To shape (amend/return history)
        // must not render silently: the warning icon names the problem.
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => {
          const inverted = row.from && row.to && new Date(row.from) > new Date(row.to)
          // UX-05 — value is already the formatted date: valueGetter ran
          // getDate on the ISO string. Calling getDate(value) again fed
          // "28-11-2026" back into `new Date`, which is Invalid Date
          // ("0NaN-0NaN-NaN") — or, when the day is <= 12, silently
          // parsed as MM-DD-YYYY and swapped day/month. Render value.
          const cell = renderTimeCell(row.to, row.actualTo, strings.ACTUAL_RETURN, strings.PLANNED_RETURN)
          return inverted ? (
            <span title={strings.INVERTED_DATES}><WarningIcon fontSize="small" color="warning" /> {cell}</span>
          ) : cell
        },
      },
      {
        field: 'price',
        headerName: strings.PRICE,
        flex: 1.15,
        minWidth: 168,
        align: 'right',
        headerAlign: 'right',
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => (
          <div className="booking-price-cell">
            <span className="bp" dir="ltr">{value}</span>
            {renderMoneyStrip(row)}
          </div>
        ),
        valueGetter: (value: number) => bookcarsHelper.formatPrice(value, commonStrings.CURRENCY, _language),
      },
      {
        field: 'status',
        headerName: strings.STATUS,
        flex: 1.3,
        minWidth: 190,
        // Wave 1.6 — split 'Paid': rent paid but deposit still due reads
        // 'Rent paid — deposit due' (depositPaid is attached by getBookings).
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, bookcarsTypes.BookingStatus>) => {
          // R11-N17 — the lifecycle label duplicates the status pill
          // when both name the same state (Cancelled/Cancelled,
          // Completed/Completed): render it only when its text
          // differs from the pill's text. The pill label mirrors
          // BookingStatus: completed wins, then the deposit-due
          // variant, then the plain status label.
          const depositDue = value === bookcarsTypes.BookingStatus.Paid && !row.depositSettlement && !row.depositDisposition && row.lifecycle !== bookcarsTypes.ContractLifecycle.Completed && row.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled && Number(row.financialSnapshot?.depositAmount || 0) > Number(row.depositPaid || 0)
          // R6 truth: the chip shows cashToCollect (rent + approved
          // charges + deposit still due, shared server receivable),
          // labelled as cash to collect — the old rent-only figure
          // understated the row whenever a charge/deposit was owed.
          // Absent (masked for the role / older payload) = no money
          // claim, never a weaker fallback number.
          const cashDue = typeof row.cashToCollect === 'number' && row.cashToCollect > 0.005
            && row.lifecycle !== bookcarsTypes.ContractLifecycle.Completed
            && row.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled
            && value !== bookcarsTypes.BookingStatus.Cancelled
            && value !== bookcarsTypes.BookingStatus.Void
          const completed = row.lifecycle === bookcarsTypes.ContractLifecycle.Completed
          const statusLabel = completed ? commonStrings.BOOKING_COMPLETED : depositDue ? commonStrings.BOOKING_STATUS_PAID_DEPOSIT_DUE : helper.getBookingStatus(value)
          const lifecycleLabel = getLifecycleLabel(row.lifecycle)
          return (
            <div className="booking-status-cell">
              <BookingStatus value={value!} showIcon completed={completed} depositDue={depositDue} />
              {cashDue && <span className="rent-due-label">{commonStrings.BOOKING_CASH_TO_COLLECT.replace('{amount}', bookcarsHelper.formatPrice(Number(row.cashToCollect || 0), commonStrings.CURRENCY, _language))}</span>}
              {lifecycleLabel && lifecycleLabel !== statusLabel && <span className="lifecycle-label">{lifecycleLabel}</span>}
            </div>
          )
        },
        valueGetter: (value: string) => value,
      },
      {
        field: 'action',
        headerName: commonStrings.ACTIONS,
        width: 148,
        align: 'center',
        headerAlign: 'center',
        sortable: false,
        disableColumnMenu: true,
        renderCell: ({ row }: GridRenderCellParams<bookcarsTypes.Booking>) => {
          const handleDelete = (e: React.MouseEvent<HTMLElement>) => {
            e.stopPropagation() // don't select this row after clicking
            setSelectedId(row._id || '')
            prepareTrashDialog([row._id || ''])
          }

          return (
            <div>
              {canManageBookings && (
                <>
                  <Button size="small" variant="outlined" onClick={() => navigate(`/update-booking?b=${row._id}`)}>{strings.OPEN_BOOKING}</Button>
                  {canDeleteBookings && (
                    <Tooltip title={commonStrings.DELETE}>
                      <IconButton onClick={handleDelete} aria-label={commonStrings.DELETE}>
                        <DeleteIcon />
                      </IconButton>
                    </Tooltip>
                  )}
                </>
              )}
            </div>
          )
        },
        renderHeader: () => (canManageBookings && selectedIds.length > 0 ? (
          <div>
            <Tooltip title={strings.UPDATE_SELECTION}>
              <IconButton
                aria-label={strings.UPDATE_SELECTION}
                onClick={() => {
                  setOpenUpdateDialog(true)
                }}
              >
                <EditIcon />
              </IconButton>
            </Tooltip>
            {canDeleteBookings && (
              <Tooltip title={strings.DELETE_SELECTION}>
                <IconButton
                  aria-label={strings.DELETE_SELECTION}
                  onClick={() => {
                    prepareTrashDialog(selectedIds)
                  }}
                >
                  <DeleteIcon />
                </IconButton>
              </Tooltip>
            )}
          </div>
        ) : (
          <span>{commonStrings.ACTIONS}</span>
        )),
      },
    ]

    if (hideDriverColumn) {
      _columns.splice(1, 1)
    }

    if (hideDates) {
      _columns.splice(hideDriverColumn ? 1 : 2, 2)
    }

    if (!hideCarColumn) {
      _columns.unshift({
        field: 'car',
        headerName: strings.CAR,
        flex: 1.4,
        minWidth: 168,
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => <Link href={`/car?cr=${(row.car as bookcarsTypes.Car)._id}`}>{value}</Link>,
        valueGetter: (value: bookcarsTypes.Car) => value?.name,
      })
    }

    if (helper.admin(loggedUser) && !hideSupplierColumn) {
      _columns.unshift({
        field: 'supplier',
        headerName: commonStrings.SUPPLIER,
        flex: 1.2,
        minWidth: 138,
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => (
          <Link href={`/supplier?c=${(row.supplier as bookcarsTypes.User)._id}`} className="cell-supplier">
            <SupplierLogo name={value} avatar={(row.supplier as bookcarsTypes.User).avatar} />
            <span className="cell-supplier-name">{value}</span>
          </Link>
        ),
        valueGetter: (value: bookcarsTypes.User) => value?.fullName,
      })
    }

    return _columns
  }

  useEffect(() => {
    if (suppliers && statuses && loggedUser) {
      const _columns = getColumns()
      setColumns(_columns)

      if (page === 0) {
        fetchData(0)
      } else {
        const _paginationModel = bookcarsHelper.clone(paginationModel)
        _paginationModel.page = 0
        setPaginationModel(_paginationModel)
      }
    }
  }, [suppliers, statuses, filter]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const _columns = getColumns()
    setColumns(_columns)
  }, [selectedIds]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setLoggedUser(bookingLoggedUser || undefined)
  }, [bookingLoggedUser])

  useEffect(() => {
    if (env.isMobile) {
      const element: HTMLDivElement | null = (containerClassName
        ? document.querySelector(`.${containerClassName}`)
        : document.querySelector('div.bookings'))

      if (element) {
        element.onscroll = (event: Event) => {
          if (fetch && !loading) {
            const target = event.target as HTMLDivElement

            if (
              target.scrollTop > 0
              && target.offsetHeight + target.scrollTop + env.INFINITE_SCROLL_OFFSET >= target.scrollHeight
            ) {
              setLoading(true)
              setPage(page + 1)
            }
          }
        }
      }
    }
  }, [containerClassName, page, fetch, loading, offset])

  const handleCancelUpdate = () => {
    setOpenUpdateDialog(false)
  }

  const handleStatusChange = (_status: bookcarsTypes.BookingStatus) => {
    setStatus(_status)
  }

  // F3 / W1 #18 — the bulk status dialog must not offer Cancelled for a
  // paid/deposit booking: the backend refuses that flip
  // (CANCEL_VIA_WORKFLOW) and the cancel workflow is the way instead.
  const selectedHasPaymentStatus = rows.some((row) => row._id && selectedIds.includes(row._id)
    && [bookcarsTypes.BookingStatus.Deposit, bookcarsTypes.BookingStatus.Paid, bookcarsTypes.BookingStatus.PaidInFull].includes(row.status))
  // Final-verify 23 Dec: bulk Pending was a dead option whenever the
  // selection held a paid/deposit row (backend refuses leaving a
  // payment status) or a cancelled row (reactivation needs a reason
  // this dialog never sends). Disable it with the reason instead.
  const selectedHasCancelled = rows.some((row) => row._id && selectedIds.includes(row._id)
    && row.status === bookcarsTypes.BookingStatus.Cancelled)
  const selectedPendingBlocked = selectedHasPaymentStatus || selectedHasCancelled

  const handleConfirmUpdate = async () => {
    if (bulkBusyRef.current) {
      return
    }
    bulkBusyRef.current = true
    try {
      if (!status) {
        helper.error()
        return
      }

      const data: bookcarsTypes.UpdateStatusPayload = { ids: selectedIds, status }

      const _status = await BookingService.updateStatus(data)

      if (_status === 200) {
        rows.forEach((row: bookcarsTypes.Booking) => {
          if (row._id && selectedIds.includes(row._id)) {
            row.status = status
          }
        })
        setRows(bookcarsHelper.clone(rows))
      } else {
        helper.error()
      }

      setOpenUpdateDialog(false)
    } catch (err) {
      // F3 / W1 #18 — surface the backend's reason (e.g. the
      // CANCEL_VIA_WORKFLOW redirect) instead of a generic error toast.
      helper.error(err, helper.getErrorMessage(err))
    } finally {
      bulkBusyRef.current = false
    }
  }

  // GA-PAR-22: opens the trash dialog; for a single booking it fetches
  // the live §5.7 money figures shown behind the warning. The warning is
  // advisory only — a failed fetch still opens the dialog.
  const prepareTrashDialog = async (ids: string[]) => {
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
    setopenDeleteDialog(true)
    if (ids.length === 1 && ids[0]) {
      try {
        setTrashWarning(await BookingService.getBookingTrashWarning(ids[0]))
      } catch (err) {
        // advisory only
      }
    }
  }

  const handleDelete = (e: React.MouseEvent<HTMLElement>) => {
    const _selectedId = e.currentTarget.getAttribute('data-id') as string
    const _selectedIndex = Number(e.currentTarget.getAttribute('data-index') as string)

    setSelectedId(_selectedId)
    setSelectedIndex(_selectedIndex)
    prepareTrashDialog([_selectedId])
    setSelectedId(_selectedId)
    setSelectedIndex(_selectedIndex)
  }

  const handleCancelDelete = () => {
    setopenDeleteDialog(false)
    setSelectedId('')
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
  }

  const handleConfirmDelete = async () => {
    // GA-PAR-22: delete now means trash — the server refuses live-target
    // purge, so this call can only soft-delete. Reason is required.
    if (!trashReasonValid) {
      setTrashReasonTouched(true)
      return
    }
    try {
      if (env.isMobile) {
        const ids = [selectedId]

        const _status = await BookingService.trashBookings(ids, trashReason.trim())

        if (_status === 200) {
          rows.splice(selectedIndex, 1)
          setRows(rows)
          setSelectedId('')
          setSelectedIndex(-1)
        } else {
          helper.error()
        }

        setopenDeleteDialog(false)
      } else {
        const ids = selectedIds.length > 0 ? selectedIds : [selectedId]

        const _status = await BookingService.trashBookings(ids, trashReason.trim())

        if (_status === 200) {
          if (selectedIds.length > 0) {
            setRows(rows.filter((row) => row._id && !selectedIds.includes(row._id)))
          } else {
            setRows(rows.filter((row) => row._id !== selectedId))
          }
        } else {
          helper.error()
        }

        setopenDeleteDialog(false)
      }
      setTrashReason('')
      setTrashReasonTouched(false)
      setTrashWarning(null)
    } catch (err) {
      helper.error(err)
    }
  }

  const _fr = _language === 'fr'
  const _es = _language === 'es'
  const _locale = _language === 'ar' ? dfnsAR : _fr ? dfnsFR : _es ? dfnsES : dfnsENUS
  const _format = _fr ? 'eee d LLL yyyy kk:mm' : 'eee, d LLL yyyy, p'

  return (
    <div className="bs-list">
      {loggedUser
        && (env.isMobile ? (
          <>
            {loading && rows.length === 0 && (
              <Card variant="outlined" className="empty-list" role="status">
                <CardContent>
                  <Typography color="textSecondary">{commonStrings.LOADING}</Typography>
                </CardContent>
              </Card>
            )}
            {!loading && loadError && rows.length === 0 && (
              <div className="empty-list"><Typography color="error">{strings.LOAD_ERROR_RETRY || 'Bookings could not be loaded.'}</Typography><Button variant="outlined" onClick={() => window.location.reload()}>{strings.RETRY}</Button></div>
            )}
            {!loading && loadError && rows.length > 0 && (
              <div className="empty-list" role="alert"><Typography color="error">{strings.LOAD_ERROR_STALE}</Typography><Button variant="outlined" onClick={() => window.location.reload()}>{strings.RETRY}</Button></div>
            )}
            {!loading && !loadError && rows.length === 0 && (
              <Card variant="outlined" className="empty-list">
                <CardContent>
                  <Typography color="textSecondary">{strings.EMPTY_LIST}</Typography>
                </CardContent>
              </Card>
            )}
            {rows.map((booking, index) => {
              const from = new Date(booking.from)
              const to = new Date(booking.to)
              const actualFrom = booking.actualFrom ? new Date(booking.actualFrom) : undefined
              const actualTo = booking.actualTo ? new Date(booking.actualTo) : undefined
              const days = bookcarsHelper.days(from, to)
              // R11-N17 — same dedup as the desktop cell above: the
              // lifecycle label renders only when it says something
              // the status pill does not (Cancelled/Cancelled).
              const statusLabel = helper.getBookingStatus(booking.status)
              const lifecycleLabel = getLifecycleLabel(booking.lifecycle)
              const showLifecycleLabel = !!lifecycleLabel && lifecycleLabel !== statusLabel
              // R6 truth: same cash-to-collect chip as the desktop
              // cell - the mobile card (the operator's phone) never
              // showed the money owed at all.
              const cashDue = typeof booking.cashToCollect === 'number' && booking.cashToCollect > 0.005
                && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Completed
                && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled
                && booking.status !== bookcarsTypes.BookingStatus.Cancelled
                && booking.status !== bookcarsTypes.BookingStatus.Void

              return (
                <article key={booking._id} className="booking-card">
                  <div className="booking-card__head">
                    <div className="booking-card__car">
                      <Link href={`/car?cr=${(booking.car as bookcarsTypes.Car)._id}`}>{(booking.car as bookcarsTypes.Car).name}</Link>
                      <span className="booking-card__ref">{booking.reference || (booking._id || '').slice(-8).toUpperCase()}</span>
                    </div>
                    <span className={`bs bs-${booking.status.toLowerCase()} booking-card__status`}>
                      {statusLabel}
                      {showLifecycleLabel && <span className="lifecycle-label">{lifecycleLabel}</span>}
                    </span>
                  </div>
                  <div className="booking-card__meta">
                    <span>
                      <strong>{helper.getDaysShort(bookcarsHelper.days(from, to), _language)}</strong>{plannedTimesUnconfirmed(from, to) && <small>{` ${strings.DAY_COUNT_PROVISIONAL}`}</small>}
                      {` · ${bookcarsHelper.capitalize(format(actualFrom || from, _format, { locale: _locale }))}${!actualFrom && isAgencyMidnight(from) ? ` (${strings.TIME_TO_CONFIRM})` : ''} → ${bookcarsHelper.capitalize(format(actualTo || to, _format, { locale: _locale }))}${!actualTo && isAgencyMidnight(to) ? ` (${strings.TIME_TO_CONFIRM})` : ''}`}
                      {from > to && (<> <small className="booking-date-warning">{strings.INVERTED_DATES}</small></>)}
                    </span>
                    {(actualFrom || actualTo) && (
                      <span>
                        {actualFrom && `${strings.ACTUAL_PICKUP}: ${formatAgencyDateTime(actualFrom)} · ${strings.PLANNED_PICKUP}: ${formatPlannedDateTime(from, strings.TIME_TO_CONFIRM)}`}
                        {actualFrom && actualTo && ' · '}
                        {actualTo && `${strings.ACTUAL_RETURN}: ${formatAgencyDateTime(actualTo)} · ${strings.PLANNED_RETURN}: ${formatPlannedDateTime(to, strings.TIME_TO_CONFIRM)}`}
                      </span>
                    )}
                    <span>
                      <Link href={`/user?u=${(booking.driver as bookcarsTypes.User)._id}`}>{(booking.driver as bookcarsTypes.User).fullName}</Link>
                      {(booking.driver as bookcarsTypes.User).phone ? <> · <a href={`tel:${String((booking.driver as bookcarsTypes.User).phone).replace(/[^+\d]/g, '')}`} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>{isolateBidi(String((booking.driver as bookcarsTypes.User).phone))}</a></> : null}
                      {` · ${(booking.pickupLocation as bookcarsTypes.Location).name}`}
                      {(booking.dropOffLocation as bookcarsTypes.Location)._id !== (booking.pickupLocation as bookcarsTypes.Location)._id
                        && ` → ${(booking.dropOffLocation as bookcarsTypes.Location).name}`}
                    </span>
                    {booking.delivery?.requested && <span>{`${deliveryStrings.DELIVER_TO} ${booking.delivery.address || ''}${booking.delivery.phone ? ` (${isolateBidi(String(booking.delivery.phone))})` : ''}${Number(booking.delivery.fee || 0) > 0 ? ` · ${bookcarsHelper.formatPrice(Number(booking.delivery.fee), commonStrings.CURRENCY, _language)}` : ''}`}</span>}
                    {booking.returnCollection?.requested && <span>{`${deliveryStrings.COLLECT_FROM} ${booking.returnCollection.address || ''}${booking.returnCollection.phone ? ` (${isolateBidi(String(booking.returnCollection.phone))})` : ''}${Number(booking.returnCollection.fee || 0) > 0 ? ` · ${bookcarsHelper.formatPrice(Number(booking.returnCollection.fee), commonStrings.CURRENCY, _language)}` : ''}`}</span>}
                    {booking.overlapException && <span>{`${strings.OVERLAP_EXCEPTION}: ${booking.overlapException.reason}`}</span>}
                    {booking.onlineSignature?.signedAt && <span>{`${strings.SIGNED_ONLINE}: ${formatAgencyDateTime(booking.onlineSignature.signedAt)}`}</span>}
                    {cashDue && <span className="rent-due-label">{commonStrings.BOOKING_CASH_TO_COLLECT.replace('{amount}', bookcarsHelper.formatPrice(Number(booking.cashToCollect || 0), commonStrings.CURRENCY, _language))}</span>}
                  </div>
                  {/* Exact-shape lane A: options are one plain
                      line on the card, not six rows; the detail
                      carries each option's terms. */}
                  {(booking.cancellation || booking.amendments || booking.collisionDamageWaiver || booking.theftProtection || booking.fullInsurance || booking.additionalDriver) && (
                    <div className="booking-card__meta">
                      <span>
                        {[
                          booking.cancellation ? csStrings.CANCELLATION : '',
                          booking.amendments ? csStrings.AMENDMENTS : '',
                          booking.theftProtection ? csStrings.THEFT_PROTECTION : '',
                          booking.collisionDamageWaiver ? csStrings.COLLISION_DAMAGE_WAIVER : '',
                          booking.fullInsurance ? csStrings.FULL_INSURANCE : '',
                          booking.additionalDriver ? csStrings.ADDITIONAL_DRIVER : '',
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  )}
                  {renderMoneyStrip(booking)}
                  <div className="booking-card__foot">
                    <span className="booking-card__price">{bookcarsHelper.formatPrice(booking.price as number, commonStrings.CURRENCY, _language)}</span>
                    <span className="booking-card__actions">
                      {canDeleteBookings && (
                        <Button
                          variant="text"
                          color="error"
                          className="btn-delete-quiet"
                          size="small"
                          data-id={booking._id}
                          data-index={index}
                          onClick={handleDelete}
                        >
                          {commonStrings.DELETE}
                        </Button>
                      )}
                      <Button
                        variant="contained"
                        size="small"
                        onClick={() => navigate(`/update-booking?b=${booking._id}`)}
                      >
                        {strings.OPEN_BOOKING}
                      </Button>
                    </span>
                  </div>
                </article>
              )
            })}
          </>
        ) : (
          <>
          {!loading && loadError && rows.length === 0 && (
            <div className="empty-list" role="alert"><Typography color="error">{strings.LOAD_ERROR_RETRY}</Typography><Button variant="outlined" onClick={() => window.location.reload()}>{strings.RETRY}</Button></div>
          )}
          {!loading && loadError && rows.length > 0 && (
            <div className="empty-list" role="alert"><Typography color="error">{strings.LOAD_ERROR_STALE}</Typography><Button variant="outlined" onClick={() => window.location.reload()}>{strings.RETRY}</Button></div>
          )}
          <DataGrid
            checkboxSelection={checkboxSelection}
            getRowId={(row: bookcarsTypes.Booking): GridRowId => row._id as GridRowId}
            columns={columns}
            rows={rows}
            rowCount={rowCount}
            loading={loading}
            initialState={{
              pagination: {
                paginationModel: { pageSize: env.BOOKINGS_PAGE_SIZE },
              },
            }}
            pageSizeOptions={[env.BOOKINGS_PAGE_SIZE, 50, 100]}
            pagination
            paginationMode="server"
            paginationModel={paginationModel}
            onPaginationModelChange={setPaginationModel}
            onRowSelectionModelChange={(_selectedIds) => {
              if (_selectedIds.type === 'exclude' && _selectedIds.ids.size === 0) {
                _selectedIds = { type: 'include', ids: new Set(rows.map((row) => row._id as GridRowId)) }
              }
              setSelectedIds(Array.from(new Set(_selectedIds.ids)).map((id) => id.toString()))
            }}
            disableRowSelectionOnClick
            getRowHeight={() => 'auto'}
            localeText={gridLocaleText}
            className="booking-grid"
            columnVisibilityModel={columnVisibilityModel}
            onColumnVisibilityModelChange={setColumnVisibilityModel}
          />
          </>
        ))}
      <Dialog disableEscapeKeyDown maxWidth="xs" open={openUpdateDialog}>
        <DialogTitle className="dialog-header">{strings.UPDATE_STATUS}</DialogTitle>
        <DialogContent className="bs-update-status">
          {/* Doors v2: bulk Cancelled is never offered — cancellation
              is per booking with reason + refund decision. */}
          <StatusList label={strings.NEW_STATUS} disablePaymentStatuses disableCancelled cancelDisabledReason={strings.CANCEL_DISABLED_BULK} disablePending={selectedPendingBlocked} pendingDisabledReason={selectedPendingBlocked ? strings.PENDING_DISABLED_BULK : undefined} onChange={handleStatusChange} />
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={handleCancelUpdate} variant="contained" className="btn-secondary">
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={handleConfirmUpdate} variant="contained" className="btn-primary" disabled={!status}>
            {commonStrings.UPDATE}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog disableEscapeKeyDown maxWidth="xs" open={openDeleteDialog}>
        <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
        <DialogContent className="dialog-content">
          {selectedIds.length === 0 ? trashStrings.TRASH_BOOKING : trashStrings.TRASH_BOOKINGS}
          {trashWarning && (trashWarning.paymentsCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_PAYMENTS}: ${trashWarning.paymentsCount} — ${formatAmount(trashWarning.paymentsCollected)}. ${trashStrings.MONEY_NOTE}`}</Typography>
          )}
          {trashWarning && (trashWarning.invoicesCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_INVOICES}: ${trashWarning.invoicesCount} (${trashWarning.invoicesIssuedCount} ${trashStrings.WARNING_ISSUED})`}</Typography>
          )}
          {trashWarning && (trashWarning.pendingChargesCount || 0) > 0 && (
            <Typography>{`${trashStrings.WARNING_CHARGES}: ${trashWarning.pendingChargesCount}`}</Typography>
          )}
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
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={handleCancelDelete} variant="contained" className="btn-secondary">
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={handleConfirmDelete} variant="contained" color="error" disabled={!trashReasonValid}>
            {commonStrings.DELETE}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  )
}

export default BookingList
