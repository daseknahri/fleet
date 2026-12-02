import express from 'express'
import routeNames from '../config/invoiceRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as controller from '../controllers/invoiceController'
const routes = express.Router()
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices, { allowPlatformAdminAll: true }), controller.list)
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.create)
routes.post(routeNames.issue, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.issue)
routes.post(routeNames.void, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.voidInvoice)
routes.post(routeNames.voidDraft, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.voidDraftInvoice)
routes.post(routeNames.payments, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.recordPayment)
routes.post(routeNames.unlinkPayment, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.unlinkPayment)
routes.post(routeNames.recordDelivery, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ManageInvoices), controller.recordDelivery)
routes.get(routeNames.pdf, authJwt.verifyToken, agencyAuth.requireInvoiceAgencyPermission(agencyAuth.AgencyPermission.ReadInvoices), controller.getInvoicePdf)
export default routes
