import { sendCaughtError } from '../utils/httpError'
import path from 'node:path'
import asyncFs from 'node:fs/promises'
import escapeStringRegexp from 'escape-string-regexp'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import { nanoid } from 'nanoid'
import * as bookcarsTypes from ':bookcars-types'
import { tDefault } from '../lang/i18n'
import * as env from '../config/env.config'
import User from '../models/User'
import NotificationCounter from '../models/NotificationCounter'
import Notification from '../models/Notification'
import AdditionalDriver from '../models/AdditionalDriver'
import Booking from '../models/Booking'
import Car from '../models/Car'
import DateBasedPrice from '../models/DateBasedPrice'
import * as helper from '../utils/helper'
import * as logger from '../utils/logger'
import { sendApiError, tForRequest } from '../utils/apiError'
import { strictPage, strictSize } from '../utils/pagination'
import { canDeleteOwnedTempFile } from '../utils/authorization'
import { contentMatchesExtension } from '../utils/fileContent'
import { agencySupplierId, AgencyPermission, filterSupplierFiscalFields, hasAgencyPermission, logAdminCrossAgencyAccess, supplierFiscalAccess } from '../utils/agencyAuthorization'
import { BOOKING_RESERVATION_STATUSES, reservationStatusOrExpr } from '../utils/bookingReservationHelper'
import Location from '../models/Location'
import { normalizeFiscalFields, applyFiscalFields } from '../utils/fiscal'
import { normalizePrintSettings } from '../utils/printSettings'
import { normalizeContractTerms } from '../utils/contractTerms'
import AgencyMembership from '../models/AgencyMembership'
import RentalPayment from '../models/RentalPayment'
import Invoice from '../models/Invoice'
import ContractCharge from '../models/ContractCharge'
import Quote from '../models/Quote'
import Fine from '../models/Fine'
import ContractSnapshot from '../models/ContractSnapshot'
import ContractInspection from '../models/ContractInspection'
import AgentSettlement from '../models/AgentSettlement'
import CashSession from '../models/CashSession'
import { supportsTransactions } from '../utils/ledger'
import { normalizeWhatsAppNumber, whatsappChangeAllowed } from '../utils/whatsappNumber'
import { normalizePhone, phoneChangeAllowed, INVALID_PHONE_MESSAGE } from '../utils/clientAttention'
import { isSeedSupplier } from '../utils/seedGuard'
import { isSupplierPubliclyListed } from '../utils/publicSupplier'
import { resolveStoredFilePath, unlinkStoredFile } from '../utils/storedFile'
import { avatarImageStoredPaths, carImageStoredPaths, locationImageStoredPaths } from '../utils/carImageDerivatives'
import CashMovement from '../models/CashMovement'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import Agent from '../models/Agent'
import Reminder from '../models/Reminder'
import BankDetails from '../models/BankDetails'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import ReportView from '../models/ReportView'
import Country from '../models/Country'
import LocationValue from '../models/LocationValue'
import ParkingSpot from '../models/ParkingSpot'

/**
 * Validate Supplier by fullname.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const validate = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.ValidateSupplierPayload } = req
  const { fullName } = body

  try {
    // Hardening loop 17 Dec: malformed types are a 400, not a 500.
    if (typeof fullName !== 'string' || !fullName.trim()) {
      res.status(400).send('Invalid fullName')
      return
    }
    const keyword = escapeStringRegexp(fullName)
    const options = 'i'
    const user = await User.findOne({
      type: bookcarsTypes.UserType.Supplier,
      fullName: { $regex: new RegExp(`^${keyword}$`), $options: options },
    })
    if (user) {
      res.sendStatus(204)
    } else {
      res.sendStatus(200)
    }
  } catch (err) {
    logger.error(`[supplier.validate] ${tDefault('ERROR')} ${fullName}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update Supplier.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const update = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.UpdateSupplierPayload } = req
  const { _id } = body

  try {
    if (!helper.isValidObjectId(_id)) {
      res.status(400).send('Invalid supplier id')
      return
    }

    // begin of security check
    // R15 (auth P1-1/P2-6) — Staff were never scoped to their agency
    // here: a Manager of agency A could rewrite agency B's profile
    // or blacklist ANY account (including the platform admin). Now:
    // Admin any supplier; Supplier only itself; Staff only the
    // agency their membership belongs to. Platform fields
    // (blacklisted / supplierCarLimit / priceChangeRate) are
    // admin-only below — a supplier must not raise its own cap or
    // clear its own blacklist through a Manager.
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    const isAdmin = sessionUser?.type === bookcarsTypes.UserType.Admin
    const ownAgencyId = agencySupplierId(req)
    if (!sessionUser
      || sessionUser.type === bookcarsTypes.UserType.User
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUserId !== _id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff && ownAgencyId !== _id)) {
      logger.error(`[supplier.update] Unauthorized attempt to update supplier ${_id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot update supplier information')
      return
    }
    // end of security check

    // Wave 2.11 fix — the admin reached this supplier without a
    // selector; audit the access with the supplier itself.
    if (sessionUser?.type === bookcarsTypes.UserType.Admin) {
      await logAdminCrossAgencyAccess(req, [_id], 'supplier:update')
    }

    // R15 (auth P1-1) — the target must actually be a supplier: the
    // old findById let this endpoint write supplier fields (and
    // blacklisted) onto admin/staff/customer rows.
    const supplier = await User.findOne({ _id, type: bookcarsTypes.UserType.Supplier })

    if (supplier) {
      // GA-PAR-01: fiscal identity + VAT (validated: trimmed, length-capped,
      // vatRate within 0-100). Invalid fiscal input rejects the update.
      const fiscal = normalizeFiscalFields(body as unknown as Record<string, unknown>)
      if (!fiscal.ok) {
        res.status(400).send(fiscal.error)
        return
      }
      // GA-Q4-1: per-agency editable contract terms (FR + AR). Invalid
      // input rejects the update; absent = leave unchanged, present
      // empty = clear (same semantics as the fiscal fields above).
      const terms = normalizeContractTerms(body as unknown as Record<string, unknown>)
      if (!terms.ok) {
        res.status(400).send(terms.error)
        return
      }
      // Car-Pro R2 (P1.12): document print settings, safe subset.
      // Absent = leave unchanged; present = whole-object replace.
      const printSettings = normalizePrintSettings(body as unknown as Record<string, unknown>)
      if (!printSettings.ok) {
        res.status(400).send(printSettings.error)
        return
      }
      const {
        fullName,
        phone,
        location,
        bio,
        payLater,
        whatsappNumber,
        licenseRequired,
        minimumRentalDays,
        priceChangeRate,
        supplierCarLimit,
        notifyAdminOnNewCar,
        blacklisted,
        publiclyListed,
      } = body
      // R24: numeric commercial fields must be JSON numbers when set
      // (true->[1], [5]->5, '5' string casts hid caller bugs; the admin
      // form sends number|undefined). Platform fields are only
      // validated for admins, matching where they are applied below.
      const numericChecks: [string, unknown][] = [['minimumRentalDays', minimumRentalDays]]
      if (isAdmin) {
        numericChecks.push(['priceChangeRate', priceChangeRate], ['supplierCarLimit', supplierCarLimit])
      }
      // R30: publiclyListed is a strict JSON boolean when present
      // (a 'false' string is truthy and would list a hidden agency).
      if (publiclyListed !== undefined && typeof publiclyListed !== 'boolean') {
        res.status(400).send('Invalid publiclyListed')
        return
      }
      const invalidNumeric = numericChecks.find(([, v]) => v !== undefined && v !== null && v !== '' && (typeof v !== 'number' || !Number.isFinite(v)))
      if (invalidNumeric) {
        res.status(400).send(`Invalid ${invalidNumeric[0]}`)
        return
      }
      // Opfix27 B - agency phone truth: a changed number must be
      // plausible (9-15 digits); the unchanged saved implausible
      // number stays editable. Previously only the model validator
      // ran (short numbers passed, truly invalid ones 500'd).
      if (phone !== undefined && phone !== null && phone !== ''
        && (typeof phone !== 'string' || phone.trim().length > 32
          || !phoneChangeAllowed(phone, supplier.phone))) {
        res.status(400).send(INVALID_PHONE_MESSAGE)
        return
      }
      supplier.fullName = fullName
      // R28 #7: stored digit-normalised (Arabic-Indic -> ASCII).
      supplier.phone = typeof phone === 'string' ? normalizePhone(phone) : phone
      supplier.location = location
      supplier.bio = bio
      supplier.payLater = payLater
      // WhatsApp payment flow: absent = leave unchanged, present
      // (incl. empty) = set/clear. R16 P2-7 — stored canonical
      // E.164 (+212...) so the customer's wa.me link always works;
      // a Moroccan local number (06...) is converted, anything
      // unusable is refused here instead of at the customer.
      if (whatsappNumber !== undefined) {
        const normalized = normalizeWhatsAppNumber(whatsappNumber)
        if (!normalized.ok && !whatsappChangeAllowed(whatsappNumber, supplier.whatsappNumber)) {
          res.status(400).send('Invalid WhatsApp number: use international format (e.g. +212612345678) or a Moroccan local number (06...)')
          return
        }
        // Unchanged legacy value: keep the stored string exactly.
        supplier.whatsappNumber = normalized.ok ? normalized.value : supplier.whatsappNumber
      }
      supplier.licenseRequired = licenseRequired
      // R30: absent = leave unchanged (older admin forms do not send
      // it); present boolean = set storefront visibility.
      if (publiclyListed !== undefined) {
        supplier.publiclyListed = publiclyListed
      }
      supplier.minimumRentalDays = minimumRentalDays
      supplier.notifyAdminOnNewCar = notifyAdminOnNewCar
      // R15 (auth P2-6) — platform commercial controls are
      // admin-only; agency callers keep their stored values even
      // when the payload carries different ones (the admin form
      // echoes them back, so ignoring is not a breaking change).
      if (isAdmin) {
        supplier.priceChangeRate = priceChangeRate
        supplier.supplierCarLimit = supplierCarLimit
        const wasBlacklisted = !!supplier.blacklisted
        supplier.blacklisted = !!blacklisted
        if (supplier.blacklisted && !wasBlacklisted) {
          // Blacklisting revokes live sessions immediately.
          supplier.tokenVersion = (supplier.tokenVersion ?? 0) + 1
        }
      }
      applyFiscalFields(supplier as unknown as Record<string, any>, fiscal)
      if (terms.present.has('contractTermsFr')) {
        supplier.contractTermsFr = terms.value.contractTermsFr
      }
      if (terms.present.has('contractTermsAr')) {
        supplier.contractTermsAr = terms.value.contractTermsAr
      }
      if (printSettings.present) {
        supplier.printSettings = printSettings.value
      }

      await supplier.save()
      // R28 roles (gap-hunt #1): same fiscal tier as getSupplier.
      // ManageAgencyProfile is Owner-only today (Admin/self resolve
      // 'full'), so this is defence in depth if that grant widens.
      res.json(filterSupplierFiscalFields({
        _id,
        fullName: supplier.fullName,
        phone: supplier.phone,
        location: supplier.location,
        bio: supplier.bio,
        avatar: supplier.avatar,
        payLater: supplier.payLater,
        whatsappNumber: supplier.whatsappNumber || '',
        contracts: supplier.contracts,
        minimumRentalDays: supplier.minimumRentalDays,
        licenseRequired: supplier.licenseRequired,
        priceChangeRate: supplier.priceChangeRate,
        supplierCarLimit: supplier.supplierCarLimit,
        publiclyListed: supplier.publiclyListed,
        notifyAdminOnNewCar: supplier.notifyAdminOnNewCar,
        blacklisted: supplier.blacklisted,
        ice: supplier.ice,
        registreCommerce: supplier.registreCommerce,
        identifiantFiscal: supplier.identifiantFiscal,
        patente: supplier.patente,
        rib: supplier.rib,
        fiscalAddress: supplier.fiscalAddress,
        city: supplier.city,
        vatEnabled: supplier.vatEnabled,
        vatRate: supplier.vatRate,
        stampFile: supplier.stampFile,
        contractTermsFr: supplier.contractTermsFr,
        contractTermsAr: supplier.contractTermsAr,
        printSettings: supplier.printSettings,
      }, isAdmin || sessionUser.type === bookcarsTypes.UserType.Supplier
        ? 'full'
        : supplierFiscalAccess(req.agency)))
      return
    }
    logger.error('[supplier.update] Supplier not found:', _id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[supplier.update] ${tDefault('ERROR')} ${_id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * R13-DATA-01 — purge-blocker pre-checks at supplier scope, mirroring
 * the booking-purge guard set (bookingController.ts:3126-3147) keyed by
 * supplier instead of booking. Returns the first blocker found, or
 * null when the supplier has no linked rows and may be deleted.
 * Exported for reuse by userController.deleteUsers (bulk path).
 *
 * @param {string} supplierId
 * @returns {Promise<{ type: string, label: string } | null>}
 */
export const findSupplierPurgeBlocker = async (supplierId: string): Promise<{ type: string, label: string } | null> => {
  // Wave D (R14 #10 + auth P3-8) — coverage extended to every
  // money/history row keyed by supplier: cash movements, ANY cash
  // session (closed sessions are the Z-report history), maintenance
  // expenses/schedules/work-orders, agents and reminders. Config
  // rows (bank details, return settings, report views, owned
  // locations/countries, seasonal prices) cascade instead — see
  // cascadeSupplierOwnedRows below.
  const [booking, payment, invoice, charge, quote, fine, snapshot, inspection, settlement, session, movement, maintExpense, maintSchedule, maintWorkOrder, agent, reminder] = await Promise.all([
    Booking.findOne({ supplier: supplierId }).select('_id').lean(),
    RentalPayment.findOne({ supplier: supplierId }).select('_id').lean(),
    Invoice.findOne({ supplier: supplierId }).select('_id').lean(),
    ContractCharge.findOne({ supplier: supplierId }).select('_id').lean(),
    Quote.findOne({ supplier: supplierId }).select('_id').lean(),
    Fine.findOne({ supplier: supplierId }).select('_id').lean(),
    ContractSnapshot.findOne({ supplier: supplierId }).select('_id').lean(),
    ContractInspection.findOne({ supplier: supplierId }).select('_id').lean(),
    AgentSettlement.findOne({ supplier: supplierId }).select('_id').lean(),
    CashSession.findOne({ supplier: supplierId }).select('_id').lean(),
    CashMovement.findOne({ supplier: supplierId }).select('_id').lean(),
    MaintenanceExpense.findOne({ supplier: supplierId }).select('_id').lean(),
    MaintenanceSchedule.findOne({ supplier: supplierId }).select('_id').lean(),
    MaintenanceWorkOrder.findOne({ supplier: supplierId }).select('_id').lean(),
    Agent.findOne({ supplier: supplierId }).select('_id').lean(),
    Reminder.findOne({ supplier: supplierId }).select('_id').lean(),
  ])
  const blockers: Array<[unknown, string, string]> = [
    [booking, 'BOOKING', 'bookings'],
    [payment, 'RENTAL_PAYMENT', 'rental payments'],
    [invoice, 'INVOICE', 'invoices'],
    [charge, 'CONTRACT_CHARGE', 'contract charges'],
    [quote, 'QUOTE', 'quotes'],
    [fine, 'FINE', 'fines'],
    [snapshot, 'CONTRACT_SNAPSHOT', 'contract snapshots'],
    [inspection, 'CONTRACT_INSPECTION', 'contract inspections'],
    [settlement, 'AGENT_SETTLEMENT', 'agent settlements'],
    [session, 'CASH_SESSION', 'cash sessions'],
    [movement, 'CASH_MOVEMENT', 'cash movements'],
    [maintExpense, 'MAINTENANCE_EXPENSE', 'maintenance expenses'],
    [maintSchedule, 'MAINTENANCE_SCHEDULE', 'maintenance schedules'],
    [maintWorkOrder, 'MAINTENANCE_WORK_ORDER', 'maintenance work orders'],
    [agent, 'AGENT', 'agents'],
    [reminder, 'REMINDER', 'reminders'],
  ]
  const found = blockers.find(([row]) => !!row)
  return found ? { type: found[1], label: found[2] } : null
}

/**
 * Wave D (auth P3-8 + R14 #11) — cascade the supplier-owned CONFIG
 * rows that used to orphan on purge: bank details, return settings,
 * report views, owned locations/countries (with their values and
 * parking spots) and the cars' seasonal-price rows (the bulk-delete
 * path missed those). Money/history rows are blockers above, never
 * deleted here. Shared by deleteSupplier and userController
 * deleteUsers so the two cascades cannot fork again.
 */
export const cascadeSupplierOwnedRows = async (
  supplierId: string,
  cars: Array<{ dateBasedPrices?: unknown[] }>,
  opts: { session?: mongoose.ClientSession } = {},
): Promise<string[]> => {
  await BankDetails.deleteMany({ supplier: supplierId }, opts)
  await AgencyReturnSettings.deleteMany({ supplier: supplierId }, opts)
  await ReportView.deleteMany({ supplier: supplierId }, opts)
  const locations = await Location.find({ supplier: supplierId }).select('_id values parkingSpots image').lean()
  // R34 (gap-hunt #1): owned location images (private original +
  // derivatives + legacy public original) are returned for the
  // caller to unlink AFTER its transaction commits — files are
  // not transactional, and these used to orphan on purge.
  const locationImageFiles = locations.flatMap((location) => (location.image
    ? locationImageStoredPaths(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, location.image)
    : []))
  const countries = await Country.find({ supplier: supplierId }).select('_id values').lean()
  const parkingSpotIds = locations.flatMap((location) => location.parkingSpots || [])
  const parkingSpots = parkingSpotIds.length
    ? await ParkingSpot.find({ _id: { $in: parkingSpotIds } }).select('_id values').lean()
    : []
  const valueIds = [
    ...locations.flatMap((location) => location.values || []),
    ...countries.flatMap((country) => country.values || []),
    ...parkingSpots.flatMap((spot) => spot.values || []),
  ]
  if (parkingSpotIds.length) {
    await ParkingSpot.deleteMany({ _id: { $in: parkingSpotIds } }, opts)
  }
  if (valueIds.length) {
    await LocationValue.deleteMany({ _id: { $in: valueIds as mongoose.Types.ObjectId[] } }, opts)
  }
  await Location.deleteMany({ supplier: supplierId }, opts)
  await Country.deleteMany({ supplier: supplierId }, opts)
  for (const car of cars) {
    if (car.dateBasedPrices?.length) {
      await DateBasedPrice.deleteMany({ _id: { $in: car.dateBasedPrices as mongoose.Types.ObjectId[] } }, opts)
    }
  }
  return locationImageFiles
}

/**
 * Delete Supplier by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteSupplier = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || sessionUser.type != bookcarsTypes.UserType.Admin) {
      logger.error(`[supplier.delete] Unauthorized attempt to delete supplier ${id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot delete supplier')
      return
    }
    // end of security check

    // R18 — malformed id is a client error, not a CastError 500.
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).send('Invalid supplier id')
      return
    }
    const supplier = await User.findById(id)
    if (supplier) {
      // NEW-P2-11 — the GA supplier is seed data and is never
      // hard-deleted, even with zero linked rows.
      if (isSeedSupplier(supplier.fullName)) {
        res.status(409).send(`SEED_PROTECTED: Supplier ${id} is seed data and cannot be deleted.`)
        return
      }

      // R13-DATA-01 — purge-blocker pre-checks at supplier scope (same
      // guard set as the booking purge, bookingController.ts:3126-3147).
      // Any linked booking, money row or open cash session blocks the
      // delete with 409 naming the blocker. Money rows are NEVER
      // deleted by the cascade — the booking/client purge precedent is
      // block-don't-delete, and deleting RentalPayment/Invoice rows
      // would destroy the audit trail.
      const blocker = await findSupplierPurgeBlocker(id)
      if (blocker) {
        res.status(409).send(`PURGE_BLOCKED_${blocker.type}: Supplier ${id} has ${blocker.label} and cannot be deleted.`)
        return
      }

      // Collect every owned file first; they are unlinked AFTER the
      // database transaction commits (files are not transactional).
      // R15 — stored filenames are containment-checked before any
      // unlink (a poisoned `../../` value must not delete outside
      // the CDN dirs); rejected names are simply skipped.
      const filesToDelete: string[] = []
      const collectStored = (dir: string, name?: string | null) => {
        const resolved = resolveStoredFilePath(dir, name)
        if (resolved) {
          filesToDelete.push(resolved)
        }
      }
      // R34: private original + derivatives + legacy public
      // original (shared defaults own no deletable path).
      if (supplier.avatar) {
        for (const file of avatarImageStoredPaths(env.CDN_USERS, env.CDN_USERS_PRIVATE, supplier.avatar)) {
          filesToDelete.push(file)
        }
      }
      if (supplier.contracts && supplier.contracts.length > 0) {
        for (const contract of supplier.contracts) {
          collectStored(env.CDN_CONTRACTS, contract.file)
        }
      }
      collectStored(env.CDN_CONTRACTS, supplier.stampFile)
      const cars = await Car.find({ supplier: id })
      for (const car of cars) {
        // R33: private original + public derivatives (+ legacy
        // public original) for cover and gallery alike.
        for (const image of [car.image, ...(car.images || [])]) {
          if (image) {
            for (const file of carImageStoredPaths(env.CDN_CARS, env.CDN_CARS_PRIVATE, image)) {
              filesToDelete.push(file)
            }
          }
        }
        for (const doc of car.documents || []) {
          collectStored(env.CDN_CAR_DOCUMENTS, doc.file)
        }
      }
      const additionalDrivers = (
        await Booking
          .find(
            { supplier: id, _additionalDriver: { $ne: null } },
          )
          .select('_additionalDriver -_id')
          .lean()
      ).map((b) => b._additionalDriver)

      // R13-DATA-01 — the whole cascade runs in one transaction (the
      // supportsTransactions() pattern from
      // contractOperationController.ts) so a mid-cascade failure cannot
      // half-delete an agency. Without transaction support the deletes
      // run in the same order, unbatched, as before.
      const deleteDbRows = async (dbSession?: mongoose.ClientSession) => {
        const opts = dbSession ? { session: dbSession } : {}
        await User.deleteOne({ _id: id }, opts)
        await NotificationCounter.deleteMany({ user: id }, opts)
        await Notification.deleteMany({ user: id }, opts)
        // H-024 (hardening Wave 4): the cascade predates agency memberships and
        // left them behind - a deleted agency's staff kept an active membership
        // (and therefore a live agency context in verifyToken) pointing at a
        // supplier that no longer exists. Remove the agency's memberships with
        // the rest of its data. The staff user accounts themselves are global
        // and stay; with no active membership they fail closed at verifyToken.
        // R15 gate repair — stamp explicit deactivation on the
        // agency's staff before their memberships go, so their
        // sessions/sign-in die with the agency (re-linking to
        // another agency clears the stamp).
        const agencyMemberships = await AgencyMembership.find({ supplier: id }).select('user').lean()
        if (agencyMemberships.length > 0) {
          await User.updateMany(
            {
              _id: { $in: agencyMemberships.map((m) => m.user) },
              type: bookcarsTypes.UserType.Staff,
              $or: [{ deactivatedAt: { $exists: false } }, { deactivatedAt: null }],
            },
            { $set: { deactivatedAt: new Date() }, $inc: { tokenVersion: 1 } },
            opts,
          )
        }
        await AgencyMembership.deleteMany({ supplier: id }, opts)
        await AdditionalDriver.deleteMany({ _id: { $in: additionalDrivers } }, opts)
        await Booking.deleteMany({ supplier: id }, opts)
        await Car.deleteMany({ supplier: id }, opts)
        filesToDelete.push(...await cascadeSupplierOwnedRows(id, cars, opts))
      }

      const dbSession = await mongoose.startSession()
      try {
        if (supportsTransactions()) {
          await dbSession.withTransaction(() => deleteDbRows(dbSession))
        } else {
          await deleteDbRows()
        }
      } finally {
        await dbSession.endSession()
      }

      // Best-effort file cleanup after the commit: a failed unlink must
      // not 400 a delete that already committed.
      for (const file of filesToDelete) {
        try {
          if (await helper.pathExists(file)) {
            await asyncFs.unlink(file)
          }
        } catch (unlinkErr) {
          logger.warn(`[supplier.delete] Failed to delete file for supplier ${id}`, unlinkErr)
        }
      }
    } else {
      res.sendStatus(204)
      return
    }
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[supplier.delete] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Supplier by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getSupplier = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Supplier Id not valid')
      return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const canReadSupplier = !!sessionUser && (
      sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && agencySupplierId(req) === id
        && hasAgencyPermission(req.agency, AgencyPermission.ReadAgencyProfile))
    )
    if (!canReadSupplier) {
      res.status(403).send('Forbidden: You cannot read this supplier')
      return
    }

    const user = await User.findOne({ _id: id, type: bookcarsTypes.UserType.Supplier }).lean()

    if (!user) {
      logger.error('[supplier.getSupplier] Supplier not found:', id)
      res.sendStatus(204)
      return
    }
    const {
      _id,
      email,
      fullName,
      avatar,
      phone,
      location,
      bio,
      payLater,
      whatsappNumber,
      contracts,
      licenseRequired,
      minimumRentalDays,
      priceChangeRate,
      supplierCarLimit,
      notifyAdminOnNewCar,
      blacklisted,
      publiclyListed,
      ice,
      registreCommerce,
      identifiantFiscal,
      patente,
      rib,
      fiscalAddress,
      city,
      vatEnabled,
      vatRate,
      stampFile,
      contractTermsFr,
      contractTermsAr,
      printSettings,
    } = user

    // R28 roles (gap-hunt #1): ReadAgencyProfile holders no longer
    // all receive the RIB / fiscal IDs / stamp filename. Admin and
    // the supplier itself stay whole; staff tiers come from
    // supplierFiscalAccess (Mechanic/ReadOnly masked, counter RIB
    // masked by default pending the owner's ruling).
    const fiscalAccess = sessionUser.type === bookcarsTypes.UserType.Admin
      || sessionUser.type === bookcarsTypes.UserType.Supplier
      ? 'full' as const
      : supplierFiscalAccess(req.agency)
    res.json(filterSupplierFiscalFields({
      _id,
      email,
      fullName,
      avatar,
      phone,
      location,
      bio,
      payLater,
      whatsappNumber: whatsappNumber || '',
      contracts,
      licenseRequired,
      minimumRentalDays,
      priceChangeRate,
      supplierCarLimit,
      notifyAdminOnNewCar,
      blacklisted,
      // Publish gate state for the admin toggle; absent = legacy
      // listed (the form only sends it back when actually changed).
      publiclyListed,
      ice,
      registreCommerce,
      identifiantFiscal,
      patente,
      rib,
      fiscalAddress,
      city,
      vatEnabled,
      vatRate,
      stampFile,
      contractTermsFr,
      contractTermsAr,
      printSettings,
    }, fiscalAccess))
  } catch (err) {
    logger.error(`[supplier.getSupplier] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Suppliers.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getSuppliers = async (req: Request, res: Response) => {
  try {
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 500)
    // R18 — page/size must be positive integers (unknown/0/negative 400).
    if (!Number.isInteger(page) || !Number.isInteger(size)) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const keyword = escapeStringRegexp(String(req.query.s || ''))
    const options = 'i'

    const data = await User.aggregate(
      [
        {
          $match: {
            type: bookcarsTypes.UserType.Supplier,
            fullName: { $regex: keyword, $options: options },
          },
        },
        {
          $lookup: {
            from: 'Car',
            let: { supplierId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$supplier', '$$supplierId'] },
                  // R11-N18 — a trashed car is not fleet: count
                  // non-trashed cars only (the retired Centre Logan
                  // counted 10 here vs the fleet summary's 9).
                  deletedAt: null,
                },
              },
            ],
            as: 'car',
          },
        },
        { $unwind: { path: '$car', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: '$_id',
            fullName: { $first: '$fullName' },
            avatar: { $first: '$avatar' },
            carCount: { $sum: { $cond: [{ $ifNull: ['$car', false] }, 1, 0] } },
          },
        },
        {
          $facet: {
            resultData: [{ $sort: { fullName: 1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
            pageInfo: [
              {
                $count: 'totalRecords',
              },
            ],
          },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    data[0].resultData = data[0].resultData.map((supplier: env.User & { carCount: number }) => {
      const { _id, fullName, avatar, carCount } = supplier
      return { _id, fullName, avatar, carCount }
    })

    res.json(data)
  } catch (err) {
    logger.error(`[supplier.getSuppliers] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get all Suppliers.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getAllSuppliers = async (req: Request, res: Response) => {
  try {
    const agencySession = !!req.user && [
      bookcarsTypes.UserType.Admin,
      bookcarsTypes.UserType.Supplier,
      bookcarsTypes.UserType.Staff,
    ].includes(req.user.type)
    // Empty-lists fix (23 Dec 2026): an agency without an avatar was
    // filtered out here, so the admin panel's supplier scope came
    // back empty and contracts/cars (and every sibling list fed by
    // getAllSuppliers) rendered empty. Agency sessions must see
    // every agency; the avatar rule stays public-storefront only.
    let data = await User.aggregate(
      [
        {
          $match: agencySession
            ? { type: bookcarsTypes.UserType.Supplier }
            : { type: bookcarsTypes.UserType.Supplier, avatar: { $ne: null } },
        },
        { $sort: { fullName: 1, _id: 1 } },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    // R30: this endpoint is public (storefront supplier filter) AND
    // used by the admin panel. Agency sessions (admin/supplier/staff)
    // keep the full list; anonymous and customer callers no longer
    // see a non-listed supplier — in particular the seed/test
    // supplier "GA Qualification Agency" that was publicly exposed.
    if (!agencySession) {
      data = data.filter((supplier) => isSupplierPubliclyListed(supplier))
    }

    data = data.map((supplier) => {
      const { _id, fullName, avatar } = supplier
      return { _id, fullName, avatar }
    })

    res.json(data)
  } catch (err) {
    logger.error(`[supplier.getAllSuppliers] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Frontend Suppliers.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getFrontendSuppliers = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetCarsPayload } = req
    // R18 — validate payload/dates/location before constructing ids.
    if (!body || typeof body !== 'object' || !mongoose.isValidObjectId(body.pickupLocation as string)) {
      res.status(400).send('Invalid pickup location')
      return
    }
    if (!body.from || !body.to || Number.isNaN(new Date(body.from).getTime()) || Number.isNaN(new Date(body.to).getTime())) {
      res.status(400).send('Invalid rental dates')
      return
    }
    const pickupLocation = new mongoose.Types.ObjectId(body.pickupLocation)
    const {
      carType,
      gearbox,
      mileage,
      fuelPolicy,
      deposit,
      carSpecs,
      ranges,
      multimedia,
      rating,
      seats,
      from,
      to,
    } = body


    if (new Date(from) >= new Date(to)) {
      res.status(400).send('Invalid rental dates')
      return
    }

    // Include pickupLocation and child locations in search results
    const locIds = await Location.find({
      $or: [
        { _id: pickupLocation },
        { parentLocation: pickupLocation },
      ],
    }).select('_id').lean()

    const locationIds = locIds.map((loc) => loc._id)

    const $match: mongoose.QueryFilter<bookcarsTypes.Car> = {
      $and: [
        // { locations: pickupLocation },
        { locations: { $in: locationIds } },
        { type: { $in: carType } },
        { gearbox: { $in: gearbox } },
        { fuelPolicy: { $in: fuelPolicy } },
        { available: true },
        { fullyBooked: { $in: [false, null] } },
        // Fleet statuses (scorecard #15): the public site never shows a
        // car in maintenance or stopped (absent = legacy inService).
        { operationalStatus: { $in: [bookcarsTypes.CarOperationalStatus.InService, null] } },
        // R7-16 — a trashed car must not surface through the supplier
        // search either (both sibling searches already filter
        // deletedAt: null; this one never did).
        { deletedAt: null },
      ],
    }

    if (carSpecs) {
      if (carSpecs.aircon) {
        $match.$and!.push({ aircon: true })
      }
      if (carSpecs.moreThanFourDoors) {
        $match.$and!.push({ doors: { $gt: 4 } })
      }
      if (carSpecs.moreThanFiveSeats) {
        $match.$and!.push({ seats: { $gt: 5 } })
      }
    }

    if (mileage) {
      if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Limited) {
        $match.$and!.push({ mileage: { $gt: -1 } })
      } else if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Unlimited) {
        $match.$and!.push({ mileage: -1 })
      } else if (mileage.length === 0) {
        res.json([])
        return
      }
    }

    if (deposit && deposit > -1) {
      $match.$and!.push({ deposit: { $lte: deposit } })
    }

    if (ranges) {
      $match.$and!.push({ range: { $in: ranges } })
    }

    if (multimedia && multimedia.length > 0) {
      for (const multimediaOption of multimedia) {
        $match.$and!.push({ multimedia: multimediaOption })
      }
    }

    if (rating && rating > -1) {
      $match.$and!.push({ rating: { $gte: rating } })
    }

    if (seats) {
      if (seats > -1) {
        if (seats === 6) {
          $match.$and!.push({ seats: { $gte: 5 } })
        } else {
          $match.$and!.push({ seats })
        }
      }
    }

    let $supplierMatch: mongoose.QueryFilter<any> = {}
    const days = helper.daysOrZero(from, to)
    if (days) {
      $supplierMatch = { $or: [{ 'supplier.minimumRentalDays': { $lte: days } }, { 'supplier.minimumRentalDays': null }] }
    }

    const data = await Car.aggregate(
      [
        { $match },
        {
          $lookup: {
            from: 'User',
            let: { userId: '$supplier' },
            pipeline: [
              {
                $match: {
                  // $expr: { $eq: ['$_id', '$$userId'] },
                  $and: [{ $expr: { $eq: ['$_id', '$$userId'] } }, { blacklisted: false }]
                },
              },
            ],
            as: 'supplier',
          },
        },
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: false } },
        {
          $match: $supplierMatch,
        },

        // begining of booking overlap check -----------------------------------
        // if (from, to) overlaps with a reserving booking of the car
        // (paid, confirmed, deposit, or an open pay-later hold) the car
        // will not be included in search results (GAP-M2: the check
        // always runs — `blockOnPay` no longer disables it).
        // ----------------------------------------------------------------------
        {
          $lookup: {
            from: 'Booking',
            let: { carId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$car', '$$carId'] },
                      {
                        // Match only bookings that overlap with the requested rental period
                        // (i.e., NOT completely before or after the requested time range)
                        $not: [
                          {
                            $or: [
                              // Booking ends at or before the requested rental period starts → no overlap
                              // (a pickup exactly at the previous return is a back-to-back rental)
                              { $lte: ['$to', new Date(from)] },
                              // Booking starts at or after the requested rental period ends → no overlap
                              { $gte: ['$from', new Date(to)] }
                            ]
                          }
                        ]
                      },
                      {
                        $and: [
                          // Terminal lifecycles (completed/cancelled contracts)
                          // no longer reserve the car (GAQ12B1, mirrors the
                          // enforcement helper's lifecycle exclusion).
                          { $not: { $in: ['$lifecycle', [bookcarsTypes.ContractLifecycle.Completed, bookcarsTypes.ContractLifecycle.Cancelled]] } },
                          // R6-17 — the shared reservation predicate
                          // (four legs, incl. the confirmed hold), so
                          // search can never drift from the
                          // enforcement helper again.
                          reservationStatusOrExpr(new Date()),
                        ],
                      },
                    ]
                  }
                }
              }
            ],
            as: 'overlappingBookings'
          }
        },
        {
          $match: {
            $expr: {
              // GAP-M2 — overlap protection always applies: a car with
              // overlapping bookings is never listed, whatever
              // `blockOnPay` says.
              $eq: [{ $size: '$overlappingBookings' }, 0]
            }
          }
        },
        // end of booking overlap check -----------------------------------

        // begining of supplierCarLimit -----------------------------------
        {
          // Add the "supplierCarLimit" field from the supplier to limit the number of cars per supplier
          $addFields: {
            maxAllowedCars: { $ifNull: ['$supplier.supplierCarLimit', Number.MAX_SAFE_INTEGER] }, // Use a fallback if supplierCarLimit is undefined
          },
        },
        {
          // Add a custom stage to limit cars per supplier
          $group: {
            _id: '$supplier._id', // Group by supplier
            supplierData: { $first: '$supplier' },
            cars: { $push: '$$ROOT' }, // Push all cars of the supplier into an array
            maxAllowedCars: { $first: '$maxAllowedCars' }, // Retain maxAllowedCars for each supplier
          },
        },
        {
          // Limit cars based on maxAllowedCars for each supplier
          $project: {
            supplier: '$supplierData',
            cars: {
              $cond: {
                if: { $eq: ['$maxAllowedCars', 0] }, // If maxAllowedCars is 0
                then: [], // Return an empty array (no cars)
                else: { $slice: ['$cars', 0, { $min: [{ $size: '$cars' }, '$maxAllowedCars'] }] }, // Otherwise, limit normally
              },
            },
          },
        },
        {
          // Flatten the grouped result and apply sorting
          $unwind: '$cars',
        },
        {
          // Ensure unique cars by grouping by car ID
          $group: {
            _id: '$cars._id',
            car: { $first: '$cars' },
          },
        },
        {
          $replaceRoot: { newRoot: '$car' }, // Replace the root document with the unique car object
        },
        // end of supplierCarLimit -----------------------------------

        {
          $group: {
            _id: '$supplier._id',
            fullName: { $first: '$supplier.fullName' },
            avatar: { $first: '$supplier.avatar' },
            // R30: carried only to filter non-listed suppliers below;
            // stripped before the response.
            publiclyListed: { $first: '$supplier.publiclyListed' },
            carCount: { $sum: 1 },
          },
        },
        { $sort: { fullName: 1 } },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )
    // R30: the public supplier filter never lists a non-listed
    // supplier (seed/test supplier included). Its cars remain in
    // public search under the platform brand (see getFrontendCars).
    const listed = data
      .filter((supplier) => isSupplierPubliclyListed(supplier))
      .map(({ publiclyListed, ...supplier }) => supplier)
    res.json(listed)
  } catch (err) {
    logger.error(`[supplier.getFrontendSuppliers] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Admin Suppliers.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getAdminSuppliers = async (req: Request, res: Response) => {
  try {
    const { body }: { body: bookcarsTypes.GetCarsPayload } = req
    // R18 — no payload / malformed filter arrays are 400, not 500.
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || (body.fuelPolicy !== undefined && !Array.isArray(body.fuelPolicy))
      || (body.carType !== undefined && !Array.isArray(body.carType))
      || (body.gearbox !== undefined && !Array.isArray(body.gearbox))
      || (body.mileage !== undefined && !Array.isArray(body.mileage))
      || (body.ranges !== undefined && !Array.isArray(body.ranges))
      || (body.multimedia !== undefined && !Array.isArray(body.multimedia))
      || (body.carSpecs !== undefined && (typeof body.carSpecs !== 'object' || body.carSpecs === null))) {
      res.status(400).send('Invalid supplier search payload')
      return
    }
    const {
      carType,
      gearbox,
      mileage,
      deposit,
      availability,
      fuelPolicy,
      carSpecs,
      ranges,
      multimedia,
      rating,
      seats,
    } = body
    const keyword = escapeStringRegexp(String(req.query.s || ''))
    const options = 'i'

    const $match: mongoose.QueryFilter<bookcarsTypes.Car> = {
      $and: [
        { name: { $regex: keyword, $options: options } },
        ...(Array.isArray(fuelPolicy) ? [{ fuelPolicy: { $in: fuelPolicy } }] : []),
        // R11-N18 — same omission as getSuppliers above: a trashed
        // car must not surface through the admin supplier search
        // either (R7-16 did the same for the storefront search).
        { deletedAt: null },
      ],
    }

    if (carSpecs) {
      if (carSpecs.aircon) {
        $match.$and!.push({ aircon: true })
      }
      if (carSpecs.moreThanFourDoors) {
        $match.$and!.push({ doors: { $gt: 4 } })
      }
      if (carSpecs.moreThanFiveSeats) {
        $match.$and!.push({ seats: { $gt: 5 } })
      }
    }

    if (carType) {
      $match.$and!.push({ type: { $in: carType } })
    }

    if (gearbox) {
      $match.$and!.push({ gearbox: { $in: gearbox } })
    }

    if (mileage) {
      if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Limited) {
        $match.$and!.push({ mileage: { $gt: -1 } })
      } else if (mileage.length === 1 && mileage[0] === bookcarsTypes.Mileage.Unlimited) {
        $match.$and!.push({ mileage: -1 })
      } else if (mileage.length === 0) {
        res.json([])
        return
      }
    }

    if (deposit && deposit > -1) {
      $match.$and!.push({ deposit: { $lte: deposit } })
    }

    if (Array.isArray(availability)) {
      if (availability.length === 1 && availability[0] === bookcarsTypes.Availablity.Available) {
        $match.$and!.push({ available: true })
      } else if (availability.length === 1 && availability[0] === bookcarsTypes.Availablity.Unavailable) {
        $match.$and!.push({ available: false })
      } else if (availability.length === 0) {
        res.json([])
        return
      }
    }

    if (ranges) {
      $match.$and!.push({ range: { $in: ranges } })
    }

    if (multimedia && multimedia.length > 0) {
      for (const multimediaOption of multimedia) {
        $match.$and!.push({ multimedia: multimediaOption })
      }
    }

    if (rating && rating > -1) {
      $match.$and!.push({ rating: { $gte: rating } })
    }

    if (seats) {
      if (seats > -1) {
        if (seats === 6) {
          $match.$and!.push({ seats: { $gte: 5 } })
        } else {
          $match.$and!.push({ seats })
        }
      }
    }

    const data = await Car.aggregate(
      [
        { $match },
        {
          $lookup: {
            from: 'User',
            let: { userId: '$supplier' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$_id', '$$userId'] },
                },
              },
            ],
            as: 'supplier',
          },
        },
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: false } },
        {
          $group: {
            _id: '$supplier._id',
            fullName: { $first: '$supplier.fullName' },
            avatar: { $first: '$supplier.avatar' },
            carCount: { $sum: 1 },
          },
        },
        { $sort: { fullName: 1 } },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    res.json(data)
  } catch (err) {
    logger.error(`[supplier.getAdminSuppliers] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Upload a contract to temp folder.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createContract = async (req: Request, res: Response) => {
  const { language } = req.params

  try {
    if (!req.file) {
      res.status(400).send('Contract file is required'); return
    }
    if (!req.file.originalname.includes('.')) {
      res.status(400).send('File extension not found'); return
    }
    if (!helper.validateLanguage(language)) {
      res.status(400).send('Language not valid'); return
    }

    const filename = `${req.user?._id}_${nanoid()}_${language}${path.extname(req.file.originalname)}`
    const filepath = path.join(env.CDN_TEMP_CONTRACTS, filename)

    // security check: restrict allowed extensions
    const ext = path.extname(filename)
    if (!env.allowedContractExtensions.includes(ext.toLowerCase())) {
      res.status(400).send('Invalid contract file type')
      return
    }

    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid contract file type')
      return
    }

    await asyncFs.writeFile(filepath, req.file.buffer)
    res.json(filename)
  } catch (err) {
    logger.error(`[supplier.createContract] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update a contract.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateContract = async (req: Request, res: Response) => {
  const { supplierId: id, language } = req.params
  const { file } = req

  try {
    if (!file) {
      res.status(400).send('Contract file is required'); return
    }
    if (!file.originalname.includes('.')) {
      res.status(400).send('File extension not found'); return
    }
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Supplier Id not valid'); return
    }
    if (!helper.validateLanguage(language)) {
      res.status(400).send('Language not valid'); return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const supplier = await User.findOne({ _id: id, type: bookcarsTypes.UserType.Supplier })
    const canManageContract = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && agencySupplierId(req) === id
        && hasAgencyPermission(req.agency, AgencyPermission.ManagePrivateDocuments)))
    if (!canManageContract) {
      res.status(403).send('Forbidden: You cannot update this supplier contract')
      return
    }

    if (supplier) {
      const contract = supplier.contracts?.find((c) => c.language === language)
      if (contract?.file) {
        await unlinkStoredFile(env.CDN_CONTRACTS, contract.file)
      }

      const filename = `${supplier._id}_${language}${path.extname(file.originalname)}`
      const filepath = path.join(env.CDN_CONTRACTS, filename)

      // security check: restrict allowed extensions
      const ext = path.extname(filename)
      if (!env.allowedContractExtensions.includes(ext.toLowerCase())) {
        res.status(400).send('Invalid contract file type')
        return
      }

      if (!contentMatchesExtension(file.buffer, ext)) {
        res.status(400).send('Invalid contract file type')
        return
      }

      await asyncFs.writeFile(filepath, file.buffer)
      if (!contract) {
        supplier.contracts?.push({ language, file: filename })
      } else {
        contract.file = filename
      }
      await supplier.save()
      res.json(filename)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[supplier.updateContract] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a contract.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteContract = async (req: Request, res: Response) => {
  const { supplierId: id, language } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Supplier Id not valid'); return
    }
    if (!helper.validateLanguage(language)) {
      res.status(400).send('Language not valid'); return
    }
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const supplier = await User.findOne({ _id: id, type: bookcarsTypes.UserType.Supplier })
    const canManageContract = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && agencySupplierId(req) === id
        && hasAgencyPermission(req.agency, AgencyPermission.ManagePrivateDocuments)))
    if (!canManageContract) {
      res.status(403).send('Forbidden: You cannot delete this supplier contract')
      return
    }

    if (supplier) {
      const contract = supplier.contracts?.find((c) => c.language === language)
      if (contract?.file) {
        await unlinkStoredFile(env.CDN_CONTRACTS, contract.file)
        await User.updateOne(
          { _id: supplier._id, 'contracts.language': language },
          { $set: { 'contracts.$.file': null } },
        )
      }
      res.sendStatus(200)
      return
    }
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[supplier.deleteContract] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-14: upload the agency stamp image used by the contract snapshot
 * PDF. Mirrors updateContract exactly: same can-manage check (platform
 * admin / self supplier / staff with ManagePrivateDocuments), same
 * private contracts store (CDN_CONTRACTS), same content-sniffing. The
 * file must be a JPG/PNG image (pdf-lib can only embed PNG/JPG); webp
 * and PDF are rejected even though other contract uploads accept them.
 * The stored name is `stamp_<supplierId>_<nanoid>.<ext>`; replacing a
 * stamp unlinks the previous file. The filename is recorded on the
 * supplier as `stampFile` — never settable through the generic supplier
 * update. A stamp-less agency renders the snapshot without a stamp.
 */
export const uploadStamp = async (req: Request, res: Response) => {
  const { supplierId: id } = req.params
  const { file } = req

  try {
    if (!file) {
      throw new Error('req.file not found')
    }
    if (!file.originalname.includes('.')) {
      throw new Error('File extension not found')
    }
    if (!helper.isValidObjectId(id)) {
      throw new Error('Supplier Id not valid')
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const supplier = await User.findOne({ _id: id, type: bookcarsTypes.UserType.Supplier })
    const canManageStamp = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && agencySupplierId(req) === id
        && hasAgencyPermission(req.agency, AgencyPermission.ManagePrivateDocuments)))
    if (!canManageStamp) {
      res.status(403).send('Forbidden: You cannot update this supplier stamp')
      return
    }

    if (supplier) {
      // security check: restrict allowed extensions (JPG/PNG only —
      // the snapshot renderer embeds with pdf-lib, which has no webp).
      const ext = path.extname(file.originalname).toLowerCase()
      if (!['.jpg', '.jpeg', '.png'].includes(ext)) {
        res.status(400).send('Invalid stamp file type')
        return
      }
      if (!contentMatchesExtension(file.buffer, ext)) {
        res.status(400).send('Invalid stamp file type')
        return
      }

      const filename = `stamp_${supplier._id.toString()}_${nanoid(12)}${ext}`
      const filepath = path.join(env.CDN_CONTRACTS, filename)
      await asyncFs.writeFile(filepath, file.buffer)

      // Replace: unlink the previous stamp file (best effort — a stale
      // file must never fail the upload).
      if (supplier.stampFile && supplier.stampFile !== filename) {
        try {
          await unlinkStoredFile(env.CDN_CONTRACTS, supplier.stampFile)
        } catch (oldErr) {
          logger.error('[supplier.uploadStamp] previous stamp unlink failed', oldErr)
        }
      }

      supplier.stampFile = filename
      await supplier.save()
      res.json(filename)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[supplier.uploadStamp] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-14: delete the agency stamp (record + stored file); the agency
 * renders stamp-less snapshots afterwards. Same can-manage check as
 * uploadStamp.
 */
export const deleteStamp = async (req: Request, res: Response) => {
  const { supplierId: id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Supplier Id not valid')
      return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const supplier = await User.findOne({ _id: id, type: bookcarsTypes.UserType.Supplier })
    const canManageStamp = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && agencySupplierId(req) === id
        && hasAgencyPermission(req.agency, AgencyPermission.ManagePrivateDocuments)))
    if (!canManageStamp) {
      res.status(403).send('Forbidden: You cannot delete this supplier stamp')
      return
    }

    if (supplier) {
      if (supplier.stampFile) {
        await unlinkStoredFile(env.CDN_CONTRACTS, supplier.stampFile)
        // The stamp is the only mutation here, so unset it directly;
        // no document save follows (the in-memory value must not be
        // written back over the unset).
        await User.updateOne({ _id: supplier._id }, { $unset: { stampFile: '' } })
      }
      res.sendStatus(200)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[supplier.deleteStamp] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GA-PAR-14: download the agency stamp image (private, no-store).
 * Read check mirrors the manage check with ReadPrivateDocuments for
 * staff; the file itself is server-generated, so the stored name is
 * still basename-guarded before it touches the filesystem.
 */
export const getStamp = async (req: Request, res: Response) => {
  const { supplierId: id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Supplier Id not valid')
      return
    }

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    const supplier = await User.findOne({ _id: id, type: bookcarsTypes.UserType.Supplier }).select('_id stampFile').lean()
    const canReadStamp = !!sessionUser && (sessionUser.type === bookcarsTypes.UserType.Admin
      || (sessionUser.type === bookcarsTypes.UserType.Supplier && sessionUser._id.toString() === id)
      || (sessionUser.type === bookcarsTypes.UserType.Staff
        && agencySupplierId(req) === id
        && hasAgencyPermission(req.agency, AgencyPermission.ReadPrivateDocuments)))
    if (!canReadStamp) {
      res.status(403).send('Forbidden: You cannot read this supplier stamp')
      return
    }

    const target = resolveStoredFilePath(env.CDN_CONTRACTS, supplier?.stampFile)
    if (!supplier?.stampFile || !target) {
      res.sendStatus(404)
      return
    }
    if (!(await helper.pathExists(target))) {
      res.sendStatus(404)
      return
    }
    const ext = path.extname(supplier.stampFile).toLowerCase()
    res.type(ext === '.png' ? 'image/png' : 'image/jpeg').set('Cache-Control', 'private, no-store').sendFile(target)
  } catch (err) {
    logger.error(`[supplier.getStamp] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a temp contract.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {*}
 */
export const deleteTempContract = async (req: Request, res: Response) => {
  const { file } = req.params

  try {
    // prevent null bytes
    if (file.includes('\0')) {
      res.status(400).send('Invalid filename')
      return
    }

    const sessionUser = req.user
    if (!sessionUser || !canDeleteOwnedTempFile(sessionUser, file)) {
      res.status(403).send('Forbidden')
      return
    }

    const baseDir = path.resolve(env.CDN_TEMP_CONTRACTS)
    const targetPath = path.resolve(baseDir, file)

    // critical security check: prevent directory traversal
    if (!targetPath.startsWith(baseDir + path.sep)) {
      logger.warn(`Directory traversal attempt: ${file}`)
      res.status(403).send('Forbidden')
      return
    }

    if (await helper.pathExists(targetPath)) {
      await asyncFs.unlink(targetPath)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[supplier.deleteTempContract] ${tDefault('ERROR')} ${file}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
