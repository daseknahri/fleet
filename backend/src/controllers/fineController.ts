import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import Car from '../models/Car'
import ContractCharge from '../models/ContractCharge'
import MaintenanceExpense from '../models/MaintenanceExpense'
import { daysToDeadline, fineAlertLevel, fineDeadline, fineDepositHoldWarning, rechargeAmount } from '../utils/fines'
import Fine from '../models/Fine'
import User from '../models/User'
import { currencyExponent } from '../utils/paymentAmount'
import { exceedsMoneyCeiling, MAX_MONEY_AMOUNT_MAD } from '../utils/moneyCeiling'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { DEFAULT_PAGE_SIZE, pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'

/**
 * Car-Pro R2 (P2.1) â€” fines workflow controller.
 *
 * Gates (routes): read/suggest = ReadInvoices (counter sees the list,
 * mechanic sees no money), record/attach/recharge/paid/dismiss =
 * ManageInvoices (manager/accountant/owner). Recharge creates a
 * PENDING ContractCharge (type Fine) on the matched contract â€” the
 * existing approval + invoice-line path decides the money, exactly
 * like damage/late charges. Idempotent: create by client key,
 * recharge by `fine-recharge:<fineId>` charge key + conditional
 * status transition; a replay returns the original record.
 */

const scope = (req: Request): Record<string, unknown> => {
  const selected = agencySupplierId(req)
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return selected ? { supplier: selected } : {}
  }
  return { supplier: selected || '000000000000000000000000' }
}

const populate = [
  { path: 'car', select: 'name licensePlate' },
  { path: 'booking', select: 'reference from to status depositSettlement depositDisposition', populate: { path: 'driver', select: 'fullName phone companyName' } },
  { path: 'client', select: 'fullName phone companyName companyIce' },
]

const withOverdue = (fine: Record<string, unknown>): Record<string, unknown> => {
  const deadline = fine.paymentDeadline ? new Date(fine.paymentDeadline as string) : undefined
  const status = fine.status as bookcarsTypes.FineStatus
  const open = [bookcarsTypes.FineStatus.Recorded, bookcarsTypes.FineStatus.Matched, bookcarsTypes.FineStatus.Recharged]
    .includes(status)
  const booking = fine.booking && typeof fine.booking === 'object'
    ? fine.booking as { _id?: unknown, depositSettlement?: { settledAt?: unknown }, depositDisposition?: unknown }
    : undefined
  const bookingId = booking?._id?.toString()
    || (typeof fine.booking === 'string' ? fine.booking : undefined)
  const depositSettled = !!(booking?.depositSettlement?.settledAt || booking?.depositDisposition)
  return {
    ...fine,
    overdue: open && !!deadline && deadline.getTime() < Date.now(),
    alertLevel: deadline ? fineAlertLevel(status, deadline) : 'none',
    daysToDeadline: deadline ? daysToDeadline(deadline) : undefined,
    depositHoldWarning: fineDepositHoldWarning({ status, booking: bookingId, depositSettled }),
  }
}

const loadFine = async (req: Request) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
return null
}
  const fine = await Fine.findOne({ _id: req.params.id, ...scope(req) })
  if (fine) {
    await logAdminResourceAccess(req, fine.supplier?.toString(), 'fine:access')
  }
  return fine
}

export const list = async (req: Request, res: Response) => {
  try {
    // R28 (gap-hunt #6) - one bounded server page (house paged shape,
    // approvals sibling): fines grow monotonically with fleet-years
    // and never archive, so the whole history must never ship in one
    // response. Status filter runs in the query; _id breaks
    // occurredAt ties so pages cannot overlap or skip a row.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send(parsed.error); return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const query: Record<string, unknown> = { ...scope(req) }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!Object.values(bookcarsTypes.FineStatus).includes(req.query.status as bookcarsTypes.FineStatus)) {
        res.status(400).send('Invalid fine status filter'); return
      }
      query.status = req.query.status
    }
    const [total, fines] = await Promise.all([
      Fine.countDocuments(query),
      Fine.find(query).sort({ occurredAt: -1, _id: -1 })
        .skip(paginationSkip(pagination)).limit(pagination.size)
        .populate(populate).lean(),
    ])
    res.json(pagedResponse(
      fines.map((f) => withOverdue(f as unknown as Record<string, unknown>)),
      total,
      pagination,
    ))
  } catch (err) {
    logger.error('[fine.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const body = (req.body || {}) as Record<string, unknown>
    if (!user) {
      res.status(400).send('Invalid fine: car is required'); return
    }
    // R4 (lane): record by the plate printed on the avis when the car
    // id is not at hand - agency-scoped, exactly one live car.
    if (!mongoose.isValidObjectId(body.car) && typeof body.plate === 'string' && body.plate.trim()) {
      const plateSupplier = user.type === bookcarsTypes.UserType.Admin
        ? (mongoose.isValidObjectId(body.supplier) ? String(body.supplier) : undefined)
        : agencySupplierId(req)
      if (!plateSupplier) {
        res.status(400).send('Invalid fine: supplier is required to record by plate'); return
      }
      const plate = body.plate.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const matches = await Car.find({
        supplier: plateSupplier,
        licensePlate: { $regex: `^${plate}$`, $options: 'i' },
        deletedAt: null,
      }).select('_id').lean()
      if (matches.length !== 1) {
        res.status(400).send(matches.length === 0
          ? 'No car with this plate in this agency. Pick the car instead.'
          : 'Several cars carry this plate. Pick the car instead.'); return
      }
      body.car = matches[0]._id.toString()
    }
    if (!mongoose.isValidObjectId(body.car)) {
      res.status(400).send('Invalid fine: car is required'); return
    }
    const car = await Car.findById(body.car as string).select('_id supplier licensePlate deletedAt').lean()
    if (!car || car.deletedAt) {
      res.status(400).send('Linked car not found for this agency'); return
    }
    let supplierId = user.type === bookcarsTypes.UserType.Admin
      ? (mongoose.isValidObjectId(body.supplier) ? String(body.supplier) : car.supplier?.toString())
      : agencySupplierId(req)
    if (!mongoose.isValidObjectId(supplierId) || car.supplier?.toString() !== String(supplierId)) {
      res.status(400).send('Linked car not found for this agency'); return
    }
    supplierId = String(supplierId)
    if (user.type === bookcarsTypes.UserType.Admin) {
      await logAdminResourceAccess(req, supplierId, 'fine:create')
    }

    const occurredAt = body.occurredAt ? new Date(body.occurredAt as string) : new Date(NaN)
    if (Number.isNaN(occurredAt.getTime())) {
      res.status(400).send('Invalid fine: date/time of the offence is required'); return
    }
    if (occurredAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
      res.status(400).send('Invalid fine: date/time is in the future'); return
    }
    const currency = String(body.currency || env.BASE_CURRENCY).toUpperCase()
    let exponent: number
    try {
      exponent = currencyExponent(currency)
    } catch {
      res.status(400).send('Invalid currency'); return
    }
    const amount = typeof body.amount === 'number' ? Number(body.amount.toFixed(exponent)) : NaN
    if (!Number.isFinite(amount) || amount <= 0) {
      res.status(400).send('Invalid fine amount'); return
    }
    if (exceedsMoneyCeiling(amount, currency)) {
      res.status(400).send(`Fine amount exceeds the maximum amount (${MAX_MONEY_AMOUNT_MAD} MAD-equivalent)`); return
    }
    const notificationDate = body.notificationDate ? new Date(body.notificationDate as string) : undefined
    if (notificationDate && Number.isNaN(notificationDate.getTime())) {
      res.status(400).send('Invalid notification date'); return
    }
    // Designation deadline: explicit wins, else notification + 30d.
    const paymentDeadline = body.paymentDeadline
      ? new Date(body.paymentDeadline as string)
      : (notificationDate ? fineDeadline(notificationDate) : undefined)
    if (paymentDeadline && Number.isNaN(paymentDeadline.getTime())) {
      res.status(400).send('Invalid payment deadline'); return
    }
    // R5 roles: the counter records the avis as printed; the admin
    // fee is a money decision, forced to 0 for counter-created
    // fines (manager/accountant set it at recharge time).
    const adminFee = req.agency?.role === bookcarsTypes.AgencyRole.CounterAgent
      ? 0
      : body.adminFee === undefined || body.adminFee === null || body.adminFee === ''
        ? 0
        : (typeof body.adminFee === 'number' ? Number(body.adminFee.toFixed(exponent)) : NaN)
    if (!Number.isFinite(adminFee) || adminFee < 0 || exceedsMoneyCeiling(amount + adminFee, currency)) {
      res.status(400).send('Invalid admin fee'); return
    }
    const text = (v: unknown, max: number): string | undefined | null => {
      if (v === undefined || v === null || v === '') {
return undefined
}
      if (typeof v !== 'string' || v.trim().length > max) {
return null
}
      return v.trim()
    }
    const place = text(body.place, 300)
    const reference = text(body.reference, 100)
    const documentRef = text(body.documentRef, 500)
    const note = text(body.note, 1000)
    const idempotencyKey = text(body.idempotencyKey, 200)
    if (place === null || reference === null || documentRef === null || note === null || idempotencyKey === null) {
      res.status(400).send('Invalid fine'); return
    }

    if (idempotencyKey) {
      const existing = await Fine.findOne({ idempotencyKey, supplier: supplierId }).populate(populate).lean()
      if (existing) {
        const samePayload = existing.car?.toString() === String(body.car)
          || (existing.car as { _id?: unknown })?._id?.toString() === String(body.car)
        const sameAmount = Math.abs(Number(existing.amount) - amount) < 0.005
        const sameTime = new Date(existing.occurredAt).getTime() === occurredAt.getTime()
        if (!samePayload || !sameAmount || !sameTime) {
          res.status(409).send('This fine was already recorded with different details. Reload and check the existing record.'); return
        }
        res.status(200).json({ ...withOverdue(existing as unknown as Record<string, unknown>), alreadyRecorded: true })
        return
      }
    }

    try {
      const fine = await Fine.create({
        supplier: supplierId,
        car: car._id,
        plateSnapshot: car.licensePlate || undefined,
        occurredAt,
        amount,
        currency,
        reference,
        documentRef,
        note,
        status: bookcarsTypes.FineStatus.Recorded,
        paymentDeadline,
        place,
        notificationDate,
        adminFee,
        idempotencyKey,
        createdBy: user._id ? new mongoose.Types.ObjectId(user._id) : undefined,
      })
      await fine.populate(populate)
      res.status(201).json(withOverdue(fine.toObject() as unknown as Record<string, unknown>))
    } catch (err) {
      // Concurrent double-submit on the same key: the unique index
      // decides, the loser returns the winner as already recorded.
      if (idempotencyKey && (err as { code?: number })?.code === 11000) {
        const existing = await Fine.findOne({ idempotencyKey, supplier: supplierId }).populate(populate).lean()
        if (existing) {
          res.status(200).json({ ...withOverdue(existing as unknown as Record<string, unknown>), alreadyRecorded: true })
          return
        }
      }
      throw err
    }
  } catch (err) {
    logger.error('[fine.create]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const suggestions = async (req: Request, res: Response) => {
  try {
    const fine = await loadFine(req)
    if (!fine) {
 res.sendStatus(404); return 
}
    const at = new Date(fine.occurredAt)
    const windowMs = 30 * 24 * 60 * 60 * 1000
    const bookings = await Booking.find({
      supplier: fine.supplier,
      car: fine.car,
      deletedAt: null,
      status: { $nin: [bookcarsTypes.BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void] },
      from: { $lte: new Date(at.getTime() + windowMs) },
      to: { $gte: new Date(at.getTime() - windowMs) },
    }).select('_id reference from to status driver').populate({ path: 'driver', select: 'fullName phone companyName' }).lean()
    const ranked = bookings
      .map((b) => {
        const from = new Date(b.from).getTime()
        const to = new Date(b.to).getTime()
        const insideWindow = from <= at.getTime() && at.getTime() <= to
        const distance = insideWindow ? 0 : Math.min(Math.abs(at.getTime() - from), Math.abs(at.getTime() - to))
        const driver = b.driver && typeof b.driver === 'object' ? b.driver as { fullName?: string, phone?: string, companyName?: string } : undefined
        return {
          booking: b._id.toString(),
          reference: b.reference,
          from: b.from,
          to: b.to,
          status: b.status,
          driverName: driver?.fullName,
          driverPhone: driver?.phone,
          companyName: driver?.companyName,
          insideWindow,
          distance,
        }
      })
      .sort((a, b) => Number(b.insideWindow) - Number(a.insideWindow) || a.distance - b.distance)
      .slice(0, 5)
      .map((item) => {
 const { distance, ...rest } = item; void distance; return rest 
})
    res.json(ranked)
  } catch (err) {
    logger.error('[fine.suggestions]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const attach = async (req: Request, res: Response) => {
  try {
    const fine = await loadFine(req)
    if (!fine) {
 res.sendStatus(404); return 
}
    const bookingId = (req.body || {}).booking
    if (!mongoose.isValidObjectId(bookingId)) {
      res.status(400).send('Invalid booking'); return
    }
    if (fine.status === bookcarsTypes.FineStatus.Recharged
      || fine.status === bookcarsTypes.FineStatus.Designated
      || fine.status === bookcarsTypes.FineStatus.Paid
      || fine.status === bookcarsTypes.FineStatus.Dismissed) {
      res.status(409).send('This fine is already closed or recharged and cannot be re-attached.'); return
    }
    if (fine.booking?.toString() === String(bookingId) && fine.status === bookcarsTypes.FineStatus.Matched) {
      await fine.populate(populate)
      res.json({ ...withOverdue(fine.toObject() as unknown as Record<string, unknown>), alreadyRecorded: true })
      return
    }
    const booking = await Booking.findOne({ _id: bookingId, supplier: fine.supplier })
      .select('_id car driver deletedAt status').lean()
    if (!booking || booking.deletedAt) {
      res.status(400).send('Linked booking not found for this agency'); return
    }
    if (booking.car?.toString() !== fine.car.toString()) {
      res.status(409).send('This contract is for a different car than the fine. Pick the contract that had this car.'); return
    }
    const driver = booking.driver
      ? await User.findById(booking.driver).select('fullName phone companyName companyIce').lean()
      : null
    const updated = await Fine.findOneAndUpdate(
      { _id: fine._id, status: { $in: [bookcarsTypes.FineStatus.Recorded, bookcarsTypes.FineStatus.Matched] } },
      {
        $set: {
          status: bookcarsTypes.FineStatus.Matched,
          booking: booking._id,
          ...(booking.driver ? { client: booking.driver } : {}),
          clientSnapshot: driver ? {
            name: driver.fullName || undefined,
            phone: driver.phone || undefined,
            companyName: driver.companyName || undefined,
            companyIce: driver.companyIce || undefined,
          } : undefined,
        },
      },
      { new: true },
    ).populate(populate)
    if (!updated) {
      res.status(409).send('This fine changed while attaching. Reload and retry.'); return
    }
    res.json(withOverdue(updated.toObject() as unknown as Record<string, unknown>))
  } catch (err) {
    logger.error('[fine.attach]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const recharge = async (req: Request, res: Response) => {
  try {
    const fine = await loadFine(req)
    if (!fine) {
 res.sendStatus(404); return 
}
    if (fine.status === bookcarsTypes.FineStatus.Recharged && fine.rechargeCharge) {
      await fine.populate(populate)
      res.json({ ...withOverdue(fine.toObject() as unknown as Record<string, unknown>), alreadyRecorded: true })
      return
    }
    if (fine.status !== bookcarsTypes.FineStatus.Matched || !fine.booking) {
      res.status(409).send('Attach this fine to its contract first, then recharge the client.'); return
    }
    const body = (req.body || {}) as Record<string, unknown>
    let exponent = 2
    try {
 exponent = currencyExponent(fine.currency) 
} catch { /* stored currency was validated at create */ }
    const adminFee = body.adminFee !== undefined && body.adminFee !== null && body.adminFee !== ''
      ? (typeof body.adminFee === 'number' ? Number(body.adminFee.toFixed(exponent)) : NaN)
      : Number(fine.adminFee || 0)
    if (!Number.isFinite(adminFee) || adminFee < 0) {
      res.status(400).send('Invalid admin fee'); return
    }
    const amount = body.amount !== undefined && body.amount !== null && body.amount !== ''
      ? (typeof body.amount === 'number' ? Number(body.amount.toFixed(exponent)) : NaN)
      : rechargeAmount(fine.amount, adminFee)
    if (!Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, fine.currency)) {
      res.status(400).send('Invalid recharge amount'); return
    }
    const chargeKey = `fine-recharge:${fine._id.toString()}`
    let charge = await ContractCharge.findOne({ idempotencyKey: chargeKey })
    if (!charge) {
      try {
        charge = await ContractCharge.create({
          supplier: fine.supplier,
          booking: fine.booking,
          type: bookcarsTypes.ContractChargeType.Fine,
          reason: `Amende${fine.reference ? ` ${fine.reference}` : ''} du ${new Date(fine.occurredAt).toISOString().slice(0, 10)}${fine.plateSnapshot ? ` - ${fine.plateSnapshot}` : ''}`,
          amount,
          currency: fine.currency,
          status: bookcarsTypes.ApprovalDecision.Pending,
          requestedBy: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
          idempotencyKey: chargeKey,
        })
      } catch (err) {
        if ((err as { code?: number })?.code === 11000) {
          charge = await ContractCharge.findOne({ idempotencyKey: chargeKey })
        }
        if (!charge) {
throw err
}
      }
    }
    const updated = await Fine.findOneAndUpdate(
      { _id: fine._id, status: bookcarsTypes.FineStatus.Matched },
      {
        $set: {
          status: bookcarsTypes.FineStatus.Recharged,
          adminFee,
          rechargeCharge: charge._id,
          rechargedAt: new Date(),
          ...(req.user?._id ? { rechargedBy: new mongoose.Types.ObjectId(req.user._id) } : {}),
        },
      },
      { new: true },
    ).populate(populate)
    if (!updated) {
      // A concurrent recharge won; its charge is the same idempotent
      // charge, so return the current record as already recorded.
      const current = await Fine.findById(fine._id).populate(populate).lean()
      if (current?.status === bookcarsTypes.FineStatus.Recharged) {
        res.json({ ...withOverdue(current as unknown as Record<string, unknown>), alreadyRecorded: true })
        return
      }
      res.status(409).send('This fine changed while recharging. Reload and retry.'); return
    }
    res.json(withOverdue(updated.toObject() as unknown as Record<string, unknown>))
  } catch (err) {
    logger.error('[fine.recharge]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const markPaid = async (req: Request, res: Response) => {
  try {
    const fine = await loadFine(req)
    if (!fine) {
 res.sendStatus(404); return 
}
    if (fine.status === bookcarsTypes.FineStatus.Designated) {
      res.status(409).send('This fine was designated: the client pays the authority directly, the agency must not also pay it.'); return
    }
    if (fine.status === bookcarsTypes.FineStatus.Dismissed) {
      res.status(409).send('This fine was dismissed and cannot be marked paid.'); return
    }
    const paidAtRaw = (req.body || {}).paidAt
    const paidAt = paidAtRaw ? new Date(paidAtRaw) : new Date()
    if (Number.isNaN(paidAt.getTime())) {
      res.status(400).send('Invalid paid date'); return
    }
    const alreadyPaid = fine.status === bookcarsTypes.FineStatus.Paid
    const updated = alreadyPaid ? fine : await Fine.findOneAndUpdate(
      { _id: fine._id, status: { $nin: [bookcarsTypes.FineStatus.Dismissed, bookcarsTypes.FineStatus.Designated, bookcarsTypes.FineStatus.Paid] } },
      { $set: { status: bookcarsTypes.FineStatus.Paid, paidAt } },
      { new: true },
    )
    if (!updated) {
      res.status(409).send('This fine changed while updating. Reload and retry.'); return
    }
    // Agency-paid leg (lane): the money the agency handed the
    // authority is a fines expense linked to car + contract, created
    // once (idempotency key) - a replay self-heals a missing leg.
    if (!updated.expense) {
      const expenseKey = `fine-paid:${updated._id.toString()}`
      let expense = await MaintenanceExpense.findOne({ idempotencyKey: expenseKey })
      if (!expense) {
        try {
          expense = await MaintenanceExpense.create({
            supplier: updated.supplier,
            car: updated.car,
            ...(updated.booking ? { booking: updated.booking } : {}),
            date: updated.paidAt || paidAt,
            type: bookcarsTypes.MaintenanceExpenseType.Fines,
            amount: updated.amount,
            paidAmount: updated.amount,
            note: `Amende${updated.reference ? ` ${updated.reference}` : ''} du ${new Date(updated.occurredAt).toISOString().slice(0, 10)}${updated.plateSnapshot ? ` - ${updated.plateSnapshot}` : ''} (${updated.currency})`,
            idempotencyKey: expenseKey,
          })
        } catch (err) {
          if ((err as { code?: number })?.code === 11000) {
            expense = await MaintenanceExpense.findOne({ idempotencyKey: expenseKey })
          }
          if (!expense) throw err
        }
      }
      updated.expense = expense._id
      await updated.save()
    }
    await updated.populate(populate)
    res.json({ ...withOverdue(updated.toObject() as unknown as Record<string, unknown>), ...(alreadyPaid ? { alreadyRecorded: true } : {}) })
  } catch (err) {
    logger.error('[fine.markPaid]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const dismiss = async (req: Request, res: Response) => {
  try {
    const fine = await loadFine(req)
    if (!fine) {
 res.sendStatus(404); return 
}
    const reason = typeof (req.body || {}).reason === 'string' ? String(req.body.reason).trim() : ''
    if (reason.length < 3 || reason.length > 1000) {
      res.status(400).send('A short reason is required to dismiss a fine.'); return
    }
    if (fine.status === bookcarsTypes.FineStatus.Recharged || fine.status === bookcarsTypes.FineStatus.Designated || fine.status === bookcarsTypes.FineStatus.Paid) {
      res.status(409).send('This fine is already recharged, designated or paid and cannot be dismissed.'); return
    }
    const updated = await Fine.findOneAndUpdate(
      { _id: fine._id, status: { $in: [bookcarsTypes.FineStatus.Recorded, bookcarsTypes.FineStatus.Matched] } },
      { $set: { status: bookcarsTypes.FineStatus.Dismissed, dismissedReason: reason } },
      { new: true },
    ).populate(populate)
    if (!updated) {
      res.status(409).send('This fine changed while dismissing. Reload and retry.'); return
    }
    res.json(withOverdue(updated.toObject() as unknown as Record<string, unknown>))
  } catch (err) {
    logger.error('[fine.dismiss]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const designate = async (req: Request, res: Response) => {
  try {
    const fine = await loadFine(req)
    if (!fine) {
 res.sendStatus(404); return
}
    if (fine.status === bookcarsTypes.FineStatus.Designated) {
      await fine.populate(populate)
      res.json({ ...withOverdue(fine.toObject() as unknown as Record<string, unknown>), alreadyRecorded: true })
      return
    }
    if (fine.status !== bookcarsTypes.FineStatus.Matched || !fine.booking) {
      res.status(409).send('Attach this fine to its contract first: designation names that driver on NARSA.'); return
    }
    const proofRaw = (req.body || {}).designationProof
    const designationProof = typeof proofRaw === 'string' && proofRaw.trim() ? proofRaw.trim() : undefined
    if (designationProof && designationProof.length > 1000) {
      res.status(400).send('Invalid designation proof'); return
    }
    const updated = await Fine.findOneAndUpdate(
      { _id: fine._id, status: bookcarsTypes.FineStatus.Matched },
      {
        $set: {
          status: bookcarsTypes.FineStatus.Designated,
          designatedAt: new Date(),
          ...(designationProof ? { designationProof } : {}),
          ...(req.user?._id ? { designatedBy: new mongoose.Types.ObjectId(req.user._id) } : {}),
        },
      },
      { new: true },
    ).populate(populate)
    if (!updated) {
      const current = await Fine.findById(fine._id).populate(populate).lean()
      if (current?.status === bookcarsTypes.FineStatus.Designated) {
        res.json({ ...withOverdue(current as unknown as Record<string, unknown>), alreadyRecorded: true })
        return
      }
      res.status(409).send('This fine changed while designating. Reload and retry.'); return
    }
    res.json(withOverdue(updated.toObject() as unknown as Record<string, unknown>))
  } catch (err) {
    logger.error('[fine.designate]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}
