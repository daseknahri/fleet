import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import * as env from '../config/env.config'
import { buildDocumentRecap, documentRecapLines } from './documentRecap'
import type { ResolvedPrintSettings } from './printSettings'

/**
 * GA-PAR-03 â€” invoice PDF renderer (generate-on-demand).
 *
 * Pure renderer: invoice record (+ populated supplier / booking) -> PDF
 * Buffer. No file is stored and no collection is written; the route streams
 * the buffer. Mirrors the contract-snapshot PDF discipline in
 * contractOperationController (pdf-lib, Helvetica, single text block).
 *
 * Money discipline: HT / TVA / TTC and the amount received are displayed
 * exactly as stored on the invoice record (PAR-01 computed them at create
 * time). The renderer NEVER recomputes VAT.
 *
 * Stamp (N7): the renderer accepts an optional stamp image buffer
 * (PNG/JPG). No stamp field or upload exists in the product today, so no
 * caller passes one in this item; when none is given the document is
 * generated cleanly with no placeholder artefact.
 */

export interface InvoicePdfSupplier {
  fullName?: string
  email?: string
  phone?: string
  ice?: string
  registreCommerce?: string
  identifiantFiscal?: string
  patente?: string
  rib?: string
  fiscalAddress?: string
  city?: string
}

export interface InvoicePdfDriver {
  fullName?: string
  email?: string
  phone?: string
  cinNumber?: string
  companyName?: string
  companyIce?: string
}

export interface InvoicePdfCar {
  name?: string
  licensePlate?: string
}

export interface InvoicePdfBooking {
  _id?: unknown
  reference?: string
  driver?: InvoicePdfDriver | string
  car?: InvoicePdfCar | string
  deletedAt?: Date | string | null
}

export interface InvoicePdfInvoice {
  _id?: unknown
  number?: string
  status?: string
  currency: string
  subtotal: number
  taxAmount: number
  taxRate?: number | null
  total: number
  paidAmount?: number
  paymentStatus?: string
  issuedAt?: Date | string
}

export interface InvoicePdfInput {
  invoice: InvoicePdfInvoice
  supplier?: InvoicePdfSupplier | null
  booking?: InvoicePdfBooking | null
  stampImage?: Buffer | Uint8Array | null
  /**
   * GA-PAR-05: document kind. 'invoice' (default) renders exactly the
   * PAR-03 invoice document. 'quote' renders a DEVIS: the quote's own
   * DV- number, no fiscal-number claim, and the TVA line mirrors the
   * quote record's stored taxAmount (never recomputed).
   */
  kind?: 'invoice' | 'quote'
  /** Free-entry client (quotes without a registered client/booking). */
  clientName?: string
  clientPhone?: string
  clientCin?: string
  /** Car-Pro R2 (P1.6): company client identity. On an issued invoice
   *  this is the frozen clientSnapshot; on a devis the snapshot or the
   *  registered client's company fields. */
  clientCompanyName?: string
  clientCompanyIce?: string
  /** Car-Pro R2 (P1.13): devis rental line for the side recap. */
  days?: number | null
  dailyRate?: number | null
  /** Car-Pro R2 (P1.12): print settings subset for documents. Copies,
   *  footer code and review link apply; price masking never applies
   *  to a fiscal invoice/devis (amounts must stay readable). */
  printSettings?: ResolvedPrintSettings
  /** Free-entry vehicle label (quotes without a registered car). */
  carLabel?: string
  /**
   * OpFix26 A: when the invoice's booking is in Trash, the caller
   * passes the stamp text (moneyTruth.invoicePdfTrashedNotice). The
   * issued invoice remains a fiscal document, so it still renders -
   * but never as a clean live invoice.
   */
  trashedNotice?: string | null
}

// pdf-lib's standard Helvetica encodes WinAnsi only: fold common typographic
// characters and drop anything outside Latin-1 so agency/client names with
// accents survive while exotic glyphs degrade instead of throwing.
const sanitize = (value: unknown): string => String(value ?? '')
  .replace(/â€”/g, '-')
  .replace(/â€“/g, '-')
  .replace(/â€™/g, "'")
  .replace(/â€˜/g, "'")
  .replace(/â€œ/g, '"')
  .replace(/â€/g, '"')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')

const money = (amount: number, currency: string): string => `${Number(amount || 0).toFixed(2)} ${currency}`

const asObject = <T,>(value: T | string | undefined | null): T | undefined => (
  value && typeof value === 'object' ? value as T : undefined
)

export const renderInvoicePdf = async ({ invoice, supplier, booking, stampImage, kind, clientName, clientPhone, clientCin, clientCompanyName, clientCompanyIce, days, dailyRate, printSettings, carLabel, trashedNotice }: InvoicePdfInput): Promise<Buffer> => {
  const isQuote = kind === 'quote'
  const currency = (invoice.currency || 'MAD').toUpperCase()
  const driver = asObject<InvoicePdfDriver>(booking?.driver)
  const car = asObject<InvoicePdfCar>(booking?.car)
  const paidAmount = Number(invoice.paidAmount || 0)
  const remaining = Number((invoice.total - paidAmount).toFixed(2))

  const lines: string[] = isQuote
    ? [
      `${env.WEBSITE_NAME} - DEVIS`,
      `Quote number: ${invoice.number || '-'}`,
      `Date: ${invoice.issuedAt ? new Date(invoice.issuedAt).toISOString() : '-'}`,
      `Status: ${invoice.status || ''}`,
      '',
      'Agency:',
      supplier?.fullName || '-',
    ]
    : [
      `${env.WEBSITE_NAME} - Invoice`,
      `Invoice number: ${invoice.number || '-'}`,
      `Issued: ${invoice.issuedAt ? new Date(invoice.issuedAt).toISOString() : '-'}`,
      `Status: ${invoice.status || ''}`,
      '',
      'Agency:',
      supplier?.fullName || '-',
    ]
  if (trashedNotice) lines.push('', `*** ${trashedNotice} ***`)
  if (supplier?.fiscalAddress) lines.push(`Address: ${supplier.fiscalAddress}`)
  if (supplier?.city) lines.push(`City: ${supplier.city}`)
  if (supplier?.phone) lines.push(`Phone: ${supplier.phone}`)
  if (supplier?.email) lines.push(`Email: ${supplier.email}`)
  // Fiscal identity (PAR-01) â€” values printed byte-identical to the record.
  if (supplier?.ice) lines.push(`ICE: ${supplier.ice}`)
  if (supplier?.registreCommerce) lines.push(`RC: ${supplier.registreCommerce}`)
  if (supplier?.identifiantFiscal) lines.push(`IF: ${supplier.identifiantFiscal}`)
  if (supplier?.patente) lines.push(`Patente: ${supplier.patente}`)
  if (supplier?.rib) lines.push(`RIB: ${supplier.rib}`)

  lines.push('', 'Client:')
  lines.push(driver?.fullName || clientName || '-')
  const companyName = clientCompanyName || driver?.companyName
  const companyIce = clientCompanyIce || driver?.companyIce
  if (companyName) lines.push(`Societe: ${companyName}`)
  if (companyIce) lines.push(`ICE client: ${companyIce}`)
  if (driver?.email) lines.push(`Email: ${driver.email}`)
  if (driver?.phone || clientPhone) lines.push(`Phone: ${driver?.phone || clientPhone}`)
  if (driver?.cinNumber || clientCin) lines.push(`CIN: ${driver?.cinNumber || clientCin}`)

  lines.push('', 'Vehicle:')
  lines.push(car?.name || carLabel || '-')
  if (car?.licensePlate) lines.push(`Plate: ${car.licensePlate}`)
  if (booking) lines.push(`Contract: ${booking.reference || booking._id || '-'}`)

  const recap = buildDocumentRecap({
    subtotal: invoice.subtotal,
    taxAmount: invoice.taxAmount,
    taxRate: invoice.taxRate,
    total: invoice.total,
    days,
    dailyRate,
  })
  if (isQuote) {
    lines.push(
      '',
      'Lines:',
      `Rental: ${money(invoice.subtotal, currency)}`,
      '',
      ...documentRecapLines(recap, currency),
    )
  } else {
    // Full-SAAS 2026-12-24 (Track A): stored issue-time lines (rent,
    // approved charges, deposit kept/returned) + rental period.
    const stored = (invoice as { lines?: Array<{ kind: string, label: string, amount: number }>, rentalPeriod?: { from?: Date | string, to?: Date | string } }).lines
    const period = (invoice as { rentalPeriod?: { from?: Date | string, to?: Date | string } }).rentalPeriod
    if (period?.from || period?.to) {
      lines.push(`Rental period: ${period.from ? new Date(period.from).toISOString().slice(0, 10) : '-'} to ${period.to ? new Date(period.to).toISOString().slice(0, 10) : '-'}`)
    }
    lines.push(
      '',
      'Lines:',
      ...(stored && stored.length > 0
        ? stored.map((l) => `${l.label}: ${money(l.amount, currency)}`)
        : [`Rental: ${money(invoice.subtotal, currency)}`]),
      '',
      ...documentRecapLines(recap, currency),
      `Amount received: ${money(paidAmount, currency)}`,
      `Remaining: ${money(remaining, currency)}`,
    )
  }

  if (printSettings?.reviewLink) { lines.push('', `Avis / Review: ${printSettings.reviewLink}`) }
  if (printSettings?.footerCode) { lines.push('', printSettings.footerCode) }

  const pdf = await PDFDocument.create()
  const page = pdf.addPage([612, 792])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  page.drawText(sanitize(lines.join('\n')), {
    x: 36, y: 756, size: 10, font, color: rgb(0.1, 0.1, 0.1), maxWidth: 540, lineHeight: 14,
  })

  if (stampImage && stampImage.length > 0) {
    try {
      let image
      try {
        image = await pdf.embedPng(stampImage)
      } catch {
        image = await pdf.embedJpg(stampImage)
      }
      const width = 120
      const height = (image.height / image.width) * width
      page.drawImage(image, { x: 612 - 36 - width, y: 36, width, height })
    } catch {
      // A corrupt stamp buffer must never break invoice generation.
    }
  }

  // Car-Pro R2 (P1.12): 2 copies = the same document twice in one PDF
  // (agency copy + client copy), never a second fiscal number.
  if (printSettings?.copies === 2) {
    const [copy] = await pdf.copyPages(pdf, [0])
    pdf.addPage(copy)
  }
  const bytes = await pdf.save()
  return Buffer.from(bytes)
}

export default renderInvoicePdf
