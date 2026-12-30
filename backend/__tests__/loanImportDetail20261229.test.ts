import zlib from 'zlib'
import * as bookcarsTypes from ':bookcars-types'
import { buildLoanDetail } from '../src/utils/loanDetail'
import { creditBalanceFor } from '../src/utils/recurringObligations'
import { extractPdfText, parseLoanSchedulePdf, parseLoanScheduleText } from '../src/utils/loanScheduleImport'

// Loan/import simplicity lane (29 Dec 2026), base d315221d.
// User screenshot (Car-Pro TEST Banque): 12 x 2,500, 1 paid,
// left 27,500, capital paid 2,400/28,800, interest paid 100/1,200 —
// but "outstanding capital 27,600 / settle 27,700" does not
// reconcile (28,800-2,400=26,400; 26,400+1,100=27,500). GA must
// show the reconciled line and never the inconsistent pair.
const screenshotSchedule = (): bookcarsTypes.LoanScheduleRow[] => {
  // Capital rises, interest falls, instalment fixed 2,500.
  const principals = [2400, 2420, 2440, 2460, 2480, 2500 - 100, 0, 0, 0, 0, 0, 0]
  // Build exact totals: capital 28,800, interest 1,200.
  const rows: bookcarsTypes.LoanScheduleRow[] = []
  let capitalLeft = 28800
  for (let i = 0; i < 12; i += 1) {
    const interest = i === 0 ? 100 : Math.round((1200 - 100) / 11)
    const principal = 2500 - interest
    capitalLeft -= principal
    rows.push({
      dueDate: `2026-${String(i + 1).padStart(2, '0')}-15`,
      instalment: 2500,
      principal,
      interest,
      balanceAfter: Math.max(0, capitalLeft),
    })
  }
  // Fix rounding drift on the last row so totals are exact.
  const capitalSum = rows.reduce((s, r) => s + (r.principal || 0), 0)
  const interestSum = rows.reduce((s, r) => s + (r.interest || 0), 0)
  rows[11].principal = (rows[11].principal || 0) + (28800 - capitalSum)
  rows[11].interest = (rows[11].interest || 0) + (1200 - interestSum)
  rows[11].instalment = (rows[11].principal || 0) + (rows[11].interest || 0)
  void principals
  return rows
}

describe('loanImportDetail20261229 money truth', () => {
  const anchor = new Date(2026, 0, 15)

  it('screenshot loan reconciles: 27,500 left = 26,400 capital + 1,100 interest', () => {
    const schedule = screenshotSchedule()
    expect(schedule[0]).toMatchObject({ principal: 2400, interest: 100, instalment: 2500 })
    const detail = buildLoanDetail({
      amount: 2500,
      anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 12,
      periods: [{ period: '2026-01', amount: 2500, paidAmount: 2500 }],
      schedule,
      now: new Date(2026, 0, 20),
    })
    expect(detail.leftToPay).toBe(27500)
    expect(detail.paymentsDone).toBe(1)
    expect(detail.paymentsTotal).toBe(12)
    expect(detail.nextPayment).toMatchObject({ amount: 2500, dueDate: '2026-02-15' })
    expect(detail.split).toMatchObject({
      capitalTotal: 28800,
      interestTotal: 1200,
      capitalPaid: 2400,
      interestPaid: 100,
      capitalLeft: 26400,
      interestLeft: 1100,
      splitReconciles: true,
    })
    // The inconsistent screenshot pair can never appear.
    expect(detail.split?.capitalLeft).not.toBe(27600)
    expect((detail.split?.capitalLeft || 0) + (detail.split?.interestLeft || 0))
      .toBe(detail.leftToPay)
    expect(detail.rows.filter((r) => r.group === 'paid')).toHaveLength(1)
    expect(detail.rows.filter((r) => r.group === 'next')).toHaveLength(1)
    expect(detail.rows.filter((r) => r.group === 'later')).toHaveLength(10)
  })

  it('left-to-pay equals creditBalanceFor (detail and To-pay card agree)', () => {
    const periods = [
      { period: '2026-01', amount: 2500, paidAmount: 2500 },
      { period: '2026-02', amount: 2500, paidAmount: 1000 },
    ]
    const detail = buildLoanDetail({
      amount: 2500, anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 12, periods, now: new Date(2026, 1, 20),
    })
    const balance = creditBalanceFor({
      amount: 2500, anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 12, paidTotal: 3500,
      periods: periods.map((p) => ({ amount: p.amount, paidAmount: p.paidAmount })),
    })
    expect(detail.leftToPay).toBe(balance?.creditBalance)
    expect(detail.leftToPay).toBe(26500)
    expect(detail.nextPayment).toMatchObject({ amount: 1500, period: '2026-02' })
    expect(detail.split).toBeNull()
  })

  it('split mismatch is labelled, amounts never silently changed', () => {
    const schedule = screenshotSchedule().map((row) => ({ ...row }))
    schedule[3].principal = (schedule[3].principal || 0) + 500
    const detail = buildLoanDetail({
      amount: 2500, anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 12,
      periods: [{ period: '2026-01', amount: 2500, paidAmount: 2500 }],
      schedule, now: new Date(2026, 0, 20),
    })
    expect(detail.leftToPay).toBe(27500)
    expect(detail.split?.splitReconciles).toBe(false)
    expect(detail.split?.capitalLeft).toBe(26900)
  })

  it('open-ended credit: left unknown, next payment still plain', () => {
    const detail = buildLoanDetail({
      amount: 2500, anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      periods: [{ period: '2026-01', amount: 2500, paidAmount: 2500 }],
      now: new Date(2026, 0, 20),
    })
    expect(detail.leftToPay).toBeNull()
    expect(detail.paymentsTotal).toBeNull()
    expect(detail.nextPayment).toMatchObject({ amount: 2500, dueDate: '2026-02-15' })
  })

  it('legacy derived loan allocates paid total oldest-first', () => {
    const detail = buildLoanDetail({
      amount: 2500, anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 12, legacyPaidTotal: 6000, now: new Date(2026, 2, 20),
    })
    expect(detail.paymentsDone).toBe(2)
    expect(detail.nextPayment).toMatchObject({ amount: 1500, period: '2026-03' })
    expect(detail.leftToPay).toBe(24000)
  })

  it('fully paid loan: no next payment, zero left', () => {
    const detail = buildLoanDetail({
      amount: 2500, anchor,
      frequency: bookcarsTypes.RecurringFrequency.Monthly,
      paymentsCount: 2,
      periods: [
        { period: '2026-01', amount: 2500, paidAmount: 2500 },
        { period: '2026-02', amount: 2500, paidAmount: 2500 },
      ],
      now: new Date(2026, 2, 1),
    })
    expect(detail.leftToPay).toBe(0)
    expect(detail.nextPayment).toBeNull()
    expect(detail.percentPaid).toBe(100)
  })
})

describe('loanImportDetail20261229 import parsing', () => {
  it('parses FR bank rows with split and warns in plain codes', () => {
    const parsed = parseLoanScheduleText([
      'Tableau d amortissement',
      '15/01/2026 2 500,00 2 400,00 100,00 26 400,00',
      '15/02/2026 2 500,00 2 420,00 80,00 23 980,00',
      '15/02/2026 2 500,00 2 420,00 80,00 23 980,00',
    ].join('\n'))
    expect(parsed.saved).toBe(false)
    expect(parsed.rows).toHaveLength(3)
    expect(parsed.rows[0]).toMatchObject({ dueDate: '2026-01-15', instalment: 2500, principal: 2400, interest: 100 })
    expect(parsed.warnings.map((w) => w.code)).toContain('duplicate-date')
  })

  it('unspaced amounts read whole: 2500,00 is 2500, never 250', () => {
    const parsed = parseLoanScheduleText('15/01/2026 2500,00 2400,00 100,00 26400,00')
    expect(parsed.rows[0]).toMatchObject({
      instalment: 2500, principal: 2400, interest: 100, balanceAfter: 26400,
    })
    expect(parsed.totalInstalments).toBe(2500)
  })

  it('extracts text from a real FlateDecode PDF stream', () => {
    const content = [
      'BT /F1 10 Tf 40 800 Td',
      '(15/01/2026 2 500,00 2 400,00 100,00 26 400,00) Tj',
      '0 -14 Td',
      '(15/02/2026 2 500,00 2 420,00 80,00 23 980,00) Tj',
      'ET',
    ].join('\n')
    const stream = zlib.deflateSync(Buffer.from(content, 'latin1'))
    const pdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj<</Length 999/Filter/FlateDecode>>stream\n', 'latin1'),
      stream,
      Buffer.from('\nendstream endobj\n%%EOF', 'latin1'),
    ])
    expect(extractPdfText(pdf)).toContain('15/01/2026')
    const parsed = parseLoanSchedulePdf(pdf)
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.totalInstalments).toBe(5000)
    expect(parsed.rows[1]).toMatchObject({ principal: 2420, interest: 80 })
  })

  it('scanned/no-text PDF gets one plain reason, no invented rows', () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Page>>endobj\n%%EOF', 'latin1')
    const parsed = parseLoanSchedulePdf(pdf)
    expect(parsed.rows).toHaveLength(0)
    expect(parsed.warnings).toEqual([{ code: 'pdf-no-text' }])
    expect(parseLoanSchedulePdf(Buffer.from('not a pdf')).warnings)
      .toEqual([{ code: 'pdf-no-text' }])
  })
})
