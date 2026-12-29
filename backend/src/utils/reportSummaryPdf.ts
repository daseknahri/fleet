import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'

/**
 * One-PDF-door period summary (28 Dec 2026). Pure renderer: the
 * caller (reportController.summaryPdf) passes the SAME build()
 * result as the JSON/CSV, so the document can never disagree with
 * the screen. Each KPI prints its formula underneath (the Car-Pro
 * legibility steal). Deposits are labelled held money, never revenue.
 */
export interface ReportSummaryPdfInput {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  from: Date
  to: Date
  metrics: Record<string, number | null>
  bestClients: Array<{ name: string, collected: number, contracts: number }>
}

const sanitize = (value: unknown): string => String(value ?? '')
  .replace(/—/g, '-').replace(/–/g, '-').replace(/’/g, "'")
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
const money = (n: number | null | undefined, c: string) => `${Number(n || 0).toFixed(2)} ${c}`
const day = (d: Date) => new Date(d).toISOString().slice(0, 10)

export const renderReportSummaryPdf = async (input: ReportSummaryPdfInput): Promise<Buffer> => {
  const m = input.metrics
  const cur = (input.currency || 'MAD').toUpperCase()
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let page = doc.addPage([595, 842])
  let y = 800
  const line = (text: string, size = 11, isBold = false, gap = 16) => {
    if (y < 60) { page = doc.addPage([595, 842]); y = 800 }
    page.drawText(sanitize(text), { x: 48, y, size, font: isBold ? bold : font, color: rgb(0.1, 0.1, 0.1) })
    y -= gap
  }
  line('Rapport de periode / Period report', 16, true, 24)
  line(`${day(input.from)} -> ${day(input.to)} · ${input.timezone} · dictionnaire v${input.metricDictionaryVersion}`, 10, false, 26)
  const kpi = (label: string, value: string, formula: string) => {
    line(`${label}: ${value}`, 12, true, 15)
    line(`  ${formula}`, 9, false, 22)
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
  y -= 8
  line('Meilleurs clients (par encaisse)', 13, true, 20)
  if (input.bestClients.length === 0) line('Aucun encaissement sur la periode.', 11)
  input.bestClients.forEach((c, i) => {
    line(`${i + 1}. ${c.name || '-'} — ${money(c.collected, cur)} · ${c.contracts} contrat(s)`, 11, false, 18)
  })
  return Buffer.from(await doc.save())
}
