import { PDFDocument } from 'pdf-lib'
import * as env from '../config/env.config'
import { buildDocumentRecap, documentRecapLines } from './documentRecap'
import { PdfLocale, PdfTextLine, drawPdfLines, resolvePdfLocale } from './pdfText'
import type { ResolvedPrintSettings } from './printSettings'

/**
 * GA-PAR-03 — invoice PDF renderer (generate-on-demand).
 *
 * Pure renderer: invoice record (+ populated supplier / booking) -> PDF
 * Buffer. No file is stored and no collection is written; the route streams
 * the buffer.
 *
 * Money discipline: HT / TVA / TTC and the amount received are displayed
 * exactly as stored on the invoice record (PAR-01 computed them at create
 * time). The renderer NEVER recomputes VAT.
 *
 * Stamp (N7): the renderer accepts an optional stamp image buffer
 * (PNG/JPG). No stamp field or upload exists in the product today, so no
 * caller passes one in this item; when none is given the document is
 * generated cleanly with no placeholder artefact.
 *
 * R27 P0 (gap-hunt #2): Arabic identity no longer deletes. Lines are
 * drawn through pdfText (embedded Amiri + reshaper/bidi for Arabic
 * runs, Helvetica for Latin runs — the contract PDF solution), long
 * invoices paginate instead of clipping off one page, 2-copy mode
 * duplicates every page, and labels localize fr/ar/en by agency
 * language (default fr; es added R28 #8). Arabic label wording is a plain translation
 * of the fr labels and joins the native-Arabic check already owed;
 * no fiscal wording is invented (ICE/RC/IF/Patente/RIB and the stored
 * figures print byte-identical).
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
  /** Agency language (User.language) — drives label locale. */
  language?: string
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
  /** R27: explicit label locale; defaults to the agency language. */
  locale?: PdfLocale
}

const LABELS: Record<PdfLocale, Record<string, string>> = {
  fr: {
    invoice: 'Facture',
    quote: 'DEVIS',
    invoiceNumber: 'Numero de facture',
    quoteNumber: 'Numero de devis',
    issued: 'Emise le',
    date: 'Date',
    status: 'Statut',
    agency: 'Agence',
    address: 'Adresse',
    city: 'Ville',
    phone: 'Telephone',
    email: 'Email',
    patente: 'Patente',
    client: 'Client',
    company: 'Societe',
    companyIce: 'ICE client',
    cin: 'CIN',
    vehicle: 'Vehicule',
    plate: 'Immatriculation',
    contract: 'Contrat',
    rentalPeriod: 'Periode de location',
    to: 'au',
    lines: 'Lignes',
    rental: 'Location',
    amountReceived: 'Montant recu',
    remaining: 'Reste a payer',
    review: 'Avis / Review',
  },
  en: {
    invoice: 'Invoice',
    quote: 'DEVIS',
    invoiceNumber: 'Invoice number',
    quoteNumber: 'Quote number',
    issued: 'Issued',
    date: 'Date',
    status: 'Status',
    agency: 'Agency',
    address: 'Address',
    city: 'City',
    phone: 'Phone',
    email: 'Email',
    patente: 'Patente',
    client: 'Client',
    company: 'Company',
    companyIce: 'Client ICE',
    cin: 'CIN',
    vehicle: 'Vehicle',
    plate: 'Plate',
    contract: 'Contract',
    rentalPeriod: 'Rental period',
    to: 'to',
    lines: 'Lines',
    rental: 'Rental',
    amountReceived: 'Amount received',
    remaining: 'Remaining',
    review: 'Avis / Review',
  },
  ar: {
    invoice: 'فاتورة',
    quote: 'عرض سعر',
    invoiceNumber: 'رقم الفاتورة',
    quoteNumber: 'رقم عرض السعر',
    issued: 'تاريخ الإصدار',
    date: 'التاريخ',
    status: 'الحالة',
    agency: 'الوكالة',
    address: 'العنوان',
    city: 'المدينة',
    phone: 'الهاتف',
    email: 'البريد الإلكتروني',
    patente: 'Patente',
    client: 'الزبون',
    company: 'الشركة',
    companyIce: 'ICE الزبون',
    cin: 'رقم البطاقة الوطنية',
    vehicle: 'السيارة',
    plate: 'رقم التسجيل',
    contract: 'العقد',
    rentalPeriod: 'مدة الكراء',
    to: 'إلى',
    lines: 'التفاصيل',
    rental: 'الكراء',
    amountReceived: 'المبلغ المستلم',
    remaining: 'الباقي',
    review: 'رابط التقييم',
  },
  // R28 #8: plain Spanish translations of the fr labels; wording
  // joins the native check if an es client signs (same rule as ar).
  es: {
    invoice: 'Factura',
    quote: 'PRESUPUESTO',
    invoiceNumber: 'Número de factura',
    quoteNumber: 'Número de presupuesto',
    issued: 'Emitida el',
    date: 'Fecha',
    status: 'Estado',
    agency: 'Agencia',
    address: 'Dirección',
    city: 'Ciudad',
    phone: 'Teléfono',
    email: 'Correo electrónico',
    patente: 'Patente',
    client: 'Cliente',
    company: 'Empresa',
    companyIce: 'ICE del cliente',
    cin: 'CIN',
    vehicle: 'Vehículo',
    plate: 'Matrícula',
    contract: 'Contrato',
    rentalPeriod: 'Periodo de alquiler',
    to: 'al',
    lines: 'Líneas',
    rental: 'Alquiler',
    amountReceived: 'Importe recibido',
    remaining: 'Resto por pagar',
    review: 'Reseña / Review',
  },
}

const money = (amount: number, currency: string): string => `${Number(amount || 0).toFixed(2)} ${currency}`

const asObject = <T,>(value: T | string | undefined | null): T | undefined => (
  value && typeof value === 'object' ? value as T : undefined
)

export const renderInvoicePdf = async ({ invoice, supplier, booking, stampImage, kind, clientName, clientPhone, clientCin, clientCompanyName, clientCompanyIce, days, dailyRate, printSettings, carLabel, trashedNotice, locale: localeInput }: InvoicePdfInput): Promise<Buffer> => {
  const isQuote = kind === 'quote'
  const locale = localeInput ?? resolvePdfLocale(supplier?.language)
  const t = LABELS[locale]
  const currency = (invoice.currency || 'MAD').toUpperCase()
  const driver = asObject<InvoicePdfDriver>(booking?.driver)
  const car = asObject<InvoicePdfCar>(booking?.car)
  const paidAmount = Number(invoice.paidAmount || 0)
  const remaining = Number((invoice.total - paidAmount).toFixed(2))

  const lines: Array<string | PdfTextLine> = [
    { text: `${env.WEBSITE_NAME} - ${isQuote ? t.quote : t.invoice}`, bold: true, size: 13 },
    `${isQuote ? t.quoteNumber : t.invoiceNumber}: ${invoice.number || '-'}`,
    `${isQuote ? t.date : t.issued}: ${invoice.issuedAt ? new Date(invoice.issuedAt).toISOString() : '-'}`,
    `${t.status}: ${invoice.status || ''}`,
    '',
    { text: `${t.agency}:`, bold: true },
    supplier?.fullName || '-',
  ]
  if (trashedNotice) {
    lines.push('', `*** ${trashedNotice} ***`)
  }
  if (supplier?.fiscalAddress) {
    lines.push(`${t.address}: ${supplier.fiscalAddress}`)
  }
  if (supplier?.city) {
    lines.push(`${t.city}: ${supplier.city}`)
  }
  if (supplier?.phone) {
    lines.push(`${t.phone}: ${supplier.phone}`)
  }
  if (supplier?.email) {
    lines.push(`${t.email}: ${supplier.email}`)
  }
  // Fiscal identity (PAR-01) — values printed byte-identical to the record.
  if (supplier?.ice) {
    lines.push(`ICE: ${supplier.ice}`)
  }
  if (supplier?.registreCommerce) {
    lines.push(`RC: ${supplier.registreCommerce}`)
  }
  if (supplier?.identifiantFiscal) {
    lines.push(`IF: ${supplier.identifiantFiscal}`)
  }
  if (supplier?.patente) {
    lines.push(`${t.patente}: ${supplier.patente}`)
  }
  if (supplier?.rib) {
    lines.push(`RIB: ${supplier.rib}`)
  }

  lines.push('', { text: `${t.client}:`, bold: true })
  lines.push(driver?.fullName || clientName || '-')
  const companyName = clientCompanyName || driver?.companyName
  const companyIce = clientCompanyIce || driver?.companyIce
  if (companyName) {
    lines.push(`${t.company}: ${companyName}`)
  }
  if (companyIce) {
    lines.push(`${t.companyIce}: ${companyIce}`)
  }
  if (driver?.email) {
    lines.push(`${t.email}: ${driver.email}`)
  }
  if (driver?.phone || clientPhone) {
    lines.push(`${t.phone}: ${driver?.phone || clientPhone}`)
  }
  if (driver?.cinNumber || clientCin) {
    lines.push(`${t.cin}: ${driver?.cinNumber || clientCin}`)
  }

  lines.push('', { text: `${t.vehicle}:`, bold: true })
  lines.push(car?.name || carLabel || '-')
  if (car?.licensePlate) {
    lines.push(`${t.plate}: ${car.licensePlate}`)
  }
  if (booking) {
    lines.push(`${t.contract}: ${booking.reference || booking._id || '-'}`)
  }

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
      { text: `${t.lines}:`, bold: true },
      `${t.rental}: ${money(invoice.subtotal, currency)}`,
      '',
      ...documentRecapLines(recap, currency, locale),
    )
  } else {
    // Full-SAAS 2026-12-24 (Track A): stored issue-time lines (rent,
    // approved charges, deposit kept/returned) + rental period.
    const stored = (invoice as { lines?: Array<{ kind: string, label: string, amount: number }>, rentalPeriod?: { from?: Date | string, to?: Date | string } }).lines
    const period = (invoice as { rentalPeriod?: { from?: Date | string, to?: Date | string } }).rentalPeriod
    if (period?.from || period?.to) {
      lines.push(`${t.rentalPeriod}: ${period.from ? new Date(period.from).toISOString().slice(0, 10) : '-'} ${t.to} ${period.to ? new Date(period.to).toISOString().slice(0, 10) : '-'}`)
    }
    lines.push(
      '',
      { text: `${t.lines}:`, bold: true },
      ...(stored && stored.length > 0
        ? stored.map((l) => `${l.label}: ${money(l.amount, currency)}`)
        : [`${t.rental}: ${money(invoice.subtotal, currency)}`]),
      '',
      ...documentRecapLines(recap, currency, locale),
      `${t.amountReceived}: ${money(paidAmount, currency)}`,
      `${t.remaining}: ${money(remaining, currency)}`,
    )
  }

  if (printSettings?.reviewLink) {
    lines.push('', `${t.review}: ${printSettings.reviewLink}`)
  }
  if (printSettings?.footerCode) {
    lines.push('', printSettings.footerCode)
  }

  const pdf = await PDFDocument.create()
  const { pageCount, lastPage } = await drawPdfLines(pdf, lines, {
    pageSize: [612, 792],
    margin: 36,
    top: 756,
    bottom: 48,
    size: 10,
    lineHeight: 14,
    locale,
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
      lastPage.drawImage(image, { x: 612 - 36 - width, y: 36, width, height })
    } catch {
      // A corrupt stamp buffer must never break invoice generation.
    }
  }

  // Car-Pro R2 (P1.12): 2 copies = the same document twice in one PDF
  // (agency copy + client copy), never a second fiscal number.
  // R27: duplicate EVERY page — a multi-page invoice copy that only
  // repeated page 1 silently dropped the remaining lines.
  if (printSettings?.copies === 2) {
    const indices = Array.from({ length: pageCount }, (_, i) => i)
    const copies = await pdf.copyPages(pdf, indices)
    for (const copy of copies) {
      pdf.addPage(copy)
    }
  }
  const bytes = await pdf.save()
  return Buffer.from(bytes)
}

export default renderInvoicePdf
