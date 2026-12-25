import fs from 'fs'
import path from 'path'
import { depositCollectionState, isAgencyMidnight } from '../../admin/src/utils/bookingTruth'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Opfix25 B - deposit truth (gap 4)', () => {
  it('planned deposit with nothing held is not-collected, never settled/zero', () => {
    expect(depositCollectionState(1500, 0)).toBe('not-collected')
    expect(depositCollectionState(1500, 0, 'waived')).toBe('waived')
    expect(depositCollectionState(1500, 0, 'returned-outside-system')).toBe('returned-outside')
    expect(depositCollectionState(1500, 500)).toBe('partial')
    expect(depositCollectionState(1500, 1500)).toBe('held')
    expect(depositCollectionState(0, 0)).toBe('none')
    expect(depositCollectionState(undefined, 0)).toBe('none')
  })

  it('contract operations receives the planned amount and labels not-collected', () => {
    const ops = read('../admin/src/components/ContractOperations.tsx')
    expect(ops).toContain('plannedDepositAmount')
    expect(ops).toContain('depositCollectionState')
    expect(ops).toContain('DEPOSIT_NOT_COLLECTED')
    const update = read('../admin/src/pages/UpdateBooking.tsx')
    expect(update).toContain('plannedDepositAmount={booking.financialSnapshot?.depositAmount')
    expect(update).toContain('depositDispositionKind={booking.depositDisposition?.kind}')
    expect(update).toContain('MONEY_DEPOSIT_NOT_COLLECTED')
  })
})

describe('Opfix25 B - midnight planned times (gap 7)', () => {
  it('agency midnight is detected in Africa/Casablanca, real times are not', () => {
    expect(isAgencyMidnight('2026-12-25T00:00:00.000Z')).toBe(true)
    expect(isAgencyMidnight('2026-12-25T03:10:00.000Z')).toBe(false)
    expect(isAgencyMidnight(undefined)).toBe(false)
    expect(isAgencyMidnight('not-a-date')).toBe(false)
  })

  it('planned midnight renders date + time-to-confirm on list/dashboard/planning/detail', () => {
    expect(read('../admin/src/utils/format.ts')).toContain('formatPlannedDateTime')
    expect(read('../admin/src/components/BookingList.tsx')).toContain('formatPlannedDateTime')
    expect(read('../admin/src/pages/Dashboard.tsx')).toContain('TIME_TO_CONFIRM')
    expect(read('../admin/src/components/VehicleScheduler.tsx')).toContain('timeToConfirm')
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('formatPlannedDateTime')
    // Return-time required hint when the planned return is midnight.
    expect(read('../admin/src/pages/UpdateBooking.tsx')).toContain('RETURN_TIME_HINT')
    expect(read('../admin/src/pages/CreateBooking.tsx')).toContain('RETURN_TIME_HINT')
  })
})

describe('Opfix25 B - notifications wiring (gap 10)', () => {
  it('admin inbox reads the same Notification rows the reminder sends created', () => {
    const ctrl = read('src/controllers/notificationController.ts')
    expect(ctrl).toContain('notificationInboxUserIds')
    expect(ctrl).toContain('UserType.Supplier')
    // Bell counter counts the same inbox the page lists.
    expect(ctrl).toContain('countDocuments({ user: { $in: inboxIds }, isRead: false })')
    // Mark/delete act on the row owner, not only the admin caller.
    expect(ctrl).toContain('adjustOwnerCounters')
  })
})

describe('Opfix25 B - inspection labels (gap 9, partly)', () => {
  it('no duplicate Inspections/Charges headings, empty states name their section', () => {
    const ops = read('../admin/src/components/ContractOperations.tsx')
    expect(ops).not.toContain('>{strings.INSPECTIONS}<HelpIcon')
    expect(ops).not.toContain('>{strings.CHARGES}<HelpIcon')
    expect(ops).toContain('EMPTY_INSPECTIONS')
    expect(ops).toContain('EMPTY_CHARGES')
    expect(ops).not.toContain('strings.EMPTY}')
  })
})
