/**
 * R29 car-leak lane (gap-hunt #1) - the ONE shared shape for a car
 * row that leaves the server to a caller who is not credit-privileged
 * (Owner / Manager / platform Admin, see canSeeCarCredit in
 * carController).
 *
 * Before this, POST /api/frontend-cars (unauthenticated) returned the
 * whole aggregate car document - financing (purchase price,
 * instalment, lender, remaining), lastKnownLocation(+At),
 * insurancePolicyNumber/provider/type, franchise amounts, paper
 * amounts + expiry dates, the private `documents` array (filenames /
 * kinds / expiry), garage + service blocks, odometer, trash fields,
 * and the aggregate's own overlappingBookings / lateReturnBookings /
 * maxAllowedCars - and POST /api/booking-cars did the same for
 * Mechanic / CounterAgent / Accountant / ReadOnly. getCar / getCars
 * stripped credit + documents; these two doors never got the strip.
 *
 * The fix is an ALLOWLIST, not a denylist: a field added to the Car
 * schema tomorrow is private by default on these doors until someone
 * deliberately adds it here. The list is exactly what the public
 * booking flow renders/prices with (frontend Car card + checkout
 * options + bookcars-helper calculateTotalPrice) plus the identity /
 * availability fields the admin booking picker needs; the picker
 * re-reads the chosen car through getCar for anything richer
 * (franchise / insurance defaults), so nothing here needs them.
 *
 * `stripCarPrivate` is the in-place counterpart for aggregate rows a
 * caller must keep whole otherwise; new doors should prefer
 * `publicCarRow` so a future schema field cannot re-leak by default.
 */

export const PUBLIC_CAR_FIELDS = [
  '_id',
  'name',
  'licensePlate',
  'make',
  'model',
  'year',
  'supplier',
  'minimumAge',
  'locations',
  'oneWayFee',
  // price fields (calculateTotalPrice + card / checkout options)
  'dailyPrice',
  'discountedDailyPrice',
  'hourlyPrice',
  'discountedHourlyPrice',
  'biWeeklyPrice',
  'discountedBiWeeklyPrice',
  'weeklyPrice',
  'discountedWeeklyPrice',
  'monthlyPrice',
  'discountedMonthlyPrice',
  'isDateBasedPrice',
  'dateBasedPrices',
  'deposit',
  'available',
  'fullyBooked',
  'comingSoon',
  'operationalStatus',
  'fleetStatus',
  'type',
  'gearbox',
  'aircon',
  'image',
  'images',
  'seats',
  'doors',
  'fuelPolicy',
  'mileage',
  'cancellation',
  'amendments',
  'theftProtection',
  'collisionDamageWaiver',
  'fullInsurance',
  'additionalDriver',
  'range',
  'multimedia',
  'rating',
  'ratingCount',
  'trips',
  'co2',
  'tankCapacityLitres',
] as const

/**
 * Every stored/derived car field that must never ride a public or
 * non-credit-privileged row. Kept next to the allowlist so tests can
 * deep-scan a response against it and so `stripCarPrivate` and the
 * allowlist cannot drift apart unnoticed.
 */
export const PRIVATE_CAR_FIELDS = [
  // credit / financing
  'financing',
  'financingPaidAmount',
  // where the car physically is
  'lastKnownLocation',
  'lastKnownLocationAt',
  // insurance policy + franchise (agency paper, not the rental offer;
  // the public offer carries fullInsurance / collisionDamageWaiver
  // option prices above, which stay)
  'insuranceProvider',
  'insuranceType',
  'insurancePolicyNumber',
  'franchiseAmount',
  'franchiseReducedAmount',
  'franchiseBuybackDailyRate',
  // paper amounts + expiry dates
  'insuranceAmount',
  'vignetteAmount',
  'technicalInspectionAmount',
  'gpsAmount',
  'insuranceExpiryDate',
  'technicalInspectionExpiryDate',
  'vignetteExpiryDate',
  'gpsExpiryDate',
  'otherDocumentExpiryDate',
  'paperRows',
  // privately stored documents (filenames/kinds/expiry leak even
  // though the files themselves are gated)
  'documents',
  // operator-only state
  'odometerKm',
  'garage',
  'service',
  'blockOnPay',
  'bookingReservationVersion',
  'deletedAt',
  'deletedBy',
  'deletedByName',
  'deleteReason',
  'trashHistory',
  'supplierMissing',
  'identityMissing',
  // aggregate by-products that were never meant to leave
  'overlappingBookings',
  'lateReturnBookings',
  'maxAllowedCars',
  '_supplierId',
] as const

const PUBLIC_SUPPLIER_FIELDS = [
  '_id',
  'fullName',
  'avatar',
  'priceChangeRate',
  'payLater',
  'licenseRequired',
] as const

const PUBLIC_DATE_BASED_PRICE_FIELDS = [
  '_id',
  'startDate',
  'endDate',
  'dailyPrice',
] as const

type Row = Record<string, unknown>

const pick = (row: Row, fields: readonly string[]): Row => {
  const out: Row = {}
  for (const field of fields) {
    if (field in row) {
      out[field] = row[field]
    }
  }
  return out
}

// Plain objects only: an ObjectId / Date riding in a nested field
// (booking-cars carries dateBasedPrices as raw ids) must pass
// through untouched, never be picked into an empty object.
const isRow = (value: unknown): value is Row => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Allowlisted copy of a car row for public / non-credit-privileged
 * callers. Present keys only (absent stays absent, so set-vs-unset is
 * indistinguishable for private data and optional public fields keep
 * their shape). The nested supplier and date-based prices are
 * allowlisted too; `locations` rides as stored (ids on the list
 * doors). The input row is never mutated.
 */
export const publicCarRow = <T extends Row>(car: T): Row => {
  const out = pick(car, PUBLIC_CAR_FIELDS)
  if (isRow(out.supplier)) {
    out.supplier = pick(out.supplier, PUBLIC_SUPPLIER_FIELDS)
  }
  if (Array.isArray(out.dateBasedPrices)) {
    out.dateBasedPrices = out.dateBasedPrices.map((price) => (
      isRow(price) ? pick(price, PUBLIC_DATE_BASED_PRICE_FIELDS) : price
    ))
  }
  return out
}

/**
 * R29 residual ruling (getCars bulk list): policy identity,
 * franchise amounts and GPS data are masked for CounterAgent /
 * Mechanic / Accountant rows. No maintenance need was proven for
 * any of the three: the mechanic's proven surface is `service` +
 * `garage` (kept, see below), the counter's franchise/insurance
 * defaults are read per chosen car through the agency getCar door
 * (CreateBooking / UpdateBooking), and the accountant reads money
 * through expense/booking doors, not the fleet list. Paper expiry
 * dates (insurance/vignette/visite) stay: counter must not rent a
 * car whose papers expired and mechanic renews them. GPS paper
 * expiry goes with the GPS block - its only reader is the
 * ManageFleet car form (UpdateCar), which none of the three hold.
 * ReadOnly is deliberately NOT masked here: it is the audit role
 * (same ruling as the work-order expenseTotal in the car-leak
 * lane); Owner / Manager / Admin are unchanged everywhere.
 */
export const POLICY_FRANCHISE_GPS_FIELDS = [
  'insuranceProvider',
  'insuranceType',
  'insurancePolicyNumber',
  'franchiseAmount',
  'franchiseReducedAmount',
  'franchiseBuybackDailyRate',
  'lastKnownLocation',
  'lastKnownLocationAt',
  'gpsAmount',
  'gpsExpiryDate',
] as const

/**
 * In-place removal of the policy/franchise/GPS block above, for
 * staff list rows that otherwise keep the operator shape
 * (service/garage/odometer/paper expiries stay - the mechanic's
 * maintenance surface reads service/garage through getCars).
 */
export const stripPolicyFranchiseGps = <T extends Row>(car: T): T => {
  for (const field of POLICY_FRANCHISE_GPS_FIELDS) {
    delete car[field]
  }
  return car
}

/**
 * In-place removal of every private field, for rows a caller must
 * otherwise keep whole. Prefer `publicCarRow` on new doors.
 */
export const stripCarPrivate = <T extends Row>(car: T): T => {
  for (const field of PRIVATE_CAR_FIELDS) {
    delete car[field]
  }
  return car
}
