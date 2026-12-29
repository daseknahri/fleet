/**
 * Loan amortisation schedule parser — PROTOTYPE (28 Dec 2026).
 *
 * Parses the TEXT of a bank amortisation table (copied from the PDF
 * or extracted by a future PDF-text step) into review rows. It is
 * pure and writes NOTHING: the preview endpoint returns these rows
 * for the operator to review/correct, and no payment, obligation or
 * expense is ever created from unreviewed rows. Saving reviewed rows
 * is a separate, gated design step (see
 * docs/partners-sous-location-design-2026-12-28.md, loan section).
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
export interface LoanScheduleParse {
  rows: LoanScheduleRow[]
  warnings: string[]
  totalInstalments: number
  firstDueDate?: string
  lastDueDate?: string
  /** Always false: parsing never persists anything. */
  saved: false
}

const DATE_RE = /(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/
const AMOUNT_RE = /-?\d{1,3}(?:[ \u00a0\u202f]\d{3})*(?:[,.]\d{1,2})?|-?\d+(?:[,.]\d{1,2})?/g

const toAmount = (raw: string): number => Number(raw.replace(/[ \u00a0\u202f]/g, '').replace(',', '.'))

export const parseLoanScheduleText = (text: string): LoanScheduleParse => {
  const rows: LoanScheduleRow[] = []
  const warnings: string[] = []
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
      warnings.push(`No amount on line: ${raw.slice(0, 80)}`)
      continue
    }
    const [instalment, principal, interest, balanceAfter] = amounts
    if (instalment <= 0) {
      warnings.push(`Non-positive instalment on line: ${raw.slice(0, 80)}`)
      continue
    }
    if (principal !== undefined && interest !== undefined
      && Math.abs(principal + interest - instalment) > 0.02) {
      warnings.push(`Principal + interest != instalment on ${dueDate} (review before saving)`)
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
    if (seen.has(row.dueDate)) warnings.push(`Duplicate due date ${row.dueDate} (review before saving)`)
    seen.add(row.dueDate)
  }
  if (rows.length === 0) warnings.push('No schedule rows found in the pasted text.')
  return {
    rows,
    warnings,
    totalInstalments: Number(rows.reduce((s, r) => s + r.instalment, 0).toFixed(2)),
    firstDueDate: rows[0]?.dueDate,
    lastDueDate: rows[rows.length - 1]?.dueDate,
    saved: false,
  }
}
