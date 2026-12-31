import React, { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  OutlinedInput,
  InputLabel,
  FormControl,
  FormHelperText,
  Button,
  Paper,
  Checkbox,
  Link,
  FormControlLabel,
  RadioGroup,
  Radio,
  CircularProgress,
} from '@mui/material'
import {
  DirectionsCar as CarIcon,
  Person as DriverIcon,
  Settings as PaymentOptionsIcon,
  Payment as LicenseIcon,
  AssignmentTurnedIn as ChecklistIcon,
} from '@mui/icons-material'
import { formatDateTimeCasablanca } from '@/utils/dateHelper'
import { isCasablancaMidnight } from '@/utils/bookingTimes'
import {
  EmbeddedCheckoutProvider,
  EmbeddedCheckout,
} from '@stripe/react-stripe-js'
import { loadStripe } from '@stripe/stripe-js'
import { PayPalButtons } from '@paypal/react-paypal-js'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import isEmail from 'validator/es/lib/isEmail'
import { isPlausiblePhone } from '@/utils/formValidation'
import { createSchema, FormFields } from '@/models/CheckoutForm'
import CarList from '@/components/CarList'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import SupplierLogo from '@/components/SupplierLogo'
import env from '@/config/env.config'
import * as BookingService from '@/services/BookingService'
import * as AvailabilityService from '@/services/AvailabilityService'
import { strings as waitlistStrings } from '@/lang/waitlist'
import { strings as commonStrings } from '@/lang/common'
import { strings as csStrings } from '@/lang/cars'
import { strings } from '@/lang/checkout'
import * as helper from '@/utils/helper'
import { resolveCheckoutState, readCheckoutBackup, readCheckoutBackupRaw } from '@/utils/checkoutState'
import * as UserService from '@/services/UserService'
import * as CarService from '@/services/CarService'
import * as LocationService from '@/services/LocationService'
import * as PaymentService from '@/services/PaymentService'
import * as PayPalService from '@/services/PayPalService'
import * as PricingService from '@/services/PricingService'
import { useRecaptchaContext, RecaptchaContextType } from '@/context/RecaptchaContext'
import { useSetting } from '@/context/SettingContext'
import Layout from '@/components/Layout'
import Error from '@/components/Error'
import DatePicker from '@/components/DatePicker'
import SocialLogin from '@/components/SocialLogin'
import Map from '@/components/Map'
import DriverLicense from '@/components/DriverLicense'
import Progress from '@/components/Progress'
import CheckoutStatus from '@/components/CheckoutStatus'
import NoMatch from './NoMatch'
import CheckoutOptions from '@/components/CheckoutOptions'
import Footer from '@/components/Footer'
import ViewOnMapButton from '@/components/ViewOnMapButton'
import MapDialog from '@/components/MapDialog'
import Backdrop from '@/components/SimpleBackdrop'
import Unauthorized from '@/components/Unauthorized'

import '@/assets/css/checkout.css'

//
// Make sure to call `loadStripe` outside of a component’s render to avoid
// recreating the `Stripe` object on every render.
//
// QA 12 Dec — no publishable key configured (local / pay-later-only
// deployments): loadStripe('') throws a console IntegrationError on
// every checkout/booking view. Only initialise Stripe with a real key.
const stripePromise = env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe && env.STRIPE_PUBLISHABLE_KEY && env.STRIPE_PUBLISHABLE_KEY !== 'undefined' ? loadStripe(env.STRIPE_PUBLISHABLE_KEY) : null

const Checkout = () => {
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { reCaptchaLoaded, generateReCaptchaToken } = useRecaptchaContext() as RecaptchaContextType
  const { settings } = useSetting()

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [car, setCar] = useState<bookcarsTypes.Car>()
  const [pickupLocation, setPickupLocation] = useState<bookcarsTypes.Location>()
  const [dropOffLocation, setDropOffLocation] = useState<bookcarsTypes.Location>()
  const [from, setFrom] = useState<Date>()
  const [to, setTo] = useState<Date>()
  const [visible, setVisible] = useState(false)
  const [authenticated, setAuthenticated] = useState(false)
  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)
  const [noMatch, setNoMatch] = useState(false)
  const [emailInfo, setEmailInfo] = useState(true)
  const [phoneInfo, setPhoneInfo] = useState(true)
  const [price, setPrice] = useState(0)
  const [oneWayFee, setOneWayFee] = useState(0)
  // R36 money growth — extras catalogue + promo code. Amounts are
  // display values converted from the server quote/catalogue; the
  // charge is recomputed server-side from code + ids only.
  const [baseOptionsPrice, setBaseOptionsPrice] = useState(0)
  const [extrasCatalogue, setExtrasCatalogue] = useState<bookcarsTypes.RentalExtra[]>([])
  const [selectedExtras, setSelectedExtras] = useState<Record<string, number>>({})
  const [extrasTotal, setExtrasTotal] = useState(0)
  const [promoCodeInput, setPromoCodeInput] = useState('')
  const [appliedPromo, setAppliedPromo] = useState<{ code: string, discount: number } | null>(null)
  const [promoError, setPromoError] = useState(false)
  const [promoChecking, setPromoChecking] = useState(false)
  const [depositPrice, setDepositPrice] = useState(0)
  const [amountDueNow, setAmountDueNow] = useState<number>()
  const [success, setSuccess] = useState(false)
  const [loadingPage, setLoadingPage] = useState(true)
  const [loadError, setLoadError] = useState(false)
  // R13-CX-04 — FX fallback flag (mirrors Car.tsx R2-A14): when the
  // currency[ _]conversion fails, prices render in the base currency
  // with a notice instead of the bare load error.
  const [conversionFallback, setConversionFallback] = useState(false)
  const [recaptchaError, setRecaptchaError] = useState(false)
  const adRequired = true
  const [adManuallyChecked, setAdManuallyChecked] = useState(false)
  const [paymentFailed, setPaymentFailed] = useState(false)
  // R2-A05 - what the PayPal failure means for the customer's money:
  // 'not-charged' / 'cancelled' / 'error' / 'order-failed' = nothing
  // was kept (safe to retry); 'refunded' = taken then returned (safe
  // to retry); 'support-review' = money state needs a human (no retry).
  const [payPalFailure, setPayPalFailure] = useState<{ kind: 'not-charged' | 'refunded' | 'support-review' | 'cancelled' | 'error' | 'order-failed', backendMessage?: string } | null>(null)
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [bookingId, setBookingId] = useState<string>()
  const [sessionId, setSessionId] = useState<string>()
  // const [distance, setDistance] = useState('')
  const [licenseRequired, setLicenseRequired] = useState(false)
  const [license, setLicense] = useState<string | null>(null)
  // R13-CX-10 — the licence file is never stored in the draft, so a
  // restored draft can silently leave the licence missing until the
  // submit gate. Warn as soon as a draft is restored without one.
  const [licenseRestoreWarning, setLicenseRestoreWarning] = useState(false)
  const [openMapDialog, setOpenMapDialog] = useState(false)
  const [payPalLoaded, setPayPalLoaded] = useState(false)
  const [payPalInit, setPayPalInit] = useState(false)
  const [payPalProcessing, setPayPalProcessing] = useState(false)
  // Opfix27 A - explicit confirmation of a 00:00 pickup/return.
  const [midnightConfirmed, setMidnightConfirmed] = useState(false)
  // R36 (gap-hunt #3) - optional abandoned-checkout reminder:
  // unchecked by default, captured only on explicit tick with a
  // valid email; one reminder, no sequence (backend claim).
  const [reminderConsent, setReminderConsent] = useState(false)
  const [reminderSaved, setReminderSaved] = useState(false)
  const captureReminder = (email: string) => {
    if (!car || !from || !to || !isEmail(email)) {
      return
    }
    AvailabilityService.createCheckoutReminder({
      car: car._id,
      contactType: 'email',
      contact: email,
      from,
      to,
      consent: true,
    }).then(() => setReminderSaved(true)).catch(() => undefined)
  }

  const birthDateRef = useRef<HTMLInputElement | null>(null)
  const additionalDriverBirthDateRef = useRef<HTMLInputElement | null>(null)
  const additionalDriverEmailRef = useRef<HTMLInputElement | null>(null)
  const additionalDriverPhoneRef = useRef<HTMLInputElement | null>(null)
  const lastPayloadRef = useRef<bookcarsTypes.CheckoutPayload | null>(null)

  const bookingDetailHeight = env.SUPPLIER_IMAGE_HEIGHT + 10
  const midnightUnconfirmed = isCasablancaMidnight(from) || isCasablancaMidnight(to)
  const days = bookcarsHelper.days(from, to)
  const daysLabel = from && to && `${helper.getDaysShort(days)} (${formatDateTimeCasablanca(from)} (${commonStrings.TIMEZONE_MOROCCO}) - ${formatDateTimeCasablanca(to)} (${commonStrings.TIMEZONE_MOROCCO}))`

  const schema = createSchema(car, !authenticated)

  const {
    control,
    register,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
    clearErrors,
    setFocus,
    trigger,
    reset,
  } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onBlur',
    shouldUnregister: false,
    defaultValues: {
      additionalDriverEmail: '',
      additionalDriverPhone: '',
    }
  })

  const additionalDriverEmail = useWatch({ control, name: 'additionalDriverEmail' })
  const additionalDriverPhone = useWatch({ control, name: 'additionalDriverPhone' })

  const additionalDriver = useWatch({ control, name: 'additionalDriver' })

  const formValues = useWatch({ control })

  // R2-A03 - keep a tab-scoped draft of the filled form so a refresh
  // restores it. Driver PII (email/phone/birthDate) lives in
  // sessionStorage only, never the URL or localStorage. Written
  // debounced while the form is visible; the licence file is separate
  // state and is never stored (R13-CX-10: a restored draft with no
  // licence on file warns the guest to re-upload before submit).
  useEffect(() => {
    if (!visible) {
      return undefined
    }
    const timer = setTimeout(() => {
      try {
        const draft = {
          ...formValues,
          birthDate: formValues.birthDate ? new Date(formValues.birthDate).toISOString() : undefined,
          additionalDriverBirthDate: formValues.additionalDriverBirthDate ? new Date(formValues.additionalDriverBirthDate).toISOString() : undefined,
        }
        sessionStorage.setItem('bc-checkout-form', JSON.stringify(draft))
      } catch {
        // Storage unavailable - the draft is best-effort.
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [formValues, visible])

  // R2-A03 - the checkout backup (params + form draft) is single-use:
  // a finished or cancelled checkout must not restore into the next one.
  const clearCheckoutStorage = () => {
    sessionStorage.removeItem('bc-checkout-state')
    sessionStorage.removeItem('bc-checkout-form')
  }

  const payLater = useWatch({ control, name: 'payLater' })
  const payDeposit = useWatch({ control, name: 'payDeposit' })
  const payInFull = useWatch({ control, name: 'payInFull' })

  // PS-09 / PS-14 — the headline total, shared by the payment summary
  // and the mobile sticky bar so both always agree. Before submit it is
  // the local computation; after submit the backend's financial snapshot
  // (amountDueNow) wins, exactly as the summary did.
  const totalAmount = payLater ? price : amountDueNow ?? (payDeposit ? depositPrice : payInFull ? price + depositPrice : price)
  const dueNowAmount = payLater ? 0 : totalAmount
  const rentDueAtPickup = payLater || payDeposit ? price : 0
  const cautionDueAtPickup = payInFull || payDeposit ? 0 : depositPrice
  const dueAtPickupAmount = rentDueAtPickup + cautionDueAtPickup
  const paymentModeValue = payLater ? 'payLater' : payDeposit ? 'payDeposit' : payInFull ? 'payInFull' : 'payOnline'

  // R36 — final displayed rental price = rental+options (CheckoutOptions)
  // + one-way fee + extras - promo discount.
  useEffect(() => {
    if (baseOptionsPrice > 0) {
      setPrice(Number((baseOptionsPrice + oneWayFee + extrasTotal - (appliedPromo?.discount || 0)).toFixed(2)))
    }
  }, [baseOptionsPrice, oneWayFee, extrasTotal, appliedPromo])

  const extraSelections = Object.entries(selectedExtras)
    .filter(([, quantity]) => quantity > 0)
    .map(([extraId, quantity]) => ({ extraId, quantity }))

  const refreshExtrasTotal = async (next: Record<string, number>) => {
    const rentalDays = Math.max(1, days)
    const totalBase = extrasCatalogue.reduce((sum, extra) => {
      const quantity = next[extra._id!] || 0
      if (!quantity) {
        return sum
      }
      return sum + (extra.pricingMode === 'perDay' ? extra.price * quantity * rentalDays : extra.price * quantity)
    }, 0)
    try {
      setExtrasTotal(totalBase > 0 ? await PaymentService.convertPrice(totalBase) : 0)
    } catch {
      setExtrasTotal(totalBase)
    }
  }

  const applyPromoCode = async (code: string, selections = extraSelections) => {
    if (!car || !from || !to || !code.trim()) {
      return
    }
    setPromoChecking(true)
    setPromoError(false)
    try {
      const quote = await PricingService.quote({
        carId: car._id!,
        from,
        to,
        pickupLocation: pickupLocation?._id,
        dropOffLocation: dropOffLocation?._id,
        options: {
          cancellation: !!formValues.cancellation,
          amendments: !!formValues.amendments,
          theftProtection: !!formValues.theftProtection,
          collisionDamageWaiver: !!formValues.collisionDamageWaiver,
          fullInsurance: !!formValues.fullInsurance,
          additionalDriver: !!formValues.additionalDriver,
        },
        promoCode: code.trim(),
        extraSelections: selections,
      })
      if (quote.promoError || !quote.promoCode) {
        setAppliedPromo(null)
        setPromoError(true)
        return
      }
      let discount = quote.promoDiscount
      try {
        discount = discount > 0 ? await PaymentService.convertPrice(discount) : 0
      } catch { /* base-currency display fallback */ }
      setAppliedPromo({ code: quote.promoCode, discount })
    } catch {
      setAppliedPromo(null)
      setPromoError(true)
    } finally {
      setPromoChecking(false)
    }
  }

  const toggleExtra = (extraId: string, checked: boolean) => {
    const next = { ...selectedExtras, [extraId]: checked ? 1 : 0 }
    setSelectedExtras(next)
    void refreshExtrasTotal(next)
    // A percent promo is priced on the gross incl. extras: refresh it.
    if (appliedPromo) {
      const selections = Object.entries(next)
        .filter(([, quantity]) => quantity > 0)
        .map(([id, quantity]) => ({ extraId: id, quantity }))
      void applyPromoCode(appliedPromo.code, selections)
    }
  }

  const tierLabel = (label: string) => {
    const labels: Record<string, string> = {
      daily: strings.TIER_DAILY,
      threeDay: strings.TIER_THREE_DAY,
      weekly: strings.TIER_WEEKLY,
      monthly: strings.TIER_MONTHLY,
      seasonal: strings.TIER_SEASONAL,
      hourly: strings.TIER_HOURLY,
    }
    return labels[label] || label
  }
  const tierLines = car && from && to
    ? bookcarsHelper.calculatePriceBreakdown(car, from, to, car.supplier.priceChangeRate || 0).lines
      .filter((line) => line.kind === 'rental')
    : []
  const bookLabel = payLater ? strings.BOOK_PAY_LATER : strings.BOOK_ONLINE

  // R28 - is online payment actually available? The backend says so
  // in /api/settings (paymentProviders booleans, no credentials);
  // until that loads, fall back to the frontend key for the active
  // gateway (an empty publishable key / client id means the provider
  // was never configured, which is exactly the disabled deployment).
  // The online radios used to look selectable in that state and the
  // server then silently refused the payment.
  const frontendKeyPresent = env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe
    ? Boolean(env.STRIPE_PUBLISHABLE_KEY) && env.STRIPE_PUBLISHABLE_KEY !== 'undefined'
    : Boolean(env.PAYPAL_CLIENT_ID) && env.PAYPAL_CLIENT_ID !== 'undefined'
  const onlinePaymentAvailable = settings?.paymentProviders
    ? (env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe ? settings.paymentProviders.stripe : settings.paymentProviders.paypal)
    : frontendKeyPresent
  const onlineRadioDisabled = !onlinePaymentAvailable || !!clientSecret || payPalLoaded

  // QA 12 Dec — depositPrice starts at 0 before the car loads, so the
  // old effect fired on mount and silently preselected pay-in-full
  // online (rent + deposit due now) even for pay-later agencies.
  // Wait for the car, then default pay-later agencies to pay at
  // pickup; pay-in-full is only the no-deposit fallback.
  // R28 - never preselect (or leave selected) an online mode the
  // server cannot take: fall back to pay-at-pickup when the agency
  // offers it.
  useEffect(() => {
    if (!car) {
      return
    }
    if (!onlinePaymentAvailable) {
      if (car.supplier.payLater && !payLater) {
        setValue('payLater', true)
        setValue('payDeposit', false)
        setValue('payInFull', false)
      }
      return
    }
    if (payInFull || payLater || payDeposit) {
      return
    }
    if (car.supplier.payLater) {
      setValue('payLater', true)
    } else if (depositPrice === 0) {
      setValue('payInFull', true)
    }
  }, [car, depositPrice, payInFull, payLater, payDeposit, setValue, onlinePaymentAvailable])

  const validatePhone = (phone: string) => {
    return isPlausiblePhone(phone)
  }

  // R2-A04 - the checkout success branch, shared by the first submit
  // and the retry path: a fresh temp booking + fresh clientSecret; the
  // previous unpaid Void booking is left to the TTL sweeper (the same as
  // cancelling and starting over today, minus the form loss).
  const handleCheckoutResult = (result: Awaited<ReturnType<typeof BookingService.checkout>>, opts: { payLater?: boolean, payDeposit?: boolean, payInFull?: boolean }) => {
    if (result.status === 200) {
      if (result.financialSnapshot) {
        setAmountDueNow(result.financialSnapshot.amountDueNowInPaymentCurrency)
      }
      if (opts.payLater) {
        clearCheckoutStorage()
        setVisible(false)
        setSuccess(true)
      }
      setBookingId(result.bookingId)
      setSessionId(result.sessionId)
      if (!opts.payLater && env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe) {
        setClientSecret(result.clientSecret || null)
      } else if (!opts.payLater) {
        setPayPalLoaded(true)
      }
    } else {
      helper.error()
    }
  }

  // R2-A04 - in-place retry after a payment failure: re-run the same
  // checkout call with the saved payload and the same success branch.
  // Resetting clientSecret re-enables the radios/switches and brings
  // back the BOOK button. Only rendered when paymentFailed is true,
  // i.e. no money was taken - never offered after a success.
  const retryPayment = async () => {
    if (!lastPayloadRef.current) {
      return
    }
    setPaymentFailed(false)
    setClientSecret(null)
    setPayPalLoaded(false)
    try {
      const result = await BookingService.checkout(lastPayloadRef.current)
      handleCheckoutResult(result, { payLater, payDeposit, payInFull })
    } catch (err) {
      const status = (err as { status?: number, response?: { status?: number, data?: unknown } })?.status
        ?? (err as { response?: { status?: number } })?.response?.status
      const body = (err as { response?: { data?: unknown } })?.response?.data
      const message = typeof body === 'string' ? body : (body && typeof body === 'object' ? `${(body as { code?: string }).code || ''} ${(body as { message?: string }).message || ''}` : '')
      if ((err as { code?: string })?.code === 'ECONNABORTED' || (err as { code?: string })?.code === 'ETIMEDOUT') { helper.error(err, strings.TIMEOUT_CHECK); return }
      // R2-A09 - the backend's plain-string body names the problem; map it.
      // Never claim "email already[ _]registered" unless the body says so (it
      // never does on this funnel - the guest branch reuses an existing user).
      if (status === 503 && /currency[ _]conversion/i.test(message)) {
        helper.error(err, strings.CHECKOUT_CURRENCY_UNAVAILABLE)
      } else if (status === 409) {
        // R7-28 — a 409 names the conflict: account[ _]mismatch (sign in
        // or correct the email), car just booked (pick new dates), or
        // a past[ _]pickup (pick new dates). Never a generic error.
        if (/account[ _]mismatch/i.test(message)) {
          helper.error(err, strings.CHECKOUT_ACCOUNT_MISMATCH)
        } else if (/car[ _]not[ _]bookable|car[ _]is[ _]no[ _]longer[ _]available|no[ _]longer[ _]available/i.test(message)) {
          helper.error(err, strings.CHECKOUT_CAR_JUST_BOOKED)
        } else if (/past[ _]pickup|pickup[ _]date[ _]is[ _]in[ _]the[ _]past/i.test(message)) {
          helper.error(err, strings.CHECKOUT_INVALID_DATES)
        } else {
          helper.error(err, strings.CHECKOUT_VALIDATION_ERROR)
        }
      } else if (/promo_/i.test(message)) {
        setPromoError(true)
        helper.error(err, strings.PROMO_INVALID)
      } else if (/extra_/i.test(message)) {
        helper.error(err, strings.EXTRA_OUT_OF_STOCK)
      } else if (status === 400) {
        if (/already[ _]registered/i.test(message)) {
          helper.error(err, strings.INVALID_REQUEST)
        } else if (/invalid[ _]driver[ _]information/i.test(message)) {
          helper.error(err, strings.CHECKOUT_INVALID_DRIVER)
        } else if (/minimum[ _]age/i.test(message)) {
          helper.error(err, strings.CHECKOUT_MINIMUM_AGE)
        } else if (/deposit[ _]payment[ _]is[ _]not[ _]available/i.test(message)) {
          helper.error(err, strings.CHECKOUT_DEPOSIT_UNAVAILABLE)
        } else if (/greater[ _]than[ _]zero/i.test(message)) {
          helper.error(err, strings.CHECKOUT_AMOUNT_INVALID)
        } else if (/booking[ _]time[ _]unconfirmed/i.test(message)) {
          helper.error(err, strings.CHECKOUT_MIDNIGHT_CONFIRM_REQUIRED)
        } else if (/invalid[ _]rental[ _]dates/i.test(message)) {
          helper.error(err, strings.CHECKOUT_INVALID_DATES)
        } else if (/pick[-_]up[ _]and[ _]drop[-_]off[ _]locations/i.test(message)) {
          helper.error(err, strings.CHECKOUT_LOCATIONS_INVALID)
        } else {
          helper.error(err, strings.CHECKOUT_VALIDATION_ERROR)
        }
      } else {
        helper.error(err)
      }
    }
  }

  const onSubmit = async (data: FormFields) => {
    setPayPalFailure(null)
    try {
      if (!car || !pickupLocation || !dropOffLocation || !from || !to) {
        helper.error()
        return
      }

      // Opfix27 A - a date-only link lands at 00:00; never contract
      // that placeholder (server: BOOKING_TIME_UNCONFIRMED) without
      // the customer's explicit confirm.
      if (midnightUnconfirmed && !midnightConfirmed) {
        helper.error(undefined, strings.CHECKOUT_MIDNIGHT_CONFIRM_REQUIRED)
        return
      }

      let recaptchaToken = ''
      if (reCaptchaLoaded) {
        recaptchaToken = await generateReCaptchaToken()
        if (!(await helper.verifyReCaptcha(recaptchaToken))) {
          recaptchaToken = ''
        }
      }

      if (env.RECAPTCHA_ENABLED && !recaptchaToken) {
        setRecaptchaError(true)
        return
      }

      if (car.supplier.licenseRequired && !license) {
        setLicenseRequired(true)
        return
      }

      setPaymentFailed(false)

      let driver: bookcarsTypes.User | undefined
      let _additionalDriver: bookcarsTypes.AdditionalDriver | undefined

      if (!authenticated) {
        driver = {
          email: data.email,
          phone: data.phone,
          fullName: data.fullName!,
          birthDate: data.birthDate,
          language: UserService.getLanguage(),
          license: license || undefined,
        }
      }

      const booking: bookcarsTypes.Booking = {
        supplier: car.supplier._id as string,
        car: car._id,
        driver: authenticated ? user?._id : undefined,
        pickupLocation: pickupLocation._id,
        dropOffLocation: dropOffLocation._id,
        from,
        to,
        status: bookcarsTypes.BookingStatus.Pending,
        cancellation: data.cancellation,
        amendments: data.amendments,
        theftProtection: data.theftProtection,
        collisionDamageWaiver: data.collisionDamageWaiver,
        fullInsurance: data.fullInsurance,
        additionalDriver,
        price: 0,
      }

      if (additionalDriver && data.additionalDriverBirthDate) {
        _additionalDriver = {
          fullName: data.additionalDriverFullName!,
          email: data.additionalDriverEmail!,
          phone: data.additionalDriverPhone!,
          birthDate: data.additionalDriverBirthDate,
        }
      }

      const paymentMode = payLater ? bookcarsTypes.CheckoutPaymentMode.PayLater
        : payDeposit ? bookcarsTypes.CheckoutPaymentMode.Deposit
          : payInFull ? bookcarsTypes.CheckoutPaymentMode.Full
            : bookcarsTypes.CheckoutPaymentMode.Rental
      const payload: bookcarsTypes.CheckoutPayload = {
        driver,
        booking,
        additionalDriver: _additionalDriver,
        paymentMode,
        currency: PaymentService.getCurrency(),
        paymentGateway: env.PAYMENT_GATEWAY,
        confirmMidnightTimes: midnightUnconfirmed && midnightConfirmed ? true : undefined,
        // R36 — code + ids only; amounts are server-computed.
        promoCode: appliedPromo?.code,
        extraSelections: extraSelections.length > 0 ? extraSelections : undefined,
      }

      lastPayloadRef.current = payload
      const result = await BookingService.checkout(payload)
      handleCheckoutResult(result, { payLater, payDeposit, payInFull })
    } catch (err) {
      const status = (err as { status?: number, response?: { status?: number, data?: unknown } })?.status
        ?? (err as { response?: { status?: number } })?.response?.status
      const body = (err as { response?: { data?: unknown } })?.response?.data
      const message = typeof body === 'string' ? body : (body && typeof body === 'object' ? `${(body as { code?: string }).code || ''} ${(body as { message?: string }).message || ''}` : '')
      // R2-A09 - the backend's plain-string body names the problem; map it.
      // Never claim "email already[ _]registered" unless the body says so (it
      // never does on this funnel - the guest branch reuses an existing user).
      if (status === 503 && /currency[ _]conversion/i.test(message)) {
        helper.error(err, strings.CHECKOUT_CURRENCY_UNAVAILABLE)
      } else if (status === 409) {
        // R7-28 — a 409 names the conflict: account[ _]mismatch (sign in
        // or correct the email), car just booked (pick new dates), or
        // a past[ _]pickup (pick new dates). Never a generic error.
        if (/account[ _]mismatch/i.test(message)) {
          helper.error(err, strings.CHECKOUT_ACCOUNT_MISMATCH)
        } else if (/car[ _]not[ _]bookable|car[ _]is[ _]no[ _]longer[ _]available|no[ _]longer[ _]available/i.test(message)) {
          helper.error(err, strings.CHECKOUT_CAR_JUST_BOOKED)
        } else if (/past[ _]pickup|pickup[ _]date[ _]is[ _]in[ _]the[ _]past/i.test(message)) {
          helper.error(err, strings.CHECKOUT_INVALID_DATES)
        } else {
          helper.error(err, strings.CHECKOUT_VALIDATION_ERROR)
        }
      } else if (status === 400) {
        if (/already[ _]registered/i.test(message)) {
          helper.error(err, strings.INVALID_REQUEST)
        } else if (/invalid[ _]driver[ _]information/i.test(message)) {
          helper.error(err, strings.CHECKOUT_INVALID_DRIVER)
        } else if (/minimum[ _]age/i.test(message)) {
          helper.error(err, strings.CHECKOUT_MINIMUM_AGE)
        } else if (/deposit[ _]payment[ _]is[ _]not[ _]available/i.test(message)) {
          helper.error(err, strings.CHECKOUT_DEPOSIT_UNAVAILABLE)
        } else if (/greater[ _]than[ _]zero/i.test(message)) {
          helper.error(err, strings.CHECKOUT_AMOUNT_INVALID)
        } else if (/booking[ _]time[ _]unconfirmed/i.test(message)) {
          helper.error(err, strings.CHECKOUT_MIDNIGHT_CONFIRM_REQUIRED)
        } else if (/invalid[ _]rental[ _]dates/i.test(message)) {
          helper.error(err, strings.CHECKOUT_INVALID_DATES)
        } else if (/pick[-_]up[ _]and[ _]drop[-_]off[ _]locations/i.test(message)) {
          helper.error(err, strings.CHECKOUT_LOCATIONS_INVALID)
        } else {
          helper.error(err, strings.CHECKOUT_VALIDATION_ERROR)
        }
      } else {
        helper.error(err)
      }
    }
  }

  const onError = () => {
    const firstErrorField = Object.keys(errors)[0] as keyof FormFields
    if (firstErrorField) {
      if (firstErrorField === 'birthDate' && birthDateRef.current) {
        birthDateRef.current.focus()
      }
      if (firstErrorField === 'additionalDriverBirthDate' && additionalDriverBirthDateRef.current) {
        additionalDriverBirthDateRef.current.focus()
      } else if (firstErrorField === 'additionalDriverEmail' && additionalDriverEmailRef.current) {
        additionalDriverEmailRef.current.focus()
      } else if (firstErrorField === 'additionalDriverPhone' && additionalDriverPhoneRef.current) {
        additionalDriverPhoneRef.current.focus()
      } else {
        setFocus(firstErrorField)
      }
    }
  }

  // R13-CX-04 — Retry for a failed load: clears the error and
  // re-runs the same load the Layout effect ran.
  const handleRetryLoad = () => {
    setLoadError(false)
    setConversionFallback(false)
    setLoadingPage(true)
    void loadCheckout(user)
  }

  const loadCheckout = async (_user?: bookcarsTypes.User) => {
    setConversionFallback(false)
    setUser(_user)
    setAuthenticated(_user !== undefined)
    setLanguage(UserService.getLanguage())

    // R9-09 - resolve the checkout inputs: checkout URL first, then
    // router state, then the sessionStorage backup written by Car.tsx.
    // The URL leg is what R2-A03 was missing: sessionStorage is
    // tab-scoped, so a refresh after reopening the tab still landed on
    // the dead-end page. Same order as the search page.
    const resolved = resolveCheckoutState({
      routerState: location.state,
      searchParams,
      storageRaw: readCheckoutBackupRaw(),
    })
    if (!resolved) {
      setNoMatch(true)
      return
    }

    const { carId, pickupLocationId, dropOffLocationId, from: _from, to: _to } = resolved

    let _car
    let _pickupLocation
    let _dropOffLocation

    try {
      _car = await CarService.getCar(carId)
      if (!_car) {
        setNoMatch(true)
        return
      }

      // R7-12 — a car in maintenance or stopped, or flagged
      // unavailable, is not bookable: show the no-match branch
      // instead of a form the backend will refuse (CAR_NOT_BOOKABLE).
      if (_car.operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance
        || _car.operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped
        || _car.available === false) {
        setNoMatch(true)
        return
      }

      _pickupLocation = await LocationService.getLocation(pickupLocationId)

      if (!_pickupLocation) {
        setNoMatch(true)
        return
      }

      // if (_pickupLocation.latitude && _pickupLocation.longitude) {
      //   const l = await helper.getLocation()
      //   if (l) {
      //     const d = bookcarsHelper.distance(_pickupLocation.latitude, _pickupLocation.longitude, l[0], l[1], 'K')
      //     setDistance(bookcarsHelper.formatDistance(d, UserService.getLanguage()))
      //   }
      // }

      if (dropOffLocationId !== pickupLocationId) {
        _dropOffLocation = await LocationService.getLocation(dropOffLocationId)
      } else {
        _dropOffLocation = _pickupLocation
      }

      if (!_dropOffLocation) {
        setNoMatch(true)
        return
      }

      const priceChangeRate = _car.supplier.priceChangeRate || 0
      // R13-CX-04 — FX fallback, mirroring Car.tsx R2-A14: a failed
      // conversion falls back to raw base-currency amounts with a
      // notice, instead of the bare load error. Only car/location
      // fetch failures still reach the error branch below.
      let _price: number
      let _oneWayFee = 0
      let _depositPrice = 0
      try {
        _price = await PaymentService.convertPrice(bookcarsHelper.calculateTotalPrice(_car, _from, _to, priceChangeRate))
        // R13-CX-01 — the fee applies only when drop-off differs from
        // pickup (the comparison already exists at :474); a
        // same-location guest previously saw an inflated total plus a
        // spurious fee row.
        _oneWayFee = (dropOffLocationId !== pickupLocationId && _car.oneWayFee) ? await PaymentService.convertPrice(_car.oneWayFee) : 0
        // Help+simplify (M-P0-4): display the same clamped deposit
        // the backend takes: clamp(deposit x (1+rate)) into
        // [1,500, 5,000] MAD (0 stays 0), then convert for display.
        const depositMad = _car.deposit > 0
          ? Math.min(5000, Math.max(1500, _car.deposit * (1 + priceChangeRate / 100)))
          : 0
        _depositPrice = depositMad > 0 ? await PaymentService.convertPrice(depositMad) : 0
      } catch {
        _price = bookcarsHelper.calculateTotalPrice(_car, _from, _to, priceChangeRate)
        _oneWayFee = (dropOffLocationId !== pickupLocationId && _car.oneWayFee) ? _car.oneWayFee : 0
        _depositPrice = _car.deposit > 0
          ? Math.min(5000, Math.max(1500, _car.deposit * (1 + priceChangeRate / 100)))
          : 0
        setConversionFallback(true)
      }

      const included = (val: number) => val === 0

      setCar(_car)
      setBaseOptionsPrice(_price)
      setPrice(_price + _oneWayFee)
      // R36 — extras picker catalogue (best-effort: no catalogue,
      // no picker; checkout itself is unaffected).
      PricingService.getPublicExtras(_car._id!)
        .then((extras) => setExtrasCatalogue(extras))
        .catch(() => setExtrasCatalogue([]))
      setOneWayFee(_oneWayFee)
      setDepositPrice(_depositPrice)
      setPickupLocation(_pickupLocation)
      setDropOffLocation(_dropOffLocation)
      setFrom(_from)
      setTo(_to)
      setValue('cancellation', included(_car.cancellation))
      setValue('amendments', included(_car.amendments))
      setValue('theftProtection', included(_car.theftProtection))
      setValue('collisionDamageWaiver', included(_car.collisionDamageWaiver))
      setValue('fullInsurance', included(_car.fullInsurance))
      setLicense(_user?.license || null)
      // R2-A03 - restore the saved form draft, but only when it belongs
      // to this same car: a draft from an earlier booking must not leak
      // its option choices into a different car's form.
      // R13-CX-10 - the licence file is never stored in the draft: when
      // a draft is restored and this supplier requires a licence the
      // guest has none on file for, warn now instead of at submit.
      let draftRestored = false
      try {
        const storedState = readCheckoutBackup()
        const draftRaw = sessionStorage.getItem('bc-checkout-form')
        if (storedState && draftRaw && storedState.carId === carId) {
          const draft = JSON.parse(draftRaw)
          reset({
            ...draft,
            birthDate: draft.birthDate ? new Date(draft.birthDate) : undefined,
            additionalDriverBirthDate: draft.additionalDriverBirthDate ? new Date(draft.additionalDriverBirthDate) : undefined,
          })
          draftRestored = true
        }
      } catch {
        // Corrupted storage counts as no draft.
      }
      if (draftRestored && _car.supplier.licenseRequired && !_user?.license) {
        setLicenseRestoreWarning(true)
      }
      setVisible(true)
    } catch (err) {
      helper.error(err)
      setLoadingPage(false)
      setLoadError(true)
    }
  }

  return (
    <>
      <Layout onLoad={loadCheckout} strict={false}>
        {!user?.blacklisted && visible && car && from && to && pickupLocation && dropOffLocation && (
          <>
            <div className="checkout">
              <Paper className="checkout-form" elevation={10}>
                <h1 className="checkout-form-title">{strings.BOOKING_HEADING}</h1>
                <form id="checkout-form" onSubmit={handleSubmit(onSubmit, onError)} noValidate>
                  <div>
                    {(
                      (pickupLocation.latitude && pickupLocation.longitude)
                      || (pickupLocation.parkingSpots && pickupLocation.parkingSpots.length > 0)
                    ) && (
                        <Map
                          position={[pickupLocation.latitude || Number(pickupLocation.parkingSpots![0].latitude), pickupLocation.longitude || Number(pickupLocation.parkingSpots![0].longitude)]}
                          initialZoom={10}
                          parkingSpots={pickupLocation.parkingSpots}
                          locations={[pickupLocation]}
                          className="map"
                        >
                          <ViewOnMapButton onClick={() => setOpenMapDialog(true)} />
                        </Map>
                      )}

                    <CarList
                      cars={[car]}
                      // pickupLocationName={pickupLocation.name}
                      // distance={distance}
                      hidePrice
                      sizeAuto
                      onLoad={() => setLoadingPage(false)}
                      hideSupplier={env.HIDE_SUPPLIERS}
                    />

                    <CheckoutOptions
                      car={car}
                      from={from}
                      to={to}
                      language={language}
                      clientSecret={clientSecret}
                      payPalLoaded={payPalLoaded}
                      onPriceChange={(value) => setBaseOptionsPrice(value)}
                      onAdManuallyCheckedChange={(value) => setAdManuallyChecked(value)}
                      onCancellationChange={(value) => setValue('cancellation', value)}
                      onAmendmentsChange={(value) => setValue('amendments', value)}
                      onTheftProtectionChange={(value) => setValue('theftProtection', value)}
                      onCollisionDamageWaiverChange={(value) => setValue('collisionDamageWaiver', value)}
                      onFullInsuranceChange={(value) => setValue('fullInsurance', value)}
                      onAdditionalDriverChange={(value) => setValue('additionalDriver', value)}
                    />

                    {extrasCatalogue.length > 0 && (
                      <div className="checkout-details-container">
                        <div className="checkout-info">
                          <CarIcon />
                          <span>{strings.EXTRAS}</span>
                        </div>
                        <div className="checkout-details">
                          {extrasCatalogue.map((extra) => (
                            <div className="checkout-detail" key={extra._id}>
                              <FormControlLabel
                                control={(
                                  <Checkbox
                                    checked={(selectedExtras[extra._id!] || 0) > 0}
                                    onChange={(e) => toggleExtra(extra._id!, e.target.checked)}
                                  />
                                )}
                                label={`${extra.name[language as 'fr' | 'ar' | 'en' | 'es'] || extra.name.fr || extra.name.en || ''} — ${bookcarsHelper.formatPrice(extra.price, commonStrings.CURRENCY, language)} ${extra.pricingMode === 'perDay' ? strings.EXTRA_PER_DAY : strings.EXTRA_PER_RENTAL}`}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="checkout-details-container">
                      <div className="checkout-info">
                        <CarIcon />
                        <span>{strings.PROMO_CODE}</span>
                      </div>
                      <div className="checkout-details">
                        <FormControl fullWidth margin="dense">
                          <InputLabel htmlFor="checkout-promoCode">{strings.PROMO_CODE}</InputLabel>
                          <OutlinedInput
                            id="checkout-promoCode"
                            type="text"
                            label={strings.PROMO_CODE}
                            value={promoCodeInput}
                            error={promoError}
                            onChange={(e) => {
                              setPromoCodeInput(e.target.value)
                              setPromoError(false)
                            }}
                          />
                          {promoError && <FormHelperText error>{strings.PROMO_INVALID}</FormHelperText>}
                          {appliedPromo && !promoError && (
                            <FormHelperText>{`${strings.PROMO_APPLIED}: ${appliedPromo.code} (-${bookcarsHelper.formatPrice(appliedPromo.discount, commonStrings.CURRENCY, language)})`}</FormHelperText>
                          )}
                        </FormControl>
                        {appliedPromo ? (
                          <Button
                            type="button"
                            onClick={() => {
                              setAppliedPromo(null)
                              setPromoCodeInput('')
                            }}
                          >
                            {strings.PROMO_REMOVE}
                          </Button>
                        ) : (
                          <Button type="button" disabled={promoChecking || !promoCodeInput.trim()} onClick={() => void applyPromoCode(promoCodeInput)}>{strings.PROMO_APPLY}</Button>
                        )}
                      </div>
                    </div>

                    {tierLines.length > 0 && (
                      <div className="checkout-details-container">
                        <div className="checkout-info">
                          <CarIcon />
                          <span>{strings.PRICE_BREAKDOWN}</span>
                        </div>
                        <div className="checkout-details">
                          {tierLines.map((line, index) => (
                            <div className="checkout-detail" key={`${line.label}-${index}`}>
                              <span className="checkout-detail-title">{`${tierLabel(line.label)} × ${line.quantity}`}</span>
                              <div className="checkout-detail-value">{bookcarsHelper.formatPrice(line.amount * (1 + (car.supplier.priceChangeRate || 0) / 100), commonStrings.CURRENCY, language)}</div>
                            </div>
                          ))}
                          {extrasTotal > 0 && (
                            <div className="checkout-detail">
                              <span className="checkout-detail-title">{strings.EXTRAS}</span>
                              <div className="checkout-detail-value">{bookcarsHelper.formatPrice(extrasTotal, commonStrings.CURRENCY, language)}</div>
                            </div>
                          )}
                          {appliedPromo && appliedPromo.discount > 0 && (
                            <div className="checkout-detail">
                              <span className="checkout-detail-title">{`${strings.PROMO_CODE} ${appliedPromo.code}`}</span>
                              <div className="checkout-detail-value">{`-${bookcarsHelper.formatPrice(appliedPromo.discount, commonStrings.CURRENCY, language)}`}</div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="checkout-details-container">
                      <div className="checkout-info">
                        <CarIcon />
                        <span>{strings.BOOKING_DETAILS}</span>
                      </div>
                      <div className="checkout-details">
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{strings.DAYS}</span>
                          <div className="checkout-detail-value">
                            {daysLabel}
                          </div>
                        </div>
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{commonStrings.PICK_UP_LOCATION}</span>
                          <div className="checkout-detail-value">{pickupLocation.name}</div>
                        </div>
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{commonStrings.DROP_OFF_LOCATION}</span>
                          <div className="checkout-detail-value">{dropOffLocation.name}</div>
                        </div>
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{strings.CAR}</span>
                          <div className="checkout-detail-value">{`${car.name} (${bookcarsHelper.formatPrice((price - oneWayFee) / days, commonStrings.CURRENCY, language)}${commonStrings.DAILY})`}</div>
                        </div>
                        {oneWayFee > 0 && (
                          <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                            <span className="checkout-detail-title">{strings.ONE_WAY_FEE}</span>
                            <div className="checkout-detail-value">{bookcarsHelper.formatPrice(oneWayFee, commonStrings.CURRENCY, language)}</div>
                          </div>
                        )}
                        {!env.HIDE_SUPPLIERS && (
                          <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                            <span className="checkout-detail-title">{commonStrings.SUPPLIER}</span>
                            <div className="checkout-detail-value">
                              <div className="car-supplier">
                                <SupplierLogo name={car.supplier.fullName} avatar={car.supplier.avatar} style={{ height: env.SUPPLIER_IMAGE_HEIGHT }} />
                                <span className="car-supplier-name">{car.supplier.fullName}</span>
                              </div>
                            </div>
                          </div>
                        )}
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{strings.COST}</span>
                          <div className="checkout-detail-value booking-price">{bookcarsHelper.formatPrice(price, commonStrings.CURRENCY, language)}</div>
                        </div>
                      </div>
                    </div>

                    <p className="checkout-help">{strings.RESERVED_MEANING}</p>
                    <p className="checkout-help">{strings.AFTER_SUBMIT_HELP}</p>

                    {!authenticated && (
                      <div className="driver-details">
                        <div className="checkout-info">
                          <DriverIcon />
                          <span>{strings.DRIVER_DETAILS}</span>
                        </div>
                        <div className="driver-details-form">
                          <FormControl fullWidth margin="dense">
                            <InputLabel className="required" htmlFor="checkout-fullName">{commonStrings.FULL_NAME}</InputLabel>
                            <OutlinedInput id="checkout-fullName"
                              {...register('fullName')}
                              type="text"
                              label={commonStrings.FULL_NAME}
                              required
                              error={!!errors.fullName}
                              autoComplete="name"
                            />
                            <FormHelperText>{strings.FULL_NAME_HELP}</FormHelperText>
                          </FormControl>
                          <FormControl fullWidth margin="dense">
                            <InputLabel className="required" htmlFor="checkout-email">{commonStrings.EMAIL}</InputLabel>
                            <OutlinedInput id="checkout-email"
                              // {...register('email')}
                              type="email"
                              label={commonStrings.EMAIL}
                              error={!!errors.email}
                              required
                              autoComplete="email"
                              onChange={(e) => {
                                if (errors.email) {
                                  clearErrors('email')
                                }
                                setEmailInfo(false)
                                setValue('email', e.target.value)
                              }}
                              onBlur={(e) => {
                                trigger('email')
                                setEmailInfo(isEmail(e.target.value))
                                if (reminderConsent && !reminderSaved) {
                                  captureReminder(e.target.value)
                                }
                              }}
                            />
                            <FormHelperText error={!!errors.email}>
                              {(errors.email && errors.email.message) || ''}
                              {(emailInfo && !errors.email && strings.EMAIL_INFO) || ''}
                            </FormHelperText>
                            <FormHelperText>{strings.ACCOUNT_DISCLOSURE}</FormHelperText>
                            <FormControlLabel
                              control={(
                                <Checkbox
                                  checked={reminderConsent}
                                  onChange={(e) => {
                                    setReminderConsent(e.target.checked)
                                    if (e.target.checked) {
                                      captureReminder(getValues('email') || '')
                                    }
                                  }}
                                  color="primary"
                                />
                              )}
                              label={waitlistStrings.REMINDER_CONSENT}
                            />
                            {reminderSaved && (
                              <FormHelperText>{waitlistStrings.REMINDER_SAVED}</FormHelperText>
                            )}
                          </FormControl>
                          <FormControl fullWidth margin="dense">
                            <InputLabel className="required" htmlFor="checkout-phone">{commonStrings.PHONE}</InputLabel>
                            <OutlinedInput id="checkout-phone"
                              // {...register('phone')}
                              type="tel"
                              label={commonStrings.PHONE}
                              error={!!errors.phone}
                              required
                              autoComplete="tel"
                              onChange={(e) => {
                                if (errors.phone) {
                                  clearErrors('phone')
                                }
                                setPhoneInfo(false)
                                setValue('phone', e.target.value)
                              }}
                              onBlur={(e) => {
                                trigger('phone')
                                setPhoneInfo(validatePhone(e.target.value))
                              }}
                            />
                            <FormHelperText error={!!errors.phone}>
                              {(errors.phone && errors.phone.message) || ''}
                              {(phoneInfo && strings.PHONE_INFO) || ''}
                            </FormHelperText>
                          </FormControl>
                          <FormControl fullWidth margin="dense">
                            <DatePicker
                              {...register('birthDate')}
                              ref={birthDateRef}
                              label={commonStrings.BIRTH_DATE}
                              variant="outlined"
                              required
                              onChange={(_birthDate) => {
                                if (errors.birthDate) {
                                  clearErrors('birthDate')
                                }
                                if (_birthDate) {
                                  setValue('birthDate', _birthDate, { shouldValidate: true })
                                } else {
                                  setValue('birthDate', undefined, { shouldValidate: true })
                                }
                              }}
                              language={language}
                            />
                            <FormHelperText error={!!errors.birthDate}>
                              {(errors.birthDate && errors.birthDate.message) || strings.BIRTH_DATE_HELP}
                            </FormHelperText>
                          </FormControl>

                          <div className="checkout-tos">
                            <FormControlLabel
                              control={(
                                <Checkbox
                                  {...register('tos')}
                                  onChange={(e) => {
                                    if (e.target.checked && errors.tos) {
                                      clearErrors('tos')
                                    }
                                  }}
                                  color="primary"
                                  inputProps={{ 'aria-label': commonStrings.TOS }}
                                />
                              )}
                              label={(
                                <Link href="/tos" target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                                  {commonStrings.TOS}
                                </Link>
                              )}
                            />
                            <FormHelperText error={!!errors.tos}>{errors.tos?.message || ''}</FormHelperText>
                          </div>

                          <SocialLogin reloadPage />
                        </div>
                      </div>
                    )}

                    {car.supplier.licenseRequired && (
                      <div className="driver-details">
                        <div className="checkout-info">
                          <LicenseIcon />
                          <span>{commonStrings.DRIVER_LICENSE}</span>
                        </div>
                        <div className="driver-details-form">
                          <DriverLicense
                            user={user}
                            variant="outlined"
                            onUpload={(filename) => {
                              if (filename) {
                                setLicenseRequired(false)
                                setLicenseRestoreWarning(false)
                              } else {
                                setLicenseRequired(true)
                              }
                              setLicense(filename)
                            }}
                            onDelete={() => {
                              setLicenseRequired(false)
                              setLicense(null)
                            }}
                            hideDelete={!!clientSecret || payPalLoaded}
                          />
                          {licenseRestoreWarning && (
                            <div className="license-restore-warning">{strings.LICENSE_REUPLOAD_WARNING}</div>
                          )}
                        </div>
                      </div>
                    )}

                    {(adManuallyChecked && additionalDriver) && (
                      <div className="driver-details">
                        <div className="checkout-info">
                          <DriverIcon />
                          <span>{csStrings.ADDITIONAL_DRIVER}</span>
                        </div>
                        <div className="driver-details-form">
                          <FormControl fullWidth margin="dense">
                            <InputLabel className="required" htmlFor="checkout-additionalDriverFullName">{commonStrings.FULL_NAME}</InputLabel>
                            <OutlinedInput id="checkout-additionalDriverFullName"
                              {...register('additionalDriverFullName')}
                              type="text"
                              label={commonStrings.FULL_NAME}
                              required={adRequired}
                              autoComplete="name"
                            />
                          </FormControl>
                          <FormControl fullWidth margin="dense">
                            <InputLabel className="required" htmlFor="checkout-additionalDriverEmail">{commonStrings.EMAIL}</InputLabel>
                            <OutlinedInput id="checkout-additionalDriverEmail"
                              // {...register('additionalDriverEmail')}
                              inputRef={additionalDriverEmailRef}
                              value={additionalDriverEmail}
                              type="email"
                              label={commonStrings.EMAIL}
                              error={!!errors.additionalDriverEmail}
                              required={adRequired}
                              autoComplete="email"
                              onChange={(e) => {
                                if (errors.additionalDriverEmail) {
                                  clearErrors('additionalDriverEmail')
                                }
                                setValue('additionalDriverEmail', e.target.value)
                              }}
                              onBlur={() => {
                                trigger('additionalDriverEmail')
                              }}
                            />
                            <FormHelperText error={!!errors.additionalDriverEmail}>
                              {(errors.additionalDriverEmail && errors.additionalDriverEmail.message) || ''}
                            </FormHelperText>
                          </FormControl>
                          <FormControl fullWidth margin="dense">
                            <InputLabel className="required" htmlFor="checkout-additionalDriverPhone">{commonStrings.PHONE}</InputLabel>
                            <OutlinedInput id="checkout-additionalDriverPhone"
                              // {...register('additionalDriverPhone')}
                              inputRef={additionalDriverPhoneRef}
                              value={additionalDriverPhone}
                              type="tel"
                              label={commonStrings.PHONE}
                              error={!!errors.additionalDriverPhone}
                              required={adRequired}
                              autoComplete="tel"
                              onChange={(e) => {
                                if (errors.additionalDriverPhone) {
                                  clearErrors('additionalDriverPhone')
                                }
                                setValue('additionalDriverPhone', e.target.value)
                              }}
                              onBlur={() => {
                                trigger('additionalDriverPhone')
                              }}
                            />
                            <FormHelperText error={!!errors.additionalDriverPhone}>
                              {(errors.additionalDriverPhone && errors.additionalDriverPhone.message) || ''}
                            </FormHelperText>
                          </FormControl>
                          <FormControl fullWidth margin="dense">
                            <DatePicker
                              {...register('additionalDriverBirthDate')}
                              ref={additionalDriverBirthDateRef}
                              label={commonStrings.BIRTH_DATE}
                              variant="outlined"
                              required={adRequired}
                              onChange={(_birthDate) => {
                                if (_birthDate) {
                                  setValue('additionalDriverBirthDate', _birthDate, { shouldValidate: true })
                                } else {
                                  setValue('additionalDriverBirthDate', undefined, { shouldValidate: true })
                                }
                              }}
                              language={language}
                            />
                            <FormHelperText error={!!errors.additionalDriverBirthDate}>
                              {(errors.additionalDriverBirthDate && errors.additionalDriverBirthDate.message) || strings.BIRTH_DATE_HELP}
                            </FormHelperText>
                          </FormControl>
                        </div>
                      </div>
                    )}

                    {/* Payment options */}

                    <div className="payment-options-container">
                      <div className="checkout-info">
                        <PaymentOptionsIcon />
                        <span>{strings.PAYMENT_OPTIONS}</span>
                      </div>
                      {!onlinePaymentAvailable && (
                        <div className="payment-online-unavailable" role="note">
                          <p>{strings.PAYMENT_ONLINE_UNAVAILABLE}</p>
                          <p>{strings.PAYMENT_WHATSAPP_CONFIRMATION}</p>
                        </div>
                      )}
                      <div className="payment-options">
                        <FormControl>
                          <RadioGroup
                            value={paymentModeValue}
                            onChange={(e) => {
                              setValue('payLater', e.target.value === 'payLater')
                              setValue('payDeposit', e.target.value === 'payDeposit')
                              setValue('payInFull', e.target.value === 'payInFull')
                            }}
                          >
                            {car.supplier.payLater && (
                              <FormControlLabel
                                value="payLater"
                                control={<Radio />}
                                disabled={!!clientSecret || payPalLoaded}
                                className={clientSecret || payPalLoaded ? 'payment-radio-disabled' : ''}
                                label={(
                                  <span className="payment-button">
                                    <span>{strings.PAY_LATER}</span>
                                    <span className="payment-info">{strings.PAY_LATER_INFO}</span>
                                  </span>
                                )}
                              />
                            )}
                            {
                              car.deposit > 0 && (
                                <FormControlLabel
                                  value="payDeposit"
                                  control={<Radio />}
                                  disabled={onlineRadioDisabled}
                                  className={onlineRadioDisabled ? 'payment-radio-disabled' : ''}
                                  label={(
                                    <span className="payment-button">
                                      <span>{strings.PAY_DEPOSIT}</span>
                                      <span className="payment-info">{strings.PAY_DEPOSIT_INFO}</span>
                                    </span>
                                  )}
                                />
                              )
                            }
                            {
                              depositPrice > 0 && (
                                <FormControlLabel
                                  value="payOnline"
                                  control={<Radio />}
                                  disabled={onlineRadioDisabled}
                                  className={onlineRadioDisabled ? 'payment-radio-disabled' : ''}
                                  label={(
                                    <span className="payment-button">
                                      <span>{strings.PAY_ONLINE}</span>
                                      <span className="payment-info">{strings.PAY_ONLINE_INFO}</span>
                                      {depositPrice > 0 && (
                                        <span className="payment-info">{strings.PAY_ONLINE_DEPOSIT_DUE.replace('{amount}', bookcarsHelper.formatPrice(depositPrice, commonStrings.CURRENCY, language))}</span>
                                      )}
                                    </span>
                                  )}
                                />
                              )
                            }
                            <FormControlLabel
                              value="payInFull"
                              control={<Radio />}
                              disabled={onlineRadioDisabled}
                              className={onlineRadioDisabled ? 'payment-radio-disabled' : ''}
                              label={(
                                <span className="payment-button">
                                  <span>{strings.PAY_IN_FULL}</span>
                                  <span className="payment-info">{strings.PAY_IN_FULL_INFO}</span>
                                </span>
                              )}
                            />
                          </RadioGroup>
                        </FormControl>
                      </div>
                    </div>

                    <p className="checkout-help">{strings.DEPOSIT_HELP}</p>

                    {/* Checkout checklist */}

                    <div className="checkout-details-container">
                      <div className="checkout-info">
                        <ChecklistIcon />
                        <span>{strings.PICK_UP_CHECKLIST_TITLE}</span>
                      </div>
                      <div className="checkout-details">
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{strings.PICK_UP_CHECKLIST_ARRIVE_ON_TIME_TITLE}</span>
                          <div className="checkout-detail-value checklist-content">
                            {strings.PICK_UP_CHECKLIST_ARRIVE_ON_TIME_CONTENT}
                          </div>
                        </div>
                        <div className="checkout-detail" style={{ height: bookingDetailHeight }}>
                          <span className="checkout-detail-title">{strings.PICK_UP_CHECKLIST_DOCUMENTS_TITLE}</span>
                          <div className="checkout-detail-value checklist-content">
                            {strings.PICK_UP_CHECKLIST_DOCUMENTS_CONTENT}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Total price */}

                    {/* R9-08 - one row per label/amount pair; the deposit
                        is a sibling row, never nested inside the price. */}
                    {/* UX-01 / UX-01b — the first summary row is ALWAYS the
                        rental price ("Price for N Days" = price, rental
                        only). It used to show totalAmount behind a label
                        that flipped with the payment option: pay-in-full
                        showed price + deposit under the rental label, and
                        pay-deposit relabelled the row "Deposit" so the
                        rental price was never labelled. The deposit is a
                        sibling row of its own (below), never folded into
                        this one. totalAmount is untouched — the sticky bar
                        still uses it as the amount due now. */}
                    <div className="payment-info">
                      <div className="payment-info-row">
                        <div className="payment-info-title">
                          {`${strings.PRICE_FOR} ${days} ${days > 1 ? strings.DAYS : strings.DAY}`}
                        </div>
                        <div className="payment-info-price">
                          {
                            bookcarsHelper.formatPrice(
                              price,
                              commonStrings.CURRENCY,
                              language,
                            )
                          }
                        </div>
                      </div>
                      {/* R13-CX-03 — one explicit "Total due now" row in every
                          payment mode, using the already-computed
                          totalAmount (payLater still shows 0). The
                          payLater-only DUE_NOW-0 row is subsumed. */}
                      <div className="payment-info-row">
                        <div className="payment-info-title">{strings.DUE_NOW}</div>
                        <div className="payment-info-price">
                          {bookcarsHelper.formatPrice(payLater ? 0 : totalAmount, commonStrings.CURRENCY, language)}
                        </div>
                      </div>
                      <div className="payment-info-row">
                        <div className="payment-info-title">{strings.RENT_DUE_AT_PICKUP}</div>
                        <div className="payment-info-price">{bookcarsHelper.formatPrice(rentDueAtPickup, commonStrings.CURRENCY, language)}</div>
                      </div>
                      {depositPrice > 0 && (
                        <div className="payment-info-row">
                          <div className="payment-info-title">{payInFull || payDeposit ? strings.DEPOSIT_INCLUDED : strings.DEPOSIT_DUE_AT_PICKUP}</div>
                          <div className="payment-info-price">{bookcarsHelper.formatPrice(depositPrice, commonStrings.CURRENCY, language)}</div>
                        </div>
                      )}
                      <div className="payment-info-row">
                        <div className="payment-info-title">{strings.DUE_AT_PICKUP}</div>
                        <div className="payment-info-price">{bookcarsHelper.formatPrice(dueAtPickupAmount, commonStrings.CURRENCY, language)}</div>
                      </div>
                      {/* R12-NEW-04 — the D2 rule was on car cards only
                          (UX-07); a customer landing directly on checkout
                          never saw the cancellation terms. */}
                      <div className="payment-info-row">
                        <div className="payment-info-title">{strings.CANCELLATION_POLICY}</div>
                      </div>
                      <div className="payment-info-row">
                        <div className="payment-info-title">{strings.HELP_CHECKOUT_EQUATION}</div>
                      </div>
                      {conversionFallback && (
                        <div className="price-conversion-fallback">{csStrings.PRICES_IN_BASE_CURRENCY}</div>
                      )}
                    </div>

                    {(!car.supplier.payLater || !payLater) && (
                      env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe
                        ? (
                          clientSecret && (
                            <div className="payment-options-container">
                              <EmbeddedCheckoutProvider
                                stripe={stripePromise}
                                options={{ clientSecret }}
                              >
                                <EmbeddedCheckout />
                              </EmbeddedCheckoutProvider>
                            </div>
                          )
                        )
                        : payPalLoaded ? (
                          <div className="payment-options-container">
                            <PayPalButtons
                              createOrder={async () => {
                                try {
                                  if (!bookingId) {
                                    console.error('Missing bookingId before PayPal order creation')
                                    return ''
                                  }
                                  const name = bookcarsHelper.truncateString(car.name, PayPalService.ORDER_NAME_MAX_LENGTH)
                                  const _description = `${car.name} - ${daysLabel} - ${pickupLocation._id === dropOffLocation._id ? pickupLocation.name : `${pickupLocation.name} - ${dropOffLocation.name}`}`
                                  const description = bookcarsHelper.truncateString(_description, PayPalService.ORDER_DESCRIPTION_MAX_LENGTH)
                                  const orderId = await PayPalService.createOrder(bookingId!, name, description)
                                  return orderId || ''
                                } catch (err) {
                                  setPaymentFailed(true)
                                  setPayPalFailure({ kind: 'order-failed' })
                                  helper.error(err)
                                  return ''
                                }
                              }}
                              onApprove={async (data, actions) => {
                                try {
                                  setPayPalProcessing(true)
                                  await actions.order?.capture()
                                  const { orderID } = data
                                  const { status } = await PayPalService.checkOrder(bookingId!, orderID)
                                  if (status === 200) {
                                    clearCheckoutStorage()
                                    setVisible(false)
                                    setSuccess(true)
                                  } else {
                                    setPaymentFailed(true)
                                    setPayPalFailure({ kind: 'not-charged' }) // non-200 via checkOrder resolve is unreachable in practice (axios rejects); kept for safety
                                  }
                                } catch (err) {
                                  const status = (err as any)?.response?.status as number | undefined
                                  const rawMessage = (err as any)?.response?.data; const message = typeof rawMessage === 'string' ? rawMessage : (rawMessage && typeof rawMessage === 'object' ? `${rawMessage.code || ''} ${rawMessage.message || ''}` : undefined)
                                  setPaymentFailed(true)
                                  // 204 / 400 -> nothing was kept by the backend (no capture, or the
                                  // capture was refunded before answering): safe to retry (item 5).
                                  // 409 with 'was refunded' -> money taken then returned: retry allowed.
                                  // 409 'no verified capture' / 500 / 503 -> money state needs a human:
                                  // no in-place retry, show the support-review message.
                                  if (status === 204 || status === 400) {
                                    setPayPalFailure({ kind: 'not-charged' })
                                  } else if (status === 409 && /was[ _]refunded|REFUNDED/i.test(message || '')) {
                                    setPayPalFailure({ kind: 'refunded' })
                                  } else {
                                    setPayPalFailure({ kind: 'support-review', backendMessage: typeof rawMessage === 'object' && rawMessage ? rawMessage.message : message })
                                  }
                                  helper.error(err) // keep the existing toast; the inline message below carries the meaning
                                } finally {
                                  setPayPalProcessing(false)
                                }
                              }}
                              onInit={() => {
                                setPayPalInit(true)
                              }}
                              onCancel={() => {
                                setPayPalProcessing(false)
                                setPaymentFailed(true)
                                setPayPalFailure({ kind: 'cancelled' })
                              }}
                              onError={() => {
                                setPayPalProcessing(false)
                                setPaymentFailed(true)
                                setPayPalFailure({ kind: 'error' })
                              }}
                            />
                          </div>
                        ) : null
                    )}
                    {midnightUnconfirmed && (
                      <FormControlLabel
                        control={<Checkbox checked={midnightConfirmed} onChange={(e) => setMidnightConfirmed(e.target.checked)} />}
                        label={strings.CHECKOUT_MIDNIGHT_CONFIRM_LABEL}
                        sx={{ minHeight: 44 }}
                      />
                    )}
                    <div className="checkout-buttons">
                      {(
                        (env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe && !clientSecret)
                        || (env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.PayPal && !payPalInit)
                        || payLater) && (
                          <Button
                            type="submit"
                            variant="contained"
                            className="btn-checkout btn-margin-bottom"
                            disabled={isSubmitting || (payPalLoaded && !payPalInit) || (!onlinePaymentAvailable && !payLater)}
                          >
                            {
                              (isSubmitting || (payPalLoaded && !payPalInit))
                                ? <CircularProgress color="inherit" size={24} />
                                : bookLabel
                            }
                          </Button>
                        )}
                      <Button
                        variant="outlined"
                        color="primary"
                        className="btn-cancel btn-margin-bottom"
                        onClick={async () => {
                          try {
                            if (bookingId && sessionId) {
                              //
                              // Delete temporary booking on cancel.
                              // Otherwise, temporary bookings are
                              // automatically deleted through a TTL index.
                              //
                              await BookingService.deleteTempBooking(bookingId, sessionId)
                            }
                            if (!authenticated && license) {
                              await UserService.deleteTempLicense(license)
                            }
                          } catch (err) {
                            helper.error(err)
                          } finally {
                            clearCheckoutStorage()
                            navigate('/')
                          }
                        }}
                      >
                        {commonStrings.CANCEL}
                      </Button>
                    </div>
                  </div>
                  <div className="form-error">
                    {paymentFailed && !payPalFailure && <Error message={strings.PAYMENT_FAILED} />}
                    {paymentFailed && payPalFailure?.kind === 'not-charged' && <Error message={strings.PAYPAL_NOT_CHARGED} />}
                    {paymentFailed && payPalFailure?.kind === 'refunded' && <Error message={strings.PAYPAL_REFUNDED} />}
                    {paymentFailed && payPalFailure?.kind === 'support-review' && <Error message={strings.PAYPAL_SUPPORT_REVIEW} />}
                    {paymentFailed && payPalFailure?.kind === 'cancelled' && <Error message={strings.PAYPAL_CANCELLED} />}
                    {paymentFailed && payPalFailure?.kind === 'error' && <Error message={strings.PAYPAL_ERROR} />}
                    {paymentFailed && payPalFailure?.kind === 'order-failed' && <Error message={strings.PAYPAL_ORDER_FAILED} />}
                    {paymentFailed && (!payPalFailure || payPalFailure.kind !== 'support-review') && <Button variant="outlined" onClick={retryPayment}>{strings.TRY_AGAIN}</Button>}
                    {recaptchaError && <Error message={commonStrings.RECAPTCHA_ERROR} />}
                    {licenseRequired && <Error message={strings.LICENSE_REQUIRED} />}
                  </div>
                </form>
              </Paper>
            </div>

            {((env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.Stripe && !clientSecret)
              || (env.PAYMENT_GATEWAY === bookcarsTypes.PaymentGateway.PayPal && !payPalInit)
              || payLater) && (
              <div className="checkout-sticky-bar">
                <div className="checkout-sticky-bar-info">
                  <span className="checkout-sticky-bar-total">
                    {`${strings.DUE_NOW}: ${bookcarsHelper.formatPrice(dueNowAmount, commonStrings.CURRENCY, language)} · ${strings.DUE_AT_PICKUP}: ${bookcarsHelper.formatPrice(dueAtPickupAmount, commonStrings.CURRENCY, language)}`}
                  </span>
                  {depositPrice > 0 && (
                    <span className="checkout-sticky-bar-deposit">
                      {`(${strings.CAUTION_AT_PICKUP}: ${bookcarsHelper.formatPrice(cautionDueAtPickup, commonStrings.CURRENCY, language)})`}
                    </span>
                  )}
                </div>
                <Button
                  type="submit"
                  form="checkout-form"
                  variant="contained"
                  className="btn-checkout"
                  disabled={isSubmitting || (payPalLoaded && !payPalInit) || (!onlinePaymentAvailable && !payLater)}
                >
                  {bookLabel}
                </Button>
              </div>
            )}

            <Footer />
          </>
        )}

        {user?.blacklisted && <Unauthorized />}

        {noMatch && <NoMatch hideHeader variant="lost-search" />}

        {loadError && <Error message={commonStrings.GENERIC_ERROR} onRetry={handleRetryLoad} homeLink />}

        {success && bookingId && (
          <CheckoutStatus
            bookingId={bookingId}
            language={language}
            payLater={payLater}
            sessionId={sessionId}
            status="success"
            className="status"
          />
        )}

        {payPalProcessing && <Backdrop text={strings.CHECKING} />}

        <MapDialog
          pickupLocation={pickupLocation}
          openMapDialog={openMapDialog}
          onClose={() => setOpenMapDialog(false)}
        />
      </Layout>

      {loadingPage && !noMatch && <Progress />}
    </>
  )
}

export default Checkout