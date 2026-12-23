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
 *  1 profile    legal name/address/phone/real email/ICE/RC/IF/
 *               patente/stamp all present, no TEST/.local values
 *  2 money      real WhatsApp (>=9 digits) + RIB/IBAN (>=10 chars)
 *  3 locations  >=1 non-TEST location
 *  4 cars       >=1 available car: plate, daily price, deposit,
 *               insurance type/policy/expiry, franchise (unless the
 *               type carries none), technical + vignette expiry,
 *               >=1 scanned paper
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
}

export interface SetupProgress {
  steps: SetupStep[]
  doneCount: number
  total: number
  complete: boolean
  nextStepId: SetupStepId | null
}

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
}

export interface SetupCarSnapshot {
  name?: string | null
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
}

export interface SetupClientSnapshot {
  cinNumber?: string | null
  passportNumber?: string | null
  licenseNumber?: string | null
}

export interface SetupSnapshot {
  supplier?: SetupSupplierSnapshot | null
  bankIban?: string | null
  /** null/undefined = unreadable; otherwise location names. */
  locationNames?: (string | null | undefined)[] | null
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
const digits = (v: unknown): string => text(v).replace(/\D/g, '')
const isTestValue = (v: unknown): boolean => /\btest\b|demo|example|exemple/i.test(text(v))
const realText = (v: unknown): boolean => text(v).length > 0 && !isTestValue(v)
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0
const hasDate = (v: unknown): boolean => {
  if (!v) return false
  const t = new Date(v as string).getTime()
  return Number.isFinite(t)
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
    ['PHONE', digits(sup.phone).length >= 9],
    ['EMAIL', realText(sup.email) && text(sup.email).includes('@') && !/\.local$/i.test(text(sup.email))],
    ['ICE', realText(sup.ice)],
    ['RC', realText(sup.registreCommerce)],
    ['IF', realText(sup.identifiantFiscal)],
    ['PATENTE', realText(sup.patente)],
    ['STAMP', text(sup.stampFile).length > 0],
  ]
  const missing = checks.filter(([, ok]) => !ok).map(([k]) => k)
  return step('profile', missing.length === 0 ? 'done' : 'todo', missing)
}

const whatsappRibStep = (s: SetupSnapshot): SetupStep => {
  const supplier = s.supplier && typeof s.supplier === 'object' ? s.supplier : null
  if (!supplier && s.bankIban == null) return step('whatsapp-rib', 'unknown')
  const whatsappOk = digits(supplier?.whatsappNumber).length >= 9 && !isTestValue(supplier?.whatsappNumber)
  const ribOk = digits(supplier?.rib).length >= 10
    || text(s.bankIban).replace(/[^a-z0-9]/gi, '').length >= 10
  const missing = [
    ...(whatsappOk ? [] : ['WHATSAPP']),
    ...(ribOk ? [] : ['RIB']),
  ]
  return step('whatsapp-rib', missing.length === 0 ? 'done' : 'todo', missing)
}

const locationsStep = (s: SetupSnapshot): SetupStep => {
  if (!Array.isArray(s.locationNames)) return step('locations', 'unknown')
  const real = s.locationNames.filter((n) => realText(n))
  return real.length > 0 ? step('locations', 'done') : step('locations', 'todo', ['LOCATION'])
}

const carMissing = (car: SetupCarSnapshot): string[] => {
  const type = text(car.insuranceType)
  const franchiseNeeded = !/rc|zero|none|sans/i.test(type)
  const checks: [string, boolean][] = [
    ['CAR', car.available === true && !isTestValue(car.name)],
    ['PLATE', realText(car.licensePlate)],
    ['PRICE', positive(car.dailyPrice)],
    ['DEPOSIT', positive(car.deposit)],
    ['INSURANCE_TYPE', type.length > 0],
    ['INSURANCE_POLICY', realText(car.insurancePolicyNumber)],
    ['INSURANCE_EXPIRY', hasDate(car.insuranceExpiryDate)],
    ['FRANCHISE', !franchiseNeeded || positive(car.franchiseAmount)],
    ['TECHNICAL', hasDate(car.technicalInspectionExpiryDate)],
    ['VIGNETTE', hasDate(car.vignetteExpiryDate)],
    ['CAR_SCAN', Array.isArray(car.documents) && car.documents.length > 0],
  ]
  return checks.filter(([, ok]) => !ok).map(([k]) => k)
}

const carsStep = (s: SetupSnapshot): SetupStep => {
  if (!Array.isArray(s.cars)) return step('cars', 'unknown')
  const cars = objects(s.cars)
  if (cars.length === 0) return step('cars', 'todo', ['CAR'])
  // Report the gaps of the most complete car: that is the shortest
  // path to done, not a pile of every car's gaps.
  const best = cars.map(carMissing).sort((a, b) => a.length - b.length)[0]
  return best.length === 0 ? step('cars', 'done') : step('cars', 'todo', best)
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
  if (!Array.isArray(s.memberships) && !s.currentRole) return step('logins', 'unknown')
  const active = objects(s.memberships).filter(
    (m) => !m.status || /active/i.test(text(m.status)),
  )
  const has = (role: string) => active.some((m) => text(m.role).toLowerCase() === role)
    || text(s.currentRole).toLowerCase() === role
  const missing = [
    ...(has('owner') ? [] : ['OWNER']),
    ...(has('manager') ? [] : ['MANAGER']),
  ]
  return step('logins', missing.length === 0 ? 'done' : 'todo', missing)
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
  const next = steps.find((x) => x.status !== 'done')
  return {
    steps,
    doneCount,
    total: steps.length,
    complete: doneCount === steps.length,
    nextStepId: next ? next.id : null,
  }
}
