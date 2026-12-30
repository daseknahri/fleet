import zlib from 'zlib'
import { PDFDocument } from 'pdf-lib'
import { renderInvoicePdf } from '../src/utils/invoicePdf'
import type { InvoicePdfInvoice } from '../src/utils/invoicePdf'
import { renderCashSessionPdf } from '../src/utils/cashSessionPdf'
import { renderCarPdf } from '../src/utils/carPdf'
import { renderReportSummaryPdf } from '../src/utils/reportSummaryPdf'
import { shapeArabicLine } from '../src/utils/arabicText'
import { resolvePdfLocale } from '../src/utils/pdfText'
import { buildDocumentRecap, documentRecapLines } from '../src/utils/documentRecap'

// R27 P0 (gap-hunt #2): invoice/devis PDF silently deleted Arabic
// identity (Helvetica sanitize) and clipped long invoices on one
// page; cash/car/report PDFs shared the strip. These tests generate
// real PDFs and extract their text (ToUnicode-mapped glyph codes +
// WinAnsi literals) to prove Arabic identity is present, and count
// pages for the long-invoice pagination.

const extractPdfText = (pdf: Buffer): string => {
  const raw = pdf.toString('latin1')
  const streams: string[] = []
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let match: RegExpExecArray | null
  while ((match = streamRe.exec(raw)) !== null) {
    const bytes = Buffer.from(match[1] as string, 'latin1')
    try {
      streams.push(zlib.inflateSync(bytes).toString('latin1'))
    } catch {
      streams.push(bytes.toString('latin1'))
    }
  }
  // ToUnicode CMaps: glyph code -> unicode codepoint(s).
  const cmap = new Map<string, string>()
  for (const stream of streams) {
    const bfchar = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g
    let entry: RegExpExecArray | null
    if (!stream.includes('beginbfchar') && !stream.includes('beginbfrange')) {
      continue
    }
    while ((entry = bfchar.exec(stream)) !== null) {
      const code = (entry[1] as string).toUpperCase().padStart(4, '0')
      const unicodeHex = entry[2] as string
      let decoded = ''
      for (let i = 0; i + 4 <= unicodeHex.length; i += 4) {
        decoded += String.fromCharCode(parseInt(unicodeHex.slice(i, i + 4), 16))
      }
      if (decoded) {
        cmap.set(code, decoded)
      }
    }
  }
  const parts: string[] = []
  for (const stream of streams) {
    if (!stream.includes(' Tj') && !stream.includes(' TJ')) {
      continue
    }
    // Font-aware decode: Amiri text is 2-byte glyph codes (ToUnicode
    // mapped), Helvetica text is 1-byte WinAnsi hex. The current font
    // is the last /Name size Tf before each Tj.
    const tokenRe = /\/(\S+) [\d.]+ Tf|<([0-9A-Fa-f\s]+)>\s*Tj|\(((?:\\.|[^\\()])*)\)\s*Tj/g
    let currentFont = ''
    let token: RegExpExecArray | null
    while ((token = tokenRe.exec(stream)) !== null) {
      if (token[1] !== undefined) {
        currentFont = token[1]
      } else if (token[2] !== undefined) {
        const hex = token[2].replace(/\s+/g, '').toUpperCase()
        let decoded = ''
        if (currentFont.startsWith('Amiri')) {
          for (let i = 0; i + 4 <= hex.length; i += 4) {
            decoded += cmap.get(hex.slice(i, i + 4)) ?? ''
          }
        } else {
          for (let i = 0; i + 2 <= hex.length; i += 2) {
            decoded += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16))
          }
        }
        parts.push(decoded)
      } else if (token[3] !== undefined) {
        parts.push(token[3].replace(/\\([()\\])/g, '$1'))
      }
    }
  }
  return parts.join('\n')
}

/**
 * Arabic is drawn as shaped presentation forms in visual order
 * (reversed again for fontkit — see pdfText), so extracted text
 * carries one of those forms, never the logical string. Accept any
 * of the three exact transforms of the logical name.
 */
const expectArabicPresent = (extracted: string, logical: string): void => {
  const visual = shapeArabicLine(logical)
  const candidates = [logical, visual, [...visual].reverse().join('')]
  const normalized = extracted.replace(/\s+/g, ' ')
  const found = candidates.some((candidate) => normalized.includes(candidate.replace(/\s+/g, ' ')))
  if (!found) {
    throw new Error(`Arabic text not found in extracted PDF text: ${logical}\n--- extracted ---\n${extracted.slice(0, 2000)}`)
  }
  expect(found).toBe(true)
}

const pageCount = async (pdf: Buffer): Promise<number> => (await PDFDocument.load(pdf)).getPageCount()

const arabicSupplier = {
  fullName: 'وكالة النور لكراء السيارات',
  fiscalAddress: 'شارع الحسن الثاني',
  city: 'طنجة',
  phone: '0661000000',
  ice: '001234567000089',
  language: 'fr',
}

describe('R27 Arabic invoice/devis PDF', () => {
  it('invoice renders Arabic agency/client/company/address/car identity', async () => {
    const pdf = await renderInvoicePdf({
      invoice: {
        number: 'FAC-2026-001', status: 'issued', currency: 'MAD',
        subtotal: 900, taxAmount: 180, taxRate: 20, total: 1080, paidAmount: 1080,
        issuedAt: new Date('2026-12-29T10:00:00Z'),
      },
      supplier: arabicSupplier,
      booking: {
        reference: 'GA-AR-1',
        driver: { fullName: 'محمد بن علي', companyName: 'شركة الأطلس', companyIce: '001234567000090', cinNumber: 'K123456' },
        car: { name: 'سيارة داسيا لوغان', licensePlate: '12345-A-40' },
      },
    })
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
    // Amiri embedded (subset:false) — a stripped Latin-only render is ~2 KB.
    expect(pdf.length).toBeGreaterThan(50000)
    const text = extractPdfText(pdf)
    expectArabicPresent(text, 'وكالة النور لكراء السيارات')
    expectArabicPresent(text, 'محمد بن علي')
    expectArabicPresent(text, 'شركة الأطلس')
    expectArabicPresent(text, 'شارع الحسن الثاني')
    expectArabicPresent(text, 'طنجة')
    expectArabicPresent(text, 'سيارة داسيا لوغان')
    expect(text).toContain('Numero de facture')
    expect(text).toContain('FAC-2026-001')
    expect(await pageCount(pdf)).toBe(1)
  })

  it('devis with Arabic agency language localizes labels and keeps identity', async () => {
    const pdf = await renderInvoicePdf({
      kind: 'quote',
      invoice: {
        number: 'DV-2026-001', status: 'sent', currency: 'MAD',
        subtotal: 600, taxAmount: 0, taxRate: null, total: 600,
        issuedAt: new Date('2026-12-29T10:00:00Z'),
      },
      supplier: { ...arabicSupplier, language: 'ar' },
      clientName: 'فاطمة الزهراء',
      carLabel: 'رينو كليو',
      days: 2,
      dailyRate: 300,
    })
    const text = extractPdfText(pdf)
    expectArabicPresent(text, 'عرض سعر')
    expectArabicPresent(text, 'رقم عرض السعر')
    expectArabicPresent(text, 'فاطمة الزهراء')
    expectArabicPresent(text, 'رينو كليو')
    expectArabicPresent(text, 'الوكالة')
    expect(text).toContain('DV-2026-001')
  })

  it('English agency language keeps English labels', async () => {
    const pdf = await renderInvoicePdf({
      invoice: {
        number: 'FAC-EN-1', status: 'issued', currency: 'MAD',
        subtotal: 300, taxAmount: 0, total: 300, paidAmount: 0,
        issuedAt: new Date('2026-12-29T10:00:00Z'),
      },
      supplier: { fullName: 'Test Agency', language: 'en' },
      booking: { reference: 'GA-EN-1', driver: { fullName: 'Test Driver' }, car: { name: 'Dacia Logan' } },
    })
    const text = extractPdfText(pdf)
    expect(text).toContain('Invoice number')
    expect(text).toContain('Amount received')
    // Latin-only document: no Amiri embed, stays small.
    expect(pdf.length).toBeLessThan(20000)
  })

  it('long invoice paginates with every stored line, copies duplicate all pages', async () => {
    const storedLines = Array.from({ length: 40 }, (_, i) => ({
      kind: 'charge',
      label: `Charge ligne ${i + 1}`,
      amount: 10 + i,
    }))
    const invoice = {
      number: 'FAC-LONG-1', status: 'issued', currency: 'MAD',
      subtotal: 2000, taxAmount: 0, total: 2000, paidAmount: 500,
      issuedAt: new Date('2026-12-29T10:00:00Z'),
      lines: storedLines,
      rentalPeriod: { from: new Date('2026-12-20T10:00:00Z'), to: new Date('2026-12-29T10:00:00Z') },
    } as InvoicePdfInvoice & { lines: typeof storedLines, rentalPeriod: { from: Date, to: Date } }
    const single = await renderInvoicePdf({
      invoice,
      supplier: { fullName: 'Test Agency', language: 'fr' },
      booking: { reference: 'GA-LONG-1', driver: { fullName: 'Test Driver' }, car: { name: 'Dacia Logan' } },
    })
    const pages = await pageCount(single)
    expect(pages).toBeGreaterThan(1)
    const text = extractPdfText(single)
    for (const line of storedLines) {
      expect(text).toContain(line.label)
    }
    expect(text).toContain('Reste a payer')

    const doubled = await renderInvoicePdf({
      invoice,
      supplier: { fullName: 'Test Agency', language: 'fr' },
      booking: { reference: 'GA-LONG-1', driver: { fullName: 'Test Driver' }, car: { name: 'Dacia Logan' } },
      printSettings: { maskPrices: false, copies: 2 },
    })
    expect(await pageCount(doubled)).toBe(pages * 2)
  })

  it('recap labels localize, French wording unchanged by default', () => {
    const recap = buildDocumentRecap({ subtotal: 900, taxAmount: 180, taxRate: 20, total: 1080, days: 3, dailyRate: 300 })
    expect(documentRecapLines(recap, 'MAD')).toContain('Total TTC: 1080.00 MAD')
    expect(documentRecapLines(recap, 'MAD', 'en').some((l) => l.includes('Total incl. VAT (TTC)'))).toBe(true)
    expect(documentRecapLines(recap, 'MAD', 'ar').some((l) => l.includes('المجموع شامل الضريبة'))).toBe(true)
    expect(resolvePdfLocale('ar')).toBe('ar')
    expect(resolvePdfLocale('en-US')).toBe('en')
    expect(resolvePdfLocale(undefined)).toBe('fr')
    expect(resolvePdfLocale('es')).toBe('es') // R28 #8: Spanish labels exist now
  })
})

describe('R27 Arabic cash/car/report PDFs (same strip fix)', () => {
  it('cash Z-report renders Arabic agency/opener/note', async () => {
    const pdf = await renderCashSessionPdf({
      supplier: arabicSupplier,
      sessionShortId: 'ABCD1234',
      account: 'cash',
      currency: 'MAD',
      openedAt: new Date('2026-12-29T08:00:00Z'),
      openedByName: 'يوسف العلمي',
      openingBalance: 500,
      status: 'closed',
      closedAt: new Date('2026-12-29T20:00:00Z'),
      closedByName: 'يوسف العلمي',
      expectedClosingBalance: 1500,
      countedClosingBalance: 1500,
      discrepancy: 0,
      closingNote: 'إغلاق عادي بدون ملاحظات',
      confirmedIn: 1000,
      confirmedInCount: 2,
      confirmedOut: 0,
      confirmedOutCount: 0,
      pendingIn: 0,
      pendingOut: 0,
      pendingCount: 0,
      movements: [{
        date: new Date('2026-12-29T09:00:00Z'), direction: 'in', source: 'manual',
        status: 'confirmed', reference: 'GA-AR-1', note: 'دفعة الزبون محمد', amount: 1000,
      }],
      generatedAt: new Date('2026-12-29T20:05:00Z'),
    })
    const text = extractPdfText(pdf)
    expect(text.length).toBeGreaterThan(0)
    expectArabicPresent(text, 'وكالة النور لكراء السيارات')
    expectArabicPresent(text, 'يوسف العلمي')
    expectArabicPresent(text, 'إغلاق عادي بدون ملاحظات')
    expectArabicPresent(text, 'دفعة الزبون محمد')
  })

  it('per-car report renders Arabic agency/car/client/category', async () => {
    const pdf = await renderCarPdf({
      supplier: arabicSupplier,
      car: { name: 'سيارة داسيا لوغان', licensePlate: '12345-A-40' },
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-29T00:00:00Z'),
      currency: 'MAD',
      metricDictionaryVersion: '2026-11-11.1',
      figures: { contractAmount: 900, collected: 900, remaining: 0, expenses: 100, netCollected: 800, bookingsCount: 1, occupancyPct: 50 },
      bookings: [{
        reference: 'GA-AR-1', client: 'محمد بن علي',
        from: new Date('2026-12-20T10:00:00Z'), to: new Date('2026-12-23T10:00:00Z'),
        contractAmount: 900, collected: 900,
      }],
      expenses: [{ date: new Date('2026-12-21T10:00:00Z'), category: 'تغيير الزيت', amount: 100 }],
    })
    const text = extractPdfText(pdf)
    expect(text.length).toBeGreaterThan(0)
    expectArabicPresent(text, 'وكالة النور لكراء السيارات')
    expectArabicPresent(text, 'سيارة داسيا لوغان')
    expectArabicPresent(text, 'محمد بن علي')
    expectArabicPresent(text, 'تغيير الزيت')
  })

  it('period summary renders Arabic best-client names', async () => {
    const pdf = await renderReportSummaryPdf({
      metricDictionaryVersion: '2026-11-11.1',
      currency: 'MAD',
      timezone: 'Africa/Casablanca',
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-29T00:00:00Z'),
      metrics: { revenueCollectedTrue: 900, contracts: 1, bookedVehicleDays: 3 },
      bestClients: [{ name: 'محمد بن علي', collected: 900, contracts: 1 }],
    })
    const text = extractPdfText(pdf)
    expectArabicPresent(text, 'محمد بن علي')
    expect(text).toContain('Meilleurs clients')
  })
})
