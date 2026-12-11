import React, { useState } from 'react'
import {
  Button,
  CircularProgress,
  FormControl,
  FormControlLabel,
  Switch,
  TextField
} from '@mui/material'
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js'
import { loadStripe } from '@stripe/stripe-js'
import { Info as InfoIcon, Star as StarIcon, StarBorder as StarBorderIcon } from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings as blStrings } from '@/lang/booking-list'
import { strings as bfStrings } from '@/lang/booking-filter'
import { strings as bookingStrings } from '@/lang/booking'
import { strings as csStrings } from '@/lang/cars'
import { strings as headerStrings } from '@/lang/header'
import env from '@/config/env.config'
import * as helper from '@/utils/helper'
import { formatDateTimeCasablanca } from '@/utils/dateHelper'
import Layout from '@/components/Layout'
import * as UserService from '@/services/UserService'
import * as BookingService from '@/services/BookingService'
import * as CarService from '@/services/CarService'
import * as PaymentService from '@/services/PaymentService'
import * as InvoiceService from '@/services/InvoiceService'
import Backdrop from '@/components/SimpleBackdrop'
import NoMatch from './NoMatch'
import Error from './Error'
import CarList from '@/components/CarList'
import SupplierSelectList from '@/components/SupplierSelectList'
import LocationSelectList from '@/components/LocationSelectList'
import CarSelectList from '@/components/CarSelectList'
import StatusList from '@/components/StatusList'
import DateTimePicker from '@/components/DateTimePicker'
import WhatsAppPaymentPanel from '@/components/WhatsAppPaymentPanel'

import '@/assets/css/booking.css'

// R10-C02 — make sure to call `loadStripe` outside of a component’s
// render to avoid recreating the `Stripe` object on every render.
const stripePromise = env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe ? loadStripe(env.STRIPE_PUBLISHABLE_KEY) : null

/**
 * R10-C02 — the card form for an outstanding-balance payment:
 * Stripe PaymentElement over the intent the server priced, then
 * the parent confirms the succeeded intent with the backend (the
 * ledger posting + status refresh happen there, never here).
 */
const PayBalanceForm = ({ amountLabel, onPaid, onError }: { amountLabel: string, onPaid: (paymentIntentId: string) => void, onError: () => void }) => {
  const stripe = useStripe()
  const elements = useElements()
  const [processing, setProcessing] = useState(false)

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!stripe || !elements) {
      return
    }
    setProcessing(true)
    const { error, paymentIntent } = await stripe.confirmPayment({ elements, redirect: 'if_required' })
    if (error) {
      setProcessing(false)
      onError()
      return
    }
    if (paymentIntent && paymentIntent.status === 'succeeded') {
      onPaid(paymentIntent.id)
      return
    }
    setProcessing(false)
    onError()
  }

  return (
    <form onSubmit={handleSubmit}>
      <PaymentElement />
      <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" disabled={!stripe || processing}>
        {processing ? <CircularProgress color="inherit" size={24} /> : bookingStrings.PAY_BALANCE_PAY.replace('{amount}', amountLabel)}
      </Button>
    </form>
  )
}

const Booking = () => {
  const [loading, setLoading] = useState(false)
  const [noMatch, setNoMatch] = useState(false)
  const [error, setError] = useState(false)
  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)
  const [booking, setBooking] = useState<bookcarsTypes.Booking>()
  const [invoice, setInvoice] = useState<InvoiceService.CustomerInvoiceSummary | null>()
  const [visible, setVisible] = useState(false)
  const [supplier, setSupplier] = useState<bookcarsTypes.Option>()
  const [car, setCar] = useState<bookcarsTypes.Car>()
  const [price, setPrice] = useState<number>()
  const [driver, setDriver] = useState<bookcarsTypes.Option>()
  const [pickupLocation, setPickupLocation] = useState<bookcarsTypes.Option>()
  const [dropOffLocation, setDropOffLocation] = useState<bookcarsTypes.Option>()
  const [from, setFrom] = useState<Date>()
  const [to, setTo] = useState<Date>()
  const [status, setStatus] = useState<bookcarsTypes.BookingStatus>()
  const [cancellation, setCancellation] = useState(false)
  const [amendments, setAmendments] = useState(false)
  const [theftProtection, setTheftProtection] = useState(false)
  const [collisionDamageWaiver, setCollisionDamageWaiver] = useState(false)
  const [fullInsurance, setFullInsurance] = useState(false)
  const [additionalDriver, setAdditionalDriver] = useState(false)
  const [minDate, setMinDate] = useState<Date>()
  // R10-C02 — online pay-balance state (clientSecret opens the card
  // form; payDone survives the booking reload after a paid balance).
  const [payClientSecret, setPayClientSecret] = useState<string | null>(null)
  const [paying, setPaying] = useState(false)
  const [payError, setPayError] = useState(false)
  const [payDone, setPayDone] = useState(false)
  // PS-03 (D4) — post-reservation rating.
  const [rating, setRating] = useState<BookingService.BookingRating | null>(null)
  const [ratingStars, setRatingStars] = useState(0)
  const [ratingComment, setRatingComment] = useState('')
  const [ratingSubmitting, setRatingSubmitting] = useState(false)
  const [ratingError, setRatingError] = useState(false)
  // R13-CX-09 — a 409 is not a retryable failure: 'already-rated' (a
  // rating is saved) vs 'not-rateable' (the rental cannot be rated
  // yet) get their own message, and a failed rating read is surfaced
  // instead of swallowed (a 404 just means "no rating yet").
  const [ratingConflict, setRatingConflict] = useState<'' | 'already-rated' | 'not-rateable'>('')
  const [ratingLoadError, setRatingLoadError] = useState(false)
  const edit = false

  const handleSupplierChange = (values: bookcarsTypes.Option[]) => {
    setSupplier(values.length > 0 ? values[0] : undefined)
  }

  const handlePickupLocationChange = (values: bookcarsTypes.Option[]) => {
    setPickupLocation(values.length > 0 ? values[0] : undefined)
  }

  const handleDropOffLocationChange = (values: bookcarsTypes.Option[]) => {
    setDropOffLocation(values.length > 0 ? values[0] : undefined)
  }

  const handleCarSelectListChange = async (values: bookcarsTypes.Car[]) => {
    try {
      const newCar = values.length > 0 ? values[0] : undefined

      if ((!car && newCar) || (car && newCar && car._id !== newCar._id)) {
        // car changed
        const _car = await CarService.getCar(newCar._id)

        if (_car && from && to) {
          const _booking = bookcarsHelper.clone(booking)
          _booking.car = _car
          const _price = bookcarsHelper.calculateTotalPrice(_car, from, to, _booking)

          setBooking(_booking)
          setPrice(_price)
          setCar(newCar)
        } else {
          helper.error()
        }
      } else if (!newCar) {
        setPrice(0)
        setCar(newCar)
      } else {
        setCar(newCar)
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const handleStatusChange = (value: bookcarsTypes.BookingStatus) => {
    setStatus(value)
  }

  const handleCancellationChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (booking && booking.car) {
      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
      _booking.cancellation = e.target.checked

      const _price = bookcarsHelper.calculateTotalPrice(
        booking.car as bookcarsTypes.Car,
        new Date(booking.from),
        new Date(booking.to),
        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
        booking as bookcarsTypes.CarOptions,
      )
      setBooking(_booking)
      setPrice(_price)
      setCancellation(_booking.cancellation)
    }
  }

  const handleAmendmentsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (booking && booking.car) {
      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
      _booking.amendments = e.target.checked

      const _price = bookcarsHelper.calculateTotalPrice(
        booking.car as bookcarsTypes.Car,
        new Date(booking.from),
        new Date(booking.to),
        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
        booking as bookcarsTypes.CarOptions,
      )
      setBooking(_booking)
      setPrice(_price)
      setAmendments(_booking.amendments)
    }
  }

  const handleCollisionDamageWaiverChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (booking && booking.car) {
      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
      _booking.collisionDamageWaiver = e.target.checked

      const _price = bookcarsHelper.calculateTotalPrice(
        booking.car as bookcarsTypes.Car,
        new Date(booking.from),
        new Date(booking.to),
        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
        booking as bookcarsTypes.CarOptions,
      )
      setBooking(_booking)
      setPrice(_price)
      setCollisionDamageWaiver(_booking.collisionDamageWaiver)
    }
  }

  const handleTheftProtectionChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (booking && booking.car) {
      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
      _booking.theftProtection = e.target.checked

      const _price = bookcarsHelper.calculateTotalPrice(
        booking.car as bookcarsTypes.Car,
        new Date(booking.from),
        new Date(booking.to),
        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
        booking as bookcarsTypes.CarOptions,
      )
      setBooking(_booking)
      setPrice(_price)
      setTheftProtection(_booking.theftProtection)
    }
  }

  const handleFullInsuranceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (booking && booking.car) {
      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
      _booking.fullInsurance = e.target.checked

      const _price = bookcarsHelper.calculateTotalPrice(
        booking.car as bookcarsTypes.Car,
        new Date(booking.from),
        new Date(booking.to),
        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
        booking as bookcarsTypes.CarOptions,
      )
      setBooking(_booking)
      setPrice(_price)
      setFullInsurance(_booking.fullInsurance)
    }
  }

  const handleAdditionalDriverChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (booking && booking.car) {
      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
      _booking.additionalDriver = e.target.checked

      const _price = bookcarsHelper.calculateTotalPrice(
        booking.car as bookcarsTypes.Car,
        new Date(booking.from),
        new Date(booking.to),
        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
        booking as bookcarsTypes.CarOptions,
      )
      setBooking(_booking)
      setPrice(_price)
      setAdditionalDriver(_booking.additionalDriver)
    }
  }

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    try {
      e.preventDefault()

      if (!booking || !supplier || !car || !driver || !pickupLocation || !dropOffLocation || !from || !to || !status) {
        helper.error()
        return
      }

      const _booking: bookcarsTypes.Booking = {
        _id: booking._id,
        supplier: supplier._id,
        car: car._id,
        driver: driver._id,
        pickupLocation: pickupLocation._id,
        dropOffLocation: dropOffLocation._id,
        from,
        to,
        status,
        cancellation,
        amendments,
        theftProtection,
        collisionDamageWaiver,
        fullInsurance,
        price
      }

      const payload = { booking: _booking }
      const _status = await BookingService.update(payload)

      if (_status === 200) {
        helper.info(commonStrings.UPDATED)
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    }
  }

  // R10-C02 — open the card form for the outstanding balance.
  /**
   * PS-03 (D4) — submit the post-reservation rating. Identity is the
   * guest session token, or the booking reference + the signed-in
   * driver's email (the same checks the endpoint accepts).
   */
  const handleSubmitRating = async () => {
    if (!booking || ratingStars < 1 || ratingStars > 5) {
      return
    }
    setRatingSubmitting(true)
    setRatingError(false)
    setRatingConflict('')
    try {
      const result = await BookingService.submitRating(booking._id as string, {
        stars: ratingStars,
        comment: ratingComment.trim() || undefined,
        sessionId: guestSession || undefined,
        reference: booking.reference,
        email: UserService.getCurrentUser()?.email,
      })
      setRating({ stars: result.stars, comment: result.comment || undefined })
    } catch (err) {
      // R13-CX-09 — the backend answers 409 with a plain-string body:
      // 'already been rated' vs 'cannot be rated (yet)'. Either way a
      // retry can never succeed, so say so instead of "try again".
      const status = (err as { response?: { status?: number, data?: unknown } })?.response?.status
      const body = (err as { response?: { data?: unknown } })?.response?.data
      if (status === 409) {
        setRatingConflict(typeof body === 'string' && /already been rated/i.test(body) ? 'already-rated' : 'not-rateable')
      } else {
        setRatingError(true)
      }
    } finally {
      setRatingSubmitting(false)
    }
  }

  const handlePayBalance = async () => {
    if (!booking) {
      return
    }
    setPaying(true)
    setPayError(false)
    try {
      const result = await BookingService.createPayBalanceIntent(booking._id as string)
      if (result?.clientSecret) {
        setPayClientSecret(result.clientSecret)
      } else {
        setPayError(true)
      }
    } catch {
      setPayError(true)
    } finally {
      setPaying(false)
    }
  }

  // R10-C02 — the card payment succeeded at Stripe: confirm it
  // with the backend (ledger + status refresh), then reload the
  // booking so the balance line reads the new truth.
  const handlePayBalancePaid = async (paymentIntentId: string) => {
    if (!booking) {
      return
    }
    try {
      const status = await BookingService.confirmPayBalance(booking._id as string, paymentIntentId)
      if (status === 200) {
        setPayDone(true)
        setPayClientSecret(null)
        setPayError(false)
        await onLoad()
      } else {
        setPayError(true)
      }
    } catch {
      setPayError(true)
    }
  }

  const onLoad = async () => {
    setLoading(true)
    setLanguage(UserService.getLanguage())

    const params = new URLSearchParams(window.location.search)
    if (params.has('b')) {
      const id = params.get('b')
      if (id && id !== '') {
        try {
          const _booking = await BookingService.getBooking(id, params.get('session') || undefined)
          if (_booking) {
            setBooking(_booking)
            // PS-03 (D4) — load any rating already left for this booking.
            BookingService.getRating(_booking._id as string, {
              sessionId: params.get('session') || undefined,
              reference: _booking.reference,
              email: UserService.getCurrentUser()?.email,
            }).then((r) => {
              setRating(r)
              setRatingStars(r.stars)
            }).catch((err) => {
              // R13-CX-09 — a 404 just means no rating was left yet;
              // any other failure is surfaced so the form is not
              // shown as if nothing had been rated.
              const status = (err as { response?: { status?: number } })?.response?.status
              if (status !== 404) {
                setRatingLoadError(true)
              }
            })
            setPrice(await PaymentService.convertPrice(_booking.price!))
            // R2-A06 - invoice summary for the customer; 401/403/204 -> null (no invoice available).
            InvoiceService.getByBooking(_booking._id as string).then(setInvoice).catch(() => setInvoice(null))
            setLoading(false)
            setVisible(true)
            const cmp = _booking.supplier as bookcarsTypes.User
            setSupplier({
              _id: cmp._id as string,
              name: cmp.fullName,
              image: cmp.avatar,
            })
            setCar(_booking.car as bookcarsTypes.Car)
            const drv = _booking.driver as bookcarsTypes.User
            setDriver({
              _id: drv._id as string,
              name: drv.fullName,
              image: drv.avatar,
            })
            const pul = _booking.pickupLocation as bookcarsTypes.Location
            setPickupLocation({
              _id: pul._id,
              name: pul.name || '',
            })
            const dol = _booking.dropOffLocation as bookcarsTypes.Location
            setDropOffLocation({
              _id: dol._id,
              name: dol.name || '',
            })
            setFrom(new Date(_booking.from))
            setMinDate(new Date(_booking.from))
            setTo(new Date(_booking.to))
            setStatus(_booking.status)
            setCancellation(_booking.cancellation || false)
            setAmendments(_booking.amendments || false)
            setTheftProtection(_booking.theftProtection || false)
            setCollisionDamageWaiver(_booking.collisionDamageWaiver || false)
            setFullInsurance(_booking.fullInsurance || false)
            setAdditionalDriver((_booking.additionalDriver && !!_booking._additionalDriver) || false)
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

  const days = bookcarsHelper.days(from, to)

  // NEW-03 (W7) - guest booking lookup: the ?session= capability path
  // must not require sign-in. The strict Layout signs a guest out and
  // redirects home before onLoad runs, so the lookup landing was
  // unreachable. The guard is loosened only when a non-empty session
  // token is present; every other guest still hits the strict sign-out,
  // and the server still enforces the session check in getBooking.
  const guestSession = new URLSearchParams(window.location.search).get('session')

  // PS-03 (D4) — the rating prompt is live only after the rental ends,
  // only for a booking that was not cancelled/voided, and only for the
  // guest (session token) or the signed-in driver.
  // R12-NEW-02 — mirror the backend gate (R11-N02): a Confirmed booking
  // whose return date passed without completion is not rateable (submit
  // would 409). Active/ReturnReview imply the handover happened.
  const rateableLifecycle = !booking
    || !booking.lifecycle
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Active
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
  const rateable = !!booking
    && rateableLifecycle
    && new Date(booking.to).getTime() < Date.now()
    && booking.status !== bookcarsTypes.BookingStatus.Cancelled
    && booking.status !== bookcarsTypes.BookingStatus.Void
    && (!!guestSession || UserService.getCurrentUser()?._id === (booking.driver as bookcarsTypes.User)?._id)

  return (
    <Layout onLoad={onLoad} strict={!guestSession}>
      {visible && booking && (
        <div className="booking">
          <h1 className="sr-only">{headerStrings.BOOKINGS}</h1>
          <div className="col-1">
            <form onSubmit={handleSubmit}>
              {!env.HIDE_SUPPLIERS && (
                <FormControl fullWidth margin="dense">
                  <SupplierSelectList
                    label={blStrings.SUPPLIER}
                    required
                    variant="standard"
                    onChange={handleSupplierChange}
                    value={supplier}
                    readOnly={!edit}
                  />
                </FormControl>
              )}

              <FormControl fullWidth margin="dense">
                <LocationSelectList
                  label={bfStrings.PICK_UP_LOCATION}
                  required
                  variant="standard"
                  onChange={handlePickupLocationChange}
                  value={pickupLocation}
                  // init
                  readOnly={!edit}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <LocationSelectList
                  label={bfStrings.DROP_OFF_LOCATION}
                  required
                  variant="standard"
                  onChange={handleDropOffLocationChange}
                  value={dropOffLocation}
                  // init
                  readOnly={!edit}
                />
              </FormControl>

              <CarSelectList
                label={blStrings.CAR}
                supplier={(supplier && supplier._id) || ''}
                pickupLocation={(pickupLocation && pickupLocation._id) || ''}
                onChange={handleCarSelectListChange}
                required
                value={car}
                readOnly={!edit}
              />

              <FormControl fullWidth margin="dense">
                <DateTimePicker
                  label={commonStrings.FROM}
                  value={from}
                  required
                  readOnly={!edit}
                  onChange={(_from) => {
                    if (_from) {
                      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                      _booking.from = _from

                      const _price = bookcarsHelper.calculateTotalPrice(
                        booking.car as bookcarsTypes.Car,
                        new Date(booking.from),
                        new Date(booking.to),
                        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
                        booking as bookcarsTypes.CarOptions,
                      )
                      _booking.price = _price
                      setBooking(_booking)
                      setPrice(_price)
                      setFrom(_from)
                      setMinDate(_from)
                    }
                  }}
                  language={UserService.getLanguage()}
                />
              </FormControl>
              <FormControl fullWidth margin="dense">
                <DateTimePicker
                  label={commonStrings.TO}
                  value={to}
                  minDate={minDate}
                  required
                  readOnly={!edit}
                  onChange={(_to) => {
                    if (_to) {
                      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                      _booking.to = _to

                      const _price = bookcarsHelper.calculateTotalPrice(
                        booking.car as bookcarsTypes.Car,
                        new Date(booking.from),
                        new Date(booking.to),
                        (booking.car as bookcarsTypes.Car).supplier.priceChangeRate || 0,
                        booking as bookcarsTypes.CarOptions,
                      )
                      _booking.price = _price
                      setBooking(_booking)
                      setPrice(_price)
                      setTo(_to)
                    }
                  }}
                  language={UserService.getLanguage()}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <StatusList label={blStrings.STATUS} onChange={handleStatusChange} required disabled value={status} />
              </FormControl>

              <div className="info">
                <InfoIcon />
                <span>{commonStrings.OPTIONAL}</span>
              </div>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  disabled={!edit || (booking.car as bookcarsTypes.Car).cancellation === -1 || (booking.car as bookcarsTypes.Car).cancellation === 0}
                  control={<Switch checked={cancellation} onChange={handleCancellationChange} color="primary" />}
                  label={csStrings.CANCELLATION}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  disabled={!edit || (booking.car as bookcarsTypes.Car).amendments === -1 || (booking.car as bookcarsTypes.Car).amendments === 0}
                  control={<Switch checked={amendments} onChange={handleAmendmentsChange} color="primary" />}
                  label={csStrings.AMENDMENTS}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  disabled={!edit || (booking.car as bookcarsTypes.Car).collisionDamageWaiver === -1 || (booking.car as bookcarsTypes.Car).collisionDamageWaiver === 0}
                  control={<Switch checked={collisionDamageWaiver} onChange={handleCollisionDamageWaiverChange} color="primary" />}
                  label={csStrings.COLLISION_DAMAGE_WAVER}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  disabled={!edit || (booking.car as bookcarsTypes.Car).theftProtection === -1 || (booking.car as bookcarsTypes.Car).theftProtection === 0}
                  control={<Switch checked={theftProtection} onChange={handleTheftProtectionChange} color="primary" />}
                  label={csStrings.THEFT_PROTECTION}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  disabled={!edit || (booking.car as bookcarsTypes.Car).fullInsurance === -1 || (booking.car as bookcarsTypes.Car).fullInsurance === 0}
                  control={<Switch checked={fullInsurance} onChange={handleFullInsuranceChange} color="primary" />}
                  label={csStrings.FULL_INSURANCE}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  disabled={!edit || (booking.car as bookcarsTypes.Car).additionalDriver === -1 || (booking.car as bookcarsTypes.Car).additionalDriver === 0}
                  control={<Switch checked={additionalDriver} onChange={handleAdditionalDriverChange} color="primary" />}
                  label={csStrings.ADDITIONAL_DRIVER}
                  className="checkbox-fcl"
                />
              </FormControl>

              <div>
                {edit && (
                  <div className="booking-buttons">
                    <Button variant="contained" className="btn-primary btn-margin-bottom" type="submit">
                      {commonStrings.SAVE}
                    </Button>
                  </div>
                )}
              </div>
            </form>
          </div>
          <div className="col-2">
            <div className="col-2-header">
              <div className="price">
                <span className="price-days">{helper.getDays(days)}</span>
                <span className="price-main">{bookcarsHelper.formatPrice(price as number, commonStrings.CURRENCY, language)}</span>
                <span className="price-day">{`${csStrings.PRICE_PER_DAY} ${bookcarsHelper.formatPrice((price as number) / days, commonStrings.CURRENCY, language)}`}</span>
              </div>
              {booking.expireAt && booking.status === bookcarsTypes.BookingStatus.Pending && (
                <div className="booking-hold">
                  {`${bookingStrings.HOLD_EXPIRES} ${formatDateTimeCasablanca(booking.expireAt)} (${commonStrings.TIMEZONE_MOROCCO})`}
                </div>
              )}
              {typeof booking.outstandingBalance === 'number' && (
                <div className="booking-balance">
                  {booking.outstandingBalance > 0
                    ? bookingStrings.BALANCE_DUE_AT_PICKUP.replace('{amount}', bookcarsHelper.formatPrice(booking.outstandingBalance, commonStrings.CURRENCY, language))
                    : bookingStrings.BALANCE_NOTHING_DUE}
                </div>
              )}
              {/* R10-C02 — online pay-balance: only the signed-in
                  driver, only while a balance is owed, only when
                  Stripe is the gateway. Guests (session view) and
                  staff keep the counter path. */}
              {typeof booking.outstandingBalance === 'number' && booking.outstandingBalance > 0
                && env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe
                && UserService.getCurrentUser()?._id === (booking.driver as bookcarsTypes.User)?._id && (
                  <div className="booking-pay-balance">
                    {payDone ? (
                      <div className="booking-balance">{bookingStrings.PAY_BALANCE_SUCCESS}</div>
                    ) : payClientSecret ? (
                      <Elements stripe={stripePromise} options={{ clientSecret: payClientSecret }}>
                        <PayBalanceForm
                          amountLabel={bookcarsHelper.formatPrice(booking.outstandingBalance, commonStrings.CURRENCY, language)}
                          onPaid={handlePayBalancePaid}
                          onError={() => setPayError(true)}
                        />
                        <Button variant="outlined" color="primary" className="btn-cancel btn-margin-bottom" onClick={() => setPayClientSecret(null)}>
                          {commonStrings.CANCEL}
                        </Button>
                      </Elements>
                    ) : (
                      <Button variant="contained" className="btn-primary btn-margin-bottom" onClick={handlePayBalance} disabled={paying}>
                        {paying ? <CircularProgress color="inherit" size={24} /> : bookingStrings.PAY_BALANCE}
                      </Button>
                    )}
                    {payError && (
                      <div className="booking-balance">{bookingStrings.PAY_BALANCE_FAILED}</div>
                    )}
                  </div>
                )}
              <WhatsAppPaymentPanel booking={booking} sessionId={guestSession || undefined} />
              {invoice && invoice.status === 'Issued' && (
                <div className="booking-invoice">
                  <Button variant="text" onClick={() => InvoiceService.downloadPdf(invoice.id, `invoice-${invoice.number || invoice.id}.pdf`)}>{bookingStrings.INVOICE_VIEW}</Button>
                </div>
              )}
              {invoice && invoice.status === 'Draft' && (
                <div className="booking-invoice">
                  {bookingStrings.INVOICE_PENDING}
                </div>
              )}
            </div>
            <CarList
              className="car"
              booking={booking}
              cars={[booking.car as bookcarsTypes.Car]}
              hidePrice
              hideSupplier={env.HIDE_SUPPLIERS}
            />
            {booking && rateable && (
              <div className="booking-rating">
                <h2>{bookingStrings.RATING_TITLE}</h2>
                {rating ? (
                  <p>{bookingStrings.RATING_SUBMITTED.replace('{stars}', String(rating.stars))}</p>
                ) : (
                  <>
                    <p>{bookingStrings.RATING_PROMPT}</p>
                    <div className="booking-rating-stars" role="radiogroup" aria-label={bookingStrings.RATING_TITLE}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Button key={n} onClick={() => setRatingStars(n)} aria-label={`${n} / 5`} className="booking-rating-star">
                          {n <= ratingStars ? <StarIcon /> : <StarBorderIcon />}
                        </Button>
                      ))}
                    </div>
                    <TextField
                      fullWidth
                      multiline
                      rows={2}
                      value={ratingComment}
                      onChange={(e) => setRatingComment(e.target.value)}
                      label={bookingStrings.RATING_COMMENT}
                      margin="dense"
                    />
                    {ratingError && <p className="booking-rating-error">{bookingStrings.RATING_ERROR}</p>}
                    {ratingConflict === 'already-rated' && <p className="booking-rating-error">{bookingStrings.RATING_ALREADY_RATED}</p>}
                    {ratingConflict === 'not-rateable' && <p className="booking-rating-error">{bookingStrings.RATING_NOT_RATEABLE}</p>}
                    {ratingLoadError && <p className="booking-rating-error">{bookingStrings.RATING_LOAD_ERROR}</p>}
                    <Button variant="contained" disabled={ratingStars === 0 || ratingSubmitting || ratingConflict !== ''} onClick={handleSubmitRating}>
                      {bookingStrings.RATING_SUBMIT}
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {loading && <Backdrop text={commonStrings.PLEASE_WAIT} />}
      {noMatch && <NoMatch hideHeader />}
      {error && <Error />}
    </Layout>
  )
}

export default Booking
