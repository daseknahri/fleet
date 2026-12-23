import express from 'express'
import routeNames from '../config/quoteRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as controller from '../controllers/quoteController'

const routes = express.Router()
// Close-gaps sweep 22 Dec 2026: quote list is a platform-wide admin
// read by design (controller scope() is {} for an admin with no
// selector, exactly like invoices) and the admin Quotes tab sends no
// selector, so it 400'd 'Agency is required' for the platform admin.
// Mutations keep the selector requirement.
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices, { allowPlatformAdminAll: true }), controller.list)
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.create)
routes.get(routeNames.pdf, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices), controller.getQuotePdf)
routes.get(routeNames.get, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices), controller.getOne)
routes.put(routeNames.update, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.update)
routes.post(routeNames.transition, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.transition)
routes.post(routeNames.convert, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.convert)
export default routes
