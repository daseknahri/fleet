import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  Button,
  Card,
  CardContent,
  Typography
} from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Const from '@/config/const'
import env from '@/config/env.config'
import * as helper from '@/utils/helper'
import { strings } from '@/lang/cars'
import { strings as commonStrings } from '@/lang/common'
import * as CarService from '@/services/CarService'
import Pager from '@/components/Pager'
import Error from '@/components/Error'
import Car from '@/components/Car'
import WaitlistForm from '@/components/WaitlistForm'
import Progress from '@/components/Progress'

import '@/assets/css/car-list.css'

// R13-CX-07 — the sort key is shared with the backend (GetCarsPayload.sort).
export type CarSortKey = bookcarsTypes.CarSortKey

interface CarListProps {
  from?: Date
  to?: Date
  suppliers?: string[]
  pickupLocation?: string
  dropOffLocation?: string
  pickupLocationName?: string
  carSpecs?: bookcarsTypes.CarSpecs
  carType?: string[]
  gearbox?: string[]
  mileage?: string[]
  fuelPolicy?: string[]
  deposit?: number
  cars?: bookcarsTypes.Car[]
  reload?: boolean
  booking?: bookcarsTypes.Booking
  className?: string
  hidePrice?: boolean
  hideSupplier?: boolean
  loading?: boolean
  sizeAuto?: boolean
  ranges?: string[]
  multimedia?: string[]
  rating?: number
  seats?: number
  distance?: string
  sort?: CarSortKey
  includeAlreadyBookedCars?: boolean
  includeComingSoonCars?: boolean
  onLoad?: bookcarsTypes.DataEvent<bookcarsTypes.Car>
}

const CarList = ({
  from,
  to,
  suppliers,
  pickupLocation,
  dropOffLocation,
  pickupLocationName,
  carSpecs,
  carType: _carType,
  gearbox,
  mileage,
  fuelPolicy,
  deposit,
  cars,
  reload,
  booking,
  className,
  hidePrice,
  hideSupplier,
  loading: carListLoading,
  sizeAuto,
  ranges,
  multimedia,
  rating,
  seats,
  distance,
  sort,
  includeAlreadyBookedCars,
  includeComingSoonCars,
  onLoad,
}: CarListProps) => {
  const [init, setInit] = useState(true)
  const [loading, setLoading] = useState(false)
  const [fetch, setFetch] = useState(false)
  const [rows, setRows] = useState<bookcarsTypes.Car[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [listError, setListError] = useState(false)
  const lastFetchArgs = useRef<[number, string[] | undefined, string | undefined, bookcarsTypes.CarSpecs | undefined, string[] | undefined, string[] | undefined, string[] | undefined, string[] | undefined, number | undefined, string[] | undefined, string[] | undefined, number | undefined, number | undefined] | null>(null)
  const [totalRecords, setTotalRecords] = useState(0)
  const [page, setPage] = useState(1)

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
    _suppliers?: string[],
    _pickupLocation?: string,
    _carSpecs?: bookcarsTypes.CarSpecs,
    __carType?: string[],
    _gearbox?: string[],
    _mileage?: string[],
    _fuelPolicy?: string[],
    _deposit?: number,
    _ranges?: string[],
    _multimedia?: string[],
    _rating?: number,
    _seats?: number,
  ) => {
    try {
      setListError(false)
      lastFetchArgs.current = [_page, _suppliers, _pickupLocation, _carSpecs, __carType, _gearbox, _mileage, _fuelPolicy, _deposit, _ranges, _multimedia, _rating, _seats]
      setLoading(true)

      const payload: bookcarsTypes.GetCarsPayload = {
        suppliers: _suppliers ?? [],
        pickupLocation: _pickupLocation,
        carSpecs: _carSpecs,
        carType: __carType,
        gearbox: _gearbox,
        mileage: _mileage,
        fuelPolicy: _fuelPolicy,
        deposit: _deposit,
        ranges: _ranges,
        multimedia: _multimedia,
        rating: _rating,
        seats: _seats,
        sort,
        from,
        to,
        includeAlreadyBookedCars,
        includeComingSoonCars,
      }

      const data = await CarService.getCars(payload, _page, env.CARS_PAGE_SIZE)

      const _data = data && data.length > 0 ? data[0] : { pageInfo: { totalRecord: 0 }, resultData: [] }
      if (!_data) {
        // R2-A11 - same rule as the catch: no data means no stale rows.
        setRows([])
        setListError(true)
        helper.error()
        return
      }
      const _totalRecords = Array.isArray(_data.pageInfo) && _data.pageInfo.length > 0 ? _data.pageInfo[0].totalRecords : 0

      let _rows = []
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
      // R2-A11 - same rule as Search: a failed fetch must not leave stale rows.
      setRows([])
      setListError(true)
      helper.error(err)
    } finally {
      setLoading(false)
      setInit(false)
    }
  }

  useEffect(() => {
    if (suppliers) {
      if (suppliers.length > 0) {
        fetchData(page, suppliers, pickupLocation, carSpecs, _carType, gearbox, mileage, fuelPolicy, deposit, ranges, multimedia, rating, seats)
      } else {
        setRows([])
        setFetch(false)
        if (onLoad) {
          onLoad({ rows: [], rowCount: 0 })
        }
        setInit(false)
      }
    }
  }, [page, suppliers, pickupLocation, carSpecs, _carType, gearbox, mileage, fuelPolicy, deposit, ranges, multimedia, rating, seats, sort, from, to]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (cars) {
      setRows(cars)
      setFetch(false)
      if (onLoad) {
        onLoad({ rows: cars, rowCount: cars.length })
      }
      setLoading(false)
    }
  }, [cars]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPage(1)
  }, [suppliers, pickupLocation, carSpecs, _carType, gearbox, mileage, fuelPolicy, deposit, ranges, multimedia, rating, seats, sort, from, to])

  useEffect(() => {
    if (reload) {
      setPage(1)
      fetchData(1, suppliers, pickupLocation, carSpecs, _carType, gearbox, mileage, fuelPolicy, deposit, ranges, multimedia, rating, seats)
    }
  }, [reload, suppliers, pickupLocation, carSpecs, _carType, gearbox, mileage, fuelPolicy, deposit, ranges, multimedia, rating, seats]) // eslint-disable-line react-hooks/exhaustive-deps

  // R13-CX-07 — the server now sorts before pagination (the 'sort'
  // payload key), so the order holds across pages once the fleet
  // exceeds one page (page size 15). This client-side pass stays as a
  // within-page refinement: price uses the same synchronous
  // computation as the car card (calculateTotalPrice), which can
  // differ from the server's per-day rate when date-based prices
  // apply; currency conversion is a uniform rate, so it cannot
  // change the order. Unrated cars sort last on rating.
  const sortedRows = useMemo(() => {
    if (!sort) {
      return rows
    }
    const sorted = [...rows]
    if (sort === 'price-asc' || sort === 'price-desc') {
      sorted.sort((a, b) => {
        const priceA = from && to ? bookcarsHelper.calculateTotalPrice(a, from, to, a.supplier.priceChangeRate || 0) : 0
        const priceB = from && to ? bookcarsHelper.calculateTotalPrice(b, from, to, b.supplier.priceChangeRate || 0) : 0
        return sort === 'price-asc' ? priceA - priceB : priceB - priceA
      })
    } else if (sort === 'rating') {
      sorted.sort((a, b) => (b.rating || 0) - (a.rating || 0))
    }
    return sorted
  }, [rows, sort, from, to])

  return (
    <>
      <section className={`${className ? `${className} ` : ''}car-list`}>
        {listError && rows.length === 0 && (
          <div className="car-list-error">
            <Error message={strings.CARS_LOAD_ERROR} />
            <Button variant="outlined" onClick={() => { if (lastFetchArgs.current) fetchData(...lastFetchArgs.current) }}>{commonStrings.RETRY}</Button>
          </div>
        )}
        {rows.length === 0
          ? !init
          && !loading
          && !carListLoading
          && (
            <>
              <Card variant="outlined" className="empty-list">
                <CardContent>
                  <Typography color="textSecondary">{strings.EMPTY_LIST}</Typography>
                  <Typography color="textSecondary">{strings.EMPTY_LIST_HINT}</Typography>
                </CardContent>
              </Card>
              {/* R36 (gap-hunt #3): a sold-out search is a consented
                  lead, not a dead end. Only when the agency is
                  unambiguous (single supplier) so the entry has
                  exactly one owner. */}
              <WaitlistForm
                from={from}
                to={to}
                supplier={suppliers && suppliers.length === 1 ? suppliers[0] : undefined}
              />
            </>
          )
          : ((from && to && pickupLocation && dropOffLocation) || hidePrice) // || (hidePrice && booking))
          && (
            <>
              {totalRecords > 0 && (
                <div className="title">
                  <div className="bookcars">
                    <span>{strings.TITLE_1}</span>
                    <span className="title-bookcars">{env.WEBSITE_NAME}</span>
                    <span>{strings.TITLE_2}</span>
                  </div>
                  <div className="car-count">
                    {`(${totalRecords} ${totalRecords === 1 ? strings.TITLE_CAR_AVAILABLE : strings.TITLE_CARS_AVAILABLE})`}
                  </div>
                </div>
              )}

              {sortedRows.map((car) => (
                <Car
                  key={car._id}
                  car={car}
                  booking={booking}
                  pickupLocation={pickupLocation}
                  dropOffLocation={dropOffLocation}
                  from={from as Date}
                  to={to as Date}
                  pickupLocationName={pickupLocationName}
                  distance={distance}
                  hideSupplier={hideSupplier}
                  sizeAuto={sizeAuto}
                  hidePrice={hidePrice}
                />
              ))}
            </>
          )}
        {loading && <Progress />}
      </section>
      {env.PAGINATION_MODE === Const.PAGINATION_MODE.CLASSIC && !env.isMobile && (
        <Pager page={page} pageSize={env.CARS_PAGE_SIZE} rowCount={rowCount} totalRecords={totalRecords} onNext={() => setPage(page + 1)} onPrevious={() => setPage(page - 1)} />
      )}
    </>
  )
}

export default CarList