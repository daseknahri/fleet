/**
 * GA #9 slice 2 (1 Jan 2027) - location-scope query enforcement.
 * Slice 1 stored locationIds and showed badges; nothing enforced it,
 * so branch-A staff still listed/opened/created branch-B bookings.
 * Pins: scope helper semantics (owner/empty = unscoped, regression),
 * booking visibility = pickup OR drop-off in scope (one-way returns
 * stay visible to the receiving branch), and wiring pins for the
 * list/detail/create/update/status/car-list doors.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import {
  bookingInLocationScope,
  isLocationInScope,
  locationScope,
} from '../src/utils/agencyAuthorization'

const { AgencyRole } = bookcarsTypes
const src = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8')
const ctx = (role: bookcarsTypes.AgencyRole, extra: Record<string, unknown> = {}) => ({
  supplierId: 'agency-1',
  role,
  ...extra,
})
const scoped = ctx(AgencyRole.CounterAgent, { locationIds: ['loc-a'] })

describe('locationScope', () => {
  test('owner and empty/absent scope are unscoped (regression)', () => {
    expect(locationScope(ctx(AgencyRole.Owner, { locationIds: ['loc-a'] }))).toBeNull()
    expect(locationScope(ctx(AgencyRole.Manager, { locationIds: [] }))).toBeNull()
    expect(locationScope(ctx(AgencyRole.Manager))).toBeNull()
    expect(locationScope(null)).toBeNull()
    expect(locationScope(undefined)).toBeNull()
  })

  test('scoped staff returns exactly their branches (copy, not alias)', () => {
    const ids = ['loc-a', 'loc-b']
    const scope = locationScope(ctx(AgencyRole.CounterAgent, { locationIds: ids }))
    expect(scope).toEqual(['loc-a', 'loc-b'])
    scope!.push('loc-c')
    expect(ids).toEqual(['loc-a', 'loc-b'])
  })
})

describe('bookingInLocationScope', () => {
  test('unscoped contexts see every booking', () => {
    expect(bookingInLocationScope(ctx(AgencyRole.Manager), 'loc-b', 'loc-c')).toBe(true)
    expect(bookingInLocationScope(ctx(AgencyRole.Owner, { locationIds: ['loc-a'] }), 'loc-b', 'loc-c')).toBe(true)
    expect(bookingInLocationScope(null, 'loc-b', 'loc-c')).toBe(true)
  })

  test('scoped: pickup in scope visible, both out hidden', () => {
    expect(bookingInLocationScope(scoped, 'loc-a', 'loc-b')).toBe(true)
    expect(bookingInLocationScope(scoped, 'loc-b', 'loc-c')).toBe(false)
  })

  test('scoped: one-way return into my branch stays visible', () => {
    expect(bookingInLocationScope(scoped, 'loc-b', 'loc-a')).toBe(true)
  })

  test('scoped: missing locations are out of scope, never a leak', () => {
    expect(bookingInLocationScope(scoped, null, undefined)).toBe(false)
    expect(bookingInLocationScope(scoped, '', '')).toBe(false)
  })

  test('accepts populated objects and ObjectId-like values', () => {
    expect(bookingInLocationScope(scoped, { _id: 'loc-a' }, { _id: 'loc-b' })).toBe(true)
    expect(bookingInLocationScope(scoped, { toString: () => 'loc-a' }, null)).toBe(true)
    expect(bookingInLocationScope(scoped, { _id: { toString: () => 'loc-b' } }, null)).toBe(false)
  })

  test('create door uses pickup-only rule via isLocationInScope', () => {
    expect(isLocationInScope(scoped, 'loc-a')).toBe(true)
    expect(isLocationInScope(scoped, 'loc-b')).toBe(false)
  })
})

describe('wiring pins (doors actually enforce)', () => {
  const booking = src('src/controllers/bookingController.ts')
  const car = src('src/controllers/carController.ts')

  test('booking list filters pre-match and joined match by scope', () => {
    expect(booking).toContain('locationScope(req.agency)')
    expect(booking).toContain("'pickupLocation._id': { $in: scopeIds }")
    expect(booking).toContain('preMatchClauses.push({ $or: [{ pickupLocation: { $in: scopeIds } }, { dropOffLocation: { $in: scopeIds } }] })')
  })

  test('booking detail answers 404 out of scope (no existence leak)', () => {
    expect(booking).toContain('bookingInLocationScope(staffContext, booking.pickupLocation, booking.dropOffLocation)')
  })

  test('create refuses pickup outside scope', () => {
    expect(booking).toContain('LOCATION_OUT_OF_SCOPE')
    expect(booking).toContain('isLocationInScope(req.agency, pickupLocationId)')
  })

  test('update and bulk status refuse out-of-scope bookings', () => {
    expect(booking).toContain('bookingInLocationScope(req.agency, booking.pickupLocation, booking.dropOffLocation)')
    expect(booking).toContain('bookings.some((booking) => !bookingInLocationScope(req.agency, booking.pickupLocation, booking.dropOffLocation))')
  })

  test('car list filters to cars serving scoped branches', () => {
    expect(car).toContain('locationScope(req.agency)')
    expect(car).toContain('locations: { $in: scopeIds }')
  })
})
