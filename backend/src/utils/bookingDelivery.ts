import * as bookcarsTypes from ':bookcars-types'
import { exceedsMoneyCeiling } from './moneyCeiling'
import { normalizePhone } from './clientAttention'

/**
 * Delivery-to-customer / collection-from-customer (22 Dec 2026 — the
 * part the operator said was missed): the agency brings the car to
 * the client (home / hotel / airport) at the pickup time instead of
 * the client coming to the agency, and/or collects it from the
 * client at the return time.
 *
 * Money discipline mirrors the flat one-way fee (R10-C11): each fee
 * is folded into booking.price / financialSnapshot.rentalTotal at
 * staff create (and re-folded by booking update when staff change
 * it), so the receivable, the draft invoice and the unpaid-rent
 * labels already cover it — there is no separate delivery ledger.
 * The fee is editable per booking; when staff tick the box without
 * typing a fee, the agency default (AgencyReturnSettings
 * .deliveryFee / .collectionFee) applies, else 0 (free delivery is
 * a normal operator choice, never an invented charge).
 *
 * Storefront checkout does NOT offer delivery yet: its location
 * flow is agency locations only, and online delivery needs the
 * operator's zone/fee ruling first. Checkout builds its booking
 * from an allowlist, so a forged delivery payload there is ignored.
 */

export type DeliveryLeg = 'delivery' | 'collection'

export interface ParsedDeliveryLeg {
  requested: boolean
  address?: string
  phone?: string
  fee: number
}

export type DeliveryParseResult =
  | { ok: true, leg: ParsedDeliveryLeg }
  | { ok: false, message: string }

const round2 = (value: number): number => Number(value.toFixed(2))

/**
 * Validate one leg payload (`booking.delivery` / `booking.returnCollection`).
 * `undefined`/`null` means "not requested" on create; callers that
 * treat absence as "untouched" (booking update) check presence first.
 * Unknown keys are dropped (allowlist), never stored.
 */
export const parseDeliveryLeg = (
  leg: DeliveryLeg,
  raw: unknown,
  agencyDefaultFee?: number | null,
): DeliveryParseResult => {
  const label = leg === 'delivery' ? 'DELIVERY' : 'COLLECTION'
  if (raw === undefined || raw === null) {
    return { ok: true, leg: { requested: false, fee: 0 } }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: `${label}: The ${leg} option must be an object with requested, address, phone and fee.` }
  }
  const input = raw as { requested?: unknown, address?: unknown, phone?: unknown, fee?: unknown }
  if (input.requested !== undefined && input.requested !== null && typeof input.requested !== 'boolean') {
    return { ok: false, message: `${label}: The ${leg} requested flag must be true or false.` }
  }
  const requested = input.requested === true
  if (!requested) {
    // Not requested: no fee is ever charged for a leg the agency is
    // not doing, and stale address/phone are cleared so queues never
    // label a booking with a delivery that was switched off.
    return { ok: true, leg: { requested: false, fee: 0 } }
  }
  const address = typeof input.address === 'string' ? input.address.trim() : ''
  if (address.length < 3 || address.length > 500) {
    return { ok: false, message: `${label}_ADDRESS: A ${leg} address (home, hotel or airport, 3 to 500 characters) is required when ${leg} is requested.` }
  }
  let phone: string | undefined
  if (input.phone !== undefined && input.phone !== null && input.phone !== '') {
    // R28 #7: Arabic-Indic digits accepted, stored ASCII.
    const normalizedPhone = typeof input.phone === 'string' ? normalizePhone(input.phone) : ''
    if (typeof input.phone !== 'string' || normalizedPhone.length > 40 || !/^[+0-9][0-9\s().-]*$/.test(normalizedPhone)) {
      return { ok: false, message: `${label}_PHONE: The ${leg} contact phone is not a valid phone number.` }
    }
    phone = normalizedPhone
  }
  let fee: number
  if (input.fee === undefined || input.fee === null || input.fee === '') {
    fee = Math.max(0, Number(agencyDefaultFee || 0))
  } else if (typeof input.fee !== 'number' || !Number.isFinite(input.fee) || input.fee < 0 || exceedsMoneyCeiling(input.fee)) {
    return { ok: false, message: `${label}_FEE: The ${leg} fee must be a number of 0 or more.` }
  } else {
    fee = input.fee
  }
  return { ok: true, leg: { requested: true, address, phone, fee: round2(fee) } }
}

/** Stored leg shape (absent on legacy bookings = not requested). */
export const storedDeliveryLeg = (
  leg: bookcarsTypes.BookingDelivery | undefined | null,
): ParsedDeliveryLeg => (leg?.requested
  ? {
    requested: true,
    address: leg.address,
    phone: leg.phone,
    fee: round2(Math.max(0, Number(leg.fee || 0))),
  }
  : { requested: false, fee: 0 })

export const deliveryLegsEqual = (a: ParsedDeliveryLeg, b: ParsedDeliveryLeg): boolean => (
  a.requested === b.requested
  && (a.address || '') === (b.address || '')
  && (a.phone || '') === (b.phone || '')
  && Math.abs(a.fee - b.fee) <= 0.005
)

/** Flat fees folded into the rental total (one-way + delivery + collection). */
export const flatFeesTotal = (booking: {
  oneWayFee?: number | null
  delivery?: bookcarsTypes.BookingDelivery | null
  returnCollection?: bookcarsTypes.BookingDelivery | null
}): number => round2(
  Math.max(0, Number(booking.oneWayFee || 0))
  + storedDeliveryLeg(booking.delivery).fee
  + storedDeliveryLeg(booking.returnCollection).fee,
)
