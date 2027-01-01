import express from 'express'
import multer from 'multer'
import routeNames from '../config/carRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as carController from '../controllers/carController'
import * as reviewController from '../controllers/reviewController'
import subscriptionEnforcement from '../middlewares/subscriptionEnforcement'
import { searchRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

// The :id routes carry a car id, not an agency selector.
// requireAgencyPermission reads params.id as a supplier candidate, which
// would leave staff (e.g. Manager with ManageFleet) unable to resolve their
// agency context; pin the selector to the agency authJwt already resolved
// from the staff membership. Same pattern as approvalRoutes (GAQ12B3-D1).
const pinAgencySelector = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.agency?.supplierId) {
    req.params.supplierId = req.agency.supplierId
  }
  next()
}

routes.route(routeNames.create).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), subscriptionEnforcement, carController.create)
routes.route(routeNames.update).put(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.update)
routes.route(routeNames.checkCar).get(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet), carController.checkCar)
routes.route(routeNames.validateLicensePlate).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet, { allowPlatformAdminAll: true }), carController.validateLicensePlate)
routes.route(routeNames.validateCarLicensePlate).get(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet, { allowPlatformAdminAll: true }), carController.validateCarLicensePlate)
routes.route(routeNames.delete).delete(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.deleteCar)
// GA-PAR-22: trash / restore / trash view are ManageFleet work (a
// CounterAgent holds only ReadFleet and gains nothing — §6). The :id
// routes pin the agency selector exactly like delete-car (GAQ12B3-D1).
routes.route(routeNames.trash).post(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.trashCar)
routes.route(routeNames.restore).post(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.restoreCar)
routes.route(routeNames.getTrashed).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.getTrashedCars)
routes.route(routeNames.trashWarning).get(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.getCarTrashWarning)
routes.route(routeNames.createImage).post([authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet, { allowPlatformAdminAll: true }), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('image')], carController.createImage)
routes.route(routeNames.updateImage).post([authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('image')], carController.updateImage)
routes.route(routeNames.deleteImage).post(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.deleteImage)
routes.route(routeNames.deleteTempImage).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet, { allowPlatformAdminAll: true }), carController.deleteTempImage)
// F5b (W2-14): gallery + car documents are ManageFleet work on the
// owning agency's car (the :id routes pin the agency selector exactly
// like delete-car). The gallery upload field is 'image' (like the
// cover); the document upload field is 'file' (like client documents).
routes.route(routeNames.uploadCarImage).post([authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('image')], carController.uploadCarImage)
routes.route(routeNames.deleteCarImage).post(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.deleteCarImage)
routes.route(routeNames.uploadCarDocument).post([authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file')], carController.uploadCarDocument)
routes.route(routeNames.deleteCarDocument).delete(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), carController.deleteCarDocument)
// R9-61 - reserved-periods BEFORE getCar: Express matches in
// registration order and /api/car/:id/:language would otherwise
// swallow 'reserved-periods' as a language (the endpoint answered
// 400 in the targeted gate).
// R31 (gap-hunt #2/#3): the last optional-auth public reads join
// the R30 search bucket (generous, fail-open) - reserved-periods
// and getCar were unbucketed anonymous CPU/scrape levers.
routes.route(routeNames.getCarReservedPeriods).get(authJwt.verifyTokenOptional, searchRateLimiter, carController.getCarReservedPeriods)
// R36 gap-hunt #11 — public reviews BEFORE getCar for the same
// registration-order reason ('reviews' would read as a language).
// Same anonymous-read bucket; payload is a strict PII whitelist.
routes.route(routeNames.getCarReviews).get(authJwt.verifyTokenOptional, searchRateLimiter, reviewController.getCarReviews)
routes.route(routeNames.getCar).get(authJwt.verifyTokenOptional, searchRateLimiter, carController.getCar)
// R36 gap-hunt #11 — agency moderation: ManageFleet (owner/manager),
// hide requires a reason, text is never editable through any route.
routes.route(routeNames.agencyReviews).get(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), reviewController.listAgencyReviews)
routes.route(routeNames.hideReview).post(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), reviewController.hideReview)
routes.route(routeNames.unhideReview).post(authJwt.verifyToken, pinAgencySelector, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageFleet), reviewController.unhideReview)
routes.route(routeNames.getCars).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet, { allowPlatformAdminAll: true }), carController.getCars)
routes.route(routeNames.getBookingCars).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadFleet), carController.getBookingCars)
routes.route(routeNames.getFrontendCars).post(searchRateLimiter, carController.getFrontendCars)
// UX-02 / UX-04 — public, no auth (aggregate counts only, like the
// other frontend routes above).
routes.route(routeNames.getFrontendFleetSummary).get(searchRateLimiter, carController.getFrontendFleetSummary)

export default routes
