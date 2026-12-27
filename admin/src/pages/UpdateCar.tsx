import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Input,
  InputLabel,
  FormControl,
  Button,
  Paper,
  FormControlLabel,
  Switch,
  TextField,
  FormHelperText,
  Select,
  MenuItem,
  Alert,
} from '@mui/material'
import { Info as InfoIcon } from '@mui/icons-material'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as csStrings } from '@/lang/cars'
import { strings } from '@/lang/create-car'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { FinancingGuide, DepositFranchiseGuide } from '@/components/CarMoneyGuide'
import { visuallyHidden } from '@mui/utils'
import * as CarService from '@/services/CarService'
import * as helper from '@/utils/helper'
import Error from './Error'
import ErrorMessage from '@/components/Error'
import Backdrop from '@/components/SimpleBackdrop'
import NoMatch from './NoMatch'
import Avatar from '@/components/Avatar'
import SupplierSelectList from '@/components/SupplierSelectList'
import LocationSelectList from '@/components/LocationSelectList'
import CarTypeList from '@/components/CarTypeList'
import GearboxList from '@/components/GearboxList'
import SeatsList from '@/components/SeatsList'
import DoorsList from '@/components/DoorsList'
import FuelPolicyList from '@/components/FuelPolicyList'
import MultimediaList from '@/components/MultimediaList'
import CarRangeList from '@/components/CarRangeList'
import DateBasedPriceEditList from '@/components/DateBasedPriceEditList'
import DatePicker from '@/components/DatePicker'
import CarMedia from '@/components/CarMedia'
import CarExpensesSection from '@/components/CarExpensesSection'
import { findCarPaperObligation } from '@/utils/carPaperObligations'
import * as RecurringObligationService from '@/services/RecurringObligationService'
import { Option, Supplier } from '@/models/common'
import { schema, FormFields, DateBasedPrice } from '@/models/CarForm'

import '@/assets/css/create-car.css'

const UpdateCar = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const accessDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ManageFleet)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [isSupplier, setIsSupplier] = useState(false)
  const [car, setCar] = useState<bookcarsTypes.Car>()
  const [noMatch, setNoMatch] = useState(false)
  const [loading, setLoading] = useState(false)
  const [visible, setVisible] = useState(false)
  const [formError, setFormError] = useState(false)
  const [imageRequired, setImageRequired] = useState(false)
  const [imageSizeError, setImageSizeError] = useState(false)
  const [image, setImage] = useState('')

  // Initialize react-hook-form
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
    setValue,
    register,
    clearErrors,
    setFocus,
  } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onBlur',
    defaultValues: {
      name: '',
      licensePlate: '',
      // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance policy.
      make: '',
      model: '',
      year: '',
      odometerKm: '',
      insuranceProvider: '',
      insurancePolicyNumber: '',
      insuranceType: bookcarsTypes.CarInsuranceType.TousRisques,
      franchiseAmount: '5000',
      franchiseReducedAmount: '2000',
      franchiseBuybackDailyRate: '70',
      supplier: undefined,
      minimumAge: String(env.MINIMUM_AGE),
      locations: [],
      dailyPrice: '',
      discountedDailyPrice: '',
      hourlyPrice: '',
      discountedHourlyPrice: '',
      biWeeklyPrice: '',
      discountedBiWeeklyPrice: '',
      weeklyPrice: '',
      discountedWeeklyPrice: '',
      monthlyPrice: '',
      discountedMonthlyPrice: '',
      deposit: '',
      available: true,
      // Fleet statuses (scorecard #15): operator-set state of the car.
      operationalStatus: bookcarsTypes.CarOperationalStatus.InService,
      fullyBooked: false,
      comingSoon: false,
      blockOnPay: true,
      type: '',
      gearbox: '',
      seats: '',
      doors: '',
      aircon: false,
      mileage: '',
      fuelPolicy: '',
      cancellation: '',
      amendments: '',
      theftProtection: '',
      collisionDamageWaiver: '',
      fullInsurance: '',
      additionalDriver: '',
      range: '',
      multimedia: [],
      rating: '',
      co2: '',
      tankCapacityLitres: '',
      financingType: '',
      financingPurchasePrice: '',
      financingLender: '',
      financingInstalmentAmount: '',
      financingDownPayment: '',
      financingDurationMonths: '',
      financingFirstDueDate: null,
      financingNextDueDate: null,
      financingRemainingAmount: '',
      financingAutoDebit: false,
      insuranceExpiryDate: null,
      technicalInspectionExpiryDate: null,
      vignetteExpiryDate: null,
      insuranceAmount: '',
      technicalInspectionAmount: '',
      vignetteAmount: '',
      gpsAmount: '',
      gpsNextDueDate: null,
      otherDocumentExpiryDate: null,
      garageName: '',
      garageSince: null,
      garageExpectedBack: null,
      isDateBasedPrice: false,
      dateBasedPrices: [],
    }
  })

  // Use watch to track form values
  const supplier = useWatch({ control, name: 'supplier' })
  const locations = useWatch({ control, name: 'locations' })
  const isDateBasedPrice = useWatch({ control, name: 'isDateBasedPrice' })
  const dateBasedPrices = useWatch({ control, name: 'dateBasedPrices' })
  const range = useWatch({ control, name: 'range' })
  const multimedia = useWatch({ control, name: 'multimedia' })
  const available = useWatch({ control, name: 'available' })
  // Fleet statuses (scorecard #15): operator-set state of the car.
  const operationalStatus = useWatch({ control, name: 'operationalStatus' })
  const fullyBooked = useWatch({ control, name: 'fullyBooked' })
  const comingSoon = useWatch({ control, name: 'comingSoon' })
  const blockOnPay = useWatch({ control, name: 'blockOnPay' })
  const type = useWatch({ control, name: 'type' })
  const gearbox = useWatch({ control, name: 'gearbox' })
  const seats = useWatch({ control, name: 'seats' })
  const doors = useWatch({ control, name: 'doors' })
  const fuelPolicy = useWatch({ control, name: 'fuelPolicy' })
  const aircon = useWatch({ control, name: 'aircon' })
  const financingType = useWatch({ control, name: 'financingType' })
  const financingAutoDebit = useWatch({ control, name: 'financingAutoDebit' })
  const financingFirstDueDate = useWatch({ control, name: 'financingFirstDueDate' })
  const financingNextDueDate = useWatch({ control, name: 'financingNextDueDate' })
  const insuranceExpiryDate = useWatch({ control, name: 'insuranceExpiryDate' })
  const insuranceType = useWatch({ control, name: 'insuranceType' })
  const depositWatch = useWatch({ control, name: 'deposit' })
  const franchiseWatch = useWatch({ control, name: 'franchiseAmount' })
  const franchiseApplies = insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise
  const depositBelowFranchise = franchiseApplies && Number(franchiseWatch) > 0 && depositWatch !== '' && Number(depositWatch) < Number(franchiseWatch)
  const franchiseReducedWatch = useWatch({ control, name: 'franchiseReducedAmount' })
  const franchiseReducedInvalid = franchiseApplies && Number(franchiseWatch) > 0 && franchiseReducedWatch !== '' && Number(franchiseReducedWatch) >= Number(franchiseWatch)
  const technicalInspectionExpiryDate = useWatch({ control, name: 'technicalInspectionExpiryDate' })
  const vignetteExpiryDate = useWatch({ control, name: 'vignetteExpiryDate' })

  // 26 Dec 2026 compact papers: one row per paper owns its date.
  const handlePaperExpiryChange = (kind: bookcarsTypes.CarDocumentKind, date: Date | null) => {
    if (kind === bookcarsTypes.CarDocumentKind.Insurance) {
      setValue('insuranceExpiryDate', date)
    } else if (kind === bookcarsTypes.CarDocumentKind.TechnicalInspection) {
      setValue('technicalInspectionExpiryDate', date)
    } else if (kind === bookcarsTypes.CarDocumentKind.Vignette) {
      setValue('vignetteExpiryDate', date)
    } else if (kind === bookcarsTypes.CarDocumentKind.Other) {
      setValue('otherDocumentExpiryDate', date)
    }
  }
  // 26 Dec 2026 (adjusted C): paper/GPS amounts + GPS next due.
  const insuranceAmount = useWatch({ control, name: 'insuranceAmount' })
  const technicalInspectionAmount = useWatch({ control, name: 'technicalInspectionAmount' })
  const vignetteAmount = useWatch({ control, name: 'vignetteAmount' })
  const gpsAmount = useWatch({ control, name: 'gpsAmount' })
  const gpsNextDueDate = useWatch({ control, name: 'gpsNextDueDate' })
  const otherDocumentExpiryDate = useWatch({ control, name: 'otherDocumentExpiryDate' })
  const handlePaperAmountChange = (key: 'insurance' | 'technicalInspection' | 'vignette' | 'gps', value: string) => {
    if (key === 'insurance') {
      setValue('insuranceAmount', value)
    } else if (key === 'technicalInspection') {
      setValue('technicalInspectionAmount', value)
    } else if (key === 'vignette') {
      setValue('vignetteAmount', value)
    } else {
      setValue('gpsAmount', value)
    }
  }
  // Scorecard #17: garage block.
  const garageSince = useWatch({ control, name: 'garageSince' })
  const garageExpectedBack = useWatch({ control, name: 'garageExpectedBack' })
  const garageNameWatch = useWatch({ control, name: 'garageName' })
  const [showGarageFields, setShowGarageFields] = useState(false)
  // Buyback fields hidden until needed (user 22 Dec 2026): Morocco
  // daily work uses the fixed franchise amount only. Values stay in
  // the form and still save; CDW insurance type auto-shows them.
  const [showBuybackFields, setShowBuybackFields] = useState(false)
  const hasGarage = !!(garageNameWatch || garageSince || garageExpectedBack)
  const financingPurchasePriceWatch = useWatch({ control, name: 'financingPurchasePrice' })
  const financingDownPaymentWatch = useWatch({ control, name: 'financingDownPayment' })
  const financingInstalmentWatch = useWatch({ control, name: 'financingInstalmentAmount' })
  const financingDurationWatch = useWatch({ control, name: 'financingDurationMonths' })
  const showLoanFields = !!financingType && financingType !== bookcarsTypes.CarFinancingType.Cash
  // 27 Dec 2026: the collapsed More opens itself only to reveal
  // a validation error inside it.
  const moreHasErrors = !!(errors.financingPurchasePrice || errors.financingInstalmentAmount
    || errors.financingDownPayment || errors.financingDurationMonths || errors.financingRemainingAmount
    || errors.franchiseAmount || errors.franchiseReducedAmount || errors.franchiseBuybackDailyRate)
  // 22 Dec arrears: recorded Loan payment total from getCar, so the
  // summary shows real arrears instead of assuming every past
  // instalment was paid. Undefined until the car loads.
  const [financingPaidAmount, setFinancingPaidAmount] = useState<number | undefined>(undefined)
  const loanSchedule = bookcarsHelper.financingSchedule({
    type: (financingType || undefined) as bookcarsTypes.CarFinancingType | undefined,
    purchasePrice: financingPurchasePriceWatch ? Number(financingPurchasePriceWatch) : undefined,
    downPayment: financingDownPaymentWatch ? Number(financingDownPaymentWatch) : undefined,
    instalmentAmount: financingInstalmentWatch ? Number(financingInstalmentWatch) : undefined,
    durationMonths: financingDurationWatch ? Number(financingDurationWatch) : undefined,
    firstDueDate: financingFirstDueDate || undefined,
    autoDebit: financingAutoDebit || undefined,
  }, new Date(), financingPaidAmount)

  const handleBeforeUpload = () => {
    setLoading(true)
  }

  const handleImageChange = (_image: string) => {
    setLoading(false)
    setImage(_image as string)

    if (_image !== null) {
      setImageRequired(false)
    }
  }

  const handleImageValidate = (valid: boolean) => {
    if (!valid) {
      setImageSizeError(true)
      setImageRequired(false)
      setFormError(false)
      setLoading(false)
    } else {
      setImageSizeError(false)
      setImageRequired(false)
      setFormError(false)
    }
  }

  const extraToString = (extra: number) => (extra === -1 ? '' : String(extra))

  const extraToNumber = (extra?: string) => (extra === undefined || extra === '' ? -1 : Number(extra))

  const getPrice = (price: string) => (price && Number(price)) || null

  const getPriceAsString = (price?: number | null) => (price && price.toString()) || ''

  const onSubmit = async (data: FormFields) => {
    try {
      if (!car || !supplier) {
        helper.error()
        return
      }

      if (data.licensePlate && data.licensePlate !== car.licensePlate) {
        // F5b (F5a §7 edge): scope the pre-flight to the target
        // supplier — the server rule is per-agency.
        const res = await CarService.validateCarLicensePlate(car._id!, data.licensePlate, supplier._id)
        if (res === 204) {
          helper.error(null, strings.LICENSE_PLATE_ALREADY_EXISTS)
          return
        }
      }

      // GA-PAR-08: financing payload — when any financing field is set,
      // send the whole block (empty sub-fields as null, which clears them
      // server-side); when every field was cleared and the car had a
      // block, send null to clear the block; when the car never had one
      // and nothing was entered, omit the block entirely.
      // 22 Dec guide: Cash / no type = no loan tracking. Loan fields
      // are sent as null (cleared server-side) even if stale values
      // are still in the hidden form fields, so switching a loan car
      // to Cash really stops dashboard/reminder tracking.
      const isLoanFinancing = !!data.financingType && data.financingType !== bookcarsTypes.CarFinancingType.Cash
      const hasFinancingInput = !!(data.financingType || data.financingPurchasePrice
        || (isLoanFinancing && (data.financingLender || data.financingInstalmentAmount
          || data.financingDownPayment || data.financingDurationMonths || data.financingFirstDueDate || data.financingNextDueDate
          || data.financingRemainingAmount || data.financingAutoDebit)))
      const financingPayload: bookcarsTypes.CarFinancingPayload | null | undefined = hasFinancingInput
        ? {
          type: data.financingType || null,
          purchasePrice: data.financingPurchasePrice ? Number(data.financingPurchasePrice) : null,
          lender: isLoanFinancing ? data.financingLender || null : null,
          instalmentAmount: isLoanFinancing && data.financingInstalmentAmount ? Number(data.financingInstalmentAmount) : null,
          downPayment: isLoanFinancing && data.financingDownPayment ? Number(data.financingDownPayment) : null,
          durationMonths: isLoanFinancing && data.financingDurationMonths ? Number(data.financingDurationMonths) : null,
          firstDueDate: isLoanFinancing ? data.financingFirstDueDate || null : null,
          nextDueDate: isLoanFinancing ? data.financingNextDueDate || null : null,
          remainingAmount: isLoanFinancing && data.financingRemainingAmount ? Number(data.financingRemainingAmount) : null,
          autoDebit: isLoanFinancing ? data.financingAutoDebit ?? false : false,
        }
        : (car.financing ? null : undefined)

      // Scorecard #17: garage payload — when any garage field is set,
      // send the whole block (empty sub-fields as null, which clears them
      // server-side); when every field was cleared and the car had a
      // block, send null to clear the block; when the car never had one
      // and nothing was entered, omit the block entirely.
      const hasGarageInput = !!(data.garageName || data.garageSince || data.garageExpectedBack)
      const garagePayload: bookcarsTypes.CarGaragePayload | null | undefined = hasGarageInput
        ? {
          garageName: data.garageName || null,
          since: data.garageSince || null,
          expectedBack: data.garageExpectedBack || null,
        }
        : (car.garage ? null : undefined)

      // Oil/filter km: `service` omitted below so stored data is
      // untouched; maintenance schedules are the source of truth.
      const payload: bookcarsTypes.UpdateCarPayload = {
        loggedUser: user!._id!,
        _id: car._id,
        name: data.name,
        licensePlate: data.licensePlate,
        // F5b (W2-12/W2-13/W2-19): identity + odometer + insurance policy
        // — empty fields are sent as null, which clears them server-side.
        make: data.make || null,
        model: data.model || null,
        year: data.year ? Number(data.year) : null,
        odometerKm: data.odometerKm ? Number(data.odometerKm) : null,
        insuranceProvider: data.insuranceProvider || null,
        insurancePolicyNumber: data.insurancePolicyNumber || null,
        insuranceType: (data.insuranceType || null) as bookcarsTypes.CarInsuranceType | null,
        franchiseAmount: (data.insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && data.insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise && data.franchiseAmount) ? Number(data.franchiseAmount) : null,
        franchiseReducedAmount: (data.insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && data.insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise && data.franchiseReducedAmount) ? Number(data.franchiseReducedAmount) : null,
        franchiseBuybackDailyRate: (data.insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && data.insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise && data.franchiseBuybackDailyRate) ? Number(data.franchiseBuybackDailyRate) : null,
        supplier: supplier._id!,
        minimumAge: Number.parseInt(data.minimumAge, 10),
        locations: data.locations.map((l) => l._id),
        dailyPrice: Number(data.dailyPrice),
        discountedDailyPrice: getPrice(data.discountedDailyPrice!),
        hourlyPrice: getPrice(data.hourlyPrice || ''),
        discountedHourlyPrice: getPrice(data.discountedHourlyPrice || ''),
        biWeeklyPrice: getPrice(data.biWeeklyPrice!),
        discountedBiWeeklyPrice: getPrice(data.discountedBiWeeklyPrice!),
        weeklyPrice: getPrice(data.weeklyPrice!),
        discountedWeeklyPrice: getPrice(data.discountedWeeklyPrice!),
        monthlyPrice: getPrice(data.monthlyPrice!),
        discountedMonthlyPrice: getPrice(data.discountedMonthlyPrice!),
        deposit: Number(data.deposit),
        available: data.available,
        operationalStatus: data.operationalStatus,
        type: data.type,
        gearbox: data.gearbox,
        aircon: data.aircon,
        image,
        seats: Number.parseInt(data.seats, 10),
        doors: Number.parseInt(data.doors, 10),
        fuelPolicy: data.fuelPolicy,
        mileage: extraToNumber(data.mileage),
        cancellation: extraToNumber(data.cancellation),
        amendments: extraToNumber(data.amendments),
        theftProtection: extraToNumber(data.theftProtection),
        collisionDamageWaiver: extraToNumber(data.collisionDamageWaiver),
        fullInsurance: extraToNumber(data.fullInsurance),
        additionalDriver: extraToNumber(data.additionalDriver),
        range: data.range,
        multimedia: data.multimedia!,
        rating: Number(data.rating) || undefined,
        co2: Number(data.co2) || undefined,
        tankCapacityLitres: Number(data.tankCapacityLitres) || undefined,
        financing: financingPayload,
        insuranceExpiryDate: data.insuranceExpiryDate || null,
        technicalInspectionExpiryDate: data.technicalInspectionExpiryDate || null,
        vignetteExpiryDate: data.vignetteExpiryDate || null,
        insuranceAmount: data.insuranceAmount ? Number(data.insuranceAmount) : null,
        technicalInspectionAmount: data.technicalInspectionAmount ? Number(data.technicalInspectionAmount) : null,
        vignetteAmount: data.vignetteAmount ? Number(data.vignetteAmount) : null,
        gpsAmount: data.gpsAmount ? Number(data.gpsAmount) : null,
        gpsExpiryDate: data.gpsNextDueDate || null,
        otherDocumentExpiryDate: data.otherDocumentExpiryDate || null,
        garage: garagePayload,
        comingSoon: data.comingSoon,
        fullyBooked: data.fullyBooked,
        blockOnPay: data.blockOnPay,
        isDateBasedPrice: data.isDateBasedPrice,
        dateBasedPrices: data.dateBasedPrices || [],
      }

      const status = await CarService.update(payload)

      if (status === 200) {
        helper.info(commonStrings.UPDATED)
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const onError = () => {
    const firstErrorField = Object.keys(errors)[0] as keyof FormFields
    if (firstErrorField) {
      setFocus(firstErrorField)
    }
  }

  const onLoad = async (_user?: bookcarsTypes.User) => {
    if (_user && _user.verified) {
      setLoading(true)
      setUser(_user)
      setIsSupplier(_user.type === bookcarsTypes.RecordType.Supplier)
      const params = new URLSearchParams(window.location.search)
      if (params.has('cr')) {
        const id = params.get('cr')
        if (id && id !== '') {
          try {
            const _car = await CarService.getCar(id)

            if (_car) {
              if (_user.type === bookcarsTypes.RecordType.Supplier && _user._id !== _car.supplier._id) {
                setLoading(false)
                setNoMatch(true)
                return
              }

              const _supplier = {
                _id: _car.supplier._id as string,
                name: _car.supplier.fullName,
                image: _car.supplier.avatar,
              }

              setCar(_car)
              setImageRequired(!_car.image)
              setValue('name', _car.name)
              setValue('licensePlate', _car.licensePlate || '')
              // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer +
              // insurance policy load-back.
              setValue('make', _car.make || '')
              setValue('model', _car.model || '')
              if (_car.year != null) {
                setValue('year', _car.year.toString())
              }
              if (_car.odometerKm != null) {
                setValue('odometerKm', _car.odometerKm.toString())
              }
              setValue('supplier', _supplier)
              setValue('minimumAge', _car.minimumAge.toString())
              const lcs: Option[] = []
              for (const loc of _car.locations) {
                const { _id, name: _name } = loc
                const lc: Option = { _id, name: _name ?? '' }
                lcs.push(lc)
              }
              setValue('locations', lcs)
              setValue('dailyPrice', getPriceAsString(_car.dailyPrice))
              setValue('discountedDailyPrice', getPriceAsString(_car.discountedDailyPrice))

              setValue('hourlyPrice', getPriceAsString(_car.hourlyPrice))
              setValue('discountedHourlyPrice', getPriceAsString(_car.discountedHourlyPrice))

              setValue('biWeeklyPrice', getPriceAsString(_car.biWeeklyPrice))
              setValue('discountedBiWeeklyPrice', getPriceAsString(_car.discountedBiWeeklyPrice))
              setValue('weeklyPrice', getPriceAsString(_car.weeklyPrice))
              setValue('discountedWeeklyPrice', getPriceAsString(_car.discountedWeeklyPrice))
              setValue('monthlyPrice', getPriceAsString(_car.monthlyPrice))
              setValue('discountedMonthlyPrice', getPriceAsString(_car.discountedMonthlyPrice))
              setValue('deposit', _car.deposit.toString())
              setValue('range', _car.range)
              setValue('multimedia', _car.multimedia || [])
              if (_car.rating) {
                setValue('rating', _car.rating.toString())
              }
              if (_car.co2) {
                setValue('co2', _car.co2.toString())
              }
              if (_car.tankCapacityLitres) {
                setValue('tankCapacityLitres', _car.tankCapacityLitres.toString())
              }
              // GA-PAR-08: financing block + document expiry load-back
              if (_car.financing) {
                setValue('financingType', _car.financing.type || '')
                if (_car.financing.purchasePrice != null) {
                  setValue('financingPurchasePrice', _car.financing.purchasePrice.toString())
                }
                setValue('financingLender', _car.financing.lender || '')
                if (_car.financing.instalmentAmount != null) {
                  setValue('financingInstalmentAmount', _car.financing.instalmentAmount.toString())
                }
                if (_car.financing.downPayment != null) {
                  setValue('financingDownPayment', _car.financing.downPayment.toString())
                }
                if (_car.financing.durationMonths != null) {
                  setValue('financingDurationMonths', _car.financing.durationMonths.toString())
                }
                if (_car.financing.firstDueDate) {
                  setValue('financingFirstDueDate', new Date(_car.financing.firstDueDate))
                }
                if (_car.financing.nextDueDate) {
                  setValue('financingNextDueDate', new Date(_car.financing.nextDueDate))
                }
                if (_car.financing.remainingAmount != null) {
                  setValue('financingRemainingAmount', _car.financing.remainingAmount.toString())
                }
                setValue('financingAutoDebit', !!_car.financing.autoDebit)
                setFinancingPaidAmount(_car.financingPaidAmount ?? 0)
              }
              if (_car.insuranceExpiryDate) {
                setValue('insuranceExpiryDate', new Date(_car.insuranceExpiryDate))
              }
              if (_car.technicalInspectionExpiryDate) {
                setValue('technicalInspectionExpiryDate', new Date(_car.technicalInspectionExpiryDate))
              }
              if (_car.vignetteExpiryDate) {
                setValue('vignetteExpiryDate', new Date(_car.vignetteExpiryDate))
              }
              if (_car.otherDocumentExpiryDate) {
                setValue('otherDocumentExpiryDate', new Date(_car.otherDocumentExpiryDate))
              }
              if (_car.gpsExpiryDate) {
                setValue('gpsNextDueDate', new Date(_car.gpsExpiryDate))
              }
              // Amounts live on the car (backend syncs obligations):
              // load them FIRST, so a failed obligation fetch can
              // never blank them (saving blanks would clear the
              // amounts and stop the recurrent expenses). Legacy
              // cars without car amounts fall back to their
              // obligation/paper row below.
              if (_car.insuranceAmount != null) {
                setValue('insuranceAmount', String(_car.insuranceAmount))
              }
              if (_car.technicalInspectionAmount != null) {
                setValue('technicalInspectionAmount', String(_car.technicalInspectionAmount))
              }
              if (_car.vignetteAmount != null) {
                setValue('vignetteAmount', String(_car.vignetteAmount))
              }
              if (_car.gpsAmount != null) {
                setValue('gpsAmount', String(_car.gpsAmount))
              }
              try {
                const obligations = await RecurringObligationService.list()
                const amountOf = (kind: bookcarsTypes.RecurringObligationKind, paperKind: string, carAmount?: number) => {
                  if (carAmount != null) {
                    return String(carAmount)
                  }
                  const obligation = findCarPaperObligation(obligations, _car._id, kind)
                  if (obligation) {
                    return String(obligation.amount)
                  }
                  const row = (_car.paperRows || []).find((r) => r.kind === paperKind)
                  return row?.lastExpense?.amount ? String(row.lastExpense.amount) : ''
                }
                setValue('insuranceAmount', amountOf(bookcarsTypes.RecurringObligationKind.Insurance, 'insurance', _car.insuranceAmount))
                setValue('technicalInspectionAmount', amountOf(bookcarsTypes.RecurringObligationKind.Visite, 'visite', _car.technicalInspectionAmount))
                setValue('vignetteAmount', amountOf(bookcarsTypes.RecurringObligationKind.Vignette, 'vignette', _car.vignetteAmount))
                const gps = findCarPaperObligation(obligations, _car._id, bookcarsTypes.RecurringObligationKind.Other)
                if (_car.gpsAmount == null && gps) {
                  setValue('gpsAmount', String(gps.amount))
                }
                if (!_car.gpsExpiryDate && gps) {
                  setValue('gpsNextDueDate', new Date(gps.firstDueDate))
                }
              } catch {
                // Car amounts already loaded above; the legacy
                // fallback is best-effort only.
              }
              setValue('insuranceProvider', _car.insuranceProvider || '')
              setValue('insurancePolicyNumber', _car.insurancePolicyNumber || '')
              setValue('insuranceType', _car.insuranceType || bookcarsTypes.CarInsuranceType.TousRisques)
              setValue('franchiseAmount', _car.franchiseAmount !== undefined && _car.franchiseAmount !== null ? String(_car.franchiseAmount) : '5000')
              setValue('franchiseReducedAmount', _car.franchiseReducedAmount !== undefined && _car.franchiseReducedAmount !== null ? String(_car.franchiseReducedAmount) : '2000')
              setValue('franchiseBuybackDailyRate', _car.franchiseBuybackDailyRate !== undefined && _car.franchiseBuybackDailyRate !== null ? String(_car.franchiseBuybackDailyRate) : '70')
              // Scorecard #17: garage block load-back (this form is the
              // car-detail display of the block).
              if (_car.garage) {
                setValue('garageName', _car.garage.garageName || '')
                if (_car.garage.since) {
                  setValue('garageSince', new Date(_car.garage.since))
                }
                if (_car.garage.expectedBack) {
                  setValue('garageExpectedBack', new Date(_car.garage.expectedBack))
                }
              }
              setValue('available', _car.available)
              // Fleet statuses (scorecard #15): legacy cars carry no
              // stored status and read as inService.
              setValue('operationalStatus', _car.operationalStatus || bookcarsTypes.CarOperationalStatus.InService)
              setValue('fullyBooked', _car.fullyBooked || false)
              setValue('comingSoon', _car.comingSoon || false)
              setValue('blockOnPay', _car.blockOnPay || false)
              setValue('type', _car.type)
              setValue('gearbox', _car.gearbox)
              setValue('aircon', _car.aircon)
              setValue('seats', _car.seats.toString())
              setValue('doors', _car.doors.toString())
              setValue('fuelPolicy', _car.fuelPolicy)
              setValue('mileage', extraToString(_car.mileage))
              setValue('cancellation', extraToString(_car.cancellation))
              setValue('amendments', extraToString(_car.amendments))
              setValue('theftProtection', extraToString(_car.theftProtection))
              setValue('collisionDamageWaiver', extraToString(_car.collisionDamageWaiver))
              setValue('fullInsurance', extraToString(_car.fullInsurance))
              setValue('additionalDriver', extraToString(_car.additionalDriver))
              setValue('isDateBasedPrice', _car.isDateBasedPrice)
              const _dateBasedPrices: DateBasedPrice[] = []
              for (const dbp of _car.dateBasedPrices) {
                const { _id, startDate, endDate, dailyPrice } = dbp
                const db: DateBasedPrice = { _id, startDate: new Date(startDate!), endDate: new Date(endDate!), dailyPrice: dailyPrice.toString() }
                _dateBasedPrices.push(db)
              }
              setValue('dateBasedPrices', _dateBasedPrices)
              setVisible(true)
              setLoading(false)
            } else {
              setLoading(false)
              setNoMatch(true)
            }
          } catch (err) {
            helper.error(err)
            setLoading(false)
            setFormError(true)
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
  }


  if (accessDenied) {
    return (
      <Layout onLoad={onLoad} strict>
        <AccessDenied />
      </Layout>
    )
  }

  return (
    <Layout onLoad={onLoad} strict>
      {!formError && !noMatch && (
        <div className="create-car">
          <Paper className="car-form car-form-wrapper" elevation={10} style={visible ? {} : { display: 'none' }}>
            <h1 style={visuallyHidden}>{strings.UPDATE_CAR_HEADING}</h1>
            <form onSubmit={handleSubmit(onSubmit, onError)}>
              <Avatar
                type={bookcarsTypes.RecordType.Car}
                mode="update"
                record={car}
                hideDelete
                size="large"
                readonly={false}
                onBeforeUpload={handleBeforeUpload}
                onChange={handleImageChange}
                onValidate={handleImageValidate}
                color="disabled"
                className="avatar-ctn"
              />

              <div className="info">
                <InfoIcon />
                <span>{strings.RECOMMENDED_IMAGE_SIZE}</span>
              <span>{helpStrings.CAR_C1}</span>
              </div>

              {/* Gallery only here. Filed documents live in the one
                  Documents section below, under the expiry dates
                  (22 Dec 2026 merge — no duplicate sections). */}
              {car && <CarMedia car={car} section="gallery" />}

              <FormControl fullWidth margin="dense">
                <InputLabel className="required">{strings.NAME}</InputLabel>
                <Input
                  type="text"
                  {...register('name')}
                  required
                  autoComplete="off"
                  error={!!errors.name}
                />
                <FormHelperText error={!!errors.name}>
                  {errors.name?.message || helpStrings.CAR_C2}
                </FormHelperText>
              </FormControl>

              <FormControl fullWidth margin="dense">
                <InputLabel className="required">{strings.LICENSE_PLATE}</InputLabel>
                <Input
                  type="text"
                  {...register('licensePlate')}
                  autoComplete="off"
                  error={!!errors.licensePlate}
                />
                <FormHelperText error={!!errors.licensePlate}>
                  {errors.licensePlate?.message || helpStrings.CAR_C3}
                </FormHelperText>
              </FormControl>

              {/* F5b (W2-12): vehicle identity — structured make/model/year. */}
              <FormControl fullWidth margin="dense">
                <TextField
                  label={strings.MAKE}
                  {...register('make')}
                  variant="standard"
                  autoComplete="off"
                  slotProps={{ htmlInput: { maxLength: 100 } }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={strings.MODEL}
                  {...register('model')}
                  variant="standard"
                  autoComplete="off"
                  slotProps={{ htmlInput: { maxLength: 100 } }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={strings.YEAR}
                  {...register('year')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.year}
                  helperText={errors.year?.message || helpStrings.CAR_C4}
                  onChange={() => {
                    if (errors.year) {
                      clearErrors('year')
                    }
                  }}
                />
              </FormControl>

              {!isSupplier && (
                <FormControl fullWidth margin="dense">
                  <SupplierSelectList
                    label={strings.SUPPLIER}
                    required
                    value={supplier as bookcarsTypes.Option}
                    variant="standard"
                    onChange={(values) => setValue('supplier', values.length > 0 ? values[0] as Supplier : undefined)}
                  />
                </FormControl>
              )}

              <FormControl fullWidth margin="dense">
                <InputLabel className="required">{strings.MINIMUM_AGE}</InputLabel>
                <Input
                  type="text"
                  required
                  {...register('minimumAge')}
                  error={!!errors.minimumAge}
                  autoComplete="off"
                  onChange={() => {
                    if (errors.minimumAge) {
                      clearErrors('minimumAge')
                    }
                  }}
                />
                {errors.minimumAge && (
                  <FormHelperText error>{errors.minimumAge.message}</FormHelperText>
                )}
              </FormControl>

              <p className="form-help">{helpStrings.CAR_C6}</p>
            <FormControl fullWidth margin="dense">
                <LocationSelectList
                  label={strings.LOCATIONS}
                  value={locations as bookcarsTypes.Option[]}
                  multiple
                  required
                  variant="standard"
                  onChange={(values) => setValue('locations', values as Option[])}
                />
              </FormControl>

              <p className="form-help">{helpStrings.CAR_C7}</p>
            <FormControl fullWidth margin="dense">
                <TextField
                  label={`${strings.DAILY_PRICE} (${commonStrings.CURRENCY})`}
                  {...register('dailyPrice')}
                  error={!!errors.dailyPrice}
                  helperText={errors.dailyPrice?.message || helpStrings.CAR_C8}
                  required
                  variant="standard"
                  autoComplete="off"
                  onChange={() => {
                    if (errors.dailyPrice) {
                      clearErrors('dailyPrice')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${strings.DISCOUNTED_DAILY_PRICE} (${commonStrings.CURRENCY})`}
                  {...register('discountedDailyPrice')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.discountedDailyPrice}
                  helperText={errors.discountedDailyPrice?.message || helpStrings.CAR_C9}
                  onChange={() => {
                    if (errors.discountedDailyPrice) {
                      clearErrors('discountedDailyPrice')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={(
                    <Switch
                      checked={isDateBasedPrice}
                      onChange={(e) => setValue('isDateBasedPrice', e.target.checked)}
                      color="primary"
                    />
                  )}
                  label={<>{strings.IS_DATE_BASED_PRICE}<HelpIcon text={helpStrings.CAR_C10} /></>}
                  className="checkbox-fcl"
                />
              </FormControl>

              {isDateBasedPrice && (
                <DateBasedPriceEditList
                  title={strings.DATE_BASED_PRICES}
                  values={dateBasedPrices as bookcarsTypes.DateBasedPrice[]}
                  onAdd={(value) => {
                    const newValues = [...(dateBasedPrices || []), value]
                    setValue('dateBasedPrices', newValues as DateBasedPrice[])
                  }}
                  onUpdate={(value, index) => {
                    const newValues = [...(dateBasedPrices || [])]
                    newValues[index] = value as DateBasedPrice
                    setValue('dateBasedPrices', newValues as DateBasedPrice[])
                  }}
                  onDelete={(_, index) => {
                    const newValues = [...(dateBasedPrices || [])]
                    newValues.splice(index, 1)
                    setValue('dateBasedPrices', newValues as DateBasedPrice[])
                  }}
                />
              )}

              {!isDateBasedPrice && (
                <>
                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.HOURLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('hourlyPrice')}
                      error={!!errors.hourlyPrice}
                      helperText={errors.hourlyPrice?.message || helpStrings.CAR_C11}
                      variant="standard"
                      autoComplete="off"
                      onChange={() => {
                        if (errors.hourlyPrice) {
                          clearErrors('hourlyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.DISCOUNTED_HOURLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('discountedHourlyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.discountedHourlyPrice}
                      helperText={errors.discountedHourlyPrice?.message || helpStrings.CAR_C9}
                      onChange={() => {
                        if (errors.discountedHourlyPrice) {
                          clearErrors('discountedHourlyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.BI_WEEKLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('biWeeklyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.biWeeklyPrice}
                      helperText={errors.biWeeklyPrice?.message || helpStrings.CAR_C11}
                      onChange={() => {
                        if (errors.biWeeklyPrice) {
                          clearErrors('biWeeklyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.DISCOUNTED_BI_WEEKLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('discountedBiWeeklyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.discountedBiWeeklyPrice}
                      helperText={errors.discountedBiWeeklyPrice?.message || helpStrings.CAR_C9}
                      onChange={() => {
                        if (errors.discountedBiWeeklyPrice) {
                          clearErrors('discountedBiWeeklyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.WEEKLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('weeklyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.weeklyPrice}
                      helperText={errors.weeklyPrice?.message || helpStrings.CAR_C11}
                      onChange={() => {
                        if (errors.weeklyPrice) {
                          clearErrors('weeklyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.DISCOUNTED_WEEKLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('discountedWeeklyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.discountedWeeklyPrice}
                      helperText={errors.discountedWeeklyPrice?.message || helpStrings.CAR_C9}
                      onChange={() => {
                        if (errors.discountedWeeklyPrice) {
                          clearErrors('discountedWeeklyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.MONTHLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('monthlyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.monthlyPrice}
                      helperText={errors.monthlyPrice?.message || helpStrings.CAR_C11}
                      onChange={() => {
                        if (errors.monthlyPrice) {
                          clearErrors('monthlyPrice')
                        }
                      }}
                    />
                  </FormControl>

                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={`${strings.DISCOUNTED_MONTHLY_PRICE} (${commonStrings.CURRENCY})`}
                      {...register('discountedMonthlyPrice')}
                      variant="standard"
                      autoComplete="off"
                      error={!!errors.discountedMonthlyPrice}
                      helperText={errors.discountedMonthlyPrice?.message || helpStrings.CAR_C9}
                      onChange={() => {
                        if (errors.discountedMonthlyPrice) {
                          clearErrors('discountedMonthlyPrice')
                        }
                      }}
                    />
                  </FormControl>
                </>
              )}

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.DEPOSIT} (${commonStrings.CURRENCY})`}
                  {...register('deposit')}
                  required
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.deposit}
                  helperText={errors.deposit?.message || `${helpStrings.CAR_C12} ${helpStrings.HELP_DEPOSIT_DEFAULT}`}
                  onChange={() => {
                    if (errors.deposit) {
                      clearErrors('deposit')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <CarRangeList
                  label={strings.CAR_RANGE}
                  variant="standard"
                  required
                  value={range}
                  onChange={(value) => setValue('range', value)}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <MultimediaList
                  label={strings.MULTIMEDIA}
                  value={multimedia as bookcarsTypes.CarMultimedia[]}
                  onChange={(value) => {
                    if (JSON.stringify(multimedia) !== JSON.stringify(value)) {
                      setValue('multimedia', value)
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={strings.RATING}
                  {...register('rating')}
                  variant="standard"
                  autoComplete="off"
                  slotProps={{
                    htmlInput: {
                      type: 'number',
                      min: 1,
                      max: 5,
                      step: 0.01,
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={strings.CO2}
                  {...register('co2')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.co2}
                  helperText={errors.co2?.message}
                  onChange={() => {
                    if (errors.co2) {
                      clearErrors('co2')
                    }
                  }}
                />
              </FormControl>

                <FormControl fullWidth margin="dense">
                  <TextField
                    label={strings.TANK_CAPACITY}
                    {...register('tankCapacityLitres')}
                    variant="standard"
                    autoComplete="off"
                    error={!!errors.tankCapacityLitres}
                    helperText={errors.tankCapacityLitres?.message || helpStrings.CAR_C13}
                    slotProps={{ htmlInput: { type: 'number', min: 0, step: 0.1 } }}
                  />
                </FormControl>

            {/* 26 Dec 2026 compact papers: ONE documents block.
                Each paper is one row (label + expiry date + its own
                upload, filed files inline) inside CarMedia; the long
                help lives behind the (?) icon, not as paragraphs. */}
            <div className="info">
              <InfoIcon />
              <span>{strings.DOCUMENTS_HEADING}</span>
              <HelpIcon text={`${strings.DOCUMENTS_HELP} ${helpStrings.CAR_C30}`} />
            </div>
            {car && (
              <CarMedia
                car={car}
                section="documents"
                expiries={{
                  insurance: insuranceExpiryDate || null,
                  technicalInspection: technicalInspectionExpiryDate || null,
                  vignette: vignetteExpiryDate || null,
                  other: otherDocumentExpiryDate || null,
                }}
                onExpiryChange={handlePaperExpiryChange}
                amounts={{ insurance: insuranceAmount || '', technicalInspection: technicalInspectionAmount || '', vignette: vignetteAmount || '', gps: gpsAmount || '' }}
                onAmountChange={handlePaperAmountChange}
                gpsNextDue={gpsNextDueDate || null}
                onGpsNextDueChange={(date) => setValue('gpsNextDueDate', date)}
              />
            )}
            {car && (
              <CarExpensesSection
                car={car}
                supplier={supplier?._id}
                canSeeCredit={!!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageExpenseCategories)}
                setupPrompt={new URLSearchParams(window.location.search).get('setup') === 'expenses'}
              />
            )}

            {/* 27 Dec 2026 simplify: money is managed in
                Due/Finance, not here. Financing + insurance
                company/policy/type/franchise collapse into one
                optional More; values preserved, editable there. */}
            <details className="car-help-details" open={moreHasErrors || undefined}>
              <summary>{strings.CAR_MORE_OPTIONAL}</summary>

            {/* GA-PAR-08: financing block */}
            <div className="info">
              <InfoIcon />
              <span>{strings.FINANCING_HEADING}</span><HelpIcon text={helpStrings.CAR_C14} />
            </div>

            <FormControl fullWidth margin="dense">
              <InputLabel>{strings.FINANCING_TYPE}</InputLabel>
              <Select
                label={strings.FINANCING_TYPE}
                value={financingType || ''}
                onChange={(e) => setValue('financingType', e.target.value)}
                variant="standard"
                fullWidth
              >
                <MenuItem value="">{'—'}</MenuItem>
                <MenuItem value={bookcarsTypes.CarFinancingType.Credit}>{strings.FINANCING_CREDIT}</MenuItem>
                <MenuItem value={bookcarsTypes.CarFinancingType.Cash}>{strings.FINANCING_CASH}</MenuItem>
                <MenuItem value={bookcarsTypes.CarFinancingType.Instalments}>{strings.FINANCING_INSTALMENTS}</MenuItem>
                <MenuItem value={bookcarsTypes.CarFinancingType.Leasing}>{strings.FINANCING_LEASING}</MenuItem>
              </Select>
            </FormControl>

            {/* 26 Dec 2026 (adjusted C) compact credit/leasing:
                type + amount + next due up front (the due is
                derived from these, never retyped as an
                expense); the rest sits in More details. */}
            {showLoanFields && (<>
            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.INSTALMENT_AMOUNT} (${commonStrings.CURRENCY})`}
                {...register('financingInstalmentAmount')}
                variant="standard"
                autoComplete="off"
                error={!!errors.financingInstalmentAmount}
                helperText={errors.financingInstalmentAmount?.message || helpStrings.CAR_C16}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 0.01 } }}
              />
            </FormControl>
            <FormControl fullWidth margin="dense">
              <DatePicker
                label={strings.NEXT_DUE_DATE}
                value={financingNextDueDate || undefined}
                variant="standard"
                onChange={(date) => setValue('financingNextDueDate', date)}
                language={(user && user.language) || env.DEFAULT_LANGUAGE}
              />
            </FormControl>
            </>)}
            <p style={{ fontSize: 13, margin: '8px 0 0' }}>{strings.FINANCING_HELP}</p>
            <FinancingGuide
              type={financingType || undefined}
              incomplete={showLoanFields && !(Number(financingInstalmentWatch) > 0 && Number(financingDurationWatch) >= 1 && !!financingFirstDueDate)}
            />
            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.PURCHASE_PRICE} (${commonStrings.CURRENCY})`}
                {...register('financingPurchasePrice')}
                variant="standard"
                autoComplete="off"
                error={!!errors.financingPurchasePrice}
                helperText={errors.financingPurchasePrice?.message || helpStrings.CAR_C15}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 0.01 } }}
              />
            </FormControl>

            {showLoanFields && (<>
            <FormControl fullWidth margin="dense">
              <TextField
                label={strings.LENDER}
                {...register('financingLender')}
                variant="standard"
                autoComplete="off"
              />
            </FormControl>


            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.DOWN_PAYMENT} (${commonStrings.CURRENCY})`}
                {...register('financingDownPayment')}
                variant="standard"
                autoComplete="off"
                error={!!errors.financingDownPayment}
                helperText={errors.financingDownPayment?.message || helpStrings.CAR_C15}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 0.01 } }}
              />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <TextField
                label={strings.DURATION_MONTHS}
                {...register('financingDurationMonths')}
                variant="standard"
                autoComplete="off"
                error={!!errors.financingDurationMonths}
                helperText={errors.financingDurationMonths?.message || helpStrings.CAR_C16}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 1 } }}
              />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <DatePicker
                label={strings.FIRST_DUE_DATE}
                value={financingFirstDueDate || undefined}
                variant="standard"
                onChange={(date) => setValue('financingFirstDueDate', date)}
                language={(user && user.language) || env.DEFAULT_LANGUAGE}
              />
            </FormControl>


            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.REMAINING_AMOUNT} (${commonStrings.CURRENCY})`}
                {...register('financingRemainingAmount')}
                variant="standard"
                autoComplete="off"
                error={!!errors.financingRemainingAmount}
                helperText={errors.financingRemainingAmount?.message || helpStrings.CAR_C17}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 0.01 } }}
              />
            </FormControl>

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={(
                  <Switch
                    checked={!!financingAutoDebit}
                    onChange={(e) => setValue('financingAutoDebit', e.target.checked)}
                    color="primary"
                  />
                )}
                label={strings.AUTO_DEBIT}
                className="checkbox-fcl"
              />
            </FormControl>

            {showLoanFields && loanSchedule.paymentsLeft !== undefined && (
              <Alert severity={loanSchedule.finished ? 'success' : (loanSchedule.overdueAmount || 0) > 0 ? 'warning' : 'info'} sx={{ mt: 1 }}>
                {loanSchedule.finished
                  ? strings.FINANCING_FINISHED
                  : `${loanSchedule.paymentsLeft} ${strings.FINANCING_PAYMENTS_LEFT} · ${strings.REMAINING_AMOUNT}: ${loanSchedule.remainingAmount} ${commonStrings.CURRENCY} · ${strings.NEXT_DUE_DATE}: ${loanSchedule.nextDueDate?.toISOString().slice(0, 10)}${(loanSchedule.overdueAmount || 0) > 0 ? ` · ${strings.FINANCING_OVERDUE}: ${loanSchedule.overdueAmount} ${commonStrings.CURRENCY} (${loanSchedule.overdueDays} ${strings.FINANCING_OVERDUE_DAYS})` : ''}`}
              </Alert>
            )}
            </>)}

            {/* F5b (W2-19): insurance policy data — provider + policy
                number live next to the insurance expiry date above. */}
            <FormControl fullWidth margin="dense">
              <TextField
                label={strings.INSURANCE_PROVIDER}
                {...register('insuranceProvider')}
                variant="standard"
                autoComplete="off"
                slotProps={{ htmlInput: { maxLength: 200 } }}
              />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <TextField
                label={strings.INSURANCE_POLICY_NUMBER}
                {...register('insurancePolicyNumber')}
                variant="standard"
                autoComplete="off"
                slotProps={{ htmlInput: { maxLength: 100 } }}
              />
            </FormControl>
            {/* Owner controls (19 Dec 2026): per-car insurance type +
                franchise + rachat price, editable by Owner/Manager.
                Starting values are research defaults, never locked. */}
            <details className="car-help-details">
              <summary>{strings.INSURANCE_HELP_TITLE}</summary>
              <p>{strings.INSURANCE_CONTROLS_HELP}</p>
              <p>{helpStrings.CAR_C21}</p>
            </details>
            <FormControl fullWidth margin="dense">
              <InputLabel id="insurance-type-label">{strings.INSURANCE_TYPE}</InputLabel>
              <Select
                labelId="insurance-type-label"
                label={strings.INSURANCE_TYPE}
                value={insuranceType || bookcarsTypes.CarInsuranceType.TousRisques}
                onChange={(e) => setValue('insuranceType', e.target.value)}
              >
                <MenuItem value={bookcarsTypes.CarInsuranceType.RcOnly}>{strings.INSURANCE_RC_ONLY}</MenuItem>
                <MenuItem value={bookcarsTypes.CarInsuranceType.Cdw}>{strings.INSURANCE_CDW}</MenuItem>
                <MenuItem value={bookcarsTypes.CarInsuranceType.TousRisques}>{strings.INSURANCE_TOUS_RISQUES}</MenuItem>
                <MenuItem value={bookcarsTypes.CarInsuranceType.ZeroFranchise}>{strings.INSURANCE_ZERO}</MenuItem>
              </Select>
            </FormControl>
            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.FRANCHISE_AMOUNT} (${commonStrings.CURRENCY})`}
                {...register('franchiseAmount')}
                disabled={!franchiseApplies}
                variant="standard"
                autoComplete="off"
                error={!!errors.franchiseAmount}
                helperText={errors.franchiseAmount?.message || helpStrings.CAR_C22}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 'any' } }}
              />
            </FormControl>
            {franchiseApplies && insuranceType !== bookcarsTypes.CarInsuranceType.Cdw && (
              <Button size="small" aria-expanded={showBuybackFields} onClick={() => setShowBuybackFields(!showBuybackFields)}>{`${showBuybackFields ? '−' : '+'} ${strings.BUYBACK_OPTIONAL}`}</Button>
            )}
            {(showBuybackFields || insuranceType === bookcarsTypes.CarInsuranceType.Cdw || !!errors.franchiseReducedAmount || !!errors.franchiseBuybackDailyRate || franchiseReducedInvalid) && (<>
            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.FRANCHISE_REDUCED} (${commonStrings.CURRENCY})`}
                {...register('franchiseReducedAmount')}
                disabled={!franchiseApplies}
                variant="standard"
                autoComplete="off"
                error={!!errors.franchiseReducedAmount}
                helperText={errors.franchiseReducedAmount?.message || helpStrings.CAR_C23}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 'any' } }}
              />
            </FormControl>
            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.FRANCHISE_BUYBACK_DAILY} (${commonStrings.CURRENCY})`}
                {...register('franchiseBuybackDailyRate')}
                disabled={!franchiseApplies}
                variant="standard"
                autoComplete="off"
                error={!!errors.franchiseBuybackDailyRate}
                helperText={errors.franchiseBuybackDailyRate?.message || helpStrings.CAR_C23}
                slotProps={{ htmlInput: { type: 'number', min: 0, step: 'any' } }}
              />
            </FormControl>
            </>)}
            {franchiseReducedInvalid && (
              <Alert severity="error" sx={{ mt: 1 }}>{helpStrings.FRANCHISE_REDUCED_INVALID}</Alert>
            )}
            {!franchiseApplies && (
              <p className="form-help">{helpStrings.FRANCHISE_NOT_APPLICABLE}</p>
            )}
            {depositBelowFranchise && (
              <Alert severity="warning" sx={{ mt: 1 }}>{strings.DEPOSIT_BELOW_FRANCHISE_WARNING}</Alert>
            )}
            <DepositFranchiseGuide />


            </details>

            {/* Scorecard #17: garage block — informational only; it never
                changes booking behaviour (that rides on the fleet status). */}
            <div className="info">
              <InfoIcon />
              <span>{strings.GARAGE_HEADING}</span>
            </div>
            <p style={{ fontSize: 13, margin: '8px 0 0' }}>{strings.GARAGE_HELP}</p>
            {!hasGarage && !showGarageFields && (
              <Button size="small" onClick={() => setShowGarageFields(true)}>{`+ ${strings.GARAGE_ADD}`}</Button>
            )}
            {(hasGarage || showGarageFields) && (<>

            <FormControl fullWidth margin="dense">
              <TextField
                label={strings.GARAGE_NAME}
                {...register('garageName')}
                variant="standard"
                autoComplete="off"
                slotProps={{ htmlInput: { maxLength: 200 } }}
              />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <DatePicker
                label={strings.GARAGE_SINCE}
                value={garageSince || undefined}
                variant="standard"
                onChange={(date) => setValue('garageSince', date)}
                language={(user && user.language) || env.DEFAULT_LANGUAGE}
              />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <DatePicker
                label={strings.GARAGE_EXPECTED_BACK}
                value={garageExpectedBack || undefined}
                variant="standard"
                onChange={(date) => setValue('garageExpectedBack', date)}
                language={(user && user.language) || env.DEFAULT_LANGUAGE}
              />
              {errors.garageExpectedBack && (
                <FormHelperText error>{errors.garageExpectedBack.message}</FormHelperText>
              )}
            </FormControl>

            </>)}

            {/* 25 Dec 2026 — oil/filter km fields removed from the car
                form: maintenance schedules are the source of truth.
                Stored car.service data is left untouched (the payload
                omits `service`, which the backend reads as no-change). */}
            <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={
                    <Switch
                      checked={available}
                      onChange={(e) => setValue('available', e.target.checked)}
                      color="primary"
                    />
                  }
                  label={<>{strings.AVAILABLE}<HelpIcon text={helpStrings.CAR_C26} /></>}
                  className="checkbox-fcl"
                />
              </FormControl>

              {/* Fleet statuses (scorecard #15): operator-set state of the car. */}
              <FormControl fullWidth margin="dense">
                <InputLabel>{csStrings.FLEET_STATUS}</InputLabel>
                <Select
                  value={operationalStatus}
                  label={csStrings.FLEET_STATUS}
                  onChange={(e) => setValue('operationalStatus', e.target.value as bookcarsTypes.CarOperationalStatus)}
                >
                  <MenuItem value={bookcarsTypes.CarOperationalStatus.InService}>{csStrings.FLEET_STATUS_IN_SERVICE}</MenuItem>
                  <MenuItem value={bookcarsTypes.CarOperationalStatus.Maintenance}>{csStrings.FLEET_STATUS_MAINTENANCE}</MenuItem>
                  <MenuItem value={bookcarsTypes.CarOperationalStatus.Stopped}>{csStrings.FLEET_STATUS_STOPPED}</MenuItem>
                </Select>
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={(
                    <Switch
                      checked={fullyBooked}
                      onChange={(e) => setValue('fullyBooked', e.target.checked)}
                      color="primary"
                    />
                  )}
                  label={strings.FULLY_BOOKED}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={(
                    <Switch
                      checked={comingSoon}
                      onChange={(e) => setValue('comingSoon', e.target.checked)}
                      color="primary"
                    />
                  )}
                  label={strings.COMING_SOON}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={(
                    <Switch
                      checked={blockOnPay}
                      onChange={(e) => setValue('blockOnPay', e.target.checked)}
                      color="primary"
                    />
                  )}
                  label={strings.BLOCK_ON_PAY}
                  className="checkbox-fcl"
                />
              </FormControl>
              {!blockOnPay && (
                <Alert severity="warning">{strings.BLOCK_ON_PAY_OFF_WARNING}</Alert>
              )}

              <FormControl fullWidth margin="dense">
                <CarTypeList
                  label={strings.CAR_TYPE}
                  variant="standard"
                  required
                  value={type}
                  onChange={(value) => setValue('type', value)}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <GearboxList
                  label={strings.GEARBOX}
                  variant="standard"
                  required
                  value={gearbox}
                  onChange={(value) => setValue('gearbox', value)}

                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <SeatsList
                  label={strings.SEATS}
                  variant="standard"
                  required
                  value={seats}
                  onChange={(value) => setValue('seats', value.toString())}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <DoorsList
                  label={strings.DOORS}
                  variant="standard"
                  required
                  value={doors}
                  onChange={(value) => setValue('doors', value.toString())}
                />
              </FormControl>

              <p className="form-help">{helpStrings.CAR_C27}</p>
            <FormControl fullWidth margin="dense">
                <FuelPolicyList
                  label={csStrings.FUEL_POLICY}
                  variant="standard"
                  required
                  value={fuelPolicy}
                  onChange={(value) => setValue('fuelPolicy', value)}
                />
              </FormControl>

              <details>
                <summary>{helpStrings.ADVANCED_SECTION}</summary>
                <p className="form-help">{strings.EXTRAS_HELP}</p>
              <div className="info">
                <InfoIcon />
                <span>{commonStrings.OPTIONAL}</span>
              </div>

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={
                    <Switch
                      checked={aircon}
                      onChange={(e) => setValue('aircon', e.target.checked)}
                      color="primary"
                    />
                  }
                  label={strings.AIRCON}
                  className="checkbox-fcl"
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.MILEAGE} (${csStrings.MILEAGE_UNIT})`}
                  {...register('mileage')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.mileage}
                  helperText={errors.mileage?.message || helpStrings.CAR_C28}
                  onChange={() => {
                    if (errors.mileage) {
                      clearErrors('mileage')
                    }
                  }}
                />
              </FormControl>

              {/* F5b (W2-13): the car's current odometer reading — NOT the
                  km/day allowance above (`mileage`). */}
              <FormControl fullWidth margin="dense">
                <TextField
                  label={strings.ODOMETER_KM}
                  {...register('odometerKm')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.odometerKm}
                  helperText={errors.odometerKm?.message || helpStrings.CAR_C28_ODO}
                  onChange={() => {
                    if (errors.odometerKm) {
                      clearErrors('odometerKm')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.CANCELLATION} (${commonStrings.CURRENCY})`}
                  {...register('cancellation')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.cancellation}
                  helperText={errors.cancellation?.message}
                  onChange={() => {
                    if (errors.cancellation) {
                      clearErrors('cancellation')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.AMENDMENTS} (${commonStrings.CURRENCY})`}
                  {...register('amendments')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.amendments}
                  helperText={errors.amendments?.message}
                  onChange={() => {
                    if (errors.amendments) {
                      clearErrors('amendments')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.THEFT_PROTECTION} (${csStrings.CAR_CURRENCY})`}
                  {...register('theftProtection')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.theftProtection}
                  helperText={errors.theftProtection?.message}
                  onChange={() => {
                    if (errors.theftProtection) {
                      clearErrors('theftProtection')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.COLLISION_DAMAGE_WAIVER} (${csStrings.CAR_CURRENCY})`}
                  {...register('collisionDamageWaiver')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.collisionDamageWaiver}
                  helperText={errors.collisionDamageWaiver?.message}
                  onChange={() => {
                    if (errors.collisionDamageWaiver) {
                      clearErrors('collisionDamageWaiver')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.FULL_INSURANCE} (${csStrings.CAR_CURRENCY})`}
                  {...register('fullInsurance')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.fullInsurance}
                  helperText={errors.fullInsurance?.message}
                  onChange={() => {
                    if (errors.fullInsurance) {
                      clearErrors('fullInsurance')
                    }
                  }}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <TextField
                  label={`${csStrings.ADDITIONAL_DRIVER} (${csStrings.CAR_CURRENCY})`}
                  {...register('additionalDriver')}
                  variant="standard"
                  autoComplete="off"
                  error={!!errors.additionalDriver}
                  helperText={errors.additionalDriver?.message}
                  onChange={() => {
                    if (errors.additionalDriver) {
                      clearErrors('additionalDriver')
                    }
                  }}
                />
              </FormControl>

</details>

                            <div className="buttons">
                <Button type="submit" variant="contained" className="btn-primary btn-margin-bottom" size="small" disabled={loading || isSubmitting || franchiseReducedInvalid}>
                  {commonStrings.SAVE}
                </Button>
                <Button variant="contained" className="btn-secondary btn-margin-bottom" size="small" onClick={() => navigate('/cars')}>
                  {commonStrings.CANCEL}
                </Button>
              </div>

              <div className="form-error">
                {imageRequired && <ErrorMessage message={commonStrings.IMAGE_REQUIRED} />}
                {imageSizeError && <ErrorMessage message={strings.CAR_IMAGE_SIZE_ERROR} />}
                {/* {(formError || Object.keys(errors).length > 0) && <ErrorMessage message={commonStrings.FORM_ERROR} />} */}
              </div>
            </form>
          </Paper>
        </div>
      )}
      {(loading || isSubmitting) && <Backdrop text={commonStrings.PLEASE_WAIT} />}
      {formError && <Error />}
      {noMatch && <NoMatch hideHeader />}
    </Layout>
  )
}

export default UpdateCar
