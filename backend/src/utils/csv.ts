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

export const escapeCsvCell = (v: unknown): string => {
  const text = String(v ?? '')
  const trimmed = text.replace(/^[\s\t\r]+/, '')
  const dangerous = /^[=+\-@]/.test(trimmed) && !PLAIN_NUMBER.test(trimmed)
  const safe = dangerous ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}
