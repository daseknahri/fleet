/**
 * R36 money growth — DB side of the server-priced lines:
 * promo lookup + ATOMIC usage counters, extras catalogue lookup +
 * stock, and the idempotent release on cancel/refund/expire.
 *
 * Atomicity: the cap check and the increment are ONE
 * findOneAndUpdate with the cap in the filter, so two concurrent
 * checkouts racing for the last redemption cannot both win — the
 * loser's update matches nothing and the booking is refused
 * before it is saved. Same shape for the per-client counter.
 * Release is claimed by a conditional update on the booking
 * (redeemedAt set, releasedAt unset -> releasedAt set): exactly
 * one caller decrements, however many cancel paths fire.
 */
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import PromoCode from '../models/PromoCode'
import PromoClientUsage from '../models/PromoClientUsage'
import RentalExtra from '../models/RentalExtra'
import Booking from '../models/Booking'
import * as logger from './logger'
import {
  evaluatePromo, normalizePromoCode, priceExtraLine, PromoRefusal,
} from './pricingLinesCore'

export interface ResolvedPromo {
  promoId: string
  code: string
  kind: 'percent' | 'fixed'
  value: number
  discountAmount: number
  usageCap?: number | null
  perClientCap?: number | null
}

export type PromoResolveResult =
  | { ok: true, promo: ResolvedPromo | null }
  | { ok: false, code: PromoRefusal | 'PROMO_INVALID' }

/**
 * Look up + validate a typed code for this agency/car/rental.
 * Wrong-agency codes answer PROMO_NOT_FOUND (a code's existence
 * in another agency is never revealed). Does NOT redeem — call
 * redeemPromo under the booking-save lock.
 */
export const resolvePromo = async (input: {
  supplierId: string
  rawCode: unknown
  carId: string
  carCategory?: string
  rentalDays: number
  eligibleAmount: number
  driverId?: string
  now?: Date
}): Promise<PromoResolveResult> => {
  const code = normalizePromoCode(input.rawCode)
  if (!code) {
    return { ok: true, promo: null }
  }
  const promo = await PromoCode.findOne({ supplier: input.supplierId, code }).lean()
  if (!promo) {
    return { ok: false, code: 'PROMO_NOT_FOUND' }
  }
  let clientUsageCount: number | undefined
  if (input.driverId && typeof promo.perClientCap === 'number') {
    const usage = await PromoClientUsage.findOne({ promo: promo._id, driver: input.driverId }).select('count').lean()
    clientUsageCount = usage?.count || 0
  }
  const verdict = evaluatePromo(promo as never, {
    now: input.now || new Date(),
    rentalDays: input.rentalDays,
    eligibleAmount: input.eligibleAmount,
    carId: input.carId,
    carCategory: input.carCategory,
    clientUsageCount,
  })
  if (!verdict.ok) {
    return { ok: false, code: verdict.code }
  }
  return {
    ok: true,
    promo: {
      promoId: promo._id.toString(),
      code: promo.code,
      kind: promo.kind as 'percent' | 'fixed',
      value: promo.value,
      discountAmount: verdict.discountAmount,
      usageCap: promo.usageCap,
      perClientCap: promo.perClientCap,
    },
  }
}

export interface PromoReservation {
  promoId: string
  supplierId: string
  driverId: string
}

/**
 * Atomically consume one redemption (total cap + per-client cap).
 * Returns false when a cap was exhausted by a concurrent booking
 * between resolve and redeem — the caller refuses the booking
 * and nothing is saved. On partial failure the leg that moved is
 * rolled back before returning.
 */
export const redeemPromo = async (promo: ResolvedPromo, supplierId: string, driverId: string): Promise<PromoReservation | null> => {
  const totalFilter: Record<string, unknown> = { _id: promo.promoId, supplier: supplierId, active: true }
  if (typeof promo.usageCap === 'number') {
    totalFilter.usageCount = { $lt: promo.usageCap }
  }
  const bumped = await PromoCode.findOneAndUpdate(
    totalFilter,
    { $inc: { usageCount: 1 } },
    { new: true },
  ).select('_id').lean()
  if (!bumped) {
    return null
  }
  if (typeof promo.perClientCap === 'number') {
    let clientBumped = await PromoClientUsage.findOneAndUpdate(
      { promo: promo.promoId, driver: driverId, count: { $lt: promo.perClientCap } },
      { $inc: { count: 1 } },
      { new: true },
    ).select('_id').lean()
    if (!clientBumped) {
      // First redemption for this client: insert count=1. The
      // unique (promo, driver) index makes a concurrent first
      // insert fail for one racer, which then retries the
      // conditional increment above.
      try {
        await PromoClientUsage.create({ promo: promo.promoId, supplier: supplierId, driver: driverId, count: 1 })
        clientBumped = { _id: new mongoose.Types.ObjectId() } as never
      } catch (err) {
        if ((err as { code?: number })?.code === 11000) {
          clientBumped = await PromoClientUsage.findOneAndUpdate(
            { promo: promo.promoId, driver: driverId, count: { $lt: promo.perClientCap } },
            { $inc: { count: 1 } },
            { new: true },
          ).select('_id').lean()
        }
      }
    }
    if (!clientBumped) {
      await PromoCode.updateOne(
        { _id: promo.promoId, usageCount: { $gt: 0 } },
        { $inc: { usageCount: -1 } },
      ).catch(() => undefined)
      return null
    }
  }
  return { promoId: promo.promoId, supplierId, driverId }
}

/** Roll back a reservation whose booking never saved. */
export const releasePromoReservation = async (reservation: PromoReservation | null | undefined): Promise<void> => {
  if (!reservation) {
    return
  }
  await Promise.all([
    PromoCode.updateOne(
      { _id: reservation.promoId, usageCount: { $gt: 0 } },
      { $inc: { usageCount: -1 } },
    ).catch((err) => logger.error('[pricingCatalog.releasePromoReservation] total counter', err)),
    PromoClientUsage.updateOne(
      { promo: reservation.promoId, driver: reservation.driverId, count: { $gt: 0 } },
      { $inc: { count: -1 } },
    ).catch((err) => logger.error('[pricingCatalog.releasePromoReservation] client counter', err)),
  ])
}

/**
 * Cancel/refund/expire release: claim the release on the booking
 * row itself (redeemed + not yet released -> released), then
 * decrement both counters. Idempotent — a second cancel path, a
 * retry or a double-fire finds releasedAt already set and does
 * nothing. Never throws into the cancel flow.
 */
export const releasePromoForBooking = async (bookingId: string | mongoose.Types.ObjectId): Promise<boolean> => {
  try {
    const claimed = await Booking.findOneAndUpdate(
      {
        _id: bookingId,
        'promo.redeemedAt': { $exists: true, $ne: null },
        'promo.releasedAt': { $exists: false },
      },
      { $set: { 'promo.releasedAt': new Date() } },
      { new: true },
    ).select('promo supplier driver').lean()
    if (!claimed?.promo?.promoId) {
      return false
    }
    await releasePromoReservation({
      promoId: claimed.promo.promoId.toString(),
      supplierId: claimed.supplier.toString(),
      driverId: claimed.driver.toString(),
    })
    return true
  } catch (err) {
    logger.error('[pricingCatalog.releasePromoForBooking]', err)
    return false
  }
}

export type ExtrasResolveResult =
  | { ok: true, lines: bookcarsTypes.BookingExtraLine[], total: number }
  | { ok: false, code: 'EXTRA_NOT_FOUND' | 'EXTRA_INACTIVE' | 'EXTRA_OUT_OF_STOCK', extraId?: string }

/**
 * Price the selected extras from THIS agency's catalogue.
 * Foreign/inactive ids refuse the whole selection (never silently
 * drop a line the customer asked for). Stock is checked against
 * overlapping live bookings; the caller holds the per-extra lock
 * across this check + the booking save so the count cannot race.
 */
export const resolveExtras = async (input: {
  supplierId: string
  selections: bookcarsTypes.ExtraSelection[]
  rentalDays: number
  from: Date
  to: Date
  excludeBookingId?: string
}): Promise<ExtrasResolveResult> => {
  if (input.selections.length === 0) {
    return { ok: true, lines: [], total: 0 }
  }
  const ids = input.selections.map((selection) => selection.extraId)
  if (ids.some((id) => !mongoose.isValidObjectId(id))) {
    return { ok: false, code: 'EXTRA_NOT_FOUND' }
  }
  const extras = await RentalExtra.find({ _id: { $in: ids }, supplier: input.supplierId }).lean()
  const byId = new Map(extras.map((extra) => [extra._id.toString(), extra]))
  const lines: bookcarsTypes.BookingExtraLine[] = []
  for (const selection of input.selections) {
    const extra = byId.get(selection.extraId)
    if (!extra) {
      return { ok: false, code: 'EXTRA_NOT_FOUND', extraId: selection.extraId }
    }
    if (!extra.active) {
      return { ok: false, code: 'EXTRA_INACTIVE', extraId: selection.extraId }
    }
    const quantity = selection.quantity || 1
    if (typeof extra.stock === 'number') {
      const reserved = await reservedExtraQuantity(selection.extraId, input.from, input.to, input.excludeBookingId)
      if (reserved + quantity > extra.stock) {
        return { ok: false, code: 'EXTRA_OUT_OF_STOCK', extraId: selection.extraId }
      }
    }
    lines.push(priceExtraLine(extra as never, quantity, input.rentalDays))
  }
  return { ok: true, lines, total: lines.reduce((sum, line) => sum + line.amount, 0) }
}

/**
 * Quantity of one extra already reserved by overlapping live
 * bookings. Live = not cancelled/void, not trashed, and not an
 * expired hold (expireAt in the past frees the extra exactly as
 * it frees the car). Cancellation therefore releases stock by
 * construction — no counter to drift.
 */
export const reservedExtraQuantity = async (
  extraId: string,
  from: Date,
  to: Date,
  excludeBookingId?: string,
): Promise<number> => {
  const now = new Date()
  const rows = await Booking.aggregate([
    {
      $match: {
        deletedAt: null,
        // A paid-checkout Void placeholder with a live expireAt holds
        // its extras like it holds the car; the expireAt clause below
        // frees both once the hold lapses.
        status: { $ne: bookcarsTypes.BookingStatus.Cancelled },
        from: { $lt: to },
        to: { $gt: from },
        $or: [{ expireAt: { $exists: false } }, { expireAt: null }, { expireAt: { $gt: now } }],
        'extras.extraId': new mongoose.Types.ObjectId(extraId),
        ...(excludeBookingId && mongoose.isValidObjectId(excludeBookingId)
          ? { _id: { $ne: new mongoose.Types.ObjectId(excludeBookingId) } }
          : {}),
      },
    },
    { $unwind: '$extras' },
    { $match: { 'extras.extraId': new mongoose.Types.ObjectId(extraId) } },
    { $group: { _id: null, total: { $sum: '$extras.quantity' } } },
  ]).catch(() => [])
  return Number(rows[0]?.total || 0)
}
