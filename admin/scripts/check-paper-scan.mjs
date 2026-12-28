// 28 Dec 2026 - paper scan checks (no test runner in admin).
// Run: node scripts/check-paper-scan.mjs   (from admin/)
// Synthetic papers only - never a real CIN/permis/carte grise here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePaperText, detectPaperKind, mrzCheckDigit, isPreTicked } from '../src/utils/paperScan.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')
let failures = 0
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failures += 1
}
const field = (result, name) => result.proposals.find((p) => p.field === name)

// --- i18n parity: same keys in en/fr/ar/es
const langText = read('src/lang/paper-scan.ts')
const parts = langText.split(/\n  (en|fr|ar|es): \{/)
const byLang = {}
for (let i = 1; i < parts.length; i += 2) {
  byLang[parts[i]] = [...parts[i + 1].matchAll(/^\s+([A-Za-z_0-9]+):/gm)].map((m) => m[1]).sort()
}
const langs = Object.keys(byLang)
check('paper-scan lang has en/fr/ar/es', langs.length === 4)
check(
  `paper-scan lang key parity (${byLang.en.length} keys)`,
  langs.every((lang) => byLang[lang].join(',') === byLang.en.join(',')),
)

// --- safety invariants in source: offline, no storage, no API
const parser = read('src/utils/paperScan.ts')
const component = read('src/components/PaperScanReview.tsx')
for (const [name, source] of [['parser', parser], ['component', component]]) {
  check(`${name} makes no network call`, !/fetch\(|axios|XMLHttpRequest|WebSocket/.test(source))
  check(`${name} stores nothing`, !/localStorage|sessionStorage|indexedDB|document\.cookie/.test(source))
}
check('component never saves (no service import)', !/services\//.test(component))
check('component applies only via onApply', component.includes('onApply(values)'))

// --- synthetic CIN with MRZ (check digits computed, not a real card)
const doc = 'AB123456<'
const l1 = `IDMAR${doc}${mrzCheckDigit(doc)}${'<'.repeat(15)}`
const birth = '900315'
const expiry = '340315'
const l2 = `${birth}${mrzCheckDigit(birth)}M${expiry}${mrzCheckDigit(expiry)}MAR${'<'.repeat(11)}0`
const l3 = 'ALAMI<<YOUSSEF<<<<<<<<<<<<<<'
const cin = parsePaperText({
  text: [
    "Carte Nationale d'Identite Electronique",
    'Nom et prenom: Youssef Alami',
    'Date de naissance: 15/03/1990',
    'Numero national: AB123456',
    "Date d'expiration: 15/03/2034",
    l1, l2, l3,
  ].join('\n'),
})
check('CIN detected', cin.kind === 'cin')
check('CIN number from MRZ, high confidence', field(cin, 'cinNumber')?.value === 'AB123456' && field(cin, 'cinNumber').confidence >= 0.9)
check('CIN birth/expiry ISO', field(cin, 'birthDate')?.value === '1990-03-15' && field(cin, 'cinExpiry')?.value === '2034-03-15')
check('CIN name', field(cin, 'fullName')?.value === 'Youssef Alami')
check('high-confidence proposal pre-ticked', isPreTicked(field(cin, 'cinNumber')))

// Broken MRZ check digit must downgrade, never silently trust.
const badMrz = parsePaperText({ text: `Carte Nationale\n${l1.slice(0, 14)}${(Number(l1[14]) + 1) % 10}${l1.slice(15)}\n${l2}\n${l3}` })
check('bad MRZ check digit downgraded + warned',
  field(badMrz, 'cinNumber').confidence <= 0.5 && badMrz.warnings.length > 0
  && !isPreTicked(field(badMrz, 'cinNumber')))

// --- permis, expired licence warns
const permis = parsePaperText({
  text: 'Permis de conduire\nTitulaire: Sara Bennani\nPermis N°: 12345678\nCategories: B\nDate d\'expiration: 10/01/2030',
})
check('permis detected + fields', permis.kind === 'permis'
  && field(permis, 'licenseNumber')?.value === '12345678'
  && field(permis, 'licenseCategories')?.value === 'B')
const expired = parsePaperText({ text: "Permis de conduire\nPermis N°: 87654321\nDate d'expiration: 01/01/2020" })
check('expired licence warned, not pre-ticked',
  expired.warnings.some((w) => w.includes('expired')) && !isPreTicked(field(expired, 'licenseExpiry')))

// --- carte grise
const cg = parsePaperText({
  text: [
    'Carte grise', 'Immatriculation: 12345-A-6', 'Marque: DACIA', 'Modele: LOGAN',
    'Carburant: Diesel', 'Numero du chassis: VF1TEST1234567890', 'Nombre de places: 5',
    'Puissance fiscale: 6 CV', 'Premiere mise en circulation: 20/05/2021',
  ].join('\n'),
})
check('carte grise detected + plate/vin/make/year', cg.kind === 'carte-grise'
  && field(cg, 'licensePlate')?.value === '12345-A-6'
  && field(cg, 'vin')?.value === 'VF1TEST1234567890'
  && field(cg, 'make')?.value === 'Dacia'
  && field(cg, 'year')?.value === '2021'
  && field(cg, 'fuel')?.value === 'Diesel')

// Arabic plate letter + Arabic-Indic digits
const cgAr = parsePaperText({ text: 'البطاقة الرمادية\n١٢٣٤٥-أ-٦', kind: 'carte-grise' })
check('Arabic plate normalised', field(cgAr, 'licensePlate')?.value === '12345-A-6')

// --- RC / facture
const rc = parsePaperText({
  text: 'Registre du commerce\nRaison sociale: EXEMPLE SARL\nRC N°: 123456\nICE: 001234567000089\nIdentifiant fiscal: 12345678',
})
check('RC detected + fields', rc.kind === 'rc'
  && field(rc, 'registreCommerce')?.value === '123456'
  && field(rc, 'ice')?.value === '001234567000089')
const facture = parsePaperText({
  text: 'Facture N°: F-2026-001\nTotal HT: 1 000,00 DH\nMontant TVA: 200,00 DH\nTotal TTC: 1 200,00 DH',
})
check('facture amounts fr format', facture.kind === 'facture'
  && field(facture, 'amountHt')?.value === '1000.00'
  && field(facture, 'amountTtc')?.value === '1200.00')
const badFacture = parsePaperText({ text: 'Facture\nTotal HT: 1000\nMontant TVA: 200\nTotal TTC: 9999' })
check('HT+TVA != TTC warned + downgraded',
  badFacture.warnings.length > 0 && field(badFacture, 'amountTtc').confidence <= 0.55)

// --- low OCR confidence scales proposals down
const blurry = parsePaperText({ text: "Carte Nationale\nNumero national: AB123456", meanConfidence: 0.4 })
check('low OCR confidence downgrades + warns',
  field(blurry, 'cinNumber').confidence < 0.85 && blurry.warnings.length > 0)

// --- unknown / empty never invents values
check('empty text proposes nothing', parsePaperText({ text: '' }).proposals.length === 0)
check('kind detection unknown', detectPaperKind('hello world') === 'unknown')

console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS')
process.exit(failures ? 1 : 0)
