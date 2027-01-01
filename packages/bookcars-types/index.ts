export enum UserType {
  Admin = 'admin',
  Supplier = 'supplier',
  User = 'user',
  Staff = 'staff',
}

/** GA-PAR-04: customer (client) classification — User records with type=User only. */
export enum ClientType {
  Individual = 'individual',
  Company = 'company',
}

/**
 * GA-PAR-04: client workflow status. This is a NEW, separate field: it is
 * display/workflow only and never writes or derives from the existing
 * `blacklisted` / `active` flags; auth semantics are unchanged.
 */
export enum ClientStatus {
  Active = 'active',
  UnderReview = 'underReview',
  Blocked = 'blocked',
}

export enum ClientDocumentKind {
  Cin = 'cin',
  Passport = 'passport',
  License = 'license',
  Other = 'other',
}

/** F5b (W2-06): verification state of one client document. New uploads
 * are `pending`; an operator with document-management rights marks them
 * `verified` or `rejected` through the verify endpoint. */
export enum ClientDocumentStatus {
  Pending = 'pending',
  Verified = 'verified',
  Rejected = 'rejected',
}

/** F5b (W2-14): kinds of privately stored car documents. */
export enum CarDocumentKind {
  Insurance = 'insurance',
  TechnicalInspection = 'technicalInspection',
  Vignette = 'vignette',
  // 26 Dec 2026 adjusted C: GPS is a car paper like the others
  // (expiry + amount on the car, yearly recurrent obligation).
  Gps = 'gps',
  Other = 'other',
}

/** GA-PAR-04: one privately stored client document (identity pack). */
export interface ClientDocument {
  kind: ClientDocumentKind | string
  file: string
  originalName?: string
  uploadedAt?: Date
  /** F5b (W2-06): verification state (default `pending`); `verifiedBy` /
   * `verifiedAt` record who decided it and when (the decision instant
   * for both `verified` and `rejected`). There is no separate "expired"
   * state — expiry is derived in the UI from the linked identity date
   * (kind cin → cinExpiry, passport → passportExpiry, license →
   * licenseExpiry). */
  status?: ClientDocumentStatus | string
  verifiedBy?: string
  verifiedAt?: Date
}

/** F5b (W2-14): one privately stored car document. `expiryDate` is the
 * document's own expiry (e.g. the insurance policy's end date) and is
 * independent of the car's `insuranceExpiryDate` field — the operator
 * may store the file without re-typing the date, or the other way
 * round. The file itself lives in the private car-documents store;
 * only the owning agency / admin can download it. */
/** 29 Dec 2026 (Car-Pro parity #5): the four labelled vehicle photo
 * slots. The file itself stays in the existing gallery (`images[]`,
 * public cars store); `imageSlots` is label metadata only, so older
 * clients keep reading the same gallery and no migration is needed. */
export enum CarPhotoSlot {
  Front = 'front',
  Rear = 'rear',
  Left = 'left',
  Right = 'right',
}

export type CarImageSlots = Partial<Record<CarPhotoSlot, string>>

export interface CarDocument {
  kind: CarDocumentKind | string
  file: string
  originalName?: string
  expiryDate?: Date
  uploadedAt?: Date
}

/** GA-PAR-04: per-client balance, computed with contractReceivable semantics. */
export interface ClientBalance {
  currency: string
  outstanding: number
  overdue: number
  depositHeld: number
  bookings: number
  // Next pass - what the client has already paid over the rent + approved
  // charges + VAT across their bookings (an early return below posted
  // payments surfaces here). Optional: older callers omit it.
  overpaid?: number
  /** R3 B5 — headline figures are BASE-currency only; every currency
   * (base included) is grouped here, never summed 1:1. */
  byCurrency?: Array<{ currency: string, outstanding: number, overdue: number, depositHeld: number, bookings: number, overpaid: number }>
}

/** R3 B3/B5 — foreign-currency report totals, grouped, never mixed
 * into the base-currency headline (no invented FX). */
export interface ForeignCurrencyTotals {
  currency: string
  contractAmount: number
  collected: number
  collectedCharges: number
  collectedTrue: number
  remaining: number
  bookingsCount: number
}

/** Staff roles are agency-scoped and are resolved from AgencyMembership. */
export enum AgencyRole {
  Owner = 'owner',
  Manager = 'manager',
  CounterAgent = 'counterAgent',
  Accountant = 'accountant',
  Mechanic = 'mechanic',
  ReadOnly = 'readOnly',
}

export enum AgencyMembershipStatus {
  Pending = 'pending',
  Active = 'active',
  Suspended = 'suspended',
}

export enum AppType {
  Admin = 'admin',
  Frontend = 'frontend',
}

export enum CarType {
  Diesel = 'diesel',
  Gasoline = 'gasoline',
  Electric = 'electric',
  Hybrid = 'hybrid',
  PlugInHybrid = 'plugInHybrid',
  Unknown = 'unknown',
}

export enum CarRange {
  Mini = 'mini', // car
  Midi = 'midi', // suv
  Maxi = 'maxi', // van
  Scooter = 'scooter',
  Bus = 'bus',
  Truck = 'truck',
  Caravan = 'caravan',
}

export enum CarMultimedia {
  Touchscreen = 'touchscreen',
  Bluetooth = 'bluetooth',
  AndroidAuto = 'androidAuto',
  AppleCarPlay = 'appleCarPlay',
}

export enum GearboxType {
  Manual = 'manual',
  Automatic = 'automatic',
}

export enum FuelPolicy {
  LikeForLike = 'likeForlike',
  FreeTank = 'freeTank',
  FullToFull = 'fullToFull',
  FullToEmpty = 'FullToEmpty',
}

export enum ContractLifecycle {
  Draft = 'draft',
  Confirmed = 'confirmed',
  Active = 'active',
  ReturnReview = 'returnReview',
  Completed = 'completed',
  Cancelled = 'cancelled',
}

export enum InspectionType {
  Handover = 'handover',
  Return = 'return',
}

/**
 * Inspection proof mode (23 Dec 2026): what visual proof each
 * handover/return inspection must carry. Set per agency (default for
 * new contracts) and overridable per contract. `none` requires a
 * recorded reason. Unset everywhere keeps the legacy rule (at least
 * one photo per leg, video optional) so in-flight contracts never
 * brick; the guided QR still offers photos + video.
 */
export enum InspectionProofMode {
  PhotosAndVideo = 'photosAndVideo',
  VideoOnly = 'videoOnly',
  PhotosOnly = 'photosOnly',
  None = 'none',
}

export interface BookingInspectionProof {
  mode: InspectionProofMode
  /** Required when mode is `none` (why no visual proof is taken). */
  noneReason?: string
  setBy?: string | User
  setAt?: Date
}

/** Effective proof mode for one contract, resolved contract -> agency -> default. */
export interface InspectionProofState {
  mode: InspectionProofMode
  source: 'contract' | 'agency' | 'default'
  /** True when a human explicitly set the mode (contract or agency);
   * false for the legacy default, which enforces photo-only. */
  explicit: boolean
  noneReason?: string
  contractMode?: InspectionProofMode
  agencyMode?: InspectionProofMode
}

// User ruling 18 Dec 2026: where a reservation came from. Staff fill
// whatsapp/phone/walkIn when they create it (most reservations are
// WhatsApp or walk-in); website is stamped automatically by checkout
// and is never client- or staff-chosen.
export enum BookingChannel {
  WhatsApp = 'whatsapp',
  Phone = 'phone',
  WalkIn = 'walkIn',
  Website = 'website',
}

// User ruling 18 Dec 2026: the deposit (guarantee) is cash or wire
// transfer only — cheque and card are not allowed. Recorded on the
// booking for history; the ledger payment carries the same method.
export enum DepositMethod {
  Cash = 'cash',
  Wire = 'wire',
}

// User ruling 18 Dec 2026: breakdown during a rental closes the first
// reservation, the car goes damaged/unavailable, and a linked second
// reservation starts if the client continues. Money stays held until
// the damage is arranged/settled — never auto-cancelled/refunded.
export interface BookingBreakdown {
  closedAt?: Date
  closedBy?: string | User
  reason?: string
  /** On the closed first booking: the linked second reservation. */
  replacementBooking?: string | Booking
  /** On the second booking: the closed first reservation. */
  previousBooking?: string | Booking
  settlementStatus?: 'held' | 'settled'
  settledAt?: Date
  settledBy?: string
}

// Morocco rental insurance (research 18 Dec 2026, friend confirmation
// pending on amounts): RC is mandatory; CDW/tous-risques still leaves a
// franchise (client liability cap, commonly 3,000-10,000 MAD by car
// class in Tangier, e.g. 7,000); rachat de franchise (buyback) reduces
// the cap (e.g. 300 MAD) or to zero. Excluded damage = client pays all.
export enum CarInsuranceType {
  RcOnly = 'rcOnly',
  Cdw = 'cdw',
  TousRisques = 'tousRisques',
  ZeroFranchise = 'zeroFranchise',
}

export type FranchiseBuybackTaken = 'none' | 'reduced' | 'zero'

export interface BookingInsurance {
  type?: CarInsuranceType
  franchiseAmount?: number
  /** Reduced franchise cap when the rachat/buyback is taken. */
  franchiseReducedAmount?: number
  /** Rachat price per day recorded for this car/booking (MAD). */
  franchiseBuybackDailyRate?: number
  buybackTaken?: FranchiseBuybackTaken
  /** Client liability cap after buyback options (0 = zero franchise).
   * Absent on an RC-only car: there is no collision cover, so the
   * client owes the full devis unless an Owner/Manager explicitly
   * overrides the cap per booking (owner-controls ruling 19 Dec 2026). */
  liabilityCap?: number
  rcOnlyFullLiability?: boolean
  depositAmount?: number
  /** True when the deposit held is below the franchise: the gap is
   * unsecured and must be shown to the owner, never silently capped. */
  depositBelowFranchise?: boolean
}

/** Owner-controls audit (19 Dec 2026): every per-booking insurance /
 * franchise / deposit override by an Owner/Manager, old -> new. */
export interface OwnerControlAuditEntry {
  at?: Date
  by?: string
  reason?: string
  field?: string
  oldValue?: string | number | boolean | null
  newValue?: string | number | boolean | null
}

export interface BookingDamage {
  devisAmount?: number
  mechanicName?: string
  excluded?: boolean
  /** min(devis, liabilityCap), or full devis when excluded. */
  clientLiability?: number
  depositHoldStatus?: 'held' | 'released' | 'settled'
  recordedAt?: Date
  recordedBy?: string
  settledAt?: Date
  settledBy?: string
  note?: string
}

export enum BookingStatus {
  Void = 'void',
  Pending = 'pending',
  Deposit = 'deposit',
  Paid = 'paid',
  PaidInFull = 'paidInFull',
  Reserved = 'reserved',
  Cancelled = 'cancelled',
}

export enum CashAccountType {
  Cash = 'cash',
  Bank = 'bank',
}

export enum CashSessionStatus {
  Open = 'open',
  Closed = 'closed',
}

export enum CashMovementDirection {
  In = 'in',
  Out = 'out',
}

// REA Car-Pro #12 (29 Dec 2026) - classification of a manual cash-in
// (Mes revenus / other income). Sale/Penalty/Service/Refund/Other are
// income; Float is the owner topping up the drawer (apport caisse) and
// is NEVER revenue. A manual in with no category (legacy rows, API
// callers that predate the door) stays unclassified and is named as
// such in reports, never silently counted as income.
export enum OtherIncomeCategory {
  Sale = 'sale',
  Penalty = 'penalty',
  Service = 'service',
  Refund = 'refund',
  Other = 'other',
  Float = 'float',
}

export enum CashMovementSource {
  Manual = 'manual',
  Transfer = 'transfer',
  Adjustment = 'adjustment',
  // F6 / W3 C-7 — a movement created automatically from a ledger cash
  // payment (RentalPayment with method cash), linked to that payment.
  RentalPayment = 'rentalPayment',
  // F7 / W3 M-2 — a movement created automatically from a cash expense
  // payment (MaintenanceExpensePayment with method cash), linked to
  // that payment. Same confirmed-Out pattern as RentalPayment.
  ExpensePayment = 'expensePayment',
}

export enum InvoiceStatus {
  Draft = 'draft',
  Issued = 'issued',
  Voided = 'voided',
}

export enum QuoteStatus {
  Draft = 'draft',
  Sent = 'sent',
  Accepted = 'accepted',
  Expired = 'expired',
  Converted = 'converted',
}

/** GA-PAR-07 — apporteur (business referrer) kinds, per the parity target. */
export enum AgentType {
  Riad = 'riad',
  Hotel = 'hotel',
  Taxi = 'taxi',
  Guide = 'guide',
  Agency = 'agency',
  Other = 'other',
}

/** GA-PAR-07 — how an agent's commission is computed. */
export enum CommissionMode {
  Percent = 'percent',
  Fixed = 'fixed',
  PerDay = 'perDay',
}

/** GA-PAR-08 — how a car was financed (parity financing block). */
export enum CarFinancingType {
  Credit = 'credit',
  Cash = 'cash',
  Instalments = 'instalments',
  Leasing = 'leasing',
}

/**
 * GA-PAR-08 — the financing block stored on a car. All fields optional;
 * no cross-field business rules are enforced (e.g. remaining vs price is
 * the operator's data, not a validated invariant). GA-PAR-09's dashboard
 * credit-due card composes client-side from these raw fields
 * (`nextDueDate` + `remainingAmount`); there is no server-derived field.
 */
export interface CarFinancing {
  type?: CarFinancingType
  purchasePrice?: number
  lender?: string
  instalmentAmount?: number
  downPayment?: number
  durationMonths?: number
  firstDueDate?: Date
  nextDueDate?: Date
  remainingAmount?: number
  autoDebit?: boolean
}

/** GA-PAR-08 — create/update payload shape: every field may be nulled to clear it. */
export interface CarFinancingPayload {
  type?: CarFinancingType | string | null
  purchasePrice?: number | null
  lender?: string | null
  instalmentAmount?: number | null
  downPayment?: number | null
  durationMonths?: number | null
  firstDueDate?: Date | string | null
  nextDueDate?: Date | string | null
  remainingAmount?: number | null
  autoDebit?: boolean | null
}

/**
 * Scorecard #17 (garage block) — where the car physically is while it is
 * off the road. A car-level informational block, deliberately separate
 * from MaintenanceWorkOrder (a scheduled-work record with its own
 * vendor/window/status, backend-only, no admin UI): a work order existing
 * does not mean the car is at the garage, and a car can be at the garage
 * with no work order on file. All fields optional; a block with no set
 * field is stored as absent, never as an empty object. The block is
 * INFORMATIONAL only — it never changes booking behaviour; the booking
 * refusal rides solely on operationalStatus (scorecard #15).
 */
export interface CarGarage {
  garageName?: string
  since?: Date
  expectedBack?: Date
}

/** Scorecard #17 — create/update payload shape: every field may be nulled to clear it. */
export interface CarGaragePayload {
  garageName?: string | null
  since?: Date | string | null
  expectedBack?: Date | string | null
}

/**
 * Scorecard #18 (service state) — oil/filter change km tracking, stored
 * verbatim on the car. All fields optional, nullable numbers, km >= 0;
 * next >= last per pair when both are set (enforced server-side, see
 * carController.invalidServiceField). No computation is derived from the
 * generic MaintenanceSchedule intervals (intervalKm / nextDueMileage):
 * those are per-type schedule rows, not a car-level oil/filter state, and
 * no expense of category `oil` ever moves these fields — an oil expense
 * is a ledger row, this block is the operator-recorded service state.
 * The block is INFORMATIONAL only — it never changes booking behaviour.
 */
export interface CarService {
  lastOilChangeKm?: number
  lastFilterChangeKm?: number
  nextOilChangeKm?: number
  nextFilterChangeKm?: number
}

/** Scorecard #18 — create/update payload shape: every field may be nulled to clear it. */
export interface CarServicePayload {
  lastOilChangeKm?: number | string | null
  lastFilterChangeKm?: number | string | null
  nextOilChangeKm?: number | string | null
  nextFilterChangeKm?: number | string | null
}

/** GA-PAR-07 — payment methods accepted when settling an agent. */
export enum AgentSettlementMethod {
  Cash = 'cash',
  BankTransfer = 'bankTransfer',
  Card = 'card',
  Other = 'other',
}

export enum ApprovalDecision {
  Pending = 'pending',
  Approved = 'approved',
  Rejected = 'rejected',
}

export enum ContractChargeType {
  Damage = 'damage',
  Fee = 'fee',
  ExtraKm = 'extraKm',
  Fuel = 'fuel',
  Wash = 'wash',
  /** Car-Pro R2 (P2.1): traffic fine recharged to the renter. Created
   *  only by the fines workflow, never from the manual charge picker. */
  Fine = 'fine',
}

export enum InspectionPhotoSlot {
  Front = 'front',
  Rear = 'rear',
  Right = 'right',
  Left = 'left',
  Dashboard = 'dashboard',
  Interior = 'interior',
  Extra = 'extra',
}

/**
 * Damage zones (29 Dec 2026, parity #24): where on the car the
 * handover/return damage sits, tapped by the operator instead of
 * free text only. Evidence metadata only - it never moves money
 * (franchise/devis/deposit settlement is unchanged). Optional and
 * additive: legacy inspections without zones read exactly as before.
 */
export enum DamageZone {
  Front = 'front',
  Rear = 'rear',
  Left = 'left',
  Right = 'right',
  Roof = 'roof',
  Interior = 'interior',
  Wheels = 'wheels',
  Glass = 'glass',
}

export interface InspectionChecklist {
  spareWheelAndTools?: boolean
  radio?: boolean
  washed?: boolean
}

export interface InspectionPhoto {
  slot: InspectionPhotoSlot
  file: string
}

export enum MaintenanceExpenseType {
  Maintenance = 'maintenance',
  Repair = 'repair',
  Cleaning = 'cleaning',
  Fuel = 'fuel',
  Insurance = 'insurance',
  Other = 'other',
  // GA-PAR-16 — widened ONLY to the competitor's 24-category ledger
  // (REA-DASHBOARD /maintenance). The six legacy keys above keep their
  // exact values so existing rows stay valid. This enum is shared by
  // MaintenanceExpense, MaintenanceSchedule and MaintenanceWorkOrder,
  // so the widened set is a superset for schedules and work orders.
  Oil = 'oil',
  Tyres = 'tyres',
  Battery = 'battery',
  Vignette = 'vignette',
  VisiteTechnique = 'visiteTechnique',
  AdBlue = 'adBlue',
  Fines = 'fines',
  LoanPayment = 'loanPayment',
  Rent = 'rent',
  Salaries = 'salaries',
  Agents = 'agents',
  Accounting = 'accounting',
  BankFees = 'bankFees',
  Bodywork = 'bodywork',
  Glass = 'glass',
  Electrical = 'electrical',
  AirConditioning = 'airConditioning',
  Exhaust = 'exhaust',
  // 28 Dec 2026: GPS tracker subscription - a car recurrent payment
  // default (was owner-custom only, so This car + Recurrent had no
  // car default and showed agency types).
  Gps = 'gps',
}

/**
 * GA-PAR-16 — derived expense payment status. NEVER stored: computed
 * from `paidAmount` vs `amount` in expense payloads (paid when
 * paidAmount >= amount, partial when 0 < paidAmount < amount, unpaid
 * when paidAmount is 0 or null/untracked).
 */
export enum MaintenanceExpensePaymentStatus {
  Unpaid = 'unpaid',
  Partial = 'partial',
  Paid = 'paid',
}

/**
 * 25 Dec 2026 (Track B) — recurring money obligations: the monthly car
 * payment (loan/lease instalment), assurance (insurance premium),
 * vignette/tax and other fixed costs. A loan obligation is DERIVED
 * from the car's financing block (never duplicated); the others are
 * stored RecurringObligation rows. Paying one creates a normal
 * MaintenanceExpense + expense payment for that period, so the cash
 * journal / bank journal / reports see it exactly once.
 */
export enum RecurringObligationKind {
  Loan = 'loan',
  Insurance = 'insurance',
  Vignette = 'vignette',
  Visite = 'visite',
  Tax = 'tax',
  Other = 'other',
}

/**
 * 26 Dec 2026 final model - every car expense sits in exactly one
 * of three supercategories. Subcategories are the owner Type list
 * (MaintenanceCategory) under one of them. Derivation is from
 * autoSource / kind / systemKey only, never from a name, so
 * renaming GPS cannot move it between groups.
 */
export enum CarExpenseSuperCategory {
  Paper = 'paper',
  Credit = 'credit',
  Others = 'others',
}

/**
 * 27 Dec 2026 (simple expense model) - the owner's four words, the
 * same for a car and for the general agency. Paper/Credit/Recurrent
 * are recurrent setups (RecurringObligation); Fixed is a ONE-TIME
 * expense (MaintenanceExpense, paid via its payments endpoint).
 * Scope is explicit: 'car' requires a car, 'agency' forbids one -
 * agency is never inferred from a blank car picker on this door.
 */
export enum ExpenseScope {
  Car = 'car',
  Agency = 'agency',
}

export enum ExpenseKind {
  Paper = 'paper',
  Credit = 'credit',
  Recurrent = 'recurrent',
  Fixed = 'fixed',
}

export enum RecurringFrequency {
  // One-time (Fixed) due-read marker only: a Fixed expense is a
  // MaintenanceExpense, never a stored obligation, so obligation
  // create/update refuse frequency 'once'.
  Once = 'once',
  Monthly = 'monthly',
  Quarterly = 'quarterly',
  Semiannual = 'semiannual',
  Annual = 'annual',
  // Owner-chosen interval: frequencyMonths (1-60) carries the step,
  // e.g. every 2 months for a parking subscription, every 24 for a
  // biennial paper. Named frequencies ignore frequencyMonths.
  Custom = 'custom',
}

export enum WorkOrderStatus {
  Scheduled = "scheduled",
  InProgress = "inProgress",
  Completed = "completed",
  Cancelled = "cancelled",
}

export enum MaintenanceScheduleStatus {
  Upcoming = 'upcoming',
  Due = 'due',
  Overdue = 'overdue',
  Completed = 'completed',
}

export enum Mileage {
  Limited = 'limited',
  Unlimited = 'unlimited',
}

export enum Availablity {
  Available = 'available',
  Unavailable = 'unavailable',
}

// Fleet statuses (scorecard #15): the operator-set state of a car.
// `rented` is NOT stored — it stays derived from live bookings (see
// backend/src/utils/fleetStatus.ts). A car with no stored value (legacy
// docs) reads as inService everywhere.
export enum CarOperationalStatus {
  InService = 'inService',
  Maintenance = 'maintenance',
  Stopped = 'stopped',
}

// Derived fleet status shown on the car list: the operator status wins;
// otherwise a car with a live booking covering now is `rented`, else it
// follows the `available` flag. `unavailable` (in service, not rented,
// available=false) is NOT one of the four counted statuses.
export type CarFleetStatus = 'available' | 'rented' | 'maintenance' | 'stopped'

export interface FleetStatusCounts {
  available: number
  rented: number
  maintenance: number
  stopped: number
}

export enum RecordType {
  Admin = 'admin',
  Supplier = 'supplier',
  User = 'user',
  Car = 'car',
  Location = 'location',
  Country = 'country',
}

export enum PaymentGateway {
  PayPal = 'payPal',
  Stripe = 'stripe',
}

export interface AgencyMembership {
  _id?: string
  supplier: string
  user: string | User
  role: AgencyRole
  status: AgencyMembershipStatus
  // GA #9 (1 Jan 2027) - per-user permission exceptions on top of
  // the role preset, and branch scope (empty = all locations).
  permissionOverrides?: { grant: string[], revoke: string[] }
  locationIds?: string[]
  invitedBy?: string
  activatedAt?: Date
  suspendedAt?: Date
  createdAt?: Date
  updatedAt?: Date
  // R35 (gap-hunt #11): last sign-in of the member and the
  // dormant flag (>90 days without sign-in), computed server-side
  // for the Team list. Absent on older payloads.
  lastLoginAt?: Date | string | null
  dormant?: boolean
}

export interface CreateAgencyMembershipPayload {
  supplier?: string
  user?: string
  email?: string
  fullName?: string
  password?: string
  role: AgencyRole
  // F8 / W5 T4 — optional initial status: Active (default) or Pending
  // ("created but not yet activated"). No invitation email is ever sent.
  status?: AgencyMembershipStatus
}

export interface UpdateAgencyMembershipPayload {
  role?: AgencyRole
  status?: AgencyMembershipStatus
  // GA #9 (1 Jan 2027) - owner-only exceptions + branch scope.
  permissionOverrides?: { grant: string[], revoke: string[] }
  locationIds?: string[]
}

export interface ContractInspection {
  _id?: string
  supplier: string | User
  booking: string | Booking
  car: string | Car
  type: InspectionType
  occurredAt: Date
  odometer?: number
  fuelLevel?: number
  condition?: string
  damageNote?: string
  damageZones?: DamageZone[]
  photoFiles?: string[]
  checklist?: InspectionChecklist
  photos?: InspectionPhoto[]
  videoFiles?: string[]
  signatureFile?: string
  acknowledgedBy?: string | User
  actor?: string | User
  /** F4 / W1 #7 — dispute flag (open while resolvedAt is absent). */
  dispute?: ContractDispute
  createdAt?: Date
}

export type VehicleDamageReportStatus = 'awaiting-handover' | 'awaiting-return' | 'no-new-damage' | 'new-damage'

export interface VehicleDamageReportInspection {
  occurredAt?: Date
  odometer?: number
  fuelLevel?: number
  condition?: string
  damageNote?: string
  damageZones: DamageZone[]
  photoCount: number
  videoCount: number
  signed: boolean
  checklist?: InspectionChecklist
}

export interface VehicleDamageReportChargeTotal {
  status: ApprovalDecision
  currency: string
  amount: number
  count: number
}

/** Vehicle damage report (1 Jan 2027): handover-vs-return zone diff
 * plus the damage charges / devis summarised beside it. Evidence
 * read-model only - no money moves through it. */
export interface VehicleDamageReport {
  status: VehicleDamageReportStatus
  handover?: VehicleDamageReportInspection
  return?: VehicleDamageReportInspection
  zones: {
    preExisting: DamageZone[]
    newAtReturn: DamageZone[]
    stillPresent: DamageZone[]
    noLongerMarked: DamageZone[]
  }
  noteChanged: boolean
  drivenKm?: number
  fuelDelta?: number
  checklistChanges: { key: keyof InspectionChecklist, handover?: boolean, return?: boolean }[]
  charges: { id?: string, reason: string, amount: number, currency: string, status: ApprovalDecision, settled: boolean }[]
  chargeTotals: VehicleDamageReportChargeTotal[]
  devis?: Pick<BookingDamage, 'devisAmount' | 'mechanicName' | 'excluded' | 'clientLiability' | 'depositHoldStatus' | 'recordedAt' | 'note'>
  openDisputes: number
}

export interface CreateContractInspectionPayload {
  occurredAt?: Date | string
  odometer?: number
  fuelLevel?: number
  condition?: string
  damageNote?: string
  damageZones?: DamageZone[]
  photoFiles?: string[]
  checklist?: InspectionChecklist
  photos?: InspectionPhoto[]
  videoFiles?: string[]
  signatureFile?: string
}

export interface DepositSettlement {
  heldAmount: number
  keptAmount: number
  returnedAmount: number
  method?: string
  note?: string
  recordedBy?: string
  recordedAt?: Date
  // Wave 2.4 — the ledger rows this settlement posted (reversal rows
  // for the returned leg, Charge credits for the kept leg).
  returnedPaymentIds?: string[]
  keptPaymentIds?: string[]
}

/**
 * Delivery-to-customer / collection-from-customer leg (22 Dec 2026):
 * the agency brings the car to the client at the pickup time and/or
 * collects it from the client at the return time. `fee` is folded
 * into the rental total (like the one-way fee); absent on legacy
 * bookings = not requested.
 */
export interface BookingDelivery {
  requested: boolean
  /** Home / hotel / airport address or place name (required when requested). */
  address?: string
  /** Contact phone for the driver doing the delivery/collection. */
  phone?: string
  /** Flat fee folded into price / rentalTotal (0 = free). */
  fee?: number
}

export interface AgencyReturnSettings {
  _id?: string
  supplier: string | User
  includedKmPerDay?: number
  extraKmPrice?: number
  fuelPricePerLitre?: number
  washFee?: number
  defaultDeposit?: number
  /** R10-C08 — late-return fee per hour (used only when lateFeePerDay is unset). */
  lateFeePerHour?: number
  /** R10-C08 — late-return fee per day (preferred over the per-hour rate). */
  lateFeePerDay?: number
  /** R10-C11 — flat one-way fee charged at checkout when drop-off differs from pickup. */
  oneWayFee?: number
  /** Delivery-to-customer default fee (22 Dec 2026): pre-fills the per-booking delivery fee; staff can edit it per booking, 0/unset = free. */
  deliveryFee?: number
  /** Collection-from-customer default fee (22 Dec 2026): pre-fills the per-booking collection fee; staff can edit it per booking, 0/unset = free. */
  collectionFee?: number
  /** R10-C14 — no-show fee: an optional LOWER cap on the deposit top-up toward the first day (ruling 21 Dec 2026: total kept never exceeds the first day; unset = top-up only). */
  noShowFeeAmount?: number
  /** Turnaround buffer minutes between return and next pickup, same car (24 Dec 2026). Absent = no buffer (legacy back-to-back); recommended 60. */
  turnaroundMinutes?: number
  /** Inspection proof mode default for this agency's contracts (23 Dec 2026). */
  inspectionProofMode?: InspectionProofMode
  /** Required when inspectionProofMode is `none`. */
  inspectionProofNoneReason?: string
  createdAt?: Date
  updatedAt?: Date
}

export interface UpdateAgencyReturnSettingsPayload {
  supplier?: string
  includedKmPerDay?: number | null
  extraKmPrice?: number | null
  fuelPricePerLitre?: number | null
  washFee?: number | null
  defaultDeposit?: number | null
  lateFeePerHour?: number | null
  lateFeePerDay?: number | null
  oneWayFee?: number | null
  deliveryFee?: number | null
  collectionFee?: number | null
  noShowFeeAmount?: number | null
  turnaroundMinutes?: number | null
  inspectionProofMode?: InspectionProofMode | null
  inspectionProofNoneReason?: string | null
}

export interface SettlementPreviewLine {
  kind: ContractChargeType
  amount: number
  inputs: Record<string, number>
}

export interface SettlementPreviewOmission {
  kind: string
  reason: string
}

export interface SettlementPreview {
  booking: string
  currency: string
  rentalDays: number
  rates: {
    includedKmPerDay?: number | null
    extraKmPrice?: number | null
    fuelPricePerLitre?: number | null
    washFee?: number | null
    defaultDeposit?: number | null
    lateFeePerHour?: number | null
    lateFeePerDay?: number | null
    oneWayFee?: number | null
    noShowFeeAmount?: number | null
    tankCapacityLitres?: number | null
  }
  lines: SettlementPreviewLine[]
  unavailable: SettlementPreviewOmission[]
  omissions: SettlementPreviewOmission[]
  /** F4 / W1 #7 — late return, informational only (no amount, no fee:
   * any late fee is ADR-001-gated). Present only when the return
   * inspection's occurredAt is past the booking's scheduled `to`. */
  lateReturn?: {
    returnedAt: Date
    dueAt: Date
    lateHours: number
  }
  /** R10-C07 — true when the agency has no return-settings document at all. */
  returnRatesNotConfigured?: boolean
  /** R10-C11 — the one-way fee on this booking. `alreadyCharged` is true
   * when checkout already collected it (informational only — never a
   * chargeable line); when false it arrives as a chargeable Fee line. */
  oneWayFee?: { amount: number, alreadyCharged: boolean }
}

/** GA-PAR-22 — one trash-history row (append-only, per document). */
export interface TrashHistoryRow {
  at: Date
  by?: string
  action: 'trashed' | 'restored'
  reason: string
  /** Booking rows only: whether the trash money-warning fired (§2.5). */
  hadPayments?: boolean
  hadInvoices?: boolean
}

/** GA-PAR-22 — trash / restore / purge request body (bulk endpoints). */
export interface TrashRequestPayload {
  ids: string[]
  /** Required (3–1000 chars) on trash and purge; optional on restore. */
  reason?: string
}

/** GA-PAR-22 — live counts behind a trash confirm dialog (§5.7). */
export interface TrashWarning {
  /** Bookings: posted payments on the booking + their collected total. */
  paymentsCount?: number
  paymentsCollected?: number
  /** Bookings: invoices on the booking (issued count among them). */
  invoicesCount?: number
  invoicesIssuedCount?: number
  /** Bookings: pending contract charges on the booking. */
  pendingChargesCount?: number
  /** Clients: live bookings of the client + posted payments on them. */
  bookingsCount?: number
  /** Cars: bookings referencing the car (live / trashed split). */
  liveBookingsCount?: number
  trashedBookingsCount?: number
  /**
   * Trash 409 fix (24 Dec 2026): exact purge blockers, same guards
   * the purge routes enforce (any linked record, not only the
   * posted/non-void/pending figures above). Non-empty = purge will
   * refuse 409, so the dialog disables it and explains instead of
   * letting the operator confirm into a console error. Codes:
   * RENTAL_PAYMENT, INVOICE, CONTRACT_CHARGE, QUOTE,
   * CONTRACT_SNAPSHOT, CONTRACT_INSPECTION, AGENT_SETTLEMENT
   * (booking); BOOKING (client); CAR_HISTORY, SEED_PROTECTED (car).
   */
  purgeBlockers?: string[]
}

/** Contract-card money strip figures (see Booking.moneySummary).
 * Definitions are the shared receivable universe: contractTotal =
 * rental total + VAT + APPROVED charges; paid = net posted Rent legs
 * + charge credits (kept-deposit/charge-cash settling charges),
 * deposit liability excluded, reversed legs netted by direction;
 * remaining = outstandingBalance (0 on cancelled/void/trashed \u2014
 * never presented as collectable); overpaid is explicit, never a
 * negative remaining; cautionHeld = deposit still held only
 * (settled/returned/due-but-not-held read 0/absent in the UI);
 * commissionAccrued/Payable follow agentCommission (payable only in
 * proportion to rent collected), present only when an apporteur
 * snapshot exists on a counted booking. */
export interface BookingMoneySummary {
  currency: string
  contractTotal: number
  paid: number
  remaining: number
  overpaid: number
  cautionHeld: number
  commissionAccrued?: number
  commissionPayable?: number
}

export interface Booking {
  _id?: string
  reference?: string
  supplier: string | User
  car: string | Car
  driver?: string | User
  pickupLocation: string | Location
  dropOffLocation: string | Location
  from: Date
  to: Date
  status: BookingStatus
  channel?: BookingChannel
  depositMethod?: DepositMethod
  /** Per-contract inspection proof override; absent = agency default. */
  inspectionProof?: BookingInspectionProof
  breakdown?: BookingBreakdown
  /** User ruling 18 Dec 2026: staff call the client at pickup time.
   * wontShow = cancel now; noAnswer = wait until pickup + 2 hours,
   * then cancel and free the car; coming = keep waiting. History is
   * never silently deleted. */
  insurance?: BookingInsurance
  ownerControlAudit?: OwnerControlAuditEntry[]
  damage?: BookingDamage
  /** Owner/Manager rule-break audit (user ruling 18 Dec 2026): e.g.
   * under minimum age / licence issue allowed with warning. */
  eligibilityOverride?: {
    reasons?: string[]
    reason?: string
    by?: string | User
    at?: Date
  }
  /** R3 B6 — premium caution > 5,000 honoured under an Owner/Manager
   * override; warning recorded who/when/why. Counter/public capped. */
  depositOverride?: {
    amount?: number
    cap?: number
    reason?: string
    by?: string | User
    at?: Date
    warning?: string
  }
  noShowWorkflow?: {
    callOutcome?: 'wontShow' | 'noAnswer' | 'coming'
    calledAt?: Date
    calledBy?: string | User
    cancelAfter?: Date
  }
  lifecycle?: ContractLifecycle
  // Wave 2.1 — staff confirmation of a pay-later hold (Owner/Manager
  // only): who confirmed it and when. expireAt is cleared at the same
  // time, so the hold reserves the car indefinitely.
  confirmedBy?: string | User
  confirmedAt?: Date
  /** R13-LIFE-08 — payment deadline for a confirmed pay-later hold
   * (user decision 7 Dec 2026: default 7 days before pickup,
   * immediate when pickup is within 7 days; at the deadline the hold
   * moves to a staff queue — no auto-release, no auto-no-show).
   * Reversible defaults; change them in confirmReservation. */
  paymentDueBy?: Date
  /** R16 P3-7 — audit of explicit payment-deadline overrides at
   * confirm / re-confirm: how many, who/when last, what it replaced.
   * Overrides are bounded (see confirmReservation); the default
   * deadline (no explicit override) leaves this unset. */
  paymentDueOverride?: {
    count: number
    lastBy?: string | User
    lastAt?: Date
    previousDueBy?: Date
    source?: 'date' | 'days'
    days?: number
  }
  /** R13-LIFE-07 — explicit deposit disposition recorded at complete()
   * when no deposit settlement is supplied (returned outside the
   * system, or waived with a reason). */
  depositDisposition?: DepositDisposition
  /** R13-LIFE-12 - disposition of an overpayment recorded at complete() (see OverpaidDisposition). */
  overpaidDisposition?: OverpaidDisposition
  /** F4 / W1 #7 — computed read-model flag (lifecycle Active + past
   * `to`); never stored, set by getBooking / list endpoints. */
  overdue?: boolean
  /** Wave 1.6 — posted refundable-deposit total (Posted Deposit-purpose
   * payments, debits negative). Display-only read-model field, never
   * stored; attached by getBookings so the list can show 'Rent paid —
   * deposit due' for Paid bookings whose deposit is still outstanding. */
  depositPaid?: number
  /** 25 Dec 2026 — actual sortie/retour read-model: latest handover /
   * return inspection `occurredAt`, attached by getBooking/getBookings.
   * Never stored on the booking; `from`/`to` stay the planned times, so
   * a car taken at 15:00 no longer displays the planned 00:00 as fact. */
  actualFrom?: Date
  actualTo?: Date
  /** 25 Dec 2026 — latest known odometer/fuel reading for this booking's
   * car (most recent inspection on any booking of the car), attached by
   * getBooking for agency readers so the handover form prefills instead
   * of starting blank. Display/prefill only, never stored. */
  carLastReading?: { odometer?: number, fuelLevel?: number, occurredAt?: Date, type?: InspectionType }
  /** Ruling 21 Dec 2026 — rent still owed (rental total minus posted
   * Rent/Charge payments, clamped at 0). Display-only read-model
   * field, never stored; attached by getBookings so list/dashboard
   * can label 'Rent due — unpaid {amount}' after a handover with
   * the rent unpaid (deposit collected). */
  rentOutstanding?: number
  /** R5 dashboard truth (29 Dec 2026) + R6 truth chip — total cash
   * still to collect on this contract: outstandingBalance (approved
   * charges included) + depositDue, from the shared
   * contractReceivable figures attached by getBookings alongside
   * outstandingBalance/depositDue/depositHeld below. Dashboard chips,
   * queues and the BookingList cash-to-collect chip consume this
   * server figure, never a client recomputation and never the weaker
   * rentOutstanding fallback. Display-only, never stored; absent =
   * unknown/masked for the role (mechanic), never zero and never a
   * money claim. */
  cashToCollect?: number
  /** Contract-card money strip (1 Jan 2027, laneB \u00a72) \u2014 display-only
   * read-model attached by getBookings from the SAME batched
   * contractReceivable figures as cashToCollect above (constant
   * queries per page, ledger stays source). Absent = unknown/masked
   * for the role (mechanic), never a false zero. */
  moneySummary?: BookingMoneySummary
  cancellation?: boolean
  amendments?: boolean
  theftProtection?: boolean
  collisionDamageWaiver?: boolean
  fullInsurance?: boolean
  additionalDriver?: boolean
  _additionalDriver?: string | AdditionalDriver
  cancelRequest?: boolean
  /** F3 / W1 #9 — when the customer filed the cancel request (server-stamped). */
  cancelRequestAt?: Date
  /** F3 / W1 #9 — who filed the cancel request (server-stamped). */
  cancelRequestBy?: string | User
  /** R13-LIFE-13 - why a cancel request was denied (persisted by decideCancelRequest; cleared on a new filing). */
  cancelRequestDenyReason?: string
  /** R13-LIFE-13 - when the request was denied. */
  cancelRequestDeniedAt?: Date
  /** R13-LIFE-13 - who denied the request. */
  cancelRequestDeniedBy?: string | User
  /** R10-C16 — customer amend request (mirror of cancelRequest): the
   * requested new dates / locations + reason, server-stamped. */
  amendRequest?: boolean
  amendRequestAt?: Date
  amendRequestBy?: string | User
  amendRequestFrom?: Date
  amendRequestTo?: Date
  amendRequestPickupLocation?: string
  amendRequestDropOffLocation?: string
  amendRequestReason?: string
  amendDecision?: { decision: 'approve' | 'deny', reason: string, at: Date, by?: string, requestedFrom?: Date, requestedTo?: Date }
  contactLog?: Array<{ at: Date, by?: string, channel: string, outcome: string, note?: string, context?: string }>
  /** F4 / W1 #7 — server-stamped no-show record (mark-no-show). */
  noShowAt?: Date
  /** F4 / W1 #7 — who marked the booking as a no-show. */
  noShowBy?: string | User
  /** F3 / W1 #1 — staff cancellation record (reason, refund decision, amounts at stake). */
  cancellationRecord?: BookingCancellationRecord
  price?: number
  /** R36 money growth — server-stamped promo snapshot (code typed by
   * the client/staff, amount computed server-side only). */
  promo?: BookingPromo
  /** R36 money growth — server-priced extras lines snapshot. */
  extras?: BookingExtraLine[]
  /** R36 money growth — named server-priced lines summing to price
   * (duration tiers, options, fees, extras, promo/staff discount). */
  pricingBreakdown?: PricingLine[]
  /** R10-C11 — flat one-way fee collected at checkout (0 when same-location). */
  oneWayFee?: number
  /** Delivery to the customer at pickup time (22 Dec 2026). Staff-set only; storefront does not offer it yet. */
  delivery?: BookingDelivery
  /** Collection from the customer at return time (22 Dec 2026). */
  returnCollection?: BookingDelivery
  sessionId?: string
  paymentIntentId?: string
  customerId?: string
  expireAt?: Date
  isDeposit?: boolean
  isPayedInFull?: boolean
  /** GH-38c(ii) - ledger-derived balance, attached by getBooking after the ownership check. */
  outstandingBalance?: number
  whatsappPayment?: WhatsAppPaymentInfo
  depositHeld?: number
  /** B2 — caution still to collect (shared derivation, attached by
   * getBooking): 0 once settled/disposed/completed/cancelled. */
  depositDue?: number
  balanceDueAt?: Date
  balanceOverdue?: boolean
  ledgerVersion?: number
  paypalOrderId?: string
  financialSnapshot?: BookingFinancialSnapshot
  depositSettlement?: DepositSettlement
  /** Wave 2 remainder — 2.2: closing a contract with a balance still
   * outstanding (see CloseWithBalance). The balance stays owed — the
   * reason only explains why it was closed with money still due. */
  closeWithBalance?: CloseWithBalance
  /** R13-LIFE-11 - a late return completed with part of the preview's late fee uncharged (see LateFeeAcknowledgement). */
  lateFeeAcknowledgement?: LateFeeAcknowledgement
  /** GA-PAR-07: apporteur commission snapshot captured at booking time. */
  agent?: BookingAgentSnapshot
  /** GA-PAR-10: recorded overlap exception (see OverlapException). */
  overlapException?: OverlapException
  /** R36 (gap-hunt #1): recorded staff date-block override. */
  dateBlockOverride?: DateBlockOverride
  /** GA-PAR-11: contract amendment history (see BookingAmendment). */
  amendmentHistory?: BookingAmendment[]
  /**
   * Next pass - early return record (see EarlyReturnAdjustment): set when
   * the car comes back before its scheduled return. The booking price and
   * financial snapshot already carry the adjusted total; this record is
   * the audit trail (basis, days, amounts).
   */
  earlyReturn?: EarlyReturnAdjustment
  /**
   * GA-PAR-12: online client signature record (see OnlineSignature).
   * API payloads only ever carry `{ signedAt }` — the stored file name
   * and content hash stay server-side (private contracts store).
   */
  onlineSignature?: OnlineSignature
  /**
   * GA-PAR-12: per-booking signing nonce, server-only. It is stored
   * with Mongoose `select: false`, stripped from list aggregations, and
   * must NEVER be serialized into any API response: issue/revoke rotate
   * it, a successful signing consumes it (rotates it), and signing
   * links are HMAC capability tokens over its current value.
   */
  signingNonce?: string
  /** GA-PAR-22: trash / restore (see backend models/Booking.ts). */
  deletedAt?: Date | null
  /** List read-model: row creation instant (latest-contracts order). */
  createdAt?: Date
  deletedBy?: string | User
  deletedByName?: string
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
  /** GA-PAR-22: trash-view display flags, flattened from the last
   * trashHistory row (the history itself never leaves the server in
   * list responses — §3). */
  hadPayments?: boolean
  hadInvoices?: boolean
}

/**
 * F3 / W1 #1 + #9 — the staff cancellation record written by the cancel
 * workflow (never client-supplied). The refund amount is NEVER auto-decided
 * by the code: `refundDecision` is the staff member's explicit choice at
 * approval time (ADR-001 deposit release/retain/refund rules are an open
 * owner decision — see GAPS.md §5). `full` reverses every posted payment
 * (provider refund first, via the F1 reversal path); `none` keeps the money
 * collected; `manual` cancels now and leaves the refund to staff in the
 * provider dashboard (`refundStatus: 'pending'`). `rentPaid` /
 * `depositPaid` are the computed amounts at stake at cancel time, so staff
 * can see exactly what the decision covers. `partial` reverses whole
 * posted legs, oldest first, whose amounts sum exactly to the
 * requested amount (a leg is never split); it is approval-gated
 * like `full` and `manual`.
 */
export type CancelRefundDecision = 'full' | 'none' | 'manual' | 'partial'

export type CancelRefundStatus = 'none' | 'refunded' | 'pending'

export interface BookingCancellationRecord {
  reason: string
  cancelledBy: string
  cancelledAt: Date
  refundDecision: CancelRefundDecision
  refundStatus: CancelRefundStatus
  /** Posted rent collected at cancel time (base currency). */
  rentPaid: number
  /** Posted deposit collected at cancel time (base currency). */
  depositPaid: number
  /** Rent actually reversed (0 unless the decision executed a refund). */
  refundedRent: number
  /** Deposit actually reversed (0 unless the decision executed a refund). */
  refundedDeposit: number
  /** Charge credits actually reversed (0 unless the decision executed a refund). */
  refundedCharge: number
  /** Provider refund references returned by executed reversals, if any. */
  refundProviderReferences?: string[]
  /** R11-N01 — the first day's rent kept under D2 (cancel inside 24h). 0 in the free window. */
  keptPerD2?: number
  /** R10-C13 — the partial-refund amount + reason, when refundDecision is 'partial'. */
  partialRefundAmount?: number
  partialRefundReason?: string
  /** R10-C14 — deposit kept on a no-show: only the top-up toward the first day when rent paid is below it (ruling 21 Dec 2026), further capped by a configured no-show fee; the rest of the deposit is refunded. */
  forfeitedAmount?: number
  /** R13-LIFE-04 — charges voided by the shared terminal-cancel
   * cleanup (staff cancel / status flip / no-show). */
  voidedChargeIds?: string[]
  /** R13-LIFE-05 — amount actually refunded by a manual refund, as
   * validated against the cancel plan by markManualRefundDone. */
  refundedAmount?: number
  refundedAt?: Date
  /** Who filed the customer cancel request this cancellation answers, if any. */
  requestedBy?: string
  requestedAt?: Date
}

/**
 * Wave 2.11 — one audit row per platform-admin cross-agency access:
 * who acted, in which agency, doing what, and when. Written
 * best-effort by the agency middleware; a logging failure never
 * refuses the call it audits.
 */
export interface AdminAccessLog {
  _id?: string
  actor: string | User
  agency: string | User
  action: string
  method?: string
  path?: string
  createdAt?: Date
  updatedAt?: Date
}

/** Wave 2.3 — the refund plan shown BEFORE a staff cancel is confirmed. */
export interface RefundPlanMethodSplit {
  method: RentalPaymentMethod
  amount: number
}

export interface RefundPlan {
  booking: string
  currency: string
  /** Posted rent collected (base currency). */
  rentPaid: number
  /** Posted deposit collected (base currency). */
  depositPaid: number
  /** Amount still owed on the contract (shared receivable definition). */
  outstandingBalance: number
  /** R11-N01 (D2) — rentPaid + depositPaid - keptPerD2: what a 'full'
   *  (full-per-policy) refund returns. */
  totalRefund: number
  /** R11-N01 — the first day's rent (contract rate: rentalTotal /
   *  wall days), the amount D2 keeps when the cancel lands inside 24h
   *  of pickup. 0 when D2 does not apply. */
  firstDayRent?: number
  /** R11-N01 — true when the cancel lands inside 24h of pickup, so
   *  the first day's rent is kept instead of refunded. */
  d2Applies?: boolean
  /** R11-N01 — the rent kept per D2 (min(firstDayRent, rentPaid) when
   *  d2Applies, else 0). Deducted from totalRefund. */
  keptPerD2?: number
  /** Ruling 21 Dec 2026 — no-show cap: total kept (rent kept +
   *  deposit top-up), never more than the first day's rent. */
  noShowKeptAmount?: number
  /** Deposit kept as top-up toward the first day (0 when the rent
   *  paid already covers the first day). */
  noShowForfeitedAmount?: number
  /** Rest of the deposit paid, refunded on a no-show. */
  noShowDepositRefund?: number
  /** Rent above the first day + deposit remainder: total refunded
   *  on a no-show. */
  noShowTotalRefund?: number
  /** The refund split by payment method (cash / wire / card). */
  byMethod: RefundPlanMethodSplit[]
  /** True when totalRefund reaches the approvals threshold (10,000 MAD). */
  approvalRequired: boolean
  /** Latest 'booking-cancel' approval state for this booking, if any. */
  approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected'
  /** Whether an open Cash session exists for a cash refund leg. */
  cashSessionOpen: boolean
  /** Whether an open Bank session exists for a wire refund leg. */
  bankSessionOpen: boolean
}

/** Wave 2.1 — one row of the "confirmed, unpaid" watchlist. */
export interface ConfirmedUnpaidRow {
  booking: Booking
  outstandingBalance: number
  depositDue: number
  currency: string
  confirmedAt?: Date
  daysSinceConfirmation: number
  /** True for a legacy Reserved row that still needs confirming. */
  legacyReserved: boolean
  /** GH-32 — true for a Draft hold that is fully paid but unconfirmed (payment refresh failed); needs manual review, not a refund. */
  paidButUnconfirmed?: boolean
  /** Confirm-or-cancel deadline for a legacy Reserved row. */
  confirmBy?: Date
  /** R13-LIFE-08 — the payment deadline set at confirmation
   * (7 days before pickup by default); confirmBy mirrors it for
   * confirmed rows so the watchlist can sort/surface it. */
  paymentDueBy?: Date
}

/** F3 / W1 #1 — staff cancel payload (POST /api/bookings/:id/cancel). */
export interface CancelBookingPayload {
  reason: string
  refundDecision: CancelRefundDecision
  /** R10-C13 — required when refundDecision is 'partial'. */
  partialRefundAmount?: number
  partialRefundReason?: string
}

/** F3 / W1 #9 — cancel-request decision payload. */
export interface DecideCancelRequestPayload {
  decision: 'approve' | 'deny'
  reason: string
  /** Required when approving; ignored when denying. */
  refundDecision?: CancelRefundDecision
  /** R10-C13 — required when approving with refundDecision 'partial'. */
  partialRefundAmount?: number
  partialRefundReason?: string
}

/** F3 / W1 #9 — one row of the cancel-request queue. */
export interface CancelRequestRow {
  booking: Booking
  currency: string
  /** Posted rent collected so far (base currency). */
  rentPaid: number
  /** Posted deposit collected so far (base currency). */
  depositPaid: number
  /** Rent + approved charges still outstanding (base currency). */
  outstandingBalance: number
  requestedAt?: Date
}

/** R10-C16 — one row of the amend-request queue (mirror of CancelRequestRow). */
export interface AmendRequestRow {
  booking: Booking
  requestedAt?: Date
  requestedFrom?: Date
  requestedTo?: Date
  /** Requested pickup / drop-off location names, resolved in the queue language. */
  requestedPickupLocation?: string
  requestedDropOffLocation?: string
  requestedReason?: string
}

/** R10-C16 — customer amend-request payload (POST /api/bookings/:id/request-amend). */
export interface RequestAmendPayload {
  from: Date | string
  to: Date | string
  pickupLocation?: string
  dropOffLocation?: string
  reason: string
}

/** R10-C16 — amend-request decision payload. Approving executes the
 * stored request through the existing amend handler; denying clears it. */
export interface DecideAmendRequestPayload {
  decision: 'approve' | 'deny'
  reason: string
}

/** F4 / W1 #7 — one row of the overdue (late-return) list. */
export interface OverdueBookingRow {
  booking: Booking
  currency: string
  /** The scheduled return time the booking is overdue since. */
  overdueSince: Date
  /** Whole hours past the scheduled return (ceiled, helper.hours). */
  overdueHours: number
  /**
   * R9-36 — which overdue shape the row is: 'car-return' (Active
   * past `to`, the original late-return list) or 'money' (any other
   * non-Void/Cancelled row overdue by the shared definition —
   * Confirmed-unpaid past `to`, Completed-with-balance).
   */
  kind?: 'car-return' | 'money'
}

/**
 * GA-PAR-12 — the recorded online client signature on a booking.
 * `file` is the stored PNG name inside the private contracts store
 * (served only through authenticated routes); `contentHash` is the
 * SHA-256 of the stored image bytes; `signedAt` is server-stamped.
 */
export interface OnlineSignature {
  file: string
  signedAt: Date
  contentHash: string
}

/** GA-PAR-12 — response of the staff issue-link endpoint. */
export interface InspectionUploadLinkResponse {
  url: string
  qrPngDataUrl: string
  expiresAt: Date
  type: InspectionType
  proofMode: InspectionProofMode
}

export interface InspectionUploadSummary {
  reference?: string
  carName: string
  type: InspectionType
  expiresAt: Date
  slotsDone: InspectionPhotoSlot[]
  videoCount: number
  maxPhotoBytes: number
  maxVideoBytes: number
  /** Guided steps adapt to this mode (video-only, photos-only, none). */
  proofMode: InspectionProofMode
}

export interface SigningLinkResponse {
  url: string
  expiresAt: Date
}

/**
 * GA-PAR-12 — the display-safe summary the public signing page receives
 * for exactly one booking. Nothing else is exposed: no other bookings,
 * no staff data, no client contact details beyond the name.
 */
export interface SigningSummary {
  agencyName: string
  reference?: string
  carName: string
  carPlate?: string
  from: Date
  to: Date
  clientName: string
  rentalTotal: number
  depositAmount: number
  currency: string
  /** R2-A12 - ledger-derived (getContractReceivable), never the checkout snapshot. */
  paidAmount: number
  /** R2-A12 - rent still owed + deposit still owed, due at pickup. */
  balanceDue: number
  /** R2-A12 - pickup location name, in the driver's language. */
  pickupLocation?: string
}

/** GA-PAR-12 — payload of the public signing submit endpoint. */
export interface SignBookingPayload {
  signaturePngBase64: string
}

/** F4 / W1 #6 — the correction an amendment recorded (only the fields
 * that actually changed are present). */
export interface BookingAmendmentCorrection {
  pickupLocationBefore?: string
  pickupLocationAfter?: string
  dropOffLocationBefore?: string
  dropOffLocationAfter?: string
  carBefore?: string
  carAfter?: string
  /** R13-LIFE-09 — contract-driver change recorded by an amendment. */
  driverBefore?: string
  driverAfter?: string
  /** Delivery/collection change recorded by a booking update (22 Dec 2026), human-readable leg summary. */
  deliveryBefore?: string
  deliveryAfter?: string
  collectionBefore?: string
  collectionAfter?: string
  optionsBefore?: CarOptions
  optionsAfter?: CarOptions
  // R6-35 — the deposit kept on a vehicle change despite a
  // different new-car deposit (audit surfacing; the admin
  // history line does not render corrections today).
  depositKept?: number
}

/**
 * GA-PAR-11 — one recorded contract amendment (POST /api/bookings/:id/amend).
 * `by`/`at` are stamped server-side; `reason` is the only operator text.
 * The re-price basis is the ORIGINAL snapshot's rate basis: the snapshot
 * stores no daily rate, so basisDailyRate = rentalTotalBefore / basisDays
 * (the original rental day count) — never today's car prices.
 */
export interface BookingAmendment {
  at: Date
  by?: string | User
  reason: string
  fromBefore: Date
  toBefore: Date
  fromAfter: Date
  toAfter: Date
  rentalTotalBefore: number
  rentalTotalAfter: number
  priceDelta: number
  basisDailyRate?: number
  basisDays?: number
  /** F4 / W1 #6 — the correction this amendment recorded, if any. */
  correction?: BookingAmendmentCorrection
}

/**
 * Next pass - early return (see contractOperationController): when the car
 * comes back before its scheduled return, the rent is re-priced from the
 * ORIGINAL snapshot's rate basis (same rule as an amendment): rent due =
 * days actually used x the basis daily rate. The record is stamped on the
 * booking at the return inspection; the financial snapshot is bumped with
 * the adjusted rental total and booking.to moves to the return date, so
 * the car is free for every consumer from that day. No refund is implied:
 * the overpayment surfaces in the receivable (overpaidAmount) and any
 * refund goes through the existing reverse path with a manager decision.
 */
export interface EarlyReturnAdjustment {
  scheduledTo: Date
  returnedAt: Date
  scheduledDays: number
  actualDays: number
  basisDailyRate: number
  adjustedRentalTotal: number
  originalRentalTotal: number
  recordedBy?: string
  recordedAt: Date
}

/** GA-PAR-11 — payload for POST /api/bookings/:id/amend. */
export interface AmendBookingPayload {
  from?: Date | string
  to?: Date | string
  reason: string
  /** Optional PAR-10 composition: only honoured with a valid reason
   * from an agency Owner/Manager, and only stamped when a conflict
   * was actually bypassed. Maintenance conflicts are never bypassed. */
  overlapException?: { reason: string }
  /** Hardening 19 Dec 2026: Owner/Manager eligibility override when the amendment changes driver/car/dates into a warning. */
  eligibilityOverride?: { reason: string }
  /** R3 B6 — Owner/Manager reason to honour a per-car caution > 5,000. */
  depositOverride?: { reason: string }
  /** Opfix27 A - see CheckoutPayload.confirmMidnightTimes (amend:
   * only a NEW midnight endpoint needs it). */
  confirmMidnightTimes?: boolean

  /** F4 / W1 #6 — correction inputs (see bookingAmendmentController):
   * new pickup/drop-off locations, a replacement vehicle, add-on
   * option corrections (present + boolean only), and the additional
   * driver details (required when turning that option on). */
  pickupLocation?: string
  dropOffLocation?: string
  car?: string
  /** R13-LIFE-09 — contract-driver change. The amendment workflow is
   * the only route for a driver change once the contract is active
   * (update() locks it); validated as a bookable client, recorded in
   * the amendment history correction. */
  driver?: string
  cancellation?: boolean
  amendments?: boolean
  theftProtection?: boolean
  collisionDamageWaiver?: boolean
  fullInsurance?: boolean
  additionalDriver?: boolean
  additionalDriverDetails?: { fullName: string, email: string, phone: string, birthDate: string | Date }
}

/**
 * GA-PAR-10 — a recorded exception to the hard overlap block. The hard
 * block stays the default: an agency Owner/Manager may confirm one
 * specific booking-vs-booking overlap by supplying `{ reason }` on
 * create/update; the server stamps `authorisedBy`/`authorisedAt` and
 * records the conflicting booking when identifiable. Client payloads
 * carry only `reason` — the other fields are server-stamped and any
 * client-supplied values are ignored. Maintenance work-order conflicts
 * can never be excepted. The record lives on the booking itself.
 */
export interface OverlapException {
  reason: string
  authorisedBy?: string | User
  authorisedAt?: Date
  conflictingBooking?: string
}

/**
 * Wave 2 remainder — 2.2: the record of closing a contract with a
 * balance still outstanding. `reason` is operator-supplied (1–1000
 * chars); `recordedBy`/`recordedAt` are stamped server-side.
 */
export interface CloseWithBalance {
  reason: string
  recordedBy?: string
  recordedAt?: Date
  /** R13-LIFE-06 — the approvals-queue record that authorised closing
   * a balance at/above the threshold, when one was required. */
  approvalId?: string
}

/** R13-LIFE-07 — explicit deposit disposition at complete(): the
 * deposit was collected and no settlement is supplied, so the
 * operator records what happened to it instead of leaving it
 * unaccounted. `returned-outside-system` = money moved in the
 * provider dashboard / cash, outside the ledger; `waived` = the
 * agency keeps the posted deposit, with a recorded reason. */
export interface DepositDisposition {
  kind: 'returned-outside-system' | 'waived'
  reason: string
  /** Server-computed posted deposit total the disposition covers. */
  amount?: number
  recordedBy?: string
  recordedAt?: Date
}

/** R13-LIFE-12 - disposition of an overpayment at complete(): refund /
 * credit are instructions for the existing refund/credit flows (the
 * ledger is untouched here); keep is final, with a reason. The amount
 * is the receivable's overpaidAmount at completion. */
export interface OverpaidDisposition {
  action: 'refund' | 'credit' | 'keep'
  reason: string
  amount: number
  recordedBy?: string
  recordedAt?: Date
}

/** R13-LIFE-11 - a late return completed with part of the preview's
 * late fee uncharged: the amount the operator explicitly confirmed
 * completing without, stamped server-side. */
export interface LateFeeAcknowledgement {
  amount: number
  recordedBy?: string
  recordedAt?: Date
}

/**
 * GA-PAR-07 — the commission snapshot stored on a booking. `mode`/`value`
 * are the agent default or the per-contract override in force when the
 * snapshot was taken; `amount` is computed server-side from them. Later
 * edits to the agent's default never rewrite an existing snapshot.
 */
export interface BookingAgentSnapshot {
  agent: string
  mode: CommissionMode
  value: number
  amount: number
}

export enum CheckoutPaymentMode {
  PayLater = 'payLater',
  Deposit = 'deposit',
  Rental = 'rental',
  Full = 'full',
}

/** Server-calculated booking terms captured at checkout time. */
export interface BookingFinancialSnapshot {
  /** 1 at checkout creation; GA-PAR-11 amendments bump it by 1. */
  version: number
  baseCurrency: string
  paymentCurrency: string
  mode: CheckoutPaymentMode
  rentalTotal: number
  depositAmount: number
  amountDueNow: number
  amountDueNowInPaymentCurrency: number
  quotedAt: Date
  /**
   * F2 / W4 GAP-10 — FX rate behind `amountDueNowInPaymentCurrency`:
   * payment-currency units per 1 base-currency unit (1 when the
   * currencies match). Optional: snapshots written before this field
   * existed carry no rate, and the ledger derives the ratio from the
   * two stored amounts instead. Never `required` (F1 lesson: a required
   * field would break legacy snapshot-less rows).
   */
  fxRate?: number
  /**
   * F2 / W4 GAP-10 — where `fxRate` came from: `'easy-currencies'` for
   * a live conversion, `'identity'` when `paymentCurrency` is the base
   * currency and no conversion happened.
   */
  fxSource?: string
  /** F2 / W4 GAP-10 — when the rate was captured (== `quotedAt`). */
  fxAt?: Date
  /** R10-C11 — flat one-way fee folded into rentalTotal (0 when same-location). */
  oneWayFee?: number
  /** Delivery fee folded into rentalTotal (22 Dec 2026; 0/absent when no delivery). */
  deliveryFee?: number
  /** Collection fee folded into rentalTotal (22 Dec 2026; 0/absent when no collection). */
  collectionFee?: number
  /** R36 — extras total folded into rentalTotal (0/absent when none). */
  extrasTotal?: number
  /** R36 — promo discount already subtracted from rentalTotal. */
  promoDiscount?: number
}

export interface CheckoutPayload {
  driver?: User
  booking?: Booking
  additionalDriver?: AdditionalDriver
  paymentMode?: CheckoutPaymentMode
  currency?: string
  paymentGateway?: PaymentGateway
  paymentFlow?: 'embedded' | 'paymentSheet'
  /** Opfix27 A - explicit confirmation that a 00:00 pickup/return is
   * the real agreed time, not a date-only placeholder. Without it the
   * server refuses midnight endpoints (BOOKING_TIME_UNCONFIRMED). */
  confirmMidnightTimes?: boolean
  /** R36 — promo code typed by the customer; the discount amount is
   * computed server-side only, never sent by the client. */
  promoCode?: string
  /** R36 — extras chosen by id + quantity only; prices are
   * server-side catalogue values, never client-sent amounts. */
  extraSelections?: ExtraSelection[]
  /** @deprecated Ignored by the server. Retained for older client source compatibility. */
  payLater?: boolean
  /** @deprecated Provider references are generated or verified by the server. */
  paymentIntentId?: string
  customerId?: string
  sessionId?: string
  payPal?: boolean
}

export interface CheckoutResult {
  bookingId: string
  sessionId?: string
  customerId?: string
  clientSecret?: string | null
  paymentIntentId?: string
  financialSnapshot?: BookingFinancialSnapshot
}

export interface Filter {
  from?: Date
  dateBetween?: Date
  to?: Date
  keyword?: string
  pickupLocation?: string
  dropOffLocation?: string
  channel?: BookingChannel
}

export interface GetBookingsPayload {
  suppliers: string[]
  statuses: string[]
  user?: string
  car?: string
  filter?: Filter
}

// Calendar truth endpoint 22 Dec 2026 — dedicated lightweight
// projection for the vehicle scheduler (replaces page 1 x 10,000
// full bookings). `car`/`driver`/`supplier` are null when that
// document was deleted; the raw *Id fields always carry the
// booking's own references so the row is never hidden.
export interface CalendarBookingsPayload {
  suppliers: string[]
  statuses: string[]
  // Visible window bounds: date-only = Casablanca wall day
  // (from = local midnight, to = end of that wall day).
  from: string
  to: string
  keyword?: string
  pickupLocation?: string
  dropOffLocation?: string
}

export interface CalendarBooking {
  _id: string
  reference?: string
  status: BookingStatus
  from: Date
  to: Date
  channel?: BookingChannel
  supplierId: string
  carId: string
  driverId: string
  pickupLocationId?: string
  dropOffLocationId?: string
  /** Opfix25 B - actual sortie/retour (inspection occurredAt), attached
   * by the calendar endpoint so planning leads with the real time. */
  actualFrom?: Date
  actualTo?: Date
  /** Delivery/collection legs for the calendar chip + tooltip (22 Dec 2026). */
  delivery?: BookingDelivery
  returnCollection?: BookingDelivery
  supplier: { _id: string, fullName?: string } | null
  car: { _id: string, name?: string, licensePlate?: string } | null
  driver: { _id: string, fullName?: string } | null
}

export interface CalendarMaintenance {
  _id: string
  title: string
  status: MaintenanceScheduleStatus
  nextDueDate: Date
  carId: string
  car: { _id: string, name?: string, licensePlate?: string } | null
  dueByMileage?: boolean
}

export interface DateBlockOverride {
  reason: string
  authorisedBy?: string
  authorisedAt?: Date
  block?: string
}

/** R36 (gap-hunt #1): agency closure / per-car date block. */
export interface DateBlock {
  _id: string
  scope: 'agency' | 'car'
  supplier: string
  car?: string
  reason: 'closure' | 'maintenance' | 'ownerUse' | 'other'
  label?: string
  from: Date
  to: Date
  createdAt?: Date
  updatedAt?: Date
}

export interface DateBlockResult {
  block: DateBlock
  overlappingBookings: {
    bookingId: string
    reference?: string
    car?: string
    from: Date
    to: Date
  }[]
}

/** R36 (gap-hunt #3): consented waitlist / abandoned capture row (staff view). */
export interface WaitlistEntry {
  _id: string
  car?: { _id: string, name?: string, licensePlate?: string }
  carType?: string
  contactType: 'email' | 'whatsapp'
  contact: string
  from: Date
  to: Date
  locale: string
  source: 'waitlist' | 'abandoned'
  status: 'pending' | 'notified' | 'expired' | 'reminded'
  consentAt: Date
  expiresAt: Date
  notifiedAt?: Date
  remindedAt?: Date
  notifyChannel?: string
  createdAt: Date
}

export interface CalendarDateBlock {
  _id: string
  scope: 'agency' | 'car'
  carId?: string
  reason: string
  label?: string
  from: Date
  to: Date
}

export interface CalendarBookingsResult {
  bookings: CalendarBooking[]
  // Exact match count for the window/filters, even when truncated.
  totalBookings: number
  // True only when totalBookings exceeds the returned rows — the
  // UI banner is driven by this flag, never by rows >= cap.
  truncated: boolean
  limit: number
  maintenance: CalendarMaintenance[]
  totalMaintenance: number
  maintenanceTruncated: boolean
  /** R36 (gap-hunt #1): closure/car blocks overlapping the window. */
  dateBlocks?: CalendarDateBlock[]
}

export interface AdditionalDriver {
  fullName: string
  email: string
  phone: string
  birthDate: Date
}

export interface UpsertBookingPayload {
  booking: Booking
  additionalDriver?: AdditionalDriver
  // Wave 2.8 (C13) — reason required when reactivating a Cancelled
  // booking (3-1000 chars).
  reason?: string
  // R13-LIFE-03 — when update() flips a booking to Cancelled it routes
  // through the staff-cancel workflow; the refund decision (default
  // 'none') and the partial inputs ride here when the edit form sends
  // them.
  refundDecision?: CancelRefundDecision
  partialRefundAmount?: number
  partialRefundReason?: string
  // R18 — staff price reductions are explicit discounts from the
  // server-computed price (create) or original/current price (update),
  // never an arbitrary caller-chosen booking price.
  discountAmount?: number
  discountReason?: string
  /** R36 — promo code typed by staff; amount computed server-side. */
  promoCode?: string
  /** R36 — extras by id + quantity only; prices are catalogue values. */
  extraSelections?: ExtraSelection[]
  // CreateBooking 400 fix (19 Dec 2026): Owner/Manager eligibility
  // override (under minimum age / licence expiry) at staff create;
  // the backend records who/when and the warning reasons.
  eligibilityOverride?: { reason: string }
  /** R3 B6 — Owner/Manager reason to honour a per-car caution > 5,000. */
  depositOverride?: { reason: string }
  /** Opfix27 A - see CheckoutPayload.confirmMidnightTimes. On update,
   * only a NEW midnight endpoint needs it; a stored midnight left
   * unchanged never traps other-field edits. */
  confirmMidnightTimes?: boolean
}

export interface LocationName {
  language: string
  name: string
}

export interface CountryName {
  language: string
  name: string
}

export interface UpsertLocationPayload {
  country: string
  longitude?: number
  latitude?: number
  names: LocationName[]
  image?: string | null
  parkingSpots?: ParkingSpot[]
  supplier?: string
  parentLocation?: string
}

export interface UpdateSupplierPayload {
  _id: string
  fullName: string
  phone: string
  location: string
  bio: string
  payLater: boolean
  whatsappNumber?: string
  licenseRequired: boolean
  minimumRentalDays?: number
  priceChangeRate?: number
  supplierCarLimit?: number
  /** R30: public storefront visibility; absent = listed (seed supplier identity hidden). */
  publiclyListed?: boolean
  notifyAdminOnNewCar?: boolean
  blacklisted?: boolean
  ice?: string
  registreCommerce?: string
  identifiantFiscal?: string
  patente?: string
  rib?: string
  fiscalAddress?: string
  city?: string
  vatEnabled?: boolean
  vatRate?: number
  /** GA-Q4-1: per-agency editable contract terms (FR + AR). */
  contractTermsFr?: string
  contractTermsAr?: string
  /** Car-Pro R2 (P1.12): document print settings. */
  printSettings?: PrintSettings
}

export interface CreateCarPayload {
  loggedUser: string
  name: string
  licensePlate?: string
  supplier: string
  minimumAge: number
  locations: string[]
  // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance
  // policy (all optional; the gallery and the car documents are
  // managed through their own endpoints, never through this payload).
  make?: string | null
  model?: string | null
  year?: number | null
  odometerKm?: number | null
  insuranceProvider?: string | null
  insurancePolicyNumber?: string | null
  insuranceType?: CarInsuranceType | null
  franchiseAmount?: number | null
  franchiseReducedAmount?: number | null
  franchiseBuybackDailyRate?: number | null

  // price fields
  hourlyPrice: number | null
  discountedHourlyPrice: number | null
  dailyPrice: number
  discountedDailyPrice: number | null
  biWeeklyPrice: number | null
  discountedBiWeeklyPrice: number | null
  weeklyPrice: number | null
  discountedWeeklyPrice: number | null
  monthlyPrice: number | null
  discountedMonthlyPrice: number | null
  // date based price
  isDateBasedPrice: boolean
  dateBasedPrices: DateBasedPrice[]

  deposit: number
  available: boolean
  fullyBooked?: boolean
  comingSoon?: boolean
  operationalStatus?: CarOperationalStatus
  type: string
  gearbox: string
  aircon: boolean
  image?: string
  seats: number
  doors: number
  fuelPolicy: string
  mileage: number
  cancellation: number
  amendments: number
  theftProtection: number
  collisionDamageWaiver: number
  fullInsurance: number
  additionalDriver: number
  range: string
  multimedia: string[]
  rating?: number
  co2?: number
  tankCapacityLitres?: number
  blockOnPay?: boolean
  // GA-PAR-08: financing block + document expiry dates (all optional)
  financing?: CarFinancingPayload | null
  insuranceExpiryDate?: Date | string | null
  technicalInspectionExpiryDate?: Date | string | null
  vignetteExpiryDate?: Date | string | null
  // 26 Dec 2026 adjusted C: paper amounts + GPS expiry on the car.
  // Amount + expiry together auto-create/update the yearly recurrent
  // obligation for that paper (backend sync, idempotent).
  insuranceAmount?: number | null
  vignetteAmount?: number | null
  technicalInspectionAmount?: number | null
  gpsAmount?: number | null
  gpsExpiryDate?: Date | string | null
  // 26 Dec 2026: the Other paper row expiry, saved on the car like
  // the dated papers (it used to live only in the upload row).
  otherDocumentExpiryDate?: Date | string | null
  // Scorecard #17: garage block (all optional); null clears it on update.
  garage?: CarGaragePayload | null
  // Scorecard #18: service state (all optional); null clears it on update.
  service?: CarServicePayload | null
}

export interface UpdateCarPayload extends CreateCarPayload {
  _id: string
}

export interface CarSpecs {
  aircon?: boolean,
  moreThanFourDoors?: boolean,
  moreThanFiveSeats?: boolean,
}

// R13-CX-07 — server-side sort for the customer search: the client
// used to sort only the loaded page, which breaks once the fleet
// exceeds one page. '' means the server default (dailyPrice asc).
export type CarSortKey = '' | 'price-asc' | 'price-desc' | 'rating'

export interface GetCarsPayload {
  suppliers?: string[]
  carSpecs?: CarSpecs
  carType?: string[]
  gearbox?: string[]
  mileage?: string[]
  fuelPolicy?: string[]
  deposit?: number
  availability?: string[]
  // Fleet statuses (scorecard #15): one of the four derived statuses;
  // absent means no status filter (all cars).
  fleetStatus?: CarFleetStatus
  pickupLocation?: string
  ranges?: string[]
  multimedia?: string[]
  rating?: number
  seats?: number
  sort?: CarSortKey
  includeAlreadyBookedCars?: boolean
  includeComingSoonCars?: boolean
  from?: Date
  to?: Date
}

export interface SignUpPayload {
  email: string
  password: string
  fullName: string
  phone?: string
  language: string
  active?: boolean
  verified?: boolean
  blacklisted?: boolean
  type?: string
  avatar?: string
  birthDate?: number | Date
}

export type Contract = { language: string, file: string | null }

export interface CreateUserPayload {
  /** Optional for a phone-only walk-in client (phone required then);
   * never an invented address. Login accounts always carry one. */
  email?: string
  phone: string
  /** Client WhatsApp; empty/absent defaults to the phone server-side. */
  whatsappNumber?: string
  location: string
  bio: string
  fullName: string
  type?: string
  avatar?: string
  birthDate?: number | Date
  language?: string
  password?: string
  verified?: boolean
  blacklisted?: boolean
  payLater?: boolean
  supplier?: string
  contracts?: Contract[]
  licenseRequired?: boolean
  minimumRentalDays?: number
  license?: string
  priceChangeRate?: number
  supplierCarLimit?: number
  /** R30: public storefront visibility; absent = listed (seed supplier identity hidden). */
  publiclyListed?: boolean
  notifyAdminOnNewCar?: boolean
  ice?: string
  registreCommerce?: string
  identifiantFiscal?: string
  patente?: string
  rib?: string
  fiscalAddress?: string
  city?: string
  vatEnabled?: boolean
  vatRate?: number
  cinNumber?: string
  cinExpiry?: string | Date | null
  passportNumber?: string
  passportExpiry?: string | Date | null
  licenseNumber?: string
  licenseExpiry?: string | Date | null
  clientType?: ClientType | string
  clientStatus?: ClientStatus | string
  /** F5b (W2-18): company-client fields (clientType=Company only;
   * `companyName` is required for company clients). */
  companyName?: string
  companyRegistration?: string
  companyContactName?: string
  /** Car-Pro R2 (P1.6): company client's ICE (15 digits), printed on
   *  invoices/devis from the issue-time snapshot. Optional. */
  companyIce?: string
  /** F5b (W2-05): consent. `consentAt` is server-derived (see
   * clientIdentity.consentAtForTransition) and is never accepted from
   * a payload — it is deliberately absent from this interface. */
  consentGiven?: boolean
  consentScope?: string[]
}

export interface UpdateUserPayload extends CreateUserPayload {
  _id: string
  enableEmailNotifications?: boolean
  /** Admin/owner deactivation toggle (never self-service). */
  active?: boolean
}

export interface ChangePasswordPayload {
  _id: string
  password: string
  newPassword: string
  strict: boolean
}

export interface ActivatePayload {
  userId: string
  token: string
  password: string
}

export interface ValidateEmailPayload {
  email: string
  appType?: AppType
}

export enum SocialSignInType {
  Facebook = 'facebook',
  Apple = 'apple',
  Google = 'google'
}

export interface SignInPayload {
  // R35 (gap-hunt #1): optional TOTP/recovery code riding the
  // password sign-in for an enrolled account. Without it, an
  // enrolled sign-in answers { twoFactorRequired, challengeToken }.
  twoFactorCode?: string
  email?: string
  password?: string
  stayConnected?: boolean
  mobile?: boolean
  fullName?: string
  avatar?: string
  accessToken?: string
  socialSignInType?: SocialSignInType
}

export interface ResendLinkPayload {
  email?: string
}

export interface UpdateEmailNotificationsPayload {
  _id: string
  // GA-PAR-13: both fields are partial-PUT — an omitted field keeps its
  // stored value (the pre-PAR-13 payload always carried the master, and
  // that behaviour is unchanged for callers that send it).
  enableEmailNotifications?: boolean
  emailNotificationCategories?: EmailNotificationCategories
}

export interface UpdateLanguagePayload {
  id: string
  language: string
}

export interface ValidateSupplierPayload {
  fullName: string
}

export interface ValidateLocationPayload {
  language: string
  name: string
}

export interface ValidateCountryPayload {
  language: string
  name: string
}

export interface UpdateStatusPayload {
  ids: string[]
  status: string
  // Wave 2.8 (C13) — reason required when reactivating a Cancelled
  // booking (3-1000 chars).
  reason?: string
}

export interface User {
  _id?: string
  supplier?: User | string
  fullName: string
  email?: string
  phone?: string
  password?: string
  birthDate?: Date
  verified?: boolean
  verifiedAt?: Date
  active?: boolean
  deactivatedAt?: Date
  language?: string
  enableEmailNotifications?: boolean
  emailNotificationCategories?: EmailNotificationCategories
  avatar?: string
  bio?: string
  location?: string
  type?: string
  blacklisted?: boolean
  payLater?: boolean
  whatsappNumber?: string
  accessToken?: string
  checked?: boolean
  customerId?: string
  carCount?: number
  contracts?: Contract[]
  licenseRequired?: boolean
  license?: string | null
  minimumRentalDays?: number
  priceChangeRate?: number
  supplierCarLimit?: number
  /** R30: public storefront visibility; absent = listed (seed supplier identity hidden). */
  publiclyListed?: boolean
  notifyAdminOnNewCar?: boolean
  isSocial?: boolean
  ice?: string
  registreCommerce?: string
  identifiantFiscal?: string
  patente?: string
  rib?: string
  fiscalAddress?: string
  city?: string
  vatEnabled?: boolean
  vatRate?: number
  /** GA-PAR-14: agency stamp filename in the private contracts store. */
  stampFile?: string
  /** GA-Q4-1: per-agency editable contract terms (FR + AR). */
  contractTermsFr?: string
  contractTermsAr?: string
  /** Car-Pro R2 (P1.12): document print settings (supplier records). */
  printSettings?: PrintSettings
  cinNumber?: string
  cinExpiry?: Date
  passportNumber?: string
  passportExpiry?: Date
  licenseNumber?: string
  licenseExpiry?: Date
  clientType?: ClientType | string
  clientStatus?: ClientStatus | string
  companyName?: string
  companyRegistration?: string
  companyContactName?: string
  companyIce?: string
  consentGiven?: boolean
  consentAt?: Date | null
  consentScope?: string[]
  clientDocuments?: ClientDocument[]
  clientDocumentsCount?: number
  balanceDue?: number
  /** F5b (W2-04): per-row document flags (customer rows only). */
  documentsMissing?: boolean
  documentsExpired?: boolean
  /** Opfix26 C: stored phone present but not diallable (too short/invalid). */
  phoneInvalid?: boolean
  /** GA-PAR-22: trash / restore (client rows only — see backend models/User.ts). */
  deletedAt?: Date | null
  deletedBy?: string | User
  deletedByName?: string
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
  /** R35 (gap-hunt #11): last successful sign-in, when exposed. */
  lastLoginAt?: Date | string | null
  /** R35 (gap-hunt #11): no sign-in for >90 days (Team list flag). */
  dormant?: boolean
}

export interface Option {
  _id: string
  name?: string
  image?: string
}

export interface LocationValue {
  _id?: string
  language: string
  value?: string
}

export interface ParkingSpot {
  _id?: string
  longitude: number | string
  latitude: number | string
  name?: string
  values?: LocationValue[]
}

export interface Location {
  _id: string
  country?: Country
  longitude?: number
  latitude?: number
  name?: string
  values?: LocationValue[]
  image?: string
  parkingSpots?: ParkingSpot[]
  supplier?: User
  parentLocation?: Location
}

export interface Country {
  _id: string
  name?: string
  values?: LocationValue[]
  supplier?: User
}

export interface CountryInfo extends Country {
  locations?: Location[]
}

export interface UpsertCountryPayload {
  names: CountryName[]
  supplier?: string
}

export interface DateBasedPrice {
  _id?: string
  startDate: Date | null
  endDate: Date | null
  dailyPrice: number | string
}

/**
 * R9-61 - one reserved period of a car, as returned by
 * GET /api/car/:id/reserved-periods: what the date pickers show as
 * already taken. Dates arrive as ISO strings over JSON.
 */
export interface CarReservedPeriod {
  from: string
  to: string
  status: BookingStatus
  reference?: string
}

export interface Car {
  _id: string
  name: string
  licensePlate?: string
  supplier: User
  minimumAge: number
  locations: Location[]
  // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance
  // policy (all optional). `odometerKm` is the car's current odometer
  // reading — NOT `mileage`, which is the km/day rental allowance.
  make?: string
  model?: string
  year?: number
  odometerKm?: number
  /** R10-C15 — where the car was last left (handover stamps the pickup
   * location, return stamps the drop-off location) + when. */
  lastKnownLocation?: string | Location
  lastKnownLocationAt?: Date
  /** R10-C11 — flat one-way fee for this agency, attached by getCar (not stored on the car). */
  oneWayFee?: number
  insuranceProvider?: string
  insuranceType?: CarInsuranceType
  franchiseAmount?: number
  franchiseReducedAmount?: number
  franchiseBuybackDailyRate?: number
  insurancePolicyNumber?: string
  // F5b (W2-14): additional gallery photos beyond the cover `image`
  // (the cover stays `image` for backwards compatibility) and the
  // privately stored car documents.
  images?: string[]
  /** Labelled front/rear/left/right photos; values are filenames
   * that also live in `images[]` above. */
  imageSlots?: CarImageSlots
  documents?: CarDocument[]

  // price fields
  dailyPrice: number
  discountedDailyPrice: number | null
  hourlyPrice: number | null
  discountedHourlyPrice: number | null
  biWeeklyPrice: number | null
  discountedBiWeeklyPrice: number | null
  weeklyPrice: number | null
  discountedWeeklyPrice: number | null
  monthlyPrice: number | null
  discountedMonthlyPrice: number | null

  // date based price fields
  isDateBasedPrice: boolean
  dateBasedPrices: DateBasedPrice[]

  deposit: number
  available: boolean
  fullyBooked?: boolean
  comingSoon?: boolean
  // Fleet statuses (scorecard #15): operator-set state; absent on legacy
  // docs (reads as inService). `fleetStatus` is the server-derived
  // display status attached by getCars (never stored).
  operationalStatus?: CarOperationalStatus
  fleetStatus?: CarFleetStatus
  type: CarType
  gearbox: GearboxType
  aircon: boolean
  image?: string
  seats: number
  doors: number
  fuelPolicy: FuelPolicy
  mileage: number
  cancellation: number
  amendments: number
  theftProtection: number
  collisionDamageWaiver: number
  fullInsurance: number
  additionalDriver: number
  range: string
  multimedia: CarMultimedia[] | undefined
  rating?: number
  ratingCount?: number
  trips: number
  co2?: number
  tankCapacityLitres?: number
  blockOnPay?: boolean
  // GA-PAR-08: financing block + document expiry dates (all optional).
  // GA-PAR-09 reads financing.nextDueDate / financing.remainingAmount for
  // the credit-due card and the three expiry dates for the
  // expiring-documents card, straight from this payload shape.
  financing?: CarFinancing
  // 22 Dec 2026 arrears: derived, never stored - sum of the car's
  // recorded Loan payment expenses, attached by getCars/getCar so the
  // dashboard credit queue can show real arrears (financingSchedule's
  // recordedPaidAmount). Absent = not attached by that endpoint.
  financingPaidAmount?: number
  // 26 Dec 2026 (lane A): agency-only paper rows from getCar.
  paperRows?: CarPaperRow[]
  insuranceExpiryDate?: Date
  technicalInspectionExpiryDate?: Date
  vignetteExpiryDate?: Date
  insuranceAmount?: number
  vignetteAmount?: number
  technicalInspectionAmount?: number
  gpsAmount?: number
  gpsExpiryDate?: Date
  otherDocumentExpiryDate?: Date
  // Scorecard #17: garage block (all optional, informational only — see
  // CarGarage above; never drives booking behaviour).
  garage?: CarGarage
  // Scorecard #18: service state — oil/filter change km (all optional,
  // informational only — see CarService above; never drives booking
  // behaviour). A due badge in the admin list is a pure display
  // comparison of these fields against the car's current mileage.
  service?: CarService
  /** GA-PAR-22: trash / restore (see backend models/Car.ts). */
  deletedAt?: Date | null
  // Opfix27 C: attached by getCars/getCar (never stored). True when
  // the car's supplier user no longer exists - the row carries a
  // placeholder supplier ({ _id: orphan id, fullName: '' }) and the
  // admin list labels it instead of hiding the live car.
  supplierMissing?: boolean
  // Opfix27 C: attached by getCars/getCar (never stored). True when
  // the car has neither name nor license plate, so the admin list
  // shows a placeholder label instead of a blank card.
  identityMissing?: boolean
  deletedBy?: string | User
  deletedByName?: string
  deleteReason?: string
  trashHistory?: TrashHistoryRow[]
  [propKey: string]: any
}

/**
 * F4 / W1 #7 — a dispute raised against a contract charge or inspection
 * record (roadmap §3). A metadata flag only: it never edits the
 * record's evidence. Open while `resolvedAt` is absent; resolving
 * stamps who/when and the resolution. An open dispute blocks
 * `complete`.
 */
export interface ContractDispute {
  reason: string
  raisedBy?: string | User
  raisedAt: Date
  resolvedAt?: Date
  resolvedBy?: string | User
  resolution?: string
}

/** F4 / W1 #7 — raise a dispute on a charge/inspection record. */
export interface DisputeContractRecordPayload {
  reason: string
}

/** F4 / W1 #7 — resolve an open dispute. */
export interface ResolveContractDisputePayload {
  resolution: string
}

export interface ContractCharge {
  _id?: string
  supplier: string | User
  booking: string | Booking
  inspection?: string | ContractInspection
  type: ContractChargeType
  reason: string
  amount: number
  currency: string
  status: ApprovalDecision
  requestedBy?: string | User
  decidedBy?: string | User
  decidedAt?: Date
  decisionNote?: string
  // Wave 2.4 — when the deposit settlement paid this charge (2.4
  // "unsettled" means settledAt is unset).
  settledAt?: Date
  /** F4 / W1 #7 — dispute flag (open while resolvedAt is absent). */
  dispute?: ContractDispute
  createdAt?: Date
  updatedAt?: Date
}

export interface ContractSnapshot {
  _id?: string
  supplier: string | User
  booking: string | Booking
  version: number
  pdfFile: string
  contentHash: string
  generatedAt: Date
  /** GA-PAR-14: the snapshot was generated with the agency stamp requested. */
  withStamp?: boolean
  createdAt?: Date
}

/** B NEW-B02 (W4b) — why one unlinked posted rent payment is not on its invoice. */
export type HeldRentReason = 'linkedElsewhere' | 'aboveThreshold' | 'noIssuedInvoice' | 'unlinked'

export interface HeldRentPayment {
  id: string
  /** Signed amount (a debit / refund nets against the held rent, same rule as heldRentAmount). */
  amount: number
  direction: RentalPaymentDirection
  date: string
  method: RentalPaymentMethod
  reason: HeldRentReason
  /** The other invoice's number, when reason is linkedElsewhere. */
  linkedInvoice?: string
}

export interface Invoice {
  _id?: string
  supplier: string | User
  booking: string | Booking
  /** R16 P3-6 — the quote this invoice was converted from, when it
   * came through quote conversion. Lets a convert retry recognise
   * its own invoice and finish marking the quote converted. */
  sourceQuote?: string
  number?: string
  status: InvoiceStatus
  currency: string
  subtotal: number
  taxAmount: number
  taxRate?: number | null
  /** F7 / W3 B-3 — true when the tax was set by an explicit override
   * (manual taxAmount, or a quote's verbatim tax) rather than computed
   * from the supplier's configured VAT rate. The HT-vs-TTC basis is
   * still an open ADR-001 decision; the flag only records provenance. */
  taxOverride?: boolean
  taxIncluded?: boolean
  total: number
  paidAmount?: number
  paymentStatus?: 'unpaid' | 'partial' | 'paid'
  /** GH-29 - posted rent for the contract that is not linked to this invoice
   *  (above-threshold: awaiting approval / manual link). Computed on read,
   *  never stored. */
  heldRentAmount?: number
  /** B NEW-B02 (W4b) — the unlinked posted rent payments behind
   * heldRentAmount, each with the reason it is not linked. Computed
   * on read, never stored. */
  heldRentPayments?: HeldRentPayment[]
  /** OpFix25 A — invoice received truth, computed on read: linked
   * money (paidAmount), unlinked posted rent on the booking, their
   * total, and the payment state derived from that total, so a paid
   * booking never reads Unpaid / Received 0. */
  linkedReceivedAmount?: number
  unlinkedReceivedAmount?: number
  totalReceivedOnBooking?: number
  derivedPaymentStatus?: 'unpaid' | 'partial' | 'paid'
  receivedNotLinked?: boolean
  payments?: string[]
  // F7 / W3 B-2 — what the invoice looked like when it was voided.
  // Voiding clears paidAmount / paymentStatus / payments (see
  // voidInvoice); the snapshot keeps the record of what was paid
  // before the void, so a voided invoice never shows a stale paid
  // status and the money is never silently forgotten.
  voidedPaidAmount?: number
  voidedPaymentStatus?: 'unpaid' | 'partial' | 'paid'
  // F7 / W3 B-4 — delivery log (status tracking ONLY: no sending is
  // built — SMTP/Resend is owner-decision pending, SMS/WhatsApp
  // adapters are gated). One entry per recorded delivery.
  deliveries?: Array<{ channel: InvoiceDeliveryChannel, at: Date, by?: string | User }>
  // F7 / W3 B-5 — log of payments unlinked from this invoice.
  unlinkLog?: Array<{ payment: string, reason: string, at: Date, by?: string | User }>
  issuedAt?: Date
  issuedBy?: string | User
  voidedAt?: Date
  voidedBy?: string | User
  voidReason?: string
  /** GH-25 - fiscal-identity snapshot taken at issue time (see Invoice model).
   *  Values copied byte-identical from the supplier record; absent values
   *  stay absent. */
  fiscalIdentity?: {
    ice?: string
    registreCommerce?: string
    identifiantFiscal?: string
    patente?: string
    rib?: string
    fiscalAddress?: string
    city?: string
  }
  /** Car-Pro R2 (P1.6) - client identity snapshot at issue time: the
   *  printed client/company/ICE never changes when the client record
   *  is edited later. Absent on invoices issued before this field. */
  clientSnapshot?: {
    name?: string
    companyName?: string
    companyIce?: string
    cinNumber?: string
  }
  createdAt?: Date
  updatedAt?: Date
}

/** F7 / W3 B-4 — invoice delivery channels (tracking only, no sending). */
export enum InvoiceDeliveryChannel {
  Print = 'print',
  Email = 'email',
  Whatsapp = 'whatsapp',
}

export interface RecordInvoiceDeliveryPayload { channel: InvoiceDeliveryChannel }
export interface UnlinkInvoicePaymentPayload { payment: string, reason: string }

export interface CreateInvoicePayload { booking: string; taxAmount?: number }
export interface VoidInvoicePayload { reason: string }

export interface QuoteClientSnapshot {
  name?: string
  phone?: string
  cinNumber?: string
  /** Car-Pro R2 (P1.6): free-entry company client on a devis. */
  companyName?: string
  companyIce?: string
}

export interface Quote {
  _id?: string
  supplier: string | User
  number?: string
  status: QuoteStatus
  currency: string
  subtotal: number
  taxAmount: number
  taxRate?: number | null
  /** True when the entered price was TTC (VAT included) and subtotal/tax were derived from it. */
  taxIncluded?: boolean
  total: number
  booking?: string | Booking
  client?: string | User
  clientSnapshot?: QuoteClientSnapshot
  car?: string | Car
  carLabel?: string
  days?: number
  dailyRate?: number
  convertedInvoice?: string | Invoice
  createdBy?: string | User
  issuedBy?: string | User
  createdAt?: Date
  updatedAt?: Date
}

export interface CreateQuotePayload {
  supplier?: string
  booking?: string
  client?: string
  clientSnapshot?: QuoteClientSnapshot
  car?: string
  carLabel?: string
  days?: number
  dailyRate?: number
  subtotal?: number
  taxAmount?: number
  /** Explicit VAT rate percent (0-100); wins over the agency VAT setting. */
  taxRate?: number
  /** True: entered subtotal/days-rate amount is TTC, HT+TVA are derived. */
  taxIncluded?: boolean
  currency?: string
}

export interface UpdateQuotePayload {
  booking?: string | null
  client?: string | null
  clientSnapshot?: QuoteClientSnapshot
  car?: string | null
  carLabel?: string
  days?: number
  dailyRate?: number
  subtotal?: number
  taxAmount?: number
  taxRate?: number
  taxIncluded?: boolean
  currency?: string
}

export interface ConvertQuotePayload {
  booking?: string
}

export interface ConvertQuoteResult {
  quote: Quote
  invoice: Invoice
}

/** Car-Pro R2 (P1.12) - document print settings, safe subset. */
export interface PrintSettings {
  maskPrices?: boolean
  copies?: number
  reviewLink?: string
  footerCode?: string
}

/** Car-Pro R2 (P2.1) - traffic fine (contravention) workflow. */
export enum FineStatus {
  Recorded = 'recorded',
  Matched = 'matched',
  // R4 canonical union (lane 7db66cea): driver designated on NARSA
  // Infractions PRO within the 30-day window; client pays the
  // authority directly, no recharge charge, terminal for the agency.
  Designated = 'designated',
  Recharged = 'recharged',
  Paid = 'paid',
  Dismissed = 'dismissed',
}

export interface Fine {
  _id?: string
  supplier: string | User
  car: string | Car
  plateSnapshot?: string
  occurredAt: Date
  amount: number
  currency: string
  reference?: string
  documentRef?: string
  note?: string
  status: FineStatus
  booking?: string | Booking
  client?: string | User
  clientSnapshot?: { name?: string, phone?: string, companyName?: string, companyIce?: string }
  rechargeCharge?: string
  paymentDeadline?: Date
  paidAt?: Date
  dismissedReason?: string
  place?: string
  notificationDate?: Date
  designatedAt?: Date
  designatedBy?: string
  designationProof?: string
  /** Admin fee added to the recharge (default 0, owner decision). */
  adminFee?: number
  /** Agency-paid expense leg (MaintenanceExpense, type fines). */
  expense?: string
  /** Computed on read: deadline passed and the fine is still open. */
  overdue?: boolean
  /** Computed on read: -10/-3/-1/overdue designation alert ladder. */
  alertLevel?: 'none' | 'd10' | 'd3' | 'd1' | 'overdue'
  daysToDeadline?: number
  /** Computed: open fine on a booking whose caution is unsettled. */
  depositHoldWarning?: boolean
  alreadyRecorded?: boolean
  createdAt?: Date
  updatedAt?: Date
}

export interface CreateFinePayload {
  supplier?: string
  /** Car id, or omit and give the plate printed on the avis. */
  car?: string
  plate?: string
  place?: string
  notificationDate?: string
  adminFee?: number
  occurredAt: string
  amount: number
  currency?: string
  reference?: string
  documentRef?: string
  note?: string
  paymentDeadline?: string
  idempotencyKey?: string
}

export interface FineBookingSuggestion {
  booking: string
  reference?: string
  from: Date
  to: Date
  status?: string
  driverName?: string
  driverPhone?: string
  companyName?: string
  /** True when the fine time falls inside the rental window. */
  insideWindow: boolean
}

/** GA-PAR-07 — apporteur (business referrer) record. */
export interface Agent {
  _id?: string
  supplier: string | User
  name: string
  phone?: string
  type: AgentType
  commissionMode: CommissionMode
  commissionValue: number
  active: boolean
  notes?: string
  /** Server-computed payable − settled: the only settleable balance (list/get enrichment). Negative = clawback owed back. */
  due?: number
  /** Server-computed Σ re-rated accrued commissions (on booking, before collection). */
  accrued?: number
  /** Server-computed Σ accrued unlocked in proportion to rent collected, before settlements. */
  payable?: number
  /** Server-computed Σ settlements recorded (history, never rewritten). */
  settled?: number
  /** Server-computed Σ rental totals of the bookings carrying this agent. */
  rentalBrought?: number
  createdAt?: Date
  updatedAt?: Date
}

export interface CreateAgentPayload {
  supplier?: string
  name: string
  phone?: string
  type?: AgentType
  commissionMode?: CommissionMode
  commissionValue?: number
  active?: boolean
  notes?: string
}

export interface UpdateAgentPayload {
  name?: string
  phone?: string
  type?: AgentType
  commissionMode?: CommissionMode
  commissionValue?: number
  active?: boolean
  notes?: string
}

/** GA-PAR-07 — one settlement payment recorded against an agent. */
export interface AgentSettlement {
  _id?: string
  supplier: string | User
  agent: string | Agent
  amount: number
  method: AgentSettlementMethod
  confirmedBy?: string | User
  confirmedAt?: Date
  note?: string
  bookingRefs?: string[]
  createdAt?: Date
  updatedAt?: Date
  idempotencyKey?: string
}

export interface SettleAgentPayload {
  amount: number
  method: AgentSettlementMethod
  note?: string
  idempotencyKey?: string
}

export interface SettleAgentResult {
  settlement: AgentSettlement
  /** Payable − settled after this settlement. */
  due: number
  accrued?: number
  payable?: number
  settled?: number
}

/** GA-PAR-13 — reminder template-chip categories (scorecard #30). */
export enum ReminderCategory {
  Rent = 'rent',
  OilChange = 'oilChange',
  Insurance = 'insurance',
  Visite = 'visite',
  CallClient = 'callClient',
  Custom = 'custom',
}

/** GA-PAR-13 — what a reminder is linked to (agency-scoped, validated). */
export enum ReminderLinkType {
  None = 'none',
  Car = 'car',
  Client = 'client',
}

/** GA-PAR-13 — recurrence kinds; `custom` carries `intervalDays >= 1`. */
export enum ReminderRecurrenceKind {
  Once = 'once',
  Weekly = 'weekly',
  Monthly = 'monthly',
  Yearly = 'yearly',
  Custom = 'custom',
}

export interface ReminderRecurrence {
  kind: ReminderRecurrenceKind
  intervalDays?: number
}

export interface ReminderChannels {
  inApp: boolean
  email: boolean
  push: boolean
}

/** GA-PAR-13 — agency reminder (scorecard #30). */
export interface Reminder {
  _id?: string
  supplier: string | User
  title: string
  note?: string
  category: ReminderCategory
  linkType: ReminderLinkType
  car?: string | Car
  client?: string | User
  recurrence: ReminderRecurrence
  firstDueAt: Date | string
  notifyAheadHours: number[]
  channels: ReminderChannels
  active: boolean
  nextDueAt?: Date | string
  lastFiredAt?: Date | string
  createdBy?: string | User
  createdAt?: Date
  updatedAt?: Date
}

export interface CreateReminderPayload {
  supplier?: string
  title: string
  note?: string
  category?: ReminderCategory
  linkType?: ReminderLinkType
  car?: string | null
  client?: string | null
  recurrence?: ReminderRecurrence
  firstDueAt: Date | string
  notifyAheadHours?: number[]
  channels?: Partial<ReminderChannels>
  active?: boolean
}

export interface UpdateReminderPayload {
  title?: string
  note?: string
  category?: ReminderCategory
  linkType?: ReminderLinkType
  car?: string | null
  client?: string | null
  recurrence?: ReminderRecurrence
  firstDueAt?: Date | string
  notifyAheadHours?: number[]
  channels?: Partial<ReminderChannels>
  active?: boolean
}

/** GA-PAR-13 — one claimed firing of an occurrence at one offset. */
export interface ReminderFiring {
  _id?: string
  supplier: string | User
  reminder: string | Reminder
  occurrenceAt: Date | string
  offsetHours: number
  firedAt: Date | string
  inAppCount?: number
  emailCount?: number
  pushCount?: number
  createdAt?: Date
  updatedAt?: Date
}

/** GA-PAR-17 — reports channel scope (dictionary v2026-11-11.2):
 * cash = method cash; bank = methods bankTransfer + card; other /
 * method-less payments belong to neither scope. */
export enum ReportScope {
  All = 'all',
  Cash = 'cash',
  Bank = 'bank',
}

/** GA-PAR-14 — reports builder grouping (scorecard #40). */
export enum ReportGroupBy {
  Day = 'day',
  Week = 'week',
  Month = 'month',
  Car = 'car',
}

/** GA-PAR-14 — saved reports-builder view config. */
export interface ReportViewConfig {
  from?: string
  to?: string
  periodPreset?: string
  carId?: string
  groupBy: ReportGroupBy
  compare: boolean
  // F7 / W3 R-5 — the cash/bank channel scope this view was saved
  // with; applying the view restores it (it used to force scope All).
  scope?: ReportScope
}

/** GA-PAR-14 — saved reports-builder view (owned by one user). */
export interface ReportView {
  _id?: string
  supplier: string | User
  user: string | User
  name: string
  config: ReportViewConfig
  createdAt?: Date
  updatedAt?: Date
}

export interface CreateReportViewPayload {
  supplier?: string
  name: string
  config: ReportViewConfig
}

export interface UpdateReportViewPayload {
  supplier?: string
  name?: string
  config?: ReportViewConfig
}

/** GA-PAR-14 — one reports-builder result row.
 * F7 / W3 R-7 — `net` is CASH-basis (collected − paidExpenses);
 * `netAccrued` is the accrual figure (collected − expenses). */
export interface ReportBuilderRow {
  key: string
  carId?: string
  /** OpFix25 A — human car label (trashed marked, deleted named);
   * never fall back to the raw carId. */
  carName?: string
  carTrashed?: boolean
  contractAmount: number
  collected: number
  /** R3 B3 — net posted Charge+ChargeCash (kept deposit + charge cash). */
  collectedCharges?: number
  /** R3 B3 — collected + collectedCharges: can reach 100% of contract. */
  collectedTrue?: number
  remaining: number
  expenses: number
  /** F7 / W3 R-7 — Σ MaintenanceExpense.paidAmount for the row. */
  paidExpenses: number
  net: number
  netAccrued: number
  bookingsCount: number
  occupancyPct?: number
}

export interface ReportBuilderTotals {
  contractAmount: number
  collected: number
  collectedCharges?: number
  collectedTrue?: number
  collectionRateTruePct?: number | null
  /** R3 B3 — charge income that is NEW money (non-Adjustment Charge/
   * ChargeCash net of refunds); Adjustment credits settle a contract
   * (rate) but are not new revenue. */
  chargeIncome?: number
  netTrue?: number
  netAccruedTrue?: number
  /** OpFix25 A — posted rent of trashed bookings, excluded from
   * collected; reconciliation only. */
  trashedCollected?: number
  remaining: number
  expenses: number
  /** F7 / W3 R-7 — Σ MaintenanceExpense.paidAmount for the period. */
  paidExpenses: number
  net: number
  netAccrued: number
  /** F7 / W3 R-7 — expenses whose paidAmount is null (untracked). */
  untrackedExpenses: number
  untrackedExpenseAmount: number
  bookingsCount: number
  occupancyPct?: number
}

export interface ReportDelta {
  current: number
  previous: number
  delta: number
  deltaPct: number | null
}

/** GA-PAR-14 — reports builder result (dictionary v2026-11-11.1). */
export interface ReportBuilderResult {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  from: string
  to: string
  groupBy: ReportGroupBy
  scope: ReportScope
  carId?: string
  rows: ReportBuilderRow[]
  totals: ReportBuilderTotals
  foreignTotals?: ForeignCurrencyTotals[]
  comparison?: {
    previousFrom: string
    previousTo: string
    previousTotals: ReportBuilderTotals
    deltas: Record<string, ReportDelta>
  }
}


/** R30 — fleet occupancy / per-car analytics (GET /api/reports/fleet-analytics). */
export interface FleetAnalyticsCarRow {
  carId: string
  carName: string
  bookingsCount: number
  rentedDaysRaw: number
  rentedDays: number
  occupancyPct: number
  contractAmount: number
  collected: number
  remaining: number
  expenses: number
  paidExpenses: number
  net: number
  netAccrued: number
}

export interface FleetAnalyticsResult {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  from: string
  to: string
  periodDays: number
  fleetSize: number
  availableCarDays: number
  rentedCarDays: number
  fleetOccupancyPct: number | null
  idleCars: number
  rows: FleetAnalyticsCarRow[]
  /** OpFix25 A — live bookings/expenses on trashed/deleted cars:
   * in periodTotals, out of fleet rows and the denominator. */
  excludedTrashedCar?: { bookingsCount: number, contractAmount: number, collected: number, expenses: number }
  periodTotals?: ReportBuilderTotals
  foreignTotals?: ForeignCurrencyTotals[]
  totals: {
    bookingsCount: number
    contractAmount: number
    collected: number
    remaining: number
    expenses: number
    paidExpenses: number
    net: number
    netAccrued: number
  }
}

/** R30 — monthly owner value summary (GET /api/reports/monthly-value), the renewal proof. */
export interface MonthlyValueSummary {
  bookings: number
  contractAmount: number
  collected: number
  collectedCharges?: number
  collectedTrue?: number
  collectionRateTruePct?: number | null
  foreignTotals?: ForeignCurrencyTotals[]
  trashedCollected?: number
  remaining: number
  expenses: number
  paidExpenses: number
  net: number
  fleetSize: number
  fleetOccupancyPct: number | null
  rentedCarDays: number
  availableCarDays: number
  idleCars: number
}

export interface MonthlyValueResult {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  month: string
  previousMonth: string
  current: MonthlyValueSummary
  previous: MonthlyValueSummary
  deltas: {
    bookings: { delta: number, deltaPct: number | null }
    collected: { delta: number, deltaPct: number | null }
    net: { delta: number, deltaPct: number | null }
    fleetOccupancyPct: { delta: number | null }
  }
  topCar: { carId: string, carName: string, collected: number, occupancyPct: number, bookingsCount: number } | null
}

/** GA-PAR-14 — drill-down contributing records for one builder scope. */
export interface ReportDrilldownResult {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  from: string
  to: string
  groupBy: ReportGroupBy
  carId?: string
  bucket?: string
  // F7 / W3 R-5 — the scope the drill-down was computed under.
  scope: ReportScope
  limit: number
  bookings: Array<{ id: string, reference: string | null, carId: string, from: string, to: string, contractAmount: number, collected: number, collectedCharges?: number, collectedTrue?: number, currency?: string, remaining: number }>
  payments: Array<{ id: string, bookingId: string, date: string, amount: number, currency?: string, purpose?: string }>
  expenses: Array<{ id: string, carId: string, date: string, amount: number }>
  truncated: { bookings: boolean, payments: boolean, expenses: boolean }
}

/** GA-PAR-09 Phase B / GA-PAR-14 — dashboard period aggregate. */
/** GA-PAR-17 — payments collections summary (dictionary v2026-11-15.1). */
export interface CollectionsSummary {
  metricDictionaryVersion: string
  currency: string
  contractAmount: number
  collected: number
  /** OpFix25 A — trashed bookings' posted rent, excluded from
   * collected/rate/postedNetTotal; reconciliation only. The rate is
   * never capped and shares collected's live universe. */
  trashedCollected?: number
  remaining: number
  collectionRatePct: number | null
  /** R3 B3 — (rent + charge credits) / contractAmount; reaches 100%
   * when damage is paid cash or kept from the caution. Never capped. */
  collectedCharges?: number
  collectedTrue?: number
  collectionRateTruePct?: number | null
  bookingsCount: number
  baseBookingsCount?: number
  foreignTotals?: ForeignCurrencyTotals[]
  // R18 — net posted RENT only (purpose rent/legacy null), base
  // currency only, bookings not Void/Cancelled, debits negative.
  postedNetTotal: number
  // R18 — deposits held, same universe; never in rent total. B2:
  // cautions still refundable-held per booking (settled/disposed/
  // cancelled hold 0, manual keeps reduce held), not the raw net
  // Deposit leg, which equals the kept amount after settlement.
  depositsHeldTotal: number
}

export interface DashboardSummary {
  metricDictionaryVersion: string
  currency: string
  timezone: string
  from: string
  to: string
  scope: ReportScope
  contractAmount: number
  collected: number
  collectedCharges?: number
  collectedTrue?: number
  collectionRateTruePct?: number | null
  foreignTotals?: ForeignCurrencyTotals[]
  trashedCollected?: number
  remaining: number
  contracts: number
  // F8 / W5 D3 + D4 — server-side fleet counts, exact at any scale:
  // total live cars, cars available right now (flag + in service and
  // NOT out on a live booking overlapping now), and cars on rent.
  fleet: { total: number, available: number, onRent: number }
  // F8 / W5 D4 — server-side count of expiring documents (same rule
  // as the documents widget): exact total, while the widget's list
  // stays capped at 10 rows.
  documentsExpiring: number
  // R5 dashboard scale (29 Dec 2026) — remaining cards from the same
  // server aggregate, exact at any scale; the dashboard no longer
  // fetches the full payments/cash/schedules lists. Optional so an
  // older backend answer still renders (cards show their error
  // state, never a client recomputation).
  /** Expiring-document rows, soonest first, capped at 10 for display;
   * documentsExpiring above stays the exact total. `kind` names the
   * paper so the client can label it in the UI language; schedule
   * rows carry their stored title instead. */
  documents?: DashboardDocumentRow[]
  documentsUseSchedules?: boolean
  /** Financed cars with an instalment due within 30 days (arrears
   * included), exact total across every financed car. */
  credit?: DashboardCreditSummary
  /** Treasury: open session expected balance per account (server
   * movement aggregate), last closed per account, closed-today
   * totals. No session list, no movement list crosses the wire. */
  cash?: DashboardCashSummary
}

export interface DashboardDocumentRow {
  key: string
  carLabel: string
  kind: 'insurance' | 'inspection' | 'vignette' | 'schedule'
  scheduleTitle?: string
  date: string
  expired: boolean
}

export interface DashboardCreditRow {
  carId: string
  carLabel: string
  lender?: string
  nextDueDate: string
  instalmentAmount?: number
  remainingAmount?: number
  overdueAmount: number
  overdueDays: number
  amountDueWithin30Days: number
}

export interface DashboardCreditSummary {
  /** Any financed (non-cash) car exists — widget omitted otherwise. */
  exists: boolean
  due: DashboardCreditRow[]
  total: number
}

export interface DashboardCashAccountSummary {
  account: CashAccountType
  /** Expected balance of the open session; null = no open session. */
  openExpected: number | null
  lastClosedAt?: string
  lastClosedAmount?: number
  closedTodayTotal: number
  closedTodayCount: number
}

export interface DashboardCashSummary {
  accounts: DashboardCashAccountSummary[]
  /** Sum of open expected balances; null when none is open. */
  openExpectedTotal: number | null
}

/**
 * R16 aggregate queue (29 Dec 2026, R14 perf residual) -
 * POST /api/dashboard/queue. Exact counts + top rows only for the
 * dashboard row queues, in a slim Booking projection (car
 * name/plate, driver name/email/phone, dates, lifecycle/status,
 * delivery legs, receivable read-model figures). Replaces walking
 * every booking page at ~2.9 KB/row to render at most 10 rows per
 * queue. Definitions are the dashboard's (see
 * backend dashboardQueueController); the client falls back to the
 * paged walk when this endpoint fails or answers a bad shape, and
 * never renders a guessed zero.
 */
export interface DashboardQueueSection {
  count: number
  rows: Booking[]
}

/** R19 slim booking picker - POST /api/bookings/picker (see backend bookingPickerController). */
export interface BookingPickerPayload {
  suppliers: string[]
  statuses?: BookingStatus[]
  query?: string
  page?: number
  size?: number
}

export interface BookingPickerResult {
  rows: Booking[]
  total: number
  page: number
  size: number
  /** True when more rows exist beyond this page. */
  partial: boolean
}

export interface DashboardQueue {
  generatedAt: string
  upcoming: DashboardQueueSection
  active: DashboardQueueSection
  departures: DashboardQueueSection
  returns: {
    count: number
    overdue: number
    today: number
    tomorrowPlus: number
    rows: Array<{ booking: Booking, overdue: boolean }>
  }
  awaiting: DashboardQueueSection
  deadlines: {
    count: number
    rows: Array<{ booking: Booking, remaining: number, due: string }>
  }
  latest: { rows: Booking[] }
  tomorrow: { pickups: number, returns: number }
  depositsHeldCount: number
  onRentCarIds: string[]
}

/**
 * R5 setup truth (29 Dec 2026) — uncapped server candidate scan for
 * first-run setup progress. The server scans the whole agency book
 * and returns only the most-complete candidate rows; the client's
 * pure computeSetupProgress still decides done/todo, so the rules
 * live in exactly one place and a complete car/client/location
 * beyond any client sample can no longer read as todo. Client
 * identity numbers never cross the wire: presence flags only.
 */
export interface SetupCandidates {
  cars: Array<Record<string, unknown>>
  clients: Array<{ cinNumber: string | null, passportNumber: string | null, licenseNumber: string | null }>
  locations: Array<{ name: string | null, values: Array<{ language: string | null, value: string | null }> }>
  hasCashSession: boolean
  hasCompletedBooking: boolean
  totals: { cars: number, clients: number, locations: number }
}

/**
 * GA-PAR-13 — per-category email toggles on the supplier user
 * (scorecard #43). All default true. Stored + shown for every key;
 * the categories with a sender in this item are `carDueDates`
 * (reminder emails for oilChange/insurance/visite) and
 * `signedContracts` (the GA-PAR-12 online-signing email). The master
 * `enableEmailNotifications` boolean gates all email.
 */
export interface EmailNotificationCategories {
  returnsDue?: boolean
  carDueDates?: boolean
  signedContracts?: boolean
  weeklyRecap?: boolean
  tips?: boolean
  news?: boolean
}

/** GA-PAR-07 — KPI strip for the Agents page (one agency scope). */
export interface AgentKpis {
  /** Σ max(0, payable − settled): cash that can be settled now. */
  totalDue: number
  totalAccrued?: number
  totalPayable?: number
  totalSettled?: number
  /** Accrued on live bookings created this month. */
  commissionsThisMonth: number
  rentalBrought: number
  activeAgents: number
}

export interface CashSession {
  _id?: string
  supplier: string | User
  // GA #9 slice 3 - branch drawer; absent = legacy agency-wide.
  location?: string | Location
  account: CashAccountType
  currency: string
  openedAt: Date
  openedBy?: string | User
  openingBalance: number
  status: CashSessionStatus
  closedAt?: Date
  closedBy?: string | User
  expectedClosingBalance?: number
  countedClosingBalance?: number
  discrepancy?: number
  closingNote?: string
  // F6 / W3 C-1 — the previous closed session's counted balance this
  // opening was chained from (undefined on a first session), and the
  // operator's recorded reason when the opening differs from it.
  previousClosingBalance?: number
  openingDifferenceReason?: string
  // F6 / W3 C-4 — pending entries explicitly carried through a close
  // (counts/totals at close time + the recorded carry reason), and the
  // discrepancy approval (tolerance is zero: any discrepancy needs an
  // explicit approval + reason recorded here).
  pendingCarriedCount?: number
  pendingCarriedIn?: number
  pendingCarriedOut?: number
  pendingCarryReason?: string
  discrepancyReason?: string
  discrepancyApprovedBy?: string | User
  discrepancyApprovedAt?: Date
  createdAt?: Date
  updatedAt?: Date
}

export interface CashMovement {
  _id?: string
  supplier: string | User
  session: string | CashSession
  // GA #9 slice 3 - branch of the session (stamped from it).
  location?: string | Location
  account: CashAccountType
  currency: string
  date: Date
  direction: CashMovementDirection
  amount: number
  source: CashMovementSource
  // F6 / W3 C-4 — counter-agent entries stay 'pending' until confirmed
  // (owner decision 1.5); movements written before the status field
  // existed carry no status and count as confirmed.
  status?: 'pending' | 'confirmed'
  confirmedBy?: string | User
  confirmedAt?: Date
  // F6 / W3 C-7 — the ledger cash payment this movement was created
  // from (cash-method RentalPayment), and that payment's purpose: a
  // deposit-purpose movement is drawer cash held as a liability, never
  // income. Manual movements carry no purpose.
  rentalPayment?: string | RentalPayment
  purpose?: RentalPaymentPurpose
  // REA Car-Pro #12 - manual other-income classification (manual In
  // only): category, optional car the money belongs to, and how it was
  // received. Method always matches the session account (cash drawer
  // = Cash; bank session = BankTransfer/Card), so the journal never
  // claims drawer cash for money that landed in the bank.
  incomeCategory?: OtherIncomeCategory
  car?: string | Car
  method?: RentalPaymentMethod
  idempotencyKey?: string
  transferId?: string
  reference?: string
  note?: string
  actor?: string | User
  createdAt?: Date
}

export interface OpenCashSessionPayload {
  supplier?: string
  account: CashAccountType
  currency?: string
  // F6 / W3 C-1 — optional: omitted means "chain from the previous
  // closed session's counted balance". An explicit value that differs
  // from the chained balance requires openingDifferenceReason.
  openingBalance?: number
  openingDifferenceReason?: string
  // GA #9 slice 3 - branch drawer to open. Branch-scoped staff
  // default to their single branch and must name one when scoped
  // to several; omitted for unscoped staff = legacy agency-wide.
  locationId?: string
}

export interface CreateCashMovementPayload {
  account?: CashAccountType
  date: Date | string
  direction: CashMovementDirection
  amount: number
  source?: CashMovementSource
  // REA Car-Pro #12 - manual In classification (see OtherIncomeCategory).
  incomeCategory?: OtherIncomeCategory
  car?: string
  method?: RentalPaymentMethod
  idempotencyKey?: string
  reference?: string
  note?: string
  // Soft natural-duplicate warning bypass (same session/direction/
  // amount/day already recorded; confirm a genuine second one).
  confirmDuplicate?: boolean
}

export interface CloseCashSessionPayload {
  countedClosingBalance: number
  closingNote?: string
  // F6 / W3 C-4 — closing with pending entries requires an explicit
  // acknowledgement + carry reason (they are carried, never silently
  // ignored); any nonzero discrepancy requires an explicit approval +
  // reason (tolerance is zero).
  acknowledgePending?: boolean
  pendingCarryReason?: string
  discrepancyApproved?: boolean
  discrepancyReason?: string
}

export interface CreateCashTransferPayload {
  supplier?: string
  fromSession: string
  toSession: string
  amount: number
  date?: Date | string
  idempotencyKey?: string
  reference?: string
  note?: string
}

export interface MaintenanceWorkOrder {
  _id?: string
  supplier: string | User
  car: string | Car
  title: string
  type: MaintenanceExpenseType
  // 26 Dec 2026 (recurrent types) - the owner's type from the ONE
  // category list; type above is its derived mirror (systemKey, else
  // 'other'). Legacy jobs may have no category until edited.
  category?: string | MaintenanceCategory | null
  status: WorkOrderStatus
  scheduledStart: Date
  scheduledEnd: Date
  completedAt?: Date
  odometer?: number
  vendor?: string
  note?: string
  expense?: string
  // 24 Dec 2026 - the schedule this job is planned against, if any.
  // Completing the job completes that schedule and rolls the next
  // interval forward. Without a link, the single active schedule of
  // the same car + type is closed instead.
  schedule?: string | MaintenanceSchedule | null
  // The schedule this job already closed (set by the server on
  // completion) - the idempotency marker that stops a re-completed
  // job from closing the next alarm.
  completedSchedule?: string | MaintenanceSchedule | null
  // Server-computed on the completing save only: which schedule was
  // closed, which next alarm was created, and whether several
  // same-type schedules made the match ambiguous (nothing closed).
  completedScheduleId?: string
  nextScheduleId?: string
  scheduleMatchAmbiguous?: boolean
  // F7 / W3 M-5 — server-computed from linked expenses (list only):
  // the total amount and count of expenses linked to this work order.
  expenseTotal?: number
  expenseCount?: number
  // GH-21 - server-computed staleness (list only): true when the work
  // order is still Scheduled N days after its planned start, with the
  // whole days since that start.
  stale?: boolean
  daysStale?: number
  createdAt?: Date
  updatedAt?: Date
}

export interface UpsertMaintenanceWorkOrderPayload {
  car: string
  title: string
  // Legacy clients send type alone (server maps it to that type's
  // system category). New clients send category; type is then
  // derived server-side and any sent value is only a mirror fallback
  // for a custom category.
  type?: MaintenanceExpenseType
  // 26 Dec 2026 - owner type id. Omit on update = keep the job's
  // current type when type is unchanged; null = re-resolve from type.
  category?: string | null
  status?: WorkOrderStatus
  scheduledStart: Date | string
  scheduledEnd: Date | string
  odometer?: number
  vendor?: string
  note?: string
  expense?: string
  // 24 Dec 2026 - optional explicit link to the schedule this job
  // services; omit = leave unchanged on update, null = unlink.
  schedule?: string | null
}

/**
 * 25 Dec 2026 (maint type/category merge) - ONE owner-managed list.
 * The old fixed expense "type" dropdown and the agency "category"
 * list were the same thing twice. A category with a systemKey is a
 * system default seeded per agency from MaintenanceExpenseType (its
 * stored name is the key; the UI shows the localised label until the
 * owner renames it). A category without a systemKey is custom
 * (Freins, Vidange...). Owner/Manager create, rename and archive
 * (active=false); system defaults are never deleted, only archived.
 */
export interface MaintenanceCategory {
  _id?: string
  supplier: string | User
  name: string
  color?: string
  active: boolean
  systemKey?: MaintenanceExpenseType
  // 26 Dec 2026: which of Paper / Credit / Others this subcategory
  // belongs to. System defaults derive it from systemKey (fixed);
  // owner subcategories store the owner's choice (default Others).
  superCategory?: CarExpenseSuperCategory
  // 28 Dec 2026: owner custom types remember where they were made -
  // 'car' types never show for Agency and vice versa. Absent = both
  // (legacy custom types + system defaults, whose scope is the
  // scope x kind matrix in admin expenseSimple).
  scope?: ExpenseScope
  createdAt?: Date
  updatedAt?: Date
}

export interface UpsertMaintenanceCategoryPayload {
  name: string
  color?: string | null
  active?: boolean
  superCategory?: CarExpenseSuperCategory
  // Custom type scope; null clears it back to both. System defaults
  // refuse a scope (their scope is fixed by systemKey).
  scope?: ExpenseScope | null
  // Platform admin only: the agency the category belongs to (read from
  // req.body.supplier by agencySupplierId). Agency callers never send it.
  supplier?: string
}

export interface MaintenanceExpense {
  _id?: string
  supplier: string | User
  // GA-PAR-16: car is OPTIONAL — a general expense is tied to no car.
  car?: string | Car | null
  // F7 / W3 M-5 — the work order this expense belongs to, if any.
  workOrder?: string | MaintenanceWorkOrder | null
  // Car-Pro R2 28 Dec 2026 — optional contract link: this expense was
  // incurred for one rental contract (fuel top-up, cleaning, fine paid
  // for that rental). Cost attribution only; never client money.
  booking?: string | Booking | null
  // 25 Dec 2026 (merge) - the one classification. Legacy rows may
  // still be uncategorised until the lazy backfill maps type ->
  // system category; every write now sets it.
  category?: string | MaintenanceCategory | null
  date: Date
  // Legacy mirror of the category's systemKey (custom category =
  // 'other' unless a type was supplied). Kept so reports, cash-flow
  // grouping, paper-duplicate warnings and old clients keep working.
  type: MaintenanceExpenseType
  amount: number
  // GA-PAR-16: null = untracked/legacy (no payment state recorded).
  // F7 / W3 M-2: once payment records exist, paidAmount is the SUM of
  // those records, recomputed server-side — never typed in by hand.
  // 25 Dec 2026 (maint money/dup): new expenses are created with
  // paidAmount 0 (unpaid), never null; a legacy null reads as 0 paid
  // everywhere (cash-flow, financing, reports) and is surfaced only
  // as an untracked count/amount until backfilled.
  paidAmount?: number | null
  // 25 Dec 2026 (maint money/dup): set only on an idempotent replay
  // response (200) — "Already recorded — nothing recorded twice."
  duplicate?: boolean
  // GA-PAR-16: derived by the backend in every payload, never stored.
  paymentStatus?: MaintenanceExpensePaymentStatus
  mileage?: number
  vendor?: string
  note?: string
  receipt?: string
  // 25 Dec 2026 (Track B) — set only when this expense was created by
  // recording a recurring obligation payment: recurringKey identifies
  // the obligation ('loan:<carId>' derived, 'obl:<id>' stored) and
  // recurringPeriod the period it pays (e.g. '2026-12', '2026-Q4',
  // '2026'). The pair is unique per agency — one expense per period.
  recurringKey?: string
  recurringPeriod?: string
  recurringObligation?: string | null
  // 26 Dec 2026 (lane A): new paper expiry carried by the payment.
  paperNewExpiryDate?: Date | string
  // 27 Dec 2026 simple model: a plain expense IS the Fixed
  // (one-time) chip. scope/expenseKind are derived in payloads;
  // identity (employee/bill reference) is stored when sent.
  scope?: ExpenseScope
  expenseKind?: ExpenseKind
  identity?: string
  createdAt?: Date
  updatedAt?: Date
}

export interface RecurringObligation {
  _id?: string
  supplier: string | User
  car?: string | Car | null
  kind: RecurringObligationKind
  // 26 Dec 2026 (recurrent types) - the owner's type from the ONE
  // category list (GPS yearly = custom category); kind is its
  // derived mirror (insurance/vignette/visite/loan, else 'other').
  // Absent on legacy rows and on tax (kind-only, no category).
  category?: string | MaintenanceCategory | null
  title: string
  amount: number
  frequency: RecurringFrequency
  /** Step in months when frequency is Custom (1-60); absent otherwise. */
  frequencyMonths?: number
  /** First due date; later dues derive from it (month-end clamps). */
  firstDueDate: Date
  /** Optional last due date (e.g. end of a lease); absent = open-ended. */
  endDate?: Date | null
  vendor?: string
  note?: string
  active: boolean
  // 26 Dec 2026 adjusted C: set when the row is auto-managed from
  // the car ('car:insurance' | 'car:vignette' | 'car:visite' |
  // 'car:gps' | 'car:loan'); absent = manual (agency or car).
  autoSource?: string
  // Derived server-side from autoSource/kind/category, never stored.
  superCategory?: CarExpenseSuperCategory
  // 27 Dec 2026 simple model: explicit scope (derived car|agency
  // for legacy rows), the owner's chip, and the duplicate identity
  // (employee / lease / meter / policy / loan reference). Two
  // salaries differ by identity and both pay; the same identity
  // twice under one type+scope is refused.
  scope?: ExpenseScope
  expenseKind?: ExpenseKind
  identity?: string
  // Agency Paper semantics (reminder-only, never blocks a car):
  // the paper's current expiry + filed document name. Car papers
  // keep theirs on the car; these serve manual/agency papers.
  paperExpiryDate?: Date | string
  document?: string
  blocksCar?: boolean
  // Credit contract: total instalment count (or endDate). Balance
  // is derived server-side, never stored.
  paymentsCount?: number
  creditBalance?: number | null
  paymentsRemaining?: number | null
  nextDueDate?: Date | string | null
  // 29 Dec 2026 (loan/import lane): the bank amortisation table as
  // reviewed at import — the ONLY source of a capital/interest
  // split. Absent = no split is shown, never invented from a rate.
  loanSchedule?: LoanScheduleRow[]
  createdAt?: Date
  updatedAt?: Date
}

/** One row of the bank amortisation table (imported, reviewed). */
export interface LoanScheduleRow {
  dueDate: string
  instalment: number
  principal?: number
  interest?: number
  balanceAfter?: number
}

export interface LoanDetailRow {
  index: number
  dueDate: string
  period: string
  amount: number
  paidAmount: number
  remainingAmount: number
  principal?: number
  interest?: number
  balanceAfter?: number
  group: 'paid' | 'next' | 'later'
  overdue: boolean
}

/**
 * Loan detail read (29 Dec 2026): one plain answer first (next
 * payment), left-to-pay reconciled in one line, schedule grouped
 * paid/next/later. leftToPay null = contract end not set.
 */
export interface LoanDetail {
  key: string
  title: string
  supplier: string
  car?: { _id: string, name: string, licensePlate?: string, image?: string } | null
  vendor?: string
  identity?: string
  active: boolean
  source: 'financing' | 'obligation'
  autoDebit?: boolean
  monthlyAmount: number
  frequency: RecurringFrequency
  firstDueDate: string
  lastDueDate: string | null
  paymentsTotal: number | null
  paymentsDone: number
  paymentsLeft: number | null
  percentPaid: number | null
  totalContract: number | null
  paidTotal: number
  leftToPay: number | null
  nextPayment: {
    dueDate: string
    period: string
    /** What still has to be paid for this instalment. */
    amount: number
    instalment: number
    overdue: boolean
  } | null
  split: {
    capitalTotal: number
    interestTotal: number
    capitalPaid: number
    interestPaid: number
    capitalLeft: number
    interestLeft: number
    splitReconciles: boolean
  } | null
  rows: LoanDetailRow[]
}

/** Confirm payload for the reviewed loan import (never auto-save). */
export interface LoanImportConfirmPayload {
  supplier?: string
  car: string
  lender?: string
  reference?: string
  markPastPaid: boolean
  rows: LoanScheduleRow[]
}

export interface UpsertRecurringObligationPayload {
  // Agency selector: a platform admin names the agency (the due list
  // is platform-wide for admin); agency users work in their own.
  supplier?: string
  car?: string | null
  // Simple-model door: when expenseKind is sent, scope is REQUIRED
  // ('car' + car id, or 'agency' + no car). Legacy payloads without
  // expenseKind keep deriving scope from car presence.
  scope?: ExpenseScope
  expenseKind?: ExpenseKind
  identity?: string
  paperExpiryDate?: Date | string | null
  document?: string | null
  paymentsCount?: number | null
  // Identical agency setup warn bypass (resend true after confirm).
  confirmDuplicate?: boolean
  // Legacy clients send kind alone (server maps paper kinds to their
  // system category; tax/other stay category-less). New clients send
  // category; kind is derived server-side (category wins).
  kind?: RecurringObligationKind
  // 26 Dec 2026 - owner type id. Omit on update = keep the current
  // type when kind is unchanged; null = re-resolve from kind.
  category?: string | null
  // Optional only when category names the type (server defaults the
  // title to the category name); otherwise required as before.
  title?: string
  amount: number
  // Optional on the simple door: paper defaults annual,
  // credit/recurrent monthly. Required for legacy payloads.
  frequency?: RecurringFrequency
  frequencyMonths?: number
  firstDueDate: Date | string
  endDate?: Date | string | null
  vendor?: string
  note?: string
  active?: boolean
}

/** One due occurrence in the due/upcoming list. */
export interface RecurringDueItem {
  /** 'loan:<carId>' | 'obl:<id>' | 'insurance-hint:<carId>' */
  key: string
  kind: RecurringObligationKind
  // 26 Dec 2026 - owner type of a stored obligation, for the label
  // (GPS shows as GPS, not Other). Absent for loan/hint rows.
  category?: string | null
  categoryName?: string
  categorySystemKey?: MaintenanceExpenseType
  title: string
  // Owning agency: the pay call must name it, or a platform admin
  // (whose due list spans every agency) is refused 'Agency is required'.
  supplier: string
  car?: { _id: string, name: string, licensePlate?: string } | null
  vendor?: string
  frequency: RecurringFrequency
  frequencyMonths?: number
  dueDate: Date
  period: string
  /** Full amount for the period (0 when needsAmount). */
  amount: number
  paidAmount: number
  remainingAmount: number
  status: 'overdue' | 'due' | 'upcoming' | 'partial' | 'paid'
  source: 'financing' | 'obligation' | 'insuranceExpiry' | 'expense'
  /** Insurance expiry known but no premium amount stored yet. */
  needsAmount?: boolean
  autoDebit?: boolean
  expenseId?: string
  superCategory?: CarExpenseSuperCategory
  // Auto row identity ('car:insurance' | 'car:gps' | 'car:loan'...):
  // the pay dialog renews the car date for papers AND GPS (Others,
  // alert-only) - identity from autoSource, never the title.
  autoSource?: string
  // Paper only: the NEW paper file is already in car detail
  // (manual replace done). Separate from paid status on purpose:
  // paying moves the expiry, it never files the paper.
  paperFiled?: boolean
  paperExpiryDate?: Date | string
  // 27 Dec 2026 simple model read shape. source 'expense' = an
  // unpaid one-off (Fixed) MaintenanceExpense: pay it via
  // POST /api/maintenance-expenses/:id/payments, never
  // record-payment. blocksCar is false for every agency row.
  scope?: ExpenseScope
  expenseKind?: ExpenseKind
  identity?: string
  document?: string
  blocksCar?: boolean
  creditBalance?: number | null
  paymentsRemaining?: number | null
}

export interface RecordRecurringPaymentPayload {
  supplier?: string
  key: string
  period: string
  dueDate: Date | string
  amount?: number
  method: RentalPaymentMethod
  date?: Date | string
  reference?: string
  note?: string
  // 26 Dec 2026 final: paying a paper asks its NEW expiry
  // (prefilled +1 year in the UI); once the period is fully paid
  // the car expiry moves and the car unblocks. The paper FILE is
  // still replaced manually in car detail (separate chip).
  // Refused for non-paper kinds.
  newExpiryDate?: Date | string
  // Agency/manual paper: the newly filed document name, stored on
  // the obligation at full pay (Paid chip stays separate).
  document?: string
}

/** 26 Dec 2026 (lane A): one car paper row attached by getCar for
 * the agency only — expiry, status, last expense, next due. */
export interface CarPaperRow {
  kind: 'insurance' | 'vignette' | 'visite' | 'gps' | 'other'
  expiryDate?: Date | string
  status?: string
  lastExpense?: { _id?: string, date?: Date | string, amount?: number, paidAmount?: number } | null
  nextDueDate?: Date | string
  amount?: number
  superCategory?: CarExpenseSuperCategory
  // Two separate truths, shown as two chips: money paid for the
  // current period, and the paper file replaced in car detail.
  paid?: boolean
  paperFiled?: boolean
  dateMissing?: boolean
}

/** Monthly cash-flow summary: rental income in, grouped outs, net.
 * Deposit (مبلغ الضمان) is never income or out — depositsExcluded is
 * reported only so the operator sees it was left out on purpose. */
export interface CashFlowSummary {
  month: string
  currency: string
  income: number
  rentIncome: number
  chargeIncome: number
  depositsExcluded: number
  outs: { loan: number, insurance: number, maintenance: number, other: number, total: number }
  // Legacy untracked bills (paidAmount null) in the month: amount +
  // count, reported for visibility only — NOT included in outs/net
  // (null reads as 0 paid; see MaintenanceExpense.paidAmount).
  untrackedOuts: number
  untrackedCount?: number
  // Rent refunded in the month (posted rent debits, positive), so
  // income = rentIncome (net of refunds) + chargeIncome is auditable.
  rentRefunded?: number
  net: number
  dueUnpaidTotal: number
  dueUnpaidCount: number
}

export interface UpsertMaintenanceExpensePayload {
  // Selector only: platform admin naming the agency for a general expense.
  supplier?: string
  // GA-PAR-16: optional — omit/null for a general (car-less) expense.
  car?: string | null
  // F7 / W3 M-5: omit = leave unchanged on update / unlinked on
  // create; null = unlink; an id must exist, belong to the expense's
  // agency, and (when the expense has a car) to that same car.
  workOrder?: string | null
  // Car-Pro R2 — optional contract link: omit = leave unchanged on
  // update / unlinked on create; null = unlink; an id must exist,
  // belong to the expense's agency, and match the expense car when
  // one is chosen (the car is derived from the contract otherwise).
  booking?: string | null
  // 25 Dec 2026 (merge) - send category (the one list). Omit on
  // update = leave unchanged; null = re-resolve from type (or the
  // Other system category). An id must exist and belong to the
  // expense's agency.
  category?: string | null
  date: Date | string
  // Legacy clients may still send type alone: the server maps it to
  // that type's system category. When category is sent, type is
  // derived from it and any sent value is only a fallback for a
  // custom category.
  type?: MaintenanceExpenseType
  amount: number
  // GA-PAR-16: omit = leave unchanged on update / untracked on create;
  // null = untracked; a number must satisfy 0 <= paidAmount <= amount.
  // F7 / W3 M-2: a NUMBER is rejected by the server (400) — paid
  // amounts are recorded only via the payment endpoint, backed by a
  // MaintenanceExpensePayment record.
  paidAmount?: number | null
  mileage?: number
  vendor?: string
  note?: string
  receipt?: string | null
  // 25 Dec 2026 (maint money/dup): stable per form attempt (8-200
  // chars, or the Idempotency-Key header). A replay returns the
  // existing expense (200, duplicate:true); the same key with a
  // different payload is a plain 409 mismatch. Schedule-complete
  // uses the deterministic key `schedule-complete:<scheduleId>`.
  idempotencyKey?: string
  // Soft natural-duplicate warning bypass: resend with true after
  // the operator confirms a second, genuinely separate recording.
  confirmDuplicate?: boolean
  // Simple-model door: expenseKind must be 'fixed' here (paper/
  // credit/recurrent are obligations); scope then required.
  scope?: ExpenseScope
  expenseKind?: ExpenseKind
  identity?: string
  // 26 Dec 2026 (adjusted C, lane A API): a paper-type expense for
  // a car carries the paper's new expiry; refused otherwise.
  newExpiryDate?: Date | string
}

/**
 * F7 / W3 M-2 — one payment record against a maintenance expense.
 * Append-only: payments are never edited or deleted, so `paidAmount`
 * on the expense always traces to these records (and, for cash, to a
 * CashMovement in the open cash session).
 */
export interface MaintenanceExpensePayment {
  _id?: string
  supplier: string | User
  expense: string | MaintenanceExpense
  date: Date
  amount: number
  currency: string
  method: RentalPaymentMethod
  reference?: string
  note?: string
  // F7 / W3 M-2 — the confirmed cash-session Out created from this
  // payment when method is cash (null when no open session in the
  // same currency existed; the payment still records, unlinked).
  cashMovement?: string | null
  // Wave 2.6 — the confirmed bank-session Out created from this
  // payment when method is bankTransfer (same rule as cashMovement).
  bankMovement?: string | null
  // Wave 2.10 — client-supplied idempotency key (8-200 chars); a
  // replay returns the existing payment instead of recording twice.
  idempotencyKey?: string
  actor?: string | User
  // 24 Dec 2026 (Track B) — set when the payment was reversed: the
  // record stays for the trail, a compensating journal movement
  // netted the original Out, and it no longer counts as paid.
  reversedAt?: Date | string | null
  reversedBy?: string | User
  reversalReason?: string
  reversalMovement?: string | null
  createdAt?: Date
  updatedAt?: Date
}

export interface CreateMaintenanceExpensePaymentPayload {
  date: Date | string
  amount: number
  method: RentalPaymentMethod
  reference?: string
  note?: string
  // Wave 2.10 — stable per attempt: a double-tap / retry replays the
  // original payment instead of recording (or 409ing) a second one.
  idempotencyKey?: string
  // Soft natural-duplicate warning bypass (see expense payload).
  confirmDuplicate?: boolean
  // 26 Dec 2026 (adjusted C, lane A API): paying a paper bill
  // carries its new expiry date (stored on partial, applied to
  // the car paper row on full cover).
  newExpiryDate?: Date | string
}

/**
 * F7 / W3 M-7 — append-only audit trail for maintenance expenses,
 * following the RentalPayment pattern (the payment ledger is
 * append-only; expenses now get the same treatment). The `expense`
 * id is kept after the expense is deleted, so the trail survives
 * a hard delete.
 */
export enum MaintenanceExpenseAuditAction {
  Created = 'created',
  Updated = 'updated',
  Deleted = 'deleted',
}

export interface MaintenanceExpenseAudit {
  _id?: string
  supplier: string | User
  expense: string
  action: MaintenanceExpenseAuditAction
  actor?: string | User
  reason?: string
  changes?: Array<{ field: string, before?: string | number | null, after?: string | number | null }>
  createdAt?: Date
  updatedAt?: Date
}

export interface MaintenanceSchedule {
  _id?: string
  supplier: string | User
  car: string | Car
  type: MaintenanceExpenseType
  // Next pass - the agency-created category, if any (null = uncategorised).
  category?: string | MaintenanceCategory | null
  title: string
  intervalDays?: number
  intervalKm?: number
  lastServiceDate?: Date
  lastServiceMileage?: number
  nextDueDate?: Date
  nextDueMileage?: number
  status: MaintenanceScheduleStatus
  // F7 / W3 M-4 — live-computed by the server (present()): whether the
  // schedule is overdue by mileage, and the effective next-due mileage
  // (stored nextDueMileage, else lastServiceMileage + intervalKm).
  dueByMileage?: boolean
  // 24 Dec 2026 - km early warning (live-computed): inside the
  // due-soon window but not yet at the due km, and the km left.
  dueSoonByMileage?: boolean
  kmUntilDue?: number | null
  effectiveNextDueMileage?: number | null
  note?: string
  createdAt?: Date
  updatedAt?: Date
}

export interface UpsertMaintenanceSchedulePayload {
  car: string
  // Legacy clients send type alone (server maps it to that type's
  // system category). New clients send category; type is derived
  // server-side (systemKey, else 'other' / the supplied fallback).
  type?: MaintenanceExpenseType
  // 26 Dec 2026 - owner type id. Omit on update = keep the current
  // type when type is unchanged; null = re-resolve from type. An id
  // must exist and belong to the schedule's agency; archived types
  // refuse new assignments.
  category?: string | null
  title: string
  intervalDays?: number
  intervalKm?: number
  lastServiceDate?: Date | string
  lastServiceMileage?: number
  nextDueDate?: Date | string
  nextDueMileage?: number
  status?: MaintenanceScheduleStatus
  note?: string
}

// GAP-MAINT-P0-2 — "Complete service": close the work order, record
// the service date/odometer, complete the schedule, roll the next
// interval forward, update the car's odometer — in one call.
export interface CompleteServicePayload {
  workOrderId?: string
  serviceDate?: Date | string
  odometerKm?: number
  note?: string
}

export interface CompleteServiceResult {
  schedule: MaintenanceSchedule
  nextSchedule: MaintenanceSchedule | null
}

export enum RentalPaymentMethod {
  Cash = 'cash',
  BankTransfer = 'bankTransfer',
  Card = 'card',
  // Lane C (29 Dec): a cheque received for rent/charges. Bank-scope
  // money like Card (deposited, clears the bank). A DEPOSIT is still
  // cash/wire only — the deposit allowlist refuses cheque by name.
  Cheque = 'cheque',
  Other = 'other',
}

export enum RentalPaymentPurpose {
  Rent = 'rent',
  Deposit = 'deposit',
  // Wave 2.4 — a kept deposit settles an approved charge: the credit
  // reclassifies money already held, it is not a new collection.
  Charge = 'charge',
  // P0 2026-12-18 — NEW money paid toward an approved charge
  // (cash/card/bank at the counter or online pay-balance). Drawer-
  // linked like rent; never also kept from the deposit at settlement.
  ChargeCash = 'chargeCash',
}

export enum RentalPaymentSource {
  Manual = 'manual',
  Stripe = 'stripe',
  PayPal = 'paypal',
  Adjustment = 'adjustment',
  // WhatsApp payment flow (user decision 10 Dec 2026): the customer
  // declares a bank transfer sent with proof over WhatsApp; the entry
  // stays Pending until staff confirm receipt (method BankTransfer).
  WhatsApp = 'whatsapp',
}

export enum RentalPaymentDirection {
  Credit = 'credit',
  Debit = 'debit',
}

export enum RentalPaymentStatus {
  Pending = 'pending',
  Posted = 'posted',
  Reversed = 'reversed',
  // WhatsApp claim staff marked not-received (with a reason). Never
  // counted as money; the customer may declare again.
  Rejected = 'rejected',
  // R16 P2-3 — a WhatsApp claim whose booking was cancelled / no-show /
  // expired before staff confirmed it. The transfer may have arrived,
  // so it is neither posted money nor a rejection: it sits in the
  // WhatsApp queue as refund-owed / needs-review until staff clear it
  // with a reason (reject endpoint) after refunding outside the ledger.
  RefundOwed = 'refund-owed',
}

export interface RentalPayment {
  _id?: string
  supplier: string | User
  booking: string | Booking
  date: Date
  amount: number
  currency?: string
  method: RentalPaymentMethod
  purpose?: RentalPaymentPurpose
  direction?: RentalPaymentDirection
  source?: RentalPaymentSource
  status?: RentalPaymentStatus
  idempotencyKey?: string
  providerReference?: string
  actor?: string | User
  reversedFrom?: string | RentalPayment
  settledAt?: Date
  // F6 / W3 C-7 — the cash session this cash-method payment was linked
  // into (the drawer movement created for it, if any). Unset when no
  // open cash session existed at posting/confirmation time; the payment
  // is then listed as unlinked by the journal reconciliation until an
  // operator links it.
  cashSession?: string | CashSession
  // Wave 2.6 — the bank session this bank-transfer payment was linked
  // into (same pattern as cashSession, for the Bank account).
  bankSession?: string | CashSession
  reference?: string
  note?: string
  /**
   * OpFix26 A: list/CSV rows label payments whose booking is in
   * Trash. Default list universe excludes them (matching totals);
   * ?trashed=only|include returns them with this flag set.
   */
  bookingTrashed?: boolean
  bookingDeletedAt?: Date | string
  confirmedBy?: string | User
  confirmedAt?: Date
  rejectedBy?: string | User
  rejectedAt?: Date
  rejectionReason?: string
  refundOwedAt?: Date
  refundOwedReason?: string
  createdAt?: Date
  updatedAt?: Date
}

// WhatsApp payment flow — what the customer booking detail needs to
// pay by bank transfer and send the proof over WhatsApp. Attached by
// getBooking only (never on lists). `enabled` is false when the agency
// has no WhatsApp number set: the UI hides the whole block.
export interface WhatsAppPaymentInfo {
  enabled: boolean
  whatsappNumber?: string
  bankDetails?: {
    accountHolder: string
    bankName: string
    iban: string
    swiftBic: string
  } | null
  rib?: string
  // R16 P2-1 — amountDue is capped at the Rent-purpose remaining: a
  // WhatsApp declaration posts Rent only (Charge credits are kept-
  // deposit reclassifications, not new bank-transfer money), so
  // approved-charge balances are surfaced separately as counter-only.
  amountDue: number
  chargeAmountDue?: number
  currency: string
  pendingClaim?: {
    _id: string
    amount: number
    currency: string
    declaredAt?: Date
    reference?: string
    status?: RentalPaymentStatus
    // R16 P3-3 — undecided past the expiry window: the customer may
    // declare again (the stale claim moves to refund-owed review).
    stale?: boolean
  } | null
  lastRejection?: {
    reason: string
    rejectedAt?: Date
  } | null
}

export interface DeclareWhatsAppPaymentPayload {
  amount?: number
  reference?: string
  sessionId?: string
}

export interface WhatsAppPaymentQueueRow {
  payment: RentalPayment
  bookingReference?: string
  driverName?: string
  driverPhone?: string
  carName?: string
  pickupAt?: Date
  outstandingBalance: number
  currency: string
  // R16 P2-3 — explicit queue surfacing for claims that can no longer
  // simply confirm: refund-owed state, a terminal booking, or a claim
  // larger than the live outstanding balance.
  bookingStatus?: BookingStatus
  needsReview?: boolean
  reviewReason?: string
  // R16 P3-3 — Pending past the configured expiry window
  // (BC_WHATSAPP_CLAIM_EXPIRY_DAYS, default 7): staff-visible stale
  // flag; the customer may redeclare, which moves this claim to the
  // refund-owed / needs-review state instead of silently rejecting it.
  stale?: boolean
  declaredAt?: Date
}

export interface CreateRentalPaymentPayload {
  booking: string
  date: Date
  amount: number
  currency?: string
  method: RentalPaymentMethod
  purpose?: RentalPaymentPurpose
  // F6 / W3 P-8 — an explicit 'debit' records a manual debit /
  // standalone refund entry (ledger only, source forced to Adjustment,
  // accountant-or-above only, reason required). Omitted means credit.
  direction?: RentalPaymentDirection
  reason?: string
  idempotencyKey?: string
  providerReference?: string
  reference?: string
  note?: string
}

// F6 / W3 P-8 — edit of a stuck Pending ledger entry (never-posted
// money only): the fields an operator may correct before the entry can
// confirm. Posted/Reversed entries are append-only and cannot be edited.
export interface UpdateRentalPaymentPayload {
  date?: Date
  amount?: number
  method?: RentalPaymentMethod
  purpose?: RentalPaymentPurpose
  reference?: string
  note?: string
}

// F6 / W3 X-1 — server-side pagination envelope for the finance list
// endpoints (payments, invoices, expenses, cash sessions/movements).
// `total` is the full filtered count, not the page size.
export interface PagedResult<T> {
  rows: T[]
  total: number
  page: number
  size: number
}

// F6 / W3 C-5 — one cash-journal row: a session movement (confirmed or
// pending), enriched with its linked ledger payment when the movement
// was created from one (C-7). Deposits are identified by `purpose`, so
// the journal can keep them out of income.
export interface CashJournalRow {
  id: string
  date: Date
  direction: CashMovementDirection
  source: CashMovementSource
  status: 'pending' | 'confirmed'
  purpose?: RentalPaymentPurpose
  // R6-32 — the linked payment's own method (BankTransfer, Card,
  // Cash, Other): the admin page renders it instead of guessing
  // the session account's method.
  method?: RentalPaymentMethod
  reference?: string
  note?: string
  amount: number
  rentalPayment?: string
  bookingReference?: string
  /** OpFix26 A: linked booking is in Trash; money stays in balance. */
  bookingTrashed?: boolean
  // 25 Dec 2026 (fullproc C) - an expense-payment Out names what it
  // paid: expense type + car + plate, so assurance/vignette/visite/
  // loan rows are readable in the journal instead of a generic
  // "Vehicle expense". Label only; totals are unchanged.
  expenseType?: MaintenanceExpenseType
  expenseCarName?: string
  expenseCarPlate?: string
  expenseVendor?: string
  // REA Car-Pro #12 - manual other-income classification on the row.
  incomeCategory?: OtherIncomeCategory
  carId?: string
  carName?: string
  carPlate?: string
}

// F6 / W3 C-5 — journal headline figures, all computed server-side from
// the session's movements under one scope. Only settled/confirmed
// movements count: pending entries are reported separately and never in
// income/expenses; deposit-purpose cash is held as a liability, never
// income; net = income − expenses (deposits excluded). expectedBalance
// is the drawer's expected close (opening + income + deposits −
// expenses) under the same confirmed-only rule close() uses.
export interface CashJournalTotals {
  openingBalance: number
  income: number
  expenses: number
  deposits: number
  // Wave 2.6 — confirmed Out movements with purpose Deposit (deposit
  // refunds handed back). Without this bucket the journal's expected
  // balance ignored them while close() subtracted them (M8).
  depositRefunds: number
  net: number
  pendingIn: number
  pendingOut: number
  expectedBalance: number
  currency: string
  /**
   * OpFix26 A: confirmed in/out/net of movements linked to trashed
   * bookings - already inside income/expenses/expectedBalance,
   * named so the balance reconciles instead of surprising.
   */
  trashedIn?: number
  trashedOut?: number
  trashedNet?: number
  trashedCount?: number
  trashedPendingIn?: number
  trashedPendingOut?: number
  /**
   * REA Car-Pro #12: confirmed manual-In sub-buckets, already inside
   * `income` (drawer truth unchanged), named so the operator sees
   * what part is other income vs owner float vs unclassified legacy.
   * otherIncome + floatIn + unclassifiedManualIn = manual part of
   * income; linked rent collections are the rest.
   */
  otherIncome?: number
  floatIn?: number
  unclassifiedManualIn?: number
}

// F6 / W3 C-7 — a cash-method ledger payment with no drawer movement
// (posted while no cash session was open, or before the linkage
// existed). Listed by the journal reconciliation so the two books'
// difference is visible, never silently dropped.
export interface UnlinkedCashPaymentRow {
  id: string
  date: Date
  bookingReference?: string
  purpose: RentalPaymentPurpose
  direction: RentalPaymentDirection
  status: RentalPaymentStatus
  amount: number
  currency: string
}

export interface CashJournalResponse {
  session: CashSession
  rows: CashJournalRow[]
  totals: CashJournalTotals
  unlinkedCashPayments: UnlinkedCashPaymentRow[]
  unlinkedCashTotal: number
  unlinkedCashCount: number
  unlinkedBankPayments: UnlinkedCashPaymentRow[]
  unlinkedBankTotal: number
  unlinkedBankCount: number
  total: number
  page: number
  size: number
}

// F6 / W3 P-3 — one row of the shared outstanding/receivable table:
// the same definition every surface uses (see
// utils/contractReceivable.ts): outstanding = max(0, rentalTotal +
// APPROVED charges − posted rent), overdue only once the due date
// (rental end) has passed. Deposits are held, never netted.
export interface OverdueReceivableRow {
  booking: Booking
  outstandingBalance: number
  /** Wave 1.6 — the deposit STILL TO COLLECT. Renamed from
   * `depositHeld`: the old name meant the opposite in
   * getClientBalances (deposit actually in hand). The two meanings
   * must never share a field name again. B2 — shared derivation:
   * 0 once settled/disposed/completed/cancelled, never the returned
   * part of a settled caution. */
  depositDue: number
  dueAt?: Date
  overdue: boolean
  currency: string
  /** R5-05 - why a Void hold is in the paid-unconfirmed queue, stamped
   * by the sweeper at defuse time ('held' = retry confirms,
   * 'refund-failed' = refund in the provider dashboard,
   * 'provider-error' = retry re-verifies). Absent on older holds and
   * on non-Void rows. */
  holdReason?: string
  holdDetail?: string
  /** R5-08 — overpaid rent on the row (ledger definition: posted rent
   *  + charge credits above rental total + approved charges + VAT),
   *  0 when none. Absent on rows built before this release. */
  overpaidAmount?: number
}

export interface OverdueReceivableResponse {
  metricDictionaryVersion: string
  rows: OverdueReceivableRow[]
  outstandingTotal: number
  overdueTotal: number
}

/** Car-Pro R2 28 Dec 2026 — cautions (deposits) ledger row. Deposit
 * money is a liability, never revenue: stillHeld + kept + returned
 * reconciles to what was collected; due is what was never collected. */
export type CautionStatusChip = 'active' | 'late' | 'reserved' | 'waiting' | 'completed' | 'cancelled'
export interface CautionRow {
  booking: Booking
  statusChip: CautionStatusChip
  lifecycle?: ContractLifecycle
  status?: BookingStatus
  currency: string
  /** Contract deposit amount (snapshot / car fallback). */
  depositAmount: number
  /** Still to collect from the client. */
  depositDue: number
  /** Net deposit money received (in minus returned). */
  depositNet: number
  /** In hand for the client right now: max(0, net - kept). */
  depositStillHeld: number
  /** Returned to the client (posted deposit debits). */
  depositReturned: number
  /** Kept against approved charges (Charge reclassification). */
  depositKept: number
}
export interface CautionsResponse {
  metricDictionaryVersion: string
  rows: CautionRow[]
  totals: { depositDue: number, depositStillHeld: number, depositReturned: number, depositKept: number }
}

/** Car-Pro R2 — per-contract cost view: expenses linked to the
 * contract plus approved client charges, kept as separate totals
 * (agency cost vs client charge are never summed together). */
export interface ContractCostsResponse {
  bookingId: string
  currency: string
  expenses: Array<{
    _id: string, date: Date | string, type: MaintenanceExpenseType, amount: number,
    paidAmount: number, vendor?: string, note?: string,
  }>
  expensesTotal: number
  expensesPaid: number
  expensesUnpaid: number
  approvedChargesTotal: number
}

export interface Data<T> {
  rows: T[]
  rowCount: number
}

export interface GetBookingCarsPayload {
  supplier: string
  pickupLocation: string
}

export interface Notification {
  _id: string
  user: string
  /** Opfix26 C: agency (supplier owner) the row belongs to, when the
   * admin inbox mixes agencies. Absent for the admin's own rows. */
  agencyId?: string
  agencyName?: string
  message: string
  booking?: string
  car?: string
  isRead?: boolean
  checked?: boolean
  createdAt?: Date
}

export interface NotificationCounter {
  _id: string
  user: string
  count: number
}

// F8 / W5 N3 — notification templates + delivery log. One template key
// per notification kind; the delivery log records every send attempt
// (in-app, email, push) per recipient so a failed send can be retried.
export type NotificationTemplateKey =
  | 'auto.pickup'
  | 'auto.return'
  | 'auto.returnLate'
  | 'auto.overdue'
  | 'auto.expiry'
  | 'auto.confirmedUnpaid'
  | 'weekly.recap'
  | 'reminder.manual'
  | 'contract.signed'

export type NotificationDeliveryChannel = 'inApp' | 'email' | 'push'

export type NotificationDeliveryStatus = 'queued' | 'sending' | 'sent' | 'failed'

export interface NotificationDelivery {
  _id?: string
  supplier: string | User
  templateKey: NotificationTemplateKey
  subjectType?: string
  subjectId?: string
  // Exactly-once key for the event (e.g. `pickup:<bookingId>:2026-11-17`);
  // the unique index covers templateKey + subjectType + subjectId +
  // dedupeKey + channel + recipient.
  dedupeKey: string
  channel: NotificationDeliveryChannel
  recipient: string | User
  subject?: string
  body: string
  status: NotificationDeliveryStatus
  attempts: number
  lastError?: string
  providerId?: string
  sentAt?: Date | string
  claimedAt?: Date | string
  createdAt?: Date
  updatedAt?: Date
}

export interface ResultData<T> {
  pageInfo: { totalRecords: number }
  resultData: T[]
  // Fleet statuses (scorecard #15): per-status counts over the same
  // filtered set as the list (before the fleetStatus filter itself).
  fleetStatusCounts?: FleetStatusCounts
}

export type Result<T> = [ResultData<T>] | [] | undefined | null

/** F5b (W2-04): client-list filters (Clients page toolbar). */
export interface ClientListFilters {
  clientStatus?: ClientStatus | string
  clientType?: ClientType | string
  missingDocs?: boolean
  hasContracts?: boolean
  /** Opfix26 C: missing/expired documents OR an invalid stored phone. */
  attention?: boolean
}

export interface GetUsersBody {
  user: string
  types: UserType[]
  filters?: ClientListFilters
  // CreateBooking 400 fix: driver-picker agency scope + bookable-only.
  supplier?: string
  bookableOnly?: boolean
}

export interface CreatePaymentPayload {
  amount: number
  /**
   * Three-letter ISO currency code, in lowercase.
   * Must be a supported currency: https://docs.stripe.com/currencies
   *
   * @type {string}
   */
  currency: string
  /**
   * The IETF language tag of the locale Checkout is displayed in. If blank or auto, the browser's locale is used.
   *
   * @type {string}
   */
  locale: string
  receiptEmail: string
  customerName: string
  name: string
  description?: string
}

export interface CreatePayPalOrderPayload {
  bookingId: string
  /** @deprecated Ignored; charge comes from the saved booking snapshot. */
  amount?: number
  /** @deprecated Ignored; currency comes from the saved booking snapshot. */
  currency?: string
  name: string
  description: string
}

export interface PaymentResult {
  sessionId?: string
  paymentIntentId?: string
  customerId: string
  clientSecret: string | null
}

export interface SendEmailPayload {
  from: string
  to: string
  subject: string
  message: string
  isContactForm: boolean
  recaptchaToken?: string
}

export interface Response<T> {
  status: number
  data: T
}

export interface BankDetails {
  _id: string
  accountHolder: string
  bankName: string
  iban: string
  swiftBic: string
  showBankDetailsPage: boolean
  // Wave 2.6 — per-agency RIB. Absent on the platform-global row.
  supplier?: string | User
}

export interface UpsertBankDetailsPayload {
  _id?: string
  accountHolder: string
  bankName: string
  iban: string
  swiftBic: string
  showBankDetailsPage: boolean
  // Wave 2.6 — Admin only: the agency this RIB belongs to. Omitted
  // means the platform-global row.
  supplier?: string
}

export interface Setting {
  _id: string
  minPickupHours: number
  minRentalHours: number
  minPickupDropoffHour: number
  maxPickupDropoffHour: number
  // R28 - public booleans only (never credentials): whether each
  // online payment provider is configured on the backend, so the
  // storefront can disable online-payment options honestly instead
  // of letting the customer pick one the server will refuse.
  paymentProviders?: {
    stripe: boolean
    paypal: boolean
  }
}

export interface UpdateSettingsPayload {
  minPickupHours: number
  minRentalHours: number
  minPickupDropoffHour: number
  maxPickupDropoffHour: number
}

// F8 / W5 S1 — connections status for /settings: booleans only, no
// secrets. `true` means the credential is present in the environment.
export interface SettingsConnections {
  stripe: boolean
  paypal: boolean
  smtp: boolean
  push: boolean
}

// 
// React types
//
export type DataEvent<T> = (data?: Data<T>) => void

export interface StatusFilterItem {
  label: string
  value: BookingStatus
  checked?: boolean
}

export interface CarFilter {
  pickupLocation: Location
  dropOffLocation: Location
  from: Date
  to: Date
}

export type CarFilterSubmitEvent = (filter: CarFilter) => void

/** R36 money growth — agency promo code (admin CRUD). Percent or
 * fixed amount, validity window, total/per-client usage caps,
 * minimum rental days/amount, optional car/category scope. */
export interface PromoCode {
  _id?: string
  supplier: string
  code: string
  kind: 'percent' | 'fixed'
  value: number
  active: boolean
  validFrom?: Date | string | null
  validTo?: Date | string | null
  usageCap?: number | null
  perClientCap?: number | null
  usageCount: number
  minDays?: number | null
  minAmount?: number | null
  carIds?: string[]
  categories?: string[]
  createdAt?: Date
  updatedAt?: Date
}

/** R36 money growth — agency extras catalogue item (child seat,
 * GPS, roof box...), priced per day or per rental, optional stock. */
export interface RentalExtra {
  _id?: string
  supplier: string
  name: { fr?: string, ar?: string, en?: string, es?: string }
  price: number
  pricingMode: 'perDay' | 'perRental'
  stock?: number | null
  active: boolean
  createdAt?: Date
  updatedAt?: Date
}

/** Client sends ids + quantity only — never an amount. */
export interface ExtraSelection {
  extraId: string
  quantity?: number
}

export interface BookingPromo {
  promoId?: string
  code: string
  kind: 'percent' | 'fixed'
  value: number
  discountAmount: number
  redeemedAt?: Date
  releasedAt?: Date
}

export interface BookingExtraLine {
  extraId: string
  name: { fr?: string, ar?: string, en?: string, es?: string }
  pricingMode: 'perDay' | 'perRental'
  unitPrice: number
  quantity: number
  days: number
  amount: number
}

/** One named server-priced line. Amounts may be negative only for
 * discount lines (promo / staff discount). */
export interface PricingLine {
  kind: 'rental' | 'option' | 'fee' | 'extra' | 'promoDiscount' | 'staffDiscount'
  label: string
  amount: number
  quantity?: number
  unitPrice?: number
  days?: number
  tierDays?: number
}

export interface CarOptions {
  cancellation?: boolean
  amendments?: boolean
  theftProtection?: boolean
  collisionDamageWaiver?: boolean
  fullInsurance?: boolean
  additionalDriver?: boolean
}





/** GA-PAR-15 — Excel import entities (scorecard #5). GA-PAR-16 adds expenses. */
export enum ImportEntity {
  Cars = 'cars',
  Clients = 'clients',
  Bookings = 'bookings',
  Expenses = 'expenses',
}

/** GA-PAR-15 — one row-level import error; `row` is the 1-based spreadsheet row (header = row 1). */
export interface ImportRowError {
  row: number
  field?: string
  /** R16 i18n: stable machine code, rendered under a localized label. */
  code?: string
  message: string
}

/**
 * GA-PAR-15 — import report, identical in shape for dry-run and commit.
 * `created` is 0 on a dry run (a dry run persists nothing).
 * F5b (W2-15): `rolledBack` is true when a commit-phase failure
 * stopped the run and the rows created so far were rolled back.
 */
export interface ImportReport {
  entity: ImportEntity
  dryRun: boolean
  totalRows: number
  validRows: number
  invalidRows: number
  created: number
  errors: ImportRowError[]
  rolledBack?: boolean
}

/**
 * GA-Q4-2 (#52) — agency-scoped global search (admin top bar).
 * One keyword across bookings (reference / client name), cars (name /
 * license plate) and clients (name / email / CIN). Read-only; the
 * server pins the agency scope, so the payload never widens it.
 * `suppliers` is used by platform-admin callers only (exactly as the
 * list endpoints accept it); agency callers omit it — the server
 * resolves their agency from the authenticated identity.
 */
export const GLOBAL_SEARCH_PER_GROUP_LIMIT = 6
export const GLOBAL_SEARCH_MAX_KEYWORD_LENGTH = 100

export interface GlobalSearchPayload {
  keyword: string
  suppliers?: string[]
}

export interface GlobalSearchHit {
  id: string
  label: string
  subtitle: string
  link: string
}

export interface GlobalSearchResult {
  bookings: GlobalSearchHit[]
  cars: GlobalSearchHit[]
  clients: GlobalSearchHit[]
}
