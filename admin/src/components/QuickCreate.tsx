import React, { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, FormHelperText, IconButton, InputLabel,
  Menu, MenuItem, Select, Switch, TextField,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import {
  DirectionsCar as CarsIcon,
  People as UsersIcon,
  EventNote as BookingsIcon,
  Build as MaintenanceIcon,
  SupportAgent as AgentsIcon,
  Groups as TeamIcon,
} from '@mui/icons-material'
import { DateTimeValidationError } from '@mui/x-date-pickers'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings } from '@/lang/quick-create'
import { strings as carStrings } from '@/lang/create-car'
import { strings as csStrings } from '@/lang/cars'
import { strings as commonStrings } from '@/lang/common'
import { strings as createUserStrings } from '@/lang/create-user'
import { strings as createBookingStrings } from '@/lang/create-booking'
import { strings as blStrings } from '@/lang/booking-list'
import { strings as bfStrings } from '@/lang/booking-filter'
import { strings as agentStrings } from '@/lang/agents'
import { strings as maintenanceStrings } from '@/lang/maintenance'
import { strings as teamStrings } from '@/lang/team'
import * as helper from '@/utils/helper'
import { isPlausiblePhone } from '@/utils/clientWarnings'
import { isCommissionValueValid, isMoneyValue, isNonBlank, isOdometerValue, parseStrictNumber, teamMemberFormValid } from '@/utils/formValidation'
import { isAgencyMidnight, plannedTimesUnconfirmed } from '@/utils/bookingTruth'
import env from '@/config/env.config'
import * as langHelper from '@/utils/langHelper'
import * as UserService from '@/services/UserService'
import * as CarService from '@/services/CarService'
import * as BookingService from '@/services/BookingService'
import * as AgentService from '@/services/AgentService'
import * as MaintenanceExpenseService from '@/services/MaintenanceExpenseService'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import * as AgencyMembershipService from '@/services/AgencyMembershipService'
import * as SupplierService from '@/services/SupplierService'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import Avatar from './Avatar'
import SupplierSelectList from './SupplierSelectList'
import LocationSelectList from './LocationSelectList'
import UserSelectList from './UserSelectList'
import CarSelectList from './CarSelectList'
import StatusList from './StatusList'
import DatePicker from './DatePicker'
import DateTimePicker from './DateTimePicker'
import { defaultBookingWindow, plusOneDaySameTime } from '@/utils/bookingTimes'
import CarTypeList from './CarTypeList'
import GearboxList from './GearboxList'
import SeatsList from './SeatsList'
import DoorsList from './DoorsList'
import FuelPolicyList from './FuelPolicyList'
import CarRangeList from './CarRangeList'
import { schema as carSchema } from '@/models/CarForm'
import { schema as userSchema } from '@/models/UserForm'
import { schema as bookingSchema } from '@/models/BookingForm'
import { Option } from '@/models/common'

import '@/assets/css/header.css'

type QuickKind = 'car' | 'client' | 'booking' | 'expense' | 'agent' | 'invite'

// GA-Q4-3 (#53) — quick-create "+" menu in the admin top bar.
//
// Six shortcut dialogs (car / client / booking / expense / agent /
// invite) that wrap the EXISTING create handlers — the same services,
// the same payload builders, the same validation and the same permission
// gates as the full create pages / dialogs (CreateCar, CreateUser,
// CreateBooking, Maintenance expense dialog, Agents dialog, Team
// dialog). No new create path: every submit below calls the service
// function the corresponding page calls, with the payload the page
// builds. Full create pages stay as they are.
//
// On success the dialog closes and the user lands on the created record
// (update page for car / client / booking; list page for expense /
// agent / invite, where the new row sits on top — exactly where the
// source page leaves the user). On validation failure the dialog shows
// the same errors the create page shows: the page zod schema for the
// car / client / booking forms, the dialog's own manual checks for
// agent / expense / invite, and the backend's message via helper.error
// in every case.
const extraToNumber = (extra: string) => (extra === '' ? -1 : Number(extra))
const getPrice = (price: string) => (price && Number(price)) || null

const zodFieldErrors = (error: { issues: Array<{ path: Array<string | number | symbol>, message: string }> }): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const issue of error.issues || []) {
    const key = String(issue.path[0] ?? '')
    if (key && !out[key]) {
      out[key] = issue.message || commonStrings.FIELD_NOT_VALID
    }
  }
  return out
}

// Maintenance dialog's server-error detail extractor, verbatim.
const apiErrorMessage = (error: unknown): string => helper.getErrorMessage(error, '')

const agentTypeLabel = (type: bookcarsTypes.AgentType) => (
  type === bookcarsTypes.AgentType.Riad ? agentStrings.TYPE_RIAD
    : type === bookcarsTypes.AgentType.Hotel ? agentStrings.TYPE_HOTEL
      : type === bookcarsTypes.AgentType.Taxi ? agentStrings.TYPE_TAXI
        : type === bookcarsTypes.AgentType.Guide ? agentStrings.TYPE_GUIDE
          : type === bookcarsTypes.AgentType.Agency ? agentStrings.TYPE_AGENCY : agentStrings.TYPE_OTHER
)
const agentModeLabel = (mode: bookcarsTypes.CommissionMode) => (
  mode === bookcarsTypes.CommissionMode.Percent ? agentStrings.MODE_PERCENT
    : mode === bookcarsTypes.CommissionMode.PerDay ? agentStrings.MODE_PER_DAY : agentStrings.MODE_FIXED
)
const teamRoleLabel = (role: bookcarsTypes.AgencyRole) => {
  switch (role) {
    case bookcarsTypes.AgencyRole.Manager: return teamStrings.MANAGER
    case bookcarsTypes.AgencyRole.CounterAgent: return teamStrings.COUNTER_AGENT
    case bookcarsTypes.AgencyRole.Accountant: return teamStrings.ACCOUNTANT
    case bookcarsTypes.AgencyRole.Mechanic: return teamStrings.MECHANIC
    case bookcarsTypes.AgencyRole.ReadOnly: return teamStrings.READ_ONLY
    default: return role
  }
}
const expenseTypeLabel = (type: bookcarsTypes.MaintenanceExpenseType) => {
  switch (type) {
    case bookcarsTypes.MaintenanceExpenseType.Maintenance: return maintenanceStrings.MAINTENANCE
    case bookcarsTypes.MaintenanceExpenseType.Repair: return maintenanceStrings.REPAIR
    case bookcarsTypes.MaintenanceExpenseType.Cleaning: return maintenanceStrings.CLEANING
    case bookcarsTypes.MaintenanceExpenseType.Fuel: return maintenanceStrings.FUEL
    case bookcarsTypes.MaintenanceExpenseType.Insurance: return maintenanceStrings.INSURANCE
    case bookcarsTypes.MaintenanceExpenseType.Oil: return maintenanceStrings.OIL
    case bookcarsTypes.MaintenanceExpenseType.Tyres: return maintenanceStrings.TYRES
    case bookcarsTypes.MaintenanceExpenseType.Battery: return maintenanceStrings.BATTERY
    case bookcarsTypes.MaintenanceExpenseType.Vignette: return maintenanceStrings.VIGNETTE
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique: return maintenanceStrings.VISITE_TECHNIQUE
    case bookcarsTypes.MaintenanceExpenseType.AdBlue: return maintenanceStrings.ADBLUE
    case bookcarsTypes.MaintenanceExpenseType.Fines: return maintenanceStrings.FINES
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment: return maintenanceStrings.LOAN_PAYMENT
    case bookcarsTypes.MaintenanceExpenseType.Rent: return maintenanceStrings.RENT
    case bookcarsTypes.MaintenanceExpenseType.Salaries: return maintenanceStrings.SALARIES
    case bookcarsTypes.MaintenanceExpenseType.Agents: return maintenanceStrings.AGENTS
    case bookcarsTypes.MaintenanceExpenseType.Accounting: return maintenanceStrings.ACCOUNTING
    case bookcarsTypes.MaintenanceExpenseType.BankFees: return maintenanceStrings.BANK_FEES
    case bookcarsTypes.MaintenanceExpenseType.Bodywork: return maintenanceStrings.BODYWORK
    case bookcarsTypes.MaintenanceExpenseType.Glass: return maintenanceStrings.GLASS
    case bookcarsTypes.MaintenanceExpenseType.Electrical: return maintenanceStrings.ELECTRICAL
    case bookcarsTypes.MaintenanceExpenseType.AirConditioning: return maintenanceStrings.AIR_CONDITIONING
    case bookcarsTypes.MaintenanceExpenseType.Exhaust: return maintenanceStrings.EXHAUST
    default: return maintenanceStrings.OTHER
  }
}


const QuickCreate = () => {
  const navigate = useNavigate()
  const { user } = useUserContext() as UserContextType
  const agencyPermissions = useAgencyPermissions()
  const isAdmin = helper.admin(user)
  const isAgencyOwner = user?.type === bookcarsTypes.UserType.Supplier
  // Agency scope: platform admins pick an agency inside each modal
  // (SupplierSelectList, exactly like CreateBooking / CreateCar);
  // agency owners act for themselves; staff act for their membership
  // agency, which the backend re-scopes server-side anyway.
  const agencyScopeId = isAgencyOwner ? user?._id : agencyPermissions?.supplier || undefined
  const canEligibilityOverride = isAdmin
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
  // Booking picker scope (admin picks, agency users are their agency).
  const bookingScopeId = isAdmin ? undefined : agencyScopeId

  // Menu entries follow the Header's own gating pattern (visible while
  // permissions are loading, hidden once loaded without the
  // capability). Invite has no Manage* permission — like the Team page,
  // only platform admins and agency owners may invite (the backend
  // create route requires agency ownership).
  const canCar = !agencyPermissions?.loaded || agencyPermissions.can(AgencyPermission.ManageFleet)
  const canClient = !agencyPermissions?.loaded || agencyPermissions.can(AgencyPermission.ManageClients)
  const canBooking = !agencyPermissions?.loaded || agencyPermissions.can(AgencyPermission.ManageBookings)
  const canExpense = !agencyPermissions?.loaded || agencyPermissions.can(AgencyPermission.ManageExpenses)
  const canAgent = !agencyPermissions?.loaded || agencyPermissions.can(AgencyPermission.ManageAgents)
  const canInvite = isAdmin || isAgencyOwner
  const anyVisible = canCar || canClient || canBooking || canExpense || canAgent || canInvite

  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null)
  const [kind, setKind] = useState<QuickKind | null>(null)
  const [saving, setSaving] = useState(false)
  // 25 Dec 2026 (maint money/dup): synchronous expense lock + stable
  // fingerprint key per attempt (state alone double-created).
  const expenseSavingRef = useRef(false)
  const expenseKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })

  useEffect(() => {
    const language = langHelper.getLanguage()
    langHelper.setLanguage(strings, language)
  }, [])

  const closeAll = () => {
    setKind(null)
    setMenuAnchor(null)
  }

  const openKind = (next: QuickKind) => {
    setMenuAnchor(null)
    setKind(next)
  }

  // ---- car (CreateCar) ----
  const [carImage, setCarImage] = useState('')
  const [carImageError, setCarImageError] = useState(false)
  const [carImageSizeError, setCarImageSizeError] = useState(false)
  const [carImageLoading, setCarImageLoading] = useState(false)
  const [carName, setCarName] = useState('')
  const [carPlate, setCarPlate] = useState('')
  const [carSupplier, setCarSupplier] = useState<Option | undefined>(undefined)
  const [carLocations, setCarLocations] = useState<Option[]>([])
  // Simple defaults (19 Dec 2026): usual Tangier values prefilled,
  // operator changes only what differs. Same defaults as CreateCar.
  const [carDailyPrice, setCarDailyPrice] = useState('300')
  const [carDeposit, setCarDeposit] = useState('5000')
  const [carMinimumAge, setCarMinimumAge] = useState('23')
  const [carInsuranceType, setCarInsuranceType] = useState<string>(bookcarsTypes.CarInsuranceType.TousRisques)
  const [carFranchise, setCarFranchise] = useState('5000')
  const [carFranchiseReduced, setCarFranchiseReduced] = useState('2000')
  const [carFranchiseBuyback, setCarFranchiseBuyback] = useState('70')
  // Buyback hidden until needed (user 22 Dec 2026) — fixed franchise
  // amount is the Morocco daily rule; CDW type auto-shows the fields.
  const [showCarBuyback, setShowCarBuyback] = useState(false)
  const [carType, setCarType] = useState<string>(bookcarsTypes.CarType.Diesel)
  const [carGearbox, setCarGearbox] = useState<string>(bookcarsTypes.GearboxType.Manual)
  const [carSeats, setCarSeats] = useState('5')
  const [carDoors, setCarDoors] = useState('5')
  const [carFuelPolicy, setCarFuelPolicy] = useState<string>(bookcarsTypes.FuelPolicy.FullToFull)
  const [carRange, setCarRange] = useState<string>(bookcarsTypes.CarRange.Mini)
  const [carAircon, setCarAircon] = useState(true)
  const [carMileage, setCarMileage] = useState('')
  const [carCancellation, setCarCancellation] = useState('')
  const [carAmendments, setCarAmendments] = useState('')
  const [carTheftProtection, setCarTheftProtection] = useState('')
  const [carCollisionDamageWaiver, setCarCollisionDamageWaiver] = useState('')
  const [carFullInsurance, setCarFullInsurance] = useState('')
  const [carAdditionalDriver, setCarAdditionalDriver] = useState('')
  const [carErrors, setCarErrors] = useState<Record<string, string>>({})

  const resetCar = () => {
    setCarImage('')
    setCarImageError(false)
    setCarImageSizeError(false)
    setCarName('')
    setCarPlate('')
    setCarSupplier(undefined)
    setCarLocations([])
    setCarDailyPrice('300')
    setCarDeposit('5000')
    setCarMinimumAge('23')
    setCarInsuranceType(bookcarsTypes.CarInsuranceType.TousRisques)
    setCarFranchise('5000')
    setCarFranchiseReduced('2000')
    setCarFranchiseBuyback('70')
    setCarType(bookcarsTypes.CarType.Diesel)
    setCarGearbox(bookcarsTypes.GearboxType.Manual)
    setCarSeats('5')
    setCarDoors('5')
    setCarFuelPolicy(bookcarsTypes.FuelPolicy.FullToFull)
    setCarRange(bookcarsTypes.CarRange.Mini)
    setCarAircon(true)
    setCarMileage('')
    setCarCancellation('')
    setCarAmendments('')
    setCarTheftProtection('')
    setCarCollisionDamageWaiver('')
    setCarFullInsurance('')
    setCarAdditionalDriver('')
    setCarErrors({})
  }

  const submitCar = async () => {
    // The page's own required checks (RHF `required` + the image /
    // supplier guards in onSubmit), then the page zod schema — the same
    // validation the full form runs, so the same errors surface.
    const errors: Record<string, string> = {}
    if (isAdmin && !carSupplier?._id) {
      errors.supplier = commonStrings.REQUIRED
    }
    if (!carImage) {
      setCarImageError(true)
      setCarImageSizeError(false)
      errors.image = commonStrings.REQUIRED
    }
    if (!carName.trim()) {
      errors.name = commonStrings.REQUIRED
    }
    if (carLocations.length === 0) {
      errors.locations = commonStrings.REQUIRED
    }
    if (!isMoneyValue(carDailyPrice, true)) {
      errors.dailyPrice = commonStrings.FIELD_NOT_VALID
    }
    if (!isMoneyValue(carDeposit, true)) {
      errors.deposit = commonStrings.FIELD_NOT_VALID
    }
    if (!carType) {
      errors.type = commonStrings.REQUIRED
    }
    if (!carGearbox) {
      errors.gearbox = commonStrings.REQUIRED
    }
    if (!carSeats) {
      errors.seats = commonStrings.REQUIRED
    }
    if (!carDoors) {
      errors.doors = commonStrings.REQUIRED
    }
    if (!carFuelPolicy) {
      errors.fuelPolicy = commonStrings.REQUIRED
    }
    if (!carRange) {
      errors.range = commonStrings.REQUIRED
    }
    const parsed = carSchema.safeParse({
      name: carName,
      licensePlate: carPlate,
      supplier: carSupplier,
      minimumAge: carMinimumAge,
      insuranceType: carInsuranceType,
      franchiseAmount: carFranchise,
      franchiseReducedAmount: carFranchiseReduced,
      franchiseBuybackDailyRate: carFranchiseBuyback,
      locations: carLocations,
      dailyPrice: carDailyPrice,
      discountedDailyPrice: '',
      hourlyPrice: '',
      discountedHourlyPrice: '',
      biWeeklyPrice: '',
      discountedBiWeeklyPrice: '',
      weeklyPrice: '',
      discountedWeeklyPrice: '',
      monthlyPrice: '',
      discountedMonthlyPrice: '',
      deposit: carDeposit,
      available: true,
      fullyBooked: false,
      comingSoon: false,
      operationalStatus: bookcarsTypes.CarOperationalStatus.InService,
      blockOnPay: true,
      type: carType,
      gearbox: carGearbox,
      seats: carSeats,
      doors: carDoors,
      aircon: carAircon,
      mileage: carMileage,
      fuelPolicy: carFuelPolicy,
      cancellation: carCancellation,
      amendments: carAmendments,
      theftProtection: carTheftProtection,
      collisionDamageWaiver: carCollisionDamageWaiver,
      fullInsurance: carFullInsurance,
      additionalDriver: carAdditionalDriver,
      range: carRange,
      multimedia: [],
      rating: '',
      co2: '',
      tankCapacityLitres: '',
      isDateBasedPrice: false,
      dateBasedPrices: [],
    })
    if (!parsed.success) {
      Object.assign(errors, zodFieldErrors(parsed.error))
    }
    setCarErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }

    // The page's own license-plate duplicate guard, before the create.
    if (carPlate) {
      const res = await CarService.validateLicensePlate(carPlate)
      if (res === 204) {
        helper.error(null, carStrings.LICENSE_PLATE_ALREADY_EXISTS)
        return
      }
    }

    // The payload is built exactly like CreateCar.onSubmit — same
    // defaults, same empty-means--1 option encoding.
    const supplierId = isAdmin ? carSupplier?._id : agencyScopeId
    const payload: bookcarsTypes.CreateCarPayload = {
      loggedUser: user!._id!,
      name: carName,
      licensePlate: carPlate || '',
      supplier: supplierId!,
      minimumAge: Number.parseInt(carMinimumAge, 10),
      insuranceType: carInsuranceType as bookcarsTypes.CarInsuranceType,
      franchiseAmount: carFranchise ? Number(carFranchise) : undefined,
      franchiseReducedAmount: carFranchiseReduced ? Number(carFranchiseReduced) : undefined,
      franchiseBuybackDailyRate: carFranchiseBuyback ? Number(carFranchiseBuyback) : undefined,
      locations: carLocations.map((l) => l._id),
      dailyPrice: Number(carDailyPrice),
      discountedDailyPrice: getPrice(''),
      hourlyPrice: getPrice(''),
      discountedHourlyPrice: getPrice(''),
      biWeeklyPrice: getPrice(''),
      discountedBiWeeklyPrice: getPrice(''),
      weeklyPrice: getPrice(''),
      discountedWeeklyPrice: getPrice(''),
      monthlyPrice: getPrice(''),
      discountedMonthlyPrice: getPrice(''),
      deposit: Number(carDeposit),
      available: true,
      operationalStatus: bookcarsTypes.CarOperationalStatus.InService,
      fullyBooked: false,
      comingSoon: false,
      blockOnPay: true,
      type: carType,
      gearbox: carGearbox,
      aircon: carAircon,
      image: carImage,
      seats: Number.parseInt(carSeats, 10),
      doors: Number.parseInt(carDoors, 10),
      fuelPolicy: carFuelPolicy,
      mileage: extraToNumber(carMileage),
      cancellation: extraToNumber(carCancellation),
      amendments: extraToNumber(carAmendments),
      theftProtection: extraToNumber(carTheftProtection),
      collisionDamageWaiver: extraToNumber(carCollisionDamageWaiver),
      fullInsurance: extraToNumber(carFullInsurance),
      additionalDriver: extraToNumber(carAdditionalDriver),
      range: carRange,
      multimedia: [],
      isDateBasedPrice: false,
      dateBasedPrices: [],
    }

    setSaving(true)
    try {
      const car = await CarService.create(payload)
      if (car && car._id) {
        resetCar()
        closeAll()
        navigate(`/update-car?cr=${car._id}`)
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setSaving(false)
    }
  }

  // ---- client (CreateUser, client flow) ----
  const [clientFullName, setClientFullName] = useState('')
  const [clientEmail, setClientEmail] = useState('')
  const [clientPhone, setClientPhone] = useState('')
  const [clientWhatsapp, setClientWhatsapp] = useState('')
  const [clientBirthDate, setClientBirthDate] = useState<Date | undefined>(undefined)
  const [clientCin, setClientCin] = useState('')
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({})
  const [clientFormError, setClientFormError] = useState(false)
  // Create-user 409 fix: the existing record named by a duplicate
  // refusal (only present when the backend may reveal it).
  const [clientExisting, setClientExisting] = useState<{ id: string, fullName?: string } | null>(null)
  const clientEmailRef = useRef<HTMLInputElement>(null)
  const clientCinRef = useRef<HTMLInputElement>(null)

  const resetClient = () => {
    setClientFullName('')
    setClientEmail('')
    setClientPhone('')
    setClientWhatsapp('')
    setClientBirthDate(undefined)
    setClientCin('')
    setClientErrors({})
    setClientFormError(false)
    setClientExisting(null)
  }

  const submitClient = async () => {
    if (!user) {
      helper.error()
      return
    }
    setClientExisting(null)
    // The page zod schema (UserForm) is the validation the full form
    // runs; birth date is additionally required here because the page
    // marks it required for drivers.
    const parsed = userSchema.safeParse({
      fullName: clientFullName,
      email: clientEmail,
      phone: clientPhone,
      whatsappNumber: clientWhatsapp,
      type: bookcarsTypes.UserType.User,
      birthDate: clientBirthDate,
      cinNumber: clientCin,
    })
    const errors: Record<string, string> = parsed.success ? {} : zodFieldErrors(parsed.error)
    if (!clientFullName.trim()) {
      errors.fullName = commonStrings.REQUIRED
    }
    if (!clientEmail.trim() && !clientPhone.trim()) {
      errors.phone = commonStrings.PHONE_REQUIRED_NO_EMAIL
    }
    if (!clientBirthDate) {
      errors.birthDate = commonStrings.REQUIRED
    }
    setClientErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }

    // The payload is built like CreateUser.onSubmit for a client. One
    // deliberate alignment: the page sends `supplier: user._id` for every
    // non-admin caller, which the backend refuses for staff (a staff id
    // is not the agency id — 403 'cannot assign users to another
    // supplier'); the modal sends the caller's agency id instead, which
    // is the same value for agency owners and the backend-accepted value
    // for staff. Platform admins send no supplier, like the page.
    const payload: bookcarsTypes.CreateUserPayload = {
      // Phone-only walk-in client: no email sent, WhatsApp = phone.
      email: clientEmail.trim() || undefined,
      phone: clientPhone || '',
      whatsappNumber: clientWhatsapp.trim() || clientPhone || undefined,
      location: '',
      bio: '',
      fullName: clientFullName,
      type: bookcarsTypes.UserType.User,
      avatar: undefined,
      birthDate: clientBirthDate,
      language: UserService.getLanguage(),
      supplier: isAdmin ? undefined : agencyScopeId,
      license: undefined,
      cinNumber: clientCin || undefined,
    }

    setSaving(true)
    try {
      const formStatus = await UserService.create(payload)
      if (formStatus === 200) {
        resetClient()
        closeAll()
        // UserService.create returns a status, not the created record,
        // so — like the page — the user lands on the clients list.
        navigate('/clients')
      } else {
        setClientFormError(true)
      }
    } catch (err) {
      // Create-user 409 fix: a duplicate email / CIN is a field
      // error with guidance (and an open-existing action when the
      // backend names the record), never the generic toast.
      const duplicate = helper.getDuplicateCreateError(err)
      if (duplicate) {
        const message = duplicate.field === 'email'
          ? createUserStrings.EMAIL_ALREADY_EXISTS
          : duplicate.field === 'passportNumber'
            ? createUserStrings.PASSPORT_ALREADY_EXISTS
            : createUserStrings.CIN_ALREADY_EXISTS
        setClientErrors({ [duplicate.field]: message })
        setClientExisting(duplicate.existing ?? null)
        setClientFormError(false)
        const fieldRef = duplicate.field === 'email' ? clientEmailRef : clientCinRef
        fieldRef.current?.focus()
        fieldRef.current?.select()
      } else {
        helper.error(err)
      }
    } finally {
      setSaving(false)
    }
  }

  // ---- booking (CreateBooking) ----
  const [bookingSupplier, setBookingSupplier] = useState<Option | undefined>(undefined)
  const [bookingDriver, setBookingDriver] = useState<Option | undefined>(undefined)
  const [bookingPickup, setBookingPickup] = useState<Option | undefined>(undefined)
  const [bookingDropOff, setBookingDropOff] = useState<Option | undefined>(undefined)
  const [bookingCar, setBookingCar] = useState<bookcarsTypes.Car | undefined>(undefined)
  // 25 Dec 2026 — same defaults as the full form: pickup now
  // (rounded), return same time tomorrow, never a bare 00:00.
  const [bookingFrom, setBookingFrom] = useState<Date | undefined>(() => defaultBookingWindow().from)
  const [bookingTo, setBookingTo] = useState<Date | undefined>(() => defaultBookingWindow().to)
  const [bookingFromError, setBookingFromError] = useState(false)
  const [bookingToError, setBookingToError] = useState(false)
  // Only Pending is creatable (backend 400s Cancelled/Deposit/Paid).
  const [bookingStatus, setBookingStatus] = useState<bookcarsTypes.BookingStatus>(bookcarsTypes.BookingStatus.Pending)
  const [bookingEligibilityConflict, setBookingEligibilityConflict] = useState(false)
  const [bookingEligibilityReason, setBookingEligibilityReason] = useState('')
  const [bookingMinDate, setBookingMinDate] = useState<Date | undefined>(undefined)
  // R9-61 - reserved periods of the chosen car (greyed-out picker
  // days + the list below the pickers; the submit guard reads it).
  const [bookingReservedPeriods, setBookingReservedPeriods] = useState<bookcarsTypes.CarReservedPeriod[]>([])
  const [bookingErrors, setBookingErrors] = useState<Record<string, string>>({})
  // Harden 26 Dec 2026 - the quick booking door had no midnight
  // confirm: picking 00:00 hit the server BOOKING_TIME_UNCONFIRMED
  // refusal as a generic toast. Same switch as CreateBooking.
  const [bookingMidnightConfirmed, setBookingMidnightConfirmed] = useState(false)

  const resetBooking = () => {
    setBookingSupplier(undefined)
    setBookingDriver(undefined)
    setBookingPickup(undefined)
    setBookingDropOff(undefined)
    setBookingCar(undefined)
    const window = defaultBookingWindow()
    setBookingFrom(window.from)
    setBookingTo(window.to)
    setBookingFromError(false)
    setBookingToError(false)
    setBookingStatus(bookcarsTypes.BookingStatus.Pending)
    setBookingEligibilityConflict(false)
    setBookingEligibilityReason('')
    setBookingMinDate(undefined)
    setBookingReservedPeriods([])
    setBookingErrors({})
    setBookingMidnightConfirmed(false)
  }

  useEffect(() => {
    if (bookingFrom) {
      const minDate = new Date(bookingFrom)
      minDate.setDate(minDate.getDate() + 1)
      setBookingMinDate(minDate)
    } else {
      setBookingMinDate(undefined)
    }
  }, [bookingFrom])

  // R9-61 - load the chosen car's reserved periods whenever it changes.
  useEffect(() => {
    let cancelled = false
    const carId = bookingCar?._id
    if (!carId) {
      setBookingReservedPeriods([])
      return undefined
    }
    CarService.getReservedPeriods(carId)
      .then((periods) => {
        if (!cancelled) {
          setBookingReservedPeriods(periods)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBookingReservedPeriods([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [bookingCar?._id])

  // R9-61 - a calendar day is disabled when it overlaps a reserved
  // period ([from, to): a day starting exactly at `to` is free).
  const bookingShouldDisableDate = (date: Date) => {
    const dayStart = new Date(date)
    dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(dayStart)
    dayEnd.setDate(dayEnd.getDate() + 1)
    return bookingReservedPeriods.some((period) => dayStart < new Date(period.to) && dayEnd > new Date(period.from))
  }

  const submitBooking = async () => {
    if (!bookingCar || bookingFromError || bookingToError) {
      helper.error()
      return
    }
    // The page zod schema (BookingForm) plus the page's own required
    // checks — the same validation the full form runs.
    const parsed = bookingSchema.safeParse({
      supplier: bookingSupplier || (agencyScopeId ? { _id: agencyScopeId, name: '' } : undefined),
      driver: bookingDriver,
      pickupLocation: bookingPickup,
      dropOffLocation: bookingDropOff,
      car: bookingCar ? { _id: bookingCar._id, name: bookingCar.name } : undefined,
      from: bookingFrom,
      to: bookingTo,
      status: bookingStatus,
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
      additionalDriverFullName: '',
      additionalDriverEmail: '',
      additionalDriverPhone: '',
    })
    const errors: Record<string, string> = parsed.success ? {} : zodFieldErrors(parsed.error)
    if (isAdmin && !bookingSupplier?._id) {
      errors.supplier = commonStrings.REQUIRED
    }
    if (!bookingDriver) {
      errors.driver = commonStrings.REQUIRED
    }
    if (!bookingPickup) {
      errors.pickupLocation = commonStrings.REQUIRED
    }
    if (!bookingDropOff) {
      errors.dropOffLocation = commonStrings.REQUIRED
    }
    if (!bookingCar) {
      errors.car = commonStrings.REQUIRED
    }
    if (!bookingFrom) {
      errors.from = commonStrings.REQUIRED
    }
    if (!bookingTo) {
      errors.to = commonStrings.REQUIRED
    }
    if (!bookingStatus) {
      errors.status = commonStrings.REQUIRED
    }
    if (plannedTimesUnconfirmed(bookingFrom, bookingTo) && !bookingMidnightConfirmed) {
      errors.from = isAgencyMidnight(bookingFrom) ? blStrings.PICKUP_TIME_HINT : blStrings.RETURN_TIME_HINT
    }
    setBookingErrors(errors)
    if (Object.keys(errors).length > 0) {
      return
    }

    // R9-60 - UI guard: refuse a conflicting submit (the server 409s
    // anyway; this stops the user before the round trip).
    if (bookingFrom && bookingTo && bookingReservedPeriods.some((period) => bookingFrom < new Date(period.to) && bookingTo > new Date(period.from))) {
      setBookingErrors({ from: createBookingStrings.OVERLAP_WARNING })
      return
    }

    // The payload is built like CreateBooking.onSubmit — same fields,
    // same price computation, no agent (the page sends none unless the
    // operator picks one) and no additional driver.
    const supplierId = isAdmin ? bookingSupplier?._id : agencyScopeId
    const booking: bookcarsTypes.Booking = {
      supplier: supplierId!,
      car: bookingCar!._id,
      driver: bookingDriver!._id,
      pickupLocation: bookingPickup!._id,
      dropOffLocation: bookingDropOff!._id,
      from: bookingFrom!,
      to: bookingTo!,
      status: bookingStatus as bookcarsTypes.BookingStatus,
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
    }
    const options: bookcarsTypes.CarOptions = {
      cancellation: false,
      amendments: false,
      theftProtection: false,
      collisionDamageWaiver: false,
      fullInsurance: false,
      additionalDriver: false,
    }

    setSaving(true)
    try {
      const price = await bookcarsHelper.calculateTotalPrice(
        bookingCar!,
        bookingFrom!,
        bookingTo!,
        (bookingCar!.supplier as bookcarsTypes.User)?.priceChangeRate || 0,
        options,
      )
      booking.price = price
      if (bookingEligibilityConflict) {
        if (!canEligibilityOverride || bookingEligibilityReason.trim().length < 3 || bookingEligibilityReason.trim().length > 1000) {
          helper.error(undefined, createBookingStrings.ELIGIBILITY_REASON)
          return
        }
      }
      const created = await BookingService.create({
        booking,
        additionalDriver: undefined,
        ...(plannedTimesUnconfirmed(bookingFrom, bookingTo) && bookingMidnightConfirmed
          ? { confirmMidnightTimes: true }
          : {}),
        ...(bookingEligibilityConflict
          ? { eligibilityOverride: { reason: bookingEligibilityReason.trim() } }
          : {}),
      })
      if (created && created._id) {
        resetBooking()
        closeAll()
        navigate(`/update-booking?b=${created._id}`)
      } else {
        helper.error()
      }
    } catch (err) {
      // Eligibility 409 reveals the Owner/Manager override offer;
      // other refusals surface the server text via helper.error.
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      if (httpStatus === 409 && helper.getErrorCode(err) === 'ELIGIBILITY_WARNING'
        && canEligibilityOverride && !bookingEligibilityConflict) {
        setBookingEligibilityConflict(true)
      }
      helper.error(err)
    } finally {
      setSaving(false)
    }
  }

  // ---- expense (Maintenance expense dialog) ----
  const [expenseCars, setExpenseCars] = useState<bookcarsTypes.Car[]>([])
  const [expenseCar, setExpenseCar] = useState('')
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10))
  const [expenseType, setExpenseType] = useState<bookcarsTypes.MaintenanceExpenseType>(bookcarsTypes.MaintenanceExpenseType.Maintenance)
  // Harden 26 Dec 2026 - one owner-managed category list (25 Dec
  // merge): the quick door still offered the old fixed Type list, so
  // renamed/custom categories were missing and archived ones were
  // still offered. Agency users pick from their active categories;
  // a platform admin keeps the type door (the category list endpoint
  // is cross-agency for admins, and the server now refuses an
  // archived system category on the legacy type path).
  const [expenseCategories, setExpenseCategories] = useState<bookcarsTypes.MaintenanceCategory[]>([])
  const [expenseCategory, setExpenseCategory] = useState('')
  const [expenseAmount, setExpenseAmount] = useState('')
  const [expenseMileage, setExpenseMileage] = useState('')
  const [expenseVendor, setExpenseVendor] = useState('')
  const [expenseNote, setExpenseNote] = useState('')
  const [expenseReceiptFile, setExpenseReceiptFile] = useState<File | null>(null)
  // Same Paid-how as the Maintenance bill form (track B): the quick
  // door must not silently create an unpaid bill.
  const [expensePaidHow, setExpensePaidHow] = useState<'unpaid' | 'cash' | 'bank'>('unpaid')
  const [expenseFormError, setExpenseFormError] = useState(false)
  const [expenseFormErrorMessage, setExpenseFormErrorMessage] = useState('')

  const resetExpense = () => {
    expenseKeyRef.current = { fingerprint: '', key: '' }
    setExpensePaidHow('unpaid')
    setExpenseCar('')
    setExpenseDate(new Date().toISOString().slice(0, 10))
    setExpenseType(bookcarsTypes.MaintenanceExpenseType.Maintenance)
    setExpenseCategory('')
    setExpenseAmount('')
    setExpenseMileage('')
    setExpenseVendor('')
    setExpenseNote('')
    setExpenseReceiptFile(null)
    setExpenseFormError(false)
    setExpenseFormErrorMessage('')
  }

  // The Maintenance page's own car list (same supplier scope, same
  // page size), loaded when the expense dialog opens.
  useEffect(() => {
    if (kind !== 'expense') {
      return undefined
    }
    let cancelled = false
    const loadCars = async () => {
      try {
        const supplierIds = isAdmin
          ? bookcarsHelper.flattenSuppliers(await SupplierService.getAllSuppliers())
          : [user?._id || '']
        const carResult = await CarService.getCars('', { suppliers: supplierIds, includeAlreadyBookedCars: true, includeComingSoonCars: true }, 1, 1000)
        if (!cancelled) {
          setExpenseCars(carResult?.[0]?.resultData || [])
        }
      } catch {
        if (!cancelled) {
          setExpenseCars([])
        }
      }
    }
    void loadCars()
    if (!isAdmin) {
      MaintenanceCategoryService.list()
        .then((rows) => {
          if (cancelled) {
            return
          }
          const paperKeys = [
            bookcarsTypes.MaintenanceExpenseType.Insurance,
            bookcarsTypes.MaintenanceExpenseType.Vignette,
            bookcarsTypes.MaintenanceExpenseType.LoanPayment,
            bookcarsTypes.MaintenanceExpenseType.Rent,
            bookcarsTypes.MaintenanceExpenseType.Salaries,
          ]
          const usable = (rows || []).filter((row) => row.active && !(row.systemKey && paperKeys.includes(row.systemKey)))
          setExpenseCategories(usable)
          setExpenseCategory((current) => (usable.some((row) => row._id === current)
            ? current
            : usable.find((row) => row.systemKey === bookcarsTypes.MaintenanceExpenseType.Maintenance)?._id || usable[0]?._id || ''))
        })
        .catch(() => {
          if (!cancelled) {
            setExpenseCategories([])
          }
        })
    }
    return () => {
      cancelled = true
    }
  }, [kind, isAdmin, user?._id])

  const submitExpense = async () => {
    if (expenseSavingRef.current) {
      return
    }
    // Harden 26 Dec 2026 - strict guards (formValidation): exponent /
    // hex / huge amounts and mileages refuse here, not as money.
    const amount = parseStrictNumber(expenseAmount) ?? Number.NaN
    const mileage = expenseMileage.trim() ? (parseStrictNumber(expenseMileage) ?? Number.NaN) : undefined
    // No paidAmount field: the server rejects a declared paid amount
    // on create (payments go through the payment endpoint) — offering
    // the field was a guaranteed 400 (form-error sweep 23 Dec).
    if (!expenseCar) {
      setExpenseFormError(true)
      setExpenseFormErrorMessage(maintenanceStrings.CHOOSE_CAR_OR_AGENCY)
      return
    }
    if (!expenseDate || !isMoneyValue(expenseAmount)
      || !isOdometerValue(expenseMileage, true)
      || (expenseCategories.length > 0 && !expenseCategory)) {
      setExpenseFormError(true)
      setExpenseFormErrorMessage('')
      return
    }

    expenseSavingRef.current = true
    setSaving(true)
    setExpenseFormError(false)
    try {
      let receipt: string | undefined
      if (expenseReceiptFile) {
        receipt = (await MaintenanceExpenseService.uploadReceipt(expenseReceiptFile)).filename
      }
      const chosenCategory = expenseCategories.find((row) => row._id === expenseCategory)
      const payload: bookcarsTypes.UpsertMaintenanceExpensePayload = {
        car: expenseCar === 'agency' ? undefined : expenseCar || undefined,
        date: new Date(`${expenseDate}T12:00:00`),
        category: chosenCategory?._id,
        type: chosenCategory ? (chosenCategory.systemKey || bookcarsTypes.MaintenanceExpenseType.Other) : expenseType,
        amount,
        mileage,
        vendor: expenseVendor.trim(),
        note: expenseNote.trim(),
        receipt,
      }
      const fingerprint = JSON.stringify({ ...payload, date: expenseDate, paidHow: expensePaidHow, receipt: undefined })
      if (expenseKeyRef.current.fingerprint !== fingerprint || !expenseKeyRef.current.key) {
        expenseKeyRef.current = { fingerprint, key: globalThis.crypto.randomUUID() }
      }
      const expenseKey = expenseKeyRef.current.key
      const createExpense = (confirmDuplicate = false) => MaintenanceExpenseService.create({
        ...payload,
        idempotencyKey: expenseKey,
        ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
      })
      let created: bookcarsTypes.MaintenanceExpense
      try {
        created = await createExpense()
      } catch (createError) {
        const detail = apiErrorMessage(createError)
        const code = (createError as { response?: { data?: { code?: unknown } } })?.response?.data?.code
        if ((code === 'NATURAL_DUPLICATE_SUSPECTED' || detail.includes('NATURAL_DUPLICATE_SUSPECTED'))
          && globalThis.confirm(detail.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, ''))) {
          created = await createExpense(true)
        } else {
          throw createError
        }
      }
      if (created.duplicate) {
        helper.info(maintenanceStrings.ALREADY_RECORDED)
      }
      if (created?._id && expensePaidHow !== 'unpaid') {
        try {
          await MaintenanceExpenseService.recordPayment(created._id, {
            date: new Date(`${expenseDate}T12:00:00`),
            amount,
            method: expensePaidHow === 'cash' ? bookcarsTypes.RentalPaymentMethod.Cash : bookcarsTypes.RentalPaymentMethod.BankTransfer,
            // Derived, never fresh: a retry replays this payment.
            idempotencyKey: `expense-create-payment:${expenseKey}`,
          })
        } catch {
          // Bill kept unpaid; Maintenance opens the pay form there.
          expenseKeyRef.current = { fingerprint: '', key: '' }
          resetExpense()
          closeAll()
          navigate('/maintenance')
          return
        }
      }
      expenseKeyRef.current = { fingerprint: '', key: '' }
      if (created && created._id) {
        resetExpense()
        closeAll()
        navigate('/maintenance')
      } else {
        helper.error()
      }
    } catch (error) {
      setExpenseFormError(true)
      setExpenseFormErrorMessage(apiErrorMessage(error))
    } finally {
      expenseSavingRef.current = false
      setSaving(false)
    }
  }
  // ---- agent (Agents dialog) ----
  const [agentName, setAgentName] = useState('')
  const [agentPhone, setAgentPhone] = useState('')
  const [agentType, setAgentType] = useState<bookcarsTypes.AgentType>(bookcarsTypes.AgentType.Other)
  const [agentMode, setAgentMode] = useState<bookcarsTypes.CommissionMode>(bookcarsTypes.CommissionMode.Percent)
  const [agentValue, setAgentValue] = useState('')
  const [agentActive, setAgentActive] = useState(true)
  const [agentNotes, setAgentNotes] = useState('')
  const [agentSupplier, setAgentSupplier] = useState<Option | undefined>(undefined)
  const [agentActionError, setAgentActionError] = useState('')

  const resetAgent = () => {
    setAgentName('')
    setAgentPhone('')
    setAgentType(bookcarsTypes.AgentType.Other)
    setAgentMode(bookcarsTypes.CommissionMode.Percent)
    setAgentValue('')
    setAgentActive(true)
    setAgentNotes('')
    setAgentSupplier(undefined)
    setAgentActionError('')
  }

  const submitAgent = async () => {
    // Harden 26 Dec 2026 - same commission guard as the Agents page:
    // percent over 100 / exponent / whitespace refuse here.
    if (!isNonBlank(agentName) || !isCommissionValueValid(agentMode, agentValue)) {
      setAgentActionError(agentStrings.ACTION_ERROR)
      return
    }
    // Opfix27 B - agent phone must be plausible (same rule as API).
    if (agentPhone.trim() && !isPlausiblePhone(agentPhone)) {
      setAgentActionError(commonStrings.PHONE_NOT_VALID)
      return
    }
    // The Agents dialog's payload, verbatim. One alignment: the page
    // sends `supplier: supplierScope`, which is undefined for a platform
    // admin — and the backend refuses an admin create without a supplier
    // (400 'Invalid agent'). The modal lets an admin pick the agency
    // (SupplierSelectList, like the car / booking modals); agency
    // callers send their own scope, exactly like the page.
    const supplierId = isAdmin ? agentSupplier?._id : agencyScopeId
    const payload: bookcarsTypes.CreateAgentPayload = {
      supplier: supplierId,
      name: agentName.trim(),
      phone: agentPhone.trim() || undefined,
      type: agentType,
      commissionMode: agentMode,
      commissionValue: parseStrictNumber(agentValue) ?? 0,
      active: agentActive,
      notes: agentNotes.trim() || undefined,
    }
    setSaving(true)
    setAgentActionError('')
    try {
      const created = await AgentService.create(payload)
      if (created && created._id) {
        resetAgent()
        closeAll()
        navigate('/agents')
      } else {
        helper.error()
      }
    } catch (err) {
      setAgentActionError(helper.getErrorMessage(err, agentStrings.ACTION_ERROR))
    } finally {
      setSaving(false)
    }
  }

  // ---- invite (Team dialog: create a staff account + membership) ----
  const [inviteFullName, setInviteFullName] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const [invitePassword, setInvitePassword] = useState('')
  const [inviteRole, setInviteRole] = useState<bookcarsTypes.AgencyRole>(bookcarsTypes.AgencyRole.CounterAgent)
  const [inviteSupplier, setInviteSupplier] = useState<Option | undefined>(undefined)
  const [inviteFormError, setInviteFormError] = useState(false)

  const resetInvite = () => {
    setInviteFullName('')
    setInviteEmail('')
    setInvitePassword('')
    setInviteRole(bookcarsTypes.AgencyRole.CounterAgent)
    setInviteSupplier(undefined)
    setInviteFormError(false)
  }

  const submitInvite = async () => {
    // Harden 26 Dec 2026 - same guard as the Team dialog
    // (teamMemberFormValid): whitespace name, bad email and a
    // too-short password refuse here, not as a server toast.
    if (!teamMemberFormValid(
      { fullName: inviteFullName, email: inviteEmail, password: invitePassword, role: inviteRole },
      env.PASSWORD_MIN_LENGTH,
    )) {
      setInviteFormError(true)
      return
    }
    const supplierId = isAdmin ? inviteSupplier?._id : agencyScopeId
    if (!supplierId) {
      setInviteFormError(true)
      return
    }
    setSaving(true)
    setInviteFormError(false)
    try {
      await AgencyMembershipService.create(supplierId, {
        email: inviteEmail.trim().toLowerCase(),
        fullName: inviteFullName.trim(),
        password: invitePassword,
        role: inviteRole,
      })
      resetInvite()
      closeAll()
      navigate('/team')
    } catch (error) {
      helper.error(error, teamStrings.CREATE_ERROR)
      setInviteFormError(true)
    } finally {
      setSaving(false)
    }
  }

  if (!anyVisible) {
    return null
  }

  return (
    <div className="quick-create">
      <IconButton
        aria-label={strings.MENU_TITLE}
        aria-controls="quick-create-menu"
        aria-haspopup="true"
        onClick={(event) => setMenuAnchor(event.currentTarget)}
        color="inherit"
      >
        <AddRoundedIcon />
      </IconButton>
      <Menu
        id="quick-create-menu"
        anchorEl={menuAnchor}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        keepMounted
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        open={Boolean(menuAnchor)}
        onClose={() => setMenuAnchor(null)}
        className="menu"
      >
        {canCar && (
          <MenuItem onClick={() => { resetCar(); openKind('car') }}>
            <CarsIcon className="header-action" />
            {carStrings.NEW_CAR_HEADING}
          </MenuItem>
        )}
        {canClient && (
          <MenuItem onClick={() => { resetClient(); openKind('client') }}>
            <UsersIcon className="header-action" />
            {createUserStrings.CREATE_CLIENT_HEADING}
          </MenuItem>
        )}
        {canBooking && (
          <MenuItem onClick={() => { resetBooking(); openKind('booking') }}>
            <BookingsIcon className="header-action" />
            {createBookingStrings.NEW_BOOKING_HEADING}
          </MenuItem>
        )}
        {canExpense && (
          <MenuItem onClick={() => { setMenuAnchor(null); navigate('/maintenance?add=fixed') }}>
            <MaintenanceIcon className="header-action" />
            {maintenanceStrings.NEW}
          </MenuItem>
        )}
        {canAgent && (
          <MenuItem onClick={() => { resetAgent(); openKind('agent') }}>
            <AgentsIcon className="header-action" />
            {agentStrings.CREATE}
          </MenuItem>
        )}
        {canInvite && (
          <MenuItem onClick={() => { resetInvite(); openKind('invite') }}>
            <TeamIcon className="header-action" />
            {teamStrings.ADD_MEMBER}
          </MenuItem>
        )}
      </Menu>

      {/* ---- car ---- */}
      <Dialog open={kind === 'car'} onClose={() => !saving && !carImageLoading && closeAll()} fullWidth maxWidth="sm">
        <DialogTitle>{carStrings.NEW_CAR_HEADING}</DialogTitle>
        <DialogContent className="quick-create__form">
          <p style={{ fontSize: 13, color: '#555', margin: '0 0 8px' }}>{carStrings.DEFAULTS_HELP}</p>
          <Avatar
            type={bookcarsTypes.RecordType.Car}
            mode="create"
            record={null}
            size="large"
            readonly={false}
            onBeforeUpload={() => setCarImageLoading(true)}
            onChange={(_image: bookcarsTypes.Car | string | null) => {
              setCarImageLoading(false)
              setCarImage(_image as string)
              if (_image !== null) {
                setCarImageError(false)
              }
            }}
            onValidate={(valid: boolean) => {
              if (!valid) {
                setCarImageSizeError(true)
                setCarImageError(false)
                setCarImageLoading(false)
              } else {
                setCarImageSizeError(false)
                setCarImageError(false)
              }
            }}
            color="disabled"
            className="avatar-ctn"
          />
          {carImageError && <Alert severity="error">{commonStrings.REQUIRED}</Alert>}
          {carImageSizeError && <Alert severity="error">{carStrings.CAR_IMAGE_SIZE_ERROR}</Alert>}
          {isAdmin && (
            <FormControl fullWidth margin="dense">
              <SupplierSelectList
                label={blStrings.SUPPLIER}
                required
                variant="standard"
                onChange={(values) => setCarSupplier(values.length > 0 ? values[0] as Option : undefined)}
              />
              {carErrors.supplier && <FormHelperText error>{carErrors.supplier}</FormHelperText>}
            </FormControl>
          )}
          <TextField fullWidth required label={carStrings.NAME} value={carName} onChange={(e) => setCarName(e.target.value)} error={!!carErrors.name} helperText={carErrors.name || ''} />
          <TextField fullWidth label={carStrings.LICENSE_PLATE} value={carPlate} onChange={(e) => setCarPlate(e.target.value)} />
          <FormControl fullWidth margin="dense">
            <LocationSelectList
              label={carStrings.LOCATIONS}
              multiple
              required
              variant="standard"
              onChange={(values) => setCarLocations(values as Option[])}
            />
            {carErrors.locations && <FormHelperText error>{carErrors.locations}</FormHelperText>}
          </FormControl>
          <TextField fullWidth required type="number" label={`${carStrings.DAILY_PRICE} (${csStrings.CAR_CURRENCY})`} value={carDailyPrice} onChange={(e) => setCarDailyPrice(e.target.value)} error={!!carErrors.dailyPrice} helperText={carErrors.dailyPrice || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth required type="number" label={`${csStrings.DEPOSIT} (${commonStrings.CURRENCY})`} value={carDeposit} onChange={(e) => setCarDeposit(e.target.value)} error={!!carErrors.deposit} helperText={carErrors.deposit || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth label={carStrings.MINIMUM_AGE} value={carMinimumAge} onChange={(e) => setCarMinimumAge(e.target.value)} error={!!carErrors.minimumAge} helperText={carErrors.minimumAge || ''} />
          <FormControl fullWidth margin="dense">
            <InputLabel>{carStrings.INSURANCE_TYPE}</InputLabel>
            <Select label={carStrings.INSURANCE_TYPE} value={carInsuranceType} onChange={(e) => setCarInsuranceType(e.target.value)}>
              <MenuItem value={bookcarsTypes.CarInsuranceType.TousRisques}>{carStrings.INSURANCE_TOUS_RISQUES}</MenuItem>
              <MenuItem value={bookcarsTypes.CarInsuranceType.Cdw}>{carStrings.INSURANCE_CDW}</MenuItem>
              <MenuItem value={bookcarsTypes.CarInsuranceType.RcOnly}>{carStrings.INSURANCE_RC_ONLY}</MenuItem>
              <MenuItem value={bookcarsTypes.CarInsuranceType.ZeroFranchise}>{carStrings.INSURANCE_ZERO}</MenuItem>
            </Select>
          </FormControl>
          <TextField fullWidth type="number" label={`${carStrings.FRANCHISE_AMOUNT} (${commonStrings.CURRENCY})`} value={carFranchise} onChange={(e) => setCarFranchise(e.target.value)} error={!!carErrors.franchiseAmount} helperText={carErrors.franchiseAmount || ''} inputProps={{ min: 0, step: 'any' }} />
          {carInsuranceType !== bookcarsTypes.CarInsuranceType.Cdw && (
            <Button size="small" aria-expanded={showCarBuyback} onClick={() => setShowCarBuyback(!showCarBuyback)}>{`${showCarBuyback ? '−' : '+'} ${carStrings.BUYBACK_OPTIONAL}`}</Button>
          )}
          {(showCarBuyback || carInsuranceType === bookcarsTypes.CarInsuranceType.Cdw || !!carErrors.franchiseReducedAmount || !!carErrors.franchiseBuybackDailyRate) && (<>
            <TextField fullWidth type="number" label={`${carStrings.FRANCHISE_REDUCED} (${commonStrings.CURRENCY})`} value={carFranchiseReduced} onChange={(e) => setCarFranchiseReduced(e.target.value)} error={!!carErrors.franchiseReducedAmount} helperText={carErrors.franchiseReducedAmount || ''} inputProps={{ min: 0, step: 'any' }} />
            <TextField fullWidth type="number" label={`${carStrings.FRANCHISE_BUYBACK_DAILY} (${csStrings.CAR_CURRENCY})`} value={carFranchiseBuyback} onChange={(e) => setCarFranchiseBuyback(e.target.value)} error={!!carErrors.franchiseBuybackDailyRate} helperText={carErrors.franchiseBuybackDailyRate || ''} inputProps={{ min: 0, step: 'any' }} />
          </>)}
          <FormControl fullWidth margin="dense">
            <CarTypeList label={carStrings.CAR_TYPE} variant="standard" required value={carType} onChange={(value) => setCarType(value)} />
            {carErrors.type && <FormHelperText error>{carErrors.type}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <GearboxList label={carStrings.GEARBOX} variant="standard" required value={carGearbox} onChange={(value) => setCarGearbox(value)} />
            {carErrors.gearbox && <FormHelperText error>{carErrors.gearbox}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <SeatsList label={carStrings.SEATS} variant="standard" required value={carSeats} onChange={(value) => setCarSeats(value.toString())} />
            {carErrors.seats && <FormHelperText error>{carErrors.seats}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <DoorsList label={carStrings.DOORS} variant="standard" required value={carDoors} onChange={(value) => setCarDoors(value.toString())} />
            {carErrors.doors && <FormHelperText error>{carErrors.doors}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <FuelPolicyList label={csStrings.FUEL_POLICY} variant="standard" required value={carFuelPolicy} onChange={(value) => setCarFuelPolicy(value)} />
            {carErrors.fuelPolicy && <FormHelperText error>{carErrors.fuelPolicy}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <CarRangeList label={carStrings.CAR_RANGE} variant="standard" required value={carRange} onChange={(value) => setCarRange(value)} />
            {carErrors.range && <FormHelperText error>{carErrors.range}</FormHelperText>}
          </FormControl>
          <FormControlLabel control={<Switch checked={carAircon} onChange={(e) => setCarAircon(e.target.checked)} />} label={carStrings.AIRCON} />
          <p style={{ fontSize: 13, color: '#555', margin: '8px 0 4px' }}>{carStrings.EXTRAS_HELP}</p>
          <TextField fullWidth type="number" label={`${csStrings.MILEAGE} (${csStrings.MILEAGE_UNIT})`} value={carMileage} onChange={(e) => setCarMileage(e.target.value)} error={!!carErrors.mileage} helperText={carErrors.mileage || ''} inputProps={{ min: -1, step: 'any' }} />
          <TextField fullWidth type="number" label={`${csStrings.CANCELLATION} (${commonStrings.CURRENCY})`} value={carCancellation} onChange={(e) => setCarCancellation(e.target.value)} error={!!carErrors.cancellation} helperText={carErrors.cancellation || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth type="number" label={`${csStrings.AMENDMENTS} (${commonStrings.CURRENCY})`} value={carAmendments} onChange={(e) => setCarAmendments(e.target.value)} error={!!carErrors.amendments} helperText={carErrors.amendments || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth type="number" label={`${csStrings.THEFT_PROTECTION} (${csStrings.CAR_CURRENCY})`} value={carTheftProtection} onChange={(e) => setCarTheftProtection(e.target.value)} error={!!carErrors.theftProtection} helperText={carErrors.theftProtection || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth type="number" label={`${csStrings.COLLISION_DAMAGE_WAIVER} (${csStrings.CAR_CURRENCY})`} value={carCollisionDamageWaiver} onChange={(e) => setCarCollisionDamageWaiver(e.target.value)} error={!!carErrors.collisionDamageWaiver} helperText={carErrors.collisionDamageWaiver || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth type="number" label={`${csStrings.FULL_INSURANCE} (${csStrings.CAR_CURRENCY})`} value={carFullInsurance} onChange={(e) => setCarFullInsurance(e.target.value)} error={!!carErrors.fullInsurance} helperText={carErrors.fullInsurance || ''} inputProps={{ min: 0, step: 'any' }} />
          <TextField fullWidth type="number" label={`${csStrings.ADDITIONAL_DRIVER} (${csStrings.CAR_CURRENCY})`} value={carAdditionalDriver} onChange={(e) => setCarAdditionalDriver(e.target.value)} error={!!carErrors.additionalDriver} helperText={carErrors.additionalDriver || ''} inputProps={{ min: 0, step: 'any' }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAll} disabled={saving || carImageLoading}>{commonStrings.CANCEL}</Button>
          <Button variant="contained" onClick={submitCar} disabled={saving || carImageLoading}>{commonStrings.CREATE}</Button>
        </DialogActions>
      </Dialog>

      {/* ---- client ---- */}
      <Dialog open={kind === 'client'} onClose={() => !saving && closeAll()} fullWidth maxWidth="sm">
        <DialogTitle>{createUserStrings.CREATE_CLIENT_HEADING}</DialogTitle>
        <DialogContent className="quick-create__form">
          {clientFormError && <Alert severity="error">{commonStrings.GENERIC_ERROR}</Alert>}
          {clientExisting && (
            <Alert
              severity="warning"
              action={(
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => {
                    const existingId = clientExisting.id
                    resetClient()
                    closeAll()
                    navigate(`/update-user?u=${existingId}`)
                  }}
                >
                  {createUserStrings.OPEN_EXISTING_RECORD}
                </Button>
              )}
            >
              {clientExisting.fullName || createUserStrings.EMAIL_ALREADY_EXISTS}
            </Alert>
          )}
          <TextField fullWidth required label={commonStrings.FULL_NAME} value={clientFullName} onChange={(e) => setClientFullName(e.target.value)} error={!!clientErrors.fullName} helperText={clientErrors.fullName || ''} />
          <TextField fullWidth type="email" label={commonStrings.EMAIL} value={clientEmail} inputRef={clientEmailRef} onChange={(e) => { setClientEmail(e.target.value); setClientExisting(null); if (clientErrors.email) { setClientErrors({ ...clientErrors, email: '' }) } }} error={!!clientErrors.email} helperText={clientErrors.email || commonStrings.EMAIL_OPTIONAL_CLIENT} />
          <TextField fullWidth required={!clientEmail.trim()} label={commonStrings.PHONE} value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} error={!!clientErrors.phone} helperText={clientErrors.phone || (!clientEmail.trim() ? commonStrings.PHONE_REQUIRED_NO_EMAIL : '')} />
          <TextField fullWidth label={commonStrings.WHATSAPP_CLIENT} value={clientWhatsapp} placeholder={clientPhone} onChange={(e) => setClientWhatsapp(e.target.value)} error={!!clientErrors.whatsappNumber} helperText={clientErrors.whatsappNumber || commonStrings.WHATSAPP_CLIENT_HINT} />
          <FormControl fullWidth margin="dense">
            <DatePicker
              label={commonStrings.BIRTH_DATE}
              variant="standard"
              required
              onChange={(birthDate) => {
                if (birthDate) {
                  setClientBirthDate(birthDate)
                }
              }}
              language={UserService.getLanguage()}
            />
            {clientErrors.birthDate && <FormHelperText error>{clientErrors.birthDate}</FormHelperText>}
          </FormControl>
          <TextField fullWidth label={commonStrings.CIN_NUMBER} value={clientCin} inputRef={clientCinRef} onChange={(e) => { setClientCin(e.target.value); setClientExisting(null); if (clientErrors.cinNumber) { setClientErrors({ ...clientErrors, cinNumber: '' }) } }} error={!!clientErrors.cinNumber} helperText={clientErrors.cinNumber || ''} />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAll} disabled={saving}>{commonStrings.CANCEL}</Button>
          <Button variant="contained" onClick={submitClient} disabled={saving}>{commonStrings.CREATE}</Button>
        </DialogActions>
      </Dialog>

      {/* ---- booking ---- */}
      <Dialog open={kind === 'booking'} onClose={() => !saving && closeAll()} fullWidth maxWidth="sm">
        <DialogTitle>{createBookingStrings.NEW_BOOKING_HEADING}</DialogTitle>
        <DialogContent className="quick-create__form">
          {isAdmin && (
            <FormControl fullWidth margin="dense">
              <SupplierSelectList
                label={blStrings.SUPPLIER}
                required
                variant="standard"
                onChange={(values) => {
                  setBookingSupplier(values.length > 0 ? values[0] as Option : undefined)
                  setBookingDriver(undefined)
                  setBookingPickup(undefined)
                  setBookingDropOff(undefined)
                  setBookingCar(undefined)
                }}
              />
              {bookingErrors.supplier && <FormHelperText error>{bookingErrors.supplier}</FormHelperText>}
            </FormControl>
          )}
          <UserSelectList
            label={blStrings.DRIVER}
            required
            variant="standard"
            supplierId={isAdmin ? bookingSupplier?._id : bookingScopeId}
            value={bookingDriver}
            onChange={(values) => setBookingDriver(values.length > 0 ? values[0] as Option : undefined)}
          />
          {bookingErrors.driver && <FormHelperText error>{bookingErrors.driver}</FormHelperText>}
          <FormControl fullWidth margin="dense">
            <LocationSelectList
              label={bfStrings.PICK_UP_LOCATION}
              required
              variant="standard"
              supplierId={isAdmin ? bookingSupplier?._id : bookingScopeId}
              value={bookingPickup}
              onChange={(values) => {
                const next = values.length > 0 ? values[0] as Option : undefined
                // Drop-off defaults to pickup (follows while unset
                // or still mirroring the previous pickup).
                if (next && (!bookingDropOff || bookingDropOff._id === bookingPickup?._id)) {
                  setBookingDropOff(next)
                }
                setBookingPickup(next)
              }}
            />
            {bookingErrors.pickupLocation && <FormHelperText error>{bookingErrors.pickupLocation}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <LocationSelectList
              label={bfStrings.DROP_OFF_LOCATION}
              required
              variant="standard"
              supplierId={isAdmin ? bookingSupplier?._id : bookingScopeId}
              allowedIds={bookingCar ? (bookingCar.locations || []).map((l) => (typeof l === 'string' ? l : l?._id)).filter((id): id is string => !!id) : undefined}
              value={bookingDropOff}
              onChange={(values) => setBookingDropOff(values.length > 0 ? values[0] as Option : undefined)}
            />
            {bookingErrors.dropOffLocation && <FormHelperText error>{bookingErrors.dropOffLocation}</FormHelperText>}
          </FormControl>
          <CarSelectList
            label={blStrings.CAR}
            supplier={(isAdmin ? bookingSupplier?._id : bookingScopeId)!}
            pickupLocation={bookingPickup?._id!}
            onChange={(values) => {
              const car = values.length > 0 ? values[0] as bookcarsTypes.Car : undefined
              setBookingCar(car)
              // Drop-off the car does not serve would 400: reset to pickup.
              if (car && bookingDropOff && bookingPickup) {
                const ids = (car.locations || []).map((l) => (typeof l === 'string' ? l : l?._id))
                if (ids.length > 0 && !ids.includes(bookingDropOff._id) && ids.includes(bookingPickup._id)) {
                  setBookingDropOff(bookingPickup)
                }
              }
            }}
            required
          />
          {bookingErrors.car && <FormHelperText error>{bookingErrors.car}</FormHelperText>}
          <FormControl fullWidth margin="dense">
            <DateTimePicker
              label={commonStrings.FROM}
              value={bookingFrom}
              minDate={new Date()}
              showClear
              required
              shouldDisableDate={bookingShouldDisableDate}
              onChange={(date) => {
                setBookingMidnightConfirmed(false)
                setBookingFrom(date || undefined)
                if (date && (!bookingTo || date >= bookingTo)) {
                  setBookingTo(plusOneDaySameTime(date))
                }
              }}
              onError={(err: DateTimeValidationError) => {
                setBookingFromError(!!err)
              }}
              language={UserService.getLanguage()}
            />
            {bookingErrors.from && <FormHelperText error>{bookingErrors.from}</FormHelperText>}
          </FormControl>
          <FormControl fullWidth margin="dense">
            <DateTimePicker
              label={commonStrings.TO}
              value={bookingTo}
              minDate={bookingMinDate}
              showClear
              required
              shouldDisableDate={bookingShouldDisableDate}
              onChange={(date) => {
                setBookingMidnightConfirmed(false)
                setBookingTo(date || undefined)
              }}
              onError={(err: DateTimeValidationError) => {
                setBookingToError(!!err)
              }}
              language={UserService.getLanguage()}
            />
            {bookingErrors.to && <FormHelperText error>{bookingErrors.to}</FormHelperText>}
          </FormControl>
          {plannedTimesUnconfirmed(bookingFrom, bookingTo) && (
            <FormControlLabel
              control={<Switch checked={bookingMidnightConfirmed} onChange={(e) => setBookingMidnightConfirmed(e.target.checked)} />}
              label={blStrings.MIDNIGHT_CONFIRM}
            />
          )}
          {bookingCar && bookingReservedPeriods.length > 0 && (
            <div style={{ margin: '8px 0 4px', padding: '10px 12px', border: '1px solid #e0e0e0', borderRadius: 4, background: '#fafafa' }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{createBookingStrings.RESERVED_PERIODS_TITLE}</div>
              <p style={{ fontSize: 13, color: '#555', margin: '4px 0' }}>{createBookingStrings.RESERVED_PERIODS_HELP}</p>
              <ul style={{ margin: '4px 0 0', paddingInlineStart: 18 }}>
                {bookingReservedPeriods.map((period) => (
                  <li key={`${period.from}-${period.to}`} style={{ fontSize: 13, lineHeight: 1.6 }}>
                    {`${new Date(period.from).toLocaleDateString(UserService.getLanguage())} - ${new Date(period.to).toLocaleDateString(UserService.getLanguage())} (${helper.getBookingStatus(period.status)})`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <FormControl fullWidth margin="dense">
            <StatusList
              disablePaymentStatuses
              disableCancelled
              value={bookingStatus}
              label={blStrings.STATUS}
              onChange={(value) => {
                if (value === bookcarsTypes.BookingStatus.Pending) {
                  setBookingStatus(value)
                }
              }}
              required
            />
            {bookingErrors.status && <FormHelperText error>{bookingErrors.status}</FormHelperText>}
          </FormControl>
          {bookingEligibilityConflict && canEligibilityOverride && (
            <>
              <p style={{ fontSize: 13, color: '#555', margin: '8px 0 4px' }}>
                {createBookingStrings.ELIGIBILITY_TITLE}
                {' — '}
                {createBookingStrings.ELIGIBILITY_TEXT}
              </p>
              <FormControl fullWidth margin="dense">
                <TextField
                  label={createBookingStrings.ELIGIBILITY_REASON}
                  multiline
                  minRows={2}
                  required
                  value={bookingEligibilityReason}
                  onChange={(e) => setBookingEligibilityReason(e.target.value)}
                  inputProps={{ maxLength: 1000 }}
                />
              </FormControl>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAll} disabled={saving}>{commonStrings.CANCEL}</Button>
          <Button variant="contained" onClick={submitBooking} disabled={saving}>{commonStrings.CREATE}</Button>
        </DialogActions>
      </Dialog>

      {/* ---- expense ---- */}
      <Dialog open={kind === 'expense'} onClose={() => !saving && closeAll()} fullWidth maxWidth="sm">
        <DialogTitle>{maintenanceStrings.NEW}</DialogTitle>
        <DialogContent className="quick-create__form">
          {expenseFormError && <Alert severity="error">{expenseFormErrorMessage || maintenanceStrings.SAVE_ERROR}</Alert>}
          <TextField select fullWidth required label={maintenanceStrings.VEHICLE} value={expenseCar} onChange={(e) => setExpenseCar(e.target.value)}>
            <MenuItem value="" disabled>{maintenanceStrings.CHOOSE_CAR_OR_AGENCY}</MenuItem>
            <MenuItem value="agency">{maintenanceStrings.GENERAL_EXPENSE}</MenuItem>
            {expenseCars.map((car) => <MenuItem value={car._id} key={car._id}>{car.name}{car.licensePlate ? ` · ${car.licensePlate}` : ''}</MenuItem>)}
          </TextField>
          {expenseCategories.length > 0 ? (
            <TextField select fullWidth required label={maintenanceStrings.CATEGORY} value={expenseCategory} onChange={(e) => setExpenseCategory(e.target.value)}>
              {expenseCategories.map((category) => (
                <MenuItem value={category._id} key={category._id}>
                  {category.systemKey && category.name === category.systemKey ? expenseTypeLabel(category.systemKey) : category.name}
                </MenuItem>
              ))}
            </TextField>
          ) : (
            <TextField select fullWidth required label={maintenanceStrings.TYPE} value={expenseType} onChange={(e) => setExpenseType(e.target.value as bookcarsTypes.MaintenanceExpenseType)}>
              {Object.values(bookcarsTypes.MaintenanceExpenseType)
                .filter((type) => ![bookcarsTypes.MaintenanceExpenseType.Insurance, bookcarsTypes.MaintenanceExpenseType.Vignette, bookcarsTypes.MaintenanceExpenseType.LoanPayment, bookcarsTypes.MaintenanceExpenseType.Rent, bookcarsTypes.MaintenanceExpenseType.Salaries].includes(type))
                .map((type) => <MenuItem value={type} key={type}>{expenseTypeLabel(type)}</MenuItem>)}
            </TextField>
          )}
          <TextField fullWidth required type="date" label={maintenanceStrings.DATE} value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField fullWidth required type="number" label={maintenanceStrings.AMOUNT} value={expenseAmount} onChange={(e) => setExpenseAmount(e.target.value)} inputProps={{ min: 0.01, step: 0.01, inputMode: 'decimal', dir: 'ltr' }} />
          <TextField fullWidth type="number" label={maintenanceStrings.MILEAGE} value={expenseMileage} onChange={(e) => setExpenseMileage(e.target.value)} inputProps={{ min: 0, step: 1, inputMode: 'numeric', dir: 'ltr' }} />
          <Alert severity="info">{maintenanceStrings.PAPERS_REDIRECT_HINT}</Alert>
          <TextField select fullWidth label={maintenanceStrings.PAID_HOW} value={expensePaidHow} onChange={(e) => setExpensePaidHow(e.target.value as 'unpaid' | 'cash' | 'bank')}>
            <MenuItem value="unpaid">{maintenanceStrings.NOT_PAID_YET}</MenuItem>
            <MenuItem value="cash">{maintenanceStrings.PAID_CASH}</MenuItem>
            <MenuItem value="bank">{maintenanceStrings.PAID_BANK}</MenuItem>
          </TextField>
          <TextField fullWidth label={maintenanceStrings.VENDOR} value={expenseVendor} onChange={(e) => setExpenseVendor(e.target.value)} inputProps={{ maxLength: 160 }} />
          <input aria-label={maintenanceStrings.RECEIPT} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setExpenseReceiptFile(event.target.files?.[0] || null)} />
          <TextField fullWidth multiline minRows={3} label={maintenanceStrings.NOTE} value={expenseNote} onChange={(e) => setExpenseNote(e.target.value)} inputProps={{ maxLength: 1000 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAll} disabled={saving}>{maintenanceStrings.CANCEL}</Button>
          <Button variant="contained" onClick={submitExpense} disabled={saving || !expenseCar}>{maintenanceStrings.SAVE}</Button>
        </DialogActions>
      </Dialog>

      {/* ---- agent ---- */}
      <Dialog open={kind === 'agent'} onClose={() => !saving && closeAll()} fullWidth maxWidth="sm">
        <DialogTitle>{agentStrings.CREATE_TITLE}</DialogTitle>
        <DialogContent className="quick-create__form">
          {agentActionError && <Alert severity="error">{agentActionError}</Alert>}
          {isAdmin && (
            <FormControl fullWidth margin="dense">
              <SupplierSelectList
                label={blStrings.SUPPLIER}
                required
                variant="standard"
                onChange={(values) => setAgentSupplier(values.length > 0 ? values[0] as Option : undefined)}
              />
            </FormControl>
          )}
          <TextField label={agentStrings.NAME} value={agentName} onChange={(e) => setAgentName(e.target.value)} required fullWidth />
          <TextField label={agentStrings.PHONE} value={agentPhone} onChange={(e) => setAgentPhone(e.target.value)} fullWidth error={!!agentPhone.trim() && !isPlausiblePhone(agentPhone)} helperText={agentPhone.trim() && !isPlausiblePhone(agentPhone) ? commonStrings.PHONE_NOT_VALID : ''} />
          <FormControl fullWidth>
            <InputLabel>{agentStrings.TYPE}</InputLabel>
            <Select label={agentStrings.TYPE} value={agentType} onChange={(e) => setAgentType(e.target.value as bookcarsTypes.AgentType)}>
              {Object.values(bookcarsTypes.AgentType).map((type) => (
                <MenuItem key={type} value={type}>{agentTypeLabel(type)}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl fullWidth>
            <InputLabel>{agentStrings.COMMISSION_MODE}</InputLabel>
            <Select label={agentStrings.COMMISSION_MODE} value={agentMode} onChange={(e) => setAgentMode(e.target.value as bookcarsTypes.CommissionMode)}>
              {Object.values(bookcarsTypes.CommissionMode).map((mode) => (
                <MenuItem key={mode} value={mode}>{agentModeLabel(mode)}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <TextField
            label={agentStrings.COMMISSION_VALUE}
            type="number"
            value={agentValue}
            onChange={(e) => setAgentValue(e.target.value)}
            required
            fullWidth
            inputProps={{ min: 0, step: 'any' }}
          />
          <FormControlLabel control={<Switch checked={agentActive} onChange={(e) => setAgentActive(e.target.checked)} />} label={agentStrings.ACTIVE} />
          <TextField label={agentStrings.NOTES} value={agentNotes} onChange={(e) => setAgentNotes(e.target.value)} fullWidth multiline minRows={2} />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAll} disabled={saving}>{agentStrings.CANCEL}</Button>
          <Button
            variant="contained"
            onClick={submitAgent}
            disabled={saving || !agentName.trim() || !isCommissionValueValid(agentMode, agentValue)}
          >
            {agentStrings.SAVE}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ---- invite ---- */}
      <Dialog open={kind === 'invite'} onClose={() => !saving && closeAll()} fullWidth maxWidth="sm">
        <DialogTitle>{teamStrings.CREATE}</DialogTitle>
        <DialogContent className="quick-create__form">
          {inviteFormError && <Alert severity="error">{teamStrings.FORM_ERROR}</Alert>}
          {isAdmin && (
            <FormControl fullWidth margin="dense">
              <SupplierSelectList
                label={blStrings.SUPPLIER}
                required
                variant="standard"
                onChange={(values) => setInviteSupplier(values.length > 0 ? values[0] as Option : undefined)}
              />
            </FormControl>
          )}
          <TextField
            autoFocus
            fullWidth
            required
            label={teamStrings.FULL_NAME}
            value={inviteFullName}
            onChange={(event) => setInviteFullName(event.target.value)}
          />
          <TextField
            fullWidth
            required
            type="email"
            label={teamStrings.EMAIL}
            value={inviteEmail}
            onChange={(event) => setInviteEmail(event.target.value)}
          />
          <TextField
            fullWidth
            required
            type="password"
            label={teamStrings.PASSWORD}
            value={invitePassword}
            onChange={(event) => setInvitePassword(event.target.value)}
            inputProps={{ maxLength: 128 }}
          />
          <TextField
            select
            fullWidth
            required
            label={teamStrings.ROLE}
            value={inviteRole}
            onChange={(event) => setInviteRole(event.target.value as bookcarsTypes.AgencyRole)}
          >
            {[bookcarsTypes.AgencyRole.Manager, bookcarsTypes.AgencyRole.CounterAgent,
              bookcarsTypes.AgencyRole.Accountant, bookcarsTypes.AgencyRole.Mechanic,
              bookcarsTypes.AgencyRole.ReadOnly].map((role) => (
              <MenuItem key={role} value={role}>{teamRoleLabel(role)}</MenuItem>
            ))}
          </TextField>
          <FormHelperText>{teamStrings.PASSWORD_HINT}</FormHelperText>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAll} disabled={saving}>{teamStrings.CANCEL}</Button>
          <Button variant="contained" onClick={submitInvite} disabled={saving}>{teamStrings.SAVE}</Button>
        </DialogActions>
      </Dialog>
    </div>
  )
}

export default QuickCreate
