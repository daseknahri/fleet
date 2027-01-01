import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import AgencyMembership from '../models/AgencyMembership'
import AdminAccessLog from '../models/AdminAccessLog'
import User from '../models/User'
import * as logger from './logger'
import { AccessLogDedupeStore, accessLogDedupeKey, bulkInsertInsertedCount } from './accessLogDedupe'
import type { Request, Response, NextFunction } from 'express'

export type PermissionOverrides = {
  grant: string[]
  revoke: string[]
}

export type AgencyContext = {
  supplierId: string
  role: bookcarsTypes.AgencyRole
  membershipId?: string
  // GA #9 (1 Jan 2027) - per-user exceptions on top of the role
  // preset, plus optional branch scope (empty/absent = all
  // locations, the pre-#9 behaviour for every existing membership).
  permissionOverrides?: PermissionOverrides
  locationIds?: string[]
}

export const STAFF_ROLES = [
  bookcarsTypes.AgencyRole.Manager,
  bookcarsTypes.AgencyRole.CounterAgent,
  bookcarsTypes.AgencyRole.Accountant,
  bookcarsTypes.AgencyRole.Mechanic,
  bookcarsTypes.AgencyRole.ReadOnly,
] as const

export const isStaffRole = (role: unknown): role is bookcarsTypes.AgencyRole => (
  STAFF_ROLES.includes(role as typeof STAFF_ROLES[number])
)

export const isActiveMembership = (membership: { status?: unknown } | null | undefined) => (
  membership?.status === bookcarsTypes.AgencyMembershipStatus.Active
)

export const hasUniqueActiveMembershipCount = (count: number) => count === 1

/**
 * GA #9 - one mapper from a lean membership row to the request
 * context, shared by getAgencyContext and authJwt so overrides and
 * branch scope can never be dropped by one builder and kept by
 * another.
 */
export const membershipToContext = (membership: {
  _id: { toString(): string }
  supplier: { toString(): string }
  role: bookcarsTypes.AgencyRole
  permissionOverrides?: { grant?: string[], revoke?: string[] }
  locationIds?: { toString(): string }[]
}): AgencyContext => ({
  supplierId: membership.supplier.toString(),
  role: membership.role,
  membershipId: membership._id.toString(),
  permissionOverrides: membership.permissionOverrides
    ? {
      grant: [...(membership.permissionOverrides.grant || [])],
      revoke: [...(membership.permissionOverrides.revoke || [])],
    }
    : undefined,
  locationIds: (membership.locationIds || []).map((id) => id.toString()),
})

export const getAgencyContext = async (
  actor: { _id: string, type?: bookcarsTypes.UserType },
  supplierId?: string,
): Promise<AgencyContext | null> => {
  if (actor.type === bookcarsTypes.UserType.Supplier) {
    if (supplierId && actor._id !== supplierId) {
      return null
    }
    return { supplierId: actor._id, role: bookcarsTypes.AgencyRole.Owner }
  }

  if (actor.type !== bookcarsTypes.UserType.Staff || !supplierId || !mongoose.isValidObjectId(supplierId)) {
    return null
  }

  const memberships = await AgencyMembership.find({
    supplier: supplierId,
    user: actor._id,
    status: bookcarsTypes.AgencyMembershipStatus.Active,
  }).select('_id supplier role permissionOverrides locationIds').limit(2).lean()

  if (!hasUniqueActiveMembershipCount(memberships.length)) {
    return null
  }
  const [membership] = memberships

  return membershipToContext(membership)
}

export const canManageMemberships = (context: AgencyContext | null) => (
  !!context && context.role === bookcarsTypes.AgencyRole.Owner
)

export const canReadMemberships = (context: AgencyContext | null) => (
  !!context && [bookcarsTypes.AgencyRole.Owner, bookcarsTypes.AgencyRole.Manager].includes(context.role)
)

export const validateAgencyOwner = async (supplierId: string) => (
  mongoose.isValidObjectId(supplierId)
  && !!(await User.exists({ _id: supplierId, type: bookcarsTypes.UserType.Supplier }))
)


/**
 * Backend capabilities used by agency routes. These are intentionally coarse
 * until the contract, ledger and approval workflows have their own state
 * machines. Every capability is still constrained by the active agency.
 */
export enum AgencyPermission {
  ReadAgencyProfile = 'readAgencyProfile',
  ManageAgencyProfile = 'manageAgencyProfile',
  ReadBookings = 'readBookings',
  ManageBookings = 'manageBookings',
  // R10-C18 — record handover / return inspections without the full
  // ManageBookings capability, so the Mechanic role can do its own
  // inspections (Manager + CounterAgent keep it for parity — they
  // held ManageBookings before, so no access is lost).
  RecordInspections = 'recordInspections',
  ReadFleet = 'readFleet',
  ManageFleet = 'manageFleet',
  ReadLocations = 'readLocations',
  ManageLocations = 'manageLocations',
  ReadClients = 'readClients',
  ManageClients = 'manageClients',
  ReadPrivateDocuments = 'readPrivateDocuments',
  ManagePrivateDocuments = 'managePrivateDocuments',
  ReadExpenses = 'readExpenses',
  ManageExpenses = 'manageExpenses',
  // 25 Dec 2026 (maint type/category merge) - the category list is
  // owner-controlled: only Owner/Manager create, rename or archive
  // categories. Accountant/Mechanic keep ManageExpenses (they record
  // bills) but cannot reshape the classification.
  ManageExpenseCategories = 'manageExpenseCategories',
  ReadPayments = 'readPayments',
  RecordPayments = 'recordPayments',
  ReadCash = 'readCash',
  ManageCash = 'manageCash',
  RecordCash = 'recordCash',
  ReadInvoices = 'readInvoices',
  ManageInvoices = 'manageInvoices',
  DecideInvoices = 'decideInvoices',
  // R18 — refund decisions that keep money beyond policy, manual-refund
  // completion and paid no-show forfeiture are Owner/Manager only.
  DecideRefunds = 'decideRefunds',
  // Staff-situations audit 18 Dec: trashing, restoring or purging a
  // booking is Owner/Manager only (user decision 17 Dec: counter staff
  // confirm reservations, they do not gain delete). ManageBookings
  // stays the route capability; controllers check this per booking.
  DeleteBookings = 'deleteBookings',
  // F8 / W5 A3 — read the approvals queue without deciding. Requesters
  // (Accountant, CounterAgent) hold it so they can see their own
  // requests; deciding still requires DecideInvoices, and the list
  // controller restricts non-deciders to their own rows. Addition-only,
  // no existing role decision changes.
  ReadApprovals = 'readApprovals',
  // GA-PAR-07: apporteur module — the one Queue-2 item sanctioned to touch
  // this matrix. It only ADDS capabilities; no existing role decision
  // changes (role-matrix items 2–5 stay open).
  ReadAgents = 'readAgents',
  ManageAgents = 'manageAgents',
  // GA-PAR-13: reminders — additions only, no existing role decision
  // changes. Owner + Manager = read+manage; Accountant, CounterAgent,
  // Mechanic, ReadOnly = read (the Manager/role lists below).
  ReadReminders = 'readReminders',
  ManageReminders = 'manageReminders',
  // QA 12 Dec — financial reports/exports are their own read capability.
  // Counter agents read payments for daily balances (below) but must not
  // open revenue reports or export the payment ledger; Manager,
  // Accountant and ReadOnly (audit) hold ReadReports. The dashboard KPI
  // aggregate stays ReadPayments (daily takings the counter already sees
  // in the cash journal).
  ReadReports = 'readReports',
  // R5 roles (gap-hunt #7): recording a paper fine avis at the desk
  // (create + attach to its contract) is counter work; the money
  // decisions on it (designate / recharge / mark paid / dismiss)
  // stay ManageInvoices (Owner/Manager/Accountant).
  RecordFines = 'recordFines',
}

export const rolePermissions: Record<bookcarsTypes.AgencyRole, readonly AgencyPermission[]> = {
  [bookcarsTypes.AgencyRole.Owner]: Object.values(AgencyPermission),
  [bookcarsTypes.AgencyRole.Manager]: [
    AgencyPermission.ReadAgencyProfile,
    AgencyPermission.ReadBookings,
    AgencyPermission.ManageBookings,
    AgencyPermission.RecordInspections,
    AgencyPermission.ReadFleet,
    AgencyPermission.ManageFleet,
    AgencyPermission.ReadLocations,
    AgencyPermission.ManageLocations,
    AgencyPermission.ReadClients,
    AgencyPermission.ManageClients,
    AgencyPermission.ReadPrivateDocuments,
    AgencyPermission.ManagePrivateDocuments,
    AgencyPermission.ReadExpenses,
    AgencyPermission.ManageExpenses,
    AgencyPermission.ManageExpenseCategories,
    AgencyPermission.ReadPayments,
    // R10-C12 — Manager records payments (the senior operational
    // role; the exclusion looked like an oversight, and the grant
    // is reversible — the user can overrule).
    AgencyPermission.RecordPayments,
    AgencyPermission.ReadCash,
    AgencyPermission.ManageCash,
    AgencyPermission.RecordCash,
    AgencyPermission.ReadInvoices,
    AgencyPermission.ManageInvoices,
    AgencyPermission.DecideInvoices,
    AgencyPermission.DecideRefunds,
    AgencyPermission.DeleteBookings,
    AgencyPermission.ReadApprovals,
    AgencyPermission.ReadAgents,
    AgencyPermission.ManageAgents,
    AgencyPermission.ReadReminders,
    AgencyPermission.ManageReminders,
    AgencyPermission.ReadReports,
    AgencyPermission.RecordFines,
  ],
  [bookcarsTypes.AgencyRole.CounterAgent]: [
    // QA 12 Dec — the counter reads the agency profile (phone, WhatsApp,
    // return rates) for daily work; editing stays owner/manager.
    AgencyPermission.ReadAgencyProfile,
    AgencyPermission.ReadBookings,
    AgencyPermission.ManageBookings,
    AgencyPermission.RecordInspections,
    AgencyPermission.ReadFleet,
    AgencyPermission.ReadLocations,
    AgencyPermission.ReadClients,
    AgencyPermission.ManageClients,
    AgencyPermission.ReadPrivateDocuments,
    // Authorization matrix ("Record pending" for the cash drawer),
    // confirmed by owner decision 1.5 (GA-P10-DECISIONS-01): counter
    // agents may record cash entries, which stay pending until an
    // accountant or above confirms them. Rental-payment entries are
    // NOT pending by default since Q15 (owner decision 2026-11-21
    // dropped the four-eyes rule there): they post immediately, and
    // only an approval-gated refund stays pending. Whether decision
    // 1.5's pending rule also still covers cash, or Q15 covers both
    // paths, is the open R8-33 / decision-7 ruling — no behaviour
    // change here until it is ruled.
    AgencyPermission.RecordPayments,
    // QA 12 Dec — counter agents could record payments but not READ them:
    // the dashboard 403'd on rental-payments/overdue/pending-refunds and
    // paid bookings showed "Unpaid" with false payment-overdue rows.
    // Reading balances/queues is daily counter work; confirming WhatsApp
    // transfers stays accountant-or-above in the controller, and revenue
    // reports/exports stay behind ReadReports (not granted here).
    AgencyPermission.ReadPayments,
    // QA 12 Dec — read/print invoices and quotes at the counter;
    // creating/issuing stays ManageInvoices (accountant+).
    AgencyPermission.ReadInvoices,
    AgencyPermission.ReadCash,
    AgencyPermission.RecordCash,
    // GA-PAR-07: counter agents attach agents at booking time, so they
    // need the picker (read) — never create/edit/settle (manage).
    AgencyPermission.ReadAgents,
    // GA-PAR-13: reminders are read-only for counter agents.
    AgencyPermission.ReadReminders,
    // F8 / W5 A3: counter agents see their own approval requests.
    AgencyPermission.ReadApprovals,
    // R5 roles: the counter records the paper avis and attaches it
    // to its contract; designate/recharge/paid/dismiss stay
    // ManageInvoices, and the admin fee is forced to 0 server-side.
    AgencyPermission.RecordFines,
  ],
  [bookcarsTypes.AgencyRole.Accountant]: [
    AgencyPermission.ReadAgencyProfile,
    AgencyPermission.ReadBookings,
    AgencyPermission.ReadFleet,
    AgencyPermission.ReadLocations,
    AgencyPermission.ReadClients,
    AgencyPermission.ReadExpenses,
    AgencyPermission.ManageExpenses,
    AgencyPermission.ReadPayments,
    AgencyPermission.RecordPayments,
    AgencyPermission.ReadCash,
    AgencyPermission.ManageCash,
    AgencyPermission.RecordCash,
    AgencyPermission.ReadInvoices,
    AgencyPermission.ManageInvoices,
    // GA-PAR-07: accountants read agent balances; settling stays with
    // Owner/Manager (ManageAgents).
    AgencyPermission.ReadAgents,
    // GA-PAR-13: reminders are read-only for accountants.
    AgencyPermission.ReadReminders,
    // F8 / W5 A3: accountants see their own approval requests.
    AgencyPermission.ReadApprovals,
    AgencyPermission.ReadReports,
    AgencyPermission.RecordFines,
  ],
  [bookcarsTypes.AgencyRole.Mechanic]: [
    AgencyPermission.ReadAgencyProfile,
    AgencyPermission.ReadBookings,
    // R10-C18 — the Mechanic records handover / return inspections
    // (its own working surface); it still cannot manage bookings.
    AgencyPermission.RecordInspections,
    AgencyPermission.ReadFleet,
    AgencyPermission.ReadLocations,
    AgencyPermission.ReadExpenses,
    AgencyPermission.ManageExpenses,
    // GA-PAR-13: mechanics read reminders (oil change / visite dates are
    // their working surface) — never manage.
    AgencyPermission.ReadReminders,
  ],
  [bookcarsTypes.AgencyRole.ReadOnly]: [
    AgencyPermission.ReadBookings,
    AgencyPermission.ReadFleet,
    AgencyPermission.ReadClients,
    AgencyPermission.ReadLocations,
    // R5 roles (gap-hunt #7) - safest money scope: the partner /
    // auditor read keeps aggregate reports + money DOCUMENTS
    // (invoices, expenses, fines below) but loses the granular
    // money trail: payment ledger + its CSV export, cash journal
    // + CSV, cautions/overdue detail and agent balances
    // (ReadPayments / ReadCash / ReadAgents removed). The
    // dashboard KPI aggregate rides ReadPayments, so those
    // widgets hide instead of 403ing (widgetDenied gates).
    AgencyPermission.ReadInvoices,
    // R10-C19 — the ReadOnly role could not see expenses or the
    // approvals queue it is meant to audit-read.
    AgencyPermission.ReadExpenses,
    AgencyPermission.ReadApprovals,
    // GA-PAR-13: reminders are read-only for the ReadOnly role.
    AgencyPermission.ReadReminders,
    AgencyPermission.ReadReports,
  ],
}

/**
 * GA #9 (1 Jan 2027) - owner-equivalent permissions that can never
 * be granted as a per-user exception. Team management itself is not
 * a permission (membership routes are owner-only), so the grantable
 * surface cannot reach it; ManageAgencyProfile is the one
 * owner-only capability in the matrix and stays that way.
 */
export const NON_GRANTABLE_PERMISSIONS: readonly AgencyPermission[] = [
  AgencyPermission.ManageAgencyProfile,
]

export type PermissionOverridesValidation =
  | { ok: true, value: PermissionOverrides }
  | { ok: false, message: string }

/**
 * Validate an overrides payload before it is stored. Unknown
 * permission strings and non-grantable grants are refused (the
 * controller answers 400 and stores nothing); revoking any known
 * permission is always allowed. Granting a permission the owner
 * set lacks is refused too - today the owner holds every
 * permission, so that check only bites if the matrix ever shrinks.
 */
export const validatePermissionOverrides = (input: unknown): PermissionOverridesValidation => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Invalid permission overrides' }
  }
  const { grant, revoke } = input as { grant?: unknown, revoke?: unknown }
  const known = new Set<string>(Object.values(AgencyPermission))
  const clean = (value: unknown): string[] | null => {
    if (value === undefined) {
      return []
    }
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !known.has(entry))) {
      return null
    }
    return [...new Set(value as string[])]
  }
  const cleanGrant = clean(grant)
  const cleanRevoke = clean(revoke)
  if (!cleanGrant || !cleanRevoke) {
    return { ok: false, message: 'Unknown permission in overrides' }
  }
  const ownerSet = new Set<string>(rolePermissions[bookcarsTypes.AgencyRole.Owner])
  if (cleanGrant.some((permission) => NON_GRANTABLE_PERMISSIONS.includes(permission as AgencyPermission)
    || !ownerSet.has(permission))) {
    return { ok: false, message: 'This permission cannot be granted to a staff member' }
  }
  return { ok: true, value: { grant: cleanGrant, revoke: cleanRevoke } }
}

/**
 * GA #9 - the single resolution choke point:
 * effective = (role permissions + grant) - revoke. Revoke beats
 * role and beats grant. The owner ignores overrides entirely, so
 * an owner can never lock themselves out. Unknown stored strings
 * grant nothing (defence in depth behind validate-on-write).
 */
export const effectivePermissions = (
  context: AgencyContext | null | undefined,
): AgencyPermission[] => {
  if (!context) {
    return []
  }
  const base = rolePermissions[context.role] || []
  if (context.role === bookcarsTypes.AgencyRole.Owner || !context.permissionOverrides) {
    return [...base]
  }
  const known = new Set<string>(Object.values(AgencyPermission))
  const effective = new Set<AgencyPermission>(base)
  for (const permission of context.permissionOverrides.grant || []) {
    if (known.has(permission)) {
      effective.add(permission as AgencyPermission)
    }
  }
  for (const permission of context.permissionOverrides.revoke || []) {
    effective.delete(permission as AgencyPermission)
  }
  return [...effective]
}

export const hasAgencyPermission = (
  context: AgencyContext | null | undefined,
  permission: AgencyPermission,
) => !!context && effectivePermissions(context).includes(permission)

/**
 * GA #9 - branch scope. Empty/absent locationIds = every location
 * (existing memberships unchanged). The owner is never scoped out.
 * A scoped member asking about a missing/unknown location is out of
 * scope (callers answer 404, never leaking existence).
 */
export const isLocationInScope = (
  context: AgencyContext | null | undefined,
  locationId: string | null | undefined,
): boolean => {
  if (!context) {
    return false
  }
  if (context.role === bookcarsTypes.AgencyRole.Owner) {
    return true
  }
  const scope = context.locationIds || []
  if (scope.length === 0) {
    return true
  }
  return !!locationId && scope.includes(locationId)
}

/**
 * GA #9 slice 2 - the enforced branch scope, or null when unscoped
 * (no context, owner, or empty locationIds). Null means every
 * existing query keeps its pre-#9 behaviour byte for byte; a list
 * means the caller is branch staff and queries must filter to it.
 */
export const locationScope = (
  context: AgencyContext | null | undefined,
): string[] | null => {
  if (!context || context.role === bookcarsTypes.AgencyRole.Owner) {
    return null
  }
  const scope = context.locationIds || []
  return scope.length > 0 ? [...scope] : null
}

type LocationRef = string | { _id?: unknown, toString(): string } | null | undefined

const locationRefId = (ref: LocationRef): string => {
  if (!ref) {
    return ''
  }
  if (typeof ref === 'string') {
    return ref
  }
  const inner = (ref as { _id?: unknown })._id
  if (inner !== undefined && inner !== null) {
    return String(inner)
  }
  return ref.toString()
}

/**
 * GA #9 slice 2 - a booking belongs to a branch when it picks up OR
 * drops off there, so a one-way return stays visible to the
 * receiving branch. Unscoped contexts see every booking; scoped
 * staff asking about a booking with no known locations get false
 * (callers answer 404, never leaking existence).
 */
export const bookingInLocationScope = (
  context: AgencyContext | null | undefined,
  pickupLocation: LocationRef,
  dropOffLocation: LocationRef,
): boolean => {
  const scope = locationScope(context)
  if (!scope) {
    return true
  }
  return scope.includes(locationRefId(pickupLocation))
    || scope.includes(locationRefId(dropOffLocation))
}

/**
 * GA #9 slice 3 - a cash session belongs to a branch only when its
 * location is in scope. A legacy session with no location is the
 * agency-wide drawer (every branch's cash mixed), so scoped staff
 * are out of scope for it; unscoped/owner contexts keep pre-#9
 * behaviour. Callers answer 404, never leaking existence.
 */
export const sessionInLocationScope = (
  context: AgencyContext | null | undefined,
  location: LocationRef,
): boolean => {
  const scope = locationScope(context)
  if (!scope) {
    return true
  }
  return scope.includes(locationRefId(location))
}

/**
 * GA #9 slice 3 - the booking branch-scope clause shared by the
 * dashboard queue, calendar and booking picker (slice 2 inlined the
 * same clause in the booking list). Null when unscoped, so those
 * queries stay byte-unchanged for owner/unscoped staff.
 */
export const bookingLocationScopeClause = (
  context: AgencyContext | null | undefined,
): Record<string, unknown> | null => {
  const scope = locationScope(context)
  if (!scope) {
    return null
  }
  const scopeIds = scope
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id))
  return { $or: [{ pickupLocation: { $in: scopeIds } }, { dropOffLocation: { $in: scopeIds } }] }
}

/**
 * R5 roles (gap-hunt #7) - Mechanic expense cap. The mechanic
 * records workshop bills (oil, parts, small repairs) but a single
 * expense or expense payment above this ceiling is a manager /
 * accountant act. Base-currency units (MAD for the pilot fleet);
 * the owner can raise it here in one place.
 */
export const MECHANIC_EXPENSE_CAP = 2000

export const mechanicExpenseCapExceeded = (
  context: AgencyContext | null | undefined,
  amount: number,
) => context?.role === bookcarsTypes.AgencyRole.Mechanic
  && Number.isFinite(amount)
  && amount > MECHANIC_EXPENSE_CAP

export const isMechanicContext = (context: AgencyContext | null | undefined) => (
  context?.role === bookcarsTypes.AgencyRole.Mechanic
)

/**
 * R28 roles (gap-hunt #1) - supplier fiscal/bank field access on the
 * agency profile door (GET /api/supplier/:id, update response).
 * ReadAgencyProfile alone used to hand every holder the agency RIB,
 * fiscal IDs (ice / registreCommerce / identifiantFiscal / patente),
 * fiscalAddress and the stamp filename, although the stamp image
 * itself needs ReadPrivateDocuments (which Mechanic does not hold)
 * and bank details are Owner/Admin-only.
 *
 * Tiers:
 *  - 'full': Owner / Manager / Accountant (the money roles; Manager
 *    also holds ReadPrivateDocuments, Accountant is the fiscal
 *    reader) - every field, unchanged.
 *  - 'counter': CounterAgent holds ReadPrivateDocuments and prints
 *    invoices/contracts, so fiscal IDs + stampFile stay; the RIB is
 *    masked by DEFAULT pending the owner's one-liner ruling on
 *    whether the counter needs it on this door for WhatsApp-pay
 *    instructions (the invoice door still carries it for printing).
 *  - 'masked': Mechanic / ReadOnly / no context - identity, contact
 *    and terms only; no rib, fiscal IDs, fiscalAddress or stampFile
 *    keys at all. (ReadOnly does not currently hold
 *    ReadAgencyProfile; masking is defence in depth if that grant
 *    ever changes.)
 * Platform Admin and the supplier itself are resolved by the
 * controller as 'full' before this helper is consulted.
 */
export type SupplierFiscalAccess = 'full' | 'counter' | 'masked'

export const supplierFiscalAccess = (
  context: AgencyContext | null | undefined,
): SupplierFiscalAccess => {
  switch (context?.role) {
    case bookcarsTypes.AgencyRole.Owner:
    case bookcarsTypes.AgencyRole.Manager:
    case bookcarsTypes.AgencyRole.Accountant:
      return 'full'
    case bookcarsTypes.AgencyRole.CounterAgent:
      return 'counter'
    default:
      return 'masked'
  }
}

/** Fiscal/bank keys stripped from a supplier profile row per tier. */
export const SUPPLIER_FISCAL_KEYS = [
  'rib', 'ice', 'registreCommerce', 'identifiantFiscal', 'patente',
  'fiscalAddress', 'stampFile',
] as const

/**
 * Apply the tier to a plain supplier profile object. 'full' returns
 * the object itself (byte-unchanged response); other tiers return a
 * copy with the gated keys ABSENT (not null), so a masked caller
 * cannot tell a set RIB from an unset one.
 */
export const filterSupplierFiscalFields = <T extends Record<string, unknown>>(
  row: T,
  access: SupplierFiscalAccess,
): T => {
  if (access === 'full') {
    return row
  }
  const filtered = { ...row }
  const keys = access === 'counter' ? ['rib'] : [...SUPPLIER_FISCAL_KEYS]
  for (const key of keys) {
    delete filtered[key]
  }
  return filtered
}

/**
 * R28 roles (gap-hunt #2) - mechanic expense cap, aggregate guard.
 * The per-row ceiling above is bypassed by splitting (ten 1,999 MAD
 * rows move ~20,000 MAD with no manager/accountant act). The
 * aggregate guard therefore caps what ONE mechanic can move in a
 * ROLLING 24-hour window, in two separate ledgers so recording and
 * then paying the same <=cap bill stays mechanic work:
 *
 *  - Record ledger (create + amount-raising edit): the sum of the
 *    current amounts of expenses this mechanic created in the
 *    window (server createdAt, via the append-only audit Created
 *    rows - the payload expense date is never consulted, so
 *    backdating cannot evade, and a rolling window has no midnight
 *    seam to split across). A create is refused when
 *    windowTotal + newAmount > cap; an amount-raising edit is
 *    refused when (windowTotal excluding that row) + newAmount
 *    > cap, whatever row it is. Non-raising edits are not charged.
 *  - Pay ledger (recordPayment): the sum of non-reversed payments
 *    this mechanic recorded in the window (payment actor +
 *    server createdAt) + the new payment must stay <= cap.
 *
 * Idempotent replays are never charged twice (the guard runs after
 * the replay lookup on both doors). Owner / Manager / Accountant
 * are exempt, exactly like the per-row cap. The window shape is
 * the agent proposal from gap-hunt #2; the owner confirms it (and
 * can change the value/window here in one place).
 */
export const MECHANIC_EXPENSE_AGGREGATE_WINDOW_MS = 24 * 60 * 60 * 1000

export const mechanicAggregateExceeded = (
  context: AgencyContext | null | undefined,
  windowTotal: number,
  amount: number,
) => context?.role === bookcarsTypes.AgencyRole.Mechanic
  && Number.isFinite(windowTotal)
  && Number.isFinite(amount)
  && windowTotal + amount > MECHANIC_EXPENSE_CAP + 0.005

export const agencySupplierId = (req: Pick<Request, 'user' | 'agency'>) => (
  req.agency?.supplierId
  || (req.user?.type === bookcarsTypes.UserType.Supplier ? req.user._id : undefined)
)

const requestedSupplierId = (req: Request) => (
  (typeof req.params.supplierId === 'string' && req.params.supplierId)
  || (typeof req.body?.supplier === 'string' && req.body.supplier)
  || (typeof req.query.supplier === 'string' && req.query.supplier)
  || undefined
)

// ---------------------------------------------------------------------
// Wave 2.11 — platform-admin cross-agency access: explicit selector +
// audit log. An admin call that touches agency data must name the
// agency it acts in. The selector is read from every shape the admin
// UI and the tests already send: a path/query/body `supplier`, a
// `suppliers` array (list calls), or the supplier nested in the
// resource payload (booking / car / location updates).
// ---------------------------------------------------------------------

/**
 * Every agency id this admin call explicitly selects (deduped, valid
 * ObjectIds only). Empty when the call names no agency at all.
 */
export const adminSelectorSupplierIds = (req: Request): string[] => {
  const ids: string[] = []
  const push = (value: unknown) => {
    if (typeof value === 'string' && mongoose.isValidObjectId(value) && !ids.includes(value)) {
      ids.push(value)
    }
  }
  push(req.params.supplierId)
  push(req.query.supplier)
  push(req.body?.supplier)
  const suppliers = req.body?.suppliers
  if (Array.isArray(suppliers)) {
    for (const value of suppliers) {
      push(value)
    }
  }
  push(req.body?.booking?.supplier)
  push(req.body?.car?.supplier)
  push(req.body?.location?.supplier)
  return ids.slice(0, 100)
}

/**
 * One audit row per selected agency: who acted, in which agency,
 * doing what, and when. Best-effort by design — a logging failure is
 * recorded in the server log and never refuses the call it audits.
 */
// Opfix26 C (operator gap 15) - last-logged time per identical
// admin read, so dashboard polling does not write the same audit
// row every few seconds. In-memory by design: a restart simply
// logs the next read again. Opfix27 C: a claim is released when
// its audit insert fails (a failed insert no longer suppresses
// the whole minute), and the store prunes oldest-first instead of
// clearing every slot at once. The store's claim() applies the
// shouldLogAdminAccess decision (GET-only, 60 s window).
const accessLogDedupe = new AccessLogDedupeStore()

interface AccessLogClaim {
  key: string
  claimedAt: number
}

const claimAccessLogSlot = (
  actor: string,
  agency: string | null,
  action: string,
  req: Request,
): AccessLogClaim | null => {
  const key = accessLogDedupeKey(actor, agency, action, req.method, req.path)
  const claimedAt = accessLogDedupe.claim(key, req.method)
  return claimedAt === null ? null : { key, claimedAt }
}

const releaseAccessLogSlots = (claims: AccessLogClaim[]): void => {
  for (const claim of claims) {
    accessLogDedupe.release(claim.key, claim.claimedAt)
  }
}

export const logAdminCrossAgencyAccess = async (
  req: Request,
  supplierIds: string[],
  action: string,
): Promise<void> => {
  const claims: AccessLogClaim[] = []
  try {
    const actor = req.user?._id
    if (!actor || !mongoose.isValidObjectId(actor) || supplierIds.length === 0) {
      return
    }
    const rows = supplierIds
      .filter((agency) => {
        const claim = claimAccessLogSlot(actor, agency, action, req)
        if (claim) {
          claims.push(claim)
        }
        return !!claim
      })
      .map((agency) => ({
      actor: new mongoose.Types.ObjectId(actor),
      agency: new mongoose.Types.ObjectId(agency),
      action,
        method: req.method,
        path: req.path,
      }))
    if (rows.length > 0) {
      await AdminAccessLog.insertMany(rows, { ordered: false })
    }
  } catch (err) {
    // Opfix27 C: a total insert failure releases the dedupe slots
    // so the next identical read logs again; a PARTIAL bulk insert
    // keeps them (releasing would double-log the written rows; the
    // unwritten agencies stay suppressed for at most the window).
    if (bulkInsertInsertedCount(err) === 0) {
      releaseAccessLogSlots(claims)
    }
    logger.error('[agencyAuthorization.logAdminCrossAgencyAccess] audit log failed', err)
  }
}

/**
 * GH-07 — one audit row for a platform-wide admin call: the admin read
 * the whole platform (allowPlatformAdminAll, no agency selector), so
 * there is no agency to attribute. The row carries agency null — the
 * read endpoint treats null as "platform-wide". Best-effort like the
 * selector logger: a logging failure never refuses the call it audits.
 */
export const logAdminPlatformWideAccess = async (
  req: Request,
  action: string,
): Promise<void> => {
  let claim: AccessLogClaim | null = null
  try {
    const actor = req.user?._id
    if (!actor || !mongoose.isValidObjectId(actor)) {
      return
    }
    claim = claimAccessLogSlot(actor, null, action, req)
    if (!claim) {
      return
    }
    await AdminAccessLog.create({
      actor: new mongoose.Types.ObjectId(actor),
      agency: null,
      action,
      method: req.method,
      path: req.path,
    })
  } catch (err) {
    // Opfix27 C: failed insert releases the slot (see cross-agency).
    if (claim) {
      releaseAccessLogSlots([claim])
    }
    logger.error('[agencyAuthorization.logAdminPlatformWideAccess] audit log failed', err)
  }
}

/**
 * GH-07 — audit helper for controllers. A platform admin reached a
 * single resource (the middleware deferred to this controller because
 * the path/body carries a resource id): audit with the resource's
 * agency. R2-B15 — the middleware no longer logs resource-id calls
 * at all, so a selector no longer suppresses this helper: the
 * controller is the sole logger for the resource's agency. Skipped
 * only for non-admin callers acting in their own agency (not
 * cross-agency access). When the resource itself has no agency
 * (platform reference data), the call is logged platform-wide
 * instead of not at all.
 */
export const logAdminResourceAccess = async (
  req: Request,
  supplierId: string | undefined | null,
  action: string,
): Promise<void> => {
  if (req.user?.type !== bookcarsTypes.UserType.Admin) {
    return
  }
  if (supplierId) {
    await logAdminCrossAgencyAccess(req, [supplierId], action)
  } else {
    await logAdminPlatformWideAccess(req, action)
  }
}

/**
 * True when this request addresses specific resources: an ObjectId in
 * the path (e.g. /api/bookings/:id/cancel) OR the resource ids in the
 * body (bulk staff routes — updateStatus / delete / trash / restore —
 * carry `ids` in the body, not the path). The agency is then determined
 * by the resource itself, not by a selector, and the controller that
 * loads the resource logs the access with its agency. Collection
 * routes (lists, no resource id) have no resource to attribute to —
 * they need the explicit selector.
 */
export const hasResourceIdParam = (req: Request): boolean => {
  if (Object.values(req.params || {}).some((value) => typeof value === 'string' && mongoose.isValidObjectId(value))) {
    return true
  }
  // A bulk call posts the ids as a top-level array (e.g. delete-users):
  // the agency is determined by the resources themselves, and the
  // controller that loads them logs the access with their agencies.
  if (Array.isArray(req.body) && req.body.some((value) => typeof value === 'string' && mongoose.isValidObjectId(value))) {
    return true
  }
  const body = (req.body || {}) as { ids?: unknown, id?: unknown, _id?: unknown, booking?: unknown, car?: unknown, location?: unknown }
  if (typeof body.id === 'string' && mongoose.isValidObjectId(body.id)) {
    return true
  }
  // A single-resource write names its resource by _id in the body
  // (e.g. an admin updating a supplier): the agency is the resource
  // itself, and the controller that loads it logs the access.
  if (typeof body._id === 'string' && mongoose.isValidObjectId(body._id)) {
    return true
  }
  // A booking-scoped write names its booking, not a supplier (e.g. an
  // admin posting a rental payment): the agency is determined by that
  // booking, and the controller that loads it logs the access with its
  // agency.
  if (typeof body.booking === 'string' && mongoose.isValidObjectId(body.booking)) {
    return true
  }
  // A vehicle- or location-scoped write names its car / location, not a
  // supplier (e.g. an admin creating a maintenance schedule or expense
  // for an agency vehicle): the agency is the resource's agency, and
  // the controller that loads it logs the access with that agency.
  // The value may be a bare id or an object carrying _id (admin forms
  // submit the whole resource).
  const resourceId = (value: unknown): string | undefined => {
    if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
      return value
    }
    if (value && typeof value === 'object' && typeof (value as { _id?: unknown })._id === 'string'
      && mongoose.isValidObjectId((value as { _id: string })._id)) {
      return (value as { _id: string })._id
    }
    return undefined
  }
  // R2-B15 — a booking-scoped write submits the whole booking object
  // (update), not a bare id: its _id is the resource id.
  if (resourceId(body.booking)) {
    return true
  }
  if (resourceId(body.car) || resourceId(body.location)) {
    return true
  }
  return Array.isArray(body.ids) && body.ids.some((value) => typeof value === 'string' && mongoose.isValidObjectId(value))
}

export type AgencyPermissionOptions = {
  /**
   * Platform-wide routes by design (all-agency aggregates, reference
   * data, user management, temp-file utilities): a platform admin
   * without a selector reads the whole platform there instead of being
   * refused 400. Never set on agency-scoped collection routes — the
   * 2.11 test asserts those still refuse 400 without a selector.
   */
  allowPlatformAdminAll?: boolean
}

/**
 * Require an agency capability while preserving the platform admin bypass.
 * Admin requests may supply an agency selector; agency owners and staff are
 * always resolved from their authenticated identity/membership.
 */
export const requireAnyAgencyPermission = (permissions: AgencyPermission[], options?: AgencyPermissionOptions) => async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!req.user) {
    res.status(401).send({ message: 'Unauthorized!' })
    return
  }

  if (req.user.type === bookcarsTypes.UserType.User) {
    res.status(403).send({ message: 'Agency access required' })
    return
  }

  if (req.user.type === bookcarsTypes.UserType.Admin) {
    // Wave 2.11 — a collection call must name its agency; a
    // single-resource call attributes through the resource instead
    // (the controller logs it with the resource's agency).
    const supplierIds = adminSelectorSupplierIds(req)
    if (supplierIds.length === 0 && !hasResourceIdParam(req)) {
      // Wave 2.11 fix — a route flagged allowPlatformAdminAll is
      // platform-wide by design: the admin reads the whole platform
      // with an empty agency context instead of being refused.
      if (options?.allowPlatformAdminAll) {
        req.agency = {
          supplierId: '',
          role: bookcarsTypes.AgencyRole.Owner,
        }
        // GH-07 — the platform-wide read is audited too (agency null:
        // no agency was named). Previously this branch logged nothing.
        await logAdminPlatformWideAccess(req, `agency:${permissions.join('+')}`)
        next()
        return
      }
      res.status(400).send({ message: 'Agency is required' })
      return
    }
    req.agency = {
      supplierId: supplierIds[0] || '',
      role: bookcarsTypes.AgencyRole.Owner,
    }
    // R2-B15 - a resource-id call is attributed by the controller
    // with the resource's agency; the middleware must not also log
    // the selector agency for the same call.
    if (!hasResourceIdParam(req)) {
      await logAdminCrossAgencyAccess(req, supplierIds, `agency:${permissions.join('+')}`)
    }
    next()
    return
  }

  const requested = req.user.type === bookcarsTypes.UserType.Supplier
    ? undefined
    : (requestedSupplierId(req) || req.agency?.supplierId)
  const context = await getAgencyContext(req.user, requested)
  if (!context || !permissions.some((permission) => hasAgencyPermission(context, permission))) {
    res.status(403).send({ message: 'Insufficient agency permission' })
    return
  }

  req.agency = context
  next()
}

export const requireAgencyPermission = (permission: AgencyPermission, options?: AgencyPermissionOptions) => async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!req.user) {
    res.status(401).send({ message: 'Unauthorized!' })
    return
  }

  // Customer booking history uses this same endpoint. Keep customer access
  // under the controller's driver ownership check and require agency scope
  // for every back-office capability.
  if (req.user.type === bookcarsTypes.UserType.User) {
    if (permission === AgencyPermission.ReadBookings) {
      next()
      return
    }
    res.status(403).send({ message: 'Agency access required' })
    return
  }

  if (req.user.type === bookcarsTypes.UserType.Admin) {
    // Wave 2.11 — a collection call must name its agency; a
    // single-resource call attributes through the resource instead
    // (the controller logs it with the resource's agency).
    const supplierIds = adminSelectorSupplierIds(req)
    if (supplierIds.length === 0 && !hasResourceIdParam(req)) {
      // Wave 2.11 fix — a route flagged allowPlatformAdminAll is
      // platform-wide by design: the admin reads the whole platform
      // with an empty agency context instead of being refused.
      if (options?.allowPlatformAdminAll) {
        req.agency = {
          supplierId: '',
          role: bookcarsTypes.AgencyRole.Owner,
        }
        // GH-07 — the platform-wide read is audited too (agency null:
        // no agency was named). Previously this branch logged nothing.
        await logAdminPlatformWideAccess(req, `agency:${permission}`)
        next()
        return
      }
      res.status(400).send({ message: 'Agency is required' })
      return
    }
    req.agency = {
      supplierId: supplierIds[0] || '',
      role: bookcarsTypes.AgencyRole.Owner,
    }
    // R2-B15 - a resource-id call is attributed by the controller
    // with the resource's agency; the middleware must not also log
    // the selector agency for the same call.
    if (!hasResourceIdParam(req)) {
      await logAdminCrossAgencyAccess(req, supplierIds, `agency:${permission}`)
    }
    next()
    return
  }

  const requested = req.user.type === bookcarsTypes.UserType.Supplier
    ? undefined
    : (requestedSupplierId(req) || req.agency?.supplierId)
  const context = await getAgencyContext(req.user, requested)
  if (!context || !hasAgencyPermission(context, permission)) {
    res.status(403).send({ message: 'Insufficient agency permission' })
    return
  }

  req.agency = context
  next()
}