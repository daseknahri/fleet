import React, { useState, useEffect } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useNavigate } from 'react-router-dom'
import {
  FormControl,
  Button,
  FormControlLabel,
  Checkbox,
} from '@mui/material'
import { addHours } from 'date-fns'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/search-form'
import * as UserService from '@/services/UserService'
import * as LocationService from '@/services/LocationService'
import LocationSelectList from '@/components/LocationSelectList'
import DateTimePicker from '@/components/DateTimePicker'
import { schema, FormFields, LocationField } from '@/models/SearchForm'
import { useSetting } from '@/context/SettingContext'
import Progress from '@/components/Progress'

import '@/assets/css/search-form.css'

interface SearchFormProps {
  pickupLocation?: string
  dropOffLocation?: string
  ranges?: bookcarsTypes.CarRange[]
  onCancel?: () => void
}

const SearchForm = ({
  pickupLocation: __pickupLocation,
  dropOffLocation: __dropOffLocation,
  ranges: __ranges,
  onCancel,
}: SearchFormProps) => {
  const navigate = useNavigate()

  const { settings } = useSetting()

  const [pickupLocationId, setPickupLocationId] = useState('')
  const [dropOffLocationId, setDropOffLocationId] = useState('')
  const [minTime, setMinTime] = useState<Date | null>(null)
  const [maxTime, setMaxTime] = useState<Date | null>(null)
  const [minDate, setMinDate] = useState<Date | null>(null)
  const [fromMinDate, setFromMinDate] = useState<Date | null>(null)
  const [ranges, setRanges] = useState(bookcarsHelper.getAllRanges())

  useEffect(() => {
    if (settings) {
      const _minTime = new Date()
      _minTime.setHours(settings.minPickupDropoffHour, 0, 0, 0)
      setMinTime(_minTime)

      const _maxTime = new Date()
      _maxTime.setHours(settings.maxPickupDropoffHour, 0, 0, 0)
      setMaxTime(_maxTime)

      let _minDate = new Date()
      _minDate = addHours(_minDate, settings.minPickupHours)

      setFromMinDate(_minDate)
      setMinDate(_minDate)
    }
  }, [settings])

  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors, isSubmitting },
    setError,
    clearErrors,
  } = useForm<FormFields>({
    resolver: zodResolver(schema),
    mode: 'onSubmit',
    defaultValues: {
      sameLocation: true,
    }
  })

  const from = useWatch({ control, name: 'from' })
  const to = useWatch({ control, name: 'to' })
  const pickupLocation = useWatch({ control, name: 'pickupLocation' })
  const dropOffLocation = useWatch({ control, name: 'dropOffLocation' })
  const sameLocation = useWatch({ control, name: 'sameLocation' })

  useEffect(() => {
    if (settings) {
      const _from = new Date()
      if (settings!.minPickupHours < 72) {
        _from.setDate(_from.getDate() + 3)
      } else {
        _from.setDate(_from.getDate() + Math.ceil(settings!.minPickupHours / 24) + 1)
      }
      _from.setHours(10)
      _from.setMinutes(0)
      _from.setSeconds(0)
      _from.setMilliseconds(0)

      const _to = new Date(_from)
      if (settings!.minRentalHours < 72) {
        _to.setDate(_to.getDate() + 3)
      } else {
        _to.setDate(_to.getDate() + Math.ceil(settings!.minRentalHours / 24) + 1)
      }

      let __minDate = new Date()
      __minDate = addHours(__minDate, settings!.minRentalHours)

      setMinDate(__minDate)
      setValue('from', _from)
      setValue('to', _to)
    }
  }, [settings]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const init = async () => {
      if (__pickupLocation) {
        const location = await LocationService.getLocation(__pickupLocation) as LocationField
        setValue('pickupLocation', location)
        setPickupLocationId(__pickupLocation)
        if (sameLocation) {
          setValue('dropOffLocation', location)
          setDropOffLocationId(__pickupLocation)
        } else {
          setValue('sameLocation', dropOffLocationId === __pickupLocation)
        }
      }
    }
    init()
  }, [__pickupLocation]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const init = async () => {
      if (__dropOffLocation) {
        const location = await LocationService.getLocation(__dropOffLocation) as LocationField
        setValue('dropOffLocation', location)
        setDropOffLocationId(__dropOffLocation)
        setValue('sameLocation', pickupLocationId === __dropOffLocation)
      }
    }
    init()
  }, [__dropOffLocation]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setRanges(__ranges || bookcarsHelper.getAllRanges())
  }, [__ranges])

  const validateHour = (hour: number) => {
    if (!settings) {
      return false
    }
    return hour >= settings.minPickupDropoffHour && hour <= settings.maxPickupDropoffHour
  }

  const validateTimes = () => {
    if (!settings) {
      return false
    }

    let valid = true
    const minPickupDuration = settings.minPickupHours * 60 * 60 * 1000
    const minRentalDuration = settings.minRentalHours * 60 * 60 * 1000

    if (from) {
      let __minDate = new Date(from)
      __minDate = addHours(__minDate, settings.minRentalHours)
      setMinDate(__minDate)

      const minPickupTime = from.getTime() - Date.now()

      if (minPickupTime < minPickupDuration) {
        setError('from', { message: strings.MIN_PICK_UP_HOURS_ERROR })
        valid = false
      } else {
        if (errors.from) {
          clearErrors('from')
        }
      }

      const hourValid = validateHour(from.getHours())
      if (!hourValid) {
        setError('from', { message: strings.INVALID_PICK_UP_TIME })
        valid = false
      }
    }

    if (from && to) {
      const rentalDuration = to.getTime() - from.getTime()

      if (from.getTime() > to.getTime()) {
        const _to = new Date(from)
        if (settings.minRentalHours < 24) {
          _to.setDate(_to.getDate() + 1)
        } else {
          _to.setDate(_to.getDate() + Math.ceil(settings.minRentalHours / 24) + 1)
        }
        const _from = new Date(from)
        const fromHourValid = validateHour(_from.getHours())
        if (!fromHourValid) {
          _from.setHours(settings.minPickupDropoffHour)
          setValue('from', _from)
        }
        const toHourValid = validateHour(_to.getHours())
        if (!toHourValid) {
          _to.setHours(settings.minPickupDropoffHour)
        }
        setValue('to', _to)
      } else if (rentalDuration < minRentalDuration) {
        setError('to', { message: strings.MIN_RENTAL_HOURS_ERROR })
        valid = false
      } else {
        if (errors.to) {
          clearErrors('to')
        }
      }

      const hourValid = validateHour(to.getHours())
      if (!hourValid) {
        setError('to', { message: strings.INVALID_DROP_OFF_TIME })
        valid = false
      }
    }

    return valid
  }

  useEffect(() => {
    validateTimes()
  }, [from, to]) // eslint-disable-line react-hooks/exhaustive-deps

  // Guard against using `minDate` before it's ready
  // B-F-29: spinner instead of an empty hero card while settings load.
  if (!settings || !minDate || !fromMinDate || !minTime || !maxTime) {
    return <Progress />
  }

  const handlePickupLocationChange = async (values: bookcarsTypes.Option[]) => {
    const _pickupLocationId = (values.length > 0 && values[0]._id) || ''
    setPickupLocationId(_pickupLocationId)

    if (_pickupLocationId) {
      const location = await LocationService.getLocation(_pickupLocationId) as LocationField
      setValue('pickupLocation', location)
      if (errors.pickupLocation) {
        clearErrors('pickupLocation')
      }
      if (sameLocation) {
        setValue('dropOffLocation', location)
      }
    } else {
      setValue('pickupLocation', null)
    }

    if (sameLocation) {
      setDropOffLocationId(_pickupLocationId)
    }
  }

  const handleSameLocationChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { checked } = e.target
    setValue('sameLocation', checked)

    if (checked) {
      setDropOffLocationId(pickupLocationId)
    } else {
      setDropOffLocationId('')
    }
  }

  const handleDropOffLocationChange = async (values: bookcarsTypes.Option[]) => {
    const _dropOffLocationId = (values.length > 0 && values[0]._id) || ''
    setDropOffLocationId(_dropOffLocationId)

    if (_dropOffLocationId) {
      const location = await LocationService.getLocation(_dropOffLocationId) as LocationField
      setValue('dropOffLocation', location)
      if (errors.dropOffLocation) {
        clearErrors('dropOffLocation')
      }
    } else {
      setValue('dropOffLocation', null)
    }
  }

  const onInvalid = (formErrors: typeof errors) => {
    if (formErrors.pickupLocation) {
      setError('pickupLocation', { message: strings.PICK_UP_LOCATION_REQUIRED })
    }
    if (formErrors.dropOffLocation) {
      setError('dropOffLocation', { message: strings.DROP_OFF_LOCATION_REQUIRED })
    }
  }

  const onSubmit = (data: FormFields) => {
    const valid = validateTimes()
    if (!valid) {
      return
    }

    if (
      !data.pickupLocation
      || !data.dropOffLocation
      || !data.from
      || !data.to
    ) {
      if (!data.pickupLocation) {
        setError('pickupLocation', { message: strings.PICK_UP_LOCATION_REQUIRED })
      }
      if (!data.dropOffLocation) {
        setError('dropOffLocation', { message: strings.DROP_OFF_LOCATION_REQUIRED })
      }
      return
    }

    // R2-A03 - the search lives in the URL (shareable, refresh-proof)
    // and in sessionStorage (tab-scoped, carries the filter ranges too).
    // ranges stays out of the URL: it is a filter list, not part of the
    // shareable search.
    const params = new URLSearchParams({
      pickupLocationId,
      dropOffLocationId,
      from: data.from.toISOString(),
      to: data.to.toISOString(),
    })
    sessionStorage.setItem('bc-search-state', JSON.stringify({ pickupLocationId, dropOffLocationId, from: data.from.toISOString(), to: data.to.toISOString(), ranges }))
    setTimeout(navigate, 0, `/search?${params.toString()}`, {
      state: {
        pickupLocationId: pickupLocationId,
        dropOffLocationId: dropOffLocationId,
        from: data.from,
        to: data.to,
        ranges,
      },
    })
  }

  return (
    <form onSubmit={handleSubmit(onSubmit, onInvalid)} className="home-search-form" noValidate>
      <FormControl className="pickup-location">
        <LocationSelectList
          {...register('pickupLocation')}
          label={commonStrings.PICK_UP_LOCATION}
          hidePopupIcon
          // customOpen={env.isMobile}
          // init={!env.isMobile}
          init
          required
          variant="outlined"
          value={pickupLocation as bookcarsTypes.Location}
          onChange={handlePickupLocationChange}
          // R35 (gap-hunt #2): error text inside the field,
          // associated via aria-describedby/errormessage.
          error={!!errors.pickupLocation}
          helperText={errors.pickupLocation?.message || (errors.pickupLocation ? strings.PICK_UP_LOCATION_REQUIRED : undefined)}
        />
      </FormControl>
      <FormControl fullWidth className="from">
        <Controller
          name="from"
          control={control}
          render={({ field }) => (
            <DateTimePicker
              {...field}
              variant="outlined"
              label={strings.PICK_UP_DATE}
              value={field.value || undefined}
              minDate={fromMinDate}
              minTime={minTime}
              maxTime={maxTime}
              onChange={(date) => {
                field.onChange(date)
              }}
              language={UserService.getLanguage()}
              error={!!errors.from}
              helperText={errors.from?.message}
            />
          )}
        />
      </FormControl>
      <FormControl fullWidth className="to">
        <Controller
          name="to"
          control={control}
          render={({ field }) => (
            <DateTimePicker
              {...field}
              variant="outlined"
              label={strings.DROP_OFF_DATE}
              value={field.value || undefined}
              minDate={minDate}
              minTime={minTime}
              maxTime={maxTime}
              onChange={(date) => {
                field.onChange(date)
              }}
              language={UserService.getLanguage()}
              error={!!errors.to}
              helperText={errors.to?.message}
            />
          )}
        />
      </FormControl>
      {!sameLocation && (
        <FormControl className="drop-off-location">
          <LocationSelectList
            {...register('dropOffLocation')}
            label={commonStrings.DROP_OFF_LOCATION}
            hidePopupIcon
            // customOpen={env.isMobile}
            // init={!env.isMobile}
            init
            value={dropOffLocation as bookcarsTypes.Location}
            required
            variant="outlined"
            onChange={handleDropOffLocationChange}
            error={!!errors.dropOffLocation}
            helperText={errors.dropOffLocation?.message || (errors.dropOffLocation ? strings.DROP_OFF_LOCATION_REQUIRED : undefined)}
          />
        </FormControl>
      )}
      <FormControl className="chk-same-location">
        <FormControlLabel control={<Checkbox checked={sameLocation} onChange={handleSameLocationChange} />} label={strings.DROP_OFF} />
      </FormControl>
      <Button type="submit" variant="contained" className="btn-search" disabled={isSubmitting}>
        {commonStrings.SEARCH}
      </Button>
      {onCancel && (
        <Button
          variant="outlined"
          color="inherit"
          className="btn-cancel"
          onClick={() => {
            onCancel()
          }}
        >
          {commonStrings.CANCEL}
        </Button>
      )}
    </form>
  )
}

export default SearchForm
