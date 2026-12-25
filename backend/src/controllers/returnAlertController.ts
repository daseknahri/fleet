import mongoose from 'mongoose'
import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import ReturnAlert from '../models/ReturnAlert'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { casablancaDayBounds } from '../utils/casablancaDate'
import { getContractReceivables } from '../utils/contractReceivable'
import { isReturnAlertVisible } from '../utils/moneyTruth'
import * as logger from '../utils/logger'

/**
 * P0 2026-12-18 — return alerts (agency-shared).
 * GET  /api/return-alerts                 sync + list open alerts
 * POST /api/bookings/:id/return-alert/ack
 * POST /api/bookings/:id/return-alert/snooze
 * POST /api/bookings/:id/return-alert/contact-log
 * POST /api/bookings/:id/contact-log      generic call log (confirm queue)
 *
 * Active contracts only. Stages: tomorrow (return is tomorrow),
 * returnDay (return is today), late (return time passed, car still
 * out — paid-in-full included). Each stage is its own row, so stages
 * never dedupe-suppress each other. The list endpoint syncs rows for
 * currently-Active bookings, so the admin popup works on poll even
 * between hourly reminder passes.
 */

export type ReturnAlertStage = 'tomorrow' | 'returnDay' | 'late'

export const returnAlertStageFor = (to: Date, now = new Date()): ReturnAlertStage | null => {
  const [todayStart, tomorrowStart] = casablancaDayBounds(now)
  const [, dayAfterStart] = casablancaDayBounds(tomorrowStart)
  if (to.getTime() < now.getTime()) {
return 'late'
}
  if (to.getTime() >= todayStart.getTime() && to.getTime() < tomorrowStart.getTime()) {
return 'returnDay'
}
  if (to.getTime() >= tomorrowStart.getTime() && to.getTime() < dayAfterStart.getTime()) {
return 'tomorrow'
}
  return null
}

export const ensureReturnAlert = async (
  supplierId: string,
  booking: { _id: mongoose.Types.ObjectId | string, to: Date | string },
  stage: ReturnAlertStage,
) => ReturnAlert.findOneAndUpdate(
  { booking: booking._id, stage, returnAt: new Date(booking.to) },
  { $setOnInsert: { supplier: supplierId, booking: booking._id, stage, returnAt: new Date(booking.to), status: 'open', contactLog: [] } },
  { upsert: true, new: true },
)

// supplierId null = platform-admin aggregate across every agency
// (form-error sweep 23 Dec: popup sends no selector, admin got 400).
const syncReturnAlerts = async (supplierId: string | null, now = new Date()) => {
  const [, tomorrowStart] = casablancaDayBounds(now)
  const [, dayAfterStart] = casablancaDayBounds(tomorrowStart)
  const bookings = await Booking.find({
    ...(supplierId ? { supplier: supplierId } : {}),
    lifecycle: bookcarsTypes.ContractLifecycle.Active,
    status: { $nin: [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled] },
    deletedAt: null,
    to: { $lt: dayAfterStart },
  }).select('_id to supplier').lean()
  for (const booking of bookings) {
    const stage = returnAlertStageFor(new Date(booking.to), now)
    const ownerId = supplierId || booking.supplier?.toString()
    if (stage && ownerId) {
      await ensureReturnAlert(ownerId, booking, stage)
      // A car first seen late today also gets its returnDay stage row
      // (both stages fire; acking late does not hide returnDay history).
      if (stage === 'late') {
        const [todayStart] = casablancaDayBounds(now)
        if (new Date(booking.to).getTime() >= todayStart.getTime()) {
          await ensureReturnAlert(ownerId, booking, 'returnDay')
        }
      }
    }
  }
}

const alertDto = async (supplierId: string | null, now = new Date()) => {
  const alerts = await ReturnAlert.find({
    ...(supplierId ? { supplier: supplierId } : {}),
    $or: [
      { status: 'open' },
      { status: 'snoozed', snoozeUntil: { $lte: now } },
    ],
  }).sort({ returnAt: 1 }).lean()
  if (alerts.length === 0) {
return []
}
  const bookingIds = [...new Set(alerts.map((a) => String(a.booking)))]
  const bookings = await Booking.find({ _id: { $in: bookingIds } })
    .select('_id reference from to lifecycle status deletedAt price financialSnapshot supplier car driver')
    .populate('car', 'name licensePlate')
    .populate('driver', 'fullName phone email')
    .lean()
  const bookingById = new Map(bookings.map((b) => [String(b._id), b]))
  const receivables = await getContractReceivables(bookings as never)
  return alerts
    .filter((alert) => {
      const booking = bookingById.get(String(alert.booking))
      // Only live Active contracts alert; a returned/completed car
      // closes its alerts silently (rows stay for audit). OpFix25 A:
      // a booking trashed AFTER its alert row was created also stops
      // alerting — sync already excluded trashed, the DTO did not.
      return isReturnAlertVisible(booking)
        && new Date((booking as { to: Date }).to).getTime() === new Date(alert.returnAt).getTime()
    })
    .map((alert) => {
      const booking = bookingById.get(String(alert.booking)) as unknown as {
        _id: mongoose.Types.ObjectId, reference?: string, from: Date, to: Date,
        car?: { name?: string, licensePlate?: string }, driver?: { fullName?: string, phone?: string, email?: string },
      }
      const receivable = receivables.get(String(alert.booking))
      return {
        _id: String(alert._id),
        supplier: alert.supplier ? String(alert.supplier) : undefined,
        bookingId: String(alert.booking),
        reference: booking.reference || String(alert.booking).slice(-8).toUpperCase(),
        stage: alert.stage,
        status: alert.status,
        returnAt: alert.returnAt,
        snoozeUntil: alert.snoozeUntil,
        car: booking.car?.licensePlate ? `${booking.car.name} (${booking.car.licensePlate})` : booking.car?.name,
        clientName: booking.driver?.fullName,
        clientPhone: booking.driver?.phone,
        outstandingBalance: receivable?.outstandingBalance ?? 0,
        depositDue: receivable?.depositDue ?? 0,
        cashToCollect: receivable?.cashToCollect ?? 0,
        currency: receivable?.currency,
        contactLog: alert.contactLog || [],
      }
    })
}

export const listReturnAlerts = async (req: Request, res: Response) => {
  try {
    // Agency staff/owner: own agency only. Platform admin with no
    // selector (route allowPlatformAdminAll): aggregate every agency.
    // Admin WITH a selector keeps the single-agency view.
    const supplierId = agencySupplierId(req)
      || (req.user?.type === bookcarsTypes.UserType.Admin ? null : undefined)
    if (supplierId === undefined) {
      res.status(403).send('Agency membership is required')
      return
    }
    const now = new Date()
    await syncReturnAlerts(supplierId, now)
    const alerts = await alertDto(supplierId, now)
    res.json({
      alerts,
      counts: {
        total: alerts.length,
        tomorrow: alerts.filter((a) => a.stage === 'tomorrow').length,
        returnDay: alerts.filter((a) => a.stage === 'returnDay').length,
        late: alerts.filter((a) => a.stage === 'late').length,
      },
    })
  } catch (err) {
    logger.error('[returnAlerts.list]', err)
    res.status(500).send('ERROR')
  }
}

const loadAgencyBooking = async (req: Request, res: Response) => {
  const { id } = req.params
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).send('Invalid booking')
    return null
  }
  const booking = await Booking.findById(id)
  if (!booking) {
    res.status(404).send('Booking not found')
    return null
  }
  const bookingSupplierId = booking.supplier?.toString()
  const supplierId = agencySupplierId(req)
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    // Aggregate view: the booking's own agency scopes the action.
    if (!bookingSupplierId || (supplierId && supplierId !== bookingSupplierId)) {
      res.status(403).send('Forbidden: another agency')
      return null
    }
    await logAdminResourceAccess(req, bookingSupplierId, 'return-alert')
    return { booking, supplierId: bookingSupplierId }
  }
  if (!supplierId || supplierId !== bookingSupplierId) {
    res.status(403).send('Forbidden: another agency')
    return null
  }
  return { booking, supplierId }
}

const currentAlert = async (supplierId: string, booking: { _id: mongoose.Types.ObjectId, to: Date }) => {
  const stage = returnAlertStageFor(new Date(booking.to)) || 'returnDay'
  return ensureReturnAlert(supplierId, booking, stage)
}

export const ackReturnAlert = async (req: Request, res: Response) => {
  try {
    const loaded = await loadAgencyBooking(req, res)
    if (!loaded) {
return
}
    const outcome = typeof req.body?.outcome === 'string' ? req.body.outcome.trim() : ''
    if (outcome.length < 2 || outcome.length > 200) {
      res.status(400).send('ACK_OUTCOME: An acknowledgement outcome (2-200 characters) is required.')
      return
    }
    const alert = await currentAlert(loaded.supplierId, loaded.booking)
    alert.status = 'acked'
    alert.ackOutcome = outcome
    alert.ackAt = new Date()
    alert.ackBy = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    await alert.save()
    res.json(alert)
  } catch (err) {
    logger.error('[returnAlerts.ack]', err)
    res.status(500).send('ERROR')
  }
}

export const snoozeReturnAlert = async (req: Request, res: Response) => {
  try {
    const loaded = await loadAgencyBooking(req, res)
    if (!loaded) {
return
}
    const minutes = typeof req.body?.minutes === 'number' ? req.body.minutes : 60
    if (!Number.isFinite(minutes) || minutes < 5 || minutes > 24 * 60) {
      res.status(400).send('SNOOZE_MINUTES: Snooze minutes must be between 5 and 1440.')
      return
    }
    const alert = await currentAlert(loaded.supplierId, loaded.booking)
    alert.status = 'snoozed'
    alert.snoozeUntil = new Date(Date.now() + minutes * 60 * 1000)
    alert.snoozedBy = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    await alert.save()
    res.json(alert)
  } catch (err) {
    logger.error('[returnAlerts.snooze]', err)
    res.status(500).send('ERROR')
  }
}

const parseContact = (req: Request, res: Response) => {
  const channel = typeof req.body?.channel === 'string' ? req.body.channel.trim() : 'call'
  const outcome = typeof req.body?.outcome === 'string' ? req.body.outcome.trim() : ''
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : ''
  if (!['call', 'whatsapp', 'sms', 'email', 'inPerson'].includes(channel) || outcome.length < 2 || outcome.length > 200 || note.length > 1000) {
    res.status(400).send('CONTACT_LOG: channel must be call/whatsapp/sms/email/inPerson with an outcome of 2-200 characters.')
    return null
  }
  return { channel, outcome, note: note || undefined }
}

export const contactLogReturnAlert = async (req: Request, res: Response) => {
  try {
    const loaded = await loadAgencyBooking(req, res)
    if (!loaded) {
return
}
    const contact = parseContact(req, res)
    if (!contact) {
return
}
    const by = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    const alert = await currentAlert(loaded.supplierId, loaded.booking)
    alert.contactLog.push({ at: new Date(), by, ...contact })
    await alert.save()
    loaded.booking.contactLog = loaded.booking.contactLog || []
    loaded.booking.contactLog.push({ at: new Date(), by, ...contact, context: 'return-alert' })
    await loaded.booking.save()
    res.json(alert)
  } catch (err) {
    logger.error('[returnAlerts.contactLog]', err)
    res.status(500).send('ERROR')
  }
}

export const contactLogBooking = async (req: Request, res: Response) => {
  try {
    const loaded = await loadAgencyBooking(req, res)
    if (!loaded) {
return
}
    const contact = parseContact(req, res)
    if (!contact) {
return
}
    const context = typeof req.body?.context === 'string' ? req.body.context.trim().slice(0, 60) : 'confirm-queue'
    const by = req.user?._id && mongoose.isValidObjectId(req.user._id) ? new mongoose.Types.ObjectId(req.user._id) : undefined
    loaded.booking.contactLog = loaded.booking.contactLog || []
    loaded.booking.contactLog.push({ at: new Date(), by, ...contact, context })
    await loaded.booking.save()
    res.json({ contactLog: loaded.booking.contactLog })
  } catch (err) {
    logger.error('[returnAlerts.contactLogBooking]', err)
    res.status(500).send('ERROR')
  }
}
