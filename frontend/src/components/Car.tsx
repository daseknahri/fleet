import React, { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Button,
  Skeleton,
  Tooltip,
} from '@mui/material'
import {
  LocalGasStation as CarTypeIcon,
  AccountTree as GearboxIcon,
  Person as SeatsIcon,
  AcUnit as AirconIcon,
  DirectionsCar as MileageIcon,
  Check as CheckIcon,
  Clear as UncheckIcon,
  Info as InfoIcon,
  LocationOn as LocationIcon,
} from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import SafeImage from '@/components/SafeImage'
import { carImageUrls } from '@/utils/carImage'
import SupplierLogo from '@/components/SupplierLogo'
import env from '@/config/env.config'
import * as helper from '@/utils/helper'
import { buildCheckoutSearch } from '@/utils/checkoutState'
import { carPagePath } from '@/utils/routeMetaCore'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/cars'
import { strings as checkoutStrings } from '@/lang/checkout'
import Badge from '@/components/Badge'
import Error from '@/components/Error'
import * as UserService from '@/services/UserService'
import * as PaymentService from '@/services/PaymentService'
import * as CarService from '@/services/CarService'

import DoorsIcon from '@/assets/img/car-door.png'
import DistanceIcon from '@/assets/img/distance-icon.png'
import RatingIcon from '@/assets/img/rating-icon.png'
import CO2MinIcon from '@/assets/img/co2-min-icon.png'
import CO2MiddleIcon from '@/assets/img/co2-middle-icon.png'
import CO2MaxIcon from '@/assets/img/co2-max-icon.png'

import '@/assets/css/car.css'

interface CarProps {
  car: bookcarsTypes.Car
  booking?: bookcarsTypes.Booking
  pickupLocation?: string
  dropOffLocation?: string
  from: Date
  to: Date
  pickupLocationName?: string
  distance?: string
  hideSupplier?: boolean
  sizeAuto?: boolean
  hidePrice?: boolean
}

const Car = ({
  car,
  booking,
  pickupLocation,
  dropOffLocation,
  from,
  to,
  pickupLocationName,
  distance,
  hideSupplier,
  sizeAuto,
  hidePrice,
}: CarProps) => {
  const navigate = useNavigate()

  const [language, setLanguage] = useState('')
  const [days, setDays] = useState(0)
  const [totalPrice, setTotalPrice] = useState(0)
  // R13-CX-01 — the converted one-way fee for this card (0 for a
  // same-location search); kept separate from totalPrice so the
  // per-day figure stays rent-only, like checkout.
  const [oneWayFee, setOneWayFee] = useState(0)
  const [deposit, setDeposit] = useState(0)
  const [cancellation, setCancellation] = useState('')
  const [amendments, setAmendments] = useState('')
  const [theftProtection, setTheftProtection] = useState('')
  const [collisionDamageWaiver, setCollisionDamageWaiver] = useState('')
  const [fullInsurance, setFullInsurance] = useState('')
  const [additionalDriver, setAdditionalDriver] = useState('')
  const [loading, setLoading] = useState(true)
  const [conversionFallback, setConversionFallback] = useState(false)
  const [priceError, setPriceError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  // R9-61 - upcoming reserved periods for this car (the list below
  // the extras). The search dates are picked before the car, so the
  // card list - not a greyed picker - is the honest surface here.
  const [reservedPeriods, setReservedPeriods] = useState<bookcarsTypes.CarReservedPeriod[]>([])

  // R13-CX-01 — the fee applies only when the search's drop-off
  // differs from pickup. Both ids must be present: a card rendered
  // without locations (no search context) never adds the fee.
  const isOneWay = !!pickupLocation && !!dropOffLocation && pickupLocation !== dropOffLocation

  const handleRetry = () => {
    // R2-A14 - the option/price fetches live in effects; a retryKey bump
    // re-runs init() + fetchPrice() + fetchDeposit().
    setPriceError(false)
    setConversionFallback(false)
    setLoading(true)
    setRetryKey((k) => k + 1)
  }

  useEffect(() => {
    setLanguage(UserService.getLanguage())
  }, [])

  useEffect(() => {
    const fetchPrice = async () => {
      if (from && to) {
        try {
          const _totalPrice = await PaymentService.convertPrice(bookcarsHelper.calculateTotalPrice(car, from as Date, to as Date, car.supplier.priceChangeRate || 0))
          // R13-CX-01 — the agency fee, converted like the rent, added
          // only for a one-way search; 0 otherwise.
          const _oneWayFee = isOneWay && car.oneWayFee ? await PaymentService.convertPrice(car.oneWayFee) : 0
          setOneWayFee(_oneWayFee)
          setTotalPrice(_totalPrice + _oneWayFee)
        } catch {
          // R2-A14 - FX down: show the base-currency price with a notice
          // instead of a skeleton forever. The raw total is in BASE_CURRENCY.
          const _oneWayFee = isOneWay ? (car.oneWayFee || 0) : 0
          setOneWayFee(_oneWayFee)
          setTotalPrice(bookcarsHelper.calculateTotalPrice(car, from as Date, to as Date, car.supplier.priceChangeRate || 0) + _oneWayFee)
          setConversionFallback(true)
        }
        setDays(bookcarsHelper.days(from, to))
      }
    }

    fetchPrice()
  }, [from, to, pickupLocation, dropOffLocation, retryKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const fetchDeposit = async () => {
      if (car.deposit > 0) {
        try {
          const _deposit = await PaymentService.convertPrice(car.deposit)
          // R2-A08 - same markup as checkout (Checkout.tsx onLoad): the card
          // must quote the deposit the customer will actually owe at pickup.
          setDeposit(_deposit + _deposit * ((car.supplier.priceChangeRate || 0) / 100))
        } catch {
          // R2-A14 - FX down: raw deposit + the R2-A08 markup, with a notice.
          setDeposit(car.deposit + car.deposit * ((car.supplier.priceChangeRate || 0) / 100))
          setConversionFallback(true)
        }
      } else {
        setDeposit(0)
      }
    }

    fetchDeposit()
  }, [car.deposit, retryKey])

  useEffect(() => {
    let cancelled = false
    CarService.getReservedPeriods(car._id)
      .then((periods) => {
        if (!cancelled) {
          setReservedPeriods(periods)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReservedPeriods([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [car._id])

  useEffect(() => {
    const init = async () => {
      const priceChangeRate = car.supplier.priceChangeRate || 0
      try {
        const _cancellation = (car.cancellation > -1 && (await helper.getCancellation(car.cancellation, language, priceChangeRate))) || ''
        const _amendments = (car.amendments > -1 && (await helper.getAmendments(car.amendments, language, priceChangeRate))) || ''
        const _theftProtection = (car.theftProtection > -1 && (await helper.getTheftProtection(car.theftProtection, language, priceChangeRate))) || ''
        const _collisionDamageWaiver = (car.collisionDamageWaiver > -1 && (await helper.getCollisionDamageWaiver(car.collisionDamageWaiver, language, priceChangeRate))) || ''
        const _fullInsurance = (car.fullInsurance > -1 && (await helper.getFullInsurance(car.fullInsurance, language, priceChangeRate))) || ''
        const _additionalDriver = (car.additionalDriver > -1 && (await helper.getAdditionalDriver(car.additionalDriver, language, priceChangeRate))) || ''

        setCancellation(_cancellation)
        setAmendments(_amendments)
        setTheftProtection(_theftProtection)
        setCollisionDamageWaiver(_collisionDamageWaiver)
        setFullInsurance(_fullInsurance)
        setAdditionalDriver(_additionalDriver)
      } catch {
        // R2-A14 - the option strings cannot fall back (the helpers do the
        // conversion internally): show error + Retry instead of a skeleton.
        setPriceError(true)
        setLoading(false)
        return
      }
      setLoading(false)

      if (!hidePrice) {
        let _totalPrice = await PaymentService.convertPrice(bookcarsHelper.calculateTotalPrice(car, from as Date, to as Date, car.supplier.priceChangeRate || 0))
        // R13-CX-01 — same one-way fee as fetchPrice above; the
        // conversion falls back to the raw base-currency fee so a
        // transient FX failure cannot blank the card price here.
        let _oneWayFee = 0
        if (isOneWay && car.oneWayFee) {
          try {
            _oneWayFee = await PaymentService.convertPrice(car.oneWayFee)
          } catch {
            _oneWayFee = car.oneWayFee
          }
        }
        setOneWayFee(_oneWayFee)
        setTotalPrice(_totalPrice + _oneWayFee)
      }
    }

    init()
  }, [hidePrice, pickupLocation, dropOffLocation, retryKey]) // eslint-disable-line react-hooks/exhaustive-deps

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

  // R2-A14 - the option fetches failed: error + Retry, not a skeleton.
  if (priceError) {
    return (
      <div className="car-container">
        <article>
          <div style={{ width: '100%' }}>
            <Error message={strings.CARS_LOAD_ERROR} />
            <Button variant="outlined" onClick={handleRetry}>{commonStrings.RETRY}</Button>
          </div>
        </article>
      </div>
    )
  }

  // B-F-30: same-height skeleton instead of a blank pop-in while the
  // per-card price/extras fetch resolves.
  if (loading || !language || (!hidePrice && (!days || !totalPrice))) {
    return (
      <div className="car-container">
        <article>
          <div style={{ width: '100%' }}>
            <Skeleton variant="rectangular" width="100%" height={180} />
            <Skeleton variant="text" width="60%" height={32} sx={{ marginTop: 1 }} />
            <Skeleton variant="text" width="90%" />
            <Skeleton variant="text" width="75%" />
          </div>
        </article>
      </div>
    )
  }
  // console.log('car')

  const fr = language === 'fr'

  return (
    <div key={car._id} className="car-container">
      {pickupLocationName && (
        <div className="car-header">
          <div className="location">
            <LocationIcon />
            <span className="location-name">{pickupLocationName}</span>
          </div>
          {distance && (
            <div className="distance">
              <img alt={strings.DISTANCE} src={DistanceIcon} />
              <Badge backgroundColor="#D8EDF9" color="#000" text={`${distance} ${strings.FROM_YOU}`} />
            </div>
          )}
        </div>
      )}
      <article>
        <div className="car">
          {(() => {
            // R33: bounded WebP derivatives + srcset; the original
            // is private (fallback only for pre-backfill legacy rows).
            const urls = carImageUrls(env.CDN_CARS, car.image)
            return (
              <SafeImage
                src={urls?.src}
                srcSet={urls?.srcSet}
                sizes="(max-width: 960px) 100vw, 640px"
                fallbackSrc={urls?.originalUrl}
                alt={car.name}
                className="car-img"
              />
            )
          })()}
          <div className="car-row">
            {!hideSupplier && (
              <div className="car-supplier" style={sizeAuto ? { bottom: 10 } : {}} title={car.supplier.fullName}>
                <span className="car-supplier-logo">
                  <SupplierLogo name={car.supplier.fullName} avatar={car.supplier.avatar} />
                </span>
                <span className="car-supplier-info">{car.supplier.fullName}</span>
              </div>
            )}
            <div className="car-footer">
              <div className="rating">
                {car.ratingCount && car.ratingCount > 0 && typeof car.rating === 'number' && Number.isFinite(car.rating) && car.rating >= 1 && (
                  <>
                    <span className="value">{car.rating.toFixed(1)}</span>
                    <img alt={strings.RATING} src={RatingIcon} />
                    <span className="trips">{`(${car.ratingCount} ${strings.REVIEWS})`}</span>
                  </>
                )}
                {car.trips >= 10 && <span className="trips">{`(${car.trips} ${strings.TRIPS})`}</span>}
              </div>
              {!!car.co2 && car.co2 > 0 && (
                <div className="co2">
                  <img
                    alt={strings.CO2}
                    src={
                      car.co2 <= 90
                        ? CO2MinIcon
                        : car.co2 <= 110
                          ? CO2MiddleIcon
                          : CO2MaxIcon
                    }
                  />
                  <span>{strings.CO2}</span>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="car-info">
          <div className="car-info-header">
            {/* R35 (gap-hunt #4): the car name opens the shareable
                per-car page (/<lang>/car/<id>). */}
            <div className="name">
              <Link to={carPagePath(car._id, language)} aria-label={`${strings.VIEW_CAR}: ${car.name}`}>{car.name}</Link>
            </div>
            {!hidePrice && (
              <div className="price">
                <span className="price-days">{helper.getDays(days)}</span>
                <span className="price-main">{bookcarsHelper.formatPrice(totalPrice, commonStrings.CURRENCY, language)}</span>
                <span className="price-day">
                  <span>{`${strings.PRICE_PER_DAY} `}</span>
                  <span className="price-day-value">{bookcarsHelper.formatPrice((totalPrice - oneWayFee) / days, commonStrings.CURRENCY, language)}</span>
                </span>
                {isOneWay && oneWayFee > 0 && (
                  <span className="price-day">{`${checkoutStrings.ONE_WAY_FEE}: ${bookcarsHelper.formatPrice(oneWayFee, commonStrings.CURRENCY, language)}`}</span>
                )}
                {deposit > 0 && (
                  <span className="price-day price-deposit">{`${strings.DEPOSIT}: ${bookcarsHelper.formatPrice(deposit, commonStrings.CURRENCY, language)}`}</span>
                )}
                {
                  car.comingSoon ? (
                    <span className="coming-soon">{strings.COMING_SOON}</span>
                  ) : car.fullyBooked ? (
                    <span className="fully-booked">{strings.FULLY_BOOKED}</span>
                  ) : null
                }
                  {conversionFallback && (
                    <div className="price-conversion-fallback">{strings.PRICES_IN_BASE_CURRENCY}</div>
                  )}
              </div>
            )}
          </div>

          {!!(car.year || car.licensePlate) && (
            <div className="car-identity">
              {[car.year, car.licensePlate].filter(Boolean).join(' · ')}
            </div>
          )}

          <ul className="car-info-list">
            {car.type !== bookcarsTypes.CarType.Unknown && (
              <li className="car-type">
                <Tooltip title={helper.getCarTypeTooltip(car.type)} placement="top" enterTouchDelay={0}>
                  <div className="car-info-list-item">
                    <CarTypeIcon />
                    <span className="car-info-list-text">{helper.getCarType(car.type)}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            <li className="gearbox">
              <Tooltip title={helper.getGearboxTooltip(car.gearbox)} placement="top" enterTouchDelay={0}>
                <div className="car-info-list-item">
                  <GearboxIcon />
                  <span className="car-info-list-text">{helper.getGearboxType(car.gearbox)}</span>
                </div>
              </Tooltip>
            </li>
            {car.seats > 0 && (
              <li className="seats">
                <Tooltip title={helper.getSeatsTooltip(car.seats)} placement="top" enterTouchDelay={0}>
                  <div className="car-info-list-item">
                    <SeatsIcon />
                    <span className="car-info-list-text">{`${car.seats} ${strings.SEATS}`}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.doors > 0 && (
              <li className="doors">
                <Tooltip title={helper.getDoorsTooltip(car.doors)} placement="top" enterTouchDelay={0}>
                  <div className="car-info-list-item">
                    <img src={DoorsIcon} alt="" className="car-doors" />
                    <span className="car-info-list-text">{`${car.doors} ${strings.DOORS}`}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {!!car.aircon && (
              <li className="aircon">
                <Tooltip title={strings.AIRCON_TOOLTIP} placement="top" enterTouchDelay={0}>
                  <div className="car-info-list-item" role="img">
                    <AirconIcon />
                    <span className="car-info-list-text">{strings.AIRCON_SHORT}</span>
                  </div>
                </Tooltip>
              </li>
            )}
          </ul>
          {/* <Accordion className="accordion">
            <AccordionSummary className="accordion-summary" expandIcon={<ExpandMoreIcon />}>{strings.DETAILS}</AccordionSummary>
            <AccordionDetails> */}
          <ul className="extras-list">
            {car.mileage !== 0 && (
              <li className="mileage">
                <Tooltip title={helper.getMileageTooltip(car.mileage, language)} placement="left">
                  <div className="car-info-list-item">
                    <MileageIcon />
                    <span className="car-info-list-text">{`${strings.MILEAGE}${fr ? ' : ' : ': '}${helper.getMileage(car.mileage, language)}`}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            <li className="fuel-policy">
              <Tooltip title={helper.getFuelPolicyTooltip(car.fuelPolicy)} placement="left">
                <div className="car-info-list-item">
                  <CarTypeIcon />
                  <span className="car-info-list-text">{`${strings.FUEL_POLICY}${fr ? ' : ' : ': '}${helper.getFuelPolicy(car.fuelPolicy)}`}</span>
                </div>
              </Tooltip>
            </li>
            {car.cancellation > -1 && (
              <li className="cancellation-policy">
                <div className="car-info-list-item">
                  <CheckIcon className="available" />
                  <span className="car-info-list-text">{strings.CANCELLATION_POLICY}</span>
                </div>
              </li>
            )}
            {car.cancellation > -1 && (
              <li>
                <Tooltip title={booking ? '' : car.cancellation > -1 ? strings.CANCELLATION_TOOLTIP : cancellation} placement="left">
                  <div className="car-info-list-item">
                    {getExtraIcon('cancellation', car.cancellation)}
                    <span className="car-info-list-text">{cancellation}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.amendments > -1 && (
              <li>
                <Tooltip title={booking ? '' : car.amendments > -1 ? strings.AMENDMENTS_TOOLTIP : amendments} placement="left">
                  <div className="car-info-list-item">
                    {getExtraIcon('amendments', car.amendments)}
                    <span className="car-info-list-text">{amendments}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.theftProtection > -1 && (
              <li>
                <Tooltip title={booking ? '' : car.theftProtection > -1 ? strings.THEFT_PROTECTION_TOOLTIP : theftProtection} placement="left">
                  <div className="car-info-list-item">
                    {getExtraIcon('theftProtection', car.theftProtection)}
                    <span className="car-info-list-text">{theftProtection}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.collisionDamageWaiver > -1 && (
              <li>
                <Tooltip
                  title={booking ? '' : car.collisionDamageWaiver > -1 ? strings.COLLISION_DAMAGE_WAVER_TOOLTIP : collisionDamageWaiver}
                  placement="left"
                >
                  <div className="car-info-list-item">
                    {getExtraIcon('collisionDamageWaiver', car.collisionDamageWaiver)}
                    <span className="car-info-list-text">{collisionDamageWaiver}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.fullInsurance > -1 && (
              <li>
                <Tooltip title={booking ? '' : car.fullInsurance > -1 ? strings.FULL_INSURANCE_TOOLTIP : fullInsurance} placement="left">
                  <div className="car-info-list-item">
                    {getExtraIcon('fullInsurance', car.fullInsurance)}
                    <span className="car-info-list-text">{fullInsurance}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.additionalDriver > -1 && (
              <li>
                <Tooltip title={booking ? '' : additionalDriver} placement="left">
                  <div className="car-info-list-item">
                    {getExtraIcon('additionalDriver', car.additionalDriver)}
                    <span className="car-info-list-text">{additionalDriver}</span>
                  </div>
                </Tooltip>
              </li>
            )}
            {car.deposit > 0 && (
              <li>
                <div className="car-info-list-item">
                  <InfoIcon className="extra-info" />
                  <span className="car-info-list-text">{`${strings.DEPOSIT}: ${bookcarsHelper.formatPrice(deposit, commonStrings.CURRENCY, language)}`}</span>
                </div>
              </li>
            )}
          </ul>
          {/* </AccordionDetails>
          </Accordion> */}

          {reservedPeriods.length > 0 && (
            <div className="reserved-periods">
              <div className="reserved-periods-title">{strings.RESERVED_PERIODS_TITLE}</div>
              <p className="reserved-periods-help">{strings.RESERVED_PERIODS_HELP}</p>
              <ul className="reserved-periods-list">
                {reservedPeriods.slice(0, 5).map((period, index) => (
                  <li key={`${period.from}-${period.to}-${index}`} className="reserved-periods-item">
                    {`${new Date(period.from).toLocaleDateString(language)} - ${new Date(period.to).toLocaleDateString(language)}`}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!hidePrice && (
            <div className="action">
              {
                car.available && !car.comingSoon && !car.fullyBooked && (
                  <Button
                    variant="contained"
                    className="btn-primary btn-book btn-margin-bottom"
                    onClick={() => {
                      // R2-A03 - tab-scoped backup of the checkout inputs,
                      // so a refresh on /checkout restores the same car/dates.
                      sessionStorage.setItem('bc-checkout-state', JSON.stringify({ carId: car._id, pickupLocationId: pickupLocation, dropOffLocationId: dropOffLocation, from: from.toISOString(), to: to.toISOString() }))
                      // R9-09 - the checkout URL carries the selection too,
                      // so a refresh (same tab, new tab, reopened tab)
                      // restores the booking instead of the dead-end page.
                      navigate(`/checkout${buildCheckoutSearch({ carId: car._id, pickupLocationId: pickupLocation, dropOffLocationId: dropOffLocation, from, to })}`, {
                        state: {
                          carId: car._id,
                          pickupLocationId: pickupLocation,
                          dropOffLocationId: dropOffLocation,
                          from,
                          to
                        }
                      })
                    }}
                  >
                    {strings.BOOK}
                  </Button>
                )
              }
            </div>
          )}
        </div>

      </article>
    </div>
  )
}

export default Car