/**
 * GA #9 slice 3 (1 Jan 2027) - cash-session location + queue/calendar
 * scope doors. Slice 2 enforced booking list/detail/create/update/
 * status + car list, but the dashboard queue, calendar and booking
 * picker still showed every branch, and cash had no branch at all:
 * branch-A staff saw branch-B queues and the shared drawer journal.
 * Pins: session scope semantics (legacy no-location drawer is OUT
 * for scoped staff, never a leak), open-session location resolution,
 * auto-link session picking (branch match, else legacy, never the
 * other branch), and wiring pins for every door touched.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import {
  bookingLocationScopeClause,
  sessionInLocationScope,
} from '../src/utils/agencyAuthorization'
import {
  pickOpenCashSession,
  resolveCashSessionLocation,
} from '../src/utils/cashSessionLocation'

const { AgencyRole } = bookcarsTypes
const src = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8')
const ctx = (role: bookcarsTypes.AgencyRole, extra: Record<string, unknown> = {}) => ({
  supplierId: 'agency-1',
  role,
  ...extra,
})
const scoped = ctx(AgencyRole.CounterAgent, { locationIds: ['loc-a'] })
const scopedTwo = ctx(AgencyRole.Manager, { locationIds: ['loc-a', 'loc-b'] })
const scopedObjectIds = ctx(AgencyRole.Manager, {
  locationIds: ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'],
})

describe('sessionInLocationScope', () => {
  test('unscoped and owner see every session incl. legacy (regression)', () => {
    expect(sessionInLocationScope(ctx(AgencyRole.Manager), 'loc-b')).toBe(true)
    expect(sessionInLocationScope(ctx(AgencyRole.Manager), null)).toBe(true)
    expect(sessionInLocationScope(ctx(AgencyRole.Owner, { locationIds: ['loc-a'] }), null)).toBe(true)
    expect(sessionInLocationScope(null, 'loc-b')).toBe(true)
  })

  test('scoped: own branch in, other branch and legacy drawer out', () => {
    expect(sessionInLocationScope(scoped, 'loc-a')).toBe(true)
    expect(sessionInLocationScope(scoped, 'loc-b')).toBe(false)
    // A pre-#9 agency-wide drawer mixes every branch's cash; scoped
    // staff must not read/close it. Owner closes legacy, branch
    // staff open their own branch session.
    expect(sessionInLocationScope(scoped, null)).toBe(false)
    expect(sessionInLocationScope(scoped, undefined)).toBe(false)
    expect(sessionInLocationScope(scoped, '')).toBe(false)
  })

  test('accepts populated objects and ObjectId-like values', () => {
    expect(sessionInLocationScope(scoped, { _id: 'loc-a' })).toBe(true)
    expect(sessionInLocationScope(scoped, { toString: () => 'loc-a' })).toBe(true)
    expect(sessionInLocationScope(scoped, { _id: { toString: () => 'loc-b' } })).toBe(false)
  })
})

describe('bookingLocationScopeClause', () => {
  test('unscoped returns null (queries byte-unchanged)', () => {
    expect(bookingLocationScopeClause(ctx(AgencyRole.Manager))).toBeNull()
    expect(bookingLocationScopeClause(ctx(AgencyRole.Owner, { locationIds: ['loc-a'] }))).toBeNull()
    expect(bookingLocationScopeClause(null)).toBeNull()
  })

  test('scoped returns pickup-or-dropoff clause over scope ids', () => {
    const clause = bookingLocationScopeClause(scopedObjectIds) as {
      $or: [{ pickupLocation: { $in: unknown[] } }, { dropOffLocation: { $in: unknown[] } }]
    }
    expect(clause.$or).toHaveLength(2)
    expect(clause.$or[0].pickupLocation.$in.map(String)).toEqual(['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'])
    expect(clause.$or[1].dropOffLocation.$in.map(String)).toEqual(['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'])
  })
})

describe('resolveCashSessionLocation (open door)', () => {
  test('scoped single-branch defaults to that branch', () => {
    expect(resolveCashSessionLocation(scoped)).toEqual({ locationId: 'loc-a' })
    expect(resolveCashSessionLocation(scoped, 'loc-a')).toEqual({ locationId: 'loc-a' })
  })

  test('scoped asking for another branch is refused', () => {
    expect(resolveCashSessionLocation(scoped, 'loc-b')).toEqual({ error: 'LOCATION_OUT_OF_SCOPE' })
  })

  test('scoped multi-branch must name the branch', () => {
    expect(resolveCashSessionLocation(scopedTwo)).toEqual({ error: 'LOCATION_REQUIRED' })
    expect(resolveCashSessionLocation(scopedTwo, 'loc-b')).toEqual({ locationId: 'loc-b' })
  })

  test('unscoped keeps legacy agency-wide session unless named', () => {
    expect(resolveCashSessionLocation(ctx(AgencyRole.Manager))).toEqual({})
    expect(resolveCashSessionLocation(ctx(AgencyRole.Owner), 'loc-b')).toEqual({ locationId: 'loc-b' })
    expect(resolveCashSessionLocation(null)).toEqual({})
  })
})

describe('pickOpenCashSession (auto-link preference)', () => {
  const a = { _id: 's-a', location: 'loc-a' }
  const b = { _id: 's-b', location: 'loc-b' }
  const legacy = { _id: 's-legacy', location: undefined }

  test('branch match wins over legacy', () => {
    expect(pickOpenCashSession([legacy, a, b], 'loc-b')).toBe(b)
  })

  test('no branch session falls back to legacy agency-wide drawer', () => {
    expect(pickOpenCashSession([legacy, a], 'loc-b')).toBe(legacy)
  })

  test('never lands in the other branch drawer', () => {
    expect(pickOpenCashSession([a], 'loc-b')).toBeUndefined()
    expect(pickOpenCashSession([a, b], 'loc-c')).toBeUndefined()
  })

  test('no preference: legacy, else the single open drawer, else ambiguous', () => {
    expect(pickOpenCashSession([a, legacy])).toBe(legacy)
    expect(pickOpenCashSession([a])).toBe(a)
    expect(pickOpenCashSession([a, b])).toBeUndefined()
    expect(pickOpenCashSession([])).toBeUndefined()
  })

  test('populated/ObjectId-like location values compare by string', () => {
    const pop = { _id: 's-p', location: { _id: { toString: () => 'loc-a' } } }
    expect(pickOpenCashSession([pop], 'loc-a')).toBe(pop)
  })
})

describe('wiring pins (doors actually enforce)', () => {
  const cash = src('src/controllers/cashController.ts')
  const sessionModel = src('src/models/CashSession.ts')
  const movementModel = src('src/models/CashMovement.ts')

  test('cash session + movement carry location; open index is per-branch', () => {
    expect(sessionModel).toContain("location: { type: Schema.Types.ObjectId, ref: 'Location', index: true }")
    expect(sessionModel).toContain('supplier: 1, account: 1, location: 1, status: 1')
    expect(movementModel).toContain("location: { type: Schema.Types.ObjectId, ref: 'Location', index: true }")
  })

  test('movement location is stamped from its session centrally', () => {
    expect(movementModel).toContain('cashSessionLocation')
  })

  test('cash doors filter sessions by branch scope', () => {
    expect(cash).toContain('sessionScopeFilter(req)')
    expect(cash).toContain('resolveRequestedCashLocation(req, supplierId')
    expect(cash).toContain('LOCATION_OUT_OF_SCOPE')
    expect(cash).toContain('sessionInLocationScope(req.agency')
  })

  test('journal unlinked list is confined to the session branch', () => {
    expect(cash).toContain('journalBranchBookingIds')
  })

  test('queue, calendar and picker apply the booking scope clause', () => {
    expect(src('src/controllers/dashboardQueueController.ts')).toContain('bookingLocationScopeClause(req.agency)')
    expect(src('src/controllers/calendarController.ts')).toContain('bookingLocationScopeClause(req.agency)')
    expect(src('src/controllers/bookingPickerController.ts')).toContain('bookingLocationScopeClause(req.agency)')
  })

  test('ledger auto-link picks the branch drawer, never the other branch', () => {
    expect(src('src/utils/ledger.ts')).toContain('findOpenCashSession({')
  })
})
