import { PDFDocument, PDFImage, PDFFont, StandardFonts, rgb } from 'pdf-lib'
import * as env from '../config/env.config'
import QRCode from 'qrcode'
import fontkit from '@pdf-lib/fontkit'
import { amiriRegularFontBytes } from './arabicFontBase64'
import { shapeArabicLine, wrapArabicParagraph, wrapLatinParagraph } from './arabicText'
import { casablancaWallParts } from './casablancaWall'

/**
 * GA-PAR-14 — contract snapshot PDF renderer (generate-on-demand).
 *
 * Pure renderer in the PAR-03 invoicePdf / PAR-17 carPdf / PAR-24
 * cashSessionPdf tradition: the caller (contractOperationController.
 * createSnapshot) reads the stored booking + inspections + charges and
 * passes every figure in; the renderer NEVER recomputes money, it only
 * formats the figures it is given. No file is stored and no collection
 * is written by this module; the controller stores the bytes and the
 * ContractSnapshot record (SHA-256 versioned, as before).
 *
 * What PAR-14 adds to the snapshot (scorecard row #14):
 *  - STAMP: the agency's stamp image, bottom-right (same placement as
 *    the PAR-03 invoice renderer), only when the caller passes one.
 *    A stamp-less agency renders cleanly with no placeholder artefact
 *    (the N7 discipline from invoicePdf).
 *  - QR: a QR code, bottom-centre, encoding the booking reference plus
 *    the agency identifier (see contractSnapshotQrPayload). No URL, no
 *    token, no signature material — the payload is display data only
 *    and no new public verification endpoint is invented.
 *  - ÉTAT GRID: the out (handover) + in (return) inspection checklists
 *    (spare wheel & tools, radio, washed) as one grid. A missing
 *    inspection or a missing checklist key prints 'not recorded' —
 *    never a fabricated state. A booking with no inspections at all
 *    prints the explicit 'No inspection recorded.' empty state.
 *
 * Text discipline (same as invoicePdf / cashSessionPdf): pdf-lib's
 * standard Helvetica encodes WinAnsi only, so typographic characters
 * are folded and anything outside Latin-1 is dropped. French labels
 * are Latin-1 and survive. The main page therefore carries EN + FR
 * labels (the same limitation as every other PDF in the product —
 * the admin UI itself stays fully FR/AR). The grid uses the
 * established `|`-column rows the invoice, Z-report and snapshot
 * already use.
 *
 * GA-Q4-1 — contract terms pages (FR then AR): the FR terms render in
 * Helvetica (same WinAnsi discipline); the AR terms render in the
 * embedded Amiri font after reshaping + bidi reordering (see
 * utils/arabicText). pdf-lib's fontkit SUBSETTING drops the Arabic
 * presentation-form glyphs (blank render, proven on the VM), so the
 * font is embedded with subset:false — each snapshot PDF carries the
 * full Amiri program (~200 KB compressed). Terms are rendered from
 * the snapshot's STORED terms (input.terms), never from live agency
 * settings: a reprint shows the terms as issued.
 */

// QR payload (recorded decision, GA-PAR-14): `GA-CONTRACT:<reference>:
// <supplierId>`. The `GA-CONTRACT:` prefix makes the code self-describing
// so a bare reference can never be mistaken for it; the two fields are
// exactly the brief's "booking reference plus the agency identifier".
// Nothing secret is encoded: the reference is already printed on the
// document and the supplier ObjectId is a non-secret record identifier.
export const contractSnapshotQrPayload = (reference: string, supplierId: string): string =>
  `GA-CONTRACT:${reference}:${supplierId}`

export const generateContractQrPng = async (payload: string): Promise<Buffer> =>
  QRCode.toBuffer(payload, { errorCorrectionLevel: 'M', margin: 1, width: 240 })

export interface ContractSnapshotPdfChecklist {
  spareWheelAndTools?: boolean
  radio?: boolean
  washed?: boolean
}

export interface ContractSnapshotPdfInspection {
  type: string
  occurredAt: Date | string
  odometer?: number | null
  fuelLevel?: number | null
  condition?: string
  damageNote?: string
  damageZones?: string[]
  checklist?: ContractSnapshotPdfChecklist | null
}

export interface ContractSnapshotPdfCharge {
  type: string
  amount: number
  currency: string
  reason: string
  status: string
}

export interface ContractSnapshotPdfInput {
  reference: string
  rentalTotal?: number
  /** Delivery to the customer (22 Dec 2026), when requested. */
  delivery?: { address?: string, phone?: string, fee: number } | null
  /** Collection from the customer (22 Dec 2026), when requested. */
  collection?: { address?: string, phone?: string, fee: number } | null
  currency: string
  period?: { plannedFrom?: Date | string, plannedTo?: Date | string, actualFrom?: Date | string, actualTo?: Date | string } | null
  inspections: ContractSnapshotPdfInspection[]
  charges: ContractSnapshotPdfCharge[]
  onlineSignature?: { signedAt: Date | string, contentHash?: string } | null
  /** Wave D — client signature drawn/uploaded at handover (inspection
   *  record), used when there is no online signature. */
  handoverSignature?: { signedAt: Date | string } | null
  /** Stored online-signature PNG bytes (PAR-12); corrupt bytes degrade to text-only. */
  signatureImage?: Buffer | Uint8Array | null
  /** R16 P3-9 residual — explicit placeholder when a signature IS on
   * file but cannot be embedded (pre-fix WebP/PDF handover signature:
   * pdf-lib embeds PNG/JPG only and no WebP decoder is bundled).
   * Printed verbatim so the PDF never silently omits the signature. */
  signaturePlaceholder?: string | null
  /** Agency stamp image bytes (PAR-14); only embedded when present and decodable. */
  stampImage?: Buffer | Uint8Array | null
  /** True when the caller asked for a stamp (withStamp). The text line
   *  reports the ACTUAL embed outcome (see renderContractSnapshotPdf),
   *  never this flag alone. */
  stampRequested: boolean
  /** Rendered QR PNG for qrPayload; a failed generation degrades to the text line only. */
  qrPng?: Buffer | Uint8Array | null
  qrPayload: string
  generatedAt: Date | string
  /** GA-Q4-1: agency contract terms as stored on the snapshot at issue
   *  (FR + AR). Absent/empty on snapshots issued before this change —
   *  those render with NO terms section (backward compatible). */
  terms?: { fr?: string | null, ar?: string | null } | null
}

// Same WinAnsi discipline as invoicePdf.ts: fold typographic characters
// and drop anything outside Latin-1 so agency/client names with accents
// survive while exotic glyphs degrade instead of throwing.
const sanitize = (value: unknown): string => String(value ?? '')
  .replace(/—/g, '-')
  .replace(/–/g, '-')
  .replace(/’/g, "'")
  .replace(/‘/g, "'")
  .replace(/“/g, '"')
  .replace(/”/g, '"')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')

const fmtCasa = (v?: Date | string | null): string => {
  if (!v) return '-'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '-'
  const p = (n: number) => String(n).padStart(2, '0')
  const w = casablancaWallParts(d)
  return `${p(w.day)}/${p(w.month)}/${w.year} ${p(w.hour)}:${p(w.minute)} (Casablanca)`
}

const CHECKLIST_ROWS: { key: keyof ContractSnapshotPdfChecklist, label: string }[] = [
  { key: 'spareWheelAndTools', label: 'Spare wheel & tools' },
  { key: 'radio', label: 'Radio' },
  { key: 'washed', label: 'Washed' },
]

const checklistState = (value: boolean | undefined): string =>
  value === true ? 'Yes' : value === false ? 'No' : 'not recorded'

const etatGridLines = (inspections: ContractSnapshotPdfInspection[]): string[] => {
  const lines = ['', 'Vehicle condition / État des lieux (handover -> return):']
  if (inspections.length === 0) {
    // Explicit empty state — never a crash, never a fabricated checklist.
    lines.push('No inspection recorded.')
    return lines
  }
  const latestOf = (type: string) => {
    const rows = inspections.filter((x) => x.type === type)
    return rows.length > 0 ? rows[rows.length - 1] : undefined
  }
  const handover = latestOf('handover')
  const returnInsp = latestOf('return')
  lines.push('Item | Out (handover) | In (return)')
  for (const row of CHECKLIST_ROWS) {
    const out = handover ? checklistState(handover.checklist?.[row.key]) : 'no inspection recorded'
    const inn = returnInsp ? checklistState(returnInsp.checklist?.[row.key]) : 'no inspection recorded'
    lines.push(`${row.label} | ${out} | ${inn}`)
  }
  return lines
}

export const renderContractSnapshotPdf = async (input: ContractSnapshotPdfInput): Promise<Buffer> => {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([612, 792])
  const font = await pdf.embedFont(StandardFonts.Helvetica)

  // GA-PAR-14 FIX (F1): the stamp text line must reflect ACTUAL embed
  // success, not merely that bytes were read. A corrupt stamp file reads
  // fine but fails both embedPng/embedJpg, so the embed is attempted
  // here — before the text lines are composed — and the line below is
  // computed from the outcome. A missing/corrupt stamp degrades to a
  // stamp-less PDF (the caller logs the read failure), never to a failed
  // snapshot. The embedded image object is kept and drawn below.
  let stampImageObj: PDFImage | null = null
  let stampEmbedded = false
  if (input.stampImage && input.stampImage.length > 0) {
    try {
      try {
        stampImageObj = await pdf.embedPng(input.stampImage)
      } catch {
        stampImageObj = await pdf.embedJpg(input.stampImage)
      }
      stampEmbedded = true
    } catch {
      // Corrupt stamp bytes: no image embedded, and the text line says so.
      stampImageObj = null
    }
  }

  // R16 P3-9 — attempt the signature embed BEFORE composing the text
  // lines (same discipline as the stamp above), so a signature that
  // exists but cannot embed (corrupt bytes, or a WebP/PDF file the
  // caller flagged via signaturePlaceholder) prints an explicit
  // placeholder note instead of being silently absent.
  let signatureImageObj: PDFImage | null = null
  if (input.signatureImage && input.signatureImage.length > 0) {
    try {
      try {
        signatureImageObj = await pdf.embedPng(input.signatureImage)
      } catch {
        signatureImageObj = await pdf.embedJpg(input.signatureImage)
      }
    } catch {
      signatureImageObj = null
    }
  }
  const signatureExpected = !!(input.onlineSignature?.signedAt || input.handoverSignature?.signedAt || input.signaturePlaceholder)
  const signaturePlaceholderLine = signatureExpected && !signatureImageObj
    ? (input.signaturePlaceholder
      || 'Client signature: on file but could not be embedded in this PDF - see the contract attachments.')
    : null

  // The pre-PAR-14 text block is reproduced verbatim (PAR-02 reference,
  // PAR-12 signature lines); PAR-14 appends the état grid, the stamp line
  // and the QR payload line after it.
  const lines: string[] = [
    `${env.WEBSITE_NAME} contract snapshot`,
    `Contract: ${input.reference}`,
    `Generated: ${new Date(input.generatedAt).toISOString()}`,
    `Rental total: ${input.rentalTotal ?? '-'} ${input.currency}`,
    ...(input.period ? [
      `Depart prevu / Planned pickup: ${fmtCasa(input.period.plannedFrom)}`,
      `Retour prevu / Planned return: ${fmtCasa(input.period.plannedTo)}`,
      `Sortie reelle / Actual pickup: ${fmtCasa(input.period.actualFrom)}`,
      `Retour reel / Actual return: ${fmtCasa(input.period.actualTo)}`,
    ] : []),
    ...(input.delivery
      ? [`Delivery to customer: ${input.delivery.address || '-'}${input.delivery.phone ? ` (${input.delivery.phone})` : ''} - fee ${input.delivery.fee} ${input.currency} (included in rental total)`]
      : []),
    ...(input.collection
      ? [`Collection from customer: ${input.collection.address || '-'}${input.collection.phone ? ` (${input.collection.phone})` : ''} - fee ${input.collection.fee} ${input.currency} (included in rental total)`]
      : []),
    '',
    'Inspections:',
    ...input.inspections.map((x) => `${x.type} | ${fmtCasa(x.occurredAt)} | odometer ${x.odometer ?? '-'} | fuel ${x.fuelLevel ?? '-'} | ${x.condition || ''} | damage ${x.damageNote || '-'}${x.damageZones?.length ? ` | zones ${x.damageZones.join(',')}` : ''}`),
  ]
  lines.push(...etatGridLines(input.inspections))
  lines.push(
    '',
    'Approved charges:',
    ...input.charges.filter((x) => x.status === 'approved').map((x) => `${x.type} | ${x.amount} ${x.currency} | ${x.reason}`),
    // GA-PAR-12: when the client signed online before this snapshot was
    // created, the snapshot records it (timestamp line here, signature
    // image embedded below). Existing snapshots are never re-rendered —
    // snapshots stay immutable once created.
    ...(input.onlineSignature?.signedAt
      ? ['', `Client signed online: ${new Date(input.onlineSignature.signedAt).toISOString()}`, `Signature SHA-256: ${input.onlineSignature.contentHash || ''}`]
      : input.handoverSignature?.signedAt
        ? ['', `Client signed at handover: ${new Date(input.handoverSignature.signedAt).toISOString()}`]
        : []),
    ...(signaturePlaceholderLine ? [signaturePlaceholderLine] : []),
    '',
    input.stampRequested
      ? (stampEmbedded ? 'Stamp: included' : 'Stamp: not included (no stamp on file)')
      : 'Stamp: not included',
    `Contract QR: ${input.qrPayload}`,
  )

  page.drawText(sanitize(lines.join('\n')), {
    x: 36, y: 756, size: 9, font, color: rgb(0.1, 0.1, 0.1), maxWidth: 540, lineHeight: 13,
  })

  // GA-PAR-12: embed the recorded online signature image at the foot of
  // the snapshot when one exists at snapshot-creation time. A missing /
  // corrupt file degrades to the timestamp/hash text lines above (the
  // caller logs the read failure), never to a failed snapshot.
  if (signatureImageObj) {
    const scale = Math.min(200 / signatureImageObj.width, 64 / signatureImageObj.height, 1)
    page.drawText(input.onlineSignature?.signedAt ? 'Client signature (signed online):' : 'Client signature (at handover):', { x: 36, y: 108, size: 9, font, color: rgb(0.1, 0.1, 0.1) })
    page.drawImage(signatureImageObj, {
      x: 36,
      y: 36,
      width: signatureImageObj.width * scale,
      height: signatureImageObj.height * scale,
    })
  }

  // GA-PAR-14: QR code, bottom-centre between the signature (x 36-236)
  // and the stamp (x 456-576). The payload is also printed as a text
  // line above, so the document stays verifiable without image decoding.
  if (input.qrPng && input.qrPng.length > 0) {
    try {
      const qrImage = await pdf.embedPng(input.qrPng)
      page.drawText('Scan to verify contract:', { x: 258, y: 140, size: 9, font, color: rgb(0.1, 0.1, 0.1) })
      page.drawImage(qrImage, { x: 258, y: 36, width: 96, height: 96 })
    } catch {
      // A corrupt QR buffer must never break snapshot generation.
    }
  }

  // GA-PAR-14: agency stamp, bottom-right (same placement as the PAR-03
  // invoice renderer). Only drawn when the embed above succeeded; a
  // stamp-less agency renders cleanly with no placeholder artefact.
  // The embed was already attempted before the text lines were composed
  // (F1 fix), so this block only draws the stored image object.
  if (stampImageObj) {
    const width = Math.min(120, (stampImageObj.width / stampImageObj.height) * 110)
    const height = (stampImageObj.height / stampImageObj.width) * width
    page.drawImage(stampImageObj, { x: 612 - 36 - width, y: 36, width, height })
  }

  // GA-Q4-1: contract terms pages — FR section first, then the AR
  // section. Terms come from input.terms (the snapshot's stored terms
  // at issue), never from live settings. A snapshot with no terms
  // renders no extra page at all.
  const termsFr = (input.terms?.fr || '').trim()
  const termsAr = (input.terms?.ar || '').trim()
  if (termsFr !== '' || termsAr !== '') {
    const TERMS_MARGIN = 36
    const TERMS_WIDTH = 540
    const TERMS_RIGHT = 612 - TERMS_MARGIN
    const TERMS_COLOR = rgb(0.1, 0.1, 0.1)
    let termsPage = pdf.addPage([612, 792])
    let termsY = 756
    const termsNewPage = () => {
      termsPage = pdf.addPage([612, 792])
      termsY = 756
    }
    const termsNeed = (height: number) => {
      if (termsY - height < 48) {
        termsNewPage()
      }
    }
    termsPage.drawText('Contract terms / Conditions du contrat', {
      x: TERMS_MARGIN, y: termsY, size: 12, font, color: TERMS_COLOR,
    })
    termsY -= 22
    if (termsFr !== '') {
      termsPage.drawText('Conditions du contrat (FR)', {
        x: TERMS_MARGIN, y: termsY, size: 10, font, color: TERMS_COLOR,
      })
      termsY -= 16
      for (const paragraph of termsFr.split(/\r?\n/)) {
        const lines = wrapLatinParagraph(sanitize(paragraph), font, 9, TERMS_WIDTH)
        for (const line of lines) {
          termsNeed(13)
          if (line !== '') {
            termsPage.drawText(line, {
              x: TERMS_MARGIN, y: termsY, size: 9, font, color: TERMS_COLOR,
            })
          }
          termsY -= 13
        }
        termsY -= 4
      }
    }
    if (termsAr !== '') {
      // Amiri embed (subset:false — subsetting drops the Arabic
      // presentation-form glyphs). A failed embed degrades to "FR
      // section only": the bytes are compile-time constants, so this
      // is near-impossible, but it must never break a snapshot.
      let arabicFont: PDFFont | null = null
      try {
        pdf.registerFontkit(fontkit)
        arabicFont = await pdf.embedFont(amiriRegularFontBytes(), { subset: false })
      } catch {
        arabicFont = null
      }
      if (arabicFont) {
        // Draw one visual line as a sequence of runs (Arabic-script
        // runs vs everything else), left to right in visual order:
        // fontkit's layout() reverses digit runs inside a mixed
        // Arabic string drawn whole ("150" -> "051"); a run drawn
        // alone renders correctly (see arabicText.ts quirk note).
        const drawArabicLine = (visual: string, size: number) => {
          // fontkit layout() reverses Arabic-dominant strings (render-proven
          // 19 Dec 2026); draw reversed visual so it reverses back correct.
          const drawn = [...visual].reverse().join('')
          termsPage.drawText(drawn, {
            x: TERMS_RIGHT - arabicFont.widthOfTextAtSize(visual, size), y: termsY, size, font: arabicFont, color: TERMS_COLOR,
          })
        }
        termsNeed(32)
        drawArabicLine(shapeArabicLine('شروط العقد'), 12)
        termsY -= 20
        for (const paragraph of termsAr.split(/\r?\n/)) {
          const lines = wrapArabicParagraph(paragraph, arabicFont, 11, TERMS_WIDTH)
          for (const line of lines) {
            termsNeed(16)
            if (line !== '') {
              drawArabicLine(line, 11)
            }
            termsY -= 16
          }
          termsY -= 4
        }
      }
    }
  }

  const bytes = await pdf.save()
  return Buffer.from(bytes)
}

export default renderContractSnapshotPdf
