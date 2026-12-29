import { toast } from 'react-toastify'
import isURL from 'validator/es/lib/isURL'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/cars'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { strings as paymentStrings } from '@/lang/payments'
import env from '@/config/env.config'
import * as UserService from '@/services/UserService'
import { sanitizeApiErrorText } from '@/utils/formValidation'

/**
 * Get language.
 *
 * @param {string} code
 * @returns {*}
 */
export const getLanguage = (code: string) => env._LANGUAGES.find((l) => l.code === code)

/**
 * Toast info message.
 *
 * @param {string} message
 */
export const info = (message: string) => {
  toast.info(message)
}

/**
 * Toast error message.
 *
 * @param {?unknown} [err]
 * @param {?string} [message]
 */
export const getErrorMessage = (err: unknown, fallback = commonStrings.GENERIC_ERROR): string => {
  if (!err || typeof err !== 'object') {
    return fallback
  }
  const code = (err as { code?: string }).code
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
    return feedbackStrings.TIMEOUT_CHECK
  }
  const response = (err as { response?: { data?: unknown } }).response
  const data = response?.data
  // Backend refusals often carry a machine code prefix
  // ("ELIGIBILITY_WARNING: ..."); never show it raw to the operator.
  // E2E-A: HTML error pages (proxy 502) and machine codes never
  // reach the operator raw.
  if (typeof data === 'string' && data.trim()) {
    return sanitizeApiErrorText(data, fallback)
  }
  if (data && typeof data === 'object' && 'message' in data) {
    const message = (data as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) {
      return sanitizeApiErrorText(message, fallback)
    }
  }
  return fallback
}

/**
 * Form-error sweep 23 Dec 2026: the machine code of a refusal,
 * wherever the backend put it. fr/ar/es responses are localized to
 * { message, code } — matching the code inside the message text
 * (the old pattern) silently breaks in those languages, e.g. the
 * eligibility override was unreachable outside English.
 */
export const getErrorCode = (err: unknown): string => {
  if (!err || typeof err !== 'object') {
    return ''
  }
  const data = (err as { response?: { data?: unknown } }).response?.data
  if (data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string') {
    return ((data as { code: string }).code || '').trim()
  }
  const text = typeof data === 'string'
    ? data
    : data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
      ? (data as { message: string }).message
      : ''
  const match = text.trim().match(/^([A-Z][A-Z0-9_]{2,}):/)
  return match ? match[1] : ''
}

/**
 * Create-user 409 fix (19 Dec 2026): structured duplicate refusal
 * from POST /api/create-user (and the identity check on update).
 * Returns the colliding field and, when the backend may name it, the
 * existing record — so create forms highlight the field and offer to
 * open the existing client instead of a generic toast. The legacy
 * plain-text 409 ('Email already registered', pre-fix backend) maps
 * to the same shape without an existing record.
 */
export interface DuplicateCreateError {
  code: 'EMAIL_ALREADY_EXISTS' | 'DUPLICATE_CLIENT_IDENTITY',
  field: string,
  existing?: { id: string, fullName?: string, type?: string },
}

export const getDuplicateCreateError = (err: unknown): DuplicateCreateError | null => {
  if (!err || typeof err !== 'object') {
    return null
  }
  const response = (err as { response?: { status?: number, data?: unknown } }).response
  const data = response?.data
  if (data && typeof data === 'object') {
    const { code, field, existing } = data as {
      code?: unknown, field?: unknown,
      existing?: { id?: unknown, fullName?: unknown, type?: unknown },
    }
    if (code === 'EMAIL_ALREADY_EXISTS' || code === 'DUPLICATE_CLIENT_IDENTITY') {
      return {
        code,
        field: typeof field === 'string' && field
          ? field
          : code === 'EMAIL_ALREADY_EXISTS' ? 'email' : 'cinNumber',
        ...(existing && typeof existing.id === 'string' && existing.id
          ? {
            existing: {
              id: existing.id,
              fullName: typeof existing.fullName === 'string' ? existing.fullName : undefined,
              type: typeof existing.type === 'string' ? existing.type : undefined,
            },
          }
          : {}),
      }
    }
  }
  if (response?.status === 409 && typeof data === 'string' && /email already registered/i.test(data)) {
    return { code: 'EMAIL_ALREADY_EXISTS', field: 'email' }
  }
  return null
}

/**
 * R16 i18n: conflictReason/holdDetail arrive as English backend prose
 * inside otherwise-localized payment responses. Map the known shapes to
 * localized operator text; unknown detail passes through for support.
 */
export const localizeConflictReason = (reason?: string): string => {
  const text = (reason || '').trim()
  if (!text) return ''
  const named = /reserved by booking (\S+) from (\S+) to (\S+)\./.exec(text)
  if (named) {
    return paymentStrings.CONFLICT_CAR_UNAVAILABLE_NAMED
      .replace('{reference}', named[1]).replace('{from}', named[2]).replace('{to}', named[3])
  }
  if (/no longer available|Car unavailable|conflicts with an existing booking/i.test(text)) return paymentStrings.CONFLICT_CAR_UNAVAILABLE
  if (/maintenance/i.test(text)) return paymentStrings.CONFLICT_MAINTENANCE
  if (/expired document/i.test(text)) return paymentStrings.CONFLICT_DOCUMENT
  if (/held|unfinalisable|manual review/i.test(text) && !/provider|refund/i.test(text)) return paymentStrings.CONFLICT_HELD
  if (/provider|refund/i.test(text)) return paymentStrings.CONFLICT_PROVIDER
  return text
}

export const error = (err?: unknown, message?: string) => {
  // Callers that pass a plain string mean "show this" — without this
  // guard getErrorMessage(string) fell back to the generic toast and
  // swallowed both the caller's text and any server refusal.
  if (typeof err === 'string' && err.trim()) {
    toast.error(err.trim().length > 400 ? `${err.trim().slice(0, 400)}…` : err.trim())
    return
  }
  // CreateBooking 400 fix (19 Dec 2026): surface the server's own
  // refusal text (err.response.data) instead of always showing the
  // generic toast — the operator could not tell WHICH validation
  // fired (lead time, location scope, status...). An explicit
  // caller message still wins as the fallback when the server sent
  // no readable text. Capped so a long body cannot flood the toast.
  const text = getErrorMessage(err, message || commonStrings.GENERIC_ERROR)
  toast.error(text.length > 400 ? `${text.slice(0, 400)}…` : text)
}

/**
 * Get car type label.
 *
 * @param {string} type
 * @returns {string}
 */
export const getCarType = (type: string) => {
  switch (type) {
    case bookcarsTypes.CarType.Diesel:
      return strings.DIESEL

    case bookcarsTypes.CarType.Gasoline:
      return strings.GASOLINE

    default:
      return ''
  }
}

/**
 * Get short car type label.
 *
 * @param {string} type
 * @returns {string}
 */
export const getCarTypeShort = (type: string) => {
  switch (type) {
    case bookcarsTypes.CarType.Diesel:
      return strings.DIESEL_SHORT

    case bookcarsTypes.CarType.Gasoline:
      return strings.GASOLINE_SHORT

    case bookcarsTypes.CarType.Electric:
      return strings.ELECTRIC_SHORT

    case bookcarsTypes.CarType.Hybrid:
      return strings.HYBRID_SHORT

    case bookcarsTypes.CarType.PlugInHybrid:
      return strings.PLUG_IN_HYBRID_SHORT

    default:
      return ''
  }
}

/**
 * Get gearbox type label.
 *
 * @param {string} type
 * @returns {string}
 */
export const getGearboxType = (type: string) => {
  switch (type) {
    case bookcarsTypes.GearboxType.Manual:
      return strings.GEARBOX_MANUAL

    case bookcarsTypes.GearboxType.Automatic:
      return strings.GEARBOX_AUTOMATIC

    default:
      return ''
  }
}

/**
 * Get short gearbox type label.
 *
 * @param {string} type
 * @returns {string}
 */
export const getGearboxTypeShort = (type: string) => {
  switch (type) {
    case bookcarsTypes.GearboxType.Manual:
      return strings.GEARBOX_MANUAL_SHORT

    case bookcarsTypes.GearboxType.Automatic:
      return strings.GEARBOX_AUTOMATIC_SHORT

    default:
      return ''
  }
}

/**
 * Get fuel policy label.
 *
 * @param {string} type
 * @returns {string}
 */
export const getFuelPolicy = (type: string) => {
  switch (type) {
    case bookcarsTypes.FuelPolicy.LikeForLike:
      return strings.FUEL_POLICY_LIKE_FOR_LIKE

    case bookcarsTypes.FuelPolicy.FreeTank:
      return strings.FUEL_POLICY_FREE_TANK

    case bookcarsTypes.FuelPolicy.FullToFull:
      return strings.FUEL_POLICY_FULL_TO_FULL

    case bookcarsTypes.FuelPolicy.FullToEmpty:
      return strings.FUEL_POLICY_FULL_TO_EMPTY

    default:
      return ''
  }
}

/**
 * Get car type tooltip.
 *
 * @param {string} type
 * @returns {string}
 */
export const getCarTypeTooltip = (type: string) => {
  switch (type) {
    case bookcarsTypes.CarType.Diesel:
      return strings.DIESEL_TOOLTIP

    case bookcarsTypes.CarType.Gasoline:
      return strings.GASOLINE_TOOLTIP

    case bookcarsTypes.CarType.Electric:
      return strings.ELECTRIC_TOOLTIP

    case bookcarsTypes.CarType.Hybrid:
      return strings.HYBRID_TOOLTIP

    case bookcarsTypes.CarType.PlugInHybrid:
      return strings.PLUG_IN_HYBRID_TOOLTIP

    default:
      return ''
  }
}

/**
 * Get gearbox tooltip.
 *
 * @param {string} type
 * @returns {string}
 */
export const getGearboxTooltip = (type: string) => {
  switch (type) {
    case bookcarsTypes.GearboxType.Manual:
      return strings.GEARBOX_MANUAL_TOOLTIP

    case bookcarsTypes.GearboxType.Automatic:
      return strings.GEARBOX_AUTOMATIC_TOOLTIP

    default:
      return ''
  }
}

/**
 * Get seats tooltip.
 *
 * @param {number} seats
 * @returns {string}
 */
export const getSeatsTooltip = (seats: number) => `${strings.SEATS_TOOLTIP_1}${seats} ${strings.SEATS_TOOLTIP_2}`

/**
 * Get doors tooltip.
 *
 * @param {number} doors
 * @returns {string}
 */
export const getDoorsTooltip = (doors: number) => `${strings.DOORS_TOOLTIP_1}${doors} ${strings.DOORS_TOOLTIP_2}`

/**
 * Get fuel policy tooltip.
 *
 * @param {string} fuelPolicy
 * @returns {string}
 */
export const getFuelPolicyTooltip = (fuelPolicy: string) => {
  switch (fuelPolicy) {
    case bookcarsTypes.FuelPolicy.LikeForLike:
      return strings.FUEL_POLICY_LIKE_FOR_LIKE_TOOLTIP

    case bookcarsTypes.FuelPolicy.FreeTank:
      return strings.FUEL_POLICY_FREE_TANK_TOOLTIP

    case bookcarsTypes.FuelPolicy.FullToFull:
      return strings.FUEL_POLICY_FULL_TO_FULL_TOOLTIP

    case bookcarsTypes.FuelPolicy.FullToEmpty:
      return strings.FUEL_POLICY_FULL_TO_EMPTY_TOOLTIP

    default:
      return ''
  }
}

/**
 * Get mileage label.
 *
 * @param {number} mileage
 * @param {string} language
 * @returns {string}
 */
export const getMileage = (mileage: number, language: string) => {
  if (mileage === -1) {
    return strings.UNLIMITED
  }
  return `${bookcarsHelper.formatNumber(mileage, language)} ${strings.MILEAGE_UNIT}`
}

/**
 * Get mileage tooltip.
 *
 * @param {number} mileage
 * @param {string} language
 * @returns {string}
 */
export const getMileageTooltip = (mileage: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (mileage === -1) {
    return `${strings.MILEAGE} ${strings.UNLIMITED.toLocaleLowerCase()}.`
  }
  return `${strings.MILEAGE}${fr ? ' : ' : ': '}${bookcarsHelper.formatNumber(mileage, language)} ${strings.MILEAGE_UNIT}`
}

/**
 * Get additional driver label.
 *
 * @param {number} additionalDriver
 * @param {string} language
 * @returns {string}
 */
export const getAdditionalDriver = (additionalDriver: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (additionalDriver === -1) {
    return `${strings.ADDITIONAL_DRIVER}${fr ? ' : ' : ': '}${strings.UNAVAILABLE}`
  } if (additionalDriver === 0) {
    return `${strings.ADDITIONAL_DRIVER}${fr ? ' : ' : ': '}${strings.INCLUDED}`
  }
  return `${strings.ADDITIONAL_DRIVER}${fr ? ' : ' : ': '}${bookcarsHelper.formatPrice(additionalDriver, commonStrings.CURRENCY, language)}${commonStrings.DAILY}`
}

/**
 * Get full insurance label.
 *
 * @param {number} fullInsurance
 * @param {string} language
 * @returns {string}
 */
export const getFullInsurance = (fullInsurance: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (fullInsurance === -1) {
    return `${strings.FULL_INSURANCE}${fr ? ' : ' : ': '}${strings.UNAVAILABLE}`
  } if (fullInsurance === 0) {
    return `${strings.FULL_INSURANCE}${fr ? ' : ' : ': '}${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${strings.FULL_INSURANCE}${fr ? ' : ' : ': '}${bookcarsHelper.formatPrice(fullInsurance, commonStrings.CURRENCY, language)}${commonStrings.DAILY}`
}

/**
 * Get collision damage waiver label.
 *
 * @param {number} collisionDamageWaiver
 * @param {string} language
 * @returns {string}
 */
export const getCollisionDamageWaiver = (collisionDamageWaiver: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (collisionDamageWaiver === -1) {
    return `${strings.COLLISION_DAMAGE_WAIVER}${fr ? ' : ' : ': '}${strings.UNAVAILABLE}`
  } if (collisionDamageWaiver === 0) {
    return `${strings.COLLISION_DAMAGE_WAIVER}${fr ? ' : ' : ': '}${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${strings.COLLISION_DAMAGE_WAIVER}${fr ? ' : ' : ': '}${bookcarsHelper.formatPrice(collisionDamageWaiver, commonStrings.CURRENCY, language)}${commonStrings.DAILY}`
}

/**
 * Get theft protection label.
 *
 * @param {number} theftProtection
 * @param {string} language
 * @returns {string}
 */
export const getTheftProtection = (theftProtection: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (theftProtection === -1) {
    return `${strings.THEFT_PROTECTION}${fr ? ' : ' : ': '}${strings.UNAVAILABLE}`
  } if (theftProtection === 0) {
    return `${strings.THEFT_PROTECTION}${fr ? ' : ' : ': '}${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${strings.THEFT_PROTECTION}${fr ? ' : ' : ': '}${bookcarsHelper.formatPrice(theftProtection, commonStrings.CURRENCY, language)}${commonStrings.DAILY}`
}

/**
 * Get amendments label.
 *
 * @param {number} amendments
 * @param {string} language
 * @returns {string}
 */
export const getAmendments = (amendments: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (amendments === -1) {
    return `${strings.AMENDMENTS}${fr ? ' : ' : ': '}${strings.UNAVAILABLE}${fr ? 's' : ''}`
  } if (amendments === 0) {
    return `${strings.AMENDMENTS}${fr ? ' : ' : ': '}${strings.INCLUDED}${fr ? 'es' : ''}`
  }
  return `${strings.AMENDMENTS}${fr ? ' : ' : ': '}${bookcarsHelper.formatPrice(amendments, commonStrings.CURRENCY, language)}`
}

/**
 * Get cancellation label.
 *
 * @param {number} cancellation
 * @param {string} language
 * @returns {string}
 */
export const getCancellation = (cancellation: number, language: string) => {
  const fr = bookcarsHelper.isFrench(language)

  if (cancellation === -1) {
    return `${strings.CANCELLATION}${fr ? ' : ' : ': '}${strings.UNAVAILABLE}`
  } if (cancellation === 0) {
    return `${strings.CANCELLATION}${fr ? ' : ' : ': '}${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${strings.CANCELLATION}${fr ? ' : ' : ': '}${bookcarsHelper.formatPrice(cancellation, commonStrings.CURRENCY, language)}`
}

/**
 * Check whether a user is and admin or not.
 *
 * @param {?bookcarsTypes.User} [user]
 * @returns {boolean}
 */
export const admin = (user?: bookcarsTypes.User | null): boolean => (user && user.type === bookcarsTypes.RecordType.Admin) || false

/**
 * Check whether a user is a supplier or not.
 *
 * @param {?bookcarsTypes.User} [user]
 * @returns {boolean}
 */
export const supplier = (user?: bookcarsTypes.User | null): boolean => (user && user.type === bookcarsTypes.RecordType.Supplier) || false

/**
 * Get booking status label.
 *
 * @param {string} status
 * @returns {string}
 */
export const getBookingStatus = (status?: bookcarsTypes.BookingStatus) => {
  switch (status) {
    case bookcarsTypes.BookingStatus.Void:
      return commonStrings.BOOKING_STATUS_VOID

    case bookcarsTypes.BookingStatus.Pending:
      return commonStrings.BOOKING_STATUS_PENDING

    case bookcarsTypes.BookingStatus.Deposit:
      return commonStrings.BOOKING_STATUS_DEPOSIT

    case bookcarsTypes.BookingStatus.Paid:
      return commonStrings.BOOKING_STATUS_PAID

    // Wave 1.3 (S3) — Paid and PaidInFull are one manager-facing state:
    // both mean the rent is fully paid (outstandingBalance == 0). The
    // deposit split is shown separately where it is known (BookingList).
    case bookcarsTypes.BookingStatus.PaidInFull:
      return commonStrings.BOOKING_STATUS_PAID

    case bookcarsTypes.BookingStatus.Reserved:
      return commonStrings.BOOKING_STATUS_RESERVED

    case bookcarsTypes.BookingStatus.Cancelled:
      return commonStrings.BOOKING_STATUS_CANCELLED

    default:
      return ''
  }
}

/**
 * Get booking status background color.
 *
 * @param {string} status
 * @returns {string}
 */
export const getBookingStatusBackgroundColor = (status?: bookcarsTypes.BookingStatus) => {
  switch (status) {
    case bookcarsTypes.BookingStatus.Void:
      return '#D9D9D9'

    case bookcarsTypes.BookingStatus.Pending:
      return '#FBDCC2'

    case bookcarsTypes.BookingStatus.Deposit:
      return '#CDECDA'

    case bookcarsTypes.BookingStatus.Paid:
      return '#D1F9D1'

    case bookcarsTypes.BookingStatus.PaidInFull:
      return '#518018'

    case bookcarsTypes.BookingStatus.Reserved:
      return '#D9E7F4'

    case bookcarsTypes.BookingStatus.Cancelled:
      return '#FBDFDE'

    default:
      return ''
  }
}

/**
 * Get booking status text color.
 *
 * @param {string} status
 * @returns {string}
 */
export const getBookingStatusTextColor = (status?: bookcarsTypes.BookingStatus) => {
  switch (status) {
    case bookcarsTypes.BookingStatus.Void:
      return '#555F67'

    case bookcarsTypes.BookingStatus.Pending:
      return '#A24900'

    case bookcarsTypes.BookingStatus.Deposit:
      return '#267248'

    case bookcarsTypes.BookingStatus.Paid:
      return '#4B7716'

    case bookcarsTypes.BookingStatus.PaidInFull:
      return '#FFFFFF'

    case bookcarsTypes.BookingStatus.Reserved:
      return '#1465AD'

    case bookcarsTypes.BookingStatus.Cancelled:
      return '#C41D19'

    default:
      return ''
  }
}

/**
 * Get all booking statuses.
 *
 * @returns {bookcarsTypes.StatusFilterItem[]}
 */
// Wave 1.3 (S3) — the staff-facing status list is the manager vocabulary
// only: Awaiting payment (Pending) / Deposit paid (Deposit) / Paid
// (Paid + PaidInFull merged) / Cancelled. Void is a system placeholder
// and Reserved is legacy-import only — neither is a staff choice, so
// neither appears here. Callers that send this list to the server must
// expand it with expandBookingStatuses below, or PaidInFull rows would
// vanish from the results.
export const getBookingStatuses = (): bookcarsTypes.StatusFilterItem[] => [
  {
    value: bookcarsTypes.BookingStatus.Pending,
    label: commonStrings.BOOKING_STATUS_PENDING,
  },
  // QA 12 Dec — Reserved (confirmed, rent not yet paid: the pay-later
  // core state) was missing from the filter vocabulary, so those
  // bookings were invisible in the bookings list by default.
  {
    value: bookcarsTypes.BookingStatus.Reserved,
    label: commonStrings.BOOKING_STATUS_RESERVED,
  },
  {
    value: bookcarsTypes.BookingStatus.Deposit,
    label: commonStrings.BOOKING_STATUS_DEPOSIT,
  },
  {
    value: bookcarsTypes.BookingStatus.Paid,
    label: commonStrings.BOOKING_STATUS_PAID,
  },
  {
    value: bookcarsTypes.BookingStatus.Cancelled,
    label: commonStrings.BOOKING_STATUS_CANCELLED,
  },
]

/**
 * Expand a manager-vocabulary status filter to the stored statuses it
 * covers. Wave 1.3 (S3): the UI merges Paid + PaidInFull into one
 * "Paid", but the server still stores PaidInFull rows — a filter for
 * Paid must match both.
 *
 * @param {bookcarsTypes.BookingStatus[]} statuses
 * @returns {bookcarsTypes.BookingStatus[]}
 */
export const expandBookingStatuses = (statuses: bookcarsTypes.BookingStatus[]): bookcarsTypes.BookingStatus[] => {
  const expanded: bookcarsTypes.BookingStatus[] = []
  statuses.forEach((status) => {
    if (!expanded.includes(status)) {
      expanded.push(status)
    }
    if (status === bookcarsTypes.BookingStatus.Paid && !expanded.includes(bookcarsTypes.BookingStatus.PaidInFull)) {
      expanded.push(bookcarsTypes.BookingStatus.PaidInFull)
    }
  })
  return expanded
}

/**
 * Get all user types.
 *
 * @returns {{}}
 */
export const getUserTypes = () => [
  {
    value: bookcarsTypes.UserType.Admin,
    label: commonStrings.RECORD_TYPE_ADMIN
  },
  {
    value: bookcarsTypes.UserType.Supplier,
    label: commonStrings.RECORD_TYPE_SUPPLIER,
  },
  {
    value: bookcarsTypes.UserType.User,
    label: commonStrings.RECORD_TYPE_USER
  },
]

/**
 * Get user type label.
 *
 * @param {string} status
 * @returns {string}
 */
export const getUserType = (status?: bookcarsTypes.UserType) => {
  switch (status) {
    case bookcarsTypes.UserType.Admin:
      return commonStrings.RECORD_TYPE_ADMIN

    case bookcarsTypes.UserType.Supplier:
      return commonStrings.RECORD_TYPE_SUPPLIER

    case bookcarsTypes.UserType.User:
      return commonStrings.RECORD_TYPE_USER

    default:
      return ''
  }
}

/**
 * Get days label.
 *
 * @param {number} days
 * @returns {string}
 */
export const getDays = (days: number) =>
  `${strings.PRICE_DAYS_PART_1} ${days} ${days > 1 ? strings.PRICE_DAYS_PART_2_PLURAL : strings.PRICE_DAYS_PART_2}`

/**
 * Get short days label.
 *
 * @param {number} days
 * @returns {string}
 */
export const getDaysShort = (days: number, language?: string) => {
  if (language === 'ar') {
    return `${days} ${days === 1 ? strings.PRICE_DAYS_PART_2 : strings.PRICE_DAYS_PART_2_PLURAL}`
  }
  return `${days} ${strings.PRICE_DAYS_PART_2}${days > 1 ? 's' : ''}`
}

/**
 * Get cancellation option label.
 *
 * @param {number} cancellation
 * @param {string} language
 * @param {boolean} hidePlus
 * @returns {string}
 */
export const getCancellationOption = (cancellation: number, language: string, hidePlus: boolean) => {
  const fr = bookcarsHelper.isFrench(language)

  if (cancellation === -1) {
    return strings.UNAVAILABLE
  } if (cancellation === 0) {
    return `${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${hidePlus ? '' : '+ '}${bookcarsHelper.formatPrice(cancellation, commonStrings.CURRENCY, language)}`
}

/**
 * Get amendments option label.
 *
 * @param {number} amendments
 * @param {string} language
 * @param {boolean} hidePlus
 * @returns {string}
 */
export const getAmendmentsOption = (amendments: number, language: string, hidePlus: boolean) => {
  const fr = bookcarsHelper.isFrench(language)

  if (amendments === -1) {
    return `${strings.UNAVAILABLE}${fr ? 's' : ''}`
  } if (amendments === 0) {
    return `${strings.INCLUDED}${fr ? 'es' : ''}`
  }
  return `${hidePlus ? '' : '+ '}${bookcarsHelper.formatPrice(amendments, commonStrings.CURRENCY, language)}`
}

/**
 * Get collision damage waiver option label.
 *
 * @param {number} collisionDamageWaiver
 * @param {number} days
 * @param {string} language
 * @param {boolean} hidePlus
 * @returns {string}
 */
export const getCollisionDamageWaiverOption = (collisionDamageWaiver: number, days: number, language: string, hidePlus: boolean) => {
  const fr = bookcarsHelper.isFrench(language)

  if (collisionDamageWaiver === -1) {
    return strings.UNAVAILABLE
  } if (collisionDamageWaiver === 0) {
    return `${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${hidePlus ? '' : '+ '}${bookcarsHelper.formatPrice(collisionDamageWaiver * days, commonStrings.CURRENCY, language)} (${bookcarsHelper.formatPrice(collisionDamageWaiver, commonStrings.CURRENCY, language)}${commonStrings.DAILY})`
}

/**
 * Get theft protection option label.
 *
 * @param {number} theftProtection
 * @param {number} days
 * @param {string} language
 * @param {boolean} hidePlus
 * @returns {string}
 */
export const getTheftProtectionOption = (theftProtection: number, days: number, language: string, hidePlus: boolean) => {
  const fr = bookcarsHelper.isFrench(language)

  if (theftProtection === -1) {
    return strings.UNAVAILABLE
  } if (theftProtection === 0) {
    return `${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${hidePlus ? '' : '+ '}${bookcarsHelper.formatPrice(theftProtection * days, commonStrings.CURRENCY, language)} (${bookcarsHelper.formatPrice(theftProtection, commonStrings.CURRENCY, language)}${commonStrings.DAILY})`
}

/**
 * Get full insurance option label.
 *
 * @param {number} fullInsurance
 * @param {number} days
 * @param {string} language
 * @param {boolean} hidePlus
 * @returns {string}
 */
export const getFullInsuranceOption = (fullInsurance: number, days: number, language: string, hidePlus: boolean) => {
  const fr = bookcarsHelper.isFrench(language)

  if (fullInsurance === -1) {
    return strings.UNAVAILABLE
  } if (fullInsurance === 0) {
    return `${strings.INCLUDED}${fr ? 'e' : ''}`
  }
  return `${hidePlus ? '' : '+ '}${bookcarsHelper.formatPrice(fullInsurance * days, commonStrings.CURRENCY, language)} (${bookcarsHelper.formatPrice(fullInsurance, commonStrings.CURRENCY, language)}${commonStrings.DAILY})`
}

/**
 * Get additional driver option label.
 *
 * @param {number} additionalDriver
 * @param {number} days
 * @param {string} language
 * @param {boolean} hidePlus
 * @returns {string}
 */
export const getAdditionalDriverOption = (additionalDriver: number, days: number, language: string, hidePlus: boolean) => {
  if (additionalDriver === -1) {
    return strings.UNAVAILABLE
  } if (additionalDriver === 0) {
    return strings.INCLUDED
  }
  return `${hidePlus ? '' : '+ '}${bookcarsHelper.formatPrice(additionalDriver * days, commonStrings.CURRENCY, language)} (${bookcarsHelper.formatPrice(additionalDriver, commonStrings.CURRENCY, language)}${commonStrings.DAILY})`
}

/**
 * Get birthdate error message.
 *
 * @param {number} minimumAge
 * @returns {string}
 */
export const getBirthDateError = (minimumAge: number) =>
  `${commonStrings.BIRTH_DATE_NOT_VALID_PART1} ${minimumAge} ${commonStrings.BIRTH_DATE_NOT_VALID_PART2}`

/**
 * Check whether a car option is available or not.
 *
 * @param {(bookcarsTypes.Car | undefined)} car
 * @param {string} option
 * @returns {boolean}
 */
export const carOptionAvailable = (car: bookcarsTypes.Car | undefined, option: string) =>
  car && option in car && (car[option] as number) > -1

/**
 * Validate URL string.
 *
 * @param {string} url
 * @returns {boolean}
 */
export const isValidURL = (url: string) => isURL(url, { protocols: ['http', 'https'] })

/**
 * Download URI.
 *
 * @param {string} uri
 * @param {string} [name='']
 */
export const downloadURI = (uri: string, name: string = '') => {
  const link = document.createElement('a')
  // If you don't know the name or want to use
  // the webserver default set name = ''
  link.setAttribute('download', name)
  link.setAttribute('target', '_blank')
  link.href = uri
  document.body.appendChild(link)
  link.click()
  link.remove()
}

/**
 * Open a private document (car/client/license) in a new tab.
 * A plain <a> navigation sends no Origin header, so the API cannot
 * recognise the admin session cookie and answers 403 - the eye button
 * looked dead. Fetch the file with credentials (Origin is sent), then
 * open the blob. The tab is opened synchronously so popup blockers
 * allow it.
 */
export const openAuthenticatedDocument = async (uri: string): Promise<void> => {
  const tab = window.open('', '_blank')
  try {
    const res = await fetch(uri, { credentials: 'include' })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    if (tab) {
      tab.location.href = url
    } else {
      downloadURI(url)
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (err) {
    if (tab) {
      tab.close()
    }
    error(err)
  }
}

/**
 * Get car range label.
 *
 * @param {string} range
 * @returns {string}
 */
export const getCarRange = (range: bookcarsTypes.CarRange) => {
  switch (range) {
    case bookcarsTypes.CarRange.Mini:
      return strings.CAR_RANGE_MINI

    case bookcarsTypes.CarRange.Midi:
      return strings.CAR_RANGE_MIDI

    case bookcarsTypes.CarRange.Maxi:
      return strings.CAR_RANGE_MAXI

    case bookcarsTypes.CarRange.Scooter:
      return strings.CAR_RANGE_SCOOTER

    case bookcarsTypes.CarRange.Bus:
      return strings.CAR_RANGE_BUS

    case bookcarsTypes.CarRange.Truck:
      return strings.CAR_RANGE_TRUCK

    case bookcarsTypes.CarRange.Caravan:
      return strings.CAR_RANGE_CARAVAN

    default:
      return ''
  }
}

/**
 * Verify reCAPTCHA token.
 *
 * @async
 * @param {string} token
 * @returns {Promise<boolean>}
 */
export const verifyReCaptcha = async (token: string): Promise<boolean> => {
  try {
    const ip = await UserService.getIP()
    const status = await UserService.verifyRecaptcha(token, ip)
    const valid = status === 200
    return valid
  } catch (err) {
    error(err)
    return false
  }
}
