import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import MaintenanceCategory from '../models/MaintenanceCategory'
import MaintenanceExpense from '../models/MaintenanceExpense'
import * as bookcarsHelper from ':bookcars-helper'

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
          $setOnInsert: {
            supplier, systemKey, name: systemKey, active: true,
            superCategory: bookcarsHelper.carExpenseSuperCategory({ systemKey }),
          },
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
  categoryName?: string
  systemKey?: bookcarsTypes.MaintenanceExpenseType
  superCategory?: bookcarsTypes.CarExpenseSuperCategory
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
      categoryName: category.name,
      systemKey: category.systemKey,
      superCategory: bookcarsHelper.carExpenseSuperCategory({
        systemKey: category.systemKey, categorySuperCategory: category.superCategory,
      }),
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
  return {
    categoryId: systemRow._id.toString(),
    type: wantedType,
    categoryName: systemRow.name,
    systemKey: wantedType,
    superCategory: bookcarsHelper.carExpenseSuperCategory({ systemKey: wantedType }),
  }
}

/**
 * Money/paper types: paid in Papers & recurring money, never
 * recurrent work. A schedule/garage job of one of these types
 * completed with a cost would double-count it. Visite is absent on
 * purpose - taking the car is work, its fee is the payment.
 * (Defined here so schedule + work-order controllers share it
 * without a circular import; schedule controller re-exports it.)
 */
export const SCHEDULE_MONEY_TYPES: readonly bookcarsTypes.MaintenanceExpenseType[] = [
  bookcarsTypes.MaintenanceExpenseType.Insurance,
  bookcarsTypes.MaintenanceExpenseType.Vignette,
  bookcarsTypes.MaintenanceExpenseType.LoanPayment,
  bookcarsTypes.MaintenanceExpenseType.Rent,
  bookcarsTypes.MaintenanceExpenseType.Salaries,
  // Papers usual types too (26 Dec audit): accounting / bank fees /
  // agents are recurrent money, a schedule or garage job of those
  // types completed with a cost would double-count Papers.
  bookcarsTypes.MaintenanceExpenseType.Agents,
  bookcarsTypes.MaintenanceExpenseType.Accounting,
  bookcarsTypes.MaintenanceExpenseType.BankFees,
  bookcarsTypes.MaintenanceExpenseType.Gps,
]

/**
 * 26 Dec 2026 (recurrent types) - the SAME one owner list now types
 * recurrent payments and recurrent work, not only bills. No new
 * collection and no kind/usage field on the category: identity is
 * the category id, and the fixed enums stay derived mirrors for
 * money logic (one-per-car paper guard, cash-flow grouping,
 * schedule money-type refusal), exactly like expense.type.
 *
 * - Owner adds "GPS" once (Owner/Manager, ManageExpenseCategories);
 *   it is then a recurrent-payment type AND a recurrent-work type,
 *   and money paid under it lands in the GPS expense category.
 * - System category -> mirror from its systemKey. Custom category
 *   -> 'other' (a supplied non-'other' work type is kept as the
 *   mirror fallback, the expense precedent, so a legacy oil
 *   schedule carrying a custom category still matches its oil job).
 * - No category but a legacy kind/type (old clients): paper kinds
 *   and work types map to that kind/type's system category, so new
 *   and legacy rows converge on one identity. Tax/other obligations
 *   have no system category and stay category-less (no fake "Tax"
 *   default is seeded - an owner-created Tax type works as custom).
 * - A category from another agency, or an archived category for a
 *   NEW assignment, resolves to null (caller refuses 400). Keeping
 *   the row's current archived type while editing stays allowed.
 * - Client-sent kind/type contradicting the category: category
 *   wins, never a 400 - old admin builds keep working in rollout.
 */

const KIND_BY_SYSTEM_KEY: Partial<Record<
  bookcarsTypes.MaintenanceExpenseType,
  bookcarsTypes.RecurringObligationKind
>> = {
  [bookcarsTypes.MaintenanceExpenseType.Insurance]: bookcarsTypes.RecurringObligationKind.Insurance,
  [bookcarsTypes.MaintenanceExpenseType.Vignette]: bookcarsTypes.RecurringObligationKind.Vignette,
  [bookcarsTypes.MaintenanceExpenseType.VisiteTechnique]: bookcarsTypes.RecurringObligationKind.Visite,
  [bookcarsTypes.MaintenanceExpenseType.LoanPayment]: bookcarsTypes.RecurringObligationKind.Loan,
}

const SYSTEM_KEY_BY_KIND: Partial<Record<
  bookcarsTypes.RecurringObligationKind,
  bookcarsTypes.MaintenanceExpenseType
>> = {
  [bookcarsTypes.RecurringObligationKind.Insurance]: bookcarsTypes.MaintenanceExpenseType.Insurance,
  [bookcarsTypes.RecurringObligationKind.Vignette]: bookcarsTypes.MaintenanceExpenseType.Vignette,
  [bookcarsTypes.RecurringObligationKind.Visite]: bookcarsTypes.MaintenanceExpenseType.VisiteTechnique,
  [bookcarsTypes.RecurringObligationKind.Loan]: bookcarsTypes.MaintenanceExpenseType.LoanPayment,
}

export interface ResolvedRecurringClassification {
  categoryId: string | null
  kind: bookcarsTypes.RecurringObligationKind
  categoryName?: string
  systemKey?: bookcarsTypes.MaintenanceExpenseType
  superCategory?: bookcarsTypes.CarExpenseSuperCategory
}

/** Resolve a recurrent payment's type (see block above). */
export const resolveRecurringClassification = async (input: {
  supplierId: string
  categoryId?: string | null
  kind?: bookcarsTypes.RecurringObligationKind
  currentCategoryId?: string | null
}): Promise<ResolvedRecurringClassification | null> => {
  const { supplierId, categoryId, kind, currentCategoryId } = input
  if (categoryId) {
    if (!mongoose.isValidObjectId(categoryId)) {
      return null
    }
    const category = await MaintenanceCategory.findOne({ _id: categoryId, supplier: supplierId })
    if (!category) {
      return null
    }
    if (!category.active && category._id.toString() !== (currentCategoryId || '')) {
      return null
    }
    return {
      categoryId: category._id.toString(),
      kind: (category.systemKey && KIND_BY_SYSTEM_KEY[category.systemKey])
        || bookcarsTypes.RecurringObligationKind.Other,
      categoryName: category.name,
      systemKey: category.systemKey,
      superCategory: bookcarsHelper.carExpenseSuperCategory({
        systemKey: category.systemKey, categorySuperCategory: category.superCategory,
      }),
    }
  }
  if (!kind) {
    return null
  }
  const systemKey = SYSTEM_KEY_BY_KIND[kind]
  if (!systemKey) {
    // tax / other: kind-only, no category (legacy shape preserved).
    return { categoryId: null, kind, superCategory: bookcarsHelper.carExpenseSuperCategory({ kind }) }
  }
  const systemRows = await ensureSystemCategories(supplierId)
  const systemRow = systemRows.find((row) => row.systemKey === systemKey)
  if (!systemRow) {
    return null
  }
  if (!systemRow.active && systemRow._id.toString() !== (currentCategoryId || '')) {
    return null
  }
  return {
    categoryId: systemRow._id.toString(),
    kind,
    categoryName: systemRow.name,
    systemKey,
    superCategory: bookcarsHelper.carExpenseSuperCategory({ systemKey, kind }),
  }
}

export interface ResolvedWorkClassification {
  categoryId: string | null
  type: bookcarsTypes.MaintenanceExpenseType
  categoryName?: string
  systemKey?: bookcarsTypes.MaintenanceExpenseType
}

/** Resolve recurrent work's type - schedule and garage job alike. */
export const resolveWorkClassification = async (input: {
  supplierId: string
  categoryId?: string | null
  type?: bookcarsTypes.MaintenanceExpenseType
  currentCategoryId?: string | null
}): Promise<ResolvedWorkClassification | null> => {
  const { supplierId, categoryId, type, currentCategoryId } = input
  if (categoryId) {
    if (!mongoose.isValidObjectId(categoryId)) {
      return null
    }
    const category = await MaintenanceCategory.findOne({ _id: categoryId, supplier: supplierId })
    if (!category) {
      return null
    }
    if (!category.active && category._id.toString() !== (currentCategoryId || '')) {
      return null
    }
    return {
      categoryId: category._id.toString(),
      type: category.systemKey || type || bookcarsTypes.MaintenanceExpenseType.Other,
      categoryName: category.name,
      systemKey: category.systemKey,
    }
  }
  if (!type) {
    return null
  }
  const systemRows = await ensureSystemCategories(supplierId)
  const systemRow = systemRows.find((row) => row.systemKey === type)
  if (!systemRow) {
    return null
  }
  if (!systemRow.active && systemRow._id.toString() !== (currentCategoryId || '')) {
    return null
  }
  return {
    categoryId: systemRow._id.toString(),
    type,
    categoryName: systemRow.name,
    systemKey: type,
  }
}
