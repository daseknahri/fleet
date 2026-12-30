import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import {
  IconButton,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Tooltip,
  Card,
  CardContent,
  Typography,
  TextField
} from '@mui/material'
import {
  LocalGasStation as CarTypeIcon,
  Person as SeatsIcon,
  DirectionsCar as MileageIcon,
  Check as CheckIcon,
  Clear as UncheckIcon,
  Visibility as ViewIcon,
  Delete as DeleteIcon,
  Info as InfoIcon,
} from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { carImageUrls } from '@/utils/carImage'
import Const from '@/config/const'
import { strings as commonStrings } from '@/lang/common'
import { strings as helpStrings } from '@/lang/help-texts'
import { strings } from '@/lang/cars'
import { strings as trashStrings } from '@/lang/trash'
import * as helper from '@/utils/helper'
import { fleetStatusClass, fleetStatusLabel, fleetStatusOfCar } from '@/utils/fleetStatus'
import * as CarService from '@/services/CarService'
import Pager from '@/components/Pager'
import Progress from '@/components/Progress'
import { CAR_PHOTO_SLOTS, carPhotoSlotLabel } from '@/components/CarPhotoSlots'

import DoorsIcon from '@/assets/img/car-door.png'

import '@/assets/css/car-list.css'

interface CarListProps {
  suppliers?: string[]
  keyword?: string
  carSpecs?: bookcarsTypes.CarSpecs
  carType?: string[]
  gearbox?: string[]
  mileage?: string[]
  fuelPolicy?: string[],
  deposit?: number
  availability?: string[]
  // Fleet statuses (scorecard #15): one of the four derived statuses;
  // 'all' (default) means no status filter.
  fleetStatus?: bookcarsTypes.CarFleetStatus | 'all'
  reload?: boolean
  cars?: bookcarsTypes.Car[]
  user?: bookcarsTypes.User
  booking?: bookcarsTypes.Booking
  className?: string
  loading?: boolean
  hideSupplier?: boolean
  hidePrice?: boolean
  language?: string
  range?: string[]
  multimedia?: string[]
  rating?: number
  seats?: number
  onLoad?: bookcarsTypes.DataEvent<bookcarsTypes.Car>
  onDelete?: (rowCount: number) => void
}

const CarList = ({
  suppliers: carSuppliers,
  keyword: carKeyword,
  carSpecs: _carSpecs,
  carType: _carType,
  gearbox: carGearbox,
  mileage: carMileage,
  fuelPolicy: _fuelPolicy,
  deposit: carDeposit,
  availability: carAvailability,
  fleetStatus: carFleetStatus = 'all',
  reload,
  cars,
  user: carUser,
  booking,
  className,
  loading: carLoading,
  hideSupplier,
  hidePrice,
  language,
  range,
  multimedia,
  rating,
  seats,
  onLoad,
  onDelete
}: CarListProps) => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageFleet = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageFleet)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [init, setInit] = useState(true)
  const [loading, setLoading] = useState(false)
  const [fetch, setFetch] = useState(false)
  const [rows, setRows] = useState<bookcarsTypes.Car[]>([])
  const [page, setPage] = useState(1)
  const [rowCount, setRowCount] = useState(0)
  const [totalRecords, setTotalRecords] = useState(0)
  // Fleet statuses (scorecard #15): per-status counts from the server,
  // over the same filtered set as the list; zero until the first fetch.
  const [fleetStatusCounts, setFleetStatusCounts] = useState<bookcarsTypes.FleetStatusCounts>({ available: 0, rented: 0, maintenance: 0, stopped: 0 })
  const [openDeleteDialog, setOpenDeleteDialog] = useState(false)
  const [carId, setCarId] = useState('')
  const [carIndex, setCarIndex] = useState(-1)
  // GA-PAR-22: the delete dialog is now a trash dialog (reason required,
  // booking figures for the car). The checkCar info dialog is gone: a car
  // WITH bookings CAN now be trashed (trash is the retirement).
  const [trashReason, setTrashReason] = useState('')
  const [trashReasonTouched, setTrashReasonTouched] = useState(false)
  const [trashWarning, setTrashWarning] = useState<bookcarsTypes.TrashWarning | null>(null)
  const trashReasonValid = trashReason.trim().length >= 3 && trashReason.trim().length <= 1000

  useEffect(() => {
    if (env.PAGINATION_MODE === Const.PAGINATION_MODE.INFINITE_SCROLL || env.isMobile) {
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
  }, [fetch, loading, page])

  const fetchData = async (
    _page: number,
    suppliers?: string[],
    keyword?: string,
    carSpecs?: bookcarsTypes.CarSpecs,
    __carType?: string[],
    gearbox?: string[],
    mileage?: string[],
    fuelPolicy?: string[],
    deposit?: number,
    availability?: string[],
    fleetStatus?: bookcarsTypes.CarFleetStatus | 'all',
    _range?: string[],
    _multimedia?: string[],
    _rating?: number,
    _seats?: number,
  ) => {
    try {
      setLoading(true)

      const payload: bookcarsTypes.GetCarsPayload = {
        suppliers: suppliers ?? [],
        carSpecs,
        carType: __carType,
        gearbox,
        mileage,
        fuelPolicy,
        deposit,
        availability,
        // Fleet statuses (scorecard #15): 'all' sends no filter.
        fleetStatus: fleetStatus === 'all' ? undefined : fleetStatus,
        ranges: _range,
        multimedia: _multimedia,
        rating: _rating,
        seats: _seats,
      }
      const data = await CarService.getCars(keyword || '', payload, _page, env.CARS_PAGE_SIZE)

      const _data = data && data.length > 0 ? data[0] : { pageInfo: { totalRecord: 0 }, resultData: [], fleetStatusCounts: undefined }
      if (!_data) {
        helper.error()
        return
      }
      const _totalRecords = Array.isArray(_data.pageInfo) && _data.pageInfo.length > 0 ? _data.pageInfo[0].totalRecords : 0
      // Fleet statuses (scorecard #15): per-status counts over the same
      // filtered set as the list; zero when the server sends none.
      setFleetStatusCounts(_data.fleetStatusCounts || { available: 0, rented: 0, maintenance: 0, stopped: 0 })

      let _rows: bookcarsTypes.Car[] = []
      if (env.PAGINATION_MODE === Const.PAGINATION_MODE.INFINITE_SCROLL || env.isMobile) {
        _rows = _page === 1 ? _data.resultData : [...rows, ..._data.resultData]
      } else {
        _rows = _data.resultData
      }

      setRows(_rows)
      setRowCount((_page - 1) * env.CARS_PAGE_SIZE + _rows.length)
      setTotalRecords(_totalRecords)
      setFetch(_data.resultData.length > 0)

      if (((env.PAGINATION_MODE === Const.PAGINATION_MODE.INFINITE_SCROLL || env.isMobile) && _page === 1) || (env.PAGINATION_MODE === Const.PAGINATION_MODE.CLASSIC && !env.isMobile)) {
        window.scrollTo(0, 0)
      }

      if (onLoad) {
        onLoad({ rows: _data.resultData, rowCount: _totalRecords })
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setLoading(false)
      setInit(false)
    }
  }

  useEffect(() => {
    if (carSuppliers) {
      if (carSuppliers.length > 0) {
        fetchData(
          page,
          carSuppliers,
          carKeyword,
          _carSpecs,
          _carType,
          carGearbox,
          carMileage,
          _fuelPolicy,
          carDeposit || 0,
          carAvailability,
          carFleetStatus,
          range,
          multimedia,
          rating,
          seats
        )
      } else {
        setRows([])
        setRowCount(0)
        setFetch(false)
        if (onLoad) {
          onLoad({ rows: [], rowCount: 0 })
        }
        setInit(false)
      }
    }
  }, [page, carSuppliers, carKeyword, _carSpecs, _carType, carGearbox, carMileage, _fuelPolicy, carDeposit, carAvailability, carFleetStatus, range, multimedia, rating, seats]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (cars) {
      setRows(cars)
      setRowCount(cars.length)
      setFetch(false)
      if (onLoad) {
        onLoad({ rows: cars, rowCount: cars.length })
      }
      // setLoading(false)
    }
  }, [cars]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPage(1)
  }, [
    carSuppliers,
    carKeyword,
    _carSpecs,
    _carType,
    carGearbox,
    carMileage,
    _fuelPolicy,
    carDeposit,
    carAvailability,
    range,
    multimedia,
    rating,
    seats,
  ])

  useEffect(() => {
    if (reload) {
      setPage(1)
      fetchData(
        1,
        carSuppliers,
        carKeyword,
        _carSpecs,
        _carType,
        carGearbox,
        carMileage,
        _fuelPolicy,
        carDeposit,
        carAvailability,
        carFleetStatus,
        range,
        multimedia,
        rating,
        seats,
      )
    }
  }, [reload, carSuppliers, carKeyword, _carSpecs, _carType, carGearbox, carMileage, _fuelPolicy, carDeposit, carAvailability, carFleetStatus, range, multimedia, rating, seats,]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setUser(carUser)
  }, [carUser])

  const handleDelete = async (e: React.MouseEvent<HTMLElement>) => {
    // GA-PAR-22: no checkCar gate any more — a car with bookings can be
    // trashed. Opens the trash dialog and fetches the live §5.7 figures.
    const _carId = e.currentTarget.getAttribute('data-id') as string
    const _carIndex = Number(e.currentTarget.getAttribute('data-index') as string)

    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
    setOpenDeleteDialog(true)
    setCarId(_carId)
    setCarIndex(_carIndex)
    try {
      setTrashWarning(await CarService.getCarTrashWarning(_carId))
    } catch (err) {
      // advisory only
    }
  }

  const handleConfirmDelete = async () => {
    // GA-PAR-22: delete now means trash — reason is required.
    if (!trashReasonValid) {
      setTrashReasonTouched(true)
      return
    }
    try {
      if (carId !== '' && carIndex > -1) {
        setOpenDeleteDialog(false)

        const status = await CarService.trashCar(carId, trashReason.trim())

        if (status === 200) {
          const _rowCount = rowCount - 1
          rows.splice(carIndex, 1)
          setRows(rows)
          setRowCount(_rowCount)
          setTotalRecords(totalRecords - 1)
          setCarId('')
          setCarIndex(-1)
          if (onDelete) {
            onDelete(_rowCount)
          }
          setLoading(false)
        } else {
          helper.error()
          setCarId('')
          setCarIndex(-1)
          setLoading(false)
        }
      } else {
        helper.error()
        setCarId('')
        setCarIndex(-1)
        setOpenDeleteDialog(false)
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const handleCancelDelete = () => {
    setOpenDeleteDialog(false)
    setCarId('')
    setTrashReason('')
    setTrashReasonTouched(false)
    setTrashWarning(null)
  }

  const getExtraIcon = (option: string, extra: number) => {
    let available = false
    if (booking) {
      if (option === 'cancellation' && booking.cancellation && extra > 0) {
        available = true
      }
      if (option === 'amendments' && booking.amendments && extra > 0) {
        available = true
      }
      if (option === 'collisionDamageWaiver' && booking.collisionDamageWaiver && extra > 0) {
        available = true
      }
      if (option === 'theftProtection' && booking.theftProtection && extra > 0) {
        available = true
      }
      if (option === 'fullInsurance' && booking.fullInsurance && extra > 0) {
        available = true
      }
      if (option === 'additionalDriver' && booking.additionalDriver && extra > 0) {
        available = true
      }
    }

    return extra === -1
      ? <UncheckIcon className="unavailable" />
      : extra === 0 || available
        ? <CheckIcon className="available" />
        : <InfoIcon className="extra-info" />
  }

  const admin = helper.admin(user)
  const fr = bookcarsHelper.isFrench(language)

  return (
    (user && (
      <>
        <section className={`${className ? `${className} ` : ''}car-list`}>
          {/* Fleet statuses (scorecard #15): per-status counts over the
              same filtered set as the list — display only, never
              hard-coded; zero until the first fetch resolves. */}
          <div className="fleet-status-counts">
            <span>{`${strings.AVAILABLE}: ${fleetStatusCounts.available}`}</span>
            <span>{`${strings.FLEET_STATUS_RENTED}: ${fleetStatusCounts.rented}`}</span>
            <span>{`${strings.FLEET_STATUS_MAINTENANCE}: ${fleetStatusCounts.maintenance}`}</span>
            <span>{`${strings.FLEET_STATUS_STOPPED}: ${fleetStatusCounts.stopped}`}</span>
          </div>
          {rows.length === 0
            ? !init
            && !loading
            && !carLoading
            && (
              <Card variant="outlined" className="empty-list">
                <CardContent>
                  <Typography color="textSecondary">{strings.EMPTY_LIST}</Typography>
                  {canManageFleet && !booking && (
                    <Button variant="contained" className="empty-list-cta" onClick={() => navigate('/create-car')}>
                      {strings.NEW_CAR}
                    </Button>
                  )}
                </CardContent>
              </Card>
            )
            : rows.map((car, index) => {
              const edit = admin || car.supplier?._id === user._id
              // Fleet statuses (scorecard #15): derived display status of
              // the row (server value wins; the fallback never claims
              // `rented` from the client).
              const fleetStatus = fleetStatusOfCar(car)
              // Exact-copy card grammar (29 Dec 2026): title + one status
              // chip, plate, label/value pairs, the 4 labelled angle
              // photos when they exist, big daily price, ONE contained
              // primary (Edit) + view/trash icons. Marketplace rows
              // (rating, trips, CO2, supplier badge, extras price list)
              // are gone from the operator list; the extras list only
              // survives inside a booking, where those prices decide.
              const angleSlots = CAR_PHOTO_SLOTS.filter((slot) => car.imageSlots?.[slot])
              return (
                <article key={car._id} className="car-card">
                  <div className="car">
                    <img src={carImageUrls(env.CDN_CARS, car.image)?.src} srcSet={carImageUrls(env.CDN_CARS, car.image)?.srcSet} sizes="(max-width: 960px) 100vw, 640px" alt={car.name?.trim() ? car.name : strings.UNNAMED_CAR} className="car-img" />
                    {angleSlots.length > 0 && (
                      <div className="car-angles">
                        {angleSlots.map((slot) => (
                          <figure key={slot} className="car-angle">
                            <img src={bookcarsHelper.joinURL(env.CDN_CARS, car.imageSlots?.[slot] as string) || undefined} alt={carPhotoSlotLabel(slot)} />
                            <figcaption>{carPhotoSlotLabel(slot)}</figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="car-info">
                    <div className="car-info-header">
                      <div className="name"><h2>{car.name?.trim() ? car.name : strings.UNNAMED_CAR}</h2></div>
                      {edit && fleetStatus && (
                        <span className={`car-status-chip ${fleetStatusClass(fleetStatus)}`}>{fleetStatusLabel(fleetStatus)}</span>
                      )}
                      {edit && !fleetStatus && (
                        <span className={`car-status-chip ${car.available ? 'car-available' : 'car-unavailable'}`}>
                          {car.available ? strings.AVAILABLE : strings.UNAVAILABLE}
                        </span>
                      )}
                    </div>
                    {car.licensePlate && <div className="license-plate">{car.licensePlate}</div>}
                    <dl className="car-pairs">
                      {car.type !== bookcarsTypes.CarType.Unknown && (
                        <div className="car-pair">
                          <dt>{strings.ENGINE}</dt>
                          <dd>{helper.getCarTypeShort(car.type)}</dd>
                        </div>
                      )}
                      <div className="car-pair">
                        <dt>{strings.GEARBOX}</dt>
                        <dd>{helper.getGearboxTypeShort(car.gearbox)}</dd>
                      </div>
                      {car.seats > 0 && (
                        <div className="car-pair">
                          <dt><SeatsIcon fontSize="small" /></dt>
                          <dd>{car.seats}</dd>
                        </div>
                      )}
                      {car.doors > 0 && (
                        <div className="car-pair">
                          <dt><img src={DoorsIcon} alt="" className="car-doors" /></dt>
                          <dd>{car.doors}</dd>
                        </div>
                      )}
                      <div className="car-pair">
                        <dt>{strings.DEPOSIT}</dt>
                        <dd>{bookcarsHelper.formatPrice(car.deposit, commonStrings.CURRENCY, language as string)}</dd>
                      </div>
                      {!hideSupplier && car.supplier?.fullName && (
                        <div className="car-pair">
                          <dt>{strings.AGENCY}</dt>
                          <dd>{car.supplierMissing ? strings.SUPPLIER_MISSING : car.supplier.fullName}</dd>
                        </div>
                      )}
                    </dl>
                    {edit && car.garage && (
                      <p className="car-warning">
                        {car.garage.garageName ? `${strings.GARAGE_AT_GARAGE} — ${car.garage.garageName}` : strings.GARAGE_AT_GARAGE}{' — '}{helpStrings.GARAGE_CAR_WARNING}
                      </p>
                    )}
                    {edit && car.blockOnPay === false && (
                      <p className="car-warning">{strings.BLOCK_ON_PAY_OFF}</p>
                    )}
                    {booking && (
                      <ul className="extras-list">
                        {car.mileage !== 0 && (
                          <li className="mileage">
                            <div className="car-info-list-item">
                              <MileageIcon />
                              <span className="car-info-list-text">{`${strings.MILEAGE}${fr ? ' : ' : ': '}${helper.getMileage(car.mileage, language as string)}`}</span>
                            </div>
                          </li>
                        )}
                        <li className="fuel-policy">
                          <div className="car-info-list-item">
                            <CarTypeIcon />
                            <span className="car-info-list-text">{`${strings.FUEL_POLICY}${fr ? ' : ' : ': '}${helper.getFuelPolicy(car.fuelPolicy)}`}</span>
                          </div>
                        </li>
                        {car.cancellation > -1 && (
                          <li><div className="car-info-list-item">{getExtraIcon('cancellation', car.cancellation)}<span className="car-info-list-text">{helper.getCancellation(car.cancellation, language as string)}</span></div></li>
                        )}
                        {car.amendments > -1 && (
                          <li><div className="car-info-list-item">{getExtraIcon('amendments', car.amendments)}<span className="car-info-list-text">{helper.getAmendments(car.amendments, language as string)}</span></div></li>
                        )}
                        {car.theftProtection > -1 && (
                          <li><div className="car-info-list-item">{getExtraIcon('theftProtection', car.theftProtection)}<span className="car-info-list-text">{helper.getTheftProtection(car.theftProtection, language as string)}</span></div></li>
                        )}
                        {car.collisionDamageWaiver > -1 && (
                          <li><div className="car-info-list-item">{getExtraIcon('collisionDamageWaiver', car.collisionDamageWaiver)}<span className="car-info-list-text">{helper.getCollisionDamageWaiver(car.collisionDamageWaiver, language as string)}</span></div></li>
                        )}
                        {car.fullInsurance > -1 && (
                          <li><div className="car-info-list-item">{getExtraIcon('fullInsurance', car.fullInsurance)}<span className="car-info-list-text">{helper.getFullInsurance(car.fullInsurance, language as string)}</span></div></li>
                        )}
                        {car.additionalDriver > -1 && (
                          <li><div className="car-info-list-item">{getExtraIcon('additionalDriver', car.additionalDriver)}<span className="car-info-list-text">{helper.getAdditionalDriver(car.additionalDriver, language as string)}</span></div></li>
                        )}
                      </ul>
                    )}
                    <div className="car-card-foot">
                      {!hidePrice && <div className="price">{`${bookcarsHelper.formatPrice(car.dailyPrice, commonStrings.CURRENCY, language as string)}${commonStrings.DAILY}`}</div>}
                      <div className="action">
                        {edit && (
                          <>
                            {canManageFleet ? (
                              <Button variant="contained" size="small" sx={{ minHeight: 44 }} onClick={() => navigate(`/update-car?cr=${car._id}`)}>
                                {commonStrings.UPDATE}
                              </Button>
                            ) : (
                              <Button variant="contained" size="small" sx={{ minHeight: 44 }} onClick={() => navigate(`/car?cr=${car._id}`)}>
                                {strings.VIEW_CAR}
                              </Button>
                            )}
                            {canManageFleet && (
                              <>
                                <Tooltip title={strings.VIEW_CAR}>
                                  <IconButton aria-label={strings.VIEW_CAR} onClick={() => navigate(`/car?cr=${car._id}`)}>
                                    <ViewIcon />
                                  </IconButton>
                                </Tooltip>
                                <Tooltip title={commonStrings.DELETE}>
                                  <IconButton aria-label={commonStrings.DELETE} data-id={car._id} data-index={index} onClick={handleDelete}>
                                    <DeleteIcon />
                                  </IconButton>
                                </Tooltip>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              )
            })}

          {loading && <Progress />}

          <Dialog disableEscapeKeyDown maxWidth="xs" open={openDeleteDialog}>
            <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
            <DialogContent>
              {trashStrings.TRASH_CAR}
              {trashWarning && (trashWarning.bookingsCount || 0) > 0 && (
                <Typography>{`${trashStrings.WARNING_BOOKINGS}: ${trashWarning.liveBookingsCount} ${trashStrings.WARNING_LIVE}, ${trashWarning.trashedBookingsCount} ${trashStrings.WARNING_TRASHED}`}</Typography>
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
        </section>
        {env.PAGINATION_MODE === Const.PAGINATION_MODE.CLASSIC && !env.isMobile && (
          <Pager
            page={page}
            pageSize={env.CARS_PAGE_SIZE}
            rowCount={rowCount}
            totalRecords={totalRecords}
            onNext={() => setPage(page + 1)}
            onPrevious={() => setPage(page - 1)}
          />
        )}
      </>
    )) || <></>
  )
}

export default CarList
