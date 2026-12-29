import express from 'express'
import routeNames from '../config/reportRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as controller from '../controllers/reportController'
const routes = express.Router()
const readPayments = agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadPayments, { allowPlatformAdminAll: true })
// QA 12 Dec — reports/builder/views/exports need ReadReports; only the
// dashboard KPI aggregate below stays ReadPayments.
const readReports = agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadReports, { allowPlatformAdminAll: true })
routes.get(routeNames.summary, authJwt.verifyToken, readReports, controller.summary)
routes.get(routeNames.exportCsv, authJwt.verifyToken, readReports, controller.exportCsv)
routes.get(routeNames.summaryPdf, authJwt.verifyToken, readReports, controller.summaryPdf)
// GA-PAR-14: saved-view routes are registered before the other
// /api/reports/* GETs only for readability — every path is distinct.
routes.get(routeNames.views, authJwt.verifyToken, readReports, controller.listViews)
routes.post(routeNames.views, authJwt.verifyToken, readReports, controller.createView)
routes.put(routeNames.view, authJwt.verifyToken, readReports, controller.updateView)
routes.delete(routeNames.view, authJwt.verifyToken, readReports, controller.deleteView)
routes.get(routeNames.builder, authJwt.verifyToken, readReports, controller.builder)
routes.get(routeNames.builderCsv, authJwt.verifyToken, readReports, controller.builderCsv)
routes.get(routeNames.drilldown, authJwt.verifyToken, readReports, controller.drilldown)
routes.get(routeNames.dashboardSummary, authJwt.verifyToken, readPayments, controller.dashboardSummary)
routes.get(routeNames.setupCandidates, authJwt.verifyToken, readReports, controller.setupCandidates)
routes.get(routeNames.carPdf, authJwt.verifyToken, readReports, controller.carPdf)
routes.get(routeNames.fleetAnalytics, authJwt.verifyToken, readReports, controller.fleetAnalytics)
routes.get(routeNames.monthlyValue, authJwt.verifyToken, readReports, controller.monthlyValue)
export default routes
