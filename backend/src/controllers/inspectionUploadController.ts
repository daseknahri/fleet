import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import path from 'node:path'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import QRCode from 'qrcode'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import Car from '../models/Car'
import ContractInspection from '../models/ContractInspection'
import InspectionMediaUpload from '../models/InspectionMediaUpload'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import { resolveInspectionProof } from '../utils/inspectionProof'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import { tForRequest } from '../utils/apiError'
import { agencySupplierId, logAdminCrossAgencyAccess } from '../utils/agencyAuthorization'
import { createInspectionUploadToken, newInspectionUploadNonce, parseInspectionUploadToken, InspectionUploadType } from '../utils/inspectionUploadToken'
import { contentMatchesExtension } from '../utils/fileContent'

/**
 * Guided inspection QR upload.
 *
 * Staff (auth + ManageBookings): issue/revoke a QR link per booking +
 * leg (handover sortie / return retour). Issuing rotates the nonce, so
 * only the newest QR works; life is 2 hours.
 *
 * Phone (no login): the HMAC capability token is the credential,
 * scoped to uploading guided-slot photos + one walk-around video for
 * that leg. Uploads stage in InspectionMediaUpload and auto-attach
 * when staff saves the inspection (or immediately if it exists).
 * Summary exposes only reference, car name, leg, progress — no client
 * name, phone, money or documents. Every public failure is one
 * generic invalid-link error; Referrer-Policy no-referrer always.
 */

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
const SLOTS = Object.values(bookcarsTypes.InspectionPhotoSlot)
const GENERIC_INVALID = 'INSPECTION_LINK_INVALID'

const harden = (res: Response) => res.set('Referrer-Policy', 'no-referrer').set('Cache-Control', 'private, no-store')

const staffBooking = async (req: Request, res: Response) => {
  const bookingId = req.params.bookingId
  if (!mongoose.isValidObjectId(bookingId)) {
    res.sendStatus(404)
    return null
  }
  const isAdmin = req.user?.type === bookcarsTypes.UserType.Admin
  const supplier = isAdmin
    ? (typeof req.query.supplier === 'string' ? req.query.supplier : undefined)
    : agencySupplierId(req)
  if (!supplier && !isAdmin) {
    res.sendStatus(404)
    return null
  }
  const booking = await (supplier && mongoose.isValidObjectId(supplier)
    ? Booking.findOne({ _id: bookingId, supplier })
    : Booking.findOne({ _id: bookingId })).select('_id supplier status lifecycle deletedAt inspectionProof')
  if (!booking || booking.deletedAt
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
    || booking.status === bookcarsTypes.BookingStatus.Void
    || booking.status === bookcarsTypes.BookingStatus.Cancelled) {
    res.sendStatus(404)
    return null
  }
  if (isAdmin) {
    await logAdminCrossAgencyAccess(req, [booking.supplier.toString()], 'inspection-upload:booking')
  }
  return booking
}

const legType = (value: unknown): InspectionUploadType | null => (
  value === 'handover' || value === 'return' ? value : null
)

const proofStateFor = async (booking: { supplier: mongoose.Types.ObjectId | string, inspectionProof?: { mode?: unknown, noneReason?: unknown } }) => {
  const agency = await AgencyReturnSettings.findOne({ supplier: booking.supplier }).lean()
  return resolveInspectionProof({ contract: booking.inspectionProof, agency })
}

export const issueInspectionUploadLink = async (req: Request, res: Response) => {
  try {
    const type = legType(req.body?.type)
    if (!type) {
      res.status(400).send('type must be handover or return')
      return
    }
    const booking = await staffBooking(req, res)
    if (!booking) return
    // Inspection proof mode none: no QR proof is taken on this
    // contract - issuing a link would contradict the recorded reason.
    const proofState = await proofStateFor(booking)
    if (proofState.explicit && proofState.mode === bookcarsTypes.InspectionProofMode.None) {
      res.status(409).send('Inspection proof mode is none for this contract; no QR proof link is issued')
      return
    }
    const nonce = newInspectionUploadNonce()
    await Booking.updateOne({ _id: booking._id }, { $set: { inspectionUploadNonce: nonce } })
    const { token, expiresAt } = createInspectionUploadToken(String(booking._id), type, nonce)
    const base = String(env.FRONTEND_HOST || '').replace(/\/+$/, '')
    const url = `${base}/inspect/${token}`
    const qrPngDataUrl = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 320 })
    const response: bookcarsTypes.InspectionUploadLinkResponse = {
      url,
      qrPngDataUrl,
      expiresAt,
      type: type as bookcarsTypes.InspectionType,
      proofMode: proofState.mode,
    }
    res.json(response)
  } catch (err) {
    logger.error('[inspectionUpload.issue]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const revokeInspectionUploadLink = async (req: Request, res: Response) => {
  try {
    const booking = await staffBooking(req, res)
    if (!booking) return
    await Booking.updateOne({ _id: booking._id }, { $set: { inspectionUploadNonce: newInspectionUploadNonce() } })
    res.json({ revoked: true })
  } catch (err) {
    logger.error('[inspectionUpload.revoke]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

type PublicContext = { booking: env.Booking, type: InspectionUploadType, expiresAt: number }

const publicBooking = async (req: Request, res: Response): Promise<PublicContext | null> => {
  harden(res)
  const parsed = parseInspectionUploadToken(String(req.params.token || ''))
  if (!parsed || !mongoose.isValidObjectId(parsed.bookingId)) {
    res.status(400).json({ message: GENERIC_INVALID })
    return null
  }
  const booking = await Booking.findById(parsed.bookingId).select('+inspectionUploadNonce')
  if (!booking || !booking.inspectionUploadNonce || booking.inspectionUploadNonce !== parsed.nonce
    || booking.deletedAt
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Completed
    || booking.lifecycle === bookcarsTypes.ContractLifecycle.Cancelled
    || booking.status === bookcarsTypes.BookingStatus.Void
    || booking.status === bookcarsTypes.BookingStatus.Cancelled) {
    res.status(400).json({ message: GENERIC_INVALID })
    return null
  }
  return { booking, type: parsed.type, expiresAt: parsed.expiresAt }
}

const progress = async (bookingId: mongoose.Types.ObjectId, type: InspectionUploadType) => {
  const [pending, inspection] = await Promise.all([
    InspectionMediaUpload.find({ booking: bookingId, type: type as bookcarsTypes.InspectionType }).lean(),
    ContractInspection.findOne({ booking: bookingId, type: type as bookcarsTypes.InspectionType }).sort({ createdAt: -1 }).lean(),
  ])
  const slots = new Set<string>()
  let videoCount = 0
  for (const media of pending) {
    if (media.kind === 'photo' && media.slot) slots.add(media.slot)
    if (media.kind === 'video') videoCount += 1
  }
  for (const photo of inspection?.photos || []) slots.add(photo.slot)
  videoCount = Math.max(videoCount, (inspection?.videoFiles || []).length)
  return { slotsDone: [...slots] as bookcarsTypes.InspectionPhotoSlot[], videoCount }
}

export const getInspectionUploadSummary = async (req: Request, res: Response) => {
  try {
    const ctx = await publicBooking(req, res)
    if (!ctx) return
    const car = await Car.findById(ctx.booking.car).select('name').lean()
    const proofState = await proofStateFor(ctx.booking)
    const { slotsDone, videoCount } = await progress(ctx.booking._id, ctx.type)
    const summary: bookcarsTypes.InspectionUploadSummary = {
      reference: ctx.booking.reference,
      carName: car?.name || '',
      type: ctx.type as bookcarsTypes.InspectionType,
      expiresAt: new Date(ctx.expiresAt * 1000),
      slotsDone,
      videoCount,
      maxPhotoBytes: MAX_PHOTO_BYTES,
      maxVideoBytes: MAX_VIDEO_BYTES,
      proofMode: proofState.mode,
    }
    res.json(summary)
  } catch (err) {
    logger.error('[inspectionUpload.summary]', err)
    res.status(400).json({ message: GENERIC_INVALID })
  }
}

export const uploadInspectionMedia = async (req: Request, res: Response) => {
  try {
    const ctx = await publicBooking(req, res)
    if (!ctx) return
    const proofState = await proofStateFor(ctx.booking)
    if (proofState.explicit && proofState.mode === bookcarsTypes.InspectionProofMode.None) {
      res.status(400).json({ message: 'PROOF_NOT_REQUIRED' })
      return
    }
    const file = req.file
    const kind = req.body?.kind === 'video' ? 'video' : req.body?.kind === 'photo' ? 'photo' : null
    const slot = typeof req.body?.slot === 'string' && SLOTS.includes(req.body.slot as bookcarsTypes.InspectionPhotoSlot)
      ? req.body.slot as bookcarsTypes.InspectionPhotoSlot : undefined
    if (!file || !file.originalname || !kind || (kind === 'photo' && !slot)) {
      res.status(400).json({ message: 'INVALID_UPLOAD' })
      return
    }
    // Cap distinct proof, not attempts: retaking a guided slot is
    // normal (blurry photo) and must never brick the link. Distinct
    // photo slots (max 7) + staged videos count toward the cap.
    const pendingMedia = await InspectionMediaUpload.find({ booking: ctx.booking._id, type: ctx.type as bookcarsTypes.InspectionType, attachedInspection: { $exists: false } }).select('kind slot').lean()
    const distinctProof = new Set(pendingMedia.filter((m) => m.kind === 'photo').map((m) => m.slot)).size
      + pendingMedia.filter((m) => m.kind === 'video').length
    const addsDistinct = kind === 'video' || !pendingMedia.some((m) => m.kind === 'photo' && m.slot === slot)
    if (addsDistinct && distinctProof >= 12) {
      res.status(400).json({ message: 'UPLOAD_LIMIT' })
      return
    }
    const ext = path.extname(file.originalname).toLowerCase()
    const allowed = kind === 'video' ? ['.mp4', '.m4v', '.mov', '.webm'] : ['.jpg', '.jpeg', '.png', '.webp']
    const maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES
    const head = Buffer.alloc(1024)
    const handle = await fs.open(file.path, 'r')
    const { bytesRead } = await handle.read(head, 0, 1024, 0)
    await handle.close()
    if (!allowed.includes(ext) || file.size <= 0 || file.size > maxBytes || !contentMatchesExtension(head.subarray(0, bytesRead), ext)) {
      await fs.unlink(file.path).catch(() => undefined)
      res.status(400).json({ message: kind === 'video' ? 'INVALID_VIDEO' : 'INVALID_PHOTO' })
      return
    }
    // Duplicate guard: the same bytes re-sent (retry after a dropped
    // connection, double tap) are the same proof, not a second
    // attachment. Return the existing record instead of storing twice.
    const contentHash = crypto.createHash('sha256').update(await fs.readFile(file.path)).digest('hex')
    const duplicate = await InspectionMediaUpload.findOne({
      booking: ctx.booking._id, type: ctx.type as bookcarsTypes.InspectionType, kind, contentHash,
    }).lean()
    if (duplicate) {
      await fs.unlink(file.path).catch(() => undefined)
      const dup = await progress(ctx.booking._id, ctx.type)
      res.status(201).json({
        filename: duplicate.file, kind, slot: duplicate.slot,
        slotsDone: dup.slotsDone, videoCount: dup.videoCount,
        attached: Boolean(duplicate.attachedInspection), duplicate: true,
      })
      return
    }
    const filename = `${kind}-${crypto.randomUUID()}${ext}`
    const target = path.resolve(env.CDN_CONTRACTS, `inspection_${ctx.booking._id}_${filename}`)
    await fs.copyFile(file.path, target, fs.constants.COPYFILE_EXCL)
    await fs.unlink(file.path).catch(() => undefined)
    // Attach immediately when the inspection already exists.
    const inspection = await ContractInspection.findOne({ booking: ctx.booking._id, supplier: ctx.booking.supplier, type: ctx.type as bookcarsTypes.InspectionType }).sort({ createdAt: -1 }) as env.ContractInspection | null
    if (inspection) {
      if (kind === 'photo' && slot) {
        inspection.photos = [...(inspection.photos || []).filter((p) => p.slot !== slot), { slot, file: filename }]
        inspection.photoFiles = [...new Set([...(inspection.photoFiles || []), filename])]
      } else {
        inspection.videoFiles = [...new Set([...(inspection.videoFiles || []), filename])]
      }
      await inspection.save()
    }
    await InspectionMediaUpload.create({
      supplier: ctx.booking.supplier,
      booking: ctx.booking._id,
      type: ctx.type as bookcarsTypes.InspectionType,
      kind,
      slot: kind === 'photo' ? slot : undefined,
      file: filename,
      sizeBytes: file.size,
      contentHash,
      source: 'qr',
      attachedInspection: inspection?._id,
    })
    const { slotsDone, videoCount } = await progress(ctx.booking._id, ctx.type)
    res.status(201).json({ filename, kind, slot, slotsDone, videoCount, attached: Boolean(inspection) })
  } catch (err) {
    logger.error('[inspectionUpload.upload]', err)
    res.status(400).json({ message: 'INVALID_UPLOAD' })
  }
}

export const listPendingInspectionMedia = async (req: Request, res: Response) => {
  try {
    const booking = await staffBooking(req, res)
    if (!booking) return
    // Pending AND attached: the admin list must survive a refresh -
    // pending rows refill the form, attached rows carry the
    // size/time/source metadata shown next to a saved video.
    const media = await InspectionMediaUpload.find({ booking: booking._id, supplier: booking.supplier }).sort({ createdAt: 1 }).lean()
    res.json(media.map((m) => ({
      type: m.type, kind: m.kind, slot: m.slot, file: m.file,
      createdAt: m.createdAt, sizeBytes: m.sizeBytes,
      source: m.source, attached: Boolean(m.attachedInspection),
    })))
  } catch (err) {
    logger.error('[inspectionUpload.pending]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
