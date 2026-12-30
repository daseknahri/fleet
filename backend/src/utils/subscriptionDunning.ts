import * as bookcarsTypes from ':bookcars-types'
import { tFor } from '../lang/i18n'
import Notification from '../models/Notification'
import NotificationCounter from '../models/NotificationCounter'
import PlatformSubscription from '../models/PlatformSubscription'
import User from '../models/User'
import {
  commercialConfigFromProcessEnv,
  deriveSubscriptionState,
  DunningStage,
  SubscriptionStatus,
} from './commercial'
import { notifyAgencyStaff } from './staffNotify'

/**
 * R30 money #2 - subscription dunning, shared by the platform-admin
 * Billing button (POST /api/commercial/dunning/run) and the 60 s
 * reminder scheduler tick.
 *
 * Before this round the ONLY caller was that manual button, so a
 * trial-ending / due-soon / grace agency heard nothing until the
 * operator personally opened Billing and clicked. The scheduler now
 * evaluates dunning on every tick; the per-stage-per-UTC-day dedupe
 * makes that safe (it no-ops after the first notify of the day).
 *
 * Dedupe is an atomic CLAIM, not read-check-then-notify: the stamp
 * (lastDunningAt/lastDunningStage) is written with a conditional
 * findOneAndUpdate BEFORE any notification is sent, and only the
 * caller whose claim matched notifies. A manual click racing a tick
 * (or a second backend instance) therefore cannot double-notify the
 * same stage on the same UTC day; the loser reports skipped.
 * `force` (the admin button's explicit re-send) bypasses the claim
 * condition but still re-stamps, so the next tick dedupes against it.
 *
 * Never pauses or suspends by itself: that stays the explicit admin
 * decision deriveSubscriptionState already states.
 */

export interface DunningResult {
  notified: number
  stage: DunningStage
  status: SubscriptionStatus | 'none'
  daysOverdue?: number
  skipped?: boolean
}

export const runSubscriptionDunning = async (
  options: { now?: Date, force?: boolean } = {},
): Promise<DunningResult> => {
  const now = options.now || new Date()
  const force = options.force === true
  const doc = await PlatformSubscription.findOne({}).sort({ createdAt: -1 }).lean()
  if (!doc) {
    return { notified: 0, stage: 'none', status: 'none' }
  }
  const config = commercialConfigFromProcessEnv()
  const derived = deriveSubscriptionState(
    doc as unknown as { status: SubscriptionStatus },
    now,
    config.graceDays,
  )
  if (derived.dunningStage === 'none') {
    return { notified: 0, stage: derived.dunningStage, status: derived.status, skipped: false }
  }
  const utcDayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  // Atomic claim: matches only when this stage has not already been
  // claimed today (different stage, no stamp, or a stamp before
  // today's UTC midnight). Stage change same day re-claims; same
  // stage next day re-claims; same stage same day does not.
  const claimFilter = force
    ? { _id: doc._id }
    : {
      _id: doc._id,
      $or: [
        { lastDunningStage: { $ne: derived.dunningStage } },
        { lastDunningAt: { $exists: false } },
        { lastDunningAt: null },
        { lastDunningAt: { $lt: utcDayStart } },
      ],
    }
  const claimed = await PlatformSubscription.findOneAndUpdate(
    claimFilter,
    { $set: { lastDunningAt: now, lastDunningStage: derived.dunningStage } },
    { new: true },
  ).lean()
  if (!claimed) {
    return { notified: 0, stage: derived.dunningStage, status: derived.status, skipped: true }
  }
  const detail = `${doc.monthlyAmount} ${doc.currency}`
  let notified = 0
  if (doc.supplier) {
    notified = await notifyAgencyStaff({
      supplierId: doc.supplier.toString(),
      messageKey: 'SUBSCRIPTION_DUNNING_NOTIFICATION',
      displayId: derived.dunningStage,
      detail,
      adminPath: 'billing',
      subjectType: 'subscription',
    })
  } else {
    const admins = await User.find({ type: bookcarsTypes.UserType.Admin, deletedAt: null }).select('_id language').lean()
    for (const admin of admins) {
      await new Notification({
        user: admin._id,
        message: `${tFor(admin.language, 'SUBSCRIPTION_DUNNING_NOTIFICATION')} ${derived.dunningStage} ${detail}.`,
        subjectType: 'subscription',
        subjectId: doc._id.toString(),
      }).save()
      await NotificationCounter.findOneAndUpdate(
        { user: admin._id },
        { $inc: { count: 1 } },
        { upsert: true, new: true },
      )
      notified += 1
    }
  }
  return { notified, stage: derived.dunningStage, status: derived.status, daysOverdue: derived.daysOverdue }
}
