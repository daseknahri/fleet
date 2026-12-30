import express from 'express'
import routeNames from '../config/bookingRoutes.config'
import authJwt from '../middlewares/authJwt'
import agencyAuth from '../middlewares/agencyAuth'
import { checkoutRateLimiter, searchRateLimiter } from '../middlewares/rateLimiter'
import * as bookingController from '../controllers/bookingController'
import * as calendarController from '../controllers/calendarController'
import * as bookingAmendmentController from '../controllers/bookingAmendmentController'
import * as returnAlertController from '../controllers/returnAlertController'
import * as dashboardQueueController from '../controllers/dashboardQueueController'
import * as bookingPickerController from '../controllers/bookingPickerController'
import subscriptionEnforcement from '../middlewares/subscriptionEnforcement'

const routes = express.Router()

routes.route(routeNames.create).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), subscriptionEnforcement, bookingController.create)
// F4 / W1 #8 (= W4 GAP-01) — the public checkout surface gets its
// rate limiter back (own 'checkout' bucket; anonymous-capable).
// R15 (P2-1) — verifyTokenOptional attaches a session when present
// so the driver-id branch can require session==driver; anonymous
// driver-object checkout is unchanged.
routes.route(routeNames.checkout).post(authJwt.verifyTokenOptional, checkoutRateLimiter, subscriptionEnforcement, bookingController.checkout)
routes.route(routeNames.confirmPaymentIntent).post(checkoutRateLimiter, bookingController.confirmPaymentIntent)
// R10-C02 — customer pay-balance (driver-owned booking, rate-limited
// like confirmPaymentIntent; the controller enforces ownership).
routes.route(routeNames.createPayBalanceIntent).post(authJwt.verifyToken, checkoutRateLimiter, bookingController.createPayBalanceIntent)
routes.route(routeNames.confirmPayBalance).post(authJwt.verifyToken, checkoutRateLimiter, bookingController.confirmPayBalance)
routes.route(routeNames.update).put(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.update)
routes.route(routeNames.updateStatus).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.updateStatus)
routes.route(routeNames.delete).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.deleteBookings)
// GA-PAR-22: trash / restore / trash view are ManageBookings work —
// the same capability as the delete they replace (no new capability).
routes.route(routeNames.trash).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.trashBookings)
routes.route(routeNames.restore).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.restoreBookings)
routes.route(routeNames.getTrashed).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.getTrashedBookings)
routes.route(routeNames.trashWarning).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.getBookingTrashWarning)
routes.route(routeNames.deleteTempBooking).delete(checkoutRateLimiter, bookingController.deleteTempBooking)
// R31 (gap-hunt #3): getBooking is a capability-check oracle
// (sessionId/guest token) and was the only unbucketed guest
// booking door. Search bucket, deliberately NOT checkout: staff
// open booking detail all day (checkout burst 10 would 429 them)
// and an anonymous getBooking loop must not drain the checkout
// bucket of a shared-NAT IP and block real checkouts. Fail-open
// like the other public reads; 30/min sustained still bounds
// capability guessing, and reference+email lookup stays on the
// checkout bucket (guestBookingLookup below).
routes.route(routeNames.getBooking).get(authJwt.verifyTokenOptional, searchRateLimiter, bookingController.getBooking)
routes.route(routeNames.getBookingId).get(checkoutRateLimiter, bookingController.getBookingId)
routes.route(routeNames.guestBookingLookup).post(checkoutRateLimiter, bookingController.lookupGuestBooking)

// PS-03 (D4) — post-reservation rating: guest endpoint, rate-limited
// like the checkout surface; identity comes from the body/query
// (session token or reference + email), never from a sign-in.
routes.route(routeNames.submitRating).post(checkoutRateLimiter, bookingController.submitRating)
// R11-N13 — getRating had no limiter (submitRating already has
// checkoutRateLimiter above): a guest could hammer the rating read.
// Same bucket family as the rating submission.
routes.route(routeNames.getRating).get(checkoutRateLimiter, bookingController.getRating)
// P0 return alerts MUST precede getBookings: /api/bookings/:page/:size/:language
// would otherwise swallow /api/bookings/:id/return-alert/ack.
// Form-error sweep 23 Dec: popup sends no selector; platform admin
// aggregates all agencies, agency staff stay own-agency (controller).
routes.route(routeNames.returnAlerts).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings, { allowPlatformAdminAll: true }), returnAlertController.listReturnAlerts)
routes.route(routeNames.ackReturnAlert).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), returnAlertController.ackReturnAlert)
routes.route(routeNames.snoozeReturnAlert).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), returnAlertController.snoozeReturnAlert)
routes.route(routeNames.contactLogReturnAlert).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), returnAlertController.contactLogReturnAlert)
routes.route(routeNames.contactLogBooking).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), returnAlertController.contactLogBooking)
// E2E lane C 25 Dec 2026 — the two situation settles MUST precede
// getBookings for the same reason as the return alerts above:
// /api/bookings/:page/:size/:language otherwise swallows
// /api/bookings/:id/damage/settle and /api/bookings/:id/breakdown/settle
// (both three segments), so the admin damage/breakdown settle buttons
// always answered 400 INVALID_PAGE_OR_SIZE and a damage contract
// could never be completed. Permissions unchanged (RecordPayments;
// the controllers restrict settles to Owner/Manager/Accountant).
routes.route(routeNames.settleBreakdown).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordPayments), bookingController.settleBreakdown)
routes.route(routeNames.settleDamage).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordPayments), bookingController.settleDamage)
routes.route(routeNames.dashboardQueue).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings, { allowPlatformAdminAll: true }), dashboardQueueController.getDashboardQueue)
routes.route(routeNames.bookingPicker).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings, { allowPlatformAdminAll: true }), bookingPickerController.getBookingPicker)
routes.route(routeNames.getBookings).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings, { allowPlatformAdminAll: true }), bookingController.getBookings)
routes.route(routeNames.getCalendarBookings).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), calendarController.getCalendarBookings)
routes.route(routeNames.hasBookings).get(authJwt.verifyToken, bookingController.hasBookings)
routes.route(routeNames.cancelBooking).post(authJwt.verifyTokenOptional, checkoutRateLimiter, bookingController.cancelBooking)
// F3 / W1 #1 + #9 + #3 — staff cancel workflow (ManageBookings, same
// capability as update/updateStatus).
routes.route(routeNames.cancelBookingStaff).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.cancelBookingStaff)
routes.route(routeNames.getCancelRequests).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.getCancelRequests)
routes.route(routeNames.decideCancelRequest).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.decideCancelRequest)
routes.route(routeNames.markManualRefundDone).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.markManualRefundDone)
// R10-C16 — amend-request queue (ManageBookings, like the
// cancel-request queue it mirrors); the customer filing route is
// verifyToken-only, like cancelBooking.
routes.route(routeNames.requestAmend).post(authJwt.verifyToken, bookingController.requestAmend)
routes.route(routeNames.getAmendRequests).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.getAmendRequests)
routes.route(routeNames.decideAmendRequest).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.decideAmendRequest)
// Wave 2.3 — refund plan (ManageBookings, same capability as the cancel
// it precedes). Wave 2.1 — confirm a hold (Owner/Manager enforced in
// the controller) + the confirmed-unpaid watchlist (ReadBookings).
routes.route(routeNames.getRefundPlan).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.getRefundPlan)
routes.route(routeNames.confirmReservation).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.confirmReservation)
routes.route(routeNames.resendConfirmation).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.resendConfirmation)
routes.route(routeNames.refreshPaymentStatus).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.RecordPayments), bookingController.refreshPaymentStatus)
routes.route(routeNames.getConfirmedUnpaid).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), bookingController.getConfirmedUnpaid)
routes.route(routeNames.amend).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingAmendmentController.amend)
// F4 / W1 #7 — no-show marking + overdue list (ManageBookings, same
// capability as the cancel workflow they sit beside).
routes.route(routeNames.markNoShow).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.markNoShow)
routes.route(routeNames.getOverdueBookings).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.getOverdueBookings)
// WhatsApp payment flow — customer declaration; identity is the owner
// token or the checkout sessionId capability (same as getBooking),
// rate-limited like the other guest booking surfaces.
routes.route(routeNames.declareWhatsAppPayment).post(authJwt.verifyTokenOptional, checkoutRateLimiter, bookingController.declareWhatsAppPayment)
// Situation actions (18 Dec 2026): act routes stay ManageBookings and
// the controller restricts to Owner/Manager (counter refused there);
// settle routes use RecordPayments because the Accountant holds it but
// not ManageBookings — the controller restricts settles to
// Owner/Manager/Accountant.
routes.route(routeNames.breakdown).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.breakdownBooking)
routes.route(routeNames.noShowCall).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.noShowCall)
routes.route(routeNames.getNoShowQueue).get(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ReadBookings), bookingController.getNoShowQueue)
routes.route(routeNames.recordDamage).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.recordDamage)
// Owner controls (19 Dec 2026): ManageBookings route, controller restricts to Owner/Manager.
routes.route(routeNames.ownerControls).post(authJwt.verifyToken, agencyAuth.requireAgencyPermission(agencyAuth.AgencyPermission.ManageBookings), bookingController.updateOwnerControls)


export default routes
