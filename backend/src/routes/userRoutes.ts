import express from 'express'
import multer from 'multer'
import routeNames from '../config/userRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import * as userController from '../controllers/userController'
import * as sessionController from '../controllers/sessionController'
import * as twoFactorController from '../controllers/twoFactorController'
import rateLimiter, { licenseRateLimiter, mailRateLimiter, signoutRateLimiter } from '../middlewares/rateLimiter'
const routes = express.Router()

routes.route(routeNames.signup).post(rateLimiter, userController.signup)
// adminSignup route is replaced by src/setup/setup.ts and src/setup/reset.ts
// routes.route(routeNames.adminSignup).post(userController.adminSignup)
routes.route(routeNames.create).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients, { allowPlatformAdminAll: true }), userController.create)
routes.route(routeNames.checkToken).get(rateLimiter, userController.checkToken)
routes.route(routeNames.deleteTokens).delete(rateLimiter, userController.deleteTokens)
routes.route(routeNames.resend).post(rateLimiter, userController.resend)
// R13-SEC-10 — activate joins the auth bucket like resend/signin:
// consistency, not a guessing risk (tokens are ~126-bit), but an
// unmetered activation endpoint is free to hammer.
routes.route(routeNames.activate).post(rateLimiter, userController.activate)
routes.route(routeNames.signin).post(rateLimiter, userController.signin)
routes.route(routeNames.socialSignin).post(rateLimiter, userController.socialSignin)
// R32 (gap-hunt #7): signout joins its own bucket (see
// rateLimiter.ts) - an auth-surface write, metered like its
// siblings without draining the sign-in bucket.
routes.route(routeNames.signout).post(signoutRateLimiter, userController.signout)
// R34 (gap-hunt #5): session visibility/revocation. Authenticated
// only; who may manage whose sessions is enforced in the controller
// (self / Owner / Manager over own-agency staff / platform Admin).
routes.route(routeNames.listSessions).get(authJwt.verifyToken, sessionController.listSessions)
routes.route(routeNames.revokeSession).post(authJwt.verifyToken, sessionController.revokeSession)
routes.route(routeNames.revokeOtherSessions).post(authJwt.verifyToken, sessionController.revokeOtherSessions)
// R35 (gap-hunt #1): optional TOTP two-factor, self-service only
// (enforced in the controller). Setup/enable/disable/challenge sit
// in the auth rate-limit bucket like sign-in; per-account code
// throttling (5 wrong -> 15 min) is enforced in the controller.
routes.route(routeNames.twoFactorStatus).get(authJwt.verifyToken, twoFactorController.status)
routes.route(routeNames.twoFactorSetup).post(authJwt.verifyToken, rateLimiter, twoFactorController.setup)
routes.route(routeNames.twoFactorEnable).post(authJwt.verifyToken, rateLimiter, twoFactorController.enable)
routes.route(routeNames.twoFactorDisable).post(authJwt.verifyToken, rateLimiter, twoFactorController.disable)
routes.route(routeNames.twoFactorChallenge).post(rateLimiter, twoFactorController.challenge)
routes.route(routeNames.getPushToken).get(authJwt.verifyToken, userController.getPushToken)
routes.route(routeNames.createPushToken).post(authJwt.verifyToken, userController.createPushToken)
routes.route(routeNames.deletePushToken).post(authJwt.verifyToken, userController.deletePushToken)
routes.route(routeNames.validateEmail).post(rateLimiter, userController.validateEmail)
routes.route(routeNames.validateAccessToken).post(authJwt.verifyToken, userController.validateAccessToken)
routes.route(routeNames.confirmEmail).get(rateLimiter, userController.confirmEmail)
routes.route(routeNames.resendLink).post(authJwt.verifyToken, rateLimiter, userController.resendLink)
routes.route(routeNames.update).post(authJwt.verifyToken, userController.update)
routes.route(routeNames.updateEmailNotifications).post(authJwt.verifyToken, userController.updateEmailNotifications)
routes.route(routeNames.updateLanguage).post(authJwt.verifyToken, userController.updateLanguage)
routes.route(routeNames.assignClientAgency).post(authJwt.verifyToken, userController.assignClientAgency)
routes.route(routeNames.getUser).get(authJwt.verifyToken, userController.getUser)
routes.route(routeNames.createAvatar).post([authJwt.verifyToken, multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('image')], userController.createAvatar)
routes.route(routeNames.updateAvatar).post([authJwt.verifyToken, multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('image')], userController.updateAvatar)
routes.route(routeNames.deleteAvatar).post(authJwt.verifyToken, userController.deleteAvatar)
routes.route(routeNames.deleteTempAvatar).post(authJwt.verifyToken, userController.deleteTempAvatar)
routes.route(routeNames.changePassword).post(authJwt.verifyToken, rateLimiter, userController.changePassword)
// NEW-P1-01 — unauthenticated on purpose: a flagged account cannot
// obtain a JWT, so this is the only in-product path that clears the
// flag without a working mailbox. The controller itself demands the
// current (one-time) password and the flag; rate-limited like sign-in.
routes.route(routeNames.changePasswordForced).post(rateLimiter, userController.changePasswordForced)
// H-005: the GET variant (password in the URL path) was REMOVED
// 2026-12-07 (R13-SEC-02) — a password must never travel in a URL.
// All in-repo callers use the POST variant below.
routes.route(routeNames.checkPasswordPost).post(authJwt.verifyToken, rateLimiter, userController.checkPassword)
routes.route(routeNames.getUsers).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadClients, { allowPlatformAdminAll: true }), userController.getUsers)
routes.route(routeNames.delete).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), userController.deleteUsers)
// GA-PAR-22: trash / restore / trash view are ManageClients work —
// the same capability as the delete they replace (no new capability).
routes.route(routeNames.trash).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), userController.trashUsers)
routes.route(routeNames.restore).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), userController.restoreUsers)
// 22 Dec 2026 400 fix: trashed-clients is user management like
// getUsers above — platform-wide for the admin (incl. unlinked
// clients), agency-scoped in the controller for supplier/staff.
// Without the flag the admin Trash clients tab 400'd 'Agency is
// required' because the UI sends no selector there.
routes.route(routeNames.getTrashed).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients, { allowPlatformAdminAll: true }), userController.getTrashedUsers)
routes.route(routeNames.trashWarning).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), userController.getUserTrashWarning)
routes.route(routeNames.verifyRecaptcha).post(rateLimiter, userController.verifyRecaptcha)
// Wave D (R14 #23) — body-token form (no token in the URL path).
routes.route('/api/verify-recaptcha').post(rateLimiter, userController.verifyRecaptcha)
routes.route(routeNames.sendEmail).post(mailRateLimiter, userController.sendEmail)
routes.route(routeNames.hasPassword).get(authJwt.verifyToken, userController.hasPassword)
routes.route(routeNames.uploadClientDocument).post([authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file')], userController.uploadClientDocument)
routes.route(routeNames.deleteClientDocument).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), userController.deleteClientDocument)
// F5b (W2-06): verify/reject is a document-management mutation — same
// ManageClients gate as upload/delete (see verifyClientDocument).
routes.route(routeNames.verifyClientDocument).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageClients), userController.verifyClientDocument)
routes.route(routeNames.getClientBalance).get(authJwt.verifyToken, userController.getClientBalance)
routes.route(routeNames.createLicense).post([licenseRateLimiter, multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file')], userController.createLicense)
routes.route(routeNames.updateLicense).post([authJwt.verifyToken, multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('file')], userController.updateLicense)
routes.route(routeNames.deleteLicense).post(authJwt.verifyToken, userController.deleteLicense)
routes.route(routeNames.deleteTempLicense).post(licenseRateLimiter, userController.deleteTempLicense)

export default routes
