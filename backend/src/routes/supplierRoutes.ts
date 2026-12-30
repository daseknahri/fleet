import express from 'express'
import multer from 'multer'
import routeNames from '../config/supplierRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as supplierController from '../controllers/supplierController'
import { searchRateLimiter } from '../middlewares/rateLimiter'

const routes = express.Router()

routes.route(routeNames.validate).post(authJwt.verifyToken, authJwt.authSupplier, supplierController.validate)
routes.route(routeNames.update).put(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageAgencyProfile), supplierController.update)
routes.route(routeNames.delete).delete(authJwt.verifyToken, authJwt.authAdmin, supplierController.deleteSupplier)
routes.route(routeNames.getSupplier).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadAgencyProfile), supplierController.getSupplier)
routes.route(routeNames.getSuppliers).get(authJwt.verifyToken, authJwt.authAdmin, supplierController.getSuppliers)
// R31 (gap-hunt #3): full supplier aggregate per request - search bucket.
routes.route(routeNames.getAllSuppliers).get(authJwt.verifyTokenOptional, searchRateLimiter, supplierController.getAllSuppliers)
routes.route(routeNames.getFrontendSuppliers).post(searchRateLimiter, supplierController.getFrontendSuppliers)
routes.route(routeNames.getAdminSuppliers).post(authJwt.verifyToken, authJwt.authAdmin, supplierController.getAdminSuppliers)
routes.route(routeNames.createContract).post([authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments, { allowPlatformAdminAll: true }), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file')], supplierController.createContract)
routes.route(routeNames.updateContract).post([authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file')], supplierController.updateContract)
routes.route(routeNames.deleteContract).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments), supplierController.deleteContract)
routes.route(routeNames.deleteTempContract).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments, { allowPlatformAdminAll: true }), supplierController.deleteTempContract)
routes.route(routeNames.uploadStamp).post([authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments), multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }).single('file')], supplierController.uploadStamp)
routes.route(routeNames.deleteStamp).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments), supplierController.deleteStamp)
routes.route(routeNames.getStamp).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadPrivateDocuments), supplierController.getStamp)

export default routes
