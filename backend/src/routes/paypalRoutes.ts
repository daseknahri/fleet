import express from 'express'
import routeNames from '../config/paypalRoutes.config'
import * as paypalController from '../controllers/paypalController'
import { checkoutRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

routes.route(routeNames.createPayPalOrder).post(checkoutRateLimiter, paypalController.createPayPalOrder)
routes.route(routeNames.checkPayPalOrder).post(checkoutRateLimiter, paypalController.checkPayPalOrder)

export default routes
