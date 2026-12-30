import express from 'express'
import multer from 'multer'
import os from 'node:os'
import crypto from 'node:crypto'
import routeNames from '../config/inspectionUploadRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import { inspectGetRateLimiter, inspectPostRateLimiter } from '../middlewares/rateLimiter'
import * as controller from '../controllers/inspectionUploadController'

const routes = express.Router()

routes.route(routeNames.issue).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordInspections), controller.issueInspectionUploadLink)
routes.route(routeNames.pending).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordInspections), controller.listPendingInspectionMedia)
routes.route(routeNames.revoke).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordInspections), controller.revokeInspectionUploadLink)

// Public phone side: capability token only, own rate buckets, video cap.
routes.route(routeNames.summary).get(inspectGetRateLimiter, controller.getInspectionUploadSummary)
routes.route(routeNames.upload).post(
  inspectPostRateLimiter,
  // R32 (gap-hunt #2): attributable ga-inspect- prefix (the
  // ga-contract- pattern) so a crash-leaked temp file in tmpdir is
  // swept by age like every other temp upload store.
  multer({
    storage: multer.diskStorage({
      destination: os.tmpdir(),
      filename: (_req, _file, cb) => cb(null, `ga-inspect-${crypto.randomUUID()}`),
    }),
    limits: { fileSize: controller.MAX_VIDEO_BYTES },
  }).single('file'),
  controller.uploadInspectionMedia,
)

export default routes
