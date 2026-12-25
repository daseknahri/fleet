import express from 'express'
import routeNames from '../config/stripeRoutes.config'
import * as stripeController from '../controllers/stripeController'
import { checkoutRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

routes.route(routeNames.createCheckoutSession).post(checkoutRateLimiter, stripeController.createCheckoutSession)
routes.route(routeNames.checkCheckoutSession).post(checkoutRateLimiter, stripeController.checkCheckoutSession)
routes.route(routeNames.createPaymentIntent).post(checkoutRateLimiter, stripeController.createPaymentIntent)

export default routes
