import { useCallback, useEffect, useState } from 'react'
import * as bookcarsTypes from ':bookcars-types'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import * as SupplierService from '@/services/SupplierService'
import * as BankDetailsService from '@/services/BankDetailsService'
import * as AgencyMembershipService from '@/services/AgencyMembershipService'
import * as CommercialService from '@/services/CommercialService'
import * as ReportService from '@/services/ReportService'
import {
  computeSetupProgress, SetupProgress, SetupSnapshot,
} from '@/utils/setupProgress'

/**
 * First-run setup detection (23 Dec 2026).
 *
 * Reuses the existing service calls only, each gated on the same
 * permission the matching screen needs, so a role never fires a
 * request it cannot read (no 403 console noise). Every source fails
 * soft to `null` = "unknown" in computeSetupProgress; nothing here
 * toasts or throws, so the dashboard banner can never break the
 * dashboard. R5 (gap-hunt #10): cars/clients/locations/cash/
 * first-contract come from the uncapped server candidate scan
 * (GET /api/dashboard/setup-candidates) — the old 200-row samples
 * read a complete example beyond row 200 as todo. A failed scan
 * leaves those steps unknown, never falsely missing.
 */

const orNull = async <T, >(load: () => Promise<T>): Promise<T | null> => {
  try {
    return await load()
  } catch {
    return null
  }
}

export interface SetupProgressState {
  progress: SetupProgress
  loading: boolean
  /** A retry re-read is in flight; previous progress stays on screen. */
  reloading: boolean
  /** Owner/Manager/Admin (and Accountant, who can read go-live). */
  eligible: boolean
  /**
   * Dashboard banner audience: the people who can actually finish the
   * steps. Accountants can open /setup but get no banner — several
   * steps are unreadable for them, so it could never clear.
   */
  bannerEligible: boolean
  supplierId: string | null
  /** Re-read every source (the /setup retry button for unknown steps). */
  reload: () => void
}

export const useSetupProgress = (): SetupProgressState => {
  const { user } = useUserContext() as UserContextType
  const agencyPermissions = useAgencyPermissions()
  const [reloadCount, setReloadCount] = useState(0)
  const reload = useCallback(() => setReloadCount((n) => n + 1), [])
  const [state, setState] = useState<Omit<SetupProgressState, 'reload'>>({
    progress: computeSetupProgress(null),
    loading: true,
    reloading: false,
    eligible: false,
    bannerEligible: false,
    supplierId: null,
  })

  const userId = user?._id
  const userType = user?.type
  const role = agencyPermissions?.role || null
  const permSupplier = agencyPermissions?.supplier || null
  const permLoaded = !!agencyPermissions?.loaded
  // Permission list identity changes on load; depend on its content.
  const permKey = agencyPermissions ? agencyPermissions.permissions.join(',') : ''

  useEffect(() => {
    let cancelled = false
    if (!userId || !userType) {
      setState({ progress: computeSetupProgress(null), loading: false, reloading: false, eligible: false, bannerEligible: false, supplierId: null })
      return undefined
    }
    const isAdmin = userType === bookcarsTypes.UserType.Admin
    const isSupplier = userType === bookcarsTypes.UserType.Supplier
    const eligible = isAdmin || isSupplier
      || role === bookcarsTypes.AgencyRole.Owner
      || role === bookcarsTypes.AgencyRole.Manager
      || role === bookcarsTypes.AgencyRole.Accountant
    const bannerEligible = isAdmin || isSupplier
      || role === bookcarsTypes.AgencyRole.Owner
      || role === bookcarsTypes.AgencyRole.Manager
    if (!eligible) {
      // Staff without a setup role: guide text only, no requests.
      // Wait for permissions first so an owner/manager is not
      // briefly treated as ineligible.
      if (!permLoaded && !isAdmin && !isSupplier) return undefined
      setState({ progress: computeSetupProgress(null), loading: false, reloading: false, eligible: false, bannerEligible: false, supplierId: null })
      return undefined
    }
    if (!permLoaded && !isAdmin && !isSupplier) return undefined

    const can = (permission: (typeof AgencyPermission)[keyof typeof AgencyPermission]) => (
      isAdmin || isSupplier || (agencyPermissions?.can(permission) ?? false)
    )

    const load = async () => {
      setState((prev) => (prev.loading ? prev : { ...prev, reloading: true }))
      // Agency id: membership supplier, else the supplier account
      // itself, else (platform admin) the first agency — setup is
      // per agency and the admin view names that first one.
      let supplierId = permSupplier || (isSupplier ? userId : null)
      if (!supplierId && isAdmin) {
        const suppliers = await orNull(() => SupplierService.getAllSuppliers())
        supplierId = suppliers && suppliers.length > 0 ? suppliers[0]._id || null : null
      }
      if (cancelled) return

      const snapshot: SetupSnapshot = {
        currentRole: isSupplier
          ? bookcarsTypes.AgencyRole.Owner
          : role ? String(role) : null,
      }

      const jobs: Promise<void>[] = []
      const add = (job: Promise<void>) => { jobs.push(job) }

      if (supplierId && can(AgencyPermission.ReadAgencyProfile)) {
        add(orNull(() => SupplierService.getSupplier(supplierId as string)).then((supplier) => {
          snapshot.supplier = supplier || null
        }))
      }
      // Bank details endpoint is admin/supplier only (Header H-022);
      // managers read the RIB from the agency profile instead.
      if (isAdmin || isSupplier) {
        add(orNull(() => BankDetailsService.getBankDetails(
          isAdmin && supplierId ? supplierId : undefined,
        )).then((bank) => {
          // '' = read and empty (known missing); leave undefined on
          // error so the step reads unknown, never falsely missing.
          if (bank) { snapshot.bankIban = bank.iban || '' }
        }))
      }
      if (supplierId) {
        add(orNull(() => ReportService.setupCandidates(supplierId as string))
          .then((candidates) => {
            if (!candidates) return
            snapshot.cars = candidates.cars as never
            snapshot.clients = candidates.clients
            snapshot.locations = candidates.locations
            snapshot.locationNames = candidates.locations.map((l) => l.name)
            snapshot.cashSessions = candidates.hasCashSession ? [{}] : []
            snapshot.bookings = candidates.hasCompletedBooking
              ? [{ lifecycle: 'completed' }]
              : []
          }))
      }
      if (supplierId && (isAdmin || isSupplier)) {
        add(orNull(() => AgencyMembershipService.list(supplierId as string)).then((rows) => {
          snapshot.memberships = rows
        }))
      } else if (role === bookcarsTypes.AgencyRole.Manager
        || role === bookcarsTypes.AgencyRole.Owner) {
        add(orNull(() => AgencyMembershipService.listCurrent()).then((rows) => {
          snapshot.memberships = rows
        }))
      }
      // Go-live pre-flight: same audience as the nav entry.
      add(orNull(() => CommercialService.getPreflight()).then((preflight) => {
        snapshot.preflightReady = preflight ? preflight.ready : null
      }))

      await Promise.all(jobs)
      if (cancelled) return
      setState({
        progress: computeSetupProgress(snapshot),
        loading: false,
        reloading: false,
        eligible: true,
        bannerEligible,
        supplierId,
      })
    }

    void load()
    return () => { cancelled = true }
    // permKey stands in for the permission list content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, userType, role, permSupplier, permLoaded, permKey, reloadCount])

  return { ...state, reload }
}

export default useSetupProgress
