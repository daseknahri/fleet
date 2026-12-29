import { isSeedSupplier } from './seedGuard'

/**
 * R30 — public storefront visibility of a supplier (agency).
 *
 * The seed/test supplier ("GA Qualification Agency") was publicly
 * listed by GET /api/all-suppliers and the frontend supplier filter,
 * and its name was printed on every public car card. It is also the
 * pilot agency's own supplier row, so deleting or fully hiding it
 * would empty the storefront the pilot still books through.
 *
 * Publish gate (autopilot R2, 28 Dec 2026): a NEW agency is created
 * hidden (`publiclyListed=false`, see newSupplierPubliclyListed and
 * userController.create) and is published explicitly from the admin
 * supplier form once its setup/go-live checklist passes. Legacy rows
 * that never carried the flag keep the listed default below, so the
 * live storefront does not break.
 *
 * Semantics of the optional `publiclyListed` flag on the supplier:
 * - `true`  — listed publicly (even if it still carries the seed name).
 * - `false` — fully hidden: not listed AND its cars are excluded from
 *             public search (a test supplier next to real ones).
 * - absent  — listed, EXCEPT the named seed supplier, whose identity
 *             is hidden (not listed, name masked on car cards) while
 *             its cars stay searchable/bookable. Renaming the seed
 *             supplier to the real agency name, or setting the flag
 *             explicitly, restores normal listing with no code change.
 */
export interface PublicSupplierShape {
  fullName?: string | null
  publiclyListed?: boolean | null
}

export const isSupplierPubliclyListed = (supplier: PublicSupplierShape): boolean => {
  if (supplier.publiclyListed === true) {
    return true
  }
  if (supplier.publiclyListed === false) {
    return false
  }
  return !isSeedSupplier(supplier.fullName)
}

/**
 * Creation-time publish gate: absent means the new agency starts
 * HIDDEN until someone publishes it; an explicit boolean is kept.
 * Returns null for a non-boolean value (caller rejects with 400 - a
 * 'false' string is truthy and would list a hidden agency).
 */
export const newSupplierPubliclyListed = (value: unknown): boolean | null => {
  if (value === undefined) {
    return false
  }
  return typeof value === 'boolean' ? value : null
}

/** Explicit opt-out only: cars of a fully hidden supplier leave public search. */
export const isSupplierFullyHidden = (supplier: PublicSupplierShape): boolean =>
  supplier.publiclyListed === false

/**
 * Mongo match fragment excluding fully hidden suppliers from a public
 * supplier lookup pipeline. Identity-only hiding (seed default) is
 * applied by the caller after the query, because those cars remain
 * bookable.
 */
export const publicSupplierMatch = { publiclyListed: { $ne: false } }

/**
 * Mask a non-listed supplier's public identity in a car payload: the
 * storefront shows the platform brand instead of the test name, and
 * no avatar. Mutates and returns the supplier object (aggregate rows
 * are plain objects).
 */
export const maskSupplierIdentity = <T extends PublicSupplierShape & { avatar?: string | null }>(
  supplier: T,
  brandName: string,
): T => {
  if (!isSupplierPubliclyListed(supplier)) {
    supplier.fullName = brandName
    supplier.avatar = null
  }
  return supplier
}
