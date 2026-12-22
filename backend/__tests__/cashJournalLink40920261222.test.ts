import * as bookcarsTypes from ':bookcars-types'
import { isPostedStatus } from '../src/utils/postedStatus'

// 22 Dec 2026: CashJournal Link tap 409'd twice. The journal's unlinked
// list uses postedStatusOr (Posted OR legacy missing/null status), but
// linkCashSession/linkBankSession required status === Posted exactly,
// so a legacy row listed as unlinked could never be linked.
describe('isPostedStatus (CashJournal link 409)', () => {
  it('accepts Posted', () => {
    expect(isPostedStatus(bookcarsTypes.RentalPaymentStatus.Posted)).toBe(true)
  })
  it('accepts legacy missing/null status (listed as unlinked)', () => {
    expect(isPostedStatus(undefined)).toBe(true)
    expect(isPostedStatus(null)).toBe(true)
    expect(isPostedStatus('')).toBe(true)
  })
  it('rejects pending and other non-posted statuses', () => {
    expect(isPostedStatus(bookcarsTypes.RentalPaymentStatus.Pending)).toBe(false)
    expect(isPostedStatus('reversed')).toBe(false)
  })
})
