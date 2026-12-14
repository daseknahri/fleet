/**
 * NEW-P2-11 — named seed-data guard.
 *
 * The Morocco country, the GA supplier and the TEST fleet/locations are
 * protected by the "never delete" standing rule, but until now only
 * incidentally: the DATA-01/DATA-05 usage blockers stop a delete when a
 * row still has linked rows, and procedure stops the rest. A seed row
 * with ZERO linked rows (e.g. a TEST location with no live cars) could
 * still be hard-deleted by one admin call.
 *
 * These predicates make the rule structural. They are deliberately
 * narrow — they match only the named seeds, never a legitimate row:
 * - supplier: exact fullName 'GA Qualification Agency'
 * - car / location: name starting with the 'TEST -' prefix
 * - country: a name value of 'Morocco' / 'Maroc' (any locale)
 *
 * Each delete controller answers 409 SEED_PROTECTED when its predicate
 * matches, before any usage check. Nothing here blocks a legitimate
 * delete: a non-seed row never matches.
 */
export const SEED_SUPPLIER_FULL_NAME = 'GA Qualification Agency'
export const TEST_NAME_PREFIX = 'TEST -'
export const SEED_COUNTRY_NAMES = ['morocco', 'maroc']

export const isSeedSupplier = (fullName?: string | null): boolean =>
  typeof fullName === 'string' && fullName === SEED_SUPPLIER_FULL_NAME

export const isTestName = (name?: string | null): boolean =>
  typeof name === 'string' && name.startsWith(TEST_NAME_PREFIX)

export const isSeedCountryName = (name?: string | null): boolean =>
  typeof name === 'string' && SEED_COUNTRY_NAMES.includes(name.trim().toLowerCase())

/**
 * Locations and countries carry their names as LocationValue rows, not
 * as a plain field — check a loaded value list for a TEST name.
 */
export const valuesIncludeTestName = (values: Array<{ value?: string }> | undefined): boolean =>
  !!values && values.some((v) => isTestName(v?.value))

/**
 * Check a loaded value list for the seed Morocco country name.
 */
export const valuesIncludeSeedCountry = (values: Array<{ value?: string }> | undefined): boolean =>
  !!values && values.some((v) => isSeedCountryName(v?.value))
