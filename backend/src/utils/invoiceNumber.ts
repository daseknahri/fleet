/**
 * OpFix27 D — invoice numbering primitives.
 *
 * The fiscal number is PREFIX-YEAR-000001, allocated from the
 * per-supplier, per-year Counter sequence at issue time
 * (invoiceController.issueInvoice claims Draft -> Issued first, so a
 * concurrent double-issue loser consumes no number). Values past
 * 999999 keep their full digits — uniqueness never truncates.
 */
export const formatInvoiceNumber = (prefix: string, year: number, value: number): string =>
  `${prefix}-${year}-${String(value).padStart(6, '0')}`

/**
 * "Not numbered yet" as a Mongo filter fragment. Absent, null and
 * blank all mean unnumbered: filtering on `$exists: false` alone
 * left a draft stored with `number: null` claimed Issued, then
 * unnumberable, then un-rollbackable — an Issued invoice with no
 * fiscal number. Spread into the numbering and rollback updates.
 */
export const unnumberedInvoiceFilter = {
  $or: [{ number: { $exists: false } }, { number: null }, { number: '' }],
}
