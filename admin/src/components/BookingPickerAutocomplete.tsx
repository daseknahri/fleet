import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Autocomplete, TextField, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings as commonStrings } from '@/lang/common'
import * as helper from '@/utils/helper'
import { formatDate } from '@/utils/format'
import {
  BOOKING_PICKER_DEBOUNCE_MS,
  BOOKING_PICKER_PAGE_SIZE,
  bookingPickerLabel as buildBookingPickerLabel,
  pickerSearchActionForInputChange,
  refreshPickerRows,
  withSelectedOption,
  type BookingPickerSearchResult,
} from './bookingPickerSearch'

/**
 * R19 booking typeahead, R23 server search (R23 gap-hunt #4/#8).
 * Pages load ONE recent page of slim picker rows; typing here sends
 * the server `query` param debounced (reference / driver / car /
 * plate / phone / email / exact id) instead of walking the whole
 * slim book client-side. Rendered options stay capped at 50, the
 * already-chosen contract is pinned into the options even when the
 * current results do not contain it, and a slim-endpoint failure
 * (fallback=true from BookingService) shows a visible notice under
 * the field - never a silent slow dialog. Without onSearch the
 * component keeps the old client-side filter over `bookings`.
 *
 * R26 (R25 residual #2): the label appends the slim row's
 * from -> to dates + localized status (same-driver/same-car
 * contracts were indistinguishable in the money dialog), clear /
 * reset re-search the recent page instead of leaving stale
 * filtered rows, searched rows refresh when the page reloads its
 * bookings, and the preselected-id lookup runs on its OWN
 * sequence - typing during the lookup no longer cancels it, and a
 * failed lookup clears its guard so a later render can retry.
 */

// Invalid/missing slim dates render as no date segment, never a
// RangeError from Intl inside the dialog.
const pickerDateLabel = (value: string | Date): string => {
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? formatDate(value) : ''
}

const bookingPickerLabel = (booking: bookcarsTypes.Booking): string => buildBookingPickerLabel(booking, {
  statusLabel: helper.getBookingStatus(booking.status),
  formatDate: pickerDateLabel,
})

export type BookingPickerSearch = (
  query: string,
) => Promise<BookingPickerSearchResult<bookcarsTypes.Booking>>

interface Props {
  label: string
  bookings: bookcarsTypes.Booking[]
  value: string
  onChange: (bookingId: string) => void
  required?: boolean
  size?: 'small' | 'medium'
  /** Quote link is optional: clearing yields ''. */
  clearable?: boolean
  /** Debounced server search; rows returned are already page-filtered
   * (eligibility/bookable rules stay with the page). */
  onSearch?: BookingPickerSearch
}

const BookingPickerAutocomplete = ({
  label, bookings, value, onChange, required, size, clearable, onSearch,
}: Props) => {
  const [inputValue, setInputValue] = useState('')
  const [serverRows, setServerRows] = useState<bookcarsTypes.Booking[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [fallback, setFallback] = useState(false)
  // Last row object seen for the chosen id, so the selection (and
  // its label) survives results that do not contain it.
  const [selectedSnapshot, setSelectedSnapshot] = useState<bookcarsTypes.Booking | null>(null)
  const searchSeq = useRef(0)
  const lookupSeq = useRef(0)
  const lookupFor = useRef('')
  const lastQuery = useRef<string | null>(null)
  const lastValue = useRef<string | null>(null)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Pages pass inline onSearch arrows (new identity per render);
  // the ref keeps search/lookup callbacks stable so a re-render
  // never re-fires the preselected lookup or drops a debounce.
  const onSearchRef = useRef(onSearch)
  onSearchRef.current = onSearch
  const valueRef = useRef(value)
  valueRef.current = value

  const selected = bookings.find((booking) => booking._id === value)
    || serverRows?.find((booking) => booking._id === value)
    || (selectedSnapshot?._id === value ? selectedSnapshot : null)

  useEffect(() => {
    if (selected && selected._id === value) {
      setSelectedSnapshot(selected)
    }
  }, [selected, value])

  // Keep the controlled input showing the chosen contract's label
  // when the page (pre)selects a value; typing is untouched.
  useEffect(() => {
    const syncKey = `${value}:${selected?._id || ''}`
    if (lastValue.current !== syncKey) {
      lastValue.current = syncKey
      setInputValue(selected ? bookingPickerLabel(selected) : '')
    }
  }, [value, selected])

  // Page reloads its bookings (balances/status moved): refresh the
  // searched rows in place, same set and order, instead of showing
  // the stale figures until the next keystroke.
  const bookingsRef = useRef(bookings)
  useEffect(() => {
    if (bookingsRef.current === bookings) {
      return
    }
    bookingsRef.current = bookings
    setServerRows((prev) => (prev ? refreshPickerRows(prev, bookings) : prev))
  }, [bookings])

  const runSearch = useCallback(async (query: string) => {
    const search = onSearchRef.current
    if (!search) {
      return
    }
    lastQuery.current = query
    const seq = searchSeq.current + 1
    searchSeq.current = seq
    setSearching(true)
    try {
      const result = await search(query)
      if (searchSeq.current !== seq) {
        return
      }
      setServerRows(result.rows)
      setFallback(Boolean(result.fallback))
    } catch {
      // BookingService already fell back loudly inside search; a
      // rejection here means even the fallback walk failed. Keep
      // the rows already shown and flag it - never guess empty.
      if (searchSeq.current === seq) {
        setFallback(true)
        console.warn('[booking-picker] search and fallback both failed; keeping previous rows')
      }
    } finally {
      if (searchSeq.current === seq) {
        setSearching(false)
      }
    }
  }, [])

  const scheduleSearch = useCallback((query: string, immediate = false) => {
    // Record intent now: clear/reset arriving during the debounce
    // must see the typed query as the last search, not the page
    // before it.
    lastQuery.current = query
    const seq = searchSeq.current + 1
    searchSeq.current = seq
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current)
      debounceTimer.current = null
    }
    if (immediate) {
      void runSearch(query)
      return
    }
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null
      if (searchSeq.current === seq) {
        void runSearch(query)
      }
    }, BOOKING_PICKER_DEBOUNCE_MS)
  }, [runSearch])

  useEffect(() => () => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current)
    }
  }, [])

  // Preselected by the page (take payment / edit / refund / quote)
  // but not in the initial page: resolve it by exact-id server
  // search once per id instead of rendering a blank selection.
  // Own sequence: typing (searchSeq) never cancels this lookup,
  // and only a value change supersedes it.
  const runLookup = useCallback(async (id: string) => {
    const search = onSearchRef.current
    if (!search) {
      return
    }
    lookupFor.current = id
    const seq = lookupSeq.current + 1
    lookupSeq.current = seq
    try {
      const result = await search(id)
      if (lookupSeq.current !== seq || valueRef.current !== id) {
        return
      }
      const found = result.rows.find((booking) => booking._id === id)
      if (found) {
        setSelectedSnapshot(found)
      }
      setFallback(Boolean(result.fallback))
    } catch {
      if (lookupSeq.current === seq && valueRef.current === id) {
        // Clear the guard so a later render (page reload, value
        // re-select) retries instead of a permanently blank label.
        lookupFor.current = ''
        setFallback(true)
        console.warn('[booking-picker] preselected lookup and fallback both failed; will retry on next render')
      }
    }
  }, [])

  useEffect(() => {
    if (!value || selected || !onSearch || lookupFor.current === value) {
      return
    }
    void runLookup(value)
  }, [value, selected, onSearch, runLookup])

  const handleInputChange = (_event: React.SyntheticEvent, next: string, reason: string) => {
    setInputValue(next)
    if (!onSearchRef.current) {
      return
    }
    const query = pickerSearchActionForInputChange(
      reason,
      next,
      selected ? bookingPickerLabel(selected) : '',
      lastQuery.current,
    )
    if (query === null) {
      return
    }
    // Clear/reset are explicit "back to the recent page" actions:
    // run now, not after the typing debounce.
    scheduleSearch(query, reason !== 'input')
  }

  // Before the server answers, filter the rows already loaded so
  // typing feels instant; server rows are NOT re-filtered by label
  // (the server also matches phone/email, which the label omits).
  const needle = inputValue.trim().toLocaleLowerCase()
  const selectedLabel = selected ? bookingPickerLabel(selected).toLocaleLowerCase() : ''
  const baseRows = serverRows ?? bookings
  const visibleRows = serverRows || !needle || needle === selectedLabel
    ? baseRows
    : baseRows.filter((booking) => bookingPickerLabel(booking).toLocaleLowerCase().includes(needle))
  const options = withSelectedOption(visibleRows, selected, BOOKING_PICKER_PAGE_SIZE)

  return (
    <>
      <Autocomplete
        options={options}
        value={selected}
        inputValue={inputValue}
        onInputChange={handleInputChange}
        onChange={(_event, booking) => {
          setSelectedSnapshot(booking)
          onChange(booking?._id || '')
        }}
        getOptionLabel={bookingPickerLabel}
        isOptionEqualToValue={(option, val) => option._id === val._id}
        disableClearable={!clearable}
        noOptionsText={commonStrings.NO_RESULTS}
        loading={searching}
        loadingText={commonStrings.LOADING}
        filterOptions={(opts) => opts.slice(0, BOOKING_PICKER_PAGE_SIZE)}
        renderInput={(params) => (
          <TextField
            {...params}
            label={label}
            required={required}
            size={size}
            placeholder={commonStrings.SEARCH_PLACEHOLDER}
            // Select the preselected label on focus so typing a
            // reference replaces it and filters, instead of appending
            // to the current contract's label.
            inputProps={{
              ...params.inputProps,
              onFocus: (event) => event.currentTarget.select(),
            }}
          />
        )}
      />
      {fallback && (
        <Typography
          variant="caption"
          color="warning.main"
          role="status"
          data-testid="booking-picker-fallback"
          sx={{ display: 'block', mt: 0.5 }}
        >
          {commonStrings.BOOKING_PICKER_FALLBACK}
        </Typography>
      )}
    </>
  )
}

export default BookingPickerAutocomplete
