import { describe, expect, it } from '@jest/globals'
import * as bookcarsTypes from ':bookcars-types'
import { kmDueSoonThresholdKm, resolveScheduleDue } from '../src/utils/maintenanceSchedule'

// Track A 24 Dec 2026 - km "due soon": within 10% of the km interval,
// clamped to [250, 1000] km; 1000 km when no interval is known.
describe('maintenance loop km due soon', () => {
  const base = {
    status: bookcarsTypes.MaintenanceScheduleStatus.Upcoming,
    intervalKm: 10000,
    lastServiceMileage: 40000,
    nextDueMileage: 50000,
  }
  const now = new Date('2026-12-24T12:00:00.000Z')

  it('threshold is 10% of interval clamped to 250..1000 km', () => {
    expect(kmDueSoonThresholdKm(10000)).toBe(1000)
    expect(kmDueSoonThresholdKm(5000)).toBe(500)
    expect(kmDueSoonThresholdKm(1000)).toBe(250)
    expect(kmDueSoonThresholdKm(30000)).toBe(1000)
    expect(kmDueSoonThresholdKm(undefined)).toBe(1000)
    expect(kmDueSoonThresholdKm(null)).toBe(1000)
  })

  it('within the threshold the schedule is Due (not Overdue)', () => {
    const due = resolveScheduleDue({ ...base, car: { odometerKm: 49500 } }, now)
    expect(due.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Due)
    expect(due.dueByMileage).toBe(false)
    expect(due.dueSoonByMileage).toBe(true)
    expect(due.kmUntilDue).toBe(500)
  })

  it('exactly at the threshold edge is Due, one km before it is Upcoming', () => {
    expect(resolveScheduleDue({ ...base, car: { odometerKm: 49000 } }, now).status)
      .toBe(bookcarsTypes.MaintenanceScheduleStatus.Due)
    expect(resolveScheduleDue({ ...base, car: { odometerKm: 48999 } }, now).status)
      .toBe(bookcarsTypes.MaintenanceScheduleStatus.Upcoming)
  })

  it('at or past the due km it stays Overdue', () => {
    const due = resolveScheduleDue({ ...base, car: { odometerKm: 50000 } }, now)
    expect(due.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Overdue)
    expect(due.dueByMileage).toBe(true)
    expect(due.dueSoonByMileage).toBe(false)
    expect(due.kmUntilDue).toBe(0)
  })

  it('no odometer reading means no km warning', () => {
    const due = resolveScheduleDue({ ...base, car: { odometerKm: null } }, now)
    expect(due.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Upcoming)
    expect(due.dueSoonByMileage).toBe(false)
    expect(due.kmUntilDue).toBeNull()
  })

  it('completed stays completed even inside the km window', () => {
    const due = resolveScheduleDue({
      ...base,
      status: bookcarsTypes.MaintenanceScheduleStatus.Completed,
      car: { odometerKm: 49999 },
    }, now)
    expect(due.status).toBe(bookcarsTypes.MaintenanceScheduleStatus.Completed)
    expect(due.dueSoonByMileage).toBe(false)
  })
})
