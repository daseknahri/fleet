// 27 Dec 2026 - simple expenses source checks (no test runner in
// admin): i18n parity, Fixed = one-time wording, one creation door,
// tabs, role-hidden kinds, contract fields isolated in one place.
// Run: node scripts/check-expense-simple.mjs   (from admin/)
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')
let failures = 0
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failures += 1
}

// i18n parity: same keys in en/fr/ar/es
const langKeys = (path) => {
  const text = read(path)
  const parts = text.split(/\n  (en|fr|ar|es): \{/)
  const byLang = {}
  for (let i = 1; i < parts.length; i += 2) {
    byLang[parts[i]] = [...parts[i + 1].matchAll(/^\s+([A-Z_0-9]+):/gm)].map((m) => m[1]).sort()
  }
  return byLang
}
for (const file of ['src/lang/expense-simple.ts', 'src/lang/recurring-obligations.ts']) {
  const byLang = langKeys(file)
  const langs = Object.keys(byLang)
  check(`${file} has en/fr/ar/es`, langs.length === 4)
  const [first, ...rest] = langs.map((lang) => byLang[lang].join(','))
  check(`${file} key parity (${byLang.en.length} keys)`, rest.every((keys) => keys === first))
}

const simple = read('src/lang/expense-simple.ts')
check('Fixed label says one-time (en)', simple.includes("KIND_FIXED: 'Fixed · one-time'"))
check('Fixed label says one-time (fr)', simple.includes('Fixe · une seule fois'))
check('Fixed label says one-time (ar)', simple.includes('ثابت · لمرة واحدة'))
check('Fixed label says one-time (es)', simple.includes('Fijo · una sola vez'))

const wizard = read('src/components/AddExpenseWizard.tsx')
check('wizard: For car/agency', wizard.includes("setScope('car')") && wizard.includes("setScope('agency')"))
check('wizard: four kinds', wizard.includes('visibleKinds.map'))
check('wizard: Mechanic fixed-only gate', wizard.includes('canSeeRecurrent || kind === \'fixed\''))
check('wizard: credit hidden gate', wizard.includes("canSeeCredit || kind !== 'credit'"))
check('wizard: preview before save', wizard.includes('PREVIEW_FIXED_UNPAID') && wizard.includes('{preview &&'))
check('wizard: agency duplicate warn', wizard.includes('findDuplicateAgencySetup'))
check('wizard: type super inferred (hidden)', wizard.includes('hideSuperCategory'))

const util = read('src/utils/expenseSimple.ts')
check('util: coming later adapter', util.includes('comingLaterRows'))
check('util: unpaid one-offs adapter', util.includes('unpaidOneOffs'))
check('util: contract fields isolated', util.includes('expenseContractFields')
  && util.includes('identityLabel'))

const maintenance = read('src/pages/Maintenance.tsx')
check('page: tabs To pay/Cars/Agency/History',
  ['TAB_TO_PAY', 'TAB_CARS', 'TAB_AGENCY', 'TAB_HISTORY'].every((k) => maintenance.includes(k)))
check('page: primary + Add expense wizard', maintenance.includes('setWizardInitial'))
check('page: unpaid one-offs in To pay', maintenance.includes('unpaidOneOffs(expenses)'))
check('page: guide simple model first', maintenance.includes('GUIDE_SIMPLE_TITLE'))

const cash = read('src/pages/CashJournal.tsx')
check('cash journal: read-only banner, no pay strip',
  cash.includes('DueCountBanner') && !cash.includes('<RecurringObligations'))

const recurring = read('src/components/RecurringObligations.tsx')
check('due panel: Coming later visible', recurring.includes('COMING_LATER'))
check('due panel: Add routes to wizard', recurring.includes("setWizardInitial({ scope: 'agency' })"))

const carSection = read('src/components/CarExpensesSection.tsx')
check('car page: four groups + wizard', carSection.includes('visibleKinds.map')
  && carSection.includes('AddExpenseWizard'))
check('car page: setup prompt papers/credit/oil',
  ['SETUP_PAPERS', 'SETUP_CREDIT', 'SETUP_OIL'].every((k) => carSection.includes(k)))

const quick = read('src/components/QuickCreate.tsx')
check('quick create: expense routes to wizard', quick.includes("/maintenance?add=fixed"))

if (failures > 0) {
  console.error(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('All expense-simple checks passed')
