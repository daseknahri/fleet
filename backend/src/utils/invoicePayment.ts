import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Invoice from '../models/Invoice'
import RentalPayment from '../models/RentalPayment'
import { currencyExponent, toMinorUnits } from './paymentAmount'
import { findActiveInvoice } from './invoiceCreation'
import { approvalRequiredFor } from './approvalPolicy'

const CHARGE_PURPOSES = [
  bookcarsTypes.RentalPaymentPurpose.Charge,
  bookcarsTypes.RentalPaymentPurpose.ChargeCash,
]

/**
 * R24 (gap-hunt #7) - claim this issued invoice's charge legs.
 *
 * The invoice total includes approved charges, so the posted
 * Charge/ChargeCash legs (kept-deposit reclassification + cash
 * paid toward a charge) are paid legs of the invoice - but only
 * the invoice they belong to. Recompute used to count every such
 * leg of the booking whether linked or not, so voiding invoice
 * #1 and issuing #2 counted the same legs as paid again on #2.
 * Now a leg counts only through the invoice's own link set: an
 * issued invoice claims the still-unclaimed legs (never linked
 * to any invoice, live or voided - voiding preserves the claimed
 * ids in `voidedPayments` precisely so a successor cannot
 * silently re-claim them) by stamping them into `payments`.
 * A successor whose operator deliberately wants a predecessor's
 * charge leg back links it by hand (recordPayment), under the
 * invoice approval gate - never by recompute side effect.
 * Returns the freshest invoice document, or null when the
 * invoice stopped being Issued mid-claim (caller retries).
 */
const claimChargeLegs = async (
  invoice: InstanceType<typeof Invoice>,
  session?: mongoose.ClientSession,
) => {
  const linkedIds = new Set((invoice.payments || []).map((id) => id.toString()))
  const candidateQuery = RentalPayment.find({
    booking: invoice.booking,
    purpose: { $in: CHARGE_PURPOSES },
    status: bookcarsTypes.RentalPaymentStatus.Posted,
    _id: { $nin: [...linkedIds].map((id) => new mongoose.Types.ObjectId(id)) },
  }).select('_id currency')
  if (session) {
    candidateQuery.session(session)
  }
  const candidates = (await candidateQuery).filter(
    (item) => (item.currency || invoice.currency).toUpperCase() === invoice.currency.toUpperCase(),
  )
  if (!candidates.length) {
    return invoice
  }
  const candidateIds = candidates.map((item) => item._id)
  const elsewhereQuery = Invoice.find({
    _id: { $ne: invoice._id },
    $or: [
      { payments: { $in: candidateIds } },
      { voidedPayments: { $in: candidateIds } },
    ],
  }).select('payments voidedPayments')
  if (session) {
    elsewhereQuery.session(session)
  }
  const claimedElsewhere = new Set<string>()
  for (const other of await elsewhereQuery) {
    for (const id of [...(other.payments || []), ...(other.voidedPayments || [])]) {
      claimedElsewhere.add(id.toString())
    }
  }
  const claimIds = candidateIds.filter((id) => !claimedElsewhere.has(id.toString()))
  if (!claimIds.length) {
    return invoice
  }
  const claimQuery = Invoice.findOneAndUpdate(
    { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Issued },
    { $addToSet: { payments: { $each: claimIds } } },
    { new: true },
  )
  if (session) {
    claimQuery.session(session)
  }
  return claimQuery
}

/** Recompute an invoice from the posted ledger entries it links. */
export const recomputeInvoicePayment = async (
  invoiceId: mongoose.Types.ObjectId | string,
  session?: mongoose.ClientSession,
) => {
  // R24: concurrent recomputes were read-modify-save with no
  // version guard, so the slower writer could overwrite the
  // fresher paidAmount. The write is now conditional on the
  // loaded __v; a conflict re-reads and recomputes (bounded -
  // the final attempt saves unconditionally on a fresh read
  // rather than failing the caller's money flow).
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const invoiceQuery = Invoice.findById(invoiceId)
    if (session) {
      invoiceQuery.session(session)
    }
    let invoice = await invoiceQuery
    if (!invoice) {
      return null
    }
    if (invoice.status === bookcarsTypes.InvoiceStatus.Issued) {
      const claimed = await claimChargeLegs(invoice, session)
      if (!claimed) {
        // Voided mid-claim: re-read and recompute its cleared state.
        continue
      }
      invoice = claimed
    }

    // Full-SAAS 2026-12-24 (Track A): the invoice total includes
    // approved charges, so linked Charge/ChargeCash legs count as
    // paid too, and the kept-deposit snapshot is a paid leg (money
    // already held, reclassified - never new cash). Rent-only
    // recompute showed a false balance on every damage invoice.
    // R24: linked legs only - an unlinked charge leg belongs to
    // no invoice yet (or to a voided predecessor) and must not
    // count here; claimChargeLegs above stamps the legs that do
    // belong to this issued invoice.
    const linkedIds = new Set((invoice.payments || []).map((id) => id.toString()))
    const paymentQuery = RentalPayment.find({
      _id: { $in: [...linkedIds].map((id) => new mongoose.Types.ObjectId(id)) },
      booking: invoice.booking,
      purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, ...CHARGE_PURPOSES, null] },
      status: bookcarsTypes.RentalPaymentStatus.Posted,
    }).select('amount direction status currency purpose')
    if (session) {
      paymentQuery.session(session)
    }
    const linked = await paymentQuery
    // Kept deposit and Charge credits are the same money (settlement
    // posts Charge legs for the kept amount): count the larger, never both.
    const keptMinor = toMinorUnits(Number(invoice.depositKept || 0), invoice.currency)
    const chargeCreditMinor = linked
      .filter((item) => item.purpose === bookcarsTypes.RentalPaymentPurpose.Charge && item.status === bookcarsTypes.RentalPaymentStatus.Posted && (item.currency || invoice.currency).toUpperCase() === invoice.currency.toUpperCase())
      .reduce((sum, item) => sum + (item.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -1 : 1) * toMinorUnits(item.amount, invoice.currency), 0)
    // A voided invoice keeps no live paid state (void snapshots it
    // into voidedPaidAmount and clears the links): recompute must
    // never resurrect paidAmount from the depositKept snapshot.
    const paidMinor = invoice.status === bookcarsTypes.InvoiceStatus.Voided
      ? 0
      : Math.max(keptMinor, chargeCreditMinor) + linked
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
    // R8-09 - a manual rent refund debit can exceed the linked credits
    // (a refund may settle outside the invoice, or the wrong leg may be
    // linked by hand), so the signed sum can go negative - and the
    // assignment below then threw on Invoice.paidAmount's `min: 0`,
    // which broke the linking endpoint instead of reporting the state.
    // An invoice cannot be paid less than zero: clamp, and the status
    // reads `unpaid` (paidMinor <= 0) exactly as it did for a zero sum.
    // Wave D (R14 #2) - paidAmount is capped at the invoice total: an
    // overpaid invoice record (linked credits above the total) confused
    // reconciliation even though no money moved wrongly. The status
    // below still reads the uncapped sum, so overpaid still reads paid.
    const totalMinor = toMinorUnits(invoice.total, invoice.currency)
    const paidMinorClamped = Math.min(Math.max(0, paidMinor), Math.max(0, totalMinor))
    const paidAmount = Number((paidMinorClamped / (10 ** exponent)).toFixed(exponent))
    const paymentStatus = paidMinorClamped >= totalMinor ? 'paid' : paidMinorClamped > 0 ? 'partial' : 'unpaid'

    const version = (invoice as { __v?: unknown }).__v
    if (attempt < 2 && typeof version === 'number') {
      const updateQuery = Invoice.findOneAndUpdate(
        { _id: invoice._id, __v: version },
        { $set: { paidAmount, paymentStatus }, $inc: { __v: 1 } },
        { new: true },
      )
      if (session) {
        updateQuery.session(session)
      }
      const updated = await updateQuery
      if (updated) {
        return updated
      }
      continue
    }
    invoice.paidAmount = paidAmount
    invoice.paymentStatus = paymentStatus
    await invoice.save(session ? { session } : undefined)
    return invoice
  }
  const finalQuery = Invoice.findById(invoiceId)
  if (session) {
    finalQuery.session(session)
  }
  return finalQuery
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
// R7-04 - the optional session threads the caller's transaction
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
  amount?: number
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
  const paymentId = payment._id.toString()
  if ((invoice.payments || []).some((item) => item.toString() === paymentId)) {
    // Already linked (manually, under whatever gate applied then):
    // refreshing the paid figures creates no new link, so the
    // auto-link gate below does not apply.
    return recomputeInvoicePayment(invoice._id, session)
  }
  // Above the approval threshold the manual link (with its approval
  // gate) still owns the link - auto-link never bypasses it.
  // Wave D ADM-01 residual - the invoice total is in the invoice
  // currency (a quote-converted invoice can be foreign): pass it so a
  // EUR 9,500 invoice cannot auto-link under the 10,000 MAD gate.
  // No stored FX rate on the invoice, so a foreign total fails
  // closed (approvalRequiredFor converts to +Infinity).
  // R24 (gap-hunt #7): the gate reads the PAYMENT amount too - it
  // used to read only the invoice total, so a 50,000 MAD payment
  // auto-linked to a 9,000 MAD invoice with no approval step and
  // the excess vanished behind the paidAmount cap. A caller that
  // cannot state the amount cannot auto-link (fail closed).
  const paymentAmount = Number(payment.amount)
  if (!Number.isFinite(paymentAmount)) {
    return null
  }
  if (approvalRequiredFor(Math.max(invoice.total, Math.abs(paymentAmount)), invoice.currency)) {
    return null
  }
  // R24: session-aware - inside the caller's transaction this must
  // see links written earlier in the same transaction, not only
  // committed state.
  const elsewhereQuery = Invoice.findOne({
    _id: { $ne: invoice._id },
    payments: payment._id,
    status: { $ne: bookcarsTypes.InvoiceStatus.Voided },
  }).select('_id')
  if (session) {
    elsewhereQuery.session(session)
  }
  const linkedElsewhere = await elsewhereQuery
  if (linkedElsewhere) {
    return null
  }
  const linkQuery = Invoice.findOneAndUpdate(
    {
      _id: invoice._id,
      status: bookcarsTypes.InvoiceStatus.Issued,
      payments: { $ne: payment._id },
    },
    { $addToSet: { payments: payment._id } },
    { new: true },
  )
  if (session) {
    linkQuery.session(session)
  }
  const linkedInvoice = await linkQuery
  if (!linkedInvoice) {
    // Raced a void or a duplicate link: only a duplicate link
    // still earns a recompute.
    const recheckQuery = Invoice.findById(invoice._id).select('payments status')
    if (session) {
      recheckQuery.session(session)
    }
    const recheck = await recheckQuery
    if (recheck?.status === bookcarsTypes.InvoiceStatus.Issued
      && (recheck.payments || []).some((item) => item.toString() === paymentId)) {
      return recomputeInvoicePayment(invoice._id, session)
    }
    return null
  }
  return recomputeInvoicePayment(invoice._id, session)
}
