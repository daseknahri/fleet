import type { Request, Response, NextFunction } from 'express'
import * as logger from '../utils/logger'
import { commercialConfigFromProcessEnv, enforcementDecision, SubscriptionStatus } from '../utils/commercial'
import PlatformSubscription from '../models/PlatformSubscription'

/**
 * Commercial P0 - subscription enforcement on NEW work only (car /
 * booking creation). Default mode is warn/report: the request always
 * proceeds and a warning header is set. Only an explicit
 * BC_SUBSCRIPTION_ENFORCEMENT=enforce deployment blocks creation
 * while paused/suspended/cancelled (402). Reads, existing bookings,
 * payments and exports are never blocked here, and any lookup error
 * fails open - a billing bug must never take the agency offline.
 *
 * R30 money #3: the decision lives in checkSubscriptionEnforcement
 * so the bulk-import commit path (cars/bookings) runs the EXACT same
 * warn/enforce decision, warning header and 402 shape as the
 * single-create doors - one implementation, no drift. Import dry
 * runs and clients/expenses imports never call it (they create no
 * "new work" in the enforcement sense).
 */

/**
 * Returns true when the caller may proceed. Returns false after
 * sending the 402 SUBSCRIPTION_INACTIVE response itself.
 */
export const checkSubscriptionEnforcement = async (res: Response): Promise<boolean> => {
  try {
    const config = commercialConfigFromProcessEnv()
    if (config.enforcement === 'off') {
      return true
    }
    const subscription = await PlatformSubscription.findOne({}).sort({ createdAt: -1 }).lean()
    const decision = enforcementDecision(
      subscription as unknown as { status: SubscriptionStatus } | null,
      new Date(),
      config,
    )
    if (decision.warning) {
      res.setHeader('X-Subscription-Warning', decision.warning)
    }
    if (!decision.allowed) {
      res.status(402).send({
        message: 'Subscription paused or suspended. Contact the platform to reactivate.',
        code: 'SUBSCRIPTION_INACTIVE',
        status: decision.status,
      })
      return false
    }
    return true
  } catch (err) {
    logger.error('[subscriptionEnforcement] lookup failed, failing open', err)
    return true
  }
}

const subscriptionEnforcement = async (req: Request, res: Response, next: NextFunction) => {
  if (await checkSubscriptionEnforcement(res)) {
    next()
  }
}

export default subscriptionEnforcement
