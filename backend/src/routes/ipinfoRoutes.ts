import express from 'express'
import routeNames from '../config/ipinfoRoutes.config'
import * as ipinfoController from '../controllers/ipinfoController'
import { ipinfoRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

// R13-SEC-09 — unauthenticated endpoint: rate-limited per IP (see
// rateLimiter.ts) and cached per IP (see ipinfoHelper.ts), so a loop
// cannot burn the paid ipinfo quota.
routes.route(routeNames.getCountryCode).get(ipinfoRateLimiter, ipinfoController.getCountryCode)

export default routes
