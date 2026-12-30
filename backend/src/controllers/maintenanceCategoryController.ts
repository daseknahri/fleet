import { sendCaughtError } from '../utils/httpError'
import mongoose from 'mongoose'
import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import { tForRequest } from '../utils/apiError'
import MaintenanceCategory from '../models/MaintenanceCategory'
import MaintenanceCategoryAudit from '../models/MaintenanceCategoryAudit'
import MaintenanceExpense from '../models/MaintenanceExpense'
import MaintenanceSchedule from '../models/MaintenanceSchedule'
import MaintenanceWorkOrder from '../models/MaintenanceWorkOrder'
import RecurringObligation from '../models/RecurringObligation'
import * as env from '../config/env.config'
import * as logger from '../utils/logger'
import { agencySupplierId, logAdminResourceAccess } from '../utils/agencyAuthorization'
import { backfillExpenseCategories } from '../utils/maintenanceCategories'
import * as bookcarsHelper from ':bookcars-helper'

/**
 * 25 Dec 2026 (maint type/category merge) - the ONE owner-managed
 * classification list. System defaults (systemKey = old expense
 * type) are seeded per agency on list, legacy uncategorised
 * expenses are backfilled type -> system category, and custom
 * categories (Freins, Vidange...) live in the same list.
 * Create/rename/archive/delete are Owner/Manager only
 * (ManageExpenseCategories route gate); system defaults can be
 * renamed or archived, never deleted. Same scope rules as the
 * expense controller: a supplier sees only its own categories; a
 * platform admin reads all (allowPlatformAdminAll) but writes only
 * inside an agency context. Names are unique per agency
 * (case-insensitive check + unique index backstop). Deleting a
 * custom category is refused while any expense or schedule
 * references it - archive it instead.
 */
// R15 (P2-3) — an admin agency selector is honoured: with a
// selector the scope is that agency only; without one (platform
// route or single-resource call) admin scope stays platform-wide
// and the resource access is audit-logged by the handler.
const getScope = (req: Request): Record<string, unknown> => {
  const selected = agencySupplierId(req)
  if (req.user?.type === bookcarsTypes.UserType.Admin) {
    return selected ? { supplier: selected } : {}
  }
  return { supplier: selected || '000000000000000000000000' }
}
// Maintenance categories list is platform-wide by design when no
// selector is named (allowPlatformAdminAll; middleware logs it).

const COLOR_RE = /^#[0-9a-fA-F]{6}$/

const normalize = (payload: bookcarsTypes.UpsertMaintenanceCategoryPayload) => {
  // R27 — strict JSON types: an object/array/number name used to be
  // String()-coerced and stored ("[object Object]", "R27,x", "12345"),
  // and active:'false' was !!-coerced to true.
  if (typeof payload.name !== 'string'
    || (payload.color !== null && payload.color !== undefined && typeof payload.color !== 'string')
    || (payload.active !== undefined && typeof payload.active !== 'boolean')
    || (payload.superCategory !== undefined
      && !Object.values(bookcarsTypes.CarExpenseSuperCategory).includes(payload.superCategory))
    || (payload.scope !== undefined && payload.scope !== null
      && !Object.values(bookcarsTypes.ExpenseScope).includes(payload.scope))) {
    return null
  }
  const name = payload.name.trim().replace(/\s+/g, ' ')
  // null = leave the colour unchanged (only name + active are ever cleared).
  const color = payload.color === null || payload.color === undefined ? undefined : payload.color.trim()
  const active = payload.active
  if (!name || name.length > 100 || (color !== undefined && !COLOR_RE.test(color))) {
    return null
  }
  return {
    name,
    ...(color !== undefined ? { color } : {}),
    ...(active !== undefined ? { active } : {}),
    ...(payload.superCategory !== undefined ? { superCategory: payload.superCategory } : {}),
    // null = both scopes again (stored as absent).
    ...(payload.scope !== undefined ? { scope: payload.scope || undefined } : {}),
  }
}

// Legacy/system rows may have no stored superCategory: derive it
// from systemKey (never the name) so every row reads grouped.
const present = (row: env.MaintenanceCategory) => {
  const obj = row.toObject ? row.toObject() : row
  return {
    ...obj,
    superCategory: bookcarsHelper.carExpenseSuperCategory({
      systemKey: obj.systemKey, categorySuperCategory: obj.superCategory,
    }),
  }
}

// Same folding as the admin duplicate guard (utils/maintenanceTypes):
// case/space-insensitive, Arabic ة/ه and ى/ي folded, so an API client
// cannot twin "GPS tracker" / "GPS  tracker" or صيانة / صيانه.
const foldTypeName = (name: string): string => name
  .trim()
  .toLocaleLowerCase()
  .replace(/\s+/g, ' ')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')

const duplicateName = async (supplierId: string, name: string, excludeId?: string) => {
  const wanted = foldTypeName(name)
  const rows = await MaintenanceCategory.find({
    supplier: new mongoose.Types.ObjectId(supplierId),
    ...(excludeId ? { _id: { $ne: new mongoose.Types.ObjectId(excludeId) } } : {}),
  }).select('name').lean()
  return rows.some((row) => foldTypeName(row.name || '') === wanted)
}

export const list = async (req: Request, res: Response) => {
  try {
    const filter: Record<string, unknown> = { ...getScope(req) }
    // E2E-B: an unknown active filter used to be silently ignored
    // (200 with every row) — refuse it like the finance lists do.
    if (req.query.active !== undefined && req.query.active !== 'true' && req.query.active !== 'false') {
      res.status(400).send('Invalid status filter')
      return
    }
    if (req.query.active === 'true') {
      filter.active = true
    }
    if (req.query.active === 'false') {
      filter.active = false
    }
    // Merge migration, lazy + idempotent: seed this agency's system
    // defaults and map its legacy uncategorised expenses onto them.
    // A platform-wide admin list (no selector) seeds nothing - there
    // is no single agency to seed.
    const scopedSupplier = agencySupplierId(req)
    if (scopedSupplier) {
      await backfillExpenseCategories(scopedSupplier)
    }
    const rows = await MaintenanceCategory.find(filter).sort({ name: 1 })
    res.json(rows.map(present))
  } catch (err) {
    logger.error('[maintenanceCategory.list]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const create = async (req: Request, res: Response) => {
  try {
    const user = req.user
    // systemKey is server-owned (seeded defaults only).
    if ((req.body as { systemKey?: unknown })?.systemKey !== undefined) {
      res.status(400).send('Invalid maintenance category')
      return
    }
    const payload = normalize(req.body as bookcarsTypes.UpsertMaintenanceCategoryPayload)
    const supplierId = agencySupplierId(req)
    if (!user || !payload || !supplierId) {
      res.status(400).send('Invalid maintenance category')
      return
    }
    if (await duplicateName(supplierId, payload.name)) {
      res.status(409).send('A category with this name already exists')
      return
    }
    const row = await MaintenanceCategory.create({ ...payload, superCategory: payload.superCategory ?? bookcarsTypes.CarExpenseSuperCategory.Others, active: payload.active ?? true, supplier: supplierId })
    res.status(201).json(present(row))
  } catch (err) {
    // E2E-B: concurrent create of the same name hits the unique
    // index — that is the same 409 as the pre-check, never a 500.
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).send('A category with this name already exists')
      return
    }
    logger.error('[maintenanceCategory.create]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const update = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance category')
      return
    }
    if ((req.body as { systemKey?: unknown })?.systemKey !== undefined) {
      res.status(400).send('Invalid maintenance category')
      return
    }
    const payload = normalize(req.body as bookcarsTypes.UpsertMaintenanceCategoryPayload)
    // GH-07 — a platform admin reached this category without a selector;
    // audit with the category's agency (the middleware deferred to this
    // controller because the path carries the category id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCategory = await MaintenanceCategory.findById(req.params.id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCategory?.supplier?.toString(), 'maintenance-category:update')
    }

    const row = await MaintenanceCategory.findOne({ _id: req.params.id, ...getScope(req) })
    if (!row || !payload) {
      res.status(row ? 400 : 404).send(row ? 'Invalid maintenance category' : 'Not found')
      return
    }
    // A system subcategory's supercategory is fixed by its key
    // (insurance is always Paper); owner subcategories may move.
    if (row.systemKey && payload.scope !== undefined) {
      res.status(400).send('SCOPE_FIXED: A default type keeps its car/agency scope. Add your own type instead.')
      return
    }
    if (row.systemKey && payload.superCategory !== undefined
      && payload.superCategory !== bookcarsHelper.carExpenseSuperCategory({ systemKey: row.systemKey })) {
      res.status(400).send('SUPER_CATEGORY_FIXED: A default type keeps its group (Paper, Credit or Others). Add your own type in the other group instead.')
      return
    }
    if (payload.name.toLowerCase() !== row.name.toLowerCase() && await duplicateName(row.supplier.toString(), payload.name, row._id.toString())) {
      res.status(409).send('A category with this name already exists')
      return
    }
    Object.assign(row, payload)
    await row.save()
    res.json(present(row))
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).send('A category with this name already exists')
      return
    }
    logger.error('[maintenanceCategory.update]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

export const remove = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance category')
      return
    }
    // GH-36 - mirror the expense remove() pattern (F7 / W3 M-7): a
    // hard delete requires a recorded reason (at least 3 characters)
    // and the audit row is written BEFORE the delete, so the trail
    // survives it (the category id is kept on the row).
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) {
      res.status(400).send('A reason is required to delete a category')
      return
    }
    // GH-07 — a platform admin reached this category without a selector;
    // audit with the category's agency (the middleware deferred to this
    // controller because the path carries the category id).
    if (req.user?.type === bookcarsTypes.UserType.Admin) {
      const targetCategory = await MaintenanceCategory.findById(req.params.id).select('supplier').lean()
      await logAdminResourceAccess(req, targetCategory?.supplier?.toString(), 'maintenance-category:delete')
    }

    const row = await MaintenanceCategory.findOne({ _id: req.params.id, ...getScope(req) })
    if (!row) {
      res.status(404).send('Not found')
      return
    }
    if (row.systemKey) {
      res.status(409).send('This is a default category. Archive it instead of deleting it.')
      return
    }
    // 26 Dec 2026 - the one list types bills, recurrent work and
    // recurrent payments alike, so every referencing door counts:
    // deleting GPS while a yearly obligation uses it would orphan
    // the type. Archive instead (history keeps its label).
    const [expenseCount, scheduleCount, workOrderCount, obligationCount] = await Promise.all([
      MaintenanceExpense.countDocuments({ category: row._id }),
      MaintenanceSchedule.countDocuments({ category: row._id }),
      MaintenanceWorkOrder.countDocuments({ category: row._id }),
      RecurringObligation.countDocuments({ category: row._id }),
    ])
    if (expenseCount + scheduleCount + workOrderCount + obligationCount > 0) {
      res.status(409).send(`Category is in use by ${expenseCount} expense(s), ${scheduleCount} schedule(s), ${workOrderCount} work order(s) and ${obligationCount} recurring payment(s). Deactivate it instead.`)
      return
    }
    await MaintenanceCategoryAudit.create({
      supplier: row.supplier,
      category: row._id,
      action: bookcarsTypes.MaintenanceExpenseAuditAction.Deleted,
      actor: req.user?._id ? new mongoose.Types.ObjectId(req.user._id) : undefined,
      reason,
    })
    await MaintenanceCategory.deleteOne({ _id: row._id })
    res.sendStatus(200)
  } catch (err) {
    logger.error('[maintenanceCategory.remove]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}

/**
 * GH-36 - the audit trail for one category. The category itself is
 * NOT required to exist: the trail survives a hard delete, and this
 * endpoint is how it is read afterwards. Scoped by supplier.
 */
export const listAudit = async (req: Request, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).send('Invalid maintenance category')
      return
    }
    const rows = await MaintenanceCategoryAudit.find({ category: req.params.id, ...getScope(req) })
      .sort({ createdAt: -1 })
      .populate('actor', 'fullName')
    res.json(rows)
  } catch (err) {
    logger.error('[maintenanceCategory.listAudit]', err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}