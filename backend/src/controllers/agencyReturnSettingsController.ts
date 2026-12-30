import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import * as logger from '../utils/logger'
import { tForRequest } from '../utils/apiError'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { isInspectionProofMode, validNoneReason } from '../utils/inspectionProof'

/**
 * GA-PAR-06: per-agency return & settlement rates.
 * Storage is the NEW AgencyReturnSettings collection (coordinator decision
 * 2); the global Setting singleton is not read or written here.
 * Gating mirrors the supplier profile routes (PAR-01): reads require
 * ReadAgencyProfile, writes require ManageAgencyProfile — no new permission.
 * Agency scoping mirrors contractOperations: a platform admin may select an
 * agency via ?supplier=, everyone else is resolved from their own agency
 * context, so one agency can never read or write another agency's rates.
 */

const supplierFor = (req: Request): string | undefined => (req.user?.type === bookcarsTypes.UserType.Admin
  ? (typeof req.query.supplier === 'string' && req.query.supplier) || (typeof req.body?.supplier === 'string' && req.body.supplier) || undefined
  : agencySupplierId(req))

const RATE_FIELDS = ['includedKmPerDay', 'extraKmPrice', 'fuelPricePerLitre', 'washFee', 'defaultDeposit', 'lateFeePerHour', 'lateFeePerDay', 'oneWayFee', 'deliveryFee', 'collectionFee', 'noShowFeeAmount', 'turnaroundMinutes'] as const

export const getAgencyReturnSettings = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.sendStatus(404)
      return
    }
    const settings = await AgencyReturnSettings.findOne({ supplier })
    res.json(settings || null)
  } catch (err) {
    logger.error('[agencyReturnSettings.get]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const updateAgencyReturnSettings = async (req: Request, res: Response) => {
  try {
    const supplier = supplierFor(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.sendStatus(404)
      return
    }
    const body = (req.body || {}) as Record<string, unknown>
    const update: Record<string, unknown> = {}
    const unset: Record<string, string> = {}
    for (const field of RATE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(body, field) || body[field] === undefined) {
        continue
      }
      const value = body[field]
      if (value === null || value === '') {
        unset[field] = ''
        continue
      }
      const num = typeof value === 'number' ? value : Number.NaN
      if (!Number.isFinite(num) || num < 0 || (field === 'turnaroundMinutes' && (num > 1440 || !Number.isInteger(num))) || (field !== 'includedKmPerDay' && field !== 'turnaroundMinutes' && exceedsMoneyCeiling(num))) {
        res.status(400).send(`Invalid ${field}`)
        return
      }
      update[field] = num
    }
    // Inspection proof mode agency default (23 Dec 2026): enum or
    // null to clear back to the legacy default; `none` is refused
    // without a real reason on the merged document.
    if (Object.prototype.hasOwnProperty.call(body, 'inspectionProofMode') && body.inspectionProofMode !== undefined) {
      if (body.inspectionProofMode === null || body.inspectionProofMode === '') {
        unset.inspectionProofMode = ''
      } else if (isInspectionProofMode(body.inspectionProofMode)) {
        update.inspectionProofMode = body.inspectionProofMode
      } else {
        res.status(400).send('Invalid inspectionProofMode')
        return
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'inspectionProofNoneReason') && body.inspectionProofNoneReason !== undefined) {
      if (body.inspectionProofNoneReason === null || body.inspectionProofNoneReason === '') {
        unset.inspectionProofNoneReason = ''
      } else {
        const reason = validNoneReason(body.inspectionProofNoneReason)
        if (!reason) {
          res.status(400).send('Invalid inspectionProofNoneReason')
          return
        }
        update.inspectionProofNoneReason = reason
      }
    }
    const existing = await AgencyReturnSettings.findOne({ supplier }).lean()
    const mergedMode = 'inspectionProofMode' in unset
      ? undefined
      : (update.inspectionProofMode as string | undefined) || existing?.inspectionProofMode
    const mergedReason = 'inspectionProofNoneReason' in unset
      ? undefined
      : (update.inspectionProofNoneReason as string | undefined) || existing?.inspectionProofNoneReason
    if (mergedMode === bookcarsTypes.InspectionProofMode.None && !validNoneReason(mergedReason)) {
      res.status(400).send('A reason is required when inspection proof mode is none')
      return
    }
    const doc = await AgencyReturnSettings.findOneAndUpdate(
      { supplier },
      { $set: { supplier, ...update }, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    )
    res.json(doc)
  } catch (err) {
    logger.error('[agencyReturnSettings.update]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
