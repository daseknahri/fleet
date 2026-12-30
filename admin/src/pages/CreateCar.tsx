import React, { useEffect, useMemo, useState } from 'react'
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
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material'
import { Info as InfoIcon } from '@mui/icons-material'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as csStrings } from '@/lang/cars'
import { strings } from '@/lang/create-car'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { DepositFranchiseGuide } from '@/components/CarMoneyGuide'
import * as CarService from '@/services/CarService'
import * as helper from '@/utils/helper'
import Error from '@/components/Error'
import Backdrop from '@/components/SimpleBackdrop'
import Avatar from '@/components/Avatar'
import CarPhotoSlots, { CAR_PHOTO_SLOTS } from '@/components/CarPhotoSlots'
import SupplierSelectList from '@/components/SupplierSelectList'
import LocationSelectList from '@/components/LocationSelectList'
import CarTypeList from '@/components/CarTypeList'
import GearboxList from '@/components/GearboxList'
import SeatsList from '@/components/SeatsList'
import DoorsList from '@/components/DoorsList'
import FuelPolicyList from '@/components/FuelPolicyList'
import CarRangeList from '@/components/CarRangeList'
import MultimediaList from '@/components/MultimediaList'
import DateBasedPriceEditList from '@/components/DateBasedPriceEditList'
import DatePicker from '@/components/DatePicker'
import { strings as simpleStrings } from '@/lang/expense-simple'
import { UserContextType, useUserContext } from '@/context/UserContext'
import { Option, Supplier } from '@/models/common'
import { schema, FormFields, DateBasedPrice } from '@/models/CarForm'

import useDirtyFormWarning from '@/hooks/useDirtyFormWarning'
import '@/assets/css/create-car.css'

const CreateCar = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const accessDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ManageFleet)
  const { user } = useUserContext() as UserContextType

  const [isSupplier, setIsSupplier] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [supplierError, setSupplierError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [visible, setVisible] = useState(false)
  const [imageError, setImageError] = useState(false)
  const [imageSizeError, setImageSizeError] = useState(false)
  const [image, setImage] = useState('')
  const [createdCarId, setCreatedCarId] = useState('')
  // 29 Dec 2026 (Car-Pro parity #5): labelled side photos staged on
  // the create form (the car does not exist yet), uploaded to their
  // slots right after save — same pattern as staged papers before.
  const [stagedSlots, setStagedSlots] = useState<Partial<Record<bookcarsTypes.CarPhotoSlot, File>>>({})
  const stagedSlotValues = useMemo(() => {
    const values: Partial<Record<bookcarsTypes.CarPhotoSlot, string>> = {}
    for (const slot of CAR_PHOTO_SLOTS) {
      if (stagedSlots[slot]) {
        values[slot] = URL.createObjectURL(stagedSlots[slot] as File)
      }
    }
    return values
  }, [stagedSlots])
  useEffect(() => () => {
    for (const url of Object.values(stagedSlotValues)) {
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [stagedSlotValues])
  // R6 truth (gap-hunt #10): the 1,500 deposit is a SUGGESTION
  // prefill, not an owner decision. It stays unconfirmed until the
  // operator edits the field or explicitly confirms it; submit is
  // refused while unconfirmed so setup readiness never ticks on a
  // number nobody chose.
  const [depositConfirmed, setDepositConfirmed] = useState(false)
  // Initialize react-hook-form
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting, isDirty },
    setValue,
    register,
    getValues,
    clearErrors,
    setFocus,
    setError,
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
      // R19 (gap-hunt #8): no unconfirmed money prefills - franchise
      // trio starts blank (sent only when the operator types it),
      // same class as the confirm-gated deposit suggestion below.
      franchiseAmount: '',
      franchiseReducedAmount: '',
      franchiseBuybackDailyRate: '',
      supplier: undefined,
      minimumAge: '23',
      locations: [],
      dailyPrice: '', // R19: operator types the real price, no 300 prefill
      discountedDailyPrice: '',
      hourlyPrice: '',
      discountedHourlyPrice: '',
      biWeeklyPrice: '',
      discountedBiWeeklyPrice: '',
      weeklyPrice: '',
      discountedWeeklyPrice: '',
      monthlyPrice: '',
      discountedMonthlyPrice: '',
      deposit: '1500', // suggestion only, confirm-gated below (HELP_DEPOSIT_DEFAULT)
      // Publish gate: a new car starts OFF the public storefront;
      // the operator turns "Listed in search results" on when the
      // car (photos, price, papers) is ready to be booked.
      available: false,
      // Fleet statuses (scorecard #15): operator-set state of the car.
      operationalStatus: bookcarsTypes.CarOperationalStatus.InService,
      fullyBooked: false,
      comingSoon: false,
      blockOnPay: true,
      type: bookcarsTypes.CarType.Diesel,
      gearbox: bookcarsTypes.GearboxType.Manual,
      seats: '5',
      doors: '5',
      aircon: true,
      mileage: '',
      fuelPolicy: bookcarsTypes.FuelPolicy.FullToFull,
      cancellation: '',
      amendments: '',
      theftProtection: '',
      collisionDamageWaiver: '',
      fullInsurance: '',
      additionalDriver: '',
      range: bookcarsTypes.CarRange.Mini,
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
  useDirtyFormWarning(isDirty)
  const isDateBasedPrice = useWatch({ control, name: 'isDateBasedPrice' })
  // 29 Dec 2026 simplify: daily price + deposit are the daily work;
  // discounted/hourly/3-day/weekly/monthly/date-based prices collapse
  // into one optional disclosure. It opens itself when a value or a
  // validation error lives inside, so nothing set is ever hidden.
  const otherPriceValues = useWatch({
    control,
    name: ['discountedDailyPrice', 'hourlyPrice', 'discountedHourlyPrice', 'biWeeklyPrice', 'discountedBiWeeklyPrice', 'weeklyPrice', 'discountedWeeklyPrice', 'monthlyPrice', 'discountedMonthlyPrice'],
  })
  const otherPricesOpen = isDateBasedPrice
    || otherPriceValues.some((value) => !!value)
    || !!(errors.discountedDailyPrice || errors.hourlyPrice || errors.discountedHourlyPrice || errors.biWeeklyPrice || errors.discountedBiWeeklyPrice || errors.weeklyPrice || errors.discountedWeeklyPrice || errors.monthlyPrice || errors.discountedMonthlyPrice)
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
  const insuranceType = useWatch({ control, name: 'insuranceType' })
  const depositWatch = useWatch({ control, name: 'deposit' })
  const franchiseWatch = useWatch({ control, name: 'franchiseAmount' })
  const franchiseApplies = insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise
  const depositBelowFranchise = franchiseApplies && Number(franchiseWatch) > 0 && depositWatch !== '' && Number(depositWatch) < Number(franchiseWatch)
  const franchiseReducedWatch = useWatch({ control, name: 'franchiseReducedAmount' })
  const franchiseReducedInvalid = franchiseApplies && Number(franchiseWatch) > 0 && franchiseReducedWatch !== '' && Number(franchiseReducedWatch) >= Number(franchiseWatch)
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
  // More opens itself only to reveal a validation error inside it.
  const moreHasErrors = !!(errors.garageExpectedBack || errors.franchiseAmount || errors.franchiseReducedAmount || errors.franchiseBuybackDailyRate || errors.co2 || errors.tankCapacityLitres || errors.rating)

  const handleBeforeUpload = () => {
    setLoading(true)
  }

  const handleImageChange = (_image: bookcarsTypes.Car | string | null) => {
    setLoading(false)
    setImage(_image as string)

    if (_image !== null) {
      setImageError(false)
    }
  }

  const handleImageValidate = (valid: boolean) => {
    if (!valid) {
      setImageSizeError(true)
      setImageError(false)
      setLoading(false)
    } else {
      setImageSizeError(false)
      setImageError(false)
    }
  }

  const extraToNumber = (extra: string) => (extra === '' ? -1 : Number(extra))

  const getPrice = (price: string) => (price && Number(price)) || null

  const onSubmit = async (data: FormFields) => {
    if (!depositConfirmed) {
      setError('deposit', { type: 'manual', message: strings.DEPOSIT_PREFILL_UNCONFIRMED })
      setFocus('deposit')
      return
    }
    try {
      if (isAdmin && !data.supplier?._id) {
        setError('supplier', { type: 'manual', message: commonStrings.REQUIRED })
        setSupplierError(true)
        return
      }
      if (!image) {
        setImageError(true)
        setImageSizeError(false)
        setLoading(false)
        return
      }

      if (data.licensePlate) {
        // F5b (F5a §7 edge): scope the pre-flight to the selected
        // supplier — the server rule is per-agency.
        const res = await CarService.validateLicensePlate(data.licensePlate, data.supplier?._id)
        if (res === 204) {
          helper.error(null, strings.LICENSE_PLATE_ALREADY_EXISTS)
          return
        }
      }

      const payload: bookcarsTypes.CreateCarPayload = {
        loggedUser: user!._id!,
        name: data.name,
        licensePlate: data.licensePlate || '',
        // F5b (W2-12/W2-13/W2-19): identity + odometer + insurance policy
        // — sent only when set; empty fields are omitted, never sent as ''.
        make: data.make || undefined,
        model: data.model || undefined,
        year: data.year ? Number(data.year) : undefined,
        odometerKm: data.odometerKm ? Number(data.odometerKm) : undefined,
        insuranceProvider: data.insuranceProvider || undefined,
        insurancePolicyNumber: data.insurancePolicyNumber || undefined,
        insuranceType: (data.insuranceType || undefined) as bookcarsTypes.CarInsuranceType | undefined,
        franchiseAmount: (data.insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && data.insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise && data.franchiseAmount) ? Number(data.franchiseAmount) : undefined,
        franchiseReducedAmount: (data.insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && data.insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise && data.franchiseReducedAmount) ? Number(data.franchiseReducedAmount) : undefined,
        franchiseBuybackDailyRate: (data.insuranceType !== bookcarsTypes.CarInsuranceType.RcOnly && data.insuranceType !== bookcarsTypes.CarInsuranceType.ZeroFranchise && data.franchiseBuybackDailyRate) ? Number(data.franchiseBuybackDailyRate) : undefined,
        supplier: data.supplier?._id!,
        minimumAge: Number.parseInt(data.minimumAge, 10),
        locations: data.locations.map((l) => l._id),
        dailyPrice: Number(data.dailyPrice),
        discountedDailyPrice: getPrice(data.discountedDailyPrice || ''),
        hourlyPrice: getPrice(data.hourlyPrice || ''),
        discountedHourlyPrice: getPrice(data.discountedHourlyPrice || ''),
        biWeeklyPrice: getPrice(data.biWeeklyPrice || ''),
        discountedBiWeeklyPrice: getPrice(data.discountedBiWeeklyPrice || ''),
        weeklyPrice: getPrice(data.weeklyPrice || ''),
        discountedWeeklyPrice: getPrice(data.discountedWeeklyPrice || ''),
        monthlyPrice: getPrice(data.monthlyPrice || ''),
        discountedMonthlyPrice: getPrice(data.discountedMonthlyPrice || ''),
        deposit: Number(data.deposit),
        available: data.available,
        operationalStatus: data.operationalStatus,
        fullyBooked: data.fullyBooked,
        comingSoon: data.comingSoon,
        blockOnPay: data.blockOnPay,
        type: data.type,
        gearbox: data.gearbox,
        aircon: data.aircon,
        image,
        seats: Number.parseInt(data.seats, 10),
        doors: Number.parseInt(data.doors, 10),
        fuelPolicy: data.fuelPolicy,
        mileage: extraToNumber(data.mileage || ''),
        cancellation: extraToNumber(data.cancellation || ''),
        amendments: extraToNumber(data.amendments || ''),
        theftProtection: extraToNumber(data.theftProtection || ''),
        collisionDamageWaiver: extraToNumber(data.collisionDamageWaiver || ''),
        fullInsurance: extraToNumber(data.fullInsurance || ''),
        additionalDriver: extraToNumber(data.additionalDriver || ''),
        range: data.range,
        multimedia: data.multimedia || [],
        rating: data.rating ? Number(data.rating) : undefined,
        co2: data.co2 ? Number(data.co2) : undefined,
        tankCapacityLitres: data.tankCapacityLitres ? Number(data.tankCapacityLitres) : undefined,
        // GA-PAR-08: financing block — sent only when at least one field
        // is set; empty fields are omitted, never sent as empty strings.
        // 22 Dec guide: Cash / no type = no loan tracking, so stale
        // loan fields (filled, then type switched) are never sent -
        // a type-less block with instalments would otherwise count
        // as financed on the dashboard and in reminders.
        financing: (() => {
          const isLoan = !!data.financingType && data.financingType !== bookcarsTypes.CarFinancingType.Cash
          const hasInput = !!(data.financingType || data.financingPurchasePrice
            || (isLoan && (data.financingLender || data.financingInstalmentAmount || data.financingDownPayment
              || data.financingDurationMonths || data.financingFirstDueDate || data.financingNextDueDate
              || data.financingRemainingAmount || data.financingAutoDebit)))
          return hasInput
            ? {
              type: data.financingType || undefined,
              purchasePrice: data.financingPurchasePrice ? Number(data.financingPurchasePrice) : undefined,
              lender: isLoan ? data.financingLender || undefined : undefined,
              instalmentAmount: isLoan && data.financingInstalmentAmount ? Number(data.financingInstalmentAmount) : undefined,
              downPayment: isLoan && data.financingDownPayment ? Number(data.financingDownPayment) : undefined,
              durationMonths: isLoan && data.financingDurationMonths ? Number(data.financingDurationMonths) : undefined,
              firstDueDate: isLoan ? data.financingFirstDueDate || undefined : undefined,
              nextDueDate: isLoan ? data.financingNextDueDate || undefined : undefined,
              remainingAmount: isLoan && data.financingRemainingAmount ? Number(data.financingRemainingAmount) : undefined,
              autoDebit: isLoan ? data.financingAutoDebit || undefined : undefined,
            }
            : undefined
        })(),
        insuranceExpiryDate: data.insuranceExpiryDate || undefined,
        technicalInspectionExpiryDate: data.technicalInspectionExpiryDate || undefined,
        vignetteExpiryDate: data.vignetteExpiryDate || undefined,
        // Paper/GPS amounts ride on the car payload; the backend
        // sync auto-creates the recurrent obligations (one door).
        insuranceAmount: data.insuranceAmount ? Number(data.insuranceAmount) : undefined,
        technicalInspectionAmount: data.technicalInspectionAmount ? Number(data.technicalInspectionAmount) : undefined,
        vignetteAmount: data.vignetteAmount ? Number(data.vignetteAmount) : undefined,
        gpsAmount: data.gpsAmount ? Number(data.gpsAmount) : undefined,
        gpsExpiryDate: data.gpsNextDueDate || undefined,
        otherDocumentExpiryDate: data.otherDocumentExpiryDate || undefined,
        // Scorecard #17: garage block — sent only when at least one field
        // is set; empty fields are omitted, never sent as empty strings.
        garage: (data.garageName || data.garageSince || data.garageExpectedBack)
          ? {
            garageName: data.garageName || undefined,
            since: data.garageSince || undefined,
            expectedBack: data.garageExpectedBack || undefined,
          }
          : undefined,
        // Oil/filter km: not sent (maintenance schedules own it).
        isDateBasedPrice: data.isDateBasedPrice,
        dateBasedPrices: data.dateBasedPrices || [],
      }

      const car = await CarService.create(payload)

      if (car && car._id) {
        // Upload the staged labelled side photos into their slots.
        // The car is already saved: a failed photo never blocks the
        // create, it is reported and retryable from UpdateCar.
        let slotUploadFailed = false
        for (const slot of CAR_PHOTO_SLOTS) {
          const file = stagedSlots[slot]
          if (file) {
            try {
              await CarService.uploadCarImage(car._id, file, slot)
            } catch {
              slotUploadFailed = true
            }
          }
        }
        if (slotUploadFailed) {
          helper.error(null, strings.PHOTO_SLOTS_UPLOAD_FAILED)
        }
        // ONE next step (27 Dec dedup): papers & expenses live in
        // Expenses > Cars. Dialog offers that single door, or Later.
        setCreatedCarId(car._id)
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

  const onLoad = (user?: bookcarsTypes.User) => {
    if (user && user.verified) {
      setVisible(true)

      if (user.type === bookcarsTypes.RecordType.Admin) {
        setIsAdmin(true)
      }

      if (user.type === bookcarsTypes.RecordType.Supplier) {
        setValue('supplier', {
          _id: user._id,
          name: user.fullName,
          image: user.avatar,
        } as Supplier)
        setIsSupplier(true)
      }
    }
  }

  const handleCancel = async () => {
    if (image) {
      await CarService.deleteTempImage(image)
    }
    navigate('/cars')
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
      <div className="create-car">
        <Paper className="car-form car-form-wrapper" elevation={10} style={visible ? {} : { display: 'none' }}>
          <h1 className="car-form-title">{strings.NEW_CAR_HEADING}</h1>
          <p className="form-help">{strings.DEFAULTS_HELP}</p>
          <form onSubmit={handleSubmit(onSubmit, onError)}>
            <Avatar
              type={bookcarsTypes.RecordType.Car}
              mode="create"
              record={null}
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

            <Typography variant="subtitle2" className="car-media-title">{strings.PHOTO_SLOTS_HEADING}</Typography>
            <p className="form-help">{strings.PHOTO_SLOTS_HELP}</p>
            <CarPhotoSlots
              values={stagedSlotValues}
              onPick={(slot, file) => setStagedSlots((prev) => ({ ...prev, [slot]: file }))}
              onRemove={(slot) => setStagedSlots((prev) => {
                const next = { ...prev }
                delete next[slot]
                return next
              })}
            />

            <FormControl fullWidth margin="dense">
              <InputLabel className="required" htmlFor="cc-name">{strings.NAME}</InputLabel>
              <Input
                id="cc-name"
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
              <InputLabel className="required" htmlFor="cc-license-plate">{strings.LICENSE_PLATE}</InputLabel>
              <Input
                id="cc-license-plate"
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

            {!isSupplier && isAdmin && (
              <FormControl fullWidth margin="dense" error={supplierError}>
                <SupplierSelectList
                  label={strings.SUPPLIER}
                  variant="standard"
                  onChange={(values) => {
                    setSupplierError(false)
                    setValue('supplier', values.length > 0 ? values[0] as Supplier : undefined)
                  }}
                />
                {(errors.supplier || supplierError) && <FormHelperText error>{errors.supplier?.message || commonStrings.REQUIRED}</FormHelperText>}
              </FormControl>
            )}

            <FormControl fullWidth margin="dense">
              <InputLabel className="required" htmlFor="cc-minimum-age">{strings.MINIMUM_AGE}</InputLabel>
              <Input
                id="cc-minimum-age"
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
                multiple
                required
                variant="standard"
                onChange={(values) => setValue('locations', values as Option[])}
              />
            </FormControl>

            <p className="form-help">{helpStrings.CAR_C7}</p>
            <FormControl fullWidth margin="dense">
              <TextField
                label={`${strings.DAILY_PRICE} (${csStrings.CAR_CURRENCY})`}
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

            {/* 29 Dec 2026 simplify: rare prices collapsed; daily + deposit stay visible. */}
            <details className="car-help-details" open={otherPricesOpen || undefined}>
              <summary>{strings.OTHER_PRICES_OPTIONAL}</summary>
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

            </details>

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
                  setDepositConfirmed(true)
                  if (errors.deposit) {
                    clearErrors('deposit')
                  }
                }}
              />
              {!depositConfirmed && (
                <Alert
                  severity="warning"
                  sx={{ mt: 1 }}
                  data-testid="deposit-prefill-unconfirmed"
                  action={(
                    <Button color="inherit" size="small" onClick={() => { setDepositConfirmed(true); clearErrors('deposit') }}>
                      {strings.DEPOSIT_CONFIRM}
                    </Button>
                  )}
                >
                  {strings.DEPOSIT_PREFILL_UNCONFIRMED}
                </Alert>
              )}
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

            {/* App-shape essential-first: available + fleet status stay
                visible with the essentials; garage, rare switches and
                spec selects live in the More fold below. */}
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

            {/* 27 Dec 2026 dedup: car form = car identity + rental
                terms only. Papers/credit/expenses are created in
                Expenses (one door); existing values round-trip
                unchanged on save. Insurance type/franchise stay:
                they are rental terms, not an expense. */}
            <details className="car-help-details" open={moreHasErrors || undefined}>
              <summary>{strings.CAR_MORE_OPTIONAL}</summary>
            <FormControl fullWidth margin="dense">
              <MultimediaList
                label={strings.MULTIMEDIA}
                value={multimedia as bookcarsTypes.CarMultimedia[]}
                onChange={(value) => {
                  const currentValue = getValues('multimedia')
                  if (JSON.stringify(currentValue) !== JSON.stringify(value)) {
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

            </details>

            <details>
              <summary>{helpStrings.ADVANCED_SECTION}</summary>
            <div className="info">
              <InfoIcon />
              <span>{commonStrings.OPTIONAL}</span>
            </div>
            <p className="form-help">{strings.EXTRAS_HELP}</p>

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
                {commonStrings.CREATE}
              </Button>
              <Button
                variant="contained"
                className="btn-secondary btn-margin-bottom"
                size="small"
                onClick={handleCancel}
              >
                {commonStrings.CANCEL}
              </Button>
            </div>

            <div className="form-error">
              {imageError && <Error message={commonStrings.IMAGE_REQUIRED} />}
              {imageSizeError && <Error message={strings.CAR_IMAGE_SIZE_ERROR} />}
              {/* {Object.keys(errors).length > 0 && <Error message={commonStrings.FORM_ERROR} />} */}
            </div>
          </form>
        </Paper>
      </div>

      <Dialog open={!!createdCarId} onClose={() => navigate('/cars')} fullWidth maxWidth="xs">
        <DialogTitle>{simpleStrings.SETUP_TITLE}</DialogTitle>
        <DialogContent>{simpleStrings.SETUP_HELP}</DialogContent>
        <DialogActions>
          <Button onClick={() => navigate('/cars')} sx={{ minHeight: 44 }}>{simpleStrings.SETUP_LATER}</Button>
          <Button
            variant="contained"
            sx={{ minHeight: 44 }}
            onClick={() => navigate(`/maintenance?tab=cars&car=${createdCarId}&add=car`)}
          >
            {simpleStrings.ADD_PAPERS_EXPENSES}
          </Button>
        </DialogActions>
      </Dialog>

      {(loading || isSubmitting) && <Backdrop text={commonStrings.PLEASE_WAIT} />}
    </Layout >
  )
}

export default CreateCar
