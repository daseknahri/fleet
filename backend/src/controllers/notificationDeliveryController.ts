import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import { sendApiError, tForRequest } from '../utils/apiError'
import mongoose from 'mongoose'
import type { SendMailOptions } from 'nodemailer'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import NotificationDelivery from '../models/NotificationDelivery'
import User from '../models/User'
import * as logger from '../utils/logger'
import * as mailHelper from '../utils/mailHelper'
import { pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'
import { parseDeliveryStatusFilter, deliveryStatusQuery } from '../utils/notificationDeliveryFilter'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { createInAppNotification, markDeliveryFailed, markDeliverySent, sendPush } from '../utils/reminderNotify'
import { randomUUID } from 'node:crypto'
import { emailShell } from '../utils/emailHtml'

/**
 * F8 / W5 N3 — delivery log: every notification send (in-app, email,
 * push), one row per recipient per channel, newest first.
 *
 * Agency-scoped exactly like the reminders controller: ReadReminders
 * gates the list, ManageReminders gates retry (route middleware).
 * Cross-agency rows answer 404 (the established :id-route pattern).
 * Filters: status (single, or a comma list e.g.
 * status=failed,queued,sending - Opfix27 C, so Notifications fetches
 * one bounded latest-20 page + exact total instead of every problem
 * delivery), channel, templateKey. Pagination follows the F6
 * pattern (no page/size params → the full filtered array).
 */

const scope = (req: Request) => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    const requested = typeof req.query.supplier === 'string' ? req.query.supplier : undefined
    return requested && mongoose.isValidObjectId(requested) ? { supplier: requested } : {}
  }
  return { supplier: agencySupplierId(req) || '000000000000000000000000' }
}

export const list = async (req: Request, res: Response) => {
  try {
    const query: Record<string, unknown> = scope(req)
    const statuses = parseDeliveryStatusFilter(req.query.status)
    const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined
    const templateKey = typeof req.query.templateKey === 'string' ? req.query.templateKey : undefined
    // R27 — an unknown/non-string filter used to be silently dropped,
    // returning the unfiltered log as if it matched (silent-wrong).
    if (statuses === null
      || (req.query.channel !== undefined && (!channel || !['inApp', 'email', 'push'].includes(channel)))
      || (req.query.templateKey !== undefined && !templateKey)) {
      res.status(400).send('Invalid notification delivery filter')
      return
    }
    if (statuses) {
      query.status = deliveryStatusQuery(statuses)
    }
    if (channel) {
      query.channel = channel
    }
    if (templateKey) {
      query.templateKey = templateKey
    }
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const total = await NotificationDelivery.countDocuments(query)
    // Opfix26 C - populate agency + recipient names so the log (and
    // the Notifications delivery-problems section) never shows raw
    // ids for who a failed/queued send belonged to.
    // Opfix27 C: _id tiebreak so a bounded latest-N page is stable
    // when deliveries share a createdAt millisecond.
    let cursor = NotificationDelivery.find(query).sort({ createdAt: -1, _id: -1 })
      .populate('supplier', 'fullName companyName email')
      .populate('recipient', 'fullName email')
      .lean()
    if (parsed.pagination) {
      cursor = cursor.skip(paginationSkip(parsed.pagination)).limit(parsed.pagination.size)
    }
    const rows = await cursor
    if (parsed.pagination) {
      res.json(pagedResponse(rows, total, parsed.pagination))
      return
    }
    res.json(rows)
  } catch (err) {
    logger.error('[notificationDelivery.list]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Retry one delivery over its stored channel, using the stored
 * subject/body (the retry never re-renders the template: the text the
 * user sees is the text that failed). A row already `sent` answers
 * 400. A row left `queued` by a crashed process retries the same way.
 */
export const retry = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.sendStatus(404)
      return
    }
    const claimToken = randomUUID()
    const leaseBefore = new Date(Date.now() - 5 * 60 * 1000)
    const row = await NotificationDelivery.findOneAndUpdate(
      {
        _id: req.params.id,
        ...scope(req),
        $or: [
          { status: 'failed' },
          { status: { $in: ['queued', 'sending'] }, $or: [{ claimedAt: { $lt: leaseBefore } }, { claimedAt: { $exists: false }, updatedAt: { $lt: leaseBefore } }] },
        ],
      },
      { $set: { status: 'sending', claimedAt: new Date(), claimToken }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    )
    if (!row) {
      const existing = await NotificationDelivery.findOne({ _id: req.params.id, ...scope(req) }).select('status').lean()
      if (!existing) { res.sendStatus(404); return }
      if (existing.status === 'sent') { res.status(400).send('Delivery already sent'); return }
      res.status(409).send('DELIVERY_IN_PROGRESS: Delivery already in progress')
      return
    }
    const recipient = await User.findById(row.recipient)
    if (!recipient) {
      await markDeliveryFailed(row._id, 'Recipient not found', claimToken)
      res.status(400).send('Recipient not found')
      return
    }
    try {
      if (row.channel === 'email') {
        if (!recipient.email) {
          throw new Error('Recipient has no email address')
        }
        const mailOptions: SendMailOptions = {
          from: env.SMTP_FROM,
          to: recipient.email,
          subject: row.subject || row.body,
          html: emailShell({ language: recipient.language, name: recipient.fullName, body: row.body }),
        }
        const info = await mailHelper.sendMail(mailOptions)
        await markDeliverySent(row._id, info?.messageId as string | undefined, claimToken)
      } else if (row.channel === 'inApp') {
        await createInAppNotification(recipient._id, row.body, { subjectType: row.subjectType, subjectId: row.subjectId, ...(row.subjectType === 'booking' ? { booking: row.subjectId } : {}), ...(row.subjectType === 'car' ? { car: row.subjectId } : {}) })
        await markDeliverySent(row._id, undefined, claimToken)
      } else if (row.channel === 'push') {
        if (!(await sendPush(recipient, row.body, undefined))) {
          throw new Error('Push not delivered')
        }
        await markDeliverySent(row._id, undefined, claimToken)
      } else {
        await markDeliveryFailed(row._id, 'Unknown channel', claimToken)
        res.status(400).send('Unknown channel')
        return
      }
    } catch (err) {
      await markDeliveryFailed(row._id, err, claimToken)
      res.status(400).send('Delivery failed')
      return
    }
    const updated = await NotificationDelivery.findById(row._id).lean()
    res.json(updated)
  } catch (err) {
    logger.error('[notificationDelivery.retry]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
