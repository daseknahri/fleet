import fs from 'node:fs'
import path from 'node:path'
import {
  APPROVAL_REASON_CODES,
  decisionReasonCodeForNote,
  isApprovalReasonCode,
  sanitizeApprovalReasonParams,
} from '../src/utils/approvalPolicy'

// R21 (gap-hunt #9) - structured/localized approval reason codes.
// Unit + source pins (no DB): the registry, the params sanitizer, the
// stamp parser, and parity between backend codes, admin templates
// (4 languages) and producer call sites.
const ROOT = path.resolve(process.cwd(), '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const EXPECTED_CODES = [
  'booking-cancel-refund', 'booking-cancel-keep', 'booking-noshow',
  'cash-movement-out', 'cash-session-discrepancy', 'contract-charge',
  'contract-overpaid-keep', 'contract-close-balance', 'invoice-issued',
  'invoice-void', 'invoice-payment', 'quote-convert', 'rental-refund',
  'rental-reversal', 'owner-self-approval', 'charge-recovered',
  'charge-auto-approved', 'charge-voided', 'damage-hold-released',
]

describe('R21 approval reason code registry', () => {
  it('registers exactly the producer/decision codes', () => {
    expect([...APPROVAL_REASON_CODES].sort()).toEqual([...EXPECTED_CODES].sort())
    for (const code of EXPECTED_CODES) expect(isApprovalReasonCode(code)).toBe(true)
    expect(isApprovalReasonCode('free-text')).toBe(false)
    expect(isApprovalReasonCode(undefined)).toBe(false)
    expect(isApprovalReasonCode(42)).toBe(false)
  })

  it('sanitizes params to bounded primitives, dropping the rest', () => {
    expect(sanitizeApprovalReasonParams({
      amount: 12000, currency: ' MAD ', note: '  operator words  ',
      nested: { x: 1 } as never, list: [1] as never,
      nan: Number.NaN, inf: Number.POSITIVE_INFINITY,
      yes: true, no: false, empty: '   ',
      'bad key!': 'x',
    })).toEqual({ amount: 12000, currency: 'MAD', note: 'operator words', yes: true })
    expect(sanitizeApprovalReasonParams(undefined)).toBeUndefined()
    expect(sanitizeApprovalReasonParams({})).toBeUndefined()
    const long = sanitizeApprovalReasonParams({ note: 'x'.repeat(1500) })
    expect(long?.note).toHaveLength(1000)
  })

  it('parses decision stamps back to codes with the operator note', () => {
    expect(decisionReasonCodeForNote('[Auto-approved: owner/manager creator]'))
      .toEqual({ code: 'charge-auto-approved', params: undefined })
    expect(decisionReasonCodeForNote('[Owner self-approval] solo agency, verified'))
      .toEqual({ code: 'owner-self-approval', params: { note: 'solo agency, verified' } })
    expect(decisionReasonCodeForNote('[Recovered after rejection] [Owner self-approval] jant fixed'))
      .toEqual({ code: 'charge-recovered', params: { note: 'jant fixed', selfApproved: true } })
    expect(decisionReasonCodeForNote('[Recovered after rejection] manager reviewed'))
      .toEqual({ code: 'charge-recovered', params: { note: 'manager reviewed' } })
    expect(decisionReasonCodeForNote('plain operator note')).toBeUndefined()
    expect(decisionReasonCodeForNote(undefined)).toBeUndefined()
  })
})

describe('R21 producer + model wiring (source pins)', () => {
  it('model stores code + params beside both prose fields', () => {
    const model = read('backend/src/models/Approval.ts')
    for (const field of ['reasonCode', 'reasonParams', 'decisionReasonCode', 'decisionReasonParams']) {
      expect(model).toContain(field)
    }
    expect(model).toContain("reason: { type: String, maxlength: 1000, trim: true }")
  })

  it('every produceApprovalRequest site carries a reasonCode', () => {
    const controllers = [
      'bookingController.ts', 'cashController.ts', 'contractOperationController.ts',
      'invoiceController.ts', 'quoteController.ts', 'rentalPaymentController.ts',
    ]
    let sites = 0
    for (const file of controllers) {
      const src = read(`backend/src/controllers/${file}`)
      const produces = (src.match(/await produceApprovalRequest\(\{/g) || []).length
      const codes = (src.match(/reasonCode:/g) || []).length
      sites += produces
      // mirror sites add codes too, so codes >= produces per file.
      expect(codes).toBeGreaterThanOrEqual(produces)
    }
    expect(sites).toBe(16)
  })

  it('manual create accepts no client reasonCode; decide stamps structured', () => {
    const controller = read('backend/src/controllers/approvalController.ts')
    expect(controller).not.toContain('req.body?.reasonCode')
    expect(controller).toContain("decisionUpdate.decisionReasonCode = 'owner-self-approval'")
  })

  it('producer validates codes and clears stale decision codes', () => {
    const producer = read('backend/src/utils/approvalProducer.ts')
    expect(producer).toContain('isApprovalReasonCode(input.reasonCode)')
    // R24: the mirror is an atomic conditional findOneAndUpdate, so a
    // stale decision code is cleared via $unset, not field assignment.
    expect(producer).toContain("$unset.decisionReasonCode = ''")
  })
})

describe('R21 admin rendering parity (source pins)', () => {
  it('every code has a template mapping and 4-language strings', () => {
    const page = read('admin/src/pages/Approbations.tsx')
    const lang = read('admin/src/lang/approvals.ts')
    for (const code of EXPECTED_CODES) {
      expect(page).toContain(`'${code}': strings.`)
    }
    const templateKeys = [
      'REASON_BOOKING_CANCEL_REFUND', 'REASON_BOOKING_CANCEL_KEEP', 'REASON_BOOKING_NOSHOW',
      'REASON_CASH_MOVEMENT_OUT', 'REASON_CASH_SESSION_DISCREPANCY', 'REASON_CONTRACT_CHARGE',
      'REASON_CONTRACT_OVERPAID_KEEP', 'REASON_CONTRACT_CLOSE_BALANCE', 'REASON_INVOICE_ISSUED',
      'REASON_INVOICE_VOID', 'REASON_INVOICE_PAYMENT', 'REASON_QUOTE_CONVERT',
      'REASON_RENTAL_REFUND', 'REASON_RENTAL_REVERSAL', 'REASON_TOPUP', 'REASON_UNCONVERTIBLE',
      'DECISION_OWNER_SELF_APPROVAL', 'DECISION_CHARGE_RECOVERED', 'DECISION_CHARGE_AUTO_APPROVED',
      'DECISION_CHARGE_VOIDED', 'DECISION_DAMAGE_HOLD_RELEASED',
      'TYPE_CASH_MOVEMENT', 'TYPE_INVOICE_VOID', 'TYPE_QUOTE_CONVERT',
      'TYPE_OVERPAID_KEEP', 'TYPE_CLOSE_BALANCE',
    ]
    for (const key of templateKeys) {
      // One definition per language (en/fr/ar/es).
      expect((lang.match(new RegExp(`${key}:`, 'g')) || []).length).toBe(4)
    }
    // Arabic templates carry Arabic script, not transliterated English.
    expect(lang).toContain('إلغاء الحجز {reference} من طرف الفريق')
    expect(lang).toContain('موافقة ذاتية من المالك')
  })

  it('queue renders structured reasons with prose + legacy fallback', () => {
    const page = read('admin/src/pages/Approbations.tsx')
    expect(page).toContain('renderReason(approval.reasonCode, approval.reasonParams, approval.reason)')
    expect(page).toContain('renderReason(approval.decisionReasonCode, approval.decisionReasonParams, approval.decisionReason)')
    expect(page).toContain('LEGACY_STAMPS')
    expect(page).toContain('strings.REASON_TOPUP')
    const service = read('admin/src/services/ApprovalService.ts')
    expect(service).toContain('reasonCode?: string')
    expect(service).toContain('decisionReasonParams?')
  })
})
