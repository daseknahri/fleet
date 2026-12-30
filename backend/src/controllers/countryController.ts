import { sendCaughtError } from '../utils/httpError'
import escapeStringRegexp from 'escape-string-regexp'
import mongoose from 'mongoose'
import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import * as helper from '../utils/helper'
import * as env from '../config/env.config'
import { tDefault } from '../lang/i18n'
import Country from '../models/Country'
import User from '../models/User'
import LocationValue from '../models/LocationValue'
import Location from '../models/Location'
import * as logger from '../utils/logger'
import { sendApiError, tForRequest } from '../utils/apiError'
import { strictPage, strictSize } from '../utils/pagination'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { valuesIncludeSeedCountry } from '../utils/seedGuard'

const canAccessAgencyCountry = (req: Request, supplierId?: string | mongoose.Types.ObjectId) => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return true
  }
  const agencyId = agencySupplierId(req)
  // R15 (P2-4) — shared (supplier null) countries are admin-write-only;
  // agency callers may read/use them but never update/delete them.
  return !!agencyId && !!supplierId && supplierId.toString() === agencyId
}

const agencyCountryMatch = (req: Request): mongoose.QueryFilter<env.Country> => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return {}
  }
  const agencyId = agencySupplierId(req) || '000000000000000000000000'
  // Aggregations do not cast string ids: match the supplier as an ObjectId,
  // otherwise the agency branch never matches and duplicate-name validation
  // silently passes for agency users.
  return { $or: [{ supplier: new mongoose.Types.ObjectId(agencyId) }, { supplier: null }, { supplier: { $exists: false } }] }
}


const duplicateCountryName = async (names: { language: string, name: string }[], supplier: string, excludeId?: string) => {
  for (const name of names) {
    if (!name?.name?.trim() || typeof name.language !== 'string') continue
    const keyword = escapeStringRegexp(name.name.trim())
    const rows = await Country.aggregate([
      { $match: { ...(excludeId ? { _id: { $ne: new mongoose.Types.ObjectId(excludeId) } } : {}), $or: [{ supplier: new mongoose.Types.ObjectId(supplier) }, { supplier: null }, { supplier: { $exists: false } }] } },
      { $lookup: { from: 'LocationValue', let: { values: '$values' }, pipeline: [{ $match: { $and: [{ $expr: { $in: ['$_id', '$$values'] } }, { $expr: { $eq: ['$language', name.language] } }, { $expr: { $regexMatch: { input: '$value', regex: new RegExp(`^${keyword}$`), options: 'i' } } }] } }], as: 'value' } },
      { $unwind: '$value' },
    ], { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } })
    if (rows.length > 0) return name
  }
  return null
}

/**
 * Validate a Country name with language code.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const validate = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.ValidateCountryPayload } = req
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

    const countries = await Country.aggregate(
      [
        { $match: agencyCountryMatch(req) },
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

    if (countries.length > 0) {
      res.sendStatus(204)
    } else {
      res.sendStatus(200)
    }
  } catch (err) {
    logger.error(`[country.validate]  ${tDefault('ERROR')} ${name}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Create a Country.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const create = async (req: Request, res: Response) => {
  const { body }: { body: bookcarsTypes.UpsertCountryPayload } = req
  const { names, supplier: submittedSupplier } = body

  try {
    const supplier = req.user?.type === bookcarsTypes.UserType.Admin ? submittedSupplier : agencySupplierId(req)
    if (!supplier || !mongoose.isValidObjectId(supplier)) {
      res.status(400).send('Invalid country agency')
      return
    }

    if (!Array.isArray(names) || !names.some((name) => typeof name?.name === 'string' && name.name.trim().length > 0)) {
      res.status(400).send('A country needs at least one name')
      return
    }

    if (await duplicateCountryName(names, supplier)) {
      res.status(409).send('COUNTRY_IN_USE: A country with this name already exists for this agency')
      return
    }
    const values: string[] = []
    for (const name of names) {
      const countryValue = new LocationValue({
        language: name.language,
        value: name.name,
      })
      await countryValue.save()
      values.push(countryValue._id.toString())
    }

    const country = new Country({ values, supplier })
    await country.save()
    res.send(country)
  } catch (err) {
    logger.error(`[country.create] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update a Country.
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
    // GH-07 — a platform admin reached this country without a selector;
    // audit with the country's agency (the middleware deferred to this
    // controller because the path carries the country id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCountry = await Country.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCountry?.supplier?.toString(), 'country:update-country')
    }

    const country = await Country.findById(id).populate<{ values: env.LocationValue[] }>('values')

    if (country) {
      // begin of security check
      const sessionUserId = req.user?._id
      const sessionUser = await User.findById(sessionUserId)
      if (!sessionUser || !canAccessAgencyCountry(req, country.supplier)) {
        logger.error(`[country.update] Unauthorized attempt to update country ${country._id} by user ${sessionUserId}`)
        res.status(403).send('Forbidden: You cannot update this country')
        return
      }
      // end of security check


      const names: bookcarsTypes.CountryName[] = req.body
      if (Array.isArray(names) && country.supplier && await duplicateCountryName(names, country.supplier.toString(), country._id.toString())) {
        res.status(409).send('COUNTRY_IN_USE: A country with this name already exists for this agency')
        return
      }
      for (const name of names) {
        const countryValue = country.values.filter((value) => value.language === name.language)[0]
        if (countryValue) {
          countryValue.value = name.name
          await countryValue.save()
        } else {
          const lv = new LocationValue({
            language: name.language,
            value: name.name,
          })
          await lv.save()
          country.values.push(lv)
          await country.save()
        }
      }
      res.json(country)
      return
    }

    logger.error('[country.update] Country not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[country.update] ${tDefault('ERROR')}`, { body: req.body, err })
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Delete a Country.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const deleteCountry = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // GH-07 — a platform admin reached this country without a selector;
    // audit with the country's agency (the middleware deferred to this
    // controller because the path carries the country id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCountry = await Country.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCountry?.supplier?.toString(), 'country:delete-country')
    }

    const country = await Country.findById(id)
    if (!country) {
      const msg = `[country.delete] Country ${id} not found`
      logger.info(msg)
      res.status(204).send(msg)
      return
    }
    // begin of security check
    const sessionUserId = req.user?._id
    const sessionUser = await User.findById(sessionUserId)
    if (!sessionUser || !canAccessAgencyCountry(req, country.supplier)) {
      logger.error(`[country.delete] Unauthorized attempt to delete country ${country._id} by user ${sessionUserId}`)
      res.status(403).send('Forbidden: You cannot delete this country')
      return
    }
    // end of security check

    // NEW-P2-11 — the Morocco country is seed data and is never
    // hard-deleted, even with zero locations. (No booking hole here:
    // bookings reference locations, not countries, and the location
    // guard above blocks while any location exists.)
    const countryValues = await LocationValue.find({ _id: { $in: country.values } }).select('value').lean()
    if (valuesIncludeSeedCountry(countryValues)) {
      res.status(409).send(`SEED_PROTECTED: Country ${id} is seed data and cannot be deleted`)
      return
    }

    // R13-DATA-05 — a country that still has locations cannot be deleted:
    // Location.country is a required ref, so the locations would dangle.
    // Locations have no deletedAt, so any location blocks. No soft-delete
    // on Country (Wave C scope — see deleteLocation).
    const locationCount = await Location.countDocuments({ country: id })
    if (locationCount > 0) {
      res.status(409).send(`COUNTRY_IN_USE: ${locationCount} location(s) reference this country`)
      return
    }

    await Country.deleteOne({ _id: id })
    await LocationValue.deleteMany({ _id: { $in: country.values } })
    res.sendStatus(200)
  } catch (err) {
    logger.error(`[country.delete] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get a Country by ID.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCountry = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    // R20 — a malformed id is a 400, never a CastError 500.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      sendApiError(req, res, 400, 'INVALID_COUNTRY_ID')
      return
    }
    // GH-07 — a platform admin reached this country without a selector;
    // audit with the country's agency (the middleware deferred to this
    // controller because the path carries the country id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCountry = await Country.findById(id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCountry?.supplier?.toString(), 'country:get-country')
    }

    const country = await Country
      .findById(id)
      .populate<{ values: env.LocationValue[] }>('values')
      .populate<{ supplier: env.UserInfo }>('supplier')
      .lean()

    if (country) {
      const name = (country.values as env.LocationValue[]).filter((value) => value.language === req.params.language)[0].value
      if (country.supplier) {
        const { _id, fullName, avatar } = country.supplier
        country.supplier = { _id, fullName, avatar }
      }
      const c = { ...country, name }
      res.json(c)
      return
    }
    logger.error('[country.getCountry] Country not found:', id)
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[country.getCountry] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Countries.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCountries = async (req: Request, res: Response) => {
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

    const countries = await Country.aggregate(
      [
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

    res.json(countries)
  } catch (err) {
    logger.error(`[country.getCountries] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get Countries with locations.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCountriesWithLocations = async (req: Request, res: Response) => {
  try {
    const { language, imageRequired: _imageRequired, minLocations: _minLocations } = req.params
    const keyword = escapeStringRegexp(String(req.query.s || ''))
    const options = 'i'

    const imageRequired = helper.StringToBoolean(_imageRequired)
    const minLocations = Number(_minLocations)

    let $locationMatch: mongoose.QueryFilter<env.Location> = {}
    if (imageRequired) {
      $locationMatch = { image: { $ne: null } }
    }

    const countries = await Country.aggregate(
      [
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
          $lookup: {
            from: 'Location',
            let: { country: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$country', '$$country'] },
                },
              },
              {
                $match: $locationMatch,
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
            as: 'locations',
          },
        },

        {
          $addFields: {
            locationsSize: { $size: '$locations' },
          },
        },

        {
          $match: { locationsSize: { $gte: minLocations } },
        },

        {
          $sort: { name: 1 },
        },
      ],
      { collation: { locale: env.DEFAULT_LANGUAGE, strength: 2 } },
    )

    res.json(countries)
  } catch (err) {
    logger.error(`[country.getCountries] ${tDefault('ERROR')} ${req.query.s}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check if a Country is used by a Car.
 *
 * @export
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkCountry = async (req: Request, res: Response) => {
  const { id } = req.params

  try {
    const _id = new mongoose.Types.ObjectId(id)

    // GH-07 — a platform admin probed this country without a selector;
    // audit with the country's agency (platform-wide when it has none).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const country = await Country.findById(_id).select('supplier').lean()
      await logAdminResourceAccess(req, country?.supplier?.toString(), 'country:check-country')
    }

    const count = await Location
      .find({ country: _id } as any).find(agencyCountryMatch(req) as any)
      .limit(1)
      .countDocuments()

    if (count === 1) {
      res.sendStatus(200)
      return
    }

    res.sendStatus(204)
  } catch (err) {
    logger.error(`[country.checkCountry] ${tDefault('ERROR')} ${id}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Get country Id from country name (en).
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getCountryId = async (req: Request, res: Response) => {
  const { name, language } = req.params

  try {
    if (language.length !== 2) {
      throw new Error('Language not valid')
    }
    const lv = await LocationValue.findOne({ language, value: { $regex: new RegExp(`^${escapeStringRegexp(helper.trim(name, ' '))}$`, 'i') } })
    if (lv) {
      const country = await Country.findOne({ values: lv._id.toString() })
      res.status(200).json(country?._id.toString())
      return
    }
    res.sendStatus(204)
  } catch (err) {
    logger.error(`[country.getCountryId] ${tDefault('ERROR')} ${name}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}