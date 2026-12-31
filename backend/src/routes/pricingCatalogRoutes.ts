import express from 'express'
import routeNames from '../config/pricingCatalogRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import { searchRateLimiter } from '../middlewares/rateLimiter'
import * as controller from '../controllers/pricingCatalogController'

const routes = express.Router()
// R36 money growth — catalogue CRUD rides the fleet capabilities
// (ReadFleet read / ManageFleet Owner+Manager mutate); the public
// extras list + server quote are rate-limited storefront doors.
routes.get(routeNames.promos, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet, { allowPlatformAdminAll: true }), controller.listPromos)
routes.post(routeNames.promos, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), controller.createPromo)
routes.put(routeNames.promo, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), controller.updatePromo)
routes.delete(routeNames.promo, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), controller.deletePromo)
routes.get(routeNames.extras, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet, { allowPlatformAdminAll: true }), controller.listExtras)
routes.post(routeNames.extras, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), controller.createExtra)
routes.put(routeNames.extra, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), controller.updateExtra)
routes.delete(routeNames.extra, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), controller.deleteExtra)
routes.get(routeNames.publicExtras, searchRateLimiter, controller.publicExtras)
routes.post(routeNames.quote, searchRateLimiter, controller.quote)
export default routes
