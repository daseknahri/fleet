import express from 'express'
import routeNames from '../config/maintenanceScheduleRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as controller from '../controllers/maintenanceScheduleController'
const routes = express.Router()
// QA 12 Dec — schedules are fleet-operational (due service blocks
// handover), not only an expense: ReadFleet holders (counter,
// mechanic) read them; writes stay ManageExpenses.
routes.get(routeNames.list, authJwt.verifyToken, agencyAuth.requireAnyAgencyPermission([agencyAuth.AgencyPermission.ReadExpenses, agencyAuth.AgencyPermission.ReadFleet], { allowPlatformAdminAll: true }), controller.list)
routes.post(routeNames.create, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), controller.create)
routes.put(routeNames.update, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), controller.update)
routes.post(routeNames.completeService, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), controller.completeService)
routes.delete(routeNames.delete, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageExpenses), controller.remove)
export default routes
