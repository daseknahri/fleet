import express from 'express'
import routeNames from '../config/dataRightsRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as dataRightsController from '../controllers/dataRightsController'
import { EXPORT_READ_PERMISSION, ExportEntity } from '../utils/entityExport'

const routes = express.Router()

// R34 gap-hunt #3 - export is gated by exactly the permission that
// gates the entity's READ surface (cars ReadFleet, clients
// ReadClients, bookings ReadBookings, expenses ReadExpenses), not
// the create permission import uses: exporting is reading in bulk.
// Field masking inside the file mirrors the reads (entityExport).
const exportGate = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const permission = EXPORT_READ_PERMISSION[req.params.entity as ExportEntity]
  if (!permission) {
    res.status(404).send({ message: 'Unknown export entity' })
    return
  }
  void agencyAuth.requireAgencyPermission(permission)(req, res, next)
}

routes.get(routeNames.exportEntity, authJwt.verifyToken, exportGate, dataRightsController.exportEntityCsv)

// R34 gap-hunt #2 - retention report (report-only). Owner/Manager
// only: ManagePrivateDocuments is held by no other staff role, and
// the counts describe the agency's most sensitive stored files.
routes.get(
  routeNames.retentionReport,
  authJwt.verifyToken,
  agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManagePrivateDocuments),
  dataRightsController.retentionReport,
)

export default routes
