import { PDFDocument } from 'pdf-lib'
import * as env from '../config/env.config'
import { PdfLocale, PdfTextLine, drawPdfLines, resolvePdfLocale } from './pdfText'

/**
 * GA-PAR-17 — per-car report PDF renderer (generate-on-demand).
 *
 * Pure renderer in the PAR-03 invoicePdf tradition: the caller
 * (reportController.carPdf) computes every figure through the SAME
 * computePeriod core as the reports builder, so the document can
 * never disagree with the builder JSON. No file is stored and no
 * collection is written; the route streams the buffer.
 */

export interface CarPdfSupplier {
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

export interface CarPdfFigures {
  contractAmount: number
  collected: number
  remaining: number
  expenses: number
  netCollected: number
  bookingsCount: number
  occupancyPct: number
}

export interface CarPdfBookingLine {
  reference?: string
  client?: string
  from: Date
  to: Date
  contractAmount: number
  collected: number
}

export interface CarPdfExpenseLine {
  date: Date
  category: string
  amount: number
}

export interface CarPdfInput {
  supplier?: CarPdfSupplier | null
  car: { name?: string, licensePlate?: string }
  from: Date
  to: Date
  currency: string
  metricDictionaryVersion: string
  figures: CarPdfFigures
  bookings: CarPdfBookingLine[]
  expenses: CarPdfExpenseLine[]
}


const money = (amount: number, currency: string): string => `${Number(amount || 0).toFixed(2)} ${currency}`
const day = (d: Date): string => new Date(d).toISOString().slice(0, 10)

// R27/R28: section/agency labels localized fr/ar/en/es by agency language;
// figure labels keep their established English wording. Arabic
// wording joins the native-Arabic check already owed.
const HEADINGS: Record<PdfLocale, Record<string, string>> = {
  fr: { title: 'Rapport par vehicule', agency: 'Agence', address: 'Adresse', city: 'Ville', phone: 'Telephone', vehicle: 'Vehicule', plate: 'Immatriculation', bookings: 'Reservations', expenses: 'Depenses' },
  en: { title: 'Per-car report', agency: 'Agency', address: 'Address', city: 'City', phone: 'Phone', vehicle: 'Vehicle', plate: 'Plate', bookings: 'Bookings', expenses: 'Expenses' },
  ar: { title: 'تقرير السيارة', agency: 'الوكالة', address: 'العنوان', city: 'المدينة', phone: 'الهاتف', vehicle: 'السيارة', plate: 'رقم التسجيل', bookings: 'الحجوزات', expenses: 'المصاريف' },
  es: { title: 'Informe por vehículo', agency: 'Agencia', address: 'Dirección', city: 'Ciudad', phone: 'Teléfono', vehicle: 'Vehículo', plate: 'Matrícula', bookings: 'Reservas', expenses: 'Gastos' },
}

export const renderCarPdf = async (input: CarPdfInput): Promise<Buffer> => {
  const { supplier, car, figures } = input
  const currency = (input.currency || 'MAD').toUpperCase()
  const locale = resolvePdfLocale(supplier?.language)
  const h = HEADINGS[locale]
  const lines: Array<string | PdfTextLine> = [
    { text: `${env.WEBSITE_NAME} - ${h.title}`, bold: true, size: 13 },
    `Period: ${day(input.from)} to ${day(input.to)}`,
    `Metric dictionary: v${input.metricDictionaryVersion}`,
    '',
    { text: `${h.agency}:`, bold: true },
    supplier?.fullName || '-',
  ]
  if (supplier?.fiscalAddress) lines.push(`${h.address}: ${supplier.fiscalAddress}`)
  if (supplier?.city) lines.push(`${h.city}: ${supplier.city}`)
  if (supplier?.phone) lines.push(`${h.phone}: ${supplier.phone}`)
  if (supplier?.email) lines.push(`Email: ${supplier.email}`)
  // Fiscal identity (PAR-01) — values printed byte-identical to the record.
  if (supplier?.ice) lines.push(`ICE: ${supplier.ice}`)
  if (supplier?.registreCommerce) lines.push(`RC: ${supplier.registreCommerce}`)
  if (supplier?.identifiantFiscal) lines.push(`IF: ${supplier.identifiantFiscal}`)
  if (supplier?.patente) lines.push(`Patente: ${supplier.patente}`)
  if (supplier?.rib) lines.push(`RIB: ${supplier.rib}`)

  lines.push('', { text: `${h.vehicle}:`, bold: true })
  lines.push(car.name || '-')
  if (car.licensePlate) lines.push(`${h.plate}: ${car.licensePlate}`)

  lines.push(
    '',
    'Figures (metric dictionary definitions):',
    `Contract amount: ${money(figures.contractAmount, currency)}`,
    `Collected: ${money(figures.collected, currency)}`,
    `Remaining: ${money(figures.remaining, currency)}`,
    `Expenses: ${money(figures.expenses, currency)}`,
    `Net collected: ${money(figures.netCollected, currency)}`,
    `Bookings: ${figures.bookingsCount}`,
    `Occupancy: ${Number(figures.occupancyPct || 0).toFixed(2)}%`,
    '',
    { text: `${h.bookings}:`, bold: true },
  )
  if (input.bookings.length === 0) {
    lines.push('(none)')
  }
  for (const b of input.bookings) {
    lines.push(`${b.reference || '-'} | ${b.client || '-'} | ${day(b.from)} to ${day(b.to)} | Amount: ${money(b.contractAmount, currency)} | Collected: ${money(b.collected, currency)}`)
  }
  lines.push('', { text: `${h.expenses}:`, bold: true })
  if (input.expenses.length === 0) {
    lines.push('(none)')
  }
  for (const e of input.expenses) {
    lines.push(`${day(e.date)} | ${e.category} | ${money(e.amount, currency)}`)
  }

  const pdf = await PDFDocument.create()
  // R27: mixed Latin/Arabic drawing + wrapping/pagination via pdfText
  // (Arabic names/notes render instead of being stripped; long lists
  // wrap and paginate instead of clipping).
  await drawPdfLines(pdf, lines, {
    pageSize: [612, 792],
    margin: 36,
    top: 756,
    bottom: 48,
    size: 10,
    lineHeight: 14,
    locale,
  })
  const bytes = await pdf.save()
  return Buffer.from(bytes)
}

export default renderCarPdf
