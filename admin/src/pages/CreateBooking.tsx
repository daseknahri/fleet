import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  FormControl,
  Button,
  Paper,
  FormControlLabel,
  Checkbox,
  Switch,
  FormHelperText,
  InputLabel,
  Input,
  MenuItem,
  Select,
  TextField
} from '@mui/material'
import {
  Info as InfoIcon,
  Person as DriverIcon
} from '@mui/icons-material'
import { DateTimeValidationError } from '@mui/x-date-pickers'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as blStrings } from '@/lang/booking-list'
import { strings as bfStrings } from '@/lang/booking-filter'
import { strings as csStrings } from '@/lang/cars'
import { strings } from '@/lang/create-booking'
import { strings as helpStrings } from '@/lang/help-texts'
import * as UserService from '@/services/UserService'
import * as BookingService from '@/services/BookingService'
import * as CarService from '@/services/CarService'
import * as AgentService from '@/services/AgentService'
import * as PricingCatalogService from '@/services/PricingCatalogService'
import { strings as agentStrings } from '@/lang/agents'
import * as helper from '@/utils/helper'
import { isCommissionValueValid } from '@/utils/formValidation'
import SupplierSelectList from '@/components/SupplierSelectList'
import UserSelectList from '@/components/UserSelectList'
import LocationSelectList from '@/components/LocationSelectList'
import CarSelectList from '@/components/CarSelectList'
import DateTimePicker from '@/components/DateTimePicker'
import DatePicker from '@/components/DatePicker'
import { Option, Supplier } from '@/models/common'
import { createSchema, CreateFormFields } from '@/models/BookingForm'
import DeliveryFields, { emptyLeg, legError, legPayload } from '@/components/DeliveryFields'
import CompactSection from '@/components/CompactSection'
import { strings as deliveryStrings } from '@/lang/delivery'
import type { DeliveryLegForm } from '@/components/DeliveryFields'

import useDirtyFormWarning from '@/hooks/useDirtyFormWarning'
import { defaultBookingWindow, normalizeSlotWindow, plusOneDaySameTime } from '@/utils/bookingTimes'
import { isAgencyMidnight, plannedTimesUnconfirmed } from '@/utils/bookingTruth'
import { formatAgencyDate } from '@/utils/format'
import '@/assets/css/create-booking.css'

const CreateBooking = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const accessDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ManageBookings)

  const [isSupplier, setIsSupplier] = useState(false)
  const [visible, setVisible] = useState(false)
  const [carObj, setCarObj] = useState<bookcarsTypes.Car>()
  // F8 / W5 C2 — create-from-slot prefill (?car=&from=&to=, set by the
  // calendar when a free cell is clicked). The pickers show the
  // prefilled option via their `value` props; the form value itself is
  // what onSubmit reads (carObj), so the two stay in sync.
  const [prefillCar, setPrefillCar] = useState<bookcarsTypes.Car>()
  const [prefillSupplier, setPrefillSupplier] = useState<Supplier>()
  const [minDate, setMinDate] = useState<Date>()
  const [fromError, setFromError] = useState(false)
  const [toError, setToError] = useState(false)
  // GA-PAR-07: apporteur picker (active agents of the booking's agency) +
  // optional per-contract commission override.
  const [agents, setAgents] = useState<bookcarsTypes.Agent[]>([])
  const [agentId, setAgentId] = useState('')
  const [agentMode, setAgentMode] = useState<bookcarsTypes.CommissionMode | ''>('')
  const [agentValue, setAgentValue] = useState('')
  // GA-PAR-10: 409-retry overlap exception — hidden until a conflict
  // response reveals it, and only ever offered to Owner/Manager.
  const [isAdmin, setIsAdmin] = useState(false)
  const canOverlapException = agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
    || isAdmin
  const [overlapConflict, setOverlapConflict] = useState(false)
  const [overlapReason, setOverlapReason] = useState('')
  // CreateBooking 400 fix: eligibility override (under minimum age /
  // licence expiry) — revealed by the server's 409 ELIGIBILITY_WARNING,
  // Owner/Manager (or platform admin) only, reason recorded server-side.
  const [eligibilityConflict, setEligibilityConflict] = useState(false)
  const [eligibilityReason, setEligibilityReason] = useState('')
  // R6 truth (R3 B6 follow-up): premium caution > 5,000 needs an
  // Owner/Manager reason in THIS form (backend 409
  // CAUTION_OVERRIDE_REQUIRED without depositOverride.reason).
  // Shown proactively when the chosen car's effective caution
  // exceeds the cap, and revealed by that 409 as a fallback (the
  // server reprices with priceChangeRate, so the client estimate
  // can miss). Counter staff see the cap warning instead - never a
  // silent cap discovered at handover.
  const [cautionConflict, setCautionConflict] = useState(false)
  const [cautionReason, setCautionReason] = useState('')
  // R9-61 - reserved periods of the chosen car (GET /api/car/:id/
  // reserved-periods): greyed-out picker days + the list below the
  // pickers. R9-60 - the submit guard below reads the same list.
  const [reservedPeriods, setReservedPeriods] = useState<bookcarsTypes.CarReservedPeriod[]>([])
  const [reservedLoading, setReservedLoading] = useState(false)
  // Help+simplify: a failed reserved-periods load must never look
  // like a free car (B-P0-2) — it blocks submit until a retry loads.
  const [reservedLoadFailed, setReservedLoadFailed] = useState(false)
  const [agentsLoadFailed, setAgentsLoadFailed] = useState(false)
  const [overlapWarning, setOverlapWarning] = useState(false)
  const [deliveryLeg, setDeliveryLeg] = useState<DeliveryLegForm>(emptyLeg())
  const [collectionLeg, setCollectionLeg] = useState<DeliveryLegForm>(emptyLeg())
  const [discountAmount, setDiscountAmount] = useState('')
  const [discountReason, setDiscountReason] = useState('')
  // R36 money growth — staff promo code + extras picker. Only the
  // code and extra ids travel; the server prices both.
  const [promoCode, setPromoCode] = useState('')
  const [extrasCatalogue, setExtrasCatalogue] = useState<bookcarsTypes.RentalExtra[]>([])
  const [selectedExtras, setSelectedExtras] = useState<Record<string, number>>({})
  // Opfix27 A - explicit confirmation that a 00:00 endpoint is the
  // real agreed time (backend BOOKING_TIME_UNCONFIRMED otherwise).
  const [midnightConfirmed, setMidnightConfirmed] = useState(false)
  // Car-Pro R2 operator: inline new client - same payload and
  // duplicate handling as QuickCreate/CreateUser (phone-only walk-in
  // allowed, never an invented email), then the created client is
  // looked up and selected for this booking. Gated on ManageClients
  // (owner/admin/supplier always); everyone else keeps the picker.
  const [newClientName, setNewClientName] = useState('')
  const [newClientPhone, setNewClientPhone] = useState('')
  const [newClientEmail, setNewClientEmail] = useState('')
  const [newClientBirthDate, setNewClientBirthDate] = useState<Date | undefined>(undefined)
  const [newClientBusy, setNewClientBusy] = useState(false)
  const [newClientDone, setNewClientDone] = useState('')
  const [newClientError, setNewClientError] = useState('')

  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors, isSubmitting, isDirty },
    clearErrors,
    getValues,
  } = useForm<CreateFormFields>({
    resolver: zodResolver(createSchema),
    mode: 'onSubmit',
    defaultValues: {
      // 25 Dec 2026 — pickup defaults to now (rounded), return to the
      // same time tomorrow: no more date-only 00:00 plans. Editable.
      ...defaultBookingWindow(),
      supplier: undefined,
      driver: undefined,
      pickupLocation: undefined,
      dropOffLocation: undefined,
      car: undefined,
      // Only Pending is creatable (backend 400s Cancelled/Deposit/Paid).
      status: 'pending',
      channel: 'whatsapp',
      depositMethod: undefined,
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
      additionalDriverFullName: '',
      additionalDriverEmail: '',
      additionalDriverPhone: '',
    }
  })

  useDirtyFormWarning(isDirty)
  const supplier = useWatch({ control, name: 'supplier' })
  const supplierId = supplier?._id as string | undefined

  // CreateBooking 400 fix: staff/manager/owner act for their own
  // agency — auto-set it from the membership context and hide the
  // free supplier picker (it listed every agency, the suppliers
  // endpoint is admin-only, and picking another agency 400'd).
  // Only a platform admin (no agency of their own) picks a supplier.
  const agencySupplierId = agencyPermissions?.supplier || undefined
  useEffect(() => {
    if (agencySupplierId && getValues('supplier')?._id !== agencySupplierId) {
      setValue('supplier', { _id: agencySupplierId, name: getValues('supplier')?.name || '' } as Supplier)
    }
  }, [agencySupplierId, getValues, setValue])
  const showSupplierPicker = isAdmin
    || (!!agencyPermissions?.loaded && !agencySupplierId && !isSupplier)

  // GA-PAR-07: load the agency's active agents for the picker whenever the
  // booking's supplier is known (the backend re-scopes to the caller's
  // agency; the picker is gated by ReadAgents on the backend route).
  useEffect(() => {
    let cancelled = false
    if (!supplierId) {
      setAgents([])
      return undefined
    }
    AgentService.listActivePicker(supplierId)
      .then((list) => {
        if (!cancelled) {
          setAgents(list)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAgents([])
          setAgentsLoadFailed(true)
        }
      })
    // R36 — extras picker for this agency (best-effort).
    PricingCatalogService.listExtras(supplierId, true)
      .then((list) => {
        if (!cancelled) {
          setExtrasCatalogue(list)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExtrasCatalogue([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [supplierId])

  // R9-61 - load the chosen car's reserved periods whenever it
  // changes (the prefill path sets carObj too, so it is covered).
  useEffect(() => {
    let cancelled = false
    const carId = carObj?._id
    setOverlapWarning(false)
    if (!carId) {
      setReservedPeriods([])
      return undefined
    }
    setReservedLoading(true)
    setReservedLoadFailed(false)
    CarService.getReservedPeriods(carId)
      .then((periods) => {
        if (!cancelled) {
          setReservedPeriods(periods)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReservedPeriods([])
          setReservedLoadFailed(true)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setReservedLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [carObj?._id])

  const pickupLocation = useWatch({ control, name: 'pickupLocation' })
  const dropOffLocation = useWatch({ control, name: 'dropOffLocation' })
  const driver = useWatch({ control, name: 'driver' })
  const channel = useWatch({ control, name: 'channel' })
  const depositMethod = useWatch({ control, name: 'depositMethod' })
  const from = useWatch({ control, name: 'from' })
  const to = useWatch({ control, name: 'to' })
  const additionalDriverEnabled = useWatch({ control, name: 'additionalDriver' })
  const cancellationOn = useWatch({ control, name: 'cancellation' })
  const amendmentsOn = useWatch({ control, name: 'amendments' })
  const theftProtectionOn = useWatch({ control, name: 'theftProtection' })
  const collisionDamageWaiverOn = useWatch({ control, name: 'collisionDamageWaiver' })
  const fullInsuranceOn = useWatch({ control, name: 'fullInsurance' })
  const optionsOnCount = [cancellationOn, amendmentsOn, theftProtectionOn, collisionDamageWaiverOn, fullInsuranceOn, additionalDriverEnabled].filter(Boolean).length
  // Compact UI (24 Dec 2026): live estimated total for the sticky
  // bar, recomputed from the same helper the submit path uses.
  // Estimate only — the server reprices on create.
  const [previewPrice, setPreviewPrice] = useState<number>()
  const [submitError, setSubmitError] = useState('')
  useEffect(() => {
    if (!carObj || !from || !to || from >= to) {
      setPreviewPrice(undefined)
      return
    }
    try {
      const price = bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, {
        cancellation: !!cancellationOn,
        amendments: !!amendmentsOn,
        theftProtection: !!theftProtectionOn,
        collisionDamageWaiver: !!collisionDamageWaiverOn,
        fullInsurance: !!fullInsuranceOn,
        additionalDriver: !!additionalDriverEnabled,
      })
      const discount = discountAmount.trim() === '' ? 0 : Number(discountAmount)
      const rentalDays = Math.max(1, bookcarsHelper.days(from, to))
      const extrasTotal = extrasCatalogue.reduce((sum, extra) => {
        const quantity = selectedExtras[extra._id!] || 0
        if (!quantity) {
          return sum
        }
        return sum + (extra.pricingMode === 'perDay' ? extra.price * quantity * rentalDays : extra.price * quantity)
      }, 0)
      const gross = price + extrasTotal
      setPreviewPrice(Number.isFinite(discount) && discount > 0 ? Math.max(0, gross - discount) : gross)
    } catch {
      setPreviewPrice(undefined)
    }
  }, [carObj, from, to, cancellationOn, amendmentsOn, theftProtectionOn, collisionDamageWaiverOn, fullInsuranceOn, additionalDriverEnabled, discountAmount, extrasCatalogue, selectedExtras])

  useEffect(() => {
    if (from) {
      const _minDate = new Date(from)
      _minDate.setDate(_minDate.getDate() + 1)
      setMinDate(_minDate)
    } else {
      setMinDate(undefined)
    }
  }, [from])

  // R9-61 - a calendar day is disabled when it overlaps a reserved
  // period ([from, to): a day starting exactly at `to` is free).
  const shouldDisableDate = (date: Date) => {
    const dayStart = new Date(date)
    dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(dayStart)
    dayEnd.setDate(dayEnd.getDate() + 1)
    return reservedPeriods.some((period) => dayStart < new Date(period.to) && dayEnd > new Date(period.from))
  }

  // Locations the chosen car can actually be picked up / returned at
  // (the backend 400s any other location). Car payloads carry either
  // populated locations or raw ids depending on the endpoint.
  const carLocationIds = (car?: bookcarsTypes.Car): string[] => (car?.locations || [])
    .map((location) => (typeof location === 'string' ? location : location?._id))
    .filter((id): id is string => !!id)

  const canCreateClientInline = isAdmin || isSupplier
    || (!!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ManageClients))

  const handleCreateClientInline = async () => {
    setNewClientDone('')
    setNewClientError('')
    if (!newClientName.trim() || !newClientPhone.trim() || !newClientBirthDate) {
      setNewClientError(commonStrings.REQUIRED)
      return
    }
    setNewClientBusy(true)
    try {
      const payload: bookcarsTypes.CreateUserPayload = {
        email: newClientEmail.trim() || undefined,
        phone: newClientPhone.trim(),
        whatsappNumber: newClientPhone.trim(),
        location: '',
        bio: '',
        fullName: newClientName.trim(),
        type: bookcarsTypes.UserType.User,
        birthDate: newClientBirthDate,
        language: UserService.getLanguage(),
        supplier: isAdmin ? undefined : supplierId,
      }
      const status = await UserService.create(payload)
      if (status !== 200) {
        setNewClientError(strings.REQUIRED_FIELDS)
        return
      }
      // create returns a status, not the record: look the client up
      // by exact phone in this agency and select them. If the lookup
      // cannot prove the row, say so plainly - never fake a selection.
      const found = await UserService.getDrivers(newClientPhone.trim(), 1, 10, supplierId)
      const rows = (found && found.length > 0 ? found[0]?.resultData : []) || []
      const match = rows.find((row) => (row.phone || '').replace(/[^+\d]/g, '') === newClientPhone.trim().replace(/[^+\d]/g, ''))
      if (match?._id) {
        setValue('driver', { _id: match._id, name: `${match.fullName} — ${match.phone || newClientPhone.trim()}` } as Option)
        setNewClientDone(strings.NEW_CLIENT_CREATED)
      } else {
        setNewClientDone(strings.NEW_CLIENT_CREATED_PICK)
      }
      setNewClientName('')
      setNewClientPhone('')
      setNewClientEmail('')
      setNewClientBirthDate(undefined)
    } catch (err) {
      const duplicate = helper.getDuplicateCreateError(err)
      if (duplicate) {
        setNewClientError(duplicate.existing?.fullName
          ? `${duplicate.existing.fullName} — ${strings.NEW_CLIENT_CREATED_PICK}`
          : strings.NEW_CLIENT_CREATED_PICK)
      } else {
        helper.error(err)
      }
    } finally {
      setNewClientBusy(false)
    }
  }

  const onSubmit = async (data: CreateFormFields) => {
    setSubmitError('')
    if (!carObj || fromError || toError) {
      setSubmitError(strings.REQUIRED_FIELDS)
      return
    }

    // Opfix26 B - a new booking needs real pickup/return hours: a
    // stored 00:00 is a date-only placeholder, and pricing the day
    // count from it is provisional at best. Existing bookings stay
    // editable in UpdateBooking (hints only) so other fixes are
    // never trapped behind a time correction.
    if (plannedTimesUnconfirmed(data.from, data.to) && !midnightConfirmed) {
      setSubmitError(isAgencyMidnight(data.from) ? blStrings.PICKUP_TIME_HINT : blStrings.RETURN_TIME_HINT)
      return
    }

    // R9-60 - UI guard: refuse a conflicting submit before the
    // server does (409). The server check stays the authority (a
    // stale list / a race can still 409); the exception retry
    // (overlapConflict) skips the guard by design.
    if (data.from && data.to && !overlapConflict && reservedPeriods.some((period) => data.from! < new Date(period.to) && data.to! > new Date(period.from))) {
      setOverlapWarning(true)
      helper.error(undefined, strings.OVERLAP_WARNING)
      return
    }
    setOverlapWarning(false)

    // R6: premium caution - Owner/Manager must write the reason
    // before submit; counter submits capped (warned in the form).
    const effectiveCaution = Number((Number(carObj.deposit || 0) * (1 + (carObj.supplier?.priceChangeRate || 0) / 100)).toFixed(2))
    if ((effectiveCaution > 5000 || cautionConflict) && canOverlapException
      && (cautionReason.trim().length < 3 || cautionReason.trim().length > 1000)) {
      setCautionConflict(true)
      setSubmitError(strings.PREMIUM_CAUTION_REASON)
      helper.error(undefined, strings.PREMIUM_CAUTION_REASON)
      return
    }

    const legProblem = legError(deliveryLeg) || legError(collectionLeg)
    if (legProblem) {
      setSubmitError(legProblem)
      return
    }

    const additionalDriverSet = helper.carOptionAvailable(carObj, 'additionalDriver') && data.additionalDriver

    const booking: bookcarsTypes.Booking = {
      supplier: data.supplier?._id!,
      car: carObj._id,
      driver: data.driver?._id,
      pickupLocation: data.pickupLocation!._id,
      dropOffLocation: data.dropOffLocation!._id,
      from: data.from!,
      to: data.to!,
      status: data.status as bookcarsTypes.BookingStatus,
      channel: data.channel as bookcarsTypes.BookingChannel,
      depositMethod: data.depositMethod as bookcarsTypes.DepositMethod | undefined,
      cancellation: data.cancellation,
      amendments: data.amendments,
      theftProtection: data.theftProtection,
      collisionDamageWaiver: data.collisionDamageWaiver,
      fullInsurance: data.fullInsurance,
      additionalDriver: additionalDriverSet,
      delivery: legPayload(deliveryLeg),
      returnCollection: legPayload(collectionLeg),
    }

    // GA-PAR-07: attach the apporteur; mode/value are sent only when the
    // operator overrode them — the server applies the agent default
    // otherwise and always computes the snapshot amount itself.
    if (agentId) {
      const agentPayload: { agent: string, mode?: bookcarsTypes.CommissionMode, value?: number } = { agent: agentId }
      if (agentMode) {
        agentPayload.mode = agentMode
      }
      if (agentValue !== '' && Number.isFinite(Number(agentValue))) {
        agentPayload.value = Number(agentValue)
      }
      booking.agent = agentPayload as bookcarsTypes.BookingAgentSnapshot
    }

    let _additionalDriver: bookcarsTypes.AdditionalDriver | undefined = undefined
    if (additionalDriverSet) {
      _additionalDriver = {
        fullName: data.additionalDriverFullName!,
        email: data.additionalDriverEmail!,
        phone: data.additionalDriverPhone!,
        birthDate: data.additionalDriverBirthDate!,
      }
    }

    const options: bookcarsTypes.CarOptions = {
      cancellation: data.cancellation,
      amendments: data.amendments,
      theftProtection: data.theftProtection,
      collisionDamageWaiver: data.collisionDamageWaiver,
      fullInsurance: data.fullInsurance,
      additionalDriver: additionalDriverSet,
    }

    // E2E-A: percent commission capped at 100, whitespace is not 0.
    if (agentId && agentValue.trim() !== '' && !isCommissionValueValid(agentMode || agents.find((agent) => agent._id === agentId)?.commissionMode || 'fixed', agentValue)) {
      helper.error(undefined, strings.REQUIRED_FIELDS)
      return
    }

    // GA-PAR-10: on the retry after a revealed conflict, the same
    // payload is resubmitted with the exception reason attached; the
    // backend re-checks the role and stamps author/time server-side.
    if (overlapConflict) {
      if (!canOverlapException || overlapReason.trim().length < 3 || overlapReason.trim().length > 1000) {
        helper.error(undefined, strings.OVERLAP_REASON)
        return
      }
      booking.overlapException = { reason: overlapReason }
    }

    try {
      // use bookcarsHelper.calculatePrice
      const price = await bookcarsHelper.calculateTotalPrice(carObj, from!, to!, carObj.supplier.priceChangeRate || 0, options)
      // R18 — server reprices; a discount is explicit amount + reason.
      const discount = discountAmount.trim() === '' ? 0 : Number(discountAmount)
      // Delivery/collection fees fold into the server total, so the
      // discount cap includes them (empty fee = agency default, which
      // only the server knows — the cap then stays the rent part).
      const legFees = (deliveryLeg.requested && deliveryLeg.fee.trim() !== '' ? Number(deliveryLeg.fee) : 0)
        + (collectionLeg.requested && collectionLeg.fee.trim() !== '' ? Number(collectionLeg.fee) : 0)
      if (!Number.isFinite(discount) || discount < 0 || discount > price + legFees || (discount > 0 && discountReason.trim().length < 3)) {
        helper.error(undefined, strings.DISCOUNT_REASON)
        return
      }
      booking.price = Number((price - discount).toFixed(2))
      const payload: bookcarsTypes.UpsertBookingPayload = discount > 0
        ? { booking, additionalDriver: _additionalDriver, discountAmount: discount, discountReason: discountReason.trim() }
        : { booking, additionalDriver: _additionalDriver }
      // R36 — code + ids only; the server prices promo and extras.
      if (promoCode.trim()) {
        payload.promoCode = promoCode.trim().toUpperCase()
      }
      const extraSelections = Object.entries(selectedExtras)
        .filter(([, quantity]) => quantity > 0)
        .map(([extraId, quantity]) => ({ extraId, quantity }))
      if (extraSelections.length > 0) {
        payload.extraSelections = extraSelections
      }
      // Eligibility override retry: attach the Owner/Manager reason;
      // the backend re-checks the role and stamps who/when + warnings.
      if (plannedTimesUnconfirmed(data.from, data.to) && midnightConfirmed) {
        payload.confirmMidnightTimes = true
      }
      if (eligibilityConflict) {
        if (!canOverlapException || eligibilityReason.trim().length < 3 || eligibilityReason.trim().length > 1000) {
          helper.error(undefined, strings.ELIGIBILITY_REASON)
          return
        }
        payload.eligibilityOverride = { reason: eligibilityReason.trim() }
      }
      // R6: attach the premium-caution reason; the backend
      // re-checks role + cap and stamps who/when/warning.
      if ((effectiveCaution > 5000 || cautionConflict) && canOverlapException) {
        payload.depositOverride = { reason: cautionReason.trim() }
      }

      const _booking = await BookingService.create(payload)

      if (_booking && _booking._id) {
        // Autopilot R1 Lane A: land on the new booking (confirm /
        // record payment / print are the next operator steps),
        // not the dashboard dead end.
        navigate(`/update-booking?b=${_booking._id}`)
      } else {
        helper.error()
      }
    } catch (err) {
      // GA-PAR-10: a 409 conflict reveals the exception offer to
      // Owner/Manager only; everyone else keeps the plain error.
      // CreateBooking 400 fix: an ELIGIBILITY_WARNING 409 reveals the
      // eligibility-override offer instead (same Owner/Manager gate);
      // every other refusal surfaces the server's own text in the
      // toast via helper.error, so the operator sees the real cause.
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      const errorCode = helper.getErrorCode(err)
      if (httpStatus === 409 && errorCode === 'ELIGIBILITY_WARNING'
        && canOverlapException && !eligibilityConflict) {
        setEligibilityConflict(true)
        helper.error(err)
        return
      }
      // R6: a caution 409 reveals the reason field, never the
      // overlap exception (it previously fell into that branch).
      if (httpStatus === 409 && errorCode === 'CAUTION_OVERRIDE_REQUIRED'
        && canOverlapException && !cautionConflict) {
        setCautionConflict(true)
        helper.error(err)
        return
      }
      if (httpStatus === 409 && errorCode !== 'ELIGIBILITY_WARNING'
        && errorCode !== 'CAUTION_OVERRIDE_REQUIRED'
        && canOverlapException && !overlapConflict) {
        setOverlapConflict(true)
        helper.error(err)
        return
      }
      helper.error(err)
    }
  }

  const onLoad = (user?: bookcarsTypes.User) => {
    if (user) {
      setVisible(true)
      setIsAdmin(user.type === bookcarsTypes.RecordType.Admin)

      if (user.type === bookcarsTypes.RecordType.Supplier) {
        setValue('supplier', { _id: user._id, name: user.fullName, image: user.avatar } as Supplier)
        setIsSupplier(true)
      }

      // F8 / W5 C2 — create-from-slot prefill. Invalid params are
      // ignored silently (plain form); a car the caller cannot see
      // (404 / out of scope) leaves the car picker empty. Dates are
      // taken as-is from the slot; the form still validates them and
      // the submit still checks availability (409 on overlap).
      const params = new URLSearchParams(window.location.search)
      const fromParam = params.get('from')
      const toParam = params.get('to')
      const fromDate = fromParam ? new Date(fromParam) : null
      const toDate = toParam ? new Date(toParam) : null
      // A date-only slot (midnight) means no time was chosen: apply
      // the current time instead of storing a misleading 00:00.
      const slot = normalizeSlotWindow(fromDate, toDate)
      if (slot.from) {
        setValue('from', slot.from)
      }
      if (slot.to) {
        setValue('to', slot.to)
      }
      const carId = params.get('car')
      if (carId) {
        void (async () => {
          try {
            const car = await CarService.getCar(carId)
            if (!car) return
            setCarObj(car)
            setValue('car', car)
            setPrefillCar(car)
            if (user.type !== bookcarsTypes.RecordType.Supplier) {
              const carSupplier = car.supplier as bookcarsTypes.User | undefined
              if (carSupplier && typeof carSupplier === 'object') {
                const supplierOption = { _id: carSupplier._id, name: carSupplier.fullName, image: carSupplier.avatar } as Supplier
                setValue('supplier', supplierOption)
                setPrefillSupplier(supplierOption)
              }
            }
          } catch {
            // Out-of-scope / unknown car: leave the picker empty.
          }
        })()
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
      <div className="create-booking">
        <Paper className="booking-form booking-form-wrapper" elevation={10} style={visible ? {} : { display: 'none' }}>
          <h1 className="booking-form-title">{strings.NEW_BOOKING_HEADING}</h1>
          {submitError && (
            <Alert severity="error" sx={{ mb: 1 }} onClose={() => setSubmitError('')}>{submitError}</Alert>
          )}
          <form onSubmit={handleSubmit(onSubmit, () => setSubmitError(strings.REQUIRED_FIELDS))}>
            {showSupplierPicker && (
              <FormControl fullWidth margin="dense">
                <SupplierSelectList
                  label={blStrings.SUPPLIER}
                  required
                  variant="standard"
                  value={prefillSupplier}
                  onChange={(values) => {
                    // Agency changed (admin): every agency-scoped
                    // picker below must be re-picked for the new agency.
                    setValue('supplier', values.length > 0 ? values[0] as Option : undefined as never)
                    setValue('driver', undefined as never)
                    setValue('pickupLocation', undefined as never)
                    setValue('dropOffLocation', undefined as never)
                    setValue('car', undefined as never)
                    setCarObj(undefined)
                    setPrefillCar(undefined)
                  }}
                />
                {errors.supplier && <FormHelperText error>{commonStrings.REQUIRED}</FormHelperText>}
              </FormControl>
            )}

            <h2 className="create-step-title">{strings.STEP_PERIOD_CAR}</h2>
            <div className="resv-pair">
            <FormControl fullWidth margin="dense">
              <DateTimePicker
                label={commonStrings.FROM}
                value={from}
                // R10-B-01 - past dates are not bookable: today is the
                // earliest pickable day (same rule as the customer picker).
                minDate={new Date()}
                showClear
                required
                shouldDisableDate={shouldDisableDate}
                onChange={(date) => {
                  setValue('from', (date || undefined) as never)
                  setOverlapWarning(false)
                  setMidnightConfirmed(false)

                  // Keep a sane return at the same time instead of
                  // clearing it (re-picking landed at 00:00).
                  if (date && (!to || date >= to)) {
                    setValue('to', plusOneDaySameTime(date) as never)
                  }
                }}
                onError={(err: DateTimeValidationError) => {
                  if (err) {
                    setFromError(true)
                  } else {
                    setFromError(false)
                  }
                }}
                language={UserService.getLanguage()}
              />
              {isAgencyMidnight(from) && <p className="form-help" role="note">{blStrings.PICKUP_TIME_HINT}</p>}
            </FormControl>

            <FormControl fullWidth margin="dense">
              <DateTimePicker
                label={commonStrings.TO}
                value={to}
                minDate={minDate}
                showClear
                required
                shouldDisableDate={shouldDisableDate}
                onChange={(date) => {
                  setValue('to', (date || undefined) as never)
                  setOverlapWarning(false)
                  setMidnightConfirmed(false)
                }}
                onError={(err: DateTimeValidationError) => {
                  if (err) {
                    setToError(true)
                  } else {
                    setToError(false)
                  }
                }}
                language={UserService.getLanguage()}
              />
              {isAgencyMidnight(to) && <p className="form-help" role="note">{blStrings.RETURN_TIME_HINT}</p>}
            </FormControl>

            </div>
            {plannedTimesUnconfirmed(from, to) && (
              <FormControlLabel
                control={<Switch checked={midnightConfirmed} onChange={(e) => setMidnightConfirmed(e.target.checked)} />}
                label={blStrings.MIDNIGHT_CONFIRM}
                sx={{ minHeight: 44 }}
              />
            )}
            <p className="form-help">{strings.DATES_HELP}</p>

            <div className="resv-pair">
            <FormControl fullWidth margin="dense">
              <LocationSelectList
                label={bfStrings.PICK_UP_LOCATION}
                required
                variant="standard"
                supplierId={supplierId}
                value={pickupLocation}
                onChange={(values) => {
                  const next = values.length > 0 ? values[0] as Option : undefined
                  const previousPickup = getValues('pickupLocation')
                  const currentDropOff = getValues('dropOffLocation')
                  setValue('pickupLocation', next as never)
                  // Drop-off defaults to pickup: it follows while it
                  // is unset or still mirrors the previous pickup.
                  if (next && (!currentDropOff || currentDropOff._id === previousPickup?._id)) {
                    setValue('dropOffLocation', next)
                  }
                  // A pickup the chosen car does not serve strands
                  // the car (backend 400) — clear it for re-picking.
                  if (carObj && next && carLocationIds(carObj).length > 0
                    && !carLocationIds(carObj).includes(next._id)) {
                    setValue('car', undefined as never)
                    setCarObj(undefined)
                    setPrefillCar(undefined)
                  }
                }}
              />
              {errors.pickupLocation && <FormHelperText error>{commonStrings.REQUIRED}</FormHelperText>}
            </FormControl>

            <FormControl fullWidth margin="dense">
              <LocationSelectList
                label={bfStrings.DROP_OFF_LOCATION}
                required
                variant="standard"
                supplierId={supplierId}
                allowedIds={carObj ? carLocationIds(carObj) : undefined}
                value={dropOffLocation}
                onChange={(values) => setValue('dropOffLocation', values.length > 0 ? values[0] as Option : undefined as never)}
              />
              {errors.dropOffLocation && <FormHelperText error>{commonStrings.REQUIRED}</FormHelperText>}
            </FormControl>
            </div>

            <CarSelectList
              label={blStrings.CAR}
              supplier={supplier?._id!}
              pickupLocation={pickupLocation?._id!}
              value={prefillCar}
              onChange={(values) => {
                const _car = values.length > 0 ? values[0] as bookcarsTypes.Car : undefined
                setValue('car', _car as never)
                setCarObj(_car)
                if (_car) {
                  // A drop-off this car does not serve would 400 —
                  // reset it to the pickup (the default return).
                  const ids = carLocationIds(_car)
                  const currentDropOff = getValues('dropOffLocation')
                  const currentPickup = getValues('pickupLocation')
                  if (ids.length > 0 && currentDropOff && !ids.includes(currentDropOff._id)
                    && currentPickup && ids.includes(currentPickup._id)) {
                    setValue('dropOffLocation', currentPickup)
                  }
                  // Options the new car does not offer must not stay
                  // switched on (they would still be charged).
                  const optionKeys = ['cancellation', 'amendments', 'theftProtection', 'collisionDamageWaiver', 'fullInsurance', 'additionalDriver'] as const
                  optionKeys.forEach((key) => {
                    if (!helper.carOptionAvailable(_car, key)) {
                      setValue(key, false)
                    }
                  })
                }
              }}
              required
            />
            {errors.car && <FormHelperText error>{commonStrings.REQUIRED}</FormHelperText>}
            {carObj?.garage && <FormHelperText error>{helpStrings.GARAGE_CAR_WARNING}</FormHelperText>}
            {carObj && (carObj.deposit !== undefined || carObj.franchiseAmount !== undefined) && (
              <p className="car-money-line" data-testid="create-car-money">
                {carObj.franchiseAmount != null
                  ? strings.CAR_MONEY_LINE
                    .replace('{deposit}', bookcarsHelper.formatPrice(carObj.deposit || 0, commonStrings.CURRENCY, UserService.getLanguage()))
                    .replace('{franchise}', bookcarsHelper.formatPrice(carObj.franchiseAmount, commonStrings.CURRENCY, UserService.getLanguage()))
                  : strings.DEPOSIT_ONLY_LINE
                    .replace('{deposit}', bookcarsHelper.formatPrice(carObj.deposit || 0, commonStrings.CURRENCY, UserService.getLanguage()))}
              </p>
            )}
            {carObj && (Number((Number(carObj.deposit || 0) * (1 + (carObj.supplier?.priceChangeRate || 0) / 100)).toFixed(2)) > 5000 || cautionConflict) && (
              canOverlapException ? (
                <div className="overlap-exception" data-testid="premium-caution">
                  <div className="info">
                    <InfoIcon />
                    <span>{strings.PREMIUM_CAUTION_TITLE}</span>
                  </div>
                  <p>{strings.PREMIUM_CAUTION_HELP
                    .replace('{deposit}', bookcarsHelper.formatPrice(Number(carObj.deposit || 0), commonStrings.CURRENCY, UserService.getLanguage()))
                    .replace('{cap}', bookcarsHelper.formatPrice(5000, commonStrings.CURRENCY, UserService.getLanguage()))}</p>
                  <FormControl fullWidth margin="dense">
                    <TextField
                      label={strings.PREMIUM_CAUTION_REASON}
                      multiline
                      minRows={2}
                      required
                      value={cautionReason}
                      onChange={(e) => setCautionReason(e.target.value)}
                      inputProps={{ maxLength: 1000, 'data-testid': 'premium-caution-reason' }}
                    />
                  </FormControl>
                </div>
              ) : (
                <Alert severity="warning" sx={{ mt: 1 }} data-testid="premium-caution-capped">
                  {strings.PREMIUM_CAUTION_CAPPED
                    .replace('{deposit}', bookcarsHelper.formatPrice(Number(carObj.deposit || 0), commonStrings.CURRENCY, UserService.getLanguage()))
                    .replaceAll('{cap}', bookcarsHelper.formatPrice(5000, commonStrings.CURRENCY, UserService.getLanguage()))}
                </Alert>
              )
            )}

            <h2 className="create-step-title">{strings.STEP_CLIENT}</h2>
            <UserSelectList
              label={blStrings.DRIVER}
              required
              variant="standard"
              supplierId={supplierId}
              value={driver}
              onChange={(values) => setValue('driver', values.length > 0 ? values[0] as Option : undefined as never)}
            />
            {errors.driver && <FormHelperText error>{commonStrings.REQUIRED}</FormHelperText>}
            {canCreateClientInline && (
              <CompactSection id="create-new-client" title={strings.NEW_CLIENT_TITLE} summary={driver?.name || undefined}>
                <p className="form-help">{strings.NEW_CLIENT_HELP}</p>
                <FormControl fullWidth margin="dense">
                  <TextField label={commonStrings.FULL_NAME} required value={newClientName} onChange={(e) => setNewClientName(e.target.value)} />
                </FormControl>
                <div className="resv-pair">
                  <FormControl fullWidth margin="dense">
                    <TextField label={commonStrings.PHONE} required value={newClientPhone} onChange={(e) => setNewClientPhone(e.target.value)} inputProps={{ inputMode: 'tel', dir: 'ltr' }} />
                  </FormControl>
                  <FormControl fullWidth margin="dense">
                    <TextField label={commonStrings.EMAIL} type="email" value={newClientEmail} onChange={(e) => setNewClientEmail(e.target.value)} helperText={commonStrings.EMAIL_OPTIONAL_CLIENT} />
                  </FormControl>
                </div>
                <FormControl fullWidth margin="dense">
                  <DatePicker label={commonStrings.BIRTH_DATE} value={newClientBirthDate} required onChange={(date) => setNewClientBirthDate(date || undefined)} language={UserService.getLanguage()} />
                </FormControl>
                {newClientError && <FormHelperText error>{newClientError}</FormHelperText>}
                {newClientDone && <Alert severity="success" sx={{ mt: 1 }}>{newClientDone}</Alert>}
                <Button type="button" variant="outlined" size="small" disabled={newClientBusy} onClick={() => void handleCreateClientInline()}>
                  {strings.NEW_CLIENT_CREATE}
                </Button>
              </CompactSection>
            )}

            <FormControl fullWidth margin="dense">
              <InputLabel>{strings.CHANNEL}</InputLabel>
              <Select
                label={strings.CHANNEL}
                value={channel || 'whatsapp'}
                onChange={(e) => setValue('channel', e.target.value as 'whatsapp' | 'phone' | 'walkIn')}
              >
                <MenuItem value="whatsapp">{strings.CHANNEL_WHATSAPP}</MenuItem>
                <MenuItem value="phone">{strings.CHANNEL_PHONE}</MenuItem>
                <MenuItem value="walkIn">{strings.CHANNEL_WALKIN}</MenuItem>
              </Select>
              <FormHelperText>{helpStrings.BK_H08}</FormHelperText>
            </FormControl>

            {carObj && (
              <CompactSection
                id="create-reserved"
                title={strings.RESERVED_PERIODS_TITLE}
                summary={reservedLoadFailed ? helpStrings.RESERVED_PERIODS_LOAD_FAILED
                  : reservedPeriods.length === 0 ? strings.RESERVED_PERIODS_EMPTY
                    : String(reservedPeriods.length)}
                forceOpen={reservedLoadFailed}
              >
              <div className="reserved-periods">
                {reservedLoadFailed ? (
                  <FormHelperText error>{helpStrings.RESERVED_PERIODS_LOAD_FAILED}</FormHelperText>
                ) : !reservedLoading && reservedPeriods.length === 0 ? (
                  <p className="form-help">{strings.RESERVED_PERIODS_EMPTY}</p>
                ) : (
                  <ul className="reserved-periods-list">
                    {reservedPeriods.map((period) => (
                      <li key={`${period.from}-${period.to}`}>
                        {`${formatAgencyDate(period.from)} - ${formatAgencyDate(period.to)} (${helper.getBookingStatus(period.status)})`}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              </CompactSection>
            )}


            {/* Exact-shape lane A: plain wizard steps -
                1 period+car, 2 client (+ source), 3 payment
                (deposit method; discount/agent/delivery/options
                stay folded below), confirm = sticky recap bar. */}
            <h2 className="create-step-title">{strings.STEP_PAYMENT}</h2>
            <div className="resv-pair">
            <FormControl fullWidth margin="dense">
              <InputLabel>{strings.DEPOSIT_METHOD}</InputLabel>
              <Select
                label={strings.DEPOSIT_METHOD}
                value={depositMethod || ''}
                onChange={(e) => setValue('depositMethod', (e.target.value || undefined) as 'cash' | 'wire' | undefined)}
              >
                <MenuItem value="">{strings.DEPOSIT_METHOD_NONE}</MenuItem>
                <MenuItem value="cash">{strings.DEPOSIT_CASH}</MenuItem>
                <MenuItem value="wire">{strings.DEPOSIT_WIRE}</MenuItem>
              </Select>
              <FormHelperText>{helpStrings.HELP_DEPOSIT_METHOD}</FormHelperText>
            </FormControl>
            </div>

            <CompactSection
              id="create-agent"
              title={strings.AGENT}
              summary={agents.find((agent) => agent._id === agentId)?.name || (agentId ? strings.AGENT : strings.AGENT_NONE)}
              forceOpen={!!agentId}
            >
            <FormControl fullWidth margin="dense">
              <InputLabel>{strings.AGENT}</InputLabel>
              <Select
                label={strings.AGENT}
                value={agentId}
                onChange={(e) => {
                  setAgentId(e.target.value)
                  setAgentMode('')
                  setAgentValue('')
                }}
              >
                <MenuItem value="">{strings.AGENT_NONE}</MenuItem>
                {agents.map((agent) => (
                  <MenuItem key={agent._id} value={agent._id}>
                    {agent.name}
                    {' — '}
                    {agent.commissionMode === bookcarsTypes.CommissionMode.Percent
                      ? `${agent.commissionValue} %`
                      : `${agent.commissionValue}${agent.commissionMode === bookcarsTypes.CommissionMode.PerDay ? ` / ${agentStrings.MODE_PER_DAY.toLowerCase()}` : ''}`}
                  </MenuItem>
                ))}
              </Select>
              <FormHelperText>{agentsLoadFailed ? helpStrings.LOAD_FAILED_RETRY : helpStrings.BK_H09}</FormHelperText>
            </FormControl>

            {agentId && (
              <>
                <FormControl fullWidth margin="dense">
                  <InputLabel>{strings.AGENT_MODE}</InputLabel>
                  <Select
                    label={strings.AGENT_MODE}
                    value={agentMode}
                    onChange={(e) => setAgentMode(e.target.value as bookcarsTypes.CommissionMode | '')}
                  >
                    <MenuItem value="">
                      {agentStrings.COMMISSION}
                      {': '}
                      {agents.find((agent) => agent._id === agentId)?.commissionMode === bookcarsTypes.CommissionMode.Percent
                        ? agentStrings.MODE_PERCENT
                        : agents.find((agent) => agent._id === agentId)?.commissionMode === bookcarsTypes.CommissionMode.PerDay
                          ? agentStrings.MODE_PER_DAY : agentStrings.MODE_FIXED}
                    </MenuItem>
                    {Object.values(bookcarsTypes.CommissionMode).map((mode) => (
                      <MenuItem key={mode} value={mode}>
                        {mode === bookcarsTypes.CommissionMode.Percent
                          ? agentStrings.MODE_PERCENT
                          : mode === bookcarsTypes.CommissionMode.PerDay ? agentStrings.MODE_PER_DAY : agentStrings.MODE_FIXED}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
                <FormControl fullWidth margin="dense">
                  <TextField
                    label={strings.AGENT_VALUE}
                    type="number"
                    value={agentValue}
                    onChange={(e) => setAgentValue(e.target.value)}
                    placeholder={String(agents.find((agent) => agent._id === agentId)?.commissionValue ?? '')}
                    inputProps={{ min: 0, step: 'any' }}
                  />
                </FormControl>
              </>
            )}
            </CompactSection>

            <CompactSection
              id="create-delivery"
              title={deliveryStrings.TITLE}
              summary={deliveryLeg.requested || collectionLeg.requested
                ? (deliveryLeg.address || collectionLeg.address || deliveryStrings.TITLE)
                : strings.COMPACT_OFF}
              forceOpen={deliveryLeg.requested || collectionLeg.requested}
            >
            <DeliveryFields
              hideTitle
              delivery={deliveryLeg}
              collection={collectionLeg}
              onChange={(delivery, collection) => {
                setDeliveryLeg(delivery)
                setCollectionLeg(collection)
              }}
            />
            </CompactSection>

            <CompactSection
              id="create-options"
              title={commonStrings.OPTIONAL}
              summary={optionsOnCount > 0
                ? strings.COMPACT_ON_COUNT.replace('{count}', String(optionsOnCount))
                : strings.COMPACT_OFF}
              forceOpen={!!additionalDriverEnabled}
            >
            <div className="resv-options-grid">

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={
                  <Switch
                    {...register('cancellation')}
                    color="primary"
                    disabled={!carObj || !helper.carOptionAvailable(carObj, 'cancellation')}
                  />
                }
                label={csStrings.CANCELLATION}
                className="checkbox-fcl"
              />
            </FormControl>

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={
                  <Switch
                    {...register('amendments')}
                    color="primary"
                    disabled={!carObj || !helper.carOptionAvailable(carObj, 'amendments')}
                  />
                }
                label={csStrings.AMENDMENTS}
                className="checkbox-fcl"
              />
            </FormControl>

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={
                  <Switch
                    {...register('theftProtection')}
                    color="primary"
                    disabled={!carObj || !helper.carOptionAvailable(carObj, 'theftProtection')}
                  />
                }
                label={csStrings.THEFT_PROTECTION}
                className="checkbox-fcl"
              />
            </FormControl>

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={
                  <Switch
                    {...register('collisionDamageWaiver')}
                    color="primary"
                    disabled={!carObj || !helper.carOptionAvailable(carObj, 'collisionDamageWaiver')}
                  />
                }
                label={csStrings.COLLISION_DAMAGE_WAIVER}
                className="checkbox-fcl"
              />
            </FormControl>

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={
                  <Switch
                    {...register('fullInsurance')}
                    color="primary"
                    disabled={!carObj || !helper.carOptionAvailable(carObj, 'fullInsurance')}
                  />
                }
                label={csStrings.FULL_INSURANCE}
                className="checkbox-fcl"
              />
            </FormControl>

            <FormControl fullWidth margin="dense" className="checkbox-fc">
              <FormControlLabel
                control={
                  <Switch
                    {...register('additionalDriver')}
                    color="primary"
                    disabled={!carObj || !helper.carOptionAvailable(carObj, 'additionalDriver')}
                  />
                }
                label={csStrings.ADDITIONAL_DRIVER}
                className="checkbox-fcl"
              />
            </FormControl>

            </div>
            {carObj && helper.carOptionAvailable(carObj, 'additionalDriver') && additionalDriverEnabled && (
              <>
                <div className="info">
                  <DriverIcon />
                  <span>{csStrings.ADDITIONAL_DRIVER}</span>
                </div>
                <FormControl fullWidth margin="dense">
                  <InputLabel className="required">{commonStrings.FULL_NAME}</InputLabel>
                  <Input
                    {...register('additionalDriverFullName')}
                    type="text"
                    required
                    autoComplete="off"
                  />
                  {errors.additionalDriverFullName && <FormHelperText error>{commonStrings.REQUIRED}</FormHelperText>}
                </FormControl>

                <FormControl fullWidth margin="dense">
                  <InputLabel className="required">{commonStrings.EMAIL}</InputLabel>
                  <Input
                    {...register('additionalDriverEmail')}
                    type="text"
                    error={!!errors.additionalDriverEmail}
                    required
                    autoComplete="off"
                  />
                  {errors.additionalDriverEmail && <FormHelperText error>{errors.additionalDriverEmail.message}</FormHelperText>}
                </FormControl>

                <FormControl fullWidth margin="dense">
                  <InputLabel className="required">{commonStrings.PHONE}</InputLabel>
                  <Input
                    {...register('additionalDriverPhone')}
                    type="text"
                    error={!!errors.additionalDriverPhone}
                    required
                    autoComplete="off"
                  />
                  {errors.additionalDriverPhone && <FormHelperText error>{errors.additionalDriverPhone.message}</FormHelperText>}
                </FormControl>
                <FormControl fullWidth margin="dense">
                  <DatePicker
                    label={commonStrings.BIRTH_DATE}
                    required
                    onChange={(birthDate) => {
                      if (birthDate) {
                        if (errors.additionalDriverBirthDate) {
                          clearErrors('additionalDriverBirthDate')
                        }
                        setValue('additionalDriverBirthDate', birthDate, { shouldValidate: true })
                      }
                    }}
                    language={UserService.getLanguage()}
                  />
                  {errors.additionalDriverBirthDate && (
                    <FormHelperText error>
                      {helper.getBirthDateError(env.MINIMUM_AGE)}
                    </FormHelperText>
                  )}
                </FormControl>
              </>
            )}
            </CompactSection>

            {overlapConflict && canOverlapException && (
              <div className="overlap-exception">
                <div className="info">
                  <InfoIcon />
                  <span>{strings.OVERLAP_EXCEPTION_TITLE}</span>
                </div>
                <p>{strings.OVERLAP_EXCEPTION_TEXT}</p>
                <p className="form-help">{helpStrings.BK_H13}</p>
                <FormControl fullWidth margin="dense">
                  <TextField
                    label={strings.OVERLAP_REASON}
                    multiline
                    minRows={2}
                    required
                    value={overlapReason}
                    onChange={(e) => setOverlapReason(e.target.value)}
                    inputProps={{ maxLength: 1000 }}
                  />
                </FormControl>
              </div>
            )}

            {eligibilityConflict && canOverlapException && (
              <div className="overlap-exception">
                <div className="info">
                  <InfoIcon />
                  <span>{strings.ELIGIBILITY_TITLE}</span>
                </div>
                <p>{strings.ELIGIBILITY_TEXT}</p>
                <FormControl fullWidth margin="dense">
                  <TextField
                    label={strings.ELIGIBILITY_REASON}
                    multiline
                    minRows={2}
                    required
                    value={eligibilityReason}
                    onChange={(e) => setEligibilityReason(e.target.value)}
                    inputProps={{ maxLength: 1000 }}
                  />
                </FormControl>
              </div>
            )}

            {overlapWarning && <FormHelperText error>{strings.OVERLAP_WARNING}</FormHelperText>}

            {extrasCatalogue.length > 0 && (
              <CompactSection
                id="create-extras"
                title={strings.EXTRAS}
                summary={Object.values(selectedExtras).some((quantity) => quantity > 0) ? strings.EXTRAS : strings.COMPACT_OFF}
                forceOpen={Object.values(selectedExtras).some((quantity) => quantity > 0)}
              >
                {extrasCatalogue.map((extra) => (
                  <FormControlLabel
                    key={extra._id}
                    control={(
                      <Checkbox
                        checked={(selectedExtras[extra._id!] || 0) > 0}
                        onChange={(e) => setSelectedExtras({ ...selectedExtras, [extra._id!]: e.target.checked ? 1 : 0 })}
                      />
                    )}
                    label={`${extra.name[UserService.getLanguage() as 'fr' | 'ar' | 'en' | 'es'] || extra.name.fr || extra.name.en || ''} — ${bookcarsHelper.formatPrice(extra.price, commonStrings.CURRENCY, UserService.getLanguage())} ${extra.pricingMode === 'perDay' ? strings.EXTRA_PER_DAY : strings.EXTRA_PER_RENTAL}`}
                  />
                ))}
              </CompactSection>
            )}

            <CompactSection
              id="create-promo"
              title={strings.PROMO_CODE}
              summary={promoCode.trim() ? promoCode.trim().toUpperCase() : strings.COMPACT_OFF}
              forceOpen={!!promoCode.trim()}
            >
              <FormControl fullWidth margin="dense">
                <TextField label={strings.PROMO_CODE} value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} inputProps={{ maxLength: 40 }} />
              </FormControl>
            </CompactSection>

            <CompactSection
              id="create-discount"
              title={strings.DISCOUNT_AMOUNT}
              summary={discountAmount.trim() !== '' && Number(discountAmount) > 0
                ? bookcarsHelper.formatPrice(Number(discountAmount), commonStrings.CURRENCY, UserService.getLanguage())
                : strings.COMPACT_OFF}
              forceOpen={discountAmount.trim() !== '' && Number(discountAmount) > 0}
            >
              <FormControl fullWidth margin="dense">
                <TextField type="number" label={strings.DISCOUNT_AMOUNT} value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} inputProps={{ min: 0, step: 0.01, inputMode: 'decimal' }} helperText={helpStrings.HELP_DISCOUNT} />
              </FormControl>
              {discountAmount.trim() !== '' && Number(discountAmount) > 0 && (
                <FormControl fullWidth margin="dense">
                  <TextField label={strings.DISCOUNT_REASON} multiline minRows={2} required value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} inputProps={{ maxLength: 1000 }} />
                </FormControl>
              )}
            </CompactSection>

            <div className="create-sticky-bar" data-testid="create-sticky-bar">
              <span className="create-sticky-bar__preview">
                {previewPrice !== undefined && from && to
                  ? (
                    <>
                      {`${carObj?.name ? `${carObj.name} · ` : ''}${driver?.name ? `${driver.name} · ` : ''}${helper.getDays(bookcarsHelper.days(from, to))}${plannedTimesUnconfirmed(from, to) ? ` ${blStrings.DAY_COUNT_PROVISIONAL}` : ''} · ${strings.PREVIEW_TOTAL.split('{amount}')[0]}`}
                      <bdi dir="ltr">{bookcarsHelper.formatPrice(previewPrice, commonStrings.CURRENCY, UserService.getLanguage())}</bdi>
                    </>
                  )
                  : strings.PREVIEW_HINT}
              </span>
              <div className="buttons">
                <Button variant="outlined" size="small" onClick={() => navigate('/bookings')}>
                  {commonStrings.CANCEL}
                </Button>
                <Button type="submit" variant="contained" className="btn-primary" size="small" disabled={isSubmitting || reservedLoadFailed}>
                  {commonStrings.CREATE}
                </Button>
              </div>
            </div>
          </form>
        </Paper>
      </div>
    </Layout>
  )
}

export default CreateBooking
