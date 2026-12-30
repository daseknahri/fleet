#!/usr/bin/env node
/**
 * Lane C (29 Dec) — money-list card grammar guard.
 * Every money list (Expenses / Maintenance / Revenues / Deposits /
 * Cheques / Recovery / Vehicle Payments / Reports) renders MoneyCard:
 * title + status chip, date, label/value pairs, linked strip, big
 * money, ONE contained primary. Taxonomy (Paper/Credit/Recurrent/
 * Fixed group headings, super-category chips/selects, classification
 * totals) never renders on a list. Cheque is a bank-scope method for
 * rent/charges/other income; a deposit stays cash/wire only.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
let failures = 0
const check = (name, ok) => {
  if (!ok) { failures += 1; console.error(`FAIL ${name}`) }
}

const card = read('admin/src/components/MoneyCard.tsx')
check('card grammar: chip+pairs+linked+money+one primary',
  card.includes('money-card__chip') && card.includes('money-card__pairs')
  && card.includes('money-card__linked') && card.includes('money-card__money')
  && (card.match(/variant="contained"/g) || []).length === 1)

const lists = {
  'admin/src/pages/Payments.tsx': ['receivables', 'cautions', 'cheques', 'refunds', 'payments'],
  'admin/src/pages/Maintenance.tsx': [],
  'admin/src/pages/CashJournal.tsx': [],
  'admin/src/pages/Reports.tsx': [],
  'admin/src/components/RecurringObligations.tsx': [],
  'admin/src/components/CarExpensesSection.tsx': [],
}
for (const [file, tabs] of Object.entries(lists)) {
  const src = read(file)
  check(`${file} uses MoneyCard`, src.includes('<MoneyCard'))
  check(`${file} no table-head rows`, !src.includes('__table-head'))
  for (const tab of tabs) check(`${file} tab ${tab}`, src.includes(`'${tab}'`))
}

const maintenance = read('admin/src/pages/Maintenance.tsx')
check('no classification totals heading', !maintenance.includes('CLASSIFICATION_TOTALS'))
check('no duplicate category report', !maintenance.includes('CATEGORY_REPORT'))
const recurring = read('admin/src/components/RecurringObligations.tsx')
check('no super-category taxonomy chip', !recurring.includes('superLabel(') && !recurring.includes('car-paper-chip--warn\">{item.expenseKind'))
const carExp = read('admin/src/components/CarExpensesSection.tsx')
check('no taxonomy group headings', !carExp.includes('kindGroupLabel') && !carExp.includes('SUPER_CATEGORY'))
const payments = read('admin/src/pages/Payments.tsx')
check('tabs are chips, not contained primaries', !/activeTab === '\w+' \? 'contained'/.test(payments))
check('cheques list filters by method', payments.includes('RentalPaymentMethod.Cheque'))
const reports = read('admin/src/pages/Reports.tsx')
check('reports period chips + one PDF primary',
  reports.includes('mainPreset') && (reports.match(/variant="contained"/g) || []).length >= 1
  && reports.includes('EXPORT_PDF'))

// Cheque money truth: enum + bank scope + deposit allowlist intact.
const types = read('packages/bookcars-types/index.ts')
check('cheque method enum', types.includes("Cheque = 'cheque'"))
const cash = read('backend/src/controllers/cashController.ts')
check('cheque manual-in needs bank session', cash.includes('RentalPaymentMethod.Cheque'))
const report = read('backend/src/controllers/reportController.ts')
check('cheque in bank report scope', /bank: \[.*Cheque.*\]/.test(report))
const rental = read('backend/src/controllers/rentalPaymentController.ts')
check('deposit allowlist still cash/wire only',
  rental.includes('DEPOSIT_METHOD') && !/Deposit[\s\S]{0,200}Cheque/.test(rental.split('DEPOSIT_METHOD_ERROR')[1] || ''))
check('payments list method filter validated', rental.includes('Invalid method filter'))

// i18n parity for new keys across the four locales in each file.
for (const [file, keys] of Object.entries({
  'admin/src/lang/payments.ts': ['CHEQUE', 'TAB_CHEQUES', 'CHEQUES_TITLE', 'CHEQUES_HELP', 'NO_CHEQUES'],
  'admin/src/lang/cash-journal.ts': ['CHEQUE'],
  'admin/src/lang/maintenance.ts': ['CHEQUE'],
  'admin/src/lang/recurring-obligations.ts': ['METHOD_CHEQUE'],
})) {
  const src = read(file)
  for (const key of keys) {
    const count = (src.match(new RegExp(`\\b${key}:`, 'g')) || []).length
    check(`${file} ${key} x4 locales (got ${count})`, count === 4)
  }
}

if (failures) { console.error(`${failures} money-card check(s) failed`); process.exit(1) }
console.log('money-card checks pass')
