import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import MaintenanceCategory from '../models/MaintenanceCategory'
import MaintenanceExpense from '../models/MaintenanceExpense'

/**
 * 25 Dec 2026 (maint type/category merge) - ONE owner-managed list.
 *
 * The expense form used to ask twice for the same thing: a fixed
 * "type" dropdown (MaintenanceExpenseType) AND an agency "category"
 * (Freins, Vidange...). Now the category list is the only
 * classification the operator sees:
 *
 * - System defaults: one category per old type, seeded lazily per
 *   agency with systemKey = the type and name = the key (the UI
 *   renders the localised label until the owner renames the row).
 * - Custom categories: owner/Manager-created, no systemKey.
 * - Expense.type stays as a derived legacy mirror (systemKey, or
 *   'other' / the supplied type for a custom category) so reports
 *   grouped by type, cash-flow outs, financing and the paper
 *   duplicate warning keep working unchanged.
 * - Migration is lazy and idempotent: seeding + backfilling
 *   uncategorised expenses (type -> its system category) runs when
 *   an agency lists categories or opens the report, and every
 *   expense write resolves its category. No row is rewritten twice
 *   and no amount/date/car field is touched.
 */

export const SYSTEM_CATEGORY_KEYS: readonly bookcarsTypes.MaintenanceExpenseType[] =
  Object.values(bookcarsTypes.MaintenanceExpenseType)

/** Seed the system defaults for one agency (idempotent upserts). */
export const ensureSystemCategories = async (supplierId: string) => {
  if (!mongoose.isValidObjectId(supplierId)) {
    return []
  }
  const supplier = new mongoose.Types.ObjectId(supplierId)
  await MaintenanceCategory.bulkWrite(
    SYSTEM_CATEGORY_KEYS.map((systemKey) => ({
      updateOne: {
        filter: { supplier, systemKey },
        update: {
          $setOnInsert: { supplier, systemKey, name: systemKey, active: true },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  ).catch((err: { code?: number }) => {
    // A concurrent seed (or a custom category already named exactly
    // like a key, e.g. "oil") can trip a unique index; the rows that
    // landed are still the defaults, and the next call retries the
    // rest. Anything else is a real failure.
    if (err?.code !== 11000) {
      throw err
    }
  })
  return MaintenanceCategory.find({ supplier, systemKey: { $exists: true } })
}

/**
 * Migration mapping type -> category for legacy expenses that have
 * no category yet. Only the category field is set; totals, filters
 * by type and payment state are untouched.
 */
export const backfillExpenseCategories = async (supplierId: string): Promise<number> => {
  const systemRows = await ensureSystemCategories(supplierId)
  const supplier = new mongoose.Types.ObjectId(supplierId)
  let moved = 0
  for (const row of systemRows) {
    if (!row.systemKey) {
      continue
    }
    const result = await MaintenanceExpense.updateMany(
      {
        supplier,
        type: row.systemKey,
        $or: [{ category: null }, { category: { $exists: false } }],
      },
      { $set: { category: row._id } },
    )
    moved += result.modifiedCount || 0
  }
  return moved
}

export interface ResolvedClassification {
  categoryId: string
  type: bookcarsTypes.MaintenanceExpenseType
}

/**
 * Resolve the one classification for an expense write.
 *
 * - categoryId sent: it must belong to the agency; an archived
 *   category is refused unless it is the expense's current one
 *   (editing an old bill must not force a reclassification).
 *   type = its systemKey, else the supplied type, else 'other'.
 * - no categoryId but a type (legacy client / QuickCreate /
 *   schedule-complete): map to that type's system category. An
 *   archived system category is refused for a new assignment
 *   (harden 26 Dec 2026: archiving must close every door, not
 *   only the categoryId one), unless it is the expense's current
 *   category (editing an old bill).
 * - neither: the Other system category (never uncategorised).
 *
 * Returns null when the category does not belong to the agency or
 * is archived for a new assignment.
 */
export const resolveExpenseClassification = async (input: {
  supplierId: string
  categoryId?: string | null
  type?: bookcarsTypes.MaintenanceExpenseType
  currentCategoryId?: string | null
}): Promise<ResolvedClassification | null> => {
  const { supplierId, categoryId, type, currentCategoryId } = input
  if (categoryId) {
    const category = await MaintenanceCategory.findOne({
      _id: categoryId,
      supplier: supplierId,
    })
    if (!category) {
      return null
    }
    if (!category.active && category._id.toString() !== (currentCategoryId || '')) {
      return null
    }
    return {
      categoryId: category._id.toString(),
      type: category.systemKey || type || bookcarsTypes.MaintenanceExpenseType.Other,
    }
  }
  const wantedType = type || bookcarsTypes.MaintenanceExpenseType.Other
  const systemRows = await ensureSystemCategories(supplierId)
  const systemRow = systemRows.find((row) => row.systemKey === wantedType)
  if (!systemRow) {
    return null
  }
  if (!systemRow.active && systemRow._id.toString() !== (currentCategoryId || '')) {
    return null
  }
  return { categoryId: systemRow._id.toString(), type: wantedType }
}
