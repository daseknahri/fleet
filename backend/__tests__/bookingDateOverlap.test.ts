import { describe, expect, test } from '@jest/globals'
import { bookingDateOverlapClauses, parseDateRange } from '../src/utils/casablancaDate'

// Calendar heavy fix 21 Dec 2026 — the calendar/list date window is
// OVERLAP, not containment. December 2026 window: from = 1 Dec
// 00:00 Casablanca, to = 31 Dec end-of-day Casablanca (tzdata puts
// Casablanca on UTC+0 that month, so these are UTC midnights).
const decFrom = new Date('2026-12-01T00:00:00.000Z')
const decTo = new Date('2026-12-31T23:59:59.999Z')

// Evaluate the Mongo clauses the way $match would for one booking.
const matches = (
  clauses: Record<string, Record<string, Date>>[],
  booking: { from: Date, to: Date },
) => clauses.every((clause) => Object.entries(clause).every(([field, ops]) => (
  Object.entries(ops).every(([op, bound]) => {
    const value = field === 'from' ? booking.from : booking.to
    if (op === '$gt') {
return value > bound
}
    if (op === '$gte') {
return value >= bound
}
    if (op === '$lt') {
return value < bound
}
    if (op === '$lte') {
return value <= bound
}
    throw new Error(`unexpected op ${op}`)
  })
)))

describe('bookingDateOverlapClauses (calendar overlap window)', () => {
  const clauses = bookingDateOverlapClauses(decFrom, decTo)

  test('month-crossing booking 20 Dec -> 5 Jan shows in December', () => {
    expect(matches(clauses, {
      from: new Date('2026-12-20T09:00:00.000Z'),
      to: new Date('2027-01-05T09:00:00.000Z'),
    })).toBe(true)
  })

  test('return during the last day (31 Dec 10:00 local) shows', () => {
    expect(matches(clauses, {
      from: new Date('2026-12-28T09:00:00.000Z'),
      to: new Date('2026-12-31T09:00:00.000Z'),
    })).toBe(true)
  })

  test('long rental starting before the window shows', () => {
    expect(matches(clauses, {
      from: new Date('2026-09-15T09:00:00.000Z'),
      to: new Date('2026-12-15T09:00:00.000Z'),
    })).toBe(true)
  })

  test('booking entirely before / after the window is excluded', () => {
    expect(matches(clauses, {
      from: new Date('2026-11-01T09:00:00.000Z'),
      to: new Date('2026-11-20T09:00:00.000Z'),
    })).toBe(false)
    expect(matches(clauses, {
      from: new Date('2027-01-10T09:00:00.000Z'),
      to: new Date('2027-01-12T09:00:00.000Z'),
    })).toBe(false)
  })

  test('booking ending exactly at window start is excluded, starting at window end included', () => {
    expect(matches(clauses, { from: new Date('2026-11-28T09:00:00.000Z'), to: decFrom })).toBe(false)
    expect(matches(clauses, { from: decTo, to: new Date('2027-01-02T09:00:00.000Z') })).toBe(true)
  })

  test('open-ended windows', () => {
    expect(bookingDateOverlapClauses(null, null)).toEqual([])
    expect(matches(bookingDateOverlapClauses(decFrom, null), {
      from: new Date('2027-06-01T09:00:00.000Z'),
      to: new Date('2027-06-03T09:00:00.000Z'),
    })).toBe(true)
    expect(matches(bookingDateOverlapClauses(null, decTo), {
      from: new Date('2026-01-01T09:00:00.000Z'),
      to: new Date('2026-01-03T09:00:00.000Z'),
    })).toBe(true)
  })
})

describe('parseDateRange (date-only bounds are Casablanca wall days)', () => {
  test('date-only to is end of that Casablanca day, not midnight', () => {
    // July 2026 is UTC+1 in Casablanca: wall midnight is 23:00Z the
    // day before, and the date-only `to` is the last ms of the wall
    // day — never midnight at its start.
    const { from, to, invalid } = parseDateRange('2026-07-01', '2026-07-31')
    expect(invalid).toBe(false)
    expect(from?.toISOString()).toBe('2026-06-30T23:00:00.000Z')
    expect(to?.toISOString()).toBe('2026-07-31T22:59:59.999Z')
  })

  test('full datetime bounds pass through as-is', () => {
    const { from, to } = parseDateRange('2026-12-01T00:00:00.000Z', '2026-12-31T23:59:59.999Z')
    expect(from?.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(to?.toISOString()).toBe('2026-12-31T23:59:59.999Z')
  })
})
