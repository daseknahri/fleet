import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'
import * as UserService from './UserService'

/**
 * Complete the checkout process and create the Booking.
 *
 * @param {bookcarsTypes.CheckoutPayload} data
 * @returns {Promise<number>}
 */
export const checkout = (data: bookcarsTypes.CheckoutPayload): Promise<{ status: number } & bookcarsTypes.CheckoutResult> =>
  axiosInstance
    .post(
      '/api/checkout',
      data
    )
    .then((res) => ({ status: res.status, ...res.data }))

/**
 * Update a Booking.
 *
 * @param {bookcarsTypes.UpsertBookingPayload} data
 * @returns {Promise<number>}
 */
export const update = (data: bookcarsTypes.UpsertBookingPayload): Promise<number> =>
  axiosInstance
    .put(
      '/api/update-booking',
      data,
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * Get bookings.
 *
 * @param {bookcarsTypes.GetBookingsPayload} payload
 * @param {number} page
 * @param {number} size
 * @returns {Promise<bookcarsTypes.Result<bookcarsTypes.Booking>>}
 */
export const getBookings = (payload: bookcarsTypes.GetBookingsPayload, page: number, size: number): Promise<bookcarsTypes.Result<bookcarsTypes.Booking>> =>
  axiosInstance
    .post(
      `/api/bookings/${page}/${size}/${UserService.getLanguage()}`,
      payload,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Get a Booking by ID.
 *
 * @param {string} id
 * @returns {Promise<bookcarsTypes.Booking>}
 */
export const getBooking = (id: string, sessionId?: string): Promise<bookcarsTypes.Booking> =>
  axiosInstance
    .get(
      `/api/booking/${encodeURIComponent(id)}/${UserService.getLanguage()}${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * Guest booking lookup by reference + email.
 *
 * @param {string} reference
 * @param {string} email
 * @returns {Promise<{ bookingId: string, sessionId: string }>}
 */
export const lookupGuest = (reference: string, email: string): Promise<{ bookingId: string, sessionId: string, guestToken?: string, guestAccessExpiresAt?: string, expiresAt?: string }> =>
  axiosInstance
    .post(
      '/api/guest-booking-lookup',
      { reference, email },
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * PS-03 (D4) — a rating left by the guest for a completed booking.
 */
export interface BookingRating {
  stars: number
  comment?: string
  createdAt?: string
}

export interface BookingRatingResult extends BookingRating {
  rating: number | null
  ratingCount: number
}

/**
 * Get the rating left for a booking, if any.
 *
 * @param {string} bookingId
 * @param {object} params
 * @returns {Promise<BookingRating>}
 */
export const getRating = (bookingId: string, params: { sessionId?: string, reference?: string, email?: string }): Promise<BookingRating> =>
  axiosInstance
    .get(`/api/bookings/${encodeURIComponent(bookingId)}/rating`, { params })
    .then((res) => res.data)

/**
 * Submit one rating for a completed booking. Identity is the guest
 * session token, or the booking reference + driver email.
 *
 * @param {string} bookingId
 * @param {object} data
 * @returns {Promise<BookingRatingResult>}
 */
export const submitRating = (bookingId: string, data: { stars: number, comment?: string, sessionId?: string, reference?: string, email?: string }): Promise<BookingRatingResult> =>
  axiosInstance
    .post(`/api/bookings/${encodeURIComponent(bookingId)}/rate`, data)
    .then((res) => res.data)

/**
 * Cancel a Booking.
 *
 * @param {string} id
 * @returns {Promise<number>}
 */
export const cancel = (id: string, guestToken?: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/cancel-booking/${encodeURIComponent(id)}`,
      guestToken ? { guestToken } : null,
      { withCredentials: true }
    ).then((res) => res.status)

/**
 * Request an amendment to a Booking (date / location change).
 *
 * @param {string} id
 * @param {bookcarsTypes.RequestAmendPayload} data
 * @returns {Promise<number>}
 */
export const requestAmend = (id: string, data: bookcarsTypes.RequestAmendPayload): Promise<number> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(id)}/request-amend`,
      data,
      { withCredentials: true }
    ).then((res) => res.status)

/**
 * Delete temporary Booking created from checkout session.
 *
 * @param {string} bookingId
 * @param {string} sessionId
 * @returns {Promise<number>}
 */
export const deleteTempBooking = (bookingId: string, sessionId: string): Promise<number> =>
  axiosInstance
    .delete(
      `/api/delete-temp-booking/${bookingId}/${sessionId}`,
    ).then((res) => res.status)

/**
* Get a Booking by sessionId.
*
* @param {string} id
* @returns {Promise<ohmjetTypes.Booking>}
*/
export const getBookingId = (sessionId: string): Promise<string> =>
  axiosInstance
    .get(
      `/api/booking-id/${encodeURIComponent(sessionId)}`,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * R10-C02 — create a Stripe PaymentIntent for the outstanding
 * balance of a booking, so the driver can pay it online.
 *
 * @param {string} bookingId
 * @returns {Promise<PayBalanceIntentResult>}
 */
export interface PayBalanceIntentResult {
  clientSecret: string
  paymentIntentId: string
  amount: number
  currency: string
}

export const createPayBalanceIntent = (bookingId: string): Promise<PayBalanceIntentResult> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(bookingId)}/pay-balance-intent`,
      null,
      { withCredentials: true }
    )
    .then((res) => res.data)

/**
 * R10-C02 — confirm a pay-balance PaymentIntent after the customer
 * paid it with Stripe, so the booking status follows the ledger.
 *
 * @param {string} bookingId
 * @param {string} paymentIntentId
 * @returns {Promise<number>} HTTP status
 */
export const confirmPayBalance = (bookingId: string, paymentIntentId: string): Promise<number> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(bookingId)}/confirm-pay-balance`,
      { paymentIntentId },
      { withCredentials: true }
    )
    .then((res) => res.status)

/**
 * WhatsApp payment flow — declare a bank transfer sent with proof
 * over WhatsApp. Identity is the signed-in driver or the checkout
 * sessionId. Staff confirm receipt from their queue; nothing is
 * posted by this call.
 */
export const declareWhatsAppPayment = (bookingId: string, data: bookcarsTypes.DeclareWhatsAppPaymentPayload): Promise<bookcarsTypes.RentalPayment> =>
  axiosInstance
    .post(
      `/api/bookings/${encodeURIComponent(bookingId)}/whatsapp-payment`,
      data,
      { withCredentials: true }
    )
    .then((res) => res.data)
