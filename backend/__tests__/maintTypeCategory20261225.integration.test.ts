import 'dotenv/config'
import { appRequest } from './appRequest'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as authHelper from '../src/utils/authHelper'
import * as env from '../src/config/env.config'
import { AgencyPermission, hasAgencyPermission } from '../src/utils/agencyAuthorization'
import User from '../src/models/User'
import AgencyMembership from '../src/models/AgencyMembership'
import MaintenanceCategory from '../src/models/MaintenanceCategory'
import MaintenanceExpense from '../src/models/MaintenanceExpense'

// 25 Dec 2026 (maint type/category merge) - one owner-managed list:
// system defaults seeded from the old type enum, legacy expenses
// backfilled type -> system category, custom categories in the same
// list, category-only expense writes, archived/system protections,
// and Owner/Manager-only category management.
const ids = {
  users: [] as mongoose.Types.ObjectId[],
  memberships: [] as mongoose.Types.ObjectId[],
  categories: [] as mongoose.Types.ObjectId[],
  expenses: [] as mongoose.Types.ObjectId[],
}
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
let supplier: any
let ownerToken: string
let managerToken: string
let accountantToken: string
let mechanicToken: string

const makeUser = async (label: string, type: bookcarsTypes.UserType) => {
  const row = await new User({
    email: `maintmerge-${label}-${suffix}@test.bookcars.ma`,
    fullName: `Maint Merge ${label}`,
    language: 'fr',
    type,
    active: true,
    verified: true,
    blacklisted: false,
    payLater: true,
  }).save()
  ids.users.push(row._id)
  return row
}
const makeStaff = async (label: string, role: bookcarsTypes.AgencyRole) => {
  const user = await makeUser(label, bookcarsTypes.UserType.Staff)
  const membership = await new AgencyMembership({
    supplier: supplier._id,
    user: user._id,
    role,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  }).save()
  ids.memberships.push(membership._id)
  return authHelper.encryptJWT({ id: user._id.toString() })
}

beforeAll(async () => {
  await databaseHelper.connect(env.DB_URI, false, false)
  supplier = await makeUser('owner', bookcarsTypes.UserType.Supplier)
  ownerToken = await authHelper.encryptJWT({ id: supplier._id.toString() })
  managerToken = await makeStaff('manager', bookcarsTypes.AgencyRole.Manager)
  accountantToken = await makeStaff('accountant', bookcarsTypes.AgencyRole.Accountant)
  mechanicToken = await makeStaff('mechanic', bookcarsTypes.AgencyRole.Mechanic)
})
afterAll(async () => {
  await MaintenanceExpense.deleteMany({ supplier: supplier._id })
  await MaintenanceCategory.deleteMany({ supplier: supplier._id })
  await AgencyMembership.deleteMany({ _id: { $in: ids.memberships } })
  await User.deleteMany({ _id: { $in: ids.users } })
  await databaseHelper.close()
})

const listCategories = async (token = ownerToken) => {
  const res = await appRequest(app).get('/api/maintenance-categories').set(env.X_ACCESS_TOKEN, token)
  expect(res.status).toBe(200)
  return res.body as any[]
}

describe('maint type/category merge', () => {
  it('seeds one system default per old type and backfills legacy expenses', async () => {
    const legacy = await new MaintenanceExpense({
      supplier: supplier._id,
      date: new Date(),
      type: bookcarsTypes.MaintenanceExpenseType.Oil,
      amount: 300,
      paidAmount: 0,
    }).save()
    ids.expenses.push(legacy._id)
    const rows = await listCategories()
    const system = rows.filter((row) => row.systemKey)
    expect(system).toHaveLength(Object.values(bookcarsTypes.MaintenanceExpenseType).length)
    expect(new Set(system.map((row) => row.systemKey)).size).toBe(system.length)
    const oil = system.find((row) => row.systemKey === 'oil')
    expect(oil.name).toBe('oil')
    const migrated = await MaintenanceExpense.findById(legacy._id).lean()
    expect(migrated?.category?.toString()).toBe(oil._id)
    expect(migrated?.type).toBe('oil')
    expect(migrated?.amount).toBe(300)
    // Idempotent: listing again seeds nothing twice.
    const again = await listCategories()
    expect(again.filter((row) => row.systemKey)).toHaveLength(system.length)
  })

  it('creates an expense from category alone and derives the legacy type', async () => {
    const rows = await listCategories()
    const tyres = rows.find((row) => row.systemKey === 'tyres')
    const res = await appRequest(app).post('/api/maintenance-expenses').set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ date: new Date().toISOString(), amount: 800, category: tyres._id })
    expect(res.status).toBe(201)
    expect(res.body.type).toBe('tyres')
    expect(res.body.category?._id).toBe(tyres._id)
    expect(res.body.category?.systemKey).toBe('tyres')
    ids.expenses.push(res.body._id)
  })

  it('custom category (Freins) lives in the same list; type mirror is other', async () => {
    const created = await appRequest(app).post('/api/maintenance-categories').set(env.X_ACCESS_TOKEN, managerToken)
      .send({ name: 'Freins' })
    expect(created.status).toBe(201)
    expect(created.body.systemKey).toBeUndefined()
    ids.categories.push(created.body._id)
    const expense = await appRequest(app).post('/api/maintenance-expenses').set(env.X_ACCESS_TOKEN, mechanicToken)
      .send({ date: new Date().toISOString(), amount: 450, category: created.body._id })
    expect(expense.status).toBe(201)
    expect(expense.body.type).toBe('other')
    expect(expense.body.category?.name).toBe('Freins')
    ids.expenses.push(expense.body._id)
  })

  it('legacy type-only payload maps to the system category', async () => {
    const res = await appRequest(app).post('/api/maintenance-expenses').set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ date: new Date().toISOString(), amount: 120, type: bookcarsTypes.MaintenanceExpenseType.Fuel })
    expect(res.status).toBe(201)
    expect(res.body.category?.systemKey).toBe('fuel')
    ids.expenses.push(res.body._id)
  })

  it('only Owner/Manager manage categories; staff still record bills', async () => {
    for (const token of [accountantToken, mechanicToken]) {
      const res = await appRequest(app).post('/api/maintenance-categories').set(env.X_ACCESS_TOKEN, token)
        .send({ name: 'Interdite' })
      expect(res.status).toBe(403)
    }
    const context = (role: bookcarsTypes.AgencyRole) => ({ supplierId: supplier._id.toString(), role })
    expect(hasAgencyPermission(context(bookcarsTypes.AgencyRole.Owner), AgencyPermission.ManageExpenseCategories)).toBe(true)
    expect(hasAgencyPermission(context(bookcarsTypes.AgencyRole.Manager), AgencyPermission.ManageExpenseCategories)).toBe(true)
    expect(hasAgencyPermission(context(bookcarsTypes.AgencyRole.Accountant), AgencyPermission.ManageExpenseCategories)).toBe(false)
    expect(hasAgencyPermission(context(bookcarsTypes.AgencyRole.Mechanic), AgencyPermission.ManageExpenseCategories)).toBe(false)
    expect(hasAgencyPermission(context(bookcarsTypes.AgencyRole.Mechanic), AgencyPermission.ManageExpenses)).toBe(true)
  })

  it('system defaults rename/archive but never delete; archived refuses new bills', async () => {
    const rows = await listCategories()
    const glass = rows.find((row) => row.systemKey === 'glass')
    const renamed = await appRequest(app).put(`/api/maintenance-categories/${glass._id}`).set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ name: 'Pare-brise', active: false })
    expect(renamed.status).toBe(200)
    expect(renamed.body.name).toBe('Pare-brise')
    expect(renamed.body.systemKey).toBe('glass')
    const deleted = await appRequest(app).delete(`/api/maintenance-categories/${glass._id}`).set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ reason: 'trying to delete a default' })
    expect(deleted.status).toBe(409)
    const bill = await appRequest(app).post('/api/maintenance-expenses').set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ date: new Date().toISOString(), amount: 900, category: glass._id })
    expect(bill.status).toBe(400)
    // Forged systemKey on create is refused.
    const forged = await appRequest(app).post('/api/maintenance-categories').set(env.X_ACCESS_TOKEN, ownerToken)
      .send({ name: 'Fausse', systemKey: 'oil' })
    expect(forged.status).toBe(400)
  })

  it('report groups by the one category list with systemKey', async () => {
    const report = await appRequest(app).get('/api/maintenance-expenses/report').set(env.X_ACCESS_TOKEN, ownerToken)
    expect(report.status).toBe(200)
    expect(report.body.byCategory).toEqual(expect.arrayContaining([
      expect.objectContaining({ systemKey: 'oil', total: 300 }),
      expect.objectContaining({ systemKey: 'tyres', total: 800 }),
      expect.objectContaining({ name: 'Freins', total: 450 }),
    ]))
    // No uncategorised bucket remains after migration.
    expect(report.body.byCategory.some((row: any) => row.category === null)).toBe(false)
  })
})
