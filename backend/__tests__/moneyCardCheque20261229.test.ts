import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'

// Lane C (29 Dec 2026) — money lists exact-copy: one MoneyCard
// grammar on Expenses/Maintenance/Revenues/Deposits/Cheques/
// Recovery/Vehicle Payments/Reports, taxonomy off the lists, and
// Cheque as a bank-scope method (deposit stays cash/wire only).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('cheque method money truth', () => {
  test('cheque is a payment method value', () => {
    expect(bookcarsTypes.RentalPaymentMethod.Cheque).toBe('cheque')
    expect(Object.values(bookcarsTypes.RentalPaymentMethod)).toContain('cheque')
  })

  test('deposit allowlist refuses cheque (cash/wire only)', () => {
    const rental = read('backend/src/controllers/rentalPaymentController.ts')
    expect(rental).toContain('DEPOSIT_METHOD')
    expect(rental).toContain(
      '[bookcarsTypes.RentalPaymentMethod.Cash, bookcarsTypes.RentalPaymentMethod.BankTransfer].includes',
    )
  })

  test('cheque is bank-scope in reports and needs a bank session for manual income', () => {
    expect(read('backend/src/controllers/reportController.ts')).toMatch(/bank: \[.*Cheque.*\]/)
    expect(read('backend/src/controllers/cashController.ts')).toContain(
      'method === bookcarsTypes.RentalPaymentMethod.Cheque',
    )
  })

  test('payments list method filter is validated (Cheques list)', () => {
    const rental = read('backend/src/controllers/rentalPaymentController.ts')
    expect(rental).toContain('Invalid method filter')
    expect(rental).toContain('filter.method = req.query.method')
  })
})

describe('money card grammar on every money list', () => {
  const lists = [
    'admin/src/pages/Payments.tsx',
    'admin/src/pages/Maintenance.tsx',
    'admin/src/pages/CashJournal.tsx',
    'admin/src/pages/Reports.tsx',
    'admin/src/components/RecurringObligations.tsx',
    'admin/src/components/CarExpensesSection.tsx',
  ]
  test.each(lists)('%s renders MoneyCard, no table-head rows', (file) => {
    const src = read(file)
    expect(src).toContain('<MoneyCard')
    expect(src).not.toContain('__table-head')
  })

  test('one contained primary in the card component', () => {
    const card = read('admin/src/components/MoneyCard.tsx')
    expect(card.match(/variant="contained"/g)).toHaveLength(1)
    expect(card).toContain('money-card__chip')
    expect(card).toContain('money-card__pairs')
    expect(card).toContain('money-card__linked')
    expect(card).toContain('money-card__money')
  })

  test('taxonomy off the lists', () => {
    expect(read('admin/src/pages/Maintenance.tsx')).not.toContain('CLASSIFICATION_TOTALS')
    expect(read('admin/src/components/CarExpensesSection.tsx')).not.toContain('kindGroupLabel')
    expect(read('admin/src/components/CarExpensesSection.tsx')).not.toContain('SUPER_CATEGORY')
    expect(read('admin/src/components/RecurringObligations.tsx')).not.toContain('superLabel(')
  })

  test('payments tabs include cheques and are chips', () => {
    const payments = read('admin/src/pages/Payments.tsx')
    for (const tab of ['receivables', 'payments', 'cautions', 'cheques', 'refunds']) {
      expect(payments).toContain(`'${tab}'`)
    }
    expect(payments).not.toMatch(/activeTab === '\w+' \? 'contained'/)
  })
})
