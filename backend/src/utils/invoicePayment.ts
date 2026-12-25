import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Invoice from '../models/Invoice'
import RentalPayment from '../models/RentalPayment'
import { currencyExponent, toMinorUnits } from './paymentAmount'
import { findActiveInvoice } from './invoiceCreation'
import { approvalRequiredFor } from './approvalPolicy'

/** Recompute an invoice from the posted rent ledger entries it links. */
export const recomputeInvoicePayment = async (
  invoiceId: mongoose.Types.ObjectId | string,
  session?: mongoose.ClientSession,
) => {
  const invoiceQuery = Invoice.findById(invoiceId)
  if (session) {
invoiceQuery.session(session)
}
  const invoice = await invoiceQuery
  if (!invoice) {
return null
}

  // Full-SAAS 2026-12-24 (Track A): the invoice total now includes
  // approved charges, so linked Charge/ChargeCash legs count as paid
  // too, and the kept-deposit snapshot is a paid leg (money already
  // held, reclassified — never new cash). Rent-only recompute showed
  // a false balance on every damage invoice.
  const paymentQuery = RentalPayment.find({
    booking: invoice.booking,
    purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentPurpose.Charge, bookcarsTypes.RentalPaymentPurpose.ChargeCash, null] },
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  }).select('amount direction status currency purpose')
  if (session) {
paymentQuery.session(session)
}
  const linkedIds = new Set((invoice.payments || []).map((id) => id.toString()))
  const linked = (await paymentQuery).filter((item) => (
    item.purpose === bookcarsTypes.RentalPaymentPurpose.Charge
    || item.purpose === bookcarsTypes.RentalPaymentPurpose.ChargeCash
    || linkedIds.has(item._id.toString())
  ))
  // Kept deposit and Charge credits are the same money (settlement
  // posts Charge legs for the kept amount): count the larger, never both.
  const keptMinor = toMinorUnits(Number(invoice.depositKept || 0), invoice.currency)
  const chargeCreditMinor = linked
    .filter((item) => item.purpose === bookcarsTypes.RentalPaymentPurpose.Charge && item.status === bookcarsTypes.RentalPaymentStatus.Posted && (item.currency || invoice.currency).toUpperCase() === invoice.currency.toUpperCase())
    .reduce((sum, item) => sum + (item.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -1 : 1) * toMinorUnits(item.amount, invoice.currency), 0)
  const paidMinor = Math.max(keptMinor, chargeCreditMinor) + linked
    .filter((item) => item.purpose !== bookcarsTypes.RentalPaymentPurpose.Charge)
    .reduce((sum, item) => {
    if (item.status !== bookcarsTypes.RentalPaymentStatus.Posted) {
return sum
}
    if ((item.currency || invoice.currency).toUpperCase() !== invoice.currency.toUpperCase()) {
return sum
}
    const value = toMinorUnits(item.amount, invoice.currency)
    return item.direction === bookcarsTypes.RentalPaymentDirection.Debit ? sum - value : sum + value
  }, 0)
  const exponent = currencyExponent(invoice.currency)
  // R8-09 — a manual rent refund debit can exceed the linked credits
  // (a refund may settle outside the invoice, or the wrong leg may be
  // linked by hand), so the signed sum can go negative — and the
  // assignment below then threw on Invoice.paidAmount's `min: 0`,
  // which broke the linking endpoint instead of reporting the state.
  // An invoice cannot be paid less than zero: clamp, and the status
  // reads `unpaid` (paidMinor <= 0) exactly as it did for a zero sum.
  // Wave D (R14 #2) — paidAmount is capped at the invoice total: an
  // overpaid invoice record (linked credits above the total) confused
  // reconciliation even though no money moved wrongly. The status
  // below still reads the uncapped sum, so overpaid still reads paid.
  const totalMinor = toMinorUnits(invoice.total, invoice.currency)
  const paidMinorClamped = Math.min(Math.max(0, paidMinor), Math.max(0, totalMinor))
  invoice.paidAmount = Number((paidMinorClamped / (10 ** exponent)).toFixed(exponent))
  invoice.paymentStatus = paidMinorClamped >= totalMinor ? 'paid' : paidMinorClamped > 0 ? 'partial' : 'unpaid'
  await invoice.save(session ? { session } : undefined)
  return invoice
}
/**
 * GA5 - a posted rent payment belongs on the booking's issued invoice.
 *
 * Root cause of the paidAmount-0 gap: recomputeInvoicePayment only sums
 * the payments listed in invoice.payments, and the ONLY writer of that
 * list was the manual invoice recordPayment endpoint - a rent payment
 * posted through the ledger (Payments page, provider checkout) never
 * linked, so the invoice stayed "unpaid" while the booking went Paid.
 *
 * Guards mirror recordPayment (invoiceController.ts) and stay
 * conservative: only a Posted, rent-purpose, same-currency payment;
 * only the booking's active Issued invoice; never above the approval
 * threshold (those links stay manual, under the approval gate);
 * never linked to another live invoice. Best-effort by design: the
 * caller logs a failure and the ledger posting already succeeded.
 */
// R7-04 — the optional session threads the caller's transaction
// through the link (ledger.postWithinSession): without it the
// recompute below reads committed data only, so a payment posted
// inside the transaction is invisible and the invoice's paidAmount
// computes as 0. Callers outside a transaction pass nothing.
export const linkPostedRentPaymentToInvoice = async (payment: {
  _id: mongoose.Types.ObjectId | string
  booking: mongoose.Types.ObjectId | string
  supplier: mongoose.Types.ObjectId | string
  purpose?: bookcarsTypes.RentalPaymentPurpose | null
  status?: string
  currency?: string
}, session?: mongoose.ClientSession) => {
  if (payment.status !== bookcarsTypes.RentalPaymentStatus.Posted) {
    return null
  }
  if (payment.purpose && payment.purpose !== bookcarsTypes.RentalPaymentPurpose.Rent) {
    return null
  }
  const invoice = await findActiveInvoice(payment.booking, payment.supplier, session)
  if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Issued) {
    return null
  }
  if ((payment.currency || '').toUpperCase() !== (invoice.currency || '').toUpperCase()) {
    return null
  }
  // Above the approval threshold the manual link (with its approval
  // gate) still owns the link - auto-link never bypasses it.
  // Wave D ADM-01 residual — the invoice total is in the invoice
  // currency (a quote-converted invoice can be foreign): pass it so a
  // EUR 9,500 invoice cannot auto-link under the 10,000 MAD gate.
  // No stored FX rate on the invoice, so a foreign total fails
  // closed (approvalRequiredFor converts to +Infinity).
  if (approvalRequiredFor(invoice.total, invoice.currency)) {
    return null
  }
  const paymentId = payment._id.toString()
  if ((invoice.payments || []).some((item) => item.toString() === paymentId)) {
    return recomputeInvoicePayment(invoice._id, session)
  }
  const linkedElsewhere = await Invoice.findOne({ _id: { $ne: invoice._id }, payments: payment._id, status: { $ne: bookcarsTypes.InvoiceStatus.Voided } }).select('_id')
  if (linkedElsewhere) {
    return null
  }
  invoice.payments = [...(invoice.payments || []), payment._id as mongoose.Types.ObjectId]
  await invoice.save(session ? { session } : undefined)
  return recomputeInvoicePayment(invoice._id, session)
}