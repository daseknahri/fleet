/**
 * R25 — CSV cell escaping for the money/report exports.
 *
 * Quoting alone does not stop spreadsheet formula injection: a cell
 * whose text starts with =, +, - or @ (a client name, cash note or
 * car label a customer/staff member controls) is evaluated as a
 * formula when the owner opens the export in Excel/Sheets. Such
 * cells are prefixed with an apostrophe (OWASP CSV-injection rule,
 * leading whitespace/tab/CR included). Plain numbers keep their
 * numeric form — a negative amount '-12.00' must stay summable, so
 * it is never prefixed.
 */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/

/**
 * OpFix27 D — a whole CSV export document. The UTF-8 BOM is what
 * makes Excel (the owner's spreadsheet) decode Arabic/French client
 * and car names as UTF-8 instead of mojibake; without it every
 * export with a non-ASCII name opened garbled. CRLF endings, one
 * trailing CRLF. Every export send site goes through here.
 */
export const CSV_BOM = '\uFEFF'
export const CSV_EOL = '\r\n'

export const csvDocument = (lines: string[]): string =>
  CSV_BOM + lines.join(CSV_EOL) + CSV_EOL

export const escapeCsvCell = (v: unknown): string => {
  const text = String(v ?? '')
  const trimmed = text.replace(/^[\s\t\r]+/, '')
  const dangerous = /^[=+\-@]/.test(trimmed) && !PLAIN_NUMBER.test(trimmed)
  const safe = dangerous ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}
