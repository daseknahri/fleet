/**
 * R5 roles (gap-hunt #7, 29 Dec 2026) — role matrix pins.
 *
 * Live walk on base 2d3b1c5a proved: ReadOnly read the payment
 * ledger + CSV, cash sessions, agent balances and cautions;
 * Mechanic created a 50,000 expense, created/deleted a recurrent
 * agency obligation and passed the expense-delete guard; Counter
 * could view fines but not record the paper avis (403).
 * These pins hold the safest fixes server-side.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as bookcarsTypes from ':bookcars-types'
import {
  AgencyPermission,
  MECHANIC_EXPENSE_CAP,
  hasAgencyPermission,
  isMechanicContext,
  mechanicExpenseCapExceeded,
  rolePermissions,
} from '../src/utils/agencyAuthorization'

const ctx = (role: bookcarsTypes.AgencyRole) => ({ supplierId: 'agency-1', role })
const { AgencyRole } = bookcarsTypes
const src = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('ReadOnly money scope (safest: aggregates + documents, no granular trail)', () => {
  test('no payment ledger, cash journal or agent balances', () => {
    for (const permission of [
      AgencyPermission.ReadPayments,
      AgencyPermission.ReadCash,
      AgencyPermission.ReadAgents,
      AgencyPermission.RecordPayments,
      AgencyPermission.RecordCash,
      AgencyPermission.ManageCash,
      AgencyPermission.ManageAgents,
    ]) {
      expect(hasAgencyPermission(ctx(AgencyRole.ReadOnly), permission)).toBe(false)
    }
  })

  test('keeps aggregate reports and money documents for the auditor', () => {
    for (const permission of [
      AgencyPermission.ReadReports,
      AgencyPermission.ReadInvoices,
      AgencyPermission.ReadExpenses,
      AgencyPermission.ReadBookings,
      AgencyPermission.ReadFleet,
      AgencyPermission.ReadClients,
    ]) {
      expect(hasAgencyPermission(ctx(AgencyRole.ReadOnly), permission)).toBe(true)
    }
  })

  test('ledger CSV export needs ReadReports AND ReadPayments (readonly + counter out)', () => {
    const routes = src('src/routes/rentalPaymentRoutes.ts')
    const line = routes.split('\n').find((l) => l.includes('routeNames.exportCsv')) || ''
    expect(line).toContain('ReadReports')
    expect(line).toContain('ReadPayments')
  })

  test('still changes nothing', () => {
    for (const permission of Object.values(AgencyPermission)) {
      if (permission.startsWith('manage') || permission.startsWith('record')
        || permission.startsWith('decide') || permission === AgencyPermission.DeleteBookings) {
        expect(hasAgencyPermission(ctx(AgencyRole.ReadOnly), permission)).toBe(false)
      }
    }
  })
})

describe('Mechanic expense cap', () => {
  test('cap boundary: at cap passes, above cap refused, other roles uncapped', () => {
    expect(MECHANIC_EXPENSE_CAP).toBe(2000)
    expect(mechanicExpenseCapExceeded(ctx(AgencyRole.Mechanic), 120)).toBe(false)
    expect(mechanicExpenseCapExceeded(ctx(AgencyRole.Mechanic), MECHANIC_EXPENSE_CAP)).toBe(false)
    expect(mechanicExpenseCapExceeded(ctx(AgencyRole.Mechanic), MECHANIC_EXPENSE_CAP + 0.01)).toBe(true)
    expect(mechanicExpenseCapExceeded(ctx(AgencyRole.Mechanic), 50000)).toBe(true)
    for (const role of [AgencyRole.Owner, AgencyRole.Manager, AgencyRole.Accountant]) {
      expect(mechanicExpenseCapExceeded(ctx(role), 50000)).toBe(false)
    }
    expect(mechanicExpenseCapExceeded(null, 50000)).toBe(false)
    expect(mechanicExpenseCapExceeded(ctx(AgencyRole.Mechanic), Number.NaN)).toBe(false)
  })

  test('mechanic context helper', () => {
    expect(isMechanicContext(ctx(AgencyRole.Mechanic))).toBe(true)
    expect(isMechanicContext(ctx(AgencyRole.Manager))).toBe(false)
    expect(isMechanicContext(null)).toBe(false)
    expect(isMechanicContext(undefined)).toBe(false)
  })

  test('expense controller enforces cap on create/update/payment and forbids delete/link', () => {
    const controller = src('src/controllers/maintenanceExpenseController.ts')
    expect(controller.match(/EXPENSE_MECHANIC_CAP/g)?.length).toBeGreaterThanOrEqual(3)
    expect(controller).toContain('EXPENSE_DELETE_FORBIDDEN')
    expect(controller.match(/EXPENSE_LINK_FORBIDDEN/g)?.length).toBe(2)
  })

  test('recurrent setups and expense import need ReadReports too (mechanic out)', () => {
    const recurring = src('src/routes/recurringObligationRoutes.ts')
    for (const route of ['routeNames.create', 'routeNames.update', 'routeNames.delete', 'routeNames.list']) {
      const line = recurring.split('\n').find((l) => l.includes(route) && l.includes('routes.'))
      expect(line).toContain('ReadReports')
    }
    expect(hasAgencyPermission(ctx(AgencyRole.Mechanic), AgencyPermission.ReadReports)).toBe(false)
    expect(hasAgencyPermission(ctx(AgencyRole.Accountant), AgencyPermission.ReadReports)).toBe(true)
    const imports = src('src/routes/importRoutes.ts')
    expect(imports).toContain("req.params.entity === 'expenses'")
    expect(imports).toContain('AgencyPermission.ReadReports')
  })
})

describe('Counter fines: record the avis, never decide the money', () => {
  test('RecordFines granted to counter/manager/accountant/owner only', () => {
    for (const role of [AgencyRole.Owner, AgencyRole.Manager, AgencyRole.Accountant, AgencyRole.CounterAgent]) {
      expect(rolePermissions[role]).toContain(AgencyPermission.RecordFines)
    }
    for (const role of [AgencyRole.Mechanic, AgencyRole.ReadOnly]) {
      expect(rolePermissions[role]).not.toContain(AgencyPermission.RecordFines)
    }
  })

  test('counter still cannot manage invoices (designate/recharge/paid/dismiss)', () => {
    expect(hasAgencyPermission(ctx(AgencyRole.CounterAgent), AgencyPermission.ManageInvoices)).toBe(false)
    expect(hasAgencyPermission(ctx(AgencyRole.CounterAgent), AgencyPermission.ReadInvoices)).toBe(true)
  })

  test('fine routes: create/attach RecordFines, money actions ManageInvoices', () => {
    const routes = src('src/routes/fineRoutes.ts')
    const lineFor = (name: string) => routes.split('\n').find((l) => l.includes(`routeNames.${name}`)) || ''
    expect(lineFor('create')).toContain('RecordFines')
    expect(lineFor('attach')).toContain('RecordFines')
    for (const name of ['recharge', 'paid', 'dismiss', 'designate']) {
      expect(lineFor(name)).toContain('ManageInvoices')
    }
    const controller = src('src/controllers/fineController.ts')
    expect(controller).toContain('AgencyRole.CounterAgent')
    expect(controller).toContain('forced to 0 for counter-created')
  })
})

describe('full matrix sanity (no role gains a write it did not have, except counter fines)', () => {
  test('mechanic surface unchanged apart from caps', () => {
    expect(rolePermissions[AgencyRole.Mechanic]).toEqual(expect.arrayContaining([
      AgencyPermission.ManageExpenses,
      AgencyPermission.RecordInspections,
      AgencyPermission.ReadFleet,
    ]))
    expect(hasAgencyPermission(ctx(AgencyRole.Mechanic), AgencyPermission.ReadInvoices)).toBe(false)
    expect(hasAgencyPermission(ctx(AgencyRole.Mechanic), AgencyPermission.ReadPayments)).toBe(false)
  })

  test('owner holds every permission including RecordFines', () => {
    for (const permission of Object.values(AgencyPermission)) {
      expect(hasAgencyPermission(ctx(AgencyRole.Owner), permission)).toBe(true)
    }
  })
})
