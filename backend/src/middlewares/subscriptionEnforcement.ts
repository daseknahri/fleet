import type { Request, Response, NextFunction } from 'express'
import * as logger from '../utils/logger'
import { commercialConfigFromProcessEnv, enforcementDecision, SubscriptionStatus } from '../utils/commercial'
import PlatformSubscription from '../models/PlatformSubscription'

/**
 * Commercial P0 — subscription enforcement on NEW work only (car /
 * booking creation). Default mode is warn/report: the request always
 * proceeds and a warning header is set. Only an explicit
 * BC_SUBSCRIPTION_ENFORCEMENT=enforce deployment blocks creation
 * while paused/suspended/cancelled (402). Reads, existing bookings,
 * payments and exports are never blocked here, and any lookup error
 * fails open — a billing bug must never take the agency offline.
 */
const subscriptionEnforcement = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const config = commercialConfigFromProcessEnv()
    if (config.enforcement === 'off') {
      next()
      return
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
      return
    }
    next()
  } catch (err) {
    logger.error('[subscriptionEnforcement] lookup failed, failing open', err)
    next()
  }
}

export default subscriptionEnforcement
