import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { amiriRegularFontBytes } from './arabicFontBase64'
import { isArabicScriptChar, shapeBidiLine, splitVisualLineIntoRuns } from './arabicText'

/**
 * R27 P0 (gap-hunt #2) — shared mixed Latin/Arabic text drawing for the
 * line-based PDF renderers (invoice/devis, cash Z-report, per-car
 * report, period summary).
 *
 * Before this, those renderers drew one Helvetica/WinAnsi text block
 * through a sanitize() that DELETED every non-Latin-1 character, so an
 * Arabic agency/client/company name, fiscal address, city or car label
 * rendered blank on fiscal documents. The contract PDFs already solved
 * Arabic (embedded Amiri, subset:false, reshaper + bidi, reversed-visual
 * draw — see arabicText.ts / printContractPdf.ts); this helper reuses
 * exactly that pipeline for the missed siblings:
 *
 *  - each logical line is shaped + bidi-reordered into visual order
 *    (base direction = paragraph direction), split into Arabic vs
 *    non-Arabic runs, and each run is drawn with its own font
 *    (Amiri for Arabic runs, Helvetica for Latin runs) left to right
 *    in visual order, so digit runs keep their order;
 *  - Arabic runs use the contract's reversed-visual draw (fontkit
 *    layout() reverses an Arabic-dominant string, so drawing the
 *    reversed visual run renders the correct visual order);
 *  - lines wrap on logical words measured in visual form, and pages
 *    break instead of clipping (the old invoice renderer drew every
 *    line on one page and long invoices ran off the bottom);
 *  - Amiri is embedded only when a line actually contains Arabic, so
 *    Latin-only documents keep their previous size.
 *
 * Other scripts (e.g. CJK) still degrade through the Latin sanitize:
 * no font for them exists in the product today, and inventing one is
 * out of scope. Arabic identity — the Morocco fiscal case — renders.
 */

export type PdfLocale = 'fr' | 'ar' | 'en' | 'es'

/** Agency language -> document locale. Default fr (DEFAULT_LANGUAGE). */
export const resolvePdfLocale = (value?: string | null): PdfLocale => {
  const lang = String(value || '').trim().toLowerCase().slice(0, 2)
  // R28 (gap-hunt #8): es agencies printed French labels silently.
  if (lang === 'ar' || lang === 'en' || lang === 'fr' || lang === 'es') {
    return lang
  }
  return 'fr'
}

export const containsArabicText = (value: unknown): boolean => [...String(value ?? '')].some((ch) => isArabicScriptChar(ch))

// pdf-lib's standard Helvetica encodes WinAnsi only: fold common
// typographic characters and drop anything outside Latin-1. Applied
// ONLY to non-Arabic runs now — Arabic runs go through Amiri.
export const sanitizeLatinText = (value: unknown): string => String(value ?? '')
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')

export interface PdfTextLine {
  text: string
  bold?: boolean
  size?: number
  /** Extra points after this line (on top of lineHeight). */
  gapAfter?: number
}

export interface DrawPdfLinesOptions {
  pageSize: [number, number]
  margin?: number
  /** First baseline y on each page. Defaults to pageHeight - margin - 20. */
  top?: number
  /** Lowest baseline y before a page break. Defaults to margin. */
  bottom?: number
  size?: number
  lineHeight?: number
  locale?: PdfLocale
}

interface Fonts {
  latin: PDFFont
  latinBold: PDFFont
  arabic: PDFFont | null
}

/**
 * Wrap LTR inserts (amount + currency, dates, codes, phones, emails,
 * parenthesised abbreviations) in bidi isolates before shaping an
 * RTL paragraph. Without this the bidi algorithm scrambles them:
 * an ISO date rendered as 29T10:00-12-2026 and 600.00 MAD as
 * MAD 600.00 (proven on the R27 sample render). The isolate
 * characters land in the Latin run and are dropped by
 * sanitizeLatinText before measuring/drawing.
 */
const isolateLtrTokens = (logical: string): string => logical.replace(
  /\d[\d.,]*\s[A-Z]{3}\b|\([A-Za-z]+\)|\(\d+%\)|[A-Za-z0-9]+(?:[@._+\-/:][A-Za-z0-9]+)+|\d+(?:[.,]\d+)?/g,
  (token) => `\u2066${token}\u2069`,
)

interface VisualRun {
  text: string
  arabic: boolean
  width: number
}

/**
 * Logical line -> visual runs with measured widths. The paragraph
 * base direction is RTL (right-aligned) for an Arabic-locale
 * document and LTR (left-aligned) otherwise, so an Arabic name in a
 * French document sits under its label at the left margin while its
 * own glyphs still read right to left.
 */
const visualRuns = (logical: string, fonts: Fonts, size: number, bold: boolean, locale: PdfLocale): { runs: VisualRun[], rtl: boolean, width: number } => {
  const rtl = locale === 'ar'
  const visual = shapeBidiLine(rtl ? isolateLtrTokens(logical) : logical, rtl ? 'rtl' : 'ltr')
  const runs: VisualRun[] = []
  let width = 0
  for (const runText of splitVisualLineIntoRuns(visual)) {
    const arabic = [...runText].some((ch) => isArabicScriptChar(ch))
    let text = runText
    let runWidth: number
    if (arabic && fonts.arabic) {
      // Arabic is drawn 2pt larger (Amiri parity, see drawPdfLines);
      // measure at the drawn size so runs never overlap or overflow.
      runWidth = fonts.arabic.widthOfTextAtSize(runText, size + 2)
    } else if (arabic) {
      // Amiri embed failed: the Arabic run cannot render. Keep the
      // Latin remainder instead of throwing (contract behaviour).
      continue
    } else {
      text = sanitizeLatinText(runText)
      if (text === '') {
        continue
      }
      runWidth = (bold ? fonts.latinBold : fonts.latin).widthOfTextAtSize(text, size)
    }
    runs.push({ text, arabic, width: runWidth })
    width += runWidth
  }
  return { runs, rtl, width }
}

/** Wrap one logical line into logical sub-lines that fit maxWidth. */
const wrapLine = (logical: string, fonts: Fonts, size: number, bold: boolean, locale: PdfLocale, maxWidth: number): string[] => {
  if (logical.trim() === '') {
    return ['']
  }
  const fits = (candidate: string): boolean => visualRuns(candidate, fonts, size, bold, locale).width <= maxWidth
  if (fits(logical)) {
    return [logical]
  }
  const words = logical.split(/\s+/).filter((w) => w !== '')
  const lines: string[] = []
  let current = ''
  const pushLongWord = (word: string): string => {
    // One word alone exceeds the width: hard-split on characters,
    // measuring each chunk in visual form (Arabic chunks reshape).
    let chunk = ''
    for (const ch of word) {
      if (fits(chunk + ch) || chunk === '') {
        chunk += ch
      } else {
        lines.push(chunk)
        chunk = ch
      }
    }
    return chunk
  }
  for (const word of words) {
    const candidate = current === '' ? word : `${current} ${word}`
    if (fits(candidate)) {
      current = candidate
      continue
    }
    if (current !== '') {
      lines.push(current)
      current = ''
    }
    current = fits(word) ? word : pushLongWord(word)
  }
  if (current !== '') {
    lines.push(current)
  }
  return lines.length > 0 ? lines : ['']
}

/**
 * Draw logical lines (wrapping + paginating) onto new pages of `pdf`.
 * Returns the number of pages added and the last page (for stamps).
 */
export const drawPdfLines = async (
  pdf: PDFDocument,
  lines: Array<string | PdfTextLine>,
  options: DrawPdfLinesOptions,
): Promise<{ pageCount: number, lastPage: PDFPage }> => {
  const [pageWidth, pageHeight] = options.pageSize
  const margin = options.margin ?? 36
  const top = options.top ?? pageHeight - margin - 20
  const bottom = options.bottom ?? margin
  const baseSize = options.size ?? 10
  const lineHeight = options.lineHeight ?? 14
  const locale = options.locale ?? 'fr'
  const maxWidth = pageWidth - margin * 2

  const fonts: Fonts = {
    latin: await pdf.embedFont(StandardFonts.Helvetica),
    latinBold: await pdf.embedFont(StandardFonts.HelveticaBold),
    arabic: null,
  }
  const needsArabic = lines.some((line) => containsArabicText(typeof line === 'string' ? line : line.text))
  if (needsArabic) {
    try {
      pdf.registerFontkit(fontkit)
      // subset:false — fontkit subsetting drops the Arabic
      // presentation-form glyphs (proven in contractSnapshotPdf).
      fonts.arabic = await pdf.embedFont(amiriRegularFontBytes(), { subset: false })
    } catch {
      fonts.arabic = null
    }
  }

  let page = pdf.addPage([pageWidth, pageHeight])
  let pageCount = 1
  let y = top
  const newPage = (): void => {
    page = pdf.addPage([pageWidth, pageHeight])
    pageCount += 1
    y = top
  }

  for (const rawLine of lines) {
    const line: PdfTextLine = typeof rawLine === 'string' ? { text: rawLine } : rawLine
    const size = line.size ?? baseSize
    const bold = line.bold === true
    // Amiri glyphs sit smaller than Helvetica at the same point size;
    // the contract renderer draws Arabic ~2pt larger for parity.
    const arabicSize = size + 2
    for (const subLine of wrapLine(line.text, fonts, size, bold, locale, maxWidth)) {
      if (y < bottom) {
        newPage()
      }
      if (subLine !== '') {
        const { runs, rtl, width } = visualRuns(subLine, fonts, size, bold, locale)
        let x = rtl ? pageWidth - margin - width : margin
        for (const run of runs) {
          if (run.arabic && fonts.arabic) {
            const drawn = [...run.text].reverse().join('')
            page.drawText(drawn, { x, y, size: arabicSize, font: fonts.arabic, color: rgb(0.1, 0.1, 0.1) })
          } else {
            page.drawText(run.text, { x, y, size, font: bold ? fonts.latinBold : fonts.latin, color: rgb(0.1, 0.1, 0.1) })
          }
          x += run.width
        }
      }
      y -= lineHeight
    }
    if (line.gapAfter) {
      y -= line.gapAfter
    }
  }

  return { pageCount, lastPage: page }
}
