import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Simplify maintenance 2026-12-25 - recurrent due now, one form', () => {
  const maintenance = read('../admin/src/pages/Maintenance.tsx')

  it('due-now panel is first, before the recurrent panel and car expenses', () => {
    const due = maintenance.indexOf('aria-label={strings.DUE_NOW}')
    const monthly = maintenance.indexOf('<RecurringObligations')
    const cars = maintenance.indexOf('aria-label={simpleStrings.TAB_CARS}')
    expect(due).toBeGreaterThan(-1)
    expect(due).toBeLessThan(monthly)
    expect(cars).toBeGreaterThan(monthly)
  })

  it('complete form carries cost + paid-how and records expense/payment once', () => {
    expect(maintenance).toContain("paidHow: 'unpaid'")
    expect(maintenance).toContain('strings.COMPLETE_COST')
    expect(maintenance).toContain('strings.PAID_CASH')
    expect(maintenance).toContain('MaintenanceExpenseService.create({')
    expect(maintenance).toContain('MaintenanceExpenseService.recordPayment(created._id')
    expect(maintenance).toContain('strings.COMPLETE_EXPENSE_FAILED')
    expect(maintenance).toContain('strings.COMPLETE_PAYMENT_FAILED')
    expect(maintenance).toContain('completeCashSession')
  })

  it('notification fast button lands on the complete form', () => {
    const notif = read('../admin/src/components/NotificationList.tsx')
    expect(notif).toContain('/maintenance?complete=')
    expect(notif).toContain('strings.COMPLETE_WORK')
    expect(maintenance).toContain("params.get('complete')")
    expect(maintenance).toContain('openCompleteService(target)')
  })

  it('car papers / monthly payments live in Maintenance; Cash Journal shows the due banner', () => {
    expect(maintenance).toContain('<RecurringObligations')
    const cash = read('../admin/src/pages/CashJournal.tsx')
    expect(cash).toContain('<DueCountBanner />')
    expect(cash).toContain('CashMovementSource.ExpensePayment')
    const recurring = read('../admin/src/components/RecurringObligations.tsx')
    expect(recurring).toContain('onPaid?.()')
  })

  it('unlinked alert hides when empty and links to Cash Journal', () => {
    // Three-door union (25 Dec): the full unlinked panel became a
    // one-line alert in Due now; repair itself lives in Cash Journal.
    expect(maintenance).toContain('{canManageExpenses && unlinkedPayments.length > 0 && (')
    expect(maintenance).toContain('strings.UNLINKED_ALERT')
    expect(maintenance).toContain('strings.FIX_IN_CASH_JOURNAL')
  })
})
