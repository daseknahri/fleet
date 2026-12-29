import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Autocomplete, TextField, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings as commonStrings } from '@/lang/common'
import {
  BOOKING_PICKER_DEBOUNCE_MS,
  BOOKING_PICKER_PAGE_SIZE,
  pickerQueryForInput,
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
 */

const bookingPickerLabel = (booking: bookcarsTypes.Booking): string => {
  const driver = booking.driver && typeof booking.driver !== 'string'
    ? booking.driver.fullName || booking.driver.email || ''
    : ''
  const car = booking.car && typeof booking.car !== 'string'
    ? `${booking.car.name}${booking.car.licensePlate ? ` · ${booking.car.licensePlate}` : ''}`
    : ''
  const ref = booking.reference || (booking._id || '').slice(-8).toUpperCase()
  return [ref, car, driver].filter(Boolean).join(' — ')
}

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
  const lookupFor = useRef('')
  const lastValue = useRef<string | null>(null)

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

  const runSearch = useCallback(async (query: string, keepRows = false) => {
    if (!onSearch) {
      return
    }
    const seq = searchSeq.current + 1
    searchSeq.current = seq
    setSearching(true)
    try {
      const result = await onSearch(query)
      if (searchSeq.current !== seq) {
        return
      }
      if (!keepRows) {
        setServerRows(result.rows)
      } else {
        const found = result.rows.find((booking) => booking._id === query)
        if (found) {
          setSelectedSnapshot(found)
        }
      }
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
  }, [onSearch])

  // Preselected by the page (take payment / edit / refund / quote)
  // but not in the initial page: resolve it by exact-id server
  // search once per id instead of rendering a blank selection.
  useEffect(() => {
    if (!value || selected || !onSearch || lookupFor.current === value) {
      return
    }
    lookupFor.current = value
    void runSearch(value, true)
  }, [value, selected, onSearch, runSearch])

  const handleInputChange = (_event: React.SyntheticEvent, next: string, reason: string) => {
    setInputValue(next)
    if (!onSearch || reason !== 'input') {
      return
    }
    const query = pickerQueryForInput(next, selected ? bookingPickerLabel(selected) : '')
    if (query === null) {
      return
    }
    const seq = searchSeq.current + 1
    searchSeq.current = seq
    globalThis.setTimeout(() => {
      if (searchSeq.current === seq) {
        void runSearch(query)
      }
    }, BOOKING_PICKER_DEBOUNCE_MS)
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
