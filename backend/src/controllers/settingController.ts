import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import Setting from '../models/Setting'

/**
 * Initialize settings.
 *
 * @async
 * @returns {Promise<boolean>}
 */
export const init = async () => {
  try {
    const count = await Setting.findOne({}).countDocuments()

    if (count === 0) {
      await new Setting().save()
    }

    return true
  } catch (err) {
    logger.error(`[setting.init] ${tDefault('ERROR')}`, err)
    return false
  }
}

/**
 * Get settings.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getSettings = async (req: Request, res: Response) => {
  try {
    const settings = await Setting.findOne({})

    // R28 - booleans only, no credential material: whether each
    // online payment provider is configured, so the storefront can
    // present online-payment options as honestly disabled (with an
    // explanation) instead of selectable-then-refused. Placeholder
    // literals report as unconfigured, same rule as getConnections.
    const configured = (value: string | undefined, placeholder: string) => Boolean(value) && value !== placeholder
    // The deploy branch resolves explicit provider-enabled flags
    // (BC_STRIPE_ENABLED / BC_PAYPAL_ENABLED): when present they are
    // the truth (a real credential with the flag off is still off);
    // otherwise credential presence is.
    const providerEnabled = (flag: unknown, value: string | undefined, placeholder: string) => (typeof flag === 'boolean' ? flag : configured(value, placeholder))
    const flags = env as { STRIPE_ENABLED?: boolean, PAYPAL_ENABLED?: boolean }
    res.json({
      // Lane C 26 Dec 2026: a missing singleton row must not hand
      // the storefront/admin undefined numeric settings (NaN hours
      // in search). Model defaults fill any absent field.
      minPickupHours: 1,
      minRentalHours: 1,
      minPickupDropoffHour: 0,
      maxPickupDropoffHour: 23,
      ...(settings ? settings.toObject() : {}),
      paymentProviders: {
        stripe: providerEnabled(flags.STRIPE_ENABLED, env.STRIPE_SECRET_KEY, 'STRIPE_SECRET_KEY'),
        paypal: providerEnabled(flags.PAYPAL_ENABLED, env.PAYPAL_CLIENT_ID, 'PAYPAL_CLIENT_ID'),
      },
    })
  } catch (err) {
    logger.error(`[setting.getSettings] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F8 / W5 S1 — connections status for the /settings Connections card.
 * Booleans only: whether each external channel is configured (the
 * credential is present in the environment). No secret is ever
 * returned; a `true` only means "configured".
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const getConnections = async (req: Request, res: Response) => {
  try {
    // Wave D (R14 #20) — placeholder literals report as
    // unconfigured, not configured (auth is verifyToken+authAdmin
    // on the route, already in place).
    const configured = (value: string | undefined, placeholder: string) => Boolean(value) && value !== placeholder
    res.json({
      // Provider-disabled mode: report the resolved enabled state,
      // not mere credential presence (a baked placeholder is present
      // but the provider is off).
      stripe: env.STRIPE_ENABLED,
      paypal: env.PAYPAL_ENABLED,
      smtp: Boolean(env.SMTP_HOST),
      push: configured(env.EXPO_ACCESS_TOKEN, 'EXPO_ACCESS_TOKEN'),
    } satisfies bookcarsTypes.SettingsConnections)
  } catch (err) {
    logger.error(`[setting.getConnections] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Update settings.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const updateSettings = async (req: Request, res: Response) => {
  try {
    const {
      minPickupHours,
      minRentalHours,
      minPickupDropoffHour,
      maxPickupDropoffHour,
    }: bookcarsTypes.UpdateSettingsPayload = req.body
    // F8 / W5 S4 — explicit validation, never trusting the Mongoose
    // model validators alone: counts must be integers >= 1, hours
    // integers 0-23. Empty strings, non-numbers, NaN, fractions and
    // zero are all 400 (an empty string used to arrive as 0).
    // R27 — cap counts at one year: 999999999 was accepted and would
    // push every pickup ~114k years out, bricking booking search.
    const isValidCount = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 24 * 365
    const isValidHour = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23
    if ((typeof minPickupHours !== 'undefined' && !isValidCount(minPickupHours))
      || (typeof minRentalHours !== 'undefined' && !isValidCount(minRentalHours))
      || (typeof minPickupDropoffHour !== 'undefined' && !isValidHour(minPickupDropoffHour))
      || (typeof maxPickupDropoffHour !== 'undefined' && !isValidHour(maxPickupDropoffHour))) {
      res.status(400).send('Invalid settings')
      return
    }
    // Lane C 26 Dec 2026: create the singleton on first save.
    // The previous shape answered 204 and stored nothing when the
    // row was absent, so an admin save on a fresh/wiped install
    // looked successful and was silently lost.
    const settings = await Setting.findOne({}) || new Setting()

    if (settings) {
      // H-026 (hardening Wave 4): assign only the fields the caller actually
      // sent. The previous unconditional assignments turned a partial payload
      // into a silent reset of every omitted setting to its model default,
      // and nothing stopped an inverted pickup/dropoff hour window from
      // being persisted.
      if (typeof minPickupHours !== 'undefined') {
        settings.minPickupHours = minPickupHours
      }
      if (typeof minRentalHours !== 'undefined') {
        settings.minRentalHours = minRentalHours
      }
      if (typeof minPickupDropoffHour !== 'undefined') {
        settings.minPickupDropoffHour = minPickupDropoffHour
      }
      if (typeof maxPickupDropoffHour !== 'undefined') {
        settings.maxPickupDropoffHour = maxPickupDropoffHour
      }

      if (settings.minPickupDropoffHour > settings.maxPickupDropoffHour) {
        res.status(400).send(tForRequest(req, 'ERROR'))
        return
      }

      await settings.save()

      res.json(settings)
      return
    }
  } catch (err) {
    logger.error(`[setting.updateSettings] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
