import express from 'express'
import routeNames from '../config/fineRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as controller from '../controllers/fineController'
const routes = express.Router()
// Car-Pro R2 (P2.1): fines are money documents - read at the counter
// (ReadInvoices), record/recharge stays manager/accountant
// (ManageInvoices). Mechanic holds neither and sees no fine money.
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices, { allowPlatformAdminAll: true }), controller.list)
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.create)
routes.get(routeNames.suggestions, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices), controller.suggestions)
routes.post(routeNames.attach, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.attach)
routes.post(routeNames.recharge, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.recharge)
routes.post(routeNames.paid, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.markPaid)
routes.post(routeNames.dismiss, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.dismiss)
routes.post(routeNames.designate, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.designate)
export default routes
