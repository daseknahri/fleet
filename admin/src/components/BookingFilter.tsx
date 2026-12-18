import React, { useEffect, useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { IconButton, TextField, FormControl, Button, InputLabel, Select, MenuItem } from '@mui/material'
import { Search as SearchIcon, Clear as ClearIcon } from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/booking-filter'
import LocationSelectList from './LocationSelectList'
import * as LocationService from '@/services/LocationService'
import DatePicker from './DatePicker'
import Accordion from '@/components/Accordion'
import { schema, FormFields } from '@/models/BookingFilterForm'

import '@/assets/css/booking-filter.css'

interface BookingFilterProps {
  collapse?: boolean
  className?: string
  language?: string
  onSubmit?: (filter: bookcarsTypes.Filter | null) => void
  // Wave D — filter restored from the URL on first render.
  initialFilter?: bookcarsTypes.Filter | null
}

const BookingFilter = ({
  collapse,
  className,
  language,
  onSubmit,
  initialFilter
}: BookingFilterProps) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const { control, register, handleSubmit, setValue, formState: { isSubmitting } } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: {
      from: initialFilter?.from ? new Date(initialFilter.from) : undefined,
      to: initialFilter?.to ? new Date(initialFilter.to) : undefined,
      pickupLocation: initialFilter?.pickupLocation || '',
      dropOffLocation: initialFilter?.dropOffLocation || '',
      keyword: initialFilter?.keyword || '',
      channel: initialFilter?.channel || '',
    },
  })
  // Display objects for URL-restored locations (the form stores ids;
  // the select needs the location row to show its name).
  const [pickupOption, setPickupOption] = useState<bookcarsTypes.Location | undefined>()
  const [dropOffOption, setDropOffOption] = useState<bookcarsTypes.Location | undefined>()
  useEffect(() => {
    let cancelled = false
    if (initialFilter?.pickupLocation) {
      LocationService.getLocation(initialFilter.pickupLocation)
        .then((location) => {
          if (!cancelled) {
            setPickupOption(location)
          }
        })
        .catch(() => undefined)
    }
    if (initialFilter?.dropOffLocation) {
      LocationService.getLocation(initialFilter.dropOffLocation)
        .then((location) => {
          if (!cancelled) {
            setDropOffOption(location)
          }
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
    // First-render restore only; the parent remounts on URL change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const to = useWatch({ control, name: 'to' })
  const from = useWatch({ control, name: 'from' })
  const keyword = useWatch({ control, name: 'keyword' })

  const [minDate, setMinDate] = useState<Date | undefined>(undefined)

  const handleFormSubmit = (data: FormFields) => {
    let filter: bookcarsTypes.Filter | null = {
      from: data.from,
      to: data.to,
      pickupLocation: data.pickupLocation,
      dropOffLocation: data.dropOffLocation,
      keyword: data.keyword,
      channel: (data.channel || undefined) as bookcarsTypes.BookingChannel | undefined,
    }

    if (
      !data.from &&
      !data.to &&
      !data.pickupLocation &&
      !data.dropOffLocation &&
      !data.keyword &&
      !data.channel
    ) {
      filter = null
    }

    if (onSubmit) {
      onSubmit(bookcarsHelper.clone(filter))
    }
  }

  return (
    <Accordion
      title={commonStrings.SEARCH}
      collapse={collapse}
      className={`${className ? `${className} ` : ''}booking-filter`}
    >
      <form autoComplete="off" onSubmit={handleSubmit(handleFormSubmit)}>
        <input autoComplete="false" name="hidden" type="text" style={{ display: 'none' }} />
        <FormControl fullWidth margin="dense">
          <DatePicker
            {...register('from')}
            label={commonStrings.FROM}
            value={from}
            onChange={(date) => {
              if (date) {
                if (to && to.getTime() <= date.getTime()) {
                  setValue('to', undefined)
                }

                const _minDate = new Date(date)
                _minDate.setDate(date.getDate() + 1)
                setMinDate(_minDate)
              } else {
                setMinDate(undefined)
              }

              setValue('from', date || undefined)
            }}
            language={language}
            variant="standard"

          />
        </FormControl>
        <FormControl fullWidth margin="dense">
          <DatePicker
            {...register('to')}
            label={commonStrings.TO}
            minDate={minDate}
            value={to}
            onChange={(date) => setValue('to', date || undefined)}
            language={language}
            variant="standard"
          />
        </FormControl>
        <FormControl fullWidth margin="dense">
          <LocationSelectList
            label={strings.PICK_UP_LOCATION}
            variant="standard"
            value={pickupOption}
            onChange={(locations) => {
              setPickupOption(locations[0] as bookcarsTypes.Location | undefined)
              setValue('pickupLocation', locations.length > 0 ? locations[0]._id : '')
            }}
          />
        </FormControl>
        <FormControl fullWidth margin="dense">
          <LocationSelectList
            label={strings.DROP_OFF_LOCATION}
            variant="standard"
            value={dropOffOption}
            onChange={(locations) => {
              setDropOffOption(locations[0] as bookcarsTypes.Location | undefined)
              setValue('dropOffLocation', locations.length > 0 ? locations[0]._id : '')
            }}
          />
        </FormControl>
        <FormControl fullWidth margin="dense">
          <InputLabel>{strings.CHANNEL}</InputLabel>
          <Select label={strings.CHANNEL} value={control._formValues.channel || ''} onChange={(e) => setValue('channel', e.target.value)}>
            <MenuItem value="">{strings.CHANNEL_ALL}</MenuItem>
            <MenuItem value="whatsapp">WhatsApp</MenuItem>
            <MenuItem value="phone">{strings.CHANNEL_PHONE}</MenuItem>
            <MenuItem value="walkIn">{strings.CHANNEL_WALKIN}</MenuItem>
            <MenuItem value="website">{strings.CHANNEL_WEBSITE}</MenuItem>
          </Select>
        </FormControl>
        <FormControl fullWidth margin="dense">
          <TextField
            {...register('keyword')}
            inputRef={inputRef}
            variant="standard"
            value={keyword || ''}
            onChange={(e) => setValue('keyword', e.target.value)}
            placeholder={commonStrings.SEARCH_PLACEHOLDER}
            slotProps={{
              htmlInput: { 'aria-label': commonStrings.SEARCH },
              input: {
                endAdornment: keyword ? (
                  <IconButton
                    size="small"
                    aria-label={commonStrings.CLEAR}
                    onClick={() => {
                      setValue('keyword', '')
                      inputRef.current?.focus()
                    }}
                  >
                    <ClearIcon className="d-adornment-icon" />
                  </IconButton>
                ) : (
                  <SearchIcon className="d-adornment-icon" />
                ),
              }
            }}
            className="bf-search"
          />
        </FormControl>
        <Button type="submit" variant="contained" className="btn-primary btn-search" fullWidth disabled={isSubmitting}>
          {commonStrings.SEARCH}
        </Button>
      </form>
    </Accordion>
  )
}

export default BookingFilter
