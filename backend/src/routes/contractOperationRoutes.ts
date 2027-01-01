import express from 'express'
import os from 'node:os'
import crypto from 'node:crypto'
import routes from '../config/contractOperationRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import multer from 'multer'
import * as controller from '../controllers/contractOperationController'
const router = express.Router()
// R31 (gap-hunt #4): contract attachments (video up to 50 MB) stream
// to a temp file on disk, mirroring the inspection-upload door —
// memoryStorage buffered every concurrent upload in the 1 GB backend
// heap. The controller unlinks the temp file on every exit path;
// the ga-contract- prefix makes any leak attributable in tmpdir.
router.post(routes.uploadFile, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_req, _file, cb) => cb(null, `ga-contract-${crypto.randomUUID()}`),
  }),
  limits: { fileSize: 50 * 1024 * 1024, files: 1 },
}).single('file'), controller.uploadFile)
router.delete(routes.deleteFile, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.deleteFile)
router.get(routes.getFile, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.getFile)
router.get(routes.list, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.list)
router.post(routes.handover, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordInspections), controller.handover)
router.post(routes.returnInspection, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordInspections), controller.returnInspection)
router.post(routes.complete, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.complete)
router.get(routes.settlementPreview, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.settlementPreview)
router.post(routes.charges, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.createCharge)
router.get(routes.charges, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.listCharges)
router.post(routes.decideCharge, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.DecideInvoices), controller.decideCharge)
router.post(routes.disputeCharge, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.disputeCharge)
router.post(routes.resolveChargeDispute, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.resolveChargeDispute)
router.post(routes.disputeInspection, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.disputeInspection)
router.post(routes.resolveInspectionDispute, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.resolveInspectionDispute)
router.post(routes.snapshot, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.createSnapshot)
router.get(routes.listSnapshots, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.listSnapshots)
router.get(routes.snapshotFile, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.getSnapshotFile)
router.get(routes.printContract, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.printContract)
router.get(routes.damageReport, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.damageReport)
router.get(routes.inspectionProof, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), controller.getInspectionProof)
router.put(routes.inspectionProof, authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), controller.updateInspectionProof)
export default router

