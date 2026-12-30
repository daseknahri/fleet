import express from 'express'
import multer from 'multer'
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
// R5 roles: the list itself carries rent/loan/assurance amounts, so
// it rides ReadReports like due/cashflow (the admin panel already
// renders only for ReadReports holders; the mechanic wizard is
// fixed-only). ReadExpenses alone no longer opens it.
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports, { allowPlatformAdminAll: true }), recurringObligationController.list)
// 25 Dec 2026 (maint money/dup): recording a Monthly payment also
// needs ReadReports — the Mechanic holds ManageExpenses but cannot
// see due/cash-flow (no UI door), yet could API-pay an assurance
// and mark the period paid. Owner/Manager/Accountant unchanged.
routes.post(routeNames.recordPayment, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.recordPayment)
// R5 roles: creating/editing/deleting a recurrent setup (rent,
// credit, paper) is manager/accountant work - ManageExpenses +
// ReadReports, the same pair record-payment already required.
// Before this the mechanic could create and delete agency
// obligations by API while the UI hid the whole panel from him.
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.create)
routes.put(routeNames.update, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.update)
routes.delete(routeNames.delete, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.remove)

// Loan-import preview: parse-only, writes nothing; gated like a
// credit payment (ManageExpenses + ReadReports) so Mechanic and
// Counter never see lender schedules. Accepts the bank PDF itself
// (multipart 'file', memory only, 10 MB) or pasted table text.
routes.post(routeNames.loanImportPreview, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file'), recurringObligationController.loanImportPreview)
// Loan detail: credit terms are Owner/Manager only — the handler
// re-checks canSeeCarCredit, ReadReports alone never opens it.
routes.get(routeNames.loanDetail, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports, { allowPlatformAdminAll: true }), recurringObligationController.loanDetail)
// Import confirm: saves ONLY the rows the owner reviewed/edited.
routes.post(routeNames.loanImportConfirm, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports), recurringObligationController.loanImportConfirm)

export default routes
