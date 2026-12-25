import express from 'express'
import routeNames from '../config/clientCreditRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as clientCreditController from '../controllers/clientCreditController'

// Full-SAAS 2026-12-24 (Track A): read = ReadPayments, apply/refund =
// RecordPayments (money movement stays with the payment recorders).
const routes = express.Router()
routes.route(routeNames.apply).post(
  authJwt.verifyToken,
  agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordPayments),
  clientCreditController.applyClientCredit,
)
routes.route(routeNames.refund).post(
  authJwt.verifyToken,
  agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordPayments),
  clientCreditController.refundClientCredit,
)
routes.route(routeNames.get).get(
  authJwt.verifyToken,
  agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadPayments),
  clientCreditController.getClientCredit,
)
export default routes
