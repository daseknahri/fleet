import React from 'react'
import { Autocomplete, TextField } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import { strings as commonStrings } from '@/lang/common'

/**
 * R19 booking typeahead (R18 gap-hunt #2): the Payments/Invoices
 * contract pickers were plain Selects over the whole book - MUI
 * renders a window of ~21 menu items, so an old contract past the
 * first screen was effectively unfindable even when loaded. This
 * Autocomplete filters the slim picker rows by reference / driver /
 * car / plate as the operator types and renders at most 50 options.
 * Rows come from BookingService.fetchBookingPickerAll (slim pages,
 * partial-flagged past the ceiling); the server picker endpoint
 * also supports the same search via `query` for paged typeahead.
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

interface Props {
  label: string
  bookings: bookcarsTypes.Booking[]
  value: string
  onChange: (bookingId: string) => void
  required?: boolean
  size?: 'small' | 'medium'
  /** Quote link is optional: clearing yields ''. */
  clearable?: boolean
}

const BookingPickerAutocomplete = ({
  label, bookings, value, onChange, required, size, clearable,
}: Props) => {
  const selected = bookings.find((booking) => booking._id === value) || null
  return (
    <Autocomplete
      options={bookings}
      value={selected}
      onChange={(_event, booking) => onChange(booking?._id || '')}
      getOptionLabel={bookingPickerLabel}
      isOptionEqualToValue={(option, val) => option._id === val._id}
      disableClearable={!clearable}
      noOptionsText={commonStrings.NO_RESULTS}
      filterOptions={(options, state) => {
        const needle = state.inputValue.trim().toLocaleLowerCase()
        // Input still showing the selected contract's label (just
        // opened, not yet typed): show the book, not only itself.
        const selectedLabel = selected ? bookingPickerLabel(selected).toLocaleLowerCase() : ''
        const matched = needle && needle !== selectedLabel
          ? options.filter((booking) => bookingPickerLabel(booking).toLocaleLowerCase().includes(needle))
          : options
        return matched.slice(0, 50)
      }}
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
  )
}

export default BookingPickerAutocomplete
