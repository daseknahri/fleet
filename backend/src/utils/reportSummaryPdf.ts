import { PDFDocument } from 'pdf-lib'
import { PdfTextLine, drawPdfLines, resolvePdfLocale } from './pdfText'

/**
 * One-PDF-door period summary (28 Dec 2026). Pure renderer: the
 * caller (reportController.summaryPdf) passes the SAME build()
 * result as the JSON/CSV, so the document can never disagree with
 * the screen. Each KPI prints its formula underneath (the Car-Pro
 * legibility steal). Deposits are labelled held money, never revenue.
 *
 * R27 P0 (gap-hunt #2): lines draw through pdfText, so Arabic
 * best-client names render (embedded Amiri) instead of being
 * stripped by the old Helvetica sanitize, and long client lists
 * wrap/paginate. KPI labels keep their established French wording.
 */

export interface ReportSummaryPdfInput {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  from: Date
  to: Date
  metrics: Record<string, number | null>
  bestClients: Array<{ name: string, collected: number, contracts: number }>
  /** Agency language, when the caller has it — label locale. */
  language?: string
}

const money = (n: number | null | undefined, c: string) => `${Number(n || 0).toFixed(2)} ${c}`
const day = (d: Date) => new Date(d).toISOString().slice(0, 10)

export const renderReportSummaryPdf = async (input: ReportSummaryPdfInput): Promise<Buffer> => {
  const m = input.metrics
  const cur = (input.currency || 'MAD').toUpperCase()
  const lines: PdfTextLine[] = [
    { text: 'Rapport de periode / Period report', bold: true, size: 16, gapAfter: 8 },
    { text: `${day(input.from)} -> ${day(input.to)} · ${input.timezone} · dictionnaire v${input.metricDictionaryVersion}`, size: 10, gapAfter: 10 },
  ]
  const kpi = (label: string, value: string, formula: string): void => {
    lines.push({ text: `${label}: ${value}`, bold: true, size: 12 })
    lines.push({ text: `  ${formula}`, size: 9, gapAfter: 6 })
  }
  kpi('Recettes encaissees', money(m.revenueCollectedTrue ?? m.revenueCollected, cur), 'Loyer encaisse + frais encaisses (argent nouveau; credits client et cautions exclus).')
  kpi('Cautions encaissees (a rendre)', money(m.depositsCollected, cur), 'Argent detenu pour les clients: jamais un revenu, jamais deduit du loyer.')
  kpi('Creance de location', money(m.receivable, cur), 'Somme, par contrat, du solde restant du (jamais negatif par contrat).')
  kpi('Taux de recouvrement', `${Number(m.collectionRateTruePct ?? m.collectionRatePct ?? 0).toFixed(2)}%`, '(Loyer encaisse + frais payes en especes ou retenus sur la caution) / montant des contrats.')
  kpi('Depenses payees', money(m.paidExpenses, cur), 'Depenses effectivement payees sur la periode (factures impayees exclues).')
  kpi('Autres revenus', money(m.otherIncome, cur), 'Encaissements manuels classes (vente, penalite, prestation, remboursement, autre), dates dans la periode. Apport caisse et entrees non classees exclus.')
  kpi('Marge estimee (tresorerie)', money(m.estimatedMarginTrue ?? m.estimatedMargin, cur), 'Recettes encaissees (vraies) + autres revenus - depenses payees.')
  kpi('Moyenne par contrat', money(m.avgPerContract, cur), `Recettes encaissees (vraies) / ${m.contracts || 0} contrats.`)
  kpi('Tarif journalier moyen', money(m.avgDailyRate, cur), `Recettes encaissees (vraies) / ${m.bookedVehicleDays || 0} jours-voiture loues.`)
  kpi('Utilisation de la flotte', `${Number(m.utilizationPercent || 0).toFixed(2)}%`, `Jours-voiture loues (${m.bookedVehicleDays || 0}) / jours-voiture du parc actif (${m.fleetCapacityDays || 0}).`)
  lines.push({ text: 'Meilleurs clients (par encaisse)', bold: true, size: 13, gapAfter: 4 })
  if (input.bestClients.length === 0) {
    lines.push({ text: 'Aucun encaissement sur la periode.', size: 11 })
  }
  input.bestClients.forEach((c, i) => {
    lines.push({ text: `${i + 1}. ${c.name || '-'} — ${money(c.collected, cur)} · ${c.contracts} contrat(s)`, size: 11, gapAfter: 2 })
  })
  const doc = await PDFDocument.create()
  await drawPdfLines(doc, lines, {
    pageSize: [595, 842],
    margin: 48,
    top: 800,
    bottom: 60,
    size: 11,
    lineHeight: 16,
    locale: resolvePdfLocale(input.language),
  })
  return Buffer.from(await doc.save())
}
