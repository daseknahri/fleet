import escapeStringRegexp from 'escape-string-regexp'

// Opfix27 C (opfix26 A residual) - hidden live cars. The dashboard
// fleet denominator counts every live car in scope
// (reportController fleetCounts: deletedAt null + supplier), but the
// admin Cars list (getCars) could hide two kinds of live car:
//   1. name/plate-less: the keyword clause
//      { $or: [{ name: { $regex: '' } }, { licensePlate: ... }] }
//      never matches a car whose name AND plate are missing/null
//      (Mongo $regex only matches string values), even with no
//      keyword typed.
//   2. orphan supplier: { $unwind: '$supplier' } drops the row when
//      the supplier user no longer exists.
// So dashboard said 0/2 while Cars showed 1. The base match below is
// exactly the denominator's universe when no keyword is typed; the
// pipeline preserves orphan rows and normalizeCarListRow labels them
// truthfully instead of dropping or crashing. Public storefront
// search (getFrontendCars / getBookingCars) is a different endpoint
// and is deliberately untouched.

export interface CarListBaseInput {
  /** Raw keyword as typed (unescaped); empty/blank means no search. */
  keyword?: string | null
  /** Supplier ObjectIds in scope (ignored for the admin aggregate). */
  supplierIds: unknown[]
  /** Platform admin with no supplier selected: every agency. */
  adminAggregate: boolean
}

/**
 * Base $and conditions for the admin car list. With no keyword this
 * is precisely { deletedAt: null } (+ supplier scope) - the same
 * universe the dashboard denominator counts, so the Cars total and
 * the dashboard total cannot disagree over hidden live cars. A real
 * keyword still searches name/plate only (a nameless car honestly
 * does not match a name search).
 */
export const buildCarListBaseConditions = (
  input: CarListBaseInput,
): Record<string, unknown>[] => {
  const conditions: Record<string, unknown>[] = []
  const keyword = String(input.keyword || '').trim()
  if (keyword) {
    const pattern = escapeStringRegexp(keyword)
    conditions.push({
      $or: [
        { name: { $regex: pattern, $options: 'i' } },
        { licensePlate: { $regex: pattern, $options: 'i' } },
      ],
    })
  }
  if (!input.adminAggregate) {
    conditions.push({ supplier: { $in: input.supplierIds } })
  }
  // Live cars only - trashed cars never leak into the live list
  // (the trash view has its own endpoint).
  conditions.push({ deletedAt: null })
  return conditions
}

/**
 * Base $and conditions for the trashed-car list (getTrashedCars).
 * Same hidden-row mechanisms as the live list: with no keyword there
 * is no name/plate clause (a name/plate-less trashed car stays
 * visible), and the platform-admin aggregate carries no supplier
 * clause - the Trash page only ever lists existing suppliers, so an
 * orphan trashed car (supplier user deleted) could never match a
 * supplier $in and stayed hidden in Trash. Agency callers stay
 * scoped to their own supplier id server-side. Trashed cars only.
 */
export const buildTrashedCarListConditions = (
  input: CarListBaseInput,
): Record<string, unknown>[] => {
  const conditions: Record<string, unknown>[] = []
  const keyword = String(input.keyword || '').trim()
  if (keyword) {
    const pattern = escapeStringRegexp(keyword)
    conditions.push({
      $or: [
        { name: { $regex: pattern, $options: 'i' } },
        { licensePlate: { $regex: pattern, $options: 'i' } },
      ],
    })
  }
  if (!input.adminAggregate) {
    conditions.push({ supplier: { $in: input.supplierIds } })
  }
  conditions.push({ deletedAt: { $ne: null } })
  return conditions
}

/**
 * Normalize one getCars aggregate row in place: trim the supplier to
 * the public list shape, or - when the supplier user is gone
 * (orphan supplier id, preserved by the pipeline's
 * preserveNullAndEmptyArrays unwind) - keep the row with a truthful
 * placeholder ({ _id: <orphan id>, fullName: '' }) and
 * supplierMissing: true so the UI can label it instead of linking
 * to a dead agency. identityMissing flags a car with neither name
 * nor plate so the UI shows a placeholder label, not a blank card.
 * The pipeline carries the pre-lookup supplier id as _supplierId;
 * it never leaves the server.
 */
export const normalizeCarListRow = (car: Record<string, unknown>): void => {
  const rawSupplier = car.supplier
  const supplier = rawSupplier && typeof rawSupplier === 'object'
    ? rawSupplier as { _id?: unknown, fullName?: string, avatar?: string }
    : null
  const supplierMissing = !supplier?._id
  car.supplier = supplierMissing
    ? {
      _id: car._supplierId ?? (typeof rawSupplier === 'string' ? rawSupplier : null),
      fullName: '',
    }
    : { _id: supplier._id, fullName: supplier.fullName, avatar: supplier.avatar }
  car.supplierMissing = supplierMissing
  car.identityMissing = !String(car.name ?? '').trim()
    && !String(car.licensePlate ?? '').trim()
  delete car._supplierId
}
