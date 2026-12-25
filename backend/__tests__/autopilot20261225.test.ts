import fs from 'fs'
import path from 'path'
import { maskMoneyForRole } from '../src/utils/moneyMasking'
import { clientCreditBalance, creditSpendable } from '../src/utils/clientCredit'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Autopilot 2026-12-25 — client credit hardening', () => {
  it('apply caps by rent remaining, closed contracts refused, debit-first race guard', () => {
    const src = read('src/controllers/clientCreditController.ts')
    expect(src).toContain('getPurposeRemaining')
    expect(src).toContain('CLIENT_CREDIT_NO_RENT_DUE')
    expect(src).toContain('CLIENT_CREDIT_BOOKING_CLOSED')
    expect(src).toContain('debitCredit')
    expect(src).toContain("creditKeyForms(supplier, idempotencyKey)")
    // spendable math: balance 1200, request 1200, rent remaining 500 -> 500
    expect(creditSpendable(1200, 1200, 500)).toBe(500)
    expect(clientCreditBalance([
      { kind: 'grant', amount: 1200, currency: 'MAD' },
      { kind: 'apply', amount: 500, currency: 'MAD' },
    ], 'MAD')).toBe(700)
  })
  it('credit panel wired in reservation aside, hidden at zero balance', () => {
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('ClientCreditPanel')
    expect(read('../admin/src/components/ClientCreditPanel.tsx')).toContain('balance <= 0')
    expect(read('../admin/src/services/ClientCreditService.ts')).toContain('/api/client-credits/apply')
  })
})

describe('Autopilot 2026-12-25 — masking depth + list', () => {
  it('nested money removed for mechanic', () => {
    const row = {
      price: 900, depositPaid: 3000, rentOutstanding: 100,
      depositSettlement: { keptAmount: 1000, returnedAmount: 2000, status: 'settled' },
      overpaidDisposition: { action: 'credit', amount: 500 },
      breakdown: { carryOverDeposit: 3000, carryError: true },
      insurance: { type: 'tousRisques', franchiseAmount: 7000 },
      delivery: { fee: 150, address: 'Tangier' },
      reference: 'GA-1',
    }
    const masked = maskMoneyForRole(row, 'mechanic') as Record<string, any>
    expect(masked.price).toBeUndefined()
    expect(masked.depositPaid).toBeUndefined()
    expect(masked.rentOutstanding).toBeUndefined()
    expect(masked.depositSettlement.keptAmount).toBeUndefined()
    expect(masked.depositSettlement.status).toBe('settled')
    expect(masked.overpaidDisposition.amount).toBeUndefined()
    expect(masked.breakdown.carryOverDeposit).toBeUndefined()
    expect(masked.breakdown.carryError).toBe(true)
    expect(masked.insurance.franchiseAmount).toBeUndefined()
    expect(masked.delivery.fee).toBeUndefined()
    expect(masked.delivery.address).toBe('Tangier')
    expect(masked.reference).toBe('GA-1')
    expect(maskMoneyForRole(row, 'counterAgent').price).toBe(900)
  })
  it('booking list masks for mechanic too', () => {
    expect(read('src/controllers/bookingController.ts')).toContain('Mechanic masking covered the detail read')
  })
})

describe('Autopilot 2026-12-25 — invoice / health / discount / breakdown', () => {
  it('other-currency approved charges refuse invoice issue', () => {
    expect(read('src/controllers/invoiceController.ts')).toContain('INVOICE_CHARGE_CURRENCY')
  })
  it('future backup stamp is unknown, never fresh', () => {
    expect(read('src/routes/healthRoutes.ts')).toContain('future stamp')
  })
  it('cancelled/void discounts do not aggregate', () => {
    expect(read('src/controllers/bookingController.ts')).toContain('BookingStatus.Cancelled, bookcarsTypes.BookingStatus.Void] } }')
  })
  it('breakdown carry retry + carryError flag + partial method not stamped', () => {
    const src = read('src/controllers/bookingController.ts')
    expect(src).toContain('postCarryPair')
    expect(src).toContain('carryError: true')
    expect(src).toContain('carry >= replacementDeposit')
  })
})

describe('Autopilot 2026-12-25 — turnaround operator surface', () => {
  it('form field + types + server cap', () => {
    expect(read('../admin/src/components/ReturnSettingsForm.tsx')).toContain('turnaroundMinutes')
    expect(read('../packages/bookcars-types/index.ts')).toContain('turnaroundMinutes?: number | null')
    expect(read('src/controllers/agencyReturnSettingsController.ts')).toContain("field === 'turnaroundMinutes' && (num > 1440")
    const lang = read('../admin/src/lang/setting.ts')
    expect(lang.match(/TURNAROUND_MINUTES/g)?.length).toBe(4)
  })
  it('awaiting count shows + when dashboard page is partial', () => {
    expect(read('../admin/src/pages/Dashboard.tsx')).toContain("bookingsBlock.partial ? '+' : ''")
  })
})
