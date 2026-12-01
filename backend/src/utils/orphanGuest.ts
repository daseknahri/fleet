import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import User from '../models/User'
import * as logger from './logger'

/**
 * R8-41 (D8) — orphan-guest cleanup when a hold exits.
 *
 * A pay-later guest never gets `expireAt` at checkout (stamping it
 * would TTL-delete the guest ~70 min later — USER_EXPIRE_AT =
 * BOOKING_EXPIRE_AT — while the 48 h hold is still live), so the old
 * R7-18 cleanup (`verified: false, expireAt: { $ne: null }`) never
 * matched a pay-later guest and the account survived with no booking
 * and no expiry. These helpers drop the `expireAt` requirement and
 * instead guard on "no other live booking": a guest with another
 * live rental is never touched, whichever exit path runs.
 *
 * Two flavours: `deleteOrphanGuest` (direct release —
 * deleteTempBooking, a user-driven action, deletes immediately, as
 * R7-18 did) and `stampOrphanGuestExpiry` (unattended sweeper void —
 * stamps `expireAt` in the checkout idiom, so the TTL cleans the
 * account up later). Both never throw into the hold-exit path.
 */
const hasOtherLiveBooking = async (driverId: mongoose.Types.ObjectId, excludeBookingId?: mongoose.Types.ObjectId | string): Promise<boolean> => {
  const filter: Record<string, unknown> = {
    driver: driverId,
    deletedAt: null,
    status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
    lifecycle: { $nin: [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled] },
  }
  if (excludeBookingId) {
    filter._id = { $ne: excludeBookingId }
  }
  const otherLive = await Booking.findOne(filter).select('_id').lean()
  return !!otherLive
}

const findUnverifiedGuest = async (driverId: unknown): Promise<env.User | null> => {
  if (!driverId || !mongoose.isValidObjectId(driverId as string)) {
    return null
  }
  return User.findOne({ _id: driverId as mongoose.Types.ObjectId, verified: false })
}

export const deleteOrphanGuest = async (driverId: unknown, excludeBookingId?: mongoose.Types.ObjectId | string): Promise<void> => {
  try {
    const guest = await findUnverifiedGuest(driverId)
    if (!guest) {
      return
    }
    if (await hasOtherLiveBooking(guest._id, excludeBookingId)) {
      return
    }
    await guest.deleteOne()
  } catch (err) {
    logger.error('[orphanGuest.deleteOrphanGuest] Guest cleanup failed', err)
  }
}

export const stampOrphanGuestExpiry = async (driverId: unknown, excludeBookingId?: mongoose.Types.ObjectId | string): Promise<void> => {
  try {
    const guest = await findUnverifiedGuest(driverId)
    if (!guest || guest.expireAt) {
      return
    }
    if (await hasOtherLiveBooking(guest._id, excludeBookingId)) {
      return
    }
    guest.expireAt = new Date(Date.now() + env.USER_EXPIRE_AT * 1000)
    await guest.save()
  } catch (err) {
    logger.error('[orphanGuest.stampOrphanGuestExpiry] Guest cleanup failed', err)
  }
}
