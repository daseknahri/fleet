/**
 * About-page agency identity (opfix26-d, 25 Dec 2026).
 *
 * The About page names the agency only when the configured data
 * says there is exactly one real agency: a single supplier with a
 * non-blank name that is not the seed/test supplier (the exact
 * seed name guarded server-side in backend/src/utils/seedGuard.ts;
 * the public all-suppliers endpoint already hides it from
 * anonymous callers, the admin session still sees it). Zero or
 * several agencies, blank names, or a failed load all fall back
 * to the platform brand name - the page never invents an identity,
 * a city, or contact details the data does not carry.
 */

export const SEED_SUPPLIER_FULL_NAME = 'GA Qualification Agency'

export interface AboutIdentity {
  name: string
  /** True when `name` is the configured agency, false for the brand fallback. */
  configured: boolean
}

export const resolveAboutIdentity = (
  suppliers: Array<{ fullName?: string | null }> | null | undefined,
  brandName: string,
): AboutIdentity => {
  const named = (suppliers || [])
    .map((supplier) => (supplier?.fullName || '').trim())
    .filter((name) => name.length > 0 && name !== SEED_SUPPLIER_FULL_NAME)
  if (named.length === 1) {
    return { name: named[0], configured: true }
  }
  return { name: brandName, configured: false }
}
