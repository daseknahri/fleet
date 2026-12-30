import express from 'express'
import routeNames from '../config/commercialRoutes.config'
import authJwt from '../middlewares/authJwt'
import * as controller from '../controllers/commercialController'
import { searchRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

// Commercial P0 — pricing is public (honest founding offer, no RIB);
// status/preflight/SMTP status are agency+admin reads; every write
// (licence, invoice, cash record, dunning, test mail) is platform
// admin only. The agency never edits its own licence state.
// R32 (gap-hunt #7): pricing joins the generous fail-open search
// bucket - it was the only public GET in the app without a limiter.
routes.get(routeNames.pricing, searchRateLimiter, controller.getPricing)
routes.get(routeNames.status, authJwt.verifyToken, controller.requireCommercialReader, controller.getStatus)
routes.post(routeNames.subscription, authJwt.verifyToken, authJwt.authAdmin, controller.upsertSubscription)
routes.post(routeNames.transition, authJwt.verifyToken, authJwt.authAdmin, controller.transitionSubscription)
routes.post(routeNames.invoices, authJwt.verifyToken, authJwt.authAdmin, controller.issueInvoice)
routes.post(routeNames.payments, authJwt.verifyToken, authJwt.authAdmin, controller.recordPayment)
routes.post(routeNames.dunningRun, authJwt.verifyToken, authJwt.authAdmin, controller.runDunning)
routes.get(routeNames.smtpStatus, authJwt.verifyToken, controller.requireCommercialReader, controller.getSmtpStatus)
routes.post(routeNames.smtpTest, authJwt.verifyToken, authJwt.authAdmin, controller.sendSmtpTest)
routes.get(routeNames.preflight, authJwt.verifyToken, controller.requireCommercialReader, controller.getPreflight)

export default routes
