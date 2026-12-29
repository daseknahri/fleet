import fs from 'node:fs'
import path from 'node:path'
import { localizeErrorMessage } from '../src/utils/errorLocalization'

// R19 overlap/queue - gap-hunt #4 (named conflict), #6 (denied route
// guard), #7 (single dashboard queue call), #8 (papercuts).
// Unit + source pins (no DB).
const LANGS = ['fr', 'ar', 'es'] as const
const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), '..', rel), 'utf8')

describe('R19 #4 overlap 409 names the conflicting booking', () => {
  const detail = {
    reference: 'GA-2027-0042',
    from: new Date('2027-01-02T10:00:00.000Z'),
    to: new Date('2027-01-05T10:00:00.000Z'),
  }

  it('error message carries reference + window, no client identity', async () => {
    // bookingReservationHelper pulls env.config, which refuses to load
    // without its vars; dummy-fill from the example shape first.
    for (const line of fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8').split(/\r?\n/)) {
      const m = /^([A-Z_0-9]+)=(.*)$/.exec(line)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '') || 'dummy'
    }
    const { BookingConflictError } = await import('../src/utils/bookingReservationHelper')
    const err = new BookingConflictError('abc123', detail)
    expect(err.message).toContain('reserved by booking GA-2027-0042')
    expect(err.message).toContain('2027-01-02T10:00:00.000Z')
    expect(err.message).toContain('2027-01-05T10:00:00.000Z')
    expect(err.conflictingBooking).toEqual(detail)
    // No-detail conflicts (maintenance/downtime/stopped) keep the
    // plain R16 message byte-identical.
    expect(new BookingConflictError().message)
      .toBe('The car is no longer available for the selected rental dates')
  })

  it('named message localizes fr/ar/es keeping reference + dates', async () => {
    const { BookingConflictError } = await import('../src/utils/bookingReservationHelper')
    const err = new BookingConflictError('abc123', detail)
    for (const lang of LANGS) {
      const out = localizeErrorMessage(err.message, 409, lang)
      expect(out.specific).toBe(true)
      expect(out.message).toContain('GA-2027-0042')
      expect(out.message).toContain('2027-01-02T10:00:00.000Z')
      expect(out.message).toContain('2027-01-05T10:00:00.000Z')
      expect(out.message).not.toContain('no longer available')
      expect(out.message).not.toContain('Choose other dates')
    }
    expect(localizeErrorMessage(err.message, 409, 'ar').message).toMatch(/[؀-ۿ]/)
  })

  it('restore OVERLAP message localizes keeping both references', () => {
    const raw = 'OVERLAP: Booking GA-2027-0007 conflicts with booking GA-2027-0042 from 2027-01-02T10:00:00.000Z to 2027-01-05T10:00:00.000Z for the selected dates.'
    for (const lang of LANGS) {
      const out = localizeErrorMessage(raw, 409, lang)
      expect(out.specific).toBe(true)
      expect(out.code).toBe('OVERLAP')
      expect(out.message).toContain('GA-2027-0007')
      expect(out.message).toContain('GA-2027-0042')
      expect(out.message).not.toContain('conflicts with booking')
    }
  })

  it('availability check selects and passes the conflicting detail', () => {
    const src = read('backend/src/utils/bookingReservationHelper.ts')
    expect(src).toContain("select('_id reference from to')")
    expect(src).toContain('conflictingBooking')
    const helper = read('admin/src/utils/helper.ts')
    expect(helper).toContain('CONFLICT_CAR_UNAVAILABLE_NAMED')
    const payments = read('admin/src/lang/payments.ts')
    expect(payments.match(/CONFLICT_CAR_UNAVAILABLE_NAMED/g)).toHaveLength(4)
  })
})

describe('R19 #6 denied direct-URL pages fetch never', () => {
  it('agents + caisse routes are permission-guarded before mount', () => {
    const app = read('admin/src/App.tsx')
    expect(app).toContain('AgencyPermission.ReadCash')
    expect(app).toContain('AgencyPermission.ReadAgents')
    expect(app).toContain('<PermissionGuard')
    const guard = read('admin/src/components/PermissionGuard.tsx')
    expect(guard).toContain('AccessDenied')
    expect(guard).toContain('agencyPermissions?.loaded')
    // Page children render only on the allowed / signed-out paths.
    expect(guard.match(/\{children\}/g)).toHaveLength(2)
  })

  it('denied branches inside the pages do not fire APIs', () => {
    const agents = read('admin/src/pages/Agents.tsx')
    expect(agents).not.toContain('<Layout strict onLoad={onLoad}>\n        <AccessDenied />')
    expect(agents).toContain('if (agentsDenied)')
    const cash = read('admin/src/pages/CashJournal.tsx')
    expect(cash).toContain('cashDenied || (currentUser.type === bookcarsTypes.UserType.Staff && !agencyPermissions?.loaded)')
  })

  it('counter premium-caution capped branch is pinned', () => {
    const create = read('admin/src/pages/CreateBooking.tsx')
    expect(create).toContain('data-testid="premium-caution-capped"')
    expect(create).toContain('strings.PREMIUM_CAUTION_CAPPED')
    expect(create).toContain('canOverlapException ? (')
  })
})

describe('R19 #7 dashboard single queue call', () => {
  it('onLoad once per user, staff deferred, in-flight dedupe', () => {
    const dash = read('admin/src/pages/Dashboard.tsx')
    expect(dash).toContain('onLoadStartedForRef')
    expect(dash).toContain('staffLoadDeferredRef')
    expect(dash).toContain('dashboardBookingsCache')
    expect(dash).toContain('getDashboardQueue(supplierIds)')
    // The aggregate is still the only queue fetch owner.
    expect(dash.match(/getDashboardQueue/g)).toHaveLength(1)
    const layout = read('admin/src/components/Layout.tsx')
    expect(layout).toContain('everLoaded')
  })
})

describe('R19 #8 papercuts', () => {
  it('no unconfirmed daily-price / franchise prefills', () => {
    const create = read('admin/src/pages/CreateCar.tsx')
    expect(create).not.toContain("dailyPrice: '300'")
    expect(create).not.toContain("franchiseAmount: '5000'")
    expect(create).toContain("dailyPrice: ''")
    const update = read('admin/src/pages/UpdateCar.tsx')
    expect(update).not.toContain("franchiseAmount: '5000'")
    expect(update).not.toContain(": '5000')")
    expect(update).not.toContain(": '2000')")
    expect(update).not.toContain(": '70')")
  })

  it('avatar messages match their action', () => {
    const src = read('backend/src/controllers/userController.ts')
    const updateAt = src.indexOf('export const updateAvatar')
    const deleteAt = src.indexOf('export const deleteAvatar')
    expect(src.slice(updateAt, deleteAt)).toContain('You cannot update this avatar')
    expect(src.slice(updateAt, deleteAt)).not.toContain('You cannot delete this avatar')
    expect(src.slice(deleteAt)).toContain('You cannot delete this avatar')
  })

  it('sticky jump label is not the bare operations label', () => {
    const update = read('admin/src/pages/UpdateBooking.tsx')
    expect(update).toContain('coStrings.STEP_HANDOVER_NEXT')
    expect(update).not.toContain('coStrings.HANDOVER\n')
  })
})
