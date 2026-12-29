import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import {
  applyPickerFallback,
  buildBookingPickerPayload,
  mergePickerRows,
  pickerQueryForInput,
  withSelectedOption,
  BOOKING_PICKER_DEBOUNCE_MS,
  BOOKING_PICKER_PAGE_SIZE,
} from '../../admin/src/components/bookingPickerSearch'

// R23 picker server search (29 Dec 2026, R23 gap-hunt #4/#8): the
// Payments/Invoices pickers walked the whole slim book client-side
// (1,000-row pages to a 20,000 ceiling) and the heavy-walk fallback
// was a silent catch. Admin has no test runner, so the pure search
// logic lives in a dependency-free module unit-tested here, and the
// wiring (debounce, query param, loud fallback, visible notice) is
// pinned by source contract like agencySelector40020261222.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('R23 booking picker server search', () => {
  test('typed search payload carries the server query param, one capped page', () => {
    expect(buildBookingPickerPayload(['sup1'], ['Reserved', 'Paid'], '  R19A-42 ')).toEqual({
      suppliers: ['sup1'],
      statuses: ['Reserved', 'Paid'],
      query: 'R19A-42',
      page: 1,
      size: BOOKING_PICKER_PAGE_SIZE,
    })
    expect(BOOKING_PICKER_PAGE_SIZE).toBe(50)
    // Initial load: empty query = most recent page, no query param.
    expect(buildBookingPickerPayload(['sup1'], undefined, '   ').query).toBeUndefined()
    // Oversized asks are capped at the endpoint ceiling.
    expect(buildBookingPickerPayload([], undefined, 'x', 99999).size).toBe(1000)
  })

  test('input showing the selected label is not a search; typing/clearing is', () => {
    expect(pickerQueryForInput('REF-1 — Dacia — Sara', 'REF-1 — Dacia — Sara')).toBeNull()
    expect(pickerQueryForInput('REF-2', 'REF-1 — Dacia — Sara')).toBe('REF-2')
    expect(pickerQueryForInput('', 'REF-1 — Dacia — Sara')).toBe('')
    expect(BOOKING_PICKER_DEBOUNCE_MS).toBeGreaterThan(0)
  })

  test('already-chosen booking stays in options when results exclude it, cap holds', () => {
    const rows = Array.from({ length: 80 }, (_, i) => ({ _id: `b${i}` }))
    const selected = { _id: 'chosen-old-contract' }
    const options = withSelectedOption(rows, selected)
    expect(options).toHaveLength(BOOKING_PICKER_PAGE_SIZE)
    expect(options[0]).toEqual(selected)
    // Present already: no duplicate pin.
    expect(withSelectedOption(rows, rows[3]).filter((r) => r._id === 'b3')).toHaveLength(1)
    expect(withSelectedOption(rows, null)).toHaveLength(BOOKING_PICKER_PAGE_SIZE)
  })

  test('searched rows merge into the known book deduped, fresher row wins', () => {
    const merged = mergePickerRows(
      [{ _id: 'a', rentOutstanding: 10 }, { _id: 'b', rentOutstanding: 5 }],
      [{ _id: 'b', rentOutstanding: 0 }, { _id: 'c', rentOutstanding: 7 }],
    )
    expect(merged).toEqual([
      { _id: 'a', rentOutstanding: 10 },
      { _id: 'b', rentOutstanding: 0 },
      { _id: 'c', rentOutstanding: 7 },
    ])
  })

  test('fallback answer is flagged, query-filtered and capped - never silent shape', () => {
    const walked = Array.from({ length: 120 }, (_, i) => ({
      _id: `id${i}`,
      reference: i % 2 ? `KEEP-${i}` : `SKIP-${i}`,
    }))
    const result = applyPickerFallback(walked, 'keep', 50, false, (row) => row.reference)
    expect(result.fallback).toBe(true)
    expect(result.total).toBe(60)
    expect(result.rows).toHaveLength(50)
    expect(result.partial).toBe(true)
    expect(result.rows.every((row) => row.reference.startsWith('KEEP-'))).toBe(true)
    // Exact-id lookup still resolves in fallback.
    const byId = applyPickerFallback(walked, 'id7', 50, true, (row) => row.reference)
    expect(byId.rows.map((row) => row._id)).toEqual(['id7'])
    expect(byId.fallback).toBe(true)
    expect(byId.partial).toBe(true)
  })

  test('service sends query, warns and flags fallback; pages load one page + search', () => {
    const svc = read('admin/src/services/BookingService.ts')
    expect(svc).toContain('export const searchBookingPicker')
    expect(svc).toContain('buildBookingPickerPayload(suppliers, statuses, query, size)')
    expect(svc).toContain("console.warn('[booking-picker] slim picker search failed")
    expect(svc).toContain('fallback: true')
    expect(svc).toContain('fallback: false')
    // The old silent catch is gone.
    expect(svc).not.toContain('  } catch {\n    const fallback = await fetchAllPages(')

    for (const page of ['admin/src/pages/Payments.tsx', 'admin/src/pages/Invoices.tsx']) {
      const src = read(page)
      expect(src).toContain("BookingService.searchBookingPicker(supplierIds, Object.values(bookcarsTypes.BookingStatus), '')")
      expect(src).not.toContain('fetchBookingPickerAll')
      expect(src).toContain('onSearch=')
      expect(src).toContain('mergePickerRows(prev, result.rows)')
      expect(src).toContain('result.fallback')
    }
  })

  test('autocomplete debounces, caps options and shows the fallback notice', () => {
    const ui = read('admin/src/components/BookingPickerAutocomplete.tsx')
    expect(ui).toContain('BOOKING_PICKER_DEBOUNCE_MS')
    expect(ui).toContain('pickerSearchActionForInputChange(')
    expect(ui).toContain('withSelectedOption(visibleRows, selected, BOOKING_PICKER_PAGE_SIZE)')
    expect(ui).toContain('data-testid="booking-picker-fallback"')
    expect(ui).toContain('commonStrings.BOOKING_PICKER_FALLBACK')
    // Preselected-but-not-loaded booking resolves by exact-id search
    // (R26: on its own lookup sequence, typing cannot cancel it).
    expect(ui).toContain('void runLookup(value)')
    expect(ui).toContain('lookupSeq')

    const common = read('admin/src/lang/common.ts')
    expect(common.match(/BOOKING_PICKER_FALLBACK:/g)).toHaveLength(4)
  })
})
