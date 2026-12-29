import express from 'express'
import routeNames from '../config/recurringObligationRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as recurringObligationController from '../controllers/recurringObligationController'

const routes = express.Router()

// Full-proc B: monthly money + cash-flow aggregates are reports,
// not maintenance work — Mechanic (ReadExpenses) must not read
// loan/assurance amounts or agency net. ReadReports holders:
// Owner/Manager/Accountant/ReadOnly.
routes.get(routeNames.due, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports, { allowPlatformAdminAll: true }), recurringObligationController.due)
routes.get(routeNames.cashflow, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports, { allowPlatformAdminAll: true }), recurringObligationController.cashflow)
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadExpenses, { allowPlatformAdminAll: true }), recurringObligationController.list)
// 25 Dec 2026 (maint money/dup): recording a Monthly payment also
// needs ReadReports — the Mechanic holds ManageExpenses but cannot
// see due/cash-flow (no UI door), yet could API-pay an assurance
// and mark the period paid. Owner/Manager/Accountant unchanged.
routes.post(routeNames.recordPayment, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.recordPayment)
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), recurringObligationController.create)
routes.put(routeNames.update, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), recurringObligationController.update)
routes.delete(routeNames.delete, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), recurringObligationController.remove)

// Loan-import preview: parse-only, writes nothing; gated like a
// credit payment (ManageExpenses + ReadReports) so Mechanic and
// Counter never see lender schedules.
routes.post(routeNames.loanImportPreview, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.loanImportPreview)

export default routes
