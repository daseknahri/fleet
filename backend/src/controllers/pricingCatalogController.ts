import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import PromoCode from '../models/PromoCode'
import RentalExtra from '../models/RentalExtra'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'
import AgencyReturnSettings from '../models/AgencyReturnSettings'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { agencySupplierId } from '../utils/agencyAuthorization'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import * as env from '../config/env.config'
import {
  buildPricingLines, isValidPromoCodeShape, normalizePromoCode,
  parseExtraSelections, r2,
} from '../utils/pricingLinesCore'
import { resolveExtras, resolvePromo, reservedExtraQuantity } from '../utils/pricingCatalog'

/**
 * R36 money growth — promo codes + extras catalogue admin CRUD,
 * the public extras list and the server quote.
 *
 * Permissions ride the existing fleet capabilities (ReadFleet =
 * read, ManageFleet = Owner/Manager mutate): the catalogue is
 * fleet pricing, and adding a new permission would churn the
 * role matrix for no safety gain. Counter staff read the extras
 * picker; only Owner/Manager create a discount code.
 *
 * The quote endpoint is the ONE pricing preview: duration-tier
 * breakdown + options + one-way fee + extras + promo, all
 * computed server-side from ids/code only. It never redeems a
 * code and never reserves stock.
 */

const scope = (req: Request): Record<string, unknown> => {
  const selected = agencySupplierId(req)
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return selected ? { supplier: selected } : {}
  }
  return { supplier: selected || '000000000000000000000000' }
}

const supplierForWrite = (req: Request): string | undefined => {
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    const fromBody = typeof req.body?.supplier === 'string' ? req.body.supplier : undefined
    const fromQuery = typeof req.query.supplier === 'string' ? req.query.supplier : undefined
    const candidate = fromBody || fromQuery
    return candidate && mongoose.isValidObjectId(candidate) ? candidate : undefined
  }
  return agencySupplierId(req)
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const optionalPositiveInt = (value: unknown): number | null | undefined => {
  if (value === undefined) {
return undefined
}
  if (value === null || value === '') {
return null
}
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 1 ? value : Number.NaN
}
const optionalDate = (value: unknown): Date | null | undefined => {
  if (value === undefined) {
return undefined
}
  if (value === null || value === '') {
return null
}
  const date = new Date(value as string)
  return Number.isNaN(date.getTime()) ? undefined : date
}

interface PromoInput {
  code?: string
  kind?: 'percent' | 'fixed'
  value?: number
  active?: boolean
  validFrom?: Date | null
  validTo?: Date | null
  usageCap?: number | null
  perClientCap?: number | null
  minDays?: number | null
  minAmount?: number | null
  carIds?: string[]
  categories?: string[]
}

const validatePromoInput = (body: Record<string, unknown>, partial: boolean): { value: PromoInput } | { error: string } => {
  const value: PromoInput = {}
  if (!partial || body.code !== undefined) {
    const code = normalizePromoCode(body.code)
    if (!isValidPromoCodeShape(code)) {
      return { error: 'PROMO_CODE: A code is 2-40 letters, digits, dashes or underscores.' }
    }
    value.code = code
  }
  if (!partial || body.kind !== undefined) {
    if (body.kind !== 'percent' && body.kind !== 'fixed') {
      return { error: 'PROMO_KIND: Kind must be percent or fixed.' }
    }
    value.kind = body.kind
  }
  if (!partial || body.value !== undefined) {
    if (!isFiniteNumber(body.value) || body.value <= 0) {
      return { error: 'PROMO_VALUE: Value must be a number above zero.' }
    }
    const kind = value.kind || (body.kind as string)
    if (kind === 'percent' && body.value > 100) {
      return { error: 'PROMO_VALUE: A percent code cannot exceed 100.' }
    }
    if (kind === 'fixed' && exceedsMoneyCeiling(body.value, env.BASE_CURRENCY)) {
      return { error: 'PROMO_VALUE: The fixed amount exceeds the maximum amount.' }
    }
    value.value = r2(body.value)
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') {
return { error: 'PROMO_ACTIVE: Active must be true or false.' }
}
    value.active = body.active
  }
  for (const field of ['validFrom', 'validTo'] as const) {
    if (body[field] !== undefined) {
      const date = optionalDate(body[field])
      if (body[field] !== null && body[field] !== '' && !date) {
        return { error: `PROMO_WINDOW: ${field} is not a valid date.` }
      }
      value[field] = date ?? null
    }
  }
  if (value.validFrom && value.validTo && value.validFrom > value.validTo) {
    return { error: 'PROMO_WINDOW: The validity window ends before it starts.' }
  }
  for (const field of ['usageCap', 'perClientCap', 'minDays'] as const) {
    if (body[field] !== undefined) {
      const parsed = optionalPositiveInt(body[field])
      if (parsed === undefined || Number.isNaN(parsed)) {
        return { error: `PROMO_CAP: ${field} must be a whole number of 1 or more, or empty for no cap.` }
      }
      value[field] = parsed
    }
  }
  if (body.minAmount !== undefined) {
    if (body.minAmount === null || body.minAmount === '') {
      value.minAmount = null
    } else if (!isFiniteNumber(body.minAmount) || body.minAmount < 0) {
      return { error: 'PROMO_MIN_AMOUNT: Minimum amount must be zero or more.' }
    } else {
      value.minAmount = r2(body.minAmount)
    }
  }
  if (body.carIds !== undefined) {
    if (!Array.isArray(body.carIds) || body.carIds.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
      return { error: 'PROMO_SCOPE: carIds must be car ids of this agency.' }
    }
    value.carIds = [...new Set(body.carIds as string[])]
  }
  if (body.categories !== undefined) {
    const allowed = Object.values(bookcarsTypes.CarRange) as string[]
    if (!Array.isArray(body.categories) || body.categories.some((c) => typeof c !== 'string' || !allowed.includes(c))) {
      return { error: 'PROMO_SCOPE: categories must be car categories.' }
    }
    value.categories = [...new Set(body.categories as string[])]
  }
  return { value }
}

export const listPromos = async (req: Request, res: Response) => {
  try {
    const promos = await PromoCode.find(scope(req)).sort({ createdAt: -1 }).limit(500).lean()
    res.json(promos)
  } catch (err) {
    logger.error('[pricingCatalog.listPromos]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const createPromo = async (req: Request, res: Response) => {
  try {
    const supplierId = supplierForWrite(req)
    if (!supplierId) {
 res.status(400).send('Agency is required'); return
}
    const validated = validatePromoInput(req.body || {}, false)
    if ('error' in validated) {
 res.status(400).send(validated.error); return
}
    if (validated.value.carIds?.length) {
      const owned = await Car.countDocuments({ _id: { $in: validated.value.carIds }, supplier: supplierId, deletedAt: null })
      if (owned !== validated.value.carIds.length) {
        res.status(400).send('PROMO_SCOPE: carIds must be car ids of this agency.'); return
      }
    }
    const promo = await PromoCode.create({ ...validated.value, supplier: supplierId, usageCount: 0 })
    res.status(201).json(promo)
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).send('PROMO_CODE_TAKEN: This agency already has a code with that name.'); return
    }
    logger.error('[pricingCatalog.createPromo]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const updatePromo = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.sendStatus(404); return
}
    const existing = await PromoCode.findOne({ _id: req.params.id, ...scope(req) })
    if (!existing) {
 res.sendStatus(404); return
}
    const validated = validatePromoInput(req.body || {}, true)
    if ('error' in validated) {
 res.status(400).send(validated.error); return
}
    // A percent value is judged against the EFFECTIVE kind.
    const effectiveKind = validated.value.kind || existing.kind
    const effectiveValue = validated.value.value ?? existing.value
    if (effectiveKind === 'percent' && effectiveValue > 100) {
      res.status(400).send('PROMO_VALUE: A percent code cannot exceed 100.'); return
    }
    if (validated.value.carIds?.length) {
      const owned = await Car.countDocuments({ _id: { $in: validated.value.carIds }, supplier: existing.supplier, deletedAt: null })
      if (owned !== validated.value.carIds.length) {
        res.status(400).send('PROMO_SCOPE: carIds must be car ids of this agency.'); return
      }
    }
    Object.assign(existing, validated.value)
    if (existing.validFrom && existing.validTo && existing.validFrom > existing.validTo) {
      res.status(400).send('PROMO_WINDOW: The validity window ends before it starts.'); return
    }
    await existing.save()
    res.json(existing)
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).send('PROMO_CODE_TAKEN: This agency already has a code with that name.'); return
    }
    logger.error('[pricingCatalog.updatePromo]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const deletePromo = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.sendStatus(404); return
}
    const existing = await PromoCode.findOne({ _id: req.params.id, ...scope(req) }).select('_id usageCount').lean()
    if (!existing) {
 res.sendStatus(404); return
}
    if ((existing.usageCount || 0) > 0) {
      res.status(409).send('PROMO_IN_USE: This code has redemptions; deactivate it instead of deleting so booking history keeps its meaning.')
      return
    }
    await PromoCode.deleteOne({ _id: existing._id })
    res.sendStatus(204)
  } catch (err) {
    logger.error('[pricingCatalog.deletePromo]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

interface ExtraInput {
  name?: { fr?: string, ar?: string, en?: string, es?: string }
  price?: number
  pricingMode?: 'perDay' | 'perRental'
  stock?: number | null
  active?: boolean
}

const validateExtraInput = (body: Record<string, unknown>, partial: boolean): { value: ExtraInput } | { error: string } => {
  const value: ExtraInput = {}
  if (!partial || body.name !== undefined) {
    const raw = (body.name && typeof body.name === 'object' && !Array.isArray(body.name))
      ? body.name as Record<string, unknown>
      : {}
    const name: ExtraInput['name'] = {}
    for (const lang of ['fr', 'ar', 'en', 'es'] as const) {
      if (raw[lang] !== undefined) {
        if (typeof raw[lang] !== 'string') {
return { error: 'EXTRA_NAME: Names must be text.' }
}
        const trimmed = (raw[lang] as string).trim().slice(0, 120)
        if (trimmed) {
name[lang] = trimmed
}
      }
    }
    if (Object.keys(name).length === 0) {
      return { error: 'EXTRA_NAME: Give the extra a name in at least one language.' }
    }
    value.name = name
  }
  if (!partial || body.price !== undefined) {
    if (!isFiniteNumber(body.price) || body.price < 0 || exceedsMoneyCeiling(body.price, env.BASE_CURRENCY)) {
      return { error: 'EXTRA_PRICE: Price must be zero or more.' }
    }
    value.price = r2(body.price)
  }
  if (!partial || body.pricingMode !== undefined) {
    if (body.pricingMode !== 'perDay' && body.pricingMode !== 'perRental') {
      return { error: 'EXTRA_PRICING_MODE: Pricing mode must be perDay or perRental.' }
    }
    value.pricingMode = body.pricingMode
  }
  if (body.stock !== undefined) {
    if (body.stock === null || body.stock === '') {
      value.stock = null
    } else if (!isFiniteNumber(body.stock) || !Number.isInteger(body.stock) || body.stock < 0) {
      return { error: 'EXTRA_STOCK: Stock must be a whole number of 0 or more, or empty for unlimited.' }
    } else {
      value.stock = body.stock
    }
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') {
return { error: 'EXTRA_ACTIVE: Active must be true or false.' }
}
    value.active = body.active
  }
  return { value }
}

export const listExtras = async (req: Request, res: Response) => {
  try {
    const query: Record<string, unknown> = { ...scope(req) }
    if (req.query.active === 'true') {
query.active = true
}
    if (req.query.active === 'false') {
query.active = false
}
    const extras = await RentalExtra.find(query).sort({ createdAt: 1 }).limit(500).lean()
    res.json(extras)
  } catch (err) {
    logger.error('[pricingCatalog.listExtras]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const createExtra = async (req: Request, res: Response) => {
  try {
    const supplierId = supplierForWrite(req)
    if (!supplierId) {
 res.status(400).send('Agency is required'); return
}
    const validated = validateExtraInput(req.body || {}, false)
    if ('error' in validated) {
 res.status(400).send(validated.error); return
}
    const extra = await RentalExtra.create({ ...validated.value, supplier: supplierId })
    res.status(201).json(extra)
  } catch (err) {
    logger.error('[pricingCatalog.createExtra]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const updateExtra = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.sendStatus(404); return
}
    const existing = await RentalExtra.findOne({ _id: req.params.id, ...scope(req) })
    if (!existing) {
 res.sendStatus(404); return
}
    const validated = validateExtraInput(req.body || {}, true)
    if ('error' in validated) {
 res.status(400).send(validated.error); return
}
    Object.assign(existing, validated.value)
    await existing.save()
    res.json(existing)
  } catch (err) {
    logger.error('[pricingCatalog.updateExtra]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const deleteExtra = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
 res.sendStatus(404); return
}
    const existing = await RentalExtra.findOne({ _id: req.params.id, ...scope(req) }).select('_id').lean()
    if (!existing) {
 res.sendStatus(404); return
}
    const used = await Booking.exists({ 'extras.extraId': existing._id } as never)
    if (used) {
      res.status(409).send('EXTRA_IN_USE: This extra is on a booking; deactivate it instead of deleting.')
      return
    }
    await RentalExtra.deleteOne({ _id: existing._id })
    res.sendStatus(204)
  } catch (err) {
    logger.error('[pricingCatalog.deleteExtra]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

/**
 * Public extras for a car's agency (storefront checkout picker).
 * Active only; prices are the catalogue display values — the
 * charge is still recomputed server-side at checkout.
 */
export const publicExtras = async (req: Request, res: Response) => {
  try {
    const carId = typeof req.query.carId === 'string' ? req.query.carId : ''
    const supplierId = typeof req.query.supplier === 'string' ? req.query.supplier : ''
    let supplier: string | undefined
    if (carId && mongoose.isValidObjectId(carId)) {
      const car = await Car.findById(carId).select('supplier deletedAt').lean()
      if (!car || car.deletedAt) {
 res.status(404).send('Car not found'); return
}
      supplier = car.supplier.toString()
    } else if (supplierId && mongoose.isValidObjectId(supplierId)) {
      supplier = supplierId
    } else {
      res.status(400).send('carId or supplier is required'); return
    }
    const extras = await RentalExtra.find({ supplier, active: true })
      .select('_id name price pricingMode stock')
      .sort({ createdAt: 1 }).limit(200).lean()
    res.json(extras)
  } catch (err) {
    logger.error('[pricingCatalog.publicExtras]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

/**
 * Server quote: duration-tier breakdown + options + one-way fee +
 * extras + promo, from ids/code only. Client-sent amounts are
 * never read. A refused promo/extra answers 200 with the refusal
 * code beside the undiscounted quote, so checkout can show why
 * the code did not apply without losing the price.
 */
export const quote = async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>
    const carId = typeof body.carId === 'string' ? body.carId : ''
    if (!mongoose.isValidObjectId(carId)) {
 res.status(400).send('Invalid car'); return
}
    const from = new Date(body.from as string)
    const to = new Date(body.to as string)
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      res.status(400).send('Invalid rental dates'); return
    }
    const selections = parseExtraSelections(body.extraSelections)
    if (!selections) {
 res.status(400).send('EXTRA_SELECTION: Extra selections must be ids with a quantity of 1-10.'); return
}
    const car = await Car.findById(carId).populate('dateBasedPrices').lean()
    if (!car || car.deletedAt) {
 res.status(404).send('Car not found'); return
}
    const supplierId = car.supplier.toString()
    const supplier = await User.findById(supplierId).select('priceChangeRate').lean()
    const priceChangeRate = supplier?.priceChangeRate || 0
    const options = (body.options && typeof body.options === 'object' && !Array.isArray(body.options))
      ? body.options as bookcarsTypes.CarOptions
      : {}
    const cleanOptions: bookcarsTypes.CarOptions = {
      cancellation: options.cancellation === true,
      amendments: options.amendments === true,
      theftProtection: options.theftProtection === true,
      collisionDamageWaiver: options.collisionDamageWaiver === true,
      fullInsurance: options.fullInsurance === true,
      additionalDriver: options.additionalDriver === true,
    }
    const breakdown = bookcarsHelper.calculatePriceBreakdown(
      car as unknown as bookcarsTypes.Car, from, to, priceChangeRate, cleanOptions,
    )
    const pickupLocation = typeof body.pickupLocation === 'string' ? body.pickupLocation : ''
    const dropOffLocation = typeof body.dropOffLocation === 'string' ? body.dropOffLocation : ''
    let oneWayFee = 0
    if (pickupLocation && dropOffLocation && pickupLocation !== dropOffLocation) {
      const settings = await AgencyReturnSettings.findOne({ supplier: supplierId }).select('oneWayFee').lean()
      oneWayFee = Number(settings?.oneWayFee || 0)
    }
    const rentalDays = Math.max(1, breakdown.days)
    const extrasResult = await resolveExtras({
      supplierId, selections, rentalDays, from, to,
    })
    const extraLines = extrasResult.ok ? extrasResult.lines : []
    const gross = r2(breakdown.total + oneWayFee + extraLines.reduce((sum, line) => sum + line.amount, 0))
    const promoResult = await resolvePromo({
      supplierId,
      rawCode: body.promoCode,
      carId,
      carCategory: (car as { range?: string }).range,
      rentalDays,
      eligibleAmount: gross,
    })
    const promo = promoResult.ok ? promoResult.promo : null
    const assembled = buildPricingLines({
      breakdownLines: breakdown.lines,
      baseTotal: breakdown.total,
      priceChangeRate,
      oneWayFee,
      extraLines,
      promo: promo ? { code: promo.code, discountAmount: promo.discountAmount } : null,
    })
    // Stock visibility for the picker (display only; checkout
    // re-checks under the per-extra lock).
    const availability = await Promise.all(extraLines.map(async (line) => {
      const extra = await RentalExtra.findById(line.extraId).select('stock').lean()
      if (!extra || typeof extra.stock !== 'number') {
        return { extraId: line.extraId, availableQuantity: null }
      }
      const reserved = await reservedExtraQuantity(line.extraId, from, to)
      return { extraId: line.extraId, availableQuantity: Math.max(0, extra.stock - reserved) }
    }))
    res.json({
      currency: env.BASE_CURRENCY,
      days: breakdown.days,
      seasonal: breakdown.seasonal,
      lines: assembled.lines,
      grossTotal: assembled.grossTotal,
      extrasTotal: assembled.extrasTotal,
      promoDiscount: promo?.discountAmount || 0,
      promoCode: promo?.code || null,
      promoError: promoResult.ok ? null : promoResult.code,
      extrasError: extrasResult.ok ? null : extrasResult.code,
      total: assembled.total,
      availability,
    })
  } catch (err) {
    logger.error('[pricingCatalog.quote]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}
