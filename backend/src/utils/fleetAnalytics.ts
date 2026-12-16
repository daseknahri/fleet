/**
 * R30 — fleet occupancy / per-car analytics arithmetic (pure).
 *
 * The reports builder already computed per-car occupancy for cars
 * that had bookings, but idle cars never appeared, there was no
 * fleet-level occupancy headline (rented car-days ÷ available
 * car-days), and no monthly owner value summary to argue renewal
 * from. This module is the shared arithmetic; reportController feeds
 * it the same computePeriod figures the builder uses, so the numbers
 * cannot drift from the established metric dictionary.
 *
 * Definitions (dictionary addition v2026-12-16.1):
 * - rentedDays(car) = Σ booking intersectDays in the period, capped
 *   at periodDays (overlapping bookings on one car cannot push a
 *   car past 100% — the cap is reported, not hidden).
 * - occupancyPct(car) = rentedDays ÷ periodDays × 100.
 * - availableCarDays = fleetSize × periodDays, where fleetSize is
 *   every non-trashed car of the agency (idle cars included — that
 *   is the point of the headline).
 * - fleetOccupancyPct = Σ rentedDays ÷ availableCarDays × 100
 *   (null when the fleet is empty, never NaN).
 * - net(car) = collected − paidExpenses (cash basis, as everywhere).
 */

export interface FleetCarInput {
  carId: string
  carName: string
  bookingsCount: number
  rentedDaysRaw: number
  contractAmount: number
  collected: number
  remaining: number
  expenses: number
  paidExpenses: number
}

export interface FleetCarRow extends FleetCarInput {
  rentedDays: number
  occupancyPct: number
  net: number
  netAccrued: number
}

export interface FleetAnalytics {
  periodDays: number
  fleetSize: number
  availableCarDays: number
  rentedCarDays: number
  fleetOccupancyPct: number | null
  idleCars: number
  rows: FleetCarRow[]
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

const round = (value: number): number => Math.round(value * 100) / 100

export const computeFleetAnalytics = (cars: FleetCarInput[], periodDays: number): FleetAnalytics => {
  const days = Math.max(1, Math.floor(periodDays) || 1)
  const rows: FleetCarRow[] = cars.map((car) => {
    const rentedDays = Math.min(days, Math.max(0, car.rentedDaysRaw))
    return {
      ...car,
      contractAmount: round(car.contractAmount),
      collected: round(car.collected),
      remaining: round(car.remaining),
      expenses: round(car.expenses),
      paidExpenses: round(car.paidExpenses),
      rentedDays,
      occupancyPct: round((rentedDays / days) * 100),
      net: round(car.collected - car.paidExpenses),
      netAccrued: round(car.collected - car.expenses),
    }
  }).sort((a, b) => b.collected - a.collected || a.carName.localeCompare(b.carName))

  const rentedCarDays = rows.reduce((sum, row) => sum + row.rentedDays, 0)
  const availableCarDays = rows.length * days
  const sum = (pick: (row: FleetCarRow) => number): number => round(rows.reduce((s, row) => s + pick(row), 0))

  return {
    periodDays: days,
    fleetSize: rows.length,
    availableCarDays,
    rentedCarDays,
    fleetOccupancyPct: availableCarDays > 0 ? round((rentedCarDays / availableCarDays) * 100) : null,
    idleCars: rows.filter((row) => row.bookingsCount === 0).length,
    rows,
    totals: {
      bookingsCount: rows.reduce((s, row) => s + row.bookingsCount, 0),
      contractAmount: sum((row) => row.contractAmount),
      collected: sum((row) => row.collected),
      remaining: sum((row) => row.remaining),
      expenses: sum((row) => row.expenses),
      paidExpenses: sum((row) => row.paidExpenses),
      net: sum((row) => row.net),
      netAccrued: sum((row) => row.netAccrued),
    },
  }
}

/** Percent delta vs a previous value; null when previous is 0 (never Infinity). */
export const deltaPct = (current: number, previous: number): number | null =>
  previous === 0 ? null : round(((current - previous) / Math.abs(previous)) * 100)
