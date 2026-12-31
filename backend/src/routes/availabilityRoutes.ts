import express from 'express'
import routeNames from '../config/availabilityRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as availabilityController from '../controllers/availabilityController'
import { waitlistRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

// R36 (gap-hunt #1 + #3): date blocks are fleet work
// (ManageFleet writes, ReadFleet reads); the demand list carries
// contact PII so it is ManageBookings. Public capture doors
// (waitlist opt-in + abandoned-checkout reminder) are anonymous
// by design, consent-gated in the controller, and get their own
// rate-limit bucket so capture abuse cannot drain auth/checkout.
routes.route(routeNames.listDateBlocks).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet), availabilityController.listDateBlocks)
routes.route(routeNames.createDateBlock).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), availabilityController.createDateBlock)
routes.route(routeNames.updateDateBlock).put(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), availabilityController.updateDateBlock)
routes.route(routeNames.deleteDateBlock).delete(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), availabilityController.deleteDateBlock)
routes.route(routeNames.createWaitlistEntry).post(waitlistRateLimiter, availabilityController.createWaitlistEntry)
routes.route(routeNames.createAbandonedCapture).post(waitlistRateLimiter, availabilityController.createAbandonedCapture)
routes.route(routeNames.listWaitlistEntries).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), availabilityController.listWaitlistEntries)
routes.route(routeNames.deleteWaitlistEntry).delete(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), availabilityController.deleteWaitlistEntry)

export default routes
