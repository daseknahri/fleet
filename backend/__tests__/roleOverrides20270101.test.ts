/**
 * GA #9 (1 Jan 2027) - per-user permission overrides + location scope.
 *
 * Gap: permissions were a hardcoded role->list map; one clerk needing
 * refund-decide meant promoting the whole role, and branch staff saw
 * every branch. Pins: grant adds exactly one permission, revoke beats
 * role and grant, owner is unaffected, escalation guards refuse
 * owner-equivalent grants and unknown strings, empty location scope =
 * all locations (no behaviour change for existing memberships).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import {
  AgencyPermission,
  NON_GRANTABLE_PERMISSIONS,
  effectivePermissions,
  hasAgencyPermission,
  isLocationInScope,
  validatePermissionOverrides,
} from '../src/utils/agencyAuthorization'

const { AgencyRole } = bookcarsTypes
const src = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8')
const ctx = (role: bookcarsTypes.AgencyRole, extra: Record<string, unknown> = {}) => ({
  supplierId: 'agency-1',
  role,
  ...extra,
})

describe('grant / revoke resolution', () => {
  test('grant adds exactly one permission; sibling without grant unchanged', () => {
    const clerk = ctx(AgencyRole.CounterAgent, {
      permissionOverrides: { grant: [AgencyPermission.DecideRefunds], revoke: [] },
    })
    expect(hasAgencyPermission(clerk, AgencyPermission.DecideRefunds)).toBe(true)
    expect(hasAgencyPermission(ctx(AgencyRole.CounterAgent), AgencyPermission.DecideRefunds)).toBe(false)
    // grant does not leak other manager powers
    expect(hasAgencyPermission(clerk, AgencyPermission.DeleteBookings)).toBe(false)
    expect(hasAgencyPermission(clerk, AgencyPermission.ManageCash)).toBe(false)
  })

  test('revoke beats role (manager minus money-confirm refused)', () => {
    const manager = ctx(AgencyRole.Manager, {
      permissionOverrides: { grant: [], revoke: [AgencyPermission.ManageCash] },
    })
    expect(hasAgencyPermission(manager, AgencyPermission.ManageCash)).toBe(false)
    expect(hasAgencyPermission(manager, AgencyPermission.ReadCash)).toBe(true)
  })

  test('revoke beats grant when both list the same permission', () => {
    const clerk = ctx(AgencyRole.CounterAgent, {
      permissionOverrides: {
        grant: [AgencyPermission.DecideRefunds],
        revoke: [AgencyPermission.DecideRefunds],
      },
    })
    expect(hasAgencyPermission(clerk, AgencyPermission.DecideRefunds)).toBe(false)
  })

  test('no overrides = role matrix unchanged (regression)', () => {
    for (const role of Object.values(AgencyRole)) {
      const plain = effectivePermissions(ctx(role))
      const empty = effectivePermissions(ctx(role, { permissionOverrides: { grant: [], revoke: [] } }))
      expect(empty).toEqual(plain)
    }
    expect(hasAgencyPermission(ctx(AgencyRole.ReadOnly), AgencyPermission.ManageBookings)).toBe(false)
    expect(hasAgencyPermission(null, AgencyPermission.ReadBookings)).toBe(false)
    expect(hasAgencyPermission(undefined, AgencyPermission.ReadBookings)).toBe(false)
  })

  test('owner unaffected by overrides on own membership (cannot lock out)', () => {
    const owner = ctx(AgencyRole.Owner, {
      permissionOverrides: { grant: [], revoke: Object.values(AgencyPermission) },
    })
    for (const permission of Object.values(AgencyPermission)) {
      expect(hasAgencyPermission(owner, permission)).toBe(true)
    }
  })

  test('unknown strings in stored overrides never grant anything', () => {
    const clerk = ctx(AgencyRole.CounterAgent, {
      permissionOverrides: { grant: ['manageTeam', 'owner', ''], revoke: ['nope'] },
    })
    expect(effectivePermissions(clerk)).toEqual(effectivePermissions(ctx(AgencyRole.CounterAgent)))
  })
})

describe('escalation guard (validatePermissionOverrides)', () => {
  test('valid grant/revoke accepted and deduped', () => {
    const result = validatePermissionOverrides({
      grant: [AgencyPermission.DecideRefunds, AgencyPermission.DecideRefunds],
      revoke: [AgencyPermission.RecordCash],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.grant).toEqual([AgencyPermission.DecideRefunds])
      expect(result.value.revoke).toEqual([AgencyPermission.RecordCash])
    }
  })

  test('unknown permission string refused', () => {
    expect(validatePermissionOverrides({ grant: ['manageTeam'], revoke: [] }).ok).toBe(false)
    expect(validatePermissionOverrides({ grant: [], revoke: ['everything'] }).ok).toBe(false)
    expect(validatePermissionOverrides({ grant: [42], revoke: [] }).ok).toBe(false)
    expect(validatePermissionOverrides('decideRefunds').ok).toBe(false)
    expect(validatePermissionOverrides(null).ok).toBe(false)
  })

  test('owner-equivalent permissions are not grantable', () => {
    expect(NON_GRANTABLE_PERMISSIONS.length).toBeGreaterThan(0)
    for (const permission of NON_GRANTABLE_PERMISSIONS) {
      expect(validatePermissionOverrides({ grant: [permission], revoke: [] }).ok).toBe(false)
      // revoking them is harmless and allowed
      expect(validatePermissionOverrides({ grant: [], revoke: [permission] }).ok).toBe(true)
    }
    // ManageAgencyProfile is owner-only in the matrix today
    expect(NON_GRANTABLE_PERMISSIONS).toContain(AgencyPermission.ManageAgencyProfile)
  })

  test('empty overrides valid (clearing exceptions)', () => {
    const result = validatePermissionOverrides({ grant: [], revoke: [] })
    expect(result.ok).toBe(true)
  })
})

describe('location scope', () => {
  const locA = '507f1f77bcf86cd799439011'
  const locB = '507f1f77bcf86cd799439012'

  test('empty scope = all locations (current behaviour)', () => {
    expect(isLocationInScope(ctx(AgencyRole.CounterAgent), locA)).toBe(true)
    expect(isLocationInScope(ctx(AgencyRole.CounterAgent, { locationIds: [] }), locB)).toBe(true)
  })

  test('scoped staff only inside their locations', () => {
    const scoped = ctx(AgencyRole.CounterAgent, { locationIds: [locA] })
    expect(isLocationInScope(scoped, locA)).toBe(true)
    expect(isLocationInScope(scoped, locB)).toBe(false)
    expect(isLocationInScope(scoped, undefined)).toBe(false)
    expect(isLocationInScope(scoped, null)).toBe(false)
  })

  test('owner never scoped out', () => {
    const owner = ctx(AgencyRole.Owner, { locationIds: [locA] })
    expect(isLocationInScope(owner, locB)).toBe(true)
  })
})

describe('wiring pins', () => {
  test('membership update stays owner-only at the route', () => {
    const routes = src('src/routes/agencyMembershipRoutes.ts')
    const updateLine = routes.split('\n').find((l) => l.includes('routeNames.update')) || ''
    expect(updateLine).toContain('requireAgencyOwner')
  })

  test('context builders carry overrides + location scope', () => {
    const auth = src('src/utils/agencyAuthorization.ts')
    expect(auth).toContain('permissionOverrides')
    expect(auth).toContain('locationIds')
    const jwt = src('src/middlewares/authJwt.ts')
    expect(jwt).toContain('permissionOverrides')
    expect(jwt).toContain('locationIds')
  })

  test('controller validates, refuses self-edit, audits override changes', () => {
    const controller = src('src/controllers/agencyMembershipController.ts')
    expect(controller).toContain('validatePermissionOverrides')
    expect(controller).toContain('MembershipAuditLog')
    expect(controller).toContain('effectivePermissions')
  })

  test('model stores overrides + locationIds', () => {
    const model = src('src/models/AgencyMembership.ts')
    expect(model).toContain('permissionOverrides')
    expect(model).toContain('locationIds')
  })
})
