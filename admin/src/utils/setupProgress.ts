/**
 * First-run setup progress (23 Dec 2026) — pure computation, no I/O.
 *
 * The /setup page and the dashboard banner feed this a snapshot built
 * from the existing services; every field is optional and `null`
 * means "could not be read" (permission or error). Unknown is never
 * counted as done, and this module never throws on malformed input:
 * a setup hint must not crash the dashboard.
 *
 * Done rules (one real, complete example is enough per step):
 *  1 profile    legal name/address/Moroccan phone/real email
 *               (dot in domain)/ICE (15 digits only)/RC/IF/patente
 *               as plausible fiscal numbers (digit-bearing, not
 *               placeholder)/stamp image file, no TEST/.local
 *  2 money      real Moroccan WhatsApp + RIB (exactly 24 digits)
 *  3 locations  >=1 non-TEST location
 *  4 cars       >=1 available car: plate, daily price, deposit,
 *               photos, insurance type/policy/expiry (not expired),
 *               franchise (unless the type carries none), technical
 *               + vignette expiry (not expired), >=1 scanned paper;
 *               "available" is reported last — flip it only once the
 *               price/photos/papers are real
 *  5 clients    >=1 client with CIN-or-passport + licence number
 *  6 logins     active Owner AND active Manager (the signed-in
 *               owner/manager counts for their own side)
 *  7 cash       a cash session has been opened at least once
 *               (opening balance may legitimately be 0)
 *  8 contract   >=1 booking completed end to end
 *  9 go-live    pre-flight ready (zero blocking items)
 */

export type SetupStepId =
  | 'profile' | 'whatsapp-rib' | 'locations' | 'cars' | 'clients'
  | 'logins' | 'cash' | 'first-contract' | 'go-live'

export type SetupStepStatus = 'done' | 'todo' | 'unknown'

export interface SetupStep {
  id: SetupStepId
  status: SetupStepStatus
  /** FIELD_* lang-key suffixes still missing (empty when done/unknown). */
  missing: string[]
  /** Best (most complete) car id, so the step can deep-link to its edit screen. */
  carId?: string | null
}

export interface SetupProgress {
  steps: SetupStep[]
  doneCount: number
  /**
   * Lane D (28 Dec 2026): the agency can already receive real
   * bookings when the money contact (WhatsApp+single RIB), a real
   * pickup location and one bookable car are done. Clients / cash /
   * first completed contract are first-success proof, not setup
   * prerequisites -- a trial agency must see "ready" before its
   * first customer exists, not a permanent incomplete checklist.
   */
  readyToReceiveBookings: boolean
  /** Done/total over setup steps only (excl. first-success steps). */
  setupDoneCount: number
  setupTotal: number
  /** Done/total over the 3 essential steps (location, car, WhatsApp/RIB). */
  essentialDoneCount: number
  essentialTotal: number
  /** Steps that could not be read (permission/error) — never done, never "missing". */
  unknownCount: number
  total: number
  complete: boolean
  nextStepId: SetupStepId | null
}

/**
 * First-time simplification (29 Dec 2026, lane B vs Car-Pro short
 * forms): a new agency faces 3 essential steps, not 9 equal ones.
 * Essential = exactly the ready-to-receive set, in dependency order
 * (pickup location before the car that needs it, money contact
 * last). Later = fiscal profile, go-live check, manager login --
 * needed before real money/publish, never before the first car.
 * First success = outcomes (client, cash, completed contract),
 * not setup prerequisites. Done rules are unchanged.
 */
export const ESSENTIAL_STEP_IDS: SetupStepId[] = ['locations', 'cars', 'whatsapp-rib']
export const LATER_STEP_IDS: SetupStepId[] = ['profile', 'go-live', 'logins']
export const FIRST_SUCCESS_STEP_IDS: SetupStepId[] = ['clients', 'cash', 'first-contract']
/** Next-action order: essential first, manager login last (solo owner). */
export const NEXT_STEP_ORDER: SetupStepId[] = [
  ...ESSENTIAL_STEP_IDS, 'profile', 'go-live', ...FIRST_SUCCESS_STEP_IDS, 'logins',
]

export interface SetupSupplierSnapshot {
  fullName?: string | null
  email?: string | null
  phone?: string | null
  location?: string | null
  fiscalAddress?: string | null
  city?: string | null
  ice?: string | null
  registreCommerce?: string | null
  identifiantFiscal?: string | null
  patente?: string | null
  stampFile?: string | null
  whatsappNumber?: string | null
  rib?: string | null
  /** false = storefront fully hidden (cars leave public search). */
  publiclyListed?: boolean | null
}

export interface SetupCarSnapshot {
  _id?: string | null
  name?: string | null
  /** Cover photo filename. */
  image?: string | null
  /** Gallery photo filenames. */
  images?: (string | null | undefined)[] | null
  licensePlate?: string | null
  dailyPrice?: number | null
  deposit?: number | null
  available?: boolean | null
  insuranceType?: string | null
  insurancePolicyNumber?: string | null
  insuranceExpiryDate?: string | Date | null
  franchiseAmount?: number | null
  technicalInspectionExpiryDate?: string | Date | null
  vignetteExpiryDate?: string | Date | null
  documents?: unknown[] | null
  /** Pickup locations assigned to the car; undefined = not read. */
  locations?: unknown[] | null
  /** Storefront excludes coming-soon / fully-booked cars from search. */
  comingSoon?: boolean | null
  fullyBooked?: boolean | null
  /** 'maintenance' | 'stopped' cars are not bookable, available or not. */
  operationalStatus?: string | null
}

export interface SetupLocationSnapshot {
  name?: string | null
  /** Localized names; a location with no Arabic value is invisible
   *  in the Arabic storefront/admin (proven live 28 Dec 2026). */
  values?: { language?: string | null, value?: string | null }[] | null
}

export interface SetupClientSnapshot {
  cinNumber?: string | null
  passportNumber?: string | null
  licenseNumber?: string | null
}

export interface SetupSnapshot {
  supplier?: SetupSupplierSnapshot | null
  /**
   * Bank-details IBAN/RIB: string = read ('' = read, empty),
   * null/undefined = not read (permission or error) — unknown,
   * never reported as missing.
   */
  bankIban?: string | null
  /** null/undefined = unreadable; otherwise location names. */
  locationNames?: (string | null | undefined)[] | null
  /** Richer location rows (localized values); preferred when read. */
  locations?: SetupLocationSnapshot[] | null
  cars?: SetupCarSnapshot[] | null
  clients?: SetupClientSnapshot[] | null
  memberships?: { role?: string | null, status?: string | null }[] | null
  /** Role of the signed-in user ('owner' | 'manager' | ...), if known. */
  currentRole?: string | null
  cashSessions?: { status?: string | null, openingBalance?: number | null }[] | null
  bookings?: { lifecycle?: string | null, status?: string | null }[] | null
  /** true = zero blocking, false = blocking remain, null = unreadable. */
  preflightReady?: boolean | null
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const isTestValue = (v: unknown): boolean => /\btest\b|demo|example|exemple/i.test(text(v))
const realText = (v: unknown): boolean => text(v).length > 0 && !isTestValue(v)
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0
const hasDate = (v: unknown): boolean => {
  if (!v) return false
  const t = new Date(v as string).getTime()
  return Number.isFinite(t)
}
/** Expiry dates must still be valid today — an expired paper is not ready. */
const hasFutureDate = (v: unknown): boolean => {
  if (!hasDate(v)) return false
  const d = new Date(v as string)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return d.getTime() >= today.getTime()
}
/** Obvious placeholder digit strings (0600000000, 111111111, 123456789). */
const isPlaceholderDigits = (d: string): boolean => (
  /^(\d)\1+$/.test(d) || /(\d)\1{6,}$/.test(d) || '0123456789'.includes(d) || '9876543210'.includes(d)
)
/** Longest ascending/descending consecutive run (0612345678 -> 9). */
const longestSequentialRun = (d: string): number => {
  let best = d.length > 0 ? 1 : 0
  let run = best
  let dir = 0
  for (let i = 1; i < d.length; i += 1) {
    const step = Number(d[i]) - Number(d[i - 1])
    if ((step === 1 || step === -1) && step === dir) {
      run += 1
    } else if (step === 1 || step === -1) {
      run = 2
      dir = step
    } else {
      run = 1
      dir = 0
    }
    if (run > best) best = run
  }
  return best
}
const isPlaceholderPhone = (subscriber: string): boolean => (
  isPlaceholderDigits(subscriber)
  // Sequential filler (0612345678, 0601234567, 0654321098): a run of
  // 7+ consecutive digits is a typed example, not a counter number.
  // Shorter runs stay allowed — real numbers contain 123456 by chance.
  || longestSequentialRun(subscriber) >= 7
  // Repeated pair/triple filler (0606060606, 0610610610).
  || /^(\d{2})\1{3,}/.test(subscriber)
  || /^(\d{3})\1{2,}/.test(subscriber)
)
/**
 * Moroccan number only: 05/06/07 + 8 digits, or +212/00212 + the
 * 9-digit subscriber (5/6/7...). A foreign or placeholder number
 * must never tick the profile/WhatsApp steps — customers write to
 * the Moroccan counter number, and the guidance says so.
 */
const realPhone = (v: unknown): boolean => {
  if (isTestValue(v)) return false
  const compact = text(v).replace(/[\s.()-]/g, '')
  const match = /^(?:\+212|00212|0)([5-7]\d{8})$/.exec(compact)
  return !!match && !isPlaceholderPhone(match[1])
}
/**
 * Moroccan RIB is exactly 24 digits (spaces/dashes as separators
 * only). 25+ digits, letters, or an IBAN-shaped string never tick:
 * the guidance asks for the 24-digit RIB copied from the statement.
 */
const realRib = (v: unknown): boolean => {
  const compact = text(v).replace(/[\s-]/g, '')
  return /^\d{24}$/.test(compact) && !isPlaceholderDigits(compact)
}
/**
 * Canonical 24-digit RIB for comparison: a Moroccan IBAN is
 * MA + 2 check digits + the 24-digit RIB, so MA-prefixed bank
 * details and a bare profile RIB naming the same account match.
 * Returns '' when the value is not a real RIB/IBAN shape.
 */
const canonicalRib = (v: unknown): string => {
  const compact = text(v).replace(/[\s-]/g, '').toUpperCase()
  const rib = /^MA\d{2}(\d{24})$/.test(compact) ? compact.slice(4) : compact
  return realRib(rib) ? rib : ''
}
/** ICE is exactly 15 digits and nothing else (separators aside). */
const realIce = (v: unknown): boolean => {
  const compact = text(v).replace(/[\s-]/g, '')
  return /^\d{15}$/.test(compact) && !isPlaceholderDigits(compact)
}
/**
 * Real email: one @, a dot in the domain with a 2+ letter TLD, no
 * leading/trailing/consecutive dots, never a .local/test address.
 * "a@b" or "a@.ma" must not tick the profile step.
 */
const realEmail = (v: unknown): boolean => {
  const email = text(v)
  if (!realText(email) || /\.local$/i.test(email) || email.includes('..')) return false
  return /^[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(email)
}

/**
 * R6 truth (gap-hunt #10 weak ticks): RC/IF/patente used to tick on
 * any non-TEST text ("abc", "x"). No single official format is
 * enforced anywhere else in the app, so this stays a plausibility
 * floor, not an invented format: at least 3 chars, carries a digit,
 * only number-ish characters (letters allowed for a city suffix,
 * e.g. "12345 Tanger"), never all-same-digit placeholder.
 */
const realFiscalNumber = (v: unknown): boolean => {
  const value = text(v)
  if (!realText(value) || value.length < 3) return false
  if (!/\d/.test(value)) return false
  if (!/^[\p{L}\d][\p{L}\d\s./-]*$/u.test(value)) return false
  const digits = value.replace(/\D/g, '')
  return digits.length >= 3 && !/^(\d)\1+$/.test(digits)
}
/** Stamp tick: a real image filename/path, not any non-empty text. */
const realStamp = (v: unknown): boolean => {
  const value = text(v)
  return realText(value) && /\.(png|jpe?g|webp|svg)(\?.*)?$/i.test(value)
}

const objects = <T, >(rows: T[] | null | undefined): T[] => (
  Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : []
)

const step = (id: SetupStepId, status: SetupStepStatus, missing: string[] = []): SetupStep => (
  { id, status, missing: status === 'done' ? [] : missing }
)

const profileStep = (s: SetupSnapshot): SetupStep => {
  if (!s.supplier || typeof s.supplier !== 'object') return step('profile', 'unknown')
  const sup = s.supplier
  const checks: [string, boolean][] = [
    ['LEGAL_NAME', realText(sup.fullName)],
    ['ADDRESS', realText(sup.fiscalAddress) || realText(sup.location)],
    ['PHONE', realPhone(sup.phone)],
    ['EMAIL', realEmail(sup.email)],
    ['ICE', realIce(sup.ice)],
    ['RC', realFiscalNumber(sup.registreCommerce)],
    ['IF', realFiscalNumber(sup.identifiantFiscal)],
    ['PATENTE', realFiscalNumber(sup.patente)],
    ['STAMP', realStamp(sup.stampFile)],
    // A hidden storefront (publiclyListed=false) receives no public
    // bookings however complete the profile is; absent = listed.
    ['STOREFRONT_HIDDEN', sup.publiclyListed !== false],
  ]
  const missing = checks.filter(([, ok]) => !ok).map(([k]) => k)
  return step('profile', missing.length === 0 ? 'done' : 'todo', missing)
}

const whatsappRibStep = (s: SetupSnapshot): SetupStep => {
  const supplier = s.supplier && typeof s.supplier === 'object' ? s.supplier : null
  // Each half is ok / known-missing / unknown (unreadable). Unknown is
  // never reported as missing: a manager who cannot read bank details
  // must not be told the RIB is missing when it may already exist.
  const whatsapp: 'ok' | 'missing' | 'unknown' = !supplier
    ? 'unknown'
    : realPhone(supplier.whatsappNumber) ? 'ok' : 'missing'
  const bankRead = typeof s.bankIban === 'string'
  // Two RIB homes exist (supplier profile + bank details) and the
  // storefront shows bank-details IBAN first while booking/invoice
  // surfaces use the profile RIB. Both real but different = the
  // customer can be shown two accounts; never tick that done.
  const profileRib = canonicalRib(supplier?.rib)
  const bankRib = bankRead ? canonicalRib(s.bankIban) : ''
  if (profileRib && bankRib && profileRib !== bankRib) {
    return step('whatsapp-rib', 'todo', [
      ...(whatsapp === 'missing' ? ['WHATSAPP'] : []),
      'RIB_MISMATCH',
    ])
  }
  const ribOk = Boolean(profileRib || bankRib)
  const rib: 'ok' | 'missing' | 'unknown' = ribOk
    ? 'ok'
    : supplier && bankRead ? 'missing' : 'unknown'
  if (whatsapp === 'ok' && rib === 'ok') { return step('whatsapp-rib', 'done') }
  const missing = [
    ...(whatsapp === 'missing' ? ['WHATSAPP'] : []),
    ...(rib === 'missing' ? ['RIB'] : []),
  ]
  if (missing.length > 0) { return step('whatsapp-rib', 'todo', missing) }
  return step('whatsapp-rib', 'unknown')
}

const locationsStep = (s: SetupSnapshot): SetupStep => {
  // Rich rows: one real location named in French AND Arabic. A
  // location missing a language value is invisible in that UI
  // language, so a French-only pickup point silently loses every
  // Arabic customer -- that is not a finished setup step.
  if (Array.isArray(s.locations)) {
    const rows = objects(s.locations)
    const named = rows.filter((l) => realText(l.name)
      || (Array.isArray(l.values) && l.values.some((v) => realText(v?.value))))
    if (named.length === 0) return step('locations', 'todo', ['LOCATION'])
    const bilingual = named.some((l) => {
      const values = Array.isArray(l.values) ? l.values : []
      const has = (lang: string) => values.some(
        (v) => text(v?.language).toLowerCase().startsWith(lang) && realText(v?.value),
      )
      return has('fr') && has('ar')
    })
    return bilingual
      ? step('locations', 'done')
      : step('locations', 'todo', ['LOCATION_LANG'])
  }
  if (!Array.isArray(s.locationNames)) return step('locations', 'unknown')
  const real = s.locationNames.filter((n) => realText(n))
  return real.length > 0 ? step('locations', 'done') : step('locations', 'todo', ['LOCATION'])
}

const carMissing = (car: SetupCarSnapshot): string[] => {
  const type = text(car.insuranceType)
  const franchiseNeeded = !/rc|zero|none|sans/i.test(type)
  const hasPhoto = text(car.image).length > 0
    || (Array.isArray(car.images) && car.images.some((i) => text(i).length > 0))
  const checks: [string, boolean][] = [
    ['PLATE', realText(car.licensePlate)],
    ['PRICE', positive(car.dailyPrice)],
    ['DEPOSIT', positive(car.deposit)],
    ['CAR_PHOTOS', hasPhoto],
    ['INSURANCE_TYPE', type.length > 0],
    ['INSURANCE_POLICY', realText(car.insurancePolicyNumber)],
    ['INSURANCE_EXPIRY', hasFutureDate(car.insuranceExpiryDate)],
    ['FRANCHISE', !franchiseNeeded || positive(car.franchiseAmount)],
    ['TECHNICAL', hasFutureDate(car.technicalInspectionExpiryDate)],
    ['VIGNETTE', hasFutureDate(car.vignetteExpiryDate)],
    ['CAR_SCAN', Array.isArray(car.documents) && car.documents.length > 0],
    // A bookable car with no pickup location cannot be found or
    // collected by a storefront customer. Only judged when the
    // locations array was actually read (undefined = unknown).
    ['CAR_LOCATION', !Array.isArray(car.locations) || car.locations.length > 0],
    // Available last: a car must not go live before price/photos/papers.
    // Coming-soon / fully-booked / maintenance / stopped cars are
    // excluded from storefront search, so they never tick this step
    // (undefined legacy fields keep the old rule).
    ['CAR', car.available === true && !isTestValue(car.name)
      && car.comingSoon !== true && car.fullyBooked !== true
      && !/maintenance|stopped/i.test(text(car.operationalStatus))],
  ]
  return checks.filter(([, ok]) => !ok).map(([k]) => k)
}

const carsStep = (s: SetupSnapshot): SetupStep => {
  if (!Array.isArray(s.cars)) { return step('cars', 'unknown') }
  const cars = objects(s.cars)
  if (cars.length === 0) { return step('cars', 'todo', ['CAR']) }
  // Report the gaps of the most complete car: that is the shortest
  // path to done, not a pile of every car's gaps.
  const ranked = cars
    .map((car) => ({ car, missing: carMissing(car) }))
    .sort((a, b) => a.missing.length - b.missing.length)
  const best = ranked[0]
  const result = best.missing.length === 0
    ? step('cars', 'done')
    : step('cars', 'todo', best.missing)
  result.carId = text(best.car._id) || null
  return result
}

const clientsStep = (s: SetupSnapshot): SetupStep => {
  if (!Array.isArray(s.clients)) return step('clients', 'unknown')
  const clients = objects(s.clients)
  if (clients.length === 0) return step('clients', 'todo', ['CLIENT'])
  const gaps = clients.map((c) => [
    ...((realText(c.cinNumber) || realText(c.passportNumber)) ? [] : ['CIN']),
    ...(realText(c.licenseNumber) ? [] : ['LICENCE']),
  ]).sort((a, b) => a.length - b.length)[0]
  return gaps.length === 0 ? step('clients', 'done') : step('clients', 'todo', gaps)
}

const loginsStep = (s: SetupSnapshot): SetupStep => {
  const membershipsRead = Array.isArray(s.memberships)
  const active = objects(s.memberships).filter(
    (m) => !m.status || /active/i.test(text(m.status)),
  )
  const has = (role: string) => active.some((m) => text(m.role).toLowerCase() === role)
    || text(s.currentRole).toLowerCase() === role
  if (has('owner') && has('manager')) { return step('logins', 'done') }
  // Memberships unreadable (e.g. accountant, who cannot list the team):
  // the signed-in role proves only its own side — the rest is unknown,
  // never reported as a missing account.
  if (!membershipsRead) { return step('logins', 'unknown') }
  const missing = [
    ...(has('owner') ? [] : ['OWNER']),
    ...(has('manager') ? [] : ['MANAGER']),
  ]
  return step('logins', 'todo', missing)
}

const cashStep = (s: SetupSnapshot): SetupStep => {
  if (!Array.isArray(s.cashSessions)) return step('cash', 'unknown')
  return objects(s.cashSessions).length > 0 ? step('cash', 'done') : step('cash', 'todo', ['CASH'])
}

const contractStep = (s: SetupSnapshot): SetupStep => {
  if (!Array.isArray(s.bookings)) return step('first-contract', 'unknown')
  const done = objects(s.bookings).some((b) => /completed/i.test(text(b.lifecycle)))
  return done ? step('first-contract', 'done') : step('first-contract', 'todo', ['CONTRACT'])
}

const goLiveStep = (s: SetupSnapshot): SetupStep => {
  if (s.preflightReady == null) return step('go-live', 'unknown')
  return s.preflightReady ? step('go-live', 'done') : step('go-live', 'todo', ['GOLIVE'])
}

export const computeSetupProgress = (snapshot: SetupSnapshot | null | undefined): SetupProgress => {
  const s: SetupSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : {}
  let steps: SetupStep[]
  try {
    steps = [
      profileStep(s),
      whatsappRibStep(s),
      locationsStep(s),
      carsStep(s),
      clientsStep(s),
      loginsStep(s),
      cashStep(s),
      contractStep(s),
      goLiveStep(s),
    ]
  } catch {
    // Fail soft: unreadable shape = everything unknown, never a crash.
    const ids: SetupStepId[] = [
      'profile', 'whatsapp-rib', 'locations', 'cars', 'clients',
      'logins', 'cash', 'first-contract', 'go-live',
    ]
    steps = ids.map((id) => step(id, 'unknown'))
  }
  const doneCount = steps.filter((x) => x.status === 'done').length
  const unknownCount = steps.filter((x) => x.status === 'unknown').length
  // Setup steps finish before first-success steps are even possible
  // (no client / cash / completed contract exists before go-live),
  // so the next-action CTA walks setup first, go-live included,
  // and only then points at first-success proof. An unknown step
  // may already be done (unreadable != missing), so it must never
  // hijack the CTA; unknowns are handled by the retry button.
  const setupIds: SetupStepId[] = [
    'profile', 'whatsapp-rib', 'locations', 'cars', 'logins', 'go-live',
  ]
  const isDone = (id: SetupStepId) => steps.some((x) => x.id === id && x.status === 'done')
  // Essential steps first (location -> car -> WhatsApp/RIB): the CTA
  // must never sit on fiscal papers while no car can be booked.
  const byId = new Map(steps.map((x) => [x.id, x]))
  const next = NEXT_STEP_ORDER.map((id) => byId.get(id)).find((x) => x?.status === 'todo')
  return {
    steps,
    doneCount,
    unknownCount,
    total: steps.length,
    complete: doneCount === steps.length,
    nextStepId: next ? next.id : null,
    readyToReceiveBookings: isDone('whatsapp-rib') && isDone('locations') && isDone('cars')
      && s.supplier?.publiclyListed !== false,
    setupDoneCount: steps.filter((x) => setupIds.includes(x.id) && x.status === 'done').length,
    setupTotal: setupIds.length,
    essentialDoneCount: ESSENTIAL_STEP_IDS.filter((id) => isDone(id)).length,
    essentialTotal: ESSENTIAL_STEP_IDS.length,
  }
}
