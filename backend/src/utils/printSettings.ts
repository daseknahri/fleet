/**
 * Car-Pro R2 (P1.12) — contract/document print settings, safe subset.
 *
 * Stored on the supplier record (agency-level configuration, same
 * pattern as fiscal identity / contract terms). Only the subset that
 * is presentation-safe ships here:
 *  - maskPrices: printed contract shows #### instead of price figures
 *    (client copy); fiscal documents (invoice) are never masked.
 *  - copies: 1 or 2 printed copies of the same document in one PDF.
 *  - reviewLink: agency review URL printed on the contract/devis.
 *  - footerCode: short agency code printed in the footer (Car-Pro's
 *    "F:DPL 1" style marker) — free text the agency owns, never a
 *    fiscal number invented by the app.
 * Numbering/colour/layout variants stay out until the eye asks.
 * Settings are read at print time; issued invoice money/identity stay
 * frozen in their snapshots regardless of these presentation choices.
 */

export interface PrintSettings {
  maskPrices?: boolean
  copies?: number
  reviewLink?: string
  footerCode?: string
}

export interface ResolvedPrintSettings {
  maskPrices: boolean
  copies: 1 | 2
  reviewLink?: string
  footerCode?: string
}

export const resolvePrintSettings = (stored?: PrintSettings | null): ResolvedPrintSettings => ({
  maskPrices: stored?.maskPrices === true,
  copies: stored?.copies === 2 ? 2 : 1,
  reviewLink: typeof stored?.reviewLink === 'string' && stored.reviewLink.trim() ? stored.reviewLink.trim() : undefined,
  footerCode: typeof stored?.footerCode === 'string' && stored.footerCode.trim() ? stored.footerCode.trim() : undefined,
})

export type PrintSettingsNormalizeResult =
  | { ok: true, present: boolean, value?: PrintSettings }
  | { ok: false, error: string }

/**
 * Validate `body.printSettings`. Absent = leave stored value untouched
 * (older forms); present = whole-object replace (the settings form
 * sends every field), present null/empty object = clear to defaults.
 */
export const normalizePrintSettings = (
  input: Record<string, unknown> | undefined | null,
): PrintSettingsNormalizeResult => {
  if (!input || !Object.prototype.hasOwnProperty.call(input, 'printSettings')
    || typeof input.printSettings === 'undefined') {
    return { ok: true, present: false }
  }
  const raw = input.printSettings
  if (raw === null) {
    return { ok: true, present: true, value: undefined }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid print settings' }
  }
  const obj = raw as Record<string, unknown>
  const value: PrintSettings = {}

  if (obj.maskPrices !== undefined) {
    if (typeof obj.maskPrices !== 'boolean') {
      return { ok: false, error: 'Invalid print settings: maskPrices' }
    }
    value.maskPrices = obj.maskPrices
  }
  if (obj.copies !== undefined && obj.copies !== null && obj.copies !== '') {
    const copies = Number(obj.copies)
    if (copies !== 1 && copies !== 2) {
      return { ok: false, error: 'Invalid print settings: copies must be 1 or 2' }
    }
    value.copies = copies
  }
  if (obj.reviewLink !== undefined && obj.reviewLink !== null) {
    if (typeof obj.reviewLink !== 'string') {
      return { ok: false, error: 'Invalid print settings: reviewLink' }
    }
    const link = obj.reviewLink.trim()
    if (link) {
      if (link.length > 500) {
        return { ok: false, error: 'Invalid print settings: reviewLink too long' }
      }
      let url: URL
      try {
        url = new URL(link)
      } catch {
        return { ok: false, error: 'Invalid print settings: reviewLink must be a full http(s) link' }
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { ok: false, error: 'Invalid print settings: reviewLink must be a full http(s) link' }
      }
      value.reviewLink = link
    }
  }
  if (obj.footerCode !== undefined && obj.footerCode !== null) {
    if (typeof obj.footerCode !== 'string' || obj.footerCode.trim().length > 40) {
      return { ok: false, error: 'Invalid print settings: footerCode' }
    }
    const code = obj.footerCode.trim()
    if (code) {
      value.footerCode = code
    }
  }
  return { ok: true, present: true, value }
}
