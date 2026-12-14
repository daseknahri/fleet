import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  DataGrid,
  GridColDef,
  GridPaginationModel,
  GridRowId,
  GridRenderCellParams
} from '@mui/x-data-grid'
import {
  Tooltip,
  IconButton,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  CircularProgress,
  Stack,
  TextField
} from '@mui/material'
import {
  Visibility as ViewIcon,
  Cancel as CancelIcon,
  Edit as EditIcon
} from '@mui/icons-material'
import { formatDateCasablanca, formatDateTimeCasablanca } from '@/utils/dateHelper'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import SafeImage from '@/components/SafeImage'
import * as BookingService from '@/services/BookingService'
import * as PaymentService from '@/services/PaymentService'
import * as helper from '@/utils/helper'
import { strings } from '@/lang/booking-list'
import { strings as commonStrings } from '@/lang/common'
import env from '@/config/env.config'
import BookingStatus from '@/components/BookingStatus'
import DateTimePicker from '@/components/DateTimePicker'
import Extras from '@/components/Extras'
import Progress from '@/components/Progress'

import '@/assets/css/booking-list.css'

interface BookingListProps {
  suppliers?: string[]
  statuses?: string[]
  filter?: bookcarsTypes.Filter | null
  car?: string
  user?: bookcarsTypes.User
  hideDates?: boolean
  hideCarColumn?: boolean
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
  user: bookingUser,
  hideDates,
  hideCarColumn,
  hideSupplierColumn,
  language,
  checkboxSelection,
  onLoad,
}: BookingListProps) => {
  const navigate = useNavigate()

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(env.isMobile ? env.BOOKINGS_MOBILE_PAGE_SIZE : env.BOOKINGS_PAGE_SIZE)
  const [columns, setColumns] = useState<GridColDef<bookcarsTypes.Booking>[]>([])
  const [rows, setRows] = useState<bookcarsTypes.Booking[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [fetch, setFetch] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [suppliers, setSuppliers] = useState<string[] | undefined>(bookingSuppliers)
  const [statuses, setStatuses] = useState<string[] | undefined>(bookingStatuses)
  const [filter, setFilter] = useState<bookcarsTypes.Filter | undefined | null>(bookingFilter)
  const [car, setCar] = useState<string>(bookingCar || '')
  const [paginationModel, setPaginationModel] = useState<GridPaginationModel>({
    pageSize: env.BOOKINGS_PAGE_SIZE,
    page: 0,
  })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [openCancelDialog, setOpenCancelDialog] = useState(false)
  const [cancelRequestSent, setCancelRequestSent] = useState(false)
  const [cancelRequestProcessing, setCancelRequestProcessing] = useState(false)
  const [openAmendDialog, setOpenAmendDialog] = useState(false)
  const [amendRequestSent, setAmendRequestSent] = useState(false)
  const [amendRequestProcessing, setAmendRequestProcessing] = useState(false)
  const [amendFrom, setAmendFrom] = useState<Date | undefined>()
  const [amendTo, setAmendTo] = useState<Date | undefined>()
  const [amendReason, setAmendReason] = useState('')

  useEffect(() => {
    if (!env.isMobile) {
      setPage(paginationModel.page)
      setPageSize(paginationModel.pageSize)
    }
  }, [paginationModel])

  const fetchData = async (_page: number, _user?: bookcarsTypes.User, _car?: string) => {
    try {
      setLoadError(false)
      const _pageSize = env.isMobile ? env.BOOKINGS_MOBILE_PAGE_SIZE : pageSize

      if (suppliers && statuses) {
        setLoading(true)

        const payload: bookcarsTypes.GetBookingsPayload = {
          suppliers,
          statuses,
          filter: filter || undefined,
          car: _car || car,
          user: (_user && _user._id) || undefined,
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

        for (const booking of _data.resultData) {
          booking.price = await PaymentService.convertPrice(booking.price!)
        }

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
      fetchData(page, user, bookingCar)
    }
  }, [bookingCar]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setUser(bookingUser)

    if (bookingUser) {
      fetchData(page, bookingUser, car)
    }
  }, [bookingUser]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (suppliers && statuses && user) {
      fetchData(page, user)
    }
  }, [page]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (suppliers && statuses && user) {
      if (page === 0) {
        fetchData(0, user)
      } else {
        const _paginationModel = bookcarsHelper.clone(paginationModel)
        _paginationModel.page = 0
        setPaginationModel(_paginationModel)
      }
    }
  }, [pageSize]) // eslint-disable-line react-hooks/exhaustive-deps

  const getDate = (date?: string) => formatDateCasablanca(date)

  const getColumns = (): GridColDef<bookcarsTypes.Booking>[] => {
    const _columns: GridColDef<bookcarsTypes.Booking>[] = [
      {
        field: 'from',
        headerName: commonStrings.FROM,
        flex: 1,
        minWidth: 110,
        valueGetter: (value: string) => getDate(value),
      },
      {
        field: 'to',
        headerName: commonStrings.TO,
        flex: 1,
        minWidth: 110,
        valueGetter: (value: string) => getDate(value),
      },
      {
        field: 'expireAt',
        headerName: strings.HOLD_EXPIRES,
        flex: 1,
        minWidth: 150,
        valueGetter: (value: string) => value ? `${formatDateTimeCasablanca(value)} (${commonStrings.TIMEZONE_MOROCCO})` : '—',
      },
      {
        field: 'price',
        headerName: strings.PRICE,
        flex: 1,
        minWidth: 100,
        renderCell: ({ value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => <span className="bp">{value}</span>,
        valueGetter: (value: number) => bookcarsHelper.formatPrice(value, commonStrings.CURRENCY, language as string),
      },
      {
        field: 'status',
        headerName: strings.STATUS,
        flex: 1,
        minWidth: 130,
        renderCell: ({ value }: GridRenderCellParams<bookcarsTypes.Booking, bookcarsTypes.BookingStatus>) => <BookingStatus value={value!} showIcon />,
        valueGetter: (value: string) => value,
      },
      {
        field: 'action',
        headerName: commonStrings.ACTIONS,
        sortable: false,
        disableColumnMenu: true,
        minWidth: 90,
        renderHeader: () => <span className="sr-only">{commonStrings.ACTIONS}</span>,
        renderCell: ({ row }: GridRenderCellParams<bookcarsTypes.Booking>) => {
          const cancelBooking = (e: React.MouseEvent<HTMLElement>) => {
            e.stopPropagation() // don't select this row after clicking
            setSelectedId(row._id || '')
            setOpenCancelDialog(true)
          }

          const today = new Date()
          today.setHours(0)
          today.setMinutes(0)
          today.setSeconds(0)
          today.setMilliseconds(0)

          return (
            <>
              <Tooltip title={strings.VIEW}>
                <IconButton onClick={() => navigate(`/booking?b=${row._id}`)}>
                  <ViewIcon />
                </IconButton>
              </Tooltip>
              {!row.cancelRequest
                && row.status !== bookcarsTypes.BookingStatus.Cancelled
                && new Date(row.from) >= today && (
                  <Tooltip title={strings.CANCEL}>
                    <IconButton onClick={cancelBooking}>
                      <CancelIcon />
                    </IconButton>
                  </Tooltip>
                )}
              {!row.amendRequest
                && row.amendments
                && row.status !== bookcarsTypes.BookingStatus.Cancelled
                && new Date(row.from) >= today && (
                  <Tooltip title={strings.AMEND}>
                    <IconButton onClick={(e) => {
                      e.stopPropagation()
                      setSelectedId(row._id || '')
                      setAmendFrom(new Date(row.from))
                      setAmendTo(new Date(row.to))
                      setAmendReason('')
                      setOpenAmendDialog(true)
                    }}>
                      <EditIcon />
                    </IconButton>
                  </Tooltip>
                )}
              {row.amendRequest && (
                <span title={row.amendRequestAt ? `${strings.AMEND_REQUESTED} — ${formatDateCasablanca(row.amendRequestAt)}` : strings.AMEND_REQUESTED}>{strings.AMEND_REQUESTED}</span>
              )}
              {row.cancelRequest && (
                <span title={row.cancelRequestAt ? `${strings.CANCEL_REQUESTED} — ${formatDateCasablanca(row.cancelRequestAt)}` : strings.CANCEL_REQUESTED}>{strings.CANCEL_REQUESTED}</span>
              )}
            </>
          )
        },
      },
    ]

    if (hideDates) {
      _columns.splice(0, 2)
    }

    if (!hideCarColumn) {
      _columns.unshift({
        field: 'car',
        headerName: strings.CAR,
        flex: 1,
        minWidth: 120,
        valueGetter: (value: bookcarsTypes.Car) => value?.name,
      })
    }

    if (!hideSupplierColumn) {
      _columns.unshift({
        field: 'supplier',
        headerName: commonStrings.SUPPLIER,
        flex: 1,
        minWidth: 120,
        renderCell: ({ row, value }: GridRenderCellParams<bookcarsTypes.Booking, string>) => (
          <div className="cell-supplier">
            <SafeImage src={bookcarsHelper.joinURL(env.CDN_USERS, (row.supplier as bookcarsTypes.User).avatar)} alt={value} />
          </div>
        ),
        valueGetter: (value: bookcarsTypes.User) => value?.fullName,
      })
    }

    return _columns
  }

  useEffect(() => {
    if (suppliers && statuses && user) {
      const _columns = getColumns()
      setColumns(_columns)

      if (page === 0) {
        fetchData(0, user)
      } else {
        const _paginationModel = bookcarsHelper.clone(paginationModel)
        _paginationModel.page = 0
        setPaginationModel(_paginationModel)
      }
    }
  }, [suppliers, statuses, filter]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (env.isMobile) {
      const element = document.querySelector('body')

      if (element) {
        element.onscroll = () => {
          if (fetch
            && !loading
            && window.scrollY > 0
            && window.scrollY + window.innerHeight + env.INFINITE_SCROLL_OFFSET >= document.body.scrollHeight) {
            setLoading(true)
            setPage(page + 1)
          }
        }
      }
    }
  }, [page, fetch, loading])

  const handleCloseCancelBooking = () => {
    setOpenCancelDialog(false)
    if (cancelRequestSent) {
      setTimeout(() => {
        setCancelRequestSent(false)
      }, 500)
    }
  }

  const handleConfirmCancelBooking = async () => {
    try {
      setCancelRequestProcessing(true)
      const status = await BookingService.cancel(selectedId)
      if (status === 200) {
        const row = rows.find((r) => r._id === selectedId)
        if (row) {
          row.cancelRequest = true
          row.cancelRequestAt = new Date()

          setCancelRequestSent(true)
          setRows(rows)
          setSelectedId('')
          setCancelRequestProcessing(false)
        } else {
          helper.error()
        }
      } else {
        helper.error()
        setOpenCancelDialog(false)
        setCancelRequestProcessing(false)
      }
    } catch (err) {
      helper.error(err)
      setOpenCancelDialog(false)
      setCancelRequestProcessing(false)
    }
  }

  const handleCloseAmendBooking = () => {
    setOpenAmendDialog(false)
    if (amendRequestSent) {
      setTimeout(() => {
        setAmendRequestSent(false)
      }, 500)
    }
  }

  const handleConfirmAmendBooking = async () => {
    if (!amendFrom || !amendTo || amendFrom >= amendTo || amendReason.trim().length < 3) {
      return
    }
    try {
      setAmendRequestProcessing(true)
      const status = await BookingService.requestAmend(selectedId, { from: amendFrom, to: amendTo, reason: amendReason.trim() })
      if (status === 200) {
        const row = rows.find((r) => r._id === selectedId)
        if (row) {
          row.amendRequest = true
          row.amendRequestAt = new Date()
          setAmendRequestSent(true)
          setRows(rows)
          setSelectedId('')
          setAmendRequestProcessing(false)
        } else {
          helper.error()
        }
      } else {
        helper.error()
        setOpenAmendDialog(false)
        setAmendRequestProcessing(false)
      }
    } catch (err) {
      helper.error(err)
      setOpenAmendDialog(false)
      setAmendRequestProcessing(false)
    }
  }

  const bookingDetailHeight = env.SUPPLIER_IMAGE_HEIGHT + 10

  return (
    <div className="bs-list">
      {user
        && (env.isMobile ? (
          <>
            {loading && <Progress />}

            {!loading && loadError && (
              <div className="empty-list">{strings.LOAD_ERROR_RETRY} <Button variant="outlined" onClick={() => fetchData(page, user)}>{commonStrings.RETRY}</Button></div>
            )}
            {!loading && !loadError && rows.length === 0 && (
              <div className="empty-list">{strings.EMPTY_LIST}</div>
            )}

            {rows.map((booking) => {
              const _bookingCar = booking.car as bookcarsTypes.Car
              const bookingSupplier = booking.supplier as bookcarsTypes.User
              const from = new Date(booking.from)
              const to = new Date(booking.to)
              const days = bookcarsHelper.days(from, to)

              return (
                <div key={booking._id} className="booking-details">
                  <div className={`bs bs-${booking.status.toLowerCase()}`}>
                    <span>{helper.getBookingStatus(booking.status)}</span>
                  </div>
                  <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                    <span className="booking-detail-title">{strings.CAR}</span>
                    <div className="booking-detail-value">{_bookingCar.name}</div>
                  </div>
                  <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                    <span className="booking-detail-title">{strings.DAYS}</span>
                    <div className="booking-detail-value">
                      {`${helper.getDaysShort(bookcarsHelper.days(from, to))} (${formatDateTimeCasablanca(from)} (${commonStrings.TIMEZONE_MOROCCO}) - ${formatDateTimeCasablanca(to)} (${commonStrings.TIMEZONE_MOROCCO}))`}
                    </div>
                  </div>
                  {booking.expireAt && booking.status === bookcarsTypes.BookingStatus.Pending && (
                    <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                      <span className="booking-detail-title">{strings.HOLD_EXPIRES}</span>
                      <div className="booking-detail-value">{`${formatDateTimeCasablanca(booking.expireAt)} (${commonStrings.TIMEZONE_MOROCCO})`}</div>
                    </div>
                  )}
                  <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                    <span className="booking-detail-title">{commonStrings.PICK_UP_LOCATION}</span>
                    <div className="booking-detail-value">{(booking.pickupLocation as bookcarsTypes.Location).name}</div>
                  </div>
                  <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                    <span className="booking-detail-title">{commonStrings.DROP_OFF_LOCATION}</span>
                    <div className="booking-detail-value">{(booking.dropOffLocation as bookcarsTypes.Location).name}</div>
                  </div>
                  <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                    <span className="booking-detail-title">{commonStrings.SUPPLIER}</span>
                    <div className="booking-detail-value">
                      <div className="car-supplier">
                        <SafeImage src={bookcarsHelper.joinURL(env.CDN_USERS, bookingSupplier.avatar)} alt={bookingSupplier.fullName} />
                        <span className="car-supplier-name">{bookingSupplier.fullName}</span>
                      </div>
                    </div>
                  </div>

                  {(booking.cancellation
                    || booking.amendments
                    || booking.collisionDamageWaiver
                    || booking.theftProtection
                    || booking.fullInsurance
                    || booking.additionalDriver) && (
                      <Extras
                        booking={booking}
                        days={days}
                      />
                    )}
                  <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                    <span className="booking-detail-title">{strings.COST}</span>
                    <div className="booking-detail-value booking-price">{bookcarsHelper.formatPrice(booking.price as number, commonStrings.CURRENCY, language as string)}</div>
                  </div>
                  {booking.cancelRequest && (
                    <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                      <span className="booking-detail-title">{strings.CANCEL_REQUESTED}</span>
                      <div className="booking-detail-value">{booking.cancelRequestAt ? formatDateCasablanca(booking.cancelRequestAt) : '—'}</div>
                    </div>
                  )}
                  {booking.amendRequest && (
                    <div className="booking-detail" style={{ height: bookingDetailHeight }}>
                      <span className="booking-detail-title">{strings.AMEND_REQUESTED}</span>
                      <div className="booking-detail-value">{booking.amendRequestAt ? formatDateCasablanca(booking.amendRequestAt) : '—'}</div>
                    </div>
                  )}

                  <div className="bs-buttons">
                    <Button
                      variant="contained"
                      className="btn-primary"
                      onClick={() => navigate(`/booking?b=${booking._id}`)}
                    >
                      {strings.VIEW}
                    </Button>
                    {!booking.cancelRequest
                      && booking.status !== bookcarsTypes.BookingStatus.Cancelled
                      && new Date(booking.from) > new Date() && (
                        <Button
                          variant="contained"
                          className="btn-secondary"
                          onClick={() => {
                            setSelectedId(booking._id as string)
                            setOpenCancelDialog(true)
                          }}
                        >
                          {strings.CANCEL}
                        </Button>
                      )}
                    {!booking.amendRequest
                      && booking.amendments
                      && booking.status !== bookcarsTypes.BookingStatus.Cancelled
                      && new Date(booking.from) > new Date() && (
                        <Button
                          variant="contained"
                          className="btn-secondary"
                          onClick={() => {
                            setSelectedId(booking._id as string)
                            setAmendFrom(new Date(booking.from))
                            setAmendTo(new Date(booking.to))
                            setAmendReason('')
                            setOpenAmendDialog(true)
                          }}
                        >
                          {strings.AMEND}
                        </Button>
                      )}
                  </div>
                </div>
              )
            })}
          </>
        ) : (
          <DataGrid
            className="data-grid"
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
            paginationMode="server"
            paginationModel={paginationModel}
            onPaginationModelChange={setPaginationModel}
            disableRowSelectionOnClick
          />
        ))}

      <Dialog disableEscapeKeyDown maxWidth="xs" open={openCancelDialog}>
        <DialogTitle className="dialog-header">{!cancelRequestSent && !cancelRequestProcessing && commonStrings.CONFIRM_TITLE}</DialogTitle>
        <DialogContent className="dialog-content">
          {cancelRequestProcessing ? (
            <Stack sx={{ color: '#232323' }}>
              <CircularProgress color="inherit" />
            </Stack>
          ) : cancelRequestSent ? (
            (() => {
              const row = rows.find((r) => r._id === selectedId)
              const late = row ? new Date(row.from).getTime() - Date.now() < 24 * 60 * 60 * 1000 : false
              return late ? strings.CANCEL_BOOKING_REQUEST_SENT_LATE : strings.CANCEL_BOOKING_REQUEST_SENT
            })()
          ) : (
            <>
              {strings.CANCEL_BOOKING}
              {!(rows.find((r) => r._id === selectedId)?.cancellation ?? false) && <> {strings.CANCEL_OPTION_NOTE}</>}
            </>
          )}
        </DialogContent>
        <DialogActions className="dialog-actions">
          {!cancelRequestProcessing && (
            <Button onClick={handleCloseCancelBooking} variant="outlined" color="primary" className="btn-secondary">
              {commonStrings.CLOSE}
            </Button>
          )}
          {!cancelRequestSent && !cancelRequestProcessing && (
            <Button onClick={handleConfirmCancelBooking} variant="contained" className="btn-primary">
              {commonStrings.CONFIRM}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      <Dialog disableEscapeKeyDown maxWidth="xs" open={openAmendDialog}>
        <DialogTitle className="dialog-header">{!amendRequestSent && !amendRequestProcessing && strings.AMEND_BOOKING}</DialogTitle>
        <DialogContent className="dialog-content">
          {amendRequestProcessing ? (
            <Stack sx={{ color: '#232323' }}>
              <CircularProgress color="inherit" />
            </Stack>
          ) : amendRequestSent ? (
            strings.AMEND_BOOKING_REQUEST_SENT
          ) : (
            <>
              <DateTimePicker label={commonStrings.FROM} value={amendFrom} onChange={(date) => setAmendFrom(date || undefined)} language={language} />
              <DateTimePicker label={commonStrings.TO} value={amendTo} onChange={(date) => setAmendTo(date || undefined)} language={language} />
              <TextField label={strings.AMEND_REASON} fullWidth multiline rows={2} value={amendReason} onChange={(e) => setAmendReason(e.target.value)} margin="normal" />
            </>
          )}
        </DialogContent>
        <DialogActions className="dialog-actions">
          {!amendRequestProcessing && (
            <Button onClick={handleCloseAmendBooking} variant="outlined" color="primary" className="btn-secondary">
              {commonStrings.CLOSE}
            </Button>
          )}
          {!amendRequestSent && !amendRequestProcessing && (
            <Button onClick={handleConfirmAmendBooking} variant="contained" className="btn-primary" disabled={!amendFrom || !amendTo || amendFrom >= amendTo || amendReason.trim().length < 3}>
              {commonStrings.CONFIRM}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </div>
  )
}

export default BookingList
