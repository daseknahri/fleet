import { sendCaughtError } from '../utils/httpError'
import { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import Booking from '../models/Booking'
import User from '../models/User'
import Car from '../models/Car'
import Quote from '../models/Quote'
import Invoice from '../models/Invoice'
import Counter from '../models/Counter'
import { DEFAULT_VAT_RATE } from '../utils/fiscal'
import { currencyExponent, toMinorUnits } from '../utils/paymentAmount'
import { createInvoiceForBooking, findActiveInvoice, InvoiceCreationError } from '../utils/invoiceCreation'
import { renderInvoicePdf } from '../utils/invoicePdf'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { tForRequest } from '../utils/apiError'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { approvalRequiredFor, consumeApproval, findLatestApproval, produceApprovalRequest } from '../utils/approvalProducer'
import { getContractReceivable } from '../utils/contractReceivable'
import { exceedsMoneyCeiling, MAX_MONEY_AMOUNT_MAD } from '../utils/moneyCeiling'
import { resolvePrintSettings } from '../utils/printSettings'
import { normalizeCompanyIce } from '../utils/clientIdentity'
import { normalizePhone } from '../utils/clientAttention'
import { DEFAULT_PAGE_SIZE, pagedResponse, paginationSkip, parsePagination } from '../utils/pagination'

/**
 * GA-PAR-05 — Quotes (devis) controller (Option B: separate Quote model).
 *
 * Agency-scoped exactly like invoices (ReadInvoices / ManageInvoices
 * gating in the routes; no new permission). Numbers are DV-YYYY-NNNNNN
 * from the Counter sequence named 'quote', assigned AT CREATE — quotes
 * are documents from birth, unlike invoice numbers which are assigned at
 * issue. Status flow: draft -> sent -> accepted; draft|sent -> expired;
 * accepted -> converted (via convert only). Conversion creates a DRAFT
 * invoice through the shared creation path and never issues.
 *
 * Booking-less conversion rule (documented): Invoice.booking is required
 * and is NOT weakened. A quote without a linked booking therefore cannot
 * convert — convert answers 400 with a clear message until a booking is
 * linked (PUT the booking on the draft quote first). A booking-linked
 * quote whose booking already has an active invoice surfaces the shared
 * one-active 409, never a 500 or a duplicate.
 */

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

const populate = [
  { path: 'booking', populate: [{ path: 'driver', select: 'fullName email phone companyName companyIce' }, { path: 'car', select: 'name licensePlate' }] },
  { path: 'client', select: 'fullName email phone cinNumber companyName companyIce' },
  { path: 'car', select: 'name licensePlate' },
  { path: 'convertedInvoice', select: 'number status subtotal taxAmount taxRate total currency' },
  { path: 'supplier', select: 'fullName' },
]

const nextQuoteNumber = async (supplierId: string | mongoose.Types.ObjectId): Promise<string> => {
  const year = new Date().getFullYear()
  const counter = await Counter.findOneAndUpdate(
    { supplier: supplierId, name: 'quote', year },
    { $inc: { value: 1 }, $setOnInsert: { supplier: supplierId, name: 'quote', year } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  )
  if (!counter) {
    throw new Error('Unable to allocate quote number')
  }
  return `DV-${year}-${String(counter.value).padStart(6, '0')}`
}

interface TotalsResult { currency: string, subtotal: number, taxAmount: number, taxRate: number | null, taxIncluded: boolean, total: number }

const computeTotals = async (
  supplierId: string,
  body: Record<string, unknown>,
  booking?: { financialSnapshot?: { rentalTotal?: number, baseCurrency?: string } | null, price?: number } | null,
  stored?: { subtotal?: number, days?: number, dailyRate?: number, taxRate?: number | null, taxIncluded?: boolean, total?: number } | null,
): Promise<TotalsResult | { error: string }> => {
  const currency = (String(body.currency || booking?.financialSnapshot?.baseCurrency || env.BASE_CURRENCY)).toUpperCase()
  let exponent: number
  try {
    exponent = currencyExponent(currency)
  } catch {
    return { error: 'Invalid currency' }
  }

  // Wave D B20 — days/dailyRate are validated wherever they appear:
  // negative days x negative rate used to mint a positive subtotal,
  // and a negative stored pair poisoned later recomputes.
  for (const [field, raw] of [['days', body.days], ['dailyRate', body.dailyRate]] as const) {
    if (raw !== undefined && raw !== null && raw !== '') {
      const value = Number(raw)
      if (!Number.isFinite(value) || value < 0) {
        return { error: `Invalid ${field}` }
      }
    }
  }
  let subtotal: number
  if (body.subtotal !== undefined && body.subtotal !== null && body.subtotal !== '') {
    subtotal = typeof body.subtotal === 'number' ? Number(body.subtotal.toFixed(exponent)) : NaN
  } else {
    const days = body.days !== undefined && body.days !== null && body.days !== '' ? (typeof body.days === 'number' ? body.days : NaN) : stored?.days
    const dailyRate = body.dailyRate !== undefined && body.dailyRate !== null && body.dailyRate !== '' ? (typeof body.dailyRate === 'number' ? body.dailyRate : NaN) : stored?.dailyRate
    if (days !== undefined && dailyRate !== undefined && Number.isFinite(days) && Number.isFinite(dailyRate)) {
      subtotal = Number((days * dailyRate).toFixed(exponent))
    } else if (booking) {
      subtotal = Number(Number(booking.financialSnapshot?.rentalTotal || booking.price || 0).toFixed(exponent))
    } else if (stored?.subtotal !== undefined) {
      subtotal = stored.subtotal
    } else {
      return { error: 'Quote subtotal is required (subtotal, or days x dailyRate, or a linked booking)' }
    }
  }
  if (!Number.isFinite(subtotal) || subtotal < 0) {
    return { error: 'Invalid subtotal' }
  }
  // R29 — money ceiling: a 1e15 subtotal was accepted and would have
  // converted into a 1e15 invoice. Same bound on the computed total.
  if (exceedsMoneyCeiling(subtotal, currency)) {
    return { error: `Quote subtotal exceeds the maximum amount (${MAX_MONEY_AMOUNT_MAD} MAD-equivalent)` }
  }

  // PAR-01 rule, same as invoice create: an explicit taxAmount override is
  // respected verbatim (taxRate null); otherwise agency VAT computes it.
  // Devis TVA incluse/excluse: an explicit taxRate (0-100) wins over the
  // agency setting; taxIncluded=true means the entered amount (subtotal,
  // or days x dailyRate, or booking total) is the TTC price and HT/TVA
  // are derived from it in minor units so HT + TVA = TTC exactly.
  const hasExplicitTax = Object.prototype.hasOwnProperty.call(body, 'taxAmount')
    && body.taxAmount !== undefined && body.taxAmount !== null && body.taxAmount !== ''
  const hasExplicitRate = Object.prototype.hasOwnProperty.call(body, 'taxRate')
    && body.taxRate !== undefined && body.taxRate !== null && body.taxRate !== ''
  if (hasExplicitRate && (typeof body.taxRate !== 'number' || !Number.isFinite(body.taxRate) || body.taxRate < 0 || body.taxRate > 100)) {
    return { error: 'Invalid tax rate' }
  }
  if (body.taxIncluded !== undefined && typeof body.taxIncluded !== 'boolean') {
    return { error: 'Invalid taxIncluded' }
  }
  const taxIncluded = body.taxIncluded !== undefined ? body.taxIncluded : !!stored?.taxIncluded
  // Partial update naming no tax field and no new amount: keep the
  // stored HT/TVA/TTC verbatim instead of re-deriving HT from HT.
  const preserveStoredTax = !!stored && !hasExplicitTax && !hasExplicitRate
    && body.taxIncluded === undefined
    && (body.subtotal === undefined || body.subtotal === null || body.subtotal === '')
    && body.days === undefined && body.dailyRate === undefined
  if (hasExplicitTax && taxIncluded) {
    return { error: 'Invalid tax: a manual VAT amount cannot be combined with VAT included' }
  }
  let taxAmount = NaN
  let taxRate: number | null = null
  if (hasExplicitTax) {
    taxAmount = typeof body.taxAmount === 'number' ? Number(body.taxAmount.toFixed(exponent)) : NaN
  } else {
    if (preserveStoredTax && stored?.total !== undefined) {
      taxRate = stored.taxRate ?? null
      taxAmount = Number((stored.total - subtotal).toFixed(exponent))
    } else if (hasExplicitRate) {
      taxRate = body.taxRate as number
    } else if (stored && stored.taxRate !== undefined && stored.taxRate !== null && body.taxIncluded !== undefined) {
      taxRate = stored.taxRate
    } else {
      const supplier = await User.findById(supplierId).select('vatEnabled vatRate').lean()
      if (supplier?.vatEnabled) {
        taxRate = typeof supplier.vatRate === 'number' && Number.isFinite(supplier.vatRate) ? supplier.vatRate : DEFAULT_VAT_RATE
      }
    }
    if (preserveStoredTax && stored?.total !== undefined) {
      // taxAmount already set verbatim above
    } else if (taxIncluded) {
      const rate = taxRate ?? 0
      const totalMinor = toMinorUnits(subtotal, currency)
      const htMinor = rate > 0 ? Math.round((totalMinor * 100) / (100 + rate)) : totalMinor
      taxAmount = (totalMinor - htMinor) / (10 ** exponent)
      subtotal = htMinor / (10 ** exponent)
      if (taxRate === null) {
        taxRate = 0
      }
    } else if (taxRate !== null) {
      taxAmount = Number((subtotal * (taxRate / 100)).toFixed(exponent))
    } else {
      taxAmount = 0
    }
  }
  // Wave D B20 — tax above the subtotal is never a real VAT figure
  // (explicit override included); it minted wrong-tax quote PDFs and
  // converted into wrong-tax invoices.
  if (!Number.isFinite(taxAmount) || taxAmount < 0 || taxAmount > subtotal) {
    return { error: 'Invalid tax amount' }
  }
  const total = (toMinorUnits(subtotal, currency) + toMinorUnits(taxAmount, currency)) / (10 ** exponent)
  if (exceedsMoneyCeiling(total, currency)) {
    return { error: `Quote total exceeds the maximum amount (${MAX_MONEY_AMOUNT_MAD} MAD-equivalent)` }
  }
  return { currency, subtotal, taxAmount, taxRate, taxIncluded: hasExplicitTax ? false : taxIncluded, total }
}

type ResolveResult<T> = { ok: true, doc: T | null } | { ok: false, trashed?: 'booking' | 'client' | 'car' }

/** GA-PAR-22: a re-link to a trashed row refuses 409 TRASHED (the
 * resolver reports it); anything else unresolvable stays 400. Returns
 * true when the handler must stop. */
const linkRefused = <T,>(res: Response, result: ResolveResult<T>, kind: 'booking' | 'client' | 'car', notFound: string): result is Extract<ResolveResult<T>, { ok: false }> => {
  if (result.ok) return false
  if (result.trashed) {
    res.status(409).send(`TRASHED: The linked ${kind} is trashed. Restore it first.`)
  } else {
    res.status(400).send(notFound)
  }
  return true
}

const resolveBooking = async (supplierId: string, bookingId: unknown): Promise<ResolveResult<{ _id: mongoose.Types.ObjectId, supplier: mongoose.Types.ObjectId, price?: number, financialSnapshot?: { rentalTotal?: number, baseCurrency?: string } | null, status: string }>> => {
  if (bookingId === undefined || bookingId === null || bookingId === '') return { ok: true, doc: null }
  if (!mongoose.isValidObjectId(String(bookingId))) return { ok: false }
  const booking = await Booking.findOne({ _id: String(bookingId), supplier: supplierId }).select('_id supplier price financialSnapshot status deletedAt').lean()
  if (!booking) return { ok: false }
  // GA-PAR-22: a trashed booking cannot be (re-)linked to a quote.
  if (booking.deletedAt) return { ok: false, trashed: 'booking' }
  return { ok: true, doc: booking as never }
}

const resolveClient = async (supplierId: string, clientId: unknown): Promise<ResolveResult<{ _id: mongoose.Types.ObjectId }>> => {
  if (clientId === undefined || clientId === null || clientId === '') return { ok: true, doc: null }
  if (!mongoose.isValidObjectId(String(clientId))) return { ok: false }
  const client = await User.findOne({ _id: String(clientId), type: bookcarsTypes.UserType.User }).select('_id supplier deletedAt').lean()
  if (!client) return { ok: false }
  // GA-PAR-22: a trashed client cannot be (re-)linked to a quote.
  if (client.deletedAt) return { ok: false, trashed: 'client' }
  // Clients created by an agency carry its id; legacy/seeded clients carry
  // supplier null (the standing Clients-grid reality). A client owned by a
  // DIFFERENT agency is refused.
  if (client.supplier && client.supplier.toString() !== supplierId) return { ok: false }
  return { ok: true, doc: client as never }
}

const resolveCar = async (supplierId: string, carId: unknown): Promise<ResolveResult<{ _id: mongoose.Types.ObjectId }>> => {
  if (carId === undefined || carId === null || carId === '') return { ok: true, doc: null }
  if (!mongoose.isValidObjectId(String(carId))) return { ok: false }
  const car = await Car.findOne({ _id: String(carId), supplier: supplierId }).select('_id deletedAt').lean()
  if (!car) return { ok: false }
  // GA-PAR-22: a trashed car cannot be (re-)linked to a quote.
  if (car.deletedAt) return { ok: false, trashed: 'car' }
  return { ok: true, doc: car as never }
}

const cleanSnapshot = (body: Record<string, unknown>) => {
  const snap = (body.clientSnapshot || {}) as Record<string, unknown>
  const clean: Record<string, string> = {}
  for (const key of ['name', 'phone', 'cinNumber', 'companyName'] as const) {
    if (typeof snap[key] === 'string' && (snap[key] as string).trim()) {
      clean[key] = key === 'phone' ? normalizePhone(snap[key] as string) : (snap[key] as string).trim()
    } else if (typeof body[`client${key[0].toUpperCase()}${key.slice(1)}`] === 'string') {
      // tolerate flat free-entry fields too
    }
  }
  if (typeof body.clientName === 'string' && body.clientName.trim()) clean.name = body.clientName.trim()
  if (typeof body.clientPhone === 'string' && body.clientPhone.trim()) {
    clean.phone = normalizePhone(body.clientPhone)
  }
  if (typeof body.clientCinNumber === 'string' && body.clientCinNumber.trim()) clean.cinNumber = body.clientCinNumber.trim()
  if (typeof body.clientCompanyName === 'string' && body.clientCompanyName.trim()) clean.companyName = body.clientCompanyName.trim()
  // P1.6: free-entry company ICE, validated by invalidQuoteText first.
  const rawIce = typeof snap.companyIce === 'string' ? snap.companyIce
    : typeof body.clientCompanyIce === 'string' ? body.clientCompanyIce : ''
  const ice = normalizeCompanyIce(rawIce)
  if (ice) clean.companyIce = ice
  return Object.keys(clean).length ? clean : undefined
}

// R27 — over-length snapshot/carLabel text used to reach the model
// maxlength validators and 500 from the local catch (the R26 global
// ValidationError handler never sees it). Mirror the model caps
// (name/carLabel 200, phone/cinNumber 50) as a clean 400.
const invalidQuoteText = (body: Record<string, unknown>): boolean => {
  const snap = (body.clientSnapshot && typeof body.clientSnapshot === 'object' && !Array.isArray(body.clientSnapshot)
    ? body.clientSnapshot : {}) as Record<string, unknown>
  const over = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > max
  const rawIce = typeof snap.companyIce === 'string' ? snap.companyIce
    : typeof body.clientCompanyIce === 'string' ? body.clientCompanyIce : ''
  return over(snap.name, 200) || over(body.clientName, 200)
    || over(snap.phone, 50) || over(body.clientPhone, 50)
    || over(snap.cinNumber, 50) || over(body.clientCinNumber, 50)
    || over(snap.companyName, 100) || over(body.clientCompanyName, 100)
    || normalizeCompanyIce(rawIce) === null
    || over(body.carLabel, 200)
}

export const list = async (req: Request, res: Response) => {
  try {
    // R29 (gap-hunt #5) - one bounded server page (house paged
    // shape, fines sibling): quotes grow with every devis ever
    // issued and never archive, so the whole history must never
    // ship in one response. Status/keyword filters run in the
    // query across every page; _id breaks createdAt ties so pages
    // cannot overlap or skip a row.
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      res.status(400).send(parsed.error); return
    }
    const pagination = parsed.pagination || { page: 1, size: DEFAULT_PAGE_SIZE }
    const query: Record<string, unknown> = { ...scope(req) }
    if (req.query.status !== undefined && req.query.status !== '') {
      if (!Object.values(bookcarsTypes.QuoteStatus).includes(req.query.status as bookcarsTypes.QuoteStatus)) {
        res.status(400).send('Invalid quote status filter'); return
      }
      query.status = req.query.status
    }
    if (req.query.keyword !== undefined && req.query.keyword !== '') {
      if (typeof req.query.keyword !== 'string' || req.query.keyword.trim().length > 100) {
        res.status(400).send('Invalid quote keyword filter'); return
      }
      const keyword = req.query.keyword.trim()
      if (keyword) {
        const regex = { $regex: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' }
        // The admin search matched number / client / car / contract
        // label client-side; server-side the populated names resolve
        // to id sets first so the search still spans every page.
        const supplierScope = query.supplier ? { supplier: query.supplier } : {}
        const [clients, cars, bookings] = await Promise.all([
          User.find({ $or: [{ fullName: regex }, { companyName: regex }, { email: regex }] }).select('_id').lean(),
          Car.find({ ...supplierScope, $or: [{ name: regex }, { licensePlate: regex }] }).select('_id').lean(),
          Booking.find({ ...supplierScope, reference: regex }).select('_id').lean(),
        ])
        query.$or = [
          { number: regex },
          { 'clientSnapshot.name': regex },
          { 'clientSnapshot.companyName': regex },
          { carLabel: regex },
          { client: { $in: clients.map((row) => row._id) } },
          { car: { $in: cars.map((row) => row._id) } },
          { booking: { $in: bookings.map((row) => row._id) } },
        ]
      }
    }
    const [total, quotes] = await Promise.all([
      Quote.countDocuments(query),
      Quote.find(query).sort({ createdAt: -1, _id: -1 })
        .skip(paginationSkip(pagination)).limit(pagination.size)
        .populate(populate).lean(),
    ])
    res.json(pagedResponse(quotes, total, pagination))
  } catch (err) {
    logger.error('[quote.list]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const getOne = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const quote = await Quote.findOne({ _id: req.params.id, ...scope(req) }).populate(populate)
    if (!quote) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (quote.supplier as { _id?: unknown } | undefined)?._id?.toString() || quote.supplier?.toString(), 'quote:access')
    res.json(quote)
  } catch (err) {
    logger.error('[quote.getOne]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user
    const body = (req.body || {}) as Record<string, unknown>
    let supplierId = user?.type === bookcarsTypes.UserType.Admin ? req.body?.supplier : agencySupplierId(req)
    // Form-error sweep 23 Dec: admin quote-create sends no supplier.
    // A linked booking/car names its agency — derive it. A free
    // quote (no booking/car) still needs an explicit agency selector.
    if (user?.type === bookcarsTypes.UserType.Admin && !mongoose.isValidObjectId(supplierId)) {
      if (mongoose.isValidObjectId(body.booking)) {
        const owner = await Booking.findById(body.booking as string).select('supplier').lean()
        supplierId = owner?.supplier?.toString()
      }
      if (!mongoose.isValidObjectId(supplierId) && mongoose.isValidObjectId(body.car)) {
        const owner = await Car.findById(body.car as string).select('supplier').lean()
        supplierId = (owner as { supplier?: unknown } | null)?.supplier?.toString()
      }
      if (mongoose.isValidObjectId(supplierId)) {
        await logAdminResourceAccess(req, supplierId, 'quote:create')
      }
    }
    if (!user || !mongoose.isValidObjectId(supplierId)) {
      res.status(400).send('Invalid quote'); return
    }
    if (invalidQuoteText(body)) {
      res.status(400).send('Invalid quote')
      return
    }

    const bookingRes = await resolveBooking(String(supplierId), body.booking)
    if (linkRefused(res, bookingRes, 'booking', 'Linked booking not found for this agency')) return
    const clientRes = await resolveClient(String(supplierId), body.client)
    if (linkRefused(res, clientRes, 'client', 'Linked client not found for this agency')) return
    const carRes = await resolveCar(String(supplierId), body.car)
    if (linkRefused(res, carRes, 'car', 'Linked car not found for this agency')) return

    // R23 — days/dailyRate must be JSON numbers when supplied.
    if ((body.days !== undefined && body.days !== null && body.days !== '' && (typeof body.days !== 'number' || !Number.isFinite(body.days) || body.days < 0))
      || (body.dailyRate !== undefined && body.dailyRate !== null && body.dailyRate !== '' && (typeof body.dailyRate !== 'number' || !Number.isFinite(body.dailyRate) || body.dailyRate < 0))) {
      res.status(400).send('Invalid quote'); return
    }
    const totals = await computeTotals(String(supplierId), body, bookingRes.doc)
    if ('error' in totals) { res.status(400).send(totals.error); return }

    const number = await nextQuoteNumber(supplierId)
    const quote = await Quote.create({
      supplier: supplierId,
      number,
      status: bookcarsTypes.QuoteStatus.Draft,
      currency: totals.currency,
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      taxRate: totals.taxRate,
      taxIncluded: totals.taxIncluded,
      total: totals.total,
      booking: bookingRes.doc ? bookingRes.doc._id : undefined,
      client: clientRes.doc ? clientRes.doc._id : undefined,
      clientSnapshot: cleanSnapshot(body),
      car: carRes.doc ? carRes.doc._id : undefined,
      carLabel: typeof body.carLabel === 'string' && body.carLabel.trim() ? body.carLabel.trim() : undefined,
      days: body.days !== undefined && body.days !== null && body.days !== '' ? (typeof body.days === 'number' ? body.days : NaN) : undefined,
      dailyRate: body.dailyRate !== undefined && body.dailyRate !== null && body.dailyRate !== '' ? (typeof body.dailyRate === 'number' ? body.dailyRate : NaN) : undefined,
      createdBy: user._id ? new mongoose.Types.ObjectId(user._id) : undefined,
      issuedBy: user._id ? new mongoose.Types.ObjectId(user._id) : undefined,
    })
    await quote.populate(populate)
    res.status(201).json(quote)
  } catch (err) {
    logger.error('[quote.create]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const quote = await Quote.findOne({ _id: req.params.id, ...scope(req) })
    if (!quote) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (quote.supplier as { _id?: unknown } | undefined)?._id?.toString() || quote.supplier?.toString(), 'quote:access')
    if (quote.status !== bookcarsTypes.QuoteStatus.Draft) {
      res.status(409).send('Only draft quotes can be edited'); return
    }
    const supplierId = quote.supplier.toString()
    const body = (req.body || {}) as Record<string, unknown>
    if (invalidQuoteText(body)) {
      res.status(400).send('Invalid quote')
      return
    }

    const bookingRes = body.booking !== undefined ? await resolveBooking(supplierId, body.booking) : undefined
    if (bookingRes && linkRefused(res, bookingRes, 'booking', 'Linked booking not found for this agency')) return
    const clientRes = body.client !== undefined ? await resolveClient(supplierId, body.client) : undefined
    if (clientRes && linkRefused(res, clientRes, 'client', 'Linked client not found for this agency')) return
    const carRes = body.car !== undefined ? await resolveCar(supplierId, body.car) : undefined
    if (carRes && linkRefused(res, carRes, 'car', 'Linked car not found for this agency')) return

    const effectiveBooking = bookingRes !== undefined
      ? bookingRes.doc
      : (quote.booking ? await Booking.findById(quote.booking).select('_id supplier price financialSnapshot status deletedAt').lean() : null)
    // R23 — days/dailyRate must be JSON numbers when supplied.
    if ((body.days !== undefined && body.days !== null && body.days !== '' && (typeof body.days !== 'number' || !Number.isFinite(body.days) || body.days < 0))
      || (body.dailyRate !== undefined && body.dailyRate !== null && body.dailyRate !== '' && (typeof body.dailyRate !== 'number' || !Number.isFinite(body.dailyRate) || body.dailyRate < 0))) {
      res.status(400).send('Invalid quote'); return
    }
    const totals = await computeTotals(supplierId, body, effectiveBooking as never, { subtotal: quote.subtotal, days: quote.days, dailyRate: quote.dailyRate, taxRate: quote.taxRate, taxIncluded: quote.taxIncluded, total: quote.total })
    if ('error' in totals) { res.status(400).send(totals.error); return }

    if (bookingRes !== undefined) quote.booking = bookingRes.doc ? bookingRes.doc._id : undefined
    if (clientRes !== undefined) quote.client = clientRes.doc ? clientRes.doc._id : undefined
    if (body.clientSnapshot !== undefined || body.clientName !== undefined) quote.clientSnapshot = cleanSnapshot(body) as never
    if (carRes !== undefined) quote.car = carRes.doc ? carRes.doc._id : undefined
    if (body.carLabel !== undefined) quote.carLabel = typeof body.carLabel === 'string' && body.carLabel.trim() ? body.carLabel.trim() : undefined
    if (body.days !== undefined) {
      quote.days = body.days === null || body.days === '' ? undefined : (typeof body.days === 'number' ? body.days : NaN)
    }
    if (body.dailyRate !== undefined) {
      quote.dailyRate = body.dailyRate === null || body.dailyRate === '' ? undefined : (typeof body.dailyRate === 'number' ? body.dailyRate : NaN)
    }
    quote.currency = totals.currency
    quote.subtotal = totals.subtotal
    quote.taxAmount = totals.taxAmount
    quote.taxRate = totals.taxRate
    quote.taxIncluded = totals.taxIncluded
    quote.total = totals.total
    // Full-proc B: only a still-Draft quote may be edited — a quote
    // sent/accepted between load and save must not have its amounts
    // rewritten under the client.
    const savedQuote = await Quote.findOneAndUpdate(
      { _id: quote._id, status: bookcarsTypes.QuoteStatus.Draft },
      {
        $set: {
          booking: quote.booking, client: quote.client, clientSnapshot: quote.clientSnapshot,
          car: quote.car, carLabel: quote.carLabel, days: quote.days, dailyRate: quote.dailyRate,
          currency: quote.currency, subtotal: quote.subtotal, taxAmount: quote.taxAmount,
          taxRate: quote.taxRate, taxIncluded: quote.taxIncluded, total: quote.total,
        },
      },
      { new: true },
    )
    if (!savedQuote) {
      res.status(409).send('Only draft quotes can be edited')
      return
    }
    Object.assign(quote, savedQuote.toObject())
    await quote.populate(populate)
    res.json(quote)
  } catch (err) {
    logger.error('[quote.update]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const QUOTE_TRANSITIONS: Record<string, string[]> = {
  [bookcarsTypes.QuoteStatus.Draft]: [bookcarsTypes.QuoteStatus.Sent, bookcarsTypes.QuoteStatus.Expired],
  [bookcarsTypes.QuoteStatus.Sent]: [bookcarsTypes.QuoteStatus.Accepted, bookcarsTypes.QuoteStatus.Expired],
  // Full-process 25 Dec 2026: an accepted quote whose client then
  // declines (or whose booking is cancelled) was a dead end — it
  // could neither convert nor close, and sat Accepted forever.
  // Expiring it is the honest close; converted stays terminal.
  [bookcarsTypes.QuoteStatus.Accepted]: [bookcarsTypes.QuoteStatus.Expired],
  [bookcarsTypes.QuoteStatus.Expired]: [],
  [bookcarsTypes.QuoteStatus.Converted]: [],
}

export const transition = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const quote = await Quote.findOne({ _id: req.params.id, ...scope(req) })
    if (!quote) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (quote.supplier as { _id?: unknown } | undefined)?._id?.toString() || quote.supplier?.toString(), 'quote:access')
    const target = String(req.body?.status || '')
    const allowed = QUOTE_TRANSITIONS[quote.status] || []
    if (!allowed.includes(target)) {
      res.status(409).send(`Illegal quote transition: ${quote.status} -> ${target || '(none)'}`); return
    }
    // Full-proc B: conditional transition — two taps racing
    // (sent vs expired) must not both succeed last-writer-wins.
    const moved = await Quote.findOneAndUpdate(
      { _id: quote._id, status: quote.status },
      { $set: { status: target } },
      { new: true },
    )
    if (!moved) {
      res.status(409).send('QUOTE_TRANSITION_CONFLICT: This quote changed while updating. Reload and retry.')
      return
    }
    await moved.populate(populate)
    res.json(moved)
  } catch (err) {
    logger.error('[quote.transition]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}

export const convert = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.sendStatus(404); return
    }
    const quote = await Quote.findOne({ _id: req.params.id, ...scope(req) })
    if (!quote) {
      res.sendStatus(404); return
    }
    await logAdminResourceAccess(req, (quote.supplier as { _id?: unknown } | undefined)?._id?.toString() || quote.supplier?.toString(), 'quote:access')

    // Idempotent: a converted quote returns its existing invoice.
    if (quote.status === bookcarsTypes.QuoteStatus.Converted && quote.convertedInvoice) {
      const invoice = await Invoice.findById(quote.convertedInvoice)
      await quote.populate(populate)
      res.json({ quote, invoice })
      return
    }
    if (quote.status !== bookcarsTypes.QuoteStatus.Accepted
      && quote.status !== bookcarsTypes.QuoteStatus.Converted) {
      res.status(409).send('Only accepted quotes can be converted to an invoice'); return
    }
    if (!quote.booking) {
      res.status(400).send('Quote has no linked booking: an invoice requires a booking. Link a booking to the quote before converting.'); return
    }
    const booking = await Booking.findOne({ _id: quote.booking, supplier: quote.supplier }).select('_id supplier price financialSnapshot status deletedAt')
    if (!booking || [bookcarsTypes.BookingStatus.Void, bookcarsTypes.BookingStatus.Cancelled].includes(booking.status)) {
      res.status(404).send('Contract not found'); return
    }
    // GA-PAR-22: converting a quote whose booking is trashed would
    // create an invoice against a trashed contract — refuse 409.
    if (booking.deletedAt) {
      res.status(409).send('TRASHED: This booking is trashed and cannot be modified. Restore it first.'); return
    }

    // R16 P3-6 — stickiness: if a previous convert created this
    // quote's invoice but the quote save then failed (or a concurrent
    // convert won), the retry used to 409 forever on the active
    // invoice and the quote never marked converted. Recognise the
    // quote's OWN active invoice — stamped sourceQuote on creation,
    // or, for pre-fix invoices, an exact verbatim totals match (the
    // conversion copies subtotal/tax/total/currency exactly) — and
    // finish marking the quote converted. An active invoice that is
    // NOT this quote's still 409s below, as before.
    const quoteCurrency = String(quote.currency || '').toUpperCase()
    const isOwnInvoice = (invoice: {
      sourceQuote?: mongoose.Types.ObjectId | string | null, currency?: string,
      subtotal?: number, taxAmount?: number, total?: number, taxOverride?: boolean,
    }): boolean => {
      if (invoice.sourceQuote) {
        return invoice.sourceQuote.toString() === quote._id.toString()
      }
      try {
        // Quote conversion always passes the tax explicitly
        // (taxOverride); an auto-draft with coincidentally equal
        // totals is not this quote's invoice.
        return invoice.taxOverride === true
          && String(invoice.currency || '').toUpperCase() === quoteCurrency
          && toMinorUnits(Number(invoice.subtotal || 0), quoteCurrency) === toMinorUnits(Number(quote.subtotal || 0), quoteCurrency)
          && toMinorUnits(Number(invoice.taxAmount || 0), quoteCurrency) === toMinorUnits(Number(quote.taxAmount || 0), quoteCurrency)
          && toMinorUnits(Number(invoice.total || 0), quoteCurrency) === toMinorUnits(Number(quote.total || 0), quoteCurrency)
      } catch {
        return false
      }
    }
    const finishConversion = async (invoice: { _id: mongoose.Types.ObjectId }, statusCode: number) => {
      quote.status = bookcarsTypes.QuoteStatus.Converted
      quote.convertedInvoice = invoice._id
      await quote.save()
      await quote.populate(populate)
      res.status(statusCode).json({ quote, invoice })
    }
    const existingActive = await findActiveInvoice(booking._id, quote.supplier)
    if (existingActive && isOwnInvoice(existingActive)) {
      await finishConversion(existingActive, 200)
      return
    }
    if (quote.status === bookcarsTypes.QuoteStatus.Converted) {
      // Converted but its invoice is gone/void and no own active
      // invoice exists: nothing truthful to return or recreate here.
      res.status(409).send('This quote is already converted but its invoice is no longer active'); return
    }

    // Wave D B20 — converting a quote whose total undercuts (or
    // exceeds) the booking's receivable total by at/above the
    // approval threshold is a price override: it needs the same
    // second person as any other override. Below the threshold the
    // quote total stands as staff discretion, as before.
    // R16 P3-6 — the approval is tied to THIS quote+booking
    // (subjectType 'quote-convert', subject '<quoteId>:<bookingId>'),
    // not any booking-subject approval, and it is CONSUMED by the
    // successful conversion (single-use; a consumed approval never
    // gates a later conversion). Approvals opened under the old
    // generic 'booking' subject no longer count — a fresh request is
    // opened below so the manager approves this exact conversion.
    const receivable = await getContractReceivable(booking as never)
    // Full-proc B: a foreign-currency quote skipped the approval
    // gate entirely (diff compared only on currency match) and
    // converted into a foreign invoice against a MAD contract.
    // Refuse plainly: re-issue the quote in the contract currency.
    if (quoteCurrency !== receivable.currency) {
      res.status(409).send(`QUOTE_CURRENCY_MISMATCH: This quote is in ${quoteCurrency} but the contract is in ${receivable.currency}. Re-issue the quote in ${receivable.currency} before converting.`)
      return
    }
    const bookingTotal = receivable.rentalTotalInclVat
    const diff = Math.abs(Number(quote.total || 0) - bookingTotal)
    let gateApprovalId: mongoose.Types.ObjectId | undefined
    if (quoteCurrency === receivable.currency && approvalRequiredFor(diff, quoteCurrency)) {
      const subject = `${quote._id.toString()}:${booking._id.toString()}`
      const gate = await findLatestApproval(quote.supplier, 'quote-convert', subject)
      const approved = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved
        && !(gate as { consumedAt?: Date }).consumedAt
        && (gate.amount || 0) >= diff
      if (!approved) {
        const insufficient = !!gate && gate.status === bookcarsTypes.ApprovalDecision.Approved
          && !(gate as { consumedAt?: Date }).consumedAt
        if (!gate || gate.status === bookcarsTypes.ApprovalDecision.Rejected || insufficient
          || (gate as { consumedAt?: Date }).consumedAt) {
          await produceApprovalRequest({
            supplier: quote.supplier,
            subjectType: 'quote-convert',
            subject,
            amount: diff,
            currency: quoteCurrency,
            requestedBy: req.user?._id,
            reasonCode: 'quote-convert',
            reasonParams: { number: quote.number || '', quoteTotal: quote.total || 0, bookingTotal, diff, currency: quoteCurrency },
            reason: `Quote ${quote.number} total ${quote.total} ${quoteCurrency} differs from booking total ${bookingTotal} ${receivable.currency} by ${diff} ${quoteCurrency} on conversion`,
          })
        }
        res.status(409).send(`QUOTE_CONVERT_APPROVAL_REQUIRED: This quote total differs from the booking total by ${diff} ${quoteCurrency}; converting it needs approval by the agency manager/owner first. An approval request has been opened.`)
        return
      }
      gateApprovalId = gate._id as mongoose.Types.ObjectId
    }
    let invoice
    try {
      invoice = await createInvoiceForBooking(
        { _id: booking._id, supplier: booking.supplier, price: booking.price, financialSnapshot: booking.financialSnapshot, status: booking.status },
        {
          subtotal: quote.subtotal, taxAmount: quote.taxAmount, taxRate: quote.taxRate,
          taxIncluded: !!quote.taxIncluded,
          currency: quote.currency, sourceQuoteId: quote._id,
        },
      )
    } catch (err) {
      if (err instanceof InvoiceCreationError && err.code === 'ACTIVE_INVOICE_EXISTS') {
        // R16 P3-6 — a concurrent convert may have created this
        // quote's invoice between the check above and creation:
        // finish marking converted instead of sticking on 409.
        const raced = await findActiveInvoice(booking._id, quote.supplier)
        if (raced && isOwnInvoice(raced)) {
          await finishConversion(raced, 200)
          return
        }
        res.status(409).send('An active invoice already exists for this contract'); return
      }
      // F7 / W3 B-3 — a quote whose tax does not validate (e.g. a
      // taxAmount that does not match its taxRate) is refused with
      // 400 rather than converting into a wrong-tax invoice.
      if (err instanceof InvoiceCreationError && err.code === 'INVALID_TAX') {
        res.status(400).send(err.message || 'Invalid tax amount'); return
      }
      throw err
    }
    // R16 P3-6 — consume the approval that gated this conversion
    // (best-effort stamp after the invoice exists; the subject tie
    // already prevents reuse for any other quote/booking).
    if (gateApprovalId) {
      await consumeApproval(gateApprovalId, req.user?._id, `quote-convert:${quote._id.toString()}:${invoice._id.toString()}`)
        .catch((consumeErr) => logger.error('[quote.convert] approval consumption failed', consumeErr))
    }
    await finishConversion(invoice, 201)
  } catch (err) {
    logger.error('[quote.convert]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const getQuotePdf = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.sendStatus(404); return }
    const quote = await Quote.findOne({ _id: req.params.id, ...scope(req) })
    if (!quote) { res.sendStatus(404); return }
    await logAdminResourceAccess(req, (quote.supplier as { _id?: unknown } | undefined)?._id?.toString() || quote.supplier?.toString(), 'quote:access')
    const [supplier, booking, client, car] = await Promise.all([
      User.findById(quote.supplier)
        .select('fullName email phone ice registreCommerce identifiantFiscal patente rib fiscalAddress city printSettings language')
        .lean(),
      quote.booking
        ? Booking.findById(quote.booking).populate([
          { path: 'driver', select: 'fullName email phone cinNumber companyName companyIce' },
          { path: 'car', select: 'name licensePlate' },
        ]).lean()
        : Promise.resolve(null),
      quote.client ? User.findById(quote.client).select('fullName phone cinNumber companyName companyIce').lean() : Promise.resolve(null),
      quote.car ? Car.findById(quote.car).select('name licensePlate').lean() : Promise.resolve(null),
    ])
    const bookingForPdf = booking || (car || client || quote.carLabel || quote.clientSnapshot
      ? {
        driver: client ? { fullName: client.fullName, phone: client.phone, cinNumber: client.cinNumber, companyName: client.companyName, companyIce: client.companyIce } : undefined,
        car: car ? { name: car.name, licensePlate: car.licensePlate } : undefined,
      }
      : null)
    const buffer = await renderInvoicePdf({
      kind: 'quote',
      invoice: {
        number: quote.number,
        status: quote.status,
        currency: quote.currency,
        subtotal: quote.subtotal,
        taxAmount: quote.taxAmount,
        taxRate: quote.taxRate,
        total: quote.total,
        paidAmount: 0,
        issuedAt: quote.createdAt,
      },
      supplier: supplier as never,
      booking: bookingForPdf as never,
      clientName: !booking && !client ? quote.clientSnapshot?.name : undefined,
      clientPhone: !booking && !client ? quote.clientSnapshot?.phone : undefined,
      clientCin: !booking && !client ? quote.clientSnapshot?.cinNumber : undefined,
      clientCompanyName: quote.clientSnapshot?.companyName,
      clientCompanyIce: quote.clientSnapshot?.companyIce,
      days: quote.days,
      dailyRate: quote.dailyRate,
      printSettings: resolvePrintSettings((supplier as { printSettings?: never } | null)?.printSettings),
      carLabel: !booking && !car ? quote.carLabel : undefined,
    })
    res.type('application/pdf')
      .set('Cache-Control', 'private, no-store')
      .set('Content-Disposition', `attachment; filename="quote-${quote.number || quote._id}.pdf"`)
      .send(buffer)
  } catch (err) {
    logger.error('[quote.getQuotePdf]', err); sendCaughtError(res, err, tDefault('ERROR'))
  }
}
