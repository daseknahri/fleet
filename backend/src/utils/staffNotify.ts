import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import i18n from '../lang/i18n'
import AgencyMembership from '../models/AgencyMembership'
import Notification from '../models/Notification'
import NotificationCounter from '../models/NotificationCounter'
import User from '../models/User'
import * as helper from './helper'
import * as logger from './logger'
import * as mailHelper from './mailHelper'
import { notifyRecipients } from './notifyPool'
import { emailParagraphAttrs, escapeHtml } from './emailHtml'

/**
 * R30 — staff notifications for agency events.
 *
 * Before this round only the supplier (agency owner) account and the
 * platform admin were notified of a new pay-later / paid booking, and
 * nobody was notified of a WhatsApp payment declaration: the counter
 * staff who actually confirm payments saw nothing unless they opened
 * the queue page. `notifyAgencyStaff` fans one event out to the
 * supplier account plus every ACTIVE agency member (owner, manager,
 * accountant, counter), deduplicated, each in their own language:
 * an in-app Notification row + counter bump (the admin header badge),
 * and an email when the recipient enabled email notifications.
 *
 * Best-effort by contract: it never throws. A booking or a payment
 * declaration must never fail because a notification could not be
 * written or mailed; failures are logged per recipient.
 */
export interface StaffNotificationEvent {
  /** Agency (supplier user id) the event belongs to. */
  supplierId: string
  /** Customer display name prefixed to the message, when known. */
  actorName?: string
  /** i18n key for the verb phrase, e.g. BOOKING_PAY_LATER_NOTIFICATION. */
  messageKey: string
  /** Booking the notification links to, when any. */
  bookingId?: string
  /** Human reference shown in the message (falls back to bookingId). */
  displayId?: string
  /** Extra detail appended after the reference (amount, currency…). */
  detail?: string
  /** Admin-panel path the email links to. Defaults to the booking. */
  adminPath?: string
  subjectType?: string
}

interface Recipient {
  _id: unknown
  fullName?: string
  email?: string
  language?: string
  enableEmailNotifications?: boolean
}

export const agencyStaffRecipients = async (supplierId: string): Promise<Recipient[]> => {
  const [supplier, memberships] = await Promise.all([
    User.findById(supplierId).select('_id fullName email language enableEmailNotifications').lean(),
    AgencyMembership.find({
      supplier: supplierId,
      status: bookcarsTypes.AgencyMembershipStatus.Active,
    }).select('user').lean(),
  ])
  const memberIds = memberships.map((m) => m.user).filter(Boolean)
  const members = memberIds.length > 0
    ? await User.find({ _id: { $in: memberIds }, deletedAt: null })
      .select('_id fullName email language enableEmailNotifications').lean()
    : []
  const byId = new Map<string, Recipient>()
  for (const recipient of [supplier, ...members]) {
    if (recipient?._id) {
      byId.set(String(recipient._id), recipient as Recipient)
    }
  }
  return [...byId.values()]
}

export const notifyAgencyStaff = async (event: StaffNotificationEvent): Promise<number> => {
  let delivered = 0
  try {
    const recipients = await agencyStaffRecipients(event.supplierId)
    // R26: bounded-concurrency pool (see notifyPool) - all agency
    // staff is the largest fan-out; sequential mail stalled the
    // booking/payment request 30s per recipient on dead SMTP.
    await notifyRecipients(recipients, async (recipient) => {
      try {
        const locale = recipient.language || env.DEFAULT_LANGUAGE
        const verb = i18n.t(event.messageKey, { locale })
        const reference = event.displayId || event.bookingId || ''
        const message = [
          event.actorName,
          verb,
          reference,
          event.detail,
        ].filter(Boolean).join(' ').trim() + '.'
        await new Notification({
          user: recipient._id as mongoose.Types.ObjectId,
          message,
          ...(event.bookingId ? { booking: event.bookingId } : {}),
          ...(event.subjectType ? { subjectType: event.subjectType, subjectId: event.bookingId } : {}),
        }).save()
        await NotificationCounter.findOneAndUpdate(
          { user: recipient._id as mongoose.Types.ObjectId },
          { $inc: { count: 1 } },
          { upsert: true, new: true },
        )
        delivered += 1
        if (recipient.enableEmailNotifications && recipient.email) {
          const path = event.adminPath
            || (event.bookingId ? `update-booking?b=${event.bookingId}` : '')
          await mailHelper.sendMail({
            from: env.SMTP_FROM,
            to: recipient.email,
            subject: message,
                        html: `<p ${emailParagraphAttrs(locale)}>${i18n.t('HELLO', { locale })}${escapeHtml(recipient.fullName || '')},<br><br>${escapeHtml(message)}<br><br>${escapeHtml(path ? helper.joinURL(env.ADMIN_HOST, path) : env.ADMIN_HOST)}<br><br>${i18n.t('REGARDS', { locale })}<br></p>`,
          })
        }
      } catch (err) {
        logger.error(`[staffNotify] notification failed for recipient ${String(recipient._id)} (${event.messageKey})`, err)
      }
    })
  } catch (err) {
    logger.error(`[staffNotify] recipient lookup failed for supplier ${event.supplierId} (${event.messageKey})`, err)
  }
  return delivered
}
