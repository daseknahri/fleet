import fs from 'node:fs'
import path from 'node:path'
import {
  approvalCreatedNotification,
  approvalDecidedNotification,
  formatApprovalMoney,
  renderApprovalReasonText,
} from '../src/utils/approvalNotification'
import {
  NOTIFY_POOL_CONCURRENCY,
  notifyRecipients,
  runWithBoundedConcurrency,
} from '../src/utils/notifyPool'
import {
  bookingPickerLabel,
  pickerSearchActionForInputChange,
  refreshPickerRows,
} from '../../admin/src/components/bookingPickerSearch'

// R26 lane B (R25 residuals #2 + #5-mail):
//  #2 approval amounts were interpolated raw (10000.5, no grouping)
//     and LTR inserts (amount+currency, reference, /approbations,
//     operator note) sat un-isolated inside Arabic sentences; the
//     booking picker label had no dates/status and clear/reset
//     left stale filtered rows, typing cancelled the preselected
//     lookup.
//  #5 approval/staff/reminder/Stripe-dispute mail fan-outs awaited
//     recipients sequentially inside the domain request (dead SMTP
//     = ~30s x recipients). One bounded-concurrency pool now serves
//     all four; recipient sets and per-recipient pairing unchanged.
// Arabic wording is unchanged - formatting only (native check owed).

const ROOT = path.resolve(process.cwd(), '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const LRI = '\u2066'
const FSI = '\u2068'
const PDI = '\u2069'

describe('R26 approval amount formatting + bidi isolates', () => {
  const coded = {
    subjectType: 'booking-cancel',
    amount: 12000.5,
    currency: 'MAD',
    reason: 'Staff cancel prose',
    reasonCode: 'booking-cancel-refund',
    reasonParams: {
      reference: 'GA-2026-42', amount: 12000.5, currency: 'MAD', note: 'devis 123 checked',
    },
  }

  it('groups amounts per recipient locale in subject and body', () => {
    expect(approvalCreatedNotification(coded, 'en', 'MAD').subject)
      .toBe('Approval requested: Booking cancellation 12,000.50 MAD')
    expect(approvalCreatedNotification(coded, 'fr', 'MAD').subject)
      .toContain('12.000,50 MAD')
    expect(approvalCreatedNotification(coded, 'es', 'MAD').subject)
      .toContain('12.000,50 MAD')
    expect(approvalCreatedNotification(coded, 'en', 'MAD').body)
      .toContain('refund 12,000.50 MAD.')
    // No raw ungrouped amount survives in any locale.
    for (const lang of ['en', 'fr', 'ar', 'es']) {
      const text = approvalCreatedNotification(coded, lang, 'MAD')
      expect(`${text.subject} ${text.body}`).not.toContain('12000.5')
    }
  })

  it('isolates money, reference, path and note inside Arabic text only', () => {
    const ar = approvalCreatedNotification(coded, 'ar', 'MAD')
    expect(ar.subject).toContain(`${LRI}12.000,50 MAD${PDI}`)
    expect(ar.body).toContain(`${LRI}/approbations${PDI}`)
    expect(ar.body).toContain(`${FSI}GA-2026-42${PDI}`)
    expect(ar.body).toContain(`${FSI}devis 123 checked${PDI}`)
    expect(ar.openLabel).toContain(`${LRI}/approbations${PDI}`)
    // Other locales: grouped, but no invisible isolate characters.
    for (const lang of ['en', 'fr', 'es']) {
      const text = approvalCreatedNotification(coded, lang, 'MAD')
      expect(`${text.subject}${text.body}${text.openLabel}`).not.toContain(LRI)
      expect(`${text.subject}${text.body}${text.openLabel}`).not.toContain(FSI)
    }
  })

  it('decided notification formats and isolates the decider note', () => {
    const ar = approvalDecidedNotification({
      subjectType: 'invoice',
      amount: 10000.5,
      currency: 'MAD',
      decisionReasonCode: 'owner-self-approval',
      decisionReasonParams: { note: 'checked 42' },
    }, true, 'ar', 'MAD')
    expect(ar.subject).toContain(`${LRI}10.000,50 MAD${PDI}`)
    expect(ar.body).toContain(`${FSI}checked 42${PDI}`)
  })

  it('numeric reason params format as one money unit (top-up, literal MAD)', () => {
    const topUp = renderApprovalReasonText('fr', 'contract-charge', {
      chargeType: 'damage', amount: 15000, currency: 'MAD',
      topUpApprovedAmount: 10000, topUpApprovedCurrency: 'MAD',
      topUpShortfallAmount: 5000, topUpShortfallCurrency: 'MAD',
    }, 'prose')
    expect(topUp).toContain('15.000,00 MAD')
    expect(topUp).toContain('déjà approuvé 10.000,00 MAD')
    expect(topUp).toContain('manque 5.000,00 MAD')

    const reversal = renderApprovalReasonText('en', 'rental-reversal', {
      amount: 2500, currency: 'MAD', cumulative: 7500,
    }, 'prose')
    expect(reversal).toContain('Reversal of 2,500.00 MAD (cumulative refunds 7,500.00 MAD).')
  })

  it('fraction digits are currency-aware and bad currency falls back to 2dp', () => {
    expect(formatApprovalMoney('en', 12000.4, 'JPY')).toBe('12,000 JPY')
    expect(formatApprovalMoney('en', 1234.5, 'KWD')).toBe('1,234.500 KWD')
    expect(formatApprovalMoney('en', 1234.5, 'MADX')).toBe('1,234.50 MADX')
    expect(formatApprovalMoney('en', Number.NaN, 'MAD')).toBe('0.00 MAD')
  })
})

describe('R26 bounded-concurrency notify pool', () => {
  it('caps in-flight workers and starts the next as one finishes', async () => {
    const started: number[] = []
    const releases: Array<() => void> = []
    const items = Array.from({ length: 12 }, (_, i) => i)
    const done = runWithBoundedConcurrency(items, NOTIFY_POOL_CONCURRENCY, async (item) => {
      started.push(item)
      await new Promise<void>((resolve) => {
        releases[item] = resolve
      })
      return item * 2
    })
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    expect(started).toHaveLength(NOTIFY_POOL_CONCURRENCY)
    releases[0]()
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    expect(started).toHaveLength(NOTIFY_POOL_CONCURRENCY + 1)
    for (const release of releases) {
      release?.()
    }
    // Lanes keep pulling as slots free; release until all settle.
    for (let round = 0; round < 20 && started.length < items.length; round += 1) {
      await new Promise((resolve) => {
        setTimeout(resolve, 0)
      })
      for (const release of releases) {
        release?.()
      }
    }
    const results = await done
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : null)))
      .toEqual(items.map((i) => i * 2))
  })

  it('one recipient failure does not block the others; order preserved', async () => {
    const attempted: string[] = []
    const results = await notifyRecipients(['a', 'b', 'c', 'd'], async (recipient) => {
      attempted.push(recipient)
      if (recipient === 'b') {
        throw new Error('SMTP dead for b')
      }
    })
    expect(attempted.sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
  })

  it('empty fan-out is a no-op and the cap clamps to the item count', async () => {
    expect(await notifyRecipients([], async () => undefined)).toEqual([])
    let active = 0
    let maxActive = 0
    await runWithBoundedConcurrency([1, 2], 99, async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      active -= 1
    })
    expect(maxActive).toBe(2)
  })

  it('all four fan-outs ride the pool, recipient sets unchanged', () => {
    const producer = read('backend/src/utils/approvalProducer.ts')
    expect(producer).toContain('resolveOwnerManagerRecipients(approval.supplier.toString())')
    expect(producer).toContain('await notifyRecipients(recipients, async (recipient) => {')
    expect(producer).not.toContain('for (const recipient of recipients)')

    const staff = read('backend/src/utils/staffNotify.ts')
    expect(staff).toContain('agencyStaffRecipients(event.supplierId)')
    expect(staff).toContain('await notifyRecipients(recipients, async (recipient) => {')
    expect(staff).not.toContain('for (const recipient of recipients)')

    const reminder = read('backend/src/utils/reminderNotify.ts')
    expect(reminder).toContain('resolveReminderRecipients(supplierId)')
    expect(reminder).toContain('await notifyRecipients(recipients, async (recipient) => {')
    expect(reminder).not.toContain('for (const recipient of recipients)')

    const stripe = read('backend/src/controllers/stripeController.ts')
    expect(stripe).toContain('resolveOwnerManagerRecipients(booking.supplier.toString())')
    expect(stripe).toContain('await notifyRecipients(recipients, async (recipient) => {')
    expect(stripe).not.toContain('for (const recipient of recipients)')
  })
})

describe('R26 booking picker label + input-change edges', () => {
  const format = {
    statusLabel: 'Reserved',
    formatDate: (value: string | Date) => String(value).slice(0, 10),
  }
  const base = {
    _id: 'booking-1',
    reference: 'GA-1',
    car: { name: 'Dacia Logan', licensePlate: '12345-A-6' },
    driver: { fullName: 'Sara' },
    from: '2026-12-29T10:00:00.000Z',
    to: '2027-01-02T10:00:00.000Z',
    status: 'reserved',
  }

  it('label carries dates + status so same car/driver contracts differ', () => {
    const first = bookingPickerLabel(base, format)
    const second = bookingPickerLabel(
      { ...base, _id: 'booking-2', from: '2027-02-01T10:00:00.000Z', to: '2027-02-03T10:00:00.000Z' },
      { ...format, statusLabel: 'Paid' },
    )
    expect(first).toBe(
      `${LRI}GA-1${PDI} — Dacia Logan · ${LRI}12345-A-6${PDI} — Sara — `
      + `${LRI}2026-12-29 → 2027-01-02${PDI} — Reserved`,
    )
    expect(second).not.toBe(first)
    expect(second).toContain('2027-02-01 → 2027-02-03')
    expect(second).toContain('Paid')
  })

  it('missing dates/status/plate omit their segments, never blank-label', () => {
    expect(bookingPickerLabel({ _id: 'x12345678', driver: { fullName: 'Sara' } }))
      .toBe(`${LRI}12345678${PDI} — Sara`)
    expect(bookingPickerLabel(base, { formatDate: () => '' })).not.toContain('→')
  })

  it('clear/reset re-search the recent page only when rows are stale-filtered', () => {
    // Typed search in flight/done, then clear or blur-reset.
    expect(pickerSearchActionForInputChange('clear', '', 'label', 'GA-1')).toBe('')
    expect(pickerSearchActionForInputChange('reset', 'label', 'label', 'GA-1')).toBe('')
    // Already on the recent page (or never searched): no redundant call.
    expect(pickerSearchActionForInputChange('clear', '', '', '')).toBeNull()
    expect(pickerSearchActionForInputChange('reset', 'label', 'label', null)).toBeNull()
    // Typing searches; showing the selected label does not.
    expect(pickerSearchActionForInputChange('input', 'GA-2', 'label', '')).toBe('GA-2')
    expect(pickerSearchActionForInputChange('input', 'label', 'label', '')).toBeNull()
    expect(pickerSearchActionForInputChange('input', '', 'label', 'GA-1')).toBe('')
    // Selection/blur reasons never search.
    expect(pickerSearchActionForInputChange('selectOption', 'label', 'label', 'GA-1')).toBeNull()
    expect(pickerSearchActionForInputChange('blur', 'label', 'label', 'GA-1')).toBeNull()
  })

  it('searched rows refresh from a page reload, same set and order', () => {
    const rows = [{ _id: 'a', balance: 10 }, { _id: 'b', balance: 5 }]
    const fresh = [{ _id: 'b', balance: 0 }, { _id: 'c', balance: 7 }]
    expect(refreshPickerRows(rows, fresh)).toEqual([{ _id: 'a', balance: 10 }, { _id: 'b', balance: 0 }])
    expect(refreshPickerRows(rows, [{ _id: 'z', balance: 1 }])).toBe(rows)
  })

  it('component wires dates/status, clear/reset and the lookup sequence', () => {
    const ui = read('admin/src/components/BookingPickerAutocomplete.tsx')
    expect(ui).toContain('helper.getBookingStatus(booking.status)')
    expect(ui).toContain('formatDate: pickerDateLabel')
    expect(ui).toContain('pickerSearchActionForInputChange(')
    expect(ui).toContain("scheduleSearch(query, reason !== 'input')")
    expect(ui).toContain('lookupSeq')
    expect(ui).toContain('refreshPickerRows(prev, bookings)')
    // Typing and lookup no longer share one sequence.
    expect(ui).not.toContain('runSearch(value, true)')
  })
})
