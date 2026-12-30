import zlib from 'zlib'

/**
 * Loan amortisation schedule parser (28 Dec 2026 prototype;
 * 29 Dec 2026 loan/import lane: real PDF reading + plain warning
 * codes the UI localizes).
 *
 * Parses the TEXT of a bank amortisation table (extracted from the
 * PDF the owner picked, or pasted) into review rows. It is pure
 * and writes NOTHING: the preview endpoint returns these rows for
 * the operator to review/edit, and no payment, obligation or
 * expense is ever created from unreviewed rows. Saving reviewed
 * rows is the separate confirm endpoint, tapped by the owner.
 *
 * Accepted row shapes (FR bank tables):
 *   15/01/2027  2 450,00  1 900,00  550,00  48 100,00
 *   2027-01-15  2450.00
 * Columns after the date: instalment, then optionally principal,
 * interest, remaining balance — in that order. Ambiguous rows are
 * kept with a warning, never silently dropped or invented.
 */
export interface LoanScheduleRow {
  dueDate: string
  instalment: number
  principal?: number
  interest?: number
  balanceAfter?: number
  raw: string
}
export interface LoanScheduleWarning {
  /** Stable code; the UI shows the plain sentence in FR/AR/EN. */
  code: 'no-amount' | 'non-positive' | 'split-mismatch' | 'duplicate-date' | 'no-rows' | 'pdf-no-text'
  detail?: string
}
export interface LoanScheduleParse {
  rows: LoanScheduleRow[]
  warnings: LoanScheduleWarning[]
  totalInstalments: number
  firstDueDate?: string
  lastDueDate?: string
  /** Always false: parsing never persists anything. */
  saved: false
}

const DATE_RE = /(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/
// Longest-first: '2500,00' (unspaced) and '2 500,00' (spaced) are
// both 2500 — a {1,3} head read the unspaced form as 250.
const AMOUNT_RE = /-?\d+(?:[ \u00a0\u202f]\d{3})*(?:[,.]\d{1,2})?/g

const toAmount = (raw: string): number => Number(raw.replace(/[ \u00a0\u202f]/g, '').replace(',', '.'))

export const parseLoanScheduleText = (text: string): LoanScheduleParse => {
  const rows: LoanScheduleRow[] = []
  const warnings: LoanScheduleWarning[] = []
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (const raw of lines) {
    const dm = raw.match(DATE_RE)
    if (!dm) continue
    const dueDate = dm[1]
      ? `${dm[1]}-${dm[2]}-${dm[3]}`
      : `${dm[6]}-${dm[5].padStart(2, '0')}-${dm[4].padStart(2, '0')}`
    const rest = raw.slice((dm.index || 0) + dm[0].length)
    const amounts = (rest.match(AMOUNT_RE) || []).map(toAmount).filter((n) => Number.isFinite(n))
    if (amounts.length === 0) {
      warnings.push({ code: 'no-amount', detail: raw.slice(0, 80) })
      continue
    }
    const [instalment, principal, interest, balanceAfter] = amounts
    if (instalment <= 0) {
      warnings.push({ code: 'non-positive', detail: raw.slice(0, 80) })
      continue
    }
    if (principal !== undefined && interest !== undefined
      && Math.abs(principal + interest - instalment) > 0.02) {
      warnings.push({ code: 'split-mismatch', detail: dueDate })
    }
    rows.push({
      dueDate,
      instalment: Number(instalment.toFixed(2)),
      ...(principal !== undefined ? { principal: Number(principal.toFixed(2)) } : {}),
      ...(interest !== undefined ? { interest: Number(interest.toFixed(2)) } : {}),
      ...(balanceAfter !== undefined ? { balanceAfter: Number(balanceAfter.toFixed(2)) } : {}),
      raw,
    })
  }
  rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.dueDate)) warnings.push({ code: 'duplicate-date', detail: row.dueDate })
    seen.add(row.dueDate)
  }
  if (rows.length === 0) warnings.push({ code: 'no-rows' })
  return {
    rows,
    warnings,
    totalInstalments: Number(rows.reduce((s, r) => s + r.instalment, 0).toFixed(2)),
    firstDueDate: rows[0]?.dueDate,
    lastDueDate: rows[rows.length - 1]?.dueDate,
    saved: false,
  }
}

/**
 * Extract embedded text from a bank PDF (original code, no new
 * dependency): inflate FlateDecode streams and read the Tj/TJ/'/"
 * text-showing operators, literal and hex strings. Bank schedule
 * PDFs carry embedded text; a scanned/photo PDF has none and the
 * caller says so plainly instead of inventing rows. Text position
 * moves (Td/TD/T*) become line breaks so table rows stay rows.
 */
const decodePdfLiteral = (raw: string): string => raw
  .replace(/\\([nrtbf()\\])/g, (_m, c: string) => (
    { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' } as Record<string, string>
  )[c])
  .replace(/\\([0-7]{1,3})/g, (_m, oct: string) => String.fromCharCode(parseInt(oct, 8)))
  .replace(/\\\r?\n/g, '')

const decodePdfHex = (raw: string): string => {
  const hex = raw.replace(/\s+/g, '')
  const padded = hex.length % 2 ? `${hex}0` : hex
  let out = ''
  for (let i = 0; i + 1 < padded.length; i += 2) {
    out += String.fromCharCode(parseInt(padded.slice(i, i + 2), 16))
  }
  // UTF-16BE with BOM (some bank generators).
  if (out.startsWith('\u00fe\u00ff')) {
    let decoded = ''
    for (let i = 2; i + 1 < out.length; i += 2) {
      decoded += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1))
    }
    return decoded
  }
  return out
}

const textFromContentStream = (content: string): string => {
  let out = ''
  // Token walk: literal strings, hex strings, arrays, operators.
  const tokenRe = /\((?:\\.|[^\\()])*\)|<([0-9a-fA-F\s]+)>|\[((?:\\.|[^\]])*)\]|\b(Tj|TJ|'|"|Td|TD|T\*|ET)\b/g
  let pending: string[] = []
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = tokenRe.exec(content)) !== null) {
    const [token, hex, arrayBody, operator] = match
    if (operator) {
      if (operator === 'Tj' || operator === 'TJ' || operator === "'" || operator === '"') {
        out += pending.join('')
        if (operator === "'" || operator === '"') out += '\n'
        pending = []
      } else {
        // Td/TD/T*/ET: a move usually starts a new table row/cell.
        if (pending.length) {
          out += pending.join('')
          pending = []
        }
        if (!out.endsWith('\n')) out += '\n'
      }
    } else if (token.startsWith('(')) {
      pending.push(decodePdfLiteral(token.slice(1, -1)))
    } else if (hex !== undefined) {
      pending.push(decodePdfHex(hex))
    } else if (arrayBody !== undefined) {
      // TJ array: strings with kerning numbers; a large negative
      // kern is a word gap in bank tables.
      const parts = arrayBody.match(/\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>|-?\d+(?:\.\d+)?/g) || []
      for (const part of parts) {
        if (part.startsWith('(')) pending.push(decodePdfLiteral(part.slice(1, -1)))
        else if (part.startsWith('<')) pending.push(decodePdfHex(part.slice(1, -1)))
        else if (Number(part) < -120) pending.push(' ')
      }
    }
  }
  if (pending.length) out += pending.join('')
  return out
}

export const extractPdfText = (buffer: Buffer): string => {
  if (!buffer || buffer.length < 5 || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return ''
  }
  const latin = buffer.toString('latin1')
  const chunks: string[] = []
  const streamRe = /stream\r?\n/g
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = streamRe.exec(latin)) !== null) {
    const start = match.index + match[0].length
    const end = latin.indexOf('endstream', start)
    if (end < 0) break
    const raw = buffer.subarray(start, end)
    let content: string | null = null
    try {
      content = zlib.inflateSync(raw).toString('latin1')
    } catch {
      try {
        content = zlib.inflateRawSync(raw).toString('latin1')
      } catch {
        // Uncompressed stream: only useful if it shows text.
        const plain = raw.toString('latin1')
        content = /\b(Tj|TJ)\b/.test(plain) ? plain : null
      }
    }
    if (content && /\b(Tj|TJ)\b/.test(content)) {
      chunks.push(textFromContentStream(content))
    }
    streamRe.lastIndex = end + 'endstream'.length
  }
  return chunks.join('\n')
    .replace(/[ \t]+/g, ' ')
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n')
}

/** Preview from the picked PDF: rows, or one plain reason why not. */
export const parseLoanSchedulePdf = (buffer: Buffer): LoanScheduleParse => {
  const text = extractPdfText(buffer)
  if (!text.trim()) {
    return { rows: [], warnings: [{ code: 'pdf-no-text' }], totalInstalments: 0, saved: false }
  }
  return parseLoanScheduleText(text)
}
