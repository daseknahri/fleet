const routes = {
  create: '/api/create-booking',
  checkout: '/api/checkout',
  confirmPaymentIntent: '/api/confirm-payment-intent',
  // R10-C02 — customer pay-balance: a Stripe PaymentIntent against
  // the booking's outstanding balance, confirmed by the driver.
  createPayBalanceIntent: '/api/bookings/:id/pay-balance-intent',
  confirmPayBalance: '/api/bookings/:id/confirm-pay-balance',
  update: '/api/update-booking',
  updateStatus: '/api/update-booking-status',
  delete: '/api/delete-bookings',
  // GA-PAR-22: trash / restore + the trash view's read path. Purge
  // reuses the existing delete route (trash precondition, §4.1).
  trash: '/api/trash-bookings',
  restore: '/api/restore-bookings',
  getTrashed: '/api/trashed-bookings/:page/:size/:language',
  trashWarning: '/api/bookings/:id/trash-warning',
  deleteTempBooking: '/api/delete-temp-booking/:bookingId/:sessionId',
  getBooking: '/api/booking/:id/:language',
  getBookingId: '/api/booking-id/:sessionId',
  guestBookingLookup: '/api/guest-booking-lookup',
  submitRating: '/api/bookings/:id/rate',
  getRating: '/api/bookings/:id/rating',
  getBookings: '/api/bookings/:page/:size/:language',
  // R16 aggregate queue: dashboard counts + top rows (slim), the
  // payload fix for walking every booking page. ReadBookings, same
  // scoping/masking as getBookings.
  dashboardQueue: '/api/dashboard/queue',
  // R19 slim picker: paged/searchable contract rows for the
  // Payments/Invoices pickers (was: walk every getBookings page).
  bookingPicker: '/api/bookings/picker',
  // Calendar truth endpoint 22 Dec 2026 — dedicated lightweight
  // scheduler projection (see controllers/calendarController.ts).
  getCalendarBookings: '/api/calendar-bookings',
  hasBookings: '/api/has-bookings/:driver',
  cancelBooking: '/api/cancel-booking/:id',
  // F3 / W1 #1 + #9 — staff cancel workflow, cancel-request queue
  // + decision. ManageBookings work, same capability as update/updateStatus.
  cancelBookingStaff: '/api/bookings/:id/cancel',
  getCancelRequests: '/api/cancel-requests/:page/:size/:language',
  decideCancelRequest: '/api/bookings/:id/decide-cancel-request',
  // R10-C13 — mark a manual refund done (ManageBookings, like the
  // cancel it follows).
  markManualRefundDone: '/api/bookings/:id/mark-manual-refund-done',
  // R10-C16 — customer amend-request flow, mirroring the
  // cancel-request queue. requestAmend is customer-facing
  // (verifyToken only, like cancelBooking); the queue and the
  // decision are ManageBookings work.
  requestAmend: '/api/bookings/:id/request-amend',
  getAmendRequests: '/api/amend-requests/:page/:size/:language',
  decideAmendRequest: '/api/bookings/:id/decide-amend-request',
  // Wave 2.3 — refund plan shown before a staff cancel is confirmed.
  getRefundPlan: '/api/bookings/:id/refund-plan',
  // Wave 2.1 — staff confirmation of a pay-later hold (Owner/Manager
  // only) + the "confirmed, unpaid" watchlist (ReadBookings).
  confirmReservation: '/api/bookings/:id/confirm-reservation',
  // R2-B02 - re-send a paid / pay-later booking's confirmation email
  // (ManageBookings, same capability as the confirm it repeats).
  resendConfirmation: '/api/bookings/:id/resend-confirmation',
  // Audit-fix 2026-11-24 (F-02) — retry a failed payment-status refresh
  // (e.g. after the blocking maintenance is completed). RecordPayments.
  refreshPaymentStatus: '/api/bookings/:id/refresh-payment-status',
  getConfirmedUnpaid: '/api/confirmed-unpaid-bookings/:page/:size/:language',
  amend: '/api/bookings/:id/amend',
  // F4 / W1 #7 — no-show marking + overdue (late-return) list.
  markNoShow: '/api/bookings/:id/mark-no-show',
  getOverdueBookings: '/api/overdue-bookings/:page/:size/:language',
  // WhatsApp payment flow: the customer declares a bank transfer sent
  // with proof over WhatsApp (owner token or checkout sessionId).
  declareWhatsAppPayment: '/api/bookings/:id/whatsapp-payment',
  // User rulings 18 Dec 2026: breakdown close+linked replacement,
  // held-money settlement, no-show staff call + alert queue.
  breakdown: '/api/bookings/:id/breakdown',
  settleBreakdown: '/api/bookings/:id/breakdown/settle',
  noShowCall: '/api/bookings/:id/no-show-call',
  getNoShowQueue: '/api/no-show-queue/:language',
  recordDamage: '/api/bookings/:id/damage',
  settleDamage: '/api/bookings/:id/damage/settle',
  ownerControls: '/api/bookings/:id/owner-controls',
  // P0 2026-12-18 — return alerts (agency-shared ack/snooze/contact log).
  returnAlerts: '/api/return-alerts',
  ackReturnAlert: '/api/bookings/:id/return-alert/ack',
  snoozeReturnAlert: '/api/bookings/:id/return-alert/snooze',
  contactLogReturnAlert: '/api/bookings/:id/return-alert/contact-log',
  contactLogBooking: '/api/bookings/:id/contact-log',
}

export default routes
