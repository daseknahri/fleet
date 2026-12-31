import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert,
  FormControl,
  FormControlLabel,
  Switch,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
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
import { Control, FieldErrors, useForm, UseFormClearErrors, UseFormRegister, UseFormSetValue, UseFormTrigger, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as blStrings } from '@/lang/booking-list'
import { strings as bfStrings } from '@/lang/booking-filter'
import { strings as csStrings } from '@/lang/cars'
import coStrings from '@/lang/contract-operations'
import { strings } from '@/lang/booking'
import { strings as helpStrings } from '@/lang/help-texts'
import { strings as paymentStrings } from '@/lang/payments'
import HelpIcon from '@/components/HelpIcon'
import DeliveryFields, { emptyLeg, legError, legFromBooking, legPayload } from '@/components/DeliveryFields'
import type { DeliveryLegForm } from '@/components/DeliveryFields'
import { strings as trashStrings } from '@/lang/trash'
import { visuallyHidden } from '@mui/utils'
import * as helper from '@/utils/helper'
import { clientTemplate, signingWhatsAppUrl } from '@/utils/whatsapp'
import { isCommissionValueValid } from '@/utils/formValidation'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'
import * as UserService from '@/services/UserService'
import * as BookingService from '@/services/BookingService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as AgentService from '@/services/AgentService'
import { strings as agentStrings } from '@/lang/agents'
import * as CarService from '@/services/CarService'
import Backdrop from '@/components/SimpleBackdrop'
import NoMatch from './NoMatch'
import Error from './Error'
import CarList from '@/components/CarList'
import ContractOperations from '@/components/ContractOperations'
import ClientCreditPanel from '@/components/ClientCreditPanel'
import BookingSituationActions from '@/components/BookingSituationActions'
import CompactSection from '@/components/CompactSection'
import { strings as deliveryStrings } from '@/lang/delivery'
import { strings as bsStrings } from '@/lang/booking-situations'
import ConfirmActionDialog, { ConfirmActionRequest } from '@/components/ConfirmActionDialog'
import RecordPaymentDialog from '@/components/RecordPaymentDialog'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import useDirtyFormWarning from '@/hooks/useDirtyFormWarning'
import SupplierSelectList from '@/components/SupplierSelectList'
import UserSelectList from '@/components/UserSelectList'
import LocationSelectList from '@/components/LocationSelectList'
import CarSelectList from '@/components/CarSelectList'
import StatusList from '@/components/StatusList'
import DateTimePicker from '@/components/DateTimePicker'
import DatePicker from '@/components/DatePicker'
import { Option } from '@/models/common'
import { makeSchema, FormFields } from '@/models/BookingForm'
import { isPlausiblePhone } from '@/utils/clientWarnings'

import { formatDateTime as formatAgencyDateTime, formatDateTimeForLanguage, formatPlannedDateTime } from '@/utils/format'
import { effectivePaymentDueBy, isAgencyMidnight, isPaymentOverdue, plannedTimesUnconfirmed } from '@/utils/bookingTruth'

import '@/assets/css/booking.css'

// Create a separate component to avoid re-renders
interface AdditionalDriverFormProps {
  control: Control<FormFields>
  register: UseFormRegister<FormFields>
  errors: FieldErrors<FormFields>
  clearErrors: UseFormClearErrors<FormFields>
  trigger: UseFormTrigger<FormFields>
  setValue: UseFormSetValue<FormFields>
  language: string
  existingAdditionalDriverPhone?: string
}

const AdditionalDriverForm = ({ control, register, errors, clearErrors, trigger, setValue, language, existingAdditionalDriverPhone }: AdditionalDriverFormProps) => {
  // Only watch the fields needed in this component
  const additionalDriverBirthDate = useWatch({ control, name: 'additionalDriverBirthDate' })
  const additionalEmail = useWatch({ control, name: 'additionalDriverEmail' })
  const additionalDriverPhone = useWatch({ control, name: 'additionalDriverPhone' })

  return (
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
          value={additionalEmail || ''}
          onChange={(e) => {
            if (errors.additionalDriverEmail) {
              clearErrors('additionalDriverEmail')
            }

            setValue('additionalDriverEmail', e.target.value)
          }}
          onBlur={() => {
            trigger('additionalDriverEmail')
          }}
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
          value={additionalDriverPhone || ''}
          type="text"
          error={!!errors.additionalDriverPhone}
          required
          autoComplete="off"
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
        {errors.additionalDriverPhone && <FormHelperText error>{errors.additionalDriverPhone.message}</FormHelperText>}
        {!errors.additionalDriverPhone && additionalDriverPhone && existingAdditionalDriverPhone === additionalDriverPhone && !isPlausiblePhone(additionalDriverPhone) && (
          <FormHelperText>{commonStrings.PHONE_EXISTING_INVALID}</FormHelperText>
        )}
      </FormControl>
      <FormControl fullWidth margin="dense">
        <DatePicker
          label={commonStrings.BIRTH_DATE}
          value={additionalDriverBirthDate}
          required
          onChange={(birthDate) => {
            if (birthDate) {
              if (errors.additionalDriverBirthDate) {
                clearErrors('additionalDriverBirthDate')
              }
              setValue('additionalDriverBirthDate', birthDate)
              trigger('additionalDriverBirthDate')
            }
          }}
          language={language}
        />
        {errors.additionalDriverBirthDate && (
          <FormHelperText error>
            {helper.getBirthDateError(env.MINIMUM_AGE)}
          </FormHelperText>
        )}
      </FormControl>
    </>
  )
}

const UpdateBooking = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  // R11-N05 (C18) — a Mechanic holds RecordInspections, not
  // ManageBookings: admit them to the booking detail in a read-only
  // inspection mode (the ContractOperations section below stays live;
  // the edit form is disabled and the mutation buttons hidden).
  const canManageBookings = !!agencyPermissions?.can(AgencyPermission.ManageBookings)
  const canRecordInspections = !!agencyPermissions?.can(AgencyPermission.RecordInspections)
  // User rulings 18 Dec 2026 — the Accountant settles held breakdown /
  // damage money, so admit them to the booking detail read-only (like
  // the Mechanic inspection mode); the situation-actions section below
  // stays live for settles, everything else is disabled/hidden.
  const isAccountant = agencyPermissions?.role === bookcarsTypes.AgencyRole.Accountant
  const accessDenied = !!agencyPermissions?.loaded && !canManageBookings && !canRecordInspections && !isAccountant
  const readOnlyInspection = !!agencyPermissions?.loaded && !canManageBookings && (canRecordInspections || isAccountant)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [loading, setLoading] = useState(false)
  const [noMatch, setNoMatch] = useState(false)
  const [formError, setFormError] = useState(false)
  const [booking, setBooking] = useState<bookcarsTypes.Booking>()
  // F-04 — the shared outstanding figure for the completed banner
  // (same source as the Payments page overdue list).
  const [completedOutstanding, setCompletedOutstanding] = useState<{ amount: number, currency: string } | null>(null)
  // R15 — money figures for the state strip (paid / remaining /
  // deposit held), from the same receivables source as Payments.
  const [moneyRow, setMoneyRow] = useState<{ outstanding: number, paidRent: number, depositHeld: number, depositKept: number, depositDue: number, cashToCollect: number, contractTotal: number, currency: string, chargeCash: number, overpaidAmount: number } | null>(null)
  const [recordPaymentOpen, setRecordPaymentOpen] = useState(false)
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null)
  const [confirmSuccessMessage, setConfirmSuccessMessage] = useState('')
  const [actionSuccess, setActionSuccess] = useState('')
  const [visible, setVisible] = useState(false)
  const [carObj, setCarObj] = useState<bookcarsTypes.Car>()
  const [isSupplier, setIsSupplier] = useState(false)
  const [minDate, setMinDate] = useState<Date>()
  const [openDeleteDialog, setOpenDeleteDialog] = useState(false)
  const [deleteReason, setDeleteReason] = useState('')
  const [deleteReasonTouched, setDeleteReasonTouched] = useState(false)
  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)
  const [fromError, setFromError] = useState(false)
  const [toError, setToError] = useState(false)
  const [price, setPrice] = useState<number>()
  const [deliveryLeg, setDeliveryLeg] = useState<DeliveryLegForm>(emptyLeg())
  const [collectionLeg, setCollectionLeg] = useState<DeliveryLegForm>(emptyLeg())
  // GA-PAR-07: apporteur picker + per-contract override (blank mode/value
  // means "keep the stored snapshot terms" — see the backend update rule).
  const [agents, setAgents] = useState<bookcarsTypes.Agent[]>([])
  const [agentId, setAgentId] = useState('')
  const [agentMode, setAgentMode] = useState<bookcarsTypes.CommissionMode | ''>('')
  const [agentValue, setAgentValue] = useState('')
  // GA-PAR-10: 409-retry overlap exception — hidden until a conflict
  // response reveals it, and only ever offered to Owner/Manager.
  const canOverlapException = agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
  // Counter staff confirm reservations (user decision 17 Dec 2026);
  // the overlap exception above stays Owner/Manager.
  const canConfirmReservation = agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.CounterAgent
  const canDeleteBooking = agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
  const [overlapConflict, setOverlapConflict] = useState(false)
  const [overlapReason, setOverlapReason] = useState('')
  // GA-PAR-11: contract amendment / extension dialog. Dates are edited
  // as datetime-local strings; the preview mirrors the backend basis
  // (original snapshot rental total / original days x new days).
  const [openAmendDialog, setOpenAmendDialog] = useState(false)
  const [amendFrom, setAmendFrom] = useState('')
  const [amendTo, setAmendTo] = useState('')
  // Opfix27 A - explicit 00:00 confirmations (new midnight endpoint
  // only; a stored midnight left unchanged needs none).
  const [amendMidnightConfirmed, setAmendMidnightConfirmed] = useState(false)
  const [amendReason, setAmendReason] = useState('')
  const [amendExceptionReason, setAmendExceptionReason] = useState('')
  const [amendBusy, setAmendBusy] = useState(false)
  const [amendNext, setAmendNext] = useState<bookcarsTypes.CarReservedPeriod | null>(null)
  const [amendConflict, setAmendConflict] = useState('')
  // F3 / W1 #1 — staff cancel dialog (reason + explicit refund
  // decision). The decision starts empty: staff must choose it — the
  // code never defaults a refund. 'manual' leaves the refund to staff
  // in the provider dashboard; 'full' refunds everything collected.
  const [openCancelDialog, setOpenCancelDialog] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelRefundDecision, setCancelRefundDecision] = useState<bookcarsTypes.CancelRefundDecision | ''>('')
  const [cancelBusy, setCancelBusy] = useState(false)
  // Wave 2.3 — the refund plan, loaded when the cancel dialog opens so
  // staff see the amounts at stake BEFORE confirming the cancel.
  const [refundPlan, setRefundPlan] = useState<bookcarsTypes.RefundPlan | null>(null)
  // Help+simplify: failed loads must not look like zero/free.
  const [refundPlanLoadFailed, setRefundPlanLoadFailed] = useState(false)
  const [moneyLoadFailed, setMoneyLoadFailed] = useState(false)
  // Wave 2.1 — confirm-reservation busy flag.
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [resendBusy, setResendBusy] = useState(false)
  // GA-PAR-12: online signing panel. The issued link is held only in
  // this component's state (it is the sole live copy of the capability
  // token); booking payloads carry only the derived signed state.
  const [signingLink, setSigningLink] = useState('')
  const [signingExpiresAt, setSigningExpiresAt] = useState('')
  const [signingBusy, setSigningBusy] = useState(false)

  const {
    register,
    control,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting, isDirty },
    clearErrors,
    trigger,
  } = useForm<FormFields>({
    resolver: zodResolver(makeSchema((booking?._additionalDriver as bookcarsTypes.AdditionalDriver | undefined)?.phone)),
    mode: 'onSubmit',
    defaultValues: {
      supplier: undefined,
      driver: undefined,
      pickupLocation: undefined,
      dropOffLocation: undefined,
      car: undefined,
      status: undefined,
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

  const supplier = useWatch({ control, name: 'supplier' })
  const pickupLocation = useWatch({ control, name: 'pickupLocation' })
  const dropOffLocation = useWatch({ control, name: 'dropOffLocation' })
  const driver = useWatch({ control, name: 'driver' })
  const from = useWatch({ control, name: 'from' })
  const to = useWatch({ control, name: 'to' })
  const status = useWatch({ control, name: 'status' })
  const cancellation = useWatch({ control, name: 'cancellation' })
  const amendments = useWatch({ control, name: 'amendments' })
  const theftProtection = useWatch({ control, name: 'theftProtection' })
  const collisionDamageWaiver = useWatch({ control, name: 'collisionDamageWaiver' })
  const fullInsurance = useWatch({ control, name: 'fullInsurance' })
  const additionalDriver = useWatch({ control, name: 'additionalDriver' })

  const toastErr = (err?: unknown, hideLoading?: boolean): void => {
    helper.error(err)
    if (hideLoading) {
      setLoading(false)
    }
  }

  // GA-PAR-22 FIX22 (F2): the detail-page Delete is a purge, so
  // the reason must travel with it — without one the route always
  // refuses 400 PURGE_REASON. A live booking still refuses 409
  // NOT_TRASHED; a trashed money-clean booking purges 200.
  const deleteReasonValid = deleteReason.trim().length >= 3 && deleteReason.trim().length <= 1000
  // Final-verify 23 Dec: this Delete is a purge; on a live (not
  // trashed) booking the backend always refuses 409 NOT_TRASHED.
  // Say so in the dialog and disable the confirm instead of letting
  // the operator type a reason into a dead action.
  const bookingTrashed = !!(booking as { deletedAt?: Date | string | null } | undefined)?.deletedAt

  const handleDelete = () => {
    setDeleteReason('')
    setDeleteReasonTouched(false)
    setOpenDeleteDialog(true)
  }

  const handleCancelDelete = () => {
    setDeleteReason('')
    setDeleteReasonTouched(false)
    setOpenDeleteDialog(false)
  }

  const handleConfirmDelete = async () => {
    if (!bookingTrashed) {
      return
    }
    if (!deleteReasonValid) {
      setDeleteReasonTouched(true)
      return
    }
    if (booking && booking._id) {
      try {
        setOpenDeleteDialog(false)

        const _status = await BookingService.deleteBookings([booking._id], deleteReason.trim())

        if (_status === 200) {
          navigate('/bookings')
        } else {
          toastErr(true)
        }
      } catch (err) {
        helper.error(err, helper.getErrorMessage(err))
      }
    } else {
      helper.error()
    }
  }

  const toLocalInput = (d: Date | string) => {
    const x = new Date(d)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`
  }

  const handleOpenAmend = () => {
    if (!booking) {
      return
    }
    setAmendFrom(toLocalInput(booking.from))
    setAmendTo(toLocalInput(booking.to))
    setAmendReason('')
    setAmendExceptionReason('')
    setAmendMidnightConfirmed(false)
    setAmendConflict('')
    setAmendNext(null)
    setOpenAmendDialog(true)
    const carId = typeof booking.car === 'string' ? booking.car : booking.car?._id
    if (carId && booking._id) {
      CarService.getReservedPeriods(carId, booking._id)
        .then((periods) => {
          const next = (periods || [])
            .filter((period) => new Date(period.from).getTime() >= new Date(booking.to).getTime() - 1000)
            .sort((a, b) => new Date(a.from).getTime() - new Date(b.from).getTime())[0]
          setAmendNext(next || null)
        })
        .catch(() => setAmendNext(null))
    }
  }

  const handleConfirmAmend = async () => {
    if (!booking?._id) {
      return
    }
    if (amendReason.trim().length < 3 || amendReason.trim().length > 1000 || !amendFrom || !amendTo) {
      helper.error()
      return
    }
    setAmendBusy(true)
    try {
      // Amend-409 fix (21 Dec 2026): datetime-local has minute
      // precision, so an untouched field must send the booking's exact
      // stored instant - otherwise truncation alone counts as moving
      // `from` and an Active contract 409s FROM_AFTER_HANDOVER even
      // for a pure extension.
      const payload: bookcarsTypes.AmendBookingPayload = {
        from: amendFrom === toLocalInput(booking.from) ? new Date(booking.from) : new Date(amendFrom),
        to: amendTo === toLocalInput(booking.to) ? new Date(booking.to) : new Date(amendTo),
        reason: amendReason.trim(),
      }
      // GA-PAR-11 x PAR-10: an exception composes only when the operator
      // separately supplies one here (Owner/Manager; the backend gate
      // refuses everyone else and stamps only a real bypass).
      if (canOverlapException && amendExceptionReason.trim()) {
        payload.overlapException = { reason: amendExceptionReason.trim() }
      }
      if (amendMidnightConfirmed) {
        payload.confirmMidnightTimes = true
      }
      const amended = await BookingService.amend(booking._id, payload)
      setBooking(amended)
      setPrice(amended.price)
      setOpenAmendDialog(false)
      helper.info(commonStrings.UPDATED)
    } catch (err) {
      const data = (err as { response?: { data?: { message?: string, conflict?: { reference?: string, clientName?: string, from?: string }, maxFreeTo?: string } } })?.response?.data
      // Amend-409 fix (21 Dec 2026): EVERY refusal shows inline in the
      // dialog (plain language by code), not only availability
      // conflicts - a toast alone left the operator with a silent 409
      // in the console and no idea which rule fired.
      const rawMessage = data?.message || helper.getErrorMessage(err)
      const plainByCode: Record<string, string> = {
        AMENDMENT_FROM_AFTER_HANDOVER: strings.AMEND_ERR_FROM_AFTER_HANDOVER,
        AMENDMENT_SHORTEN_ACTIVE: strings.AMEND_ERR_SHORTEN_ACTIVE,
        AMENDMENT_PAST_TO: strings.AMEND_ERR_SHORTEN_ACTIVE,
        AMENDMENT_CORRECTION_AFTER_HANDOVER: strings.AMEND_ERR_FROM_AFTER_HANDOVER,
        AMENDMENT_DATE_AFTER_RETURN: strings.AMEND_ERR_DATE_AFTER_RETURN,
        AMENDMENT_TERMINAL: strings.AMEND_ERR_TERMINAL,
        AMENDMENT_ISSUED_INVOICE: strings.AMEND_ERR_ISSUED_INVOICE,
        AMENDMENT_NO_CHANGE: strings.AMEND_ERR_NO_CHANGE,
        AMENDMENT_PAST_FROM: strings.AMEND_ERR_PAST_FROM,
        ELIGIBILITY_WARNING: strings.AMEND_ERR_ELIGIBILITY,
      }
      const code = helper.getErrorCode(err) || rawMessage.split(':')[0].trim()
      setAmendConflict(plainByCode[code] || rawMessage)
      if (data?.conflict && data.maxFreeTo) {
        setAmendNext({ from: data.maxFreeTo, to: data.conflict.from || data.maxFreeTo, status: booking.status, reference: data.conflict.reference })
      }
      helper.error(err, plainByCode[code] || rawMessage)
    } finally {
      setAmendBusy(false)
    }
  }

  // F3 / W1 #1 — staff cancel (reason + explicit refund decision).
  // The backend executes the refund decision and sets status +
  // lifecycle to Cancelled together; a failed provider refund refuses
  // the cancel and the reason surfaces here.
  const handleOpenCancel = async () => {
    if (!booking?._id) {
      return
    }
    setCancelReason('')
    setCancelRefundDecision('')
    setRefundPlan(null)
    setRefundPlanLoadFailed(false)
    setOpenCancelDialog(true)
    // Wave 2.3 — load the plan so the dialog shows it before confirm.
    // Advisory only: a failed load must not block the dialog (the
    // backend still enforces the plan at cancel time).
    try {
      setRefundPlan(await BookingService.getRefundPlan(booking._id))
    } catch {
      setRefundPlan(null)
      setRefundPlanLoadFailed(true)
    }
  }

  // Wave 2.1 — confirm a pay-later hold (Owner/Manager only; the
  // button is gated the same way). The backend clears the hold window,
  // stamps confirmedBy/confirmedAt and notifies the customer.
  const handleConfirmReservation = () => {
    if (!booking?._id) {
      return
    }
    const total = moneyRow?.contractTotal ?? Number(booking.financialSnapshot?.rentalTotal || booking.price || 0)
    // Money unknown is not paid-zero: show a dash, never a false 0.
    const paidText = moneyRow
      ? bookcarsHelper.formatPrice(moneyRow.paidRent, moneyRow.currency, language)
      : '—'
    setConfirmSuccessMessage(strings.CONFIRM_DONE)
    setConfirmRequest({
      title: strings.CONFIRM_RESERVATION,
      body: `${strings.CONFIRM_CONTEXT
        .replace('{paid}', paidText)
        .replace('{total}', bookcarsHelper.formatPrice(total, commonStrings.CURRENCY, language))} ${helpStrings.BK_H17}`, 
      confirmLabel: strings.CONFIRM_RESERVATION,
      onConfirm: async () => {
        setConfirmBusy(true)
        try {
          const confirmed = await BookingService.confirmReservation(booking._id as string)
          setBooking(confirmed)
          setValue('status', confirmed.status)
        } finally {
          setConfirmBusy(false)
        }
      },
    })
  }

  // R2-B02 - re-send the confirmation email for this booking.
  const handleResendConfirmation = async () => {
    if (!booking?._id) {
      return
    }
    setResendBusy(true)
    try {
      await BookingService.resendConfirmation(booking._id)
      helper.info(strings.RESEND_DONE)
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
    } finally {
      setResendBusy(false)
    }
  }

  const handleConfirmCancel = async () => {
    if (!booking?._id) {
      return
    }
    if (cancelReason.trim().length < 3 || cancelReason.trim().length > 1000 || !cancelRefundDecision) {
      helper.error()
      return
    }
    setCancelBusy(true)
    try {
      const result = await BookingService.cancelBookingStaff(booking._id, { reason: cancelReason.trim(), refundDecision: cancelRefundDecision })
      setBooking(result.booking)
      setValue('status', result.booking.status)
      setOpenCancelDialog(false)
      helper.info(strings.CANCEL_DONE)
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
    } finally {
      setCancelBusy(false)
    }
  }

  const issueSigningLinkNow = async () => {
    if (!booking?._id) {
      return
    }
    setSigningBusy(true)
    try {
      const link = await BookingService.issueSigningLink(booking._id)
      setSigningLink(link.url)
      setSigningExpiresAt(link.expiresAt ? String(link.expiresAt) : '')
    } catch (err) {
      helper.error(err, helper.getErrorMessage(err))
      throw err
    } finally {
      setSigningBusy(false)
    }
  }

  // Autopilot R1 Lane A: re-issuing rotates the nonce server-side, so
  // every previously shared link dies at once. Warn before doing it;
  // the first issue (no link on screen) stays one tap.
  const handleIssueSigningLink = () => {
    if (!signingLink) {
      void issueSigningLinkNow().catch(() => undefined)
      return
    }
    setConfirmSuccessMessage(strings.SIGNING_ISSUE)
    setConfirmRequest({
      title: strings.SIGNING_ISSUE,
      body: strings.SIGNING_REISSUE_BODY,
      confirmLabel: strings.SIGNING_ISSUE,
      danger: true,
      onConfirm: issueSigningLinkNow,
    })
  }

  const handleCopySigningLink = async () => {
    if (!signingLink) {
      return
    }
    try {
      await navigator.clipboard.writeText(signingLink)
      helper.info(strings.SIGNING_COPIED)
    } catch {
      helper.error()
    }
  }

  // Lane E 28 Dec 2026: wa.me send for the signing link, same level as
  // the contract/invoice sends. Null = no usable client phone.
  const signingWaUrl = () => signingWhatsAppUrl({
    phone: typeof booking?.driver !== 'string' ? booking?.driver?.phone : undefined,
    // R32 (gap-hunt #6): prefill in the client's language, not the UI's.
    template: clientTemplate(
      strings,
      'SIGNING_WA_MESSAGE',
      typeof booking?.driver !== 'string' ? booking?.driver?.language : undefined,
    ),
    clientName: typeof booking?.driver !== 'string' ? booking?.driver?.fullName || '' : '',
    link: signingLink,
    expiresText: signingExpiresAt
      ? formatDateTimeForLanguage(
        signingExpiresAt,
        typeof booking?.driver !== 'string' ? booking?.driver?.language : undefined,
      )
      : '',
  })

  const handleWhatsAppSigningLink = () => {
    const url = signingWaUrl()
    if (url) {
      globalThis.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  // Autopilot R1 Lane A: revoke kills every outstanding link at once
  // and sat next to Copy/WhatsApp with no confirmation. Confirm first.
  const handleRevokeSigningLink = () => {
    if (!booking?._id) {
      return
    }
    setConfirmSuccessMessage(strings.SIGNING_REVOKED)
    setConfirmRequest({
      title: strings.SIGNING_REVOKE,
      body: strings.SIGNING_REVOKE_BODY,
      confirmLabel: strings.SIGNING_REVOKE,
      danger: true,
      onConfirm: async () => {
        setSigningBusy(true)
        try {
          const status = await BookingService.revokeSigningLink(booking._id as string)
          if (status === 200) {
            setSigningLink('')
            setSigningExpiresAt('')
          } else {
            throw new globalThis.Error(strings.SIGNING_REVOKE)
          }
        } finally {
          setSigningBusy(false)
        }
      },
    })
  }

  const onSubmit = async (data: FormFields) => {
    try {
      const additionalDriverSet = helper.carOptionAvailable(carObj, 'additionalDriver') && data.additionalDriver

      if (!booking) {
        helper.error()
        return
      }

      if (fromError || toError) {
        return
      }

      const legProblem = legError(deliveryLeg) || legError(collectionLeg)
      if (legProblem) {
        helper.error(undefined, legProblem)
        return
      }

      const _booking: bookcarsTypes.Booking = {
        _id: booking._id,
        supplier: data.supplier?._id!,
        car: data.car?._id!,
        driver: data.driver?._id,
        pickupLocation: data.pickupLocation?._id!,
        dropOffLocation: data.dropOffLocation?._id!,
        // Doors v2 (29 Dec 2026): dates move only through Amend and
        // status only through the named lifecycle actions, so Save
        // always sends the stored dates/status back unchanged.
        from: new Date(booking.from),
        to: new Date(booking.to),
        status: booking.status,
        cancellation: data.cancellation,
        amendments: data.amendments,
        theftProtection: data.theftProtection,
        collisionDamageWaiver: data.collisionDamageWaiver,
        fullInsurance: data.fullInsurance,
        additionalDriver: additionalDriverSet,
        delivery: legPayload(deliveryLeg),
        returnCollection: legPayload(collectionLeg),
        price,
        isDeposit: booking.isDeposit,
        isPayedInFull: booking.isPayedInFull,
      }

      // GA-PAR-07: apporteur payload — no agent selected means an explicit
      // clear (null); a selected agent sends only the fields the operator
      // actually set, so an untouched picker preserves the stored snapshot
      // under the backend update rule (no silent re-rating).
      if (!agentId) {
        ;(_booking as { agent?: unknown }).agent = null
      } else {
        const agentPayload: { agent: string, mode?: bookcarsTypes.CommissionMode, value?: number } = { agent: agentId }
        if (agentMode) {
          agentPayload.mode = agentMode
        }
        if (agentValue !== '' && Number.isFinite(Number(agentValue))) {
          agentPayload.value = Number(agentValue)
        }
        ;(_booking as { agent?: unknown }).agent = agentPayload
      }

      // E2E-A: agent commission validated like CreateBooking
      // (percent <= 100, whitespace is not 0, never negative/huge).
      if (agentId && agentValue.trim() !== '' && !isCommissionValueValid(agentMode || agents.find((agent) => agent._id === agentId)?.commissionMode || 'fixed', agentValue)) {
        helper.error(undefined, commonStrings.FIELD_NOT_VALID)
        return
      }

      // GA-PAR-10: on the retry after a revealed conflict, resubmit the
      // same payload with the exception reason attached (the backend
      // re-checks the role and stamps author/time server-side). Without
      // a retry, no overlapException key is sent and a stored exception
      // record simply continues on the booking.
      if (overlapConflict) {
        if (!canOverlapException || overlapReason.trim().length < 3 || overlapReason.trim().length > 1000) {
          helper.error()
          return
        }
        _booking.overlapException = { reason: overlapReason }
      }

      let payload: bookcarsTypes.UpsertBookingPayload
      let _additionalDriver: bookcarsTypes.AdditionalDriver
      if (additionalDriverSet) {
        _additionalDriver = {
          fullName: data.additionalDriverFullName!,
          email: data.additionalDriverEmail!,
          phone: data.additionalDriverPhone!,
          birthDate: data.additionalDriverBirthDate!,
        }

        payload = {
          booking: _booking,
          additionalDriver: _additionalDriver,
        }
      } else {
        payload = { booking: _booking }
      }

      const _status = await BookingService.update(payload)

      if (_status === 200) {
        setBooking((b) => (b ? { ...b, delivery: legPayload(deliveryLeg), returnCollection: legPayload(collectionLeg) } : b))
        if (!additionalDriverSet) {
          setValue('additionalDriverFullName', '')
          setValue('additionalDriverEmail', '')
          setValue('additionalDriverPhone', '')
          setValue('additionalDriverBirthDate', undefined)
        }
        helper.info(commonStrings.UPDATED)
      } else {
        toastErr()
      }
    } catch (err) {
      // GA-PAR-10: a 409 conflict reveals the exception offer to
      // Owner/Manager only; everyone else keeps the plain error.
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 409 && canOverlapException && !overlapConflict) {
        setOverlapConflict(true)
        setLoading(false)
        return
      }
      helper.error(err, helper.getErrorMessage(err))
    }
  }

  const onLoad = async (_user?: bookcarsTypes.User) => {
    if (_user) {
      setUser(_user)
      setLanguage(UserService.getLanguage())
      setLoading(true)

      const params = new URLSearchParams(window.location.search)
      if (params.has('b')) {
        const id = params.get('b')
        if (id && id !== '') {
          try {
            const _booking = await BookingService.getBooking(id)

            if (_booking) {
              // QA 12 Dec — staff belong to the agency, they are not the
              // supplier: comparing supplier._id to the staff _id showed
              // "Nothing to see here" on every staff booking open. The
              // backend already authorized this read; here only a
              // supplier account must own the booking's agency.
              if (!helper.admin(_user)
                && _user.type !== bookcarsTypes.UserType.Staff
                && (_booking.supplier as bookcarsTypes.User)._id !== _user._id) {
                setLoading(false)
                setNoMatch(true)
                return
              }

              if (!_booking.driver) {
                setLoading(false)
                setNoMatch(true)
                return
              }

              setBooking(_booking)
              // F-04 — load the shared outstanding figure for the completed banner.
              RentalPaymentService.overdue()
                .then((res) => {
                  const allRows = [...(res.rows || []), ...(((res as unknown as { paidInFullRows?: unknown[] }).paidInFullRows || []) as typeof res.rows)]
                  const row = allRows.find((r) => (typeof r.booking === 'string' ? r.booking : r.booking._id) === id) as (typeof res.rows[number] & { paidRent?: number, depositHeld?: number, depositKept?: number, contractTotal?: number, cashToCollect?: number, chargeCash?: number, overpaidAmount?: number }) | undefined
                  setCompletedOutstanding(row ? { amount: Number(row.outstandingBalance || 0), currency: row.currency } : { amount: 0, currency: commonStrings.CURRENCY })
                  setMoneyRow(row ? {
                    outstanding: Number(row.outstandingBalance || 0),
                    paidRent: Number(row.paidRent || 0),
                    depositHeld: Number(row.depositHeld || 0),
                    depositKept: Number(row.depositKept || 0),
                    depositDue: Number(row.depositDue || 0),
                    cashToCollect: Number(row.cashToCollect ?? (row.outstandingBalance + Number(row.depositDue || 0))),
                    contractTotal: Number(row.contractTotal || _booking.financialSnapshot?.rentalTotal || _booking.price || 0),
                    currency: row.currency,
                    chargeCash: Number(row.chargeCash || 0),
                    overpaidAmount: Number(row.overpaidAmount || 0),
                  } : null)
                })
                .catch(() => { setCompletedOutstanding(null); setMoneyRow(null); setMoneyLoadFailed(true) })
              setPrice(_booking.price)
              setDeliveryLeg(legFromBooking(_booking.delivery))
              setCollectionLeg(legFromBooking(_booking.returnCollection))
              // GA-PAR-07: initialise the apporteur picker from the stored
              // snapshot and load the agency's active agents.
              setAgentId(_booking.agent?.agent
                ? (typeof _booking.agent.agent === 'string' ? _booking.agent.agent : (_booking.agent.agent as unknown as { _id?: string })._id || '')
                : '')
              setAgentMode('')
              setAgentValue('')
              AgentService.listActivePicker((_booking.supplier as bookcarsTypes.User)._id as string)
                .then((list) => setAgents(list))
                .catch(() => { setAgents([]); setMoneyLoadFailed(true) })
              setLoading(false)
              setVisible(true)
              setIsSupplier(_user.type === bookcarsTypes.RecordType.Supplier)
              const cmp = _booking.supplier as bookcarsTypes.User
              setValue('supplier', {
                _id: cmp._id as string,
                name: cmp.fullName,
                image: cmp.avatar,
              })
              setValue('car', _booking.car as bookcarsTypes.Car)
              setCarObj(_booking.car as bookcarsTypes.Car)
              const drv = _booking.driver as bookcarsTypes.User
              setValue('driver', {
                _id: drv._id as string,
                name: drv.fullName,
                image: drv.avatar,
              })
              const pul = _booking.pickupLocation as bookcarsTypes.Location
              setValue('pickupLocation', {
                _id: pul._id,
                name: pul.name || '',
              })
              const dol = _booking.dropOffLocation as bookcarsTypes.Location
              setValue('dropOffLocation', {
                _id: dol._id,
                name: dol.name || '',
              })
              setValue('from', new Date(_booking.from))
              const _minDate = new Date(_booking.from)
              _minDate.setDate(_minDate.getDate() + 1)
              setMinDate(_minDate)
              setValue('to', new Date(_booking.to))

              setValue('status', _booking.status)
              setValue('cancellation', _booking.cancellation || false)
              setValue('amendments', _booking.amendments || false)
              setValue('theftProtection', _booking.theftProtection || false)
              setValue('collisionDamageWaiver', _booking.collisionDamageWaiver || false)
              setValue('fullInsurance', _booking.fullInsurance || false)
              setValue('additionalDriver', (_booking.additionalDriver && !!_booking._additionalDriver) || false)
              if (_booking.additionalDriver && _booking._additionalDriver) {
                const _additionalDriver = _booking._additionalDriver as bookcarsTypes.AdditionalDriver
                setValue('additionalDriverFullName', _additionalDriver.fullName)
                setValue('additionalDriverEmail', _additionalDriver.email)
                setValue('additionalDriverPhone', _additionalDriver.phone)
                setValue('additionalDriverBirthDate', new Date(_additionalDriver.birthDate))
              }
            } else {
              setLoading(false)
              setNoMatch(true)
            }
          } catch {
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

  useDirtyFormWarning(isDirty && visible)
  const days = bookcarsHelper.days(from, to)


  if (accessDenied) {
    return (
      <Layout onLoad={onLoad} strict>
        <AccessDenied />
      </Layout>
    )
  }

  // R13-FE-05 — the one next action for the current lifecycle,
  // mirroring ContractOperations (Draft → Confirm, Confirmed →
  // Handover, Active → Return, ReturnReview → Complete). Draft's
  // Confirm calls the stack's own handler; Handover/Return/Complete
  // live inside ContractOperations with their own form state
  // (odometer/fuel/photos), so the strip jumps to that card instead
  // of duplicating their handlers.
  // Full-process 25 Dec 2026: a cancelled/void contract has no next
  // action — the sticky bar offered Confirm/Handover on dead rows.
  const bookingDead = !booking
    || [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
  const nextAction: 'confirm' | 'handover' | 'return' | 'complete' | null = bookingDead ? null
    : booking?.lifecycle === bookcarsTypes.ContractLifecycle.Draft
    ? 'confirm'
    : booking?.lifecycle === bookcarsTypes.ContractLifecycle.Confirmed
      ? 'handover'
      : booking?.lifecycle === bookcarsTypes.ContractLifecycle.Active
        ? 'return'
        : booking?.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
          ? 'complete'
          : null
  // R19 (gap-hunt #8): the sticky bar only JUMPS to ContractOperations,
  // whose own button carries the bare label (التسليم). Label the jump
  // as the next step so the same bare word never shows twice.
  const nextActionLabel = nextAction === 'confirm' ? strings.CONFIRM_RESERVATION
    : nextAction === 'handover' ? coStrings.STEP_HANDOVER_NEXT
    : nextAction === 'return' ? coStrings.STEP_RETURN_NEXT
    : nextAction === 'complete' ? coStrings.STEP_COMPLETE_NEXT
    : ''
  // 19 Dec ruling — hierarchy: the one next action lives in a sticky
  // bar (below), Cancel / no-show / Delete are demoted to a quiet
  // danger zone at the end of the main column. Guards are exactly the
  // ones the old top button row used; handlers/dialogs unchanged.
  const showCancelBooking = !!booking && !readOnlyInspection
    && ![bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)
    && ![bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview, bookcarsTypes.ContractLifecycle.Completed].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)
  const showNoShow = !!booking && !readOnlyInspection
    && [bookcarsTypes.ContractLifecycle.Draft, bookcarsTypes.ContractLifecycle.Confirmed].includes(booking.lifecycle as bookcarsTypes.ContractLifecycle)
    && ![bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)
    && new Date(booking.from).getTime() < Date.now()
  // Trash refuses in-progress contracts (car out / return
  // unsettled) — do not offer the dead button.
  const showDeleteBooking = !readOnlyInspection && canDeleteBooking
    && ![bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview]
      .includes(booking?.lifecycle as bookcarsTypes.ContractLifecycle)
  const showDangerZone = showCancelBooking || showNoShow || showDeleteBooking
  // Doors v2 (29 Dec 2026): a completed/cancelled contract is locked —
  // no edit form, no Save, no Amend. Dates move only through Amend
  // (canAmend), status only through the named lifecycle actions, and
  // no-show only through the Situation staff-call trio.
  const bookingTerminal = !!booking && (
    [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)
    || [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled]
      .includes(booking.lifecycle as bookcarsTypes.ContractLifecycle))
  const canAmend = !readOnlyInspection && !!booking && !bookingTerminal
    && booking.lifecycle !== bookcarsTypes.ContractLifecycle.ReturnReview
  const showNextAction = !!nextAction && !isAccountant
  const showStickyBar = showNextAction || (!readOnlyInspection && !bookingTerminal)
  // Doors v2: the danger zone no longer marks no-show itself; it
  // routes to the one no-show door, the Situation staff-call trio.
  const scrollToNoShow = () => {
    const target = document.getElementById('resv-noshow')
      || document.querySelector('[data-testid="booking-situation-actions"]')
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    if (target instanceof HTMLElement) {
      target.setAttribute('tabindex', '-1')
      target.focus({ preventScroll: true })
    }
  }
  // Arriving from Payments (#resv-noshow) lands on the same door.
  useEffect(() => {
    if (booking?._id && window.location.hash === '#resv-noshow') {
      const timer = window.setTimeout(scrollToNoShow, 600)
      return () => window.clearTimeout(timer)
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking?._id])
  const scrollToContractOperations = () => {
    const target = document.getElementById('contract-operations')
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // Round14 #8 — move keyboard/screen-reader focus with the scroll
    // (tabIndex -1 makes the card programmatically focusable only).
    if (target) {
      target.setAttribute('tabindex', '-1')
      target.focus({ preventScroll: true })
    }
  }

  return (
    <Layout onLoad={onLoad} strict>
      {visible && booking && (
        <div className="booking">
          <h1 style={visuallyHidden}>{strings.UPDATE_BOOKING_HEADING}</h1>
          <div className="booking-head">
          <div className="booking-reference">
            {`${blStrings.REFERENCE} : ${booking.reference || (booking._id || '').slice(-8).toUpperCase()}`}
          </div>
          {/* Compact summary (24 Dec 2026): who, car, when — the
              three facts every opening of this page needs, before
              any form field. Phone/plate are LTR-isolated so
              Arabic RTL never reorders them. */}
          <div className="booking-summary" data-testid="booking-summary">
            {typeof booking.driver !== 'string' && booking.driver?.fullName && (
              <span className="booking-summary__item">
                <strong>{booking.driver.fullName}</strong>
                {booking.driver.phone && (
                  <bdi dir="ltr">{` · ${booking.driver.phone}`}</bdi>
                )}
              </span>
            )}
            {typeof booking.car !== 'string' && booking.car?.name && (
              <span className="booking-summary__item">
                <strong>{booking.car.name}</strong>
                {booking.car.licensePlate && (
                  <bdi dir="ltr">{` · ${booking.car.licensePlate}`}</bdi>
                )}
              </span>
            )}
            <span className="booking-summary__item">
              {`${booking.actualFrom ? formatAgencyDateTime(booking.actualFrom) : formatPlannedDateTime(booking.from, blStrings.TIME_TO_CONFIRM)} → ${booking.actualTo ? formatAgencyDateTime(booking.actualTo) : formatPlannedDateTime(booking.to, blStrings.TIME_TO_CONFIRM)}`}
              {bookcarsHelper.days(booking.from, booking.to) > 0 && (
                <span>{` · ${helper.getDays(bookcarsHelper.days(booking.from, booking.to))}${plannedTimesUnconfirmed(booking.from, booking.to) ? ` ${blStrings.DAY_COUNT_PROVISIONAL}` : ''}`}</span>
              )}
            </span>
            {(booking.actualFrom || booking.actualTo) && (
              <span className="booking-summary__item">
                {booking.actualFrom && `${strings.ACTUAL_PICKUP}: ${formatAgencyDateTime(booking.actualFrom)} · ${strings.PLANNED_PICKUP}: ${formatPlannedDateTime(booking.from, blStrings.TIME_TO_CONFIRM)}`}
                {booking.actualFrom && booking.actualTo && ' · '}
                {booking.actualTo && `${strings.ACTUAL_RETURN}: ${formatAgencyDateTime(booking.actualTo)} · ${strings.PLANNED_RETURN}: ${formatPlannedDateTime(booking.to, blStrings.TIME_TO_CONFIRM)}`}
              </span>
            )}
            {pickupLocation?.name && (
              <span className="booking-summary__item">
                {dropOffLocation?.name && dropOffLocation.name !== pickupLocation.name
                  ? `${pickupLocation.name} → ${dropOffLocation.name}`
                  : pickupLocation.name}
              </span>
            )}
          </div>
          {/* R11-N15 — the guest email the find-booking lookup keys
              on, surfaced on the booking detail (getBooking already
              populates driver.email). */}
          {typeof booking.driver !== 'string' && booking.driver?.email && (
            <p style={{ fontSize: 13, opacity: 0.8, margin: '4px 0 0' }}>{`${commonStrings.EMAIL} : ${booking.driver.email}`}</p>
          )}
          {/* R13-LIFE-08 — the payment deadline (7 days before pickup
              by default, immediate if pickup is within 7 days): shown
              on the booking detail so staff see the staff-queue
              deadline at a glance. */}
          {effectivePaymentDueBy(booking.paymentDueBy, booking.from, (booking.paymentDueOverride?.count || 0) > 0) && (
            <p style={{ fontSize: 14, margin: '4px 0 0', fontWeight: isPaymentOverdue(booking.paymentDueBy, booking.from, new Date(), (booking.paymentDueOverride?.count || 0) > 0) && (moneyRow?.outstanding ?? 0) > 0 ? 700 : 400 }}>
              {`${strings.PAYMENT_DUE_BY} : ${formatAgencyDateTime(effectivePaymentDueBy(booking.paymentDueBy, booking.from, (booking.paymentDueOverride?.count || 0) > 0) as Date)}`}
              {moneyRow && moneyRow.outstanding > 0 ? ` — ${strings.MONEY_REMAINING.replace('{amount}', bookcarsHelper.formatPrice(moneyRow.outstanding, moneyRow.currency, language))}` : ''}
              {isPaymentOverdue(booking.paymentDueBy, booking.from, new Date(), (booking.paymentDueOverride?.count || 0) > 0) && (moneyRow?.outstanding ?? 0) > 0 ? ` (${strings.PAYMENT_OVERDUE_WORD})` : ''}
              <HelpIcon text={helpStrings.BK_H18} />
            </p>
          )}
          {/* R13-FE-05 — state strip above the edit form: lifecycle +
              payment status + the one next action for the current
              lifecycle, so staff reach it without scrolling past the
              form. */}
          <div className="booking-state-strip" data-testid="booking-state-strip">
            {/* Car-Pro R2 operator: ONE status chip - lifecycle and
                payment state together, never two chips to reconcile. */}
            <span className="booking-state-strip__chip" data-testid="booking-status-chip">{`${({
              [bookcarsTypes.ContractLifecycle.Draft]: strings.LIFECYCLE_DRAFT,
              [bookcarsTypes.ContractLifecycle.Confirmed]: strings.LIFECYCLE_CONFIRMED,
              [bookcarsTypes.ContractLifecycle.Active]: strings.LIFECYCLE_ACTIVE,
              [bookcarsTypes.ContractLifecycle.ReturnReview]: strings.LIFECYCLE_RETURN_REVIEW,
              [bookcarsTypes.ContractLifecycle.Completed]: strings.LIFECYCLE_COMPLETED,
              [bookcarsTypes.ContractLifecycle.Cancelled]: strings.LIFECYCLE_CANCELLED,
            } as Record<string, string>)[booking.lifecycle as string] || booking.lifecycle} · ${({
              [bookcarsTypes.BookingStatus.Void]: commonStrings.BOOKING_STATUS_VOID,
              [bookcarsTypes.BookingStatus.Pending]: commonStrings.BOOKING_STATUS_PENDING,
              [bookcarsTypes.BookingStatus.Deposit]: commonStrings.BOOKING_STATUS_DEPOSIT,
              [bookcarsTypes.BookingStatus.Paid]: commonStrings.BOOKING_STATUS_PAID,
              [bookcarsTypes.BookingStatus.PaidInFull]: commonStrings.BOOKING_STATUS_PAID_IN_FULL,
              [bookcarsTypes.BookingStatus.Reserved]: commonStrings.BOOKING_STATUS_RESERVED,
              [bookcarsTypes.BookingStatus.Cancelled]: commonStrings.BOOKING_STATUS_CANCELLED,
            } as Record<string, string>)[booking.status as string] || booking.status}`}</span>
            {moneyRow && moneyRow.outstanding > 0.005
              && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Completed
              && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled && (
              <span className="booking-state-strip__chip booking-state-strip__chip--rent-due" data-testid="rent-due-chip">
                {commonStrings.BOOKING_RENT_DUE_UNPAID.replace('{amount}', bookcarsHelper.formatPrice(moneyRow.outstanding, moneyRow.currency, language))}
              </span>
            )}
            {moneyRow && (
              <>
                <span className="booking-state-strip__chip">
                  {strings.MONEY_PAID.split('{amount}')[0]}
                  <bdi dir="ltr">{bookcarsHelper.formatPrice(moneyRow.paidRent, moneyRow.currency, language)}</bdi>
                </span>
                {/* Outstanding once: the rent-due chip above already
                    carries this amount while money is owed on a live
                    contract; the plain remaining chip shows only
                    when that warning chip does not. */}
                {!(moneyRow.outstanding > 0.005
                  && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Completed
                  && booking.lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled) && (
                <span className="booking-state-strip__chip">
                  {strings.MONEY_REMAINING.split('{amount}')[0]}
                  <bdi dir="ltr">{bookcarsHelper.formatPrice(moneyRow.outstanding, moneyRow.currency, language)}</bdi>
                </span>
                )}
                {/* Deposit once: held and still-due in the same chip. */}
                <span className="booking-state-strip__chip" data-testid="booking-deposit-chip">
                  {(moneyRow.depositHeld <= 0.005 && moneyRow.depositDue > 0.005 ? strings.MONEY_DEPOSIT_NOT_COLLECTED : strings.MONEY_DEPOSIT_HELD).split('{amount}')[0]}
                  <bdi dir="ltr">{bookcarsHelper.formatPrice(moneyRow.depositHeld <= 0.005 && moneyRow.depositDue > 0.005 ? moneyRow.depositDue : moneyRow.depositHeld, moneyRow.currency, language)}</bdi>
                  {moneyRow.depositHeld > 0.005 && moneyRow.depositDue > 0.005 && (
                    <>
                      {' · '}
                      {strings.MONEY_DEPOSIT_DUE.split('{amount}')[0]}
                      <bdi dir="ltr">{bookcarsHelper.formatPrice(moneyRow.depositDue, moneyRow.currency, language)}</bdi>
                    </>
                  )}
                </span>
                <span className="booking-state-strip__chip">
                  {strings.MONEY_TO_COLLECT.split('{amount}')[0]}
                  <bdi dir="ltr">{bookcarsHelper.formatPrice(moneyRow.cashToCollect, moneyRow.currency, language)}</bdi>
                </span>
              </>
            )}
            <HelpIcon text={`${helpStrings.BK_H15} ${helpStrings.BK_H32}`} />
            {moneyLoadFailed && !moneyRow && (
              <span className="booking-state-strip__chip">{helpStrings.LOAD_FAILED_RETRY}</span>
            )}
            {!readOnlyInspection && booking.status !== bookcarsTypes.BookingStatus.Cancelled && booking.status !== bookcarsTypes.BookingStatus.Void && (
              <Button variant="outlined" size="small" onClick={() => setRecordPaymentOpen(true)}>
                {feedbackStrings.RECORD_PAYMENT}
              </Button>
            )}
            {/* Next action moved to the sticky bar below (19 Dec). */}
          </div>
          {carObj && (carObj.deposit !== undefined || carObj.franchiseAmount !== undefined) && (
            <p className="booking-car-money" data-testid="booking-car-money">
              {/* Deposit once: with the money strip loaded, this line
                  carries only the franchise; the full line stays as
                  the fallback when money could not load. */}
              {moneyRow && carObj.franchiseAmount != null
                ? strings.FRANCHISE_ONLY_LINE
                  .replace('{franchise}', bookcarsHelper.formatPrice(carObj.franchiseAmount, commonStrings.CURRENCY, language))
                : moneyRow
                  ? null
                  : carObj.franchiseAmount != null
                    ? strings.CAR_MONEY_LINE
                      .replace('{deposit}', bookcarsHelper.formatPrice(carObj.deposit || 0, commonStrings.CURRENCY, language))
                      .replace('{franchise}', bookcarsHelper.formatPrice(carObj.franchiseAmount, commonStrings.CURRENCY, language))
                    : strings.DEPOSIT_ONLY_LINE
                      .replace('{deposit}', bookcarsHelper.formatPrice(carObj.deposit || 0, commonStrings.CURRENCY, language))}
            </p>
          )}
          {carObj?.garage && <Alert severity="warning" sx={{ mt: 1 }}>{helpStrings.GARAGE_CAR_WARNING}</Alert>}
          {actionSuccess && <Alert severity="success" sx={{ mt: 1 }} onClose={() => setActionSuccess('')}>{actionSuccess}</Alert>}
          {readOnlyInspection && (
            <Alert severity="info" sx={{ mt: 1 }}>{isAccountant ? bsStrings.ACCOUNTANT_READ_ONLY : strings.READ_ONLY_NOTICE}</Alert>
          )}
          {bookingTerminal && !readOnlyInspection && (
            <Alert severity="info" sx={{ mt: 1 }} data-testid="terminal-locked-notice">{strings.TERMINAL_LOCKED_NOTICE}</Alert>
          )}
          {booking.overlapException && (
            <div className="overlap-exception-record">
              <span>{strings.OVERLAP_EXCEPTION_RECORDED}</span>
              {': '}
              <span>{booking.overlapException.reason}</span>
              {booking.overlapException.authorisedAt && (
                <span>{` — ${formatAgencyDateTime(booking.overlapException.authorisedAt)}`}</span>
              )}
            </div>
          )}
          {booking.onlineSignature?.signedAt && (
            <div className="signed-online-notice">
              <span>{strings.CLIENT_SIGNED_ONLINE}</span>
              <span>{` — ${formatAgencyDateTime(booking.onlineSignature.signedAt)}`}</span>
            </div>
          )}
          {booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed && (
            <div style={{ margin: '8px 0', padding: '12px 16px', border: '1px solid #a5d6a7', borderRadius: 4, backgroundColor: '#e8f5e9' }}>
              <div style={{ fontWeight: 600 }}>{strings.COMPLETED_BANNER}</div>
              {booking.depositSettlement && (
                <div>{strings.COMPLETED_DEPOSIT.replace('{held}', bookcarsHelper.formatPrice(booking.depositSettlement.heldAmount, commonStrings.CURRENCY, language)).replace('{kept}', bookcarsHelper.formatPrice(booking.depositSettlement.keptAmount, commonStrings.CURRENCY, language)).replace('{returned}', bookcarsHelper.formatPrice(booking.depositSettlement.returnedAmount, commonStrings.CURRENCY, language))}{booking.depositSettlement.method ? ` — ${booking.depositSettlement.method}` : ''}{booking.depositSettlement.note ? ` — ${booking.depositSettlement.note}` : ''}</div>
              )}
              {completedOutstanding && completedOutstanding.amount > 0 && (
                <div>{strings.COMPLETED_OUTSTANDING.replace('{amount}', bookcarsHelper.formatPrice(completedOutstanding.amount, completedOutstanding.currency, language))}</div>
              )}
              {booking.closeWithBalance?.reason && (
                <div>{strings.COMPLETED_CLOSE_REASON.replace('{reason}', booking.closeWithBalance.reason)}</div>
              )}
            </div>
          )}
          </div>
          {/* 19 Dec ruling — sticky next-action bar: the one next
              lifecycle action (primary) + Save stay reachable while
              scrolling the long detail page. Save submits the edit
              form via the form attribute, so it lives outside it. */}
          {showStickyBar && (
            <div className="booking-next-bar" data-testid="booking-next-bar">
              {showNextAction && (
                <>
                  <span className="booking-next-bar__label">{strings.NEXT_ACTION}</span>
                  {nextAction === 'confirm' ? (
                    <>
                      <Button variant="contained" className="btn-primary booking-next-bar__primary" size="small" onClick={handleConfirmReservation} disabled={confirmBusy || readOnlyInspection || !canConfirmReservation || [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status)}>
                        {strings.CONFIRM_RESERVATION}
                      </Button>
                      {!canConfirmReservation && (
                        <span className="booking-next-bar__hint">{strings.CONFIRM_RESERVATION_OWNER_ONLY}</span>
                      )}
                    </>
                  ) : (
                    <Button variant="contained" className="btn-primary booking-next-bar__primary" size="small" onClick={scrollToContractOperations}>
                      {nextActionLabel}
                    </Button>
                  )}
                </>
              )}
              {days > 0 && price !== undefined && (
                <span className="booking-next-bar__price" data-testid="booking-price-preview">
                  {`${helper.getDays(days)} · `}
                  <bdi dir="ltr">{bookcarsHelper.formatPrice(price, commonStrings.CURRENCY, language)}</bdi>
                </span>
              )}
              {!readOnlyInspection && !bookingTerminal && (
                <Button variant={showNextAction ? 'outlined' : 'contained'} className={`${showNextAction ? 'btn-secondary' : 'btn-primary'} booking-next-bar__save`} size="small" type="submit" form="booking-edit-form" disabled={isSubmitting}>
                  {commonStrings.SAVE}
                </Button>
              )}
            </div>
          )}
          <div className="booking-grid">
          <div className="booking-main">
          <div className="col-1">
            <form id="booking-edit-form" onSubmit={handleSubmit(onSubmit)}>
              {/* Car-Pro R2 operator: the whole edit form is one fold.
                  Money + next action (sticky bar) + contract ops are
                  the daily surface; editing is one tap away, nothing
                  removed. Children stay mounted, validation errors
                  and the overlap exception force the fold open. */}
              <CompactSection
                id="resv-edit"
                title={strings.UPDATE_BOOKING_HEADING}
                summary={strings.EDIT_FOLD_SUMMARY}
                forceOpen={Object.keys(errors).length > 0 || overlapConflict}
              >
              <div>
                <div className="buttons">

                  {/* Lane D: Amend lives once, beside the dates it changes. */}
                  {/* R15/19 Dec — Confirm lives once, in the sticky bar. */}
                  {!readOnlyInspection && booking && ![bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void].includes(booking.status) && (
                    <Button variant="outlined" className="btn-margin-bottom" size="small" onClick={handleResendConfirmation} disabled={resendBusy}>
                      {strings.RESEND_CONFIRMATION}
                    </Button>
                  )}
                </div>
              </div>
              {/* R11-N05 — read-only inspection mode: the fieldset
                  disables the edit fields; the ContractOperations
                  section below the form stays live. */}
              <fieldset disabled={readOnlyInspection || bookingTerminal} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              {!isSupplier && (
                <FormControl fullWidth margin="dense">
                  <SupplierSelectList
                    label={blStrings.SUPPLIER}
                    required
                    variant="standard"
                    onChange={(values) => {
                      const supplier = values.length > 0 ? values[0] as Option : undefined
                      setValue('supplier', supplier)
                      setValue('car', undefined)
                      setCarObj(undefined)
                    }}
                    value={supplier}
                  />
                </FormControl>
              )}

              <UserSelectList
                label={blStrings.DRIVER}
                required
                variant="standard"
                onChange={(values) => setValue('driver', values.length > 0 ? values[0] as Option : undefined)}
                value={driver}
              />

              <div className="resv-pair">
              <FormControl fullWidth margin="dense">
                <LocationSelectList
                  label={bfStrings.PICK_UP_LOCATION}
                  required
                  variant="standard"
                  onChange={(values) => setValue('pickupLocation', values.length > 0 ? values[0] as Option : undefined)}
                  value={pickupLocation}
                />
              </FormControl>

              <FormControl fullWidth margin="dense">
                <LocationSelectList
                  label={bfStrings.DROP_OFF_LOCATION}
                  required
                  variant="standard"
                  onChange={(values) => setValue('dropOffLocation', values.length > 0 ? values[0] as Option : undefined)}
                  value={dropOffLocation}
                />
              </FormControl>
              </div>

              <CarSelectList
                label={blStrings.CAR}
                supplier={supplier?._id!}
                pickupLocation={pickupLocation?._id!}
                value={carObj}
                onChange={async (values) => {
                  try {
                    const newCar = values.length > 0 ? values[0] : undefined

                    if ((!carObj && newCar) || (carObj && newCar && carObj._id !== newCar._id)) {
                      // car changed
                      const _car = await CarService.getCar(newCar._id)

                      if (_car && from && to) {
                        const _booking = bookcarsHelper.clone(booking)
                        _booking.car = _car

                        const options: bookcarsTypes.CarOptions = {
                          cancellation,
                          amendments,
                          theftProtection,
                          collisionDamageWaiver,
                          fullInsurance,
                          additionalDriver,
                        }

                        const _price = await bookcarsHelper.calculateTotalPrice(_car, from, to, _car.supplier.priceChangeRate || 0, options)
                        setPrice(_price)

                        setBooking(_booking)
                        setCarObj(newCar)
                        setValue('car', newCar)
                      } else {
                        helper.error()
                      }
                    } else if (!newCar) {
                      setPrice(0)
                      setCarObj(newCar)
                      setValue('car', newCar)
                    } else {
                      setCarObj(newCar)
                      setValue('car', newCar)
                    }
                  } catch (err) {
                    helper.error(err)
                  }
                }}
                required
              />

              <div className="resv-pair">
              <FormControl fullWidth margin="dense">
                <DateTimePicker
                  label={commonStrings.FROM}
                  value={from}
                  readOnly
                  required
                  onChange={async (date) => {
                    if (date) {
                      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                      _booking.from = date

                      const options: bookcarsTypes.CarOptions = {
                        cancellation,
                        amendments,
                        theftProtection,
                        collisionDamageWaiver,
                        fullInsurance,
                        additionalDriver,
                      }

                      const _price = await bookcarsHelper.calculateTotalPrice(carObj!, date, to!, carObj!.supplier.priceChangeRate || 0, options)
                      setBooking(_booking)
                      setPrice(_price)
                      setValue('from', date)

                      const _minDate = new Date(date)
                      _minDate.setDate(_minDate.getDate() + 1)
                      setMinDate(_minDate)
                      setFromError(false)

                      if (to && date > to) {
                        setValue('to', undefined)
                      }
                    } else {
                      setValue('from', undefined)
                      setMinDate(undefined)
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
                  readOnly
                  required
                  onChange={async (date) => {
                    if (date) {
                      const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                      _booking.to = date

                      const options: bookcarsTypes.CarOptions = {
                        cancellation,
                        amendments,
                        theftProtection,
                        collisionDamageWaiver,
                        fullInsurance,
                        additionalDriver,
                      }

                      const _price = await bookcarsHelper.calculateTotalPrice(carObj!, from!, date, carObj!.supplier.priceChangeRate || 0, options)
                      setBooking(_booking)
                      setPrice(_price)
                      setValue('to', date)

                      const _maxDate = new Date(date)
                      _maxDate.setDate(_maxDate.getDate() - 1)
                      setToError(false)
                    } else {
                      setValue('to', undefined)
                    }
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
              {/* R9-21 — the form prevents *creating* an inversion (the
                  From onChange clears To), but a stored inverted shape
                  (amend/return history) must still warn, not render
                  silently. */}
              {from && to && from > to && (
                <Alert severity="warning" sx={{ mt: 1 }}>{blStrings.INVERTED_DATES}</Alert>
              )}
              <FormHelperText>{bookingTerminal ? strings.DATES_LOCKED_TERMINAL : strings.DATES_AMEND_ONLY}</FormHelperText>
              {canAmend && (
                <Button variant="outlined" size="small" onClick={handleOpenAmend} data-testid="dates-amend-route">
                  {strings.AMEND_BOOKING}
                </Button>
              )}

              <FormControl fullWidth margin="dense">
                {/* Doors v2: status is read-only here. Confirm / Cancel
                    (reason + refund decision) / no-show call / handover /
                    return / payment are the only status doors. */}
                <div style={{ fontSize: 12, opacity: 0.75 }}>{blStrings.STATUS}</div>
                <StatusList
                  disabled
                  label={blStrings.STATUS}
                  value={status}
                  required
                />
                <FormHelperText>{strings.STATUS_ROUTE_HELP}</FormHelperText>
              </FormControl>

              <CompactSection
                id="resv-agent"
                title={strings.AGENT}
                summary={agents.find((agent) => agent._id === agentId)?.name
                  || (agentId || booking?.agent ? strings.AGENT : strings.AGENT_NONE)}
                forceOpen={!!agentId}
              >
              <FormControl fullWidth margin="dense">
                <InputLabel>{strings.AGENT}</InputLabel>
                <Select
                  disabled={readOnlyInspection}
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
                {booking?.agent && (
                  <FormHelperText>
                    {strings.AGENT_SNAPSHOT}
                    {': '}
                    {booking.agent.mode === bookcarsTypes.CommissionMode.Percent
                      ? agentStrings.MODE_PERCENT
                      : booking.agent.mode === bookcarsTypes.CommissionMode.PerDay ? agentStrings.MODE_PER_DAY : agentStrings.MODE_FIXED}
                    {' · '}
                    {booking.agent.value}
                    {' → '}
                    {booking.agent.amount}
                    {' '}
                    {env.CURRENCY}
                  </FormHelperText>
                )}
              </FormControl>

              {agentId && (
                <>
                  <FormControl fullWidth margin="dense">
                    <InputLabel>{strings.AGENT_MODE}</InputLabel>
                    <Select
                      disabled={readOnlyInspection}
                      label={strings.AGENT_MODE}
                      value={agentMode}
                      onChange={(e) => setAgentMode(e.target.value as bookcarsTypes.CommissionMode | '')}
                    >
                      <MenuItem value="">
                        {agentStrings.COMMISSION}
                        {': '}
                        {booking?.agent && agentId === (typeof booking.agent.agent === 'string' ? booking.agent.agent : '')
                          ? (booking.agent.mode === bookcarsTypes.CommissionMode.Percent
                            ? agentStrings.MODE_PERCENT
                            : booking.agent.mode === bookcarsTypes.CommissionMode.PerDay ? agentStrings.MODE_PER_DAY : agentStrings.MODE_FIXED)
                          : (agents.find((agent) => agent._id === agentId)?.commissionMode === bookcarsTypes.CommissionMode.Percent
                            ? agentStrings.MODE_PERCENT
                            : agents.find((agent) => agent._id === agentId)?.commissionMode === bookcarsTypes.CommissionMode.PerDay
                              ? agentStrings.MODE_PER_DAY : agentStrings.MODE_FIXED)}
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
                      placeholder={String(
                        (booking?.agent && agentId === (typeof booking.agent.agent === 'string' ? booking.agent.agent : ''))
                          ? booking.agent.value
                          : agents.find((agent) => agent._id === agentId)?.commissionValue ?? '',
                      )}
                      inputProps={{ min: 0, step: 'any' }}
                    />
                  </FormControl>
                </>
              )}
              </CompactSection>

              <CompactSection
                id="resv-delivery"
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
                deliveryLocked={booking?.lifecycle === bookcarsTypes.ContractLifecycle.Active
                  || booking?.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
                  || booking?.lifecycle === bookcarsTypes.ContractLifecycle.Completed
                  || booking?.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled}
                collectionLocked={booking?.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
                  || booking?.lifecycle === bookcarsTypes.ContractLifecycle.Completed
                  || booking?.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled}
              />
              </CompactSection>

              {/* Options: rare switches, collapsed with an on-count
                  summary; the additional-driver form (required
                  fields) forces the section open. */}
              <CompactSection
                id="resv-options"
                title={commonStrings.OPTIONAL}
                summary={[cancellation, amendments, theftProtection, collisionDamageWaiver, fullInsurance, additionalDriver].filter(Boolean).length > 0
                  ? strings.COMPACT_ON_COUNT.replace('{count}', String([cancellation, amendments, theftProtection, collisionDamageWaiver, fullInsurance, additionalDriver].filter(Boolean).length))
                  : strings.COMPACT_OFF}
                forceOpen={!!additionalDriver}
              >
              <div className="resv-options-grid">

              <FormControl fullWidth margin="dense" className="checkbox-fc">
                <FormControlLabel
                  control={
                    <Switch
                      // {...register('cancellation')}
                      checked={cancellation}
                      color="primary"
                      disabled={!carObj || !helper.carOptionAvailable(carObj, 'cancellation')}
                      onChange={async (e) => {
                        if (booking && carObj && from && to) {
                          const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                          _booking.cancellation = e.target.checked

                          const options: bookcarsTypes.CarOptions = {
                            cancellation: _booking.cancellation,
                            amendments,
                            theftProtection,
                            collisionDamageWaiver,
                            fullInsurance,
                            additionalDriver,
                          }

                          const _price = await bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, options)
                          setBooking(_booking)
                          setPrice(_price)
                          setValue('cancellation', _booking.cancellation || false)
                        }
                      }}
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
                      // {...register('amendments')}
                      checked={amendments}
                      color="primary"
                      disabled={!carObj || !helper.carOptionAvailable(carObj, 'amendments')}
                      onChange={async (e) => {
                        if (booking && carObj && from && to) {
                          const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                          _booking.amendments = e.target.checked

                          const options: bookcarsTypes.CarOptions = {
                            cancellation,
                            amendments: _booking.amendments,
                            theftProtection,
                            collisionDamageWaiver,
                            fullInsurance,
                            additionalDriver,
                          }

                          const _price = await bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, options)
                          setBooking(_booking)
                          setPrice(_price)
                          setValue('amendments', _booking.amendments || false)
                        }
                      }}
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
                      // {...register('theftProtection')}
                      checked={theftProtection}
                      color="primary"
                      disabled={!carObj || !helper.carOptionAvailable(carObj, 'theftProtection')}
                      onChange={async (e) => {
                        if (booking && carObj && from && to) {
                          const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                          _booking.theftProtection = e.target.checked

                          const options: bookcarsTypes.CarOptions = {
                            cancellation,
                            amendments,
                            theftProtection: _booking.theftProtection,
                            collisionDamageWaiver,
                            fullInsurance,
                            additionalDriver,
                          }

                          const _price = await bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, options)
                          setBooking(_booking)
                          setPrice(_price)
                          setValue('theftProtection', _booking.theftProtection || false)
                        }
                      }}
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
                      // {...register('collisionDamageWaiver')}
                      checked={collisionDamageWaiver}
                      color="primary"
                      disabled={!carObj || !helper.carOptionAvailable(carObj, 'collisionDamageWaiver')}
                      onChange={async (e) => {
                        if (booking && carObj && from && to) {
                          const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                          _booking.collisionDamageWaiver = e.target.checked

                          const options: bookcarsTypes.CarOptions = {
                            cancellation,
                            amendments,
                            theftProtection,
                            collisionDamageWaiver: _booking.collisionDamageWaiver,
                            fullInsurance,
                            additionalDriver,
                          }

                          const _price = await bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, options)
                          setBooking(_booking)
                          setPrice(_price)
                          setValue('collisionDamageWaiver', _booking.collisionDamageWaiver || false)
                        }
                      }}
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
                      // {...register('fullInsurance')}
                      checked={fullInsurance}
                      color="primary"
                      disabled={!carObj || !helper.carOptionAvailable(carObj, 'fullInsurance')}
                      onChange={async (e) => {
                        if (booking && carObj && from && to) {
                          const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                          _booking.fullInsurance = e.target.checked

                          const options: bookcarsTypes.CarOptions = {
                            cancellation,
                            amendments,
                            theftProtection,
                            collisionDamageWaiver,
                            fullInsurance: _booking.fullInsurance,
                            additionalDriver,
                          }

                          const _price = await bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, options)
                          setBooking(_booking)
                          setPrice(_price)
                          setValue('fullInsurance', _booking.fullInsurance || false)
                        }
                      }}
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
                      // {...register('additionalDriver')}
                      checked={additionalDriver}
                      color="primary"
                      disabled={!carObj || !helper.carOptionAvailable(carObj, 'additionalDriver')}
                      onChange={async (e) => {
                        if (booking && carObj && from && to) {
                          const _booking = bookcarsHelper.clone(booking) as bookcarsTypes.Booking
                          _booking.additionalDriver = e.target.checked

                          const options: bookcarsTypes.CarOptions = {
                            cancellation,
                            amendments,
                            theftProtection,
                            collisionDamageWaiver,
                            fullInsurance,
                            additionalDriver: _booking.additionalDriver,
                          }

                          const _price = await bookcarsHelper.calculateTotalPrice(carObj, from, to, carObj.supplier.priceChangeRate || 0, options)
                          setBooking(_booking)
                          setPrice(_price)
                          setValue('additionalDriver', _booking.additionalDriver || false)
                        }
                      }}
                    />
                  }
                  label={csStrings.ADDITIONAL_DRIVER}
                  className="checkbox-fcl"
                />
              </FormControl>

              </div>
              {carObj && helper.carOptionAvailable(carObj, 'additionalDriver') && additionalDriver && (
                <AdditionalDriverForm
                  control={control}
                  register={register}
                  errors={errors}
                  clearErrors={clearErrors}
                  trigger={trigger}
                  setValue={setValue}
                  language={language}
                  existingAdditionalDriverPhone={(booking?._additionalDriver as bookcarsTypes.AdditionalDriver | undefined)?.phone}
                />
              )}
              </CompactSection>

              {overlapConflict && canOverlapException && (
                <div className="overlap-exception">
                  <div className="info">
                    <InfoIcon />
                    <span>{strings.OVERLAP_EXCEPTION_TITLE}</span>
                  </div>
                  <p>{strings.OVERLAP_EXCEPTION_TEXT}</p>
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
              </fieldset>
              </CompactSection>
            </form>
          </div>
          {showDangerZone && (
            <div className="booking-danger-zone" data-testid="booking-danger-zone">
            <CompactSection id="resv-danger" title={strings.DANGER_ZONE_TITLE} summary={strings.DANGER_ZONE_HINT}>
              <p>{strings.DANGER_ZONE_HINT}</p>
              <p>{helpStrings.BK_H30}</p>
              <div className="booking-danger-zone__actions">
                {showCancelBooking && (
                  <Button variant="outlined" color="error" size="small" onClick={handleOpenCancel}>
                    {strings.CANCEL_BOOKING}
                  </Button>
                )}
                {showNoShow && (
                  <Button variant="outlined" size="small" onClick={scrollToNoShow} data-testid="noshow-route">
                    {strings.NO_SHOW_ROUTE}
                  </Button>
                )}
                {showDeleteBooking && (
                  <Button variant="text" color="error" size="small" onClick={handleDelete}>
                    {commonStrings.DELETE}
                  </Button>
                )}
              </div>
            </CompactSection>
            </div>
          )}
          </div>
          <aside className="booking-aside">
          {/* Aside order (24 Dec compact UI): contract operations
              first (the everyday money/lifecycle card), situation
              actions next, signing + car card collapsed below. */}
          {!isAccountant && (
          <div className="col-1">
            <ContractOperations bookingId={booking._id!} carOdometerKm={typeof booking.car !== 'string' ? booking.car?.odometerKm : undefined} carLastReading={booking.carLastReading} supplierId={typeof booking.supplier === 'string' ? booking.supplier : booking.supplier?._id} lifecycle={booking.lifecycle} depositAmount={moneyRow ? moneyRow.depositHeld + moneyRow.depositKept : undefined} plannedDepositAmount={booking.financialSnapshot?.depositAmount ?? (moneyRow ? moneyRow.depositHeld + moneyRow.depositKept + moneyRow.depositDue : undefined)} depositDispositionKind={booking.depositDisposition?.kind} money={moneyRow} amendmentHistory={booking.amendmentHistory} earlyReturn={booking.earlyReturn} whatsApp={{
              // GA-PAR-23: contract send — driver phone arrives via getBooking
              // (backend populates driver with phone since this item).
              phone: typeof booking.driver !== 'string' ? booking.driver?.phone : undefined,
              clientLanguage: typeof booking.driver !== 'string' ? booking.driver?.language : undefined,
              clientName: typeof booking.driver !== 'string' ? booking.driver?.fullName || '' : '',
              reference: booking.reference || '',
              carLabel: typeof booking.car !== 'string' ? `${booking.car?.name || ''}${booking.car?.licensePlate ? ` · ${booking.car.licensePlate}` : ''}` : '',
              from: booking.from,
              to: booking.to,
              agencyName: typeof booking.supplier !== 'string' ? booking.supplier?.fullName || '' : '',
            }} onCompleted={() => setBooking({ ...booking, lifecycle: bookcarsTypes.ContractLifecycle.Completed })}
            onLifecycleChange={(l) => setBooking((b) => (b ? { ...b, lifecycle: l } : b))} />
            {agencyPermissions?.can(AgencyPermission.RecordPayments) && (
              <ClientCreditPanel
                bookingId={booking._id!}
                clientId={typeof booking.driver === 'string' ? booking.driver : booking.driver?._id}
                supplierId={typeof booking.supplier === 'string' ? booking.supplier : booking.supplier?._id}
                onApplied={() => onLoad(user)}
              />
            )}
          </div>
          )}
          <BookingSituationActions
            booking={booking}
            role={agencyPermissions?.role ?? null}
            language={language}
            onChanged={() => onLoad(user)}
          />
          {agencyPermissions?.can(AgencyPermission.ManageBookings) && (
            <div className="col-1">
              <div className="signing-panel">
                <CompactSection
                  id="resv-signing"
                  title={strings.SIGNING_TITLE}
                  summary={booking.onlineSignature?.signedAt ? strings.SIGNING_SIGNED : strings.SIGNING_UNSIGNED}
                  forceOpen={!!signingLink}
                >
                {booking.onlineSignature?.signedAt ? (
                  <p>{`${strings.SIGNING_SIGNED} — ${formatAgencyDateTime(booking.onlineSignature.signedAt)}`}</p>
                ) : (
                  <>
                    <p>{strings.SIGNING_UNSIGNED}</p>
                    {signingLink && (
                      <FormControl fullWidth margin="dense">
                        <TextField
                          label={strings.SIGNING_LINK_LABEL}
                          value={signingLink}
                          slotProps={{ input: { readOnly: true } }}
                          onFocus={(e) => e.target.select()}
                        />
                      </FormControl>
                    )}
                    {signingLink && signingExpiresAt && (
                      <p>{strings.SIGNING_EXPIRES.replace('{date}', formatAgencyDateTime(signingExpiresAt))}</p>
                    )}
                    <div className="buttons">
                      <Button variant="outlined" className="btn-margin-bottom" size="small" onClick={handleIssueSigningLink} disabled={signingBusy}>
                        {strings.SIGNING_ISSUE}
                      </Button>
                      {signingLink && (
                        <Button variant="outlined" className="btn-margin-bottom" size="small" onClick={handleCopySigningLink} disabled={signingBusy}>
                          {strings.SIGNING_COPY}
                        </Button>
                      )}
                      {signingLink && (
                        <Button variant="outlined" className="btn-margin-bottom" size="small" onClick={handleWhatsAppSigningLink} disabled={signingBusy || !signingWaUrl()} title={!signingWaUrl() ? strings.SIGNING_WA_NO_PHONE : undefined}>
                          {strings.SIGNING_WHATSAPP}
                        </Button>
                      )}
                      {signingLink && (
                        <Button variant="outlined" className="btn-margin-bottom" color="error" size="small" onClick={handleRevokeSigningLink} disabled={signingBusy}>
                          {strings.SIGNING_REVOKE}
                        </Button>
                      )}
                    </div>
                  </>
                )}
                </CompactSection>
              </div>
            </div>
          )}
          <div className="col-2">
            <CompactSection
              id="resv-car"
              title={blStrings.CAR}
              summary={carObj ? `${carObj.name}${carObj.licensePlate ? ` · ${carObj.licensePlate}` : ''}` : undefined}
            >
            {
              // NEW-25 — price is undefined until the booking loads (Booking.price is optional);
              // formatPrice(undefined) throws in formatNumber.toFixed and crashed this page once.
              days > 0 && price !== undefined && (
                <div className="col-2-header">
                  <div className="price">
                    <span className="price-days">{helper.getDays(days)}</span>
                    <span className="price-main">{bookcarsHelper.formatPrice(price, commonStrings.CURRENCY, language)}</span>
                    <span className="price-day">{`${csStrings.PRICE_PER_DAY} ${bookcarsHelper.formatPrice(price / days, commonStrings.CURRENCY, language)}`}</span>
                  </div>
                </div>
              )
            }
            <CarList
              className="car"
              user={user}
              booking={booking}
              cars={carObj ? [carObj] : []}
              language={language}
              hidePrice
            />
                      </CompactSection>
          </div>
          </aside>
          </div>

          <Dialog maxWidth="sm" fullWidth open={openAmendDialog} onClose={() => setOpenAmendDialog(false)}>
            <DialogTitle className="dialog-header">{strings.AMEND_TITLE}</DialogTitle>
            <DialogContent>
              <p className="form-help">{helpStrings.BK_H19}</p>
              {(() => {
                const oldDays = bookcarsHelper.days(booking.from, booking.to)
                const basisTotal = booking.financialSnapshot?.rentalTotal ?? booking.price ?? 0
                const oneWayFee = Math.max(0, Number(booking.oneWayFee || booking.financialSnapshot?.oneWayFee || 0))
                const legFees = Math.max(0, Number(booking.delivery?.requested ? booking.delivery.fee || 0 : 0))
                  + Math.max(0, Number(booking.returnCollection?.requested ? booking.returnCollection.fee || 0 : 0))
                const flatFees = oneWayFee + legFees
                const newDays = amendFrom && amendTo ? bookcarsHelper.days(new Date(amendFrom), new Date(amendTo)) : 0
                const newTotal = oldDays > 0 && newDays > 0 ? ((basisTotal - flatFees) / oldDays) * newDays + flatFees : basisTotal
                return (
                  <>
                    {/* Amend-409 fix: after handover the pickup is history and the
                        return can only extend - disable/min the fields up front
                        with the reason, instead of a silent 409 on submit. */}
                    <TextField label={strings.AMEND_NEW_FROM} type="datetime-local" fullWidth margin="dense" InputLabelProps={{ shrink: true }} value={amendFrom} disabled={booking.lifecycle === bookcarsTypes.ContractLifecycle.Active || booking.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview} helperText={(booking.lifecycle === bookcarsTypes.ContractLifecycle.Active || booking.lifecycle === bookcarsTypes.ContractLifecycle.ReturnReview) ? strings.AMEND_ERR_FROM_AFTER_HANDOVER : ''} onChange={(e) => { setAmendFrom(e.target.value); setAmendConflict('') }} />
                    <TextField label={strings.AMEND_NEW_TO} type="datetime-local" fullWidth margin="dense" InputLabelProps={{ shrink: true }} value={amendTo} inputProps={booking.lifecycle === bookcarsTypes.ContractLifecycle.Active ? { min: toLocalInput(booking.to) } : undefined} helperText={booking.lifecycle === bookcarsTypes.ContractLifecycle.Active ? strings.AMEND_ERR_SHORTEN_ACTIVE : ''} onChange={(e) => { setAmendTo(e.target.value); setAmendConflict('') }} />
                    {((amendFrom && isAgencyMidnight(new Date(amendFrom)) && new Date(amendFrom).getTime() !== new Date(booking.from).getTime())
                      || (amendTo && isAgencyMidnight(new Date(amendTo)) && new Date(amendTo).getTime() !== new Date(booking.to).getTime())) && (
                      <FormControlLabel
                        control={<Switch checked={amendMidnightConfirmed} onChange={(e) => setAmendMidnightConfirmed(e.target.checked)} />}
                        label={blStrings.MIDNIGHT_CONFIRM}
                        sx={{ minHeight: 44 }}
                      />
                    )}
                    <TextField label={strings.AMEND_REASON} multiline minRows={2} fullWidth margin="dense" required inputProps={{ maxLength: 1000 }} value={amendReason} onChange={(e) => setAmendReason(e.target.value)} />
                    {amendConflict && <Alert severity="error" sx={{ mt: 1 }}>{amendConflict}</Alert>}
                    <div style={{ marginTop: 8 }}>
                      {amendNext ? (
                        <>
                          <div>{strings.AMEND_NEXT_RESERVATION
                            .replace('{reference}', amendNext.reference || '')
                            .replace('{from}', formatAgencyDateTime(amendNext.from))
                            .replace('{to}', formatAgencyDateTime(amendNext.to))}</div>
                          <Button size="small" variant="outlined" sx={{ mt: 1 }} onClick={() => setAmendTo(toLocalInput(amendNext.from))}>
                            {strings.AMEND_EXTEND_UNTIL_MAX.replace('{date}', formatAgencyDateTime(amendNext.from))}
                          </Button>
                        </>
                      ) : <div>{strings.AMEND_NO_NEXT}</div>}
                      <div style={{ opacity: 0.75 }}>{strings.AMEND_BUFFER_NOTE}</div>
                    </div>
                    {canOverlapException && (
                      <TextField label={strings.OVERLAP_REASON} multiline minRows={2} fullWidth margin="dense" inputProps={{ maxLength: 1000 }} value={amendExceptionReason} onChange={(e) => setAmendExceptionReason(e.target.value)} />
                    )}
                    <div style={{ marginTop: 8 }}>
                      <div>{`${strings.AMEND_OLD_TOTAL} ${bookcarsHelper.formatPrice(basisTotal, commonStrings.CURRENCY, language)}`}</div>
                      <div>{`${strings.AMEND_DAYS} ${newDays - oldDays > 0 ? '+' : ''}${newDays - oldDays}`}</div>
                      <div>{`${strings.AMEND_PRICE_DELTA} ${bookcarsHelper.formatPrice(newTotal - basisTotal, commonStrings.CURRENCY, language)}`}</div>
                      <div>{`${strings.AMEND_NEW_TOTAL} ${bookcarsHelper.formatPrice(newTotal, commonStrings.CURRENCY, language)}`}</div>
                    </div>
                  </>
                )
              })()}
            </DialogContent>
            <DialogActions className="dialog-actions">
              <Button onClick={() => setOpenAmendDialog(false)} variant="contained" className="btn-secondary">
                {commonStrings.CANCEL}
              </Button>
              <Button onClick={handleConfirmAmend} variant="contained" disabled={amendBusy}>
                {strings.AMEND_SUBMIT}
              </Button>
            </DialogActions>
          </Dialog>

          {/* F3 / W1 #1 — staff cancel: reason + explicit refund decision. */}
          <Dialog maxWidth="sm" fullWidth open={openCancelDialog} onClose={() => setOpenCancelDialog(false)}>
            <DialogTitle className="dialog-header">{strings.CANCEL_TITLE}</DialogTitle>
            <DialogContent>
              <p className="form-help">{helpStrings.HELP_CANCEL_MONEY}</p>
              <p className="form-help">{helpStrings.BK_H20}</p>
              {refundPlanLoadFailed && <Alert severity="error">{helpStrings.LOAD_FAILED_RETRY}</Alert>}
              <TextField label={strings.CANCEL_REASON} multiline minRows={2} fullWidth margin="dense" required inputProps={{ maxLength: 1000 }} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
              <FormControl fullWidth margin="dense">
                <InputLabel>{strings.CANCEL_REFUND_DECISION}</InputLabel>
                <Select
                  label={strings.CANCEL_REFUND_DECISION}
                  value={cancelRefundDecision}
                  onChange={(e) => setCancelRefundDecision(e.target.value as bookcarsTypes.CancelRefundDecision)}
                >
                  <MenuItem value="full">{strings.CANCEL_REFUND_FULL}</MenuItem>
                  <MenuItem value="none">{strings.CANCEL_REFUND_NONE}</MenuItem>
                  <MenuItem value="manual">{strings.CANCEL_REFUND_MANUAL}</MenuItem>
                </Select>
              </FormControl>
              {/* Wave 2.3 — the refund plan, shown BEFORE confirm. */}
              {refundPlan && (
                <div>
                  <p>{strings.CANCEL_REFUND_PLAN}: {strings.CANCEL_REFUND_PLAN_RENT} {bookcarsHelper.formatPrice(refundPlan.rentPaid, refundPlan.currency, language)} · {strings.CANCEL_REFUND_PLAN_DEPOSIT} {bookcarsHelper.formatPrice(refundPlan.depositPaid, refundPlan.currency, language)} · {strings.CANCEL_REFUND_PLAN_OUTSTANDING} {bookcarsHelper.formatPrice(refundPlan.outstandingBalance, refundPlan.currency, language)}</p>
                  <p>{strings.CANCEL_REFUND_PLAN_TOTAL}: {bookcarsHelper.formatPrice(refundPlan.totalRefund, refundPlan.currency, language)}{refundPlan.byMethod.map((split) => ` · ${({ cash: paymentStrings.CASH, bankTransfer: paymentStrings.BANK, card: paymentStrings.CARD, other: paymentStrings.OTHER } as Record<string, string>)[split.method] || split.method} ${bookcarsHelper.formatPrice(split.amount, refundPlan.currency, language)}`).join('')}</p>
                  {(refundPlan.keptPerD2 ?? 0) > 0 && <p>{strings.CANCEL_REFUND_PLAN_KEPT_D2}: {bookcarsHelper.formatPrice(refundPlan.keptPerD2 ?? 0, refundPlan.currency, language)}</p>}
                  {refundPlan.approvalRequired && <p>{strings.CANCEL_REFUND_PLAN_APPROVAL}</p>}
                  {!refundPlan.cashSessionOpen && <p>{strings.CANCEL_REFUND_PLAN_NO_CASH}</p>}
                  {refundPlan && !refundPlan.cashSessionOpen && (
                    <Button variant="outlined" size="small" onClick={() => navigate('/caisse')} sx={{ mt: 1 }}>{strings.CANCEL_OPEN_CASH_SESSION}</Button>
                  )}
                  {!refundPlan.bankSessionOpen && <p>{strings.CANCEL_REFUND_PLAN_NO_BANK}</p>}
                </div>
              )}
            </DialogContent>
            <DialogActions className="dialog-actions">
              <Button onClick={() => setOpenCancelDialog(false)} variant="contained" className="btn-secondary">
                {commonStrings.CANCEL}
              </Button>
              <Button onClick={handleConfirmCancel} variant="contained" color="error" disabled={cancelBusy || !cancelRefundDecision || cancelReason.trim().length < 3 || (cancelRefundDecision === 'full' && !!refundPlan && refundPlan.byMethod.some((split) => split.method === bookcarsTypes.RentalPaymentMethod.Cash && split.amount > 0) && !refundPlan.cashSessionOpen)}>
                {strings.CANCEL_SUBMIT}
              </Button>
            </DialogActions>
          </Dialog>

          <Dialog disableEscapeKeyDown maxWidth="xs" open={openDeleteDialog}>
            <DialogTitle className="dialog-header">{commonStrings.CONFIRM_TITLE}</DialogTitle>
            <DialogContent className="dialog-content">
              {bookingTrashed ? trashStrings.PURGE_BOOKING : trashStrings.NOT_TRASHED_GUARD}
              <TextField
                label={trashStrings.REASON_LABEL}
                fullWidth
                multiline
                rows={2}
                value={deleteReason}
                onChange={(e) => { setDeleteReason(e.target.value); setDeleteReasonTouched(true) }}
                error={deleteReasonTouched && !deleteReasonValid}
                helperText={deleteReasonTouched && !deleteReasonValid ? trashStrings.REASON_REQUIRED : ''}
                margin="normal"
              />
            </DialogContent>
            <DialogActions className="dialog-actions">
              <Button onClick={handleCancelDelete} variant="contained" className="btn-secondary">
                {commonStrings.CANCEL}
              </Button>
              <Button onClick={handleConfirmDelete} variant="contained" color="error" disabled={!bookingTrashed || !deleteReasonValid}>
                {commonStrings.DELETE}
              </Button>
            </DialogActions>
          </Dialog>
        </div>
      )}

      {booking?._id && (
        <RecordPaymentDialog
          open={recordPaymentOpen}
          bookingId={booking._id}
          bookingReference={booking.reference || booking._id.slice(-8).toUpperCase()}
          initialAmount={moneyRow?.outstanding}
          onClose={() => setRecordPaymentOpen(false)}
          onRecorded={(message) => { setActionSuccess(message); void onLoad(user) }}
        />
      )}
      <ConfirmActionDialog
        request={confirmRequest}
        onClose={() => setConfirmRequest(null)}
        onSuccess={(message) => setActionSuccess(message)}
        successMessage={confirmSuccessMessage || strings.CONFIRM_DONE}
      />
      {loading && !visible && <Backdrop text={commonStrings.PLEASE_WAIT} />}
      {noMatch && <NoMatch hideHeader />}
      {formError && <Error />}
    </Layout>
  )
}

export default UpdateBooking

