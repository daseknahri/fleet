/**
 * Car-Pro R2 (P1.13) — devis/invoice side recap + TVA presentation.
 *
 * Pure presentation over STORED money: subtotal is the HT base (Q11 = HT
 * ruling, see fiscal.ts), taxAmount/taxRate are whatever the document
 * already carries (supplier VAT config or explicit override). This
 * helper NEVER recomputes tax from a rate and never invents a fiscal
 * status: it only states, in plain words, whether TVA was added on top
 * of the HT (TVA excluse du HT) or no TVA was added on this document
 * (the total is the price to pay). The stored total stays the truth;
 * `consistent` flags a stored total that disagrees with HT + TVA so a
 * renderer can keep printing the stored figures instead of hiding it.
 */

export interface DocumentRecapInput {
  subtotal: number
  taxAmount: number
  taxRate?: number | null
  total?: number
  days?: number | null
  dailyRate?: number | null
}

export type TvaPresentation = 'added' | 'none'

export interface DocumentRecap {
  ht: number
  tva: number
  ttc: number
  taxRate: number | null
  tvaPresentation: TvaPresentation
  daysLine?: { days: number, dailyRate: number, amount: number }
  consistent: boolean
}

const round2 = (value: number): number => Number(Number(value || 0).toFixed(2))

export const buildDocumentRecap = (input: DocumentRecapInput): DocumentRecap => {
  const ht = round2(input.subtotal)
  const tva = round2(input.taxAmount)
  const ttc = input.total !== undefined && input.total !== null && Number.isFinite(input.total)
    ? round2(input.total)
    : round2(ht + tva)
  const taxRate = typeof input.taxRate === 'number' && Number.isFinite(input.taxRate) ? input.taxRate : null
  const days = typeof input.days === 'number' && Number.isFinite(input.days) && input.days > 0 ? input.days : undefined
  const dailyRate = typeof input.dailyRate === 'number' && Number.isFinite(input.dailyRate) && input.dailyRate >= 0
    ? round2(input.dailyRate)
    : undefined
  return {
    ht,
    tva,
    ttc,
    taxRate,
    tvaPresentation: tva > 0 ? 'added' : 'none',
    daysLine: days !== undefined && dailyRate !== undefined
      ? { days, dailyRate, amount: round2(days * dailyRate) }
      : undefined,
    consistent: Math.abs(ttc - round2(ht + tva)) < 0.005,
  }
}

const money = (amount: number, currency: string): string => `${Number(amount || 0).toFixed(2)} ${currency}`

/**
 * Recap lines for the printed document. Amounts are the stored
 * figures, byte-identical. R27/R28: labels localized fr (default, the
 * historical wording byte-identical) / ar / en / es by agency language.
 * The ar/en lines are plain translations of the fr statements only —
 * no new fiscal claim; Arabic wording joins the native check owed.
 */
export const documentRecapLines = (recap: DocumentRecap, currency: string, locale: 'fr' | 'ar' | 'en' | 'es' = 'fr'): string[] => {
  if (locale === 'ar') {
    const lines: string[] = ['الملخص:']
    if (recap.daysLine) {
      lines.push(`الكراء: ${recap.daysLine.days} يوم x ${money(recap.daysLine.dailyRate, currency)} = ${money(recap.daysLine.amount, currency)}`)
    }
    lines.push(`المجموع دون ضريبة (HT): ${money(recap.ht, currency)}`)
    if (recap.tvaPresentation === 'added') {
      lines.push(`الضريبة على القيمة المضافة (TVA)${recap.taxRate !== null ? ` (${recap.taxRate}%)` : ''}: ${money(recap.tva, currency)}`)
      lines.push('الضريبة غير مشمولة في المجموع دون ضريبة - أضيفت إلى المجموع شامل الضريبة أسفله.')
    } else {
      lines.push(`الضريبة على القيمة المضافة (TVA): ${money(0, currency)} - لم تضف أي ضريبة في هذه الوثيقة، المجموع هو الثمن الواجب أداؤه.`)
    }
    lines.push(`المجموع شامل الضريبة (TTC): ${money(recap.ttc, currency)}`)
    return lines
  }
  if (locale === 'en') {
    const lines: string[] = ['Summary:']
    if (recap.daysLine) {
      lines.push(`Rental: ${recap.daysLine.days} day(s) x ${money(recap.daysLine.dailyRate, currency)} = ${money(recap.daysLine.amount, currency)}`)
    }
    lines.push(`Subtotal (HT): ${money(recap.ht, currency)}`)
    if (recap.tvaPresentation === 'added') {
      lines.push(`VAT (TVA)${recap.taxRate !== null ? ` (${recap.taxRate}%)` : ''}: ${money(recap.tva, currency)}`)
      lines.push('VAT excluded from the subtotal - added to the total below.')
    } else {
      lines.push(`VAT (TVA): ${money(0, currency)} - no VAT added on this document, the total is the price to pay.`)
    }
    lines.push(`Total incl. VAT (TTC): ${money(recap.ttc, currency)}`)
    return lines
  }
  if (locale === 'es') {
    const lines: string[] = ['Resumen:']
    if (recap.daysLine) {
      lines.push(`Alquiler: ${recap.daysLine.days} día(s) x ${money(recap.daysLine.dailyRate, currency)} = ${money(recap.daysLine.amount, currency)}`)
    }
    lines.push(`Total sin IVA (HT): ${money(recap.ht, currency)}`)
    if (recap.tvaPresentation === 'added') {
      lines.push(`IVA (TVA)${recap.taxRate !== null ? ` (${recap.taxRate}%)` : ''}: ${money(recap.tva, currency)}`)
      lines.push('IVA no incluido en el total sin IVA: se añade al total con IVA siguiente.')
    } else {
      lines.push(`IVA (TVA): ${money(0, currency)} - no se añadió IVA en este documento, el total es el precio a pagar.`)
    }
    lines.push(`Total con IVA (TTC): ${money(recap.ttc, currency)}`)
    return lines
  }
  const lines: string[] = ['Recapitulatif:']
  if (recap.daysLine) {
    lines.push(`Location: ${recap.daysLine.days} jour(s) x ${money(recap.daysLine.dailyRate, currency)} = ${money(recap.daysLine.amount, currency)}`)
  }
  lines.push(`Total HT: ${money(recap.ht, currency)}`)
  if (recap.tvaPresentation === 'added') {
    lines.push(`TVA${recap.taxRate !== null ? ` (${recap.taxRate}%)` : ''}: ${money(recap.tva, currency)}`)
    lines.push('TVA excluse du HT - ajoutee au total TTC ci-dessous.')
  } else {
    lines.push(`TVA: ${money(0, currency)} - aucune TVA ajoutee sur ce document, le total est le prix a payer.`)
  }
  lines.push(`Total TTC: ${money(recap.ttc, currency)}`)
  return lines
}

/** Car-Pro P1.12 price masking: the printed copy shows ####, never a
 *  partial figure. Presentation only — stored money is untouched. */
export const maskedMoney = (amount: number | null | undefined, currency: string, mask: boolean): string => {
  if (amount === undefined || amount === null || Number.isNaN(Number(amount))) {
    return ''
  }
  return mask ? '####' : `${Number(amount).toLocaleString('fr-FR')} ${currency}`.trim()
}
