import { PDFDocument, PDFImage, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { amiriRegularFontBytes } from './arabicFontBase64'
import { shapeArabicLine, wrapArabicParagraph, wrapLatinParagraph } from './arabicText'
import { casablancaWallParts } from './casablancaWall'
import { maskedMoney } from './documentRecap'
import type { ResolvedPrintSettings } from './printSettings'

/**
 * Printable rental contract (checkpoint copy) — FR + AR, A4.
 * Available from reservation/handover (unlike the final snapshot, which
 * requires the return inspection). Pure renderer: caller passes figures.
 * Missing checkpoint-critical fields print as a blank fill-in line —
 * never invented.
 */
export interface PrintContractInput {
  reference: string
  generatedAt: Date | string
  status?: string
  agency: { name?: string, phone?: string, email?: string, address?: string, city?: string, ice?: string, rc?: string, identifiantFiscal?: string, patente?: string }
  driver: { fullName?: string, phone?: string, email?: string, birthDate?: Date | string, cinNumber?: string, cinExpiry?: Date | string, passportNumber?: string, passportExpiry?: Date | string, licenseNumber?: string, licenseExpiry?: Date | string, address?: string, companyName?: string, companyIce?: string }
  additionalDriverName?: string
  car: { name?: string, make?: string, model?: string, year?: number, licensePlate?: string, fuelPolicy?: string, mileageAllowance?: number, odometerKm?: number, insuranceProvider?: string, insurancePolicyNumber?: string, insuranceExpiryDate?: Date | string, technicalInspectionExpiryDate?: Date | string }
  rental: { from: Date | string, to: Date | string, pickupLocation?: string, dropOffLocation?: string, rentalTotal?: number, currency: string, deliveryAddress?: string, collectionAddress?: string, depositAmount?: number, depositMethod?: string, insuranceType?: string, franchiseAmount?: number, franchiseReducedAmount?: number, buybackTaken?: string, liabilityCap?: number, rcOnlyFullLiability?: boolean }
  handover?: { occurredAt?: Date | string, odometer?: number | null, fuelLevel?: number | null, condition?: string, damageNote?: string, damageZones?: string[], checklist?: { spareWheelAndTools?: boolean, radio?: boolean, washed?: boolean } | null } | null
  returnInspection?: { occurredAt?: Date | string, odometer?: number | null, fuelLevel?: number | null, condition?: string, damageNote?: string, damageZones?: string[], checklist?: { spareWheelAndTools?: boolean, radio?: boolean, washed?: boolean } | null } | null
  signatureImage?: Buffer | Uint8Array | null
  signedAt?: Date | string | null
  stampImage?: Buffer | Uint8Array | null
  qrPng?: Buffer | Uint8Array | null
  qrPayload: string
  terms?: { fr?: string | null, ar?: string | null } | null
  /** Car-Pro R2 (P1.12): print settings subset - price masking ####,
   *  footer code, review link, 1/2 copies. Presentation only. */
  printSettings?: ResolvedPrintSettings
}

const sanitize = (v: unknown): string => String(v ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
const fmtDate = (v?: Date | string | null): string => {
  if (!v) {
return ''
}
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) {
return ''
}
  const p = (n: number) => String(n).padStart(2, '0')
  const w = casablancaWallParts(d)
  return `${p(w.day)}/${p(w.month)}/${w.year} ${p(w.hour)}:${p(w.minute)}`
}
const fmtDay = (v?: Date | string | null): string => fmtDate(v).slice(0, 10)
const money = (v?: number | null, cur = ''): string => (v === undefined || v === null || Number.isNaN(Number(v)) ? '' : `${Number(v).toLocaleString('fr-FR')} ${cur}`.trim())
const BLANK = '..............................'
// Damage zones print in French (the contract's Latin language); the
// row label carries the Arabic. Unknown stored values print as-is.
const DAMAGE_ZONE_FR: Record<string, string> = {
  front: 'Avant', rear: 'Arriere', left: 'Gauche', right: 'Droite',
  roof: 'Toit', interior: 'Interieur', wheels: 'Roues', glass: 'Vitres',
}
const damageZonesFr = (zones?: string[]): string => (zones || []).map((z) => DAMAGE_ZONE_FR[z] || z).join(', ')

export const renderPrintContractPdf = async (input: PrintContractInput): Promise<Buffer> => {
  const pdf = await PDFDocument.create()
  pdf.setTitle(`Contrat de location ${input.reference}`)
  pdf.setSubject('Contrat de location de vehicule / عقد كراء سيارة')
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  let ar: PDFFont | null = null
  try {
 pdf.registerFontkit(fontkit); ar = await pdf.embedFont(amiriRegularFontBytes(), { subset: false }) 
} catch {
 ar = null 
}

  const W = 595.28; const H = 841.89; const M = 36; const RIGHT = W - M
  const ink = rgb(0.08, 0.1, 0.14); const grey = rgb(0.42, 0.46, 0.52); const line = rgb(0.78, 0.81, 0.86); const accent = rgb(0.05, 0.32, 0.62)
  let page: PDFPage = pdf.addPage([W, H]); let y = H - M
  const newPage = () => {
 page = pdf.addPage([W, H]); y = H - M 
}
  const need = (h: number) => {
 if (y - h < M + 18) {
newPage()
} 
}
  // fontkit layout() reverses an Arabic-dominant string (proven by render
  // test 19 Dec: visual string renders letter-reversed). Drawing the
  // reversed visual string lets fontkit reverse it back to correct visual.
  const drawArVisual = (visual: string, xRight: number, yy: number, size: number, color = ink) => {
    if (!ar || !visual) {
return
}
    const drawn = [...visual].reverse().join('')
    page.drawText(drawn, { x: xRight - ar.widthOfTextAtSize(visual, size), y: yy, size, font: ar, color })
  }
  const drawAr = (text: string, xRight: number, yy: number, size: number, color = ink) => drawArVisual(shapeArabicLine(text), xRight, yy, size, color)
  const mask = input.printSettings?.maskPrices === true
  const price = (v?: number | null, cur = ''): string => (mask ? maskedMoney(v, cur, true) : money(v, cur))
  const footer = () => {
    const code = input.printSettings?.footerCode ? `  |  ${input.printSettings.footerCode}` : ''
    page.drawText(sanitize(`Contrat ${input.reference} - page à conserver dans le véhicule${code} / `), { x: M, y: 24, size: 7.5, font, color: grey })
    drawAr('نسخة تُحفظ داخل السيارة', RIGHT, 24, 9, grey)
  }
  // header
  page.drawRectangle({ x: M, y: y - 46, width: RIGHT - M, height: 52, color: accent })
  page.drawText('CONTRAT DE LOCATION DE VÉHICULE', { x: M + 12, y: y - 18, size: 15, font: bold, color: rgb(1, 1, 1) })
  drawAr('عقد كراء سيارة', RIGHT - 12, y - 20, 17, rgb(1, 1, 1))
  page.drawText(sanitize(`N° ${input.reference}   |   Édité le ${fmtDate(input.generatedAt)}${input.status ? `   |   ${input.status}` : ''}`), { x: M + 12, y: y - 38, size: 9, font, color: rgb(1, 1, 1) })
  y -= 66
  page.drawText(sanitize('Document a presenter au controle routier avec le permis de conduire, la carte grise et l\'attestation d\'assurance du vehicule.'), { x: M, y, size: 8.5, font, color: grey, maxWidth: RIGHT - M })
  drawAr('وثيقة تُقدَّم عند المراقبة الطرقية مع رخصة السياقة والبطاقة الرمادية وشهادة التأمين.', RIGHT, y - 13, 10, grey)
  y -= 30

  const section = (fr: string, arText: string) => {
    need(30); y -= 6
    page.drawRectangle({ x: M, y: y - 4, width: RIGHT - M, height: 20, color: rgb(0.92, 0.95, 0.98) })
    page.drawText(sanitize(fr), { x: M + 8, y: y + 2, size: 10.5, font: bold, color: accent })
    drawAr(arText, RIGHT - 8, y + 1, 12, accent)
    y -= 24
  }
  const row = (fr: string, arText: string, value?: string, opts?: { big?: boolean }) => {
    const val = sanitize(value || '') || BLANK
    const size = opts?.big ? 11 : 9.5
    const lines = wrapLatinParagraph(val, opts?.big ? bold : font, size, 295)
    need(Math.max(16, lines.length * 13 + 3))
    page.drawText(sanitize(fr), { x: M + 8, y, size: 9, font, color: grey })
    drawAr(arText, M + 208, y - 1, 10.5, grey)
    lines.forEach((l, i) => page.drawText(l, { x: M + 220, y: y - i * 13, size, font: opts?.big ? bold : font, color: ink }))
    y -= Math.max(16, lines.length * 13 + 3)
    page.drawLine({ start: { x: M + 8, y: y + 9 }, end: { x: RIGHT - 8, y: y + 9 }, thickness: 0.4, color: line })
  }
  const two = (a: [string, string, string?], b: [string, string, string?]) => {
 row(a[0], a[1], a[2]); row(b[0], b[1], b[2]) 
}

  section('1. AGENCE DE LOCATION', 'وكالة الكراء')
  row('Agence', 'الوكالة', input.agency.name, { big: true })
  row('Adresse / Ville', 'العنوان / المدينة', [input.agency.address, input.agency.city].filter(Boolean).join(', '))
  two(['Téléphone / WhatsApp', 'الهاتف', input.agency.phone], ['E-mail', 'البريد الإلكتروني', input.agency.email])
  row('ICE / RC / IF', 'التعريف الجبائي', [input.agency.ice && `ICE ${input.agency.ice}`, input.agency.rc && `RC ${input.agency.rc}`, input.agency.identifiantFiscal && `IF ${input.agency.identifiantFiscal}`, input.agency.patente && `Patente ${input.agency.patente}`].filter(Boolean).join('  |  '))

  section('2. CONDUCTEUR AUTORISÉ', 'السائق المرخّص له')
  row('Nom complet', 'الاسم الكامل', input.driver.fullName, { big: true })
  two(['Date de naissance', 'تاريخ الازدياد', fmtDay(input.driver.birthDate)], ['Téléphone', 'الهاتف', input.driver.phone])
  two(['CIN N°', 'رقم البطاقة الوطنية', input.driver.cinNumber], ['CIN expiration', 'انتهاء البطاقة', fmtDay(input.driver.cinExpiry)])
  two(['Passeport N°', 'رقم جواز السفر', input.driver.passportNumber], ['Passeport expiration', 'انتهاء الجواز', fmtDay(input.driver.passportExpiry)])
  two(['Permis de conduire N°', 'رقم رخصة السياقة', input.driver.licenseNumber], ['Permis expiration', 'انتهاء الرخصة', fmtDay(input.driver.licenseExpiry)])
  row('Adresse', 'العنوان', input.driver.address)
  if (input.driver.companyName || input.driver.companyIce) {
    row('Societe / ICE client', 'الشركة / ICE الزبون', [input.driver.companyName, input.driver.companyIce && `ICE ${input.driver.companyIce}`].filter(Boolean).join('  |  '))
  }
  if (input.additionalDriverName) {
row('Conducteur additionnel', 'سائق إضافي', input.additionalDriverName)
}

  section('3. VÉHICULE', 'السيارة')
  row('Véhicule', 'السيارة', [input.car.make, input.car.model, input.car.year, input.car.name].filter(Boolean).join(' '), { big: true })
  row('Immatriculation', 'رقم التسجيل', input.car.licensePlate, { big: true })
  two(['Compteur (km)', 'العداد عند الانطلاق', input.handover?.odometer != null ? String(input.handover.odometer) : (input.car.odometerKm != null ? String(input.car.odometerKm) : '')],
    ['Carburant depart', 'الوقود عند الانطلاق', input.handover?.fuelLevel != null ? `${input.handover.fuelLevel}%` : ''])
  two(['Assurance', 'التأمين', [input.car.insuranceProvider, input.car.insurancePolicyNumber && `Police ${input.car.insurancePolicyNumber}`].filter(Boolean).join(' - ')],
    ['Assurance expiration', 'انتهاء التأمين', fmtDay(input.car.insuranceExpiryDate)])
  row('Visite technique exp.', 'انتهاء الفحص التقني', fmtDay(input.car.technicalInspectionExpiryDate))

  section('4. PÉRIODE ET CONDITIONS', 'المدة والشروط')
  two(['Départ prévu', 'الانطلاق المقرر', fmtDate(input.rental.from)], ['Retour prévu', 'الإرجاع المقرر', fmtDate(input.rental.to)])
  two(['Sortie réelle', 'الخروج الفعلي', input.handover?.occurredAt ? fmtDate(input.handover.occurredAt) : ''], ['Retour réel', 'الإرجاع الفعلي', input.returnInspection?.occurredAt ? fmtDate(input.returnInspection.occurredAt) : ''])
  two(['Lieu de depart', 'مكان الانطلاق', input.rental.pickupLocation], ['Lieu de retour', 'مكان الإرجاع', input.rental.dropOffLocation])
  if (input.rental.deliveryAddress) {
    row('Livraison au client (adresse + frais inclus)', 'التوصيل إلى الزبون (العنوان + الرسوم)', input.rental.deliveryAddress)
  }
  if (input.rental.collectionAddress) {
    row('Reprise chez le client (adresse + frais inclus)', 'الاسترجاع من الزبون (العنوان + الرسوم)', input.rental.collectionAddress)
  }
  two(['Prix total location', 'الثمن الإجمالي', price(input.rental.rentalTotal, input.rental.currency)],
    ['Caution / Dépôt', 'الضمانة', [price(input.rental.depositAmount, input.rental.currency), input.rental.depositMethod].filter(Boolean).join(' - ')])
  const insLabel: Record<string, string> = { rcOnly: 'Responsabilité civile (RC) uniquement', cdw: 'CDW (franchise réduite)', tousRisques: 'Tous risques', full: 'Tous risques', zeroFranchise: 'Sans franchise' }
  row('Type d\'assurance', 'نوع التأمين', input.rental.insuranceType ? (insLabel[input.rental.insuranceType] || input.rental.insuranceType) : '')
  two(['Franchise', 'التحمل', price(input.rental.franchiseAmount, input.rental.currency)],
    ['Franchise réduite', 'التحمل المخفض', [price(input.rental.franchiseReducedAmount, input.rental.currency), input.rental.buybackTaken && input.rental.buybackTaken !== 'none' ? `rachat: ${input.rental.buybackTaken}` : ''].filter(Boolean).join(' - ')])
  if (input.rental.rcOnlyFullLiability) {
    need(28)
    page.drawText(sanitize('RC uniquement : en cas de dommage au véhicule loué, le conducteur reste responsable du coût réel des réparations (devis), sauf plafond écrit ci-dessous.'), { x: M + 8, y, size: 8.5, font: bold, color: rgb(0.65, 0.15, 0.1), maxWidth: RIGHT - M - 16 })
    y -= 26
  }
  if (input.rental.liabilityCap != null) {
row('Plafond responsabilite', 'سقف مسؤولية الزبون', price(input.rental.liabilityCap, input.rental.currency))
}

  if (input.handover) {
    section('5. ÉTAT DES LIEUX AU DÉPART', 'حالة السيارة عند الانطلاق')
    const ck = input.handover.checklist || {}
    const yn = (v?: boolean) => (v === true ? 'Oui' : v === false ? 'Non' : 'Non note')
    row('Sortie réelle le', 'الخروج الفعلي', fmtDate(input.handover.occurredAt))
    row('Checklist départ', 'قائمة الانطلاق', `${yn(ck.spareWheelAndTools)} - ${yn(ck.radio)} - ${yn(ck.washed)}`)
    if (input.handover.condition) {
row('État général', 'الحالة العامة', input.handover.condition)
}
    if (input.handover.damageNote) {
row('Dommages notés', 'أضرار مسجلة', input.handover.damageNote)
}
    if (input.handover.damageZones?.length) {
row('Zones de dommages', 'مناطق الضرر', damageZonesFr(input.handover.damageZones))
}
  }

  if (input.returnInspection) {
    section('5B. ÉTAT DES LIEUX AU RETOUR', 'حالة السيارة عند الإرجاع')
    row('Retour réel le', 'الإرجاع الفعلي', fmtDate(input.returnInspection.occurredAt))
    two(['Compteur retour (km)', 'العداد عند الإرجاع', input.returnInspection.odometer != null ? String(input.returnInspection.odometer) : ''],
      ['Carburant retour', 'الوقود عند الإرجاع', input.returnInspection.fuelLevel != null ? `${input.returnInspection.fuelLevel}%` : ''])
    if (input.returnInspection.condition) {
      row('État général retour', 'الحالة العامة عند الإرجاع', input.returnInspection.condition)
    }
    if (input.returnInspection.damageNote) {
      row('Dommages retour', 'أضرار عند الإرجاع', input.returnInspection.damageNote)
    }
    if (input.returnInspection.damageZones?.length) {
      row('Zones de dommages retour', 'مناطق الضرر عند الإرجاع', damageZonesFr(input.returnInspection.damageZones))
    }
  }

  section('6. DÉCLARATION ET SIGNATURES', 'التصريح والتوقيعات')
  need(52)
  const declFr = 'Le conducteur declare avoir recu le vehicule ci-dessus, etre autorise a le conduire pendant la periode indiquee, et s\'engage a le restituer a la date et au lieu de retour prevus. Toute prolongation doit etre confirmee par l\'agence.'
  wrapLatinParagraph(declFr, font, 9, RIGHT - M - 16).forEach((l) => {
 page.drawText(l, { x: M + 8, y, size: 9, font, color: ink }); y -= 12 
})
  if (ar) {
wrapArabicParagraph('يصرّح السائق بأنه تسلّم السيارة المذكورة أعلاه وأنه مرخّص له بسياقتها خلال المدة المحددة، ويلتزم بإرجاعها في التاريخ والمكان المقررين. كل تمديد يجب أن تؤكده الوكالة.', ar, 11, RIGHT - M - 16)
    .forEach((l) => {
 drawArVisual(l, RIGHT - 8, y, 11); y -= 15 
})
}
  y -= 8
  need(120)
  const boxW = (RIGHT - M - 16) / 2
  const sigY = y
  page.drawRectangle({ x: M, y: sigY - 96, width: boxW, height: 96, borderColor: line, borderWidth: 0.7 })
  page.drawRectangle({ x: M + boxW + 16, y: sigY - 96, width: boxW, height: 96, borderColor: line, borderWidth: 0.7 })
  page.drawText(sanitize('Signature de l\'agence (cachet)'), { x: M + 8, y: sigY - 14, size: 9, font: bold, color: ink })
  drawAr('توقيع الوكالة (الختم)', M + boxW - 8, sigY - 15, 11)
  page.drawText(sanitize('Signature du conducteur'), { x: M + boxW + 24, y: sigY - 14, size: 9, font: bold, color: ink })
  drawAr('توقيع السائق', RIGHT - 8, sigY - 15, 11)
  page.drawText(sanitize('Lu et approuvé - Date : ............'), { x: M + boxW + 24, y: sigY - 88, size: 8, font, color: grey })
  const embed = async (bytes?: Buffer | Uint8Array | null): Promise<PDFImage | null> => {
    if (!bytes?.length) {
return null
}
    try {
 return await pdf.embedPng(bytes) 
} catch {
 try {
 return await pdf.embedJpg(bytes) 
} catch {
 return null 
} 
}
  }
  const stamp = await embed(input.stampImage)
  if (stamp) {
 const s = Math.min((boxW - 30) / stamp.width, 62 / stamp.height, 1); page.drawImage(stamp, { x: M + 14, y: sigY - 84, width: stamp.width * s, height: stamp.height * s }) 
}
  const sig = await embed(input.signatureImage)
  if (sig) {
 const s = Math.min((boxW - 30) / sig.width, 52 / sig.height, 1); page.drawImage(sig, { x: M + boxW + 30, y: sigY - 78, width: sig.width * s, height: sig.height * s }) 
}
  if (input.signedAt) {
page.drawText(sanitize(`Signé le ${fmtDate(input.signedAt)}`), { x: M + boxW + 24, y: sigY - 30, size: 8, font, color: grey })
}
  y = sigY - 112
  if (input.printSettings?.reviewLink) {
    need(24)
    page.drawText(sanitize(`Avis / Review: ${input.printSettings.reviewLink}`), { x: M, y, size: 8.5, font, color: grey, maxWidth: RIGHT - M })
    y -= 16
  }
  const qr = await embed(input.qrPng)
  if (qr) {
 need(86); page.drawImage(qr, { x: M, y: y - 72, width: 72, height: 72 }); page.drawText(sanitize(`Vérification : ${input.qrPayload}`), { x: M + 82, y: y - 30, size: 8, font, color: grey }); y -= 84 
}
  footer()

  const termsFr = (input.terms?.fr || '').trim(); const termsAr = (input.terms?.ar || '').trim()
  if (termsFr || termsAr) {
    newPage()
    page.drawText('Conditions du contrat', { x: M, y, size: 13, font: bold, color: accent }); drawAr('شروط العقد', RIGHT, y, 15, accent); y -= 24
    for (const para of termsFr.split(/\r?\n/)) {
      for (const l of wrapLatinParagraph(sanitize(para), font, 9, RIGHT - M)) {
 need(14); if (l) {
page.drawText(l, { x: M, y, size: 9, font, color: ink })
} y -= 13 
}
      y -= 4
    }
    if (ar) {
for (const para of termsAr.split(/\r?\n/)) {
      for (const l of wrapArabicParagraph(para, ar, 11, RIGHT - M)) {
 need(17); if (l) {
drawArVisual(l, RIGHT, y, 11)
} y -= 16 
}
      y -= 4
    }
}
    footer()
  }
  if (input.printSettings?.copies === 2) {
    const copies = await pdf.copyPages(pdf, pdf.getPageIndices())
    copies.forEach((copy) => pdf.addPage(copy))
  }
  return Buffer.from(await pdf.save())
}
export default renderPrintContractPdf
