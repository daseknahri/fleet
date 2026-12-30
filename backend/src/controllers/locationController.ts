import { sendCaughtError } from '../utils/httpError'
import asyncFs from 'node:fs/promises'
import path from 'node:path'
import { nanoid } from 'nanoid'
import escapeStringRegexp from 'escape-string-regexp'
import mongoose from 'mongoose'
import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import * as helper from '../utils/helper'
import * as env from '../config/env.config'
import { tDefault } from '../lang/i18n'
import Booking from '../models/Booking'
import Location from '../models/Location'
import LocationValue from '../models/LocationValue'
import Car from '../models/Car'
import Country from '../models/Country'
import User from '../models/User'
import ParkingSpot from '../models/ParkingSpot'
import * as logger from '../utils/logger'
import { sendApiError, tForRequest } from '../utils/apiError'
import { strictPage, strictSize } from '../utils/pagination'
import { invalidCoordinateField } from '../utils/locationHelper'
import { canDeleteOwnedTempFile } from '../utils/authorization'
import { contentMatchesExtension } from '../utils/fileContent'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import {
  assertDecodableImage,
  generateLocationImageDerivatives,
  removeLocationImageFiles,
} from '../utils/carImageDerivatives'
import { valuesIncludeTestName } from '../utils/seedGuard'

const canAccessAgencyLocation = (req: Request, supplierId?: string | mongoose.Types.ObjectId) => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return true
  }
  const agencyId = agencySupplierId(req)
  // R15 (P2-4) — shared (supplier null) locations are
  // admin-write-only; agency callers read/use but never mutate.
  return !!agencyId && !!supplierId && supplierId.toString() === agencyId
}

/**
 * R15 (P2-4) — parentLocation must exist, belong to the same agency
 * or be shared, not be the location itself, and not form a cycle.
 */
const validateParentLocation = async (
  parentLocation: unknown,
  supplierId: string,
  selfId?: string,
): Promise<boolean> => {
  if (parentLocation === undefined || parentLocation === null || parentLocation === '') {
    return true
  }
  if (!mongoose.isValidObjectId(parentLocation)) {
    return false
  }
  const parentId = String(parentLocation)
  if (selfId && parentId === selfId) {
    return false
  }
  const seen = new Set<string>()
  let currentId: string | undefined = parentId
  for (let depth = 0; depth < 50 && currentId; depth += 1) {
    if (seen.has(currentId) || (selfId && currentId === selfId)) {
      return false
    }
    seen.add(currentId)
    const doc: { supplier?: mongoose.Types.ObjectId | null, parentLocation?: mongoose.Types.ObjectId | null } | null = await Location.findById(currentId).select('supplier parentLocation').lean()
    if (!doc) {
      return false
    }
    if (depth === 0 && doc.supplier && doc.supplier.toString() !== supplierId) {
      return false
    }
    currentId = doc.parentLocation ? doc.parentLocation.toString() : undefined
  }
  return !currentId
}

const canManageLocation = (user: { _id: mongoose.Types.ObjectId | string, type?: bookcarsTypes.UserType } | undefined, supplierId?: string) =>
  !!user && (user.type === bookcarsTypes.UserType.Admin || !!supplierId)

/**
 * H-043: a location's country must belong to the location's agency.
 * A country with no supplier (legacy) is allowed, mirroring
 * carController.validateLocationsForSupplier: only a country whose
 * supplier exists and differs from the location's supplier is rejected.
 * A malformed or unknown country id is rejected as well.
 *
 * @param {unknown} country
 * @param {string} supplier
 * @returns {Promise<boolean>}
 */
const validateCountryForSupplier = async (country: unknown, supplier: string): Promise<boolean> => {
  if (!mongoose.isValidObjectId(country)) {
    return false
  }
  const countryDoc = await Country.findById(country).select('supplier').lean()
  if (!countryDoc) {
    return false
  }
  return !countryDoc.supplier || countryDoc.supplier.toString() === supplier
}

const agencyLocationMatch = (req: Request): mongoose.QueryFilter<env.Location> => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return {}
  }
  const agencyId = agencySupplierId(req) || '000000000000000000000000'
  // Aggregations do not cast string ids: match the supplier as an ObjectId,
  // otherwise the agency branch never matches and duplicate-name validation
  // silently passes for agency users.
  return { $or: [{ supplier: new mongoose.Types.ObjectId(agencyId) }, { supplier: null }, { supplier: { $exists: false } }] }
}

const duplicateLocationName = async (names: { language: string, name: string }[], supplier: string, excludeId?: string) => {
  for (const name of names) {
    if (!name?.name?.trim() || typeof name.language !== 'string') continue
    const keyword = escapeStringRegexp(name.name.trim())
    const rows = await Location.aggregate([
      { $match: { ...(excludeId ? { _id: { $ne: new mongoose.Types.ObjectId(excludeId) } } : {}), $or: [{ supplier: new mongoose.Types.ObjectId(supplier) }, { supplier: null }, { supplier: { $exists: false } }] } },
      { $lookup: { from: 'LocationValue', let: { values: '$values' }, pipeline: [{ $match: { $and: [{ $expr: { $in: ['$_id', '$$values'] } }, { $expr: { $eq: ['$language', name.language] } }, { $expr: { $regexMatch: { input: '$value', regex: new RegExp(`^${keyword}$`), options: 'i' } } }] } }], as: 'value' } },
      { $unwind: '$value' },
    ], { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } })
    if (rows.length > 0) return name
  }
  return null
}

/**
 * Validate a Location name with language code.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const validate = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.ValidateLocationPayload } = req
  const { language, name } = body

  try {
    // Hardening loop 17 Dec: malformed types are a 400, not a 500
    // (language.length / escapeStringRegexp throw on non-strings).
    if (typeof language !== 'string' || language.length !== 2 || typeof name !== 'string' || !name.trim()) {
      res.status(400).send('Invalid name or language')
      return
    }
    const keyword = escapeStringRegexp(name)
    const options = 'i'

    const locations = await Location.aggregate(
      [
        { $match: agencyLocationMatch(req) },
        {
          $lookup: {
            from: 'LocationValue',
            let: { values: '$values' },
            pipeline: [
              {
                $match: {
                  $and: [
                    { $expr: { $in: ['$_id', '$$values'] } },
                    { $expr: { $eq: ['$language', language] } },
                    { $expr: { $regexMatch: { input: '$value', regex: new RegExp(`^${keyword}$`), options } } },
                  ],
                },
              },
            ],
            as: 'value',
          },
        },
        { $unwind: { path: '$value', preserveNullAndEmptyArrays: false } },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    if (locations.length > 0) {
      res.sendStatus(204)
    } else {
      res.sendStatus(200)
    }
  } catch (err) {
    logger.error(`[location.validate]  ${tDefault('ERROR')} ${name}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

const createParkingSpot = async (parkingSpot: bookcarsTypes.ParkingSpot): Promise<string> => {
  // F5b (W2-20): backstop — the create/update endpoints validate first
  // (field-named 400s); this keeps a future caller from persisting
  // out-of-range spots.
  if (invalidCoordinateField(parkingSpot.latitude, parkingSpot.longitude)) {
    throw new Error('Invalid parking spot coordinates')
  }
  const parkinSpotValues: string[] = []
  if (parkingSpot.values) {
    for (const name of parkingSpot.values) {
      const parkinSpotValue = new LocationValue({
        language: name.language,
        value: name.value,
      })
      await parkinSpotValue.save()
      parkinSpotValues.push(parkinSpotValue._id.toString())
    }
  }

  const ps = new ParkingSpot({
    longitude: parkingSpot.longitude,
    latitude: parkingSpot.latitude,
    values: parkinSpotValues,
  })
  await ps.save()
  return ps._id.toString()
}

/**
 * Create a Location.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const create = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.UpsertLocationPayload } = req
  const {
    country,
    longitude,
    latitude,
    names,
    image,
    parkingSpots: _parkingSpots,
    supplier: submittedSupplier,
    parentLocation,
  } = body

  try {
    const supplier = req.user?.type === bookcarsTypes.UserType.Admin ? submittedSupplier : agencySupplierId(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.status(400).send('Invalid location agency')
      return
    }

    if (!Array.isArray(names) || !names.some((name) => typeof name?.name === 'string' && name.name.trim().length > 0)) {
      res.status(400).send('A location needs at least one name')
      return
    }

    if (await duplicateLocationName(names, supplier)) {
      res.status(409).send('LOCATION_IN_USE: A location with this name already exists for this agency')
      return
    }
    // R26 — a numeric image (path.basename throw) or a non-array
    // parkingSpots (.entries throw) used to 500.
    if (image !== undefined && image !== null && typeof image !== 'string') {
      res.status(400).send('Invalid image filename')
      return
    }
    if (_parkingSpots !== undefined && _parkingSpots !== null && !Array.isArray(_parkingSpots)) {
      res.status(400).send('Invalid parkingSpots')
      return
    }

    // H-043: reject a country owned by another agency before persisting
    // anything (no LocationValue / Location / ParkingSpot is created yet).
    if (!(await validateCountryForSupplier(country, supplier))) {
      res.status(400).send('Invalid country: the country does not belong to the location agency')
      return
    }

    if (!(await validateParentLocation(parentLocation, supplier))) {
      res.status(400).send('Invalid parentLocation')
      return
    }

    // F5b (W2-20): coordinates must be in range (latitude -90..90,
    // longitude -180..180); absent means "no coordinates". Validated
    // before ANY persistence — parking spots and values are created
    // below, so a late rejection would orphan them.
    const badCoordinate = invalidCoordinateField(latitude, longitude)
    if (badCoordinate) {
      res.status(400).send(`Invalid ${badCoordinate}`)
      return
    }
    if (_parkingSpots) {
      for (const [index, parkingSpot] of _parkingSpots.entries()) {
        const badSpotCoordinate = invalidCoordinateField(parkingSpot.latitude, parkingSpot.longitude)
        if (badSpotCoordinate) {
          res.status(400).send(`Invalid parking spot ${badSpotCoordinate} at index ${index}`)
          return
        }
      }
    }

    if (image) {
      // Validate the image reference BEFORE persisting anything: the
      // post-save checks below used to reject only after the location and
      // its values were already stored, leaving orphaned locations behind.
      const safeImagePreCheck = path.basename(image)
      if (safeImagePreCheck !== image) {
        logger.warn('[location.create] image path rejected')
        res.status(400).send('Invalid image filename')
        return
      }
      const tempDirPreCheck = path.resolve(env.CDN_TEMP_LOCATIONS)
      const sourcePathPreCheck = path.resolve(tempDirPreCheck, safeImagePreCheck)
      if (!sourcePathPreCheck.startsWith(tempDirPreCheck + path.sep)) {
        logger.warn('[location.create] image path rejected')
        res.status(400).send('Invalid image path')
        return
      }
      if (await helper.pathExists(sourcePathPreCheck)) {
        const extPreCheck = path.extname(safeImagePreCheck).toLowerCase()
        if (!env.allowedImageExtensions.includes(extPreCheck)) {
          res.status(400).send('Invalid image type')
          return
        }
        // R34 (gap-hunt #1): bounded decode in the pre-check too —
        // a corrupt/oversize image is a 400 before the location
        // (or its values) is persisted or references it.
        try {
          await assertDecodableImage(sourcePathPreCheck)
        } catch {
          res.status(400).send('Invalid image type')
          return
        }
      }
    }

    if (image) {
      const _image = path.join(env.CDN_TEMP_LOCATIONS, image)

      if (!(await helper.pathExists(_image))) {
        throw new Error(`Location image not found: ${_image}`)
      }
    }

    const parkingSpots: string[] = []
    if (_parkingSpots) {
      for (const parkingSpot of _parkingSpots) {
        const psId = await createParkingSpot(parkingSpot)
        parkingSpots.push(psId)
      }
    }

    const values: string[] = []
    for (const name of names) {
      const locationValue = new LocationValue({
        language: name.language,
        value: name.name,
      })
      await locationValue.save()
      values.push(locationValue._id.toString())
    }

    const location = new Location({
      country,
      longitude,
      latitude,
      values,
      parkingSpots,
      supplier,
      parentLocation,
    })
    await location.save()

    if (image) {
      // -----------------------------
      // 1. Sanitize filename
      // -----------------------------
      const safeImage = path.basename(image)

      // If basename changed it, it's a traversal attempt
      if (safeImage !== image) {
        logger.warn('[location.create] image path rejected')
        res.status(400).send('Invalid image filename')
        return
      }

      const tempDir = path.resolve(env.CDN_TEMP_LOCATIONS)
      // R34 (gap-hunt #1): the original goes to the PRIVATE
      // locations store; only bounded WebP derivatives are public.
      const locationsDir = path.resolve(env.CDN_LOCATIONS_PRIVATE)

      const sourcePath = path.resolve(tempDir, safeImage)

      // -----------------------------
      // 2. Ensure source stays inside temp directory
      // -----------------------------
      if (!sourcePath.startsWith(tempDir + path.sep)) {
        logger.warn('[location.create] image path rejected')
        res.status(400).send('Invalid image path')
        return
      }

      if (await helper.pathExists(sourcePath)) {
        const ext = path.extname(safeImage).toLowerCase()

        // -----------------------------
        // 3. Restrict allowed image extensions
        // -----------------------------
        if (!env.allowedImageExtensions.includes(ext)) {
          res.status(400).send('Invalid image type')
          return
        }

        const filename = `${location._id}_${Date.now()}${ext}`
        const newPath = path.resolve(locationsDir, filename)

        // -----------------------------
        // 4. Ensure destination stays inside locations directory
        // -----------------------------
        if (!newPath.startsWith(locationsDir + path.sep)) {
          logger.warn('[location.create] image path rejected')
          res.status(400).send('Invalid image destination')
          return
        }

        await asyncFs.mkdir(locationsDir, { recursive: true })
        await asyncFs.rename(sourcePath, newPath)
        try {
          await generateLocationImageDerivatives(newPath, env.CDN_LOCATIONS, filename)
        } catch (derivativeErr) {
          logger.warn('[location.create] Location image derivative generation failed', derivativeErr)
          await removeLocationImageFiles(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, filename)
          res.status(400).send('Invalid image type')
          return
        }

        location.image = filename
        await location.save()
      }
    }

    res.send(location)
  } catch (err) {
    logger.error(`[location.create] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update a Location.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const update = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // GH-07 — a platform admin reached this location without a selector;
    // audit with the location's agency (the middleware deferred to this
    // controller because the path carries the location id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetLocation = await Location.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetLocation?.supplier?.toString(), 'location:update-location')
    }

    const location = await Location
      .findById(id)
      .populate<{ values: env.LocationValue[] }>('values')

    if (location) {
      // begin of security check
      const sessionUserId = req.user?._id
      const sessionUser = await User.findById(sessionUserId)
      if (!sessionUser || !canAccessAgencyLocation(req, location.supplier)) {
        logger.error(`[location.update] Unauthorized attempt to update location ${location._id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot update this location')
        return
      }
      // end of security check


      const {
        country,
        longitude,
        latitude,
        names,
        parkingSpots,
        parentLocation,
      }: bookcarsTypes.UpsertLocationPayload = req.body

      // R26 — missing/non-array names or parkingSpots used to throw
      // (for..of / .entries / .filter) and 500.
      if (!Array.isArray(names) || (parkingSpots !== undefined && parkingSpots !== null && !Array.isArray(parkingSpots))) {
        res.status(400).send('Invalid location payload')
        return
      }

      if (location.supplier && await duplicateLocationName(names, location.supplier.toString(), location._id.toString())) {
        res.status(409).send('LOCATION_IN_USE: A location with this name already exists for this agency')
        return
      }
      // H-043: same country-ownership check as create, before re-pointing
      // the location at a new country.
      if (!(await validateCountryForSupplier(country, location.supplier?.toString() || ''))) {
        res.status(400).send('Invalid country: the country does not belong to the location agency')
        return
      }

      // F5b (W2-20): coordinates must be in range (latitude -90..90,
      // longitude -180..180); absent means "no coordinates". Validated
      // before any spot is created, updated or deleted below.
      const badCoordinate = invalidCoordinateField(latitude, longitude)
      if (badCoordinate) {
        res.status(400).send(`Invalid ${badCoordinate}`)
        return
      }
      if (parkingSpots) {
        for (const [index, parkingSpot] of parkingSpots.entries()) {
          const badSpotCoordinate = invalidCoordinateField(parkingSpot.latitude, parkingSpot.longitude)
          if (badSpotCoordinate) {
            res.status(400).send(`Invalid parking spot ${badSpotCoordinate} at index ${index}`)
            return
          }
        }
      }

      if (!(await validateParentLocation(parentLocation, location.supplier?.toString() || '', location._id.toString()))) {
        res.status(400).send('Invalid parentLocation')
        return
      }

      // R15 (P2-4) — parking-spot nested ids must belong to this
      // location (and value ids to their spot); foreign ids were
      // previously updated/deleted by bare _id.
      if (parkingSpots) {
        const ownedSpotIds = new Set((location.parkingSpots || []).map((ps) => ps.toString()))
        const submittedSpotIds = parkingSpots.filter((ps) => !!ps._id).map((ps) => String(ps._id))
        if (submittedSpotIds.some((spotId) => !ownedSpotIds.has(spotId))) {
          res.status(400).send('Invalid parkingSpots')
          return
        }
        if (submittedSpotIds.length > 0) {
          const ownedSpots = await ParkingSpot.find({ _id: { $in: submittedSpotIds } }).select('_id values').lean()
          const valuesBySpot = new Map(ownedSpots.map((spot) => [
            spot._id.toString(),
            new Set((spot.values || []).map((valueId) => valueId.toString())),
          ]))
          for (const spot of parkingSpots.filter((ps) => !!ps._id)) {
            const ownedValues = valuesBySpot.get(String(spot._id)) || new Set<string>()
            const foreignValue = (spot.values || []).some((value) => !!value._id && !ownedValues.has(String(value._id)))
            if (foreignValue) {
              res.status(400).send('Invalid parkingSpots values')
              return
            }
          }
        }
      }

      location.country = new mongoose.Types.ObjectId(country)
      location.longitude = longitude
      location.latitude = latitude
      location.parentLocation = parentLocation ? new mongoose.Types.ObjectId(parentLocation) : undefined

      for (const name of names) {
        const locationValue = location.values.filter((value) => value.language === name.language)[0]
        if (locationValue) {
          locationValue.value = name.name
          await locationValue.save()
        } else {
          const lv = new LocationValue({
            language: name.language,
            value: name.name,
          })
          await lv.save()
          location.values.push(lv)
        }
      }

      //
      // Parking spots
      //
      if (!parkingSpots) {
        const parkingSpotsToDelete = await ParkingSpot.find({ _id: { $in: location.parkingSpots?.map((ps) => ps._id.toString()) } })
        for (const ps of parkingSpotsToDelete) {
          await LocationValue.deleteMany({ _id: { $in: ps.values as mongoose.Types.ObjectId[] } })
          await ps.deleteOne()
        }
        location.parkingSpots = []
      } else {
        if (!location.parkingSpots) {
          location.parkingSpots = []
        }

        // Remove all parking spots not in body.parkingSpots
        const parkingSpotIds = parkingSpots.filter((ps) => !!ps._id).map((ps) => ps._id)
        const parkingSpotIdsToDelete = location.parkingSpots.filter((_id) => !parkingSpotIds.includes(_id.toString()))
        if (parkingSpotIdsToDelete.length > 0) {
          for (const psId of parkingSpotIdsToDelete) {
            location.parkingSpots.splice(location.parkingSpots.indexOf(psId), 1)
          }

          const parkingSpotsToDelete = await ParkingSpot.find({ _id: { $in: parkingSpotIdsToDelete } })
          for (const ps of parkingSpotsToDelete) {
            await LocationValue.deleteMany({ _id: { $in: ps.values as mongoose.Types.ObjectId[] } })
            await ps.deleteOne()
          }
        }

        // Add all new parking spots
        for (const parkingSpot of parkingSpots.filter((ps) => ps._id === undefined)) {
          const psId = await createParkingSpot(parkingSpot)
          location.parkingSpots.push(new mongoose.Types.ObjectId(psId))
        }

        // Update existing parking spots
        for (const parkingSpot of parkingSpots.filter((ps) => !!ps._id)) {
          const ps = await ParkingSpot.findById(parkingSpot._id)
          if (ps) {
            ps.longitude = Number(parkingSpot.longitude)
            ps.latitude = Number(parkingSpot.latitude)

            if (parkingSpot.values) {
              // Add new values
              for (const value of parkingSpot.values.filter((val) => val._id === undefined)) {
                const v = new LocationValue({
                  language: value.language,
                  value: value.value,
                })
                await v.save()
                ps.values.push(new mongoose.Types.ObjectId(v._id.toString() as string))
              }

              // Update existing values
              for (const value of parkingSpot.values.filter((val) => !!val._id)) {
                const v = await LocationValue.findById(value._id)
                if (v) {
                  v.value = value.value!
                  await v.save()
                }
              }
            }

            await ps.save()
          }
        }
      }

      await location.save()

      res.json(location)
      return
    }

    logger.error('[location.update] Location not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[location.update] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a Location.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteLocation = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // GH-07 — a platform admin reached this location without a selector;
    // audit with the location's agency (the middleware deferred to this
    // controller because the path carries the location id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetLocation = await Location.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetLocation?.supplier?.toString(), 'location:delete-location')
    }

    const location = await Location.findById(id).populate<{ parkingSpots: env.ParkingSpot[] }>('parkingSpots')

    if (!location) {
      const msg = `[location.delete] Location ${id} not found`
      logger.info(msg)
      res.status(204).send(msg)
      return
    }

    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || !canAccessAgencyLocation(req, location.supplier)) {
      logger.error(`[location.delete] Unauthorized attempt to delete location ${location._id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot delete this location')
      return
    }
    // end of security check

    // NEW-P2-11 — a TEST location (name starts with 'TEST -') is seed
    // data and is never hard-deleted, even with zero linked rows.
    const locationValues = await LocationValue.find({ _id: { $in: location.values } }).select('value').lean()
    if (valuesIncludeTestName(locationValues)) {
      res.status(409).send(`SEED_PROTECTED: Location ${id} is seed data and cannot be deleted`)
      return
    }

    // R13-DATA-05 — a location a live car still references cannot be
    // deleted: the car would silently lose its pickup location (restoreCar
    // 409s LOCATION_MISSING only for trashed cars). Trashed cars do not
    // block (same deletedAt: null predicate as the fleet summary). There
    // is no soft-delete on Location/Country — that is a model + index +
    // query-predicate change across the app (Wave C scope); the 409 guard
    // is the fix.
    const liveCarCount = await Car.countDocuments({ locations: id, deletedAt: null })
    if (liveCarCount > 0) {
      res.status(409).send(`LOCATION_IN_USE: ${liveCarCount} live car(s) reference this location`)
      return
    }

    // NEW-P2-10 — a location referenced by ANY booking (live, past or
    // cancelled) cannot be deleted either: Booking.pickupLocation /
    // dropOffLocation are ObjectId refs, and deleting the location
    // would leave them dangling (populate -> null). Same 409 shape
    // as the car guard above.
    const bookingCount = await Booking.countDocuments({ $or: [{ pickupLocation: id }, { dropOffLocation: id }] })
    if (bookingCount > 0) {
      res.status(409).send(`LOCATION_IN_USE: ${bookingCount} booking(s) reference this location`)
      return
    }

    await LocationValue.deleteMany({ _id: { $in: location.values } })
    await Location.deleteOne({ _id: id })

    if (location.parkingSpots && location.parkingSpots.length > 0) {
      const values = location.parkingSpots.map((ps) => ps.values).flat() as mongoose.Types.ObjectId[]
      await LocationValue.deleteMany({ _id: { $in: values } })
      const parkingSpots = location.parkingSpots.map((ps) => ps._id)
      await ParkingSpot.deleteMany({ _id: { $in: parkingSpots } })
    }

    if (location.image) {
      // R34: private original + derivatives + legacy public original.
      await removeLocationImageFiles(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, location.image)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[location.delete] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get a Location by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getLocation = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // R20 — a malformed id is a 400, never a CastError 500.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      sendApiError(req, res, 400, 'INVALID_LOCATION_ID')
      return
    }
    const location = await Location
      .findById(id)
      .populate<{ country: env.CountryInfo }>({
        path: 'country',
        populate: {
          path: 'values',
          model: 'LocationValue',
        },
      })
      .populate<{ values: env.LocationValue[] }>('values')
      .populate<{ parkingSpots: env.ParkingSpot[] }>({
        path: 'parkingSpots',
        populate: {
          path: 'values',
          model: 'LocationValue',
        },
      })
      .populate<{ supplier: env.UserInfo }>('supplier')
      .populate<{
        parentLocation: env.LocationInfo
      }>({
        path: 'parentLocation',
        populate: {
          path: 'values',
          model: 'LocationValue',
        },
      })
      .lean()

    if (location) {
      const { language } = req.params
      const name = (location.values as env.LocationValue[]).filter((value) => value.language === language)[0].value

      if (location.country) {
        const countryName = ((location.country as env.CountryInfo).values as env.LocationValue[]).filter((value) => value.language === req.params.language)[0].value
        location.country.name = countryName
      }
      if (location.parkingSpots && location.parkingSpots.length > 0) {
        for (const parkingSpot of location.parkingSpots) {
          parkingSpot.name = (parkingSpot.values as env.LocationValue[]).filter((value) => value.language === req.params.language)[0].value
        }
      }
      if (location.supplier) {
        const { _id, fullName, avatar } = location.supplier
        location.supplier = { _id, fullName, avatar }
      }
      let parentLocation: env.LocationInfo | undefined
      if (location.parentLocation) {
        const parentLocationName = (location.parentLocation.values as env.LocationValue[]).filter((value) => value.language === language)[0].value
        parentLocation = { ...location.parentLocation, name: parentLocationName }
      }

      const loc = { ...location, name, parentLocation }
      res.json(loc)
      return
    }
    logger.error('[location.getLocation] Location not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[location.getLocation] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Locations.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getLocations = async (req: Request, res: Response) => {
  try {
    const page = strictPage(req.params.page)
    const size = strictSize(req.params.size, 1000)
    // R20 — malformed pagination is a 400, never a Mongo 500.
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(size) || size < 1) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const { language } = req.params
    const keyword = escapeStringRegexp(String(req.query.s || ''))
    const options = 'i'

    // CreateBooking 400 fix (19 Dec 2026): optional agency scope for
    // the booking location pickers (?supplier=<agencyId>). Only
    // locations the agency can actually book with are returned: its
    // own, shared (supplier null), or assigned to one of its cars —
    // another agency's location used to be pickable and then 400'd
    // at create ('Vehicle and locations must belong to the booking
    // agency'). Unscoped calls (public/frontend lists) are unchanged.
    const supplierParam = typeof req.query.supplier === 'string' ? req.query.supplier : ''
    let agencyMatch: Record<string, unknown> | null = null
    if (supplierParam) {
      if (!mongoose.isValidObjectId(supplierParam)) {
        res.status(400).send('INVALID_SUPPLIER: The agency id is not valid.')
        return
      }
      const carLocationIds = await Car.distinct('locations', { supplier: supplierParam, deletedAt: null })
      agencyMatch = {
        $or: [
          { supplier: new mongoose.Types.ObjectId(supplierParam) },
          { supplier: null },
          { supplier: { $exists: false } },
          { _id: { $in: carLocationIds } },
        ],
      }
    }

    const locations = await Location.aggregate(
      [
        ...(agencyMatch ? [{ $match: agencyMatch }] : []),
        {
          $lookup: {
            from: 'LocationValue',
            let: { values: '$values' },
            pipeline: [
              {
                $match: {
                  $and: [
                    { $expr: { $in: ['$_id', '$$values'] } },
                    { $expr: { $eq: ['$language', language] } },
                    { $expr: { $regexMatch: { input: '$value', regex: keyword, options } } },
                  ],
                },
              },
            ],
            as: 'value',
          },
        },
        { $unwind: { path: '$value', preserveNullAndEmptyArrays: false } },
        { $addFields: { name: '$value.value' } },
        // Integration fix (28 Dec 2026): populate every language
        // value, not just the requested one. Declared
        // Location.values is LocationValue[] and setup readiness
        // checks French + Arabic names from this list; returning
        // raw ObjectIds made that check unpassable on live data.
        {
          $lookup: {
            from: 'LocationValue',
            localField: 'values',
            foreignField: '_id',
            as: 'values',
          },
        },

        {
          $lookup: {
            from: 'Country',
            let: { country: '$country' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$_id', '$$country'] },
                },
              },
              {
                $lookup: {
                  from: 'LocationValue',
                  let: { values: '$values' },
                  pipeline: [
                    {
                      $match: {
                        $and: [
                          { $expr: { $in: ['$_id', '$$values'] } },
                          { $expr: { $eq: ['$language', language] } },
                        ],
                      },
                    },
                  ],
                  as: 'value',
                },
              },
              { $unwind: { path: '$value', preserveNullAndEmptyArrays: false } },
              { $addFields: { name: '$value.value' } },
            ],
            as: 'country',
          },
        },
        { $unwind: { path: '$country', preserveNullAndEmptyArrays: true } },

        {
          $lookup: {
            from: 'User',
            let: { supplier: '$supplier' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$_id', '$$supplier'] },
                },
              },
              {
                $project: {
                  _id: 1,
                  fullName: 1,
                  avatar: 1,
                },
              }
            ],
            as: 'supplier',
          },
        },
        { $unwind: { path: '$supplier', preserveNullAndEmptyArrays: true } },

        {
          $project: {
            parkingSpots: 0,
          },
        },
        {
          $facet: {
            resultData: [{ $sort: { name: 1, _id: 1 } }, { $skip: (page - 1) * size }, { $limit: size }],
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

    res.json(locations)
  } catch (err) {
    logger.error(`[location.getLocations] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Locations with position.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getLocationsWithPosition = async (req: Request, res: Response) => {
  try {
    const { language } = req.params
    if (language.length !== 2) {
      throw new Error('Language not valid')
    }
    const keyword = escapeStringRegexp(String(req.query.s || ''))
    const options = 'i'

    const locations = await Location.aggregate(
      [
        {
          $match: {
            latitude: { $ne: null },
            longitude: { $ne: null },
          },
        },

        {
          $lookup: {
            from: 'LocationValue',
            let: { values: '$values' },
            pipeline: [
              {
                $match: {
                  $and: [
                    { $expr: { $in: ['$_id', '$$values'] } },
                    { $expr: { $eq: ['$language', language] } },
                    { $expr: { $regexMatch: { input: '$value', regex: keyword, options } } },
                  ],
                },
              },
            ],
            as: 'value',
          },
        },
        { $unwind: { path: '$value', preserveNullAndEmptyArrays: false } },
        { $addFields: { name: '$value.value' } },

        {
          $project: {
            parkingSpots: 0,
          },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    res.json(locations)
  } catch (err) {
    logger.error(`[location.getLocationsWithPosition] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check if a Location is used by a Car.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkLocation = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    const _id = new mongoose.Types.ObjectId(id)

    // GH-07 — a platform admin probed this location without a selector;
    // audit with the location's agency (platform-wide when it has none).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const location = await Location.findById(_id).select('supplier').lean()
      await logAdminResourceAccess(req, location?.supplier?.toString(), 'location:check-location')
    }

    const carCount = await Car
      .find({ locations: _id, deletedAt: null } as any).find(agencyLocationMatch(req) as any)
      .limit(1)
      .countDocuments()

    const childLocationsCount = await Location
      .find({ parentLocation: _id } as any).find(agencyLocationMatch(req) as any)
      .limit(1)
      .countDocuments()

    if (carCount === 1 || childLocationsCount === 1) {
      res.sendStatus(200)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[location.checkLocation] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get location Id from location name (en).
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getLocationId = async (req: Request, res: Response) => {
  const { name, language } = req.params

  try {
    if (language.length !== 2) {
      throw new Error('Language not valid')
    }
    const lv = await LocationValue.findOne({ language, value: { $regex: new RegExp(`^${escapeStringRegexp(helper.trim(name, ' '))}$`, 'i') } })
    if (lv) {
      const location = await Location.findOne({ values: lv._id.toString() })
      res.status(200).json(location?._id.toString())
      return
    }
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[location.getLocationId] ${tDefault('ERROR')} ${name}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Upload a Location image to temp folder.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createImage = async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      throw new Error('[location.createImage] req.file not found')
    }

    const filename = `${req.user?._id}_${helper.getFilenameWithoutExtension(req.file.originalname)}_${nanoid()}_${Date.now()}${path.extname(req.file.originalname)}`
    const filepath = path.join(env.CDN_TEMP_LOCATIONS, filename)

    // security check: restrict allowed extensions
    const ext = path.extname(filename)
    if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
      res.status(400).send('Invalid location image file type')
      return
    }

    if (!contentMatchesExtension(req.file.buffer, ext)) {
      res.status(400).send('Invalid location image file type')
      return
    }

    // R34 (gap-hunt #1): bounded decode at the temp door too — a
    // corrupt/oversize image is a 400 before it is stored.
    try {
      await assertDecodableImage(req.file.buffer)
    } catch {
      res.status(400).send('Invalid location image file type')
      return
    }

    await asyncFs.writeFile(filepath, req.file.buffer)
    res.json(filename)
  } catch (err) {
    logger.error(`[location.createImage] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update a Location image.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateImage = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!req.file) {
      const msg = '[location.updateImage] req.file not found'
      logger.error(msg)
      res.status(400).send(msg)
      return
    }

    const { file } = req

    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    // GH-07 — a platform admin reached this location without a selector;
    // audit with the location's agency (the middleware deferred to this
    // controller because the path carries the location id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetLocation = await Location.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetLocation?.supplier?.toString(), 'location:update-image')
    }

    const location = await Location.findById(id)
    // A missing location is a 204 (the not-found answer the other
    // image endpoints use), not a 403: the combined guard used to
    // answer 403 for a location that does not exist, which also made
    // the trailing 204 branch below unreachable.
    if (!location) {
      logger.error('[location.updateImage] Location not found:', id)
      res.sendStatus(204)
      return
    }
    if (!sessionUser || !canAccessAgencyLocation(req, location.supplier)) {
      res.status(403).send('Forbidden: You cannot update this location image')
      return
    }


    if (location) {
      const previousImage = location.image
      const filename = `${location._id}_${Date.now()}${path.extname(file.originalname)}`
      // R34 (gap-hunt #1): original to the PRIVATE locations
      // store, bounded WebP derivatives public. The old image is
      // only removed after the new one is stored, derivable and
      // referenced, so a rejected replacement never leaves the
      // location imageless (the car/avatar shape).
      const filepath = path.join(env.CDN_LOCATIONS_PRIVATE, filename)

      // security check: restrict allowed extensions
      const ext = path.extname(filename)
      if (!env.allowedImageExtensions.includes(ext.toLowerCase())) {
        res.status(400).send('Invalid location image file type')
        return
      }

      if (!contentMatchesExtension(file.buffer, ext)) {
        res.status(400).send('Invalid location image file type')
        return
      }

      await asyncFs.mkdir(env.CDN_LOCATIONS_PRIVATE, { recursive: true })
      await asyncFs.writeFile(filepath, file.buffer)
      try {
        await generateLocationImageDerivatives(filepath, env.CDN_LOCATIONS, filename)
      } catch (derivativeErr) {
        logger.warn('[location.updateImage] Location image derivative generation failed', derivativeErr)
        await removeLocationImageFiles(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, filename).catch(() => undefined)
        res.status(400).send('Invalid location image file type')
        return
      }
      try {
        location.image = filename
        await location.save()
      } catch (saveErr) {
        await removeLocationImageFiles(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, filename).catch(() => undefined)
        throw saveErr
      }
      if (previousImage && previousImage !== filename) {
        await removeLocationImageFiles(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, previousImage).catch((unlinkErr) => {
          logger.warn(`[location.updateImage] Failed to delete previous image for location ${id}`, unlinkErr)
        })
      }
      res.json(filename)
      return
    }

  } catch (err) {
    logger.error(`[location.updateImage] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a Location image.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteImage = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    if (!helper.isValidObjectId(id)) {
      res.status(400).send('Location Id not valid')
      return
    }
    const sessionUser = req.user?._id ? await User.findById(req.user._id).select('_id type') : null
    // GH-07 — a platform admin reached this location without a selector;
    // audit with the location's agency (the middleware deferred to this
    // controller because the path carries the location id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetLocation = await Location.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetLocation?.supplier?.toString(), 'location:delete-image')
    }

    const location = await Location.findById(id)
    // As in updateImage above: a missing location is a 204, not a 403.
    if (!location) {
      logger.error('[location.deleteImage] Location not found:', id)
      res.sendStatus(204)
      return
    }
    if (!sessionUser || !canAccessAgencyLocation(req, location.supplier)) {
      res.status(403).send('Forbidden: You cannot delete this location image')
      return
    }


    if (location) {
      if (location.image) {
        // R34: private original + derivatives + legacy public original.
        await removeLocationImageFiles(env.CDN_LOCATIONS, env.CDN_LOCATIONS_PRIVATE, location.image)
      }
      await Location.updateOne({ _id: location._id }, { $set: { image: null } })
      res.sendStatus(200)
      return
    }
  } catch (err) {
    logger.error(`[location.deleteImage] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a temp Location image.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {*}
 */
export const deleteTempImage = async (req: Request, res: Response) => {
  const { image } = req.params

  try {
    // prevent null bytes
    if (image.includes('\0')) {
      res.status(400).send('Invalid filename')
      return
    }

    const sessionUser = req.user
    if (!sessionUser || !canDeleteOwnedTempFile(sessionUser, image)) {
      res.status(403).send('Forbidden')
      return
    }

    const baseDir = path.resolve(env.CDN_TEMP_LOCATIONS)
    const targetPath = path.resolve(baseDir, image)

    // critical security check: prevent directory traversal
    if (!targetPath.startsWith(baseDir + path.sep)) {
      logger.warn(`Directory traversal attempt: ${image}`)
      res.status(403).send('Forbidden')
      return
    }

    if (await helper.pathExists(targetPath)) {
      await asyncFs.unlink(targetPath)
    }

    res.sendStatus(200)
  } catch (err) {
    logger.error(`[location.deleteTempImage] ${tDefault('ERROR')} ${image}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}