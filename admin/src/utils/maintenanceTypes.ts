import * as bookcarsTypes from ':bookcars-types'

/**
 * Helpers for the one owner type list (26 Dec 2026). Kept out of
 * the component file so fast-refresh stays happy.
 */

export type TypeSystemLabel = (key: bookcarsTypes.MaintenanceExpenseType) => string

export const categoryDisplayLabel = (
  category: bookcarsTypes.MaintenanceCategory,
  systemLabel: TypeSystemLabel,
): string => (
  category.systemKey && category.name === category.systemKey
    ? systemLabel(category.systemKey)
    : category.name
)

/** Duplicate guard normalisation: case/space-insensitive, Arabic
 * ة/ه and ي/ى folded so "صيانة" and "صيانه" do not twin. */
export const normalizeTypeName = (name: string): string => name
  .trim()
  .toLocaleLowerCase()
  .replace(/\s+/g, ' ')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')

export const findDuplicateType = (
  categories: bookcarsTypes.MaintenanceCategory[],
  name: string,
  systemLabel: TypeSystemLabel,
): bookcarsTypes.MaintenanceCategory | undefined => {
  const wanted = normalizeTypeName(name)
  if (!wanted) {
    return undefined
  }
  return categories.find((category) => (
    normalizeTypeName(category.name) === wanted
    || normalizeTypeName(categoryDisplayLabel(category, systemLabel)) === wanted
  ))
}

