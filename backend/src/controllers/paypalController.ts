import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import * as env from '../config/env.config'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import * as logger from '../utils/logger'
import * as bookcarsTypes from ':bookcars-types'
import Booking from '../models/Booking'
import * as bookingController from './bookingController'
import * as ipinfoHelper from '../utils/ipinfoHelper'
import { BookingConflictError } from '../utils/bookingReservationHelper'
import { currencyExponent, formatProviderAmount } from '../utils/paymentAmount'
import { getPayPalCaptureRefundState, isPaidStatus, refundCaptureSafe, refundCompletedCapture } from '../utils/providerRefundState'

/**
 * F1 / W4 GAP-05 — map a mismatch-refund outcome to the response. A
 * refunded payment is a 409 manual-review case, never a bare 400.
 *
 * @param {Response} res
 * @param {'refunded' | 'no-capture' | 'failed'} outcome
 * @param {string} detail
 * @returns {boolean} true when a response was sent
 */
const respondMismatch = (res: Response, outcome: 'refunded' | 'no-capture' | 'failed', detail: string) => {
  if (outcome === 'refunded') {
    res.status(409).send(`${detail}; the payment was refunded. Support review is required.`)
    return true
  }
  if (outcome === 'failed') {
    res.status(500).send(`${detail}. Payment refund requires support review.`)
    return true
  }
  return false
}

/**
 * Create PayPal order.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const createPayPalOrder = async (req: Request, res: Response) => {
  // Provider-disabled mode (BC_PAYPAL_ENABLED): fail closed, never
  // call PayPal with placeholder credentials.
  if (!env.PAYPAL_ENABLED) {
    res.status(503).send('PayPal is not configured')
    return
  }
  try {
    const paypal = await import('../payment/paypal.js')
    const { bookingId, name, description }: bookcarsTypes.CreatePayPalOrderPayload = req.body

    // 1. Retrieve the authoritative booking from database
    const booking = await Booking.findOne({ _id: bookingId, status: bookcarsTypes.BookingStatus.Void, expireAt: { $gt: new Date() } })
    if (!booking) {
      const msg = `Booking with id ${bookingId} not found`
      logger.info(`[paypal.createPayPalOrder] ${msg}`)
      res.status(204).send(msg)
      return
    }

    const snapshot = booking.financialSnapshot
    // F1 fix-up round 2 / §8: Mongoose hydrates a missing financialSnapshot
    // as {} (truthy), so !snapshot is dead — a snapshot-less booking would
    // fall through and create a PayPal order with an undefined amount and
    // currency (no money is taken here, but the order is garbage). Treat
    // a snapshot without a numeric rental total as missing (same guard as
    // bookingController.update()); it keeps the truthful 400 below.
    const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
    if (!hasRealSnapshot || snapshot.mode === bookcarsTypes.CheckoutPaymentMode.PayLater || snapshot.amountDueNow <= 0) {
      res.status(400).send('Booking has no payable checkout amount')
      return
    }

    // Wave 2.9 (M11) — a stored order id is reused ONLY after a live
    // validity check: an expired/voided PayPal order must not be handed
    // back to the checkout (the customer would pay into a dead order).
    // Reuse only while CREATED/APPROVED; anything else (or a failed
    // lookup) creates a fresh order and overwrites the stored id.
    if (booking.paypalOrderId) {
      // R8-500: Promise.resolve().then(...) so a synchronous throw (or
      // a non-promise return) from the provider module is also a
      // failed lookup that creates a fresh order below — calling
      // .catch on the raw return turned it into a 500.
      const existing = await Promise.resolve()
        .then(() => paypal.getOrder(booking.paypalOrderId as string))
        .catch((err) => {
          logger.error(`[paypal.createPayPalOrder] validity check failed for stored order ${booking.paypalOrderId}`, err)
          return undefined
        })
      if (existing && (existing.status === 'CREATED' || existing.status === 'APPROVED')) {
        res.json(booking.paypalOrderId)
        return
      }
      logger.info(`[paypal.createPayPalOrder] stored order ${booking.paypalOrderId} is ${existing?.status || 'unreachable'} — creating a fresh order`)
    }

    const clientIp = ipinfoHelper.getClientIp(req)
    const countryCode = await ipinfoHelper.getCountryCode(clientIp)

    // 2. Use booking.price derived server-side instead of client-supplied amount
    const orderId = await paypal.createOrder(
      bookingId,
      snapshot.amountDueNowInPaymentCurrency,
      snapshot.paymentCurrency,
      name,
      description,
      countryCode,
    )
    booking.paypalOrderId = orderId
    await booking.save()

    res.json(orderId)
  } catch (err) {
    logger.error(`[paypal.createPayPalOrder] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * Check Paypal order and update booking if the payment succeeded.
 *
 * @async
 * @param {Request} req
 * @param {Response} res
 * @returns {unknown}
 */
export const checkPayPalOrder = async (req: Request, res: Response) => {
  if (!env.PAYPAL_ENABLED) {
    res.status(503).send('PayPal is not configured')
    return
  }
  let captureId: string | undefined
  try {
    const paypal = await import('../payment/paypal.js')
    const { bookingId, orderId } = req.params

    //
    // 1. Retrieve Checkout Session and Booking
    //
    const booking = await Booking.findById(bookingId)
    if (!booking) {
      const orphanOrder = await paypal.getOrder(orderId).catch((err) => {
        logger.error(`[paypal.checkPayPalOrder] retrieve orphan order error: ${orderId}`, err)
        return undefined
      })
      const orphanPurchaseUnit = orphanOrder?.purchase_units?.[0]
      const orphanCapture = orphanPurchaseUnit?.payments?.captures?.[0]
      // R8-19 — admit PARTIALLY_REFUNDED alongside COMPLETED: the
      // fall-through refundCapture refunds the remainder (no amount).
      // (A fully-refunded orphan needs no refund: the gate below fails
      // and the branch answers 204 with nothing to return.)
      if (orphanPurchaseUnit?.invoice_id === bookingId
        && orphanOrder?.id === orderId
        && orphanOrder.status === 'COMPLETED'
        && (orphanCapture?.status === 'COMPLETED' || orphanCapture?.status === 'PARTIALLY_REFUNDED')
        && orphanCapture.id) {
        // R8-20 — an already-refunded capture (dashboard refund between
        // the read and this call) is a successful refund, not a 500.
        const orphanRefund = await refundCaptureSafe(paypal, orphanCapture.id, `bc-orphan-${orphanCapture.id}`)
        if (orphanRefund === 'refunded') {
          res.status(410).send('Booking expired; the payment was refunded')
          return
        }
        res.status(500).send('Booking expired. Payment refund requires support review.')
        return
      }
      const msg = `Booking with id ${bookingId} not found`
      logger.info(`[paypal.checkPayPalOrder] ${msg}`)
      res.status(204).send(msg)
      return
    }
    // R8-02 — only a paid status is already-finalised (R6-06 rule,
    // mirrored from confirmPaymentIntent's R7-02): a Cancelled or Pending
    // booking falls through to the verification + refund path below
    // instead of answering 200 with the money kept.
    if (booking.paypalOrderId === orderId && isPaidStatus(booking.status)) {
      res.sendStatus(200)
      return
    }

    let order
    try {
      order = await paypal.getOrder(orderId)
    } catch (err) {
      logger.error(`[paypal.checkPayPalOrder] retrieve paypal order error: ${orderId}`, err)
      res.status(503).send('Payment provider unavailable; support review is required')
      return
    }

    if (!order) {
      const msg = `Order ${orderId} not found`
      logger.info(`[paypal.checkPayPalOrder] ${msg}`)
      res.status(204).send(msg)
      return
    }

    //
    // 2. Reconcile PayPal purchase unit data against database booking
    //
    const purchaseUnit = order.purchase_units?.[0]
    const snapshot = booking.financialSnapshot
    // F1 fix-up round 2 / §8: Mongoose hydrates a missing financialSnapshot
    // as {} (truthy), so !snapshot is dead — a snapshot-less booking whose
    // order matches would fall through and throw on
    // snapshot.paymentCurrency, returning a bare 400 with a completed
    // capture kept (the generic catch only refunds once captureId is set,
    // which happens after these checks). Treat a snapshot without a
    // numeric rental total as missing (same guard as
    // bookingController.update()); this branch already refunds a
    // completed capture before answering.
    const hasRealSnapshot = !!snapshot && typeof snapshot.rentalTotal === 'number'
    if (!hasRealSnapshot || booking.paypalOrderId !== orderId) {
      // F1 / W4 GAP-05: a COMPLETED capture behind an unlinked order is
      // money taken with no booking — refund it before returning.
      if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'Payment order is not linked to this booking')) {
        return
      }
      res.status(400).send('Payment order is not linked to this booking')
      return
    }
    const paidAmount = Number(Number.parseFloat(purchaseUnit?.amount?.value || '0').toFixed(currencyExponent(snapshot.paymentCurrency)))
    const paidCurrency = purchaseUnit?.amount?.currency_code
    const invoiceId = purchaseUnit?.invoice_id
    const capture = purchaseUnit?.payments?.captures?.[0]

    // Check for invoice / booking reference mismatch or amount discrepancy
    if (invoiceId !== bookingId) {
      logger.error(`[paypal.checkPayPalOrder] Booking ID mismatch. Expected ${bookingId}, got ${invoiceId || 'missing'}`)
      // F1 / W4 GAP-05: the capture behind this order may already be taken
      // — refund it before returning.
      if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'Booking ID mismatch')) {
        return
      }
      res.status(400).send('Booking ID mismatch')
      return
    }

    // Currency Reconciliation
    const expectedCurrency = snapshot.paymentCurrency
    if (!paidCurrency || paidCurrency.toUpperCase() !== expectedCurrency.toUpperCase()) {
      logger.error(`[paypal.checkPayPalOrder] Currency mismatch. Expected ${expectedCurrency}, got ${paidCurrency}`)
      // F1 / W4 GAP-05: refund the completed capture before returning.
      if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'Payment currency mismatch')) {
        return
      }
      res.status(400).send('Payment currency mismatch')
      return
    }

    // Round booking price to 2 decimal places for comparison
    const expectedPrice = Number.parseFloat(formatProviderAmount(snapshot.amountDueNowInPaymentCurrency, expectedCurrency))

    if (paidAmount !== expectedPrice) {
      logger.error(`[paypal.checkPayPalOrder] Price mismatch. Expected ${expectedPrice}, got ${paidAmount}`)
      // F1 / W4 GAP-05: refund the completed capture before returning.
      if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'Payment amount mismatch')) {
        return
      }
      res.status(400).send('Payment amount mismatch')
      return
    }

    if (order.status === 'COMPLETED' && !capture?.id) {
      res.status(409).send('Completed PayPal order has no verified capture; support review is required')
      return
    }
    if (order.id !== orderId || (order.status === 'COMPLETED' && capture.status !== 'COMPLETED')) {
      // F1 / W4 GAP-05: refund any completed capture before returning.
      if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'PayPal capture verification failed')) {
        return
      }
      res.status(400).send('PayPal capture verification failed')
      return
    }
    if (order.status === 'COMPLETED') {
      const capturedAmount = Number(Number.parseFloat(capture.amount?.value || '0').toFixed(currencyExponent(expectedCurrency)))
      if (capture.amount?.currency_code?.toUpperCase() !== expectedCurrency.toUpperCase() || capturedAmount !== expectedPrice) {
        // F1 / W4 GAP-05: refund the completed capture before returning.
        if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'PayPal capture amount or currency mismatch')) {
          return
        }
        res.status(400).send('PayPal capture amount or currency mismatch')
        return
      }
    }

    //
    // 3. Update Booking if the payment succeeded
    // (Set BookingStatus to Paid and remove expireAt TTL index)
    //
    if (order.status === 'COMPLETED') {
      captureId = capture?.id
      if (!captureId) {
        res.status(409).send('Completed PayPal order has no verified capture')
        return
      }
      // R8-03 (D1) — apply the reconcile path's PayPal refund-state
      // check before finalising: a capture whose status still reads
      // COMPLETED but whose `payments.refunds` already record the refund
      // (the status lags the refund record) must never finalise. A FULL
      // refund answers `not-paid` (no finalise, no new refund); a PARTIAL
      // refund refunds the remainder and answers `refunded`/409.
      const refundState = getPayPalCaptureRefundState(purchaseUnit?.payments)
      if (refundState === 'full') {
        res.status(409).send('PayPal capture was already refunded; the booking was not confirmed. Support review is required.')
        return
      }
      if (refundState === 'partial') {
        if (respondMismatch(res, await refundCompletedCapture(paypal, order), 'PayPal capture was partially refunded')) {
          return
        }
        res.status(409).send('PayPal capture was partially refunded; the remaining balance refund requires support review.')
        return
      }

      const finalized = await bookingController.finalizePaidCheckoutBooking(booking, 'paypal', orderId)
      if (!finalized) {
        const existingPaidBooking = await Booking.findOne({ _id: booking._id, paypalOrderId: orderId })
        // R8-02 — only a paid status is already-finalised (R6-06 rule).
        if (existingPaidBooking && isPaidStatus(existingPaidBooking.status)) {
          res.sendStatus(200)
          return
        }
        // R8-20 — an already-refunded capture is a successful refund,
        // not a 500. A genuine failure throws into the generic catch,
        // which retries with the finalize-failed key (as before).
        const unavailableRefund = await refundCaptureSafe(paypal, captureId, `bc-unavailable-${booking._id}`)
        if (unavailableRefund !== 'refunded') {
          throw new Error('PayPal refund failed after booking unavailable')
        }
        res.status(409).send('Booking unavailable; the payment was refunded')
        return
      }

      res.sendStatus(200)
      return
    }

    //
    // 4. Delete Booking if the payment didn't succeed
    //
    // R8-02 — the early return above no longer screens out Cancelled /
    // Pending bookings: they fall through to the refund path, and an
    // unpaid one can reach this branch. Only a Void temp booking is
    // deleted here; a staff-moved booking keeps its record.
    // R15-B17 — only terminal unpaid states delete the Void booking.
    // An APPROVED/CREATED order may still capture: deleting the
    // booking a beat before capture succeeds strands the money with
    // no booking to reconcile. Keep it (expireAt + sweeper own the
    // cleanup) and answer 202 capture-pending.
    if (order.status === 'VOIDED' || order.status === 'EXPIRED') {
      if (booking.status === bookcarsTypes.BookingStatus.Void) {
        await booking.deleteOne()
      }
      res.status(400).send(order.status)
      return
    }
    res.status(202).send(`PAYPAL_CAPTURE_PENDING: PayPal order is ${order.status}; the booking is kept until the capture settles or the order expires.`)
  } catch (err) {
    // R8-500: a booking whose car/supplier/driver/location rows are
    // gone can never finalise. Refund the capture, then answer the
    // truthful 400 (the booking data is invalid) instead of the old
    // throw-into-generic-catch 500 — and never a bare 400 that keeps
    // the money.
    if (err instanceof bookingController.MissingBookingMemberError) {
      logger.error('[paypal.checkPayPalOrder] Booking member missing', err)
      if (captureId) {
        const paypal = await import('../payment/paypal.js')
        const memberRefund = await refundCaptureSafe(paypal, captureId, `bc-missing-member-${req.params.bookingId}`)
        if (memberRefund !== 'refunded') {
          res.status(500).send('Booking is missing required details. Payment refund requires support review.')
          return
        }
        res.status(400).send('Booking is missing required details; the payment was refunded')
        return
      }
      res.status(400).send('Booking is missing required details')
      return
    }
    if (err instanceof BookingConflictError) {
      if (!captureId) {
        logger.error('[paypal.checkPayPalOrder] Completed order has no capture id', req.params.orderId)
        res.status(500).send('Booking unavailable. Payment refund requires support review.')
        return
      }
      try {
        const paypal = await import('../payment/paypal.js')
        // R8-20 — an already-refunded capture is a successful refund, not a 500.
        const conflictRefund = await refundCaptureSafe(paypal, captureId, `bc-refund-${req.params.bookingId}`)
        if (conflictRefund !== 'refunded') {
          throw new Error('PayPal refund failed after booking conflict')
        }
        await Booking.deleteOne({ _id: req.params.bookingId, status: bookcarsTypes.BookingStatus.Void })
      } catch (refundError) {
        logger.error('[paypal.checkPayPalOrder] Failed to refund payment after booking conflict', refundError)
        res.status(500).send('Booking unavailable. Payment refund requires support review.')
        return
      }
      res.status(409).send(err.message)
      return
    }
    logger.error(`[paypal.checkPayPalOrder] ${tDefault('ERROR')}`, err)
    // F1 / W3 P-2a + W4 GAP-05: finalisation can throw after the capture
    // succeeded (e.g. a ledger OVERPAYMENT). Never return a bare 400 with
    // the money taken: if the booking did finalise despite the throw,
    // report success; otherwise refund the capture first.
    if (captureId) {
      try {
        const paidBooking = await Booking.findById(req.params.bookingId)
        // R8-02 — only a paid status is already-finalised (R6-06 rule).
        if (paidBooking && paidBooking.paypalOrderId === req.params.orderId && isPaidStatus(paidBooking.status)) {
          res.sendStatus(200)
          return
        }
        const paypal = await import('../payment/paypal.js')
        // R8-20 — an already-refunded capture is a successful refund, not a 500.
        const finalizeFailedRefund = await refundCaptureSafe(paypal, captureId, `refund-${captureId}-finalize-failed`)
        if (finalizeFailedRefund !== 'refunded') {
          throw new Error('PayPal refund failed after finalisation failure')
        }
        res.status(409).send('Booking finalisation failed; the payment was refunded. Support review is required.')
        return
      } catch (refundError) {
        logger.error('[paypal.checkPayPalOrder] Failed to refund payment after finalisation failure', refundError)
        res.status(500).send('Booking finalisation failed. Payment refund requires support review.')
        return
      }
    }
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
