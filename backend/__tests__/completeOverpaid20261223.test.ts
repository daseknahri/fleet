import * as fs from 'node:fs'
import * as path from 'node:path'

const root = path.join(process.cwd(), '..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

describe('complete overpaid disposition (23 Dec 409)', () => {
  it('UI offers refund/credit/keep + reason and sends it', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('overpaidDisposition')
    expect(ui).toContain('value="refund"')
    expect(ui).toContain('value="credit"')
    expect(ui).toContain('value="keep"')
    expect(ui).toContain('OVERPAID_REASON_INVALID')
    expect(ui).toContain('OVERPAID_REQUIRED_ERROR')
  })
  it('service puts overpaidDisposition in complete body', () => {
    const svc = read('admin/src/services/ContractOperationService.ts')
    expect(svc).toContain('body.overpaidDisposition = overpaidDisposition')
  })
  it('Arabic strings exist', () => {
    const lang = read('admin/src/lang/contract-operations.ts')
    expect(lang).toContain('تسوية المبلغ الزائد')
    expect(lang).toContain('دفع العميل مبلغا زائدا')
  })
})
