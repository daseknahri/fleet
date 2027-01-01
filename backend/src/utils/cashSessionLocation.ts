import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import CashSession from '../models/CashSession'
import { locationScope, type AgencyContext } from './agencyAuthorization'
import type * as env from '../config/env.config'

/**
 * GA #9 slice 3 (1 Jan 2027) - cash-session branch location.
 *
 * A session may carry a branch `location`; absent = the legacy
 * agency-wide drawer every pre-#9 session is. Branch-scoped staff
 * only ever see/open/close their branch's sessions (the legacy
 * drawer mixes every branch's cash, so it is out of scope for them;
 * the owner closes it and branch staff open branch sessions).
 * Unscoped staff keep the exact pre-#9 behaviour unless they name a
 * branch when opening.
 */

export type CashSessionLocationResolution =
  | { locationId: string }
  | { locationId?: undefined, error?: undefined }
  | { error: 'LOCATION_OUT_OF_SCOPE' | 'LOCATION_REQUIRED' }

/** Which branch a new session belongs to, from scope + request. */
export const resolveCashSessionLocation = (
  context: AgencyContext | null | undefined,
  requestedLocationId?: string | null,
): CashSessionLocationResolution => {
  const scope = locationScope(context)
  const requested = requestedLocationId?.trim() || undefined
  if (!scope) {
    return requested ? { locationId: requested } : {}
  }
  if (requested) {
    return scope.includes(requested)
      ? { locationId: requested }
      : { error: 'LOCATION_OUT_OF_SCOPE' }
  }
  if (scope.length === 1) {
    return { locationId: scope[0] }
  }
  return { error: 'LOCATION_REQUIRED' }
}

type SessionLike = { location?: unknown }

const sessionLocationId = (session: SessionLike): string => {
  const ref = session.location as { _id?: unknown } | string | null | undefined
  if (!ref) {
    return ''
  }
  if (typeof ref === 'string') {
    return ref
  }
  return String(ref._id ?? ref)
}

/**
 * Auto-link preference: the booking branch's drawer wins, then the
 * legacy agency-wide drawer. Money NEVER lands in another branch's
 * drawer just because it is the only/latest open session - it stays
 * unlinked for the journal reconciliation instead. With no branch
 * preference known, legacy wins, else a single open drawer is
 * unambiguous, else several branch drawers are ambiguous (unlinked).
 */
export const pickOpenCashSession = <T extends SessionLike>(
  sessions: T[],
  preferredLocationId?: string | null,
): T | undefined => {
  const preferred = preferredLocationId?.trim() || undefined
  if (preferred) {
    return sessions.find((session) => sessionLocationId(session) === preferred)
      || sessions.find((session) => !sessionLocationId(session))
  }
  return sessions.find((session) => !sessionLocationId(session))
    || (sessions.length === 1 ? sessions[0] : undefined)
}

/**
 * The open session auto-linkage should land in for this supplier /
 * account: branch of the booking (pickup) when known, else the
 * caller's preferred branch, resolved by pickOpenCashSession.
 */
export const findOpenCashSession = async (input: {
  supplier: mongoose.Types.ObjectId | string
  account: bookcarsTypes.CashAccountType
  currency?: string
  preferredLocationId?: string | null
  bookingId?: mongoose.Types.ObjectId | string | null
  dbSession?: mongoose.ClientSession
}): Promise<mongoose.HydratedDocument<env.CashSession> | undefined> => {
  let preferred = input.preferredLocationId?.trim() || undefined
  if (!preferred && input.bookingId) {
    const bookingQuery = Booking.findById(input.bookingId).select('pickupLocation').lean()
    if (input.dbSession) {
      bookingQuery.session(input.dbSession)
    }
    const booking = await bookingQuery
    preferred = booking?.pickupLocation ? String(booking.pickupLocation) : undefined
  }
  const sessionsQuery = CashSession.find({
    supplier: input.supplier,
    account: input.account,
    status: bookcarsTypes.CashSessionStatus.Open,
    ...(input.currency ? { currency: input.currency.toUpperCase() } : {}),
  }).sort({ openedAt: -1 })
  if (input.dbSession) {
    sessionsQuery.session(input.dbSession)
  }
  const sessions = await sessionsQuery
  return pickOpenCashSession(sessions, preferred)
}
