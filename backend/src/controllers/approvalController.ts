import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import Approval from '../models/Approval'
import User from '../models/User'
import * as logger from '../utils/logger'
import * as env from '../config/env.config'
import { tDefault } from '../lang/i18n'
import { AgencyPermission, agencySupplierId, hasAgencyPermission, logAdminResourceAccess } from '../utils/agencyAuthorization'
import ContractCharge from '../models/ContractCharge'
import Booking from '../models/Booking'
import Invoice from '../models/Invoice'
import RentalPayment from '../models/RentalPayment'
import CashSession from '../models/CashSession'
import { APPROVAL_SUBJECT_TYPES, isSelfApproval, selfDecisionAllowed, stampSelfApprovalNote } from '../utils/approvalPolicy'
import { exceedsMoneyCeiling } from '../utils/moneyCeiling'
import { refreshBookingPaymentStatus } from '../utils/ledger'
import { notifyApprovalCreated } from '../utils/approvalProducer'
import { approvalDecidedNotification, escapeApprovalNotificationHtml } from '../utils/approvalNotification'
import { resolveRequestLanguage, sendApiError } from '../utils/apiError'
import { DEFAULT_PAGE_SIZE, pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'
import { emailChargeApproved } from '../utils/chargeApprovedEmail'
import { createInAppNotification } from '../utils/reminderNotify'
import { voidInvoiceSet } from '../utils/invoiceVoid'
import * as mailHelper from '../utils/mailHelper'
import { emailParagraphAttrs, escapeHtml } from '../utils/emailHtml'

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

// Display-only enrichment: resolve requester/decider display names into
// the payload. Approval rows store user ids, and not every viewer may open
// every user record (a staff viewer cannot open a platform admin), so the
// names are resolved here, once, for all viewers. No behaviour changes:
// scoping, creation and the decide path are untouched.
const namesById = async (ids: unknown[]): Promise<Map<string, string>> => {
  const unique = [...new Set(ids.filter(Boolean).map((id) => String(id)))]
  const names = new Map<string, string>()
  if (unique.length) {
    const users = await User.find({ _id: { $in: unique } }).select('fullName').lean()
    for (const user of users) {
      names.set(String(user._id), user.fullName)
    }
  }
  return names
}

const withNames = async <T extends { requestedBy?: unknown, decidedBy?: unknown }>(rows: T[]): Promise<(T & { requestedByName?: string, decidedByName?: string })[]> => {
  const names = await namesById(rows.flatMap((row) => [row.requestedBy, row.decidedBy]))
  return rows.map((row) => ({
    ...row,
    requestedByName: row.requestedBy ? names.get(String(row.requestedBy)) : undefined,
    decidedByName: row.decidedBy ? names.get(String(row.decidedBy)) : undefined,
  }))
}

// F8 / W5 A5 - display-only enrichment: a queue subject navigates to
// its record. Invoices open the invoice list filtered to the invoice;
// contract charges open the booking the charge belongs to; manual
// refunds (rental payments) open the booking the payment belongs to;
// price overrides open the booking itself. Unknown or deleted subjects
// get no link (the subject still renders as text).
// R9-22 — the same enrichment also resolves a human subjectLabel
// (invoice number / booking reference), so the queue never headlines
// a raw ObjectId: the stored subject IS the record id by design, and
// the label is display-only. Unknown or deleted subjects get no label
// either, and the UI falls back to type + amount.
// R16 i18n - subjectLabel is operator-facing (approvals queue heading);
// it follows the request language like error bodies do. English stays
// byte-identical to the pre-R16 labels.
const SUBJECT_LABELS = {
  en: { invoice: 'Invoice', invoiceFor: 'Invoice for', invoiceDraft: 'Invoice (draft)', charge: 'Charge', contractCharge: 'Contract charge', refund: 'Refund', rentalPayment: 'Rental payment', cancellation: 'Cancellation', bookingCancellation: 'Booking cancellation', cashClose: 'Cash session close', cash: 'Cash', bank: 'Bank' },
  fr: { invoice: 'Facture', invoiceFor: 'Facture pour', invoiceDraft: 'Facture (brouillon)', charge: 'Frais', contractCharge: 'Frais de contrat', refund: 'Remboursement', rentalPayment: 'Paiement de location', cancellation: 'Annulation', bookingCancellation: 'Annulation de réservation', cashClose: 'Clôture de session de caisse', cash: 'Espèces', bank: 'Banque' },
  ar: { invoice: 'فاتورة', invoiceFor: 'فاتورة لـ', invoiceDraft: 'فاتورة (مسودة)', charge: 'رسوم', contractCharge: 'رسوم العقد', refund: 'استرجاع', rentalPayment: 'دفع الإيجار', cancellation: 'إلغاء', bookingCancellation: 'إلغاء الحجز', cashClose: 'إغلاق جلسة الصندوق', cash: 'نقداً', bank: 'بنك' },
  es: { invoice: 'Factura', invoiceFor: 'Factura para', invoiceDraft: 'Factura (borrador)', charge: 'Cargo', contractCharge: 'Cargo de contrato', refund: 'Reembolso', rentalPayment: 'Pago de alquiler', cancellation: 'Cancelación', bookingCancellation: 'Cancelación de reserva', cashClose: 'Cierre de sesión de caja', cash: 'Efectivo', bank: 'Banco' },
} as const

const withSubjectUrls = async <T extends { subject?: unknown, subjectType?: unknown }>(rows: T[], lang: keyof typeof SUBJECT_LABELS = 'en'): Promise<(T & { subjectUrl?: string, subjectLabel?: string })[]> => {
  const L = SUBJECT_LABELS[lang] || SUBJECT_LABELS.en
  const invoiceIds = rows
    .filter((row) => row.subjectType === 'invoice' && mongoose.isValidObjectId(row.subject))
    .map((row) => String(row.subject))
  const chargeIds = rows
    .filter((row) => row.subjectType === 'contract-charge' && mongoose.isValidObjectId(row.subject))
    .map((row) => String(row.subject))
  const paymentIds = rows
    .filter((row) => row.subjectType === 'rental-payment' && mongoose.isValidObjectId(row.subject))
    .map((row) => String(row.subject))
  const bookingIds = rows
    .filter((row) => (row.subjectType === 'booking' || row.subjectType === 'booking-cancel') && mongoose.isValidObjectId(row.subject))
    .map((row) => String(row.subject))
  const sessionIds = rows
    .filter((row) => row.subjectType === 'cash-session-close' && mongoose.isValidObjectId(row.subject))
    .map((row) => String(row.subject))
  const [invoices, charges, payments, subjectBookings, sessions] = await Promise.all([
    invoiceIds.length ? Invoice.find({ _id: { $in: invoiceIds } }).select('_id number booking').lean() : Promise.resolve([] as { _id: unknown, number?: unknown, booking?: unknown }[]),
    chargeIds.length ? ContractCharge.find({ _id: { $in: chargeIds } }).select('_id booking').lean() : Promise.resolve([] as { _id: unknown, booking?: unknown }[]),
    paymentIds.length ? RentalPayment.find({ _id: { $in: paymentIds } }).select('_id booking').lean() : Promise.resolve([] as { _id: unknown, booking?: unknown }[]),
    bookingIds.length ? Booking.find({ _id: { $in: bookingIds } }).select('_id reference').lean() : Promise.resolve([] as { _id: unknown, reference?: unknown }[]),
    sessionIds.length ? CashSession.find({ _id: { $in: sessionIds } }).select('_id account openedAt').lean() : Promise.resolve([] as { _id: unknown, account?: string, openedAt?: Date }[]),
  ])
  const invoiceById = new Map(invoices.map((invoice) => [String(invoice._id), invoice]))
  const chargeById = new Map(charges.map((charge) => [String(charge._id), charge]))
  const paymentById = new Map(payments.map((payment) => [String(payment._id), payment]))
  const bookingRefById = new Map(subjectBookings.map((booking) => [String(booking._id), booking.reference ? String(booking.reference) : '']))
  const sessionById = new Map(sessions.map((session) => [String(session._id), session]))
  // Booking references for the bookings behind invoices, charges and
  // payments (one query for all three — the label names the contract,
  // not the inner record).
  const linkedBookingIds = [...invoices, ...charges, ...payments]
    .map((row) => row.booking)
    .filter((id): id is mongoose.Types.ObjectId | string => !!id)
    .map((id) => String(id))
  const linkedBookings = linkedBookingIds.length
    ? await Booking.find({ _id: { $in: linkedBookingIds } }).select('_id reference').lean()
    : []
  for (const booking of linkedBookings) {
    bookingRefById.set(String(booking._id), booking.reference ? String(booking.reference) : '')
  }
  return rows.map((row) => {
    if (row.subjectType === 'invoice') {
      const invoice = invoiceById.get(String(row.subject))
      if (invoice) {
        const ref = invoice.booking ? bookingRefById.get(String(invoice.booking)) : ''
        return {
          ...row,
          subjectUrl: `/invoices?id=${row.subject}`,
          subjectLabel: invoice.number ? `${L.invoice} ${invoice.number}` : ref ? `${L.invoiceFor} ${ref}` : L.invoiceDraft,
        }
      }
      return row
    }
    if (row.subjectType === 'contract-charge') {
      const charge = chargeById.get(String(row.subject))
      if (charge && charge.booking) {
        const ref = bookingRefById.get(String(charge.booking))
        return { ...row, subjectUrl: `/update-booking?b=${charge.booking}`, subjectLabel: ref ? `${L.charge} \u2014 ${ref}` : L.contractCharge }
      }
    }
    if (row.subjectType === 'rental-payment') {
      const payment = paymentById.get(String(row.subject))
      if (payment && payment.booking) {
        const ref = bookingRefById.get(String(payment.booking))
        return { ...row, subjectUrl: `/update-booking?b=${payment.booking}`, subjectLabel: ref ? `${L.refund} \u2014 ${ref}` : L.rentalPayment }
      }
    }
    if (row.subjectType === 'booking' && mongoose.isValidObjectId(row.subject)) {
      const ref = bookingRefById.get(String(row.subject))
      return { ...row, subjectUrl: `/update-booking?b=${row.subject}`, ...(ref ? { subjectLabel: ref } : {}) }
    }
    // R11-N06 — a booking-cancel approval points at the cancelled
    // booking (same route as a plain booking row); the label names
    // the action so the row does not read as a plain booking.
    if (row.subjectType === 'booking-cancel' && mongoose.isValidObjectId(row.subject)) {
      const ref = bookingRefById.get(String(row.subject))
      return { ...row, subjectUrl: `/update-booking?b=${row.subject}`, subjectLabel: ref ? `${L.cancellation} — ${ref}` : L.bookingCancellation }
    }
    // R11-N06 — a cash-session-close approval points at the cash
    // journal (no per-session page exists); the label is the session
    // account + opened date, since CashSession has no human number.
    if (row.subjectType === 'cash-session-close' && mongoose.isValidObjectId(row.subject)) {
      const session = sessionById.get(String(row.subject))
      if (session) {
        const opened = session.openedAt ? new Date(session.openedAt).toISOString().slice(0, 10) : ''
        const account = session.account ? String(session.account) : ''
        const accountLabel = account ? `${account === 'cash' ? L.cash : account === 'bank' ? L.bank : `${account.charAt(0).toUpperCase()}${account.slice(1)}`} ` : ''
        return { ...row, subjectUrl: '/caisse', subjectLabel: `${L.cashClose} — ${accountLabel}${opened}`.trim() }
      }
    }
    return row
  })
}

// R27 (residual #4) - subject types the queue filter accepts: the
// manual-create types plus every system-producer type the admin
// filter offers. Anything else is a caller bug, answered 400 like
// the other finance list filters instead of a silent empty page.
const APPROVAL_LIST_SUBJECT_TYPES = [
  'invoice', 'contract-charge', 'rental-payment', 'booking',
  'cash-session-close', 'booking-cancel', 'cash-movement',
  'invoice-void', 'quote-convert', 'contract-overpaid-keep',
  'contract-close-balance',
]

export const list = async (req: Request, res: Response) => {
  try {
    // R27 (residual #4) - server-side pagination, pending first.
    // The queue used to return the whole history and enrich every
    // row; the admin page filtered client-side, so cost grew with
    // history exactly when the queue mattered. Now every call is
    // one bounded page (house paged shape + pendingTotal for the
    // queue heading / dashboard count), status / subjectType /
    // subject / supplier filters run in the query, and enrichment
    // (names, subject URLs/labels) touches the page only.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    // F8 / W5 A3 - requesters (ReadApprovals without DecideInvoices)
    // see only their own requests; deciders and the platform admin see
    // the whole queue. Seeing is not deciding: decide still requires
    // DecideInvoices and still 403s the requester (A4/H-010 gated).
    // The scoping stays inside the query, under every filter.
    const baseQuery: Record<string, unknown> = scope(req)
    if (req.user?.type !== bookcarsTypes.UserType.Admin
      && req.agency
      && !hasAgencyPermission(req.agency, AgencyPermission.DecideInvoices)) {
      baseQuery.requestedBy = req.user?._id
    }
    if (typeof req.query.subjectType === 'string' && req.query.subjectType) {
      if (!APPROVAL_LIST_SUBJECT_TYPES.includes(req.query.subjectType)) {
        res.status(400).send('Invalid approval subject type filter')
        return
      }
      baseQuery.subjectType = req.query.subjectType
    }
    if (typeof req.query.subject === 'string' && req.query.subject) {
      if (req.query.subject.length > 200) {
        res.status(400).send('Invalid approval subject filter')
        return
      }
      baseQuery.subject = req.query.subject
    }
    // Agency filter is the platform admin's selector (the admin UI
    // agency dropdown); a staff/supplier caller's scope above is
    // already pinned to their own agency and a foreign selector
    // must never widen it, so it is honoured for Admin only.
    if (req.user?.type === bookcarsTypes.UserType.Admin
      && typeof req.query.supplier === 'string' && req.query.supplier) {
      if (!mongoose.isValidObjectId(req.query.supplier)) {
        res.status(400).send('Invalid approval agency filter')
        return
      }
      baseQuery.supplier = req.query.supplier
    }
    const query: Record<string, unknown> = { ...baseQuery }
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!Object.values(bookcarsTypes.ApprovalDecision).includes(req.query.status as bookcarsTypes.ApprovalDecision)) {
        res.status(400).send('Invalid approval status filter')
        return
      }
      query.status = req.query.status
    }
    // Aggregation does not cast like find(): the supplier /
    // requestedBy ids in the scope are strings, so pin them to
    // ObjectIds or the match silently returns nothing.
    const match = { ...query }
    for (const key of ['supplier', 'requestedBy']) {
      const value = match[key]
      if (value !== undefined && mongoose.isValidObjectId(value as string)) {
        match[key] = new mongoose.Types.ObjectId(String(value))
      }
    }
    const [total, pendingTotal, rows] = await Promise.all([
      Approval.countDocuments(query),
      // Pending count under the same scope/filters except status:
      // the queue heading and the dashboard widget need it even
      // while the operator browses decided history.
      Approval.countDocuments({ ...baseQuery, status: bookcarsTypes.ApprovalDecision.Pending }),
      Approval.aggregate([
        { $match: match },
        // Pending first, newest first inside each band; _id breaks
        // createdAt ties so pages cannot overlap or skip a row.
        { $addFields: { _pendingRank: { $cond: [{ $eq: ['$status', bookcarsTypes.ApprovalDecision.Pending] }, 0, 1] } } },
        { $sort: { _pendingRank: 1, createdAt: -1, _id: -1 } },
        { $skip: paginationSkip(pagination) },
        { $limit: pagination.size },
        { $project: { _pendingRank: 0 } },
      ] as mongoose.PipelineStage[]),
    ])
    const enriched = await withSubjectUrls(await withNames(rows), resolveRequestLanguage(req))
    res.json({ ...pagedResponse(enriched, total, pagination), pendingTotal })
  } catch (err) {
    logger.error('[approval.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}
export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user; const supplierId = user?.type === bookcarsTypes.UserType.Admin ? req.body?.supplier : agencySupplierId(req)
    // R27 — strict JSON strings: an object reason was stored as
    // "[object Object]"; an object/over-length currency 500'd on the
    // model maxlength instead of answering 400.
    const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : ''
    const subjectType = typeof req.body?.subjectType === 'string' ? req.body.subjectType.trim() : ''
    const amount = typeof req.body?.amount === 'number' ? req.body.amount : NaN
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    const currency = req.body?.currency
    if (!user || !mongoose.isValidObjectId(supplierId) || !subject || !subjectType || subject.length > 200 || subjectType.length > 100 || !Number.isFinite(amount) || amount <= 0 || exceedsMoneyCeiling(amount, typeof currency === 'string' ? currency : undefined) || reason.length > 1000
      || (req.body?.reason !== undefined && typeof req.body.reason !== 'string')
      || (currency !== undefined && currency !== null && currency !== '' && (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)))) {
 res.status(400).send('Invalid approval request'); return 
}
    // F8 / W5 A5 — manual create uses a typed subject, not free text:
    // the subject must be an existing invoice or contract charge of
    // this agency. Free-form subjects are rejected (400).
    // Approvals policy (owner-approved defaults 2026-11-17): manual
    // create uses a typed subject, not free text - the subject must be
    // an existing record of this agency. Invoice and contract-charge
    // are the original producer subjects; rental-payment is a manual
    // refund and booking is a price override / discount. Free-form
    // subjects are rejected (400). No threshold floor here: the
    // threshold is enforced by the automatic triggers, and a manager
    // may still ask for review of a smaller amount — but the amount
    // must still be positive (R8-38): a zero or negative request is
    // nonsense data that would block its subject until decided.
    if (!(APPROVAL_SUBJECT_TYPES as readonly string[]).includes(subjectType) || !mongoose.isValidObjectId(subject)) {
      res.status(400).send('Invalid approval subject'); return
    }
    const subjectRow = subjectType === 'invoice'
      ? await Invoice.findOne({ _id: subject, supplier: supplierId }).select('_id total currency').lean()
      : subjectType === 'contract-charge'
        ? await ContractCharge.findOne({ _id: subject, supplier: supplierId }).select('_id amount currency').lean()
        : subjectType === 'rental-payment'
          ? await RentalPayment.findOne({ _id: subject, supplier: supplierId }).select('_id amount currency').lean()
          : await Booking.findOne({ _id: subject, supplier: supplierId }).select('_id price originalPrice financialSnapshot.baseCurrency financialSnapshot.rentalTotal').lean()
    if (!subjectRow) {
 res.status(400).send('Unknown approval subject'); return 
}
    // R26 (residuals #3) - currency trust fails closed: the amount
    // cap below is numeric, so a EUR approval against a MAD subject
    // used to pass while being worth ~10x the subject. Invoice /
    // charge / payment subjects carry a required currency; a
    // booking's figure is its snapshot base currency (BASE_CURRENCY
    // when the snapshot is absent, the bookingController pattern).
    // A caller currency that differs is refused, an omitted one is
    // pinned to the subject's - never stored as a silent undefined
    // the notifications then read as base currency. No FX-converted
    // manual approvals (matching approvalPolicy.toMad fail-closed).
    const subjectRowTyped = subjectRow as {
      total?: number, amount?: number, currency?: string,
      price?: number, originalPrice?: number,
      financialSnapshot?: { baseCurrency?: string, rentalTotal?: number },
    }
    const rawSubjectCurrency = subjectType === 'booking'
      ? (subjectRowTyped.financialSnapshot?.baseCurrency || env.BASE_CURRENCY)
      : subjectRowTyped.currency
    const subjectCurrency = typeof rawSubjectCurrency === 'string' ? rawSubjectCurrency.trim().toUpperCase() : ''
    if (!/^[A-Z]{3}$/.test(subjectCurrency)) {
      res.status(400).send('Approval subject has no currency'); return
    }
    if (typeof currency === 'string' && currency.trim() !== '' && currency.trim().toUpperCase() !== subjectCurrency) {
      res.status(400).send('Approval currency does not match the subject currency'); return
    }
    if (exceedsMoneyCeiling(amount, subjectCurrency)) {
      res.status(400).send('Invalid approval request'); return
    }
    // Wave D (auth P3-14) - caller-chosen amount cannot exceed the
    // subject's own single-figure amount (invoice total / charge /
    // payment). R26: a booking (price override / discount) is
    // capped the same way at its own figure - the largest of the
    // current price, the original price a reduction is measured
    // against, and the snapshot rental total, all base-currency
    // figures - instead of the global ceiling alone.
    const bookingFigures = [subjectRowTyped.price, subjectRowTyped.originalPrice, subjectRowTyped.financialSnapshot?.rentalTotal]
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    const subjectAmount = subjectType === 'invoice'
      ? Number(subjectRowTyped.total || 0)
      : subjectType === 'booking'
        ? (bookingFigures.length ? Math.max(...bookingFigures) : undefined)
        : Number(subjectRowTyped.amount || 0)
    if (subjectAmount !== undefined && amount > subjectAmount + 0.01) {
      res.status(400).send('Approval amount exceeds the subject amount'); return
    }
    const existing = await Approval.findOne({ supplier: supplierId, subject, subjectType, status: bookcarsTypes.ApprovalDecision.Pending })
    if (existing) {
 res.status(409).send('A pending approval already exists for this subject'); return 
}
    // R21 - manual create is operator prose only: no reasonCode is
    // accepted from the client, so a caller cannot dress free text
    // up as a system template. The queue renders the prose as-is.
    const approval = await Approval.create({ supplier: supplierId, subject, subjectType, amount, currency: subjectCurrency, status: bookcarsTypes.ApprovalDecision.Pending, requestedBy: user._id, reason })
    // R13-ADM-04 — the manual endpoint creates directly (it does NOT
    // route through produceApprovalRequest, despite the Wave B spec §19
    // premise), so it notifies via the same shared helper the producer
    // uses — one creation, one notification, whichever path created it.
    await notifyApprovalCreated(approval)
    res.status(201).json((await withSubjectUrls(await withNames([approval.toObject()]), resolveRequestLanguage(req)))[0])
  } catch (err) {
    // E2E-B: concurrent create for the same subject hits the
    // pending-subject unique index — same 409 as the pre-check.
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).send('A pending approval already exists for this subject'); return
    }
 logger.error('[approval.create]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}
type ApprovalDoc = NonNullable<Awaited<ReturnType<typeof Approval.findOne>>>

/**
 * R24 (gap-hunt #4) - settle the domain record behind a decided
 * approval: rejected invoice auto-void (M12), rejected refund debit
 * deletion (R10-A05), contract-charge status sync. Each subjectType
 * has exactly ONE domain settle, and each settle is a single-document
 * atomic write, so a failure leaves the domain untouched and the
 * caller can revert the queue claim and let the operator retry -
 * the old shape claimed + notified first, settled best-effort after,
 * and a charge save throw 500ed with the approval already decided,
 * the charge Pending forever and every retry 404ing.
 *
 * Throws on settle failure (never log-and-continue: silent divergence
 * is the bug). Returns true when this call changed the domain record,
 * false when there was nothing left to settle (already settled to the
 * same decision, or the subject record is gone) - the decide retry
 * path uses that to tell a recoverable divergence from a plain
 * already-decided 404. A charge already decided the OTHER way throws:
 * queue and charge disagree and a human must look, so the claim
 * reverts instead of papering over it.
 */
const settleApprovalDomain = async (approval: ApprovalDoc, decidedBy: mongoose.Types.ObjectId, decidedAt: Date): Promise<boolean> => {
  // M12 (Wave 1.4) - a rejected invoice approval auto-voids the
  // invoice: an Issued invoice whose approval was rejected must not
  // sit looking payable while every payment attempt 409s. The void
  // mirrors the manual voidInvoice path (paid state snapshotted,
  // then cleared).
  if (approval.status === bookcarsTypes.ApprovalDecision.Rejected
    && approval.subjectType === 'invoice' && mongoose.isValidObjectId(approval.subject)) {
    // R26 (residuals #1) - the shared voidInvoiceSet snapshot,
    // voidedPayments provenance included: clearing `payments`
    // without the stamp recreated the pre-R24 re-claim hole on
    // every approval rejection (a successor's recompute counted
    // this invoice's charge legs as paid again). Conditional on
    // the loaded paid snapshot like the manual void, so a racing
    // payment link/unlink cannot be stamped over; a conflict
    // re-reads (bounded), then throws so the claim reverts and
    // the operator retries instead of diverging silently.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const invoice = await Invoice.findOne({ _id: approval.subject, supplier: approval.supplier })
      if (!invoice || invoice.status !== bookcarsTypes.InvoiceStatus.Issued) {
        return false
      }
      const voided = await Invoice.findOneAndUpdate(
        {
          _id: invoice._id,
          supplier: approval.supplier,
          status: bookcarsTypes.InvoiceStatus.Issued,
          paidAmount: invoice.paidAmount,
          payments: invoice.payments,
        },
        {
          $set: voidInvoiceSet(invoice, {
            by: decidedBy,
            reason: `Approval rejected${approval.decisionReason ? `: ${approval.decisionReason}` : ''}`.slice(0, 1000),
          }),
        },
        { new: true },
      )
      if (voided) {
        return true
      }
    }
    throw new Error(`Invoice ${approval.subject} changed while voiding after approval rejection`)
  }
  // R10-A05 - a rejected gated refund deletes its Pending debit:
  // the debit was created Pending by rentalPayment.create and
  // confirm() refuses it once the gate is Rejected, so without
  // this it would sit counting in getCumulativeRefundTotal
  // forever and the same refund could never be re-requested at
  // the same amount. Pending entries never link cash/bank
  // movements (the link functions require status Posted), so
  // deleting is safe.
  if (approval.status === bookcarsTypes.ApprovalDecision.Rejected
    && approval.subjectType === 'rental-payment' && mongoose.isValidObjectId(approval.subject)) {
    const pendingDebit = await RentalPayment.findOne({ _id: approval.subject, direction: bookcarsTypes.RentalPaymentDirection.Debit, status: bookcarsTypes.RentalPaymentStatus.Pending })
    if (pendingDebit) {
      await pendingDebit.deleteOne()
      return true
    }
    return false
  }
  // Contract charges decided here also settle their domain record, so
  // the queue decision and the charge workflow never diverge. The
  // settle is a conditional findOneAndUpdate on Pending (idempotent:
  // a retry after a partial failure finds the charge already at the
  // decided status and succeeds), never find-then-save.
  if (approval.subjectType === 'contract-charge' && mongoose.isValidObjectId(approval.subject)) {
    const settled = await ContractCharge.findOneAndUpdate(
      { _id: approval.subject, supplier: approval.supplier, status: bookcarsTypes.ApprovalDecision.Pending },
      {
        $set: {
          status: approval.status,
          decidedBy,
          decidedAt,
          ...(approval.decisionReason ? { decisionNote: approval.decisionReason } : {}),
        },
      },
      { new: true },
    )
    if (settled) {
      return true
    }
    const charge = await ContractCharge.findOne({ _id: approval.subject, supplier: approval.supplier }).select('status').lean()
    if (!charge || charge.status === approval.status) {
      return false
    }
    throw new Error(`Contract charge ${approval.subject} is already ${charge.status} but the queue decision is ${approval.status}`)
  }
  return false
}

/**
 * R13-ADM-04 - notify the requester of the decision (in-app + email,
 * best-effort). R23: rendered in the requester's language from
 * decisionReasonCode/params, with the stored prose as the
 * manual/legacy fallback (approvalNotification); the audit prose
 * itself is unchanged. R24: called only AFTER the domain settle
 * succeeds (the requester was told "approved" before the charge
 * settled), and the in-app create and the email sit in separate
 * tries so a notification-counter failure can no longer swallow
 * the email (gap-hunt #9).
 */
const notifyRequesterDecided = async (approval: ApprovalDoc): Promise<void> => {
  if (!approval.requestedBy) {
    return
  }
  let subject = ''
  let body = ''
  let openLabel = ''
  let requesterEmail: string | undefined
  let requesterLanguage: string | undefined
  try {
    const requester = await User.findById(approval.requestedBy).select('email language').lean()
    requesterEmail = requester?.email
    requesterLanguage = requester?.language
    const rendered = approvalDecidedNotification(
      approval,
      approval.status === bookcarsTypes.ApprovalDecision.Approved,
      requester?.language,
      env.BASE_CURRENCY,
    )
    subject = rendered.subject
    body = rendered.body
    openLabel = rendered.openLabel
  } catch (notifyErr) {
    logger.error('[approval.decide] Requester notification could not be rendered', notifyErr)
    return
  }
  // R27 (gap-hunt #8) - claim the notification stamp atomically
  // BEFORE sending: exactly one caller (the original decide or a
  // recovery retry) wins and notifies; every later retry sees the
  // stamp and stays silent instead of duplicating in-app + email.
  // The render above runs first, so a render failure leaves the
  // stamp unclaimed and a retry can still notify.
  const claimed = await Approval.findOneAndUpdate(
    {
      _id: approval._id,
      $or: [{ decisionNotifiedAt: { $exists: false } }, { decisionNotifiedAt: null }],
    },
    { $set: { decisionNotifiedAt: new Date() } },
    { new: true },
  )
  if (!claimed) {
    return
  }
  try {
    await createInAppNotification(new mongoose.Types.ObjectId(approval.requestedBy), `${subject} — ${body}`, {
      subjectType: 'approval',
      subjectId: approval._id.toString(),
    })
  } catch (notifyErr) {
    logger.error('[approval.decide] Requester in-app notification failed', notifyErr)
  }
  if (requesterEmail) {
    try {
      await mailHelper.sendMail({
        from: env.SMTP_FROM,
        to: requesterEmail,
        subject,
        html: `<p ${emailParagraphAttrs(requesterLanguage)}>${escapeApprovalNotificationHtml(body)}</p><p ${emailParagraphAttrs(requesterLanguage)}><a href="${escapeHtml(env.ADMIN_HOST)}/approbations">${escapeHtml(openLabel)}</a></p>`,
      })
    } catch (mailErr) {
      logger.error('[approval.decide] Requester email failed', mailErr)
    }
  }
}

/**
 * R8-25 - the queue decision syncs the charge record, but the
 * booking status followed only when decideCharge ran the refresh:
 * a Paid booking with a newly approved charge kept claiming Paid
 * until some other refresh ran. Mirror decideCharge (best-effort:
 * the decision itself already succeeded). A rejection leaves the
 * status unchanged, as before.
 */
const afterChargeApproved = async (approval: ApprovalDoc): Promise<void> => {
  if (approval.status !== bookcarsTypes.ApprovalDecision.Approved
    || approval.subjectType !== 'contract-charge' || !mongoose.isValidObjectId(approval.subject)) {
    return
  }
  try {
    const charge = await ContractCharge.findOne({ _id: approval.subject, supplier: approval.supplier }).lean()
    if (charge?.booking) {
      await refreshBookingPaymentStatus(charge.booking)
      // R7: a queue approval is an approval - the driver email
      // decideCharge sends (R10-C03) must not be skipped here.
      // Deduped per charge, best-effort like the refresh.
      const chargeBooking = await Booking.findById(charge.booking)
        .select('_id reference supplier car driver').lean()
      if (chargeBooking) {
        await emailChargeApproved(chargeBooking, charge)
      }
    }
  } catch (refreshErr) {
    logger.error('[approval.decide] booking payment status could not be refreshed', refreshErr)
  }
}

/**
 * GA-PAR-22 trashed-booking wall, shared by the Pending decide path
 * and the R27 recovery retry: a charge/invoice on a trashed booking
 * cannot be decided (or recovery-settled) - restore it first.
 */
const approvalSubjectBookingTrashed = async (approval: ApprovalDoc): Promise<boolean> => {
  if (approval.subjectType === 'contract-charge' && mongoose.isValidObjectId(approval.subject)) {
    const charge = await ContractCharge.findOne({ _id: approval.subject, supplier: approval.supplier }).select('booking').lean()
    const chargeBooking = charge ? await Booking.findById(charge.booking).select('_id deletedAt').lean() : null
    return !!chargeBooking?.deletedAt
  }
  if (approval.subjectType === 'invoice' && mongoose.isValidObjectId(approval.subject)) {
    const invoice = await Invoice.findOne({ _id: approval.subject, supplier: approval.supplier }).select('booking').lean()
    const invoiceBooking = invoice ? await Booking.findById(invoice.booking).select('_id deletedAt').lean() : null
    return !!invoiceBooking?.deletedAt
  }
  return false
}

export const decide = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const { decision, reason } = (req.body || {}) as { decision?: unknown; reason?: unknown }
    // R26 (residuals #3) - strict typing, mirroring create: a
    // non-string reason used to be stringified and stored as
    // "[object Object]", and a garbage :id reached Mongoose and
    // 500'd instead of answering 400.
    if (!user || !mongoose.isValidObjectId(req.params.id) || typeof decision !== 'string' || !['approved','rejected'].includes(decision)
      || (reason !== undefined && typeof reason !== 'string')
      || (typeof reason === 'string' && reason.trim().length > 1000)) {
 res.status(400).send('Invalid decision'); return 
}
    // R13-DECIDE-ATOMIC — the decide must be atomic: the old shape did
    // findOne({status: Pending}) then mutated and saved, so two deciders
    // racing both loaded Pending, both got success, and only the second
    // decision persisted. The pre-read below decides nothing — it only
    // feeds the guards (self-approval, trashed-booking walls) that need
    // the row. The claim is the findOneAndUpdate: it matches only a
    // still-Pending row, so exactly one racer wins and the loser gets a
    // 404 (already decided).
    const existing = await Approval.findOne({ _id: req.params.id, ...scope(req), status: bookcarsTypes.ApprovalDecision.Pending })
    if (!existing) {
      // R24 (gap-hunt #4) - recoverable retry: a row decided before
      // this fix (or whose claim-revert failed) can sit decided while
      // its domain record never settled; the old code 404ed every
      // retry and the divergence was permanent. A retry carrying the
      // SAME decision re-runs the idempotent domain settle and
      // answers the decided row; anything else stays the plain
      // already-decided 404.
      const decided = await Approval.findOne({
        _id: req.params.id,
        ...scope(req),
        status: decision === 'approved' ? bookcarsTypes.ApprovalDecision.Approved : bookcarsTypes.ApprovalDecision.Rejected,
      })
      if (decided) {
        // R27 (gap-hunt #8) - the recovery retry drives the same
        // settle the Pending path guards, so it carries the same
        // walls: a Manager who requested the approval cannot retry
        // their own item into a settle the Owner decided (owner
        // self-approval and self-reject keep their Pending rules),
        // and a trashed booking's charge/invoice stays undecidable.
        const recoverySelfDecision = isSelfApproval(decided.requestedBy, user._id)
        if (recoverySelfDecision && !selfDecisionAllowed(req.agency?.role, decision, user.type)) {
 res.status(403).send('You cannot approve your own approval request - the owner must decide'); return
}
        if (await approvalSubjectBookingTrashed(decided)) {
 res.status(409).send('TRASHED: This booking is trashed and cannot be modified. Restore it first.'); return
}
        try {
          const settledNow = await settleApprovalDomain(
            decided,
            decided.decidedBy ? new mongoose.Types.ObjectId(decided.decidedBy) : new mongoose.Types.ObjectId(user._id),
            decided.decidedAt || new Date(),
          )
          if (settledNow) {
            logger.info(`[approval.decide] recovered unsettled domain record for approval ${decided._id}`)
            await notifyRequesterDecided(decided)
            await afterChargeApproved(decided)
            res.json((await withSubjectUrls(await withNames([decided.toObject()]), resolveRequestLanguage(req)))[0]); return
          }
        } catch (settleErr) {
          logger.error('[approval.decide] recovery settle failed', settleErr)
          res.status(500).send('Approval decision could not be applied to its record; please retry'); return
        }
      }
 res.sendStatus(404); return 
}
    // Approvals policy, decision 1.4 rethought 2026-12-22 (owner
    // ruling): the Owner may approve their own request, stamped as
    // owner self-approval - a solo agency has no second person. The
    // platform admin (vendor) and a Manager approving their own
    // request stay refused. Self-reject allowed for any decider.
    const selfDecision = isSelfApproval(existing.requestedBy, user._id)
    if (selfDecision && !selfDecisionAllowed(req.agency?.role, decision, user.type)) {
 res.status(403).send('You cannot approve your own approval request - the owner must decide'); return
}
    // GA-PAR-22: a charge/invoice on a trashed booking cannot be
    // decided - restore the booking first. The wall sits before the
    // decision is saved, so a refused decide changes nothing.
    if (await approvalSubjectBookingTrashed(existing)) {
 res.status(409).send('TRASHED: This booking is trashed and cannot be modified. Restore it first.'); return
}
    // R13-ADM-03 preserved: the decider's note goes to decisionReason;
    // reason (the requester's justification) is never overwritten.
    // The decided-by/at values are locals: they are what the atomic
    // $set writes, and the downstream side effects reuse them instead
    // of re-reading them off the claimed doc (whose inferred field
    // types are nullable under findOneAndUpdate).
    const decidedBy = new mongoose.Types.ObjectId(user._id)
    const decidedAt = new Date()
    const decisionUpdate: Record<string, unknown> = {
      status: decision === 'approved' ? bookcarsTypes.ApprovalDecision.Approved : bookcarsTypes.ApprovalDecision.Rejected,
      decidedBy,
      decidedAt,
    }
    const trimmedReason = typeof reason === 'string' ? reason.trim() : ''
    if (selfDecision && decision === 'approved' && trimmedReason.length < 3) {
res.status(400).send('SELF_APPROVAL_REASON: Approving your own request as owner requires a reason (3 to 1000 characters), recorded in history.'); return
}
    const decisionReason = stampSelfApprovalNote(trimmedReason, selfDecision && decision === 'approved')
    if (decisionReason) {
      decisionUpdate.decisionReason = decisionReason
    }
    // R21 - the self-approval stamp is structured too, so the queue
    // renders it localized; the operator note rides in params.note.
    if (selfDecision && decision === 'approved') {
      decisionUpdate.decisionReasonCode = 'owner-self-approval'
      decisionUpdate.decisionReasonParams = { note: trimmedReason }
    }
    const approval = await Approval.findOneAndUpdate(
      { _id: req.params.id, ...scope(req), status: bookcarsTypes.ApprovalDecision.Pending },
      { $set: decisionUpdate },
      { new: true },
    )
    if (!approval) {
      // A concurrent decide claimed the row first.
      res.sendStatus(404); return
    }
    // R13-ADM-02 — the middleware defers logging to this controller
    // (the route :id is an ObjectId); a money-affecting decision by the
    // platform admin must leave an AdminAccessLog row like every other
    // admin cross-agency action. Best-effort: a logging failure must
    // not fail the decide (the decision is already recorded).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      try {
        await logAdminResourceAccess(req, approval.supplier?.toString(), 'approval:decide')
      } catch (logErr) {
        logger.error('[approval.decide] admin access log failed', logErr)
      }
    }
    // R24 (gap-hunt #4) - settle the domain record BEFORE notifying
    // anyone, and treat a settle failure as a failed decide: the
    // claim reverts to Pending (conditional on this exact claim, so
    // a concurrent mirror/recovery is never clobbered) and the
    // operator gets an honest 500 they can retry, instead of a
    // decided approval, a Pending charge forever and a 404 retry.
    try {
      await settleApprovalDomain(approval, decidedBy, decidedAt)
    } catch (settleErr) {
      logger.error('[approval.decide] domain settle failed; reverting the claim', settleErr)
      try {
        const reverted = await Approval.findOneAndUpdate(
          { _id: approval._id, status: approval.status, decidedBy, decidedAt },
          {
            $set: { status: bookcarsTypes.ApprovalDecision.Pending },
            $unset: { decidedBy: '', decidedAt: '', decisionReason: '', decisionReasonCode: '', decisionReasonParams: '', decisionNotifiedAt: '' },
          },
          { new: true },
        )
        if (!reverted) {
          logger.error(`[approval.decide] claim revert matched nothing for approval ${approval._id}; a same-decision retry will re-settle`)
        }
      } catch (revertErr) {
        logger.error('[approval.decide] claim revert failed; a same-decision retry will re-settle', revertErr)
      }
      res.status(500).send('Approval decision could not be applied to its record; nothing was decided - please retry'); return
    }
    await notifyRequesterDecided(approval)
    await afterChargeApproved(approval)
    res.json((await withSubjectUrls(await withNames([approval.toObject()]), resolveRequestLanguage(req)))[0])
  } catch (err) {
 logger.error('[approval.decide]', err); sendCaughtError(res, err, tDefault('ERROR'))
}
}
