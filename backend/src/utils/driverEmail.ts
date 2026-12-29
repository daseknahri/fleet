import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import User from '../models/User'
import * as env from '../config/env.config'
import * as logger from './logger'
import * as mailHelper from './mailHelper'
import { renderNotificationTemplate, type TemplateVars } from './notificationTemplates'
import { emailShell } from './emailHtml'

/**
 * R10-C04 — one small shared util behind the transactional driver
 * emails (invoice PDF on issue, receipt on payment post, refund
 * notice on reversal): load the driver, render the template in the
 * driver's language, send via mailHelper. Best-effort by design:
 * it never throws, so a mail failure can never fail the business
 * action it follows. Skipped when the driver has no email or opted
 * out of email notifications (the same gate notifyDriver uses).
 * No delivery-log dedupe — each hook fires once per business event.
 */
export const emailDriver = async (opts: {
  bookingId: mongoose.Types.ObjectId | string
  templateKey: string
  vars: TemplateVars
  pdf?: { filename: string, content: Buffer }
}): Promise<boolean> => {
  try {
    const booking = await Booking.findById(opts.bookingId).select('driver').lean()
    if (!booking?.driver) {
      return false
    }
    const driver = await User.findById(booking.driver).select('email fullName language enableEmailNotifications').lean()
    if (!driver?.email || driver.enableEmailNotifications === false) {
      return false
    }
    const rendered = renderNotificationTemplate(opts.templateKey as bookcarsTypes.NotificationTemplateKey, driver.language, opts.vars)
    const info = await mailHelper.sendMail({
      from: env.SMTP_FROM,
      to: driver.email,
      subject: rendered.subject,
      html: emailShell({ language: driver.language, name: driver.fullName, body: rendered.body }),
      ...(opts.pdf ? { attachments: [{ filename: opts.pdf.filename, content: opts.pdf.content, contentType: 'application/pdf' }] } : {}),
    })
    return !!info?.messageId
  } catch (err) {
    logger.error('[driverEmail] driver email failed', err)
    return false
  }
}
