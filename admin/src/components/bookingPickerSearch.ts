/**
 * R23 picker server search (R23 gap-hunt #4/#8): pure helpers for
 * the Payments/Invoices booking typeahead. Kept dependency-free so
 * the backend Jest suite can unit-test the exact payload / merge /
 * fallback-flag logic the admin UI runs (admin has no test runner).
 *
 * Shape of the fix: pages load ONE recent page (50 rows), typing
 * sends the server `query` param debounced, rendered options stay
 * capped, an already-chosen booking is pinned into the options even
 * when it is not in the current results, and a slim-endpoint failure
 * falls back to the heavy walk LOUDLY (fallback=true + console.warn
 * in BookingService + a visible notice in the Autocomplete) instead
 * of silently.
 */

export const BOOKING_PICKER_PAGE_SIZE = 50
export const BOOKING_PICKER_DEBOUNCE_MS = 300

export interface BookingPickerSearchResult<T> {
  rows: T[]
  total: number
  partial: boolean
  /** True when the slim picker endpoint failed and rows came from
   * the heavy getBookings walk. Never silent: the UI shows a notice. */
  fallback: boolean
}

interface PickerRowLike {
  _id?: string
}

/** Exact POST /api/bookings/picker payload for one search page. */
export const buildBookingPickerPayload = (
  suppliers: string[],
  statuses: string[] | undefined,
  query: string,
  size: number = BOOKING_PICKER_PAGE_SIZE,
): { suppliers: string[], statuses?: string[], query?: string, page: number, size: number } => {
  const trimmed = query.trim().slice(0, 100)
  return {
    suppliers,
    statuses,
    query: trimmed || undefined,
    page: 1,
    size: Math.min(1000, Math.max(1, Math.floor(size) || BOOKING_PICKER_PAGE_SIZE)),
  }
}

/**
 * What to send for the current input, or null to send nothing.
 * Input still showing the selected contract's label (just opened,
 * not yet typed) is not a search; empty input is the recent page.
 */
export const pickerQueryForInput = (input: string, selectedLabel: string): string | null => {
  const trimmed = input.trim()
  if (trimmed && trimmed.toLocaleLowerCase() === selectedLabel.trim().toLocaleLowerCase()) {
    return null
  }
  return trimmed
}

/** Merge searched rows into the page's known rows, deduped by _id
 * (incoming row wins, so a fresher balance figure replaces a stale
 * one) without reordering rows the operator already sees. */
export const mergePickerRows = <T extends PickerRowLike>(existing: T[], incoming: T[]): T[] => {
  const byId = new Map<string, T>()
  for (const row of incoming) {
    if (row._id) {
      byId.set(String(row._id), row)
    }
  }
  const merged = existing.map((row) => (row._id && byId.has(String(row._id)) ? byId.get(String(row._id)) as T : row))
  const seen = new Set(merged.map((row) => String(row._id || '')))
  for (const row of incoming) {
    const id = String(row._id || '')
    if (!id || !seen.has(id)) {
      merged.push(row)
      seen.add(id)
    }
  }
  return merged
}

/** Cap rendered options and pin the already-chosen booking first
 * when the current results do not contain it, so a selection made
 * before typing (or preselected by the page) never vanishes. */
export const withSelectedOption = <T extends PickerRowLike>(
  options: T[],
  selected: T | null,
  cap: number = BOOKING_PICKER_PAGE_SIZE,
): T[] => {
  const capped = options.slice(0, cap)
  if (!selected?._id || capped.some((row) => row._id === selected._id)) {
    return capped
  }
  return [selected, ...capped].slice(0, cap)
}

/** Structural slim-row shape the picker label reads (from/to/status
 * already ride the slim picker rows - no API change). */
export interface BookingPickerLabelRow {
  _id?: string
  reference?: string
  car?: string | { name?: string, licensePlate?: string } | null
  driver?: string | { fullName?: string, email?: string } | null
  from?: string | Date | null
  to?: string | Date | null
  status?: string | null
}

export interface BookingPickerLabelFormat {
  /** Localized status label (helper.getBookingStatus in the UI). */
  statusLabel?: string
  /** Localized agency-date label; '' for a missing/invalid date. */
  formatDate?: (value: string | Date) => string
}

// Plain-text equivalent of <bdi dir="ltr">: the label is the MUI
// input value, so markup cannot ride it - U+2066..U+2069 isolates
// keep reference/plate/dates from reordering inside Arabic labels.
const isolateLtr = (text: string): string => `\u2066${text}\u2069`

/**
 * R26 (R25 residual #2): picker label with dates + status. The old
 * `ref - car - driver` label made same-driver/same-car contracts
 * indistinguishable in the Payments/Invoices money dialog; the slim
 * rows already carry from/to/status, so the label now appends
 * `from -> to` and the localized status when present.
 */
export const bookingPickerLabel = (
  booking: BookingPickerLabelRow,
  format: BookingPickerLabelFormat = {},
): string => {
  const driver = booking.driver && typeof booking.driver !== 'string'
    ? booking.driver.fullName || booking.driver.email || ''
    : ''
  const carName = booking.car && typeof booking.car !== 'string' ? booking.car.name || '' : ''
  const plate = booking.car && typeof booking.car !== 'string' ? booking.car.licensePlate || '' : ''
  const car = [carName, plate ? isolateLtr(plate) : ''].filter(Boolean).join(' \u00b7 ')
  const ref = booking.reference || (booking._id || '').slice(-8).toUpperCase()
  const from = booking.from && format.formatDate ? format.formatDate(booking.from) : ''
  const to = booking.to && format.formatDate ? format.formatDate(booking.to) : ''
  const dates = from && to ? `${from} \u2192 ${to}` : from || to
  return [
    ref ? isolateLtr(ref) : '',
    car,
    driver,
    dates ? isolateLtr(dates) : '',
    format.statusLabel || '',
  ].filter(Boolean).join(' \u2014 ')
}

/**
 * R26: what a MUI Autocomplete input change should search for, or
 * null to search nothing. Typing searches the typed query (unless
 * the input still shows the selected label); `clear` and `reset`
 * (blur/select resetting the input) re-search the empty query so
 * stale filtered rows never persist into the next open - but only
 * when the last search was not already the recent page, so mount /
 * select-after-recent does not fire a redundant request.
 * selectOption/removeOption/blur never search.
 */
export const pickerSearchActionForInputChange = (
  reason: string,
  input: string,
  selectedLabel: string,
  lastQuery: string | null,
): string | null => {
  if (reason === 'input') {
    return pickerQueryForInput(input, selectedLabel)
  }
  if (reason === 'clear' || reason === 'reset') {
    return lastQuery ? '' : null
  }
  return null
}

/**
 * R26: refresh already-searched rows from a fresher page load
 * (balances/status/dates moved) without changing the searched set
 * or its order. Returns the original array when nothing matched,
 * so callers can setState with it unconditionally.
 */
export const refreshPickerRows = <T extends PickerRowLike>(rows: T[], fresh: T[]): T[] => {
  const freshById = new Map<string, T>()
  for (const row of fresh) {
    if (row._id) {
      freshById.set(String(row._id), row)
    }
  }
  let changed = false
  const refreshed = rows.map((row) => {
    const replacement = row._id ? freshById.get(String(row._id)) : undefined
    if (replacement && replacement !== row) {
      changed = true
      return replacement
    }
    return row
  })
  return changed ? refreshed : rows
}

/**
 * Heavy-walk fallback answer, flagged. The walk has no server
 * query, so the typed needle is applied client-side over the label
 * fields; partial stays honest when the walk hit its ceiling or
 * more rows matched than the page shows.
 */
export const applyPickerFallback = <T extends PickerRowLike>(
  walkedRows: T[],
  query: string,
  size: number,
  walkPartial: boolean,
  labelOf: (row: T) => string,
): BookingPickerSearchResult<T> => {
  const needle = query.trim().toLocaleLowerCase()
  const matched = needle
    ? walkedRows.filter((row) => labelOf(row).toLocaleLowerCase().includes(needle)
      || String(row._id || '').toLocaleLowerCase() === needle)
    : walkedRows
  return {
    rows: matched.slice(0, size),
    total: matched.length,
    partial: walkPartial || matched.length > size,
    fallback: true,
  }
}
