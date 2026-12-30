import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import BankDetails from '../models/BankDetails'
import { isValidIban, isValidSwiftBic } from '../utils/bankValidation'
import { agencySupplierId } from '../utils/agencyAuthorization'

/**
 * Wave 2.6 — one RIB per agency. The platform-global row (no supplier
 * field) stays for the platform itself; an agency reads and writes
 * ONLY its own row and never sees the platform's (admin P1-3: the old
 * `get` returned the platform IBAN to any agency owner). The old
 * upsert's `deleteMany()` wiped EVERY agency's RIB on any upsert —
 * it is gone; each scope upserts only its own row.
 *
 * Who may call: Admin (global row, or a selected agency's row via
 * `?supplier=` / `body.supplier`) and the agency Owner (own row).
 * Staff and customers are refused (same gate the old authSupplier
 * enforced for reads; the upsert route previously hid behind
 * authAdmin only — see bankDetailsRoutes).
 */

type BankScope = { kind: 'global' } | { kind: 'agency', supplier: mongoose.Types.ObjectId }

const scopeFor = (req: Request): BankScope | null => {
  const user = req.user
  if (!user || user.type === bookcarsTypes.UserType.User || user.type === bookcarsTypes.UserType.Staff) {
    return null
  }
  if (user.type === bookcarsTypes.UserType.Admin) {
    const raw = req.query.supplier ?? req.body?.supplier
    if (typeof raw === 'string' && mongoose.isValidObjectId(raw)) {
      return { kind: 'agency', supplier: new mongoose.Types.ObjectId(raw) }
    }
    return { kind: 'global' }
  }
  const agency = agencySupplierId(req)
  if (!agency || !mongoose.isValidObjectId(agency)) {
    return null
  }
  return { kind: 'agency', supplier: new mongoose.Types.ObjectId(agency) }
}

const scopeFilter = (scope: BankScope): Record<string, unknown> => (scope.kind === 'global'
  ? { $or: [{ supplier: { $exists: false } }, { supplier: null }] }
  : { supplier: scope.supplier })

/**
 * Upsert BankDetails.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const upsert = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.UpsertBankDetailsPayload } = req
  try {
    const scope = scopeFor(req)
    if (!scope) {
      res.status(403).send('Only the agency owner or a platform admin can update bank details')
      return
    }
    // R27 — strict JSON types: object/number fields used to reach the
    // model and 500 on save; a malformed _id was a CastError 500.
    const textFields = [body.accountHolder, body.bankName, body.iban, body.swiftBic]
    if (textFields.some((v) => v !== undefined && typeof v !== 'string')
      || (body.showBankDetailsPage !== undefined && typeof body.showBankDetailsPage !== 'boolean')
      || (body._id !== undefined && body._id !== null && body._id !== '' && !mongoose.isValidObjectId(body._id))) {
      res.status(400).send('Invalid bank details')
      return
    }
    let bankDetails: env.BankDetails | null = null
    if (body._id) {
      bankDetails = await BankDetails.findById(body._id)
      // An _id from another scope is not this caller's row: an agency
      // must never be able to overwrite the platform row (or another
      // agency's) by guessing its id, and the platform row is only
      // editable in the global scope.
      if (bankDetails) {
        const rowSupplier = bankDetails.supplier?.toString()
        if (scope.kind === 'agency' && rowSupplier !== scope.supplier.toString()) {
          res.status(403).send('Bank details do not belong to this agency')
          return
        }
        if (scope.kind === 'global' && rowSupplier) {
          res.status(403).send('Bank details belong to an agency; select that agency to edit them')
          return
        }
      }
    }

    const {
      accountHolder,
      bankName,
      iban,
      swiftBic,
      showBankDetailsPage,
    } = body

    // F8 / W5 S5 — same IBAN (mod-97) + SWIFT validation as the form:
    // a non-empty value must be valid (empty stays allowed — the form's
    // HTML `required` blocks an empty submit in the browser).
    if ((typeof iban === 'string' && iban.trim() && !isValidIban(iban))
      || (typeof swiftBic === 'string' && swiftBic.trim() && !isValidSwiftBic(swiftBic))) {
      res.status(400).send('Invalid bank details')
      return
    }

    if (bankDetails) {
      bankDetails.accountHolder = accountHolder
      bankDetails.bankName = bankName
      bankDetails.iban = iban
      bankDetails.swiftBic = swiftBic
      bankDetails.showBankDetailsPage = showBankDetailsPage
      await bankDetails.save()
    } else {
      // Wave D (auth P3-11) — atomic upsert on the scope filter
      // (backed by the partial unique index for agency rows): two
      // concurrent first-writes can no longer both insert. A
      // duplicate-key loser re-reads the winner's row and updates it.
      const fields = { accountHolder, bankName, iban, swiftBic, showBankDetailsPage }
      try {
        bankDetails = await BankDetails.findOneAndUpdate(
          scopeFilter(scope),
          { $set: fields, ...(scope.kind === 'agency' ? { $setOnInsert: { supplier: scope.supplier } } : {}) },
          { new: true, upsert: true, setDefaultsOnInsert: true },
        )
      } catch (err) {
        if ((err as { code?: number })?.code !== 11000) {
          throw err
        }
        bankDetails = await BankDetails.findOneAndUpdate(
          scopeFilter(scope),
          { $set: fields },
          { new: true },
        )
      }
    }

    res.json(bankDetails)
  } catch (err) {
    logger.error(`[bankDetails.upsert] ${tDefault('ERROR')}`, { body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get BankDetails.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const get = async (req: Request, res: Response) => {
  try {
    const scope = scopeFor(req)
    if (!scope) {
      res.status(403).send('Agency membership is required')
      return
    }
    const bankDetails = await BankDetails.findOne(scopeFilter(scope))
    res.json(bankDetails)
  } catch (err) {
    logger.error(`[bankDetails.get] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
