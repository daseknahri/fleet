/**
 * R5 setup truth (29 Dec 2026, gap-hunt #10) — ranking helpers for
 * the uncapped setup candidate scan. Ranking only: the client's
 * pure computeSetupProgress decides done/todo from the returned
 * rows, so completeness rules live in exactly one place. A complete
 * car scores the maximum, so it is always inside the returned top
 * rows however large the fleet.
 */

export interface SetupCarCandidate {
  _id?: unknown
  name?: string | null
  image?: string | null
  images?: Array<string | null | undefined> | null
  licensePlate?: string | null
  dailyPrice?: number | null
  deposit?: number | null
  available?: boolean | null
  insuranceType?: string | null
  insurancePolicyNumber?: string | null
  insuranceExpiryDate?: Date | string | null
  franchiseAmount?: number | null
  technicalInspectionExpiryDate?: Date | string | null
  vignetteExpiryDate?: Date | string | null
  documents?: unknown[] | null
  locations?: unknown[] | null
  comingSoon?: boolean | null
  fullyBooked?: boolean | null
  operationalStatus?: string | null
}

const setupText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const setupPositive = (value: unknown): boolean => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
)
const setupFutureDate = (value: unknown, now: Date): boolean => {
  if (!value) return false
  const time = new Date(value as string).getTime()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Number.isFinite(time) && time >= todayStart
}

/** Presence score mirroring the setup car checks — ranking only. */
export const setupCarScore = (car: SetupCarCandidate, now = new Date()): number => {
  const type = setupText(car.insuranceType)
  const franchiseNeeded = !/rc|zero|none|sans/i.test(type)
  const checks = [
    setupText(car.licensePlate).length > 0,
    setupPositive(car.dailyPrice),
    setupPositive(car.deposit),
    setupText(car.image).length > 0
      || (Array.isArray(car.images) && car.images.some((image) => setupText(image).length > 0)),
    type.length > 0,
    setupText(car.insurancePolicyNumber).length > 0,
    setupFutureDate(car.insuranceExpiryDate, now),
    !franchiseNeeded || setupPositive(car.franchiseAmount),
    setupFutureDate(car.technicalInspectionExpiryDate, now),
    setupFutureDate(car.vignetteExpiryDate, now),
    Array.isArray(car.documents) && car.documents.length > 0,
    !Array.isArray(car.locations) || car.locations.length > 0,
    car.available === true && car.comingSoon !== true && car.fullyBooked !== true
      && !/maintenance|stopped/i.test(setupText(car.operationalStatus)),
  ]
  return checks.filter(Boolean).length
}

export const rankSetupCars = <T extends SetupCarCandidate>(
  cars: T[],
  now = new Date(),
  limit = 20,
): T[] => [...cars]
  .sort((a, b) => setupCarScore(b, now) - setupCarScore(a, now))
  .slice(0, limit)
