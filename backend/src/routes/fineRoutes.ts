import express from 'express'
import routeNames from '../config/fineRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as controller from '../controllers/fineController'
const routes = express.Router()
// Car-Pro R2 (P2.1): fines are money documents - read at the counter
// (ReadInvoices). R5 roles: recording the paper avis + attaching it
// to its contract is desk work (RecordFines: counter/manager/
// accountant, admin fee forced to 0 for the counter); the money
// decisions designate/recharge/paid/dismiss stay ManageInvoices.
// Mechanic holds none of these and sees no fine money.
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices, { allowPlatformAdminAll: true }), controller.list)
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordFines), controller.create)
routes.get(routeNames.suggestions, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices), controller.suggestions)
routes.post(routeNames.attach, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordFines), controller.attach)
routes.post(routeNames.recharge, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.recharge)
routes.post(routeNames.paid, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.markPaid)
routes.post(routeNames.dismiss, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.dismiss)
routes.post(routeNames.designate, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.designate)
export default routes
