// 28 Dec 2026 - client paper scan auto-fill, phase 1 (safety core).
//
// Engine-agnostic: any OCR engine (phase 2: self-hosted Tesseract.js
// fra+ara in the browser, see docs/paper-scan.md) feeds recognised
// TEXT into parsePaperText(). This module never touches the network,
// never stores anything, and never saves: it only PROPOSES field
// values with a per-field confidence. The operator reviews, edits and
// ticks each proposal in PaperScanReview; only then are values copied
// into the open form, and the form's own Save button stays the only
// write path. No proposal is ever auto-saved.
//
// All sample values in tests/docs are synthetic. Never put a real
// CIN / permis / carte grise in a fixture, log or screenshot.

export type PaperKind = 'cin' | 'permis' | 'carte-grise' | 'rc' | 'facture' | 'unknown'

export type ProposalSource = 'mrz' | 'label' | 'pattern'

export interface PaperProposal {
  /** Target form field name (GA naming; mapping table in docs/paper-scan.md). */
  field: string
  value: string
  /** 0..1. >= 0.85 high, 0.6..0.85 check, < 0.6 low (never pre-ticked). */
  confidence: number
  source: ProposalSource
  warning?: string
}

export interface PaperParseResult {
  kind: PaperKind
  proposals: PaperProposal[]
  warnings: string[]
}

export interface PaperParseInput {
  text: string
  /** Mean OCR confidence 0..1 from the engine, when it reports one. */
  meanConfidence?: number
  /** Operator-picked kind; auto-detected when omitted. */
  kind?: PaperKind
}

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'
const EASTERN_DIGITS = '۰۱۲۳۴۵۶۷۸۹'

export const normalizeDigits = (value: string): string => value
  .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
  .replace(/[۰-۹]/g, (d) => String(EASTERN_DIGITS.indexOf(d)))

/** Lowercase + strip accents, for label matching only (never for values). */
const fold = (value: string): string => normalizeDigits(value)
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()

const cleanValue = (value: string): string => value.replace(/\s+/g, ' ').replace(/^[:\-–—\s]+|[:\-–—\s]+$/g, '').trim()

interface FoundDate { iso: string, raw: string }

const toIso = (y: number, m: number, d: number): string | null => {
  if (y < 1920 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) {
    return null
  }
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null
  }
  return date.toISOString().slice(0, 10)
}

/** All plausible dates in a line: dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, yyyy-mm-dd. */
const datesIn = (line: string): FoundDate[] => {
  const text = normalizeDigits(line)
  const out: FoundDate[] = []
  for (const match of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    const iso = toIso(Number(match[1]), Number(match[2]), Number(match[3]))
    if (iso) {
      out.push({ iso, raw: match[0] })
    }
  }
  for (const match of text.matchAll(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})\b/g)) {
    const iso = toIso(Number(match[3]), Number(match[2]), Number(match[1]))
    if (iso) {
      out.push({ iso, raw: match[0] })
    }
  }
  return out
}

const DATE_RE = /\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}|\d{4}-\d{1,2}-\d{1,2}/

/** Value after a label on the same line, or the next non-empty line. */
const afterLabel = (lines: string[], labels: string[]): { value: string, line: string } | null => {
  for (let i = 0; i < lines.length; i += 1) {
    const folded = fold(lines[i])
    for (const label of labels) {
      const at = folded.indexOf(label)
      if (at === -1) {
        continue
      }
      const rest = cleanValue(lines[i].slice(at + label.length))
      if (rest) {
        return { value: rest, line: lines[i] }
      }
      for (let j = i + 1; j < Math.min(i + 3, lines.length); j += 1) {
        const next = cleanValue(lines[j])
        if (next) {
          return { value: next, line: lines[j] }
        }
      }
    }
  }
  return null
}

const dateAfterLabel = (lines: string[], labels: string[]): FoundDate | null => {
  for (let i = 0; i < lines.length; i += 1) {
    const folded = fold(lines[i])
    if (labels.some((label) => folded.includes(label))) {
      const here = datesIn(lines[i])
      if (here.length) {
        return here[0]
      }
      for (let j = i + 1; j < Math.min(i + 3, lines.length); j += 1) {
        const next = datesIn(lines[j])
        if (next.length) {
          return next[0]
        }
      }
    }
  }
  return null
}

// --- MRZ (ICAO TD1, 3 lines x 30) -------------------------------------
// The CNIE optical zone carries serial + national id + birth + sex +
// expiry + name with check digits (law 04-20 art. 5). We parse the
// standard TD1 layout and VALIDATE check digits: a passing check is
// the strongest signal OCR can give; a failing one downgrades the
// proposal instead of silently trusting it.

const mrzCharValue = (ch: string): number => {
  if (ch >= '0' && ch <= '9') {
    return ch.charCodeAt(0) - 48
  }
  if (ch >= 'A' && ch <= 'Z') {
    return ch.charCodeAt(0) - 55
  }
  return 0 // '<'
}

export const mrzCheckDigit = (value: string): number => {
  const weights = [7, 3, 1]
  let sum = 0
  for (let i = 0; i < value.length; i += 1) {
    sum += mrzCharValue(value[i]) * weights[i % 3]
  }
  return sum % 10
}

const mrzDate = (yymmdd: string, future: boolean): string | null => {
  if (!/^\d{6}$/.test(yymmdd)) {
    return null
  }
  const yy = Number(yymmdd.slice(0, 2))
  const nowYy = new Date().getUTCFullYear() % 100
  const year = future ? (yy >= nowYy - 5 ? 2000 + yy : 2100 + yy) : (yy > nowYy ? 1900 + yy : 2000 + yy)
  return toIso(year, Number(yymmdd.slice(2, 4)), Number(yymmdd.slice(4, 6)))
}

interface MrzResult { proposals: PaperProposal[], warnings: string[] }

const parseMrz = (lines: string[]): MrzResult | null => {
  const candidates = lines
    .map((line) => line.replace(/\s/g, '').toUpperCase())
    .filter((line) => /^[A-Z0-9<]{28,32}$/.test(line) && line.includes('<'))
  if (candidates.length < 2) {
    return null
  }
  const [l1, l2, l3] = candidates
  const proposals: PaperProposal[] = []
  const warnings: string[] = []
  const push = (field: string, value: string, ok: boolean) => {
    proposals.push({
      field,
      value,
      confidence: ok ? 0.95 : 0.5,
      source: 'mrz',
      warning: ok ? undefined : 'MRZ check digit failed - compare with the card',
    })
  }

  // Line 1: document code (2) + country (3) + document number (9) + check
  if (l1 && l1.length >= 15) {
    const docNumber = l1.slice(5, 14).replace(/</g, '')
    const check = l1[14]
    if (docNumber) {
      push('cinNumber', docNumber, /^\d$/.test(check) && mrzCheckDigit(l1.slice(5, 14)) === Number(check))
    }
  }
  // Line 2: birth YYMMDD + check + sex + expiry YYMMDD + check + nationality
  if (l2 && l2.length >= 18) {
    const birth = mrzDate(l2.slice(0, 6), false)
    if (birth) {
      push('birthDate', birth, mrzCheckDigit(l2.slice(0, 6)) === Number(l2[6]))
    }
    const expiry = mrzDate(l2.slice(8, 14), true)
    if (expiry) {
      push('cinExpiry', expiry, mrzCheckDigit(l2.slice(8, 14)) === Number(l2[14]))
    }
  }
  // Line 3: SURNAME<<GIVEN<NAMES
  if (l3 && l3.includes('<<')) {
    const [surname, given] = l3.split('<<')
    const name = cleanValue(`${(given || '').replace(/</g, ' ')} ${(surname || '').replace(/</g, ' ')}`)
    if (name) {
      proposals.push({ field: 'fullName', value: titleCase(name), confidence: 0.9, source: 'mrz' })
    }
  }
  if (proposals.some((p) => p.warning)) {
    warnings.push('MRZ check digit failed on at least one field - the photo may be blurred; verify every value against the card.')
  }
  return proposals.length ? { proposals, warnings } : null
}

const titleCase = (value: string): string => value
  .toLowerCase()
  .replace(/(^|[\s\-'])([a-zà-ÿ])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase())

// --- Kind detection -----------------------------------------------------

export const detectPaperKind = (text: string): PaperKind => {
  const folded = fold(text)
  const score: Record<Exclude<PaperKind, 'unknown'>, number> = {
    cin: 0, permis: 0, 'carte-grise': 0, rc: 0, facture: 0,
  }
  const hit = (kind: Exclude<PaperKind, 'unknown'>, words: string[], points = 1) => {
    for (const word of words) {
      if (folded.includes(word)) {
        score[kind] += points
      }
    }
  }
  hit('cin', ['carte nationale', 'identite electronique', 'cnie', 'بطاقة التعريف', 'الوطنية للتعريف'], 3)
  hit('permis', ['permis de conduire', 'رخصة السياقة', 'categories', 'catégories'], 3)
  hit('carte-grise', ['carte grise', 'certificat d\'immatriculation', 'immatriculation', 'البطاقة الرمادية', 'chassis', 'puissance fiscale'], 3)
  hit('rc', ['registre du commerce', 'registre de commerce', 'السجل التجاري', 'modele 7', 'modèle 7'], 3)
  hit('facture', ['facture', 'فاتورة', 'total ttc', 'montant ttc', 'net a payer'], 3)
  hit('facture', ['tva', 'total ht'], 1)
  hit('rc', ['ice', 'identifiant fiscal', 'patente'], 1)
  const best = (Object.entries(score) as [PaperKind, number][]).sort((a, b) => b[1] - a[1])[0]
  return best && best[1] > 0 ? best[0] : 'unknown'
}

// --- Shared extractors --------------------------------------------------

const CIN_RE = /\b[A-Z]{1,2}\d{5,7}\b/
const ICE_RE = /\b\d{15}\b/

const parseAmountToken = (raw: string): number | null => {
  const compact = raw.replace(/[\s\u202f\u00a0]/g, '')
  // 1.234,56 (fr) vs 1234.56: comma, when present, is the decimal mark.
  const normalized = compact.includes(',') ? compact.replace(/\./g, '').replace(',', '.') : compact
  const value = Number(normalized)
  return Number.isFinite(value) && value > 0 ? value : null
}

const amountIn = (line: string): number | null => {
  const text = normalizeDigits(line)
  const values = [...text.matchAll(/\d[\d\s.]*(?:,\d{1,2})?/g)]
    .map((m) => parseAmountToken(m[0]))
    .filter((v): v is number => v !== null)
  // On a labelled amount line the amount is the largest number present
  // (labels may carry a rate like "TVA 20% : 200,00").
  return values.length ? Math.max(...values) : null
}

const amountAfterLabel = (lines: string[], labels: string[]): number | null => {
  for (const line of lines) {
    const folded = fold(line)
    if (labels.some((label) => folded.includes(label))) {
      const value = amountIn(line)
      if (value !== null) {
        return value
      }
    }
  }
  return null
}

class Collector {
  proposals: PaperProposal[] = []

  warnings: string[] = []

  add(field: string, value: string | null | undefined, confidence: number, source: ProposalSource, warning?: string) {
    const cleaned = value ? cleanValue(value) : ''
    if (!cleaned) {
      return
    }
    const existing = this.proposals.find((p) => p.field === field)
    if (existing) {
      if (existing.value !== cleaned) {
        this.warnings.push(`Two different values read for ${field}: "${existing.value}" and "${cleaned}" - keep the one printed on the paper.`)
        existing.warning = existing.warning || 'Another value was also read - check the paper'
        existing.confidence = Math.min(existing.confidence, 0.6)
      }
      return
    }
    this.proposals.push({ field, value: cleaned, confidence, source, warning })
  }

  get(field: string): PaperProposal | undefined {
    return this.proposals.find((p) => p.field === field)
  }
}

const NAME_LABELS = ['nom et prenom', 'prenom et nom', 'nom complet', 'titulaire', 'الاسم الكامل', 'الاسم العائلي والشخصي']
const SURNAME_LABELS = ['nom :', 'nom:', 'الاسم العائلي']
const GIVEN_LABELS = ['prenom :', 'prenom:', 'الاسم الشخصي']
const BIRTH_LABELS = ['date de naissance', 'ne le', 'née le', 'تاريخ الازدياد', 'ازداد بتاريخ']
const EXPIRY_LABELS = ['date d\'expiration', 'date de fin de validite', 'fin de validite', 'valable jusqu', 'expire le', 'تاريخ انتهاء الصلاحية', 'صالحة إلى']
const ISSUE_LABELS = ['date de delivrance', 'delivre le', 'délivré le', 'تاريخ التسليم', 'سلمت بتاريخ']
const ADDRESS_LABELS = ['adresse du domicile', 'adresse :', 'adresse:', 'العنوان', 'السكنى']

const extractPerson = (c: Collector, lines: string[]) => {
  const full = afterLabel(lines, NAME_LABELS)
  if (full && !DATE_RE.test(full.value) && full.value.length >= 3) {
    c.add('fullName', titleCase(full.value.replace(/\d+/g, '')), 0.88, 'label')
  } else {
    const surname = afterLabel(lines, SURNAME_LABELS)
    const given = afterLabel(lines, GIVEN_LABELS)
    if (surname && given) {
      c.add('fullName', titleCase(`${given.value} ${surname.value}`.replace(/\d+/g, '')), 0.88, 'label')
    }
  }
  const birth = dateAfterLabel(lines, BIRTH_LABELS)
  if (birth) {
    c.add('birthDate', birth.iso, 0.9, 'label')
  }
  const address = afterLabel(lines, ADDRESS_LABELS)
  if (address && address.value.length >= 6 && !DATE_RE.test(address.value)) {
    c.add('location', address.value, 0.75, 'label')
  }
}

const expiryWarning = (c: Collector, field: string, label: string) => {
  const proposal = c.get(field)
  if (proposal && proposal.value < new Date().toISOString().slice(0, 10)) {
    proposal.warning = `${label} expired on ${proposal.value}`
    c.warnings.push(`${label} is expired (${proposal.value}). Do not rent / file on an expired paper without checking.`)
  }
}

// --- Per-kind parsers ---------------------------------------------------

const parseCin = (c: Collector, lines: string[], text: string) => {
  extractPerson(c, lines)
  const labelled = afterLabel(lines, ['numero national', 'n° cin', 'cin n', 'carte n', 'رقم البطاقة', 'رقم التعريف'])
  const labelledMatch = labelled ? normalizeDigits(labelled.value).toUpperCase().match(CIN_RE) : null
  if (labelledMatch) {
    c.add('cinNumber', labelledMatch[0], 0.92, 'label')
  } else {
    const match = normalizeDigits(text).toUpperCase().match(CIN_RE)
    if (match) {
      c.add('cinNumber', match[0], 0.65, 'pattern', 'Read by shape only - compare with the card')
    }
  }
  const expiry = dateAfterLabel(lines, EXPIRY_LABELS)
  if (expiry) {
    c.add('cinExpiry', expiry.iso, 0.9, 'label')
  }
  expiryWarning(c, 'cinExpiry', 'CIN')
}

const parsePermis = (c: Collector, lines: string[]) => {
  extractPerson(c, lines)
  const labelled = afterLabel(lines, ['permis n', 'n° du permis', 'numero du permis', 'رقم الرخصة'])
  const numberMatch = labelled ? normalizeDigits(labelled.value).match(/\b\d[\d ]{4,}\d\b/) : null
  if (numberMatch) {
    c.add('licenseNumber', numberMatch[0].replace(/ /g, ''), 0.9, 'label')
  }
  const expiry = dateAfterLabel(lines, EXPIRY_LABELS)
  if (expiry) {
    c.add('licenseExpiry', expiry.iso, 0.9, 'label')
  }
  const issue = dateAfterLabel(lines, ISSUE_LABELS)
  if (issue) {
    c.add('licenseIssueDate', issue.iso, 0.85, 'label')
  }
  // Categories only from the line that names them: single letters
  // (A/B/C/D) appear everywhere in OCR noise ("Date" alone gave a D).
  const categoryLine = lines.find((line) => /categor/i.test(fold(line))) || ''
  const categoryText = categoryLine.toUpperCase()
  const categories = ['AM', 'A1', 'EB', 'EC', 'ED', 'A', 'B', 'C', 'D']
    .filter((cat) => new RegExp(`(^|[^A-Z])${cat}([^A-Z]|$)`).test(categoryText.replace(/CATEGORIES|CATEGORIE/g, '')))
  if (categories.length) {
    c.add('licenseCategories', categories.join(', '), 0.7, 'pattern', 'Check each category against the card')
  }
  expiryWarning(c, 'licenseExpiry', 'Driving licence')
  const birth = c.get('birthDate')
  if (birth) {
    const age = (Date.now() - Date.parse(birth.value)) / (365.25 * 24 * 3600 * 1000)
    if (age < 18) {
      c.warnings.push(`Birth date gives age ${Math.floor(age)} - under 18, check the date and the rental age rule.`)
    }
  }
}

const PLATE_ARABIC: Record<string, string> = {
  'أ': 'A', 'ب': 'B', 'ج': 'J', 'د': 'D', 'ه': 'H', 'و': 'W',
}

const parseCarteGrise = (c: Collector, lines: string[], text: string) => {
  const normalized = normalizeDigits(text)
  // Moroccan plate: serial - letter (latin or Arabic) - region, or WW temp.
  const plate = normalized.match(/\b(\d{4,6})\s*[-|/ ]\s*([A-Za-zأبجدهو])\s*[-|/ ]\s*(\d{1,2})\b/)
  if (plate) {
    const letter = PLATE_ARABIC[plate[2]] || plate[2].toUpperCase()
    c.add('licensePlate', `${plate[1]}-${letter}-${plate[3]}`, 0.85, 'pattern')
  } else {
    const ww = normalized.toUpperCase().match(/\bWW\s*[- ]?\s*\d{4,6}\b/)
    if (ww) {
      c.add('licensePlate', ww[0].replace(/\s/g, ''), 0.8, 'pattern', 'Temporary WW plate')
    }
  }
  const chassis = afterLabel(lines, ['numero du chassis', 'n° de chassis', 'chassis', 'رقم الهيكل'])
  const vinMatch = (chassis ? chassis.value : normalized).toUpperCase().replace(/[^A-Z0-9]/g, ' ').match(/\b[A-HJ-NPR-Z0-9]{17}\b/)
  if (vinMatch) {
    c.add('vin', vinMatch[0], chassis ? 0.9 : 0.7, chassis ? 'label' : 'pattern', 'Compare with the chassis stamp on the car')
  }
  const make = afterLabel(lines, ['marque', 'العلامة'])
  if (make) {
    c.add('make', titleCase(make.value.replace(/\d+/g, '')), 0.85, 'label')
  }
  const model = afterLabel(lines, ['modele', 'type commercial', 'النوع'])
  if (model) {
    c.add('model', model.value, 0.8, 'label')
  }
  const firstUse = dateAfterLabel(lines, ['premiere mise en circulation', 'mise en circulation', 'تاريخ أول استعمال'])
  if (firstUse) {
    c.add('firstCirculationDate', firstUse.iso, 0.88, 'label')
    c.add('year', firstUse.iso.slice(0, 4), 0.8, 'label', 'Year of first circulation, not always model year')
  }
  const fuel = afterLabel(lines, ['carburant', 'الوقود'])
  if (fuel) {
    const folded = fold(fuel.value)
    const mapped = folded.includes('diesel') || folded.includes('gazole') || fuel.value.includes('ديزل')
      ? 'Diesel'
      : folded.includes('essence') || fuel.value.includes('بنزين')
        ? 'Petrol'
        : folded.includes('electrique') || fuel.value.includes('كهرباء')
          ? 'Electric'
          : folded.includes('hybride') ? 'Hybrid' : null
    if (mapped) {
      c.add('fuel', mapped, 0.85, 'label')
    }
  }
  const seats = afterLabel(lines, ['nombre de places', 'places', 'عدد المقاعد'])
  const seatsMatch = seats ? normalizeDigits(seats.value).match(/\b\d{1,2}\b/) : null
  if (seatsMatch) {
    c.add('seats', seatsMatch[0], 0.85, 'label')
  }
  const fiscal = afterLabel(lines, ['puissance fiscale', 'القوة الجبائية'])
  const fiscalMatch = fiscal ? normalizeDigits(fiscal.value).match(/\b\d{1,2}\b/) : null
  if (fiscalMatch) {
    c.add('fiscalPowerCv', fiscalMatch[0], 0.85, 'label')
  }
  const owner = afterLabel(lines, ['proprietaire', 'المالك'])
  if (owner && !DATE_RE.test(owner.value)) {
    c.add('ownerName', titleCase(owner.value.replace(/\d+/g, '')), 0.8, 'label')
  }
  const expiry = dateAfterLabel(lines, EXPIRY_LABELS)
  if (expiry) {
    c.add('carteGriseExpiry', expiry.iso, 0.88, 'label')
    expiryWarning(c, 'carteGriseExpiry', 'Carte grise support')
  }
}

const parseRc = (c: Collector, lines: string[], text: string) => {
  const company = afterLabel(lines, ['raison sociale', 'denomination', 'اسم الشركة', 'التسمية'])
  if (company) {
    c.add('companyName', company.value, 0.85, 'label')
  }
  const rcLine = lines.find((line) => /\brc\b|registre (du|de) commerce/.test(fold(line)) && /\d{3,}/.test(normalizeDigits(line)))
  const rcMatch = rcLine ? normalizeDigits(rcLine).match(/\b\d{3,}\b/) : null
  if (rcMatch) {
    c.add('registreCommerce', rcMatch[0], 0.88, 'label')
  }
  const ice = normalizeDigits(text).replace(/ /g, '').match(ICE_RE)
  if (ice) {
    c.add('ice', ice[0], 0.85, 'pattern', 'ICE must be 15 digits - count them on the paper')
  }
  const fiscalId = afterLabel(lines, ['identifiant fiscal', 'if :', 'المعرف الجبائي'])
  const ifMatch = fiscalId ? normalizeDigits(fiscalId.value).match(/\b\d{6,}\b/) : null
  if (ifMatch) {
    c.add('identifiantFiscal', ifMatch[0], 0.88, 'label')
  }
  const patente = afterLabel(lines, ['taxe professionnelle', 'patente', 'الضريبة المهنية'])
  const patenteMatch = patente ? normalizeDigits(patente.value).match(/\b\d{6,}\b/) : null
  if (patenteMatch) {
    c.add('patente', patenteMatch[0], 0.85, 'label')
  }
  const capital = amountAfterLabel(lines, ['capital'])
  if (capital !== null) {
    c.add('capital', String(capital), 0.8, 'label')
  }
  const address = afterLabel(lines, ['siege social', 'adresse', 'المقر'])
  if (address && address.value.length >= 6) {
    c.add('fiscalAddress', address.value, 0.75, 'label')
  }
  const city = afterLabel(lines, ['ville', 'المدينة'])
  if (city) {
    c.add('city', titleCase(city.value.replace(/\d+/g, '')), 0.8, 'label')
  }
}

const parseFacture = (c: Collector, lines: string[], text: string) => {
  const number = afterLabel(lines, ['facture n', 'n° facture', 'numero de facture', 'فاتورة رقم'])
  if (number) {
    const match = normalizeDigits(number.value).match(/[A-Za-z0-9][A-Za-z0-9\-/]*/)
    if (match) {
      c.add('invoiceNumber', match[0], 0.88, 'label')
    }
  }
  const date = dateAfterLabel(lines, ['date de facture', 'date d\'emission', 'date :', 'date:', 'التاريخ'])
    || (() => {
      for (const line of lines) {
        const found = datesIn(line)
        if (found.length) {
          return found[0]
        }
      }
      return null
    })()
  if (date) {
    c.add('invoiceDate', date.iso, 0.85, 'label')
  }
  const ices = [...normalizeDigits(text).replace(/ /g, '').matchAll(/\b\d{15}\b/g)].map((m) => m[0])
  const uniqueIces = [...new Set(ices)]
  if (uniqueIces.length >= 1) {
    c.add('sellerIce', uniqueIces[0], 0.7, 'pattern', 'First ICE read - confirm it is the seller, not the client')
  }
  if (uniqueIces.length >= 2) {
    c.add('clientIce', uniqueIces[1], 0.7, 'pattern', 'Second ICE read - confirm it is the client')
  }
  const seller = afterLabel(lines, ['vendeur', 'fournisseur', 'البائع'])
  if (seller) {
    c.add('sellerName', seller.value, 0.8, 'label')
  }
  const client = afterLabel(lines, ['client :', 'client:', 'الزبون'])
  if (client) {
    c.add('clientName', client.value, 0.8, 'label')
  }
  const ht = amountAfterLabel(lines, ['total ht', 'montant ht', 'sous-total', 'sous total'])
  const tva = amountAfterLabel(lines, ['montant tva', 'tva :', 'tva:', 'الضريبة على القيمة المضافة'])
  const ttc = amountAfterLabel(lines, ['total ttc', 'montant ttc', 'net a payer', 'total a payer', 'المجموع'])
  if (ht !== null) {
    c.add('amountHt', ht.toFixed(2), 0.85, 'label')
  }
  if (tva !== null) {
    c.add('amountTva', tva.toFixed(2), 0.85, 'label')
  }
  if (ttc !== null) {
    c.add('amountTtc', ttc.toFixed(2), 0.88, 'label')
  }
  if (ht !== null && tva !== null && ttc !== null && Math.abs(ht + tva - ttc) > 1) {
    c.warnings.push(`HT + TVA = ${(ht + tva).toFixed(2)} but TTC read as ${ttc.toFixed(2)} - one amount was misread; check the facture.`)
    const ttcProposal = c.get('amountTtc')
    if (ttcProposal) {
      ttcProposal.warning = 'HT + TVA does not match this TTC'
      ttcProposal.confidence = Math.min(ttcProposal.confidence, 0.55)
    }
  }
  const rc = afterLabel(lines, ['rc :', 'rc:', 'registre du commerce'])
  const rcMatch = rc ? normalizeDigits(rc.value).match(/\b\d{3,}\b/) : null
  if (rcMatch) {
    c.add('sellerRc', rcMatch[0], 0.8, 'label')
  }
}

/**
 * Parse OCR text into field proposals. Pure and offline: same input,
 * same output, nothing stored, nothing sent.
 */
export const parsePaperText = (input: PaperParseInput): PaperParseResult => {
  const text = (input.text || '').slice(0, 20000)
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const kind = input.kind && input.kind !== 'unknown' ? input.kind : detectPaperKind(text)
  const collector = new Collector()

  const mrz = parseMrz(lines)
  if (mrz) {
    for (const proposal of mrz.proposals) {
      collector.add(proposal.field, proposal.value, proposal.confidence, proposal.source, proposal.warning)
    }
    collector.warnings.push(...mrz.warnings)
  }

  switch (kind) {
    case 'cin':
      parseCin(collector, lines, text)
      break
    case 'permis':
      parsePermis(collector, lines)
      break
    case 'carte-grise':
      parseCarteGrise(collector, lines, text)
      break
    case 'rc':
      parseRc(collector, lines, text)
      break
    case 'facture':
      parseFacture(collector, lines, text)
      break
    default:
      // Unknown paper: still try the person extractors, low trust.
      extractPerson(collector, lines)
      collector.warnings.push('Paper type not recognised - pick the type above, or type the values by hand.')
  }

  // Engine confidence scales every proposal: a blurry photo must not
  // produce "high confidence" fields.
  if (typeof input.meanConfidence === 'number' && input.meanConfidence >= 0 && input.meanConfidence <= 1) {
    for (const proposal of collector.proposals) {
      proposal.confidence = Math.round(proposal.confidence * (0.5 + 0.5 * input.meanConfidence) * 100) / 100
    }
    if (input.meanConfidence < 0.6) {
      collector.warnings.push('OCR confidence is low - retake the photo flat, in good light, filling the frame.')
    }
  } else {
    for (const proposal of collector.proposals) {
      proposal.confidence = Math.round(proposal.confidence * 100) / 100
    }
  }

  if (!collector.proposals.length) {
    collector.warnings.push('Nothing could be read. Retake the photo or type the values by hand - never guess an identity number.')
  }
  return { kind, proposals: collector.proposals, warnings: collector.warnings }
}

/** Pre-tick rule for the review UI: only high-confidence proposals. */
export const isPreTicked = (proposal: PaperProposal): boolean => proposal.confidence >= 0.85 && !proposal.warning
