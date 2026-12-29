import fs from 'fs'
import path from 'path'
import * as adminForm from '../../admin/src/utils/formValidation'
import * as frontendForm from '../../frontend/src/utils/formValidation'
import { shouldEndSessionOn401 } from '../../admin/src/utils/sessionExpiry'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('Harden 26 Dec 2026 - odometer / interval caps', () => {
  it('isOdometerValue refuses exponent, hex, negative and over-ceiling readings', () => {
    for (const bad of ['1e6', '0x10', '-1', '10000000', 'abc', '12,5']) {
      expect(adminForm.isOdometerValue(bad)).toBe(false)
    }
    expect(adminForm.isOdometerValue('')).toBe(false)
    expect(adminForm.isOdometerValue('', true)).toBe(true)
    expect(adminForm.isOdometerValue('0')).toBe(true)
    expect(adminForm.isOdometerValue('9999999')).toBe(true)
    expect(adminForm.isOdometerValue(' 120000 ')).toBe(true)
  })

  it('isIntervalValue requires a whole number within the cap', () => {
    expect(adminForm.isIntervalValue('30', 3650)).toBe(true)
    expect(adminForm.isIntervalValue('0', 3650)).toBe(false)
    expect(adminForm.isIntervalValue('1.5', 3650)).toBe(false)
    expect(adminForm.isIntervalValue('3651', 3650)).toBe(false)
    expect(adminForm.isIntervalValue('1000000', 1_000_000)).toBe(true)
    expect(adminForm.isIntervalValue('1000001', 1_000_000)).toBe(false)
    expect(adminForm.isIntervalValue('', 3650)).toBe(false)
  })

  it('admin and frontend formValidation copies stay identical', () => {
    expect(read('../admin/src/utils/formValidation.ts')).toBe(read('../frontend/src/utils/formValidation.ts'))
    expect(frontendForm.isOdometerValue('1e6')).toBe(adminForm.isOdometerValue('1e6'))
  })
})

describe('Harden 26 Dec 2026 - session expiry predicate', () => {
  it('ends the session only on a 401 with a stored user outside the sign-in flow', () => {
    expect(shouldEndSessionOn401(401, '/api/cars', '/maintenance', true)).toBe(true)
    expect(shouldEndSessionOn401(403, '/api/cars', '/maintenance', true)).toBe(false)
    expect(shouldEndSessionOn401(500, '/api/cars', '/maintenance', true)).toBe(false)
    expect(shouldEndSessionOn401(undefined, '/api/cars', '/maintenance', true)).toBe(false)
    expect(shouldEndSessionOn401(401, '/api/cars', '/maintenance', false)).toBe(false)
    expect(shouldEndSessionOn401(401, '/api/sign-in', '/sign-in', true)).toBe(false)
    expect(shouldEndSessionOn401(401, '/api/validate-access-token', '/', true)).toBe(false)
    expect(shouldEndSessionOn401(401, '/api/sign-out', '/car', true)).toBe(false)
  })

  it('axios interceptor wires the predicate and clears the stored user once', () => {
    const src = read('../admin/src/services/axiosInstance.ts')
    expect(src).toContain('shouldEndSessionOn401')
    expect(src).toContain("localStorage.removeItem('bc-be-user')")
    expect(src).toContain("window.location.assign('/sign-in')")
  })
})

describe('Harden 26 Dec 2026 - validate-name P1 (empty languages blocked creation)', () => {
  it.each([
    ['../admin/src/pages/CreateCountry.tsx'],
    ['../admin/src/pages/CreateLocation.tsx'],
    ['../admin/src/pages/UpdateCountry.tsx'],
    ['../admin/src/pages/UpdateLocation.tsx'],
  ])('%s skips blank names and maps a validate 400 to a field error', (rel) => {
    const src = read(rel)
    expect(src).toContain('name.name.trim()')
    expect(src).toMatch(/status === 400|status !== 400/)
  })

  it('UpdateCountry keeps at least one name', () => {
    expect(read('../admin/src/pages/UpdateCountry.tsx')).toContain('data.names.some')
  })
})

describe('Harden 26 Dec 2026 - QuickCreate guards and one category list', () => {
  const src = read('../admin/src/components/QuickCreate.tsx')

  it('expense / agent / invite use the shared form guards', () => {
    // QuickCreate expense is a door to the one expense wizard now;
    // the wizard carries the shared money guard.
    expect(src).toContain("navigate('/maintenance?add=expense')")
    const wizard = read('../admin/src/components/AddExpenseWizard.tsx')
    expect(wizard).toContain('isMoneyValue(amount)')
    expect(src).toContain('isCommissionValueValid(agentMode, agentValue)')
    expect(src).toContain('teamMemberFormValid(')
    expect(src).not.toContain('commissionValue: Number(agentValue)')
  })

  it('expense wizard picks from the one category list, scoped by kind', () => {
    const wizard = read('../admin/src/components/AddExpenseWizard.tsx')
    expect(wizard).toContain('MaintenanceCategoryService.list()')
    expect(wizard).toContain('categoryInScopeKind(row, scope, kind)')
    expect(wizard).toContain('category: categoryId || null')
  })

  it('quick booking carries the midnight confirm switch and payload flag', () => {
    expect(src).toContain('plannedTimesUnconfirmed(bookingFrom, bookingTo)')
    expect(src).toContain('confirmMidnightTimes: true')
    expect(src).toContain('blStrings.MIDNIGHT_CONFIRM')
  })
})

describe('Harden 26 Dec 2026 - archived category closes every door', () => {
  it('legacy type path refuses an archived system category unless it is current', () => {
    const src = read('src/utils/maintenanceCategories.ts')
    expect(src).toContain('!systemRow.active')
    expect(src).toContain('currentCategoryId')
  })

  it('refusal message names the archived / wrong-agency case', () => {
    expect(read('src/controllers/maintenanceExpenseController.ts')).toContain('CATEGORY_NOT_AVAILABLE')
  })
})

describe('Harden 26 Dec 2026 - bounded reminders delivery log', () => {
  it('Reminders loads the latest 50 with an exact total, push count from total', () => {
    const src = read('../admin/src/pages/Reminders.tsx')
    expect(src).toContain('listPaged(')
    expect(src).toContain('size: 50')
    expect(src).toContain('setPushFailedCount(failedPush.total)')
    expect(src).not.toContain('NotificationDeliveryService.list(')
  })
})

describe('Harden 26 Dec 2026 - maintenance numeric caps', () => {
  it('Maintenance refuses exponent / huge odometer, interval and payment values', () => {
    const src = read('../admin/src/pages/Maintenance.tsx')
    expect(src).toContain('isOdometerValue(form.mileage, true)')
    expect(src).toContain('isIntervalValue(scheduleForm.intervalDays, 3650)')
    expect(src).toContain('isIntervalValue(scheduleForm.intervalKm, 1_000_000)')
    expect(src).toContain('isOdometerValue(completeForm.odometerKm, true)')
    expect(src).toContain('isMoneyValue(paymentForm.amount)')
  })

  it('CarForm money fields carry the 10M ceiling', () => {
    const src = read('../admin/src/models/CarForm.ts')
    expect(src).toContain('MAX_CAR_MONEY = 10_000_000')
    expect(src).toContain('moneyField(val, true)')
  })
})
