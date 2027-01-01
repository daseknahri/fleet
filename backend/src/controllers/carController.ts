import { sendCaughtError } from '../utils/httpError'
import asyncFs from 'node:fs/promises'
import path from 'node:path'
import { nanoid } from 'nanoid'
import escapeStringRegexp from 'escape-string-regexp'
import mongoose, { HydratedDocument } from 'mongoose'
import { Request, Response } from 'express'
import * as nodemailer from 'nodemailer'
import type { SendMailOptions } from 'nodemailer'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import DateBlock from '../models/DateBlock'
import Car from '../models/Car'
import { tDefault, tFor } from '../lang/i18n'
import * as env from '../config/env.config'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import { sendApiError, tForRequest } from '../utils/apiError'
import { strictPage, strictSize } from '../utils/pagination'
import { canDeleteOwnedTempFile } from '../utils/authorization'
import { contentMatchesExtension } from '../utils/fileContent'
import { BOOKING_RESERVATION_STATUSES, lateReturnBookingOrExpr, reservationStatusOr, reservationStatusOrExpr, validateBookingWindow } from '../utils/bookingReservationHelper'
import { deriveFleetStatus, emptyFleetStatusCounts, fleetStatusForList, isFleetStatus } from '../utils/fleetStatus'
import { isAllEnumValuesSelected } from '../utils/moneyTruth'
import { buildCarListBaseConditions, buildTrashedCarListConditions, normalizeCarListRow } from '../utils/fleetVisibility'
import { AgencyPermission, agencySupplierId, hasAgencyPermission, locationScope, logAdminCrossAgencyAccess, logAdminResourceAccess } from '../utils/agencyAuthorization'
import * as bookcarsHelper from ':bookcars-helper'
import { defaultDeposit } from '../utils/depositDefaults'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import DateBasedPrice from '../models/DateBasedPrice'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import User from '../models/User'
import Notification from '../models/Notification'
import { incrementNotificationCounter } from '../utils/reminderNotify'
import * as mailHelper from '../utils/mailHelper'
import { emailParagraphAttrs, escapeHtml } from '../utils/emailHtml'
import Location from '../models/Location'
import { applyRestore, applyTrash, isValidTrashReason, liveBookingTrashFilter, persistRestore, persistTrash, trashedMessage } from '../utils/trash'
import { isTestName } from '../utils/seedGuard'
import { isSupplierFullyHidden, maskSupplierIdentity } from '../utils/publicSupplier'
import MaintenanceExpense from '../models/MaintenanceExpense'
import { getFinancingPaidByCar } from '../utils/financingPaid'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import Reminder from '../models/Reminder'
import Rating from '../models/Rating'
import Quote from '../models/Quote'
import RecurringObligation from '../models/RecurringObligation'
import { resolveStoredFilePath } from '../utils/storedFile'
import { generateCarImageDerivatives, removeCarImageFiles } from '../utils/carImageDerivatives'
import { syncCarPaperObligations } from '../utils/carPaperObligations'
import { publicCarRow, stripPolicyFranchiseGps } from '../utils/carPublicRow'
import { applyCarPhotoSlotUpload, isCarPhotoSlot, removeCarPhotoSlotFile } from '../utils/carPhotoSlots'

const canManageAgency = (user: { _id: mongoose.Types.ObjectId | string, type?: bookcarsTypes.UserType } | undefined, supplierId: string) =>
  !!user && (user.type === bookcarsTypes.UserType.Admin || (user.type === bookcarsTypes.UserType.Supplier && user._id.toString() === supplierId))

/**
 * 26 Dec 2026 audit: credit terms + paper amounts are
 * Owner/Manager only, enforced server-side. Everyone else
 * (public, counter, mechanic, accountant) gets the car without
 * financing / paper amounts, and their saves cannot change them.
 */
export const canSeeCarCredit = (req: Request): boolean => (
  req.user?.type === bookcarsTypes.UserType.Admin
  || req.user?.type === bookcarsTypes.UserType.Supplier
  || hasAgencyPermission(req.agency, AgencyPermission.ManageExpenseCategories)
)
const stripCarCredit = (car: Record<string, unknown>) => {
  delete car.financing
  delete car.financingPaidAmount
  delete car.insuranceAmount
  delete car.vignetteAmount
  delete car.technicalInspectionAmount
  delete car.gpsAmount
}


// GA-PAR-15: these car-create validators/normalisers are exported so the
// Excel importer creates cars through the SAME rules (no forked copy).
export const validateLocationsForSupplier = async (locations: string[], supplierId: string) => {
  if (!Array.isArray(locations) || locations.length === 0 || locations.some((location) => !mongoose.isValidObjectId(location))) {
    return false
  }

  const uniqueLocations = [...new Set(locations)]
  const records = await Location.find({ _id: { $in: uniqueLocations } }).select('supplier').lean()
  return records.length === uniqueLocations.length
    && records.every((location) => !location.supplier || location.supplier.toString() === supplierId)
}

// GA-PAR-08: field-level validation + normalisation for the financing
// block and the document expiry dates. Deliberately NO cross-field
// business rules (no remaining <= purchasePrice, no due-date ordering):
// only per-field shape — amounts are finite numbers >= 0, dates parse,
// the financing type is in its enum, lender is a string, autoDebit a
// boolean. null / '' means "clear" and is valid everywhere. Anything
// else malformed is rejected with a 400 naming the field, before any
// persistence; the schema's own enum/min/Date validators stay as the
// second line of defence (the PAR-06 tank-capacity precedent).
const FINANCING_AMOUNT_FIELDS = ['purchasePrice', 'instalmentAmount', 'downPayment', 'durationMonths', 'remainingAmount'] as const
const FINANCING_DATE_FIELDS = ['firstDueDate', 'nextDueDate'] as const
const CAR_DOCUMENT_DATE_FIELDS = ['insuranceExpiryDate', 'technicalInspectionExpiryDate', 'vignetteExpiryDate', 'gpsExpiryDate', 'otherDocumentExpiryDate'] as const
// Adjusted C: paper amounts on the car (amount + expiry sync the
// yearly recurrent obligation for that paper).
const CAR_PAPER_AMOUNT_FIELDS = ['insuranceAmount', 'vignetteAmount', 'technicalInspectionAmount', 'gpsAmount'] as const

const isClearValue = (value: unknown) => value === undefined || value === null || value === ''

const isValidDateValue = (value: unknown) => {
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime())
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return !Number.isNaN(new Date(value).getTime())
  }
  return false
}

export const invalidFinancingOrDocumentField = (payload: {
  financing?: unknown
  insuranceExpiryDate?: unknown
  technicalInspectionExpiryDate?: unknown
  vignetteExpiryDate?: unknown
  gpsExpiryDate?: unknown
  otherDocumentExpiryDate?: unknown
  insuranceAmount?: unknown
  vignetteAmount?: unknown
  technicalInspectionAmount?: unknown
  gpsAmount?: unknown
}): string | null => {
  for (const field of CAR_DOCUMENT_DATE_FIELDS) {
    const value = payload[field]
    if (!isClearValue(value) && !isValidDateValue(value)) {
      return field
    }
  }
  for (const field of CAR_PAPER_AMOUNT_FIELDS) {
    const value = payload[field]
    if (isClearValue(value)) {
      continue
    }
    if (typeof value === 'boolean' || typeof value === 'object') {
      return field
    }
    const amount = Number(value)
    if (!Number.isFinite(amount) || amount < 0 || exceedsMoneyCeiling(amount, env.BASE_CURRENCY)) {
      return field
    }
  }
  const { financing } = payload
  if (isClearValue(financing)) {
    return null
  }
  if (typeof financing !== 'object' || Array.isArray(financing)) {
    return 'financing'
  }
  const block = financing as Record<string, unknown>
  if (!isClearValue(block.type) && !(Object.values(bookcarsTypes.CarFinancingType) as string[]).includes(block.type as string)) {
    return 'financing.type'
  }
  for (const field of FINANCING_AMOUNT_FIELDS) {
    const value = block[field]
    if (isClearValue(value)) {
      continue
    }
    if (typeof value === 'boolean' || typeof value === 'object') {
      return `financing.${field}`
    }
    const amount = Number(value)
    if (!Number.isFinite(amount) || amount < 0 || (field !== 'durationMonths' && exceedsMoneyCeiling(amount, env.BASE_CURRENCY))) {
      return `financing.${field}`
    }
    if (field === 'durationMonths' && !Number.isInteger(amount)) {
      return `financing.${field}`
    }
  }
  if (!isClearValue(block.lender) && typeof block.lender !== 'string') {
    return 'financing.lender'
  }
  for (const field of FINANCING_DATE_FIELDS) {
    const value = block[field]
    if (!isClearValue(value) && !isValidDateValue(value)) {
      return `financing.${field}`
    }
  }
  if (!isClearValue(block.autoDebit) && typeof block.autoDebit !== 'boolean') {
    return 'financing.autoDebit'
  }
  return null
}

// Returns undefined when nothing should be stored (absent, null, or a
// block whose every field is cleared); otherwise an object holding only
// the set fields, with numbers and dates normalised.
export const normalizeFinancing = (financing: bookcarsTypes.CarFinancingPayload | null | undefined): bookcarsTypes.CarFinancing | undefined => {
  if (!financing) {
    return undefined
  }
  const normalized: bookcarsTypes.CarFinancing = {}
  if (!isClearValue(financing.type)) {
    normalized.type = financing.type as bookcarsTypes.CarFinancingType
  }
  for (const field of FINANCING_AMOUNT_FIELDS) {
    const value = financing[field]
    if (!isClearValue(value)) {
      normalized[field] = Number(value)
    }
  }
  if (!isClearValue(financing.lender)) {
    normalized.lender = financing.lender as string
  }
  for (const field of FINANCING_DATE_FIELDS) {
    const value = financing[field]
    if (!isClearValue(value)) {
      normalized[field] = new Date(value as string)
    }
  }
  if (!isClearValue(financing.autoDebit)) {
    normalized.autoDebit = financing.autoDebit as boolean
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

export const normalizeDocumentDate = (value: Date | string | null | undefined): Date | undefined => (isClearValue(value) ? undefined : new Date(value as string))

// 21 Dec 2026 - car-level expiry and filed-document expiry are one
// fact for the known kinds. Updating the car date syncs filed docs
// of that kind; uploading a renewed doc updates the car date. This
// stops an old vignette file blocking after renewal (and vice versa).
export const CAR_DOCUMENT_KIND_FIELDS: Record<string, 'insuranceExpiryDate' | 'technicalInspectionExpiryDate' | 'vignetteExpiryDate' | 'gpsExpiryDate' | 'otherDocumentExpiryDate'> = {
  [bookcarsTypes.CarDocumentKind.Insurance]: 'insuranceExpiryDate',
  [bookcarsTypes.CarDocumentKind.TechnicalInspection]: 'technicalInspectionExpiryDate',
  [bookcarsTypes.CarDocumentKind.Vignette]: 'vignetteExpiryDate',
  [bookcarsTypes.CarDocumentKind.Gps]: 'gpsExpiryDate',
  [bookcarsTypes.CarDocumentKind.Other]: 'otherDocumentExpiryDate',
}

// Adjusted C: paper kind -> its amount field on the car, so a manual
// file replace in car detail may carry the new amount with it.
export const CAR_DOCUMENT_KIND_AMOUNT_FIELDS: Record<string, 'insuranceAmount' | 'vignetteAmount' | 'technicalInspectionAmount' | 'gpsAmount'> = {
  [bookcarsTypes.CarDocumentKind.Insurance]: 'insuranceAmount',
  [bookcarsTypes.CarDocumentKind.TechnicalInspection]: 'technicalInspectionAmount',
  [bookcarsTypes.CarDocumentKind.Vignette]: 'vignetteAmount',
  [bookcarsTypes.CarDocumentKind.Gps]: 'gpsAmount',
}

// Scorecard #17: garage block validation + normalisation, following the
// GA-PAR-08 financing discipline — per-field shape only, plus the one
// cross-field rule the scorecard states: expectedBack >= since when both
// are set. null / '' means "clear" and is valid everywhere. A
// whitespace-only name counts as cleared, not as a name. Anything else
// malformed is rejected with a 400 naming the field, before any
// persistence; the schema's own maxlength/Date validators stay as the
// second line of defence.
const GARAGE_NAME_MAX_LENGTH = 200

export const invalidGarageField = (payload: {
  garage?: unknown
}): string | null => {
  const { garage } = payload
  if (isClearValue(garage)) {
    return null
  }
  if (typeof garage !== 'object' || Array.isArray(garage)) {
    return 'garage'
  }
  const block = garage as Record<string, unknown>
  if (!isClearValue(block.garageName)) {
    if (typeof block.garageName !== 'string' || block.garageName.trim().length > GARAGE_NAME_MAX_LENGTH) {
      return 'garage.garageName'
    }
  }
  for (const field of ['since', 'expectedBack'] as const) {
    const value = block[field]
    if (!isClearValue(value) && !isValidDateValue(value)) {
      return `garage.${field}`
    }
  }
  const since = isClearValue(block.since) ? undefined : new Date(block.since as string)
  const expectedBack = isClearValue(block.expectedBack) ? undefined : new Date(block.expectedBack as string)
  if (since && expectedBack && expectedBack < since) {
    return 'garage.expectedBack'
  }
  return null
}

// Returns undefined when nothing should be stored (absent, null, or a
// block whose every field is cleared); otherwise an object holding only
// the set fields, name trimmed, dates normalised.
export const normalizeGarage = (garage: bookcarsTypes.CarGaragePayload | null | undefined): bookcarsTypes.CarGarage | undefined => {
  if (!garage) {
    return undefined
  }
  const normalized: bookcarsTypes.CarGarage = {}
  if (!isClearValue(garage.garageName) && typeof garage.garageName === 'string' && garage.garageName.trim().length > 0) {
    normalized.garageName = garage.garageName.trim()
  }
  if (!isClearValue(garage.since)) {
    normalized.since = new Date(garage.since as string)
  }
  if (!isClearValue(garage.expectedBack)) {
    normalized.expectedBack = new Date(garage.expectedBack as string)
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

// Scorecard #17: the expectedBack >= since rule is checked on the MERGED
// block in update — a payload that sets only expectedBack must still
// respect the stored since (and vice versa). Returns true when the merged
// pair violates the rule.
export const mergedGarageDateOrderInvalid = (
  stored: bookcarsTypes.CarGarage | undefined,
  patch: bookcarsTypes.CarGaragePayload | null | undefined,
): boolean => {
  if (!patch || typeof patch !== 'object') {
    return false
  }
  const since = patch.since !== undefined
    ? (isClearValue(patch.since) ? undefined : new Date(patch.since as string))
    : stored?.since
  const expectedBack = patch.expectedBack !== undefined
    ? (isClearValue(patch.expectedBack) ? undefined : new Date(patch.expectedBack as string))
    : stored?.expectedBack
  return !!since && !!expectedBack && expectedBack < since
}

// Scorecard #18: service-state validation + normalisation, following
// the GA-PAR-08 financing / #17 garage discipline — per-field shape
// only, plus the one cross-field rule the scorecard states: next >=
// last per pair (oil, filter) when both are set. null / '' means
// "clear" and is valid everywhere. Anything else malformed is rejected
// with a 400 naming the field, before any persistence; the schema's
// own min: 0 validators stay as the second line of defence.
const SERVICE_KM_FIELDS = ['lastOilChangeKm', 'lastFilterChangeKm', 'nextOilChangeKm', 'nextFilterChangeKm'] as const

export const invalidServiceField = (payload: {
  service?: unknown
}): string | null => {
  const { service } = payload
  if (isClearValue(service)) {
    return null
  }
  if (typeof service !== 'object' || Array.isArray(service)) {
    return 'service'
  }
  const block = service as Record<string, unknown>
  for (const field of SERVICE_KM_FIELDS) {
    const value = block[field]
    if (isClearValue(value)) {
      continue
    }
    if (typeof value === 'boolean' || typeof value === 'object') {
      return `service.${field}`
    }
    const km = Number(value)
    if (!Number.isFinite(km) || km < 0) {
      return `service.${field}`
    }
  }
  const lastOil = isClearValue(block.lastOilChangeKm) ? undefined : Number(block.lastOilChangeKm)
  const nextOil = isClearValue(block.nextOilChangeKm) ? undefined : Number(block.nextOilChangeKm)
  if (lastOil !== undefined && nextOil !== undefined && nextOil < lastOil) {
    return 'service.nextOilChangeKm'
  }
  const lastFilter = isClearValue(block.lastFilterChangeKm) ? undefined : Number(block.lastFilterChangeKm)
  const nextFilter = isClearValue(block.nextFilterChangeKm) ? undefined : Number(block.nextFilterChangeKm)
  if (lastFilter !== undefined && nextFilter !== undefined && nextFilter < lastFilter) {
    return 'service.nextFilterChangeKm'
  }
  return null
}

// Returns undefined when nothing should be stored (absent, null, or a
// block whose every field is cleared); otherwise an object holding only
// the set fields, normalised to numbers.
export const normalizeService = (service: bookcarsTypes.CarServicePayload | null | undefined): bookcarsTypes.CarService | undefined => {
  if (!service) {
    return undefined
  }
  const normalized: bookcarsTypes.CarService = {}
  for (const field of SERVICE_KM_FIELDS) {
    const value = service[field]
    if (!isClearValue(value)) {
      normalized[field] = Number(value)
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

// Scorecard #18: the next >= last rule is checked on the MERGED block
// in update — a payload that sets only nextOilChangeKm must still
// respect the stored lastOilChangeKm (and vice versa), per pair.
// Returns the offending next field, or null when the merged block is
// valid.
export const mergedServiceKmOrderInvalid = (
  stored: bookcarsTypes.CarService | undefined,
  patch: bookcarsTypes.CarServicePayload | null | undefined,
): string | null => {
  if (!patch || typeof patch !== 'object') {
    return null
  }
  for (const [lastField, nextField] of [['lastOilChangeKm', 'nextOilChangeKm'], ['lastFilterChangeKm', 'nextFilterChangeKm']] as const) {
    const last = patch[lastField] !== undefined
      ? (isClearValue(patch[lastField]) ? undefined : Number(patch[lastField]))
      : stored?.[lastField]
    const next = patch[nextField] !== undefined
      ? (isClearValue(patch[nextField]) ? undefined : Number(patch[nextField]))
      : stored?.[nextField]
    if (last !== undefined && next !== undefined && next < last) {
      return `service.${nextField}`
    }
  }
  return null
}

const validDateBasedPrices = (dateBasedPrices: bookcarsTypes.DateBasedPrice[] | undefined) =>
  (Array.isArray(dateBasedPrices) ? dateBasedPrices : []).filter((dbp) => {
    const start = new Date(dbp?.startDate || '')
    const end = new Date(dbp?.endDate || '')
    const daily = Number(dbp?.dailyPrice)
    return Number.isFinite(start.getTime()) && Number.isFinite(end.getTime())
      && end >= start && Number.isFinite(daily) && daily > 0
  })

// F5a (W2-01/W2-02): license-plate rules, enforced server-side in
// create/update. The plate is the fleet identifier: it is required,
// stored trimmed, and unique per agency among live cars — the same
// scoping the Excel importer (importWorkbook.ts) and restoreCar
// already use. Per-agency, not global: the same plate already exists
// under different agencies in the local dev data (test leftovers),
// and multi-agency is a gated decision (#48). The unique index on
// Car backs the explicit check below against races; E11000 is mapped
// to 409 in both handlers' catch blocks.
const normalizeLicensePlate = (licensePlate: unknown): string | null => {
  if (typeof licensePlate !== 'string') {
    return null
  }
  const plate = licensePlate.trim()
  return plate.length > 0 ? plate : null
}

// Returns the live car of this agency using the plate, or null.
// Exact match on the trimmed plate — the same rule as
// validateLicensePlate / restoreCar. (The unique index additionally
// carries a strength-2 collation, so a case-variant duplicate that
// slips past this check still fails at save with E11000 → 409.)
const findLiveCarByPlate = async (licensePlate: string, supplierId: string, excludeCarId?: string) => {
  const filter: Record<string, unknown> = {
    supplier: new mongoose.Types.ObjectId(supplierId),
    licensePlate,
    deletedAt: null,
  }
  if (excludeCarId) {
    filter._id = { $ne: new mongoose.Types.ObjectId(excludeCarId) }
  }
  return Car.findOne(filter).select('_id').lean()
}

// True when err is a duplicate-key error from the license-plate unique
// index. The plate index is the only unique index on Car besides _id;
// when the driver reports which key failed, require it to be the plate.
const isDuplicatePlateError = (err: unknown): boolean => {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false
  }
  const { code, keyPattern } = err as { code?: number, keyPattern?: Record<string, unknown> }
  if (code !== 11000) {
    return false
  }
  return !keyPattern || 'licensePlate' in keyPattern
}

// F5a (W2-03): seasonal-price row validation. A row is either entirely
// blank (all three fields empty/missing — the admin editor's unfinished
// draft row, ignored as before) or fully valid (parseable dates,
// end >= start, dailyPrice a finite number > 0). Anything in between is
// rejected with a 400 naming the row and field, BEFORE any row is saved
// or deleted — an invalid edit to a stored row must never silently
// delete that row (the old validDateBasedPrices filter did exactly that
// on update). On update, an entirely-blank row that still carries an
// _id is also rejected: blanking a stored row is not a delete request
// (the form removes a row by omitting it from the payload, which keeps
// working). Returns the offending field path
// (e.g. `dateBasedPrices[1].dailyPrice`) or null when every row is
// acceptable. Exported for reuse (same pattern as the financing /
// garage / service validators above). Overlap and ownership checks are
// P1 (W2-10/W2-11, F5b) and deliberately not done here.
export const invalidDateBasedPriceField = (dateBasedPrices: unknown, isUpdate = false): string | null => {
  if (dateBasedPrices === undefined || dateBasedPrices === null) {
    return null
  }
  if (!Array.isArray(dateBasedPrices)) {
    return 'dateBasedPrices'
  }
  for (let i = 0; i < dateBasedPrices.length; i += 1) {
    const row = dateBasedPrices[i] as Record<string, unknown> | null | undefined
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return `dateBasedPrices[${i}]`
    }
    const startEmpty = isClearValue(row.startDate)
    const endEmpty = isClearValue(row.endDate)
    const priceEmpty = isClearValue(row.dailyPrice)
    if (startEmpty && endEmpty && priceEmpty) {
      // Entirely-blank row: a draft row on create (ignored), but on
      // update a stored row blanked out — rejecting protects it.
      if (isUpdate && !isClearValue(row._id)) {
        return `dateBasedPrices[${i}]`
      }
      continue
    }
    if (startEmpty || !isValidDateValue(row.startDate)) {
      return `dateBasedPrices[${i}].startDate`
    }
    if (endEmpty || !isValidDateValue(row.endDate)) {
      return `dateBasedPrices[${i}].endDate`
    }
    const start = new Date(row.startDate as string | number | Date)
    const end = new Date(row.endDate as string | number | Date)
    if (end < start) {
      return `dateBasedPrices[${i}].endDate`
    }
    if (priceEmpty || typeof row.dailyPrice === 'boolean' || typeof row.dailyPrice === 'object') {
      return `dateBasedPrices[${i}].dailyPrice`
    }
    const daily = Number(row.dailyPrice)
    if (!Number.isFinite(daily) || daily <= 0) {
      return `dateBasedPrices[${i}].dailyPrice`
    }
  }
  return null
}

// F5b (W2-09): price sanity. The schema carries no `min: 0` on the price
// fields on purpose (a schema minimum would make ANY later save() of a
// legacy negative-price car fail, including unrelated paths — the same
// reason F5a kept the plate out of the schema as `required`). The
// guarantee lives at the create/update boundary instead: every price /
// deposit value present in the payload must be a finite number >= 0,
// and every discounted tier must not exceed its base tier. Missing
// values are NOT flagged here — the schema's `required` (dailyPrice,
// deposit) still answers those. Returns the offending field path
// (e.g. `discountedDailyPrice`) or null. Exported for reuse by the
// importer if its columns ever gain discounted tiers.
export const invalidPriceField = (payload: Record<string, unknown>): string | null => {
  const PRICE_FIELDS = [
    'dailyPrice', 'discountedDailyPrice',
    'hourlyPrice', 'discountedHourlyPrice',
    'biWeeklyPrice', 'discountedBiWeeklyPrice',
    'weeklyPrice', 'discountedWeeklyPrice',
    'monthlyPrice', 'discountedMonthlyPrice',
    'deposit',
  ] as const
  const DISCOUNTED_BASE_PAIRS: [string, string][] = [
    ['discountedDailyPrice', 'dailyPrice'],
    ['discountedHourlyPrice', 'hourlyPrice'],
    ['discountedBiWeeklyPrice', 'biWeeklyPrice'],
    ['discountedWeeklyPrice', 'weeklyPrice'],
    ['discountedMonthlyPrice', 'monthlyPrice'],
  ]
  const asPrice = (value: unknown): number | null => {
    if (value === undefined || value === null) {
      return null
    }
    if (typeof value === 'boolean' || typeof value === 'object') {
      return Number.NaN
    }
    if (typeof value === 'string' && value.trim() === '') {
      return Number.NaN
    }
    return Number(value)
  }
  for (const field of PRICE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(payload, field)) {
      continue
    }
    const price = asPrice(payload[field])
    if (price === null) {
      continue
    }
    if (!Number.isFinite(price) || price < 0 || exceedsMoneyCeiling(price, env.BASE_CURRENCY)) {
      return field
    }
  }
  for (const [discounted, base] of DISCOUNTED_BASE_PAIRS) {
    const discountedPrice = asPrice(payload[discounted])
    const basePrice = asPrice(payload[base])
    if (discountedPrice === null || basePrice === null) {
      continue
    }
    if (Number.isFinite(discountedPrice) && Number.isFinite(basePrice) && discountedPrice > basePrice) {
      return discounted
    }
  }
  return null
}

// F5b (W2-10): seasonal-price SET rules, checked after the per-row
// validation (invalidDateBasedPriceField) has already rejected malformed
// rows, so the rows seen here are all valid. Two rules:
//  - empty set: with the flag on, at least one valid row must exist
//    (a flag with zero rows previously saved silently);
//  - overlap: no two valid ranges may overlap (a later range starting
//    on or before the previous range's end is rejected, naming the
//    later row's startDate).
// `requireNonEmpty` is true exactly when the flag is on: with the flag
// off the rows are ignored entirely on create (F5a test 11 locks that
// in), so there is nothing to check. Returns the offending field path
// (e.g. `dateBasedPrices` or `dateBasedPrices[1].startDate`) or null.
export const invalidSeasonalPriceSetField = (
  dateBasedPrices: unknown,
  requireNonEmpty: boolean,
): string | null => {
  const validRows = validDateBasedPrices(dateBasedPrices as bookcarsTypes.DateBasedPrice[] | undefined)
  if (requireNonEmpty && validRows.length === 0) {
    return 'dateBasedPrices'
  }
  const indexed = validRows
    .map((row, filteredIndex) => {
      const originalIndex = (dateBasedPrices as bookcarsTypes.DateBasedPrice[]).findIndex((r) => r === row)
      return {
        index: originalIndex === -1 ? filteredIndex : originalIndex,
        start: new Date(row.startDate as string | number | Date).getTime(),
        end: new Date(row.endDate as string | number | Date).getTime(),
      }
    })
    .sort((a, b) => a.start - b.start)
  for (let i = 1; i < indexed.length; i += 1) {
    if (indexed[i].start <= indexed[i - 1].end) {
      return `dateBasedPrices[${indexed[i].index}].startDate`
    }
  }
  return null
}

// F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance
// policy shape. Per-field only: make/model/insurance strings are
// trimmed strings (a whitespace-only value is rejected, maxlengths match
// the schema); year is an integer 1900..(current year + 1); odometerKm
// is a finite number >= 0 (same rule as the inspection odometer —
// min: 0, no integer requirement). null / '' means "clear" and is
// valid everywhere. Returns the offending field path or null.
export const invalidCarIdentityField = (payload: Record<string, unknown>): string | null => {
  const STRING_FIELDS: [string, number][] = [
    ['make', 100],
    ['model', 100],
    ['insuranceProvider', 200],
    ['insurancePolicyNumber', 100],
  ]
  for (const [field, max] of STRING_FIELDS) {
    const value = payload[field]
    if (isClearValue(value)) {
      continue
    }
    if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max) {
      return field
    }
  }
  const year = payload.year
  if (!isClearValue(year)) {
    if (typeof year === 'boolean' || typeof year === 'object') {
      return 'year'
    }
    const yearNumber = Number(year)
    if (!Number.isFinite(yearNumber) || !Number.isInteger(yearNumber) || yearNumber < 1900 || yearNumber > new Date().getFullYear() + 1) {
      return 'year'
    }
  }
  const odometerKm = payload.odometerKm
  if (!isClearValue(odometerKm)) {
    if (typeof odometerKm === 'boolean' || typeof odometerKm === 'object') {
      return 'odometerKm'
    }
    const odometerNumber = Number(odometerKm)
    if (!Number.isFinite(odometerNumber) || odometerNumber < 0) {
      return 'odometerKm'
    }
  }
  return null
}

// F5b (W2-14): gallery cap — additional photos beyond the cover image.
const CAR_GALLERY_MAX_IMAGES = 8

// F5b (W2-08): `available: true` and `maintenance` / `stopped` are a
// contradictory combination — the car would read as bookable while the
// operator state says it is not. The combination is rejected (400)
// instead of silently auto-clearing `available`: clearing would hide
// the operator's intent, and the form already carries both controls.
// The caller passes the MERGED values (payload value when present,
// stored value otherwise) so a status-only edit cannot smuggle the
// contradiction in either. Returns 'available' or null.
export const invalidAvailableStatusField = (
  available: unknown,
  operationalStatus: unknown,
): string | null => {
  if (
    available === true
    && (operationalStatus === bookcarsTypes.CarOperationalStatus.Maintenance
      || operationalStatus === bookcarsTypes.CarOperationalStatus.Stopped)
  ) {
    return 'available'
  }
  return null
}
/**
 * Create a Car.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const create = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.CreateCarPayload } = req

  // F5b (F5a QA observation a): seasonal rows are saved BEFORE the car
  // itself, so a save failure must not leave them orphaned. The ids are
  // tracked here (outside the try, so the catch can see them) and
  // `carSaved` records whether the car document ever persisted: rows
  // are only cleaned up when the car never saved (a car that saved and
  // later failed — e.g. the notification mail — keeps its rows).
  const dateBasedPriceIds: string[] = []
  let carSaved = false
  const deleteCreatedCarAndRows = async (carId: mongoose.Types.ObjectId) => {
    await Car.deleteOne({ _id: carId })
    if (dateBasedPriceIds.length > 0) {
      await DateBasedPrice.deleteMany({ _id: { $in: dateBasedPriceIds } })
    }
  }

  try {
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    if (!sessionUser) {
      res.status(403).send('Forbidden: You cannot create this car')
      return
    }
    const agencyId = agencySupplierId(req)
    const supplierId = sessionUser.type === bookcarsTypes.UserType.Admin
      ? body.supplier || ''
      : agencyId || ''
    if (!mongoose.isValidObjectId(supplierId) || !(await User.exists({ _id: supplierId, type: bookcarsTypes.UserType.Supplier }))) {
      res.status(400).send('Invalid supplier')
      return
    }
    // R26 — name is model-required and image feeds path.basename:
    // a missing/object name or a numeric image used to 500.
    if (typeof body.name !== 'string' || body.name.trim().length === 0 || body.name.trim().length > 200) {
      res.status(400).send('Invalid name')
      return
    }
    if (body.image !== undefined && body.image !== null && typeof body.image !== 'string') {
      res.status(400).send('Invalid image')
      return
    }

    if (!(await validateLocationsForSupplier(body.locations, supplierId))) {
      res.status(400).send('Invalid locations for supplier')
      return
    }

    // F5a (W2-02): the plate is required — an empty or missing plate is
    // rejected, not stored as ''.
    const plate = normalizeLicensePlate(body.licensePlate)
    if (!plate) {
      res.status(400).send('Invalid licensePlate')
      return
    }

    // F5a (W2-01): server-side uniqueness, per agency among live cars
    // (a trashed car does not block reuse of its plate). The unique
    // index on Car is the backstop for races; E11000 is mapped to 409
    // in the catch below.
    if (await findLiveCarByPlate(plate, supplierId)) {
      res.status(409).send(`PLATE_IN_USE: Another live car of this agency already uses license plate ${plate}.`)
      return
    }

    // F5a (W2-03): seasonal rows are validated before anything is
    // persisted — an invalid row rejects the create instead of being
    // silently dropped. (Only when the flag is on: with the flag off
    // the rows are ignored entirely, as before.)
    if (body.isDateBasedPrice) {
      const invalidSeasonalField = invalidDateBasedPriceField(body.dateBasedPrices)
      if (invalidSeasonalField) {
        res.status(400).send(`Invalid ${invalidSeasonalField}`)
        return
      }
      // F5b (W2-10): a flag with zero valid rows, and overlapping
      // ranges, are rejected — not silently accepted.
      const invalidSeasonalSet = invalidSeasonalPriceSetField(body.dateBasedPrices, true)
      if (invalidSeasonalSet) {
        res.status(400).send(`Invalid ${invalidSeasonalSet}`)
        return
      }
    }

    // F5b (W2-09): price sanity — negative prices/deposit and
    // discounted tiers above their base tier are rejected here (the
    // schema deliberately carries no min: 0, see invalidPriceField).
    const invalidPrice = invalidPriceField(body as unknown as Record<string, unknown>)
    if (invalidPrice) {
      res.status(400).send(`Invalid ${invalidPrice}`)
      return
    }

    // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance
    // policy shape.
    const invalidIdentity = invalidCarIdentityField(body as unknown as Record<string, unknown>)
    if (invalidIdentity) {
      res.status(400).send(`Invalid ${invalidIdentity}`)
      return
    }

    const invalidField = invalidFinancingOrDocumentField(body)
    if (invalidField) {
      res.status(400).send(`Invalid ${invalidField}`)
      return
    }

    // Scorecard #17: garage block shape + date order.
    const invalidGarage = invalidGarageField(body)
    if (invalidGarage) {
      res.status(400).send(`Invalid ${invalidGarage}`)
      return
    }

    // Scorecard #18: service-state km shape + next >= last per pair.
    const invalidService = invalidServiceField(body)
    if (invalidService) {
      res.status(400).send(`Invalid ${invalidService}`)
      return
    }

    // Fleet statuses (scorecard #15): the operator status is one of the
    // three enum values when present; absent means inService (default).
    if (body.operationalStatus !== undefined && !Object.values(bookcarsTypes.CarOperationalStatus).includes(body.operationalStatus)) {
      res.status(400).send('Invalid operationalStatus')
      return
    }

    // F5b (W2-08): an available car cannot be in maintenance or
    // stopped — the combination is rejected, not silently repaired.
    const invalidAvailableStatus = invalidAvailableStatusField(body.available, body.operationalStatus)
    if (invalidAvailableStatus) {
      res.status(400).send(`Invalid ${invalidAvailableStatus}`)
      return
    }

    if (!body.image) {
      res.status(400).send('Invalid image')
      return
    }

    // date based price
    const { dateBasedPrices } = body
    // R15 (car P3-5) — create allowlist. The old `...carFields`
    // spread persisted caller-chosen _id, rating/ratingCount/trips
    // (forged social proof), trash fields, bookingReservationVersion,
    // lastKnownLocation and raw image/documents. Image is a temp
    // reference handled below, never stored raw; rating aggregates
    // are recomputed from real ratings only.
    const carFieldNames = [
      'name', 'make', 'model', 'year', 'odometerKm', 'minimumAge',
      'available', 'fullyBooked', 'comingSoon', 'operationalStatus',
      'type', 'dailyPrice', 'discountedDailyPrice', 'hourlyPrice',
      'discountedHourlyPrice', 'biWeeklyPrice', 'discountedBiWeeklyPrice',
      'weeklyPrice', 'discountedWeeklyPrice', 'monthlyPrice',
      'discountedMonthlyPrice', 'seats', 'doors', 'aircon', 'gearbox',
      'fuelPolicy', 'mileage', 'cancellation', 'amendments',
      'theftProtection', 'collisionDamageWaiver', 'fullInsurance',
      'additionalDriver', 'range', 'multimedia', 'co2',
      'tankCapacityLitres', 'isDateBasedPrice', 'blockOnPay',
      'insuranceProvider', 'insurancePolicyNumber', 'insuranceType',
      'franchiseAmount', 'franchiseReducedAmount', 'franchiseBuybackDailyRate',
    ] as const
    const carFields: Record<string, unknown> = {}
    for (const field of carFieldNames) {
      if ((body as unknown as Record<string, unknown>)[field] !== undefined) {
        carFields[field] = (body as unknown as Record<string, unknown>)[field]
      }
    }
    if (body.isDateBasedPrice) {
      for (const dateBasePrice of validDateBasedPrices(dateBasedPrices)) {
        const dbp = new DateBasedPrice(dateBasePrice)
        await dbp.save()
        dateBasedPriceIds.push(dbp._id.toString())
      }
    }

    const car = new Car({
      ...carFields,
      // Wave 2 remainder — Q13: a blank deposit defaults to 5× the
      // daily rate, nearest 500, bounded [1,500–5,000] MAD. An explicit
      // value (including 0) is the manager's override and is kept.
      deposit: body.deposit === undefined || body.deposit === null || (body.deposit as unknown) === ''
        ? defaultDeposit(body.dailyPrice)
        : body.deposit,
      // F5a (W2-02): store the trimmed plate, never the raw payload value.
      licensePlate: plate,
      supplier: supplierId,
      locations: body.locations,
      dateBasedPrices: dateBasedPriceIds,
      financing: canSeeCarCredit(req) ? normalizeFinancing(body.financing) : undefined,
      insuranceExpiryDate: normalizeDocumentDate(body.insuranceExpiryDate),
      technicalInspectionExpiryDate: normalizeDocumentDate(body.technicalInspectionExpiryDate),
      vignetteExpiryDate: normalizeDocumentDate(body.vignetteExpiryDate),
      insuranceAmount: !canSeeCarCredit(req) || isClearValue(body.insuranceAmount) ? undefined : Number(body.insuranceAmount),
      vignetteAmount: !canSeeCarCredit(req) || isClearValue(body.vignetteAmount) ? undefined : Number(body.vignetteAmount),
      technicalInspectionAmount: !canSeeCarCredit(req) || isClearValue(body.technicalInspectionAmount) ? undefined : Number(body.technicalInspectionAmount),
      gpsAmount: !canSeeCarCredit(req) || isClearValue(body.gpsAmount) ? undefined : Number(body.gpsAmount),
      gpsExpiryDate: normalizeDocumentDate(body.gpsExpiryDate),
      otherDocumentExpiryDate: normalizeDocumentDate(body.otherDocumentExpiryDate),
      // Scorecard #17: garage block (absent when nothing is set).
      garage: normalizeGarage(body.garage),
      // Scorecard #18: service state (absent when nothing is set).
      service: normalizeService(body.service),
    })
    await car.save()
    carSaved = true

    // --------- image ---------
    // 1. Sanitize filename
    const safeImage = path.basename(body.image)

    // If basename modified it → traversal attempt
    if (safeImage !== body.image) {
      // F5b (QA-a): the failed create must not leave the seasonal rows
      // behind either — deleteCreatedCarAndRows removes the car AND any
      // rows saved for it (same in the four branches below).
      await deleteCreatedCarAndRows(car._id)
      logger.warn('[car.create] Directory traversal attempt (image)')
      // R8-500: an unusable temp image is a client fault (400, like the
      // missing-image case above), not a generic throw the catch maps
      // to 500.
      res.status(400).send('Invalid image')
      return
    }

    const tempDir = path.resolve(env.CDN_TEMP_CARS)
    const carsDir = path.resolve(env.CDN_CARS)

    const sourcePath = path.resolve(tempDir, safeImage)

    // 2. Ensure source stays inside temp directory
    if (!sourcePath.startsWith(tempDir + path.sep)) {
      await deleteCreatedCarAndRows(car._id)
      logger.warn('[car.create] Source path escape attempt')
      res.status(400).send('Invalid image')
      return
    }

    if (await helper.pathExists(sourcePath)) {
      const ext = path.extname(safeImage).toLowerCase()

      // 3. Restrict allowed extensions
      if (!env.allowedImageExtensions.includes(ext)) {
        await deleteCreatedCarAndRows(car._id)
        res.status(400).send('Invalid image')
        return
      }

      const filename = `${car._id}_${Date.now()}${ext}`
      // R33 (gap-hunt #2): the original is preserved in the
      // PRIVATE cars store; only bounded WebP derivatives are
      // public. A corrupt/oversize image fails derivative
      // generation and is a 400 like every other unusable image.
      const privateDir = path.resolve(env.CDN_CARS_PRIVATE)
      const newPath = path.resolve(privateDir, filename)

      // 4. Ensure destination stays inside the private cars directory
      if (!newPath.startsWith(privateDir + path.sep)) {
        await deleteCreatedCarAndRows(car._id)
        logger.warn('[car.create] Destination path escape attempt')
        res.status(400).send('Invalid image')
        return
      }

      await asyncFs.mkdir(privateDir, { recursive: true })
      await asyncFs.rename(sourcePath, newPath)
      try {
        await generateCarImageDerivatives(newPath, carsDir, filename)
      } catch (derivativeErr) {
        logger.warn('[car.create] Car image derivative generation failed', derivativeErr)
        await removeCarImageFiles(carsDir, privateDir, filename)
        await deleteCreatedCarAndRows(car._id)
        res.status(400).send('Invalid image')
        return
      }

      car.image = filename
      await car.save()
    } else {
      await deleteCreatedCarAndRows(car._id)
      // R8-500: unknown temp image (stale upload / double submit) is a
      // client fault — 400, and the half-created car is already gone.
      res.status(400).send('Invalid image')
      return
    }
    // --------- image ---------

    // Adjusted C: papers + credit entered at create auto-create
    // their recurrent obligations (idempotent sync).
    await syncCarPaperObligations(car)

    // notify admin if the car was created by a supplier
    if (body.loggedUser) {
      const loggedUser = await User.findById(body.loggedUser)

      if (loggedUser && loggedUser.type === bookcarsTypes.UserType.Supplier) {
        const supplier = await User.findById(body.supplier)

        if (supplier?.notifyAdminOnNewCar) {
          const admin = !!env.ADMIN_EMAIL && (await User.findOne({ email: env.ADMIN_EMAIL, type: bookcarsTypes.UserType.Admin }))
          if (admin) {
            const message = tFor(admin.language, 'NEW_CAR_NOTIFICATION_PART1') + supplier.fullName + tFor(admin.language, 'NEW_CAR_NOTIFICATION_PART2')

            // notification
            const notification = new Notification({
              user: admin._id,
              message,
              car: car._id.toString(),
            })

            await notification.save()
            // R24 (gap-hunt #9) - atomic $inc upsert (see reminderNotify).
            await incrementNotificationCounter(admin._id)

            // mail
            if (admin.enableEmailNotifications) {
              const mailOptions: SendMailOptions = {
                from: env.SMTP_FROM,
                to: admin.email,
                subject: message,
                html: `<p ${emailParagraphAttrs(admin.language)}>
${tFor(admin.language, 'HELLO')}${escapeHtml(admin.fullName)},<br><br>
${escapeHtml(message)}<br><br>
${escapeHtml(helper.joinURL(env.ADMIN_HOST, `update-car?cr=${car._id.toString()}`))}<br><br>
${tFor(admin.language, 'REGARDS')}<br>
</p>`,
              }

              // F5a: the notification record above is already saved —
              // the mail is a side effect. A mail failure (e.g. SMTP
              // unreachable from this host) must not turn the
              // already-created car into a 400.
              try {
                await mailHelper.sendMail(mailOptions)
              } catch (mailErr) {
                logger.error(`[car.create] ${tDefault('SMTP_ERROR')}`, mailErr)
              }
            }
          }
        }
      }
    }

    res.json(car)
  } catch (err) {
    // F5b (F5a QA observation a): a create that saved seasonal rows and
    // then failed at car.save() (the E11000 race the explicit plate
    // check could not see, or any other save error) must not leave
    // those rows orphaned — delete them. Best-effort and silent on
    // failure (logged): the cleanup must never mask the original
    // error. Rows are only cleaned when the car never saved (carSaved
    // is false); a car that saved keeps its rows.
    if (!carSaved && dateBasedPriceIds.length > 0) {
      try {
        await DateBasedPrice.deleteMany({ _id: { $in: dateBasedPriceIds } })
      } catch (cleanupErr) {
        logger.warn(`[car.create] Failed to clean up orphaned seasonal rows after failed create: ${JSON.stringify(dateBasedPriceIds)}`, cleanupErr)
      }
    }
    // F5a (W2-01): a race the explicit check could not see surfaces as
    // E11000 from the unique index — answer the same 409, not a generic
    // 400. The plate is read from the payload, never from the error.
    if (isDuplicatePlateError(err)) {
      const plate = normalizeLicensePlate(body.licensePlate) || ''
      res.status(409).send(`PLATE_IN_USE: Another live car of this agency already uses license plate ${plate}.`)
      return
    }
    logger.error(`[car.create] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

const createDateBasedPrice = async (dateBasedPrice: bookcarsTypes.DateBasedPrice): Promise<string> => {
  const dbp = new DateBasedPrice({
    startDate: dateBasedPrice.startDate,
    endDate: dateBasedPrice.endDate,
    dailyPrice: dateBasedPrice.dailyPrice,
  })
  await dbp.save()
  return dbp._id.toString()
}

/**
 * Update a Car.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const update = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.UpdateCarPayload } = req
  const { _id } = body

  // F5b (F5a QA observation a): the seasonal delete/create/update loop
  // below mutates DateBasedPrice rows BEFORE car.save(). If that save
  // then throws (the E11000 plate race), the mutations must be undone:
  // `seasonalSnapshot` holds the pre-mutation state (rows about to be
  // deleted, rows about to be edited, ids of rows created in this
  // request) and `seasonalMutated` records that the loop actually ran,
  // so the catch can restore exactly what changed — best-effort, never
  // masking the original error.
  let seasonalMutated = false
  let seasonalSnapshot: {
    deleted: { _id: unknown, startDate: unknown, endDate: unknown, dailyPrice: unknown }[]
    updated: { _id: unknown, startDate: unknown, endDate: unknown, dailyPrice: unknown }[]
    created: string[]
  } | null = null

  try {
    if (!helper.isValidObjectId(_id)) {
      res.status(400).send('Invalid car id')
      return
    }
    const car: env.Car | null = await Car.findById(_id)

    if (car) {
      // begin of security check
      const sessionUserId = req.user?._id
      const sessionUser = await User.findById(sessionUserId)
      const sessionAgencyId = agencySupplierId(req)
      const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
      if (!sessionUser || (isAgencyUser && car.supplier?.toString() !== sessionAgencyId)) {
        logger.error(`[car.update] Unauthorized attempt to update car ${car._id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot update this location')
        return
      }
      // end of security check

      // R26 — a present-but-blank/object name used to 500 on save.
      if (body.name !== undefined
        && (typeof body.name !== 'string' || body.name.trim().length === 0 || body.name.trim().length > 200)) {
        res.status(400).send('Invalid name')
        return
      }

      // GA-PAR-22: a trashed car cannot be updated — restore it first.
      if (car.deletedAt) {
        res.status(409).send(trashedMessage('car'))
        return
      }

      // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance
      // policy shape.
      const invalidIdentity = invalidCarIdentityField(body as unknown as Record<string, unknown>)
      if (invalidIdentity) {
        res.status(400).send(`Invalid ${invalidIdentity}`)
        return
      }

      const invalidField = invalidFinancingOrDocumentField(body)
      if (invalidField) {
        res.status(400).send(`Invalid ${invalidField}`)
        return
      }
      // Odometer only moves forward: a lower (or cleared) reading
      // would un-due oil/maintenance and rewrite the car's history.
      if (body.odometerKm !== undefined && car.odometerKm !== undefined && car.odometerKm !== null
        && (isClearValue(body.odometerKm) || Number(body.odometerKm) < car.odometerKm)) {
        res.status(409).send(`ODOMETER_MONOTONIC: The odometer is ${car.odometerKm} km and cannot go backwards. Enter the current reading or higher.`)
        return
      }
      // Non Owner/Manager saves never touch credit/paper amounts
      // (their form loads them stripped; echoing blanks must not
      // clear the owner's values).
      if (!canSeeCarCredit(req)) {
        body.financing = undefined
        body.insuranceAmount = undefined
        body.vignetteAmount = undefined
        body.technicalInspectionAmount = undefined
        body.gpsAmount = undefined
      }

      // Fleet statuses (scorecard #15): the operator status is one of the
      // three enum values when present.
      if (body.operationalStatus !== undefined && !Object.values(bookcarsTypes.CarOperationalStatus).includes(body.operationalStatus)) {
        res.status(400).send('Invalid operationalStatus')
        return
      }

      // Scorecard #17: garage block shape + date order, checked on the
      // payload first, then on the merged block (a payload that sets only
      // expectedBack must still respect the stored since).
      const invalidGarage = invalidGarageField(body)
      if (invalidGarage) {
        res.status(400).send(`Invalid ${invalidGarage}`)
        return
      }
      if (mergedGarageDateOrderInvalid(car.garage, body.garage)) {
        res.status(400).send('Invalid garage.expectedBack')
        return
      }

      // Scorecard #18: service-state km shape + next >= last per pair,
      // checked on the payload first, then on the merged block (a
      // payload that sets only nextOilChangeKm must still respect the
      // stored lastOilChangeKm, and vice versa, per pair).
      const invalidService = invalidServiceField(body)
      if (invalidService) {
        res.status(400).send(`Invalid ${invalidService}`)
        return
      }
      const mergedServiceInvalid = mergedServiceKmOrderInvalid(car.service, body.service)
      if (mergedServiceInvalid) {
        res.status(400).send(`Invalid ${mergedServiceInvalid}`)
        return
      }

      const {
        supplier,
        name,
        licensePlate,
        // F5b (W2-12/W2-13): vehicle identity + odometer reading.
        make,
        model,
        year,
        odometerKm,
        minimumAge,
        available,
        fullyBooked,
        comingSoon,
        operationalStatus,
        type,
        locations,
        dailyPrice,
        discountedDailyPrice,
        hourlyPrice,
        discountedHourlyPrice,
        biWeeklyPrice,
        discountedBiWeeklyPrice,
        weeklyPrice,
        discountedWeeklyPrice,
        monthlyPrice,
        discountedMonthlyPrice,
        deposit,
        seats,
        doors,
        aircon,
        gearbox,
        fuelPolicy,
        mileage,
        cancellation,
        amendments,
        theftProtection,
        collisionDamageWaiver,
        fullInsurance,
        additionalDriver,
        range,
        multimedia,
        co2,
        tankCapacityLitres,
        financing,
        // F5b (W2-19): insurance policy data.
        insuranceProvider,
        insurancePolicyNumber,
        insuranceType,
        franchiseAmount,
        franchiseReducedAmount,
        franchiseBuybackDailyRate,
        insuranceExpiryDate,
        technicalInspectionExpiryDate,
        vignetteExpiryDate,
        insuranceAmount,
        vignetteAmount,
        technicalInspectionAmount,
        gpsAmount,
        gpsExpiryDate,
        otherDocumentExpiryDate,
        garage,
        service,
        isDateBasedPrice,
        dateBasedPrices,
        blockOnPay,
      } = body

      const targetSupplier = sessionUser.type === bookcarsTypes.UserType.Admin
        ? supplier
        : agencySupplierId(req)
      if (!targetSupplier || !mongoose.isValidObjectId(targetSupplier) || !(await User.exists({ _id: targetSupplier, type: bookcarsTypes.UserType.Supplier }))) {
        res.status(400).send('Invalid supplier')
        return
      }
      const validatedSupplierId = targetSupplier
      if (!(await validateLocationsForSupplier(locations, validatedSupplierId))) {
        res.status(400).send('Invalid locations for supplier')
        return
      }

      // F5a (W2-02): the plate is required on update too — an empty or
      // missing plate must not silently clear the stored plate (and
      // with it the uniqueness guarantee).
      const plate = normalizeLicensePlate(licensePlate)
      if (!plate) {
        res.status(400).send('Invalid licensePlate')
        return
      }

      // F5a (W2-01): server-side uniqueness, per agency among live
      // cars, excluding this car. The unique index on Car is the
      // backstop for races; E11000 is mapped to 409 in the catch below.
      if (await findLiveCarByPlate(plate, validatedSupplierId, car._id.toString())) {
        res.status(409).send(`PLATE_IN_USE: Another live car of this agency already uses license plate ${plate}.`)
        return
      }

      // F5b (W2-09): price sanity on update, same rule as create.
      const invalidPrice = invalidPriceField(body as unknown as Record<string, unknown>)
      if (invalidPrice) {
        res.status(400).send(`Invalid ${invalidPrice}`)
        return
      }

      // F5b (W2-08): the contradiction is judged on the MERGED values
      // (payload when present, stored otherwise) — a status-only edit
      // to maintenance must not leave available: true behind, and an
      // available-only edit must not re-enable a stopped car.
      const nextAvailable = available !== undefined ? available : car.available
      const nextStatus = operationalStatus !== undefined ? operationalStatus : car.operationalStatus
      const invalidAvailableStatus = invalidAvailableStatusField(nextAvailable, nextStatus)
      if (invalidAvailableStatus) {
        res.status(400).send(`Invalid ${invalidAvailableStatus}`)
        return
      }

      // F5a (W2-03) + F5b (W2-10/W2-11): seasonal rows are validated
      // BEFORE any stored row is deleted, created or updated — an
      // invalid edit rejects the whole update and every stored row is
      // preserved exactly. A row omitted from the payload is still
      // deleted (the form's remove-row path); a row present but invalid
      // is never deleted. A payload that OMITS the array entirely
      // preserves the stored rows and flag (F5a §7 edge — the old code
      // cleared every stored row on an omitted array).
      if (dateBasedPrices !== undefined) {
        const invalidSeasonalField = invalidDateBasedPriceField(dateBasedPrices, true)
        if (invalidSeasonalField) {
          res.status(400).send(`Invalid ${invalidSeasonalField}`)
          return
        }
        // F5b (W2-11): a row id in the payload must belong to THIS car —
        // a crafted payload must not overwrite another car's row. Only
        // an id that EXISTS under another car is rejected: a nonexistent
        // id (stale form state, bogus id) overwrites nothing — the merge
        // loop below drops it (findById returns null) — so it is allowed
        // through instead of failing the whole update. That tolerance is
        // what the upstream car.test.ts car3 case locks in (random id,
        // 200, 2 rows kept).
        const ownedRowIds = new Set(car.dateBasedPrices.map((id) => id.toString()))
        if (Array.isArray(dateBasedPrices)) {
          const foreignCandidates: { index: number, id: string }[] = []
          for (let i = 0; i < dateBasedPrices.length; i += 1) {
            const row = dateBasedPrices[i] as { _id?: unknown } | null | undefined
            if (row && typeof row === 'object' && row._id && !ownedRowIds.has(String(row._id))) {
              foreignCandidates.push({ index: i, id: String(row._id) })
            }
          }
          if (foreignCandidates.length > 0) {
            // An id that is not a valid ObjectId cannot exist in the
            // collection; the merge loop below answers it with the
            // generic 400 from the outer catch (as it did for
            // unresolvable ids before this check existed).
            const checkable = foreignCandidates.filter((c) => mongoose.isValidObjectId(c.id))
            if (checkable.length > 0) {
              const existing = await DateBasedPrice.find({ _id: { $in: checkable.map((c) => c.id) } }).select('_id').lean()
              const existingIds = new Set(existing.map((doc) => doc._id.toString()))
              const firstForeign = checkable.find((c) => existingIds.has(c.id))
              if (firstForeign) {
                res.status(400).send(`Invalid dateBasedPrices[${firstForeign.index}]._id`)
                return
              }
            }
          }
        }
        // F5b (W2-10): empty set (flag on, zero valid rows) and
        // overlapping ranges are rejected on update as well. Overlap is
        // checked whenever rows are supplied — the update loop stores
        // them regardless of the flag. The one exception is an EXPLICIT
        // empty array: that is the operator removing seasonal pricing
        // outright, so it is accepted and the flag is normalised off
        // below instead of rejected (the form's remove-all path sends
        // exactly this). A flag-on payload of only blank draft rows is
        // NOT an explicit clear — it is an unfinished edit and is
        // rejected by the set check.
        const isExplicitClear = Array.isArray(dateBasedPrices) && dateBasedPrices.length === 0
        if (!isExplicitClear) {
          const invalidSeasonalSet = invalidSeasonalPriceSetField(dateBasedPrices, isDateBasedPrice === true)
          if (invalidSeasonalSet) {
            res.status(400).send(`Invalid ${invalidSeasonalSet}`)
            return
          }
        }
      }

      car.supplier = new mongoose.Types.ObjectId(targetSupplier)
      car.minimumAge = minimumAge
      car.locations = locations.map((l) => new mongoose.Types.ObjectId(l))
      car.name = name
      // F5a (W2-02): store the trimmed plate, never the raw payload value.
      car.licensePlate = plate
      // F5b (W2-12/W2-13/W2-19): identity + odometer + insurance policy,
      // following the tank-capacity discipline — absent leaves stored,
      // null/''/whitespace-only clears exactly that field, any other
      // value is assigned (trimmed for strings, Number() for year and
      // odometerKm) so the schema validators reject bad values (400).
      if (make !== undefined) {
        car.make = isClearValue(make) || (typeof make === 'string' && make.trim().length === 0) ? undefined : (make as string).trim()
      }
      if (model !== undefined) {
        car.model = isClearValue(model) || (typeof model === 'string' && model.trim().length === 0) ? undefined : (model as string).trim()
      }
      if (year !== undefined) {
        car.year = isClearValue(year) ? undefined : Number(year)
      }
      if (odometerKm !== undefined) {
        car.odometerKm = isClearValue(odometerKm) ? undefined : Number(odometerKm)
      }
      car.available = available
      car.fullyBooked = fullyBooked
      car.comingSoon = comingSoon
      // Fleet statuses (scorecard #15): an absent status leaves the
      // stored value untouched (a legacy client never clears it).
      if (operationalStatus !== undefined) {
        car.operationalStatus = operationalStatus as bookcarsTypes.CarOperationalStatus
      }
      car.type = type as bookcarsTypes.CarType
      car.dailyPrice = dailyPrice
      car.discountedDailyPrice = discountedDailyPrice
      car.hourlyPrice = hourlyPrice
      car.discountedHourlyPrice = discountedHourlyPrice
      car.biWeeklyPrice = biWeeklyPrice
      car.discountedBiWeeklyPrice = discountedBiWeeklyPrice
      car.weeklyPrice = weeklyPrice
      car.discountedWeeklyPrice = discountedWeeklyPrice
      car.monthlyPrice = monthlyPrice
      car.discountedMonthlyPrice = discountedMonthlyPrice
      car.deposit = deposit
      car.seats = seats
      car.doors = doors
      car.aircon = aircon
      car.gearbox = gearbox as bookcarsTypes.GearboxType
      car.fuelPolicy = fuelPolicy as bookcarsTypes.FuelPolicy
      car.mileage = mileage
      car.cancellation = cancellation
      car.amendments = amendments
      car.theftProtection = theftProtection
      car.collisionDamageWaiver = collisionDamageWaiver
      car.fullInsurance = fullInsurance
      car.additionalDriver = additionalDriver
      car.range = range
      car.multimedia = multimedia
      // R15 — rating/ratingCount/trips are server-maintained
      // aggregates; an echoed payload value is ignored.
      car.co2 = co2
      if (tankCapacityLitres !== undefined) {
        // Assign the raw value and let the schema's min: 0 validation
        // reject a negative capacity (400) instead of silently clearing.
        car.tankCapacityLitres = tankCapacityLitres === null ? undefined : Number(tankCapacityLitres)
      }
      // GA-PAR-08: financing block + document expiry dates, following the
      // tank-capacity discipline above — a field absent from the payload
      // (undefined) is left untouched, an explicit null/'' clears exactly
      // that field, any other value is assigned raw (normalised only for
      // numbers/dates) so the schema validators reject bad values (400).
      // The financing block merges field by field: an update carrying
      // only some financing fields preserves the rest.
      if (financing !== undefined) {
        if (financing === null) {
          car.financing = undefined
        } else {
          if (!car.financing) {
            car.financing = {}
          }
          if (financing.type !== undefined) {
            car.financing.type = isClearValue(financing.type) ? undefined : financing.type as bookcarsTypes.CarFinancingType
          }
          for (const field of FINANCING_AMOUNT_FIELDS) {
            if (financing[field] !== undefined) {
              car.financing[field] = isClearValue(financing[field]) ? undefined : Number(financing[field])
            }
          }
          if (financing.lender !== undefined) {
            car.financing.lender = isClearValue(financing.lender) ? undefined : financing.lender as string
          }
          for (const field of FINANCING_DATE_FIELDS) {
            if (financing[field] !== undefined) {
              car.financing[field] = isClearValue(financing[field]) ? undefined : new Date(financing[field] as string)
            }
          }
          if (financing.autoDebit !== undefined) {
            car.financing.autoDebit = isClearValue(financing.autoDebit) ? undefined : financing.autoDebit as boolean
          }
        }
      }
      if (insuranceExpiryDate !== undefined) {
        car.insuranceExpiryDate = normalizeDocumentDate(insuranceExpiryDate)
      }
      if (insuranceProvider !== undefined) {
        car.insuranceProvider = isClearValue(insuranceProvider) || (typeof insuranceProvider === 'string' && insuranceProvider.trim().length === 0)
          ? undefined
          : (insuranceProvider as string).trim()
      }
      if (insurancePolicyNumber !== undefined) {
        car.insurancePolicyNumber = isClearValue(insurancePolicyNumber) || (typeof insurancePolicyNumber === 'string' && insurancePolicyNumber.trim().length === 0)
          ? undefined
          : (insurancePolicyNumber as string).trim()
      }
      // Insurance/franchise config (18 Dec 2026): owner/manager set per car.
      if (insuranceType !== undefined) {
        car.insuranceType = isClearValue(insuranceType) ? undefined : insuranceType as bookcarsTypes.CarInsuranceType
      }
      for (const [field, value] of [['franchiseAmount', franchiseAmount], ['franchiseReducedAmount', franchiseReducedAmount], ['franchiseBuybackDailyRate', franchiseBuybackDailyRate]] as const) {
        if (value !== undefined) {
          const n = isClearValue(value) ? undefined : Number(value)
          if (n !== undefined && (!Number.isFinite(n) || n < 0)) {
 res.status(400).send(`Invalid ${field}`); return 
}
          car[field] = n
        }
      }
      if (technicalInspectionExpiryDate !== undefined) {
        car.technicalInspectionExpiryDate = normalizeDocumentDate(technicalInspectionExpiryDate)
      }
      if (vignetteExpiryDate !== undefined) {
        car.vignetteExpiryDate = normalizeDocumentDate(vignetteExpiryDate)
      }
      if (gpsExpiryDate !== undefined) {
        car.gpsExpiryDate = normalizeDocumentDate(gpsExpiryDate)
      }
      if (otherDocumentExpiryDate !== undefined) {
        car.otherDocumentExpiryDate = normalizeDocumentDate(otherDocumentExpiryDate)
      }
      // Adjusted C: paper amounts, same absent/clear discipline.
      for (const [field, value] of [
        ['insuranceAmount', insuranceAmount],
        ['vignetteAmount', vignetteAmount],
        ['technicalInspectionAmount', technicalInspectionAmount],
        ['gpsAmount', gpsAmount],
      ] as const) {
        if (value !== undefined) {
          car[field] = isClearValue(value) ? undefined : Number(value)
        }
      }
      // Sync filed docs of each edited kind to the car-level date.
      for (const [kind, field] of Object.entries(CAR_DOCUMENT_KIND_FIELDS)) {
        const payload = {
          insuranceExpiryDate, technicalInspectionExpiryDate, vignetteExpiryDate, gpsExpiryDate, otherDocumentExpiryDate,
        }[field]
        if (payload !== undefined && Array.isArray(car.documents)) {
          for (const doc of car.documents) {
            if (doc.kind === kind) {
              doc.expiryDate = car[field]
            }
          }
          car.markModified('documents')
        }
      }
      // Scorecard #17: garage block, following the financing merge
      // discipline — absent leaves the stored block untouched, null clears
      // the whole block, an object merges field by field (null/'' clears
      // exactly that field). A merge that clears every field stores the
      // block as absent, never as an empty sub-document.
      if (garage !== undefined) {
        if (garage === null) {
          car.garage = undefined
        } else {
          if (!car.garage) {
            car.garage = {}
          }
          if (garage.garageName !== undefined) {
            car.garage.garageName = isClearValue(garage.garageName) || (typeof garage.garageName === 'string' && garage.garageName.trim().length === 0)
              ? undefined
              : (garage.garageName as string).trim()
          }
          if (garage.since !== undefined) {
            car.garage.since = isClearValue(garage.since) ? undefined : new Date(garage.since as string)
          }
          if (garage.expectedBack !== undefined) {
            car.garage.expectedBack = isClearValue(garage.expectedBack) ? undefined : new Date(garage.expectedBack as string)
          }
          if (!car.garage.garageName && !car.garage.since && !car.garage.expectedBack) {
            car.garage = undefined
          }
        }
      }
      // Scorecard #18: service state, following the garage merge
      // discipline — absent leaves the stored block untouched, null clears
      // the whole block, an object merges field by field (null/'' clears
      // exactly that field). A merge that clears every field stores the
      // block as absent, never as an empty sub-document. The merged
      // next >= last rule was already checked above, so the merge itself
      // cannot create an invalid pair.
      if (service !== undefined) {
        if (service === null) {
          car.service = undefined
        } else {
          if (!car.service) {
            car.service = {}
          }
          for (const field of SERVICE_KM_FIELDS) {
            if (service[field] !== undefined) {
              car.service[field] = isClearValue(service[field]) ? undefined : Number(service[field])
            }
          }
          if (car.service.lastOilChangeKm === undefined && car.service.lastFilterChangeKm === undefined
            && car.service.nextOilChangeKm === undefined && car.service.nextFilterChangeKm === undefined) {
            car.service = undefined
          }
        }
      }
      car.blockOnPay = blockOnPay

      //
      // Date based prices
      //
      // F5b (F5a §7 edge): an omitted array preserves the stored rows
      // and flag — only a supplied array (including an explicit empty
      // one, which clears all rows) drives the loop below.
      if (dateBasedPrices !== undefined) {
        // F5b (W2-10): an explicit empty array removes seasonal pricing
        // outright — the flag follows the rows (false), so the stored
        // state can never be "flag on, zero rows" through this path.
        car.isDateBasedPrice = Array.isArray(dateBasedPrices) && dateBasedPrices.length === 0
          ? false
          : isDateBasedPrice

        // Ignore incomplete draft rows from the admin editor. The form can submit an
        // empty row when a user starts adding a seasonal price but does not finish it.
        // Persisting that row makes DateBasedPrice schema validation fail and blocks
        // saving the otherwise valid vehicle.
        const normalizedDateBasedPrices = validDateBasedPrices(dateBasedPrices)

        // Remove all date based prices not in the valid body.dateBasedPrices rows.
        const dateBasedPriceIds = normalizedDateBasedPrices.filter((dbp): dbp is bookcarsTypes.DateBasedPrice & { _id: string } => !!dbp._id).map((dbp) => dbp._id)
        const dateBasedPriceIdsToDelete = car.dateBasedPrices.filter((id) => !dateBasedPriceIds.includes(id.toString()))

        // F5b (F5a QA observation a): snapshot the rows this loop is
        // about to change BEFORE mutating anything, so a later
        // car.save() failure (E11000 plate race) can be rolled back by
        // the catch. The snapshot is taken even when nothing is about
        // to be deleted — the update loop below also edits rows.
        const rowsToDeleteDocs = dateBasedPriceIdsToDelete.length > 0
          ? (await DateBasedPrice.find({ _id: { $in: dateBasedPriceIdsToDelete } }).lean()) as Array<Pick<env.DateBasedPrice, '_id' | 'startDate' | 'endDate' | 'dailyPrice'>>
          : []
        const rowsToUpdateDocs = dateBasedPriceIds.length > 0
          ? (await DateBasedPrice.find({ _id: { $in: dateBasedPriceIds } }).lean()) as Array<Pick<env.DateBasedPrice, '_id' | 'startDate' | 'endDate' | 'dailyPrice'>>
          : []
        seasonalSnapshot = {
          deleted: rowsToDeleteDocs.map((doc) => ({
            _id: doc._id,
            startDate: doc.startDate,
            endDate: doc.endDate,
            dailyPrice: doc.dailyPrice,
          })),
          updated: rowsToUpdateDocs.map((doc) => ({
            _id: doc._id,
            startDate: doc.startDate,
            endDate: doc.endDate,
            dailyPrice: doc.dailyPrice,
          })),
          created: [],
        }
        seasonalMutated = true

        if (dateBasedPriceIdsToDelete.length > 0) {
          for (const dbpId of dateBasedPriceIdsToDelete) {
            car.dateBasedPrices.splice(car.dateBasedPrices.indexOf(dbpId), 1)
          }

          await DateBasedPrice.deleteMany({ _id: { $in: dateBasedPriceIdsToDelete } })
        }

        // Add all new date based prices
        for (const dateBasedPrice of normalizedDateBasedPrices.filter((dbp) => dbp._id === undefined)) {
          const dbpId = await createDateBasedPrice(dateBasedPrice)
          seasonalSnapshot.created.push(dbpId)
          car.dateBasedPrices.push(new mongoose.Types.ObjectId(dbpId))
        }

        // Update existing date based prices
        for (const dateBasedPrice of normalizedDateBasedPrices.filter((dbp) => !!dbp._id)) {
          const dbp = await DateBasedPrice.findById(dateBasedPrice._id)
          if (dbp) {
            dbp.startDate = new Date(dateBasedPrice.startDate!)
            dbp.endDate = new Date(dateBasedPrice.endDate!)
            dbp.dailyPrice = Number(dateBasedPrice.dailyPrice)

            await dbp.save()
          }
        }
      }

      await car.save()

      // Adjusted C: expiry/amount/credit edits in car detail sync
      // the linked recurrent obligations (next due moves with the
      // paper expiry; cleared fields deactivate the auto row).
      await syncCarPaperObligations(car)

      res.json(car)
      return
    }

    logger.error('[car.update] Car not found:', _id)
    res.sendStatus(204)
  } catch (err) {
    // F5b (F5a QA observation a): if the seasonal loop above mutated
    // DateBasedPrice rows and car.save() then threw (the E11000 plate
    // race), undo exactly what the loop did — re-insert deleted rows,
    // restore edited rows to their pre-update values, delete rows
    // created in this request. Best-effort and silent on failure
    // (logged): the restore must never mask the original error, and
    // the in-memory car (with its spliced dateBasedPrices array) is
    // discarded with the request — the stored car document was never
    // saved, so its references stay valid once the rows are back.
    if (seasonalMutated && seasonalSnapshot) {
      try {
        const snapshot = seasonalSnapshot
        if (snapshot.created.length > 0) {
          await DateBasedPrice.deleteMany({ _id: { $in: snapshot.created } })
        }
        for (const doc of snapshot.deleted) {
          const exists = await DateBasedPrice.exists({ _id: doc._id as mongoose.Types.ObjectId })
          if (!exists) {
            await new DateBasedPrice({
              _id: doc._id as mongoose.Types.ObjectId,
              startDate: doc.startDate as Date,
              endDate: doc.endDate as Date,
              dailyPrice: doc.dailyPrice as number,
            }).save()
          }
        }
        for (const doc of snapshot.updated) {
          await DateBasedPrice.updateOne(
            { _id: doc._id as mongoose.Types.ObjectId },
            { $set: { startDate: doc.startDate as Date, endDate: doc.endDate as Date, dailyPrice: doc.dailyPrice as number } },
          )
        }
      } catch (restoreErr) {
        logger.warn(`[car.update] Failed to roll back seasonal rows after failed update of car ${_id}`, restoreErr)
      }
    }
    // F5a (W2-01): a race the explicit check could not see surfaces as
    // E11000 from the unique index — answer the same 409, not a generic
    // 400. The plate is read from the payload, never from the error.
    if (isDuplicatePlateError(err)) {
      const plate = normalizeLicensePlate(body.licensePlate) || ''
      res.status(409).send(`PLATE_IN_USE: Another live car of this agency already uses license plate ${plate}.`)
      return
    }
    logger.error(`[car.update] ${tDefault('ERROR')} ${_id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check if a Car is related to bookings.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkCar = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    const _id = new mongoose.Types.ObjectId(id)
    if (req.user?.type !== bookcarsTypes.UserType.Admin) {
      // Scope the check to the caller's agency: without this, any agency
      // could probe whether another agency's car has bookings.
      const agencyId = agencySupplierId(req)
      const ownCar = agencyId
        ? await Car.findOne({ _id, supplier: new mongoose.Types.ObjectId(agencyId) }).select('_id').lean()
        : null
      if (!ownCar) {
        res.sendStatus(204)
        return
      }
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(_id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:check-car')
    }
    const count = await Booking
      .find({ car: _id, deletedAt: null })
      .limit(1)
      .countDocuments()

    if (count === 1) {
      res.sendStatus(200)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[car.check] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Validate if a license plate is unique.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const validateLicensePlate = async (req: Request, res: Response) => {
  const { licensePlate } = req.params

  try {
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    // GA-PAR-22: a trashed car is absent for plate validation, so a
    // new car can reuse its plate (200).
    const filter: Record<string, unknown> = { licensePlate, deletedAt: null }
    if (sessionUser?.type !== bookcarsTypes.UserType.Admin) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      filter.supplier = supplierId
    } else {
      // F5b (F5a §7 edge): the server rule is per-agency, but the
      // admin pre-flight used to be global — an admin was warned (204)
      // for a cross-agency plate the server would accept. The admin UI
      // now passes the selected supplier (?supplier=<id>) and the
      // pre-flight scopes to it; without the parameter the check stays
      // global (advisory, unchanged) so older callers keep working.
      const supplierParam = req.query.supplier
      if (typeof supplierParam === 'string' && mongoose.isValidObjectId(supplierParam)) {
        filter.supplier = new mongoose.Types.ObjectId(supplierParam)
      }
    }
    const car = await Car.findOne(filter)
    if (car) {
      res.sendStatus(204)
    } else {
      res.sendStatus(200)
    }
  } catch (err) {
    logger.error(`[car.validateLicensePlate] ${tDefault('ERROR')} ${licensePlate}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Validate if a license plate is unique for updating car.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const validateCarLicensePlate = async (req: Request, res: Response) => {
  const { id, licensePlate } = req.params

  try {
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    // GA-PAR-22: a trashed car is absent for plate validation.
    const filter: Record<string, unknown> = { _id: { $ne: id }, licensePlate, deletedAt: null }
    if (sessionUser?.type !== bookcarsTypes.UserType.Admin) {
      const supplierId = agencySupplierId(req)
      if (!supplierId) {
        res.status(403).send('Agency membership is required')
        return
      }
      filter.supplier = supplierId
    } else {
      // F5b (F5a §7 edge): same per-agency scoping as
      // validateLicensePlate above — the admin UI passes the target
      // supplier (?supplier=<id>); without it the check stays global.
      const supplierParam = req.query.supplier
      if (typeof supplierParam === 'string' && mongoose.isValidObjectId(supplierParam)) {
        filter.supplier = new mongoose.Types.ObjectId(supplierParam)
      }
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:validate-license-plate')
    }
    const car = await Car.findOne(filter)
    if (car) {
      res.sendStatus(204)
    } else {
      res.sendStatus(200)
    }
  } catch (err) {
    logger.error(`[car.validateLicensePlate] ${tDefault('ERROR')} ${licensePlate}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a Car by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteCar = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // GA-PAR-22: hard delete is purge-from-trash ONLY (D-22.9). The
    // reason is required (3–1000 chars, D-22.4); a live car refuses
    // 409 NOT_TRASHED. The any-history 409 is UNCHANGED (it counts
    // all bookings, live and trashed — D-22.11), so a car with live
    // bookings is retired by trash and can essentially never be
    // purged. Called only from the Trash view.
    const reason = (req.body as { reason?: unknown } | undefined)?.reason
    if (!isValidTrashReason(reason)) {
      res.status(400).send('PURGE_REASON: Purging a trashed car requires a reason of 3 to 1000 characters.')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:delete-car')
    }

    const car = await Car.findById(id)
    if (car) {
      // begin of security check
      const sessionUserId = req.user?._id
      const sessionUser = await User.findById(sessionUserId)
      const sessionAgencyId = agencySupplierId(req)
      const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
      if (!sessionUser || (isAgencyUser && car.supplier?.toString() !== sessionAgencyId)) {
        logger.error(`[car.delete] Unauthorized attempt to delete car ${car._id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot delete this car')
        return
      }
      // end of security check


      // NEW-P2-11 — a TEST car (name starts with 'TEST -') is seed
      // data and is never purged, even trashed and with no booking
      // history.
      if (isTestName(car.name)) {
        res.status(409).send(`SEED_PROTECTED: Car ${car._id.toString()} is seed data and cannot be deleted.`)
        return
      }

      if (!car.deletedAt) {
        res.status(409).send(`NOT_TRASHED: Car ${car._id.toString()} is not trashed. Trash it before purging.`)
        return
      }

      // Preserve contract and payment history. Vehicles with booking history are retired, not deleted.
      const bookingCount = await Booking.countDocuments({ car: car._id })
      if (bookingCount > 0) {
        res.status(409).send('PURGE_BLOCKED_CAR_HISTORY: This car has booking history and cannot be deleted. Mark it unavailable instead.')
        return
      }
      // Wave D (auth P3-7) — maintenance/reminder/rating/quote rows
      // referencing the car block the purge instead of orphaning.
      const [maintExpense, maintSchedule, maintWorkOrder, reminder, rating, quote, obligation] = await Promise.all([
        MaintenanceExpense.findOne({ car: car._id }).select('_id').lean(),
        MaintenanceSchedule.findOne({ car: car._id }).select('_id').lean(),
        MaintenanceWorkOrder.findOne({ car: car._id }).select('_id').lean(),
        Reminder.findOne({ car: car._id }).select('_id').lean(),
        Rating.findOne({ car: car._id }).select('_id').lean(),
        Quote.findOne({ car: car._id }).select('_id').lean(),
        // OpFix27 D: a financing/recurring obligation is money
        // history for this car; it orphaned on purge before.
        RecurringObligation.findOne({ car: car._id, active: true }).select('_id').lean(),
      ])
      const carBlocker = maintExpense ? 'maintenance expenses'
        : maintSchedule ? 'maintenance schedules'
          : maintWorkOrder ? 'maintenance work orders'
            : reminder ? 'reminders'
              : rating ? 'ratings'
                : quote ? 'quotes'
                  : obligation ? 'recurring obligations' : null
      if (carBlocker) {
        res.status(409).send(`PURGE_BLOCKED_CAR_HISTORY: This car has ${carBlocker} and cannot be deleted. Mark it unavailable instead.`)
        return
      }

      await Car.deleteOne({ _id: id })
      // D-22.8: exactly one server-log line per purged id.
      logger.info(`[car.delete] Purged car ${car._id.toString()} by user ${sessionUserId} (reason: ${(reason as string).trim()})`)

      if (car.dateBasedPrices?.length > 0) {
        await DateBasedPrice.deleteMany({ _id: { $in: car.dateBasedPrices } })
      }

      // Wave D (auth P3-7) — cover, gallery and private documents
      // all go, containment-checked like every stored filename.
      // R33: each car photo owns a private original + public
      // derivatives (+ a legacy public original pre-backfill);
      // all of them go with the purge.
      for (const image of [car.image, ...(car.images || [])].filter(Boolean) as string[]) {
        if (resolveStoredFilePath(env.CDN_CARS, image)) {
          await removeCarImageFiles(env.CDN_CARS, env.CDN_CARS_PRIVATE, image)
        }
      }
      const carFiles = [
        ...(car.documents || []).map((doc) => resolveStoredFilePath(env.CDN_CAR_DOCUMENTS, doc.file)),
      ].filter(Boolean) as string[]
      for (const file of carFiles) {
        if (await helper.pathExists(file)) {
          await asyncFs.unlink(file)
        }
      }
    } else {
      res.status(400).send('PURGE_NOT_FOUND: Car was not found.')
      return
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[car.delete] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Upload a Car image to temp folder.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createImage = async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      throw new Error('[car.createImage] req.file not found')
    }

    const filename = `${req.user?._id}_${helper.getFilenameWithoutExtension(req.file.originalname)}_${nanoid()}_${Date.now()}${path.extname(req.file.originalname)}`
    const filepath = path.join(env.CDN_TEMP_CARS, filename)

    // security check: restrict allowed extensions
    const ext = path.extname(filename)
    if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
      res.status(400).send('Invalid car image file type')
      return
    }

    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid car image file type')
      return
    }

    await asyncFs.writeFile(filepath, req.file.buffer)
    res.json(filename)
  } catch (err) {
    logger.error(`[car.createImage] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update a Car image.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateImage = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!req.file) {
      const msg = '[car.updateImage] req.file not found'
      logger.error(msg)
      res.status(400).send(msg)
      return
    }

    const { file } = req

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:update-image')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.sendStatus(204)
      return
    }
    const sessionAgencyId = agencySupplierId(req)
    const canManage = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin || car.supplier?.toString() === sessionAgencyId)
    if (!canManage) {
      res.status(403).send('Forbidden: You cannot update this car image')
      return
    }


    if (car) {
      // GA-PAR-22: a trashed car's image cannot change.
      if (car.deletedAt) {
        res.status(409).send(trashedMessage('car'))
        return
      }
      const filename = `${car._id}_${Date.now()}${path.extname(file.originalname)}`

      // security check: restrict allowed extensions
      const ext = path.extname(filename)
      if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
        res.status(400).send('Invalid car image file type')
        return
      }

      if (!contentMatchesExtension(file.buffer, ext)) {
        res.status(400).send('Invalid car image file type')
        return
      }

      // R33 (gap-hunt #2): original to the PRIVATE store, bounded
      // WebP derivatives public. The old cover is only removed
      // after the new one is stored and derivable, so a rejected
      // replacement never leaves the car coverless.
      await asyncFs.mkdir(env.CDN_CARS_PRIVATE, { recursive: true })
      const filepath = path.join(env.CDN_CARS_PRIVATE, filename)
      await asyncFs.writeFile(filepath, file.buffer)
      try {
        await generateCarImageDerivatives(filepath, env.CDN_CARS, filename)
      } catch (derivativeErr) {
        logger.warn('[car.updateImage] Car image derivative generation failed', derivativeErr)
        await removeCarImageFiles(env.CDN_CARS, env.CDN_CARS_PRIVATE, filename)
        res.status(400).send('Invalid car image file type')
        return
      }
      if (car.image && car.image !== filename) {
        await removeCarImageFiles(env.CDN_CARS, env.CDN_CARS_PRIVATE, car.image)
      }
      car.image = filename
      await car.save()
      res.json(filename)
      return
    }

    logger.error('[car.updateImage] Car not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[car.updateImage] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a Car image.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteImage = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:delete-image')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.sendStatus(204)
      return
    }
    const sessionAgencyId = agencySupplierId(req)
    const canManage = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin || car.supplier?.toString() === sessionAgencyId)
    if (!canManage) {
      res.status(403).send('Forbidden: You cannot delete this car image')
      return
    }


    if (car) {
      // GA-PAR-22: a trashed car's image cannot be deleted.
      if (car.deletedAt) {
        res.status(409).send(trashedMessage('car'))
        return
      }
      if (car.image) {
        await removeCarImageFiles(env.CDN_CARS, env.CDN_CARS_PRIVATE, car.image)
      }
      await Car.updateOne({ _id: car._id }, { $set: { image: null } })
      res.sendStatus(200)
      return
    }
    logger.error('[car.deleteImage] Car not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[car.deleteImage] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a temp Car image.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {*}
 */
export const deleteTempImage = async (req: Request, res: Response) => {
  const { image } = req.params

  try {
    // prevent null bytes
    if (image.includes('\0')) {
      res.status(400).send('Invalid filename')
      return
    }

    const sessionUser = req.user
    if (!sessionUser || !canDeleteOwnedTempFile(sessionUser, image)) {
      res.status(403).send('Forbidden')
      return
    }

    const baseDir = path.resolve(env.CDN_TEMP_CARS)
    const targetPath = path.resolve(baseDir, image)

    // critical security check: prevent directory traversal
    if (!targetPath.startsWith(baseDir + path.sep)) {
      logger.warn(`Directory traversal attempt: ${image}`)
      res.status(403).send('Forbidden')
      return
    }

    if (await helper.pathExists(targetPath)) {
      await asyncFs.unlink(targetPath)
    } else {
      // R8-500: deleting an unknown temp image is a 404, not a 500.
      res.status(404).send('Temp image not found')
      return
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[car.deleteTempImage] ${tDefault('ERROR')} ${image}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

// F5b (W2-14): the gallery / car-document gate — the platform admin, or
// the agency that owns the car (staff resolve to their agency through
// the session, exactly like the cover-image endpoints above).
const canManageCar = async (req: Request, car: env.Car | null): Promise<boolean> => {
  if (!car) {
    return false
  }
  const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
  const sessionAgencyId = agencySupplierId(req)
  return !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin || car.supplier?.toString() === sessionAgencyId)
}

/**
 * Upload one gallery image for a Car (F5b, W2-14). R33: the
 * original is preserved in the private cars store and only its
 * bounded WebP derivatives are public (like the cover); its
 * filename is appended to `car.images`
 * (cap CAR_GALLERY_MAX_IMAGES). The cover `image` is untouched.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const uploadCarImage = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Car Id not valid')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:upload-image')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.sendStatus(204)
      return
    }
    if (!(await canManageCar(req, car))) {
      res.status(403).send('Forbidden: You cannot manage this car gallery')
      return
    }
    // GA-PAR-22: a trashed car's gallery cannot change.
    if (car.deletedAt) {
      res.status(409).send(trashedMessage('car'))
      return
    }
    if (!req.file) {
      res.status(400).send('No file provided')
      return
    }

    const ext = path.extname(req.file.originalname).toLowerCase()
    if (!env.allowedImageExtensions.includes(ext)) {
      res.status(400).send('Invalid car image file type')
      return
    }
    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid car image file type')
      return
    }

    // 29 Dec 2026 (Car-Pro parity #5): optional labelled slot
    // (front/rear/left/right). No slot = plain gallery photo, exactly
    // as before. A slot upload replaces that slot's previous photo
    // (record + file), so re-shooting the front never grows the
    // gallery or leaves an orphan file.
    const slotRaw = (req.body as { slot?: unknown } | undefined)?.slot
    if (slotRaw !== undefined && slotRaw !== '' && !isCarPhotoSlot(slotRaw)) {
      res.status(400).send('Invalid car photo slot')
      return
    }
    const slot = isCarPhotoSlot(slotRaw) ? slotRaw : undefined

    const images = car.images || []
    const replacedFile = slot ? car.imageSlots?.[slot] : undefined
    const replacingStored = !!replacedFile && images.includes(replacedFile)
    if (images.length >= CAR_GALLERY_MAX_IMAGES && !replacingStored) {
      res.status(400).send(`Maximum ${CAR_GALLERY_MAX_IMAGES} gallery images`)
      return
    }

    const filename = `${car._id}_gallery_${Date.now()}_${nanoid(8)}${ext}`
    // R33 (gap-hunt #2): private original + public derivatives,
    // exactly like the cover image.
    await asyncFs.mkdir(env.CDN_CARS_PRIVATE, { recursive: true })
    const filepath = path.join(env.CDN_CARS_PRIVATE, filename)
    await asyncFs.writeFile(filepath, req.file.buffer)
    try {
      await generateCarImageDerivatives(filepath, env.CDN_CARS, filename)
    } catch (derivativeErr) {
      logger.warn('[car.uploadCarImage] Car image derivative generation failed', derivativeErr)
      await removeCarImageFiles(env.CDN_CARS, env.CDN_CARS_PRIVATE, filename)
      res.status(400).send('Invalid car image file type')
      return
    }
    if (slot) {
      const applied = applyCarPhotoSlotUpload(images, car.imageSlots || {}, slot, filename)
      car.images = applied.images
      car.imageSlots = applied.imageSlots
    } else {
      car.images = [...images, filename]
    }
    await car.save()
    if (replacedFile && replacedFile !== filename) {
      const replacedPath = path.join(env.CDN_CARS, replacedFile)
      if (await helper.pathExists(replacedPath)) {
        await asyncFs.unlink(replacedPath)
      }
    }
    res.json(filename)
  } catch (err) {
    logger.error(`[car.uploadCarImage] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete exactly one gallery image of a Car (record + stored file).
 * The cover `image` is NOT in `car.images`, so it cannot be deleted
 * through this endpoint (deleteImage owns the cover).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteCarImage = async (req: Request, res: Response) => {
  const { id, file } = req.params

  try {
    if (!helper.isValidObjectId(id) || file !== path.basename(file)) {
      res.status(400).send('Invalid gallery image reference')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:delete-gallery-image')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.sendStatus(204)
      return
    }
    if (!(await canManageCar(req, car))) {
      res.status(403).send('Forbidden: You cannot manage this car gallery')
      return
    }
    // GA-PAR-22: a trashed car's gallery cannot change.
    if (car.deletedAt) {
      res.status(409).send(trashedMessage('car'))
      return
    }

    const images = car.images || []
    if (!images.includes(file)) {
      res.sendStatus(404)
      return
    }

    // Deleting a labelled slot photo clears its label too, so a slot
    // never points at a deleted file.
    const slotRemoval = removeCarPhotoSlotFile(car.imageSlots || {}, file)
    await Car.updateOne(
      { _id: car._id },
      {
        $pull: { images: file },
        ...(slotRemoval.removedSlot
          ? { $unset: { [`imageSlots.${slotRemoval.removedSlot}`]: '' } }
          : {}),
      },
    )

    await removeCarImageFiles(env.CDN_CARS, env.CDN_CARS_PRIVATE, file)
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[car.deleteCarImage] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Upload one car document into the private car-documents store
 * (F5b, W2-14). Validation mirrors the client-document upload:
 * extension allowlist (same list as licences) + content sniffing;
 * anything else is a 400 and nothing is stored. The kind defaults to
 * `other`; an optional `expiryDate` (the document's own expiry) may be
 * supplied with the file.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const uploadCarDocument = async (req: Request, res: Response) => {
  const { id } = req.params
  const { file } = req

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Car Id not valid')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:upload-document')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.sendStatus(204)
      return
    }
    if (!(await canManageCar(req, car))) {
      res.status(403).send('Forbidden: You cannot manage this car\'s documents')
      return
    }
    // GA-PAR-22: a trashed car's documents cannot change.
    if (car.deletedAt) {
      res.status(409).send(trashedMessage('car'))
      return
    }

    if (!file) {
      res.status(400).send('No file provided')
      return
    }
    if (!file.originalname.includes('.')) {
      res.status(400).send('Invalid car document file type')
      return
    }

    const ext = path.extname(file.originalname).toLowerCase()
    if (!env.allowedLicenseExtensions.includes(ext)) {
      res.status(400).send('Invalid car document file type')
      return
    }
    if (!contentMatchesExtension(file.buffer, ext)) {
      res.status(400).send('Invalid car document file type')
      return
    }

    const rawKind = typeof req.body?.kind === 'string' ? req.body.kind.trim() : ''
    const kind = (Object.values(bookcarsTypes.CarDocumentKind) as string[]).includes(rawKind)
      ? rawKind
      : bookcarsTypes.CarDocumentKind.Other

    const rawExpiry = req.body?.expiryDate
    let expiryDate: Date | undefined
    if (rawExpiry !== undefined && rawExpiry !== null && rawExpiry !== '') {
      const parsed = new Date(rawExpiry as string)
      if (Number.isNaN(parsed.getTime())) {
        res.status(400).send('Invalid expiryDate')
        return
      }
      expiryDate = parsed
    }
    // Adjusted C: the paper file is replaced manually in car detail
    // (delete old, add new) - no expiry is forced on upload and
    // paying a due never forces an upload. An amount may ride along
    // with the new paper; expiry/amount then sync the obligation.
    const rawAmount = req.body?.amount
    let paperAmount: number | undefined
    if (rawAmount !== undefined && rawAmount !== null && rawAmount !== '') {
      paperAmount = Number(rawAmount)
      if (!Number.isFinite(paperAmount) || paperAmount < 0
        || exceedsMoneyCeiling(paperAmount, env.BASE_CURRENCY)) {
        res.status(400).send('Invalid amount')
        return
      }
    }

    await asyncFs.mkdir(env.CDN_CAR_DOCUMENTS, { recursive: true })
    const filename = `cardoc_${car._id.toString()}_${nanoid(12)}${ext}`
    const filepath = path.join(env.CDN_CAR_DOCUMENTS, filename)
    await asyncFs.writeFile(filepath, file.buffer)

    // Sync with the car-level date for known kinds: a renewed upload
    // moves the car date; an upload without a date inherits it.
    const kindField = CAR_DOCUMENT_KIND_FIELDS[kind]
    if (kindField) {
      if (expiryDate) {
        car[kindField] = expiryDate
        for (const doc of car.documents || []) {
          if (doc.kind === kind) {
            doc.expiryDate = expiryDate
          }
        }
        car.markModified('documents')
      } else if (car[kindField]) {
        expiryDate = car[kindField]
      }
    }

    const amountField = CAR_DOCUMENT_KIND_AMOUNT_FIELDS[kind]
    if (amountField && paperAmount !== undefined) {
      car[amountField] = paperAmount
    }

    const document: bookcarsTypes.CarDocument = {
      kind,
      file: filename,
      originalName: path.basename(file.originalname).slice(0, 255),
      expiryDate,
      uploadedAt: new Date(),
    }
    car.documents = [...(car.documents || []), document]
    await car.save()
    if (kindField || amountField) {
      await syncCarPaperObligations(car)
    }
    res.json(document)
  } catch (err) {
    logger.error(`[car.uploadCarDocument] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete exactly one car document (record + stored file); the car's
 * other documents are untouched.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteCarDocument = async (req: Request, res: Response) => {
  const { id, file } = req.params

  try {
    if (!helper.isValidObjectId(id) || file !== path.basename(file)) {
      res.status(400).send('Invalid document reference')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:delete-document')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.sendStatus(204)
      return
    }
    if (!(await canManageCar(req, car))) {
      res.status(403).send('Forbidden: You cannot manage this car\'s documents')
      return
    }
    // GA-PAR-22: a trashed car's documents cannot be deleted.
    if (car.deletedAt) {
      res.status(409).send(trashedMessage('car'))
      return
    }

    const documents = car.documents || []
    const target = documents.find((doc) => doc.file === file)
    if (!target) {
      res.sendStatus(404)
      return
    }

    await Car.updateOne({ _id: car._id }, { $pull: { documents: { file } } })

    const filepath = path.join(env.CDN_CAR_DOCUMENTS, target.file)
    if (await helper.pathExists(filepath)) {
      await asyncFs.unlink(filepath)
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[car.deleteCarDocument] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get a Car by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCar = async (req: Request, res: Response) => {
  const { id, language } = req.params

  try {
    // R20 — a malformed id is a 400, never a CastError 500.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      sendApiError(req, res, 400, 'INVALID_CAR_ID')
      return
    }
    const car = await Car.findById(id)
      .populate<{ supplier: env.UserInfo }>('supplier')
      .populate<{ dateBasedPrices: env.DateBasedPrice[] }>('dateBasedPrices')
      .populate<{ locations: env.LocationInfo[] }>({
        path: 'locations',
        populate: {
          path: 'values',
          model: 'LocationValue',
        },
      })
      .lean()

    if (car) {
      // GA-PAR-22: `getCar` is public, so a trashed car is returned
      // only to the owning agency / platform admin; every other
      // caller (public, foreign agency) gets a silent 204. The route
      // carries `authJwt.verifyTokenOptional` so `req.user` is set
      // when a session exists and absent for public callers.
      const sessionUser = req.user
      const sessionAgencyId = agencySupplierId(req)
      // Opfix27 C: an orphan car (supplier user deleted) populates
      // supplier as null - the old code crashed on car.supplier._id.
      // It is not public work (no agency to book with) and no agency
      // caller owns it, so only the platform admin sees it, with a
      // truthful placeholder; everyone else keeps the silent 204.
      const supplierDoc = (car.supplier || null) as typeof car.supplier | null
      const isAgencyCaller = !!sessionUser
        && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
        && !!supplierDoc?._id
        && supplierDoc._id.toString() === sessionAgencyId
      const isAdminCaller = sessionUser?.type === bookcarsTypes.UserType.Admin
      if (!supplierDoc && !isAdminCaller) {
        res.sendStatus(204)
        return
      }
      if (car.deletedAt && !isAgencyCaller && !isAdminCaller) {
        res.sendStatus(204)
        return
      }
      // R30: a fully hidden supplier's car is not public at all;
      // a non-listed (seed/test) supplier's car stays bookable with
      // its identity masked below. Agency/admin callers see all.
      if (supplierDoc && isSupplierFullyHidden(supplierDoc) && !isAgencyCaller && !isAdminCaller) {
        res.sendStatus(204)
        return
      }

      // Opfix27 C: recover the orphan supplier id (populate nulled
      // it) only on the rare admin-orphan path.
      const orphanSupplierId = supplierDoc
        ? undefined
        : (await Car.findById(id).select('supplier').lean())?.supplier
      const {
        _id,
        fullName,
        avatar,
        payLater,
        licenseRequired,
        priceChangeRate,
      } = supplierDoc ?? {
        _id: orphanSupplierId,
        fullName: '',
        avatar: undefined,
        payLater: undefined,
        licenseRequired: undefined,
        priceChangeRate: undefined,
      } as typeof car.supplier
      car.supplier = {
        _id,
        fullName,
        avatar,
        payLater,
        licenseRequired,
        priceChangeRate,
        publiclyListed: supplierDoc?.publiclyListed,
      }
      ;(car as unknown as Record<string, unknown>).supplierMissing = !supplierDoc
      ;(car as unknown as Record<string, unknown>).identityMissing = !String(car.name ?? '').trim()
        && !String(car.licensePlate ?? '').trim()
      if (!isAgencyCaller && !isAdminCaller) {
        maskSupplierIdentity(car.supplier, env.WEBSITE_NAME)
      }
      delete car.supplier.publiclyListed

      for (const location of car.locations) {
        location.name = (location.values.filter((value) => value.language === language)[0]
          || location.values[0])?.value || ''
      }

      // R10-C11 — the agency's flat one-way fee, a public-safe
      // single number, so checkout can show it before the server
      // prices it (the server remains authoritative).
      const returnSettings = await AgencyReturnSettings.findOne({ supplier: car.supplier._id }).select('oneWayFee').lean()
      ;(car as unknown as Record<string, unknown>).oneWayFee = Number(returnSettings?.oneWayFee || 0)
      // 22 Dec arrears: recorded Loan payment total for the car-form
      // schedule summary. Agency/admin only - getCar is public and
      // the agency's loan payments are not public data.
      if ((isAgencyCaller || isAdminCaller) && car.financing && car.financing.type !== bookcarsTypes.CarFinancingType.Cash) {
        const paidByCar = await getFinancingPaidByCar([car._id])
        ;(car as unknown as Record<string, unknown>).financingPaidAmount = paidByCar.get(car._id.toString()) || 0
      }
      if (!canSeeCarCredit(req) || (!isAgencyCaller && !isAdminCaller)) {
        stripCarCredit(car as unknown as Record<string, unknown>)
      }
      const canReadDocuments = isAdminCaller
        || (isAgencyCaller && (sessionUser?.type === bookcarsTypes.UserType.Supplier
          || hasAgencyPermission(req.agency, AgencyPermission.ReadPrivateDocuments)))
      if (!canReadDocuments) {
        // Private papers never leave with the public car payload,
        // nor to agency staff without the documents permission
        // (mechanic/accountant) now that staff carry agency context.
        delete (car as unknown as Record<string, unknown>).documents
      }
      // Paper rows with separate Paid / Paper chips (agency only).
      if (isAgencyCaller || isAdminCaller) {
        const obligations = await RecurringObligation.find({
          car: car._id, active: true,
        }).select('kind autoSource amount firstDueDate').lean()
        const specs = [
          { kind: 'insurance', docKind: 'insurance', expiry: car.insuranceExpiryDate, amount: car.insuranceAmount, autoSource: 'car:insurance' },
          { kind: 'vignette', docKind: 'vignette', expiry: car.vignetteExpiryDate, amount: car.vignetteAmount, autoSource: 'car:vignette' },
          { kind: 'visite', docKind: 'technicalInspection', expiry: car.technicalInspectionExpiryDate, amount: car.technicalInspectionAmount, autoSource: 'car:visite' },
          { kind: 'gps', docKind: 'gps', expiry: car.gpsExpiryDate, amount: car.gpsAmount, autoSource: 'car:gps' },
          { kind: 'other', docKind: 'other', expiry: car.otherDocumentExpiryDate, amount: undefined, autoSource: '' },
        ] as const
        const paperRows: bookcarsTypes.CarPaperRow[] = []
        for (const spec of specs) {
          const obligation = obligations.find((row) => row.autoSource === spec.autoSource)
          const lastExpense = obligation
            ? await MaintenanceExpense.findOne({
              recurringKey: `obl:${obligation._id.toString()}`,
            }).sort({ date: -1 }).select('date amount paidAmount').lean()
            : null
          const expiryTime = spec.expiry ? new Date(spec.expiry).getTime() : null
          paperRows.push({
            kind: spec.kind,
            expiryDate: spec.expiry || undefined,
            amount: canSeeCarCredit(req) ? spec.amount : undefined,
            nextDueDate: obligation?.firstDueDate,
            lastExpense: lastExpense
              ? {
                _id: lastExpense._id.toString(),
                date: lastExpense.date,
                // Fix round 2: amounts are Owner/Manager only,
                // including through the last-expense evidence.
                amount: canSeeCarCredit(req) ? lastExpense.amount : undefined,
                paidAmount: canSeeCarCredit(req) ? lastExpense.paidAmount || 0 : undefined,
              }
              : null,
            superCategory: bookcarsHelper.carExpenseSuperCategory({
              autoSource: spec.autoSource || undefined,
            }),
            paid: !!lastExpense
              && Number(lastExpense.paidAmount || 0) >= Number(lastExpense.amount || 0) - 0.005
              && expiryTime !== null
              && new Date(lastExpense.date).getTime() <= expiryTime,
            paperFiled: (car.documents || []).some((doc) => doc.kind === spec.docKind
              && doc.expiryDate
              && expiryTime !== null
              && new Date(doc.expiryDate).getTime() >= expiryTime
              && expiryTime > Date.now()),
            dateMissing: !spec.expiry,
            status: !spec.expiry
              ? 'missing'
              : expiryTime !== null && expiryTime < Date.now()
                ? 'expired'
                : 'ok',
          })
        }
        ;(car as unknown as Record<string, unknown>).paperRows = paperRows
      }

      // R29 residual: this door is public (verifyTokenOptional), so
      // an anonymous / customer / foreign-agency caller who knows a
      // car id must get the same allowlisted row as frontend-cars -
      // before this it stripped only credit + documents and still
      // handed out insurancePolicyNumber/Provider/Type, franchise
      // amounts, lastKnownLocation(+At), paper expiries,
      // garage/service/odometer. The allowlist carries everything
      // checkout reads (prices/deposit/options, oneWayFee,
      // operationalStatus, populated locations, supplier
      // payLater/licenseRequired/priceChangeRate - identity already
      // masked above). Owning-agency and platform-admin rows are
      // byte-unchanged: counter franchise/insurance defaults,
      // mechanic service/garage and the car form all read them here.
      if (!isAgencyCaller && !isAdminCaller) {
        res.json(publicCarRow(car as unknown as Record<string, unknown>))
        return
      }

      res.json(car)
      return
    }
    logger.error('[car.getCar] Car not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[car.getCar] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R9-61 - reserved periods for one car (upcoming only): the date
 * pickers in the admin create flow and the customer car card show
 * which ranges are already taken instead of a bare picker. Same
 * conflict set as the create-time check (reservation predicate +
 * live Pending drafts), so what the picker shows as reserved is
 * exactly what a new booking would 409 on. Public read (same as
 * getCar): from/to/status only, no customer data. R31 (gap-hunt
 * #2): the booking reference is half of the guest credential
 * pair (reference + driver email), so it is returned ONLY to
 * the owning agency / platform admin - never to anonymous,
 * customer or foreign-agency callers. A fully-hidden supplier's
 * calendar is not public either (same rule as getCar: silent
 * 204); a seed-name supplier's cars stay bookable, so their
 * periods stay public without references.
 * `?exclude=<bookingId>` drops one booking (the row being edited).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCarReservedPeriods = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid car')
      return
    }
    const car = await Car.findOne({ _id: id, deletedAt: null })
      .select('_id supplier')
      .populate<{ supplier: env.UserInfo }>('supplier', 'publiclyListed')
      .lean()
    if (!car) {
      res.status(404).send('Car not found')
      return
    }
    // R31 (gap-hunt #2): mirror getCar's caller split exactly -
    // owning agency (supplier/staff of this car's agency) and
    // platform admin see the calendar in full; everyone else
    // gets no references, and a fully-hidden (or orphan) car's
    // calendar is a silent 204, never a public booking list.
    const sessionUser = req.user
    const supplierDoc = (car.supplier || null) as typeof car.supplier | null
    const isAgencyCaller = !!sessionUser
      && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
      && !!supplierDoc?._id
      && supplierDoc._id.toString() === agencySupplierId(req)
    const isAdminCaller = sessionUser?.type === bookcarsTypes.UserType.Admin
    if ((!supplierDoc || isSupplierFullyHidden(supplierDoc)) && !isAgencyCaller && !isAdminCaller) {
      res.sendStatus(204)
      return
    }
    const includeReference = isAgencyCaller || isAdminCaller
    const now = new Date()
    const exclude = typeof req.query.exclude === 'string' && mongoose.isValidObjectId(req.query.exclude)
      ? new mongoose.Types.ObjectId(req.query.exclude)
      : null
    const periods = await Booking.find({
      ...(exclude ? { _id: { $ne: exclude } } : {}),
      car: new mongoose.Types.ObjectId(id),
      deletedAt: null,
      to: { $gte: now },
      $or: [...reservationStatusOr(now), { status: bookcarsTypes.BookingStatus.Pending }],
      lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled] },
    }).select('from to status reference').sort({ from: 1 }).limit(50).lean()
    // R36 (gap-hunt #1): closure/car blocks ride along so the
    // calendar can show the band. Public callers get scope +
    // reason only; the free-text label is agency-internal.
    const blocks = await DateBlock.find({
      // Orphan car (no supplier): an impossible id, never undefined
      // (undefined would drop the filter and leak other agencies' blocks).
      supplier: supplierDoc?._id ?? new mongoose.Types.ObjectId(),
      to: { $gte: now },
      $or: [{ scope: 'agency' }, { scope: 'car', car: new mongoose.Types.ObjectId(id) }],
    }).select('scope reason label from to').sort({ from: 1 }).limit(50).lean()
    res.json({
      periods: periods.map((period) => ({
        from: period.from,
        to: period.to,
        status: period.status,
        ...(includeReference ? { reference: period.reference } : {}),
      })),
      blocks: blocks.map((block) => ({
        scope: block.scope,
        reason: block.reason,
        from: block.from,
        to: block.to,
        ...(includeReference ? { label: block.label } : {}),
      })),
    })
  } catch (err) {
    logger.error(`[car.getCarReservedPeriods] ${tDefault('ERROR')} ${req.params.id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Cars.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCars = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetCarsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 2000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    if (!body || typeof body !== 'object' || (body.suppliers !== undefined && (!Array.isArray(body.suppliers) || body.suppliers.some((id) => !mongoose.Types.ObjectId.isValid(id))))) {
      sendApiError(req, res, 400, 'INVALID_CAR_FILTERS')
      return
    }
    const agencyId = agencySupplierId(req)
    const suppliers = req.user?.type !== bookcarsTypes.UserType.Admin && agencyId
      ? [new mongoose.Types.ObjectId(agencyId)]
      : body.suppliers!.map((id) => new mongoose.Types.ObjectId(id))
    const {
      carType,
      gearbox,
      mileage,
      deposit,
      availability,
      fleetStatus,
      fuelPolicy,
      carSpecs,
      ranges,
      multimedia,
      rating,
      seats,
    } = body
    // Fleet statuses (scorecard #15): the status filter takes one of the
    // four derived statuses; anything else is a 400.
    if (fleetStatus !== undefined && !isFleetStatus(fleetStatus)) {
      sendApiError(req, res, 400, 'INVALID_FLEET_STATUS')
      return
    }
    // Opfix27 C: with no keyword the base match is exactly the
    // dashboard denominator's universe (live cars in scope). The old
    // unconditional name/plate $regex clause hid name/plate-less
    // live cars (Mongo $regex never matches missing/null), so the
    // dashboard counted cars the Cars list could not show.
    const adminAggregate = req.user?.type === bookcarsTypes.UserType.Admin && suppliers.length === 0
    const $match: mongoose.QueryFilter<bookcarsTypes.Car> = {
      $and: buildCarListBaseConditions({
        keyword: String(req.query.s || ''),
        supplierIds: suppliers,
        adminAggregate,
      }) as mongoose.QueryFilter<bookcarsTypes.Car>['$and'],
    }

    // GA #9 slice 2 - branch scope on the fleet list: scoped staff
    // see cars serving their branches only. Unscoped adds no
    // clause (pre-#9 list unchanged); counts below derive from the
    // same $match, so they stay truthful for the scoped view.
    const scope = locationScope(req.agency)
    if (scope) {
      const scopeIds = scope.map((id) => new mongoose.Types.ObjectId(id))
      $match.$and!.push({ locations: { $in: scopeIds } })
    }

    // OpFix26 A fleet audit: every value selected = no filter. As a
    // $in, the Cars page default (all values) hid live cars whose
    // field is unset/legacy while dashboard/reports/suppliers counted
    // them (0/2 vs Cars 1). A partial selection still filters exactly.
    if (fuelPolicy && !isAllEnumValuesSelected(fuelPolicy, Object.values(bookcarsTypes.FuelPolicy))) {
      $match.$and!.push({ fuelPolicy: { $in: fuelPolicy } })
    }

    if (carSpecs) {
      if (carSpecs.aircon) {
        $match.$and!.push({ aircon: true })
      }
      if (carSpecs.moreThanFourDoors) {
        $match.$and!.push({ doors: { $gt: 4 } })
      }
      if (carSpecs.moreThanFiveSeats) {
        $match.$and!.push({ seats: { $gt: 5 } })
      }
    }

    if (carType && !isAllEnumValuesSelected(carType, Object.values(bookcarsTypes.CarType))) {
      $match.$and!.push({ type: { $in: carType } })
    }

    if (gearbox && !isAllEnumValuesSelected(gearbox, Object.values(bookcarsTypes.GearboxType))) {
      $match.$and!.push({ gearbox: { $in: gearbox } })
    }

    if (mileage) {
      if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Limited) {
        $match.$and!.push({ mileage: { $gt: -1 } })
      } else if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Unlimited) {
        $match.$and!.push({ mileage: -1 })
      } else if (mileage.length === 0) {
        res.json([{ resultData: [], pageInfo: [], fleetStatusCounts: emptyFleetStatusCounts() }])
        return
      }
    }

    if (deposit && deposit > -1) {
      $match.$and!.push({ deposit: { $lte: deposit } })
    }

    if (Array.isArray(availability)) {
      if (availability.length === 1 && availability[0] === bookcarsTypes.Availablity.Available) {
        // F5b (W2-08): the legacy "Available" filter keyed off the raw
        // `available` boolean alone, so a maintenance/stopped car with
        // available: true leaked into "Available" results. The derived
        // fleet-status filter already excludes them (see the 'available'
        // branch below); the legacy filter now applies the same rule.
        $match.$and!.push({ available: true, operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] } })
      } else if (availability.length === 1
        && availability[0] === bookcarsTypes.Availablity.Unavailable) {
        $match.$and!.push({ available: false })
      } else if (availability.length === 0) {
        res.json([{ resultData: [], pageInfo: [], fleetStatusCounts: emptyFleetStatusCounts() }])
        return
      }
    }

    if (ranges && !isAllEnumValuesSelected(ranges, Object.values(bookcarsTypes.CarRange))) {
      $match.$and!.push({ range: { $in: ranges } })
    }

    if (multimedia && multimedia.length > 0) {
      for (const multimediaOption of multimedia) {
        $match.$and!.push({ multimedia: multimediaOption })
      }
    }

    if (rating && rating > -1) {
      $match.$and!.push({ rating: { $gte: rating } })
    }

    if (seats) {
      if (seats > -1) {
        if (seats === 6) {
          $match.$and!.push({ seats: { $gt: 5 } })
        } else {
          $match.$and!.push({ seats })
        }
      }
    }

    // Fleet statuses (scorecard #15): counts + rented set over the SAME
    // filtered set as the list, BEFORE the fleetStatus filter is applied
    // (so switching filters keeps the counts stable and the counts
    // always match the rows the list can show).
    const { counts: fleetStatusCounts, rentedCarIds } = await fleetStatusForList($match.$and || [], suppliers)

    if (fleetStatus) {
      if (fleetStatus === 'maintenance') {
        $match.$and!.push({ operationalStatus: bookcarsTypes.CarOperationalStatus.Maintenance })
      } else if (fleetStatus === 'stopped') {
        $match.$and!.push({ operationalStatus: bookcarsTypes.CarOperationalStatus.Stopped })
      } else if (fleetStatus === 'rented') {
        // Scorecard #15 FIX: aggregate $match does NOT cast strings to
        // ObjectId, so the rented ids must be ObjectIds here (the counts
        // path uses countDocuments, which casts, and stayed correct).
        $match.$and!.push({ operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] }, _id: { $in: [...rentedCarIds].map((id) => new mongoose.Types.ObjectId(id)) } })
      } else {
        // 'available': in service, available, WITHOUT a live booking.
        $match.$and!.push({ operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] }, available: true, _id: { $nin: [...rentedCarIds].map((id) => new mongoose.Types.ObjectId(id)) } })
      }
    }

    const data = await Car.aggregate(
      [
        { $match },
        // Opfix27 C: carry the pre-lookup supplier id so an orphan
        // car (supplier user deleted) keeps its truthful placeholder
        // id after the preserving unwind below.
        { $addFields: { _supplierId: '$supplier' } },
        {
          $lookup: {
            from: 'User',
            localField: 'supplier',
            foreignField: '_id',
            as: 'supplier',
          },
        },
        // Opfix27 C: preserveNullAndEmptyArrays - a live car whose
        // supplier no longer exists must still appear in the admin
        // Cars list (the dashboard counts it); normalizeCarListRow
        // labels it supplierMissing instead of the row vanishing.
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: true } },
        // {
        //   $lookup: {
        //     from: 'Location',
        //     let: { locations: '$locations' },
        //     pipeline: [
        //       {
        //         $match: {
        //           $expr: { $in: ['$_id', '$$locations'] },
        //         },
        //       },
        //     ],
        //     as: 'locations',
        //   },
        // },
        {
          $facet: {
            resultData: [
              { $sort: { updatedAt: -1, _id: 1 } },
              { $skip: (page - 1) * size },
              { $limit: size },
            ],
            pageInfo: [
              {
                $group: {
                  _id: null,
                  totalRecords: { $sum: 1 },
                },
              },
            ],
          },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    // const data = await Car.aggregate(
    //   [
    //     { $match },
    //     {
    //       $lookup: {
    //         from: 'User',
    //         let: { userId: '$supplier' },
    //         pipeline: [
    //           {
    //             $match: {
    //               $expr: { $eq: ['$_id', '$$userId'] },
    //             },
    //           },
    //         ],
    //         as: 'supplier',
    //       },
    //     },
    //     { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: false } },
    //     // {
    //     //   $lookup: {
    //     //     from: 'Location',
    //     //     let: { locations: '$locations' },
    //     //     pipeline: [
    //     //       {
    //     //         $match: {
    //     //           $expr: { $in: ['$_id', '$$locations'] },
    //     //         },
    //     //       },
    //     //     ],
    //     //     as: 'locations',
    //     //   },
    //     // },
    //     {
    //       $facet: {
    //         resultData: [{ $sort: { updatedAt: -1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
    //         // resultData: [{ $sort: { dailyPrice: 1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
    //         pageInfo: [
    //           {
    //             $count: 'totalRecords',
    //           },
    //         ],
    //       },
    //     },
    //   ],
    //   { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    // )

    // R13-CX-01 — the card prices the one-way fee from the list row,
    // so getCars attaches the agency's flat fee per car the same way
    // getCar does (R10-C11); the card only adds it when the search's
    // drop-off differs from pickup. One query for the whole page,
    // not one per car. (Aggregate rows are untyped, so the supplier
    // ids are cast; the lean() rows are cast too — mongoose's
    // inferred lean union exposes no properties.)
    const supplierIds: mongoose.Types.ObjectId[] = [...new Set(
      (data[0].resultData
        .map((car) => (car.supplier?._id ?? car._supplierId) as mongoose.Types.ObjectId | null) as Array<mongoose.Types.ObjectId | null>)
        .filter((id): id is mongoose.Types.ObjectId => !!id),
    )]
    const settingsRows = (await AgencyReturnSettings.find({ supplier: { $in: supplierIds } }).lean()) as unknown as { supplier: mongoose.Types.ObjectId; oneWayFee: number }[]
    const oneWayFeeBySupplier = new Map(
      settingsRows.map((settings): [string, number] => [settings.supplier.toString(), Number(settings.oneWayFee || 0)]),
    )

    // 22 Dec arrears: recorded Loan payment totals for financed cars
    // on this page, one aggregate for the page (dashboard credit
    // queue derives arrears from it). Missing car = 0 recorded.
    const financedCarIds = data[0].resultData
      .filter((car) => car.financing && car.financing.type !== bookcarsTypes.CarFinancingType.Cash)
      .map((car) => car._id)
    const financingPaidByCar = await getFinancingPaidByCar(financedCarIds)

    for (const car of data[0].resultData) {
      // Opfix27 C: trims the supplier shape, or keeps an orphan row
      // with a placeholder + supplierMissing / identityMissing flags.
      normalizeCarListRow(car)
      car.oneWayFee = oneWayFeeBySupplier.get(car.supplier._id?.toString()) || 0
      if (car.financing && car.financing.type !== bookcarsTypes.CarFinancingType.Cash) {
        car.financingPaidAmount = financingPaidByCar.get(car._id.toString()) || 0
      }
      if (!canSeeCarCredit(req)) {
        stripCarCredit(car as unknown as Record<string, unknown>)
        delete (car as unknown as Record<string, unknown>).documents
      }
      // R29 residual ruling: the bulk fleet list masks policy /
      // franchise / GPS for CounterAgent / Mechanic / Accountant
      // (no proven need on this door - see POLICY_FRANCHISE_GPS_FIELDS
      // in utils/carPublicRow; mechanic keeps service/garage, counter
      // re-reads the chosen car via agency getCar for franchise
      // defaults). ReadOnly (audit role), Owner, Manager and Admin
      // rows are unchanged.
      if (req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent
        || req.agency?.role === bookcarsTypes.AgencyRole.Mechanic
        || req.agency?.role === bookcarsTypes.AgencyRole.Accountant) {
        stripPolicyFranchiseGps(car as unknown as Record<string, unknown>)
      }
      // GA-PAR-22: lists carry the trash scalars but never the history (§3).
      delete (car as Record<string, unknown>).trashHistory
      // Fleet statuses (scorecard #15): derived display status of the
      // row (`unavailable` rows carry none — they belong to none of the
      // four counted statuses).
      const fleetStatusOfCar = deriveFleetStatus(car, rentedCarIds)
      if (fleetStatusOfCar !== 'unavailable') {
        car.fleetStatus = fleetStatusOfCar
      }
    }
    ;(data[0] as bookcarsTypes.ResultData<bookcarsTypes.Car>).fleetStatusCounts = fleetStatusCounts

    res.json(data)
  } catch (err) {
    logger.error(`[car.getCars] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Cars by Supplier and pick-up Location.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getBookingCars = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetBookingCarsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const agencyId = agencySupplierId(req)
    const supplierId = req.user?.type !== bookcarsTypes.UserType.Admin && agencyId ? agencyId : body?.supplier
    if (!supplierId || !mongoose.Types.ObjectId.isValid(supplierId) || !body?.pickupLocation || !mongoose.Types.ObjectId.isValid(body.pickupLocation)) {
      sendApiError(req, res, 400, 'INVALID_SUPPLIER_OR_PICKUP_LOCATION')
      return
    }
    const supplier = new mongoose.Types.ObjectId(supplierId)
    const pickupLocation = new mongoose.Types.ObjectId(body.pickupLocation)
    const keyword = escapeStringRegexp(String(req.query.s || ''))
    const options = 'i'

    const cars = await Car.aggregate(
      [
        {
          $lookup: {
            from: 'User',
            let: { userId: '$supplier' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$_id', '$$userId'] },
                },
              },
            ],
            as: 'supplier',
          },
        },
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: false } },
        {
          $match: {
            $and: [
              { 'supplier._id': supplier },
              { locations: pickupLocation },
              // GA-PAR-22: a trashed car cannot be selected for a booking.
              { deletedAt: null },
              { available: true },
              // Scorecard #15: maintenance/stopped cars are never offered
              // in the booking-create picker (legacy cars have no stored
              // status, so null stays bookable); the 403 refusal at submit
              // remains the enforcement backstop.
              { operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] } },
              // Full-process 25 Dec 2026: operators search the plate
              // they see in the yard, not only the model name (the
              // client picker already matches phone/CIN/licence).
              {
                $or: [
                  { name: { $regex: keyword, $options: options } },
                  { licensePlate: { $regex: keyword, $options: options } },
                ],
              },
            ],
          },
        },
        { $sort: { name: 1, _id: 1 } },
        { $skip: (page - 1) * size },
        { $limit: size },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    // R29 car-leak (gap-hunt #1): this picker door returned the whole
    // car document, so Mechanic / CounterAgent / Accountant /
    // ReadOnly read financing, GPS location, insurance policy,
    // franchise/paper fields and the private documents array here
    // although getCars strips them. Non-credit-privileged callers
    // now get the shared public allowlist row (the picker re-reads
    // the chosen car through getCar for franchise/insurance
    // defaults); Owner / Manager / Admin rows are unchanged.
    const creditPrivileged = canSeeCarCredit(req)
    const rows = cars.map((car) => {
      const { _id, fullName, avatar, priceChangeRate } = car.supplier
      car.supplier = { _id, fullName, avatar, priceChangeRate }
      return creditPrivileged ? car : publicCarRow(car)
    })

    res.json(rows)
  } catch (err) {
    logger.error(`[car.getBookingCars] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get the live fleet summary for the homepage claims (UX-02 / UX-04).
 * Public, no auth: only aggregate counts, no per-car data. Same
 * visibility as the storefront search - bookable cars only (available,
 * in service, not trashed, not fully-booked, not coming-soon).
 * R13-CX-06: fullyBooked / comingSoon are excluded like
 * getFrontendCars - a car out on a booking or not yet bookable is
 * still part of the fleet, but it is not a bookable car for the
 * "N cars" claim. mileage -1 is unlimited (helper.getMileage);
 * minMileage is the smallest limited allowance, null when every car
 * is unlimited.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getFrontendFleetSummary = async (req: Request, res: Response) => {
  try {
    // R30 (gap-hunt #1) - count in the DB, never load the fleet: this
    // used to fetch every bookable car row to count/filter/min in JS
    // (with a spread-Math.min stack risk at very large fleets). One
    // $facet aggregate answers total / unlimited / smallest limited
    // allowance; semantics are byte-identical (mileage -1 unlimited,
    // limited = mileage > -1, minMileage null when no limited car,
    // empty fleet = 0/0/null via the empty facet arrays).
    const [summary] = await Car.aggregate([
      {
        $match: {
          available: true,
          operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] },
          deletedAt: null,
          // R13-CX-06 - same bookability exclusions as getFrontendCars:
          // a fully-booked or coming-soon car is not bookable, so it must
          // not count toward the homepage "N cars" trust-strip claim.
          fullyBooked: { $in: [false, null] },
          comingSoon: { $in: [false, null] },
        },
      },
      {
        $facet: {
          total: [{ $count: 'n' }],
          unlimited: [{ $match: { mileage: -1 } }, { $count: 'n' }],
          minLimited: [
            { $match: { mileage: { $gt: -1 } } },
            { $group: { _id: null, minMileage: { $min: '$mileage' } } },
          ],
        },
      },
    ])

    const totalCars = summary?.total?.[0]?.n ?? 0
    const unlimitedCars = summary?.unlimited?.[0]?.n ?? 0
    const minMileage = summary?.minLimited?.[0]?.minMileage ?? null

    res.json({
      totalCars,
      unlimitedCars,
      allUnlimitedMileage: totalCars > 0 && unlimitedCars === totalCars,
      minMileage,
    })
  } catch (err) {
    logger.error(`[car.getFrontendFleetSummary] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Cars available for rental.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getFrontendCars = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetCarsPayload } = req
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    // R10-C20 / C NEW-07 — validated BEFORE the mapping below: a
    // non-array suppliers (or an invalid pickupLocation) used to throw
    // inside the mapping and come back as a bare 400 'Internal Error: '.
    if (body.suppliers !== undefined && (!Array.isArray(body.suppliers)
      || !body.suppliers.every((id) => mongoose.isValidObjectId(id)))) {
      sendApiError(req, res, 400, 'INVALID_SUPPLIERS_FILTER')
      return
    }
    if (!mongoose.isValidObjectId(body.pickupLocation)) {
      sendApiError(req, res, 400, 'INVALID_PICKUP_LOCATION')
      return
    }
    // R13-CX-07 — server-side sort: the client used to sort only the
    // loaded page, which is wrong once the fleet exceeds one page.
    // '' (or absent) keeps the historical default (dailyPrice asc).
    // Anything else is a named 400, like the other filters above.
    // (body.sort: the destructure below has not run yet, so the bare
    // name would throw a TDZ ReferenceError on every call.)
    if (body.sort !== undefined && body.sort !== '' && body.sort !== 'price-asc' && body.sort !== 'price-desc' && body.sort !== 'rating') {
      sendApiError(req, res, 400, 'INVALID_SORT')
      return
    }
    // R30: an absent/empty supplier filter means "every publicly
    // bookable supplier" resolved server-side. The storefront used
    // to pass every id from /api/all-suppliers; that endpoint no
    // longer exposes a non-listed (seed/test) supplier, and search
    // must not empty out because of it. Fully hidden suppliers
    // (publiclyListed=false) are excluded here and in the lookup.
    const suppliers = body.suppliers && body.suppliers.length > 0
      ? body.suppliers.map((id) => new mongoose.Types.ObjectId(id))
      : (await User.find({
        type: bookcarsTypes.UserType.Supplier,
        blacklisted: false,
        publiclyListed: { $ne: false },
      }).select('_id').lean()).map((supplier) => supplier._id)
    const pickupLocation = new mongoose.Types.ObjectId(body.pickupLocation)
    const {
      carType,
      gearbox,
      mileage,
      fuelPolicy,
      deposit,
      carSpecs,
      ranges,
      multimedia,
      rating,
      seats,
      sort,
      from,
      to,
      includeAlreadyBookedCars,
      includeComingSoonCars,
    } = body

    // R10-C20 / C NEW-07 — a non-array filter used to reach Mongo
    // ($in needs an array) and come back as a bare 400 'Internal Error:
    // ', and an empty carType / gearbox array silently matched nothing.
    // Empty now means 'no filter'; a non-array is a named 400. The
    // deliberate mileage.length === 0 -> empty-list branch below is
    // unchanged.
    for (const [name, value] of [
      ['carType', carType],
      ['gearbox', gearbox],
      ['fuelPolicy', fuelPolicy],
      ['ranges', ranges],
      ['mileage', mileage],
      ['multimedia', multimedia],
    ] as const) {
      if (value !== undefined && !Array.isArray(value)) {
        res.status(400).send(`Invalid ${name} filter`)
        return
      }
    }

    if (!from) {
      throw new Error('from date is required')
    }

    if (!to) {
      throw new Error('to date is required')
    }

    if (new Date(from) >= new Date(to)) {
      res.status(400).send('Invalid rental dates')
      return
    }
    // R10-C06 — the booking settings are enforced server-side in
    // search too (lead time, minimum duration, hour window).
    const windowError = await validateBookingWindow(new Date(from), new Date(to))
    if (windowError) {
      res.status(400).send(windowError)
      return
    }

    // Include pickupLocation and child locations in search results
    const locIds = await Location.find({
      $or: [
        { _id: pickupLocation },
        { parentLocation: pickupLocation },
      ],
    }).select('_id').lean()

    const locationIds = locIds.map((loc) => loc._id)

    const $match: mongoose.QueryFilter<bookcarsTypes.Car> = {
      $and: [
        { supplier: { $in: suppliers } },
        // { locations: pickupLocation },
        { locations: { $in: locationIds } },
        { available: true },
        { fullyBooked: { $in: [false, null] } },
        // Fleet statuses (scorecard #15): the public site never shows a
        // car in maintenance or stopped (absent = legacy inService).
        { operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] } },
        // GA-PAR-22: the public site never shows a trashed car.
        { deletedAt: null },
      ],
    }

    // R10-C20 — an empty type / gearbox array is 'no filter', not
    // '$in: []' (which matches nothing).
    if (carType && carType.length > 0) {
      $match.$and!.push({ type: { $in: carType } })
    }
    if (gearbox && gearbox.length > 0) {
      $match.$and!.push({ gearbox: { $in: gearbox } })
    }

    if (!includeAlreadyBookedCars) {
      $match.$and!.push({ $or: [{ fullyBooked: false }, { fullyBooked: null }] })
    }

    if (!includeComingSoonCars) {
      $match.$and!.push({ $or: [{ comingSoon: false }, { comingSoon: null }] })
    }

    if (fuelPolicy && fuelPolicy.length > 0) {
      $match.$and!.push({ fuelPolicy: { $in: fuelPolicy } })
    }

    if (carSpecs) {
      if (carSpecs.aircon) {
        $match.$and!.push({ aircon: true })
      }
      if (carSpecs.moreThanFourDoors) {
        $match.$and!.push({ doors: { $gt: 4 } })
      }
      if (carSpecs.moreThanFiveSeats) {
        $match.$and!.push({ seats: { $gt: 5 } })
      }
    }

    if (mileage) {
      if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Limited) {
        $match.$and!.push({ mileage: { $gt: -1 } })
      } else if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Unlimited) {
        $match.$and!.push({ mileage: -1 })
      } else if (mileage.length === 0) {
        res.json([{ resultData: [], pageInfo: [] }])
        return
      }
    }

    if (deposit && deposit > -1) {
      $match.$and!.push({ deposit: { $lte: deposit } })
    }

    if (ranges && ranges.length > 0) {
      $match.$and!.push({ range: { $in: ranges } })
    }

    if (multimedia && multimedia.length > 0) {
      for (const multimediaOption of multimedia) {
        $match.$and!.push({ multimedia: multimediaOption })
      }
    }

    if (rating && rating > -1) {
      $match.$and!.push({ rating: { $gte: rating } })
    }

    if (seats) {
      if (seats > -1) {
        if (seats === 6) {
          $match.$and!.push({ seats: { $gt: 5 } })
        } else {
          $match.$and!.push({ seats })
        }
      }
    }

    let $supplierMatch: mongoose.QueryFilter<any> = {}
    const days = helper.daysOrZero(from, to)
    if (days) {
      $supplierMatch = { $or: [{ 'supplier.minimumRentalDays': { $lte: days } }, { 'supplier.minimumRentalDays': null }] }
    }

    const data = await Car.aggregate(
      [
        { $match },
        {
          $lookup: {
            from: 'User',
            let: { userId: '$supplier' },
            pipeline: [
              {
                $match: {
                  // $expr: { $eq: ['$_id', '$$userId'] },
                  // R30: publiclyListed=false removes the agency's
                  // cars from public search entirely.
                  $and: [{ $expr: { $eq: ['$_id', '$$userId'] } }, { blacklisted: false }, { publiclyListed: { $ne: false } }]
                },
              },
              {
                $project: {
                  _id: 1,
                  fullName: 1,
                  avatar: 1,
                  priceChangeRate: 1,
                  publiclyListed: 1,
                },
              }
            ],
            as: 'supplier',
          },
        },
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: false } },
        {
          $match: $supplierMatch,
        },
        {
          $lookup: {
            from: 'DateBasedPrice',
            let: { dateBasedPrices: '$dateBasedPrices' },
            pipeline: [
              {
                $match: {
                  $expr: { $in: ['$_id', '$$dateBasedPrices'] },
                },
              },
            ],
            as: 'dateBasedPrices',
          },
        },
        // {
        //   $lookup: {
        //     from: 'Location',
        //     let: { locations: '$locations' },
        //     pipeline: [
        //       {
        //         $match: {
        //           $expr: { $in: ['$_id', '$$locations'] },
        //         },
        //       },
        //     ],
        //     as: 'locations',
        //   },
        // },

        // begining of booking overlap check -----------------------------------
        // if (from, to) overlaps with a reserving booking of the car
        // (paid, confirmed, deposit, or an open pay-later hold) the car
        // will not be included in search results (GAP-M2: the check
        // always runs — `blockOnPay` no longer disables it).
        // ----------------------------------------------------------------------
        {
          $lookup: {
            from: 'Booking',
            let: { carId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$car', '$$carId'] },
                      {
                        // Match only bookings that overlap with the requested rental period
                        // (i.e., NOT completely before or after the requested time range)
                        $not: [
                          {
                            $or: [
                              // Booking ends at or before the requested rental period starts → no overlap
                              // (a pickup exactly at the previous return is a back-to-back rental)
                              { $lte: ['$to', new Date(from)] },
                              // Booking starts at or after the requested rental period ends → no overlap
                              { $gte: ['$from', new Date(to)] }
                            ]
                          }
                        ]
                      },
                      {
                        $and: [
                          // Terminal lifecycles (completed/cancelled contracts)
                          // no longer reserve the car (GAQ12B1, mirrors the
                          // enforcement helper's lifecycle exclusion).
                          { $not: { $in: ['$lifecycle', [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled]] } },
                          // R6-17 — the shared reservation predicate
                          // (four legs, incl. the confirmed hold), so
                          // search can never drift from the
                          // enforcement helper again.
                          reservationStatusOrExpr(new Date()),
                        ],
                      },
                    ]
                  }
                }
              }
            ],
            as: 'overlappingBookings'
          }
        },
        {
          $match: {
            $expr: {
              // GAP-M2 — overlap protection always applies: a car with
              // overlapping bookings is never listed, whatever
              // `blockOnPay` says.
              $eq: [{ $size: '$overlappingBookings' }, 0]
            }
          }
        },
        // end of booking overlap check -----------------------------------

        // R10-C01 — late-return block: an Active booking past `to`
        // with no Return inspection keeps the car out for ANY future
        // range (its window is in the past, so the overlap check
        // above never sees it). Same predicate as the dashboard
        // fleet counts (lateReturnBookingOrExpr) so the two surfaces
        // cannot disagree; the nested inspection lookup is the
        // literal "no return inspection" leg.
        // ------------------------------------------------------------
        {
          $lookup: {
            from: 'Booking',
            let: { carId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$car', '$$carId'] },
                      lateReturnBookingOrExpr(new Date()),
                    ],
                  },
                },
              },
              {
                $lookup: {
                  from: 'ContractInspection',
                  let: { bookingId: '$_id' },
                  pipeline: [
                    {
                      $match: {
                        $expr: {
                          $and: [
                            { $eq: ['$booking', '$$bookingId'] },
                            { $eq: ['$type', bookcarsTypes.InspectionType.Return] },
                          ],
                        },
                      },
                    },
                  ],
                  as: 'returnInspections',
                },
              },
              {
                $match: {
                  $expr: {
                    $eq: [{ $size: '$returnInspections' }, 0],
                  },
                },
              },
            ],
            as: 'lateReturnBookings',
          },
        },
        {
          $match: {
            $expr: {
              $eq: [{ $size: '$lateReturnBookings' }, 0],
            },
          },
        },
        // end of late-return block -----------------------------------

        // R36 (gap-hunt #1) - date blocks: a car under a per-car
        // block, or any car of an agency closed over the requested
        // window, never reaches the storefront results (checkout
        // refuses too - bookingReservationHelper). Touching ranges
        // do not overlap, same boundary rule as bookings.
        {
          $lookup: {
            from: 'DateBlock',
            let: { carId: '$_id', supplierId: '$supplier._id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$supplier', '$$supplierId'] },
                      { $lt: ['$from', new Date(to)] },
                      { $gt: ['$to', new Date(from)] },
                      {
                        $or: [
                          { $eq: ['$scope', 'agency'] },
                          { $and: [{ $eq: ['$scope', 'car'] }, { $eq: ['$car', '$$carId'] }] },
                        ],
                      },
                    ],
                  },
                },
              },
            ],
            as: 'dateBlocks',
          },
        },
        {
          $match: {
            $expr: { $eq: [{ $size: '$dateBlocks' }, 0] },
          },
        },
        // end of date-block exclusion -----------------------------------

        // begining of supplierCarLimit -----------------------------------
        {
          // Add the "supplierCarLimit" field from the supplier to limit the number of cars per supplier
          $addFields: {
            maxAllowedCars: { $ifNull: ['$supplier.supplierCarLimit', Number.MAX_SAFE_INTEGER] }, // Use a fallback if supplierCarLimit is undefined
          },
        },
        {
          // Add a custom stage to limit cars per supplier
          $group: {
            _id: '$supplier._id', // Group by supplier
            supplierData: { $first: '$supplier' },
            cars: { $push: '$$ROOT' }, // Push all cars of the supplier into an array
            maxAllowedCars: { $first: '$maxAllowedCars' }, // Retain maxAllowedCars for each supplier
          },
        },
        {
          // Limit cars based on maxAllowedCars for each supplier
          $project: {
            supplier: '$supplierData',
            cars: {
              $cond: {
                if: { $eq: ['$maxAllowedCars', 0] }, // If maxAllowedCars is 0
                then: [], // Return an empty array (no cars)
                else: { $slice: ['$cars', 0, { $min: [{ $size: '$cars' }, '$maxAllowedCars'] }] }, // Otherwise, limit normally
              },
            },
          },
        },
        {
          // Flatten the grouped result and apply sorting
          $unwind: '$cars',
        },
        {
          // Ensure unique cars by grouping by car ID
          $group: {
            _id: '$cars._id',
            car: { $first: '$cars' },
          },
        },
        {
          $replaceRoot: { newRoot: '$car' }, // Replace the root document with the unique car object
        },
        {
          // R13-CX-07 — sort the cars before pagination, by the
          // requested sort key. price-asc/price-desc order by the
          // per-day rate (the card's total price is derived from it);
          // rating orders best-rated first, unrated cars last
          // (MongoDB sorts null/missing last on a descending key).
          // '' (or absent) keeps the historical dailyPrice-asc order.
          $sort: sort === 'price-desc'
            ? { dailyPrice: -1, _id: 1 }
            : sort === 'rating'
              ? { rating: -1, _id: 1 }
              : { dailyPrice: 1, _id: 1 },
        },
        {
          $facet: {
            resultData: [
              { $skip: (page - 1) * size }, // Skip results based on page
              { $limit: size }, // Limit to the page size
            ],
            pageInfo: [
              {
                $count: 'totalRecords', // Count total number of cars (before pagination)
              },
            ],
          },
        },
        // end of supplierCarLimit -----------------------------------

        // old query without supplierCarLimit
        // {
        //   $facet: {
        //     resultData: [
        //       {
        //         // $sort: { fullyBooked: 1, comingSoon: 1, dailyPrice: 1, _id: 1 },
        //         $sort: { dailyPrice: 1, _id: 1 },
        //       },
        //       { $skip: (page - 1) * size },
        //       { $limit: size },
        //     ],
        //     pageInfo: [
        //       {
        //         $count: 'totalRecords',
        //       },
        //     ],
        //   },
        // },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    // R13-CX-01 — the search card prices the one-way fee from the list
    // row, so getFrontendCars attaches the agency's flat fee per car the
    // same way getCar/getCars do (R10-C11). The CX-01 fix landed on
    // getCars first, but the customer search calls THIS endpoint
    // (/api/frontend-cars), so the card never saw the fee: checkout
    // (getCar) showed it, the card did not — caught by the visual gate.
    // One query for the whole page, not one per car. (Aggregate rows are
    // untyped, so the supplier ids are cast — same shape as the getCars
    // block above.)
    const supplierIds: mongoose.Types.ObjectId[] = [...new Set<mongoose.Types.ObjectId>(data[0].resultData.map((car) => car.supplier._id as mongoose.Types.ObjectId))]
    const settingsRows = (await AgencyReturnSettings.find({ supplier: { $in: supplierIds } }).lean()) as unknown as { supplier: mongoose.Types.ObjectId; oneWayFee: number }[]
    const oneWayFeeBySupplier = new Map(
      settingsRows.map((settings): [string, number] => [settings.supplier.toString(), Number(settings.oneWayFee || 0)]),
    )
    // R29 car-leak (gap-hunt #1, P1): this door is unauthenticated
    // and returned the whole aggregate car document - financing,
    // lastKnownLocation, insurance policy, franchise/paper amounts
    // and expiry dates, the private documents array, garage/service
    // blocks, even the aggregate's overlappingBookings /
    // maxAllowedCars. Every row now leaves through the shared
    // public allowlist (utils/carPublicRow), whatever the caller;
    // the card/checkout fields are preserved exactly.
    data[0].resultData = data[0].resultData.map((car) => {
      car.oneWayFee = oneWayFeeBySupplier.get(car.supplier._id?.toString()) || 0
      // R30: a non-listed supplier (seed/test agency) keeps its cars
      // bookable but its name/avatar never reach the storefront —
      // the card shows the platform brand instead.
      maskSupplierIdentity(car.supplier, env.WEBSITE_NAME)
      delete car.supplier.publiclyListed
      return publicCarRow(car)
    })

    res.json(data)
  } catch (err) {
    logger.error(`[car.getFrontendCars] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Trash Car (scorecard #47, D-22.3/D-22.4).
 *
 * Single-id route (`POST /api/trash-car/:id`, same `pinAgencySelector`
 * shape as `delete-car`). A car with live bookings CAN be trashed —
 * trash IS the retirement the deleteCar 409 message has been
 * prescribing; its bookings stay live and keep reserving. No other
 * refusal besides already-trashed. Exactly the three scalar fields +
 * one history row are written (D-22.2).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const trashCar = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    const reason = (req.body as { reason?: unknown } | undefined)?.reason
    if (!isValidTrashReason(reason)) {
      res.status(400).send('TRASH_REASON: Trashing a car requires a reason of 3 to 1000 characters.')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:trash-car')
    }

    const car = await Car.findById(id)
    if (!car) {
      res.status(400).send('TRASH_NOT_FOUND: Car was not found.')
      return
    }
    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const sessionAgencyId = agencySupplierId(req)
    const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    if (!sessionUser || (isAgencyUser && car.supplier?.toString() !== sessionAgencyId)) {
      logger.error(`[car.trashCar] Unauthorized attempt to trash car ${car._id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot trash this car')
      return
    }
    // end of security check


    if (car.deletedAt) {
      res.status(409).send(`TRASHED: Car ${car._id.toString()} is already trashed.`)
      return
    }
    // Full-process 25 Dec 2026: never trash a car under a live
    // rental (future/confirmed/active/return-unsettled) — the
    // contract would keep running against a vanished car.
    const liveBooking = await Booking.findOne(liveBookingTrashFilter('car', car._id.toString()))
      .select('_id reference').lean()
    if (liveBooking) {
      res.status(409).send(`TRASH_CAR_HAS_BOOKINGS: This car has a live booking${liveBooking.reference ? ` (${liveBooking.reference})` : ''} and cannot be trashed. Cancel or complete that booking first.`)
      return
    }

    applyTrash(car, sessionUser._id.toString(), reason as string)
    if (!(await persistTrash(Car, car))) {
      res.status(409).send(`TRASHED: Car ${car._id.toString()} is already trashed.`)
      return
    }
    // Adjusted C: a trashed car's auto obligations stop showing due.
    await syncCarPaperObligations(car)
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[car.trashCar] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Restore Car (scorecard #47, D-22.6).
 *
 * Re-validation, in the design's order: (a) no other LIVE car of the
 * same agency with the same plate else 409 PLATE_IN_USE; (b)
 * `locations` non-empty and every Location still exists else 409
 * LOCATION_MISSING (accepted OQ-6 edge — recovery is
 * purge-and-recreate); (c) the supplier still exists else 409
 * SUPPLIER_MISSING. The reason is optional (≤1000).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const restoreCar = async (req: Request, res: Response) => {
  const { id } = req.params

  // F5b (F5a QA observation b): hoisted so the catch can name the plate
  // in the E11000 → 409 mapping below.
  let car: HydratedDocument<env.Car> | null = null

  try {
    const reason = (req.body as { reason?: unknown } | undefined)?.reason
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
      res.status(400).send('RESTORE_REASON: A restore reason must be at most 1000 characters.')
      return
    }
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:restore-car')
    }

    car = await Car.findById(id)
    if (!car) {
      res.status(400).send('RESTORE_NOT_FOUND: Car was not found.')
      return
    }
    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const sessionAgencyId = agencySupplierId(req)
    const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    if (!sessionUser || (isAgencyUser && car.supplier?.toString() !== sessionAgencyId)) {
      logger.error(`[car.restoreCar] Unauthorized attempt to restore car ${car._id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot restore this car')
      return
    }
    // end of security check


    if (!car.deletedAt) {
      res.status(409).send(`NOT_TRASHED: Car ${car._id.toString()} is not trashed.`)
      return
    }
    if (car.licensePlate) {
      const plateClash = await Car.findOne({
        _id: { $ne: car._id },
        supplier: car.supplier,
        licensePlate: car.licensePlate,
        deletedAt: null,
      }).select('_id').lean()
      if (plateClash) {
        res.status(409).send(`PLATE_IN_USE: Another live car of this agency already uses license plate ${car.licensePlate}.`)
        return
      }
    }
    if (!car.locations || car.locations.length === 0) {
      res.status(409).send(`LOCATION_MISSING: Car ${car._id.toString()} has no locations left to restore into.`)
      return
    }
    const locationCount = await Location.countDocuments({ _id: { $in: car.locations } })
    if (locationCount !== car.locations.length) {
      res.status(409).send(`LOCATION_MISSING: One or more locations of car ${car._id.toString()} no longer exist.`)
      return
    }
    const supplierExists = await User.exists({ _id: car.supplier, type: bookcarsTypes.UserType.Supplier })
    if (!supplierExists) {
      res.status(409).send(`SUPPLIER_MISSING: The supplier of car ${car._id.toString()} no longer exists.`)
      return
    }

    applyRestore(car, sessionUser._id.toString(), typeof reason === 'string' ? reason : undefined)
    if (!(await persistRestore(Car, car))) {
      res.status(409).send(`NOT_TRASHED: Car ${car._id.toString()} is not trashed.`)
      return
    }
    // Adjusted C: restored car re-syncs its auto obligations.
    await syncCarPaperObligations(car)
    res.sendStatus(200)
  } catch (err) {
    // F5b (F5a QA observation b): the exact-match plate-clash check
    // above misses a case-variant clash, which then fails at save()
    // on the strength-2 unique index — answer the same 409
    // PLATE_IN_USE as the exact-match path, not a generic 400.
    if (isDuplicatePlateError(err)) {
      const plate = car?.licensePlate || ''
      res.status(409).send(`PLATE_IN_USE: Another live car of this agency already uses license plate ${plate}.`)
      return
    }
    logger.error(`[car.restoreCar] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Get Trashed Cars (scorecard #47, §5.2/§5.3).
 *
 * The trash view's read path is a separate dedicated endpoint — live
 * endpoints can never return trashed rows. Same response shape as
 * `getCars` (`{ resultData, pageInfo }` inside the aggregate-style
 * array), same keyword behaviour (name, license plate), sorted by
 * trashed-at descending. Rows carry the trash scalars and the
 * trashed-by name, never the history (§3).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getTrashedCars = async (req: Request, res: Response) => {
  try {
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const agencyId = agencySupplierId(req)
    // Opfix27 integrate (lane C residual): platform admin sees every
    // trashed car, orphan-supplier included - the Trash page sends
    // only existing supplier ids, so scoping admin to that list hid
    // trashed cars whose agency no longer exists. Agency callers
    // stay forced to their own supplier scope.
    const adminAggregate = req.user?.type === bookcarsTypes.UserType.Admin
    const suppliers = adminAggregate
      ? []
      : agencyId
        ? [new mongoose.Types.ObjectId(agencyId)]
        : (req.body as bookcarsTypes.GetCarsPayload).suppliers!.map((id) => new mongoose.Types.ObjectId(id))

    const $match: mongoose.QueryFilter<bookcarsTypes.Car> = {
      $and: buildTrashedCarListConditions({
        keyword: String(req.query.s || ''),
        supplierIds: suppliers,
        adminAggregate,
      }) as mongoose.QueryFilter<bookcarsTypes.Car>['$and'],
    }

    const data = await Car.aggregate(
      [
        { $match },
        // Carry the pre-lookup supplier id for the orphan placeholder.
        { $addFields: { _supplierId: '$supplier' } },
        {
          $lookup: {
            from: 'User',
            localField: 'supplier',
            foreignField: '_id',
            as: 'supplier',
          },
        },
        // Preserve orphan rows: a trashed car whose supplier no
        // longer exists must appear in Trash (restore refuses with
        // SUPPLIER_MISSING, purge stays available), labelled
        // supplierMissing by normalizeCarListRow below.
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: true } },
        {
          $facet: {
            resultData: [
              { $sort: { deletedAt: -1, _id: 1 } },
              { $skip: (page - 1) * size },
              { $limit: size },
            ],
            pageInfo: [
              {
                $group: {
                  _id: null,
                  totalRecords: { $sum: 1 },
                },
              },
            ],
          },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    const rows = data[0].resultData as Record<string, unknown>[]
    if (rows.length > 0) {
      const byIds = rows
        .map((row) => row.deletedBy)
        .filter((id): id is mongoose.Types.ObjectId => !!id)
        .map((id) => id.toString())
      const actors = byIds.length > 0
        ? await User.find({ _id: { $in: byIds.map((id) => new mongoose.Types.ObjectId(id)) } }).select('_id fullName').lean()
        : []
      const names = new Map(actors.map((a) => [a._id.toString(), a.fullName]))
      for (const row of rows) {
        // Trims the supplier shape, or keeps an orphan row with a
        // placeholder + supplierMissing / identityMissing flags
        // (the old destructure crashed on a missing supplier).
        normalizeCarListRow(row)
        delete row.trashHistory
        row.deletedByName = row.deletedBy ? (names.get(String(row.deletedBy)) || '') : ''
      }
    }

    res.json(data)
  } catch (err) {
    logger.error(`[car.getTrashedCars] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-22 — Car trash-warning figures (§5.7).
 *
 * Live counts behind the trash confirm dialog: bookings referencing
 * the car, split live / trashed (a trashed car keeps its bookings
 * live, and the purge stays blocked while ANY booking history exists).
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCarTrashWarning = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // GH-07 — a platform admin reached this car without a selector;
    // audit with the car's agency (the middleware deferred to this
    // controller because the path carries the car id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCar = await Car.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCar?.supplier?.toString(), 'car:get-trash-warning')
    }

    const car = await Car.findById(id).select('_id supplier deletedAt name').lean()
    if (!car) {
      res.sendStatus(204)
      return
    }
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const sessionAgencyId = agencySupplierId(req)
    const isAgencyUser = !!sessionUser && [bookcarsTypes.UserType.Supplier, bookcarsTypes.UserType.Staff].includes(sessionUser.type as bookcarsTypes.UserType)
    if (!sessionUser || (isAgencyUser && car.supplier?.toString() !== sessionAgencyId)) {
      logger.error(`[car.getCarTrashWarning] Forbidden access to car ${id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: Access denied')
      return
    }


    const [liveBookingsCount, trashedBookingsCount, maintExpense, maintSchedule, maintWorkOrder, reminder, rating, quote, obligation] = await Promise.all([
      Booking.countDocuments({ car: car._id, deletedAt: null }),
      Booking.countDocuments({ car: car._id, deletedAt: { $ne: null } }),
      // Trash 409 fix: same any-history guards deleteCar enforces.
      MaintenanceExpense.findOne({ car: car._id }).select('_id').lean(),
      MaintenanceSchedule.findOne({ car: car._id }).select('_id').lean(),
      MaintenanceWorkOrder.findOne({ car: car._id }).select('_id').lean(),
      Reminder.findOne({ car: car._id }).select('_id').lean(),
      Rating.findOne({ car: car._id }).select('_id').lean(),
      Quote.findOne({ car: car._id }).select('_id').lean(),
      RecurringObligation.findOne({ car: car._id }).select('_id').lean(),
    ])
    const warning: bookcarsTypes.TrashWarning = {
      liveBookingsCount,
      trashedBookingsCount,
      bookingsCount: liveBookingsCount + trashedBookingsCount,
      purgeBlockers: [
        ...(isTestName(car.name) ? ['SEED_PROTECTED'] : []),
        ...((liveBookingsCount + trashedBookingsCount > 0 || maintExpense || maintSchedule || maintWorkOrder || reminder || rating || quote || obligation) ? ['CAR_HISTORY'] : []),
      ],
    }
    res.json(warning)
  } catch (err) {
    logger.error(`[car.getCarTrashWarning] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}