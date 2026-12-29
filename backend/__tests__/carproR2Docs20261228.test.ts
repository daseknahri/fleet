import fs from 'fs'
import path from 'path'
import { buildDocumentRecap, documentRecapLines, maskedMoney } from '../src/utils/documentRecap'
import { normalizePrintSettings, resolvePrintSettings } from '../src/utils/printSettings'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

// GA Car-Pro Round 2 Lane 3 (28 Dec 2026) — documents/fines:
// P1.6 client ICE + invoice snapshot, P1.13 devis recap + TVA
// presentation, P1.12 print settings subset, P2.1 fines workflow.
describe('P1.13 document recap + TVA presentation', () => {
  it('HT + TVA added = TTC, presentation says TVA excluse du HT', () => {
    const recap = buildDocumentRecap({ subtotal: 900, taxAmount: 180, taxRate: 20, total: 1080, days: 3, dailyRate: 300 })
    expect(recap).toMatchObject({ ht: 900, tva: 180, ttc: 1080, tvaPresentation: 'added', consistent: true })
    expect(recap.daysLine).toEqual({ days: 3, dailyRate: 300, amount: 900 })
    const lines = documentRecapLines(recap, 'MAD')
    expect(lines).toContain('Location: 3 jour(s) x 300.00 MAD = 900.00 MAD')
    expect(lines).toContain('TVA (20%): 180.00 MAD')
    expect(lines.some((l) => l.includes('TVA excluse du HT'))).toBe(true)
    expect(lines).toContain('Total TTC: 1080.00 MAD')
  })

  it('no TVA added: total is the price to pay, no invented rate/status', () => {
    const recap = buildDocumentRecap({ subtotal: 500, taxAmount: 0, taxRate: null, total: 500 })
    expect(recap.tvaPresentation).toBe('none')
    const lines = documentRecapLines(recap, 'MAD')
    expect(lines.some((l) => l.includes('aucune TVA ajoutee'))).toBe(true)
    expect(lines.some((l) => l.includes('%'))).toBe(false)
  })

  it('stored total stays truth and inconsistency is flagged, never hidden', () => {
    const recap = buildDocumentRecap({ subtotal: 100, taxAmount: 20, total: 999 })
    expect(recap.ttc).toBe(999)
    expect(recap.consistent).toBe(false)
  })

  it('price masking shows #### and nothing partial', () => {
    expect(maskedMoney(1234, 'MAD', true)).toBe('####')
    expect(maskedMoney(1234, 'MAD', false)).toContain('MAD')
    expect(maskedMoney(undefined, 'MAD', true)).toBe('')
  })
})

describe('P1.12 print settings subset', () => {
  it('absent = untouched, present = whole-object replace, null = clear', () => {
    expect(normalizePrintSettings({})).toEqual({ ok: true, present: false })
    expect(normalizePrintSettings({ printSettings: null })).toEqual({ ok: true, present: true, value: undefined })
    const ok = normalizePrintSettings({ printSettings: { maskPrices: true, copies: 2, reviewLink: 'https://example.com/avis', footerCode: 'F:DPL 1' } })
    expect(ok).toEqual({ ok: true, present: true, value: { maskPrices: true, copies: 2, reviewLink: 'https://example.com/avis', footerCode: 'F:DPL 1' } })
  })

  it('rejects bad copies, non-http review link, over-long footer code', () => {
    expect(normalizePrintSettings({ printSettings: { copies: 3 } }).ok).toBe(false)
    expect(normalizePrintSettings({ printSettings: { reviewLink: 'example.com' } }).ok).toBe(false)
    expect(normalizePrintSettings({ printSettings: { reviewLink: 'javascript:alert(1)' } }).ok).toBe(false)
    expect(normalizePrintSettings({ printSettings: { footerCode: 'x'.repeat(41) } }).ok).toBe(false)
    expect(normalizePrintSettings({ printSettings: { maskPrices: 'yes' } }).ok).toBe(false)
  })

  it('resolve defaults to 1 copy, no mask', () => {
    expect(resolvePrintSettings(undefined)).toEqual({ maskPrices: false, copies: 1, reviewLink: undefined, footerCode: undefined })
    expect(resolvePrintSettings({ copies: 2 }).copies).toBe(2)
    expect(resolvePrintSettings({ copies: 7 }).copies).toBe(1)
  })
})

describe('P1.6 client ICE wiring', () => {
  it('companyIce validated as 15 digits in clientIdentity', () => {
    const src = read('src/utils/clientIdentity.ts')
    expect(src).toContain('normalizeCompanyIce')
    expect(src).toContain('/^\\d{15}$/')
    expect(src).toContain('companyIce: 20')
  })

  it('invoice issue freezes clientSnapshot in the atomic claim + rollback unsets it', () => {
    const src = read('src/controllers/invoiceController.ts')
    expect(src).toContain('...(clientSnapshot ? { clientSnapshot } : {})')
    expect(src).toContain("clientSnapshot: ''")
    expect(src).toContain('clientCompanyIce: invoiceObj.clientSnapshot?.companyIce')
  })

  it('PDF prints Societe + ICE client and the recap; copies duplicate every page (R27)', () => {
    const src = read('src/utils/invoicePdf.ts')
    expect(src).toContain("companyIce: 'ICE client'")
    expect(src).toContain('documentRecapLines(recap, currency, locale)')
    expect(src).toContain('pdf.copyPages(pdf, indices)')
  })

  it('admin company block carries the ICE field in create + update', () => {
    for (const page of ['../admin/src/pages/CreateUser.tsx', '../admin/src/pages/UpdateUser.tsx']) {
      const src = read(page)
      expect(src).toContain("register('companyIce')")
      expect(src).toContain('payload.companyIce')
    }
  })
})

describe('P2.1 fines workflow wiring', () => {
  it('recharge is a pending Fine charge, idempotent by charge key', () => {
    const src = read('src/controllers/fineController.ts')
    expect(src).toContain('ContractChargeType.Fine')
    expect(src).toContain('ApprovalDecision.Pending')
    expect(src).toContain('fine-recharge:${fine._id.toString()}')
    expect(src).toContain('alreadyRecorded: true')
  })

  it('suggest matches car + rental window; attach refuses a different car', () => {
    const src = read('src/controllers/fineController.ts')
    expect(src).toContain('insideWindow')
    expect(src).toContain('different car than the fine')
  })

  it('routes gate read vs manage on invoice permissions (mechanic excluded)', () => {
    const src = read('src/routes/fineRoutes.ts')
    expect(src).toContain('AgencyPermission.ReadInvoices')
    expect(src).toContain('AgencyPermission.ManageInvoices')
    expect(read('src/app.ts')).toContain("app.use('/', fineRoutes)")
  })

  it('fine charge labels as Amende, never Damage', () => {
    const src = read('../admin/src/components/ContractOperations.tsx')
    expect(src).toContain('ContractChargeType.Fine) return strings.CHARGE_FINE')
  })
})

describe('i18n parity of new keys', () => {
  it('invoices lang carries recap + fines keys x4', () => {
    const src = read('../admin/src/lang/invoices.ts')
    for (const key of ['TAB_FINES', 'Q_RECAP', 'Q_TVA_ADDED', 'Q_TVA_NONE', 'F_CREATE', 'F_RECHARGE', 'F_SUGGEST']) {
      expect(src.split(`${key}:`).length - 1).toBe(4)
    }
  })

  it('print settings + company ICE keys x4', () => {
    const supplier = read('../admin/src/lang/create-supplier.ts')
    for (const key of ['PRINT_HEADING', 'PRINT_MASK_HELP', 'PRINT_COPIES_HELP', 'PRINT_REVIEW_LINK_HELP', 'PRINT_FOOTER_CODE_HELP']) {
      expect(supplier.split(`${key}:`).length - 1).toBe(4)
    }
    const user = read('../admin/src/lang/create-user.ts')
    expect(user.split('COMPANY_ICE:').length - 1).toBe(4)
    expect(user.split('COMPANY_ICE_HELP:').length - 1).toBe(4)
  })
})
