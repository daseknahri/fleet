import mongoose from 'mongoose'
import WaitlistEntry from '../models/WaitlistEntry'
import Car from '../models/Car'
import * as mailHelper from './mailHelper'
import * as env from '../config/env.config'
import * as logger from './logger'
import {
  abandonedReminderDue,
  abandonedReminderText,
  asSupportedLocale,
  waitlistExpired,
  waitlistMatchesFreedCar,
  waitlistNotificationText,
} from './availabilityBlocks'
import type { WaitlistEntryLike } from './availabilityBlocks'

/**
 * R36 (gap-hunt #3) - waitlist notification + expiry + the one
 * abandoned-checkout reminder. Every send is claim-first
 * (pending -> notified/reminded via findOneAndUpdate), so two
 * concurrent frees/sweeps can never double-notify an entry.
 * Email entries are mailed directly; WhatsApp entries are
 * claimed and surface in the admin demand list for the agency
 * to message (no WhatsApp sending API is wired in this copy -
 * the entry records notifyChannel 'whatsapp-manual').
 * Best-effort throughout: a mail failure never breaks the
 * cancellation/unblock that freed the car.
 */

export interface FreedCar {
  supplierId: string
  carId: string
  from: Date | string
  to: Date | string
}

const sendEntryMail = async (
  entry: WaitlistEntryLike & { _id: mongoose.Types.ObjectId },
  carName: string,
  kind: 'waitlist' | 'abandoned',
): Promise<boolean> => {
  if (entry.contactType !== 'email') {
    return false
  }
  const locale = asSupportedLocale(entry.locale)
  const text = kind === 'waitlist'
    ? waitlistNotificationText(locale, carName, entry.from, entry.to)
    : abandonedReminderText(locale, carName, entry.from, entry.to)
  await mailHelper.sendMail({
    from: env.SMTP_FROM,
    to: entry.contact,
    subject: text.subject,
    text: text.body,
  })
  return true
}

/** Notify matching pending waitlist entries exactly once. Returns count claimed. */
export const notifyMatchingWaitlist = async (freed: FreedCar, now: Date = new Date()): Promise<number> => {
  try {
    const car = await Car.findById(freed.carId).select('name type supplier').lean()
    if (!car) {
      return 0
    }
    const candidates = await WaitlistEntry.find({
      status: 'pending',
      source: 'waitlist',
      expiresAt: { $gt: now },
      from: { $lt: new Date(freed.to) },
      to: { $gt: new Date(freed.from) },
      $or: [
        { car: new mongoose.Types.ObjectId(freed.carId) },
        { car: { $exists: false } },
        { car: null },
      ],
    }).limit(200).lean()
    let notified = 0
    for (const entry of candidates) {
      const like = entry as unknown as WaitlistEntryLike
      if (!waitlistMatchesFreedCar(like, { ...freed, carType: car.type }, now)) {
        continue
      }
      // Claim first: only the winner of pending -> notified sends.
      const claimed = await WaitlistEntry.findOneAndUpdate(
        { _id: entry._id, status: 'pending' },
        {
          $set: {
            status: 'notified',
            notifiedAt: now,
            notifyChannel: entry.contactType === 'email' ? 'email' : 'whatsapp-manual',
          },
        },
        { new: true },
      ).lean()
      if (!claimed) {
        continue
      }
      notified += 1
      try {
        await sendEntryMail(claimed as never, car.name, 'waitlist')
      } catch (err) {
        logger.error('[waitlistNotify] notification mail failed', err)
      }
    }
    return notified
  } catch (err) {
    logger.error('[waitlistNotify] notifyMatchingWaitlist failed', err)
    return 0
  }
}

/** Expire pending entries whose window has passed. Returns count expired. */
export const expireWaitlistEntries = async (now: Date = new Date()): Promise<number> => {
  try {
    const result = await WaitlistEntry.updateMany(
      { status: 'pending', expiresAt: { $lte: now } },
      { $set: { status: 'expired' } },
    )
    return result.modifiedCount || 0
  } catch (err) {
    logger.error('[waitlistNotify] expireWaitlistEntries failed', err)
    return 0
  }
}

/**
 * The single abandoned-checkout reminder. Skipped when the same
 * contact already booked the same car after capturing (they
 * finished - reminding would be noise), checked by the caller
 * through `hasBookedSince` to keep this module booking-agnostic.
 */
export const sendDueAbandonedReminders = async (
  now: Date = new Date(),
  hasBookedSince?: (entry: WaitlistEntryLike & { createdAt?: Date }) => Promise<boolean>,
): Promise<number> => {
  try {
    const due = await WaitlistEntry.find({
      status: 'pending',
      source: 'abandoned',
      remindAt: { $lte: now },
      expiresAt: { $gt: now },
      remindedAt: { $exists: false },
    }).limit(100).lean()
    let sent = 0
    for (const entry of due) {
      const like = entry as unknown as WaitlistEntryLike
      if (!abandonedReminderDue(like, now) || waitlistExpired(like, now)) {
        continue
      }
      if (hasBookedSince && await hasBookedSince(entry as never)) {
        await WaitlistEntry.updateOne(
          { _id: entry._id, status: 'pending' },
          { $set: { status: 'expired' } },
        )
        continue
      }
      const claimed = await WaitlistEntry.findOneAndUpdate(
        { _id: entry._id, status: 'pending' },
        { $set: { status: 'reminded', remindedAt: now, notifyChannel: 'email' } },
        { new: true },
      ).lean()
      if (!claimed) {
        continue
      }
      sent += 1
      try {
        const carName = claimed.car
          ? (await Car.findById(claimed.car).select('name').lean())?.name || env.WEBSITE_NAME
          : env.WEBSITE_NAME
        await sendEntryMail(claimed as never, carName, 'abandoned')
      } catch (err) {
        logger.error('[waitlistNotify] abandoned reminder mail failed', err)
      }
    }
    return sent
  } catch (err) {
    logger.error('[waitlistNotify] sendDueAbandonedReminders failed', err)
    return 0
  }
}

/**
 * Agency closure lifted: every pending entry of the supplier
 * overlapping the closure window is notified once (car-specific
 * entries keep their car name, generic entries get the brand).
 */
export const notifySupplierWaitlist = async (
  supplierId: string,
  from: Date | string,
  to: Date | string,
  now: Date = new Date(),
): Promise<number> => {
  try {
    const candidates = await WaitlistEntry.find({
      status: 'pending',
      source: 'waitlist',
      supplier: new mongoose.Types.ObjectId(supplierId),
      expiresAt: { $gt: now },
      from: { $lt: new Date(to) },
      to: { $gt: new Date(from) },
    }).limit(200).lean()
    let notified = 0
    for (const entry of candidates) {
      if (!entry.consentAt || waitlistExpired(entry as unknown as WaitlistEntryLike, now)) {
        continue
      }
      const claimed = await WaitlistEntry.findOneAndUpdate(
        { _id: entry._id, status: 'pending' },
        {
          $set: {
            status: 'notified',
            notifiedAt: now,
            notifyChannel: entry.contactType === 'email' ? 'email' : 'whatsapp-manual',
          },
        },
        { new: true },
      ).lean()
      if (!claimed) {
        continue
      }
      notified += 1
      try {
        const carName = claimed.car
          ? (await Car.findById(claimed.car).select('name').lean())?.name || env.WEBSITE_NAME
          : env.WEBSITE_NAME
        await sendEntryMail(claimed as never, carName, 'waitlist')
      } catch (err) {
        logger.error('[waitlistNotify] supplier notification mail failed', err)
      }
    }
    return notified
  } catch (err) {
    logger.error('[waitlistNotify] notifySupplierWaitlist failed', err)
    return 0
  }
}
