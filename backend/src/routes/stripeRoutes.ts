import express from 'express'
import routeNames from '../config/stripeRoutes.config'
import * as stripeController from '../controllers/stripeController'
import { checkoutRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

routes.route(routeNames.checkCheckoutSession).post(checkoutRateLimiter, stripeController.checkCheckoutSession)

export default routes
