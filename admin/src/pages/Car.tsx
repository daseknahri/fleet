import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@mui/material'
import {
  Person as SeatsIcon,
} from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/cars'
import { strings as simpleStrings } from '@/lang/expense-simple'
import * as UserService from '@/services/UserService'
import * as CarService from '@/services/CarService'
import * as SupplierService from '@/services/SupplierService'
import Backdrop from '@/components/SimpleBackdrop'
import NoMatch from './NoMatch'
import Error from './Error'
import Avatar from '@/components/Avatar'
import { CAR_PHOTO_SLOTS, carPhotoSlotLabel } from '@/components/CarPhotoSlots'
import { fleetStatusClass, fleetStatusLabel, fleetStatusOfCar } from '@/utils/fleetStatus'
import BookingList from '@/components/BookingList'
import * as helper from '@/utils/helper'

import DoorsIcon from '@/assets/img/car-door.png'
import '@/assets/css/car.css'

const Car = () => {
  const navigate = useNavigate()

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [car, setCar] = useState<bookcarsTypes.Car>()
  const [error, setError] = useState(false)
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [noMatch, setNoMatch] = useState(false)
  const [suppliers, setSuppliers] = useState<string[]>([])
  const [offset, setOffset] = useState(0)
  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)

  useEffect(() => {
    if (visible) {
      const col1 = document.querySelector('.col-1')
      if (col1) {
        setOffset(col1.clientHeight)
      }
    }
  }, [visible])

  const handleBeforeUpload = () => {
    setLoading(true)
  }

  const handleImageChange = () => {
    setLoading(false)
  }

  const onLoad = async (_user?: bookcarsTypes.User) => {
    setLoading(true)
    setUser(_user)
    setLanguage(UserService.getLanguage())

    const params = new URLSearchParams(window.location.search)
    if (_user && _user.verified && params.has('cr')) {
      const id = params.get('cr')
      if (id && id !== '') {
        try {
          const _car = await CarService.getCar(id)

          if (_car) {
            if (_user.type === bookcarsTypes.RecordType.Admin) {
              try {
                const _suppliers = await SupplierService.getAllSuppliers()
                const supplierIds = bookcarsHelper.flattenSuppliers(_suppliers)
                setSuppliers(supplierIds)
                setCar(_car)
                setVisible(true)
                setLoading(false)
              } catch (err) {
                helper.error(err)
                setLoading(false)
                setError(true)
                setVisible(false)
              }
            } else if (_car.supplier._id === _user._id) {
              setSuppliers([_user._id as string])
              setCar(_car)
              setVisible(true)
              setLoading(false)
            } else {
              setLoading(false)
              setNoMatch(true)
            }
          } else {
            setLoading(false)
            setNoMatch(true)
          }
        } catch {
          setLoading(false)
          setError(true)
          setVisible(false)
        }
      } else {
        setLoading(false)
        setNoMatch(true)
      }
    } else {
      setLoading(false)
      setNoMatch(true)
    }
  }

  const edit = user && car && car.supplier && (user.type === bookcarsTypes.RecordType.Admin || user._id === car.supplier._id)
  const statuses = helper.expandBookingStatuses(helper.getBookingStatuses().map((status) => status.value))

  return (
    <Layout onLoad={onLoad} strict>
      {visible && car && car.supplier && (
        <div className="car">
          <div className="col-1">
            <section className="car-sec">
              {/* Exact-copy card grammar (29 Dec 2026): title + one
                  status chip, plate, cover + 4 labelled angles,
                  label/value pairs, big price + deposit. The
                  marketplace extras list and supplier logo block are
                  gone; those prices live on the car form. */}
              <div className="car-detail-head">
                <div className="name">
                  <h2>{car.name}</h2>
                </div>
                {(() => {
                  const fleetStatus = fleetStatusOfCar(car)
                  return fleetStatus ? (
                    <span className={`car-status-chip ${fleetStatusClass(fleetStatus)}`}>{fleetStatusLabel(fleetStatus)}</span>
                  ) : (
                    <span className={`car-status-chip ${car.available ? 'car-available' : 'car-unavailable'}`}>
                      {car.available ? strings.AVAILABLE : strings.UNAVAILABLE}
                    </span>
                  )
                })()}
              </div>
              {car.licensePlate && <div className="license-plate">{car.licensePlate}</div>}
              <div className="car-img">
                <Avatar
                  type={bookcarsTypes.RecordType.Car}
                  mode="update"
                  record={car}
                  size="large"
                  readonly={!edit}
                  hideDelete
                  onBeforeUpload={handleBeforeUpload}
                  onChange={handleImageChange}
                  color="disabled"
                  className="avatar-ctn"
                />
              </div>
              {CAR_PHOTO_SLOTS.some((slot) => car.imageSlots?.[slot]) && (
                <div className="car-angles">
                  {CAR_PHOTO_SLOTS.filter((slot) => car.imageSlots?.[slot]).map((slot) => (
                    <figure key={slot} className="car-angle">
                      <img src={bookcarsHelper.joinURL(env.CDN_CARS, car.imageSlots?.[slot] as string) || undefined} alt={carPhotoSlotLabel(slot)} />
                      <figcaption>{carPhotoSlotLabel(slot)}</figcaption>
                    </figure>
                  ))}
                </div>
              )}
              <div className="price">{`${bookcarsHelper.formatPrice(car.dailyPrice, commonStrings.CURRENCY, language)}${commonStrings.DAILY}`}</div>
              <dl className="car-pairs">
                <div className="car-pair">
                  <dt>{strings.DEPOSIT}</dt>
                  <dd>{bookcarsHelper.formatPrice(car.deposit, commonStrings.CURRENCY, language)}</dd>
                </div>
                <div className="car-pair">
                  <dt>{strings.ENGINE}</dt>
                  <dd>{helper.getCarTypeShort(car.type)}</dd>
                </div>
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
                  <dt>{strings.MILEAGE}</dt>
                  <dd>{helper.getMileage(car.mileage, language)}</dd>
                </div>
                <div className="car-pair">
                  <dt>{strings.FUEL_POLICY}</dt>
                  <dd>{helper.getFuelPolicy(car.fuelPolicy)}</dd>
                </div>
                {car.locations.length > 0 && (
                  <div className="car-pair">
                    <dt>{strings.LOCATIONS}</dt>
                    <dd>{car.locations.map((location) => location.name).join(' · ')}</dd>
                  </div>
                )}
              </dl>
            </section>
            {edit && (
              <section className="buttons action">
                <Button variant="contained" className="btn-primary btn-margin btn-margin-bottom" size="small" sx={{ minHeight: 44 }} onClick={() => navigate(`/update-car?cr=${car._id}`)}>
                  {commonStrings.UPDATE}
                </Button>
                {/* Papers & expenses: one link to their proper place. */}
                <Button variant="outlined" className="btn-margin btn-margin-bottom" size="small" sx={{ minHeight: 44 }} onClick={() => navigate(`/maintenance?tab=cars&car=${car._id}`)}>
                  {simpleStrings.PAPERS_AND_EXPENSES}
                </Button>
              </section>
            )}
          </div>
          <div className="col-2">
            <BookingList
              containerClassName="car"
              offset={offset}
              loggedUser={user}
              suppliers={suppliers}
              statuses={statuses}
              car={car._id}
              hideSupplierColumn
              hideCarColumn
              hideDates={env.isMobile}
              checkboxSelection={!env.isMobile}
            />
          </div>
        </div>
      )}
      {loading && <Backdrop text={commonStrings.PLEASE_WAIT} />}
      {error && <Error />}
      {noMatch && <NoMatch hideHeader />}
    </Layout>
  )
}

export default Car
