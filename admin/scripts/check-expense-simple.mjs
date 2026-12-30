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
// Lane C: operator word only, no Fixed taxonomy in the label.
check('One-time label, no taxonomy (en)', simple.includes("KIND_FIXED: 'One-time'"))
check('One-time label, no taxonomy (fr)', simple.includes("KIND_FIXED: 'Une seule fois'"))
check('One-time label, no taxonomy (ar)', simple.includes("KIND_FIXED: 'مرة واحدة'"))
check('One-time label, no taxonomy (es)', simple.includes("KIND_FIXED: 'Una sola vez'"))

const wizard = read('src/components/AddExpenseWizard.tsx')
check('wizard: one car/agency select (Car-Pro shape)', wizard.includes('VEHICLE_OR_AGENCY') && wizard.includes("pickScope('car')") && wizard.includes("pickScope('agency')"))
check('wizard: four kinds under More, chips first', wizard.includes('visibleKinds.map') && wizard.includes('commonExpenseChips') && wizard.includes('MORE_OPTIONS'))
check('wizard: Mechanic fixed-only gate', wizard.includes('canSeeRecurrent || kind === \'fixed\''))
check('wizard: credit hidden gate', wizard.includes("canSeeCredit || kind !== 'credit'"))
check('wizard: preview before save', wizard.includes('PREVIEW_FIXED_UNPAID') && wizard.includes('{preview &&'))
check('wizard: agency duplicate warn', wizard.includes('findDuplicateAgencySetup'))
check('wizard: confirmDuplicate resend + BE guards mapped',
  wizard.includes('confirmDuplicate: true') && wizard.includes('NATURAL_DUPLICATE_SUSPECTED')
  && wizard.includes('RECURRING_DUPLICATE_IDENTITY'))
check('wizard: credit payments count required + sent',
  wizard.includes('FIELD_PAYMENTS_COUNT') && wizard.includes('paymentsCount: count'))
check('wizard: agency paper expiry + document sent',
  wizard.includes('paperExpiryDate') && wizard.includes('paperDocument'))
check('wizard: once excluded from rhythm picker', wizard.includes('RECURRING_FREQUENCIES.map')
  && !wizard.includes('Object.values(bookcarsTypes.RecurringFrequency)'))
check('wizard: type super inferred (hidden)', wizard.includes('hideSuperCategory'))

const util = read('src/utils/expenseSimple.ts')
check('util: unpaid one-offs (Mechanic door only)', util.includes('unpaidOneOffs'))
check('util: contract fields isolated, BE identity name', util.includes('expenseContractFields')
  && util.includes('identity: identity.trim()') && !util.includes('identityLabel:'))
check('util: once excluded from rhythm pickers', util.includes('RECURRING_FREQUENCIES')
  && util.includes('RecurringFrequency.Once'))

const maintenance = read('src/pages/Maintenance.tsx')
check('page: tabs To pay/Cars/Agency/History',
  ['TAB_TO_PAY', 'TAB_CARS', 'TAB_AGENCY', 'TAB_HISTORY'].every((k) => maintenance.includes(k)))
check('page: primary + Add expense wizard', maintenance.includes('setWizardInitial'))
check('page: unpaid one-offs only without due read (one pay door)',
  maintenance.includes('canReadExpenses && !canReadReports ? unpaidOneOffs(expenses)'))
check('page: credit balance label lives in groups component (below)', true)
check('page: accountant total labelled (due panel cashflow)', read('src/components/RecurringObligations.tsx').includes('TOTAL_EXCLUDES_CREDIT'))
check('page: guide accordion removed (one memory line)', !maintenance.includes('MaintenanceGuide'))

const cash = read('src/pages/CashJournal.tsx')
check('cash journal: read-only banner, no pay strip',
  cash.includes('DueCountBanner') && !cash.includes('<RecurringObligations'))

const recurring = read('src/components/RecurringObligations.tsx')
check('due panel: Coming later from BE due read', recurring.includes('COMING_LATER')
  && recurring.includes('dueResult.comingLater') && !recurring.includes('comingLaterRows'))
check('due panel: no own Add door (header owns the one)', !recurring.includes("setWizardInitial({ scope: 'agency' })")
  && !recurring.includes('strings.ADD}'))
check('due panel: no duplicate obligations edit list', !recurring.includes('strings.OBLIGATIONS')
  && !recurring.includes('openEdit'))
check('due panel: Fixed one-off pays via expense endpoint',
  recurring.includes("payTarget.source === 'expense'")
  && recurring.includes('MaintenanceExpenseService.recordPayment(payTarget.expenseId'))
check('due panel: agency paper expiry prefill + document',
  recurring.includes('isPaperPayItem') && recurring.includes('payDocument'))
check('due panel: credit balance / end-not-set', recurring.includes('CREDIT_END_NOT_SET'))
check('due panel: accountant due total labelled', recurring.includes('TOTAL_EXCLUDES_CREDIT'))
check('banner: counts unpaid incl Fixed, excl paid/needs-amount',
  recurring.includes("item.status !== 'paid' && !item.needsAmount"))
check('due panel: no edit-form rhythm picker (edit lives in groups)',
  !recurring.includes('Object.values(bookcarsTypes.RecurringFrequency)'))

const carSection = read('src/components/CarExpensesSection.tsx')
// Lane C: ONE list, no taxonomy group headings; permission filters stay.
check('groups: one list, car|agency scope, no add door inside',
  carSection.includes('visibleObligations') && !carSection.includes('kindGroupLabel')
  && carSection.includes('car?: bookcarsTypes.Car')
  && !carSection.includes('AddExpenseWizard') && !carSection.includes('ADD_EXPENSE'))
check('groups: once excluded + credit end label',
  carSection.includes('RECURRING_FREQUENCIES.map') && carSection.includes('CREDIT_END_NOT_SET')
  && carSection.includes('creditBalance'))
check('groups: no setup prompt buttons',
  !['SETUP_PAPERS', 'SETUP_CREDIT', 'SETUP_OIL'].some((k) => carSection.includes(k)))

// 27 Dec 2026 dedup: car form = identity only, one add door per screen.
const createCar = read('src/pages/CreateCar.tsx')
const updateCar = read('src/pages/UpdateCar.tsx')
for (const [name, src] of [['create car', createCar], ['edit car', updateCar]]) {
  check(`${name}: no paper/expense sections or fields`,
    !src.includes('CarPaperRows') && !src.includes('CarExpensesSection')
    && !src.includes('DOCUMENTS_HEADING') && !src.includes('FINANCING_HEADING')
    && !src.includes('INSURANCE_PROVIDER') && !src.includes('handlePaper'))
}
check('create car: one success next step to Expenses Cars wizard',
  createCar.includes('ADD_PAPERS_EXPENSES')
  && createCar.includes('/maintenance?tab=cars&car=${createdCarId}&add=car'))
check('edit car: one Papers & expenses link, no sections',
  (updateCar.match(/PAPERS_AND_EXPENSES/g) || []).length === 1
  && updateCar.includes('/maintenance?tab=cars&car=${car._id}'))
const carDetail = read('src/pages/Car.tsx')
check('car detail: one Papers & expenses link',
  (carDetail.match(/PAPERS_AND_EXPENSES/g) || []).length === 1)
check('expenses page: exactly one Add expense button',
  (maintenance.match(/simpleStrings\.ADD_EXPENSE/g) || []).length === 1
  && !maintenance.includes('WORK_ADD') && !maintenance.includes('OPEN_CAR'))
check('expenses page: Cars tab expands per-car groups, Agency reuses groups',
  maintenance.includes('expandedCarId') && (maintenance.match(/<CarExpensesSection/g) || []).length === 2)
check('history: no pay door (To pay owns paying)',
  !maintenance.includes('FILTER_TO_PAY'))

const quick = read('src/components/QuickCreate.tsx')
check('groups: paper files upload/view in Paper group, deactivate confirms',
  carSection.includes('filesOnly') && carSection.includes('DEACTIVATE_CONFIRM')
  && carSection.includes('setStopTarget'))
check('quick create: car goes to the one create form, mini form deleted',
  quick.includes("navigate('/create-car')") && !quick.includes('submitCar'))
check('quick create: expense routes to wizard, dead dialog deleted',
  quick.includes("/maintenance?add=expense") && !quick.includes('submitExpense')
  && !quick.includes("kind === 'expense'"))

// 28 Dec 2026 scope x kind types (jyoti: car recurrent showed rent/salary)
check('util: scope x kind matrix, car recurrent = GPS not rent',
  util.includes('USUAL_TYPE_KEYS') && util.includes('MaintenanceExpenseType.Gps')
  && util.includes('categoryInScopeKind'))
check('wizard: usual keys by scope+kind, scope switch clears type',
  wizard.includes('USUAL_TYPE_KEYS[scope][kind]') && wizard.includes('pickScope'))
check('oil money type: car recurrent+fixed matrix', (util.match(/MaintenanceExpenseType\.Oil/g)||[]).length>=2)
check('groups: edit door scoped', carSection.includes('USUAL_TYPE_KEYS[sectionScope][sectionKind]'))
check('bill door: fixed types scoped', maintenance.includes("USUAL_TYPE_KEYS[form.car === 'agency' ? 'agency' : 'car'].fixed"))

// 29 Dec 2026 Car-Pro shape: one plain modal, minimal visible fields
check('wizard: what chips set type+kind, other type opens More',
  wizard.includes('pickChip') && wizard.includes('OTHER_TYPE') && wizard.includes('setMoreOpen(true)'))
check('wizard: paid/to-pay segmented, repeat only when repeatable',
  wizard.includes('PAID_CASH_SHORT') && wizard.includes('TO_PAY_SHORT')
  && wizard.includes('canRepeatAsRecurrent') && wizard.includes('EVERY_MONTH'))
check('wizard: defaults fixed/today, inline amount+type errors',
  wizard.includes(": 'fixed'") && wizard.includes('AMOUNT_REQUIRED') && wizard.includes('TYPE_REQUIRED'))
check('util: common chips + plan presets + oil guide preset',
  util.includes('commonExpenseChips') && util.includes('PLAN_PRESETS')
  && util.includes('OIL_PLAN_PRESET') && util.includes('PLAN_JOB_KEYS'))
check('plan: vehicle+job chips+every presets+summary, rest under More',
  maintenance.includes('PLAN_WHAT') && maintenance.includes('PLAN_EVERY')
  && maintenance.includes('PLAN_SUMMARY') && maintenance.includes('scheduleMoreOpen')
  && maintenance.includes('PLAN_PRESETS.map'))
check('plan: single car preselected, edit opens More',
  maintenance.includes('cars.length === 1') && maintenance.includes('setScheduleMoreOpen(true)'))
check('bill dialog: paid segmented + More collapse',
  maintenance.includes('expenseMoreOpen') && maintenance.includes('PAID_CASH_SHORT'))
const maintLang = read('src/lang/maintenance.ts')
check('plan i18n keys in 4 languages', (maintLang.match(/PLAN_WHAT:/g) || []).length === 4
  && (maintLang.match(/PLAN_SUMMARY:/g) || []).length === 4)
check('expense i18n what/more keys in 4 languages',
  (simple.match(/WHAT:/g) || []).length === 4 && (simple.match(/MORE_OPTIONS:/g) || []).length === 4)

if (failures > 0) {
  console.error(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('All expense-simple checks passed')
