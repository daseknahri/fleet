import React, { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Button } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import Car from '@/components/Car'
import CarReviews from '@/components/CarReviews'
import ShareCar from '@/components/ShareCar'
import WaitlistForm from '@/components/WaitlistForm'
import Error from '@/components/Error'
import Progress from '@/components/Progress'
import brand from '@/config/brand'
import env from '@/config/env.config'
import * as CarService from '@/services/CarService'
import * as UserService from '@/services/UserService'
import { carImageUrls } from '@/utils/carImage'
import { applyRouteMeta } from '@/utils/applyRouteMeta'
import { buildCarMeta, carPagePath } from '@/utils/routeMetaCore'
import { strings } from '@/lang/cars'
import { strings as commonStrings } from '@/lang/common'

import '@/assets/css/car.css'

/**
 * R35 (gap-hunt #4): the shareable per-car page
 * (/<lang>/car/<id>). Before this, cars lived only as cards
 * behind /search, so the exact link an agency sends a customer
 * - one car, one price - previewed as the generic agency and
 * landed on the whole fleet. This page renders the same Car
 * card (default +3/+6 day window, like the search defaults,
 * pickup/drop-off = the car's first location, so the Book
 * action carries a complete checkout state - locations/dates
 * stay editable in checkout/search as today) plus share buttons,
 * and sets document.title + description/OG from the car
 * (name, daily price in base currency, 1280w photo derivative -
 * never the private original). Client-side meta only: a
 * non-JS crawler still sees the static brand shell (no SSR
 * claim, see routeMetaCore.ts).
 */
const CarPage = () => {
  const { carId } = useParams()
  const [car, setCar] = useState<bookcarsTypes.Car | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [retryKey, setRetryKey] = useState(0)

  const { from, to } = useMemo(() => {
    const start = new Date()
    start.setDate(start.getDate() + 3)
    start.setHours(10, 0, 0, 0)
    const end = new Date(start)
    end.setDate(end.getDate() + 3)
    return { from: start, to: end }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setFailed(false)
    if (!carId) {
      setFailed(true)
      setLoading(false)
      return undefined
    }
    CarService.getCar(carId)
      .then((_car) => {
        if (!cancelled) {
          setCar(_car)
          setLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true)
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [carId, retryKey])

  const language = UserService.getLanguage()
  const priceLabel = car && car.dailyPrice > 0
    ? `${car.dailyPrice} ${env.BASE_CURRENCY}`
    : ''
  const shareUrl = car
    ? `${(brand.siteUrl || window.location.origin).replace(/\/+$/, '')}${carPagePath(car._id, language)}`
    : ''

  useEffect(() => {
    if (!car) {
      return
    }
    const derivative = carImageUrls(env.CDN_CARS, car.image)
    applyRouteMeta(buildCarMeta(
      {
        name: car.name,
        pricePerDayLabel: priceLabel,
        // 1280w derivative for the preview, never the original.
        imageUrl: derivative
          ? derivative.src.replace('_w640.webp', '_w1280.webp')
          : '',
        url: shareUrl,
      },
      brand,
      language,
    ))
  }, [car, language, priceLabel, shareUrl])

  return (
    <Layout strict={false}>
      <div className="car-page">
        {loading && <Progress />}
        {!loading && (failed || !car) && (
          <>
            <Error message={strings.CARS_LOAD_ERROR} homeLink />
            <Button
              type="button"
              variant="outlined"
              onClick={() => setRetryKey((key) => key + 1)}
            >
              {commonStrings.RETRY}
            </Button>
          </>
        )}
        {!loading && car && (
          <>
            <h1 className="car-page-title">{car.name}</h1>
            <ShareCar
              carName={car.name}
              url={shareUrl}
              priceLabel={priceLabel ? `${priceLabel} ${commonStrings.DAILY}` : ''}
            />
            <Car
              car={car}
              from={from}
              to={to}
              pickupLocation={car.locations?.[0]?._id}
              dropOffLocation={car.locations?.[0]?._id}
              sizeAuto
            />
            {/* R36 gap-hunt #11: public reviews (booking-linked,
                completed rentals only; honest empty state). */}
            <CarReviews carId={car._id} />
            {/* R36 (gap-hunt #3): notify-me for this car/dates. */}
            <WaitlistForm from={from} to={to} car={car._id} />
          </>
        )}
      </div>
    </Layout>
  )
}

export default CarPage
