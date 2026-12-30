import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import { sendApiError, tForRequest } from '../utils/apiError'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import User from '../models/User'
import Invoice from '../models/Invoice'
import RentalPayment from '../models/RentalPayment'
import Counter from '../models/Counter'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { linkPostedRentPaymentToInvoice, recomputeInvoicePayment } from '../utils/invoicePayment'
import { APPROVAL_CURRENCY, approvalRequiredFor, findLatestApproval, produceApprovalRequest } from '../utils/approvalProducer'
import { renderInvoicePdf } from '../utils/invoicePdf'
import { emailDriver } from '../utils/driverEmail'
import { createInvoiceForBooking, InvoiceCreationError } from '../utils/invoiceCreation'
import { voidInvoiceSet } from '../utils/invoiceVoid'
import { DEFAULT_PAGE_SIZE, parsePagination, pagedResponse, paginationSkip } from '../utils/pagination'
import ContractCharge from '../models/ContractCharge'
import { buildInvoiceLines } from '../utils/invoiceLines'
import { formatInvoiceNumber, unnumberedInvoiceFilter } from '../utils/invoiceNumber'
import { invoicePdfTrashedNotice, invoiceReceivedTruth } from '../utils/moneyTruth'
import { resolvePrintSettings } from '../utils/printSettings'

// R15 (P2-3) — an admin agency selector is honoured: with a
// selector the scope is that agency only; without one (platform
// route or single-resource call) admin scope stays platform-wide
// and the resource access is audit-logged by the handler.
const scope = (req: Request): Record<string, unknown> => {
  const selected = agencySupplierId(req)
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return selected ? { supplier: selected } : {}
  }
  return { supplier: selected || '000000000000000000000000' }
}
// GH-29 - posted rent that exists for the contract but is NOT linked to
// this invoice (above-threshold: the auto-link guard refused it and the
// manual link is still pending). Computed, never stored: the link state
// is the source of truth and this figure follows it.
const heldRentFor = async (invoice: env.Invoice): Promise<number> => {
  const linkedIds = new Set((invoice.payments || []).map((item) => item.toString()))
  const held = await RentalPayment.find({
    booking: invoice.booking,
    purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, null] },
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  }).select('amount direction').lean()
  return held
    .filter((payment) => !linkedIds.has(payment._id.toString()))
    // R8-30 — net the unlinked debits in (signed sum, same R3-08 rule
    // the journal unlinked totals use): an unlinked rent refund reduces
    // the held rent instead of being ignored. A legacy row without a
    // stored direction counts as credit, as before.
    .reduce((sum, payment) => sum + (payment.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -1 : 1) * Number(payment.amount || 0), 0)
}

// B NEW-B02 (W4b) — the payments behind heldRentAmount, each with the
// reason it is not linked to this invoice, so the 'Rent held' line can
// explain itself instead of showing an unexplained figure. The amount
// is signed (a debit nets against the held rent, same rule as
// heldRentFor) so the rows sum to heldRentAmount.
// R13-ADM-01 — the threshold is MAD: convert the invoice total at the
// booking snapshot's stored rate (invoices carry no rate of their own).
// A MAD invoice needs no lookup; a non-MAD invoice with no usable rate
// fails closed inside approvalRequiredFor.
const invoiceTotalNeedsApproval = async (invoice: env.Invoice): Promise<boolean> => {
  const currency = String(invoice.currency || '').toUpperCase()
  if (currency === APPROVAL_CURRENCY) {
    return approvalRequiredFor(invoice.total, currency)
  }
  const booking = await Booking.findById(invoice.booking).select('financialSnapshot.fxRate').lean()
  return approvalRequiredFor(invoice.total, currency, booking?.financialSnapshot?.fxRate)
}

const heldRentDetailsFor = async (invoice: env.Invoice): Promise<bookcarsTypes.HeldRentPayment[]> => {
  const linkedIds = new Set((invoice.payments || []).map((item) => item.toString()))
  const held = await RentalPayment.find({
    booking: invoice.booking,
    purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, null] },
    status: bookcarsTypes.RentalPaymentStatus.Posted,
  }).select('amount direction date method').lean()
  const rows = held.filter((payment) => !linkedIds.has(payment._id.toString()))
  if (rows.length === 0) {
    return []
  }
  // Where did each payment go instead? Another invoice may already
  // hold it. R15-B14 made a second active invoice for the same
  // (booking, supplier) impossible, so the lookup is by payment id
  // across the supplier's invoices (same shape as the auto-link
  // guard in invoicePayment.ts), not same-booking siblings only.
  const siblings = await Invoice.find({
    supplier: invoice.supplier,
    _id: { $ne: invoice._id },
    payments: { $in: rows.map((payment) => payment._id) },
  }).select('number payments status').lean()
  const linkedElsewhere = new Map<string, string>()
  for (const sibling of siblings) {
    for (const paymentId of sibling.payments || []) {
      linkedElsewhere.set(paymentId.toString(), sibling.number || sibling._id.toString())
    }
  }
  const hasIssued = invoice.status === bookcarsTypes.InvoiceStatus.Issued
    || siblings.some((sibling) => sibling.status === bookcarsTypes.InvoiceStatus.Issued)
    || !!(await Invoice.exists({
      booking: invoice.booking,
      _id: { $ne: invoice._id },
      status: bookcarsTypes.InvoiceStatus.Issued,
    }))
  // The auto-link guard (invoicePayment.ts) refuses when the invoice
  // total needs approval — that is the above-threshold reason.
  const thresholdBlocked = await invoiceTotalNeedsApproval(invoice)
  return rows.map((payment) => {
    const linkedInvoice = linkedElsewhere.get(payment._id.toString())
    const reason: bookcarsTypes.HeldRentReason = linkedInvoice
      ? 'linkedElsewhere'
      : !hasIssued
        ? 'noIssuedInvoice'
        : thresholdBlocked
          ? 'aboveThreshold'
          : 'unlinked'
    return {
      id: payment._id.toString(),
      amount: (payment.direction === bookcarsTypes.RentalPaymentDirection.Debit ? -1 : 1) * Number(payment.amount || 0),
      direction: payment.direction,
      date: payment.date ? new Date(payment.date).toISOString() : '',
      method: payment.method,
      reason,
      ...(linkedInvoice ? { linkedInvoice } : {}),
    }
  })
}

const populate = [{ path: 'booking', populate: [{ path: 'driver', select: 'fullName email phone language' }, { path: 'car', select: 'name licensePlate' }] }, { path: 'supplier', select: 'fullName ice registreCommerce identifiantFiscal patente rib fiscalAddress city' }]

// OpFix25 A gap 2 — every invoice row carries its received truth:
// linked money (stored paidAmount), unlinked posted rent on the
// booking, their total, and the payment state derived from that
// total. A paid booking's draft invoice can no longer read
// Draft / Unpaid / Received 0.
const withReceivedTruth = async (item: env.Invoice) => {
  const heldRentAmount = await heldRentFor(item)
  const truth = invoiceReceivedTruth({
    total: item.total,
    paidAmount: item.paidAmount,
    heldRentAmount,
    status: item.status,
  })
  return {
    ...(item as unknown as { toJSON: () => Record<string, unknown> }).toJSON(),
    heldRentAmount,
    heldRentPayments: await heldRentDetailsFor(item),
    linkedReceivedAmount: truth.linkedReceivedAmount,
    unlinkedReceivedAmount: truth.unlinkedReceivedAmount,
    totalReceivedOnBooking: truth.totalReceivedOnBooking,
    derivedPaymentStatus: truth.derivedPaymentStatus,
    receivedNotLinked: truth.receivedNotLinked,
  }
}

export const list = async (req: Request, res: Response) => {
  try {
    // F6 / W3 X-1 — server-side pagination + status filter.
    // R31 (gap-hunt #5): always one bounded page; no page/size
    // defaults to page 1 x DEFAULT_PAGE_SIZE, total pinned. The
    // received-truth enrichment runs on the page only, never the
    // whole invoice book.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const filter: Record<string, unknown> = { ...scope(req) }
    // OpFix25 A gap 1: invoices of trashed bookings leave the list
    // (and its count/pagination) with their booking; restoring the
    // booking brings the invoice back. Orphan invoices (booking
    // hard-deleted) stay visible — they need fiscal close-out.
    const trashedBookingIds = (await Booking.find({
      ...(filter.supplier ? { supplier: filter.supplier as string } : {}),
      deletedAt: { $ne: null },
    }).select('_id').lean()).map((b) => b._id)
    if (trashedBookingIds.length > 0) {
      filter.booking = { $nin: trashedBookingIds }
    }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!Object.values(bookcarsTypes.InvoiceStatus).includes(req.query.status as bookcarsTypes.InvoiceStatus)) {
        res.status(400).send('Invalid invoice status filter')
        return
      }
      filter.status = req.query.status
    }
    const total = await Invoice.countDocuments(filter)
    const invoices = await Invoice.find(filter).sort({ createdAt: -1, _id: -1 }).skip(paginationSkip(pagination)).limit(pagination.size).populate(populate)
    const rows = await Promise.all(invoices.map((item) => withReceivedTruth(item as unknown as env.Invoice)))
    res.json(pagedResponse(rows, total, pagination))
} catch (err) {
 logger.error('[invoice.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const bookingId = req.body?.booking
    if (!user || !mongoose.isValidObjectId(bookingId)) {
 res.status(400).send('Invalid invoice'); return
}
    // Form-error sweep 23 Dec: the admin UI sends only the booking;
    // demanding body.supplier made admin invoice-create always 400.
    // The booking's own agency scopes it (explicit selector, when
    // sent, must still match — the findOne below enforces it).
    let supplierId = user.type === bookcarsTypes.UserType.Admin ? req.body?.supplier : agencySupplierId(req)
    if (!mongoose.isValidObjectId(supplierId)) {
      if (user.type !== bookcarsTypes.UserType.Admin) {
 res.status(400).send('Invalid invoice'); return
}
      const owner = await Booking.findById(bookingId).select('supplier').lean()
      supplierId = owner?.supplier?.toString()
      if (!mongoose.isValidObjectId(supplierId)) {
 res.status(404).send('Contract not found'); return
}
      await logAdminResourceAccess(req, supplierId, 'invoice:create')
    }
    const booking = await Booking.findOne({ _id: bookingId, supplier: supplierId }).select('_id supplier price financialSnapshot status deletedAt')
    if (!booking || [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled].includes(booking.status)) {
 res.status(404).send('Contract not found'); return
}
    // GA-PAR-22: no invoice may be created for a trashed booking.
    if (booking.deletedAt) {
 res.status(409).send('TRASHED: This booking is trashed and cannot be modified. Restore it first.'); return
}
    // GA-PAR-05: creation itself lives in the shared util
    // (utils/invoiceCreation) so the manual endpoint, the booking
    // auto-draft hook and quote conversion share ONE path — the PAR-01
    // tax behaviour and the one-active guard exist exactly once. The
    // explicit-tax detection below is the original controller semantics:
    // an own-property taxAmount on the body is the manual override.
    const hasExplicitTax = !!req.body
      && Object.prototype.hasOwnProperty.call(req.body, 'taxAmount')
      && req.body.taxAmount !== undefined
      && req.body.taxAmount !== null
      && req.body.taxAmount !== ''
    let invoice
    try {
      invoice = await createInvoiceForBooking(
        { _id: booking._id, supplier: booking.supplier, price: booking.price, financialSnapshot: booking.financialSnapshot, status: booking.status },
        hasExplicitTax ? { taxAmount: req.body.taxAmount } : {},
      )
    } catch (creationErr) {
      if (creationErr instanceof InvoiceCreationError && creationErr.code === 'ACTIVE_INVOICE_EXISTS') {
 res.status(409).send('An active invoice already exists for this contract'); return
}
      if (creationErr instanceof InvoiceCreationError && creationErr.code === 'INVALID_TAX') {
 res.status(400).send('Invalid tax amount'); return
}
      throw creationErr
    }
    await invoice.populate(populate)
    res.status(201).json(await withReceivedTruth(invoice as unknown as env.Invoice))
  } catch (err) {
 logger.error('[invoice.create]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const issue = async (req: Request, res: Response) => {
  try {
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice) {
 res.sendStatus(404); return 
}
    if (invoice.status !== bookcarsTypes.InvoiceStatus.Draft) {
 res.status(409).send('Only draft invoices can be issued'); return 
}
    // GA-PAR-22: a draft invoice on a trashed booking cannot be
    // issued — restore the booking first. (Void stays allowed: it is
    // fiscal close-out, not contract advancement — except for a Void
    // booking that never carried a payment, R8-41 below.)
    const invoiceBooking = await Booking.findById(invoice.booking).select('_id deletedAt status paymentIntentId paypalOrderId price from to financialSnapshot depositSettlement driver').lean()
    if (invoiceBooking?.deletedAt) {
 res.status(409).send('TRASHED: This booking is trashed and cannot be modified. Restore it first.'); return 
}
    // R9-04 (D-R9-01) — a Draft invoice whose booking no longer
    // exists is an orphan: every R8-41 guard above is null-safe and
    // skips a missing booking entirely, so one ordinary click would
    // number and bill a rental that does not exist. Refuse before
    // anything is claimed or counted.
    if (!invoiceBooking) {
 res.status(409).send('BOOKING_NOT_FOUND: This invoice belongs to a booking that no longer exists and cannot be issued.'); return 
}
    // R9-04 — a Draft invoice on a Cancelled booking bills a rental
    // that was cancelled (live: 8 such Drafts, incl. fully-refunded
    // rentals at full price). Same refusal as the Void check above.
    if (invoiceBooking.status === bookcarsTypes.BookingStatus.Cancelled) {
 res.status(409).send('CANCELLED_INVOICE: This invoice belongs to a cancelled booking and cannot be issued.'); return 
}
    // R8-41 (D8) — a Draft invoice on a Void booking that never
    // carried a payment is an abandoned hold, not a fiscal close-out:
    // issuing it would number and bill a rental that never happened.
    // A Void booking that DID carry money keeps the close-out
    // allowance above. "Never carried a payment" means no ledger row
    // and no provider reference on the booking.
    const paymentCount = await RentalPayment.countDocuments({ booking: invoice.booking })
    if (invoiceBooking?.status === bookcarsTypes.BookingStatus.Void
      && !invoiceBooking.paymentIntentId && !invoiceBooking.paypalOrderId
      && paymentCount === 0) {
 res.status(409).send('VOID_UNPAID_INVOICE: This invoice belongs to a void booking that never carried a payment and cannot be issued.'); return 
}
    // R9-04 — a booking whose money all came back (payments exist,
    // none Posted) has nothing kept to bill: issuing its Draft would
    // number a full-price invoice for a fully-refunded rental. A
    // booking that never carried a payment at all (pay-later, draft
    // issued before payment) is untouched by this check.
    if (paymentCount > 0
      && (await RentalPayment.countDocuments({ booking: invoice.booking, status: bookcarsTypes.RentalPaymentStatus.Posted })) === 0) {
 res.status(409).send('FULLY_REFUNDED_INVOICE: This invoice belongs to a booking whose payments were all reversed or refunded and cannot be issued.'); return 
}
    // Full-SAAS 2026-12-24 (Track A): issue-time invoice truth. A draft
    // created at booking time only knew the rent; approved charges and
    // the kept deposit must be on the paper or client and screen
    // disagree. Quote-converted invoices keep quote totals verbatim.
    // Tax: explicit override preserved; a snapshotted rate recomputes
    // on the new subtotal; VAT-off stays 0 (HT/TTC ruling untouched).
    let invoiceTruth: Record<string, unknown> = {}
    if (!invoice.sourceQuote && invoiceBooking) {
      // Full-proc B: issuing while charges are still Pending would
      // print paper that omits them; once decided they can never
      // join this invoice (one active invoice per contract).
      const pendingCharges = await ContractCharge.countDocuments({
        booking: invoice.booking,
        status: bookcarsTypes.ApprovalDecision.Pending,
      })
      if (pendingCharges > 0) {
        res.status(409).send(`INVOICE_PENDING_CHARGES: ${pendingCharges} charge(s) on this contract are still pending a decision. Approve or reject them first, then issue — the invoice must carry every approved charge.`)
        return
      }
      const approvedAll = await ContractCharge.find({
        booking: invoice.booking,
        status: bookcarsTypes.ApprovalDecision.Approved,
      }).select('_id type reason amount currency').lean()
      // Autopilot 2026-12-25: approved charges in another currency were
      // silently dropped from the issued invoice. Refuse plainly so the
      // operator settles/converts them first; paper must equal screen.
      if (approvedAll.some((c) => (c.currency || invoice.currency).toUpperCase() !== invoice.currency.toUpperCase())) {
        res.status(409).send('INVOICE_CHARGE_CURRENCY: Approved charges exist in another currency and cannot be silently left off this invoice. Settle or convert them first.')
        return
      }
      const approved = approvedAll
      const truth = buildInvoiceLines({
        rentalTotal: Number(invoiceBooking.financialSnapshot?.rentalTotal || invoiceBooking.price || 0),
        pricingLines: (invoiceBooking as { pricingBreakdown?: Array<{ kind: string, label: string, amount: number }> }).pricingBreakdown,
        approvedCharges: approved.map((c) => ({ id: c._id.toString(), type: c.type, reason: c.reason, amount: c.amount })),
        depositKept: invoiceBooking.depositSettlement?.keptAmount,
        depositReturned: invoiceBooking.depositSettlement?.returnedAmount,
        rentalFrom: invoiceBooking.from,
        rentalTo: invoiceBooking.to,
      })
      invoice.lines = truth.lines
      invoice.rentalPeriod = truth.rentalPeriod
      invoice.depositKept = truth.depositKept
      invoice.depositReturned = truth.depositReturned
      invoice.subtotal = truth.subtotal
      if (!invoice.taxOverride && typeof invoice.taxRate === 'number' && Number.isFinite(invoice.taxRate)) {
        // Full-proc B: VAT applies to the rent (the receivable's
        // rentalTotalInclVat), not to approved charges — taxing the
        // grown subtotal charged VAT twice on damage/late fees and
        // the paper exceeded the contract due.
        invoice.taxAmount = Number((truth.rentalTotal * (invoice.taxRate / 100)).toFixed(2))
      }
      invoice.total = Number((invoice.subtotal + invoice.taxAmount).toFixed(2))
      // R8 (2026-12-29): do NOT save here. The pre-claim save raced a
      // concurrent issue of the same Draft (both saves on the same
      // __v, loser VersionError -> 500, financeF7 R8-39). The truth
      // fields ride the atomic claim $set below instead, so exactly
      // one caller persists them and the loser 409s untouched.
      invoiceTruth = {
        lines: invoice.lines,
        rentalPeriod: invoice.rentalPeriod,
        depositKept: invoice.depositKept,
        depositReturned: invoice.depositReturned,
        subtotal: invoice.subtotal,
        taxAmount: invoice.taxAmount,
        total: invoice.total,
      }
    }
    // M7 (Wave 1.4) — the approval request is produced BEFORE the invoice
    // is marked Issued: an above-threshold invoice must never exist
    // without its gate record. A producer failure fails the issue, so
    // the invoice stays Draft (the counter is not consumed either).
    // R13-ADM-01 — the total converts at the booking snapshot's stored
    // rate (invoices carry no rate of their own); no rate fails closed.
    if (approvalRequiredFor(invoice.total, invoice.currency, invoiceBooking?.financialSnapshot?.fxRate)) {
      try {
        await produceApprovalRequest({
          supplier: invoice.supplier,
          subjectType: 'invoice',
          subject: invoice._id.toString(),
          amount: invoice.total,
          currency: invoice.currency,
          requestedBy: req.user?._id,
          reasonCode: 'invoice-issued',
          reasonParams: { amount: invoice.total, currency: invoice.currency },
          reason: `Invoice ${invoice._id.toString()} issued`,
        })
      } catch (producerErr) {
        logger.error('[invoice.issue] approval producer failed; invoice not issued', producerErr)
        res.status(409).send('Invoice approval request could not be created; the invoice was not issued')
        return
      }
    }
    // R8-39 — the number assignment must be atomic: the old code
    // incremented the counter and then saved, so a concurrent double
    // issue consumed two numbers and the second save overwrote the
    // first's number (one number lost), and a save failure after the
    // increment left a gap in the fiscal sequence. Claim the invoice
    // first with a single conditional Draft -> Issued update (the
    // loser gets null and 409s without consuming a number), then
    // increment the counter, then set the number with a second
    // conditional update. If anything after the claim fails, the claim
    // is rolled back to Draft and a consumed counter value is
    // returned, so a failed issue leaves neither a numberless Issued
    // invoice nor a silent gap. (A transaction around counter + save
    // would not help on its own: the Draft check above happens before
    // it, so two concurrent calls could still both pass it.)
    // GH-25 - snapshot the agency's fiscal identity at issue time, from the
    // supplier record. Later profile edits must not rewrite an issued
    // invoice's fiscal identity.
    const fiscalSupplier = await User.findById(invoice.supplier)
      .select('ice registreCommerce identifiantFiscal patente rib fiscalAddress city').lean()
    const fiscalIdentity = fiscalSupplier ? {
      ice: fiscalSupplier.ice || undefined,
      registreCommerce: fiscalSupplier.registreCommerce || undefined,
      identifiantFiscal: fiscalSupplier.identifiantFiscal || undefined,
      patente: fiscalSupplier.patente || undefined,
      rib: fiscalSupplier.rib || undefined,
      fiscalAddress: fiscalSupplier.fiscalAddress || undefined,
      city: fiscalSupplier.city || undefined,
    } : undefined
    // Car-Pro R2 (P1.6) - snapshot the client identity at issue time,
    // frozen with the fiscal identity in the same atomic claim: a
    // later client edit (company name / ICE) must not rewrite the
    // issued invoice. Absent values stay absent.
    const issueDriver = invoiceBooking?.driver
      ? await User.findById(invoiceBooking.driver).select('fullName companyName companyIce cinNumber').lean()
      : null
    const clientSnapshot = issueDriver ? {
      name: issueDriver.fullName || undefined,
      companyName: issueDriver.companyName || undefined,
      companyIce: issueDriver.companyIce || undefined,
      cinNumber: issueDriver.cinNumber || undefined,
    } : undefined
    const year = new Date().getFullYear()
    const issuedAt = new Date()
    const issuedBy = req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined
    let counterValue: number | undefined
    try {
      const claimed = await Invoice.findOneAndUpdate(
        { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Draft },
        { $set: { ...invoiceTruth, status: bookcarsTypes.InvoiceStatus.Issued, issuedAt, ...(issuedBy ? { issuedBy } : {}), ...(fiscalIdentity ? { fiscalIdentity } : {}), ...(clientSnapshot ? { clientSnapshot } : {}) } },
        { new: true },
      )
      if (!claimed) {
        res.status(409).send('Only draft invoices can be issued')
        return
      }
      const counter = await Counter.findOneAndUpdate(
        { supplier: invoice.supplier, name: 'invoice', year },
        { $inc: { value: 1 }, $setOnInsert: { supplier: invoice.supplier, name: 'invoice', year } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      counterValue = counter.value
      const numbered = await Invoice.findOneAndUpdate(
        // OpFix27 D: absent/null/blank all mean unnumbered — a
        // number:null draft must still number (and roll back).
        { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Issued, ...unnumberedInvoiceFilter },
        { $set: { number: formatInvoiceNumber(env.DOCUMENT_PREFIX, year, counter.value) } },
        { new: true },
      )
      if (!numbered) {
        throw new Error('Invoice number could not be assigned')
      }
      invoice.number = numbered.number
      invoice.status = numbered.status
      invoice.issuedAt = numbered.issuedAt
      invoice.issuedBy = numbered.issuedBy
      invoice.fiscalIdentity = numbered.fiscalIdentity
      invoice.clientSnapshot = numbered.clientSnapshot
    } catch (claimErr) {
      // Best-effort rollback: the invoice goes back to Draft and a
      // consumed counter value is returned, so a failed issue leaves
      // neither a numberless Issued invoice nor a gap. The counter is
      // only decremented when its value is still the one this call
      // consumed — a later issue must never lose its number to a
      // rollback. A rollback failure is logged, never masks the
      // original error.
      try {
        if (counterValue !== undefined) {
          await Counter.findOneAndUpdate(
            { supplier: invoice.supplier, name: 'invoice', year, value: counterValue },
            { $inc: { value: -1 } },
          )
        }
        await Invoice.findOneAndUpdate(
          { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Issued, ...unnumberedInvoiceFilter },
          { $set: { status: bookcarsTypes.InvoiceStatus.Draft }, $unset: { issuedAt: '', issuedBy: '', fiscalIdentity: '', clientSnapshot: '' } },
        )
      } catch (rollbackErr) {
        logger.error('[invoice.issue] Failed to roll back a failed issue', rollbackErr)
      }
      throw claimErr
    }
    // GA5 - rent posted while the invoice was still Draft never had a
    // link target; at issue time the posted rent joins the invoice, so
    // paidAmount reflects money already in. Below-threshold only (the
    // helper's own guard); above-threshold stays manual with approval.
    try {
      const postedRent = await RentalPayment.find({ booking: invoice.booking, purpose: { $in: [bookcarsTypes.RentalPaymentPurpose.Rent, null] }, status: bookcarsTypes.RentalPaymentStatus.Posted })
      for (const payment of postedRent) {
        await linkPostedRentPaymentToInvoice(payment)
      }
    } catch (linkErr) {
      logger.error('[invoice.issue] Issued invoice could not link pre-issue rent payments', linkErr)
    }
    // R24 (gap-hunt #7): claim + count this invoice's charge legs
    // at issue even when no rent payment triggered a recompute, so
    // the issue response already carries the true paidAmount.
    try {
      await recomputeInvoicePayment(invoice._id)
    } catch (recomputeErr) {
      logger.error('[invoice.issue] Issued invoice could not recompute paid amount', recomputeErr)
    }
    // GH-28 — the link loop above saves a different in-memory copy of the
    // invoice (invoicePayment.ts loads it via findActiveInvoice), so this
    // object still carries the pre-link paidAmount. Re-read before responding;
    // the manager must see the linked figure in the issue response itself.
    const fresh = await Invoice.findById(invoice._id)
    if (!fresh) {
      res.status(404).send('Invoice not found')
      return
    }
    await fresh.populate(populate)
    // R10-C04 — the issued invoice goes to the driver by email
    // with the PDF attached. Best-effort (emailDriver never
    // throws): the issue itself is already recorded. PDF inputs
    // mirror sendInvoicePdf below (supplier merged with the
    // fiscalIdentity snapshot, booking populated driver/car).
    try {
      const [emailSupplier, emailBooking] = await Promise.all([
        User.findById(fresh.supplier)
          .select('fullName email phone ice registreCommerce identifiantFiscal patente rib fiscalAddress city printSettings language')
          .lean(),
        Booking.findById(fresh.booking)
          .populate([
            { path: 'driver', select: 'fullName email phone cinNumber companyName companyIce' },
            { path: 'car', select: 'name licensePlate' },
          ])
          .lean(),
      ])
      const freshObj = fresh.toObject()
      const pdfBuffer = await renderInvoicePdf({
        invoice: freshObj,
        supplier: { ...(emailSupplier as object | null || {}), ...(freshObj.fiscalIdentity || {}) } as never,
        booking: emailBooking as never,
        clientCompanyName: freshObj.clientSnapshot?.companyName,
        clientCompanyIce: freshObj.clientSnapshot?.companyIce,
        printSettings: resolvePrintSettings((emailSupplier as { printSettings?: never } | null)?.printSettings),
        trashedNotice: invoicePdfTrashedNotice(
          (emailBooking as unknown as { deletedAt?: Date | string | null } | null)?.deletedAt,
        ),
      })
      const emailBookingObj = emailBooking as unknown as { reference?: string, car?: { name?: string } } | null
      await emailDriver({
        bookingId: invoice.booking,
        templateKey: 'invoice.issued',
        vars: {
          number: fresh.number || fresh._id.toString(),
          reference: emailBookingObj?.reference || '',
          car: emailBookingObj?.car?.name || '',
          total: Number(fresh.total || 0),
          currency: (fresh.currency || 'MAD').toUpperCase(),
        },
        pdf: { filename: `invoice-${fresh.number || fresh._id}.pdf`, content: pdfBuffer },
      })
    } catch (emailErr) {
      logger.error('[invoice.issue] Issued-invoice email failed', emailErr)
    }
    res.json({ ...fresh.toJSON(), heldRentAmount: await heldRentFor(fresh), heldRentPayments: await heldRentDetailsFor(fresh) })
  } catch (err) {
 logger.error('[invoice.issue]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const voidInvoice = async (req: Request, res: Response) => {
  try {
    const reason = String(req.body?.reason || '').trim()
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Issued || reason.length < 3 || reason.length > 1000) {
 res.status(400).send('Invalid invoice void'); return 
}
    // R18 — voiding an invoice at/above the approval threshold needs
    // its own approved 'invoice-void' request (an issue approval does
    // not authorise a void). Foreign currency fails closed via
    // approvalRequiredFor unless a rate is known.
    const voidBooking = await Booking.findById(invoice.booking).select('financialSnapshot.fxRate').lean()
    if (approvalRequiredFor(invoice.total, invoice.currency, voidBooking?.financialSnapshot?.fxRate)) {
      const voidGate = await findLatestApproval(invoice.supplier, 'invoice-void', invoice._id.toString())
      if (!voidGate || voidGate.status !== bookcarsTypes.ApprovalDecision.Approved || (voidGate.amount || 0) < invoice.total) {
        if (!voidGate || voidGate.status === bookcarsTypes.ApprovalDecision.Rejected
          || (voidGate.status === bookcarsTypes.ApprovalDecision.Approved && (voidGate.amount || 0) < invoice.total)) {
          await produceApprovalRequest({
            supplier: invoice.supplier,
            subjectType: 'invoice-void',
            subject: invoice._id.toString(),
            amount: invoice.total,
            currency: invoice.currency,
            requestedBy: req.user?._id,
            reasonCode: 'invoice-void',
            reasonParams: { number: invoice.number || '', amount: invoice.total, currency: invoice.currency, note: reason },
            reason: `Void invoice ${invoice.number || invoice._id.toString()}: total ${invoice.total} ${invoice.currency} — ${reason}`,
          })
        }
        res.status(409).send(voidGate?.status === bookcarsTypes.ApprovalDecision.Rejected
          ? 'INVOICE_VOID_APPROVAL_REJECTED: Voiding this invoice was rejected in approvals.'
          : `INVOICE_VOID_APPROVAL_REQUIRED: Voiding an invoice of ${invoice.total} ${invoice.currency} needs an approved invoice-void request first; one has been opened in /approbations.`)
        return
      }
    }
    // F7 / W3 B-2 — a voided invoice keeps no stale paid status: the
    // paid state is snapshotted first (voidedPaidAmount /
    // voidedPaymentStatus), then cleared — paidAmount back to 0,
    // paymentStatus back to unpaid, payment links removed.
    // R18 — atomic conditional update: only an invoice still Issued
    // with the same paidAmount/payments snapshot can void, so a racing
    // payment link/unlink cannot resurrect links on a voided invoice.
    const voided = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        status: bookcarsTypes.InvoiceStatus.Issued,
        paidAmount: invoice.paidAmount,
        payments: invoice.payments,
      },
      {
        // R26: the shared void snapshot (voidedPayments provenance
        // included) - one builder for every void path.
        $set: voidInvoiceSet(invoice, { by: req.user?._id, reason }),
      },
      { new: true },
    )
    if (!voided) {
      res.status(409).send('INVOICE_VOID_CONFLICT: This invoice changed while voiding (a payment was linked or unlinked). Reload and retry.')
      return
    }
    res.json(voided)
  } catch (err) {
 logger.error('[invoice.void]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

/**
 * R9-04 — void a DRAFT invoice (D-R9-04 cleanup path for the 16 live
 * orphan / Cancelled-booking Drafts, and the route the sweeper's
 * voidDraftInvoicesForBooking mirrors). A Draft has no number and no
 * fiscal effect yet, so voiding it is data hygiene, not a fiscal act:
 * it is stamped like voidInvoice (voidedAt / voidedBy / voidReason)
 * and keeps its row as a cancelled record. Issued invoices keep the
 * existing void route; only Drafts reach this one.
 */
export const voidDraftInvoice = async (req: Request, res: Response) => {
  try {
    const reason = String(req.body?.reason || '').trim()
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Draft || reason.length < 3 || reason.length > 1000) {
 res.status(400).send('Invalid draft invoice void'); return 
}
    // Full-proc B: conditional void — a draft issued between load
    // and save must not be voided as a draft (numbered paper).
    const voidedDraft = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        status: bookcarsTypes.InvoiceStatus.Draft,
        paidAmount: invoice.paidAmount,
        payments: invoice.payments,
      },
      {
        // R26: drafts stamp the same shared void snapshot as
        // issued invoices - a draft should carry no payment
        // links, but if one ever does, its provenance is kept
        // and its stale paid state cleared like any other void.
        $set: voidInvoiceSet(invoice, { by: req.user?._id, reason }),
      },
      { new: true },
    )
    if (!voidedDraft) {
      res.status(409).send('INVOICE_VOID_CONFLICT: This invoice changed while voiding (it may have just been issued). Reload and retry.')
      return
    }
    res.json(voidedDraft)
  } catch (err) {
 logger.error('[invoice.voidDraft]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}

export const recordPayment = async (req: Request, res: Response) => {
  try {
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Issued) {
 res.status(404).send('Issued invoice not found'); return 
}
    // GA-PAR-22: no payment may be recorded against an invoice of a
    // trashed booking — restore the booking first.
    const recordBooking = await Booking.findById(invoice.booking).select('_id deletedAt financialSnapshot.fxRate').lean()
    if (recordBooking?.deletedAt) {
 res.status(409).send('TRASHED: This booking is trashed and cannot be modified. Restore it first.'); return 
}
    // Blocking effect (decision 1.5): an invoice at or above the approval
    // threshold cannot take payments while its request is pending, and a
    // rejected request stops it.
    const gate = await findLatestApproval(invoice.supplier, 'invoice', invoice._id.toString())
    if (gate && gate.status === bookcarsTypes.ApprovalDecision.Pending) {
 res.status(409).send('Invoice approval is pending'); return 
}
    if (gate && gate.status === bookcarsTypes.ApprovalDecision.Rejected) {
 res.status(409).send('Invoice approval was rejected'); return 
}
    // M7 (Wave 1.4) — mirror the rental-payment confirm() gate: at or
    // above the threshold with NO gate record at all, the payment is
    // refused. A legacy invoice issued before the producer existed has
    // no request; one must be created for it first.
    // R13-ADM-01 — the total converts at the booking snapshot's stored
    // rate (invoices carry no rate of their own); no rate fails closed.
    if (approvalRequiredFor(invoice.total, invoice.currency, recordBooking?.financialSnapshot?.fxRate) && !gate) {
 res.status(409).send('Invoice approval is required before recording a payment'); return 
}
    // R13-PAY-02 — mirror confirm()/reverse() (R7-05): an Approved gate
    // for less than the invoice total does not unlock the invoice.
    // Open a top-up request for the full total (produceApprovalRequest
    // is idempotent over pending requests) and refuse 409.
    if (gate && gate.status === bookcarsTypes.ApprovalDecision.Approved && (gate.amount || 0) < invoice.total) {
      await produceApprovalRequest({
        supplier: invoice.supplier,
        subjectType: 'invoice',
        subject: invoice._id.toString(),
        amount: invoice.total,
        currency: invoice.currency,
        requestedBy: req.user?._id,
        reasonCode: 'invoice-payment',
        reasonParams: {
          number: invoice.number || '', amount: invoice.total, currency: invoice.currency,
          topUpApprovedAmount: gate.amount || 0, topUpApprovedCurrency: invoice.currency,
          topUpShortfallAmount: invoice.total - (gate.amount || 0), topUpShortfallCurrency: invoice.currency,
        },
        reason: `Record payment on invoice ${invoice.number || invoice._id.toString()}: total ${invoice.total} ${invoice.currency} — top-up: approved for ${gate.amount || 0} ${invoice.currency}, shortfall ${invoice.total - (gate.amount || 0)} ${invoice.currency}`,
      })
      res.status(409).send(`Invoice approval is insufficient: approved for ${gate.amount || 0} ${invoice.currency}, invoice total ${invoice.total} ${invoice.currency}. A top-up request has been opened in /approbations`)
      return
    }
    const paymentId = req.body?.payment
    if (!mongoose.isValidObjectId(paymentId)) {
 res.status(400).send('Invalid payment'); return 
}
    const payment = await RentalPayment.findOne({ _id: paymentId, ...scope(req) })
    if (!payment || payment.booking.toString() !== invoice.booking.toString()) {
 res.status(404).send('Payment not found for this contract'); return 
}
    // F7 / W3 B-5 — only a Posted payment may be linked to an invoice:
    // a Pending payment is not money yet, and a Reversed payment is
    // money that came back. (recomputeInvoicePayment already ignores
    // non-Posted links, so without this check a Pending link would sit
    // on the invoice contributing nothing — a stale link.)
    if (payment.status !== bookcarsTypes.RentalPaymentStatus.Posted) {
 res.status(409).send('Only posted payments can be linked to an invoice'); return 
}
    // R24 (gap-hunt #7): a charge leg claimed by a voided
    // predecessor no longer auto-counts on the successor; the
    // operator's deliberate relink is the way back, under the
    // same approval gate above. Deposit/other purposes stay out.
    if (payment.purpose
      && ![bookcarsTypes.RentalPaymentPurpose.Rent, bookcarsTypes.RentalPaymentPurpose.Charge, bookcarsTypes.RentalPaymentPurpose.ChargeCash].includes(payment.purpose)) {
 res.status(400).send('Only rental or charge payments can be linked to an invoice'); return
}
    if (payment.currency.toUpperCase() !== invoice.currency.toUpperCase()) {
 res.status(400).send('Payment currency does not match invoice'); return 
}
    if ((invoice.payments || []).some((item) => item.toString() === payment._id.toString())) {
 res.status(409).send('Payment is already linked to this invoice'); return 
}
    const linkedElsewhere = await Invoice.findOne({ _id: { $ne: invoice._id }, payments: payment._id, status: { $ne: bookcarsTypes.InvoiceStatus.Voided } }).select('_id')
    if (linkedElsewhere) {
 res.status(409).send('Payment is already linked to another invoice'); return 
}
    // R18 — atomic link: only while still Issued and not already linked,
    // so a racing void cannot be undone by this save.
    const linkedInvoice = await Invoice.findOneAndUpdate(
      { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Issued, payments: { $ne: payment._id } },
      { $addToSet: { payments: payment._id } },
      { new: true },
    )
    if (!linkedInvoice) {
      res.status(409).send('INVOICE_LINK_CONFLICT: This invoice changed while linking (voided or already linked). Reload and retry.')
      return
    }
    const updated = await recomputeInvoicePayment(invoice._id)
    if (!updated) {
 res.status(404).send('Invoice not found'); return 
}
    await updated.populate(populate)
    res.json({ ...updated.toJSON(), heldRentAmount: await heldRentFor(updated), heldRentPayments: await heldRentDetailsFor(updated) })
  } catch (err) {
    logger.error('[invoice.recordPayment]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F7 / W3 B-5 — unlink a payment from an issued invoice. The link is
 * removed, the paid amounts are recomputed from the remaining links,
 * and the unlink is written to the invoice's unlinkLog (payment,
 * reason, time, actor) so the removal is traceable. The payment
 * itself is untouched — unlinking is not a reversal.
 */
export const unlinkPayment = async (req: Request, res: Response) => {
  try {
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Issued) {
 res.status(404).send('Issued invoice not found'); return 
}
    const paymentId = req.body?.payment
    const reason = String(req.body?.reason || '').trim()
    if (!mongoose.isValidObjectId(paymentId) || reason.length < 3 || reason.length > 1000) {
 res.status(400).send('Invalid payment unlink'); return 
}
    if (!(invoice.payments || []).some((item) => item.toString() === paymentId)) {
 res.status(409).send('Payment is not linked to this invoice'); return 
}
    // R18 — atomic unlink: only while still Issued with the link present.
    const unlinkedInvoice = await Invoice.findOneAndUpdate(
      { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Issued, payments: new mongoose.Types.ObjectId(paymentId) },
      {
        $pull: { payments: new mongoose.Types.ObjectId(paymentId) },
        $push: {
          unlinkLog: {
            payment: new mongoose.Types.ObjectId(paymentId),
            reason,
            at: new Date(),
            by: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
          },
        },
      },
      { new: true },
    )
    if (!unlinkedInvoice) {
      res.status(409).send('INVOICE_UNLINK_CONFLICT: This invoice changed while unlinking (voided or link already removed). Reload and retry.')
      return
    }
    const updated = await recomputeInvoicePayment(invoice._id)
    if (!updated) {
 res.status(404).send('Invoice not found'); return 
}
    await updated.populate(populate)
    res.json(updated)
  } catch (err) {
    logger.error('[invoice.unlinkPayment]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * F7 / W3 B-4 — record a delivery of an issued invoice (printed /
 * emailed / shared). STATUS TRACKING ONLY: this endpoint records that
 * a delivery happened — it sends nothing. SMTP/Resend is owner-
 * decision pending and SMS/WhatsApp adapters are gated, so there is
 * no sending adapter behind this; the UI calls it after the operator
 * downloads the PDF (print) or opens the wa.me link (whatsapp), and
 * `email` is accepted for future/manual use only.
 */
export const recordDelivery = async (req: Request, res: Response) => {
  try {
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Issued) {
 res.status(404).send('Issued invoice not found'); return 
}
    const channel = req.body?.channel as bookcarsTypes.InvoiceDeliveryChannel
    if (!Object.values(bookcarsTypes.InvoiceDeliveryChannel).includes(channel)) {
 res.status(400).send('Invalid delivery channel'); return 
}
    // Full-proc B: atomic push on a still-Issued invoice — a racing
    // void must not be overwritten by a stale delivery save.
    const delivered = await Invoice.findOneAndUpdate(
      { _id: invoice._id, status: bookcarsTypes.InvoiceStatus.Issued },
      {
        $push: {
          deliveries: {
            channel,
            at: new Date(),
            by: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
          },
        },
      },
      { new: true },
    )
    if (!delivered) {
      res.status(409).send('INVOICE_DELIVERY_CONFLICT: This invoice changed while recording delivery. Reload and retry.')
      return
    }
    await delivered.populate(populate)
    res.json(delivered)
  } catch (err) {
    logger.error('[invoice.recordDelivery]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}


// R2-A06 - shared PDF render + send, used by the agency route and the
// customer-scoped route. The caller loads the invoice (agency scope /
// driver ownership); this helper enforces the Issued-only 409.
const sendInvoicePdf = async (res: Response, invoice: env.Invoice) => {
  try {
    // GA-PAR-03 coordinator decision: the PDF is an issued fiscal document.
    // Drafts have no number yet and voided invoices are cancelled, so both
    // are refused with 409 rather than rendered.
    if (invoice.status !== bookcarsTypes.InvoiceStatus.Issued) {
      res.status(409).send('Invoice PDF is available only for issued invoices'); return
    }
    const [supplier, booking] = await Promise.all([
      User.findById(invoice.supplier)
        .select('fullName email phone ice registreCommerce identifiantFiscal patente rib fiscalAddress city printSettings language')
        .lean(),
      Booking.findById(invoice.booking)
        .populate([
          { path: 'driver', select: 'fullName email phone cinNumber companyName companyIce' },
          { path: 'car', select: 'name licensePlate' },
        ])
        .lean(),
    ])
    // GH-25 - the snapshot is the fiscal identity of record for an issued
    // invoice; the live supplier record is only the fallback for invoices
    // issued before the snapshot existed. The snapshot must come from the
    // plain-object copy: spreading the Mongoose subdocument does not
    // enumerate its paths, so the merge would silently drop the snapshot.
    const invoiceObj = invoice.toObject()
    const buffer = await renderInvoicePdf({
      invoice: invoiceObj,
      supplier: { ...(supplier as object | null || {}), ...(invoiceObj.fiscalIdentity || {}) } as never,
      booking: booking as never,
      // P1.6: frozen snapshot wins; legacy issued invoices without one
      // fall back to the live driver company fields in the renderer.
      clientCompanyName: invoiceObj.clientSnapshot?.companyName,
      clientCompanyIce: invoiceObj.clientSnapshot?.companyIce,
      printSettings: resolvePrintSettings((supplier as { printSettings?: never } | null)?.printSettings),
      // OpFix26 A residual 2: an issued invoice of a trashed booking
      // still renders (fiscal record, may be in the client's hands)
      // but stamped TRASHED BOOKING - never a clean live invoice.
      // Restore removes the stamp; issue/record already 409 trashed.
      trashedNotice: invoicePdfTrashedNotice(
        (booking as unknown as { deletedAt?: Date | string | null } | null)?.deletedAt,
      ),
    })
    res.type('application/pdf')
      .set('Cache-Control', 'private, no-store')
      .set('Content-Disposition', `attachment; filename="invoice-${invoice.number || invoice._id}.pdf"`)
      .send(buffer)
  } catch (err) {
    logger.error('[invoice.sendInvoicePdf]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const getInvoicePdf = async (req: Request, res: Response) => {
  try {
    const invoice = await Invoice.findOne({ _id: req.params.id, ...scope(req) })
    if (invoice) await logAdminResourceAccess(req, invoice.supplier?.toString(), 'invoice:access')
    if (!invoice) {
      res.sendStatus(404); return
    }
    await sendInvoicePdf(res, invoice)
  } catch (err) {
    logger.error('[invoice.getInvoicePdf]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

// R2-A06 - customer-scoped invoice read. The caller must be the booking's
// driver (req.user._id === booking.driver); admin/agency use the existing
// agency-gated list/pdf routes. Only Issued invoices are returned -
// Drafts have no number yet, sendInvoicePdf 409s them by design, and
// the customer must not see pre-issue figures the agency has not
// issued (R28, R27 gap-hunt #9: the summary previously returned the
// latest non-Voided invoice, Draft included).
export const getCustomerInvoiceByBooking = async (req: Request, res: Response) => {
  try {
    // R27 — a malformed booking id is the same answer as a missing
    // booking (204), not a CastError 500 from the local catch.
    if (!mongoose.isValidObjectId(req.params.bookingId)) {
      res.sendStatus(204)
      return
    }
    const booking = await Booking.findById(req.params.bookingId).select('driver deletedAt').lean()
    // OpFix26 A: a trashed booking has no customer invoice surface
    // (same universe as the agency list); restore brings it back.
    if (!booking || booking.deletedAt) { res.sendStatus(204); return }
    if (booking.driver?.toString() !== req.user?._id?.toString()) { res.status(403).send('Forbidden'); return }
    const invoice = await Invoice.findOne({ booking: booking._id, status: bookcarsTypes.InvoiceStatus.Issued })
      .sort({ createdAt: -1 }).select('_id number status total currency issuedAt').lean()
    if (!invoice) { res.sendStatus(204); return }
    res.json({ id: invoice._id, number: invoice.number, status: invoice.status, total: invoice.total, currency: invoice.currency, issuedAt: invoice.issuedAt })
  } catch (err) {
    logger.error('[invoice.getCustomerInvoiceByBooking]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const getCustomerInvoicePdf = async (req: Request, res: Response) => {
  try {
    // R27 — malformed id = missing invoice (404), not a 500.
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.sendStatus(404)
      return
    }
    // R18 — load the FULL invoice (after the ownership check below the
    // PDF renderer needs total/paid/subtotal/tax/currency/issuedAt;
    // the old narrow select rendered 0.00 / NaN).
    const invoice = await Invoice.findById(req.params.id)
    if (!invoice) { res.sendStatus(404); return }
    const booking = await Booking.findById(invoice.booking).select('driver deletedAt').lean()
    if (!booking || booking.driver?.toString() !== req.user?._id?.toString()) { res.status(403).send('Forbidden'); return }
    // R28 (R27 gap-hunt #9): mirror the by-booking trashed wall - a
    // trashed booking has no customer invoice surface, PDF included
    // (404 = same answer as a missing invoice). The agency PDF route
    // still renders the fiscal record stamped TRASHED; restore
    // brings the customer surface back.
    if (booking.deletedAt) {
      res.sendStatus(404)
      return
    }
    await sendInvoicePdf(res, invoice)
  } catch (err) {
    logger.error('[invoice.getCustomerInvoicePdf]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}
