import { sendCaughtError } from '../utils/httpError'
import mongoose from 'mongoose'
import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import { tDefault } from '../lang/i18n'
import Notification from '../models/Notification'
import User from '../models/User'
import NotificationCounter from '../models/NotificationCounter'
import * as logger from '../utils/logger'
import * as helper from '../utils/helper'
import { sendApiError, tForRequest } from '../utils/apiError'
import { strictPage, strictSize } from '../utils/pagination'

/**
 * Helper to validate and authorize access to user notifications.
 * Ensures the caller is authenticated and authorized to access the specified user's notifications.
 *
 * @param {Request} req
 * @param {Response} res
 * @param {string} paramUserId
 * @returns {mongoose.Types.ObjectId | null}
 */
const getAuthorizedNotificationUserId = (
  req: Request,
  res: Response,
  paramUserId: string,
): mongoose.Types.ObjectId | null => {
  const sessionUser = req.user
  if (!sessionUser || !helper.isValidObjectId(sessionUser._id)) {
    res.status(401).send({ message: 'Unauthorized!' })
    return null
  }

  if (!helper.isValidObjectId(paramUserId)) {
    sendApiError(req, res, 400, 'INVALID_USER_ID')
    return null
  }

  // Non-admin callers can only access their own notifications
  if (sessionUser.type !== bookcarsTypes.UserType.Admin) {
    if (sessionUser._id !== paramUserId) {
      res.status(403).send('Forbidden: Access denied')
      return null
    }
    return new mongoose.Types.ObjectId(sessionUser._id)
  }

  return new mongoose.Types.ObjectId(paramUserId)
}

/**
 * Opfix25 B - reminder/auto in-app sends land on the agency owner
 * (resolveReminderRecipients: owner + staff), but the operator signs
 * in as the platform admin, whose own inbox stayed empty and whose
 * bell never moved while the Reminders delivery log showed the sends.
 * The admin inbox therefore reads the same Notification rows: own
 * rows plus every agency owner's rows (the admin could already read
 * any user's notifications and the unscoped delivery log). Non-admin
 * callers keep exactly their own inbox.
 */
export const notificationInboxUserIds = async (
  req: Request,
  targetUserId: mongoose.Types.ObjectId,
): Promise<mongoose.Types.ObjectId[]> => {
  if (req.user?.type !== bookcarsTypes.UserType.Admin || req.user._id !== String(targetUserId)) {
    return [targetUserId]
  }
  const owners = await User.find({ type: bookcarsTypes.UserType.Supplier }).select('_id').lean()
  const ids = [targetUserId, ...owners.map((owner) => new mongoose.Types.ObjectId(String(owner._id)))]
  return [...new Map(ids.map((id) => [String(id), id])).values()]
}

/** Keep each row owner's bell counter in step when the admin inbox
 * marks/deletes rows that belong to an agency owner. */
const adjustOwnerCounters = async (
  rows: { user: unknown }[],
  delta: 1 | -1,
): Promise<void> => {
  const byOwner = new Map<string, number>()
  for (const row of rows) {
    const owner = String(row.user)
    byOwner.set(owner, (byOwner.get(owner) || 0) + 1)
  }
  for (const [owner, changed] of byOwner) {
    const counter = await NotificationCounter.findOne({ user: owner })
    if (counter && typeof counter.count !== 'undefined') {
      counter.count = Math.max(0, counter.count + delta * changed)
      await counter.save()
    }
  }
}

/**
 * Get NotificationCounter by UserID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const notificationCounter = async (req: Request, res: Response) => {
  const { userId } = req.params
  try {
    const targetUserId = getAuthorizedNotificationUserId(req, res, userId)
    if (!targetUserId) {
      return
    }

    const inboxIds = await notificationInboxUserIds(req, targetUserId)
    if (inboxIds.length > 1) {
      const count = await Notification.countDocuments({ user: { $in: inboxIds }, isRead: false })
      res.json({ user: targetUserId, count })
      return
    }

    const counter = await NotificationCounter.findOne({ user: targetUserId })

    if (counter) {
      res.json(counter)
      return
    }

    const cnt = new NotificationCounter({ user: targetUserId })
    await cnt.save()
    res.json(cnt)
  } catch (err) {
    logger.error(`[notification.notificationCounter] ${tDefault('ERROR')} ${userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Notifications by UserID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getNotifications = async (req: Request, res: Response) => {
  const { userId: _userId, page: _page, size: _size } = req.params

  try {
    const targetUserId = getAuthorizedNotificationUserId(req, res, _userId)
    if (!targetUserId) {
      return
    }

    const page = strictPage(_page)
    const size = strictSize(_size, 1000)

    if (!Number.isInteger(page) || !Number.isInteger(size)) {
      // R22 — was 400 with a misleading 'Internal Error: ...' body.
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }

    const inboxIds = await notificationInboxUserIds(req, targetUserId)
    const notifications = await Notification.aggregate([
      { $match: { user: { $in: inboxIds } } },
      {
        $facet: {
          resultData: [{ $sort: { createdAt: -1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
          pageInfo: [
            {
              $count: 'totalRecords',
            },
          ],
        },
      },
    ])

    // Opfix26 C - the admin inbox mixes every agency owner's rows;
    // label each row with its agency so multi-agency reads are not
    // anonymous. The admin's own rows carry no agency label.
    const resultData = notifications?.[0]?.resultData as Record<string, unknown>[] | undefined
    if (Array.isArray(resultData) && resultData.length > 0) {
      const owners = await User.find({ _id: { $in: inboxIds } })
        .select('fullName companyName type').lean()
      const agencyByOwner = new Map(
        owners
          .filter((owner) => owner.type === bookcarsTypes.UserType.Supplier)
          .map((owner) => [String(owner._id), owner.companyName || owner.fullName || '']),
      )
      for (const row of resultData) {
        const agencyName = agencyByOwner.get(String(row.user))
        if (agencyName) {
          row.agencyId = String(row.user)
          row.agencyName = agencyName
        }
      }
    }

    res.json(notifications)
  } catch (err) {
    logger.error(`[notification.getNotifications] ${tDefault('ERROR')} ${_userId}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Mark Notifications as read.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const markAsRead = async (req: Request, res: Response) => {
  try {
    const { userId: _userId } = req.params
    const targetUserId = getAuthorizedNotificationUserId(req, res, _userId)
    if (!targetUserId) {
      return
    }

    const { body }: { body: { ids: string[] } } = req
    const { ids: _ids } = body || {}

    if (!Array.isArray(_ids)) {
      sendApiError(req, res, 400, 'INVALID_NOTIFICATION_IDS')
      return
    }

    const ids = _ids
      .filter((id) => helper.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id))

    const inboxIds = await notificationInboxUserIds(req, targetUserId)
    const ownedNotifications = await Notification.find({
      _id: { $in: ids },
      user: { $in: inboxIds },
      isRead: false,
    })
    const ownedIds = ownedNotifications.map((n) => n._id)

    if (ownedIds.length > 0) {
      await Notification.updateMany(
        { _id: { $in: ownedIds }, user: { $in: inboxIds }, isRead: false },
        { $set: { isRead: true } },
      )
      await adjustOwnerCounters(ownedNotifications, -1)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[notification.markAsRead] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Mark Notifications as unread.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const markAsUnRead = async (req: Request, res: Response) => {
  try {
    const { userId: _userId } = req.params
    const targetUserId = getAuthorizedNotificationUserId(req, res, _userId)
    if (!targetUserId) {
      return
    }

    const { body }: { body: { ids: string[] } } = req
    const { ids: _ids } = body || {}

    if (!Array.isArray(_ids)) {
      sendApiError(req, res, 400, 'INVALID_NOTIFICATION_IDS')
      return
    }

    const ids = _ids
      .filter((id) => helper.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id))

    const inboxIds = await notificationInboxUserIds(req, targetUserId)
    const ownedNotifications = await Notification.find({
      _id: { $in: ids },
      user: { $in: inboxIds },
      isRead: true,
    })
    const ownedIds = ownedNotifications.map((n) => n._id)

    if (ownedIds.length > 0) {
      await Notification.updateMany(
        { _id: { $in: ownedIds }, user: { $in: inboxIds }, isRead: true },
        { $set: { isRead: false } },
      )
      await adjustOwnerCounters(ownedNotifications, 1)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[notification.markAsUnRead] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete Notifications.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteNotifications = async (req: Request, res: Response) => {
  try {
    const { userId: _userId } = req.params
    const targetUserId = getAuthorizedNotificationUserId(req, res, _userId)
    if (!targetUserId) {
      return
    }

    const { body }: { body: { ids: string[] } } = req
    const { ids: _ids } = body || {}

    if (!Array.isArray(_ids)) {
      sendApiError(req, res, 400, 'INVALID_NOTIFICATION_IDS')
      return
    }

    const ids = _ids
      .filter((id) => helper.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id))

    const inboxIds = await notificationInboxUserIds(req, targetUserId)
    const unreadRows = await Notification.find({
      _id: { $in: ids },
      user: { $in: inboxIds },
      isRead: false,
    }).select('user').lean()

    await Notification.deleteMany({
      _id: { $in: ids },
      user: { $in: inboxIds },
    })

    await adjustOwnerCounters(unreadRows, -1)

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[notification.deleteNotifications] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
